import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'bightDensity',
    label: 'Bight Density',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'strandWidth',
    label: 'Strand Width',
    min: 2,
    max: 14,
    step: 1,
    defaultValue: 6,
  },
];

/**
 * Draw an ocean-plait/prolong-knot tile.
 * The knot traces a path that folds back and threads with over/under crossings.
 */
function drawOceanPlait(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  size: number,
  bights: number,
  strandWidth: number,
  cordColor: string,
  bg: string,
): void {
  const gapW = strandWidth + 3;
  const cellW = size / bights;
  const amp = size * 0.25;
  const centerY = oy + size / 2;

  // Two interleaved waves of the plait mat:
  // Row 1: sine wave going right to left
  // Row 2: sine wave going left to right, offset by half period

  interface Seg { x1: number; y1: number; x2: number; y2: number; over: boolean }
  const under: Seg[] = [];
  const over: Seg[] = [];

  const steps = bights * 4;
  for (let pass = 0; pass < 2; pass++) {
    const phaseOffset = (pass / 2) * Math.PI;
    const yOffset = (pass - 0.5) * amp;

    for (let i = 0; i < steps; i++) {
      const t1 = i / steps;
      const t2 = (i + 1) / steps;
      const x1 = ox + t1 * size;
      const x2 = ox + t2 * size;
      const y1 = centerY + yOffset + amp * 0.5 * Math.sin(t1 * Math.PI * 2 * bights + phaseOffset);
      const y2 = centerY + yOffset + amp * 0.5 * Math.sin(t2 * Math.PI * 2 * bights + phaseOffset);
      const isOver = (i + pass) % 2 === 0;
      const seg = { x1, y1, x2, y2, over: isOver };
      if (isOver) over.push(seg);
      else under.push(seg);
    }
  }

  // Also draw vertical bight columns
  for (let bi = 0; bi <= bights; bi++) {
    const x = ox + bi * cellW;
    const y1 = oy;
    const y2 = oy + size;
    const isOver = bi % 2 === 0;
    const seg = { x1: x, y1, x2: x, y2, over: isOver };
    if (isOver) over.push(seg);
    else under.push(seg);
  }

  ctx.lineCap = 'round';

  for (const s of under) {
    ctx.beginPath();
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
    ctx.strokeStyle = cordColor;
    ctx.lineWidth = strandWidth;
    ctx.stroke();
  }

  for (const s of over) {
    ctx.beginPath();
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
    ctx.strokeStyle = bg;
    ctx.lineWidth = gapW;
    ctx.stroke();
  }
  for (const s of over) {
    ctx.beginPath();
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
    ctx.strokeStyle = cordColor;
    ctx.lineWidth = strandWidth;
    ctx.stroke();
  }
}

// scheme-mode: minimal-2
export const matWeaveKnot: PatternGenerator = {
  name: 'mat-weave-knot',
  displayName: 'Mat Weave Knot',
  description: 'A flat ocean-plait mat knot repeated as tiles, long bights folding back and threading the lay so a single rope fills each square with woven cells.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bights = Math.max(2, Math.round(getParam(options, paramDefs, 'bightDensity')));
    const strandWidth = getParam(options, paramDefs, 'strandWidth') / granularity;

    const cordColor = fgColors[0 % fgColors.length];
    const tileSize = Math.max(24, 96 / granularity);

    const cols = Math.ceil(width / tileSize) + 4;
    const rows = Math.ceil(height / tileSize) + 4;

    const { ox: gridOx, oy: gridOy } = centeredGridOrigin(width, height, tileSize);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const ox = col * tileSize + gridOx;
        const oy = row * tileSize + gridOy;
        if (ox > width + tileSize || oy > height + tileSize) continue;
        drawOceanPlait(ctx, ox, oy, tileSize, bights, strandWidth, cordColor, bg);
      }
    }
  },
};
