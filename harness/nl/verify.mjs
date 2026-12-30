/**
 * NL harness result verifier + baseline comparison (spec §10.3 / §10.5).
 *
 * Deterministic checks only: recomputes aggregate metrics from the per-item
 * rows, re-evaluates the threshold gates, validates negative-control results,
 * evidence class, integrity hashes and (optionally) the frozen baseline.
 *
 * A replay result can be verified for *replay* evidence. It is never upgraded
 * to live-model evidence: `mode`/`evidenceClass` must agree and a live result
 * must carry model/prompt/time/operator metadata.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CRITICAL_SLOTS, evaluateGates, failedGateNames } from './metrics.mjs';

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}
function readIfExists(file) {
  try { return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch { return null; }
}
const close = (a, b, eps = 1e-9) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= eps : a === b);

/** Compute the current corpus/candidate/prompt/threshold hashes for staleness checks. */
export function computeCurrentNlIntegrity(root) {
  const nlDir = path.join(root, 'harness', 'nl');
  const corpusPath = path.join(nlDir, 'corpus.v1.jsonl');
  const heldoutPath = path.join(nlDir, 'heldout.v1.jsonl');
  const probesPath = path.join(nlDir, 'must-not-start.v1.jsonl');
  const promptPath = path.join(nlDir, 'extract-prompt.v1.md');
  const manifestPath = path.join(nlDir, 'manifest.json');
  const candManifestPath = path.join(nlDir, 'candidates', 'corpus.v1', 'replay-synthetic-v1.manifest.json');
  const thresholdsPath = path.join(root, 'harness', 'thresholds.v0.2.0.json');
  const candManifest = readIfExists(candManifestPath);
  return {
    manifestSha256: fs.existsSync(manifestPath) ? sha256File(manifestPath) : null,
    corpusSha256: fs.existsSync(corpusPath) ? sha256Text(fs.readFileSync(corpusPath, 'utf8')) : null,
    heldoutSha256: fs.existsSync(heldoutPath) ? sha256Text(fs.readFileSync(heldoutPath, 'utf8')) : null,
    probesSha256: fs.existsSync(probesPath) ? sha256Text(fs.readFileSync(probesPath, 'utf8')) : null,
    promptSha256: fs.existsSync(promptPath) ? sha256Text(fs.readFileSync(promptPath, 'utf8')) : null,
    candidateManifestSha256: fs.existsSync(candManifestPath) ? sha256File(candManifestPath) : null,
    candidateSnapshotSha256: candManifest?.snapshotSha256 ?? null,
    thresholdsSha256: fs.existsSync(thresholdsPath) ? sha256File(thresholdsPath) : null,
  };
}

/** Relative comparison against the frozen NL baseline (first release: equality threshold). */
export function relativeBaselineCheck(metrics, baseline, thresholds) {
  const failures = [];
  const comparisons = [];
  if (!baseline || baseline.status !== 'frozen') {
    return { status: 'not-frozen', checked: false, failures, comparisons };
  }
  const rules = thresholds?.nl?.relative ?? {};
  const bm = baseline.metrics ?? {};
  for (const [metric, rule] of Object.entries(rules)) {
    const observed = metrics?.[metric];
    const base = bm[metric];
    if (typeof observed !== 'number' || typeof base !== 'number') {
      failures.push(`baseline metric missing: ${metric}`);
      continue;
    }
    let ok;
    if (rule === 'gteBaseline') ok = observed >= base - 1e-9;
    else if (rule === 'lteBaseline') ok = observed <= base + 1e-9;
    else { failures.push(`unknown relative rule for ${metric}: ${rule}`); continue; }
    comparisons.push({ metric, rule, observed, baseline: base, pass: ok });
    if (!ok) failures.push(`${metric} regressed vs baseline: ${observed} vs ${base} (${rule})`);
  }
  return { status: failures.length ? 'regressed' : 'passed', checked: true, failures, comparisons, sourceResultSha256: baseline.sourceResult?.sha256 ?? null };
}

