import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'noteSize', label: 'Note Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'folding', label: 'Folding (notes that leave the wall)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.45 },
  { type: 'slider', key: 'nightOffice', label: 'Night Office (desks and staff)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Notes. One unit is their width, with the middle at the origin. ─────────

const DOODLES = 14;

/** Bold drawings with a thick pen, no writing */
function doodle(pen: Pen, kind: number, color: string) {
  const w = 0.055;
  if (kind === 0 || kind === 1) {
    for (const s of [-1, 1]) pen.disc(color, s * 0.15, -0.1, 0.045, kind ? 0.045 : 0.07);
    if (kind) pen.disc(color, 0, 0.12, 0.08, 0.1);
    else pen.arc(color, w, 0, 0.02, 0.2, 0.2, Math.PI - 0.2);
  } else if (kind === 2) {
    pen.stroke(color, w, (c) => c.ellipse(-0.05, 0, 0.22, 0.14, 0, 0, TAU));
    pen.line(color, w, [0.16, 0], [0.32, -0.13], [0.32, 0.13], [0.16, 0]);
    pen.disc(color, -0.15, -0.04, 0.03);
  } else if (kind === 3) {
    for (let i = 0; i < 6; i++) pen.stroke(color, w * 0.85, (c) => c.ellipse(...polar(0.17, (i / 6) * TAU, 0, -0.08), 0.085, 0.065, (i / 6) * TAU, 0, TAU));
    pen.disc(color, 0, -0.08, 0.07);
    pen.line(color, w, [0, 0.14], [0, 0.36]);
  } else if (kind === 4) {
    pen.arc(color, w, 0, 0, 0.14, 0, TAU);
    for (let i = 0; i < 8; i++) pen.line(color, w, polar(0.21, (i / 8) * TAU), polar(0.32, (i / 8) * TAU));
  } else if (kind === 5) pen.form(color, (c) => {
    c.moveTo(0, 0.27);
    c.bezierCurveTo(-0.56, -0.1, -0.2, -0.42, 0, -0.14);
    c.bezierCurveTo(0.2, -0.42, 0.56, -0.1, 0, 0.27);
  }, 0);
  else if (kind === 6) pen.curve(color, w, Array.from({ length: 15 }, (_, i): Dot => polar(0.3 - i * 0.02, i * 0.85)));
  else if (kind === 7) {
    // A cat
    pen.line(color, w, [-0.22, 0.02], [-0.24, -0.28], [-0.08, -0.16], [0.08, -0.16], [0.24, -0.28], [0.22, 0.02]);
    pen.arc(color, w, 0, 0, 0.225, 0, Math.PI);
    for (const s of [-1, 1]) {
      pen.disc(color, s * 0.09, -0.02, 0.03);
      pen.line(color, w * 0.5, [s * 0.14, 0.09], [s * 0.36, 0.07]);
    }
  } else if (kind === 8) {
    pen.line(color, w, [-0.22, 0.26], [-0.22, -0.02], [0, -0.26], [0.22, -0.02], [0.22, 0.26], [-0.22, 0.26]);
    pen.flat(color, -0.06, 0.06, 0.12, 0.2);
  } else if (kind === 9) for (const y of [-0.18, 0, 0.18]) pen.curve(color, w, [-0.3, -0.15, 0, 0.15, 0.3].map((x, i): Dot => [x, y + (i % 2 ? 0.055 : -0.055)]));
  else if (kind === 10) {
    // Steaming cup
    pen.line(color, w, [-0.2, -0.04], [-0.16, 0.24], [0.1, 0.24], [0.14, -0.04], [-0.2, -0.04]);
    pen.arc(color, w, 0.15, 0.08, 0.08, -1.3, 1.5);
    for (const x of [-0.1, 0.04]) pen.curve(color, w * 0.8, [[x, -0.13], [x + 0.05, -0.2], [x, -0.27], [x + 0.05, -0.34]]);
  } else if (kind === 11) {
    pen.line(color, w, [0, 0.32], [0, 0.02]);
    pen.poly(color, [[-0.22, 0.14], [0.22, 0.14], [0, -0.32]], 0);
  } else if (kind === 12) for (const [x, y, r] of [[-0.17, -0.14, 0.09], [0.13, -0.18, 0.06], [0.04, 0.06, 0.13], [-0.2, 0.17, 0.05], [0.24, 0.2, 0.05]]) pen.disc(color, x, y, r);
  else {
    // A snail
    pen.curve(color, w, Array.from({ length: 10 }, (_, i): Dot => polar(0.19 - i * 0.017, i * 0.8 + 2.2, -0.04, -0.03)));
    pen.line(color, w, [-0.28, 0.2], [0.22, 0.2], [0.29, -0.06]);
    pen.line(color, w * 0.6, [0.29, -0.06], [0.35, -0.18]);
  }
}

function note(pen: Pen, color: string, mark: string, kind: number, lift: number, shadow: string) {
  const { look } = pen;
  const c = 0.16 + lift * 0.16;
  pen.facet(shadow, [-0.46, -0.44], [0.52, -0.44], [0.56, 0.5], [0.5, 0.6], [-0.44, 0.55]);
  pen.form(color, (p) => {
    p.moveTo(-0.5, -0.5);
    p.lineTo(0.5, -0.5);
    p.lineTo(0.5, 0.5 - c);
    p.quadraticCurveTo(0.44, 0.5 - c * 0.5, 0.5 - c, 0.5);
    p.quadraticCurveTo(0, 0.46, -0.5, 0.5);
    p.closePath();
  }, pen.pixel > 24 ? 0.014 : 0);
  pen.flat(deep(look, color, 0.1), -0.5, -0.5, 1, 0.15);
  if (pen.pixel > 9) pen.at(-0.02, 0.04, 1, (p) => doodle(p, kind, mark));
  // The corner curls towards us
  pen.form(light(look, color, 0.45), (p) => {
    p.moveTo(0.5, 0.5 - c);
    p.quadraticCurveTo(0.36, 0.48 - c, 0.46 - c, 0.44 - c * 0.7);
    p.quadraticCurveTo(0.5 - c * 0.92, 0.5 - c * 0.3, 0.5 - c, 0.5);
    p.closePath();
  }, pen.pixel > 24 ? 0.014 : 0);
}

// ── What notes fold themselves into. About one unit wide. ─────────

const FOLDS = 7;

function folded(pen: Pen, kind: number, color: string, eye: string) {
  const { look } = pen;
  const [a, b, c] = [color, light(look, color, 0.42), deep(look, color, 0.24)];
  const f = (tone: string, ...points: Dot[]) => pen.poly(tone, points, 0.022);
  if (kind === 0) {
    // A crane with wings up
    f(c, [-0.06, 0.04], [-0.26, -0.5], [0.14, -0.06]);
    f(c, [-0.1, 0.02], [-0.56, -0.2], [-0.24, 0.12]);
    f(a, [-0.3, 0.06], [0.2, 0], [0.02, 0.2]);
    f(b, [0.1, 0.06], [0.42, -0.3], [0.24, 0.08]);
    f(c, [0.42, -0.3], [0.62, -0.18], [0.36, -0.2]);
    f(b, [-0.08, 0.05], [0.16, -0.56], [0.18, 0.03]);
  } else if (kind === 1) {
    // A butterfly
    f(a, [0, 0], [-0.46, -0.4], [-0.5, 0.02]);
    f(c, [0, 0], [-0.42, 0.06], [-0.24, 0.36]);
    f(b, [0, 0], [0.46, -0.4], [0.5, 0.02]);
    f(a, [0, 0], [0.42, 0.06], [0.24, 0.36]);
    f(c, [-0.03, -0.18], [0.03, -0.18], [0, 0.26]);
  } else if (kind === 2) {
    // A plane
    f(c, [-0.06, 0.1], [-0.12, 0.32], [0.04, 0.06]);
    f(b, [-0.5, -0.2], [0.56, -0.12], [-0.12, 0.1]);
    f(a, [-0.34, 0.24], [0.56, -0.12], [-0.12, 0.1]);
  } else if (kind === 3) {
    // A rabbit
    f(c, [0.12, -0.12], [0.16, -0.56], [0.3, -0.12]);
    f(b, [0.2, -0.1], [0.36, -0.52], [0.36, -0.08]);
    f(a, [0.08, -0.12], [0.44, -0.12], [0.5, 0.06], [0.2, 0.12]);
    f(a, [-0.46, 0.32], [-0.36, -0.02], [0.14, -0.06], [0.3, 0.32]);
    f(b, [-0.46, 0.32], [-0.1, 0.02], [0.06, 0.32]);
    f(c, [-0.5, 0.12], [-0.34, 0.1], [-0.42, 0.26]);
    pen.disc(eye, 0.34, -0.03, 0.028);
  } else if (kind === 4) {
    // A fish
    f(c, [-0.24, 0], [-0.56, -0.26], [-0.44, 0.02], [-0.56, 0.28]);
    f(a, [-0.3, 0], [0.04, -0.3], [0.5, 0]);
    f(b, [-0.3, 0], [0.04, 0.3], [0.5, 0]);
    f(c, [-0.06, 0], [0.14, 0], [0, 0.18]);
    pen.disc(eye, 0.28, -0.05, 0.032);
  } else if (kind === 5) {
    // A dog
    f(c, [-0.32, -0.26], [-0.5, 0.12], [-0.12, -0.14]);
    f(c, [0.32, -0.26], [0.5, 0.12], [0.12, -0.14]);
    f(a, [-0.32, -0.28], [0.32, -0.28], [0.3, 0.12], [0, 0.36], [-0.3, 0.12]);
    f(b, [-0.12, 0.12], [0.12, 0.12], [0, 0.36]);
    for (const s of [-1, 1]) pen.disc(eye, s * 0.13, -0.03, 0.035);
  } else {
    // A boat
    f(b, [0, -0.44], [0.26, 0.06], [-0.26, 0.06]);
    f(a, [-0.54, -0.04], [-0.26, 0.06], [0.26, 0.06], [0.54, -0.04], [0.3, 0.3], [-0.3, 0.3]);
    f(c, [0, 0.06], [0.54, -0.04], [0.3, 0.3], [0, 0.3]);
  }
}

// ── Things in the office ─────────

interface Office {
  wood: string;
  iron: string;
  steel: string;
  glow: string;
  red: string;
  green: string;
  colors: readonly string[];
  notes: readonly string[];
  mark: (color: string) => string;
  person: (x: number, y: number, size: number, pose: Pose, k: number, flip: boolean, extra?: Extras, change?: Partial<Wear>) => void;
}

function deskLamp(pen: Pen, o: Office, color: string) {
  const beam = pen.ctx.createLinearGradient(0, -0.34, 0, 0);
  beam.addColorStop(0, withAlpha(o.glow, 0.5));
  beam.addColorStop(1, withAlpha(o.glow, 0.12));
  pen.facet(beam, [0.1, -0.34], [0.2, -0.32], [0.38, 0], [-0.08, 0]);
  pen.box(color, -0.12, -0.03, 0.16, 0.03, 0.012);
  pen.line(o.iron, 0.02, [-0.04, -0.03], [-0.12, -0.22], [0.08, -0.4]);
  pen.ball(o.steel, -0.12, -0.22, 0.018);
  pen.disc(o.glow, 0.15, -0.33, 0.045, 0.025, 0.2);
  pen.poly(color, [[0.05, -0.43], [0.13, -0.45], [0.225, -0.325], [0.07, -0.35]]);
}

function screen(pen: Pen, o: Office, color: string) {
  pen.box(o.iron, -0.03, -0.09, 0.06, 0.08);
  pen.box(o.iron, -0.1, -0.022, 0.2, 0.022, 0.01);
  pen.box(o.iron, -0.24, -0.39, 0.48, 0.31, 0.02);
  pen.box(lerpColor(o.iron, color, 0.45), -0.215, -0.365, 0.43, 0.26, 0.01, 0);
  pen.facet(withAlpha(pen.look.pale, 0.16), [-0.18, -0.365], [-0.04, -0.365], [-0.16, -0.105], [-0.215, -0.105], [-0.215, -0.26]);
}

function keyboard(pen: Pen, o: Office) {
  pen.poly(o.steel, [[-0.2, -0.045], [0.2, -0.045], [0.23, 0.02], [-0.23, 0.02]]);
  if (pen.pixel > 120) for (let j = 0; j < 3; j++) for (let i = 0; i < 9; i++) pen.flat(o.iron, -0.186 + i * 0.042 - j * 0.004 * (4 - i) * 0.5, -0.036 + j * 0.018, 0.03, 0.011, 0.003);
}

function cup(pen: Pen, color: string, coffee: string, boat?: () => void) {
  pen.ball(color, 0, -0.17, 0.115, 0.03);
  pen.disc(coffee, 0, -0.167, 0.098, 0.022);
  boat?.();
  pen.form(color, (c) => {
    c.moveTo(-0.115, -0.17);
    c.quadraticCurveTo(-0.1, -0.01, -0.06, 0);
    c.lineTo(0.06, 0);
    c.quadraticCurveTo(0.1, -0.01, 0.115, -0.17);
    c.quadraticCurveTo(0, -0.12, -0.115, -0.17);
  });
  pen.arc(color, 0.022, 0.12, -0.09, 0.045, -1.5, 1.5);
}

function plant(pen: Pen, o: Office, tall: number) {
  for (let i = 0; i < 7; i++) leaf(pen, i % 2 ? o.green : light(pen.look, o.green, 0.22), 0, -0.12, tall * (0.8 + (i % 3) * 0.12), -Math.PI * (0.12 + i * 0.127), 0.34);
  pen.poly(o.red, [[-0.1, -0.14], [0.1, -0.14], [0.07, 0], [-0.07, 0]]);
}

function stapler(pen: Pen, color: string, steel: string) {
  pen.box(steel, -0.3, 0.02, 0.62, 0.05, 0.02);
  pen.poly(color, [[-0.32, -0.02], [-0.28, -0.12], [0.3, -0.16], [0.34, -0.08], [0.32, -0.02], [-0.3, 0.04]]);
  pen.line(light(pen.look, color, 0.5), 0.02, [-0.2, -0.09], [0.24, -0.12]);
}

function paperClip(pen: Pen, color: string) {
  pen.stroke(color, 0.032, (c) => {
    c.moveTo(0.075, -0.3);
    c.lineTo(0.075, -0.1);
    c.arc(0.0, -0.1, 0.075, 0, Math.PI);
    c.lineTo(-0.075, -0.4);
    c.arc(0.02, -0.4, 0.095, Math.PI, TAU);
    c.lineTo(0.115, -0.08);
  });
}

type Corner = 'coffee' | 'swarm' | 'love' | 'worker' | 'guard' | 'garden';
const CORNERS: readonly Corner[] = ['coffee', 'swarm', 'worker', 'love', 'guard', 'garden'];

// scheme-mode: semantic — a deep mix of bg and dark colours for the night, bright foregrounds for the notes
export const stickyNoteOffice: PatternGenerator = {
  name: 'sticky-note-office',
  displayName: 'Sticky Note Office',
  description:
    'At night the paper notes come off the office wall: they fold themselves into cranes, rabbits and fish, one is a boat in the coffee, a yellow swarm carries off the stapler, and one loves a paper clip.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const noteSize = getParam(options, paramDefs, 'noteSize');
    const folding = getParam(options, paramDefs, 'folding');
    const nightOffice = getParam(options, paramDefs, 'nightOffice');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52, 86);
    const [slideX, slideY, first, firstHue] = rolls(forkRand(rand), 4);
    const deskAt = forkPlaces(rand);
    const noteAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.009);

    const cold = single ? brights[0] : near(look, 222, 0.4);
    const notes = single ? [lerpColor(ink, pale, 0.92), lerpColor(ink, pale, 0.76), lerpColor(ink, pale, 0.62)] : [near(look, 48, 0.84), ...brights.map((color) => toned(look, color, 0.72))];
    const iron = lerpColor(ink, pale, 0.2);
    const office: Omit<Office, 'person'> = {
      wood: single ? lerpColor(ink, pale, 0.46) : near(look, 28, 0.46),
      iron,
      steel: lerpColor(ink, pale, 0.68),
      glow: single ? pale : near(look, 48, 0.9),
      red: single ? lerpColor(ink, pale, 0.56) : near(look, 4, 0.46),
      green: single ? lerpColor(ink, pale, 0.5) : near(look, 140, 0.44),
      colors: brights.map((color) => toned(look, color, 0.5)),
      notes,
      mark: (color) => distinct(color, [ink, pale], 120),
    };

    const [across, down] = [1.16, 1.5];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.3];
    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      /** The top of the desks */
      const desk = offY + row * down;
      const floor = desk + 0.4;
      const top = floor - down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = single ? brights[0] : brights[wrap(row + Math.floor(firstHue * 7), brights.length)];
      const wall = toned(look, lerpColor(cold, hue, 0.35), single ? (night ? 0.2 : 0.3) : 0.27);
      const shadow = withAlpha(ink, 0.32);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      pen.flat(wall, -halfX - 0.1, top, halfX * 2 + 0.2, down);
      pen.flat(lerpColor(wall, ink, 0.5), -halfX - 0.1, top - 0.01, halfX * 2 + 0.2, 0.035);

      // Pools of light behind the lamps
      for (let col = from; col <= to; col++) {
        const [cx, cy] = [shift + col * across - 0.2, desk - 0.3];
        const pool = ctx.createRadialGradient(cx, cy, 0, cx, cy, 0.62);
        pool.addColorStop(0, withAlpha(office.glow, 0.34));
        pool.addColorStop(1, withAlpha(office.glow, 0));
        pen.facet(pool, [cx - 0.62, top + 0.03], [cx + 0.62, top + 0.03], [cx + 0.62, desk], [cx - 0.62, desk]);
      }

      // Notes in a rough grid; some have left a pale place and fly away
      const step = 0.19 * noteSize;
      const lines = Math.max(2, Math.floor(0.62 / step));
      const flying: (() => void)[] = [];
      for (let i = Math.floor((-halfX - shift) / step) - 2; i * step + shift < halfX + 0.4; i++) for (let j = 0; j < lines; j++) {
        const [there, dx, dy, turn, tone, kind, leave, lift, fly, way] = rolls(noteAt(row, i, j), 10);
        const block = Math.floor(i / 6);
        const [gap] = rolls(noteAt(row, block, 77), 1);
        if (there < 0.08 || (wrap(i, 6) === 5 && gap < 0.7)) continue;
        const x = shift + (i + 0.5 + (dx - 0.5) * 0.16) * step;
        const y = top + 0.15 + (j + (dy - 0.5) * 0.14) * step * 1.05;
        const color = notes[wrap(Math.floor(tone * 3) + block * 2 + j, notes.length)];
        const size = step * 0.86;
        if (leave < folding * 0.7) {
          pen.at(x, y, size, (p) => p.flat(withAlpha(pale, 0.09), -0.5, -0.5, 1, 1), (turn - 0.5) * 0.24);
          if (fly < 0.62) flying.push(() => {
            const [fx, fy] = [x + (way - 0.5) * 0.24, y + 0.04 + lift * 0.3];
            pen.at(fx, Math.min(fy, desk - 0.6), size * (1.05 + way * 0.5), (p) => {
              p.disc(shadow, 0.08, 0.26, 0.34, 0.1);
              folded(p, Math.floor(kind * (FOLDS - 1)), color, ink);
            }, (turn - 0.5) * 0.9, way < 0.5);
          });
        } else pen.at(x, y, size, (p) => note(p, color, office.mark(color), Math.floor(kind * DOODLES), lift, shadow), (turn - 0.5) * 0.24);
      }
      // A band of floor and the desks
      pen.flat(lerpColor(wall, ink, 0.42), -halfX - 0.1, floor - 0.1, halfX * 2 + 0.2, 0.1);

      for (let col = from; col <= to; col++) {
        const own = deskAt(row, col);
        const [there, tint, mirror, plantRoll] = rolls(own, 4);
        const corner = CORNERS[wrap(col + row * 2 + Math.floor(first * CORNERS.length), CORNERS.length)];
        const flip = mirror < 0.5;
        pen.at(shift + col * across, desk, 1, (spot) => {
          const o: Office = {
            ...office,
            person: (x, y, size, pose, k, turned, extra, change) => {
              const wear = wearOf(look, deskAt(row, col, k), wall, brights.map((color) => toned(look, color, 0.6)));
              Object.assign(wear, { legs: 'trousers', sleeve: 0.95 }, change);
              spot.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, turned, 0.022);
            },
          };
          const color = office.colors[wrap(col + row, office.colors.length)];
          const busy = there < nightOffice;
          if (corner === 'worker' && busy) {
            // Fell asleep over the work
            spot.box(o.iron, -0.12, -0.18, 0.32, 0.5, 0.05);
            o.person(0.03, 0.42, 0.86, { hip: [-0.02, -0.3], neck: [0.03, -0.6], hands: [[-0.2, -0.5], [0.26, -0.49]], feet: [[-0.06, -0.03], [0.08, -0.03]], face: 0, mood: 'sleep', nod: 0.42 }, 3, false);
          }
          // Desk with drawers
          spot.box(o.wood, -0.52, 0, 1.0, 0.05, 0.008);
          spot.box(deep(look, o.wood, 0.25), -0.49, 0.05, 0.3, 0.33, 0.004);
          for (const y of [0.075, 0.18, 0.285]) {
            spot.box(deep(look, o.wood, 0.08), -0.47, y, 0.26, 0.085, 0.008);
            spot.box(o.steel, -0.37, y + 0.032, 0.06, 0.016, 0.006, 0.005);
          }
          spot.box(deep(look, o.wood, 0.25), 0.41, 0.05, 0.05, 0.33);
          spot.at(-0.37, 0, 1, (p) => deskLamp(p, o, color));
          if (!busy) {
            spot.at(0.08, 0, 1, (p) => screen(p, o, color));
            return;
          }
          if (corner === 'coffee') {
            spot.at(0.28, 0, 1.28, (p) => cup(p, light(look, color, 0.2), lerpColor(ink, o.wood, 0.4), () => p.at(-0.005, -0.21, 0.2, (q) => folded(q, 6, notes[0], ink), -0.08)));
            spot.at(-0.02, 0.02, 0.9, (p) => keyboard(p, o));
            for (const [x, y] of [[0.02, -0.17], [0.06, -0.28]]) spot.at(x, y, 0.13, (p) => folded(p, 0, notes[1 % notes.length], ink), 0.3);
          } else if (corner === 'swarm') {
            // The yellow swarm pulls on threads
            spot.at(0.05, 0.0, 0.8, (p) => keyboard(p, o));
            const [sx, sy] = [0.16, -0.24];
            for (const [x, y, k] of [[-0.22, -0.26, 1], [-0.06, -0.33, 0], [0.12, -0.3, 1], [0.26, -0.24, 0], [0.04, -0.2, 1]]) {
              spot.line(pale, 0.006, [sx + x * 0.5, sy], [sx + x, sy + y]);
              spot.at(sx + x, sy + y, 0.17 * noteSize, (p) => folded(p, k, notes[0], ink), x * 0.5, x < 0);
            }
            spot.at(sx, sy + 0.08, 0.62, (p) => stapler(p, o.red, o.steel), -0.1);
          } else if (corner === 'love') {
            spot.at(0.12, 0, 0.78, (p) => {
              paperClip(p, o.steel);
              for (const s of [-1, 1]) p.disc(ink, 0.02 + s * 0.035, -0.34, 0.014);
              p.arc(ink, 0.012, 0.02, -0.31, 0.03, 0.2, 2.9);
            }, 0.08);
            spot.at(0.32, -0.12, 0.2, (p) => {
              note(p, notes[2 % notes.length], office.mark(notes[2 % notes.length]), 0, 0.2, shadow);
              for (const s of [-1, 1]) p.line(ink, 0.04, [s * 0.18, 0.5], [s * 0.2, 0.62]);
            }, -0.1);
            for (const [x, y, r] of [[0.2, -0.36, 0.09], [0.29, -0.45, 0.13], [0.21, -0.55, 0.075]]) spot.at(x, y, r, (p) => p.at(0, 0, 1.6, (q) => doodle(q, 5, o.red)));
          } else if (corner === 'worker') {
            spot.at(0.36, 0, 0.9, (p) => cup(p, color, ink));
            for (const [x, y, k] of [[-0.03, -0.42, 0], [0.13, -0.1, 1]]) spot.at(x, y, 0.1, (p) => note(p, notes[k], office.mark(notes[k]), 0, 0, shadow), 0.2 - k * 0.5);
          } else if (corner === 'guard') {
            // Writes everything down, on another note
            spot.at(0.02, 0, 0.92, (p) => screen(p, o, color));
            const cap = toned(look, cold, single ? 0.5 : 0.42);
            o.person(0.5, 0.41, 0.8, { ...POSES.stand, hands: [[0.12, -0.57], [0.19, -0.55]], face: 1, nod: 0.18, feet: [[-0.06, -0.03], [0.07, -0.03]] }, 5, flip, {
              held: [(hand) => hand.at(0.03, -0.05, 0.13, (p) => note(p, notes[0], office.mark(notes[0]), 9, 0, withAlpha(ink, 0)), 0.2), (hand) => hand.line(o.red, 0.016, [0.015, 0.02], [-0.03, -0.09])],
            }, { hat: 'cap', hatColor: cap, top: cap, low: lerpColor(ink, pale, 0.3), cloth: 0 });
          } else {
            spot.at(0.26, 0, 1, (p) => plant(p, o, 0.34));
            // A folded rabbit waters it, a dog waits
            spot.at(0.02, -0.075, 0.24, (p) => folded(p, 3, notes[1 % notes.length], ink));
            spot.at(0.5, -0.09, 0.2, (p) => folded(p, 5, notes[2 % notes.length], ink));
          }
          if (corner === 'worker') return;
          // Below the desk
          if (plantRoll < 0.35) spot.at(0.12, 0.39, 0.62, (p) => plant(p, o, 0.36));
          else {
            spot.poly(o.steel, [[0.02, 0.2], [0.22, 0.2], [0.19, 0.39], [0.05, 0.39]]);
            for (const [x, k] of [[0.07, 0], [0.16, 1]]) spot.at(x, 0.175, 0.1, (p) => note(p, notes[wrap(k + col, notes.length)], ink, 6, 0.3, withAlpha(ink, 0)), 0.5 - k * 0.9);
          }
          if (tint < 0.4) spot.at(-0.08, -0.03, 0.17, (p) => folded(p, 4, notes[wrap(col, notes.length)], ink), 0.1);
        });
      }
      for (const fly of flying) fly();
    }
    ctx.restore();
  },
};
