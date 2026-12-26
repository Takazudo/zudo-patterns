import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chariotSize', label: 'Chariot Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'race', label: 'Race (few teams to a crowded track)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'arena', label: 'Arena (bare to festive)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.8 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'bow' | 'top' | 'iron' | 'wreath' | 'cone' | 'hood';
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
  /** A tunic hangs over trousers, a chiton over bare legs */
  legs: 'trousers' | 'shorts' | 'skirt' | 'tunic' | 'chiton';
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
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban' || hat === 'iron' || hat === 'cone' || hat === 'hood';
  // What hangs down behind
  if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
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
  } else if (hat === 'scarf' || hat === 'hood') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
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
  else if (hat === 'iron') {
    // A round helmet with a brow band and a nose guard
    pen.form(color, dome(-0.34, -1.66));
    pen.limb(light(look, color, 0.45), [[-1.04, -0.42], [0, -0.58], [1.02, -0.46]], [0.13, 0.13, 0.13]);
    pen.limb(light(look, color, 0.45), front ? [[0, -0.6], [0, -0.02]] : [[0.72, -0.56], [0.84, -0.06]], [0.11, 0.07]);
    pen.line(light(look, color, 0.45), 0.13, [0.02, -0.6], [0.02, -1.42]);
  } else if (hat === 'wreath') for (let i = 0; i < 9; i++) {
    const t = i / 8 - 0.5;
    pen.ball(color, t * 2.1, -0.62 + Math.cos(t * 2.6) * -0.14, 0.24, 0.12, t < 0 ? -0.9 : 0.9);
  } else if (hat === 'cone') {
    pen.form(color, (c) => {
      c.moveTo(-1.75, -0.32);
      c.quadraticCurveTo(-0.7, -0.86, 0, -1.6);
      c.quadraticCurveTo(0.7, -0.86, 1.75, -0.36);
      c.quadraticCurveTo(0, -0.08, -1.75, -0.32);
    });
    for (const k of [-0.9, -0.3, 0.3, 0.9]) pen.line(deep(look, color, 0.3), 0.05, [k * 0.12, -1.38], [k * 1.3, -0.3]);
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
    if (wear.legs === 'trousers' || wear.legs === 'tunic') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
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
  const short = wear.legs === 'tunic' || wear.legs === 'chiton';
  if (wear.legs === 'skirt' || short) {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const long = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const drop = short ? mix(hip[1], long, 0.72) : long;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(short ? top : low, skirt);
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
  if (short) pen.line(trim, 0.03, at(0.8, -0.078 * build * w), at(0.8, 0.078 * build * w));
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear.child && wear.style === 6 ? { ...wear, style: 7 } : wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Stances ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  hello: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.47], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  wonder: { hip: [-0.02, -0.46], neck: [-0.04, -0.78], hands: [[0.12, -0.55], [0.1, -0.74]], feet: [[-0.09, 0], [0.08, 0]], arms: [-1, -1], nod: -0.16, mood: 'open' },
  walk: { hip: [0, -0.45], neck: [0.02, -0.78], hands: [[0.18, -0.52], [-0.16, -0.5]], feet: [[-0.17, -0.03], [0.15, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [0, -0.78], hands: [[0.24, -0.62], [0.28, -0.58]], feet: [[-0.13, 0], [0.13, 0]], arms: [-1, -1] },
  push: { hip: [-0.1, -0.42], neck: [0.1, -0.68], hands: [[0.36, -0.64], [0.38, -0.56]], feet: [[-0.34, 0], [0.04, 0]], arms: [-1, -1], mood: 'puff' },
  pull: { hip: [-0.12, -0.4], neck: [-0.24, -0.7], hands: [[0.14, -0.6], [0.06, -0.56]], feet: [[0.12, 0], [0.22, 0]], arms: [-1, -1], mood: 'puff' },
  reach: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.2, -1.04], [0.26, -0.98]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1], nod: -0.1 },
  hammer: { hip: [-0.02, -0.44], neck: [0.1, -0.74], hands: [[0.32, -0.5], [0.22, -1.0]], feet: [[-0.14, 0], [0.12, 0]], arms: [-1, 1], nod: 0.14 },
  kneel: { hip: [-0.06, -0.25], neck: [0.08, -0.55], hands: [[0.3, -0.28], [0.34, -0.36]], feet: [[-0.3, -0.02], [0.1, 0]], arms: [-1, -1], nod: 0.2 },
  crouch: { hip: [-0.06, -0.2], neck: [0.08, -0.5], hands: [[0.28, -0.2], [0.34, -0.3]], feet: [[-0.02, 0], [0.1, 0]], arms: [-1, -1], nod: 0.16 },
  sit: { hip: [0, -0.07], neck: [-0.02, -0.4], hands: [[0.2, -0.24], [0.24, -0.22]], feet: [[0.36, 0], [0.42, 0]], arms: [-1, -1] },
  perch: { hip: [0, -0.05], neck: [0.01, -0.38], hands: [[0.14, -0.1], [0.2, -0.14]], feet: [[0.17, 0.34], [0.25, 0.32]], arms: [-1, -1] },
  lie: { hip: [0, -0.07], neck: [-0.3, -0.14], hands: [[-0.44, -0.04], [-0.12, -0.16]], feet: [[0.42, -0.03], [0.44, -0.05]], arms: [1, 1], nod: 0.5, mood: 'sleep' },
  slide: { hip: [-0.08, -0.08], neck: [-0.14, -0.4], hands: [[-0.28, -0.66], [0.04, -0.7]], feet: [[0.32, -0.06], [0.33, -0.02]], arms: [-1, -1], mood: 'laugh' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.24, -0.92], [0.26, -0.7]], feet: [[0.12, -0.16], [0.08, 0]], arms: [-1, -1] },
  jump: { hip: [0, -0.62], neck: [0.03, -0.94], hands: [[-0.22, -1.12], [0.26, -1.16]], feet: [[-0.2, -0.3], [0.16, -0.26]], mood: 'laugh' },
} satisfies Record<string, Pose>;

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

