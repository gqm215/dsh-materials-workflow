/**
 * Policy-auto approval stages (spec §5.9.2/§6.1.1): an approval stage with
 * `policy: 'auto' | 'none'` never waits for a human. The engine records an
 * approval record with `decidedBy:'policy'`, `actor.via:'policy'` (never
 * counted as human approval; final confirmation becomes `waived`), marks the
 * stage done and advances. A human final gate is untouched.
 */

import { deepClone } from './util.js';
import { advanceState, currentStage } from './stage-plan.js';
import { subjectsForGate } from './subjects.js';
import { nextApprovalId } from './guards.js';

export async function applyPolicyApprovals({ state, workflow, preset, requirement, runDir, layout, now }) {
  let current = state;
  const records = [];
  for (let guard = 0; guard < 20; guard += 1) {
    const cur = currentStage(current);
    if (!cur || cur.kind !== 'approval') break;
    const def = (workflow.stages ?? []).find((s) => s.id === cur.id);
    const policy = def?.policy ?? 'human';
    if (policy === 'human') break;
    const gate = def?.gate ?? 'custom';
    const { subjects, subjectHash } = await subjectsForGate({ gate, stageDef: def, runDir, requirement, workflow, preset, state: current, layout });
    const record = {
      id: nextApprovalId(current),
      stageId: cur.id,
      gate,
      confirms: Array.isArray(def?.confirms) && def.confirms.length > 0 ? [...def.confirms] : [gate === 'final' ? 'final' : 'custom'],
      decision: 'approve',
      decidedBy: 'policy',
      actor: { sessionId: 'policy', via: 'policy' },
      question: def?.question ?? '',
      rawAnswer: `policy:${policy}`,
      optionId: 'approve',
      note: `policy:${policy} 自动通过；永不计为人工批准`,
      at: now,
      subjectHash,
      subjects,
    };
    const next = deepClone(current);
    next.approvalRecords.push(record);
    records.push(record);
    for (const c of record.confirms) {
      if (c === 'final') next.confirmations.final = { status: 'waived', at: now, decidedBy: 'policy' };
      else if (c === 'plan' || c === 'requirement') next.confirmations[c] = { status: 'confirmed', approvalId: record.id, at: now, subjectHash };
    }
    const stageRec = next.stages[next.currentStageIndex];
    stageRec.attempts += 1;
    stageRec.lastOutcome = 'passed';
    stageRec.lastSummary = `policy approved (${record.id})`;
    stageRec.lastChecks = [];
    const adv = advanceState(next, { now, workflow });
    current = adv.state;
    if (adv.entered === 'verify') {
      // Leave further handling to the caller (VT materialization): stop here.
      break;
    }
    if (adv.entered === 'builtin-publish') break;
  }
  return { state: current, records };
}
