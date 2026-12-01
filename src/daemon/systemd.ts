import { chmodSync, existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";

function systemdEscapeArg(arg: string): string {
  const escaped = arg.replace(/%/g, "%%");
  if (!/[\s"'\\]/.test(escaped)) return escaped;
  return `"${escaped.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function resolveDaemonExecCommand(execPath = process.execPath, scriptPath = process.argv[1]): string[] {
  const exeBase = basename(execPath).toLowerCase();
  if (exeBase === "qore" || exeBase === "qore.exe") {
    return [execPath, "daemon"];
  }

  if (scriptPath && !scriptPath.startsWith("-")) {
    const resolvedScript = resolve(scriptPath);
    if (existsSync(resolvedScript)) return [execPath, resolvedScript, "daemon"];
  }

  // Last resort for development checkouts invoked through an unrelated bun binary.
  return [execPath, "daemon"];
}

export function systemdUnitPath(home = homedir()): string {
  return join(home, ".config", "systemd", "user", "qore.service");
}

export function generateSystemdUnit(command = resolveDaemonExecCommand()): string {
  const execStart = command.map(systemdEscapeArg).join(" ");
  const first = command[0] ?? "";
  if (!isAbsolute(first)) throw new Error("ExecStart binary must be an absolute path");
  return `[Unit]
Description=qore vault daemon (MCP backend)

[Service]
Type=simple
ExecStart=${execStart}
Restart=on-failure
RestartSec=2
UMask=0077
LimitCORE=0
NoNewPrivileges=yes
PrivateTmp=yes
LockPersonality=yes
RestrictSUIDSGID=yes

[Install]
WantedBy=default.target
`;
}

export function installSystemdUnit(home = homedir()): { path: string; content: string } {
  const path = systemdUnitPath(home);
  mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true, mode: 0o700 });
  const content = generateSystemdUnit();
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, 0o600);
  return { path, content };
}

export function uninstallSystemdUnit(home = homedir()): { path: string; removed: boolean } {
  const path = systemdUnitPath(home);
  const removed = existsSync(path);
  if (removed) unlinkSync(path);
  return { path, removed };
}
