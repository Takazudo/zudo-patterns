import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tunnelSize', label: 'Tunnel Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'trains', label: 'Trains', min: 0.45, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'stations', label: 'Stations', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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
  line: string;
  gold: string;
  red: string;
  velvet: string;
  wood: string;
  green: string;
  pink: string;
  fur: string;
  /** Inside of the tunnels */
  lit: string;
  earth: string;
  coats: readonly string[];
  /** Tinted glass for spectacles */
  tints: readonly string[];
}

// ── Moles ─────────

type Top = 'none' | 'bowler' | 'beret' | 'bonnet' | 'cap' | 'top' | 'sleep';
interface Mole {
  coat: string;
  hat: Top;
  hatTone: string;
  lens: string;
  rim: string;
  fur: string;
}
const TOPS: readonly Top[] = ['bowler', 'beret', 'none', 'bonnet', 'cap', 'top'];
/** Whatever the number, neighbours never wear the same */
const moleOf = (kit: Kit, n: number): Mole => ({
  coat: kit.coats[wrap(n, kit.coats.length)],
  hat: TOPS[wrap(n * 5 + 1, TOPS.length)],
  hatTone: kit.coats[wrap(n * 2 + 1, kit.coats.length)],
  lens: kit.tints[wrap(n, kit.tints.length)],
  rim: wrap(n, 3) ? kit.gold : kit.red,
  fur: [kit.fur, light(kit.look, kit.fur, 0.18), lerpColor(kit.fur, kit.wood, 0.4)][wrap(n, 3)],
});

/** Head in profile, looks to the right, with a radius of r */
function moleHead(p: Pen, kit: Kit, mole: Mole, x: number, y: number, r: number, turn = 0, mood: 'glad' | 'sleep' | 'shout' = 'glad') {
  const { look, pink } = kit;
  const { fur, lens, rim, hat, hatTone } = mole;
  const line = deep(look, fur, 0.8);
  p.at(x, y, r, (q) => {
    if (hat === 'bonnet') q.ball(hatTone, -0.32, -0.1, 1.12, 1.12);
    q.form(fur, (c) => {
      c.moveTo(-0.95, 0.1);
      c.bezierCurveTo(-1.0, -1.2, 0.5, -1.2, 0.8, -0.44);
      c.quadraticCurveTo(1.3, -0.2, 1.8, 0.02);
      c.quadraticCurveTo(1.4, 0.66, 0.66, 0.78);
      c.bezierCurveTo(-0.2, 1.06, -0.9, 0.9, -0.95, 0.1);
    });
    q.disc(light(look, fur, 0.28), 1.02, 0.36, 0.52, 0.24, -0.3);
    q.ball(pink, 1.8, 0.02, 0.27, 0.24);
    if (mood === 'shout') q.disc(line, 0.98, 0.56, 0.2, 0.17);
    else q.arc(line, 0.09, 0.98, 0.3, 0.3, 0.5, 2.3);
    if (q.pixel > 9) for (const dy of [0.16, 0.3]) q.line(line, 0.04, [1.4, 0.12 + dy * 0.4], [1.76, 0.24 + dy]);
    q.disc(withAlpha(pink, 0.55), 0.36, 0.42, 0.2, 0.14);
    if (mood === 'sleep') {
      q.arc(line, 0.1, 0.6, -0.12, 0.22, 0.3, 2.8);
    } else {
      q.line(rim, 0.1, [-0.7, -0.24], [0.2, -0.2]);
      q.disc(lens, 1.02, -0.2, 0.24, 0.28);
      q.arc(rim, 0.1, 1.02, -0.2, 0.25, -1.7, 1.7);
      q.disc(lens, 0.5, -0.16, 0.36);
      q.arc(rim, 0.12, 0.5, -0.16, 0.36, 0, TAU);
      q.line(withAlpha(look.pale, 0.85), 0.08, [0.34, -0.14], [0.52, -0.34]);
    }
    if (hat === 'bowler') {
      q.form(hatTone, (c) => c.ellipse(-0.1, -0.82, 0.66, 0.62, 0, Math.PI, TAU));
      q.limb(hatTone, [[-0.96, -0.74], [0, -0.84], [0.84, -0.72]], [0.09, 0.09, 0.08]);
    } else if (hat === 'top') {
      q.box(hatTone, -0.6, -1.84, 1.04, 1.04, 0.08);
      q.flat(rim, -0.58, -1.12, 1.0, 0.2);
      q.limb(hatTone, [[-0.92, -0.78], [0, -0.84], [0.78, -0.76]], [0.08, 0.08, 0.08]);
    } else if (hat === 'beret') {
      q.blob(hatTone, [[-1.1, -0.74], [-0.6, -1.24], [0.4, -1.16], [0.62, -0.72], [-0.2, -0.7]]);
      q.line(hatTone, 0.14, [-0.3, -1.2], [-0.24, -1.44]);
    } else if (hat === 'cap') {
      q.form(hatTone, (c) => c.ellipse(-0.14, -0.62, 0.78, 0.56, 0, Math.PI, TAU));
      q.limb(hatTone, [[0.4, -0.66], [1.06, -0.56]], [0.12, 0.09]);
      q.disc(rim, 0.22, -0.84, 0.13);
    } else if (hat === 'bonnet') {
      q.stroke(light(look, hatTone, 0.6), 0.17, (c) => c.ellipse(-0.06, -0.12, 0.5, 1.05, 0.16, -1.9, 1.5));
    } else if (hat === 'sleep') {
      q.blob(hatTone, [[-0.9, -0.5], [-0.3, -1.1], [0.62, -0.6], [-0.2, -0.62]]);
      q.limb(hatTone, [[-0.5, -0.9], [-1.1, -0.8], [-1.4, -0.2]], [0.3, 0.2, 0.08]);
      q.ball(look.pale, -1.42, -0.08, 0.18);
    } else {
      for (const a of [-0.3, 0, 0.3]) q.line(line, 0.07, [-0.1 + a * 0.4, -0.86], [-0.14 + a, -1.16]);
    }
  }, turn, false, 0.085);
}

interface Stand {
  hands?: readonly [Dot, Dot];
  held?: (q: Pen) => void;
  nod?: number;
  mood?: 'glad' | 'sleep' | 'shout';
  mirror?: boolean;
  skirt?: boolean;
}
/** A whole mole, one unit tall, feet on y = 0, looks to the right */
function mole(p: Pen, kit: Kit, who: Mole, x: number, y: number, size: number, { hands = [[-0.24, -0.3], [0.26, -0.34]], held, nod = 0, mood, mirror = false, skirt = false }: Stand = {}) {
  const { look, pink } = kit;
  const { coat, fur, rim } = who;
  p.at(x, y, size, (q) => {
    for (const dx of [-0.11, 0.13]) q.ball(pink, dx + 0.04, -0.025, 0.1, 0.04);
    const [far, near] = hands;
    q.limb(deep(look, coat, 0.2), [[0.06, -0.52], [mix(0.06, near[0], 0.5) + 0.04, mix(-0.52, near[1], 0.5) + 0.05], near], [0.07, 0.065, 0.05]);
    q.ball(pink, ...near, 0.075, 0.06);
    q.form(coat, (c) => {
      c.moveTo(-0.1, -0.64);
      c.bezierCurveTo(-0.26, -0.56, skirt ? -0.36 : -0.32, -0.2, skirt ? -0.32 : -0.2, -0.05);
      c.quadraticCurveTo(0, -0.01, skirt ? 0.32 : 0.2, -0.05);
      c.bezierCurveTo(skirt ? 0.36 : 0.34, -0.2, 0.24, -0.56, 0.1, -0.64);
      c.closePath();
    });
    if (!skirt) for (const by of [-0.42, -0.3, -0.18]) q.disc(rim, 0.17, by, 0.022);
    else q.line(light(look, coat, 0.5), 0.035, [-0.3, -0.12], [0, -0.09], [0.3, -0.12]);
    held?.(q);
    q.limb(coat, [[-0.1, -0.52], [mix(-0.1, far[0], 0.5) - 0.04, mix(-0.52, far[1], 0.5) + 0.05], far], [0.075, 0.07, 0.055]);
    q.ball(pink, ...far, 0.08, 0.065);
    q.limb(light(look, coat, 0.5), [[-0.12, -0.62], [0.12, -0.61]], [0.045, 0.045]);
    moleHead(q, kit, { ...who, fur }, 0.0, -0.78, 0.2, nod, mood);
  }, 0, mirror, 0.03);
}

