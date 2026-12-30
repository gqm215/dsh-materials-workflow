/**
 * Run-lock protocol tests (PR-01 / spec §4.3.3, B-04, TEST-STORE-01/02/10/14).
 *
 * Rev4 semantics under test: mkdir lock dir + owner.json + diagnostic-only
 * heartbeat; grace wait for missing/half-written owner; NEVER break a live
 * lock by TTL/heartbeat; only same-hostname ESRCH (provably dead) takeover;
 * rename-to-quarantine competition; release only on matching token and never
 * via unlink of the original path.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import {
  acquireLock,
  acquireRunLock,
  assertOwned,
  breakStaleLock,
  heartbeat,
  inspectLock,
  inspectTakeoverClaim,
  isPidAlive,
  isPidProvablyDead,
  isValidOwnerRecord,
  isValidTakeoverClaim,
  migrateLockDir,
  pidLiveness,
  readHeartbeatAgeMs,
  readOwnerRecord,
  readTakeoverClaim,
  releaseLock,
  runLockDir,
  startLockDir,
  takeoverClaimDir,
  tryReadOwner,
  withLock,
  withMigrateLock,
  withRunLock,
  withStartLock,
} from '../../src/lock.js';
import { MaterialsError } from '../../src/errors.js';
import { pathExists, renameWithRetry, writeJsonAtomic } from '../../src/fsx.js';
import { isIsoUtc } from '../../src/time.js';
import { HELPERS_DIR, makeTempDir, sleep, waitFor } from './helpers/store-tmp.mjs';
import { killChild, parseResult, sendLine, spawnNode, waitForLine } from './helpers/store-proc.mjs';

const { join } = path;
const HOLDER = join(HELPERS_DIR, 'store-lock-holder.mjs');
const CONTENDER = join(HELPERS_DIR, 'store-lock-contender.mjs');

function ownerPath(lockDir) {
  return join(lockDir, 'owner.json');
}

async function writeOwner(lockDir, owner) {
  await writeJsonAtomic(ownerPath(lockDir), {
    schemaVersion: 1,
    token: 'owner-token',
    pid: process.pid,
    hostname: os.hostname(),
    acquiredAt: new Date().toISOString(),
    purpose: 'test-fixture',
    ...owner,
  });
}

/** Spawn a short-lived process, wait for it to exit, return its provably-dead pid. */
async function makeDeadPid() {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore', windowsHide: true });
  await new Promise((resolve) => child.on('close', resolve));
  const pid = child.pid;
  await waitFor(() => pidLiveness(pid) === 'dead', { timeoutMs: 5000, label: `pid ${pid} to be provably dead` });
  return pid;
}

async function quarantineLeftovers(lockDir) {
  const parent = path.dirname(lockDir);
  let entries;
  try {
    entries = await readdir(parent);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const base = path.basename(lockDir);
  return entries.filter((name) => name.startsWith(`${base}.quarantine.`) || name.startsWith(`${base}.release.`));
}

/** Entries related to the takeover claim (`<lockDir>.takeover`, its release quarantine). */
async function takeoverLeftovers(lockDir) {
  const parent = path.dirname(lockDir);
  const base = path.basename(lockDir);
  let entries;
  try {
    entries = await readdir(parent);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return entries.filter((name) => name === `${base}.takeover` || name.startsWith(`${base}.takeover.`));
}

/* -------------------------------------------------------------------------- */
/* Basic mutual exclusion + LOCK_TIMEOUT diagnostics                          */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-02 基本互斥：A 持锁时 B 等待并 LOCK_TIMEOUT（含 lockPath/owner/hbAgeMs/人工提示）；释放后可再获取', async (t) => {
  const dir = await makeTempDir(t);
  const lockDir = join(dir, 'run', '.workflow', 'lock');

  const A = await acquireLock(lockDir, { purpose: 'test-A', heartbeatIntervalMs: 0 });
  assert.match(A.token, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(A.lockDir, path.resolve(lockDir));
  assert.equal(A.pid, process.pid);
  assert.equal(A.hostname, os.hostname());
  assert.equal(A.purpose, 'test-A');
  assert.equal(isIsoUtc(A.acquiredAt), true);
  assert.equal(A.released, false);

  // owner.json shape per §4.3.3
  const rawOwner = JSON.parse(await readFile(ownerPath(lockDir), 'utf8'));
  assert.deepEqual(rawOwner, {
    schemaVersion: 1,
    token: A.token,
    pid: process.pid,
    hostname: os.hostname(),
    acquiredAt: A.acquiredAt,
    purpose: 'test-A',
  });
  assert.equal(isValidOwnerRecord(rawOwner), true);
  assert.deepEqual(await readOwnerRecord(lockDir), { owner: rawOwner, state: 'ok' });

  const info = await inspectLock(lockDir);
  assert.equal(info.exists, true);
  assert.equal(info.ownerState, 'ok');
  assert.equal(info.ownerValid, true);
  assert.equal(info.owner.token, A.token);
  assert.equal(info.sameHost, true);
  assert.equal(info.pidAlive, true);
  assert.equal(info.pidLiveness, 'alive');
  assert.equal(info.takeoverAllowed, false);
  assert.equal(typeof info.hbAgeMs, 'number');
  assert.ok(info.hbAgeMs >= 0 && info.hbAgeMs < 60_000, `hbAgeMs=${info.hbAgeMs}`);

  // B waits and times out; no TTL/heartbeat breaking.
  const diagnostics = [];
  const started = Date.now();
  await assert.rejects(
    () =>
      acquireLock(lockDir, {
        timeoutMs: 160,
        graceMs: 40,
        purpose: 'B',
        heartbeatIntervalMs: 0,
        onDiagnostic: (d) => diagnostics.push(d),
      }),
    (err) => {
      assert.ok(err instanceof MaterialsError);
      assert.equal(err.code, 'LOCK_TIMEOUT');
      assert.equal(err.retryable, true);
      assert.equal(err.details.lockPath, path.resolve(lockDir));
      assert.equal(err.details.owner.token, A.token);
      assert.equal(err.details.owner.pid, process.pid);
      assert.equal(typeof err.details.hbAgeMs, 'number');
      assert.ok(err.details.waitedMs >= 100, `waitedMs=${err.details.waitedMs}`);
      assert.match(err.hint, /手工删除/);
      assert.match(err.hint, /TTL/);
      assert.match(err.message, /超时/);
      return true;
    },
  );
  assert.ok(Date.now() - started >= 120, 'waiter must actually wait until the timeout');
  assert.equal((await tryReadOwner(lockDir)).token, A.token, 'A still owns the lock');
  assert.deepEqual(diagnostics.filter((d) => String(d.type).startsWith('takeover')), []);

  // Heartbeat is diagnostic-only and token-checked.
  const hb = await A.heartbeat();
  assert.equal(isIsoUtc(hb.at), true);
  await assert.rejects(
    () => heartbeat(lockDir, { token: 'not-my-token' }),
    (err) => err.code === 'LOCK_LOST' && err.details.reason === 'heartbeat-token-mismatch' && err.details.actualOwner.token === A.token,
  );

  // Normal release removes the lock directory and is idempotent on the lease.
  const released = await A.release();
  assert.equal(released.released, true);
  assert.equal(released.cleaned, true);
  assert.equal(released.lockPath, path.resolve(lockDir));
  await assert.rejects(() => stat(lockDir), (err) => err.code === 'ENOENT');
  assert.deepEqual(await A.release(), { released: false, alreadyReleased: true, lockPath: path.resolve(lockDir) });
  assert.deepEqual(await quarantineLeftovers(lockDir), []);

  // B can acquire after release.
  const B = await acquireLock(lockDir, { purpose: 'B-after', timeoutMs: 1000, graceMs: 40, heartbeatIntervalMs: 0 });
  assert.notEqual(B.token, A.token);
  await releaseLock(B);

  // withLock success, error propagation, and release failure (lock stolen in body).
  const value = await withLock(lockDir, async (lease) => {
    assert.equal((await tryReadOwner(lockDir)).token, lease.token);
    return 42;
  }, { heartbeatIntervalMs: 0 });
  assert.equal(value, 42);
  assert.equal(await tryReadOwner(lockDir), null);

  const boom = new Error('boom from critical section');
  await assert.rejects(
    () => withLock(lockDir, async () => {
      throw boom;
    }, { heartbeatIntervalMs: 0 }),
    (err) => err === boom,
  );
  assert.equal(await tryReadOwner(lockDir), null, 'lock released even when fn throws');

  await assert.rejects(
    () => withLock(lockDir, async () => {
      // Simulate external deletion of our lock while in the critical section.
      await rm(lockDir, { recursive: true, force: true });
      return 'done';
    }, { heartbeatIntervalMs: 0 }),
    (err) => err.code === 'LOCK_LOST',
  );
  assert.equal(await tryReadOwner(lockDir), null);

  // Path helpers and lock-order wrappers (start/migrate outer, run inner).
  assert.equal(runLockDir(join(dir, 'runs', 'r1')), join(dir, 'runs', 'r1', '.workflow', 'lock'));
  assert.equal(startLockDir(join(dir, '_dsh')), join(dir, '_dsh', '.start.lock'));
  assert.equal(migrateLockDir(join(dir, '_dsh')), join(dir, '_dsh', '.migrate.lock'));
  assert.equal(await withRunLock(join(dir, 'runs', 'r2'), async (lease) => {
    assert.equal(lease.lockDir, runLockDir(join(dir, 'runs', 'r2')));
    return 'run-ok';
  }, { heartbeatIntervalMs: 0 }), 'run-ok');
  assert.equal(await withStartLock(join(dir, '_dsh'), async (lease) => {
    assert.equal(lease.lockDir, startLockDir(join(dir, '_dsh')));
    assert.equal(lease.purpose, 'start');
    return 'start-ok';
  }, { heartbeatIntervalMs: 0 }), 'start-ok');
  assert.equal(await withMigrateLock(join(dir, '_dsh'), async (lease) => {
    assert.equal(lease.lockDir, migrateLockDir(join(dir, '_dsh')));
    assert.equal(lease.purpose, 'migrate');
    return 'migrate-ok';
  }, { heartbeatIntervalMs: 0 }), 'migrate-ok');
  assert.equal(await withRunLock(join(dir, 'runs', 'r3'), () => acquireRunLock(join(dir, 'runs', 'r3'), { timeoutMs: 50, graceMs: 10 }), { heartbeatIntervalMs: 0 }).catch((err) => err.code), 'LOCK_TIMEOUT', 'nested run lock is not reentrant');
  await assert.rejects(() => stat(runLockDir(join(dir, 'runs', 'r3'))), (err) => err.code === 'ENOENT');
});

/* -------------------------------------------------------------------------- */
/* TTL/heartbeat must never break a live lock                                 */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-14 活持有者心跳停滞远超 TTL/grace：不得破锁，超时 LOCK_TIMEOUT 且带陈旧 hbAgeMs', async (t) => {
  const dir = await makeTempDir(t);
  const lockDir = join(dir, 'run', '.workflow', 'lock');
  const A = await acquireLock(lockDir, { purpose: 'stalled-live', heartbeatIntervalMs: 0 });

  // Simulate a stalled/synchronously-blocked holder: heartbeat is very old,
  // but the PID is alive. Old rev3 TTL semantics would have broken this lock.
  const old = new Date(Date.now() - 180_000);
  await utimes(join(lockDir, 'heartbeat'), old, old);

  const info = await inspectLock(lockDir);
  assert.equal(info.pidAlive, true);
  assert.equal(info.takeoverAllowed, false);
  assert.equal(info.heartbeatStale, true);
  assert.ok(info.hbAgeMs >= 170_000, `hbAgeMs=${info.hbAgeMs}`);
  const age = await readHeartbeatAgeMs(lockDir, { owner: info.owner });
  assert.ok(age >= 170_000);

  const diagnostics = [];
  const started = Date.now();
  await assert.rejects(
    () =>
      acquireLock(lockDir, {
        timeoutMs: 280,
        graceMs: 60,
        pollMinMs: 5,
        pollJitterMs: 10,
        heartbeatIntervalMs: 0,
        onDiagnostic: (d) => diagnostics.push(d),
      }),
    (err) => {
      assert.equal(err.code, 'LOCK_TIMEOUT');
      assert.equal(err.details.owner.token, A.token);
      assert.ok(err.details.hbAgeMs >= 170_000, 'timeout reports the (stale) heartbeat age for diagnostics');
      assert.match(err.hint, /不会按心跳\/TTL 自动破活锁/);
      return true;
    },
  );
  assert.ok(Date.now() - started >= 250);
  assert.equal((await tryReadOwner(lockDir)).token, A.token, 'live lock must remain untouched');
  assert.deepEqual(diagnostics.filter((d) => String(d.type).startsWith('takeover')), []);
  assert.equal((await stat(lockDir)).isDirectory(), true);

  // breakStaleLock also refuses: alive means alive, regardless of heartbeat age.
  const refused = await breakStaleLock(lockDir);
  assert.equal(refused.broken, false);
  assert.equal(refused.reason, 'owner-alive');
  assert.equal((await tryReadOwner(lockDir)).token, A.token);

  await releaseLock(A);
  assert.deepEqual(await quarantineLeftovers(lockDir), []);
});

