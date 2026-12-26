import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'swirlSize', label: 'Swirl Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tempo', label: 'Tempo', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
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

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

// ── Instruments ─────────

interface Band {
  look: Look;
  line: string;
  wood: string;
  dark: string;
  brass: string;
  steel: string;
  skinDrum: string;
  colors: readonly string[];
}

/** Violin, cello or bass, one unit long, the scroll points up */
function fiddle(pen: Pen, { look, line, wood, dark }: Band) {
  const half: Dot[] = [[0, -0.46], [0.13, -0.42], [0.155, -0.33], [0.1, -0.25], [0.1, -0.19], [0.19, -0.1], [0.16, 0.02], [0, 0.05]];
  pen.blob(wood, [...half, ...half.slice(1, -1).reverse().map(([x, y]): Dot => [-x, y])]);
  pen.box(dark, -0.032, -0.92, 0.064, 0.66, 0.02);
  pen.ball(wood, 0, -0.95, 0.06);
  pen.line(line, 0.03, [-0.09, -0.86], [0.09, -0.86]);
  for (const s of [-1, 1]) pen.curve(line, 0.018, [[s * 0.075, -0.24], [s * 0.05, -0.19], [s * 0.085, -0.13]]);
  pen.line(look.pale, 0.012, [-0.012, -0.9], [-0.012, -0.06]);
  pen.line(look.pale, 0.012, [0.014, -0.9], [0.014, -0.06]);
  pen.line(line, 0.03, [-0.06, -0.13], [0.06, -0.13]);
  pen.facet(dark, [-0.03, -0.08], [0.03, -0.08], [0.014, 0.03], [-0.014, 0.03]);
}

/** Bow, one unit long, from the hand to the right */
const bowOf = (pen: Pen, { look, line, wood }: Band, length = 0.5) => {
  pen.line(line, 0.032, [-0.05, 0], [length, -0.02]);
  pen.line(wood, 0.016, [-0.05, 0], [length, -0.02]);
  pen.line(look.pale, 0.012, [-0.02, 0.028], [length, 0.012]);
};

/** The mouthpiece is at the origin, the bell to the right */
function trumpet(pen: Pen, { brass, line }: Band) {
  pen.line(line, 0.05, [0, 0], [0.42, 0]);
  pen.line(brass, 0.028, [0, 0], [0.42, 0]);
  pen.stroke(line, 0.046, (c) => c.roundRect(0.11, 0, 0.2, 0.1, 0.05));
  pen.stroke(brass, 0.024, (c) => c.roundRect(0.11, 0, 0.2, 0.1, 0.05));
  for (const x of [0.17, 0.21, 0.25]) pen.line(line, 0.022, [x, -0.04], [x, 0.08]);
  pen.form(brass, (c) => {
    c.moveTo(0.36, -0.02);
    c.quadraticCurveTo(0.47, -0.02, 0.52, -0.1);
    c.quadraticCurveTo(0.55, 0, 0.52, 0.1);
    c.quadraticCurveTo(0.47, 0.02, 0.36, 0.02);
    c.closePath();
  }, 0.016);
}

function frenchHorn(pen: Pen, { brass, line, look }: Band) {
  pen.form(brass, (c) => {
    c.moveTo(0.02, 0.1);
    c.quadraticCurveTo(-0.16, 0.16, -0.22, 0.34);
    c.quadraticCurveTo(-0.02, 0.42, 0.14, 0.3);
    c.quadraticCurveTo(0.1, 0.18, 0.12, 0.1);
    c.closePath();
  }, 0.018);
  pen.arc(line, 0.075, 0.1, 0.02, 0.14, 0, TAU);
  pen.arc(brass, 0.045, 0.1, 0.02, 0.14, 0, TAU);
  pen.arc(light(look, brass, 0.5), 0.012, 0.1, 0.02, 0.145, 3.4, 5);
  pen.arc(line, 0.03, 0.1, 0.02, 0.07, 0, TAU);
  pen.curve(line, 0.036, [[0.2, -0.08], [0.1, -0.16], [0, -0.1]]);
}

function tuba(pen: Pen, { brass, line, look }: Band) {
  pen.form(brass, (c) => {
    c.moveTo(0.06, 0.1);
    c.quadraticCurveTo(0.14, -0.3, 0.02, -0.46);
    c.quadraticCurveTo(0.2, -0.54, 0.42, -0.46);
    c.quadraticCurveTo(0.3, -0.3, 0.32, 0.1);
    c.closePath();
  }, 0.02);
  pen.ball(brass, 0.19, 0.12, 0.17, 0.2, 0, 0.02);
  pen.ball(pen.look.ink, 0.22, -0.47, 0.18, 0.035, -0.02, 0.014);
  pen.stroke(line, 0.02, (c) => c.ellipse(0.19, 0.12, 0.09, 0.12, 0, 0, TAU));
  pen.curve(line, 0.05, [[0.06, 0.08], [-0.02, 0], [0, -0.12]]);
  pen.curve(brass, 0.028, [[0.06, 0.08], [-0.02, 0], [0, -0.12]]);
  pen.line(light(look, brass, 0.55), 0.022, [0.15, -0.34], [0.14, 0]);
}

