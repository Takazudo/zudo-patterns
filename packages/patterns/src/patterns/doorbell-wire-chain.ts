import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wireSize', label: 'Wire Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chain', label: 'Chain', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'houseLife', label: 'House Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Rooms are WIDE units wide and one unit high. The floor lies at y = 1. ─────────

const WIDE = 1.42;
/** Height at which the wire goes through the walls */
const PORT = 0.24;

interface Kit {
  look: Look;
  line: string;
  one: string;
  two: string;
  three: string;
  wood: string;
  brass: string;
  steel: string;
  glow: string;
  leaf: string;
  sky: string;
  /** Somebody is at home */
  home: boolean;
  who: Wear;
  other: Wear;
}
interface Room {
  /** Between the two ports */
  wire: readonly Dot[];
  draw: (pen: Pen, kit: Kit) => void;
  /** Over the wire */
  over?: (pen: Pen, kit: Kit) => void;
}

const SIZE = 0.66;
const guest = (pen: Pen, wear: Wear, x: number, pose: Pose, extra?: Extras, size = SIZE, mirror = false, y = 0.97) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.024);
const UP = { hip: [0, -0.46], neck: [0, -0.78], feet: [[-0.07, 0], [0.07, 0]] } as const;

function drawWheel(pen: Pen, kit: Kit, x: number, y: number, r: number) {
  pen.ball(kit.brass, x, y, r);
  pen.arc(kit.line, 0.014, x, y, r * 0.62, 0, TAU);
  for (let i = 0; i < 4; i++) pen.line(kit.line, 0.012, polar(r * 0.6, i * 1.571 + 0.4, x, y), [x, y]);
  pen.disc(kit.line, x, y, r * 0.2);
}
function drawBell(pen: Pen, kit: Kit, x: number, y: number, r: number, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.ball(kit.line, 0, 0.98, 0.2);
    p.form(kit.brass, (c) => {
      c.moveTo(-1, 0.84);
      c.quadraticCurveTo(-0.7, 0.5, -0.66, 0);
      c.bezierCurveTo(-0.6, -1, 0.6, -1, 0.66, 0);
      c.quadraticCurveTo(0.7, 0.5, 1, 0.84);
      c.closePath();
    });
    p.arc(kit.look.pale, 0.12, 0, 0.05, 0.4, 3.4, 4.4);
  }, turn, false, 0.12);
}
function drawPlant(pen: Pen, kit: Kit, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    for (const [a, l] of [[-2.5, 0.5], [-2.05, 0.7], [-1.57, 0.78], [-1.1, 0.7], [-0.64, 0.5]]) p.limb(kit.leaf, [[0, -0.3], polar(l * 0.6, a, 0, -0.3), polar(l, a + (a + 1.57) * 0.24, 0, -0.3)], [0.03, 0.1, 0.015]);
    p.poly(kit.one, [[-0.2, -0.36], [0.2, -0.36], [0.15, 0], [-0.15, 0]]);
    p.line(kit.two, 0.05, [-0.17, -0.25], [0.17, -0.25]);
  }, 0, false, 0.04);
}

