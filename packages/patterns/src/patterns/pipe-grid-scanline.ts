/**
 * pipe-grid-scanline.ts — a pipe-maze grid swept by a highlighting scanline
 * (animated GLSL pattern).
 *
 * Mazes, Truchet & Paths +8 (animated), epic pgen#2956, sub pgen#2966 (basic-156).
 *
 * Each cell hosts a pipe junction (horizontal and/or vertical bar, selected by an
 * integer hash). A host-resolved phase (`gridScanlinePhase`) sweeps a vertical
 * highlight band across the field so the pipe-maze appears scanned column by
 * column. Closed-form per-pixel — no CPU maze pre-pass. The shader contains NO
 * time math.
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

const PATTERN_NAME = 'pipe-grid-scanline';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved scanline position (default 0 = static).
  {
    type: 'slider',
    key: 'gridScanlinePhase',
    label: 'Scanline Sweep',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Pipe Density',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'pipeWidth',
    label: 'Pipe Width',
    min: 0.02,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    type: 'slider',
    key: 'scanWidth',
    label: 'Scan Width',
    min: 0.05,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps gridScanlinePhase across one full scan span per 4s loop so
 * the highlight band sweeps continuously and wraps seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  gridScanlinePhase: {
    paramKey: 'gridScanlinePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — pipes cycle through palette[0..7], bg = palette[0]
export const pipeGridScanline: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Pipe Grid Scanline',
  description: 'A pipe-maze grid swept by a vertical highlight scanline',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': three hashes + step ops per pixel, closed form, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./pipe-grid-scanline.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const gridScanlinePhase = getParam(options, paramDefs, 'gridScanlinePhase');
      const pipeWidth = getParam(options, paramDefs, 'pipeWidth');
      const scanWidth = getParam(options, paramDefs, 'scanWidth');
      return {
        u_cellScale: cellScale * granularity,
        u_baseCellScale: cellScale,
        u_gridScanlinePhase: gridScanlinePhase,
        u_pipeWidth: pipeWidth,
        u_scanWidth: scanWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const gridScanlinePhase = getParam(options, paramDefs, 'gridScanlinePhase');
    const pipeWidth = getParam(options, paramDefs, 'pipeWidth');
    const scanWidth = getParam(options, paramDefs, 'scanWidth');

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
        const fx = fr(fr(wx - cellX) - 0.5);
        const fy = fr(fr(wy - cellY) - 0.5);

        const hH = hash21(fr(cellX + 2), fr(cellY + 9));
        const hV = hash21(fr(cellX + 17), fr(cellY + 4));
        const barH = hH > 0.4 && fr(Math.abs(fy)) <= pipeWidth ? 1 : 0;
        const barV = hV > 0.4 && fr(Math.abs(fx)) <= pipeWidth ? 1 : 0;
        const onPipe = Math.max(barH, barV);

        const scanRaw = fr(fr(wx * 0.1) - gridScanlinePhase);
        const scanPos = fr(scanRaw - Math.floor(scanRaw));
        const lit = scanPos <= scanWidth ? 1 : 0;

        const baseBucketRaw = Math.floor(fr(hash21(cellX, cellY) * PALETTE_SIZE));
        const bucket = ((baseBucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const hi = ((baseBucketRaw + 2) % PALETTE_SIZE + PALETTE_SIZE) % PALETTE_SIZE;

        const idx = (y * width + x) * 4;
        if (onPipe) {
          const [cr, cg, cb] = lit ? colors[hi] : colors[bucket];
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
