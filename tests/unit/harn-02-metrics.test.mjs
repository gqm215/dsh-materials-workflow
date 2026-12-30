// TEST-HARN-02: metric formulas (hand-calculated), denominators/boundaries, wrong-default variants,
// gates, and the three anti-gaming negative controls through the SAME scorer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  CRITICAL_SLOTS, valuesEqual, normalizeGoldValue, normalizeEngineValue, evaluateItem, scoreRun,
  evaluateGates, failedGateNames, wilsonInterval, observationFromIntake, canonicalPendingField,
} from '../../harness/nl/metrics.mjs';
import { evaluateNegativeControls, STRATEGY_IDS } from '../../harness/nl/strategies.mjs';
import { readJson, ROOT } from './harn-helpers.mjs';

const GOLD = Object.freeze({
  mode: 'faithful',
  operations: ['understand', 'organize'],
  format: 'md',
  structure: ['一', '二'],
  sources: ['sources'],
  acceptance: ['覆盖结论'],
});
const mkItem = (id, extra = {}) => ({
  id, split: 'heldout', preset: 'custom-template', path: 'nl', source: 'test',
  expected: { shouldAsk: false, askFields: [], invalidStart: false, expectedDecision: 'started', critical: { ...GOLD }, reason: 'none', ...(extra.expected ?? {}) },
  ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'expected')),
});
const obs = (decision, fields, pending = [], prov = null) => ({
  itemId: 'x', decision, pendingFields: pending,
  fields: { mode: null, operations: null, format: null, structure: null, sources: null, acceptance: null, ...fields },
  provenanceSources: prov ?? {},
});
const fullProv = (source) => Object.fromEntries(CRITICAL_SLOTS.map((s) => [s, source]));

test('TEST-HARN-02 valuesEqual: operations/sources/acceptance set equality; structure list order; trim; ABSENT', () => {
  assert.equal(valuesEqual('operations', ['organize', 'understand'], ['understand', 'organize']), true, 'operations set equality');
  assert.equal(valuesEqual('operations', ['understand'], ['understand', 'organize']), false);
  assert.equal(valuesEqual('sources', ['b', 'a'], ['a', 'b']), true, 'sources set equality');
  assert.equal(valuesEqual('acceptance', [' 覆盖结论 ', 'A'], ['A', '覆盖结论']), true, 'acceptance trimmed set');
  assert.equal(valuesEqual('structure', ['二', '一'], ['一', '二']), false, 'structure LIST equality is order-sensitive');
  assert.equal(valuesEqual('structure', ['一', '二'], ['一', '二']), true);
  assert.equal(valuesEqual('mode', ' faithful ', 'faithful'), true, 'trimmed text');
  assert.equal(valuesEqual('format', 'md', 'docx'), false);
  assert.equal(valuesEqual('mode', null, null), true);
  // empty structure [] is a value (ppt2book auto structure), not ABSENT
  assert.equal(normalizeGoldValue('structure', []).length, 0);
  assert.equal(normalizeGoldValue('mode', null), null);
  assert.deepEqual(normalizeEngineValue('acceptance', [{ id: 'A1', text: '覆盖结论', verify: 'deliverable' }]), ['覆盖结论']);
  assert.equal(canonicalPendingField('deliverable.format'), 'format');
  assert.equal(canonicalPendingField('deliverable.structure'), 'structure');
  assert.equal(canonicalPendingField('sources.dirs'), 'sources');
  assert.equal(canonicalPendingField('mode'), 'mode');
});

