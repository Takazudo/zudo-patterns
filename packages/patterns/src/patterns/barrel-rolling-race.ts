import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'barrelSize', label: 'Barrel Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rolling', label: 'Rolling', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'teams', label: 'Teams', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Barrels. The end has a radius of one and faces us. ─────────

interface Paint {
  one: string;
  two: string;
  three: string;
  wood: string;
  hoop: string;
  dark: string;
}

const ENDS: readonly ((pen: Pen, paint: Paint) => void)[] = [
  (pen, { one, two, three }) => { // Rings
    pen.disc(one, 0, 0, 0.8);
    pen.disc(two, 0, 0, 0.6);
    pen.disc(one, 0, 0, 0.4);
    pen.disc(three, 0, 0, 0.2);
  },
  (pen, { one, two, three }) => { // A star
    pen.disc(two, 0, 0, 0.8);
    pen.disc(one, 0, 0, 0.66);
    pen.form(two, (c) => {
      for (let i = 0; i < 10; i++) c.lineTo(...polar(i % 2 ? 0.27 : 0.6, i * 0.6283));
      c.closePath();
    }, 0);
    pen.disc(three, 0, 0, 0.13);
  },
  (pen, { one, two }) => { // A spiral
    pen.disc(one, 0, 0, 0.8);
    pen.stroke(two, 0.15, (c) => {
      for (let i = 0; i <= 44; i++) c.lineTo(...polar(0.03 + i * 0.0158, i * 0.36));
    });
  },
  (pen, { one, two, three }) => { // A pie in eight parts
    pen.disc(one, 0, 0, 0.8);
    pen.form(two, (c) => {
      for (let i = 0; i < 4; i++) {
        c.moveTo(0, 0);
        c.arc(0, 0, 0.8, i * 1.5708, i * 1.5708 + 0.7854);
      }
    }, 0);
    pen.disc(three, 0, 0, 0.36);
    pen.disc(one, 0, 0, 0.18);
  },
  (pen, { one, two, three }) => { // A flower
    pen.disc(one, 0, 0, 0.8);
    for (let i = 0; i < 6; i++) pen.disc(two, ...polar(0.42, i * 1.0472), 0.25);
    pen.disc(three, 0, 0, 0.24);
  },
  (pen, { one, two, three }) => { // Checks all round
    pen.disc(one, 0, 0, 0.8);
    pen.form(two, (c) => {
      for (let i = 0; i < 16; i++) for (const k of [0, 1]) if ((i + k) % 2) {
        const [r, a] = [0.8 - k * 0.2, i * 0.3927];
        c.moveTo(...polar(r, a));
        c.arc(0, 0, r, a, a + 0.3927);
        c.arc(0, 0, r - 0.2, a + 0.3927, a, true);
        c.closePath();
      }
    }, 0);
    pen.disc(three, 0, 0, 0.3);
  },
  (pen, { one, two, three }) => { // Dots between two rings
    pen.disc(two, 0, 0, 0.8);
    pen.disc(one, 0, 0, 0.7);
    for (let i = 0; i < 9; i++) pen.disc(three, ...polar(0.52, i * 0.698), 0.1);
    pen.disc(two, 0, 0, 0.33);
    pen.disc(one, 0, 0, 0.2);
  },
  (pen, { one, two, three }) => { // A smile
    pen.disc(two, 0, 0, 0.8);
    for (const s of [-1, 1]) pen.disc(three, s * 0.27, -0.16, 0.11, 0.15);
    pen.arc(three, 0.12, 0, 0.06, 0.4, 0.35, Math.PI - 0.35);
    pen.arc(one, 0.12, 0, 0, 0.73, 0, TAU);
  },
];