/** A tube with keys, mouthpiece at the origin, hanging down to the right */
const pipe = (pen: Pen, { look, line, steel }: Band, color: string, length: number, turn: number, bell = true) => pen.at(0, 0, 1, (p) => {
  p.box(color, 0, -0.024, length, 0.048, 0.015, 0.014);
  if (bell) p.poly(color, [[length - 0.03, -0.024], [length + 0.08, -0.06], [length + 0.08, 0.06], [length - 0.03, 0.024]], 0.014);
  if (p.pixel > 40) for (let x = 0.1; x < length - 0.05; x += 0.06) p.disc(x > 0.3 ? steel : light(look, line, 0.6), x, 0, 0.014);
}, turn);

/** Kettle drum on its feet, one unit wide */
function kettle(pen: Pen, { look, line, brass, skinDrum }: Band) {
  for (const x of [-0.26, 0.26]) pen.line(line, 0.045, [x, -0.3], [x * 1.3, 0]);
  pen.form(brass, (c) => {
    c.moveTo(-0.46, -0.52);
    c.bezierCurveTo(-0.46, -0.02, 0.46, -0.02, 0.46, -0.52);
    c.closePath();
  });
  pen.stroke(light(look, brass, 0.55), 0.03, (c) => {
    c.moveTo(-0.36, -0.42);
    c.quadraticCurveTo(-0.32, -0.26, -0.18, -0.2);
  });
  pen.ball(skinDrum, 0, -0.54, 0.48, 0.13);
  for (const x of [-0.4, -0.14, 0.14, 0.4]) pen.line(line, 0.024, [x, -0.45 + (0.4 - Math.abs(x)) * 0.12], [x, -0.34 + (0.4 - Math.abs(x)) * 0.12]);
}

function harp(pen: Pen, { look, line, brass, wood }: Band) {
  for (let i = 0; i < 8; i++) pen.line(i % 3 ? look.pale : brass, 0.01, [-0.2 + i * 0.062, -0.94 + Math.sin(i * 0.5) * 0.06], [-0.2 + i * 0.05, -0.86 + i * 0.1]);
  pen.limb(wood, [[-0.24, -0.96], [-0.26, -0.5], [-0.2, -0.08]], [0.035, 0.03, 0.04]);
  pen.limb(brass, [[-0.24, -0.98], [-0.05, -0.86], [0.12, -0.96], [0.3, -0.86]], [0.055, 0.035, 0.035, 0.04]);
  pen.limb(wood, [[0.3, -0.88], [0.14, -0.45], [-0.16, -0.06]], [0.03, 0.045, 0.07]);
  pen.box(wood, -0.28, -0.08, 0.28, 0.08, 0.02);
  pen.arc(line, 0.02, -0.24, -0.98, 0.03, 0, 5);
}

const triangleOf = (pen: Pen, { line, steel }: Band, x: number, y: number, r: number) => {
  pen.line(line, 0.012, [x, y - r * 1.5], [x, y - r]);
  for (const [color, w] of [[line, 0.05], [steel, 0.026]] as const) pen.line(color, w, [x + r * 0.16, y - r * 0.8], [x - r * 0.95, y + r * 0.6], [x + r * 0.95, y + r * 0.6], [x + r * 0.1, y - r * 0.95]);
};

// ── Riders. They sit or stand on the music at y = 0. ─────────

interface Rider {
  /** Room it needs along the swirl */
  wide: number;
  draw: (pen: Pen, band: Band, wears: readonly Wear[]) => void;
}

const SITS = { hip: [-0.06, -0.09], neck: [-0.05, -0.41], feet: [[0.26, 0.16], [0.3, 0.2]], legs: [-1, -1] } as const;
const sits = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ ...SITS, hands, ...more });
const stands = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.45], neck: [0.01, -0.77], hands, feet: [[-0.09, 0], [0.09, 0]], ...more });

/** A small bird that sings */
const songbird = (pen: Pen, body: string, wing: string, beak: string, up: number) => {
  const { look } = pen;
  pen.blob(body, [[-0.5, -0.02], [-0.3, -0.14], [0.02, -0.24], [0.26, -0.2], [0.34, -0.02], [0.14, 0.14], [-0.14, 0.12]]);
  pen.poly(beak, [[0.33, -0.14], [0.52, -0.2], [0.35, -0.06]], 0.02);
  pen.poly(beak, [[0.33, -0.05], [0.47, 0.0], [0.32, 0.02]], 0.02);
  pen.disc(look.ink, 0.2, -0.1, 0.034);
  pen.blob(wing, up > 0 ? [[-0.2, -0.08], [-0.34, -0.44], [-0.24, -0.6], [0.02, -0.34], [0.1, -0.08]] : [[-0.2, 0], [-0.4, 0.3], [-0.22, 0.42], [0.02, 0.2], [0.12, 0]]);
};

