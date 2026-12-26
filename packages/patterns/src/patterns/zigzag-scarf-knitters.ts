import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'scarfWidth', label: 'Scarf Width', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'zigzag', label: 'Zigzag', min: 0.4, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knitters', label: 'Knitters', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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

interface Kit {
  look: Look;
  ink: string;
  wools: readonly string[];
  wood: string;
  green: string;
  gold: string;
  red: string;
  steel: string;
  wide: number;
  zigzag: number;
}

// ── The scarf. It comes in and goes out at (…, REST) in every scene ─────────

const [REST, FLOOR, TOP] = [0.12, 0.5, -0.66];
const HALF = 0.122;
/** A piece of the scarf along a line, `slim` makes it narrower at places */
function scarf(p: Pen, kit: Kit, piece: number, points: readonly Dot[], slim: readonly number[] = [1], start = 0) {
  const { ctx, look } = p;
  const { wools, zigzag, wide, ink } = kit;
  // It passes from one scene to the next without a bend
  const last = points.length - 1;
  const [first, end] = [points[0], points[last]];
  const wides = slim.length === 1 ? points.map(() => slim[0]) : [...slim];
  const path = [...points];
  if (end[0] > 1.2 && end[1] === REST) {
    path.splice(last, 0, [end[0] - 0.06, REST]);
    wides.splice(last, 0, wides[last]);
  }
  if (first[0] === 0) {
    path.splice(1, 0, [0.06, REST]);
    wides.splice(1, 0, wides[0]);
  }
  const line = sampleLimb(path, wides, 14);
  // Even steps along the line
  const length = [0];
  for (let i = 1; i < line.length; i++) length.push(length[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const total = length[length.length - 1];
  const STEP = 0.0375;
  const n = Math.max(2, Math.round(total / STEP));
  const spots: { x: number; y: number; nx: number; ny: number; w: number; s: number }[] = [];
  let j = 1;
  for (let i = 0; i <= n; i++) {
    const s = (i / n) * total;
    while (j < line.length - 1 && length[j] < s) j++;
    const [a, b] = [line[j - 1], line[j]];
    const t = (s - length[j - 1]) / Math.max(1e-6, length[j] - length[j - 1]);
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    spots.push({ x: mix(a[0], b[0], t), y: mix(a[1], b[1], t), nx: -(b[1] - a[1]) / long, ny: (b[0] - a[0]) / long, w: mix(a[2], b[2], t) * HALF * wide, s: i });
  }
  // Smooth the directions, so that bands bend softly
  const turned = spots.map((spot, i) => {
    const near5 = [-2, -1, 0, 1, 2].map((d) => spots[Math.max(0, Math.min(n, i + d))]);
    const [nx, ny] = [near5.reduce((sum, { nx: v }) => sum + v, 0), near5.reduce((sum, { ny: v }) => sum + v, 0)];
    const long = Math.hypot(nx, ny) || 1;
    return { ...spot, nx: nx / long, ny: ny / long };
  });
  const edge = (from: (s: number) => number, to: number) => (c: Ctx) => {
    turned.forEach(({ x, y, nx, ny, w, s }, i) => {
      const v = Math.max(-1, Math.min(1, from(s + start))) * w;
      if (i) c.lineTo(x + nx * v, y + ny * v);
      else c.moveTo(x + nx * v, y + ny * v);
    });
    for (let i = n; i >= 0; i--) {
      const { x, y, nx, ny, w } = turned[i];
      c.lineTo(x + nx * to * w, y + ny * to * w);
    }
    c.closePath();
  };
  const order = [0, 1, 2, 3, 4, 5].map((k) => wools[wrap(k * (1 + (wrap(piece, 2))) + piece, wools.length)]);
  p.form(order[0], edge(() => -1, 1), 0.026, ink);
  const bands = 5 + wrap(piece, 2);
  const teeth = [4, 6, 3, 5][wrap(piece, 4)];
  for (let k = 0; k < bands; k++) {
    const color = order[(k + 1) % order.length] === order[k % order.length] ? look.pale : order[(k + 1) % order.length];
    p.form(color, edge((s) => {
      const wave = Math.abs(wrap(s, teeth * 2) / teeth - 1) * 2 - 1;
      return -1 + ((k + 0.72) / bands) * 2 + wave * 0.36 * zigzag;
    }, 1), 0);
    if (k % 2 === wrap(piece, 2)) p.stroke(k % 3 ? look.pale : ink, 0.016, (c) => turned.forEach(({ x, y, nx, ny, w, s }) => {
      const wave = Math.abs(wrap(s + start, teeth * 2) / teeth - 1) * 2 - 1;
      const v = Math.max(-0.97, Math.min(0.97, -1 + ((k + 0.72) / bands) * 2 + wave * 0.36 * zigzag)) * w;
      c.lineTo(x + nx * v, y + ny * v);
    }));
  }
  // Thickness
  ctx.fillStyle = withAlpha(ink, 0.2);
  ctx.beginPath();
  edge(() => 0.72, 1)(ctx);
  ctx.fill();
}
function fringe(p: Pen, kit: Kit, x: number, y: number, side: number) {
  for (let k = 0; k < 8; k++) {
    const v = (k / 7 - 0.5) * 1.86 * HALF * kit.wide;
    p.limb(kit.wools[k % kit.wools.length], [[x, y + v], [x + side * 0.07, y + v + 0.012], [x + side * 0.13, y + v * 1.12 + (k % 2) * 0.02]], [0.017, 0.014, 0.018], 0.012);
  }
}

// ── People and things ─────────

const TALL = 0.6;
interface Scene {
  p: Pen;
  kit: Kit;
  piece: number;
  wears: readonly Wear[];
  shown: readonly boolean[];
}
const SIT: Pose = { hip: [0, -0.33], neck: [0, -0.65], hands: [[-0.1, -0.44], [0.1, -0.44]], feet: [[-0.08, 0], [0.09, 0]], face: 0, arms: [1, -1] };
const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.5], [0.13, -0.5]], feet: [[-0.07, 0], [0.08, 0]], face: 0 };
function person({ p, wears, shown }: Scene, who: number, x: number, y: number, pose: Pose, extra: Extras = {}, mirror = false, always = false) {
  if (!shown[who] && !always) return;
  p.at(x, y, wears[who].child ? TALL * 0.74 : TALL, (q) => drawPerson(q, wears[who], { mood: 'smile', ...pose }, extra), 0, mirror, 0.03);
}
/** Two needles in two hands, with a loop of wool */
function needles({ p, kit, wears, shown }: Scene, who: number, x: number, y: number, always = false) {
  if (!shown[who] && !always) return;
  const { skin } = wears[who];
  for (const s of [-1, 1]) {
    p.line(kit.ink, 0.03, [x + s * 0.085, y + 0.03], [x - s * 0.055, y - 0.085]);
    p.line(kit.gold, 0.016, [x + s * 0.085, y + 0.03], [x - s * 0.055, y - 0.085]);
    p.ball(kit.red, x + s * 0.09, y + 0.034, 0.017, 0.017, 0, 0.01);
  }
  p.curve(kit.wools[(who + 1) % kit.wools.length], 0.02, [[x - 0.05, y - 0.02], [x - 0.02, y - 0.05], [x + 0.01, y - 0.02], [x + 0.05, y - 0.045]]);
  for (const s of [-1, 1]) p.ball(skin, x + s * 0.062, y + 0.012, 0.027, 0.024, 0, 0.014);
}
function ball({ p, kit }: Scene, x: number, y: number, r: number, n: number, tail = true) {
  const color = kit.wools[wrap(n, kit.wools.length)];
  if (tail) p.curve(deep(kit.look, color, 0.2), 0.016, [[x, y], [x + r * 1.6, y + r * 0.9], [x + r * 2.6, y + r * 0.6], [x + r * 3.4, y + r * 0.95]]);
  p.ball(color, x, y, r, r, 0, 0.016);
  for (const k of [-1, 0, 1]) {
    p.arc(deep(kit.look, color, 0.4), 0.012, x + k * r * 0.3 - r * 0.7, y - r * 0.2, r, -0.62, 0.72);
  }
  p.arc(light(kit.look, color, 0.4), 0.013, x, y, r * 0.72, 3.4, 4.6);
}
const mug = (kit: Kit, n = 0) => (q: Pen) => {
  const color = kit.wools[wrap(n, kit.wools.length)];
  q.arc(color, 0.025, 0.075, -0.03, 0.03, -1.4, 1.4);
  q.box(color, -0.05, -0.085, 0.11, 0.11, 0.02);
  q.curve(withAlpha(kit.look.pale, 0.9), 0.02, [[0.0, -0.12], [0.02, -0.16], [-0.01, -0.2]]);
};
function cat(p: Pen, kit: Kit, x: number, y: number, fur: string, mood: 'cross' | 'sleep') {
  p.at(x, y, 1, (q) => {
    for (const s of [-1, 1]) q.poly(fur, [[s * 0.025, -0.06], [s * 0.075, -0.125], [s * 0.085, -0.03]]);
    q.ball(fur, 0, 0, 0.09, 0.075);
    for (const s of [-1, 1]) {
      if (mood === 'sleep') q.arc(kit.ink, 0.012, s * 0.035, -0.012, 0.018, 0.2, 2.9);
      else {
        q.disc(kit.gold, s * 0.035, -0.01, 0.019);
        q.disc(kit.ink, s * 0.035, -0.008, 0.007, 0.015);
        q.line(kit.ink, 0.012, [s * 0.015, -0.03], [s * 0.056, -0.042]);
      }
      for (const dy of [0.02, 0.036]) q.line(kit.ink, 0.007, [s * 0.04, dy], [s * 0.12, dy + (dy - 0.028) * 1.5]);
    }
    q.facet(kit.red, [-0.013, 0.012], [0.013, 0.012], [0, 0.026]);
    q.arc(kit.ink, 0.01, 0, 0.05, 0.016, 3.6, 5.8);
  });
}

