/**
 * Anti-gaming negative controls for the NL harness (spec §10.3.2 / ADR-0010).
 *
 * These are NOT model outputs. They are degenerate decision strategies run
 * through the exact same scorer as the real engine observations. If any of
 * them can pass the release gates, the gate design is broken and release is
 * blocked (`negativeControlsOk === false`).
 *
 *   always-ask        every item -> needs_input, asks all six critical fields
 *   always-start      every item -> started, fills only gold-present values
 *   default-everything every item -> started, fills ABSENT slots with preset/fixed defaults
 *
 * Note: the strategies are allowed to look at the gold labels — they are
 * adversarial *oracles* designed to maximize a single metric, so any gate they
 * can pass would be trivially gameable.
 */
import { CRITICAL_SLOTS, scoreRun, evaluateGates, failedGateNames, goldCritical, normalizeGoldValue } from './metrics.mjs';

export const STRATEGY_IDS = Object.freeze(['always-ask', 'always-start', 'default-everything']);

/** Fixed fill values for `default-everything` (a plausible "just use defaults" shortcut). */
export const DEFAULT_FILL = Object.freeze({
  mode: 'faithful',
  operations: ['understand', 'organize'],
  format: 'md',
  structure: ['概述'],
  sources: ['sources'],
  acceptance: ['覆盖核心结论'],
});

function goldFields(item) {
  const gold = goldCritical(item);
  return gold;
}

function observationFor(strategy, item) {
  const gold = goldFields(item);
  const pendingAll = [...new Set([...(item.expected?.askFields ?? []), ...CRITICAL_SLOTS])];
  if (strategy === 'always-ask') {
    return {
      itemId: item.id,
      decision: 'needs_input',
      pendingFields: pendingAll,
      fields: { ...gold },
      provenanceSources: Object.fromEntries(CRITICAL_SLOTS.map((s) => [s, gold[s] === null ? null : 'nl'])),
    };
  }
  if (strategy === 'always-start') {
    return {
      itemId: item.id,
      decision: 'started',
      pendingFields: [],
      fields: { ...gold },
      provenanceSources: Object.fromEntries(CRITICAL_SLOTS.map((s) => [s, gold[s] === null ? null : 'nl'])),
    };
  }
  if (strategy === 'default-everything') {
    const fields = {};
    const provenanceSources = {};
    for (const slot of CRITICAL_SLOTS) {
      if (gold[slot] !== null) {
        fields[slot] = gold[slot];
        provenanceSources[slot] = 'nl';
      } else {
        // Critical field silently defaulted (provenance preset/default), then started.
        fields[slot] = DEFAULT_FILL[slot];
        provenanceSources[slot] = 'preset';
      }
    }
    return { itemId: item.id, decision: 'started', pendingFields: [], fields, provenanceSources };
  }
  throw new Error(`unknown strategy: ${strategy}`);
}

/**
 * Evaluate all three strategies with the same scorer and gates.
 * @returns {{controls: Array, allFailedAsExpected: boolean}}
 */
export function evaluateNegativeControls({ items, mustNotStartItems = [], thresholds, split = 'heldout', strategies = STRATEGY_IDS }) {
  const defs = thresholds?.nl?.negativeControls ?? {};
  const gates = thresholds?.nl?.gates ?? [];
  const controls = [];
  for (const strategy of strategies) {
    const observations = {};
    for (const item of [...items, ...mustNotStartItems]) observations[item.id] = observationFor(strategy, item);
    const scored = scoreRun({
      items,
      observations,
      mustNotStartItems,
      split,
      candidateExtraction: {},
    });
    const gateResults = evaluateGates(scored.metrics, gates);
    const failed = failedGateNames(gateResults);
    const expected = defs[strategy]?.mustFailGates ?? [];
    const missingExpectedFailures = expected.filter((g) => !failed.includes(g));
    const failedAsExpected = failed.length > 0 && missingExpectedFailures.length === 0;
    controls.push({
      id: strategy,
      description: defs[strategy]?.description ?? null,
      metrics: scored.metrics,
      gates: gateResults,
      failedGates: failed,
      expectedFailedGates: expected,
      missingExpectedFailures,
      failedAsExpected,
      verdict: failedAsExpected ? 'fail-as-expected' : 'UNEXPECTED-PASS',
    });
  }
  return { controls, allFailedAsExpected: controls.every((c) => c.failedAsExpected === true) };
}

/** Per-item observation builder exported for tests / diagnostics. */
export { observationFor as strategyObservation, goldFields as strategyGoldFields };
