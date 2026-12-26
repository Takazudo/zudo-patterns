import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'theatreSize', label: 'Theatre Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'audience', label: 'Audience', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'play', label: 'Play', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── The people on the steps. One unit is the height of somebody who sits; the seat is at y = 0. ─────────

const ACTS = ['laugh', 'laugh', 'fig', 'sleep', 'argueRight', 'argueLeft', 'clap', 'watch', 'point', 'laugh', 'watch', 'roll'] as const;
type Act = (typeof ACTS)[number];

interface Guest {
  skin: string;
  hair: string;
  cloak: string;
  trim: string;
  under: string;
  style: number;
  cloth: number;
  act: Act;
}

function guestOf(look: Look, rand: Rand, stone: string, cloths: readonly string[], act: Act): Guest {
  const [a, b, c, d, e, f, g] = rolls(rand, 7);
  const skin = pick(look.skins, a);
  const cloak = distinct(skin, [...cloths.slice(Math.floor(b * cloths.length)), ...cloths, look.pale, look.ink].filter((color) => contrastRatio(color, stone) >= 1.25).concat(look.ink), 80);
  return {
    skin,
    hair: distinct(skin, [c < 0.16 ? lerpColor(look.ink, look.pale, 0.8) : pick(look.hairs, d), ...look.hairs, look.ink], 60),
    cloak,
    trim: distinct(cloak, [pick(cloths, e), look.pale, look.ink], 90),
    under: distinct(cloak, [look.pale, pick(cloths, e), look.ink], 80),
    style: Math.floor(f * 8),
    cloth: Math.floor(g * 6),
    act,
  };
}

function drawGuest(pen: Pen, guest: Guest, props: Props) {
  const { look, pixel } = pen;
  const { skin, hair, cloak, trim, under, style, cloth, act } = guest;
  const detail = pixel > 34;
  const lean = act === 'sleep' ? 0.3 : act === 'laugh' ? -0.12 : act === 'roll' ? 0.2 : 0;
  // Feet on the step below
  for (const s of [-1, 1]) {
    pen.limb(skin, [[s * 0.13, 0.2], [s * 0.12, 0.38]], [0.056, 0.05]);
    pen.ball(deep(look, props.wood, 0.3), s * 0.13, 0.42, 0.075, 0.04);
  }
  const arm = (points: readonly Dot[], sleeve = true) => {
    pen.limb(skin, points, [0.06, 0.052, 0.046]);
    if (sleeve) pen.limb(under, [points[0], between(points[0], points[1], 0.62)], [0.08, 0.076]);
  };
  if (act === 'argueRight' || act === 'point') arm([[0.18, -0.44], [0.4, -0.4], [0.56, -0.56]]);
  if (act === 'argueLeft') arm([[-0.18, -0.44], [-0.38, -0.36], [-0.54, -0.52]]);
  // The cloth that falls from the knees
  pen.poly(deep(look, cloak, 0.34), [[-0.33, 0], [0.33, 0], [0.27, 0.27], [0.12, 0.24], [0, 0.28], [-0.12, 0.24], [-0.27, 0.27]]);
  const body: readonly Dot[] = [[0.02 + lean * 0.4, -0.56], [0.2 + lean * 0.3, -0.5], [0.24, -0.26], [0.38, -0.04], [0.32, 0.1], [0, 0.05], [-0.32, 0.1], [-0.38, -0.04], [-0.24, -0.26], [-0.18 + lean * 0.3, -0.5]];
  const shape = (c: Ctx) => traceSmooth(c, body);
  pen.form(cloak, shape);
  pen.clip(shape, () => {
    // One shoulder shows the shirt
    pen.facet(under, [-0.02 + lean * 0.4, -0.62], [0.34, -0.62], [0.3, -0.2], [0.16, -0.24]);
    if (detail) {
      if (cloth === 1) for (let i = 0; i < 6; i++) pen.line(trim, 0.035, [-0.4 + i * 0.13, -0.3], [-0.3 + i * 0.13, 0.2]);
      if (cloth === 2) for (let i = 0; i < 10; i++) pen.disc(trim, -0.26 + (i % 4) * 0.16 + (Math.floor(i / 4) % 2) * 0.08, -0.26 + Math.floor(i / 4) * 0.13, 0.027);
      if (cloth === 3) pen.line(trim, 0.03, ...Array.from({ length: 11 }, (_, i): Dot => [-0.35 + i * 0.07, -0.05 + (i % 2 ? -0.05 : 0.03)]));
      if (cloth === 4) for (const y of [-0.34, -0.2, -0.06]) pen.curve(trim, 0.035, [[-0.4, y], [0, y + 0.07], [0.4, y]]);
      pen.curve(trim, 0.05, [[-0.4, 0.03], [-0.2, 0.05], [0, 0.01], [0.2, 0.05], [0.4, 0.03]]);
      pen.curve(deep(look, cloak, 0.4), 0.014, [[-0.08 + lean * 0.3, -0.5], [0.05, -0.28], [0.1, 0.04]]);
    } else pen.curve(trim, 0.07, [[-0.4, 0.03], [0, 0.01], [0.4, 0.03]]);
  });
  const [hx, hy] = [lean * (act === 'sleep' ? 0.7 : 0.5), act === 'sleep' ? -0.68 : -0.75];
  pen.at(hx, hy, 0.175, (head) => drawHead(head, { skin, hair, style, hat: style === 1 && cloth > 3 ? 'veil' : cloth === 5 ? 'band' : 'none', hatColor: trim }, act === 'argueRight' ? 1 : act === 'argueLeft' ? -1 : 0, act === 'laugh' || act === 'roll' ? 'laugh' : act === 'sleep' ? 'sleep' : act === 'argueLeft' || act === 'argueRight' ? 'open' : act === 'fig' ? 'puff' : act === 'clap' ? 'shut' : 'smile'), lean * (act === 'sleep' ? 1.3 : 1), false, 0.12);
  if (act === 'fig') {
    arm([[0.2, -0.42], [0.3, -0.24], [0.12, -0.56]]);
    pen.ball(props.fig, 0.1, -0.61, 0.05, 0.055);
    pen.form(props.wood, (c) => c.ellipse(-0.08, -0.02, 0.17, 0.12, 0, 0, Math.PI), 0.03);
    for (const x of [-0.17, -0.08, 0.01]) pen.ball(props.fig, x, -0.04, 0.05, 0.052);
  } else if (act === 'clap') {
    arm([[-0.2, -0.42], [-0.22, -0.2], [-0.04, -0.36]]);
    arm([[0.2, -0.42], [0.22, -0.2], [0.04, -0.36]]);
  } else if (act === 'laugh') {
    arm([[-0.2, -0.42], [-0.26, -0.18], [-0.04, -0.2]]);
    arm([[0.2, -0.42], [0.26, -0.16], [0.06, -0.14]]);
  } else if (act === 'roll') {
    arm([[-0.2, -0.44], [-0.36, -0.6], [-0.32, -0.84]]);
    arm([[0.24, -0.42], [0.42, -0.54], [0.46, -0.8]]);
  } else if (act === 'argueRight') arm([[-0.2, -0.42], [-0.26, -0.2], [-0.06, -0.12]]);
  else if (act === 'argueLeft') arm([[0.2, -0.42], [0.26, -0.2], [0.06, -0.12]]);
}

