import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Key Size (Granularity)' }),
  {
    key: 'strokeWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    key: 'bandGap',
    label: 'Band Gap',
    type: 'slider',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.2,
  },
];

/**
 * Greek Wave — running Greek-key (meander) wave border bands, stacked.
 * Each band traces a continuous angular meander spiral; rows alternate
 * direction and palette color for a layered border look.
 */
// scheme-mode: semantic — bg + meander key strokes from fg pool
export const greekWave: PatternGenerator = {
  name: 'greek-wave',
  displayName: 'Greek Wave',
  description: 'Running Greek-key meander wave border bands, stacked',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strokeFactor = getParam(options, paramDefs, 'strokeWidth');
    const bandGap = getParam(options, paramDefs, 'bandGap');

    const unit = (Math.max(width, height) / 8) / granularity;
    const keyW = unit * 2; // width of one meander repeat
    const keyH = unit; // height of band band content
    const rowH = keyH * (1 + bandGap);
    const lineWidth = Math.max(1, unit * strokeFactor);

    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    ctx.lineWidth = lineWidth;

    const reps = Math.ceil(width / keyW) + 4;
    const rows = Math.ceil(height / rowH) + 4;

    // Anchor both axes about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowH);
    const { ox } = centeredGridOrigin(width, height, keyW);

    for (let row = -2; row < rows; row++) {
      const y0 = row * rowH + oy;
      const colorIdx = Math.floor(rand() * fgColors.length);
      const dir = row % 2 === 0 ? 1 : -1;
      if (y0 < -rowH || y0 > height + rowH) continue;

      ctx.strokeStyle = fgColors[wrapIndex(colorIdx, fgColors.length)];
      const m = lineWidth; // inset margin for the spiral arms
      ctx.beginPath();
      for (let r = -2; r < reps; r++) {
        const bx = r * keyW + ox;
        // One meander unit (Greek key spiral) drawn as connected segments.
        // Coordinates expressed left→right then mirrored by dir.
        const X = (fx: number) => bx + (dir > 0 ? fx : keyW - fx);
        const pts: [number, number][] = [
          [0, keyH],
          [0, m],
          [keyW - m, m],
          [keyW - m, keyH - m],
          [keyW * 0.4, keyH - m],
          [keyW * 0.4, keyH * 0.4],
          [keyW * 0.7, keyH * 0.4],
          [keyW * 0.7, keyH - m * 2],
        ];
        for (let i = 0; i < pts.length; i++) {
          const px = X(pts[i][0]);
          const py = y0 + pts[i][1];
          if (r === -2 && i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
    }
  },
};
