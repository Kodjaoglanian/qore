<p align="center">
  <img src="assets/qore-logo.png" alt="Qore" width="320">
</p>

<h3 align="center">Ultra-lightweight, single-binary hybrid infrastructure orchestrator</h3>
<p align="center">Terminal-native TUI with built-in MCP server for AI-driven operations</p>

---

## Table of Contents

1. [Overview](#overview)
2. [Features](#features)
3. [Quick Start](#quick-start)
4. [Installation](#installation)
5. [Usage](#usage)
6. [MCP Server](#mcp-server)
7. [Background MCP / qore daemon](#background-mcp--qore-daemon)
8. [Architecture](#architecture)
8. [Configuration](#configuration)
9. [Development](#development)
10. [Testing](#testing)
11. [Building](#building)
12. [Roadmap](#roadmap)
13. [Contributing](#contributing)
14. [License](#license)

---

## Overview

Qore combines three responsibilities in a single process:

- **Discovery**: Scans local TCP ports, Docker containers via the Unix socket, daemon processes managed by pm2 or systemd, network interfaces, system resources, and running services.
- **Secure Vault**: Stores connection credentials with AES-256-GCM encryption and scrypt key derivation. The master password is never written to disk. A Unix socket bridge exposes the vault to the MCP server without exposing credentials to AI models.
- **Resource Management**: Provides a unified command interface for Redis, PostgreSQL, MySQL, MongoDB, S3-compatible storage, HTTP APIs, SSH servers, and Git repositories using native wire protocols and CLI wrappers instead of vendor-specific tools.

The interface is designed around a persistent command bar, keyboard navigation, and a dark, high-contrast color scheme. A sidebar-driven discovery screen provides at-a-glance infrastructure visibility with section-specific filtering and contextual actions.

---

## Features

### Infrastructure Discovery

- **Auto-Discovery**: Identify running services on local TCP ports without manual configuration.
- **Docker Integration**: Control containers directly through `/var/run/docker.sock`. No `docker` CLI dependency.
- **Daemon Detection**: Scan for pm2 and systemd managed processes.
- **System Monitoring**: CPU, memory, swap, load average, disk usage, and uptime reporting.
- **Network Inspection**: List interfaces, routing tables, and firewall rules.
- **Process Management**: View top processes by CPU usage with kill capability.
- **Service Control**: List and manage systemd services (start, stop, restart).
- **Container Operations**: Start, stop, restart, remove, inspect, view logs, exec commands, and batch actions on containers.
- **Image Management**: List and remove Docker images with prune support.

### Security and Vault

- **Credential Vault**: Encrypt connections at rest with a single master password using scrypt key derivation and AES-256-GCM authenticated encryption.
- **Vault Management**: Change master password and import/export encrypted connection bundles (QOREX1 format).
- **Daemon Socket**: Unix socket (`$XDG_RUNTIME_DIR/qore/qore.sock`, chmod 0600) brokers execution inside the daemon. Every daemon start generates a random authentication token in `daemon.token` (chmod 0600); unauthenticated requests are rejected and credentials never enter the MCP proxy or AI model.

### Connection Management

- **Protocol-Native Drivers**: Redis (RESP), PostgreSQL (wire protocol), MySQL (mysql2), MongoDB (wire protocol), S3-compatible REST, HTTP API, SSH (ssh2), Git (CLI wrapper), and VMware vSphere (REST API).
- **Multi-Connection Tabs**: Open multiple service connections simultaneously and switch between them with Ctrl+Tab or Ctrl+Arrow keys. All tabs stay mounted with state preserved.
- **Multi-Session**: Open multiple sessions of the same connection (for example, two SSH sessions to the same server). Use the `new` command inside any service screen.
- **SSH Toolkit**: File operations, service control, Docker management, SFTP transfer, process and network utilities, security audits, server snapshots, deploy scripts, and Docker Compose management.
- **SSH Interactive Shell**: Open a full interactive bash terminal over SSH directly from Qore. Supports Ctrl+C, Ctrl+D, tab completion, and arrow keys.
- **Connection Groups**: Organize connections into named groups (e.g. production, staging, dev) and open all connections in a group at once.
- **Command Snippets**: Save sequences of commands as reusable snippets and execute them to open all referenced connections.
- **Multi-Service Dashboard**: Consolidated status view of all vault connections with auto-refresh and quick connect.
- **Health Check Dashboard**: Periodic health monitoring with latency sparklines, uptime percentage, and configurable check intervals.

### Developer Experience

- **Keyboard-First TUI**: Type commands, use arrow keys for selection, press Escape to navigate back, and open the fuzzy **Command Palette** (`Ctrl+K`) from any screen.
- **5 TrueColor Themes**: Switch live between `torlink`, `cyber`, `emerald`, `amber`, and `rose` palettes (`theme [name]`), persisted in `~/.qore/config.json`.
- **Inline Ghost Autocomplete**: Shows matching command suggestions inline as you type (`Tab` accepts/cycles, `Ctrl+W` deletes word, `Ctrl+U` clears line).
- **Command History**: Navigate previous commands with Up/Down arrows when the input bar has text.
- **Favorites**: Star frequently used commands with `star <cmd>` and recall them with `favorites`.
- **SSH Command Center & Native PTY**: Split-pane SSH console with 6 quick-filter categories (`1`–`6`), live RAM/Disk meters, and full interactive PTY (`shell`/`edit`) with multi-color ANSI/TrueColor rendering.
- **Local Emulated S3 & Pub/Sub**: Built-in `storage` browser backed by SQLite + `~/.qore/storage/` and `providers` screen to switch between Local and AWS providers and test Pub/Sub topics.
- **Database Tools**: Export table data to CSV, run EXPLAIN query plans, and monitor slow queries across PostgreSQL, MySQL, and MongoDB.
- **S3 Operations**: Upload, download, delete objects, and generate pre-signed URLs with AWS SigV4.
- **Git Repository Management**: Full git operations including branch visualization, staging, committing, merging, rebasing, cherry-picking, blaming, tagging, and remote management with an ASCII branch tree dashboard.
- **Auto-Update Detection & Self-Updating**: Checks GitHub every 6h (cached in `~/.qore/update-check.json`), shows a status bar badge when a new version is out, and updates via `update install` in-TUI or `qore update` CLI. Updates are installed only after matching the release `SHA256SUMS` entry and passing a `--version` smoke check, with rollback to the previous `.bak` binary on failure.
- **Multi-Platform**: Prebuilt binaries for Linux (x64/arm64), macOS (Apple Silicon), and Windows (x64) with native Windows stdin bridge & port/host probes.
- **CI/CD Pipeline**: Automated testing, building, and releasing via GitHub Actions with 4-platform binary compilation.

### MCP Server

- **35 Tools**: SSH, Docker, database, system, discovery, and HTTP operations exposed via JSON-RPC 2.0.
- **5 Resources**: Connections, probe snapshots, containers, images, and system information.
- **4 Prompts**: Infrastructure diagnostics, security audit, container health, and database health check.
- **Zero Credential Exposure**: AI models interact with infrastructure through connection names only. The vault bridge retrieves credentials server-side.

---

## Quick Start

### One-command install (Linux / macOS)

```bash
curl -fsSL https://github.com/Kodjaoglanian/qore/releases/latest/download/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://github.com/Kodjaoglanian/qore/releases/latest/download/install.ps1 | iex
```

This downloads the latest precompiled binary and the release `SHA256SUMS` manifest, verifies the binary before installation, and installs it to `~/.local/bin/qore` (or `%LOCALAPPDATA%\Qore` on Windows). Releases without a matching checksum entry are refused. After installation, run:

```bash
qore
```

### Updating

```bash
qore update
```

### From source

Requirements:

- [Bun](https://bun.sh) runtime (version 1.1 or newer)
- Docker group membership if container management is used (`sudo usermod -aG docker $USER`)

```bash
git clone https://github.com/Kodjaoglanian/qore.git
cd qore
bun install
bun run dev
```

---

## Installation

### One-command install (recommended)

```bash
curl -fsSL https://github.com/Kodjaoglanian/qore/releases/latest/download/install.sh | bash
```

### From source

```bash
git clone https://github.com/Kodjaoglanian/qore.git
cd qore
bun install
bun run build
./qore
```

### Local data directories

Qore creates the following local directories on first run:

```text
~/.qore/
  config.json         # Theme, auto-probe, and update-check preferences
  update-check.json   # Cached latest-release check (6h TTL)
  vault.enc           # Encrypted credential vault
  vault.meta.json     # Vault metadata
  qore.sock           # Unix socket for MCP vault bridge (when unlocked)
  qore.token          # Per-start MCP socket authentication token (when unlocked)
  known_hosts         # SSH trust-on-first-use host key fingerprints
  storage/            # Local emulated S3 objects
  metadata.db         # SQLite metadata for local storage
  favorites.json      # Starred commands
  snippets.json       # Saved command snippets/macros
  health.json         # Health check history and config
  snapshots/          # SSH server state snapshots (JSON)
```

### Docker permissions

If Docker containers are not appearing in the discovery screen, ensure your user is a member of the `docker` group:

```bash
sudo usermod -aG docker $USER
# Log out and log back in for the change to take effect
```

---

## Usage

Launch the application and type commands in the bottom input bar. Press Enter to execute, Escape to go back, and Control-C to quit.

### Global commands

| Command | Description |
|---------|-------------|
| `discover` | Scan ports, Docker containers, daemons, system info, network, processes, and services |
| `connections` | Manage saved service connections |
| `dashboard` | Multi-service status overview (requires unlocked vault) |
| `health` | Health checks with history & sparklines (requires unlocked vault) |
| `storage` | Browse and manage Local Emulated S3 or AWS S3 buckets and objects |
| `providers` | Switch between Local and AWS storage/messaging providers & publish Pub/Sub events |
| `theme [name]` | Cycle or set TrueColor theme (`torlink`, `cyber`, `emerald`, `amber`, `rose`) |
| `update [install]` | Check GitHub for a newer release or install it from inside the TUI |
| `lock` | Lock the vault and zero encryption keys in memory |
| `vault` | Create or unlock the credential vault |
| `wiki` | Open the built-in Qore documentation book |
| `help` | Show the searchable command reference |
| `Ctrl+K` | Open the fuzzy Command Palette from any screen |
| `back` / `esc` | Return to the previous screen |
| `quit` / `exit` / `^c` | Restore terminal and exit Qore from any screen |

### Discovery screen

The discovery screen uses a sidebar layout with 9 sections. Press `1` through `9` or `Tab` to switch sections. Use `Up`/`Down` to navigate within a section.

| Section | Description |
|---------|-------------|
| Overview | System summary, quick stats grid, and disk usage |
| Ports | Open TCP ports with process info |
| Containers | Docker containers with lifecycle actions |
| Images | Docker images with removal and prune |
| Daemons | pm2 and systemd managed processes |
| System | Host information, CPU, memory, disks |
| Network | Interfaces, routes, and firewall rules |
| Procs | Top processes by CPU with kill capability |
| Services | systemd services with control actions |

| Command | Description |
|---------|-------------|
| `start` / `stop` / `restart` | Container lifecycle actions |
| `rm` | Remove selected container or image |
| `logs` | View container or service logs |
| `inspect` | Inspect container details |
| `stats` | Container resource statistics |
| `exec <cmd>` | Execute command inside container |
| `prune` | Remove stopped containers |
| `prune-images` | Remove unused images |
| `kill` / `kill-9` | Terminate selected process |
| `svc-start` / `svc-stop` / `svc-restart` | Control systemd services |
| `svc-logs` | View service logs |
| `batch-start` / `batch-stop` / `batch-restart` | Batch container actions |
| `filter <text>` | Filter current section by text |
| `auto` | Toggle auto-refresh (5 second interval) |
| `refresh` | Re-run the discovery scan |

### UX commands (available on service screens)

| Command | Description |
|---------|-------------|
| `star <command>` | Add a command to favorites |
| `unstar <command>` | Remove a command from favorites |
| `favorites` | List all starred commands |
| `Up/Down` (empty input) | Navigate command list |
| `Up/Down` (with text) | Navigate command history |
| `Tab` | Autocomplete matching commands |
| `Ctrl+Tab` / `Ctrl+Right` | Switch to next connection tab |
| `Ctrl+Left` | Switch to previous connection tab |
| `new` | Open a duplicate session of the current connection |

### Connections screen

| Command | Description |
|---------|-------------|
| `add` | Add a new connection (redis, postgres, mysql, mongo, s3, http, ssh, git, vmware) |
| `connect <n>` | Connect to saved connection number n |
| `test <n>` | Test connection number n |
| `rm <n>` | Remove connection number n |
| `changepw` | Change vault master password |
| `export` | Export connections as encrypted bundle |
| `import` | Import connections from encrypted bundle |
| `groups` | View connection groups |
| `group <name>` | Create a new group |
| `group-add <name>` | Add selected connection to group |
| `group-rm <name>` | Remove a group |
| `group-open <name>` | Open all connections in a group |
| `snippet <name>` | Create a command snippet |
| `snippets` | List saved snippets |
| `run <name>` | Execute a saved snippet (opens all referenced connections) |
| `snippet-rm <name>` | Remove a snippet |

### Dashboard screen

| Command | Description |
|---------|-------------|
| `connect <n>` | Connect to connection number n |
| `refresh` | Re-check all connections |
| `auto` | Toggle auto-refresh (10 second interval) |
| `back` / `esc` | Return to welcome screen |

### Health check screen

| Command | Description |
|---------|-------------|
| `refresh` / `check` | Run health checks on all connections |
| `monitor` | Toggle continuous monitoring |
| `interval <s>` | Set check interval (5-3600 seconds) |
| `clear` | Clear all health history |
| `connect <n>` | Connect to connection number n |
| `back` / `esc` | Return to welcome screen |

### Service screen (common commands)

| Command | Description |
|---------|-------------|
| `info` | Show service information |
| `logs [service]` | View service logs (SSH: journalctl, Redis: SLOWLOG, Postgres: pg_stat_activity, MySQL: processlist, Mongo: getLog, HTTP: /logs endpoint) |
| `logs docker <container>` | View Docker container logs (SSH only) |
| `refresh` | Reconnect and reload data |
| `back` / `esc` | Return to connections screen |

### Service screen (database commands)

| Command | Description |
|---------|-------------|
| `tables <db>` | List tables or collections |
| `desc <db> <table>` | Describe table structure |
| `count <db> <table>` | Count rows or documents |
| `sample <db> <t> [n]` | Show sample rows (default 10) |
| `size <db>` | Show table sizes |
| `indexes <db> <table>` | List indexes |
| `views <db>` | List views |
| `funcs <db>` | List functions |
| `conns` | Show active connections |
| `queries` | Show running queries |
| `query <db> <sql>` | Run a custom query |
| `export <db> <table>` | Export table data to CSV file |
| `explain <db> <sql>` | Run EXPLAIN query plan analysis |
| `slow-queries` | Show slow queries (pg_stat_statements, mysql.slow_log, MongoDB profiler) |

### Redis commands

| Command | Description |
|---------|-------------|
| `get <key>` | Get value for key |
| `set <k> <v>` | Set key to value |
| `del <key>` | Delete a key |
| `keys <pattern>` | List keys matching pattern |
| `flushdb` | Clear the current database |
| `info` | Show Redis server info |
| `logs` | Show SLOWLOG and INFO stats |

### S3 commands

| Command | Description |
|---------|-------------|
| `ls <bucket>` | List objects in bucket |
| `mkbucket <name>` | Create a new bucket |
| `rmbucket <name>` | Delete a bucket |
| `upload <local> <bucket/key>` | Upload a local file to S3 |
| `download <bucket/key> <local>` | Download an S3 object to local file |
| `rm <bucket> <key>` | Delete an object from a bucket |
| `presign <bucket> <key>` | Generate a pre-signed URL (1 hour expiry) |

### HTTP API commands

| Command | Description |
|---------|-------------|
| `get <path>` | Send GET request |
| `post <path> <body>` | Send POST request with JSON body |
| `put <path> <body>` | Send PUT request with JSON body |
| `patch <path> <body>` | Send PATCH request with JSON body |
| `delete <path>` | Send DELETE request |
| `logs` | Probe /logs, /health, /status endpoints |

### SSH commands

| Command | Description |
|---------|-------------|
| `shell` | Open an interactive bash terminal over SSH (Ctrl+D to exit) |
| `exec <command>` | Execute a shell command over SSH (interactive PTY) |
| `sysinfo` | Show system information (uname, hostname, uptime, disk, memory) |
| `disk` | Show disk usage (`df -h`) |
| `mem` | Show memory usage (`free -h`) |
| `procs` | List running processes (`ps aux`) |
| `net` | Show listening ports (`ss -tlnp`) |
| `ports` | Show listening ports with process info (top 50) |
| `firewall [status\|allow\|deny\|enable\|disable]` | UFW firewall management |
| `top` | Show top processes by CPU usage |
| `netstat` | Show active network connections |
| `tail <file> [-f]` | Tail a file (optionally follow in real-time) |
| `edit <file>` | Open a file in nano/vim via PTY |
| `security-audit` | Run 8-point security checklist (SSH config, firewall, fail2ban, updates, ports, logins) |
| `snapshot` | Save server state to local JSON file (disk, mem, procs, services, ports, uptime, kernel) |
| `diff <snap1> <snap2>` | Compare two snapshot files line-by-line |
| `deploy <script>` | Run a deploy script via PTY with real-time output |
| `git-status` | Find git repos on server and show status and recent commits |
| `compose <up\|down\|ps\|logs\|restart\|pull> [service]` | Manage Docker Compose |
| `ls [path]` | List directory contents (`ls -la`) |
| `cat <file>` | View file contents (first 500 lines) |
| `find <pattern> [path]` | Search for files by name |
| `du [path]` | Disk usage by subdirectory (sorted) |
| `services` | List running systemd services |
| `svc <action> <name>` | Start/stop/restart/status/enable/disable a service |
| `docker ps` | List all Docker containers |
| `docker images` | List Docker images |
| `docker stats` | Show Docker container resource stats |
| `docker logs [-f] <ctr>` | View or follow container logs |
| `docker <start\|stop\|restart\|rm> <ctr>` | Manage a Docker container |
| `users` | Show currently logged-in users |
| `cron` | List crontab entries |
| `env` | List environment variables |
| `pkgs [search]` | List or search installed packages (dpkg/rpm/pacman) |
| `kill <pid> [signal]` | Send a signal to a process |
| `ping <host>` | Ping a host (4 packets) |
| `upload <local> <remote>` | Upload a file via SFTP |
| `download <remote> <local>` | Download a file via SFTP |
| `logs [service]` | View system logs (journalctl or syslog) |
| `logs docker <container>` | View Docker container logs |
| `reboot yes` | Reboot the remote machine (requires explicit confirmation) |
| `shutdown yes` | Shut down the remote machine (requires explicit confirmation) |

### SSH host key and sudo safety

SSH connections use trust-on-first-use (TOFU) host key verification. The first observed host key fingerprint is stored in `~/.qore/known_hosts` (owner-only permissions). Later connections are rejected if the key changes, with an error containing the expected and received `SHA256:` fingerprints. Un-hashed entries from the user's OpenSSH `~/.ssh/known_hosts` are also recognized; hashed OpenSSH entries are ignored because they cannot be enumerated.

If a server key rotation is legitimate, verify the new fingerprint out-of-band, then remove the `host:port` entry from `~/.qore/known_hosts` (or remove that file to reset all Qore TOFU entries) and connect again. The exported `removeSshHostKey(host, port)` helper performs the same removal programmatically.

Commands containing `sudo` are rewritten to read the password from stdin with an empty prompt (`sudo -S -p ''`). Qore sends the password once, avoids allocating a PTY for non-interactive sudo execution, and redacts the password from stdout/stderr before returning or displaying output.

### Git commands

| Command | Description |
|---------|-------------|
| `status` | Show staged, unstaged, and untracked files |
| `diff [--staged]` | Show working tree or staged diff |
| `diff <b1> <b2>` | Show diff between two branches |
| `log` | Show commit graph with ASCII branch tree |
| `branches` | List all branches with ahead/behind counts |
| `checkout <branch>` | Switch to a branch |
| `branch <name>` | Create and switch to a new branch |
| `branch -d <name>` | Delete a branch |
| `stage [files...]` | Stage specific files or all changes |
| `unstage [files...]` | Unstage specific files or all changes |
| `commit <message>` | Create a commit |
| `amend [message]` | Amend the last commit |
| `merge <branch>` | Merge a branch into the current branch |
| `rebase <branch>` | Rebase current branch onto another branch |
| `fetch [remote]` | Fetch from remote |
| `pull [remote] [branch]` | Pull from remote |
| `push [remote] [branch]` | Push to remote |
| `cherry-pick <hash>` | Cherry-pick a commit |
| `revert <hash>` | Revert a commit |
| `blame <file>` | Show blame information for a file |
| `tags` | List all tags |
| `tag <name> [message]` | Create a new tag |
| `remotes` | List all remotes |
| `remote-add <name> <url>` | Add a new remote |
| `exec <git args...>` | Run any raw git command |

---

## MCP Server

Qore includes a built-in [Model Context Protocol](https://modelcontextprotocol.io) server for AI clients (Claude, Cursor, Windsurf, and others). `qore mcp` keeps the same stdio interface and tool schemas, but it is now a **secretless proxy**: the daemon owns the vault and executes every tool.

```text
+-------------+   JSON-RPC/stdio   +-------------+   Unix socket (v1)   +--------------+
|  AI client  | <----------------> |  qore mcp   | <------------------> | qore daemon  |
|             |                    |  no secrets |  qore.sock + token   | vault + exec |
+-------------+                    +-------------+                      +--------------+
```

- The **daemon** decrypts the vault after an explicit unlock and executes SSH, Docker, database, HTTP, system, and discovery operations.
- The **MCP proxy** validates tool arguments and forwards `exec` requests. It never receives passwords, private keys, tokens, or connection strings.
- The **AI model** only uses connection names and receives operation results. Known vault secret values are redacted before results cross the socket.
- If no daemon is reachable, an unlocked standalone TUI can still expose the same `exec` protocol as a compatibility bridge. When the daemon exists, the TUI is a client and does not open a competing bridge.

### MCP quick start

```bash
qore daemon        # or use the systemd user unit below
qore unlock
qore status
```

Then keep the existing client configuration:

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

### MCP security model

- Socket: `$XDG_RUNTIME_DIR/qore/qore.sock` (`0600`; runtime directory `0700`), override with `QORE_SOCKET_PATH`.
- Token: random 256-bit token at `$XDG_RUNTIME_DIR/qore/daemon.token` (`0600`), regenerated on every start and removed on shutdown.
- Linux peers are checked with `SO_PEERCRED`; other Unix platforms rely on the runtime directory, socket permissions, and token.
- Public responses do not include connection secrets. The legacy public `get_connection` operation was removed.
- `get_connection_for_edit` remains only for trusted TUI editing/interactive sessions. Same-user processes are not cryptographically distinguishable from the TUI, so this is a documented same-user trade-off.
- Locking the daemon closes the SSH connection pool, zeros the in-memory key, and discards decrypted connection data.

See [docs/mcp.md](docs/mcp.md) for the full protocol, threat model, tools, resources, and client configuration examples.

---

## Background MCP / qore daemon

The daemon lets MCP keep working when the TUI is not open.

### Install the systemd user unit (Linux)

```bash
qore daemon install
systemctl --user daemon-reload
systemctl --user enable --now qore.service
```

`qore daemon install` only writes `~/.config/systemd/user/qore.service` and prints the commands above; it does not run `systemctl` for you. Use `qore daemon install --print` to inspect the unit without writing it. `qore daemon uninstall` removes the unit file and prints the disable command.

The unit runs the current binary in foreground mode with `Restart=on-failure`, `UMask=0077`, `LimitCORE=0`, `NoNewPrivileges=yes`, `PrivateTmp=yes`, `LockPersonality=yes`, and `RestrictSUIDSGID=yes`. It intentionally does not use `MemoryDenyWriteExecute` because Bun needs JIT memory.

### Unlock once per session

```bash
qore unlock     # hidden password prompt
qore status     # daemon pid, vault state, version, uptime
qore lock       # explicit lock
```

The vault stays unlocked until `qore lock` or the end of the login session. There is deliberately no inactivity timeout, screen-lock listener, or suspend listener. Without systemd linger, the user manager stops the daemon at logout/reboot/shutdown, so the key disappears and the vault is locked again. Closing the TUI does **not** lock the daemon.

### Troubleshooting

- `qore daemon is not running` — start it with `qore daemon` or `systemctl --user start qore`.
- `Vault locked — run "qore unlock"` — run `qore unlock` in an interactive terminal.
- Check logs with `journalctl --user -u qore.service` when using systemd.
- The daemon is Unix-only. On Windows run the TUI standalone; daemon installation reports a clear unsupported-platform error.
- `qore daemon` refuses a second instance with `qore daemon already running (pid N)`.

---

## Architecture

```text
src/
  index.tsx              # Entry point
  core/
    config.ts            # Persistent user config (theme, auto-probe, update checks)
    updater.ts           # Background GitHub release check & 6h cache
    types.ts             # Shared interfaces
    orchestrator.ts      # Central discovery engine
    probe/
      network.ts         # TCP port scanner
      docker.ts          # Docker Unix socket client
      daemon.ts          # pm2/systemd scanner
      system.ts          # System info (CPU, memory, disks)
      processes.ts       # Process listing and kill
      services.ts        # systemd service control
      network-info.ts    # Interfaces, routes, firewall
    providers/
      localS3.ts         # Local emulated S3 provider
      awsS3.ts           # AWS S3 provider
      messaging.ts       # In-memory Pub/Sub
    vault/
      crypto.ts          # scrypt + AES-256-GCM
      vault.ts           # Atomic encrypted vault file manager
      broker.ts          # Locked/unlocked vault owner
      handler.ts         # Versioned vault operation handler
      remote-vault.ts    # TUI facade over the daemon
      socket-bridge.ts   # Standalone TUI compatibility bridge
    socket/
      client.ts          # Newline-JSON socket client
      server.ts          # Token/framing/stale socket/SO_PEERCRED core
    connections/
      manager.ts         # Connection manager factory + QuickStatus
      redis.ts           # Redis RESP driver
      s3.ts              # S3-compatible REST driver
      postgres.ts        # PostgreSQL wire driver
      mysql.ts           # MySQL driver (mysql2)
      mongo.ts           # MongoDB wire driver
      http.ts            # HTTP API manager (generic REST)
      ssh.ts             # SSH remote manager (ssh2)
      git.ts             # Git repository manager (CLI wrapper)
      vmware.ts          # VMware vSphere REST API driver
    snippets.ts          # Command snippet persistence
    health.ts            # Health check history and sparklines
  mcp/
    index.ts             # MCP server entry point
    server.ts            # JSON-RPC 2.0 server (stdio transport)
    protocol.ts          # JSON-RPC types and error codes
    registry.ts          # Tool registration and dispatch
    vault-client.ts      # Secretless daemon/bridge socket client
    resources.ts         # MCP resource providers
    prompts.ts           # MCP prompt templates
    config.ts            # MCP config and env var helpers
    tools/
      ssh.ts             # SSH tools (6)
      docker.ts          # Docker tools (11)
      database.ts        # Database tools (5)
      system.ts          # System tools (7)
      discover.ts        # Discovery tools (7)
      http.ts            # HTTP tools (4)
  cli/
    update.ts            # Self-update and CLI argument handling
    daemon.ts            # daemon/unlock/lock/status CLI commands
  daemon/
    index.ts             # Foreground daemon lifecycle and signals
    lockfile.ts          # Single-instance PID lock
    executor.ts          # In-daemon MCP tool execution
    notify.ts            # Rate-limited notify-send helper
    systemd.ts           # systemd user unit generation
  ui/
    App.tsx              # Root TUI component (Command Palette, themes, tabs, update check)
    theme.ts             # Multi-theme 24-bit TrueColor palettes
    utils.ts             # Pure UI helpers (meters, fuzzy matching)
    stdin-bridge.ts      # Windows ConPTY/Bun stdin readable bridge
    service-helpers.ts   # SSH command catalog, metrics parser, overlay syntax colors
    WelcomeScreen.tsx    # Live telemetry strip & interactive menu
    DiscoverScreen.tsx   # Discovery results (sidebar layout)
    ConnectionsScreen.tsx# Connection management (groups, snippets)
    DashboardScreen.tsx  # Multi-service status dashboard
    HealthScreen.tsx     # Health check dashboard with sparklines
    ServiceScreen.tsx    # Split-pane service console & SSH Command Center
    HelpScreen.tsx       # Searchable command reference
    WikiScreen.tsx       # Built-in GitHub Wiki reader
    StorageScreen.tsx    # Local/AWS S3 bucket & object browser
    ProvidersScreen.tsx  # Hybrid provider switcher & Pub/Sub tester
    components/          # Reusable UI primitives (CommandPalette, Spinner, MeterBar, TerminalOverlay...)
    hooks/               # Terminal size and input hooks
  tests/
    core.test.ts         # Core crypto, vault, and theme tests
    features.test.ts     # Themes, config, LocalS3, Pub/Sub, health, Windows & SSH helper tests
```

### Design principles

- **Bun-native**: Prefer built-in Bun APIs such as `bun:sqlite`, `Bun.serve`, and `Bun.write` over heavier Node.js alternatives.
- **Protocol-level**: Connect to services through their native wire protocols instead of wrapping CLI tools.
- **Single binary**: The application compiles into one executable with `bun build --compile`.
- **Zero-config discovery**: The first run can scan the environment without manual configuration files.
- **Credential isolation**: AI models receive connection names and operation results, never secrets. The MCP process is a secretless proxy; only the daemon opens protocol connections, over a token-authenticated Unix socket with same-user peer checks on Linux.

---

## Configuration

### Environment variables

| Variable | Description | Default |
|----------|-------------|---------|
| `HOME` | Used to locate `~/.qore` and `~/.aws/credentials` | System home directory |
| `QORE_SOCKET_PATH` | Override the daemon socket path | `$XDG_RUNTIME_DIR/qore/qore.sock` |
| `QORE_LOG_LEVEL` | MCP server log level | `info` |

### AWS credentials

For cloud S3 mode, place credentials in the standard location:

```text
~/.aws/credentials
```

Use the `[default]` profile unless the provider is extended to support named profiles.

### Local storage

- Objects: `~/.qore/storage/`
- Metadata: `~/.qore/metadata.db` (SQLite via bun:sqlite)

---

## Development

```bash
# Run the TUI with hot reload
bun run dev

# Run the TypeScript compiler in check mode
bun run tsc

# Run the test suite
bun test
```

### Project scripts

| Script | Description |
|--------|-------------|
| `dev` | Run the TUI in development mode |
| `start` | Run the TUI (alias for dev) |
| `build` | Prebuild patches and compile to single binary |
| `tsc` | TypeScript type checking (no emit) |
| `test` | Run the test suite |
| `pretag` | Run tsc + tests before tagging |
| `release:patch` | Validate, bump patch version, tag, and push |
| `release:minor` | Validate, bump minor version, tag, and push |

---

## Testing

Tests are written with `bun:test` across the files in `tests/`:

```bash
bun test
```

Current test areas:

- Multi-theme TrueColor palettes, config persistence, and threshold colors
- scrypt key derivation determinism, AES-256-GCM encryption/decryption, and vault lifecycle
- Local emulated S3 (`LocalS3Provider`) and in-memory Pub/Sub (`LocalPubSub`)
- Health check history, sparklines, and update detection (`compareVersions`, `checkForUpdate` cache/offline)
- Windows stdin bridge, `netstat` parser, SSH metrics parser, and UI helpers
- Vault socket token authentication, permissions, live/stale socket handling, and scoped connection serialization
- SSH TOFU host key verification/retrust and sudo password redaction
- Update checksum parsing, verification, version smoke checks, and `.bak` rollback
- Daemon lock/socket/token lifecycle, fragmented protocol frames, systemd unit generation, notification rate limits, MCP proxy errors, per-family daemon execution, secret redaction, and TUI daemon-client operations

---

## Building

```bash
bun run build
```

This produces a single `qore` binary in the project root. The binary can be moved to any directory in `PATH`.

### CI/CD Pipeline

The project uses 3 GitHub Actions workflows:

- **CI** (`ci.yml`): Runs `tsc` + tests + build smoke test on every push/PR to `main`.
- **Build** (`build.yml`): Reusable workflow that compiles binaries for 4 platforms with caching and smoke tests.
- **Release** (`release.yml`): Triggered by tag push `v*.*.*`. Builds all platforms, verifies artifacts, generates a `SHA256SUMS` manifest covering every binary, auto-generates changelog, and creates GitHub Release.

Bun version is pinned to `1.2.0` for reproducible builds.

### Releasing

```bash
# Patch release (automated: tsc + test + bump + tag + push)
bun run release:patch

# Minor release
bun run release:minor
```

The CI pipeline handles the rest: building, changelog generation, and GitHub Release creation.

---

## Roadmap

### Implemented

- Core network probe (TCP port scanner)
- Docker Unix socket integration
- Terminal-native welcome screen
- Secure credential vault (AES-256-GCM + scrypt)
- Connection managers for Redis, S3-compatible storage, PostgreSQL, MySQL, MongoDB, HTTP API, SSH, Git repositories, and VMware vSphere
- Connections and service screens
- Vault password change flow in the UI
- Encrypted connection import and export (QOREX1 bundle format)
- Multi-platform builds (Linux x64/arm64, macOS arm64, Windows x64)
- Self-updating via `qore update`
- Service log aggregation (SSH, Redis, Postgres, MySQL, Mongo, HTTP, VMware)
- SSH toolkit: file operations, service control, Docker management, SFTP transfer, process and network utilities
- SSH management: ports, firewall, top, netstat, tail, edit, docker logs -f
- UX improvements: command history, Tab autocomplete, favorites, multi-connection tabs
- Database features: export to CSV, EXPLAIN query plan, slow queries monitoring
- S3 operations: upload, download, delete objects, pre-signed URLs (AWS SigV4)
- Security and infrastructure: security-audit, server snapshots, snapshot diff
- DevOps: deploy scripts, git-status, Docker Compose management
- Multi-connection: all tabs rendered simultaneously, state preserved on switch
- Multi-connection: Ctrl+Tab / Ctrl+Arrows switching, close command to disconnect
- Multi-session: multiple sessions of same connection (unique sessionId, `new` command)
- CI/CD: 3-workflow pipeline with cache, smoke tests, pinned bun, automated releases
- Discovery screen: sidebar layout with 9 sections, filtering, auto-refresh, batch actions
- Discovery screen: process management, service control, container stats, Docker exec
- MCP server: 35 tools, 5 resources, 4 prompts over JSON-RPC 2.0 (stdio)
- MCP vault bridge: Unix socket with 0600 permissions, credential isolation
- MCP documentation: docs/mcp.md, config examples for Claude Desktop, Cursor, Windsurf
- Git repository management: branch tree visualization, staging, committing, merging, rebasing, cherry-picking, blaming, tagging, remote management
- SSH interactive shell: full bash terminal with Ctrl+D exit, tab completion, arrow keys
- Connection groups: organize connections, batch open, group tags in list view
- Command snippets: save and replay command sequences across connections
- Multi-service dashboard: consolidated status overview with auto-refresh
- Health check dashboard: periodic monitoring with sparklines, uptime %, configurable intervals
- VMware vSphere connection manager: VM power control, snapshots, hosts, datastores, networks, events, alarms, task monitoring
- 5 TrueColor themes, `Ctrl+K` Command Palette, inline ghost autocomplete, and split-pane SSH Command Center
- Local emulated S3 and Pub/Sub providers (`storage` and `providers` screens)
- Automatic update detection with 6h cache and in-TUI `update install`
- MCP SSH connection pooling with per-call `[timing]` breakdown
- Background vault daemon with secretless MCP proxy, systemd user unit, session unlock, and TUI daemon-client mode

### Planned

- Multi-architecture CI matrix for ARM native builds
- Expanded test coverage (connection managers, SSH commands, UI components)
- Linting (eslint/biome) in CI pipeline
- WebSocket transport for MCP server
- MCP sampling support for AI-driven remediation

---

## Contributing

Please read [CONTRIBUTING.md](CONTRIBUTING.md) for details about the code of conduct, development workflow, and how to submit pull requests.

---

## License

This project is released under the MIT License. See [LICENSE](LICENSE) for the full text.
