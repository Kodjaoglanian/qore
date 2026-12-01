import { existsSync, unlinkSync, chmodSync, openSync, writeFileSync, closeSync, readFileSync } from "node:fs";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createConnection } from "node:net";
import { ensureParentDir } from "../paths.js";

const DEFAULT_MAX_MESSAGE_BYTES = 1024 * 1024;

export interface SocketRequestContext {
  peerUid: number | null;
  peerUidVerified: boolean;
}

export interface LineSocketServerOptions {
  socketPath: string;
  tokenPath: string;
  handleMessage: (req: any, ctx: SocketRequestContext) => Promise<any> | any;
  maxMessageBytes?: number;
  registerProcessHooks?: boolean;
  getPeerUid?: (socket: any) => number | null;
  log?: (level: "debug" | "info" | "warn" | "error", message: string) => void;
}

export function writeTokenFile(path: string, token: string): void {
  ensureParentDir(path);
  const fd = openSync(path, "w", 0o600);
  try {
    writeFileSync(fd, token, "utf-8");
  } finally {
    closeSync(fd);
  }
  chmodSync(path, 0o600);
}

export function tokenMatches(provided: unknown, expected: string): boolean {
  if (typeof provided !== "string" || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isSocketListenerActive(path: string, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const probe = createConnection(path);
    const finish = (active: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { probe.destroy(); } catch {}
      resolve(active);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    probe.once("connect", () => finish(true));
    probe.once("error", () => finish(false));
  });
}

type GetsockoptFn = (fd: number, level: number, optname: number, optval: number, optlen: number) => number;
let peerCredGetsockopt: GetsockoptFn | null | undefined;

function loadGetsockopt(): GetsockoptFn | null {
  if (peerCredGetsockopt !== undefined) return peerCredGetsockopt;
  peerCredGetsockopt = null;
  if (process.platform !== "linux") return peerCredGetsockopt;
  try {
    // Linux exposes struct ucred through SO_PEERCRED. Recent Bun versions
    // expose the accepted unix socket fd on socket.fd, which makes this check
    // possible without a separate native addon. Bun 1.2.0 has no supported API
    // for that fd; callers treat null as unavailable and use the token and
    // filesystem permissions as the authentication boundary. Other unixes do
    // not use this Linux-specific ABI.
    const ffi = require("bun:ffi");
    const libc = ffi.dlopen("libc.so.6", {
      getsockopt: {
        args: [ffi.FFIType.i32, ffi.FFIType.i32, ffi.FFIType.i32, ffi.FFIType.ptr, ffi.FFIType.ptr],
        returns: ffi.FFIType.i32,
      },
    });
    peerCredGetsockopt = libc.symbols.getsockopt as GetsockoptFn;
  } catch {
    peerCredGetsockopt = null;
  }
  return peerCredGetsockopt;
}

/** Returns the Linux peer uid for a Bun unix socket, or null when unsupported. */
export function getSocketPeerUid(socket: any): number | null {
  if (process.platform !== "linux") return null;
  const fd = typeof socket?.fd === "number" && socket.fd >= 0 ? socket.fd : null;
  const getsockopt = loadGetsockopt();
  if (fd === null || !getsockopt) return null;
  try {
    const ffi = require("bun:ffi");
    const cred = new Uint32Array(3);
    const len = new Uint32Array([12]);
    const rc = getsockopt(fd, 1, 17, ffi.ptr(cred), ffi.ptr(len));
    if (rc !== 0 || len[0] < 8) return null;
    return cred[1];
  } catch {
    return null;
  }
}

interface ClientState {
  buffer: string;
  decoder: TextDecoder;
}

export class LineSocketServer {
  private server: any = null;
  private token = "";
  private ownsSocket = false;
  private stopping = false;
  private clients = new Map<any, ClientState>();
  private peerUidFallbackWarned = false;
  private readonly onExit = () => this.stop();
  private readonly onSignal = () => this.stop();

  constructor(private readonly opts: LineSocketServerOptions) {}

  get socketPath(): string { return this.opts.socketPath; }
  get tokenPath(): string { return this.opts.tokenPath; }
  get active(): boolean { return this.server !== null; }

  async start(): Promise<boolean> {
    const sp = this.opts.socketPath;
    if (process.platform === "win32") {
      this.log("error", "unix socket servers are not supported on Windows");
      return false;
    }

    if (existsSync(sp)) {
      if (await isSocketListenerActive(sp)) {
        this.ownsSocket = false;
        return false;
      }
      try { unlinkSync(sp); } catch {}
    }

    try {
      ensureParentDir(sp);
      this.token = randomBytes(32).toString("hex");
      writeTokenFile(this.opts.tokenPath, this.token);

      const previousUmask = process.umask(0o077);
      try {
        this.server = Bun.listen({
          unix: sp,
          socket: {
            open: (socket: any) => this.handleOpen(socket),
            data: (socket: any, data: Uint8Array) => void this.handleData(socket, data),
            close: (socket: any) => this.clients.delete(socket),
            error: (socket: any) => this.clients.delete(socket),
          },
        } as any);
      } finally {
        process.umask(previousUmask);
      }

      chmodSync(sp, 0o600);
      this.ownsSocket = true;
      this.stopping = false;

      if (this.opts.registerProcessHooks !== false) {
        process.on("SIGTERM", this.onSignal);
        process.on("SIGINT", this.onSignal);
        process.on("exit", this.onExit);
      }
      return true;
    } catch (err) {
      this.log("warn", `failed to start socket server: ${err instanceof Error ? err.message : String(err)}`);
      this.cleanupServerFiles();
      this.removeTokenFile();
      return false;
    }
  }

  stop(): void {
    if (this.stopping) return;
    this.stopping = true;

    process.off("SIGTERM", this.onSignal);
    process.off("SIGINT", this.onSignal);
    process.off("exit", this.onExit);

    for (const socket of this.clients.keys()) {
      try { socket.end(); } catch {}
    }
    this.clients.clear();
    this.cleanupServerFiles();
    this.removeTokenFile();
  }

  private cleanupServerFiles(): void {
    if (this.server) {
      try { this.server.stop(true); } catch {}
      this.server = null;
    }
    if (this.ownsSocket && existsSync(this.opts.socketPath)) {
      try { unlinkSync(this.opts.socketPath); } catch {}
    }
    this.ownsSocket = false;
  }

  private removeTokenFile(): void {
    if (!existsSync(this.opts.tokenPath)) return;
    try {
      const current = readFileSync(this.opts.tokenPath, "utf8");
      if (current === this.token) unlinkSync(this.opts.tokenPath);
    } catch {}
  }

  private handleOpen(socket: any): void {
    let peerUid: number | null = null;
    try {
      peerUid = (this.opts.getPeerUid ?? getSocketPeerUid)(socket);
    } catch {
      peerUid = null;
    }

    const isLinux = process.platform === "linux";
    const processUid = typeof process.getuid === "function" ? process.getuid() : null;
    const canComparePeer = isLinux && peerUid !== null && processUid !== null;
    if (canComparePeer && peerUid !== processUid) {
      this.write(socket, { v: 1, error: "unauthorized" });
      try { socket.end(); } catch {}
      return;
    }

    const peerUidVerified = canComparePeer && peerUid === processUid;
    if (isLinux && !canComparePeer && !this.peerUidFallbackWarned) {
      this.peerUidFallbackWarned = true;
      this.log("warn", "linux peer uid verification unavailable; using socket token and filesystem permissions");
    }

    (socket as any).__qorePeerUid = peerUid;
    (socket as any).__qorePeerUidVerified = peerUidVerified;
    this.clients.set(socket, { buffer: "", decoder: new TextDecoder() });
  }

  private async handleData(socket: any, data: Uint8Array): Promise<void> {
    const state = this.clients.get(socket);
    if (!state) return;
    state.buffer += state.decoder.decode(data, { stream: true });

    if (Buffer.byteLength(state.buffer, "utf8") > (this.opts.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES)) {
      this.write(socket, { v: 1, error: "message_too_large" });
      this.clients.delete(socket);
      try { socket.end(); } catch {}
      return;
    }

    const lines = state.buffer.split("\n");
    state.buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.trim()) continue;
      await this.handleLine(socket, line);
      if (!this.clients.has(socket)) return;
    }
  }

  private async handleLine(socket: any, line: string): Promise<void> {
    let req: any = null;
    try {
      req = JSON.parse(line);
    } catch {
      this.write(socket, { v: 1, error: "parse_error" });
      return;
    }

    if (!req || typeof req !== "object" || Array.isArray(req)) {
      this.write(socket, { v: 1, id: null, error: "invalid_request" });
      return;
    }
    if (req.v !== 1) {
      this.write(socket, { v: 1, id: req.id ?? null, error: "unsupported_version" });
      return;
    }
    if (!tokenMatches(req.token, this.token)) {
      this.write(socket, { v: 1, id: req.id ?? null, error: "unauthorized" });
      try { socket.end(); } catch {}
      this.clients.delete(socket);
      return;
    }

    try {
      const ctx: SocketRequestContext = {
        peerUid: (socket as any).__qorePeerUid ?? null,
        peerUidVerified: (socket as any).__qorePeerUidVerified === true,
      };
      const result = await this.opts.handleMessage(req, ctx);
      this.write(socket, { v: 1, id: req.id ?? null, ...(result ?? {}) });
    } catch (err) {
      this.log("error", `socket handler failed for op ${typeof req.op === "string" ? req.op : "unknown"}`);
      this.write(socket, { v: 1, id: req.id ?? null, error: "internal_error" });
    }
  }

  private write(socket: any, payload: Record<string, unknown>): void {
    try { socket.write(JSON.stringify(payload) + "\n"); } catch {}
  }

  private log(level: "debug" | "info" | "warn" | "error", message: string): void {
    this.opts.log?.(level, message);
  }
}
