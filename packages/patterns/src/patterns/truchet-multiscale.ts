import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 3, max: 12, step: 1, defaultValue: 6 },
  // maxDepth: subdivision recursion depth — each integer adds a whole tier of
  // probabilistic tile splits, re-seeding the multi-scale layout. Structural
  // despite the non-needle key. (pgen#2189)
  { type: 'slider', key: 'maxDepth', label: 'Max Subdivision Depth', min: 1, max: 4, step: 1, defaultValue: 3, modulationProfile: 'structural' },
  { type: 'slider', key: 'splitChance', label: 'Split Chance', min: 0, max: 0.9, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.06, max: 0.3, step: 0.01, defaultValue: 0.16 },
  // numColors: how many fg colors to use for arcs — drawn once per render from the rng stream. (pgen#2462)
  { type: 'slider', key: 'numColors', label: 'Arc Color Count', min: 2, max: 7, step: 1, defaultValue: 2 },
  // lightenStep: per-depth lighten amount for subdivided tiles (depth * lightenStep, capped 0.4). (pgen#2462)
  { type: 'slider', key: 'lightenStep', label: 'Depth Lighten Step', min: 0, max: 0.4, step: 0.05, defaultValue: 0.15, advanced: true },
];

/**
 * Carlson multi-scale Truchet. A coarse grid of quarter-arc tiles where each
 * tile may recursively subdivide into 4 smaller Truchet tiles (probabilistic,
 * depth-bounded). Arcs at every scale share the same corner-radius convention
 * so curves connect seamlessly across scale boundaries, producing a fractal
 * mix of large sweeping loops and fine detail.
 */
// scheme-mode: semantic — bg + arc colors from fg pool, lightened with depth
export const truchetMultiscale: PatternGenerator = {
  name: 'truchet-multiscale',
  displayName: 'Truchet Multiscale',
  description: 'Curving arc tiles at several sizes, big sweeping loops sitting beside tightly packed small ones, weaving into a maze of flowing connected curves',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const tileSize = Math.max(width, height) / gridDivisions;

    const maxDepth = getParam(options, paramDefs, 'maxDepth');
    const splitChance = getParam(options, paramDefs, 'splitChance');
    const lineWidthFactor = getParam(options, paramDefs, 'lineWidth');

    // numColors drawn once per render from the exposed param (formerly 2 + floor(rand()*3)).
    // randomizeDefaults already consumed one rand() for numColors (seedRandomize:true).
    const numColors = Math.max(2, Math.min(7, Math.round(getParam(options, paramDefs, 'numColors'))));
    const shuffled = shuffleArray(fgColors, rand);
    const arcColors = shuffled.slice(0, numColors);

    const lightenStep = getParam(options, paramDefs, 'lightenStep');

    // Floor of smallest tile so recursion is guaranteed to terminate even at 64x64.
    const minTile = 3;

    const cols = Math.ceil(width / tileSize) + 2;
    const rows = Math.ceil(height / tileSize) + 2;
    const { ox, oy } = centeredGridOrigin(width, height, tileSize);

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        recurseTile(
          ctx,
          col * tileSize + ox,
          row * tileSize + oy,
          tileSize,
          0,
          maxDepth,
          splitChance,
          minTile,
          lineWidthFactor,
          lightenStep,
          arcColors,
          rand,
        );
      }
    }
  },
};

function recurseTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  depth: number,
  maxDepth: number,
  splitChance: number,
  minTile: number,
  lineWidthFactor: number,
  lightenStep: number,
  arcColors: string[],
  rand: () => number,
): void {
  // Always consume one rand() for the split decision (branch on value, not around the call).
  const roll = rand();
  const canSplit = depth < maxDepth && size / 2 >= minTile;
  if (canSplit && roll < splitChance) {
    const half = size / 2;
    recurseTile(ctx, x, y, half, depth + 1, maxDepth, splitChance, minTile, lineWidthFactor, lightenStep, arcColors, rand);
    recurseTile(ctx, x + half, y, half, depth + 1, maxDepth, splitChance, minTile, lineWidthFactor, lightenStep, arcColors, rand);
    recurseTile(ctx, x, y + half, half, depth + 1, maxDepth, splitChance, minTile, lineWidthFactor, lightenStep, arcColors, rand);
    recurseTile(ctx, x + half, y + half, half, depth + 1, maxDepth, splitChance, minTile, lineWidthFactor, lightenStep, arcColors, rand);
    return;
  }

  const orientation = rand() < 0.5;
  const baseColor = arcColors[Math.floor(rand() * arcColors.length)];
  // lightenStep controls per-depth lightening of subdivided tiles (formerly hardcoded 0.15). (pgen#2462)
  const color = depth > 0 ? lighten(baseColor, Math.min(0.4, depth * lightenStep)) : baseColor;
  const lineWidth = Math.max(0.6, size * lineWidthFactor);

  drawArcTile(ctx, x, y, size, orientation, color, lineWidth);
}

function drawArcTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  orientation: boolean,
  color: string,
  lineWidth: number,
): void {
  const r = size / 2;
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';

  if (orientation) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI / 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + size, y + size, r, Math.PI, Math.PI * 1.5);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(x + size, y, r, Math.PI / 2, Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y + size, r, Math.PI * 1.5, Math.PI * 2);
    ctx.stroke();
  }
}
