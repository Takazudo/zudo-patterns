/**
 * chou-flutter.ts — Japanese butterfly (chou 蝶) scatter with a wing flutter
 * (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch C: Birds, Fish & Insects (pgen#3030).
 *
 * Chou (蝶) is the butterfly, a symbol of metamorphosis and grace. A scattered
 * field of two-lobed butterflies opens and closes its wings; a host-resolved
 * `flutter` phase drives a horizontal squash that beats per cell. The shader
 * contains NO time math — `flutter` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'chou-flutter';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'flutter',
    label: 'Flutter',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Butterfly Size',
    min: 40,
    max: 220,
    step: 1,
    defaultValue: 110,
  },
  {
    type: 'slider',
    key: 'wingSize',
    label: 'Wing Size',
    min: 0.12,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.2,
  },
  {
    type: 'slider',
    key: 'beat',
    label: 'Flutter Depth',
    min: 0,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.35,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `flutter` over one full open/close cycle per 4s loop.
 * The shader maps it through sin((u_flutter + cellHash) * 2π), so an integer rate
 * keeps the wing beat seamless at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flutter: {
    paramKey: 'flutter',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

function hash01(cx: number, cy: number, seed: number): number {
  // Mirrors the GLSL cfHash: fract(sin(dot(c, (269.5, 183.3)) + seed*71) * 24634.6345).
  const d = cx * 269.5 + cy * 183.3 + seed * 71.0;
  const s = Math.sin(d) * 24634.6345;
  return s - Math.floor(s);
}

// scheme-mode: indexed — each butterfly cell takes a foreground palette colour.
export const chouFlutter: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Chou Flutter',
  description: 'A scatter of butterflies (chou) fluttering their wings open and shut',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel cell hash + a couple of ellipse distances, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.3, composite_4_p75_ms: 2.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./chou-flutter.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const flutter = getParam(options, paramDefs, 'flutter');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const wingSize = getParam(options, paramDefs, 'wingSize');
      const beat = getParam(options, paramDefs, 'beat');
      return {
        u_flutter: flutter,
        u_cellSize: cellSize / granularity,
        u_wingSize: wingSize,
        u_beat: beat,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cs = Math.max(cellSize / granularity, 1);
    const flutter = getParam(options, paramDefs, 'flutter');
    const wingSize = getParam(options, paramDefs, 'wingSize');
    const beat = getParam(options, paramDefs, 'beat');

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
        const b = Math.sin((flutter + h) * TWO_PI);
        const squashX = 1.0 + b * beat;

        const bodyX = Math.abs(fx);
        const wpx = (bodyX - 0.18) * squashX;
        const wpy = fy * 1.4;
        const wing = Math.hypot(wpx, wpy);
        const inWing = wing <= wingSize ? 1 : 0;
        const inBody = bodyX <= 0.05 && Math.abs(fy) <= 0.28 ? 1 : 0;
        const silhouette = Math.max(inWing, inBody);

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