function rabbit(p: Pen, kit: Kit, x: number, y: number, size: number, coat: string, mirror = false) {
  const { look, pink } = kit;
  const fur = lerpColor(look.pale, kit.wood, 0.16);
  const line = deep(look, fur, 0.8);
  p.at(x, y, size, (q) => {
    for (const dx of [-0.1, 0.12]) q.ball(fur, dx + 0.04, -0.025, 0.12, 0.045);
    for (const [dx, lean] of [[-0.05, -0.2], [0.06, 0.02]]) q.limb(fur, [[dx, -0.94], [dx + lean * 0.4, -1.16], [dx + lean, -1.36]], [0.045, 0.065, 0.035]);
    q.blob(coat, [[-0.12, -0.62], [-0.24, -0.3], [-0.18, -0.06], [0.2, -0.06], [0.24, -0.3], [0.12, -0.62]]);
    // Both pockets are empty
    for (const s of [-1, 1]) {
      q.limb(coat, [[s * 0.12, -0.54], [s * 0.32, -0.42], [s * 0.26, -0.24]], [0.06, 0.05, 0.05]);
      q.poly(look.pale, [[s * 0.14, -0.26], [s * 0.32, -0.3], [s * 0.34, -0.12]]);
      q.ball(fur, s * 0.31, -0.24, 0.055);
    }
    q.ball(fur, 0, -0.8, 0.19, 0.18);
    q.disc(pink, 0.15, -0.78, 0.035);
    q.arc(line, 0.022, 0.05, -0.84, 0.04, Math.PI * 1.1, Math.PI * 1.9);
    q.arc(line, 0.022, 0.1, -0.7, 0.035, Math.PI * 1.1, Math.PI * 1.9);
    q.box(look.pale, 0.09, -0.74, 0.05, 0.05, 0.01, 0.012);
    // Cold sweat
    for (const [dx, dy] of [[-0.24, -0.98], [-0.28, -0.84]]) q.disc(near(look, 200, 0.7), dx, dy, 0.025, 0.04, 0.4);
  }, 0, mirror, 0.028);
}
function worm(p: Pen, tone: string, hat: string, x: number, y: number, size: number, mirror = false) {
  p.at(x, y, size, (q) => {
    q.limb(tone, [[-1.0, 0.1], [-0.6, -0.16], [-0.2, 0.12], [0.2, -0.1], [0.4, -0.5], [0.52, -0.74]], [0.07, 0.13, 0.14, 0.14, 0.14, 0.16]);
    for (const [dx, dy] of [[-0.6, -0.16], [-0.2, 0.12], [0.2, -0.1]]) q.disc(light(q.look, tone, 0.4), dx, dy, 0.05, 0.11, dx * 2);
    q.arc(deep(q.look, tone, 0.75), 0.045, 0.6, -0.78, 0.06, Math.PI * 1.1, Math.PI * 1.9);
    q.arc(deep(q.look, tone, 0.75), 0.04, 0.6, -0.68, 0.06, 0.2, 2.6);
    q.ball(hat, 0.48, -0.9, 0.26, 0.055, -0.1);
    q.form(hat, (c) => c.arc(0.47, -0.92, 0.15, Math.PI, TAU));
  }, 0, mirror, 0.05);
}

// ── Trains. They stand on their rails at y = 0 and run to the right ─────────

function wheels(p: Pen, kit: Kit, spots: readonly number[], r = 0.062) {
  for (const x of spots) {
    p.ball(kit.line, x, -r, r);
    p.disc(kit.gold, x, -r, r * 0.45);
  }
}
/** The engine has the face of a mole */
function engine(p: Pen, kit: Kit, tone: string, driver: Mole) {
  const { look, pink, gold, line } = kit;
  p.form(tone, (c) => {
    c.moveTo(-0.32, -0.06);
    c.lineTo(-0.32, -0.5);
    c.quadraticCurveTo(-0.32, -0.55, -0.26, -0.55);
    c.lineTo(0.0, -0.55);
    c.quadraticCurveTo(0.07, -0.55, 0.09, -0.42);
    c.bezierCurveTo(0.28, -0.42, 0.38, -0.3, 0.45, -0.16);
    c.quadraticCurveTo(0.44, -0.06, 0.34, -0.06);
    c.closePath();
  });
  p.flat(light(look, tone, 0.35), -0.3, -0.21, 0.66, 0.03);
  p.box(kit.lit, -0.25, -0.49, 0.25, 0.23, 0.05, 0.014);
  p.clip((c) => c.rect(-0.25, -0.49, 0.36, 0.23), () => moleHead(p, kit, { ...driver, hat: 'cap' }, -0.15, -0.35, 0.085));
  // Face: spectacles for lamps, a pink nose and whiskers
  p.ball(pink, 0.46, -0.14, 0.045);
  for (const [x, y, r] of [[0.3, -0.31, 0.045], [0.18, -0.33, 0.055]]) {
    p.disc(look.pale, x, y, r);
    p.arc(gold, 0.018, x, y, r, 0, TAU);
  }
  p.arc(line, 0.012, 0.34, -0.15, 0.05, 0.4, 2.2);
  p.ball(gold, -0.13, -0.57, 0.035, 0.03);
  p.box(deep(look, tone, 0.35), -0.32, -0.09, 0.7, 0.05, 0.015);
  wheels(p, kit, [-0.2, 0.02, 0.24]);
}
/** An open coach with velvet seats under a small roof */
function coach(p: Pen, kit: Kit, tone: string, guests: readonly ((q: Pen, x: number, y: number) => void)[]) {
  const { look, velvet, gold } = kit;
  p.line(kit.line, 0.03, [0.3, -0.09], [0.42, -0.09]);
  for (const x of [-0.31, 0.31]) p.line(gold, 0.018, [x, -0.2], [x, -0.52]);
  // Seats
  for (const x of [-0.27, 0.02]) {
    p.box(velvet, x, -0.4, 0.09, 0.28, [0.04, 0.04, 0, 0]);
    p.box(light(look, velvet, 0.14), x + 0.03, -0.2, 0.2, 0.08, 0.02);
    for (const y of [-0.34, -0.27]) p.disc(gold, x + 0.045, y, 0.01);
  }
  guests.forEach((guest, i) => guest(p, -0.12 + i * 0.29, -0.2));
  // Side of the coach
  p.form(tone, (c) => {
    c.moveTo(-0.34, -0.2);
    c.quadraticCurveTo(0, -0.14, 0.34, -0.2);
    c.lineTo(0.31, -0.05);
    c.lineTo(-0.31, -0.05);
    c.closePath();
  });
  p.curve(gold, 0.016, [[-0.32, -0.155], [0, -0.105], [0.32, -0.155]]);
  // Roof with a fringe
  p.form(tone, (c) => {
    c.moveTo(-0.36, -0.5);
    c.quadraticCurveTo(0, -0.62, 0.36, -0.5);
    for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.3 - i * 0.12, -0.455, 0.24 - i * 0.12, -0.5);
    c.closePath();
  });
  wheels(p, kit, [-0.18, 0.18]);
}
const seated = (kit: Kit, who: Mole, mood: 'glad' | 'sleep' | 'shout' = 'glad', paper = false) => (q: Pen, x: number, y: number) => {
  q.blob(who.coat, [[x - 0.04, y - 0.12], [x - 0.08, y + 0.04], [x + 0.09, y + 0.04], [x + 0.06, y - 0.1]]);
  moleHead(q, kit, who, x - 0.005, y - 0.15, 0.086, mood === 'sleep' ? 0.3 : 0, mood);
  if (paper) {
    q.poly(kit.look.pale, [[x + 0.03, y - 0.06], [x + 0.2, y - 0.09], [x + 0.2, y + 0.05], [x + 0.03, y + 0.05]]);
    for (const k of [0, 1]) q.line(lerpColor(kit.look.pale, kit.look.ink, 0.4), 0.01, [x + 0.055, y - 0.03 + k * 0.03], [x + 0.17, y - 0.045 + k * 0.03]);
    q.disc(kit.pink, x + 0.03, y, 0.025);
  }
};
/** A wagon with something good */
function wagon(p: Pen, kit: Kit, tone: string, load: number) {
  const { look, red, green, gold, pink } = kit;
  p.line(kit.line, 0.03, [0.3, -0.09], [0.42, -0.09]);
  if (load === 0) for (const [x, y, a] of [[-0.18, -0.24, -0.5], [0.02, -0.28, 0.2], [0.18, -0.23, 0.6], [-0.06, -0.21, -0.1]]) p.at(x, y, 1, (q) => { // Carrots
    for (const s of [-0.4, 0, 0.4]) q.line(green, 0.025, [0, -0.09], [s * 0.1, -0.18]);
    q.blob(near(look, 26, 0.6), [[-0.055, -0.1], [0.055, -0.1], [0.03, 0.05], [0, 0.13], [-0.03, 0.05]]);
  }, a);
  else if (load === 1) for (const [x, y, r] of [[-0.18, -0.22, 0.1], [0.02, -0.25, 0.12], [0.2, -0.21, 0.09]]) { // Bulbs
    p.line(green, 0.03, [x, y - r], [x + 0.01, y - r - 0.08]);
    p.blob(light(look, near(look, 30, 0.5), 0.2), [[x, y - r * 1.3], [x + r, y], [x, y + r], [x - r, y]]);
    p.curve(near(look, 20, 0.4), 0.014, [[x, y - r * 1.1], [x + r * 0.4, y], [x, y + r]]);
  }
  else for (let k = 0; k < 4; k++) p.limb(k % 2 ? pink : light(look, pink, 0.2), [[-0.24 + k * 0.05, -0.18], [-0.14 + k * 0.08, -0.32 - (k % 2) * 0.06], [0.02 + k * 0.04, -0.2], [0.14 + k * 0.03, -0.33], [0.24, -0.16]], [0.028, 0.03, 0.03, 0.03, 0.026]); // Supper
  p.poly(tone, [[-0.34, -0.22], [0.34, -0.22], [0.28, -0.05], [-0.28, -0.05]]);
  for (const x of [-0.16, 0, 0.16]) p.line(deep(look, tone, 0.35), 0.014, [x, -0.2], [x * 0.9, -0.07]);
  p.line(gold, 0.018, [-0.33, -0.21], [0.33, -0.21]);
  if (load === 0) p.disc(red, 0.27, -0.12, 0.02);
  wheels(p, kit, [-0.18, 0.18]);
}

