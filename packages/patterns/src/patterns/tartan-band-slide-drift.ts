/**
 * tartan-band-slide-drift.ts — tartan sett that slides diagonally (animated)
 *
 * Checks & Plaids family, batch basic-145 (epic pgen#2934 Basics Wave 1).
 *
 * A tartan-style sett: warp and weft each pick a colour from a small repeating
 * stripe sequence, and the on-screen colour is the warp/weft mix bucket. A
 * host-resolved phase param (`slidePhase`, default 0) shifts BOTH warp and weft
 * coordinates together, so the entire sett drifts diagonally. No time math in
 * the shader; motion is host-resolved.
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

const PATTERN_NAME = 'tartan-band-slide-drift';
const PALETTE_SIZE = 8;
// Tartan sett length in stripes — repeats every SETT bands on each axis.
const SETT = 5;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'slidePhase',
    label: 'Slide Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'stripes',
    label: 'Stripe Count',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  slidePhase: {
    paramKey: 'slidePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [SETT], // one full sett repeat per loop → seamless diagonal drift
  },
};

// scheme-mode: indexed — warp/weft sett colours map to palette[0..7]
export const tartanBandSlideDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tartan Band Slide Drift',
  description: 'Tartan sett drifting diagonally across the cloth — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tartan-band-slide-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const slidePhase = getParam(options, paramDefs, 'slidePhase');
      const stripes = getParam(options, paramDefs, 'stripes');
      return {
        u_stripeScale: stripes * granularity,
        u_slidePhase: slidePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const stripes = getParam(options, paramDefs, 'stripes');
    const stripeScale = stripes * granularity;
    const slidePhase = getParam(options, paramDefs, 'slidePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      // Weft sett colour index (0..SETT-1), shifted by the slide phase.
      const weftIdx = (((Math.floor(py * stripeScale + slidePhase)) % SETT) + SETT) % SETT;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;
        const warpIdx = (((Math.floor(px * stripeScale + slidePhase)) % SETT) + SETT) % SETT;

        // Warp/weft mix bucket — overlap of two sett threads.
        const bucketRaw = warpIdx + weftIdx;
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
