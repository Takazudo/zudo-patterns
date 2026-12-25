import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'courseDivisions', label: 'Course Divisions', min: 3, max: 12, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'eggWidth', label: 'Egg Width', min: 0.5, max: 0.95, step: 0.05, defaultValue: 0.72 },
  { type: 'slider', key: 'dartLength', label: 'Dart Length', min: 0.3, max: 0.9, step: 0.05, defaultValue: 0.6 },
  { type: 'toggle', key: 'shaded', label: 'Shaded Relief', defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Egg-and-dart — the ovolo molding of Greek and Roman cornices: rows of
 * convex egg ovals each framed by a shell, separated by pointed darts
 * (arrowheads). Stacked as horizontal relief courses.
 */
// scheme-mode: semantic — bg + egg/dart relief from fg pool
export const eggAndDartBand: PatternGenerator = {
  name: 'egg-and-dart-band',
  displayName: 'Egg and Dart Band',
  description: 'Classical ovolo molding of convex eggs framed by pointed darts',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const courseDivisions = getParam(options, paramDefs, 'courseDivisions');
    const eggWidth = getParam(options, paramDefs, 'eggWidth');
    const dartLength = getParam(options, paramDefs, 'dartLength');
    const shaded = getParam(options, paramDefs, 'shaded');

    const courseH = (Math.max(width, height) / courseDivisions) / granularity;
    const pitch = courseH;
    const { ox, oy } = centeredGridOrigin(width, height, pitch);
    const rows = Math.ceil(height / courseH) + 4;
    const cols = Math.ceil(width / pitch) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      const cyTop = row * courseH + oy;
      const jitter = rand(); // unconditional draw for stability
      if (cyTop < -courseH || cyTop > height + courseH) continue;

      const eggColor = fgColors[((row % fgColors.length) + fgColors.length) % fgColors.length];
      const dartColor = fgColors[((row + 3) % fgColors.length + fgColors.length) % fgColors.length];
      const cy = cyTop + courseH * 0.5;
      const eggRx = pitch * 0.5 * eggWidth;
      const eggRy = courseH * 0.42;

      for (let col = -2; col < cols; col++) {
        const cx = col * pitch + ox + pitch * 0.5;
        if (cx < -pitch || cx > width + pitch) continue;

        // shell frame around the egg
        ctx.strokeStyle = withAlpha(eggColor, 0.85);
        ctx.lineWidth = Math.max(0.6, courseH * 0.06 / granularity);
        ctx.beginPath();
        ctx.ellipse(cx, cy, eggRx * 1.12, eggRy * 1.05, 0, Math.PI, Math.PI * 2);
        ctx.stroke();

        // convex egg body
        ctx.fillStyle = eggColor;
        ctx.beginPath();
        ctx.ellipse(cx, cy, eggRx, eggRy, 0, 0, Math.PI * 2);
        ctx.fill();
        if (shaded === 1) {
          ctx.fillStyle = withAlpha(lighten(eggColor, 0.4), 0.55);
          ctx.beginPath();
          ctx.ellipse(cx - eggRx * 0.3, cy - eggRy * 0.3, eggRx * 0.45, eggRy * 0.45, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = withAlpha(darken(eggColor, 0.45), 0.4);
          ctx.beginPath();
          ctx.ellipse(cx + eggRx * 0.35, cy + eggRy * 0.3, eggRx * 0.4, eggRy * 0.4, 0, 0, Math.PI * 2);
          ctx.fill();
        }

        // pointed dart between this egg and the next
        const dx = cx + pitch * 0.5;
        const dh = courseH * dartLength;
        ctx.fillStyle = dartColor;
        ctx.beginPath();
        ctx.moveTo(dx, cy - dh * 0.5);
        ctx.lineTo(dx + pitch * 0.12, cy);
        ctx.lineTo(dx, cy + dh * 0.5);
        ctx.lineTo(dx - pitch * 0.12, cy);
        ctx.closePath();
        ctx.fill();
      }
      void jitter;
    }
  },
};
