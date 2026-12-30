/**
 * `defineCheck` public surface (spec §6.4.3). Importing this module registers
 * all built-in checks; `evaluateChecks` imports it to guarantee registration.
 */

import { defineCheck, getCheck, hasCheck, listChecks, unregisterCheck } from './registry.js';
import './builtin/index.js';

export { defineCheck, getCheck, hasCheck, listChecks, unregisterCheck };
export { BUILTIN_CHECK_TYPES, CHECK_CATALOG, isKnownCheckType, getCatalogEntry, assertCheckTypeKnown } from './catalog.js';