interface Act {
  w: number;
  /** In a room or in the street */
  room: boolean;
  draw: (scene: Scene) => void;
}
const ACTS: readonly Act[] = [
  { // The sofa
    w: 1.86,
    room: true,
    draw: (scene) => {
      const { p, kit, piece } = scene;
      const cloth = kit.wools[wrap(piece + 2, kit.wools.length)];
      p.box(cloth, 0.14, -0.14, 1.58, 0.5, 0.1);
      for (const x of [0.67, 1.19]) p.line(deep(kit.look, cloth, 0.3), 0.014, [x, -0.1], [x, 0.3]);
      p.box(light(kit.look, cloth, 0.2), 0.2, 0.25, 1.46, 0.16, 0.05);
      for (const x of [0.22, 1.6]) p.limb(kit.wood, [[x, 0.42], [x, 0.49]], [0.024, 0.016]);
      for (const [k, x] of [0.44, 0.93, 1.42].entries()) person(scene, k, x, 0.36, { ...SIT, mood: (['smile', 'laugh', 'shut'] as const)[k] }, {}, false, k === 1);
      scarf(p, kit, piece, [[0, REST], [0.35, 0.23], [0.93, 0.26], [1.5, 0.23], [1.86, REST]]);
      for (const [x, s] of [[0.13, -1], [1.73, 1]] as const) p.box(cloth, x - 0.08 + s * 0.02, 0.09, 0.16, 0.37, [0.07, 0.07, 0.02, 0.02]);
      for (const [k, x] of [0.44, 0.93, 1.42].entries()) needles(scene, k, x, 0.155, k === 1);
      ball(scene, 0.68, 0.45, 0.055, piece, true);
    },
  },
  { // Out of the window
    w: 1.36,
    room: true,
    draw: (scene) => {
      const { p, kit, piece } = scene;
      const { look } = kit;
      const sky = look.single ? toned(look, look.brights[0], 0.72) : near(look, 210, 0.72);
      p.box(kit.wood, 0.36, -0.58, 0.78, 0.6, 0.03);
      p.flat(sky, 0.4, -0.54, 0.7, 0.52);
      p.clip((c) => c.rect(0.4, -0.54, 0.7, 0.52), () => {
        p.disc(light(look, sky, 0.6), 0.55, -0.4, 0.1, 0.05);
        p.disc(kit.gold, 0.96, -0.44, 0.06);
        p.disc(kit.green, 0.5, 0.06, 0.24, 0.2);
        p.disc(deep(look, kit.green, 0.2), 0.95, 0.06, 0.26, 0.16);
      });
      p.poly(light(look, kit.wood, 0.3), [[0.36, -0.58], [0.24, -0.63], [0.24, 0.05], [0.36, 0.02]]);
      p.clip((c) => c.rect(0.4, -0.54, 0.7, 0.52), () => person(scene, 0, 0.72, 0.1, { ...STAND, hands: [[-0.2, -0.6], [0.2, -0.6]], mood: 'open' }, {}, false, true));
      p.flat(kit.wood, 0.34, -0.01, 0.82, 0.05, 0.02);
      scarf(p, kit, piece, [[0, REST], [0.2, 0.1], [0.4, -0.1], [0.62, -0.22], [0.86, -0.18], [1.0, 0.02], [1.16, 0.12], [1.36, REST]], [1, 1, 0.9, 0.8, 0.8, 0.9, 1, 1]);
      person(scene, 1, 0.24, FLOOR, { ...STAND, hands: [[-0.1, -0.86], [0.17, -0.86]], face: 1 });
      person(scene, 2, 1.14, FLOOR, { ...STAND, hands: [[-0.22, -0.74], [0.2, -0.62]], mood: 'laugh' });
    },
  },
  { // Around the lamp post
    w: 1.24,
    room: false,
    draw: (scene) => {
      const { p, kit, piece } = scene;
      const { ink, gold, look } = kit;
      const metal = lerpColor(ink, look.single ? look.brights[0] : near(look, 200, 0.4), 0.45);
      p.disc(withAlpha(gold, 0.3), 0.62, -0.46, 0.24);
      const slim = 0.42;
      const coil = (k: number): Dot => [k % 2 ? 0.72 : 0.52, 0.06 - k * 0.058];
      for (const k of [1, 3]) scarf(p, kit, piece, [coil(k), [0.62, coil(k)[1] - 0.05], coil(k + 1)], [slim]);
      p.box(metal, 0.585, -0.36, 0.07, 0.86, 0.02);
      p.box(metal, 0.53, 0.42, 0.18, 0.08, 0.02);
      p.poly(gold, [[0.52, -0.56], [0.72, -0.56], [0.68, -0.36], [0.56, -0.36]]);
      p.poly(metal, [[0.48, -0.55], [0.62, -0.64], [0.76, -0.55]]);
      for (const k of [2, 4]) scarf(p, kit, piece, [coil(k), [0.62, coil(k)[1] - 0.012], coil(k + 1)], [slim]);
      scarf(p, kit, piece, [[0, REST], [0.24, 0.16], [0.42, 0.1], [0.6, 0.04], [0.72, 0.0]], [1, 1, 0.75, 0.5, slim]);
      scarf(p, kit, piece, [coil(4), [0.68, -0.25], [0.86, -0.1], [1.0, 0.08], [1.24, REST]], [slim, 0.5, 0.75, 0.95, 1]);
      person(scene, 0, 0.26, FLOOR, { ...STAND, hands: [[-0.1, -0.84], [0.22, -0.8]], face: 1, mood: 'puff' }, {}, false, true);
      person(scene, 1, 1.0, FLOOR, { ...STAND, hands: [[-0.24, -0.94], [0.2, -0.56]], face: 0, mood: 'laugh' });
    },
  },
  { // Twice around the giraffe
    w: 1.62,
    room: false,
    draw: (scene) => {
      const { p, kit, piece } = scene;
      const { gold, wood, ink, look } = kit;
      const hide = light(look, gold, 0.12);
      const spot = lerpColor(wood, gold, 0.15);
      p.curve(ink, 0.02, [[0.34, 0.02], [0.27, 0.12], [0.29, 0.22]]);
      for (const x of [0.42, 0.52, 0.84, 0.94]) p.limb(x === 0.52 || x === 0.84 ? deep(look, hide, 0.14) : hide, [[x, 0.1], [x + 0.005, 0.3], [x, 0.47]], [0.05, 0.034, 0.03]);
      for (const x of [0.42, 0.52, 0.84, 0.94]) p.box(ink, x - 0.036, 0.455, 0.075, 0.045, 0.012);
      p.limb(hide, [[0.92, 0.06], [1.0, -0.2], [1.05, -0.48]], [0.13, 0.085, 0.068]);
      p.blob(hide, [[0.34, 0.08], [0.42, -0.06], [0.7, -0.08], [0.98, -0.06], [1.04, 0.1], [0.92, 0.22], [0.6, 0.22], [0.4, 0.22]]);
      p.limb(hide, [[0.94, 0.04], [1.0, -0.18]], [0.1, 0.08], 0);
      for (const [x, y, r] of [[0.46, 0.04, 0.055], [0.6, 0.12, 0.06], [0.62, -0.01, 0.045], [0.76, 0.04, 0.06], [0.88, 0.13, 0.05], [0.9, 0.0, 0.04], [0.98, -0.02, 0.035]] as const) p.poly(spot, [[x - r, y - r * 0.5], [x + r * 0.2, y - r], [x + r, y - r * 0.2], [x + r * 0.6, y + r], [x - r * 0.6, y + r * 0.8]], 0);
      p.at(1.09, -0.5, 1, (q) => {
        for (const x of [-0.05, 0.02]) {
          q.line(ink, 0.028, [x, -0.05], [x - 0.01, -0.12]);
          q.disc(ink, x - 0.01, -0.13, 0.022);
        }
        q.poly(hide, [[-0.08, -0.05], [-0.17, -0.08], [-0.1, 0.0]]);
        q.blob(hide, [[-0.1, 0.02], [-0.06, -0.08], [0.05, -0.08], [0.19, 0.02], [0.2, 0.09], [0.1, 0.11], [-0.04, 0.08]]);
        q.disc(ink, 0.02, -0.02, 0.018, 0.024);
        q.disc(look.pale, 0.026, -0.028, 0.006);
        q.disc(ink, 0.17, 0.035, 0.008);
        q.arc(ink, 0.013, 0.12, 0.05, 0.045, 0.4, 2.2);
      });
      const coils: readonly (readonly [Dot, Dot])[] = [[[0.9, 0.0], [1.12, -0.1]], [[0.93, -0.16], [1.13, -0.27]]];
      scarf(p, kit, piece, [[0, REST], [0.3, 0.15], [0.6, 0.13], [0.82, 0.05], [1.0, -0.05], coils[0][1]], [1, 1, 0.9, 0.72, 0.55, 0.45]);
      scarf(p, kit, piece, [coils[1][0], [1.03, -0.2], coils[1][1]], [0.45]);
      scarf(p, kit, piece, [[1.09, -0.26], [1.22, -0.18], [1.32, 0.02], [1.44, 0.12], [1.62, REST]], [0.45, 0.6, 0.85, 1, 1]);
      person(scene, 0, 0.2, FLOOR, { ...STAND, hands: [[-0.1, -0.68], [0.2, -0.76]], face: 1 }, {}, false, true);
      needles(scene, 0, 0.3, 0.09, true);
      person(scene, 1, 1.36, FLOOR, { ...STAND, hands: [[-0.26, -0.96], [0.2, -0.56]], face: 0, mood: 'laugh' });
    },
  },
  { // A dog has the end
    w: 1.72,
    room: false,
    draw: (scene) => {
      const { p, kit, piece } = scene;
      const { ink, look, wood, red } = kit;
      fringe(p, kit, 0.66, 0.2, 1);
      scarf(p, kit, piece, [[0, REST], [0.25, 0.1], [0.48, 0.15], [0.66, 0.2]], [1, 1, 0.9, 1]);
      person(scene, 0, 0.28, FLOOR, { hip: [-0.16, -0.36], neck: [-0.24, -0.66], hands: [[0.02, -0.6], [0.06, -0.52]], feet: [[0.02, 0], [0.16, 0]], face: 1, mood: 'open' }, {}, false, true);
      const fur = light(look, wood, 0.42);
      p.at(1.0, 0.3, 1, (q) => {
        q.limb(fur, [[0.18, -0.02], [0.27, -0.12], [0.24, -0.2]], [0.024, 0.02, 0.012]);
        for (const [x, dx] of [[-0.1, -0.06], [0.12, 0.06], [-0.05, -0.07], [0.17, 0.05]] as const) q.limb(fur, [[x, 0.05], [x + dx, 0.19]], [0.036, 0.024]);
        q.blob(fur, [[-0.17, -0.02], [-0.02, -0.08], [0.18, -0.08], [0.22, 0.04], [0.1, 0.09], [-0.12, 0.09]]);
        q.blob(deep(look, fur, 0.35), [[0.02, -0.075], [0.12, -0.082], [0.12, 0.0], [0.03, 0.0]], 0);
        q.blob(fur, [[-0.1, 0.0], [-0.13, -0.13], [-0.2, -0.17], [-0.29, -0.08], [-0.33, -0.02], [-0.25, 0.03]]);
        q.blob(deep(look, fur, 0.45), [[-0.15, -0.16], [-0.08, -0.16], [-0.05, -0.02], [-0.11, -0.02]]);
        q.disc(ink, -0.225, -0.08, 0.015, 0.02);
        q.ball(ink, -0.325, -0.045, 0.022, 0.018, 0, 0);
        q.line(ink, 0.014, [-0.32, 0.0], [-0.22, 0.0]);
        q.line(red, 0.03, [-0.14, 0.0], [-0.08, -0.06]);
      });
      for (const [x, y] of [[0.8, 0.02], [0.9, -0.02], [1.24, 0.1]] as const) p.line(ink, 0.014, [x, y], [x + 0.05, y - 0.05]);
      // And here it begins again
      p.box(wood, 1.28, 0.1, 0.045, 0.4, 0.015);
      p.box(wood, 1.28, 0.3, 0.32, 0.045, 0.015);
      p.box(wood, 1.55, 0.32, 0.04, 0.18, 0.01);
      person(scene, 1, 1.42, FLOOR, { ...SIT, hip: [-0.02, -0.34], hands: [[0.12, -0.5], [0.2, -0.5]], feet: [[0.14, 0], [0.24, 0]], face: 1, legs: [-1, -1] }, {}, false, true);
      scarf(p, kit, piece + 3, [[1.56, 0.17], [1.64, 0.14], [1.72, REST]], [0.8, 0.92, 1]);
      needles(scene, 1, 1.54, 0.12, true);
      ball(scene, 1.14, 0.45, 0.05, piece + 1, false);
    },
  },
  { // The cat is knitted in
    w: 1.42,
    room: true,
    draw: (scene) => {
      const { p, kit, piece } = scene;
      const chair = kit.wools[wrap(piece + 1, kit.wools.length)];
      p.box(kit.wood, 0.04, -0.52, 0.3, 0.22, 0.02);
      p.disc(kit.green, 0.19, -0.41, 0.09, 0.06);
      p.disc(kit.gold, 0.26, -0.47, 0.024);
      p.box(chair, 0.4, -0.24, 0.52, 0.64, [0.2, 0.2, 0.04, 0.04]);
      p.box(light(kit.look, chair, 0.22), 0.44, 0.24, 0.44, 0.16, 0.05);
      person(scene, 0, 0.66, 0.34, { ...SIT, mood: 'smile' }, {}, false, true);
      const fur = lerpColor(kit.gold, kit.wood, 0.4);
      p.limb(fur, [[0.86, 0.12], [0.93, -0.06], [0.86, -0.16]], [0.03, 0.026, 0.018]);
      for (const x of [0.36, 0.95]) p.box(chair, x - 0.07, 0.12, 0.14, 0.34, [0.07, 0.07, 0.02, 0.02]);
      scarf(p, kit, piece, [[0, REST], [0.25, 0.17], [0.5, 0.25], [0.8, 0.23], [1.1, 0.17], [1.42, REST]], [1, 1, 1, 1.12, 1, 1]);
      cat(p, kit, 1.0, 0.0, fur, 'cross');
      for (const x of [0.95, 1.06]) p.limb(fur, [[x, 0.05], [x, 0.1]], [0.024, 0.026]);
      needles(scene, 0, 0.66, 0.155, true);
      person(scene, 1, 1.25, FLOOR, { ...STAND, hands: [[-0.2, -0.7], [0.2, -0.56]], face: 1, mood: 'open' }, { held: [null, mug(kit, piece)] });
      ball(scene, 0.12, 0.44, 0.065, piece + 2);
    },
  },
  { // Three in one scarf
    w: 1.4,
    room: false,
    draw: (scene) => {
      const { p, kit, piece } = scene;
      for (const [k, x] of [0.28, 0.7, 1.12].entries()) person(scene, k, x, FLOOR, { ...STAND, hands: [[-0.15, -0.46], [0.15, -0.46]], mood: (['smile', 'shut', 'laugh'] as const)[k] }, {}, false, k < 2);
      const at = (k: number) => (scene.wears[k].child ? 0.27 : 0.15);
      scarf(p, kit, piece, [[0, REST], [0.28, at(0)], [0.49, 0.22], [0.7, at(1)], [0.91, 0.22], [1.12, at(2)], [1.4, REST]], [1, 0.62, 0.8, 0.62, 0.8, 0.62, 1]);
    },
  },
  { // Folded, for later
    w: 1.4,
    room: true,
    draw: (scene) => {
      const { p, kit, piece } = scene;
      const folds = [0.43, 0.33, 0.23, 0.13];
      p.box(kit.wood, 0.24, 0.47, 0.86, 0.035, 0.01);
      for (const [k, y] of folds.entries()) scarf(p, kit, piece + (k >> 1), [[0.3 + (k % 2) * 0.03, y], [0.68, y - 0.008], [1.04 - (k % 2) * 0.03, y]], [0.36], k * 3);
      scarf(p, kit, piece, [[0, REST], [0.12, 0.1], [0.24, 0.05], [0.42, 0.04]], [1, 0.9, 0.6, 0.4]);
      scarf(p, kit, piece + 1, [[0.9, 0.04], [1.06, 0.04], [1.2, 0.1], [1.4, REST]], [0.4, 0.6, 0.95, 1]);
      person(scene, 0, 0.64, 0.25, { ...SIT, hip: [-0.04, -0.42], neck: [-0.02, -0.72], feet: [[0.2, -0.3], [0.27, -0.26]], hands: [[0.16, -0.56], [0.22, -0.6]], face: 1, legs: [-1, -1], mood: 'shut' }, { held: [null, mug(kit, piece + 1)] }, false, true);
      person(scene, 1, 1.18, FLOOR, { ...STAND, hands: [[-0.2, -0.7], [0.12, -0.7]], face: -1, mood: 'puff' });
      person(scene, 2, 0.14, FLOOR, { ...STAND, hands: [[-0.12, -0.7], [0.2, -0.78]], face: 1 });
      ball(scene, 0.72, -0.02, 0.05, piece + 3, false);
    },
  },
  { // A hammock
    w: 1.62,
    room: false,
    draw: (scene) => {
      const { p, kit, piece } = scene;
      const { wood, green, look, red } = kit;
      for (const [x, s] of [[0.24, 1], [1.38, -1]] as const) {
        p.limb(wood, [[x, 0.5], [x + s * 0.015, 0.1], [x, -0.36]], [0.06, 0.045, 0.036]);
        for (const [dx, dy, r] of [[-0.14, -0.34, 0.14], [0.14, -0.36, 0.14], [0, -0.46, 0.17]] as const) p.ball(green, x + dx, dy, r, r * 0.86);
        for (const [dx, dy] of [[-0.12, -0.38], [0.05, -0.5], [0.13, -0.36]] as const) p.disc(light(look, green, 0.3), x + dx, dy, 0.05, 0.03);
        for (const [dx, dy] of [[-0.05, -0.34], [0.1, -0.46]] as const) p.disc(red, x + dx, dy, 0.018);
      }
      person(scene, 0, 0.92, 0.27, { hip: [0, -0.38], neck: [-0.28, -0.52], hands: [[-0.02, -0.66], [0.02, -0.68]], feet: [[0.42, -0.56], [0.48, -0.5]], face: 1, legs: [-1, -1], mood: 'shut', nod: 0.4 }, { held: [null, mug(kit, piece)] }, false, true);
      scarf(p, kit, piece, [[0, REST], [0.12, 0.06], [0.25, -0.06], [0.48, 0.1], [0.81, 0.24], [1.14, 0.1], [1.37, -0.06], [1.5, 0.06], [1.62, REST]], [1, 0.8, 0.5, 0.85, 1.05, 0.85, 0.5, 0.8, 1]);
      person(scene, 1, 0.55, FLOOR, { ...STAND, hands: [[-0.14, -0.62], [0.2, -0.72]], face: 1 });
    },
  },
  { // Tea on a warm table
    w: 1.44,
    room: true,
    draw: (scene) => {
      const { p, kit, piece } = scene;
      const { look, wood, red } = kit;
      for (const [k, x, s] of [[0, 0.24, 1], [1, 1.2, -1]] as const) {
        p.box(wood, x - s * 0.12 - 0.02, 0.0, 0.045, 0.5, 0.015);
        p.box(wood, x - 0.13, 0.31, 0.26, 0.045, 0.015);
        person(scene, k, x, 0.4, { ...SIT, hands: [[0.16, -0.56], [0.22, -0.62]], feet: [[0.16, 0], [0.25, 0]], face: 1, legs: [-1, -1], mood: k ? 'shut' : 'smile' }, { held: [null, mug(kit, piece + k)] }, s < 0, k === 0);
      }
      person(scene, 2, 0.76, 0.42, { ...STAND, hands: [[-0.12, -0.5], [0.12, -0.5]], mood: 'laugh' });
      p.limb(wood, [[0.72, 0.2], [0.72, 0.47]], [0.04, 0.05]);
      p.box(wood, 0.6, 0.46, 0.24, 0.04, 0.015);
      p.ball(wood, 0.72, 0.17, 0.36, 0.05);
      scarf(p, kit, piece, [[0, 0.12], [0.2, 0.32], [0.42, 0.28], [0.72, 0.22], [1.02, 0.28], [1.24, 0.32], [1.44, REST]], [1, 0.8, 0.8, 0.8, 0.8, 0.8, 1]);
      // Pot and cake
      p.at(0.66, 0.02, 1, (q) => {
        q.limb(red, [[0.07, 0.02], [0.13, -0.02], [0.15, -0.06]], [0.022, 0.016, 0.012]);
        q.arc(red, 0.026, -0.09, 0.0, 0.045, 1.4, 4.8);
        q.ball(red, 0, 0, 0.1, 0.085);
        q.ball(look.pale, 0, -0.09, 0.03, 0.02);
        for (const x of [-0.04, 0, 0.04]) q.disc(look.pale, x, 0.005, 0.012);
      });
      p.box(light(look, wood, 0.5), 0.82, 0.03, 0.15, 0.065, 0.015);
      p.box(look.pale, 0.82, 0.0, 0.15, 0.04, 0.015);
      p.ball(red, 0.895, -0.015, 0.02);
    },
  },
];
const LENGTH = ACTS.reduce((sum, { w }) => sum + w, 0);

