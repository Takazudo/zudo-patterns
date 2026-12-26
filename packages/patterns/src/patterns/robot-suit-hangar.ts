import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'robotSize', label: 'Robot Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'repair', label: 'Repair (ready to walk to open hatches)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'crew', label: 'Crew (night shift to full house)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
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
type Stance = keyof typeof STANCES;

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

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

const TALL = 0.25;
type Trace = (c: Ctx) => void;

interface Paint {
  main: string;
  second: string;
  joint: string;
  metal: string;
  accent: string;
  glass: string;
  shadow: string;
}

/** A plate of armour with a hard shadow on its right side */
function plate(pen: Pen, paint: Paint, color: string, points: readonly Dot[], cut = 0.62) {
  const trace: Trace = (c) => {
    for (const point of points) c.lineTo(...point);
    c.closePath();
  };
  pen.form(color, trace);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [left, right, top, low] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const at = mix(left, right, cut);
  pen.clip(trace, () => pen.facet(paint.shadow, [at + (right - left) * 0.1, top - 0.1], [at - (right - left) * 0.06, low + 0.1], [right + 0.1, low + 0.1], [right + 0.1, top - 0.1]));
}

const mirrored = (points: readonly Dot[]): Dot[] => points.map(([x, y]) => [-x, y]);

function joint(pen: Pen, paint: Paint, x: number, y: number, r: number) {
  pen.ball(paint.joint, x, y, r);
  pen.disc(paint.metal, x, y, r * 0.5);
  pen.disc(paint.joint, x, y, r * 0.2);
}

function bolts(pen: Pen, paint: Paint, ...spots: Dot[]) {
  if (pen.pixel > 90) for (const [x, y] of spots) pen.disc(paint.joint, x, y, 0.011);
}

type Mood2 = 'calm' | 'shy' | 'sleepy' | 'happy';

/** Friendly eyes of light */
function eyes(pen: Pen, paint: Paint, x: number, y: number, gap: number, r: number, mood: Mood2) {
  for (const s of [-1, 1]) {
    if (mood === 'happy') pen.arc(paint.glass, r * 0.6, x + s * gap, y + r * 0.4, r, Math.PI * 1.1, Math.PI * 1.9);
    else if (mood === 'sleepy') pen.line(paint.glass, r * 0.6, [x + s * gap - r, y], [x + s * gap + r, y]);
    else pen.disc(paint.glass, x + s * gap + (mood === 'shy' ? r * 0.3 : 0), y + (mood === 'shy' ? r * 0.5 : 0), r, r * (mood === 'shy' ? 0.8 : 1.15));
  }
}

interface Design {
  /** Height of the shoulder and how far out it is */
  shoulder: Dot;
  hip: number;
  /** Top of the head */
  top: number;
  body: (pen: Pen, paint: Paint) => void;
  head: (pen: Pen, paint: Paint, mood: Mood2) => void;
  arm: 'tube' | 'block' | 'claw' | 'ball';
  leg: 'column' | 'boot' | 'bell' | 'spring';
}

