/**
 * contour-morph-drift.ts — drifting topographic contour bands (animated GLSL pattern)
 *
 * Maps & Terrain family, batch basic-194 (epic pgen#2960).
 *
 * Builds a smooth scalar "elevation" field from a sum of two low-frequency sine
 * ridges, quantizes it into discrete contour bands (floor → palette bucket), and
 * drifts the whole field with a modulatable phase param (`contourPhase`) so the
 * contour lines slowly morph and migrate — like an isobar map breathing. The
 * shader contains NO time math: `contourPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'contour-morph-drift';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = neutral/static, Convention 2) ───────────────
  {
    type: 'slider',
    key: 'contourPhase',
    label: 'Contour Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of contour bands the elevation field is sliced into.
  {
    type: 'slider',
    key: 'contourBands',
    label: 'Contour Bands',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Base spatial frequency of the elevation ridges.
  {
    type: 'slider',
    key: 'ridgeFreq',
    label: 'Ridge Frequency',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2.2,
  },
  // Cross-ridge warp amount — higher twists contour lines together.
  {
    type: 'slider',
    key: 'warpAmount',
    label: 'Warp Amount',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  contourPhase: {
    paramKey: 'contourPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full band-cycle per loop → seamless contour drift
  },
};

// scheme-mode: indexed — contour bands cycle through palette[0..7]
export const contourMorphDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Contour Morph Drift',
  description: 'Topographic contour bands that slowly morph and drift across the map',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two sin() + one floor bucket per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./contour-morph-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const contourPhase = getParam(options, paramDefs, 'contourPhase');
      const contourBands = getParam(options, paramDefs, 'contourBands');
      const ridgeFreq = getParam(options, paramDefs, 'ridgeFreq');
      const warpAmount = getParam(options, paramDefs, 'warpAmount');

      // Uniform order matches 'uniform float …' in contour-morph-drift.frag.
      return {
        u_ridgeFreq: ridgeFreq * granularity, // ridgeFreq + granularity folded here
        u_contourPhase: contourPhase,
        u_contourBands: contourBands,
        u_warpAmount: warpAmount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ridgeFreq = getParam(options, paramDefs, 'ridgeFreq');
    const freq = ridgeFreq * granularity;

    const contourPhase = getParam(options, paramDefs, 'contourPhase');
    const contourBands = getParam(options, paramDefs, 'contourBands');
    const warpAmount = getParam(options, paramDefs, 'warpAmount');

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

        // Elevation field: two crossed sine ridges + a diagonal warp term.
        const warp = warpAmount * Math.sin((nx + ny) * freq * TWO_PI);
        const elev =
          Math.sin(nx * freq * TWO_PI + warp) +
          Math.sin(ny * freq * TWO_PI - warp);

        // Normalize roughly to [0,1], add the drift phase, quantize to a band.
        const e01 = elev * 0.25 + 0.5 + contourPhase;
        const band = Math.floor(e01 * contourBands);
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