// ── Masks, with a radius of one ─────────

function mask(pen: Pen, kind: number, color: string, hair: string, trim: string) {
  const { look } = pen;
  const hole = distinct(color, [look.ink, look.pale], 100);
  for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.86, Math.PI * (1.02 + i * 0.12), 0, -0.24), 0.24);
  const face: readonly Dot[] = [[0, -0.92], [0.66, -0.76], [0.9, -0.2], [0.8, 0.46], [0.42, 0.92], [0, 1.04], [-0.42, 0.92], [-0.8, 0.46], [-0.9, -0.2], [-0.66, -0.76]];
  pen.blob(color, face);
  const sad = kind % 3 === 1;
  for (const s of [-1, 1]) {
    // Brows and almond holes for the eyes
    pen.limb(hair, sad ? [[s * 0.2, -0.56], [s * 0.7, -0.3]] : [[s * 0.16, -0.36], [s * 0.42, -0.62], [s * 0.74, -0.42]], sad ? [0.09, 0.05] : [0.05, 0.09, 0.04], 0.03);
    pen.form(hole, (c) => {
      const y = -0.16;
      c.moveTo(s * 0.18, y + (sad ? -0.04 : 0.06));
      c.quadraticCurveTo(s * 0.4, y - 0.18, s * 0.64, y + (sad ? 0.1 : 0.04));
      c.quadraticCurveTo(s * 0.4, y + 0.14, s * 0.18, y + (sad ? -0.04 : 0.06));
    }, 0);
    pen.disc(lerpColor(color, trim, 0.55), s * 0.6, 0.2, 0.15, 0.12);
  }
  pen.limb(deep(look, color, 0.24), [[0, -0.24], [0, 0.14]], [0.06, 0.13], 0);
  if (kind % 3 === 2) for (let i = 0; i < 7; i++) pen.limb(hair, [[-0.6 + i * 0.2, 0.42 + Math.sin((i / 6) * Math.PI) * 0.22], [-0.54 + i * 0.18, 0.94 + Math.sin((i / 6) * Math.PI) * 0.4]], [0.14, 0.05], 0.04);
  pen.form(hole, (c) => {
    if (sad) {
      c.moveTo(-0.5, 0.74);
      c.quadraticCurveTo(-0.36, 0.26, 0, 0.26);
      c.quadraticCurveTo(0.36, 0.26, 0.5, 0.74);
      c.quadraticCurveTo(0, 0.5, -0.5, 0.74);
    } else {
      c.moveTo(-0.58, 0.28);
      c.quadraticCurveTo(0, 0.42, 0.58, 0.28);
      c.quadraticCurveTo(0.42, 0.86, 0, 0.88);
      c.quadraticCurveTo(-0.42, 0.86, -0.58, 0.28);
    }
  }, 0.05, deep(look, color, 0.4));
}

// ── Players. They stand at y = 0 and are about one unit tall. ─────────

interface Props {
  line: string;
  wood: string;
  gold: string;
  fig: string;
  leaf: string;
  red: string;
  cloths: readonly string[];
  masks: readonly string[];
}

type Role = (pen: Pen, props: Props, wears: readonly Wear[], more: boolean) => void;

const STAND: Pose = { hip: [0, -0.45], neck: [0.01, -0.77], hands: [[-0.18, -0.5], [0.24, -0.86]], feet: [[-0.1, 0], [0.1, 0]] };
const role = (change: Partial<Pose>): Pose => ({ ...STAND, ...change });
/** Tunic, sandals and padding */
const costume = (wear: Wear, more: Partial<Wear> = {}): Wear => ({ ...wear, legs: 'skirt', low: wear.top, hat: 'none', sleeve: 0.45, build: 1.25, ...more });
const masked = (kind: number, color: string, hair: string, trim: string, size = 1.3) => (head: Pen) => head.at(0.1, 0, size, (p) => mask(p, kind, color, hair, trim));

const flowersAt = (pen: Pen, props: Props, spots: readonly Dot[]) => spots.forEach(([x, y], i) => {
  const color = props.cloths[i % props.cloths.length];
  for (let k = 0; k < 5; k++) pen.disc(color, ...polar(0.034, (k / 5) * TAU, x, y), 0.026);
  pen.disc(props.gold, x, y, 0.02);
});

