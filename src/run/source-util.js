/**
 * Path/glob helpers shared by source enumeration and gates. Re-exports the
 * matcher from util.js (kept separate so gates do not depend on run/util's
 * error imports).
 */

export { isIgnoredSourcePath, matchGlob, IGNORED_SOURCE_PATTERNS } from './util.js';

export function toPosixPath(value) {
  return String(value).replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}
