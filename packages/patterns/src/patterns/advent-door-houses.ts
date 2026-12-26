import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'doorSize', label: 'Door Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'opened', label: 'Opened Doors', min: 0.15, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'winterStreet', label: 'Winter Street (people outside)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** A mouse in profile, runs to the right on y = 0, about one unit long */
function mouse(pen: Pen, fur: string) {
  const { look } = pen;
  const pink = lerpColor(fur, look.single ? look.pale : near(look, 8, 0.6), 0.5);
  pen.curve(deep(look, fur, 0.2), 0.045, [[-0.4, -0.12], [-0.66, -0.06], [-0.78, -0.26], [-0.98, -0.2]]);
  for (const x of [-0.24, 0.16]) pen.limb(fur, [[x, -0.1], [x + 0.08, 0]], [0.05, 0.035]);
  pen.blob(fur, [[-0.44, -0.12], [-0.36, -0.38], [-0.04, -0.46], [0.26, -0.44], [0.56, -0.2], [0.3, -0.05], [-0.2, -0.03]]);
  pen.ball(fur, 0.12, -0.48, 0.17);
  pen.disc(pink, 0.12, -0.48, 0.1);
  pen.disc(distinct(fur, [look.ink, look.pale], 95), 0.34, -0.28, 0.035);
  pen.disc(look.ink, 0.56, -0.2, 0.04);
}

/** A dog in profile, looks to the right, stands on y = 0, about one unit tall */
function dog(pen: Pen, fur: string, mark: string, bark = false) {
  const { look } = pen;
  pen.limb(mark, [[-0.5, -0.56], [-0.72, -0.8], [-0.66, -0.98]], [0.07, 0.06, 0.03]);
  for (const x of [-0.34, 0.3]) pen.limb(deep(look, fur, 0.2), [[x, -0.36], [x + 0.06, -0.03]], [0.08, 0.06]);
  pen.blob(fur, [[-0.56, -0.5], [-0.3, -0.66], [0.2, -0.64], [0.44, -0.6], [0.42, -0.32], [0, -0.26], [-0.46, -0.28]]);
  pen.disc(mark, -0.2, -0.5, 0.17, 0.12);
  for (const x of [-0.46, 0.22]) pen.limb(fur, [[x, -0.38], [x, -0.03]], [0.1, 0.065]);
  pen.blob(fur, [[0.2, -0.62], [0.26, -0.94], [0.52, -1], [0.7, -0.86], [0.98, -0.78], [0.96, bark ? -0.72 : -0.62], [0.7, -0.58], [0.46, -0.5]]);
  if (bark) pen.limb(fur, [[0.62, -0.56], [0.88, -0.5]], [0.08, 0.05]);
  pen.disc(look.ink, 0.96, -0.77, 0.06);
  pen.limb(mark, [[0.36, -0.92], [0.24, -0.76], [0.26, -0.58]], [0.07, 0.11, 0.07]);
  pen.disc(distinct(fur, [look.ink, look.pale], 95), 0.6, -0.84, 0.045);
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

// ── Doors. One unit is their width, and they stand on y = 0. ─────────

const TALL = 1.2;

/** Ten outlines */
function traceDoor(c: Ctx, form: number, grow = 0) {
  const [x, y] = [0.5 + grow, -TALL - grow];
  const low = grow;
  if (form === 0 || form === 5) c.roundRect(-x, y, x * 2, low - y, [x, x, 0, 0]);
  else if (form === 1 || form === 6) c.roundRect(-x, y, x * 2, low - y, 0.04);
  else if (form === 2) c.ellipse(0, (y + low) / 2, x, (low - y) / 2, 0, 0, TAU);
  else if (form === 3) {
    // A pointed arch
    c.moveTo(-x, low);
    c.lineTo(-x, y * 0.5);
    c.quadraticCurveTo(-x * 0.8, y * 0.86, 0, y);
    c.quadraticCurveTo(x * 0.8, y * 0.86, x, y * 0.5);
    c.lineTo(x, low);
  } else if (form === 4) c.roundRect(-x, y, x * 2, low - y, [0.28, 0.28, 0, 0]);
  else if (form === 7) {
    c.moveTo(-x, low);
    c.lineTo(-x, y * 0.74);
    c.lineTo(-x * 0.55, y);
    c.lineTo(x * 0.55, y);
    c.lineTo(x, y * 0.74);
    c.lineTo(x, low);
  } else if (form === 8) {
    c.moveTo(-x, low);
    c.lineTo(-x, y * 0.66);
    c.lineTo(0, y * 1.02);
    c.lineTo(x, y * 0.66);
    c.lineTo(x, low);
  } else {
    // Three small arches on top
    c.moveTo(-x, low);
    c.lineTo(-x, y * 0.84);
    for (const k of [-1, 0, 1]) c.arc((k * x * 2) / 3, y * 0.84, x / 3, Math.PI, TAU);
    c.lineTo(x, low);
  }
  c.closePath();
}

function ornament(pen: Pen, kind: number, color: string, second: string) {
  if (kind === 0) pen.facet(color, ...Array.from({ length: 16 }, (_, i): Dot => polar(i % 2 ? 0.14 : i % 4 ? 0.24 : 0.36, (i / 16) * TAU)));
  else if (kind === 1) pen.form(color, (c) => {
    c.moveTo(0, 0.3);
    c.bezierCurveTo(-0.62, -0.1, -0.24, -0.46, 0, -0.16);
    c.bezierCurveTo(0.24, -0.46, 0.62, -0.1, 0, 0.3);
  }, 0);
  else if (kind === 2) {
    pen.arc(color, 0.15, 0, 0, 0.24, 0, TAU);
    for (let i = 0; i < 6; i++) pen.disc(second, ...polar(0.24, i * 1.05), 0.045);
    pen.poly(second, [[0, 0.24], [-0.17, 0.4], [-0.15, 0.17]], 0);
    pen.poly(second, [[0, 0.24], [0.17, 0.4], [0.15, 0.17]], 0);
  } else if (kind === 3) for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    pen.line(color, 0.055, [0, 0], polar(0.33, a));
    for (const s of [-1, 1]) pen.line(color, 0.045, polar(0.2, a), polar(0.31, a + s * 0.36));
  } else if (kind === 4) {
    pen.form(color, (c) => {
      c.moveTo(-0.3, 0.2);
      c.quadraticCurveTo(-0.2, 0.1, -0.18, -0.08);
      c.arc(0, -0.08, 0.18, Math.PI, TAU);
      c.quadraticCurveTo(0.2, 0.1, 0.3, 0.2);
      c.closePath();
    }, 0);
    pen.disc(second, 0, 0.26, 0.07);
  } else if (kind === 5) for (const y of [-0.12, 0.08, 0.28]) pen.facet(color, [0, y - 0.24], [0.16 + (y + 0.12) * 0.36, y], [-0.16 - (y + 0.12) * 0.36, y]);
  else if (kind === 6) for (const [x, y] of [[0, -0.24], [-0.17, 0], [0.17, 0], [0, 0.24]]) pen.facet(x ? second : color, [x, y - 0.17], [x + 0.13, y], [x, y + 0.17], [x - 0.13, y]);
  else {
    // A bird
    pen.blob(color, [[-0.34, -0.06], [0, -0.14], [0.14, -0.24], [0.3, -0.16], [0.16, 0.14], [-0.1, 0.2]], 0);
    pen.blob(second, [[-0.14, -0.02], [0.08, -0.06], [0.02, 0.1]], 0);
  }
}

