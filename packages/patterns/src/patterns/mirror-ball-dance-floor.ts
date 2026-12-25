import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ballSize', label: 'Mirror Ball Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spotlights', label: 'Spots of Light', min: 0.35, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const wrap = (i: number, n: number) => ((i % n) + n) % n;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

// ── Drawing ─────────

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Points along a smooth line, with a width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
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
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

const star = (pen: Pen, color: string, x: number, y: number, r: number, rim = 0, turn = 0) => pen.poly(color, Array.from({ length: 10 }, (_, k): Dot => polar(k % 2 ? r * 0.44 : r, k * 0.6283 - 1.571 + turn, x, y)), rim);

// ── People, one unit tall, their feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Trousers, or a skirt whose hem swings */
  skirt: boolean;
  /** Which hair, 0 to 6; 6 is a beard */
  style: number;
  /** Stripes, dots or a plain top */
  cloth?: number;
  /** A child has a larger head */
  child?: boolean;
}

/** Clothes from twelve random numbers; they stand out from the skin and from what lies behind. */
function wearOf(look: Look, own: readonly number[], behind: string): Wear {
  const { brights, pale, ink } = look;
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.35;
  const shown = brights.filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), pick(pool, own[2] * 0.5), pale, ink], 85);
  const low = distinct(top, [pick(pool, own[3]), pick(pool, own[4]), clear(ink) ? lerpColor(ink, pale, 0.14) : pale, pale, ink], 85);
  return {
    skin,
    hair: pick(look.hairs, own[5]),
    top,
    low,
    trim: distinct(top, [pick(brights, own[6]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(brights, own[7]), pale], 60),
    skirt: own[8] < 0.32,
    style: Math.floor(own[9] * 6.4),
    cloth: Math.floor(own[10] * 5),
    child: own[11] < 0.3,
  };
}

interface Stance {
  hip: Dot;
  neck: Dot;
  /** Knee and ankle: the leg behind, then the leg in front */
  legs: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Elbow and hand: the arm behind, then the arm in front */
  arms: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Where the face looks: -1 left, 1 right, 0 to us */
  face: number;
}

type Mood = 'smile' | 'open' | 'closed' | 'sour';

