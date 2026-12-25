/**
 * truchet-river-flow.ts — Truchet quarter-arc tiles with a flowing current band
 * (animated GLSL pattern).
 *
 * Mazes, Truchet & Paths +8 (animated), epic pgen#2956, sub pgen#2966 (basic-156).
 *
 * Each tile carries a stable quarter-arc orientation from an integer hash. A
 * host-resolved phase (`riverFlowPhase`) scrolls a palette-banded current along
 * the arcs so the whole field reads as water flowing through the Truchet maze.
 * Closed-form per-pixel — no CPU maze pre-pass. The shader contains NO time math.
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
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'truchet-river-flow';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved flow offset (default 0 = static, Convention 2).
  {
    type: 'slider',
    key: 'riverFlowPhase',
    label: 'River Flow',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  // Tile density across the short edge.
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Tile Density',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 6,
  },
  // Width of the flowing current band along the arc centerline.
  {
    type: 'slider',
    key: 'arcWidth',
    label: 'Arc Width',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.4,
  },
  // Palette bands swept along the current per unit of flow.
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps riverFlowPhase across one full band period per 4s loop so
 * the current rushes continuously along the arcs and wraps seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  riverFlowPhase: {
    paramKey: 'riverFlowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — current cycles through palette[0..7], bg = palette[0]
export const truchetRiverFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Truchet River Flow',
  description: 'Quarter-arc Truchet tiles with a palette-banded current flowing along the arcs',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of lengths + atan per pixel, closed form, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./truchet-river-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const riverFlowPhase = getParam(options, paramDefs, 'riverFlowPhase');
      const arcWidth = getParam(options, paramDefs, 'arcWidth');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      return {
        u_cellScale: cellScale * granularity,
        u_baseCellScale: cellScale,
        u_riverFlowPhase: riverFlowPhase,
        u_arcWidth: arcWidth,
        u_bandCount: bandCount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const riverFlowPhase = getParam(options, paramDefs, 'riverFlowPhase');
    const arcWidth = getParam(options, paramDefs, 'arcWidth');
    const bandCount = getParam(options, paramDefs, 'bandCount');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const minDim = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const { wx, wy } = centeredCoord(x, y, width, height, minDim, baseCellScale, granularity);

        const cellX = Math.floor(wx);
        const cellY = Math.floor(wy);
        const fx = fr(wx - cellX);
        const fy = fr(wy - cellY);

        const bit = hash21(fr(cellX + 11), fr(cellY + 23)) >= 0.5 ? 1 : 0;

        // Two quarter-arc corners selected by the orientation bit.
        const c0x = bit ? 0 : 1;
        const c0y = 0;
        const c1x = bit ? 1 : 0;
        const c1y = 1;
        const d0 = fr(Math.sqrt(fr(fr(fx - c0x) * fr(fx - c0x) + fr(fy - c0y) * fr(fy - c0y))));
        const d1 = fr(Math.sqrt(fr(fr(fx - c1x) * fr(fx - c1x) + fr(fy - c1y) * fr(fy - c1y))));
        const nearX = d0 < d1 ? c0x : c1x;
        const nearY = d0 < d1 ? c0y : c1y;
        const d = Math.min(d0, d1);
        const dist = Math.min(Math.max(fr(fr(Math.abs(fr(d - 0.5))) * 2), 0), 1);

        const relX = fr(fx - nearX);
        const relY = fr(fy - nearY);
        const ang = fr(fr(Math.atan2(Math.abs(relY), Math.abs(relX))) / fr(TWO_PI * 0.25));
        const along = fr(ang - Math.floor(ang));

        const flow = fr(along + riverFlowPhase);
        const band = fr(fr(flow * bandCount) + fr(hash21(cellX, cellY) * PALETTE_SIZE));
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const onArc = dist <= arcWidth ? 1 : 0;

        const idx = (y * width + x) * 4;
        if (onArc) {
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          data[idx] = br0;
          data[idx + 1] = bg0;
          data[idx + 2] = bb0;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
