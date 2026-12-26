import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'glassSize', label: 'Glass Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'waterTones', label: 'Water Tones', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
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
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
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
    cloth: Math.floor(own[9] * 5),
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
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor }, 1, mood), 0, true);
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
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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

// ── Glasses. They stand at y = 0 and are open at the top. ─────────

interface Form {
  /** The right side of the bowl from the rim down to the middle */
  bowl: readonly Dot[];
  /** Straight sides instead of round ones */
  cut?: boolean;
  /** Half width of the foot; the bowl then stands on a stem */
  foot?: number;
  handle?: boolean;
}
const GLASSES = {
  wine: { bowl: [[0.17, -0.66], [0.21, -0.5], [0.19, -0.36], [0.08, -0.27], [0, -0.26]], foot: 0.14 },
  flute: { bowl: [[0.085, -0.72], [0.1, -0.52], [0.075, -0.32], [0.03, -0.22], [0, -0.21]], foot: 0.1 },
  coupe: { bowl: [[0.23, -0.48], [0.22, -0.41], [0.14, -0.32], [0.05, -0.29], [0, -0.29]], foot: 0.13 },
  cocktail: { bowl: [[0.25, -0.56], [0.02, -0.3], [0, -0.3]], cut: true, foot: 0.14 },
  tumbler: { bowl: [[0.15, -0.34], [0.12, -0.012], [0, -0.012]], cut: true },
  tall: { bowl: [[0.115, -0.54], [0.09, -0.012], [0, -0.012]], cut: true },
  mug: { bowl: [[0.16, -0.46], [0.16, -0.012], [0, -0.012]], cut: true, handle: true },
  curvy: { bowl: [[0.15, -0.66], [0.11, -0.5], [0.16, -0.32], [0.13, -0.18], [0.04, -0.12], [0, -0.115]], foot: 0.12 },
  balloon: { bowl: [[0.17, -0.62], [0.27, -0.42], [0.25, -0.24], [0.11, -0.14], [0, -0.13]], foot: 0.16 },
  fishbowl: { bowl: [[0.17, -0.5], [0.22, -0.44], [0.29, -0.24], [0.2, -0.04], [0.09, -0.012], [0, -0.012]] },
  thimble: { bowl: [[0.085, -0.3], [0.08, -0.2], [0.03, -0.14], [0, -0.135]], foot: 0.075 },
  bottle: { bowl: [[0.032, -0.5], [0.034, -0.36], [0.085, -0.27], [0.09, -0.02], [0.05, 0], [0, 0]] },
} satisfies Record<string, Form>;
type FormName = keyof typeof GLASSES;

interface Style {
  line: string;
  clear: string;
  shine: string;
  table: string;
  cloth: string;
  trim: string;
  ring: string;
  gold: string;
  waters: readonly string[];
}

const outline = ({ bowl, cut }: Form) => (c: Ctx) => {
  const points: Dot[] = [...bowl.map(([x, y]): Dot => [-x, y]), ...bowl.slice(0, -1).reverse()];
  if (cut) for (const point of points) c.lineTo(...point);
  else traceSmooth(c, points, false);
  c.closePath();
};

