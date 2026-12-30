/**
 * Render/final-map checks (spec §6.4.1, §9.7.2, §6.3.1, §8.3, BL-9/BL-10):
 *
 *  - render-record-valid: `50_final/render.json` is engine-generated; hashes
 *    must match actual candidate/sidecar/final-map/draft; adapter must match
 *    format; template hash must match the startup snapshot; the draft path is
 *    resolved from the workflow/stage (faithful-reconstruct uses
 *    `30_draft/textbook.md`, the default is `30_draft/draft.md`).
 *  - final-map-valid / key-claim-locations: DELEGATE to the committed strong
 *    validator `src/render/final-map.js` `validateFinalMap` (writer/adapter/
 *    candidate hash/runId/claims/excerpts/sections/acceptance/citations).
 *  - outline-valid: rejects 0 slide units (`OUTLINE_NO_SLIDE_UNITS`), validates
 *    sections/slideNos against the discovered slide units, and only allows
 *    `unplaced` entries when the unit is excluded/failed in the coverage ledger
 *    and has a related open/accepted gap.
 *  - image-placement: real implementation (no longer CHECK_NOT_IMPLEMENTED):
 *    every image unit has exactly one image-map record; original/redraw hash
 *    binding; `imageMode=original` forbids redraw; redraw needs tool +
 *    comparisonPath; unplaced images need excluded/failed + gap.
 */

import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { hashFile } from '../../fsx.js';
import { validateFinalMap } from '../../render/final-map.js';
import { resolveDraftRel } from '../../run/clean-eval.js';
import {
  adapterWriter,
  candidateInfo,
  claimsInfo,
  effectiveAdapter,
  fail,
  failure,
  finalMapInfo,
  headingsFromText,
  keyClaimIds,
  ok,
  paramFile,
  readJsonSafe,
  readJsonlSafe,
  renderRecordInfo,
  runRel,
  sidecarInfo,
  traceabilityFinalInfo,
} from './helpers.js';

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function isSha256(v) {
  return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
}

function isIso(v) {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v);
}

/* -------------------------------------------------------------------------- */
/* render-record-valid                                                        */
/* -------------------------------------------------------------------------- */

/**
 * render-record-valid: `50_final/render.json` is engine-generated; hashes must
 * match actual candidate/sidecar/final-map/draft; adapter must match format;
 * template hash must match the startup snapshot; UI/LaTeX tools need exitCode 0.
 * The draft artifact path follows `resolveDraftRel` (faithful → textbook.md).
 */
export async function renderRecordValid(ctx, params = {}) {
  const recordInfo = await renderRecordInfo(ctx);
  const record = recordInfo.doc;
  const adapter = effectiveAdapter(ctx);
  const cand = await candidateInfo(ctx);
  const sidecar = await sidecarInfo(ctx);
  const map = await finalMapInfo(ctx);
  const draftRel = resolveDraftRel({
    workflow: ctx.workflow ?? null,
    stageDef: ctx.stageDef ?? null,
    requirement: ctx.requirement ?? null,
  });
  const draftAbs = path.join(ctx.runDir, ...draftRel.split('/'));
  const emptyScope = { examined: 0, adapter, candidateSha256: null, sidecarSha256: null, finalMapSha256: null, writer: null, draftRel };
  if (!record || typeof record !== 'object') {
    return fail(emptyScope, [failure('RENDER_RECORD_INVALID', '50_final/render.json 缺失或无法解析（必须由引擎生成）')]);
  }
  const failures = [];
  if (record.schemaVersion !== 2 || record.kind !== 'materials-workflow/render-record') {
    failures.push(failure('RENDER_RECORD_INVALID', 'render.json 的 schemaVersion/kind 非法'));
  }
  if (record.runId !== undefined && ctx.state?.runId && record.runId !== ctx.state.runId) {
    failures.push(failure('RENDER_RECORD_INVALID', `render.json runId=${String(record.runId)} 与运行 ${ctx.state.runId} 不一致`));
  }
  if (record.adapter !== adapter) failures.push(failure('RENDER_RECORD_INVALID', `render.json adapter=${String(record.adapter)} 与需求格式推导的 ${adapter} 不符`));
  // candidate
  if (!cand.exists) failures.push(failure('RENDER_RECORD_INVALID', `候选文件不存在：${cand.rel}`));
  if (!record.candidate || typeof record.candidate !== 'object') {
    failures.push(failure('RENDER_RECORD_INVALID', 'render.json 缺少 candidate'));
  } else {
    if (record.candidate.path !== cand.rel) failures.push(failure('RENDER_RECORD_INVALID', `render.json candidate.path 应为 ${cand.rel}（实际 ${String(record.candidate.path)}）`));
    if (record.candidate.sha256 !== cand.sha256) failures.push(failure('RENDER_RECORD_INVALID', 'render.json candidate.sha256 与候选实际哈希不符'));
    if (record.candidate.bytes !== cand.bytes) failures.push(failure('RENDER_RECORD_INVALID', 'render.json candidate.bytes 与候选实际字节数不符'));
  }
  // sidecar
  if (!sidecar.exists) failures.push(failure('RENDER_RECORD_INVALID', '缺少 50_final/deliverable.txt 侧车'));
  if (!record.sidecar || typeof record.sidecar !== 'object') {
    failures.push(failure('RENDER_RECORD_INVALID', 'render.json 缺少 sidecar'));
  } else {
    if (record.sidecar.path !== '50_final/deliverable.txt') failures.push(failure('RENDER_RECORD_INVALID', 'render.json sidecar.path 必须为 50_final/deliverable.txt'));
    if (record.sidecar.sha256 !== sidecar.sha256) failures.push(failure('RENDER_RECORD_INVALID', 'render.json sidecar.sha256 与侧车实际哈希不符'));
    if (!['candidate-text', 'tex-source', 'pdf-text', 'skill-pdf'].includes(record.sidecar.source)) failures.push(failure('RENDER_RECORD_INVALID', `render.json sidecar.source 非法：${String(record.sidecar.source)}`));
  }
  // final-map
  const expectedWriter = adapterWriter(adapter);
  if (!map.exists) failures.push(failure('RENDER_RECORD_INVALID', '缺少 50_final/final-map.json'));
  if (!record.finalMap || typeof record.finalMap !== 'object') {
    failures.push(failure('RENDER_RECORD_INVALID', 'render.json 缺少 finalMap'));
  } else {
    if (record.finalMap.path !== '50_final/final-map.json') failures.push(failure('RENDER_RECORD_INVALID', 'render.json finalMap.path 必须为 50_final/final-map.json'));
    if (record.finalMap.sha256 !== map.sha256) failures.push(failure('RENDER_RECORD_INVALID', 'render.json finalMap.sha256 与 final-map 实际哈希不符'));
    if (record.finalMap.writer !== expectedWriter) failures.push(failure('RENDER_RECORD_INVALID', `render.json finalMap.writer 应为 ${expectedWriter}（实际 ${String(record.finalMap.writer)}）`));
  }
  // draft (resolved from the workflow/stage: faithful → 30_draft/textbook.md)
  let draftSha = null;
  try {
    draftSha = await hashFile(draftAbs);
  } catch {
    draftSha = null;
  }
  if (!draftSha) failures.push(failure('RENDER_RECORD_INVALID', `缺少 ${draftRel}，无法核对 render.json source.draftSha256`));
  else if (record.source?.draftSha256 !== draftSha) failures.push(failure('RENDER_RECORD_INVALID', `render.json source.draftSha256 与 ${draftRel} 哈希不符`));
  // template hash == startup snapshot
  if (!record.template || typeof record.template !== 'object') {
    failures.push(failure('RENDER_RECORD_INVALID', 'render.json 缺少 template'));
  } else {
    const snap = ctx.state?.hashes?.templatesSnapshot ?? null;
    if (!isSha256(record.template.sha256)) failures.push(failure('RENDER_RECORD_INVALID', 'render.json template.sha256 非法'));
    else if (snap && record.template.sha256 !== snap) {
      // Allow per-template snapshot files when present: `.workflow/templates/<name>.*`
      let matched = false;
      if (typeof record.template.name === 'string' && record.template.name.length > 0) {
        try {
          const { readdir } = await import('node:fs/promises');
          const dir = path.join(ctx.runDir, '.workflow', 'templates');
          const entries = await readdir(dir);
          for (const name of entries) {
            if (name === record.template.name || name.startsWith(`${record.template.name}.`)) {
              const h = await hashFile(path.join(dir, name));
              if (h === record.template.sha256) { matched = true; break; }
            }
          }
        } catch {
          matched = false;
        }
      }
      if (!matched) failures.push(failure('RENDER_RECORD_INVALID', 'render.json template.sha256 与启动模板快照不一致'));
    }
  }
  // tool evidence
  if (!record.tool || typeof record.tool !== 'object' || typeof record.tool.name !== 'string') {
    failures.push(failure('RENDER_RECORD_INVALID', 'render.json 缺少 tool.name'));
  } else if (['latex-pdf', 'office-docx', 'office-pptx', 'office-pdf'].includes(adapter)) {
    if (record.tool.exitCode !== 0) failures.push(failure('RENDER_RECORD_INVALID', `render.json tool.exitCode 必须为 0（实际 ${String(record.tool.exitCode)}）`));
    if (!record.tool.command && !Array.isArray(record.tool.argv)) failures.push(failure('RENDER_RECORD_INVALID', 'render.json tool 需要 command/argv 证据'));
  }
  if (!isIso(record.startedAt) || !isIso(record.finishedAt)) failures.push(failure('RENDER_RECORD_INVALID', 'render.json startedAt/finishedAt 必须是 ISO UTC'));
  const scope = {
    examined: 5,
    adapter,
    candidateSha256: cand.sha256,
    sidecarSha256: sidecar.sha256,
    finalMapSha256: map.sha256,
    writer: expectedWriter,
    draftRel,
    draftSha256: draftSha,
    templateSha256: record.template?.sha256 ?? null,
    tool: record.tool ?? null,
  };
  if (failures.length > 0) return fail(scope, failures, { evidence: { renderJsonSha256: recordInfo.sha256 } });
  return ok(scope, { renderJsonSha256: recordInfo.sha256 });
}

