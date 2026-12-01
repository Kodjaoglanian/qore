import { daemonSocketPath } from "../core/paths.js";
import { VaultClient, DAEMON_STOPPED_MESSAGE } from "../mcp/vault-client.js";
import { runDaemonForeground, DaemonAlreadyRunningError } from "../daemon/index.js";
import { generateSystemdUnit, installSystemdUnit, uninstallSystemdUnit } from "../daemon/systemd.js";

function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

function daemonUnavailableMessage(): string {
  return DAEMON_STOPPED_MESSAGE;
}

async function readHiddenPassword(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
    throw new Error("qore unlock requires an interactive TTY; password input is never read with echo enabled");
  }

  return new Promise((resolve, reject) => {
    let value = "";
    let done = false;
    const cleanup = () => {
      stdin.off("data", onData);
      try { stdin.setRawMode(false); } catch {}
      try { stdin.pause(); } catch {}
      process.stderr.write("\n");
    };
    const finish = (password: string) => {
      if (done) return;
      done = true;
      cleanup();
      resolve(password);
    };
    const failInput = (err: Error) => {
      if (done) return;
      done = true;
      cleanup();
      reject(err);
    };
    const onData = (chunk: Buffer | string) => {
      const text = chunk.toString("utf8");
      for (const ch of text) {
        if (ch === "\u0003") {
          failInput(new Error("unlock cancelled"));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          finish(value);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        if (ch >= " ") value += ch;
      }
    };

    process.stderr.write(prompt);
    try {
      stdin.setRawMode(true);
      stdin.on("data", onData);
      stdin.resume();
    } catch (err) {
      failInput(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function responseError(resp: any): string {
  if (resp?.message) return String(resp.message);
  if (resp?.error === "socket_unreachable" || resp?.error === "socket_closed" || resp?.error === "timeout") return daemonUnavailableMessage();
  if (resp?.error === "unauthorized") return "Daemon socket authentication failed — check file permissions and restart qore";
  return `Daemon error: ${resp?.error ?? "unknown"}`;
}

export async function handleDaemonCli(args: string[]): Promise<void> {
  const sub = (args[0] ?? "").toLowerCase();

  if (sub === "install") {
    if (process.platform !== "linux") {
      fail("qore daemon install is only supported on Linux systemd user sessions; run 'qore daemon' manually on this platform");
      return;
    }
    if (args.includes("--print")) {
      process.stdout.write(generateSystemdUnit());
      return;
    }
    try {
      const installed = installSystemdUnit();
      console.log(`Wrote systemd user unit: ${installed.path}`);
      console.log("");
      console.log("To enable it, run:");
      console.log("  systemctl --user daemon-reload");
      console.log("  systemctl --user enable --now qore.service");
      console.log("");
      console.log("Without systemd linger, the user manager stops qore at logout; the vault locks again as intended.");
    } catch (err) {
      fail(`Failed to install systemd unit: ${err instanceof Error ? err.message : String(err)}`);
    }
    return;
  }

  if (sub === "uninstall") {
    if (process.platform !== "linux") {
      fail("qore daemon uninstall is only supported on Linux systemd user sessions");
      return;
    }
    try {
      const result = uninstallSystemdUnit();
      console.log(result.removed ? `Removed systemd user unit: ${result.path}` : `No systemd user unit found at: ${result.path}`);
      console.log("If the unit was enabled, disable it with:");
      console.log("  systemctl --user disable --now qore.service");
    } catch (err) {
      fail(`Failed to uninstall systemd unit: ${err instanceof Error ? err.message : String(err)}`);
    }
    return;
  }

  if (sub && sub !== "run") {
    fail(`Unknown daemon command: ${sub}`);
    return;
  }

  if (process.platform === "win32") {
    fail("qore daemon requires a Unix-like platform with Unix domain sockets");
    return;
  }

  try {
    await runDaemonForeground();
  } catch (err) {
    if (err instanceof DaemonAlreadyRunningError) {
      fail(err.message);
    } else {
      fail(`Failed to start qore daemon: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

export async function handleUnlockCli(): Promise<void> {
  let password: string;
  try {
    password = await readHiddenPassword("Master password: ");
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
    return;
  }

  const client = new VaultClient();
  const resp = await client.unlock(password);
  password = "";
  if (resp.ok) {
    console.log("Vault unlocked");
    return;
  }
  fail(responseError(resp));
}

export async function handleLockCli(): Promise<void> {
  const client = new VaultClient();
  const resp = await client.lock();
  if (resp.ok) {
    console.log("Vault locked");
    return;
  }
  fail(responseError(resp));
}

export async function handleStatusCli(): Promise<void> {
  const client = new VaultClient();
  const resp = await client.status();
  if ("error" in resp) {
    fail(responseError(resp));
    return;
  }
  console.log(`daemon: running (pid ${resp.pid})`);
  console.log(`vault: ${resp.vault}`);
  console.log(`version: ${resp.version}`);
  console.log(`uptime: ${resp.uptime}s`);
  console.log(`socket: ${daemonSocketPath()}`);
}
