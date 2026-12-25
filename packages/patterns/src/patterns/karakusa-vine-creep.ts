/**
 * karakusa-vine-creep.ts — Japanese arabesque (karakusa) interlocking vine
 * scroll with a creeping travel (animated GLSL pattern).
 *
 * Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991).
 *
 * Karakusa (唐草) is the stylised scrolling-vine motif. A sinusoidal vine
 * lattice cycles palette bands; a host-resolved `creep` phase scrolls the vine
 * along its length. The shader contains NO time math — `creep` is host-resolved
 * per frame; default 0 = static.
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

const PATTERN_NAME = 'karakusa-vine-creep';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'creep',
    label: 'Creep',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Vine Scale',
    min: 24,
    max: 200,
    step: 1,
    defaultValue: 80,
  },
  {
    type: 'slider',
    key: 'curl',
    label: 'Curl',
    min: 0.2,
    max: 3,
    step: 0.05,
    defaultValue: 1.2,
  },
  {
    type: 'slider',
    key: 'bands',
    label: 'Band Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `creep` across one full band period per 4s loop,
 * scrolling the vine along its length. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  creep: {
    paramKey: 'creep',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — vine bands cycle through palette[0..7]
export const karakusaVineCreep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Karakusa Vine Creep',
  description: 'Interlocking arabesque vine scroll creeping along its length',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of sin()/floor() ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./karakusa-vine-creep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const creep = getParam(options, paramDefs, 'creep');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const curl = getParam(options, paramDefs, 'curl');
      const bands = getParam(options, paramDefs, 'bands');
      return {
        u_creep: creep,
        u_vineScale: cellSize / granularity,
        u_curl: curl,
        u_bands: bands,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const vineScale = cellSize / granularity;
    const creep = getParam(options, paramDefs, 'creep');
    const curl = getParam(options, paramDefs, 'curl');
    const bands = getParam(options, paramDefs, 'bands');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const vs = Math.max(vineScale, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / vs;
      for (let x = 0; x < width; x++) {
        const u = x / vs;

        // Interlocking sinusoidal vine field — two phase-shifted scrolls.
        const vine =
          Math.sin((u + creep) * TWO_PI) * curl + Math.cos((v - creep) * TWO_PI) * curl;
        const band = vine + (u + v);
        const bucketRaw = Math.floor(band * bands);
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
