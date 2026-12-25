import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // Pattern Granularity Refactor (pgen#2095): A-type — relabelled existing backing slider.
    // Spec paramKey was listed as 'cellSize' but the actual slider is 'gridDivisions';
    // cellSize = canvas / gridDivisions / zoom, and zoom was the granularity multiplier.
    // Zoom is now folded in at rest (zoom=1 identity — drop '/ zoom' from cellSize).
    key: 'gridDivisions',
    label: 'Grid Divisions (Granularity)',
    type: 'slider',
    min: 5,
    max: 30,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'strandWidth',
    label: 'Strand Width',
    type: 'slider',
    min: 0.1,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.15,
  },
  {
    key: 'gapSize',
    label: 'Gap Size',
    type: 'slider',
    min: 2,
    max: 15,
    step: 1,
    defaultValue: 4,
  },
  {
    // rng-choice: number of distinct knot colors (2 or 3).
    // Was: 2 + floor(rand()*2) → 2 or 3.
    key: 'knotColorCount',
    label: 'Knot Colors',
    type: 'select',
    options: [
      { value: 2, label: '2' },
      { value: 3, label: '3' },
    ],
    defaultValue: 2,
    advanced: true,
  },
  {
    // Bezier curviness factor: controls the control-point offset as a multiple of halfCell.
    // hardcoded-const: was 0.5/0.3 (for cx1/cx2) and 1.5 (cx2 y-component); this param
    // scales the overall curve bend. default 1.0 = original look.
    key: 'curviness',
    label: 'Curviness',
    type: 'slider',
    min: 0.1,
    max: 2.0,
    step: 0.1,
    defaultValue: 1.0,
    advanced: true,
  },
  {
    // Intersection decoration dot size as fraction of strandWidth.
    // hardcoded-const: was strandWidth * 0.4 at alpha 0.3.
    key: 'dotSizeFactor',
    label: 'Dot Size',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
    advanced: true,
  },
];

/**
 * Celtic Knot pattern — interlacing knotwork using a grid-based approach.
 * At each grid intersection, crossing patterns (over/under) are chosen.
 * Smooth curves connect grid edges with proper over-under rendering.
 */
