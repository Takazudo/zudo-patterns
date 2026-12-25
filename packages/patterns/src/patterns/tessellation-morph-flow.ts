/**
 * tessellation-morph-flow.ts — morphing triangle tessellation (animated GLSL)
 *
 * Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds family).
 *
 * A sheared triangular tessellation (rhombus split into two triangles) whose
 * palette banding flows along the lattice driven by `morphPhase`. A fixed shear
 * gives the woven, morphing tessellation read. Integer floor-bucket math (no
 * sin-hash) keeps CPU↔GPU byte parity robust. NO time math — host-resolved.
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

const PATTERN_NAME = 'tessellation-morph-flow';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'morphPhase',
    label: 'Morph Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Triangle cells across the short edge.
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 10,
  },
  // Lattice shear — controls the tessellation slant.
  {
    type: 'slider',
    key: 'shear',
    label: 'Shear',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Band shift contributed by the upper/lower triangle half.
  {
    type: 'slider',
    key: 'triStep',
    label: 'Triangle Step',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  morphPhase: {
    paramKey: 'morphPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — tessellation tiles cycle through palette[0..7]
export const tessellationMorphFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tessellation Morph Flow',
  description: 'Sheared triangular tessellation whose colors flow and morph',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.4, composite_4_p75_ms: 0.7 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tessellation-morph-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const morphPhase = getParam(options, paramDefs, 'morphPhase');
      const cellCount = getParam(options, paramDefs, 'cellCount');
      const shear = getParam(options, paramDefs, 'shear');
      const triStep = getParam(options, paramDefs, 'triStep');
      return {
        u_cellScale: Math.fround(cellCount / granularity),
        u_morphPhase: morphPhase,
        u_shear: shear,
        u_triStep: triStep,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const morphPhase = getParam(options, paramDefs, 'morphPhase');
    const cellCount = getParam(options, paramDefs, 'cellCount');
    const shear = getParam(options, paramDefs, 'shear');
    const triStep = getParam(options, paramDefs, 'triStep');

    const cellScale = Math.fround(cellCount / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y / shortEdge) * cellScale;
      for (let x = 0; x < width; x++) {
        let ux = (x / shortEdge) * cellScale;
        // Shear columns to slant the lattice into a triangular tessellation.
        ux += uy * shear;

        const cellX = Math.floor(ux);
        const cellY = Math.floor(uy);
        const lx = ux - cellX;
        const ly = uy - cellY;

        // Upper-left vs lower-right triangle of the rhombus.
        const tri = lx + ly < 1 ? 0 : 1;

        const band = cellX + cellY + tri * triStep + morphPhase;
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
