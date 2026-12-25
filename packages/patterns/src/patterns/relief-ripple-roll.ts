/**
 * relief-ripple-roll.ts — concentric relief ripples rolling outward like a
 * shaded height-field (animated GLSL pattern).
 *
 * 3D & Dimensional family, batch basic-174 (animated CPU↔GPU twin).
 *
 * Each pixel's distance from the canvas center feeds a radial sine height field.
 * The height is quantised into contour bands (palette colour) and shaded by the
 * field's slope so ridges and troughs read as an embossed relief surface. A
 * modulatable `ripplePhase` rolls the wavefronts outward. The shader contains NO
 * time math — ripplePhase is host-resolved per frame.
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

const PATTERN_NAME = 'relief-ripple-roll';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = static) ──────────────────────────────────────
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ────────────────
  // Ripple frequency (number of rings across the radius). Folded with granularity.
  {
    type: 'slider',
    key: 'rippleFreq',
    label: 'Ripple Frequency',
    min: 1,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Contour band count quantising the height field.
  {
    type: 'slider',
    key: 'bands',
    label: 'Contour Bands',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  // Relief shade strength (emboss contrast from the field slope).
  {
    type: 'slider',
    key: 'relief',
    label: 'Relief',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full wave period per loop → seamless outward roll
  },
};

// scheme-mode: indexed — contour bands cycle through palette[0..7]
export const reliefRippleRoll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Relief Ripple Roll',
  description: 'Concentric relief ripples rolling outward as a shaded height-field',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sqrt + sin + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./relief-ripple-roll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
      const rippleFreq = getParam(options, paramDefs, 'rippleFreq');
      const bands = getParam(options, paramDefs, 'bands');
      const relief = getParam(options, paramDefs, 'relief');

      return {
        u_ripplePhase: ripplePhase,
        u_rippleFreq: rippleFreq * granularity, // rippleFreq + granularity folded
        u_bands: bands,
        u_relief: relief,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
    const rippleFreq = getParam(options, paramDefs, 'rippleFreq') * granularity;
    const bands = getParam(options, paramDefs, 'bands');
    const relief = getParam(options, paramDefs, 'relief');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const radius = Math.sqrt(px * px + py * py);

        // Radial height field; phase rolls wavefronts outward.
        const wavePos = radius * rippleFreq - ripplePhase;
        const heightF = 0.5 + 0.5 * Math.sin(wavePos * TWO_PI);

        // Contour band → hard floor() bucket.
        const band = Math.floor(heightF * bands);
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Relief shade from the field slope (cos = derivative of sin).
        const slope = Math.cos(wavePos * TWO_PI);
        const dark = 1 - relief * 0.5 * (1 - slope);

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * dark;
        data[idx + 1] = cg * dark;
        data[idx + 2] = cb * dark;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
