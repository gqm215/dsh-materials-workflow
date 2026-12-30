/**
 * Ledger public surface (spec §2.3, §3.7, §6.5/§6.6).
 */
export { ledgerAction, LEDGER_ACTIONS, LEDGER_READ_ACTIONS, LEDGER_WRITE_ACTIONS, applyGapReconfirm } from './action.js';
export {
  COVERAGE_STATES,
  ALLOWED_TRANSITIONS,
  DEFAULT_EXCLUSION_REASONS,
  readCoverage,
  writeCoverage,
  emptyCoverage,
  statsFor,
  validateTransition,
  applyMarkToDocs,
  applyMarkBatch,
  coverageCompleteness,
  normalizeRefs,
  coverageFile,
  unitIdOf,
} from './coverage.js';
export {
  GAP_KINDS,
  GAP_SEVERITIES,
  GAP_STATUSES,
  readGaps,
  writeGaps,
  emptyGaps,
  addGap,
  resolveGap,
  acceptGap,
  summarizeGaps,
  nextGapId,
  findGap,
  gapsFile,
} from './gaps.js';
export {
  UNIT_TYPES,
  ENUMERATORS,
  UNIT_TYPE_INFO,
  unitDefsFor,
  enumerateUnits,
  enumerateCandidates,
  reconcileUnits,
  readManifestEntries,
  readExtractionIndex,
  writeUnitsInventory,
  validateUnitTypeDefs,
  unitsFile,
} from './units.js';
export {
  CLAIM_LABELS,
  CLAIM_ID_RE,
  normalizeQuote,
  readClaims,
  loadSourceAnchorText,
  validateClaims,
  validateTriangulation,
  computeKeyClaims,
  reproduceClaimData,
  claimsFile,
} from './claims.js';
export {
  validateTraceability,
  expectedTraceRows,
  summarizeTraceRows,
  locateInText,
  headingsFromText,
  DRAFT_TRACE_REL,
  FINAL_TRACE_REL,
  SIDECAR_REL,
} from './traceability.js';
export {
  CONFLICT_RESOLUTION_BY,
  AUTHORITY_RULES,
  readConflicts,
  readAuthority,
  resolveAuthorityOrder,
  authorityWinner,
  syncAuthority,
  linkConflictGaps,
  validateConflicts,
  applyConflictResolution,
  conflictsText,
  conflictsFile,
  authorityFile,
} from './conflicts.js';
export { recheck, reproduceClaim, deepVerifyEvidence } from './replay.js';
