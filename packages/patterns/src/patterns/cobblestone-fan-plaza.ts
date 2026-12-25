import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stoneSize', label: 'Stone Size', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paving', label: 'Paving', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'townLife', label: 'Town Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mod = (value: number, by: number) => ((value % by) + by) % by;
const lightness = (color: string) => contrastRatio(color, '#000000');
const polar = (r: number, angle: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r];

/** A cheap roll for one stone; there are too many stones for a generator each. */
const roll = (a: number, b: number, c: number) => {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** The low sun: which way shadows fall, and how long they are per height */
const SUN = 0.62;
const SHADOW: Dot = [Math.cos(SUN), Math.sin(SUN)];
const REACH = 1.55;

// ── Colours ─────────────────────────────────────────────────────────────────

interface Look {
  ink: string;
  pale: string;
  night: boolean;
  /** Never empty */
  brights: string[];
  leaf: string;
  sky: string;
  stone: string;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const single = new Set(fgColors).size === 1;
  const strong = withoutColor(withoutColor(fgColors, ink), pale);
  const brights = single ? [0.15, 0.5, 0.92].map((by) => lerpColor(ink, pale, by)) : strong;
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  const plain = lerpColor(ink, pale, night ? 0.42 : 0.74);
  return {
    ink,
    pale,
    night,
    brights,
    leaf: single ? lerpColor(ink, pale, 0.3) : nearestHue(strong, 130),
    sky: single ? lerpColor(ink, pale, night ? 0.7 : 0.82) : nearestHue(strong, 210),
    stone: warm ? lerpColor(plain, nearestHue(strong, 35), 0.14) : plain,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : tones([0.86, 0.7, 0.78]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#a8622f', '#d8d2c8'] : tones([0.1, 0.28, 0.04, 0.5]),
  };
}

// ── Paving ──────────────────────────────────────────────────────────────────

const SHADES = 5;

/** Collects stones by colour, then draws each colour at once. */
class Paving {
  private readonly buckets: number[][];
  private readonly lit: number[] = [];
  private readonly dark: number[] = [];
  private readonly glints: number[] = [];
  constructor(
    private readonly ctx: Ctx,
    private readonly tones: readonly string[],
    private readonly pixel: number,
    /** The turn of the ground, so that light keeps its direction on the picture */
    private readonly turn: number,
    private readonly seed: number,
    private readonly wetness: (x: number, y: number) => number,
    private readonly inView: (x: number, y: number) => boolean,
  ) {
    this.buckets = Array.from({ length: tones.length * SHADES }, () => []);
  }

  /** A stone about (x, y), `long` along the angle and `deep` across it */
  lay(x: number, y: number, angle: number, long: number, deep: number, tone: number) {
    if (!this.inView(x, y)) return;
    const { pixel, seed } = this;
    const [kx, ky] = [Math.round(x * 4096), Math.round(y * 4096)];
    const at = (n: number) => roll(kx + n * 7919, ky, seed + n);
    const gap = Math.max(1.1 / pixel, Math.min(long, deep) * 0.1);
    const [a, b] = [(long - gap) / 2, (deep - gap) / 2];
    const turned = angle + (at(1) - 0.5) * 0.14;
    const [cos, sin] = [Math.cos(turned), Math.sin(turned)];
    const corners: number[] = [];
    for (let i = 0; i < 4; i++) {
      const u = (i === 0 || i === 3 ? -a : a) * (0.86 + at(2 + i) * 0.2);
      const v = (i < 2 ? -b : b) * (0.86 + at(6 + i) * 0.2);
      corners.push(x + u * cos - v * sin, y + u * sin + v * cos);
    }
    // Cut corners read as rounded at this size.
    const outline = this.buckets[tone * SHADES + Math.floor(at(10) * SHADES)];
    for (let i = 0; i < 4; i++) {
      const n = (i + 1) % 4;
      const [x0, y0, x1, y1] = [corners[i * 2], corners[i * 2 + 1], corners[n * 2], corners[n * 2 + 1]];
      outline.push(mix(x0, x1, 0.2), mix(y0, y1, 0.2), mix(x0, x1, 0.8), mix(y0, y1, 0.8));
      const facing = Math.sin(Math.atan2(y1 - y0, x1 - x0) + this.turn - SUN);
      if (facing > -0.35 && facing < 0.35) continue;
      const [ix, iy] = [(x - (x0 + x1) / 2) * 0.16, (y - (y0 + y1) / 2) * 0.16];
      const edge = facing < 0 ? this.dark : this.lit;
      edge.push(mix(x0, x1, 0.2) + ix, mix(y0, y1, 0.2) + iy, mix(x0, x1, 0.8) + ix, mix(y0, y1, 0.8) + iy);
    }
    const wet = this.wetness(x, y);
    if (wet > 0.35 + at(11) * 0.65) {
      const [gx, gy] = [x - (Math.cos(SUN - this.turn) * deep) / 7, y - (Math.sin(SUN - this.turn) * deep) / 7];
      this.glints.push(gx - cos * a * 0.45, gy - sin * a * 0.45, gx + cos * a * 0.3, gy + sin * a * 0.3);
    }
  }

  paint(look: Look) {
    const { ctx, pixel, tones } = this;
    this.buckets.forEach((list, i) => {
      if (list.length === 0) return;
      const shade = ((i % SHADES) - (SHADES - 1) / 2) * 0.075;
      const tone = tones[Math.floor(i / SHADES)];
      ctx.fillStyle = shade < 0 ? lerpColor(tone, look.ink, -shade) : lerpColor(tone, look.pale, shade);
      // Short paths fill much faster than one with thousands of stones.
      for (let from = 0; from < list.length; from += 16 * 160) {
        ctx.beginPath();
        for (let k = from; k < Math.min(list.length, from + 16 * 160); k += 16) {
          ctx.moveTo(list[k], list[k + 1]);
          for (let n = 2; n < 16; n += 2) ctx.lineTo(list[k + n], list[k + n + 1]);
          ctx.closePath();
        }
        ctx.fill();
      }
    });
    const strokes = (list: number[], color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      for (let from = 0; from < list.length; from += 4 * 400) {
        ctx.beginPath();
        for (let k = from; k < Math.min(list.length, from + 4 * 400); k += 4) {
          ctx.moveTo(list[k], list[k + 1]);
          ctx.lineTo(list[k + 2], list[k + 3]);
        }
        ctx.stroke();
      }
    };
    strokes(this.dark, withAlpha(look.ink, 0.3), Math.max(0.0022, 1 / pixel));
    strokes(this.lit, withAlpha(look.pale, look.night ? 0.4 : 0.6), Math.max(0.002, 0.9 / pixel));
    strokes(this.glints, withAlpha(look.pale, 0.9), Math.max(0.0036, 1.3 / pixel));
  }
}

/** Which of its two colours a stone of a rosette has: 0 or 1, or 2 for a third one */
type Rosette = (r: number, angle: number) => 0 | 1 | 2;
/** 1 at the points of a star with that many points, 0 between them */
const ray = (angle: number, count: number) => Math.abs(mod((angle / TAU) * count, 1) - 0.5) * 2;

const ROSETTES: readonly Rosette[] = [
  (r, angle) => (r < 0.36 + 0.58 * ray(angle, 8) ** 1.1 ? (r < 0.24 ? 2 : 1) : 0),
  (r, angle) => {
    if (r < 0.2 + 0.76 * ray(angle, 4) ** 1.5) return mod(angle * (4 / TAU), 1) < 0.5 ? 1 : 2;
    return r < 0.2 + 0.5 * ray(angle + TAU / 8, 4) ** 1.5 ? 1 : 0;
  },
  (r, angle) => (Math.abs(Math.sin(angle * 3)) > Math.abs(r - 0.5) * 2 ? 1 : r < 0.22 ? 2 : 0),
  (r, angle) => (mod((angle / TAU) * 10 + r * 2.4, 1) < 0.5 ? 1 : r > 0.55 ? 0 : 2),
  (r, angle) => (r > 0.76 ? (mod((angle / TAU) * 16, 1) < 0.5 ? 1 : 0) : r > 0.62 ? 0 : r < 0.24 + 0.36 * ray(angle, 6) ? 2 : 0),
];

// ── Drawing tools ───────────────────────────────────────────────────────────

class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit */
    readonly pixel: number,
  ) {}
  at(x: number, y: number, size: number, turn: number, draw: (pen: Pen) => void) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(size, size);
    draw(new Pen(ctx, look, pixel * size));
    ctx.restore();
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = true) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.045, 1.7 / pixel);
      ctx.strokeStyle = lerpColor(color, look.ink, 0.8);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, rim = true, turn = 0) {
    this.form(color, (c) => c.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  poly(color: string, points: readonly Dot[], rim = true) {
    this.form(color, (c) => {
      for (const point of points) c.lineTo(...point);
      c.closePath();
    }, rim);
  }
  box(color: string, x: number, y: number, w: number, h: number, r = 0, rim = true) {
    this.form(color, (c) => c.roundRect(x, y, w, h, r), rim);
  }
  line(color: string, width: number, points: readonly Dot[], rim = false) {
    const { ctx, look, pixel } = this;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const outer of rim ? [true, false] : [false]) {
      ctx.strokeStyle = outer ? lerpColor(color, look.ink, 0.8) : color;
      ctx.lineWidth = Math.max(width, 0.9 / pixel) + (outer ? Math.max(0.045, 1.7 / pixel) : 0);
      ctx.beginPath();
      points.forEach((point, i) => {
        if (i === 0) ctx.moveTo(...point);
        else if (points.length === 3 && i === 1) ctx.quadraticCurveTo(...point, ...points[2]);
        else if (points.length !== 3) ctx.lineTo(...point);
      });
      ctx.stroke();
    }
  }
}

