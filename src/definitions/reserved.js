// Reserved names and built-in ids (spec §5.1, §8). Kept self-contained in
// src/definitions so PR-01 constants (src/constants.js) and PR-02 definitions
// can land independently; values are identical to the spec tables.

export const COMMAND_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;

// Built-in commands declared by bundle definitions (§5.1, excluding /materials).
export const BUILTIN_COMMAND_OWNERS = Object.freeze({
  'general-refine': Object.freeze({ kind: 'workflow', id: 'general-refine' }),
  'faithful-reconstruct': Object.freeze({ kind: 'workflow', id: 'faithful-reconstruct' }),
  'review-guide': Object.freeze({ kind: 'workflow', id: 'review-guide' }),
  'digest-card': Object.freeze({ kind: 'preset', id: 'digest-card' }),
  'research-report': Object.freeze({ kind: 'preset', id: 'research-report' }),
  'expand-brief': Object.freeze({ kind: 'preset', id: 'expand-brief' }),
  'ppt2book': Object.freeze({ kind: 'preset', id: 'ppt2book' }),
  'review-handbook': Object.freeze({ kind: 'preset', id: 'review-handbook' }),
  'open-book': Object.freeze({ kind: 'preset', id: 'open-book' }),
});

export const BUILTIN_COMMANDS = Object.freeze(Object.keys(BUILTIN_COMMAND_OWNERS));

// Initial verified DSH built-in command names (§5.1; A6 may extend the set).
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

export const RESERVED_COMMAND_NAMES = Object.freeze([
  'materials',
  ...BUILTIN_COMMANDS,
  ...DSH_BUILTIN_COMMANDS,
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

// §3.4.3 names the 7 built-in rubrics; §8.5/C-06 adds base-v1 + preset overrides.
export const BUILTIN_RUBRIC_IDS = Object.freeze([
  'rubric-standard-v1',
  'rubric-digest-v1',
  'rubric-research-v1',
  'rubric-expand-v1',
  'rubric-textbook-v1',
  'rubric-review-v1',
  'rubric-openbook-v1',
]);

export const BUILTIN_RUBRIC_BASE_IDS = Object.freeze(['base-v1']);

// Defensive aliases: §8.5 refers to effective rubrics by preset name; reserve
// those ids for rubric definitions too so no higher layer can claim them.
export const BUILTIN_RUBRIC_ALIAS_IDS = Object.freeze([...BUILTIN_PRESET_IDS]);

export const RESERVED_RUBRIC_IDS = Object.freeze([
  ...BUILTIN_RUBRIC_BASE_IDS,
  ...BUILTIN_RUBRIC_IDS,
  ...BUILTIN_RUBRIC_ALIAS_IDS,
]);

export const BUILTIN_IDS = Object.freeze({
  workflow: BUILTIN_WORKFLOW_IDS,
  preset: BUILTIN_PRESET_IDS,
  rubric: RESERVED_RUBRIC_IDS,
  'rubric-base': BUILTIN_RUBRIC_BASE_IDS,
});

export function isBuiltinId(kind, id) {
  return (BUILTIN_IDS[kind] ?? []).includes(id);
}

export function isReservedCommand(name) {
  return RESERVED_COMMAND_NAMES.includes(name);
}

/**
 * Is `command` a built-in command that only the owning bundle definition may
 * declare? Returns null when `command` is not a built-in command, otherwise
 * `{allowed:boolean, owner:{kind,id}}`.
 */
export function builtinCommandOwnership(scope, kind, id, command) {
  const owner = BUILTIN_COMMAND_OWNERS[command];
  if (!owner) return null;
  const allowed = scope === 'bundle' && owner.kind === kind && owner.id === id;
  return { allowed, owner };
}

// Expected built-in template names (used only for lint/validation when the
// templates directory has been delivered; templates are owned by PR-06).
export const BUILTIN_TEMPLATE_NAMES = Object.freeze([
  'general-refine',
  'digest-card',
  'research-report',
  'expand-brief',
  'ppt2book',
  'review-handbook',
  'open-book',
]);