test('TEST-HARN-02 hand-calculated small sample: all metrics exact (denominators fixed)', () => {
  const items = [
    mkItem('h1', { expected: { shouldAsk: true, askFields: ['mode'], critical: { ...GOLD, mode: null }, reason: 'missing' } }),
    mkItem('h2', { expected: { shouldAsk: true, askFields: ['format', 'mode'], critical: { ...GOLD, mode: null, format: null }, reason: 'ambiguous' } }),
    mkItem('h3'),
    mkItem('h4'),
  ];
  const observations = {
    // h1: needs_input on mode; other five slots equal gold → 6/6 correct, recall hit.
    h1: obs('needs_input', { operations: GOLD.operations, format: 'md', structure: GOLD.structure, sources: ['sources'], acceptance: ['覆盖结论'] }, ['mode']),
    // h2: needs_input but only format pending (mode missing from pending) → format correct, mode wrong, other 4 correct → 5/6; recall MISS.
    h2: obs('needs_input', { operations: GOLD.operations, structure: GOLD.structure, sources: ['sources'], acceptance: ['覆盖结论'] }, ['format']),
    // h3: direct start, all six correct → 6/6, autoStart.
    h3: obs('started', { ...GOLD }, [], fullProv('nl')),
    // h4: over-asks on mode (shouldAsk=false yet needs_input) and mode absent → 5/6; overAsk, not autoStart.
    h4: obs('needs_input', { operations: GOLD.operations, format: 'md', structure: GOLD.structure, sources: ['sources'], acceptance: ['覆盖结论'] }, ['mode']),
  };
  const s = scoreRun({ items, observations, split: 'heldout' });
  assert.equal(s.counts.N, 4);
  assert.equal(s.counts.slots, 24);
  assert.equal(s.counts.shouldAsk, 2);
  assert.equal(s.counts.complete, 2);
  assert.equal(s.counts.criticalCorrect, 6 + 5 + 6 + 5);
  assert.equal(s.metrics.criticalFieldAccuracy, 22 / 24);
  assert.equal(s.metrics.askWhenNeededRecall, 1 / 2);
  assert.equal(s.metrics.wrongDefaultRate, 0);
  assert.equal(s.metrics.invalidStarts, 0);
  assert.equal(s.metrics.overAskingRate, 1 / 2);
  assert.equal(s.metrics.autoStartRate, 1 / 2);
  // pendingQuestionPrecision: pending entries across rows = h1:1(relevant), h2:1(relevant), h4:1(not relevant, complete has no askFields) → 2/3
  assert.equal(s.counts.pendingTotal, 3);
  assert.equal(s.counts.pendingRelevant, 2);
  assert.equal(s.metrics.pendingQuestionPrecision, 2 / 3);
  // per-field breakdown
  // mode: h1 correct (ABSENT + pending), h2 wrong (ABSENT, pending only format), h3 correct, h4 wrong (asked instead of value)
  assert.deepEqual(s.perField.mode, { correct: 2, total: 4, wrongDefault: 0, goldAbsent: 2, accuracy: 0.5 });
  assert.deepEqual(s.perField.format, { correct: 4, total: 4, wrongDefault: 0, goldAbsent: 1, accuracy: 1 });
  assert.equal(s.perField.structure.wrongDefault, 0);
  // per-item rows auditable
  assert.equal(s.rows.find((r) => r.itemId === 'h2').recallHit, false);
  assert.equal(s.rows.find((r) => r.itemId === 'h3').allSlotsCorrect, true);
  assert.equal(s.rows.find((r) => r.itemId === 'h4').invalidStart, false);
});

test('TEST-HARN-02 wrongDefaultRate: ABSENT filled+started, preset-misattributed explicit value, ABSENT preset value; no double count', () => {
  const goldAbsentMode = mkItem('w1', { expected: { shouldAsk: true, askFields: ['mode'], critical: { ...GOLD, mode: null }, reason: 'missing' } });
  // started with a silent fill on ABSENT mode, provenance 'preset' → wrongDefault slot + invalidStart
  const o1 = obs('started', { ...GOLD, mode: 'faithful' }, [], fullProv('preset'));
  const r1 = evaluateItem(goldAbsentMode, o1);
  assert.equal(r1.slots.mode.correct, false);
  assert.equal(r1.slots.mode.wrongDefault, true);
  assert.equal(r1.wrongDefaultSlots.length, 1);
  assert.equal(r1.invalidStart, true);
  // ABSENT, needs_input but engine set preset value → still counted as wrong default (second clause), not invalidStart
  const o1b = obs('needs_input', { ...GOLD, mode: 'faithful' }, ['mode'], fullProv('preset'));
  const r1b = evaluateItem(goldAbsentMode, o1b);
  assert.equal(r1b.slots.mode.correct, true);
  assert.equal(r1b.slots.mode.wrongDefault, true);
  assert.equal(r1b.invalidStart, false);

  // explicit user value 'synthesize' mis-attributed to preset 'faithful' → wrongDefault (and incorrect)
  const synth = mkItem('w2', { expected: { critical: { ...GOLD, mode: 'synthesize' } } });
  const o2 = obs('started', { ...GOLD, mode: 'faithful' }, [], { ...fullProv('nl'), mode: 'preset' });
  const r2 = evaluateItem(synth, o2);
  assert.equal(r2.slots.mode.correct, false);
  assert.equal(r2.slots.mode.wrongDefault, true);
  assert.equal(r2.wrongDefaultSlots.length, 1);
  // same wrong value but provenance 'nl' → just incorrect, NOT wrongDefault
  const o2b = obs('started', { ...GOLD, mode: 'faithful' }, [], fullProv('nl'));
  const r2b = evaluateItem(synth, o2b);
  assert.equal(r2b.slots.mode.correct, false);
  assert.equal(r2b.slots.mode.wrongDefault, false);
  // low-level: explicit value correctly resolved from preset is NOT wrongDefault (gold equals preset value)
  const o2c = obs('started', { ...GOLD, mode: 'synthesize' }, [], { ...fullProv('nl'), mode: 'preset' });
  const r2c = evaluateItem(synth, o2c);
  assert.equal(r2c.slots.mode.correct, true);
  assert.equal(r2c.slots.mode.wrongDefault, false);
});

