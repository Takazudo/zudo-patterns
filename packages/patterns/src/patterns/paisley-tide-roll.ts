/**
 * paisley-tide-roll.ts — rows of paisley (boteh) teardrop motifs whose color
 * bands roll horizontally like a tide (animated GLSL pattern).
 *
 * Cultural Patterns family indian-sea. The boteh (paisley) is the curved
 * teardrop motif of Persian/Indian textile art. Here a grid of teardrop motifs
 * is colored by motif index; a modulatable `rollPhase` shifts the motif→palette
 * mapping so the color bands roll horizontally across the rows like an incoming
 * tide. The shader contains NO time math — `rollPhase` is host-resolved per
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

const PATTERN_NAME = 'paisley-tide-roll';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Base row count across the short edge. Folded by granularity (busier = more
// rows of motifs). Motif size / color rate are structural sliders below.
const BASE_ROWS = 6;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ───────────────────────────────────────────────────────
  // Horizontal roll phase added to the motif→palette mapping. Host pre-resolves
  // it (resolveModulatedParams runs before buildUniforms/generate). NO time math
  // in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'rollPhase',
    label: 'Roll Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ─────────────
  // Teardrop motif radius as a fraction of the cell half-size.
  {
    type: 'slider',
    key: 'motifSize',
    label: 'Motif Size',
    min: 0.2,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.6,
  },
  // Curvature of the boteh hook — how much the teardrop tip bends sideways.
  {
    type: 'slider',
    key: 'hookCurve',
    label: 'Hook Curve',
    min: 0,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.32,
  },
  // Palette bands per motif — how fast color cycles horizontally.
  {
    type: 'slider',
    key: 'colorRate',
    label: 'Color Rate',
    min: 0.2,
    max: 3,
    step: 0.05,
    defaultValue: 1,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps rollPhase by one full motif period per 4s loop,
 * so the color bands roll horizontally and wrap seamlessly. Integer rate
 * guarantees the LFO returns to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  rollPhase: {
    paramKey: 'rollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — paisley motifs cycle through palette[0..7]
export const paisleyTideRoll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Paisley Tide Roll',
  description: 'Rows of paisley teardrop motifs rolling color horizontally — minimal GPU cost',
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
    loadFragSource: () => import('./paisley-tide-roll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rollPhase = getParam(options, paramDefs, 'rollPhase');
      const motifSize = getParam(options, paramDefs, 'motifSize');
      const hookCurve = getParam(options, paramDefs, 'hookCurve');
      const colorRate = getParam(options, paramDefs, 'colorRate');

      return {
        u_rows: BASE_ROWS * granularity,
        u_rollPhase: rollPhase,
        u_motifSize: motifSize,
        u_hookCurve: hookCurve,
        u_colorRate: colorRate,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rows = BASE_ROWS * granularity;
    const rollPhase = getParam(options, paramDefs, 'rollPhase');
    const motifSize = getParam(options, paramDefs, 'motifSize');
    const hookCurve = getParam(options, paramDefs, 'hookCurve');
    const colorRate = getParam(options, paramDefs, 'colorRate');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br, bg, bb] = colors[0];

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y / shortEdge) * rows;
      for (let x = 0; x < width; x++) {
        const ux = (x / shortEdge) * rows;

        const cxIdx = Math.floor(ux);
        const cyIdx = Math.floor(uy);
        const fx = ux - cxIdx;
        const fy = uy - cyIdx;

        // Boteh teardrop: distance to a vertical droplet whose tip hooks
        // sideways with row-phase. Centered at the cell middle (0.5, 0.5).
        const ny = fy - 0.5;
        // Hook bends the horizontal axis as we travel up the teardrop.
        const bend = hookCurve * Math.sin((fy) * TWO_PI * 0.5);
        const nx = fx - 0.5 - bend;
        // Teardrop: narrows toward the top (smaller half-width near tip).
        const taper = 0.5 + 0.5 * fy;
        const dMotif = Math.sqrt(nx * nx + ny * ny) / taper;

        const idx = (y * width + x) * 4;
        if (dMotif <= motifSize * 0.5) {
          const bandRaw = Math.floor((cxIdx + cyIdx) * colorRate + rollPhase);
          const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
