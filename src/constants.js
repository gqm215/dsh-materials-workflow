/**
 * Shared constants for dsh-materials-workflow v0.2 (PR-01 storage core).
 *
 * Only Node built-ins are used. Values follow docs/specs/v0.2.md rev4:
 *   - §3.1 generic values (req-id/runId, stage id, time, ids)
 *   - §4.1 directories, §4.3 lock/atomic write, §4.4 journal
 *   - §5.1 reserved command names, §8.6 built-in preset ids
 *
 * This file is intentionally dependency-free so every layer (definitions,
 * storage, run, ledger, guards, evidence) can import it without cycles.
 */

/** Schema version for all v0.2 JSON contracts. */
export const SCHEMA_VERSION = 2;

/* -------------------------------------------------------------------------- */
/* Identity patterns and id formats (§3.1)                                    */
/* -------------------------------------------------------------------------- */

/** `<req-id>` / `runId` pattern (runId === req-id). */
export const REQ_ID_PATTERN = /^[a-z0-9][a-z0-9-]{2,47}$/;
/** Stage id pattern; `intake` is always stage 0. */
export const STAGE_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;
/** DSH command name pattern (§5.1). */
export const COMMAND_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;

export const REQ_ID_MIN_LENGTH = 3;
export const REQ_ID_MAX_LENGTH = 48;
/** Automatic req-id allocation retries at most 16 times on collision (§3.1). */
export const AUTO_REQ_ID_MAX_ATTEMPTS = 16;
/** Fallback slug when neither preset nor workflow yields a usable slug. */
export const DEFAULT_REQ_ID_SLUG = 'run';

/* -------------------------------------------------------------------------- */
/* Reserved command names / built-in ids (§5.1, §8.5, §8.6)                   */
/* -------------------------------------------------------------------------- */

/** Built-in `/materials` family commands; definitions must not reuse them. */
export const RESERVED_COMMANDS = Object.freeze([
  'materials',
  'general-refine',
  'digest-card',
  'research-report',
  'expand-brief',
  'faithful-reconstruct',
  'ppt2book',
  'review-guide',
  'review-handbook',
  'open-book',
]);

/** DSH system commands that definitions must never shadow (§5.1, A6 initial set). */
export const DSH_BUILTIN_COMMANDS = Object.freeze([
  'goal',
  'compact',
  'feedback',
  'plan',
  'timeline',
  'loop',
  'help',
  'clear',
  'resume',
  'new',
  'model',
]);

/** Union of all reserved command names. */
export const RESERVED_COMMAND_NAMES = Object.freeze([
  ...new Set([...DSH_BUILTIN_COMMANDS, ...RESERVED_COMMANDS]),
]);

export const BUILTIN_WORKFLOW_IDS = Object.freeze([
  'general-refine',
  'faithful-reconstruct',
  'review-guide',
]);

export const BUILTIN_PRESET_IDS = Object.freeze([
  'digest-card',
  'research-report',
  'expand-brief',
  'custom-template',
  'ppt2book',
  'review-handbook',
  'open-book',
]);

export const BUILTIN_RUBRIC_IDS = Object.freeze([
  'base-v1',
  'rubric-standard-v1',
  'rubric-digest-v1',
  'rubric-research-v1',
  'rubric-expand-v1',
  'rubric-textbook-v1',
  'rubric-review-v1',
  'rubric-openbook-v1',
]);

/* -------------------------------------------------------------------------- */
/* Directories and workspace layout (§4.1, §4.2)                              */
/* -------------------------------------------------------------------------- */

/** Default engine work directory (`<workspace>/_dsh`). */
export const DEFAULT_WORK_DIR = '_dsh';
/** Default directory values before `<req-id>` expansion (§4.1). */
export const DEFAULT_DIRECTORIES = Object.freeze({
  work: '_dsh',
  deliverables: 'deliverables/<req-id>',
  evidence: 'evidence/<req-id>',
});
export const REQ_ID_PLACEHOLDER = '<req-id>';
/** Fixed workspace-level directories (§4.1). */
export const REQUIREMENTS_DIR = 'requirements';
export const DELIVERABLES_DIR = 'deliverables';
export const EVIDENCE_DIR = 'evidence';
/** Workspace user definitions directory, relative to `<workspace>`. */
export const WORKSPACE_DEFINITIONS_DIR = '.dsh/materials';
/** Run-internal directory names. */
export const RUN_META_DIR = '.workflow';
export const RUNS_DIR_NAME = 'runs';
export const INTAKE_DIR_NAME = '.intake';
export const MIGRATIONS_DIR_NAME = 'migrations';

