import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'loopSize', label: 'Loop Size', min: 0.6, max: 1.4, step: 0.05, defaultValue: 1.1 },
  { type: 'slider', key: 'ribbonLength', label: 'Ribbon Length', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1.25 },
  { type: 'slider', key: 'troupe', label: 'Troupe', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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

// ── Ribbons ─────────

interface Figure {
  /** Where the ribbon goes from the tip of its stick */
  axis: readonly Dot[];
  loops: number;
  /** Radius of the loops at the start and at the end */
  wide: readonly [number, number];
  /** How round the loops look: 0 is a snake, 1 a circle */
  tilt: number;
  /** Half turns of the band itself */
  twist?: number;
  /** A fixed slant of the band, for loops like handwriting */
  slant?: number;
}
interface Run {
  front: boolean;
  /** Both edges of the band */
  edges: [Dot, Dot][];
}

/** A band that turns: it is cut wherever it shows its other side, which is also where it gets narrow */
function ribbonRuns({ axis, loops, wide, tilt, twist = 0, slant }: Figure, width: number): Run[] {
  const path = sampleLimb(axis, [0], 24);
  const count = Math.max(90, Math.ceil(loops * 34), Math.ceil(axis.length * 16));
  const spine = (t: number): { at: Dot; way: Dot } => {
    const s = Math.min(0.9999, Math.max(0, t)) * (path.length - 1);
    const i = Math.floor(s);
    const [a, b] = [path[i], path[i + 1]];
    const [c, d] = [path[Math.max(0, i - 5)], path[Math.min(path.length - 1, i + 6)]];
    const far = Math.hypot(d[0] - c[0], d[1] - c[1]) || 1;
    return { at: [mix(a[0], b[0], s - i), mix(a[1], b[1], s - i)], way: [(d[0] - c[0]) / far, (d[1] - c[1]) / far] };
  };
  const place = (t: number) => {
    const { at: [x, y], way: [ax, ay] } = spine(t);
    const angle = t * loops * TAU;
    const r = loops ? mix(wide[0], wide[1], t) * Math.min(1, t * loops * 2.2 + 0.02) : 0;
    const [u, v] = [Math.sin(angle) * r, (1 - Math.cos(angle)) * r * tilt];
    return { spot: [x - ay * u - ax * v, y + ax * u - ay * v] as Dot, ax, ay };
  };
  const runs: Run[] = [];
  let last: [Dot, Dot] | null = null;
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const { spot, ax, ay } = place(t);
    const [before, after] = [place(t - 0.003).spot, place(t + 0.003).spot];
    const [tx, ty] = [after[0] - before[0], after[1] - before[1]];
    const far = Math.hypot(tx, ty) || 1;
    let [bx, by] = [ax, ay];
    if (slant !== undefined) [bx, by] = polar(1, slant);
    else if (loops === 0) {
      // Round its own middle line
      const turn = t * twist * Math.PI + 0.35;
      [bx, by] = [(-ty / far) * Math.cos(turn) + (tx / far) * 0.34, (tx / far) * Math.cos(turn) + (ty / far) * 0.34];
    }
    const half = (width / 2) * Math.min(1, 0.5 + t * 8);
    const edge: [Dot, Dot] = [[spot[0] + bx * half, spot[1] + by * half], [spot[0] - bx * half, spot[1] - by * half]];
    const front = tx * by - ty * bx > 0;
    const run = runs[runs.length - 1];
    if (!run || run.front !== front) runs.push({ front, edges: last ? [last, edge] : [edge] });
    else run.edges.push(edge);
    last = edge;
  }
  return runs;
}

interface Silk {
  front: string;
  back: string;
  stripe: string;
  line: string;
}
function drawRuns(pen: Pen, runs: readonly Run[], silk: Silk, front: boolean) {
  for (const run of runs) {
    if (run.front !== front || run.edges.length < 2) continue;
    pen.form(front ? silk.front : silk.back, (c) => {
      c.moveTo(...run.edges[0][0]);
      for (const [a] of run.edges) c.lineTo(...a);
      for (let i = run.edges.length - 1; i >= 0; i--) c.lineTo(...run.edges[i][1]);
      c.closePath();
    }, 0.011, silk.line);
    if (front) pen.stroke(silk.stripe, 0.014, (c) => run.edges.forEach(([a, b], i) => (i ? c.lineTo(...between(a, b, 0.24)) : c.moveTo(...between(a, b, 0.24)))));
  }
}