/* -------------------------------------------------------------------------- */
/* final-map-valid / key-claim-locations (delegate: src/render/final-map.js)  */
/* -------------------------------------------------------------------------- */

async function finalMapContext(ctx) {
  const req = ctx.requirement ?? {};
  const cand = await candidateInfo(ctx);
  const sidecar = await sidecarInfo(ctx);
  const map = await finalMapInfo(ctx);
  const trace = await traceabilityFinalInfo(ctx);
  const adapter = effectiveAdapter(ctx);
  const keyClaims = await keyClaimIds(ctx);
  const claims = await claimsInfo(ctx);
  // Markdown headings are collected by the delegate itself; also pass HTML
  // headings (sidecar `<h1..3>`) and any heading-like text visible in sidecar.
  const headings = [...headingsFromText(sidecar.text)];
  // Requirement.acceptance is normalized to objects with ids by the runtime;
  // raw string entries (e.g. hand-built test requirements) carry no A# id, so
  // let the delegate derive acceptance ids from the final traceability matrix.
  const acceptanceIds = (Array.isArray(req.acceptance) ? req.acceptance : [])
    .map((a) => (typeof a === 'string' ? null : a?.id))
    .filter((id) => typeof id === 'string' && id.length > 0);
  return {
    req,
    cand,
    sidecar,
    map,
    trace,
    adapter,
    keyClaims,
    claims,
    headings,
    acceptanceIds: acceptanceIds.length > 0 ? acceptanceIds : undefined,
    expectedWriter: adapterWriter(adapter),
    citationPolicy: req.deliverable?.citationPolicy ?? 'references',
    runId: ctx.state?.runId,
  };
}

function delegateArgs(c) {
  return {
    finalMap: c.map.doc,
    adapter: c.adapter,
    candidate: { file: c.cand.file, sha256: c.cand.sha256 ?? null },
    sidecarText: c.sidecar.text,
    keyClaims: c.keyClaims,
    acceptanceIds: c.acceptanceIds,
    traceability: c.trace.doc,
    claims: c.claims.rows,
    expectedWriter: c.expectedWriter,
    citationPolicy: c.citationPolicy,
    headings: c.headings,
    runId: c.runId,
  };
}

/** Map the delegate's `[{code, detail, ...}]` failures to gate failures `{code, message: detail}`. */
function delegateFailures(list) {
  return (Array.isArray(list) ? list : []).map((f) => {
    const { code, detail, message, ...rest } = f ?? {};
    return failure(code ?? 'FINAL_MAP_INVALID', detail ?? message ?? 'final-map 校验失败', rest);
  });
}

/**
 * final-map-valid (§9.7.2 / §6.4.1): delegates to validateFinalMap
 * (writer/adapter/candidate hash/runId/claims/excerpts/sections/acceptance/
 * citations). Missing final-map / candidate / final traceability fails with
 * FINAL_MAP_INVALID.
 */
