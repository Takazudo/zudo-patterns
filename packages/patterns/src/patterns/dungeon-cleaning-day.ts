import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'corridorWidth', label: 'Corridor Width', min: 0.8, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rooms', label: 'Rooms', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'cleaning', label: 'Cleaning', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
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

/** Poses of a person who is one unit tall. The far hand and foot come first; y = 0 is the ground or the seat. */
const STANCES = {
  hips: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.09, -0.5], [0.09, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0 },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.14, -0.5], [0.2, -0.53]], feet: [[-0.17, -0.03], [0.15, 0]] },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.48], [0.3, -0.9]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  offer: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.27, -0.6], [0.29, -0.62]], feet: [[-0.09, 0], [0.09, 0]] },
  lift: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.17, -1.03], [0.2, -1.0]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1], nod: -0.15 },
  /** On a seat or an edge, the legs hang down */
  sit: { hip: [0, -0.06], neck: [-0.01, -0.4], hands: [[0.2, -0.22], [0.2, -0.26]], feet: [[0.26, 0.2], [0.2, 0.22]] },
  kneel: { hip: [-0.06, -0.2], neck: [0.04, -0.52], hands: [[0.27, -0.2], [0.3, -0.24]], feet: [[-0.2, -0.02], [-0.25, 0]], nod: 0.18 },
} as const satisfies Record<string, Pose>;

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

interface Things {
  /** Tops, fronts and shaded sides of the walls */
  top: string;
  front: string;
  side: string;
  dirty: string;
  clean: string;
  glow: string;
  flame: string;
  wood: string;
  white: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  plum: string;
  coal: string;
  steel: string;
  bone: string;
  foam: string;
  goblin: string;
  dragon: string;
  belly: string;
}

// ── The dungeon from above at a slant: u runs to the right, v towards us, z is up ─────────

const LEAN = -0.3;
const FLAT = 0.66;
const WALL = 0.34;
const TALL = 0.48;
const plan = (u: number, v: number, z = 0): Dot => [u + v * LEAN, v * FLAT - z];

function wallBlock(pen: Pen, things: Things, u0: number, v0: number, u1: number, v1: number, tone: number, detail: boolean) {
  const top = tone < 0.3 ? deep(pen.look, things.top, 0.09) : tone > 0.75 ? light(pen.look, things.top, 0.3) : things.top;
  pen.poly(things.side, [plan(u1, v0, TALL), plan(u1, v1, TALL), plan(u1, v1), plan(u1, v0)]);
  pen.poly(things.front, [plan(u0, v1, TALL), plan(u1, v1, TALL), plan(u1, v1), plan(u0, v1)]);
  if (detail) {
    const joint = deep(pen.look, things.front, 0.4);
    const half = TALL / 2;
    pen.line(joint, 0.022, plan(u0, v1, half), plan(u1, v1, half));
    for (let s = Math.ceil(u0 / 0.36) * 0.36; s < u1 - 0.05; s += 0.36) if (s > u0 + 0.05) pen.line(joint, 0.022, plan(s, v1, half), plan(s, v1, TALL));
    for (let s = Math.ceil(u0 / 0.36 - 0.5) * 0.36 + 0.18; s < u1 - 0.05; s += 0.36) if (s > u0 + 0.05) pen.line(joint, 0.022, plan(s, v1), plan(s, v1, half));
  }
  pen.poly(top, [plan(u0, v0, TALL), plan(u1, v0, TALL), plan(u1, v1, TALL), plan(u0, v1, TALL)]);
}

// ── Tools ─────────

const mop = (things: Things): ((pen: Pen) => void) => (hand) => {
  hand.line(things.wood, 0.045, [-0.14, -0.46], [0.2, 0.52]);
  for (const k of [-0.13, -0.06, 0.01, 0.08, 0.15]) hand.limb(things.white, [[0.2, 0.48], [0.2 + k, 0.62]], [0.035, 0.03], 0.02);
};

const broom = (things: Things): ((pen: Pen) => void) => (hand) => {
  hand.line(things.wood, 0.045, [-0.12, -0.42], [0.17, 0.4]);
  hand.poly(things.gold, [[0.12, 0.36], [0.22, 0.33], [0.36, 0.56], [0.12, 0.64]], 0.02);
  hand.line(things.red, 0.035, [0.12, 0.42], [0.25, 0.38]);
};

const duster = (pen: Pen, things: Things, color: string, x: number, y: number, size: number, turn: number) => pen.at(x, y, size, (p) => {
  p.line(things.wood, 0.07, [0, 0.3], [0, -0.1]);
  for (const a of [-2.7, -0.44, -2.3, -0.84, -1.95, -1.2, -1.57]) p.limb(a < -1.6 ? color : light(p.look, color, 0.3), [[0, -0.1], polar(0.36, a, 0, -0.16)], [0.06, 0.12], 0.025);
}, turn);

function bucket(pen: Pen, things: Things, x: number, y: number, size = 1, color = things.steel) {
  pen.at(x, y, size, (p) => {
    p.stroke(things.coal, 0.03, (c) => c.arc(0, -0.27, 0.17, Math.PI * 1.08, Math.PI * 1.92));
    p.poly(color, [[-0.19, -0.27], [0.19, -0.27], [0.13, 0], [-0.13, 0]]);
    p.ball(things.foam, 0, -0.28, 0.18, 0.06);
    for (const [dx, dy, r] of [[-0.08, -0.32, 0.07], [0.06, -0.33, 0.08], [0, -0.39, 0.055]]) p.ball(things.foam, dx, dy, r, r, 0, 0.012);
  });
}

const bubbles = (pen: Pen, things: Things, spots: readonly (readonly [number, number, number])[]) => {
  for (const [x, y, r] of spots) {
    pen.ball(withAlpha(things.foam, 0.55), x, y, r, r, 0, 0);
    pen.arc(things.white, 0.022, x, y, r, 0, TAU);
    pen.arc(things.white, 0.03, x, y, r * 0.6, 3.5, 4.5);
  }
};

const twinkle = (pen: Pen, color: string, x: number, y: number, r: number) => pen.form(color, (c) => {
  for (let i = 0; i < 8; i++) c.lineTo(...polar(i % 2 ? r * 0.24 : r, (i / 8) * TAU, x, y));
  c.closePath();
}, 0);

// ── Who lives here ─────────

type Draw = (pen: Pen) => void;

/** A knotted kerchief on a head of radius one */
const kerchief = (pen: Pen, color: string, dot: string) => {
  pen.form(color, (c) => {
    c.moveTo(-1.06, -0.3);
    c.bezierCurveTo(-1.1, -1.5, 1.1, -1.5, 1.06, -0.3);
    c.quadraticCurveTo(0, -0.74, -1.06, -0.3);
  });
  pen.blob(color, [[-0.98, -0.34], [-1.5, -0.5], [-1.4, -0.1], [-1.56, 0.26], [-1, 0]]);
  for (const [x, y] of [[-0.6, -0.72], [-0.1, -0.95], [0.42, -0.82], [0.1, -0.7]]) pen.disc(dot, x, y, 0.1);
};

function knightHead(pen: Pen, things: Things, plume: string, open: boolean) {
  pen.limb(plume, [[0, -1.1], [-0.5, -1.75], [-1.3, -1.6], [-1.6, -0.9]], [0.2, 0.32, 0.3, 0.1]);
  if (open) {
    // The visor is up, so that the face gets some air
    pen.form(things.steel, (c) => {
      c.moveTo(-1.08, 0.55);
      c.bezierCurveTo(-1.3, -1.55, 1.2, -1.55, 1.06, -0.4);
      c.quadraticCurveTo(0.2, -0.56, -0.24, -0.34);
      c.quadraticCurveTo(-0.4, 0.3, -0.3, 0.9);
      c.quadraticCurveTo(-0.8, 0.9, -1.08, 0.55);
    });
    pen.blob(lerpColor(things.steel, things.white, 0.4), [[-0.1, -0.7], [0.5, -1.32], [1.35, -1.2], [1.16, -0.6], [0.5, -0.5]]);
    return;
  }
  pen.form(things.steel, (c) => {
    c.moveTo(-1.1, 0.8);
    c.bezierCurveTo(-1.35, -1.55, 1.25, -1.55, 1.16, 0.1);
    c.quadraticCurveTo(1.1, 0.8, 0.5, 1.05);
    c.quadraticCurveTo(-0.5, 1.1, -1.1, 0.8);
  });
  pen.line(things.coal, 0.17, [0.1, -0.16], [1.02, -0.16]);
  for (const x of [0.34, 0.6, 0.86]) pen.line(things.coal, 0.08, [x, 0.3], [x - 0.02, 0.62]);
}