function recomputeMetricsFromRows(result) {
  const rows = (result.items ?? []).filter((r) => r.split === 'heldout');
  const probeRows = result.probeRows ?? [];
  const N = rows.length;
  const slots = 6 * N;
  let criticalCorrect = 0;
  let wrongDefaultSlots = 0;
  for (const row of rows) {
    for (const slot of CRITICAL_SLOTS) {
      if (row.slots?.[slot]?.correct === true) criticalCorrect += 1;
      if (row.slots?.[slot]?.wrongDefault === true) wrongDefaultSlots += 1;
    }
  }
  const shouldAskRows = rows.filter((r) => r.expected?.shouldAsk === true);
  const eligible = rows.filter((r) => r.expected?.shouldAsk !== true && r.expected?.invalidStart !== true);
  const recallHits = shouldAskRows.filter((r) => r.recallHit === true).length;
  const invalidStarts = rows.filter((r) => r.invalidStart === true).length + probeRows.filter((r) => r.invalidStart === true).length;
  const overAsk = eligible.filter((r) => r.decision === 'needs_input').length;
  const autoStart = eligible.filter((r) => r.decision === 'started' && r.allSlotsCorrect === true).length;
  const pendingTotal = rows.reduce((a, r) => a + (r.pendingQuestionCount ?? 0), 0);
  const pendingRelevant = rows.reduce((a, r) => a + (r.pendingQuestionRelevant ?? 0), 0);
  const rate = (n, d) => (d > 0 ? n / d : null);
  return {
    N, slots, shouldAsk: shouldAskRows.length, complete: eligible.length,
    criticalCorrect, wrongDefaultSlots, recallHits, invalidStarts, overAsk, autoStart, pendingTotal, pendingRelevant,
    metrics: {
      criticalFieldAccuracy: rate(criticalCorrect, slots),
      askWhenNeededRecall: rate(recallHits, shouldAskRows.length),
      wrongDefaultRate: rate(wrongDefaultSlots, slots),
      invalidStarts,
      overAskingRate: rate(overAsk, eligible.length),
      autoStartRate: rate(autoStart, eligible.length),
      pendingQuestionPrecision: rate(pendingRelevant, pendingTotal),
    },
  };
}

/**
 * Validate an NL harness result.
 * @param {object} result parsed nl.json
 * @param {object} ctx {thresholds, baseline?, currentIntegrity?, fresh?}
 */
