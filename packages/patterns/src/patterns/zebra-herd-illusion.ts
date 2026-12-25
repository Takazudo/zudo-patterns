import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, pictureTest, withoutColor, type Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripeWidth', label: 'Stripe Width', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'herd', label: 'Herd (loose to packed)', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Height of a zebra's back above its hooves, as a share of the canvas's short side. */
const HEIGHT = 0.62;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const p = (x: number, y: number): Point => ({ x, y });

/** Points on a smooth curve through `knots`, evenly spread over the knots. */
function smooth(knots: readonly Point[], steps = 20): Point[] {
  const last = knots.length - 1;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const at = Math.min(last - 1e-6, (i / steps) * last);
    const k = Math.floor(at);
    const t = at - k;
    const [a, b, c, d] = [knots[Math.max(0, k - 1)], knots[k], knots[k + 1], knots[Math.min(last, k + 2)]];
    const spline = (q: number, r: number, s: number, u: number) =>
      0.5 * (2 * r + (s - q) * t + (2 * q - 5 * r + 4 * s - u) * t * t + (3 * r - q - 3 * s + u) * t * t * t);
    return p(spline(a.x, b.x, c.x, d.x), spline(a.y, b.y, c.y, d.y));
  });
}

/** A body part between two edges that run the same way. Stripes cross from one edge to the other. */
interface Part {
  left: Point[];
  right: Point[];
}

const part = (left: readonly Point[], right: readonly Point[]): Part => ({ left: smooth(left), right: smooth(right) });

function along(edge: readonly Point[], u: number): Point {
  const at = Math.max(0, Math.min(1, u)) * (edge.length - 1);
  const i = Math.min(edge.length - 2, Math.floor(at));
  return p(mix(edge[i].x, edge[i + 1].x, at - i), mix(edge[i].y, edge[i + 1].y, at - i));
}

const place = ({ left, right }: Part, u: number, v: number): Point => {
  const [a, b] = [along(left, u), along(right, u)];
  return p(mix(a.x, b.x, v), mix(a.y, b.y, v));
};

function tracePart(ctx: Ctx, { left, right }: Part) {
  ctx.moveTo(left[0].x, left[0].y);
  for (const { x, y } of left) ctx.lineTo(x, y);
  for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
  ctx.closePath();
}

interface Stripes {
  /** Number of dark bands over the whole part */
  count: number;
  from?: number;
  to?: number;
  /** How far the middle of a band runs ahead, as a share of the part */
  bow?: number;
  /** Dark share of one step at the left edge and at the right edge */
  ink: readonly [number, number];
  /** 0 to 1, moves all bands */
  phase: number;
}

const ACROSS = 8;