/** From the end, with the painted side behind it */
function drawBarrel(pen: Pen, paint: Paint, end: number, turn: number, open?: (pen: Pen) => void) {
  const { one, two, wood, hoop, dark } = paint;
  const [ax, ay] = [0.42, -0.62];
  const round = (t: number) => 1 + 0.13 * Math.sin(Math.PI * t) - t * 0.03;
  const steps = 16;
  const rim = Math.max(0.045, 1.2 / pen.pixel);
  pen.form(dark, (c) => {
    for (let i = 0; i <= steps; i += 2) {
      const t = i / steps;
      c.moveTo(ax * t + round(t) + rim, ay * t);
      c.arc(ax * t, ay * t, round(t) + rim, 0, TAU);
    }
  }, 0);
  const band = [hoop, wood, wood, hoop, wood, one, one, two, two, two, one, one, wood, hoop, wood, wood, hoop];
  for (let i = steps; i >= 0; i--) pen.disc(band[i], ax * (i / steps), ay * (i / steps), round(i / steps));
  // Joints of the staves
  pen.stroke(withAlpha(dark, 0.55), 0.03, (c) => {
    for (let i = 0; i < 9; i++) {
      const a = -2.35 + i * 0.36;
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const [x, y] = polar(round(t), a, ax * t, ay * t);
        t ? c.lineTo(x, y) : c.moveTo(x, y);
      }
    }
  });
  pen.arc(dark, 0.035, 0, 0, 1, 0, TAU);
  pen.disc(wood, 0, 0, 0.9);
  pen.arc(dark, 0.03, 0, 0, 0.9, 0, TAU);
  pen.at(0, 0, 1, (p) => {
    if (open) {
      p.disc(dark, 0, 0, 0.78);
      open(p);
    } else {
      ENDS[end](p, paint);
      p.arc(withAlpha(dark, 0.7), 0.03, 0, 0, 0.8, 0, TAU);
    }
  }, turn);
}

/** From the side, one unit high and standing on y = 0 */
function drawStanding(pen: Pen, { one, two, wood, hoop, dark }: Paint) {
  const shape = (c: Ctx) => {
    c.moveTo(-0.32, 0);
    c.quadraticCurveTo(-0.5, -0.5, -0.32, -1);
    c.lineTo(0.32, -1);
    c.quadraticCurveTo(0.5, -0.5, 0.32, 0);
    c.closePath();
  };
  pen.form(wood, shape, 0.05, dark);
  pen.clip(shape, () => {
    pen.flat(one, -0.5, -0.68, 1, 0.36);
    pen.form(two, (c) => {
      for (let i = 0; i < 5; i++) {
        c.moveTo(-0.44 + i * 0.22, -0.64);
        c.lineTo(-0.34 + i * 0.22, -0.5);
        c.lineTo(-0.44 + i * 0.22, -0.36);
        c.lineTo(-0.54 + i * 0.22, -0.5);
        c.closePath();
      }
    }, 0);
    for (const x of [-0.24, -0.08, 0.08, 0.24]) pen.curve(withAlpha(dark, 0.5), 0.02, [[x, 0], [x * 1.4, -0.5], [x, -1]]);
    for (const y of [-0.98, -0.78, -0.3, -0.1]) pen.flat(hoop, -0.5, y, 1, 0.08);
  });
}

function drawCheese(pen: Pen, look: Look, line: string, turn: number) {
  const rind = near(look, 40, 0.62);
  const cream = lerpColor(near(look, 48, 0.84), look.pale, 0.25);
  const [ax, ay] = [0.26, -0.38];
  pen.form(line, (c) => {
    for (let i = 0; i < 5; i++) {
      c.moveTo(ax * (i / 4) + 1.05, ay * (i / 4));
      c.arc(ax * (i / 4), ay * (i / 4), 1.05, 0, TAU);
    }
  }, 0);
  for (let i = 8; i >= 0; i--) pen.disc(rind, ax * (i / 8), ay * (i / 8), 1);
  pen.at(0, 0, 1, (p) => {
    p.disc(cream, 0, 0, 0.93);
    for (const [x, y, r] of [[-0.45, -0.3, 0.17], [0.1, -0.58, 0.12], [0.5, -0.1, 0.2], [-0.12, 0.06, 0.13], [-0.52, 0.32, 0.1], [0.16, 0.52, 0.2], [0.62, 0.38, 0.09], [-0.22, 0.66, 0.1]] as const) {
      p.disc(rind, x, y, r);
      p.arc(deep(look, rind, 0.4), 0.035, x, y, r, Math.PI, TAU);
    }
  }, turn);
}

