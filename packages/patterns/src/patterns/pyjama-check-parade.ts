import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'paradeSize', label: 'Parade Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'checks', label: 'Check Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'slippers', label: 'Slippers', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Checked cloth ─────────

interface Cloth {
  base: string;
  one: string;
  two: string;
  /** Which of the checks */
  kind: number;
  /** Width of a check */
  size: number;
}
const CHECKS = 14;

/** Fills the area with checks that follow the cloth. `turn` is the lean of the body part. */
function drawChecks(pen: Pen, { base, one, two, kind, size }: Cloth, [x0, y0, x1, y1]: Area) {
  // Small checks would melt into one tone
  const s = Math.max(1, 60 / pen.pixel) * size;
  const soft = lerpColor(base, one, 0.5);
  const stripes = (color: string, step: number, wide: number, shift = 0) => {
    const { ctx } = pen;
    ctx.fillStyle = color;
    for (let x = Math.floor(x0 / step) * step + shift; x < x1; x += step) ctx.fillRect(x, y0, wide, y1 - y0);
  };
  const rows = (color: string, step: number, wide: number, shift = 0) => {
    const { ctx } = pen;
    ctx.fillStyle = color;
    for (let y = Math.floor(y0 / step) * step + shift; y < y1; y += step) ctx.fillRect(x0, y, x1 - x0, wide);
  };
  const squares = (color: string, step: number, wide: number, shift = 0) => {
    const { ctx } = pen;
    ctx.fillStyle = color;
    for (let x = Math.floor(x0 / step) * step + shift; x < x1; x += step) for (let y = Math.floor(y0 / step) * step + shift; y < y1; y += step) ctx.fillRect(x, y, wide, wide);
  };
  const board = (color: string, step: number) => {
    squares(color, step * 2, step);
    squares(color, step * 2, step, step);
  };
  const diamonds = (color: string, step: number, wide: number) => pen.form(color, (c) => {
    for (let x = Math.floor(x0 / step) * step; x < x1 + step; x += step) for (let y = Math.floor(y0 / step) * step; y < y1 + step; y += step) {
      c.moveTo(x, y - wide);
      c.lineTo(x + wide * 0.7, y);
      c.lineTo(x, y + wide);
      c.lineTo(x - wide * 0.7, y);
      c.closePath();
    }
  }, 0);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  if (kind === 0) { // Gingham
    stripes(soft, s * 2, s);
    rows(soft, s * 2, s);
    squares(one, s * 2, s);
  } else if (kind === 1) board(one, s * 1.1);
  else if (kind === 2) { // Windows
    stripes(one, s * 2.2, s * 0.4);
    rows(one, s * 2.2, s * 0.4);
  } else if (kind === 3) { // A plaid with two widths
    stripes(soft, s * 3.4, s * 1.5);
    rows(soft, s * 3.4, s * 1.5);
    squares(one, s * 3.4, s * 1.5);
    stripes(two, s * 3.4, s * 0.35, s * 2.3);
    rows(two, s * 3.4, s * 0.35, s * 2.3);
  } else if (kind === 4) { // Diamonds with a net
    diamonds(one, s * 2.4, s * 1.15);
    stripes(two, s * 2.4, s * 0.22, s * 1.1);
  } else if (kind === 5) { // Two lines each way
    for (const shift of [0, s * 0.7]) {
      stripes(one, s * 2.6, s * 0.36, shift);
      rows(one, s * 2.6, s * 0.36, shift);
    }
  } else if (kind === 6) { // Checks with a dot
    board(one, s * 1.4);
    pen.form(two, (c) => {
      for (let x = Math.floor(x0 / (s * 2.8)) * s * 2.8; x < x1; x += s * 2.8) for (let y = Math.floor(y0 / (s * 2.8)) * s * 2.8; y < y1; y += s * 2.8) for (const k of [0.7, 2.1]) {
        c.moveTo(x + s * k + s * 0.34, y + s * (2.8 - k));
        c.arc(x + s * k, y + s * (2.8 - k), s * 0.34, 0, TAU);
      }
    }, 0);
  } else if (kind === 7) { // Bricks of three tones
    rows(one, s * 2, s);
    squares(two, s * 2, s * 0.9);
  } else if (kind === 8) { // Broad bands that cross
    stripes(one, s * 3, s * 1.2);
    rows(two, s * 3, s * 1.2);
    squares(lerpColor(one, two, 0.5), s * 3, s * 1.2);
  } else if (kind === 9) { // Small squares in large ones
    squares(one, s * 2.2, s * 1.7);
    squares(base, s * 2.2, s * 0.8, s * 0.45);
  } else if (kind === 10) { // Plus fine lines
    rows(one, s * 1.8, s * 0.95);
    stripes(two, s * 1.8, s * 0.3);
  } else if (kind === 11) { // Large board, small board
    board(one, s * 1.7);
    squares(two, s * 1.7, s * 0.6, s * 0.55);
  } else if (kind === 12) { // Diamonds side by side
    diamonds(one, s * 2, s * 1.42);
    diamonds(two, s * 2, s * 0.55);
  } else { // Night plaid
    stripes(two, s * 2.8, s * 1.7);
    rows(soft, s * 2.8, s * 0.9);
    rows(one, s * 2.8, s * 0.3, s * 1.5);
    stripes(base, s * 2.8, s * 0.3, s * 0.7);
  }
}

