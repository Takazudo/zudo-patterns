/**
 * gingham-fade-weave.ts — a gingham weave whose translucent threads fade in and
 * out, cycling the cloth between faint and bold (animated GLSL pattern).
 * checks-plaids batch (basic-145, pgen#2944).
 *
 * Horizontal and vertical translucent thread bands tint the background toward a
 * single fg color; crossings tint twice as strongly, giving the classic gingham
 * three-tone look (bg / single-band / crossing). A triangle LFO drives `fade`
 * 0→1→0 per 4s loop, breathing the thread opacity up and down seamlessly. NO
 * time math in the shader — `fade` is host-resolved per frame.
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

const PATTERN_NAME = 'gingham-fade-weave';
const PALETTE_SIZE = 8;
const BASE_CELL = 36;

const fr = Math.fround;

function fract(x: number): number {
  return fr(x - Math.floor(x));
}

const paramDefs: ParamDef[] = [
  // Motion carrier — thread opacity fade 0..1. Default 0 (neutral = static).
  {
    type: 'slider',
    key: 'fade',
    label: 'Fade',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'threadFrac',
    label: 'Thread Width',
    min: 0.2,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'fgIndex',
    label: 'Thread Color',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Triangle LFO ramps `fade` 0→1→0 over one 4s loop — a full opacity breath —
 * so the weave brightens and dims seamlessly at the loop boundary.
 */
const defaultModulations: Record<string, ParamModulation> = {
  fade: {
    paramKey: 'fade',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: minimal-2 — bg tinted by one fg thread color (gingham three-tone)
export const ginghamFadeWeave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Gingham Fade Weave',
  description: 'A gingham weave whose translucent threads fade in and out, cycling the cloth between faint and bold',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./gingham-fade-weave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const fade = getParam(options, paramDefs, 'fade');
      const threadFrac = getParam(options, paramDefs, 'threadFrac');
      const fgIndex = getParam(options, paramDefs, 'fgIndex');
      return {
        u_cellScale: BASE_CELL * granularity,
        u_baseCellScale: BASE_CELL,
        u_fade: fade,
        u_threadFrac: threadFrac,
        u_fgIndex: fgIndex,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const fade = getParam(options, paramDefs, 'fade');
    const threadFrac = getParam(options, paramDefs, 'threadFrac');
    const fgIndex = Math.round(getParam(options, paramDefs, 'fgIndex'));

    const cellScale = fr(BASE_CELL * granularity);
    const baseCellScale = fr(BASE_CELL);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];
    const fg = colors[Math.min(fgIndex + 1, PALETTE_SIZE - 1)];

    const cx = fr(width * 0.5);
    const cy = fr(height * 0.5);
    const recenter = fr(baseCellScale / cellScale);
    const opacity = fr(0.45 + fr(0.55 * fade));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const wpy = fr(fr(y - cy) + fr(cy * recenter));
      const posy = fract(fr(wpy / cellScale));
      const vThread = posy <= threadFrac ? 1 : 0;
      for (let x = 0; x < width; x++) {
        const wpx = fr(fr(x - cx) + fr(cx * recenter));
        const posx = fract(fr(wpx / cellScale));
        const hThread = posx <= threadFrac ? 1 : 0;

        const coverage = hThread + vThread;
        let tint = fr(fr(fr(coverage * 0.5) * opacity));
        if (tint < 0) tint = 0;
        if (tint > 1) tint = 1;

        const r = fr(bg[0] + fr(fr(fg[0] - bg[0]) * tint));
        const g = fr(bg[1] + fr(fr(fg[1] - bg[1]) * tint));
        const b = fr(bg[2] + fr(fr(fg[2] - bg[2]) * tint));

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