// ── Tunnels ─────────

interface Track {
  /** Points along the middle of the tunnel, with the direction there */
  spots: readonly (readonly [number, number, number])[];
  long: number;
}
function trackOf(at: (t: number) => Dot, steps: number): Track {
  const points = Array.from({ length: steps + 1 }, (_, i) => at(i / steps));
  let long = 0;
  const spots = points.map(([x, y], i): [number, number, number] => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(steps, i + 1)]];
    if (i) long += Math.hypot(x - points[i - 1][0], y - points[i - 1][1]);
    return [x, y, Math.atan2(b[1] - a[1], b[0] - a[0])];
  });
  return { spots, long };
}
const straight = (x0: number, y0: number, x1: number): Track => ({ spots: [[x0, y0, 0], [x1, y0, 0]], long: x1 - x0 });
/** From one row to another, level at both ends */
const slope = (x0: number, y0: number, x1: number, y1: number): Track =>
  trackOf((t) => {
    const u = 1 - t;
    const mid = (x0 + x1) / 2;
    return [u * u * u * x0 + 3 * u * u * t * mid + 3 * u * t * t * mid + t * t * t * x1, (u * u * u + 3 * u * u * t) * y0 + (3 * u * t * t + t * t * t) * y1];
  }, 22);
const place = ({ spots }: Track, t: number): readonly [number, number, number] => {
  const f = Math.max(0, Math.min(0.9999, t)) * (spots.length - 1);
  const i = Math.floor(f);
  const [a, b] = [spots[i], spots[i + 1]];
  return [mix(a[0], b[0], f - i), mix(a[1], b[1], f - i), mix(a[2], b[2], f - i)];
};
/** The way, moved sideways by `off` */
const follow = (c: Ctx, { spots }: Track, off = 0) => {
  spots.forEach(([x, y, a], i) => {
    const [px, py] = [x - Math.sin(a) * off, y + Math.cos(a) * off];
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  });
};

const [REACH, LEVEL, RADIUS, FLOOR] = [2.3, 1.16, 0.34, 0.25];

function clock(p: Pen, kit: Kit, x: number, y: number, r: number, hour: number) {
  p.ball(kit.gold, x, y, r * 1.2);
  p.disc(kit.look.pale, x, y, r);
  for (let i = 0; i < 12; i++) p.line(kit.line, r * (i % 3 ? 0.06 : 0.13), polar(r * 0.78, (i / 12) * TAU, x, y), polar(r * 0.92, (i / 12) * TAU, x, y));
  p.line(kit.line, r * 0.14, [x, y], polar(r * 0.5, hour * TAU, x, y));
  p.line(kit.line, r * 0.1, [x, y], polar(r * 0.74, hour * 12 * TAU, x, y));
}
const lamp = (p: Pen, kit: Kit, x: number, y: number) => {
  p.disc(withAlpha(kit.gold, 0.3), x, y + 0.05, 0.13);
  p.line(kit.line, 0.014, [x, y - 0.05], [x, y + 0.01]);
  p.form(kit.gold, (c) => {
    c.arc(x, y + 0.05, 0.05, Math.PI, TAU);
    c.closePath();
  });
};
/** Small framed pictures: no words, everybody knows what is meant */
function poster(p: Pen, kit: Kit, x: number, y: number, kind: number) {
  const tone = kit.coats[wrap(kind * 3, kit.coats.length)];
  p.box(kit.wood, x - 0.1, y - 0.13, 0.2, 0.26, 0.01);
  p.flat(light(kit.look, tone, 0.5), x - 0.08, y - 0.11, 0.16, 0.22);
  if (kind % 3 === 0) p.blob(near(kit.look, 26, 0.6), [[x - 0.035, y - 0.05], [x + 0.035, y - 0.05], [x, y + 0.09]], 0.01);
  else if (kind % 3 === 1) {
    p.arc(kit.green, 0.012, x, y + 0.02, 0.05, Math.PI, TAU);
    p.disc(kit.pink, x, y + 0.03, 0.045, 0.035);
    p.disc(kit.gold, x, y - 0.06, 0.02);
  }
  else {
    p.disc(kit.gold, x, y - 0.02, 0.045);
    p.flat(tone, x - 0.08, y + 0.05, 0.16, 0.06);
  }
}

// ── What happens on a platform. It is about two units wide, the edge is y = 0 ─────────

