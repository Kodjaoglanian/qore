import { closeSync, existsSync, fsyncSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { ensureParentDir } from "../core/paths.js";

export class DaemonAlreadyRunningError extends Error {
  constructor(readonly pid: number) {
    super(`qore daemon already running (pid ${pid})`);
    this.name = "DaemonAlreadyRunningError";
  }
}

export interface DaemonLockHandle {
  release: () => void;
  pid: number;
  path: string;
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function readLockPid(path: string): number | null {
  try {
    const first = readFileSync(path, "utf8").trim().split(/\s+/)[0];
    const pid = Number(first);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * PID-file based single-instance lock. The file is created with O_EXCL; stale
 * files are removed only after their recorded PID is confirmed dead.
 */
export function acquireDaemonLock(path: string, pid = process.pid): DaemonLockHandle {
  ensureParentDir(path);
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const fd = openSync(path, "wx", 0o600);
      try {
        writeFileSync(fd, `${pid}\n`, "utf8");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      let released = false;
      return {
        pid,
        path,
        release: () => {
          if (released) return;
          released = true;
          try {
            if (readLockPid(path) === pid) unlinkSync(path);
          } catch {}
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const existingPid = readLockPid(path);
      if (existingPid && pidAlive(existingPid)) {
        throw new DaemonAlreadyRunningError(existingPid);
      }
      try { unlinkSync(path); } catch {}
    }
  }
  const existingPid = readLockPid(path);
  throw new DaemonAlreadyRunningError(existingPid ?? -1);
}

export function daemonLockPid(path: string): number | null {
  if (!existsSync(path)) return null;
  return readLockPid(path);
}
