import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'candySize', label: 'Candy Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wrapperMix', label: 'Wrapper Mix (stripes to swirls and dots)', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'twistSize', label: 'Twist Size', min: 0.5, max: 1.5, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Shape = 'ball' | 'barrel' | 'bean' | 'cube';
type Wrapper = 'stripes' | 'swirl' | 'dots' | 'bands' | 'zigzag';

interface Candy {
  shape: Shape;
  wrapper: Wrapper;
  body: string;
  mark: string;
  twist: string;
  fold: string;
  gap: string;
  twistSize: number;
  rand: Rand;
}

/** Half width and half height of the sweet inside the wrapper. */
const BODY: Record<Shape, readonly [number, number]> = {
  ball: [0.5, 0.5],
  barrel: [0.6, 0.36],
  bean: [0.66, 0.42],
  cube: [0.46, 0.42],
};

function traceBody(ctx: Ctx, shape: Shape): void {
  const [w, h] = BODY[shape];
  if (shape === 'ball' || shape === 'bean') {
    ctx.ellipse(0, 0, w, h, 0, 0, TAU);
    return;
  }
  const bulge = shape === 'barrel' ? 0.05 : 0.03;
  const r = shape === 'barrel' ? 0.1 : 0.12;
  ctx.moveTo(-w + r, -h);
  ctx.quadraticCurveTo(0, -h - bulge, w - r, -h);
  ctx.quadraticCurveTo(w, -h, w, -h + r);
  ctx.quadraticCurveTo(w + bulge, 0, w, h - r);
  ctx.quadraticCurveTo(w, h, w - r, h);
  ctx.quadraticCurveTo(0, h + bulge, -w + r, h);
  ctx.quadraticCurveTo(-w, h, -w, h - r);
  ctx.quadraticCurveTo(-w - bulge, 0, -w, -h + r);
  ctx.quadraticCurveTo(-w, -h, -w + r, -h);
  ctx.closePath();
}