function doorLeaf(pen: Pen, form: number, colors: readonly [string, string, string], design: number) {
  const [a, b, c] = colors;
  const trace = (ctx: Ctx) => traceDoor(ctx, form);
  pen.form(a, trace);
  if (pen.pixel < 13) return;
  pen.clip(trace, () => {
    const dark = deep(pen.look, a, 0.25);
    if (design % 4 === 0) for (const x of [-0.3, -0.1, 0.1, 0.3]) pen.line(dark, 0.035, [x, -TALL], [x, 0]);
    if (design % 4 === 1) {
      pen.line(dark, 0.05, [0, -TALL], [0, 0]);
      for (const s of [-1, 1]) for (const y of [-0.3, -0.92]) pen.box(dark, s * 0.25 - 0.15, y - 0.16, 0.3, 0.32, 0.03, 0);
    }
    if (design % 4 === 2) for (let i = -2; i < 6; i++) pen.line(dark, 0.07, [-0.6, -TALL + i * 0.3], [0.6, -TALL - 0.55 + i * 0.3]);
    if (design % 4 === 3) for (const y of [-0.18, -TALL + 0.18]) pen.flat(dark, -0.6, y - 0.05, 1.2, 0.1);
  });
  if (design % 3 !== 2) pen.disc(a, 0, -0.64, 0.36);
  pen.at(0, -0.62, 0.92, (p) => ornament(p, design % 8, b, c));
  pen.disc(b, 0.36, -0.42, 0.05);
}

// ── What happens behind the doors. The room is one unit wide. ─────────