function drawRunner(pen: Pen, color: string, dark: string, stride: number) {
  // A cat that keeps up with the barrel
  const s = stride < 0.5 ? 1 : -1;
  pen.limb(color, [[-0.26, -0.24], [-0.42, -0.34], [-0.4, -0.56]], [0.035, 0.032, 0.026]);
  for (const [x, d] of [[-0.18, -0.14], [-0.14, 0.1], [0.14, -0.1], [0.18, 0.13]]) pen.limb(color, [[x, -0.18], [x + d * s * 0.6, -0.09], [x + d * s, 0]], [0.045, 0.034, 0.03]);
  pen.ball(color, 0, -0.24, 0.27, 0.13);
  for (const x of [-0.14, -0.04, 0.06]) pen.line(dark, 0.03, [x, -0.36], [x - 0.02, -0.26]);
  for (const k of [-1, 1]) pen.poly(color, [[0.27 + k * 0.13, -0.42], [0.27 + k * 0.12, -0.62], [0.27 + k * 0.01, -0.5]]);
  pen.ball(color, 0.27, -0.38, 0.155, 0.135);
  for (const k of [-1, 1]) pen.disc(dark, 0.29 + k * 0.06, -0.4, 0.024, 0.032);
  pen.arc(dark, 0.016, 0.3, -0.35, 0.03, 0.2, Math.PI - 0.2);
}

type Job = 'push' | 'chase' | 'uphill' | 'passenger' | 'dress' | 'cheese' | 'cat' | 'empty' | 'children' | 'old';
const JOBS: readonly Job[] = ['push', 'passenger', 'old', 'uphill', 'chase', 'dress', 'children', 'cat', 'push', 'cheese', 'empty'];

