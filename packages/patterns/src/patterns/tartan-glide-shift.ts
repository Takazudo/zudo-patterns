/**
 * tartan-glide-shift.ts — a multi-color tartan sett sliding diagonally across the
 * field (animated GLSL pattern). checks-plaids batch (basic-145, pgen#2944).
 *
 * A repeating "sett" of colored stripes is laid on both axes; the warp (vertical
 * stripes) and weft (horizontal stripes) colors are averaged at each pixel to
 * give the woven crossing tone. A sawtooth LFO advances `slide` by one whole
 * sett (settSize units) per 4s loop, so the tartan glides diagonally and wraps
 * seamlessly. NO time math in the shader — `slide` is host-resolved per frame.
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

const PATTERN_NAME = 'tartan-glide-shift';
const PALETTE_SIZE = 8;
const BASE_CELL = 22;
const SETT_SIZE = 6; // stripe units per sett repeat; LFO depth = SETT_SIZE (integer)
// Fixed sett color sequence (fg indices 0..6). Encodes the classic tartan
// alternation; structural (not user-tweakable) — kept constant so the woven
// crossing palette reads as a recognisable plaid.
const SETT_COLORS = [0, 1, 0, 2, 3, 1];

const fr = Math.fround;

const paramDefs: ParamDef[] = [
  // Motion carrier — sett offset in units. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'slide',
    label: 'Slide',
    min: -12,
    max: 12,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO advances `slide` by one whole sett (SETT_SIZE = 6 units) per 4s
 * loop — an integer unit count — so the diagonal glide wraps without a seam.
 */
const defaultModulations: Record<string, ParamModulation> = {
  slide: {
    paramKey: 'slide',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [SETT_SIZE],
  },
};

function settColorAt(stripe: number): number {
  const k = ((stripe % SETT_COLORS.length) + SETT_COLORS.length) % SETT_COLORS.length;
  return Math.min(SETT_COLORS[k] + 1, PALETTE_SIZE - 1);
}

// scheme-mode: indexed — warp/weft stripes pull several fg colors from the sett
export const tartanGlideShift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tartan Glide Shift',
  description: 'A multi-color tartan sett sliding diagonally, its warp and weft stripes weaving as it travels',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tartan-glide-shift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const slide = getParam(options, paramDefs, 'slide');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_slide: slide,
        u_settSize: SETT_SIZE,
        u_settColors: [...SETT_COLORS],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const slide = getParam(options, paramDefs, 'slide');

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const unity = fr(fr(wpy / cellScale) + slide);
      let sy = Math.floor(unity) % SETT_SIZE;
      if (sy < 0) sy += SETT_SIZE;
      const weft = colors[settColorAt(sy)];
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const unitx = fr(fr(wpx / cellScale) + slide);
        let sx = Math.floor(unitx) % SETT_SIZE;
        if (sx < 0) sx += SETT_SIZE;
        const warp = colors[settColorAt(sx)];

        const r = fr(fr(warp[0] + weft[0]) * 0.5);
        const g = fr(fr(warp[1] + weft[1]) * 0.5);
        const b = fr(fr(warp[2] + weft[2]) * 0.5);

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
