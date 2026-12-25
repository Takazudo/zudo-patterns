import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createRandom, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, contrastingColor, traceClosedPath, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lobes', label: 'Lobes', min: 3, max: 9, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'panelMix', label: 'Panel Mix', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.9 }),
];

const TAU = Math.PI * 2;
/** Panel pitch as a share of the canvas's short side. */
const COLUMN = 0.56;
const ROW = 0.72;

interface Panel {
  corners: Point[];
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  ink: string;
  rand: Rand;
}

function placeRandom(seed: number, a: number, b: number): Rand {
  const random = createRandom((seed ^ Math.imul(a + 4099, 0x9e3779b1) ^ Math.imul(b + 8209, 0x85ebca6b)) | 0);
  random();
  return random;
}

/** One scissor-cut finger: a bent club whose edge is a chain of short straight snips. */
function finger(ctx: CanvasRenderingContext2D, from: Point, angle: number, length: number, width: number, bend: number) {
  const left: Point[] = [];
  const right: Point[] = [];
  const steps = 5;
  let { x, y } = from;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const heading = angle + bend * t;
    const half = width * (0.34 + 0.3 * Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.62));
    left.push({ x: x + Math.sin(heading - Math.PI / 2) * half, y: y - Math.cos(heading - Math.PI / 2) * half });
    right.push({ x: x + Math.sin(heading + Math.PI / 2) * half, y: y - Math.cos(heading + Math.PI / 2) * half });
    if (i < steps) {
      x += (Math.sin(heading) * length) / steps;
      y -= (Math.cos(heading) * length) / steps;
    }
  }
  const tip = angle + bend;
  const cap = [-0.95, -0.25, 0.45, 1.05].map((offset) => ({
    x: x + Math.sin(tip + offset) * width * 0.6,
    y: y - Math.cos(tip + offset) * width * 0.6,
  }));
  ctx.beginPath();
  traceClosedPath(ctx, [...left, ...cap, ...right.reverse()], false);
  ctx.fill();
}

/** A fern-like cutout from (0, 1) up to (0, -1). `alternate` staggers the two sides. */
function drawFrond(ctx: CanvasRenderingContext2D, random: Rand, lobes: number, aspect: number, alternate: boolean) {
  const lean = (random() - 0.5) * 0.5;
  const spine = (t: number): Point => ({ x: Math.sin(t * Math.PI) * lean * 0.45, y: 1 - t * 1.72 });
  const width = Math.min(0.32, 0.92 / lobes) * (alternate ? 1.05 : 1);
  const edge = [0, 0.25, 0.5, 0.75, 1].map((t) => ({ ...spine(t), half: 0.085 - t * 0.04 }));
  ctx.beginPath();
  traceClosedPath(
    ctx,
    [
      ...edge.map((p) => ({ x: p.x - p.half, y: p.y })),
      ...edge.reverse().map((p) => ({ x: p.x + p.half, y: p.y })),
    ],
    false,
  );
  ctx.fill();
  for (let i = 0; i < lobes; i++) {
    for (const side of [-1, 1]) {
      const shift = alternate && side > 0 ? 0.5 : 0;
      const t = 0.17 + ((i + shift) / lobes) * 0.78;
      const reach = Math.sin(Math.PI * Math.min(0.97, 0.2 + t * 0.74)) * aspect * (0.72 + random() * 0.26);
      finger(ctx, spine(t), side * (1.05 - t * 0.55), reach, width * (0.8 + random() * 0.25), side * -(0.15 + random() * 0.4));
    }
  }
  finger(ctx, spine(0.9), (random() - 0.5) * 0.4, 0.14, width * 0.95, 0);
}

