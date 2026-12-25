import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 16,
    max: 80,
    step: 1,
    defaultValue: 40,
  },
  {
    key: 'openness',
    label: 'Eye Openness',
    type: 'slider',
    min: 0.2,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    key: 'pupilRatio',
    label: 'Pupil Size',
    type: 'slider',
    min: 0.05,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.16,
  },
  granularityParam(),
];

/**
 * Eye Grid — a grid of eye / almond shapes, each formed by two opposing
 * arcs meeting at sharp corners, with a small filled pupil dot at the
 * center of every eye.
 */
// scheme-mode: semantic
export const eyeGrid: PatternGenerator = {
  name: 'eye-grid',
  displayName: 'Eye Grid',
  description: 'Rows of almond-shaped eyes, each pinched to sharp points at both ends with a small round pupil staring from the middle',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const openness = getParam(options, paramDefs, 'openness');
    const pupilRatio = getParam(options, paramDefs, 'pupilRatio');
    const cell = baseCell / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Half-width of the almond and the vertical offset of each arc's center.
    const halfW = cell * 0.42;
    // Larger openness => arcs bulge more => taller eye.
    const arcOffset = halfW * (1.4 - openness);
    const arcRadius = Math.sqrt(halfW * halfW + arcOffset * arcOffset);
    const sweep = Math.atan2(halfW, arcOffset);
    const pupilRadius = Math.max(0.5, cell * pupilRatio);
    const lineWidth = Math.max(1, cell * 0.05);

    // Center the eye lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Per-eye color offset, consumed unconditionally for PRNG stability.
        const offset = Math.floor(rand() * fgColors.length);
        const outlineColor = fgColors[offset % fgColors.length];
        const pupilColor = fgColors[(offset + 1) % fgColors.length];

        // Almond outline: top arc (center below) + bottom arc (center above),
        // meeting at the left/right corners (cx ± halfW, cy).
        ctx.strokeStyle = outlineColor;
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        // Top arc: center at (cx, cy + arcOffset), bulging upward.
        ctx.arc(cx, cy + arcOffset, arcRadius, -Math.PI / 2 - sweep, -Math.PI / 2 + sweep);
        // Bottom arc: center at (cx, cy - arcOffset), bulging downward.
        ctx.arc(cx, cy - arcOffset, arcRadius, Math.PI / 2 - sweep, Math.PI / 2 + sweep);
        ctx.closePath();
        ctx.stroke();

        // Pupil dot.
        ctx.fillStyle = pupilColor;
        ctx.beginPath();
        ctx.arc(cx, cy, pupilRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
