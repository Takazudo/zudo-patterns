/**
 * plus-grid-blink.ts — grid of plus signs that blink on and off (animated).
 *
 * Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons).
 *
 * A centered cell grid of plus/cross glyphs. Each cell has a hash-derived blink
 * offset; as the host-resolved `blinkPhase` scrolls, each plus toggles between
 * an "on" palette color and the background using a hard floor() threshold. NO
 * time math in the shader. Integer blink bucketing keeps CPU/GPU static parity.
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
import { hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'plus-grid-blink';

const PALETTE_SIZE = 8;
const BASE_CELL = 44;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blinkPhase',
    label: 'Blink Phase',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // Plus arm half-thickness as fraction of half-cell.
  {
    type: 'slider',
    key: 'armThickness',
    label: 'Arm Thickness',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.22,
  },
  // Plus arm length as fraction of half-cell.
  {
    type: 'slider',
    key: 'armLength',
    label: 'Arm Length',
    min: 0.3,
    max: 1,
    step: 0.01,
    defaultValue: 0.85,
  },
  // Fraction of the blink cycle a plus stays lit (duty).
  {
    type: 'slider',
    key: 'onFraction',
    label: 'On Fraction',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  blinkPhase: {
    paramKey: 'blinkPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — plus signs colored from palette[1..7]
export const plusGridBlink: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Plus Grid Blink',
  description: 'Grid of plus signs blinking on and off — minimal GPU cost',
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
    loadFragSource: () => import('./plus-grid-blink.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const blinkPhase = getParam(options, paramDefs, 'blinkPhase');
      const armThickness = getParam(options, paramDefs, 'armThickness');
      const armLength = getParam(options, paramDefs, 'armLength');
      const onFraction = getParam(options, paramDefs, 'onFraction');
      return {
        u_cell: Math.fround(BASE_CELL / granularity),
        u_blinkPhase: blinkPhase,
        u_armThickness: armThickness,
        u_armLength: armLength,
        u_onFraction: onFraction,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const blinkPhase = getParam(options, paramDefs, 'blinkPhase');
    const armThickness = getParam(options, paramDefs, 'armThickness');
    const armLength = getParam(options, paramDefs, 'armLength');
    const onFraction = getParam(options, paramDefs, 'onFraction');

    const cell = Math.fround(BASE_CELL / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgr, bgg, bgb] = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const gx = x / cell;
        const gy = y / cell;
        const ci = Math.floor(gx);
        const cj = Math.floor(gy);
        const lx = gx - ci - 0.5;
        const ly = gy - cj - 0.5;

        const ax = Math.abs(lx);
        const ay = Math.abs(ly);
        const inH = ay < armThickness * 0.5 && ax < armLength * 0.5;
        const inV = ax < armThickness * 0.5 && ay < armLength * 0.5;

        let r = bgr;
        let g = bgg;
        let b = bgb;
        if (inH || inV) {
          // Per-cell blink: phase + hash offset wrapped to [0,1); lit while < duty.
          const [h0, h1] = hash22(ci, cj);
          const t = h0 + blinkPhase;
          const ph = t - Math.floor(t);
          if (ph < onFraction) {
            const bucketRaw = Math.floor(h1 * 7) + 1; // palette[1..7]
            const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
            const safe = bucket === 0 ? 1 : bucket;
            [r, g, b] = colors[safe];
          }
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
