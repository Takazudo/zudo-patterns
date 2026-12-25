/**
 * checker-breathe-zoom.ts — checkerboard whose cells breathe (scale) about the
 * canvas center (animated GLSL pattern)
 *
 * Batch 278 — checks-plaids +5 (animated).
 *
 * A two-color checkerboard sampled in a center-anchored coordinate. A
 * host-resolved phase (`breathePhase`) scales that coordinate, so the squares
 * grow and shrink (breathe) about the canvas center. The shader contains NO
 * time math — `breathePhase` is host-resolved per frame (default 0 ⇒ identity
 * scale ⇒ static output matching the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'checker-breathe-zoom';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Breathing factor: effective cell scale = baseScale * (1 + breathePhase).
  // Host-resolved per frame; default MUST be 0 (neutral = identity scale).
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -0.6,
    max: 0.6,
    step: 0.005,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──────────────────────────────────
  // Checker cell size in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 12,
    max: 160,
    step: 1,
    defaultValue: 48,
  },
  granularityParam(),
];

/**
 * Sine LFO breathes breathePhase ±0.35 once per 4s loop (rate 1), so the cells
 * expand and contract and return to identity seamlessly at the loop seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [0.35],
  },
};

// scheme-mode: indexed — checker parity selects palette[1] vs palette[0].
export const checkerBreatheZoom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Checker Breathe Zoom',
  description: 'Checkerboard whose squares breathe in and out about the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of mul/sub + two floor() per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./checker-breathe-zoom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');
      const cellSize = getParam(options, paramDefs, 'cellSize');

      const baseScale = Math.fround(cellSize / granularity);

      return {
        u_baseScale: baseScale,
        u_breathePhase: breathePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const breathePhase = getParam(options, paramDefs, 'breathePhase');

    const baseScale = Math.fround(cellSize / granularity);
    // Effective cell scale grows/shrinks with breathePhase about the center.
    const effScale = Math.fround(baseScale * (1 + breathePhase));

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cx = width / 2;
    const cy = height / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const u = Math.floor((x - cx) / effScale);
        const v = Math.floor((y - cy) / effScale);
        const parity = (((u + v) % 2) + 2) % 2;
        const bucket = parity === 0 ? 0 : 1;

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