/**
 * The long shadow of something that stands at (x, y). `draw` paints it from the side:
 * x to the right, y upwards from the ground, both in heights of one person.
 */
function castShadow(pen: Pen, x: number, y: number, size: number, draw: (ctx: Ctx) => void) {
  const { ctx, look } = pen;
  ctx.save();
  ctx.transform(-SHADOW[1] * size, SHADOW[0] * size, SHADOW[0] * size * REACH, SHADOW[1] * size * REACH, x, y);
  ctx.fillStyle = ctx.strokeStyle = withAlpha(look.ink, look.night ? 0.66 : 0.52);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  draw(ctx);
  ctx.restore();
}

// ── People from above. Shoulders about 0.8 across, walking to the right. ────

interface Person {
  coat: string;
  legs: string;
  skin: string;
  hair: string;
  hat?: string;
  bag?: string;
  child?: boolean;
  dress?: boolean;
  /** Where the hands are */
  hands?: readonly [Dot, Dot];
  sits?: boolean;
}

/** One outline, so that no part of the shadow is darker than another. */
const personShadow = (person: Person, phase: number) => (c: Ctx) => {
  const { child, dress, hat } = person;
  const tall = child ? 0.62 : 1;
  c.scale(tall, tall);
  c.beginPath();
  const stride = 0.13 + 0.05 * Math.sin(phase);
  c.moveTo(-stride - 0.05, 0);
  c.lineTo(-stride + 0.06, 0);
  c.lineTo(0, 0.4);
  c.lineTo(stride - 0.02, 0);
  c.lineTo(stride + 0.1, 0);
  c.lineTo(dress ? 0.2 : 0.11, 0.42);
  c.lineTo(0.13, 0.62);
  c.lineTo(0.27, 0.44);
  c.lineTo(0.31, 0.49);
  c.lineTo(0.15, 0.8);
  c.quadraticCurveTo(0.05, 0.84, 0.05, 0.86);
  c.quadraticCurveTo(0.13, 0.9, 0.11, 0.99);
  if (hat) {
    c.lineTo(0.22, 0.99);
    c.lineTo(0.12, 1.03);
    c.lineTo(0.08, 1.13);
    c.lineTo(-0.08, 1.13);
    c.lineTo(-0.12, 1.03);
    c.lineTo(-0.22, 0.99);
  }
  c.quadraticCurveTo(0, 1.16, -0.11, 0.99);
  c.quadraticCurveTo(-0.13, 0.9, -0.05, 0.86);
  c.quadraticCurveTo(-0.05, 0.84, -0.15, 0.8);
  c.lineTo(-0.3, 0.5);
  c.lineTo(-0.25, 0.46);
  c.lineTo(-0.13, 0.62);
  c.lineTo(dress ? -0.2 : -0.11, 0.42);
  c.closePath();
  c.fill();
};

function drawPerson(pen: Pen, person: Person) {
  const { coat, legs, skin, hair, hat, bag, dress, sits } = person;
  const { ink, pale } = pen.look;
  const hands = person.hands ?? [[0.24, -0.4], [-0.2, 0.42]];
  if (sits) {
    for (const y of [-0.13, 0.13]) pen.line(legs, 0.19, [[0.05, y], [0.42, y]], true);
  } else {
    pen.line(ink, 0.13, [[0.22, -0.14], [0.36, -0.14]]);
    pen.line(ink, 0.13, [[-0.3, 0.14], [-0.18, 0.14]]);
    pen.line(legs, 0.17, [[0.0, -0.13], [0.2, -0.14]], true);
    pen.line(legs, 0.17, [[0.0, 0.13], [-0.18, 0.14]], true);
  }
  if (dress) pen.ball(coat, 0, 0, 0.27, 0.34);
  if (bag) pen.box(bag, -0.38, -0.19, 0.26, 0.38, 0.09);
  hands.forEach((hand, i) => {
    const side = i === 0 ? -1 : 1;
    const elbow: Dot = [hand[0] * 0.35 - 0.02, side * 0.42];
    pen.line(coat, 0.15, [[0, side * 0.29], elbow, hand], true);
    pen.ball(skin, hand[0], hand[1], 0.072);
  });
  pen.ball(coat, 0, 0, 0.19, 0.36);
  pen.line(lerpColor(coat, pale, 0.35), 0.05, [[-0.07, -0.24], [-0.1, 0], [-0.07, 0.24]]);
  if (hat) {
    pen.ball(hat, 0.05, 0, 0.29);
    pen.ball(lerpColor(hat, pale, 0.3), 0.03, 0, 0.16, 0.15);
    pen.line(lerpColor(hat, ink, 0.45), 0.03, [[0.18, -0.06], [0.2, 0], [0.18, 0.06]]);
  } else {
    pen.ball(skin, 0.09, 0, 0.175, 0.17);
    pen.ball(skin, 0.265, 0, 0.035, 0.035);
    pen.ball(hair, 0.02, 0, 0.19, 0.2);
    pen.line(lerpColor(hair, pale, 0.3), 0.035, [[-0.06, -0.1], [-0.02, -0.13], [0.06, -0.12]]);
  }
}

/** Everything one thing needs: where to draw, rolls and colours */
interface Scene {
  pen: Pen;
  random: Rand;
  /** Three colours in an order of their own */
  colors: readonly [string, string, string];
  person: (extra?: Partial<Person>) => Person;
}

/** Things keep to a circle of radius 1. Shadows are drawn first, for all things. */
interface Thing {
  shadow: (scene: Scene) => void;
  body: (scene: Scene) => void;
}

const HEIGHT = 0.8;

const walker = (pen: Pen, x: number, y: number, turn: number, person: Person, size = 0.52) => pen.at(x, y, person.child ? size * 0.7 : size, turn, (p) => drawPerson(p, person));

const pigeon = (pen: Pen, x: number, y: number, turn: number, color: string, open: boolean) => pen.at(x, y, 0.3, turn, (p) => {
  const { ink, pale } = p.look;
  const grey = lerpColor(ink, pale, 0.62);
  p.poly(lerpColor(grey, ink, 0.3), [[-0.35, -0.1], [-0.82, -0.2], [-0.82, 0.2], [-0.35, 0.1]]);
  if (open) {
    for (const side of [-1, 1]) {
      p.form(lerpColor(grey, pale, 0.35), (c) => {
        c.moveTo(0.22, side * 0.08);
        c.quadraticCurveTo(0.35, side * 0.6, 0.02, side * 1.0);
        c.quadraticCurveTo(-0.2, side * 0.75, -0.32, side * 0.12);
      });
      p.line(ink, 0.06, [[-0.02, side * 0.78], [-0.12, side * 0.45]]);
    }
  }
  p.ball(grey, -0.05, 0, 0.45, 0.24);
  if (!open) {
    for (const side of [-1, 1]) {
      p.form(lerpColor(grey, pale, 0.35), (c) => c.ellipse(-0.14, side * 0.13, 0.4, 0.13, side * -0.08, 0, TAU));
      p.line(ink, 0.055, [[-0.3, side * 0.2], [-0.24, side * 0.05]]);
    }
  }
  p.ball(lerpColor(color, ink, 0.25), 0.36, 0, 0.15, 0.14);
  p.poly(pale, [[0.48, -0.05], [0.64, 0], [0.48, 0.05]]);
});

const wheelShadow = (c: Ctx, x: number, r: number) => {
  c.lineWidth = 0.035;
  c.beginPath();
  c.arc(x, r, r, 0, TAU);
  for (let i = 0; i < 4; i++) {
    const [dx, dy] = polar(r, (i / 8) * TAU);
    c.moveTo(x - dx, r - dy);
    c.lineTo(x + dx, r + dy);
  }
  c.stroke();
};

