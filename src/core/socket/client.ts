import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

export interface LineSocketClientOptions {
  socketPath: string;
  tokenPath: string;
  timeoutMs?: number;
}

export class LineSocketClient {
  constructor(private readonly opts: LineSocketClientOptions) {}

  async request(op: string, extra: Record<string, unknown> = {}, timeoutMs = this.opts.timeoutMs ?? 5000): Promise<any> {
    return new Promise((resolve) => {
      let settled = false;
      let socketRef: any = null;
      const timer = setTimeout(() => {
        finish({ error: "timeout" });
      }, timeoutMs);

      const closeSocket = (socket: any) => {
        try {
          if (typeof socket?.terminate === "function") socket.terminate();
          else socket?.end();
        } catch {}
      };
      const finish = (value: any) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        closeSocket(socketRef);
        resolve(value);
      };

      try {
        if (!existsSync(this.opts.socketPath)) {
          finish({ error: "socket_unreachable" });
          return;
        }
        let token = "";
        try {
          token = readFileSync(this.opts.tokenPath, "utf8").trim();
        } catch {
          finish({ error: "unauthorized" });
          return;
        }
        if (!token) {
          finish({ error: "unauthorized" });
          return;
        }

        const id = randomUUID();
        const decoder = new TextDecoder();
        let buffer = "";
        const connectPromise = Bun.connect({
          unix: this.opts.socketPath,
          socket: {
            open: (socket: any) => {
              socketRef = socket;
              socket.write(JSON.stringify({ ...extra, v: 1, id, token, op }) + "\n");
            },
            data: (socket: any, chunk: Uint8Array) => {
              buffer += decoder.decode(chunk, { stream: true });
              const lines = buffer.split("\n");
              buffer = lines.pop() ?? "";
              for (const line of lines) {
                if (!line.trim()) continue;
                try {
                  const resp = JSON.parse(line);
                  if (resp.id === id || resp.id === undefined || resp.id === null) {
                    finish(resp);
                    return;
                  }
                } catch {
                  finish({ error: "socket_parse_error" });
                  return;
                }
              }
            },
            end: () => {
              if (!settled) finish({ error: "socket_closed" });
            },
            close: () => {
              if (!settled) finish({ error: "socket_closed" });
            },
            error: () => {
              finish({ error: "socket_unreachable" });
            },
          },
        } as any);
        void connectPromise.then((socket: any) => {
          socketRef = socket;
          if (settled) closeSocket(socket);
        }).catch(() => {
          finish({ error: "socket_unreachable" });
        });
      } catch {
        finish({ error: "socket_unreachable" });
      }
    });
  }
}
