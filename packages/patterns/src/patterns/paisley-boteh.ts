import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'columns',
    label: 'Columns',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'curl',
    label: 'Curl',
    type: 'slider',
    min: 0.2,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.8,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Paisley / boteh — rows of teardrop motifs with a curled tip, each filled
 * with a body color and an inner outline echo. Alternate rows are mirrored
 * and offset for the classic half-drop repeat.
 */
// scheme-mode: semantic — bg + boteh body/outline colors from fg pool
export const paisleyBoteh: PatternGenerator = {
  name: 'paisley-boteh',
  displayName: 'Paisley Boteh',
  description: 'Rows of curled paisley teardrop motifs in a half-drop repeat',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const columns = Math.max(1, Math.round(getParam(options, paramDefs, 'columns')));
    const curl = getParam(options, paramDefs, 'curl');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cellW = width / columns / granularity;
    const cellH = cellW * 1.5;
    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / cellH) + 4;
    const { ox } = centeredGridOrigin(width, height, cellW);
    const { oy } = centeredGridOrigin(width, height, cellH);

    const drawBoteh = (cx: number, cy: number, s: number, mirror: number, color: string): void => {
      // Teardrop: round bottom bulb, tip curling toward the top.
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(mirror, 1);
      ctx.beginPath();
      ctx.moveTo(0, s * 0.55);
      // right side bulging out then curling in to the tip
      ctx.bezierCurveTo(s * 0.6, s * 0.5, s * 0.62, -s * 0.05, s * 0.18, -s * 0.35);
      ctx.bezierCurveTo(s * 0.02 - curl * s * 0.18, -s * 0.5, -s * 0.05, -s * 0.55, -s * 0.18, -s * 0.45);
      // left side back down to the bulb
      ctx.bezierCurveTo(-s * 0.55, -s * 0.2, -s * 0.55, s * 0.4, 0, s * 0.55);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellW + (row % 2 === 0 ? 0 : cellW / 2) + ox;
        const cy = row * cellH + cellH / 2 + oy;
        if (cx < -cellW || cx > width + cellW || cy < -cellH || cy > height + cellH) continue;

        const ci = Math.floor(rand() * fgColors.length);
        const body = fgColors[(ci + colorOffset) % fgColors.length];
        const accent = fgColors[(ci + colorOffset + 2) % fgColors.length];
        const mirror = (col + row) % 2 === 0 ? 1 : -1;
        const s = cellW * 0.7;

        ctx.fillStyle = body;
        drawBoteh(cx, cy, s, mirror, body);

        // inner echo
        ctx.fillStyle = withAlpha(accent, 0.85);
        drawBoteh(cx, cy, s * 0.55, mirror, accent);
        const innerBody = fgColors[(ci + colorOffset + 4) % fgColors.length];
        ctx.fillStyle = withAlpha(innerBody, 0.9);
        drawBoteh(cx, cy, s * 0.28, mirror, innerBody);
      }
    }
  },
};
