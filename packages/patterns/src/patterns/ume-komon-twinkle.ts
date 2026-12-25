import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Blossom Columns',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * ume-komon-twinkle — a komon scatter of five-petal ume (plum) blossoms in a
 * brick-offset grid. Blossoms twinkle: each blooms (grows + brightens) then
 * fades on its own staggered phase, like plum flowers catching light.
 *
 * Motion: per-blossom scale/brightness `0.5+0.5·sin(phase − offset)` with a
 * single-cycle phase, so the twinkle at t=0 returns at t=4s — seamless.
 */
// scheme-mode: indexed — petals from fgColors, brightened toward accent on bloom
export const umeKomonTwinkle: PatternGenerator = {
  name: 'ume-komon-twinkle',
  displayName: 'Ume Komon Twinkle',
  description: 'A komon scatter of five-petal plum blossoms in a brick-offset field, each flower swelling and brightening then fading on its own staggered twinkle',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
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
    const rows = Math.max(3, Math.floor((height / cellW) * granularity));
    const cellH = height / rows;
    const accent = palette[palette.length > 1 ? 1 : 0];

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows + 1; r++) {
      for (let c = 0; c < cols + 1; c++) {
        // Brick offset every other row.
        const ox = (r % 2 === 0) ? 0 : cellW * 0.5;
        const cx = c * cellW + ox;
        const cy = (r + 0.5) * cellH;
        const baseR = Math.min(cellW, cellH) * 0.34;
        // Staggered twinkle: 0 dim/small, 1 bright/full.
        const tw = 0.5 + 0.5 * Math.sin(phase - (r * 1.7 + c * 2.3));
        const rad = baseR * (0.65 + 0.35 * tw);
        const petalCol = lerpColor(
          lerpColor(palette[(r * 3 + c) % palette.length], bg, 0.18),
          accent,
          tw * 0.5,
        );
        ctx.fillStyle = petalCol;
        // Five petals around the centre.
        for (let p = 0; p < 5; p++) {
          const a = (p / 5) * Math.PI * 2 - Math.PI / 2;
          const px = cx + Math.cos(a) * rad * 0.5;
          const py = cy + Math.sin(a) * rad * 0.5;
          ctx.beginPath();
          ctx.arc(px, py, rad * 0.42, 0, Math.PI * 2);
          ctx.fill();
        }
        // Bright stamen centre.
        ctx.fillStyle = lerpColor(accent, bg, 0.2 - tw * 0.15);
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 0.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
