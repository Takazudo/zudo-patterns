/**
 * uroko-scale-shimmer.ts — Japanese fish-scale (uroko) triangle tiling with a
 * travelling brightness shimmer (animated GLSL pattern).
 *
 * Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991).
 *
 * Uroko (鱗) is the triangular fish-scale motif: a brick-offset grid of
 * downward chevrons. Rows cycle through palette buckets; a host-resolved
 * `shimmer` phase travels a brightness wave up the scales. The shader contains
 * NO time math — `shimmer` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'uroko-scale-shimmer';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Travelling shimmer phase. Host runs resolveModulatedParams BEFORE
  // buildUniforms/generate(), so this holds the per-frame value. NO time math
  // in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'shimmer',
    label: 'Shimmer',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Base scale tile size in px. Folded with granularity (tileSize = cellSize /
  // granularity).
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Scale Size',
    min: 16,
    max: 120,
    step: 1,
    defaultValue: 48,
  },
  // Brightness amplitude of the shimmer band (0 = flat scales).
  {
    type: 'slider',
    key: 'shimmerAmp',
    label: 'Shimmer Amount',
    min: 0,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.35,
  },
  // Palette-index stride between adjacent scale rows.
  {
    type: 'slider',
    key: 'rowStride',
    label: 'Row Color Stride',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `shimmer` across one full row period per 4s
 * loop, travelling the brightness wave up the scales. Integer rate guarantees
 * the LFO returns to its start value at loop end → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  shimmer: {
    paramKey: 'shimmer',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — scale rows cycle through palette[0..7]
export const urokoScaleShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Uroko Scale Shimmer',
  description: 'Japanese fish-scale triangles with a travelling brightness shimmer',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/mod()/sin() ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./uroko-scale-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmer = getParam(options, paramDefs, 'shimmer');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const shimmerAmp = getParam(options, paramDefs, 'shimmerAmp');
      const rowStride = getParam(options, paramDefs, 'rowStride');
      return {
        u_shimmer: shimmer,
        u_tileSize: cellSize / granularity,
        u_shimmerAmp: shimmerAmp,
        u_rowStride: rowStride,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const tileSize = cellSize / granularity;
    const shimmer = getParam(options, paramDefs, 'shimmer');
    const shimmerAmp = getParam(options, paramDefs, 'shimmerAmp');
    const rowStride = getParam(options, paramDefs, 'rowStride');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const tile = Math.max(tileSize, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Mirror the .frag uroko triangle tiling exactly.
        const row = Math.floor(y / tile);
        const xoff = x + (row % 2) * tile * 0.5;
        const col = Math.floor(xoff / tile);

        const lx = xoff / tile - col - 0.5;
        const ly = y / tile - row;
        const scale = Math.abs(lx) * 2 <= ly ? 1 : 0;

        const bandRaw = row * rowStride + col + scale + shimmer;
        const bucketRaw = Math.floor(bandRaw);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const wave = 0.5 + 0.5 * Math.sin((row + shimmer) * 1.5);
        const bright = 1 - shimmerAmp + shimmerAmp * wave;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * bright;
        data[idx + 1] = cg * bright;
        data[idx + 2] = cb * bright;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
