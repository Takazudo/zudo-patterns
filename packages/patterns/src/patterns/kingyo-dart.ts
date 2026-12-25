/**
 * kingyo-dart.ts — Japanese goldfish (kingyo 金魚) bowl with a darting turn
 * (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch C: Birds, Fish & Insects (pgen#3030).
 *
 * Kingyo (金魚) is the ornamental goldfish, a summer-festival icon in Japan. A
 * bowl of plump, fan-tailed goldfish darts and turns; a host-resolved `dart`
 * phase rotates each fish's heading so they flick back and forth. The shader
 * contains NO time math — `dart` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'kingyo-dart';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'dart',
    label: 'Dart',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Goldfish Size',
    min: 50,
    max: 220,
    step: 1,
    defaultValue: 120,
  },
  {
    type: 'slider',
    key: 'round',
    label: 'Body Roundness',
    min: 1.0,
    max: 2.2,
    step: 0.05,
    defaultValue: 1.5,
  },
  {
    type: 'slider',
    key: 'tail',
    label: 'Tail Size',
    min: 0.15,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.28,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `dart` over one full turn cycle per 4s loop. The
 * shader maps it through sin((u_dart + cellHash) * 2π) into a heading rotation,
 * so an integer rate keeps the dart-turn seamless at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  dart: {
    paramKey: 'dart',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

function hash01(cx: number, cy: number, seed: number): number {
  // Mirrors the GLSL kgHash: fract(sin(dot(c, (73.9, 201.7)) + seed*47) * 51234.77).
  const d = cx * 73.9 + cy * 201.7 + seed * 47.0;
  const s = Math.sin(d) * 51234.77;
  return s - Math.floor(s);
}

// scheme-mode: indexed — each goldfish cell takes a foreground palette colour.
export const kingyoDart: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kingyo Dart',
  description: 'A bowl of fan-tailed goldfish (kingyo) darting and turning',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel cell hash + a 2D rotation and a few distance ops, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.6, composite_4_p75_ms: 3.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./kingyo-dart.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const dart = getParam(options, paramDefs, 'dart');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const round = getParam(options, paramDefs, 'round');
      const tail = getParam(options, paramDefs, 'tail');
      return {
        u_dart: dart,
        u_cellSize: cellSize / granularity,
        u_round: round,
        u_tail: tail,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cs = Math.max(cellSize / granularity, 1);
    const dart = getParam(options, paramDefs, 'dart');
    const round = getParam(options, paramDefs, 'round');
    const tail = getParam(options, paramDefs, 'tail');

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

        const ang = Math.sin((dart + h) * TWO_PI) * 1.2 + h * TWO_PI;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const rx = fx * ca - fy * sa;
        const ry = fx * sa + fy * ca;

        const bodyR = Math.hypot(rx * round, ry * 1.4);
        const inBody = bodyR <= 0.2 ? 1 : 0;
        const tailX = -rx - 0.16;
        const inTail =
          Math.abs(ry) <= Math.abs(tailX) * 1.6 + 0.02 && tailX <= tail && tailX >= 0.0 ? 1 : 0;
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