export async function finalMapValid(ctx, params = {}) {
  const c = await finalMapContext(ctx);
  const emptyScope = {
    examined: 0,
    adapter: c.adapter,
    writer: null,
    claims: 0,
    keyClaims: c.keyClaims.length,
    acceptance: 0,
    citations: 0,
    candidateSha256: c.cand.sha256 ?? null,
    finalMapSha256: c.map.sha256 ?? null,
    traceabilityFinalSha256: c.trace.sha256 ?? null,
    sidecarSha256: c.sidecar.sha256 ?? null,
  };
  if (!c.map.exists || !isPlainObject(c.map.doc)) {
    return fail({ ...emptyScope, examined: 1 }, [failure('FINAL_MAP_INVALID', '50_final/final-map.json 缺失或无法解析')], { sample: [] });
  }
  const preFailures = [];
  if (!c.cand.exists) preFailures.push(failure('FINAL_MAP_INVALID', `候选文件不存在：${c.cand.rel}`));
  if (!c.trace.exists || !isPlainObject(c.trace.doc)) {
    preFailures.push(failure('FINAL_MAP_INVALID', '50_final/traceability.json 缺失或无法解析，无法核对 section 与最终追踪一致'));
  }
  // The delegate validates `citationPolicy=none` only for `finalMap.citations`
  // being empty; residual `[n]` markers in the final sidecar are still a
  // §9.7.3 violation, so keep that supplement (do not weaken the old check).
  if (c.citationPolicy === 'none') {
    const residual = [...new Set([...String(c.sidecar.text ?? '').matchAll(/\[(\d{1,3})\]/g)].map((m) => Number(m[1])))];
    if (residual.length > 0) {
      preFailures.push(failure('FINAL_MAP_INVALID', `citationPolicy=none 但侧车残留 [n] 引用：[${residual.join(', ')}]（§9.7.3）`));
    }
  }
  const result = validateFinalMap(delegateArgs(c));
  const rScope = result.scope ?? {};
  const scope = {
    examined: Math.max(1, 2 + (Number.isInteger(rScope.keyClaims) ? rScope.keyClaims : c.keyClaims.length) + (Number.isInteger(rScope.acceptance) ? rScope.acceptance : 0)),
    adapter: c.adapter,
    writer: rScope.writer ?? c.map.doc?.writer ?? null,
    claims: Number.isInteger(rScope.claims) ? rScope.claims : 0,
    keyClaims: Number.isInteger(rScope.keyClaims) ? rScope.keyClaims : c.keyClaims.length,
    acceptance: Number.isInteger(rScope.acceptance) ? rScope.acceptance : 0,
    citations: Number.isInteger(rScope.citations) ? rScope.citations : 0,
    candidateSha256: c.cand.sha256 ?? null,
    finalMapSha256: c.map.sha256 ?? null,
    traceabilityFinalSha256: c.trace.sha256 ?? null,
    sidecarSha256: c.sidecar.sha256 ?? null,
  };
  const failures = [...preFailures, ...delegateFailures(result.failures)];
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, {
    finalMapSha256: c.map.sha256,
    candidateSha256: c.cand.sha256,
    sidecarSha256: c.sidecar.sha256,
    traceabilityFinalSha256: c.trace.sha256,
  });
}

/**
 * key-claim-locations: every key claim exactly one final-map entry whose
 * excerpt is locatable and whose section is consistent with the final
 * traceability matrix. Uses the same validateFinalMap run as final-map-valid
 * and keeps only key-claim/location failures (KEY_CLAIM_LOCATION_MISSING from
 * the delegate + FINAL_MAP_INVALID claim-location shape errors).
 *
 * Empty-range rule (unchanged): 0 key claims passes only with
 * allowEmpty/allowNoKeyClaims + reason; otherwise NO_KEY_CLAIMS.
 */
export async function keyClaimLocations(ctx, params = {}) {
  const c = await finalMapContext(ctx);
  const emptyScope = { examined: 0, keyClaims: c.keyClaims.length, mapped: 0, missing: c.keyClaims.length, file: c.map.rel };
  if (c.keyClaims.length === 0) {
    if (params.allowEmpty === true || params.allowNoKeyClaims === true) {
      return ok({ ...emptyScope, emptyReason: params.emptyReason ?? 'allowEmpty:true（无关键结论）' }, undefined, { allowEmpty: true });
    }
    return fail(emptyScope, [failure('NO_KEY_CLAIMS', 'claims 中没有 key:true 的关键结论；key-claim-locations 需要 allowEmpty+理由或至少 1 条关键结论')]);
  }
  if (!c.map.exists || !isPlainObject(c.map.doc)) {
    return fail({ ...emptyScope, examined: c.keyClaims.length }, [failure('FINAL_MAP_INVALID', '50_final/final-map.json 缺失或无法解析')]);
  }
  const result = validateFinalMap(delegateArgs(c));
  const allFailures = delegateFailures(result.failures);
  // Which key claims still have a failure mentioning them (missing/duplicate/
  // malformed location/excerpt/section/trace mismatch)? A key claim is "mapped"
  // only if it has exactly one claims entry and no failure mentions it.
  const failedIds = new Set();
  for (const f of result.failures ?? []) {
    const text = `${f?.detail ?? ''} ${f?.message ?? ''}`;
    for (const id of c.keyClaims) if (text.includes(id)) failedIds.add(id);
  }
  const mapClaims = Array.isArray(c.map.doc.claims) ? c.map.doc.claims : [];
  const counts = new Map();
  for (const entry of mapClaims) {
    if (entry && typeof entry.claimId === 'string') counts.set(entry.claimId, (counts.get(entry.claimId) ?? 0) + 1);
  }
  const mapped = c.keyClaims.filter((id) => counts.get(id) === 1 && !failedIds.has(id)).length;
  const scope = { examined: c.keyClaims.length, keyClaims: c.keyClaims.length, mapped, missing: c.keyClaims.length - mapped, file: c.map.rel };
  const keyFailures = allFailures.filter((f) => f.code === 'KEY_CLAIM_LOCATION_MISSING' || /关键结论|final-map\.claims/.test(String(f.message ?? '')));
  if (keyFailures.length > 0) return fail(scope, keyFailures, { sample: keyFailures.slice(0, 10) });
  return ok(scope, { finalMapSha256: c.map.sha256, sidecarSha256: c.sidecar.sha256 });
}

/* -------------------------------------------------------------------------- */
/* Shared coverage/gap helpers (outline-valid + image-placement)               */
/* -------------------------------------------------------------------------- */

