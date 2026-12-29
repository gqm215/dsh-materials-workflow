/**
 * Cross-process run lock — atomic lock-directory protocol (spec §4.3.3, B-04).
 *
 * Protocol (rev4; NOT the old TTL/heartbeat breaking semantics):
 *   1. `mkdir(lockDir)` is the atomic acquisition. EEXIST = held/initializing.
 *   2. The winner atomically writes `lockDir/owner.json`
 *      `{schemaVersion:1, token, pid, hostname, acquiredAt, purpose}`.
 *      `lockDir/heartbeat` is DIAGNOSTIC ONLY and is never a break criterion.
 *   3. A waiter that sees a missing/empty/half-written owner.json waits up to
 *      `graceMs` (default 2000ms, polling ~50ms). After grace it still does
 *      NOT break the lock: an unreadable owner cannot prove the PID is dead;
 *      the waiter continues until `LOCK_TIMEOUT` with manual-recovery hints.
 *   4. Takeover is allowed ONLY when the observed owner has the same
 *      hostname AND `process.kill(pid, 0)` throws ESRCH (provably absent).
 *      EPERM means alive; different hostname or unknown liveness never
 *      triggers takeover. Heartbeat age / TTL is NEVER used to break a lock.
 *   5. Takeover and release both compete via `rename(lockDir, unique
 *      quarantine)`; only one process can move the directory. The quarantine
 *      owner.json token is re-read and compared before deleting/claiming.
 *   6. Release first verifies the current owner token; a mismatch throws
 *      LOCK_LOST and leaves the lock directory untouched. On a match it
 *      renames to `lockDir.release.<token>`, re-verifies the token there and
 *      only then deletes the quarantine. It NEVER unlinks the original path
 *      after a token check (which would race a new holder).
 *
 * Boundary (MF-3, stated honestly): this is a COOPERATIVE mutex only for
 * "same host, same PID namespace, same hostname, normal cooperating writers".
 * It does NOT provide an independent fencing token and does not defend
 * against manual lock deletion, external file tampering, cross-host/network
 * filesystems, or PID reuse. Revision CAS in the state layer is only a
 * second line of defense under that same assumption. LOCK_TIMEOUT/LOCK_LOST
 * surface broken assumptions instead of hiding them.
 */

