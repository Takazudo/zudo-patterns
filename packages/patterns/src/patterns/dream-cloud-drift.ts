import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Width of one dream balloon before granularity.
  { type: 'slider', key: 'balloonW', label: 'Balloon Width', min: 80, max: 240, step: 4, defaultValue: 150 },
  // Number of soft lobes that build the cloud silhouette.
  { type: 'slider', key: 'lobes', label: 'Cloud Lobes', min: 4, max: 9, step: 1, defaultValue: 6 },
  // Rim stroke weight as a fraction of balloon height.
  { type: 'slider', key: 'rimWeight', label: 'Rim Weight', min: 0.02, max: 0.09, step: 0.01, defaultValue: 0.05 },
  colorOffsetParam(),
  // Granularity divides the balloon width: higher = smaller, more drifting clouds.
  granularityParam({ label: 'Drift Density' }),
];

/**
 * Dream Cloud Drift — soft, wide cloud-shaped dream balloons built from a row of
 * overlapping lobes, drifting at a gentle angle across the field. Interiors are
 * left OPEN (bg-colored) with a soft colored rim, so the puffy dream-balloon
 * silhouette frames a photo or text rather than filling it in.
 */
// scheme-mode: semantic — bg interiors, fg rims
export const dreamCloudDrift: PatternGenerator = {
  name: 'dream-cloud-drift',
  displayName: 'Dream Cloud Drift',
  description: 'Soft cloud-shaped dream balloons drifting with open framing interiors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const balloonW = getParam(options, paramDefs, 'balloonW') / granularity;
    const lobes = Math.round(getParam(options, paramDefs, 'lobes'));
    const rimWeight = getParam(options, paramDefs, 'rimWeight');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));

    const balloonH = balloonW * 0.62;
    // Diagonal staggered placement gives the "drift" feel.
    const cellX = Math.max(28, balloonW * 1.2);
    const cellY = Math.max(24, balloonH * 1.3);
    const cols = Math.ceil(width / cellX) + 4;
    const rows = Math.ceil(height / cellY) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cellX * 0.5;
        const jy = (rand() - 0.5) * cellY * 0.35;
        const tilt = (rand() - 0.5) * 0.4;
        const colorIdx = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;

        // Stagger every other row by half a cell to break the grid.
        const stagger = (row & 1) === 0 ? 0 : cellX / 2;
        const cx = col * cellX + cellX / 2 + jx + stagger;
        const cy = row * cellY + cellY / 2 + jy;
        if (cx < -cellX || cx > width + cellX || cy < -cellY || cy > height + cellY) continue;

        const color = fgColors[colorIdx];

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(tilt);

        // Build cloud silhouette: a flat base with a row of overlapping bumps.
        const halfW = balloonW / 2;
        ctx.beginPath();
        const baseY = balloonH * 0.32;
        ctx.moveTo(-halfW, baseY);
        for (let l = 0; l <= lobes; l++) {
          const t = l / lobes;
          const lx = -halfW + t * balloonW;
          // Middle lobes rise higher; ends sit low — a humped cloud profile.
          const hump = Math.sin(t * Math.PI);
          const ly = baseY - balloonH * (0.35 + hump * 0.65);
          const cpx = -halfW + (t - 0.5 / lobes) * balloonW;
          ctx.quadraticCurveTo(cpx, ly - balloonH * 0.2, lx, ly < baseY ? ly : baseY);
        }
        // Round the bottom back to the start.
        ctx.quadraticCurveTo(halfW, baseY + balloonH * 0.3, 0, baseY + balloonH * 0.34);
        ctx.quadraticCurveTo(-halfW, baseY + balloonH * 0.3, -halfW, baseY);
        ctx.closePath();

        ctx.fillStyle = bg;
        ctx.fill();
        ctx.lineWidth = Math.max(1, balloonH * rimWeight);
        ctx.lineJoin = 'round';
        ctx.strokeStyle = color;
        ctx.stroke();
        ctx.restore();
      }
    }
  },
};