// ── Marchers, one unit tall, standing on y = 0 ─────────

interface Sleeper {
  wear: Wear;
  cloth: Cloth;
  second: Cloth;
  gown: boolean;
  /** 0 bare feet, 1 plain slippers, 2 slippers with a face */
  shoes: number;
  shoe: string;
  cap: string | null;
  curlers: boolean;
  line: string;
}

/** Pyjamas are cut out of checked cloth: every part has its own direction. */
function drawSleeper(pen: Pen, sleeper: Sleeper, stride: number, hands: readonly [Dot, Dot], mood: Mood, extra: Extras = {}, face: -1 | 0 | 1 = 1, nod = 0) {
  const { look } = pen;
  const { wear, cloth, second, gown, shoes, shoe, cap, curlers, line } = sleeper;
  const { skin, build } = wear;
  const step = stride < 0.5 ? 1 : -1;
  const part = (from: Dot, to: Dot, w0: number, w1: number, what: Cloth, dark = false) => {
    const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
    pen.at(from[0], from[1], 1, (p) => {
      const trace = (c: Ctx) => {
        c.moveTo(-w0, -w0 * 0.5);
        c.quadraticCurveTo(0, -w0 * 1.3, w0, -w0 * 0.5);
        c.lineTo(w1, long);
        c.lineTo(-w1, long);
        c.closePath();
      };
      p.form(what.base, trace, 0.024, line);
      p.clip(trace, () => {
        drawChecks(p, what, [-Math.max(w0, w1) - 0.02, -w0, Math.max(w0, w1) + 0.02, long + 0.02]);
        if (dark) p.flat(withAlpha(line, 0.22), -0.3, -0.3, 0.6, long + 0.4);
      });
    }, Math.atan2(to[1] - from[1], to[0] - from[0]) - Math.PI / 2);
  };
  const foot = (x: number, y: number, up: number, far: boolean) => pen.at(x, y, 1, (p) => {
    if (shoes === 0) p.ball(skin, 0.035, -0.02, 0.075, 0.03);
    else {
      p.form(far ? deep(look, shoe, 0.15) : shoe, (c) => {
        c.moveTo(-0.07, 0.01);
        c.quadraticCurveTo(-0.08, -0.07, 0, -0.07);
        c.quadraticCurveTo(0.17, -0.1, 0.17, 0.01);
        c.closePath();
      });
      if (shoes === 2) {
        for (const k of [0, 1]) p.limb(shoe, [[0.05 + k * 0.05, -0.07], [0.02 + k * 0.05, -0.15]], [0.018, 0.022], 0.014);
        p.disc(line, 0.1, -0.05, 0.012);
        p.disc(look.pale, 0.17, -0.025, 0.017);
      }
    }
  }, up);
  const arm = (i: 0 | 1) => {
    const start: Dot = [(i ? 0.02 : -0.02) + (face === 0 ? (i ? 0.08 : -0.08) * build : 0), -0.72];
    const joint = elbow(start, hands[i], 0.17, 0.165, face === 0 ? (i ? -1 : 1) : 1);
    pen.limb(skin, [between(joint, hands[i], 0.6), hands[i]], [0.026, 0.024], 0.02);
    pen.ball(skin, hands[i][0], hands[i][1], 0.034, undefined, 0, 0.018);
    part(joint, between(joint, hands[i], 0.78), 0.047, 0.058, cloth, !i);
    part(start, joint, 0.052, 0.046, cloth, !i);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  if (extra.back) pen.at(0, -0.78, 1, extra.back);
  arm(0);
  const [near_, far]: [Dot, Dot] = face === 0 ? [[0.08, 0], [-0.08, 0]] : [[0.17 * step, step > 0 ? -0.03 : 0], [-0.17 * step, step > 0 ? 0 : -0.05]];
  for (const [i, spot] of [[0, far], [1, near_]] as const) {
    const start: Dot = face === 0 ? [i ? 0.05 : -0.05, -0.42] : [0, -0.42];
    if (gown) pen.limb(skin, [[spot[0] * 0.7, -0.26], [spot[0], spot[1] - 0.04]], [0.034, 0.028], 0.02);
    foot(spot[0], spot[1], face === 0 ? 0 : spot[0] < 0 ? 0.35 : -0.12, !i);
    if (!gown) part(start, [spot[0] - 0.01, spot[1] - 0.075], 0.072, 0.066, second, !i);
  }
  // Jacket or nightgown
  const low = gown ? -0.17 : -0.36;
  const wide = gown ? 0.2 : 0.128 * build;
  const trace = (c: Ctx) => {
    c.moveTo(-0.05, -0.79);
    c.quadraticCurveTo(-0.12 * build, -0.77, -0.105 * build, -0.62);
    c.lineTo(-wide, low);
    c.quadraticCurveTo(0, low + 0.05, wide, low);
    c.lineTo(0.105 * build, -0.62);
    c.quadraticCurveTo(0.12 * build, -0.77, 0.05, -0.79);
    c.closePath();
  };
  pen.form(cloth.base, trace, 0.026, line);
  pen.clip(trace, () => drawChecks(pen, cloth, [-0.24, -0.82, 0.24, -0.1]));
  if (gown) {
    pen.form(look.pale, (c) => {
      for (let i = 0; i <= 6; i++) c.quadraticCurveTo(-wide + (i - 0.5) * wide / 3, low + 0.07, -wide + i * wide / 3, low + 0.012);
      c.lineTo(wide, low - 0.022);
      c.quadraticCurveTo(0, low + 0.026, -wide, low - 0.022);
      c.closePath();
    }, 0.014, line);
  } else {
    const at = face === 0 ? 0 : 0.045;
    pen.line(line, 0.012, [at, -0.72], [at, low + 0.02]);
    for (const y of [-0.64, -0.54, -0.44]) pen.ball(look.pale, at, y, 0.017, undefined, 0, 0.01);
  }
  // Collar
  pen.facet(cloth.one, [-0.07, -0.8], [0.02, -0.71], [-0.09, -0.7]);
  pen.facet(cloth.one, [0.09, -0.8], [0.03, -0.71], [0.12, -0.7]);
  if (extra.chest) pen.at(0, -0.78, 1, extra.chest);
  const size = wear.child ? 0.13 : 0.11;
  pen.at(Math.sin(nod) * size, -0.785 - Math.cos(nod) * size, size, (h) => {
    drawHead(h, { ...wear, hat: 'none' }, face, mood);
    if (cap) {
      const f = face < 0 ? -1 : 1;
      h.form(cap, (c) => {
        c.moveTo(1.02 * f, -0.36);
        c.bezierCurveTo(0.9 * f, -1.4, -0.3 * f, -2.1, -1.5 * f, -1.2);
        c.quadraticCurveTo(-1.76 * f, -0.7, -1.7 * f, 0.1);
        c.quadraticCurveTo(-1.3 * f, -0.5, -1.05 * f, -0.36);
        c.quadraticCurveTo(0, -0.7, 1.02 * f, -0.36);
      });
      h.stroke(distinct(cap, [look.pale, line], 80), 0.24, (c) => {
        c.moveTo(-1.0 * f, -0.42);
        c.quadraticCurveTo(0, -0.74, 0.98 * f, -0.42);
      });
      h.ball(look.pale, -1.7 * f, 0.2, 0.28);
    } else if (curlers) for (let i = 0; i < 5; i++) h.at(...polar(1, -0.55 - i * 0.5), 1, (r) => r.box(distinct(wear.hair, [cloth.one, look.pale], 80), -0.24, -0.16, 0.48, 0.32, 0.12, 0.1), -0.55 - i * 0.5 + Math.PI / 2);
    extra.head?.(h);
  }, nod, false, 0.13);
  arm(1);
}

function drawTeddy(pen: Pen, fur: string, line: string, pale: string) {
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.09, 0.2, 0.045, 0.06);
    pen.ball(fur, s * 0.11, 0.06, 0.036, 0.06, s * 0.6);
    pen.ball(fur, s * 0.065, -0.12, 0.035);
  }
  pen.ball(fur, 0, 0.1, 0.085, 0.1);
  pen.ball(fur, 0, -0.055, 0.082);
  pen.disc(pale, 0, -0.03, 0.036, 0.028);
  for (const s of [-1, 1]) pen.disc(line, s * 0.032, -0.07, 0.011);
  pen.disc(line, 0, -0.04, 0.013);
}