const DESIGNS: readonly Design[] = [
  { // The big barrel
    shoulder: [0.42, -1.36], hip: 0.2, top: -1.78, arm: 'ball', leg: 'boot',
    body: (pen, paint) => {
      plate(pen, paint, paint.main, [[-0.3, -1.46], [0.3, -1.46], [0.4, -1.2], [0.36, -0.88], [0.2, -0.76], [-0.2, -0.76], [-0.36, -0.88], [-0.4, -1.2]]);
      for (const y of [-0.94, -0.87]) pen.line(paint.joint, 0.014, [-0.33, y], [0.33, y]);
    },
    head: (pen, paint, mood) => {
      pen.form(paint.second, (c) => {
        c.arc(0, -1.48, 0.26, Math.PI, 0);
        c.closePath();
      });
      pen.box(paint.joint, -0.2, -1.62, 0.4, 0.12, 0.06);
      eyes(pen, paint, 0, -1.56, 0.09, 0.032, mood);
      for (const s of [-1, 1]) {
        pen.line(paint.metal, 0.022, [s * 0.12, -1.71], [s * 0.17, -1.84]);
        pen.ball(paint.accent, s * 0.17, -1.85, 0.03);
      }
    },
  },
  { // The tall one with a visor
    shoulder: [0.38, -1.42], hip: 0.16, top: -1.98, arm: 'block', leg: 'column',
    body: (pen, paint) => {
      plate(pen, paint, paint.joint, [[-0.16, -1.0], [0.16, -1.0], [0.2, -0.76], [-0.2, -0.76]]);
      plate(pen, paint, paint.main, [[-0.36, -1.5], [0.36, -1.5], [0.3, -1.12], [0.16, -0.96], [-0.16, -0.96], [-0.3, -1.12]]);
      for (const s of [-1, 1]) plate(pen, paint, paint.accent, (s > 0 ? mirrored : (p: readonly Dot[]) => p)([[-0.3, -1.46], [-0.12, -1.46], [-0.16, -1.36], [-0.28, -1.36]]));
    },
    head: (pen, paint, mood) => {
      pen.box(paint.joint, -0.06, -1.58, 0.12, 0.1);
      plate(pen, paint, paint.second, [[-0.16, -1.6], [-0.18, -1.8], [-0.09, -1.92], [0.09, -1.92], [0.18, -1.8], [0.16, -1.6], [0, -1.54]]);
      pen.box(paint.joint, -0.14, -1.79, 0.28, 0.09, 0.02);
      eyes(pen, paint, 0, -1.745, 0.065, 0.024, mood);
      pen.poly(paint.accent, [[-0.05, -1.84], [0, -1.915], [0.05, -1.84]]);
    },
  },
  { // The gentle one with long ears
    shoulder: [0.36, -1.3], hip: 0.19, top: -1.84, arm: 'tube', leg: 'bell',
    body: (pen, paint) => {
      pen.blob(paint.main, [[-0.3, -1.36], [0, -1.46], [0.3, -1.36], [0.34, -1.05], [0.26, -0.78], [0, -0.72], [-0.26, -0.78], [-0.34, -1.05]]);
      pen.clip((c) => traceSmooth(c, [[-0.3, -1.36], [0, -1.46], [0.3, -1.36], [0.34, -1.05], [0.26, -0.78], [0, -0.72], [-0.26, -0.78], [-0.34, -1.05]]), () => pen.facet(paint.shadow, [0.16, -1.5], [0.12, -0.7], [0.5, -0.7], [0.5, -1.5]));
    },
    head: (pen, paint, mood) => {
      for (const s of [-1, 1]) {
        pen.limb(paint.second, [[s * 0.14, -1.68], [s * 0.26, -1.9], [s * 0.36, -1.76]], [0.05, 0.06, 0.04]);
        joint(pen, paint, s * 0.2, -1.58, 0.045);
      }
      pen.box(paint.main, -0.2, -1.74, 0.4, 0.3, 0.12);
      pen.box(paint.joint, -0.15, -1.67, 0.3, 0.16, 0.07);
      eyes(pen, paint, 0, -1.6, 0.07, 0.03, mood);
    },
  },
  { // The crane driver's friend
    shoulder: [0.46, -1.24], hip: 0.22, top: -1.7, arm: 'claw', leg: 'spring',
    body: (pen, paint) => {
      plate(pen, paint, paint.main, [[-0.4, -1.4], [0.4, -1.4], [0.4, -0.84], [0.28, -0.74], [-0.28, -0.74], [-0.4, -0.84]]);
      pen.clip((c) => c.rect(-0.4, -0.9, 0.8, 0.09), () => {
        pen.flat(paint.accent, -0.4, -0.9, 0.8, 0.09);
        for (let i = 0; i < 9; i++) pen.facet(paint.joint, [-0.42 + i * 0.1, -0.8], [-0.37 + i * 0.1, -0.8], [-0.32 + i * 0.1, -0.91], [-0.37 + i * 0.1, -0.91]);
      });
    },
    head: (pen, paint, mood) => {
      pen.box(paint.second, -0.28, -1.62, 0.56, 0.23, 0.05);
      pen.flat(paint.shadow, 0.12, -1.62, 0.16, 0.23, 0.05);
      for (const s of [-1, 1]) {
        pen.ball(paint.metal, s * 0.12, -1.52, 0.085);
        pen.disc(paint.joint, s * 0.12, -1.52, 0.066);
      }
      eyes(pen, paint, 0, -1.52, 0.12, 0.034, mood);
      pen.box(paint.accent, -0.06, -1.7, 0.12, 0.08, [0.05, 0.05, 0, 0]);
    },
  },
  { // The one with wings like a beetle
    shoulder: [0.36, -1.4], hip: 0.15, top: -1.92, arm: 'tube', leg: 'boot',
    body: (pen, paint) => {
      for (const s of [-1, 1]) plate(pen, paint, paint.second, (s > 0 ? mirrored : (p: readonly Dot[]) => p)([[-0.2, -1.5], [-0.62, -1.76], [-0.66, -1.3], [-0.44, -0.9], [-0.2, -1.0]]));
      plate(pen, paint, paint.main, [[-0.24, -1.5], [0.24, -1.5], [0.32, -1.24], [0.14, -0.78], [-0.14, -0.78], [-0.32, -1.24]]);
    },
    head: (pen, paint, mood) => {
      plate(pen, paint, paint.main, [[-0.2, -1.56], [-0.22, -1.72], [-0.1, -1.84], [0.1, -1.84], [0.22, -1.72], [0.2, -1.56], [0.08, -1.48], [-0.08, -1.48]]);
      for (const s of [-1, 1]) pen.limb(paint.accent, [[s * 0.08, -1.82], [s * 0.2, -1.94], [s * 0.18, -2.04]], [0.028, 0.022, 0.012]);
      pen.box(paint.joint, -0.16, -1.73, 0.32, 0.14, 0.06);
      eyes(pen, paint, 0, -1.66, 0.075, 0.03, mood);
    },
  },
  { // The round kettle
    shoulder: [0.44, -1.12], hip: 0.21, top: -1.62, arm: 'ball', leg: 'spring',
    body: (pen, paint) => {
      pen.ball(paint.main, 0, -1.1, 0.42, 0.4);
      pen.clip((c) => c.ellipse(0, -1.1, 0.42, 0.4, 0, 0, TAU), () => {
        pen.disc(paint.shadow, 0.34, -0.98, 0.3, 0.5);
        pen.flat(paint.second, -0.5, -1.36, 1, 0.07);
      });
    },
    head: (pen, paint, mood) => {
      pen.form(paint.glass, (c) => {
        c.arc(0, -1.44, 0.2, Math.PI, 0);
        c.closePath();
      });
      pen.flat(paint.joint, -0.12, -1.6, 0.24, 0.12, 0.05);
      eyes(pen, paint, 0, -1.54, 0.05, 0.022, mood);
      pen.box(paint.second, -0.24, -1.46, 0.48, 0.07, 0.03);
      pen.line(paint.metal, 0.018, [0, -1.64], [0, -1.74]);
      pen.ball(paint.accent, 0, -1.76, 0.03);
    },
  },
];

