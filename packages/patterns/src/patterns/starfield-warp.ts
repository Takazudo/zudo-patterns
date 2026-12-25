/**
 * starfield-warp — hyperspace star streaks warping toward the viewer.
 *
 * Radial star streaks on a dark field: each angular slot hosts one star whose
 * radial depth streams OUTWARD as the modulatable `depthPhase` advances. Stars
 * are brighter and longer toward the canvas edge, tinted from the fg palette.
 *
 * Motion comes entirely from the `depthPhase` param (default 0 = static). A
 * sawtooth LFO sweeps it over one full [0,1) depth cycle per 4s loop; the
 * shader/CPU wrap star depth with fract() so the seam is invisible.
 *
 * Contract (animated-glsl-pattern-authoring.md): gpu + animatable + perfScore +
 * paramDefs (phase + B-type granularity) + defaultModulations + CPU generate().
 * The shader contains NO time math — it reads host-resolved u_depthPhase.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'starfield-warp';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Base number of angular star slots at granularity=1. Granularity scales this:
// higher granularity ⇒ more, finer streaks.
const BASE_SLOT_COUNT = 90;

// ─────────────────────────────────────────────────────────────────────────────
// Slot hash — byte-for-byte mirror of hashSlot() in starfield-warp.frag.
// Every intermediate product stays below 2^24 so float math is exact on both
// GPU highp and JS doubles. Seed-independent ⇒ the GPU static branch
// (u_modActive==0, depthPhase=0) byte-matches this CPU generate().
// ─────────────────────────────────────────────────────────────────────────────
function hashSlot(slot: number, salt: number): number {
  let s = ((slot + salt * 131) % 4093 + 4093) % 4093;
  s = (s * 3571 + 113) % 4093;
  s = (s * 3571 + 113) % 4093;
  s = (s * 3571 + 113) % 4093;
  return s / 4093;
}

// ─────────────────────────────────────────────────────────────────────────────
// Param definitions
// ─────────────────────────────────────────────────────────────────────────────

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Depth phase in [0,1) cycles. Host pre-resolves modulation into this value
  // before buildUniforms / generate(). The shader contains NO time math — it
  // reads u_depthPhase. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'depthPhase',
    label: 'Depth Phase',
    min: -1,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Per-pattern zoom knob. granularity:true marks the render-path oversample key
  // and remains seed-randomized like ordinary sliders. Default 1 is neutral.
  granularityParam(),
];

// ─────────────────────────────────────────────────────────────────────────────
// Default modulation preset — ~4s seamless loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sawtooth LFO at rate=1 ramps depthPhase linearly over one full [0,1) depth
 * cycle per 4s loop, streaming stars outward in one direction (radial warp).
 * fract() on (starBase + depthPhase) in both shader and CPU wraps the depth so
 * the loop seam is invisible. The bipolar sawtooth covers depth=1.0 → exactly
 * one wrap per loop; rate=1 guarantees the LFO returns to its start value at
 * the loop boundary (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  depthPhase: {
    paramKey: 'depthPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1.0], // one full radial-depth cycle per loop; fract() makes it seamless
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Pattern generator
// ─────────────────────────────────────────────────────────────────────────────

// scheme-mode: semantic — dark bg + per-slot fg star tint
export const starfieldWarp: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Starfield Warp',
  description: 'Hyperspace star streaks warping radially toward the viewer on a dark field',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel polar transform (atan/length) + slot hash LCG +
  // streak shaping. No fbm/loops, but more ALU than a plain grid pattern.
  perfScore: {
    reference: { isolated_p75_ms: 3.0, composite_4_p75_ms: 6.0 },
    tier: 'medium',
  },

  // ── GPU module ─────────────────────────────────────────────────────────────
  gpu: {
    loadFragSource: () => import('./starfield-warp.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME, // stable cache key — always === PATTERN_NAME
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() here — use getParam().
      // Granularity folded into slot count (lint scans for 'granularity' here).
      const granularity = getParam(options, paramDefs, 'granularity');
      const depthPhase = getParam(options, paramDefs, 'depthPhase');

      // Keep uniform order in sync with the .frag declarations.
      return {
        u_slotCount: Math.max(1, Math.round(BASE_SLOT_COUNT * granularity)),
        u_depthPhase: depthPhase,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  // Required even when gpu is present. The static output (depthPhase=0) mirrors
  // the GPU u_modActive==0.0 branch: same polar→slot→hash→streak→hard-bucket
  // pipeline, no smoothing between palette buckets.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity (lint scans this body for 'granularity'). Higher ⇒ more slots.
    const granularity = getParam(options, paramDefs, 'granularity');
    const slotCount = Math.max(1, Math.round(BASE_SLOT_COUNT * granularity));

    // Motion param: read straight from params (default 0). When a modulation is
    // active the host pre-pass has already resolved this to the per-frame value.
    const depthPhase = getParam(options, paramDefs, 'depthPhase');

    // Pre-parse palette colors.
    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const cx = width * 0.5;
    const cy = height * 0.5;
    const norm = 0.5 * Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Center-relative, normalized coords (mirrors the .frag).
        const relX = (x + 0.5 - cx) / norm;
        const relY = (y + 0.5 - cy) / norm;

        const radius = Math.sqrt(relX * relX + relY * relY);
        const angle = Math.atan2(relY, relX); // (-PI, PI]
        const ang01 = angle / TWO_PI + 0.5;

        // Angular slot — hard floor() bucket (matches GPU). Wrap with %slotCount
        // so the angle==+PI seam (ang01==1) folds to slot 0, not a phantom slot.
        const slotF = Math.floor(ang01 * slotCount) % slotCount;
        const hDepth = hashSlot(slotF, 1);
        const hColor = hashSlot(slotF, 2);

        // Star depth streams outward; fract() wraps for a seamless loop.
        let sd = (hDepth + depthPhase) % 1;
        if (sd < 0) sd += 1;
        const starDepth = sd;

        // Radial streak: peak at radius ≈ starDepth, longer toward the edge.
        const streakWidth = 0.04 + 0.2 * starDepth;
        const dr = radius - starDepth;
        const along = 1 - clampUnit(Math.abs(dr) / streakWidth);
        const slotCenter = (slotF + 0.5) / slotCount;
        const dAng = Math.abs(ang01 - slotCenter) * slotCount;
        const across = 1 - clampUnit(dAng * 2);
        const edgeBoost = clampUnit(radius);
        const bright = along * across * edgeBoost;

        // Hard-bucket the slot color into fg palette [1..7].
        const bucket = Math.floor(hColor * (PALETTE_SIZE - 1));
        const idx = Math.min(Math.max(bucket + 1, 1), PALETTE_SIZE - 1);
        const [sr, sg, sb] = colors[idx];

        const r = bgR + (sr - bgR) * bright;
        const g = bgG + (sg - bgG) * bright;
        const b = bgB + (sb - bgB) * bright;

        const o = (y * width + x) * 4;
        data[o] = Math.round(r);
        data[o + 1] = Math.round(g);
        data[o + 2] = Math.round(b);
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};

function clampUnit(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
