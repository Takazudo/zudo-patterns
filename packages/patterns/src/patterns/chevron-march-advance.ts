/**
 * chevron-march-advance.ts — marching chevron rows (animated GLSL pattern)
 *
 * Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934).
 *
 * Each pixel maps to a centered, short-edge-normalized coordinate. A chevron
 * field is built from a triangular wave of x folded against the row index:
 * `band = floor(row + tri(x) * peakAmp + marchPhase)`. The floor() bucket
 * indexes the palette, so consecutive chevron rows cycle through palette[0..7].
 * Scrolling `marchPhase` marches the whole field forward (rows appear to walk).
 * The shader contains NO time math — `marchPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'chevron-march-advance';

const PALETTE_SIZE = 8;

// Base number of chevron rows packed across the short edge at granularity 1.
const BASE_ROWS = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Longitudinal scroll offset added to the band coordinate. Host resolves it
  // before buildUniforms/generate(); NO time math in the shader. Default 0
  // ⇒ static output (Convention 2).
  {
    type: 'slider',
    key: 'marchPhase',
    label: 'March Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Chevron peak amplitude (how tall each "v" reaches in row units).
  {
    type: 'slider',
    key: 'peakAmp',
    label: 'Peak Amplitude',
    min: 0.2,
    max: 4,
    step: 0.05,
    defaultValue: 1.4,
  },
  // Repeats of the chevron zigzag across the width (frequency of the peaks).
  {
    type: 'slider',
    key: 'peakFreq',
    label: 'Peak Frequency',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps marchPhase across exactly one palette cycle per
 * 4s loop, producing a seamless forward march of the chevron rows.
 */
const defaultModulations: Record<string, ParamModulation> = {
  marchPhase: {
    paramKey: 'marchPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE], // one full palette cycle per loop → seamless
  },
};

// scheme-mode: indexed — chevron rows cycle through palette[0..7]
export const chevronMarchAdvance: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Chevron March Advance',
  description: 'Marching chevron rows that walk forward — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': abs/fract/floor arith per pixel, no loops/fbm/trig.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./chevron-march-advance.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const marchPhase = getParam(options, paramDefs, 'marchPhase');
      const peakAmp = getParam(options, paramDefs, 'peakAmp');
      const peakFreq = getParam(options, paramDefs, 'peakFreq');

      // Rows folded with granularity (higher granularity = more, smaller rows).
      // Same fold order as generate(): Math.fround(BASE_ROWS * granularity).
      const rows = Math.fround(BASE_ROWS * granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_rows: rows,
        u_marchPhase: marchPhase,
        u_peakAmp: peakAmp,
        u_peakFreq: peakFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const marchPhase = getParam(options, paramDefs, 'marchPhase');
    const peakAmp = getParam(options, paramDefs, 'peakAmp');
    const peakFreq = getParam(options, paramDefs, 'peakFreq');

    // Rows folded with granularity — Math.fround mirrors the GPU uniform.
    const rows = Math.fround(BASE_ROWS * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Centered short-edge-normalized vertical coord → row index.
      const ny = (y - height / 2) / shortEdge;
      const row = ny * rows;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        // Triangular wave in [0,1): the chevron "v" profile.
        const t = nx * peakFreq;
        const tri = Math.abs(t - Math.floor(t) - 0.5) * 2;

        // Band coordinate: row stack + chevron displacement + scroll.
        const band = row + tri * peakAmp + marchPhase;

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
