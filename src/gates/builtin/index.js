/**
 * Registers all built-in checks. Imported for side effects by define-check.js
 * and evaluate.js.
 */

import { defineCheck } from '../registry.js';
import { fail } from './helpers.js';
import {
  citationPolicy,
  cleanDeliverable,
  fileMinBytes,
  forbiddenPatterns,
  htmlSingleFile,
  internalMarkersValid,
  jsonGate,
  minChars,
  requiredSections,
} from './text.js';
import {
  extractionComplete,
  extractionIntegrity,
  manifestIntegrity,
  requiredArtifacts,
} from './artifacts.js';
import {
  authorityValid,
  claimsSources,
  conflictsAdjudicated,
  coverageComplete,
  traceabilityFinal,
  traceabilityValid,
  triangulation,
} from './claims.js';
import {
  finalMapValid,
  imagePlacementNotImplemented,
  keyClaimLocations,
  outlineValid,
  renderRecordValid,
} from './render.js';
import { planBoard, tasksComplete, verificationComplete } from './verify.js';
import { cleanupCheck, publishIntegrity } from './publish.js';

/**
 * `command` check: the workspace validator runner lives in PR-09. Until then
 * the check parses its parameters and FAILS CLOSED (never passes).
 */
async function commandNotImplemented(ctx, params = {}) {
  const hasCommand = typeof params.command === 'string' && params.command.trim().length > 0;
  const argsOk = params.args === undefined || Array.isArray(params.args);
  const failures = [];
  if (!hasCommand) failures.push({ code: 'CHECK_CONFIG_ERROR', message: 'command 检查缺少 command 字符串' });
  if (!argsOk) failures.push({ code: 'CHECK_CONFIG_ERROR', message: 'command 检查的 args 必须是数组（shell:false）' });
  failures.push({ code: 'CHECK_NOT_IMPLEMENTED', message: 'command 校验器运行器尚未实现（PR-09）；本检查固定失败，绝不空泛通过' });
  return fail(
    { examined: 0, command: hasCommand ? params.command : null, args: Array.isArray(params.args) ? params.args.length : 0, emptyReason: 'command validator runner not implemented in PR-03' },
    failures,
    { code: 'CHECK_NOT_IMPLEMENTED', provenance: 'workflow-declared' },
  );
}

const BUILTIN = {
  'min-chars': minChars,
  'required-sections': requiredSections,
  'file-min-bytes': fileMinBytes,
  'json-gate': jsonGate,
  'forbidden-patterns': forbiddenPatterns,
  'internal-markers-valid': internalMarkersValid,
  'claims-sources': claimsSources,
  triangulation,
  'conflicts-adjudicated': conflictsAdjudicated,
  'authority-valid': authorityValid,
  'coverage-complete': coverageComplete,
  'outline-valid': outlineValid,
  'image-placement': imagePlacementNotImplemented,
  'extraction-complete': extractionComplete,
  'extraction-integrity': extractionIntegrity,
  'render-record-valid': renderRecordValid,
  'clean-deliverable': cleanDeliverable,
  'citation-policy': citationPolicy,
  'html-single-file': htmlSingleFile,
  'final-map-valid': finalMapValid,
  'key-claim-locations': keyClaimLocations,
  'verification-complete': verificationComplete,
  'tasks-complete': tasksComplete,
  'plan-board': planBoard,
  'traceability-valid': traceabilityValid,
  'traceability-final': traceabilityFinal,
  command: commandNotImplemented,
  'publish-integrity': publishIntegrity,
  'cleanup-check': cleanupCheck,
  'manifest-integrity': manifestIntegrity,
  'required-artifacts': requiredArtifacts,
};

let registered = false;
export function registerBuiltinChecks() {
  if (registered) return BUILTIN;
  registered = true;
  for (const [type, fn] of Object.entries(BUILTIN)) defineCheck(type, fn);
  return BUILTIN;
}

registerBuiltinChecks();

export { BUILTIN };
