import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 8, max: 40, step: 1, defaultValue: 18 },
  // bulgeStrength: how far dots are pushed radially outward at the lens center.
  // Fraction of the lens radius (formerly hardcoded ~0.45). Drives the depth cue.
  { type: 'slider', key: 'bulgeStrength', label: 'Bulge Strength', min: 0, max: 0.9, step: 0.05, defaultValue: 0.45 },
  // lensRadius: radius of the lens as a fraction of half the canvas diagonal.
  { type: 'slider', key: 'lensRadius', label: 'Lens Radius', min: 0.4, max: 1.5, step: 0.05, defaultValue: 1.0 },
  // dotSize: base dot radius as a fraction of the cell size.
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.1, max: 0.6, step: 0.02, defaultValue: 0.34 },
];

/**
 * Lens Bulge Dots — a regular dot grid displaced radially as if it bulges
 * over a convex lens. Dots near the center are pushed outward most and grown
 * largest (close to the eye); dots near the rim are compressed and shrunk.
 * The distance-from-center displacement gradient sells the fisheye depth.
 */
// scheme-mode: semantic — bg + per-dot fg color with radial highlight/shade
export const lensBulgeDots: PatternGenerator = {
  name: 'lens-bulge-dots',
  displayName: 'Lens Bulge Dots',
  description: 'A dot grid bulged outward by a convex lens — center dots pushed out and enlarged, rim dots compressed',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const bulgeStrength = getParam(options, paramDefs, 'bulgeStrength');
    const lensRadiusFrac = getParam(options, paramDefs, 'lensRadius');
    const dotSizeFrac = getParam(options, paramDefs, 'dotSize');

    const cell = Math.max(width, height) / gridDivisions;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cx = width / 2;
    const cy = height / 2;
    // Lens radius in pixels, anchored to half the canvas diagonal.
    const halfDiag = Math.sqrt(width * width + height * height) / 2;
    const lensR = Math.max(1, halfDiag * lensRadiusFrac);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const gx = col * cell + ox;
        const gy = row * cell + oy;

        const dx = gx - cx;
        const dy = gy - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        // Normalised distance (0 at center, 1 at lens rim). Clamp so the warp
        // never blanks small canvases or pushes dots infinitely far out.
        const t = Math.min(1, dist / lensR);
        // Convex bulge profile: cosine falloff, max push at center → 0 at rim.
        const push = bulgeStrength * Math.cos((t * Math.PI) / 2);
        // Color picked per cell — rand() consumed unconditionally for PRNG stability.
        const colorIndex = Math.floor(rand() * fgColors.length);

        // Displace outward along the radial direction.
        const ux = dist > 0.0001 ? dx / dist : 0;
        const uy = dist > 0.0001 ? dy / dist : 0;
        const sx = gx + ux * push * lensR;
        const sy = gy + uy * push * lensR;

        if (sx < -cell || sx > width + cell || sy < -cell || sy > height + cell) continue;

        // Dots near center are largest (bulging toward the viewer), shrinking to the rim.
        const sizeScale = 1 + push * 1.6;
        const r = Math.max(0.5, cell * dotSizeFrac * sizeScale);

        const base = fgColors[colorIndex % fgColors.length];
        // Center-lit highlight: brighter near the bulge apex, modestly darker toward
        // the rim. Previously darken(base, t * 0.3) drove the rim to 70% darker,
        // making fg colors near-black against a dark bg. Now rim darkens by at most
        // 25% (lerpColor toward black by t * 0.25), preserving readability on dark
        // schemes while the highlight on the bulge center is unchanged.
        const dimmed = lerpColor(base, '#000000', t * 0.25);
        const fill = lighten(dimmed, push * 0.9);

        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
