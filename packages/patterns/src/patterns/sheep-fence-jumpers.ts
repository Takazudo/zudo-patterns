import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createRandom, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sheepSize', label: 'Sheep Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'curls', label: 'Curls (loose to tight)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'jumpers', label: 'Jumpers', min: 2, max: 5, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** A pen for things drawn about their own origin. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.018,
  ) {}
  /** A filled shape with a dark rim of its own colour. */
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2 * Math.max(rim, 0.7 / this.pixel);
    ctx.strokeStyle = lerpColor(color, this.ink, 0.74);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, trace: (ctx: Ctx) => void) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx);
    this.ctx.fill();
  }
  patch(color: string, points: readonly Dot[]) {
    this.flat(color, (ctx) => through(ctx, points, true));
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.flat(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU));
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim: legs, arms, tails. */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(lerpColor(color, this.ink, 0.74), width + 2 * Math.max(this.rim, 0.7 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
}

interface Look {
  bg: string;
  ink: string;
  pale: string;
  wools: string[];
  skins: string[];
  caps: string[];
  wood: string;
  dog: string;
  tongue: string;
}

// ── Wool ────────────────────────────────────────────────────────────────────

interface Curl {
  x: number;
  y: number;
  r: number;
  way: number;
  start: number;
  spins: number;
  tone: number;
}

/** Curls of many sizes: first a ring around the ellipse, then as many as fit inside. */
function growWool(rand: Rand, cx: number, cy: number, rx: number, ry: number, base: number): Curl[] {
  const curls: Curl[] = [];
  const add = (x: number, y: number, r: number) =>
    curls.push({ x, y, r, way: rand() < 0.5 ? -1 : 1, start: rand() * TAU, spins: 1.7 + rand() * 1.1, tone: rand() });
  const first = rand() * TAU;
  for (let angle = first; angle < first + TAU - 0.12; ) {
    const r = base * (0.78 + 0.62 * rand());
    const reach = 1 - (r * 0.55) / Math.min(rx, ry);
    add(cx + Math.cos(angle) * rx * reach, cy + Math.sin(angle) * ry * reach, r);
    angle += (r * 1.5) / Math.hypot(rx * Math.sin(angle), ry * Math.cos(angle));
  }
  for (let i = 0; i < 110; i++) {
    const angle = rand() * TAU;
    const far = Math.sqrt(rand()) * 0.8;
    const r = base * mix(1.35, 0.62, Math.min(1, i / 70)) * (0.85 + 0.3 * rand());
    const [x, y] = [cx + Math.cos(angle) * rx * far, cy + Math.sin(angle) * ry * far];
    if (curls.every((other) => Math.hypot(other.x - x, other.y - y) > (other.r + r) * 0.76)) add(x, y, r);
  }
  return curls;
}

function drawWool(pen: Pen, curls: readonly Curl[], wool: string, dark: string, core?: readonly [number, number, number, number]) {
  const { ctx, pixel } = pen;
  const rim = Math.max(pen.rim, 0.8 / pixel);
  const all = (color: string, grow: number) =>
    pen.flat(color, (c) => {
      if (core) c.ellipse(core[0], core[1], core[2] * 0.92, core[3] * 0.92, 0, 0, TAU);
      for (const { x, y, r } of curls) {
        c.moveTo(x + r + grow, y);
        c.arc(x, y, r + grow, 0, TAU);
      }
    });
  all(lerpColor(wool, dark, 0.86), rim);
  const shade = lerpColor(wool, dark, 0.1);
  all(shade, 0);
  const line = lerpColor(wool, dark, 0.5);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const { x, y, r, way, start, spins, tone } of curls) {
    pen.disc(lerpColor(wool, shade, tone * 0.9), x, y, r);
    if (r * pixel < 2.2) continue;
    ctx.strokeStyle = line;
    ctx.lineWidth = Math.max(0.8 / pixel, r * 0.125);
    ctx.beginPath();
    const steps = r * pixel < 7 ? 16 : 34;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const angle = start + way * t * spins * TAU;
      const reach = r * 0.93 * (1 - t) ** 0.8;
      const [px, py] = [x + Math.cos(angle) * reach, y + Math.sin(angle) * reach];
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
}

// ── Sheep. Length about 1, feet at y = 0, facing right. ─────────────────────

type Mood = 'awake' | 'bored' | 'asleep' | 'thrilled';
type Pose = 'stand' | 'crouch' | 'rise' | 'fly' | 'fall' | 'sleep';

interface Sheep {
  pose: Pose;
  mood: Mood;
  wool: string;
  woolDark: string;
  skin: string;
  cap?: string;
  pillow?: string;
  curls: number;
  seed: number;
}

const LEGS: Record<Exclude<Pose, 'sleep'>, readonly (readonly Dot[])[]> = {
  // Far hind, far front, near hind, near front
  stand: [[[-0.2, -0.3], [-0.18, -0.14], [-0.19, -0.02]], [[0.26, -0.3], [0.27, -0.14], [0.25, -0.02]], [[-0.29, -0.3], [-0.31, -0.15], [-0.28, 0]], [[0.17, -0.3], [0.17, -0.14], [0.18, 0]]],
  crouch: [[[-0.2, -0.26], [-0.1, -0.12], [-0.19, -0.02]], [[0.26, -0.28], [0.34, -0.15], [0.29, -0.02]], [[-0.3, -0.26], [-0.18, -0.12], [-0.29, 0]], [[0.17, -0.28], [0.26, -0.14], [0.2, 0]]],
  rise: [[[-0.24, -0.34], [-0.4, -0.2], [-0.52, -0.08]], [[0.28, -0.4], [0.46, -0.34], [0.4, -0.2]], [[-0.3, -0.34], [-0.44, -0.16], [-0.6, -0.1]], [[0.2, -0.36], [0.38, -0.26], [0.3, -0.14]]],
  fly: [[[-0.24, -0.38], [-0.42, -0.3], [-0.58, -0.33]], [[0.28, -0.38], [0.46, -0.3], [0.62, -0.34]], [[-0.28, -0.32], [-0.46, -0.2], [-0.62, -0.21]], [[0.2, -0.32], [0.4, -0.19], [0.57, -0.2]]],
  fall: [[[-0.24, -0.4], [-0.4, -0.42], [-0.5, -0.3]], [[0.28, -0.34], [0.42, -0.22], [0.5, -0.08]], [[-0.28, -0.34], [-0.44, -0.32], [-0.52, -0.18]], [[0.2, -0.32], [0.33, -0.17], [0.4, -0.02]]],
};

function drawEye(pen: Pen, x: number, y: number, r: number, mood: Mood, skin: string, pale: string, dark: string) {
  const mark = contrastRatio(skin, pale) > contrastRatio(skin, dark) ? pale : dark;
  if (mood === 'asleep') {
    pen.line(mark, r * 0.42, [x - r, y], [x - r * 0.1, y + r * 0.66], [x + r * 0.9, y + r * 0.1]);
    return;
  }
  pen.disc(lerpColor(skin, dark, 0.55), x, y, r * 1.14, r * 1.22);
  pen.disc(pale, x, y, r, r * 1.08);
  const wide = mood === 'thrilled';
  pen.disc(dark, x + r * (wide ? 0.1 : 0.22), y + r * (wide ? -0.06 : 0.22), r * (wide ? 0.5 : 0.58));
  pen.disc(pale, x + r * 0.36, y - r * 0.16, r * 0.18);
  if (mood === 'bored') {
    pen.flat(lerpColor(skin, pale, 0.14), (c) => {
      c.arc(x, y, r * 1.16, Math.PI * 1.02, Math.PI * 1.98);
      c.closePath();
    });
    pen.line(lerpColor(skin, mark, 0.6), r * 0.2, [x - r * 1.1, y - r * 0.02], [x + r * 1.1, y - r * 0.02]);
  }
}

function drawHead(pen: Pen, look: Look, sheep: Sheep, x: number, y: number, turn: number) {
  const { ctx } = pen;
  const { skin, mood, cap } = sheep;
  const [pale, dark] = [lerpColor(look.pale, look.bg, 0), look.ink];
  const mark = contrastRatio(skin, pale) > contrastRatio(skin, dark) ? pale : dark;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  // Ears
  pen.blob(lerpColor(skin, dark, 0.2), [[-0.09, -0.08], [-0.2, -0.1], [-0.27, -0.02], [-0.2, 0.03], [-0.1, 0]]);
  pen.blob(skin, [[0.1, -0.1], [0.19, -0.17], [0.27, -0.14], [0.22, -0.06], [0.12, -0.03]]);
  pen.disc(lerpColor(skin, look.tongue, 0.45), 0.19, -0.11, 0.045, 0.02, -0.4);
  // Long face that ends in a round muzzle
  pen.blob(skin, [[0, -0.18], [0.1, -0.14], [0.14, -0.02], [0.16, 0.1], [0.11, 0.18], [0.02, 0.17], [-0.07, 0.08], [-0.12, -0.04], [-0.1, -0.14]]);
  pen.patch(lerpColor(skin, pale, 0.2), [[0.05, 0.02], [0.13, 0.03], [0.14, 0.11], [0.09, 0.155], [0.02, 0.14], [0, 0.07]]);
  drawEye(pen, -0.025, -0.03, 0.038, mood, skin, pale, dark);
  drawEye(pen, 0.08, -0.045, 0.034, mood, skin, pale, dark);
  pen.line(mark, 0.012, [0.065, 0.07], [0.085, 0.085], [0.11, 0.065]);
  if (mood === 'thrilled') pen.disc(lerpColor(look.tongue, dark, 0.25), 0.085, 0.12, 0.026, 0.022);
  else pen.line(mark, 0.012, [0.05, 0.12], [0.085, mood === 'bored' ? 0.112 : 0.13], [0.115, 0.108]);
  pen.disc(lerpColor(skin, look.tongue, 0.5), -0.045, 0.045, 0.022, 0.016);
  if (cap) {
    // Nightcap with a tip that falls back
    pen.blob(cap, [[-0.13, -0.12], [-0.08, -0.25], [-0.02, -0.33], [-0.14, -0.4], [-0.3, -0.33], [-0.36, -0.22], [-0.27, -0.27], [-0.16, -0.31], [0.04, -0.33], [0.11, -0.24], [0.12, -0.14], [0, -0.18]]);
    const stripe = lerpColor(cap, contrastRatio(cap, pale) > 1.6 ? pale : dark, 0.7);
    pen.line(stripe, 0.022, [-0.085, -0.22], [0.01, -0.245], [0.1, -0.21]);
    pen.line(stripe, 0.022, [-0.05, -0.295], [0.02, -0.31], [0.07, -0.295]);
    pen.limb(pale, 0.05, [-0.135, -0.115], [-0.01, -0.165], [0.12, -0.125]);
    pen.ball(pale, -0.365, -0.2, 0.04);
  } else {
    const own = createRandom(sheep.seed + 7);
    drawWool(pen, growWool(own, -0.01, -0.17, 0.105, 0.06, mix(0.07, 0.05, sheep.curls)), sheep.wool, sheep.woolDark, [-0.01, -0.17, 0.1, 0.06]);
  }
  ctx.restore();
}

function drawSheep(pen: Pen, look: Look, sheep: Sheep) {
  const { pose, skin, wool, woolDark, curls } = sheep;
  const own = createRandom(sheep.seed);
  const small = pen.pixel < 60;
  const base = mix(0.165, 0.07, small ? Math.min(curls, 0.35) : curls);
  const hoof = lerpColor(skin, look.ink, 0.5);
  if (pose === 'sleep') {
    for (const [x, y] of [[-0.25, -0.04], [0.12, -0.045]]) {
      pen.limb(skin, 0.075, [x, y], [x + 0.12, y + 0.005]);
      pen.limb(hoof, 0.05, [x + 0.15, y + 0.005], [x + 0.17, y + 0.005]);
    }
    const wide = [0, -0.27, 0.43, 0.25] as const;
    drawWool(pen, growWool(own, ...wide, base), wool, woolDark, wide);
    drawHead(pen, look, sheep, 0.38, -0.21, 0.42);
    return;
  }
  const flying = pose === 'rise' || pose === 'fly' || pose === 'fall';
  const low = pose === 'crouch' ? 0.05 : 0;
  const leg = (points: readonly Dot[], shade: number) => {
    pen.limb(lerpColor(skin, look.ink, shade), 0.075, ...points);
    const [a, b] = [points[1], points[2]];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const toe: Dot = [b[0] + ((b[0] - a[0]) / d) * 0.02, b[1] + ((b[1] - a[1]) / d) * 0.02];
    pen.limb(hoof, 0.075, b, toe);
  };
  const legs = LEGS[pose];
  leg(legs[0], 0.35);
  leg(legs[1], 0.35);
  // Tail
  drawWool(pen, growWool(own, -0.46, -0.55 + low, 0.07, 0.06, base * 0.62), wool, woolDark);
  leg(legs[2], 0);
  leg(legs[3], 0);
  const body = [0, -0.53 + low, 0.43, 0.29] as const;
  drawWool(pen, growWool(own, ...body, base), wool, woolDark, body);
  const lift = flying ? 0.03 : 0;
  const headTurn = pose === 'rise' ? -0.35 : pose === 'fall' ? 0.12 : pose === 'crouch' ? -0.25 : 0;
  const [hx, hy] = [0.43, -0.7 + low - lift];
  drawHead(pen, look, sheep, hx, hy, headTurn);
  if (sheep.pillow) {
    // Carried by a corner in the mouth
    const { pillow } = sheep;
    const trim = contrastRatio(pillow, look.pale) > 1.5 ? look.pale : look.ink;
    pen.blob(pillow, [[0.47, -0.58], [0.6, -0.6], [0.72, -0.58], [0.69, -0.45], [0.72, -0.31], [0.6, -0.33], [0.46, -0.31], [0.49, -0.45]]);
    for (const x of [0.54, 0.6, 0.66]) pen.line(lerpColor(pillow, trim, 0.65), 0.016, [x, -0.56], [x - 0.005, -0.45], [x, -0.35]);
  }
}

/** A sheepdog that counts the jumps and cannot stop yawning. Height about 1, facing left. */
function drawDog(pen: Pen, look: Look, scarf: string) {
  const { dog, pale, ink, tongue } = look;
  const dark = lerpColor(dog, ink, 0.55);
  const white = lerpColor(pale, dog, 0.1);
  pen.limb(dark, 0.11, [0.3, -0.08], [0.48, -0.1], [0.56, -0.28], [0.5, -0.4]);
  pen.line(white, 0.09, [0.545, -0.33], [0.5, -0.4]);
  pen.blob(dark, [[-0.1, -0.68], [-0.2, -0.45], [-0.16, -0.1], [-0.08, -0.02], [0.3, -0.02], [0.4, -0.14], [0.34, -0.38], [0.16, -0.68]]);
  pen.patch(white, [[-0.1, -0.62], [-0.18, -0.42], [-0.13, -0.16], [-0.02, -0.2], [0.03, -0.44], [0, -0.62]]);
  pen.blob(dog, [[0.12, -0.34], [0.28, -0.32], [0.38, -0.14], [0.32, -0.03], [0.12, -0.02], [0.04, -0.14]]);
  for (const [x, lean] of [[0.02, 0.02], [-0.1, 0]]) {
    pen.limb(white, 0.09, [x, -0.32], [x - 0.02 + lean, -0.16], [x - 0.03, -0.045], [x - 0.08, -0.04]);
  }
  pen.limb(white, 0.08, [0.2, -0.05], [0.08, -0.04]);
  // Head thrown back, mouth wide open
  pen.blob(dark, [[0.12, -0.92], [0.26, -0.9], [0.32, -0.72], [0.24, -0.62], [0.12, -0.74]]);
  pen.blob(lerpColor(tongue, ink, 0.55), [[-0.02, -0.94], [-0.24, -1.02], [-0.27, -0.85], [-0.24, -0.68], [0.02, -0.7]]);
  pen.blob(tongue, [[-0.02, -0.74], [-0.12, -0.78], [-0.22, -0.88], [-0.27, -0.84], [-0.2, -0.7], [-0.06, -0.66]], 0.01);
  pen.blob(white, [[0.02, -0.76], [-0.1, -0.71], [-0.23, -0.67], [-0.25, -0.61], [-0.12, -0.58], [0.06, -0.6]]);
  pen.blob(dark, [[-0.06, -1.03], [0.06, -1.1], [0.18, -1.02], [0.2, -0.84], [0.12, -0.66], [0.02, -0.64], [0.0, -0.8], [-0.06, -0.9]]);
  pen.blob(white, [[0.03, -1.04], [-0.12, -1.08], [-0.28, -1.12], [-0.33, -1.05], [-0.24, -0.98], [-0.1, -0.92], [0, -0.86], [0.05, -0.93]]);
  pen.disc(ink, -0.3, -1.095, 0.04, 0.03, -0.4);
  pen.line(contrastRatio(dark, pale) > 2 ? pale : ink, 0.022, [0.05, -0.96], [0.1, -0.99], [0.14, -0.95]);
  pen.limb(scarf, 0.09, [-0.04, -0.61], [0.06, -0.57], [0.17, -0.63]);
  pen.blob(scarf, [[0.1, -0.6], [0.16, -0.5], [0.13, -0.38], [0.04, -0.4], [0.06, -0.52]]);
}

/** A small board with tally marks: bundles of four strokes with one across. */
function drawTally(pen: Pen, look: Look, count: number) {
  pen.limb(look.wood, 0.05, [0, 0], [0, -0.3]);
  pen.form(look.wood, (c) => c.roundRect(-0.34, -0.76, 0.68, 0.48, 0.04));
  const slate = lerpColor(look.ink, look.wood, 0.14);
  pen.flat(slate, (c) => c.roundRect(-0.29, -0.71, 0.58, 0.38, 0.02));
  for (let i = 0; i < count; i++) {
    const [group, k] = [Math.floor(i / 5), i % 5];
    const [x, y] = [-0.23 + (group % 2) * 0.28, -0.67 + Math.floor(group / 2) * 0.17];
    if (k < 4) pen.line(look.pale, 0.018, [x + k * 0.05, y], [x + k * 0.05 - 0.006, y + 0.12]);
    else pen.line(look.pale, 0.018, [x - 0.03, y + 0.1], [x + 0.19, y + 0.02]);
  }
}

/** Three rails on two posts, a little turned, so there is a near side and a far side. */
function drawFence(pen: Pen, look: Look) {
  const { wood, ink, pale } = look;
  const far = lerpColor(wood, ink, 0.22);
  const post = (x: number, y: number, tone: string) => {
    pen.poly(tone, [[x - 0.045, y], [x - 0.045, y - 0.66], [x, y - 0.73], [x + 0.045, y - 0.66], [x + 0.045, y]]);
    pen.line(lerpColor(tone, ink, 0.3), 0.012, [x + 0.012, y - 0.08], [x + 0.008, y - 0.3], [x + 0.014, y - 0.56]);
  };
  post(0.27, -0.07, far);
  for (const [y, tilt] of [[-0.14, 0.01], [-0.32, -0.01], [-0.51, 0.015]]) {
    pen.poly(lerpColor(wood, pale, 0.12), [[-0.4, y + 0.07], [-0.4, y - 0.02], [0.41, y - 0.12 + tilt], [0.41, y - 0.03 + tilt]]);
  }
  post(-0.24, 0.07, wood);
}

/** A heap of curls: cloud, bush or tree top. */
function drawPuff(pen: Pen, rand: Rand, color: string, line: string, wide: number, high: number, flatFoot: boolean) {
  const { ctx, pixel } = pen;
  const curls: Curl[] = [];
  const count = 5 + Math.floor(rand() * 2);
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0.5 : i / (count - 1);
    const r = high * (0.3 + 0.42 * Math.sin(t * Math.PI) ** 0.8 + rand() * 0.1);
    curls.push({ x: (t * 2 - 1) * (wide - high * 0.36), y: flatFoot ? -r * 0.92 : (rand() - 0.5) * high * 0.4, r, way: t < 0.5 ? 1 : -1, start: t < 0.5 ? Math.PI : 0, spins: 1.6 + rand() * 0.6, tone: 0 });
  }
  pen.flat(color, (c) => {
    for (const { x, y, r } of curls) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
    if (flatFoot) c.roundRect(-wide, -high * 0.42, wide * 2, high * 0.44, high * 0.21);
  });
  ctx.strokeStyle = line;
  ctx.lineCap = 'round';
  for (const { x, y, r, way, start, spins } of curls) {
    ctx.lineWidth = Math.max(0.9 / pixel, r * 0.075);
    ctx.beginPath();
    for (let i = 0; i <= 30; i++) {
      const t = i / 30;
      const angle = start + way * t * spins * TAU;
      const reach = r * 0.78 * (1 - t) ** 0.85;
      if (i === 0) ctx.moveTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
      else ctx.lineTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
    }
    ctx.stroke();
  }
}

