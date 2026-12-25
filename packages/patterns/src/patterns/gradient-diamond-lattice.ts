import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Lattice Rows',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    // Aspect ratio of each diamond (height / width). 1 = square rhombus,
    // higher = tall slender lozenge.
    key: 'diamondAspect',
    label: 'Diamond Aspect',
    type: 'slider',
    min: 0.5,
    max: 2.5,
    step: 0.1,
    defaultValue: 1.4,
  },
  {
    // Gradient sweep angle within each diamond, in degrees. Drives the direction
    // of the two-color fill ramp per cell.
    key: 'gradientAngle',
    label: 'Gradient Angle',
    type: 'slider',
    min: 0,
    max: 180,
    step: 5,
    defaultValue: 45,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Gradient Diamond Lattice — an offset diamond (rhombus) grid where every cell
 * is filled with its own two-color linear gradient swept at a shared angle.
 * Adjacent diamonds draw their ramp from different palette colors, producing a
 * shimmering gradient-tiled lattice distinct from flat-filled diamond grids.
 */
// scheme-mode: semantic — bg + per-diamond two-color gradients from fg pool
export const gradientDiamondLattice: PatternGenerator = {
  name: 'gradient-diamond-lattice',
  displayName: 'Gradient Diamond Lattice',
  description:
    'Offset rhombus lattice where each diamond cell is filled with its own two-color linear gradient swept at a shared angle for a shimmering tiled effect',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const rowsParam = Math.max(4, Math.round(getParam(options, paramDefs, 'rows')));
    const aspect = getParam(options, paramDefs, 'diamondAspect');
    const angleDeg = getParam(options, paramDefs, 'gradientAngle');
    const granularity = getParam(options, paramDefs, 'granularity');

    const diamondH = Math.max(width, height) / rowsParam / granularity;
    const diamondW = diamondH / aspect;
    const halfW = diamondW / 2;
    const halfH = diamondH / 2;

    const angle = (angleDeg * Math.PI) / 180;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);

    const cols = Math.ceil(width / diamondW) + 4;
    const rows = Math.ceil(height / diamondH) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Offset every other row by half a diamond width to interlock the lattice.
        const cx = col * diamondW + (row % 2 !== 0 ? halfW : 0);
        const cy = row * halfH;

        // Consume rand() unconditionally for two color picks per cell.
        const r1 = rand();
        const r2 = rand();

        if (cx < -diamondW || cx > width + diamondW || cy < -diamondH || cy > height + diamondH) {
          continue;
        }

        const c0 = fgColors[Math.floor(r1 * fgColors.length) % fgColors.length];
        const c1 = fgColors[Math.floor(r2 * fgColors.length) % fgColors.length];

        // Build a per-cell linear gradient along the shared sweep direction,
        // spanning the diamond's bounding extent.
        const ext = Math.max(halfW, halfH);
        const grad = ctx.createLinearGradient(
          cx - dx * ext,
          cy - dy * ext,
          cx + dx * ext,
          cy + dy * ext,
        );
        grad.addColorStop(0, c0);
        grad.addColorStop(1, c1);

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(cx, cy - halfH);
        ctx.lineTo(cx + halfW, cy);
        ctx.lineTo(cx, cy + halfH);
        ctx.lineTo(cx - halfW, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