// scheme-mode: semantic — bg tints the walls, foregrounds dye the wool
export const zigzagScarfKnitters: PatternGenerator = {
  name: 'zigzag-scarf-knitters',
  displayName: 'Zigzag Scarf Knitters',
  description:
    'A scarf in zigzag stripes that never ends: a row of knitters works on it, it runs over sofas, out of the window, around a lamp post and twice around a giraffe, a dog pulls the other end, and one knitter has knitted the cat in.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const scarfWidth = getParam(options, paramDefs, 'scarfWidth');
    const zigzag = getParam(options, paramDefs, 'zigzag');
    const knitters = getParam(options, paramDefs, 'knitters');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 115);
    const [slideX, slideY, order, firstTone, firstWall] = rolls(forkRand(rand), 5);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const kit: Kit = {
      look,
      ink: lerpColor(ink, base, 0.06),
      wools: single ? [0.96, 0.3, 0.7, 0.14, 0.5].map((level) => toned(look, base, level)) : [hued(4, 0.52), pale, hued(212, 0.46), hued(44, 0.74), hued(345, 0.7), hued(155, 0.46), hued(280, 0.48)],
      wood: hued(28, 0.44),
      green: hued(135, 0.46),
      gold: hued(44, 0.76),
      red: hued(4, 0.54),
      steel: lerpColor(pale, ink, 0.3),
      wide: scarfWidth,
      zigzag,
    };
    const wallLevel = night ? 0.26 : 0.8;
    const walls = single ? [wallLevel, wallLevel - 0.08].map((level) => toned(look, base, level)) : [40, 345, 165, 280].map((hue) => (night ? hued(hue, wallLevel) : lerpColor(pale, hued(hue, 0.7), 0.4)));
    const sky = single ? toned(look, base, night ? 0.34 : 0.7) : night ? hued(215, 0.24) : lerpColor(pale, hued(205, 0.66), 0.62);

    // Each seed goes through the town in its own order
    const stride = [1, 3, 7, 9][Math.floor(order * 4)];
    let far = 0;
    const street = ACTS.map((_, i) => {
      const act = ACTS[(i * stride) % ACTS.length];
      const start = far;
      far += act.w;
      return { act, start };
    });
    const DOWN = FLOOR - TOP + 0.1;
    const offY = 0.06 + (slideY - 0.5) * 0.7;
    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; offY + row * DOWN + TOP < halfY; row++) {
      const y = offY + row * DOWN;
      if (y + FLOOR + 0.1 < -halfY) continue;
      const shift = slideX * LENGTH + row * 4.43;
      for (let turn = Math.floor((-halfX - shift) / LENGTH) - 1; shift + turn * LENGTH < halfX; turn++) {
        const seen = street.map((item, i) => ({ ...item, i, x: shift + turn * LENGTH + item.start })).filter(({ x, act }) => x < halfX + 0.2 && x + act.w > -halfX - 0.2);
        // Rooms and streets
        for (const { act, i, x } of seen) pen.at(x, y, 1, (p) => {
          const { w, room } = act;
          const serial = i + turn * 3 + row;
          const h = FLOOR - TOP + 0.1;
          if (room) {
            const wall = walls[wrap(serial + Math.floor(firstWall * 4), walls.length)];
            p.flat(wall, -0.01, TOP, w + 0.02, h);
            const ornament = night ? light(look, wall, 0.12) : deep(look, wall, 0.1);
            if (wrap(serial, 2)) for (let k = 0; k * 0.16 < w - 0.05; k++) p.flat(ornament, 0.05 + k * 0.16, TOP, 0.05, h);
            else {
              ctx.fillStyle = ornament;
              ctx.beginPath();
              for (let r = 0; r < 8; r++) for (let k = 0; k * 0.18 < w - 0.1; k++) {
                const [cx, cy] = [0.09 + (k + (r % 2) * 0.5) * 0.18, TOP + 0.08 + r * 0.14];
                if (cx > w - 0.03) continue;
                ctx.moveTo(cx, cy - 0.034);
                ctx.lineTo(cx + 0.024, cy);
                ctx.lineTo(cx, cy + 0.034);
                ctx.lineTo(cx - 0.024, cy);
                ctx.closePath();
              }
              ctx.fill();
            }
            p.flat(hued(28, night ? 0.36 : 0.58), -0.01, 0.42, w + 0.02, 0.18);
            p.flat(pale, -0.01, 0.39, w + 0.02, 0.035);
          } else {
            p.flat(sky, -0.01, TOP, w + 0.02, h);
            const roof = lerpColor(sky, hued([210, 280, 345][wrap(serial, 3)], night ? 0.4 : 0.56), 0.5);
            for (let k = 0; k * 0.42 < w - 0.1; k++) {
              const high = -0.02 - wrap(k * 3 + serial, 4) * 0.09;
              const wide = Math.min(0.38, w - k * 0.42 - 0.02);
              p.flat(roof, 0.02 + k * 0.42, high, wide, 0.5);
              p.facet(roof, [k * 0.42, high + 0.004], [0.02 + k * 0.42 + wide / 2, high - 0.14], [0.04 + k * 0.42 + wide, high + 0.004]);
              for (const wx of [0.09, 0.22]) if (wx + 0.08 < wide) p.flat(night ? kit.gold : light(look, sky, 0.6), 0.02 + k * 0.42 + wx, high + 0.06, 0.07, 0.09);
            }
            p.disc(light(look, sky, night ? 0.2 : 0.6), w * 0.4, TOP + 0.16, 0.13, 0.045);
            p.disc(light(look, sky, night ? 0.2 : 0.6), w * 0.4 + 0.1, TOP + 0.13, 0.09, 0.045);
            p.flat(hued(150, night ? 0.3 : 0.56), -0.01, 0.42, w + 0.02, 0.18);
            p.flat(light(look, hued(150, night ? 0.3 : 0.56), 0.3), -0.01, 0.42, w + 0.02, 0.02);
          }
        });
        // The house has a wall between two rooms
        for (const { x } of seen) pen.box(lerpColor(ink, kit.wood, 0.3), x - 0.02, y + TOP, 0.04, DOWN, 0, 0);
        for (const { act, i, x } of seen) {
          const wears = [0, 1, 2].map((k) => {
            const roll = wearAt(row, turn, i * 3 + k);
            const wear = wearOf(look, roll, act.room ? walls[0] : sky, kit.wools);
            const cold = act.room ? 0 : 1;
            const child = roll() < 0.4 && !act.room && k > 0;
            return { ...wear, child, hat: cold && roll() < 0.7 ? ('bobble' as const) : ('none' as const), sleeve: 0.95 };
          });
          const own = rolls(wearAt(row, turn, 90 + i), 3);
          pen.at(x, y, 1, (p) => act.draw({ p, kit, piece: i + wrap(turn, 3) + row * 2 + 20 + Math.floor(firstTone * 7), wears, shown: own.map((roll) => roll < knitters) }));
        }
      }
      pen.flat(lerpColor(ink, kit.wood, 0.3), -halfX - 0.1, y + FLOOR + 0.07, halfX * 2 + 0.2, 0.04);
    }
    ctx.restore();
  },
};
