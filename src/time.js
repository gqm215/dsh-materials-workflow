/**
 * Time helpers with injectable clocks (spec §2.3 opts.clock, §3.1 time rules).
 *
 * All persisted timestamps are ISO-8601 UTC with millisecond precision
 * (`new Date().toISOString()`). State transitions never rewrite old times.
 *
 * A "clock" is `() => Date | number | string`; default is the system clock.
 * Tests can inject fixed/sequence clocks without monkey-patching globals.
 */

import { setTimeout as delay } from 'node:timers/promises';

/** ISO-8601 UTC timestamp with milliseconds, e.g. `2026-12-30T01:41:02.123Z`. */
export const ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Compact UTC day stamp used in automatic req-ids: `YYYYMMDD`. */
export const UTC_DAY_PATTERN = /^\d{8}$/;

/** Default system clock. */
export const systemClock = () => new Date();

/** Resolve a clock value (Date, epoch ms, ISO string, or clock function) to a Date. */
export function resolveDate(clock) {
  let value;
  if (clock === undefined || clock === null) value = new Date();
  else if (typeof clock === 'function') value = clock();
  else value = clock;
  let date;
  if (value instanceof Date) date = new Date(value.getTime());
  else if (typeof value === 'number' || typeof value === 'string') date = new Date(value);
  else throw new TypeError('clock must return a Date, epoch milliseconds, or an ISO string');
  if (Number.isNaN(date.getTime())) throw new TypeError('clock returned an invalid date');
  return date;
}

/** Current epoch milliseconds from an injectable clock. */
export function nowMs(clock) {
  const ms = resolveDate(clock).getTime();
  if (!Number.isFinite(ms)) throw new TypeError('clock returned an invalid date');
  return ms;
}

/** Current ISO-8601 UTC timestamp from an injectable clock. */
export function nowIso(clock) {
  return resolveDate(clock).toISOString();
}

/** `YYYYMMDD` in UTC for auto req-ids. */
export function utcDayStamp(clock) {
  return resolveDate(clock).toISOString().slice(0, 10).replace(/-/g, '');
}

/** True when `value` is a valid ISO-8601 UTC timestamp with milliseconds. */
export function isIsoUtc(value) {
  if (typeof value !== 'string' || !ISO_UTC_PATTERN.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

/** Parse an ISO timestamp into epoch ms; returns NaN when invalid. */
export function parseIso(value) {
  if (typeof value !== 'string') return Number.NaN;
  return Date.parse(value);
}

/** Format epoch ms/Date as ISO-8601 UTC. */
export function toIso(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('invalid time value');
  return date.toISOString();
}

/** Sleep for `ms` milliseconds (injectable replacement for tests). */
export function sleep(ms, options) {
  return delay(Math.max(0, Number(ms) || 0), undefined, options);
}

/** Fixed clock returning the same instant every call. */
export function fixedClock(value) {
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (Number.isNaN(ms)) throw new TypeError('invalid fixed clock value');
  return () => new Date(ms);
}

/**
 * Deterministic clock advancing by `stepMs` on each call (starts at `start`).
 * Useful for revision/timestamp assertions in tests.
 */
export function tickingClock(start, stepMs = 1000) {
  let current = start instanceof Date ? start.getTime() : new Date(start).getTime();
  return () => {
    const value = new Date(current);
    current += stepMs;
    return value;
  };
}