import { randomUUID } from 'node:crypto';
import os from 'node:os';
import {
  mkdir,
  readFile,
  rename as fsRename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import {
  LOCK_GRACE_MS,
  LOCK_GRACE_POLL_MS,
  LOCK_HEARTBEAT_FILE,
  LOCK_HEARTBEAT_INTERVAL_MS,
  LOCK_OWNER_FILE,
  LOCK_POLL_JITTER_MS,
  LOCK_POLL_MIN_MS,
  LOCK_QUARANTINE_INFIX,
  LOCK_RELEASE_INFIX,
  LOCK_SCHEMA_VERSION,
  LOCK_TIMEOUT_MS,
  MIGRATE_LOCK_NAME,
  RUN_META_DIR,
  START_LOCK_NAME,
} from './constants.js';
import {
  invalidArgument,
  lockLost,
  lockTimeout,
} from './errors.js';
import {
  renameWithRetry,
  tryReadJson,
  writeFileAtomic,
} from './fsx.js';
import { nowIso, sleep as defaultSleep } from './time.js';

/* -------------------------------------------------------------------------- */
/* Paths                                                                      */
/* -------------------------------------------------------------------------- */

/** `<run>/.workflow/lock` */
export function runLockDir(runDir) {
  return path.join(path.resolve(runDir), RUN_META_DIR, 'lock');
}

/** `<work>/.start.lock` */
export function startLockDir(workDir) {
  return path.join(path.resolve(workDir), START_LOCK_NAME);
}

/** `<work>/.migrate.lock` */
export function migrateLockDir(workDir) {
  return path.join(path.resolve(workDir), MIGRATE_LOCK_NAME);
}

function normalizeLockPath(lockDirOrLease) {
  if (typeof lockDirOrLease === 'string') return path.resolve(lockDirOrLease);
  if (lockDirOrLease && typeof lockDirOrLease.lockDir === 'string') {
    return path.resolve(lockDirOrLease.lockDir);
  }
  throw invalidArgument('需要锁目录路径或 lease 对象（{lockDir, token}）');
}

/* -------------------------------------------------------------------------- */
/* Owner record / PID liveness                                                */
/* -------------------------------------------------------------------------- */

/** Shape check for owner.json: token + pid + hostname (+ optional schemaVersion 1). */
export function isValidOwnerRecord(owner) {
  if (!owner || typeof owner !== 'object' || Array.isArray(owner)) return false;
  if (owner.schemaVersion !== undefined && owner.schemaVersion !== LOCK_SCHEMA_VERSION) return false;
  if (typeof owner.token !== 'string' || owner.token.length === 0) return false;
  if (!Number.isInteger(owner.pid) || owner.pid <= 0 || owner.pid > 0x7fffffff) return false;
  if (typeof owner.hostname !== 'string' || owner.hostname.length === 0) return false;
  return true;
}

/**
 * Read `owner.json`; returns `{owner, state}` where state is
 * `'ok' | 'missing' | 'invalid'`. Never throws for malformed/missing files
 * (half-written records are treated as "no owner" by callers).
 */
export async function readOwnerRecord(lockDir) {
  const target = path.join(normalizeLockPath(lockDir), LOCK_OWNER_FILE);
  const res = await tryReadJson(target, { validate: isValidOwnerRecord });
  if (res.ok) return { owner: res.value, state: 'ok' };
  return { owner: null, state: res.missing ? 'missing' : 'invalid' };
}

/** Read and validate owner.json; returns the owner object or `null`. */
export async function tryReadOwner(lockDir) {
  return (await readOwnerRecord(lockDir)).owner;
}

/** Alias: read the lock owner record (null when missing/invalid). */
export const readLockOwner = tryReadOwner;

/**
 * PID liveness probe. `'alive'` when `process.kill(pid, 0)` succeeds or
 * throws EPERM (exists but not ours); `'dead'` ONLY on ESRCH; `'unknown'`
 * otherwise (bad pid, unexpected error) — unknown is never treated as dead.
 */
export function pidLiveness(pid, { kill } = {}) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) return 'unknown';
  const killFn = kill ?? ((target, signal) => process.kill(target, signal));
  try {
    killFn(pid, 0);
    return 'alive';
  } catch (err) {
    const code = err && err.code;
    if (code === 'ESRCH') return 'dead';
    if (code === 'EPERM') return 'alive';
    return 'unknown';
  }
}

/** True only when the PID is provably alive (kill(0) success or EPERM). */
export function isPidAlive(pid, options) {
  return pidLiveness(pid, options) === 'alive';
}

/** True only when the PID is provably absent (ESRCH). */
export function isPidProvablyDead(pid, options) {
  return pidLiveness(pid, options) === 'dead';
}

/**
 * Age of the diagnostic heartbeat in ms. Falls back to the age since
 * `owner.acquiredAt` when the heartbeat file is absent, and 0 when neither
 * is readable. Only reported in diagnostics/LOCK_TIMEOUT; never used to
 * break a lock.
 */
export async function readHeartbeatAgeMs(lockDir, { now = Date.now(), owner } = {}) {
  try {
    const info = await stat(path.join(normalizeLockPath(lockDir), LOCK_HEARTBEAT_FILE));
    return Math.max(0, Math.round(now - info.mtimeMs));
  } catch {
    /* missing/unreadable heartbeat: fall through to owner.acquiredAt */
  }
  const acquiredAt = owner && typeof owner.acquiredAt === 'string' ? Date.parse(owner.acquiredAt) : Number.NaN;
  if (Number.isFinite(acquiredAt)) return Math.max(0, Math.round(now - acquiredAt));
  return 0;
}

/** Best-effort diagnostic heartbeat touch (never breaks/holds a lock). */
async function writeHeartbeatFile(lockDir, clock) {
  await writeFile(path.join(lockDir, LOCK_HEARTBEAT_FILE), `${nowIso(clock)}\n`, 'utf8');
}

