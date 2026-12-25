import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'pebbleSize',
    label: 'Pebble Size',
    type: 'slider',
    min: 14,
    max: 60,
    step: 1,
    defaultValue: 28,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales pebble size.
  granularityParam(),
  {
    key: 'roundness',
    label: 'Roundness',
    type: 'slider',
    min: 0.5,
    max: 1,
    step: 0.02,
    defaultValue: 0.82,
  },
  {
    key: 'wobble',
    label: 'Edge Wobble',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.18,
    advanced: true,
  },
];

/**
 * Pebble Mosaic — rounded pebble stones packed in a jittered grid, each pebble
 * an irregular blobby ellipse-polygon set into dark grout, with a soft top
 * highlight for a wet rounded-stone look.
 */
// scheme-mode: semantic — grout from darkened bg, pebbles from fg pool
export const pebbleMosaic: PatternGenerator = {
  name: 'pebble-mosaic',
  displayName: 'Pebble Mosaic',
  description: 'Rounded pebble stones packed in grout with soft highlights',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pebbleSize = getParam(options, paramDefs, 'pebbleSize');
    const roundness = getParam(options, paramDefs, 'roundness');
    const wobble = getParam(options, paramDefs, 'wobble');

    const cell = pebbleSize * granularity;
    const grout = darken(bg, 0.45);
    ctx.fillStyle = grout;
    ctx.fillRect(0, 0, width, height);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Center the pebble lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * 0.4;
        const jy = (rand() - 0.5) * cell * 0.4;
        const rad = cell * 0.5 * roundness * (0.8 + rand() * 0.3);
        const rot = rand() * Math.PI * 2;
        const aspect = 0.7 + rand() * 0.5;
        const colorIdx = Math.floor(rand() * fgColors.length);

        const cx = col * cell + cell / 2 + jx + ox;
        const cy = row * cell + cell / 2 + jy + oy;

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        if (rad < 0.5) continue;

        const base = fgColors[Math.min(colorIdx, fgColors.length - 1)];
        const sides = 12;
        ctx.beginPath();
        for (let s = 0; s < sides; s++) {
          const ang = (s / sides) * Math.PI * 2;
          const wob = 1 + (rand() - 0.5) * wobble;
          const rx = rad * wob;
          const ry = rad * aspect * wob;
          const lx = Math.cos(ang) * rx;
          const ly = Math.sin(ang) * ry;
          const px = cx + lx * Math.cos(rot) - ly * Math.sin(rot);
          const py = cy + lx * Math.sin(rot) + ly * Math.cos(rot);
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = base;
        ctx.fill();

        // Soft top highlight
        const grad = ctx.createRadialGradient(
          cx - rad * 0.3, cy - rad * 0.3, rad * 0.1,
          cx, cy, rad,
        );
        grad.addColorStop(0, withAlpha(lighten(base, 0.5), 0.4));
        grad.addColorStop(0.6, withAlpha(base, 0));
        grad.addColorStop(1, withAlpha(darken(base, 0.5), 0.25));
        ctx.fillStyle = grad;
        ctx.fill();
      }
    }
  },
};
