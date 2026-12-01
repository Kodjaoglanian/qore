# Qore MCP Server

The Qore MCP (Model Context Protocol) server exposes infrastructure management capabilities to AI models through a secure, credential-isolated architecture. It implements JSON-RPC 2.0 over stdio and is compatible with Claude Desktop, Cursor, Windsurf, and any client that supports the MCP specification.

---

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Security Model](#security-model)
4. [Configuration](#configuration)
5. [Tools](#tools)
6. [Resources](#resources)
7. [Prompts](#prompts)
8. [Environment Variables](#environment-variables)
9. [Requirements](#requirements)
10. [Troubleshooting](#troubleshooting)

---

## Overview

`qore mcp` is a stdio JSON-RPC proxy. It exposes the same tool names, descriptions, and schemas as before, but it does **not** hold vault secrets and does not execute infrastructure operations itself. Every `tools/call` is forwarded to the qore daemon as an `exec` operation over a token-authenticated Unix socket.

The daemon is the only long-lived process that decrypts the vault and executes SSH, Docker, database, HTTP, system, and discovery operations. If the daemon is unavailable but an unlocked standalone qore TUI is already running, `qore mcp` can use that TUI's compatibility bridge through the same `exec` protocol.

### Quick Start

1. Install and start the daemon once per login session (Linux systemd user session):
   ```bash
   qore daemon install
   systemctl --user daemon-reload
   systemctl --user enable --now qore.service
   ```

   Or run it manually in a terminal:
   ```bash
   qore daemon
   ```

2. Unlock the vault once per session:
   ```bash
   qore unlock
   qore status
   ```

3. Add the Qore MCP server to your AI client configuration (see [Configuration](#configuration)). The client configuration did not change: it still runs `qore mcp`.

Without systemd linger, the systemd user manager stops the daemon at logout/reboot/shutdown. That is intentional: the in-memory key disappears and the vault is locked again. There is no inactivity timer, screen-lock hook, or suspend hook; the vault remains unlocked until `qore lock` or the end of the session.

---

## Architecture

```text
+-------------+   JSON-RPC/stdio   +-------------+   versioned Unix socket   +--------------+
|  AI client  | <----------------> |  qore mcp   | <-----------------------> | qore daemon  |
|             |                    |  no secrets |  $XDG_RUNTIME_DIR/qore/   | vault + exec |
+-------------+                    +-------------+  qore.sock                 +--------------+
                                                                          ^
                                                                          | same exec protocol
                                                                   +-------------+
                                                                   | qore TUI    |
                                                                   | fallback    |
                                                                   +-------------+
```

### Data Flow

1. The AI client sends `tools/call` to `qore mcp` over stdio.
2. `qore mcp` validates the public tool schema and sends `{ "v": 1, "op": "exec", "tool": ..., "args": ... }` to the daemon socket.
3. The daemon authenticates the request with the per-start token, verifies the peer uid on Linux when the runtime exposes the accepted socket fd, resolves the connection internally, executes the driver, and redacts known vault secret values from results and errors.
4. Only the operation result returns to the AI client. `qore mcp` never receives a credential.
5. `qore://connections` uses `list_connections`, which returns only id/name/type/host/port. Internal resource reads for probe, Docker, and system information are also daemon `exec` calls.

### Socket Protocol

Messages are newline-delimited JSON objects. Requests are versioned as `{ "v": 1, "id": ..., "token": ..., "op": ... }`; responses echo the correlation `id`. The server supports fragmented and batched lines and enforces a 1 MiB message limit.

Public operations include:

- `status` — locked/unlocked, version, pid, uptime; no secrets
- `unlock`, `lock`
- `list_connections` — metadata only
- `exec` — execute an MCP tool inside the daemon
- connection/group editing operations used by the TUI

The old public `get_connection` operation was removed. `get_connection_for_edit` is the only operation that can return a full connection including secrets. It exists because the interactive TUI sometimes needs a complete config to edit or open an interactive session. This is a deliberate trusted-TUI exception, not a general MCP API.

### SSH Connection Pooling

MCP SSH tools (`ssh_exec`, `ssh_test`, `ssh_get_info`, `ssh_upload`, `ssh_download`) use `SshManager({ pooled: true })` in the daemon to keep one authenticated SSH session per host alive for up to 5 minutes of idle time. `lock` closes the pool.

SSH connections use trust-on-first-use host key verification. Fingerprints are stored in `~/.qore/known_hosts`; a changed key fails with a mismatch error showing the expected and received `SHA256:` fingerprints. Password-based `sudo` output is sanitized so the password is not returned in MCP command output.

### Protocol Version

The MCP server implements MCP protocol version `2025-03-26` with stdio transport. The local qore socket protocol is independent and currently versioned as `v: 1`.

---

## Security Model

### Credential Isolation

- Credentials are stored encrypted at rest using AES-256-GCM with scrypt key derivation.
- The daemon decrypts the vault only after `qore unlock` (or unlock through the TUI).
- `qore mcp` is a proxy without secrets; compromising or inspecting its process memory does not expose vault credentials.
- Tool responses contain operation results, not connection objects. Known vault secret values are redacted from daemon results and errors before they cross the socket.
- When the session ends and the daemon stops, nothing on disk can decrypt the vault without the master password.

### Socket Security

- The daemon socket is `$XDG_RUNTIME_DIR/qore/qore.sock` (or `$QORE_HOME/qore.sock` when `XDG_RUNTIME_DIR` is unavailable), created with mode `0600` inside a `0700` runtime directory. `QORE_SOCKET_PATH` overrides it.
- A random 256-bit token is written to `$XDG_RUNTIME_DIR/qore/daemon.token` with mode `0600` on every daemon start and removed on shutdown. Comparison uses `timingSafeEqual`.
- On Linux, when Bun exposes the accepted unix-socket fd, the daemon uses `SO_PEERCRED` and rejects peers that are not the same uid. Bun 1.2.0 does not expose that fd or another supported way to obtain it; in that case `peerUidVerified` is `false`, the daemon logs one warning, and enforcement relies on the runtime directory permissions, socket mode, and token. Other Unix platforms also use that fallback because this Linux-specific credential API is unavailable through the portable implementation.
- A live socket owned by another instance is never removed; only stale socket files are replaced. A PID lock prevents a second daemon.
- The standalone TUI compatibility bridge uses the same protocol core at the legacy qore-home socket/token paths. It is only used when no daemon socket is reachable.

### Threat Model and Trade-off

While the vault is unlocked, a process running as the same user that can read the token can ask the daemon to execute powerful infrastructure operations. That is the intended session model. The general public protocol does not provide a way to copy secrets out of the daemon.

The exception is `get_connection_for_edit`: Unix sockets cannot cryptographically distinguish the trusted qore TUI from another same-user process. Consequently, a malicious process already running as the same user with access to the token could also call that edit operation. This is an explicit trade-off required for interactive editing/SSH sessions, not a hidden guarantee. The design still prevents secrets from being exposed to AI clients or written into MCP configuration, and it guarantees that after logout/`qore lock` no on-disk file can decrypt the vault without the master password.

### Vault Lock Behavior

When the vault is locked, all daemon `exec` and `list_connections` calls return:

```text
Vault locked — run "qore unlock"
```

The daemon also asks `notify-send` to display an unlock reminder at most once per minute. If `notify-send` is unavailable, the failure is only logged.

---

## Configuration

### Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `~/.config/claude/claude_desktop_config.json` (Linux):

```json
{
  "mcpServers": {
    "qore": {
      "command": "qore",
      "args": ["mcp"]
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json` in your project root:

```json
{
  "mcp.servers": {
    "qore": {
      "command": "qore",
      "args": ["mcp"]
    }
  }
}
```

### Windsurf

Add to `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "qore": {
      "command": "qore",
      "args": ["mcp"]
    }
  }
}
```

### Full Path Configuration

If `qore` is not in your `PATH`, specify the full path:

```json
{
  "mcpServers": {
    "qore": {
      "command": "/home/user/.local/bin/qore",
      "args": ["mcp"]
    }
  }
}
```

### Development Mode

To run the MCP server from source without compiling:

```json
{
  "mcpServers": {
    "qore": {
      "command": "bun",
      "args": ["run", "/path/to/qore/src/index.tsx", "mcp"]
    }
  }
}
```

### CLI Help

```bash
qore mcp --help
```

Output:

```text
Qore MCP Server v0.16.0

Usage:
  qore mcp              Start the MCP server (stdio transport)
  qore mcp --help       Show this help message

The MCP server exposes qore's infrastructure tools to AI models.
Requires qore daemon (or an unlocked standalone TUI bridge);
all tool execution is brokered and fails while the vault is locked.

Environment:
  QORE_SOCKET_PATH      Override daemon socket path (default: $XDG_RUNTIME_DIR/qore/qore.sock)
  QORE_LOG_LEVEL        Log level: debug|info|warn|error (default: info)

See: docs/mcp.md for configuration examples.
```

---

## Tools

The MCP server exposes 35 tools organized into 6 categories.

### SSH Tools (6)

| Tool | Parameters | Description |
|------|-----------|-------------|
| `ssh_list_connections` | none | List saved SSH connections (names and hosts only, no credentials) |
| `ssh_exec` | `connection`, `command`, `timeout?` | Execute a shell command on a remote server |
| `ssh_test` | `connection` | Test SSH connection and return status |
| `ssh_upload` | `connection`, `localPath`, `remotePath` | Upload a file via SFTP |
| `ssh_download` | `connection`, `remotePath`, `localPath` | Download a file via SFTP |
| `ssh_get_info` | `connection` | Get remote system information (hostname, OS, uptime, disk, memory) |

### Docker Tools (11)

| Tool | Parameters | Description |
|------|-----------|-------------|
| `docker_list` | none | List all Docker containers (running and stopped) |
| `docker_start` | `container` | Start a container |
| `docker_stop` | `container` | Stop a container |
| `docker_restart` | `container` | Restart a container |
| `docker_remove` | `container` | Remove a container |
| `docker_logs` | `container`, `lines?` | Get container log output (default 50 lines) |
| `docker_inspect` | `container` | Inspect container configuration and state |
| `docker_images` | none | List all Docker images |
| `docker_prune` | none | Prune all stopped containers |
| `docker_stats` | `container` | Get container resource statistics (CPU, memory, network, I/O) |
| `docker_status` | none | Check if Docker daemon is available |

### Database Tools (5)

| Tool | Parameters | Description |
|------|-----------|-------------|
| `db_list_databases` | `connection` | List all databases on the server |
| `db_list_tables` | `connection`, `database` | List tables or collections in a database |
| `db_query` | `connection`, `database`, `query` | Execute a SQL query and return results |
| `db_describe_table` | `connection`, `database`, `table` | Describe table structure (columns, types) |
| `db_table_sample` | `connection`, `database`, `table`, `limit?` | Return sample rows from a table (default 10) |

### System Tools (7)

| Tool | Parameters | Description |
|------|-----------|-------------|
| `sys_processes` | `count?` | List top processes by CPU usage (default 20) |
| `sys_kill_process` | `pid`, `signal?` | Send a signal to a process (default: TERM) |
| `sys_services` | none | List systemd services and their states |
| `sys_service_control` | `service`, `action` | Start, stop, or restart a systemd service |
| `sys_disk_usage` | none | Get disk usage information for all mounted filesystems |
| `sys_memory` | none | Get memory and swap information |
| `sys_network_info` | none | Get network interfaces, routes, and firewall rules |

### Discovery Tools (7)

| Tool | Parameters | Description |
|------|-----------|-------------|
| `discover_ports` | none | Scan and list all open network ports |
| `discover_containers` | none | List Docker containers (running and stopped) |
| `discover_daemons` | none | List running daemon processes (pm2, systemd) |
| `discover_system_info` | none | Get host information (OS, CPU, memory, disks, uptime) |
| `discover_network` | none | Get network interfaces, routes, and firewall rules |
| `discover_processes` | none | List top processes by CPU usage |
| `discover_services` | none | List systemd services and their states |

### HTTP Tools (4)

| Tool | Parameters | Description |
|------|-----------|-------------|
| `http_get` | `connection`, `path` | Send a GET request to the configured HTTP API |
| `http_post` | `connection`, `path`, `body` | Send a POST request with a JSON body |
| `http_put` | `connection`, `path`, `body` | Send a PUT request with a JSON body |
| `http_delete` | `connection`, `path` | Send a DELETE request |

---

## Resources

The MCP server exposes 5 resources that provide read-only infrastructure snapshots.

| URI | Description |
|-----|-------------|
| `qore://connections` | All saved connections (metadata only: name, type, host, port) |
| `qore://probe/latest` | Latest infrastructure probe snapshot (ports, containers, daemons, system) |
| `qore://docker/containers` | Current Docker container list with state and status |
| `qore://docker/images` | Current Docker image list with tags and sizes |
| `qore://system/info` | Current system information (hostname, OS, CPU, memory, disks) |

---

## Prompts

The MCP server provides 4 prompt templates that guide the AI model through common infrastructure analysis tasks.

| Prompt | Parameters | Description |
|--------|-----------|-------------|
| `diagnose_infra` | none | Analyze infrastructure state and identify potential issues |
| `security_audit` | none | Perform a security audit of open ports, services, and firewall rules |
| `container_health` | none | Check Docker container health and resource utilization |
| `db_health_check` | `connection` | Check database health including connections, slow queries, and table sizes |

---

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `QORE_SOCKET_PATH` | Override the daemon Unix socket path | `$XDG_RUNTIME_DIR/qore/qore.sock` |
| `QORE_LOG_LEVEL` | Log level: `debug`, `info`, `warn`, `error` | `info` |

---

## Requirements

- **qore daemon must be running and unlocked** for all MCP tool execution (`qore daemon` or the systemd user unit, then `qore unlock`). An unlocked standalone TUI bridge is a compatibility fallback.
- **All tool families** (SSH, Docker, database, HTTP, system, discovery) are brokered by the daemon and return the locked error while the vault is locked.
- **Docker tools** require Docker daemon access via `/var/run/docker.sock`. Ensure your user is in the `docker` group:
  ```bash
  sudo usermod -aG docker $USER
  ```
- **System tools** require Linux with systemd for service management.
- **Database tools** require a saved connection of type `postgres`, `mysql`, or `mongo` in the vault.
- **SSH tools** require a saved connection of type `ssh` in the vault.
- **HTTP tools** require a saved connection of type `http` in the vault.

---

## Troubleshooting

### "Vault locked — run \"qore unlock\""

The daemon is running but the vault is locked. Run `qore unlock` in an interactive terminal and enter the master password. If you use the TUI, unlocking it forwards the same unlock operation to the daemon.

### "Vault socket authentication failed"

The MCP proxy could not read the current socket token, or the token changed after the daemon was restarted. Verify that the MCP client runs as the same OS user, restart the MCP client after restarting qore, and check that `$XDG_RUNTIME_DIR/qore/daemon.token` exists while the daemon is running. Do not copy the token into client configuration; `qore mcp` reads it automatically.

### "Docker daemon is not available"

Docker is not running or the user lacks permissions to access the Docker socket. Verify Docker is running with `systemctl status docker` and ensure your user is in the `docker` group.

### MCP server not detected by AI client

1. Verify `qore` is in your `PATH` by running `which qore`.
2. If using a full path in the configuration, verify the path is correct.
3. Restart the AI client after updating the MCP configuration.
4. Test the MCP server manually:
   ```bash
   echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}' | qore mcp
   ```

### "qore daemon is not running"

Start it manually with `qore daemon` or install/enable the user unit:

```bash
qore daemon install
systemctl --user daemon-reload
systemctl --user enable --now qore.service
```

### Socket file not created

The daemon socket (`$XDG_RUNTIME_DIR/qore/qore.sock`) is created when the daemon starts, even while the vault is locked. If it does not appear:

1. Run `qore status` and inspect the reported error.
2. Check daemon logs with `journalctl --user -u qore.service` when using systemd.
3. Verify `$XDG_RUNTIME_DIR` exists and is owned by your user.
4. If `QORE_SOCKET_PATH` is set, verify the custom path is valid and the parent directory exists.