/** A donkey in cape and helmet, with one hoof on its way to the heart */
function heroDonkey(pen: Pen, { line, gold, red }: Props, look: Look) {
  const fur = lerpColor(look.ink, look.pale, look.night ? 0.62 : 0.52);
  const muzzle = lerpColor(fur, look.pale, 0.6);
  const hoof = lerpColor(look.ink, look.pale, 0.16);
  const leg = (points: readonly Dot[], far = false) => {
    pen.limb(far ? deep(look, fur, 0.3) : fur, points, [0.09, 0.06, 0.05]);
    const [x, y] = points[points.length - 1];
    pen.box(hoof, x - 0.06, y - 0.05, 0.12, 0.07, 0.02);
  };
  pen.curve(line, 0.05, [[-0.5, -0.64], [-0.66, -0.56], [-0.66, -0.36]]);
  pen.curve(fur, 0.026, [[-0.5, -0.64], [-0.66, -0.56], [-0.66, -0.36]]);
  pen.ball(hoof, -0.66, -0.32, 0.045, 0.08);
  leg([[-0.36, -0.42], [-0.3, -0.22], [-0.38, -0.03]], true);
  leg([[0.26, -0.42], [0.3, -0.22], [0.26, -0.03]], true);
  pen.blob(fur, [[-0.54, -0.58], [-0.3, -0.72], [0.1, -0.68], [0.36, -0.78], [0.46, -0.56], [0.3, -0.34], [0, -0.3], [-0.4, -0.34]]);
  leg([[-0.4, -0.46], [-0.46, -0.24], [-0.46, -0.03]]);
  // The cape flies
  pen.form(red, (c) => {
    c.moveTo(0.34, -0.9);
    c.bezierCurveTo(0.1, -0.86, -0.3, -0.9, -0.86, -0.72);
    c.quadraticCurveTo(-0.74, -0.6, -0.8, -0.42);
    c.quadraticCurveTo(-0.6, -0.5, -0.46, -0.34);
    c.quadraticCurveTo(-0.2, -0.44, 0.1, -0.44);
    c.quadraticCurveTo(0.34, -0.5, 0.4, -0.72);
    c.closePath();
  });
  pen.curve(gold, 0.03, [[-0.76, -0.45], [-0.6, -0.54], [-0.46, -0.39], [-0.2, -0.48], [0.08, -0.485]]);
  leg([[0.32, -0.5], [0.54, -0.44], [0.46, -0.62]]);
  pen.limb(fur, [[0.3, -0.66], [0.44, -0.9], [0.5, -1.06]], [0.17, 0.12, 0.1]);
  pen.ball(gold, 0.35, -0.78, 0.05);
  for (const [x, turn] of [[0.4, -0.32], [0.52, 0.06]]) pen.at(x, -1.18, 1, (ear) => {
    ear.blob(fur, [[-0.05, 0.02], [-0.075, -0.2], [0, -0.38], [0.075, -0.2], [0.05, 0.02]]);
    ear.blob(near(look, 10, 0.68), [[-0.02, -0.04], [-0.034, -0.18], [0, -0.3], [0.034, -0.18], [0.02, -0.04]], 0);
  }, turn);
  pen.blob(fur, [[0.36, -1.16], [0.54, -1.22], [0.7, -1.1], [0.88, -0.98], [0.88, -0.84], [0.72, -0.84], [0.46, -0.94]]);
  pen.blob(muzzle, [[0.76, -1.03], [0.9, -0.99], [0.93, -0.86], [0.8, -0.81], [0.7, -0.88]]);
  pen.disc(look.ink, 0.85, -0.95, 0.016, 0.022);
  pen.curve(look.ink, 0.016, [[0.72, -0.86], [0.79, -0.85], [0.86, -0.89]]);
  pen.arc(look.ink, 0.022, 0.62, -1.07, 0.036, Math.PI, TAU);
  // Helmet with a crest
  pen.form(red, (c) => {
    c.moveTo(0.3, -1.02);
    c.bezierCurveTo(0.12, -1.3, 0.36, -1.54, 0.66, -1.36);
    c.quadraticCurveTo(0.44, -1.32, 0.42, -1.1);
    c.closePath();
  });
  for (let i = 0; i < 6; i++) pen.line(line, 0.012, polar(0.24, 3.0 + i * 0.32, 0.5, -1.16), polar(0.12, 3.0 + i * 0.32, 0.5, -1.16));
  pen.form(gold, (c) => {
    c.moveTo(0.35, -1.06);
    c.bezierCurveTo(0.34, -1.34, 0.66, -1.32, 0.68, -1.14);
    c.quadraticCurveTo(0.52, -1.18, 0.35, -1.06);
  });
}

/** Head of a frog over the head of a player */
const frogHood = (green: string, belly: string) => (head: Pen) => {
  const { look } = head;
  head.blob(green, [[-0.9, -0.5], [0, -0.9], [1.1, -0.5], [1.4, 0.3], [0.9, 0.9], [-0.7, 0.8], [-1.1, 0.1]]);
  head.blob(belly, [[-0.3, 0.5], [0.6, 0.4], [1.34, 0.36], [0.9, 0.86], [0, 0.86]], 0);
  for (const x of [-0.3, 0.7]) {
    head.ball(green, x, -0.86, 0.4);
    head.disc(near(look, 50, 0.8), x, -0.86, 0.26);
    head.disc(look.ink, x + 0.05, -0.86, 0.2, 0.1);
  }
  head.curve(look.ink, 0.1, [[-0.5, 0.2], [0.3, 0.5], [1.26, 0.14]]);
};

