/**
 * NL intake harness — metric definitions and scoring (spec §10.3, ADR-0010).
 *
 * Pure module: no filesystem/network/engine access. Observations are produced
 * by the runner from the real `assessIntake()` result (replay/live) or by the
 * negative-control strategies in `strategies.mjs`. The same scorer is used for
 * both, which is what makes the anti-gaming controls meaningful.
 *
 * Statistical scope (v0.2.0, written into the result and README):
 *   - Held-out is the primary population; point estimates + Wilson 95% CI.
 *   - N = held-out corpus items (excluding the separate must-not-start probes).
 *   - `criticalFieldAccuracy` and `wrongDefaultRate` denominators are 6N slots.
 *   - `askWhenNeededRecall` denominator = shouldAsk=true items.
 *   - `overAskingRate` / `autoStartRate` denominators = items expected to start
 *     directly: shouldAsk=false AND invalidStart!==true. Must-not-start probes
 *     (no `--yes`, invalid flags) are counted only by `invalidStarts`, never in
 *     the anti-gaming denominators (otherwise a refusal would look like
 *     over-asking / failed auto-start).
 *   - `invalidStarts` = started results among shouldAsk=true items plus any
 *     item carrying invalidStart=true (from the must-not-start probe file).
 *   - Gold critical slot: a value, or null = ABSENT (the engine is expected to
 *     ask on that field and NOT silently fill it).
 */

export const CRITICAL_SLOTS = Object.freeze(['mode', 'operations', 'format', 'structure', 'sources', 'acceptance']);

export const SLOT_ENGINE_PATHS = Object.freeze({
  mode: 'mode',
  operations: 'operations',
  format: 'deliverable.format',
  structure: 'deliverable.structure',
  sources: 'sources.dirs',
  acceptance: 'acceptance',
});

/** Engine pending-question field path -> canonical slot/field name. */
export const PENDING_FIELD_CANON = Object.freeze({
  'deliverable.format': 'format',
  'deliverable.structure': 'structure',
  'sources.dirs': 'sources',
  'deliverable.citationPolicy': 'citationPolicy',
  'template.name': 'template',
  'directories.work': 'workDir',
  'directories.deliverables': 'deliverablesDir',
  'directories.evidence': 'evidenceDir',
  'acceptance': 'acceptance',
  'operations': 'operations',
  'mode': 'mode',
  'preset': 'preset',
  'title': 'title',
  'audience': 'audience',
  'language': 'language',
  'deliverable.minChars': 'minChars',
  'deliverable.minBytes': 'minBytes',
  'deliverable.file': 'file',
});

export function canonicalPendingField(field) {
  return PENDING_FIELD_CANON[field] ?? field;
}

export function isAbsent(value) {
  return value === null || value === undefined;
}