function drawGoose(pen: Pen, feather: string, bill: string, dark: string, pose: 'stand' | 'run' | 'shout' = 'stand') {
  const { look } = pen;
  const fast = pose === 'run';
  for (const [x, to] of fast ? [[-0.06, -0.34], [0.06, 0.26]] : [[-0.06, -0.05], [0.08, 0.1]]) {
    pen.limb(bill, [[x, -0.26], [mix(x, to, 0.7), -0.1], [to, -0.02]], [0.03, 0.022, 0.022]);
    pen.poly(bill, [[to - 0.03, -0.04], [to + 0.13, 0], [to - 0.04, 0.01]]);
  }
  pen.blob(feather, [[-0.6, -0.58], [-0.3, -0.52], [0.06, -0.62], [0.3, -0.5], [0.28, -0.28], [0, -0.18], [-0.34, -0.26]]);
  const head: Dot = fast ? [0.76, -0.8] : pose === 'shout' ? [0.52, -1.16] : [0.42, -1.12];
  pen.limb(feather, fast ? [[0.16, -0.44], [0.44, -0.56], [0.58, -0.76], head] : [[0.14, -0.42], [0.34, -0.62], [0.26, -0.9], head], [0.16, 0.09, 0.07, 0.085]);
  const [x, y] = head;
  if (pose === 'shout') {
    pen.poly(bill, [[x + 0.05, y - 0.07], [x + 0.3, y - 0.12], [x + 0.06, y + 0.0]]);
    pen.poly(bill, [[x + 0.05, y], [x + 0.26, y + 0.09], [x + 0.02, y + 0.07]]);
  } else pen.poly(bill, [[x + 0.06, y - 0.06], [x + 0.26, y + 0.02], [x + 0.05, y + 0.07]]);
  pen.disc(dark, x + 0.015, y - 0.02, 0.022, 0.028);
  if (fast) pen.blob(light(look, feather, 0.3), [[0.12, -0.52], [-0.1, -0.92], [-0.5, -1.06], [-0.42, -0.8], [-0.46, -0.66], [-0.22, -0.44]]);
  else pen.blob(deep(look, feather, 0.1), [[0.14, -0.48], [-0.16, -0.5], [-0.5, -0.5], [-0.2, -0.3], [0.06, -0.3]]);
}

// ── The arena: a long oval, seen at a slant ─────────

/** Half of the straight part of the track */
const STRAIGHT = 1.95;
const STRETCH = 1.2;
const TRACK = 1.13;
const ISLAND = 0.15;
const STEPS = 3;
const STEP = 0.125;
const RIM = TRACK + 0.07 + STEPS * STEP;

const oval = (c: Ctx, r: number, straight = STRAIGHT) => {
  c.moveTo(-straight, -r);
  c.lineTo(straight, -r);
  c.ellipse(straight, 0, r * STRETCH, r, 0, -Math.PI / 2, Math.PI / 2);
  c.lineTo(-straight, r);
  c.ellipse(-straight, 0, r * STRETCH, r, 0, Math.PI / 2, Math.PI * 1.5);
  c.closePath();
};

/** Evenly spaced places along the oval, clockwise from the upper left */
function ovalSpots(r: number, gap: number, shift: number): { at: Dot; side: 'back' | 'front' | 'end' }[] {
  const bend = Math.PI * r * ((1 + STRETCH) / 2);
  const total = 4 * STRAIGHT + 2 * bend;
  const count = Math.round(total / gap);
  return Array.from({ length: count }, (_, i) => {
    let s = ((i + shift) / count) * total;
    if (s < 2 * STRAIGHT) return { at: [s - STRAIGHT, -r], side: 'back' };
    s -= 2 * STRAIGHT;
    if (s < bend) {
      const a = (s / bend) * Math.PI - Math.PI / 2;
      return { at: [STRAIGHT + Math.cos(a) * r * STRETCH, Math.sin(a) * r], side: a < -0.7 ? 'back' : a > 0.7 ? 'front' : 'end' };
    }
    s -= bend;
    if (s < 2 * STRAIGHT) return { at: [STRAIGHT - s, r], side: 'front' };
    const a = ((s - 2 * STRAIGHT) / bend) * Math.PI + Math.PI / 2;
    return { at: [-STRAIGHT + Math.cos(a) * r * STRETCH, Math.sin(a) * r], side: a < Math.PI - 0.8 ? 'front' : a > Math.PI + 0.8 ? 'back' : 'end' };
  });
}

// ── Snails and chariots, turned to the right, on y = 0 ─────────

interface Team {
  shell: readonly [string, string, string];
  body: string;
  /** Way in which the shell is painted */
  coat: number;
  cart: string;
  trim: string;
  gold: string;
}

/** A painted shell of radius one: the bands follow the coil inwards */
function drawShell(pen: Pen, [main, second, line]: Team['shell'], coat: number) {
  const { look } = pen;
  const shrink = 0.112;
  /** A place on the shell: how far along the coil, and across it from outside (0) to inside (1) */
  const at = (a: number, across: number): Dot => polar(Math.exp(-shrink * a) * mix(1, Math.exp(-shrink * TAU), across), a - 0.5);
  const from = 0;
  const to = TAU * 2.4;
  pen.ball(main, 0, 0, 1, 1);
  pen.form(main, (c) => {
    for (let i = 0; i <= 26; i++) c.lineTo(...at(i / 26 * TAU, 0));
    c.closePath();
  });
  const count = 11;
  const steps = Math.round((to - from) / (TAU / count));
  for (let i = 0; i < steps; i++) {
    const [a, b] = [from + (i * TAU) / count, from + ((i + 1) * TAU) / count];
    const mid = (a + b) / 2;
    const size = Math.exp(-shrink * mid);
    if (coat === 0 && i % 2) pen.form(second, (c) => {
      for (const t of [a, mid, b]) c.lineTo(...at(t, 0));
      for (const t of [b, mid, a]) c.lineTo(...at(t, 1));
      c.closePath();
    }, 0);
    else if (coat === 1) pen.form(second, (c) => {
      c.lineTo(...at(a, 0.96));
      c.lineTo(...at(mid, 0.1));
      c.lineTo(...at(b, 0.96));
      c.closePath();
    }, 0);
    else if (coat === 2) pen.disc(second, ...at(mid, 0.5), size * 0.15);
    else if (coat === 3) pen.form(second, (c) => {
      for (const t of [a, mid, b]) c.lineTo(...at(t, 0.3));
      for (const t of [b, mid, a]) c.lineTo(...at(t, 0.72));
      c.closePath();
    }, 0);
    else if (coat === 4) for (const [k0, k1, on] of [[0, 0.5, i % 2], [0.5, 1, (i + 1) % 2]]) {
      if (on) pen.form(second, (c) => {
        for (const t of [a, b]) c.lineTo(...at(t, k0));
        for (const t of [b, a]) c.lineTo(...at(t, k1));
        c.closePath();
      }, 0);
    } else if (coat === 5) pen.stroke(second, size * 0.12, (c) => {
      c.moveTo(...at(a, 0.8));
      c.quadraticCurveTo(...at(a + 0.1, 0.1), ...at(mid + 0.1, 0.34));
      c.quadraticCurveTo(...at(mid + 0.18, 0.62), ...at(mid - 0.02, 0.6));
    });
  }
  // The seam of the coil
  pen.stroke(line, 0.085, (c) => {
    for (let i = 0; i <= 70; i++) c.lineTo(...at((i / 70) * to, 0));
  });
  pen.disc(line, 0, 0, 0.1);
  pen.arc(withAlpha(look.pale, 0.6), 0.09, 0, 0, 0.8, Math.PI * 1.12, Math.PI * 1.42);
}