const PLATFORMS: readonly ((p: Pen, kit: Kit, n: number) => void)[] = [
  (p, kit, n) => { // The rabbit has no ticket
    rabbit(p, kit, 0.28, 0, 0.46, kit.coats[wrap(n, kit.coats.length)], true);
    mole(p, kit, { ...moleOf(kit, n + 1), hat: 'cap', coat: kit.velvet, hatTone: kit.velvet }, -0.12, 0, 0.52, { hands: [[0.3, -0.42], [0.2, -0.3]], mood: 'shout' });
    mole(p, kit, moleOf(kit, n + 2), -0.62, 0, 0.44, { hands: [[0.14, -0.4], [0.2, -0.44]], held: (q) => { // Behind the evening paper
      q.poly(kit.look.pale, [[0.1, -0.62], [0.42, -0.56], [0.42, -0.24], [0.1, -0.28]]);
      for (const k of [0, 1, 2]) q.line(lerpColor(kit.look.pale, kit.look.ink, 0.4), 0.018, [0.15, -0.54 + k * 0.08], [0.37, -0.5 + k * 0.08]);
    } });
    mole(p, kit, moleOf(kit, n + 3), 0.72, 0, 0.46, { skirt: true, mirror: true, hands: [[-0.1, -0.3], [0.24, -0.5]] });
  },
  (p, kit, n) => { // Music for a coin
    p.at(0.0, 0, 0.5, (q) => { // A worm for a violin bow
      q.box(kit.wood, 0.3, -0.03, 0.34, 0.05, 0.01);
      q.form(kit.wood, (c) => {
        c.ellipse(0.2, -0.3, 0.2, 0.24, 0, 0, TAU);
        c.moveTo(0.35, -0.56);
        c.ellipse(0.2, -0.56, 0.15, 0.17, 0, 0, TAU);
      });
      q.line(kit.line, 0.04, [0.2, -0.6], [0.2, -1.08]);
    });
    mole(p, kit, { ...moleOf(kit, n), hat: 'beret' }, -0.06, 0, 0.52, { hands: [[0.22, -0.36], [0.28, -0.84]], held: (q) => q.line(kit.gold, 0.025, [0.04, -0.4], [0.56, -0.34]) });
    p.ball(kit.line, 0.38, -0.03, 0.09, 0.035);
    for (const [x, y] of [[0.36, -0.04], [0.41, -0.045]]) p.disc(kit.gold, x, y, 0.016);
    for (const [k, x] of [0.62, 0.78].entries()) mole(p, kit, moleOf(kit, n + 4 + k), x, 0, k ? 0.36 : 0.46, { mirror: true, hands: [[0.12, -0.44], [0.2, -0.44]], skirt: k === 0 });
    worm(p, kit.pink, kit.coats[wrap(n + 1, kit.coats.length)], -0.66, -0.03, 0.24);
  },
  (p, kit, n) => { // A whole family on a string
    mole(p, kit, moleOf(kit, n + 1), -0.5, 0, 0.52, { skirt: true, hands: [[-0.2, -0.3], [0.32, -0.3]] });
    p.curve(kit.red, 0.014, [[-0.33, -0.15], [0.0, -0.08], [0.3, -0.11], [0.64, -0.08]]);
    for (let k = 0; k < 4; k++) mole(p, kit, { ...moleOf(kit, n + 2 + k), hat: k % 2 ? 'none' : 'sleep' }, -0.16 + k * 0.24, 0, 0.27 - k * 0.012, { mirror: k === 2, mood: k === 3 ? 'sleep' : 'glad' });
  },
  (p, kit, n) => { // The last train went an hour ago
    p.box(kit.wood, -0.5, -0.16, 0.62, 0.04, 0.01);
    p.box(kit.wood, -0.5, -0.3, 0.62, 0.05, 0.01);
    for (const x of [-0.44, 0.06]) p.line(kit.wood, 0.03, [x, -0.28], [x, 0]);
    const who = moleOf(kit, n + 2);
    p.limb(who.coat, [[-0.3, -0.24], [0.0, -0.22]], [0.09, 0.08]);
    for (const dx of [0.1, 0.14]) p.ball(kit.pink, dx, -0.22, 0.03, 0.045);
    moleHead(p, kit, { ...who, hat: 'sleep' }, -0.41, -0.27, 0.1, -0.7, 'sleep');
    mole(p, kit, { ...moleOf(kit, n + 3), hat: 'cap' }, 0.46, 0, 0.5, { hands: [[0.24, -0.42], [0.36, -0.24]], held: (q) => { // Sweeps
      q.line(kit.wood, 0.035, [0.16, -0.62], [0.44, -0.08]);
      q.poly(kit.gold, [[0.36, -0.12], [0.5, -0.12], [0.62, 0], [0.34, 0]]);
    } });
    for (const [k, [dx, h]] of [[0.78, 0.16], [0.84, 0.1]].entries()) p.box(kit.coats[wrap(n + k, kit.coats.length)], dx - 0.06, -h, 0.13, h, 0.02);
  },
];

// ── Above, on the lawn. Every scene stands on y = 0 ─────────

