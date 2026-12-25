import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'keyDivisions', label: 'Key Divisions', min: 4, max: 18, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 8, step: 0.5, defaultValue: 3 },
  { type: 'slider', key: 'armReach', label: 'Arm Reach', min: 0.4, max: 0.9, step: 0.05, defaultValue: 0.65 },
  { type: 'toggle', key: 'interlock', label: 'Interlock Second Key', defaultValue: 1, advanced: true },
  granularityParam(),
];

/**
 * Fret key double — an interlocking double Greek fret (key meander) in which
 * two opposed running keys are woven on the same grid, the second offset and
 * counter-wound so the arms thread between each other. A continuous-line
 * labyrinth distinct from the single-spiral meander.
 */
// scheme-mode: semantic — bg + interlocked fret keys from fg pool
export const fretKeyDouble: PatternGenerator = {
  name: 'fret-key-double',
  displayName: 'Fret Key Double',
  description: 'Interlocking double Greek fret with two counter-wound running keys',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const keyDivisions = getParam(options, paramDefs, 'keyDivisions');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const armReach = getParam(options, paramDefs, 'armReach');
    const interlock = getParam(options, paramDefs, 'interlock');

    const cell = (Math.max(width, height) / keyDivisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    ctx.lineWidth = Math.max(1, lineWidth / granularity);

    const colorA = fgColors[0 % fgColors.length];
    const colorB = fgColors[3 % fgColors.length];
    const r = cell * armReach;
    const s = cell * 0.5;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const flip = rand() < 0.5; // unconditional
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        // primary key
        ctx.strokeStyle = colorA;
        drawKey(ctx, x, y, cell, r, s, false);

        if (interlock === 1) {
          ctx.strokeStyle = withAlpha(colorB, 0.9);
          drawKey(ctx, x + cell * 0.5, y + cell * 0.5, cell, r, s, true);
        }
        void flip;
      }
    }
  },
};

/** A single hooked fret key (an L with an inward hook), optionally mirrored. */
function drawKey(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  cell: number,
  reach: number,
  s: number,
  mirror: boolean,
): void {
  const m = mirror ? -1 : 1;
  const ax = x + cell * 0.5;
  const ay = y + cell * 0.5;
  ctx.beginPath();
  ctx.moveTo(ax - m * reach, ay - reach * 0.6);
  ctx.lineTo(ax - m * reach, ay + reach * 0.6);
  ctx.lineTo(ax + m * reach * 0.4, ay + reach * 0.6);
  ctx.lineTo(ax + m * reach * 0.4, ay - s * 0.3);
  ctx.lineTo(ax - m * reach * 0.3, ay - s * 0.3);
  ctx.lineTo(ax - m * reach * 0.3, ay + reach * 0.1);
  ctx.stroke();
}
