/**
 * Render layer facade (PR-09, spec §9.4–§9.7).
 *
 * Import from `src/render/index.js`:
 *  - templates: resolveTemplate, loadTemplateFile, validateTemplate,
 *    snapshotTemplate, replaceTemplateVariables, buildTemplateVars,
 *    templateRecord, TEMPLATE_VARIABLES
 *  - builtin md/html: renderMarkdownDocument, renderHtmlDocument,
 *    buildMapForRender, markdownToHtml, validateMarkdownSupported,
 *    htmlVisibleText, scanHtmlSelfContained, htmlSingleFileCheck
 *  - citation/final-map: convertDraftMarkers, parseReferences,
 *    extractInTextCitations, buildEngineFinalMap, validateFinalMap,
 *    assertFinalMapValid, deriveKeyClaims
 *  - clean: scanClean, cleanArtifact, scanDocxCandidate, scanPptxCandidate,
 *    scanHtmlArtifact, scanMdArtifact, validateCitationPolicy
 *  - record: resolveAdapter, adapterFormat, sidecar builders,
 *    validateRenderNotes, buildRenderRecord, validateRenderRecord,
 *    validateRenderRecordFiles, validateAgentRenderArtifacts
 *  - latex: buildLatexArgv, buildLatexCommand, compileLatex, assertLatexCompiled,
 *    validateLatexResult, texSourceToText, choosePdfSidecar, prepareLatexBuild
 *  - office: officeContract, officeAdapterForFormat, validateOfficeArtifacts
 *  - toolchain: preflightToolchain, requireToolchain, assertPreflight,
 *    capabilityMatrix, probeXelatex, probeTesseract, probePdftotext, probeOffice
 */

export { sha256Hex, sha8, tryDecodeUtf8, toIsoNow } from '../extract/util.js';
export * from './codes.js';
export * from './template.js';
export * from './html.js';
export * from './markdown.js';
export * from './citation.js';
export * from './builtin.js';
export * from './final-map.js';
export * from './clean.js';
export * from './record.js';
export * from './latex.js';
export * from './office.js';
export * from './toolchain.js';
