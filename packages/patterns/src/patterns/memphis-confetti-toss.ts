import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pieceCount',
    label: 'Confetti Count',
    min: 20,
    max: 160,
    step: 5,
    defaultValue: 70,
  },
  {
    type: 'slider',
    key: 'pieceSize',
    label: 'Piece Size',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  granularityParam(),
];

/**
 * Memphis confetti toss — scattered 80s Memphis-Milano confetti: tiny triangles,
 * circles, plus-signs, dashes and squiggles flung across the field at random
 * angles, in clashing bright colors.
 */
// scheme-mode: semantic — bg + confetti from fg pool
export const memphisConfettiToss: PatternGenerator = {
  name: 'memphis-confetti-toss',
  displayName: 'Memphis Confetti Toss',
  description: 'Scattered 80s Memphis shapes — triangles, plus signs, dashes and dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const pieceCount = getParam(options, paramDefs, 'pieceCount');
    const pieceSize = getParam(options, paramDefs, 'pieceSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const size = pieceSize * granularity;
    const count = Math.max(1, Math.floor(pieceCount * granularity));

    for (let i = 0; i < count; i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const angle = rand() * Math.PI * 2;
      const kind = Math.floor(rand() * 5);
      const colorIdx = Math.floor(rand() * fgColors.length);
      const s = size * (0.6 + rand() * 0.8);

      const color = fgColors[colorIdx % fgColors.length];
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, s * 0.18);
      ctx.lineCap = 'round';

      if (kind === 0) {
        // triangle
        ctx.beginPath();
        ctx.moveTo(0, -s / 2);
        ctx.lineTo(s / 2, s / 2);
        ctx.lineTo(-s / 2, s / 2);
        ctx.closePath();
        ctx.fill();
      } else if (kind === 1) {
        // dot
        ctx.beginPath();
        ctx.arc(0, 0, s / 2.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (kind === 2) {
        // plus sign
        ctx.beginPath();
        ctx.moveTo(-s / 2, 0);
        ctx.lineTo(s / 2, 0);
        ctx.moveTo(0, -s / 2);
        ctx.lineTo(0, s / 2);
        ctx.stroke();
      } else if (kind === 3) {
        // dash
        ctx.beginPath();
        ctx.moveTo(-s / 2, 0);
        ctx.lineTo(s / 2, 0);
        ctx.stroke();
      } else {
        // squiggle (two arcs)
        ctx.beginPath();
        ctx.arc(-s / 4, 0, s / 4, Math.PI, 0);
        ctx.arc(s / 4, 0, s / 4, Math.PI, 0, true);
        ctx.stroke();
      }
      ctx.restore();
    }
  },
};
