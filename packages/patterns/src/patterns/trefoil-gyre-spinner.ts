/**
 * trefoil-gyre-spinner.ts — a rotating trefoil-knot rosette (animated GLSL
 * pattern).
 *
 * Knots, Braids & Interlace +8 (animated), batch basic-158, epic pgen#2956 / pgen#2968.
 *
 * Maps each pixel to polar coords about the canvas center and derives a trefoil
 * lobe coordinate (3-fold rose) blended with a radial knot band. The whole
 * rosette spins via the modulatable `trefoilGyrePhase` param. The shader
 * contains NO time math — the phase is host-resolved per frame.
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

const PATTERN_NAME = 'trefoil-gyre-spinner';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_K = 4; // base radial band density before granularity fold

const paramDefs: ParamDef[] = [
  // ── Motion carrier (modulatable, default 0 = neutral static output) ─────────
  {
    type: 'slider',
    key: 'trefoilGyrePhase',
    label: 'Gyre Spin',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  {
    type: 'slider',
    key: 'lobes',
    label: 'Knot Lobes',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'lobeAmp',
    label: 'Lobe Amplitude',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  // ── B-type granularity ─────────────────────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  trefoilGyrePhase: {
    paramKey: 'trefoilGyrePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full rotation per loop → seamless spin
  },
};

// scheme-mode: indexed — knot bands cycle through palette[0..7]
export const trefoilGyreSpinner: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Trefoil Gyre Spinner',
  description: 'A rotating trefoil-knot rosette — minimal GPU cost',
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
    loadFragSource: () => import('./trefoil-gyre-spinner.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const trefoilGyrePhase = getParam(options, paramDefs, 'trefoilGyrePhase');
      const lobes = getParam(options, paramDefs, 'lobes');
      const lobeAmp = getParam(options, paramDefs, 'lobeAmp');
      return {
        u_trefoilGyrePhase: trefoilGyrePhase,
        u_radialK: BASE_K * granularity,
        u_lobes: lobes,
        u_lobeAmp: lobeAmp,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const radialK = BASE_K * granularity;
    const trefoilGyrePhase = getParam(options, paramDefs, 'trefoilGyrePhase');
    const lobes = getParam(options, paramDefs, 'lobes');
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
        const angle = Math.atan2(py, px) + trefoilGyrePhase * TWO_PI;

        // Trefoil lobe modulation: a 3-fold (lobes) rose displaces the radius.
        const lobe = lobeAmp * Math.sin(angle * lobes);
        const knot = (r + lobe) * radialK;

        const band = knot + angle / TWO_PI * lobes;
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