const bikeShadow = (c: Ctx) => {
  wheelShadow(c, -0.36, 0.23);
  wheelShadow(c, 0.36, 0.23);
  c.lineWidth = 0.05;
  c.beginPath();
  c.moveTo(-0.36, 0.23);
  c.lineTo(-0.14, 0.5);
  c.lineTo(0.24, 0.5);
  c.lineTo(-0.02, 0.23);
  c.closePath();
  c.moveTo(-0.14, 0.5);
  c.lineTo(-0.17, 0.62);
  c.moveTo(-0.27, 0.62);
  c.lineTo(-0.08, 0.62);
  c.moveTo(0.36, 0.23);
  c.lineTo(0.22, 0.66);
  c.lineTo(0.32, 0.7);
  c.stroke();
};

const drawBike = (pen: Pen, color: string, load: string) => {
  const { ink, pale } = pen.look;
  for (const x of [-0.62, 0.62]) pen.line(ink, 0.075, [[x - 0.32, 0], [x + 0.32, 0]]);
  pen.line(color, 0.075, [[-0.6, 0], [0.5, 0]], true);
  pen.line(ink, 0.07, [[0.36, -0.3], [0.5, 0]]);
  pen.line(ink, 0.07, [[0.5, 0], [0.36, 0.3]]);
  for (const y of [-0.3, 0.3]) pen.line(color, 0.1, [[0.26, y], [0.38, y]], true);
  pen.form(ink, (c) => {
    c.moveTo(-0.08, 0);
    c.quadraticCurveTo(-0.2, -0.12, -0.34, -0.12);
    c.quadraticCurveTo(-0.4, 0, -0.34, 0.12);
    c.quadraticCurveTo(-0.2, 0.12, -0.08, 0);
  });
  pen.box(lerpColor(load, ink, 0.25), 0.6, -0.17, 0.32, 0.34, 0.05);
  for (const [x, y] of [[0.69, -0.07], [0.82, 0.04], [0.7, 0.09], [0.81, -0.08]]) pen.ball(lerpColor(load, pale, 0.45), x, y, 0.065);
};

const seat = (pen: Pen, x: number, y: number, turn: number, color: string) => pen.at(x, y, 1, turn, (p) => {
  p.box(color, -0.15, -0.16, 0.32, 0.32, 0.06);
  p.line(lerpColor(color, p.look.ink, 0.35), 0.07, [[-0.18, -0.16], [-0.24, 0], [-0.18, 0.16]], true);
});

const cup = (pen: Pen, x: number, y: number, color: string) => {
  pen.ball(pen.look.pale, x, y, 0.105);
  pen.ball(color, x, y, 0.066, 0.066);
  pen.ball(lerpColor(pen.look.ink, color, 0.3), x, y, 0.045, 0.045, false);
};

/** Chalk lines in strokes that each miss a little */
const chalk = (pen: Pen, color: string, points: readonly Dot[], close = false) => {
  const line = close ? [...points, points[0]] : points;
  for (const [dx, dy, width, alpha] of [[0, 0, 0.055, 0.75], [0.018, -0.012, 0.03, 0.9]]) {
    pen.ctx.strokeStyle = withAlpha(color, alpha);
    pen.ctx.lineWidth = Math.max(width, 1 / pen.pixel);
    pen.ctx.lineCap = pen.ctx.lineJoin = 'round';
    pen.ctx.beginPath();
    for (const [x, y] of line) pen.ctx.lineTo(x + dx, y + dy);
    pen.ctx.stroke();
  }
};
const chalkRound = (pen: Pen, color: string, x: number, y: number, r: number, from = 0, to = TAU) =>
  chalk(pen, color, Array.from({ length: 15 }, (_, i): Dot => {
    const [dx, dy] = polar(r * (1 + 0.04 * Math.sin(i * 2.4)), mix(from, to, i / 14));
    return [x + dx, y + dy];
  }));

const CHALKS: readonly ((pen: Pen, a: string, b: string, c: string) => void)[] = [
  // Sun
  (pen, a, b) => {
    chalkRound(pen, a, 0, 0, 0.32);
    for (let i = 0; i < 9; i++) chalk(pen, i % 2 ? a : b, [polar(0.43, (i / 9) * TAU), polar(0.66, (i / 9) * TAU + 0.04)]);
    for (const x of [-0.11, 0.11]) chalkRound(pen, b, x, -0.07, 0.02);
    chalkRound(pen, b, 0, 0, 0.17, 0.4, Math.PI - 0.4);
  },
  // Hopscotch
  (pen, a, b, c) => {
    const box = (x: number, y: number, color: string) => chalk(pen, color, [[x, y], [x + 0.31, y + 0.01], [x + 0.3, y + 0.31], [x - 0.01, y + 0.3]], true);
    box(-0.155, 0.62, a);
    box(-0.155, 0.31, b);
    box(-0.31, 0, c);
    box(0, 0, a);
    box(-0.155, -0.31, b);
    box(-0.31, -0.62, a);
    box(0, -0.62, c);
    chalkRound(pen, b, 0, -0.62, 0.31, Math.PI, TAU);
  },
  // House
  (pen, a, b, c) => {
    chalk(pen, a, [[-0.38, -0.02], [0.36, -0.04], [0.37, 0.52], [-0.37, 0.54]], true);
    chalk(pen, b, [[-0.5, -0.02], [0, -0.48], [0.5, -0.04]]);
    chalk(pen, c, [[-0.09, 0.52], [-0.09, 0.22], [0.1, 0.22], [0.1, 0.52]]);
    chalk(pen, c, [[-0.3, 0.1], [-0.16, 0.1], [-0.16, 0.24], [-0.3, 0.24]], true);
    chalkRound(pen, a, 0.36, -0.5, 0.08);
    chalkRound(pen, a, 0.46, -0.64, 0.1);
  },
  // Fish
  (pen, a, b, c) => {
    chalk(pen, a, [[-0.6, 0], [-0.3, -0.27], [0.1, -0.28], [0.34, 0], [0.1, 0.28], [-0.3, 0.27]], true);
    chalk(pen, b, [[0.34, 0], [0.62, -0.25], [0.56, 0], [0.62, 0.26]], true);
    for (const x of [-0.12, 0.05]) chalkRound(pen, c, x, 0, 0.17, -1, 1);
    chalkRound(pen, c, -0.38, -0.06, 0.035);
  },
  // Snail
  (pen, a, b, c) => {
    chalk(pen, a, Array.from({ length: 30 }, (_, i): Dot => {
      const [x, y] = polar(0.4 - i * 0.0125, i * 0.55);
      return [x + 0.08, y - 0.08];
    }));
    chalk(pen, b, [[0.52, 0.36], [-0.42, 0.34], [-0.58, 0.1], [-0.66, -0.12]]);
    chalk(pen, c, [[-0.66, -0.14], [-0.74, -0.34]]);
    chalk(pen, c, [[-0.62, -0.14], [-0.56, -0.36]]);
  },
  // Flower
  (pen, a, b, c) => {
    chalkRound(pen, b, 0, -0.26, 0.11);
    for (let i = 0; i < 6; i++) {
      const [x, y] = polar(0.24, (i / 6) * TAU);
      chalkRound(pen, a, x, y - 0.26, 0.12);
    }
    chalk(pen, c, [[0, 0.1], [0.03, 0.62]]);
    chalk(pen, c, [[0.02, 0.44], [0.24, 0.24], [0.3, 0.4], [0.02, 0.5]]);
  },
  // Rocket
  (pen, a, b, c) => {
    chalk(pen, a, [[0, -0.66], [0.19, -0.3], [0.19, 0.24], [-0.19, 0.24], [-0.19, -0.3]], true);
    chalk(pen, b, [[0.19, 0], [0.4, 0.3], [0.19, 0.24]]);
    chalk(pen, b, [[-0.19, 0], [-0.4, 0.3], [-0.19, 0.24]]);
    chalkRound(pen, c, 0, -0.18, 0.09);
    chalk(pen, c, [[-0.1, 0.3], [-0.04, 0.62], [0, 0.4], [0.06, 0.64], [0.1, 0.3]]);
  },
];

/** Sun shade with stripes from above */
const parasol = (pen: Pen, r: number, a: string, b: string, turn: number) => {
  const sides = 12;
  const { ink, pale } = pen.look;
  const dot = (i: number, k: number): Dot => polar(r * k, turn + (i / sides) * TAU);
  pen.form(a, (c) => {
    for (let i = 0; i < sides; i++) {
      c.lineTo(...dot(i, 1));
      c.quadraticCurveTo(...dot(i + 0.5, 0.96), ...dot(i + 1, 1));
    }
    c.closePath();
  });
  for (let i = 0; i < sides; i += 2) {
    pen.form(b, (c) => {
      c.moveTo(0, 0);
      c.lineTo(...dot(i, 1));
      c.quadraticCurveTo(...dot(i + 0.5, 0.96), ...dot(i + 1, 1));
      c.closePath();
    }, false);
  }
  // The side away from the sun
  pen.form(withAlpha(ink, 0.2), (c) => {
    c.moveTo(0, 0);
    c.arc(0, 0, r * 0.985, SUN - 1.35, SUN + 1.35);
    c.closePath();
  }, false);
  pen.ball(pale, 0, 0, r * 0.075);
};