/**
 * Public heartbeat: verify this lease still owns the lock, then touch
 * `lockDir/heartbeat`. Token mismatch throws LOCK_LOST and writes nothing.
 */
export async function heartbeat(leaseOrLockDir, options = {}) {
  const lockDir = normalizeLockPath(leaseOrLockDir);
  const token = typeof leaseOrLockDir === 'object' && leaseOrLockDir !== null
    ? leaseOrLockDir.token
    : options.token;
  if (typeof token !== 'string' || token.length === 0) {
    throw invalidArgument('heartbeat 需要 lease.token 或 options.token');
  }
  const owner = await tryReadOwner(lockDir);
  if (!owner || owner.token !== token) {
    throw lockLost({
      lockPath: lockDir,
      expectedToken: token,
      actualOwner: owner ?? null,
      reason: 'heartbeat-token-mismatch',
    });
  }
  const at = nowIso(options.clock);
  await writeHeartbeatFile(lockDir, options.clock);
  return { at, hbAgeMs: 0, lockPath: lockDir };
}

/* -------------------------------------------------------------------------- */
/* Inspection (diagnostics / manual recovery)                                 */
/* -------------------------------------------------------------------------- */

/**
 * Inspect a lock directory without modifying it. Used by diagnostics, tests
 * and recovery. `takeoverAllowed` is true only for a provably dead owner on
 * the same hostname.
 */
