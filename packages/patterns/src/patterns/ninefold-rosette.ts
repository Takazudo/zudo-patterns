import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'innerRatio',
    label: 'Inner Radius',
    type: 'slider',
    min: 0.3,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.42,
    advanced: true,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales cell spacing.
  granularityParam(),
];

// scheme-mode: semantic
export const ninefoldRosette: PatternGenerator = {
  name: 'ninefold-rosette',
  displayName: 'Nine-Fold Rosette',
  description: 'The unusual nine-pointed star tiling of Maghrebi work, enneagram rosettes packed with triangular and rhombic interstitials into an odd-symmetry geometric field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const innerRatio = getParam(options, paramDefs, 'innerRatio');

    // Use a triangular lattice for the 9-fold tiling
    const cell = Math.max(8, (Math.min(width, height) * 0.26) / granularity);
    const rowH = cell * Math.sqrt(3) / 2;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / rowH) + 4;

    const outerR = cell * 0.44;
    const innerR = outerR * innerRatio;
    const points = 9;

    // Center offset
    const totalW = cols * cell;
    const totalH = rows * rowH;
    const ox = (width - totalW) / 2 + cell;
    const oy = (height - totalH) / 2 + rowH;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Triangular lattice offset
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + ox;
        const cy = row * rowH + oy;

        if (cx < -cell * 1.5 || cx > width + cell * 1.5 || cy < -cell * 1.5 || cy > height + cell * 1.5) {
          continue;
        }

        // Draw interstitial triangles
        ctx.fillStyle = fgColors[((row + col) * 3) % fgColors.length];
        const triR = cell * 0.22;
        ctx.beginPath();
        ctx.moveTo(cx, cy - triR);
        ctx.lineTo(cx + triR * Math.cos(Math.PI / 6), cy + triR * Math.sin(Math.PI / 6));
        ctx.lineTo(cx - triR * Math.cos(Math.PI / 6), cy + triR * Math.sin(Math.PI / 6));
        ctx.closePath();
        ctx.fill();

        // Draw 9-pointed star rosette
        for (let i = 0; i < points; i++) {
          const a0 = -Math.PI / 2 + (i * Math.PI * 2) / points;
          const a1 = a0 + Math.PI / points;
          const a2 = a0 + (2 * Math.PI) / points;

          ctx.fillStyle = fgColors[i % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a0) * outerR, cy + Math.sin(a0) * outerR);
          ctx.lineTo(cx + Math.cos(a1) * innerR, cy + Math.sin(a1) * innerR);
          ctx.lineTo(cx + Math.cos(a2) * outerR, cy + Math.sin(a2) * outerR);
          ctx.lineTo(cx, cy);
          ctx.closePath();
          ctx.fill();
        }

        // Outline
        ctx.beginPath();
        for (let i = 0; i < points * 2; i++) {
          const angle = -Math.PI / 2 + (i * Math.PI) / points;
          const r = i % 2 === 0 ? outerR : innerR;
          if (i === 0) ctx.moveTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
          else ctx.lineTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
        }
        ctx.closePath();
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(0.5, cell * 0.025);
        ctx.stroke();
      }
    }
  },
};
