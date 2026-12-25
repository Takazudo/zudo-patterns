/**
 * vine-tendril-creep.ts — climbing vines with creeping tendrils (animated GLSL).
 *
 * GLSL Animated Patterns — nature-animal batch basic-170.
 *
 * Rows of horizontal vines snake across the field as a sine of (x + rowPhase);
 * a modulatable `creepPhase` shifts every vine's serpentine wave so the whole
 * mat of tendrils appears to creep forward. A pixel is "vine" when its vertical
 * distance to the nearest snaking stem is within the stem half-thickness.
 * Palette band cycles by row. NO time math — `creepPhase` is host-resolved.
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

const PATTERN_NAME = 'vine-tendril-creep';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'creepPhase',
    label: 'Creep Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Number of vine rows.
  {
    type: 'slider',
    key: 'rows',
    label: 'Rows',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Serpentine wave count across the width.
  {
    type: 'slider',
    key: 'waveCount',
    label: 'Wave Count',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  // Vertical amplitude of the snake (fraction of a row height).
  {
    type: 'slider',
    key: 'serpAmp',
    label: 'Serpentine Amplitude',
    min: 0,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.35,
  },
  // Stem half-thickness (fraction of a row height).
  {
    type: 'slider',
    key: 'stemWidth',
    label: 'Stem Width',
    min: 0.03,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  // B-type granularity — folds into the row count.
  granularityParam(),
];

/**
 * Sawtooth LFO ramps creepPhase across one full 2π wave per 4s loop so the vines
 * scroll their serpentine exactly one period — a continuous, seamless creep.
 */
const defaultModulations: Record<string, ParamModulation> = {
  creepPhase: {
    paramKey: 'creepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: indexed — vine rows cycle through palette[0..7]
export const vineTendrilCreep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Vine Tendril Creep',
  description: 'Climbing vines whose tendrils creep across the field — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sin + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./vine-tendril-creep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const creepPhase = getParam(options, paramDefs, 'creepPhase');
      const rows = getParam(options, paramDefs, 'rows');
      const waveCount = getParam(options, paramDefs, 'waveCount');
      const serpAmp = getParam(options, paramDefs, 'serpAmp');
      const stemWidth = getParam(options, paramDefs, 'stemWidth');

      return {
        u_rows: Math.fround(rows * granularity), // granularity folded here
        u_creepPhase: creepPhase,
        u_waveCount: waveCount,
        u_serpAmp: serpAmp,
        u_stemWidth: stemWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rows = Math.fround(getParam(options, paramDefs, 'rows') * granularity);
    const creepPhase = getParam(options, paramDefs, 'creepPhase');
    const waveCount = getParam(options, paramDefs, 'waveCount');
    const serpAmp = getParam(options, paramDefs, 'serpAmp');
    const stemWidth = getParam(options, paramDefs, 'stemWidth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const u = (y / height) * rows; // row-space coordinate
      const rowF = Math.floor(u);
      const frac = u - rowF; // 0..1 within the row
      // Each row gets a phase offset so neighbouring vines snake out of sync.
      const rowPhase = rowF * 1.3;
      for (let x = 0; x < width; x++) {
        const xn = x / width;
        const snake = 0.5 + Math.sin(xn * waveCount * TWO_PI + rowPhase + creepPhase) * serpAmp;
        const dist = Math.abs(frac - snake);

        const bucketRaw = rowF;
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const idx = (y * width + x) * 4;
        if (dist <= stemWidth) {
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          const [br, bg, bb] = colors[0];
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