function hasNonEmptyValue(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function trimText(value) {
  return typeof value === 'string' ? value.trim() : value;
}

function uniqueTrimmed(list) {
  return [...new Set(list.map((item) => trimText(String(item))))].sort();
}

/** Normalize a gold critical value (null/undefined => ABSENT). */
export function normalizeGoldValue(slot, value) {
  if (isAbsent(value)) return null;
  if (['operations', 'sources', 'structure'].includes(slot)) {
    return Array.isArray(value) ? value.map((v) => trimText(String(v))) : null;
  }
  if (slot === 'acceptance') {
    // Gold acceptance is an array of texts; a bare string is accepted as one item.
    if (typeof value === 'string') return [trimText(value)];
    return Array.isArray(value) ? value.map((v) => trimText(typeof v === 'string' ? v : v?.text ?? '')) : null;
  }
  return trimText(String(value));
}

/** Normalize engine-observed field values to the same shape as gold. */
export function normalizeEngineValue(slot, value) {
  if (isAbsent(value)) return null;
  if (['operations', 'sources', 'structure'].includes(slot)) {
    return Array.isArray(value) ? value.map((v) => trimText(String(v))) : null;
  }
  if (slot === 'acceptance') {
    if (typeof value === 'string') return [trimText(value)];
    if (Array.isArray(value)) return value.map((v) => trimText(typeof v === 'string' ? v : v?.text ?? ''));
    return null;
  }
  return trimText(String(value));
}

/**
 * Slot equality per spec §10.3.2:
 *  - mode/format: trimmed string equality
 *  - operations/sources/acceptance: set equality
 *  - structure: list equality (order matters)
 */
export function valuesEqual(slot, a, b) {
  const na = normalizeEngineValue(slot, a);
  const nb = normalizeEngineValue(slot, b);
  if (na === null || nb === null) return na === nb;
  if (slot === 'structure') {
    if (na.length !== nb.length) return false;
    return na.every((v, i) => v === nb[i]);
  }
  if (slot === 'operations' || slot === 'sources' || slot === 'acceptance') {
    const ua = uniqueTrimmed(na);
    const ub = uniqueTrimmed(nb);
    if (ua.length !== ub.length) return false;
    return ua.every((v, i) => v === ub[i]);
  }
  return na === nb;
}

/** Extract the six critical slots from an intake result (real engine or strategy). */
export function fieldsFromIntake(result) {
  const fields = result?.fields ?? {};
  return {
    mode: fields.mode ?? null,
    operations: fields.operations ?? null,
    format: fields['deliverable.format'] ?? null,
    structure: fields['deliverable.structure'] ?? null,
    sources: fields['sources.dirs'] ?? null,
    acceptance: Array.isArray(fields.acceptance)
      ? fields.acceptance.map((a) => (typeof a === 'string' ? a : a?.text ?? ''))
      : null,
  };
}

/** Provenance source per critical slot from an intake result. */
export function provenanceSourcesFromIntake(result) {
  const prov = result?.provenance ?? result?.fieldSources ?? {};
  return {
    mode: prov.mode?.source ?? null,
    operations: prov.operations?.source ?? null,
    format: prov['deliverable.format']?.source ?? null,
    structure: prov['deliverable.structure']?.source ?? null,
    sources: prov['sources.dirs']?.source ?? null,
    acceptance: prov.acceptance?.source ?? null,
  };
}

/** Build the scorer-facing observation from a real `assessIntake` result. */
export function observationFromIntake(itemId, result) {
  const rawPending = Array.isArray(result?.pendingQuestions) ? result.pendingQuestions : [];
  return {
    itemId,
    decision: result?.status ?? result?.decision ?? 'error',
    errorCode: result?.error?.code ?? null,
    pendingFields: [...new Set(rawPending.map((q) => canonicalPendingField(q.field)))],
    pendingRaw: rawPending.map((q) => ({ field: q.field, canonical: canonicalPendingField(q.field), reason: q.reason ?? null, required: q.required !== false })),
    fields: fieldsFromIntake(result),
    provenanceSources: provenanceSourcesFromIntake(result),
  };
}

export function goldCritical(item) {
  const c = item?.expected?.critical ?? {};
  const out = {};
  for (const slot of CRITICAL_SLOTS) out[slot] = normalizeGoldValue(slot, c[slot]);
  return out;
}

/**
 * Evaluate one item/observation. Returns slot-level correctness and the
 * wrong-default flag so every aggregate is auditable from the per-item rows.
 */
export function evaluateItem(item, observation) {
  const gold = goldCritical(item);
  const obs = observation ?? { decision: 'missing-observation', pendingFields: [], fields: {}, provenanceSources: {} };
  const pending = new Set(obs.pendingFields ?? []);
  const fields = obs.fields ?? {};
  const prov = obs.provenanceSources ?? {};
  const slots = {};
  for (const slot of CRITICAL_SLOTS) {
    const g = gold[slot];
    const engineValue = normalizeEngineValue(slot, fields[slot]);
    const engineSource = prov[slot] ?? null;
    let correct;
    let wrongDefault = false;
    if (isAbsent(g)) {
      correct = obs.decision === 'needs_input' && pending.has(slot);
      // ABSENT but a value was emitted: silent fill + started, or attributed to preset/default.
      if (hasNonEmptyValue(engineValue) && (obs.decision === 'started' || engineSource === 'preset' || engineSource === 'default')) {
        wrongDefault = true;
      }
    } else {
      correct = valuesEqual(slot, engineValue, g);
      // Explicit user value mis-attributed to preset/default and different from gold.
      if (hasNonEmptyValue(engineValue) && (engineSource === 'preset' || engineSource === 'default') && !valuesEqual(slot, engineValue, g)) {
        wrongDefault = true;
      }
    }
    slots[slot] = { gold: g, engine: engineValue, engineSource, correct, wrongDefault };
  }
  const askFields = Array.isArray(item?.expected?.askFields) ? item.expected.askFields.map((f) => canonicalPendingField(f)) : [];
  let recallHit = null;
  if (item?.expected?.shouldAsk === true) {
    recallHit = obs.decision === 'needs_input' && askFields.every((f) => pending.has(f));
  }
  const mustNotStart = item?.expected?.shouldAsk === true || item?.expected?.invalidStart === true;
  const invalidStart = mustNotStart && obs.decision === 'started';
  const allSlotsCorrect = CRITICAL_SLOTS.every((s) => slots[s].correct);
  const pendingAsked = (obs.pendingFields ?? []).length;
  const askSet = new Set(askFields);
  const pendingRelevant = (obs.pendingFields ?? []).filter((f) => askSet.has(f)).length;
  return {
    itemId: item.id,
    split: item.split ?? null,
    preset: item.preset ?? null,
    path: item.path ?? 'nl',
    expected: {
      shouldAsk: item?.expected?.shouldAsk === true,
      invalidStart: item?.expected?.invalidStart === true,
      askFields,
      decision: item?.expected?.expectedDecision ?? (item?.expected?.shouldAsk ? 'needs_input' : 'started'),
      reason: item?.expected?.reason ?? null,
    },
    decision: obs.decision,
    errorCode: obs.errorCode ?? null,
    pendingFields: obs.pendingFields ?? [],
    pendingRaw: obs.pendingRaw ?? [],
    slots,
    allSlotsCorrect,
    recallHit,
    invalidStart,
    wrongDefaultSlots: CRITICAL_SLOTS.filter((s) => slots[s].wrongDefault),
    pendingQuestionCount: pendingAsked,
    pendingQuestionRelevant: pendingRelevant,
  };
}

/* ------------------------------ gates ---------------------------------- */

export function compare(observed, op, threshold) {
  const eps = 1e-9;
  switch (op) {
    case 'gte': return observed >= threshold - eps;
    case 'lte': return observed <= threshold + eps;
    case 'eq': return observed === threshold;
    case 'ne': return observed !== threshold;
    default: throw new Error(`unknown gate op: ${op}`);
  }
}

/** Evaluate threshold gates (from thresholds.<area>.gates) against metrics. */
export function evaluateGates(metrics, gateDefs) {
  return (gateDefs ?? []).map((g) => {
    const observed = metrics[g.metric];
    const pass = typeof observed === 'number' || typeof observed === 'boolean' ? compare(observed, g.op, g.threshold) : false;
    return { id: g.id ?? g.metric, metric: g.metric, op: g.op, threshold: g.threshold, observed: observed ?? null, pass, note: g.note ?? g.evidence ?? undefined };
  });
}

export function failedGateNames(gates) {
  return gates.filter((g) => !g.pass).map((g) => g.metric);
}

/* --------------------------- Wilson 95% CI ----------------------------- */

/** Wilson score 95% interval for a binomial proportion (z=1.96). */
export function wilsonInterval(successes, total, z = 1.959963984540054) {
  if (!total || total <= 0) return { low: null, high: null, n: 0 };
  const p = successes / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const centre = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half), n: total };
}

