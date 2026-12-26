import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'templeSize', label: 'Temple Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cats', label: 'Cats', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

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
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** The palette's colour closest to a hue, at a given brightness */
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
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'swim' | 'sou';
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  hatColor: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald with a beard, 7 bob */
  style: number;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds, 5 checks, 6 stripes along the body, 7 flowers */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** Grey hair and a few lines */
  old?: boolean;
  /** Rims of tinted glasses */
  glasses?: string;
}

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 13);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    hat: 'none',
    hatColor: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 8),
    cloth: Math.floor(own[9] * 8),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
  };
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
}

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor, old, glasses }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor' | 'old' | 'glasses'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor, old, glasses }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban';
  // What hangs down behind
  if (hat === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
  pen.ball(skin, 0, 0, 0.96, 1);
  // Hair over the forehead
  if (style === 6) {
    if (front) pen.form(hair, (c) => {
      c.moveTo(-0.96, 0.05);
      c.bezierCurveTo(-1.05, 1.6, 1.05, 1.6, 0.96, 0.05);
      c.quadraticCurveTo(0.7, 0.5, 0, 0.42);
      c.quadraticCurveTo(-0.7, 0.5, -0.96, 0.05);
    });
    else pen.form(hair, (c) => {
      c.moveTo(-0.5, -0.1);
      c.bezierCurveTo(-0.6, 1.4, 0.7, 1.7, 0.95, 0.5);
      c.quadraticCurveTo(0.5, 0.42, 0.2, 0.44);
      c.quadraticCurveTo(-0.2, 0.4, -0.5, -0.1);
    });
  } else if (front) pen.form(hair, (c) => {
    c.moveTo(-1, 0.16);
    c.bezierCurveTo(-1.32, -1.46, 1.32, -1.46, 1, 0.16);
    c.quadraticCurveTo(0.86, -0.3, 0.5, -0.5);
    c.quadraticCurveTo(-0.1, -0.36, -0.42, -0.56);
    c.quadraticCurveTo(-0.84, -0.3, -1, 0.16);
  });
  else pen.form(hair, (c) => {
    c.moveTo(0.86, -0.5);
    c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
    c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
    c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
    c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
    c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
    c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
  });
  if (!front) pen.disc(deep(look, skin, 0.12), -0.3, 0.2, 0.17, 0.22);
  // Face
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const [cx, gap] = front ? [0, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? 0 : 0.54, 0.4];
    if (mood === 'laugh') pen.form(feature, (c) => {
      c.moveTo(mx - 0.26, my);
      c.quadraticCurveTo(mx, my + 0.06, mx + 0.26, my);
      c.quadraticCurveTo(mx, my + 0.56, mx - 0.26, my);
    }, 0);
    else if (mood === 'open') pen.disc(feature, mx, my + 0.12, 0.13, 0.17);
    else if (mood === 'puff' || mood === 'sleep') pen.line(feature, 0.09, [mx - 0.08, my + 0.08], [mx + 0.08, my + 0.08]);
    else pen.arc(feature, 0.095, mx, my - 0.1, 0.25, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  if (old && pen.pixel > 9) for (const side of front ? [-1, 1] : [-1]) pen.arc(withAlpha(feature, 0.55), 0.06, front ? side * 0.62 : 0.1, 0.12, 0.2, side < 0 ? Math.PI * 0.8 : -Math.PI * 0.2, side < 0 ? Math.PI * 1.2 : Math.PI * 0.2);
  if (glasses) {
    for (const side of [-1, 1]) {
      pen.disc(withAlpha(glasses, 0.35), cx + side * (gap + 0.03), 0.02, 0.25, 0.24);
      pen.arc(glasses, 0.085, cx + side * (gap + 0.03), 0.02, 0.25, 0, TAU);
    }
    if (!front) pen.line(glasses, 0.08, [cx - gap - 0.26, 0], [-0.3, 0.02]);
  }
  drawHat(pen, hat, hatColor, front);
}

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'swim') {
    pen.form(color, dome(-0.22, -1.62));
    for (const [x, y] of [[-0.6, -0.72], [0, -0.98], [0.6, -0.72]]) {
      for (let i = 0; i < 5; i++) pen.disc(light(look, color, 0.65), ...polar(0.16, (i / 5) * TAU, x, y), 0.13);
      pen.disc(deep(look, color, 0.4), x, y, 0.09);
    }
  } else if (hat === 'sou') {
    pen.ball(color, front ? 0 : -0.24, -0.42, 1.42, 0.34, front ? 0 : -0.24);
    pen.form(color, dome(-0.42, -1.6));
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, point = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = 0.86 + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => {
      if (point) foot.limb(shoe, [[-0.012, 0], [0.085, 0]], [0.03, 0.014]);
      else foot.form(shoe, (c) => {
        c.moveTo(-0.02, -0.036);
        c.lineTo(0.03, -0.036);
        c.lineTo(0.034, 0.08);
        c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
        c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
        c.closePath();
      });
    }, point ? shin : shin + (front ? toe * 0.5 : 0), !point && toe > 0 ? false : !point);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, skirt);
    if (pixel > 60) pen.clip(skirt, () => pen.stroke(trim, 0.022, (c) => {
      c.moveTo(x0, drop - 0.034);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.016, x1, drop - 0.034);
    }));
  }
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
  const w = front ? 1 : 0.88;
  const body = [at(0.02, -0.045 * w), at(0.12, -0.094 * build * w), at(0.45, -0.076 * build * w), at(0.78, -0.074 * build ** 1.5 * w), at(1.06, -0.08 * build * w), at(1.14, 0), at(1.06, 0.08 * build * w), at(0.78, 0.074 * build ** 1.5 * w), at(0.45, 0.076 * build * w), at(0.12, 0.094 * build * w), at(0.02, 0.045 * w), at(0.07, 0)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  if (wear.legs === 'trousers' || wear.legs === 'shorts') {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  } else pen.form(top, shape);
  if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
    if (cloth === 5) {
      for (const a of [0.2, 0.5, 0.8]) pen.line(trim, 0.024, at(a, -0.2), at(a, 0.2));
      for (const b of [-0.06, 0, 0.06]) pen.line(trim, 0.012, at(0, b), at(1.1, b));
    }
    if (cloth === 6) for (const b of [-0.09, -0.045, 0, 0.045, 0.09]) pen.line(trim, 0.017, at(0, b), at(1.2, b));
    if (cloth === 7) for (let i = 0; i < 8; i++) {
      const [x, y] = at(0.18 + Math.floor(i / 2) * 0.24, (i % 2 ? 0.045 : -0.045) + (Math.floor(i / 2) % 2) * 0.03);
      for (let k = 0; k < 4; k++) pen.disc(trim, ...polar(0.012, k * 1.57 + i, x, y), 0.0115);
    }
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

/** Dots on a slanted grid. `full` gives their size from 0 to 0.7, and they never sit closer than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: Area, full: (x: number, y: number) => number, gap = 0.02) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.4 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (j % 2 ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.66, full(x, y)) * step;
    if (r < step * 0.1) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Cats. One unit is about as high as a cat that sits. ─────────

interface Fur {
  base: string;
  mark: string;
  second: string;
  belly: string;
  /** Ears, paws and the end of the tail */
  tips: string;
  kind: 'plain' | 'tabby' | 'patches' | 'spots' | 'mask' | 'bib';
  eye: string;
  pink: string;
  line: string;
  shade: string;
}
type CatMood = 'calm' | 'happy' | 'sleep' | 'keen';

