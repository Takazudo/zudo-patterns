import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity control (B-type): scales the checker cell count about the canvas center.
  // Higher = finer floor squares. Drives the per-row column subdivision.
  {
    key: 'granularity',
    label: 'Granularity',
    type: 'slider',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  // Vertical position of the vanishing point / horizon as a fraction of canvas height.
  // 0 = top edge, 1 = bottom. Floor fills from horizon down to the bottom edge.
  {
    key: 'horizon',
    label: 'Horizon',
    type: 'slider',
    min: 0.05,
    max: 0.7,
    step: 0.01,
    defaultValue: 0.32,
  },
  // Number of receding rows from horizon to foreground. Far rows compress.
  {
    key: 'rowCount',
    label: 'Depth Rows',
    type: 'slider',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  // Foreshorten strength — how aggressively row height grows toward the viewer.
  // Higher = rows near the horizon are much thinner than near rows.
  {
    key: 'foreshorten',
    label: 'Foreshorten',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.1,
    defaultValue: 3,
  },
  // Base count of checker columns across the floor at the near edge.
  {
    key: 'columns',
    label: 'Floor Columns',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
    advanced: true,
  },
];

/**
 * Vanishing Floor — a checkerboard tile floor laid on a ground plane that
 * recedes toward a single vanishing point on the horizon. Rows are
 * foreshortened (near rows tall, far rows compressed into a thin band at the
 * horizon) and columns converge toward the central vanishing point, selling a
 * one-point-perspective floor. Drawn far-to-near so near tiles overlap far ones.
 */
// scheme-mode: semantic — bg sky + two-tone checker floor from fg pool, depth-shaded
export const vanishingFloor: PatternGenerator = {
  name: 'vanishing-floor',
  displayName: 'Vanishing Floor',
  description: 'A checkerboard tile floor receding to a vanishing point on the horizon',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const horizonFrac = getParam(options, paramDefs, 'horizon');
    const rowCount = Math.max(2, Math.round(getParam(options, paramDefs, 'rowCount')));
    const foreshorten = getParam(options, paramDefs, 'foreshorten');
    const baseColumns = Math.max(2, Math.round(getParam(options, paramDefs, 'columns')));

    // Granularity folds into the column count (center-anchored: the vanishing point
    // sits at the canvas-center X, so scaling the column granularity grows the floor
    // symmetrically about center rather than out of a corner).
    const columns = Math.max(2, Math.round(baseColumns * granularity));

    const horizonY = height * horizonFrac;
    const floorDepth = height - horizonY;
    const vpX = width / 2; // vanishing point: horizontally centered

    // Pick two alternating checker colors + horizon band color from the fg pool.
    const colA = fgColors[0 % fgColors.length];
    const colB = fgColors[1 % fgColors.length];
    const bandColor = fgColors[2 % fgColors.length];

    // Consume rand() unconditionally — global checker phase flip per seed.
    const phaseFlip = rand() < 0.5 ? 0 : 1;

    // Row boundaries: param t in [0,1] from horizon(0) to near(1), warped by
    // foreshorten so near rows are tall and far rows compress toward the horizon.
    const rowY = (i: number): number => {
      const t = i / rowCount;
      const warped = Math.pow(t, foreshorten);
      return horizonY + warped * floorDepth;
    };

    // Thin horizon band to anchor the floor against the sky.
    ctx.fillStyle = darken(bandColor, 0.3);
    ctx.fillRect(0, Math.max(0, horizonY - 2), width, 4);

    // Draw far-to-near (back-to-front): row 0 is the far band, rowCount-1 the near.
    for (let row = 0; row < rowCount; row++) {
      const yTop = rowY(row);
      const yBot = rowY(row + 1);
      if (yBot <= yTop) continue;

      // Perspective converges screen columns toward vpX as depth recedes.
      // Near (yBot at bottom) spans full width; far rows pinch toward the VP.
      const convergeTop = (yTop - horizonY) / floorDepth; // 0 at horizon, 1 near
      const convergeBot = (yBot - horizonY) / floorDepth;

      // Depth shade: far rows darker (atmospheric), near rows lighter.
      const depthLight = (row / rowCount) * 0.22;

      for (let col = 0; col < columns; col++) {
        // Column edges in [0,1] mapped through the VP convergence.
        const u0 = col / columns;
        const u1 = (col + 1) / columns;

        const xTL = vpX + (u0 - 0.5) * width * convergeTop;
        const xTR = vpX + (u1 - 0.5) * width * convergeTop;
        const xBL = vpX + (u0 - 0.5) * width * convergeBot;
        const xBR = vpX + (u1 - 0.5) * width * convergeBot;

        const checker = (row + col + phaseFlip) % 2;
        const base = checker === 0 ? colA : colB;
        ctx.fillStyle = lighten(base, depthLight);

        ctx.beginPath();
        ctx.moveTo(xTL, yTop);
        ctx.lineTo(xTR, yTop);
        ctx.lineTo(xBR, yBot);
        ctx.lineTo(xBL, yBot);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