/** A leaning trunk with bent clubs left and right in turn, like seaweed. */
function drawSeaweed(ctx: CanvasRenderingContext2D, random: Rand, lobes: number, aspect: number) {
  const curve = (random() < 0.5 ? -1 : 1) * (0.35 + random() * 0.3);
  const first = random() < 0.5 ? -1 : 1;
  const width = Math.min(0.34, 1.4 / lobes) * (0.55 + aspect * 0.45);
  const trunk = (t: number): Point => ({ x: Math.sin(t * Math.PI * 1.5) * curve * 0.28, y: 0.98 - t * 1.75 });
  const outline = Array.from({ length: 9 }, (_, i) => ({ ...trunk(i / 8), half: 0.09 + 0.03 * Math.sin(i * 1.7) }));
  ctx.beginPath();
  traceClosedPath(
    ctx,
    [
      ...outline.map((p) => ({ x: p.x - p.half, y: p.y })),
      ...outline.reverse().map((p) => ({ x: p.x + p.half, y: p.y })),
    ],
    false,
  );
  ctx.fill();
  for (let i = 0; i < lobes; i++) {
    const side = i % 2 ? -first : first;
    const t = 0.2 + (i / lobes) * 0.7;
    const reach = aspect * (0.95 - t * 0.35) * (0.85 + random() * 0.25);
    finger(ctx, trunk(t), side * (1.15 - t * 0.35), reach, width * (0.85 + random() * 0.3), side * -(0.7 + random() * 0.4));
  }
  finger(ctx, trunk(0.88), -curve * 0.6, 0.16, width * 1.05, 0);
}

/** A rounded star with a hole snipped out of it. */
function drawLobedBlob(ctx: CanvasRenderingContext2D, random: Rand, lobes: number, aspect: number, hole: string) {
  const count = lobes + 1;
  const turn = random() * TAU;
  const perLobe = 7;
  const outline = (scale: number, depth: number) =>
    Array.from({ length: count * perLobe }, (_, i) => {
      const phase = (i / perLobe) * TAU;
      const radius = scale * (1 - depth + depth * Math.sqrt(0.5 + 0.5 * Math.cos(phase)));
      const angle = turn + (i / (count * perLobe)) * TAU;
      return { x: Math.cos(angle) * radius * Math.min(1, aspect * 1.02), y: Math.sin(angle) * radius * 0.92 };
    });
  ctx.beginPath();
  traceClosedPath(ctx, outline(1, 0.5), false);
  ctx.fill();
  ctx.fillStyle = hole;
  ctx.beginPath();
  traceClosedPath(ctx, blobPoints(random, { x: 0.02, y: -0.03, rx: 0.2, ry: 0.27, points: 7, irregularity: 0.18 }), false);
  ctx.fill();
}