/** Fur with its marks and a tone on the side away from the light */
function pelt(pen: Pen, fur: Fur, points: readonly Dot[], [x0, y0, x1, y1]: Area, lying = true, more?: () => void) {
  const trace = (c: Ctx) => traceSmooth(c, points);
  const [w, h] = [x1 - x0, y1 - y0];
  pen.form(fur.base, trace, pen.rim, fur.line);
  pen.clip(trace, () => {
    if (fur.kind === 'tabby') {
      const count = Math.round((lying ? w : h) / 0.115);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.4) / count;
        if (lying) pen.limb(fur.mark, [[x0 + w * t, y0 - 0.02], [x0 + w * t + 0.025, y0 + h * 0.24], [x0 + w * t - 0.015, y0 + h * (0.44 + (i % 2) * 0.12)]], [0.026, 0.02, 0.003], 0);
        else for (const s of [0, 1]) pen.limb(fur.mark, [[s ? x1 : x0, y0 + h * t], [mix(s ? x1 : x0, x0 + w / 2, 0.42), y0 + h * t + 0.02], [mix(s ? x1 : x0, x0 + w / 2, 0.72), y0 + h * t]], [0.026, 0.02, 0.003], 0);
      }
    }
    if (fur.kind === 'patches') for (const [x, y, rx, ry, which] of [[0.2, 0.2, 0.2, 0.34, 0], [0.62, 0.12, 0.17, 0.28, 1], [0.9, 0.55, 0.16, 0.34, 0], [0.42, 0.72, 0.1, 0.14, 1]]) {
      pen.blob(which ? fur.second : fur.mark, Array.from({ length: 7 }, (_, i): Dot => polar(1 + (i % 2 ? 0.16 : -0.12), (i / 7) * TAU + x * 5)).map(([a, b]): Dot => [x0 + w * x + a * w * rx, y0 + h * y + b * h * ry]), 0);
    }
    if (fur.kind === 'spots') for (let j = 0; j * 0.1 < h; j++) for (let i = 0; i * 0.13 < w; i++) pen.disc(fur.mark, x0 + i * 0.13 + (j % 2) * 0.065, y0 + 0.03 + j * 0.1, 0.027 + ((i * 3 + j) % 3) * 0.007, 0.021, i + j);
    more?.();
    screenTone(pen, fur.shade, [x0, y0, x1, y1], (x, y) => ((y - y0) / h - 0.42) * 0.62 + ((x - x0) / w - 0.5) * 0.34);
  });
}

function furLimb(pen: Pen, fur: Fur, points: readonly Dot[], widths: readonly number[], tail = false, far = false) {
  const base = far ? lerpColor(fur.base, fur.line, 0.2) : fur.base;
  pen.limb(base, points, widths);
  const spots = sampleLimb(points, widths, 5);
  if (fur.kind === 'tabby' || (tail && fur.kind === 'spots')) for (let i = 2; i < spots.length - 1; i += tail ? 2 : 3) {
    const [[x, y, r], [nx, ny]] = [spots[i], spots[i + 1]];
    const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
    pen.line(far ? deep(pen.look, fur.mark, 0.2) : fur.mark, 0.032, [x + Math.cos(a) * r * 0.92, y + Math.sin(a) * r * 0.92], tail ? [x - Math.cos(a) * r * 0.92, y - Math.sin(a) * r * 0.92] : [x + Math.cos(a) * r * 0.1, y + Math.sin(a) * r * 0.1]);
  }
  if (fur.tips !== fur.base) {
    const from = Math.floor(spots.length * (tail ? 0.72 : 0.7));
    pen.limb(far ? lerpColor(fur.tips, fur.line, 0.2) : fur.tips, spots.slice(from).map(([x, y]): Dot => [x, y]), spots.slice(from).map(([, , r]) => r), 0);
  }
}

function paw(pen: Pen, fur: Fur, x: number, y: number, r = 0.062, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.form(fur.tips, (c) => c.ellipse(0.15, 0, 1.32, 0.86, 0, 0, TAU), 0.17, fur.line);
    for (const k of [0.45, 0.95]) p.line(fur.tips === fur.line ? pen.look.pale : fur.line, 0.13, [k, 0.02], [k + 0.08, 0.56]);
  }, turn);
}

/** Head with a radius of one */
function catHead(pen: Pen, fur: Fur, mood: CatMood, gaze: Dot = [0, 0]) {
  const { look } = pen;
  const { base, mark, second, belly, tips, kind, eye, pink, line } = fur;
  for (const s of [-1, 1]) {
    const tone = kind === 'mask' ? tips : kind === 'patches' ? (s < 0 ? mark : second) : base;
    pen.form(tone, (c) => {
      c.moveTo(s * 1.0, 0);
      c.quadraticCurveTo(s * 1.14, -0.8, s * 1.0, -1.26);
      c.quadraticCurveTo(s * 0.52, -1.08, s * 0.16, -0.74);
      c.closePath();
    }, pen.rim, line);
    pen.facet(pink, [s * 0.84, -0.5], [s * 0.9, -1.02], [s * 0.44, -0.8]);
  }
  const skull: Dot[] = [[0, -0.84], [0.56, -0.76], [0.98, -0.26], [1.12, 0.2], [0.76, 0.66], [0, 0.82], [-0.76, 0.66], [-1.12, 0.2], [-0.98, -0.26], [-0.56, -0.76]];
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, trace, pen.rim, line);
  pen.clip(trace, () => {
    if (kind === 'tabby') {
      for (const x of [-0.28, 0, 0.28]) pen.limb(mark, [[x * 1.2, -0.95], [x * 0.8, -0.44]], [0.1, 0.03], 0);
      for (const s of [-1, 1]) for (const y of [0, 0.26]) pen.limb(mark, [[s * 1.2, y - 0.05], [s * 0.74, y + 0.04]], [0.075, 0.02], 0);
    }
    if (kind === 'patches') {
      pen.disc(mark, -0.62, -0.42, 0.56, 0.6, 0.4);
      pen.disc(second, 0.78, -0.56, 0.42, 0.44);
    }
    if (kind === 'spots') for (const [x, y] of [[-0.3, -0.62], [0, -0.68], [0.3, -0.62], [-0.84, 0.1], [0.84, 0.1], [-0.72, 0.34], [0.72, 0.34]]) pen.disc(mark, x, y, 0.09, 0.07);
    if (kind === 'mask') pen.disc(tips, 0, 0.16, 0.66, 0.6);
    if (kind === 'bib') pen.facet(belly, [0, -0.6], [0.34, 0.2], [0.8, 1], [-0.8, 1], [-0.34, 0.2]);
    screenTone(pen, fur.shade, [-1.2, -0.2, 1.2, 0.9], (x, y) => (y - 0.2) * 0.62 + x * 0.2, 0.1);
  });
  const muzzle = kind === 'mask' ? lerpColor(tips, base, 0.3) : belly;
  for (const s of [-1, 1]) pen.disc(muzzle, s * 0.2, 0.36, 0.3, 0.25);
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.46, -0.06];
    const dark = distinct(kind === 'patches' ? (s < 0 ? mark : base) : kind === 'mask' ? tips : base, [look.ink, look.pale], 95);
    if (mood === 'calm' || mood === 'keen') {
      const r = mood === 'keen' ? 0.29 : 0.25;
      pen.ball(eye, x, y, r, r * 1.04, 0, 0.07);
      pen.disc(look.ink, x + gaze[0] * 0.08, y + gaze[1] * 0.06, mood === 'keen' ? 0.2 : 0.1, mood === 'keen' ? 0.22 : 0.21);
      pen.disc(look.pale, x + gaze[0] * 0.08 - 0.07, y + gaze[1] * 0.06 - 0.1, 0.065);
    } else pen.arc(dark, 0.095, x, y + (mood === 'happy' ? 0.12 : -0.08), 0.22, mood === 'happy' ? Math.PI * 1.1 : Math.PI * 0.1, mood === 'happy' ? Math.PI * 1.9 : Math.PI * 0.9);
  }
  const lip = distinct(muzzle, [look.ink, look.pale], 95);
  pen.form(pink, (c) => {
    c.moveTo(-0.13, 0.17);
    c.quadraticCurveTo(0, 0.12, 0.13, 0.17);
    c.quadraticCurveTo(0.08, 0.3, 0, 0.31);
    c.quadraticCurveTo(-0.08, 0.3, -0.13, 0.17);
  }, 0.03, look.ink);
  pen.curve(lip, 0.055, [[-0.26, 0.4], [-0.12, 0.49], [0, 0.32], [0.12, 0.49], [0.26, 0.4]]);
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.line(withAlpha(look.ink, 0.85), 0.03, [s * 0.62, 0.34 + k * 0.09], [s * 1.5, 0.3 + k * 0.24]);
}
const headAt = (pen: Pen, fur: Fur, x: number, y: number, r: number, mood: CatMood, turn = 0, gaze: Dot = [0, 0]) => pen.at(x, y, r, (head) => catHead(head, fur, mood, gaze), turn, false, 0.07);

