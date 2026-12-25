/**
 * hue-drift-wash.ts — stepped palette hue-cycling wash (animated GLSL pattern)
 *
 * Foundations Basics Wave 1, batch basic-141 (epic pgen#2934).
 *
 * Tiles the canvas into a coarse grid and hard-buckets each cell to a palette
 * index derived from its grid coordinate plus a host-resolved phase
 * (`cyclePhase`). As the phase ramps, every cell steps through the palette in
 * lockstep, reading as a flat hue cycle across the whole field. Default 0 ⇒
 * static. The shader contains NO time math.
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

const PATTERN_NAME = 'hue-drift-wash';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cyclePhase',
    label: 'Cycle Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Coarse grid divisions across the short edge.
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // How fast the palette index advances per diagonal step.
  {
    type: 'slider',
    key: 'cycleSlope',
    label: 'Cycle Slope',
    min: 0,
    max: 4,
    step: 0.1,
    defaultValue: 1,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  cyclePhase: {
    paramKey: 'cyclePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — grid cells cycle through palette[0..7]
export const hueDriftWash: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Hue Drift Wash',
  description: 'A coarse grid whose cells step through the palette in lockstep — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two floor() + a couple of arith ops per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.4, composite_4_p75_ms: 0.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./hue-drift-wash.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cyclePhase = getParam(options, paramDefs, 'cyclePhase');
      const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
      const cycleSlope = getParam(options, paramDefs, 'cycleSlope');
      return {
        u_cyclePhase: cyclePhase,
        u_gridDivisions: gridDivisions,
        u_cycleSlope: cycleSlope,
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cyclePhase = getParam(options, paramDefs, 'cyclePhase');
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const cycleSlope = getParam(options, paramDefs, 'cycleSlope');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    // Cells per short edge, granularity folded in (higher = larger cells).
    const cells = Math.fround(gridDivisions / granularity);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = Math.floor(Math.fround(Math.fround(y / shortEdge) * cells));
      for (let x = 0; x < width; x++) {
        const gx = Math.floor(Math.fround(Math.fround(x / shortEdge) * cells));

        // Diagonal index plus host-resolved phase, hard bucket.
        const sel = Math.fround(
          Math.fround(Math.fround(gx + gy) * cycleSlope) + cyclePhase,
        );
        const bucketRaw = Math.floor(sel);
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
