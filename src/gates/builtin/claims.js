/**
 * Claim/ledger/traceability checks (spec §6.3, §6.4.1, §6.5, §6.6, §3.7).
 *
 * BL-9: these checks are thin adapters over the strong ledger validators
 * (`src/ledger/claims.js`, `coverage.js`, `traceability.js`, `conflicts.js`).
 * The validators own structure/anchor/quote/ref/gap/authority semantics; this
 * module only adds the few gate-level rules the validators do not cover:
 *   - `coverage-complete`: existence of claim refs, artifact+location refs and
 *     severity/status of gaps linked to failed/uncertain units (§6.4.1);
 *   - `conflicts-adjudicated`: open conflicts must keep an open/accepted,
 *     major-or-blocking gap (§6.6.2);
 *   - `authority-valid`: origin whitelist incl. `manifest-default` (§6.6.2).
 *
 * Gates keep fail-closed semantics: `examined === 0` only passes with an
 * explicit `allowEmpty:true` + non-empty `emptyReason` (or `NO_KEY_CLAIMS` is
 * waived by `allowNoKeyClaims:true`), and declared `file` parameters may only
 * re-state the canonical run-relative path.
 */

import path from 'node:path';
import { hashFile, pathExists } from '../../fsx.js';
import { parseManifest } from '../../run/sources.js';
import { validateClaims, validateTriangulation } from '../../ledger/claims.js';
import { coverageCompleteness } from '../../ledger/coverage.js';
import { validateTraceability, locateInText } from '../../ledger/traceability.js';
import {
  validateConflicts,
  resolveAuthorityOrder,
  AUTHORITY_RULES,
  AUTHORITY_ORIGINS,
} from '../../ledger/conflicts.js';
import {
  fail,
  failure,
  ok,
  readJsonSafe,
  readJsonlSafe,
  readText,
  runRel,
} from './helpers.js';

const CLAIMS_REL = '20_corpus/claims.jsonl';
const CONFLICTS_REL = '20_corpus/conflicts.jsonl';
const COVERAGE_REL = 'ledger/coverage.json';
const GAPS_REL = 'ledger/gaps.json';
const AUTHORITY_REL = 'ledger/authority.json';
const DRAFT_TRACE_REL = '30_draft/traceability.json';
const FINAL_TRACE_REL = '50_final/traceability.json';
const CLAIMS_EMPTY_SCOPE = Object.freeze({ examined: 0, claims: 0, labels: {}, examinedSources: 0 });
const AUTHORITY_SCOPE = Object.freeze({ examined: 1, order: null, rule: null, origin: null, orderLength: 0 });

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** Fail-closed config error (kept compatible with the engine wrapper). */
function configError(message, scope = { examined: 0, error: message }) {
  return fail(scope, [failure('CHECK_CONFIG_ERROR', message)], { code: 'CHECK_CONFIG_ERROR' });
}

/**
 * Declared checks may only restate the canonical path: the strong validators
 * read fixed run-ledger paths (a different `file` would silently validate the
 * wrong artifact, so it is a configuration error, never a fallback).
 */
function declaredFileGuard(params, expectedRel, checkType) {
  if (params && params.file !== undefined) {
    const rel = typeof params.file === 'string' ? params.file.replace(/\\/g, '/') : String(params.file);
    if (rel !== expectedRel) {
      return `${checkType} 只接受默认路径 ${expectedRel}（实际 ${String(params.file)}）；强校验器固定读取运行账本路径`;
    }
  }
  return null;
}

async function manifestInfo(ctx) {
  const abs = path.join(ctx.runDir, '00_intake', 'manifest.jsonl');
  const text = await readText(abs);
  if (text === null) return { entries: [], ids: new Set(), error: 'manifest-missing' };
  try {
    const entries = parseManifest(text);
    return {
      entries,
      ids: new Set(entries.map((e) => e?.id).filter((x) => typeof x === 'string')),
      error: null,
    };
  } catch (err) {
    return { entries: [], ids: new Set(), error: err?.message ?? 'manifest-invalid' };
  }
}

