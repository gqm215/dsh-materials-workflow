/**
 * Office render adapter contract (PR-09, spec §9.4.1 / §8.3 / TEST-FMT-07).
 *
 * The engine never drives Office itself: the agent produces the candidate
 * (`50_final/candidate/<file>`), `50_final/render-notes.json` (required for
 * office-*) and `50_final/final-map.json`, using DSH Office tools/skills.
 * The engine then:
 *   1. validates render-notes (adapter / tool / command / exitCode 0 / hashes),
 *   2. hashes the candidate and builds the sidecar via built-in extraction
 *      (docx/pptx) and clean-scans the unpacked text,
 *   3. validates final-map (excerpt >= 16 for key claims, section, coverage),
 *   4. writes `50_final/render.json`, `50_final/deliverable.txt` and the final
 *      traceability matrix itself.
 *
 * pdf here means the Office route (`office-pdf`); faithful-reconstruct PDF is
 * `latex-pdf` (see latex.js). Preflight must report `office === 'present'`
 * for docx/pptx/office-pdf, otherwise start is blocked with TOOLCHAIN_MISSING.
 */

import path from 'node:path';
import { RENDER_ERROR_CODES, renderError } from './codes.js';
import {
  OFFICE_ADAPTERS,
  isOfficeAdapter,
  resolveAdapter,
  validateAgentRenderArtifacts,
  validateRenderNotes,
  expectedFinalMapWriter,
} from './record.js';

export const OFFICE_FORMATS = Object.freeze(['docx', 'pptx', 'pdf']);

/** Adapter for an Office-route format (pdf here always means office-pdf). */
export function officeAdapterForFormat(format) {
  switch (format) {
    case 'docx':
      return 'office-docx';
    case 'pptx':
      return 'office-pptx';
    case 'pdf':
      return 'office-pdf';
    default:
      throw renderError(RENDER_ERROR_CODES.RENDER_ADAPTER_UNAVAILABLE, `格式 ${JSON.stringify(format)} 不走 Office 路线`);
  }
}

/** True when the resolved adapter needs the Office tool surface. */
export function requiresOffice(adapter) {
  return OFFICE_ADAPTERS.includes(adapter);
}

/**
 * Office route contract facts for a format.
 * `candidateWriter:'agent'`, `notesRequired:true`, `finalMapWriter:'agent'`,
 * `sidecar`: 'candidate-text' for docx/pptx; 'pdf-text'|'skill-pdf' for pdf.
 */
export function officeContract({ format, workflow, workflowId, preset } = {}) {
  const adapter = resolveAdapter({ format, workflow, workflowId, preset });
  if (!isOfficeAdapter(adapter)) {
    return { adapter, office: false, candidateWriter: adapter === 'builtin-md' || adapter === 'builtin-html' || adapter === 'latex-pdf' ? 'engine' : null };
  }
  return {
    adapter,
    office: true,
    format,
    candidateWriter: 'agent',
    candidatePath: '50_final/candidate/<deliverable.file>',
    notesRequired: true,
    notesPath: '50_final/render-notes.json',
    finalMapWriter: expectedFinalMapWriter(adapter),
    finalMapPath: '50_final/final-map.json',
    sidecarPath: '50_final/deliverable.txt',
    sidecarSource: format === 'pdf' ? ['pdf-text', 'skill-pdf'] : ['candidate-text'],
    renderRecordWriter: 'engine',
    requiresPreflightOffice: 'present',
    fallbackFormats: ['md', 'html'],
  };
}

/** Candidate path helper: single-segment deliverable file under 50_final/candidate/. */
export function officeCandidatePath(runDir, deliverableFile) {
  if (typeof deliverableFile !== 'string' || deliverableFile === '' || deliverableFile.includes('/') || deliverableFile.includes('\\') || deliverableFile.includes('..')) {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, `deliverable.file 必须是单段文件名：${JSON.stringify(deliverableFile)}`);
  }
  return path.join(runDir, '50_final', 'candidate', deliverableFile);
}

/**
 * Validate the agent-written Office bundle (candidate + notes + final-map).
 * Thin, Office-specific wrapper around `validateAgentRenderArtifacts`.
 */
export async function validateOfficeArtifacts({ runDir, format, deliverableFile, workflow, workflowId, preset } = {}) {
  const adapter = resolveAdapter({ format, workflow, workflowId, preset });
  if (!isOfficeAdapter(adapter)) {
    throw renderError(RENDER_ERROR_CODES.INVALID_ARGUMENT, `validateOfficeArtifacts 需要 Office 格式（docx/pptx/pdf-office），实际 format=${format}`);
  }
  const res = await validateAgentRenderArtifacts({ adapter, runDir, deliverableFile });
  return { ...res, adapter, contract: officeContract({ format, workflow, workflowId, preset }) };
}

export { validateRenderNotes, validateAgentRenderArtifacts };