const POSES = {
  sit(pen: Pen, fur: Fur, mood: CatMood, push = false) {
    furLimb(pen, fur, [[0.22, -0.08], [0.5, -0.03], [0.68, -0.14], [0.6, -0.3]], [0.06, 0.06, 0.055, 0.03], true);
    pelt(pen, fur, [[0, -0.74], [0.18, -0.64], [0.28, -0.4], [0.35, -0.12], [0.26, 0], [-0.26, 0], [-0.35, -0.12], [-0.28, -0.4], [-0.18, -0.64]], [-0.36, -0.76, 0.36, 0.02], false, () => {
      if (fur.belly !== fur.base) pen.disc(fur.belly, 0, -0.42, 0.13, 0.24);
    });
    for (const s of [-1, 1]) {
      pen.curve(fur.line, 0.012, [[s * 0.2, -0.27], [s * 0.31, -0.18], [s * 0.3, -0.05]]);
      paw(pen, fur, s * 0.25, -0.035, 0.05);
    }
    if (push) {
      furLimb(pen, fur, [[0.06, -0.44], [0.07, -0.24], [0.06, -0.06]], [0.07, 0.056, 0.052]);
      paw(pen, fur, 0.05, -0.035);
      furLimb(pen, fur, [[-0.12, -0.56], [-0.34, -0.5], [-0.52, -0.6]], [0.075, 0.06, 0.055]);
      paw(pen, fur, -0.54, -0.61, 0.058, 3.4);
    } else for (const s of [-1, 1]) {
      furLimb(pen, fur, [[s * 0.09, -0.46], [s * 0.085, -0.24], [s * 0.075, -0.06]], [0.066, 0.056, 0.052]);
      paw(pen, fur, s * 0.07 - 0.01, -0.035);
    }
    headAt(pen, fur, push ? -0.03 : 0, -0.84, 0.215, mood, push ? -0.12 : 0, push ? [-0.9, 0.4] : [0, 0]);
  },
  walk(pen: Pen, fur: Fur, mood: CatMood) {
    furLimb(pen, fur, [[-0.5, -0.56], [-0.72, -0.68], [-0.77, -0.92], [-0.62, -1.04]], [0.05, 0.05, 0.048, 0.03], true);
    furLimb(pen, fur, [[-0.28, -0.4], [-0.24, -0.2], [-0.14, -0.04]], [0.1, 0.062, 0.05], false, true);
    furLimb(pen, fur, [[0.26, -0.4], [0.36, -0.24], [0.5, -0.12]], [0.085, 0.06, 0.05], false, true);
    pelt(pen, fur, [[-0.53, -0.44], [-0.49, -0.62], [-0.28, -0.69], [0.08, -0.65], [0.36, -0.71], [0.48, -0.55], [0.42, -0.33], [0.14, -0.26], [-0.2, -0.26], [-0.46, -0.3]], [-0.54, -0.72, 0.5, -0.24], true, () => {
      if (fur.belly !== fur.base) pen.disc(fur.belly, 0.05, -0.25, 0.36, 0.08);
    });
    furLimb(pen, fur, [[-0.4, -0.42], [-0.5, -0.22], [-0.46, -0.05]], [0.13, 0.07, 0.054]);
    paw(pen, fur, -0.44, -0.04);
    furLimb(pen, fur, [[0.35, -0.46], [0.28, -0.22], [0.2, -0.05]], [0.1, 0.065, 0.054]);
    paw(pen, fur, 0.22, -0.04);
    headAt(pen, fur, 0.52, -0.8, 0.215, mood, 0.05, [0.6, 0.4]);
  },
  sleep(pen: Pen, fur: Fur) {
    pelt(pen, fur, [[-0.7, -0.08], [-0.68, -0.3], [-0.42, -0.5], [-0.02, -0.54], [0.34, -0.44], [0.54, -0.2], [0.5, 0], [-0.54, 0]], [-0.7, -0.55, 0.56, 0.02], true);
    pen.curve(fur.line, 0.013, [[-0.2, -0.3], [-0.42, -0.34], [-0.55, -0.16], [-0.4, -0.02]]);
    furLimb(pen, fur, [[-0.62, -0.12], [-0.54, -0.02], [-0.2, 0], [0.14, -0.03]], [0.06, 0.066, 0.06, 0.036], true);
    furLimb(pen, fur, [[0.2, -0.14], [0.4, -0.03], [0.7, -0.03]], [0.07, 0.058, 0.052]);
    paw(pen, fur, 0.74, -0.03);
    headAt(pen, fur, 0.47, -0.24, 0.215, 'sleep', 0.16);
  },
  reach(pen: Pen, fur: Fur, mood: CatMood) {
    furLimb(pen, fur, [[-0.24, -0.16], [-0.46, -0.05], [-0.62, -0.2], [-0.56, -0.4]], [0.06, 0.058, 0.05, 0.03], true);
    furLimb(pen, fur, [[0.02, -0.28], [0.14, -0.14], [0.08, -0.05]], [0.12, 0.07, 0.05], false, true);
    paw(pen, fur, 0.13, -0.035);
    furLimb(pen, fur, [[0.1, -0.74], [0.28, -0.72], [0.4, -0.84]], [0.07, 0.056, 0.05], false, true);
    pelt(pen, fur, [[0.03, -0.88], [0.17, -0.78], [0.17, -0.52], [0.15, -0.28], [0, -0.12], [-0.22, -0.1], [-0.32, -0.28], [-0.24, -0.56], [-0.12, -0.8]], [-0.33, -0.9, 0.19, -0.08], false, () => {
      if (fur.belly !== fur.base) pen.disc(fur.belly, 0.13, -0.5, 0.09, 0.3, 0.05);
    });
    furLimb(pen, fur, [[-0.16, -0.28], [-0.02, -0.16], [-0.14, -0.05]], [0.14, 0.09, 0.055]);
    paw(pen, fur, -0.09, -0.035, 0.066);
    furLimb(pen, fur, [[0.05, -0.74], [0.24, -0.86], [0.34, -1.04]], [0.08, 0.062, 0.052]);
    paw(pen, fur, 0.35, -1.07, 0.056, -1.1);
    headAt(pen, fur, 0.04, -0.97, 0.205, mood, -0.1, [0.9, -0.6]);
  },
  drink(pen: Pen, fur: Fur) {
    furLimb(pen, fur, [[-0.56, -0.5], [-0.74, -0.62], [-0.76, -0.86], [-0.6, -0.94]], [0.05, 0.052, 0.048, 0.03], true);
    furLimb(pen, fur, [[-0.3, -0.34], [-0.22, -0.18], [-0.3, -0.05]], [0.1, 0.07, 0.05], false, true);
    pelt(pen, fur, [[-0.62, -0.32], [-0.58, -0.56], [-0.36, -0.67], [-0.04, -0.58], [0.26, -0.46], [0.46, -0.26], [0.36, -0.1], [0.08, -0.12], [-0.3, -0.16], [-0.54, -0.18]], [-0.63, -0.68, 0.48, -0.08], true);
    furLimb(pen, fur, [[-0.42, -0.36], [-0.32, -0.18], [-0.46, -0.05]], [0.14, 0.085, 0.054]);
    paw(pen, fur, -0.42, -0.04);
    furLimb(pen, fur, [[0.16, -0.26], [0.1, -0.12], [0.24, -0.04]], [0.08, 0.06, 0.05]);
    paw(pen, fur, 0.28, -0.035);
    pen.form(fur.pink, (c) => c.ellipse(0.62, 0.02, 0.028, 0.075, 0.1, 0, TAU), 0.01);
    headAt(pen, fur, 0.55, -0.22, 0.21, 'happy', 0.3);
  },
  /** Seen from behind; the tail is a slide */
  slide(pen: Pen, fur: Fur) {
    pelt(pen, fur, [[0, -0.76], [0.19, -0.66], [0.3, -0.42], [0.38, -0.14], [0.3, 0], [-0.3, 0], [-0.38, -0.14], [-0.3, -0.42], [-0.19, -0.66]], [-0.39, -0.78, 0.39, 0.02], false);
    for (const s of [-1, 1]) pen.curve(fur.line, 0.012, [[s * 0.18, -0.24], [s * 0.33, -0.18], [s * 0.34, -0.03]]);
    furLimb(pen, fur, SLIDE, [0.075, 0.082, 0.08, 0.074, 0.066, 0.05], true);
    headAt(pen, fur, 0.02, -0.86, 0.215, 'calm', 0.1, [1, 0.7]);
  },
  belly(pen: Pen, fur: Fur) {
    furLimb(pen, fur, [[-0.5, -0.1], [-0.76, -0.04], [-0.96, -0.12], [-1.02, -0.28]], [0.055, 0.055, 0.05, 0.028], true);
    furLimb(pen, fur, [[-0.24, -0.34], [-0.2, -0.56], [-0.08, -0.62]], [0.1, 0.066, 0.05], false, true);
    furLimb(pen, fur, [[0.34, -0.3], [0.42, -0.5], [0.52, -0.5]], [0.07, 0.054, 0.05], false, true);
    pelt(pen, fur, [[-0.56, -0.04], [-0.6, -0.22], [-0.42, -0.4], [-0.02, -0.46], [0.34, -0.38], [0.54, -0.18], [0.5, 0], [-0.4, 0.01]], [-0.62, -0.47, 0.56, 0.02], true, () => pen.disc(lerpColor(fur.belly, fur.base, 0.12), 0, -0.42, 0.46, 0.17));
    furLimb(pen, fur, [[-0.4, -0.26], [-0.44, -0.54], [-0.3, -0.64]], [0.13, 0.075, 0.054]);
    paw(pen, fur, -0.27, -0.66, 0.058, -0.6);
    furLimb(pen, fur, [[0.2, -0.32], [0.18, -0.54], [0.3, -0.58]], [0.08, 0.06, 0.05]);
    paw(pen, fur, 0.33, -0.585, 0.056, 0.4);
    headAt(pen, fur, 0.68, -0.27, 0.215, 'happy', 1.75);
  },
  /** Only the face and two paws come over the roofs */
  peek(pen: Pen, fur: Fur, mood: CatMood) {
    pelt(pen, fur, [[0, -0.6], [0.34, -0.46], [0.46, -0.1], [0.4, 0.06], [-0.4, 0.06], [-0.46, -0.1], [-0.34, -0.46]], [-0.47, -0.6, 0.47, 0.06], false);
    headAt(pen, fur, 0, -0.62, 0.3, mood, 0, [0.4, 0.9]);
    for (const s of [-1, 1]) {
      furLimb(pen, fur, [[s * 0.42, -0.06], [s * 0.46, -0.22], [s * 0.4, -0.27]], [0.1, 0.085, 0.074]);
      pen.at(s * 0.4, -0.27, 0.088, (p) => {
        p.form(fur.tips, (c) => c.ellipse(0, 0, 1.05, 0.9, 0, 0, TAU), 0.15, fur.line);
        for (const k of [-0.34, 0.34]) p.line(fur.line, 0.11, [k, 0.12], [k, 0.72]);
      });
    }
  },
};
const SLIDE: readonly Dot[] = [[0.16, -0.12], [0.3, -0.48], [0.56, -0.62], [0.82, -0.42], [1.02, -0.14], [1.28, -0.05]];

