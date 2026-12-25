/**
 * truchet-hue-drift.ts — static Truchet arcs whose colors drift through the
 * palette (animated GLSL pattern).
 *
 * Mazes, Truchet & Paths +8 (animated), epic pgen#2956, sub pgen#2966 (basic-156).
 *
 * The quarter-arc Truchet geometry is fully static; a host-resolved phase
 * (`hueDriftPhase`) advances each tile's palette index (plus a spatial gradient)
 * so the color appears to flow across the field while the arcs hold still.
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

const PATTERN_NAME = 'truchet-hue-drift';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved palette drift offset (default 0 = static).
  {
    type: 'slider',
    key: 'hueDriftPhase',
    label: 'Hue Drift',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Tile Density',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'arcWidth',
    label: 'Arc Width',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    type: 'slider',
    key: 'driftSpread',
    label: 'Drift Spread',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.08,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps hueDriftPhase across one full palette cycle per 4s loop so
 * the color flows continuously through the palette and wraps seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  hueDriftPhase: {
    paramKey: 'hueDriftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — arcs cycle through palette[0..7], bg = palette[0]
export const truchetHueDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Truchet Hue Drift',
  description: 'Static Truchet arcs whose colors flow through the palette over time',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two lengths + a hash per pixel, closed form, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./truchet-hue-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const hueDriftPhase = getParam(options, paramDefs, 'hueDriftPhase');
      const arcWidth = getParam(options, paramDefs, 'arcWidth');
      const driftSpread = getParam(options, paramDefs, 'driftSpread');
      return {
        u_cellScale: cellScale * granularity,
        u_baseCellScale: cellScale,
        u_hueDriftPhase: hueDriftPhase,
        u_arcWidth: arcWidth,
        u_driftSpread: driftSpread,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const hueDriftPhase = getParam(options, paramDefs, 'hueDriftPhase');
    const arcWidth = getParam(options, paramDefs, 'arcWidth');
    const driftSpread = getParam(options, paramDefs, 'driftSpread');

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

        const bit = hash21(fr(cellX + 13), fr(cellY + 5)) >= 0.5 ? 1 : 0;
        const c0x = bit ? 0 : 1;
        const c0y = 0;
        const c1x = bit ? 1 : 0;
        const c1y = 1;
        const len0 = fr(Math.sqrt(fr(fr(fx - c0x) * fr(fx - c0x) + fr(fy - c0y) * fr(fy - c0y))));
        const len1 = fr(Math.sqrt(fr(fr(fx - c1x) * fr(fx - c1x) + fr(fy - c1y) * fr(fy - c1y))));
        const d0 = fr(Math.abs(fr(len0 - 0.5)));
        const d1 = fr(Math.abs(fr(len1 - 0.5)));
        const d = Math.min(d0, d1);
        const onArc = d <= arcWidth ? 1 : 0;

        const drift = fr(fr(hueDriftPhase + fr(fr(cellX + cellY) * driftSpread)) + hash21(cellX, cellY));
        const bucketRaw = Math.floor(fr(drift * PALETTE_SIZE));
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
