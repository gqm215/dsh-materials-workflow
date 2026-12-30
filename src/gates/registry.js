/**
 * Internal check registry (spec §6.4.3): `defineCheck(type, fn)` is for this
 * package's built-in checks and unit tests only; it is never exposed to
 * data/commands (no arbitrary code execution through definitions).
 */

const registry = new Map();

export function defineCheck(type, fn) {
  if (typeof type !== 'string' || type.length === 0) throw new TypeError('defineCheck 需要非空 type');
  if (typeof fn !== 'function') throw new TypeError(`defineCheck(${type}) 需要函数`);
  registry.set(type, fn);
  return fn;
}

export function getCheck(type) {
  return registry.get(type) ?? null;
}

export function hasCheck(type) {
  return registry.has(type);
}

export function listChecks() {
  return [...registry.keys()];
}

/** Test-only: remove a check registration (used to assert unknown-type fail-closed). */
export function unregisterCheck(type) {
  return registry.delete(type);
}
