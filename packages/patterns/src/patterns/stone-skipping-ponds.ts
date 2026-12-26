import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ringSize', label: 'Ring Size', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'throws', label: 'Throws (few to many)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'pond', label: 'Pond (still to full of life)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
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
    drawHead(head, wear, face, mood);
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

const TALL = 0.42;
/** Rings on the water are seen at a slant */
const SLANT = 0.4;

const THROWS = {
  wind: { hip: [-0.06, -0.42], neck: [-0.16, -0.72], hands: [[0.16, -0.8], [-0.46, -0.52]], feet: [[-0.16, 0], [0.2, 0]], arms: [-1, 1], mood: 'puff' },
  throw: { hip: [0.02, -0.4], neck: [0.12, -0.68], hands: [[-0.2, -0.62], [0.48, -0.5]], feet: [[-0.26, 0], [0.18, 0]], arms: [1, -1], mood: 'open' },
  watch: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.14, -0.46], [0.22, -0.9]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, -1], mood: 'smile' },
  proud: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -1.08], [0.26, -1.08]], feet: [[-0.12, 0], [0.12, 0]], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;

function drawWillow(pen: Pen, bark: string, leaf: string, tip: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.limb(bark, [[0, 0.02], [0.03, -0.3], [-0.04, -0.62]], [0.09, 0.055, 0.04]);
    p.limb(bark, [[0.01, -0.36], [0.16, -0.64]], [0.035, 0.02]);
    p.blob(leaf, [[-0.46, -0.6], [-0.34, -0.88], [0, -1.02], [0.36, -0.88], [0.48, -0.6], [0.2, -0.56], [-0.18, -0.54]]);
    for (let i = 0; i < 9; i++) {
      const k = i / 4 - 1;
      const long = 0.34 + ((i * 5) % 4) * 0.05;
      p.limb(i % 2 ? leaf : tip, [[k * 0.38, -0.72 + Math.abs(k) * 0.1], [k * 0.5, -0.5], [k * 0.52, -0.62 + long + 0.12]], [0.055, 0.045, 0.012], 0.012);
    }
  });
}

function drawRound(pen: Pen, bark: string, leaf: string, tip: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.limb(bark, [[0, 0.02], [0, -0.5]], [0.05, 0.03]);
    p.blob(leaf, [[-0.3, -0.5], [-0.26, -0.82], [0, -1.04], [0.26, -0.82], [0.3, -0.5], [0, -0.36]]);
    for (const [dx, dy] of [[-0.1, -0.56], [0.08, -0.68], [-0.04, -0.82], [0.14, -0.52]]) p.arc(tip, 0.022, dx, dy, 0.06, Math.PI * 1.1, Math.PI * 1.9);
  });
}

function drawReeds(pen: Pen, stem: string, head: string, x: number, y: number, size: number, count: number) {
  for (let i = 0; i < count; i++) {
    const [dx, h] = [(i - count / 2) * 0.045 * size, (0.26 + ((i * 7) % 5) * 0.045) * size];
    const lean = ((i * 3) % 5 - 2) * 0.014;
    pen.line(stem, 0.013, [x + dx, y], [x + dx + lean, y - h]);
    if (i % 3 !== 1) pen.limb(head, [[x + dx + lean, y - h], [x + dx + lean * 1.2, y - h - 0.075 * size]], [0.015 * size, 0.015 * size], 0.006);
    else pen.curve(stem, 0.018, [[x + dx, y], [x + dx - 0.03, y - h * 0.6], [x + dx - 0.09, y - h * 0.8]]);
  }
}

