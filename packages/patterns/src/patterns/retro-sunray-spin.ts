/**
 * retro-sunray-spin — Retro sunburst of alternating rays radiating from the
 * center, slowly spinning (animated GLSL pattern).
 *
 * Art Movements & Retro family, batch basic-190 (epic pgen#2960).
 *
 * The classic 70s sunburst: the plane is divided into alternating wedge rays
 * about the center. A host-resolved `spinPhase` rotates the whole ray fan so the
 * sunburst turns. Rays darken toward the rim for a subtle vignette. The shader
 * contains NO time math.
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

const PATTERN_NAME = 'retro-sunray-spin';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved spin rotation (radians). Default 0 = static.
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of ray pairs around the sun. Default 12. Folded by granularity.
  {
    type: 'slider',
    key: 'rays',
    label: 'Rays',
    min: 3,
    max: 40,
    step: 1,
    defaultValue: 12,
  },
  // Rim darkening rate. Default 1.4.
  {
    type: 'slider',
    key: 'rimDarken',
    label: 'Rim Darken',
    min: 0,
    max: 4,
    step: 0.1,
    defaultValue: 1.4,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps spinPhase over one full revolution (2π) per 4s
 * loop. Integer rate + 2π depth → the sunburst returns to itself at the seam.
 * Because rays alternate in pairs, the angular period is 2π/rays, but a full 2π
 * spin is always a whole number of ray periods (loopable: true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — rays alternate palette colors; bg = palette[0]
export const retroSunraySpin: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Retro Sunray Spin',
  description: 'Retro sunburst of alternating rays radiating from a slowly spinning center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': polar mapping + atan + a couple of arith ops, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./retro-sunray-spin.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const rays = getParam(options, paramDefs, 'rays');
      const rimDarken = getParam(options, paramDefs, 'rimDarken');

      // Granularity folds into the ray count (busier sunburst).
      return {
        u_rays: rays * granularity,
        u_rimDarken: rimDarken,
        u_spinPhase: spinPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const spinPhase = getParam(options, paramDefs, 'spinPhase');
    const rays = getParam(options, paramDefs, 'rays') * granularity;
    const rimDarken = getParam(options, paramDefs, 'rimDarken');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const radius = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);
        // Spin the angle, then map to [0,1).
        const ang01 = (angle - spinPhase) / TWO_PI + 0.5;

        // Ray index — integer wedge around the sun.
        const rayRaw = Math.floor(ang01 * rays);
        const rayParity = ((rayRaw % 2) + 2) % 2;

        // Rim darkening toward the edge.
        const dark = 1 / (1 + radius * rimDarken);

        let r: number;
        let g: number;
        let b: number;
        if (rayParity === 0) {
          // Lit ray — color cycles by ray index.
          const colorIdx = (((rayRaw % 7) + 7) % 7) + 1; // 1..7
          const [cr, cg, cb] = colors[colorIdx];
          r = cr * dark;
          g = cg * dark;
          b = cb * dark;
        } else {
          r = bg[0] * dark;
          g = bg[1] * dark;
          b = bg[2] * dark;
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