const blobs = (pen: Pen, color: string, r: number, count: number, size: number, random: Rand, rim = true) => pen.form(color, (c) => {
  for (let i = 0; i < count; i++) {
    const [x, y] = polar(r * (0.92 + random() * 0.16), (i / count) * TAU);
    c.moveTo(x + size, y);
    c.arc(x, y, size, 0, TAU);
  }
  c.moveTo(r, 0);
  c.arc(0, 0, r, 0, TAU);
}, rim);

const standing = (x: number, y: number, person: Person, phase = 1) => ({ pen }: Scene) => castShadow(pen, x, y, HEIGHT, personShadow(person, phase));

/** Walks about the middle of the scene, with rolls that both passes repeat */
type Maker = (scene: Scene) => { shadow: () => void; body: () => void };

const CAFE: Maker = (scene) => {
  const { pen, random, colors: [a, b, c] } = scene;
  const turn = random() * TAU;
  const guests = [0, 1, 2, 3].map((i) => ({ angle: turn + (i / 4) * TAU + (random() - 0.5) * 0.3, here: random() < 0.75, person: scene.person({ sits: true, hands: [[0.32, -0.16], [0.34, 0.2]] }) }));
  return {
    shadow: () => {
      castShadow(pen, 0, 0, HEIGHT, (ctx) => {
        ctx.lineWidth = 0.06;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, 1.1);
        ctx.stroke();
      });
      pen.ball(withAlpha(pen.look.ink, pen.look.night ? 0.66 : 0.52), SHADOW[0] * 0.62, SHADOW[1] * 0.62, 0.76, 0.76, false);
    },
    body: () => {
      for (const { angle, here, person } of guests) {
        const [x, y] = polar(0.78, angle);
        seat(pen, x, y, angle + Math.PI, lerpColor(pen.look.stone, pen.look.pale, 0.5));
        if (here) walker(pen, x, y, angle + Math.PI, person, 0.5);
      }
      parasol(pen, 0.68, a, lerpColor(b, pen.look.pale, 0.72), turn);
      void c;
    },
  };
};

const TABLE: Maker = (scene) => {
  const { pen, random, colors: [a, b] } = scene;
  const turn = random() * TAU;
  const count = 2 + Math.floor(random() * 3);
  const guests = Array.from({ length: count }, (_, i) => ({ angle: turn + (i / count) * TAU, person: scene.person({ sits: true, hands: [[0.38, -0.18], [0.4, 0.22]] }) }));
  return {
    shadow: () => {
      pen.ball(withAlpha(pen.look.ink, pen.look.night ? 0.62 : 0.48), SHADOW[0] * 0.28, SHADOW[1] * 0.28, 0.42, 0.42, false);
      for (const { angle, person } of guests) {
        const [x, y] = polar(0.7, angle);
        castShadow(pen, x, y, HEIGHT * 0.72, personShadow(person, 1));
      }
    },
    body: () => {
      for (const { angle, person } of guests) {
        const [x, y] = polar(0.7, angle);
        seat(pen, x, y, angle + Math.PI, lerpColor(a, pen.look.ink, 0.3));
        walker(pen, x, y, angle + Math.PI, person, 0.56);
      }
      const { pale } = pen.look;
      pen.ball(pale, 0, 0, 0.42);
      pen.ctx.lineWidth = 0.05;
      pen.ctx.strokeStyle = b;
      pen.ctx.beginPath();
      pen.ctx.arc(0, 0, 0.34, 0, TAU);
      pen.ctx.stroke();
      for (const { angle } of guests) {
        const [x, y] = polar(0.22, angle);
        cup(pen, x, y, b);
      }
      pen.ball(a, 0, 0, 0.085);
      for (const [x, y] of [[0.03, -0.03], [-0.04, 0.02]]) pen.ball(lerpColor(a, pale, 0.5), x, y, 0.035, 0.035, false);
    },
  };
};

const STROLLERS: Maker = (scene) => {
  const { pen, random, colors: [a, b] } = scene;
  const turn = random() * TAU;
  const kind = Math.floor(random() * 4);
  const [one, two] = [scene.person(), scene.person()];
  const hold = polar(0.36, turn + Math.PI / 2);
  const steps = random() * TAU;
  if (kind === 0) {
    // Hand in hand with a child
    const [x, y] = [hold[0] * 0.98, hold[1] * 0.98];
    const parent: Person = { ...one, hands: [[0.2, -0.4], [0.08, 0.46]] };
    const child: Person = { ...two, child: true, hands: [[-0.02, -0.52], [0.2, 0.4]] };
    return {
      shadow: () => {
        standing(-x * 0.4, -y * 0.4, parent, steps)(scene);
        standing(x * 0.9, y * 0.9, child, steps)(scene);
      },
      body: () => {
        walker(pen, -x * 0.4, -y * 0.4, turn, parent, 0.72);
        walker(pen, x * 0.9, y * 0.9, turn, child, 0.8);
      },
    };
  }
  if (kind === 1) {
    // With a dog on a lead
    const dog = polar(0.62, turn + 0.25);
    const coat = lerpColor(pen.look.hairs[1], pen.look.pale, 0.3 * random());
    return {
      shadow: () => {
        standing(-dog[0] * 0.35, -dog[1] * 0.35, one, steps)(scene);
        castShadow(pen, dog[0], dog[1], HEIGHT, (c) => {
          c.beginPath();
          c.roundRect(-0.24, 0.16, 0.42, 0.17, 0.07);
          c.fill();
          for (const x of [-0.2, 0.12]) c.fillRect(x, 0, 0.055, 0.2);
          c.beginPath();
          c.arc(0.24, 0.36, 0.1, 0, TAU);
          c.fill();
        });
      },
      body: () => {
        walker(pen, -dog[0] * 0.35, -dog[1] * 0.35, turn, { ...one, hands: [[0.24, -0.4], [0.42, 0.3]] }, 0.72);
        const [fx, fy] = [Math.cos(turn), Math.sin(turn)];
        pen.line(a, 0.03, [[dog[0] * -0.35 + fx * 0.34 - fy * 0.2, dog[1] * -0.35 + fy * 0.34 + fx * 0.2], [dog[0] * 0.5, dog[1] * 0.5 + 0.06], dog]);
        pen.at(dog[0], dog[1], 0.42, turn, (p) => {
          p.line(coat, 0.1, [[-0.42, 0], [-0.62, 0.1], [-0.72, -0.08]], true);
          for (const [x, y] of [[0.24, -0.2], [0.24, 0.2], [-0.3, -0.2], [-0.3, 0.2]]) p.ball(coat, x, y, 0.12, 0.07);
          p.ball(coat, 0, 0, 0.46, 0.2);
          p.line(a, 0.08, [[0.34, -0.15], [0.34, 0.15]]);
          for (const y of [-0.2, 0.2]) p.ball(lerpColor(coat, p.look.ink, 0.4), 0.5, y, 0.14, 0.08);
          p.ball(coat, 0.54, 0, 0.2, 0.17);
          p.ball(coat, 0.72, 0, 0.11, 0.09);
          p.ball(p.look.ink, 0.82, 0, 0.045, 0.045, false);
        });
      },
    };
  }
  if (kind === 2) {
    // Still under an umbrella
    return {
      shadow: () => {
        standing(0, 0, one, steps)(scene);
        castShadow(pen, 0, 0, HEIGHT, (c) => {
          c.beginPath();
          c.moveTo(-0.52, 1.0);
          c.quadraticCurveTo(-0.4, 1.42, 0, 1.44);
          c.quadraticCurveTo(0.4, 1.42, 0.52, 1.0);
          c.closePath();
          c.fill();
        });
      },
      body: () => {
        walker(pen, 0, 0, turn, one, 0.72);
        pen.at(-Math.cos(turn) * 0.14, -Math.sin(turn) * 0.14, 1, turn, (p) => {
          p.form(b, (c) => {
            for (let i = 0; i < 8; i++) {
              const at = (k: number, r: number) => polar(r, ((i + k) / 8) * TAU);
              c.lineTo(...at(0, 0.42));
              c.quadraticCurveTo(...at(0.5, 0.33), ...at(1, 0.42));
            }
            c.closePath();
          });
          for (let i = 0; i < 8; i++) p.line(lerpColor(b, p.look.ink, 0.45), 0.02, [[0, 0], polar(0.41, (i / 8) * TAU)]);
          p.form(withAlpha(p.look.pale, 0.35), (c) => {
            c.moveTo(0, 0);
            c.arc(0, 0, 0.35, -turn + SUN + Math.PI - 0.7, -turn + SUN + Math.PI + 0.7);
            c.closePath();
          }, false);
          p.ball(p.look.pale, 0, 0, 0.035);
        });
      },
    };
  }
  // Two friends
  const [x, y] = [hold[0] * 0.95, hold[1] * 0.95];
  return {
    shadow: () => {
      standing(-x, -y, one, steps)(scene);
      standing(x, y, two, steps + 2)(scene);
    },
    body: () => {
      walker(pen, -x, -y, turn, one, 0.72);
      walker(pen, x, y, turn + 0.15, two, 0.72);
    },
  };
};

