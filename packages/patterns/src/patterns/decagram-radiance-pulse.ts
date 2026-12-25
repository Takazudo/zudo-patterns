/**
 * decagram-radiance-pulse.ts — ten-point star radiance rings (animated GLSL).
 *
 * Cultural Patterns +20, Wave 5, batch basic-180, sub pgen#2993
 * (family: islamic-arabesque).
 *
 * Polar field about the canvas center. A ten-point star metric (radius modulated
 * by cos(points·angle)) defines concentric "radiance" rings; the ring band index
 * scrolls outward via the host-resolved `radiancePhase` param to read as light
 * pulsing from the central rosette. The shader contains NO time math — the phase
 * is resolved host-side per frame.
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

const PATTERN_NAME = 'decagram-radiance-pulse';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

// Tiny radius floor so the very center stays finite. Technical epsilon — kept hardcoded.
const RADIUS_FLOOR = 0.0025;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Outward ring scroll. Host runs resolveModulatedParams BEFORE buildUniforms /
  // generate(); default MUST be 0 (neutral = static, Convention 2). NO time math.
  {
    type: 'slider',
    key: 'radiancePhase',
    label: 'Radiance Pulse',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Ten-point star → 10 points. Drives the star metric lobes.
  {
    type: 'slider',
    key: 'starPoints',
    label: 'Star Points',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 10,
  },
  // Star lobe amplitude — how sharply the rings notch inward at each point.
  {
    type: 'slider',
    key: 'starAmp',
    label: 'Star Sharpness',
    min: 0,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.28,
  },
  // Ring band density. Default 9 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'ringDensity',
    label: 'Ring Density',
    min: 2,
    max: 24,
    step: 0.5,
    defaultValue: 9,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps radiancePhase across one full ring period per 4s
 * loop → continuous outward pulse. Integer rate + depth=1 ⇒ seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  radiancePhase: {
    paramKey: 'radiancePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — radiance rings cycle through palette[0..7]
export const decagramRadiancePulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Decagram Radiance Pulse',
  description: 'Ten-point star with concentric radiance rings pulsing outward',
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
    loadFragSource: () => import('./decagram-radiance-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const radiancePhase = getParam(options, paramDefs, 'radiancePhase');
      const starPoints = getParam(options, paramDefs, 'starPoints');
      const starAmp = getParam(options, paramDefs, 'starAmp');
      const ringDensity = getParam(options, paramDefs, 'ringDensity');
      return {
        u_ringK: ringDensity * granularity,
        u_radiancePhase: radiancePhase,
        u_starPoints: starPoints,
        u_starAmp: starAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringDensity = getParam(options, paramDefs, 'ringDensity');
    const ringK = ringDensity * granularity;
    const radiancePhase = getParam(options, paramDefs, 'radiancePhase');
    const starPoints = getParam(options, paramDefs, 'starPoints');
    const starAmp = getParam(options, paramDefs, 'starAmp');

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

        const r = Math.max(Math.sqrt(px * px + py * py), RADIUS_FLOOR);
        const angle = Math.atan2(py, px);

        // Star metric: radius scaled by the star lobe profile.
        const lobe = 1 + starAmp * Math.cos(starPoints * angle);
        const starR = r / lobe;

        // Ring band coordinate, scrolling outward.
        const band = starR * ringK - radiancePhase;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Gentle darken toward the rim so the center radiates brightest.
        const dark = 1 / (1 + r * 0.6);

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