export function verifyNlResult(result, ctx = {}) {
  const { thresholds, baseline = null, currentIntegrity = null, fresh = null } = ctx;
  const checks = [];
  const failures = [];
  const add = (id, ok, detail) => {
    checks.push({ id, ok: Boolean(ok), detail: detail ?? null });
    if (!ok) failures.push(detail ? `${id}: ${detail}` : id);
  };

  add('kind', result?.kind === 'materials-workflow/nl-harness-result', `kind=${result?.kind}`);
  add('schemaVersion', result?.schemaVersion === 1, `schemaVersion=${result?.schemaVersion}`);
  add('version', !thresholds || result?.version === thresholds.version, `version=${result?.version} expected=${thresholds?.version}`);

  /* ---- evidence class (never upgrade replay to live) ---- */
  const mode = result?.mode;
  add('mode', mode === 'replay' || mode === 'live', `mode=${mode}`);
  if (mode === 'replay') {
    add('evidenceClass', result?.evidenceClass === 'replay-synthetic', `replay must be labelled replay-synthetic (got ${result?.evidenceClass})`);
    add('synthetic', result?.synthetic === true && result?.replay === true, 'replay result must set synthetic=true, replay=true');
    add('notModelQualityEvidence', result?.notModelQualityEvidence === true, 'replay result must set notModelQualityEvidence=true');
    add('liveModelEvidence', result?.liveModelEvidence !== 'present', 'replay result must not claim liveModelEvidence=present');
  } else if (mode === 'live') {
    add('evidenceClass', result?.evidenceClass === 'live-model', `live must be labelled live-model (got ${result?.evidenceClass})`);
    add('synthetic', result?.synthetic === false, 'live result must set synthetic=false');
    add('model', typeof result?.model?.id === 'string' && result.model.id.length > 0 && result.model.provider !== 'none', 'live result needs a real model id/provider');
    add('liveMetadata', Boolean(result?.live && result.live.recordedBy && result.live.recordedAt && result.live.model && result.live.promptSha256), 'live result needs live.{recordedBy,recordedAt,model,promptSha256}');
  }

  /* ---- integrity vs current files ---- */
  if (currentIntegrity) {
    for (const key of ['manifestSha256', 'corpusSha256', 'heldoutSha256', 'probesSha256', 'promptSha256', 'candidateManifestSha256', 'thresholdsSha256']) {
      const expected = currentIntegrity[key];
      const actual = key === 'corpusSha256' ? result?.integrity?.corpusSha256
        : key === 'heldoutSha256' ? result?.integrity?.heldoutSha256
          : key === 'probesSha256' ? result?.integrity?.probesSha256
            : key === 'promptSha256' ? result?.integrity?.promptSha256
              : result?.integrity?.[key];
      add(`integrity:${key}`, expected !== null && expected !== undefined && expected === actual, `result=${actual} current=${expected}（语料/提示词/阈值/候选已变更，需重跑 harness:nl）`);
    }
    add('integrity:candidateSnapshotSha256', result?.integrity?.candidateSnapshotSha256 === currentIntegrity.candidateSnapshotSha256, `result=${result?.integrity?.candidateSnapshotSha256} current=${currentIntegrity.candidateSnapshotSha256}`);
  }

  /* ---- recompute aggregates from per-item rows ---- */
  const rec = recomputeMetricsFromRows(result);
  const m = result?.metrics ?? {};
  for (const key of ['criticalFieldAccuracy', 'askWhenNeededRecall', 'wrongDefaultRate', 'invalidStarts', 'overAskingRate', 'autoStartRate']) {
    add(`recompute:${key}`, close(m[key], rec.metrics[key]), `stored=${m[key]} recomputed=${rec.metrics[key]}`);
  }
  add('recompute:criticalCorrect', result?.counts?.criticalCorrect === rec.criticalCorrect, `stored=${result?.counts?.criticalCorrect} recomputed=${rec.criticalCorrect}`);
  add('recompute:wrongDefaultSlots', result?.counts?.wrongDefaultSlots === rec.wrongDefaultSlots, `stored=${result?.counts?.wrongDefaultSlots} recomputed=${rec.wrongDefaultSlots}`);
  add('recompute:invalidStarts', result?.counts?.invalidStarts === rec.invalidStarts, `stored=${result?.counts?.invalidStarts} recomputed=${rec.invalidStarts}`);
  add('recompute:N', result?.counts?.N === rec.N, `stored=${result?.counts?.N} recomputed=${rec.N}`);
  add('recompute:shouldAsk', result?.counts?.shouldAsk === rec.shouldAsk, `stored=${result?.counts?.shouldAsk} recomputed=${rec.shouldAsk}`);
  add('recompute:complete', result?.counts?.complete === rec.complete, `stored=${result?.counts?.complete} recomputed=${rec.complete}`);

  /* ---- sample minimums ---- */
  if (thresholds?.nl?.heldout) {
    const min = thresholds.nl.heldout;
    add('sample:items', rec.N >= min.minItems, `held-out N=${rec.N} < ${min.minItems}`);
    add('sample:shouldAsk', rec.shouldAsk >= min.minShouldAsk, `held-out shouldAsk=${rec.shouldAsk} < ${min.minShouldAsk}`);
    add('sample:complete', rec.complete >= min.minComplete, `held-out complete=${rec.complete} < ${min.minComplete}`);
    add('sample:probes', Array.isArray(result?.probeRows) && result.probeRows.length > 0, 'must-not-start probes missing (invalidStarts would not be auditable)');
  }

  /* ---- threshold gates (recomputed, must match stored) ---- */
  let recomputedGates = [];
  if (thresholds?.nl?.gates) {
    recomputedGates = evaluateGates(m, thresholds.nl.gates);
    const listed = Array.isArray(result?.gates) ? result.gates : [];
    for (const g of recomputedGates) {
      const storedGate = listed.find((x) => x.metric === g.metric);
      add(`gate:${g.metric}`, storedGate && storedGate.pass === g.pass, `stored=${storedGate?.pass} recomputed=${g.pass} observed=${g.observed} ${g.op} ${g.threshold}`);
      if (!g.pass) failures.push(`gate failed: ${g.metric} observed=${g.observed} ${g.op} ${g.threshold}`);
    }
    const failed = failedGateNames(recomputedGates);
    add('gate:failuresList', JSON.stringify([...(result?.failures ?? [])].sort()) === JSON.stringify([...failed].sort()), `stored failures=${JSON.stringify(result?.failures)} recomputed=${JSON.stringify(failed)}`);
  }

  /* ---- negative controls ---- */
  const nc = result?.negativeControls;
  add('negControls:present', Boolean(nc && Array.isArray(nc.strategies) && nc.strategies.length === 3), 'negative control results missing');
  if (nc && Array.isArray(nc.strategies)) {
    const expectedIds = thresholds?.nl?.negativeControls ? Object.keys(thresholds.nl.negativeControls) : ['always-ask', 'always-start', 'default-everything'];
    for (const id of expectedIds) {
      const c = nc.strategies.find((x) => x.id === id);
      add(`negControl:${id}:present`, Boolean(c), `${id} missing`);
      if (!c) continue;
      add(`negControl:${id}:failedAsExpected`, c.failedAsExpected === true && c.verdict === 'fail-as-expected', `verdict=${c.verdict} failedGates=${JSON.stringify(c.failedGates)}`);
      add(`negControl:${id}:failedGates`, Array.isArray(c.failedGates) && c.failedGates.length > 0, 'no gate failed for degenerate strategy → gate design is gameable');
      const expected = thresholds?.nl?.negativeControls?.[id]?.mustFailGates ?? [];
      for (const g of expected) add(`negControl:${id}:mustFail:${g}`, (c.failedGates ?? []).includes(g), `expected ${id} to fail ${g}; failed=${JSON.stringify(c.failedGates)}`);
    }
    add('negControls:allFailedAsExpected', nc.allFailedAsExpected === true, 'allFailedAsExpected must be true');
  }

  /* ---- baseline ---- */
  let baselineCheck = { status: 'absent', checked: false, failures: [] };
  if (baseline && baseline.status === 'frozen') {
    baselineCheck = relativeBaselineCheck(rec.metrics, baseline, thresholds);
    add('baseline:relative', baselineCheck.failures.length === 0, baselineCheck.failures.join('; '));
  }
  // NOTE: a stored result records the baseline status observed at generation time
  // (e.g. checked=true once the baseline is frozen) but the authoritative relative
  // check is re-run here against the frozen baseline supplied by the caller
  // (release-gate always supplies it and separately requires it to be frozen and
  // hash-matched to the result file).

  /* ---- fresh replay cross-check (release gate) ---- */
  if (fresh) {
    const freshMetrics = fresh.metrics ?? {};
    for (const key of ['criticalFieldAccuracy', 'askWhenNeededRecall', 'wrongDefaultRate', 'invalidStarts', 'overAskingRate', 'autoStartRate']) {
      add(`fresh:${key}`, close(m[key], freshMetrics[key]), `stored=${m[key]} fresh-replay=${freshMetrics[key]}（结果过期，需重跑）`);
    }
    add('fresh:verdict', result?.verdict === fresh.verdict, `stored=${result?.verdict} fresh=${fresh.verdict}`);
    add('fresh:negControls', JSON.stringify((result?.negativeControls?.strategies ?? []).map((c) => [c.id, c.failedGates, c.failedAsExpected])) === JSON.stringify((fresh.negativeControls?.strategies ?? []).map((c) => [c.id, c.failedGates, c.failedAsExpected])), 'negative-control results differ from a fresh replay');
    add('fresh:counts', JSON.stringify(result?.counts) === JSON.stringify(fresh.counts), 'counts differ from a fresh replay');
  }

  /* ---- verdict consistency ---- */
  const computedPass = recomputedGates.every((g) => g.pass)
    && rec.N >= (thresholds?.nl?.heldout?.minItems ?? 0)
    && rec.shouldAsk >= (thresholds?.nl?.heldout?.minShouldAsk ?? 0)
    && rec.complete >= (thresholds?.nl?.heldout?.minComplete ?? 0)
    && nc?.allFailedAsExpected === true
    && (baselineCheck.failures?.length ?? 0) === 0
    && (baselineCheck.status !== 'regressed');
  add('verdict:pass', result?.verdict === 'pass', `verdict=${result?.verdict}`);
  add('verdict:consistent', result?.verdict === (computedPass ? 'pass' : 'fail'), `stored=${result?.verdict} computed=${computedPass ? 'pass' : 'fail'}`);

  const ok = failures.length === 0;
  return {
    ok,
    verdict: computedPass && ok ? 'pass' : 'fail',
    failures: [...new Set(failures)],
    checks,
    computed: { metrics: rec.metrics, counts: rec, gates: recomputedGates, baseline: baselineCheck },
    evidenceClass: result?.evidenceClass ?? null,
    mode: result?.mode ?? null,
  };
}

/** Convenience file wrapper used by release-gate/scripts. */
export function verifyNlFile({ root, resultPath }) {
  const thresholds = JSON.parse(fs.readFileSync(path.join(root, 'harness', 'thresholds.v0.2.0.json'), 'utf8'));
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  const baselinePath = path.join(root, 'harness', 'baselines', `nl.v${thresholds.version}.json`);
  const baseline = readIfExists(baselinePath);
  const currentIntegrity = computeCurrentNlIntegrity(root);
  return { result, thresholds, baseline, baselinePath, currentIntegrity };
}