// ── Gymnasts ─────────

/** The second hand holds the ribbon, and goes to the right */
const POSES: readonly Pose[] = [
  { hip: [0, -0.46], neck: [0.13, -0.75], hands: [[-0.16, -0.94], [0.43, -0.9]], feet: [[0, 0], [-0.42, -0.62]], legs: [-1, 1], point: true, mood: 'shut' },
  { hip: [0, -0.66], neck: [0.03, -0.98], hands: [[-0.28, -1.08], [0.28, -1.2]], feet: [[-0.44, -0.62], [0.44, -0.7]], legs: [1, -1], point: true, mood: 'laugh' },
  { hip: [0, -0.58], neck: [0.1, -0.88], hands: [[-0.08, -1.16], [0.38, -1.02]], feet: [[-0.2, -0.94], [0.42, -0.5]], legs: [1, -1], nod: -0.4, point: true, mood: 'smile' },
  { hip: [0, -0.28], neck: [0.03, -0.6], hands: [[-0.22, -0.82], [0.24, -0.88]], feet: [[-0.34, -0.02], [0.2, 0]], legs: [-1, -1], mood: 'shut' },
  { hip: [0.05, -0.46], neck: [-0.17, -0.69], hands: [[-0.3, -0.4], [-0.12, -1.02]], feet: [[-0.06, 0], [0.12, 0]], nod: -0.3, arms: [1, 1], mood: 'laugh' },
  { hip: [0, -0.65], neck: [-0.02, -0.33], hands: [[-0.14, -0.02], [0.3, -0.36]], feet: [[-0.36, -0.92], [0.36, -0.92]], arms: [1, 1], legs: [1, -1], face: 0, point: true, mood: 'laugh' },
  { hip: [0, -0.07], neck: [0.03, -0.39], hands: [[-0.28, -0.5], [0.24, -0.66]], feet: [[-0.45, -0.03], [0.45, -0.03]], legs: [1, -1], point: true, mood: 'smile' },
  { hip: [0, -0.46], neck: [-0.05, -0.77], hands: [[-0.27, -0.98], [0.28, -0.74]], feet: [[0, 0], [0.31, -0.78]], arms: [1, -1], legs: [1, 1], face: 0, point: true, mood: 'laugh' },
  { hip: [0, -0.48], neck: [0, -0.8], hands: [[-0.2, -1.05], [0.2, -1.05]], feet: [[0, 0], [0.02, -0.2]], arms: [1, -1], legs: [1, -1], face: 0, point: true, mood: 'shut' },
  { hip: [0, -0.3], neck: [0.08, -0.61], hands: [[-0.26, -0.5], [0.38, -0.76]], feet: [[-0.44, 0], [0.24, 0]], legs: [-1, -1], mood: 'smile' },
  { hip: [0, -0.06], neck: [-0.13, -0.36], hands: [[-0.36, -0.1], [0.12, -0.6]], feet: [[0.31, -0.4], [0.37, -0.28]], point: true, mood: 'laugh' },
  { hip: [0, -0.62], neck: [0.04, -0.94], hands: [[-0.28, -0.96], [0.3, -1.14]], feet: [[-0.44, -0.54], [0.12, -0.46]], legs: [1, -1], point: true, mood: 'shut' },
  { hip: [0, -0.46], neck: [0.11, -0.76], hands: [[-0.2, -0.68], [0.4, -0.88]], feet: [[-0.34, -0.14], [0.18, 0]], mood: 'laugh' },
  { hip: [0, -0.45], neck: [0.29, -0.57], hands: [[0.12, -0.32], [0.56, -0.74]], feet: [[0, 0], [-0.44, -0.55]], legs: [-1, 1], point: true, mood: 'smile' },
];

