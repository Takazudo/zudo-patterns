import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Base dot spacing in px (before granularity fold).
  { type: 'slider', key: 'spacing', label: 'Dot Spacing', min: 8, max: 40, step: 1, defaultValue: 18 },
  // Bulge strength — how strongly dots are pushed outward near the lens center.
  { type: 'slider', key: 'bulge', label: 'Bulge Strength', min: 0, max: 1.5, step: 0.05, defaultValue: 0.7 },
  // Radius of the lens influence as a fraction of the min canvas dimension.
  { type: 'slider', key: 'lensRadius', label: 'Lens Radius', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
];

/**
 * Bulge dot grid — a regular grid of dots displaced radially by a lens
 * function centered on the canvas. Dots near the center are pushed outward and
 * enlarged, reading as a convex bulge rising out of a flat dot field.
 */
// scheme-mode: semantic — bg + dot color from fg pool
export const bulgeDotGrid: PatternGenerator = {
  name: 'bulge-dot-grid',
  displayName: 'Bulge Dot Grid',
  description: 'Regular dot grid radially displaced by a center lens for a convex bulge',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'spacing') / granularity;
    const bulge = getParam(options, paramDefs, 'bulge');
    const lensRadius = getParam(options, paramDefs, 'lensRadius') * Math.min(width, height);

    const dotIdx = Math.floor(rand() * fgColors.length);
    const dot = fgColors[dotIdx];
    ctx.fillStyle = dot;

    const cx = width / 2;
    const cy = height / 2;
    const cols = Math.ceil(width / spacing) + 6;
    const rows = Math.ceil(height / spacing) + 6;
    const { ox, oy } = centeredGridOrigin(width, height, spacing);
    const baseR = spacing * 0.18;

    for (let row = -3; row < rows; row++) {
      for (let col = -3; col < cols; col++) {
        const gx = col * spacing + ox;
        const gy = row * spacing + oy;
        const dx = gx - cx;
        const dy = gy - cy;
        const d = Math.hypot(dx, dy);
        // Lens falloff: 1 at center, 0 beyond lensRadius.
        const t = d < lensRadius ? 1 - d / lensRadius : 0;
        const push = bulge * t * t * spacing;
        const inv = d > 0.001 ? 1 / d : 0;
        const px = gx + dx * inv * push;
        const py = gy + dy * inv * push;
        if (px < -spacing || px > width + spacing || py < -spacing || py > height + spacing) continue;
        const r = baseR * (1 + t * 1.2);
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
