/**
 * suhama-tide.ts — Japanese sandbar shoreline (suhama 州浜) with tide motion
 * (animated GLSL pattern).
 *
 * Batch F: Sky, Water & Snow — japanese-manga (pgen#3033).
 *
 * Suhama (州浜) is the classical "sandbar / beach" motif — rounded, interlocking
 * shore lobes where land and water dovetail in soft bulbous curves. The shore
 * boundary here is a stack of horizontal bands, each with a rounded-lobe edge
 * (a clamped cosine bulge repeated along x); successive bands offset their lobes
 * so they interlock. A host-resolved `tide` phase swells the lobe radius so the
 * shoreline advances and recedes like a tide. NO time math in the shader; tide
 * is host-resolved per frame; default 0 = static.
 *
 * Distinct from water/wave twins (nami, hamon, seigaiha-flow, ryusui): this is a
 * filled SHORE-LOBE field — rounded interlocking bulges, not concentric rings,
 * crests, or current lines. The lobe edge is a |cos| bulge, giving the rounded
 * "beach scallop" silhouette rather than a sinusoidal wave.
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

const PATTERN_NAME = 'suhama-tide';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'tide',
    label: 'Tide',
    min: -2,
    max: 2,
    step: 0.005,
    defaultValue: 0,
  },
  // ── Structural sliders ──
  {
    type: 'slider',
    key: 'bandHeight',
    label: 'Shore Band Height',
    min: 30,
    max: 220,
    step: 1,
    defaultValue: 96,
  },
  {
    type: 'slider',
    key: 'lobeWidth',
    label: 'Lobe Width',
    min: 40,
    max: 320,
    step: 1,
    defaultValue: 140,
  },
  {
    type: 'slider',
    key: 'lobeDepth',
    label: 'Lobe Depth',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 swells `tide` smoothly in and out over one 4s loop, so the
 * shoreline advances and recedes once per loop. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  tide: {
    paramKey: 'tide',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — shore bands cycle through palette[0..7]
export const suhamaTide: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Suhama Tide',
  description: 'Rounded interlocking sandbar shore lobes swelling with the tide',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a few cos()/abs()/floor() ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./suhama-tide.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const tide = getParam(options, paramDefs, 'tide');
      const bandHeight = getParam(options, paramDefs, 'bandHeight');
      const lobeWidth = getParam(options, paramDefs, 'lobeWidth');
      const lobeDepth = getParam(options, paramDefs, 'lobeDepth');
      return {
        u_tide: tide,
        u_bandHeight: bandHeight / granularity,
        u_lobeWidth: lobeWidth / granularity,
        u_lobeDepth: lobeDepth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandHeight = getParam(options, paramDefs, 'bandHeight') / granularity;
    const lobeWidth = getParam(options, paramDefs, 'lobeWidth') / granularity;
    const tide = getParam(options, paramDefs, 'tide');
    const lobeDepth = getParam(options, paramDefs, 'lobeDepth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const bh = Math.max(bandHeight, 1);
    const lw = Math.max(lobeWidth, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Which shore band this row sits in, before the lobe edge displaces it.
      const rowBand = y / bh;
      const bandIdx = Math.floor(rowBand);
      const frac = rowBand - bandIdx;
      for (let x = 0; x < width; x++) {
        // Rounded lobe edge: |cos| bulge along x. Alternate bands offset their
        // lobes by half a period so the lobes interlock (dovetail) vertically.
        const phase = bandIdx % 2 === 0 ? 0 : 0.5;
        const u = x / lw + phase;
        // bulge in [0,1]: 1 at lobe centre, 0 at the dovetail notch. Tide swells
        // the bulge so the rounded shore advances/recedes.
        const bulge = Math.abs(Math.cos(u * Math.PI));
        const edge = lobeDepth * bulge * (1 + tide * 0.5);
        // The shore boundary inside the band: rows below `edge` belong to the
        // lobe (next band's color), giving the rounded interlocking silhouette.
        const lobed = frac < edge ? bandIdx + 1 : bandIdx;
        const bucket = ((lobed % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