const figures = (loop: number, long: number, tip: Dot): readonly Figure[] => {
  const w = Math.sqrt(long);
  return [
    { axis: [[0, 0], [0.24, -0.24], [0.62 * w, -0.32], [1.3 * w, -0.1]], loops: 4.6 * long, wide: [0.18 * loop, 0.42 * loop], tilt: 0.3 },
    { axis: [[0, 0], [0.3, -0.12], [0.8 * w, -0.2], [1.5 * w, -0.52]], loops: 3.1 * long, wide: [0.26 * loop, 0.42 * loop], tilt: 0.05 },
    { axis: [[0, 0], [0.34 * w, -0.34 * loop], [0, -0.74 * loop], [-0.66 * w, -0.62 * loop], [-1.12 * w, 0.08], [-0.7 * w, 0.46], [-1.36 * w, 0.62]], loops: 0, wide: [0, 0], tilt: 0, twist: 5 * long },
    { axis: [[0, 0], [0.18, -0.3], [-tip[0] * 0.6, -0.34], [-tip[0], -tip[1] * 0.4], [-tip[0], -tip[1] * 0.92]], loops: 3.4 * long, wide: [0.3 * loop, 0.5 * loop], tilt: 0.24 },
    { axis: [[0, 0], [0.16, -0.16], [0.4 * w, -0.44], [0.68 * w, -0.98 * w]], loops: 4.4 * long, wide: [0.13 * loop, 0.54 * loop], tilt: 0.26 },
    { axis: [[0, 0], [0.4 * w, -0.42 * loop], [0.98 * w, -0.4 * loop], [1.16 * w, 0.1], [0.72 * w, 0.34], [0.36 * w, -0.2], [-0.4 * w, -0.68 * loop], [-1.02 * w, -0.42 * loop], [-1.1 * w, 0.16], [-0.72 * w, 0.32]], loops: 0, wide: [0, 0], tilt: 0, twist: 4 * long },
    { axis: [[0, 0], [0.3, 0.04], [0.86 * w, -0.1], [1.42 * w, -0.44]], loops: 3 * long, wide: [0.28 * loop, 0.36 * loop], tilt: 1, slant: -0.9 },
    { axis: [[0, 0], [0.34, -0.06], [0.5, -tip[1] * 0.55], [0.86 * w, -tip[1] - 0.16], [1.5 * w, -tip[1] - 0.12]], loops: 5.4 * long, wide: [0.15 * loop, 0.32 * loop], tilt: 0.34 },
  ];
};

function club(pen: Pen, color: string, trim: string, x: number, y: number, turn: number, size = 1) {
  pen.at(x, y, size, (p) => {
    p.form(color, (c) => {
      c.moveTo(-0.012, 0.02);
      c.lineTo(-0.012, -0.08);
      c.bezierCurveTo(-0.05, -0.15, -0.042, -0.23, 0, -0.235);
      c.bezierCurveTo(0.042, -0.23, 0.05, -0.15, 0.012, -0.08);
      c.lineTo(0.012, 0.02);
      c.closePath();
    }, 0.012);
    p.line(trim, 0.02, [-0.026, -0.15], [0.026, -0.15]);
    p.ball(trim, 0, 0.022, 0.02, undefined, 0, 0.01);
  }, turn);
}

/** Half a hoop: the far one goes behind the person, the near one before */
const hoop = (pen: Pen, color: string, line: string, x: number, y: number, r: number, squash: number, turn: number, near: boolean | null) => {
  const trace = (c: Ctx) => c.ellipse(x, y, r, r * squash, turn, near === null || near ? 0 : Math.PI, near === null ? TAU : near ? Math.PI : TAU);
  pen.stroke(line, 0.046, trace);
  pen.stroke(color, 0.024, trace);
};

