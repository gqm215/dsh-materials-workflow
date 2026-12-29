/**
 * Requirement traceability matrix (spec §3.7.2, §6.6.1, TEST-LEDGER-07).
 *
 * Draft matrix `30_draft/traceability.json` maps every acceptance row `A#` and
 * structure row `S#` to an artifact location with evidence. The final matrix
 * `50_final/traceability.json` adds `final:{artifact, location}` pointing at
 * the rendered candidate text (sidecar `50_final/deliverable.txt`).
 */

import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { readJsonIfExists } from '../fsx.js';
import { normalizeHeading, normalizeText, isPlainObject } from '../run/util.js';
import { readClaims } from './claims.js';
import { readGaps } from './gaps.js';

export const TRACEABILITY_KIND = 'materials-workflow/traceability';
export const DRAFT_TRACE_REL = '30_draft/traceability.json';
export const FINAL_TRACE_REL = '50_final/traceability.json';
export const SIDECAR_REL = '50_final/deliverable.txt';

export function headingsFromText(text) {
  const set = new Set();
  for (const line of String(text ?? '').split('\n')) {
    const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) set.add(normalizeHeading(m[2]));
    const h = /<h[1-3][^>]*>(.*?)<\/h[1-3]>/gi;
    let hm;
    while ((hm = h.exec(line))) set.add(normalizeHeading(hm[1].replace(/<[^>]+>/g, '')));
  }
  return set;
}

function safeRel(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  const rel = value.replace(/\\/g, '/');
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return null;
  if (rel.split('/').some((p) => p === '' || p === '.' || p === '..')) return null;
  return rel;
}

async function readTextFile(runDir, rel) {
  const safe = safeRel(rel);
  if (!safe) return null;
  try {
    return await readFile(path.join(path.resolve(runDir), ...safe.split('/')), 'utf8');
  } catch {
    return null;
  }
}

/**
 * Locate a matrix location inside an artifact text: `L<n>` / `L<n>-L<m>` line
 * range, a Markdown/HTML heading (casefolded, `#` prefix ignored), or an exact
 * text fragment. Returns `{ok, how}`.
 */