/** Each role fills the round floor from about -0.9 to 0.9 */
const ROLES: readonly Role[] = [
  // The hero, and somebody who has to hold up the moon for it
  (pen, props, [wear], more) => {
    pen.at(0.06, 0, 1.02, (p) => heroDonkey(p, props, pen.look));
    if (more) pen.at(-0.86, 0.04, 0.8, (p) => drawPerson(p, costume(wear), role({ hands: [[-0.06, -1.06], [0.12, -1.06]], mood: 'open' }), {
      held: [null, (q) => q.form(props.gold, (c) => {
        c.arc(-0.08, -0.24, 0.22, 0.5, TAU - 0.5);
        c.quadraticCurveTo(-0.04, -0.24, -0.08 + Math.cos(0.5) * 0.22, -0.24 + Math.sin(0.5) * 0.22);
      })],
    }));
    flowersAt(pen, props, [[-0.4, 0.1], [0.5, 0.12], [0.9, -0.06], [0.16, 0.18]]);
  },
  // Two old men with sticks quarrel
  (pen, props, [one, two], more) => {
    for (const s of [-1, 1]) {
      const wear = costume(s < 0 ? one : two, { build: 1.5 });
      pen.at(s * 0.44, 0, 1.04, (p) => drawPerson(p, wear, role({ neck: [0.07, -0.75], hands: [[0.24, -0.5], [0.34, -0.84]], feet: [[-0.16, 0], [0.13, 0]] }), {
        held: [(q) => {
          q.line(props.line, 0.045, [-0.02, -0.12], [0.06, 0.5]);
          q.line(props.wood, 0.026, [-0.02, -0.12], [0.06, 0.5]);
        }, null],
        head: masked(s < 0 ? 2 : 5, props.masks[(s < 0 ? 1 : 2) % props.masks.length], pen.look.pale, props.red),
      }), 0, s > 0);
    }
    if (more) {
      const [x, y] = [0, -0.6];
      for (let i = 0; i < 5; i++) pen.line(props.line, 0.02, polar(0.08, -0.5 - i * 0.54, x, y), polar(0.17, -0.5 - i * 0.54, x, y));
      pen.at(0, 0.1, 0.4, (p) => drawCat(p, lerpColor(pen.look.ink, pen.look.pale, 0.24), pen.look.pale, 'sleep'));
    }
  },
  // The chorus of frogs
  (pen, props, wears, more) => {
    const belly = lerpColor(props.leaf, pen.look.pale, 0.6);
    const steps: readonly Partial<Pose>[] = [
      { hands: [[-0.3, -0.92], [0.3, -0.94]], feet: [[-0.2, 0], [0.18, -0.18]] },
      { hands: [[-0.28, -0.6], [0.3, -0.7]], hip: [0, -0.38], neck: [0.03, -0.7], feet: [[-0.2, 0], [0.2, 0]] },
      { hands: [[-0.34, -0.8], [0.26, -1.0]], feet: [[-0.24, -0.14], [0.1, 0]] },
    ];
    steps.forEach((step, i) => {
      if (i === 1 && !more) return;
      pen.at((i - 1) * 0.6, i === 1 ? 0.1 : -0.02, 0.96, (p) => drawPerson(p, { ...costume(wears[i]), skin: props.leaf, top: props.leaf, low: props.leaf, trim: belly, cloth: 2, shoe: deep(pen.look, props.leaf, 0.5) }, role(step), {
        chest: (q) => q.ball(belly, 0.03, 0.2, 0.07, 0.13),
        head: frogHood(props.leaf, belly),
      }));
    });
  },
  // A god arrives by crane, on a small cloud
  (pen, props, [god, helper], more) => {
    const { look } = pen;
    pen.line(props.line, 0.075, [-0.92, 0.04], [-0.74, -1.3], [0.36, -1.5]);
    pen.line(props.wood, 0.045, [-0.92, 0.04], [-0.74, -1.3], [0.36, -1.5]);
    pen.line(props.wood, 0.035, [-0.86, -0.4], [-0.3, -1.4]);
    pen.line(props.line, 0.016, [0.34, -1.48], [0.34, -0.98]);
    pen.line(props.line, 0.016, [-0.74, -1.3], [-0.56, -0.5]);
    pen.at(0.34, -0.2, 0.92, (p) => {
      drawPerson(p, costume(god, { style: 6, hair: look.pale, top: look.pale, low: look.pale, trim: props.gold, cloth: 0, skin: god.skin }), role({ hip: [0, -0.28], neck: [0, -0.6], feet: [[0.26, -0.1], [0.3, -0.04]], hands: [[-0.28, -0.72], [0.36, -0.7]], legs: [-1, -1], mood: 'laugh' }), {
        held: [null, (q) => q.line(props.gold, 0.035, [-0.06, 0.12], [0.03, 0.0], [-0.02, -0.03], [0.09, -0.16])],
        head: (h) => {
          for (let i = 0; i < 6; i++) h.limb(props.leaf, [polar(1, Math.PI * (1.1 + i * 0.15), 0, -0.2), polar(1.34, Math.PI * (1.18 + i * 0.15), 0, -0.24)], [0.16, 0.04], 0.05);
        },
      });
      p.form(lerpColor(look.pale, props.cloths[1 % props.cloths.length], 0.2), (c) => {
        for (const [x, y, r] of [[-0.3, -0.06, 0.15], [-0.1, -0.14, 0.17], [0.14, -0.1, 0.17], [0.34, -0.04, 0.13], [0, 0.02, 0.18]]) {
          c.moveTo(x + r, y);
          c.arc(x, y, r, 0, TAU);
        }
      });
      p.flat(lerpColor(look.pale, props.cloths[1 % props.cloths.length], 0.2), -0.3, -0.12, 0.6, 0.14, 0.05);
    });
    pen.at(-0.6, 0.05, 0.84, (p) => drawPerson(p, costume(helper), role({ hip: [-0.06, -0.42], hands: [[0.04, -0.72], [0.08, -0.56]], neck: [-0.12, -0.72], feet: [[-0.02, 0], [0.2, 0]], mood: 'puff' })));
    if (more) flowersAt(pen, props, [[0.1, 0.12], [0.6, 0.08]]);
  },
  // A lion with four human legs
  (pen, props, [front, back, brave], more) => {
    const { look } = pen;
    const fur = near(look, 40, 0.66);
    const mane = near(look, 18, 0.44);
    pen.at(0.18, 0, 1.0, (p) => {
      const leg = (x: number, wear: Wear, far: boolean) => {
        p.limb(far ? deep(look, wear.skin, 0.2) : wear.skin, [[x, -0.34], [x + 0.03, -0.2], [x + (far ? 0.08 : -0.02), -0.03]], [0.06, 0.045, 0.034]);
        p.blob(deep(look, props.wood, 0.3), [[x - 0.06 + (far ? 0.1 : 0), -0.05], [x + 0.04 + (far ? 0.1 : 0), -0.05], [x + 0.1 + (far ? 0.1 : 0), 0.01], [x - 0.06 + (far ? 0.1 : 0), 0.01]]);
      };
      for (const [x, wear] of [[-0.42, back], [0.24, front]] as const) {
        leg(x + 0.1, wear, true);
        leg(x, wear, false);
      }
      p.curve(props.line, 0.055, [[-0.6, -0.6], [-0.82, -0.7], [-0.86, -0.98]]);
      p.curve(fur, 0.03, [[-0.6, -0.6], [-0.82, -0.7], [-0.86, -0.98]]);
      p.ball(mane, -0.86, -1.02, 0.07, 0.09);
      const body: readonly Dot[] = [[-0.64, -0.6], [-0.42, -0.86], [-0.1, -0.7], [0.2, -0.86], [0.46, -0.62], [0.42, -0.34], [0.1, -0.3], [-0.3, -0.28], [-0.62, -0.32]];
      p.blob(fur, body);
      for (const [x, y] of [[-0.4, -0.6], [-0.1, -0.48], [0.14, -0.56]]) {
        p.box(lerpColor(fur, look.pale, 0.4), x - 0.06, y - 0.05, 0.12, 0.11, 0.01, 0.01);
        for (const d of [-0.03, 0.03]) p.line(props.line, 0.01, [x + d, y - 0.075], [x + d, y - 0.035]);
      }
      p.form(mane, (c) => {
        for (let i = 0; i < 13; i++) {
          const a = (i / 13) * TAU;
          c.moveTo(0.52 + Math.cos(a) * 0.24 + 0.09, -0.84 + Math.sin(a) * 0.24);
          c.arc(0.52 + Math.cos(a) * 0.24, -0.84 + Math.sin(a) * 0.24, 0.09, 0, TAU);
        }
      });
      p.disc(mane, 0.52, -0.84, 0.25);
      p.ball(fur, 0.54, -0.82, 0.19, 0.18);
      p.ball(look.pale, 0.58, -0.74, 0.11, 0.08, 0, 0.01);
      p.facet(look.ink, [0.53, -0.8], [0.63, -0.8], [0.58, -0.74]);
      for (const s of [-1, 1]) p.disc(look.ink, 0.55 + s * 0.08, -0.88, 0.02, 0.026);
      p.arc(look.ink, 0.014, 0.58, -0.73, 0.045, 0.2, 2.9);
    });
    if (more) pen.at(-0.82, 0.06, 0.86, (p) => drawPerson(p, costume(brave), role({ hands: [[-0.26, -0.92], [0.3, -0.9]], feet: [[-0.26, -0.12], [0.1, 0]], mood: 'open' })), 0, true);
  },
  // A wooden horse with somebody inside
  (pen, props, [pulls, inside], more) => {
    const { look } = pen;
    const { wood, line } = props;
    const plank = lerpColor(wood, look.pale, 0.24);
    pen.line(line, 0.022, [-0.3, -0.12], [-0.74, -0.46]);
    pen.box(wood, -0.34, -0.17, 0.98, 0.09, 0.02);
    for (const x of [-0.2, 0.5]) {
      pen.ball(props.cloths[0], x, -0.05, 0.1);
      pen.disc(props.gold, x, -0.05, 0.03);
    }
    for (const x of [-0.14, 0.44]) pen.limb(plank, [[x, -0.5], [x, -0.16]], [0.06, 0.05]);
    pen.limb(props.cloths[1 % props.cloths.length], [[0.5, -0.66], [0.7, -0.62], [0.72, -0.36]], [0.05, 0.05, 0.02]);
    pen.blob(plank, [[-0.24, -0.72], [0.16, -0.76], [0.52, -0.76], [0.6, -0.56], [0.5, -0.42], [0.14, -0.4], [-0.2, -0.44]]);
    pen.blob(plank, [[0.0, -0.74], [-0.08, -1.14], [-0.2, -1.24], [-0.4, -1.12], [-0.52, -0.98], [-0.46, -0.9], [-0.28, -0.96], [-0.26, -0.6]]);
    pen.poly(plank, [[-0.14, -1.22], [-0.1, -1.36], [-0.04, -1.16]]);
    for (let i = 0; i < 5; i++) pen.limb(props.cloths[1 % props.cloths.length], [[-0.08 + i * 0.015, -1.16 + i * 0.1], [0.04 + i * 0.02, -1.12 + i * 0.1]], [0.05, 0.02]);
    pen.disc(look.ink, -0.27, -1.1, 0.026);
    for (const y of [-0.64, -0.54]) pen.line(deep(look, wood, 0.3), 0.012, [-0.2, y], [0.56, y]);
    // A trap door
    pen.box(lerpColor(look.ink, wood, 0.2), 0.1, -0.7, 0.24, 0.22, 0.01);
    pen.clip((c) => c.rect(0.08, -1, 0.28, 0.52), () => pen.at(0.22, -0.56, 0.09, (h) => drawHead(h, inside, 0, 'smile'), 0, false, 0.13));
    if (more) pen.at(-0.82, 0.02, 0.86, (p) => drawPerson(p, costume(pulls), role({ hip: [-0.06, -0.43], neck: [-0.16, -0.73], hands: [[0.12, -0.56], [0.2, -0.6]], feet: [[-0.3, 0], [0.14, 0]], legs: [1, 1], face: -1, mood: 'puff' })));
  },
  // Double pipe and a dancing goat
  (pen, props, [piper, dancer], more) => {
    const { look } = pen;
    pen.at(-0.5, 0, 1.0, (p) => {
      drawPerson(p, costume(piper), role({ hands: [[0.24, -0.6], [0.26, -0.68]], mood: 'puff' }));
      for (const t of [0.16, 0.44]) {
        p.line(props.line, 0.04, [0.11, -0.84], [0.11 + Math.cos(t) * 0.42, -0.84 + Math.sin(t) * 0.42]);
        p.line(props.wood, 0.022, [0.11, -0.84], [0.11 + Math.cos(t) * 0.42, -0.84 + Math.sin(t) * 0.42]);
      }
    });
    pen.at(0.22, 0, 0.98, (p) => {
      const coat = look.pale;
      const horn = near(look, 38, 0.5);
      p.limb(coat, [[-0.02, -0.36], [0.06, -0.18], [-0.02, -0.02]], [0.09, 0.05, 0.035]);
      p.limb(coat, [[-0.08, -0.36], [-0.24, -0.26], [-0.2, -0.1]], [0.09, 0.05, 0.035]);
      p.limb(coat, [[0.06, -0.76], [0.24, -0.84], [0.3, -0.98]], [0.06, 0.045, 0.034]);
      p.blob(coat, [[-0.16, -0.34], [-0.08, -0.62], [0, -0.86], [0.14, -0.84], [0.16, -0.6], [0.08, -0.32], [-0.06, -0.26]]);
      p.poly(props.cloths[1 % props.cloths.length], [[-0.18, -0.42], [0.12, -0.46], [0.2, -0.2], [0.0, -0.26], [-0.12, -0.16], [-0.26, -0.24]]);
      p.limb(coat, [[0.02, -0.72], [-0.2, -0.78], [-0.28, -0.94]], [0.06, 0.045, 0.034]);
      p.limb(coat, [[-0.14, -0.34], [-0.24, -0.42]], [0.04, 0.02]);
      p.limb(horn, [[0.0, -1.1], [-0.08, -1.26], [-0.22, -1.24]], [0.035, 0.03, 0.01]);
      p.limb(coat, [[-0.02, -1.04], [-0.16, -1.0]], [0.04, 0.02]);
      p.blob(coat, [[-0.04, -1.12], [0.1, -1.14], [0.28, -0.98], [0.24, -0.9], [0.06, -0.9], [-0.04, -0.98]]);
      p.poly(coat, [[0.14, -0.92], [0.22, -0.92], [0.16, -0.78]]);
      p.arc(look.ink, 0.018, 0.1, -1.03, 0.03, Math.PI, TAU);
      p.disc(look.ink, 0.26, -0.96, 0.014);
    });
    if (more) pen.at(0.78, 0.04, 0.84, (p) => drawPerson(p, costume(dancer, { build: 1 }), role({ hands: [[-0.3, -0.9], [0.24, -1.02]], feet: [[-0.06, 0], [0.22, -0.2]], face: -1, mood: 'laugh' }), {
      head: masked(0, props.gold, props.red, props.red, 1.2),
    }));
  },
  // A big jug, and somebody who hides in it
  (pen, props, [seeks, hides, cook], more) => {
    const { look } = pen;
    const clay = near(look, 16, 0.48);
    pen.at(0.42, 0.02, 1, (p) => {
      p.at(0, -0.86, 0.115, (h) => drawHead(h, hides, -1, 'smile'), 0, false, 0.12);
      for (const s of [-1, 1]) p.ball(hides.skin, s * 0.16, -0.78, 0.035);
      p.blob(clay, [[-0.14, -0.74], [0.14, -0.74], [0.17, -0.62], [0.34, -0.42], [0.26, -0.12], [0.12, 0], [-0.12, 0], [-0.26, -0.12], [-0.34, -0.42], [-0.17, -0.62]]);
      p.box(clay, -0.21, -0.79, 0.42, 0.07, 0.03);
      const band = deep(look, clay, 0.7);
      for (const y of [-0.52, -0.24]) p.curve(band, 0.025, [[-0.3, y], [0, y + 0.05], [0.3, y]]);
      p.curve(band, 0.025, Array.from({ length: 11 }, (_, i): Dot => [-0.28 + i * 0.056, -0.36 + (i % 2) * 0.06]));
      for (const s of [-1, 1]) p.curve(props.line, 0.04, [[s * 0.18, -0.66], [s * 0.34, -0.7], [s * 0.3, -0.48]]);
    });
    pen.at(-0.4, 0, 1, (p) => drawPerson(p, costume(seeks), role({ neck: [0.08, -0.74], hands: [[-0.16, -0.5], [0.22, -0.9]], feet: [[-0.18, 0], [0.16, 0]] }), { head: masked(1, props.masks[3 % props.masks.length], props.line, props.red) }));
    if (more) pen.at(-0.9, 0.05, 0.8, (p) => drawPerson(p, costume(cook), role({ hands: [[0.16, -0.6], [0.26, -0.98]], mood: 'laugh' }), { held: [null, (q) => q.limb(props.wood, [[0, 0.06], [0.03, -0.3]], [0.018, 0.045])] }));
  },
];