interface Guest {
  /** The ribbon of the gymnast ends round this one */
  catches?: boolean;
  draw: (pen: Pen, wear: Wear, own: { color: string; other: string; line: string }) => void;
}
const GUESTS: readonly Guest[] = [
  { // A bear in a tutu juggles clubs
    draw: (pen, wear, { color, other, line }) => {
      const { look } = pen;
      const fur = look.single ? toned(look, look.brights[0], 0.48) : near(look, 26, 0.36);
      const nose = distinct(fur, [lerpColor(fur, look.pale, 0.62), look.pale, look.ink], 80);
      pen.limb(deep(look, fur, 0.2), [[-0.1, -0.24], [-0.24, -0.2], [-0.2, -0.08]], [0.1, 0.085, 0.06]);
      pen.limb(fur, [[0.05, -0.2], [0.05, -0.03]], [0.1, 0.075]);
      pen.ball(fur, 0.09, -0.025, 0.1, 0.045);
      for (const s of [-1, 1]) pen.limb(fur, [[s * 0.15, -0.56], [s * 0.32, -0.6], [s * 0.34, -0.78]], [0.075, 0.066, 0.06]);
      pen.blob(fur, [[0, -0.7], [0.18, -0.6], [0.24, -0.36], [0.14, -0.16], [-0.14, -0.16], [-0.24, -0.36], [-0.18, -0.6]]);
      pen.form(color, (c) => {
        c.moveTo(-0.2, -0.36);
        c.lineTo(-0.36, -0.24);
        for (let i = 0; i < 8; i++) c.quadraticCurveTo(-0.36 + (i + 0.5) * 0.09, -0.16, -0.36 + (i + 1) * 0.09, -0.24);
        c.lineTo(0.2, -0.36);
        c.closePath();
      }, 0.014);
      for (let i = 1; i < 8; i++) pen.line(line, 0.007, [-0.17 + i * 0.043, -0.345], [-0.36 + i * 0.09, -0.24]);
      for (const s of [-1, 1]) {
        pen.ball(fur, s * 0.13, -0.95, 0.055);
        pen.disc(nose, s * 0.13, -0.95, 0.028);
      }
      pen.ball(fur, 0, -0.82, 0.165, 0.15);
      pen.disc(nose, 0, -0.77, 0.085, 0.064);
      pen.disc(look.ink, 0, -0.805, 0.028, 0.02);
      const eye = distinct(fur, [look.ink, look.pale], 70);
      for (const s of [-1, 1]) pen.arc(eye, 0.015, s * 0.075, -0.845, 0.024, Math.PI + 0.1, TAU - 0.1);
      pen.arc(look.ink, 0.012, 0, -0.785, 0.034, 0.2 * Math.PI, 0.8 * Math.PI);
      for (const [x, y, turn] of [[-0.42, -0.98, -0.7], [-0.16, -1.28, 0.6], [0.2, -1.3, 1.9], [0.44, -1.0, 2.6]]) club(pen, x < 0 ? other : color, look.pale, x, y, turn, 0.95);
      void wear;
    },
  },
  { // The judge gets tied up at the desk
    catches: true,
    draw: (pen, wear, { color, other, line }) => {
      const { look } = pen;
      drawPerson(pen, { ...wear, top: deep(look, other, 0.35), trim: look.pale, cloth: 0, hat: 'none', sleeve: 0.95 }, { hip: [0, -0.4], neck: [0, -0.72], hands: [[-0.24, -0.86], [0.25, -0.9]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'open' }, {
        chest: (p) => {
          p.facet(look.pale, [-0.035, 0.01], [0.035, 0.01], [0, 0.13]);
          p.poly(color, [[0, 0.05], [-0.045, 0.02], [-0.045, 0.08], [0.045, 0.02], [0.045, 0.08]], 0.008);
        },
        held: [null, (p) => {
          p.line(line, 0.022, [0, 0], [0, -0.1]);
          p.ball(look.pale, 0, -0.18, 0.085, undefined, 0, 0.014);
          for (const [x, y] of [[-0.03, -0.21], [0.03, -0.21], [0, -0.15]]) p.disc(color, x, y, 0.017);
        }],
      });
      pen.form(other, (c) => c.roundRect(-0.36, -0.36, 0.72, 0.36, 0.02), 0.016);
      pen.box(look.pale, -0.4, -0.4, 0.8, 0.06, 0.015, 0.014);
      for (const x of [-0.22, 0, 0.22]) pen.ball(look.pale, x, -0.17, 0.062, undefined, 0, 0.01);
      for (const x of [-0.22, 0, 0.22]) pen.poly(color, Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.018 : 0.045, (i / 10) * TAU - Math.PI / 2, x, -0.17)), 0);
    },
  },
  { // Hoop round the waist
    draw: (pen, wear, { color, line }) => {
      hoop(pen, color, line, 0.02, -0.52, 0.36, 0.3, 0.14, false);
      drawPerson(pen, wear, { hip: [0.03, -0.45], neck: [-0.02, -0.77], hands: [[-0.26, -0.96], [0.24, -0.98]], feet: [[-0.1, 0], [0.12, 0]], face: 0, mood: 'laugh' });
      hoop(pen, color, line, 0.02, -0.52, 0.36, 0.3, 0.14, true);
    },
  },
  { // A child dives through a hoop that a grandfather holds
    draw: (pen, wear, { color, other, line }) => {
      const { look } = pen;
      hoop(pen, color, line, 0.2, -0.44, 0.27, 0.99, 0, null);
      drawPerson(pen, { ...wear, hair: lerpColor(look.ink, look.pale, 0.78), style: 6, hat: 'none', build: 1.25, top: other }, { hip: [-0.24, -0.45], neck: [-0.2, -0.77], hands: [[-0.06, -0.62], [0.0, -0.58]], feet: [[-0.3, 0], [-0.16, 0]], mood: 'smile' });
      pen.at(0.22, -0.16, 0.62, (p) => drawPerson(p, { ...wear, child: true, legs: 'shorts', hat: 'none', style: wear.style === 6 ? 7 : wear.style }, { hip: [-0.18, -0.42], neck: [0.12, -0.5], hands: [[0.42, -0.42], [0.42, -0.54]], feet: [[-0.6, -0.3], [-0.6, -0.42]], legs: [1, 1], point: true, mood: 'laugh' }));
    },
  },
  { // Clubs
    draw: (pen, wear, { color, other }) => {
      drawPerson(pen, wear, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.31, -0.82], [0.31, -0.82]], feet: [[0, 0], [0.24, -0.34]], arms: [1, -1], legs: [1, -1], face: 0, point: true, mood: 'smile' }, {
        held: [(p) => club(p, color, other, 0, 0, -0.5), (p) => club(p, color, other, 0, 0, 0.5)],
      });
    },
  },
  { // A ball rests on one hand, the other waves a ribbon
    draw: (pen, wear, { color, other, line }) => {
      const runs = ribbonRuns({ axis: [[-0.38, -0.72], [-0.44, -0.92], [-0.36, -1.16], [-0.12, -1.42]], loops: 4, wide: [0.08, 0.24], tilt: 0.28 }, 0.09);
      const silk = { front: other, back: lerpColor(other, pen.look.night ? pen.look.ink : pen.look.pale, 0.5), stripe: pen.look.pale, line };
      drawRuns(pen, runs, silk, false);
      drawPerson(pen, wear, { hip: [0, -0.46], neck: [-0.05, -0.77], hands: [[-0.3, -0.62], [0.2, -0.98]], feet: [[0, 0], [-0.4, -0.3]], legs: [-1, -1], point: true, mood: 'puff' }, { held: [(p) => p.line(line, 0.02, [0, 0], [-0.08, -0.1]), null] });
      drawRuns(pen, runs, silk, true);
      pen.at(0.23, -1.15, 0.15, (ball) => {
        ball.ball(color, 0, 0, 1, undefined, 0, 0.1);
        ball.clip((c) => c.arc(0, 0, 0.98, 0, TAU), () => {
          ball.curve(other, 0.5, [[-1.1, 0.3], [0, -0.3], [1.1, -0.1]]);
          ball.disc(withAlpha(pen.look.pale, 0.8), -0.4, -0.55, 0.2, 0.14, -0.6);
        });
      });
    },
  },
  { // A grandmother with a small ribbon of her own
    draw: (pen, wear, { color, other, line }) => {
      const { look } = pen;
      const runs = ribbonRuns({ axis: [[-0.36, -1.02], [-0.5, -1.16], [-0.36, -1.32], [0.1, -1.3], [0.42, -1.34]], loops: 3.4, wide: [0.05, 0.12], tilt: 0.3 }, 0.055);
      const silk = { front: color, back: lerpColor(color, look.pale, 0.55), stripe: look.pale, line };
      drawRuns(pen, runs, silk, false);
      drawPerson(pen, { ...wear, hair: lerpColor(look.ink, look.pale, 0.78), style: 2, hat: 'none', build: 1.3, legs: 'skirt', low: other }, { hip: [0, -0.44], neck: [0.03, -0.75], hands: [[0.2, -0.5], [-0.22, -0.92]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1], legs: [1, -1], face: 0, mood: 'laugh' }, {
        held: [null, (p) => p.line(line, 0.014, [0, 0], [-0.14, -0.1])],
      });
      drawRuns(pen, runs, silk, true);
    },
  },
  { // A gramophone plays, and a duck listens
    draw: (pen, wear, { color, other, line }) => {
      const { look } = pen;
      pen.form(other, (c) => c.roundRect(-0.3, -0.24, 0.44, 0.24, 0.02), 0.016);
      pen.ball(look.ink, -0.08, -0.26, 0.17, 0.035, 0, 0.01);
      pen.limb(line, [[0.1, -0.25], [0.18, -0.36], [0.08, -0.5]], [0.02, 0.022, 0.03], 0);
      pen.form(color, (c) => {
        c.moveTo(0.06, -0.46);
        c.quadraticCurveTo(-0.06, -0.6, -0.36, -0.72);
        c.quadraticCurveTo(-0.24, -1.06, 0.12, -0.98);
        c.quadraticCurveTo(0.06, -0.66, 0.12, -0.5);
        c.closePath();
      }, 0.016);
      pen.ball(deep(look, color, 0.32), -0.12, -0.85, 0.27, 0.12, -0.52, 0.014);
      for (const k of [0, 1, 2]) pen.line(line, 0.009, [0.09, -0.5], [mix(-0.28, 0.08, k / 2), mix(-0.7, -0.9, k / 2)]);
      // The duck
      const down = distinct(pen.look.bg, [look.pale, near(look, 48, 0.8)], 40);
      pen.at(0.38, 0, 1, (duck) => {
        for (const x of [-0.03, 0.05]) duck.line(near(look, 34, 0.6), 0.018, [x, 0], [x, -0.07]);
        duck.form(down, (c) => traceSmooth(c, [[-0.06, -0.24], [0.08, -0.2], [0.18, -0.24], [0.12, -0.08], [-0.04, -0.05], [-0.13, -0.13]]), 0.014);
        duck.ball(down, -0.05, -0.3, 0.075, undefined, 0, 0.014);
        duck.poly(near(look, 34, 0.6), [[-0.11, -0.31], [-0.19, -0.27], [-0.11, -0.25]], 0.01);
        duck.arc(look.ink, 0.013, -0.075, -0.31, 0.018, Math.PI, TAU);
        duck.curve(line, 0.01, [[0.0, -0.17], [0.07, -0.12], [0.12, -0.17]]);
      });
      void wear;
    },
  },
  { // Flowers for the winner
    draw: (pen, wear, { color, other, line }) => {
      const { look } = pen;
      pen.at(0, 0, 0.72, (p) => drawPerson(p, { ...wear, child: true, legs: 'skirt', hat: 'bow', style: wear.style === 6 ? 5 : wear.style }, { hip: [0, -0.46], neck: [0, -0.77], hands: [[0.08, -0.58], [0.22, -0.62]], feet: [[-0.08, 0], [0.08, 0]], mood: 'smile' }, {
        held: [null, (hand) => {
          hand.poly(look.pale, [[-0.03, 0.1], [-0.16, -0.2], [0.2, -0.2], [0.05, 0.1]], 0.016);
          for (const [x, y, i] of [[-0.12, -0.24, 0], [0, -0.3, 1], [0.13, -0.27, 0], [0.05, -0.19, 1], [-0.05, -0.19, 0], [0.18, -0.18, 1]]) {
            for (let k = 0; k < 5; k++) hand.disc(i ? color : other, ...polar(0.04, (k / 5) * TAU, x, y), 0.033);
            hand.disc(look.pale, x, y, 0.024);
          }
        }],
      }));
      void line;
    },
  },
];

