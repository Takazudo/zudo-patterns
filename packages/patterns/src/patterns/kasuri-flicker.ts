/**
 * kasuri-flicker.ts — Japanese ikat (絣 / kasuri) blurred-edge woven motifs with
 * a flicker shimmer (animated GLSL pattern).
 *
 * Batch E: Weaves, Knots & Lattice — japanese-manga (pgen#3032).
 *
 * Kasuri (絣) is the Japanese ikat technique: warp/weft threads are resist-dyed
 * before weaving, so motif edges come out feathered and broken — a soft blur,
 * never a crisp line. This renders a lattice of diamond motifs whose boundary is
 * jittered PER THREAD (a sin() of the integer warp/weft index, mimicking the
 * thread-misalignment that feathers real ikat edges), giving the signature
 * blurred, dappled edge. A host-resolved `flicker` phase shifts the per-thread
 * jitter so the feathering shimmers. The shader contains NO time math — `flicker`
 * is host-resolved per frame; default 0 = static.
 *
 * Distinct from plain stripe twins: the motif is a blurred-edge diamond ikat, not
 * a band — the feathered, dappled edges are the defining read.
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

const PATTERN_NAME = 'kasuri-flicker';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'flicker',
    label: 'Flicker Shimmer',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'motif',
    label: 'Motif Size',
    min: 32,
    max: 200,
    step: 1,
    defaultValue: 90,
  },
  {
    type: 'slider',
    key: 'feather',
    label: 'Edge Feather',
    min: 0,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    type: 'slider',
    key: 'threads',
    label: 'Thread Count',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `flicker` through one full thread cycle per 4s
 * loop, shifting the per-thread edge jitter so the feathering shimmers. Integer
 * rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flicker: {
    paramKey: 'flicker',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// Per-thread jitter — sin of the integer thread index. Both CPU and GPU compute
// this identically (pure arithmetic) so the static frame byte-matches.
function threadJitter(threadIdx: number, flicker: number): number {
  // Two incommensurate sines per thread → dappled, non-repeating feathering.
  return (
    0.5 * Math.sin(threadIdx * 1.7 + flicker * TWO_PI) +
    0.5 * Math.sin(threadIdx * 3.1 - flicker * TWO_PI * 0.5)
  );
}

// scheme-mode: indexed — motif vs ground use palette[0..7]
export const kasuriFlicker: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kasuri Flicker',
  description: 'Blurred-edge ikat diamond motifs with feathered, flickering threads',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a handful of sin()/abs() ops per pixel, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.4, composite_4_p75_ms: 2.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./kasuri-flicker.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const flicker = getParam(options, paramDefs, 'flicker');
      const motif = getParam(options, paramDefs, 'motif');
      const feather = getParam(options, paramDefs, 'feather');
      const threads = getParam(options, paramDefs, 'threads');
      return {
        u_flicker: flicker,
        u_motif: motif / granularity,
        u_feather: feather,
        u_threads: threads,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const motif = getParam(options, paramDefs, 'motif') / granularity;
    const flicker = getParam(options, paramDefs, 'flicker');
    const feather = getParam(options, paramDefs, 'feather');
    const threads = getParam(options, paramDefs, 'threads');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const ms = Math.max(motif, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Cell-local coords in [-0.5, 0.5]; diamond centered.
        const gx = x / ms;
        const gy = y / ms;
        const ci = Math.floor(gx);
        const cj = Math.floor(gy);
        const lx = gx - ci - 0.5;
        const ly = gy - cj - 0.5;

        // Discrete warp/weft thread index within this cell.
        const warp = Math.floor((lx + 0.5) * threads);
        const weft = Math.floor((ly + 0.5) * threads);
        // Per-thread feather displaces the diamond boundary, breaking the edge.
        const jit = feather * threadJitter(warp + weft * 7 + (ci + cj) * 13, flicker);

        // Diamond (L1) distance; jittered radius gives the dappled ikat edge.
        const dia = Math.abs(lx) + Math.abs(ly);
        const radius = 0.34 + jit;

        // Motif color rotates per cell so the ikat field reads as repeated motifs.
        const bandRaw = ci - cj;
        const motifBucket = ((bandRaw % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1) + 1;

        const bucket = dia < radius ? motifBucket : 0;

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
