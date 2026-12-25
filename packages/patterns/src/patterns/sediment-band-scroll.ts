/**
 * sediment-band-scroll.ts — stratified sediment layers scrolling (animated)
 *
 * Maps & Terrain family, batch basic-194 (epic pgen#2960).
 *
 * Renders geological strata as near-horizontal sediment layers whose boundaries
 * are gently undulated by a low-frequency tilt, banded into discrete rock layers
 * (floor → palette bucket). A modulatable phase param (`scrollPhase`) scrolls the
 * strata vertically so the layers appear to deposit/erode like an outcrop being
 * uncovered. The shader contains NO time math: `scrollPhase` is host-resolved per
 * frame.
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

const PATTERN_NAME = 'sediment-band-scroll';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = neutral/static, Convention 2) ───────────────
  {
    type: 'slider',
    key: 'scrollPhase',
    label: 'Scroll Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of sediment strata bands across the canvas.
  {
    type: 'slider',
    key: 'strataBands',
    label: 'Strata Bands',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 11,
  },
  // Tilt amplitude — how much the layer boundaries undulate.
  {
    type: 'slider',
    key: 'tiltAmp',
    label: 'Tilt Amount',
    min: 0,
    max: 1,
    step: 0.02,
    defaultValue: 0.18,
  },
  // Tilt frequency — number of undulations along the horizontal.
  {
    type: 'slider',
    key: 'tiltFreq',
    label: 'Tilt Frequency',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 1.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  scrollPhase: {
    paramKey: 'scrollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full strata period per loop → seamless vertical scroll
  },
};

// scheme-mode: indexed — sediment strata cycle through palette[0..7]
export const sedimentBandScroll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Sediment Band Scroll',
  description: 'Stratified sediment layers scrolling vertically like an uncovered outcrop',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sin() + one floor bucket per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./sediment-band-scroll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
      const strataBands = getParam(options, paramDefs, 'strataBands');
      const tiltAmp = getParam(options, paramDefs, 'tiltAmp');
      const tiltFreq = getParam(options, paramDefs, 'tiltFreq');

      // Uniform order matches 'uniform float …' in sediment-band-scroll.frag.
      return {
        u_strataBands: strataBands * granularity, // strataBands + granularity
        u_scrollPhase: scrollPhase,
        u_tiltAmp: tiltAmp,
        u_tiltFreq: tiltFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const strataBands = getParam(options, paramDefs, 'strataBands');
    const bands = strataBands * granularity;

    const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
    const tiltAmp = getParam(options, paramDefs, 'tiltAmp');
    const tiltFreq = getParam(options, paramDefs, 'tiltFreq');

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

        // Tilt undulates the layer boundaries; scrollPhase scrolls vertically.
        const tilt = tiltAmp * Math.sin(nx * tiltFreq * TWO_PI);
        const strata = (ny + tilt + scrollPhase) * bands;

        const band = Math.floor(strata);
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