// ── Marble ─────────

interface Marble {
  look: Look;
  line: string;
  /** Light side, face, side in the shade, deep grooves */
  lit: string;
  face: string;
  shade: string;
  groove: string;
  paint: string;
  second: string;
  leaf: string;
  bloom: string;
}

/** A fluted column that stands on y = 0. A broken one has a ragged top. */
function drawColumn(pen: Pen, { lit, face, shade, groove, line }: Marble, high: number, broken: boolean, bite = 0) {
  const top = broken ? -high : -high + 0.1;
  const shaft = (c: Ctx) => {
    c.moveTo(-0.115, -0.05);
    c.quadraticCurveTo(-0.125, top * 0.5, -0.095, top);
    if (broken) {
      c.lineTo(-0.04, top + 0.05 + bite * 0.05);
      c.lineTo(0.02, top - 0.02);
      c.lineTo(0.06, top + 0.06);
    }
    c.lineTo(0.095, top + (broken ? 0.02 : 0));
    c.quadraticCurveTo(0.125, top * 0.5, 0.115, -0.05);
    c.closePath();
  };
  pen.form(face, shaft, 0.018, line);
  pen.clip(shaft, () => {
    pen.flat(lit, -0.13, -high - 0.1, 0.07, high + 0.1);
    pen.flat(shade, 0.045, -high - 0.1, 0.1, high + 0.1);
    for (const x of [-0.07, -0.025, 0.025, 0.07]) pen.line(groove, 0.017, [x, 0], [x * 0.84, -high - 0.05]);
    // Drums lie on each other
    for (let y = -0.3; y > -high; y -= 0.29) pen.line(withAlpha(line, 0.4), 0.01, [-0.13, y], [0.13, y]);
  });
  pen.box(face, -0.15, -0.055, 0.3, 0.06, 0.02, 0.016);
  if (broken) return;
  pen.poly(face, [[-0.1, top + 0.01], [0.1, top + 0.01], [0.15, top - 0.055], [-0.15, top - 0.055]], 0.016);
  pen.box(lit, -0.165, top - 0.1, 0.33, 0.05, 0.01, 0.016);
}

