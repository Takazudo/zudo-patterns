import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'walkerSize', label: 'Walker Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rainAngle', label: 'Rain Angle', min: 5, max: 40, step: 1, defaultValue: 18 },
  { type: 'slider', key: 'bridge', label: 'Bridge (how steep)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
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
  /** Takes the place of the head, for animals that walk upright; the radius is one */
  mask?: (pen: Pen) => void;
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
    if (extra.mask) extra.mask(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** A pen in the middle of the picture, and half the size of the picture in its units */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Common poses ─────────

const POSES = {
  stand: { hip: [0, -0.47], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.15, -0.46]], feet: [[-0.065, -0.03], [0.065, -0.03]], face: 0 },
  wave: { hip: [0, -0.47], neck: [0.01, -0.78], hands: [[-0.16, -0.48], [0.23, -0.98]], feet: [[-0.07, -0.03], [0.07, -0.03]], face: 0, arms: [1, -1], mood: 'laugh' },
  cheer: { hip: [0, -0.48], neck: [0, -0.79], hands: [[-0.23, -1.02], [0.23, -1.02]], feet: [[-0.09, -0.03], [0.09, -0.03]], face: 0, arms: [1, -1], mood: 'laugh' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[0.17, -0.53], [-0.12, -0.5]], feet: [[0.14, -0.04], [-0.15, -0.04]], face: 1 },
  run: { hip: [0, -0.46], neck: [0.09, -0.75], hands: [[0.26, -0.6], [-0.14, -0.56]], feet: [[0.2, -0.12], [-0.22, -0.13]], face: 1, mood: 'laugh' },
  point: { hip: [0, -0.47], neck: [0, -0.78], hands: [[-0.1, -0.49], [0.31, -0.81]], feet: [[-0.07, -0.03], [0.08, -0.03]], face: 1, mood: 'open' },
  carry: { hip: [0, -0.46], neck: [-0.01, -0.77], hands: [[0.24, -0.57], [0.22, -0.55]], feet: [[0.12, -0.04], [-0.12, -0.04]], face: 1 },
  up: { hip: [0, -0.47], neck: [0.01, -0.78], hands: [[0.12, -1.06], [0.2, -1.03]], feet: [[-0.07, -0.03], [0.09, -0.03]], face: 1, nod: -0.25, mood: 'smile' },
  climb: { hip: [-0.05, -0.45], neck: [-0.03, -0.77], hands: [[0.12, -1], [0.13, -0.82]], feet: [[0.1, -0.22], [0.08, -0.03]], face: 1, nod: -0.1 },
  sit: { hip: [0, -0.3], neck: [0, -0.61], hands: [[-0.12, -0.36], [0.12, -0.36]], feet: [[-0.09, -0.03], [0.09, -0.03]], face: 0 },
  sitSide: { hip: [0, -0.28], neck: [0, -0.59], hands: [[0.18, -0.4], [0.2, -0.38]], feet: [[0.21, -0.03], [0.24, -0.03]], face: 1 },
  sleep: { hip: [0, -0.28], neck: [-0.04, -0.58], hands: [[0.1, -0.3], [0.12, -0.28]], feet: [[0.25, -0.03], [0.29, -0.03]], face: 1, nod: 0.35, mood: 'sleep' },
} satisfies Record<string, Pose>;

// ── Animals ─────────

type Kind = 'bear' | 'cat' | 'dog' | 'mouse' | 'rabbit' | 'fox' | 'pig' | 'monkey' | 'elephant' | 'zebra' | 'giraffe' | 'lion' | 'panda' | 'frog' | 'sloth' | 'koala' | 'crocodile' | 'owl';

