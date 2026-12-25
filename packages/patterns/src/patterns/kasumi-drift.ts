/**
 * kasumi-drift.ts — Japanese mist bands (kasumi 霞) drifting horizontally
 * (animated GLSL pattern).
 *
 * Batch F: Sky, Water & Snow — japanese-manga (pgen#3033).
 *
 * Kasumi (霞) is the stylised haze / mist motif of classical Japanese art —
 * flat horizontal bands of stratified haze. Here the canvas is divided into
 * horizontal haze bars whose vertical band coordinate is gently warped by a
 * low-frequency horizontal ripple; a host-resolved `drift` phase carries the
 * mist sideways. The shader contains NO time math — `drift` is host-resolved
 * per frame; default 0 = static.
 *
 * Distinct from water/wave twins: motion is purely HORIZONTAL band drift of
 * flat stratified haze bars (no concentric rings, no vertical current lines).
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

const PATTERN_NAME = 'kasumi-drift';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'drift',
    label: 'Drift',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ──
  {
    type: 'slider',
    key: 'bandHeight',
    label: 'Band Height',
    min: 20,
    max: 200,
    step: 1,
    defaultValue: 72,
  },
  {
    type: 'slider',
    key: 'haze',
    label: 'Haze Sway',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.35,
  },
  {
    type: 'slider',
    key: 'ripple',
    label: 'Ripple Frequency',
    min: 0.3,
    max: 3,
    step: 0.1,
    defaultValue: 1.2,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `drift` across one full haze sway period per 4s
 * loop, carrying the mist sideways. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  drift: {
    paramKey: 'drift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — haze bands cycle through palette[0..7]
export const kasumiDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kasumi Drift',
  description: 'Stratified horizontal haze bands drifting sideways like morning mist',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a couple of sin()/floor() ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./kasumi-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const drift = getParam(options, paramDefs, 'drift');
      const bandHeight = getParam(options, paramDefs, 'bandHeight');
      const haze = getParam(options, paramDefs, 'haze');
      const ripple = getParam(options, paramDefs, 'ripple');
      return {
        u_drift: drift,
        u_bandHeight: bandHeight / granularity,
        u_haze: haze,
        u_ripple: ripple,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandHeight = getParam(options, paramDefs, 'bandHeight') / granularity;
    const drift = getParam(options, paramDefs, 'drift');
    const haze = getParam(options, paramDefs, 'haze');
    const ripple = getParam(options, paramDefs, 'ripple');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const bh = Math.max(bandHeight, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / bh;
      for (let x = 0; x < width; x++) {
        const u = x / bh;
        // Horizontal haze sway: the band coordinate is warped by a slow ripple
        // along x, and `drift` slides that ripple sideways. Flat stratified bars.
        const sway = haze * Math.sin((u * ripple + drift) * TWO_PI);
        const band = v + sway;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