export async function inspectLock(lockDir, options = {}) {
  const {
    hostname = os.hostname(),
    kill,
    now = Date.now(),
  } = options;
  const lockPath = typeof lockDir === 'string' ? path.resolve(lockDir) : normalizeLockPath(lockDir);
  let exists = false;
  try {
    const info = await stat(lockPath);
    exists = info.isDirectory();
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  const { owner, state: ownerState } = await readOwnerRecord(lockPath);
  const liveness = owner ? pidLiveness(owner.pid, { kill }) : 'unknown';
  const sameHost = owner ? owner.hostname === hostname : false;
  const hbAgeMs = await readHeartbeatAgeMs(lockPath, { now, owner });
  return {
    lockPath,
    exists,
    owner,
    ownerState,
    ownerValid: ownerState === 'ok',
    hbAgeMs,
    hostname,
    sameHost,
    pidLiveness: liveness,
    pidAlive: liveness === 'alive',
    pidProvablyDead: liveness === 'dead',
    takeoverAllowed: Boolean(owner && sameHost && liveness === 'dead'),
    /** Diagnostic only — TTL/heartbeat never authorizes a break. */
    heartbeatStale: hbAgeMs > LOCK_HEARTBEAT_INTERVAL_MS,
  };
}

/* -------------------------------------------------------------------------- */
/* Takeover / release helpers (rename-to-quarantine competition)              */
/* -------------------------------------------------------------------------- */

const RENAME_COMPETE_CODES = new Set(['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES', 'EBUSY']);

/**
 * Attempt to take over a provably dead owner's lock by renaming the lock
 * directory to a unique quarantine name, then re-verifying the token inside.
 * The caller must have already established that `observedOwner` is dead and
 * same-host. Returns `{taken:true, quarantine}` or
 * `{taken:false, reason}`; diagnostics are emitted for races.
 */
async function tryClaimDeadLock(lockDir, observedOwner, token, options = {}) {
  const {
    onDiagnostic = null,
    platform = process.platform,
    rename,
    retries = 2,
  } = options;
  const renameFn = rename ?? fsRename;
  const quarantine = `${lockDir}${LOCK_QUARANTINE_INFIX}${token}`;
  try {
    await renameWithRetry(lockDir, quarantine, {
      retries,
      platform,
      rename: renameFn,
    });
  } catch (err) {
    if (err && RENAME_COMPETE_CODES.has(err.code)) {
      return { taken: false, reason: 'rename-compete', code: err.code };
    }
    throw err;
  }

  // Windows note: with several concurrent renames of the same source
  // directory, MoveFileEx may report success for more than one caller while
  // only one destination actually receives the directory. A "successful"
  // rename whose quarantine directory does not exist therefore did NOT move
  // the lock; treat it exactly like losing the rename race (never delete).
  if (!(await isDirectory(quarantine))) {
    return { taken: false, reason: 'rename-compete', code: 'ENOENT', phantom: true };
  }

  const qOwner = await tryReadOwner(quarantine);
  if (!qOwner || qOwner.token !== observedOwner.token) {
    // Race: the directory now holds a different/new owner. Put it back when
    // the original path is free; otherwise keep the quarantine and diagnose.
    // If the quarantine vanished (Windows phantom rename / another renamer
    // handled it), there is nothing to restore: treat as losing the race.
    if (!(await isDirectory(quarantine))) {
      return { taken: false, reason: 'rename-compete', code: 'ENOENT', phantom: true };
    }
    let restored = false;
    let restoreError = null;
    try {
      await renameFn(quarantine, lockDir);
      restored = true;
    } catch (err) {
      restoreError = err;
      onDiagnostic?.({
        type: 'takeover-race-quarantine-kept',
        lockPath: lockDir,
        quarantine,
        observedToken: observedOwner.token,
        actualOwner: qOwner ?? null,
        code: err.code,
      });
    }
    if (restored) {
      onDiagnostic?.({
        type: 'takeover-race-restored',
        lockPath: lockDir,
        quarantine,
        observedToken: observedOwner.token,
        actualOwner: qOwner ?? null,
      });
    }
    return { taken: false, reason: 'token-mismatch', restored, restoreError };
  }

  try {
    await rm(quarantine, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
  } catch (err) {
    onDiagnostic?.({
      type: 'quarantine-cleanup-failed',
      lockPath: lockDir,
      quarantine,
      code: err.code,
    });
  }
  return { taken: true, quarantine };
}

/**
 * Cleanup for a lock directory we created but failed to initialize (e.g.
 * owner write failed). Same quarantine protocol; never deletes a lock whose
 * owner token is not ours / not absent.
 */
async function discardUninitializedLock(lockDir, token, options = {}) {
  const { onDiagnostic = null, platform = process.platform, rename } = options;
  const renameFn = rename ?? fsRename;
  const quarantine = `${lockDir}${LOCK_RELEASE_INFIX}${token}`;
  try {
    await renameWithRetry(lockDir, quarantine, {
      retries: 1,
      platform,
      rename: renameFn,
    });
  } catch (err) {
    onDiagnostic?.({
      type: 'acquire-cleanup-rename-failed',
      lockPath: lockDir,
      code: err?.code,
    });
    return;
  }
  const qOwner = await tryReadOwner(quarantine);
  if (qOwner && qOwner.token !== token) {
    try {
      await renameFn(quarantine, lockDir);
    } catch (err) {
      onDiagnostic?.({
        type: 'acquire-cleanup-restore-failed',
        lockPath: lockDir,
        quarantine,
        code: err?.code,
      });
    }
    return;
  }
  try {
    await rm(quarantine, { recursive: true, force: true, maxRetries: 2, retryDelay: 20 });
  } catch (err) {
    onDiagnostic?.({
      type: 'acquire-cleanup-rm-failed',
      quarantine,
      code: err?.code,
    });
  }
}

/**
 * Safely break a lock whose owner is provably dead (same hostname + ESRCH).
 * This is the only "stale lock" breaker; it is intentionally NOT TTL based.
 * `acquireLock` performs the same safe takeover automatically. Returns
 * `{broken, reason, owner, lockPath}`; never touches a live/unknown lock.
 */
export async function breakStaleLock(lockDir, options = {}) {
  const {
    hostname = os.hostname(),
    kill,
    onDiagnostic = null,
    platform = process.platform,
    rename,
    token = randomUUID(),
  } = options;
  const lockPath = normalizeLockPath(lockDir);
  const owner = await tryReadOwner(lockPath);
  if (!owner) {
    return { broken: false, reason: 'owner-missing-or-invalid', owner: null, lockPath };
  }
  if (owner.hostname !== hostname) {
    return { broken: false, reason: 'different-hostname', owner, lockPath };
  }
  const liveness = pidLiveness(owner.pid, { kill });
  if (liveness === 'alive') {
    return { broken: false, reason: 'owner-alive', owner, lockPath };
  }
  if (liveness !== 'dead') {
    return { broken: false, reason: 'liveness-unknown', owner, lockPath };
  }
  const claim = await tryClaimDeadLock(lockPath, owner, token, { onDiagnostic, platform, rename });
  if (!claim.taken) {
    return { broken: false, reason: claim.reason, owner, lockPath };
  }
  return { broken: true, reason: 'owner-process-dead-esrch', owner, lockPath, quarantine: claim.quarantine };
}

export const breakStale = breakStaleLock;

/* -------------------------------------------------------------------------- */
/* Lease + acquire                                                            */
/* -------------------------------------------------------------------------- */

function stopHeartbeat(lease) {
  if (lease && typeof lease._stopHeartbeat === 'function') {
    try {
      lease._stopHeartbeat();
    } catch {
      /* timer cleanup is best-effort */
    }
  }
}

function startHeartbeatTimer(lease, { intervalMs, clock, onDiagnostic }) {
  if (!intervalMs || intervalMs <= 0) return;
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped || lease.released) return;
    void (async () => {
      try {
        const owner = await tryReadOwner(lease.lockDir);
        if (!owner || owner.token !== lease.token) {
          stopped = true;
          clearInterval(timer);
          lease._heartbeatTimer = null;
          onDiagnostic?.({
            type: 'heartbeat-token-mismatch',
            lockPath: lease.lockDir,
            expectedToken: lease.token,
            actualOwner: owner ?? null,
          });
          return;
        }
        await writeHeartbeatFile(lease.lockDir, clock);
      } catch (err) {
        onDiagnostic?.({
          type: 'heartbeat-write-failed',
          lockPath: lease.lockDir,
          code: err?.code,
        });
      }
    })();
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  lease._heartbeatTimer = timer;
  lease._stopHeartbeat = () => {
    stopped = true;
    clearInterval(timer);
    lease._heartbeatTimer = null;
  };
}

function createLease(leaseData, context) {
  const lease = {
    ...leaseData,
    released: false,
    lost: false,
    release: () => releaseLock(lease, context),
    heartbeat: (options) => heartbeat(lease, options),
    inspect: (options) => inspectLock(lease.lockDir, options),
  };
  return lease;
}

/**
 * Acquire a lock directory (spec §4.3.3). Resolves to a Lease
 * `{token, lockDir, pid, hostname, acquiredAt, purpose, release(), heartbeat(),
 * inspect()}`; rejects with LOCK_TIMEOUT carrying
 * `{lockPath, owner, hbAgeMs, waitedMs, hint}` or a raw fs error.
 *
 * Options: `{timeoutMs=30000, graceMs=2000, gracePollMs=50, pollMinMs=15,
 * pollJitterMs=45, purpose='', token=randomUUID(), clock, random, sleep,
 * hostname, kill, heartbeatIntervalMs=5000, onDiagnostic, platform, rename}`.
 * `kill`, `hostname`, `sleep`, `random`, `rename`, `platform` are injection
 * points for deterministic tests; production callers omit them.
 */
export async function acquireLock(lockDir, options = {}) {
  const lockPath = normalizeLockPath(lockDir);
  const {
    timeoutMs = LOCK_TIMEOUT_MS,
    graceMs = LOCK_GRACE_MS,
    gracePollMs = LOCK_GRACE_POLL_MS,
    pollMinMs = LOCK_POLL_MIN_MS,
    pollJitterMs = LOCK_POLL_JITTER_MS,
    purpose = '',
    token = randomUUID(),
    clock,
    random = Math.random,
    sleep = defaultSleep,
    hostname = os.hostname(),
    kill,
    heartbeatIntervalMs = LOCK_HEARTBEAT_INTERVAL_MS,
    onDiagnostic = null,
    platform = process.platform,
    rename,
  } = options;

  if (typeof token !== 'string' || token.length === 0) {
    throw invalidArgument('锁 token 必须是非空字符串');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw invalidArgument(`timeoutMs 必须是非负数：${String(timeoutMs)}`);
  }
  if (!Number.isFinite(graceMs) || graceMs < 0) {
    throw invalidArgument(`graceMs 必须是非负数：${String(graceMs)}`);
  }

  // Parent must exist before the non-recursive mkdir (recursive mkdir never
  // reports EEXIST, so it cannot be the atomic acquisition primitive).
  await mkdir(path.dirname(lockPath), { recursive: true });

  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const pid = process.pid;

  for (;;) {
    let acquired = false;
    try {
      await mkdir(lockPath);
      acquired = true;
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        acquired = false;
      } else if (err && err.code === 'EPERM' && (await isDirectory(lockPath))) {
        // Windows can report EPERM for an existing directory; re-check.
        acquired = false;
      } else {
        throw err;
      }
    }

    if (acquired) {
      const acquiredAt = nowIso(clock);
      const owner = {
        schemaVersion: LOCK_SCHEMA_VERSION,
        token,
        pid,
        hostname,
        acquiredAt,
        purpose,
      };
      try {
        await writeFileAtomic(path.join(lockPath, LOCK_OWNER_FILE), `${JSON.stringify(owner, null, 2)}\n`, {
          fsync: true,
        });
        // Initial diagnostic heartbeat; failure here must not fail acquisition.
        try {
          await writeHeartbeatFile(lockPath, clock);
        } catch (err) {
          onDiagnostic?.({ type: 'heartbeat-write-failed', lockPath, code: err?.code });
        }
      } catch (err) {
        await discardUninitializedLock(lockPath, token, { onDiagnostic, platform, rename });
        throw err;
      }
      const lease = createLease(
        { lockDir: lockPath, token, pid, hostname, acquiredAt, purpose },
        { onDiagnostic, platform, rename },
      );
      startHeartbeatTimer(lease, { intervalMs: heartbeatIntervalMs, clock, onDiagnostic });
      return lease;
    }

    /* ---- Contended: grace wait for owner.json (never break in grace) ---- */
    const observedAt = Date.now();
    let owner = null;
    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- grace polling is sequential
      owner = await tryReadOwner(lockPath);
      if (owner) break;
      const now = Date.now();
      if (graceMs <= 0 || now - observedAt > graceMs) break;
      if (now > deadline) break;
      // eslint-disable-next-line no-await-in-loop
      await sleep(gracePollMs);
    }

    // Only a provably dead owner on the same hostname may be taken over.
    if (owner && owner.hostname === hostname && pidLiveness(owner.pid, { kill }) === 'dead') {
      // eslint-disable-next-line no-await-in-loop
      const claim = await tryClaimDeadLock(lockPath, owner, token, {
        onDiagnostic,
        platform,
        rename,
      });
      if (claim.taken) continue; // dead lock cleared; retry acquisition immediately
      // Race lost: fall through to timeout check/backoff and retry.
    }

    const now = Date.now();
    if (now > deadline) {
      // Re-read for the most accurate owner/hbAgeMs diagnostics.
      const currentOwner = (await tryReadOwner(lockPath)) ?? owner;
      const hbAgeMs = await readHeartbeatAgeMs(lockPath, { now, owner: currentOwner });
      throw lockTimeout({
        lockPath,
        owner: currentOwner ?? null,
        hbAgeMs,
        waitedMs: now - startedAt,
      });
    }

    const r = random();
    const jitter = Number.isFinite(r) ? Math.min(0.999999, Math.max(0, r)) : 0;
    // eslint-disable-next-line no-await-in-loop
    await sleep(pollMinMs + jitter * pollJitterMs);
  }
}