/* -------------------------------------------------------------------------- */
/* Missing / half-written owner.json: grace wait, never auto-break            */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-14 半写/空 owner.json：grace 内等待不破锁，grace 后仍无合法 owner 也不破锁（只能超时）', async (t) => {
  const dir = await makeTempDir(t);
  const lockDir = join(dir, 'half', '.workflow', 'lock');
  await mkdir(lockDir, { recursive: true });

  // (a) Half-written owner record (e.g. creator crashed mid-write).
  await writeFile(ownerPath(lockDir), '{"schemaVersion":1,"token":"half-writ');
  const diagnostics = [];
  let observedAtEnd = 0;
  const started = Date.now();
  await assert.rejects(
    () =>
      acquireLock(lockDir, {
        timeoutMs: 300,
        graceMs: 120,
        gracePollMs: 25,
        pollMinMs: 5,
        pollJitterMs: 10,
        heartbeatIntervalMs: 0,
        onDiagnostic: (d) => diagnostics.push(d),
      }),
    (err) => {
      observedAtEnd = Date.now();
      assert.equal(err.code, 'LOCK_TIMEOUT');
      assert.equal(err.details.lockPath, path.resolve(lockDir));
      assert.equal(err.details.owner, null, 'no valid owner can be reported');
      assert.equal(typeof err.details.hbAgeMs, 'number');
      assert.ok(err.details.waitedMs >= 100, `waitedMs=${err.details.waitedMs}`);
      return true;
    },
  );
  assert.ok(observedAtEnd - started >= 120, 'waiter must honour the grace window before deciding');
  assert.equal(await readFile(ownerPath(lockDir), 'utf8'), '{"schemaVersion":1,"token":"half-writ', 'the half-written record is left for the creator/manual recovery');
  assert.deepEqual(diagnostics.filter((d) => String(d.type).startsWith('takeover')), []);
  assert.equal(await readOwnerRecord(lockDir).then((r) => r.state), 'invalid');
  await rm(lockDir, { recursive: true, force: true });

  // (b) Empty lock dir (creator crashed right after mkdir): grace expires,
  // owner is still null, but the lock is NOT broken — only LOCK_TIMEOUT.
  const emptyLock = join(dir, 'empty', '.workflow', 'lock');
  await mkdir(emptyLock, { recursive: true });
  const startedB = Date.now();
  await assert.rejects(
    () =>
      acquireLock(emptyLock, {
        timeoutMs: 360,
        graceMs: 100,
        gracePollMs: 20,
        pollMinMs: 5,
        pollJitterMs: 10,
        heartbeatIntervalMs: 0,
      }),
    (err) => {
      assert.equal(err.code, 'LOCK_TIMEOUT');
      assert.equal(err.details.owner, null);
      assert.equal(typeof err.details.hbAgeMs, 'number');
      assert.match(err.hint, /手工删除/);
      return true;
    },
  );
  assert.ok(Date.now() - startedB >= 100);
  assert.equal((await stat(emptyLock)).isDirectory(), true, 'empty lock dir must not be auto-removed');
  assert.equal(await tryReadOwner(emptyLock), null);

  // (c) Creator is slow: half-written record, then a valid owner appears
  // during grace; waiter waits for the live owner and only acquires after
  // release. ("grace 内等待，不破锁，写完后可正常获取")
  const slowLock = join(dir, 'slow', '.workflow', 'lock');
  await mkdir(slowLock, { recursive: true });
  await writeFile(ownerPath(slowLock), '{"schema');
  const startedC = Date.now();
  const waiter = acquireLock(slowLock, {
    timeoutMs: 4000,
    graceMs: 500,
    gracePollMs: 20,
    pollMinMs: 5,
    pollJitterMs: 10,
    heartbeatIntervalMs: 0,
    purpose: 'waiter-C',
  });
  await sleep(80);
  assert.equal(await tryReadOwner(slowLock), null, 'half-written owner treated as no owner');
  const lateOwner = {
    schemaVersion: 1,
    token: 'late-owner-token',
    pid: process.pid, // live owner
    hostname: os.hostname(),
    acquiredAt: new Date().toISOString(),
    purpose: 'slow-creator',
  };
  await writeJsonAtomic(ownerPath(slowLock), lateOwner);
  const ownerWrittenAt = Date.now();
  await sleep(150);
  assert.equal((await tryReadOwner(slowLock)).token, 'late-owner-token', 'waiter must not have broken the slow creator');
  // Slow creator releases via the same quarantine-rename protocol.
  const releaseQ = `${slowLock}.release.late-owner-token`;
  // The waiter is concurrently reading the lock directory, so Windows may
  // transiently report EPERM on rename; production release retries the same way.
  await renameWithRetry(slowLock, releaseQ, { retries: 8, platform: process.platform });
  await rm(releaseQ, { recursive: true, force: true });
  const acquired = await waiter;
  const acquiredAt = Date.now();
  assert.notEqual(acquired.token, 'late-owner-token');
  assert.ok(acquiredAt - ownerWrittenAt >= 120, 'waiter only acquired after the slow creator released');
  assert.ok(acquiredAt - startedC >= 200);
  assert.equal((await tryReadOwner(slowLock)).token, acquired.token);
  await releaseLock(acquired);
  assert.deepEqual(await quarantineLeftovers(slowLock), []);
});

