import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellDivisions',
    label: 'Cell Divisions',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  {
    // Angular offset (degrees) of the second lattice relative to the first —
    // small angles produce a fine moiré beat.
    type: 'slider',
    key: 'rotationDeg',
    label: 'Overlay Rotation',
    min: 3,
    max: 45,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 5,
    step: 0.5,
    defaultValue: 1.5,
  },
  {
    type: 'slider',
    key: 'overlayAlpha',
    label: 'Overlay Opacity',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * Rotated Overlay Lattice — two identical square grids stacked, the second
 * rotated by a small angle so their rulings interfere into a moiré beat.
 * Each lattice is drawn as full-canvas rotated rulings about the center; the
 * upper layer is semi-transparent so the underlying grid reads through.
 */
// scheme-mode: semantic — bg + two overlaid lattices from fg pool
export const rotatedOverlayLattice: PatternGenerator = {
  name: 'rotated-overlay-lattice',
  displayName: 'Rotated Overlay Lattice',
  description:
    'Two square grids stacked with a small angular offset so their rulings interfere into a moiré beat across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'cellDivisions')));
    const rotationDeg = getParam(options, paramDefs, 'rotationDeg');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const overlayAlpha = getParam(options, paramDefs, 'overlayAlpha');
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseCell = Math.max(width, height) / cellDivisions;
    const cell = baseCell / granularity;

    // Base lattice phase: jitter once, consumed unconditionally for stability.
    const phaseJitter = (rand() * 2 - 1) * 0.5;
    const basePhase = (rand() * 2 - 1) * 0.5;

    const cx = width / 2;
    const cy = height / 2;
    // Oversize the ruling span so rotated lines still cover every corner.
    const span = Math.hypot(width, height) + cell * 4;
    const lineCount = Math.ceil(span / cell) + 4;

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    const drawLattice = (angleRad: number, color1: string, color2: string, phase: number): void => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angleRad);
      const half = span / 2;
      for (let i = -lineCount; i <= lineCount; i++) {
        const offset = i * cell + phase * cell;
        // Vertical ruling
        ctx.strokeStyle = color1;
        ctx.beginPath();
        ctx.moveTo(offset, -half);
        ctx.lineTo(offset, half);
        ctx.stroke();
        // Horizontal ruling
        ctx.strokeStyle = color2;
        ctx.beginPath();
        ctx.moveTo(-half, offset);
        ctx.lineTo(half, offset);
        ctx.stroke();
      }
      ctx.restore();
    };

    // First lattice — axis-aligned (with seeded phase jitter).
    drawLattice(0, fgColors[0 % fgColors.length], fgColors[1 % fgColors.length], basePhase);

    // Second lattice — rotated, semi-transparent, offset phase for the beat.
    drawLattice(
      (rotationDeg * Math.PI) / 180,
      withAlpha(fgColors[2 % fgColors.length], overlayAlpha),
      withAlpha(fgColors[3 % fgColors.length], overlayAlpha),
      phaseJitter,
    );
  },
};
