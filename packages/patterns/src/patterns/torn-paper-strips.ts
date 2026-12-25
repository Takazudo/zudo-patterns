import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createRandom, getParam, getStaticParamKeys, lighten, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, tornEdge, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripCount', label: 'Strip Count', min: 4, max: 14, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'tearRoughness', label: 'Tear Roughness', min: 0.1, max: 2, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'edgeWidth', label: 'Edge Width', min: 0.2, max: 2.5, step: 0.1, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
];

/** Average length of one strip as a share of the canvas's short side. */
const STRIP_LENGTH = 1.9;

function placeRandom(seed: number, a: number, b: number): Rand {
  const random = createRandom((seed ^ Math.imul(a + 4099, 0x9e3779b1) ^ Math.imul(b + 8209, 0x85ebca6b)) | 0);
  random();
  return random;
}

function trace(ctx: CanvasRenderingContext2D, points: readonly Point[]) {
  ctx.beginPath();
  points.forEach((point, i) => (i ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y)));
  ctx.closePath();
}

/** Printed paper: ruled lines, dots, a grid or bold stripes. The caller has clipped to the strip. */
function drawPrint(ctx: CanvasRenderingContext2D, kind: number, color: string, halfLength: number, halfHeight: number, unit: number) {
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  const top = -halfHeight * 1.5;
  const bottom = halfHeight * 1.5;
  const left = -halfLength * 1.1;
  const right = halfLength * 1.1;
  if (kind === 0) {
    const step = unit * 0.03;
    ctx.lineWidth = unit * 0.0045;
    ctx.beginPath();
    for (let y = top; y <= bottom; y += step) {
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
    }
    ctx.stroke();
  } else if (kind === 1) {
    const step = unit * 0.05;
    ctx.beginPath();
    for (let row = 0, y = top; y <= bottom; y += step * 0.8, row++) {
      for (let x = left + (row % 2) * step * 0.5; x <= right; x += step) {
        ctx.moveTo(x + step * 0.2, y);
        ctx.arc(x, y, step * 0.2, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  } else if (kind === 2) {
    const step = unit * 0.034;
    ctx.lineWidth = unit * 0.004;
    ctx.beginPath();
    for (let y = top; y <= bottom; y += step) {
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
    }
    for (let x = left; x <= right; x += step) {
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
    }
    ctx.stroke();
  } else {
    const step = unit * 0.075;
    ctx.beginPath();
    for (let x = left; x <= right; x += step) ctx.rect(x, top, step * 0.42, bottom - top);
    ctx.fill();
  }
}

// scheme-mode: semantic — strips take bg and all foregrounds, prints are picked to stand out from their strip
export const tornPaperStrips: PatternGenerator = {
  name: 'torn-paper-strips',
  displayName: 'Torn Paper Strips',
  description:
    'Ripped strips of plain, dotted, ruled and striped paper stacked across the canvas, each with a rough pale fibre edge and a small shadow',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const stripCount = getParam(options, paramDefs, 'stripCount');
    const tearRoughness = getParam(options, paramDefs, 'tearRoughness');
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const seed = Math.floor(rand() * 4294967296);

    const unit = Math.min(width, height) / granularity;
    const pitch = 1 / stripCount;
    const rows = Math.ceil(height / 2 / unit / pitch) + 2;
    const pieces = Math.ceil(width / 2 / unit / STRIP_LENGTH) + 2;
    const papers = [...fgColors, bg];
    const roughness = Math.min(0.035, pitch * 0.2) * tearRoughness * unit;
    const fibreWidth = 0.013 * edgeWidth * unit;

    const strips: { row: number; piece: number; order: number }[] = [];
    for (let row = -rows; row <= rows; row++) {
      for (let piece = -pieces; piece <= pieces; piece++) {
        strips.push({ row, piece, order: row + placeRandom(seed, row, piece + 500)() * 2.4 });
      }
    }
    strips.sort((a, b) => a.order - b.order || a.piece - b.piece);

    for (const { row, piece } of strips) {
      const random = placeRandom(seed, row, piece);
      const end = (index: number) => (index + placeRandom(seed, row, index + 9000)() * 0.8) * STRIP_LENGTH;
      const from = end(piece);
      const to = end(piece + 1) + 0.09;
      const x = width / 2 + ((from + to) / 2) * unit;
      const y = height / 2 + (row + (random() - 0.5) * 0.3) * pitch * unit;
      const halfLength = ((to - from) / 2) * unit;
      // Wide, middle and thin strips.
      const size = random();
      const halfHeight = pitch * unit * (size < 0.3 ? 0.98 : size < 0.75 ? 0.68 : 0.4) * (0.92 + random() * 0.16);
      const tilt = (random() - 0.5) * 0.13;
      const taper = (random() - 0.5) * 0.35 * halfHeight;
      const slant = [random() - 0.5, random() - 0.5].map((value) => value * halfHeight * 0.9);
      const pick = Math.floor(random() * 2);
      const index = row * 2 + piece * 3 + pick;
      const color = papers[((index % papers.length) + papers.length) % papers.length];
      const printed = random() < 0.5;
      const print = Math.floor(random() * 4);
      const inkStart = Math.floor(random() * fgColors.length);
      const tearSeeds = createRandom(Math.floor(random() * 4294967296));

      const reachY = halfHeight * 1.4 + halfLength * Math.abs(tilt) + roughness * 2;
      if (y + reachY < 0 || y - reachY > height || x + halfLength * 1.1 < 0 || x - halfLength * 1.1 > width) continue;

      const corners: Point[] = [
        { x: -halfLength + slant[0], y: -halfHeight - taper },
        { x: halfLength + slant[1], y: -halfHeight + taper },
        { x: halfLength - slant[1], y: halfHeight - taper },
        { x: -halfLength - slant[0], y: halfHeight + taper },
      ];
      const sides = corners.map((corner, i) =>
        tornEdge(tearSeeds, { from: corner, to: corners[(i + 1) % 4], roughness, fibreWidth }),
      );
      const paper = sides.flatMap((side) => side.edge);
      const fibre = sides.flatMap((side) => side.fibre);

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(tilt);
      for (const [distance, alpha] of [[0.016, 0.12], [0.009, 0.2]]) {
        ctx.save();
        ctx.translate(distance * unit * 0.4, distance * unit);
        ctx.fillStyle = withAlpha('#000000', alpha);
        trace(ctx, fibre);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = lighten(color, 0.82);
      trace(ctx, fibre);
      ctx.fill();
      ctx.fillStyle = color;
      trace(ctx, paper);
      ctx.fill();
      if (printed) {
        const inks = [...fgColors.slice(inkStart), ...fgColors.slice(0, inkStart), bg];
        ctx.clip();
        drawPrint(ctx, print, contrastingColor(color, inks, 1.7), halfLength, halfHeight, unit);
      }
      ctx.restore();
    }
  },
};
