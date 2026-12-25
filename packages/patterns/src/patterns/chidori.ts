import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Bird Size (Granularity)',
    type: 'slider',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 11,
  },
  {
    // Wing sweep angle factor — how steeply the chevron wings drop. was 0.55.
    key: 'wingSweep',
    label: 'Wing Sweep',
    type: 'slider',
    min: 0.3,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    // Per-row horizontal scatter of the flock. seedRandomize so flocks differ.
    key: 'scatter',
    label: 'Scatter',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.25,
  },
  colorOffsetParam(),
];

/**
 * Chidori — a flock of stylized plover birds, each a small filled body crowned
 * by two swept chevron wings. Rows are scattered horizontally so the flock reads
 * as scattered birds over waves rather than a rigid grid.
 */
// scheme-mode: semantic — bg fill + plover bodies/wings cycled from fg pool
export const chidori: PatternGenerator = {
  name: 'chidori',
  displayName: 'Chidori',
  description: 'A flock of plover birds — small rounded bodies crowned by two swept chevron wings, scattered across the field like birds drifting over waves.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const wingSweep = getParam(options, paramDefs, 'wingSweep');
    const scatter = getParam(options, paramDefs, 'scatter');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const bodyR = cell * 0.18;
    const wing = cell * 0.42;

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      // Per-row scatter offset (rand consumed per row, unconditionally).
      const rowShift = (rand() * 2 - 1) * scatter * cell;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + rowShift + ox;
        const cy = row * cell + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) {
          idx++;
          continue;
        }

        // Two swept wings (a low chevron).
        ctx.strokeStyle = pick(idx);
        ctx.lineWidth = Math.max(0.6, cell * 0.05);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(cx - wing, cy - wing * wingSweep * 0.4);
        ctx.lineTo(cx, cy - wing * wingSweep);
        ctx.lineTo(cx + wing, cy - wing * wingSweep * 0.4);
        ctx.stroke();

        // Body.
        ctx.fillStyle = pick(idx + 1);
        ctx.beginPath();
        ctx.arc(cx, cy, bodyR, 0, Math.PI * 2);
        ctx.fill();
        idx++;
      }
    }
  },
};
