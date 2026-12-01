export type NotifySend = (args: string[]) => void;

function defaultNotifySend(args: string[]): void {
  Bun.spawn(["notify-send", ...args], { stdout: "ignore", stderr: "ignore" });
}

export interface LockedNotifierOptions {
  send?: NotifySend;
  now?: () => number;
  minIntervalMs?: number;
  log?: (message: string) => void;
}

/** Rate-limited desktop notification helper; absence of notify-send is non-fatal. */
export function createLockedNotifier(opts: LockedNotifierOptions = {}): () => void {
  const minIntervalMs = opts.minIntervalMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const send = opts.send ?? defaultNotifySend;
  let lastSent = -Infinity;

  return () => {
    const current = now();
    if (current - lastSent < minIntervalMs) return;
    lastSent = current;
    try {
      send([
        "Qore vault locked",
        'Run "qore unlock" to enable MCP infrastructure operations',
      ]);
    } catch (err) {
      opts.log?.(`notify-send unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
}