type Part = 'mayor' | 'horn' | 'drum' | 'guard' | 'pillow' | 'candle' | 'yawn' | 'suit' | 'wave' | 'child' | 'tuba' | 'cup' | 'bed';
const PARADE: readonly Part[] = ['mayor', 'child', 'horn', 'drum', 'tuba', 'pillow', 'guard', 'wave', 'bed', 'candle', 'suit', 'cup', 'yawn', 'child', 'horn', 'pillow', 'wave', 'candle'];

// scheme-mode: semantic — bg for the street, foregrounds for cloth, houses and brass
export const pyjamaCheckParade: PatternGenerator = {
  name: 'pyjama-check-parade',
  displayName: 'Pyjama Check Parade',
  description:
    'Nobody has dressed today, and the whole town marches in checked pyjamas: the mayor with a chain, a band in slippers, a guard with a teddy, a bed as a festival wagon, a baker who yawns, and one person in a suit who is stared at.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const paradeSize = getParam(options, paramDefs, 'paradeSize');
    const checks = getParam(options, paramDefs, 'checks');
    const slippers = getParam(options, paramDefs, 'slippers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstPart, firstHue, firstCheck] = rolls(forkRand(rand), 5);
    const marcherAt = forkPlaces(rand);
    const houseAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.35 * paradeSize, 76);

    const colors = look.single ? [look.brights[0], toned(look, look.brights[0], 0.74)] : look.brights.map((color) => toned(look, color, night ? 0.56 : 0.5));
    const line = lerpColor(ink, colors[0], 0.06);
    const street = night ? toned(look, bg, 0.13) : lerpColor(bg, near(look, 40, 0.8), look.single ? 0.04 : 0.16);
    const stone = lerpColor(street, night ? pale : ink, 0.12);
    const brass = near(look, 46, 0.76);
    const down = 1.2;
    const offY = (slideY - 0.5) * down + 0.4;
    const widths = PARADE.map((part) => (part === 'bed' ? 1.5 : part === 'tuba' ? 0.66 : part === 'child' ? 0.44 : 0.52));
    const full = widths.reduce((sum, wide) => sum + wide, 0);

    pen.flat(street, -halfX, -halfY, halfX * 2, halfY * 2);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + 1.2; row++) {
      const ground = offY + row * down;
      const flip = wrap(row, 2) === 1;
      const slide = slideX * full + row * full * 0.37;
      // Sleepy houses
      const top = ground - down + 0.12;
      const tall = 0.76;
      for (let i = Math.floor((-halfX - slide) / 0.92) - 1; i * 0.92 + slide < halfX; i++) {
        const [hue, high, kind, awake] = rolls(houseAt(row, i), 4);
        const x = slide + i * 0.92;
        const h = tall - 0.18 + high * 0.14;
        const base = ground - 0.18;
        const wall = lerpColor(colors[wrap(i + row * 2 + Math.floor(hue * 3), colors.length)], street, night ? 0.68 : 0.62);
        pen.box(wall, x + 0.02, base - h, 0.88, h, 0, 0.014);
        const roof = lerpColor(wall, ink, night ? 0.4 : 0.32);
        if (kind < 0.5) pen.poly(roof, [[x - 0.03, base - h], [x + 0.46, base - h - 0.2], [x + 0.95, base - h]], 0.014);
        else pen.box(roof, x - 0.02, base - h - 0.07, 0.96, 0.09, 0.02, 0.014);
        for (const s of [0.2, 0.62]) {
          // Windows with closed eyes
          const lit = awake < 0.3 && s < 0.4;
          pen.box(lit ? lerpColor(brass, pale, 0.4) : lerpColor(wall, ink, 0.55), x + s, base - h + 0.1, 0.17, 0.2, [0.08, 0.08, 0.01, 0.01], 0.012);
          pen.arc(lerpColor(wall, pale, 0.4), 0.014, x + s + 0.085, base - h + 0.18, 0.045, 0.3, Math.PI - 0.3);
        }
      }
      pen.flat(lerpColor(street, night ? pale : ink, 0.06), -halfX, ground - 0.18, halfX * 2, 0.06);
      pen.stroke(stone, 0.014, (c) => {
        for (let j = 0; j < 2; j++) for (let i = Math.floor((-halfX - slide) / 0.34) - 1; i * 0.34 + slide < halfX; i++) {
          const x = slide + (i + j * 0.5) * 0.34;
          c.moveTo(x, ground + 0.04 + j * 0.08);
          c.lineTo(x + 0.2, ground + 0.04 + j * 0.08);
        }
      });
      if (top > halfY) continue;

      const tone = lerpColor(street, colors[0], 0.2);
      for (let loop = Math.floor((-halfX - slide) / full) - 1; loop * full + slide < halfX + 1; loop++) {
        let at = slide + loop * full;
        const from = Math.floor(firstPart * PARADE.length);
        for (let k = 0; k < PARADE.length; k++) {
          const index = (k + from) % PARADE.length;
          const part = PARADE[index];
          const x = at + widths[index] / 2;
          at += widths[index];
          if (Math.abs(x) > halfX + 1) continue;
          const own = marcherAt(row, loop, k);
          const wear = wearOf(look, own, tone, colors);
          const other = wearOf(look, own, tone, colors);
          const [hue, stride, hat, shoeRoll, face, gownRoll, dy] = rolls(own, 7);
          const serial = k + loop * PARADE.length + row * 5;
          const clothOf = (n: number): Cloth => {
            const one = part === 'mayor' && !n && !look.single ? near(look, 215, 0.38) : colors[wrap(serial + n * 2 + Math.floor(firstHue * 7), colors.length)];
            const base = distinct(one, [n % 2 || hue < 0.7 ? pale : light(look, colors[wrap(serial + 1, colors.length)], 0.7), pale, ink], 110);
            return { base, one, two: distinct(base, [distinct(one, [colors[wrap(serial + 3 + n, colors.length)], ...colors, ink], 80), ink], 90), kind: wrap(serial * 3 + n * 5 + Math.floor(firstCheck * CHECKS), CHECKS), size: 0.05 * checks };
          };
          const matching = gownRoll < 0.65;
          const child = part === 'child';
          const cloth = clothOf(0);
          const shoes = shoeRoll > slippers ? 0 : shoeRoll < slippers * 0.55 ? 2 : 1;
          const sleeper = (w: Wear, c: Cloth, n: number): Sleeper => ({
            wear: { ...w, child: child && !n, old: hat > 0.84, hair: hat > 0.84 ? lerpColor(ink, pale, 0.8) : w.hair },
            cloth: c,
            second: matching ? c : clothOf(3),
            gown: gownRoll > 0.78 && part !== 'mayor',
            shoes,
            shoe: distinct(street, [distinct(cloth.one, [colors[wrap(serial + 2, colors.length)], ...colors], 60), ink, pale], 80),
            cap: hat < 0.42 ? distinct(w.hair, [c.one, ...colors, pale], 70) : null,
            curlers: hat > 0.42 && hat < 0.6 && w.style !== 6,
            line,
          });
          const bounce = (dy - 0.5) * 0.05;
          pen.at(x, ground + bounce, child ? 0.66 : 0.9, (p) => {
            const me = sleeper(wear, cloth, 0);
            p.disc(withAlpha(ink, 0.2), 0, 0.015, part === 'bed' ? 0.8 : 0.22, 0.035);
            const down_: readonly [Dot, Dot] = [[-0.17, -0.5], [0.18, -0.48]];
            if (part === 'mayor') drawSleeper(p, { ...me, cap: null }, stride, [[-0.16, -0.48], [0.29, -0.86]], 'smile', {
              chest: (q) => {
                q.arc(brass, 0.03, 0.01, -0.02, 0.13, 0.35, Math.PI - 0.35);
                q.ball(brass, 0.01, 0.14, 0.045);
              },
              head: (h) => drawHat(h, 'top', line, false),
              held: [null, (q) => {
                // The paper with the speech is a pillow case
                q.box(pale, -0.05, -0.16, 0.15, 0.19, 0.02);
                for (const y of [-0.11, -0.06]) q.line(line, 0.012, [-0.02, y], [0.07, y]);
              }],
            });
            else if (part === 'horn') drawSleeper(p, me, stride, [[0.2, -0.82], [0.25, -0.86]], 'puff', { held: [null, (q) => {
              q.line(line, 0.05, [-0.1, 0], [0.24, -0.06]);
              q.line(brass, 0.032, [-0.1, 0], [0.24, -0.06]);
              q.arc(brass, 0.026, 0.06, 0.02, 0.05, 0, TAU);
              q.poly(brass, [[0.2, -0.08], [0.37, -0.18], [0.4, 0.04], [0.21, -0.02]]);
            }] }, 1, -0.08);
            else if (part === 'drum') drawSleeper(p, me, stride, [[0.06, -0.62], [0.24, -0.66]], 'laugh', { chest: (q) => {
              q.ball(me.cloth.one, 0.18, 0.3, 0.19);
              q.ball(pale, 0.2, 0.3, 0.155, 0.17);
              q.arc(brass, 0.03, 0.18, 0.3, 0.185, 0, TAU);
            }, held: [null, (q) => {
              q.line(line, 0.024, [0, 0], [0.12, 0.12]);
              q.ball(brass, 0.13, 0.13, 0.034);
            }] });
            else if (part === 'tuba') drawSleeper(p, me, stride, [[0.14, -0.6], [0.2, -0.5]], 'puff', { back: (q) => {
              q.limb(brass, [[0.16, 0.1], [0.02, 0.36], [-0.24, 0.24], [-0.24, -0.1], [-0.16, -0.36]], [0.035, 0.055, 0.075, 0.08, 0.1]);
              q.poly(brass, [[-0.27, -0.3], [-0.38, -0.54], [0.12, -0.6], [-0.04, -0.32]]);
              q.ball(deep(look, brass, 0.55), -0.13, -0.57, 0.24, 0.055, -0.12);
            } });
            else if (part === 'pillow') drawSleeper(p, me, stride, [[-0.17, -1.07], [0.17, -1.07]], stride < 0.5 ? 'shut' : 'smile', { held: [null, (o) => o.at(-0.03, 0, 1, (q) => {
              const [w, c] = [0.24, clothOf(1)];
              const shape = (g: Ctx) => {
                g.moveTo(-0.14 - w, -0.2);
                g.quadraticCurveTo(-0.14, -0.26, -0.14 + w, -0.2);
                g.quadraticCurveTo(-0.17 + w, -0.1, -0.14 + w, 0);
                g.quadraticCurveTo(-0.14, 0.05, -0.14 - w, 0);
                g.quadraticCurveTo(-0.11 - w, -0.1, -0.14 - w, -0.2);
              };
              q.form(c.base, shape, 0.026, line);
              q.clip(shape, () => drawChecks(q, c, [-0.4, -0.27, 0.12, 0.06]));
            })] }, 0);
            else if (part === 'guard') drawSleeper(p, { ...me, cap: null }, stride, [[-0.06, -0.52], [0.24, -0.94]], 'puff', {
              head: (h) => drawHat(h, 'cap', distinct(wear.hair, [colors[wrap(serial, colors.length)], line], 70), false),
              chest: (q) => q.at(-0.02, 0.2, 0.9, (t) => drawTeddy(t, near(look, 30, 0.5), line, pale), 0.12),
              held: [null, (q) => q.ball(pale, 0.01, -0.03, 0.03)],
            });
            else if (part === 'candle') drawSleeper(p, me, stride, [[0.1, -0.56], [0.28, -0.68]], 'open', { held: [null, (q) => {
              q.disc(withAlpha(brass, 0.35), 0.02, -0.2, 0.15);
              q.ball(brass, 0.02, 0.01, 0.075, 0.022);
              q.box(pale, -0.008, -0.13, 0.056, 0.14, 0.01);
              q.form(near(look, 36, 0.72), (c) => {
                c.moveTo(0.02, -0.27);
                c.quadraticCurveTo(0.07, -0.16, 0.02, -0.14);
                c.quadraticCurveTo(-0.03, -0.16, 0.02, -0.27);
              });
            }] });
            else if (part === 'yawn') drawSleeper(p, { ...me, cap: null }, stride, [[-0.24, -0.98], [0.13, -0.9]], 'open', {
              head: (h) => drawHat(h, 'baker', pale, false),
              held: [null, (q) => {
                // The yawn is a loaf
                for (const [dx, dy, r] of [[0.1, -0.02, 0.05], [0.2, -0.05, 0.064], [0.33, -0.1, 0.08]]) {
                  q.ball(near(look, 32, 0.6), dx, dy, r * 1.3, r * 0.8, -0.3);
                  q.line(pale, 0.012, [dx - r * 0.3, dy + r * 0.3], [dx, dy - r * 0.4]);
                }
              }],
            });
            else if (part === 'suit') {
              // The only one who has dressed
              const suit = distinct(tone, [lerpColor(ink, pale, 0.12), pale], 90);
              drawPerson(p, { ...wear, top: suit, low: suit, cloth: 0, legs: 'trousers', sleeve: 0.95, shoe: line, style: 0 }, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.42], [0.17, -0.44]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'puff' }, {
                chest: (q) => {
                  q.facet(pale, [-0.045, 0], [0.045, 0], [0, 0.2]);
                  q.facet(near(look, 4, 0.46), [-0.018, 0.02], [0.018, 0.02], [0.02, 0.15], [0, 0.19], [-0.02, 0.15]);
                },
                held: [null, (q) => q.box(near(look, 26, 0.4), -0.05, 0.02, 0.22, 0.16, 0.02)],
              });
              for (const [a, b] of [[-0.24, -1.02], [0.26, -1.04], [0, -1.16]]) p.line(line, 0.02, [a, b], [a * 1.3, b - 0.06]);
            } else if (part === 'cup') drawSleeper(p, me, stride, [[-0.14, -0.46], [0.24, -0.72]], 'shut', { held: [null, (q) => {
              q.arc(cloth.one, 0.022, 0.09, -0.04, 0.034, -1.5, 1.5);
              q.box(cloth.one, -0.04, -0.1, 0.12, 0.12, [0, 0, 0.03, 0.03]);
              q.curve(line, 0.016, [[0.0, -0.13], [0.03, -0.18], [0, -0.23], [0.03, -0.28]]);
            }] });
            else if (part === 'child') drawSleeper(p, me, stride, [[-0.26, -0.44], [0.2, -0.98]], 'laugh', { held: [(q) => q.at(-0.02, 0.12, 0.8, (t) => drawTeddy(t, distinct(cloth.one, [near(look, 30, 0.6), pale], 70), line, pale), 0.3), null] });
            else if (part === 'wave') drawSleeper(p, me, stride, [[-0.23, -1.0], [0.23, -1.02]], face < 0.5 ? 'laugh' : 'smile', {}, 0);
            else {
              // A bed on wheels carries the ones who would not get up
              const [quilt, head] = [clothOf(0), near(look, 26, 0.42)];
              for (const wx of [-0.55, 0.5]) {
                p.ball(brass, wx, -0.1, 0.11);
                p.disc(head, wx, -0.1, 0.045);
                for (let i = 0; i < 6; i++) p.line(line, 0.016, polar(0.03, i * 1.047, wx, -0.1), polar(0.1, i * 1.047, wx, -0.1));
              }
              p.box(head, -0.78, -0.86, 0.09, 0.72, 0.03);
              p.ball(brass, -0.735, -0.89, 0.05);
              p.box(head, 0.68, -0.58, 0.08, 0.44, 0.03);
              p.ball(brass, 0.72, -0.61, 0.045);
              p.box(pale, -0.7, -0.62, 0.34, 0.24, 0.08);
              for (const [n, w, bx] of [[1, wear, -0.46], [2, other, -0.12]] as const) {
                const c = clothOf(n);
                p.at(bx, 0.02, 0.84, (q) => drawSleeper(q, { ...sleeper(w, c, n), gown: true, shoes: 0, cap: n === 1 ? distinct(w.hair, [c.one, pale], 70) : null, curlers: n === 2 && w.style !== 6 }, stride, n === 1 ? [[-0.12, -0.6], [0.12, -0.6]] : [[-0.2, -1.04], [0.26, -0.98]], n === 1 ? 'sleep' : 'laugh', {}, 0, n === 1 ? -0.2 : 0));
              }
              const cover = (c: Ctx) => {
                c.moveTo(-0.7, -0.4);
                c.quadraticCurveTo(-0.3, -0.52, 0, -0.42);
                c.quadraticCurveTo(0.4, -0.5, 0.68, -0.42);
                c.lineTo(0.68, -0.18);
                for (let i = 0; i < 7; i++) c.quadraticCurveTo(0.58 - i * 0.197, -0.1, 0.483 - i * 0.197, -0.18);
                c.closePath();
              };
              p.form(quilt.base, cover, 0.028, line);
              p.clip(cover, () => drawChecks(p, { ...quilt, size: quilt.size * 1.7 }, [-0.72, -0.54, 0.72, -0.06]));
            }
          }, 0, flip, 0.024);
        }
      }
    }
    ctx.restore();
  },
};
