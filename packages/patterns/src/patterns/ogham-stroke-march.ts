/**
 * ogham-stroke-march.ts — Ogham tally strokes marching along a central stave
 * (animated GLSL pattern).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2999 (celtic-nordic, basic-186).
 *
 * Ogham is an Early-Medieval alphabet of short strokes cut across (or to one
 * side of) a vertical/horizontal stave line. Here a grid of vertical stave
 * lines carries groups of perpendicular tally strokes; a host-resolved
 * `marchPhase` slides the stroke groups laterally so they appear to march along
 * the staves. The shader contains NO time math — `marchPhase` is host-resolved
 * per frame.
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

const PATTERN_NAME = 'ogham-stroke-march';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Lateral march offset (in stave cells). Host runs resolveModulatedParams
  // BEFORE buildUniforms / generate(), so this already holds the per-frame
  // value. NO time math in the shader. Default 0 = static (Convention 2).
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
  // Number of stave columns across the short edge.
  {
    type: 'slider',
    key: 'staveCount',
    label: 'Stave Count',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  // Tally strokes per group (1..5, classic ogham letter span).
  {
    type: 'slider',
    key: 'strokeGroup',
    label: 'Stroke Group',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 5,
  },
  // Half-width of a stroke as a fraction of the stave cell.
  {
    type: 'slider',
    key: 'strokeWidth',
    label: 'Stroke Width',
    min: 0.04,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps marchPhase by one full stroke-group span per 4s
 * loop, producing a continuous lateral march. Integer rate + one-span depth
 * guarantees a seamless wrap (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  marchPhase: {
    paramKey: 'marchPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — staves + strokes cycle through palette[0..7]
export const oghamStrokeMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ogham Stroke March',
  description: 'Ogham tally strokes marching along vertical staves',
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
    loadFragSource: () => import('./ogham-stroke-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const marchPhase = getParam(options, paramDefs, 'marchPhase');
      const staveCount = getParam(options, paramDefs, 'staveCount');
      const strokeGroup = getParam(options, paramDefs, 'strokeGroup');
      const strokeWidth = getParam(options, paramDefs, 'strokeWidth');
      return {
        u_staves: staveCount * granularity,
        u_marchPhase: marchPhase,
        u_strokeGroup: strokeGroup,
        u_strokeWidth: strokeWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const staveCount = getParam(options, paramDefs, 'staveCount');
    const staves = staveCount * granularity;
    const marchPhase = getParam(options, paramDefs, 'marchPhase');
    const strokeGroup = getParam(options, paramDefs, 'strokeGroup');
    const strokeWidth = getParam(options, paramDefs, 'strokeWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = (y / shortEdge) * staves;
      for (let x = 0; x < width; x++) {
        const u = (x / shortEdge) * staves;

        // Column index identifies the stave; fractional position within it.
        const colF = Math.floor(u);
        const fracU = u - colF;
        // Distance to the stave centre line (at fracU=0.5).
        const staveDist = Math.abs(fracU - 0.5);

        // March slides the tally rows along the stave.
        const rowF = Math.floor(v + marchPhase);
        // Tally index within the repeating group of `strokeGroup` strokes.
        const tallyIdx = ((rowF % strokeGroup) + strokeGroup) % strokeGroup;
        const fracV = v + marchPhase - Math.floor(v + marchPhase);
        const strokeDist = Math.abs(fracV - 0.5);

        let bucket: number;
        if (staveDist < 0.04) {
          // On the stave line itself.
          bucket = ((colF % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        } else if (strokeDist < strokeWidth && fracU > 0.5) {
          // Perpendicular tally stroke on the right of the stave.
          bucket =
            (((colF + tallyIdx + 1) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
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