const PIGEONS: Maker = ({ pen, random, colors: [a, b], person }) => {
  const birds = Array.from({ length: 8 }, (_, i) => {
    const [x, y] = polar(0.36 + random() * 0.55, (i / 8) * TAU + random() * 0.5);
    return { x, y, turn: random() * TAU, open: random() < 0.3, color: random() < 0.5 ? a : b };
  });
  const crumbs = Array.from({ length: 12 }, () => polar(random() * 0.4, random() * TAU));
  void person;
  return {
    shadow: () => {
      for (const { x, y, open } of birds) {
        const far = open ? 0.3 : 0.1;
        pen.ball(withAlpha(pen.look.ink, pen.look.night ? 0.62 : 0.48), x + SHADOW[0] * far, y + SHADOW[1] * far, open ? 0.22 : 0.17, 0.09, false, SUN);
      }
    },
    body: () => {
      for (const [x, y] of crumbs) pen.ball(pen.look.pale, x, y, 0.022, 0.022, false);
      for (const { x, y, turn, open, color } of birds) pigeon(pen, x, y, turn, color, open);
    },
  };
};

const BIKE: Maker = (scene) => {
  const { pen, random, colors: [a, b] } = scene;
  // Across the light, where the shadow of the wheels is widest
  const turn = SUN + Math.PI / 2 + (random() - 0.5) * 0.5 + (random() < 0.5 ? Math.PI : 0);
  const rider = random() < 0.6;
  const person = scene.person({ hands: [[0.44, -0.28], [0.44, 0.28]], sits: true, dress: false });
  return {
    shadow: () => {
      castShadow(pen, 0, 0, HEIGHT * 1.35, (c) => {
        if (Math.cos(turn - SUN - Math.PI / 2) < 0) c.scale(-1, 1);
        bikeShadow(c);
        if (!rider) return;
        c.beginPath();
        c.moveTo(-0.16, 0.6);
        c.lineTo(-0.2, 0.96);
        c.lineTo(-0.04, 1.02);
        c.lineTo(0.3, 0.76);
        c.lineTo(0.27, 0.7);
        c.lineTo(0, 0.84);
        c.lineTo(0, 0.6);
        c.lineTo(0.1, 0.3);
        c.lineTo(0.03, 0.27);
        c.closePath();
        c.moveTo(0.06, 1.13);
        c.arc(-0.04, 1.13, 0.1, 0, TAU);
        c.fill();
      });
    },
    body: () => pen.at(0, 0, 0.72, turn, (p) => {
      drawBike(p, a, b);
      if (rider) p.at(-0.12, 0, 0.88, 0, (q) => drawPerson(q, person));
    }),
  };
};

const CHALKER: Maker = (scene) => {
  const { pen, random, colors: [a, b, c] } = scene;
  const kind = Math.floor(random() * CHALKS.length);
  const lean = (random() - 0.5) * 0.9;
  const side = random() < 0.5 ? -1 : 1;
  const child = scene.person({ child: true, sits: true, hands: [[0.5, -0.12], [0.2, 0.36]] });
  const tint = (color: string) => lerpColor(color, pen.look.pale, 0.45);
  return {
    shadow: () => {
      pen.at(-side * 0.12, 0, 1.12, lean, (p) => CHALKS[kind](p, pen.look.pale, tint(a), tint(b)));
      castShadow(pen, side * 0.86, 0.3, HEIGHT * 0.7, personShadow(child, 1));
    },
    body: () => {
      walker(pen, side * 0.86, 0.3, side > 0 ? Math.PI + 0.3 : -0.3, child, 0.92);
      [a, b, c].forEach((color, i) => pen.line(tint(color), 0.045, [[side * 0.66 + i * 0.07, 0.72], [side * 0.7 + i * 0.07, 0.8]], true));
    },
  };
};

const BALLOONS: Maker = (scene) => {
  const { pen, random, colors } = scene;
  const person = scene.person({ hands: [[0.28, -0.3], [0.1, 0.42]] });
  const turn = random() * TAU;
  const bunch = Array.from({ length: 7 }, (_, i) => {
    const [x, y] = i === 0 ? [0, 0] : polar(0.27, (i / 6) * TAU + turn);
    return [x - 0.16, y - 0.3, colors[i % 3]] as const;
  });
  return {
    shadow: () => {
      standing(0.1, 0.25, person)(scene);
      castShadow(pen, 0.1, 0.25, HEIGHT, (c) => {
        c.lineWidth = 0.02;
        c.beginPath();
        bunch.forEach((_, i) => {
          const [x, y] = [((i % 3) - 1) * 0.26, 1.55 + Math.floor(i / 3) * 0.26];
          c.moveTo(0.3, 0.5);
          c.lineTo(x, y);
        });
        c.stroke();
        c.beginPath();
        bunch.forEach((_, i) => {
          const [x, y] = [((i % 3) - 1) * 0.26, 1.55 + Math.floor(i / 3) * 0.26];
          c.moveTo(x + 0.15, y);
          c.ellipse(x, y, 0.15, 0.17, 0, 0, TAU);
        });
        c.fill();
      });
    },
    body: () => {
      walker(pen, 0.1, 0.25, turn, person, 0.72);
      for (const [x, y] of bunch) pen.line(pen.look.pale, 0.016, [[x, y], [0.1, 0.2]]);
      for (const [x, y, color] of bunch) {
        pen.ball(color, x, y, 0.17, 0.165);
        pen.ball(lerpColor(color, pen.look.pale, 0.7), x - 0.06, y - 0.06, 0.05, 0.035, false, -0.7);
      }
    },
  };
};

const FLOWERS: Maker = (scene) => {
  const { pen, random, colors } = scene;
  const seller = scene.person({ hands: [[0.34, -0.2], [0.3, 0.26]], hat: undefined });
  const buckets = Array.from({ length: 9 }, (_, i) => [((i % 3) - 1) * 0.36, (Math.floor(i / 3) - 1) * 0.34 - 0.12, random() * TAU] as const);
  return {
    shadow: () => {
      pen.box(withAlpha(pen.look.ink, pen.look.night ? 0.62 : 0.48), -0.5, -0.56, 1.16, 1.08, 0.06, false);
      standing(-0.1, 0.72, seller)(scene);
    },
    body: () => {
      const { ink, pale, leaf } = pen.look;
      pen.box(lerpColor(pen.look.hairs[1], pale, 0.35), -0.58, -0.64, 1.16, 1.08, 0.05);
      for (const y of [-0.28, 0.08]) pen.line(lerpColor(pen.look.hairs[1], ink, 0.3), 0.025, [[-0.56, y], [0.56, y]]);
      buckets.forEach(([x, y, turn], i) => {
        pen.ball(leaf, x, y, 0.155);
        for (let k = 0; k < 6; k++) {
          const [dx, dy] = k === 0 ? [0, 0] : polar(0.095, turn + (k / 5) * TAU);
          pen.ball(colors[i % 3], x + dx, y + dy, 0.058, 0.058, false);
          pen.ball(lerpColor(colors[i % 3], pale, 0.6), x + dx, y + dy, 0.022, 0.022, false);
        }
      });
      walker(pen, -0.1, 0.72, -Math.PI / 2, seller, 0.68);
    },
  };
};

const PLAYER: Maker = (scene) => {
  const { pen, random, colors: [a, b] } = scene;
  const person = scene.person({ hands: [[0.3, -0.36], [0.3, 0.36]], bag: undefined });
  const turn = Math.PI / 2 + (random() - 0.5);
  const steps = random() * TAU;
  const listener = scene.person({ child: true });
  return {
    shadow: () => {
      standing(0, -0.3, person, steps)(scene);
      standing(0.5, 0.55, listener, steps)(scene);
    },
    body: () => {
      const { ink, pale } = pen.look;
      pen.at(-0.25, 0.5, 1, turn - Math.PI / 2 + 0.2, (p) => {
        p.box(ink, -0.3, -0.16, 0.6, 0.32, 0.08);
        p.box(b, -0.25, -0.115, 0.5, 0.23, 0.05, false);
        for (const [x, y] of [[-0.14, 0.02], [0.02, -0.05], [0.12, 0.04], [-0.04, 0.05]]) p.ball(pale, x, y, 0.03, 0.03, false);
      });
      pen.at(0, -0.3, 0.76, turn, (p) => {
        drawPerson(p, person);
        // Accordion
        p.box(a, 0.24, -0.36, 0.2, 0.16, 0.03);
        p.box(a, 0.24, 0.2, 0.2, 0.16, 0.03);
        for (let i = 0; i < 5; i++) p.box(i % 2 ? pale : lerpColor(a, ink, 0.4), 0.25, -0.2 + i * 0.08, 0.18, 0.08, 0.01);
      });
      walker(pen, 0.5, 0.55, -2.1, listener, 0.8);
    },
  };
};