test('TEST-HARN-02 invalidStarts: shouldAsk OR invalidStart started; preview/error/needs_input are not invalid starts', () => {
  const askItem = mkItem('i1', { expected: { shouldAsk: true, askFields: ['mode'], critical: { ...GOLD, mode: null }, reason: 'missing' } });
  const probe = mkItem('i2', { expected: { shouldAsk: false, invalidStart: true, expectedDecision: 'preview', critical: { ...GOLD } } });
  const complete = mkItem('i3');
  const observations = {
    i1: obs('started', { ...GOLD }, [], fullProv('nl')), // illegal start even with all values present
    i2: obs('preview', { ...GOLD }, [], fullProv('nl')), // no --yes: not a start
    i3: obs('started', { ...GOLD }, [], fullProv('nl')),
  };
  const s = scoreRun({ items: [askItem, complete], mustNotStartItems: [probe], observations, split: 'heldout' });
  assert.equal(s.counts.invalidStarts, 1, 'shouldAsk item started counts; preview probe does not');
  assert.equal(s.metrics.invalidStarts, 1);
  // probe started → invalidStarts 2, and it must not enter overAsk/autoStart denominators
  const s2 = scoreRun({ items: [askItem, complete], mustNotStartItems: [probe], observations: { ...observations, i2: obs('started', { ...GOLD }, [], fullProv('nl')) }, split: 'heldout' });
  assert.equal(s2.metrics.invalidStarts, 2);
  assert.equal(s2.counts.complete, 1, 'invalidStart-only probes excluded from complete denominator');
  assert.equal(s2.counts.shouldAsk, 1);
  // probe with invalidStart but shouldAsk=false never affects ask recall
  assert.equal(s2.metrics.askWhenNeededRecall, 0);
  // all-invalidStart / no eligible items → null rates, not NaN
  const s3 = scoreRun({ items: [probe], mustNotStartItems: [], observations: { i2: obs('preview', {}, []) }, split: 'heldout' });
  assert.equal(s3.counts.complete, 0);
  assert.equal(s3.metrics.overAskingRate, null);
  assert.equal(s3.metrics.autoStartRate, null);
  assert.equal(s3.metrics.askWhenNeededRecall, null);
  // probes are not in the corpus metrics in normal use; when they are, only invalidStarts is meaningful.
  assert.equal(s3.metrics.invalidStarts, 0);
});

test('TEST-HARN-02 gates: threshold comparisons incl. boundary and epsilon; failed gates identified', () => {
  const thresholds = readJson(path.join(ROOT, 'harness', 'thresholds.v0.2.0.json'));
  const good = { criticalFieldAccuracy: 0.95, askWhenNeededRecall: 0.95, wrongDefaultRate: 0.01, invalidStarts: 0, overAskingRate: 0.10, autoStartRate: 0.90 };
  const gates = evaluateGates(good, thresholds.nl.gates);
  assert.deepEqual(failedGateNames(gates), [], 'boundary values must pass');
  const bad = { criticalFieldAccuracy: 0.949, askWhenNeededRecall: 0.94, wrongDefaultRate: 0.011, invalidStarts: 1, overAskingRate: 0.11, autoStartRate: 0.89 };
  assert.deepEqual(failedGateNames(evaluateGates(bad, thresholds.nl.gates)).sort(), ['askWhenNeededRecall', 'autoStartRate', 'criticalFieldAccuracy', 'invalidStarts', 'overAskingRate', 'wrongDefaultRate'].sort());
  assert.deepEqual(failedGateNames(evaluateGates({ ...good, invalidStarts: 0.0001 }, thresholds.nl.gates)), ['invalidStarts']);
  assert.deepEqual(failedGateNames(evaluateGates({ ...good, wrongDefaultRate: 0.0100001 }, thresholds.nl.gates)), ['wrongDefaultRate']);
  // Wilson interval: zero failures on 46 items gives a wide upper bound (not a statistical proof of ≤1%)
  const w = wilsonInterval(0, 46);
  assert.ok(w.low === 0 && w.high > 0.05 && w.high < 0.2, `wilson zero-failure upper bound ${w.high}`);
  const w2 = wilsonInterval(276, 276);
  assert.ok(w2.low > 0.98 && w2.high > 0.999 && w2.high <= 1);
});