type Humour = 'calm' | 'smug' | 'asleep' | 'keen';
function drawRacer(pen: Pen, team: Team, humour: Humour, crown: string | null) {
  const { look } = pen;
  const { body } = team;
  const dark = look.ink;
  const low = humour === 'asleep' ? 0.16 : 0;
  // Foot, neck and head
  pen.limb(body, [[-0.46, -0.025], [-0.2, -0.05], [0.14, -0.055], [0.34, -0.09], [0.42, -0.2 + low * 0.5], [0.5, -0.3 + low]], [0.012, 0.045, 0.055, 0.062, 0.056, 0.058]);
  if (pen.pixel > 80) for (const x of [-0.3, -0.18, -0.06, 0.06, 0.18]) pen.line(deep(look, body, 0.22), 0.012, [x, -0.035], [x + 0.03, -0.01]);
  for (const [dx, k] of [[0.06, 0.9], [-0.01, 1]]) {
    const tip: Dot = humour === 'asleep' ? [0.56 + dx * 1.6, -0.22] : [0.52 + dx * 1.9, -0.3 - 0.2 * k];
    pen.limb(body, [[0.5 + dx * 0.4, -0.32 + low], [0.51 + dx, -0.4 + low], tip], [0.018, 0.014, 0.016]);
    if (humour === 'asleep') pen.arc(dark, 0.012, tip[0], tip[1] - 0.012, 0.022, 0.2, Math.PI - 0.2);
    else {
      pen.ball(look.pale, tip[0], tip[1], 0.036, 0.036, 0, 0.012);
      pen.disc(dark, tip[0] + 0.012, tip[1] + (humour === 'smug' ? 0.008 : 0), 0.017);
      if (humour === 'smug') pen.form(body, (c) => c.arc(tip[0], tip[1], 0.036, Math.PI, TAU), 0.01);
    }
  }
  pen.curve(dark, 0.014, humour === 'keen' ? [[0.56, -0.27], [0.53, -0.245], [0.49, -0.25]] : [[0.555, -0.29 + low], [0.53, -0.262 + low], [0.49, -0.27 + low]]);
  pen.disc(withAlpha(near(look, 5, 0.5), 0.45), 0.475, -0.3 + low, 0.02, 0.015);
  pen.at(-0.06, -0.3, 0.265, (shell) => drawShell(shell, team.shell, team.coat), -0.1, false, 0.06);
  // A collar for the pole of the chariot
  pen.limb(team.gold, [[0.24, -0.16], [0.3, -0.05]], [0.018, 0.018], 0.01);
  if (crown) for (let i = 0; i < 7; i++) pen.ball(crown, 0.44 + i * 0.019, -0.35 + low + Math.abs(i - 3) * 0.006 - 0.012, 0.018, 0.01, i < 3 ? 0.8 : -0.8, 0.007);
}

function drawWheel(pen: Pen, x: number, y: number, r: number, color: string, hub: string, turn: number) {
  pen.ball(color, x, y, r);
  pen.disc(lerpColor(color, pen.look.ink, 0.62), x, y, r * 0.74);
  for (let i = 0; i < 6; i++) pen.line(color, r * 0.15, [x, y], polar(r * 0.8, turn + (i * TAU) / 6, x, y));
  pen.ball(hub, x, y, r * 0.24, r * 0.24, 0, 0.01);
}

/** The side of the car, high in front and open at the back */
function drawCar(pen: Pen, { cart, trim, gold }: Team, coat: number) {
  const side = (c: Ctx) => {
    c.moveTo(-0.2, -0.13);
    c.lineTo(0.13, -0.13);
    c.bezierCurveTo(0.2, -0.2, 0.2, -0.34, 0.14, -0.42);
    c.bezierCurveTo(0.04, -0.4, -0.02, -0.32, -0.08, -0.27);
    c.quadraticCurveTo(-0.16, -0.22, -0.2, -0.22);
    c.closePath();
  };
  pen.form(cart, side);
  pen.clip(side, () => {
    if (coat % 3 === 0) for (let i = 0; i < 6; i++) pen.arc(trim, 0.018, -0.16 + i * 0.07, -0.18, 0.026, Math.PI * 0.9, Math.PI * 2.4);
    if (coat % 3 === 1) for (let i = 0; i < 5; i++) pen.facet(trim, [-0.2 + i * 0.09, -0.12], [-0.155 + i * 0.09, -0.26 - i * 0.03], [-0.11 + i * 0.09, -0.12]);
    if (coat % 3 === 2) for (const [x, y, r] of [[0.08, -0.27, 0.06], [-0.05, -0.2, 0.04], [-0.14, -0.175, 0.026]]) {
      pen.disc(trim, x, y, r);
      pen.disc(cart, x, y, r * 0.5);
    }
  });
  pen.curve(gold, 0.024, [[-0.2, -0.225], [-0.08, -0.275], [0.02, -0.36], [0.14, -0.42]]);
  pen.line(gold, 0.03, [-0.22, -0.13], [0.14, -0.13]);
}