/* -------------------------------------------------------------------------- */
/* Only same-host ESRCH may take over; EPERM / other host / unknown never     */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-02 仅同机 ESRCH 可接管；EPERM 视为存活、不同 hostname/未知活性不接管；breakStaleLock 保守', async (t) => {
  const dir = await makeTempDir(t);
  const deadPid = await makeDeadPid();

  // PID liveness contract.
  assert.equal(pidLiveness(process.pid), 'alive');
  assert.equal(isPidAlive(process.pid), true);
  assert.equal(pidLiveness(deadPid), 'dead');
  assert.equal(isPidProvablyDead(deadPid), true);
  assert.equal(isPidAlive(deadPid), false);
  assert.equal(pidLiveness(0), 'unknown');
  assert.equal(pidLiveness(-5), 'unknown');
  assert.equal(pidLiveness(1.5), 'unknown');
  const eperm = () => {
    const err = new Error('EPERM');
    err.code = 'EPERM';
    throw err;
  };
  assert.equal(pidLiveness(12345, { kill: eperm }), 'alive', 'EPERM means alive');
  assert.equal(pidLiveness(12345, { kill: () => { const e = new Error('ESRCH'); e.code = 'ESRCH'; throw e; } }), 'dead');
  assert.equal(pidLiveness(12345, { kill: () => { const e = new Error('EINVAL'); e.code = 'EINVAL'; throw e; } }), 'unknown');
  assert.equal(isValidOwnerRecord({ schemaVersion: 1, token: 't', pid: 1, hostname: 'h' }), true);
  assert.equal(isValidOwnerRecord({ token: 't', pid: 1, hostname: 'h' }), true);
  assert.equal(isValidOwnerRecord({ schemaVersion: 2, token: 't', pid: 1, hostname: 'h' }), false);
  assert.equal(isValidOwnerRecord({ schemaVersion: 1, token: '', pid: 1, hostname: 'h' }), false);
  assert.equal(isValidOwnerRecord({ schemaVersion: 1, token: 't', pid: 0, hostname: 'h' }), false);
  assert.equal(isValidOwnerRecord({ schemaVersion: 1, token: 't', pid: 1, hostname: '' }), false);
  assert.equal(isValidOwnerRecord(null), false);

  // (1) Same hostname + ESRCH => takeover allowed and succeeds, one quarantine.
  const deadLock = join(dir, 'dead', '.workflow', 'lock');
  await mkdir(deadLock, { recursive: true });
  await writeOwner(deadLock, { token: 'dead-token', pid: deadPid, hostname: os.hostname() });

  assert.equal((await inspectLock(deadLock)).takeoverAllowed, true);
  assert.equal((await inspectLock(deadLock)).pidLiveness, 'dead');

  const B = await acquireLock(deadLock, {
    timeoutMs: 2000,
    graceMs: 30,
    pollMinMs: 5,
    pollJitterMs: 10,
    heartbeatIntervalMs: 0,
    purpose: 'taker',
  });
  assert.notEqual(B.token, 'dead-token');
  assert.equal((await tryReadOwner(deadLock)).token, B.token);
  assert.deepEqual(await quarantineLeftovers(deadLock), [], 'dead lock quarantine is cleaned up');
  await releaseLock(B);

  // (2) Same hostname but EPERM => alive => never take over; breakStaleLock also refuses.
  const epermLock = join(dir, 'eperm', '.workflow', 'lock');
  await mkdir(epermLock, { recursive: true });
  await writeOwner(epermLock, { token: 'eperm-token', pid: deadPid, hostname: os.hostname() });
  await assert.rejects(
    () => acquireLock(epermLock, { timeoutMs: 150, graceMs: 30, pollMinMs: 5, pollJitterMs: 10, heartbeatIntervalMs: 0, kill: eperm }),
    (err) => err.code === 'LOCK_TIMEOUT' && err.details.owner.token === 'eperm-token',
  );
  assert.equal((await tryReadOwner(epermLock)).token, 'eperm-token');
  const epermBreak = await breakStaleLock(epermLock, { kill: eperm });
  assert.deepEqual({ broken: epermBreak.broken, reason: epermBreak.reason }, { broken: false, reason: 'owner-alive' });
  assert.equal((await tryReadOwner(epermLock)).token, 'eperm-token');
  await rm(epermLock, { recursive: true, force: true });

  // (3) Different hostname => never take over, even with a dead PID.
  const remoteLock = join(dir, 'remote', '.workflow', 'lock');
  await mkdir(remoteLock, { recursive: true });
  await writeOwner(remoteLock, { token: 'remote-token', pid: deadPid, hostname: `${os.hostname()}-other-host` });
  await assert.rejects(
    () => acquireLock(remoteLock, { timeoutMs: 150, graceMs: 30, pollMinMs: 5, pollJitterMs: 10, heartbeatIntervalMs: 0 }),
    (err) => err.code === 'LOCK_TIMEOUT' && err.details.owner.token === 'remote-token' && err.details.owner.hostname === `${os.hostname()}-other-host`,
  );
  assert.equal((await tryReadOwner(remoteLock)).token, 'remote-token');
  const remoteBreak = await breakStaleLock(remoteLock);
  assert.deepEqual({ broken: remoteBreak.broken, reason: remoteBreak.reason }, { broken: false, reason: 'different-hostname' });
  assert.equal((await tryReadOwner(remoteLock)).token, 'remote-token');
  await rm(remoteLock, { recursive: true, force: true });

  // (4) Unknown liveness (unexpected kill error) => never take over.
  const unknownLock = join(dir, 'unknown', '.workflow', 'lock');
  await mkdir(unknownLock, { recursive: true });
  await writeOwner(unknownLock, { token: 'unknown-token', pid: deadPid, hostname: os.hostname() });
  const weirdKill = () => {
    const err = new Error('EINVAL');
    err.code = 'EINVAL';
    throw err;
  };
  await assert.rejects(
    () => acquireLock(unknownLock, { timeoutMs: 140, graceMs: 25, pollMinMs: 5, pollJitterMs: 10, heartbeatIntervalMs: 0, kill: weirdKill }),
    (err) => err.code === 'LOCK_TIMEOUT' && err.details.owner.token === 'unknown-token',
  );
  const unknownBreak = await breakStaleLock(unknownLock, { kill: weirdKill });
  assert.deepEqual({ broken: unknownBreak.broken, reason: unknownBreak.reason }, { broken: false, reason: 'liveness-unknown' });
  assert.equal((await tryReadOwner(unknownLock)).token, 'unknown-token');
  await rm(unknownLock, { recursive: true, force: true });

  // (5) breakStaleLock on a live lock / empty lock dir / provably dead lock.
  const liveLock = join(dir, 'live', '.workflow', 'lock');
  const liveLease = await acquireLock(liveLock, { heartbeatIntervalMs: 0 });
  const liveBreak = await breakStaleLock(liveLock);
  assert.deepEqual({ broken: liveBreak.broken, reason: liveBreak.reason }, { broken: false, reason: 'owner-alive' });
  assert.equal((await tryReadOwner(liveLock)).token, liveLease.token);
  await releaseLock(liveLease);

  const emptyLock = join(dir, 'empty2', '.workflow', 'lock');
  await mkdir(emptyLock, { recursive: true });
  const emptyBreak = await breakStaleLock(emptyLock);
  assert.deepEqual({ broken: emptyBreak.broken, reason: emptyBreak.reason }, { broken: false, reason: 'owner-missing-or-invalid' });
  assert.equal((await stat(emptyLock)).isDirectory(), true);

  const deadLock2 = join(dir, 'dead2', '.workflow', 'lock');
  await mkdir(deadLock2, { recursive: true });
  await writeOwner(deadLock2, { token: 'dead-token-2', pid: deadPid, hostname: os.hostname() });
  const broken = await breakStaleLock(deadLock2);
  assert.equal(broken.broken, true);
  assert.equal(broken.reason, 'owner-process-dead-esrch');
  assert.equal(broken.owner.token, 'dead-token-2');
  await assert.rejects(() => stat(deadLock2), (err) => err.code === 'ENOENT');
  assert.deepEqual(await quarantineLeftovers(deadLock2), []);
  const afterBreak = await acquireLock(deadLock2, { heartbeatIntervalMs: 0 });
  await releaseLock(afterBreak);
});

