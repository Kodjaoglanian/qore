import { version } from "../../package.json";
import { daemonLockPath, daemonSocketPath, daemonTokenPath } from "../core/paths.js";
import { LineSocketServer } from "../core/socket/server.js";
import { VaultBroker } from "../core/vault/broker.js";
import { createVaultSocketHandler } from "../core/vault/handler.js";
import { closeSshPool } from "../core/connections/ssh.js";
import { acquireDaemonLock, DaemonAlreadyRunningError, type DaemonLockHandle } from "./lockfile.js";
import { createDaemonToolExecutor } from "./executor.js";
import { createLockedNotifier } from "./notify.js";

export { DaemonAlreadyRunningError };

type LogLevel = "debug" | "info" | "warn" | "error";
const LOG_PRIORITY: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function parseLevel(value: string | undefined): LogLevel {
  const normalized = (value ?? "info").toLowerCase() as LogLevel;
  return normalized in LOG_PRIORITY ? normalized : "info";
}

export interface DaemonHandle {
  pid: number;
  socketPath: string;
  stop: () => void;
}

export interface StartDaemonOptions {
  socketPath?: string;
  tokenPath?: string;
  lockPath?: string;
  installSignalHandlers?: boolean;
  notifyLocked?: () => void;
  log?: (level: LogLevel, message: string) => void;
}

export async function startDaemon(opts: StartDaemonOptions = {}): Promise<DaemonHandle> {
  if (process.platform === "win32") {
    throw new Error("qore daemon requires a Unix-like platform with Unix domain sockets");
  }

  const configuredLevel = parseLevel(process.env.QORE_LOG_LEVEL);
  const log = (level: LogLevel, message: string) => {
    if (opts.log) {
      opts.log(level, message);
      return;
    }
    if (LOG_PRIORITY[level] >= LOG_PRIORITY[configuredLevel]) {
      process.stderr.write(`[qore-daemon] [${level}] ${message}\n`);
    }
  };

  const lockPath = opts.lockPath ?? daemonLockPath();
  const socketPath = opts.socketPath ?? daemonSocketPath();
  const tokenPath = opts.tokenPath ?? daemonTokenPath();
  let lock: DaemonLockHandle | null = null;
  let stopped = false;

  lock = acquireDaemonLock(lockPath);
  const broker = new VaultBroker();
  const executeTool = createDaemonToolExecutor(broker);
  const notifyLocked = opts.notifyLocked ?? createLockedNotifier({
    log: (message) => log("debug", message),
  });

  const server = new LineSocketServer({
    socketPath,
    tokenPath,
    registerProcessHooks: false,
    log,
    handleMessage: createVaultSocketHandler({
      broker,
      version,
      executeTool,
      onLockedAccess: () => notifyLocked(),
      onLock: () => closeSshPool(),
    }),
  });

  const stop = () => {
    if (stopped) return;
    stopped = true;
    try { broker.lock(); } catch {}
    try { closeSshPool(); } catch {}
    try { server.stop(); } catch {}
    try { lock?.release(); } catch {}
    lock = null;
    log("info", "daemon stopped");
  };

  try {
    const started = await server.start();
    if (!started) {
      throw new Error(`failed to start qore daemon socket at ${socketPath}`);
    }
  } catch (err) {
    try { lock.release(); } catch {}
    throw err;
  }

  if (opts.installSignalHandlers !== false) {
    const shutdown = () => {
      stop();
      process.exit(0);
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  }

  log("info", `daemon listening on ${socketPath} (pid ${process.pid})`);
  return { pid: process.pid, socketPath, stop };
}

export async function runDaemonForeground(): Promise<void> {
  await startDaemon();
  // Bun keeps the process alive while the unix socket listener is active.
}
