import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity control (B-type): scales motifs-per-row about the canvas center.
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
  // Horizon position (fraction of height); rows recede up toward it.
  {
    key: 'horizon',
    label: 'Horizon',
    type: 'slider',
    min: 0.05,
    max: 0.7,
    step: 0.01,
    defaultValue: 0.24,
  },
  // Number of motif rows from horizon to foreground.
  {
    key: 'rowCount',
    label: 'Depth Rows',
    type: 'slider',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  // Base motifs across the near row (far rows hold the same count but shrunk).
  {
    key: 'motifsPerRow',
    label: 'Motifs Per Row',
    type: 'slider',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  // Motif shape: 0 = circle, 1 = square, 2 = diamond.
  {
    key: 'shape',
    label: 'Motif Shape',
    type: 'select',
    options: [
      { value: 0, label: 'Circle' },
      { value: 1, label: 'Square' },
      { value: 2, label: 'Diamond' },
    ],
    defaultValue: 0,
    advanced: true,
  },
  // Foreshorten strength on the row spacing (depth ∝ 1/row falloff sharpness).
  {
    key: 'foreshorten',
    label: 'Foreshorten',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.1,
    defaultValue: 2.8,
  },
];

/**
 * Depth Rows — rows of identical motifs scaled by depth, size proportional to
 * 1/row. The near row holds large motifs; each row "back" toward the horizon
 * holds smaller, more densely-packed motifs (classic 1/depth foreshortening),
 * so the motif field reads as a flat ground plane receding to a horizon. Each
 * row is also depth-shaded (far darker). Drawn far-to-near.
 */
// scheme-mode: semantic — bg sky + per-motif fg colors, depth-shaded by row
export const depthRows: PatternGenerator = {
  name: 'depth-rows',
  displayName: 'Depth Rows',
  description: 'Rows of motifs scaled by depth — size proportional to 1/row, receding to the horizon',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const horizonFrac = getParam(options, paramDefs, 'horizon');
    const rowCount = Math.max(2, Math.round(getParam(options, paramDefs, 'rowCount')));
    const baseMotifs = Math.max(2, Math.round(getParam(options, paramDefs, 'motifsPerRow')));
    const shape = Math.round(getParam(options, paramDefs, 'shape'));
    const foreshorten = getParam(options, paramDefs, 'foreshorten');

    // Granularity scales the motifs-per-row; field is centered on canvas mid-X so
    // it grows symmetrically about center.
    const motifsPerRow = Math.max(2, Math.round(baseMotifs * granularity));

    const horizonY = height * horizonFrac;
    const floorDepth = height - horizonY;
    const centerX = width / 2;

    // depthFactor(row): row 1 is far (near horizon, small), rowCount is near (big).
    // Size ∝ 1/(rowCount - row + 1) gives the 1/row depth falloff.
    const rowY = (i: number): number => {
      const t = i / rowCount;
      return horizonY + Math.pow(t, foreshorten) * floorDepth;
    };

    // Horizon band.
    ctx.fillStyle = darken(fgColors[0 % fgColors.length], 0.4);
    ctx.fillRect(0, Math.max(0, horizonY - 1), width, 2);

    // Pre-roll per-motif colors (deterministic, row-major) — unconditional rand().
    const motifColor: string[][] = [];
    for (let row = 0; row < rowCount; row++) {
      const r: string[] = [];
      for (let col = 0; col < motifsPerRow; col++) {
        r.push(fgColors[Math.floor(rand() * fgColors.length)]);
      }
      motifColor.push(r);
    }

    const drawMotif = (cx: number, cy: number, rad: number, color: string): void => {
      ctx.fillStyle = color;
      if (shape === 1) {
        ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
      } else if (shape === 2) {
        ctx.beginPath();
        ctx.moveTo(cx, cy - rad);
        ctx.lineTo(cx + rad, cy);
        ctx.lineTo(cx, cy + rad);
        ctx.lineTo(cx - rad, cy);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    // Draw far-to-near (row 0 = farthest, smallest).
    for (let row = 0; row < rowCount; row++) {
      const yCenter = (rowY(row) + rowY(row + 1)) / 2;
      const rowH = rowY(row + 1) - rowY(row);
      if (rowH <= 0) continue;

      const depth = (yCenter - horizonY) / floorDepth; // 0 far .. 1 near

      // Row screen width converges toward the horizon.
      const rowWidth = width * (0.2 + 0.8 * depth);
      const left = centerX - rowWidth / 2;
      const slot = rowWidth / motifsPerRow;

      // Motif radius ∝ depth (≈ 1/row): far rows tiny, near rows large, capped
      // to the row slot/height so motifs don't overrun their row.
      const rad = Math.min(slot, rowH) * 0.42;
      const depthLight = depth * 0.25;

      for (let col = 0; col < motifsPerRow; col++) {
        const cx = left + (col + 0.5) * slot;
        drawMotif(cx, yCenter, Math.max(0.5, rad), lighten(motifColor[row][col], depthLight));
      }
    }
  },
};