/* -------------------------------------------------------------------------- */
/* Release token matching / LOCK_LOST leaves others' locks untouched          */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-14 release 仅在 token 匹配时删除；不匹配/锁被替换时 LOCK_LOST 且不修改锁目录', async (t) => {
  const dir = await makeTempDir(t);
  const lockDir = join(dir, 'r', '.workflow', 'lock');
  const A = await acquireLock(lockDir, { purpose: 'A', heartbeatIntervalMs: 0 });
  const ownerBefore = await readFile(ownerPath(lockDir), 'utf8');

  // (1) Same lock dir, wrong token => LOCK_LOST; nothing touched.
  await assert.rejects(
    () => releaseLock({ lockDir, token: 'wrong-token' }),
    (err) => {
      assert.equal(err.code, 'LOCK_LOST');
      assert.equal(err.retryable, false);
      assert.equal(err.details.lockPath, path.resolve(lockDir));
      assert.equal(err.details.expectedToken, 'wrong-token');
      assert.equal(err.details.actualOwner.token, A.token);
      assert.equal(err.details.reason, 'token-mismatch');
      return true;
    },
  );
  assert.equal(await readFile(ownerPath(lockDir), 'utf8'), ownerBefore, 'owner.json must be untouched');
  assert.equal((await tryReadOwner(lockDir)).token, A.token);
  assert.deepEqual(await quarantineLeftovers(lockDir), []);

  // (2) Wrong-token heartbeat writes nothing.
  const hbPath = join(lockDir, 'heartbeat');
  const hbBefore = (await stat(hbPath)).mtimeMs;
  await sleep(20);
  await assert.rejects(() => heartbeat(lockDir, { token: 'wrong-token' }), (err) => err.code === 'LOCK_LOST');
  assert.equal((await stat(hbPath)).mtimeMs, hbBefore, 'heartbeat with wrong token must not touch heartbeat');

  // (3) Lock externally replaced by a new holder: old lease release => LOCK_LOST,
  // new holder's lock directory and owner.json stay intact.
  const stolenQ = `${lockDir}.external.${process.pid}`;
  await rename(lockDir, stolenQ);
  await rm(stolenQ, { recursive: true, force: true });
  const B = await acquireLock(lockDir, { purpose: 'B', heartbeatIntervalMs: 0 });
  const bOwnerBefore = await readFile(ownerPath(lockDir), 'utf8');
  await assert.rejects(
    () => A.release(),
    (err) => err.code === 'LOCK_LOST' && err.details.actualOwner.token === B.token && err.details.reason === 'token-mismatch',
  );
  assert.equal(A.lost, true);
  assert.equal(await readFile(ownerPath(lockDir), 'utf8'), bOwnerBefore, "B's lock must remain untouched");
  assert.equal((await tryReadOwner(lockDir)).token, B.token);
  assert.deepEqual(await quarantineLeftovers(lockDir), []);

  // B releases cleanly afterwards; only quarantine names (not the original) were ever removed.
  const bReleased = await releaseLock(B);
  assert.equal(bReleased.released, true);
  assert.equal(bReleased.cleaned, true);
  await assert.rejects(() => stat(lockDir), (err) => err.code === 'ENOENT');
  assert.deepEqual(await quarantineLeftovers(lockDir), []);
});

/* -------------------------------------------------------------------------- */
/* BL-2: stale-observation TOCTOU, takeover claim, lease-lost observability   */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-14 stale observation（BL-2）：C 观察到 A 死亡后 N 合法取得锁 → C 不得抢走 N 的锁', async (t) => {
  const dir = await makeTempDir(t);
  const deadPid = await makeDeadPid();
  const lockDir = join(dir, 'stale', '.workflow', 'lock');
  await mkdir(lockDir, { recursive: true });
  await writeOwner(lockDir, { token: 'observed-dead-A', pid: deadPid, hostname: os.hostname() });

  const diagnostics = [];
  let nLease = null;
  let observed = null;
  const C = acquireLock(lockDir, {
    timeoutMs: 700,
    graceMs: 20,
    pollMinMs: 5,
    pollJitterMs: 10,
    heartbeatIntervalMs: 0,
    purpose: 'slow-C',
    onDiagnostic: (d) => diagnostics.push(d),
    beforeTakeover: async ({ observedOwner }) => {
      // C has already observed A as provably dead and is about to attempt
      // takeover. Before C claims/renames: B clears A's dead lock and N
      // legally acquires the lock (the exact BL-2 counterexample schedule).
      if (nLease) return;
      observed = observedOwner;
      const q = `${lockDir}.quarantine.simulated-B`;
      await renameWithRetry(lockDir, q, { retries: 5 });
      await rm(q, { recursive: true, force: true });
      nLease = await acquireLock(lockDir, { timeoutMs: 1000, graceMs: 20, heartbeatIntervalMs: 0, purpose: 'N' });
    },
  });

  await assert.rejects(C, (err) => {
    assert.equal(err.code, 'LOCK_TIMEOUT');
    assert.equal(err.details.owner.token, nLease.token);
    assert.equal(err.details.takeoverClaim, undefined, 'claim was released after abandoning');
    return true;
  });
  assert.ok(observed, 'C observed the dead owner before N acquired');
  assert.equal(observed.token, 'observed-dead-A');
  assert.ok(nLease, 'N acquired the lock in the stale window');

  // N's lock was never moved/stolen: still at lockDir with N's token, N still owns it.
  assert.equal((await tryReadOwner(lockDir)).token, nLease.token);
  await nLease.assertOwned();
  await nLease.heartbeat();
  assert.equal(nLease.lost, false, 'N must not be marked lost');
  assert.equal(nLease.lostReason, null);

  // C re-read the owner under its claim, saw N (changed/alive) and abandoned.
  assert.ok(
    diagnostics.some((d) => d.type === 'takeover-abandoned-owner-changed'),
    `expected owner-changed abandon, got ${JSON.stringify(diagnostics.map((d) => d.type))}`,
  );
  assert.equal(diagnostics.some((d) => d.type === 'takeover-completed'), false, 'C must not perform a takeover');
  assert.deepEqual(await takeoverLeftovers(lockDir), [], 'C released its claim directory');
  assert.deepEqual(await quarantineLeftovers(lockDir), [], 'no quarantine/release leftovers');

  // A fresh waiter sees a live N and times out; N releases cleanly.
  await assert.rejects(
    () => acquireLock(lockDir, { timeoutMs: 120, graceMs: 20, pollMinMs: 5, pollJitterMs: 10, heartbeatIntervalMs: 0 }),
    (err) => err.code === 'LOCK_TIMEOUT' && err.details.owner.token === nLease.token,
  );
  const rel = await nLease.release();
  assert.equal(rel.released, true);
  await assert.rejects(() => stat(lockDir), (err) => err.code === 'ENOENT');
});

