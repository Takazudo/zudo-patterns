import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 8, max: 40, step: 1, defaultValue: 20 },
  // wellStrength: how strongly the grid is pulled inward toward the center.
  // Fraction of the well radius (the inverse of a lens bulge — a pinch/dimple).
  { type: 'slider', key: 'wellStrength', label: 'Well Strength', min: 0, max: 0.9, step: 0.05, defaultValue: 0.5 },
  // wellRadius: radius of the gravity well as a fraction of half the diagonal.
  { type: 'slider', key: 'wellRadius', label: 'Well Radius', min: 0.4, max: 1.5, step: 0.05, defaultValue: 1.0 },
  // dotSize: base dot radius as a fraction of the cell.
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.1, max: 0.6, step: 0.02, defaultValue: 0.32 },
];

/**
 * Gravity Dimple — a regular dot grid dimpled INWARD, as if a heavy mass at the
 * center has pinched the sheet into a funnel. Dots near the center are sucked
 * toward the well and shrink (sinking away from the viewer); dots near the rim
 * stay flat. The inward displacement gradient is the concave depth cue — the
 * mirror image of the lens bulge.
 */
// scheme-mode: semantic — bg + per-dot fg color shaded by well depth
export const gravityDimple: PatternGenerator = {
  name: 'gravity-dimple',
  displayName: 'Gravity Dimple',
  description: 'A grid dimpled inward by a gravity well — center dots pulled in and sunken, rim dots flat',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const wellStrength = getParam(options, paramDefs, 'wellStrength');
    const wellRadiusFrac = getParam(options, paramDefs, 'wellRadius');
    const dotSizeFrac = getParam(options, paramDefs, 'dotSize');

    const cell = Math.max(width, height) / gridDivisions;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cx = width / 2;
    const cy = height / 2;
    const halfDiag = Math.sqrt(width * width + height * height) / 2;
    const wellR = Math.max(1, halfDiag * wellRadiusFrac);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const gx = col * cell + ox;
        const gy = row * cell + oy;

        const dx = gx - cx;
        const dy = gy - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const t = Math.min(1, dist / wellR);
        // Concave well profile: strongest inward pull near the center, 0 at rim.
        const pull = wellStrength * Math.cos((t * Math.PI) / 2);
        const colorIndex = Math.floor(rand() * fgColors.length);

        // Displace INWARD along the radial direction (negative push).
        const ux = dist > 0.0001 ? dx / dist : 0;
        const uy = dist > 0.0001 ? dy / dist : 0;
        const sx = gx - ux * pull * wellR;
        const sy = gy - uy * pull * wellR;

        if (sx < -cell || sx > width + cell || sy < -cell || sy > height + cell) continue;

        // Dots sink (shrink) toward the well center.
        const sizeScale = 1 - pull * 0.7;
        const r = Math.max(0.5, cell * dotSizeFrac * sizeScale);

        const base = fgColors[colorIndex % fgColors.length];
        // Sunken dots darken toward the well; flat rim dots stay lit.
        const fill = lighten(darken(base, pull * 0.9), (1 - t) * 0.12);

        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