const hill = (p: Pen, kit: Kit, x: number, y: number, size: number) => {
  const soil = light(kit.look, kit.earth, 0.12);
  p.at(x, y, size, (q) => {
    q.form(soil, (c) => {
      c.moveTo(-0.5, 0.04);
      c.bezierCurveTo(-0.36, -0.12, -0.3, -0.42, 0, -0.42);
      c.bezierCurveTo(0.3, -0.42, 0.36, -0.12, 0.5, 0.04);
      c.closePath();
    });
    for (const [dx, dy] of [[-0.16, -0.16], [0.1, -0.26], [0.2, -0.08], [-0.04, -0.06]]) q.disc(light(kit.look, soil, 0.25), dx, dy, 0.035, 0.025);
  }, 0, false, 0.03);
};
const LAWNS: readonly ((p: Pen, kit: Kit, n: number, wear: Wear) => void)[] = [
  (p, kit, n, wear) => { // The gardener counts again
    for (const [k, [x, s]] of ([[-0.9, 0.44], [-0.5, 0.36], [0.34, 0.5], [0.78, 0.38], [1.1, 0.42]] as const).entries()) {
      if (k === 2) moleHead(p, kit, moleOf(kit, n), x, -0.2, 0.09, -0.2);
      hill(p, kit, x, 0.02, s);
      if (k !== 2) {
        p.line(kit.wood, 0.014, [x, -s * 0.38], [x, -s * 0.38 - 0.2]);
        p.poly(k % 2 ? kit.red : kit.gold, [[x, -s * 0.38 - 0.2], [x + 0.13, -s * 0.38 - 0.15], [x, -s * 0.38 - 0.1]]);
      }
    }
    p.at(-0.12, 0.01, 0.8, (q) => drawPerson(q, { ...wear, hat: 'straw', hatColor: kit.gold }, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.06, -0.62], [0.24, -0.66]], feet: [[-0.07, 0], [0.08, 0]], face: 1, arms: [1, 1], legs: [1, 1], mood: 'open' }), 0, false, 0.02);
  },
  (p, kit, n) => { // The way down
    for (const [k, x] of [-0.86, -0.6, -0.38].entries()) mole(p, kit, moleOf(kit, n + k), x, 0.01, 0.42 - k * 0.03, { hands: k === 1 ? [[0.2, -0.36], [0.14, -0.7]] : undefined, held: k === 1 ? (q) => { // Moles do not like the sun
      q.line(kit.wood, 0.03, [0.14, -0.4], [0.1, -1.24]);
      q.form(kit.red, (c) => {
        c.moveTo(-0.38, -1.14);
        c.bezierCurveTo(-0.3, -1.6, 0.5, -1.6, 0.58, -1.14);
        for (const dx of [0.36, 0.1, -0.14]) c.quadraticCurveTo(dx + 0.12, -1.24, dx, -1.14);
        c.quadraticCurveTo(-0.26, -1.24, -0.38, -1.14);
      });
    } : undefined });
    // Entrance with a pink nose above it
    p.form(kit.velvet, (c) => {
      c.moveTo(-0.2, 0.02);
      c.lineTo(-0.2, -0.46);
      c.bezierCurveTo(-0.18, -0.92, 0.62, -0.92, 0.64, -0.46);
      c.lineTo(0.64, 0.02);
      c.closePath();
    });
    p.form(kit.lit, (c) => {
      c.moveTo(-0.08, 0.02);
      c.lineTo(-0.08, -0.4);
      c.bezierCurveTo(-0.06, -0.68, 0.5, -0.68, 0.52, -0.4);
      c.lineTo(0.52, 0.02);
      c.closePath();
    });
    for (let k = 0; k < 4; k++) p.flat(lerpColor(kit.lit, kit.earth, 0.3 + k * 0.16), -0.08 + k * 0.1, -0.16 + k * 0.045, 0.6 - k * 0.1, 0.05);
    mole(p, kit, moleOf(kit, n + 4), 0.2, 0.08, 0.4);
    p.ball(kit.gold, 0.22, -0.86, 0.13);
    p.ball(kit.pink, 0.22, -0.86, 0.06, 0.05);
    p.line(kit.line, 0.02, [0.92, 0], [0.92, -0.66]);
    lamp(p, kit, 0.92, -0.72);
  },
  (p, kit, n) => { // Somebody's carrots, for now
    for (let k = 0; k < 6; k++) {
      const x = -0.9 + k * 0.28;
      if (k === 3) continue;
      for (const s of [-0.5, -0.15, 0.2, 0.5]) p.limb(kit.green, [[x, 0.0], [x + s * 0.1, -0.12], [x + s * 0.24, -0.22 + Math.abs(s) * 0.08]], [0.012, 0.024, 0.006]);
    }
    rabbit(p, kit, 0.96, 0.02, 0.62, kit.coats[wrap(n + 2, kit.coats.length)], true);
    hill(p, kit, -0.05, 0.02, 0.4);
    moleHead(p, kit, moleOf(kit, n + 1), -0.06, -0.2, 0.1, -0.3);
    hill(p, kit, -0.05, 0.1, 0.4);
  },
  (p, kit, n) => { // Sunday
    p.box(kit.look.pale, -0.5, -0.03, 1.1, 0.06, 0.02);
    for (const k of [0, 2, 4]) p.flat(kit.red, -0.44 + k * 0.2, -0.03, 0.1, 0.06);
    mole(p, kit, moleOf(kit, n), -0.36, 0, 0.42, { hands: [[0.26, -0.3], [0.3, -0.4]] });
    mole(p, kit, moleOf(kit, n + 1), 0.5, 0, 0.44, { skirt: true, mirror: true, hands: [[0.2, -0.3], [0.3, -0.46]] });
    p.box(kit.gold, 0.0, -0.17, 0.2, 0.15, 0.02);
    p.stroke(kit.wood, 0.016, (c) => c.arc(0.1, -0.16, 0.1, Math.PI, TAU));
    worm(p, kit.pink, kit.velvet, 0.12, -0.23, 0.16);
    hill(p, kit, -0.96, 0.02, 0.4);
    hill(p, kit, 1.06, 0.02, 0.36);
  },
];

// ── Between the tunnels ─────────

const BURIED: readonly ((p: Pen, kit: Kit, soil: string) => void)[] = [
  (p, kit, soil) => { // Stones
    for (const [x, y, r] of [[-0.12, 0.02, 0.1], [0.08, 0.04, 0.07], [0.02, -0.07, 0.05]]) {
      p.ball(light(kit.look, soil, 0.4), x, y, r, r * 0.76, x);
      p.disc(light(kit.look, soil, 0.6), x - r * 0.3, y - r * 0.3, r * 0.3, r * 0.2);
    }
  },
  (p, kit) => worm(p, kit.pink, kit.gold, 0, 0.05, 0.2),
  (p, kit, soil) => { // Ammonite
    p.ball(light(kit.look, soil, 0.5), 0, 0, 0.13);
    p.stroke(deep(kit.look, soil, 0.2), 0.022, (c) => {
      for (let i = 0; i <= 26; i++) c.lineTo(...polar(0.01 + i * 0.0045, i * 0.5));
    });
  },
  (p, kit) => { // Bulb
    const skin = light(kit.look, near(kit.look, 30, 0.5), 0.25);
    for (const a of [1.1, 1.57, 2.0]) p.line(skin, 0.012, [0, 0.07], polar(0.16, a, 0, 0.02));
    p.blob(skin, [[0, -0.15], [0.1, 0], [0, 0.09], [-0.1, 0]]);
    p.limb(kit.green, [[0, -0.13], [0.02, -0.22]], [0.02, 0.006]);
  },
  (p, kit, soil) => { // Bone
    const pale = light(kit.look, soil, 0.72);
    p.line(pale, 0.05, [-0.12, 0.03], [0.12, -0.03]);
    for (const [x, y] of [[-0.14, 0.0], [-0.13, 0.07], [0.14, -0.07], [0.15, 0.0]]) p.disc(pale, x, y, 0.036);
  },
  (p, kit) => { // Treasure
    p.box(kit.wood, -0.14, -0.05, 0.28, 0.15, 0.02);
    p.form(kit.wood, (c) => {
      c.moveTo(-0.14, -0.05);
      c.quadraticCurveTo(-0.12, -0.17, 0, -0.17);
      c.quadraticCurveTo(0.12, -0.17, 0.14, -0.05);
      c.closePath();
    });
    for (const x of [-0.09, 0.09]) p.line(kit.gold, 0.02, [x, -0.13], [x, 0.09]);
    p.disc(kit.gold, 0, -0.04, 0.026);
  },
  (p, kit) => { // Beetle in bed
    const tone = light(kit.look, kit.pink, 0.4);
    p.limb(tone, [[-0.12, 0.05], [0, 0.0], [0.1, 0.03]], [0.07, 0.08, 0.075]);
    for (const x of [-0.06, 0.02]) p.arc(deep(kit.look, tone, 0.3), 0.012, x, 0.02, 0.07, -1.2, 1.2);
    p.arc(deep(kit.look, tone, 0.7), 0.014, 0.12, 0.02, 0.02, 0.2, 2.9);
    p.poly(kit.red, [[0.06, -0.05], [0.18, -0.03], [0.05, -0.16]]);
  },
];