/** `level` says how high the water stands, from 0 to 1. */
function drawGlass(pen: Pen, style: Style, name: FormName, water: string, level: number, inside?: (surface: number, wide: number) => void) {
  const form: Form = GLASSES[name];
  const { line, clear, shine } = style;
  const { bowl, foot, handle } = form;
  const [[rim, top], floor] = [bowl[0], bowl[bowl.length - 1][1]];
  const trace = outline(form);
  const shape = 0.012;
  if (handle) {
    pen.stroke(line, 0.062, (c) => c.ellipse(0.17, -0.25, 0.1, 0.13, 0, -Math.PI / 2, Math.PI / 2));
    pen.stroke(lerpColor(shine, water, 0.25), 0.04, (c) => c.ellipse(0.17, -0.25, 0.1, 0.13, 0, -Math.PI / 2, Math.PI / 2));
  }
  if (foot) {
    pen.poly(clear, [[-0.014, floor], [0.014, floor], [0.014, -0.03], [foot, -0.012], [foot, 0], [-foot, 0], [-foot, -0.012], [-0.014, -0.03]], 0);
    pen.stroke(line, shape, (c) => {
      c.moveTo(-0.014, floor);
      c.lineTo(-0.014, -0.04);
      c.lineTo(-foot, -0.008);
      c.lineTo(foot, -0.008);
      c.lineTo(0.014, -0.04);
      c.lineTo(0.014, floor);
    });
  }
  pen.form(clear, trace, 0);
  const surface = mix(floor, top, level);
  // Half width of the bowl where the water ends
  let wide = rim;
  for (let i = 0; i < bowl.length - 1; i++) if (surface >= bowl[i][1] && surface <= bowl[i + 1][1]) wide = mix(bowl[i][0], bowl[i + 1][0], (surface - bowl[i][1]) / (bowl[i + 1][1] - bowl[i][1]));
  pen.clip(trace, () => {
    pen.facet(withAlpha(water, 0.82), [-0.4, surface], [0.4, surface], [0.4, 0.02], [-0.4, 0.02]);
    const flat = wide * 0.13;
    pen.disc(lerpColor(water, shine, 0.42), 0, surface, wide, flat);
    for (const r of [0.72, 0.42, 0.16]) pen.stroke(lerpColor(water, line, 0.35), 0.006, (c) => c.ellipse(0, surface, wide * r, flat * r, 0, 0, TAU));
    inside?.(surface, wide);
    // One flat reflection on the left and a thin one on the right
    pen.facet(withAlpha(shine, 0.55), [-rim * 0.72, top], [-rim * 0.4, top], [-rim * 0.46, floor], [-rim * 0.72, floor]);
    pen.facet(withAlpha(shine, 0.3), [rim * 0.62, top], [rim * 0.74, top], [rim * 0.7, floor], [rim * 0.6, floor]);
  });
  pen.stroke(line, shape, trace);
  pen.form(withAlpha(shine, 0.5), (c) => c.ellipse(0, top, rim, rim * 0.12, 0, 0, TAU), 0);
  pen.stroke(line, 0.01, (c) => c.ellipse(0, top, rim, rim * 0.12, 0, 0, TAU));
}

/** Tones that stand over a rim like flat hoops */
function hoops(pen: Pen, colors: readonly string[], x: number, y: number, r: number, count = 3) {
  for (let i = 0; i < count; i++) pen.stroke(colors[i % colors.length], 0.017, (c) => c.ellipse(x, y - 0.045 - i * 0.05, r * (1 + i * 0.2), r * 0.15 * (1 + i * 0.2), 0, 0, TAU));
}

// ── Players that are not people ─────────

function cat({ pen, style: { line, gold }, look }: Stage, coat: string, x: number, y: number, size: number, mirror: boolean) {
  pen.at(x, y, size, (p) => {
    const dark = lerpColor(coat, line, 0.4);
    p.limb(coat, [[-0.24, -0.06], [-0.56, -0.02], [-0.6, -0.34], [-0.46, -0.44]], [0.06, 0.06, 0.05, 0.04]);
    p.blob(coat, [[-0.32, 0], [-0.32, -0.32], [-0.06, -0.62], [0.14, -0.56], [0.18, -0.2], [0.18, 0]]);
    p.limb(coat, [[0.08, -0.42], [0.3, -0.42], [0.56, -0.62]], [0.075, 0.065, 0.06]);
    for (const i of [0, 1, 2]) p.curve(dark, 0.035, [[-0.3, -0.12 - i * 0.12], [-0.16, -0.16 - i * 0.12]]);
    p.at(0.1, -0.76, 1, (head) => {
      for (const s of [-1, 1]) head.poly(coat, [[s * 0.23, -0.06], [s * 0.21, -0.36], [s * 0.04, -0.2]]);
      head.ball(coat, 0, 0, 0.25, 0.21);
      for (const s of [-1, 1]) {
        head.disc(gold, s * 0.09 + 0.04, -0.02, 0.056, 0.062);
        head.disc(look.ink, s * 0.09 + 0.055, -0.02, 0.022, 0.05);
        for (const d of [-0.02, 0.05]) head.line(dark, 0.012, [s * 0.14 + 0.04, 0.07 + d * 0.5], [s * 0.32 + 0.04, 0.06 + d]);
      }
      head.facet(dark, [0.01, 0.05], [0.07, 0.05], [0.04, 0.09]);
    });
    p.limb(coat, [[0.1, -0.24], [0.14, -0.02], [0.22, -0.01]], [0.08, 0.06, 0.05]);
  }, 0, mirror, 0.03);
}