const RIDERS: readonly Rider[] = [
  { // A violinist with crossed eyes shut
    wide: 0.6,
    draw: (pen, band, [wear]) => drawPerson(pen, wear, sits([[0.3, -0.42], [0.2, -0.5]], { mood: 'shut', nod: 0.18 }), {
      held: [(p) => p.at(-0.26, 0.04, 0.42, (v) => fiddle(v, band), 1.5), (p) => p.at(0, 0, 1, (b) => bowOf(b, band, 0.34), -2.1)],
    }),
  },
  { // Two kettle drums and a drummer who enjoys it
    wide: 1.15,
    draw: (pen, band, [wear]) => {
      drawPerson(pen, wear, stands([[-0.3, -0.92], [0.26, -0.98]], { face: 0, mood: 'laugh', arms: [1, -1] }), {
        held: [0, 1].map((i) => (p: Pen) => {
          p.line(band.line, 0.03, [0, 0], [i ? 0.12 : -0.1, -0.2]);
          p.ball(band.look.pale, i ? 0.12 : -0.1, -0.2, 0.05);
        }) as unknown as Extras['held'],
      });
      for (const s of [-1, 1]) pen.at(s * 0.3, 0.06, 0.62, (p) => kettle(p, band), s * 0.06);
    },
  },
  { // The whole wind section on one curve
    wide: 1.5,
    draw: (pen, band, wears) => {
      const blow = (hands: Pose['hands'], play: (p: Pen) => void, i: number, x: number) => pen.at(x, 0, 0.94, (p) => {
        drawPerson(p, wears[i % wears.length], sits(hands, { mood: 'puff' }));
        p.at(0.07, -0.47, 1, play);
      });
      blow([[0.24, -0.34], [0.18, -0.38]], (p) => pipe(p, band, band.dark, 0.32, 0.72), 0, -0.62);
      blow([[0.26, -0.48], [0.2, -0.46]], (p) => trumpet(p, band), 1, -0.06);
      blow([[0.22, -0.36], [0.2, -0.32]], (p) => frenchHorn(p, band), 2, 0.58);
    },
  },
  { // A cello, held like a dance partner
    wide: 0.8,
    draw: (pen, band, [wear]) => {
      pen.at(0.22, 0.06, 1.02, (p) => fiddle(p, band), -0.2);
      drawPerson(pen, wear, sits([[0.1, -0.66], [0.26, -0.24]], { hip: [-0.12, -0.14], neck: [-0.08, -0.46], feet: [[0.04, 0.18], [0.36, 0.1]], mood: 'shut', nod: -0.14 }), {
        held: [null, (p) => p.at(0, 0, 1, (b) => bowOf(b, band, 0.46), -0.16)],
      });
    },
  },
  { // A cat with cymbals
    wide: 0.62,
    draw: (pen, band) => {
      const fur = near(band.look, 30, 0.62);
      pen.at(0, 0, 0.62, (p) => {
        drawCat(p, fur, band.line, 'sit');
        for (const s of [-1, 1]) {
          p.limb(fur, [[0.1 + s * 0.08, -0.5], [0.12 + s * 0.3, -0.5], [0.12 + s * 0.42, -0.62]], [0.075, 0.06, 0.06]);
          p.ball(band.brass, 0.12 + s * 0.5, -0.66, 0.09, 0.3, s * 0.3);
          p.disc(band.line, 0.12 + s * 0.52, -0.66, 0.03, 0.07, s * 0.3);
        }
      });
    },
  },
  { // Harp
    wide: 0.85,
    draw: (pen, band, [wear]) => {
      drawPerson(pen, wear, sits([[0.24, -0.5], [0.2, -0.34]], { mood: 'smile', nod: 0.1 }));
      pen.at(0.32, 0.06, 0.86, (p) => harp(p, band), -0.12, true);
      pen.limb(wear.skin, [[0.16, -0.4], [0.3, -0.42]], [0.026, 0.022]);
    },
  },
  { // Tuba with a nest in it
    wide: 0.7,
    draw: (pen, band, [wear]) => {
      drawPerson(pen, wear, sits([[0.3, -0.18], [0.24, -0.3]], { mood: 'puff' }));
      pen.at(0.1, -0.3, 0.86, (p) => tuba(p, band));
      pen.limb(wear.top, [[-0.04, -0.34], [0.08, -0.22], [0.24, -0.26]], [0.045, 0.036, 0.03]);
      pen.ball(wear.skin, 0.25, -0.26, 0.03);
      pen.at(0.29, -0.76, 0.24, (p) => songbird(p, near(band.look, 205, 0.6), near(band.look, 205, 0.4), band.brass, 1));
    },
  },
  { // A piano that has come along with its player
    wide: 1.2,
    draw: (pen, band, [wear]) => {
      const { look, line } = band;
      const coat = lerpColor(look.ink, look.pale, look.night ? 0.24 : 0.08);
      for (const x of [0.02, 0.56]) pen.limb(coat, [[x, -0.24], [x + 0.02, 0.02]], [0.03, 0.02]);
      pen.poly(coat, [[0.06, -0.42], [0.2, -0.86], [0.74, -0.74], [0.64, -0.42]]);
      pen.line(line, 0.02, [0.56, -0.4], [0.5, -0.66]);
      pen.box(band.wood, -0.06, -0.4, 0.74, 0.17, [0.02, 0.1, 0.03, 0.02]);
      pen.flat(coat, -0.06, -0.4, 0.74, 0.05);
      pen.box(look.pale, -0.14, -0.33, 0.13, 0.05, 0.01, 0.014);
      for (const x of [-0.11, -0.07, -0.03]) pen.line(line, 0.016, [x, -0.33], [x, -0.3]);
      pen.box(band.colors[0], -0.52, -0.1, 0.26, 0.1, 0.03);
      drawPerson(pen, wear, { hip: [-0.38, -0.15], neck: [-0.36, -0.47], hands: [[-0.1, -0.42], [-0.08, -0.34]], feet: [[-0.1, 0.02], [-0.04, 0.02]], legs: [-1, -1], mood: 'laugh' });
    },
  },
  { // A violin that flies on its own
    wide: 0.6,
    draw: (pen, band) => pen.at(0, -0.3, 0.72, (p) => {
      for (const s of [-1, 1]) for (const k of [0, 1, 2]) p.blob(k % 2 ? band.look.pale : light(band.look, band.colors[1 % band.colors.length], 0.5), [[s * 0.08, -0.26], [s * (0.42 - k * 0.08), -0.56 + k * 0.16], [s * (0.62 - k * 0.12), -0.46 + k * 0.18], [s * 0.3, -0.18 + k * 0.03]]);
      fiddle(p, band);
    }, 0.5),
  },
  { // Accordion as long as a caterpillar
    wide: 1,
    draw: (pen, band, [wear]) => {
      drawPerson(pen, wear, sits([[-0.1, -0.24], [0.44, -0.3]], { face: 1, mood: 'laugh', hip: [-0.12, -0.09], neck: [-0.13, -0.41] }));
      const red = near(band.look, 4, 0.46);
      const folds: Dot[] = Array.from({ length: 9 }, (_, i): Dot => [0.02 + i * 0.05, -0.44 - Math.sin((i / 8) * Math.PI) * 0.06 + (i % 2) * 0.014]);
      pen.poly(red, [...folds, ...folds.map(([x, y]): Dot => [x, y + 0.24]).reverse()]);
      for (const [x, y] of folds) pen.line(band.line, 0.012, [x, y], [x, y + 0.24]);
      for (const x of [-0.06, 0.42]) pen.box(band.look.pale, x, -0.46, 0.09, 0.27, 0.02);
      for (let i = 0; i < 4; i++) pen.line(band.line, 0.014, [0.43, -0.41 + i * 0.05], [0.47, -0.41 + i * 0.05]);
      pen.ball(wear.skin, 0.5, -0.32, 0.034);
    },
  },
];