function unitIdOf(u) {
  if (typeof u?.unitId === 'string' && u.unitId.length > 0) return u.unitId;
  if (typeof u?.id === 'string' && u.id.length > 0) return u.id;
  return null;
}

async function readCoverageAndGaps(ctx) {
  const [covDoc, gapsDoc] = await Promise.all([
    readJsonSafe(path.join(ctx.runDir, 'ledger', 'coverage.json')),
    readJsonSafe(path.join(ctx.runDir, 'ledger', 'gaps.json')),
  ]);
  const covUnits = Array.isArray(covDoc?.units) ? covDoc.units : [];
  const covById = new Map();
  for (const u of covUnits) {
    const id = unitIdOf(u);
    if (id && !covById.has(id)) covById.set(id, u);
  }
  const gapList = Array.isArray(gapsDoc?.gaps) ? gapsDoc.gaps : [];
  return { covById, gapList };
}

/**
 * A unit may be left unplaced/uncovered only when the coverage ledger marks it
 * `excluded` or `failed` AND a related gap is open/accepted. Returns a failure
 * message or null when the unit is eligible.
 */
function unplacedEligibilityReason(unitId, { covById, gapList }) {
  const cov = covById.get(unitId);
  if (!cov) return `单元 ${unitId} 未放置/未覆盖，且 ledger/coverage.json 中没有覆盖记录（必须为 excluded/failed 并关联 gap）`;
  if (!['excluded', 'failed'].includes(cov.state)) {
    return `单元 ${unitId} 未放置/未覆盖，覆盖状态为 ${String(cov.state)}（必须为 excluded 或 failed 并关联 gap）`;
  }
  const gapId = cov.gapId ?? null;
  const related = gapList.some((g) => {
    if (!g || typeof g !== 'object') return false;
    const st = g.status ?? 'open';
    if (st !== 'open' && st !== 'accepted') return false;
    if (gapId && (g.id === gapId || g.gapId === gapId)) return true;
    if (typeof g.unitId === 'string' && g.unitId === unitId) return true;
    return Array.isArray(g.unitIds) && g.unitIds.includes(unitId);
  });
  if (!related) return `单元 ${unitId} 未放置/未覆盖，缺少关联的 open/accepted gap（必须 excluded/failed + gap）`;
  return null;
}

/* -------------------------------------------------------------------------- */
/* outline-valid                                                              */
/* -------------------------------------------------------------------------- */

const SLIDE_ANCHOR_RE = /^slide\.(\d+)(?:\.|$)/;

function slidePrefixOf(workflow) {
  const defs = Array.isArray(workflow?.units) ? workflow.units : [];
  const def = defs.find((d) => d && d.type === 'slide');
  return typeof def?.idPrefix === 'string' && def.idPrefix.length > 0 ? def.idPrefix : 'SL';
}

/** Map a slide unit to the slide number used by outline.json (`slideNos`). */
function slideNoOfUnit(u, ordinal, prefix) {
  const id = unitIdOf(u);
  // Stable inventory order: SL-001 → 1, SL-002 → 2 (works across sources).
  if (id && id.startsWith(`${prefix}-`)) {
    const n = Number(id.slice(prefix.length + 1));
    if (Number.isInteger(n) && n >= 1) return n;
  }
  // Explicit coverage `slideNo`, then the slide.N anchor, then any numeric suffix.
  if (Number.isInteger(u?.slideNo) && u.slideNo >= 1) return u.slideNo;
  const am = SLIDE_ANCHOR_RE.exec(String(u?.anchor ?? ''));
  if (am) return Number(am[1]);
  if (id) {
    const sm = /-(\d+)$/.exec(id);
    if (sm && Number(sm[1]) >= 1) return Number(sm[1]);
  }
  return ordinal;
}

function finalizeSlideUnits(rows, prefix, source) {
  const seen = new Set();
  const units = [];
  for (const row of rows) {
    const unitId = unitIdOf(row);
    if (!unitId || seen.has(unitId)) continue;
    seen.add(unitId);
    units.push({ unitId, slideNo: slideNoOfUnit(row, units.length + 1, prefix), source, raw: row });
  }
  return units;
}

async function readExtractionSlideRows(ctx, prefix) {
  const rows = [];
  const idx = await readJsonlSafe(path.join(ctx.runDir, 'extraction', 'index.jsonl'));
  const sourceIds = [];
  for (const r of idx.rows) {
    const sid = r?.sourceId ?? r?.source ?? r?.id;
    if (typeof sid === 'string' && sid.length > 0 && !sourceIds.includes(sid)) sourceIds.push(sid);
  }
  if (sourceIds.length === 0) {
    // No index: scan extraction/<S>/ directories directly.
    try {
      const { readdir } = await import('node:fs/promises');
      const entries = await readdir(path.join(ctx.runDir, 'extraction'), { withFileTypes: true });
      for (const e of entries) if (e.isDirectory()) sourceIds.push(e.name);
    } catch {
      /* no extraction directory */
    }
  }
  for (const sid of sourceIds) {
    const dir = path.join(ctx.runDir, 'extraction', sid);
    const slides = await readJsonlSafe(path.join(dir, 'slides.jsonl'));
    const slideRows = (slides.exists ? slides.rows : [])
      .filter((s) => s && Number.isInteger(Number(s.slideNo)) && Number(s.slideNo) >= 1)
      .sort((a, b) => Number(a.slideNo) - Number(b.slideNo));
    if (slideRows.length > 0) {
      const nos = new Set();
      for (const s of slideRows) {
        const no = Number(s.slideNo);
        if (nos.has(no)) continue;
        nos.add(no);
        rows.push({
          unitId: `${prefix}-${String(rows.length + 1).padStart(3, '0')}`,
          type: 'slide',
          sourceId: sid,
          slideNo: no,
          anchor: `slide.${no}`,
          label: typeof s.title === 'string' ? s.title : null,
        });
      }
      continue;
    }
    // Fallback: derive slides from `slide.N` block anchors when slides.jsonl is absent.
    const blocks = await readJsonlSafe(path.join(dir, 'blocks.jsonl'));
    if (!blocks.exists) continue;
    const nos = new Set();
    for (const b of blocks.rows) {
      const m = SLIDE_ANCHOR_RE.exec(String(b?.anchor ?? ''));
      if (m && Number(m[1]) >= 1) nos.add(Number(m[1]));
    }
    for (const no of [...nos].sort((a, b) => a - b)) {
      rows.push({ unitId: `${prefix}-${String(rows.length + 1).padStart(3, '0')}`, type: 'slide', sourceId: sid, slideNo: no, anchor: `slide.${no}`, label: null });
    }
  }
  return rows;
}