// ── The theatre ─────────

interface Theatre {
  look: Look;
  props: Props;
  /** Radius of the round floor */
  floor: number;
  rings: number;
  deepness: number;
  /** The half circle goes from here to there */
  from: number;
  to: number;
  stone: string;
  paving: string;
  accent: string;
}
const SQUASH = 0.56;
const RISE = 0.088;

const radiusOf = ({ floor, deepness }: Theatre, k: number) => floor + k * deepness;
const seatAt = (theatre: Theatre, k: number, angle: number): Dot => {
  const r = radiusOf(theatre, k);
  return [Math.cos(angle) * r, Math.sin(angle) * r * SQUASH - (k + 1) * RISE];
};

function drawSteps(pen: Pen, theatre: Theatre) {
  const { look, rings, from, to, stone, paving, props, accent } = theatre;
  const { line } = props;
  const top = lerpColor(stone, look.pale, look.night ? 0.12 : 0.4);
  const face = deep(look, stone, look.night ? 0.42 : 0.2);
  const edge = lerpColor(stone, line, 0.75);
  const wedge = (color: string, r: number, lift: number, rim = pen.rim) => pen.form(color, (c) => {
    c.moveTo(0, -lift);
    c.ellipse(0, -lift, r, r * SQUASH, 0, from, to);
    c.closePath();
  }, rim, edge);
  // The wall at the back
  const outer = radiusOf(theatre, rings) + 0.03;
  const crown = (rings + 0.7) * RISE;
  pen.form(face, (c) => {
    c.ellipse(0, -crown, outer, outer * SQUASH, 0, from, to);
    c.lineTo(Math.cos(to) * outer, Math.sin(to) * outer * SQUASH + 0.05);
    c.ellipse(0, 0.05, outer, outer * SQUASH, 0, to, from, true);
    c.closePath();
  }, pen.rim, edge);
  const aisles = [0.1, 0.366, 0.633, 0.9].map((t) => mix(from, to, t));
  for (let k = rings; k >= 1; k--) {
    const r = radiusOf(theatre, k);
    wedge(top, r, k * RISE);
    // Stairs between the blocks
    // The upright side below the seat
    wedge(face, radiusOf(theatre, k - 1), k * RISE, 0.008);
    wedge(top, radiusOf(theatre, k - 1), (k - 1) * RISE, 0);
    for (const angle of aisles) for (const half of [0, 1, 2]) {
      const [a, b] = [r - (half / 3) * theatre.deepness, r - ((half + 1) / 3) * theatre.deepness];
      const wide = 0.085 * (0.7 + (0.3 * r) / radiusOf(theatre, rings));
      const spot = (radius: number, side: number, drop: number): Dot => [Math.cos(angle) * radius - Math.sin(angle) * side * wide, (Math.sin(angle) * radius + Math.cos(angle) * side * wide) * SQUASH - (k - drop / 3) * RISE];
      const tread = lerpColor(look.pale, accent, look.night ? 0.5 : 0.24);
      pen.facet(deep(look, tread, 0.34), spot(b, -1, half), spot(b, 1, half), spot(b, 1, half + 1), spot(b, -1, half + 1));
      pen.poly(tread, [spot(a, -1, half), spot(a, 1, half), spot(b, 1, half), spot(b, -1, half)], 0.007);
    }
  }
  // Both ends of the steps
  for (const angle of [from, to]) for (let k = rings; k >= 1; k--) {
    const [a, b] = [radiusOf(theatre, k - 1), radiusOf(theatre, k)];
    const [ax, ay, bx, by] = [Math.cos(angle) * a, Math.sin(angle) * a * SQUASH, Math.cos(angle) * b, Math.sin(angle) * b * SQUASH];
    pen.form(deep(look, stone, 0.32), (c) => {
      c.moveTo(ax, ay - k * RISE);
      c.lineTo(bx, by - k * RISE);
      c.lineTo(bx, by + 0.04);
      c.lineTo(ax, ay + 0.04);
      c.closePath();
    }, 0.01, edge);
  }
  // The round floor with a border of waves
  const r = theatre.floor;
  pen.form(face, (c) => c.ellipse(0, 0.035, r, r * SQUASH, 0, 0, TAU), pen.rim, edge);
  pen.form(paving, (c) => c.ellipse(0, 0, r, r * SQUASH, 0, 0, TAU), pen.rim, edge);
  const ring = (at: number, color: string, wide: number) => pen.stroke(color, wide, (c) => c.ellipse(0, 0, r * at, r * at * SQUASH, 0, 0, TAU));
  ring(0.9, accent, 0.05);
  ring(0.78, lerpColor(paving, accent, 0.5), 0.014);
  const count = 44;
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * TAU;
    pen.facet(lerpColor(look.pale, paving, 0.2), ...([[0.87, 0], [0.935, 0.5], [0.87, 1]] as const).map(([at, step]): Dot => {
      const a = angle + (step * TAU) / count;
      return [Math.cos(a) * r * at, Math.sin(a) * r * at * SQUASH];
    }));
  }
  for (let i = 0; i < 12; i++) pen.line(lerpColor(paving, accent, 0.35), 0.01, [Math.cos((i / 12) * TAU) * r * 0.3, Math.sin((i / 12) * TAU) * r * 0.3 * SQUASH], [Math.cos((i / 12) * TAU) * r * 0.74, Math.sin((i / 12) * TAU) * r * 0.74 * SQUASH]);
}

