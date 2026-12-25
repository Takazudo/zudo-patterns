/**
 * botan-unfurl.ts — Japanese peony (botan 牡丹) layered petals with a slow
 * unfurl rotation (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch A: Blossoms & Flowers (pgen#3028).
 *
 * Botan (牡丹) is the peony — the "king of flowers" with many layered, lobed
 * petals. Each cell holds one peony: concentric petal layers, each lobed. A
 * host-resolved `unfurl` phase rotates each layer by a radius-dependent twist,
 * so the bloom slowly opens (outer layers lead, inner layers lag). The shader
 * contains NO time math — `unfurl` is host-resolved per frame; default 0 =
 * static.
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

const PATTERN_NAME = 'botan-unfurl';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'unfurl',
    label: 'Unfurl',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Peony Size',
    min: 48,
    max: 300,
    step: 1,
    defaultValue: 140,
  },
  {
    type: 'slider',
    key: 'lobes',
    label: 'Petal Lobes',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'layers',
    label: 'Petal Layers',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps `unfurl` through one full 2π cycle per 4s loop, so
 * the peony layers twist open and back exactly once per loop. Integer rate →
 * seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  unfurl: {
    paramKey: 'unfurl',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — layer/lobe bands cycle through palette[0..7]
export const botanUnfurl: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Botan Unfurl',
  description: 'Layered peony petals slowly unfurling with a radius-graded twist',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a few trig/floor ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./botan-unfurl.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const unfurl = getParam(options, paramDefs, 'unfurl');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const lobes = getParam(options, paramDefs, 'lobes');
      const layers = getParam(options, paramDefs, 'layers');
      return {
        u_unfurl: unfurl,
        u_cell: cellSize / granularity,
        u_lobes: lobes,
        u_layers: layers,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const cell = cellSize / granularity;
    const unfurl = getParam(options, paramDefs, 'unfurl');
    const lobes = getParam(options, paramDefs, 'lobes');
    const layers = getParam(options, paramDefs, 'layers');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cs = Math.max(cell, 1);
    const TWO_PI = Math.PI * 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cx = x / cs - Math.floor(x / cs) - 0.5;
        const cy = y / cs - Math.floor(y / cs) - 0.5;

        const r = Math.sqrt(cx * cx + cy * cy);
        const angle = Math.atan2(cy, cx);

        const layer = Math.floor(r * layers * 2);
        const twist = unfurl * (layer + 1) * 0.25;
        const a = angle + twist;
        const lobeIdx = Math.floor((a / TWO_PI + 0.5) * lobes);
        const bandRaw = layer + lobeIdx;
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