/** Waits for the one moment */
const triangleWaits: Rider = {
  wide: 0.5,
  draw: (pen, band, [wear]) => drawPerson(pen, { ...wear, child: false }, sits([[0.24, -0.56], [0.22, -0.3]], { mood: 'smile', nod: -0.1 }), {
    held: [(p) => triangleOf(p, band, 0.02, 0.17, 0.1), (p) => {
      p.line(band.line, 0.026, [0, 0], [0.1, -0.12]);
      p.line(band.steel, 0.012, [0, 0], [0.1, -0.12]);
    }],
  }),
};

// ── Conductors. They stand at y = 0 and look to the right. ─────────

interface Conductor {
  /** The hand with the baton, and where the baton points */
  hand: Dot;
  aim: number;
  size?: number;
  draw: (pen: Pen, band: Band, wear: Wear, baton: (pen: Pen) => void, flutter: number) => void;
}

/** The two tails of the coat fly out behind */
const tails = (pen: Pen, coat: string, flutter: number, side = -1) => {
  const { look } = pen;
  for (const k of [1, 0]) pen.form(k ? deep(look, coat, 0.35) : coat, (c) => {
    const [out, drop] = [0.2 + flutter * (0.2 + k * 0.06), 0.62 - flutter * (0.24 + k * 0.1)];
    c.moveTo(-side * 0.05, 0.16);
    c.lineTo(side * 0.07, 0.14);
    c.bezierCurveTo(side * 0.12, 0.34, side * out * 0.7, drop - 0.16, side * (out + 0.06), drop - 0.05);
    c.quadraticCurveTo(side * out, drop + 0.03, side * (out - 0.1), drop + 0.05);
    c.bezierCurveTo(side * 0.12, 0.52, -side * 0.02, 0.44, -side * 0.05, 0.36);
    c.closePath();
  });
};
/** White shirt, collar and a bow tie, seen from the side */
const shirt = (pen: Pen, tie: string) => {
  pen.poly(pen.look.pale, [[0.02, 0.0], [0.076, 0.05], [0.074, 0.24], [0.03, 0.16]], 0.008);
  pen.poly(tie, [[0.05, 0.03], [0.0, 0.0], [0.0, 0.066]], 0.008);
  pen.poly(tie, [[0.05, 0.03], [0.1, 0.0], [0.1, 0.066]], 0.008);
};
const frontShirt = (pen: Pen, tie: string) => {
  pen.poly(pen.look.pale, [[-0.045, 0.0], [0.045, 0.0], [0, 0.2]], 0.008);
  for (const s of [-1, 1]) pen.poly(tie, [[0, 0.035], [s * 0.056, 0.005], [s * 0.056, 0.068]], 0.008);
};

const leads = (pose: Pose, change: Partial<Wear> = {}, aim = -0.9, size = 1): Conductor => ({
  hand: pose.hands[1],
  aim,
  size,
  draw: (pen, band, wear, baton, flutter) => {
    const suit = { ...wear, ...change };
    const front = pose.face === 0;
    drawPerson(pen, suit, pose, {
      back: change.legs === 'skirt' ? undefined : (p) => {
        tails(p, suit.top, flutter);
        if (front) tails(p, suit.top, flutter, 1);
      },
      chest: change.legs === 'skirt' ? undefined : (p) => (front ? frontShirt : shirt)(p, suit.trim),
      held: [null, baton],
    });
    if (change.legs === 'skirt') return;
    pen.disc(band.look.pale, pose.hands[1][0], pose.hands[1][1] + 0.034, 0.02);
  },
});

