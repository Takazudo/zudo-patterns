/**
 * koi-swim.ts — Japanese carp (koi 鯉) shoal with an undulating swim
 * (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch C: Birds, Fish & Insects (pgen#3030).
 *
 * Koi (鯉) is the ornamental carp, a symbol of perseverance and good luck. A
 * shoal of elongated, tapering carp swims with an undulating body wave; a
 * host-resolved `swim` phase bends the body side to side. The shader contains
 * NO time math — `swim` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'koi-swim';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'swim',
    label: 'Swim',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Koi Size',
    min: 50,
    max: 240,
    step: 1,
    defaultValue: 130,
  },
  {
    type: 'slider',
    key: 'length',
    label: 'Body Length',
    min: 0.3,
    max: 0.48,
    step: 0.01,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'undulate',
    label: 'Undulation',
    min: 0,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.28,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `swim` over one full undulation cycle per 4s loop.
 * The shader maps it through sin((bodyX*2 + u_swim + cellHash) * 2π), so an
 * integer rate keeps the undulation seamless at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  swim: {
    paramKey: 'swim',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

function hash01(cx: number, cy: number, seed: number): number {
  // Mirrors the GLSL ksHash: fract(sin(dot(c, (157.3, 113.5)) + seed*61) * 36523.21).
  const d = cx * 157.3 + cy * 113.5 + seed * 61.0;
  const s = Math.sin(d) * 36523.21;
  return s - Math.floor(s);
}

// scheme-mode: indexed — each koi cell takes a foreground palette colour.
export const koiSwim: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Koi Swim',
  description: 'A shoal of carp (koi) undulating through the water',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel cell hash + a sin() and a few step/abs ops, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.5, composite_4_p75_ms: 3.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./koi-swim.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const swim = getParam(options, paramDefs, 'swim');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const length = getParam(options, paramDefs, 'length');
      const undulate = getParam(options, paramDefs, 'undulate');
      return {
        u_swim: swim,
        u_cellSize: cellSize / granularity,
        u_length: length,
        u_undulate: undulate,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cs = Math.max(cellSize / granularity, 1);
    const swim = getParam(options, paramDefs, 'swim');
    const length = getParam(options, paramDefs, 'length');
    const undulate = getParam(options, paramDefs, 'undulate');

    const seed = options.rand();

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = y / cs;
      for (let x = 0; x < width; x++) {
        const gx = x / cs;
        const cellX = Math.floor(gx);
        const cellY = Math.floor(gy);
        const fx = gx - cellX - 0.5;
        const fy = gy - cellY - 0.5;

        const h = hash01(cellX, cellY, seed);

        const wave = Math.sin((fx * 2.0 + swim + h) * TWO_PI);
        const sway = wave * undulate * (0.5 - fx);
        const midline = fy - sway;

        const taper = 0.16 * (1.0 - Math.abs(fx) / length);
        const inBody = Math.abs(midline) <= Math.max(taper, 0.0) && Math.abs(fx) <= length ? 1 : 0;
        const tailX = -fx - length;
        const inTail =
          Math.abs(midline) <= Math.abs(tailX) * 1.2 + 0.02 && tailX <= 0.12 && tailX >= 0.0
            ? 1
            : 0;
        const silhouette = Math.max(inBody, inTail);

        const fgIdx = 1 + (Math.floor(h * 7.0) % 7);
        const bandRaw = silhouette * fgIdx;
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
