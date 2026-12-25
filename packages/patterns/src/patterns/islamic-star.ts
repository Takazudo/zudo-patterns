import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'starPoints',
    label: 'Star Points',
    type: 'select',
    options: [
      { value: 6, label: '6-pointed' },
      { value: 8, label: '8-pointed' },
      { value: 12, label: '12-pointed' },
    ],
    defaultValue: 8,
  },
  {
    key: 'gridDivisions',
    // Pattern Granularity Refactor (pgen#2101 A-type): backing slider relabelled as the
    // granularity control. Spec table says paramKey="size" but the real key is
    // "gridDivisions" — flagged to pgen#2117. No granularity:true flag (stays seed-randomized).
    label: 'Grid Divisions (Granularity)',
    type: 'slider',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'strandWidth',
    label: 'Strand Width',
    type: 'slider',
    min: 0.1,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    // Number of strand colors (originally 2 + floor(rand()*2) = 2..3).
    // Exposed as a select so user can fix it; seedRandomize:true preserves
    // the per-seed draw to keep PRNG stream stable.
    key: 'strandColorCount',
    label: 'Strand Color Count',
    type: 'select',
    options: [
      { value: 2, label: '2 colors' },
      { value: 3, label: '3 colors' },
    ],
    defaultValue: 2,
    advanced: true,
  },
  {
    // Star radius as a fraction of cell size. Hardcoded at 0.42 (islamic-star.ts:77).
    key: 'starRadiusRatio',
    label: 'Star Radius',
    type: 'slider',
    min: 0.2,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.42,
    advanced: true,
  },
  {
    // Background rosette outline opacity. Hardcoded at 0.1 (islamic-star.ts:88).
    key: 'rosetteAlpha',
    label: 'Rosette Outline Opacity',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.1,
    advanced: true,
  },
  {
    // Center dot radius as a fraction of star radius. Hardcoded at 0.08 (islamic-star.ts:192).
    key: 'dotRadiusRatio',
    label: 'Center Dot Size',
    type: 'slider',
    min: 0,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.08,
    advanced: true,
  },
];

/**
 * Islamic Star pattern — geometric star patterns with interlacing strands.
 * Creates a grid and constructs 6, 8, or 12-pointed stars by connecting
 * points at regular intervals around polygon centers with over-under crossings.
 */
// scheme-mode: semantic — bg + star tile colors from fg pool
export const islamicStar: PatternGenerator = {
  name: 'islamic-star',
  displayName: 'Islamic Star',
  description: 'Geometric star pattern with interlacing strands and over-under crossings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Choose star type: 6, 8, or 12 points
    const points = getParam(options, paramDefs, 'starPoints');

    // Pick strand colors: count is seed-randomized (2..3), user can override.
    const shuffled = shuffleArray(fgColors, rand);
    const strandColorCount = Math.round(getParam(options, paramDefs, 'strandColorCount'));
    // Consume the original rand() draw (2 + floor(rand()*2) logic) — now replaced
    // by the seed-randomized select above which issues its own draw; no extra draw needed.
    const strandColors = shuffled.slice(0, strandColorCount);

    // Grid sizing — gridDivisions is the granularity control (pgen#2101).
    // Formerly: cellSize = max(w,h)/gridDivisions/zoom. Zoom dropped: at zoom=1
    // this is byte-identical. The backing slider was relabelled "Grid Divisions
    // (Granularity)" (see paramDefs above).
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const cellSize = Math.max(width, height) / gridDivisions;
    const starRadiusRatio = getParam(options, paramDefs, 'starRadiusRatio');
    const radius = cellSize * starRadiusRatio;
    const strandWidthFactor = getParam(options, paramDefs, 'strandWidth');
    const strandWidth = radius * strandWidthFactor;
    const rosetteAlpha = getParam(options, paramDefs, 'rosetteAlpha');
    const dotRadiusRatio = getParam(options, paramDefs, 'dotRadiusRatio');

    // Calculate grid extent
    const cols = Math.ceil(width / cellSize) + 2;
    const rows = Math.ceil(height / cellSize) + 2;
    const offsetX = (width - cols * cellSize) / 2;
    const offsetY = (height - rows * cellSize) / 2;

    // Draw decorative background rosette outlines
    ctx.strokeStyle = withAlpha(fgColors[fgColors.length - 1], rosetteAlpha);
    ctx.lineWidth = 1;
    for (let row = -1; row <= rows; row++) {
      for (let col = -1; col <= cols; col++) {
        const cx = offsetX + col * cellSize + cellSize / 2;
        const cy = offsetY + row * cellSize + cellSize / 2;
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.95, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Strand data: collect all strands with crossing info
    interface Strand {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      order: number;
    }
    const strands: Strand[] = [];

    for (let row = -1; row <= rows; row++) {
      for (let col = -1; col <= cols; col++) {
        const cx = offsetX + col * cellSize + cellSize / 2;
        const cy = offsetY + row * cellSize + cellSize / 2;

        // Generate star points
        const starPoints: { x: number; y: number }[] = [];
        for (let i = 0; i < points; i++) {
          const angle = (Math.PI * 2 * i) / points - Math.PI / 2;
          starPoints.push({
            x: cx + Math.cos(angle) * radius,
            y: cy + Math.sin(angle) * radius,
          });
        }

        // Connect points by skipping — the skip determines the star shape
        const skip = points === 6 ? 2 : points === 8 ? 3 : 5;
        for (let i = 0; i < points; i++) {
          const from = starPoints[i];
          const to = starPoints[(i + skip) % points];
          const colorIdx = i % strandColors.length;
          strands.push({
            x1: from.x,
            y1: from.y,
            x2: to.x,
            y2: to.y,
            color: strandColors[colorIdx],
            order: i % 2, // alternating over/under
          });
        }
      }
    }

    // Sort by order so "under" strands draw first
    strands.sort((a, b) => a.order - b.order);

    const underStrands = strands.filter((s) => s.order === 0);
    const overStrands = strands.filter((s) => s.order === 1);

    function drawStrand(strand: Strand): void {
      ctx.strokeStyle = strand.color;
      ctx.lineWidth = strandWidth;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(strand.x1, strand.y1);
      ctx.lineTo(strand.x2, strand.y2);
      ctx.stroke();

      // Edge highlight
      ctx.strokeStyle = withAlpha(lighten(strand.color, 0.3), 0.4);
      ctx.lineWidth = strandWidth * 0.3;
      ctx.beginPath();
      ctx.moveTo(strand.x1, strand.y1);
      ctx.lineTo(strand.x2, strand.y2);
      ctx.stroke();
    }

    // Draw under strands first (no gap needed)
    for (const strand of underStrands) {
      drawStrand(strand);
    }

    // Draw over strands: cut a bg-colored gap through under strands, then draw on top
    for (const strand of overStrands) {
      ctx.strokeStyle = bg;
      ctx.lineWidth = strandWidth + 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(strand.x1, strand.y1);
      ctx.lineTo(strand.x2, strand.y2);
      ctx.stroke();

      drawStrand(strand);
    }

    // Draw small decorative circles at star centers
    for (let row = -1; row <= rows; row++) {
      for (let col = -1; col <= cols; col++) {
        const cx = offsetX + col * cellSize + cellSize / 2;
        const cy = offsetY + row * cellSize + cellSize / 2;

        ctx.fillStyle = withAlpha(strandColors[0], 0.6);
        ctx.beginPath();
        ctx.arc(cx, cy, radius * dotRadiusRatio, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