// ── Things of stone ─────────

interface Stone {
  main: string;
  side: string;
  line: string;
  top: string;
}

function drawColumn(pen: Pen, stone: Stone, x: number, y: number, high: number, wide = 0.05) {
  pen.box(stone.side, x - wide * 1.5, y - 0.035, wide * 3, 0.045, 0.006);
  pen.poly(stone.main, [[x - wide, y - 0.03], [x - wide * 0.82, y - high], [x + wide * 0.82, y - high], [x + wide, y - 0.03]]);
  for (const k of [-0.45, 0, 0.45]) pen.line(stone.side, wide * 0.2, [x + k * wide, y - 0.05], [x + k * wide * 0.9, y - high + 0.02]);
  for (const s of [-1, 1]) pen.ball(stone.main, x + s * wide * 1.05, y - high - 0.005, wide * 0.42, wide * 0.42, 0, 0.01);
  pen.box(stone.top, x - wide * 1.5, y - high - 0.05, wide * 3, 0.04, 0.006);
}

function drawTree(pen: Pen, green: string, bark: string, x: number, y: number, size: number, slim: boolean) {
  const { look } = pen;
  pen.at(x, y, size, (p) => {
    if (slim) {
      p.box(bark, -0.02, -0.1, 0.04, 0.12);
      p.blob(green, [[0, -0.86], [0.1, -0.5], [0.1, -0.18], [0, -0.07], [-0.1, -0.18], [-0.1, -0.5]]);
      for (const [a, b] of [[-0.03, -0.3], [0.04, -0.46], [-0.02, -0.62]]) p.curve(deep(look, green, 0.3), 0.014, [[a, b + 0.1], [a + 0.02, b], [a, b - 0.08]]);
      return;
    }
    // An umbrella pine
    p.limb(bark, [[0, 0], [0.02, -0.3], [-0.02, -0.56]], [0.034, 0.024, 0.02]);
    for (const s of [-1, 1]) p.limb(bark, [[0, -0.4], [s * 0.16, -0.58]], [0.015, 0.012]);
    p.blob(deep(look, green, 0.18), [[-0.38, -0.54], [-0.2, -0.64], [0.2, -0.64], [0.38, -0.54], [0.18, -0.48], [-0.18, -0.48]]);
    p.blob(green, [[-0.36, -0.57], [-0.26, -0.72], [0, -0.78], [0.26, -0.72], [0.36, -0.57], [0.12, -0.6], [-0.12, -0.6]]);
    for (const [a, b] of [[-0.16, -0.67], [0.06, -0.71], [0.2, -0.64]]) p.arc(light(look, green, 0.3), 0.016, a, b, 0.05, Math.PI * 1.1, Math.PI * 1.9);
  });
}

function drawTent(pen: Pen, cloth: string, stripe: string, x: number, y: number, size: number, flag: string) {
  pen.at(x, y, size, (p) => {
    p.line(p.look.ink, 0.02, [0, -0.5], [0, -0.66]);
    p.poly(flag, [[0, -0.66], [0.16, -0.61], [0, -0.55]]);
    const roof = (c: Ctx) => {
      c.moveTo(0, -0.52);
      c.quadraticCurveTo(0.12, -0.3, 0.36, -0.24);
      c.lineTo(0.32, 0);
      c.lineTo(-0.32, 0);
      c.lineTo(-0.36, -0.24);
      c.quadraticCurveTo(-0.12, -0.3, 0, -0.52);
    };
    p.form(cloth, roof);
    p.clip(roof, () => {
      for (const k of [-0.75, 0, 0.75]) p.facet(stripe, [0, -0.54], [k * 0.36 + 0.07, -0.24], [k * 0.34 + 0.07, 0.02], [k * 0.34 - 0.07, 0.02], [k * 0.36 - 0.07, -0.24]);
    });
    p.poly(deep(p.look, cloth, 0.62), [[0, -0.26], [0.09, 0], [-0.09, 0]]);
    p.form(stripe, (c) => {
      c.moveTo(-0.37, -0.25);
      for (let i = 0; i < 6; i++) c.arc(-0.31 + i * 0.124, -0.24, 0.062, Math.PI, 0, true);
      c.quadraticCurveTo(0.1, -0.33, 0, -0.33);
      c.quadraticCurveTo(-0.1, -0.33, -0.37, -0.25);
    }, 0.012);
  });
}

type Drive = 'lean' | 'lure' | 'asleep' | 'greet' | 'parasol' | 'back' | 'read';
const DRIVES: Record<Drive, Pose> = {
  lean: { hip: [-0.12, -0.44], neck: [-0.4, -0.68], hands: [[0.02, -0.66], [0.04, -0.6]], feet: [[0.02, 0], [0.12, 0]], arms: [-1, -1], nod: 0.3, mood: 'laugh' },
  lure: { hip: [-0.02, -0.46], neck: [-0.06, -0.78], hands: [[0.16, -0.64], [0.2, -0.82]], feet: [[-0.08, 0], [0.1, 0]], arms: [-1, -1] },
  asleep: { hip: [-0.06, -0.4], neck: [0.14, -0.66], hands: [[0.32, -0.5], [0.36, -0.56]], feet: [[-0.1, 0], [0.02, 0]], arms: [-1, -1], nod: 0.5, mood: 'sleep' },
  greet: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.18, -0.6], [-0.16, -1.08]], feet: [[-0.08, 0], [0.08, 0]], arms: [-1, 1], mood: 'laugh' },
  parasol: { hip: [-0.04, -0.46], neck: [-0.08, -0.78], hands: [[0.18, -0.58], [0.06, -0.72]], feet: [[-0.1, 0], [0.06, 0]], arms: [-1, -1] },
  back: { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[0.2, -0.58], [-0.28, -0.84]], feet: [[-0.08, 0], [0.08, 0]], arms: [-1, 1], face: -1, mood: 'laugh' },
  read: { hip: [-0.02, -0.46], neck: [-0.02, -0.78], hands: [[0.24, -0.72], [0.12, -0.7]], feet: [[-0.08, 0], [0.08, 0]], arms: [-1, -1], nod: 0.2 },
};

