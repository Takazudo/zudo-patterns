import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Spacing of the sparse pointer field before granularity (drives negative space).
  { type: 'slider', key: 'spacing', label: 'Pointer Spacing', min: 90, max: 280, step: 5, defaultValue: 170 },
  // Length of one balloon tail / pointer.
  { type: 'slider', key: 'tailLength', label: 'Tail Length', min: 26, max: 90, step: 2, defaultValue: 52 },
  // Base width of the tail as a fraction of its length.
  { type: 'slider', key: 'tailWidth', label: 'Tail Width', min: 0.18, max: 0.5, step: 0.02, defaultValue: 0.32 },
  colorOffsetParam(),
  // Granularity divides spacing: higher = denser pointer field (less negative space).
  granularityParam({ label: 'Pointer Density' }),
];

/**
 * Balloon Tail Pointers — a deliberately sparse field built ONLY from the tails
 * (pointers) that normally hang off speech balloons: small curved triangular
 * darts, each anchored to a tiny rim arc, scattered with lots of breathing room.
 * Maximizes negative space so the field reads as a light textural accent rather
 * than a busy fill — ideal as a calm photo/text backdrop.
 */
// scheme-mode: semantic — bg field, fg pointer darts
export const balloonTailPointers: PatternGenerator = {
  name: 'balloon-tail-pointers',
  displayName: 'Balloon Tail Pointers',
  description: 'Sparse field of speech-balloon tail pointers maximizing negative space',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    // Cap spacing to the canvas so the sparse field still places darts at tiny sizes.
    const spacing = Math.max(
      20,
      Math.min(getParam(options, paramDefs, 'spacing') / granularity, Math.min(width, height) * 0.7),
    );
    const tailLength = getParam(options, paramDefs, 'tailLength') / granularity;
    const tailWidth = getParam(options, paramDefs, 'tailWidth');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    const halfBase = (tailLength * tailWidth) / 2;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Generous jitter inside the wide cell preserves the airy scatter.
        const jx = (rand() - 0.5) * spacing * 0.7;
        const jy = (rand() - 0.5) * spacing * 0.7;
        const dir = rand() * Math.PI * 2;
        const colorIdx = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;
        const curveSign = rand() < 0.5 ? -1 : 1;

        const cx = col * spacing + spacing / 2 + jx;
        const cy = row * spacing + spacing / 2 + jy;
        if (cx < -spacing || cx > width + spacing || cy < -spacing || cy > height + spacing) continue;

        const color = fgColors[colorIdx];
        const dx = Math.cos(dir);
        const dy = Math.sin(dir);
        // Perpendicular unit for the base width.
        const px = -dy;
        const py = dx;

        // A curved dart: base across (cx,cy), tip out along dir, with a slight
        // sideways bow so it reads as a hand-drawn balloon tail.
        const baseL = { x: cx + px * halfBase, y: cy + py * halfBase };
        const baseR = { x: cx - px * halfBase, y: cy - py * halfBase };
        const tip = { x: cx + dx * tailLength, y: cy + dy * tailLength };
        const bow = tailLength * 0.28 * curveSign;
        const ctrl = {
          x: cx + dx * tailLength * 0.5 + px * bow,
          y: cy + dy * tailLength * 0.5 + py * bow,
        };

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(baseL.x, baseL.y);
        ctx.quadraticCurveTo(ctrl.x, ctrl.y, tip.x, tip.y);
        ctx.quadraticCurveTo(ctrl.x, ctrl.y, baseR.x, baseR.y);
        ctx.closePath();
        ctx.fill();

        // Tiny rim arc anchoring the tail to its imagined balloon.
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, tailLength * 0.06);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(cx, cy, halfBase * 1.4, dir + Math.PI / 2, dir + (3 * Math.PI) / 2);
        ctx.stroke();
      }
    }
  },
};