const goblinHead = (pen: Pen, color: string) => {
  for (const s of [-1, 1]) pen.poly(color, [[s * 0.8, -0.24], [s * 1.95, -0.62], [s * 0.9, 0.36]]);
  pen.ball(deep(pen.look, color, 0.14), 0.1, 0.24, 0.2, 0.24);
};

/** Bones of a friendly kind. The arm is left out when it hangs on the line. */
function skeleton(pen: Pen, things: Things, apron: string, far: Dot, near2: Dot | null) {
  const { bone, coal } = things;
  const bar = (width: number, ...dots: Dot[]) => {
    pen.line(coal, width + 0.035, ...dots);
    pen.line(bone, width, ...dots);
    for (const [x, y] of dots) pen.disc(bone, x, y, width * 0.62);
  };
  const arm = (hand: Dot, side: number) => {
    const from: Dot = [side * 0.1, -0.72];
    bar(0.045, from, elbow(from, hand, 0.17, 0.16, side), hand);
    for (const k of [-0.03, 0, 0.03]) pen.line(bone, 0.022, hand, [hand[0] + k, hand[1] - 0.055]);
  };
  for (const s of [-1, 1]) {
    bar(0.05, [s * 0.06, -0.4], [s * 0.09, -0.21], [s * 0.08, -0.02]);
    pen.limb(bone, [[s * 0.07, -0.015], [s * 0.17, 0]], [0.028, 0.024]);
  }
  bar(0.045, [0, -0.78], [0, -0.42]);
  arm(far, -1);
  for (const [y, w] of [[-0.7, 0.13], [-0.62, 0.14], [-0.54, 0.11]]) {
    pen.stroke(coal, 0.055, (c) => c.ellipse(0, y - 0.03, w, 0.06, 0, 0.1, Math.PI - 0.1));
    pen.stroke(bone, 0.032, (c) => c.ellipse(0, y - 0.03, w, 0.06, 0, 0.1, Math.PI - 0.1));
  }
  pen.form(apron, (c) => {
    c.moveTo(-0.13, -0.46);
    c.lineTo(0.13, -0.46);
    c.quadraticCurveTo(0.2, -0.3, 0.16, -0.16);
    c.quadraticCurveTo(0, -0.12, -0.16, -0.16);
    c.quadraticCurveTo(-0.2, -0.3, -0.13, -0.46);
  });
  if (near2) arm(near2, 1);
  else pen.ball(bone, 0.11, -0.72, 0.034);
  pen.at(0, -0.93, 0.15, (h) => {
    h.box(bone, -0.5, 0.3, 1, 0.62, 0.26);
    h.ball(bone, 0, -0.1, 0.98, 0.88);
    h.flat(bone, -0.46, 0.3, 0.92, 0.36);
    for (const s of [-1, 1]) {
      h.disc(coal, s * 0.38, 0, 0.2, 0.24);
      h.disc(h.look.single ? bone : near(h.look, 352, 0.68), s * 0.68, 0.32, 0.16, 0.1);
    }
    h.stroke(coal, 0.09, (c) => c.arc(0, 0.38, 0.34, 0.3, Math.PI - 0.3));
    for (const x of [-0.14, 0.14]) h.line(coal, 0.05, [x, 0.62], [x, 0.78]);
  }, 0, false, 0.12);
}

function ghost(pen: Pen, things: Things, mood: 'smile' | 'shut' | 'open', arms: number) {
  const body = lerpColor(things.white, things.blue, 0.06);
  for (const s of [-1, 1]) pen.limb(body, [[s * 0.2, -0.5], [s * 0.4, -0.5 - arms * 0.24], [s * 0.46, -0.52 - arms * 0.4]], [0.11, 0.08, 0.06]);
  pen.form(body, (c) => {
    c.moveTo(-0.32, 0);
    c.bezierCurveTo(-0.36, -1.24, 0.36, -1.24, 0.32, 0);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.24 - i * 0.16, i % 2 ? 0.1 : -0.13, 0.16 - i * 0.16, 0);
    c.closePath();
  });
  for (const s of [-1, 1]) {
    if (mood === 'shut') pen.arc(things.coal, 0.032, s * 0.11, -0.58, 0.05, Math.PI, TAU);
    else pen.disc(things.coal, s * 0.11, -0.6, 0.034, 0.05);
    pen.disc(near(pen.look, 352, 0.7), s * 0.19, -0.5, 0.045, 0.028);
  }
  if (mood === 'open') pen.disc(things.coal, 0, -0.47, 0.04, 0.05);
  else pen.arc(things.coal, 0.026, 0, -0.52, 0.06, 0.3, Math.PI - 0.3);
}

function spider(pen: Pen, things: Things, color: string, sign: number, tone: string) {
  for (const s of [-1, 1]) for (const [k, x, y] of [[0, 0.5, -0.36], [1, 0.58, -0.16], [2, 0.44, 0.0]]) pen.curve(things.coal, 0.045, [[s * 0.12, -0.26], [s * (x - 0.14), -0.44 + k * 0.1], [s * x, y * 0.4 + 0.02 * k]]);
  // The placard only has a small drawing
  pen.line(things.wood, 0.05, [0.3, -0.3], [0.36, -1.02]);
  pen.curve(things.coal, 0.045, [[0.12, -0.3], [0.26, -0.44], [0.32, -0.52]]);
  pen.at(0.38, -1.2, 1, (board) => {
    board.box(things.white, -0.33, -0.25, 0.66, 0.46, 0.03);
    if (sign === 0) {
      for (let i = 0; i < 4; i++) board.line(tone, 0.025, polar(0.17, (i * Math.PI) / 4, 0, -0.02), polar(0.17, (i * Math.PI) / 4 + Math.PI, 0, -0.02));
      for (const r of [0.07, 0.13]) board.stroke(tone, 0.022, (c) => {
        for (let i = 0; i <= 8; i++) c.lineTo(...polar(r, (i * Math.PI) / 4, 0, -0.02));
      });
    } else if (sign === 1) {
      board.line(tone, 0.04, [-0.14, -0.16], [0.06, 0.04]);
      board.poly(tone, [[0.02, 0.06], [0.1, -0.02], [0.2, 0.12], [0.1, 0.17]], 0);
      board.line(things.red, 0.045, [0.2, -0.18], [-0.2, 0.14]);
    } else board.form(tone, (c) => {
      c.moveTo(0, 0.14);
      c.bezierCurveTo(-0.3, -0.06, -0.12, -0.26, 0, -0.1);
      c.bezierCurveTo(0.12, -0.26, 0.3, -0.06, 0, 0.14);
    }, 0);
  }, 0.06);
  pen.ball(color, 0, -0.3, 0.22, 0.2);
  pen.arc(light(pen.look, color, 0.4), 0.03, 0, -0.3, 0.13, 3.5, 5.9);
  for (const s of [-1, 1]) {
    pen.ball(things.white, s * 0.075, -0.3, 0.06, 0.065, 0, 0.014);
    pen.disc(things.coal, s * 0.065, -0.29, 0.028);
  }
  pen.arc(things.white, 0.024, 0, -0.17, 0.05, Math.PI * 1.15, Math.PI * 1.85);
}

/** Hangs from y = 0 or flies about it */
function bat(pen: Pen, things: Things, color: string, scarf: string, flies: boolean) {
  const head = (p: Pen) => p.at(0, 0, 0.19, (h) => {
    for (const s of [-1, 1]) h.poly(color, [[s * 0.3, -0.8], [s * 0.9, -1.6], [s * 0.96, -0.2]]);
    h.ball(color, 0, 0, 1, 0.92);
    for (const s of [-1, 1]) h.disc(things.white, s * 0.36, 0.02, 0.17, 0.2);
    for (const s of [-1, 1]) h.disc(things.coal, s * 0.33, 0.05, 0.09, 0.11);
    h.arc(things.white, 0.09, 0, 0.3, 0.26, 0.3, Math.PI - 0.3);
    kerchief(h, scarf, things.white);
  }, 0, false, 0.11);
  if (flies) {
    for (const s of [-1, 1]) pen.form(color, (c) => {
      c.moveTo(s * 0.06, -0.1);
      c.quadraticCurveTo(s * 0.4, -0.52, s * 0.8, -0.3);
      c.quadraticCurveTo(s * 0.64, -0.2, s * 0.62, -0.02);
      c.quadraticCurveTo(s * 0.48, -0.1, s * 0.4, 0.08);
      c.quadraticCurveTo(s * 0.26, -0.02, s * 0.08, 0.16);
      c.closePath();
    });
    pen.ball(color, 0, 0.06, 0.13, 0.2);
    pen.at(0, -0.2, 1, head);
    duster(pen, things, things.red, 0.05, 0.42, 0.6, Math.PI);
    return;
  }
  for (const s of [-1, 1]) pen.line(things.coal, 0.03, [s * 0.05, 0], [s * 0.05, 0.14]);
  pen.blob(color, [[-0.09, 0.08], [0.09, 0.08], [0.22, 0.34], [0.12, 0.6], [-0.12, 0.6], [-0.22, 0.34]]);
  pen.curve(deep(pen.look, color, 0.4), 0.026, [[-0.02, 0.14], [0.04, 0.34], [-0.01, 0.58]]);
  pen.at(0, 0.7, 1, (p) => head(p), Math.PI);
}

