import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of decade bands (powers) spanning the canvas — log-paper scale count.
  { type: 'slider', key: 'decades', label: 'Decades', min: 2, max: 6, step: 1, defaultValue: 4 },
  // Mantissa lines drawn per decade (e.g. 9 → 1,2,3..9 graph-paper ticks).
  { type: 'slider', key: 'perDecade', label: 'Lines / Decade', min: 4, max: 9, step: 1, defaultValue: 9 },
  // Stroke weight of the log grid lines.
  { type: 'slider', key: 'weight', label: 'Line Weight', min: 1, max: 4, step: 0.5, defaultValue: 1.5 },
  granularityParam({ label: 'Mesh Scale' }),
];

/**
 * Logarithmic Mesh Grid — semi-log graph paper: lines compress toward each
 * decade boundary on both axes, so cells shrink across the page in the familiar
 * log-paper cadence. Decade boundaries are drawn bold.
 */
// scheme-mode: semantic — bg paper with log-spaced rules (bold decades) from the fg pool
export const logarithmicMeshGrid: PatternGenerator = {
  name: 'logarithmic-mesh-grid',
  displayName: 'Logarithmic Mesh Grid',
  description: 'Log-paper mesh: lines compress toward each decade boundary on both axes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const decades = getParam(options, paramDefs, 'decades');
    const perDecade = getParam(options, paramDefs, 'perDecade');
    const weight = getParam(options, paramDefs, 'weight');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity tightens (compresses) the visible decade span across the axis.
    const decadeSpan = decades / granularity;
    const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    // Build normalized log positions in [0,1]: bold at integer decades.
    const positions: { t: number; major: boolean }[] = [];
    for (let d = 0; d <= Math.ceil(decadeSpan); d++) {
      for (let m = 1; m <= perDecade; m++) {
        const t = (d + Math.log10(m)) / decadeSpan;
        if (t < -0.001 || t > 1.001) continue;
        positions.push({ t, major: m === 1 });
      }
    }

    ctx.strokeStyle = color;
    // Vertical lines along x.
    for (const p of positions) {
      const x = p.t * width;
      ctx.globalAlpha = p.major ? 1 : 0.4;
      ctx.lineWidth = p.major ? weight * 1.6 : weight;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    // Horizontal lines along y.
    for (const p of positions) {
      const y = p.t * height;
      ctx.globalAlpha = p.major ? 1 : 0.4;
      ctx.lineWidth = p.major ? weight * 1.6 : weight;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  },
};
