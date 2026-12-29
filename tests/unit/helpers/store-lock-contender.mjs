/**
 * Test helper: one contended lock acquisition attempt.
 *
 * Usage:
 *   node store-lock-contender.mjs <lockDir> [--timeout=3000] [--grace=60]
 *     [--increment=<file>] [--sleep=0] [--hold=0] [--label=x]
 *
 * With --increment, the holder reads `<file>` JSON `{value}`, sleeps
 * `--sleep`, writes `{value: old+1}` atomically, then releases. This lets
 * tests observe serialisation/lost updates across processes.
 * Prints one `RESULT <json>` line (ok:true with token/sawValue/newValue, or
 * ok:false with code/details). Always exits 0 after printing.
 */
import { readFile } from 'node:fs/promises';
import { acquireLock, releaseLock } from '../../../src/lock.js';
import { writeJsonAtomic } from '../../../src/fsx.js';

const [lockDir, ...rest] = process.argv.slice(2);
const flags = {
  timeout: 3000,
  grace: 60,
  increment: null,
  sleep: 0,
  hold: 0,
  label: '',
  heartbeat: 0,
};
for (const arg of rest) {
  const m = /^--([a-z]+)=(.*)$/.exec(arg);
  if (!m) continue;
  const key = m[1];
  const value = m[2];
  if (key in flags) flags[key] = typeof flags[key] === 'number' ? Number(value) : value;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  const lease = await acquireLock(lockDir, {
    timeoutMs: flags.timeout,
    graceMs: flags.grace,
    pollMinMs: 5,
    pollJitterMs: 10,
    purpose: 'contender',
    label: flags.label,
    heartbeatIntervalMs: flags.heartbeat,
  });
  let sawValue = null;
  let newValue = null;
  if (flags.increment) {
    let current = { value: 0 };
    try {
      current = JSON.parse(await readFile(flags.increment, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    sawValue = current.value;
    newValue = sawValue + 1;
    if (flags.sleep > 0) await wait(flags.sleep);
    await writeJsonAtomic(flags.increment, { value: newValue });
  }
  if (flags.hold > 0) await wait(flags.hold);
  const released = await releaseLock(lease);
  process.stdout.write(
    `RESULT ${JSON.stringify({
      ok: true,
      token: lease.token,
      pid: lease.pid,
      lockDir: lease.lockDir,
      sawValue,
      newValue,
      released: released.released,
      label: flags.label,
    })}\n`,
  );
} catch (err) {
  process.stdout.write(
    `RESULT ${JSON.stringify({
      ok: false,
      code: err.code ?? null,
      message: err.message ?? String(err),
      hint: err.hint ?? null,
      retryable: err.retryable ?? null,
      details: err.details ?? null,
      label: flags.label,
    })}\n`,
  );
}