/** Leaves a clean track wherever it goes */
function slime(pen: Pen, things: Things) {
  const jelly = things.goblin;
  pen.form(jelly, (c) => {
    c.moveTo(-0.5, 0.02);
    c.bezierCurveTo(-0.62, -0.2, -0.36, -0.3, -0.34, -0.42);
    c.bezierCurveTo(-0.24, -0.84, 0.3, -0.84, 0.36, -0.4);
    c.bezierCurveTo(0.4, -0.24, 0.64, -0.2, 0.5, 0.02);
    c.closePath();
  });
  pen.disc(light(pen.look, jelly, 0.55), -0.14, -0.5, 0.09, 0.06, -0.6);
  for (const s of [-1, 1]) pen.disc(things.coal, 0.08 + s * 0.13, -0.36, 0.045, 0.06);
  pen.arc(things.coal, 0.035, 0.08, -0.26, 0.09, 0.2, Math.PI - 0.2);
  pen.box(things.gold, 0.3, -0.18, 0.34, 0.16, 0.04);
  for (const [x, y] of [[0.38, -0.12], [0.5, -0.08], [0.56, -0.14]]) pen.disc(deep(pen.look, things.gold, 0.35), x, y, 0.02);
}

/** A chest with teeth, and it brushes them */
function mimic(pen: Pen, things: Things) {
  pen.box(things.wood, -0.46, -0.36, 0.92, 0.36, 0.03);
  pen.form(things.coal, (c) => c.rect(-0.44, -0.5, 0.88, 0.18), 0);
  pen.form(near(pen.look, 352, 0.56), (c) => c.ellipse(0.06, -0.34, 0.26, 0.09, 0, 0, TAU), 0.012);
  for (let i = 0; i < 7; i++) pen.poly(things.white, [[-0.42 + i * 0.12, -0.37], [-0.31 + i * 0.12, -0.37], [-0.36 + i * 0.12, -0.47]], 0.012);
  pen.form(things.wood, (c) => {
    c.moveTo(-0.48, -0.5);
    c.quadraticCurveTo(-0.5, -0.86, 0, -0.86);
    c.quadraticCurveTo(0.5, -0.86, 0.48, -0.5);
    c.closePath();
  });
  for (let i = 0; i < 7; i++) pen.poly(things.white, [[-0.42 + i * 0.12, -0.51], [-0.31 + i * 0.12, -0.51], [-0.36 + i * 0.12, -0.41]], 0.012);
  for (const x of [-0.38, 0.3]) for (const [y, h] of [[-0.77, 0.26], [-0.35, 0.34]]) pen.box(things.gold, x, y, 0.09, h, 0, 0.012);
  for (const s of [-1, 1]) {
    pen.ball(things.white, s * 0.14, -0.68, 0.075, 0.08, 0, 0.014);
    pen.disc(things.coal, s * 0.12, -0.67, 0.035);
  }
  pen.limb(things.blue, [[0.84, -0.56], [0.42, -0.42]], [0.04, 0.035]);
  pen.box(things.white, 0.12, -0.5, 0.26, 0.1, 0.02, 0.014);
  for (const [x, y, r] of [[0.02, -0.4, 0.07], [0.14, -0.36, 0.06], [-0.08, -0.36, 0.05]]) pen.ball(things.foam, x, y, r, r, 0, 0.01);
}

/** About four units long, looks to the right, with a duster on its tail */
function dragon(pen: Pen, things: Things, scarf: string) {
  const { look } = pen;
  const { dragon: hide, belly } = things;
  const dark = deep(look, hide, 0.24);
  const spine: readonly Dot[] = [[-1.5, -2.1], [-1.92, -1.5], [-1.8, -0.7], [-1.0, -0.42], [-0.1, -0.74], [0.6, -0.86], [1.02, -1.5], [1.24, -2.0]];
  const wide = [0.05, 0.1, 0.17, 0.3, 0.5, 0.44, 0.25, 0.22];
  pen.disc(withAlpha(things.coal, 0.35), 0, 0.02, 1.9, 0.2);
  // Far legs and wing
  for (const x of [-0.3, 0.74]) pen.limb(dark, [[x, -0.5], [x + 0.1, -0.2], [x + 0.06, -0.04]], [0.22, 0.14, 0.12]);
  const wing = (dx: number, color: string) => pen.form(color, (c) => {
    c.moveTo(0.1 + dx, -0.98);
    c.quadraticCurveTo(-0.1 + dx, -1.9, -0.72 + dx, -2.04);
    c.quadraticCurveTo(-0.62 + dx, -1.7, -0.86 + dx, -1.5);
    c.quadraticCurveTo(-0.5 + dx, -1.5, -0.56 + dx, -1.16);
    c.quadraticCurveTo(-0.3 + dx, -1.24, -0.24 + dx, -0.92);
    c.closePath();
  });
  wing(0.24, dark);
  // Teeth of the back
  const spots = sampleLimb(spine, wide, 5);
  for (let i = 4; i < spots.length - 3; i += 2) {
    const [[ax, ay], [x, y, w], [bx, by]] = [spots[i - 1], spots[i], spots[i + 1]];
    const a = Math.atan2(by - ay, bx - ax) - Math.PI / 2;
    const r = 0.07 + w * 0.22;
    pen.poly(things.gold, [polar(w - 0.02, a - r / (w + 0.1), x, y), polar(w + r * 1.6, a - 0.1, x, y), polar(w - 0.02, a + r / (w + 0.1), x, y)]);
  }
  pen.limb(hide, spine, wide);
  // Belly plates
  pen.limb(belly, [[-0.4, -0.36], [0.2, -0.34], [0.78, -0.62], [1.12, -1.2], [1.3, -1.72]], [0.06, 0.13, 0.18, 0.13, 0.08], 0);
  for (const [x, y, dx, dy] of [[-0.1, -0.35, 0.02, 0.2], [0.24, -0.36, 0.05, 0.24], [0.56, -0.48, 0.13, 0.24], [0.8, -0.72, 0.22, 0.16], [0.98, -1.02, 0.24, 0.1], [1.12, -1.34, 0.2, 0.04]]) pen.line(deep(look, belly, 0.3), 0.025, [x - dx * 0.4, y - dy * 0.35], [x + dx * 0.7, y + dy * 0.7]);
  for (const [x, y, r] of [[-0.5, -0.86, 0.08], [-0.14, -1.04, 0.1], [0.16, -0.8, 0.07], [-0.9, -0.52, 0.07], [0.62, -1.02, 0.08]]) pen.disc(dark, x, y, r, r * 0.8);
  for (const x of [-0.58, 0.46]) {
    pen.limb(hide, [[x, -0.58], [x + 0.14, -0.26], [x + 0.06, -0.06]], [0.28, 0.17, 0.14]);
    pen.ball(hide, x + 0.16, -0.05, 0.22, 0.1);
    for (const k of [0.04, 0.16, 0.28]) pen.disc(things.white, x + k + 0.04, -0.02, 0.035, 0.03);
  }
  wing(0, lerpColor(hide, things.gold, 0.34));
  for (const [x, y] of [[-0.86, -1.5], [-0.56, -1.16]]) pen.line(dark, 0.025, [0.02, -1.14], [x + 0.06, y + 0.02]);
  duster(pen, things, things.red, -1.47, -2.24, 1.15, 0.5);
  // The head
  pen.at(1.32, -2.08, 1, (h) => {
    for (const s of [0, 1]) h.limb(things.gold, [[-0.1 + s * 0.18, -0.2], [-0.24 + s * 0.2, -0.5], [-0.12 + s * 0.2, -0.64]], [0.06, 0.045, 0.015]);
    h.limb(hide, [[-0.32, 0.02], [-0.5, -0.1]], [0.09, 0.03]);
    h.blob(hide, [[-0.34, 0.02], [-0.2, -0.3], [0.16, -0.32], [0.34, -0.12], [0.74, -0.14], [0.86, 0.08], [0.7, 0.26], [0.2, 0.3], [-0.2, 0.26]]);
    h.curve(things.coal, 0.032, [[0.82, 0.12], [0.56, 0.17], [0.3, 0.14], [0.2, 0.06]]);
    for (const x of [0.44, 0.6]) h.poly(things.white, [[x, 0.16], [x + 0.08, 0.16], [x + 0.04, 0.24]], 0.012);
    h.disc(things.coal, 0.74, -0.03, 0.025, 0.035);
    h.ball(things.white, 0.1, -0.12, 0.1, 0.11, 0, 0.018);
    h.disc(things.coal, 0.13, -0.11, 0.045, 0.06);
    h.disc(near(look, 352, 0.62), 0.12, 0.08, 0.09, 0.05);
    h.at(-0.02, -0.02, 0.33, (k) => kerchief(k, scarf, things.white), -0.14, false, 0.08);
  });
}

