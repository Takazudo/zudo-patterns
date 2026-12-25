/**
 * fair-isle-band-march.ts — Fair-Isle knit colour bands of repeating motifs that
 * march horizontally (animated GLSL pattern).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2999 (celtic-nordic, basic-186).
 *
 * Horizontal knit bands each carry a repeating stitch motif (a quantised
 * checker/diamond derived from the stitch grid). A host-resolved `marchPhase`
 * slides the motifs along each band so the colourwork appears to knit across.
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

const PATTERN_NAME = 'fair-isle-band-march';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Horizontal march offset (in stitches). Host pre-resolves; NO time math in
  // shader. Default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'marchPhase',
    label: 'March Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ─
  // Knit rows (bands) across the short edge.
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 11,
  },
  // Stitches per band cell (motif resolution along the band).
  {
    type: 'slider',
    key: 'stitchCount',
    label: 'Stitch Count',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps marchPhase by one full stitch per 4s loop, so
 * the colourwork marches exactly one motif period and wraps seamlessly
 * (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  marchPhase: {
    paramKey: 'marchPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bands + stitches cycle through palette[0..7]
export const fairIsleBandMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Fair Isle Band March',
  description: 'Fair-Isle knit bands whose colourwork motifs march sideways',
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
    loadFragSource: () => import('./fair-isle-band-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const marchPhase = getParam(options, paramDefs, 'marchPhase');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      const stitchCount = getParam(options, paramDefs, 'stitchCount');
      return {
        u_bands: bandCount * granularity,
        u_marchPhase: marchPhase,
        u_stitchCount: stitchCount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = getParam(options, paramDefs, 'bandCount');
    const bands = bandCount * granularity;
    const marchPhase = getParam(options, paramDefs, 'marchPhase');
    const stitchCount = getParam(options, paramDefs, 'stitchCount');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = (y / shortEdge) * bands;
      const bandF = Math.floor(v);
      for (let x = 0; x < width; x++) {
        // March slides stitches horizontally along the band.
        const u = (x / shortEdge) * bands * stitchCount + marchPhase;
        const stitchF = Math.floor(u);

        // Fair-Isle motif: a diamond checker derived from (band, stitch) parity
        // plus a per-band colour offset so adjacent rows differ.
        const checker = ((stitchF + bandF) % 2 + 2) % 2;
        const bucketRaw = bandF + (checker === 0 ? stitchF : -stitchF);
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