/** Head with its centre at the origin, 0.15 tall */
function drawHead(pen: Pen, { skin, hair, style }: Pick<Wear, 'skin' | 'hair' | 'style'>, face: number, mood: Mood = 'smile') {
  const { look, pixel } = pen;
  if (style === 2 || style === 5) {
    const drop = style === 2 ? 0.17 : 0.1;
    for (const side of [-1, 1]) pen.form(hair, (c) => {
      c.moveTo(side * 0.03, -0.06);
      c.lineTo(side * 0.074, -0.03);
      c.bezierCurveTo(side * 0.105, drop * 0.5, side * 0.075, drop * 0.8, side * 0.1, drop);
      c.quadraticCurveTo(side * 0.05, drop * 1.12, side * 0.034, drop * 0.72);
      c.closePath();
    });
  }
  if (style === 3) pen.ball(hair, -face * 0.045, -0.1, 0.038);
  if (style === 4) for (let i = 0; i < 9; i++) pen.ball(hair, Math.cos(i * 0.52 + 2.6) * 0.066, -0.02 + Math.sin(i * 0.52 + 2.6) * 0.07, 0.026);
  pen.ball(skin, 0, 0, 0.066, 0.075);
  if (style === 6) pen.form(hair, (c) => {
    c.moveTo(-0.066, 0);
    c.bezierCurveTo(-0.07, 0.12, 0.07, 0.12, 0.066, 0);
    c.quadraticCurveTo(face * 0.02, 0.05, -0.066, 0);
  });
  else pen.form(hair, (c) => {
    c.moveTo(-0.07, 0.012 + face * 0.014);
    c.bezierCurveTo(-0.09, -0.105, 0.09, -0.105, 0.07, 0.012 - face * 0.014);
    c.quadraticCurveTo(0.045, -0.036, face * 0.03, -0.034);
    c.quadraticCurveTo(-0.04, -0.03, -0.07, 0.012 + face * 0.014);
  });
  if (pixel < 60) return;
  const fx = face * 0.02;
  const line = look.ink;
  for (const side of [-1, 1]) {
    if (mood === 'closed') pen.arc(line, 0.0075, fx + side * 0.025, 0.002, 0.011, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(line, fx + side * 0.024, 0.005, 0.0085, 0.0105);
    pen.disc(lerpColor(skin, near(look, 8, 0.6), 0.55), fx + side * 0.041, 0.026, 0.011, 0.008);
  }
  if (style === 6) return;
  if (mood === 'open') pen.disc(line, fx, 0.038, 0.013, 0.016);
  else if (mood === 'sour') pen.arc(line, 0.0075, fx, 0.05, 0.016, 1.2 * Math.PI, 1.8 * Math.PI);
  else pen.arc(line, 0.0075, fx, 0.026, 0.018, 0.12 * Math.PI, 0.88 * Math.PI);
}

interface Extras {
  mood?: Mood;
  /** Drawn on the head, on the chest, or in a hand; the pen stands at that place */
  head?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  back?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

type Hat = (pen: Pen, color: string, trim: string) => void;
/** Hats on a head whose centre is the origin */
const HATS = {
  beanie: (pen, color, trim) => {
    pen.form(color, (c) => {
      c.moveTo(-0.07, -0.03);
      c.bezierCurveTo(-0.07, -0.13, 0.07, -0.13, 0.07, -0.03);
      c.closePath();
    });
    pen.limb(trim, [[-0.066, -0.028], [0, -0.034], [0.066, -0.028]], [0.017, 0.017, 0.017]);
    pen.ball(trim, 0, -0.118, 0.026);
  },
  top: (pen, color, trim) => {
    pen.box(color, -0.056, -0.18, 0.112, 0.14, 0.01);
    pen.flat(trim, -0.054, -0.075, 0.108, 0.024);
    pen.limb(color, [[-0.095, -0.042], [0.095, -0.042]], [0.011, 0.011]);
  },
  wrap: (pen, color, trim) => {
    pen.blob(color, [[-0.075, -0.012], [-0.09, -0.09], [-0.02, -0.15], [0.07, -0.12], [0.078, -0.014], [0, -0.045]]);
    pen.curve(trim, 0.014, [[-0.074, -0.05], [0, -0.075], [0.074, -0.052]]);
    pen.curve(trim, 0.012, [[-0.05, -0.11], [0.01, -0.105], [0.06, -0.09]]);
    pen.ball(color, 0.045, -0.135, 0.032);
  },
} satisfies Record<string, Hat>;

const STAND: Stance = {
  hip: [0, -0.46],
  neck: [0, -0.78],
  legs: [[[-0.045, -0.24], [-0.05, -0.036]], [[0.045, -0.24], [0.05, -0.036]]],
  arms: [[[-0.14, -0.62], [-0.1, -0.47]], [[0.14, -0.62], [0.1, -0.47]]],
  face: 0,
};

/** A stance made from another one */
const posed = (base: Stance, change: Partial<Stance>): Stance => ({ ...base, ...change });

/** Animal heads with a radius of about 1, seen from the front */
type Beast = (pen: Pen, color: string, trim: string, mood?: Mood) => void;

/** Eyes and cheeks for an animal head */
function beastFace(pen: Pen, color: string, mood: Mood | undefined, gap: number, y: number, r = 0.13) {
  const { look } = pen;
  const line = contrastRatio(color, look.ink) >= 1.9 ? look.ink : look.pale;
  if (pen.pixel < 5) return line;
  for (const s of [-1, 1]) {
    if (mood === 'closed') pen.arc(line, 0.1, s * gap, y, r * 1.3, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (mood === 'sour') pen.line(line, 0.14, [s * gap - r * 1.3, y], [s * gap + r * 1.3, y]);
    else pen.disc(line, s * gap, y, r, r * 1.25);
  }
  return line;
}

/** Pale snout with a nose and a mouth */
function beastSnout(pen: Pen, color: string, mood: Mood | undefined, y: number, rx: number, ry: number) {
  const { look } = pen;
  const pad = light(look, color, 0.62);
  pen.disc(pad, 0, y, rx, ry);
  const line = contrastRatio(pad, look.ink) >= 1.9 ? look.ink : look.pale;
  pen.disc(line, 0, y - ry * 0.45, rx * 0.3, ry * 0.26);
  if (mood === 'open') pen.disc(line, 0, y + ry * 0.35, rx * 0.24, ry * 0.34);
  else pen.curve(line, 0.09, [[-rx * 0.42, y + ry * 0.24], [-rx * 0.16, y + ry * 0.42], [0, y + ry * 0.06], [rx * 0.16, y + ry * 0.42], [rx * 0.42, y + ry * 0.24]]);
}
const BEASTS = {
  cat: (pen, color, trim, mood) => {
    for (const s of [-1, 1]) {
      pen.poly(color, [[s * 0.92, -0.3], [s * 0.92, -1.25], [s * 0.2, -0.8]]);
      pen.facet(trim, [s * 0.78, -0.52], [s * 0.78, -1.0], [s * 0.42, -0.76]);
    }
    pen.ball(color, 0, 0, 1.02, 0.88);
    const line = beastFace(pen, color, mood, 0.42, -0.08, 0.14);
    beastSnout(pen, color, mood, 0.38, 0.4, 0.28);
    for (const s of [-1, 1]) for (const y of [0.28, 0.46]) pen.line(line, 0.05, [s * 0.6, y], [s * 1.25, y + (y - 0.37) * 1.2]);
    for (const x of [-0.2, 0, 0.2]) pen.line(trim, 0.1, [x, -0.8], [x * 0.8, -0.52]);
  },
  frog: (pen, color, trim, mood) => {
    const { look } = pen;
    for (const s of [-1, 1]) pen.ball(color, s * 0.56, -0.66, 0.38);
    pen.ball(color, 0, 0.06, 1.12, 0.84);
    pen.disc(trim, 0, 0.6, 0.6, 0.22);
    const line = contrastRatio(color, look.ink) >= 1.9 ? look.ink : look.pale;
    for (const s of [-1, 1]) {
      if (mood === 'closed' || mood === 'sour') pen.arc(line, 0.1, s * 0.56, -0.7, 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
      else {
        pen.disc(look.pale, s * 0.56, -0.7, 0.25);
        pen.disc(look.ink, s * 0.54, -0.68, 0.14);
      }
    }
    if (mood === 'open') pen.disc(line, 0, 0.24, 0.3, 0.24);
    else pen.curve(line, 0.1, [[-0.7, 0.04], [-0.3, 0.3], [0.3, 0.3], [0.7, 0.04]]);
  },
  fox: (pen, color, trim, mood) => {
    for (const s of [-1, 1]) {
      pen.poly(color, [[s * 0.96, -0.2], [s * 0.98, -1.35], [s * 0.22, -0.72]]);
      pen.facet(trim, [s * 0.84, -0.55], [s * 0.86, -1.06], [s * 0.5, -0.76]);
    }
    pen.blob(color, [[-1.05, -0.12], [-0.5, -0.8], [0.5, -0.8], [1.05, -0.12], [0.5, 0.55], [0, 0.98], [-0.5, 0.55]]);
    for (const s of [-1, 1]) pen.blob(light(pen.look, color, 0.72), [[s * 0.98, 0], [s * 0.42, 0.16], [0, 0.84], [s * 0.45, 0.5]], 0);
    const line = beastFace(pen, color, mood, 0.4, -0.08, 0.13);
    pen.disc(line, 0, 0.86, 0.17, 0.14);
  },
  penguin: (pen, color, trim, mood) => {
    const { look } = pen;
    pen.ball(color, 0, 0, 0.92, 0.94);
    for (const s of [-1, 1]) pen.disc(look.pale, s * 0.3, 0.1, 0.42, 0.56);
    for (const s of [-1, 1]) pen.disc(look.ink, s * 0.3, -0.06, 0.12, mood === 'closed' || mood === 'sour' ? 0.05 : 0.16);
    pen.poly(trim, [[-0.24, 0.2], [0.24, 0.2], [0, 0.56]]);
  },
  robot: (pen, color, trim, mood) => {
    const { look } = pen;
    pen.line(look.ink, 0.12, [0, -0.7], [0, -1.2]);
    pen.ball(trim, 0, -1.24, 0.18);
    for (const s of [-1, 1]) pen.box(trim, s * 0.98 - 0.14, -0.24, 0.28, 0.5, 0.08);
    pen.box(color, -0.94, -0.78, 1.88, 1.56, 0.24);
    pen.box(lerpColor(look.ink, look.pale, 0.12), -0.7, -0.46, 1.4, 0.62, 0.18);
    for (const s of [-1, 1]) pen.disc(trim, s * 0.32, -0.15, 0.17, mood === 'closed' ? 0.06 : 0.17);
    for (let i = 0; i < 4; i++) pen.flat(look.pale, -0.44 + i * 0.24, 0.36, 0.16, 0.2, 0.02);
  },
} satisfies Record<string, Beast>;

/** Puts an animal head on a person: pass it as `head` */
const beastHead = (kind: Beast, color: string, trim: string, mood?: Mood) => (pen: Pen) => pen.at(0, -0.006, 0.1, (p) => kind(p, color, trim, mood), 0, false, pen.rim * 10);

function drawPerson(pen: Pen, wear: Wear, { hip, neck, legs, arms, face }: Stance, extra: Extras = {}) {
  const { skin, top, low, trim, shoe, skirt, cloth = 0, child } = wear;
  const { look } = pen;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const way = face < 0 ? -1 : 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const arm = (i: 0 | 1) => {
    const shoulder = at(0.1, (i ? 1 : -1) * (face ? 0.045 * way : 0.075));
    const [elbow, hand] = arms[i];
    pen.limb(skin, [shoulder, elbow, hand], [0.03, 0.025, 0.017]);
    pen.ball(skin, hand[0], hand[1], 0.023, 0.023, 0, pen.rim * 0.7);
    pen.limb(top, [shoulder, elbow, between(elbow, hand, 0.55)], [0.037, 0.032, 0.028]);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const [knee, ankle] = legs[i];
    const root = at(0.98, (i ? 1 : -1) * 0.03);
    // Platform boots under flared trousers
    const boot = (foot: Pen) => {
      foot.form(shoe, (c) => {
        c.moveTo(-0.034, skirt ? -0.12 : -0.05);
        c.lineTo(0.026, skirt ? -0.12 : -0.05);
        c.quadraticCurveTo(0.034, -0.026, 0.088, -0.018);
        c.quadraticCurveTo(0.106, 0, 0.09, 0.008);
        c.lineTo(-0.036, 0.008);
        c.closePath();
      });
      foot.form(trim, (c) => {
        c.moveTo(-0.038, 0);
        c.lineTo(0.096, 0);
        c.lineTo(0.09, 0.036);
        c.lineTo(0.026, 0.036);
        c.lineTo(0.012, 0.018);
        c.lineTo(-0.002, 0.036);
        c.lineTo(-0.032, 0.036);
        c.closePath();
      });
    };
    const turn = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]) - Math.PI / 2;
    if (skirt) pen.limb(skin, [root, knee, ankle], [0.048, 0.034, 0.024]);
    pen.at(ankle[0], ankle[1], 1, boot, Math.abs(turn) > 0.7 ? turn * 0.7 : 0, way < 0);
    if (!skirt) {
      pen.limb(low, [root, knee, between(knee, ankle, 0.5)], [0.054, 0.04, 0.036]);
      // The flare ends in a flat hem above the platform sole.
      const [from, hem] = [between(knee, ankle, 0.22), between(knee, ankle, 0.97)];
      const long = Math.hypot(hem[0] - from[0], hem[1] - from[1]);
      pen.at(from[0], from[1], 1, (leg) => {
        leg.form(low, (c) => {
          c.moveTo(-0.035, 0);
          c.quadraticCurveTo(-0.034, long * 0.55, -0.078, long);
          c.quadraticCurveTo(0, long + 0.022, 0.078, long);
          c.quadraticCurveTo(0.034, long * 0.55, 0.035, 0);
        });
        leg.flat(low, -0.031, -0.02, 0.062, 0.05);
        leg.curve(trim, 0.014, [[-0.068, long - 0.016], [0, long + 0.002], [0.068, long - 0.016]]);
      }, turn);
    }
  };
  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (skirt) {
    const hem = (t: number): Dot => [hip[0] + (t - 0.5) * 0.3, hip[1] + 0.27 + Math.sin(t * Math.PI * 5) * 0.012];
    pen.form(low, (c) => {
      c.moveTo(...at(0.62, -0.064));
      c.quadraticCurveTo(hip[0] - 0.09, hip[1] + 0.02, ...hem(0));
      for (let i = 1; i <= 10; i++) c.lineTo(...hem(i / 10));
      c.quadraticCurveTo(hip[0] + 0.09, hip[1] + 0.02, ...at(0.62, 0.064));
      c.closePath();
    });
    pen.curve(trim, 0.016, Array.from({ length: 11 }, (_, i): Dot => between(hem(i / 10), hip, 0.12)));
  }
  pen.limb(skin, [at(0.05, 0), [neck[0] + face * 0.006, neck[1] - 0.035]], [0.026, 0.024]);
  const body = [at(0, -0.035), at(0.07, -0.082), at(0.35, -0.076), at(0.66, -0.058), at(1.02, -0.07), at(1.08, 0), at(1.02, 0.07), at(0.66, 0.058), at(0.35, 0.076), at(0.07, 0.082), at(0, 0.035), at(0.03, 0)];
  pen.blob(top, body);
  if (pen.pixel > 55 && cloth > 0 && cloth < 4) pen.clip((c) => traceSmooth(c, body), () => {
    if (cloth === 1) for (const a of [0.22, 0.46, 0.7, 0.94]) pen.line(trim, 0.028, at(a, -0.12), at(a, 0.12));
    if (cloth === 2) for (let i = 0; i < 12; i++) pen.disc(trim, ...at(0.16 + Math.floor(i / 3) * 0.24, ((i % 3) - 1) * 0.055 + (Math.floor(i / 3) % 2) * 0.026), 0.0125);
    if (cloth === 3) pen.poly(trim, [at(0.3, -0.12), at(0.3, 0.12), at(0.56, 0.12), at(0.56, -0.12)], 0);
  });
  if (!skirt) pen.line(cloth ? deep(look, low, 0.3) : trim, 0.014, at(0.98, -0.066), at(0.98, 0.066));
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, axis);
  const big = child ? 1.32 : 1.1;
  pen.at(neck[0] + face * 0.012, neck[1] - 0.012 - 0.08 * big, big, (head) => {
    drawHead(head, wear, face, extra.mood);
    extra.head?.(head);
  }, axis * 0.6);
  arm(1);
}
// ── Moves ─────────

const POINT: Stance = {
  hip: [0.04, -0.46],
  neck: [-0.02, -0.77],
  legs: [[[-0.05, -0.25], [-0.15, -0.036]], [[0.13, -0.26], [0.14, -0.036]]],
  arms: [[[-0.18, -0.62], [-0.04, -0.52]], [[0.16, -0.92], [0.29, -1.07]]],
  face: 1,
};
const WAVE: Stance = {
  hip: [-0.03, -0.43],
  neck: [0.03, -0.74],
  legs: [[[-0.13, -0.25], [-0.1, -0.036]], [[0.09, -0.24], [0.13, -0.036]]],
  arms: [[[-0.15, -0.88], [-0.1, -1.05]], [[0.2, -0.86], [0.28, -1.01]]],
  face: 0,
};
const TWIST: Stance = {
  hip: [-0.03, -0.38],
  neck: [0.02, -0.7],
  legs: [[[0.05, -0.24], [-0.08, -0.036]], [[0.14, -0.23], [0.06, -0.036]]],
  arms: [[[-0.17, -0.6], [-0.05, -0.5]], [[0.19, -0.62], [0.11, -0.48]]],
  face: 1,
};
const KICK: Stance = {
  hip: [0, -0.47],
  neck: [-0.09, -0.77],
  legs: [[[-0.05, -0.25], [-0.04, -0.036]], [[0.17, -0.43], [0.35, -0.44]]],
  arms: [[[-0.25, -0.78], [-0.36, -0.9]], [[0.1, -0.68], [0.24, -0.66]]],
  face: 1,
};
const GLIDE: Stance = {
  hip: [0.02, -0.46],
  neck: [0.13, -0.75],
  legs: [[[0.05, -0.26], [0.1, -0.036]], [[-0.02, -0.27], [-0.18, -0.06]]],
  arms: [[[0.04, -0.58], [-0.08, -0.52]], [[0.2, -0.58], [0.3, -0.64]]],
  face: 1,
};
const FLAP: Stance = {
  hip: [0, -0.42],
  neck: [0, -0.74],
  legs: [[[-0.14, -0.24], [-0.07, -0.036]], [[0.14, -0.24], [0.07, -0.036]]],
  arms: [[[-0.22, -0.7], [-0.09, -0.62]], [[0.22, -0.7], [0.09, -0.62]]],
  face: 0,
};
const CLAP: Stance = posed(FLAP, { arms: [[[-0.15, -0.76], [-0.02, -0.86]], [[0.15, -0.76], [0.03, -0.86]]], legs: STAND.legs, hip: [0.02, -0.46], neck: [0, -0.77] });
const LEAP: Stance = {
  hip: [0, -0.5],
  neck: [0.01, -0.81],
  legs: [[[-0.22, -0.46], [-0.42, -0.52]], [[0.22, -0.46], [0.42, -0.52]]],
  arms: [[[-0.2, -0.88], [-0.34, -0.98]], [[0.2, -0.88], [0.34, -0.98]]],
  face: 0,
};
const LEAD: Stance = {
  hip: [-0.02, -0.46],
  neck: [0.0, -0.78],
  legs: [[[-0.07, -0.25], [-0.17, -0.036]], [[0.1, -0.27], [0.12, -0.036]]],
  arms: [[[0.13, -0.66], [0.25, -0.62]], [[0.17, -0.82], [0.3, -0.94]]],
  face: 1,
};
const MOVES: readonly Stance[] = [POINT, WAVE, TWIST, KICK, GLIDE, FLAP];

interface Cast {
  wear: Wear;
  accent: string;
  other: string;
  own: readonly number[];
}
/** Tinted glasses */
const shades = (color: string) => (pen: Pen) => {
  pen.line(pen.look.ink, 0.012, [-0.06, -0.006], [0.06, -0.006]);
  for (const s of [-1, 1]) pen.ball(color, s * 0.03, 0.004, 0.025, 0.021, 0, 0.012);
};
const headBand = (color: string) => (pen: Pen) => pen.limb(color, [[-0.066, -0.026], [0, -0.034], [0.066, -0.026]], [0.013, 0.013, 0.013]);

/** Everyone is one unit tall and stands on y = 0 */
type Dancer = (pen: Pen, cast: Cast) => void;
const person = (move: number, more: (cast: Cast, look: Look) => Extras = () => ({}), change: Partial<Wear> = {}): Dancer => (pen, cast) => drawPerson(pen, { ...cast.wear, child: false, ...change }, MOVES[move], more(cast, pen.look));

const DANCERS: readonly Dancer[] = [
  person(0, ({ accent }) => ({ head: shades(accent) })),
  person(1, ({ accent }) => ({ head: headBand(accent), mood: 'closed' })),
  person(3, ({ accent }) => ({ mood: 'open', head: (p) => HATS.beanie(p, accent, p.look.pale) })),
  // Robot, very stiff
  (pen, { wear, accent }) => {
    const { look } = pen;
    const steel = lerpColor(look.ink, look.pale, 0.66);
    for (const s of [-1, 1]) {
      pen.box(steel, s * 0.07 - 0.03, -0.34, 0.06, 0.28, 0.01);
      pen.box(accent, s * 0.075 - 0.055, -0.07, 0.11, 0.07, [0.03, 0.03, 0.01, 0.01]);
    }
    for (const [s, up] of [[-1, 1], [1, -1]] as const) {
      pen.box(steel, s > 0 ? 0.13 : -0.27, -0.66, 0.14, 0.055, 0.01);
      pen.box(steel, s * 0.245 - 0.027, up > 0 ? -0.82 : -0.64, 0.054, 0.2, 0.01);
      pen.ball(accent, s * 0.245, up > 0 ? -0.83 : -0.43, 0.038);
    }
    pen.box(wear.top, -0.15, -0.72, 0.3, 0.4, 0.03);
    pen.box(lerpColor(look.ink, look.pale, 0.12), -0.1, -0.67, 0.2, 0.13, 0.015);
    for (let i = 0; i < 5; i++) pen.flat(i % 2 ? accent : look.pale, -0.085 + i * 0.036, -0.56 - ((i * 0.6) % 1) * 0.08, 0.022, 0.02 + ((i * 0.6) % 1) * 0.08);
    for (const x of [-0.07, 0, 0.07]) pen.disc(accent, x, -0.45, 0.02);
    pen.at(0, -0.86, 0.125, (p) => BEASTS.robot(p, steel, accent, 'smile'), 0.12, false, 0.2);
  },
  // Skirt that spins
  (pen, cast) => {
    const { wear, accent } = cast;
    drawPerson(pen, { ...wear, skirt: true, child: false, style: 2 }, posed(WAVE, { legs: [[[-0.02, -0.24], [-0.03, -0.036]], [[0.09, -0.3], [-0.0, -0.22]]], hip: [0, -0.46], neck: [0, -0.78] }), { mood: 'closed' });
    const low = distinct(wear.top, [accent, wear.low], 60);
    pen.form(low, (c) => {
      c.moveTo(-0.066, -0.52);
      c.bezierCurveTo(-0.16, -0.46, -0.28, -0.42, -0.36, -0.33);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(-0.3 + i * 0.12, -0.24 - (i % 2) * 0.02, -0.24 + i * 0.12, -0.3);
      c.bezierCurveTo(0.28, -0.42, 0.16, -0.46, 0.066, -0.52);
      c.closePath();
    });
    for (const x of [-0.2, -0.07, 0.07, 0.2]) pen.curve(deep(pen.look, low, 0.35), 0.012, [[x * 0.3, -0.5], [x * 0.8, -0.4], [x * 1.1, -0.31]]);
  },
  person(2, ({ accent }, look) => ({ head: beastHead(BEASTS.frog, near(look, 115, 0.58), light(look, near(look, 70, 0.7), 0.5)), torso: (p) => tie(p, accent) }), { skirt: false, style: 0 }),
  // Crab, always sideways
  (pen, { accent }) => {
    const { look } = pen;
    const shell = near(look, 8, 0.56);
    for (const s of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        pen.limb(shell, [[s * 0.2, -0.24 + i * 0.03], [s * (0.36 + i * 0.02), -0.27 + i * 0.05], [s * (0.4 - i * 0.07), -0.04]], [0.028, 0.026, 0.02]);
        pen.box(accent, s * (0.41 - i * 0.07) - 0.035, -0.045, 0.07, 0.045, 0.01);
      }
      const up = s > 0 ? 0.12 : 0;
      pen.limb(shell, [[s * 0.22, -0.36], [s * 0.38, -0.46], [s * 0.36, -0.62 - up]], [0.034, 0.034, 0.03]);
      pen.at(s * 0.36, -0.68 - up, 1, (p) => {
        p.blob(shell, [[-0.09, 0.04], [-0.11, -0.08], [-0.03, -0.19], [-0.01, -0.07], [0.02, -0.07], [0.05, -0.18], [0.12, -0.06], [0.08, 0.05]]);
      }, s * 0.2);
      pen.limb(shell, [[s * 0.07, -0.44], [s * 0.09, -0.56]], [0.016, 0.014]);
      pen.ball(look.pale, s * 0.09, -0.59, 0.045);
      pen.disc(look.ink, s * 0.09 + 0.012, -0.59, 0.024);
    }
    pen.blob(shell, [[-0.28, -0.28], [-0.2, -0.45], [0, -0.49], [0.2, -0.45], [0.28, -0.28], [0.16, -0.16], [-0.16, -0.16]]);
    for (const [x, y] of [[-0.14, -0.38], [0, -0.42], [0.14, -0.38]]) pen.disc(light(look, shell, 0.4), x, y, 0.022, 0.016);
    pen.arc(look.ink, 0.014, 0, -0.32, 0.06, 0.3, 2.84);
    pen.at(0, -0.2, 1.3, (p) => tie(p, accent));
  },
  person(4, ({ accent }) => ({ head: (p) => HATS.top(p, lerpColor(p.look.ink, p.look.pale, 0.14), accent) }), { skirt: false }),
  // Two who hold hands
  (pen, cast) => {
    const { look } = pen;
    const { own, wear, accent, other } = cast;
    const partner: Wear = { ...wear, skin: pick(look.skins, own[0]), hair: pick(look.hairs, own[1]), top: distinct(wear.top, [other, accent, look.pale], 80), low: accent, trim: look.pale, skirt: true, style: 5, child: false };
    pen.at(0.27, 0, 0.96, (p) => drawPerson(p, partner, LEAD, { mood: 'closed' }), 0, true);
    pen.at(-0.27, 0, 1, (p) => drawPerson(p, { ...wear, skirt: false, child: false }, LEAD));
  },
  person(1, ({ accent }, look) => ({ head: beastHead(BEASTS.cat, distinct(look.ink, [accent, look.pale], 90), look.pale, 'closed') }), { style: 0 }),
  // Upside down
  (pen, { wear, accent }) => {
    pen.stroke(withAlpha(pen.look.pale, 0.6), 0.02, (c) => {
      c.ellipse(0, -0.02, 0.26, 0.05, 0, 0.3, 2.2);
      c.moveTo(-0.3, -0.05);
      c.ellipse(0, -0.05, 0.3, 0.07, 0, 3.3, 4.4);
    });
    pen.at(0, -1.0, 1, (p) => drawPerson(p, { ...wear, skirt: false, child: false }, {
      hip: [0.02, -0.46],
      neck: [0, -0.78],
      legs: [[[-0.2, -0.36], [-0.3, -0.18]], [[0.18, -0.28], [0.4, -0.24]]],
      arms: [[[-0.18, -0.84], [-0.2, -0.98]], [[0.18, -0.84], [0.2, -0.98]]],
      face: 0,
    }, { head: (q) => HATS.beanie(q, accent, q.look.pale), mood: 'open' }), Math.PI);
  },
  // Grandmother with her handbag
  (pen, { wear, accent }) => {
    const { look } = pen;
    drawPerson(pen, { ...wear, hair: lerpColor(look.ink, look.pale, 0.8), style: 3, skirt: true, child: false, cloth: 2 }, FLAP, {
      head: shades(accent),
      held: [(p) => {
        p.arc(look.ink, 0.014, 0, 0.05, 0.05, Math.PI, TAU);
        p.box(accent, -0.075, 0.05, 0.15, 0.11, 0.02);
        p.disc(near(look, 46, 0.8), 0, 0.06, 0.014);
      }, null],
    });
  },
  person(3, ({ accent }, look) => ({ head: beastHead(BEASTS.fox, near(look, 20, 0.56), look.ink), torso: (p) => tie(p, accent) }), { skirt: false, style: 0 }),
  person(5, ({ accent }) => ({
    mood: 'closed',
    // Headphones
    head: (p) => {
      p.arc(p.look.ink, 0.016, 0, -0.01, 0.078, Math.PI, TAU);
      for (const s of [-1, 1]) p.ball(accent, s * 0.074, 0.004, 0.02, 0.03);
    },
  })),
  person(2, ({ accent }) => ({ head: (p) => HATS.wrap(p, accent, p.look.pale) }), { skirt: true }),
  person(0, ({ accent }, look) => ({ head: beastHead(BEASTS.penguin, lerpColor(look.ink, look.pale, 0.16), near(look, 40, 0.76)), torso: (p) => tie(p, accent) }), { skirt: false, style: 0 }),
];
const tie = (pen: Pen, color: string) => {
  for (const s of [-1, 1]) pen.poly(color, [[0, 0.03], [s * 0.05, 0.004], [s * 0.05, 0.056]]);
  pen.ball(color, 0, 0.03, 0.013);
};