/** Between two posts masks hang and wait */
function drawWings(pen: Pen, props: Props, first: number, count: number, look: Look) {
  const half = 0.17 * count + 0.05;
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(props.line, 0.2), s * half, 0.02, 0.1, 0.03);
    pen.box(props.wood, s * half - 0.025, -0.62, 0.05, 0.64, 0.01);
    pen.ball(props.gold, s * half, -0.64, 0.035);
  }
  pen.box(props.wood, -half - 0.06, -0.6, half * 2 + 0.12, 0.045, 0.015);
  for (let i = 0; i < count; i++) {
    const x = (i - (count - 1) / 2) * 0.34;
    const drop = -0.34 + (i % 2) * 0.05;
    pen.line(props.line, 0.012, [x, -0.57], [x - 0.08, drop - 0.12]);
    pen.line(props.line, 0.012, [x, -0.57], [x + 0.08, drop - 0.12]);
    const k = wrap(first + i, 90);
    pen.at(x, drop, 0.135, (p) => mask(p, k, props.masks[k % props.masks.length], [props.line, props.red, lerpColor(look.ink, look.pale, 0.5)][k % 3], props.red), (i % 2 ? 1 : -1) * 0.06, false, 0.08);
  }
}

function pine(pen: Pen, props: Props, size: number, kind: number) {
  const { look } = pen;
  pen.at(0, 0, size, (p) => {
    p.disc(withAlpha(props.line, 0.2), 0.02, 0.01, 0.2, 0.05);
    if (kind === 0) {
      // Umbrella pine
      p.limb(deep(look, props.wood, 0.2), [[0, 0], [0.03, -0.3], [-0.02, -0.58]], [0.045, 0.034, 0.03]);
      p.limb(deep(look, props.wood, 0.2), [[0.02, -0.38], [0.16, -0.56]], [0.024, 0.018]);
      for (const [x, y, rx] of [[0.2, -0.62, 0.22], [-0.16, -0.68, 0.28], [0.04, -0.8, 0.26]]) {
        p.form(props.leaf, (c) => {
          c.moveTo(x - rx, y);
          c.bezierCurveTo(x - rx * 0.9, y - rx * 0.8, x + rx * 0.9, y - rx * 0.8, x + rx, y);
          c.quadraticCurveTo(x, y + rx * 0.24, x - rx, y);
        });
        p.curve(lerpColor(props.leaf, look.pale, 0.35), 0.016, [[x - rx * 0.6, y - rx * 0.22], [x - rx * 0.1, y - rx * 0.42], [x + rx * 0.4, y - rx * 0.32]]);
      }
    } else {
      // Cypress
      p.box(deep(look, props.wood, 0.2), -0.03, -0.12, 0.06, 0.13, 0.01);
      p.blob(props.leaf, [[0, -1.02], [0.09, -0.7], [0.14, -0.36], [0.08, -0.08], [-0.08, -0.08], [-0.14, -0.36], [-0.09, -0.7]]);
      for (const [x, y] of [[-0.04, -0.7], [0.05, -0.52], [-0.05, -0.34], [0.05, -0.2]]) p.curve(lerpColor(props.leaf, look.pale, 0.35), 0.014, [[x, y], [x + 0.01, y - 0.07], [x + 0.035, y - 0.11]]);
    }
  });
}

