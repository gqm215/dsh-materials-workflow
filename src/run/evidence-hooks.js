/**
 * Journal/commit evidence + idempotency hooks shared by every control-plane
 * transaction and by recovery roll-forward.
 */

import { buildEvidenceForState } from '../evidence/build.js';
import { applyJournalIdempotency } from './idempotency.js';

export function evidenceHooks({ workspace, runDir, layout, requirement, clock }) {
  return {
    async rebuildEvidence(state) {
      if (!layout) return;
      await buildEvidenceForState({ workspace, runDir, layout, state, requirement, seal: false, clock });
    },
    async sealEvidence(state) {
      if (!layout) return;
      await buildEvidenceForState({ workspace, runDir, layout, state, requirement, seal: true, clock });
    },
    async upsertIdempotency(state, journal) {
      await applyJournalIdempotency(runDir, journal);
    },
  };
}