/** Pleated paper fan. The pinch is at x = 0 and the fan opens towards +x. */
function drawTwist(ctx: Ctx, candy: Candy): void {
  const random = forkRand(candy.rand);
  const pleats = 5;
  const reach = 0.56 * candy.twistSize;
  const spread = 0.62 + random() * 0.14;
  const lean = (random() - 0.5) * 0.3;
  // Ridges and valleys of the cut edge.
  const edge: [number, number][] = [];
  for (let i = 0; i <= pleats * 2; i++) {
    const angle = lean + ((i / (pleats * 2)) * 2 - 1) * spread;
    const r = reach * (i % 2 === 0 ? 1.04 + random() * 0.1 : 0.84 + random() * 0.05);
    edge.push([Math.cos(angle) * r, Math.sin(angle) * r]);
  }
  const neck = 0.075;
  const at = (i: number): [number, number] => [0.03, ((i / (pleats * 2)) * 2 - 1) * neck];

  const fan = () => {
    ctx.beginPath();
    ctx.moveTo(-0.12, -neck * 1.5);
    ctx.quadraticCurveTo(0, -neck * 0.7, edge[0][0], edge[0][1]);
    for (const [x, y] of edge.slice(1)) ctx.lineTo(x, y);
    ctx.quadraticCurveTo(0, neck * 0.7, -0.12, neck * 1.5);
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  fan();
  ctx.strokeStyle = candy.gap;
  ctx.lineWidth = 0.09;
  ctx.stroke();
  ctx.fillStyle = candy.twist;
  ctx.strokeStyle = candy.twist;
  ctx.lineWidth = 0.025;
  ctx.fill();
  ctx.stroke();
  // Every second facet lies in shade: a wedge from the pinch to the edge.
  ctx.fillStyle = candy.fold;
  ctx.beginPath();
  for (let i = 1; i < pleats * 2; i += 2) {
    const [x, y] = edge[i];
    const [nx, ny] = edge[i + 1];
    ctx.moveTo(...at(i));
    ctx.lineTo(x, y);
    ctx.lineTo(x + (nx - x) * 0.62, y + (ny - y) * 0.62);
    ctx.closePath();
  }
  ctx.fill();
  // Pinch lines.
  ctx.strokeStyle = candy.fold;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  for (const y of [-0.045, 0.045]) {
    ctx.moveTo(-0.05, y * 1.2);
    ctx.lineTo(0.05, y * 0.6);
  }
  ctx.stroke();
}

function drawWrapper(ctx: Ctx, candy: Candy): void {
  const random = forkRand(candy.rand);
  const [w, h] = BODY[candy.shape];
  ctx.fillStyle = candy.mark;
  ctx.strokeStyle = candy.mark;
  ctx.beginPath();
  if (candy.wrapper === 'stripes') {
    const step = 0.27;
    for (let x = -1.4 + random() * step; x < 1.4; x += step) {
      ctx.moveTo(x, -0.7);
      ctx.lineTo(x + step * 0.5, -0.7);
      ctx.quadraticCurveTo(x + 0.42 + step * 0.5, 0, x + 0.5 + step * 0.5, 0.7);
      ctx.lineTo(x + 0.5, 0.7);
      ctx.quadraticCurveTo(x + 0.42, 0, x, -0.7);
    }
    ctx.fill();
  } else if (candy.wrapper === 'swirl') {
    const arms = 6;
    const turn = random() * TAU;
    const bend = random() < 0.5 ? 1.1 : -1.1;
    const far = 0.95;
    for (let i = 0; i < arms; i++) {
      const a = turn + (i / arms) * TAU;
      const b = a + (TAU / arms) * 0.5;
      const mid = far * 0.5;
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(Math.cos(a) * mid, Math.sin(a) * mid, Math.cos(a + bend) * far, Math.sin(a + bend) * far);
      ctx.lineTo(Math.cos(b + bend) * far, Math.sin(b + bend) * far);
      ctx.quadraticCurveTo(Math.cos(b) * mid, Math.sin(b) * mid, 0, 0);
    }
    ctx.fill();
  } else if (candy.wrapper === 'dots') {
    const step = 0.27;
    const offsetX = random() * step;
    for (let row = -3; row <= 3; row++) {
      for (let x = -0.95 + offsetX + (row % 2 === 0 ? 0 : step / 2); x < 1; x += step) {
        ctx.moveTo(x + 0.07, row * 0.22);
        ctx.arc(x, row * 0.22, 0.07, 0, TAU);
      }
    }
    ctx.fill();
  } else if (candy.wrapper === 'bands') {
    // Label band across the middle with a small star.
    ctx.rect(-w * 0.46, -1, w * 0.92, 2);
    ctx.rect(-w * 0.72, -1, w * 0.12, 2);
    ctx.rect(w * 0.6, -1, w * 0.12, 2);
    ctx.fill();
    ctx.fillStyle = candy.body;
    ctx.beginPath();
    const r = Math.min(w * 0.36, h * 0.6);
    for (let i = 0; i < 10; i++) {
      const angle = -Math.PI / 2 + (i / 10) * TAU;
      const d = i % 2 === 0 ? r : r * 0.48;
      ctx.lineTo(Math.cos(angle) * d, Math.sin(angle) * d);
    }
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.lineWidth = 0.085;
    ctx.lineJoin = 'miter';
    for (let row = -2; row <= 2; row++) {
      for (let i = 0; i <= 10; i++) ctx.lineTo(-1 + i * 0.2, row * 0.24 + (i % 2 === 0 ? -0.07 : 0.07));
      ctx.moveTo(-1, (row + 1) * 0.24 - 0.07);
    }
    ctx.stroke();
  }
}

/** Units: the sweet is about 1 wide, and 2 wide with both twists. */
function drawCandy(ctx: Ctx, candy: Candy): void {
  const [w] = BODY[candy.shape];
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(side, 1);
    ctx.translate(w + 0.07, 0);
    drawTwist(ctx, candy);
    ctx.restore();
  }
  ctx.beginPath();
  traceBody(ctx, candy.shape);
  ctx.strokeStyle = candy.gap;
  ctx.lineWidth = 0.1;
  ctx.stroke();
  ctx.fillStyle = candy.body;
  ctx.fill();
  ctx.save();
  ctx.clip();
  drawWrapper(ctx, candy);
  if (candy.mark === candy.gap) {
    // Marks in the background colour must not open the outline.
    ctx.beginPath();
    traceBody(ctx, candy.shape);
    ctx.strokeStyle = candy.body;
    ctx.lineWidth = 0.09;
    ctx.stroke();
  }
  // Gathers where the paper is pulled into the twists.
  ctx.strokeStyle = candy.gap;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.028;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    for (const y of [-0.13, 0, 0.13]) {
      ctx.moveTo(side * w * 1.02, y * 0.6);
      ctx.lineTo(side * (w - 0.15), y * 1.3);
    }
  }
  ctx.stroke();
  ctx.restore();
  // Shine.
  const [, h] = BODY[candy.shape];
  ctx.strokeStyle = candy.gap;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.055;
  ctx.beginPath();
  if (candy.shape === 'ball' || candy.shape === 'bean') {
    ctx.ellipse(0, 0, w * 0.74, h * 0.74, 0, -2.5, -1.85);
  } else {
    ctx.moveTo(-w * 0.62, -h * 0.66);
    ctx.lineTo(-w * 0.2, -h * 0.7);
  }
  ctx.stroke();
}

