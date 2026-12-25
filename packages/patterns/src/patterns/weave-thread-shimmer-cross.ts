/**
 * weave-thread-shimmer-cross.ts — over/under weave with a shimmering highlight (animated)
 *
 * Checks & Plaids family, batch basic-145 (epic pgen#2934 Basics Wave 1).
 *
 * A plain-weave lattice: at each cell either the warp thread is on top (vertical)
 * or the weft is (horizontal), alternating like a checkerboard. A host-resolved
 * phase param (`shimmerPhase`, default 0) advances a diagonal highlight wave that
 * brightens whichever threads it crosses — reads as light glancing across the
 * cloth. No time math in the shader; motion is host-resolved.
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

const PATTERN_NAME = 'weave-thread-shimmer-cross';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shimmerPhase',
    label: 'Shimmer Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'threads',
    label: 'Thread Count',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 14,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  shimmerPhase: {
    paramKey: 'shimmerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — warp/weft threads + shimmer band map to palette[0..7]
export const weaveThreadShimmerCross: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Weave Thread Shimmer Cross',
  description: 'Over/under weave with light glancing across the cloth — minimal GPU cost',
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
    loadFragSource: () => import('./weave-thread-shimmer-cross.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
      const threads = getParam(options, paramDefs, 'threads');
      return {
        u_threadScale: threads * granularity,
        u_shimmerPhase: shimmerPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const threads = getParam(options, paramDefs, 'threads');
    const threadScale = threads * granularity;
    const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      const row = Math.floor(py * threadScale);
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;
        const col = Math.floor(px * threadScale);

        // Plain-weave parity: warp-up cells use one base hue, weft-up the other.
        const warpUp = ((col + row) % 2 + 2) % 2;
        const base = warpUp === 0 ? 1 : 4;

        // Diagonal shimmer band: when the band index lands on this cell, brighten
        // to a highlight palette slot (+2 hue offset).
        const shimmerBand = ((col + row + Math.floor(shimmerPhase)) % PALETTE_SIZE + PALETTE_SIZE) % PALETTE_SIZE;
        const lit = shimmerBand < 2 ? 2 : 0;

        const bucketRaw = base + lit;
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