// scheme-mode: semantic — bg + woven knot strands from fg pool
export const celticKnot: PatternGenerator = {
  name: 'celtic-knot',
  displayName: 'Celtic Knot',
  description: 'Interlacing knotwork with over-under crossings on a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Grid parameters
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const cellSize = Math.max(width, height) / gridDivisions;
    const halfCell = cellSize / 2;
    const strandWidthFactor = getParam(options, paramDefs, 'strandWidth');
    const strandWidth = cellSize * strandWidthFactor;
    const gapSize = getParam(options, paramDefs, 'gapSize');
    const gapWidth = strandWidth + gapSize; // gap for under-crossings

    const curviness = getParam(options, paramDefs, 'curviness');
    const dotSizeFactor = getParam(options, paramDefs, 'dotSizeFactor');

    // Pick 2-3 knot colors — knotColorCount is a seed-randomized select param.
    const shuffled = shuffleArray(fgColors, rand);
    const knotColorCount = Math.max(2, Math.round(getParam(options, paramDefs, 'knotColorCount')));
    const knotColors = shuffled.slice(0, knotColorCount);

    const cols = Math.ceil(width / cellSize) + 2;
    const rows = Math.ceil(height / cellSize) + 2;

    // Center the grid origin so granularity scales about the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    // Generate crossing grid: true = horizontal over, false = vertical over
    const crossings: boolean[][] = [];
    for (let row = 0; row <= rows; row++) {
      crossings[row] = [];
      for (let col = 0; col <= cols; col++) {
        crossings[row][col] = rand() > 0.5;
      }
    }

    // Collect all curve segments with their crossing info
    interface CurveSegment {
      type: 'h' | 'v'; // horizontal or vertical dominant
      x1: number;
      y1: number;
      cx1: number;
      cy1: number;
      cx2: number;
      cy2: number;
      x2: number;
      y2: number;
      color: string;
      isOver: boolean;
    }
    const segments: CurveSegment[] = [];

    for (let row = -1; row <= rows; row++) {
      for (let col = -1; col <= cols; col++) {
        const x = col * cellSize + ox;
        const y = row * cellSize + oy;
        const cx = x + halfCell;
        const cy = y + halfCell;

        const safeRow = wrapIndex(row, rows);
        const safeCol = wrapIndex(col, cols);
        const isHOver = crossings[safeRow]?.[safeCol] ?? true;

        const colorIdx = (Math.abs(row) + Math.abs(col)) % knotColors.length;
        const color = knotColors[colorIdx];

        // Horizontal curve through this cell
        segments.push({
          type: 'h',
          x1: x, y1: cy,
          cx1: x + halfCell * 0.5, cy1: cy - halfCell * 0.3 * curviness,
          cx2: x + halfCell * 1.5, cy2: cy + halfCell * 0.3 * curviness,
          x2: x + cellSize, y2: cy,
          color,
          isOver: isHOver,
        });

        // Vertical curve through this cell
        const colorIdx2 = (Math.abs(row) + Math.abs(col) + 1) % knotColors.length;
        segments.push({
          type: 'v',
          x1: cx, y1: y,
          cx1: cx - halfCell * 0.3 * curviness, cy1: y + halfCell * 0.5,
          cx2: cx + halfCell * 0.3 * curviness, cy2: y + halfCell * 1.5,
          x2: cx, y2: y + cellSize,
          color: knotColors[colorIdx2],
          isOver: !isHOver,
        });
      }
    }

    // Draw under strands first, then over strands
    const underStrands = segments.filter((s) => !s.isOver);
    const overStrands = segments.filter((s) => s.isOver);

    function drawStrand(s: CurveSegment, isGap: boolean): void {
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.bezierCurveTo(s.cx1, s.cy1, s.cx2, s.cy2, s.x2, s.y2);
      if (isGap) {
        ctx.strokeStyle = bg;
        ctx.lineWidth = gapWidth;
      } else {
        ctx.strokeStyle = s.color;
        ctx.lineWidth = strandWidth;
      }
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    function drawStrandHighlight(s: CurveSegment): void {
      // Dark border (drawn first, thicker, underneath)
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.bezierCurveTo(s.cx1, s.cy1, s.cx2, s.cy2, s.x2, s.y2);
      ctx.strokeStyle = withAlpha(darken(s.color, 0.5), 0.2);
      ctx.lineWidth = strandWidth + 2;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Edge highlight (drawn second, thinner, on top)
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.bezierCurveTo(s.cx1, s.cy1, s.cx2, s.cy2, s.x2, s.y2);
      ctx.strokeStyle = withAlpha(lighten(s.color, 0.4), 0.3);
      ctx.lineWidth = strandWidth * 0.3;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // Under strands: draw border, then strand
    for (const s of underStrands) {
      drawStrandHighlight(s);
      drawStrand(s, false);
    }

    // Over strands: draw gap (bg) over the under strands, then the strand itself
    for (const s of overStrands) {
      drawStrand(s, true); // gap
      drawStrandHighlight(s);
      drawStrand(s, false); // colored strand
    }

    // Add small knot circles at intersections for decoration
    for (let row = 0; row <= rows; row++) {
      for (let col = 0; col <= cols; col++) {
        const x = col * cellSize + ox;
        const y = row * cellSize + oy;
        const colorIdx = (row + col) % knotColors.length;
        if (dotSizeFactor > 0) {
          ctx.fillStyle = withAlpha(knotColors[colorIdx], 0.3);
          ctx.beginPath();
          ctx.arc(x, y, strandWidth * dotSizeFactor, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