function drawLeg(pen: Pen, paint: Paint, kind: Design['leg'], x: number, s: number, turnedIn: boolean) {
  const foot = turnedIn ? -0.05 : 0.05;
  if (kind === 'spring') {
    for (let i = 0; i < 7; i++) pen.box(i % 2 ? paint.metal : paint.joint, x - 0.07, -0.74 + i * 0.075, 0.14, 0.07, 0.03, 0.01);
    plate(pen, paint, paint.main, [[x - 0.16, -0.24], [x + 0.16, -0.24], [x + 0.2, 0], [x - 0.2, 0]]);
  } else if (kind === 'bell') {
    pen.limb(paint.joint, [[x * 0.9, -0.78], [x, -0.5]], [0.07, 0.06]);
    plate(pen, paint, paint.main, [[x - 0.09, -0.58], [x + 0.09, -0.58], [x + 0.19, -0.08], [x - 0.19, -0.08]]);
    pen.box(paint.second, x - 0.19 + s * foot * 0.5, -0.1, 0.38, 0.1, [0.05, 0.05, 0, 0]);
  } else if (kind === 'column') {
    plate(pen, paint, paint.second, [[x - 0.1, -0.78], [x + 0.1, -0.78], [x + 0.1, -0.46], [x - 0.1, -0.46]]);
    plate(pen, paint, paint.main, [[x - 0.12, -0.42], [x + 0.12, -0.42], [x + 0.14, -0.1], [x - 0.14, -0.1]]);
    joint(pen, paint, x, -0.44, 0.075);
    plate(pen, paint, paint.accent, [[x - 0.13 + s * foot, -0.12], [x + 0.13 + s * foot, -0.12], [x + 0.18 + s * foot, 0], [x - 0.18 + s * foot, 0]]);
  } else {
    pen.limb(paint.joint, [[x * 0.9, -0.76], [x, -0.44]], [0.08, 0.07]);
    joint(pen, paint, x, -0.5, 0.08);
    plate(pen, paint, paint.main, [[x - 0.13, -0.42], [x + 0.13, -0.42], [x + 0.17, -0.12], [x - 0.17, -0.12]]);
    plate(pen, paint, paint.second, [[x - 0.16 + s * foot, -0.16], [x + 0.16 + s * foot, -0.16], [x + 0.22 + s * foot, 0], [x - 0.22 + s * foot, 0]]);
  }
}

