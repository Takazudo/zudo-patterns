/**
 * loom-shuttle-glide-pass.ts — animated plain-weave with a bright shuttle pass
 *
 * Structure (epic pgen#2956), sub pgen#2970 — family textiles-weaves.
 *
 * Renders an over/under plain weave on a square cell grid. A bright "shuttle"
 * band sweeps horizontally across the weft rows; cells the shuttle currently
 * occupies are lifted to a highlight color. Motion comes from the modulatable
 * `shuttlePass` phase (host-resolved per frame) — NO time math in the shader.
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

const PATTERN_NAME = 'loom-shuttle-glide-pass';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host runs resolveModulatedParams before buildUniforms /
  // generate(); default 0 = neutral static output (Convention 2). No time math.
  {
    type: 'slider',
    key: 'shuttlePass',
    label: 'Shuttle Pass',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // Structural sliders — seedRandomize:false (0 PRNG draws, not modulatable).
  {
    type: 'slider',
    key: 'weaveCells',
    label: 'Weave Cells',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'shuttleWidth',
    label: 'Shuttle Width',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.2,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 sweeps the shuttle across the full width once per 4s
 * loop. Integer rate guarantees a seamless return to the start value.
 */
const defaultModulations: Record<string, ParamModulation> = {
  shuttlePass: {
    paramKey: 'shuttlePass',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — weave threads cycle through palette[0..7]
export const loomShuttleGlidePass: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Loom Shuttle Glide Pass',
  description: 'Plain weave with a bright shuttle band gliding across the weft',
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
    loadFragSource: () => import('./loom-shuttle-glide-pass.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shuttlePass = getParam(options, paramDefs, 'shuttlePass');
      const weaveCells = getParam(options, paramDefs, 'weaveCells');
      const shuttleWidth = getParam(options, paramDefs, 'shuttleWidth');
      return {
        u_cells: weaveCells * granularity,
        u_shuttlePass: shuttlePass,
        u_shuttleWidth: shuttleWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = getParam(options, paramDefs, 'weaveCells') * granularity;
    const shuttlePass = getParam(options, paramDefs, 'shuttlePass');
    const shuttleWidth = getParam(options, paramDefs, 'shuttleWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / shortEdge;
      for (let x = 0; x < width; x++) {
        const u = x / shortEdge;

        const cx = Math.floor(u * cells);
        const cy = Math.floor(v * cells);

        // Over/under weave parity selects warp vs weft thread color.
        const over = ((cx + cy) % 2 + 2) % 2;
        const baseBucket = over === 0 ? 1 : 2;

        // Shuttle band centered on shuttlePass, wrapping in u.
        const du = Math.abs(((u % 1) + 1) % 1 - shuttlePass);
        const dist = Math.min(du, 1 - du);
        const lit = dist < shuttleWidth ? 1 : 0;

        const bucket = lit === 1 ? 4 : baseBucket;

        const [cr, cg, cb] = colors[bucket % PALETTE_SIZE];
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