/** Manifest ids + entries (kept for back-compat; never throws). */
async function manifestIds(ctx) {
  const info = await manifestInfo(ctx);
  return { ids: info.ids, entries: info.entries };
}

function dedupeFailures(list) {
  const seen = new Set();
  const out = [];
  for (const f of list ?? []) {
    if (!f || typeof f !== 'object') continue;
    const key = `${f.code ?? ''}|${f.ref ?? ''}|${f.message ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* claims-sources / triangulation                                              */
/* -------------------------------------------------------------------------- */

export async function claimsSources(ctx, params = {}) {
  const configIssue = declaredFileGuard(params, CLAIMS_REL, 'claims-sources');
  if (configIssue) return configError(configIssue);
  const manifest = await manifestInfo(ctx);
  const mode = ctx.requirement?.mode ?? null;
  const out = await validateClaims({
    runDir: ctx.runDir,
    requirement: ctx.requirement ?? null,
    mode,
    manifestEntries: manifest.entries,
  });
  const scope = out.scope ?? { ...CLAIMS_EMPTY_SCOPE, mode };
  const evidence = {
    claimsSha256: out.claimsSha256 ?? null,
    labels: scope.labels ?? {},
    keyClaims: out.keyClaims ?? [],
    singleSourceKeyClaims: out.singleSourceKeyClaims ?? [],
    inferenceKeyClaims: out.inferenceKeyClaims ?? [],
  };
  const failures = out.failures ?? [];
  if (!out.ok || failures.length > 0) {
    return fail(scope, failures.length > 0 ? failures : [failure('CLAIMS_SOURCES_FAILED', 'claims-sources 校验失败')], {
      sample: failures.slice(0, 10),
      evidence,
    });
  }
  return ok(scope, evidence);
}

export async function triangulation(ctx, params = {}) {
  const configIssue = declaredFileGuard(params, CLAIMS_REL, 'triangulation');
  if (configIssue) return configError(configIssue);
  const manifest = await manifestInfo(ctx);
  const mode = ctx.requirement?.mode ?? null;
  // BL-9: key claims = key:true ∪ claims referenced by acceptance evidence;
  // anchors/quotes/labels/mode are validated first (validateClaims also runs
  // validateTriangulation and folds its failures in).
  const out = await validateClaims({
    runDir: ctx.runDir,
    requirement: ctx.requirement ?? null,
    mode,
    manifestEntries: manifest.entries,
  });
  const claims = Array.isArray(out.claims) ? out.claims : [];
  const keyClaims = Array.isArray(out.keyClaims) ? out.keyClaims : [];
  const tri = validateTriangulation(claims, { mode, keyClaims });
  const failures = dedupeFailures([...(out.failures ?? []), ...(tri.failures ?? [])]);
  const scope = {
    examined: keyClaims.length,
    keyClaims: keyClaims.length,
    multiSource: tri.multiSource ?? 0,
    singleSource: tri.singleSource ?? [],
    inference: tri.inference ?? [],
    claims: claims.length,
    mode,
    file: CLAIMS_REL,
  };
  if (failures.length > 0) {
    return fail(scope, failures, { sample: failures.slice(0, 10) });
  }
  if (keyClaims.length === 0) {
    if (params.allowNoKeyClaims === true) {
      const emptyReason = nonEmptyString(params.emptyReason)
        ?? '已显式 allowNoKeyClaims:true：无关键结论可三角验证（key:true 与验收行引用均为空）';
      return ok({ ...scope, emptyReason }, { keyClaims: [] }, { allowEmpty: true });
    }
    return fail(scope, [
      failure('NO_KEY_CLAIMS', 'claims 中没有关键结论（key:true 或验收行 evidence 引用的 claim；需要 allowNoKeyClaims:true 显式声明）'),
    ]);
  }
  return ok(scope, { keyClaims });
}

/* -------------------------------------------------------------------------- */
/* conflicts-adjudicated / authority-valid                                     */
/* -------------------------------------------------------------------------- */

export async function conflictsAdjudicated(ctx, params = {}) {
  const configIssue = declaredFileGuard(params, CONFLICTS_REL, 'conflicts-adjudicated');
  if (configIssue) return configError(configIssue);
  const manifest = await manifestInfo(ctx);
  const allowEmpty = params.allowEmpty === true;
  const emptyReasonParam = nonEmptyString(params.emptyReason);
  const emptyScope = { examined: 0, conflicts: 0, resolved: 0, open: 0, gapsCreated: 0, file: CONFLICTS_REL };
  let out;
  try {
    out = await validateConflicts({
      runDir: ctx.runDir,
      requirement: ctx.requirement ?? null,
      preset: ctx.preset ?? null,
      workflow: ctx.workflow ?? null,
      manifestEntries: manifest.entries,
    });
  } catch (err) {
    return fail(emptyScope, [failure('CONFLICTS_INVALID', `冲突/权威校验无法完成：${err?.message ?? String(err)}`)]);
  }
  const scope = { ...emptyScope, ...(out.scope ?? {}) };
  // A conflict adjudication that relies on a corrupt/invalid authority snapshot
  // must not pass: validate the snapshot (order/rule/origin) here too, not only
  // in authority-valid (do not accept `origin:'alien'`, bogus rules, unknown
  // sources, unexpanded "manifest", etc.). Checked even when conflicts are empty.
  const snapshotFailures = [];
  const authorityText = await readText(path.join(ctx.runDir, 'ledger', 'authority.json'));
  if (authorityText !== null) {
    let authorityDoc = null;
    try {
      authorityDoc = JSON.parse(authorityText);
    } catch (err) {
      snapshotFailures.push(failure('AUTHORITY_INVALID', `ledger/authority.json 无法解析：${err?.message ?? String(err)}`));
    }
    if (authorityDoc !== null) {
      if (!authorityDoc || typeof authorityDoc !== 'object' || Array.isArray(authorityDoc)) {
        snapshotFailures.push(failure('AUTHORITY_INVALID', 'ledger/authority.json 必须是 JSON 对象'));
      } else {
        snapshotFailures.push(...authoritySnapshotFailures({ effective: authorityDoc, manifest }));
      }
    }
  }
  const blockedBySnapshot = (failures) => {
    const all = [...failures, ...snapshotFailures];
    return all.length > 0 ? fail(scope, all, { sample: all.slice(0, 10) }) : null;
  };
  // Missing file: validator reports ok:true/empty:true — the gate only passes
  // it with an explicit allowEmpty (fail-closed: absence must be declared).
  if (out.empty === true) {
    if (allowEmpty && snapshotFailures.length === 0) {
      const emptyReason = emptyReasonParam ?? '已显式 allowEmpty:true：conflicts.jsonl 不存在（按 0 条冲突处理）';
      return ok({ ...scope, emptyReason }, { conflictsSha256: null }, { allowEmpty: true });
    }
    const blocked = blockedBySnapshot(allowEmpty ? [] : [failure('CONFLICTS_MISSING', 'conflicts.jsonl 缺失（未声明 allowEmpty:true）')]);
    if (blocked) return blocked;
  }
  if (scope.examined === 0) {
    if (allowEmpty && snapshotFailures.length === 0) {
      const emptyReason = emptyReasonParam ?? '已显式 allowEmpty:true：conflicts.jsonl 为 0 条（已检查 claims 的冲突字段=0）';
      return ok({ ...scope, emptyReason }, { conflictsSha256: out.conflictsSha256 ?? null }, { allowEmpty: true });
    }
    const blocked = blockedBySnapshot(allowEmpty ? [] : [failure('CONFLICTS_EMPTY', 'conflicts.jsonl 为 0 条且未声明 allowEmpty:true；空冲突集合不得隐含通过')]);
    if (blocked) return blocked;
  }
  const failures = [...(out.failures ?? []), ...snapshotFailures];
  // Gate-level open-conflict gap rules (§6.6.2): the validator checks that the
  // gap exists; an open conflict must keep an open/accepted, major+ gap so it
  // cannot be washed out by a resolved/minor gap record.
  const gapsDoc = await readJsonSafe(path.join(ctx.runDir, 'ledger', 'gaps.json'));
  const gapById = new Map(
    (Array.isArray(gapsDoc?.gaps) ? gapsDoc.gaps : [])
      .filter((g) => g && typeof g.id === 'string')
      .map((g) => [g.id, g]),
  );
  for (const c of Array.isArray(out.conflicts) ? out.conflicts : []) {
    if (!c || c.status !== 'open' || typeof c.gapId !== 'string') continue;
    const gap = gapById.get(c.gapId);
    if (!gap) continue; // validator already reports CONFLICT_OPEN_WITHOUT_GAP
    const status = gap.status ?? 'open';
    if (status === 'resolved') {
      failures.push(failure(
        'CONFLICT_OPEN_GAP_RESOLVED',
        `未决冲突 ${c.id} 关联的缺口 ${gap.id} 已 resolved；冲突仍为 open 时必须保留 open/accepted 缺口（先裁定冲突或重新打开缺口）`,
        { ref: c.id },
      ));
    } else if (!['open', 'accepted'].includes(status)) {
      failures.push(failure(
        'CONFLICT_OPEN_GAP_STATUS',
        `未决冲突 ${c.id} 关联的缺口 ${gap.id} 状态非法：${String(gap.status)}（要求 open|accepted）`,
        { ref: c.id },
      ));
    }
    if (!['major', 'blocking'].includes(gap.severity)) {
      failures.push(failure(
        'CONFLICT_OPEN_GAP_SEVERITY',
        `未决冲突 ${c.id} 关联的缺口 ${gap.id} severity=${String(gap.severity)}（要求 >=major；open 冲突不得以 minor/info 缺口披露）`,
        { ref: c.id },
      ));
    }
  }
  if (failures.length > 0) return fail(scope, failures, { sample: failures.slice(0, 10) });
  return ok(scope, { conflictsSha256: out.conflictsSha256 ?? null, authority: out.authority ?? null });
}

/**
 * Validate an effective authority document (snapshot or resolved) against the
 * manifest: expanded non-empty order ⊆ manifest ids, legal rule and origin
 * (`manifest-default` allowed on snapshots/declaredOrigin).
 */
function authoritySnapshotFailures({ effective, manifest }) {
  const failures = [];
  const push = (message) => failures.push(failure('AUTHORITY_INVALID', message));
  const order = effective.order;
  if (!Array.isArray(order) || order.length === 0) {
    push(`authority.order 必须是非空 S### 数组（实际 ${Array.isArray(order) ? '空数组' : typeof order}）；快照须为展开后的全序`);
  } else {
    const seen = new Set();
    for (const id of order) {
      if (typeof id !== 'string' || id.length === 0) {
        push(`authority.order 含非法来源 id：${String(id)}`);
        continue;
      }
      if (seen.has(id)) push(`authority.order 存在重复来源：${id}`);
      seen.add(id);
      if (!manifest.ids.has(id)) push(`authority.order 引用了不存在的来源：${id}`);
    }
  }
  const rule = effective.rule;
  if (!AUTHORITY_RULES.includes(rule)) {
    push(`authority.rule 非法：${String(rule)}（允许 ${AUTHORITY_RULES.join('|')}）`);
  }
  const origin = effective.origin;
  if (!AUTHORITY_ORIGINS.includes(origin)) {
    push(`authority.origin 非法：${String(origin)}（允许 ${AUTHORITY_ORIGINS.join('|')}）`);
  }
  if (effective.declaredOrigin !== undefined && !AUTHORITY_ORIGINS.includes(effective.declaredOrigin)) {
    push(`authority.declaredOrigin 非法：${String(effective.declaredOrigin)}（允许 ${AUTHORITY_ORIGINS.join('|')}）`);
  }
  return failures;
}