function goldfish(pen: Pen, color: string, line: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.blob(color, [[-0.4, 0], [-0.95, -0.42], [-0.8, 0.02], [-0.95, 0.44]]);
    p.poly(color, [[-0.2, -0.28], [0.02, -0.62], [0.26, -0.28]]);
    p.ball(color, 0, 0, 0.55, 0.38);
    p.arc(line, 0.05, -0.02, 0, 0.3, -1, 1);
    p.disc('#ffffff', 0.27, -0.1, 0.1);
    p.disc(line, 0.29, -0.1, 0.055);
    p.disc(line, 0.52, 0.06, 0.075, 0.11);
  }, -0.35, false, 0.05);
}

function spoon(pen: Pen, metal: string, line: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) p.limb(line, [[s * 0.02, -0.16], [s * 0.1, -0.08], [s * 0.1, 0]], [0.02, 0.018, 0.02], 0);
    p.limb(metal, [[0, -0.14], [0, -0.5], [0, -0.8]], [0.06, 0.036, 0.045]);
    p.ball(metal, 0, -1.02, 0.2, 0.28);
    p.disc(lerpColor(metal, '#ffffff', 0.5), -0.05, -1.05, 0.11, 0.19);
    for (const s of [-1, 1]) p.arc(line, 0.022, s * 0.07, -1.05, 0.034, Math.PI, TAU);
    p.disc(line, 0, -0.94, 0.05, 0.065);
    p.limb(line, [[0, -0.6], [0.16, -0.5], [0.3, -0.62]], [0.018, 0.016, 0.02], 0);
    p.limb(line, [[0, -0.6], [-0.18, -0.68], [-0.26, -0.84]], [0.018, 0.016, 0.02], 0);
    for (const s of [-1, 1]) p.poly(line, [[0, -0.74], [s * 0.13, -0.8], [s * 0.13, -0.68]], 0);
  }, turn, false, 0.03);
}

function frog(pen: Pen, color: string, line: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) p.limb(color, [[s * 0.2, -0.16], [s * 0.52, -0.4], [s * 0.44, -0.02], [s * 0.62, 0]], [0.1, 0.1, 0.06, 0.05]);
    p.blob(color, [[-0.3, -0.04], [-0.32, -0.42], [0, -0.62], [0.32, -0.42], [0.3, -0.04]]);
    p.disc(lerpColor(color, '#ffffff', 0.5), 0, -0.22, 0.2, 0.17);
    p.ball(color, 0, -0.66, 0.34, 0.22);
    for (const s of [-1, 1]) {
      p.ball(color, s * 0.2, -0.86, 0.1);
      p.disc('#ffffff', s * 0.2, -0.87, 0.065);
      p.disc(line, s * 0.18, -0.87, 0.036);
    }
    p.disc(line, 0, -0.62, 0.15, 0.09);
  }, 0, false, 0.035);
}

// ── What is played. The table lies at y = 0. ─────────

const PLAYS = {
  rim: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[-0.14, -0.52], [0.31, -0.82]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1], mood: 'smile' },
  both: { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.29, -0.86], [0.29, -0.86]], feet: [[-0.09, 0], [0.09, 0]], face: 0, arms: [1, -1], mood: 'laugh' },
  beat: { hip: [0, -0.46], neck: [0.02, -0.77], hands: [[0.16, -0.94], [0.22, -0.7]], feet: [[-0.12, 0], [0.1, 0]], arms: [-1, 1], mood: 'laugh' },
  lead: { hip: [0, -0.46], neck: [-0.01, -0.77], hands: [[-0.2, -0.98], [0.26, -0.98]], feet: [[-0.1, 0], [0.12, 0]], arms: [1, -1], mood: 'shut' },
  stop: { hip: [0.02, -0.45], neck: [-0.03, -0.76], hands: [[0.22, -0.76], [0.28, -0.58]], feet: [[-0.18, 0], [0.12, 0]], arms: [1, 1], mood: 'open' },
  blow: { hip: [0, -0.45], neck: [0.06, -0.75], hands: [[0.24, -0.76], [0.2, -0.62]], feet: [[-0.1, 0], [0.09, 0]], arms: [1, 1], mood: 'puff' },
  pour: { hip: [0, -0.46], neck: [0.02, -0.77], hands: [[0.2, -0.98], [0.26, -0.92]], feet: [[-0.1, 0], [0.09, 0]], arms: [1, 1], mood: 'smile' },
  ear: { hip: [0, -0.44], neck: [0.09, -0.73], hands: [[0.06, -0.9], [0.24, -0.6]], feet: [[-0.12, 0], [0.07, 0]], arms: [-1, 1], mood: 'shut', nod: 0.25 },
  sing: { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.06, -0.56], [0.08, -0.56]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'open' },
} satisfies Record<string, Pose>;