const LAMP: Maker = ({ pen, colors: [a], random }) => {
  const turn = random() * TAU;
  return {
    shadow: () => castShadow(pen, 0, 0, HEIGHT, (c) => {
      c.lineWidth = 0.07;
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(0, 1.5);
      c.moveTo(-0.3, 1.3);
      c.quadraticCurveTo(0, 1.5, 0.3, 1.3);
      c.stroke();
      c.beginPath();
      for (const x of [-0.3, 0, 0.3]) {
        const y = x === 0 ? 1.62 : 1.36;
        c.moveTo(x + 0.12, y);
        c.arc(x, y, 0.12, 0, TAU);
      }
      c.fill();
      c.fillRect(-0.12, 0, 0.24, 0.12);
    }),
    body: () => {
      const { ink, pale } = pen.look;
      pen.ball(ink, 0, 0, 0.17);
      const ends = [0, 1, 2].map((i) => polar(0.32, turn + (i / 3) * TAU));
      for (const end of ends) pen.line(ink, 0.06, [[0, 0], end]);
      for (const [x, y] of [...ends, [0, 0] as Dot]) {
        pen.ball(lerpColor(a, pale, 0.55), x, y, 0.125);
        pen.ball(pale, x - 0.03, y - 0.03, 0.06, 0.05, false);
      }
    },
  };
};

const TREE: Maker = ({ pen, random, colors: [a] }) => {
  const seed = [random(), random(), random()];
  const replay = (k: number) => {
    let i = 0;
    return () => roll(i++, k, Math.floor(seed[0] * 1e6));
  };
  const blossoms = Array.from({ length: 16 }, () => polar(0.62 * Math.sqrt(random()), random() * TAU));
  return {
    shadow: () => {
      castShadow(pen, 0, 0, HEIGHT, (c) => {
        c.lineWidth = 0.13;
        c.beginPath();
        c.moveTo(0, 0);
        c.lineTo(0, 0.7);
        c.stroke();
      });
      pen.at(SHADOW[0] * 0.62, SHADOW[1] * 0.62, 1, 0, (p) => blobs(p, withAlpha(p.look.ink, p.look.night ? 0.62 : 0.5), 0.62, 9, 0.24, replay(1), false));
    },
    body: () => {
      const { leaf, ink, pale } = pen.look;
      blobs(pen, lerpColor(leaf, ink, 0.4), 0.56, 9, 0.24, replay(1));
      pen.at(-SHADOW[0] * 0.09, -SHADOW[1] * 0.09, 1, 0.3, (p) => blobs(p, leaf, 0.4, 8, 0.2, replay(2), false));
      pen.at(-SHADOW[0] * 0.2, -SHADOW[1] * 0.2, 1, 0.7, (p) => blobs(p, lerpColor(leaf, pale, 0.32), 0.17, 6, 0.13, replay(3), false));
      blossoms.forEach(([x, y], i) => pen.ball(i % 3 ? lerpColor(a, pale, 0.4) : a, x, y, 0.045, 0.045, false));
    },
  };
};

const SPOTS: readonly (readonly [Maker, number])[] = [
  [CAFE, 0.2],
  [STROLLERS, 0.24],
  [PIGEONS, 0.12],
  [BIKE, 0.12],
  [CHALKER, 0.12],
  [TABLE, 0.08],
  [BALLOONS, 0.04],
  [FLOWERS, 0.04],
  [PLAYER, 0.04],
];

function drawFountain(pen: Pen, colors: readonly string[], turn: number, random: Rand) {
  const { look } = pen;
  const { ink, pale, sky } = look;
  const rim = lerpColor(ink, pale, 0.82);
  const eight = (r: number) => Array.from({ length: 8 }, (_, i) => polar(r, turn + ((i + 0.5) / 8) * TAU));
  pen.at(SHADOW[0] * 0.13, SHADOW[1] * 0.13, 1, 0, (p) => p.poly(withAlpha(ink, look.night ? 0.62 : 0.5), eight(1.02), false));
  pen.poly(rim, eight(1));
  for (const corner of eight(1)) pen.line(lerpColor(rim, ink, 0.4), 0.025, [[corner[0] * 0.84, corner[1] * 0.84], corner]);
  const water = lerpColor(sky, look.night ? ink : pale, 0.2);
  pen.poly(water, eight(0.84));
  const ripple = (r: number, alpha: number) => {
    pen.ctx.strokeStyle = withAlpha(pale, alpha);
    pen.ctx.lineWidth = Math.max(0.022, 1 / pen.pixel);
    pen.ctx.beginPath();
    pen.ctx.arc(0, 0, r, 0, TAU);
    pen.ctx.stroke();
  };
  for (const r of [0.7, 0.6, 0.5]) ripple(r, 0.65);
  for (let i = 0; i < 14; i++) {
    const [x, y] = polar(0.5 + random() * 0.25, random() * TAU);
    pen.ball(pick(colors, random()), x, y, 0.022, 0.022, false);
  }
  castShadow(pen, 0, 0, 0.42, (c) => {
    c.beginPath();
    c.ellipse(0, 0.6, 0.75, 0.62, 0, 0, TAU);
    c.fill();
  });
  pen.form(rim, (c) => {
    for (let i = 0; i < 12; i++) {
      c.lineTo(...polar(0.36, turn + (i / 12) * TAU));
      c.quadraticCurveTo(...polar(0.43, turn + ((i + 0.5) / 12) * TAU), ...polar(0.36, turn + ((i + 1) / 12) * TAU));
    }
    c.closePath();
  });
  pen.ball(water, 0, 0, 0.29);
  ripple(0.2, 0.7);
  pen.ball(rim, 0, 0, 0.1);
  // Jets fall outwards into the basin.
  const jet = lerpColor(sky, pale, 0.72);
  for (let i = 0; i < 8; i++) {
    const angle = turn + (i / 8) * TAU;
    pen.line(jet, 0.05, [polar(0.36, angle), polar(0.5, angle + 0.05), polar(0.6, angle)]);
    for (let k = 0; k < 3; k++) {
      const [x, y] = polar(0.6 + random() * 0.08, angle + (random() - 0.5) * 0.22);
      pen.ball(pale, x, y, 0.024, 0.024, false);
    }
  }
  for (let i = 0; i < 10; i++) {
    const [x, y] = polar(0.05 + random() * 0.16, random() * TAU);
    pen.ball(pale, x, y, 0.024, 0.024, false);
  }
}

/** Sky and roofs upside down in what the rain left */
function drawPuddle(pen: Pen, random: Rand, w: number, h: number, colors: readonly string[]) {
  const { ctx, look } = pen;
  const { ink, pale, sky, night } = look;
  const points = Array.from({ length: 9 }, (_, i): Dot => {
    const angle = (i / 9) * TAU;
    const r = 0.72 + random() * 0.42;
    return [Math.cos(angle) * w * r, Math.sin(angle) * h * r];
  });
  const trace = () => {
    ctx.beginPath();
    const mid = (a: Dot, b: Dot): Dot => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    ctx.moveTo(...mid(points[8], points[0]));
    points.forEach((point, i) => ctx.quadraticCurveTo(...point, ...mid(point, points[(i + 1) % 9])));
    ctx.closePath();
  };
  trace();
  ctx.lineWidth = Math.max(0.07, 2.5 / pen.pixel);
  ctx.strokeStyle = withAlpha(ink, 0.3);
  ctx.stroke();
  const fill = ctx.createLinearGradient(0, -h, 0, h);
  const deep = night ? lerpColor(sky, ink, 0.35) : lerpColor(sky, pale, 0.1);
  fill.addColorStop(0, withAlpha(deep, 0.94));
  fill.addColorStop(1, withAlpha(lerpColor(deep, pale, 0.55), 0.94));
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.save();
  ctx.clip();
  // Houses along the far rim, hanging down
  let x = -w * 1.2;
  let i = 0;
  while (x < w * 1.2) {
    const wide = 0.2 + random() * 0.16;
    const down = -h * 0.45 + random() * h * 0.5;
    const wall = lerpColor(colors[i++ % colors.length], ink, 0.3);
    ctx.fillStyle = wall;
    ctx.beginPath();
    ctx.moveTo(x, -h * 1.4);
    ctx.lineTo(x, down);
    ctx.lineTo(x + wide / 2, down + wide * (0.35 + random() * 0.6));
    ctx.lineTo(x + wide, down);
    ctx.lineTo(x + wide, -h * 1.4);
    ctx.fill();
    ctx.fillStyle = lerpColor(wall, pale, 0.65);
    for (const k of [0.22, 0.58]) ctx.fillRect(x + wide * k, down - 0.13, wide * 0.2, 0.09);
    x += wide + 0.015;
  }
  ctx.fillStyle = withAlpha(pale, 0.85);
  const cloud: Dot = [(random() - 0.5) * w, h * (0.35 + random() * 0.2)];
  ctx.beginPath();
  for (const [dx, dy, r] of [[-0.16, 0, 0.09], [0, 0.03, 0.13], [0.17, 0, 0.1]]) {
    ctx.moveTo(cloud[0] + dx + r, cloud[1] + dy);
    ctx.ellipse(cloud[0] + dx, cloud[1] + dy, r, r * 0.72, 0, 0, TAU);
  }
  ctx.fill();
  ctx.restore();
  trace();
  ctx.lineWidth = Math.max(0.025, 1 / pen.pixel);
  ctx.strokeStyle = withAlpha(pale, 0.9);
  ctx.stroke();
}

