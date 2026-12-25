/**
 * cross-pulse-grid.ts — grid of cross glyphs that pulse in brightness (animated).
 *
 * Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons).
 *
 * A centered cell grid; each cell draws a plus/cross glyph (two orthogonal
 * bars). Per-cell brightness pulses via a travelling cosine wave bucketed into
 * palette bands — the wave phase is the host-resolved `pulsePhase` (default 0,
 * NO time math in the shader). Hard floor() bucketing in the static branch keeps
 * CPU generate() and the GPU u_modActive==0.0 branch byte-matched.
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

const PATTERN_NAME = 'cross-pulse-grid';

const PALETTE_SIZE = 8;
const BASE_CELL = 52;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // Cross arm half-thickness as fraction of half-cell.
  {
    type: 'slider',
    key: 'armThickness',
    label: 'Arm Thickness',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Cross arm length as fraction of half-cell.
  {
    type: 'slider',
    key: 'armLength',
    label: 'Arm Length',
    min: 0.3,
    max: 1,
    step: 0.01,
    defaultValue: 0.8,
  },
  // Pulse brightness levels (palette buckets cycled through).
  {
    type: 'slider',
    key: 'pulseLevels',
    label: 'Pulse Levels',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — crosses cycle through palette[0..7]
export const crossPulseGrid: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Cross Pulse Grid',
  description: 'Grid of crosses pulsing through palette bands — minimal GPU cost',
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
    loadFragSource: () => import('./cross-pulse-grid.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const armThickness = getParam(options, paramDefs, 'armThickness');
      const armLength = getParam(options, paramDefs, 'armLength');
      const pulseLevels = getParam(options, paramDefs, 'pulseLevels');
      return {
        u_cell: Math.fround(BASE_CELL / granularity),
        u_pulsePhase: pulsePhase,
        u_armThickness: armThickness,
        u_armLength: armLength,
        u_pulseLevels: pulseLevels,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const armThickness = getParam(options, paramDefs, 'armThickness');
    const armLength = getParam(options, paramDefs, 'armLength');
    const pulseLevels = getParam(options, paramDefs, 'pulseLevels');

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
        // Cross glyph: union of horizontal and vertical bars.
        const inH = ay < armThickness * 0.5 && ax < armLength * 0.5;
        const inV = ax < armThickness * 0.5 && ay < armLength * 0.5;

        let r = bgr;
        let g = bgg;
        let b = bgb;
        if (inH || inV) {
          // Travelling cosine wave along cell-center coordinate, bucketed.
          const wave = 0.5 + 0.5 * Math.cos((ci + cj) * 0.7 - pulsePhase * TWO_PI);
          const levelRaw = Math.min(pulseLevels - 1, Math.floor(wave * pulseLevels));
          const bucket = ((levelRaw + 1) % PALETTE_SIZE + PALETTE_SIZE) % PALETTE_SIZE;
          const safe = bucket === 0 ? 1 : bucket;
          [r, g, b] = colors[safe];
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