// scheme-mode: semantic — bg and all foregrounds as paper panels, each cutout picked to stand out from its panel
export const organicCutoutFronds: PatternGenerator = {
  name: 'organic-cutout-fronds',
  displayName: 'Organic Cutout Fronds',
  description:
    'Large scissor-cut paper fronds, seaweed and lobed blobs with snipped edges, pasted on uneven colour panels like a cut-paper collage',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const lobes = getParam(options, paramDefs, 'lobes');
    const panelMix = getParam(options, paramDefs, 'panelMix');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const seed = Math.floor(rand() * 4294967296);

    const unit = Math.min(width, height) / granularity;
    const drift = placeRandom(seed, -99, -99);
    const originX = width / 2 + (drift() - 0.5) * COLUMN * unit;
    const originY = height / 2 + (drift() - 0.5) * ROW * unit;
    const cols = Math.ceil(width / 2 / unit / COLUMN) + 2;
    const rows = Math.ceil(height / 2 / unit / ROW) + 2;

    const panels: Panel[] = [];
    for (let col = -cols; col <= cols; col++) {
      const phase = placeRandom(seed, col, 5000)() * ROW;
      const edgeX = (c: number, r: number) => (c + (placeRandom(seed, c, 6000)() - 0.5) * 0.42) * COLUMN + (placeRandom(seed, c, r + 7000)() - 0.5) * 0.035;
      const edgeY = (r: number, side: number) =>
        phase + (r + (placeRandom(seed, col, r + 9000)() - 0.5) * 0.5) * ROW + (placeRandom(seed, col * 2 + side, r + 11000)() - 0.5) * 0.05;
      for (let row = -rows - 1; row <= rows; row++) {
        const random = placeRandom(seed, col, row);
        const inset = 0.006;
        const split = random();
        const cut = 0.36 + random() * 0.28;
        const pieces = split < 0.3 ? [[0, cut], [cut, 1]] : [[0, 1]];
        for (const [from, to] of pieces) {
          const at = (side: number, t: number): Point => ({
            x: originX + unit * (edgeX(col + side, row + (t > 0.5 ? 1 : 0)) + (side ? -inset : inset)),
            y:
              originY +
              unit * (edgeY(row, side) * (1 - t) + edgeY(row + 1, side) * t + (t === from ? inset : -inset)),
          });
          const corners = [at(0, from), at(1, from), at(1, to), at(0, to)];
          const pasted = random() < panelMix;
          const pick = Math.floor(random() * 2) + (from > 0 ? 1 : 0);
          const paper = fgColors[(((col * 3 + row * 2 + pick) % fgColors.length) + fgColors.length) % fgColors.length];
          const color = pasted ? paper : bg;
          const start = Math.floor(random() * fgColors.length);
          const order = [...fgColors.slice(start), ...fgColors.slice(0, start)];
          panels.push({
            corners,
            x: (corners[0].x + corners[1].x + corners[2].x + corners[3].x) / 4,
            y: (corners[0].y + corners[1].y + corners[2].y + corners[3].y) / 4,
            w: (corners[1].x + corners[2].x - corners[0].x - corners[3].x) / 2,
            h: (corners[2].y + corners[3].y - corners[0].y - corners[1].y) / 2,
            color,
            ink: contrastingColor(color, [...order, bg], 2.1),
            rand: createRandom(Math.floor(random() * 4294967296)),
          });
        }
      }
    }

    for (const panel of panels) {
      ctx.fillStyle = panel.color;
      ctx.beginPath();
      traceClosedPath(ctx, panel.corners, false);
      ctx.fill();
    }

    for (const { corners, x, y, w, h, color, ink, rand: random } of panels) {
      const reach = Math.max(w, h) + unit * 0.2;
      if (x + reach < 0 || x - reach > width || y + reach < 0 || y - reach > height) continue;
      const kind = random();
      const flip = random() < 0.35;
      const tilt = (random() - 0.5) * 0.3;
      const lying = w > h * 1.15;
      const long = (lying ? w : h) * 0.45 * shapeSize;
      const aspect = Math.max(0.32, Math.min(1, (lying ? h : w) / (lying ? w : h)));

      ctx.save();
      ctx.beginPath();
      traceClosedPath(ctx, corners, false);
      ctx.clip();
      ctx.translate(x, y);
      ctx.fillStyle = ink;
      // Snippets in two opposite corners, drawn first so the big shape lies on top.
      for (const side of [-1, 1]) {
        const size = Math.min(w, h) * (0.045 + random() * 0.04);
        const points = blobPoints(random, {
          x: side * w * 0.39,
          y: side * (flip ? -1 : 1) * h * 0.41,
          rx: size,
          ry: size * (0.6 + random() * 0.8),
          points: 7,
          irregularity: 0.22,
        });
        ctx.beginPath();
        traceClosedPath(ctx, points, false);
        ctx.fill();
      }
      ctx.rotate(tilt + (lying ? Math.PI / 2 : 0) + (flip ? Math.PI : 0));
      ctx.scale(long, long);
      if (kind < 0.36) drawFrond(ctx, random, lobes, aspect, false);
      else if (kind < 0.6) drawFrond(ctx, random, Math.max(3, lobes - 1), aspect, true);
      else if (kind < 0.82) drawSeaweed(ctx, random, lobes, aspect);
      else drawLobedBlob(ctx, random, lobes, aspect, color);
      ctx.restore();
    }
  },
};