const drawCover = (pen: Pen, turn: number, kind: number) => {
  const { ink, pale } = pen.look;
  const iron = lerpColor(ink, pale, 0.22);
  const light = lerpColor(ink, pale, 0.5);
  pen.ball(iron, 0, 0, 1);
  const { ctx } = pen;
  ctx.strokeStyle = light;
  ctx.lineWidth = Math.max(0.1, 1 / pen.pixel);
  ctx.beginPath();
  ctx.arc(0, 0, 0.82, 0, TAU);
  if (kind < 0.5) {
    for (let i = 0; i < 8; i++) {
      ctx.moveTo(...polar(0.28, turn + (i / 8) * TAU));
      ctx.lineTo(...polar(0.66, turn + (i / 8) * TAU));
    }
    ctx.moveTo(0.14, 0);
    ctx.arc(0, 0, 0.14, 0, TAU);
  } else {
    for (const k of [-0.42, -0.14, 0.14, 0.42]) {
      const reach = Math.sqrt(0.5 - k * k);
      const [[ax, ay], [bx, by]] = [[-reach, k], [reach, k]];
      ctx.moveTo(ax * Math.cos(turn) - ay * Math.sin(turn), ax * Math.sin(turn) + ay * Math.cos(turn));
      ctx.lineTo(bx * Math.cos(turn) - by * Math.sin(turn), bx * Math.sin(turn) + by * Math.cos(turn));
    }
  }
  ctx.stroke();
};

// ── The square ──────────────────────────────────────────────────────────────

/** Sizes in shorter picture sides at granularity 1 */
const SQUARE: Dot = [1.16, 0.92];
const FAN = 0.165;
const SPOT = 0.32;
const BASIN = 0.175;

interface Round {
  x: number;
  y: number;
  r: number;
  kind: number;
  turn: number;
  tones: readonly [number, number, number];
  centre: 'fountain' | 'tree' | 'cover' | 'bare';
}

