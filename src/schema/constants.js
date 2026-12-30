// Shared closed enums for the v0.2 definition schemas (spec §3, §6.4.1, §8).
// No third-party validation library: these are plain data + hand-written checks.

export const SCHEMA_VERSION = 2;

export const KINDS = Object.freeze({
  workflow: 'materials-workflow/workflow',
  preset: 'materials-workflow/preset',
  rubric: 'materials-workflow/rubric',
  rubricBase: 'materials-workflow/rubric-base',
});

export const MODES = Object.freeze(['faithful', 'synthesize', 'expand']);
export const FORMATS = Object.freeze(['md', 'docx', 'pptx', 'pdf', 'html']);
export const DEPTHS = Object.freeze(['overview', 'standard', 'deep']);
export const GRANULARITIES = Object.freeze(['brief', 'standard', 'detailed']);
export const CITATION_POLICIES = Object.freeze(['references', 'none']);
export const EXTERNAL_LINKS = Object.freeze(['forbid', 'allow']);
export const AUTHORITY_RULES = Object.freeze(['earlier-wins', 'later-wins']);
export const DELIVERABLE_STRUCTURE_SOURCES = Object.freeze(['explicit', 'slide-outline']);
export const VERIFY_ROLES = Object.freeze(['verifier', 'reviewer']);
export const APPROVAL_GATES = Object.freeze(['requirement', 'plan', 'final', 'custom']);
export const CONFIRM_TARGETS = Object.freeze(['requirement', 'plan', 'final']);
export const APPROVAL_POLICIES = Object.freeze(['human', 'auto', 'none']);
export const STAGE_KINDS = Object.freeze([
  'builtin-intake',
  'work',
  'render',
  'verify',
  'approval',
  'builtin-publish',
]);
export const GATE_KINDS = Object.freeze(['requirement', 'plan', 'final', 'custom']);

export const UNIT_TYPES = Object.freeze(['file', 'section', 'slide', 'image', 'question']);
export const ENUMERATORS = Object.freeze([
  'manifest-files',
  'md-sections',
  'pptx-slides',
  'pptx-images',
  'question-patterns',
]);
// enumerator <-> unit type/key mapping (§3.3.3 closed set)
export const ENUMERATOR_UNIT = Object.freeze({
  'manifest-files': 'file',
  'md-sections': 'section',
  'pptx-slides': 'slide',
  'pptx-images': 'image',
  'question-patterns': 'question',
});

export const EXCLUSION_REASONS = Object.freeze([
  'duplicate',
  'out-of-scope',
  'obsolete',
  'unreadable',
  'user-excluded',
  'unit-vanished',
]);

export const DEFAULT_CRITICAL_DOMAINS = Object.freeze([
  'claims',
  'coverage',
  'traceability',
  'citations',
  'clean-deliverable',
  'source-integrity',
]);

export const CHECK_TYPES = Object.freeze([
  'min-chars',
  'required-sections',
  'file-min-bytes',
  'json-gate',
  'forbidden-patterns',
  'internal-markers-valid',
  'claims-sources',
  'triangulation',
  'conflicts-adjudicated',
  'authority-valid',
  'coverage-complete',
  'outline-valid',
  'image-placement',
  'extraction-complete',
  'extraction-integrity',
  'render-record-valid',
  'clean-deliverable',
  'citation-policy',
  'html-single-file',
  'final-map-valid',
  'key-claim-locations',
  'verification-complete',
  'tasks-complete',
  'plan-board',
  'traceability-valid',
  'traceability-final',
  'command',
  'publish-integrity',
  'cleanup-check',
  'manifest-integrity',
  'required-artifacts',
]);

// Adapter enum is the single closed enum from §9.4.1 (N-05).
export const RENDER_ADAPTERS = Object.freeze([
  'builtin-md',
  'builtin-html',
  'latex-pdf',
  'office-docx',
  'office-pptx',
  'office-pdf',
]);

// Template variables allowed in stage instructions (§3.3.1). No expressions/JS.
export const INSTRUCTION_VARIABLES = Object.freeze([
  'title',
  'runId',
  'deliverable',
  'deliverableFile',
  'structure',
  'depth',
  'granularity',
  'sourcesDir',
  'operatorList',
  'requirementCard',
  'workDir',
  'presetTitle',
  'preset',
  'workflow',
]);

export const REQUIREMENT_FIELDS_BY_CHECK = Object.freeze({
  'min-chars': Object.freeze(['deliverable.minChars']),
  'required-sections': Object.freeze(['deliverable.structure']),
  'file-min-bytes': Object.freeze(['deliverable.minBytes']),
});

export const PARAM_TYPES = Object.freeze(['string', 'integer', 'boolean', 'enum', 'list']);
export const LIST_ITEM_TYPES = Object.freeze(['string', 'integer', 'enum']);
export const PARAM_TARGETS = Object.freeze([
  'deliverable.structure',
  'deliverable.citationPolicy',
  'directories.work',
  'directories.deliverables',
  'directories.evidence',
]);

export const MAX_DELIVERABLE_STRUCTURE_ITEM = 80;