function drawDuck(pen: Pen, body: string, head: string, bill: string, wing: string) {
  pen.limb(head, [[0.24, -0.2], [0.3, -0.4]], [0.12, 0.11]);
  pen.blob(body, [[-0.56, -0.3], [-0.3, -0.24], [0.1, -0.28], [0.38, -0.14], [0.26, 0.05], [-0.28, 0.06], [-0.48, -0.1]]);
  pen.blob(wing, [[-0.36, -0.2], [-0.04, -0.24], [0.12, -0.12], [-0.12, -0.02]]);
  pen.ball(head, 0.32, -0.46, 0.17);
  pen.poly(bill, [[0.46, -0.54], [0.66, -0.58], [0.5, -0.46]]);
  pen.poly(bill, [[0.46, -0.44], [0.62, -0.36], [0.44, -0.38]]);
  pen.ball(pen.look.pale, 0.37, -0.52, 0.055, 0.06, 0, 0.02);
  pen.disc(pen.look.ink, 0.385, -0.52, 0.026);
}

function drawFrog(pen: Pen, green: string, belly: string, stone: string) {
  for (const s of [-1, 1]) {
    pen.limb(green, [[s * 0.2, -0.14], [s * 0.46, -0.34], [s * 0.38, -0.02], [s * 0.56, 0]], [0.11, 0.1, 0.06, 0.04]);
    pen.ball(green, s * 0.15, -0.68, 0.11);
    pen.ball(pen.look.pale, s * 0.15, -0.7, 0.065, 0.065, 0, 0.02);
    pen.disc(pen.look.ink, s * 0.13, -0.69, 0.034);
  }
  pen.blob(green, [[-0.26, 0], [-0.26, -0.3], [-0.28, -0.56], [0, -0.68], [0.28, -0.56], [0.26, -0.3], [0.26, 0], [0, 0.03]]);
  pen.disc(belly, 0, -0.18, 0.17, 0.17);
  pen.curve(pen.look.ink, 0.03, [[-0.17, -0.48], [0, -0.42], [0.17, -0.48]]);
  // The stone that it has caught sits on its knee
  pen.ball(stone, 0.47, -0.45, 0.15, 0.085, 0.1);
  pen.disc(pen.look.ink, 0.43, -0.46, 0.014);
  pen.disc(pen.look.ink, 0.51, -0.455, 0.014);
}

