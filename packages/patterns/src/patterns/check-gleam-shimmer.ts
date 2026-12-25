/**
 * check-gleam-shimmer.ts — a checkerboard with a narrow diagonal gleam that
 * sweeps across, brightening the checks it passes over (animated GLSL pattern).
 * checks-plaids batch (basic-145, pgen#2944).
 *
 * Each check's color is multiplied by a brightness boost that peaks along a thin
 * diagonal band; a sawtooth LFO advances `sweep` 0→1 per 4s loop so the gleam
 * travels diagonally and wraps seamlessly. NO time math in the shader — `sweep`
 * is host-resolved per frame.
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

const PATTERN_NAME = 'check-gleam-shimmer';
const PALETTE_SIZE = 8;
const BASE_CELL = 40;

const fr = Math.fround;

/** GLSL fract — x - floor(x). */
function fract(x: number): number {
  return fr(x - Math.floor(x));
}
/** GLSL smoothstep(edge0, edge1, x). */
function smoothstep(e0: number, e1: number, x: number): number {
  let t = fr(fr(x - e0) / fr(e1 - e0));
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  return fr(fr(t * t) * fr(3 - fr(2 * t)));
}

const paramDefs: ParamDef[] = [
  // Motion carrier — gleam position 0..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'sweep',
    label: 'Sweep',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'gleam',
    label: 'Gleam Strength',
    min: 0.1,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Check Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps `sweep` 0→1 per 4s loop; the gleam wraps via fract() so the
 * sweep is seamless at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  sweep: {
    paramKey: 'sweep',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2 — bg + one fg check color, diagonal gleam highlight
export const checkGleamShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Check Gleam Shimmer',
  description: 'A checkerboard with a narrow diagonal gleam sweeping across, brightening the checks it crosses',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./check-gleam-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweep = getParam(options, paramDefs, 'sweep');
      const gleam = getParam(options, paramDefs, 'gleam');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_sweep: sweep,
        u_gleam: gleam,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweep = getParam(options, paramDefs, 'sweep');
    const gleam = getParam(options, paramDefs, 'gleam');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    const resSum = fr(width + height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const celly = Math.floor(fr(wpy / cellScale));
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const cellx = Math.floor(fr(wpx / cellScale));

        const parity = (((cellx + celly) % 2) + 2) % 2;
        const idx = parity === 0 ? 0 : litIdx;

        const diag = fr(fr(x + y) / resSum);
        const d = fr(Math.abs(fr(fract(fr(fr(diag - sweep) + 0.5)) - 0.5)));
        const gleamV = fr(gleam * smoothstep(0.12, 0.0, d));

        const [r0, g0, b0] = colors[idx];
        const mul = fr(1 + gleamV);
        const r = Math.min(fr(r0 * mul), 255);
        const g = Math.min(fr(g0 * mul), 255);
        const b = Math.min(fr(b0 * mul), 255);

        const o = (y * width + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