const ROOMS: readonly Room[] = [
  { // Somebody presses the bell
    wire: [[0.2, 0.24], [0.34, 0.4], [0.5, 0.56], [0.5, 0.36], [0.72, 0.22]],
    draw: (pen, kit) => {
      pen.flat(kit.sky, 0.0, 0, WIDE, 1);
      for (const [x, y, r] of [[1.1, 0.34, 0.09], [1.2, 0.3, 0.12], [1.32, 0.35, 0.08]]) pen.disc(kit.look.pale, x, y, r);
      pen.box(lerpColor(kit.wood, kit.look.pale, 0.3), 0.02, 0.2, 0.42, 0.8, 0);
      pen.box(kit.one, 0.08, 0.28, 0.3, 0.72, [0.15, 0.15, 0, 0]);
      pen.box(kit.glow, 0.15, 0.38, 0.16, 0.16, [0.08, 0.08, 0.01, 0.01], 0.012);
      pen.ball(kit.brass, 0.33, 0.68, 0.022);
      pen.box(kit.look.pale, 0.46, 0.5, 0.09, 0.14, 0.02);
      pen.box(kit.two, 0.05, 0.955, 0.42, 0.05, 0.01);
      drawPlant(pen, kit, 1.26, 1, 0.44);
    },
    over: (pen, kit) => {
      pen.ball(kit.three, 0.505, 0.57, 0.03);
      guest(pen, kit.who, 0.82, { ...UP, neck: [0.02, -0.78], hands: [[-0.02, -0.4], [0.33, -0.63]], mood: 'smile' }, { held: [(p) => {
        // Flowers for whoever opens
        for (const [a, b] of [[-0.05, -0.12], [0.03, -0.15], [0.09, -0.09]]) {
          p.line(kit.leaf, 0.016, [0.01, 0.03], [a, b]);
          p.ball(kit.three, a, b, 0.036);
        }
        p.poly(kit.look.pale, [[-0.05, -0.05], [0.07, -0.05], [0.02, 0.1]]);
      }, null] }, SIZE, true);
      for (const a of [-0.6, 0, 0.6]) pen.line(kit.line, 0.014, polar(0.055, Math.PI + a + 1.57, 0.505, 0.5), polar(0.09, Math.PI + a + 1.57, 0.505, 0.5));
    },
  },
  { // The dog sleeps on, though the wire goes through it
    wire: [[0.16, 0.24], [0.3, 0.44], [0.34, 0.68], [0.52, 0.79], [0.74, 0.76], [0.96, 0.8], [1.16, 0.66], [1.2, 0.4]],
    draw: (pen, kit) => {
      pen.ball(kit.two, 0.72, 0.95, 0.56, 0.07);
      pen.stroke(kit.one, 0.024, (c) => c.ellipse(0.72, 0.95, 0.46, 0.045, 0, 0, TAU));
      pen.box(kit.wood, 0.62, 0.36, 0.34, 0.24, 0.01);
      pen.box(kit.look.pale, 0.655, 0.39, 0.27, 0.18, 0, 0.012);
      pen.poly(kit.leaf, [[0.66, 0.56], [0.74, 0.45], [0.8, 0.51], [0.86, 0.43], [0.92, 0.56]], 0);
      if (!kit.home) return;
      const coat = lerpColor(kit.wood, kit.look.pale, 0.35);
      pen.limb(coat, [[1.0, 0.86], [1.14, 0.88], [1.18, 0.76]], [0.045, 0.036, 0.022]);
      pen.blob(coat, [[0.4, 0.94], [0.42, 0.78], [0.62, 0.68], [0.88, 0.68], [1.05, 0.8], [1.06, 0.95], [0.7, 0.98]]);
      pen.disc(kit.wood, 0.86, 0.78, 0.1, 0.07);
      for (const x of [0.52, 0.94]) pen.limb(coat, [[x, 0.9], [x - 0.1, 0.96]], [0.05, 0.04]);
      pen.ball(coat, 0.36, 0.82, 0.13, 0.11);
      pen.ball(kit.look.pale, 0.27, 0.87, 0.08, 0.06);
      pen.disc(kit.line, 0.21, 0.85, 0.026, 0.021);
      pen.arc(kit.line, 0.014, 0.34, 0.8, 0.028, 0.2, 2.9);
      pen.blob(kit.wood, [[0.42, 0.72], [0.5, 0.76], [0.5, 0.92], [0.42, 0.9]]);
      for (const [x, y, s] of [[0.2, 0.62, 0.05], [0.11, 0.5, 0.07]]) pen.line(kit.line, 0.018, [x, y], [x + s, y], [x, y + s], [x + s, y + s]);
    },
  },
  { // The fan begins to turn
    wire: [[0.18, 0.24], [0.28, 0.46], [0.22, 0.74], [0.32, 0.66], [0.46, 0.3], [0.8, 0.2]],
    draw: (pen, kit) => {
      pen.box(kit.wood, 0.1, 0.72, 0.4, 0.05, 0.01);
      for (const x of [0.14, 0.46]) pen.line(kit.wood, 0.036, [x, 0.77], [x, 1]);
      for (const [x, y, t] of [[0.72, 0.36, 0.4], [0.94, 0.28, -0.3], [1.2, 0.4, 0.7], [1.3, 0.62, -0.2]]) pen.at(x, y, 1, (p) => p.box(kit.look.pale, -0.06, -0.04, 0.12, 0.08, 0, 0.01), t);
      if (kit.home) guest(pen, { ...kit.who, style: 1, hat: 'none' }, 1.0, { ...UP, hip: [-0.02, -0.45], neck: [-0.08, -0.76], hands: [[0.2, -0.72], [0.12, -0.96]], feet: [[-0.06, 0], [0.18, 0]], mood: 'open', nod: -0.12 }, { head: (h) => {
        for (const [y, l] of [[-0.8, 1.2], [-0.4, 1.5], [0.1, 1.2]]) h.limb(kit.who.hair, [[-0.5, y], [-1.1, y - 0.1], [-0.6 - l, y + 0.14]], [0.24, 0.2, 0.04]);
      } }, SIZE, true);
    },
    over: (pen, kit) => {
      pen.line(kit.steel, 0.036, [0.3, 0.72], [0.3, 0.6]);
      pen.ball(lerpColor(kit.sky, kit.look.pale, 0.5), 0.3, 0.5, 0.17);
      for (let i = 0; i < 4; i++) pen.at(0.3, 0.5, 1, (p) => p.ball(kit.one, 0.08, 0, 0.075, 0.042, 0.4, 0.01), i * 1.571 + 0.3);
      pen.ball(kit.brass, 0.3, 0.5, 0.03);
      pen.arc(kit.steel, 0.022, 0.3, 0.5, 0.17, 0, TAU);
      for (const [y, x] of [[0.42, 0.53], [0.52, 0.56], [0.62, 0.53]]) pen.curve(kit.look.pale, 0.022, [[x, y], [x + 0.07, y - 0.025], [x + 0.14, y], [x + 0.21, y - 0.02]]);
    },
  },
  { // The bath curtain goes up at the wrong time
    wire: [[0.24, 0.2], [0.52, 0.13], [0.86, 0.13], [1.14, 0.17], [1.22, 0.42], [1.27, 0.26]],
    draw: (pen, kit) => {
      if (kit.home) pen.clip((c) => c.rect(0, 0, WIDE, 0.75), () => guest(pen, { ...kit.who, top: kit.who.skin, cloth: 0, sleeve: 0, hat: 'swim', hatColor: kit.two }, 0.64, { ...UP, hands: [[-0.2, -1.0], [0.19, -0.99]], face: 0, mood: 'open' }, undefined, SIZE, false, 1.05));
      pen.form(kit.look.pale, (c) => {
        c.moveTo(0.18, 0.66);
        c.lineTo(1.12, 0.66);
        c.quadraticCurveTo(1.1, 0.95, 0.94, 0.95);
        c.lineTo(0.36, 0.95);
        c.quadraticCurveTo(0.2, 0.95, 0.18, 0.66);
      });
      for (const x of [0.36, 0.94]) pen.ball(kit.brass, x, 0.965, 0.045, 0.03);
      for (let i = 0; i < 8; i++) pen.ball(kit.look.pale, 0.27 + i * 0.105, 0.645 - (i % 3) * 0.022, 0.07, 0.06, 0, 0.012);
      pen.line(kit.steel, 0.024, [0.1, 0.12], [1.2, 0.12]);
      const cloth = (c: Ctx) => {
        c.moveTo(0.12, 0.1);
        c.lineTo(1.18, 0.1);
        c.lineTo(1.12, 0.22);
        for (let i = 0; i < 5; i++) c.quadraticCurveTo(1.02 - i * 0.19, 0.36, 0.93 - i * 0.19, 0.24);
        c.closePath();
      };
      pen.form(kit.one, cloth);
      pen.clip(cloth, () => {
        for (let i = 0; i < 12; i++) pen.flat(kit.two, 0.14 + i * 0.1, 0, 0.04, 0.4);
      });
    },
    over: (pen, kit) => drawWheel(pen, kit, 1.17, 0.15, 0.07),
  },
  { // The cuckoo is awake now
    wire: [[0.2, 0.26], [0.36, 0.2], [0.42, 0.34], [0.36, 0.62], [0.5, 0.72], [0.62, 0.5], [0.72, 0.26], [1.0, 0.18]],
    draw: (pen, kit) => {
      pen.poly(kit.wood, [[0.12, 0.34], [0.36, 0.12], [0.6, 0.34], [0.54, 0.34], [0.54, 0.62], [0.18, 0.62], [0.18, 0.34]]);
      pen.box(kit.line, 0.31, 0.24, 0.1, 0.12, [0.05, 0.05, 0, 0], 0.01);
      pen.ball(kit.look.pale, 0.36, 0.49, 0.1);
      pen.line(kit.line, 0.016, [0.36, 0.43], [0.36, 0.49], [0.41, 0.52]);
      for (const [x, y] of [[0.26, 0.8], [0.46, 0.74]]) {
        pen.line(kit.line, 0.01, [x, 0.62], [x, y]);
        pen.limb(kit.brass, [[x, y], [x, y + 0.08]], [0.024, 0.03]);
      }
      if (kit.home) guest(pen, kit.who, 1.06, { ...UP, hip: [0, -0.44], neck: [0.03, -0.75], hands: [[0.14, -0.9], [-0.08, -0.9]], mood: 'shut', nod: 0.1 }, undefined, SIZE, true);
      else drawPlant(pen, kit, 1.06, 1, 0.56);
    },
    over: (pen, kit) => {
      pen.limb(kit.steel, [[0.38, 0.32], [0.54, 0.27]], [0.012, 0.012]);
      pen.ball(kit.three, 0.6, 0.27, 0.075, 0.06);
      pen.poly(kit.brass, [[0.66, 0.23], [0.77, 0.21], [0.67, 0.27]], 0.01);
      pen.poly(kit.brass, [[0.66, 0.28], [0.75, 0.33], [0.64, 0.31]], 0.01);
      pen.disc(kit.line, 0.63, 0.25, 0.013);
      pen.poly(kit.three, [[0.55, 0.23], [0.56, 0.13], [0.61, 0.2]], 0.01);
      for (const [x, y] of [[0.82, 0.14], [0.88, 0.24], [0.84, 0.34]]) pen.line(kit.line, 0.018, [x, y], [x + 0.07, y + (y - 0.24) * 0.4]);
    },
  },
  { // It rings at the neighbour, who rings back
    wire: [[0.14, 0.22], [0.36, 0.13], [0.62, 0.16], [0.78, 0.3], [0.86, 0.58], [0.98, 0.5], [1.06, 0.26]],
    draw: (pen, kit) => {
      pen.box(kit.two, 0.72, 0.68, 0.36, 0.05, 0.01);
      pen.line(kit.wood, 0.04, [0.9, 0.73], [0.9, 1]);
      pen.line(kit.wood, 0.034, [0.78, 1], [1.02, 1]);
      pen.box(kit.look.pale, 0.78, 0.54, 0.16, 0.14, 0.02);
      if (kit.home) guest(pen, { ...kit.who, old: true, hair: lerpColor(kit.look.ink, kit.look.pale, 0.8), style: 2, hat: 'none', glasses: kit.brass, legs: 'skirt' }, 0.48, { ...UP, neck: [0.04, -0.77], hands: [[-0.12, -0.44], [0.32, -0.64]], mood: 'laugh' });
    },
    over: (pen, kit) => {
      drawBell(pen, kit, 0.36, 0.2, 0.1, 0.24);
      for (const s of [-1, 1]) pen.arc(kit.line, 0.016, 0.36, 0.24, 0.17, s < 0 ? 2.7 : -0.2, s < 0 ? 3.5 : 0.5);
      pen.ball(kit.three, 0.86, 0.55, 0.045, 0.032);
      drawBell(pen, kit, 1.22, 0.32, 0.075, -0.3);
    },
  },
  { // The postman stands before an open door
    wire: [[0.2, 0.18], [0.5, 0.14], [0.76, 0.18], [1.0, 0.24], [1.14, 0.18]],
    draw: (pen, kit) => {
      pen.flat(kit.sky, 0, 0, WIDE, 1);
      pen.box(kit.glow, 0.62, 0.24, 0.42, 0.76, 0);
      pen.box(kit.two, 0.68, 0.48, 0.12, 0.14, 0, 0.012);
      pen.poly(kit.one, [[1.04, 0.24], [1.32, 0.16], [1.32, 1.02], [1.04, 1]]);
      pen.poly(light(kit.look, kit.one, 0.3), [[1.09, 0.31], [1.27, 0.26], [1.27, 0.56], [1.09, 0.57]], 0.012);
      pen.ball(kit.brass, 1.27, 0.68, 0.022);
      pen.line(kit.wood, 0.05, [0.61, 1], [0.61, 0.24], [1.06, 0.24]);
      const suit = kit.look.single ? kit.two : near(kit.look, 215, 0.36);
      guest(pen, { ...kit.who, top: suit, low: suit, cloth: 0, legs: 'trousers', hat: 'cap', hatColor: suit }, 0.3, { ...UP, hands: [[0.18, -0.5], [0.22, -0.54]], mood: 'open' }, {
        chest: (p) => {
          p.line(kit.wood, 0.03, [-0.08, 0], [0.08, 0.28]);
          p.box(kit.wood, -0.2, 0.22, 0.2, 0.18, 0.02);
        },
        held: [null, (p) => {
          p.box(lerpColor(kit.wood, kit.look.pale, 0.45), -0.08, -0.12, 0.24, 0.18, 0.01);
          p.line(kit.three, 0.024, [0.04, -0.12], [0.04, 0.06]);
          p.line(kit.three, 0.024, [-0.08, -0.03], [0.16, -0.03]);
        }],
      });
      if (kit.home) guest(pen, { ...kit.other, child: true }, 0.86, { ...UP, hands: [[-0.2, -0.96], [0.12, -0.5]], face: 0, mood: 'laugh' }, undefined, 0.5);
    },
  },
  { // The lamp goes on over the one who reads
    wire: [[0.24, 0.16], [0.52, 0.18], [0.62, 0.34], [0.74, 0.18], [1.0, 0.14], [1.1, 0.4], [1.16, 0.6], [1.24, 0.4]],
    draw: (pen, kit) => {
      pen.facet(withAlpha(kit.glow, 0.55), [0.5, 0.42], [0.74, 0.42], [0.98, 1], [0.24, 1]);
      pen.box(kit.one, 0.18, 0.62, 0.2, 0.34, [0.08, 0.02, 0.02, 0.02]);
      pen.box(kit.one, 0.2, 0.78, 0.62, 0.18, 0.04);
      if (kit.home) {
        guest(pen, kit.who, 0.46, { hip: [0, -0.32], neck: [-0.04, -0.63], hands: [[0.2, -0.46], [0.24, -0.48]], feet: [[0.4, -0.04], [0.46, 0]], mood: 'smile', legs: [-1, -1], nod: 0.14 }, { held: [null, (p) => {
          p.poly(kit.two, [[-0.03, 0.06], [-0.1, -0.12], [0.06, -0.08], [0.12, 0.08]]);
          p.poly(kit.look.pale, [[-0.03, 0.04], [-0.12, -0.12], [-0.18, 0.02]], 0.014);
        }] });
      }
      pen.box(kit.wood, 1.0, 0.7, 0.3, 0.3, 0.01);
      for (let i = 0; i < 4; i++) pen.box(pick([kit.one, kit.two, kit.three, kit.leaf], i / 4), 1.03 + i * 0.062, 0.74, 0.05, 0.2 - (i % 2) * 0.03, 0, 0.01);
    },
    over: (pen, kit) => {
      pen.poly(kit.three, [[0.56, 0.28], [0.68, 0.28], [0.78, 0.43], [0.46, 0.43]]);
      pen.form(kit.glow, (c) => c.arc(0.62, 0.43, 0.055, 0, Math.PI));
      pen.box(kit.look.pale, 1.1, 0.5, 0.1, 0.14, 0.02);
      pen.line(kit.line, 0.03, [1.15, 0.57], [1.19, 0.53]);
    },
  },
  { // The can waters more than the plant
    wire: [[0.24, 0.18], [0.44, 0.12], [0.54, 0.3], [0.62, 0.46], [0.74, 0.3], [0.8, 0.12], [1.04, 0.18]],
    draw: (pen, kit) => {
      drawPlant(pen, kit, 0.3, 1, 0.66);
      for (const [x, y] of [[0.36, 0.5], [0.32, 0.58], [0.4, 0.62], [0.34, 0.7]]) pen.ball(near(kit.look, 205, 0.68), x, y, 0.014, 0.026, 0, 0.008);
      if (kit.home) guest(pen, kit.who, 1.02, { ...UP, hip: [0, -0.46], neck: [-0.03, -0.77], hands: [[0.27, -0.94], [0.16, -0.46]], mood: 'laugh' }, undefined, SIZE, true);
    },
    over: (pen, kit) => {
      drawWheel(pen, kit, 0.48, 0.15, 0.06);
      drawWheel(pen, kit, 0.77, 0.15, 0.06);
      pen.at(0.62, 0.5, 1, (p) => {
        p.limb(kit.steel, [[-0.07, 0.03], [-0.24, 0.02]], [0.024, 0.016]);
        p.poly(kit.steel, [[-0.23, -0.05], [-0.29, 0.02], [-0.23, 0.08]]);
        p.box(kit.one, -0.09, -0.09, 0.2, 0.19, 0.02);
        p.arc(kit.one, 0.026, 0.12, 0, 0.07, -1.5, 1.5);
        p.line(kit.two, 0.024, [-0.08, 0], [0.1, 0]);
      }, -0.32);
    },
  },
  { // The piano starts by itself
    wire: [[0.16, 0.26], [0.26, 0.5], [0.42, 0.36], [0.58, 0.5], [0.74, 0.34], [0.86, 0.2]],
    draw: (pen, kit) => {
      pen.box(kit.wood, 0.14, 0.46, 0.6, 0.5, 0.02);
      pen.box(lerpColor(kit.wood, kit.line, 0.4), 0.18, 0.5, 0.52, 0.14, 0.01, 0.01);
      pen.box(kit.look.pale, 0.12, 0.69, 0.64, 0.07, 0.01);
      for (let i = 0; i < 10; i++) pen.flat(kit.line, 0.165 + i * 0.058, 0.69, 0.026, 0.042);
      for (const [x, y] of [[0.3, 0.3], [0.56, 0.24], [0.68, 0.36]]) {
        pen.ball(kit.three, x, y, 0.034, 0.026, -0.4, 0.01);
        pen.line(kit.three, 0.018, [x + 0.028, y - 0.01], [x + 0.034, y - 0.13], [x + 0.08, y - 0.09]);
      }
      if (kit.home) guest(pen, kit.who, 1.06, { hip: [0, -0.47], neck: [0.04, -0.79], hands: [[-0.26, -1.0], [0.27, -0.7]], feet: [[-0.26, -0.22], [0.04, 0]], face: 0, mood: 'laugh' });
    },
    over: (pen, kit) => {
      for (const [x, y] of [[0.26, 0.5], [0.58, 0.5]]) pen.ball(kit.brass, x, y, 0.032);
    },
  },
  { // The fish takes the light with it
    wire: [[0.22, 0.2], [0.44, 0.24], [0.52, 0.5], [0.62, 0.66], [0.8, 0.66], [0.9, 0.5], [0.98, 0.24], [1.16, 0.18]],
    draw: (pen, kit) => {
      pen.box(kit.wood, 0.36, 0.8, 0.7, 0.05, 0.01);
      for (const x of [0.42, 1.0]) pen.line(kit.wood, 0.04, [x, 0.85], [x, 1]);
      const water = near(kit.look, 205, 0.62);
      pen.form(lerpColor(water, kit.look.pale, 0.55), (c) => {
        c.arc(0.71, 0.58, 0.25, -0.9, Math.PI + 0.9);
        c.closePath();
      });
      pen.form(water, (c) => {
        c.arc(0.71, 0.58, 0.235, -0.12, Math.PI + 0.12);
        c.closePath();
      }, 0);
      if (kit.home) pen.at(0.2, 0.98, 0.52, (p) => {
        // A cat has seen it
        const fur = kit.three;
        p.limb(fur, [[0.16, -0.06], [-0.3, -0.04], [-0.36, -0.3]], [0.06, 0.055, 0.03]);
        p.blob(fur, [[0, -0.62], [0.2, -0.3], [0.24, 0], [-0.24, 0], [-0.18, -0.36]]);
        for (const s of [-1, 1]) p.poly(fur, [[0.08 + s * 0.2, -0.72], [0.08 + s * 0.2, -1.02], [0.08 + s * 0.04, -0.86]]);
        p.ball(fur, 0.08, -0.7, 0.24, 0.2);
        for (const s of [-1, 1]) {
          p.ball(kit.look.pale, 0.12 + s * 0.09, -0.73, 0.06, 0.065, 0, 0.014);
          p.disc(kit.line, 0.14 + s * 0.09, -0.74, 0.03);
        }
      }, 0, false, 0.04);
    },
    over: (pen, kit) => {
      pen.blob(near(kit.look, 24, 0.56), [[0.6, 0.6], [0.72, 0.53], [0.82, 0.6], [0.72, 0.67]]);
      pen.poly(near(kit.look, 24, 0.56), [[0.61, 0.6], [0.52, 0.53], [0.53, 0.67]], 0.012);
      pen.disc(kit.line, 0.775, 0.585, 0.014);
      pen.ball(kit.glow, 0.86, 0.47, 0.04);
      pen.arc(kit.look.pale, 0.024, 0.71, 0.58, 0.19, 3.5, 4.2);
    },
  },
  { // A feather for the feet of the one who sleeps
    wire: [[0.18, 0.2], [0.36, 0.14], [0.6, 0.18], [0.86, 0.14], [1.08, 0.3], [1.14, 0.5], [1.22, 0.32]],
    draw: (pen, kit) => {
      pen.box(kit.wood, 0.1, 0.56, 0.06, 0.44, 0.02);
      pen.box(kit.wood, 0.98, 0.72, 0.05, 0.28, 0.02);
      pen.box(kit.look.pale, 0.14, 0.78, 0.86, 0.13, 0.03);
      pen.box(kit.look.pale, 0.16, 0.67, 0.24, 0.13, 0.05);
      if (kit.home) {
        pen.at(0.32, 0.65, 0.085, (h) => drawHead(h, { ...kit.who, hat: 'none' }, 0, 'sleep'), -0.35, false, 0.13);
        for (const x of [0.9, 0.97]) pen.ball(kit.who.skin, x, 0.7, 0.03, 0.055);
        for (const [x, y, s] of [[0.44, 0.5, 0.05], [0.52, 0.38, 0.07]]) pen.line(kit.line, 0.018, [x, y], [x + s, y], [x, y + s], [x + s, y + s]);
      }
      const quilt = (c: Ctx) => {
        c.moveTo(0.4, 0.74);
        c.quadraticCurveTo(0.62, 0.62, 0.9, 0.76);
        c.lineTo(0.92, 0.94);
        c.lineTo(0.4, 0.94);
        c.closePath();
      };
      pen.form(kit.one, quilt);
      pen.clip(quilt, () => {
        for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) pen.flat(kit.two, 0.4 + i * 0.09, 0.62 + j * 0.085, 0.09, 0.085);
      });
    },
    over: (pen, kit) => {
      drawWheel(pen, kit, 1.12, 0.46, 0.08);
      pen.line(kit.steel, 0.022, [1.12, 0.46], [1.04, 0.62]);
      pen.limb(kit.three, [[1.05, 0.6], [1.0, 0.68], [0.94, 0.68]], [0.014, 0.036, 0.008]);
    },
  },
];