function column(pen: Pen, props: Props, stone: string, broken: boolean) {
  const { look } = pen;
  const high = broken ? 0.42 : 0.8;
  const light1 = lerpColor(stone, look.pale, 0.35);
  pen.disc(withAlpha(props.line, 0.2), 0.04, 0.01, 0.2, 0.05);
  pen.box(stone, -0.13, -0.06, 0.26, 0.07, 0.01);
  if (broken) pen.poly(light1, [[-0.085, -0.06], [-0.075, -high], [-0.03, -high - 0.05], [0.01, -high + 0.02], [0.075, -high - 0.03], [0.085, -0.06]]);
  else pen.poly(light1, [[-0.085, -0.06], [-0.07, -high], [0.07, -high], [0.085, -0.06]]);
  for (const x of [-0.045, 0, 0.045]) pen.line(deep(look, stone, 0.3), 0.012, [x, -0.09], [x * 0.85, -high + 0.05]);
  if (broken) return;
  pen.box(stone, -0.11, -high - 0.05, 0.22, 0.06, 0.02);
  pen.box(light1, -0.13, -high - 0.09, 0.26, 0.045, 0.008);
}

function goose(pen: Pen, props: Props) {
  const { look } = pen;
  const beak = near(look, 28, 0.58);
  // The best seat has a cushion and a back
  pen.box(lerpColor(props.gold, look.pale, 0.2), -0.2, -0.36, 0.4, 0.42, [0.12, 0.12, 0.02, 0.02]);
  pen.box(props.red, -0.17, -0.03, 0.34, 0.08, 0.04);
  pen.blob(look.pale, [[-0.26, -0.24], [-0.08, -0.2], [0.08, -0.26], [0.17, -0.14], [0.08, 0], [-0.1, 0]]);
  pen.limb(look.pale, [[0.08, -0.18], [0.12, -0.36], [0.07, -0.5]], [0.06, 0.036, 0.05]);
  pen.poly(beak, [[0.1, -0.53], [0.22, -0.48], [0.1, -0.45]], 0.012);
  pen.disc(look.ink, 0.085, -0.515, 0.014);
  pen.blob(lerpColor(look.pale, look.ink, 0.16), [[-0.2, -0.2], [0, -0.17], [0.05, -0.1], [-0.06, -0.05]], 0.01);
}