export async function authorityValid(ctx, params = {}) {
  const manifest = await manifestInfo(ctx);
  if (manifest.error) {
    return fail(
      { ...AUTHORITY_SCOPE, file: AUTHORITY_REL },
      [failure('AUTHORITY_INVALID', `无法读取 00_intake/manifest.jsonl（${manifest.error}）；权威顺序无来源可校验`)],
    );
  }
  const abs = path.join(ctx.runDir, 'ledger', 'authority.json');
  const rawText = await readText(abs);
  let snapshot = null;
  if (rawText !== null) {
    try {
      snapshot = JSON.parse(rawText);
    } catch (err) {
      return fail(
        { ...AUTHORITY_SCOPE, file: AUTHORITY_REL },
        [failure('AUTHORITY_INVALID', `ledger/authority.json 无法解析：${err?.message ?? String(err)}`)],
      );
    }
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
      return fail({ ...AUTHORITY_SCOPE, file: AUTHORITY_REL }, [failure('AUTHORITY_INVALID', 'ledger/authority.json 必须是 JSON 对象')]);
    }
  }
  let effective;
  let source = 'ledger';
  if (snapshot) {
    effective = snapshot;
  } else {
    // No snapshot yet: resolve the effective order from requirement > preset >
    // workflow > manifest defaults (same function the ledger action/sync uses).
    source = 'resolved';
    try {
      effective = resolveAuthorityOrder({
        requirement: ctx.requirement ?? null,
        preset: ctx.preset ?? null,
        workflow: ctx.workflow ?? null,
        manifestIds: manifest.entries.map((e) => e?.id).filter((x) => typeof x === 'string'),
      });
    } catch (err) {
      return fail(
        { ...AUTHORITY_SCOPE, file: AUTHORITY_REL },
        [failure('AUTHORITY_INVALID', `权威顺序解析失败：${err?.message ?? String(err)}`)],
      );
    }
  }
  const failures = authoritySnapshotFailures({ effective, manifest });
  const order = effective.order;
  const rule = effective.rule;
  const origin = effective.origin;
  const scope = {
    examined: 1,
    order: Array.isArray(order) ? order : null,
    rule: rule ?? null,
    origin: origin ?? null,
    orderLength: Array.isArray(order) ? order.length : 0,
    file: AUTHORITY_REL,
    source,
    ...(effective.declaredOrigin !== undefined ? { declaredOrigin: effective.declaredOrigin } : {}),
    ...(effective.supplemented !== undefined ? { supplemented: effective.supplemented === true } : {}),
  };
  let authoritySha256 = null;
  if (snapshot) {
    try {
      authoritySha256 = await hashFile(abs);
    } catch {
      authoritySha256 = null;
    }
  }
  if (failures.length > 0) return fail(scope, failures, { evidence: { authoritySha256 } });
  return ok(scope, { authoritySha256, origin: origin ?? null, declaredOrigin: effective.declaredOrigin ?? null });
}

