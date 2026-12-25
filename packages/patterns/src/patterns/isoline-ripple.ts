/**
 * isoline-ripple.ts — radiating isoline rings rippling outward (animated)
 *
 * Maps & Terrain family, batch basic-194 (epic pgen#2960).
 *
 * Draws topographic isolines as concentric rings of a scalar field built from
 * radial distance plus an angular lobe term, banded into discrete contour rings
 * (floor → palette bucket). A modulatable phase param (`ripplePhase`) shifts the
 * field so the rings ripple outward from the center like a stone dropped in a
 * pond redrawn as a contour map. The shader contains NO time math: `ripplePhase`
 * is host-resolved per frame.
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

const PATTERN_NAME = 'isoline-ripple';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = neutral/static, Convention 2) ───────────────
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of concentric isoline rings per unit radius.
  {
    type: 'slider',
    key: 'isolineCount',
    label: 'Isoline Count',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  // Number of angular lobes that deform the otherwise-circular rings.
  {
    type: 'slider',
    key: 'lobeCount',
    label: 'Lobe Count',
    min: 0,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  // Lobe amplitude — how far the rings bulge along the angular lobes.
  {
    type: 'slider',
    key: 'lobeAmp',
    label: 'Lobe Amount',
    min: 0,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full ring period per loop → seamless outward ripple
  },
};

// scheme-mode: indexed — isoline rings cycle through palette[0..7]
export const isolineRipple: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Isoline Ripple',
  description: 'Topographic isolines rippling outward from the center like a contour pond',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sqrt + atan + sin + floor per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./isoline-ripple.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
      const isolineCount = getParam(options, paramDefs, 'isolineCount');
      const lobeCount = getParam(options, paramDefs, 'lobeCount');
      const lobeAmp = getParam(options, paramDefs, 'lobeAmp');

      // Uniform order matches 'uniform float …' in isoline-ripple.frag.
      return {
        u_isolineCount: isolineCount * granularity, // isolineCount + granularity
        u_ripplePhase: ripplePhase,
        u_lobeCount: lobeCount,
        u_lobeAmp: lobeAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const isolineCount = getParam(options, paramDefs, 'isolineCount');
    const rings = isolineCount * granularity;

    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
    const lobeCount = getParam(options, paramDefs, 'lobeCount');
    const lobeAmp = getParam(options, paramDefs, 'lobeAmp');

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

        const r = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        // Angular lobes deform the radius; ripplePhase shifts the field.
        const lobe = lobeAmp * Math.sin(angle * lobeCount);
        const field = (r + lobe + ripplePhase) * rings;

        const band = Math.floor(field);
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
