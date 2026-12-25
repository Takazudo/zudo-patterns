/**
 * scallop-glide-march.ts — a seigaiha scallop field that glides/marches
 * sideways. waves-scallops batch (basic-148, pgen#2934). The `march` phase param
 * (-1..1) drives the horizontal offset so the scallop arcs crawl across.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'scallop-glide-march';
const PALETTE_SIZE = 8;
const BASE_CELL = 44;

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — horizontal march offset -1..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'march',
    label: 'March',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Scallop Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  march: {
    paramKey: 'march',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2 — bg + one fg scallop color, arcs march sideways
export const scallopGlideMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Scallop Glide March',
  description: 'A seigaiha scallop field whose arcs march sideways',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./scallop-glide-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const march = getParam(options, paramDefs, 'march');
      const ringCount = getParam(options, paramDefs, 'ringCount');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_march: march,
        u_ringCount: ringCount,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const march = getParam(options, paramDefs, 'march');
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const litIdx = Math.min(fgIndex + 1, PALETTE_SIZE - 1);

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    const marchOffset = fr(march * cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const rowIdx = Math.floor(fr(wpy / cellScale));
      const fracY = fr(fr(wpy / cellScale) - rowIdx);
      const shift = (((rowIdx % 2) + 2) % 2) * 0.5;
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(fr(x - cx) + fr(cx * recenter)) - marchOffset);
        const ux = fr(fr(wpx / cellScale) + shift);
        const fracX = fr(ux - Math.floor(ux));
        const ddx = fr(fracX - 0.5);
        const dist = fr(Math.sqrt(fr(fr(ddx * ddx) + fr(fracY * fracY))));
        const ring = Math.floor(fr(dist * fr(ringCount * 2)));
        const idx = ((ring % 2) + 2) % 2 === 0 ? litIdx : 0;

        const [r, g, b] = colors[idx];
        const o = (y * width + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