export function locateInText(text, location) {
  if (typeof location !== 'string' || location.trim().length === 0) return { ok: false, how: 'empty' };
  const loc = location.trim();
  const lines = String(text ?? '').split('\n');
  const lineRange = /^L(\d+)(?:-L(\d+))?$/.exec(loc);
  if (lineRange) {
    const a = Number(lineRange[1]);
    const b = lineRange[2] ? Number(lineRange[2]) : a;
    const ok = a >= 1 && b >= a && b <= lines.length && lines[a - 1].trim().length > 0;
    return { ok, how: 'line' };
  }
  const headings = headingsFromText(text);
  if (headings.has(normalizeHeading(loc))) return { ok: true, how: 'heading' };
  const plain = normalizeText(loc.replace(/^#+\s*/, ''));
  if (plain.length > 0 && normalizeText(text).includes(plain)) return { ok: true, how: 'fragment' };
  return { ok: false, how: 'not-found' };
}

function acceptanceIdsOf(requirement) {
  return (requirement?.acceptance ?? []).map((a) => (typeof a === 'string' ? null : a?.id)).filter((x) => typeof x === 'string');
}

async function structureIdsOf(runDir, requirement) {
  const deliverable = requirement?.deliverable ?? {};
  const slideOutline = deliverable.structureSource === 'slide-outline'
    || requirement?.structureSource === 'slide-outline'
    || requirement?.parameters?.structureSource === 'slide-outline';
  if (slideOutline) {
    try {
      const outline = await readJsonIfExists(path.join(path.resolve(runDir), '15_outline', 'outline.json'));
      const sections = Array.isArray(outline?.sections) ? outline.sections : [];
      if (sections.length > 0) return sections.map((s) => (typeof s?.sectionId === 'string' ? s.sectionId : null)).filter(Boolean);
    } catch {
      /* fall through to deliverable.structure */
    }
  }
  const structure = Array.isArray(deliverable.structure) ? deliverable.structure : [];
  return structure.map((_, i) => `S${i + 1}`);
}

export async function expectedTraceRows({ runDir, requirement }) {
  return {
    acceptanceIds: acceptanceIdsOf(requirement),
    structureIds: await structureIdsOf(runDir, requirement),
  };
}

async function collectChecks(state) {
  const ids = new Set();
  for (const s of state?.stages ?? []) {
    if (typeof s?.id === 'string') ids.add(s.id);
    for (const c of s?.lastChecks ?? []) if (typeof c?.checkId === 'string') ids.add(c.checkId);
  }
  try {
    const hist = await readFile(path.join(path.resolve(state?.runDir ?? ''), '.workflow', 'checks-history.jsonl'), 'utf8');
    for (const line of hist.split('\n')) {
      try {
        const row = JSON.parse(line);
        if (typeof row?.checkId === 'string') ids.add(row.checkId);
      } catch { /* ignore */ }
    }
  } catch { /* optional */ }
  return ids;
}

/**
 * Validate a traceability matrix.
 *
 * @param {object} input
 * @param {'draft'|'final'} input.mode
 * @returns {Promise<{ok:boolean, failures:object[], scope:object, rows:object[], stats:object}>}
 */
export async function validateTraceability({ runDir, requirement, workflow = null, mode = 'draft', state = null, claims = null, gapsDoc = null, traceDoc = null } = {}) {
  const failures = [];
  const push = (code, message, ref) => failures.push({ code, message, ...(ref ? { ref } : {}) });
  const rel = mode === 'final' ? FINAL_TRACE_REL : DRAFT_TRACE_REL;
  let doc = traceDoc;
  if (doc === null) {
    try {
      doc = await readJsonIfExists(path.join(path.resolve(runDir), ...rel.split('/')));
    } catch {
      doc = undefined;
    }
  }
  const expected = await expectedTraceRows({ runDir, requirement });
  const emptyScope = { examined: 0, rows: 0, mode, file: rel, met: 0, partial: 0, unmet: 0, acceptance: expected.acceptanceIds.length, structure: expected.structureIds.length };
  if (!isPlainObject(doc) || !Array.isArray(doc.rows)) {
    return { ok: false, failures: [{ code: mode === 'final' ? 'TRACEABILITY_FINAL_INVALID' : 'TRACEABILITY_INVALID', message: `追踪矩阵缺失或缺少 rows：${rel}` }], scope: emptyScope, rows: [], stats: { met: 0, partial: 0, unmet: 0 } };
  }
  const rows = doc.rows;
  const claimsRows = claims ?? (await readClaims(runDir)).rows;
  const claimsSet = new Set(claimsRows.filter((c) => c && typeof c.id === 'string').map((c) => c.id));
  const gaps = gapsDoc ?? (await readGaps(runDir, { runId: state?.runId }));
  const gapById = new Map((gaps.gaps ?? []).filter((g) => g && g.id).map((g) => [g.id, g]));
  let effectiveState = state;
  if (!effectiveState) {
    try {
      effectiveState = await readJsonIfExists(path.join(path.resolve(runDir), '.workflow', 'state.json'));
    } catch {
      effectiveState = null;
    }
  }
  const stateForChecks = effectiveState ? { ...effectiveState, runDir } : { runDir, stages: [] };
  const checkIds = await collectChecks(stateForChecks);

  let sidecarText = '';
  if (mode === 'final') {
    sidecarText = (await readTextFile(runDir, SIDECAR_REL)) ?? '';
    if (normalizeText(sidecarText).length === 0) push('SIDECAR_MISSING', '50_final/deliverable.txt 缺失或为空，无法校验最终位置');
  }
  const draftDoc = mode === 'final' ? await readJsonIfExists(path.join(path.resolve(runDir), ...DRAFT_TRACE_REL.split('/'))).catch(() => null) : null;
  const draftStatus = new Map(Array.isArray(draftDoc?.rows) ? draftDoc.rows.map((r) => [r?.id, r?.status]) : []);

  const artifactCache = new Map();
  const readArtifact = async (artifactRel) => {
    if (!artifactCache.has(artifactRel)) artifactCache.set(artifactRel, await readTextFile(runDir, artifactRel));
    return artifactCache.get(artifactRel);
  };

  let met = 0; let partial = 0; let unmet = 0;
  const seen = new Map();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!isPlainObject(row)) {
      push('TRACE_ROW_INVALID', `rows[${i}] 必须是对象`);
      continue;
    }
    const id = typeof row.id === 'string' ? row.id : '';
    if (id.length === 0) push('TRACE_ROW_INVALID', `rows[${i}].id 非法`);
    if (seen.has(id)) push('TRACE_ROW_DUPLICATE', `追踪行 id 重复：${id}`, id);
    else seen.set(id, row);
    if (typeof row.text !== 'string' || row.text.trim().length === 0) push('TRACE_TEXT_EMPTY', `行 ${id} 的 text 为空`, id);
    const expectedKind = /^A\d+$/.test(id) ? 'acceptance' : /^S\d+$/.test(id) ? 'structure' : null;
    if (!expectedKind) {
      push('TRACE_ROW_UNKNOWN', `未知追踪行 id：${id}`, id);
    } else if (row.kind !== expectedKind) {
      push('TRACE_ROW_KIND', `行 ${id} 的 kind 应为 ${expectedKind}（实际 ${String(row.kind)}）`, id);
    }
    if (!['met', 'partial', 'unmet'].includes(row.status)) {
      push('TRACE_STATUS_INVALID', `行 ${id} 状态非法：${String(row.status)}`, id);
      continue;
    }
    if (row.status === 'met') met += 1;
    else if (row.status === 'partial') partial += 1;
    else unmet += 1;

    // ---- artifact + location ----
    let artifactRel;
    let location;
    if (mode === 'final') {
      const fin = row.final;
      const expectedFile = requirement?.deliverable?.file ?? null;
      if (!isPlainObject(fin)) {
        push('TRACE_FINAL_MISSING', `行 ${id} 缺少 final:{artifact, location}`, id);
      } else {
        if (expectedFile && fin.artifact !== expectedFile) {
          push('TRACE_FINAL_ARTIFACT', `行 ${id} final.artifact 应为 ${String(expectedFile)}（实际 ${String(fin.artifact)}）`, id);
        }
        location = fin.location;
        artifactRel = SIDECAR_REL;
      }
    } else {
      if (typeof row.artifact !== 'string' || row.artifact.length === 0) {
        push('TRACE_ARTIFACT', `行 ${id} 缺少 artifact`, id);
      } else if (!safeRel(row.artifact)) {
        push('TRACE_ARTIFACT', `行 ${id} artifact 路径非法：${String(row.artifact)}`, id);
      } else {
        artifactRel = row.artifact;
      }
      location = row.location;
    }

    let artifactText = null;
    if (mode === 'final') {
      artifactText = sidecarText;
    } else if (artifactRel) {
      artifactText = await readArtifact(artifactRel);
      if (artifactText === null) push('TRACE_ARTIFACT_MISSING', `行 ${id} 的 artifact 不存在或不是文本文件：${artifactRel}`, id);
    }

    if (mode === 'final') {
      if (typeof location !== 'string' || location.trim().length === 0) {
        push('TRACE_LOCATION_MISSING', `行 ${id} 缺少 final.location`, id);
      } else if (artifactText !== null) {
        const loc = locateInText(artifactText, location);
        if (!loc.ok) push('TRACE_LOCATION_NOT_FOUND', `行 ${id} 的 final.location 在候选侧车中不可定位：${location}`, id);
      }
    }
    if (row.status === 'met') {
      if (typeof location !== 'string' || location.trim().length === 0) {
        push('TRACE_LOCATION_MISSING', `行 ${id} status=met 缺少可定位位置`, id);
      } else if (mode !== 'final' && artifactText !== null) {
        const loc = locateInText(artifactText, location);
        if (!loc.ok) {
          push('TRACE_LOCATION_NOT_FOUND', `行 ${id} 的位置在${mode === 'final' ? '候选侧车' : '草稿'}中不可定位：${location}`, id);
        }
      }
      if (row.gapId !== undefined && row.gapId !== null) push('TRACE_MET_WITH_GAP', `行 ${id} status=met 不得带 gapId`, id);
    } else {
      if (typeof row.gapId !== 'string' || !gapById.has(row.gapId)) {
        push('TRACE_GAP_REQUIRED', `行 ${id} status=${row.status} 必须关联已存在的 gapId（实际 ${String(row.gapId)}）`, id);
      } else {
        const gap = gapById.get(row.gapId);
        if (!Array.isArray(gap.requirementIds) || !gap.requirementIds.includes(id)) {
          push('TRACE_GAP_REQUIREMENT', `行 ${id} 关联的缺口 ${gap.id} 的 requirementIds 未包含该行`, id);
        }
      }
    }

    // ---- evidence ----
    const evidence = Array.isArray(row.evidence) ? row.evidence : [];
    if (row.status === 'met' && evidence.length === 0) push('TRACE_EVIDENCE_EMPTY', `行 ${id} status=met 的 evidence 为空`, id);
    if (!Array.isArray(row.evidence) && row.evidence !== undefined) push('TRACE_EVIDENCE_INVALID', `行 ${id} evidence 必须是数组`, id);
    for (const e of evidence) {
      if (!isPlainObject(e)) {
        push('TRACE_EVIDENCE_INVALID', `行 ${id} evidence 条目必须是对象`, id);
        continue;
      }
      if (e.type === 'claim') {
        if (typeof e.ref !== 'string' || !claimsSet.has(e.ref)) push('TRACE_EVIDENCE_UNKNOWN', `行 ${id} 引用了不存在的 claim：${String(e.ref)}`, id);
      } else if (e.type === 'gap') {
        if (!gapById.has(e.ref)) push('TRACE_EVIDENCE_UNKNOWN', `行 ${id} 引用了不存在的 gap：${String(e.ref)}`, id);
        if (row.status === 'met') push('TRACE_GAP_ON_MET', `行 ${id} status=met 却以 gap 作为证据`, id);
      } else if (e.type === 'section') {
        if (typeof e.ref !== 'string') push('TRACE_EVIDENCE_INVALID', `行 ${id} section 证据缺少 ref`, id);
        else {
          const heads = headingsFromText(mode === 'final' ? sidecarText : artifactText ?? '');
          if (!heads.has(normalizeHeading(e.ref))) push('TRACE_EVIDENCE_UNKNOWN', `行 ${id} 引用了不存在的章节：${String(e.ref)}`, id);
        }
      } else if (e.type === 'check') {
        if (typeof e.ref !== 'string' || !checkIds.has(e.ref)) push('TRACE_EVIDENCE_UNKNOWN', `行 ${id} 引用了不存在的 check/阶段：${String(e.ref)}`, id);
      } else {
        push('TRACE_EVIDENCE_INVALID', `行 ${id} evidence.type 非法：${String(e.type)}`, id);
      }
    }

    if (mode === 'final' && row.status === 'met' && draftDoc && draftStatus.has(id) && draftStatus.get(id) !== 'met') {
      push('TRACE_MORE_OPTIMISTIC', `行 ${id} 最终为 met，但草稿矩阵为 ${String(draftStatus.get(id))}（不得比草稿更乐观）`, id);
    }
  }

  // ---- required/extra ids ----
  for (const id of expected.acceptanceIds) {
    const row = seen.get(id);
    if (!row) push('TRACE_ROW_MISSING', `缺少验收行 ${id}`, id);
    else if (row.kind !== 'acceptance') push('TRACE_ROW_KIND', `行 ${id} 应为 acceptance`, id);
  }
  for (const id of expected.structureIds) {
    const row = seen.get(id);
    if (!row) push('TRACE_ROW_MISSING', `缺少结构行 ${id}`, id);
    else if (row.kind !== 'structure') push('TRACE_ROW_KIND', `行 ${id} 应为 structure`, id);
  }
  const expectedSet = new Set([...expected.acceptanceIds, ...expected.structureIds]);
  for (const id of seen.keys()) if (!expectedSet.has(id)) push('TRACE_ROW_EXTRA', `追踪矩阵包含需求未定义的行：${id}`, id);

  if (mode === 'final' && draftDoc && Array.isArray(draftDoc.rows)) {
    const draftIds = new Set(draftDoc.rows.map((r) => r?.id).filter(Boolean));
    const finalIds = new Set(rows.map((r) => r?.id).filter(Boolean));
    for (const id of draftIds) if (!finalIds.has(id)) push('TRACE_ID_SET_MISMATCH', `最终矩阵缺少草稿矩阵中的行：${id}`, id);
    for (const id of finalIds) if (!draftIds.has(id)) push('TRACE_ID_SET_MISMATCH', `最终矩阵出现草稿矩阵没有的行：${id}`, id);
  }

  const scope = {
    examined: rows.length,
    rows: rows.length,
    mode,
    file: rel,
    acceptance: expected.acceptanceIds.length,
    structure: expected.structureIds.length,
    met,
    partial,
    unmet,
    final: mode === 'final',
  };
  return {
    ok: failures.length === 0,
    failures,
    scope,
    rows,
    stats: { met, partial, unmet, total: rows.length, metAll: rows.length > 0 && partial === 0 && unmet === 0 },
  };
}

/** Summarize trace rows (draft or final) for status/evidence. */
export function summarizeTraceRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byId = new Map(list.filter((r) => r && typeof r.id === 'string').map((r) => [r.id, r]));
  return {
    met: list.filter((r) => r?.status === 'met').length,
    partial: list.filter((r) => r?.status === 'partial').map((r) => r.id),
    unmet: list.filter((r) => r?.status === 'unmet').map((r) => r.id),
    total: list.length,
    byId,
  };
}

export default { validateTraceability, locateInText, expectedTraceRows, summarizeTraceRows, headingsFromText };
