/**
 * yukiwa-spin.ts — Japanese snow-ring crest (yukiwa 雪輪) with slow spin +
 * twinkle (animated GLSL pattern).
 *
 * Batch F: Sky, Water & Snow — japanese-manga (pgen#3033).
 *
 * Yukiwa (雪輪) is the classical "snow ring" crest — a circle with a notched,
 * scalloped rim, evoking a snow crystal frozen into a roundel. A grid of yukiwa
 * roundels tiles the canvas; each roundel's notched rim is defined by an angular
 * cosine ripple. A host-resolved `spin` phase slowly rotates every roundel's
 * notch pattern, and the same phase drives a per-cell twinkle (palette index
 * shimmer). NO time math in the shader; spin is host-resolved per frame;
 * default 0 = static.
 *
 * Distinct from ring/circle twins: the rim is NOTCHED (angular |cos| scallops)
 * and the motif SPINS about its own centre while twinkling — not a concentric
 * ripple, pulse, or expanding ring.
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

const PATTERN_NAME = 'yukiwa-spin';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'spin',
    label: 'Spin',
    min: -2,
    max: 2,
    step: 0.005,
    defaultValue: 0,
  },
  // ── Structural sliders ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Roundel Size',
    min: 40,
    max: 260,
    step: 1,
    defaultValue: 120,
  },
  {
    type: 'slider',
    key: 'notches',
    label: 'Rim Notches',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'radius',
    label: 'Ring Radius',
    min: 0.25,
    max: 0.48,
    step: 0.01,
    defaultValue: 0.38,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 rotates `spin` smoothly through one full cycle per 4s loop,
 * slowly spinning each roundel's notched rim and shimmering the twinkle.
 * Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  spin: {
    paramKey: 'spin',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — roundel rings cycle through palette[0..7]
export const yukiwaSpin: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Yukiwa Spin',
  description: 'Notched snow-ring crests slowly spinning and twinkling',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel polar math + a couple of cos()/floor() ops, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./yukiwa-spin.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const spin = getParam(options, paramDefs, 'spin');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const notches = getParam(options, paramDefs, 'notches');
      const radius = getParam(options, paramDefs, 'radius');
      return {
        u_spin: spin,
        u_cellSize: cellSize / granularity,
        u_notches: notches,
        u_radius: radius,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const spin = getParam(options, paramDefs, 'spin');
    const notches = getParam(options, paramDefs, 'notches');
    const radius = getParam(options, paramDefs, 'radius');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cs = Math.max(cellSize, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const cellY = Math.floor(y / cs);
      const ly = (y / cs - cellY - 0.5) * 2; // -1..1 within cell
      for (let x = 0; x < width; x++) {
        const cellX = Math.floor(x / cs);
        const lx = (x / cs - cellX - 0.5) * 2;

        const dist = Math.sqrt(lx * lx + ly * ly);
        const ang = Math.atan2(ly, lx);

        // Per-cell twinkle: each roundel shimmers its base color index, driven
        // by the spin phase so the whole field twinkles as it spins.
        const cellHash = ((cellX * 73856093) ^ (cellY * 19349663)) >>> 0;
        const twinkle = Math.floor(spin * 2 + (cellHash % PALETTE_SIZE));

        // Notched rim: the effective radius wobbles with angle (scalloped edge),
        // and the notch pattern rotates with spin.
        const notchedR = radius + 0.05 * Math.cos(notches * (ang + spin * TWO_PI));

        // Bucket: inside the notched ring → ring color; outside → background-ish
        // band by distance. Hard floor() so GPU static branch byte-matches.
        let bucketRaw: number;
        if (dist < notchedR) {
          bucketRaw = twinkle + 1;
        } else {
          bucketRaw = twinkle + Math.floor((dist - notchedR) * PALETTE_SIZE) + 2;
        }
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
