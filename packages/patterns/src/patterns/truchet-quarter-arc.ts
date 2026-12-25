import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 4, max: 20, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'gap', label: 'Tile Gap', min: 0, max: 0.2, step: 0.01, defaultValue: 0.04 },
  { type: 'slider', key: 'outline', label: 'Outline Width', min: 0, max: 0.1, step: 0.01, defaultValue: 0.02 },
  // numColors: how many lens colors to use, drawn once per render (formerly 2 + floor(rand()*2)). (pgen#2462)
  { type: 'slider', key: 'numColors', label: 'Lens Color Count', min: 2, max: 7, step: 1, defaultValue: 2 },
  // outlineDarkness: how dark the outline stroke is (darken factor) — outline width already exposed. (pgen#2462)
  { type: 'slider', key: 'outlineDarkness', label: 'Outline Darkness', min: 0, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
];

/**
 * Smith quarter-circle Truchet tiles. Each square cell is split by two
 * quarter-circle arcs (centred on opposite corners) into a foreground lens
 * region and a background field; arcs join across cell edges into continuous
 * loops. Unlike the stroked `truchet` pattern, this fills the regions with
 * solid palette colours for a bold, blocky two-tone field.
 */
// scheme-mode: semantic — bg fills the field, fg pool fills the quarter-arc lens regions
export const truchetQuarterArc: PatternGenerator = {
  name: 'truchet-quarter-arc',
  displayName: 'Truchet Quarter Arc',
  description: 'Tiles each carrying a quarter-circle that link edge to edge into smooth, continuous looping ribbons winding across the surface',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const tileSize = Math.max(width, height) / gridDivisions;

    const gap = getParam(options, paramDefs, 'gap') * tileSize;
    const outlineFactor = getParam(options, paramDefs, 'outline');

    // numColors drawn once per render from the exposed param (formerly 2 + floor(rand()*2)).
    // randomizeDefaults already consumed one rand() for numColors (seedRandomize:true).
    const numColors = Math.max(2, Math.min(7, Math.round(getParam(options, paramDefs, 'numColors'))));
    const shuffled = shuffleArray(fgColors, rand);
    const lensColors = shuffled.slice(0, numColors);

    const outlineDarkness = getParam(options, paramDefs, 'outlineDarkness');

    const cols = Math.ceil(width / tileSize) + 2;
    const rows = Math.ceil(height / tileSize) + 2;
    const { ox, oy } = centeredGridOrigin(width, height, tileSize);

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const x = col * tileSize + ox;
        const y = row * tileSize + oy;
        const orientation = rand() < 0.5;
        const color = lensColors[Math.floor(rand() * lensColors.length)];
        drawQuarterArcTile(ctx, x + gap / 2, y + gap / 2, tileSize - gap, orientation, color, bg, outlineFactor, outlineDarkness);
      }
    }
  },
};

function drawQuarterArcTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  orientation: boolean,
  color: string,
  bg: string,
  outlineFactor: number,
  outlineDarkness: number,
): void {
  const r = size / 2;

  // Base square: background field so the lens regions read against bg.
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, size, size);

  ctx.fillStyle = color;
  if (orientation) {
    // Quarter discs centred on top-left and bottom-right corners.
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.arc(x, y, r, 0, Math.PI / 2);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(x + size, y + size);
    ctx.arc(x + size, y + size, r, Math.PI, Math.PI * 1.5);
    ctx.closePath();
    ctx.fill();
  } else {
    // Quarter discs centred on top-right and bottom-left corners.
    ctx.beginPath();
    ctx.moveTo(x + size, y);
    ctx.arc(x + size, y, r, Math.PI / 2, Math.PI);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(x, y + size);
    ctx.arc(x, y + size, r, Math.PI * 1.5, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
  }

  if (outlineFactor > 0) {
    // outlineDarkness controls how dark the outline stroke is (formerly hardcoded 0.6). (pgen#2462)
    ctx.strokeStyle = darken(color, outlineDarkness);
    ctx.lineWidth = Math.max(0.5, size * outlineFactor);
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
}
