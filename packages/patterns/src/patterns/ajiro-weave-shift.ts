/**
 * ajiro-weave-shift.ts — Japanese woven-bamboo (網代 / ajiro) plaited strips with
 * a diagonal weave shimmer (animated GLSL pattern).
 *
 * Batch E: Weaves, Knots & Lattice — japanese-manga (pgen#3032).
 *
 * Ajiro (網代) is the diagonal basketry weave of split bamboo/cypress — over-under
 * plaited strips running on two diagonals. Each diagonal strip-band cycles a
 * palette color; a host-resolved `shimmer` phase shifts the over/under offset so
 * the weave appears to shimmer along the diagonal. The shader contains NO time
 * math — `shimmer` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'ajiro-weave-shift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'shimmer',
    label: 'Weave Shimmer',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'strip',
    label: 'Strip Width',
    min: 10,
    max: 90,
    step: 1,
    defaultValue: 34,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `shimmer` across one full weave period per 4s loop,
 * sliding the over/under offset diagonally. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  shimmer: {
    paramKey: 'shimmer',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — weave strips cycle through palette[0..7]
export const ajiroWeaveShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ajiro Weave Shift',
  description: 'Diagonal plaited bamboo basketry weave with an over-under shimmer',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a few floor()/mod() ops per pixel, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./ajiro-weave-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmer = getParam(options, paramDefs, 'shimmer');
      const strip = getParam(options, paramDefs, 'strip');
      return {
        u_shimmer: shimmer,
        u_strip: strip / granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const strip = getParam(options, paramDefs, 'strip') / granularity;
    const shimmer = getParam(options, paramDefs, 'shimmer');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const sp = Math.max(strip, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Two diagonal coordinates form the basketry weave lattice.
        const d1 = (x + y) / sp; // ╱ diagonal
        const d2 = (x - y) / sp; // ╲ diagonal
        // Over-under cell index along each diagonal; shimmer slides the weave.
        const c1 = Math.floor(d1 + shimmer);
        const c2 = Math.floor(d2 - shimmer);
        // Checkerboard parity selects which diagonal strip is "over".
        const over = ((c1 + c2) % 2 + 2) % 2;
        // The visible strip's color follows the over diagonal's band index.
        const bandRaw = over === 0 ? c1 : c2;
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
