/**
 * maze-ink-reveal.ts — maze corridors that "ink in" as a diagonal reveal
 * wavefront sweeps across the grid (animated GLSL pattern).
 *
 * Mazes, Truchet & Paths +8 (animated), epic pgen#2956, sub pgen#2966 (basic-156).
 *
 * Each cell draws one diagonal corridor wall whose slope is fixed by an integer
 * hash. A host-resolved phase (`inkRevealPhase`) advances a diagonal wavefront so
 * the maze appears to be drawn on, band by band, in palette order. Closed-form
 * per-pixel — no CPU maze pre-pass. The shader contains NO time math.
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

const PATTERN_NAME = 'maze-ink-reveal';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved reveal position (default 0 = static, Convention 2).
  {
    type: 'slider',
    key: 'inkRevealPhase',
    label: 'Ink Reveal',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  // Cells across the short edge.
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Cell Density',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 7,
  },
  // Diagonal corridor wall thickness.
  {
    type: 'slider',
    key: 'wallWidth',
    label: 'Wall Width',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.22,
  },
  // Palette bands swept along the reveal wavefront.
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
 * Sawtooth LFO ramps inkRevealPhase across one full band period per 4s loop so
 * the reveal wavefront sweeps continuously and wraps seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  inkRevealPhase: {
    paramKey: 'inkRevealPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — corridors cycle through palette[0..7], bg = palette[0]
export const mazeInkReveal: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Maze Ink Reveal',
  description: 'Diagonal maze corridors that ink in as a reveal wavefront sweeps the grid',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a few abs/step ops + one hash per pixel, closed form, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./maze-ink-reveal.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const inkRevealPhase = getParam(options, paramDefs, 'inkRevealPhase');
      const wallWidth = getParam(options, paramDefs, 'wallWidth');
      const bandCount = getParam(options, paramDefs, 'bandCount');
      return {
        u_cellScale: cellScale * granularity,
        u_baseCellScale: cellScale,
        u_inkRevealPhase: inkRevealPhase,
        u_wallWidth: wallWidth,
        u_bandCount: bandCount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const inkRevealPhase = getParam(options, paramDefs, 'inkRevealPhase');
    const wallWidth = getParam(options, paramDefs, 'wallWidth');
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

        const bit = hash21(fr(cellX + 7), fr(cellY + 19)) >= 0.5 ? 1 : 0;
        const diag = bit
          ? fr(Math.abs(fr(fx - fy)))
          : fr(Math.abs(fr(fx - fr(1 - fy))));
        const onWall = diag <= wallWidth ? 1 : 0;

        const sweep = fr(fr(fr(cellX + cellY) * 0.15) + inkRevealPhase);
        const band = fr(fr(sweep * bandCount) + fr(hash21(cellX, cellY) * PALETTE_SIZE));
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const idx = (y * width + x) * 4;
        if (onWall) {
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