/* -------------------------------------------------------------------------- */
/* coverage-complete                                                           */
/* -------------------------------------------------------------------------- */

async function loadClaimsSet(ctx) {
  const info = await readJsonlSafe(path.join(ctx.runDir, '20_corpus', 'claims.jsonl'));
  if (!info.exists || info.error) return new Set();
  return new Set(info.rows.filter((c) => c && typeof c.id === 'string').map((c) => c.id));
}

export async function coverageComplete(ctx, params = {}) {
  const emptyScope = { examined: 0, units: 0, unitTypes: {}, covered: 0, total: 0, failedUncertain: 0, pending: 0, file: COVERAGE_REL };
  const coverage = await readJsonSafe(path.join(ctx.runDir, 'ledger', 'coverage.json'));
  if (!coverage || typeof coverage !== 'object' || !Array.isArray(coverage.units)) {
    return fail(emptyScope, [failure('COVERAGE_MISSING', 'ledger/coverage.json 缺失或无法解析（coverage-complete 不允许空账本通过）')]);
  }
  const gapsDocRaw = await readJsonSafe(path.join(ctx.runDir, 'ledger', 'gaps.json'));
  const gapsDoc = gapsDocRaw && typeof gapsDocRaw === 'object' && Array.isArray(gapsDocRaw.gaps)
    ? gapsDocRaw
    : { gaps: [] };
  // allowGaps: explicit check param wins; otherwise the workflow ledger config
  // drives the decision (params {} from the engine must not weaken it).
  const allowGaps = params.allowGaps !== undefined ? params.allowGaps === true : null;
  const out = coverageCompleteness({
    coverage,
    gaps: gapsDoc,
    workflow: ctx.workflow ?? null,
    allowGaps,
    failOnUncertain: params.failOnUncertain === true,
  });
  const failures = [...(out.failures ?? [])];
  // ---- gate-level ref/gap semantics (§6.4.1, §6.5) ------------------------
  // coverageCompleteness checks presence/shape; the gate additionally verifies
  // that claim refs exist, artifact refs exist and their location is locatable,
  // and that failed/uncertain units keep a major+ gap.
  const claimsSet = await loadClaimsSet(ctx);
  const gapById = new Map(gapsDoc.gaps.filter((g) => g && typeof g.id === 'string').map((g) => [g.id, g]));
  const artifactCache = new Map();
  const readArtifactText = async (relRaw) => {
    const abs = runRel(ctx, relRaw);
    if (!abs) return { ok: false, text: null };
    if (!artifactCache.has(abs)) artifactCache.set(abs, await readText(abs));
    return { ok: true, text: artifactCache.get(abs) };
  };
  let refsChecked = 0;
  for (const u of coverage.units) {
    if (!u || typeof u !== 'object') continue;
    const id = u.unitId ?? u.id ?? '?';
    const state = u.state;
    if (state === 'used' || state === 'cited') {
      const refs = Array.isArray(u.refs) ? u.refs : [];
      for (let i = 0; i < refs.length; i += 1) {
        const r = refs[i];
        const where = `单元 ${id} refs[${i}]`;
        refsChecked += 1;
        if (!r || typeof r !== 'object') {
          failures.push(failure('COVERAGE_REF_INVALID', `${where} 必须是对象`, { ref: id }));
          continue;
        }
        if (typeof r.claimId === 'string' && r.claimId.length > 0) {
          if (!claimsSet.has(r.claimId)) {
            failures.push(failure('COVERAGE_REF_CLAIM_UNKNOWN', `${where} 引用了不存在的 claim：${r.claimId}（claims.jsonl 缺失或未登记该结论）`, { ref: id }));
          }
          continue;
        }
        if (typeof r.artifact === 'string' && r.artifact.length > 0) {
          const art = await readArtifactText(r.artifact);
          if (!art.ok) {
            failures.push(failure('COVERAGE_REF_ARTIFACT_INVALID', `${where} artifact 必须是 run 内安全相对路径：${String(r.artifact)}`, { ref: id }));
            continue;
          }
          if (art.text === null) {
            failures.push(failure('COVERAGE_REF_ARTIFACT_MISSING', `${where} 引用的 artifact 不存在或不可读：${r.artifact}`, { ref: id }));
            continue;
          }
          if (typeof r.location !== 'string' || r.location.trim().length === 0) {
            failures.push(failure('COVERAGE_REF_LOCATION_MISSING', `${where} artifact=${r.artifact} 缺少可定位的 location`, { ref: id }));
            continue;
          }
          const loc = locateInText(art.text, r.location);
          if (!loc.ok) {
            failures.push(failure('COVERAGE_REF_LOCATION_NOT_FOUND', `${where} 位置在 ${r.artifact} 中不可定位：${r.location}`, { ref: id }));
          }
          continue;
        }
        failures.push(failure('COVERAGE_REF_INVALID', `${where} 需要 {claimId} 或 {artifact, location}`, { ref: id }));
      }
    } else if (state === 'failed' || state === 'uncertain') {
      const gap = typeof u.gapId === 'string' ? gapById.get(u.gapId) : null;
      if (!gap) continue; // validator reports UNIT_FAILED_NO_GAP
      if (gap.status !== undefined && !['open', 'accepted', 'resolved'].includes(gap.status)) {
        failures.push(failure('UNIT_GAP_STATUS', `单元 ${id}（${state}）关联缺口 ${gap.id} 状态非法：${String(gap.status)}`, { ref: id }));
      }
      if (!['major', 'blocking'].includes(gap.severity)) {
        failures.push(failure('UNIT_GAP_SEVERITY', `单元 ${id}（${state}）关联缺口 ${gap.id} severity=${String(gap.severity)}（要求 >=major；failed/uncertain 不得以 minor/info 缺口披露）`, { ref: id }));
      }
    }
  }
  const baseScope = out.scope ?? {};
  const scope = {
    examined: baseScope.examined ?? 0,
    units: baseScope.units ?? coverage.units.length,
    unitTypes: baseScope.unitTypes ?? {},
    covered: baseScope.covered ?? 0,
    total: baseScope.total ?? coverage.units.length,
    allowGaps: baseScope.allowGaps ?? (allowGaps === null ? true : allowGaps),
    failedUncertain: baseScope.failedUncertain ?? 0,
    pending: baseScope.pending ?? 0,
    refsChecked,
    file: COVERAGE_REL,
  };
  const openGapIds = gapsDoc.gaps.filter((g) => g && (g.status ?? 'open') === 'open').map((g) => g.id);
  const acceptedGapIds = gapsDoc.gaps.filter((g) => g && g.status === 'accepted').map((g) => g.id);
  if (failures.length > 0) {
    return fail(scope, failures, {
      sample: failures.slice(0, 10),
      evidence: { coverageRevision: coverage.revision ?? null, allowGaps: scope.allowGaps, openGapIds, acceptedGapIds },
    });
  }
  return ok(scope, {
    coverageRevision: coverage.revision ?? null,
    allowGaps: scope.allowGaps,
    openGapIds,
    acceptedGapIds,
  });
}

