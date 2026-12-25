/**
 * nordic-star-pulse-bloom.ts — grid of eight-point nordic stars whose radial
 * rings bloom outward in a pulse (animated GLSL pattern).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2999 (celtic-nordic, basic-186).
 *
 * Each cell hosts an eight-point nordic star (selburose). A pixel's local radius
 * is banded into concentric rings; a host-resolved `bloomPhase` shifts the ring
 * banding so colour rings bloom outward from each star centre. The shader
 * contains NO time math — `bloomPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'nordic-star-pulse-bloom';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Radial bloom offset (in rings). Host pre-resolves; NO time math in shader.
  // Default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'bloomPhase',
    label: 'Bloom Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ─
  // Star cells across the short edge.
  {
    type: 'slider',
    key: 'starCount',
    label: 'Star Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  // Star points (8 = classic selburose nordic star).
  {
    type: 'slider',
    key: 'pointCount',
    label: 'Point Count',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  // Point spike amplitude.
  {
    type: 'slider',
    key: 'spikeAmp',
    label: 'Spike Amp',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.25,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps bloomPhase by one full ring per 4s loop, so the
 * colour rings bloom outward one step and wrap seamlessly (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  bloomPhase: {
    paramKey: 'bloomPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — star rings + ground cycle through palette[0..7]
export const nordicStarPulseBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Nordic Star Pulse Bloom',
  description: 'Eight-point nordic stars whose colour rings bloom outward in a pulse',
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
    loadFragSource: () => import('./nordic-star-pulse-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bloomPhase = getParam(options, paramDefs, 'bloomPhase');
      const starCount = getParam(options, paramDefs, 'starCount');
      const pointCount = getParam(options, paramDefs, 'pointCount');
      const spikeAmp = getParam(options, paramDefs, 'spikeAmp');
      return {
        u_cells: starCount * granularity,
        u_bloomPhase: bloomPhase,
        u_pointCount: pointCount,
        u_spikeAmp: spikeAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const starCount = getParam(options, paramDefs, 'starCount');
    const cells = starCount * granularity;
    const bloomPhase = getParam(options, paramDefs, 'bloomPhase');
    const pointCount = getParam(options, paramDefs, 'pointCount');
    const spikeAmp = getParam(options, paramDefs, 'spikeAmp');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = (y / shortEdge) * cells;
      for (let x = 0; x < width; x++) {
        const u = (x / shortEdge) * cells;

        const colF = Math.floor(u);
        const rowF = Math.floor(v);
        const lx = u - colF - 0.5;
        const ly = v - rowF - 0.5;

        const r = Math.sqrt(lx * lx + ly * ly);
        const ang = Math.atan2(ly, lx);

        // Star edge: base radius modulated by an N-point cosine spike.
        const spike = spikeAmp * Math.cos(pointCount * ang);
        const edge = 0.4 + spike;

        let bucket: number;
        if (r < edge) {
          // Concentric rings bloom outward via bloomPhase.
          const ring = Math.floor(r * cells * 3 - bloomPhase);
          bucket = ((ring % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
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