// scheme-mode: ramp — stones between the darkest and the palest colour, foregrounds tint fans, stars, sunshades and clothes
export const cobblestoneFanPlaza: PatternGenerator = {
  name: 'cobblestone-fan-plaza',
  displayName: 'Cobblestone Fan Plaza',
  description:
    'A town square seen from above after the rain, paved in fans, waves and stars of small stones. Puddles hold the sky, long shadows cross café tables, pigeons, bikes and chalk drawings. Cobbles, setts, piazza, street life.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const paving = getParam(options, paramDefs, 'paving');
    const townLife = getParam(options, paramDefs, 'townLife');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const look = lookOf(bg, fgColors);
    const unit = Math.min(width, height) / granularity;
    const seed = Math.floor(whole() * 1e9);
    const turn = (whole() - 0.5) * 1.3;
    const shift: Dot = [(whole() - 0.5) * SQUARE[0], (whole() - 0.5) * SQUARE[1]];
    const first = Math.floor(whole() * look.brights.length);
    const bright = (i: number) => look.brights[mod(first + i, look.brights.length)];
    const inPicture = pictureTest({ width, height }, { unit });

    ctx.fillStyle = lerpColor(look.stone, look.ink, look.night ? 0.5 : 0.3);
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // The ground is turned, things on it stand straight in the light.
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const toPicture = (x: number, y: number): Dot => [(x + shift[0]) * cos - (y + shift[1]) * sin, (x + shift[0]) * sin + (y + shift[1]) * cos];
    const toGround = (x: number, y: number): Dot => [x * cos + y * sin - shift[0], -x * sin + y * cos - shift[1]];
    const inView = (margin: number) => (x: number, y: number) => {
      const [px, py] = toPicture(x, y);
      return inPicture(px, py, margin);
    };
    const [hw, hh] = [width / unit / 2, height / unit / 2];
    const corners = [toGround(-hw, -hh), toGround(hw, -hh), toGround(hw, hh), toGround(-hw, hh)];
    const [left, right] = [Math.min(...corners.map(([x]) => x)), Math.max(...corners.map(([x]) => x))];
    const [top, bottom] = [Math.min(...corners.map(([, y]) => y)), Math.max(...corners.map(([, y]) => y))];

    const stone = Math.max(7 / unit, 0.0235 * stoneSize);
    const rows = Math.max(3, Math.round(FAN / stone));
    const deep = FAN / rows;

    // ── Rosettes, bands of waves, covers
    const rounds: Round[] = [];
    for (let j = Math.floor(top / SQUARE[1]) - 1; j <= Math.ceil(bottom / SQUARE[1]) + 1; j++) {
      for (let i = Math.floor(left / SQUARE[0]) - 1; i <= Math.ceil(right / SQUARE[0]) + 1; i++) {
        const random = place(1, i, j);
        const x = (i + (mod(j, 2) ? 0.5 : 0) + (random() - 0.5) * 0.12) * SQUARE[0];
        const y = (j + (random() - 0.5) * 0.06) * SQUARE[1];
        const [kind, size, spin, tint] = [Math.floor(random() * ROSETTES.length), random(), random() * TAU, Math.floor(random() * 3)];
        const fountain = mod(i + j, 2) === 1;
        const reach = Math.max(mix(0.1, 0.29, paving) + 0.05 * size, fountain ? BASIN + 0.03 : 0);
        rounds.push({ x, y, r: Math.round(reach / deep) * deep, kind, turn: spin, tones: [3, 4 + tint, 4 + ((tint + 1) % 3)], centre: fountain ? 'fountain' : size < 0.3 ? 'tree' : 'bare' });
      }
    }
    const rosettes = rounds.filter(({ x, y, r }) => inView(r + 0.7)(x, y));
    rounds.splice(0, rounds.length, ...rosettes);
    for (let j = Math.floor(top / 0.46) - 1; j <= Math.ceil(bottom / 0.46) + 1; j++) {
      for (let i = Math.floor(left / 0.46) - 1; i <= Math.ceil(right / 0.46) + 1; i++) {
        const random = place(2, i, j);
        const [x, y, chance, spin, kind] = [(i + 0.2 + random() * 0.6) * 0.46, (j + 0.2 + random() * 0.6) * 0.46, random(), random() * TAU, random()];
        if (chance > 0.42 || !inView(0.5)(x, y) || rosettes.some((round) => Math.hypot(round.x - x, round.y - y) < round.r + 0.12)) continue;
        rounds.push({ x, y, r: Math.max(0.036, deep * 1.4), kind, turn: spin, tones: [3, 3, 3], centre: 'cover' });
      }
    }
    const bandHalf = Math.max(2, Math.round(mix(0.03, 0.082, paving) / deep)) * deep;
    const [bend, bendPhase] = [0.035 + whole() * 0.03, whole() * TAU];
    const bandAt = (x: number) => bend * Math.sin(x * 3.1 + bendPhase);
    const bands: number[] = [];
    for (let j = Math.floor(top / SQUARE[1]) - 1; j <= Math.ceil(bottom / SQUARE[1]) + 1; j++) if (mod(j, 2) === 0) bands.push((j + 0.5) * SQUARE[1]);
    const nearRound = (x: number, y: number, list: readonly Round[]) => list.some((round) => Math.hypot(round.x - x, round.y - y) < round.r + deep * 1.45);
    const nearBand = (x: number, y: number, extra: number) => bands.some((band) => Math.abs(y - band - bandAt(x)) < bandHalf + deep * extra);

    // Stones: plain, two tinted fans, white, three for ornaments, dark
    const tint = (color: string, by: number) => lerpColor(look.stone, color, by);
    const tones = [
      look.stone,
      tint(bright(0), mix(0.12, 0.45, paving)),
      tint(bright(1), mix(0.1, 0.4, paving)),
      lerpColor(look.stone, look.pale, 0.72),
      tint(bright(0), mix(0.4, 0.9, paving)),
      tint(bright(1), mix(0.4, 0.9, paving)),
      tint(bright(2), mix(0.4, 0.9, paving)),
      lerpColor(look.stone, look.ink, look.night ? 0.76 : 0.52),
    ];
    const DARK = 7;
    const wet = Array.from({ length: 4 }, () => [whole() * TAU, 2.4 + whole() * 3, whole() * TAU] as const);
    const wetness = (x: number, y: number) => 0.5 + wet.reduce((sum, [angle, pace, phase]) => sum + Math.sin((x * Math.cos(angle) + y * Math.sin(angle)) * pace + phase), 0) / 5;
    const onPicture = inView(deep * 2);
    const floor = new Paving(ctx, tones, unit, turn, seed, wetness, onPicture);

    // Fans, each the full circle above the fans in front of it
    const order = Math.floor(whole() * 3);
    for (let j = Math.floor(top / FAN) - 2; j <= Math.ceil(bottom / FAN) + 1; j++) {
      for (let i = Math.floor(left / FAN / 2) - 1; i <= Math.ceil(right / FAN / 2) + 1; i++) {
        const [cx, cy] = [(i * 2 + mod(j, 2)) * FAN, j * FAN];
        if (!inView(FAN * 1.1)(cx, cy)) continue;
        const near = rounds.filter((round) => Math.hypot(round.x - cx, round.y - cy) < round.r + FAN + deep * 2);
        const inner = order === 0 ? mod(j, 3) : order === 1 ? mod(i + j, 3) : Math.floor(roll(i, j, seed) * 3);
        for (let k = 0; k < rows; k++) {
          const r = (k + 0.5) * deep - (k === 0 ? deep / 2 : 0);
          const count = k === 0 ? 1 : Math.max(5, Math.round((TAU * r) / (deep * 1.12)));
          for (let n = 0; n < count; n++) {
            const angle = ((n + roll(i * 31 + k, j, seed + 5)) / count) * TAU;
            const [x, y] = [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r];
            if (Math.hypot(x - cx - FAN, y - cy - FAN) < FAN + deep * 0.35 || Math.hypot(x - cx + FAN, y - cy - FAN) < FAN + deep * 0.35) continue;
            if (!onPicture(x, y) || nearBand(x, y, 1.45) || nearRound(x, y, near)) continue;
            const tone = k === rows - 1 ? DARK : k === rows - 2 ? 3 : k % 3 === 2 ? 0 : inner;
            floor.lay(x, y, angle + Math.PI / 2, (TAU * Math.max(r, deep * 0.2)) / count || deep, deep, tone);
          }
        }
      }
    }
    // Bands with waves
    for (const band of bands) {
      const steps = Math.round(bandHalf / deep);
      const near = rounds.filter((round) => Math.abs(round.y - band) < round.r + bandHalf + bend + deep * 4);
      for (let row = -steps - 1; row <= steps; row++) {
        const v = (row + 0.5) * deep;
        const edge = row === -steps - 1 || row === steps;
        const long = deep * (edge ? 1.7 : 1.08);
        for (let n = Math.floor(left / long) - 1; n <= Math.ceil(right / long) + 1; n++) {
          const x = (n + (mod(row, 2) ? 0.5 : 0)) * long;
          const y = band + bandAt(x) + v;
          if (!onPicture(x, y) || nearRound(x, y, near)) continue;
          const wave = Math.sin(x * 17 + Math.sin(x * 17) * 0.4) * 0.72;
          floor.lay(x, y, Math.atan(bend * 3.1 * Math.cos(x * 3.1 + bendPhase)), long, deep, edge ? DARK : v / bandHalf < wave ? 4 : 3);
        }
      }
    }
    // Rosettes and the rings around covers
    for (const round of rounds) {
      if (!inView(round.r + deep * 2)(round.x, round.y)) continue;
      const count = Math.round(round.r / deep);
      for (let k = count; k >= 0; k--) {
        const r = round.r + deep * 0.5 - (count - k) * deep;
        if (r < deep * 0.4 || (round.centre === 'cover' && k < count)) break;
        const edge = k === count;
        const n = Math.max(6, Math.round((TAU * r) / (deep * (edge && round.centre !== 'cover' ? 1.6 : 1.08))));
        for (let i = 0; i < n; i++) {
          const angle = ((i + (k % 2) * 0.5) / n) * TAU;
          const tone = edge ? DARK : round.tones[ROSETTES[round.kind](r / round.r, angle + round.turn)];
          floor.lay(round.x + Math.cos(angle) * r, round.y + Math.sin(angle) * r, angle + Math.PI / 2, (TAU * r) / n, deep, tone);
        }
      }
    }
    ctx.save();
    ctx.rotate(turn);
    ctx.translate(...shift);
    floor.paint(look);
    ctx.restore();

    // ── Everything on the ground
    const pen = new Pen(ctx, look, unit);
    const shadows: (() => void)[] = [];
    const bodies: (() => void)[] = [];
    const colorsAt = (random: Rand): readonly [string, string, string] => {
      const start = Math.floor(random() * look.brights.length);
      return [bright(start), bright(start + 1), bright(start + 2)];
    };
    const put = (x: number, y: number, size: number, maker: Maker, random: Rand) => {
      const colors = colorsAt(random);
      const person = (extra?: Partial<Person>): Person => {
        const start = Math.floor(random() * look.brights.length);
        const [hat, bag, dress, skin, hair] = [random(), random(), random(), random(), random()];
        return {
          coat: bright(start),
          legs: lerpColor(bright(start + 1), look.ink, 0.55),
          skin: pick(look.skins, skin),
          hair: pick(look.hairs, hair),
          hat: hat < 0.3 ? bright(start + 2) : undefined,
          bag: bag < 0.3 ? bright(start + 1) : undefined,
          dress: dress < 0.4,
          ...extra,
        };
      };
      pen.at(x, y, size, 0, (p) => {
        const parts = maker({ pen: p, random, colors, person });
        shadows.push(() => pen.at(x, y, size, 0, parts.shadow));
        bodies.push(() => pen.at(x, y, size, 0, parts.body));
      });
    };

    for (const round of rounds) {
      const [x, y] = toPicture(round.x, round.y);
      if (!inPicture(x, y, 0.5)) continue;
      if (round.centre === 'cover') {
        pen.at(x, y, round.r - deep * 0.15, 0, (p) => drawCover(p, round.turn, round.kind));
      } else if (round.centre === 'fountain') {
        const random = place(4, Math.round(round.x * 64), Math.round(round.y * 64));
        bodies.push(() => pen.at(x, y, BASIN, 0, (p) => drawFountain(p, look.brights, round.turn, random)));
      } else if (round.centre === 'tree') {
        put(x, y, 0.16, TREE, place(4, Math.round(round.x * 64), Math.round(round.y * 64)));
      } else {
        put(x, y, 0.15, LAMP, place(4, Math.round(round.x * 64), Math.round(round.y * 64)));
      }
    }
    for (let j = Math.floor(top / SPOT) - 1; j <= Math.ceil(bottom / SPOT) + 1; j++) {
      for (let i = Math.floor(left / SPOT) - 1; i <= Math.ceil(right / SPOT) + 1; i++) {
        const random = place(3, i, j);
        const [gx, gy] = [(i + 0.5 + (mod(j, 2) ? 0.5 : 0) + (random() - 0.5) * 0.2) * SPOT, (j + 0.5 + (random() - 0.5) * 0.2) * SPOT];
        const [chance, which, size, puddle] = [random(), random(), random(), random()];
        if (!inView(0.42)(gx, gy)) continue;
        const [x, y] = toPicture(gx, gy);
        const taken = rounds.some((round) => round.centre !== 'cover' && Math.hypot(round.x - gx, round.y - gy) < (round.centre === 'fountain' ? BASIN : round.centre === 'tree' ? 0.15 : 0.06) + 0.13);
        if (taken) continue;
        let left = which;
        const [maker] = SPOTS.find(([, share]) => (left -= share) < 0) ?? SPOTS[1];
        // Nobody draws with chalk in the water.
        if (puddle < 0.3 && maker !== CHALKER) {
          const [angle, far] = [random() * TAU, 0.07 + random() * 0.05];
          pen.at(x + Math.cos(angle) * far, y + Math.sin(angle) * far, 0.15, 0, (p) => drawPuddle(p, random, 0.75 + size * 0.5, 0.42 + size * 0.2, [bright(i), bright(i + 1), bright(i + 2)]));
        }
        if (chance > 0.25 + 0.75 * townLife) continue;
        put(x, y, 0.148 + size * 0.014, maker, random);
      }
    }
    for (const draw of shadows) draw();
    for (const draw of bodies) draw();
    ctx.restore();
  },
};
