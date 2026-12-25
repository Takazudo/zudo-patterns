import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createNoise2D, createRandom, getParam, getStaticParamKeys, hashString, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import type { Point, Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

type Noise = (x: number, y: number) => number;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'patchSize', label: 'Patch Size', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'strokeGap', label: 'Stroke Gap', min: 0.6, max: 2.2, step: 0.05, defaultValue: 1.1 },
  { type: 'slider', key: 'angleSpread', label: 'Angle Spread', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.6 }),
];

/** Side of the square that is cut into patches, as a share of the canvas's short side. */
const CELL = 0.66;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Cut one square of the plane into one to five patches of clearly different sizes. */
function cutCell(rand: Rand, x: number, y: number, size: number): Rect[] {
  const a = 0.36 + rand() * 0.28;
  const b = 0.36 + rand() * 0.28;
  const kind = rand();
  const flip = rand() < 0.5;
  const cut = (rects: [number, number, number, number][]) =>
    rects.map(([u, v, w, h]) =>
      flip
        ? { x: x + v * size, y: y + u * size, w: h * size, h: w * size }
        : { x: x + u * size, y: y + v * size, w: w * size, h: h * size },
    );
  if (kind < 0.22) return cut([[0, 0, 1, 1]]);
  if (kind < 0.5) return cut([[0, 0, a, 1], [a, 0, 1 - a, 1]]);
  if (kind < 0.8) return cut([[0, 0, a, 1], [a, 0, 1 - a, b], [a, b, 1 - a, 1 - b]]);
  return cut([[0, 0, a, b], [a, 0, 1 - a, b], [0, b, 1, 1 - b]]);
}

/**
 * One coloured-pencil stroke: a few thin strands that skip over the tooth of the
 * paper, light where the pencil lands and lifts.
 */
function pencilStroke(ctx: CanvasRenderingContext2D, noise: Noise, from: Point, to: Point, bow: number, width: number, grain: number): void {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (length < width) return;
  const nx = -(to.y - from.y) / length;
  const ny = (to.x - from.x) / length;
  const steps = Math.max(4, Math.ceil(length / Math.max(2.2, width * 0.32)));
  for (let strand = 0; strand < 3; strand++) {
    const side = (strand - 1) * width * 0.3;
    let down = false;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const bend = bow * 4 * t * (1 - t) + side;
      const x = from.x + (to.x - from.x) * t + nx * bend;
      const y = from.y + (to.y - from.y) * t + ny * bend;
      const press = Math.min(1, t * 9 + 0.35, (1 - t) * 6 + 0.1) - (strand === 1 ? 0.05 : 0.3);
      const wet = noise(x / grain, y / grain) * 0.6 + 0.36 < press;
      if (wet) {
        if (down) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      down = wet;
    }
  }
}