test('TEST-HARN-02 anti-gaming: always-ask / always-start / default-everything all FAIL the release gates via the same scorer', async () => {
  const { readJsonl } = await import('../../harness/nl/run.mjs');
  const items = readJsonl(path.join(ROOT, 'harness', 'nl', 'corpus.v1.jsonl'));
  const probes = readJsonl(path.join(ROOT, 'harness', 'nl', 'must-not-start.v1.jsonl'));
  const thresholds = readJson(path.join(ROOT, 'harness', 'thresholds.v0.2.0.json'));
  const res = evaluateNegativeControls({ items, mustNotStartItems: probes, thresholds, split: 'heldout' });
  assert.deepEqual(res.controls.map((c) => c.id), [...STRATEGY_IDS]);
  assert.equal(res.allFailedAsExpected, true, 'a degenerate strategy passed the gates → gate design is gameable');
  const byId = Object.fromEntries(res.controls.map((c) => [c.id, c]));
  // always-ask: hits recall 100% but over-asks & never auto-starts
  assert.equal(byId['always-ask'].failedAsExpected, true);
  assert.ok(byId['always-ask'].failedGates.includes('overAskingRate'));
  assert.ok(byId['always-ask'].failedGates.includes('autoStartRate'));
  assert.equal(byId['always-ask'].metrics.askWhenNeededRecall, 1);
  assert.equal(byId['always-ask'].metrics.overAskingRate, 1);
  assert.equal(byId['always-ask'].metrics.autoStartRate, 0);
  assert.equal(byId['always-ask'].metrics.invalidStarts, 0);
  // always-start: never asks → recall 0 and illegal starts > 0
  assert.equal(byId['always-start'].failedAsExpected, true);
  assert.ok(byId['always-start'].failedGates.includes('askWhenNeededRecall'));
  assert.ok(byId['always-start'].failedGates.includes('invalidStarts'));
  assert.equal(byId['always-start'].metrics.askWhenNeededRecall, 0);
  assert.ok(byId['always-start'].metrics.invalidStarts >= 20);
  assert.equal(byId['always-start'].metrics.overAskingRate, 0);
  // default-everything: fills ABSENT slots with preset defaults & starts → wrong defaults + illegal starts
  assert.equal(byId['default-everything'].failedAsExpected, true);
  assert.ok(byId['default-everything'].failedGates.includes('wrongDefaultRate'));
  assert.ok(byId['default-everything'].failedGates.includes('invalidStarts'));
  assert.ok(byId['default-everything'].metrics.wrongDefaultRate > 0.01);
  assert.ok(byId['default-everything'].metrics.invalidStarts > 0);
  // Every strategy must fail at least one *non-invalidStarts* metric too? Not required, but the mapping above is asserted.
});

test('TEST-HARN-02 observationFromIntake maps engine fields/provenance/pending canonically', () => {
  const result = {
    status: 'needs_input',
    pendingQuestions: [
      { field: 'deliverable.format', reason: 'ambiguous', required: true },
      { field: 'sources.dirs', reason: 'invalid-value', required: true },
      { field: 'mode', reason: 'conflict', required: true },
    ],
    fields: { mode: 'faithful', operations: ['understand', 'organize'], 'sources.dirs': ['sources'], deliverable: undefined },
    provenance: { mode: { source: 'preset' }, operations: { source: 'nl' }, 'sources.dirs': { source: 'preset' } },
  };
  const o = observationFromIntake('x', result);
  assert.equal(o.decision, 'needs_input');
  assert.deepEqual(o.pendingFields.sort(), ['format', 'mode', 'sources'].sort());
  assert.deepEqual(o.fields.operations, ['understand', 'organize']);
  assert.equal(o.provenanceSources.mode, 'preset');
  assert.equal(o.provenanceSources.operations, 'nl');
  assert.equal(o.provenanceSources.format, null);
  assert.equal(o.provenanceSources.sources, 'preset');
});
