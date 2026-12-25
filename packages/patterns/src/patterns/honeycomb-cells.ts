import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Pattern Granularity Refactor (pgen#2113, A): this backing slider IS the granularity
  // control (relabelled). It stays seed-randomized — no granularity flag. The former
  // `(cellSize / 2) / zoom` now reads `cellSize / 2` directly.
  { key: 'cellSize', label: 'Cell Size (Granularity)', type: 'slider', min: 14, max: 70, step: 1, defaultValue: 32 },
  { key: 'inset', label: 'Wall Thickness', type: 'slider', min: 0.05, max: 0.35, step: 0.01, defaultValue: 0.16 },
  { key: 'depth', label: 'Bevel Depth', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  // Wall color darkness as darken(fgColors[0], wallDarkness). Default 0.6 = hardcoded.
  // seedRandomize:false — PRNG-neutral.
  { key: 'wallDarkness', label: 'Wall Darkness', type: 'slider', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
  // Well floor darkness as darken(tint, floorDarkness). Default 0.55 = hardcoded.
  { key: 'floorDarkness', label: 'Floor Darkness', type: 'slider', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55, advanced: true },
  // Rim stroke width as fraction of inner radius. Default 0.12 = hardcoded value.
  { key: 'rimWidth', label: 'Rim Width', type: 'slider', min: 0, max: 0.3, step: 0.01, defaultValue: 0.12, advanced: true },
];

function hexPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    // Pointy-top hexagon.
    const a = (Math.PI / 3) * i - Math.PI / 2;
    const x = cx + Math.cos(a) * radius;
    const y = cy + Math.sin(a) * radius;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/**
 * Honeycomb Cells — hexagonal grid where each cell is an inset inner hex with a
 * radial-gradient bevel, producing volumetric 3D wells. Distinct from the flat
 * kikko tessellation by virtue of the per-cell shaded depth.
 */
// scheme-mode: semantic — wax walls from fg pool; cell wells beveled via lighten/darken
export const honeycombCells: PatternGenerator = {
  name: 'honeycomb-cells',
  displayName: 'Honeycomb Cells',
  description: 'A honeycomb of hexagonal cells, each beveled and shaded into a deep three-dimensional well like real wax comb',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const inset = getParam(options, paramDefs, 'inset');
    const depth = getParam(options, paramDefs, 'depth');
    const wallDarkness = getParam(options, paramDefs, 'wallDarkness');
    const floorDarkness = getParam(options, paramDefs, 'floorDarkness');
    const rimWidth = getParam(options, paramDefs, 'rimWidth');

    const radius = Math.max(6, cellSize / 2);
    const hexH = radius * 2; // pointy-top height
    const hexW = Math.sqrt(3) * radius;
    const rowStep = hexH * 0.75;
    const colStep = hexW;

    const wallColor = darken(fgColors[0], wallDarkness);
    ctx.fillStyle = wallColor;
    ctx.fillRect(0, 0, width, height);

    const innerRadius = radius * (1 - inset);

    // Anchor the hex lattice about the canvas CENTER — see pattern-spec §"Granularity
    // Root Point". X-pitch (colStep) ≠ Y-pitch (rowStep), so centeredGridOrigin is called
    // per-axis. The per-row half-cell offset is preserved (added on top of the centered
    // origin, never doubled). At granularity=1 the offsets vanish (identity-at-1).
    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    const rows = Math.ceil(height / rowStep) + 2;
    const cols = Math.ceil(width / colStep) + 2;

    for (let row = -1; row < rows; row++) {
      const offsetX = row % 2 === 0 ? 0 : hexW / 2;
      for (let col = -1; col < cols; col++) {
        const cx = col * colStep + offsetX + ox;
        const cy = row * rowStep + oy;

        // Per-cell wax tint pulled from fg pool for subtle variation.
        const tint = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
        const floor = darken(tint, floorDarkness);
        const rim = lighten(tint, 0.35 * depth);

        // Radial gradient: bright rim → dark floor center = concave well.
        const grad = ctx.createRadialGradient(
          cx - innerRadius * 0.3,
          cy - innerRadius * 0.3,
          innerRadius * 0.1,
          cx,
          cy,
          innerRadius,
        );
        grad.addColorStop(0, rim);
        grad.addColorStop(0.65, tint);
        grad.addColorStop(1, floor);

        hexPath(ctx, cx, cy, innerRadius);
        ctx.fillStyle = grad;
        ctx.fill();

        // Highlight arc on the top-left rim and shadow on bottom-right for 3D pop.
        ctx.lineWidth = Math.max(0.5, innerRadius * rimWidth);
        ctx.strokeStyle = lighten(tint, 0.5 * depth);
        hexPath(ctx, cx, cy, innerRadius * 0.96);
        ctx.save();
        ctx.clip();
        ctx.beginPath();
        ctx.arc(cx, cy, innerRadius, Math.PI * 1.0, Math.PI * 1.6);
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = darken(bg, 0.5);
        hexPath(ctx, cx, cy, innerRadius * 0.96);
        ctx.save();
        ctx.clip();
        ctx.beginPath();
        ctx.arc(cx, cy, innerRadius, Math.PI * 0.0, Math.PI * 0.6);
        ctx.stroke();
        ctx.restore();
      }
    }
  },
};
