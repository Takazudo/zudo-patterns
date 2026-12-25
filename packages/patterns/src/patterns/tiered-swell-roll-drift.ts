/**
 * tiered-swell-roll-drift — layered parallax swell silhouettes drifting (animated)
 *
 * Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934.
 *
 * Several back-to-front layers of swell, each a sine horizon at its own depth,
 * amplitude and drift rate. A pixel is colored by the front-most layer whose
 * horizon is above it (painter's occlusion), giving overlapping rolling swells.
 * The layers drift horizontally at parallax rates from one host-resolved
 * `driftPhase` param (default 0). Layer membership is a hard test so CPU
 * generate() byte-matches the GPU u_modActive==0.0 static branch. No time math.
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

const PATTERN_NAME = 'tiered-swell-roll-drift';
const PALETTE_SIZE = 8;

// Fixed number of parallax swell layers (front-most wins). Unrolled to 5 on both
// twins so CPU and GPU iterate identically.
const LAYERS = 5;
const BASE_WAVELENGTH = 260;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — horizontal drift (pixels); host-resolved, default 0.
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -1024,
    max: 1024,
    step: 0.5,
    defaultValue: 0,
  },
  // Structural — swell amplitude of the front layer (pixels). Back layers scale down.
  {
    type: 'slider',
    key: 'swellAmp',
    label: 'Swell Amplitude',
    min: 10,
    max: 90,
    step: 1,
    defaultValue: 44,
  },
  // Structural — vertical spread of the layer horizons across the canvas (0..1).
  {
    type: 'slider',
    key: 'layerSpread',
    label: 'Layer Spread',
    min: 0.3,
    max: 1,
    step: 0.01,
    defaultValue: 0.8,
  },
  // Structural — parallax factor: how much faster the front layer drifts vs back.
  {
    type: 'slider',
    key: 'parallax',
    label: 'Parallax',
    min: 1,
    max: 4,
    step: 0.05,
    defaultValue: 2,
  },
  granularityParam(),
];

/** Sawtooth LFO drifts the layers one front-layer wavelength per 4s loop. */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [BASE_WAVELENGTH],
  },
};

// scheme-mode: indexed — each swell layer takes a distinct palette index
export const tieredSwellRollDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tiered Swell Roll Drift',
  description: 'Layered parallax swell silhouettes drifting across each other',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a fixed 5-layer sine test per pixel, no fbm, bounded loop.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 1.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tiered-swell-roll-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const swellAmp = getParam(options, paramDefs, 'swellAmp');
      const layerSpread = getParam(options, paramDefs, 'layerSpread');
      const parallax = getParam(options, paramDefs, 'parallax');

      return {
        u_wavelength: BASE_WAVELENGTH / granularity, // granularity folded here
        u_driftPhase: driftPhase,
        u_swellAmp: swellAmp,
        u_layerSpread: layerSpread,
        u_parallax: parallax,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const wavelength = BASE_WAVELENGTH / granularity;
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const swellAmp = getParam(options, paramDefs, 'swellAmp');
    const layerSpread = getParam(options, paramDefs, 'layerSpread');
    const parallax = getParam(options, paramDefs, 'parallax');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Walk front (l=0) to back (l=LAYERS-1); first covering layer wins.
        let colorIdx = 0; // background sky if no layer covers
        for (let l = 0; l < LAYERS; l++) {
          const f = l / (LAYERS - 1); // 0 (front) .. 1 (back)
          // Front layer sits low + large amplitude + fast drift; back is high/small/slow.
          const baseLine = height * (1 - layerSpread * (1 - f)) - height * 0.05;
          const amp = swellAmp * (1 - 0.6 * f);
          const speed = parallax - (parallax - 1) * f; // front fastest
          const wl = wavelength * (1 + 0.5 * f);
          const horizon =
            baseLine + amp * Math.sin(TWO_PI * (x + driftPhase * speed) / wl + f * 1.7);
          if (y >= horizon) {
            colorIdx = 1 + (l % (PALETTE_SIZE - 1));
            break;
          }
        }

        const [cr, cg, cb] = colors[colorIdx];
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