/** The head of an animal from the front, with a radius of one */
function beastHead(pen: Pen, kind: Kind, fur: string, mark: string, mood: Mood = 'smile') {
  const { look } = pen;
  const belly = light(look, fur, 0.55);
  const feature = distinct(fur, [look.ink, look.pale], 95);
  const cheek = lerpColor(belly, look.single ? look.ink : near(look, 8, 0.5), 0.3);
  const sides = [-1, 1] as const;
  // Ears and horns
  for (const s of sides) {
    if (kind === 'bear' || kind === 'panda' || kind === 'lion') {
      if (kind !== 'lion') {
        pen.ball(kind === 'panda' ? mark : fur, s * 0.74, -0.78, 0.36);
        pen.disc(kind === 'panda' ? mark : belly, s * 0.74, -0.76, 0.18);
      }
    } else if (kind === 'mouse' || kind === 'koala' || kind === 'monkey') {
      const [x, y, r] = kind === 'mouse' ? [0.82, -0.78, 0.56] : kind === 'koala' ? [1.02, -0.42, 0.52] : [1.02, 0, 0.36];
      pen.ball(fur, s * x, y, r);
      pen.disc(cheek, s * x, y, r * 0.58);
    } else if (kind === 'cat' || kind === 'fox') {
      pen.form(fur, (c) => {
        c.moveTo(s * 0.98, 0);
        c.quadraticCurveTo(s * 1.14, -0.8, s, -1.3);
        c.quadraticCurveTo(s * 0.5, -1.1, s * 0.12, -0.72);
        c.closePath();
      });
      pen.facet(kind === 'fox' ? mark : cheek, [s * 0.84, -0.5], [s * 0.92, -1.06], [s * 0.42, -0.8]);
    } else if (kind === 'rabbit') {
      pen.limb(fur, [[s * 0.36, -0.7], [s * 0.5, -1.5], [s * 0.62, -1.95]], [0.2, 0.28, 0.14]);
      pen.limb(cheek, [[s * 0.38, -0.9], [s * 0.5, -1.5], [s * 0.6, -1.8]], [0.09, 0.14, 0.05], 0);
    } else if (kind === 'pig') pen.poly(fur, [[s * 0.25, -0.8], [s * 0.95, -1.2], [s * 0.9, -0.4]]);
    else if (kind === 'elephant') pen.blob(fur, [[s * 0.6, -0.8], [s * 1.5, -1], [s * 1.95, -0.2], [s * 1.6, 0.6], [s * 1, 0.7], [s * 0.7, 0.2]]);
    else if (kind === 'zebra' || kind === 'giraffe') {
      pen.limb(fur, [[s * 0.5, -0.7], [s * 0.98, -1.06]], [0.2, 0.12]);
      if (kind === 'giraffe') {
        pen.limb(fur, [[s * 0.26, -0.8], [s * 0.3, -1.35]], [0.1, 0.09]);
        pen.ball(mark, s * 0.3, -1.42, 0.16);
      }
    } else if (kind === 'owl') pen.poly(mark, [[s * 0.2, -0.86], [s * 0.86, -1.34], [s * 0.94, -0.4]]);
  }
  if (kind === 'lion') for (let i = 0; i < 12; i++) pen.ball(mark, ...polar(0.98, (i / 12) * TAU), 0.42);
  if (kind === 'lion') pen.disc(mark, 0, 0, 1.05);
  if (kind === 'zebra') pen.limb(mark, [[0, -0.7], [0.02, -1.25]], [0.26, 0.2]);
  // Skull
  const long = kind === 'zebra' || kind === 'giraffe';
  const skull: Dot[] = long
    ? [[0, -0.92], [0.56, -0.78], [0.7, -0.2], [0.52, 0.5], [0.56, 0.98], [0, 1.24], [-0.56, 0.98], [-0.52, 0.5], [-0.7, -0.2], [-0.56, -0.78]]
    : kind === 'frog'
      ? [[0, -0.62], [0.7, -0.6], [1.14, 0.1], [0.84, 0.68], [0, 0.84], [-0.84, 0.68], [-1.14, 0.1], [-0.7, -0.6]]
      : [[0, -0.92], [0.62, -0.78], [0.98, -0.16], [0.86, 0.5], [0, 0.88], [-0.86, 0.5], [-0.98, -0.16], [-0.62, -0.78]];
  if (kind === 'frog') for (const s of sides) pen.ball(fur, s * 0.56, -0.62, 0.38);
  const trace = (c: Ctx) => traceSmooth(c, skull);
  pen.form(fur, trace);
  pen.clip(trace, () => {
    if (kind === 'zebra') for (const y of [-0.62, -0.3, 0.06, 0.42]) for (const s of sides) pen.limb(mark, [[s * 0.9, y - 0.12], [s * 0.2, y + 0.08]], [0.12, 0.02], 0);
    if (kind === 'giraffe') for (const [x, y] of [[-0.4, -0.55], [0.42, -0.5], [0, -0.2], [-0.5, 0.2], [0.5, 0.24]]) pen.disc(mark, x, y, 0.17, 0.14);
    if (kind === 'panda' || kind === 'sloth') for (const s of sides) pen.disc(mark, s * 0.44, 0.02, 0.32, kind === 'panda' ? 0.36 : 0.2, s * 0.5);
    if (kind === 'fox') for (const s of sides) pen.disc(belly, s * 0.62, 0.56, 0.56, 0.5);
    if (kind === 'monkey') {
      for (const s of sides) pen.disc(belly, s * 0.34, -0.08, 0.42, 0.44);
      pen.disc(belly, 0, 0.46, 0.68, 0.46);
    }
    if (kind === 'dog') pen.disc(mark, -0.52, -0.2, 0.48, 0.6);
    if (long) pen.disc(kind === 'zebra' ? mark : belly, 0, 0.98, 0.6, 0.44);
    if (kind === 'owl') for (const s of sides) pen.disc(belly, s * 0.42, -0.02, 0.46);
    if (kind === 'cat') for (const x of [-0.26, 0, 0.26]) pen.limb(mark, [[x * 1.2, -1], [x * 0.9, -0.5]], [0.09, 0.03], 0);
  });
  if (kind === 'dog') for (const s of sides) pen.limb(mark, [[s * 0.66, -0.78], [s * 1.12, -0.4], [s * 1.08, 0.3]], [0.16, 0.3, 0.22]);
  // Nose and snout
  const nose = distinct(belly, [look.ink, look.pale], 95);
  if (['bear', 'cat', 'dog', 'mouse', 'rabbit', 'lion', 'panda'].includes(kind)) pen.disc(belly, 0, 0.42, 0.48, 0.34);
  const mouthY = kind === 'frog' ? 0.22 : long ? 1.02 : 0.52;
  if (kind === 'pig') {
    pen.ball(cheek, 0, 0.3, 0.42, 0.3);
    for (const s of sides) pen.disc(nose, s * 0.15, 0.3, 0.07, 0.11);
  } else if (kind === 'elephant') {
    pen.limb(fur, [[0, 0.1], [0.02, 0.8], [0.12, 1.4], [0.5, 1.6]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.5, 0.8, 1.1]) pen.line(deep(look, fur, 0.35), 0.06, [-0.16, y], [0.18, y + 0.04]);
  } else if (kind === 'koala') pen.ball(nose, 0, 0.2, 0.22, 0.34);
  else if (kind === 'crocodile') {
    pen.blob(fur, [[-0.5, 0.05], [0.5, 0.05], [0.62, 0.9], [0.4, 1.3], [-0.4, 1.3], [-0.62, 0.9]]);
    for (const s of sides) {
      pen.disc(nose, s * 0.18, 1.08, 0.07);
      for (const y of [0.5, 0.8, 1.06]) pen.facet(look.pale, [s * 0.62, y - 0.1], [s * 0.62, y + 0.1], [s * 0.42, y]);
    }
  } else if (kind === 'owl') pen.poly(near(look, 42, 0.7), [[-0.16, 0.12], [0.16, 0.12], [0, 0.48]]);
  else if (long) for (const s of sides) pen.disc(kind === 'zebra' ? belly : nose, s * 0.22, 0.86, 0.07, 0.1);
  else if (kind !== 'frog') pen.disc(nose, 0, kind === 'monkey' ? 0.22 : 0.26, 0.16, 0.11);
  // Eyes and mouth
  for (const s of sides) {
    const [x, y] = kind === 'frog' ? [s * 0.56, -0.62] : long ? [s * 0.46, -0.24] : [s * 0.4, -0.06];
    const around = kind === 'panda' || kind === 'sloth' ? mark : kind === 'dog' && s < 0 ? mark : kind === 'monkey' || kind === 'owl' ? belly : fur;
    const eye = distinct(around, [look.ink, look.pale], 95);
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(eye, 0.1, x, mood === 'sleep' ? y - 0.05 : y + 0.08, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(eye, x, y, kind === 'owl' ? 0.2 : 0.12, kind === 'owl' ? 0.2 : 0.16);
  }
  if (kind === 'elephant' || kind === 'crocodile' || kind === 'owl') return;
  const lip = kind === 'frog' || kind === 'pig' || kind === 'koala' || kind === 'sloth' ? feature : kind === 'zebra' ? belly : nose;
  if (mood === 'laugh' || mood === 'open') pen.disc(lip, 0, mouthY + (kind === 'pig' ? 0.18 : 0.06), mood === 'laugh' ? 0.24 : 0.14, 0.13);
  else pen.arc(lip, 0.08, 0, mouthY - (kind === 'frog' ? 0.4 : 0.12), kind === 'frog' ? 0.62 : 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** A cat that sits and looks at us, one unit tall */
function cat(pen: Pen, fur: string, mark: string, mood: Mood = 'smile') {
  const { look } = pen;
  pen.limb(fur, [[0.2, -0.06], [0.48, -0.03], [0.6, -0.2], [0.5, -0.36]], [0.06, 0.06, 0.055, 0.035]);
  const body: Dot[] = [[0, -0.7], [0.18, -0.6], [0.28, -0.36], [0.32, -0.1], [0.22, 0], [-0.22, 0], [-0.32, -0.1], [-0.28, -0.36], [-0.18, -0.6]];
  pen.blob(fur, body);
  pen.disc(light(look, fur, 0.5), 0, -0.36, 0.12, 0.2);
  for (const s of [-1, 1]) pen.limb(fur, [[s * 0.08, -0.36], [s * 0.08, -0.03]], [0.055, 0.055]);
  pen.at(0, -0.74, 0.24, (head) => beastHead(head, 'cat', fur, mark, mood), 0, false, 0.09);
}

/** Soft marks of the same colour as the ground: tufts, stars or crumbs */
function leaf(pen: Pen, color: string, x: number, y: number, length: number, turn: number, wide = 0.32, rim = pen.rim) {
  pen.at(x, y, length, (p) => {
    p.form(color, (c) => {
      c.moveTo(0, 0);
      c.quadraticCurveTo(0.45, -wide, 1, 0);
      c.quadraticCurveTo(0.45, wide, 0, 0);
    }, rim / length);
    if (length * pen.pixel > 16) p.line(deep(pen.look, color, 0.3), 0.03, [0.05, 0], [0.8, 0]);
  }, turn);
}

/** Fills an outline with one of twelve bold designs. `step` is the size of the repeat. */
function cloth(pen: Pen, trace: (ctx: Ctx) => void, [x0, y0, x1, y1]: readonly [number, number, number, number], kind: number, colors: readonly [string, string, string], step: number, rim = pen.rim) {
  const [a, b, c] = colors;
  pen.form(a, trace, rim);
  if (step * pen.pixel < 3) return;
  pen.clip(trace, () => {
    const cols = Math.ceil((x1 - x0) / step) + 1;
    const rows = Math.ceil((y1 - y0) / step) + 1;
    const each = (draw: (x: number, y: number, i: number, j: number) => void) => {
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + i * step, y0 + j * step, i, j);
    };
    const h = step / 2;
    if (kind === 0) for (let j = 0; j < rows; j++) pen.flat(j % 2 ? b : c, x0, y0 + j * step, x1 - x0, step * 0.55);
    if (kind === 1) for (let i = 0; i < cols; i++) pen.flat(b, x0 + i * step, y0, step * 0.5, y1 - y0);
    if (kind === 2) each((x, y, _, j) => pen.disc(b, x + (j % 2) * h, y + h, step * 0.27));
    if (kind === 3) for (let j = 0; j < rows; j++) pen.line(j % 2 ? c : b, step * 0.26, ...Array.from({ length: cols * 2 }, (_, i): Dot => [x0 + i * h, y0 + j * step + (i % 2 ? h : 0)]));
    if (kind === 4) each((x, y, i, j) => (i + j) % 2 && pen.flat(b, x, y, step * 1.02, step * 1.02));
    if (kind === 5) each((x, y, i, j) => pen.facet((i + j) % 2 ? b : c, [x + h, y], [x + step * 0.9, y + h], [x + h, y + step], [x + step * 0.1, y + h]));
    if (kind === 6) {
      for (let i = 0; i < cols; i++) pen.flat(withAlpha(b, 0.6), x0 + i * step, y0, step * 0.5, y1 - y0);
      for (let j = 0; j < rows; j++) pen.flat(withAlpha(b, 0.6), x0, y0 + j * step, x1 - x0, step * 0.5);
      for (let i = 0; i < cols; i++) pen.flat(c, x0 + (i + 0.72) * step, y0, step * 0.07, y1 - y0);
    }
    if (kind === 7) each((x, y, _, j) => {
      const [mx, my] = [x + h + (j % 2) * h, y + h];
      for (let k = 0; k < 5; k++) pen.disc(b, ...polar(step * 0.2, (k / 5) * TAU, mx, my), step * 0.13);
      pen.disc(c, mx, my, step * 0.11);
    });
    if (kind === 8) each((x, y, _, j) => {
      pen.disc(j % 2 ? b : c, x + (j % 2) * h, y + step, h * 1.02);
      pen.disc(a, x + (j % 2) * h, y + step, h * 0.55);
    });
    if (kind === 9) for (let i = -rows; i < cols; i++) pen.line(b, step * 0.36, [x0 + i * step, y0], [x0 + i * step + (y1 - y0), y1]);
    if (kind === 10) each((x, y, i, j) => {
      pen.facet((i + j) % 2 ? b : c, [x, y + step], [x + h, y + step * 0.1], [x + step, y + step]);
    });
    if (kind === 11) each((x, y, i, j) => {
      const s = step * 0.17;
      if ((i + j) % 2) pen.disc(c, x + h, y + h, s * 0.8);
      else for (const t of [0, 1, 2]) pen.line(b, s * 0.7, polar(step * 0.36, (t / 3) * Math.PI, x + h, y + h), polar(step * 0.36, (t / 3) * Math.PI + Math.PI, x + h, y + h));
    });
  });
}

const PAPERS = 9;

/** A paper umbrella on bamboo ribs, the handle ends at 0,0; about one unit wide */
function umbrella(pen: Pen, design: number, [a, b, c]: readonly [string, string, string], wood: string) {
  const { look } = pen;
  pen.line(look.ink, 0.034, [0, 0.02], [0, -0.62]);
  pen.line(wood, 0.018, [0, 0.02], [0, -0.62]);
  const shape = (g: Ctx) => {
    g.moveTo(-0.5, -0.4);
    g.quadraticCurveTo(-0.3, -0.62, 0, -0.68);
    g.quadraticCurveTo(0.3, -0.62, 0.5, -0.4);
    g.quadraticCurveTo(0, -0.33, -0.5, -0.4);
    g.closePath();
  };
  pen.form(a, shape);
  pen.clip(shape, () => {
    const hoop = (t: number, w: number, color: string) => pen.curve(color, w, [[-0.62 * t, -0.68 + 0.3 * t], [-0.32 * t, -0.68 + 0.36 * t], [0, -0.68 + 0.375 * t], [0.32 * t, -0.68 + 0.36 * t], [0.62 * t, -0.68 + 0.3 * t]]);
    if (design === 0) hoop(0.62, 0.09, b);
    if (design === 1) for (let k = 0; k < 8; k += 2) pen.facet(b, [0, -0.7], [-0.52 + k * 0.13, -0.3], [-0.39 + k * 0.13, -0.3]);
    if (design === 2) {
      hoop(0.92, 0.07, b);
      hoop(0.45, 0.05, c);
    }
    if (design === 3) for (const [x, y] of [[-0.3, -0.45], [0, -0.42], [0.3, -0.45], [-0.13, -0.54], [0.14, -0.54]]) pen.disc(b, x, y, 0.05, 0.038);
    if (design === 4) pen.facet(b, [-0.6, -0.7], [0, -0.7], [0, -0.3], [-0.6, -0.3]);
    if (design === 5) for (const [x, y] of [[-0.27, -0.45], [0.06, -0.44], [0.33, -0.44]]) {
      for (let k = 0; k < 5; k++) pen.disc(b, ...polar(0.032, (k / 5) * TAU, x, y), 0.023);
      pen.disc(c, x, y, 0.016);
    }
    if (design === 6) for (let k = 0; k < 5; k++) hoop(0.2 + k * 0.2, 0.034, k % 2 ? c : b);
    if (design === 7) for (const x of [-0.36, -0.12, 0.12, 0.36]) pen.arc(b, 0.03, x, -0.37, 0.09, Math.PI, TAU);
    if (design === 8) {
      // A leaf across the paper
      pen.disc(b, 0, -0.48, 0.3, 0.075, -0.18);
      pen.line(a, 0.02, [-0.27, -0.43], [0.27, -0.53]);
    }
  });
  if (pen.pixel > 34) for (const x of [-0.36, -0.22, -0.075, 0.075, 0.22, 0.36]) pen.curve(withAlpha(look.ink, 0.55), 0.012, [[0, -0.68], [x * 0.62, -0.565 + Math.abs(x) * 0.02], [x, -0.375]]);
  pen.box(b, -0.03, -0.73, 0.06, 0.07, 0.015);
}

type Walk = 'alone' | 'hat' | 'frog' | 'letter' | 'porter' | 'crowd' | 'dash' | 'fish' | 'child' | 'sandal';
const WALKS: readonly Walk[] = ['alone', 'crowd', 'frog', 'dash', 'porter', 'alone', 'letter', 'child', 'hat', 'fish', 'sandal'];

// scheme-mode: semantic — bg for the paper, foregrounds for sky, water, umbrellas and clothes
export const woodblockRainWalk: PatternGenerator = {
  name: 'woodblock-rain-walk',
  displayName: 'Woodblock Rain Walk',
  description:
    'Sudden rain on curved bridges, cut in wood: all run under too few umbrellas, a straw hat shelters three, a frog walks upright and enjoys it, the wind takes a letter, a porter carries his master, and one cat stays dry.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const walkerSize = getParam(options, paramDefs, 'walkerSize');
    const rainAngle = getParam(options, paramDefs, 'rainAngle');
    const bridge = getParam(options, paramDefs, 'bridge');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5, 82);
    const [slideX, slideY, first, firstPaper] = rolls(forkRand(rand), 4);
    const walkAt = forkPlaces(rand);
    const rainAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.009);

    const tone = (hue: number, level: number, plain: number) => (single ? lerpColor(ink, pale, plain) : near(look, hue, level));
    const paper = night ? lerpColor(tone(212, 0.4, 0.34), bg, 0.3) : lerpColor(pale, bg, 0.6);
    const dusk = lerpColor(tone(214, 0.32, 0.26), ink, night ? 0.45 : 0.1);
    const haze = night ? lerpColor(paper, pale, 0.16) : lerpColor(paper, tone(20, 0.66, 0.78), 0.4);
    const river = tone(208, night ? 0.36 : 0.52, night ? 0.38 : 0.56);
    const wood = tone(30, night ? 0.48 : 0.58, 0.56);
    const straw = lerpColor(tone(44, 0.8, 0.84), pale, 0.15);
    const clothes = brights.map((color) => toned(look, color, 0.48));
    const papers = [...brights.map((color) => toned(look, color, 0.54)), tone(6, 0.52, 0.44), lerpColor(pale, tone(44, 0.8, 0.9), 0.4)];

    const [across, down] = [2.5, 1.12];
    const [offX, offY] = [(slideX - 0.5) * across, 0.2 + (slideY - 0.5) * 0.4];
    const lean = Math.tan((rainAngle * Math.PI) / 180);
    /** Rows, so that the rain can leave out the dry cats */
    const cats: Dot[] = [];

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const top = base - 0.86;
      if (base < -halfY - 0.45 || top > halfY + 0.2) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      // Sky with colour steps from dark to light, and the grain of the block
      const sky = ctx.createLinearGradient(0, top, 0, base);
      sky.addColorStop(0, dusk);
      sky.addColorStop(0.3, lerpColor(dusk, paper, 0.72));
      sky.addColorStop(0.55, paper);
      sky.addColorStop(1, haze);
      pen.flat(sky, -halfX - 0.1, top, halfX * 2 + 0.2, down + 0.2);
      const grain = withAlpha(night ? pale : ink, 0.1);
      const firstX = Math.floor(-halfX / 0.12) - 1;
      const xs = Array.from({ length: Math.ceil((halfX * 2) / 0.12) + 4 }, (_, i) => (firstX + i) * 0.12);
      for (let k = 0; k < 15; k++) {
        const y = top + 0.03 + k * 0.05;
        pen.stroke(grain, 0.007, (c) => {
          for (const [i, x] of xs.entries()) {
            // The rings part around a knot
            const knot = Math.exp(-(((x - Math.sin(row * 7 + 1) * 1.1) * 2.6) ** 2)) * 0.07;
            const g = y + Math.sin(x * 1.7 + row * 3 + k * 0.12) * 0.022 + knot * (k < 7 ? -1 : 1) * Math.exp(-Math.abs(k - 7) * 0.4);
            if (i) c.lineTo(x, g);
            else c.moveTo(x, g);
          }
        });
      }
      // Hills and roofs on the far bank
      const bank = lerpColor(river, paper, 0.62);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let i = Math.floor(-halfX / 0.6) - 1; i * 0.6 < halfX + 0.6; i++) {
        const [h, w] = rolls(walkAt(row, i, 80), 2);
        pen.disc(bank, (i + w * 0.5) * 0.6, base - 0.02, 0.42, 0.14 + h * 0.2);
      }
      // River with bands of waves
      pen.flat(river, -halfX - 0.1, base - 0.04, halfX * 2 + 0.2, 0.4);
      for (let k = 0; k < 5; k++) pen.curve(lerpColor(river, k % 2 ? pale : ink, 0.24), 0.012, xs.map((x, i): Dot => [x, base + k * 0.07 + ((i + firstX) % 2 ? 0.014 : -0.014)]));

      for (let col = from; col <= to; col++) {
        const own = walkAt(row, col);
        const [boat, mirror, catRoll, boatX] = rolls(own, 4);
        const cx = shift + col * across;
        // Boats below
        const bx = cx + across / 2 + (boatX - 0.5) * 0.2;
        const by = base + 0.16;
        const hull = clothes[Math.floor(boat * clothes.length)];
        pen.poly(hull, [[bx - 0.3, by - 0.05], [bx - 0.2, by + 0.05], [bx + 0.2, by + 0.05], [bx + 0.36, by - 0.08], [bx + 0.18, by - 0.03], [bx - 0.18, by - 0.03]]);
        pen.form(straw, (c) => {
          c.moveTo(bx - 0.17, by - 0.03);
          c.quadraticCurveTo(bx - 0.14, by - 0.17, bx - 0.02, by - 0.17);
          c.quadraticCurveTo(bx + 0.1, by - 0.17, bx + 0.12, by - 0.03);
          c.closePath();
        });
        for (const q of [-0.09, -0.02, 0.05]) pen.line(deep(look, straw, 0.3), 0.007, [bx + q, by - 0.16], [bx + q, by - 0.035]);
        {
          const wear = wearOf(look, walkAt(row, col, 90), river, clothes);
          Object.assign(wear, { hat: 'straw', hatColor: straw });
          pen.at(bx + 0.24, by - 0.03, 0.34, (p) => drawPerson(p, wear, { ...POSES.stand, hands: [[-0.12, -0.6], [-0.1, -0.4]], face: -1 }), 0, false, 0.024);
          pen.line(wood, 0.014, [bx + 0.17, by - 0.32], [bx + 0.3, by + 0.13]);
        }
        // The bridge
        const span = 1.02;
        const high = 0.13 + bridge * 0.25;
        const deck = (x: number) => base + 0.04 - high * (1 - ((x - cx) / span) ** 2);
        const line = Array.from({ length: 17 }, (_, i) => cx - span + (i / 16) * span * 2);
        for (const q of [-0.66, -0.24, 0.24, 0.66]) {
          pen.box(deep(look, wood, 0.25), cx + q - 0.028, deck(cx + q), 0.056, base + 0.2 - deck(cx + q), 0.004);
          pen.line(lerpColor(river, pale, 0.5), 0.012, [cx + q - 0.06, base + 0.2], [cx + q + 0.06, base + 0.2]);
        }
        // Far railing
        const rail = tone(8, 0.46, 0.4);
        pen.curve(deep(look, rail, 0.35), 0.018, line.map((x): Dot => [x, deck(x) - 0.13]));
        for (let i = 0; i < 13; i++) {
          const x = cx - span + (i + 0.5) * (span / 6.5);
          pen.line(deep(look, rail, 0.35), 0.014, [x, deck(x)], [x, deck(x) - 0.13]);
        }

        // The walkers
        for (let i = 0; i < 9; i++) {
          const seat = walkAt(row, col, i);
          const [dx, way, paperRoll, a1] = rolls(seat, 4);
          const x = cx + (i - 4 + (dx - 0.5) * 0.16) * 0.222;
          const y = deck(x) + 0.035;
          if (Math.abs(x) > halfX + 0.4 || y < -halfY - 0.1 || y > halfY + 1) continue;
          const kind = WALKS[wrap(i + col * 4 + row * 7 + Math.floor(first * WALKS.length), WALKS.length)];
          const right = way < 0.62;
          const s = right ? 1 : -1;
          const k = wrap(i * 4 + col * 3 + row * 5 + Math.floor(paperRoll * 2 + firstPaper * papers.length), papers.length);
          const a = papers[k];
          const b = distinct(a, [papers[(k + 2) % papers.length], papers[(k + 3) % papers.length], pale, ink], 110);
          const trio: [string, string, string] = [a, b, distinct(b, [papers[(k + 4) % papers.length], pale, ink], 110)];
          const design = wrap(i * 2 + col + row * 3 + Math.floor(firstPaper * PAPERS), PAPERS);
          const size = (0.41 + a1 * 0.02) * walkerSize;
          const person = (px: number, scale: number, pose: Pose, n: number, extra: Extras = {}, change: Partial<Wear> = {}, turned = !right) => {
            const wear = wearOf(look, walkAt(row, col, i, n), haze, clothes);
            Object.assign(wear, change);
            pen.at(x + px, deck(x + px) + 0.035, size * scale, (p) => drawPerson(p, wear, pose, extra), 0, turned, 0.023);
          };
          const paperRoof = (scale = 1, tilt = 0.12) => (p: Pen) => p.at(0, 0, scale, (q) => umbrella(q, design, trio, wood), tilt);
          const under: Pose = { ...POSES.walk, hands: [[0.12, -0.66], [0.13, -0.7]] };
          if (kind === 'alone') person(0, 1, under, 1, { held: [null, paperRoof(0.92)] });
          else if (kind === 'crowd') {
            // Too few umbrellas
            person(-0.07 * s, 0.94, { ...POSES.walk, mood: 'open' }, 2);
            person(0.05 * s, 1, under, 1, { held: [null, paperRoof(1.05, 0)] });
          } else if (kind === 'hat') {
            // One straw hat, and three below it
            for (const [n, q] of [[2, -0.075], [3, 0.075]] as const) person(q, 0.7, { ...POSES.walk, mood: 'smile' }, n, {}, { child: true, hair: look.hairs[n % look.hairs.length] });
            person(0, 1, { ...POSES.walk, mood: 'smile' }, 1, {
              head: (p) => {
                p.poly(straw, [[-2.5, 0], [0, -1.7], [2.5, 0]]);
                p.curve(deep(look, straw, 0.3), 0.08, [[-1.5, -0.3], [0, -0.14], [1.5, -0.3]]);
                p.curve(deep(look, straw, 0.3), 0.08, [[-0.8, -0.9], [0, -0.78], [0.8, -0.9]]);
              },
            });
          } else if (kind === 'frog') {
            const green = tone(120, 0.5, 0.54);
            person(0, 0.92, { ...under, hands: [[-0.16, -0.5], [0.13, -0.7]], mood: 'smile' }, 1, {
              mask: (p) => beastHead(p, 'frog', green, light(look, green, 0.5), 'smile'),
              // A leaf keeps the rain on
              held: [null, (p) => {
                p.line(deep(look, green, 0.3), 0.022, [0, 0.02], [0, -0.4]);
                leaf(p, light(look, green, 0.2), -0.32, -0.36, 0.68, -0.08, 0.42, 0.02);
              }],
            }, { skin: green, shoe: green, legs: 'shorts', cloth: 1 });
          } else if (kind === 'letter') {
            person(0, 1, { ...POSES.run, hands: [[0.23, -0.95], [-0.14, -0.56]], mood: 'open' }, 1);
            for (const [n, [q, h]] of ([[0.12, -0.5], [0.2, -0.6], [0.3, -0.64]] as const).entries()) pen.at(x + q * s, y + h * walkerSize, 0.06, (p) => {
              p.poly(pale, [[-0.5, -0.32], [0.5, -0.4], [0.54, 0.3], [-0.46, 0.36]], 0.09);
              p.line(ink, 0.07, [-0.45, -0.28], [0.03, 0.08], [0.47, -0.34]);
            }, n * 0.6 - 0.3);
          } else if (kind === 'porter') {
            // The master stays dry and holds the umbrella over himself
            person(0, 1, { ...POSES.walk, hands: [[-0.1, -0.44], [-0.14, -0.46]], hip: [-0.02, -0.44], neck: [0.09, -0.71], mood: 'puff' }, 1, {}, { build: 1.3 });
            const wear = wearOf(look, walkAt(row, col, i, 2), haze, clothes);
            Object.assign(wear, { legs: 'trousers', build: 1.25 });
            pen.at(x - 0.045 * s, y - 0.2 * size / 0.41, size * 0.9, (p) => drawPerson(p, wear, { hip: [-0.04, -0.3], neck: [0.02, -0.61], hands: [[0.16, -0.46], [0.16, -0.62]], feet: [[0.2, -0.06], [0.23, -0.05]], face: 1, mood: 'shut' }, { held: [null, paperRoof(0.9, 0.05)] }), 0, !right, 0.023);
          } else if (kind === 'dash') person(0, 1, { ...POSES.run, hands: [[0.14, -1.07], [-0.08, -1.06]], mood: 'open' }, 1, {
            head: (p) => {
              p.box(lerpColor(wood, pale, 0.35), -1.3, -1.45, 2.6, 0.4, 0.06, 0.12);
              p.line(ink, 0.08, [-0.4, -1.44], [-0.4, -1.06]);
            },
          });
          else if (kind === 'child') {
            person(-0.05 * s, 1, { ...under, hands: [[0.2, -0.44], [0.12, -0.72]] }, 1, { held: [null, paperRoof(1, 0.2)] });
            person(0.075 * s, 0.68, { ...POSES.walk, hands: [[-0.14, -0.7], [0.14, -0.5]], mood: 'laugh' }, 2, {}, { child: true, hair: look.hairs[wrap(i, look.hairs.length)] });
          } else if (kind === 'fish') person(0, 1, { ...POSES.walk, hands: [[0.16, -0.76], [-0.16, -0.76]], nod: 0.05 }, 1, {
            chest: (p) => {
              p.line(wood, 0.026, [-0.42, 0.0], [0.42, -0.02]);
              for (const q of [-0.4, 0.4]) {
                p.line(ink, 0.01, [q, 0], [q, 0.2]);
                p.poly(straw, [[q - 0.11, 0.2], [q + 0.11, 0.2], [q + 0.07, 0.34], [q - 0.07, 0.34]]);
                p.ball(tone(204, 0.6, 0.7), q, 0.18, 0.09, 0.04, 0.2);
              }
            },
          }, { hat: 'straw', hatColor: straw });
          else {
            // Barefoot through the puddle, sandals in the hand
            person(0, 1, { ...under, hands: [[-0.17, -0.45], [0.13, -0.7]] }, 1, {
              held: [(p) => {
                for (const q of [0, 0.05]) p.limb(wood, [[q, 0.05], [q + 0.02, 0.15]], [0.026, 0.022]);
              }, paperRoof(0.95)],
            }, { legs: 'skirt', shoe: look.skins[wrap(i, look.skins.length)] });
          }
        }
        // Near railing and the deck
        const planks = (c: Ctx) => {
          for (const [i, x] of line.entries()) if (i) c.lineTo(x, deck(x) + 0.03); else c.moveTo(x, deck(x) + 0.03);
          for (const x of [...line].reverse()) c.lineTo(x, deck(x) + 0.105);
          c.closePath();
        };
        pen.form(wood, planks);
        for (let i = 1; i < 16; i++) pen.line(deep(look, wood, 0.3), 0.007, [line[i], deck(line[i]) + 0.035], [line[i], deck(line[i]) + 0.1]);
        for (let i = 0; i <= 8; i++) {
          const x = cx - span + (i / 8) * span * 2;
          pen.box(rail, x - 0.017, deck(x) - 0.075, 0.034, 0.15, 0.004);
          if (i === 0 || i === 8) pen.ball(tone(44, 0.72, 0.76), x, deck(x) - 0.095, 0.032, 0.036);
        }
        pen.stroke(ink, 0.042, (c) => {
          for (const [i, x] of line.entries()) if (i) c.lineTo(x, deck(x) - 0.05); else c.moveTo(x, deck(x) - 0.05);
        });
        pen.stroke(rail, 0.026, (c) => {
          for (const [i, x] of line.entries()) if (i) c.lineTo(x, deck(x) - 0.05); else c.moveTo(x, deck(x) - 0.05);
        });
        // One dry cat between the bridges
        if (catRoll < 0.75) {
          const kx = cx + (mirror < 0.5 ? -1 : 1) * (span + 0.09);
          cats.push([kx, base - 0.02]);
          pen.box(lerpColor(ink, paper, 0.4), kx - 0.09, base + 0.05, 0.18, 0.14, 0.02);
          pen.at(kx, base + 0.055, 0.19, (p) => cat(p, catRoll < 0.4 ? pale : tone(32, 0.62, 0.68), tone(22, 0.4, 0.36), 'shut'), 0, mirror < 0.5, 0.045);
        }
      }
    }

    // The rain over all, cut in fine lines
    const [gapX, gapY] = [0.085, 0.42];
    const reach = halfY * lean;
    for (const [color, w] of [[withAlpha(ink, night ? 0.75 : 0.62), 0.0075], [withAlpha(pale, 0.8), 0.0065]] as const) pen.stroke(color, w, (c) => {
      const light2 = w === 0.0065 ? 1 : 0;
      for (let i = Math.floor((-halfX - reach) / gapX) - 1; i * gapX < halfX + reach + 0.2; i++) for (let j = Math.floor(-halfY / gapY) - 1; j * gapY < halfY; j++) {
        const [dx, dy, long] = rolls(rainAt(i, j, light2), 3);
        const y = (j + dy) * gapY;
        const x = (i + dx) * gapX - y * lean;
        const h = 0.2 + long * 0.24;
        if (x < -halfX - 0.3 || x > halfX + 0.3) continue;
        if (cats.some(([a, b]) => Math.hypot(x - lean * h * 0.5 - a, (y + h * 0.5 - b) * 0.8) < 0.2)) continue;
        c.moveTo(x, y);
        c.lineTo(x - h * lean, y + h);
      }
    });
    ctx.restore();
  },
};
