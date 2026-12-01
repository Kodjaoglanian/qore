import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createConnection } from "node:net";
import { LineSocketServer, type SocketRequestContext } from "../src/core/socket/server.js";

function readResponse(path: string, payload?: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let data = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("socket request timed out"));
    }, 1500);

    socket.on("connect", () => {
      if (payload) socket.write(JSON.stringify(payload) + "\n");
    });
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
      const idx = data.indexOf("\n");
      if (idx >= 0) {
        clearTimeout(timer);
        socket.end();
        resolve(JSON.parse(data.slice(0, idx)));
      }
    });
    socket.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe("LineSocketServer peer uid authentication", () => {
  let home = "";
  let sockPath = "";
  let tokPath = "";
  let server: LineSocketServer | null = null;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "qore-line-socket-test-"));
    sockPath = join(home, "qore.sock");
    tokPath = join(home, "qore.token");
  });

  afterEach(() => {
    server?.stop();
    server = null;
    rmSync(home, { recursive: true, force: true });
  });

  async function start(
    getPeerUid: (socket: any) => number | null,
    contexts: SocketRequestContext[],
    logs: string[],
  ): Promise<string> {
    server = new LineSocketServer({
      socketPath: sockPath,
      tokenPath: tokPath,
      registerProcessHooks: false,
      getPeerUid,
      log: (level, message) => logs.push(`${level}:${message}`),
      handleMessage: (_req, ctx) => {
        contexts.push(ctx);
        return { ok: true };
      },
    });
    expect(await server.start()).toBe(true);
    return readFileSync(tokPath, "utf8");
  }

  it.skipIf(process.platform !== "linux")("accepts a peer with the same uid and marks it verified", async () => {
    const contexts: SocketRequestContext[] = [];
    const logs: string[] = [];
    const uid = process.getuid!();
    const token = await start(() => uid, contexts, logs);

    const resp = await readResponse(sockPath, { v: 1, id: "same", op: "ping", token });
    expect(resp.ok).toBe(true);
    expect(contexts).toHaveLength(1);
    expect(contexts[0].peerUid).toBe(uid);
    expect(contexts[0].peerUidVerified).toBe(true);
    expect(logs.some((line) => line.includes("peer uid verification unavailable"))).toBe(false);
  });

  it.skipIf(process.platform !== "linux")("rejects a peer with a different uid before handling requests", async () => {
    const contexts: SocketRequestContext[] = [];
    const logs: string[] = [];
    const uid = process.getuid!();
    await start(() => uid + 1, contexts, logs);

    const resp = await readResponse(sockPath);
    expect(resp.error).toBe("unauthorized");
    expect(contexts).toHaveLength(0);
  });

  it.skipIf(process.platform !== "linux")("falls back to token authentication when peer uid verification is unavailable", async () => {
    const contexts: SocketRequestContext[] = [];
    const logs: string[] = [];
    const token = await start(() => null, contexts, logs);

    const ok = await readResponse(sockPath, { v: 1, id: "fallback-ok", op: "ping", token });
    expect(ok.ok).toBe(true);
    expect(contexts).toHaveLength(1);
    expect(contexts[0].peerUid).toBeNull();
    expect(contexts[0].peerUidVerified).toBe(false);

    const wrong = await readResponse(sockPath, { v: 1, id: "fallback-bad", op: "ping", token: "wrong" });
    expect(wrong.error).toBe("unauthorized");
    expect(contexts).toHaveLength(1);

    const warnings = logs.filter((line) => line.includes("peer uid verification unavailable"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0].startsWith("warn:")).toBe(true);
  });
});
