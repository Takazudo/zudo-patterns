/**
 * hillshade-light-sweep.ts — sun-angle hillshade sweeping a relief map (animated)
 *
 * Maps & Terrain family, batch basic-194 (epic pgen#2960).
 *
 * Builds a sinusoidal elevation heightmap, derives a surface gradient, and shades
 * it with a directional light (Lambert dot product) whose azimuth is driven by a
 * modulatable phase param (`lightAzimuth`) so the illumination sweeps around the
 * terrain like the sun moving across the sky. The shaded value is quantized into
 * discrete relief bands (floor → palette bucket). The shader contains NO time
 * math: `lightAzimuth` is host-resolved per frame.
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

const PATTERN_NAME = 'hillshade-light-sweep';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = neutral/static, Convention 2) ───────────────
  // Light azimuth offset in turns; one full turn = sun sweeps all the way round.
  {
    type: 'slider',
    key: 'lightAzimuth',
    label: 'Light Azimuth',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of shaded relief bands the hillshade is quantized into.
  {
    type: 'slider',
    key: 'reliefBands',
    label: 'Relief Bands',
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
    defaultValue: 2.4,
  },
  // Slope exaggeration — higher steepens the surface gradient for harder shadows.
  {
    type: 'slider',
    key: 'slopeGain',
    label: 'Slope Gain',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.6,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  lightAzimuth: {
    paramKey: 'lightAzimuth',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full azimuth turn per loop → seamless sun sweep
  },
};

// scheme-mode: indexed — relief bands cycle through palette[0..7]
export const hillshadeLightSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Hillshade Light Sweep',
  description: 'Directional hillshade sweeping across a relief map like the moving sun',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a few sin()/cos() + one floor bucket per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./hillshade-light-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const lightAzimuth = getParam(options, paramDefs, 'lightAzimuth');
      const reliefBands = getParam(options, paramDefs, 'reliefBands');
      const hillFreq = getParam(options, paramDefs, 'hillFreq');
      const slopeGain = getParam(options, paramDefs, 'slopeGain');

      // Uniform order matches 'uniform float …' in hillshade-light-sweep.frag.
      return {
        u_hillFreq: hillFreq * granularity, // hillFreq + granularity folded here
        u_lightAzimuth: lightAzimuth,
        u_reliefBands: reliefBands,
        u_slopeGain: slopeGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const hillFreq = getParam(options, paramDefs, 'hillFreq');
    const freq = hillFreq * granularity;

    const lightAzimuth = getParam(options, paramDefs, 'lightAzimuth');
    const reliefBands = getParam(options, paramDefs, 'reliefBands');
    const slopeGain = getParam(options, paramDefs, 'slopeGain');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    // Light direction from the azimuth phase (in turns → radians).
    const lx = Math.cos(lightAzimuth * TWO_PI);
    const ly = Math.sin(lightAzimuth * TWO_PI);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;

        // Surface gradient of elevation = sin(x·f)·sin(y·f): analytic partials.
        const gx = slopeGain * Math.cos(nx * freq * TWO_PI) * Math.sin(ny * freq * TWO_PI);
        const gy = slopeGain * Math.sin(nx * freq * TWO_PI) * Math.cos(ny * freq * TWO_PI);

        // Lambert shade = light·(-gradient), remapped to [0,1].
        const shade = (lx * -gx + ly * -gy) * 0.5 + 0.5;

        const band = Math.floor(shade * reliefBands);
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
