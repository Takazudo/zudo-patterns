import { describe, it, expect } from 'vitest';
import { getEffectiveParams } from '../randomize-defaults.js';
import { createRandom } from '../seeded-random.js';
import type { ParamDef } from '../types.js';

/**
 * Param Modulation epic (pgen#2057) — `getEffectiveParams` 4th-arg (keysToRandomize).
 *
 * The drift-parity root-cause fix: motion-coordinate sliders must
 * center on their `defaultValue` (0), NOT a seed-random value, or the default
 * modulation preset would oscillate around a random point instead of the origin.
 */

// 3 static sliders + 2 motion-offset sliders (default 0), like domain-warp.
const PARAM_DEFS: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale', type: 'slider', min: 0.001, max: 0.02, step: 0.001, defaultValue: 0.004 },
  { key: 'warpStrength', label: 'Warp Strength', type: 'slider', min: 20, max: 200, step: 5, defaultValue: 80 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 8, step: 1, defaultValue: 4 },
  { key: 'noiseOffsetX', label: 'Noise Offset X', type: 'slider', min: -6, max: 6, step: 0.5, defaultValue: 0 },
  { key: 'noiseOffsetY', label: 'Noise Offset Y', type: 'slider', min: -6, max: 6, step: 0.5, defaultValue: 0 },
];

const SEED = 12345;
const STATIC_KEYS = ['noiseScale', 'warpStrength', 'octaves'];

describe('getEffectiveParams — keysToRandomize (#2057)', () => {
  it('default path (no 4th arg) seed-randomizes ALL sliders — unchanged behavior', () => {
    const out = getEffectiveParams(SEED, PARAM_DEFS, createRandom);
    // All five keys present.
    expect(Object.keys(out).sort()).toEqual(
      ['noiseOffsetX', 'noiseOffsetY', 'noiseScale', 'octaves', 'warpStrength'].sort(),
    );
    // The motion sliders are seed-randomized in [-6, 6]; with this seed at least
    // one is non-zero (proves the default path still randomizes them — the bug
    // we are fixing at the call sites, NOT in the default behavior).
    const motionNonZero =
      out.noiseOffsetX !== 0 || out.noiseOffsetY !== 0;
    expect(motionNonZero).toBe(true);
  });

  it('static-keys list: motion sliders take defaultValue (0), statics seed-randomized', () => {
    const filtered = getEffectiveParams(SEED, PARAM_DEFS, createRandom, STATIC_KEYS);
    // Motion sliders center on their 0 defaultValue.
    expect(filtered.noiseOffsetX).toBe(0);
    expect(filtered.noiseOffsetY).toBe(0);
    // Static sliders match the unfiltered (default-path) seed-random values —
    // proves PRNG consumption order is identical (one rand() per slider).
    const all = getEffectiveParams(SEED, PARAM_DEFS, createRandom);
    expect(filtered.noiseScale).toBe(all.noiseScale);
    expect(filtered.warpStrength).toBe(all.warpStrength);
    expect(filtered.octaves).toBe(all.octaves);
  });

  it('non-slider params always take their defaultValue regardless of the list', () => {
    const defs: ParamDef[] = [
      ...PARAM_DEFS,
      { key: 'mode', label: 'Mode', type: 'select', options: [{ label: 'A', value: 0 }, { label: 'B', value: 1 }], defaultValue: 1 },
    ];
    const out = getEffectiveParams(SEED, defs, createRandom, STATIC_KEYS);
    expect(out.mode).toBe(1);
  });

  it('empty list seed-randomizes nothing: every slider takes its defaultValue', () => {
    const out = getEffectiveParams(SEED, PARAM_DEFS, createRandom, []);
    expect(out.noiseScale).toBe(0.004);
    expect(out.warpStrength).toBe(80);
    expect(out.octaves).toBe(4);
    expect(out.noiseOffsetX).toBe(0);
    expect(out.noiseOffsetY).toBe(0);
  });
});