function traceStripes(ctx: Ctx, shape: Part, { count, from = 0, to = 1, bow = 0, ink, phase }: Stripes, over: number) {
  const step = 1 / count;
  for (let k = -3; k <= count + 3; k++) {
    const middle = (k + phase) * step;
    if (middle + Math.max(0, bow) + step < from || middle + Math.min(0, bow) - step > to) continue;
    const wide = 1 + 0.2 * Math.sin(k * 2.4 + phase * 9);
    const edge = (sign: number, i: number) => {
      const v = i / ACROSS;
      const lean = bow * 4 * v * (1 - v) + 0.12 * step * Math.sin(v * 5 + k);
      const u = middle + lean + sign * step * 0.5 * wide * mix(ink[0], ink[1], v);
      // Bands reach a little over the edge, or a pale seam would show where dark meets dark.
      const at = Math.max(from, Math.min(to, u));
      const [a, b] = [along(shape.left, at), along(shape.right, at)];
      const past = over / Math.max(over, Math.hypot(b.x - a.x, b.y - a.y));
      return p(mix(a.x, b.x, mix(-past, 1 + past, v)), mix(a.y, b.y, mix(-past, 1 + past, v)));
    };
    for (let i = 0; i <= ACROSS; i++) {
      const { x, y } = edge(-1, i);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    for (let i = ACROSS; i >= 0; i--) {
      const { x, y } = edge(1, i);
      ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
}

interface Coat {
  pale: string;
  dark: string;
  /** Multiplies the number of bands */
  fine: number;
  /** Half a pixel in the zebra's own measure */
  over: number;
}

function drawPart(ctx: Ctx, { pale, dark, fine, over }: Coat, shape: Part, stripes: Stripes) {
  ctx.fillStyle = pale;
  ctx.beginPath();
  tracePart(ctx, shape);
  ctx.fill();
  ctx.fillStyle = dark;
  ctx.beginPath();
  traceStripes(ctx, shape, { ...stripes, count: Math.max(2, stripes.count * fine) }, over);
  ctx.fill();
}

function drawHoof(ctx: Ctx, dark: string, x: number, toe = 0.02) {
  ctx.fillStyle = dark;
  ctx.beginPath();
  ctx.moveTo(x - 0.036, -0.06);
  ctx.lineTo(x + 0.036, -0.06);
  ctx.lineTo(x + 0.044 + toe, 0);
  ctx.lineTo(x - 0.044, 0);
  ctx.fill();
}

/** Ear with its root at the origin, pointing up. */
function drawEar(ctx: Ctx, { pale, dark }: Coat, x: number, y: number, turn: number, wide = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.beginPath();
  ctx.moveTo(-0.028 * wide, 0.02);
  ctx.bezierCurveTo(-0.08 * wide, -0.06, -0.05 * wide, -0.16, 0, -0.2);
  ctx.bezierCurveTo(0.05 * wide, -0.16, 0.08 * wide, -0.06, 0.028 * wide, 0.02);
  ctx.closePath();
  ctx.fillStyle = dark;
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(0, -0.078, 0.026 * wide, 0.058, 0, 0, TAU);
  ctx.fillStyle = pale;
  ctx.fill();
  ctx.restore();
}

function drawEye(ctx: Ctx, { pale, dark }: Coat, x: number, y: number, turn: number) {
  for (const [color, rx, ry, dx, dy] of [
    [pale, 0.056, 0.042, 0, 0],
    [dark, 0.04, 0.03, 0, 0],
    [pale, 0.009, 0.009, 0.012, -0.011],
  ] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x + dx, y + dy, rx, ry, turn, 0, TAU);
    ctx.fill();
  }
}

interface Pose {
  /** Direction of the neck and of the head, in radians */
  neck: number;
  head: number;
  /** Walking phase */
  step: number;
  phase: number;
  tail: number;
  ears: number;
}

/** A zebra from the side that looks to the right: hooves at y = 0, back at y = -1. */
function drawSideZebra(ctx: Ctx, coat: Coat, pose: Pose) {
  const { pale, dark } = coat;
  const { phase } = pose;
  const stride = Math.sin(pose.step) * 0.11;
  const foreleg = (move: number, near: boolean) => {
    const x = near ? 0.34 : 0.43;
    const shape = part(
      [p(x + 0.02, near ? -0.8 : -0.6), p(x - 0.085, -0.52), p(x - 0.05 + move * 0.5, -0.29), p(x - 0.038 + move * 0.9, -0.11), p(x - 0.045 + move, -0.04)],
      [p(x + 0.04, near ? -0.8 : -0.6), p(x + 0.1, -0.52), p(x + 0.052 + move * 0.5, -0.29), p(x + 0.032 + move * 0.9, -0.11), p(x + 0.04 + move, -0.04)],
    );
    drawPart(ctx, coat, shape, { count: 10, ink: [0.52, 0.52], phase: near ? phase : phase + 0.5, bow: -0.04 });
    drawHoof(ctx, dark, x + move);
  };
  const hindleg = (move: number, near: boolean) => {
    const x = near ? 0 : 0.1;
    const shape = part(
      [p(-0.3 + x, -0.99), p(-0.52 + x, -0.91), p(-0.6 + x, -0.7), p(-0.53 + x + move * 0.3, -0.47), p(-0.57 + x + move * 0.7, -0.3), p(-0.53 + x + move * 0.95, -0.12), p(-0.53 + x + move, -0.04)],
      [p(-0.08 + x, -0.95), p(-0.1 + x, -0.74), p(-0.17 + x, -0.55), p(-0.36 + x + move * 0.3, -0.4), p(-0.475 + x + move * 0.7, -0.27), p(-0.46 + x + move * 0.95, -0.12), p(-0.445 + x + move, -0.04)],
    );
    drawPart(ctx, coat, shape, { count: 13, ink: [0.58, 0.48], phase, bow: 0.035 });
    drawHoof(ctx, dark, -0.487 + x + move);
  };

  hindleg(-stride, false);
  foreleg(stride, false);

  const swing = -0.7 - pose.tail * 0.08;
  ctx.strokeStyle = pale;
  ctx.lineWidth = 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.55, -0.86);
  ctx.quadraticCurveTo(-0.69, -0.8, swing, -0.55);
  ctx.stroke();
  ctx.fillStyle = dark;
  ctx.beginPath();
  ctx.moveTo(swing - 0.018, -0.6);
  ctx.bezierCurveTo(swing - 0.07, -0.48, swing - 0.05, -0.38, swing - 0.01, -0.3);
  ctx.bezierCurveTo(swing + 0.05, -0.38, swing + 0.06, -0.5, swing + 0.018, -0.6);
  ctx.fill();

  // Body and neck are one piece, so the bands turn from upright to level without a break. The mane carries them on.
  const [nx, ny] = [Math.cos(pose.neck), Math.sin(pose.neck)];
  const at = (far: number, side: number) => p(0.36 + nx * far - ny * side, -0.87 + ny * far + nx * side);
  const poll = at(0.6, 0);
  const trunk = part(
    [p(-0.34, -0.985), p(-0.1, -0.955), p(0.08, -0.965), p(0.2, -1.03), at(0.24, -0.225), at(0.44, -0.185), at(0.62, -0.15)],
    [p(-0.2, -0.5), p(0.0, -0.455), p(0.2, -0.46), p(0.42, -0.53), p(0.56, -0.7), at(0.4, 0.13), at(0.6, 0.11)],
  );
  drawPart(ctx, coat, trunk, { count: 17, ink: [0.6, 0.38], phase });
  foreleg(-stride, true);
  hindleg(stride, true);

  // The head has its own axes: the crown at (0, 0), the muzzle at (0.45, 0)
  ctx.save();
  ctx.translate(poll.x, poll.y);
  ctx.rotate(pose.head);
  ctx.scale(1.12, 1.12);
  drawEar(ctx, coat, 0.04, -0.075, 0.4 + pose.ears * 0.5);
  const face = part(
    [p(-0.06, -0.08), p(0.06, -0.105), p(0.19, -0.078), p(0.32, -0.052), p(0.41, -0.052), p(0.455, -0.015)],
    [p(-0.06, 0.09), p(0.05, 0.135), p(0.16, 0.108), p(0.27, 0.057), p(0.38, 0.057), p(0.45, 0.03)],
  );
  drawPart(ctx, coat, face, { count: 8.5, ink: [0.46, 0.5], phase: phase + 0.3, bow: -0.09, to: 0.68 });
  ctx.fillStyle = dark;
  ctx.beginPath();
  for (let i = 0; i <= ACROSS; i++) {
    const { x, y } = place(face, 0.72 - 0.05 * Math.sin((i / ACROSS) * Math.PI), i / ACROSS);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  for (const u of [0.8, 0.9, 1]) ctx.lineTo(place(face, u, 1).x, place(face, u, 1).y);
  ctx.quadraticCurveTo(0.475, 0.0, 0.455, -0.015);
  for (const u of [0.95, 0.88, 0.8, 0.72]) ctx.lineTo(place(face, u, 0).x, place(face, u, 0).y);
  ctx.fill();
  ctx.fillStyle = pale;
  ctx.beginPath();
  ctx.ellipse(0.415, -0.012, 0.016, 0.009, -0.6, 0, TAU);
  ctx.fill();
  drawEye(ctx, coat, 0.135, -0.034, 0.1);
  drawEar(ctx, coat, -0.02, -0.07, -0.1 + pose.ears * 0.5);
  ctx.restore();
}

/** A zebra that faces the viewer, to the same measure. */
function drawFrontZebra(ctx: Ctx, coat: Coat, pose: Pose) {
  const { pale, dark } = coat;
  const { phase } = pose;
  for (const side of [-1, 1]) {
    const leg = part(
      [p(side * 0.13 - 0.1, -0.62), p(side * 0.12 - 0.06, -0.32), p(side * 0.11 - 0.042, -0.12), p(side * 0.11 - 0.046, -0.04)],
      [p(side * 0.13 + 0.1, -0.62), p(side * 0.12 + 0.06, -0.32), p(side * 0.11 + 0.042, -0.12), p(side * 0.11 + 0.046, -0.04)],
    );
    drawPart(ctx, coat, leg, { count: 8, ink: [0.52, 0.52], phase: phase + side * 0.2 });
    drawHoof(ctx, dark, side * 0.11, 0);
  }
  const chest = part(
    [p(-0.075, -1.42), p(-0.115, -1.18), p(-0.23, -0.98), p(-0.29, -0.76), p(-0.23, -0.54), p(-0.05, -0.47)],
    [p(0.075, -1.42), p(0.115, -1.18), p(0.23, -0.98), p(0.29, -0.76), p(0.23, -0.54), p(0.05, -0.47)],
  );
  drawPart(ctx, coat, chest, { count: 12, ink: [0.54, 0.54], phase, bow: 0.075 });

  ctx.save();
  ctx.translate(pose.tail * 0.02, -1.46);
  ctx.rotate(pose.tail * 0.12);
  ctx.scale(1.1, 1.1);
  for (const side of [-1, 1]) drawEar(ctx, coat, side * 0.085, -0.045, side * (0.55 + pose.ears * 0.4), 1.15);
  // Mane between the ears
  ctx.fillStyle = dark;
  ctx.beginPath();
  ctx.moveTo(-0.05, -0.03);
  ctx.quadraticCurveTo(-0.055, -0.13, 0, -0.17);
  ctx.quadraticCurveTo(0.055, -0.13, 0.05, -0.03);
  ctx.fill();
  const half = [p(0, -0.09), p(0.085, -0.075), p(0.125, 0.02), p(0.1, 0.15), p(0.068, 0.28), p(0.074, 0.36), p(0.035, 0.425), p(0, 0.43)];
  const faceLine = [...half, ...half.slice(1, -1).reverse().map(({ x, y }) => p(-x, y)), half[0]];
  ctx.beginPath();
  for (const [i, { x, y }] of smooth(faceLine, 56).entries()) {
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = pale;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = dark;
  ctx.beginPath();
  // Long bands run down the forehead and meet over the nose, short ones cross the cheeks.
  for (const side of [-1, 1]) {
    for (const [x, w] of [[0.022, 0.011], [0.055, 0.012]]) {
      ctx.moveTo(side * (x - w), -0.12);
      ctx.quadraticCurveTo(side * (x + 0.018), 0.06, 0, 0.2 + x);
      ctx.quadraticCurveTo(side * (x + 0.045), 0.06, side * (x + w), -0.12);
    }
    for (let i = 0; i < 5; i++) {
      const y = 0.075 + i * 0.044;
      ctx.moveTo(side * 0.15, y - 0.022);
      ctx.quadraticCurveTo(side * 0.07, y + 0.004, side * 0.018, y + 0.066);
      ctx.quadraticCurveTo(side * 0.07, y + 0.036, side * 0.15, y + 0.006);
    }
  }
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-0.12, 0.31);
  ctx.quadraticCurveTo(0, 0.265, 0.12, 0.31);
  ctx.lineTo(0.12, 0.5);
  ctx.lineTo(-0.12, 0.5);
  ctx.fill();
  ctx.fillStyle = pale;
  ctx.beginPath();
  for (const side of [-1, 1]) ctx.ellipse(side * 0.036, 0.355, 0.009, 0.017, side * 0.4, 0, TAU);
  ctx.fill();
  ctx.restore();
  for (const side of [-1, 1]) drawEye(ctx, coat, side * 0.088, 0.04, side * 0.5);
  ctx.restore();
}

interface Feathers {
  body: string;
  wing: string;
  beak: string;
  ink: string;
}

/** A crested bird that stands at the origin and looks to the right, about 1 tall. */
function drawBird(ctx: Ctx, { body, wing, beak, ink }: Feathers, rim: string) {
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-0.95, -0.06);
    ctx.lineTo(-0.36, -0.42);
    ctx.bezierCurveTo(-0.18, -0.66, 0.02, -0.7, 0.06, -0.86);
    ctx.lineTo(-0.16, -1.06);
    ctx.lineTo(0.1, -1.0);
    ctx.lineTo(0.02, -1.17);
    ctx.lineTo(0.22, -1.04);
    ctx.bezierCurveTo(0.42, -1.06, 0.5, -0.88, 0.46, -0.76);
    ctx.bezierCurveTo(0.52, -0.36, 0.32, -0.08, -0.02, -0.1);
    ctx.bezierCurveTo(-0.24, -0.1, -0.36, -0.18, -0.46, -0.2);
    ctx.lineTo(-0.88, 0.06);
    ctx.closePath();
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const legs = () => {
    ctx.beginPath();
    for (const x of [0.02, 0.16]) {
      ctx.moveTo(x, -0.14);
      ctx.lineTo(x + 0.03, 0.02);
    }
    ctx.stroke();
  };
  const bill = () => {
    ctx.beginPath();
    ctx.moveTo(0.44, -0.92);
    ctx.lineTo(0.74, -0.8);
    ctx.lineTo(0.44, -0.77);
    ctx.closePath();
  };
  ctx.strokeStyle = rim;
  ctx.lineWidth = 0.2;
  outline();
  ctx.stroke();
  bill();
  ctx.stroke();
  legs();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.05;
  legs();
  bill();
  ctx.fillStyle = beak;
  ctx.fill();
  outline();
  ctx.fillStyle = body;
  ctx.fill();
  ctx.fillStyle = wing;
  ctx.beginPath();
  ctx.moveTo(-0.62, -0.2);
  ctx.bezierCurveTo(-0.3, -0.5, -0.08, -0.62, 0.14, -0.56);
  ctx.bezierCurveTo(0.24, -0.32, 0.06, -0.2, -0.16, -0.22);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = rim;
  ctx.beginPath();
  ctx.arc(0.3, -0.87, 0.075, 0, TAU);
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.arc(0.31, -0.87, 0.042, 0, TAU);
  ctx.fill();
}

// scheme-mode: semantic — bg and the foreground that stands out most as the two coat colours, the rest for the bird
export const zebraHerdIllusion: PatternGenerator = {
  name: 'zebra-herd-illusion',
  displayName: 'Zebra Herd Illusion',
  description:
    'Zebras stand so close together that their bold stripes run into one another, and heads, ears and legs appear and vanish. One coloured bird rides on a back. Optical illusion, camouflage, safari animals.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const stripeWidth = getParam(options, paramDefs, 'stripeWidth');
    const herd = getParam(options, paramDefs, 'herd');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const ink = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [pale, dark] = night ? [ink, bg] : [bg, ink];
    const vivid = withoutColor(fgColors, ink);

    const unit = Math.min(width, height) / granularity;
    // Zebras shrink more slowly once they get small, and wear fewer bands, so a big herd stays bold.
    const size = HEIGHT * animalSize * Math.hypot(unit, 200);
    const fine = Math.min(1 / stripeWidth, size / 165);
    const rowStep = mix(0.9, 0.5, herd);
    const step = mix(1.4, 0.76, herd);
    const slide = whole();
    const [birdBody, birdWing, birdBeak] = [whole(), whole(), whole()].map((roll) => vivid[Math.floor(roll * vivid.length)]);
    const perchRow = whole() < 0.5 ? 0 : 1;
    const shiftOf = (row: number) => slide + (placeOf(0, row)() - 0.5) * 0.7;
    const perchCol = Math.round(((whole() - 0.5) * 1.6) / step - shiftOf(perchRow));
    const visible = pictureTest(options, { unit: size });
    const rows = Math.ceil(height / size / rowStep / 2) + 3;
    const cols = Math.ceil(width / size / step / 2) + 2;
    const birds: { x: number; y: number; facing: number }[] = [];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(size, size);
    for (let row = -rows; row <= rows; row++) {
      const shift = shiftOf(row);
      for (let col = -cols; col <= cols; col++) {
        const random = placeOf(1, row, col);
        const [dx, dy, flip, neck, head, stride, phase, tail, ears, scale, kind, foal] = Array.from({ length: 12 }, random);
        const x = (col + shift + (dx - 0.5) * 0.3) * step;
        const y = (row + 0.5 + (dy - 0.5) * 0.25) * rowStep + 0.4;
        if (!visible(x, y - 0.75, 1.1)) continue;
        const facing = flip < 0.5 ? -1 : 1;
        const lean = mix(0.45, 1.2, neck);
        const pose: Pose = { neck: -lean, head: mix(0.35, 1.1, head) - (lean - 0.8) * 0.3, step: stride * TAU, phase, tail: tail * 2 - 1, ears: ears - 0.5 };
        const own = mix(0.92, 1.08, scale);
        // One bird in every block of seven by seven animals, and always one near the middle
        const block = (value: number, at: number) => (value - at) % 7 === 0;
        const seat = block(row, perchRow) && block(col, perchCol);
        const front = kind < 0.2 && !seat;
        if (seat) birds.push({ x: x - facing * 0.16 * own, y: y - 0.95 * own, facing });
        const coat: Coat = { pale, dark, fine, over: 0.5 / size };
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(facing * own, own);
        if (front) drawFrontZebra(ctx, coat, pose);
        else drawSideZebra(ctx, coat, pose);
        ctx.restore();
        if (foal < 0.16) {
          ctx.save();
          ctx.translate(x + step * 0.5, y + rowStep * 0.45);
          ctx.scale(-facing * 0.62, 0.62);
          drawSideZebra(ctx, { ...coat, fine: fine * 0.8 }, { ...pose, phase: 1 - phase });
          ctx.restore();
        }
      }
    }
    const feathers = {
      body: birdBody,
      wing: contrastingColor(birdBody, [birdWing, ...vivid, pale], 1.5),
      beak: contrastingColor(birdBody, [birdBeak, ...vivid, dark], 1.4),
      ink: dark,
    };
    for (const { x, y, facing } of birds) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(facing * 0.42, 0.42);
      drawBird(ctx, feathers, pale);
      ctx.restore();
    }
    ctx.restore();
  },
};