const CONDUCTORS: readonly Conductor[] = [
  leads({ hip: [-0.03, -0.42], neck: [0.05, -0.74], hands: [[-0.24, -0.92], [0.37, -0.86]], feet: [[-0.28, -0.02], [0.2, 0]], mood: 'laugh', nod: -0.1 }, { style: 0, hat: 'none' }),
  leads({ hip: [0, -0.5], neck: [0.02, -0.82], hands: [[-0.29, -0.92], [0.32, -0.97]], feet: [[-0.04, -0.03], [0.07, -0.03]], point: true, mood: 'shut', nod: -0.16 }, { style: 6 }, -0.7),
  { // A small girl on a box
    hand: [0.2, -1.14],
    aim: -0.8,
    draw: (pen, band, wear, baton) => {
      pen.box(band.wood, -0.26, -0.3, 0.52, 0.3, 0.015);
      for (const y of [-0.2, -0.1]) pen.line(deep(band.look, band.wood, 0.4), 0.014, [-0.25, y], [0.25, y]);
      pen.at(0, -0.3, 0.8, (p) => drawPerson(p, { ...wear, child: true, legs: 'skirt', style: 5, hat: 'bow', build: 1, low: wear.trim, trim: wear.top }, { hip: [0, -0.44], neck: [0.01, -0.74], hands: [[-0.26, -0.98], [0.25, -1.05]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh', arms: [1, -1] }, { held: [null, (q) => q.at(0, 0, 1.25, baton)] }));
    },
  },
  leads({ hip: [0.02, -0.66], neck: [0.06, -0.97], hands: [[-0.26, -1.1], [0.38, -1.08]], feet: [[-0.26, -0.34], [0.2, -0.24]], mood: 'laugh', nod: 0.1 }, { style: 7 }, -0.6),
  { // A heron in a waistcoat
    hand: [0.36, -0.94],
    aim: -0.75,
    draw: (pen, band, wear, baton, flutter) => {
      const { look, line } = band;
      const grey = lerpColor(look.ink, look.pale, look.night ? 0.66 : 0.6);
      const white = lerpColor(grey, look.pale, 0.75);
      const leg = near(look, 38, 0.6);
      for (const [a, b, c] of [[[-0.04, -0.46], [-0.1, -0.24], [-0.04, -0.01]], [[0.05, -0.46], [0.16, -0.3], [0.08, -0.18]]] as Dot[][]) {
        pen.curve(line, 0.04, [a, b, c]);
        pen.curve(leg, 0.022, [a, b, c]);
      }
      for (const x of [0, 0.05, 0.1]) pen.line(leg, 0.02, [-0.04, -0.01], [x, 0.01]);
      for (const k of [0, 1, 2]) pen.limb(k % 2 ? grey : deep(look, grey, 0.4), [[-0.1, -0.52], [-0.3 - flutter * 0.1, -0.36 - k * 0.06 * flutter], [-0.5 - flutter * 0.08, -0.26 - k * 0.12]], [0.06, 0.05, 0.012]);
      pen.limb(white, [[0.08, -0.74], [0.2, -0.92], [0.02, -1.08], [0.08, -1.24]], [0.07, 0.045, 0.036, 0.04]);
      const body: Dot[] = [[-0.22, -0.5], [-0.18, -0.68], [0, -0.82], [0.14, -0.78], [0.2, -0.6], [0.1, -0.44], [-0.08, -0.42]];
      pen.blob(grey, body);
      pen.clip((c) => traceSmooth(c, body), () => {
        pen.facet(wear.top, [0.0, -0.9], [0.3, -0.8], [0.3, -0.42], [0.02, -0.42], [-0.04, -0.6]);
        for (const y of [-0.7, -0.6, -0.5]) pen.disc(band.brass, 0.14, y, 0.016);
      });
      pen.poly(near(look, 40, 0.62), [[0.12, -1.29], [0.46, -1.24], [0.12, -1.2]], 0.014);
      pen.ball(white, 0.07, -1.25, 0.075, 0.062);
      pen.limb(line, [[0.08, -1.3], [-0.06, -1.29], [-0.2, -1.2]], [0.026, 0.022, 0.006], 0);
      pen.disc(look.ink, 0.09, -1.255, 0.014);
      for (const s of [-1, 1]) pen.poly(wear.trim, [[0.14, -0.84], [0.14 + s * 0.08, -0.885], [0.14 + s * 0.08, -0.795]], 0.012);
      // Wing as an arm
      pen.limb(deep(look, grey, 0.2), [[-0.02, -0.72], [0.12, -0.66], [0.26, -0.8], [0.36, -0.94]], [0.05, 0.075, 0.06, 0.024]);
      for (const k of [0, 1, 2]) pen.limb(deep(look, grey, 0.42), [[0.1 + k * 0.07, -0.64 - k * 0.06], [0.16 + k * 0.08, -0.52 - k * 0.08]], [0.032, 0.008], 0.012);
      pen.at(0.36, -0.94, 1, baton);
    },
  },
  leads({ hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.36, -0.86], [0.34, -0.98]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'open', arms: [1, -1] }, { legs: 'skirt', style: 2, sleeve: 0.45, build: 1.3, cloth: 2, hat: 'none' }, -0.7, 1.04),
  { // A bear who has practised a lot
    hand: [0.34, -1.0],
    aim: -0.8,
    draw: (pen, band, wear, baton) => {
      const { look } = band;
      const fur = lerpColor(near(look, 26, 0.36), look.ink, look.night ? 0 : 0.15);
      const snout = lerpColor(fur, look.pale, 0.5);
      for (const s of [-1, 1]) pen.limb(fur, [[s * 0.12, -0.3], [s * 0.14, -0.05]], [0.12, 0.09]);
      pen.limb(fur, [[-0.2, -0.72], [-0.38, -0.76], [-0.42, -0.98]], [0.09, 0.075, 0.07]);
      const body: Dot[] = [[0, -0.84], [0.22, -0.76], [0.3, -0.44], [0.24, -0.14], [0, -0.08], [-0.24, -0.14], [-0.3, -0.44], [-0.22, -0.76]];
      pen.blob(wear.top, body);
      pen.clip((c) => traceSmooth(c, body), () => {
        pen.facet(look.pale, [-0.1, -0.86], [0.1, -0.86], [0.02, -0.4], [-0.02, -0.4]);
        for (const y of [-0.34, -0.24]) pen.disc(band.brass, 0, y, 0.02);
      });
      for (const s of [-1, 1]) pen.poly(wear.trim, [[0, -0.76], [s * 0.1, -0.82], [s * 0.1, -0.7]], 0.014);
      for (const s of [-1, 1]) {
        pen.ball(fur, s * 0.15, -1.17, 0.07);
        pen.disc(snout, s * 0.15, -1.17, 0.035);
      }
      pen.ball(fur, 0, -0.99, 0.21, 0.19);
      pen.ball(snout, 0.02, -0.93, 0.1, 0.075, 0, 0.012);
      pen.disc(look.ink, 0.02, -0.965, 0.034, 0.024);
      pen.arc(look.ink, 0.014, 0.02, -0.945, 0.04, 0.3, 2.8);
      for (const s of [-1, 1]) pen.arc(distinct(fur, [look.ink, look.pale], 90), 0.018, s * 0.09, -1.01, 0.03, Math.PI, TAU);
      pen.limb(fur, [[0.2, -0.72], [0.36, -0.76], [0.34, -1.0]], [0.09, 0.075, 0.07]);
      pen.at(0.34, -1.0, 1, baton);
    },
  },
  leads({ hip: [-0.1, -0.36], neck: [0.05, -0.64], hands: [[0.3, -0.5], [0.36, -0.76]], feet: [[-0.2, 0], [0.12, 0]], mood: 'smile', nod: 0.1 }, { style: 2, hat: 'none' }, -0.35),
  leads({ hip: [0.06, -0.45], neck: [-0.05, -0.76], hands: [[-0.34, -0.62], [0.27, -0.86]], feet: [[-0.12, 0], [0.16, 0]], mood: 'open', nod: -0.2 }, { hat: 'turban', style: 6 }, -1),
];

// ── The music ─────────

interface Strand {
  spots: [number, number, number][];
  /** Where its curl is */
  hub: Dot;
}
interface Flow {
  strands: Strand[];
  /** A place on the upper edge, from the tip (0) to the end (1), and the slope there */
  edge: (t: number) => { x: number; y: number; turn: number; wide: number };
}

/** Bends as a line that gets wider and at the end comes apart into curls */
function flowOf(spine: readonly Dot[], wide: number, count: number, curl: number, wave: number): Flow {
  const raw = sampleLimb(spine, [1], 16);
  const lengths = [0];
  for (let i = 1; i < raw.length; i++) lengths.push(lengths[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]));
  const total = lengths[lengths.length - 1];
  const middle = raw.map(([x, y], i) => {
    const [a, b] = [raw[Math.max(0, i - 1)], raw[Math.min(raw.length - 1, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const t = lengths[i] / total;
    const off = Math.sin(t * TAU * 1.7) * wave * t * (1 - t * 0.4);
    return { x: x - Math.sin(turn) * off, y: y + Math.cos(turn) * off, t, w: wide * (0.03 + 0.97 * Math.min(1, t * 1.5) ** 1.25) };
  });
  const steps = middle.map((spot, i) => {
    const [a, b] = [middle[Math.max(0, i - 1)], middle[Math.min(middle.length - 1, i + 1)]];
    return { ...spot, turn: Math.atan2(b.y - a.y, b.x - a.x) };
  });
  const strands = Array.from({ length: count }, (_, k): Strand => {
    const across = ((k + 0.5) / count) * 2 - 1;
    // The outer ones leave first, upwards or downwards
    const leaves = 1 - Math.abs(across) * 0.34 - (across > 0 ? 0.06 : 0);
    const spots: [number, number, number][] = [];
    let last = steps[0];
    for (const step of steps) {
      if (step.t > leaves) break;
      spots.push([step.x - Math.sin(step.turn) * across * step.w, step.y + Math.cos(step.turn) * across * step.w, step.w / count]);
      last = step;
    }
    let [x, y, half] = spots[spots.length - 1];
    let heading = last.turn;
    const side = across > 0.01 ? 1 : -1;
    const turns = TAU * (0.85 + curl * 0.75);
    const [open, tight] = [wide * (0.95 + 0.5 * (1 - Math.abs(across))) * (1.25 - curl * 0.25), wide * 0.2];
    let done = 0;
    while (done < turns) {
      const r = mix(open, tight, Math.sqrt(done / turns));
      const step = 0.17;
      heading += side * step;
      x += Math.cos(heading) * r * step;
      y += Math.sin(heading) * r * step;
      done += step;
      spots.push([x, y, half * mix(1, 0.62, done / turns)]);
    }
    return { spots, hub: [x, y] };
  });
  return {
    strands,
    edge: (t) => {
      const step = steps[Math.max(0, Math.min(steps.length - 1, steps.findIndex((s) => s.t >= t)))];
      // The upper edge is on the left of the direction, unless the line runs back
      const up = Math.cos(step.turn) >= 0 ? -1 : 1;
      return { x: step.x - Math.sin(step.turn) * up * step.w, y: step.y + Math.cos(step.turn) * up * step.w, turn: up < 0 ? step.turn : step.turn + Math.PI, wide: step.w };
    },
  };
}

function drawStrand(pen: Pen, { spots, hub }: Strand, color: string, beads: number, shift: number) {
  const { look } = pen;
  const points = spots.map(([x, y]): Dot => [x, y]);
  const widths = spots.map(([, , w]) => w);
  const { ctx } = pen;
  const outline = (more: number) => {
    ctx.beginPath();
    const turnAt = (i: number) => {
      const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    };
    for (let i = 0; i < points.length; i++) ctx.lineTo(points[i][0] + Math.sin(turnAt(i)) * (widths[i] + more), points[i][1] - Math.cos(turnAt(i)) * (widths[i] + more));
    for (let i = points.length - 1; i >= 0; i--) ctx.lineTo(points[i][0] - Math.sin(turnAt(i)) * (widths[i] + more), points[i][1] + Math.cos(turnAt(i)) * (widths[i] + more));
    ctx.closePath();
    ctx.fill();
  };
  ctx.fillStyle = deep(look, color, 0.72);
  outline(Math.max(0.007, 0.6 / pen.pixel));
  ctx.fillStyle = color;
  outline(0);
  const half = widths[widths.length - 1];
  pen.ball(color, hub[0], hub[1], half * 2.1);
  pen.disc(lerpColor(color, look.pale, 0.6), hub[0] - half * 0.5, hub[1] - half * 0.6, half * 0.6);
  // Round heads travel along
  const tone = distinct(color, [look.pale, look.ink], 90);
  for (let i = 0; i < beads; i++) {
    const at = Math.floor(((i + shift) / beads) * spots.length * 0.94);
    const [x, y, w] = spots[at];
    if (w * pen.pixel > 3) pen.disc(tone, x, y, w * 0.56, w * 0.42, -0.4);
  }
}

/** From the tip of the baton; the longest is about 2.4 long */
const SPINES: readonly (readonly Dot[])[] = [
  [[0, 0], [0.3, -0.22], [0.72, -0.2], [1.15, 0.12], [1.6, 0.2], [2.02, -0.02]],
  [[0, 0], [0.16, -0.36], [0.6, -0.58], [1.1, -0.42], [1.45, -0.02], [1.9, 0.12]],
  [[0, 0], [0.3, 0.12], [0.75, 0.3], [1.25, 0.24], [1.62, -0.1], [1.95, -0.36]],
  [[0, 0], [0.34, -0.3], [0.85, -0.42], [1.3, -0.2], [1.72, -0.12], [2.1, -0.36]],
];

// scheme-mode: semantic — bg for the hall, foregrounds for the music, coats and instruments
export const conductorBatonSwirls: PatternGenerator = {
  name: 'conductor-baton-swirls',
  displayName: 'Conductor Baton Swirls',
  description:
    'Conductors in flying tailcoats, a small girl on a box and a heron let the music stream out of their batons: striped swirls carry fiddlers, kettle drums, a wind section and birds, while the triangle player waits.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const swirlSize = getParam(options, paramDefs, 'swirlSize');
    const tempo = getParam(options, paramDefs, 'tempo');
    const players = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 62);
    const [slideX, slideY, firstLead, firstSpine, firstRider, firstHue, leadStep, riderStep] = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const airAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.0, 1.72];
    const [offX, offY] = [(slideX - 0.5) * across, 0.62 + (slideY - 0.5) * 0.4];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = look.single
      ? [0.24, 0.5, 0.72, 0.38, 0.62].map((level) => toned(look, look.brights[0], night ? 1 - level * 0.7 : level))
      : look.brights.map((color, i) => toned(look, color, (night ? 0.6 : 0.5) + [0, -0.1, 0.09][i % 3]));
    const band: Band = {
      look,
      line,
      wood: lerpColor(near(look, 24, 0.46), near(look, 34, 0.5), 0.4),
      dark: lerpColor(ink, pale, night ? 0.34 : 0.12),
      brass: near(look, 45, 0.74),
      steel: lerpColor(ink, pale, 0.78),
      skinDrum: lerpColor(pale, near(look, 40, 0.8), 0.15),
      colors,
    };
    const coatTones = [lerpColor(ink, pale, night ? 0.3 : 0.06), lerpColor(ink, colors[wrap(1, colors.length)], 0.4), lerpColor(ink, colors[0], 0.4)];
    // The hall: soft rings of light
    const hue = colors[Math.floor(firstHue * colors.length)];
    for (let i = 8; i > 0; i--) pen.disc(lerpColor(bg, hue, (i % 2 ? 0.05 : 0.11) * (night ? 1.3 : 1)), offX * 0.6, offY + 0.8, i * 0.72);
    for (let j = Math.floor(-halfY / 0.5) - 1; j * 0.5 < halfY + 0.5; j++) for (let i = Math.floor(-halfX / 0.5) - 1; i * 0.5 < halfX + 0.5; i++) {
      const [dx, dy, there, size, tone] = rolls(airAt(j, i), 5);
      if (there < 0.3) pen.disc(lerpColor(bg, colors[Math.floor(tone * colors.length)], 0.6), (i + dx) * 0.5, (j + dy) * 0.5, 0.018 + size * 0.022, 0.014 + size * 0.016, -0.4);
    }

    const stride = pick([1, 2, 4, 5], leadStep);
    const riderStride = pick([1, 3, 7, 9], riderStep);
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const mirror = wrap(row + Math.round(slideY * 3), 2) === 1;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across) + 1; col++) {
        const [tint, there, there2, sway, jitter, flap] = rolls(cellAt(row, col), 6);
        const serial = col + row * 4;
        const lead = CONDUCTORS[wrap(serial * stride + Math.floor(firstLead * CONDUCTORS.length), CONDUCTORS.length)];
        const spine = SPINES[wrap(serial + Math.floor(firstSpine * SPINES.length), SPINES.length)];
        const wears = [0, 1, 2, 3, 4].map((i) => wearOf(look, wearAt(row, col, i), bg, colors));
        const coat = pick(coatTones, tint);
        const own = wears[0];
        const suit: Wear = { ...own, top: distinct(own.skin, [coat, ...coatTones, pale], 70), low: distinct(own.skin, [coat, pale], 60), cloth: 0, legs: 'trousers', sleeve: 0.95, hair: own.style === 6 || jitter < 0.4 ? lerpColor(ink, pale, 0.86) : own.hair, trim: distinct(coat, [colors[wrap(serial, colors.length)], pale], 90) };
        suit.shoe = distinct(bg, [suit.low, ink, pale], 60);
        const x = shift + col * across + (jitter - 0.5) * 0.12 + (mirror ? 1.02 : -1.02);
        pen.at(x, ground + (sway - 0.5) * 0.14, 1, (cell) => {
          const size = lead.size ?? 1;
          const tip: Dot = [lead.hand[0] * size + Math.cos(lead.aim) * 0.2, lead.hand[1] * size + Math.sin(lead.aim) * 0.2 - 0.12];
          const flow = flowOf(spine.map(([a, b]): Dot => [a * mix(0.9, 1.04, (swirlSize - 0.75) / 0.5), b * swirlSize]), 0.25 * swirlSize, 5, tempo, 0.04 + tempo * 0.2);
          // Podium
          const cloth = colors[wrap(serial + 2, colors.length)];
          cell.disc(withAlpha(ink, 0.18), 0, 0.03, 0.5, 0.07);
          cell.box(deep(look, cloth, 0.25), -0.36, -0.06, 0.72, 0.11, 0.02);
          cell.box(cloth, -0.3, -0.12, 0.6, 0.09, 0.02);
          for (let i = 0; i < 6; i++) cell.disc(band.brass, -0.3 + i * 0.12, -0.006, 0.014);

          pen.ctx.save();
          cell.at(...tip, 1, (music) => {
            const order = [0, 4, 1, 3, 2];
            for (const k of order) drawStrand(music, flow.strands[k], colors[wrap(k + serial + Math.floor(firstHue * 7), colors.length)], 7 + Math.round(tempo * 6), (tint + k * 0.37) % 1);
            // Birds fly with it
            const bird = (px: number, py: number, s: number, k: number) => music.at(px, py, s, (p) => songbird(p, colors[wrap(serial + k + 1, colors.length)], pale, band.brass, (k + Math.floor(flap * 2)) % 2 ? 1 : -1), -0.2);
            for (const [k, strand] of [[0, flow.strands[4]], [1, flow.strands[1]]] as const) if (there2 + k * 0.4 < players) bird(strand.hub[0] + 0.3, strand.hub[1] - 0.12 + k * 0.1, 0.2 + k * 0.05, k);
            const ride = (rider: Rider, t: number, s: number, of: readonly Wear[]) => {
              const spot = flow.edge(t);
              music.at(spot.x, spot.y + 0.01, s, (p) => rider.draw(p, band, of), Math.max(-0.5, Math.min(0.5, spot.turn * 0.7)), mirror && rider === RIDERS[2]);
            };
            const riders = RIDERS.length;
            const main = RIDERS[wrap(serial * riderStride + Math.floor(firstRider * riders), riders)];
            const second = RIDERS[wrap(serial * riderStride + Math.floor(firstRider * riders) + 5, riders)];
            const large = 0.7;
            const alone = main.wide > 1;
            if (there < players) ride(main, alone ? 0.5 : 0.36, large, wears.slice(1));
            if (!alone && there2 < players && wrap(serial, 2) === 1) ride(second.wide > 1 ? RIDERS[wrap(serial, 2) ? 4 : 8] : second, 0.64, large * 0.94, wears.slice(3));
            // Somebody sits on the first curl
            if (wrap(serial, 2) === 0 && !alone) {
              const seat = flow.strands[0].spots;
              const top = seat.slice(Math.floor(seat.length * 0.6)).reduce((best, spot) => (spot[1] < best[1] ? spot : best));
              music.at(top[0] + 0.04, top[1] - top[2], 0.55, (p) => triangleWaits.draw(p, band, [wears[2]]));
            }
          });
          pen.ctx.restore();
          cell.at(0, -0.12, size, (p) => lead.draw(p, band, suit, (hand) => {
            const point: Dot = [Math.cos(lead.aim) * 0.2 / size, Math.sin(lead.aim) * 0.2 / size];
            hand.line(line, 0.03, [0, 0], point);
            hand.line(pale, 0.014, [0, 0], point);
          }, 0.3 + tempo * 0.8));
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