// ── What happens in the rooms ─────────

interface Room {
  pen: Pen;
  things: Things;
  /** Half the width and half the depth of the floor */
  halfU: number;
  halfV: number;
  /** Colour of the dragon, if one lives here */
  hide: string;
  person: (key: number, u: number, v: number, pose: Pose, mirror?: boolean, extra?: Extras, kind?: 'cook' | 'knight' | 'open' | 'goblin', size?: number) => void;
  /** Something that stands on the floor */
  stand: (u: number, v: number, size: number, draw: Draw, mirror?: boolean) => void;
  shade: (u: number, v: number, wide: number) => void;
}

const clothesline = (pen: Pen, things: Things, a: Dot, b: Dot, sag: number): ((t: number) => Dot) => {
  const at = (t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) + Math.sin(t * Math.PI) * sag];
  for (const [x, y] of [a, b]) {
    pen.limb(things.wood, [[x, y + 1.55], [x, y - 0.06]], [0.045, 0.04]);
    pen.disc(things.wood, x, y + 1.55, 0.13, 0.05);
  }
  pen.curve(things.white, 0.028, Array.from({ length: 9 }, (_, i) => at(i / 8)));
  return at;
};
const peg = (pen: Pen, color: string, [x, y]: Dot) => pen.flat(color, x - 0.025, y - 0.07, 0.05, 0.14, 0.015);

function bonePiece(pen: Pen, things: Things, x: number, y: number, long: number, turn = 0) {
  pen.at(x, y, 1, (p) => {
    const ends = (more: number, color: string) => {
      for (const [dx, dy] of [[-0.035, 0], [0.035, 0], [-0.035, long], [0.035, long]]) p.disc(color, dx, dy, 0.045 + more);
      p.line(color, 0.055 + more * 2, [0, 0], [0, long]);
    };
    ends(0.018, things.coal);
    ends(0, things.bone);
  }, turn);
}

/** The dragon dusts with its tail */
function dragonRoom({ pen, things, person, stand, halfU, halfV, hide }: Room) {
  stand(0.1, halfV * 0.12, 1.12, (p) => dragon(p, { ...things, dragon: hide }, hide === things.dragon ? things.blue : things.red));
  person(0, -halfU + 0.5, halfV * 0.52, { ...STANCES.offer, hands: [[0.18, -0.52], [0.22, -0.68]], mood: 'laugh' }, false, { held: [null, mop(things)] });
  bubbles(pen, things, [[2.2, -1.5, 0.13], [2.4, -2.0, 0.09], [2.06, -0.96, 0.08]]);
  stand(halfU - 0.4, halfV * 0.7, 1, (p) => bucket(p, things, 0, 0, 1.05, things.red));
}