// scheme-mode: semantic — bg for the evening water, foregrounds for banks, rings and coats
export const stoneSkippingPonds: PatternGenerator = {
  name: 'stone-skipping-ponds',
  displayName: 'Stone Skipping Evening',
  description:
    'A calm evening for stones that jump over the pond: rings grow wherever one has touched the water, a duck is surprised, a girl holds the record, a man throws a potato and a frog has caught a stone that now sits on its knee.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ringSize = getParam(options, paramDefs, 'ringSize');
    const throws = getParam(options, paramDefs, 'throws');
    const pond = getParam(options, paramDefs, 'pond');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.355, 84);
    const [slideX, slideY, firstThrow, bend, firstThing] = rolls(forkRand(rand), 5);
    const throwAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const plantAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Colours
    const flat = (onLight: number, onDark: number) => toned(look, look.brights[0], night ? onDark : onLight);
    const blue = single ? flat(0.5, 0.3) : near(look, 212, night ? 0.3 : 0.5);
    const dusk = single ? pale : near(look, 28, 0.7);
    const water = night ? toned(look, lerpColor(bg, blue, 0.7), 0.24) : lerpColor(bg, blue, single ? 0.3 : 0.62);
    const deepWater = lerpColor(water, ink, 0.12);
    const glint = lerpColor(water, dusk, night ? 0.4 : 0.6);
    const ringTone = lerpColor(water, pale, night ? 0.7 : 0.92);
    const leaf = single ? flat(0.34, 0.5) : near(look, 130, night ? 0.4 : 0.42);
    const grass = night ? toned(look, lerpColor(bg, leaf, 0.8), 0.32) : lerpColor(lerpColor(bg, leaf, single ? 0.2 : 0.62), dusk, 0.12);
    const bark = lerpColor(single ? flat(0.24, 0.5) : near(look, 24, 0.38), ink, 0.12);
    const colors = (single ? [flat(0.24, 0.84), flat(0.52, 0.56), flat(0.38, 0.7)] : look.brights).map((color) => toned(look, color, night ? 0.58 : single ? 0.32 : 0.46));
    const stoneTone = lerpColor(lerpColor(ink, pale, 0.56), dusk, 0.1);
    const shade = withAlpha(ink, night ? 0.4 : 0.16);

    const [period, bank] = [2.36, 0.74];
    const step = 1.02;
    const offX = (slideX - 0.5) * step;
    const offY = -0.86 + (slideY - 0.5) * 0.7;
    const reach = halfX + 0.1;
    const wave = (x: number, row: number, k: number) => Math.sin(x * 1.1 + row * 2.2 + k * 2 + bend * 6) * 0.06 + Math.sin(x * 2.3 + k + row) * 0.022;
    const shore = (x: number, row: number) => offY + row * period + wave(x, row, 0);
    const farBank = (x: number, row: number) => offY + (row + 1) * period - bank + wave(x, row, 1);
    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / period) - 1, Math.ceil((halfY - offY) / period)];

    interface Someone { x: number; y: number; k: number; pose: Pose; mirror?: boolean; child?: boolean; hat?: Hat; held?: Extras['held']; chest?: Extras['chest'] }
    const person = (row: number, { x, y, k, pose, mirror = false, child = false, hat, held, chest }: Someone) => {
      const own = guestAt(row, k);
      const roll = own();
      const wear = wearOf(look, own, grass, colors);
      wear.child = child;
      wear.hat = hat ?? (roll < 0.25 ? 'straw' : roll < 0.4 ? 'cap' : 'none');
      pen.disc(shade, x, y + 0.006, 0.12, 0.022);
      pen.at(x, y, TALL * (child ? 0.76 : 1), (p) => drawPerson(p, wear, pose, { held, chest }), 0, mirror, 0.036);
    };
    const pebble = (p: Pen) => p.ball(stoneTone, 0.03, -0.02, 0.05, 0.03, 0.2);
    const potato = (p: Pen) => {
      p.ball(lerpColor(dusk, bark, 0.45), 0.04, -0.03, 0.09, 0.065, 0.4);
      for (const [dx, dy] of [[0.0, -0.04], [0.07, -0.01]]) p.disc(bark, dx, dy, 0.012);
    };

    const roles = 9;
    /** Who stands at a place of the upper (k = 0) or the lower shore (k = 1) */
    const crowd = (row: number, side: 0 | 1) => {
      const list: { x: number; i: number; role: number; way: 1 | -1; there: boolean; own: number[] }[] = [];
      for (let i = Math.floor((-reach - offX) / step) - 3; i * step + offX < reach + 3; i++) {
        const own = rolls(throwAt(row, i, side), 5);
        list.push({
          x: offX + (i + side * 0.5 + (own[0] - 0.5) * 0.3) * step,
          i,
          role: wrap(i * 2 + row * 4 + side * 5 + Math.floor(firstThrow * roles), roles),
          way: wrap(i + side, 2) ? 1 : -1,
          there: wrap(i * 0.618 + row * 0.37 + side * 0.23 + firstThrow, 1) < throws,
          own,
        });
      }
      return list;
    };
    const drawSomeone = (row: number, side: 0 | 1, { x, i, role, way, own }: ReturnType<typeof crowd>[number]) => {
      const y = side ? farBank(x, row) + 0.17 : shore(x, row) - 0.05;
      const k = i * 4 + side * 2;
      const mirror = way < 0;
      if (role === 0) {
        // The record is hers, and here is the medal
        person(row, { x, y, k, pose: THROWS.proud, child: true, chest: (p) => {
          p.poly(colors[0], [[-0.05, 0.02], [0.05, 0.02], [0, 0.14]]);
          p.ball(near(look, 46, 0.76), 0, 0.17, 0.055);
        } });
      } else if (role === 4) {
        pen.blob(lerpColor(dusk, pale, 0.4), [[x - way * 0.32, y + 0.01], [x - way * 0.34, y - 0.14], [x - way * 0.24, y - 0.19], [x - way * 0.15, y - 0.13], [x - way * 0.15, y + 0.01]]);
        for (const [dx, dy] of [[-0.28, -0.18], [-0.21, -0.19], [-0.1, -0.015]]) pen.ball(lerpColor(dusk, bark, 0.45), x + way * dx, y + dy, 0.034, 0.026);
        person(row, { x, y, k, mirror, pose: THROWS.wind, held: [null, potato] });
      } else person(row, { x, y, k, mirror, child: own[1] < 0.3, pose: role % 3 === 1 ? THROWS.wind : role % 3 === 2 ? THROWS.throw : THROWS.watch, held: [null, role % 3 === 1 ? pebble : null] });
    };

    const jettyStep = 4.3;
    const jettyAt = (i: number, row: number) => offX + (i + 0.62 + wrap(row, 2) * 0.45) * jettyStep;
    const trees = (row: number) => {
      const list: { x: number; y: number; draw: () => void }[] = [];
      for (let i = Math.floor((-reach - offX) / 0.92) - 1; i * 0.92 + offX < reach + 0.6; i++) {
        const [dx, kind, size] = rolls(plantAt(row, i, 0), 3);
        if (kind > 0.72) continue;
        const x = offX + (i + 0.3 + dx * 0.5) * 0.92;
        // A jetty needs its view
        const jetty = Math.round((x - jettyAt(0, row - 1)) / jettyStep);
        if (Math.abs(x - jettyAt(jetty, row - 1)) < 0.62) continue;
        const y = shore(x, row) - 0.27;
        const tone = lerpColor(leaf, size < 0.5 ? ink : dusk, 0.12);
        const tip = lerpColor(tone, pale, 0.28);
        list.push({ x, y, draw: () => (kind < 0.34 ? drawWillow : drawRound)(pen, bark, tone, tip, x, y, 0.62 + size * 0.2) });
      }
      return list;
    };

    pen.flat(grass, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    for (let row = firstRow; row <= lastRow; row++) {
      const surface = (c: Ctx) => {
        for (let x = -reach; x <= reach + 0.1; x += 0.08) c.lineTo(x, shore(x, row));
        for (let x = reach + 0.1; x >= -reach; x -= 0.08) c.lineTo(x, farBank(x, row));
        c.closePath();
      };
      pen.form(lerpColor(dusk, grass, 0.4), surface, 0.075, lerpColor(dusk, grass, 0.4));
      pen.form(water, surface, 0.016);
      const people = crowd(row, 0).filter(({ x, there }) => there && Math.abs(x) < reach + 0.4);
      pen.clip(surface, () => {
        // Everything on the bank stands on its head in the water
        const flipped = (at: number, draw: () => void) => {
          ctx.save();
          ctx.translate(0, at * 2);
          ctx.scale(1, -1);
          draw();
          ctx.restore();
        };
        pen.form(lerpColor(grass, water, 0.2), (c) => {
          for (let x = -reach; x <= reach + 0.1; x += 0.08) c.lineTo(x, shore(x, row) - 0.1);
          for (let x = reach + 0.1; x >= -reach; x -= 0.08) c.lineTo(x, shore(x, row) + 0.2);
          c.closePath();
        }, 0);
        for (const { x, draw } of trees(row)) flipped(shore(x, row) - 0.02, draw);
        for (const someone of people) flipped(shore(someone.x, row) - 0.03, () => drawSomeone(row, 0, someone));
        pen.flat(withAlpha(water, 0.56), -reach, offY + row * period - 0.3, reach * 2, period);
        // Evening light, and the water breaks what it shows
        for (let j = 0; j < 9; j++) for (let i = Math.floor(-reach / 0.5) - 1; i * 0.5 < reach; i++) {
          const [dx, dy, long, kind] = rolls(plantAt(row, i, 10 + j), 4);
          const [x, y] = [(i + dx) * 0.5, shore((i + dx) * 0.5, row) + 0.08 + (j + dy) * 0.17];
          const w = 0.08 + long * 0.22;
          pen.disc(kind < 0.6 ? water : kind < 0.8 ? deepWater : glint, x, y, w, 0.013 + long * 0.008);
        }
      });
      // The path of every throw: rings, smaller and closer each time
      for (const side of [0, 1] as const) for (const { x, role, way, there, own } of crowd(row, side)) {
        if (!there || (role % 3 === 0 && role !== 0) || Math.abs(x) > halfX + 3.2) continue;
        const tone = role % 2 ? lerpColor(ringTone, dusk, night ? 0.6 : 0.5) : ringTone;
        const skips = role === 0 ? 9 : 6 + Math.floor(own[2] * 2);
        const long = role === 0 ? 3.1 : 2.1 + own[3] * 0.7;
        const start: Dot = [x + way * 0.42, side ? farBank(x, row) - 0.2 : shore(x, row) + 0.26];
        const end: Dot = [start[0] + way * long, side ? shore(x + way * long, row) + 0.36 + own[4] * 0.3 : farBank(x + way * long, row) - 0.24 - own[4] * 0.3];
        const place = (t: number): Dot => {
          const [px, py] = between(start, end, t);
          return [px, py + Math.sin(t * Math.PI) * 0.16 * (side ? 1 : -1)];
        };
        const total = 1 - 0.78 ** (skips - 1);
        const spots = Array.from({ length: skips }, (_, n) => place((1 - 0.78 ** n) / total));
        for (const [n, [rx, ry]] of spots.entries()) {
          const r = ringSize * 0.29 * 0.8 ** n;
          pen.disc(n % 2 ? water : lerpColor(water, pale, 0.1), rx, ry, r, r * SLANT);
          for (const [m, share] of [1, 0.68, 0.36].entries()) if (m < 2 || n < 6) pen.stroke(m === 1 ? lerpColor(water, tone, 0.6) : tone, (m ? 0.013 : 0.022) * (0.7 + r), (c) => c.ellipse(rx, ry, r * share, r * share * SLANT, 0, 0, TAU));
          if (n + 1 < spots.length) {
            // The hop to the next ring, as a dotted line
            const [nx, ny] = spots[n + 1];
            for (let d = 1; d < 6; d++) {
              const t = d / 6;
              pen.disc(tone, mix(rx, nx, t), mix(ry, ny, t) - Math.sin(t * Math.PI) * 0.24 * 0.82 ** n, 0.0135);
            }
          }
        }
        const [lx, ly] = spots[spots.length - 1];
        const [px, py] = spots[spots.length - 2];
        const at: Dot = [mix(px, lx, 0.62), mix(py, ly, 0.62) - 0.24 * 0.82 ** (spots.length - 2) - 0.02];
        if (role === 4) pen.ball(lerpColor(dusk, bark, 0.45), ...at, 0.05, 0.036, 0.4);
        else pen.ball(role % 2 ? stoneTone : lerpColor(stoneTone, pale, 0.3), ...at, 0.044, 0.024, -0.2 * way);
      }
      // Life on the pond
      const spotStep = 1.44;
      for (let i = Math.floor((-reach - offX) / spotStep) - 1; i * spotStep + offX < reach + 0.6; i++) {
        const [dx, dy, there, flip] = rolls(plantAt(row, i, 1), 4);
        if (there > pond + 0.12) continue;
        const x = offX + (i + 0.3 + dx * 0.4) * spotStep;
        const y = shore(x, row) + 0.62 + dy * 0.42;
        const thing = wrap(i + row * 2 + Math.floor(firstThing * 4), 4);
        const mirror = flip < 0.5;
        if (thing === 0 || thing === 3) {
          for (const r of [0.2, 0.14]) pen.stroke(ringTone, 0.012, (c) => c.ellipse(x, y + 0.02, r * 1.15, r * 0.36, 0, 0, TAU));
          pen.at(x, y, 0.3, (p) => drawDuck(p, lerpColor(pale, bark, 0.24), thing ? pale : near(look, 150, 0.4), near(look, 40, 0.68), lerpColor(bark, pale, 0.3)), 0, mirror, 0.05);
          for (const [sx, sy] of [[0.0, -0.27], [0.08, -0.29], [0.15, -0.26]]) pen.line(ringTone, 0.014, [x + (mirror ? -1 : 1) * sx, y + sy], [x + (mirror ? -1 : 1) * (sx * 1.3 + 0.005), y + sy - 0.045]);
        } else {
          for (const [lx, ly, r] of [[0, 0, 0.21], [0.29, 0.07, 0.12], [-0.27, 0.08, 0.1]]) {
            pen.form(lerpColor(leaf, pale, 0.12), (c) => {
              c.ellipse(x + lx, y + ly, r, r * 0.4, 0, 0.5, TAU + 0.1);
              c.lineTo(x + lx, y + ly);
              c.closePath();
            });
          }
          if (thing === 1) pen.at(x, y, 0.29, (p) => drawFrog(p, near(look, 110, night ? 0.56 : 0.5), lerpColor(pale, leaf, 0.2), stoneTone), 0, mirror, 0.045);
          else for (let n = 0; n < 5; n++) pen.ball(n % 2 ? pale : lerpColor(pale, near(look, 340, 0.6), 0.5), x + (n - 2) * 0.034, y - 0.04 - (2 - Math.abs(n - 2)) * 0.016, 0.022, 0.055, (n - 2) * 0.4, 0.008);
        }
      }
      // A jetty with somebody whose feet hang in the evening
      for (let i = Math.floor((-reach - offX) / jettyStep) - 1; i * jettyStep + offX < reach + 1; i++) {
        const x = jettyAt(i, row);
        const y = farBank(x, row) - 0.06;
        for (const dx of [-0.17, 0.17]) for (const dy of [-0.56, -0.3, -0.04]) pen.box(lerpColor(bark, ink, 0.2), x + dx - 0.025, y + dy, 0.05, 0.16, 0.01);
        for (let n = 0; n < 12; n++) pen.box(lerpColor(bark, pale, n % 2 ? 0.34 : 0.26), x - 0.2, y - 0.64 + n * 0.062, 0.4, 0.056, 0.008);
        person(row, { x: x - 0.14, y: y - 0.42, k: i * 4 + 1001, mirror: true, pose: STANCES.perch, child: true });
        person(row, { x: x + 0.12, y: y - 0.2, k: i * 4 + 1002, pose: { ...STANCES.perch, mood: 'sleep' }, hat: 'straw' });
      }
      // Reeds on both sides, trees and people
      for (let i = Math.floor((-reach - offX) / 0.4) - 1; i * 0.4 + offX < reach + 0.2; i++) {
        const [dx, there, size, dy] = rolls(plantAt(row, i, 2), 4);
        const x = offX + (i + dx) * 0.4;
        if (there < 0.1 + pond * 0.34) drawReeds(pen, lerpColor(leaf, dusk, 0.2), bark, x, farBank(x, row) + 0.03, 0.7 + size * 0.4, 5 + Math.floor(size * 4));
        else if (dy < 0.6) {
          const gy = farBank(x, row) + 0.12 + dy * 0.8;
          for (const s of [-1, 0, 1]) pen.line(lerpColor(grass, leaf, 0.7), 0.014, [x, gy], [x + s * 0.03, gy - 0.06 + Math.abs(s) * 0.015]);
        }
      }
      for (const { draw } of trees(row + 1)) draw();
      for (const someone of crowd(row, 1)) if (someone.there && Math.abs(someone.x) < reach + 0.4) drawSomeone(row, 1, someone);
      for (const someone of crowd(row + 1, 0)) if (someone.there && Math.abs(someone.x) < reach + 0.4) drawSomeone(row + 1, 0, someone);
    }
    ctx.restore();
  },
};