interface Stage {
  pen: Pen;
  look: Look;
  style: Style;
  /** Size of the glasses */
  k: number;
  tone: (i: number) => string;
  person: (serial: number, x: number, y: number, pose: keyof typeof PLAYS, mirror?: boolean, extra?: Extras, change?: Partial<Wear>) => void;
  /** False when this player stays away */
  joins: (serial: number) => boolean;
}
const MAN = 0.42;
const glass = ({ pen, style, k, tone }: Stage, name: FormName, x: number, color: number, level: number, y = 0, inside?: (p: Pen, surface: number, wide: number) => void, turn = 0) =>
  pen.at(x, y, k, (p) => drawGlass(p, style, name, tone(color), level, inside && ((surface, wide) => inside(p, surface, wide))), turn);
/** Something to stand on */
function crate({ pen, style: { table, line } }: Stage, x: number, h: number) {
  if (h < 0.02) return;
  pen.box(table, x - 0.1, -h, 0.2, h, 0.006);
  for (let y = -h + 0.045; y < -0.02; y += 0.055) pen.line(line, 0.005, [x - 0.09, y], [x + 0.09, y]);
}
/** A pointing, wet finger */
const finger = (skin: string, drop: string) => (h: Pen) => {
  h.limb(skin, [[0, 0], [0.05, 0.035]], [0.014, 0.011], 0.014);
  h.disc(drop, 0.07, 0.075, 0.012, 0.018);
};

