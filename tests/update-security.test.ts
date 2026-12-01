import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import {
  checksumForAsset,
  installValidatedUpdate,
  sha256File,
} from "../src/cli/update.js";

function writeExecutable(path: string, body: string): void {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

async function expectRejects(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  let message = "";
  try {
    await promise;
  } catch (err) {
    message = (err as Error).message;
  }
  expect(message).toMatch(pattern);
}

describe("update checksum validation and rollback", () => {
  let dir = "";
  let dest = "";
  let candidate = "";
  const assetName = "qore-linux-x64";
  const oldBinary = "#!/bin/sh\necho 'Qore v1.0.0'\n";
  const goodBinary = "#!/bin/sh\necho 'Qore v9.9.9'\n";
  const wrongVersionBinary = "#!/bin/sh\necho 'Qore v8.8.8'\n";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "qore-update-test-"));
    dest = join(dir, "qore");
    candidate = join(dir, "qore.new");
    writeExecutable(dest, oldBinary);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("parses standard SHA256SUMS entries including binary-mode markers", () => {
    const hash = "a".repeat(64);
    expect(checksumForAsset(`${hash}  qore-linux-x64\n`, assetName)).toBe(hash);
    expect(checksumForAsset(`${hash} *qore-linux-x64\n`, assetName)).toBe(hash);
    expect(checksumForAsset(`${hash}  qore-darwin-arm64\n`, assetName)).toBe(null);
  });

  it("installs a candidate after checksum and version validation succeed", async () => {
    writeExecutable(candidate, goodBinary);
    const sums = `${sha256Text(goodBinary)}  ${assetName}\n`;
    const result = await installValidatedUpdate({
      candidatePath: candidate,
      destPath: dest,
      assetName,
      sha256sums: sums,
      expectedVersion: "v9.9.9",
    });

    expect(result.sha256).toBe(sha256Text(goodBinary));
    expect(readFileSync(dest, "utf8")).toBe(goodBinary);
    expect(existsSync(`${dest}.bak`)).toBe(false);
    expect(await sha256File(dest)).toBe(sha256Text(goodBinary));
  });

  it("refuses a checksum mismatch before touching the installed binary", async () => {
    writeExecutable(candidate, goodBinary);
    const sums = `${"0".repeat(64)}  ${assetName}\n`;
    await expectRejects(installValidatedUpdate({
      candidatePath: candidate,
      destPath: dest,
      assetName,
      sha256sums: sums,
      expectedVersion: "v9.9.9",
    }), /checksum mismatch/i);

    expect(readFileSync(dest, "utf8")).toBe(oldBinary);
    expect(existsSync(`${dest}.bak`)).toBe(false);
    expect(existsSync(candidate)).toBe(true);
  });

  it("refuses installation when SHA256SUMS has no entry for the asset", async () => {
    writeExecutable(candidate, goodBinary);
    await expectRejects(installValidatedUpdate({
      candidatePath: candidate,
      destPath: dest,
      assetName,
      sha256sums: `${sha256Text(goodBinary)}  qore-other\n`,
      expectedVersion: "v9.9.9",
    }), /entry missing/i);

    expect(readFileSync(dest, "utf8")).toBe(oldBinary);
    expect(existsSync(candidate)).toBe(true);
  });

  it("restores the .bak when the new binary fails version validation", async () => {
    writeExecutable(candidate, wrongVersionBinary);
    const sums = `${sha256Text(wrongVersionBinary)}  ${assetName}\n`;
    await expectRejects(installValidatedUpdate({
      candidatePath: candidate,
      destPath: dest,
      assetName,
      sha256sums: sums,
      expectedVersion: "v9.9.9",
    }), /version check failed/i);

    expect(readFileSync(dest, "utf8")).toBe(oldBinary);
    expect(existsSync(`${dest}.bak`)).toBe(false);
  });
});
