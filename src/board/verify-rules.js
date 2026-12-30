/**
 * Verification-report rule helpers used by `src/run/verify.js` (spec §6.7.2).
 * Kept in a separate module so the runtime verify file only needs thin calls
 * (minimizes merge conflicts with runtime-core; task-23 / PR-07b).
 */

/**
 * Domain → acceptable `scope.checked` counter keys. The §6.7.2 report example
 * uses counters like `claims`/`keyClaims`/`units`/`acceptance`/`sections`/
 * `files` while `domains` uses claims/coverage/traceability/citations/
 * clean-deliverable/source-integrity/rubric. An explicit zero for the domain's
 * own counter always fails the vacuous rule.
 */
export const DOMAIN_CHECK_KEYS = Object.freeze({
  claims: ['claims', 'keyClaims', 'key_claims'],
  coverage: ['coverage', 'units', 'unitVerdicts'],
  traceability: ['traceability', 'acceptance', 'sections'],
  citations: ['citations', 'citationVerdicts', 'files'],
  'clean-deliverable': ['clean-deliverable', 'cleanVerdict', 'clean', 'files'],
  'source-integrity': ['source-integrity', 'files', 'hashes', 'sources'],
  rubric: ['rubric', 'scores'],
});

/**
 * True when `scope.checked` evidences at least one check for `domain`.
 * An explicit `checked[domain] === 0` fails (vacuous), even if alternative
 * counters are positive.
 */
export function domainCounterSatisfied(checked, domain) {
  if (!checked || typeof checked !== 'object') return false;
  if (Object.hasOwn(checked, domain)) return Number(checked[domain]) > 0;
  return (DOMAIN_CHECK_KEYS[domain] ?? []).some((k) => Number(checked[k]) > 0);
}

/** Human-readable list of accepted counter keys for the vacuous error message. */
export function domainCounterKeys(domain) {
  return [domain, ...(DOMAIN_CHECK_KEYS[domain] ?? [])];
}

/**
 * Structural counter consistency (engine checks structure only):
 *  - traceability domain: `scope.checked.acceptance` must equal the requirement
 *    acceptance count when both are present;
 *  - coverage domain: `scope.checked.units` must be >0.
 * Returns `[{code, message, ref?, messageArgs}]` (push-ready failures).
 */
export function scopeCounterIssues({ scope, domains = [], requirement = null } = {}) {
  const out = [];
  if (!scope || typeof scope !== 'object' || !scope.checked || typeof scope.checked !== 'object') return out;
  if (domains.includes('traceability') && requirement) {
    const accTotal = (requirement.acceptance ?? []).length;
    if (Number.isFinite(Number(scope.checked.acceptance)) && Number(scope.checked.acceptance) !== accTotal && accTotal > 0) {
      out.push({ code: 'VERIFY_SCOPE_MISMATCH', message: `scope.checked.acceptance=${scope.checked.acceptance} 与需求验收项数 ${accTotal} 不一致`, ref: 'acceptance' });
    }
  }
  if (domains.includes('coverage') && Number.isFinite(Number(scope.checked.units)) && Number(scope.checked.units) <= 0) {
    out.push({ code: 'VACUOUS_VERIFICATION', message: 'coverage 域的 scope.checked.units 必须 >0', ref: 'units' });
  }
  return out;
}

export default { DOMAIN_CHECK_KEYS, domainCounterSatisfied, domainCounterKeys, scopeCounterIssues };
