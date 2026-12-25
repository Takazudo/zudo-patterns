import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of dot columns across the width at granularity 1.
  { type: 'slider', key: 'cols', label: 'Columns', min: 14, max: 44, step: 1, defaultValue: 26 },
  // Number of concentric ripple bands radiating from the field center.
  { type: 'slider', key: 'rings', label: 'Ripple Rings', min: 3, max: 14, step: 1, defaultValue: 7 },
  // Peak dot radius at a ripple crest (fraction of half-cell).
  { type: 'slider', key: 'crest', label: 'Crest Size', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  // Granularity divides cell size: higher = denser ripple field.
  granularityParam({ label: 'Grid Density' }),
];

/**
 * Ripple Dot Pulse Field — a dense dot grid whose radii are modulated by a
 * concentric sine ripple from the center, so the dots swell and shrink in rings
 * like a pond pulse frozen mid-wave. The ripple-dot field: rhythmic, radial.
 */
// scheme-mode: minimal-2 — bg base with one fg dot rippling in size from the center
export const rippleDotPulseField: PatternGenerator = {
  name: 'ripple-dot-pulse-field',
  displayName: 'Ripple Dot Pulse Field',
  description: 'Dot grid whose radii ripple in concentric rings from the center like a frozen pulse',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cols = getParam(options, paramDefs, 'cols');
    const rings = getParam(options, paramDefs, 'rings');
    const crest = getParam(options, paramDefs, 'crest');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(2, width / cols / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const maxDotR = (cell / 2) * crest;

    const dot = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    ctx.fillStyle = dot;

    const fx = width / 2;
    const fy = height / 2;
    const maxDist = Math.sqrt(width * width + height * height) / 2;
    // Spatial frequency of the ripple: `rings` crests from center to corner.
    const freq = (rings * Math.PI * 2) / maxDist;

    const nCols = Math.ceil(width / cell) + 4;
    const nRows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < nRows; row++) {
      for (let col = -2; col < nCols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        const dist = Math.hypot(cx - fx, cy - fy);
        // Sine ripple in [0,1] modulating dot radius.
        const wave = (Math.sin(dist * freq) + 1) / 2;
        const r = maxDotR * (0.15 + 0.85 * wave);
        if (r < 0.4) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