test('TEST-STORE-14 claim 下重读 owner：已变化/半写/存活均放弃接管且不移动锁目录（BL-2）', async (t) => {
  const dir = await makeTempDir(t);
  const deadPid = await makeDeadPid();

  // (1) Owner record changed to another (still dead) owner between observation and claim re-read.
  {
    const lockDir = join(dir, 'changed', '.workflow', 'lock');
    await mkdir(lockDir, { recursive: true });
    await writeOwner(lockDir, { token: 'observed-A', pid: deadPid, hostname: os.hostname() });
    const diags = [];
    let hookRan = false;
    const res = await breakStaleLock(lockDir, {
      onDiagnostic: (d) => diags.push(d),
      beforeTakeover: async () => {
        if (hookRan) return;
        hookRan = true;
        // Another dead owner B replaced the record (e.g. it took over then died).
        await writeOwner(lockDir, { token: 'changed-B', pid: deadPid, hostname: os.hostname() });
      },
    });
    assert.equal(res.broken, false);
    assert.equal(res.reason, 'owner-changed');
    assert.ok(diags.some((d) => d.type === 'takeover-abandoned-owner-changed'));
    assert.equal(diags.some((d) => d.type === 'takeover-completed'), false);
    assert.equal((await tryReadOwner(lockDir)).token, 'changed-B', 'lockDir was not moved; still the changed owner');
    assert.deepEqual(await takeoverLeftovers(lockDir), [], 'claim released after abandoning');
    assert.deepEqual(await quarantineLeftovers(lockDir), [], 'no quarantine was created');

    // A fresh observer of the changed-but-dead owner may take over normally.
    const fresh = await acquireLock(lockDir, {
      timeoutMs: 1500,
      graceMs: 20,
      pollMinMs: 5,
      pollJitterMs: 10,
      heartbeatIntervalMs: 0,
      purpose: 'fresh',
    });
    assert.notEqual(fresh.token, 'changed-B');
    assert.equal((await tryReadOwner(lockDir)).token, fresh.token);
    await releaseLock(fresh);
    assert.deepEqual(await quarantineLeftovers(lockDir), []);
  }

  // (2) Owner record becomes half-written before the claim holder re-reads:
  // abandon; never rename a lock directory with an invalid/uninitialized owner.
  {
    const lockDir = join(dir, 'half', '.workflow', 'lock');
    await mkdir(lockDir, { recursive: true });
    await writeOwner(lockDir, { token: 'observed-half', pid: deadPid, hostname: os.hostname() });
    const diags = [];
    let hookRan = false;
    const res = await breakStaleLock(lockDir, {
      onDiagnostic: (d) => diags.push(d),
      beforeTakeover: async () => {
        if (hookRan) return;
        hookRan = true;
        await writeFile(ownerPath(lockDir), '{"schemaVersion":1,"token":"half-writ');
      },
    });
    assert.equal(res.broken, false);
    assert.equal(res.reason, 'owner-invalid-or-missing');
    assert.ok(diags.some((d) => d.type === 'takeover-abandoned-owner-invalid'));
    assert.equal(diags.some((d) => d.type === 'takeover-completed'), false);
    assert.equal((await stat(lockDir)).isDirectory(), true, 'lockDir with a half-written owner must not be renamed');
    assert.equal(await readFile(ownerPath(lockDir), 'utf8'), '{"schemaVersion":1,"token":"half-writ');
    assert.deepEqual(await takeoverLeftovers(lockDir), []);
    assert.deepEqual(await quarantineLeftovers(lockDir), []);
    await rm(lockDir, { recursive: true, force: true });
  }

  // (3) Same token observed dead, but under the claim the owner is alive
  // (liveness re-check / PID reuse): abandon and leave the lock alone.
  {
    const lockDir = join(dir, 'alive', '.workflow', 'lock');
    await mkdir(lockDir, { recursive: true });
    await writeOwner(lockDir, { token: 'observed-alive', pid: deadPid, hostname: os.hostname() });
    const diags = [];
    let hookRan = false;
    const res = await breakStaleLock(lockDir, {
      onDiagnostic: (d) => diags.push(d),
      beforeTakeover: async () => {
        if (hookRan) return;
        hookRan = true;
        // Same token, but the PID is now alive.
        await writeOwner(lockDir, { token: 'observed-alive', pid: process.pid, hostname: os.hostname() });
      },
    });
    assert.equal(res.broken, false);
    assert.equal(res.reason, 'owner-alive');
    assert.ok(diags.some((d) => d.type === 'takeover-abandoned-owner-alive'));
    assert.equal(diags.some((d) => d.type === 'takeover-completed'), false);
    assert.equal((await tryReadOwner(lockDir)).token, 'observed-alive');
    assert.equal((await tryReadOwner(lockDir)).pid, process.pid);
    assert.deepEqual(await takeoverLeftovers(lockDir), []);
    assert.deepEqual(await quarantineLeftovers(lockDir), []);
    await rm(lockDir, { recursive: true, force: true });
  }
});

test('TEST-STORE-14 陈旧 takeover claim 不自动打破：超时带 claim 路径/人工提示；空/半写 claim 同样阻塞；手工移除后可接管（BL-2）', async (t) => {
  const dir = await makeTempDir(t);
  const deadPid = await makeDeadPid();
  const lockDir = join(dir, 'staleclaim', '.workflow', 'lock');
  await mkdir(lockDir, { recursive: true });
  await writeOwner(lockDir, { token: 'dead-A', pid: deadPid, hostname: os.hostname() });
  const claimDir = takeoverClaimDir(lockDir);
  await mkdir(claimDir, { recursive: true });
  const staleClaim = {
    schemaVersion: 1,
    pid: deadPid,
    hostname: os.hostname(),
    token: 'stale-claim',
    createdAt: '2026-12-30T01:00:00.000Z',
  };
  await writeJsonAtomic(join(claimDir, 'claim.json'), staleClaim);
  assert.equal(isValidTakeoverClaim(staleClaim), true);

  // Diagnostics only: the claim's PID is provably dead, yet the claim is NOT broken.
  const claimInfo = await inspectTakeoverClaim(lockDir);
  assert.deepEqual(
    { exists: claimInfo.exists, claimState: claimInfo.claimState, token: claimInfo.claim.token, pidLiveness: claimInfo.pidLiveness },
    { exists: true, claimState: 'ok', token: 'stale-claim', pidLiveness: 'dead' },
  );
  const lockInfo = await inspectLock(lockDir);
  assert.equal(lockInfo.takeoverAllowed, true);
  assert.equal(lockInfo.takeoverBlockedByClaim, true);
  assert.equal(lockInfo.takeoverClaim.claim.token, 'stale-claim');
  assert.equal((await readTakeoverClaim(lockDir)).token, 'stale-claim');

  const diags = [];
  const started = Date.now();
  await assert.rejects(
    () =>
      acquireLock(lockDir, {
        timeoutMs: 280,
        graceMs: 20,
        pollMinMs: 5,
        pollJitterMs: 10,
        heartbeatIntervalMs: 0,
        onDiagnostic: (d) => diags.push(d),
      }),
    (err) => {
      assert.equal(err.code, 'LOCK_TIMEOUT');
      assert.equal(err.details.owner.token, 'dead-A');
      assert.equal(err.details.takeoverClaim.claimPath, claimDir);
      assert.equal(err.details.takeoverClaim.claim.token, 'stale-claim');
      assert.equal(err.details.takeoverClaim.claimState, 'ok');
      assert.match(err.hint, /claim/);
      assert.match(err.hint, /手工删除/);
      assert.match(err.hint, /不会自动打破/);
      return true;
    },
  );
  assert.ok(Date.now() - started >= 240);
  // Nothing was auto-removed: lock dir, dead owner record, claim dir and claim.json intact.
  assert.equal((await tryReadOwner(lockDir)).token, 'dead-A');
  assert.equal((await readTakeoverClaim(lockDir)).token, 'stale-claim');
  assert.equal(await pathExists(claimDir), true);
  assert.deepEqual(diags.filter((d) => String(d.type).startsWith('takeover')), [], 'no takeover attempt while the claim exists');

  // breakStaleLock also refuses and reports claim-busy with the manual hint.
  const denied = await breakStaleLock(lockDir, { timeoutMs: 120, claimPollMs: 20 });
  assert.equal(denied.broken, false);
  assert.equal(denied.reason, 'claim-busy');
  assert.equal(denied.claimPath, claimDir);
  assert.match(denied.hint, /手工删除/);
  assert.equal((await tryReadOwner(lockDir)).token, 'dead-A');
  assert.equal(await pathExists(claimDir), true);

  // Operator removes the stale claim manually => takeover now succeeds.
  await rm(claimDir, { recursive: true, force: true });
  const lease = await acquireLock(lockDir, {
    timeoutMs: 1500,
    graceMs: 20,
    pollMinMs: 5,
    pollJitterMs: 10,
    heartbeatIntervalMs: 0,
    purpose: 'after-manual',
  });
  assert.notEqual(lease.token, 'dead-A');
  assert.equal((await tryReadOwner(lockDir)).token, lease.token);
  assert.deepEqual(await takeoverLeftovers(lockDir), []);
  await releaseLock(lease);

  // (b) Claim dir with missing/half-written claim.json is still an existing
  // claim: it blocks, is reported with its state, and is never auto-broken.
  const lockDir2 = join(dir, 'emptyclaim', '.workflow', 'lock');
  await mkdir(lockDir2, { recursive: true });
  await writeOwner(lockDir2, { token: 'dead-A2', pid: deadPid, hostname: os.hostname() });
  const claimDir2 = takeoverClaimDir(lockDir2);
  await mkdir(claimDir2, { recursive: true });
  const info2 = await inspectTakeoverClaim(lockDir2);
  assert.deepEqual({ exists: info2.exists, claimState: info2.claimState }, { exists: true, claimState: 'missing' });
  await assert.rejects(
    () => acquireLock(lockDir2, { timeoutMs: 200, graceMs: 20, pollMinMs: 5, pollJitterMs: 10, heartbeatIntervalMs: 0 }),
    (err) => err.code === 'LOCK_TIMEOUT' && err.details.takeoverClaim.claimState === 'missing' && /不会自动打破/.test(err.hint),
  );
  assert.equal((await tryReadOwner(lockDir2)).token, 'dead-A2');
  assert.equal(await pathExists(claimDir2), true);
  await writeFile(join(claimDir2, 'claim.json'), '{"schemaVersion":1,"token":"half');
  const info3 = await inspectTakeoverClaim(lockDir2);
  assert.deepEqual({ exists: info3.exists, claimState: info3.claimState }, { exists: true, claimState: 'invalid' });
  const denied2 = await breakStaleLock(lockDir2, { timeoutMs: 80, claimPollMs: 20 });
  assert.deepEqual({ broken: denied2.broken, reason: denied2.reason }, { broken: false, reason: 'claim-busy' });
  assert.equal((await tryReadOwner(lockDir2)).token, 'dead-A2');
  await rm(lockDir2, { recursive: true, force: true });
});