async function isDirectory(target) {
  try {
    return (await stat(target)).isDirectory();
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
}

/** Alias: `acquire(lockDir, options)`. */
export const acquire = acquireLock;

/** Acquire the run lock at `<runDir>/.workflow/lock`. */
export function acquireRunLock(runDir, options = {}) {
  return acquireLock(runLockDir(runDir), options);
}

/* -------------------------------------------------------------------------- */
/* Release                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Release a lease (spec §4.3.3 invariant 4).
 * - Reads owner.json and compares token. Missing/mismatch => LOCK_LOST with
 *   the lock directory untouched.
 * - Matching => rename(lockDir, lockDir.release.<token>), re-read owner in
 *   the quarantine: matching => delete quarantine; mismatch => try to rename
 *   it back (only when lockDir is absent), keep it otherwise, throw LOCK_LOST.
 * - Never unlinks the original lock path.
 * Returns `{released:true, lockPath, quarantine, cleaned}`; a repeated call
 * on an already-released lease is an idempotent
 * `{released:false, alreadyReleased:true}`.
 */
export async function releaseLock(leaseOrOptions, options = {}) {
  const lease = leaseOrOptions && typeof leaseOrOptions === 'object' ? leaseOrOptions : null;
  if (!lease || typeof lease.lockDir !== 'string' || typeof lease.token !== 'string') {
    throw invalidArgument('releaseLock 需要 lease 对象（{lockDir, token}）');
  }
  const lockPath = path.resolve(lease.lockDir);
  const { token } = lease;
  const {
    onDiagnostic = null,
    platform = process.platform,
    rename,
    releaseRetries = 5,
  } = options;
  const renameFn = rename ?? fsRename;

  if (lease.released === true) {
    return { released: false, alreadyReleased: true, lockPath };
  }
  stopHeartbeat(lease);

  const owner = await tryReadOwner(lockPath);
  if (!owner || owner.token !== token) {
    lease.lost = true;
    throw lockLost({
      lockPath,
      expectedToken: token,
      actualOwner: owner ?? null,
      reason: owner ? 'token-mismatch' : 'lock-missing',
    });
  }

  const quarantine = `${lockPath}${LOCK_RELEASE_INFIX}${token}`;
  try {
    await renameWithRetry(lockPath, quarantine, {
      retries: releaseRetries,
      platform,
      rename: renameFn,
    });
  } catch (err) {
    // Rename did not move the directory. Distinguish "lock no longer ours"
    // from a persistent OS error (still ours) and surface it honestly.
    if (err && RENAME_COMPETE_CODES.has(err.code)) {
      const nowOwner = await tryReadOwner(lockPath);
      if (!nowOwner || nowOwner.token !== token) {
        lease.lost = true;
        throw lockLost({
          lockPath,
          expectedToken: token,
          actualOwner: nowOwner ?? null,
          reason: 'release-rename-lost',
          causeCode: err.code,
        });
      }
    }
    throw err;
  }

  // Windows phantom-success guard: if the quarantine does not actually
  // exist, the directory was not moved by us. Re-read the lock: if it is
  // still ours, retry the rename a few times; if it is gone/replaced, the
  // lock was lost (never touch the original path).
  if (!(await isDirectory(quarantine))) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      const ownerNow = await tryReadOwner(lockPath);
      if (!ownerNow || ownerNow.token !== token) {
        lease.lost = true;
        throw lockLost({
          lockPath,
          expectedToken: token,
          actualOwner: ownerNow ?? null,
          reason: 'release-rename-lost',
          causeCode: 'ENOENT',
        });
      }
      // eslint-disable-next-line no-await-in-loop
      await renameWithRetry(lockPath, quarantine, {
        retries: releaseRetries,
        platform,
        rename: renameFn,
      });
      // eslint-disable-next-line no-await-in-loop
      if (await isDirectory(quarantine)) break;
      onDiagnostic?.({
        type: 'release-rename-phantom-success',
        lockPath,
        quarantine,
        expectedToken: token,
      });
    }
    if (!(await isDirectory(quarantine))) {
      lease.lost = true;
      throw lockLost({
        lockPath,
        expectedToken: token,
        actualOwner: await tryReadOwner(lockPath),
        reason: 'release-rename-phantom-success',
      });
    }
  }

  const qOwner = await tryReadOwner(quarantine);
  if (!qOwner || qOwner.token !== token) {
    // Windows: a reported-success rename can be a phantom when another
    // process concurrently moved the same source directory; if the quarantine
    // vanished, nothing of ours is there to restore — the lock was lost or
    // handled by another renamer. Never touch the original path.
    if (!(await isDirectory(quarantine))) {
      const ownerNow = await tryReadOwner(lockPath);
      lease.lost = true;
      throw lockLost({
        lockPath,
        expectedToken: token,
        actualOwner: ownerNow ?? null,
        reason: ownerNow && ownerNow.token !== token ? 'token-mismatch' : 'release-rename-compete',
      });
    }
    // Abnormal race: the directory we moved is not ours. Restore only when
    // the original path is free; otherwise keep and diagnose.
    let restored = false;
    try {
      await renameFn(quarantine, lockPath);
      restored = true;
    } catch (err) {
      onDiagnostic?.({
        type: 'release-token-mismatch-restore-failed',
        lockPath,
        quarantine,
        expectedToken: token,
        actualOwner: qOwner ?? null,
        code: err?.code,
      });
    }
    lease.lost = true;
    throw lockLost({
      lockPath,
      expectedToken: token,
      actualOwner: qOwner ?? null,
      reason: restored ? 'release-token-mismatch-restored' : 'release-token-mismatch-restore-failed',
      restored,
      quarantine,
    });
  }

  let cleaned = true;
  try {
    await rm(quarantine, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
  } catch (err) {
    cleaned = false;
    onDiagnostic?.({
      type: 'release-quarantine-cleanup-failed',
      lockPath,
      quarantine,
      code: err?.code,
    });
  }
  lease.released = true;
  return { released: true, lockPath, quarantine, cleaned };
}

