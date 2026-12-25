/**
 * rotating-square-shimmer.ts — rotating-square nest illusion (animated GLSL twin)
 *
 * Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984).
 *
 * Concentric square rings (Chebyshev/box metric) whose orientation twists with
 * radius, producing the rotating-square / spiral-of-squares illusion. A
 * host-resolved `shimmerPhase` rotates the whole nest so the squares appear to
 * pump and shimmer. NO time math — `shimmerPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'rotating-square-shimmer';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shimmerPhase',
    label: 'Shimmer Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'squares',
    label: 'Square Rings',
    min: 3,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'twist',
    label: 'Twist per Ring',
    min: -1.5,
    max: 1.5,
    step: 0.01,
    defaultValue: 0.35,
  },
  granularityParam(),
];

/** Sine LFO rotates shimmerPhase back and forth so the squares pump. */
const defaultModulations: Record<string, ParamModulation> = {
  shimmerPhase: {
    paramKey: 'shimmerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — nested square rings cycle through palette[0..7]
export const rotatingSquareShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Rotating Square Shimmer',
  description: 'Concentric square rings twisting with radius into a pumping rotating-square illusion',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sin/cos rotate + box metric per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./rotating-square-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
      const squares = getParam(options, paramDefs, 'squares');
      const twist = getParam(options, paramDefs, 'twist');
      return {
        u_shimmerPhase: shimmerPhase,
        u_squares: squares * granularity, // squares + granularity folded
        u_twist: twist,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
    const squareScale = getParam(options, paramDefs, 'squares') * granularity;
    const twist = getParam(options, paramDefs, 'twist');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const baseRot = shimmerPhase * Math.PI * 2;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const rm = Math.max(Math.abs(px), Math.abs(py)); // radial proxy for twist
        // Rotation grows with radius (twist) plus the global shimmer rotation.
        const rot = baseRot + rm * twist * Math.PI * 2;
        const cs = Math.cos(rot);
        const sn = Math.sin(rot);
        const rx = px * cs - py * sn;
        const ry = px * sn + py * cs;

        // Chebyshev (box) metric → concentric square rings.
        const box = Math.max(Math.abs(rx), Math.abs(ry));
        const bucketRaw = Math.floor(box * squareScale);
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