test('TEST-STORE-14 lease lost：心跳/断言/定时器 token mismatch 均置 lease.lost=true 并抛 LOCK_LOST；withLock 不静默成功（BL-2）', async (t) => {
  const dir = await makeTempDir(t);
  const lockDir = join(dir, 'lost', '.workflow', 'lock');

  // (1) assertOwned healthy; external removal detected by manual heartbeat AND assertOwned.
  const A = await acquireLock(lockDir, { heartbeatIntervalMs: 0, purpose: 'A-lost' });
  assert.equal(await assertOwned(A).then((owner) => owner.token), A.token);
  assert.equal(A.lost, false);
  assert.equal(A.isLost(), false);
  const qA = `${lockDir}.stolen.${process.pid}.a`;
  await renameWithRetry(lockDir, qA, { retries: 5 });
  await rm(qA, { recursive: true, force: true });
  await assert.rejects(
    () => A.heartbeat(),
    (err) => err.code === 'LOCK_LOST' && err.details.reason === 'heartbeat-token-mismatch' && err.details.actualOwner === null,
  );
  assert.equal(A.lost, true, 'manual heartbeat token mismatch marks the lease lost');
  assert.equal(A.lostReason, 'heartbeat-token-mismatch');
  assert.equal(A.isLost(), true);
  await assert.rejects(
    () => A.assertOwned(),
    (err) => err.code === 'LOCK_LOST' && err.details.reason === 'heartbeat-token-mismatch' && err.retryable === false,
  );
  await assert.rejects(() => A.release(), (err) => err.code === 'LOCK_LOST');

  // (2) assertOwned detects a vanished lock without any heartbeat call.
  const B = await acquireLock(lockDir, { heartbeatIntervalMs: 0 });
  assert.equal(B.lost, false);
  await rm(lockDir, { recursive: true, force: true });
  await assert.rejects(
    () => B.assertOwned(),
    (err) => err.code === 'LOCK_LOST' && err.details.reason === 'lock-missing' && err.details.expectedToken === B.token,
  );
  assert.equal(B.lost, true);
  assert.equal(B.lostReason, 'lock-missing');
  await assert.rejects(() => B.assertOwned(), (err) => err.code === 'LOCK_LOST'); // stays invalid
  await assert.rejects(() => B.release(), (err) => err.code === 'LOCK_LOST');

  // (3) New owner N legally holds the lock: the old lease reports the actual
  // owner and never touches N's lock.
  const C = await acquireLock(lockDir, { heartbeatIntervalMs: 0 });
  const qC = `${lockDir}.stolen.${C.token}`;
  await renameWithRetry(lockDir, qC, { retries: 5 });
  await rm(qC, { recursive: true, force: true });
  const N = await acquireLock(lockDir, { heartbeatIntervalMs: 0, purpose: 'N' });
  assert.notEqual(N.token, C.token);
  await assert.rejects(
    () => C.assertOwned(),
    (err) => err.code === 'LOCK_LOST' && err.details.actualOwner.token === N.token && err.details.reason === 'token-mismatch',
  );
  assert.equal(C.lost, true);
  assert.equal((await tryReadOwner(lockDir)).token, N.token, "N's lock is untouched");
  await N.assertOwned();
  await releaseLock(N);

  // (4) Heartbeat timer detects a vanished lock and marks lost without a manual call.
  const timerDiags = [];
  const D = await acquireLock(lockDir, { heartbeatIntervalMs: 30, onDiagnostic: (d) => timerDiags.push(d), purpose: 'D-timer' });
  await sleep(80); // let at least one heartbeat tick succeed first
  const qD = `${lockDir}.stolen.${process.pid}.d`;
  await renameWithRetry(lockDir, qD, { retries: 5 });
  await rm(qD, { recursive: true, force: true });
  await waitFor(() => D.lost === true, { timeoutMs: 3000, intervalMs: 10, label: 'timer to mark lease lost' });
  assert.ok(
    ['heartbeat-token-mismatch', 'heartbeat-write-failed-owner-mismatch'].includes(D.lostReason),
    `lostReason=${D.lostReason}`,
  );
  const lostDiag = timerDiags.find((d) => d.type === 'lease-lost');
  assert.ok(lostDiag, `expected lease-lost diagnostic, got ${JSON.stringify(timerDiags.map((d) => d.type))}`);
  assert.equal(lostDiag.source, 'heartbeat-timer');
  assert.equal(lostDiag.reason, D.lostReason);
  assert.equal(D.isLost(), true);
  await assert.rejects(() => D.assertOwned(), (err) => err.code === 'LOCK_LOST');
  await assert.rejects(() => D.release(), (err) => err.code === 'LOCK_LOST');

  // (5) Timer sees the NEW owner N2 and records it as lostOwner; N2's lock is untouched.
  const E = await acquireLock(lockDir, { heartbeatIntervalMs: 250, purpose: 'E-timer' });
  const qE = `${lockDir}.stolen.${process.pid}.e`;
  await renameWithRetry(lockDir, qE, { retries: 5 });
  await rm(qE, { recursive: true, force: true });
  const N2 = await acquireLock(lockDir, { heartbeatIntervalMs: 0, purpose: 'N2' });
  await waitFor(() => E.lost === true, { timeoutMs: 3000, intervalMs: 10, label: 'timer to observe the new owner' });
  assert.equal(E.lostReason, 'heartbeat-token-mismatch');
  assert.equal(E.lostOwner.token, N2.token);
  assert.equal((await tryReadOwner(lockDir)).token, N2.token);
  await N2.assertOwned();
  await releaseLock(N2);

  // (6) withLock does not silently succeed when ownership is lost inside the callback.
  await assert.rejects(
    () =>
      withLock(
        lockDir,
        async (lease) => {
          await rm(lockDir, { recursive: true, force: true });
          await lease.assertOwned(); // throws LOCK_LOST inside the critical section
          return 'unreachable';
        },
        { heartbeatIntervalMs: 0 },
      ),
    (err) => err.code === 'LOCK_LOST' && err.details.reason === 'lock-missing',
  );
  assert.equal(await tryReadOwner(lockDir), null);

  // (7) Released lease: assertOwned reports lease-released.
  const F = await acquireLock(lockDir, { heartbeatIntervalMs: 0 });
  await releaseLock(F);
  await assert.rejects(() => F.assertOwned(), (err) => err.code === 'LOCK_LOST' && err.details.reason === 'lease-released');
});

test('TEST-STORE-14 多进程：死锁接管并发（claim 串行化）恰一个持有者，其余 LOCK_TIMEOUT，不误删（BL-2）', async (t) => {
  const dir = await makeTempDir(t);
  const deadPid = await makeDeadPid();
  const lockDir = join(dir, 'mp-takeover', '.workflow', 'lock');
  await mkdir(lockDir, { recursive: true });
  await writeOwner(lockDir, { token: 'dead-mp-A', pid: deadPid, hostname: os.hostname() });

  const children = [0, 1, 2].map((n) =>
    spawnNode(CONTENDER, [lockDir, '--timeout=400', '--grace=15', '--hold=900', `--label=mp-${n}`]),
  );
  for (const c of children) t.after(() => killChild(c));
  const results = (await Promise.all(children.map((c) => c.done))).map((done) => {
    assert.equal(done.code, 0, done.stderr);
    return parseResult(done.stdout);
  });
  const winners = results.filter((r) => r.ok === true);
  const losers = results.filter((r) => r.ok === false);
  assert.equal(winners.length, 1, `exactly one lock holder, got ${JSON.stringify(results.map((r) => [r.ok, r.code ?? r.token]))}`);
  assert.equal(losers.length, 2);
  assert.ok(losers.every((r) => r.code === 'LOCK_TIMEOUT'), JSON.stringify(losers.map((r) => r.code)));
  assert.ok(
    losers.every((r) => r.details?.owner?.token === winners[0].token),
    `losers must observe the live winner, not the dead owner: ${JSON.stringify(losers.map((r) => r.details?.owner?.token))}`,
  );
  assert.equal(winners[0].released, true);
  await assert.rejects(() => stat(lockDir), (err) => err.code === 'ENOENT');
  assert.deepEqual(await takeoverLeftovers(lockDir), [], 'no stale claim or claim-release leftovers');
  assert.deepEqual(await quarantineLeftovers(lockDir), []);
});

