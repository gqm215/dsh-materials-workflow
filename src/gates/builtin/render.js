/**
 * Render/final-map checks (spec §6.4.1, §9.7.2):
 * render-record-valid, final-map-valid, key-claim-locations,
 * outline-valid (basic), image-placement (explicit not-implemented).
 */

import path from 'node:path';
import { hashFile } from '../../fsx.js';
import { normalizeHeading, normalizeText } from '../../run/util.js';
import {
  adapterWriter,
  candidateInfo,
  candidateRel,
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
  renderRecordInfo,
  sidecarInfo,
  traceabilityFinalInfo,
} from './helpers.js';

function isIso(v) {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v);
}

/**
 * render-record-valid: `50_final/render.json` is engine-generated; hashes must
 * match actual candidate/sidecar/final-map/draft; adapter must match format;
 * template hash must match the startup snapshot; UI/LaTeX tools need exitCode 0.
 */
export async function renderRecordValid(ctx, params = {}) {
  const record = (await renderRecordInfo(ctx)).doc;
  const adapter = effectiveAdapter(ctx);
  const cand = await candidateInfo(ctx);
  const sidecar = await sidecarInfo(ctx);
  const map = await finalMapInfo(ctx);
  const emptyScope = { examined: 0, adapter, candidateSha256: null, sidecarSha256: null, finalMapSha256: null, writer: null };
  if (!record || typeof record !== 'object') {
    return fail(emptyScope, [failure('RENDER_RECORD_INVALID', '50_final/render.json 缺失或无法解析（必须由引擎生成）')]);
  }
  const failures = [];
  if (record.schemaVersion !== 2 || record.kind !== 'materials-workflow/render-record') {
    failures.push(failure('RENDER_RECORD_INVALID', 'render.json 的 schemaVersion/kind 非法'));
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
  // draft
  let draftSha = null;
  try {
    draftSha = await hashFile(path.join(ctx.runDir, '30_draft', 'draft.md'));
  } catch {
    draftSha = null;
  }
  if (!draftSha) failures.push(failure('RENDER_RECORD_INVALID', '缺少 30_draft/draft.md，无法核对 render.json source.draftSha256'));
  else if (record.source?.draftSha256 !== draftSha) failures.push(failure('RENDER_RECORD_INVALID', 'render.json source.draftSha256 与 30_draft/draft.md 哈希不符'));
  // template hash == startup snapshot
  if (!record.template || typeof record.template !== 'object') {
    failures.push(failure('RENDER_RECORD_INVALID', 'render.json 缺少 template'));
  } else {
    const snap = ctx.state?.hashes?.templatesSnapshot ?? null;
    if (!/^[0-9a-f]{64}$/.test(String(record.template.sha256 ?? ''))) failures.push(failure('RENDER_RECORD_INVALID', 'render.json template.sha256 非法'));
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
    draftSha256: draftSha,
    templateSha256: record.template?.sha256 ?? null,
    tool: record.tool ?? null,
  };
  if (failures.length > 0) return fail(scope, failures, { evidence: { renderJsonSha256: (await renderRecordInfo(ctx)).sha256 } });
  return ok(scope, { renderJsonSha256: (await renderRecordInfo(ctx)).sha256 });
}

function traceRowsById(doc) {
  const map = new Map();
  for (const row of Array.isArray(doc?.rows) ? doc.rows : []) {
    if (row && typeof row.id === 'string') map.set(row.id, row);
  }
  return map;
}

function traceFinalLocations(doc) {
  const out = new Set();
  for (const row of Array.isArray(doc?.rows) ? doc.rows : []) {
    const loc = row?.final?.location;
    if (typeof loc === 'string' && normalizeHeading(loc).length > 0) out.add(normalizeHeading(loc));
  }
  return out;
}

function excerptLocatable(excerpt, headings, sidecarNorm) {
  const norm = normalizeText(excerpt);
  if (norm.length < 16) return { ok: false, reason: 'excerpt 归一化后长度必须 >=16 字符' };
  if (!sidecarNorm.includes(norm)) return { ok: false, reason: 'excerpt 不是候选侧车归一化文本的子串' };
  return { ok: true, norm };
}

function sectionLocatable(section, headings, traceLocations) {
  const norm = normalizeHeading(section);
  if (!norm) return { ok: false, reason: 'section 为空' };
  if (headings.has(norm) || traceLocations.has(norm)) return { ok: true, norm };
  return { ok: false, reason: `section "${section}" 不是侧车可见标题，也不在最终追踪 final.location 中` };
}

async function finalMapContext(ctx) {
  const req = ctx.requirement;
  const cand = await candidateInfo(ctx);
  const sidecar = await sidecarInfo(ctx);
  const map = await finalMapInfo(ctx);
  const trace = await traceabilityFinalInfo(ctx);
  const adapter = effectiveAdapter(ctx);
  const keyClaims = await keyClaimIds(ctx);
  const claims = await claimsInfo(ctx);
  const headings = headingsFromText(sidecar.text);
  const sidecarNorm = normalizeText(sidecar.text);
  const traceLocations = traceFinalLocations(trace.doc);
  const traceRows = traceRowsById(trace.doc);
  return { req, cand, sidecar, map, trace, adapter, keyClaims, claims, headings, sidecarNorm, traceLocations, traceRows, expectedWriter: adapterWriter(adapter), acceptanceIds: (req.acceptance ?? []).map((a) => a.id) };
}

/** final-map-valid (§9.7.2): writer/adapter/candidate/hash/excerpt/section/Coverage/citations. */
export async function finalMapValid(ctx, params = {}) {
  const c = await finalMapContext(ctx);
  const emptyScope = { examined: 0, adapter: c.adapter, writer: null, claims: 0, keyClaims: c.keyClaims.length, acceptance: 0, citations: 0 };
  if (!c.map.exists || typeof c.map.doc !== 'object') {
    return fail({ ...emptyScope, examined: 1, adapter: c.adapter }, [failure('FINAL_MAP_INVALID', '50_final/final-map.json 缺失或无法解析')]);
  }
  const doc = c.map.doc;
  const failures = [];
  let checks = 0;
  // adapter / writer
  checks += 1;
  if (doc.adapter !== undefined && doc.adapter !== c.adapter) failures.push(failure('FINAL_MAP_INVALID', `final-map.adapter=${String(doc.adapter)} 与期望 ${c.adapter} 不符`));
  if (doc.writer !== c.expectedWriter) failures.push(failure('FINAL_MAP_INVALID', `final-map.writer 应为 ${c.expectedWriter}（md/html 引擎写、latex/office agent 写；实际 ${String(doc.writer)}）`));
  // candidate binding
  checks += 1;
  if (!doc.candidate || typeof doc.candidate !== 'object') {
    failures.push(failure('FINAL_MAP_INVALID', 'final-map 缺少 candidate:{file,sha256}'));
  } else {
    if (doc.candidate.file !== c.req.deliverable.file) failures.push(failure('FINAL_MAP_INVALID', `final-map.candidate.file 应为 ${c.req.deliverable.file}（实际 ${String(doc.candidate.file)}）`));
    if (doc.candidate.sha256 !== c.cand.sha256) failures.push(failure('FINAL_MAP_INVALID', 'final-map.candidate.sha256 与候选实际哈希不符'));
  }
  if (!c.cand.exists) failures.push(failure('FINAL_MAP_INVALID', '候选不存在，无法绑定 final-map'));
  if (!c.trace.exists) failures.push(failure('FINAL_MAP_INVALID', '50_final/traceability.json 缺失，无法核对 section 与最终追踪一致'));
  // claims coverage
  const mapClaims = Array.isArray(doc.claims) ? doc.claims : null;
  if (mapClaims === null) failures.push(failure('FINAL_MAP_INVALID', 'final-map 缺少 claims 数组'));
  const claimById = new Map();
  for (const entry of mapClaims ?? []) {
    if (!entry || typeof entry !== 'object') { failures.push(failure('FINAL_MAP_INVALID', 'final-map.claims 条目必须是对象')); continue; }
    const id = entry.claimId;
    if (typeof id !== 'string' || id.length === 0) { failures.push(failure('FINAL_MAP_INVALID', 'final-map.claims 条目缺少 claimId')); continue; }
    if (claimById.has(id)) failures.push(failure('FINAL_MAP_INVALID', `final-map.claims 中 ${id} 出现多次（每个关键结论恰一条）`));
    claimById.set(id, entry);
  }
  const keySet = new Set(c.keyClaims);
  for (const id of c.keyClaims) {
    if (!claimById.has(id)) failures.push(failure('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${id} 在 final-map.claims 中缺失`, { ref: id }));
  }
  for (const entry of claimById.values()) {
    if (!keySet.has(entry.claimId)) failures.push(failure('FINAL_MAP_INVALID', `final-map.claims 含非关键结论或未知 claim：${entry.claimId}`));
    const ex = excerptLocatable(entry.excerpt, c.headings, c.sidecarNorm);
    if (!ex.ok) failures.push(failure('FINAL_MAP_INVALID', `claim ${entry.claimId}: ${ex.reason}`));
    const sec = sectionLocatable(entry.section, c.headings, c.traceLocations);
    if (!sec.ok) failures.push(failure('FINAL_MAP_INVALID', `claim ${entry.claimId}: ${sec.reason}`));
    // section must agree with the final traceability row(s) that cite this claim
    for (const row of c.traceRows.values()) {
      const refsClaim = Array.isArray(row.evidence) && row.evidence.some((e) => e && e.type === 'claim' && e.ref === entry.claimId);
      if (refsClaim && typeof row.final?.location === 'string') {
        if (normalizeHeading(row.final.location) !== normalizeHeading(entry.section)) {
          failures.push(failure('FINAL_MAP_INVALID', `claim ${entry.claimId} 的 section "${entry.section}" 与追踪行 ${row.id} 的 final.location "${row.final.location}" 不一致`));
        }
      }
    }
  }
  // acceptance coverage
  const mapAcceptance = Array.isArray(doc.acceptance) ? doc.acceptance : null;
  if (mapAcceptance === null) failures.push(failure('FINAL_MAP_INVALID', 'final-map 缺少 acceptance 数组'));
  const accById = new Map();
  for (const entry of mapAcceptance ?? []) {
    if (!entry || typeof entry !== 'object') { failures.push(failure('FINAL_MAP_INVALID', 'final-map.acceptance 条目必须是对象')); continue; }
    const id = entry.id;
    if (typeof id !== 'string') { failures.push(failure('FINAL_MAP_INVALID', 'final-map.acceptance 条目缺少 id')); continue; }
    if (accById.has(id)) failures.push(failure('FINAL_MAP_INVALID', `final-map.acceptance 中 ${id} 出现多次`));
    accById.set(id, entry);
  }
  const acceptanceSet = new Set(c.acceptanceIds);
  for (const id of c.acceptanceIds) {
    if (!accById.has(id)) failures.push(failure('FINAL_MAP_INVALID', `final-map.acceptance 缺少验收项 ${id}`, { ref: id }));
  }
  for (const entry of accById.values()) {
    if (!acceptanceSet.has(entry.id)) failures.push(failure('FINAL_MAP_INVALID', `final-map.acceptance 含未知验收项：${entry.id}`));
    const ex = excerptLocatable(entry.excerpt, c.headings, c.sidecarNorm);
    if (!ex.ok) failures.push(failure('FINAL_MAP_INVALID', `acceptance ${entry.id}: ${ex.reason}`));
    const sec = sectionLocatable(entry.section, c.headings, c.traceLocations);
    if (!sec.ok) failures.push(failure('FINAL_MAP_INVALID', `acceptance ${entry.id}: ${sec.reason}`));
    const row = c.traceRows.get(entry.id);
    if (!row) failures.push(failure('FINAL_MAP_INVALID', `final-map.acceptance ${entry.id} 在最终追踪矩阵中没有对应行`));
    else if (normalizeHeading(row.final?.location ?? '') !== normalizeHeading(entry.section ?? '')) {
      failures.push(failure('FINAL_MAP_INVALID', `acceptance ${entry.id} 的 section "${entry.section}" 与追踪行 final.location "${row.final?.location}" 不一致`));
    }
  }
  // citations consistency with citationPolicy / final text
  const policy = c.req.deliverable.citationPolicy ?? 'references';
  const citations = Array.isArray(doc.citations) ? doc.citations : [];
  const mapNs = new Set(citations.map((x) => Number(x?.n)).filter((n) => Number.isInteger(n)));
  const textNs = new Set([...c.sidecar.text.matchAll(/\[(\d{1,3})\]/g)].map((m) => Number(m[1])));
  checks += 1;
  if (policy === 'none') {
    if (citations.length > 0) failures.push(failure('FINAL_MAP_INVALID', 'citationPolicy=none 但 final-map.citations 非空'));
    if (textNs.size > 0) failures.push(failure('FINAL_MAP_INVALID', 'citationPolicy=none 但侧车残留 [n] 引用'));
  } else {
    for (const n of textNs) if (!mapNs.has(n)) failures.push(failure('FINAL_MAP_INVALID', `侧车 [${n}] 未在 final-map.citations 中映射`));
    for (const n of mapNs) if (!textNs.has(n)) failures.push(failure('FINAL_MAP_INVALID', `final-map.citations [${n}] 未在侧车中出现`));
  }
  const scope = {
    examined: Math.max(1, checks + c.keyClaims.length + c.acceptanceIds.length),
    adapter: c.adapter,
    writer: doc.writer ?? null,
    claims: mapClaims?.length ?? 0,
    keyClaims: c.keyClaims.length,
    acceptance: mapAcceptance?.length ?? 0,
    citations: citations.length,
    candidateSha256: c.cand.sha256,
    finalMapSha256: c.map.sha256,
    traceabilityFinalSha256: c.trace.sha256,
    sidecarSha256: c.sidecar.sha256,
  };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { finalMapSha256: c.map.sha256, candidateSha256: c.cand.sha256, sidecarSha256: c.sidecar.sha256 });
}

/** key-claim-locations: every key claim exactly one final-map entry, excerpt locatable, section consistent. */
export async function keyClaimLocations(ctx, params = {}) {
  const c = await finalMapContext(ctx);
  const emptyScope = { examined: 0, keyClaims: c.keyClaims.length, mapped: 0, missing: c.keyClaims.length, file: c.map.rel };
  if (c.keyClaims.length === 0) {
    if (params.allowEmpty === true) {
      return ok({ ...emptyScope, emptyReason: params.emptyReason ?? 'allowEmpty:true（无关键结论）' }, undefined, { allowEmpty: true });
    }
    return fail(emptyScope, [failure('NO_KEY_CLAIMS', 'claims 中没有 key:true 的关键结论；key-claim-locations 需要 allowEmpty+理由或至少 1 条关键结论')]);
  }
  if (!c.map.exists || typeof c.map.doc !== 'object') {
    return fail({ ...emptyScope, examined: c.keyClaims.length }, [failure('FINAL_MAP_INVALID', '50_final/final-map.json 缺失或无法解析')]);
  }
  const doc = c.map.doc;
  const mapClaims = Array.isArray(doc.claims) ? doc.claims : [];
  const byId = new Map();
  for (const entry of mapClaims) {
    if (entry && typeof entry.claimId === 'string') {
      if (!byId.has(entry.claimId)) byId.set(entry.claimId, []);
      byId.get(entry.claimId).push(entry);
    }
  }
  const failures = [];
  let mapped = 0;
  for (const id of c.keyClaims) {
    const entries = byId.get(id) ?? [];
    if (entries.length === 0) {
      failures.push(failure('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${id} 在 final-map.claims 中缺失`, { ref: id }));
      continue;
    }
    if (entries.length > 1) failures.push(failure('KEY_CLAIM_LOCATION_DUPLICATE', `关键结论 ${id} 在 final-map.claims 中出现 ${entries.length} 次（应恰一条）`, { ref: id }));
    const entry = entries[0];
    const ex = excerptLocatable(entry.excerpt, c.headings, c.sidecarNorm);
    if (!ex.ok) { failures.push(failure('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${id}: ${ex.reason}`, { ref: id })); continue; }
    const sec = sectionLocatable(entry.section, c.headings, c.traceLocations);
    if (!sec.ok) { failures.push(failure('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${id}: ${sec.reason}`, { ref: id })); continue; }
    let traceOk = true;
    for (const row of c.traceRows.values()) {
      const refsClaim = Array.isArray(row.evidence) && row.evidence.some((e) => e && e.type === 'claim' && e.ref === id);
      if (refsClaim && typeof row.final?.location === 'string' && normalizeHeading(row.final.location) !== normalizeHeading(entry.section)) {
        traceOk = false;
        failures.push(failure('KEY_CLAIM_LOCATION_MISSING', `关键结论 ${id} 的 section "${entry.section}" 与追踪行 ${row.id} 的 final.location 不一致`, { ref: id }));
      }
    }
    if (traceOk) mapped += 1;
  }
  const scope = { examined: c.keyClaims.length, keyClaims: c.keyClaims.length, mapped, missing: c.keyClaims.length - mapped, file: c.map.rel };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { finalMapSha256: c.map.sha256, sidecarSha256: c.sidecar.sha256 });
}

/** outline-valid (basic): sections cover slide units exactly once or via unplaced. */
export async function outlineValid(ctx, params = {}) {
  const rel = paramFile(ctx, params) ?? '15_outline/outline.json';
  const abs = path.join(ctx.runDir, ...rel.split('/'));
  const doc = await readJsonSafe(abs);
  const emptyScope = { examined: 0, sections: 0, slidesCovered: 0, slidesTotal: 0, unplaced: 0 };
  if (!doc || !Array.isArray(doc.sections)) return fail(emptyScope, [failure('OUTLINE_INVALID', `15_outline/outline.json 缺失或缺少 sections（${rel}）`)]);
  // Slide units from units/units.jsonl (or ledger coverage), when present.
  let slideUnits = [];
  try {
    const { readFile } = await import('node:fs/promises');
    const raw = await readFile(path.join(ctx.runDir, 'units', 'units.jsonl'), 'utf8');
    slideUnits = raw.split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((u) => u && u.type === 'slide' && typeof u.unitId === 'string');
  } catch {
    slideUnits = [];
  }
  const slidesTotal = slideUnits.length;
  const failures = [];
  const seen = new Map();
  const unplaced = Array.isArray(doc.unplaced) ? doc.unplaced : [];
  const unplacedIds = new Set(unplaced.map((u) => u?.unitId).filter(Boolean));
  let coveredCount = 0;
  for (const section of doc.sections) {
    if (!section || typeof section.sectionId !== 'string' || !/^S\d+$/.test(section.sectionId)) { failures.push(failure('OUTLINE_INVALID', 'section.sectionId 必须是 S# 形式')); continue; }
    if (typeof section.title !== 'string' || section.title.trim().length === 0) failures.push(failure('OUTLINE_INVALID', `${section.sectionId} 的 title 为空`));
    const nos = Array.isArray(section.slideNos) ? section.slideNos : [];
    for (const no of nos) {
      if (!Number.isInteger(no) || no < 1) { failures.push(failure('OUTLINE_INVALID', `${section.sectionId} 的 slideNos 含非法页码：${String(no)}`)); continue; }
      if (seen.has(no)) failures.push(failure('OUTLINE_INVALID', `幻灯片 ${no} 被多个章节覆盖（${seen.get(no)} 与 ${section.sectionId}）`));
      else seen.set(no, section.sectionId);
      coveredCount += 1;
    }
  }
  if (doc.sections.length === 0) failures.push(failure('OUTLINE_INVALID', 'outline.sections 为空'));
  for (let i = 0; i < slidesTotal; i += 1) {
    const no = i + 1;
    const unitId = slideUnits[i].unitId;
    if (!seen.has(no) && !unplacedIds.has(unitId) && !unplacedIds.has(String(no))) {
      failures.push(failure('OUTLINE_INVALID', `幻灯片 ${no}（${unitId}）既未被章节覆盖也未列入 unplaced`));
    }
  }
  for (const u of unplaced) {
    if (!u || typeof u.unitId !== 'string' || typeof u.reason !== 'string' || u.reason.trim().length === 0) failures.push(failure('OUTLINE_INVALID', 'unplaced 每项需要 {unitId, reason}'));
  }
  const scope = { examined: Math.max(doc.sections.length, slidesTotal), sections: doc.sections.length, slidesCovered: coveredCount, slidesTotal, unplaced: unplaced.length, file: rel };
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { outlineSha256: await hashFile(abs) });
}

/**
 * image-placement: NOT implemented in PR-03 (depends on extraction image
 * inventory + units). Fails closed with an explicit code; never passes.
 */
export async function imagePlacementNotImplemented(ctx, params = {}) {
  return fail(
    { examined: 0, images: 0, placed: 0, redrawn: 0, unplaced: 0, emptyReason: 'image-placement not implemented in PR-03' },
    [failure('CHECK_NOT_IMPLEMENTED', 'image-placement 检查尚未实现（PR-03 明确返回失败，绝不空泛通过；待提取/渲染 PR-09 补齐）')],
    { code: 'CHECK_NOT_IMPLEMENTED' },
  );
}