// scheme-mode: semantic — bg + all visible fgColors from palette
export const pencilHatchPatches: PatternGenerator = {
  name: 'pencil-hatch-patches',
  displayName: 'Pencil Hatch Patches',
  description:
    'A patchwork shaded with coloured pencils: uneven patches of grainy hatching that meet at different angles, some crossed twice, with the paper showing between the strokes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const patchSize = getParam(options, paramDefs, 'patchSize');
    const strokeGap = getParam(options, paramDefs, 'strokeGap');
    const angleSpread = getParam(options, paramDefs, 'angleSpread');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(forkRand(rand));
    const mood = forkRand(rand);
    const seed = Math.floor(mood() * 4294967296);
    const commonAngle = -0.9 + (mood() - 0.5) * 0.5;
    const visible = fgColors.filter((color) => contrastRatio(bg, color) >= 1.6);
    const colors = visible.length > 0 ? visible : [contrastingColor(bg, fgColors)];

    const unit = Math.min(width, height) / granularity;
    const cell = CELL * patchSize * unit;
    const phaseX = mood() * cell;
    const phaseY = mood() * cell;
    const grain = unit * 0.0042;
    // Bend the whole plane a little, so shared borders stay shared but no edge is ruled.
    const bend = (p: Point): Point => ({
      x: p.x + noise(p.x / (cell * 0.8), p.y / (cell * 0.8)) * cell * 0.075,
      y: p.y + noise(p.y / (cell * 0.8) + 50, p.x / (cell * 0.8)) * cell * 0.075,
    });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const cols = Math.ceil(width / 2 / cell) + 1;
    const rows = Math.ceil(height / 2 / cell) + 1;
    for (let row = -rows - 1; row <= rows; row++) {
      for (let col = -cols - 1; col <= cols; col++) {
        const own = createRandom(hashString(`${seed}:${row}:${col}`));
        // Step through the palette from cell to cell, so neighbours do not share a colour.
        const base = col * 3 + row * 4;
        for (const [index, rect] of cutCell(own, col * cell + phaseX, row * cell + phaseY, cell).entries()) {
          const paint = wrapIndex(base + index, colors.length);
          const turn = own() - 0.5;
          const flip = own() < 0.45;
          const crossed = own() < 0.24;
          const loose = 0.85 + own() * 0.5;
          const strokes = createRandom(Math.floor(own() * 4294967296));
          const margin = -cell * 0.004;
          const corners: Point[] = [];
          const x1 = rect.x + margin;
          const y1 = rect.y + margin;
          const x2 = rect.x + rect.w - margin;
          const y2 = rect.y + rect.h - margin;
          for (let i = 0; i < 5; i++) corners.push({ x: x1 + ((x2 - x1) * i) / 5, y: y1 });
          for (let i = 0; i < 5; i++) corners.push({ x: x2, y: y1 + ((y2 - y1) * i) / 5 });
          for (let i = 0; i < 5; i++) corners.push({ x: x2 - ((x2 - x1) * i) / 5, y: y2 });
          for (let i = 0; i < 5; i++) corners.push({ x: x1, y: y2 - ((y2 - y1) * i) / 5 });
          const outline = corners.map(bend);
          if (outline.every((p) => Math.abs(p.x) > width / 2 + 20 || Math.abs(p.y) > height / 2 + 20)) {
            const holdsMiddle = Math.abs(x1 + x2) < rect.w * 2 && Math.abs(y1 + y2) < rect.h * 2;
            if (!holdsMiddle && Math.min(rect.w, rect.h) < Math.min(width, height) * 0.5) continue;
          }
          const angle = commonAngle + (flip ? Math.PI / 2 : 0) * angleSpread + turn * Math.PI * 0.75 * angleSpread;
          const gap = unit * 0.0145 * strokeGap * loose;
          const stroke = unit * 0.0105 * (0.9 + turn * 0.3);
          // First a light pass with the side of the lead, then the strokes themselves.
          ctx.strokeStyle = lerpColor(colors[paint], bg, 0.62);
          ctx.lineWidth = stroke * 0.8;
          hatch(ctx, noise, strokes, outline, angle + 0.12, gap * 1.35, stroke * 1.6, grain * 1.4);
          ctx.strokeStyle = colors[paint];
          ctx.lineWidth = stroke * 0.42;
          for (let layer = 0; layer < 2; layer++) {
            if (layer === 1 && !crossed) break;
            hatch(ctx, noise, strokes, outline, angle + layer * (0.9 + 0.3 * turn), gap * (layer === 0 ? 1 : 1.7), stroke, grain);
          }
        }
      }
    }
    ctx.restore();
  },
};

/** Fill an outline with parallel strokes that stop roughly, not exactly, at its edge. */
function hatch(ctx: CanvasRenderingContext2D, noise: Noise, rand: Rand, outline: readonly Point[], angle: number, gap: number, stroke: number, grain: number): void {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const turned = outline.map((p) => ({ u: p.x * cos + p.y * sin, v: -p.x * sin + p.y * cos }));
  const low = Math.min(...turned.map((p) => p.v));
  const high = Math.max(...turned.map((p) => p.v));
  ctx.beginPath();
  for (let v = low + gap * 0.5; v < high; v += gap * (0.82 + rand() * 0.36)) {
    const hits: number[] = [];
    for (let i = 0; i < turned.length; i++) {
      const a = turned[i];
      const b = turned[(i + 1) % turned.length];
      if (a.v < v !== b.v < v) hits.push(a.u + ((v - a.v) / (b.v - a.v)) * (b.u - a.u));
    }
    const slips = [rand(), rand(), rand(), rand()];
    if (hits.length < 2) continue;
    const from = Math.min(...hits) + (slips[0] - 0.55) * gap * 1.5;
    const to = Math.max(...hits) + (slips[1] - 0.45) * gap * 1.5;
    const tilt = (slips[2] - 0.5) * gap * 0.5;
    const place = (u: number, w: number) => ({ x: u * cos - w * sin, y: u * sin + w * cos });
    pencilStroke(ctx, noise, place(from, v - tilt), place(to, v + tilt), (slips[3] - 0.2) * gap * 0.9, stroke, grain);
  }
  ctx.stroke();
}