interface Room {
  warm: string;
  glow: string;
  red: string;
  green: string;
  gold: string;
  blue: string;
  brown: string;
  person: (pen: Pen, x: number, y: number, size: number, pose: Pose, k: number, extra?: Extras) => void;
}

function flame(pen: Pen, x: number, y: number, r: number, color: string) {
  pen.form(color, (c) => {
    c.moveTo(x, y - r * 1.7);
    c.quadraticCurveTo(x + r * 1.1, y - r * 0.2, x, y + r * 0.7);
    c.quadraticCurveTo(x - r * 1.1, y - r * 0.2, x, y - r * 1.7);
  }, 0);
}
function candle(pen: Pen, x: number, y: number, h: number, wax: string, color: string) {
  pen.disc(withAlpha(color, 0.3), x, y - h - 0.08, 0.2);
  pen.box(wax, x - 0.055, y - h, 0.11, h, 0.02);
  flame(pen, x, y - h - 0.08, 0.075, color);
}

const ROOMS: readonly ((pen: Pen, room: Room) => void)[] = [
  // A bear asks for sugar
  (pen, { brown, red, gold }) => {
    pen.blob(brown, [[-0.44, 0.1], [-0.4, -0.36], [0, -0.5], [0.4, -0.36], [0.44, 0.1]]);
    pen.at(0, -0.62, 0.31, (p) => beastHead(p, 'bear', brown, brown, 'open'), 0, false, 0.12);
    pen.box(red, 0.0, -0.32, 0.27, 0.25, [0.02, 0.02, 0.07, 0.07]);
    pen.arc(red, 0.05, 0.29, -0.2, 0.07, -1.4, 1.4);
    pen.ball(brown, -0.02, -0.18, 0.1);
    pen.disc(gold, 0.13, -0.32, 0.12, 0.03);
  },
  // Candles
  (pen, { red, gold, blue, glow }) => {
    pen.flat(blue, -0.6, -0.14, 1.2, 0.2);
    candle(pen, -0.25, -0.14, 0.32, red, glow);
    candle(pen, 0.02, -0.14, 0.52, pen.look.pale, glow);
    candle(pen, 0.27, -0.14, 0.24, gold, glow);
  },
  // Another door, and one more behind it
  (pen, { red, green, gold, blue }) => {
    pen.at(0, 0, 0.78, (p) => {
      p.form(green, (c) => traceDoor(c, 0));
      p.at(0, 0, 0.7, (q) => {
        q.form(red, (c) => traceDoor(c, 4));
        q.at(0, 0, 0.62, (r) => {
          r.form(blue, (c) => traceDoor(c, 0));
          r.disc(gold, 0.26, -0.5, 0.09);
        });
      });
    });
  },
  // A cat on a cushion
  (pen, { red, gold }) => {
    pen.box(red, -0.42, -0.2, 0.84, 0.24, 0.1);
    pen.at(0, -0.16, 0.84, (p) => cat(p, lerpColor(pen.look.ink, pen.look.pale, 0.2), gold, 'smile'), 0, false, 0.04);
  },
  // Baker with a cake
  (pen, { person, red, gold }) => {
    person(pen, -0.08, 0.42, 1.28, { ...POSES.stand, hands: [[-0.13, -0.56], [0.13, -0.56]], mood: 'laugh' }, 1);
    pen.box(pen.look.pale, -0.32, -0.36, 0.5, 0.2, 0.04);
    pen.flat(red, -0.32, -0.28, 0.5, 0.05);
    for (const x of [-0.2, -0.07, 0.06]) pen.ball(red, x, -0.4, 0.05);
    pen.box(gold, -0.4, -0.17, 0.66, 0.05, 0.02);
  },
  // Two mice at a tree
  (pen, { green, gold, red }) => {
    for (const [y, w] of [[-0.1, 0.36], [-0.36, 0.29], [-0.6, 0.2]]) pen.poly(green, [[-w, y], [w, y], [0, y - 0.38]]);
    for (const [x, y] of [[-0.14, -0.2], [0.12, -0.3], [-0.06, -0.48], [0.18, -0.14], [0.02, -0.7]]) pen.disc(gold, x, y, 0.045);
    pen.at(0, -1, 0.35, (p) => ornament(p, 0, gold, gold));
    pen.at(-0.2, 0, 0.42, (p) => mouse(p, lerpColor(pen.look.ink, pen.look.pale, 0.7)));
    pen.box(red, 0.18, -0.16, 0.2, 0.16);
  },
  // An owl reads
  (pen, { brown, blue }) => {
    pen.ball(brown, 0, -0.24, 0.3, 0.34);
    pen.at(0, -0.66, 0.3, (p) => beastHead(p, 'owl', brown, deep(pen.look, brown, 0.35)), 0, false, 0.12);
    for (const s of [-1, 1]) pen.poly(blue, [[0, -0.12], [s * 0.34, -0.2], [s * 0.34, 0.06], [0, 0.1]]);
  },
  // The tea is ready
  (pen, { blue, red }) => {
    pen.flat(red, -0.6, -0.12, 1.2, 0.2);
    pen.ball(blue, -0.02, -0.32, 0.27, 0.22);
    pen.limb(blue, [[0.2, -0.3], [0.36, -0.4], [0.4, -0.54]], [0.06, 0.045, 0.035]);
    pen.arc(blue, 0.06, -0.3, -0.34, 0.12, 1.6, 4.7);
    pen.ball(pen.look.pale, -0.02, -0.55, 0.07, 0.05);
    for (const x of [-0.08, 0.1]) pen.curve(pen.look.pale, 0.045, [[x, -0.68], [x + 0.08, -0.8], [x - 0.04, -0.92], [x + 0.06, -1.04]]);
  },
  // A pig in the bath
  (pen, { blue, gold }) => {
    const pig = pen.look.single ? lerpColor(pen.look.ink, pen.look.pale, 0.8) : near(pen.look, 350, 0.7);
    pen.at(0.02, -0.56, 0.27, (p) => beastHead(p, 'pig', pig, pig, 'shut'), 0, false, 0.12);
    for (const [x, y, r] of [[-0.3, -0.36, 0.11], [-0.12, -0.32, 0.1], [0.12, -0.33, 0.12], [0.32, -0.36, 0.1]]) pen.ball(pen.look.pale, x, y, r);
    pen.form(blue, (c) => {
      c.moveTo(-0.44, -0.32);
      c.lineTo(0.44, -0.32);
      c.quadraticCurveTo(0.4, -0.04, 0.26, -0.03);
      c.lineTo(-0.26, -0.03);
      c.quadraticCurveTo(-0.4, -0.04, -0.44, -0.32);
    });
    for (const s of [-1, 1]) pen.ball(gold, s * 0.24, -0.01, 0.05);
  },
  // Toy horse
  (pen, { red, gold, brown }) => {
    pen.arc(brown, 0.06, 0, -0.52, 0.46, 0.5, Math.PI - 0.5);
    for (const [x, y] of [[-0.2, -0.13], [0.2, -0.13]]) pen.limb(red, [[x * 0.8, -0.36], [x, y]], [0.07, 0.05]);
    pen.blob(red, [[-0.3, -0.42], [0, -0.44], [0.12, -0.5], [0.2, -0.82], [0.32, -0.84], [0.44, -0.64], [0.36, -0.58], [0.3, -0.56], [0.24, -0.3], [-0.2, -0.28]]);
    pen.limb(gold, [[0.2, -0.86], [0.1, -0.7], [0.08, -0.54]], [0.04, 0.06, 0.03]);
    pen.limb(gold, [[-0.28, -0.42], [-0.42, -0.36], [-0.4, -0.2]], [0.05, 0.05, 0.02]);
    pen.disc(pen.look.ink, 0.3, -0.72, 0.03);
  },
  // A glass ball with a small winter
  (pen, { blue, brown, green }) => {
    pen.ball(lerpColor(blue, pen.look.pale, 0.5), 0, -0.5, 0.34);
    pen.clip((c) => c.arc(0, -0.5, 0.34, 0, TAU), () => {
      pen.disc(pen.look.pale, 0, -0.14, 0.4, 0.2);
      pen.facet(green, [-0.2, -0.3], [0.06, -0.3], [-0.07, -0.7]);
      for (const [x, y] of [[0.1, -0.7], [0.2, -0.5], [-0.2, -0.62], [0.02, -0.76]]) pen.disc(pen.look.pale, x, y, 0.03);
    });
    pen.box(brown, -0.28, -0.2, 0.56, 0.15, 0.03);
  },
  // Grandmother knits
  (pen, { person, green, gold }) => {
    person(pen, 0, 0.3, 1.2, { ...POSES.stand, hands: [[-0.09, -0.5], [0.09, -0.5]], mood: 'shut' }, 2);
    pen.box(green, -0.17, -0.3, 0.34, 0.34, 0.03);
    for (const y of [-0.2, -0.08]) pen.flat(gold, -0.17, y, 0.34, 0.05);
  },
  // Too many presents
  (pen, { red, green, gold, blue }) => {
    for (const [x, y, w, h, color, band] of [[-0.42, 0, 0.44, 0.34, red, gold], [0.04, 0, 0.38, 0.28, blue, pen.look.pale], [-0.24, -0.34, 0.42, 0.3, green, red], [-0.1, -0.64, 0.26, 0.24, gold, red]] as const) {
      pen.box(color, x, y - h, w, h, 0.01);
      pen.flat(band, x + w / 2 - 0.035, y - h, 0.07, h);
    }
    for (const s of [-1, 1]) pen.poly(red, [[0.03, -0.88], [0.03 + s * 0.17, -1], [0.03 + s * 0.17, -0.8]]);
  },
  // A fish tank with a hat
  (pen, { gold, red, blue }) => {
    pen.ball(lerpColor(blue, pen.look.pale, 0.55), 0, -0.4, 0.4, 0.36);
    pen.blob(gold, [[-0.18, -0.4], [0.02, -0.54], [0.22, -0.4], [0.02, -0.26]]);
    pen.poly(gold, [[-0.14, -0.4], [-0.3, -0.54], [-0.3, -0.26]]);
    pen.disc(pen.look.ink, 0.12, -0.43, 0.03);
    pen.poly(red, [[-0.08, -0.52], [0.16, -0.54], [0.02, -0.76]]);
  },
];

