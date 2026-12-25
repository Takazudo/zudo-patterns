/**
 * tokusa-sway.ts — Tokusa (木賊) horsetail-reed vertical stripes, swaying (animated GLSL pattern).
 *
 * Batch D: Geometric Wagara (pgen#3031).
 *
 * Tokusa is the wagara of upright horsetail reeds — evenly spaced vertical
 * bands. A host-resolved `sway` phase bends the reeds side to side (the bend
 * grows toward the top of each band), default 0 = static. The shader contains
 * NO time math — `sway` is host-resolved per frame.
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

const PATTERN_NAME = 'tokusa-sway';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'sway',
    label: 'Sway',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Reed Spacing',
    min: 16,
    max: 120,
    step: 1,
    defaultValue: 44,
  },
  {
    type: 'slider',
    key: 'bend',
    label: 'Bend Amount',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `sway` through one full oscillation per 4s loop,
 * bending the reeds left then right. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  sway: {
    paramKey: 'sway',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — reed bands cycle through palette[0..7]
export const tokusaSway: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tokusa Sway',
  description: 'Upright horsetail-reed vertical stripes swaying side to side',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a sin()/floor() per pixel, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tokusa-sway.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const bend = getParam(options, paramDefs, 'bend');
      const sway = getParam(options, paramDefs, 'sway');
      return {
        u_sway: sway,
        u_spacing: cellSize / granularity,
        u_bend: bend,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const spacing = Math.max(cellSize / granularity, 1);
    const bend = getParam(options, paramDefs, 'bend');
    const sway = getParam(options, paramDefs, 'sway');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Vertical position 0 (bottom-rooted) .. grows the bend toward the top.
      const t = y / height;
      // Reed bends horizontally; bend amplitude grows with height, sway drives it.
      const offset = bend * spacing * sway * Math.sin(t * Math.PI) * 0.5;
      for (let x = 0; x < width; x++) {
        const band = (x + offset) / spacing;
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