/**
 * Discover slide units: units/units.jsonl (type=slide) → ledger/coverage.json
 * (type/kind=slide) → extraction/<S>/slides.jsonl → extraction blocks anchors.
 */
async function collectSlideUnits(ctx) {
  const prefix = slidePrefixOf(ctx.workflow ?? null);
  const inv = await readJsonlSafe(path.join(ctx.runDir, 'units', 'units.jsonl'));
  const fromInventory = inv.rows.filter((u) => u && u.type === 'slide' && unitIdOf(u));
  if (fromInventory.length > 0) return finalizeSlideUnits(fromInventory, prefix, 'units');
  const cov = await readJsonSafe(path.join(ctx.runDir, 'ledger', 'coverage.json'));
  const covUnits = Array.isArray(cov?.units) ? cov.units : [];
  const fromCoverage = covUnits.filter((u) => u && (u.type === 'slide' || u.kind === 'slide') && unitIdOf(u));
  if (fromCoverage.length > 0) return finalizeSlideUnits(fromCoverage, prefix, 'coverage');
  const extractionRows = await readExtractionSlideRows(ctx, prefix);
  return finalizeSlideUnits(extractionRows, prefix, 'extraction');
}

/**
 * outline-valid (§6.4.1, faithful-reconstruct §8.3): sections cover every
 * slide unit exactly once, or the unit is listed in `unplaced` with an
 * excluded/failed coverage status + open/accepted gap. 0 slide units NEVER
 * passes (`OUTLINE_NO_SLIDE_UNITS`).
 */
export async function outlineValid(ctx, params = {}) {
  const rel = paramFile(ctx, params) ?? '15_outline/outline.json';
  const abs = runRel(ctx, rel);
  const slideUnits = await collectSlideUnits(ctx);
  const slidesTotal = slideUnits.length;
  const slideUnitIds = slideUnits.map((u) => u.unitId);
  const unitById = new Map(slideUnits.map((u) => [u.unitId, u]));
  const failures = [];
  const add = (code, message, extra = {}) => failures.push(failure(code, message, extra));
  const emptyScope = { examined: 0, slidesTotal, slideUnits: slideUnitIds, sections: 0, placedSlides: 0, unplaced: 0, file: rel };
  if (!abs) return fail(emptyScope, [failure('OUTLINE_INVALID', `outline 路径非法（必须是 run 内安全相对路径）：${rel}`)]);
  if (slidesTotal === 0) {
    add('OUTLINE_NO_SLIDE_UNITS', '未发现任何 slide 单元（units/units.jsonl、ledger/coverage.json、extraction/**/slides.jsonl 与 blocks 均为空）；outline-valid 不允许 0 页通过');
  }
  // Allowed slide numbers = the existing slide units' numbers.
  const allowedNos = new Map();
  for (const u of slideUnits) {
    if (allowedNos.has(u.slideNo)) {
      add('OUTLINE_INVALID', `slide 单元页码映射冲突：${allowedNos.get(u.slideNo).unitId} 与 ${u.unitId} 都对应页码 ${u.slideNo}`);
    } else {
      allowedNos.set(u.slideNo, u);
    }
  }
  const doc = await readJsonSafe(abs);
  if (!isPlainObject(doc) || !Array.isArray(doc.sections)) {
    add('OUTLINE_INVALID', `${rel} 缺失或缺少 sections 数组`);
    return fail({ ...emptyScope, examined: slidesTotal }, failures, { sample: failures.slice(0, 10) });
  }
  const coverage = await readCoverageAndGaps(ctx);
  const seen = new Map(); // slideNo -> section label
  const sectionIds = new Set();
  let sectionCount = 0;
  for (let i = 0; i < doc.sections.length; i += 1) {
    const section = doc.sections[i];
    sectionCount += 1;
    if (!isPlainObject(section)) {
      add('OUTLINE_INVALID', `sections[${i}] 必须是对象`);
      continue;
    }
    const sid = section.sectionId;
    let label = `sections[${i}]`;
    if (typeof sid !== 'string' || !/^S\d+$/.test(sid)) {
      add('OUTLINE_INVALID', `sections[${i}].sectionId 必须是 S# 形式（实际 ${JSON.stringify(sid)}）`);
    } else {
      label = sid;
      if (sectionIds.has(sid)) add('OUTLINE_INVALID', `sectionId ${sid} 重复`);
      sectionIds.add(sid);
    }
    if (!isNonEmptyString(section.title)) add('OUTLINE_INVALID', `${label} 的 title 为空`);
    if (section.sourceRefs !== undefined && !Array.isArray(section.sourceRefs)) add('OUTLINE_INVALID', `${label} 的 sourceRefs 必须是数组`);
    const nos = section.slideNos;
    if (!Array.isArray(nos) || nos.length === 0) {
      add('OUTLINE_INVALID', `${label} 的 slideNos 必须是非空整数数组`);
      continue;
    }
    for (const rawNo of nos) {
      if (!Number.isInteger(rawNo) || rawNo < 1) {
        add('OUTLINE_INVALID', `${label} 的 slideNos 含非法页码：${String(rawNo)}（必须为 >=1 的整数）`);
        continue;
      }
      if (!allowedNos.has(rawNo)) {
        add('OUTLINE_INVALID', `${label} 的 slideNo ${rawNo} 不对应任何现有 slide 单元（现有页码：${[...allowedNos.keys()].sort((a, b) => a - b).join(', ') || '无'}）`);
        continue;
      }
      if (seen.has(rawNo)) {
        const prev = seen.get(rawNo);
        if (prev === label) add('OUTLINE_INVALID', `${label} 的 slideNo ${rawNo} 重复出现`);
        else add('OUTLINE_INVALID', `幻灯片 ${rawNo} 被多个章节覆盖（${prev} 与 ${label}）`);
        continue;
      }
      seen.set(rawNo, label);
    }
  }
  if (doc.sections.length === 0) add('OUTLINE_INVALID', 'outline.sections 为空');

  // unplaced: shape + existing unit + excluded/failed coverage + open/accepted gap.
  let unplacedList = [];
  if (doc.unplaced !== undefined && !Array.isArray(doc.unplaced)) add('OUTLINE_INVALID', 'outline.unplaced 必须是数组');
  else if (Array.isArray(doc.unplaced)) unplacedList = doc.unplaced;
  const listedUnplaced = new Set();
  for (let i = 0; i < unplacedList.length; i += 1) {
    const u = unplacedList[i];
    if (!isPlainObject(u) || !isNonEmptyString(u.unitId) || !isNonEmptyString(u.reason)) {
      add('OUTLINE_INVALID', `unplaced[${i}] 需要 {unitId, reason}（均为非空字符串）`);
      continue;
    }
    if (!unitById.has(u.unitId)) {
      add('OUTLINE_INVALID', `unplaced 引用了不存在的 slide 单元：${u.unitId}（现有：${slideUnitIds.join(', ') || '无'}）`);
      continue;
    }
    if (listedUnplaced.has(u.unitId)) {
      add('OUTLINE_INVALID', `unplaced 中 slide 单元 ${u.unitId} 出现多次`);
      continue;
    }
    listedUnplaced.add(u.unitId);
    const unit = unitById.get(u.unitId);
    if (seen.has(unit.slideNo)) {
      add('OUTLINE_INVALID', `幻灯片 ${unit.slideNo}（${u.unitId}）既被章节 ${seen.get(unit.slideNo)} 覆盖又列入 unplaced`);
    }
    const reason = unplacedEligibilityReason(u.unitId, coverage);
    if (reason) add('OUTLINE_INVALID', `unplaced ${reason}`, { ref: u.unitId });
  }
  // Every slide unit must be placed in exactly one section or listed in unplaced.
  for (const u of slideUnits) {
    if (seen.has(u.slideNo)) continue;
    if (listedUnplaced.has(u.unitId)) continue;
    add('OUTLINE_INVALID', `幻灯片 ${u.slideNo}（${u.unitId}）既未被任何章节覆盖也未列入 unplaced（unplaced 仅允许 excluded/failed + gap）`);
  }
  const scope = {
    examined: slidesTotal + sectionCount,
    slidesTotal,
    slideUnits: slideUnitIds,
    sections: sectionCount,
    placedSlides: seen.size,
    unplaced: listedUnplaced.size,
    file: rel,
  };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { outlineSha256: await hashFile(abs), slidesTotal });
}

