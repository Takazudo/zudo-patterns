import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getRole, getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';

const paramDefs: ParamDef[] = [
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 10,
    max: 60,
    step: 1,
    defaultValue: 30,
  },
  {
    key: 'lpi',
    // Pattern Granularity Refactor (pgen#2095/B4 A-type): relabelled backing slider (spacing = width/(lpi*1.25)/zoom → fold zoom into lpi).
    label: 'Lines/Inch (Granularity)',
    type: 'slider',
    min: 30,
    max: 85,
    step: 1,
    defaultValue: 60,
  },
  {
    key: 'angle',
    label: 'Angle',
    type: 'slider',
    min: 0,
    max: 90,
    step: 1,
    defaultValue: 45,
  },
  {
    key: 'dotShape',
    label: 'Dot Shape',
    type: 'select',
    options: [
      { value: 0, label: 'Circle' },
      { value: 1, label: 'Diamond' },
      { value: 2, label: 'Square' },
      { value: 3, label: 'Ellipse' },
    ],
    defaultValue: 0,
  },
  {
    key: 'gradient',
    label: 'Gradient',
    type: 'toggle',
    defaultValue: 0,
  },
  // Exposed hidden params (pgen#2461): gradient direction and ellipse aspect ratio.
  {
    key: 'gradientDirection',
    label: 'Gradient Direction',
    type: 'select',
    options: [
      { value: 0, label: 'Top dense' },
      { value: 1, label: 'Bottom dense' },
      { value: 2, label: 'Left dense' },
      { value: 3, label: 'Right dense' },
    ],
    defaultValue: 0, // 0 = original top-dense vertical (gradFactor = 1 - canvasY/height)
    advanced: true,
  },
  // Ellipse dot aspect ratio X component; Y is derived as 1/aspect to keep area constant.
  // Was hardcoded at 1.4 (X) and 0.6 (Y). seedRandomize:false keeps the default look.
  { key: 'ellipseAspect', label: 'Ellipse Aspect', type: 'slider', min: 0.5, max: 2.5, step: 0.1, defaultValue: 1.4, advanced: true },
];

/**
 * Screentone (スクリーントーン) — the classic manga halftone screen.
 * Regular grid of uniform-size dots at a fixed angle, producing a flat,
 * consistent gray tone identical to the Deleter/IC Screen products used
 * in professional manga production.
 *
 * Unlike the `halftone` pattern (noise-driven CMYK dot sizing), screentone
 * uses a single uniform dot size across the whole image for a perfectly flat
 * tone — or optionally a linear gradient for vertical fade effects.
 */
// scheme-mode: semantic — bg + single dot color (uniform manga halftone)
export const screentone: PatternGenerator = {
  name: 'screentone',
  displayName: 'Screentone',
  description: 'Manga-style uniform dot grid at fixed angle — classic Deleter/IC Screen effect',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const bg = getRole(colorScheme, 'bg');
    const dotColor = getRole(colorScheme, 'fg');

    // Fill background
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Parameters
    const density = getParam(options, paramDefs, 'density'); // 10–60 (%)
    const lpi = getParam(options, paramDefs, 'lpi');           // 30–85
    const angleDeg = getParam(options, paramDefs, 'angle');    // 0–90
    const dotShapeVal = getParam(options, paramDefs, 'dotShape'); // 0–3
    const gradientMode = getParam(options, paramDefs, 'gradient') === 1;
    const gradientDirection = getParam(options, paramDefs, 'gradientDirection');
    const ellipseAspect = getParam(options, paramDefs, 'ellipseAspect');

    // Grid spacing derived from LPI.
    // We treat the canvas width as the reference size:
    // lpi=60 on an 800px canvas → spacing ≈ 10.7px (visually comfortable)
    const spacing = width / (lpi * 1.25);

    // Dot radius: density% of half-spacing (so dots at 100% density touch).
    // Floor at 0.6px so thumbnail-size canvases (where width/(lpi*1.25) drops the
    // raw radius below the r<0.3 cull) still render a visible tone instead of a
    // fully blank canvas. Floor only the radius, not the spacing — different lpi
    // values must keep distinct grids (see cpu-b4-granularity lpi=30!==lpi=80).
    const maxRadius = Math.max(0.6, spacing * (density / 100) * 0.5);

    // Rotation
    const angleRad = (angleDeg * Math.PI) / 180;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);

    // Centre of the rotated grid
    const cx = width / 2;
    const cy = height / 2;

    // Grid extent: enough cells to cover the full canvas diagonal after rotation
    const diagonal = Math.sqrt(width * width + height * height);
    const gridExtent = Math.ceil(diagonal / spacing / 2) + 2;

    ctx.fillStyle = dotColor;

    // Hoist loop-invariant cull padding outside the hot loop
    const pad = spacing;

    for (let gy = -gridExtent; gy <= gridExtent; gy++) {
      for (let gx = -gridExtent; gx <= gridExtent; gx++) {
        // Local (rotated) grid position
        const localX = gx * spacing;
        const localY = gy * spacing;

        // Transform to canvas space
        const canvasX = cx + localX * cosA - localY * sinA;
        const canvasY = cy + localX * sinA + localY * cosA;

        // Cull dots outside canvas (generous padding to avoid cut-off shapes)
        if (
          canvasX < -pad || canvasX > width + pad ||
          canvasY < -pad || canvasY > height + pad
        ) continue;

        // Effective radius — uniform by default, linearly reduced in gradient mode
        let r = maxRadius;
        if (gradientMode) {
          // gradientDirection: 0=top-dense, 1=bottom-dense, 2=left-dense, 3=right-dense
          let gradFactor: number;
          if (gradientDirection === 1) {
            gradFactor = canvasY / height;
          } else if (gradientDirection === 2) {
            gradFactor = 1 - canvasX / width;
          } else if (gradientDirection === 3) {
            gradFactor = canvasX / width;
          } else {
            // default: 0 = top-dense (original behavior)
            gradFactor = 1 - canvasY / height;
          }
          if (gradFactor <= 0) continue;
          r = maxRadius * Math.min(1, gradFactor);
        }

        if (r < 0.3) continue;

        drawDot(ctx, canvasX, canvasY, r, dotShapeVal, ellipseAspect);
      }
    }
  },
};

function drawDot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  shape: number,
  ellipseAspect: number = 1.4,
): void {
  switch (shape) {
    case 1: // Diamond (lozenge)
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
      ctx.closePath();
      ctx.fill();
      break;
    case 2: // Square
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
      break;
    case 3: // Ellipse — aspect ratio controlled by ellipseAspect param (default 1.4 wide, 0.6 tall)
      ctx.beginPath();
      // Y radius derived to keep area roughly constant: rY ≈ 1/ellipseAspect (clamped).
      ctx.ellipse(x, y, r * ellipseAspect, r * Math.max(0.1, 1 / ellipseAspect), 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    default: // Circle (case 0)
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
  }
}
