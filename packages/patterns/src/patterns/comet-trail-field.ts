import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions (Granularity)',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    // Number of tapering tail segments behind each comet head.
    key: 'tailSegments',
    label: 'Tail Segments',
    type: 'slider',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    // Longest tail as a multiple of cell size; per-comet depth scales it, so the
    // mix of long and short tails reads as near vs. far (the parallax depth cue).
    key: 'maxTail',
    label: 'Max Tail Length',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.1,
    defaultValue: 3,
  },
  {
    // How fast the tail fades from the bright head toward the background.
    key: 'fadeRate',
    label: 'Tail Fade Rate',
    type: 'slider',
    min: 0.3,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.72,
  },
];

/**
 * Comet Trail Field — scattered comet-like dots, each dragging a tapering tail of
 * fading, shrinking dabs. A seeded depth per comet sets both head size and tail
 * length together: near comets are big with long tails, far ones are small with
 * stubby tails — the differential trail length frozen as a parallax depth field.
 * Tails (faint, far end) are drawn first; the bright head last.
 */
// scheme-mode: semantic — bg + comet head/tail colors from fg pool
export const cometTrailField: PatternGenerator = {
  name: 'comet-trail-field',
  displayName: 'Comet Trail Field',
  description: 'Comet dots with tapering fading tails of differing length — a frozen parallax depth field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const tailSegments = Math.max(3, Math.round(getParam(options, paramDefs, 'tailSegments')));
    const maxTail = getParam(options, paramDefs, 'maxTail');
    const fadeRate = getParam(options, paramDefs, 'fadeRate');

    const cell = Math.max(width, height) / gridDivisions;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Consume rand() UNCONDITIONALLY — jittered position, depth, direction, color.
        const px = (col + rand()) * cell;
        const py = (row + rand()) * cell;
        const depth = rand(); // 0 = far/small/short, 1 = near/big/long
        const angle = rand() * Math.PI * 2;
        const colorIdx = Math.floor(rand() * fgColors.length);

        if (px < -cell || px > width + cell || py < -cell || py > height + cell) continue;

        const color = fgColors[colorIdx % fgColors.length];
        const headR = Math.max(1, cell * (0.1 + 0.22 * depth));
        const tailLen = cell * maxTail * depth;
        const dx = Math.cos(angle);
        const dy = Math.sin(angle);

        // Draw tail dabs from far end (faint) toward head (bright) — back-to-front.
        for (let s = tailSegments; s >= 1; s--) {
          const frac = s / tailSegments;
          const tx = px - dx * tailLen * frac;
          const ty = py - dy * tailLen * frac;
          const alpha = Math.pow(fadeRate, s);
          const r = headR * (1 - 0.85 * frac);
          if (r <= 0) continue;
          ctx.fillStyle = withAlpha(color, alpha);
          ctx.beginPath();
          ctx.arc(tx, ty, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(px, py, headR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
