/**
 * tsuru-glide.ts — Japanese crane (tsuru 鶴) in flight, gliding drift
 * (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch C: Birds, Fish & Insects (pgen#3030).
 *
 * Tsuru (鶴) is the red-crowned crane, an emblem of longevity and good fortune.
 * A staggered flock of long-necked, broad-winged cranes glides across the field;
 * a host-resolved `glide` phase drifts the whole flock laterally. The shader
 * contains NO time math — `glide` is host-resolved per frame; default 0 = static.
 *
 * DISTINCT FROM chidori-plover-drift (which is a compact chevron V flock): the
 * crane silhouette has a long extended neck + trailing legs and broad swept wings.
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

const PATTERN_NAME = 'tsuru-glide';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'glide',
    label: 'Glide',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Crane Size',
    min: 60,
    max: 260,
    step: 1,
    defaultValue: 140,
  },
  {
    type: 'slider',
    key: 'span',
    label: 'Wing Span',
    min: 0.25,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'neck',
    label: 'Neck Length',
    min: 0.25,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.42,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `glide` across one full cell per 4s loop, drifting
 * the crane flock laterally. Integer rate → seamless loop (the field is periodic
 * over one cell width).
 */
const defaultModulations: Record<string, ParamModulation> = {
  glide: {
    paramKey: 'glide',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

function hash01(cx: number, cy: number, seed: number): number {
  // Mirrors the GLSL tgHash: fract(sin(dot(c, (91.7, 233.1)) + seed*37) * 19273.13).
  const d = cx * 91.7 + cy * 233.1 + seed * 37.0;
  const s = Math.sin(d) * 19273.13;
  return s - Math.floor(s);
}

// scheme-mode: indexed — each crane cell takes a foreground palette colour.
export const tsuruGlide: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tsuru Glide',
  description: 'A staggered flock of long-necked cranes (tsuru) gliding across the sky',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel cell hash + a handful of step/abs ops, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.4, composite_4_p75_ms: 2.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tsuru-glide.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const glide = getParam(options, paramDefs, 'glide');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const span = getParam(options, paramDefs, 'span');
      const neck = getParam(options, paramDefs, 'neck');
      return {
        u_glide: glide,
        u_cellSize: cellSize / granularity,
        u_span: span,
        u_neck: neck,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cs = Math.max(cellSize / granularity, 1);
    const glide = getParam(options, paramDefs, 'glide');
    const span = getParam(options, paramDefs, 'span');
    const neck = getParam(options, paramDefs, 'neck');

    const seed = options.rand();

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gyRaw = y / cs;
      const row = Math.floor(gyRaw);
      for (let x = 0; x < width; x++) {
        const gx = x / cs + glide + (row % 2 === 0 ? 0 : 0.5);

        const cellX = Math.floor(gx);
        const fx = gx - cellX - 0.5;
        const fy = gyRaw - row - 0.5;

        const h = hash01(cellX, row, seed);

        const neckLeg = Math.abs(fy) <= 0.045 && Math.abs(fx) <= neck ? 1 : 0;
        const wingUp =
          Math.abs(fy - Math.abs(fx) * 0.6 + 0.02) <= 0.05 && Math.abs(fx) <= span ? 1 : 0;
        const wingDn =
          Math.abs(fy + Math.abs(fx) * 0.6 - 0.02) <= 0.05 && Math.abs(fx) <= span ? 1 : 0;
        const bodyBlob = Math.hypot(fx * 1.8, fy) <= 0.12 ? 1 : 0;

        const silhouette = Math.max(Math.max(neckLeg, bodyBlob), Math.max(wingUp, wingDn));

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
