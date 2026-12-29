/**
 * Error codes owned by the extract/render layer (PR-08/09).
 *
 * Appendix A in docs/specs/v0.2.md lists the stable names; the spec allows
 * implementations to add codes. Codes used here but not yet in `src/errors.js`
 * (owned by the storage layer) are declared locally so `MaterialsError` still
 * carries a stable `code`:
 *   FINAL_MAP_INVALID, KEY_CLAIM_LOCATION_MISSING, CLEAN_VIOLATION,
 *   HTML_SINGLE_FILE_VIOLATION, RENDER_RECORD_INVALID, RENDER_SCAN_EMPTY,
 *   INVALID_MARKER, RENDER_UNSUPPORTED_CONTENT (already in appendix A).
 * They are safe to add to `src/errors.js` later (same names/semantics).
 */

import { MaterialsError } from '../errors.js';

export const RENDER_ERROR_CODES = Object.freeze({
  TEMPLATE_MISSING: 'TEMPLATE_MISSING',
  TEMPLATE_INVALID: 'TEMPLATE_INVALID',
  RENDER_UNSUPPORTED_CONTENT: 'RENDER_UNSUPPORTED_CONTENT',
  RENDER_ADAPTER_UNAVAILABLE: 'RENDER_ADAPTER_UNAVAILABLE',
  RENDER_NOTES_MISSING: 'RENDER_NOTES_MISSING',
  RENDER_RECORD_INVALID: 'RENDER_RECORD_INVALID',
  LATEX_COMPILE_FAILED: 'LATEX_COMPILE_FAILED',
  FINAL_MAP_INVALID: 'FINAL_MAP_INVALID',
  KEY_CLAIM_LOCATION_MISSING: 'KEY_CLAIM_LOCATION_MISSING',
  CLEAN_VIOLATION: 'CLEAN_VIOLATION',
  HTML_SINGLE_FILE_VIOLATION: 'HTML_SINGLE_FILE_VIOLATION',
  INVALID_MARKER: 'INVALID_MARKER',
  RENDER_SCAN_EMPTY: 'RENDER_SCAN_EMPTY',
  TOOLCHAIN_MISSING: 'TOOLCHAIN_MISSING',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
});

/** Create a MaterialsError with a render-layer code (stable `.code`). */
export function renderError(code, message, details = {}, options = {}) {
  return new MaterialsError(code, { message, details, ...options });
}
