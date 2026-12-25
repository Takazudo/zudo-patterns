/**
 * snowflake-shimmer-fall.ts — falling, shimmering snowflakes (animated).
 *
 * Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons).
 *
 * A centered cell grid; each cell holds a 6-arm snowflake (hexagonally folded
 * arm metric). The grid scrolls downward as the host-resolved `fallPhase`
 * advances, and a second hash channel drives a floor-bucketed shimmer of the
 * flake color. NO time math in the shader. Hard floor() bucketing keeps the
 * CPU/GPU static-branch parity.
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

const PATTERN_NAME = 'snowflake-shimmer-fall';

const PALETTE_SIZE = 8;
const BASE_CELL = 50;
const PI = Math.PI;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'fallPhase',
    label: 'Fall Phase',
    min: 0,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // Snowflake arm half-thickness as fraction of half-cell.
  {
    type: 'slider',
    key: 'armThickness',
    label: 'Arm Thickness',
    min: 0.03,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  // Snowflake arm length as fraction of half-cell.
  {
    type: 'slider',
    key: 'armLength',
    label: 'Arm Length',
    min: 0.3,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.7,
  },
  // Shimmer brightness levels.
  {
    type: 'slider',
    key: 'shimmerLevels',
    label: 'Shimmer Levels',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  fallPhase: {
    paramKey: 'fallPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — snowflakes cycle through palette[0..7]
export const snowflakeShimmerFall: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Snowflake Shimmer Fall',
  description: 'Falling six-arm snowflakes shimmering through palette bands',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./snowflake-shimmer-fall.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const fallPhase = getParam(options, paramDefs, 'fallPhase');
      const armThickness = getParam(options, paramDefs, 'armThickness');
      const armLength = getParam(options, paramDefs, 'armLength');
      const shimmerLevels = getParam(options, paramDefs, 'shimmerLevels');
      return {
        u_cell: Math.fround(BASE_CELL / granularity),
        u_fallPhase: fallPhase,
        u_armThickness: armThickness,
        u_armLength: armLength,
        u_shimmerLevels: shimmerLevels,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const fallPhase = getParam(options, paramDefs, 'fallPhase');
    const armThickness = getParam(options, paramDefs, 'armThickness');
    const armLength = getParam(options, paramDefs, 'armLength');
    const shimmerLevels = getParam(options, paramDefs, 'shimmerLevels');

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
        const gy = y / cell + fallPhase; // fall downward
        const ci = Math.floor(gx);
        const cj = Math.floor(gy);
        const lx = gx - ci - 0.5;
        const ly = gy - cj - 0.5;

        // 6-arm snowflake: fold angle into one of 6 sectors, test arm bar.
        const ang = Math.atan2(ly, lx);
        const rad = Math.sqrt(lx * lx + ly * ly);
        const sector = ((ang % (PI / 3)) + PI / 3) % (PI / 3) - PI / 6;
        const across = Math.abs(Math.sin(sector) * rad);
        const along = Math.cos(sector) * rad;
        const onArm = across < armThickness * 0.5 && along < armLength * 0.5;

        let r = bgr;
        let g = bgg;
        let b = bgb;
        if (onArm) {
          const [, h1] = hash22(ci, cj);
          // Shimmer scrolls with the fall phase + per-flake hash offset.
          const t = h1 + fallPhase;
          const levelRaw = Math.floor((t - Math.floor(t)) * shimmerLevels);
          const bucketRaw = (levelRaw % PALETTE_SIZE) + 1;
          const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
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