const PIECES: readonly ((stage: Stage) => void)[] = [
  (stage) => { // A wet finger on the rim
    const { pen, style, k, tone, person } = stage;
    const rim = 0.66 * k;
    glass(stage, 'tumbler', 0.36, 1, 0.5);
    glass(stage, 'wine', 0.1, 0, 0.62);
    hoops(pen, [style.gold, tone(0)], 0.1, -rim, 0.17 * k);
    crate(stage, -0.22, rim - 0.36);
    person(0, -0.22, 0.36 - rim, 'rim', false, { held: [null, finger(style.shine, tone(0))] });
  },
  (stage) => { // Bottles hang in a row
    const { pen, style, person, joins, tone } = stage;
    for (const x of [-0.38, 0.38]) pen.box(style.table, x - 0.014, -0.8, 0.028, 0.8, 0.004);
    pen.box(style.table, -0.42, -0.82, 0.84, 0.035, 0.01);
    for (let i = 0; i < 5; i++) {
      const x = -0.27 + i * 0.135;
      const swing = i === 2 && joins(0) ? 0.14 : 0;
      pen.at(x, -0.79, 1, (p) => {
        p.line(style.line, 0.008, [0, 0], [0, 0.07]);
        p.at(0, 0.56, 1, (q) => drawGlass(q, style, 'bottle', tone(i), 0.2 + i * 0.13));
        p.ball(style.gold, 0, 0.065, 0.04, 0.018);
      }, swing);
    }
    const stick = (h: Pen) => {
      h.line(style.table, 0.022, [-0.04, 0.03], [0.17, -0.12]);
      h.ball(style.gold, 0.19, -0.14, 0.04);
    };
    person(0, -0.16, 0, 'beat', false, { held: [stick, stick] });
  },
  (stage) => { // The goldfish sings the high part
    const { pen, style, k, person, tone, look } = stage;
    const fish = distinct(tone(2), [near(look, 18, 0.55), near(look, 45, 0.7), look.pale], 90);
    glass(stage, 'fishbowl', 0.12, 2, 0.74, 0, (p, surface) => {
      goldfish(p, fish, style.line, -0.02, surface + 0.16, 0.15);
      for (const [x, y, r] of [[0.09, 0.07, 0.014], [0.12, 0.03, 0.01]]) p.stroke(style.shine, 0.007, (c) => c.arc(x, surface + y, r, 0, TAU));
      p.limb(lerpColor(style.line, near(look, 130, 0.45), 0.7), [[-0.18, -0.02], [-0.15, -0.12], [-0.19, -0.2]], [0.012, 0.014, 0.003], 0);
    });
    hoops(pen, [fish, style.gold], 0.12, -0.5 * k, 0.15 * k, 4);
    glass(stage, 'thimble', 0.43, 4, 0.6);
    person(0, -0.28, 0, 'lead', false, { held: [null, (h) => h.line(style.shine, 0.014, [0, 0], [0.12, -0.2])] });
  },
  (stage) => { // A solo for a spoon
    const { pen, style, k, joins, tone, look, person } = stage;
    (['tumbler', 'tall', 'tumbler'] as const).forEach((name, i) => glass(stage, name, 0.0 + i * 0.22, i + 1, [0.3, 0.55, 0.8][i]));
    if (joins(2)) spoon(pen, lerpColor(look.pale, style.line, 0.2), style.line, -0.2, 0, 0.5, 0.1);
    pen.line(style.gold, 0.012, [-0.06, -0.36], [-0.04, -0.41]);
    for (const a of [-0.9, -0.4, 0.1]) pen.line(style.gold, 0.013, polar(0.05, a - 1, 0.0, -0.36 * k), polar(0.09, a - 1, 0.0, -0.36 * k));
    hoops(pen, [tone(1)], 0, -0.36 * k, 0.13 * k, 2);
    person(3, -0.42, 0, 'sing', false);
  },
  (stage) => { // The cat may not come near
    const { look, person, joins, style } = stage;
    glass(stage, 'flute', 0.4, 1, 0.75);
    glass(stage, 'coupe', 0.24, 3, 0.6);
    const coat = distinct(style.ring, [toned(look, near(look, 22, 0.5), 0.42), look.ink, look.pale], 80);
    if (joins(5)) cat(stage, coat, -0.3, 0, 0.42, false);
    person(0, 0.05, 0, 'stop', true);
  },
  (stage) => { // The crack and the deep voice
    const { pen, style, k, person, tone, look } = stage;
    glass(stage, 'balloon', 0.08, 5, 0.42);
    const rim = 0.62 * k;
    const crack: Dot[] = [[0.17, -rim + 0.0], [0.13, -rim + 0.06], [0.2, -rim + 0.1], [0.15, -rim + 0.17], [0.21, -rim + 0.24]];
    pen.line(style.line, 0.012, ...crack);
    pen.line(style.line, 0.008, crack[2], [0.25, -rim + 0.13]);
    // A plaster
    pen.at(0.17, -rim + 0.3, 1, (p) => {
      p.box(lerpColor(look.pale, near(look, 30, 0.7), 0.4), -0.075, -0.025, 0.15, 0.05, 0.024, 0.008);
      for (const x of [-0.012, 0.012]) for (const y of [-0.009, 0.009]) p.disc(style.line, x, y, 0.005);
    }, -0.6);
    // The deep tone is a heavy wave
    for (let i = 0; i < 2; i++) pen.curve(i ? style.gold : tone(5), 0.034, Array.from({ length: 9 }, (_, j): Dot => [-0.16 + j * 0.065, -rim - 0.08 - i * 0.065 + (j % 2 ? 0.022 : -0.022)]));
    person(0, -0.28, 0, 'ear');
    glass(stage, 'thimble', 0.44, 0, 0.7);
  },
  (stage) => { // A bent straw
    const { pen, style, k, person, tone, look } = stage;
    const top = -0.54 * k;
    const straw = distinct(tone(4), [near(look, 5, 0.5), look.pale], 90);
    pen.limb(straw, [[0.06, -0.06], [0.0, top - 0.04]], [0.014, 0.014], 0.01);
    glass(stage, 'tall', 0.05, 4, 0.72, 0, (p, surface) => {
      for (let i = 0; i < 7; i++) p.ball(style.shine, -0.06 + (i % 4) * 0.045, surface + 0.03 + i * 0.045, 0.012 + (i % 3) * 0.005, undefined, 0, 0.005);
    });
    const mouth: Dot = [-0.208, -0.352];
    pen.line(straw, 0.028, [0.004, top], [-0.012, Math.min(top - 0.08, -0.5)], mouth);
    for (const [x, y, r] of [[0.08, -0.07, 0.035], [0.0, -0.13, 0.026], [0.13, -0.16, 0.022]]) {
      pen.ball(withAlpha(style.shine, 0.5), x, top + y, r, r, 0, 0);
      pen.stroke(tone(4), 0.009, (c) => c.arc(x, top + y, r, 0, TAU));
    }
    person(0, -0.27, 0, 'blow');
    glass(stage, 'mug', 0.33, 2, 0.6);
  },
  (stage) => { // The frog bathes, and a glass is tuned from a jug
    const { pen, style, k, joins, tone, look, person } = stage;
    const rim = 0.56 * k;
    const green = distinct(tone(3), [near(look, 120, 0.5), near(look, 60, 0.6), look.pale], 80);
    if (joins(4)) frog(pen, green, style.line, 0.12, -rim + 0.05, 0.27);
    glass(stage, 'cocktail', 0.12, 3, 0.8);
    glass(stage, 'tumbler', 0.4, 5, 0.4);
    crate(stage, -0.34, 0.27);
    const water = tone(3);
    pen.limb(water, [[-0.13, -0.645], [-0.085, -0.63], [-0.07, -rim + 0.05]], [0.008, 0.012, 0.012], 0);
    person(0, -0.34, -0.27, 'pour', false, { held: [null, (h) => h.at(0.09, 0.07, 0.5, (p) => {
      p.poly(style.gold, [[-0.12, -0.18], [0.12, -0.18], [0.24, -0.22], [0.15, 0.14], [-0.15, 0.14]]);
      p.arc(style.gold, 0.05, -0.14, -0.02, 0.1, Math.PI / 2, Math.PI * 1.5);
    }, 0.6)] });
  },
  (stage) => { // Two glasses at once
    const { pen, style, k, tone, person } = stage;
    const rim = 0.66 * k;
    crate(stage, 0, rim - 0.375);
    person(0, 0, 0.375 - rim, 'both');
    for (const s of [-1, 1]) {
      glass(stage, 'curvy', s * 0.24, s > 0 ? 1 : 5, s > 0 ? 0.76 : 0.42);
      hoops(pen, [s > 0 ? tone(1) : tone(5), style.gold], s * 0.24, -rim, 0.15 * k);
    }
  },
];

