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
 *   4. Takeover is serialized by an atomic TAKEOVER CLAIM directory (BL-2):
 *      `<lockDir>.takeover`, created with non-recursive `mkdir` (EEXIST =
 *      another contender is taking over). The winner writes
 *      `claim.json {schemaVersion:1, pid, hostname, token, createdAt}` and
 *      ONLY THEN re-reads the CURRENT `lockDir/owner.json`. It may rename the
 *      lock directory to a unique quarantine ONLY if the current owner is
 *      still (a) a valid record, (b) the SAME token it originally observed
 *      dead, (c) same hostname, and (d) provably dead (`kill(pid,0)` throws
 *      ESRCH). If the current owner is alive, changed, missing, half-written
 *      or on another host, the winner ABANDONS (no rename), releases the
 *      claim, and the normal acquire loop continues. This closes the
 *      stale-observation TOCTOU: a new owner N that acquired the lock after
 *      the dead owner was cleared can never be moved by a slow waiter C,
 *      because C must hold the claim and its re-read sees N alive/changed.
 *      A stale/empty `claim` directory is NEVER auto-broken (not even when
 *      its PID is ESRCH): contenders wait until `LOCK_TIMEOUT`; the hint
 *      tells the operator to delete both the lock dir and the claim dir after
 *      confirming no process is running. This avoids a recursive takeover
 *      race. EPERM means alive; heartbeat age / TTL is NEVER a break criterion.
 *   5. Takeover (under the claim) and release still use `rename(lockDir,
 *      unique quarantine)` + token re-read; the quarantine owner token is
 *      compared before deleting. Windows "phantom success" (concurrent rename
 *      of the same directory reports success without moving it) is guarded by
 *      re-checking that the quarantine directory actually exists.
 *   6. Release first verifies the current owner token; a mismatch throws
 *      LOCK_LOST, sets `lease.lost=true`, and leaves the lock directory
 *      untouched. On a match it renames to `lockDir.release.<token>`,
 *      re-verifies the token there and only then deletes the quarantine. It
 *      NEVER unlinks the original path after a token check (which would race
 *      a new holder).
 *   7. Lease loss is observable: the diagnostic heartbeat timer checks the
 *      current owner on every tick; a token mismatch / vanished lock sets
 *      `lease.lost=true`, records `lostReason`/`lostOwner`, emits a
 *      `lease-lost` diagnostic, and (in `withLock`) makes the call reject
 *      with LOCK_LOST. Holders MUST call `await lease.assertOwned()` (or
 *      check `lease.lost`) before committing/writing in a critical section:
 *      the timer can only notice loss after the fact, and `withLock` cannot
 *      roll back writes already done inside the callback. Runtime callers
 *      (state/ledger/board commits) should assert ownership immediately
 *      before the commit point; `withLock` additionally checks `lease.lost`
 *      before returning success.
 *
 * Takeover-claim boundary: claims are only taken/removed by cooperating
 * contenders; no process other than the creator removes a claim. If the
 * claim holder crashes, takeover is blocked (safety over availability)
 * until an operator removes `<lockDir>.takeover`; normal acquisition of a
 * free lock still works because normal acquirers do not need the claim.
 * Two contenders can never both rename the lock directory because only the
 * claim holder renames.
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
  jsonText,
  renameWithRetry,
  tryReadJson,
  writeFileAtomic,
} from './fsx.js';
import { nowIso, sleep as defaultSleep } from './time.js';

