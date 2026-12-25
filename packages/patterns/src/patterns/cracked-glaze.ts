import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Crackle Scale',
    type: 'slider',
    min: 16,
    max: 70,
    step: 1,
    defaultValue: 34,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales craquelure cell size.
  granularityParam(),
  {
    key: 'crackWidth',
    label: 'Crack Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  {
    key: 'jitter',
    label: 'Cell Jitter',
    type: 'slider',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
    advanced: true,
  },
];

/**
 * Cracked Glaze — a craquelure crackle-glaze network: irregular quadrilateral
 * cells built from a jittered grid, each filled with a glaze tone and separated
 * by fine dark crack lines, evoking the fractured glaze of aged ceramic.
 */
// scheme-mode: semantic — cracks from darkened bg, glaze cells from fg pool
export const crackedGlaze: PatternGenerator = {
  name: 'cracked-glaze',
  displayName: 'Cracked Glaze',
  description: 'The fine web of hairline cracks that spreads across old glazed pottery, breaking the surface into a network of small irregular tiles — aged-ceramic craquelure',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const crackWidth = getParam(options, paramDefs, 'crackWidth');
    const jitter = getParam(options, paramDefs, 'jitter');

    const cell = cellSize * granularity;
    const crackColor = darken(bg, 0.6);
    ctx.fillStyle = crackColor;
    ctx.fillRect(0, 0, width, height);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const jit = cell * jitter;

    // Build a jittered point lattice centered so granularity scales from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const pts: { x: number; y: number }[][] = [];
    for (let row = -2; row <= rows + 2; row++) {
      const ri = row + 2;
      pts[ri] = [];
      for (let col = -2; col <= cols + 2; col++) {
        const ci = col + 2;
        pts[ri][ci] = {
          x: col * cell + (rand() - 0.5) * jit + ox,
          y: row * cell + (rand() - 0.5) * jit + oy,
        };
      }
    }

    for (let row = -2; row < rows + 2; row++) {
      const ri = row + 2;
      for (let col = -2; col < cols + 2; col++) {
        const ci = col + 2;
        const tl = pts[ri][ci];
        const tr = pts[ri][ci + 1];
        const br = pts[ri + 1][ci + 1];
        const bl = pts[ri + 1][ci];

        // Per-cell draws (unconditional for PRNG stability)
        const colorIdx = Math.floor(rand() * fgColors.length);
        const shade = (rand() - 0.5) * 0.18;

        if (!tl || !tr || !br || !bl) continue;
        const cx = (tl.x + tr.x + br.x + bl.x) / 4;
        const cy = (tl.y + tr.y + br.y + bl.y) / 4;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const base = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        const glaze = shade >= 0 ? lighten(base, shade) : darken(base, -shade);

        // Inset slightly so the crackColor shows through as cracks.
        const insetF = crackWidth / cell;
        const inset = (p: { x: number; y: number }) => ({
          x: p.x + (cx - p.x) * insetF,
          y: p.y + (cy - p.y) * insetF,
        });
        const a = inset(tl);
        const b = inset(tr);
        const c = inset(br);
        const d = inset(bl);

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineTo(c.x, c.y);
        ctx.lineTo(d.x, d.y);
        ctx.closePath();
        ctx.fillStyle = glaze;
        ctx.fill();

        // Glaze sheen
        const grad = ctx.createLinearGradient(cx, a.y, cx, c.y);
        grad.addColorStop(0, withAlpha(lighten(glaze, 0.4), 0.2));
        grad.addColorStop(1, withAlpha(darken(glaze, 0.4), 0.12));
        ctx.fillStyle = grad;
        ctx.fill();
      }
    }
  },
};
