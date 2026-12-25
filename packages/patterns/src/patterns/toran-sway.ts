import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'hangs',
    label: 'Hangings',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

/**
 * toran-sway — rows of toran door-hangings: triangular cloth leaves strung from
 * a top cord that sway gently in a breeze, like the auspicious garlands hung
 * over Indian doorways during festivals. Each pendant pivots from its anchor.
 *
 * Motion: every hanging swings with `sin(phase + columnOffset)` so the row of
 * pendants sways in a traveling breeze, returning to rest at t=4s (seamless).
 */
// scheme-mode: indexed — leaf cloth from fgColors, tassel tip toward an accent
export const toranSway: PatternGenerator = {
  name: 'toran-sway',
  displayName: 'Toran Sway',
  description: 'Rows of toran doorway hangings — triangular cloth pendants strung from a cord — swaying gently as a breeze travels along each garland',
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
    const hangs = Math.round(getParam(options, paramDefs, 'hangs'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const rowH = (height / 2.4) / granularity;
    const rows = Math.ceil(height / rowH) + 1;
    const colW = width / hangs;
    const phase = loopPhase(options.timeSec, 4, 1);

    for (let row = 0; row < rows; row++) {
      const cordY = row * rowH + rowH * 0.15;
      // Top cord.
      ctx.strokeStyle = lerpColor(palette[row % palette.length], bg, 0.4);
      ctx.lineWidth = Math.max(1, rowH * 0.04);
      ctx.beginPath();
      ctx.moveTo(0, cordY);
      ctx.lineTo(width, cordY);
      ctx.stroke();

      for (let h = 0; h < hangs; h++) {
        const anchorX = (h + 0.5) * colW;
        const leafLen = rowH * 0.7;
        const leafW = colW * 0.7;
        // Pendant swings; breeze travels along the cord.
        const swing = 0.35 * Math.sin(phase + h * 0.8 + row * 0.5);
        const tipX = anchorX + Math.sin(swing) * leafLen;
        const tipY = cordY + Math.cos(swing) * leafLen;
        const cloth = palette[(row * hangs + h) % palette.length];
        const accent = palette[(row * hangs + h + 1) % palette.length];

        // Triangular leaf.
        const perpX = Math.cos(swing) * (leafW / 2);
        const perpY = -Math.sin(swing) * (leafW / 2);
        ctx.fillStyle = lerpColor(cloth, bg, 0.1);
        ctx.beginPath();
        ctx.moveTo(anchorX - perpX, cordY - perpY);
        ctx.lineTo(anchorX + perpX, cordY + perpY);
        ctx.lineTo(tipX, tipY);
        ctx.closePath();
        ctx.fill();

        // Tassel dot at the tip.
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.arc(tipX, tipY, Math.max(1, leafW * 0.12), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