/** Sibling directory used to serialize takeover attempts (BL-2). */
const LOCK_TAKEOVER_INFIX = '.takeover';
const TAKEOVER_CLAIM_FILE = 'claim.json';
const TAKEOVER_CLAIM_SCHEMA_VERSION = 1;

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
  const isLease = typeof leaseOrLockDir === 'object' && leaseOrLockDir !== null;
  const lockDir = normalizeLockPath(leaseOrLockDir);
  const token = isLease ? leaseOrLockDir.token : options.token;
  if (typeof token !== 'string' || token.length === 0) {
    throw invalidArgument('heartbeat 需要 lease.token 或 options.token');
  }
  const owner = await tryReadOwner(lockDir);
  if (!owner || owner.token !== token) {
    if (isLease) {
      markLeaseLost(leaseOrLockDir, {
        reason: 'heartbeat-token-mismatch',
        actualOwner: owner ?? null,
        onDiagnostic: options.onDiagnostic,
        source: 'heartbeat',
      });
    }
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
/* Takeover claim (BL-2)                                                      */
/* -------------------------------------------------------------------------- */

/** `<lockDir>.takeover` — sibling directory that serializes takeover attempts. */
export function takeoverClaimDir(lockDir) {
  return `${normalizeLockPath(lockDir)}${LOCK_TAKEOVER_INFIX}`;
}

/** Shape check for claim.json (token + pid + hostname; schemaVersion optional/1). */
export function isValidTakeoverClaim(claim) {
  if (!claim || typeof claim !== 'object' || Array.isArray(claim)) return false;
  if (claim.schemaVersion !== undefined && claim.schemaVersion !== TAKEOVER_CLAIM_SCHEMA_VERSION) return false;
  if (typeof claim.token !== 'string' || claim.token.length === 0) return false;
  if (!Number.isInteger(claim.pid) || claim.pid <= 0 || claim.pid > 0x7fffffff) return false;
  if (typeof claim.hostname !== 'string' || claim.hostname.length === 0) return false;
  return true;
}

/**
 * Inspect a takeover claim without modifying it. Never treats a claim as
 * stale/breakable: `pidAlive`/`ageMs` are diagnostic only. `claimState` is
 * `'absent' | 'ok' | 'missing' | 'invalid'` (a claim dir with a missing or
 * half-written claim.json is still an existing claim that blocks takeover).
 */
export async function inspectTakeoverClaim(lockDir, { now = Date.now(), kill } = {}) {
  const claimDir = takeoverClaimDir(lockDir);
  const claimPath = path.join(claimDir, TAKEOVER_CLAIM_FILE);
  let exists = false;
  try {
    exists = (await stat(claimDir)).isDirectory();
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  if (!exists) {
    return { claimDir, claimPath, exists: false, claim: null, claimState: 'absent', ageMs: null, pidAlive: null, pidLiveness: 'unknown' };
  }
  const res = await tryReadJson(claimPath, { validate: isValidTakeoverClaim });
  if (!res.ok) {
    return {
      claimDir,
      claimPath,
      exists: true,
      claim: null,
      claimState: res.missing ? 'missing' : 'invalid',
      ageMs: null,
      pidAlive: null,
      pidLiveness: 'unknown',
    };
  }
  const claim = res.value;
  const createdMs = typeof claim.createdAt === 'string' ? Date.parse(claim.createdAt) : Number.NaN;
  const liveness = pidLiveness(claim.pid, { kill });
  return {
    claimDir,
    claimPath,
    exists: true,
    claim,
    claimState: 'ok',
    ageMs: Number.isFinite(createdMs) ? Math.max(0, now - createdMs) : null,
    pidAlive: liveness === 'alive',
    pidLiveness: liveness,
  };
}

/** Read claim.json; returns the claim object or `null` (missing/invalid/absent). */
export async function readTakeoverClaim(lockDir) {
  const info = await inspectTakeoverClaim(lockDir);
  return info.claim;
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
  const claimInfo = await inspectTakeoverClaim(lockPath, { now, kill });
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
    takeoverBlockedByClaim: claimInfo.exists,
    takeoverClaim: claimInfo,
    /** Diagnostic only — TTL/heartbeat never authorizes a break. */
    heartbeatStale: hbAgeMs > LOCK_HEARTBEAT_INTERVAL_MS,
  };
}

/* -------------------------------------------------------------------------- */
/* Takeover / release helpers (rename-to-quarantine competition)              */
/* -------------------------------------------------------------------------- */

const RENAME_COMPETE_CODES = new Set(['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES', 'EBUSY']);

/**
 * Release the takeover claim we created (BL-2). Only the holder removes its
 * claim: claim.json token must match (or the dir must already be gone). Uses
 * the same unique-name rename + verify pattern as lock release; never
 * deletes a claim belonging to a different token.
 */
async function removeOwnedClaimDir(claimDir, token, options = {}) {
  const {
    onDiagnostic = null,
    platform = process.platform,
    rename,
  } = options;
  const renameFn = rename ?? fsRename;
  if (!(await isDirectory(claimDir))) return false;
  const claimFile = path.join(claimDir, TAKEOVER_CLAIM_FILE);
  const res = await tryReadJson(claimFile, { validate: isValidTakeoverClaim });
  if (res.ok && res.value.token !== token) {
    onDiagnostic?.({
      type: 'takeover-claim-token-mismatch',
      claimPath: claimDir,
      expectedToken: token,
      actualClaim: res.value,
    });
    return false;
  }
  const q = `${claimDir}${LOCK_RELEASE_INFIX}${token}`;
  try {
    await renameWithRetry(claimDir, q, { retries: 2, platform, rename: renameFn });
  } catch (err) {
    if (err && RENAME_COMPETE_CODES.has(err.code)) {
      // Never delete the claim directory on a failed/competing rename: a
      // stale claim must be removed manually, not auto-broken.
      onDiagnostic?.({
        type: 'takeover-claim-release-failed',
        claimPath: claimDir,
        code: err.code,
      });
      return false;
    }
    throw err;
  }
  if (!(await isDirectory(q))) {
    // Windows phantom success: nothing was moved; leave the claim for manual
    // handling rather than risk deleting another contender's claim.
    onDiagnostic?.({
      type: 'takeover-claim-release-phantom',
      claimPath: claimDir,
    });
    return false;
  }
  const qRes = await tryReadJson(path.join(q, TAKEOVER_CLAIM_FILE), { validate: isValidTakeoverClaim });
  if (qRes.ok && qRes.value.token !== token) {
    try {
      await renameFn(q, claimDir);
    } catch {
      /* keep quarantine and report via diagnostic below */
    }
    onDiagnostic?.({
      type: 'takeover-claim-token-mismatch',
      claimPath: claimDir,
      expectedToken: token,
      actualClaim: qRes.value,
    });
    return false;
  }
  try {
    await rm(q, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
  } catch (err) {
    onDiagnostic?.({
      type: 'takeover-claim-cleanup-failed',
      quarantine: q,
      code: err?.code,
    });
  }
  return true;
}

/**
 * Serialized takeover attempt (BL-2).
 *
 * 1. Atomically claim `<lockDir>.takeover` via `mkdir` (EEXIST => claim-busy;
 *    never broken automatically, not even for a dead claim PID).
 * 2. Write `claim.json {schemaVersion, pid, hostname, token, createdAt}`.
 * 3. RE-READ the CURRENT lock owner record and prove it is still the same
 *    provably-dead owner observed by the caller: valid record, token ===
 *    observedOwner.token, same hostname, `kill(pid,0)` => ESRCH. If the
 *    current owner is alive, changed, missing, half-written or remote:
 *    ABANDON (no rename of lockDir), release the claim, return `{taken:false,
 *    reason}` for the caller's normal acquire loop.
 * 4. Only then rename the lock dir to a unique quarantine, re-verify the
 *    quarantined owner token, and remove the quarantine. Release the claim.
 *
 * Because only the claim holder renames, a new owner N that acquired the
 * lock after A's dead lock was cleared is never moved: C's re-read under the
 * claim sees N (alive / different token) and abandons.
 *
 * `beforeTakeover` runs after the caller observed a dead owner and before
 * the claim mkdir; `beforeTakeoverClaim` runs after claim.json is written
 * and before the re-read; both are test injection hooks (never set in
 * production). Returns `{taken:true, quarantine}` or `{taken:false, reason}`.
 */
async function attemptTakeover(lockPath, observedOwner, token, options = {}) {
  const {
    onDiagnostic = null,
    platform = process.platform,
    rename,
    hostname = os.hostname(),
    kill,
    clock,
    beforeTakeover = null,
    beforeTakeoverClaim = null,
    beforeTakeoverRename = null,
  } = options;
  const renameFn = rename ?? fsRename;
  const claimDir = takeoverClaimDir(lockPath);
  const claimPath = path.join(claimDir, TAKEOVER_CLAIM_FILE);

  if (typeof beforeTakeover === 'function') {
    await beforeTakeover({ lockPath, observedOwner, token, claimDir });
  }

  // Atomic claim acquisition (sibling dir; parent exists because acquireLock
  // mkdirs the lock parent, and breakStaleLock callers use existing lock dirs).
  let claimCreated = false;
  try {
    await mkdir(claimDir);
    claimCreated = true;
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      return { taken: false, reason: 'claim-busy', claimPath: claimDir };
    }
    if (err && err.code === 'EPERM' && (await isDirectory(claimDir))) {
      return { taken: false, reason: 'claim-busy', claimPath: claimDir };
    }
    throw err;
  }

  try {
    const claim = {
      schemaVersion: TAKEOVER_CLAIM_SCHEMA_VERSION,
      pid: process.pid,
      hostname,
      token,
      createdAt: nowIso(clock),
    };
    try {
      await writeFileAtomic(claimPath, jsonText(claim), { fsync: true });
    } catch (err) {
      await rm(claimDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
    onDiagnostic?.({ type: 'takeover-claim-acquired', lockPath, claimPath: claimDir, token });

    if (typeof beforeTakeoverClaim === 'function') {
      await beforeTakeoverClaim({ lockPath, observedOwner, token, claimPath: claimDir });
    }

    /* ---- Re-read CURRENT owner under the claim; stale observation is not enough ---- */
    const currentRecord = await readOwnerRecord(lockPath);
    const current = currentRecord.owner;
    if (!current) {
      onDiagnostic?.({
        type: 'takeover-abandoned-owner-invalid',
        lockPath,
        claimPath: claimDir,
        ownerState: currentRecord.state,
        observedToken: observedOwner.token,
      });
      return { taken: false, reason: 'owner-invalid-or-missing', claimPath: claimDir };
    }
    if (current.token !== observedOwner.token) {
      onDiagnostic?.({
        type: 'takeover-abandoned-owner-changed',
        lockPath,
        claimPath: claimDir,
        observedToken: observedOwner.token,
        currentToken: current.token,
        currentOwner: current,
      });
      return { taken: false, reason: 'owner-changed', claimPath: claimDir };
    }
    if (current.hostname !== hostname) {
      onDiagnostic?.({
        type: 'takeover-abandoned-different-hostname',
        lockPath,
        claimPath: claimDir,
        currentOwner: current,
      });
      return { taken: false, reason: 'different-hostname', claimPath: claimDir };
    }
    const liveness = pidLiveness(current.pid, { kill });
    if (liveness !== 'dead') {
      onDiagnostic?.({
        type: 'takeover-abandoned-owner-alive',
        lockPath,
        claimPath: claimDir,
        pidLiveness: liveness,
        currentOwner: current,
      });
      return {
        taken: false,
        reason: liveness === 'alive' ? 'owner-alive' : 'liveness-unknown',
        claimPath: claimDir,
      };
    }

    if (typeof beforeTakeoverRename === 'function') {
      await beforeTakeoverRename({ lockPath, claimPath: claimDir, currentOwner: current });
    }

    /* ---- Still the same dead owner: only the claim holder may move it ---- */
    const quarantine = `${lockPath}${LOCK_QUARANTINE_INFIX}${token}`;
    try {
      await renameWithRetry(lockPath, quarantine, {
        retries: 2,
        platform,
        rename: renameFn,
      });
    } catch (err) {
      if (err && RENAME_COMPETE_CODES.has(err.code)) {
        return { taken: false, reason: 'rename-compete', code: err.code, claimPath: claimDir };
      }
      throw err;
    }

    // Windows note: concurrent renames of the same directory can report
    // success without moving it. Re-check that the quarantine really exists;
    // a phantom success did not move anything and must never delete.
    if (!(await isDirectory(quarantine))) {
      return { taken: false, reason: 'rename-compete', code: 'ENOENT', phantom: true, claimPath: claimDir };
    }

    const qOwner = await tryReadOwner(quarantine);
    if (!qOwner || qOwner.token !== current.token) {
      // Should be unreachable while we hold the claim (no other takeover can
      // rename, and the token matched the re-read). Defensive: restore when
      // possible, otherwise keep the quarantine and diagnose; never delete.
      if (!(await isDirectory(quarantine))) {
        return { taken: false, reason: 'rename-compete', code: 'ENOENT', phantom: true, claimPath: claimDir };
      }
      let restored = false;
      try {
        await renameFn(quarantine, lockPath);
        restored = true;
      } catch (err) {
        onDiagnostic?.({
          type: 'takeover-race-quarantine-kept',
          lockPath,
          quarantine,
          observedToken: current.token,
          actualOwner: qOwner ?? null,
          code: err.code,
        });
      }
      if (restored) {
        onDiagnostic?.({
          type: 'takeover-race-restored',
          lockPath,
          quarantine,
          observedToken: current.token,
          actualOwner: qOwner ?? null,
        });
      }
      return { taken: false, reason: 'token-mismatch', restored, claimPath: claimDir };
    }

    try {
      await rm(quarantine, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    } catch (err) {
      onDiagnostic?.({
        type: 'quarantine-cleanup-failed',
        lockPath,
        quarantine,
        code: err.code,
      });
    }
    onDiagnostic?.({
      type: 'takeover-completed',
      lockPath,
      claimPath: claimDir,
      ownerToken: current.token,
      ownerPid: current.pid,
    });
    return { taken: true, quarantine };
  } finally {
    if (claimCreated) {
      try {
        await removeOwnedClaimDir(claimDir, token, { rename: renameFn, platform, onDiagnostic });
      } catch (err) {
        // Never mask the takeover outcome: a claim-release failure leaves a
        // (stale) claim that blocks future takeovers until manual removal, so
        // surface it as a diagnostic; normal acquisition of a free lock still works.
        onDiagnostic?.({
          type: 'takeover-claim-release-error',
          claimPath: claimDir,
          code: err?.code,
          message: err?.message,
        });
      }
    }
  }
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
    timeoutMs = 2000,
    claimPollMs = 20,
    sleep = defaultSleep,
    clock,
    beforeTakeover = null,
    beforeTakeoverClaim = null,
    beforeTakeoverRename = null,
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

  // Serialized takeover via the atomic claim dir. A claim that is already
  // present is waited on (never auto-broken); the winner re-reads the owner
  // under the claim and only renames if it is still the same dead owner.
  const started = Date.now();
  const deadline = started + Math.max(0, Number(timeoutMs) || 0);
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- bounded claim wait loop
    const res = await attemptTakeover(lockPath, owner, token, {
      onDiagnostic,
      platform,
      rename,
      hostname,
      kill,
      clock,
      beforeTakeover,
      beforeTakeoverClaim,
      beforeTakeoverRename,
    });
    if (res.taken) {
      return { broken: true, reason: 'owner-process-dead-esrch', owner, lockPath, quarantine: res.quarantine };
    }
    if (res.reason !== 'claim-busy') {
      return {
        broken: false,
        reason: res.reason,
        owner,
        lockPath,
        ...(res.claimPath ? { claimPath: res.claimPath } : {}),
      };
    }
    if (Date.now() > deadline) {
      return {
        broken: false,
        reason: 'claim-busy',
        owner,
        lockPath,
        claimPath: res.claimPath,
        hint: `接管 claim 存在且不会自动打破（${res.claimPath}）；确认没有进程在运行后，手工删除该 claim 目录与锁目录`,
      };
    }
    // eslint-disable-next-line no-await-in-loop
    await sleep(claimPollMs);
  }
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

/**
 * Mark a lease as lost and stop its heartbeat timer (BL-2). Called on any
 * observed token mismatch (timer tick, manual heartbeat, assertOwned) or
 * release loss. Holders can inspect `lease.lost` / `lostReason` and MUST call
 * `assertOwned()` before committing; `withLock` rejects with LOCK_LOST when
 * the callback returns with `lease.lost === true`.
 */
function markLeaseLost(lease, { reason, actualOwner = null, onDiagnostic = null, source = 'heartbeat-timer' }) {
  if (!lease || typeof lease !== 'object') return;
  const firstLoss = lease.lost !== true;
  lease.lost = true;
  lease.lostReason = reason;
  lease.lostOwner = actualOwner ?? null;
  stopHeartbeat(lease);
  if (firstLoss) {
    onDiagnostic?.({
      type: 'lease-lost',
      source,
      reason,
      lockPath: lease.lockDir,
      expectedToken: lease.token,
      actualOwner: actualOwner ?? null,
    });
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
          markLeaseLost(lease, {
            reason: 'heartbeat-token-mismatch',
            actualOwner: owner ?? null,
            onDiagnostic,
            source: 'heartbeat-timer',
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
        // A failing heartbeat write can mean the lock directory was moved or
        // replaced (e.g. ENOENT). Re-read ownership: if it is no longer ours,
        // mark the lease lost so the holder can notice before committing.
        try {
          const owner = await tryReadOwner(lease.lockDir);
          if (!owner || owner.token !== lease.token) {
            stopped = true;
            clearInterval(timer);
            lease._heartbeatTimer = null;
            markLeaseLost(lease, {
              reason: 'heartbeat-write-failed-owner-mismatch',
              actualOwner: owner ?? null,
              onDiagnostic,
              source: 'heartbeat-timer',
            });
          }
        } catch {
          /* ownership re-check is best-effort; next tick retries */
        }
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
    lostReason: null,
    lostOwner: null,
    release: (options) => releaseLock(lease, { ...context, ...(options ?? {}) }),
    heartbeat: (options) => heartbeat(lease, { onDiagnostic: context.onDiagnostic, ...(options ?? {}) }),
    assertOwned: (options) => assertOwned(lease, { onDiagnostic: context.onDiagnostic, ...(options ?? {}) }),
    isLost: () => lease.lost === true || lease.released === true,
    inspect: (options) => inspectLock(lease.lockDir, options),
  };
  return lease;
}

/**
 * Assert that `lease` still owns the lock directory (BL-2). Works for a lease
 * object or `{lockDir, token}`. On any mismatch it sets `lease.lost=true`
 * (when a lease object is given), stops the heartbeat timer, emits a
 * `lease-lost` diagnostic and throws LOCK_LOST with
 * `{lockPath, expectedToken, actualOwner, reason}`. Critical-section holders
 * should call this immediately before committing/writing; a lease already
 * marked lost stays invalid even if the lock directory later reappears.
 */
export async function assertOwned(lease, options = {}) {
  if (!lease || typeof lease !== 'object' || typeof lease.lockDir !== 'string' || typeof lease.token !== 'string') {
    throw invalidArgument('assertOwned 需要 lease 对象（{lockDir, token}）');
  }
  const lockPath = path.resolve(lease.lockDir);
  if (lease.released === true) {
    throw lockLost({
      lockPath,
      expectedToken: lease.token,
      actualOwner: null,
      reason: 'lease-released',
    });
  }
  const owner = await tryReadOwner(lockPath);
  if (lease.lost === true || !owner || owner.token !== lease.token) {
    const reason = lease.lost === true
      ? (lease.lostReason ?? 'lease-lost')
      : (owner ? 'token-mismatch' : 'lock-missing');
    if (lease.lost !== true) {
      markLeaseLost(lease, {
        reason,
        actualOwner: owner ?? null,
        onDiagnostic: options.onDiagnostic,
        source: 'assertOwned',
      });
    }
    throw lockLost({
      lockPath,
      expectedToken: lease.token,
      actualOwner: owner ?? null,
      reason,
    });
  }
  return owner;
}

/**
 * Acquire a lock directory (spec §4.3.3). Resolves to a Lease
 * `{token, lockDir, pid, hostname, acquiredAt, purpose, release(), heartbeat(),
 * inspect()}`; rejects with LOCK_TIMEOUT carrying
 * `{lockPath, owner, hbAgeMs, waitedMs, hint}` or a raw fs error.
 *
 * Options: `{timeoutMs=30000, graceMs=2000, gracePollMs=50, pollMinMs=15,
 * pollJitterMs=45, purpose='', token=randomUUID(), clock, random, sleep,
 * hostname, kill, heartbeatIntervalMs=5000, onDiagnostic, platform, rename,
 * beforeTakeover, beforeTakeoverClaim, beforeTakeoverRename}`.
 * `kill`, `hostname`, `sleep`, `random`, `rename`, `platform` are injection
 * points for deterministic tests; production callers omit them. The
 * `beforeTakeover*` hooks are test-only injection points for reproducing the
 * stale-observation race (claimed before rename, re-read under the claim).
 * A contended acquisition whose observed owner is same-host + ESRCH takes
 * over through the atomic `<lockDir>.takeover` claim (see header); a busy or
 * stale claim is waited on until `LOCK_TIMEOUT`, which then reports
 * `details.takeoverClaim` and a manual-recovery hint.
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
    beforeTakeover = null,
    beforeTakeoverClaim = null,
    beforeTakeoverRename = null,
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

    // Only a provably dead owner on the same hostname may be taken over, and
    // only through the atomic takeover claim + under-claim re-read (BL-2).
    if (owner && owner.hostname === hostname && pidLiveness(owner.pid, { kill }) === 'dead') {
      // eslint-disable-next-line no-await-in-loop
      const res = await attemptTakeover(lockPath, owner, token, {
        onDiagnostic,
        platform,
        rename,
        hostname,
        kill,
        clock,
        beforeTakeover,
        beforeTakeoverClaim,
        beforeTakeoverRename,
      });
      if (res.taken) continue; // dead lock cleared; retry acquisition immediately
      // Claim busy / abandoned (owner changed, alive, invalid, ...): fall
      // through to the deadline check and normal backoff, then retry.
    }

    const now = Date.now();
    if (now > deadline) {
      // Re-read for the most accurate owner/hbAgeMs diagnostics.
      const currentOwner = (await tryReadOwner(lockPath)) ?? owner;
      const hbAgeMs = await readHeartbeatAgeMs(lockPath, { now, owner: currentOwner });
      const claimInfo = await inspectTakeoverClaim(lockPath, { now, kill });
      const details = {
        lockPath,
        owner: currentOwner ?? null,
        hbAgeMs,
        waitedMs: now - startedAt,
      };
      if (claimInfo.exists) {
        details.takeoverClaim = {
          claimPath: claimInfo.claimDir,
          claim: claimInfo.claim,
          claimState: claimInfo.claimState,
        };
      }
      const timeoutError = lockTimeout(details);
      if (claimInfo.exists) {
        // Never auto-break a (possibly stale) claim; give the operator the
        // exact paths to remove after confirming no process is running.
        timeoutError.hint = `${timeoutError.hint}；检测到接管 claim（${claimInfo.claimDir}，状态 ${claimInfo.claimState}）：确认没有进程在运行后手工删除该 claim 目录（陈旧 claim 不会自动打破）`;
      }
      throw timeoutError;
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
  const markLost = (reason, actualOwner = null) => {
    lease.lost = true;
    lease.lostReason = reason;
    lease.lostOwner = actualOwner ?? null;
    stopHeartbeat(lease);
  };

  if (lease.released === true) {
    return { released: false, alreadyReleased: true, lockPath };
  }
  stopHeartbeat(lease);

  const owner = await tryReadOwner(lockPath);
  if (!owner || owner.token !== token) {
    markLost(owner ? 'token-mismatch' : 'lock-missing', owner ?? null);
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
        markLost('release-rename-lost', nowOwner ?? null);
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
        markLost('release-rename-lost', ownerNow ?? null);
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
      const ownerNow = await tryReadOwner(lockPath);
      markLost('release-rename-phantom-success', ownerNow ?? null);
      throw lockLost({
        lockPath,
        expectedToken: token,
        actualOwner: ownerNow ?? null,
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
      markLost(ownerNow && ownerNow.token !== token ? 'token-mismatch' : 'release-rename-compete', ownerNow ?? null);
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
    markLost(
      restored ? 'release-token-mismatch-restored' : 'release-token-mismatch-restore-failed',
      qOwner ?? null,
    );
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
 *
 * BL-2: if the heartbeat timer (or an explicit `lease.assertOwned()` inside
 * `fn`) marked `lease.lost=true` during the callback, `withLock` rejects with
 * LOCK_LOST even when `fn` returned normally (the lock was found not to be
 * ours). This cannot undo writes already performed inside `fn`, so runtime
 * commit paths MUST call `await lease.assertOwned()` (or check `lease.lost`)
 * immediately before their commit point; this post-callback check is only a
 * second line of defense.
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
  if (!failure && lease.lost === true) {
    const actualOwner = lease.lostOwner ?? (await tryReadOwner(lease.lockDir));
    failure = lockLost({
      lockPath: lease.lockDir,
      expectedToken: lease.token,
      actualOwner: actualOwner ?? null,
      reason: lease.lostReason ?? 'lease-lost',
    });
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
  const takeoverClaim = await inspectTakeoverClaim(lockPath);
  try {
    const ownerText = await readFile(path.join(lockPath, LOCK_OWNER_FILE), 'utf8');
    const hbAgeMs = await readHeartbeatAgeMs(lockPath);
    return { lockPath, exists: true, ownerText, hbAgeMs, takeoverClaim };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { lockPath, exists: false, ownerText: null, hbAgeMs: null, takeoverClaim };
    throw err;
  }
}
