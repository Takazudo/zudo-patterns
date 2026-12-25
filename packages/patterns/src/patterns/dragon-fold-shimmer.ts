/**
 * dragon-fold-shimmer.ts — iterated dragon-style fold field (animated GLSL).
 *
 * Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162.
 *
 * Each pixel is run through the dragon-curve generator step (√2 scale + 45°
 * rotation + abs fold) several times, accumulating a metric that is bucketed
 * into the palette. A host-resolved `shimmerPhase` scrolls the bands so the
 * folded field shimmers. The shader contains NO time math.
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

const PATTERN_NAME = 'dragon-fold-shimmer';
const PALETTE_SIZE = 8;
const FOLD_BASE = 1.4;
const SQRT2 = 1.41421356237309504880;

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
    key: 'folds',
    label: 'Dragon Folds',
    min: 3,
    max: 11,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'shimmerGain',
    label: 'Shimmer Gain',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 2.0,
  },
  granularityParam(),
];

/** Sawtooth LFO at rate=1 ramps shimmerPhase one band per 4s loop (seamless). */
const defaultModulations: Record<string, ParamModulation> = {
  shimmerPhase: {
    paramKey: 'shimmerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

const fr = Math.fround;

// scheme-mode: indexed — dragon-fold bands cycle through palette[0..7]
export const dragonFoldShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dragon Fold Shimmer',
  description: 'Iterated dragon-curve folds shimmer across a self-similar field — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1.3, composite_4_p75_ms: 2.2 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./dragon-fold-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
      const folds = getParam(options, paramDefs, 'folds');
      const shimmerGain = getParam(options, paramDefs, 'shimmerGain');
      return {
        u_shimmerPhase: shimmerPhase,
        u_foldScale: fr(FOLD_BASE * granularity),
        u_folds: folds,
        u_shimmerGain: shimmerGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const foldScale = fr(FOLD_BASE * granularity);
    const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
    const folds = Math.round(getParam(options, paramDefs, 'folds'));
    const shimmerGain = getParam(options, paramDefs, 'shimmerGain');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const halfSqrt2 = fr(SQRT2 * 0.5);
    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = fr(fr(y - fr(height / 2)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = fr(fr(x - fr(width / 2)) / shortEdge);

        let qx = fr(px * foldScale);
        let qy = fr(py * foldScale);
        let acc = 0;
        for (let i = 0; i < folds; i++) {
          let rx = fr(fr(qx - qy) * halfSqrt2);
          let ry = fr(fr(qx + qy) * halfSqrt2);
          rx = fr(rx * SQRT2);
          ry = fr(ry * SQRT2);
          rx = fr(Math.abs(rx) - 0.5);
          qx = rx;
          qy = ry;
          acc = fr(acc + Math.abs(qy));
        }

        const band = fr(fr(acc * shimmerGain) + shimmerPhase);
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