/** One arm; the hand is an open palm when somebody sits on it */
function drawArm(pen: Pen, paint: Paint, { arm, shoulder: [sx, sy] }: Design, s: number, hand: Dot, palm: boolean, raw: boolean) {
  const from: Dot = [s * sx, sy];
  const elbowAt: Dot = [s * (sx + 0.13), mix(sy, hand[1], 0.52)];
  const color = raw ? paint.metal : paint.main;
  const wide = arm === 'block' ? 0.085 : 0.07;
  if (arm === 'ball') for (const [a, b] of [[from, elbowAt], [elbowAt, hand]] as const) for (let i = 0; i < 4; i++) pen.ball(i % 2 ? paint.joint : paint.metal, ...between(a, b, (i + 0.5) / 4), 0.065);
  else {
    pen.limb(paint.joint, [from, elbowAt, hand], [0.05, 0.05, 0.045]);
    pen.limb(paint.second, [between(from, elbowAt, 0.2), between(from, elbowAt, 0.8)], [wide, wide]);
    pen.limb(color, [between(elbowAt, hand, 0.24), between(elbowAt, hand, 0.84)], [wide * 1.1, wide * 1.35]);
  }
  joint(pen, paint, ...elbowAt, 0.06);
  // The shoulder
  if (arm === 'block') plate(pen, paint, color, [[from[0] - 0.13, sy - 0.16], [from[0] + 0.13, sy - 0.16], [from[0] + 0.15, sy + 0.1], [from[0] - 0.15, sy + 0.1]]);
  else {
    pen.ball(color, from[0], sy, 0.14, 0.13);
    pen.clip((c) => c.ellipse(from[0], sy, 0.14, 0.13, 0, 0, TAU), () => pen.disc(paint.shadow, from[0] + 0.11, sy + 0.05, 0.12, 0.16));
  }
  const [hx, hy] = hand;
  if (palm) {
    pen.box(paint.second, hx - 0.21, hy - 0.02, 0.42, 0.1, [0.02, 0.02, 0.07, 0.07]);
    for (const k of [0, 1, 2]) pen.box(paint.metal, hx + s * (0.2 + k * 0.045) - 0.03, hy - 0.06 - k * 0.03, 0.06, 0.09, 0.02);
  } else if (arm === 'claw') for (const k of [-1, 1]) pen.limb(paint.metal, [[hx, hy], [hx + k * 0.1, hy + 0.07], [hx + k * 0.05, hy + 0.17]], [0.045, 0.04, 0.02]);
  else {
    pen.box(paint.second, hx - 0.085, hy - 0.05, 0.17, 0.13, 0.03);
    for (const k of [-1, 0, 1]) pen.box(paint.metal, hx + k * 0.055 - 0.024, hy + 0.06, 0.048, 0.08, 0.015);
  }
}

function drawNest(pen: Pen, straw: string, bird: string, bill: string) {
  for (const [dx, up] of [[-0.05, 0], [0.05, 0.015]]) {
    pen.ball(bird, dx, -0.07 - up, 0.034);
    pen.poly(bill, [[dx + 0.026, -0.085 - up], [dx + 0.065, -0.07 - up], [dx + 0.026, -0.055 - up]], 0.006);
    pen.disc(pen.look.ink, dx + 0.012, -0.08 - up, 0.007);
  }
  pen.blob(straw, [[-0.13, -0.05], [0, -0.035], [0.13, -0.05], [0.09, 0.03], [-0.09, 0.03]]);
  for (let i = 0; i < 6; i++) pen.line(lerpColor(straw, pen.look.ink, 0.35), 0.009, [-0.1 + i * 0.035, -0.02], [-0.06 + i * 0.03, 0.012]);
}