// scheme-mode: semantic — bg + all fgColors from palette
export const wrappedCandyToss: PatternGenerator = {
  name: 'wrapped-candy-toss',
  displayName: 'Wrapped Candy Toss',
  description:
    'Tossed twist-wrapped sweets in striped, dotted, swirled and starred papers with pleated ends: round bonbons, toffee barrels and caramels. Candy shop, party, birthday.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const candySize = getParam(options, paramDefs, 'candySize');
    const wrapperMix = getParam(options, paramDefs, 'wrapperMix');
    const twistSize = getParam(options, paramDefs, 'twistSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.004,
      tiers: [
        { radius: 0.185, jitter: 0.14 },
        { radius: 0.112, jitter: 0.14 },
        { radius: 0.066, jitter: 0.16 },
        { radius: 0.012, jitter: 0.35, fill: 0.17 },
      ],
    });
    for (const item of items) {
      const random = item.rand;
      const body = fgColors[Math.floor(random() * fgColors.length)];
      const others = fgColors.filter((color) => color !== body);
      const start = Math.floor(random() * Math.max(1, others.length));
      const mixed = [...others.slice(start), ...others.slice(0, start)];
      const shapePick = random();
      const mixPick = random();
      const wrapperPick = random();
      const paleMark = random() < 0.5;
      const twistInMark = random() < 0.5;

      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.rotate(item.rotation);
      if (item.tier === 3) {
        // Sugar sprinkles.
        ctx.strokeStyle = body;
        ctx.lineCap = 'round';
        ctx.lineWidth = item.r * 0.7;
        ctx.beginPath();
        ctx.moveTo(-item.r * 0.7, 0);
        ctx.lineTo(item.r * 0.7, 0);
        ctx.stroke();
        ctx.restore();
        continue;
      }
      const shapes: Shape[] = ['ball', 'barrel', 'ball', 'bean', 'cube'];
      const shape = shapes[Math.floor(shapePick * shapes.length)];
      const fancy: Wrapper[] = shape === 'ball' ? ['swirl', 'swirl', 'dots', 'bands'] : ['dots', 'zigzag', 'bands', 'dots'];
      const wrapper: Wrapper = mixPick < wrapperMix ? fancy[Math.floor(wrapperPick * fancy.length)] : 'stripes';
      const mark = contrastingColor(body, paleMark ? [bg, ...mixed] : [...mixed, bg], 1.6);
      const twist = twistInMark && mark !== bg ? mark : body;
      const size = item.r * 0.86 * candySize;
      ctx.scale(size, size);
      drawCandy(ctx, {
        shape,
        wrapper,
        body,
        mark,
        twist,
        fold: contrastingColor(twist, twist === mark ? [body, bg] : [mark, bg], 1.6),
        gap: bg,
        twistSize,
        rand: forkRand(random),
      });
      ctx.restore();
    }
  },
};
