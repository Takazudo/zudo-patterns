import type { PerfTier } from './types.js';

/**
 * Tier boundaries for isolated_p75_ms (from the C2 audit spec).
 * low < 5 ms, medium < 12 ms, high >= 12 ms.
 */
const BOUNDARY_LOW_MEDIUM = 5;
const BOUNDARY_MEDIUM_HIGH = 12;

/**
 * Dead-band hysteresis factor. A raw-tier change is only accepted if the
 * measurement is at least 15% past the boundary on the new-tier side.
 * E.g. to cross low → medium the value must be >= 5 * 1.15 = 5.75 ms.
 */
const DEADBAND_FACTOR = 0.15;

/**
 * Number of consecutive history entries that must all land on the new tier
 * (each individually beyond the dead-band margin) before a tier change is accepted.
 */
const REQUIRED_CONSECUTIVE = 3;

/**
 * A single recorded tier classification stored in the sidecar history file.
 */
export interface TierClassification {
  /** ISO-8601 timestamp of this measurement. */
  timestamp: string;
  /** Measured isolated p75 render time in milliseconds. */
  isolated_p75_ms: number;
  /** Raw tier computed purely from boundary thresholds, ignoring dead-band. */
  raw_tier: PerfTier;
  /** Tier actually applied after dead-band gate evaluation. */
  applied_tier: PerfTier;
  /** Origin of this measurement. "manual" = hand-seeded; "ci" = CI harness. */
  source: 'manual' | 'ci';
}

/**
 * Classify a measured isolated_p75_ms into a perf tier using the C2 boundary
 * thresholds. This is the raw classification — dead-band stabilisation is
 * handled separately by shouldChangeTier() / classifyTier().
 *
 * Boundaries:
 *   low    : isolated_p75_ms < 5
 *   medium : 5 <= isolated_p75_ms < 12
 *   high   : isolated_p75_ms >= 12
 */
export function rawClassifyTier(isolated_p75_ms: number): PerfTier {
  if (isolated_p75_ms < BOUNDARY_LOW_MEDIUM) return 'low';
  if (isolated_p75_ms < BOUNDARY_MEDIUM_HIGH) return 'medium';
  return 'high';
}

/**
 * Determine whether a new measurement warrants changing the current tier.
 *
 * The dead-band gate fires only when ALL of the following are true:
 *   (a) rawNewTier differs from currentTier.
 *   (b) The last REQUIRED_CONSECUTIVE (3) entries in history all classify to
 *       rawNewTier (using rawClassifyTier, ignoring dead-band).
 *   (c) Each of those 3 measurements is >= 15% past the tier boundary on the
 *       new-tier side.
 *
 * "15% past the boundary" means:
 *   - Crossing low → medium: isolated_p75_ms >= BOUNDARY_LOW_MEDIUM * (1 + DEADBAND_FACTOR)
 *   - Crossing medium → high: isolated_p75_ms >= BOUNDARY_MEDIUM_HIGH * (1 + DEADBAND_FACTOR)
 *   - Crossing medium → low: isolated_p75_ms < BOUNDARY_LOW_MEDIUM * (1 - DEADBAND_FACTOR)
 *   - Crossing high → medium: isolated_p75_ms < BOUNDARY_MEDIUM_HIGH * (1 - DEADBAND_FACTOR)
 *
 * @param history   Recent classification history (only the last REQUIRED_CONSECUTIVE
 *                  entries are examined; safe to pass a longer array).
 * @param rawNewTier The raw tier for the latest measurement.
 * @param isolated_p75_ms The latest measurement value.
 * @param currentTier The tier currently applied to the pattern.
 * @returns true if the tier should change to rawNewTier, false otherwise.
 */