/* -------------------------------------------------------------------------- */
/* traceability-valid / traceability-final                                     */
/* -------------------------------------------------------------------------- */

async function traceResult(ctx, out, rel, shaKey) {
  const s = out.scope ?? {};
  const scope = {
    examined: s.examined ?? 0,
    rows: s.rows ?? 0,
    met: s.met ?? 0,
    partial: s.partial ?? 0,
    unmet: s.unmet ?? 0,
    acceptance: s.acceptance ?? 0,
    structure: s.structure ?? 0,
    final: s.final === true,
    mode: s.mode ?? (s.final ? 'final' : 'draft'),
    file: s.file ?? rel,
  };
  const abs = runRel(ctx, rel);
  let sha256 = null;
  if (abs && (await pathExists(abs))) {
    try {
      sha256 = await hashFile(abs);
    } catch {
      sha256 = null;
    }
  }
  const failures = out.failures ?? [];
  if (!out.ok || failures.length > 0) {
    return fail(scope, failures.length > 0 ? failures : [failure('TRACEABILITY_INVALID', `追踪矩阵校验失败：${rel}`)], {
      sample: failures.slice(0, 10),
      evidence: { [shaKey]: sha256 },
    });
  }
  const evidence = { [shaKey]: sha256 };
  if (scope.final) {
    try {
      evidence.sidecarSha256 = await hashFile(path.join(ctx.runDir, '50_final', 'deliverable.txt'));
    } catch {
      evidence.sidecarSha256 = null;
    }
  }
  return ok(scope, evidence);
}