interface Entry {
  drive: Drive;
  humour: Humour;
  hat: Hat;
  style: number;
  crown?: boolean;
}
const ENTRIES: readonly Entry[] = [
  { drive: 'lean', humour: 'keen', hat: 'iron', style: 0 },
  { drive: 'lure', humour: 'keen', hat: 'none', style: 2 },
  { drive: 'lean', humour: 'calm', hat: 'band', style: 6, crown: true },
  { drive: 'asleep', humour: 'smug', hat: 'wreath', style: 4 },
  { drive: 'parasol', humour: 'calm', hat: 'none', style: 1 },
  { drive: 'lean', humour: 'smug', hat: 'wreath', style: 3 },
  { drive: 'read', humour: 'asleep', hat: 'scarf', style: 0 },
  { drive: 'greet', humour: 'keen', hat: 'wreath', style: 4, crown: true },
  { drive: 'lean', humour: 'calm', hat: 'none', style: 5 },
  { drive: 'back', humour: 'smug', hat: 'iron', style: 6 },
  { drive: 'lean', humour: 'keen', hat: 'turban', style: 0 },
];

// scheme-mode: semantic — bg for stone and sand, foregrounds for shells, cars, tunics and trees
export const chariotRaceSnails: PatternGenerator = {
  name: 'chariot-race-snails',
  displayName: 'Chariot Race with Snails',
  description:
    'The great race in the old stone arena, with snails: painted shells pull small chariots, the drivers lean far back at almost no speed, a goose overtakes everybody, a helmet has fallen and the audience has brought lunch and a tent.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chariotSize = getParam(options, paramDefs, 'chariotSize');
    const race = getParam(options, paramDefs, 'race');
    const arena = getParam(options, paramDefs, 'arena');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.355, 84);
    const [slideX, slideY, firstEntry, firstCoat, firstHue, seatShift] = rolls(forkRand(rand), 6);
    const teamAt = forkPlaces(rand);
    const driverAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Colours
    const flat = (onLight: number, onDark: number) => toned(look, look.brights[0], night ? onDark : onLight);
    const warm = single ? look.brights[0] : near(look, 36, 0.66);
    const sand = night ? toned(look, lerpColor(bg, warm, 0.6), 0.34) : lerpColor(bg, warm, single ? 0.16 : 0.44);
    const rock = night ? toned(look, lerpColor(bg, warm, 0.32), 0.24) : lerpColor(bg, lerpColor(warm, ink, 0.3), single ? 0.12 : 0.2);
    const stone: Stone = { main: night ? toned(look, lerpColor(rock, pale, 0.5), 0.62) : lerpColor(pale, warm, 0.12), side: night ? toned(look, rock, 0.4) : lerpColor(rock, ink, 0.16), line: lerpColor(rock, ink, 0.5), top: lerpColor(pale, warm, night ? 0.3 : 0.05) };
    const colors = (single ? [flat(0.24, 0.8), flat(0.5, 0.5), flat(0.36, 0.66)] : look.brights).map((color) => toned(look, color, night ? 0.56 : single ? 0.34 : 0.46));
    const green = single ? flat(0.4, 0.44) : near(look, 130, night ? 0.44 : 0.42);
    const lawn = night ? toned(look, lerpColor(bg, green, 0.6), 0.2) : lerpColor(bg, green, single ? 0.24 : 0.36);
    const bark = lerpColor(single ? flat(0.2, 0.4) : near(look, 22, 0.36), ink, 0.12);
    const gold = single ? pale : near(look, 46, 0.76);
    const slime = lerpColor(pale, single ? bg : near(look, 200, 0.8), 0.12);
    const flesh = [lerpColor(pale, single ? look.brights[0] : near(look, 30, 0.7), 0.46), lerpColor(pale, single ? look.brights[0] : near(look, 200, 0.55), 0.4), lerpColor(pale, single ? look.brights[0] : near(look, 345, 0.6), 0.42)];
    const crowdTones = colors.map((color) => lerpColor(color, rock, night ? 0.36 : 0.34));

    const [pitchX, pitchY] = [2 * (STRAIGHT + RIM * STRETCH) + 0.5, 2 * RIM + 0.2];
    const [offX, offY] = [(slideX - 0.5) * 0.44 * pitchX, (slideY - 0.5) * 0.7];
    pen.flat(lawn, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const inView = (x: number, y: number, r: number) => Math.abs(x) < halfX + r && Math.abs(y) < halfY + r;

    // Trees and tents of the visitors in the corners between the arenas
    const garden = 0.42;
    const arenas: { x: number; y: number; row: number; col: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / pitchY) - 1; row <= Math.ceil((halfY - offY) / pitchY) + 1; row++) for (let col = Math.floor((-halfX - offX) / pitchX) - 2; col <= Math.ceil((halfX - offX) / pitchX) + 1; col++) {
      arenas.push({ x: offX + (col + (wrap(row, 2) ? 0.5 : 0)) * pitchX, y: offY + row * pitchY, row, col });
    }
    const outside = (x: number, y: number, more: number) => arenas.every((other) => {
      const dx = Math.max(0, Math.abs(x - other.x) - STRAIGHT) / STRETCH;
      return Math.hypot(dx, y - other.y) > RIM + more;
    });
    const plants: { y: number; draw: () => void }[] = [];
    for (let j = Math.floor(-halfY / garden) - 1; j * garden < halfY + 1; j++) for (let i = Math.floor(-halfX / garden) - 1; i * garden < halfX + 0.5; i++) {
      const [dx, dy, kind, size, hue] = rolls(treeAt(i, j), 5);
      const [x, y] = [(i + dx) * garden, (j + dy) * garden];
      // Trees must not hide the race
      if (!outside(x, y, 0.06) || !outside(x, y - 0.4, -STEP)) continue;
      if (kind < 0.5) plants.push({ y, draw: () => drawTree(pen, lerpColor(green, ink, size * 0.2), bark, x, y, 0.7 + size * 0.3, kind < 0.24) });
      else if (kind < 0.5 + arena * 0.2) plants.push({ y, draw: () => drawTent(pen, pick(colors, hue), pale, x, y, 0.62, gold) });
    }
    plants.sort((a, b) => a.y - b.y);

    const drawArena = (x: number, y: number, row: number, col: number) => pen.at(x, y, 1, (place) => {
      const seen = (px: number, py: number, r: number) => inView(x + px, y + py, r);
      // Steps of stone
      place.form(stone.side, (c) => oval(c, RIM + 0.05), 0.016);
      for (let k = STEPS - 1; k >= 0; k--) {
        place.form(k % 2 ? rock : lerpColor(rock, pale, night ? 0.08 : 0.3), (c) => oval(c, TRACK + 0.07 + (k + 1) * STEP), 0.01);
      }
      const person = (key: number, px: number, py: number, size: number, stance: Pose, mirror: boolean, change: (wear: Wear) => void, extra: Extras = {}) => {
        const wear = wearOf(look, driverAt(row, col, key), sand, colors);
        wear.legs = 'chiton';
        change(wear);
        place.at(px, py, size, (p) => drawPerson(p, wear, stance, extra), 0, mirror, 0.045);
      };
      const bust = (px: number, py: number, own: readonly number[], fromBehind: boolean) => {
        const cloth = pick(crowdTones, own[0]);
        const skin = lerpColor(pick(look.skins, own[1]), rock, 0.12);
        const hair = pick(look.hairs, own[2]);
        const wave = own[3] < 0.1 + arena * 0.12;
        if (wave) for (const s of [-1, 1]) place.line(skin, 0.018, [px + s * 0.03, py - 0.04], [px + s * 0.05, py - 0.13]);
        place.form(cloth, (c) => {
          c.moveTo(px - 0.05, py + 0.012);
          c.bezierCurveTo(px - 0.052, py - 0.066, px + 0.052, py - 0.066, px + 0.05, py + 0.012);
          c.closePath();
        }, 0);
        place.disc(fromBehind ? hair : skin, px, py - 0.075, 0.032, 0.034);
        if (!fromBehind) place.form(hair, (c) => {
          c.arc(px, py - 0.08, 0.034, Math.PI * 0.98, TAU * 1.01);
          c.quadraticCurveTo(px, py - 0.1, px - 0.034, py - 0.08);
        }, 0);
        if (!fromBehind && place.pixel > 200) for (const s of [-1, 1]) place.disc(ink, px + s * 0.011, py - 0.07, 0.0034);
      };
      const seats = Array.from({ length: STEPS }, (_, k) => ovalSpots(TRACK + 0.07 + (k + 0.42) * STEP, 0.128, (k % 2) * 0.5 + seatShift));
      const treat = (px: number, py: number, own: readonly number[]) => {
        // Lunch, parasols and flags
        const color = pick(colors, own[4]);
        if (own[5] < 0.4) {
          place.line(bark, 0.012, [px, py], [px + 0.02, py - 0.26]);
          place.form(color, (c) => {
            c.moveTo(px - 0.15, py - 0.2);
            c.quadraticCurveTo(px + 0.0, py - 0.4, px + 0.19, py - 0.22);
            for (let i = 0; i < 4; i++) c.quadraticCurveTo(px + 0.147 - i * 0.085, py - 0.175 + i * 0.002, px + 0.105 - i * 0.085, py - 0.216 + i * 0.004);
            c.closePath();
          }, 0.01);
        } else if (own[5] < 0.72) {
          place.line(bark, 0.012, [px, py], [px, py - 0.34]);
          place.poly(color, [[px, py - 0.34], [px + 0.17, py - 0.3], [px + 0.12, py - 0.26], [px + 0.17, py - 0.2], [px, py - 0.22]], 0.01);
        } else {
          place.box(near(look, 32, 0.5), px - 0.06, py - 0.06, 0.12, 0.07, 0.015, 0.01);
          place.arc(near(look, 32, 0.4), 0.012, px, py - 0.06, 0.045, Math.PI, TAU);
          place.limb(near(look, 40, 0.72), [[px - 0.02, py - 0.075], [px + 0.06, py - 0.12]], [0.016, 0.014], 0.008);
        }
      };
      for (let k = STEPS - 1; k >= 0; k--) for (const [i, { at: [px, py], side }] of seats[k].entries()) {
        if (side === 'front' || !seen(px, py, 0.3)) continue;
        const own = rolls(seatAt(row, col, k, i), 7);
        if (own[6] < 0.9) bust(px, py, own, false);
        if (own[6] > 1 - arena * 0.07) treat(px, py, own);
      }
      // Whole tents on the steps
      for (const [i, tx] of [-1.7, -0.2, 1.4].entries()) {
        const own = rolls(seatAt(row, col, 9, i), 3);
        if (own[0] < arena * 0.8) drawTent(place, pick(colors, own[1]), pale, tx + own[2] * 0.5, -TRACK - 0.13, 0.62, gold);
      }

      // The track
      place.form(stone.main, (c) => oval(c, TRACK + 0.05), 0.012);
      place.form(sand, (c) => oval(c, TRACK), 0.012);
      const rake = lerpColor(sand, ink, night ? 0.22 : 0.1);
      for (const r of [1.04, 0.9, 0.76, 0.62, 0.48, 0.34]) place.stroke(rake, 0.008, (c) => oval(c, r));

      // Teams run left at the back and right in front
      const lanes: readonly { y: number; way: 1 | -1; lane: number }[] = [{ y: -0.74, way: -1, lane: 0 }, { y: -0.31, way: -1, lane: 1 }, { y: 0.62, way: 1, lane: 2 }, { y: 1.05, way: 1, lane: 3 }];
      const runLane = ({ y: laneY, way, lane }: (typeof lanes)[number]) => {
        const size = 0.95 * chariotSize;
        const reach = STRAIGHT + TRACK * STRETCH * Math.sqrt(1 - (laneY / TRACK) ** 2) + 0.02;
        const count = Math.max(1, Math.floor((2 * reach) / (1.78 * size)));
        const gap = (2 * reach) / count;
        const runs = Array.from({ length: count }, (_, i) => {
          const [dx, dy, second, flesh1] = rolls(teamAt(row, col, lane, i), 4);
          return { x: -reach + (i + 0.5) * gap + way * 0.27 * size + (dx - 0.5) * (gap - 1.72 * size), dy, second, flesh1, i };
        }).filter((run) => seen(run.x, laneY, 1.4));
        for (const run of runs) {
          const serial = run.i + lane * 4 + row * 3 + col * 5;
          if (wrap(run.i * 0.618 + lane * 0.27 + row * 0.41 + col * 0.13 + firstEntry, 1) > race) continue;
          // A trail that shines
          const [x0, x1] = [run.x - way * 0.02, run.x - way * 1.72];
          place.form(withAlpha(slime, night ? 0.4 : 0.75), (c) => {
            c.moveTo(x0, laneY - 0.035);
            for (let k = 1; k <= 8; k++) c.lineTo(mix(x0, x1, k / 8), laneY - 0.035 * (1 - k / 9) + Math.sin(k * 1.9 + run.dy * 6) * 0.012);
            for (let k = 8; k >= 0; k--) c.lineTo(mix(x0, x1, k / 8), laneY + 0.03 * (1 - k / 9) + Math.sin(k * 1.9 + run.dy * 6) * 0.012);
            c.closePath();
          }, 0);
          for (const k of [0.2, 0.42, 0.63]) place.line(pale, 0.012, [mix(x0, x1, k), laneY - 0.01], [mix(x0, x1, k + 0.09), laneY - 0.006]);
          const kind = wrap(serial * 5 + Math.floor(firstEntry * 13), 13);
          if (kind === 11) {
            // The goose does not know that it takes part
            place.disc(withAlpha(ink, 0.2), run.x, laneY + 0.01, 0.22, 0.03);
            place.at(run.x, laneY, 0.42 * chariotSize, (goose) => {
              drawGoose(goose, pale, near(look, 28, 0.6), ink, 'run');
              for (let i = 0; i < 6; i++) goose.ball(green, 0.68 + i * 0.03, -0.9 - Math.sin(i * 0.6) * 0.03, 0.035, 0.02, i, 0.02);
            }, 0, way < 0, 0.035);
            for (const [dx, r] of [[0.34, 0.05], [0.44, 0.035], [0.5, 0.05]]) place.ball(lerpColor(sand, pale, 0.5), run.x - way * dx, laneY - r * 0.6, r, r * 0.8, 0, 0);
            continue;
          }
          if (kind === 12) {
            // A helmet has fallen, and a wheel has gone its own way
            const steel = lerpColor(gold, ink, 0.1);
            place.disc(withAlpha(ink, 0.2), run.x + way * 0.4, laneY + 0.015, 0.24, 0.035);
            place.at(run.x + way * 0.4, laneY - 0.13, 1.5 * chariotSize, (p) => {
              p.limb(colors[0], [[-0.12, 0.05], [-0.13, -0.07], [-0.02, -0.15], [0.09, -0.1]], [0.03, 0.044, 0.046, 0.026]);
              p.form(steel, (c) => {
                c.moveTo(-0.1, 0.08);
                c.bezierCurveTo(-0.13, -0.15, 0.1, -0.16, 0.1, -0.02);
                c.lineTo(0.06, -0.01);
                c.quadraticCurveTo(0.02, 0.02, 0.05, 0.1);
                c.lineTo(-0.03, 0.08);
                c.closePath();
              });
              p.curve(p.look.pale, 0.012, [[-0.07, -0.05], [-0.02, -0.085], [0.04, -0.075]]);
            }, -0.5, way < 0);
            person(lane * 20 + run.i, run.x - way * 0.28, laneY, 0.54 * chariotSize, STANCES.run, way < 0, (wear) => {
              wear.hat = 'none';
            });
            continue;
          }
          const entry = ENTRIES[kind];
          const hue = wrap(serial + Math.floor(firstHue * colors.length), colors.length);
          const main = colors[hue];
          const other = distinct(main, [colors[wrap(hue + 1 + Math.floor(run.second * 3), colors.length)], pale, ink], 100);
          const team: Team = {
            shell: [main, run.second < 0.5 ? distinct(main, [pale, ink], 80) : other, lerpColor(main, ink, 0.66)],
            body: pick(flesh, run.flesh1),
            coat: wrap(serial + Math.floor(firstCoat * 6), 6),
            cart: other,
            trim: distinct(other, [gold, pale, ink], 90),
            gold,
          };
          place.disc(withAlpha(ink, night ? 0.4 : 0.2), run.x - way * 0.36 * size, laneY + 0.012, 0.86 * size, 0.045);
          place.at(run.x, laneY, size, (p) => {
            // The car first, its driver behind the front, then the snail
            const wear = wearOf(look, driverAt(row, col, lane, run.i), sand, colors);
            Object.assign(wear, { legs: 'chiton', hat: entry.hat, style: entry.style, sleeve: 0.45 });
            if (entry.hat === 'wreath') wear.hatColor = distinct(wear.hair, [green, gold, pale], 60);
            if (entry.hat === 'iron') wear.hatColor = lerpColor(gold, ink, 0.12);
            wear.top = distinct(team.cart, [wear.top, ...colors, pale], 80);
            const cloak = distinct(wear.top, [...colors.slice(hue), ...colors, pale], 90);
            const cx = -0.92;
            p.line(bark, 0.026, [cx + 0.14, -0.14], [0.27, -0.12]);
            const pose = DRIVES[entry.drive];
            const hands = pose.hands.map(([hx, hy]): Dot => [cx - 0.02 + hx * 0.56, -0.12 + hy * 0.56]);
            p.at(cx - 0.02, -0.12, 0.56, (d) => drawPerson(d, wear, pose, {
              back: (b) => b.blob(cloak, entry.drive === 'lean' ? [[0.04, 0], [-0.08, 0.02], [-0.26, 0.2], [-0.3, 0.46], [-0.12, 0.42], [0, 0.3]] : [[0.04, 0], [-0.08, 0.02], [-0.18, 0.24], [-0.16, 0.5], [0.02, 0.46]]),
              head: entry.hat === 'iron' ? (h) => h.limb(colors[wrap(hue + 2, colors.length)], [[-1.1, -0.9], [-0.2, -1.95], [0.9, -1.4]], [0.2, 0.34, 0.14]) : undefined,
              held: [null, entry.drive === 'parasol' ? (h) => {
                h.line(bark, 0.026, [0, 0.06], [0, -0.52]);
                h.form(team.cart, (c) => {
                  c.moveTo(-0.4, -0.42);
                  c.quadraticCurveTo(0, -0.86, 0.4, -0.42);
                  for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.3 - i * 0.2, -0.34, 0.2 - i * 0.2, -0.42);
                });
              } : entry.drive === 'read' ? (h) => {
                h.box(pale, -0.02, -0.16, 0.2, 0.2, 0.03);
                for (const s of [-0.02, 0.18]) h.line(gold, 0.04, [s, -0.18], [s, 0.06]);
              } : null],
            }), 0, false, 0.042);
            const rein = lerpColor(bark, ink, 0.3);
            if (entry.drive === 'lure') {
              // Salad on a rod, always one step ahead
              const [hx, hy] = hands[1];
              p.curve(bark, 0.018, [[hx - 0.04, hy + 0.02], [-0.1, -0.8], [0.74, -0.7]]);
              p.line(rein, 0.008, [0.74, -0.7], [0.76, -0.5]);
              p.blob(green, [[0.76, -0.53], [0.84, -0.47], [0.85, -0.37], [0.76, -0.33], [0.68, -0.37], [0.68, -0.47]], 0.01);
              p.curve(light(look, green, 0.5), 0.012, [[0.76, -0.5], [0.77, -0.42], [0.75, -0.35]]);
            }
            for (const [hx, hy] of entry.drive === 'read' ? [] : hands.slice(0, entry.drive === 'lean' ? 2 : 1)) p.curve(rein, 0.01, [[hx, hy], [-0.36, entry.drive === 'lean' ? hy * 0.98 - 0.02 : -0.4], [0.1, -0.44], [0.45, -0.27]]);
            p.at(cx, 0, 1, (car) => drawCar(car, team, team.coat));
            drawWheel(p, cx - 0.02, -0.115, 0.115, distinct(sand, [gold, bark], 60), team.cart, run.dy * 3);
            drawRacer(p, team, entry.humour, entry.crown ? green : null);
          }, 0, way < 0);
        }
      };
      runLane(lanes[0]);
      runLane(lanes[1]);

      // The wall in the middle, with columns, posts and a statue of the first winner
      const wall = STRAIGHT - 0.1;
      place.form(withAlpha(ink, 0.18), (c) => c.roundRect(-wall - 0.08, 0.02, wall * 2 + 0.2, ISLAND + 0.1, 0.12), 0);
      place.box(stone.side, -wall, -0.06, wall * 2, 0.22, [0.02, 0.02, 0.05, 0.05]);
      place.box(stone.top, -wall, -0.12, wall * 2, 0.13, 0.04);
      for (let i = 0; i < Math.floor((wall * 2 - 0.1) / 0.22); i++) if (seen(-wall + i * 0.22, 0, 0.3)) {
        const mx = -wall + 0.08 + i * 0.22;
        place.line(pick(colors, (i % 4) / 4), 0.018, [mx, 0.1], [mx, 0.045], [mx + 0.13, 0.045], [mx + 0.13, 0.1], [mx + 0.065, 0.1], [mx + 0.065, 0.075]);
      }
      for (let i = 0; i < 7; i++) {
        const mx = -wall + 0.28 + (i * (wall * 2 - 0.56)) / 6;
        if (!seen(mx, -0.4, 0.8)) continue;
        const kind = (['posts', 'column', 'tree', 'winner', 'counter', 'column', 'posts'] as const)[i];
        if (kind === 'posts') for (const dx of [-0.13, 0.13, 0]) {
          place.poly(dx ? stone.main : colors[0], [[mx + dx - 0.055, -0.05], [mx + dx, -0.5 + Math.abs(dx)], [mx + dx + 0.055, -0.05]]);
          place.ball(gold, mx + dx, -0.5 + Math.abs(dx), 0.028);
        } else if (kind === 'column') {
          drawColumn(place, stone, mx, -0.05, 0.62);
          if (i === 1) place.at(mx, -0.7, 0.9, (urn) => {
            urn.blob(colors[(i + 1) % colors.length], [[0, 0], [0.07, -0.04], [0.1, -0.13], [0.05, -0.19], [-0.05, -0.19], [-0.1, -0.13], [-0.07, -0.04]]);
            urn.line(gold, 0.018, [-0.09, -0.11], [0.09, -0.11]);
          });
          else place.at(mx, -0.7, 0.3, (bird) => drawGoose(bird, stone.main, stone.side, stone.line, 'shout'), 0, false, 0.04);
        } else if (kind === 'winner') {
          place.box(stone.main, mx - 0.2, -0.18, 0.4, 0.14, 0.012);
          place.box(stone.top, mx - 0.23, -0.21, 0.46, 0.05, 0.012);
          place.at(mx - 0.02, -0.21, 0.72, (snail) => drawRacer(snail, { shell: [stone.main, stone.side, stone.line], body: stone.main, coat: 0, cart: rock, trim: rock, gold: stone.side }, 'smug', gold));
        } else if (kind === 'counter') {
          // Little shells count the laps
          for (const s of [-0.2, 0.2]) place.box(stone.main, mx + s - 0.022, -0.5, 0.044, 0.45, 0);
          place.box(stone.top, mx - 0.26, -0.54, 0.52, 0.05, 0.01);
          for (let k = 0; k < 4; k++) place.at(mx - 0.165 + k * 0.11, -0.59, 0.045, (shell) => drawShell(shell, k < 2 ? [gold, lerpColor(gold, ink, 0.3), lerpColor(gold, ink, 0.7)] : [stone.main, stone.side, stone.line], 3), 0, false, 0.2);
        } else drawTree(place, green, bark, mx, -0.05, 0.78, true);
      }
      runLane(lanes[2]);
      runLane(lanes[3]);

      // The near side of the arena: a low wall, and the audience from behind
      for (let k = 0; k < STEPS; k++) for (const [i, { at: [px, py], side }] of seats[k].entries()) {
        if (side !== 'front' || !seen(px, py, 0.3)) continue;
        const own = rolls(seatAt(row, col, k, i), 7);
        if (own[6] < 0.9) bust(px, py + 0.055, own, true);
        if (own[6] > 1 - arena * 0.05) treat(px, py + 0.05, own);
      }
    });
    for (const { x, y, row, col } of arenas) if (Math.abs(x) < halfX + STRAIGHT + RIM * STRETCH + 0.2 && Math.abs(y) < halfY + RIM + 0.3) drawArena(x, y, row, col);
    for (const { draw } of plants) draw();
    ctx.restore();
  },
};