export function shouldChangeTier(
  history: TierClassification[],
  rawNewTier: PerfTier,
  isolated_p75_ms: number,
  currentTier: PerfTier,
): boolean {
  // Gate (a): the new tier must actually differ from the current one.
  if (rawNewTier === currentTier) return false;

  // We need at least REQUIRED_CONSECUTIVE entries in history.
  if (history.length < REQUIRED_CONSECUTIVE) return false;

  const recent = history.slice(-REQUIRED_CONSECUTIVE);

  // Gate (b): every recent entry must classify to rawNewTier.
  const allClassifyToNewTier = recent.every(
    (entry) => rawClassifyTier(entry.isolated_p75_ms) === rawNewTier,
  );
  if (!allClassifyToNewTier) return false;

  // Gate (c): every recent entry (including the current measurement) must
  // be sufficiently past the boundary on the new-tier side.
  const allBeyondDeadband = recent.every((entry) =>
    isPastDeadband(entry.isolated_p75_ms, currentTier, rawNewTier),
  );
  if (!allBeyondDeadband) return false;

  // Also check the current measurement itself.
  if (!isPastDeadband(isolated_p75_ms, currentTier, rawNewTier)) return false;

  return true;
}

/**
 * Check whether a single measurement is sufficiently past the boundary
 * between currentTier and newTier (i.e., >= 15% beyond the crossing point).
 */
function isPastDeadband(ms: number, currentTier: PerfTier, newTier: PerfTier): boolean {
  // low -> medium: must be >= 5 * 1.15 = 5.75
  if (currentTier === 'low' && newTier === 'medium') {
    return ms >= BOUNDARY_LOW_MEDIUM * (1 + DEADBAND_FACTOR);
  }
  // medium -> high: must be >= 12 * 1.15 = 13.8
  if (currentTier === 'medium' && newTier === 'high') {
    return ms >= BOUNDARY_MEDIUM_HIGH * (1 + DEADBAND_FACTOR);
  }
  // medium -> low: must be < 5 * (1 - 0.15) = 4.25
  if (currentTier === 'medium' && newTier === 'low') {
    return ms < BOUNDARY_LOW_MEDIUM * (1 - DEADBAND_FACTOR);
  }
  // high -> medium: must be < 12 * (1 - 0.15) = 10.2
  if (currentTier === 'high' && newTier === 'medium') {
    return ms < BOUNDARY_MEDIUM_HIGH * (1 - DEADBAND_FACTOR);
  }
  // Non-adjacent transitions (low -> high, high -> low) — require crossing both
  // boundaries with deadband, which means the measurement already satisfies both.
  if (currentTier === 'low' && newTier === 'high') {
    return ms >= BOUNDARY_MEDIUM_HIGH * (1 + DEADBAND_FACTOR);
  }
  if (currentTier === 'high' && newTier === 'low') {
    return ms < BOUNDARY_LOW_MEDIUM * (1 - DEADBAND_FACTOR);
  }
  return false;
}

/**
 * Classify isolated_p75_ms into a tier, taking the dead-band gate into account.
 *
 * When previousTier is provided, the gate is applied: a raw tier that differs
 * from previousTier is returned only if the measurement is already 15% past
 * the boundary (single-sample check, no history). For history-based stability
 * over multiple runs, use shouldChangeTier() with the sidecar history array.
 *
 * This function is the entry point used at pattern definition time (one-shot
 * static classification). The previousTier parameter exists to allow callers
 * to pass the existing stored tier so a measurement exactly at the boundary
 * stays put.
 *
 * @param isolated_p75_ms  Measured p75 in milliseconds.
 * @param previousTier     Currently applied tier, if known. Omit for first classification.
 * @returns The tier to apply.
 */
export function classifyTier(isolated_p75_ms: number, previousTier?: PerfTier): PerfTier {
  const rawTier = rawClassifyTier(isolated_p75_ms);

  // No previous tier: return raw classification directly (first measurement).
  if (previousTier === undefined) return rawTier;

  // Same tier: no change needed.
  if (rawTier === previousTier) return rawTier;

  // Different tier: apply single-sample dead-band check.
  if (isPastDeadband(isolated_p75_ms, previousTier, rawTier)) return rawTier;

  // Inside dead-band: stay on the previous tier.
  return previousTier;
}