/** A brass player who falls out of the door */
function fallingPlayer(pen: Pen, room: Room) {
  room.person(pen, 0, -0.42, 0.92, { hip: [0, -0.34], neck: [0.1, -0.06], hands: [[0.24, 0.14], [0.27, 0.12]], feet: [[-0.13, -0.72], [0.1, -0.76]], face: 1, arms: [1, 1], legs: [1, 1], mood: 'open', nod: 0.2 }, 3);
  pen.at(0.27, -0.24, 0.52, (p) => {
    p.arc(deep(pen.look, room.gold, 0.6), 0.17, 0, 0, 0.22, 0, TAU);
    p.arc(room.gold, 0.1, 0, 0, 0.22, 0, TAU);
    p.poly(room.gold, [[0.12, 0.1], [0.2, -0.02], [0.66, 0.1], [0.4, 0.52]]);
  }, 0.5);
}

// ── Street ─────────

function lampPost(pen: Pen, iron: string, glow: string, snow: string) {
  pen.disc(withAlpha(glow, 0.26), 0, -0.52, 0.17);
  pen.line(iron, 0.022, [0, 0], [0, -0.45]);
  pen.box(iron, -0.03, -0.05, 0.06, 0.05, 0.01);
  pen.poly(glow, [[-0.035, -0.45], [0.035, -0.45], [0.055, -0.56], [-0.055, -0.56]]);
  pen.poly(iron, [[-0.075, -0.56], [0.075, -0.56], [0, -0.63]]);
  pen.disc(snow, 0, -0.62, 0.035, 0.014);
}