/** Alias: `release(lease)`. */
export const release = releaseLock;

/* -------------------------------------------------------------------------- */
/* withLock / withRunLock                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Run `fn(lease)` while holding `lockDir`. The lock is released in a finally
 * path. If `fn` throws, its error wins; a release failure is attached as a
 * diagnostic (or thrown instead when `fn` succeeded). Intended for SHORT
 * metadata transactions only (no slow hashing/rendering/askHuman/subagents).
 */
export async function withLock(lockDir, fn, options = {}) {
  if (typeof fn !== 'function') throw invalidArgument('withLock 需要回调函数 fn(lease)');
  const lease = await acquireLock(lockDir, options);
  let result;
  let failure = null;
  try {
    result = await fn(lease);
  } catch (err) {
    failure = err;
  }
  try {
    await releaseLock(lease, options);
  } catch (err) {
    if (failure) {
      // Preserve the original error; record the release failure for diagnostics.
      failure.releaseError = err;
      options.onDiagnostic?.({
        type: 'release-failed-after-callback-error',
        lockPath: lease.lockDir,
        error: err?.message,
        code: err?.code,
      });
    } else {
      failure = err;
    }
  }
  if (failure) throw failure;
  return result;
}

/** Run `fn(lease)` while holding the run lock `<runDir>/.workflow/lock`. */
export function withRunLock(runDir, fn, options = {}) {
  return withLock(runLockDir(runDir), fn, options);
}

/** Run `fn(lease)` while holding the start lock `<workDir>/.start.lock`. */
export function withStartLock(workDir, fn, options = {}) {
  return withLock(startLockDir(workDir), fn, { purpose: 'start', ...options });
}

/** Run `fn(lease)` while holding the migration lock `<workDir>/.migrate.lock`. */
export function withMigrateLock(workDir, fn, options = {}) {
  return withLock(migrateLockDir(workDir), fn, { purpose: 'migrate', ...options });
}

/** Read a lock file directly (diagnostic helper; never throws on missing/malformed). */
export async function readLockSnapshot(lockDir) {
  const lockPath = normalizeLockPath(lockDir);
  try {
    const ownerText = await readFile(path.join(lockPath, LOCK_OWNER_FILE), 'utf8');
    const hbAgeMs = await readHeartbeatAgeMs(lockPath);
    return { lockPath, exists: true, ownerText, hbAgeMs };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { lockPath, exists: false, ownerText: null, hbAgeMs: null };
    throw err;
  }
}
