/**
 * path-comet-runner.ts — a comet pulse travels along maze corridors
 * (animated GLSL pattern).
 *
 * Mazes, Truchet & Paths +8 (animated), epic pgen#2956, sub pgen#2966 (basic-156).
 *
 * Each cell hosts a diagonal corridor (slope fixed by an integer hash). A
 * host-resolved phase (`cometRunnerPhase`) advances a bright comet window along
 * each corridor's path coordinate so a pulse appears to travel the maze.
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

const PATTERN_NAME = 'path-comet-runner';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved pulse position (default 0 = static, Convention 2).
  {
    type: 'slider',
    key: 'cometRunnerPhase',
    label: 'Comet Run',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Corridor Density',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'pathWidth',
    label: 'Path Width',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.24,
  },
  {
    type: 'slider',
    key: 'cometLength',
    label: 'Comet Length',
    min: 0.05,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.35,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps cometRunnerPhase across one full path period per 4s loop so
 * the comet travels the corridor continuously and wraps seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  cometRunnerPhase: {
    paramKey: 'cometRunnerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — corridors cycle through palette[0..7], bg = palette[0]
export const pathCometRunner: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Path Comet Runner',
  description: 'A bright comet pulse travels along diagonal maze corridors',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of hashes + abs/step ops per pixel, closed form, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./path-comet-runner.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const cometRunnerPhase = getParam(options, paramDefs, 'cometRunnerPhase');
      const pathWidth = getParam(options, paramDefs, 'pathWidth');
      const cometLength = getParam(options, paramDefs, 'cometLength');
      return {
        u_cellScale: cellScale * granularity,
        u_baseCellScale: cellScale,
        u_cometRunnerPhase: cometRunnerPhase,
        u_pathWidth: pathWidth,
        u_cometLength: cometLength,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const cometRunnerPhase = getParam(options, paramDefs, 'cometRunnerPhase');
    const pathWidth = getParam(options, paramDefs, 'pathWidth');
    const cometLength = getParam(options, paramDefs, 'cometLength');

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

        const bit = hash21(fr(cellX + 3), fr(cellY + 41)) >= 0.5 ? 1 : 0;
        const diag = bit
          ? fr(Math.abs(fr(fx - fy)))
          : fr(Math.abs(fr(fx - fr(1 - fy))));
        const along = bit
          ? fr(fr(fx + fy) * 0.5)
          : fr(fr(fx + fr(1 - fy)) * 0.5);
        const onPath = diag <= pathWidth ? 1 : 0;

        const hCell = hash21(cellX, cellY);
        const posRaw = fr(fr(along + cometRunnerPhase) + hCell);
        const pos = fr(posRaw - Math.floor(posRaw));
        const comet = pos <= cometLength ? 1 : 0;

        const bucketRaw = Math.floor(fr(hCell * PALETTE_SIZE));
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const head = ((bucketRaw + 1) % PALETTE_SIZE + PALETTE_SIZE) % PALETTE_SIZE;

        const idx = (y * width + x) * 4;
        if (onPath) {
          const [cr, cg, cb] = comet ? colors[head] : colors[bucket];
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
