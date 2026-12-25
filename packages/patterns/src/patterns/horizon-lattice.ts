import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity control (B-type): scales lattice line density about the canvas center.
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
  // Horizon position (fraction of height). Lattice lines converge to a VP on it.
  {
    key: 'horizon',
    label: 'Horizon',
    type: 'slider',
    min: 0.05,
    max: 0.7,
    step: 0.01,
    defaultValue: 0.3,
  },
  // Number of depth (cross) rows; far rows bunch up near the horizon.
  {
    key: 'rowCount',
    label: 'Depth Rows',
    type: 'slider',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  // Foreshorten strength for the cross-line spacing.
  {
    key: 'foreshorten',
    label: 'Foreshorten',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.1,
    defaultValue: 3,
  },
  // Base number of longitudinal lines (the ones converging to the VP).
  {
    key: 'verticals',
    label: 'Converging Lines',
    type: 'slider',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  // Line thickness in pixels at the near edge.
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.5,
    defaultValue: 1.5,
    advanced: true,
  },
];

/**
 * Horizon Lattice — a wireframe perspective grid on a ground plane with an
 * explicit horizon line. Longitudinal lines fan out from a central vanishing
 * point; cross (depth) lines bunch toward the horizon via foreshortening. The
 * combination reads as a receding TRON-style floor grid. Lines fade with
 * atmospheric depth (far = darker, near = brighter). Drawn far-to-near.
 */
// scheme-mode: semantic — bg sky + lattice line color from fg pool, depth-shaded
export const horizonLattice: PatternGenerator = {
  name: 'horizon-lattice',
  displayName: 'Horizon Lattice',
  description: 'A perspective wireframe lattice converging to a vanishing point on the horizon',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const horizonFrac = getParam(options, paramDefs, 'horizon');
    const rowCount = Math.max(2, Math.round(getParam(options, paramDefs, 'rowCount')));
    const foreshorten = getParam(options, paramDefs, 'foreshorten');
    const baseVerticals = Math.max(2, Math.round(getParam(options, paramDefs, 'verticals')));
    const lineWidthBase = getParam(options, paramDefs, 'lineWidth');

    // Granularity scales the converging-line count; the VP sits at canvas-center X
    // so density grows symmetrically about center.
    const verticals = Math.max(2, Math.round(baseVerticals * granularity));

    const horizonY = height * horizonFrac;
    const floorDepth = height - horizonY;
    const vpX = width / 2;

    // Consume rand() unconditionally — pick the lattice line color from the pool.
    const lineColor = fgColors[Math.floor(rand() * fgColors.length)];

    // Horizon line.
    ctx.strokeStyle = lighten(lineColor, 0.15);
    ctx.lineWidth = Math.max(0.5, lineWidthBase);
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    ctx.lineTo(width, horizonY);
    ctx.stroke();

    const rowY = (i: number): number => {
      const t = i / rowCount;
      return horizonY + Math.pow(t, foreshorten) * floorDepth;
    };

    // Cross (depth) lines drawn far-to-near so nearer brighter lines overlay.
    for (let row = 1; row <= rowCount; row++) {
      const y = rowY(row);
      const depth = (y - horizonY) / floorDepth; // 0 far .. 1 near
      // Row screen width converges toward the VP going back.
      const halfW = (width / 2) * (0.16 + 0.84 * depth);
      ctx.strokeStyle = lighten(darken(lineColor, 0.35), depth * 0.55);
      ctx.lineWidth = Math.max(0.5, lineWidthBase * (0.4 + 0.6 * depth));
      ctx.beginPath();
      ctx.moveTo(vpX - halfW, y);
      ctx.lineTo(vpX + halfW, y);
      ctx.stroke();
    }

    // Converging longitudinal lines: from a fanned position at the near edge to
    // the single vanishing point on the horizon.
    const nearDepth = 1;
    const nearHalfW = (width / 2) * (0.16 + 0.84 * nearDepth);
    for (let v = 0; v <= verticals; v++) {
      const u = v / verticals; // 0..1 across the plane
      const nearX = vpX + (u - 0.5) * 2 * nearHalfW;
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = Math.max(0.5, lineWidthBase);
      ctx.beginPath();
      ctx.moveTo(nearX, height);
      ctx.lineTo(vpX, horizonY);
      ctx.stroke();
    }
  },
};