// scheme-mode: semantic — bg for the lanes, foregrounds for grass, barrels, teams and flags
export const barrelRollingRace: PatternGenerator = {
  name: 'barrel-rolling-race',
  displayName: 'Barrel Rolling Race',
  description:
    'Teams roll painted barrels down crossing lanes past straw and flags. One team goes uphill, one barrel has a passenger, one lost its bottom and is worn as a dress, a cheese joins by mistake, and at the finish everything is empty.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const barrelSize = getParam(options, paramDefs, 'barrelSize');
    const rolling = getParam(options, paramDefs, 'rolling');
    const teams = getParam(options, paramDefs, 'teams');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstJob, step, firstHue] = rolls(forkRand(rand), 5);
    const teamAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.235, 48);

    const colors = look.single ? [look.brights[0], toned(look, look.brights[0], 0.75)] : look.brights.map((color) => toned(look, color, night ? 0.56 : 0.5));
    const line = lerpColor(ink, colors[0], 0.06);
    const grass = look.single ? toned(look, colors[0], night ? 0.3 : 0.55) : toned(look, near(look, 130, 0.5), night ? 0.26 : 0.6);
    const lane = night ? toned(look, bg, 0.12) : lerpColor(bg, near(look, 34, 0.7), look.single ? 0.05 : 0.2);
    const stone = lerpColor(lane, night ? pale : ink, 0.16);
    const straw = lerpColor(near(look, 46, 0.78), pale, 0.12);
    const wood = lerpColor(near(look, 28, 0.5), pale, look.single ? 0.2 : 0.12);
    const hoop = lerpColor(ink, pale, 0.24);

    const [across, down, half] = [2.5, 1.06, 0.33];
    const slope = down / across;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const [fromRow, toRow] = [Math.floor((-halfY - offY) / down) - 2, Math.ceil((halfY - offY) / down) + 1];
    const [fromCol, toCol] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across)];
    const stride = pick([2, 3, 4, 5], step);

    // Grass, then two sets of lanes that cross
    pen.flat(grass, -halfX, -halfY, halfX * 2, halfY * 2);
    const each = (draw: (x: number, y: number, s: number, row: number, col: number) => void) => {
      for (let row = fromRow; row <= toRow; row++) for (let col = fromCol; col <= toCol; col++) draw(offX + (col + 0.5) * across, offY + (row + 0.5) * down, wrap(row + col, 2) ? -1 : 1, row, col);
    };
    const strip = (more: number) => (c: Ctx) => each((x, y, s) => {
      const [w, h] = [across / 2 + 0.02, half + more];
      c.moveTo(x - w, y - s * slope * w - h);
      c.lineTo(x + w, y + s * slope * w - h);
      c.lineTo(x + w, y + s * slope * w + h);
      c.lineTo(x - w, y - s * slope * w + h);
      c.closePath();
    });
    ctx.save();
    pen.form(lerpColor(grass, ink, 0.45), strip(0.075), 0);
    pen.form(lerpColor(lane, night ? pale : ink, 0.3), strip(0.05), 0);
    pen.form(lane, strip(0), 0);
    ctx.restore();
    pen.stroke(stone, 0.017, (c) => each((x, y, s) => {
      for (let j = 0; j < 4; j++) for (let i = 0; i < 9; i++) {
        const dx = ((i + (j % 2) * 0.5) / 9 - 0.5) * across;
        const [px, py] = [x + dx, y + s * slope * dx - half + (j + 0.62) * (half / 2)];
        c.moveTo(px - 0.09, py + 0.02 - s * slope * 0.09);
        c.quadraticCurveTo(px, py - 0.1, px + 0.09, py + 0.02 + s * slope * 0.09);
      }
    }));

    const cheer = (row: number, col: number) => {
      const [x, y] = [offX + col * across, offY + row * down + 0.2];
      if (Math.abs(x) > halfX + 1 || y < -halfY - 0.4 || y > halfY + 1.2) return;
      const own = crowdAt(row, col);
      const [hue, wave, what] = rolls(own, 3);
      const flag = colors[wrap(col + row * 2 + Math.floor(hue * 2), colors.length)];
      const mark = distinct(flag, [pale, ink], 80);
      // Pole with a long flag
      pen.line(line, 0.05, [x - 0.62, y + 0.06], [x - 0.62, y - 0.92]);
      pen.line(lerpColor(wood, pale, 0.2), 0.026, [x - 0.62, y + 0.06], [x - 0.62, y - 0.92]);
      const cloth = (c: Ctx) => {
        c.moveTo(x - 0.62, y - 0.9);
        c.bezierCurveTo(x - 0.4, y - 1 + wave * 0.1, x - 0.24, y - 0.78, x - 0.04, y - 0.9);
        c.lineTo(x - 0.14, y - 0.76);
        c.lineTo(x - 0.04, y - 0.62);
        c.bezierCurveTo(x - 0.24, y - 0.5, x - 0.4, y - 0.72, x - 0.62, y - 0.6);
        c.closePath();
      };
      pen.form(flag, cloth);
      pen.arc(mark, 0.04, x - 0.4, y - 0.76, 0.075, 0, TAU);
      for (let i = 0; i < 3; i++) {
        const wear = wearOf(look, own, grass, colors);
        const up = (i + Math.floor(what * 3)) % 3;
        const hands: readonly [Dot, Dot] = up === 0 ? [[-0.2, -1.02], [0.2, -1.04]] : up === 1 ? [[-0.12, -0.5], [0.22, -1]] : [[-0.05, -0.62], [0.05, -0.62]];
        pen.at(x + (i - 1) * 0.36 + 0.06, y - 0.02 + (i % 2) * 0.05, i === 1 ? 0.5 : 0.62, (p) => drawPerson(p, { ...wear, child: i === 1, hat: pick(['straw', 'none', 'cap', 'scarf', 'none'] as const, (wave * 7 + i * 0.37) % 1) }, { hip: [0, -0.46], neck: [0, -0.78], hands, feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: up === 0 ? 'laugh' : up === 1 ? 'open' : 'smile' }), 0, false, 0.02);
      }
      // Straw keeps them safe
      for (const s of [-1, 0, 1]) {
        const [bx, by] = [x + s * 0.4 + 0.02, y + 0.2 - Math.abs(s) * 0.07];
        pen.box(straw, bx - 0.19, by - 0.2, 0.38, 0.22, 0.04, 0.02);
        for (const k of [-0.09, 0.09]) pen.line(deep(look, straw, 0.5), 0.018, [bx + k, by - 0.2], [bx + k, by + 0.02]);
        pen.stroke(deep(look, straw, 0.25), 0.01, (c) => {
          for (let i = 0; i < 5; i++) {
            c.moveTo(bx - 0.16 + i * 0.07, by - 0.15 + (i % 3) * 0.05);
            c.lineTo(bx - 0.11 + i * 0.07, by - 0.13 + (i % 3) * 0.05);
          }
        });
      }
    };

    const team = (row: number, col: number) => {
      const [x, y] = [offX + (col + 0.5) * across, offY + (row + 0.5) * down + 0.12];
      if (Math.abs(x) > halfX + 1.3 || y < -halfY - 0.7 || y > halfY + 1.3) return;
      const own = teamAt(row, col);
      const [there, hue, turn, end, bounce, fur, dx] = rolls(own, 7);
      const serial = col + row * 3;
      if (there > teams) return;
      const job = JOBS[wrap(serial * stride + Math.floor(firstJob * JOBS.length), JOBS.length)];
      const s = wrap(row + col, 2) ? -1 : 1;
      const uphill = job === 'uphill';
      const g = uphill ? -slope : slope;
      const one = distinct(lane, [colors[wrap(serial + Math.floor(firstHue * 7 + hue * 2), colors.length)], ...colors], 70);
      const two = distinct(one, [pale, colors[wrap(serial + 2, colors.length)], ink], 100);
      const three = distinct(two, [colors[wrap(serial + 3, colors.length)], ink, pale], 100);
      const paint: Paint = { one, two, three, wood, hoop, dark: line };
      const shirt = distinct(one, [colors[wrap(serial + 1 + Math.floor(hue * 2), colors.length)], ...colors, pale], 60);
      const crew = Array.from({ length: 3 }, (_, i): Wear => {
        const wear = wearOf(look, own, lane, colors);
        const old = job === 'old';
        return { ...wear, top: shirt, trim: distinct(shirt, [pale, ink], 80), cloth: 1 + (serial & 3), child: job === 'children', old, hair: old ? lerpColor(ink, pale, 0.8) : wear.hair, style: old ? 2 : wear.style, hat: old ? 'none' : pick(['band', 'cap', 'none', 'band', 'scarf', 'helmet'] as const, (hue * 5 + i * 0.41) % 1), hatColor: one };
      });
      const kids = job === 'children' ? 0.78 : 1;
      const R = 0.31 * barrelSize * (job === 'children' ? 0.92 : 1);
      const lift = uphill ? 0 : bounce * 0.13 * rolling;
      const bx = 0.42;

      // Lane runs along y = g * x, and they always go to the right here
      pen.at(x + (dx - 0.5) * 0.16, y, 1, (p) => {
        const ground = (at: number) => g * at;
        const by = ground(bx) - R * 1.05 - lift;
        const person = (at: number, wear: Wear, pose: Pose, size: number, extra?: Extras) => p.at(at, ground(at), size * kids, (q) => {
          const low = (dot: Dot): Dot => [dot[0], dot[1] + g * dot[0]];
          drawPerson(q, wear, { ...pose, feet: [low(pose.feet[0]), low(pose.feet[1])] }, extra);
        }, 0, false, 0.02);
        const shade = (at: number, w: number) => p.disc(withAlpha(ink, 0.22), at, ground(at) + 0.02, w, w * 0.2, Math.atan(g));
        const size = 0.74;
        /** Hands on the barrel, body leaning into it */
        const push = (at: number, wear: Wear, deepness: number, mood: Mood, far: number) => {
          const reach = (v: number): Dot => {
            const [tx, ty] = [bx - R * Math.cos(v), by - R * Math.sin(v)];
            return [(tx - at) / size / kids, (ty - ground(at)) / size / kids];
          };
          const near_ = (dot: Dot, neck: Dot): Dot => {
            const d = Math.hypot(dot[0] - neck[0], dot[1] - neck[1]);
            return d < 0.31 ? dot : between(neck, dot, 0.31 / d);
          };
          const neck: Dot = [mix(0.1, 0.24, deepness), mix(-0.74, -0.62, deepness)];
          person(at, wear, { hip: [mix(-0.04, -0.06, deepness), -0.44], neck, hands: [near_(reach(0.75 + far), neck), near_(reach(0.3 + far), neck)], feet: [[-0.34, -0.03], [0.14, -0.02]], mood, nod: uphill ? 0.12 : -0.1 }, size);
        };

        if (job === 'dress') {
          // The bottom fell out, and the rest is worn
          shade(0, 0.3);
          shade(0.62, 0.2);
          person(0.6, crew[1], { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[-0.2, -0.88], [0.24, -0.98]], feet: [[-0.2, -0.03], [0.17, -0.05]], mood: 'laugh' }, size);
          person(-0.62, crew[2], { hip: [0, -0.46], neck: [0.05, -0.77], hands: [[0.3, -0.68], [0.12, -0.52]], feet: [[-0.22, -0.03], [0.16, -0.03]], mood: 'laugh' }, size * 0.94);
          person(0, { ...crew[0], legs: 'trousers', sleeve: 0, top: crew[0].skin, cloth: 0 }, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.27, -0.56], [0.27, -0.6]], feet: [[-0.16, -0.05], [0.16, -0.02]], face: 0, mood: 'puff' }, size * 1.08, {
            chest: (q) => {
              for (const k of [-1, 1]) q.limb(one, [[k * 0.05, 0], [k * 0.13, 0.12]], [0.02, 0.02]);
              q.at(0, 0.5, 0.44 * barrelSize ** 0.5, (b) => drawStanding(b, paint), 0, false, 0.04);
            },
          });
          return;
        }
        if (job === 'empty') {
          // At the finish they look for what was inside
          shade(0.2, 0.42);
          person(-0.42, crew[0], { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.58], [0.18, -0.96]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'open' }, size);
          p.at(0.02, ground(0.02) + 0.04, 0.66 * barrelSize, (b) => drawStanding(b, paint), 0.04, false, 0.04);
          // One looks inside, head first
          p.at(0.56, ground(0.56) - 0.46 * barrelSize, R * 1.02, (b) => drawBarrel(b, paint, end, 0, (o) => o.disc(lerpColor(line, wood, 0.25), 0.1, -0.12, 0.6)), 0, false, 0.05);
          p.limb(crew[1].low, [[0.56, ground(0.56) - 0.38], [0.5, ground(0.5) - 0.16], [0.52, ground(0.52)]], [0.045, 0.036, 0.028]);
          p.limb(crew[1].low, [[0.62, ground(0.62) - 0.38], [0.7, ground(0.7) - 0.16], [0.68, ground(0.68)]], [0.045, 0.036, 0.028]);
          p.ball(crew[1].top, 0.59, ground(0.59) - 0.42 * barrelSize, 0.095, 0.085);
          for (const k of [0.54, 0.7]) p.ball(crew[1].shoe, k, ground(k), 0.055, 0.03);
          // The very last drop
          p.form(near(look, 350, 0.42), (c) => {
            c.moveTo(0.98, ground(0.98) - 0.24);
            c.quadraticCurveTo(1.05, ground(1) - 0.11, 0.98, ground(1) - 0.1);
            c.quadraticCurveTo(0.91, ground(1) - 0.11, 0.98, ground(0.98) - 0.24);
          });
          return;
        }

        shade(bx, R * 1.1);
        shade(-0.24, 0.3);
        // Dust and speed
        if (!uphill) for (let i = 0; i < 3; i++) {
          const at = -0.72 - i * 0.13;
          p.disc(withAlpha(pale, 0.75 * rolling), at, ground(at) - 0.05 - (i % 2) * 0.05, 0.09 - i * 0.018, 0.07 - i * 0.014);
        }
        const kind = Math.floor(end * ENDS.length);
        const spin = (turn - 0.5) * TAU * rolling;
        const draw = () => {
          if (job === 'cheese') p.at(bx, by, R, (b) => drawCheese(b, look, line, spin), 0, false, 0.05);
          else p.at(bx, by, R, (b) => drawBarrel(b, paint, kind, spin, job !== 'passenger' ? undefined : (o) => {
            for (const k of [-1, 1]) o.limb(crew[2].skin, [[k * 0.3, 0.6], [k * 0.72, 0.42], [k * 0.86, -0.1]], [0.12, 0.11, 0.1], 0.05);
            o.ball(crew[2].top, 0, 0.7, 0.4, 0.26, 0, 0.05);
            o.at(0, 0.02, 0.5, (h) => drawHead(h, { ...crew[2], hat: 'none', glasses: near(look, 46, 0.8) }, 0, 'open'), 0, false, 0.13);
          }), 0, false, 0.05);
        };
        if (rolling > 0.05 && !uphill) for (const [a, r] of [[2.5, 1.3], [2.62, 1.48]] as const) p.arc(withAlpha(line, 0.3 + rolling * 0.5), 0.022, bx + R * 0.3, by - R * 0.4, R * r, a + 0.95, a + 0.95 + 0.75 * rolling);
        const behind = bx - R;
        if (job === 'cheese') {
          draw();
          person(behind - 0.2, crew[0], { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[0.1, -0.66], [0.13, -0.6]], feet: [[-0.09, 0], [0.09, 0]], mood: 'open', nod: -0.1 }, size);
          person(behind - 0.68, crew[1], { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.28, -0.9], [0.14, -0.5]], feet: [[-0.24, -0.04], [0.17, -0.03]], mood: 'laugh' }, size);
        } else if (job === 'chase') {
          draw();
          person(behind - 0.3, crew[0], { hip: [0, -0.46], neck: [0.13, -0.76], hands: [[0.38, -0.96], [0.42, -0.74]], feet: [[-0.36, -0.12], [0.24, -0.06]], mood: 'open' }, size);
          person(behind - 0.8, crew[1], { hip: [0, -0.46], neck: [0.1, -0.77], hands: [[-0.2, -0.6], [0.3, -0.6]], feet: [[-0.36, -0.1], [0.24, -0.05]], mood: 'puff' }, size);
        } else {
          push(behind - (uphill ? 0.3 : 0.24), crew[0], uphill ? 1 : 0.35, uphill ? 'puff' : 'smile', 0.35);
          draw();
          push(behind - (uphill ? 0.62 : 0.6), crew[1], uphill ? 1 : 0.55, uphill ? 'shut' : 'laugh', 0);
          if (uphill) for (const [a, b] of [[-0.34, -0.86], [-0.24, -0.96], [-0.12, -0.92]]) p.ball(near(look, 205, 0.7), a, ground(a) + b, 0.02, 0.032, 0.5, 0.01);
        }
        if (job === 'cat') p.at(bx + R * 0.3, by - R * 1.58, 0.72, (c) => drawRunner(c, fur < 0.4 ? near(look, 32, 0.55) : fur < 0.7 ? lerpColor(ink, pale, 0.55) : pale, line, turn), 0, false, 0.024);
      }, 0, s < 0 !== uphill, 0.02);
    };

    for (let row = fromRow; row <= toRow; row++) {
      for (let col = fromCol; col <= toCol + 1; col++) if (wrap(row + col, 2)) cheer(row, col);
      for (let col = fromCol; col <= toCol; col++) team(row, col);
    }
    ctx.restore();
  },
};
