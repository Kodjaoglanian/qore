import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  verifySshHostKey,
  removeSshHostKey,
  sshHostFingerprint,
  findOpenSshHostKey,
} from "../src/core/connections/ssh-host-keys.js";
import { sanitizeSecretOutput, rewriteSudoCommand } from "../src/core/connections/ssh.js";

describe("SSH host key verification", () => {
  let dir = "";
  let knownHosts = "";
  const keyA = Buffer.from("ssh-ed25519-test-key-a");
  const keyB = Buffer.from("ssh-ed25519-test-key-b");

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "qore-ssh-keys-test-"));
    knownHosts = join(dir, "known_hosts");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("trusts a new key on first use and stores its fingerprint", () => {
    const result = verifySshHostKey("Example.COM", 22, keyA, { path: knownHosts, useOpenSshKnownHosts: false });
    expect(result.accepted).toBe(true);
    expect(result.firstUse).toBe(true);
    expect(result.fingerprint).toBe(sshHostFingerprint(keyA));

    const saved = JSON.parse(readFileSync(knownHosts, "utf8"));
    expect(saved.hosts["example.com:22"]).toBe(result.fingerprint);
    expect(statSync(knownHosts).mode & 0o777).toBe(0o600);
  });

  it("accepts the same key on later connections", () => {
    verifySshHostKey("example.com", 22, keyA, { path: knownHosts, useOpenSshKnownHosts: false });
    const result = verifySshHostKey("example.com", 22, keyA, { path: knownHosts, useOpenSshKnownHosts: false });
    expect(result.accepted).toBe(true);
    expect(result.firstUse).toBe(false);
  });

  it("rejects a changed key with a clear mismatch error", () => {
    verifySshHostKey("example.com", 22, keyA, { path: knownHosts, useOpenSshKnownHosts: false });
    const result = verifySshHostKey("example.com", 22, keyB, { path: knownHosts, useOpenSshKnownHosts: false });
    expect(result.accepted).toBe(false);
    expect(result.error).toContain("host key mismatch for example.com:22");
    expect(result.error).toContain(`expected ${sshHostFingerprint(keyA)}`);
    expect(result.error).toContain(`got ${sshHostFingerprint(keyB)}`);
  });

  it("removeSshHostKey permits explicitly re-trusting a rotated key", () => {
    verifySshHostKey("example.com", 22, keyA, { path: knownHosts, useOpenSshKnownHosts: false });
    expect(removeSshHostKey("example.com", 22, { path: knownHosts })).toBe(true);
    const result = verifySshHostKey("example.com", 22, keyB, { path: knownHosts, useOpenSshKnownHosts: false });
    expect(result.accepted).toBe(true);
    expect(result.firstUse).toBe(true);
  });

  it("matches un-hashed OpenSSH known_hosts entries for non-default ports", () => {
    const openSshFile = join(dir, "openssh_known_hosts");
    writeFileSync(openSshFile, `[example.com]:2222 ssh-ed25519 ${keyA.toString("base64")} test\n`);
    expect(findOpenSshHostKey("example.com", 2222, openSshFile)?.equals(keyA)).toBe(true);
    expect(findOpenSshHostKey("example.com", 22, openSshFile)).toBe(null);
  });
});

describe("SSH sudo output sanitization", () => {
  it("rewrites sudo for stdin password input with an empty prompt", () => {
    expect(rewriteSudoCommand("sudo systemctl restart app", "secret")).toBe("sudo -S -p '' systemctl restart app");
    expect(rewriteSudoCommand("echo sudo && sudo true", "secret")).toBe("echo sudo -S -p '' && sudo -S -p '' true");
    expect(rewriteSudoCommand("sudo true", undefined)).toBe("sudo true");
  });

  it("removes every occurrence of the password from stdout and stderr text", () => {
    const output = sanitizeSecretOutput("before secret middle\nsecret after", "secret");
    expect(output).not.toContain("secret");
    expect(output).toContain("[redacted]");
    expect(sanitizeSecretOutput("unchanged", "")).toBe("unchanged");
  });
});