// scheme-mode: semantic — night sky and hills from the cool colours, wool from the palest, caps and pillows from the rest
export const sheepFenceJumpers: PatternGenerator = {
  name: 'sheep-fence-jumpers',
  displayName: 'Sheep Fence Jumpers',
  description:
    'Sheep with wool of tight spirals queue with their pillows, leap over a fence one by one and fall asleep on clouds and hills under a big moon, counted by a yawning sheepdog. Counting sheep, bedtime, sleep.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sheepSize = getParam(options, paramDefs, 'sheepSize');
    const curls = getParam(options, paramDefs, 'curls');
    const jumpers = Math.round(getParam(options, paramDefs, 'jumpers'));
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? [0.14, 0.3, 0.5].map((by) => lerpColor(ink, pale, by)) : strong;
    const blue = single ? brights[1] : nearestHue(brights, 225);
    const green = single ? brights[0] : nearestHue(withoutColor(brights, blue), 140);
    const warm = withoutColor(withoutColor(brights, blue), green);
    const gold = nearestHue(warm, 45);
    const rose = nearestHue(warm, 10);
    const look: Look = {
      bg,
      ink,
      pale,
      wools: [pale, lerpColor(pale, blue, 0.12), lerpColor(pale, rose, 0.16), lerpColor(pale, gold, 0.18)],
      skins: [lerpColor(ink, blue, 0.18), lerpColor(ink, blue, 0.18), lerpColor(rose, pale, 0.5), lerpColor(ink, rose, 0.3)],
      caps: warm,
      wood: lerpColor(gold, pale, single ? 0.62 : 0.35),
      dog: lerpColor(ink, rose, 0.35),
      tongue: rose,
    };

    const { width: W, height: H } = enterVisibleFrame(ctx, options);
    // Sheep shrink more slowly than the slider grows, so the story stays readable.
    const unit = Math.min(W, H) / granularity ** 0.64;
    const [spillX, spillY] = [(options.width - W) / 2, (options.height - H) / 2];
    ctx.scale(unit, unit);
    const [width, height] = [W / unit, H / unit];
    const [left, right, top, bottom] = [-spillX / unit, (W + spillX) / unit, -spillY / unit, (H + spillY) / unit];
    const middle = width / 2;
    const boxed = (x: number, y: number, size: number, turn: number, draw: (pen: Pen) => void, rim?: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(size, size);
      draw(new Pen(ctx, ink, size * unit, rim));
      ctx.restore();
    };

    // ── Sky
    const sky = night ? lerpColor(ink, blue, 0.2) : lerpColor(blue, ink, single ? 0 : 0.12);
    const haze = lerpColor(sky, pale, night ? 0.1 : 0.2);
    const horizon = Math.min(height * 0.5, 0.62);
    ctx.fillStyle = sky;
    ctx.fillRect(left, top, right - left, bottom - top);
    const [moonRoll, moonHigh, moonTurn, shiftRoll, blackRoll] = rolls(place(0), 5);
    const moonR = Math.min(0.2, width * 0.18);
    const moonX = middle + (moonRoll < 0.5 ? -1 : 1) * width * mix(0.16, 0.3, moonHigh);
    const moonY = Math.max(moonR * 0.92, horizon * 0.42);
    for (const [grow, tone] of [[2.1, 0.07], [1.55, 0.13]]) {
      ctx.fillStyle = lerpColor(sky, gold, tone);
      ctx.beginPath();
      ctx.arc(moonX, moonY, moonR * grow, 0, TAU);
      ctx.fill();
    }
    const starTone = lerpColor(sky, pale, 0.75);
    const starCell = 0.19;
    for (let row = Math.floor(top / starCell); row * starCell < horizon + 0.05; row++) {
      for (let col = Math.floor((left - middle) / starCell) - 1; middle + col * starCell < right; col++) {
        const [a, b, c, d] = rolls(place(1, col, row), 4);
        const [x, y] = [middle + (col + a) * starCell, (row + b) * starCell];
        if (c > 0.72 || Math.hypot(x - moonX, y - moonY) < moonR * 1.25) continue;
        const r = Math.max(mix(0.004, 0.013, d * d), 1.2 / unit);
        ctx.fillStyle = starTone;
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
          const reach = i % 2 ? r * 0.36 : r;
          ctx.lineTo(x + Math.cos((i / 8) * TAU) * reach, y + Math.sin((i / 8) * TAU) * reach);
        }
        ctx.fill();
      }
    }
    // The moon is one big curl.
    const moon = lerpColor(gold, pale, single ? 1 : 0.42);
    boxed(moonX, moonY, moonR, moonTurn * TAU, (pen) => {
      pen.disc(moon, 0, 0, 1);
      const swirl = Array.from({ length: 60 }, (_, i): Dot => {
        const t = i / 59;
        return [Math.cos(t * TAU * 2.6) * 0.8 * (1 - t) ** 0.8, Math.sin(t * TAU * 2.6) * 0.8 * (1 - t) ** 0.8];
      });
      pen.line(lerpColor(moon, gold, single ? 0.3 : 0.5), 0.07, ...swirl);
    });

    // ── Rows of hills, planned from the front row up, so a row keeps its story when more rows fit behind it
    const front = height - 0.075;
    const nearOf = (y: number) => Math.max(0, Math.min(1, (y - horizon) / Math.max(0.2, front - horizon)));
    const rowsAt: { y: number; near: number }[] = [];
    for (let y = front; y > horizon - 0.02; y -= mix(0.13, 0.42, nearOf(y))) rowsAt.push({ y, near: nearOf(y) });
    rowsAt.reverse();
    const count = rowsAt.length;

    const makeSheep = (own: Rand, pose: Pose, mood: Mood, black: boolean): Sheep => {
      const [woolRoll, skinRoll, seedRoll, capRoll, capColor] = rolls(own, 5);
      const cap = (pose === 'sleep' ? capRoll < 0.75 : capRoll < 0.16) ? pick(look.caps, capColor) : undefined;
      const pillow = pose === 'stand' && !black && capRoll > 0.5 ? pick(look.caps, capColor) : undefined;
      const seed = Math.floor(seedRoll * 1e9);
      if (black) return { pose, mood, wool: lerpColor(ink, pale, night ? 0.16 : 0.1), woolDark: lerpColor(pale, ink, 0.12), skin: lerpColor(rose, pale, 0.55), cap, pillow, curls, seed };
      return { pose, mood, wool: pick(look.wools, woolRoll), woolDark: ink, skin: pick(look.skins, skinRoll), cap, pillow, curls, seed };
    };

    // Clouds in the sky, some with a sleeper on top
    const cloudCell = 0.62;
    for (let col = Math.floor((left - middle) / cloudCell) - 1; middle + col * cloudCell < right + cloudCell; col++) {
      const own = place(2, col);
      const [a, b, c, d] = rolls(own, 4);
      const [x, y] = [middle + (col + a * 0.6) * cloudCell, horizon * mix(0.34, 0.86, b)];
      const wide = mix(0.13, 0.24, c);
      const covered = Math.hypot(x - moonX, y - moonY) < moonR * 0.9 + wide * 0.4;
      if (covered) continue;
      const tone = lerpColor(sky, pale, mix(0.3, 0.55, d));
      boxed(x, y, wide, 0, (pen) => drawPuff(pen, own, tone, lerpColor(tone, sky, 0.5), 1, 0.62, true));
      if (c > 0.42) {
        const size = wide * 0.82;
        boxed(x, y - wide * 0.3, size, 0, (pen) => drawSheep(pen, look, makeSheep(own, 'sleep', 'asleep', false)));
        const lap = lerpColor(tone, pale, 0.25);
        boxed(x, y + wide * 0.04, wide * 0.94, 0, (pen) => drawPuff(pen, own, lap, lerpColor(lap, sky, 0.45), 0.9, 0.3, true));
      }
    }

    rowsAt.forEach(({ y: base, near }, index) => {
      const row = count - index;
      const own = rolls(place(3, row), 6);
      const size = mix(0.13, 0.285, near) * mix(1, sheepSize, 0.4 + near * 0.6);
      const reach = 0.5 * (jumpers - 1) + 0.42;
      const cycle = 2 * reach + 6.4;
      // The front row shows the queue, the jump and the sleepers at once where the frame is wide enough.
      const shift = row === 1 ? (shiftRoll - 0.5) * 0.7 - Math.max(0, Math.min(1, width - 1)) * 0.75 : own[0] * cycle;
      const swell = mix(0.016, 0.03, near);
      const ground = (x: number) => base + Math.sin((x - middle) * 2.3 + own[1] * TAU) * swell + Math.sin((x - middle) * 5.1 + own[2] * TAU) * swell * 0.4;
      const cool = lerpColor(green, blue, mix(0.55, 0.1, near));
      const hill = night ? lerpColor(ink, cool, mix(0.34, 0.62, near)) : lerpColor(cool, near > 0.6 ? cool : haze, mix(0.42, 0, near));
      const top0 = lerpColor(hill, pale, 0.16);
      const fillBelow = (tone: string, drop: number) => {
        const step = Math.max(0.02, 3 / unit);
        ctx.fillStyle = tone;
        ctx.beginPath();
        ctx.moveTo(left - step, bottom + 0.1);
        for (let x = left - step; x < right + step * 2; x += step) ctx.lineTo(x, ground(x) + drop);
        ctx.lineTo(right + step, bottom + 0.1);
        ctx.fill();
      };
      const lift = size * 0.16;
      fillBelow(top0, -lift);
      fillBelow(hill, -lift + Math.max(size * 0.05, 1.5 / unit));

      // Curled grass
      const tuft = size * 0.62;
      const blade = lerpColor(hill, night ? pale : ink, 0.24);
      ctx.strokeStyle = blade;
      ctx.lineCap = 'round';
      for (let i = Math.floor((left - middle) / tuft) - 1; middle + i * tuft < right + tuft; i++) {
        const [a, b, c, d] = rolls(place(4, row, i), 4);
        if (d > 0.62) continue;
        const [x, y] = [middle + (i + a) * tuft, ground(middle + (i + a) * tuft) + size * mix(0.12, 0.5, b)];
        const r = size * mix(0.05, 0.1, c);
        ctx.lineWidth = Math.max(size * 0.02, 1 / unit);
        ctx.beginPath();
        for (let k = 0; k <= 18; k++) {
          const t = k / 18;
          const angle = Math.PI * 0.5 + (a < 0.5 ? 1 : -1) * t * TAU * 1.5;
          const far = r * (1 - t) ** 0.7;
          const [px, py] = [x + Math.cos(angle) * far, y - r + Math.sin(angle) * far];
          if (k === 0) ctx.moveTo(px + (a < 0.5 ? -1 : 1) * r * 0.9, py + r * 0.2);
          ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      const cycles = Math.ceil(width / size / cycle) + 1 + Math.ceil(spillX / unit / size / cycle);
      for (let k = -cycles; k <= cycles; k++) {
        const fence = middle + (shift + k * cycle) * size;
        if (fence < left - cycle * size || fence > right + cycle * size) continue;
        const seen = (x: number) => x > left - size * 0.9 && x < right + size * 0.9;
        const black = row === 1 && k === 0 ? Math.floor(blackRoll * jumpers) : -1;

        // The way through the air
        const arc = (t: number): Dot => [fence + (t * 2 - 1) * reach * size, ground(fence) - (4 * t * (1 - t)) * 1.02 * size - size * 0.02];
        ctx.fillStyle = lerpColor(near > 0.6 ? hill : sky, pale, 0.7);
        const dots = Math.round(reach * 12);
        ctx.beginPath();
        for (let i = 0; i <= dots; i++) {
          const [x, y] = arc(mix(-0.1, 1.1, i / dots));
          const r = Math.max(size * 0.026, 1 / unit);
          ctx.moveTo(x + r, y - size * 0.42);
          ctx.arc(x, y - size * 0.42, r, 0, TAU);
        }
        ctx.fill();

        // Asleep on a cloud that lies on the hill
        const nap = fence + (reach + 1.55) * size;
        const napRand = place(5, row, k);
        if (nap > left - size * 3 && nap < right + size * 3) {
          const soft = lerpColor(pale, blue, 0.2);
          boxed(nap + size * 0.45, ground(nap) + size * 0.02, size, 0, (pen) => drawPuff(pen, napRand, lerpColor(soft, blue, 0.15), lerpColor(soft, blue, 0.6), 1.75, 0.62, true));
          for (const [i, [dx, dy]] of [[0.98, 0.32], [0, 0.26], [0.5, 0.84]].entries()) {
            const sheep = makeSheep(place(6, row, k, i), 'sleep', 'asleep', false);
            const [bx, by] = [nap + dx * size, ground(nap) - dy * size];
            if (seen(bx)) boxed(bx, by, size, [0.05, -0.05, 0.02][i], (pen) => drawSheep(pen, look, sheep));
          }
          boxed(nap + size * 0.45, ground(nap) + size * 0.12, size, 0, (pen) => drawPuff(pen, napRand, soft, lerpColor(soft, blue, 0.5), 1.6, 0.34, true));
        }

        // The queue. The one in front gets ready, the others wait.
        for (let i = 2; i >= 0; i--) {
          const queueRand = place(7, row, k, i);
          const x = fence - (reach + 1.12 + i * 1.12) * size;
          const mood: Mood = i === 0 ? 'awake' : i === 1 ? 'bored' : queueRand() < 0.5 ? 'bored' : 'awake';
          const sheep = makeSheep(queueRand, i === 0 ? 'crouch' : 'stand', mood, false);
          if (seen(x)) boxed(x, ground(x), size, 0, (pen) => drawSheep(pen, look, sheep));
        }

        if (seen(fence)) boxed(fence, ground(fence), size, 0, (pen) => drawFence(pen, look));
        for (let i = 0; i < jumpers; i++) {
          const t = jumpers === 1 ? 0.5 : mix(0.1, 0.9, i / (jumpers - 1));
          const pose: Pose = t < 0.35 ? 'rise' : t > 0.65 ? 'fall' : 'fly';
          const [x, y] = arc(t);
          const sheep = makeSheep(place(8, row, k, i), pose, t > 0.75 ? 'bored' : i % 2 ? 'thrilled' : 'awake', i === black);
          if (seen(x)) boxed(x, y, size, (t - 0.5) * 0.85, (pen) => drawSheep(pen, look, sheep));
        }
        const [dogX, boardX] = [fence + size * 0.95, fence + size * 1.75];
        if (seen(dogX)) boxed(dogX, ground(dogX) + size * 0.26, size * 0.62, 0, (pen) => drawDog(pen, look, pick(look.caps, own[4])));
        if (seen(boardX)) boxed(boardX, ground(boardX) + size * 0.3, size * 0.66, 0.06, (pen) => drawTally(pen, look, 8 + Math.floor(own[5] * 12)));
      }
    });
    ctx.restore();
  },
};