/** Run-internal paths, relative to `<work>/runs/<run-id>/`. */
export const RUN_PATHS = Object.freeze({
  metaDir: '.workflow',
  state: '.workflow/state.json',
  journal: '.workflow/journal.json',
  events: '.workflow/events.jsonl',
  idempotency: '.workflow/idempotency.json',
  request: '.workflow/request.json',
  requirementSnapshot: '.workflow/requirement.json',
  lockDir: '.workflow/lock',
  definitionSnapshot: '.workflow/definition.json',
  presetSnapshot: '.workflow/preset.json',
  rubricSnapshot: '.workflow/rubric.json',
  manifest: '00_intake/manifest.jsonl',
  publishFailedDir: '50_final/publish-failed',
  publishTmpPrefix: '.tmp-publish-',
});

/** Global short-lived lock directory names under `<work>/`. */
export const START_LOCK_NAME = '.start.lock';
export const MIGRATE_LOCK_NAME = '.migrate.lock';
/** Staging prefix under `<work>/runs/` for atomic start (§4.4.3). */
export const RUN_STAGING_PREFIX = '.tmp-';
/** Orphan staging cleanup TTL (5 minutes, §4.4 item 3). */
export const STAGING_ORPHAN_TTL_MS = 5 * 60 * 1000;

/** Top-level run directories that must never be deleted by recovery (§4.2). */
export const PERSISTENT_RUN_DIRS = Object.freeze([
  '.workflow',
  '00_intake',
  'extraction',
  'units',
  'ledger',
  'board',
  '10_brief',
  '15_outline',
  '20_corpus',
  '25_plan',
  '30_draft',
  '40_verify',
  '50_final',
]);

/* -------------------------------------------------------------------------- */
/* Lock protocol (§4.3.3, B-04)                                               */
/* -------------------------------------------------------------------------- */

export const LOCK_SCHEMA_VERSION = 1;
/** Default wait budget for a contended lock. */
export const LOCK_TIMEOUT_MS = 30_000;
/** Grace period for a missing/half-written owner.json before deciding "no owner". */
export const LOCK_GRACE_MS = 2000;
/** Poll interval inside the grace wait. */
export const LOCK_GRACE_POLL_MS = 50;
/** Contention poll backoff: sleep(15 + random() * 45). */
export const LOCK_POLL_MIN_MS = 15;
export const LOCK_POLL_JITTER_MS = 45;
/** Diagnostic heartbeat write interval (never used to break a lock). */
export const LOCK_HEARTBEAT_INTERVAL_MS = 5000;
export const LOCK_OWNER_FILE = 'owner.json';
export const LOCK_HEARTBEAT_FILE = 'heartbeat';
/** Suffixes for unique quarantine names (takeover / release). */
export const LOCK_QUARANTINE_INFIX = '.quarantine.';
export const LOCK_RELEASE_INFIX = '.release.';

/* -------------------------------------------------------------------------- */
/* Journal / commit protocol (§4.4)                                           */
/* -------------------------------------------------------------------------- */

export const JOURNAL_KINDS = Object.freeze([
  'stage',
  'approve',
  'revise',
  'reconfirm',
  'resume',
  'reopen',
  'publish',
]);
export const DEFAULT_JOURNAL_KIND = 'stage';
export const PUBLISH_JOURNAL_KIND = 'publish';

/** Fault-injection env vars (§4.4.4; only active when NODE_ENV === 'test'). */
export const FAULT_ENV = 'MATERIALS_TEST_FAULT';
export const TEST_ENV_VALUE = 'test';
export const FAULT_EXIT_CODE = 137;

/* -------------------------------------------------------------------------- */
/* Defaults: budget, board lease, idempotency window (§3.3.6, §6.2.2, §4.3.4) */
/* -------------------------------------------------------------------------- */

export const DEFAULT_BUDGET = Object.freeze({
  maxWallMs: 7_200_000,
  maxSubagents: 6,
  longRunning: false,
});
export const LONG_RUNNING_WALL_MS = 86_400_000;
export const DEFAULT_TASK_LEASE_MS = 10 * 60 * 1000;
export const IDEMPOTENCY_WINDOW = 100;

/* -------------------------------------------------------------------------- */
/* Audit event types owned by the storage layer                               */
/* -------------------------------------------------------------------------- */

export const STORAGE_EVENTS = Object.freeze({
  runRecovered: 'run/recovered',
  publishFailed: 'publish/failed',
  publishDriftDetected: 'publish/drift-detected',
});

/** Legacy v0.1 file names that must never be produced by v0.2 writers. */
export const LEGACY_V1_PATHS = Object.freeze(['engine.js', 'workflows/materials.json']);