const SCENES: readonly ((room: Room) => void)[] = [
  // Skeletons hang their bones on the line
  ({ pen, things, stand, halfU, halfV }) => {
    const w = Math.min(1.8, halfU - 0.3);
    const at = clothesline(pen, things, [-w - 0.1, -1.72], [w + 0.1, -1.72], 0.16);
    [0.1, 0.22, 0.36, 0.64, 0.78, 0.9].forEach((t, i) => {
      const [x, y] = at(t);
      if (i === 2) {
        // Ribs dry as one piece
        pen.line(things.coal, 0.08, [x, y], [x, y + 0.52]);
        pen.line(things.bone, 0.05, [x, y], [x, y + 0.52]);
        for (const k of [0.12, 0.24, 0.36]) {
          pen.stroke(things.coal, 0.075, (c) => c.ellipse(x, y + k, 0.19 - k * 0.12, 0.08, 0, 0.05, Math.PI - 0.05));
          pen.stroke(things.bone, 0.045, (c) => c.ellipse(x, y + k, 0.19 - k * 0.12, 0.08, 0, 0.05, Math.PI - 0.05));
        }
      } else bonePiece(pen, things, x, y + 0.06, i % 2 ? 0.34 : 0.5, (i % 3) * 0.08 - 0.08);
      peg(pen, i % 2 ? things.red : things.gold, [x, y]);
    });
    stand(-w * 0.5, halfV * 0.05, 1.12, (p) => skeleton(p, things, things.red, [-0.16, -0.46], [0.2, -1.1]));
    stand(w * 0.42, halfV * 0.12, 1.12, (p) => skeleton(p, things, things.blue, [-0.24, -1.06], null));
    stand(w * 0.02, halfV * 0.6, 1, (p) => {
      p.form(things.wood, (c) => {
        c.moveTo(-0.36, -0.28);
        c.lineTo(0.36, -0.28);
        c.quadraticCurveTo(0.32, 0.02, 0, 0.02);
        c.quadraticCurveTo(-0.32, 0.02, -0.36, -0.28);
      });
      for (const [x, a] of [[-0.18, -0.5], [0.02, 0.1], [0.2, 0.6]]) bonePiece(p, things, x, -0.52, 0.3, a);
      p.box(things.wood, -0.4, -0.32, 0.8, 0.1, 0.04);
    });
  },
  // The ghost is in the wash, and another one already dries
  ({ pen, things, person, stand, halfU, halfV }) => {
    const w = Math.min(1.8, halfU - 0.3);
    const at = clothesline(pen, things, [-0.1, -1.75], [w + 0.2, -1.75], 0.12);
    const [gx, gy] = at(0.5);
    pen.at(gx, gy + 0.86, 0.94, (p) => ghost(p, things, 'shut', -0.2));
    for (const s of [-1, 1]) peg(pen, things.red, [gx + s * 0.17, gy + 0.02]);
    const [sx, sy] = at(0.88);
    pen.poly(things.plum, [[sx - 0.16, sy], [sx + 0.12, sy], [sx + 0.12, sy + 0.44], [sx - 0.16, sy + 0.44]]);
    stand(-w * 0.42, halfV * 0.3, 1.1, (p) => {
      p.disc(withAlpha(things.coal, 0.35), 0, 0, 0.78, 0.18);
      p.at(0.02, -0.34, 0.95, (g) => ghost(g, things, 'smile', 0.9));
      p.form(things.wood, (c) => {
        c.moveTo(-0.66, -0.5);
        c.lineTo(0.66, -0.5);
        c.lineTo(0.56, 0);
        c.quadraticCurveTo(0, 0.12, -0.56, 0);
        c.closePath();
      });
      for (const x of [-0.36, -0.12, 0.12, 0.36]) p.line(deep(p.look, things.wood, 0.4), 0.022, [x * 1.1, -0.48], [x, 0.03]);
      for (const y of [-0.38, -0.1]) p.curve(things.steel, 0.05, [[-0.64 - y * 0.1, y], [0, y + 0.07], [0.64 + y * 0.1, y]]);
      for (const [x, y, r] of [[-0.52, -0.54, 0.15], [-0.28, -0.6, 0.17], [0, -0.55, 0.16], [0.26, -0.61, 0.17], [0.52, -0.54, 0.15], [-0.4, -0.46, 0.12], [0.14, -0.46, 0.13], [0.42, -0.44, 0.1]]) p.ball(things.foam, x, y, r, r, 0, 0.014);
      bubbles(p, things, [[-0.7, -1.0, 0.1], [0.72, -1.12, 0.13], [0.5, -1.5, 0.08], [-0.44, -1.44, 0.07]]);
    });
    person(1, w * 0.36, halfV * 0.5, { ...STANCES.offer, hands: [[0.34, -0.62], [0.32, -0.54]] }, true, { held: [null, (hand) => {
      hand.line(things.wood, 0.05, [-0.1, 0.02], [0.4, 0.06]);
      hand.box(things.gold, 0.34, -0.02, 0.22, 0.14, 0.03);
    }] }, 'goblin');
  },
  // The treasure is counted, and one coin is missing
  ({ pen, things, person, stand, halfU, halfV, shade }) => {
    const rug = things.plum;
    const [ru, rv] = [halfU * 0.8, halfV * 0.72];
    pen.poly(rug, [plan(-ru, -rv * 0.4), plan(ru * 0.5, -rv * 0.4), plan(ru * 0.5, rv), plan(-ru, rv)]);
    pen.poly(things.gold, [plan(-ru + 0.12, -rv * 0.4 + 0.12), plan(ru * 0.5 - 0.12, -rv * 0.4 + 0.12), plan(ru * 0.5 - 0.12, rv - 0.12), plan(-ru + 0.12, rv - 0.12)], 0);
    pen.poly(rug, [plan(-ru + 0.18, -rv * 0.4 + 0.18), plan(ru * 0.5 - 0.18, -rv * 0.4 + 0.18), plan(ru * 0.5 - 0.18, rv - 0.18), plan(-ru + 0.18, rv - 0.18)], 0);
    const coin = (x: number, y: number, r = 0.13) => {
      pen.ball(deep(pen.look, things.gold, 0.3), x, y + 0.045, r, r * 0.6);
      pen.ball(things.gold, x, y, r, r * 0.6);
      pen.disc(light(pen.look, things.gold, 0.5), x, y, r * 0.5, r * 0.28);
    };
    for (let j = 0; j < 3; j++) for (let i = 0; i < 6; i++) {
      const [x, y] = plan(mix(-ru + 0.42, ru * 0.5 - 0.42, i / 5), mix(-rv * 0.4 + 0.42, rv - 0.4, j / 2));
      if (i === 4 && j === 1) {
        for (let k = 0; k < 8; k++) pen.arc(things.white, 0.03, x, y, 0.15, (k / 8) * TAU, ((k + 0.5) / 8) * TAU);
      } else coin(x, y);
    }
    // An open chest at the back
    shade(halfU * 0.62, -halfV * 0.3, 0.8);
    stand(halfU * 0.66, -halfV * 0.24, 1.3, (p) => {
      p.form(things.wood, (c) => {
        c.moveTo(-0.5, -0.4);
        c.quadraticCurveTo(-0.5, -0.92, 0, -0.92);
        c.quadraticCurveTo(0.5, -0.92, 0.5, -0.4);
        c.closePath();
      });
      p.form(things.coal, (c) => c.ellipse(0, -0.42, 0.42, 0.3, 0, Math.PI, TAU), 0);
      for (const [x, y] of [[-0.28, -0.42], [-0.1, -0.46], [0.1, -0.44], [0.28, -0.42], [-0.18, -0.54], [0.02, -0.56], [0.2, -0.53]]) p.ball(things.gold, x, y, 0.11, 0.09, 0, 0.016);
      p.poly(things.red, [[0.02, -0.7], [0.1, -0.58], [0.02, -0.46], [-0.06, -0.58]], 0.016);
      p.box(things.wood, -0.5, -0.4, 1, 0.4, 0.02);
      for (const x of [-0.44, 0.34]) p.box(things.gold, x, -0.4, 0.1, 0.4, 0, 0.014);
      p.box(things.gold, -0.08, -0.38, 0.16, 0.2, 0.03, 0.016);
      p.disc(things.coal, 0, -0.29, 0.03, 0.045);
    });
    person(2, halfU * 0.5, halfV * 0.44, { ...STANCES.point, hands: [[-0.1, -0.5], [0.3, -0.5]], nod: 0.2, mood: 'open' }, true, {}, 'open');
    person(3, -halfU + 0.36, -halfV * 0.36, { ...STANCES.hips, mood: 'open' }, false, {}, 'goblin');
    // It is quite near
    stand(halfU - 0.42, halfV * 0.62, 0.62, (p) => {
      drawCat(p, things.coal, things.white, 'sit');
      p.ball(things.gold, 0.44, -0.18, 0.2, 0.2, 0, 0.03);
      p.disc(light(p.look, things.gold, 0.5), 0.44, -0.18, 0.1);
    });
  },
  // The spiders protest: their webs are art
  ({ pen, things, person, stand, halfU, halfV }) => {
    const [cx, cy] = plan(-halfU + 0.2, -halfV + 0.1, 0.5);
    const web = light(pen.look, things.steel, 0.4);
    const spokes = [-0.5, -0.12, 0.22, 0.52, 0.86];
    for (const a of spokes) pen.line(web, 0.026, [cx, cy], polar(1.5, a, cx, cy));
    for (const r of [0.4, 0.75, 1.1, 1.42]) pen.stroke(web, 0.024, (c) => {
      c.moveTo(...polar(r, spokes[0], cx, cy));
      for (let i = 1; i < spokes.length; i++) c.quadraticCurveTo(...polar(r * 0.86, (spokes[i - 1] + spokes[i]) / 2, cx, cy), ...polar(r, spokes[i], cx, cy));
    });
    const tones = [things.plum, things.coal, things.red, things.blue];
    [[-0.52, -0.1, 0], [0.06, 0.02, 2], [-0.78, 0.5, 1], [-0.16, 0.62, 0]].forEach(([u, v, sign], i) => stand(u * halfU, v * halfV, 0.98, (p) => spider(p, things, pen.look.single ? things.coal : tones[i], sign, things.blue)));
    person(4, halfU * 0.52, halfV * 0.3, { ...STANCES.offer, hands: [[0.2, -0.56], [0.24, -0.72]], mood: 'open' }, true, { held: [null, broom(things)] }, 'cook');
    person(5, halfU * 0.86, -halfV * 0.3, { ...STANCES.hips, mood: 'open' }, true, {}, 'goblin', 0.9);
  },
  // Somebody in the well washes the plates
  ({ pen, things, person, stand, halfU, halfV, shade }) => {
    shade(0, 0.1, 1.2);
    stand(0, halfV * 0.24, 1.15, (p) => {
      const arm = lerpColor(things.dragon, things.plum, 0.6);
      p.ball(things.front, 0, -0.52, 0.86, 0.36);
      p.disc(deep(p.look, things.blue, 0.5), 0, -0.52, 0.66, 0.25);
      const reach = (points: readonly Dot[]) => {
        p.limb(arm, points, [0.13, 0.1, 0.075, 0.04]);
        for (const [x, y] of sampleLimb(points, [1], 3).slice(3, -2)) p.disc(light(p.look, arm, 0.55), x, y, 0.026);
      };
      const plate = (x: number, y: number, turn: number) => p.at(x, y, 1, (d) => {
        d.ball(things.white, 0, 0, 0.24, 0.22);
        d.arc(things.blue, 0.03, 0, 0, 0.15, 0, TAU);
        d.arc(things.steel, 0.022, 0, 0, 0.19, 3.6, 4.6);
      }, turn);
      plate(-0.92, -1.36, 0);
      reach([[-0.4, -0.5], [-0.52, -1.0], [-0.9, -1.02], [-0.86, -1.32]]);
      reach([[0.42, -0.5], [0.46, -1.1], [0.84, -1.3], [0.66, -1.62]]);
      p.box(things.gold, 0.5, -1.74, 0.32, 0.18, 0.05);
      p.blob(arm, [[-0.36, -0.48], [-0.4, -0.92], [0, -1.2], [0.4, -0.92], [0.36, -0.48]]);
      for (const s of [-1, 1]) {
        p.ball(things.white, s * 0.14, -0.84, 0.095, 0.105, 0, 0.018);
        p.disc(things.coal, s * 0.12, -0.82, 0.045, 0.055);
      }
      p.arc(things.coal, 0.035, 0, -0.68, 0.1, 0.25, Math.PI - 0.25);
      p.at(0, -0.94, 0.33, (k) => kerchief(k, things.red, things.white), 0.05, false, 0.09);
      // Front of the well
      p.form(things.front, (c) => {
        c.moveTo(-0.86, -0.52);
        c.bezierCurveTo(-0.84, -0.06, 0.84, -0.06, 0.86, -0.52);
        c.lineTo(0.8, -0.02);
        c.bezierCurveTo(0.6, 0.3, -0.6, 0.3, -0.8, -0.02);
        c.closePath();
      });
      p.stroke(things.top, 0.13, (c) => c.ellipse(0, -0.52, 0.8, 0.32, 0, 0.06, Math.PI - 0.06));
      for (const x of [-0.56, -0.2, 0.2, 0.56]) p.line(deep(p.look, things.front, 0.45), 0.024, [x, -0.2 + 0.24 - Math.abs(x) * 0.3], [x, 0.2 - Math.abs(x) * 0.26]);
      for (const [x, y, r] of [[-0.26, -0.44, 0.1], [-0.06, -0.4, 0.12], [0.18, -0.43, 0.1], [0.36, -0.48, 0.07]]) p.ball(things.foam, x, y, r, r, 0, 0.012);
    });
    person(6, halfU * 0.82, halfV * 0.3, { ...STANCES.offer, hands: [[0.24, -0.6], [0.26, -0.56]] }, true, { held: [null, (hand) => {
      for (const y of [0, -0.07, -0.14, -0.21]) hand.ball(things.white, 0.1, y - 0.02, 0.2, 0.055, 0, 0.018);
    }] }, 'knight');
    person(7, -halfU * 0.84, halfV * 0.36, { ...STANCES.lift, mood: 'laugh' }, false, {}, 'goblin', 0.94);
    bubbles(pen, things, [[-0.5, -1.9, 0.1], [0.3, -2.1, 0.13], [1.4, -1.5, 0.08]]);
  },
  // Bats take turns at the pole and on the wing
  ({ pen, things, person, stand, halfU, halfV }) => {
    const w = Math.min(1.7, halfU - 0.35);
    clothesline(pen, things, [-w, -1.8], [w, -1.8], 0);
    const furs = [lerpColor(things.coal, things.plum, 0.5), lerpColor(things.coal, things.red, 0.4), lerpColor(things.coal, things.blue, 0.5)];
    const scarves = [things.red, things.gold, things.white, things.green];
    [-0.72, -0.34, 0.06, 0.74].forEach((x, i) => pen.at(x * w, -1.8, 0.98, (p) => bat(p, things, furs[i % 3], scarves[i], false)));
    pen.at(w * 0.42, -1.0, 1.05, (p) => bat(p, things, furs[1], things.blue, true), 0.2);
    pen.at(-w * 0.92, -0.62, 0.9, (p) => bat(p, things, furs[0], things.gold, true), -0.24);
    person(8, 0.05, halfV * 0.42, { ...STANCES.lift, nod: -0.24, mood: 'laugh' }, false, { held: [null, (hand) => duster(hand, things, things.green, 0.02, -0.26, 0.9, 0.1)] }, 'cook');
    stand(halfU * 0.7, halfV * 0.5, 1, (p) => bucket(p, things, 0, 0, 1.1, things.blue));
  },
  // The carpet gets a beating, the armour gets a shine
  ({ pen, things, person, stand, halfU, halfV }) => {
    const w = Math.min(1.7, halfU - 0.4);
    clothesline(pen, things, [-w, -1.6], [w * 0.36, -1.6], 0.02);
    const [l, r] = [-w * 0.86, w * 0.22];
    pen.poly(things.red, [[l, -1.62], [r, -1.62], [r, -0.42], [l, -0.42]]);
    pen.stroke(things.gold, 0.06, (c) => c.rect(l + 0.12, -1.5, r - l - 0.24, 0.96));
    for (let i = 0; i < 3; i++) pen.poly(things.gold, [[mix(l, r, (i + 1) / 4), -1.36], [mix(l, r, (i + 1) / 4) + 0.15, -1.02], [mix(l, r, (i + 1) / 4), -0.68], [mix(l, r, (i + 1) / 4) - 0.15, -1.02]], 0);
    for (let i = 0; i <= 8; i++) pen.line(things.white, 0.03, [mix(l, r, i / 8), -0.42], [mix(l, r, i / 8), -0.3]);
    for (const [x, y, s] of [[l + 0.1, -1.0, 0.24], [l - 0.18, -0.74, 0.18], [l - 0.12, -1.3, 0.16]]) pen.ball(withAlpha(light(pen.look, things.dirty, 0.45), 0.85), x, y, s, s * 0.8, 0, 0);
    person(9, -w * 1.02, halfV * 0.36, { ...STANCES.lift, hands: [[0.26, -0.98], [0.3, -0.9]], mood: 'puff' }, false, { held: [null, (hand) => {
      hand.line(things.wood, 0.045, [-0.04, 0.06], [0.26, -0.24]);
      for (const [x, y] of [[0.34, -0.34], [0.44, -0.28], [0.36, -0.22]]) hand.stroke(things.wood, 0.035, (c) => c.arc(x, y, 0.1, 0, TAU));
    }] }, 'goblin', 1.12);
    stand(w * 0.78, halfV * 0.1, 1.08, (p) => {
      p.box(things.wood, -0.3, -0.1, 0.6, 0.1, 0.02);
      const steel = things.steel;
      for (const s of [-1, 1]) p.limb(steel, [[s * 0.09, -0.5], [s * 0.1, -0.12]], [0.075, 0.06]);
      for (const s of [-1, 1]) p.limb(steel, [[s * 0.2, -0.86], [s * 0.27, -0.66], [s * 0.2, -0.5]], [0.07, 0.055, 0.05]);
      p.blob(steel, [[-0.2, -0.94], [0.2, -0.94], [0.22, -0.7], [0.14, -0.46], [-0.14, -0.46], [-0.22, -0.7]]);
      p.line(light(p.look, steel, 0.7), 0.035, [-0.1, -0.86], [-0.12, -0.62]);
      p.at(0, -1.06, 0.13, (h) => knightHead(h, things, things.blue, false), 0, false, 0.11);
      twinkle(p, things.white, 0.28, -1.0, 0.16);
      twinkle(p, things.white, -0.24, -0.54, 0.1);
    });
    person(10, w * 0.5, halfV * 0.56, { ...STANCES.kneel, hands: [[0.24, -0.42], [0.28, -0.5]] }, false, { held: [null, (hand) => hand.blob(things.gold, [[-0.05, -0.08], [0.1, -0.06], [0.08, 0.08], [-0.04, 0.12]])] }, 'open');
  },
];