const PAPERS: readonly ((pen: Pen, tone: string, soft: string) => void)[] = [
  (pen, tone) => { for (let i = 0; i < 9; i++) pen.flat(tone, 0.04 + i * 0.16, 0, 0.08, 1); },
  (pen, tone, soft) => { for (let j = 0; j < 7; j++) for (let i = 0; i < 10; i++) pen.disc((i + j) % 2 ? tone : soft, 0.06 + i * 0.15 + (j % 2) * 0.075, 0.08 + j * 0.15, 0.03); },
  (pen, tone) => { for (let j = 0; j < 5; j++) for (let i = 0; i < 8; i++) pen.facet(tone, [0.1 + i * 0.18, j * 0.24], [0.17 + i * 0.18, 0.12 + j * 0.24], [0.1 + i * 0.18, 0.24 + j * 0.24], [0.03 + i * 0.18, 0.12 + j * 0.24]); },
  (pen, tone, soft) => { for (let j = 0; j < 5; j++) for (let i = 0; i < 7; i++) {
    const [x, y] = [0.1 + i * 0.22 + (j % 2) * 0.11, 0.1 + j * 0.21];
    for (let k = 0; k < 5; k++) pen.disc(tone, ...polar(0.034, k * 1.257, x, y), 0.026);
    pen.disc(soft, x, y, 0.02);
  } },
  (pen, tone) => { for (let j = 0; j < 8; j++) pen.curve(tone, 0.034, Array.from({ length: 17 }, (_, i): Dot => [i * 0.09, 0.06 + j * 0.135 + (i % 2 ? 0.03 : -0.03)])); },
  (pen, tone) => { for (let j = 0; j < 8; j++) for (let i = 0; i < 11; i++) if ((i + j) % 2) pen.flat(tone, i * 0.135, j * 0.135, 0.135, 0.135); },
  (pen, tone) => { for (let j = 0; j < 6; j++) for (let i = 0; i < 8; i++) {
    const [x, y] = [0.08 + i * 0.19, 0.12 + j * 0.17];
    for (const s of [-1, 1]) pen.disc(tone, x + s * 0.034, y, 0.045, 0.018, s * -0.7);
    pen.line(tone, 0.012, [x, y + 0.07], [x, y - 0.03]);
  } },
  (pen, tone, soft) => { for (let i = 0; i < 6; i++) {
    pen.flat(tone, 0.05 + i * 0.25, 0, 0.12, 1);
    for (let j = 0; j < 7; j++) pen.disc(soft, 0.11 + i * 0.25, 0.08 + j * 0.15, 0.028);
  } },
];

