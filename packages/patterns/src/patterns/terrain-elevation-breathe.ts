/**
 * terrain-elevation-breathe.ts — stepped elevation terraces breathing (animated)
 *
 * Maps & Terrain family, batch basic-194 (epic pgen#2960).
 *
 * Builds a radial+sinusoidal elevation heightmap, quantizes it into stepped
 * terrace levels (floor → palette bucket) like a relief map, then expands and
 * contracts the elevation scale with a modulatable phase param (`breathePhase`)
 * so the terraces appear to breathe — rising and settling. The shader contains
 * NO time math: `breathePhase` is host-resolved per frame.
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

const PATTERN_NAME = 'terrain-elevation-breathe';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of terrace steps the heightmap is quantized into.
  {
    type: 'slider',
    key: 'terraceSteps',
    label: 'Terrace Steps',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  // Spatial frequency of the elevation hills.
  {
    type: 'slider',
    key: 'hillFreq',
    label: 'Hill Frequency',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2.0,
  },
  // Radial bias — how much elevation falls off toward the edges.
  {
    type: 'slider',
    key: 'radialBias',
    label: 'Radial Bias',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.8,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1], // sine breathe → terraces rise and settle, seamless at loop end
  },
};

// scheme-mode: indexed — terrace levels cycle through palette[0..7]
export const terrainElevationBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Terrain Elevation Breathe',
  description: 'Stepped relief terraces that rise and settle like the terrain breathing',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two sin() + sqrt + one floor bucket per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./terrain-elevation-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');
      const terraceSteps = getParam(options, paramDefs, 'terraceSteps');
      const hillFreq = getParam(options, paramDefs, 'hillFreq');
      const radialBias = getParam(options, paramDefs, 'radialBias');

      return {
        u_hillFreq: hillFreq * granularity, // hillFreq + granularity folded here
        u_breathePhase: breathePhase,
        u_terraceSteps: terraceSteps,
        u_radialBias: radialBias,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const hillFreq = getParam(options, paramDefs, 'hillFreq');
    const freq = hillFreq * granularity;

    const breathePhase = getParam(options, paramDefs, 'breathePhase');
    const terraceSteps = getParam(options, paramDefs, 'terraceSteps');
    const radialBias = getParam(options, paramDefs, 'radialBias');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        const r = Math.sqrt(nx * nx + ny * ny);
        // Heightmap: crossed hills minus a radial falloff, breathing in/out.
        const hills =
          Math.sin(nx * freq * TWO_PI) * Math.sin(ny * freq * TWO_PI);
        const elev = (hills - r * radialBias + breathePhase) * 0.5 + 0.5;

        const band = Math.floor(elev * terraceSteps);
        const bucket = ((band % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
