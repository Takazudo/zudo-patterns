/**
 * cafe-wall-shear.ts — sliding café-wall illusion (animated GLSL twin)
 *
 * Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984).
 *
 * Rows of alternating light/dark "bricks" with thin grey mortar lines. Each row
 * is horizontally shifted by half a brick relative to its neighbour; the eye
 * reads the parallel mortar lines as wedge-shaped (the café-wall illusion). A
 * host-resolved `shearPhase` slides the per-row offset, making the wedges crawl.
 * NO time math in the shader — `shearPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'cafe-wall-shear';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shearPhase',
    label: 'Shear Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'rows',
    label: 'Rows',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'mortar',
    label: 'Mortar Width',
    min: 0,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/** Sawtooth ramp shifts shearPhase by exactly one brick period per 4s loop. */
const defaultModulations: Record<string, ParamModulation> = {
  shearPhase: {
    paramKey: 'shearPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bricks alternate palette[1]/palette[2], mortar palette[7]
export const cafeWallShear: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Café Wall Shear',
  description: 'Sliding café-wall brickwork whose parallel mortar lines appear to wedge and crawl',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a handful of fract/floor/step ops per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./cafe-wall-shear.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shearPhase = getParam(options, paramDefs, 'shearPhase');
      const rows = getParam(options, paramDefs, 'rows');
      const mortar = getParam(options, paramDefs, 'mortar');
      return {
        u_shearPhase: shearPhase,
        u_rows: rows * granularity, // rows + granularity folded
        u_mortar: mortar,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const shearPhase = getParam(options, paramDefs, 'shearPhase');
    const rowScale = getParam(options, paramDefs, 'rows') * granularity;
    const mortar = getParam(options, paramDefs, 'mortar');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const brickA = colors[1];
    const brickB = colors[2];
    const mortarCol = colors[7];

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = (y - height / 2) / shortEdge;
      // Row index and the fractional position within the row band.
      const rowF = v * rowScale;
      const rowIdx = Math.floor(rowF);
      const rowFrac = rowF - rowIdx;
      // Parity-safe for negative rows (mirrors GLSL mod(rowIdx, 2.0)).
      const rowParity = ((rowIdx % 2) + 2) % 2;
      // Alternate rows shift by half a brick; shearPhase animates the slide.
      const rowShift = (rowParity < 1 ? 0 : 0.5) + shearPhase;

      for (let x = 0; x < width; x++) {
        const u = (x - width / 2) / shortEdge;
        const brickF = u * rowScale + rowShift;
        const brickIdx = Math.floor(brickF);
        // Parity-safe for negative indices (mirrors GLSL mod(brickIdx, 2.0)).
        const brickParity = ((brickIdx % 2) + 2) % 2;

        // Mortar lines: thin band at the top/bottom edges of each row.
        const inMortar = rowFrac < mortar * 0.5 || rowFrac > 1 - mortar * 0.5;

        const col = inMortar ? mortarCol : brickParity < 1 ? brickA : brickB;

        const idx = (y * width + x) * 4;
        data[idx] = col[0];
        data[idx + 1] = col[1];
        data[idx + 2] = col[2];
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
