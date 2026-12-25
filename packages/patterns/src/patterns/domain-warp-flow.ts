/**
 * domain-warp-flow.ts — domain-warped value-noise flow (animated).
 *
 * Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979).
 *
 * The sample coordinate is displaced by a value-noise vector field (domain warp)
 * before the final noise lookup, producing organic flowing marbled veins. A
 * modulatable phase param (`warpPhase`) is added to the warp-field coordinate so
 * the whole flow churns. NO time math in the shader — `warpPhase` is host-resolved.
 *
 * CPU↔GPU parity: warp + final sample both go through the value-noise twin
 * (valueNoise/ valueNoise2D) and the same hard floor() banding, so the CPU static
 * frame byte-matches the GPU u_modActive==0.0 branch at warpPhase=0.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { valueNoise2D } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'domain-warp-flow';
const PALETTE_SIZE = 8;
const f = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'warpPhase',
    label: 'Warp Phase',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // Displacement strength of the domain warp.
  {
    type: 'slider',
    key: 'warpAmount',
    label: 'Warp Amount',
    min: 0,
    max: 2,
    step: 0.01,
    defaultValue: 0.6,
  },
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  warpPhase: {
    paramKey: 'warpPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [4],
  },
};

// scheme-mode: indexed — warped value-noise field bucketed across palette[0..7].
export const domainWarpFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Domain Warp Flow',
  description:
    'Organic marbled veins formed by warping a noise field through another noise field, churning slowly like swirling ink.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'medium': three value-noise lookups per pixel (warp x, warp y, final).
  perfScore: {
    reference: { isolated_p75_ms: 5.0, composite_4_p75_ms: 10.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./domain-warp-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const warpPhase = getParam(options, paramDefs, 'warpPhase');
      const warpAmount = getParam(options, paramDefs, 'warpAmount');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      return {
        u_freq: f(3.0 * granularity),
        u_warpPhase: warpPhase,
        u_warpAmount: warpAmount,
        u_bandCount: bandCount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const warpPhase = getParam(options, paramDefs, 'warpPhase');
    const warpAmount = getParam(options, paramDefs, 'warpAmount');
    const bandCount = getParam(options, paramDefs, 'bandCount');
    const freq = f(3.0 * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const minDim = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = f(y / minDim);
      for (let x = 0; x < width; x++) {
        const ux = f(x / minDim);
        const sx = f(ux * freq);
        const sy = f(uy * freq);

        // Domain warp: displace by a value-noise vector. The warp field samples
        // are offset by warpPhase and fixed seeds, exactly mirroring the .frag.
        const wx = valueNoise2D(f(sx + warpPhase), f(sy + 1.7));
        const wy = valueNoise2D(f(sx + 5.2), f(f(sy + warpPhase) + 9.3));
        const px = f(sx + f(warpAmount * f(wx - 0.5)));
        const py = f(sy + f(warpAmount * f(wy - 0.5)));

        const h = valueNoise2D(px, py);

        const bandF = Math.floor(f(h * bandCount));
        const bucket = ((bandF % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