/** Somebody who works in a corridor. The pen stands on the floor. */
type Errand = (room: Room) => void;
const ERRANDS: readonly Errand[] = [
  ({ person }) => person(0, -0.12, 0.1, { ...STANCES.offer, hands: [[0.18, -0.52], [0.22, -0.68]] }, false, {}, 'knight'),
  ({ stand, things }) => stand(0, 0.15, 0.95, (p) => slime(p, things)),
  ({ person, things }) => person(1, 0, 0.1, { ...STANCES.walk, hands: [[-0.16, -0.4], [0.18, -0.38]], arms: [1, -1] }, false, { held: [(hand) => bucket(hand, things, 0, 0.3, 0.85), (hand) => bucket(hand, things, 0, 0.3, 0.85, things.red)] }, 'goblin'),
  ({ stand, things }) => stand(0, 0.2, 0.95, (p) => mimic(p, things)),
  ({ person, things }) => person(2, -0.1, 0.1, { ...STANCES.offer, hands: [[0.16, -0.52], [0.2, -0.66]], mood: 'laugh' }, false, { held: [null, broom(things)] }, 'cook'),
  ({ stand, things }) => stand(0, 0.2, 1, (p) => skeleton(p, things, things.gold, [-0.2, -0.5], [0.22, -1.08])),
  ({ person, things }) => person(3, -0.16, 0.12, { ...STANCES.kneel, hands: [[0.24, -0.1], [0.32, -0.08]] }, false, { held: [null, (hand) => {
    hand.box(things.gold, -0.06, 0.0, 0.2, 0.09, 0.02);
    for (const [x, y] of [[-0.06, 0.09], [0.06, 0.1], [0.18, 0.08]]) hand.disc(things.foam, x, y, 0.05, 0.035);
  }] }, 'cook'),
  ({ stand, things }) => stand(0, 0, 0.92, (p) => {
    p.disc(withAlpha(things.coal, 0.3), 0, 0.12, 0.3, 0.08);
    p.at(0, -0.16, 1, (g) => ghost(g, things, 'open', 0.7));
    duster(p, things, things.plum, 0.48, -1.0, 0.7, 0.3);
  }),
  ({ stand, things }) => {
    // Mice carry one sponge together
    for (const x of [-0.34, 0, 0.34]) stand(x, 0.1, 1, (p) => {
      p.curve(things.plum, 0.022, [[-0.1, -0.06], [-0.22, -0.03], [-0.26, -0.1]]);
      p.blob(things.steel, [[-0.13, -0.04], [-0.08, -0.17], [0.06, -0.2], [0.17, -0.09], [0.1, 0], [-0.08, 0]]);
      p.ball(things.steel, 0.02, -0.21, 0.05, 0.055);
      p.disc(things.coal, 0.1, -0.12, 0.018);
    });
    stand(0, 0.1, 1, (p) => {
      p.box(things.gold, -0.5, -0.42, 0.96, 0.2, 0.05);
      for (const [x, y] of [[-0.36, -0.34], [-0.1, -0.29], [0.14, -0.36], [0.34, -0.3]]) p.disc(deep(p.look, things.gold, 0.35), x, y, 0.028);
    });
  },
];

