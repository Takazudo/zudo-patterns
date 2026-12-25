/**
 * tachiwaki-steam-rise.ts — Japanese rising-steam (tachiwaki) wavy vertical
 * bands with an upward rise (animated GLSL pattern).
 *
 * Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991).
 *
 * Tachiwaki (立涌) is the motif of paired wavy lines bulging and pinching to
 * suggest rising steam. Vertical bulge-bands cycle palette colors; a
 * host-resolved `rise` phase travels the bulges upward. The shader contains NO
 * time math — `rise` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'tachiwaki-steam-rise';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'rise',
    label: 'Rise',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Column Width',
    min: 24,
    max: 200,
    step: 1,
    defaultValue: 90,
  },
  {
    type: 'slider',
    key: 'bulge',
    label: 'Bulge',
    min: 0,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'bands',
    label: 'Band Count',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `rise` across one full band period per 4s loop,
 * travelling the steam bulges upward. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  rise: {
    paramKey: 'rise',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — steam bulge bands cycle through palette[0..7]
export const tachiwakiSteamRise: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tachiwaki Steam Rise',
  description: 'Paired wavy steam columns bulging and rising upward',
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
    loadFragSource: () => import('./tachiwaki-steam-rise.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const rise = getParam(options, paramDefs, 'rise');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const bulge = getParam(options, paramDefs, 'bulge');
      const bands = getParam(options, paramDefs, 'bands');
      return {
        u_rise: rise,
        u_colWidth: cellSize / granularity,
        u_bulge: bulge,
        u_bands: bands,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const colWidth = cellSize / granularity;
    const rise = getParam(options, paramDefs, 'rise');
    const bulge = getParam(options, paramDefs, 'bulge');
    const bands = getParam(options, paramDefs, 'bands');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cw = Math.max(colWidth, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / cw;
      // Vertical bulge wave travelling upward with rise.
      const bulgeWave = bulge * Math.sin((v + rise) * TWO_PI);
      for (let x = 0; x < width; x++) {
        const u = x / cw + bulgeWave;
        // Distance to nearest column center, folded to a band coordinate.
        const tri = Math.abs(u - Math.floor(u) - 0.5) * 2;
        const band = tri + (v + rise);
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