/* -------------------------------------------------------------------------- */
/* Quarantine competition: only one winner; token-mismatch never deletes      */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-14 抢占隔离竞态（claim 串行化）：多个 breakStaleLock 并发只有一个成功 quarantine；其余不误删', async (t) => {
  const dir = await makeTempDir(t);
  const deadPid = await makeDeadPid();
  const lockDir = join(dir, 'race', '.workflow', 'lock');
  await mkdir(lockDir, { recursive: true });
  await writeOwner(lockDir, { token: 'dead-race-token', pid: deadPid, hostname: os.hostname() });

  const diagnostics = [];
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      breakStaleLock(lockDir, {
        token: `claim-token-${i}`,
        onDiagnostic: (d) => diagnostics.push({ i, ...d }),
      }),
    ),
  );
  const winners = results.filter((r) => r.broken === true);
  const losers = results.filter((r) => r.broken === false);
  assert.equal(winners.length, 1, `exactly one quarantine winner, got ${JSON.stringify(results.map((r) => [r.broken, r.reason]))}`);
  assert.equal(losers.length, 7);
  // With the takeover claim, losers never rename anything: they either see the
  // claim busy (waited, then timeout) or acquire the claim after the winner
  // finished and re-read the owner as missing/changed => abandon.
  const allowedLoserReasons = new Set(['owner-invalid-or-missing', 'claim-busy', 'owner-changed', 'owner-alive']);
  assert.ok(
    losers.every((r) => allowedLoserReasons.has(r.reason)),
    `loser reasons: ${losers.map((r) => r.reason)}`,
  );
  assert.ok(
    losers.every((r) => r.reason !== 'rename-compete' && r.reason !== 'token-mismatch'),
    'no loser may rename a lock directory under the claim protocol',
  );
  assert.equal(await tryReadOwner(lockDir), null, 'dead lock directory was moved away');
  await assert.rejects(() => stat(lockDir), (err) => err.code === 'ENOENT');
  assert.deepEqual(await quarantineLeftovers(lockDir), [], 'winner cleaned its quarantine');
  assert.deepEqual(await takeoverLeftovers(lockDir), [], 'claim directory (and its release quarantine) cleaned up');
  // No loser deleted/kept a live lock: no token-mismatch diagnostics at all.
  assert.deepEqual(diagnostics.filter((d) => d.type === 'takeover-race-quarantine-kept'), []);
  assert.equal(
    diagnostics.filter((d) => d.type === 'takeover-completed').length,
    1,
    'exactly one claim holder performed the takeover',
  );

  const lease = await acquireLock(lockDir, { heartbeatIntervalMs: 0, timeoutMs: 1000, graceMs: 30 });
  await releaseLock(lease);
});

test('TEST-STORE-14 release 与 takeover 竞态（同一已死 owner 的锁）：恰好一方移走锁目录，新锁不被误删', async (t) => {
  const dir = await makeTempDir(t);
  const deadPid = await makeDeadPid();

  for (let round = 0; round < 6; round += 1) {
    const lockDir = join(dir, `race-${round}`, '.workflow', 'lock');
    await mkdir(lockDir, { recursive: true });
    const deadToken = `dead-race-${round}`;
    await writeOwner(lockDir, { token: deadToken, pid: deadPid, hostname: os.hostname() });
    const staleLease = { lockDir: path.resolve(lockDir), token: deadToken };
    const diagnostics = [];

    const [acquiredResult, releasedResult] = await Promise.allSettled([
      acquireLock(lockDir, {
        timeoutMs: 2000,
        graceMs: 20,
        pollMinMs: 5,
        pollJitterMs: 10,
        heartbeatIntervalMs: 0,
        purpose: `racer-${round}`,
        heartbeat: 0,
        onDiagnostic: (d) => diagnostics.push(d),
      }),
      releaseLock(staleLease, { onDiagnostic: (d) => diagnostics.push(d) }),
    ]);

    assert.equal(acquiredResult.status, 'fulfilled', `round ${round}: acquire must succeed; release=${JSON.stringify(releasedResult)}`);
    const lease = acquiredResult.value;
    const currentOwner = await tryReadOwner(lockDir);
    assert.ok(currentOwner, `round ${round}: lock must be held by the acquirer`);
    assert.equal(currentOwner.token, lease.token, `round ${round}: new lock must not be deleted/replaced by the stale release`);

    if (releasedResult.status === 'fulfilled') {
      assert.equal(releasedResult.value.released, true);
    } else {
      assert.equal(releasedResult.reason.code, 'LOCK_LOST', `round ${round}: stale release must report LOCK_LOST, got ${releasedResult.reason.code}`);
      assert.notEqual(releasedResult.reason.details.actualOwner?.token, deadToken);
    }

    // The new holder is still fully functional: heartbeat + release work.
    await lease.heartbeat();
    const rel = await lease.release();
    assert.equal(rel.released, true);
    await assert.rejects(() => stat(lockDir), (err) => err.code === 'ENOENT');
    assert.deepEqual(await quarantineLeftovers(lockDir), [], `round ${round}: no leftover quarantine/release dirs`);
    assert.deepEqual(
      diagnostics.filter((d) => d.type === 'release-token-mismatch-restore-failed'),
      [],
      `round ${round}: token-mismatch restore should succeed with a single contender`,
    );
  }
});

/* -------------------------------------------------------------------------- */
/* Windows retry logic in lock paths (injected mock rename)                   */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-14 Windows 重试（注入 mock）：release/takeover 的 rename 瞬时 EPERM/EBUSY 有界重试后成功；非 Windows 不重试', async (t) => {
  const dir = await makeTempDir(t);
  const deadPid = await makeDeadPid();
  const realRename = (from, to) => rename(from, to);

  // (1) Release: rename fails EPERM twice then succeeds.
  const lockDir1 = join(dir, 'rel', '.workflow', 'lock');
  const A = await acquireLock(lockDir1, { heartbeatIntervalMs: 0 });
  let releaseCalls = 0;
  const releaseRes = await releaseLock(A, {
    platform: 'win32',
    rename: async (from, to) => {
      releaseCalls += 1;
      if (releaseCalls <= 2) {
        const err = new Error('simulated EPERM');
        err.code = releaseCalls === 1 ? 'EPERM' : 'EBUSY';
        throw err;
      }
      await realRename(from, to);
    },
  });
  assert.equal(releaseRes.released, true);
  assert.equal(releaseCalls, 3);
  await assert.rejects(() => stat(lockDir1), (err) => err.code === 'ENOENT');
  assert.deepEqual(await quarantineLeftovers(lockDir1), []);

  // (2) Takeover: rename fails EACCES once then succeeds.
  const lockDir2 = join(dir, 'take', '.workflow', 'lock');
  await mkdir(lockDir2, { recursive: true });
  await writeOwner(lockDir2, { token: 'dead-win-token', pid: deadPid, hostname: os.hostname() });
  let takeoverCalls = 0;
  const B = await acquireLock(lockDir2, {
    timeoutMs: 2000,
    graceMs: 20,
    pollMinMs: 5,
    pollJitterMs: 10,
    heartbeatIntervalMs: 0,
    platform: 'win32',
    rename: async (from, to) => {
      takeoverCalls += 1;
      if (takeoverCalls === 1) {
        const err = new Error('simulated EACCES');
        err.code = 'EACCES';
        throw err;
      }
      await realRename(from, to);
    },
  });
  assert.ok(takeoverCalls >= 2, `takeover rename retried: ${takeoverCalls}`);
  assert.notEqual(B.token, 'dead-win-token');
  assert.equal((await tryReadOwner(lockDir2)).token, B.token);
  await releaseLock(B);

  // (3) Non-Windows: a persistent EPERM on release is NOT retried and the
  // lock is not declared lost while it is still ours; raw error surfaces.
  const lockDir3 = join(dir, 'nonwin', '.workflow', 'lock');
  const C = await acquireLock(lockDir3, { heartbeatIntervalMs: 0 });
  let linuxCalls = 0;
  await assert.rejects(
    () =>
      releaseLock(C, {
        platform: 'linux',
        rename: async () => {
          linuxCalls += 1;
          const err = new Error('simulated EPERM');
          err.code = 'EPERM';
          throw err;
        },
      }),
    (err) => err.code === 'EPERM',
  );
  assert.equal(linuxCalls, 1, 'non-Windows must not retry transient rename errors');
  assert.equal((await tryReadOwner(lockDir3)).token, C.token, 'lock still ours after failed rename');
  assert.equal(C.released, false);
  const recovered = await releaseLock(C);
  assert.equal(recovered.released, true);
  await assert.rejects(() => stat(lockDir3), (err) => err.code === 'ENOENT');
});

