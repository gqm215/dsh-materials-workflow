/**
 * v0.1 compatibility / migration public surface (spec §4.9).
 */
export {
  migrateRuns,
  scanV1Runs,
  verifyLegacyEvidence,
  readV1View,
  buildLegacyState,
  buildLegacyEvidence,
  sanitizeRunId,
  chooseTargetId,
  SUPPORTED_DELIVERABLE_FORMATS,
  LEGACY_WARNING,
  LEGACY_EVIDENCE_STATUS,
  MIGRATION_KIND,
  MIGRATION_REPORT_KIND,
} from './v1.js';
