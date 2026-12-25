/**
 * musubi-cinch.ts — Japanese decorative-knot (結び / musubi) lattice with a
 * cinch pulse (animated GLSL pattern).
 *
 * Batch E: Weaves, Knots & Lattice — japanese-manga (pgen#3032).
 *
 * Musubi (結び) is the decorative cord knot. This renders a grid of knot cells:
 * each cell carries two crossing cord lobes whose intersection reads as a cinched
 * knot. A host-resolved `cinch` phase pulses the cord thickness so the knots
 * tighten and loosen. The shader contains NO time math — `cinch` is host-resolved
 * per frame; default 0 = static.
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

const PATTERN_NAME = 'musubi-cinch';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'cinch',
    label: 'Cinch Pulse',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cell',
    label: 'Knot Spacing',
    min: 28,
    max: 180,
    step: 1,
    defaultValue: 72,
  },
  {
    type: 'slider',
    key: 'cord',
    label: 'Cord Thickness',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `cinch` through one full cycle per 4s loop, pulsing
 * the cord thickness so knots tighten/loosen. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  cinch: {
    paramKey: 'cinch',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — knot lobes and ground use palette[0..7]
export const musubiCinch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Musubi Cinch',
  description: 'Lattice of decorative cord knots tightening with a cinch pulse',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel cell-local distance math, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 2.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./musubi-cinch.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const cinch = getParam(options, paramDefs, 'cinch');
      const cell = getParam(options, paramDefs, 'cell');
      const cord = getParam(options, paramDefs, 'cord');
      return {
        u_cinch: cinch,
        u_cell: cell / granularity,
        u_cord: cord,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = getParam(options, paramDefs, 'cell') / granularity;
    const cinch = getParam(options, paramDefs, 'cinch');
    const cord = getParam(options, paramDefs, 'cord');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cs = Math.max(cell, 1);
    // Cinch pulses the effective cord half-width between 0.4x..1.6x.
    const pulse = 1 + 0.6 * Math.sin(cinch * TWO_PI);
    const halfCord = cord * pulse;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Cell-local coords in [-0.5, 0.5].
        const gx = x / cs;
        const gy = y / cs;
        const ci = Math.floor(gx);
        const cj = Math.floor(gy);
        const lx = gx - ci - 0.5;
        const ly = gy - cj - 0.5;

        // Two crossing cord lobes (the knot): distance to each diagonal line.
        const da = Math.abs(lx + ly);
        const db = Math.abs(lx - ly);
        const onCord = da < halfCord || db < halfCord;

        let bucket: number;
        if (onCord) {
          // Cord color rotates per cell so knots read distinct.
          const bandRaw = ci + cj + 1;
          bucket = ((bandRaw % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1) + 1;
        } else {
          bucket = 0; // ground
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