// scheme-mode: semantic — bg for walls and sky, foregrounds for wallpaper, clothes and the wire
export const doorbellWireChain: PatternGenerator = {
  name: 'doorbell-wire-chain',
  displayName: 'Doorbell Wire Chain',
  description:
    'Somebody presses the bell, and one bright wire carries it through the whole open house: past a sleeping dog, over a fan and a bath curtain, up to the cuckoo and the neighbour who rings back, while the postman stands before a door that has long been open.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wireSize = getParam(options, paramDefs, 'wireSize');
    const chain = getParam(options, paramDefs, 'chain');
    const houseLife = getParam(options, paramDefs, 'houseLife');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstRoom, firstHue, step, wireHue] = rolls(forkRand(rand), 6);
    const roomAt = forkPlaces(rand);
    const wireAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.315, 68);

    const colors = look.single ? [look.brights[0], toned(look, look.brights[0], 0.74)] : look.brights.map((color) => toned(look, color, night ? 0.56 : 0.48));
    const line = lerpColor(ink, colors[0], 0.06);
    const wood = near(look, 27, 0.4);
    const brass = near(look, 46, 0.74);
    const wire = look.single ? (night ? pale : ink) : near(look, pick([4, 46, 4], wireHue), pick([0.5, 0.72, 0.5], wireHue));
    const glow = lerpColor(near(look, 50, 0.9), pale, 0.4);
    const slab = night ? toned(look, bg, 0.12) : lerpColor(ink, near(look, 26, 0.4), 0.34);
    const down = 1.13;
    const across = WIDE + 0.08;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down - 0.5];
    const stride = pick([1, 5, 7, 11], step);
    pen.flat(slab, -halfX, -halfY, halfX * 2, halfY * 2);

    const [fromCol, toCol] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across)];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY; row++) {
      const top = offY + row * down;
      if (top > halfY || top + 1.1 < -halfY) continue;
      const shift = wrap(row, 2) * 0.5 * across + offX;
      const rooms: { x: number; room: Room; kit: Kit; serial: number }[] = [];
      for (let col = fromCol - 1; col <= toCol; col++) {
        const x = shift + col * across;
        const own = roomAt(row, col);
        const [there, hue, paper] = rolls(own, 3);
        const serial = col + row * 7;
        const [who, other] = [0, 1].map(() => wearOf(look, own, pale, colors));
        if (x > halfX || x + across < -halfX) continue;
        const room = ROOMS[wrap(serial * stride + Math.floor(firstRoom * ROOMS.length), ROOMS.length)];
        const tint = colors[wrap(col * 2 + row * 3 + Math.floor(firstHue * 7 + hue), colors.length)];
        const wall = night ? toned(look, lerpColor(bg, tint, 0.5), 0.3) : lerpColor(tint, pale, look.single ? 0.7 : 0.66);
        const one = distinct(wall, [colors[wrap(serial + 1, colors.length)], ...colors, ink], 100);
        const two = distinct(one, [distinct(wall, [colors[wrap(serial + 3, colors.length)], ...colors, pale], 70), pale, ink], 90);
        const three = distinct(wall, [colors[wrap(serial + 5, colors.length)], ...colors, ink], 100);
        const kit: Kit = { look, line, one, two, three, wood, brass, steel: lerpColor(ink, pale, 0.66), glow, leaf: look.single ? colors[0] : near(look, 130, 0.46), sky: night ? toned(look, near(look, 215, 0.4), 0.26) : lerpColor(near(look, 205, 0.6), pale, 0.45), home: there < houseLife, who, other };
        rooms.push({ x, room, kit, serial });
        pen.at(x, top, 1, (p) => {
          p.flat(wall, 0, 0, WIDE, 1);
          p.clip((c) => c.rect(0, 0, WIDE, 1), () => PAPERS[Math.floor(paper * PAPERS.length)](p, lerpColor(wall, night ? pale : tint, night ? 0.12 : 0.26), lerpColor(wall, pale, 0.4)));
          p.clip((c) => c.rect(0, 0, WIDE, 1), () => room.draw(p, kit));
          p.flat(lerpColor(wood, pale, 0.3), 0, 0.97, WIDE, 0.035);
        }, 0, false, 0.018);
      }

      // The wire goes through all rooms of this floor
      const path = rooms.flatMap(({ x, room, serial }): Dot[] => {
        const own = wireAt(row, serial);
        const [loop] = rolls(own, 1);
        const spots: Dot[] = [[0, PORT], [0.07, PORT], ...room.wire, [WIDE - 0.07, PORT], [WIDE, PORT]];
        // Before some walls the wire is a spring
        if (loop < chain && room.wire[room.wire.length - 1][0] < 1.19) spots.splice(-2, 1, ...[0, 1, 2, 3, 4].map((i): Dot => [WIDE - 0.21 + i * 0.036, PORT + (i % 2 ? 0.075 : -0.075)]), [WIDE - 0.03, PORT]);
        return spots.map(([a, b]): Dot => [x + a, top + b]);
      });
      if (path.length === 0) continue;
      const thick = 0.034 * wireSize;
      pen.curve(line, thick + 0.026, path);
      pen.curve(wire, thick, path);
      for (const { x, room, kit } of rooms) {
        if (room.over) pen.at(x, top, 1, (p) => room.over!(p, kit), 0, false, 0.018);
        // Rubber where it goes through the wall
        pen.box(brass, x + WIDE - 0.02, top + PORT - 0.05, 0.12, 0.1, 0.02, 0.016);
      }
      // Lights that travel
      const beads = rooms.map((): Dot[] => []);
      let [rest, last] = [0, -1];
      sampleLimb(path, [0], 5).forEach(([a, b], i, all) => {
        if (i > 0) rest -= Math.hypot(a - all[i - 1][0], b - all[i - 1][1]);
        const at = rooms.findIndex(({ x }) => a >= x + 0.05 && a < x + WIDE - 0.05);
        // Every room starts anew, so that a wider picture shows the same lights
        if (at !== last) rest = 0.03;
        last = at;
        if (rest > 0 || at < 0) return;
        beads[at].push([a, b]);
        rest = 0.27;
      });
      beads.forEach((mine, k) => mine.forEach(([a, b], i) => {
        const on = wrap(i + rooms[k].serial, 3) < Math.round(chain * 3);
        if (on) pen.disc(withAlpha(glow, 0.5), a, b, 0.05 + 0.018 * wireSize);
        pen.ball(on ? glow : lerpColor(wire, ink, 0.35), a, b, 0.015 + 0.012 * wireSize, undefined, 0, 0.012);
      }));
    }
    ctx.restore();
  },
};
