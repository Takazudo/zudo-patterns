/**
 * kanoko-breathe.ts — Kanoko (鹿の子) fawn-spot tie-dye, breathing dots (animated GLSL pattern).
 *
 * Batch D: Geometric Wagara (pgen#3031).
 *
 * Kanoko-shibori is the fawn-spot tie-dye wagara — a grid of small ringed
 * squares/dots (each a tied-and-dyed puff with a lighter center). A
 * host-resolved `breathe` phase swells and shrinks the rings together;
 * default 0 = static. The shader contains NO time math — `breathe` is
 * host-resolved per frame.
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

const PATTERN_NAME = 'kanoko-breathe';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'breathe',
    label: 'Breathe',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Spot Spacing',
    min: 18,
    max: 120,
    step: 1,
    defaultValue: 48,
  },
  {
    type: 'slider',
    key: 'ring',
    label: 'Ring Radius',
    min: 0.15,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.32,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 swells `breathe` through one full cycle per 4s loop, so the
 * rings inhale and exhale. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathe: {
    paramKey: 'breathe',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — ring + center + gap pick distinct palette colors
export const kanokoBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kanoko Breathe',
  description: 'Fawn-spot tie-dye ringed dot grid swelling and shrinking',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel distance + a couple of compares, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./kanoko-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const ring = getParam(options, paramDefs, 'ring');
      const breathe = getParam(options, paramDefs, 'breathe');
      return {
        u_breathe: breathe,
        u_cell: cellSize / granularity,
        u_ring: ring,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(cellSize / granularity, 1);
    const ring = getParam(options, paramDefs, 'ring');
    const breathe = getParam(options, paramDefs, 'breathe');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    // breathe=0 → scale 1 (static). Swell up to ±35%.
    const scale = 1 + breathe * 0.35;
    const ringR = ring * scale;
    const coreR = ring * 0.45 * scale;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Local coord inside the cell, centered, normalized to [-0.5, 0.5].
        const lx = (((x % cell) + cell) % cell) / cell - 0.5;
        const ly = (((y % cell) + cell) % cell) / cell - 0.5;
        const d = Math.sqrt(lx * lx + ly * ly);

        let bucket: number;
        if (d < coreR) {
          bucket = 2; // dyed-light center
        } else if (d < ringR) {
          bucket = 1; // ring band
        } else {
          bucket = 0; // background
        }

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