/** The grandfather: braces, bow tie, white beard, and the highest jump of the night */
function grandfather(pen: Pen, { wear, accent }: Cast) {
  const { look } = pen;
  const white = lerpColor(look.ink, look.pale, 0.94);
  drawPerson(pen, { ...wear, hair: white, style: 6, skirt: false, child: false, top: look.pale, trim: accent, cloth: 0, low: distinct(look.pale, [near(look, 280, 0.42), accent, look.ink], 90) }, LEAP, {
    torso: (p) => {
      for (const s of [-1, 1]) p.line(accent, 0.022, [s * 0.045, 0.01], [s * 0.045, 0.3]);
      tie(p, accent);
    },
    head: (p) => {
      for (const s of [-1, 1]) p.disc(white, s * 0.066, -0.006, 0.018, 0.026);
      shades(accent)(p);
    },
  });
}

// ── Mirror ball ─────────

function mirrorBall(pen: Pen, room: readonly string[], shine: string, own: readonly number[]) {
  const { look, pixel } = pen;
  const rows = pixel > 70 ? 13 : 8;
  const [tip, roll] = [0.32, own[0] * 0.5];
  pen.ball(deep(look, room[0], 0.55), 0, 0, 1, 1, 0, 0.05);
  const spot = (lat: number, lon: number): [number, number, number] => {
    const [x, y, z] = [Math.cos(lat) * Math.sin(lon), -Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
    return [x, y * Math.cos(tip) + z * Math.sin(tip), z * Math.cos(tip) - y * Math.sin(tip)];
  };
  for (let i = 0; i < rows; i++) {
    const [a, b] = [i, i + 1].map((k) => -Math.PI / 2 + (k / rows) * Math.PI);
    const count = Math.max(5, Math.round(rows * 2 * Math.cos((a + b) / 2)));
    for (let k = 0; k < count; k++) {
      const [p, q] = [k + 0.05, k + 0.95].map((v) => ((v + roll) / count) * TAU - Math.PI);
      const [a2, b2] = [mix(a, b, 0.06), mix(a, b, 0.94)];
      const middle = spot((a + b) / 2, (p + q) / 2);
      if (middle[2] < 0.04) continue;
      const corners = [spot(a2, p), spot(a2, q), spot(b2, q), spot(b2, p)];
      if (corners.some((corner) => corner[2] < -0.02)) continue;
      const chance = (own[1] + i * 0.377 + k * 0.618) % 1;
      // Each tile is a flat mirror and shows another piece of the room.
      const toLight = -middle[0] * 0.52 - middle[1] * 0.62 + middle[2] * 0.58;
      const seen = room[wrap(Math.floor((middle[0] + 1) * 2.2 + (middle[1] + 1) * 3.1 + chance * 2.4), room.length)];
      const color = toLight > 0.86 || chance > 0.93 ? look.pale : lerpColor(seen, shine, Math.max(0, toLight) * 0.55 + chance * 0.16);
      const flat = corners.map(([x, y]): Dot => [x * 0.985, y * 0.985]);
      pen.facet(color, ...flat);
      if (pixel > 60 && chance < 0.42) {
        const other = room[wrap(Math.floor(chance * 40), room.length)];
        pen.facet(lerpColor(other, look.pale, 0.2), flat[3], between(flat[3], flat[0], 0.35 + chance), between(flat[2], flat[1], 0.7 - chance), flat[2]);
      }
    }
  }
  for (const [x, y, s] of [[-0.42, -0.5, 0.36], [0.55, 0.3, 0.2]] as const) pen.facet(look.pale, ...Array.from({ length: 8 }, (_, k) => polar(k % 2 ? s * 0.16 : s, k * 0.7854, x, y)));
}

// scheme-mode: semantic — a deep room mixed from ink and the most violet colour, all hues for lights and clothes
export const mirrorBallDanceFloor: PatternGenerator = {
  name: 'mirror-ball-dance-floor',
  displayName: 'Mirror Ball Dance Floor',
  description:
    'Mirror balls throw rows of light over a crowded disco: dancers in flared trousers and platform boots, a grandfather who jumps highest, a robot, a crab in boots, a head spinner, and a child asleep under the coats. Seventies party night.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ballSize = getParam(options, paramDefs, 'ballSize');
    const spotlights = getParam(options, paramDefs, 'spotlights');
    const dancers = getParam(options, paramDefs, 'dancers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 10);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const over = getOversampleScale(options);
    const short = Math.min(width, height) / over;
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.6 : granularity), Math.min(short, 84));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    /** Half of the height that stays visible: the room is tied to the picture's edges */
    const tall = h / over;
    const pen = new Pen(ctx, look, unit, 0.006);

    const violet = look.single ? brights[0] : nearestHue(brights, 285);
    const wall = toned(look, violet, night ? 0.27 : 0.33);
    const floorTone = toned(look, violet, night ? 0.2 : 0.25);
    const horizon = -tall + tall * 2 * 0.43;
    const deepFloor = tall - horizon;

    // ── Wall with pleats
    pen.flat(wall, -w, -h, w * 2, horizon + h);
    const pleat = 0.075;
    for (let i = Math.floor(-w / pleat) - 1; i * pleat < w + pleat; i++) {
      pen.flat(deep(look, wall, 0.2), i * pleat, -h, pleat * 0.34, horizon + h);
      pen.flat(light(look, wall, 0.07), (i + 0.56) * pleat, -h, pleat * 0.16, horizon + h);
    }

    // ── Floor of lit squares, seen in perspective
    pen.flat(floorTone, -w, horizon, w * 2, h - horizon);
    const eye = 0.62 * deepFloor;
    const square = 0.3 * deepFloor;
    const spotOn = (x: number, z: number): Dot => [x / z, horizon + eye / z];
    const slip = (scene[0] - 0.5) * square;
    const nearZ = eye / (h - horizon + 0.05);
    for (let j = 0; j < 26; j++) {
      const [z0, z1] = [j * square + 0.2, (j + 1) * square + 0.2];
      if (z1 < nearZ) continue;
      const wide = Math.min(60, Math.ceil((w * z1) / square) + 1);
      for (let i = -wide; i <= wide; i++) {
        const own = rolls(place(1, i, j), 2);
        const base = brights[wrap(i * 2 + j * 3 + Math.floor(scene[1] * 7), brights.length)];
        const glow = own[0] < 0.36 ? 0.62 : wrap(i + j, 2) ? 0.3 : 0.12;
        const z = Math.max(z0, nearZ);
        const inset = square * 0.04;
        pen.facet(lerpColor(floorTone, toned(look, base, 0.5), glow * (j > 9 ? 0.6 : 1)), spotOn(i * square + slip + inset, z), spotOn((i + 1) * square + slip - inset, z), spotOn((i + 1) * square + slip - inset, z1), spotOn(i * square + slip + inset, z1));
      }
    }
    pen.flat(deep(look, wall, 0.45), -w, horizon - 0.012, w * 2, 0.018);

    // ── Mirror balls: where they hang, and which light they catch
    interface Ball {
      x: number;
      y: number;
      r: number;
      tint: string;
      own: readonly number[];
    }
    const balls: Ball[] = [];
    const gap = 0.74;
    const tiers = Math.max(1, Math.round((horizon + tall) / 0.62));
    for (let tier = 0; tier < tiers; tier++) for (let i = Math.floor(-w / gap) - 2; i <= Math.ceil(w / gap) + 2; i++) {
      const own = rolls(place(2, i, tier), 8);
      const big = wrap(i + tier + Math.floor(scene[2] * 2), 2) === 0;
      const r = (big ? 0.165 + own[0] * 0.02 : 0.07 + own[0] * 0.025) * ballSize;
      balls.push({
        x: (i + scene[3] - 0.5) * gap + (own[1] - 0.5) * 0.12,
        y: -tall + ((tier + 0.5) / tiers) * (horizon + tall) + (big ? -0.02 : -0.06 + own[2] * 0.12),
        r,
        tint: brights[wrap(Math.floor(own[3] * brights.length) + i, brights.length)],
        own: own.slice(4),
      });
    }

    // Beams of coloured lamps towards the balls
    for (const { x, y, r, tint } of balls) if (r > 0.1) for (const s of [-1, 1]) {
      const lamp: Dot = [x + s * 0.52, y - 0.36];
      pen.form(withAlpha(light(look, tint, 0.3), 0.16), (c) => {
        c.moveTo(...lamp);
        c.lineTo(x - s * r * 0.3, y - r * 0.95);
        c.lineTo(x + s * r * 0.5, y + r * 0.86);
        c.closePath();
      }, 0);
    }

    /** Rows of light around a ball; `flat` lays them on the floor */
    const throwLight = ({ x, y, r, tint, own }: Ball, on: 'wall' | 'floor' | 'people') => {
      const big = r > 0.1;
      const rings = big ? 9 : 5;
      const glow = lerpColor(tint, pale, 0.62);
      const flat = on === 'floor' ? 0.36 : 1;
      const cy = on === 'floor' ? horizon + 0.1 * deepFloor : y;
      const strength = { wall: 0.6, floor: 0.68, people: 0.4 }[on];
      for (let ring = 0; ring < rings; ring++) {
        const far = r * 1.42 + 0.052 * (1.27 ** (ring + 1) - 1) * 4.2 * (big ? 1 : 0.7);
        const count = big ? 18 : 12;
        const [long, wide] = [0.008 + far * 0.07, 0.0085 + far * 0.017];
        ctx.fillStyle = withAlpha(glow, strength * (1 - ring / (rings + 2)));
        ctx.beginPath();
        for (let k = 0; k < count; k++) {
          if ((own[1] + ring * 0.377 + k * 0.618) % 1 > spotlights) continue;
          const a = ((k + own[0]) / count) * TAU + ring * 0.035;
          const [px, py] = [x + Math.cos(a) * far, cy + Math.sin(a) * far * flat];
          if (on === 'wall' ? py > horizon - long * 0.6 : py < horizon + long * 0.4) continue;
          const turn = Math.atan2(Math.sin(a) * flat, Math.cos(a));
          const reach = Math.hypot(Math.cos(a), Math.sin(a) * flat);
          ctx.moveTo(px + Math.cos(turn) * long * reach, py + Math.sin(turn) * long * reach);
          ctx.ellipse(px, py, long * reach, wide * (on === 'floor' ? 0.7 : 1), turn, 0, TAU);
        }
        ctx.fill();
      }
    };
    for (const ball of balls) throwLight(ball, 'wall');
    for (const ball of balls) throwLight(ball, 'floor');

    // ── Along the wall: loudspeakers, a disc jockey, coats, a bar
    const base = horizon + 0.035;
    const bay = 0.62;
    for (let i = Math.floor(-w / bay) - 1; i <= Math.ceil(w / bay) + 1; i++) {
      const own = rolls(place(3, i), 16);
      const x = (i + scene[4]) * bay;
      const kind = wrap(i + Math.floor(scene[5] * 4), 4);
      const paint = pick(brights, own[12]);
      pen.at(x, base, 1, (p) => {
        if (kind === 0) for (const s of [-1, 1]) {
          p.box(lerpColor(ink, pale, 0.14), s * 0.085 - 0.075, -0.3, 0.15, 0.3, 0.012);
          for (const [y, r] of [[-0.09, 0.056], [-0.215, 0.038]]) {
            p.ball(paint, s * 0.085, y, r);
            p.disc(deep(look, paint, 0.6), s * 0.085, y, r * 0.66);
            p.disc(paint, s * 0.085, y, r * 0.26);
          }
        } else if (kind === 1) {
          const wear = wearOf(look, own, wall);
          p.at(0, 0, 0.32, (q) => drawPerson(q, { ...wear, child: false }, FLAP, { head: (r) => {
            r.arc(ink, 0.02, 0, -0.01, 0.08, Math.PI, TAU);
            for (const s of [-1, 1]) r.ball(paint, s * 0.076, 0.004, 0.022, 0.032);
          } }), 0, false, 0.022);
          p.box(toned(look, paint, 0.46), -0.17, -0.165, 0.34, 0.165, 0.012);
          for (const s of [-1, 1]) {
            p.ball(ink, s * 0.085, -0.172, 0.058, 0.017);
            p.disc(paint, s * 0.085, -0.173, 0.018, 0.006);
          }
          star(p, pale, 0, -0.08, 0.046);
          for (const s of [-1, 1]) star(p, pale, s * 0.1, -0.08, 0.026);
        } else if (kind === 2) {
          // Rail with coats, a bench, and a child asleep under them
          for (const s of [-1, 1]) p.line(near(look, 46, 0.7), 0.012, [s * 0.2, 0], [s * 0.2, -0.4]);
          p.line(near(look, 46, 0.7), 0.012, [-0.2, -0.4], [0.2, -0.4]);
          for (let k = 0; k < 6; k++) {
            const cloth = brights[wrap(k + Math.floor(own[13] * 7), brights.length)];
            const cx = -0.16 + k * 0.062;
            p.blob(toned(look, cloth, 0.46), [[cx - 0.012, -0.385], [cx - 0.045, -0.34], [cx - 0.042, -0.17], [cx + 0.042, -0.17], [cx + 0.045, -0.34], [cx + 0.012, -0.385]]);
          }
          p.box(near(look, 28, 0.42), -0.22, -0.06, 0.44, 0.03, 0.006);
          for (const s of [-1, 1]) p.box(near(look, 28, 0.42), s * 0.18 - 0.012, -0.034, 0.024, 0.034);
          p.at(-0.15, -0.095, 0.4, (q) => drawHead(q, { skin: pick(look.skins, own[0]), hair: pick(look.hairs, own[5]), style: 1 }, 0, 'closed'), -1.2, false, 0.02);
          p.blob(toned(look, paint, 0.54), [[-0.125, -0.065], [-0.11, -0.13], [0.0, -0.15], [0.14, -0.12], [0.19, -0.065], [0.02, -0.055]]);
          p.curve(deep(look, toned(look, paint, 0.54), 0.4), 0.006, [[-0.05, -0.12], [0.02, -0.09], [0.1, -0.1]]);
        } else {
          // Bar
          p.box(near(look, 26, 0.36), -0.2, -0.2, 0.4, 0.2, 0.01);
          for (let k = 0; k < 5; k++) p.flat(near(look, 26, 0.48), -0.185 + k * 0.076, -0.165, 0.062, 0.15, 0.006);
          p.box(near(look, 46, 0.74), -0.22, -0.215, 0.44, 0.025, 0.006);
          for (let k = 0; k < 4; k++) {
            const [cx, drink] = [-0.14 + k * 0.09, brights[wrap(k + i, brights.length)]];
            p.line(pale, 0.006, [cx, -0.215], [cx, -0.245]);
            p.poly(drink, [[cx - 0.026, -0.285], [cx + 0.026, -0.285], [cx, -0.243]], 0.005);
            p.line(pale, 0.005, [cx + 0.004, -0.25], [cx + 0.022, -0.31]);
          }
        }
      });
    }

    const room = [wall, ...brights.slice(0, 5).map((color) => toned(look, color, 0.5)), toned(look, violet, 0.44)];
    for (const { x, y, r, tint, own } of balls) {
      pen.line(pale, 0.006, [x, -h], [x, y - r]);
      pen.disc(withAlpha(light(look, tint, 0.6), 0.14), x, y, r * 1.34);
      pen.box(near(look, 46, 0.74), x - r * 0.17, y - r * 1.12, r * 0.34, r * 0.2, 0.004);
      pen.at(x, y, r, (p) => mirrorBall(p, room, lerpColor(tint, pale, 0.5), own));
    }

    // ── The crowd, from the back to the front
    const rows: number[] = [];
    for (let y = horizon + 0.15; y < tall + 0.24; y += 0.135 + (0.075 * (y - horizon)) / Math.max(0.5, deepFloor)) rows.push(y);
    const soloRow = Math.max(0, rows.filter((y) => y < tall - 0.04).length - 1);
    const soloGap = 2.3;
    rows.forEach((y, row) => {
      const depth = Math.min(1, (y - horizon) / Math.max(0.52, deepFloor));
      const size = 0.29 + depth * 0.15;
      const step = size * 0.6;
      const shift = rolls(place(4, row), 1)[0];
      const solo = (x: number) => {
        const near0 = Math.round((x - (scene[6] - 0.5) * 0.7) / soloGap);
        return near0 * soloGap + (scene[6] - 0.5) * 0.7;
      };
      for (let i = Math.floor(-w / step) - 2; i <= Math.ceil(w / step) + 2; i++) {
        const own = rolls(place(5, row, i), 22);
        const x = (i + shift + (own[0] - 0.5) * 0.24) * step;
        const py = y + (own[1] - 0.5) * 0.035;
        const alone = Math.abs(x - solo(x));
        if (row === soloRow && alone < 0.27) continue;
        if (row === soloRow + 1 && alone < 0.2) continue;
        if (own[2] > dancers) continue;
        const bed = Math.round(x / bay - scene[4]);
        if (row === 0 && wrap(bed + Math.floor(scene[5] * 4), 4) === 2) continue;
        const wear = wearOf(look, own.slice(3, 15), wall);
        const accent = distinct(wear.top, [pick(brights, own[15]), pick(brights, own[16]), pale], 80);
        const cast: Cast = { wear, accent, other: pick(brights, own[17]), own: own.slice(18) };
        const watches = row === soloRow && alone < 0.42;
        const kind = wrap(i * 5 + row * 3 + Math.floor(scene[7] * DANCERS.length), DANCERS.length);
        pen.disc(withAlpha(ink, 0.42), x, py, size * 0.26, size * 0.05);
        pen.at(x, py, size * (kind === 6 && !watches ? 0.92 : 1), (p) => {
          if (watches) drawPerson(p, { ...wear, child: false }, posed(CLAP, { face: x > solo(x) ? -1 : 1 }), { mood: 'open' });
          else DANCERS[kind](p, cast);
        }, (own[18] - 0.5) * 0.08, !watches && own[19] < 0.5, 0.022);
      }
      if (row !== soloRow) return;
      for (let i = Math.floor(-w / soloGap) - 1; i <= Math.ceil(w / soloGap) + 1; i++) {
        const x = i * soloGap + (scene[6] - 0.5) * 0.7;
        const own = rolls(place(6, i), 16);
        pen.disc(withAlpha(light(look, near(look, 46, 0.8), 0.4), 0.3), x, y, 0.27, 0.062);
        pen.disc(withAlpha(pale, 0.5), x, y, 0.19, 0.042);
        pen.disc(withAlpha(ink, 0.4), x, y, 0.09, 0.016);
        pen.stroke(withAlpha(pale, 0.8), 0.006, (c) => {
          for (const s of [-1, 1]) for (const k of [0, 1]) {
            c.moveTo(x + s * (0.17 + k * 0.03), y - 0.1 - k * 0.04);
            c.lineTo(x + s * (0.17 + k * 0.03), y - 0.05 - k * 0.04);
          }
        });
        const wear = wearOf(look, own, wall);
        pen.at(x, y - 0.045, size * 1.12, (p) => grandfather(p, { wear, accent: near(look, 5, 0.54), other: pale, own }), (own[12] - 0.5) * 0.2, false, 0.02);
      }
    });

    // The light slides over the dancers as well.
    ctx.globalCompositeOperation = 'soft-light';
    for (const ball of balls) if (ball.r > 0.1) throwLight(ball, 'people');
    ctx.globalCompositeOperation = 'source-over';
    ctx.restore();
  },
};