function drawThistle(pen: Pen, { leaf, bloom, look, line }: Marble, high: number, lean: number) {
  pen.curve(leaf, 0.026, [[0, 0], [lean * 0.4, -high * 0.5], [lean, -high]]);
  for (const [t, s] of [[0.2, 1], [0.38, -1], [0.56, 1]]) {
    const [x, y] = [lean * t, -high * t];
    pen.poly(leaf, [[x, y], [x + s * 0.06, y - 0.07], [x + s * 0.08, y - 0.02], [x + s * 0.15, y - 0.06], [x + s * 0.09, y + 0.02]], 0.008);
  }
  for (let i = 0; i < 5; i++) pen.line(bloom, 0.022, [lean, -high - 0.02], [lean - 0.05 + i * 0.025, -high - 0.11 - (i % 2) * 0.016]);
  pen.ball(leaf, lean, -high, 0.042, 0.04, 0, 0.01);
  pen.arc(withAlpha(line, 0.5), 0.008, lean, -high + 0.01, 0.024, 3.4, 6);
  pen.disc(look.pale, lean - 0.012, -high - 0.012, 0.008);
}

/** The frieze: cats hunt a mouse, and the mouse hunts a cat */
function drawFrieze(pen: Pen, color: string, from: number, to: number, y: number, shift: number) {
  const wide = 0.34;
  for (let i = 0; from + (i + 0.5) * wide < to; i++) {
    pen.at(from + (i + 0.5) * wide, y, 0.15, (p) => {
      if (wrap(i + shift, 3) === 2) {
        p.disc(color, -0.1, 0.18, 0.34, 0.2);
        p.disc(color, 0.26, 0.12, 0.17, 0.14);
        for (const x of [0.18, 0.32]) p.disc(color, x, -0.06, 0.09);
        p.curve(color, 0.07, [[-0.4, 0.2], [-0.66, 0.06], [-0.84, 0.24]]);
        for (const x of [-0.24, 0.1]) p.line(color, 0.08, [x, 0.3], [x - 0.08, 0.44]);
        return;
      }
      p.limb(color, [[-0.56, -0.02], [-0.1, -0.14], [0.4, -0.04]], [0.17, 0.15, 0.17], 0);
      for (const [x, d] of [[-0.6, -0.34], [-0.5, -0.12], [0.42, 0.2], [0.5, 0.42]]) p.limb(color, [[x, 0], [x + d * 0.6, 0.22], [x + d, 0.42]], [0.1, 0.07, 0.055], 0);
      p.disc(color, 0.68, -0.22, 0.21, 0.18);
      for (const s of [-1, 1]) p.facet(color, [0.68 + s * 0.2, -0.26], [0.68 + s * 0.18, -0.56], [0.68 + s * 0.02, -0.36]);
      p.curve(color, 0.09, [[-0.64, -0.06], [-0.94, -0.18], [-0.9, -0.48]]);
    });
  }
}

/** A seated figure of stone, about 1.3 units high */
function drawStatue(pen: Pen, { lit, face, shade, line, groove }: Marble) {
  pen.box(face, -0.42, -0.24, 0.84, 0.25, 0.01);
  pen.box(lit, -0.47, -0.3, 0.94, 0.07, 0.01);
  pen.box(shade, -0.26, -0.92, 0.52, 0.64, 0.03);
  pen.form(face, (c) => {
    c.moveTo(-0.17, -0.98);
    c.quadraticCurveTo(-0.27, -0.76, -0.24, -0.56);
    c.quadraticCurveTo(-0.36, -0.5, -0.32, -0.3);
    c.lineTo(0.32, -0.3);
    c.quadraticCurveTo(0.36, -0.5, 0.24, -0.56);
    c.quadraticCurveTo(0.27, -0.76, 0.17, -0.98);
    c.quadraticCurveTo(0, -1.06, -0.17, -0.98);
  });
  for (const x of [-0.22, -0.11, 0, 0.11, 0.22]) pen.curve(groove, 0.018, [[x * 0.6, -0.56], [x * 1.04, -0.44], [x * 1.1, -0.31]]);
  for (const y of [-0.9, -0.82]) pen.curve(groove, 0.016, [[-0.13, y], [0.02, y + 0.09], [0.14, y - 0.01]]);
  for (const s of [-1, 1]) {
    pen.limb(face, [[s * 0.17, -0.92], [s * 0.3, -0.74], [s * 0.25, -0.56]], [0.055, 0.048, 0.04]);
    pen.ball(lit, s * 0.22, -0.54, 0.05, 0.036);
  }
  pen.limb(face, [[0, -0.98], [0, -1.07]], [0.05, 0.046]);
  for (let i = 0; i < 9; i++) pen.ball(shade, ...polar(0.125, Math.PI * (0.9 + i * 0.15), 0, -1.19), 0.045, undefined, 0, 0.012);
  pen.ball(lit, 0, -1.17, 0.115, 0.13);
  for (const s of [-1, 1]) {
    pen.arc(line, 0.014, s * 0.045, -1.17, 0.024, 0.2, Math.PI - 0.2);
    pen.line(line, 0.012, [s * 0.025, -1.21], [s * 0.07, -1.215]);
  }
  pen.line(line, 0.012, [0, -1.18], [0.012, -1.135], [-0.006, -1.13]);
  pen.arc(line, 0.014, 0, -1.115, 0.03, 0.4, Math.PI - 0.4);
}

function drawDog(pen: Pen, look: Look, coat: string, cap: string, line: string, stride: number) {
  const far = deep(look, coat, 0.2);
  const s = stride < 0.5 ? 1 : -1;
  for (const [x, d, tone] of [[-0.24, 0.2, far], [0.2, -0.16, far], [-0.28, -0.2, coat], [0.24, 0.22, coat]] as const) pen.limb(tone, [[x, -0.3], [x + d * s * 0.4, -0.15], [x + d * s, -0.02]], [0.07, 0.045, 0.04]);
  pen.limb(coat, [[-0.34, -0.46], [-0.52, -0.6], [-0.5, -0.76]], [0.045, 0.04, 0.025]);
  pen.blob(coat, [[-0.42, -0.42], [-0.2, -0.54], [0.16, -0.52], [0.36, -0.44], [0.32, -0.26], [0, -0.24], [-0.34, -0.26]]);
  pen.limb(coat, [[0.26, -0.42], [0.36, -0.6]], [0.12, 0.1]);
  pen.ball(coat, 0.42, -0.7, 0.16, 0.14);
  pen.ball(light(look, coat, 0.4), 0.55, -0.65, 0.1, 0.07);
  pen.disc(line, 0.63, -0.68, 0.034, 0.028);
  pen.limb(near(look, 350, 0.6), [[0.52, -0.6], [0.5, -0.5]], [0.028, 0.034], 0.012);
  pen.disc(line, 0.46, -0.74, 0.022, 0.028);
  pen.blob(far, [[0.3, -0.8], [0.22, -0.76], [0.2, -0.56], [0.3, -0.58]]);
  // A sun hat and a camera
  pen.ball(cap, 0.38, -0.82, 0.23, 0.05, -0.1);
  pen.form(cap, (c) => {
    c.moveTo(0.24, -0.82);
    c.quadraticCurveTo(0.26, -1, 0.38, -0.99);
    c.quadraticCurveTo(0.5, -0.99, 0.52, -0.85);
    c.closePath();
  });
  pen.line(line, 0.022, [0.28, -0.52], [0.36, -0.36], [0.46, -0.52]);
  pen.box(line, 0.28, -0.4, 0.17, 0.11, 0.02);
  pen.ball(look.pale, 0.365, -0.345, 0.034);
}

type Stop = 'guide' | 'shade' | 'photo' | 'dogs' | 'noon' | 'fan' | 'stroke' | 'drink';
const STOPS: readonly [Stop, number][] = [['guide', 2.0], ['shade', 1.4], ['photo', 1.25], ['noon', 1.9], ['fan', 1.15], ['dogs', 1.5], ['stroke', 1.0], ['drink', 1.35]];
const TOUR = STOPS.reduce((sum, [, wide]) => sum + wide, 0);