// scheme-mode: semantic — bg for the winter air, foregrounds for houses, doors and rooms
export const adventDoorHouses: PatternGenerator = {
  name: 'advent-door-houses',
  displayName: 'Advent Door Houses',
  description:
    'A snowy street of gabled houses whose fronts are walls of little doors: a bear asks for sugar, a brass player falls out, one door hides behind a door, a child has opened a whole house and is very quiet.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const doorSize = getParam(options, paramDefs, 'doorSize');
    const opened = getParam(options, paramDefs, 'opened');
    const winterStreet = getParam(options, paramDefs, 'winterStreet');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.55, 92);
    const [slideX, slideY, first, firstHue] = rolls(forkRand(rand), 4);
    const houseAt = forkPlaces(rand);
    const doorAt = forkPlaces(rand);
    const streetAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.008);

    const cold = single ? brights[0] : near(look, 212, 0.5);
    const snow = lerpColor(pale, cold, 0.05);
    const sky = night ? toned(look, lerpColor(bg, cold, 0.6), 0.14) : lerpColor(bg, cold, single ? 0.26 : 0.36);
    const far = night ? toned(look, lerpColor(bg, cold, 0.6), 0.24) : lerpColor(bg, cold, single ? 0.42 : 0.54);
    const street = night ? lerpColor(pale, cold, 0.44) : lerpColor(pale, cold, 0.12);
    const iron = lerpColor(ink, pale, night ? 0.3 : 0.1);
    const glow = single ? pale : near(look, 48, 0.88);
    const hues = single ? [brights[0], brights[1], brights[2]] : brights;
    const walls = hues.map((color, i) => toned(look, color, single ? 0.34 + (i % 3) * 0.12 : 0.44));
    const leaves = hues.map((color, i) => toned(look, color, single ? 0.2 + (i % 3) * 0.26 : 0.6));
    const palette = hues.map((color) => toned(look, color, 0.5));
    const roomBase: Omit<Room, 'person'> = single
      ? { warm: lerpColor(ink, pale, 0.84), glow: pale, red: lerpColor(ink, pale, 0.4), green: lerpColor(ink, pale, 0.52), gold: lerpColor(ink, pale, 0.72), blue: lerpColor(ink, pale, 0.3), brown: lerpColor(ink, pale, 0.45) }
      : { warm: lerpColor(near(look, 46, 0.82), pale, 0.15), glow: near(look, 40, 0.9), red: near(look, 4, 0.46), green: near(look, 145, 0.44), gold: near(look, 42, 0.68), blue: near(look, 212, 0.44), brown: near(look, 24, 0.4) };

    const [across, down] = [0.84, 1.62];
    const [offX, offY] = [(slideX - 0.5) * across, 0.6 + (slideY - 0.5) * 0.24];
    const [cols, floors, cell] = [4, 4, [0.183, 0.215]];
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = ground - down + 0.24;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      pen.flat(sky, -halfX - 0.1, top, halfX * 2 + 0.2, down);
      // Dark gables far behind, and falling snow
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const [h] = rolls(streetAt(row, col, 9), 1);
        const roof = ground - 1.02 - h * 0.16;
        pen.facet(far, [x - 0.26, ground], [x - 0.26, roof], [x, roof - 0.24], [x + 0.26, roof], [x + 0.26, ground]);
      }
      for (let i = Math.floor((-halfX - shift) / 0.12) - 1; i * 0.12 + shift < halfX; i++) for (let j = 0; j < 3; j++) {
        const [dx, dy, r] = rolls(streetAt(row, i, j), 3);
        pen.disc(snow, shift + (i + dx) * 0.12, top + (j + dy) * 0.2, Math.max(0.005 + r * 0.006, 0.8 / unit));
      }
      pen.flat(street, -halfX - 0.1, ground - 0.02, halfX * 2 + 0.2, 0.3);

      for (let col = from; col <= to; col++) {
        const own = houseAt(row, col);
        const [gable, , formRoll, highRoll] = rolls(own, 4);
        const x = shift + col * across;
        const tune = wrap(col + row * 3 + Math.floor(firstHue * 7), walls.length);
        const wall = walls[tune];
        const trimColor = distinct(wall, [snow, ink], 90);
        const quiet = wrap(col + row * 2 + Math.floor(first * 6), 6) === 0;
        const bodyHigh = floors * cell[1] + 0.13 + highRoll * 0.05;
        const wide = 0.79;
        const roofY = ground - bodyHigh;
        // Front with a stepped, curved or pointed gable
        const kind = Math.floor(gable * 4);
        const front = (c: Ctx) => {
          c.moveTo(x - wide / 2, ground);
          c.lineTo(x - wide / 2, roofY);
          if (kind === 0) for (let i = 0; i < 4; i++) {
            c.lineTo(x - wide / 2 + i * 0.09, roofY - i * 0.1);
            c.lineTo(x - wide / 2 + i * 0.09, roofY - (i + 1) * 0.1);
          }
          if (kind === 1) {
            c.bezierCurveTo(x - 0.2, roofY - 0.02, x - 0.3, roofY - 0.26, x - 0.13, roofY - 0.29);
            c.arc(x, roofY - 0.31, 0.13, Math.PI, TAU);
            c.bezierCurveTo(x + 0.3, roofY - 0.26, x + 0.2, roofY - 0.02, x + wide / 2, roofY);
          } else if (kind === 0) for (let i = 3; i >= 0; i--) {
            c.lineTo(x + wide / 2 - i * 0.09, roofY - (i + 1) * 0.1);
            c.lineTo(x + wide / 2 - i * 0.09, roofY - i * 0.1);
          } else if (kind === 2) c.lineTo(x, roofY - 0.44);
          else {
            c.lineTo(x - 0.17, roofY - 0.36);
            c.lineTo(x + 0.17, roofY - 0.36);
          }
          c.lineTo(x + wide / 2, roofY);
          c.lineTo(x + wide / 2, ground);
          c.closePath();
        };
        // The roof with its snow shows as an edge around the gable
        pen.stroke(lerpColor(snow, cold, 0.3), 0.075, front);
        pen.stroke(snow, 0.055, front);
        pen.form(wall, front);
        pen.clip(front, () => {
          for (let i = 0; i < 16; i++) {
            const [bx, by] = rolls(streetAt(row, col, 40 + i), 2);
            pen.box(deep(look, wall, 0.14), x - wide / 2 + bx * 0.72, ground - by * 1.2, 0.05, 0.02, 0.003, 0);
          }
          for (let j = 1; j <= floors; j++) pen.flat(trimColor, x - wide / 2, ground - 0.075 - j * cell[1] + 0.022, wide, 0.011);
        });
        const doors: { x: number; y: number; k: number; size: number }[] = [];
        for (let j = 0; j < floors; j++) for (let i = 0; i < cols; i++) doors.push({ x: x + (i - (cols - 1) / 2) * cell[0], y: ground - 0.075 - j * cell[1], k: j * cols + i, size: 0.128 * doorSize });
        doors.push({ x, y: roofY - 0.05, k: 16, size: 0.15 * doorSize });
        const falls = wrap(col * 2 + row, 5) === 1;
        const late: (() => void)[] = [];
        for (const { x: dx, y: dy, k, size } of doors) {
          if (dx + 0.2 < -halfX || dx - 0.2 > halfX || dy < -halfY || dy - 0.3 > halfY) continue;
          const [open, form, colorRoll, design, scene, side] = rolls(doorAt(row, col, k), 6);
          const color = distinct(wall, [leaves[wrap(k * 2 + tune + 1 + Math.floor(colorRoll * 2), leaves.length)], ...leaves, pale, ink], 80);
          const colors = [color, distinct(color, [pale, glow, ink], 110), distinct(color, [palette[wrap(k + 2, palette.length)], ink, pale], 90)] as const;
          const shape = Math.floor((formRoll * 3 + form) * 10) % 10;
          const isFall = falls && k === 9;
          const isOpen = isFall || quiet || open < opened * 0.86;
          pen.at(dx, dy, size, (p) => {
            const rim = Math.max(0.045, 1 / p.pixel);
            p.form(trimColor, (c) => traceDoor(c, shape, 0.09), rim);
            if (!isOpen) {
              doorLeaf(p, shape, colors, Math.floor(design * 24));
              return;
            }
            const base = scene < 0.72 ? roomBase.warm : lerpColor(roomBase.blue, ink, 0.35);
            p.form(base, (c) => traceDoor(c, shape), rim);
            const room: Room = {
              ...roomBase,
              person: (q, px, py, s, pose, n, extra) => {
                const wear = wearOf(look, doorAt(row, col, k, n), base, palette);
                if (n === 1) Object.assign(wear, { hat: 'baker', hatColor: pale });
                if (n === 2) Object.assign(wear, { style: 2, hair: lerpColor(ink, pale, 0.75) });
                q.at(px, py, s, (r) => drawPerson(r, wear, pose, extra), 0, false, 0.03);
              },
            };
            const draw = () => {
              const index = wrap(Math.floor(scene * 97) + k, ROOMS.length);
              p.clip((c) => {
                traceDoor(c, shape);
              }, () => {
                p.disc(lerpColor(base, roomBase.glow, 0.45), 0, -0.55, 0.42);
                if (p.pixel > 11) ROOMS[index](p, room);
                else p.facet(palette[index % palette.length], [-0.3, 0], [0.3, 0], [0, -0.7]);
              });
            };
            if (!isFall) draw();
            // The open leaf
            const s = side < 0.5 ? -1 : 1;
            p.poly(color, [[s * 0.52, 0], [s * 0.52, -TALL * 0.94], [s * 0.72, -TALL * 1.0], [s * 0.72, 0.1]], rim);
            if (p.pixel > 20) p.line(deep(look, color, 0.3), 0.04, [s * 0.62, -TALL * 0.8], [s * 0.62, -0.12]);
            p.box(snow, -0.6, 0.02, 1.2, 0.09, 0.04, 0.02);
            if (isFall) late.push(() => pen.at(dx, dy, size, (q) => {
              fallingPlayer(q, room);
              for (const k2 of [-0.5, 0, 0.5]) q.line(trimColor, 0.05, [k2, -0.85], [k2 * 1.2, -1.15]);
            }));
            else if (design < 0.12 && p.pixel > 20) late.push(() => pen.at(dx, dy, size, (q) => q.at(s * 0.86, 0.02, 0.62, (r) => mouse(r, lerpColor(ink, pale, 0.66)), 0, s > 0, 0.05)));
          });
        }
        for (const draw of late) draw();
        // Lights along the gable
        for (let i = 0; i < 9; i++) pen.disc(pick(leaves, ((i * 3) % 8) / 8), x - wide / 2 + 0.05 + i * 0.086, roofY + 0.012 + Math.sin((i / 8) * Math.PI) * 0.022, Math.max(0.011, 1.1 / unit));
      }

      // People in the snow
      for (let col = from; col <= to; col++) for (const half of [0, 1]) {
        const [there, dx, dy, what, mirror] = rolls(streetAt(row, col, half, 5), 5);
        const x = shift + (col + half * 0.5 + 0.25) * across + (dx - 0.5) * 0.14;
        const y = ground + 0.05 + dy * 0.1;
        const flip = mirror < 0.5;
        const person = (px: number, py: number, k: number, size: number, pose: Pose, turn = flip, extra?: Extras, child = false) => {
          const wear = wearOf(look, streetAt(row, col, half, k), street, palette);
          Object.assign(wear, { hat: k % 2 ? 'bobble' : 'scarf', sleeve: 0.95, legs: 'trousers', child, build: 1.2, style: child ? wear.style % 6 : wear.style });
          pen.at(px, py, size, (p) => drawPerson(p, wear, pose, extra), 0, turn, 0.03);
        };
        if (half === 1 && wrap(col, 2) === 0) pen.at(shift + (col + 0.5) * across, ground + 0.03, 1, (p) => lampPost(p, iron, glow, snow));
        if (there > winterStreet) continue;
        const scene = Math.floor(what * 6);
        const s = flip ? -1 : 1;
        if (scene === 0) {
          // On a ladder to reach the next door
          const [bx, tx] = [x - s * 0.13, x + s * 0.05];
          for (const d of [-0.028, 0.028]) pen.line(roomBase.brown, 0.014, [bx + d, y], [tx + d, y - 0.74]);
          for (let k = 1; k < 9; k++) pen.line(roomBase.brown, 0.011, [mix(bx, tx, k / 9) - 0.028, y - 0.74 * (k / 9)], [mix(bx, tx, k / 9) + 0.028, y - 0.74 * (k / 9)]);
          person(x - s * 0.05, y - 0.24, 11, 0.33, POSES.climb);
        } else if (scene === 1) {
          // A child on a sledge
          person(x - s * 0.17, y, 12, 0.32, { ...POSES.walk, hands: [[0.12, -0.5], [-0.22, -0.44]] });
          pen.line(iron, 0.007, [x - s * 0.24, y - 0.14], [x + s * -0.36, y - 0.05]);
          pen.at(x - s * 0.47, y + 0.01, 1, (p) => {
            p.curve(roomBase.brown, 0.014, [[-0.1, 0], [0.08, 0], [0.12, -0.04]]);
            p.box(roomBase.red, -0.1, -0.045, 0.19, 0.024, 0.008);
          }, 0, flip);
          person(x - s * 0.47, y + 0.03, 13, 0.24, { ...POSES.sitSide, feet: [[0.26, -0.18], [0.3, -0.16]] }, flip, undefined, true);
        } else if (scene === 2) {
          person(x, y, 14, 0.34, POSES.stand, flip, { held: [(hand) => {
            hand.line(iron, 0.02, [0, 0], [0, 0.07]);
            hand.box(glow, -0.045, 0.07, 0.09, 0.11, 0.015);
            hand.box(iron, -0.055, 0.055, 0.11, 0.025, 0.01);
          }, null] });
          person(x + s * 0.14, y + 0.015, 15, 0.25, POSES.point, !flip, undefined, true);
        } else if (scene === 3) {
          // Very quiet, with a finger on the mouth
          person(x, y + 0.01, 17, 0.27, { ...POSES.stand, hands: [[-0.1, -0.5], [0.04, -0.84]], mood: 'open' }, flip, undefined, true);
          pen.at(x + s * 0.17, y + 0.02, 0.17, (p) => dog(p, roomBase.gold, roomBase.brown), 0, !flip, 0.04);
        } else if (scene === 4) {
          person(x, y, 18, 0.33, { ...POSES.carry, hands: [[0.17, -0.6], [0.2, -0.56]] }, flip, { held: [null, (hand) => {
            hand.box(roomBase.red, -0.08, -0.12, 0.24, 0.2, 0.01);
            hand.flat(glow, 0.02, -0.12, 0.04, 0.2);
          }] });
        } else {
          person(x - 0.07, y, 19, 0.26, POSES.run, false, undefined, true);
          pen.ball(snow, x + 0.12, y - 0.25, 0.016);
          person(x + 0.22, y + 0.02, 21, 0.26, POSES.cheer, true, undefined, true);
        }
      }
    }
    ctx.restore();
  },
};
