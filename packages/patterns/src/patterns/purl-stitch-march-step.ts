/**
 * purl-stitch-march-step.ts — knit stitch grid with a marching active row
 *
 * Structure (epic pgen#2956), sub pgen#2970 — family textiles-weaves.
 *
 * Renders a knit fabric as a grid of V-shaped stitches (chevron per cell). One
 * "active" row of stitches is highlighted and marches down the fabric as the
 * `stitchMarch` phase advances. Phase is host-resolved per frame — NO time math.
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

const PATTERN_NAME = 'purl-stitch-march-step';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'stitchMarch',
    label: 'Stitch March',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'stitchRows',
    label: 'Stitch Rows',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'stitchSharp',
    label: 'Stitch Sharpness',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.28,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  stitchMarch: {
    paramKey: 'stitchMarch',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — knit stitches cycle through palette[0..7]
export const purlStitchMarchStep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Purl Stitch March Step',
  description: 'Knit V-stitch grid with a highlighted row marching down the fabric',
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
    loadFragSource: () => import('./purl-stitch-march-step.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const stitchMarch = getParam(options, paramDefs, 'stitchMarch');
      const stitchRows = getParam(options, paramDefs, 'stitchRows');
      const stitchSharp = getParam(options, paramDefs, 'stitchSharp');
      return {
        u_rows: stitchRows * granularity,
        u_stitchMarch: stitchMarch,
        u_stitchSharp: stitchSharp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rows = getParam(options, paramDefs, 'stitchRows') * granularity;
    const stitchMarch = getParam(options, paramDefs, 'stitchMarch');
    const stitchSharp = getParam(options, paramDefs, 'stitchSharp');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / shortEdge;
      const rowCoord = v * rows;
      const row = Math.floor(rowCoord);
      const fy = rowCoord - row;
      for (let x = 0; x < width; x++) {
        const u = x / shortEdge;
        const colCoord = u * rows;
        const fx = colCoord - Math.floor(colCoord);

        // V-stitch: chevron — color depends on whether pixel is on the V arms.
        const arm = Math.abs(fx - 0.5) * 2; // 0 center .. 1 edges
        const onArm = Math.abs(fy - arm) < stitchSharp ? 1 : 0;
        const baseBucket = onArm === 1 ? 1 : 2;

        // Active marching row.
        const activeRow = Math.floor(stitchMarch * rows);
        const isActive = ((row % rows) + rows) % rows === ((activeRow % rows) + rows) % rows ? 1 : 0;

        const bucket = isActive === 1 ? 4 : baseBucket;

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
