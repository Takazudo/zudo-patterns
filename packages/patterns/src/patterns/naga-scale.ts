import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'scaleCols',
    label: 'Scales Across',
    min: 4,
    max: 26,
    step: 1,
    defaultValue: 11,
  },
  {
    type: 'slider',
    key: 'overlap',
    label: 'Row Overlap',
    min: 0.3,
    max: 0.75,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'highlight',
    label: 'Scale Highlight',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  granularityParam(),
];

/**
 * Naga Scale — overlapping serpent (naga) scales as on SE-Asian temple
 * balustrades: rows of fan-shaped scales, each row offset half a step and
 * overlapping the one below, with an inner highlight arc giving relief depth.
 */
// scheme-mode: semantic — scale colors from fg pool
export const nagaScale: PatternGenerator = {
  name: 'naga-scale',
  displayName: 'Naga Scale',
  description: 'Overlapping fan-shaped serpent scales in offset rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const scaleCols = getParam(options, paramDefs, 'scaleCols');
    const overlap = getParam(options, paramDefs, 'overlap');
    const highlight = getParam(options, paramDefs, 'highlight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cols = Math.max(2, Math.round(scaleCols / granularity));
    const sw = width / cols;
    const rowStep = sw * overlap;
    const rows = Math.ceil(height / rowStep) + 4;
    const r = sw * 0.62;

    // Draw back-to-front (top rows first so lower rows overlap on top).
    for (let row = -2; row < rows; row++) {
      const cy = row * rowStep;
      const xShift = (((row % 2) + 2) % 2) * (sw / 2);
      const rowColor = fgColors[((row) % fgColors.length + fgColors.length) % fgColors.length];

      for (let col = -2; col < cols + 2; col++) {
        const cx = col * sw + xShift;
        const tint = rand(); // unconditional draw
        if (cx < -sw || cx > width + sw || cy < -rowStep || cy > height + rowStep) continue;

        // Scale body: a downward fan (half-disc).
        const fill = tint < 0.15 ? fgColors[((row + 1) % fgColors.length + fgColors.length) % fgColors.length] : rowColor;
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI);
        ctx.closePath();
        ctx.fill();

        // Rim
        ctx.strokeStyle = darken(fill, 0.35);
        ctx.lineWidth = Math.max(0.6, r * 0.06);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI);
        ctx.stroke();

        // Inner highlight arc
        if (highlight > 0) {
          ctx.strokeStyle = withAlpha(fgColors[((row + 2) % fgColors.length + fgColors.length) % fgColors.length], highlight);
          ctx.lineWidth = Math.max(0.6, r * 0.12);
          ctx.beginPath();
          ctx.arc(cx, cy, r * 0.55, Math.PI * 0.15, Math.PI * 0.85);
          ctx.stroke();
        }
      }
    }
  },
};