// scheme-mode: semantic — bg tints the stone, foregrounds for cloth, creatures and light
export const dungeonCleaningDay: PatternGenerator = {
  name: 'dungeon-cleaning-day',
  displayName: 'Dungeon Cleaning Day',
  description:
    'Once a year the dungeon maze is cleaned: a dragon dusts with its tail, skeletons hang their bones on the line, a ghost sits in the wash, bats wear headscarves, spiders protest, and one coin of the treasure is missing.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const corridor = getParam(options, paramDefs, 'corridorWidth');
    const roomShare = getParam(options, paramDefs, 'rooms');
    const cleaning = getParam(options, paramDefs, 'cleaning');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.086, 16);
    const [slideU, slideV, flip, firstScene, strideRoll, errandShift, hueRoll] = rolls(forkRand(rand), 7);
    // Neighbours never show the same scene
    const [strideI, strideJ] = pick([[3, 1], [3, -1], [-3, 1], [-3, -1]], strideRoll);
    const mazeAt = forkPlaces(rand);
    const placeAt = forkPlaces(rand);
    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const [stoneHue, floorHue] = pick([[40, 200], [22, 165], [48, 285]], hueRoll);
    const floor = day(floorHue, 0.34, 0.26);
    const things: Things = {
      top: lerpColor(toned(look, bg, night ? (single ? 0.8 : 0.6) : 0.94), day(stoneHue, 0.82, 0.62), single ? 0.2 : 0.42),
      front: lerpColor(day(stoneHue, 0.58, 0.42), ink, 0.12),
      side: lerpColor(day(stoneHue, 0.46, 0.3), ink, 0.3),
      dirty: lerpColor(floor, lerpColor(ink, day(30, 0.4, 0.3), 0.4), 0.52),
      clean: lerpColor(day(floorHue, 0.6, single ? 0.34 : 0.44), pale, night ? 0.04 : 0.2),
      glow: day(44, 0.8, 0.8),
      flame: day(20, 0.72, 0.76),
      wood: day(28, 0.42, 0.46),
      white: toned(look, pale, night ? 0.92 : 0.99),
      red: day(6, 0.5, 0.58),
      blue: day(212, 0.42, 0.54),
      gold: day(45, 0.76, 0.8),
      green: day(145, 0.46, 0.54),
      plum: day(310, 0.44, 0.54),
      coal: toned(look, ink, night ? 0.1 : 0.06),
      steel: lerpColor(lerpColor(ink, pale, night ? 0.7 : 0.66), near(look, 210, 0.66), 0.25),
      bone: lerpColor(toned(look, pale, night ? 0.88 : 0.97), day(44, 0.86, 0.8), 0.2),
      foam: lerpColor(toned(look, pale, night ? 0.94 : 0.99), near(look, 200, 0.8), 0.12),
      goblin: day(130, single ? 0.62 : 0.6, 0.62),
      dragon: single ? toned(look, look.brights[0], night ? 0.86 : 0.3) : day(8, 0.58, 0.62),
      belly: day(44, 0.88, single ? 0.5 : 0.82),
    };
    const clothes = single ? [things.white, things.blue, things.gold] : [things.white, things.blue, things.red, things.green, things.plum, things.gold];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * (flip < 0.5 ? 1 : -1), unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const cell = 1.36 * corridor + WALL;
    const [offU, offV] = [(slideU - 0.5) * cell * 5, (slideV - 0.5) * cell * 4];
    const [offX, offY] = plan(offU, offV);
    ctx.translate(offX, offY);
    const [left, right, high, low] = [-halfX - offX, halfX - offX, -halfY - offY, halfY - offY];
    pen.flat(things.dirty, left, high, halfX * 2, halfY * 2);
    const detail = unit > 24;

    // Rooms of three by two cells lie in a brick bond, the maze runs between them
    const [blockI, blockJ] = [5, 4];
    const roomOf = (bi: number, bj: number) => {
      const [there, oi, oj, dirt] = rolls(placeAt(bi, bj, 1), 4);
      return { there: there < roomShare, i: bi * blockI + wrap(bj, 2) * 2 + (oi < 0.5 ? 0 : 1), j: bj * blockJ + (oj < 0.5 ? 0 : 1), dirt };
    };
    const roomKey = (i: number, j: number): readonly [number, number, number] | null => {
      const bj = Math.floor(j / blockJ);
      const bi = Math.floor((i - wrap(bj, 2) * 2) / blockI);
      const room = roomOf(bi, bj);
      return room.there && i >= room.i && i < room.i + 3 && j >= room.j && j < room.j + 2 ? [bi, bj, room.dirt] : null;
    };
    const same = (a: ReturnType<typeof roomKey>, b: ReturnType<typeof roomKey>) => a !== null && b !== null && a[0] === b[0] && a[1] === b[1];
    // Every cell opens to the one behind it or to the one on its left, so that every place can be reached
    const doorsOf = (i: number, j: number) => {
      const [way, extra, more] = rolls(mazeAt(i, j), 3);
      const here = roomKey(i, j);
      return { back: way < 0.5 || extra < 0.1 || same(here, roomKey(i, j - 1)), left: way >= 0.5 || more < 0.1 || same(here, roomKey(i - 1, j)) };
    };
    // Whole parts of the dungeon are done one after the other
    const isClean = (i: number, j: number) => {
      const room = roomKey(i, j);
      const [part] = rolls(placeAt(Math.floor(i / 3), Math.floor(j / 2), 3), 1);
      const [own] = rolls(placeAt(i, j, 4), 1);
      return (room ? room[2] * 0.96 : part * 0.7 + own * 0.3) < cleaning;
    };

    const rows: [number, number] = [Math.floor(high / FLAT / cell) - 2, Math.ceil((low + 3) / FLAT / cell) + 1];
    const colsOf = (j: number): [number, number] => {
      const shift = (j + 0.5) * cell * LEAN;
      return [Math.floor((left - shift) / cell) - 2, Math.ceil((right - shift) / cell) + 1];
    };

    // Floors
    for (let j = rows[0]; j <= rows[1]; j++) for (let i = colsOf(j)[0]; i <= colsOf(j)[1]; i++) {
      const [u0, v0] = [i * cell, j * cell];
      const [x, y] = plan(u0 + cell / 2, v0 + cell / 2);
      if (x < left - cell || x > right + cell || y < high - cell || y > low + cell) continue;
      const clean = isClean(i, j);
      const own = placeAt(i, j, 5);
      const tones = rolls(own, 10);
      const room = roomKey(i, j);
      const base = clean ? things.clean : things.dirty;
      const inlay = room ? lerpColor(base, clean ? things.top : things.front, clean ? 0.55 : 0.2) : base;
      const half = cell / 2;
      for (const [k, [du, dv]] of ([[0, 0], [half, 0], [0, half], [half, half]] as const).entries()) {
        const tone = tones[k];
        const slab = room && (k === 0 || k === 3) ? inlay : base;
        pen.poly(tone < 0.35 ? deep(look, slab, 0.08) : tone > 0.72 ? light(look, slab, 0.1) : slab, [plan(u0 + du, v0 + dv), plan(u0 + du + half, v0 + dv), plan(u0 + du + half, v0 + dv + half), plan(u0 + du, v0 + dv + half)], detail ? 0.014 : 0);
      }
      if (clean) {
        // It shines
        if (tones[4] < 0.5) for (const [k, w] of [[0.18, 0.1], [0.42, 0.045]]) pen.facet(withAlpha(things.white, 0.34), plan(u0 + (k + 0.14) * cell, v0 + 0.32 * cell), plan(u0 + (k + 0.14 + w) * cell, v0 + 0.32 * cell), plan(u0 + (k + 0.02 + w) * cell, v0 + 0.86 * cell), plan(u0 + (k + 0.02) * cell, v0 + 0.86 * cell));
        if (tones[5] < 0.3) twinkle(pen, things.white, ...plan(u0 + (0.35 + tones[6] * 0.5) * cell, v0 + (0.4 + tones[7] * 0.4) * cell), 0.2);
      } else if (detail) {
        const dust = light(look, things.dirty, 0.26);
        for (const [k, r] of [[6, 0.2], [8, 0.13]]) pen.blob(dust, Array.from({ length: 7 }, (_, n): Dot => {
          const [px, py] = plan(u0 + (0.3 + tones[k] * 0.5) * cell, v0 + (0.35 + tones[k + 1] * 0.45) * cell);
          return [px + Math.cos(n * 0.9) * r * (n % 2 ? 1.25 : 0.9), py + Math.sin(n * 0.9) * r * 0.5 * (n % 2 ? 1.2 : 0.85)];
        }), 0);
      }
    }

    // Walls, people and things, sorted from back to front
    const queue: { v: number; draw: () => void }[] = [];
    const put = (v: number, draw: () => void) => queue.push({ v, draw });
    const roomAt = (u: number, v: number, halfU: number, halfV: number, behind: string, ...place: number[]): ((spot: Pen) => Room) => (spot) => {
      const people = placeAt(...place, 6);
      const wears = Array.from({ length: 12 }, () => forkRand(people));
      const shade = (du: number, dv: number, wide: number) => spot.disc(withAlpha(things.coal, 0.34), ...plan(du, dv), wide * 0.5, wide * 0.17);
      return {
        pen: spot,
        things,
        halfU,
        halfV,
        hide: [things.dragon, things.goblin, lerpColor(things.plum, things.white, 0.12)][wrap(place[0] + place[1], 3)],
        shade,
        stand: (du, dv, size, draw, mirror = false) => {
          shade(du, dv, 0.62 * size);
          spot.at(...plan(du, dv), size, draw, 0, mirror);
        },
        person: (key, du, dv, pose, mirror = false, extra = {}, kind, size = 1) => {
          const wear = wearOf(look, wears[key % 12], behind, clothes);
          const scarf = distinct(wear.hair, [pick(clothes, wears[key % 12]()), things.red, things.white], 80);
          let head = extra.head;
          if (kind === 'goblin') {
            wear.skin = things.goblin;
            wear.top = distinct(things.goblin, [wear.top, things.red, things.white, things.coal], 80);
            if (wear.style === 6) wear.style = 0;
            head = (h) => {
              goblinHead(h, things.goblin);
              kerchief(h, distinct(things.goblin, [scarf, things.red, things.white], 80), things.white);
            };
          } else if (kind === 'knight' || kind === 'open') {
            Object.assign(wear, { top: things.steel, low: deep(look, things.steel, 0.16), shoe: deep(look, things.steel, 0.4), cloth: 0, legs: 'trousers', sleeve: 0.95, style: wear.style === 6 ? 6 : 0 });
            head = (h) => knightHead(h, things, scarf, kind === 'open');
          } else head = (h) => kerchief(h, scarf, distinct(scarf, [things.white, things.coal], 60));
          if (wear.style === 2 || wear.style === 4) wear.style = 1;
          shade(du, dv, 0.6 * size);
          spot.at(...plan(du, dv), size, (p) => drawPerson(p, wear, pose, { ...extra, head, chest: kind === 'cook' ? (c) => c.poly(distinct(wear.top, [things.white, things.gold], 60), [[-0.05, 0.08], [0.07, 0.08], [0.09, 0.42], [-0.06, 0.42]], 0.016) : undefined }), 0, mirror);
        },
      };
    };

    for (let j = rows[0]; j <= rows[1]; j++) for (let i = colsOf(j)[0]; i <= colsOf(j)[1]; i++) {
      const [u0, v0] = [i * cell, j * cell];
      const [x, y] = plan(u0 + cell / 2, v0 + cell / 2);
      if (x < left - cell * 2.2 || x > right + cell * 2.2 || y < high - 2.2 || y > low + 3.4) continue;
      const doors = doorsOf(i, j);
      const own = placeAt(i, j, 7);
      const [toneA, toneB, toneC, torch, busy, prop, turn, gate] = rolls(own, 8);
      const h = WALL / 2;
      if (!doors.back) put(v0 - h, () => wallBlock(pen, things, u0 + h, v0 - h, u0 + cell - h, v0 + h, toneA, detail));
      if (!doors.left) put(v0 + 0.02, () => wallBlock(pen, things, u0 - h, v0 + h, u0 + h, v0 + cell - h, toneB, detail));
      // Posts where walls can meet
      if (!doors.back || !doors.left || !doorsOf(i - 1, j).back || !doorsOf(i, j - 1).left) put(v0 - h + 0.01, () => wallBlock(pen, things, u0 - h, v0 - h, u0 + h, v0 + h, toneC, false));
      if (!doors.back && torch < 0.2) put(v0 + 0.03, () => {
        const [tx, ty] = plan(u0 + cell / 2, v0 + h, 0.5);
        const glow = ctx.createRadialGradient(tx, ty - 0.2, 0.1, tx, ty - 0.2, 1.7);
        glow.addColorStop(0, withAlpha(things.glow, 0.6));
        glow.addColorStop(0.45, withAlpha(things.glow, 0.24));
        glow.addColorStop(1, withAlpha(things.glow, 0));
        pen.disc(glow, tx, ty - 0.2, 1.7);
        pen.poly(things.wood, [[tx - 0.07, ty - 0.2], [tx + 0.07, ty - 0.2], [tx + 0.035, ty + 0.2], [tx - 0.035, ty + 0.2]]);
        pen.box(things.steel, tx - 0.1, ty - 0.2, 0.2, 0.07, 0.02);
        pen.blob(things.flame, [[tx, ty - 0.62], [tx + 0.12, ty - 0.36], [tx + 0.06, ty - 0.2], [tx - 0.06, ty - 0.2], [tx - 0.12, ty - 0.36]]);
        pen.blob(light(look, things.glow, 0.5), [[tx + 0.01, ty - 0.44], [tx + 0.055, ty - 0.3], [tx, ty - 0.21], [tx - 0.055, ty - 0.3]], 0);
      });
      const room = roomKey(i, j);
      if (room) {
        const plot = roomOf(room[0], room[1]);
        if (plot.i === i && plot.j === j) {
          const [halfU, halfV] = [(cell * 3 - WALL) / 2, (cell * 2 - WALL) / 2];
          const [cu, cv] = [u0 + cell * 1.5, v0 + cell];
          const serial = room[0] * strideI + room[1] * strideJ + Math.floor(firstScene * 28);
          // Every fourth room belongs to a dragon
          const scene = wrap(serial, 4) === 0 ? dragonRoom : SCENES[wrap(serial - Math.floor(serial / 4) - 1, SCENES.length)];
          put(v0 + cell * 1.72, () => pen.at(...plan(cu, cv), 1, (spot) => scene(roomAt(cu, cv, halfU, halfV, things.clean, room[0], room[1], 9)(spot))));
        }
        continue;
      }
      if (doors.back && gate < 0.09 && !same(roomKey(i, j - 1), room)) put(v0 + 0.04, () => {
        // A round arch, and its door stands open
        const [ax, ay] = plan(u0 + cell / 2, v0 + h);
        const w = (cell - WALL) / 2;
        const arch = (out: number, up: number) => (c: Ctx) => {
          c.moveTo(ax - w - out, ay);
          c.lineTo(ax - w - out, ay - 0.62);
          c.bezierCurveTo(ax - w - out, ay - 1.5 - up, ax + w + out, ay - 1.5 - up, ax + w + out, ay - 0.62);
          c.lineTo(ax + w + out, ay);
        };
        pen.stroke(deep(look, things.front, 0.7), 0.24, arch(0.02, 0.04));
        pen.stroke(things.top, 0.18, arch(0.02, 0.04));
        pen.poly(things.wood, [[ax - w + 0.08, ay - 0.7], [ax - w + 0.36, ay - 0.9], [ax - w + 0.36, ay + 0.24], [ax - w + 0.08, ay]]);
        pen.disc(things.gold, ax - w + 0.29, ay - 0.3, 0.04);
      });
      const [cu, cv] = [u0 + cell / 2, v0 + cell / 2 - 0.12];
      const [px, py] = plan(cu, cv);
      if (wrap(i + j * 2, 3) === 0 && busy < 0.24 + cleaning * 0.66) {
        const errand = ERRANDS[wrap(Math.floor(i / 3) + j * 4 + Math.floor(errandShift * 9), ERRANDS.length)];
        put(v0 + cell * 0.62, () => pen.at(px, py, 1, (spot) => errand(roomAt(cu, cv, cell / 2, cell / 2, isClean(i, j) ? things.clean : things.dirty, i, j, 10)(spot)), 0, turn < 0.5));
      } else if (prop < 0.09) put(v0 + cell * 0.4, () => {
        // Stairs to the next floor
        const [a, b] = [cu - 0.42, cu + 0.42];
        pen.poly(things.top, [plan(a - 0.1, cv - 0.52), plan(b + 0.1, cv - 0.52), plan(b + 0.1, cv + 0.46), plan(a - 0.1, cv + 0.46)]);
        for (let k = 0; k < 5; k++) pen.poly(deep(look, things.front, 0.12 + k * 0.17), [plan(a, cv + 0.36 - k * 0.16), plan(b, cv + 0.36 - k * 0.16), plan(b, cv - 0.44), plan(a, cv - 0.44)], 0.014);
      });
      else if (prop < 0.3) put(v0 + cell * 0.5, () => pen.at(px, py, 1, (spot) => {
        spot.disc(withAlpha(things.coal, 0.34), 0, 0, 0.42, 0.14);
        if (prop < 0.2) {
          spot.blob(things.wood, [[-0.24, -0.62], [0.24, -0.62], [0.32, -0.32], [0.24, 0], [-0.24, 0], [-0.32, -0.32]]);
          for (const ky of [-0.5, -0.12]) spot.curve(things.steel, 0.05, [[-0.28, ky], [0, ky + 0.05], [0.28, ky]]);
          spot.ball(deep(look, things.wood, 0.3), 0, -0.62, 0.24, 0.08);
        } else {
          bucket(spot, things, 0, 0, 1.15, prop < 0.25 ? things.red : things.blue);
          spot.line(things.wood, 0.045, [0.4, 0.05], [0.12, -0.9]);
        }
      }));
    }
    queue.sort((a, b) => a.v - b.v);
    for (const { draw } of queue) draw();
    ctx.restore();
  },
};
