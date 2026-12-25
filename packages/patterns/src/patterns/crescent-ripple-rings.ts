/**
 * crescent-ripple-rings.ts — offset crescent ripple rings expanding (animated GLSL).
 *
 * Cultural Patterns +20, Wave 5, batch basic-180, sub pgen#2993
 * (family: islamic-arabesque).
 *
 * Two concentric polar fields offset from each other carve a crescent (hilal)
 * profile; the radius band index expands outward via the host-resolved
 * `rippleOffset` param so the crescents read as ripples emanating from the
 * focal point. The shader contains NO time math — the phase is host-resolved.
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

const PATTERN_NAME = 'crescent-ripple-rings';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'rippleOffset',
    label: 'Ripple Expand',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Ripple ring density. Default 10 ≡ old constant. Folded with granularity.
  {
    type: 'slider',
    key: 'rippleDensity',
    label: 'Ripple Density',
    min: 2,
    max: 28,
    step: 0.5,
    defaultValue: 10,
  },
  // Crescent offset — how far the second field is shifted to carve the hilal.
  {
    type: 'slider',
    key: 'crescentShift',
    label: 'Crescent Shift',
    min: 0,
    max: 0.5,
    step: 0.005,
    defaultValue: 0.18,
  },
  // Crescent sharpness — power applied to the offset-radius difference.
  {
    type: 'slider',
    key: 'crescentSharp',
    label: 'Crescent Sharpness',
    min: 0.2,
    max: 4,
    step: 0.05,
    defaultValue: 1.5,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  rippleOffset: {
    paramKey: 'rippleOffset',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — crescent rings cycle through palette[0..7]
export const crescentRippleRings: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Crescent Ripple Rings',
  description: 'Offset crescent (hilal) ripple rings expanding outward',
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
    loadFragSource: () => import('./crescent-ripple-rings.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rippleOffset = getParam(options, paramDefs, 'rippleOffset');
      const rippleDensity = getParam(options, paramDefs, 'rippleDensity');
      const crescentShift = getParam(options, paramDefs, 'crescentShift');
      const crescentSharp = getParam(options, paramDefs, 'crescentSharp');
      return {
        u_rippleK: rippleDensity * granularity,
        u_rippleOffset: rippleOffset,
        u_crescentShift: crescentShift,
        u_crescentSharp: crescentSharp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rippleDensity = getParam(options, paramDefs, 'rippleDensity');
    const rippleK = rippleDensity * granularity;
    const rippleOffset = getParam(options, paramDefs, 'rippleOffset');
    const crescentShift = getParam(options, paramDefs, 'crescentShift');
    const crescentSharp = getParam(options, paramDefs, 'crescentSharp');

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

        // Primary radial field about the center.
        const r1 = Math.sqrt(px * px + py * py);
        // Second field offset along +x carves the crescent profile.
        const ox = px - crescentShift;
        const r2 = Math.sqrt(ox * ox + py * py);

        // Crescent metric: difference of the two fields, sharpened.
        const diff = r1 - r2;
        const cres = Math.sign(diff) * Math.pow(Math.abs(diff), crescentSharp);

        // Ring band, expanding outward.
        const band = (r1 + cres) * rippleK - rippleOffset;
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
