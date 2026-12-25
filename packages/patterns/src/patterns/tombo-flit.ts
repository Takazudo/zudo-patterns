/**
 * tombo-flit.ts — Japanese dragonfly (tombo 蜻蛉) scatter with a darting flit
 * (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch C: Birds, Fish & Insects (pgen#3030).
 *
 * Tombo (蜻蛉) is the dragonfly, an auspicious "victory insect" in Japanese
 * motif tradition. A scattered field of slender-bodied, cross-winged dragonflies
 * darts back and forth; a host-resolved `flit` phase drives the dart. The shader
 * contains NO time math — `flit` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'tombo-flit';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'flit',
    label: 'Flit',
    min: -2,
    max: 2,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Dragonfly Size',
    min: 40,
    max: 200,
    step: 1,
    defaultValue: 96,
  },
  {
    type: 'slider',
    key: 'body',
    label: 'Body Slenderness',
    min: 1.5,
    max: 5,
    step: 0.1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'wing',
    label: 'Wing Span',
    min: 0.15,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.32,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `flit` over one full dart cycle per 4s loop. The
 * shader maps it through sin((u_flit + cellHash) * 2π), so an integer rate keeps
 * the dart phase seamless at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flit: {
    paramKey: 'flit',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

function hash01(cx: number, cy: number, seed: number): number {
  // Mirrors the GLSL tfHash: fract(sin(dot(c, (127.1, 311.7)) + seed*53) * 43758.5453).
  const d = cx * 127.1 + cy * 311.7 + seed * 53.0;
  const s = Math.sin(d) * 43758.5453;
  return s - Math.floor(s);
}

// scheme-mode: indexed — each dragonfly cell takes a foreground palette colour.
export const tomboFlit: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tombo Flit',
  description: 'A scatter of darting dragonflies (tombo) flitting in place',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel cell hash + a few distance/step ops, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 2.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tombo-flit.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const flit = getParam(options, paramDefs, 'flit');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const body = getParam(options, paramDefs, 'body');
      const wing = getParam(options, paramDefs, 'wing');
      return {
        u_flit: flit,
        u_cellSize: cellSize / granularity,
        u_body: body,
        u_wing: wing,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cs = Math.max(cellSize / granularity, 1);
    const flit = getParam(options, paramDefs, 'flit');
    const body = getParam(options, paramDefs, 'body');
    const wing = getParam(options, paramDefs, 'wing');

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
        let fx = gx - cellX - 0.5;
        let fy = gy - cellY - 0.5;

        const h = hash01(cellX, cellY, seed);
        const dart = Math.sin((flit + h) * TWO_PI);
        fx -= dart * 0.22;
        fy -= dart * 0.1;

        const bodyDist = Math.hypot(fx * body, fy);
        const wingY = Math.abs(fy + 0.12);
        const wingBar = Math.max(Math.abs(fx) - wing, wingY * 3.0 - 0.12);
        const inBody = bodyDist <= 0.18 ? 1 : 0;
        const inWing = wingBar <= 0.0 ? 1 : 0;
        const silhouette = Math.max(inBody, inWing);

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
