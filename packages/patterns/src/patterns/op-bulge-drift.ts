/**
 * op-bulge-drift.ts — op-art concentric squares with a drifting bulge distortion (animated GLSL pattern)
 *
 * Batch 281 — optical-illusions +5 (animated).
 *
 * Concentric SQUARE rings (Chebyshev/max-norm distance) banded through the
 * palette form a hard op-art field. A sinusoidal radial warp (`bulge`) makes the
 * rings appear to swell, and the warp center drifts horizontally driven by a
 * host-resolved phase param (`driftPhase`). The shader contains NO time math —
 * `driftPhase` is host-resolved per frame (default 0 ⇒ static output matching
 * the CPU u_modActive==0.0 branch).
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'op-bulge-drift';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal drift of the bulge center (fraction of canvas width).
  // Default MUST be 0 (neutral = static, Convention 2).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -1,
    max: 1,
    step: 0.005,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Ring period in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 8,
    max: 80,
    step: 1,
    defaultValue: 24,
  },
  // Bulge strength.
  {
    type: 'slider',
    key: 'bulge',
    label: 'Bulge',
    min: 0,
    max: 40,
    step: 0.5,
    defaultValue: 14,
  },
  granularityParam(),
];

/**
 * Sine LFO swings driftPhase symmetrically about 0 across the 4s loop so the
 * bulge center drifts right then left and returns to neutral (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [0.25],
  },
};

// scheme-mode: indexed — concentric rings cycle through palette[0..7]
export const opBulgeDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Op Bulge Drift',
  description: 'Op-art concentric squares warped by a drifting bulge',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': max-norm + one sin() + floor() per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 1.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./op-bulge-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const ringWidth = getParam(options, paramDefs, 'ringWidth');
      const bulge = getParam(options, paramDefs, 'bulge');

      // Same fold order as generate(): ring period shrinks as granularity grows.
      const ring = Math.fround(ringWidth / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_ring: ring,
        u_bulge: bulge,
        u_driftPhase: driftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const bulge = getParam(options, paramDefs, 'bulge');

    const ring = Math.fround(ringWidth / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cx = width * 0.5 + driftPhase * width;
    const cy = height * 0.5;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const dy = y - cy;
      for (let x = 0; x < width; x++) {
        const dx = x - cx;
        const cheb = Math.max(Math.abs(dx), Math.abs(dy));
        const warp = cheb + bulge * Math.sin(cheb / ring);

        const ringRaw = Math.floor(warp / ring);
        const bucket = ((ringRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
