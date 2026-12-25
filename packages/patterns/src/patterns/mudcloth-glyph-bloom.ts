import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Glyph Columns',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * mudcloth-glyph-bloom — a grid of hand-painted Bogolan (mudcloth) glyphs — bars,
 * dots and crosses — that swell and shrink as a diagonal bloom wave travels over
 * the cloth, each symbol growing to full size as the pulse reaches it then
 * settling back.
 *
 * Motion: a traveling scale pulse `sin(phase − (r+c))` over the 4s loop; a phase
 * offset puts t=0 mid-bloom so the still frame already differs from later frames,
 * and the lit glyphs at t=0 are lit again at t=4s (seamless).
 */
// scheme-mode: indexed — glyph ink colour from fgColors over a contrasting bar
export const mudclothGlyphBloom: PatternGenerator = {
  name: 'mudcloth-glyph-bloom',
  displayName: 'Mudcloth Glyph Bloom',
  description: 'A grid of hand-painted Bogolan mudcloth glyphs — bars, dots and crosses — that swell to full size then shrink as a diagonal bloom pulse sweeps across the cloth',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cellW = width / cols;
    // Granularity controls how many glyph rows run down the cloth.
    const rows = Math.max(3, Math.floor((height / cellW) * granularity));
    const cellH = height / rows;

    // Quarter-cycle offset so t=0 is mid-bloom (not at a sine zero/peak).
    const phase = loopPhase(options.timeSec, 4, 1) + Math.PI / 2;

    for (let r = 0; r < rows + 4; r++) {
      if (r >= rows) break;
      for (let c = 0; c < cols + 4; c++) {
        if (c >= cols) break;
        const cx = (c + 0.5) * cellW;
        const cy = (r + 0.5) * cellH;
        // Bloom amount 0..1 traveling diagonally across the grid.
        const bloom = 0.5 + 0.5 * Math.sin(phase - (r + c) * 0.8);
        const ink = palette[(r + c * 2) % palette.length];
        const accent = palette[(r * 3 + c) % palette.length];
        const maxRad = Math.min(cellW, cellH) * 0.42;
        const rad = maxRad * (0.35 + 0.65 * bloom);

        // Alternate glyph by parity: bar-and-dots vs cross.
        if ((r + c) % 2 === 0) {
          ctx.fillStyle = ink;
          ctx.fillRect(cx - rad, cy - rad * 0.28, rad * 2, rad * 0.56);
          ctx.fillStyle = accent;
          ctx.beginPath();
          ctx.arc(cx - rad * 0.6, cy, rad * 0.18, 0, Math.PI * 2);
          ctx.arc(cx + rad * 0.6, cy, rad * 0.18, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = ink;
          ctx.fillRect(cx - rad * 0.22, cy - rad, rad * 0.44, rad * 2);
          ctx.fillRect(cx - rad, cy - rad * 0.22, rad * 2, rad * 0.44);
          ctx.fillStyle = accent;
          ctx.beginPath();
          ctx.arc(cx, cy, rad * 0.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
