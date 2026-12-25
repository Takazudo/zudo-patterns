import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'curveCount',
    label: 'Curve Count',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Spline Mesh Weave — Two families of smooth spline curves crossing into an airy
 * woven mesh, the strands gently bowing as they pass over and under at every intersection.
 */
// scheme-mode: minimal-2
export const splineWeave: PatternGenerator = {
  name: 'spline-weave',
  displayName: 'Spline Mesh Weave',
  description: 'Two families of smooth spline curves crossing into an airy woven mesh, the strands gently bowing as they pass over and under at every intersection.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const curveCount = Math.round(getParam(options, paramDefs, 'curveCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const lineColor = fgColors[0];
    const bgColor = fgColors[fgColors.length > 1 ? 1 : 0];

    // Spacing between curves (scaled by granularity)
    const spacingH = (height / (curveCount + 1)) / granularity;
    const spacingV = (width / (curveCount + 1)) / granularity;

    const lineWidth = Math.max(1, Math.min(width, height) * 0.015);
    const gap = lineWidth * 1.5; // gap at crossings for over/under effect

    // Sample points for each horizontal spline
    type SplinePts = { x: number; y: number }[];

    function buildHSpline(yBase: number): SplinePts {
      const pts: SplinePts = [];
      const n = 5;
      for (let i = 0; i <= n; i++) {
        pts.push({
          x: (i / n) * width,
          y: yBase + (rand() - 0.5) * spacingH * 0.6,
        });
      }
      return pts;
    }

    function buildVSpline(xBase: number): SplinePts {
      const pts: SplinePts = [];
      const n = 5;
      for (let i = 0; i <= n; i++) {
        pts.push({
          x: xBase + (rand() - 0.5) * spacingV * 0.6,
          y: (i / n) * height,
        });
      }
      return pts;
    }

    function evalCatmullRom(pts: SplinePts, t: number): { x: number; y: number } {
      const n = pts.length - 1;
      const seg = Math.min(Math.floor(t * n), n - 1);
      const lt = t * n - seg;
      const p0 = pts[Math.max(0, seg - 1)];
      const p1 = pts[seg];
      const p2 = pts[Math.min(n, seg + 1)];
      const p3 = pts[Math.min(n, seg + 2)];
      const x =
        0.5 *
        ((2 * p1.x) +
          (-p0.x + p2.x) * lt +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * lt * lt +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * lt * lt * lt);
      const y =
        0.5 *
        ((2 * p1.y) +
          (-p0.y + p2.y) * lt +
          (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * lt * lt +
          (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * lt * lt * lt);
      return { x, y };
    }

    // Build all splines (ensure minimum count for small canvases)
    const actualHCount = Math.max(2, Math.floor(height / spacingH));
    const actualVCount = Math.max(2, Math.floor(width / spacingV));

    const { ox } = centeredGridOrigin(width, height, spacingV);
    const { oy } = centeredGridOrigin(width, height, spacingH);

    const hSplines: SplinePts[] = [];
    for (let i = 0; i < actualHCount; i++) {
      hSplines.push(buildHSpline((i + 0.5) * spacingH + oy));
    }

    const vSplines: SplinePts[] = [];
    for (let i = 0; i < actualVCount; i++) {
      vSplines.push(buildVSpline((i + 0.5) * spacingV + ox));
    }

    const steps = Math.max(40, Math.round(Math.max(width, height) / 4));

    // Draw horizontal splines (under at odd intersections)
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let hi = 0; hi < hSplines.length; hi++) {
      const pts = hSplines[hi];
      ctx.strokeStyle = lineColor;

      // Full pass first, then mask out crossings
      ctx.beginPath();
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const { x, y } = evalCatmullRom(pts, t);
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    // Draw vertical splines (over at odd intersections, creating weave)
    for (let vi = 0; vi < vSplines.length; vi++) {
      const pts = vSplines[vi];
      ctx.strokeStyle = lineColor;

      // Sample the vertical spline in segments, skipping "under" crossings
      let drawing = false;
      ctx.beginPath();
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const { x, y } = evalCatmullRom(pts, t);

        // Determine if near a horizontal spline crossing
        let nearCrossing = false;
        for (let hi = 0; hi < hSplines.length; hi++) {
          // Check if we're at a crossing with this horizontal spline
          const hPts = hSplines[hi];
          // Find y of h-spline at this x approximately
          const xFrac = Math.max(0, Math.min(1, x / width));
          const hPos = evalCatmullRom(hPts, xFrac);
          const dy = Math.abs(y - hPos.y);
          if (dy < gap * 2 && (vi + hi) % 2 === 0) {
            nearCrossing = true;
            break;
          }
        }

        if (nearCrossing) {
          if (drawing) {
            ctx.stroke();
            ctx.beginPath();
            drawing = false;
          }
        } else {
          if (!drawing) {
            ctx.moveTo(x, y);
            drawing = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
      }
      if (drawing) ctx.stroke();
    }
  },
};