// scheme-mode: semantic — bg tints the sky, the dark end becomes earth, foregrounds make trains and clothes
export const moleTunnelExpress: PatternGenerator = {
  name: 'mole-tunnel-express',
  displayName: 'Mole Tunnel Express',
  description:
    'The underground railway of the moles: tunnels turn, branch and cross below a lawn, engines with pink noses pull coaches with velvet seats, commuters in spectacles wait under the station clock, a rabbit has no ticket and a gardener counts hills.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tunnelSize = getParam(options, paramDefs, 'tunnelSize');
    const trains = getParam(options, paramDefs, 'trains');
    const stations = getParam(options, paramDefs, 'stations');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 50) * tunnelSize;
    const [slideX, slideY, firstPlan, firstTone, firstStage, firstLawn] = rolls(forkRand(rand), 6);
    const trackAt = forkPlaces(rand);
    const soilAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const gold = hued(44, 0.74);
    const earth = hued(22, night ? 0.2 : 0.3);
    const coats = single ? [0.42, 0.7, 0.3, 0.82].map((level) => toned(look, base, level)) : brights.map((color, i) => toned(look, color, [0.5, 0.64, 0.42, 0.58][i % 4]));
    const kit: Kit = {
      look, gold, earth, coats,
      line: lerpColor(ink, base, 0.06),
      red: hued(6, 0.5),
      velvet: hued(350, 0.4),
      wood: hued(26, 0.44),
      green: hued(130, 0.52),
      pink: hued(355, 0.72),
      fur: lerpColor(ink, single ? pale : hued(20, 0.5), 0.3),
      lit: night && single ? toned(look, base, 0.8) : night ? lerpColor(hued(42, 0.56), earth, 0.25) : lerpColor(pale, gold, 0.24),
      tints: single ? [toned(look, base, 0.8), toned(look, base, 0.62)] : [hued(200, 0.76), hued(330, 0.72), hued(130, 0.74), hued(44, 0.84)],
    };
    const firstCoat = Math.floor(firstTone * coats.length);

    // One slice of ground: sky, lawn, and five rows of tunnels
    const ROWS = 5;
    const [toFirst, toLast] = [0.88, 0.66];
    const down = 1.16 + toFirst + (ROWS - 1) * LEVEL + toLast;
    const [offX, offY] = [slideX * REACH * 6, -1.62 + (slideY - 0.5) * 0.44];
    for (let slice = Math.floor((-halfY - offY - toFirst - ROWS * LEVEL) / down); offY + slice * down - 1.2 < halfY; slice++) {
      const lawn = offY + slice * down;
      const bottom = lawn + toFirst + (ROWS - 1) * LEVEL + toLast;
      if (bottom < -halfY) continue;
      const wave = (x: number, k: number, high: number) => Math.sin((x + offX) * 1.1 + k * 2.4) * high + Math.sin((x + offX) * 2.3 + k * 5.1) * high * 0.5;
      const layer = (y: number, k: number, high: number, tone: string, to: number) => {
        ctx.fillStyle = tone;
        ctx.beginPath();
        ctx.moveTo(-halfX - 0.3, to);
        for (let i = Math.floor((-halfX - offX) * 8) - 1; i <= (halfX - offX) * 8 + 1; i++) ctx.lineTo(offX + i / 8, y + wave(offX + i / 8, k, high));
        ctx.lineTo(halfX + 0.3, to);
        ctx.closePath();
        ctx.fill();
      };

      // Sky with a few clouds
      const sky = night ? toned(look, lerpColor(bg, coats[0], 0.3), 0.14) : lerpColor(bg, hued(205, 0.76), 0.24);
      pen.flat(sky, -halfX - 0.1, lawn - 1.3, halfX * 2 + 0.2, 1.4);
      for (let i = Math.floor((-halfX - offX) / 2.6) - 1; i * 2.6 + offX < halfX + 1; i++) {
        const x = i * 2.6 + offX + Math.sin(i * 2.4) * 0.5;
        const y = lawn - 0.86 + Math.sin(i * 4.1) * 0.12;
        ctx.fillStyle = night ? lerpColor(sky, pale, 0.18) : lerpColor(sky, pale, 0.7);
        ctx.beginPath();
        for (const [dx, dy, r] of [[-0.26, 0, 0.12], [-0.06, -0.06, 0.17], [0.18, -0.01, 0.13]]) {
          ctx.moveTo(x + dx + r, y + dy);
          ctx.arc(x + dx, y + dy, r, 0, TAU);
        }
        ctx.roundRect(x - 0.4, y, 0.74, 0.12, 0.06);
        ctx.fill();
      }

      // Layers of earth
      const soils = [earth, lerpColor(earth, hued(14, night ? 0.26 : 0.38), 0.7), deep(look, earth, 0.24), lerpColor(earth, hued(36, night ? 0.24 : 0.36), 0.6), deep(look, earth, 0.4)];
      const soilOf = (y: number) => soils[Math.max(0, Math.min(4, Math.floor((y - lawn) / 1.18)))];
      layer(lawn, 0, 0, soils[0], bottom + 0.2);
      for (let k = 1; k < 5; k++) layer(lawn + k * 1.18, k, 0.09, soils[k], bottom + 0.2);
      for (let i = Math.floor((-halfX - offX) / 0.46); i * 0.46 + offX < halfX; i++) for (let j = 0; j < 12; j++) {
        const [dx, dy, size] = rolls(soilAt(slice, i, j), 3);
        const [x, y] = [offX + (i + dx) * 0.46, lawn + 0.2 + (j + dy) * 0.5];
        if (y < bottom && Math.abs(y) < halfY + 0.1) pen.disc(light(look, soilOf(y), 0.14 + (j % 3) * 0.05), x, y, 0.014 + size * 0.026, 0.012 + size * 0.016);
      }

      // The plan: neighbouring rows meet between two joints, like bricks in a wall
      const yOf = (row: number) => lawn + toFirst + row * LEVEL;
      const tubes: Track[] = [];
      const bridges: Track[] = [];
      const stairs: (Track & { id: number })[] = [];
      const bends: { x: number; y: number; side: 1 | -1; id: number }[] = [];
      const runs: { track: Track; id: number; row: number; kind: 'level' | 'slope'; from: number; to: number }[] = [];
      const halls: { x: number; y: number; id: number }[] = [];
      const first = Math.floor((-halfX - offX) / REACH) - 1;
      const last = Math.ceil((halfX - offX) / REACH);
      for (let column = first; column <= last; column++) {
        const [x0, x1] = [offX + column * REACH, offX + (column + 1) * REACH];
        const own = (row: number) => (column * 7 + row * 3 + slice * 5) | 0;
        const level = (row: number, hall: boolean) => {
          const track = straight(x0, yOf(row), x1);
          tubes.push(track);
          if (hall) halls.push({ x: (x0 + x1) / 2, y: yOf(row), id: own(row) });
          else runs.push({ track, id: own(row), row, kind: 'level', from: 0.02, to: 0.98 });
        };
        const start = wrap(column + slice, 2);
        if (start) level(0, false);
        for (let row = start; row + 1 < ROWS; row += 2) {
          const number = wrap(column * 2 + row * 3 + slice + Math.floor(firstPlan * 7), 7);
          const kind = (['link', 'cross', 'hall', 'link', 'bend', 'cross', 'hall'] as const)[number];
          const [y0, y1] = [yOf(row), yOf(row + 1)];
          if (kind === 'cross') {
            const [falling, rising] = [slope(x0, y0, x1, y1), slope(x0, y1, x1, y0)];
            tubes.push(falling);
            bridges.push(rising);
            runs.push({ track: falling, id: own(row), row, kind: 'slope', from: 0.0, to: 0.36 }, { track: rising, id: own(row) + 11, row, kind: 'slope', from: 0.32, to: 1 });
          } else if (kind === 'bend') {
            bends.push({ x: x0, y: y0, side: 1, id: own(row) * 2 }, { x: x1, y: y0, side: -1, id: own(row) * 2 + 1 });
          } else {
            const hallHere = trackAt(slice, column, row)() < (kind === 'hall' ? 0.3 + stations * 0.9 : stations * 0.5 - 0.05);
            if (kind === 'link') stairs.push({ ...slope(x0 + REACH * 0.14, y0, x1 - REACH * 0.14, y1), id: own(row) });
            level(row, hallHere && row > 0 && kind === 'hall');
            level(row + 1, hallHere);
          }
        }
        if (!start) level(ROWS - 1, false);
      }

      // Ladders lead down from the entrances on the lawn
      const wide = 2.9;
      const sceneOf = (i: number) => wrap(i + slice + Math.floor(firstLawn * LAWNS.length), LAWNS.length);
      const shafts: Track[] = [];
      for (let i = Math.floor((-halfX - offX) / wide) - 1; i * wide + offX < halfX + 1.4; i++) if (sceneOf(i) === 1) {
        const x = offX + (i + 0.5) * wide + 0.22;
        const below = tubes.concat(bridges).flatMap(({ spots }) => spots.slice(1).flatMap((b, k) => {
          const a = spots[k];
          return a[0] <= x && b[0] >= x ? [mix(a[1], b[1], (x - a[0]) / (b[0] - a[0]))] : [];
        }));
        shafts.push({ spots: [[x, lawn + 0.06, Math.PI / 2], [x, Math.min(yOf(2), ...below), Math.PI / 2]], long: 1 });
      }

      // Tunnels: first all walls, then all insides, so that they open into each other
      const wall = lerpColor(kit.wood, pale, night ? 0.1 : 0.26);
      const cut = (tone: string, more: number) => {
        ctx.strokeStyle = tone;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const lines = (list: readonly Track[], r: number) => {
          ctx.lineWidth = r * 2;
          ctx.beginPath();
          for (const track of list) follow(ctx, track);
          ctx.stroke();
        };
        lines(tubes.concat(bridges), RADIUS + more);
        lines(shafts, 0.19 + more);
        lines(stairs, 0.25 + more);
        ctx.lineWidth = (RADIUS + more) * 2;
        ctx.beginPath();
        for (const { x, y, side } of bends) {
          ctx.moveTo(x, y);
          ctx.lineTo(x + side * 0.1, y);
          ctx.arc(x + side * 0.1, y + LEVEL / 2, LEVEL / 2, -Math.PI / 2, Math.PI / 2, side < 0);
          ctx.lineTo(x, y + LEVEL);
        }
        ctx.stroke();
        ctx.fillStyle = tone;
        for (const { x, y } of halls) {
          ctx.beginPath();
          ctx.roundRect(x - 1.0 - more, y - 0.62 - more, 2.0 + more * 2, 0.62 + RADIUS + more * 2, [0.42 + more, 0.42 + more, 0.1, 0.1]);
          ctx.fill();
        }
      };
      const wallLine = deep(look, soils[2], 0.55);
      const inner = kit.lit;
      cut(wallLine, 0.105);
      cut(wall, 0.085);
      cut(wallLine, 0.02);
      cut(inner, 0);
      const ribs = (list: readonly Track[], r: number) => {
        // Rings of brick in the wall behind
        ctx.strokeStyle = lerpColor(inner, wall, 0.4);
        ctx.lineWidth = 0.016;
        ctx.beginPath();
        for (const track of list) {
          const count = Math.round(track.long / 0.26);
          for (let i = 0; i < count; i++) {
            const [x, y, a] = place(track, (i + 0.5) / count);
            if (Math.abs(x) > halfX + 0.4 || Math.abs(y) > halfY + 0.4) continue;
            ctx.moveTo(x + Math.sin(a) * r, y - Math.cos(a) * r);
            ctx.quadraticCurveTo(x - Math.cos(a) * 0.05, y - Math.sin(a) * 0.05, x - Math.sin(a) * r, y + Math.cos(a) * r);
          }
        }
        ctx.stroke();
      };
      ribs(tubes, RADIUS);
      const rails = (list: readonly Track[]) => {
        ctx.lineCap = 'butt';
        ctx.strokeStyle = lerpColor(wall, ink, 0.3);
        ctx.lineWidth = 0.05;
        ctx.beginPath();
        for (const track of list) {
          const count = Math.round(track.long / 0.13);
          for (let i = 0; i < count; i++) {
            const [x, y, a] = place(track, (i + 0.5) / count);
            const [sx, sy] = [x - Math.sin(a) * (FLOOR + 0.045), y + Math.cos(a) * (FLOOR + 0.045)];
            ctx.moveTo(sx - Math.cos(a) * 0.032, sy - Math.sin(a) * 0.032);
            ctx.lineTo(sx + Math.cos(a) * 0.032, sy + Math.sin(a) * 0.032);
          }
        }
        ctx.stroke();
        ctx.lineCap = 'square';
        ctx.strokeStyle = kit.line;
        ctx.lineWidth = 0.024;
        ctx.beginPath();
        for (const track of list) follow(ctx, track, FLOOR + 0.012);
        ctx.stroke();
      };

      // Stairs that move
      for (const track of stairs) {
        const count = Math.round(track.long / 0.12);
        for (let i = 2; i < count - 2; i++) {
          const [x, y, a] = place(track, i / count);
          if (a < 0.2) continue;
          pen.flat(i % 2 ? lerpColor(inner, wall, 0.7) : wall, x - 0.07, y + 0.13, 0.13, 0.05);
        }
        pen.stroke(kit.red, 0.03, (c) => follow(c, { spots: track.spots.slice(6, 17), long: 0 }, 0.0));
        for (const t of [0.42, 0.56]) {
          const [x, y] = place(track, t);
          if (Math.abs(x) < halfX + 0.3 && Math.abs(y) < halfY + 0.4) mole(pen, kit, moleOf(kit, track.id + Math.round(t * 10) + firstCoat), x, y + 0.13, 0.3);
        }
      }
      rails(tubes);
      for (const { spots: [[x, y0], [, y1]] } of shafts) {
        for (const s of [-1, 1]) pen.line(kit.wood, 0.024, [x + s * 0.08, y0 + 0.04], [x + s * 0.08, y1 + FLOOR]);
        for (let y = y0 + 0.1; y < y1 + FLOOR - 0.04; y += 0.09) pen.line(kit.wood, 0.02, [x - 0.08, y], [x + 0.08, y]);
      }

      // Poles in the bends, for those in a hurry
      for (const { x, y, side, id } of bends) {
        const px = x + side * (0.1 + LEVEL / 2 - 0.02);
        if (Math.abs(px) > halfX + 0.8 || y > halfY + 0.4 || y + LEVEL < -halfY - 0.4) continue;
        pen.line(kit.gold, 0.035, [px, y - 0.12], [px, y + LEVEL + 0.16]);
        for (const [k, dy] of [0.56, 1.02].entries()) mole(pen, kit, moleOf(kit, id + k * 2 + firstCoat + 1), px - 0.07, y + dy, 0.36, { hands: [[0.2, -0.62], [0.18, -0.36]], mood: k ? 'glad' : 'shout' });
        // End of the line for trains
        pen.box(kit.red, x + side * 0.1 - 0.05, y + 0.1, 0.1, 0.15, 0.02);
        pen.disc(gold, x + side * 0.1, y + 0.16, 0.028);
      }

      // Halls
      for (const { x, y, id } of halls) {
        if (Math.abs(x) > halfX + 1.2 || y > halfY + 0.8 || y + 0.5 < -halfY) continue;
        const number = id + Math.floor(firstStage * 12);
        const tile = coats[wrap(number + 1, coats.length)];
        pen.at(x, y, 1, (p) => {
          p.clip((c) => c.roundRect(-1.0, -0.62, 2.0, 0.9, [0.42, 0.42, 0, 0]), () => {
            // Tiled wall
            p.flat(lerpColor(inner, tile, 0.22), -1, -0.62, 2, 0.9);
            for (let k = 0; k < 10; k++) p.flat(k % 2 ? tile : light(look, tile, 0.4), -1 + k * 0.2, -0.24, 0.2, 0.05);
            for (const px of [-0.98, -0.5, 0.5, 0.98]) p.flat(lerpColor(inner, tile, 0.5), px - 0.025, -0.62, 0.05, 0.8);
            p.stroke(lerpColor(inner, tile, 0.5), 0.05, (c) => {
              for (const cx of [-0.74, 0, 0.74]) {
                c.moveTo(cx - (cx ? 0.24 : 0.5), -0.44);
                c.quadraticCurveTo(cx, -0.72, cx + (cx ? 0.24 : 0.5), -0.44);
              }
            });
            p.box(light(look, wall, 0.3), -1.05, 0.1, 2.1, 0.3, 0);
            p.flat(gold, -1, 0.11, 2, 0.03);
          });
          clock(p, kit, 0, -0.42, 0.1, wrap(number * 0.37, 1));
          for (const px of [-0.28, 0.28]) lamp(p, kit, px, -0.55);
          poster(p, kit, -0.76, -0.36, wrap(number, 9));
          poster(p, kit, 0.76, -0.36, wrap(number + 4, 9));
          p.at(0, 0.1, 0.92, (q) => PLATFORMS[wrap(number, PLATFORMS.length)](q, kit, number * 3 + firstCoat));
        });
      }
      rails(halls.map(({ x, y }) => straight(x - 1.05, y, x + 1.05)));

      // Trains
      const train = ({ track, id, row, kind, from, to }: (typeof runs)[number]) => {
        const [there, where, cars, ...own] = rolls(trackAt(slice, id, row * 2 + (kind === 'slope' ? 1 : 0)), 8);
        if (there > trains) return;
        const room = track.long * (to - from);
        const count = kind === 'slope' ? (room > 1.4 ? 1 : 0) : cars < 0.3 ? 1 : 2;
        const span = 0.76 + count * 0.72;
        const head = track.long * from + Math.min(room, span) - 0.46 + Math.max(0, room - span) * where;
        const back = wrap(id, 2) === 1 && kind === 'level';
        const tone = coats[wrap(id + firstCoat, coats.length)];
        for (let k = count; k >= 0; k--) {
          const s = head - (k ? 0.42 + (k - 0.5) * 0.72 + 0.02 : 0);
          const t = s / track.long;
          const [x, y, a] = place(track, back ? 1 - t : t);
          const [px, py] = [x - Math.sin(a) * FLOOR, y + Math.cos(a) * FLOOR];
          if (Math.abs(px) > halfX + 0.6 || Math.abs(py) > halfY + 0.7) continue;
          const who = (n: number) => moleOf(kit, id * 3 + k * 2 + n);
          pen.at(px, py, 1, (p) => {
            if (k === 0) engine(p, kit, tone, who(0));
            else if (own[k] < 0.26 && count > 1) wagon(p, kit, coats[wrap(id + k + firstCoat, coats.length)], wrap(id + k, 3));
            else coach(p, kit, coats[wrap(id + k + firstCoat + 1, coats.length)], [
              seated(kit, who(0), own[k] > 0.8 ? 'sleep' : 'glad', own[k] < 0.5),
              wrap(id + k, 5) === 2 ? (q, wx, wy) => worm(q, kit.pink, gold, wx - 0.02, wy, 0.15) : seated(kit, who(1), own[3] > 0.7 ? 'shout' : 'glad'),
            ]);
          }, a, back, 0.016);
        }
      };
      for (const run of runs) if (!bridges.includes(run.track)) train(run);
      // The second line goes over the first
      if (bridges.length > 0) {
        ctx.lineCap = 'butt';
        for (const [tone, more] of [[wallLine, 0.105], [wall, 0.085], [wallLine, 0.02], [inner, 0]] as const) {
          ctx.strokeStyle = tone;
          ctx.lineWidth = (RADIUS + more) * 2;
          ctx.beginPath();
          for (const { spots } of bridges) follow(ctx, { spots: spots.slice(4, 19), long: 0 });
          ctx.stroke();
        }
        ribs(bridges, RADIUS);
        rails(bridges);
        for (const run of runs) if (bridges.includes(run.track)) train(run);
      }

      // Things in the earth, in the middle of each brick of the plan
      for (let column = first; column <= last; column++) for (let row = 0; row < ROWS; row++) for (const side of [0, 1]) {
        const [kindRoll, dx, dy, turn] = rolls(soilAt(slice, column, 50 + row * 2 + side), 4);
        const joint = wrap(column + slice, 2) === wrap(row, 2);
        // Under a joint of two rows there is always room
        if (joint && side) continue;
        const x = offX + (column + (joint ? 0.5 : side ? 0.86 : 0.14)) * REACH;
        const y = yOf(row) + LEVEL / 2;
        const free = tubes.concat(bridges, stairs).every(({ spots }) => spots.every(([tx, ty], i) => {
          const next = spots[Math.min(i + 1, spots.length - 1)];
          const near = Math.max(Math.min(tx, next[0]), Math.min(Math.max(tx, next[0]), x));
          return Math.hypot(near - x, ty - y) > 0.52;
        })) && halls.every((hall) => Math.abs(hall.x - x) > 1.2 || y > hall.y || y < hall.y - 0.9) && bends.every((bend) => Math.abs(bend.x + bend.side * 0.34 - x) > 0.72 || Math.abs(bend.y + LEVEL / 2 - y) > 0.8);
        if (!free || Math.abs(x) > halfX + 0.3 || Math.abs(y) > halfY + 0.3) continue;
        pen.at(x + (dx - 0.5) * 0.2, y + (dy - 0.5) * 0.03, 0.82, (p) => pick(BURIED, kindRoll)(p, kit, soilOf(y)), (turn - 0.5) * 0.3, false, 0.018);
      }

      // Roots and the lawn
      const grass = night ? toned(look, kit.green, 0.34) : kit.green;
      for (let i = Math.floor((-halfX - offX) / 0.62) - 1; i * 0.62 + offX < halfX + 0.3; i++) {
        const [dx, long, lean] = rolls(soilAt(slice, i, 99), 3);
        const x = offX + (i + dx * 0.7) * 0.62;
        const tone = light(look, soils[0], 0.4);
        const end = 0.16 + long * 0.22;
        for (const [a, b] of [[0, 1], [-0.12, 0.6], [0.1, 0.7]]) pen.limb(tone, [[x + a * 0.2, lawn], [x + a * 0.6 + (lean - 0.5) * 0.1, lawn + end * b * 0.5], [x + a + (lean - 0.5) * 0.16, lawn + end * b]], [0.022, 0.014, 0.004], 0);
      }
      pen.form(grass, (c) => {
        const step = 0.1;
        const from = Math.floor((-halfX - offX) / step) - 1;
        const count = Math.ceil((halfX * 2) / step) + 3;
        c.moveTo(offX + from * step, lawn + 0.06);
        for (let k = 0; k <= count; k++) {
          const x = offX + (from + k) * step;
          c.lineTo(x, lawn - 0.01);
          c.lineTo(x + step * 0.5, lawn - 0.075 - (wrap(from + k, 3) === 0 ? 0.03 : 0));
        }
        for (let k = count; k >= 0; k--) c.quadraticCurveTo(offX + (from + k + 0.5) * step, lawn + 0.12, offX + (from + k) * step, lawn + 0.06);
        c.closePath();
      });
      for (let i = Math.floor((-halfX - offX) / wide) - 1; i * wide + offX < halfX + 1.4; i++) {
        const x = offX + (i + 0.5) * wide;
        if (Math.abs(x) > halfX + 1.5 || lawn - 1.1 > halfY || lawn < -halfY - 0.2) continue;
        const wear = wearOf(look, wearAt(slice, i), sky, coats);
        pen.at(x, lawn - 0.015, 1, (p) => LAWNS[sceneOf(i)](p, kit, i * 5 + slice * 3 + firstCoat, wear));
        // Flowers at the seams
        for (const [dx, h] of [[-0.06, 0.2], [0.05, 0.28], [0.16, 0.17]]) {
          const fx = x + wide / 2 + dx;
          pen.line(grass, 0.016, [fx, lawn], [fx + dx * 0.2, lawn - h]);
          for (let k = 0; k < 5; k++) pen.disc(coats[wrap(i + Math.round(h * 50), coats.length)], ...polar(0.035, k * 1.257, fx + dx * 0.2, lawn - h), 0.026);
          pen.disc(gold, fx + dx * 0.2, lawn - h, 0.02);
        }
      }
    }
    ctx.restore();
  },
};
