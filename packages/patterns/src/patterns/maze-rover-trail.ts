/**
 * maze-rover-trail.ts — a wandering rover leaves a fading trail across the grid
 * (animated GLSL pattern).
 *
 * Mazes, Truchet & Paths +8 (animated), epic pgen#2956, sub pgen#2966 (basic-156).
 *
 * Each maze cell carries a per-cell "visit order" scalar (a serpentine sweep
 * perturbed by a hash so the path meanders like a wander walker). A host-resolved
 * phase (`roverTrailPhase`) advances which cells are currently lit, so a trail
 * appears to roam the grid. Closed-form per-pixel — no CPU maze pre-pass. The
 * shader contains NO time math.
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

const PATTERN_NAME = 'maze-rover-trail';

const PALETTE_SIZE = 8;
const PHI = 1.6180339887;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved trail advance (default 0 = static).
  {
    type: 'slider',
    key: 'roverTrailPhase',
    label: 'Rover Trail',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable).
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Cell Density',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'cellGap',
    label: 'Cell Gap',
    min: 0,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.2,
  },
  {
    type: 'slider',
    key: 'trailBands',
    label: 'Trail Bands',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps roverTrailPhase across one full visit cycle per 4s loop so
 * the rover's trail roams continuously and wraps seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  roverTrailPhase: {
    paramKey: 'roverTrailPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — cells cycle through palette[0..7], bg = palette[0]
export const mazeRoverTrail: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Maze Rover Trail',
  description: 'A wandering rover lights a fading trail of cells across the maze grid',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': step ops + two hashes per pixel, closed form, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./maze-rover-trail.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const roverTrailPhase = getParam(options, paramDefs, 'roverTrailPhase');
      const cellGap = getParam(options, paramDefs, 'cellGap');
      const trailBands = getParam(options, paramDefs, 'trailBands');
      return {
        u_cellScale: cellScale * granularity,
        u_baseCellScale: cellScale,
        u_roverTrailPhase: roverTrailPhase,
        u_cellGap: cellGap,
        u_trailBands: trailBands,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const roverTrailPhase = getParam(options, paramDefs, 'roverTrailPhase');
    const cellGap = getParam(options, paramDefs, 'cellGap');
    const trailBands = getParam(options, paramDefs, 'trailBands');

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

        const g = fr(cellGap * 0.5);
        const inCell =
          fx >= g && fx <= fr(1 - g) && fy >= g && fy <= fr(1 - g) ? 1 : 0;

        const hCell = hash21(cellX, cellY);
        const order = fr(fr(fr(cellX + fr(cellY * PHI)) * 0.07) + fr(hCell * 0.5));
        const visitRaw = fr(order + roverTrailPhase);
        const visit = fr(visitRaw - Math.floor(visitRaw));
        const band = fr(fr(visit * trailBands) + fr(hCell * PALETTE_SIZE));
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const idx = (y * width + x) * 4;
        if (inCell) {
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
