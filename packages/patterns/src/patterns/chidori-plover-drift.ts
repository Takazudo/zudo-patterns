/**
 * chidori-plover-drift.ts — Japanese plover (chidori) chevron flock with a
 * lateral drift (animated GLSL pattern).
 *
 * Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991).
 *
 * Chidori (千鳥) is the stylised flying-plover motif — a flock of little
 * chevrons. A brick-offset chevron grid cycles palette colors; a host-resolved
 * `drift` phase slides the flock laterally with a row-dependent shear. The
 * shader contains NO time math — `drift` is host-resolved per frame; default
 * 0 = static.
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

const PATTERN_NAME = 'chidori-plover-drift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'drift',
    label: 'Drift',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Bird Size',
    min: 16,
    max: 140,
    step: 1,
    defaultValue: 56,
  },
  {
    type: 'slider',
    key: 'shear',
    label: 'Flock Shear',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'rowStride',
    label: 'Row Color Stride',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `drift` across one full cell period per 4s loop,
 * sliding the flock laterally. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  drift: {
    paramKey: 'drift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — chevron flock cycles through palette[0..7]
export const chidoriPloverDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Chidori Plover Drift',
  description: 'A flock of plover chevrons drifting laterally with a row shear',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/abs() ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./chidori-plover-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const drift = getParam(options, paramDefs, 'drift');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const shear = getParam(options, paramDefs, 'shear');
      const rowStride = getParam(options, paramDefs, 'rowStride');
      return {
        u_drift: drift,
        u_birdSize: cellSize / granularity,
        u_shear: shear,
        u_rowStride: rowStride,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const birdSize = cellSize / granularity;
    const drift = getParam(options, paramDefs, 'drift');
    const shear = getParam(options, paramDefs, 'shear');
    const rowStride = getParam(options, paramDefs, 'rowStride');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const bs = Math.max(birdSize, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const row = Math.floor(y / bs);
      // Lateral drift plus a row-dependent shear → flocking diagonal.
      const xshift = drift + row * shear;
      for (let x = 0; x < width; x++) {
        const xoff = x / bs + xshift + (row % 2) * 0.5;
        const col = Math.floor(xoff);

        const lx = xoff - col - 0.5;
        const ly = y / bs - row;
        // Chevron body: a downward V shape.
        const wing = Math.abs(lx) * 2 <= ly ? 1 : 0;

        const bandRaw = row * rowStride + col + wing;
        const bucketRaw = Math.floor(bandRaw);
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