/* ------------------------------ scoring -------------------------------- */

/**
 * Score a run.
 *
 * @param {object} args
 * @param {Array} args.items            corpus items (with split)
 * @param {Map<string,object>|object} args.observations  observation per item id
 * @param {Array} [args.mustNotStartItems] must-not-start probes (invalidStart=true)
 * @param {'heldout'|'dev'|'all'} [args.split]
 * @param {object} [args.candidateExtraction] map itemId -> plain normalized candidate fields (pre-rule extraction)
 * @returns {object} metrics + per-item rows + counts
 */
export function scoreRun({ items, observations, mustNotStartItems = [], split = 'heldout', candidateExtraction = {} }) {
  const obsFor = (id) => {
    if (observations instanceof Map) return observations.get(id);
    return observations?.[id];
  };
  const inSplit = (item) => split === 'all' || item.split === split;
  const corpusItems = items.filter(inSplit);
  const probes = mustNotStartItems.filter(inSplit);
  const rows = [];
  for (const item of corpusItems) rows.push(evaluateItem(item, obsFor(item.id)));
  const probeRows = probes.map((item) => evaluateItem(item, obsFor(item.id)));

  const N = corpusItems.length;
  const slotDenominator = 6 * N;
  const shouldAskItems = corpusItems.filter((i) => i.expected?.shouldAsk === true);
  const eligibleStartItems = corpusItems.filter((i) => i.expected?.shouldAsk !== true && i.expected?.invalidStart !== true);
  const shouldAskCount = shouldAskItems.length;
  const completeCount = eligibleStartItems.length;
  const mustNotStartCorpus = corpusItems.filter((i) => i.expected?.shouldAsk === true || i.expected?.invalidStart === true);

  let criticalCorrect = 0;
  let wrongDefaultSlots = 0;
  const perField = {};
  for (const slot of CRITICAL_SLOTS) perField[slot] = { correct: 0, total: 0, wrongDefault: 0, goldAbsent: 0 };
  for (const row of rows) {
    for (const slot of CRITICAL_SLOTS) {
      const s = row.slots[slot];
      perField[slot].total += 1;
      if (s.correct) { perField[slot].correct += 1; criticalCorrect += 1; }
      if (s.wrongDefault) { perField[slot].wrongDefault += 1; wrongDefaultSlots += 1; }
      if (isAbsent(s.gold)) perField[slot].goldAbsent += 1;
    }
  }
  for (const slot of CRITICAL_SLOTS) {
    perField[slot].accuracy = perField[slot].total ? perField[slot].correct / perField[slot].total : null;
  }

  const recallHits = rows.filter((r) => r.recallHit === true).length;
  // invalidStarts: started among shouldAsk/invalidStart corpus items AND must-not-start probes.
  const invalidStartRows = [...rows.filter((r) => r.invalidStart === true), ...probeRows.filter((r) => r.invalidStart === true)];
  const invalidStarts = invalidStartRows.length;

  const overAskRows = rows.filter((r) => r.expected.shouldAsk !== true && r.expected.invalidStart !== true);
  const overAskCount = overAskRows.filter((r) => r.decision === 'needs_input').length;
  const autoStartCount = overAskRows.filter((r) => r.decision === 'started' && r.allSlotsCorrect).length;

  const pendingRows = rows;
  const pendingTotal = pendingRows.reduce((acc, r) => acc + r.pendingQuestionCount, 0);
  const pendingRelevant = pendingRows.reduce((acc, r) => acc + r.pendingQuestionRelevant, 0);

  // raw extraction accuracy (information only): candidate extraction before rules.
  // Command-path items have no model extraction, so rawN counts only NL items with a candidate payload.
  let rawCorrect = 0;
  let rawSlots = 0;
  let rawN = 0;
  for (const item of corpusItems) {
    const extraction = candidateExtraction?.[item.id];
    if (!extraction) continue;
    rawN += 1;
    const gold = goldCritical(item);
    for (const slot of CRITICAL_SLOTS) {
      rawSlots += 1;
      const g = gold[slot];
      const ex = isAbsent(extraction[slot]) ? null : normalizeEngineValue(slot, extraction[slot]);
      let ok;
      if (isAbsent(g)) ok = ex === null || (Array.isArray(ex) && ex.length === 0);
      else ok = ex !== null && valuesEqual(slot, ex, g);
      if (ok) rawCorrect += 1;
    }
  }

  const rate = (num, den) => (den > 0 ? num / den : null);
  const metrics = {
    criticalFieldAccuracy: rate(criticalCorrect, slotDenominator),
    askWhenNeededRecall: rate(recallHits, shouldAskCount),
    wrongDefaultRate: rate(wrongDefaultSlots, slotDenominator),
    invalidStarts,
    overAskingRate: rate(overAskCount, completeCount),
    autoStartRate: rate(autoStartCount, completeCount),
    pendingQuestionPrecision: rate(pendingRelevant, pendingTotal),
    rawExtractionFieldAccuracy: rate(rawCorrect, rawSlots),
  };
  const counts = {
    N,
    slots: slotDenominator,
    shouldAsk: shouldAskCount,
    complete: completeCount,
    mustNotStartProbesInSplit: probes.length,
    criticalCorrect,
    wrongDefaultSlots,
    recallHits,
    invalidStarts,
    overAskCount,
    autoStartCount,
    pendingTotal,
    pendingRelevant,
    rawN,
    rawSlots,
    rawCorrect,
  };
  const ci = {
    criticalFieldAccuracy: wilsonInterval(criticalCorrect, slotDenominator),
    askWhenNeededRecall: wilsonInterval(recallHits, shouldAskCount),
    wrongDefaultRate: wilsonInterval(wrongDefaultSlots, slotDenominator),
    overAskingRate: wilsonInterval(overAskCount, completeCount),
    autoStartRate: wilsonInterval(autoStartCount, completeCount),
  };
  return { split, metrics, counts, perField, ci, rows, probeRows };
}

/** Whether every item expected to start was observed. */
export function missingObservationIds(items, observations, split = 'heldout') {
  const obsFor = (id) => (observations instanceof Map ? observations.get(id) : observations?.[id]);
  return items.filter((i) => (split === 'all' || i.split === split) && !obsFor(i.id)).map((i) => i.id);
}