function confetti(pen: Pen, x: number, y: number, size: number, kind: number, turn: number, color: string) {
  pen.at(x, y, size, (p) => {
    if (kind < 0.35) p.flat(color, -0.5, -0.24, 1, 0.48);
    else if (kind < 0.62) p.disc(color, 0, 0, 0.4);
    else if (kind < 0.8) p.facet(color, [-0.5, 0.4], [0, -0.5], [0.5, 0.4]);
    else p.curve(color, 0.2, [[-0.7, 0.1], [-0.35, -0.25], [0, 0.15], [0.35, -0.25], [0.7, 0.1]]);
  }, turn * TAU);
}

// scheme-mode: semantic — bg for the hall, foregrounds for the ribbons, the leotards and the floors
export const ribbonGymnastLoops: PatternGenerator = {
  name: 'ribbon-gymnast-loops',
  displayName: 'Ribbon Gymnast Loops',
  description:
    'Gymnasts leap and bend on round floors while their long ribbons spiral, snake and loop, showing one tone in front and another behind; a bear juggles clubs, and one ribbon ties up the judge.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const loopSize = getParam(options, paramDefs, 'loopSize');
    const ribbonLength = getParam(options, paramDefs, 'ribbonLength');
    const troupe = getParam(options, paramDefs, 'troupe');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 60);
    const [slideX, slideY, firstPose, firstFigure, firstGuest, firstHue, flip] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const paperAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.017);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.2, 1.5];
    const [offX, offY] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * down * 0.5];
    const line = lerpColor(ink, look.brights[0], 0.05);
    const colors = look.brights;
    const silks = colors.map((color): Silk => {
      const front = toned(look, color, look.single ? 0.2 : night ? 0.62 : 0.5);
      const tone = look.single && night ? toned(look, color, 0.8) : front;
      return { front: tone, back: look.single ? toned(look, color, night ? 0.36 : 0.66) : lerpColor(tone, night ? ink : pale, 0.52), stripe: lerpColor(tone, night && !look.single ? ink : pale, 0.6), line };
    });
    // Rings of a stage far below
    for (let i = 9; i > 0; i--) pen.disc(lerpColor(bg, colors[0], i % 2 ? 0.07 : 0.025), offX * 0.4, offY, i * 0.85, i * 0.6);
    for (let j = Math.floor(-halfY / 0.27) - 1; j * 0.27 < halfY + 0.3; j++) for (let i = Math.floor(-halfX / 0.27) - 1; i * 0.27 < halfX + 0.3; i++) {
      const [dx, dy, kind, turn, tone, there, size] = rolls(paperAt(j, i), 7);
      if (there < 0.42) confetti(pen, (i + dx) * 0.27, (j + dy) * 0.27, 0.045 + size * 0.03, kind, turn, silks[Math.floor(tone * silks.length)][size < 0.5 ? 'front' : 'back']);
    }

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [there, jitter, tint, slack] = rolls(cellAt(row, col), 4);
        const serial = col + row * 3;
        const mirror = wrap(col + row + Math.round(flip), 2) === 1;
        // Ribbons meet closer together than guests
        return { col, serial, mirror, x: shift + col * across + (mirror ? -0.19 : 0.19), y: ground + (jitter - 0.5) * 0.16, guest: there < troupe, tint, slack, hue: wrap(serial + Math.floor(firstHue * 17), colors.length) };
      });
      for (const { x, y, hue } of cells) {
        // The round floor
        const tone = lerpColor(bg, colors[wrap(hue + 1, colors.length)], look.single ? 0.2 : 0.34);
        const cloth = night ? toned(look, tone, look.single ? 0.26 : 0.3) : lerpColor(tone, pale, 0.25);
        const band = silks[wrap(hue + 2, silks.length)];
        pen.disc(withAlpha(ink, 0.2), x, y + 0.1, 1.17, 0.27);
        pen.ball(band.front, x, y + 0.05, 1.16, 0.255, 0, 0.014);
        pen.ball(cloth, x, y + 0.04, 1.06, 0.222, 0, 0.01);
        for (let i = 0; i < 28; i++) pen.disc(pale, x + Math.cos((i / 28) * TAU) * 1.11, y + 0.045 + Math.sin((i / 28) * TAU) * 0.238, 0.016, 0.01);
        pen.stroke(lerpColor(cloth, band.front, 0.4), 0.018, (c) => c.ellipse(x, y + 0.04, 0.72, 0.148, 0, 0, TAU));
      }
      for (const { col, serial, x, y, guest, tint, slack, mirror, hue } of cells) {
        const pose = POSES[wrap(serial * 3 + Math.floor(firstPose * POSES.length), POSES.length)];
        const kind = GUESTS[wrap(serial * 2 + Math.floor(firstGuest * GUESTS.length), GUESTS.length)];
        const silk = silks[hue];
        const cloths = colors.map((color) => toned(look, color, night ? 0.6 : 0.44));
        const [own, theirs] = [wearOf(look, wearAt(row, col, 0), bg, cloths), wearOf(look, wearAt(row, col, 1), bg, cloths)];
        const roll = Math.floor(tint * 97);
        const suit: Wear = {
          ...own,
          top: distinct(own.skin, [cloths[wrap(hue + 1 + (roll % 2), cloths.length)], pale, ink], 85),
          legs: 'trousers',
          sleeve: 0.95,
          cloth: 1 + (roll % 4),
          style: roll % 5 < 2 ? 2 : own.style === 6 ? 0 : own.style,
          hat: roll % 7 === 0 ? 'bow' : roll % 7 === 1 ? 'band' : 'none',
          child: roll % 6 === 5,
        };
        suit.trim = distinct(suit.top, [pale, silk.front, ink], 85);
        const catches = guest && kind.catches === true;
        const hand = pose.hands[1];
        const reach = Math.atan2(hand[1] - pose.neck[1], hand[0] - pose.neck[0]);
        const stick = polar(0.17, mix(reach, -0.9, 0.4));
        const tip: Dot = [hand[0] + stick[0], hand[1] + stick[1]];
        const list = figures(loopSize, ribbonLength, tip);
        const figure = catches
          ? { axis: [[0, 0], [0.16, -0.2], [0.5 - tip[0] + 0.3, -1.24 - tip[1]], [1.12 - tip[0], -1.0 - tip[1]], [1.12 - tip[0], -0.5 - tip[1]], [1.12 - tip[0], -0.1 - tip[1]]] as Dot[], loops: 4.6 * ribbonLength, wide: [0.16 * loopSize, 0.4 * loopSize] as const, tilt: 0.24 }
          : list[wrap(serial * 3 + Math.floor(firstFigure * list.length), list.length)];
        pen.at(x, y, 1, (cell) => {
          const runs = ribbonRuns(figure, 0.135 + slack * 0.025);
          const shown = { color: silks[wrap(hue + 3, silks.length)].front, other: silks[wrap(hue + 1, silks.length)].front, line };
          pen.ctx.save();
          pen.ctx.translate(...tip);
          drawRuns(cell, runs, silk, false);
          pen.ctx.restore();
          if (guest) cell.at(catches ? 1.12 : -0.86, catches ? 0.02 : 0.05, 0.92, (p) => kind.draw(p, theirs, shown), 0, !catches && mirror && kind !== GUESTS[7]);
          drawPerson(cell, suit, pose, {
            held: [null, (p) => {
              p.line(line, 0.03, [0, 0], [...stick]);
              p.line(pale, 0.014, [0, 0], [...stick]);
            }],
          });
          pen.ctx.save();
          pen.ctx.translate(...tip);
          drawRuns(cell, runs, silk, true);
          pen.ctx.restore();
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