// scheme-mode: semantic — bg for the hall, foregrounds for armour, cables and overalls
export const robotSuitHangar: PatternGenerator = {
  name: 'robot-suit-hangar',
  displayName: 'Hangar of the Gentle Robots',
  description:
    'Tall friendly robots are cared for between gangways and cranes: a shoulder gets new paint, birds nest in an open chest, the crew drinks tea on a hand, one robot is shy about its feet and a small pilot cleans the eyes with a mop.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const robotSize = getParam(options, paramDefs, 'robotSize');
    const repair = getParam(options, paramDefs, 'repair');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.335, 82);
    const [slideX, slideY, firstRobot, firstHue, firstJob] = rolls(forkRand(rand), 5);
    const robotAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Colours
    const flat = (onLight: number, onDark: number) => toned(look, look.brights[0], night ? onDark : onLight);
    const cool = single ? look.brights[0] : near(look, 215, 0.5);
    const hall = night ? toned(look, lerpColor(bg, cool, 0.4), 0.17) : lerpColor(bg, cool, single ? 0.16 : 0.4);
    const girder = lerpColor(hall, night ? pale : ink, night ? 0.12 : 0.13);
    const colors = (single ? [flat(0.32, 0.74), flat(0.6, 0.5), flat(0.46, 0.62)] : look.brights).map((color) => toned(look, color, night ? 0.56 : single ? 0.4 : 0.5));
    const white = night ? toned(look, pale, 0.84) : pale;
    const steel = lerpColor(lerpColor(ink, pale, 0.62), cool, 0.12);
    const dark = lerpColor(lerpColor(ink, pale, 0.2), cool, 0.1);
    const gold = single ? white : near(look, 46, 0.74);
    const glass = single ? pale : near(look, 185, 0.84);
    const wood = single ? flat(0.6, 0.6) : near(look, 34, 0.6);

    const [stepX, stepY] = [1.72, 2.4];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * 0.5 + 0.98];
    const reach = halfX + 0.1;

    // The hall: roof beams and lamps, dots in the shade
    pen.flat(hall, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);

    const person = (row: number, col: number, k: number, x: number, y: number, stance: Stance, { mirror = false, child = false, hat, pose, held }: { mirror?: boolean; child?: boolean; hat?: Hat; pose?: Partial<Pose>; held?: Extras['held'] } = {}) => {
      const own = guestAt(row, col, k);
      const [there, hatRoll] = rolls(own, 2);
      if (k >= 10 && there > crew) return;
      const wear = wearOf(look, own, hall, colors);
      wear.legs = 'trousers';
      wear.sleeve = 0.95;
      wear.child = child;
      wear.hat = hat ?? (hatRoll < 0.4 ? 'cap' : 'none');
      if (wear.hat === 'cap') wear.hatColor = distinct(wear.hair, [gold, white, ...colors], 80);
      pen.at(x, y, TALL * (child ? 0.8 : 1), (p) => drawPerson(p, wear, { ...STANCES[stance], ...pose }, { held }), 0, mirror, 0.05);
    };
    const mug = (p: Pen) => {
      p.box(white, -0.03, -0.09, 0.1, 0.11, 0.02);
      p.curve(white, 0.025, [[0.0, -0.13], [0.04, -0.18], [0.0, -0.23]]);
    };
    const roller = (color: string) => (p: Pen) => {
      p.line(wood, 0.04, [0, 0.12], [0.06, -0.24]);
      p.box(color, -0.06, -0.36, 0.24, 0.12, 0.04);
    };
    const mop = (p: Pen) => {
      p.line(wood, 0.04, [-0.12, 0.42], [0.1, -0.34]);
      for (const k of [-1, 0, 1]) p.limb(white, [[0.1, -0.34], [0.13 + k * 0.07, -0.5]], [0.04, 0.04], 0.02);
    };
    const wrench = (p: Pen) => {
      p.line(steel, 0.05, [0, 0.06], [0.03, -0.2]);
      p.arc(steel, 0.05, 0.04, -0.27, 0.06, 0, Math.PI * 1.5);
    };

    const jobOf = (row: number, col: number) => wrap(col + row * 2 + Math.floor(firstJob * 6), 6);
    const drawRobot = (row: number, col: number, x: number, floor: number) => {
      const serial = col + row * 2;
      const index = wrap(serial * 5 + Math.floor(firstRobot * DESIGNS.length), DESIGNS.length);
      const design = DESIGNS[index];
      const hue = wrap(col * 2 + row * 3 + Math.floor(firstHue * colors.length), colors.length);
      const main = wrap(serial, 4) === 3 ? white : colors[hue];
      const second = distinct(main, [white, colors[(hue + 1) % colors.length], colors[(hue + 2) % colors.length]], 100);
      const paint: Paint = { main, second, joint: dark, metal: steel, accent: distinct(main, [gold, colors[(hue + 3) % colors.length], white], 90), glass, shadow: withAlpha(ink, 0.24) };
      const job = jobOf(row, col);
      const size = robotSize * 1.02;
      const s = (px: number, py: number): Dot => [x + px * size, floor + py * size];
      const [sx, sy] = design.shoulder;
      const mood: Mood2 = job === 3 ? 'shy' : job === 4 ? 'happy' : job === 5 ? 'sleepy' : 'calm';
      const palmHand: Dot = [sx + 0.2, -0.8];
      const restHand: Dot = job === 3 ? [-0.1, -0.6] : [-(sx + 0.1), -0.56];
      const palm = job === 1 || job === 4;
      const right: Dot = palm ? palmHand : job === 3 ? [0.1, -0.6] : [sx + 0.1, -0.56];
      const open = repair > 0.12 + wrap(serial * 0.382, 1) * 0.6;
      const raw = open && job === 0;

      pen.disc(withAlpha(ink, 0.22), x, floor + 0.01, 0.56 * size, 0.045);
      // Cables from the roof
      for (const [k, dx] of [-0.24, 0.1, 0.3].entries()) if (k / 3 < repair) pen.curve(k % 2 ? gold : dark, 0.02, [[x + dx * 1.6, floor - stepY + 0.3], [x + dx * 2 + 0.08, floor - 2.0 * size], s(dx * 1.5, sy - 0.2), s(dx, sy + 0.1)]);
      pen.at(x, floor, size, (p) => {
        for (const side of [-1, 1]) drawLeg(p, paint, design.leg, side * design.hip, side, job === 3);
        plate(p, paint, paint.second, [[-design.hip - 0.09, -0.84], [design.hip + 0.09, -0.84], [design.hip + 0.05, -0.7], [0.05, -0.62], [-0.05, -0.62], [-design.hip - 0.05, -0.7]]);
        if (job !== 3) {
          drawArm(p, paint, design, -1, restHand, false, raw);
          drawArm(p, paint, design, 1, right, palm, false);
        }
        design.body(p, paint);
        // A hatch, and who lives in it
        const cy = sy + 0.27;
        if ((open && job !== 3) || job === 2) {
          p.box(dark, -0.17, cy - 0.15, 0.34, 0.27, 0.035);
          for (const [i, y] of [-0.09, -0.04, 0.01].entries()) p.line(i % 2 ? gold : steel, 0.013, [-0.13, cy + y], [0.13, cy + y]);
          plate(p, paint, paint.main, [[0.17, cy - 0.15], [0.3, cy - 0.2], [0.3, cy + 0.08], [0.17, cy + 0.12]], 0.2);
          p.at(0, cy + 0.11, 1, (inside) => {
            if (job === 2) drawNest(inside, wood, single ? white : near(look, 210, 0.6), gold);
            else if (job === 5) inside.at(0, 0.0, 0.25, (cat) => drawCat(cat, distinct(dark, [near(look, 28, 0.6), white], 90), ink, 'sleep'), 0, false, 0.05);
            else for (const [gx, gy, r] of [[-0.06, -0.09, 0.06], [0.06, -0.06, 0.045]]) {
              for (let i = 0; i < 8; i++) inside.line(steel, 0.022, [gx, gy], polar(r * 1.25, (i * TAU) / 8, gx, gy));
              inside.disc(steel, gx, gy, r);
              inside.disc(dark, gx, gy, r * 0.4);
            }
          });
        } else {
          // An invented sign: a sun, waves or a seed
          p.ball(paint.second, 0, cy, 0.12);
          if (index % 3 === 0) for (let i = 0; i < 8; i++) p.line(paint.accent, 0.022, polar(0.05, (i * TAU) / 8, 0, cy), polar(0.09, (i * TAU) / 8, 0, cy));
          else if (index % 3 === 1) for (const k of [-0.04, 0.01, 0.06]) p.curve(paint.accent, 0.02, [[-0.07, cy + k], [-0.03, cy + k - 0.025], [0.01, cy + k], [0.05, cy + k - 0.025], [0.075, cy + k]]);
          else p.ball(paint.accent, 0, cy, 0.075, 0.035, -0.8, 0.008);
        }
        bolts(p, paint, [-0.24, sy + 0.06], [0.24, sy + 0.06], [-0.22, cy + 0.2], [0.22, cy + 0.2]);
        design.head(p, paint, mood);
        if (job === 3) {
          // Both hands try to hide the feet
          drawArm(p, paint, design, -1, restHand, false, false);
          drawArm(p, paint, design, 1, right, false, false);
          for (const side of [-1, 1]) p.disc(withAlpha(near(look, 5, 0.5), 0.6), side * 0.15, [-1.49, -1.675, -1.53, -1.44, -1.6, -1.49][index], 0.045, 0.028);
        }
      });
      const topY = design.top + (design.arm === 'claw' ? 0.02 : 0.08);
      if (job === 0) {
        // The other shoulder gets new paint
        pen.blob(paint.accent, [s(-sx - 0.12, sy - 0.05), s(-sx - 0.02, sy - 0.13), s(-sx + 0.09, sy - 0.06), s(-sx + 0.04, sy + 0.06), s(-sx - 0.08, sy + 0.05)], 0);
        const [px, py] = s(-sx - 0.3, sy + 0.24);
        for (const dx of [-0.13, 0.13]) pen.line(dark, 0.012, [px + dx, py], [px + dx, floor - stepY + 0.3]);
        pen.box(wood, px - 0.17, py, 0.34, 0.035);
        person(row, col, 1, px - 0.02, py, 'reach', { held: [null, roller(paint.accent)] });
        pen.box(steel, px - 0.14, py - 0.07, 0.07, 0.07, 0.008);
      } else if (palm) {
        const [px, py] = s(palmHand[0], palmHand[1] - 0.02);
        person(row, col, 1, px - 0.12, py, 'sit', { held: [null, mug] });
        person(row, col, 10, px + 0.15, py, 'sit', { mirror: true, held: [null, mug] });
      } else if (job === 2) person(row, col, 1, ...s(sx + 0.02, sy - 0.12), 'crouch', { mirror: true, hat: 'cap' });
      else if (job === 5) person(row, col, 1, ...s(-sx, sy - 0.13), 'sit', { child: true, mirror: true });
      if (job !== 0 && job !== 5) {
        // The small pilot has a big mop
        const [px, py] = s(-sx - 0.04, sy - 0.13);
        person(row, col, 11, px, py, 'reach', { child: true, held: [null, mop] });
      }
      if (job === 1 || job === 5) person(row, col, 12, ...s(0.02, topY + 0.02), 'sit', { child: true });
      // At the feet
      if (job === 3) person(row, col, 2, x - 0.62, floor + 0.05, 'hello', { mirror: false });
      else person(row, col, 3, x - 0.6, floor + 0.05, 'kneel', { held: [null, wrench] });
    };

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / stepY) - 1, Math.ceil((halfY - offY) / stepY) + 1];
    for (let row = firstRow; row <= lastRow; row++) {
      const floor = offY + row * stepY;
      const shift = offX + wrap(row, 2) * stepX * 0.5;
      if (floor < -halfY - 0.6 || floor - stepY > halfY + 0.4) continue;
      // Girders of the back wall and round lamps
      const bays: number[] = [];
      for (let col = Math.floor((-reach - shift) / stepX) - 1; col * stepX + shift < reach + 1.2; col++) bays.push(col);
      for (const col of bays) {
        const x = shift + (col + 0.5) * stepX;
        pen.flat(girder, x - 0.07, floor - stepY + 0.118, 0.14, stepY - 0.118);
        for (let i = 0; i < 5; i++) pen.line(hall, 0.022, [x - 0.05, floor - i * 0.42], [x + 0.05, floor - i * 0.42 - 0.2]);
        for (const side of [-1, 1]) pen.line(girder, 0.045, [x, floor - stepY + 0.75], [x + side * 0.5, floor - stepY + 0.25]);
        // Light falls from a lamp, its edge in dots
        const lampX = shift + col * stepX;
        pen.facet(withAlpha(pale, night ? 0.08 : 0.34), [lampX - 0.12, floor - stepY + 0.36], [lampX + 0.12, floor - stepY + 0.36], [lampX + 0.7, floor], [lampX - 0.7, floor]);
        for (let i = 0; i < 9; i++) for (let j = 0; j < 4; j++) pen.disc(girder, x - 0.14 + (j + (i % 2) * 0.5) * 0.08, floor - 0.04 - i * 0.06, 0.022 * (1 - i / 10));
      }
      // Crane rail with a hook
      pen.box(gold, -reach - 0.1, floor - stepY + 0.24, reach * 2 + 0.2, 0.07, 0, 0.012);
      for (let i = Math.floor((-reach - offX) / 0.16) - 1; i * 0.16 + offX < reach + 0.2; i++) pen.facet(dark, [offX + i * 0.16, floor - stepY + 0.31], [offX + i * 0.16 + 0.07, floor - stepY + 0.31], [offX + i * 0.16 + 0.12, floor - stepY + 0.24], [offX + i * 0.16 + 0.05, floor - stepY + 0.24]);
      // The gangway in front of the upper wall: floor of this hall
      pen.box(steel, -reach - 0.1, floor, reach * 2 + 0.2, 0.11);
      pen.flat(lerpColor(steel, pale, 0.4), -reach, floor + 0.005, reach * 2, 0.03);
      for (let i = Math.floor((-reach - offX) / 0.3) - 1; i * 0.3 + offX < reach + 0.2; i++) pen.disc(dark, offX + i * 0.3, floor + 0.075, 0.014);

      for (const col of bays) drawRobot(row, col, shift + col * stepX, floor);
      // Between two robots: a gangway half way up, with work and tea
      for (const col of bays) {
        const x = shift + (col + 0.5) * stepX;
        const [dy, scene] = rolls(robotAt(row, col), 2);
        const y = floor - 1.02 - dy * 0.1;
        if (Math.abs(x) > halfX + 0.8) continue;
        // A hand full of guests needs room
        const kind = [1, 4].includes(jobOf(row, col)) ? 0 : 1 + wrap(col + row * 2 + Math.floor(firstJob * 5), 3);
        if (jobOf(row, col + 1) === 0) person(row, col + 500, 14, x + 0.1, floor + 0.05, 'walk', { held: [null, (p) => p.box(gold, -0.1, 0, 0.2, 0.18, 0.02)] });
        else if (kind === 0) {
          // A spare hand hangs from the crane
          const hy = floor - 1.62;
          pen.line(dark, 0.018, [x, floor - stepY + 0.3], [x, hy - 0.12]);
          pen.arc(gold, 0.035, x, hy - 0.08, 0.05, -0.6, Math.PI * 1.2);
          pen.box(colors[wrap(col, colors.length)], x - 0.13, hy, 0.26, 0.2, 0.04);
          for (const k of [-1, 0, 1]) pen.box(steel, x + k * 0.085 - 0.034, hy + 0.18, 0.068, 0.15, 0.025);
          pen.limb(steel, [[x + 0.12, hy + 0.07], [x + 0.2, hy + 0.14]], [0.034, 0.03]);
          person(row, col + 500, 14, x + 0.02, floor + 0.05, 'point', { mirror: scene < 0.5, hat: 'cap', pose: { hands: [[-0.14, -0.5], [0.2, -1.02]] } });
        } else {
          for (const dx of [-0.2, 0.2]) pen.line(dark, 0.02, [x + dx, y], [x + dx, floor]);
          for (let i = 1; i < 11; i++) pen.line(steel, 0.016, [x + 0.1, floor - i * 0.095], [x + 0.2, floor - i * 0.095]);
          pen.line(steel, 0.016, [x + 0.1, y], [x + 0.1, floor]);
          if (kind === 1) {
            person(row, col + 500, 5, x - 0.09, y, 'sit', { held: [null, mug] });
            person(row, col + 500, 16, x + 0.13, y, 'stand', { mirror: true, pose: { hands: [[0.1, -0.5], [0.2, -0.62]], face: 1, arms: [-1, -1] }, held: [null, mug] });
          } else if (kind === 2) {
            person(row, col + 500, 5, x + 0.02, y, 'carry', { mirror: scene < 0.5, held: [null, (p) => {
              for (let i = 0; i < 8; i++) p.line(steel, 0.06, [0.02, -0.06], polar(0.2, (i * TAU) / 8, 0.02, -0.06));
              p.ball(steel, 0.02, -0.06, 0.15);
              p.disc(dark, 0.02, -0.06, 0.05);
            }] });
          } else {
            person(row, col + 500, 5, x - 0.06, y, 'wave', { child: true });
            pen.at(x + 0.13, y, 0.17, (cat) => drawCat(cat, distinct(hall, [wood, white], 80), ink, 'sit'), 0, true, 0.06);
          }
          pen.box(steel, x - 0.27, y, 0.54, 0.05);
          for (const dx of [-0.25, 0.25]) pen.line(dark, 0.014, [x + dx, y], [x + dx, y - 0.13]);
          pen.line(gold, 0.018, [x - 0.25, y - 0.13], [x + 0.25, y - 0.13]);
          person(row, col + 500, 17, x - 0.02, floor + 0.05, kind === 2 ? 'push' : 'walk', { mirror: scene > 0.5, held: kind === 1 ? [null, (p) => p.box(colors[0], -0.1, 0.0, 0.22, 0.15, 0.02)] : undefined });
        }
      }
    }
    ctx.restore();
  },
};
