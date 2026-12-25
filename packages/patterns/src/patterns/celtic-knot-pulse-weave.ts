/**
 * celtic-knot-pulse-weave.ts — interlaced celtic over/under weave whose strand
 * highlight pulses diagonally across the lattice (animated GLSL pattern).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2999 (celtic-nordic, basic-186).
 *
 * A square lattice carries two diagonal strand families (the classic celtic
 * plait). A host-resolved `weavePhase` slides a brightness band along the
 * combined diagonal coordinate so the over/under crossings appear to pulse and
 * travel. The shader contains NO time math — `weavePhase` is host-resolved per
 * frame.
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

const PATTERN_NAME = 'celtic-knot-pulse-weave';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Diagonal pulse offset (in lattice cells). Host runs resolveModulatedParams
  // BEFORE buildUniforms / generate(), so this already holds the per-frame
  // value. NO time math in the shader. Default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'weavePhase',
    label: 'Weave Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ─
  // Lattice cells across the short edge.
  {
    type: 'slider',
    key: 'knotCount',
    label: 'Knot Count',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  // Strand half-width as a fraction of the cell.
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.22,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps weavePhase by one full cell per 4s loop, so the
 * highlight band travels exactly one lattice period and wraps seamlessly.
 * Integer rate + unit depth guarantee a clean loop (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  weavePhase: {
    paramKey: 'weavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — strands + ground cycle through palette[0..7]
export const celticKnotPulseWeave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Celtic Knot Pulse Weave',
  description: 'Interlaced celtic plait with a diagonal pulse traveling the strands',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./celtic-knot-pulse-weave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const weavePhase = getParam(options, paramDefs, 'weavePhase');
      const knotCount = getParam(options, paramDefs, 'knotCount');
      const strandWidth = getParam(options, paramDefs, 'strandWidth');
      return {
        u_knots: knotCount * granularity,
        u_weavePhase: weavePhase,
        u_strandWidth: strandWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const knotCount = getParam(options, paramDefs, 'knotCount');
    const knots = knotCount * granularity;
    const weavePhase = getParam(options, paramDefs, 'weavePhase');
    const strandWidth = getParam(options, paramDefs, 'strandWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = (y / shortEdge) * knots;
      for (let x = 0; x < width; x++) {
        const u = (x / shortEdge) * knots;

        // Two diagonal strand families: sum and difference of cell coords.
        const da = u + v;
        const db = u - v;
        const fa = da - Math.floor(da);
        const fb = db - Math.floor(db);
        const distA = Math.abs(fa - 0.5);
        const distB = Math.abs(fb - 0.5);

        // Combined diagonal coordinate for the traveling pulse band.
        const pulse = Math.floor(da + weavePhase);
        const pulseBucket = ((pulse % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        let bucket: number;
        if (distA < strandWidth) {
          // Over-strand — tinted by the traveling pulse.
          bucket = pulseBucket;
        } else if (distB < strandWidth) {
          // Under-strand — offset color so crossings read.
          bucket = ((pulseBucket + 3) % PALETTE_SIZE);
        } else {
          bucket = PALETTE_SIZE - 1; // ground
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
