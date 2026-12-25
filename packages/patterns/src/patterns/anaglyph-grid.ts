import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // gridDivisions: B-type granularity control; granularity:true marks the oversample key. More divisions = finer grid.
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 4, max: 40, step: 1, defaultValue: 16, granularity: true },
  // maxOffset: chromatic stereo-ghost displacement in px for the deepest lines. (pgen#2904)
  { type: 'slider', key: 'maxOffset', label: 'Max Chromatic Offset', min: 1, max: 14, step: 0.5, defaultValue: 6 },
  // lineWidth: thickness of the crisp grid line on top.
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 4, step: 0.5, defaultValue: 1.5, advanced: true },
  // ghostAlpha: opacity of the offset color copies (the stereo ghosts).
  { type: 'slider', key: 'ghostAlpha', label: 'Ghost Alpha', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7, advanced: true },
];

/**
 * Anaglyph Grid — a square grid whose lines are printed TWICE with a small
 * chromatic offset (the classic red/cyan stereo ghost). Each line gets a
 * per-line depth that scales its offset, so some lines "pop" more than others.
 * The two offset color copies are drawn first (blended via withAlpha), then the
 * crisp line on top — making the depth cue read as displacement.
 */
// scheme-mode: semantic — bg + grid line colors (two ghost copies + crisp) from fg pool
export const anaglyphGrid: PatternGenerator = {
  name: 'anaglyph-grid',
  displayName: 'Anaglyph Grid',
  description: 'Grid lines printed twice with a chromatic red/cyan offset for a stereo-depth ghost',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const maxOffset = getParam(options, paramDefs, 'maxOffset');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const ghostAlpha = getParam(options, paramDefs, 'ghostAlpha');

    const cell = Math.max(width, height) / gridDivisions;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Two ghost color copies + a crisp top color, all from the fg pool.
    const ghostA = fgColors[0 % fgColors.length];
    const ghostB = fgColors[1 % fgColors.length];
    const crisp = fgColors[2 % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Vertical lines.
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      // Per-line depth drives the chromatic offset magnitude. Draw rand() BEFORE the
      // offscreen cull so the PRNG sequence is independent of canvas size / maxOffset.
      const depth = rand();
      if (x < -maxOffset - 2 || x > width + maxOffset + 2) continue;
      const off = depth * maxOffset;
      drawVLine(ctx, x - off, width, height, lineWidth, withAlpha(ghostA, ghostAlpha));
      drawVLine(ctx, x + off, width, height, lineWidth, withAlpha(ghostB, ghostAlpha));
      drawVLine(ctx, x, width, height, lineWidth, crisp);
    }

    // Horizontal lines.
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      // rand() before the cull — keeps the PRNG sequence canvas-size-independent.
      const depth = rand();
      if (y < -maxOffset - 2 || y > height + maxOffset + 2) continue;
      const off = depth * maxOffset;
      drawHLine(ctx, y - off, width, height, lineWidth, withAlpha(ghostA, ghostAlpha));
      drawHLine(ctx, y + off, width, height, lineWidth, withAlpha(ghostB, ghostAlpha));
      drawHLine(ctx, y, width, height, lineWidth, crisp);
    }
  },
};

function drawVLine(ctx: CanvasRenderingContext2D, x: number, width: number, height: number, w: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(x - w / 2, 0, w, height);
}

function drawHLine(ctx: CanvasRenderingContext2D, y: number, width: number, height: number, w: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(0, y - w / 2, width, w);
}