export async function traceabilityValid(ctx, params = {}) {
  const configIssue = declaredFileGuard(params, DRAFT_TRACE_REL, 'traceability-valid');
  if (configIssue) return configError(configIssue);
  const out = await validateTraceability({
    runDir: ctx.runDir,
    requirement: ctx.requirement ?? null,
    workflow: ctx.workflow ?? null,
    mode: 'draft',
    state: ctx.state ?? null,
  });
  return traceResult(ctx, out, DRAFT_TRACE_REL, 'traceabilitySha256');
}

export async function traceabilityFinal(ctx, params = {}) {
  const configIssue = declaredFileGuard(params, FINAL_TRACE_REL, 'traceability-final');
  if (configIssue) return configError(configIssue);
  // `state` lets the validator resolve `type:'check'` evidence against the
  // candidate/sidecar checks (checks-history + stage lastChecks).
  const out = await validateTraceability({
    runDir: ctx.runDir,
    requirement: ctx.requirement ?? null,
    workflow: ctx.workflow ?? null,
    mode: 'final',
    state: ctx.state ?? null,
  });
  return traceResult(ctx, out, FINAL_TRACE_REL, 'traceabilityFinalSha256');
}

export { expectedTraceRows } from '../../ledger/traceability.js';
export { manifestIds };