// scheme-mode: semantic — bg for the hills, foregrounds for stone, cloaks and masks
export const amphitheatreComedySteps: PatternGenerator = {
  name: 'amphitheatre-comedy-steps',
  displayName: 'Amphitheatre Comedy Steps',
  description:
    'Comedy day in the old stone theatres: people in patterned cloaks laugh, sleep, argue and eat figs on fans of steps, a donkey plays the hero, frogs dance, masks hang in the wings and a goose has the best seat.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const theatreSize = getParam(options, paramDefs, 'theatreSize');
    const audience = getParam(options, paramDefs, 'audience');
    const play = getParam(options, paramDefs, 'play');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 84);
    const [slideX, slideY, firstRole, firstMask, firstHue, roleStep, leanRoll] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const seatRand = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.36, 1.86];
    const [offX, offY] = [(slideX - 0.5) * across, 0.66 + (slideY - 0.5) * 0.5];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = look.single ? [0.2, 0.42, 0.62].map((level) => toned(look, look.brights[0], night ? level + 0.2 : level)) : look.brights;
    const cloths = look.single ? colors : look.brights.map((color, i) => toned(look, color, (night ? 0.6 : 0.46) + [0, 0.12, -0.08][i % 3]));
    const props: Props = {
      line,
      wood: lerpColor(near(look, 24, 0.42), near(look, 34, 0.44), 0.5),
      gold: near(look, 45, 0.76),
      fig: near(look, 300, 0.34),
      leaf: near(look, 140, night ? 0.46 : 0.42),
      red: near(look, 5, 0.46),
      cloths,
      // A mask must never look like a face, so it keeps away from skin
      masks: [pale, near(look, 45, 0.76), ...cloths].filter((color, i) => i < 1 || look.single || look.skins.every((skin) => distinct(skin, [color, pale], 88) === color)),
    };
    const stones = [0, 1, 2].map((i) => {
      const warm = lerpColor(near(look, 38, 0.7), pale, look.single ? 0.3 : 0.45);
      const tone = lerpColor(warm, colors[wrap(i + Math.floor(firstHue * 5), colors.length)], look.single ? 0.04 : 0.16);
      return toned(look, tone, night ? 0.5 : look.single ? 0.78 : 0.8);
    });
    // Hills with dry grass
    const land = night ? toned(look, lerpColor(bg, props.leaf, 0.45), 0.17) : lerpColor(bg, props.leaf, look.single ? 0.24 : 0.42);
    const far = night ? toned(look, lerpColor(bg, props.leaf, 0.4), 0.11) : lerpColor(bg, props.leaf, look.single ? 0.12 : 0.24);
    pen.flat(land, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const stride = pick([1, 3, 5, 7], roleStep);
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        for (let i = 0; i < 12; i++) {
          const [tx, ty] = rolls(cellAt(row, col, 10 + i), 2);
          const [gx, gy] = [x + (tx - 0.5) * 2, ground - 0.1 + ty * 0.8];
          if (i % 3 === 0) pen.disc(far, gx, gy, 0.2 + ty * 0.1, 0.05);
          for (const k of [-1, 0, 1]) pen.line(lerpColor(land, night ? pale : line, 0.35), 0.012, [gx, gy], [gx + k * 0.03, gy - 0.05]);
        }
      }
      for (let col = from; col <= to; col++) {
        const [tint, more, turnRoll] = rolls(cellAt(row, col), 3);
        const serial = col + row * 3;
        const lean = (wrap(col + row + Math.round(leanRoll), 2) ? 1 : -1) * (0.2 + turnRoll * 0.16);
        const stone = stones[wrap(serial, stones.length)];
        const accent = cloths[wrap(serial + Math.floor(firstHue * 7), cloths.length)];
        const theatre: Theatre = {
          look,
          props,
          floor: 0.72,
          rings: 5,
          deepness: 0.192,
          from: Math.PI * 0.96 + lean,
          to: Math.PI * 2.04 + lean,
          stone,
          paving: night ? toned(look, lerpColor(stone, accent, 0.4), 0.34) : lerpColor(lerpColor(stone, pale, 0.5), accent, look.single ? 0.1 : 0.22),
          accent,
        };
        const x = shift + col * across;
        pen.at(x, ground, theatreSize, (cell) => {
          if (x + 2 * theatreSize < -halfX || x - 2 * theatreSize > halfX) return;
          drawSteps(cell, theatre);
          // Everybody finds a place
          const people: { x: number; y: number; draw: () => void }[] = [];
          for (let k = 1; k <= theatre.rings; k++) {
            const r = radiusOf(theatre, k - 1);
            const count = Math.round((r * Math.abs(theatre.to - theatre.from)) / 0.25);
            for (let i = 0; i < count; i++) {
              const own = seatRand(row, col, k * 100 + i);
              const [has, wobble, tall] = rolls(own, 3);
              const t = (i + 0.5) / count;
              if ([0.1, 0.366, 0.633, 0.9].some((aisle) => Math.abs(t - aisle) < 0.36 / count + 0.022)) continue;
              const angle = mix(theatre.from, theatre.to, t);
              const [px, py] = seatAt(theatre, k - 1, angle);
              if (k === 1 && Math.abs(angle - Math.PI * 1.5) < 0.17) continue;
              if (has > audience) {
                // An empty place with a cushion
                if (wobble < 0.3) people.push({ x: px, y: py, draw: () => cell.box(cloths[Math.floor(tall * cloths.length)], px - 0.08, py - 0.035, 0.16, 0.05, 0.02, 0.008) });
                continue;
              }
              // Neighbours argue with each other
              const act = ACTS[wrap(i + Math.floor(firstMask * 12) + k * 5 + serial * 7, ACTS.length)];
              const size = 0.325 * (0.93 + tall * 0.14);
              people.push({ x: px, y: py, draw: () => cell.at(px + (wobble - 0.5) * 0.02, py, size, (p) => drawGuest(p, guestOf(look, own, stone, cloths, act), props), 0, false, 0.032) });
            }
          }
          const [gx, gy] = seatAt(theatre, 0, Math.PI * 1.5);
          people.push({ x: gx, y: gy, draw: () => cell.at(gx, gy + 0.02, 0.62, (p) => goose(p, props), 0, serial % 2 === 0) });
          people.sort((a, b) => a.y - b.y);
          for (const { draw } of people) draw();
          // The play
          const wears = [0, 1, 2].map((i) => {
            const wear = wearOf(look, wearAt(row, col, i), theatre.paving, cloths);
            return { ...wear, style: wear.style === 6 ? 0 : wear.style };
          });
          const scene = ROLES[wrap(serial * stride + Math.floor(firstRole * ROLES.length), ROLES.length)];
          cell.disc(withAlpha(ink, 0.16), 0, 0.12, 0.6, 0.12);
          cell.at(0, 0.13, 0.62 + 0.06 * play, (p) => scene(p, props, wears, more < play), 0, tint < 0.5, 0.02);
        });
      }
      for (let col = from; col <= to; col++) {
        // Between two theatres: trees, a column and the wings
        const [a, b, c, d, side] = rolls(cellAt(row, col, 1), 5);
        pen.at(shift + (col + 0.5) * across, ground, 1, (gap) => {
          const out = (1 - theatreSize) * 0.6;
          gap.at(-0.1 - out - a * 0.06, -0.12, 1, (p) => pine(p, props, 0.8 + b * 0.2, a < 0.5 ? 0 : 1));
          gap.at(0.13 + out + c * 0.05, -0.04, 1, (p) => pine(p, props, 0.64 + d * 0.2, a < 0.5 ? 1 : 0));
          const s = side < 0.5 ? -1 : 1;
          gap.at(s * 0.62, 0.36, 0.84, (p) => column(p, props, stones[wrap(col, stones.length)], d < 0.5));
          gap.at(-s * 0.14, 0.42, 0.92, (p) => drawWings(p, props, Math.floor(firstMask * 9) + (col + row * 3) * 4, 2 + Math.round(play), look));
        }, 0);
      }
    }
    ctx.restore();
  },
};