/* -------------------------------------------------------------------------- */
/* Multi-process tests                                                        */
/* -------------------------------------------------------------------------- */

test('TEST-STORE-02 多进程：子进程 A 持锁 → 子进程 B LOCK_TIMEOUT（含 owner/lockPath/提示）→ A 释放后 C 获取', async (t) => {
  const dir = await makeTempDir(t);
  const lockDir = join(dir, 'mp', '.workflow', 'lock');

  const holder = spawnNode(HOLDER, [lockDir, 'mp-holder']);
  t.after(() => killChild(holder));
  const acquiredLine = await waitForLine(holder, /^ACQUIRED ([0-9a-f-]{36}) (\d+)/m);
  const holderToken = acquiredLine[1];
  const holderPid = Number(acquiredLine[2]);
  assert.equal(holderPid, holder.child.pid);
  assert.equal((await tryReadOwner(lockDir)).token, holderToken);

  // B: separate process, lock is held and alive/hostname matches => must not break; times out.
  const b = spawnNode(CONTENDER, [lockDir, '--timeout=150', '--grace=30', '--label=b1']);
  t.after(() => killChild(b));
  const bDone = await b.done;
  const bResult = parseResult(bDone.stdout);
  assert.equal(bDone.code, 0, bDone.stderr);
  assert.equal(bResult.ok, false);
  assert.equal(bResult.code, 'LOCK_TIMEOUT');
  assert.equal(bResult.retryable, true);
  assert.equal(bResult.details.lockPath, path.resolve(lockDir));
  assert.equal(bResult.details.owner.token, holderToken);
  assert.equal(bResult.details.owner.pid, holderPid);
  assert.equal(typeof bResult.details.hbAgeMs, 'number');
  assert.ok(bResult.details.waitedMs >= 100);
  assert.match(bResult.hint, /手工删除/);
  assert.equal((await tryReadOwner(lockDir)).token, holderToken, 'holder keeps the lock');

  // Holder heartbeat + graceful release over stdin.
  await sendLine(holder.child, 'heartbeat');
  await waitForLine(holder, /^HEARTBEAT \d{4}-\d{2}-\d{2}T/m);
  await sendLine(holder.child, 'release');
  const releasedLine = await waitForLine(holder, /^RELEASED true/m);
  assert.ok(releasedLine);
  await sendLine(holder.child, 'exit');
  const holderDone = await holder.done;
  assert.equal(holderDone.code, 0, holderDone.stderr);
  await assert.rejects(() => stat(lockDir), (err) => err.code === 'ENOENT');

  // C: separate process acquires now and releases itself.
  const c = spawnNode(CONTENDER, [lockDir, '--timeout=2000', '--grace=30', '--label=c1']);
  t.after(() => killChild(c));
  const cDone = await c.done;
  const cResult = parseResult(cDone.stdout);
  assert.equal(cDone.code, 0, cDone.stderr);
  assert.equal(cResult.ok, true, JSON.stringify(cResult));
  assert.notEqual(cResult.token, holderToken);
  assert.equal(cResult.released, true);
  await assert.rejects(() => stat(lockDir), (err) => err.code === 'ENOENT');
  assert.deepEqual(await quarantineLeftovers(lockDir), []);
});

test('TEST-STORE-14 多进程：子进程持有者被 kill 后，仅在同机 PID 证明死亡（ESRCH）时其他进程才接管', async (t) => {
  const dir = await makeTempDir(t);
  const lockDir = join(dir, 'kill', '.workflow', 'lock');

  const holder = spawnNode(HOLDER, [lockDir, 'mp-victim']);
  t.after(() => killChild(holder));
  const line = await waitForLine(holder, /^ACQUIRED ([0-9a-f-]{36}) (\d+)/m);
  const victimToken = line[1];
  const victimPid = Number(line[2]);

  // While alive, takeover is not allowed.
  const before = await inspectLock(lockDir);
  assert.equal(before.owner.token, victimToken);
  assert.equal(before.pidAlive, true);
  assert.equal(before.takeoverAllowed, false);

  // Kill the holder process (SIGTERM/SIGKILL via child.kill => process gone).
  holder.child.kill();
  await holder.done.catch(() => {});
  await waitFor(() => pidLiveness(victimPid) === 'dead', { timeoutMs: 5000, label: 'victim pid ESRCH' });
  const afterKill = await inspectLock(lockDir);
  assert.equal(afterKill.owner.token, victimToken, 'dead holder leaves its lock behind');
  assert.equal(afterKill.pidLiveness, 'dead');
  assert.equal(afterKill.takeoverAllowed, true);

  // Another process (same hostname) observes ESRCH and takes over.
  const taker = spawnNode(CONTENDER, [lockDir, '--timeout=3000', '--grace=40', '--label=taker']);
  t.after(() => killChild(taker));
  const takerDone = await taker.done;
  const takerResult = parseResult(takerDone.stdout);
  assert.equal(takerDone.code, 0, takerDone.stderr);
  assert.equal(takerResult.ok, true, JSON.stringify(takerResult));
  assert.notEqual(takerResult.token, victimToken);
  assert.equal(takerResult.released, true);
  await assert.rejects(() => stat(lockDir), (err) => err.code === 'ENOENT');
  assert.deepEqual(await quarantineLeftovers(lockDir), []);
});

test('TEST-STORE-01 多进程：两个并发写者经 run 锁串行化，读到递增版本且不丢更新（存储层部分）', async (t) => {
  const dir = await makeTempDir(t);
  const runDir = join(dir, 'runs', 'demo-20261230-a1b2');
  const lockDir = runLockDir(runDir);
  const counter = join(runDir, 'counter.json');

  const writers = [1, 2].map((n) =>
    spawnNode(CONTENDER, [lockDir, `--increment=${counter}`, '--sleep=40', '--timeout=5000', `--label=w${n}`]),
  );
  for (const w of writers) t.after(() => killChild(w));
  const results = (await Promise.all(writers.map((w) => w.done))).map((done) => {
    assert.equal(done.code, 0, done.stderr);
    return parseResult(done.stdout);
  });
  assert.ok(results.every((r) => r.ok === true), JSON.stringify(results));
  assert.deepEqual(results.map((r) => r.sawValue).sort((a, b) => a - b), [0, 1], 'second writer must observe the first writer\'s committed value');
  assert.deepEqual(results.map((r) => r.newValue).sort((a, b) => a - b), [1, 2]);
  assert.deepEqual(JSON.parse(await readFile(counter, 'utf8')), { value: 2 });
  await assert.rejects(() => stat(lockDir), (err) => err.code === 'ENOENT');
  assert.deepEqual(await quarantineLeftovers(lockDir), []);
});

test('TEST-STORE-10 多进程：4 个子进程并发写账本文件，run 锁串行化不丢更新（控制面 revision 不受影响的锁层部分）', async (t) => {
  const dir = await makeTempDir(t);
  const runDir = join(dir, 'runs', 'ledger-20261230-c3d4');
  const lockDir = runLockDir(runDir);
  const ledgerFile = join(runDir, 'ledger', 'coverage-data.json');

  const workers = [0, 1, 2, 3].map((n) =>
    spawnNode(CONTENDER, [lockDir, `--increment=${ledgerFile}`, '--sleep=15', '--timeout=6000', `--label=l${n}`]),
  );
  for (const w of workers) t.after(() => killChild(w));
  const results = (await Promise.all(workers.map((w) => w.done))).map((done) => {
    assert.equal(done.code, 0, done.stderr);
    return parseResult(done.stdout);
  });
  assert.equal(results.length, 4);
  assert.ok(results.every((r) => r.ok === true), JSON.stringify(results));
  assert.deepEqual(results.map((r) => r.sawValue).sort((a, b) => a - b), [0, 1, 2, 3], 'every writer saw a distinct serialised version');
  assert.deepEqual(JSON.parse(await readFile(ledgerFile, 'utf8')), { value: 4 }, 'no lost updates across 4 processes');
  await assert.rejects(() => stat(lockDir), (err) => err.code === 'ENOENT');
  assert.deepEqual(await quarantineLeftovers(lockDir), []);
});
