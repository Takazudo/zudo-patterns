import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import {
  blobPoints,
  contrastingColor,
  forkRand,
  type Rand,
  tossLayout,
  traceClosedPath,
  withoutColor,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sliceSize', label: 'Slice Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'segmentCount', label: 'Segments', min: 6, max: 13, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'wedgeRatio', label: 'Halves and Wedges', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Fruit {
  peel: string;
  flesh: string;
  pith: string;
  /** Pale lines inside the flesh. */
  sac: string;
  pip: string;
  leaf: string;
  bg: string;
  segments: number;
  rand: Rand;
}

/** The palette colour closest to leaf green, so greenery reads as greenery where the palette allows it. */
function greenest(colors: readonly string[]): string {
  const distance = (color: string) => {
    const { h, s } = rgbToHsl(...hexToRgb(color));
    return Math.abs(h - 125) + (s < 15 ? 180 : 0);
  };
  return colors.reduce((best, color) => (distance(color) < distance(best) ? color : best));
}

/** One segment between two angles: rounded corners, a slightly bulging outer edge, juice sacs and maybe a pip. */
function drawSegment(ctx: Ctx, fruit: Fruit, from: number, to: number, outer: number, inner: number): void {
  const random = forkRand(fruit.rand);
  const middle = (from + to) / 2;
  const half = (to - from) / 2;
  const reach = outer * (0.95 + random() * 0.05);
  const round = 0.05;
  const at = (angle: number, r: number): [number, number] => [Math.cos(angle) * r, Math.sin(angle) * r];
  const pad = 0.02 + round / 2;
  // Inset both sides by a constant width, so the membranes stay even from core to rim.
  const side = (sign: number, r: number): [number, number] => {
    const [x, y] = at(middle + sign * half, r);
    return [x + Math.sin(middle + sign * half) * sign * pad, y - Math.cos(middle + sign * half) * sign * pad];
  };
  const start = Math.max(inner, (pad * 1.15) / Math.sin(Math.min(Math.PI / 2, half)));
  ctx.beginPath();
  ctx.moveTo(...at(middle, start));
  ctx.lineTo(...side(-1, reach * 0.9));
  ctx.quadraticCurveTo(...side(-0.86, reach * 1.0), ...at(middle - half * 0.4, reach));
  ctx.quadraticCurveTo(...at(middle, reach * 1.02), ...at(middle + half * 0.4, reach));
  ctx.quadraticCurveTo(...side(0.86, reach * 1.0), ...side(1, reach * 0.9));
  ctx.closePath();
  ctx.fillStyle = fruit.flesh;
  ctx.strokeStyle = fruit.flesh;
  ctx.lineWidth = round;
  ctx.lineJoin = 'round';
  ctx.fill();
  ctx.stroke();

  ctx.strokeStyle = fruit.sac;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.026;
  ctx.beginPath();
  for (let i = 0; i < 5; i++) {
    const across = (random() * 2 - 1) * 0.58;
    const near = 0.5 + random() * 0.28;
    const angle = middle + across * half;
    ctx.moveTo(...at(angle, reach * near));
    ctx.lineTo(...at(angle, reach * Math.min(0.92, near + 0.09 + random() * 0.12)));
  }
  ctx.stroke();

  if (random() < 0.4) {
    const [x, y] = at(middle, start + 0.17);
    drawPip(ctx, x, y, middle + Math.PI, 0.085, fruit.pip);
  }
}

/** Teardrop seed pointing along `angle`. */
function drawPip(ctx: Ctx, x: number, y: number, angle: number, size: number, color: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(size, size);
  ctx.beginPath();
  ctx.moveTo(1.25, 0);
  ctx.bezierCurveTo(0.6, -0.2, 0.3, -0.62, -0.3, -0.6);
  ctx.bezierCurveTo(-1.05, -0.55, -1.05, 0.55, -0.3, 0.6);
  ctx.bezierCurveTo(0.3, 0.62, 0.6, 0.2, 1.25, 0);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

/** Angles of the membranes. Real segments are never quite equal. */
function membranes(rand: Rand, count: number, from: number, sweep: number): number[] {
  const random = forkRand(rand);
  const widths = Array.from({ length: count }, () => 0.75 + random() * 0.5);
  const total = widths.reduce((sum, width) => sum + width, 0);
  let angle = from;
  return [from, ...widths.map((width) => (angle += (width / total) * sweep))];
}

function drawSlice(ctx: Ctx, fruit: Fruit): void {
  ctx.fillStyle = fruit.peel;
  ctx.beginPath();
  traceClosedPath(ctx, blobPoints(fruit.rand, { x: 0, y: 0, rx: 1, points: 11, irregularity: 0.03 }));
  ctx.fill();
  ctx.fillStyle = fruit.pith;
  ctx.beginPath();
  traceClosedPath(ctx, blobPoints(fruit.rand, { x: 0, y: 0, rx: 0.88, points: 9, irregularity: 0.03 }));
  ctx.fill();
  const lines = membranes(fruit.rand, fruit.segments, 0, TAU);
  for (let i = 0; i < fruit.segments; i++) drawSegment(ctx, fruit, lines[i], lines[i + 1], 0.75, 0.1);
}

/** Half a slice: a half moon with its cut edge on top. */
function drawHalfMoon(ctx: Ctx, fruit: Fruit): void {
  ctx.translate(0, -0.42);
  const moon = (r: number, top: number) => {
    ctx.beginPath();
    ctx.moveTo(-r, top);
    ctx.bezierCurveTo(-r * 1.02, r * 0.58, -r * 0.56, r * 1.02, 0, r * 1.01);
    ctx.bezierCurveTo(r * 0.56, r * 1.02, r * 1.02, r * 0.58, r, top);
    ctx.quadraticCurveTo(0, top - 0.05, -r, top);
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  ctx.fillStyle = fruit.peel;
  ctx.strokeStyle = fruit.peel;
  ctx.lineWidth = 0.05;
  moon(1.05, 0);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = fruit.pith;
  moon(0.93, -0.005);
  ctx.fill();
  const count = Math.max(3, Math.round(fruit.segments / 2));
  const lines = membranes(fruit.rand, count, 0.03, Math.PI - 0.06);
  for (let i = 0; i < count; i++) drawSegment(ctx, fruit, lines[i], lines[i + 1], 0.8, 0.09);
}

/** Wedge: a quarter of a slice, with its tip up and peel along the bottom. */
function drawWedge(ctx: Ctx, fruit: Fruit): void {
  const count = Math.max(2, Math.round(fruit.segments / 4));
  const spread = Math.PI * 0.29;
  ctx.scale(0.88, 0.88);
  ctx.translate(0, -0.86);
  const sector = (r: number, tip: number, side: number) => {
    const left = Math.PI / 2 + side;
    const right = Math.PI / 2 - side;
    ctx.beginPath();
    ctx.moveTo(0, tip);
    ctx.lineTo(Math.cos(right) * r, Math.sin(right) * r);
    ctx.arc(0, 0, r, right, left);
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  ctx.fillStyle = fruit.peel;
  ctx.strokeStyle = fruit.peel;
  ctx.lineWidth = 0.05;
  sector(1.55, -0.02, spread);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = fruit.pith;
  sector(1.4, 0.03, spread - 0.004);
  ctx.fill();
  const lines = membranes(fruit.rand, count, Math.PI / 2 - spread + 0.03, spread * 2 - 0.06);
  for (let i = 0; i < count; i++) drawSegment(ctx, fruit, lines[i], lines[i + 1], 1.24, 0.1);
}

function drawLeaf(ctx: Ctx, color: string, vein: string, length: number): void {
  ctx.save();
  ctx.scale(length, length);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-1, 0.04);
  ctx.bezierCurveTo(-0.55, -0.6, 0.35, -0.62, 1, -0.08);
  ctx.bezierCurveTo(0.4, 0.5, -0.5, 0.56, -1, 0.04);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = vein;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.055;
  ctx.beginPath();
  ctx.moveTo(-0.92, 0.03);
  ctx.quadraticCurveTo(0, -0.06, 0.74, -0.07);
  for (const x of [-0.42, 0, 0.38]) {
    ctx.moveTo(x, -0.03);
    ctx.lineTo(x + 0.2, -0.25);
    ctx.moveTo(x, -0.03);
    ctx.lineTo(x + 0.2, 0.17);
  }
  ctx.stroke();
  ctx.restore();
}

/** Whole fruit with a dimpled skin, a stalk end and one leaf. */
function drawWhole(ctx: Ctx, fruit: Fruit): void {
  const random = forkRand(fruit.rand);
  ctx.fillStyle = fruit.peel;
  ctx.beginPath();
  traceClosedPath(ctx, blobPoints(fruit.rand, { x: 0, y: 0.1, rx: 0.88, ry: 0.84, points: 9, irregularity: 0.04 }));
  ctx.fill();
  ctx.fillStyle = fruit.sac;
  ctx.beginPath();
  for (let i = 0; i < 16; i++) {
    const angle = i * 2.4 + random() * 0.3;
    const r = 0.17 * Math.sqrt(i + 1);
    const x = Math.cos(angle) * r;
    const y = 0.16 + Math.sin(angle) * r;
    if (y < -0.35) continue;
    ctx.moveTo(x + 0.028, y);
    ctx.arc(x, y, 0.028, 0, TAU);
  }
  ctx.fill();
  ctx.save();
  ctx.translate(0.42, -0.72);
  ctx.rotate(-0.3);
  ctx.lineWidth = 0.1;
  drawLeaf(ctx, fruit.leaf, fruit.bg, 0.47);
  ctx.restore();
  ctx.strokeStyle = contrastingColor(fruit.peel, [fruit.bg, fruit.leaf]);
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.07;
  ctx.beginPath();
  for (let i = 0; i < 5; i++) {
    const angle = -Math.PI / 2 + (i / 5) * TAU;
    ctx.moveTo(-0.08, -0.5);
    ctx.lineTo(-0.08 + Math.cos(angle) * 0.12, -0.5 + Math.sin(angle) * 0.09);
  }
  ctx.stroke();
}

// scheme-mode: semantic — bg + all fgColors from palette
export const citrusSliceToss: PatternGenerator = {
  name: 'citrus-slice-toss',
  displayName: 'Citrus Slice Toss',
  description:
    'Tossed orange, lemon and grapefruit slices, half moons and wedges with juicy segments, white pith and pips, plus whole fruit and leaves. Fresh summer fruit print.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const sliceSize = getParam(options, paramDefs, 'sliceSize');
    const segmentCount = getParam(options, paramDefs, 'segmentCount');
    const wedgeRatio = getParam(options, paramDefs, 'wedgeRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    // One palette colour is kept for leaves, so greenery reads as one plant.
    const leafColor = greenest(fgColors);
    const fruitColors = withoutColor(fgColors, leafColor);

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.18, jitter: 0.18 },
        { radius: 0.105, jitter: 0.15 },
        { radius: 0.055, jitter: 0.2 },
        { radius: 0.014, jitter: 0.25, fill: 0.16 },
      ],
    });

    for (const item of items) {
      const random = item.rand;
      const colorPick = random();
      const kindPick = random();
      const shapePick = random();
      const fleshPick = random();
      const extra = Math.floor(random() * 3) - 1;
      const fruitRand = forkRand(random);
      const peel = fruitColors[Math.floor(colorPick * fruitColors.length)];
      const pith = bg;
      const inside = fleshPick < 0.35 ? fruitColors[Math.floor(colorPick * 7919) % fruitColors.length] : peel;
      const flesh = contrastingColor(pith, [inside, ...fgColors], 1.4);
      const sac = lerpColor(flesh, bg, 0.55);

      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.rotate(item.rotation);
      const size = item.r * sliceSize;
      if (item.tier === 3) {
        drawPip(ctx, 0, 0, 0, size, peel);
      } else if (item.tier === 2 && shapePick < 0.62) {
        drawLeaf(ctx, leafColor, bg, size * 1.05);
      } else {
        ctx.scale(size, size);
        const fruit: Fruit = {
          peel,
          flesh,
          pith,
          sac,
          pip: contrastingColor(flesh, [bg, ...fgColors], 1.6),
          leaf: contrastingColor(bg, [leafColor, ...fgColors], 1.3),
          bg,
          segments: Math.max(5, segmentCount + extra),
          rand: fruitRand,
        };
        if (kindPick < wedgeRatio) {
          if (shapePick < 0.55) drawHalfMoon(ctx, fruit);
          else drawWedge(ctx, fruit);
        } else if (item.tier > 0 && shapePick > 0.8) {
          drawWhole(ctx, fruit);
        } else {
          drawSlice(ctx, fruit);
        }
      }
      ctx.restore();
    }
  },
};
