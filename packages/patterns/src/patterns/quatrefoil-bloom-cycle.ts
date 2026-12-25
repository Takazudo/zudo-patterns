/**
 * quatrefoil-bloom-cycle.ts — quatrefoil lobed rosette bands blooming (animated GLSL).
 *
 * Cultural Patterns +20, Wave 5, batch basic-180, sub pgen#2993
 * (family: islamic-arabesque).
 *
 * A multi-lobed quatrefoil metric (radius modulated by |cos(lobes·angle/2)|)
 * about the canvas center forms petal rings; the ring band index cycles inward
 * via the host-resolved `bloomCycle` param so the rosette appears to bloom and
 * unbloom. The shader contains NO time math.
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

const PATTERN_NAME = 'quatrefoil-bloom-cycle';

const PALETTE_SIZE = 8;

// Tiny radius floor so the center stays finite. Technical epsilon — kept hardcoded.
const RADIUS_FLOOR = 0.0025;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'bloomCycle',
    label: 'Bloom Cycle',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Quatrefoil → 4 lobes. Drives the petal count.
  {
    type: 'slider',
    key: 'lobes',
    label: 'Petal Lobes',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 4,
  },
  // Lobe depth — how deeply the petals notch the rings.
  {
    type: 'slider',
    key: 'lobeDepth',
    label: 'Lobe Depth',
    min: 0,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.4,
  },
  // Petal ring density. Default 8 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'petalDensity',
    label: 'Petal Density',
    min: 2,
    max: 24,
    step: 0.5,
    defaultValue: 8,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  bloomCycle: {
    paramKey: 'bloomCycle',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — petal rings cycle through palette[0..7]
export const quatrefoilBloomCycle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Quatrefoil Bloom Cycle',
  description: 'Multi-lobed quatrefoil rosette rings blooming inward and out',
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
    loadFragSource: () => import('./quatrefoil-bloom-cycle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bloomCycle = getParam(options, paramDefs, 'bloomCycle');
      const lobes = getParam(options, paramDefs, 'lobes');
      const lobeDepth = getParam(options, paramDefs, 'lobeDepth');
      const petalDensity = getParam(options, paramDefs, 'petalDensity');
      return {
        u_petalK: petalDensity * granularity,
        u_bloomCycle: bloomCycle,
        u_lobes: lobes,
        u_lobeDepth: lobeDepth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const petalDensity = getParam(options, paramDefs, 'petalDensity');
    const petalK = petalDensity * granularity;
    const bloomCycle = getParam(options, paramDefs, 'bloomCycle');
    const lobes = getParam(options, paramDefs, 'lobes');
    const lobeDepth = getParam(options, paramDefs, 'lobeDepth');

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

        // Quatrefoil metric: radius modulated by the lobe profile.
        const lobe = 1 - lobeDepth * Math.abs(Math.cos((lobes * angle) / 2));
        const petalR = r * lobe;

        // Petal ring band, cycling inward.
        const band = petalR * petalK - bloomCycle;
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
