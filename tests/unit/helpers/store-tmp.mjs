/**
 * Shared helpers for storage-core tests (tests/unit/store-*.test.mjs).
 * Not a test file; node --test only picks up store-*.test.mjs.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HELPERS_DIR, '..', '..', '..');

/** Create a temp dir and register cleanup on the test context. */
export async function makeTempDir(t, prefix = 'dsh-mw-store-') {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  });
  return dir;
}

/** Sleep helper for polling tests. */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run fn until it returns truthy or timeout; returns the value or throws. */
export async function waitFor(fn, { timeoutMs = 5000, intervalMs = 10, label = 'condition' } = {}) {
  const start = Date.now();
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    // eslint-disable-next-line no-await-in-loop
    await sleep(intervalMs);
  }
}