// scheme-mode: semantic — bg for marble and light, foregrounds for sky, thistles, cats and clothes
export const templeCatTourists: PatternGenerator = {
  name: 'temple-cat-tourists',
  displayName: 'Temple Cat Tourists',
  description:
    'The temple belongs to the cats, and they show visitors round. A tabby lifts its tail as a flag, one sells shade, one enjoys the view from a broken column, a statue has three on its lap, a group of dogs is late, and at noon the ruin is closed for sleep.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const templeSize = getParam(options, paramDefs, 'templeSize');
    const cats = getParam(options, paramDefs, 'cats');
    const visitors = getParam(options, paramDefs, 'visitors');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstStop, firstFur, firstHue] = rolls(forkRand(rand), 5);
    const stoneAt = forkPlaces(rand);
    const catAt = forkPlaces(rand);
    const stopAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.285, 62);

    const colors = look.single ? [look.brights[0], toned(look, look.brights[0], 0.72)] : look.brights.map((color) => toned(look, color, night ? 0.56 : 0.5));
    const line = lerpColor(ink, colors[0], 0.06);
    const blue = look.single ? toned(look, colors[0], night ? 0.22 : 0.62) : toned(look, near(look, 212, 0.6), night ? 0.22 : 0.62);
    const stone = night ? toned(look, lerpColor(bg, pale, 0.5), 0.58) : lerpColor(pale, near(look, 40, 0.8), look.single ? 0 : 0.16);
    const marble: Marble = {
      look,
      line,
      lit: lerpColor(stone, pale, 0.6),
      face: stone,
      shade: lerpColor(stone, ink, 0.2),
      groove: lerpColor(stone, ink, 0.34),
      paint: colors[0],
      second: colors[0],
      leaf: look.single ? lerpColor(ink, colors[0], 0.6) : near(look, 135, night ? 0.5 : 0.42),
      bloom: look.single ? (night ? pale : ink) : near(look, 300, 0.5),
    };
    const ground = night ? toned(look, lerpColor(bg, near(look, 36, 0.4), 0.4), 0.3) : lerpColor(bg, near(look, 38, 0.7), look.single ? 0.24 : 0.42);
    const shadow = withAlpha(ink, night ? 0.3 : 0.2);

    // Coats
    const [orange, dark, grey] = [lerpColor(near(look, 14, 0.62), near(look, 42, 0.76), 0.5), lerpColor(ink, pale, 0.1), lerpColor(ink, pale, 0.6)];
    const cream = lerpColor(pale, near(look, 40, 0.8), look.single ? 0 : 0.3);
    const brown = lerpColor(near(look, 24, 0.34), ink, 0.2);
    const sand = lerpColor(near(look, 40, 0.68), pale, 0.2);
    const pink = look.single ? lerpColor(pale, ink, 0.3) : near(look, 352, 0.66);
    const coats: Pick<Fur, 'base' | 'mark' | 'second' | 'belly' | 'tips' | 'kind'>[] = [
      { base: orange, mark: lerpColor(near(look, 14, 0.42), near(look, 30, 0.4), 0.4), second: dark, belly: pale, tips: pale, kind: 'tabby' },
      { base: dark, mark: dark, second: dark, belly: pale, tips: pale, kind: 'bib' },
      { base: pale, mark: orange, second: dark, belly: pale, tips: pale, kind: 'patches' },
      { base: grey, mark: lerpColor(ink, pale, 0.28), second: dark, belly: lerpColor(grey, pale, 0.7), tips: grey, kind: 'tabby' },
      { base: cream, mark: brown, second: brown, belly: cream, tips: brown, kind: 'mask' },
      { base: dark, mark: dark, second: dark, belly: dark, tips: dark, kind: 'plain' },
      { base: sand, mark: brown, second: brown, belly: pale, tips: sand, kind: 'spots' },
      { base: brown, mark: lerpColor(brown, ink, 0.4), second: sand, belly: sand, tips: sand, kind: 'tabby' },
    ];
    const furOf = (n: number): Fur => {
      const coat = coats[wrap(n + Math.floor(firstFur * 8), coats.length)];
      return { ...coat, eye: near(look, 62, 0.84), pink, line: coat.base === dark ? lerpColor(ink, pale, 0.45) : line, shade: withAlpha(ink, 0.2) };
    };
    type PoseName = 'sit' | 'walk' | 'sleep' | 'reach' | 'belly' | 'drink';
    const cat = (n: number, x: number, y: number, pose: PoseName, size: number, mirror: boolean, mood: CatMood = 'calm', more?: (p: Pen) => void) => {
      if (Math.abs(x) > halfX + 0.7 || y < -halfY - 0.1 || y > halfY + 1) return;
      pen.at(x, y, size, (p) => {
        if (more) more(p);
        const fur = furOf(n);
        if (pose === 'sleep' || pose === 'belly' || pose === 'drink') POSES[pose](p, fur);
        else POSES[pose](p, fur, mood);
      }, 0, mirror, 0.03);
    };

    const down = 1.94;
    const offY = (slideY - 0.5) * down + 0.4;
    const block = 3.05 * templeSize;
    pen.flat(blue, -halfX, -halfY, halfX * 2, halfY * 2);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      if (base - 2 > halfY || base + 0.7 < -halfY) continue;
      const slide = slideX * 9 + row * 1.37;
      const sky = lerpColor(blue, pale, night ? 0.03 : wrap(row, 2) ? 0.16 : 0.06);
      pen.flat(sky, -halfX, base - down + 0.36, halfX * 2, down);
      // Hills
      const hill = lerpColor(sky, marble.leaf, 0.4);
      pen.form(hill, (c) => {
        c.moveTo(-halfX, base);
        for (let i = Math.floor((-halfX - slide) / 0.5) - 1; i * 0.5 + slide < halfX + 0.5; i++) c.lineTo(i * 0.5 + slide, base - 0.5 - Math.sin(i * 0.9 + row) * 0.14 - Math.sin(i * 0.37 + row * 2) * 0.12);
        c.lineTo(halfX, base);
      }, 0);
      pen.flat(ground, -halfX, base - 0.3, halfX * 2, 0.7);

      for (let i = Math.floor((-halfX - slide) / block) - 1; i * block + slide < halfX + block; i++) {
        const x = slide + (i + 0.5) * block;
        if (Math.abs(x) > halfX + block * 0.6) continue;
        const own = stoneAt(row, i);
        const [hue, chip, up, far, who] = rolls(own, 5);
        const kind = wrap(i + row, 2) === 0 ? 'temple' : wrap(i + row * 3, 4) === 1 ? 'statue' : 'ruin';
        const paint = distinct(marble.face, [colors[wrap(i * 2 + row + Math.floor(firstHue * 7 + hue), colors.length)], ...colors, ink], 100);
        const here: Marble = { ...marble, paint, second: distinct(paint, [pale, ink], 90) };
        const mine = (k: number) => catAt(row, i, k)();
        const T = templeSize;
        // Long shade on the ground
        const falls = (sx: number, wide: number, long: number) => pen.facet(shadow, [sx - wide, base - 0.13], [sx + wide, base - 0.13], [sx + wide + long, base + 0.4], [sx - wide + long, base + 0.4]);
        if (kind === 'temple') {
          const [half, high] = [1.18 * T, 0.88 * T];
          const step = 0.075;
          pen.flat(lerpColor(sky, ink, 0.24), x - half + 0.1, base - high - 0.4, half * 2 - 0.2, high + 0.2);
          for (let k = 0; k < 5; k++) falls(x + (k - 2) * half * 0.46, 0.09, 0.5);
          for (let k = 0; k < 3; k++) pen.box(k === 2 ? here.lit : here.face, x - half - 0.2 + k * 0.08, base - 0.12 - (k + 1) * step, half * 2 + 0.4 - k * 0.16, step, 0, 0.014);
          const floor = base - 0.12 - step * 3;
          for (let k = 0; k < 5; k++) pen.at(x + (k - 2) * half * 0.46, floor, 1, (p) => drawColumn(p, here, high, false), 0, false, 0.018);
          const beam = floor - high;
          pen.box(here.face, x - half - 0.02, beam - 0.09, half * 2 + 0.04, 0.09, 0, 0.014);
          pen.box(paint, x - half - 0.02, beam - 0.3, half * 2 + 0.04, 0.21, 0, 0.014);
          drawFrieze(pen, here.second, x - half, x + half, beam - 0.195, i);
          pen.box(here.lit, x - half - 0.1, beam - 0.36, half * 2 + 0.2, 0.07, 0, 0.014);
          const roof = beam - 0.36;
          if (chip < 0.62) {
            const peak = 0.36 * T;
            pen.poly(here.face, [[x - half - 0.12, roof], [x, roof - peak], [x + half + 0.12, roof]], 0.018);
            pen.poly(lerpColor(paint, ink, 0.12), [[x - half * 0.72, roof - 0.045], [x, roof - peak * 0.78], [x + half * 0.72, roof - 0.045]], 0.012);
            // A sleeping cat of stone
            pen.at(x - 0.02, roof - 0.06, 0.24 * T, (p) => {
              p.disc(here.second, 0, -0.26, 0.6, 0.28);
              p.disc(here.second, 0.52, -0.26, 0.26, 0.22);
              for (const s of [-1, 1]) p.facet(here.second, [0.52 + s * 0.24, -0.34], [0.52 + s * 0.2, -0.64], [0.52, -0.42]);
              p.curve(here.second, 0.12, [[-0.54, -0.2], [-0.84, -0.12], [-0.9, -0.34]]);
            });
            if (mine(1) < cats) cat(i * 3 + row, x - half * 0.72, roof - peak * 0.24, 'sit', 0.36, false);
            if (mine(2) < cats) cat(i * 3 + row + 1, x + half * 0.62, roof - peak * 0.36, 'sleep', 0.36, true);
          } else {
            // The roof has gone, and the edge is a good place
            if (mine(1) < cats) cat(i * 3 + row, x - half * 0.6, roof, 'belly', 0.42, false);
            if (mine(2) < cats) cat(i * 3 + row + 1, x + half * 0.02, roof, 'sit', 0.42, up < 0.5, 'happy');
            if (mine(3) < cats) cat(i * 3 + row + 5, x + half * 0.66, roof, 'walk', 0.42, up < 0.5);
          }
          if (mine(4) < cats) cat(i * 5 + row * 2 + 2, x - half * 0.69, floor, 'reach', 0.42, true, 'keen');
          if (mine(5) < cats) cat(i * 5 + row * 2 + 4, x + half * 0.69, floor, far < 0.5 ? 'sit' : 'sleep', 0.42, false);
        } else if (kind === 'ruin') {
          for (let k = 0; k < 4; k++) {
            const [high, bite] = [[0.86, 0.5, 1.12, 0.64][(k + Math.floor(chip * 4)) % 4] * T, (hue * 7 + k * 0.37) % 1];
            const cx = x + (k - 1.5) * 0.56 * T;
            falls(cx, 0.09, 0.3 + high * 0.36);
            pen.box(here.face, cx - 0.2, base - 0.2, 0.4, 0.08, 0, 0.014);
            pen.at(cx, base - 0.2, 1, (p) => drawColumn(p, here, high, true, bite), 0, false, 0.018);
            // One is a column with a view
            if (mine(k + 1) < cats * 0.95) cat(i * 3 + row + k * 3, cx, base - 0.19 - high, k === 1 ? 'reach' : 'sit', 0.4, k % 2 === 1, k === 2 ? 'happy' : 'calm');
          }
          // A drum has rolled away
          pen.at(x + 1.24 * T, base - 0.22, 1, (p) => {
            p.ball(here.shade, 0.09, -0.02, 0.17);
            p.ball(here.face, 0, 0, 0.17);
            for (let k = 0; k < 10; k++) p.line(here.groove, 0.014, polar(0.13, k * 0.628), polar(0.165, k * 0.628));
            p.disc(here.groove, 0, 0, 0.03);
          });
        } else {
          falls(x, 0.4, 0.6);
          pen.at(x, base - 0.1, 1.06 * T, (p) => drawStatue(p, here), 0, false, 0.02);
          const lap = base - 0.1 - 0.5 * T;
          if (mine(1) < cats + 0.3) cat(i + row * 2 + 1, x - 0.16 * T, lap - 0.06, 'sleep', 0.27 * T, false);
          if (mine(2) < cats) cat(i + row * 2 + 3, x + 0.17 * T, lap - 0.04, 'sit', 0.29 * T, true, 'happy');
          if (mine(3) < cats) cat(i + row * 2 + 6, x, lap + 0.08, 'belly', 0.27 * T, true);
          if (mine(4) < cats) cat(i + row * 2 + 4, x, base - 0.1 - 1.36 * T, 'sit', 0.27, who < 0.5);
          for (const s of [-1, 1]) {
            pen.at(x + s * 0.98 * T, base - 0.14, 1, (p) => drawColumn(p, here, (s < 0 ? 0.74 : 0.42) * T, true, chip), 0, false, 0.018);
            if (mine(5 + s) < cats) cat(i + row + (s < 0 ? 0 : 5), x + s * 0.98 * T, base - 0.13 - (s < 0 ? 0.74 : 0.42) * T, 'sit', 0.4, s > 0);
          }
        }
        // Thistles
        for (const [k, at] of [[0, -0.5], [1, -0.455], [2, 0.47]] as const) pen.at(x + at * block, base - 0.06 + k * 0.03, 1, (p) => drawThistle(p, here, 0.34 + ((hue * 5 + k * 0.3) % 1) * 0.2, k === 1 ? 0.1 : -0.06), 0, false, 0.014);
      }

      // The tour in front
      const front = base + 0.26;
      const tour = slideX * TOUR + row * TOUR * 0.41;
      for (let loop = Math.floor((-halfX - tour) / TOUR) - 1; loop * TOUR + tour < halfX + 1; loop++) {
        let at = tour + loop * TOUR;
        const first = Math.floor(firstStop * STOPS.length);
        for (let k = 0; k < STOPS.length; k++) {
          const [stop, wide] = STOPS[(k + first) % STOPS.length];
          const x = at + wide / 2;
          at += wide;
          if (Math.abs(x) > halfX + 1.4 || front < -halfY - 0.1 || front > halfY + 1) continue;
          const own = stopAt(row, loop, k);
          const people = [0, 1].map(() => wearOf(look, own, ground, colors));
          const [hue, a, b, hatA, hatB] = rolls(own, 5);
          const n = k * 3 + loop * 5 + row * 2;
          const hats = ['straw', 'straw', 'cap', 'scarf', 'straw'] as const;
          const person = (which: 0 | 1, px: number, pose: Pose, extra?: Extras, size = 0.72, mirror = false, more: Partial<Wear> = {}) => {
            if ((which ? b : a) > visitors) return;
            pen.disc(shadow, x + px + 0.08, front, 0.16, 0.035);
            const wear = people[which];
            pen.at(x + px, front, size, (p) => drawPerson(p, { ...wear, hat: pick(hats, which ? hatB : hatA), hatColor: distinct(wear.hair, [near(look, 46, 0.78), pale, ...colors], 70), ...more }, pose, extra), 0, mirror, 0.024);
          };
          const stand = { hip: [0, -0.46], neck: [0, -0.78], feet: [[-0.07, 0], [0.07, 0]] } as const;
          const walk = { hip: [0, -0.46], neck: [0.04, -0.77], feet: [[-0.2, -0.03], [0.17, 0]] } as const;
          const flag = distinct(ground, [colors[wrap(n, colors.length)], ...colors], 90);
          if (stop === 'guide') {
            pen.disc(shadow, x + 0.68, front, 0.32, 0.04);
            // The tail is the flag of the group
            cat(3 - Math.floor(firstFur * 8), x + 0.66, front, 'walk', 0.6, false, 'happy', (p) => {
              p.line(line, 0.03, [-0.64, -0.9], [-0.68, -1.5]);
              p.poly(flag, [[-0.68, -1.5], [-1.08, -1.38], [-0.67, -1.22]]);
            });
            person(0, -0.12, { ...walk, hands: [[-0.14, -0.46], [0.26, -0.84]], mood: 'smile' });
            person(1, -0.66, { ...walk, hands: [[0.12, -0.56], [0.2, -0.58]], mood: 'open' }, { held: [null, (p) => {
              p.box(pale, -0.12, -0.12, 0.24, 0.15, 0.01);
              p.line(flag, 0.016, [-0.08, -0.03], [-0.02, -0.08], [0.03, -0.03], [0.09, -0.08]);
            }] });
          } else if (stop === 'shade') {
            // It sells shade
            pen.facet(shadow, [x - 0.36, front - 0.03], [x + 0.34, front - 0.03], [x + 0.46, front + 0.07], [x - 0.24, front + 0.07]);
            pen.line(line, 0.05, [x - 0.02, front], [x - 0.02, front - 0.98]);
            pen.line(pale, 0.026, [x - 0.02, front], [x - 0.02, front - 0.98]);
            const canopy = (c: Ctx) => {
              c.moveTo(x - 0.5, front - 0.8);
              c.quadraticCurveTo(x - 0.4, front - 1.16, x - 0.02, front - 1.18);
              c.quadraticCurveTo(x + 0.36, front - 1.16, x + 0.46, front - 0.8);
              for (let i = 0; i < 6; i++) c.quadraticCurveTo(x + 0.38 - i * 0.16, front - 0.72, x + 0.3 - i * 0.16, front - 0.8);
              c.closePath();
            };
            pen.form(flag, canopy, 0.018);
            pen.clip(canopy, () => {
              for (const s of [-1, 0, 1]) pen.facet(distinct(flag, [pale, ink], 80), [x - 0.02, front - 1.2], [x - 0.02 + (s * 2 - 0.5) * 0.16, front - 0.7], [x - 0.02 + (s * 2 + 0.5) * 0.16, front - 0.7]);
            });
            cat(n, x - 0.24, front, 'sit', 0.5, false, 'happy');
            pen.box(near(look, 28, 0.44), x + 0.1, front - 0.2, 0.3, 0.2, 0.01, 0.018);
            person(0, 0.62, { ...stand, hands: [[-0.1, -0.44], [0.26, -0.5]], mood: 'puff' }, undefined, 0.72, true);
            for (let i = 0; i < 3; i++) pen.ball(near(look, 46, 0.76), x + 0.17 + i * 0.075, front - 0.22 - (i % 2) * 0.02, 0.036, 0.022, 0, 0.012);
          } else if (stop === 'photo') {
            cat(n, x + 0.36, front, 'sit', 0.52, true, 'calm');
            person(0, -0.3, { hip: [-0.06, -0.36], neck: [0.06, -0.66], hands: [[0.24, -0.72], [0.26, -0.7]], feet: [[-0.22, 0], [0.12, 0]], mood: 'smile' }, { held: [null, (p) => {
              p.box(line, -0.04, -0.07, 0.13, 0.1, 0.02);
              p.ball(pale, 0.09, -0.02, 0.032);
              for (const t of [-0.5, 0, 0.5]) p.line(near(look, 48, 0.8), 0.016, polar(0.06, t, 0.09, -0.1), polar(0.12, t, 0.09, -0.1));
            }] });
          } else if (stop === 'dogs') {
            [0.42, -0.36].forEach((px, i) => {
              if ((i ? b : a) > visitors) return;
              pen.disc(shadow, x + px, front, 0.26, 0.035);
              pen.at(x + px, front - (i ? 0.02 : 0), 0.6, (p) => drawDog(p, look, i ? lerpColor(pale, brown, 0.24) : near(look, 26, 0.5), distinct(ground, [colors[wrap(n + i * 2, colors.length)], ...colors], 80), line, i ? hue : 1 - hue), 0, false, 0.026);
              pen.disc(withAlpha(pale, 0.7), x + px - 0.42, front - 0.03, 0.06, 0.035);
            });
          } else if (stop === 'noon') {
            // Closed: they sleep across the way behind a cord
            for (const px of [-0.52, 0.04, 0.6]) {
              pen.disc(shadow, x + px, front, 0.32, 0.04);
              if (catAt(row, loop, k * 10 + Math.round(px * 10))() < cats + 0.1) cat(n + Math.round(px * 5), x + px, front, px === 0.04 ? 'belly' : 'sleep', 0.44, px > 0.3);
            }
            for (const px of [-0.86, 0.02, 0.9]) {
              pen.limb(near(look, 46, 0.72), [[x + px, front + 0.06], [x + px, front - 0.2]], [0.026, 0.02], 0.014);
              pen.ball(near(look, 46, 0.72), x + px, front - 0.23, 0.036, undefined, 0, 0.014);
            }
            for (const px of [-0.86, 0.02]) pen.curve(flag, 0.034, [[x + px, front - 0.18], [x + px + 0.44, front - 0.06], [x + px + 0.88, front - 0.18]]);
          } else if (stop === 'fan') {
            person(0, -0.28, { ...stand, hands: [[-0.14, -0.5], [0.16, -0.74]], face: 0, mood: 'puff' }, { held: [null, (p) => p.at(0.02, 0, 1, (f) => {
              f.form(flag, (c) => {
                c.moveTo(0, 0);
                c.arc(0, 0, 0.19, -2.4, -0.5);
                c.closePath();
              });
              for (const t of [-2.0, -1.45, -0.9]) f.line(distinct(flag, [pale, ink], 80), 0.016, [0, 0], polar(0.18, t));
            })] }, 0.72, false, { hat: 'straw' });
            cat(n, x + 0.3, front, 'belly', 0.48, false);
          } else if (stop === 'stroke') {
            person(1, -0.2, { hip: [-0.06, -0.26], neck: [0.06, -0.56], hands: [[0.24, -0.36], [0.33, -0.4]], feet: [[-0.2, 0], [0.12, 0]], mood: 'laugh', nod: 0.12 }, undefined, 0.66, false, { child: true });
            cat(n + 1, x + 0.22, front, 'sit', 0.46, true, 'happy');
          } else {
            pen.ball(marble.shade, x + 0.26, front - 0.03, 0.18, 0.06, 0, 0.018);
            pen.disc(near(look, 205, 0.64), x + 0.26, front - 0.05, 0.14, 0.032);
            cat(n + 2, x - 0.06, front, 'drink', 0.5, false);
            person(1, 0.56, { ...stand, hands: [[0.16, -0.62], [-0.08, -0.86]], face: 0, mood: 'smile' });
          }
        }
      }
    }
    ctx.restore();
  },
};