/* -------------------------------------------------------------------------- */
/* image-placement                                                            */
/* -------------------------------------------------------------------------- */

const IMAGE_MODES = Object.freeze(['original', 'redraw']);

/**
 * Effective image strategy (spec §8.3, Q-08): requirement.parameters.imageMode
 * → preset.defaults.imageMode → workflow.imageMode → preset.parameters.
 * imageMode.default (the built-in ppt2book preset declares its default there,
 * unlike the spec's `preset.defaults.imageMode` shape) → 'original'.
 */
export function effectiveImageMode(ctx = {}) {
  const req = ctx.requirement ?? {};
  return req.parameters?.imageMode
    ?? ctx.preset?.defaults?.imageMode
    ?? ctx.workflow?.imageMode
    ?? ctx.preset?.parameters?.imageMode?.default
    ?? 'original';
}

function safeRunRel(rel) {
  const v = String(rel ?? '').replace(/\\/g, '/');
  if (!v || v.startsWith('/') || /^[A-Za-z]:/.test(v)) return null;
  const parts = v.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  return parts.join('/');
}

/**
 * Resolve an image-map path: relative to runDir, or bare/relative basename under
 * `50_final/build/assets/`. Rejects absolute paths and `..` escapes.
 */
async function resolveRunFile(runDir, rel) {
  const clean = safeRunRel(rel);
  if (!clean) return null;
  const candidates = [path.join(runDir, ...clean.split('/'))];
  const base = path.basename(clean);
  if (base) {
    const inAssets = path.join(runDir, '50_final', 'build', 'assets', base);
    if (!candidates.includes(inAssets)) candidates.push(inAssets);
  }
  for (const abs of candidates) {
    try {
      const st = await stat(abs);
      if (st.isFile()) return abs;
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

/** Image units: units/units.jsonl (type=image, state unknown) overlaid by ledger/coverage.json (type/kind=image). */
async function readImageUnits(ctx) {
  const cov = await readJsonSafe(path.join(ctx.runDir, 'ledger', 'coverage.json'));
  const covUnits = Array.isArray(cov?.units) ? cov.units : [];
  const inv = await readJsonlSafe(path.join(ctx.runDir, 'units', 'units.jsonl'));
  const isImage = (u) => u && (u.type === 'image' || u.kind === 'image');
  const out = new Map();
  for (const u of inv.rows) {
    if (!isImage(u)) continue;
    const id = unitIdOf(u);
    if (!id || out.has(id)) continue;
    out.set(id, { unitId: id, state: null, gapId: null, source: 'units' });
  }
  for (const u of covUnits) {
    if (!isImage(u)) continue;
    const id = unitIdOf(u);
    if (!id) continue;
    out.set(id, { unitId: id, state: u.state ?? null, gapId: u.gapId ?? null, source: 'coverage' });
  }
  return [...out.values()];
}

/**
 * image-placement (§6.4.1, §8.3, §9.7.2; TEST-FMT-05): every image unit has
 * exactly one placement record in `30_draft/image-map.json` (or params.file):
 *   {unitId, slideNo, imageIndex, placement:{section, order}, mode, asset, original, redraw?, annotation?}
 * - original mode: asset file exists, asset hash == original.sha256; original
 *   file exists and matches original.sha256.
 * - redraw mode: asset hash == redraw.sha256; redraw.path exists + matches;
 *   redraw.tool non-empty; redraw.comparisonPath (original comparison) exists.
 * - imageMode=original forbids mode=redraw / any redraw object.
 * - unplaced image units (no record, or listed in map `unplaced`) must be
 *   excluded/failed in ledger/coverage.json + have a related open/accepted gap.
 * - 0 image units and no map → IMAGE_UNITS_MISSING; 0 units + empty map →
 *   explicit allowEmpty pass (not vacuous).
 */
export async function imagePlacement(ctx, params = {}) {
  const runDir = ctx.runDir;
  const rel = paramFile(ctx, params) ?? '30_draft/image-map.json';
  const imageMode = effectiveImageMode(ctx);
  const failures = [];
  const add = (code, message, ref) => failures.push(failure(code, message, ref ? { ref } : {}));
  const imageUnits = await readImageUnits(ctx);
  const imageIds = imageUnits.map((u) => u.unitId);
  const unitById = new Map(imageUnits.map((u) => [u.unitId, u]));
  const coverage = await readCoverageAndGaps(ctx);
  const scopeOf = () => ({ examined: imageIds.length, images: imageIds, placed: 0, redrawn: 0, unplaced: imageIds.length });
  const abs = runRel(ctx, rel);
  if (!abs) return fail(scopeOf(), [failure('IMAGE_MAP_INVALID', `image-map 路径非法（必须是 run 内安全相对路径）：${rel}`)]);
  let raw = null;
  try {
    raw = await readFile(abs, 'utf8');
  } catch {
    raw = null;
  }
  if (raw === null) {
    if (imageIds.length === 0) {
      return fail(
        { examined: 0, images: [], placed: 0, redrawn: 0, unplaced: 0, emptyReason: `无 image 单元且 ${rel} 不存在` },
        [failure('IMAGE_UNITS_MISSING', `未发现任何 image 单元，且 ${rel} 不存在（0 图且无 image-map，不能空泛通过）`)],
        { code: 'IMAGE_UNITS_MISSING' },
      );
    }
    return fail(scopeOf(), [failure('IMAGE_MAP_MISSING', `${rel} 缺失（存在 ${imageIds.length} 个 image 单元：${imageIds.join(', ')}；每个 image 单元必须恰好一条放置记录，或 excluded/failed + gap）`)]);
  }
  const mapSha = await hashFile(abs).catch(() => null);
  const evidence = { imageMapSha256: mapSha };
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    return fail(scopeOf(), [failure('IMAGE_MAP_INVALID', `${rel} 不是合法 JSON：${err.message}`)], { evidence });
  }
  if (!IMAGE_MODES.includes(imageMode)) add('IMAGE_MAP_INVALID', `imageMode 配置非法：${JSON.stringify(imageMode)}（允许 original|redraw；fail-closed）`);
  // Map document shape: top-level array, or {placements|rows|images: [...]} + optional unplaced.
  let records = [];
  let mapUnplaced = [];
  if (Array.isArray(doc)) {
    records = doc;
  } else if (isPlainObject(doc)) {
    let found = false;
    for (const key of ['placements', 'rows', 'images']) {
      if (doc[key] === undefined) continue;
      if (!Array.isArray(doc[key])) {
        add('IMAGE_MAP_INVALID', `${rel} 的 ${key} 必须是数组`);
        continue;
      }
      if (!found) {
        records = doc[key];
        found = true;
      }
    }
    if (doc.unplaced !== undefined) {
      if (Array.isArray(doc.unplaced)) mapUnplaced = doc.unplaced;
      else add('IMAGE_MAP_INVALID', `${rel} 的 unplaced 必须是数组`);
    }
  } else {
    return fail(scopeOf(), [failure('IMAGE_MAP_INVALID', `${rel} 必须是对象或数组`)], { evidence });
  }

  const recordsByUnit = new Map();
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const at = `records[${i}]`;
    if (!isPlainObject(rec)) {
      add('IMAGE_MAP_INVALID', `${at} 必须是对象`);
      continue;
    }
    const unitId = isNonEmptyString(rec.unitId) ? rec.unitId : null;
    if (!unitId) {
      add('IMAGE_MAP_INVALID', `${at} 缺少非空 unitId`);
      continue;
    }
    if (!unitById.has(unitId)) {
      add('IMAGE_MAP_INVALID', `${at} 引用了不存在的 image 单元：${unitId}（现有：${imageIds.join(', ') || '无'}）`, unitId);
    } else {
      const list = recordsByUnit.get(unitId) ?? [];
      list.push(rec);
      recordsByUnit.set(unitId, list);
    }
    const shapeFail = (msg) => add('IMAGE_MAP_INVALID', `image 单元 ${unitId}：${msg}`, unitId);
    if (!Number.isInteger(rec.slideNo) || rec.slideNo < 1) shapeFail(`slideNo 必须是 >=1 的整数（实际 ${JSON.stringify(rec.slideNo)}）`);
    if (!Number.isInteger(rec.imageIndex) || rec.imageIndex < 0) shapeFail(`imageIndex 必须是 >=0 的整数（实际 ${JSON.stringify(rec.imageIndex)}）`);
    if (!isPlainObject(rec.placement) || !isNonEmptyString(rec.placement.section) || !Number.isInteger(rec.placement.order) || rec.placement.order < 0) {
      shapeFail(`placement 必须为 {section: 非空字符串, order: >=0 的整数}（实际 ${JSON.stringify(rec.placement)}）`);
    }
    if (rec.annotation !== undefined && typeof rec.annotation !== 'string' && !isPlainObject(rec.annotation)) shapeFail('annotation 只能是字符串或对象');
    const mode = rec.mode;
    if (mode !== 'original' && mode !== 'redraw') shapeFail(`mode 必须是 'original'|'redraw'（实际 ${JSON.stringify(mode)}）`);
    const redrawPresent = rec.redraw !== undefined && rec.redraw !== null;
    if (redrawPresent && !isPlainObject(rec.redraw)) shapeFail('redraw 必须是对象');
    if (mode === 'original' && redrawPresent) shapeFail('mode=original 时不得携带 redraw 对象');
    if (imageMode === 'original' && (mode === 'redraw' || redrawPresent)) {
      add('IMAGE_REDRAW_FORBIDDEN', `imageMode=original 时不得出现转绘（image 单元 ${unitId} 的 mode=${JSON.stringify(mode)}${redrawPresent ? ' 且含 redraw 对象' : ''}）`, unitId);
    }
    const original = rec.original;
    const asset = rec.asset;
    const redraw = isPlainObject(rec.redraw) ? rec.redraw : null;

    // original: file exists + hash binding (original is the preserved source image).
    if (!isPlainObject(original) || !isNonEmptyString(original.path) || !isSha256(original.sha256)) {
      shapeFail('original 必须为 {path: 非空字符串, sha256: 64 位小写十六进制}');
    } else {
      const originalAbs = await resolveRunFile(runDir, original.path);
      if (!originalAbs) {
        add('IMAGE_ASSET_MISMATCH', `image 单元 ${unitId} 的 original 文件不存在：${original.path}（相对 runDir 或 50_final/build/assets/）`, unitId);
      } else {
        const originalActual = await hashFile(originalAbs).catch(() => null);
        if (originalActual !== original.sha256) {
          add('IMAGE_ASSET_MISMATCH', `image 单元 ${unitId} 的 original 文件哈希与 original.sha256 不符（期望 ${original.sha256}，实际 ${String(originalActual)}）`, unitId);
        }
      }
    }

    // asset: file exists + self hash + hash equals original.sha256 (original) or redraw.sha256 (redraw).
    if (!isPlainObject(asset) || !isNonEmptyString(asset.path) || !isSha256(asset.sha256)) {
      shapeFail('asset 必须为 {path: 非空字符串, sha256: 64 位小写十六进制}');
    } else {
      const assetAbs = await resolveRunFile(runDir, asset.path);
      if (!assetAbs) {
        add('IMAGE_ASSET_MISMATCH', `image 单元 ${unitId} 的 asset 文件不存在：${asset.path}（相对 runDir 或 50_final/build/assets/）`, unitId);
      } else {
        const assetActual = await hashFile(assetAbs).catch(() => null);
        if (assetActual !== asset.sha256) {
          add('IMAGE_ASSET_MISMATCH', `image 单元 ${unitId} 的 asset.sha256 与实际文件哈希不符（期望 ${asset.sha256}，实际 ${String(assetActual)}）`, unitId);
        } else {
          let expectedSha = null;
          let expectedLabel = null;
          if (mode === 'original' && isPlainObject(original) && isSha256(original.sha256)) {
            expectedSha = original.sha256;
            expectedLabel = 'original.sha256';
          } else if (mode === 'redraw' && redraw && isSha256(redraw.sha256)) {
            expectedSha = redraw.sha256;
            expectedLabel = 'redraw.sha256';
          }
          if (expectedSha && assetActual !== expectedSha) {
            add('IMAGE_ASSET_MISMATCH', `image 单元 ${unitId}：mode=${mode} 时 asset 哈希必须等于 ${expectedLabel}（期望 ${expectedSha}，实际 ${assetActual}）`, unitId);
          }
        }
      }
    }

    // redraw contract: object with path/sha256 + non-empty tool + existing comparisonPath.
    if (mode === 'redraw') {
      if (!redraw) {
        add('IMAGE_REDRAW_INCOMPLETE', `image 单元 ${unitId}：mode=redraw 必须提供 redraw:{path, sha256, tool, comparisonPath}`, unitId);
      } else {
        if (!isNonEmptyString(redraw.tool)) add('IMAGE_REDRAW_INCOMPLETE', `image 单元 ${unitId}：redraw.tool 必须是非空字符串（转绘工具）`, unitId);
        if (!isNonEmptyString(redraw.comparisonPath)) {
          add('IMAGE_REDRAW_INCOMPLETE', `image 单元 ${unitId}：redraw.comparisonPath 必须是非空字符串（原图对照文件）`, unitId);
        } else {
          const compAbs = await resolveRunFile(runDir, redraw.comparisonPath);
          if (!compAbs) add('IMAGE_REDRAW_INCOMPLETE', `image 单元 ${unitId}：redraw.comparisonPath 文件不存在：${redraw.comparisonPath}（原图对照必须存在）`, unitId);
        }
        if (!isNonEmptyString(redraw.path) || !isSha256(redraw.sha256)) {
          add('IMAGE_REDRAW_INCOMPLETE', `image 单元 ${unitId}：redraw 必须包含 {path, sha256(64 hex)}`, unitId);
        } else {
          const redrawAbs = await resolveRunFile(runDir, redraw.path);
          if (!redrawAbs) {
            add('IMAGE_REDRAW_INCOMPLETE', `image 单元 ${unitId}：redraw.path 文件不存在：${redraw.path}`, unitId);
          } else {
            const redrawActual = await hashFile(redrawAbs).catch(() => null);
            if (redrawActual !== redraw.sha256) {
              add('IMAGE_ASSET_MISMATCH', `image 单元 ${unitId} 的 redraw 文件哈希与 redraw.sha256 不符（期望 ${redraw.sha256}，实际 ${String(redrawActual)}）`, unitId);
            }
          }
        }
      }
    }
  }

  // Duplicate placement records (each image unit exactly one).
  for (const [unitId, list] of recordsByUnit) {
    if (list.length > 1) add('IMAGE_DUPLICATE', `image 单元 ${unitId} 出现 ${list.length} 条放置记录（每个 image 单元恰一条）`, unitId);
  }

  // Optional map-level `unplaced` declarations: must be excluded/failed + gap as well.
  const listedUnplaced = new Map();
  for (let i = 0; i < mapUnplaced.length; i += 1) {
    const u = mapUnplaced[i];
    if (!isPlainObject(u) || !isNonEmptyString(u.unitId) || !isNonEmptyString(u.reason)) {
      add('IMAGE_MAP_INVALID', `unplaced[${i}] 需要 {unitId, reason}（均为非空字符串）`);
      continue;
    }
    if (!unitById.has(u.unitId)) {
      add('IMAGE_MAP_INVALID', `unplaced 引用了不存在的 image 单元：${u.unitId}`, u.unitId);
      continue;
    }
    if (listedUnplaced.has(u.unitId)) {
      add('IMAGE_MAP_INVALID', `unplaced 中 image 单元 ${u.unitId} 出现多次`, u.unitId);
      continue;
    }
    listedUnplaced.set(u.unitId, u.reason);
    if (recordsByUnit.has(u.unitId)) {
      add('IMAGE_MAP_INVALID', `image 单元 ${u.unitId} 同时有放置记录又列入 unplaced`, u.unitId);
      continue;
    }
    const reason = unplacedEligibilityReason(u.unitId, coverage);
    if (reason) add('IMAGE_UNPLACED', reason, u.unitId);
  }

  // Image units without a record: allowed only when excluded/failed + gap.
  const missingIds = imageIds.filter((id) => !recordsByUnit.has(id));
  for (const unitId of missingIds) {
    if (listedUnplaced.has(unitId)) continue; // already validated above
    const reason = unplacedEligibilityReason(unitId, coverage);
    if (reason) add('IMAGE_UNPLACED', reason, unitId);
  }
  const redrawn = [...recordsByUnit.values()].filter((list) => list.some((r) => r.mode === 'redraw')).length;
  const scope = { examined: imageIds.length, images: imageIds, placed: recordsByUnit.size, redrawn, unplaced: missingIds.length };
  // 0 image units + empty map: explicitly allowed (not a vacuous pass) with a reason.
  if (imageIds.length === 0 && records.length === 0 && mapUnplaced.length === 0 && failures.length === 0) {
    return ok(
      { examined: 0, images: [], placed: 0, redrawn: 0, unplaced: 0, emptyReason: `无图片单元且 ${rel} 为空（0 图 0 记录）` },
      evidence,
      { allowEmpty: true },
    );
  }
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10), evidence });
  return ok(scope, evidence);
}

/**
 * Backward-compatible export name used by `gates/builtin/index.js`. The check
 * is now a real implementation (no longer CHECK_NOT_IMPLEMENTED); this wrapper
 * only keeps the registry import name stable.
 */
export async function imagePlacementNotImplemented(ctx, params = {}) {
  return imagePlacement(ctx, params);
}