// scheme-mode: semantic
export const singingGlassBand: PatternGenerator = {
  name: 'singing-glass-band',
  displayName: 'Singing Glass Band',
  description: 'A band plays on glasses of coloured water: wet fingers circle the rims, bottles hang in a row, a goldfish sings the high part, a spoon has a solo, and the glass with the crack has the deep voice.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const glassSize = getParam(options, paramDefs, 'glassSize');
    const waterTones = getParam(options, paramDefs, 'waterTones');
    const players = getParam(options, paramDefs, 'players');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.56, 135);
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const [slideX, slideY, firstPiece, strideRoll, firstHue, firstTone] = rolls(rand, 6);
    const crewAt = forkPlaces(rand);
    const stride = pick([1, 2, 4, 5, 7, 8], strideRoll);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.009);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.04, 1.1];
    const front = 0.13;
    const offX = (slideX - 0.5) * across;
    const offY = 0.36 + (slideY - 0.5) * 0.2;
    const reach = halfX + 0.1;
    const line = lerpColor(ink, brights[0], 0.05);
    const gold = single ? toned(look, brights[0], night ? 0.75 : 0.4) : near(look, 45, night ? 0.72 : 0.62);
    const waters = brights.map((color, i) => toned(look, color, single ? 0.42 + (i % 3) * 0.14 : night ? 0.6 : 0.5));

    const [topRow, lowRow] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY) / down) + 1];
    for (let row = topRow; row <= lowRow; row++) {
      const base = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = brights[wrap(row * 2 + Math.floor(firstHue * brights.length), brights.length)];
      const wall = night ? toned(look, hue, 0.16) : toned(look, lerpColor(pale, hue, single ? 0.2 : 0.4), single ? 0.84 : 0.8);
      const ring = night ? toned(look, hue, 0.23) : lerpColor(wall, pale, 0.5);
      const table = toned(look, single ? brights[0] : near(look, 26, 0.4), night ? 0.4 : 0.38);
      const style: Style = {
        line: night ? lerpColor(ink, line, 0.5) : line,
        clear: withAlpha(pale, night ? 0.24 : 0.5),
        shine: lerpColor(pale, '#ffffff', 0.5),
        table,
        cloth: toned(look, hue, night ? 0.36 : 0.36),
        trim: pale,
        ring,
        gold,
        waters,
      };
      const top = base - down + front;
      pen.box(wall, -reach, top, reach * 2, down - front + 0.01, 0, 0);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // The sound fills the wall with broad rings
      pen.clip((c) => c.rect(-reach, top, reach * 2, down - front), () => {
        for (let col = from; col <= to; col++) for (const r of [0.72, 0.54, 0.36, 0.18]) {
          pen.disc(ring, shift + col * across + 0.08, base - 0.62, r);
          pen.disc(wall, shift + col * across + 0.08, base - 0.62, r - 0.09);
        }
      });
      // The table and its cloth
      pen.box(table, -reach, base - 0.012, reach * 2, 0.03, 0);
      pen.box(style.cloth, -reach, base + 0.018, reach * 2, front, 0, 0);
      const step = across / 10;
      for (let i = Math.floor((-reach - shift) / step) - 1; shift + i * step < reach + step; i++) {
        const x = shift + i * step;
        pen.form(lerpColor(style.cloth, pale, 0.72), (c) => c.ellipse(x, base + 0.018, step * 0.5, 0.06, 0, 0, Math.PI), 0);
        pen.disc(style.cloth, x, base + 0.035, 0.014);
        pen.disc(gold, x + step / 2, base + 0.105, 0.012);
      }
      pen.box(table, -reach, base + 0.004, reach * 2, 0.016, 0, 0);
      for (let i = Math.floor((-reach - shift) / 0.17); shift + i * 0.17 < reach; i++) pen.disc(withAlpha(line, 0.12), shift + i * 0.17, base, 0.05, 0.006);

      for (let col = from; col <= to; col++) pen.at(shift + col * across, base - 0.006, 1, (spot) => {
        const piece = wrap((col + row * 4) * stride + Math.floor(firstPiece * PIECES.length), PIECES.length);
        const plain = toned(look, single ? brights[0] : near(look, 205, 0.6), 0.62);
        const joins = (serial: number) => serial === 0 || crewAt(row, col, serial, 1)() < players;
        const stage: Stage = {
          pen: spot,
          look,
          style,
          k: glassSize,
          joins,
          tone: (i) => {
            const [a] = rolls(crewAt(row, col, i, 2), 1);
            const color = waters[wrap(i + col * 2 + row + Math.floor(firstTone * waters.length), waters.length)];
            return a < waterTones ? color : lerpColor(plain, color, 0.15);
          },
          person: (serial, x, y, pose, mirror = false, extra = {}, change = {}) => {
            const own = crewAt(row, col, serial);
            if (own() >= Math.max(players, serial === 0 ? 0.45 : 0)) return;
            const wear = wearOf(look, own, wall, brights.map((color) => toned(look, color, night ? 0.56 : 0.4)));
            const [hat] = rolls(own, 1);
            spot.at(x, y, MAN, (p) => drawPerson(p, { ...wear, hat: hat < 0.35 ? 'none' : hat < 0.55 ? 'top' : hat < 0.7 ? 'bow' : hat < 0.85 ? 'band' : 'cap', ...change }, PLAYS[pose], extra), 0, mirror, 0.024);
          },
        };
        PIECES[piece](stage);
      });
    }
    ctx.restore();
  },
};
