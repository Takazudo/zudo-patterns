import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of dot columns across the width at granularity 1.
  { type: 'slider', key: 'cols', label: 'Columns', min: 12, max: 40, step: 1, defaultValue: 22 },
  // Dot radius at the dense (largest) end, as a fraction of half-cell.
  { type: 'slider', key: 'maxScale', label: 'Max Dot', min: 0.4, max: 0.95, step: 0.05, defaultValue: 0.8 },
  // Direction of the size ramp in radians (0 = left→right grow).
  { type: 'slider', key: 'angle', label: 'Fade Angle', min: 0, max: 6.283, step: 0.1, defaultValue: 1.2 },
  // Granularity divides cell size: higher = denser gradient field.
  granularityParam({ label: 'Grid Density' }),
];

/**
 * Dot Gradient Field Fade — a uniform dot grid where each dot's radius ramps
 * linearly along a chosen axis, so the field fades from fat dots to pinpricks.
 * The halftone-style dot gradient: tonal, directional, graphic.
 */
// scheme-mode: minimal-2 — bg base with one fg dot whose size fades across the field
export const dotGradientFieldFade: PatternGenerator = {
  name: 'dot-gradient-field-fade',
  displayName: 'Dot Gradient Field Fade',
  description: 'Dot grid whose radius ramps along an axis, fading from fat dots to pinpricks',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cols = getParam(options, paramDefs, 'cols');
    const maxScale = getParam(options, paramDefs, 'maxScale');
    const angle = getParam(options, paramDefs, 'angle');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(2, width / cols / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const maxR = (cell / 2) * maxScale;

    const dot = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    ctx.fillStyle = dot;

    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const span = Math.abs(width * dx) + Math.abs(height * dy) || 1;

    const nCols = Math.ceil(width / cell) + 4;
    const nRows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < nRows; row++) {
      for (let col = -2; col < nCols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        // Linear ramp [0,1] along the fade axis.
        const t = Math.max(0, Math.min(1, (cx * dx + cy * dy) / span + 0.5));
        const r = maxR * t;
        if (r < 0.4) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
