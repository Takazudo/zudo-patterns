import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roomSize', label: 'Room Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'story', label: 'Story', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** Another head instead of the human one, with a radius of one */
  skull?: (pen: Pen) => void;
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
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}
/** Ways to stand and sit. Seats are as high as the hip. */
const STANCES = {
  sit: { hip: [-0.02, -0.02], neck: [0, -0.35], hands: [[0.16, -0.12], [0.2, -0.1]], feet: [[0.27, 0.22], [0.3, 0.24]] },
  sitUp: { hip: [0, -0.02], neck: [0, -0.35], hands: [[-0.09, -0.05], [0.09, -0.05]], feet: [[-0.1, 0.26], [0.1, 0.26]], face: 0 },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.26, -0.88], [0.28, -0.72]], feet: [[0.05, -0.1], [-0.02, 0]] },
} satisfies Record<string, Pose>;

// ── Animals dressed like people. The head has a radius of one. ─────────

type BeastKind = 'cat' | 'mouse' | 'hedgehog' | 'badger' | 'mole' | 'fox' | 'owl' | 'rabbit' | 'bear' | 'frog' | 'bat' | 'sheep';

interface Coat {
  base: string;
  /** Stripes, prickles, the back of the head */
  mark: string;
  belly: string;
  pink: string;
}

function coatOf(look: Look, kind: BeastKind): Coat {
  const { ink, pale, single } = look;
  const grey = (level: number) => lerpColor(ink, pale, level);
  const hue = (at: number, level: number, blend = 0) => (single ? grey(level) : lerpColor(near(look, at, level), grey(level), blend));
  const pink = single ? grey(0.5) : near(look, 6, 0.66);
  const coats: Record<BeastKind, readonly [string, string, string]> = {
    cat: [hue(30, 0.66), hue(18, 0.4), pale],
    mouse: [hue(30, 0.68, 0.62), hue(30, 0.5, 0.5), grey(0.94)],
    hedgehog: [lerpColor(hue(36, 0.8), pale, 0.4), hue(26, 0.36, 0.4), pale],
    badger: [grey(0.94), grey(0.16), grey(0.62)],
    mole: [hue(250, 0.4, 0.6), grey(0.2), hue(20, 0.7, 0.4)],
    fox: [hue(18, 0.56), hue(14, 0.32), pale],
    owl: [hue(28, 0.5, 0.25), hue(24, 0.32, 0.2), lerpColor(hue(40, 0.82), pale, 0.4)],
    rabbit: [hue(34, 0.78, 0.55), hue(30, 0.6, 0.4), pale],
    bear: [hue(24, 0.42, 0.25), hue(20, 0.26, 0.2), hue(34, 0.72, 0.2)],
    frog: [hue(125, 0.56), hue(140, 0.36), hue(80, 0.84)],
    bat: [hue(280, 0.36, 0.4), hue(280, 0.22, 0.3), hue(330, 0.6, 0.4)],
    sheep: [grey(0.4), pale, grey(0.5)],
  };
  const [base, mark, belly] = coats[kind];
  return { base, mark, belly, pink };
}

/** `turn` moves the face to one side, from -1 to 1. */
function beastHead(pen: Pen, kind: BeastKind, { base, mark, belly, pink }: Coat, turn = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const s = turn * 0.3;
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const eyeAt = (side: number): Dot => [s + side * 0.42, -0.06];
  const eyes = (behind: string, size = 0.13, lift = 0) => both((side) => {
    const [x, y] = eyeAt(side);
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'shut' || mood === 'sleep' || mood === 'laugh') {
      const up = mood === 'laugh';
      pen.arc(tone, 0.11, x, y + lift + (up ? 0.08 : -0.06), 0.17, up ? Math.PI + 0.2 : 0.2, up ? TAU - 0.2 : Math.PI - 0.2);
    } else {
      pen.disc(tone, x, y + lift, size, size * 1.25);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x + size * 0.3, y + lift - size * 0.45, size * 0.36);
    }
  });
  const mouth = (behind: string, y: number, w = 0.17) => {
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.form(tone, (c) => {
      c.moveTo(s * 1.3 - w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + 0.06, s * 1.3 + w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + w * 2.8, s * 1.3 - w * 1.2, y);
    }, 0);
    else both((side) => pen.arc(tone, 0.085, s * 1.3 + side * w * 0.8, y - 0.02, w * 0.8, 0.1, Math.PI - 0.1));
  };
  const nose = (color: string, y: number, r = 0.14) => pen.ball(color, s * 1.4, y, r, r * 0.76, 0, 0);
  const whiskers = (behind: string) => both((side) => {
    for (const k of [-0.1, 0.12]) pen.line(distinct(behind, [look.ink, look.pale], 90), 0.05, [s + side * 0.62, 0.42 + k * 0.6], [s + side * 1.22, 0.38 + k * 1.8]);
  });
  const skull = (color: string, rx = 1, ry = 0.94) => pen.blob(color, [[0, -ry], [rx * 0.76, -ry * 0.68], [rx, 0.1], [rx * 0.66, 0.78], [0, 0.98], [-rx * 0.66, 0.78], [-rx, 0.1], [-rx * 0.76, -ry * 0.68]]);
  if (kind === 'cat' || kind === 'fox') {
    const tall = kind === 'fox' ? 1.66 : 1.42;
    both((side) => {
      pen.blob(base, [[side * 0.94, -0.1], [side * 0.92, -tall * 0.8], [side * 0.8, -tall], [side * 0.5, -tall * 0.76], [side * 0.14, -0.7]]);
      pen.facet(kind === 'fox' ? mark : pink, [side * 0.82, -0.5], [side * 0.78, -tall + 0.24], [side * 0.36, -0.76]);
    });
    skull(base);
    if (kind === 'fox') both((side) => pen.blob(belly, [[s * 1.3, 0.34], [s + side * 0.5, 0.2], [side * 0.96, 0.24], [side * 0.62, 0.78], [s * 0.6, 0.95]], 0));
    else {
      for (const k of [-1, 0, 1]) pen.line(mark, 0.12, [s * 0.6 + k * 0.24, -0.84], [s * 0.8 + k * 0.17, -0.5]);
      both((side) => pen.line(mark, 0.12, [side * 0.92, 0.16], [side * 0.66, 0.2]));
      pen.disc(belly, s * 1.2, 0.5, 0.42, 0.32);
    }
    eyes(base);
    nose(kind === 'fox' ? look.ink : pink, 0.32, kind === 'fox' ? 0.17 : 0.12);
    mouth(belly, 0.5);
    if (kind === 'cat') whiskers(base);
  } else if (kind === 'mouse') {
    both((side) => {
      pen.ball(base, side * 0.86, -0.82, 0.62);
      pen.disc(pink, side * 0.86, -0.78, 0.38);
    });
    pen.blob(base, [[0, -0.86], [0.76, -0.56], [0.92, 0.1], [0.5 + s, 0.72], [s * 1.4, 0.98], [-0.5 + s, 0.72], [-0.92, 0.1], [-0.76, -0.56]]);
    pen.disc(belly, s * 1.3, 0.6, 0.36, 0.3);
    eyes(base);
    nose(pink, 0.44, 0.17);
    mouth(belly, 0.62, 0.13);
    whiskers(base);
  } else if (kind === 'hedgehog') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...polar(i % 2 ? 1.5 : 1.16, Math.PI * (0.78 + (i / 30) * 1.44), 0, 0));
      c.closePath();
    });
    both((side) => pen.ball(base, side * 0.74, -0.5, 0.24));
    pen.blob(base, [[0, -0.42], [0.5, -0.66], [0.88, -0.1], [0.72, 0.56], [s * 0.8, 0.96], [-0.72, 0.56], [-0.88, -0.1], [-0.5, -0.66]]);
    eyes(base);
    both((side) => pen.disc(pink, s + side * 0.56, 0.34, 0.15, 0.1));
    nose(look.ink, 0.38, 0.19);
    mouth(base, 0.6, 0.14);
  } else if (kind === 'badger') {
    both((side) => {
      pen.ball(mark, side * 0.78, -0.72, 0.32);
      pen.disc(belly, side * 0.78, -0.7, 0.15);
    });
    skull(base);
    both((side) => pen.blob(mark, [[side * 0.3 + s * 0.4, -0.92], [side * 0.72, -0.6], [side * 0.72 + s * 0.8, 0], [side * 0.3 + s * 1.2, 0.46], [side * 0.2 + s, -0.1]], 0));
    eyes(mark, 0.11);
    nose(look.ink, 0.5, 0.2);
    mouth(base, 0.68);
  } else if (kind === 'mole') {
    skull(base, 0.96);
    pen.blob(belly, [[s * 0.8 - 0.3, 0.06], [s * 0.8 + 0.3, 0.06], [s * 1.3 + 0.36, 0.5], [s * 1.2, 0.8], [s * 1.3 - 0.36, 0.5]]);
    pen.ball(pink, s * 1.8, 0.24, 0.3, 0.24);
    eyes(base, 0.09, -0.14);
    mouth(belly, 0.56, 0.12);
  } else if (kind === 'owl') {
    both((side) => pen.blob(base, [[side * 0.3, -0.8], [side * 0.86, -1.4], [side * 1, -0.3]]));
    skull(base, 1.04, 0.96);
    both((side) => pen.ball(belly, s + side * 0.42, -0.02, 0.47, 0.5, 0, 0.07));
    eyes(belly, 0.2);
    pen.poly(look.single ? look.pale : near(look, 42, 0.72), [[s * 1.3 - 0.17, 0.16], [s * 1.3 + 0.17, 0.16], [s * 1.4, 0.56]], 0.07);
    for (const k of [-0.36, 0, 0.36]) pen.arc(mark, 0.08, k + s * 0.5, 0.66, 0.14, 0.2, Math.PI - 0.2);
  } else if (kind === 'rabbit') {
    both((side) => {
      pen.limb(base, [[side * 0.36, -0.6], [side * 0.5, -1.4], [side * 0.66, -2.05]], [0.24, 0.32, 0.2]);
      pen.limb(pink, [[side * 0.4, -0.9], [side * 0.5, -1.4], [side * 0.63, -1.9]], [0.1, 0.15, 0.08], 0);
    });
    skull(base, 0.92);
    pen.disc(belly, s * 1.2, 0.5, 0.4, 0.3);
    eyes(base);
    nose(pink, 0.32, 0.13);
    mouth(belly, 0.48);
  } else if (kind === 'bear') {
    both((side) => {
      pen.ball(base, side * 0.76, -0.76, 0.38);
      pen.disc(belly, side * 0.76, -0.74, 0.2);
    });
    skull(base, 1.02);
    pen.ball(belly, s * 1.2, 0.42, 0.46, 0.36, 0, 0);
    eyes(base);
    nose(look.ink, 0.28, 0.18);
    mouth(belly, 0.5, 0.14);
  } else if (kind === 'frog') {
    both((side) => pen.ball(base, side * 0.56, -0.7, 0.4));
    pen.blob(base, [[0, -0.6], [0.7, -0.5], [1.18, 0.2], [0.7, 0.8], [0, 0.92], [-0.7, 0.8], [-1.18, 0.2], [-0.7, -0.5]]);
    both((side) => {
      const lid = mood === 'shut' || mood === 'sleep';
      pen.disc(lid ? mark : look.pale, side * 0.56 + s * 0.2, -0.72, 0.25);
      if (!lid) pen.disc(look.ink, side * 0.56 + s * 0.5, -0.72, 0.13);
    });
    if (mood === 'open' || mood === 'laugh') pen.form(distinct(base, [look.ink, look.pale], 90), (c) => {
      c.moveTo(-0.74, 0.16);
      c.quadraticCurveTo(0, 0.4, 0.74, 0.16);
      c.quadraticCurveTo(0, 1.16, -0.74, 0.16);
    }, 0);
    else pen.arc(distinct(base, [look.ink, look.pale], 90), 0.1, 0, -0.22, 0.8, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (kind === 'bat') {
    both((side) => {
      pen.blob(base, [[side * 0.2, -0.7], [side * 0.74, -1.56], [side * 1.16, -1.5], [side * 1.1, -0.5], [side * 0.8, 0]]);
      pen.blob(belly, [[side * 0.5, -0.7], [side * 0.82, -1.26], [side * 0.98, -1.2], [side * 0.88, -0.5]], 0);
    });
    skull(base, 0.92, 0.84);
    eyes(base);
    pen.ball(belly, s * 1.3, 0.34, 0.26, 0.2, 0, 0.06);
    mouth(base, 0.56, 0.16);
    if (mood !== 'shut' && mood !== 'sleep') both((side) => pen.facet(look.pale, [s * 1.3 + side * 0.08, 0.58], [s * 1.3 + side * 0.22, 0.58], [s * 1.3 + side * 0.15, 0.78]));
  } else {
    for (const side of [-1, 1]) pen.limb(base, [[side * 0.7, -0.1], [side * 1.4, 0.16]], [0.2, 0.17]);
    pen.blob(base, [[0, -0.7], [0.7, -0.4], [0.66, 0.4], [0.4 + s, 0.94], [-0.4 + s, 0.94], [-0.66, 0.4], [-0.7, -0.4]]);
    for (let i = 0; i < 7; i++) pen.ball(mark, ...polar(0.76, Math.PI * (1.02 + i * 0.16), 0, -0.3), 0.32);
    pen.disc(mark, 0, -0.7, 0.62, 0.4);
    eyes(base);
    nose(belly, 0.5, 0.16);
    mouth(base, 0.68, 0.14);
  }
}

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** Light around a lamp, in clear steps */
function halo(pen: Pen, color: string, x: number, y: number, r: number, strength = 0.2, steps = 3) {
  for (let k = 0; k < steps; k++) pen.disc(withAlpha(color, strength), x, y, r * (1 - k / (steps + 0.6)));
}

/** A line that rolls in on itself. It starts at (x, y) and first runs towards `angle`. */
function curl(x: number, y: number, r: number, angle: number, way: number, turns = 1.5): Dot[] {
  const [cx, cy] = polar(r, angle + (way * Math.PI) / 2, x, y);
  const steps = Math.ceil(turns * 9);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return polar(r * (1 - 0.8 * t), angle - (way * Math.PI) / 2 + way * t * turns * TAU, cx, cy);
  });
}

/** A small animal that sits upright, one unit tall with its feet on y = 0 */
function sittingBeast(pen: Pen, kind: BeastKind, mood: Mood = 'smile', turn = 0.5, extra?: (pen: Pen) => void) {
  const coat = coatOf(pen.look, kind);
  if (kind === 'cat' || kind === 'fox') pen.limb(kind === 'fox' ? coat.base : coat.mark, [[-0.2, -0.08], [-0.5, -0.06], [-0.62, -0.3], [-0.5, -0.5]], kind === 'fox' ? [0.08, 0.13, 0.14, 0.05] : [0.06, 0.07, 0.07, 0.05]);
  if (kind === 'mouse') pen.limb(coat.pink, [[-0.2, -0.04], [-0.5, -0.02], [-0.66, -0.2]], [0.035, 0.03, 0.015]);
  pen.blob(kind === 'hedgehog' ? coat.mark : coat.base, [[0, -0.66], [0.2, -0.5], [0.3, -0.16], [0.22, 0], [-0.22, 0], [-0.32, -0.18], [-0.2, -0.5]]);
  pen.disc(coat.belly, 0.05, -0.22, 0.15, 0.2);
  for (const side of [-1, 1]) pen.ball(coat.base, 0.06 + side * 0.13, -0.035, 0.1, 0.055);
  extra?.(pen);
  pen.at(0.02, -0.7, 0.26, (head) => beastHead(head, kind, coat, turn, mood), 0, false, 0.12);
}

// ── What the story is about. Every picture has a radius of about 0.5. ─────────

interface Tale {
  pen: Pen;
  look: Look;
  wall: string;
  line: string;
  /** Three flat colours on the wall */
  first: string;
  second: string;
  third: string;
}

const onion = (c: Ctx, x: number, y: number, w: number, h: number) => {
  c.moveTo(x - w * 0.42, y);
  c.bezierCurveTo(x - w * 0.86, y - h * 0.42, x - w * 0.2, y - h * 0.66, x, y - h);
  c.bezierCurveTo(x + w * 0.2, y - h * 0.66, x + w * 0.86, y - h * 0.42, x + w * 0.42, y);
  c.closePath();
};

const TALES: readonly ((tale: Tale) => void)[] = [
  // A ship that sails out of a vine
  ({ pen, first, second, third, wall, line }) => {
    for (const [i, x] of [-0.42, -0.16, 0.1, 0.36].entries()) pen.curve(i % 2 ? second : first, 0.034, curl(x - 0.12, 0.34, 0.08, 0.2, 1, 1.35));
    pen.line(line, 0.02, [-0.06, 0.1], [-0.06, -0.52]);
    pen.line(line, 0.018, [0.24, 0.1], [0.24, -0.34]);
    const sail = (x: number, y: number, s: number, color: string, mark: string) => {
      const shape = (c: Ctx) => {
        c.moveTo(x, y - s);
        c.bezierCurveTo(x + s * 0.7, y - s * 0.72, x + s * 0.74, y - s * 0.2, x + s * 0.5, y);
        c.quadraticCurveTo(x, y - s * 0.12, x - s * 0.3, y);
        c.quadraticCurveTo(x + s * 0.06, y - s * 0.5, x, y - s);
      };
      pen.form(color, shape);
      pen.clip(shape, () => {
        for (let k = 0; k < 4; k++) pen.curve(mark, 0.022, [[x - s * 0.4, y - s * (0.14 + k * 0.23)], [x + s * 0.2, y - s * (0.24 + k * 0.23)], [x + s * 0.8, y - s * (0.14 + k * 0.23)]]);
      });
    };
    sail(-0.06, 0.02, 0.5, first, second);
    sail(0.24, 0.04, 0.34, second, first);
    const hull = (c: Ctx) => {
      c.moveTo(-0.5, -0.06);
      c.quadraticCurveTo(-0.06, 0.16, 0.44, 0.02);
      c.quadraticCurveTo(0.56, -0.04, 0.56, -0.2);
      c.quadraticCurveTo(0.66, 0.2, 0.36, 0.34);
      c.lineTo(-0.26, 0.34);
      c.quadraticCurveTo(-0.46, 0.2, -0.5, -0.06);
    };
    pen.form(third, hull);
    pen.clip(hull, () => pen.curve(first, 0.03, [[-0.5, 0.1], [0, 0.24], [0.6, 0.1]]));
    for (let i = 0; i < 5; i++) pen.ball(i % 2 ? first : second, -0.26 + i * 0.13, 0.145 + Math.sin(i * 0.8) * 0.012, 0.042, 0.042, 0, 0.012);
    pen.curve(third, 0.04, curl(0.56, -0.18, 0.06, -1.6, -1, 1.2));
    pen.curve(third, 0.04, curl(-0.49, -0.06, 0.07, -1.9, 1, 1.2));
    pen.facet(second, [-0.06, -0.54], [-0.3, -0.48], [-0.06, -0.42]);
    pen.disc(wall, 0.02, -0.12, 0.03);
  },
  // A giant bird that carries the lamp
  ({ pen, first, second, third, line, look }) => {
    const wing = (side: number) => {
      const feathers = 6;
      for (let k = 0; k < feathers; k++) {
        const a = -2.75 + k * 0.27;
        const [x, y] = polar(0.5 - k * 0.035, a, 0, 0);
        pen.limb(k % 2 ? first : second, [[side * -0.05, -0.02], [side * -x * 0.6, y * 0.64 - 0.03], [side * -x, y - 0.02]], [0.045, 0.062, 0.03]);
      }
      pen.blob(third, [[side * 0.02, -0.12], [side * 0.22, -0.26], [side * 0.34, -0.2], [side * 0.22, -0.02], [side * 0.06, 0.06]]);
      for (const [x, y] of [[0.14, -0.12], [0.23, -0.17]]) pen.disc(first, side * x, y, 0.024);
    };
    wing(-1);
    wing(1);
    for (const k of [-1, 0, 1]) {
      pen.limb(k ? second : first, [[0, 0.1], [-0.1 + k * 0.05, 0.28], [-0.2 + k * 0.12, 0.44]], [0.04, 0.03, 0.02]);
      pen.ball(third, -0.2 + k * 0.12, 0.45, 0.04, 0.05, 0, 0.012);
    }
    pen.blob(first, [[0.02, -0.26], [0.1, -0.1], [0.1, 0.1], [0, 0.2], [-0.1, 0.08], [-0.09, -0.1]]);
    for (const y of [-0.06, 0.03, 0.12]) pen.curve(second, 0.018, [[-0.07, y - 0.02], [0, y + 0.02], [0.07, y - 0.02]]);
    pen.ball(first, 0.04, -0.33, 0.1, 0.09);
    pen.poly(third, [[0.12, -0.38], [0.27, -0.29], [0.12, -0.28]]);
    pen.disc(line, 0.07, -0.345, 0.02);
    for (const k of [0, 1, 2]) {
      pen.curve(second, 0.018, [[0, -0.41], [-0.04 - k * 0.04, -0.48], [-0.1 - k * 0.05, -0.5 + k * 0.03]]);
      pen.disc(third, -0.1 - k * 0.05, -0.5 + k * 0.03, 0.02);
    }
    // The lamp
    for (const x of [0.1, 0.22]) pen.line(second, 0.014, [x * 0.5 + 0.04, 0.12], [x, 0.3]);
    const light = lerpColor(look.pale, second, 0.2);
    halo(pen, light, 0.16, 0.37, 0.2, 0.14);
    pen.form(light, (c) => {
      c.moveTo(0.09, 0.28);
      c.quadraticCurveTo(0.12, 0.34, 0.08, 0.38);
      c.quadraticCurveTo(0.08, 0.47, 0.16, 0.48);
      c.quadraticCurveTo(0.24, 0.47, 0.24, 0.38);
      c.quadraticCurveTo(0.2, 0.34, 0.23, 0.28);
      c.closePath();
    });
    pen.line(third, 0.022, [0.095, 0.37], [0.225, 0.37]);
  },
  // A palace on a leaf
  ({ pen, first, second, third, line }) => {
    pen.blob(third, [[-0.56, 0.22], [-0.2, 0.18], [0.3, 0.18], [0.6, 0.1], [0.44, 0.36], [0, 0.46], [-0.4, 0.38]]);
    pen.curve(first, 0.02, [[-0.44, 0.26], [0, 0.32], [0.46, 0.2]]);
    const tower = (x: number, w: number, h: number, color: string, dome: string) => {
      pen.box(color, x - w / 2, 0.22 - h, w, h);
      pen.form(dome, (c) => onion(c, x, 0.22 - h, w * 1.02, w * 1.15));
      pen.line(first, 0.014, [x, 0.22 - h - w * 1.1], [x, 0.22 - h - w * 1.1 - 0.07]);
      pen.disc(first, x, 0.22 - h - w * 1.1 - 0.075, 0.016);
      pen.box(line, x - w * 0.2, 0.22 - h + w * 0.24, w * 0.4, Math.min(h * 0.3, w * 0.6), [w * 0.2, w * 0.2, 0, 0], 0);
    };
    tower(-0.38, 0.13, 0.42, first, third);
    tower(0.38, 0.13, 0.42, first, third);
    tower(-0.2, 0.19, 0.3, second, first);
    tower(0.2, 0.19, 0.3, second, first);
    tower(0, 0.27, 0.44, first, second);
    for (let k = 0; k < 7; k++) pen.disc(k % 2 ? second : third, -0.27 + k * 0.09, 0.19, 0.022);
  },
  // A fish with a garden on its back
  ({ pen, first, second, third, line, wall }) => {
    for (const [x, tall] of [[-0.14, 0.2], [0.02, 0.28], [0.17, 0.2]]) {
      pen.line(third, 0.022, [x, -0.14], [x, -0.18 - tall]);
      pen.blob(x > 0.1 || x < 0 ? second : first, [[x, -0.24 - tall], [x + 0.08, -0.12 - tall], [x + 0.05, -0.02 - tall], [x - 0.05, -0.02 - tall], [x - 0.08, -0.12 - tall]]);
    }
    pen.blob(second, [[-0.34, 0.06], [-0.56, -0.2], [-0.62, 0.04], [-0.54, 0.12], [-0.64, 0.32], [-0.4, 0.24]]);
    const body: readonly Dot[] = [[0.52, 0.08], [0.36, -0.14], [0.02, -0.24], [-0.26, -0.1], [-0.4, 0.1], [-0.2, 0.28], [0.1, 0.36], [0.4, 0.26]];
    pen.blob(first, body);
    pen.clip((c) => traceSmooth(c, body), () => {
      for (let i = 0; i < 6; i++) for (let j = 0; j < 5; j++) pen.arc(second, 0.018, -0.34 + i * 0.1 + (j % 2) * 0.05, -0.14 + j * 0.1, 0.052, -1.2, 1.2);
      pen.disc(first, 0.46, 0.08, 0.22, 0.34);
    });
    pen.arc(third, 0.026, 0.27, 0.08, 0.19, -1.1, 1.1);
    pen.disc(line, 0.38, 0.02, 0.034);
    pen.disc(wall, 0.388, 0.012, 0.012);
    pen.arc(line, 0.018, 0.44, 0.1, 0.07, 0.5, 2);
    pen.blob(third, [[0.12, 0.2], [0.2, 0.42], [0, 0.46], [-0.02, 0.26]]);
  },
  // A horse with a mane of vines
  ({ pen, first, second, third, line }) => {
    for (const [a, b, d] of [[[-0.2, 0.08], [-0.4, 0.16], [-0.5, 0.34]], [[0.2, 0.06], [0.4, 0.1], [0.46, 0.26]]] as const) pen.limb(second, [a, b, d], [0.07, 0.04, 0.026]);
    for (let k = 0; k < 3; k++) pen.curve(k % 2 ? first : third, 0.034, curl(-0.26, -0.06 + k * 0.03, 0.1 + k * 0.025, Math.PI + 0.3 - k * 0.4, k % 2 ? 1 : -1, 1.1));
    pen.limb(first, [[-0.2, 0.02], [0.02, 0.04], [0.2, -0.02]], [0.13, 0.11, 0.13]);
    for (const [a, b, d] of [[[-0.2, 0.08], [-0.22, 0.26], [-0.34, 0.4]], [[0.2, 0.06], [0.3, 0.22], [0.2, 0.36]]] as const) {
      pen.limb(first, [a, b, d], [0.08, 0.042, 0.028]);
      pen.ball(third, d[0], d[1], 0.034, 0.03, 0, 0.01);
    }
    pen.limb(first, [[0.2, -0.04], [0.3, -0.22], [0.34, -0.36]], [0.11, 0.075, 0.06]);
    pen.limb(first, [[0.34, -0.37], [0.5, -0.24]], [0.066, 0.036]);
    pen.poly(first, [[0.3, -0.4], [0.3, -0.52], [0.38, -0.42]]);
    pen.disc(line, 0.4, -0.35, 0.017);
    for (let k = 0; k < 4; k++) pen.curve(k % 2 ? second : third, 0.03, curl(0.27 - k * 0.03, -0.4 + k * 0.1, 0.07, Math.PI + 0.4, -1, 1.2));
    const cloth: readonly Dot[] = [[-0.12, -0.1], [0.08, -0.09], [0.1, 0.1], [0, 0.16], [-0.12, 0.12]];
    pen.blob(third, cloth);
    pen.disc(second, -0.01, 0.02, 0.05);
    pen.disc(first, -0.01, 0.02, 0.022);
  },
  // A sea serpent that breathes flowers
  ({ pen, first, second, third, line }) => {
    const spine: readonly Dot[] = [[-0.56, 0.3], [-0.42, -0.08], [-0.22, 0.12], [-0.06, 0.34], [0.12, 0.02], [0.18, -0.3], [0.34, -0.3]];
    pen.limb(first, spine, [0.02, 0.05, 0.075, 0.085, 0.085, 0.075, 0.07]);
    for (const [x, y, a] of [[-0.44, -0.12, -1.6], [-0.28, 0, -0.5], [-0.12, 0.2, -0.6], [0.0, 0.06, -2.5], [0.05, -0.12, -2.8]] as const) pen.facet(third, polar(0.05, a - 1.2, x, y), polar(0.1, a, x, y), polar(0.05, a + 1.2, x, y));
    for (const [x, y] of [[-0.2, 0.14], [-0.08, 0.32], [0.06, 0.18], [0.13, -0.02], [0.16, -0.2]]) pen.disc(second, x, y, 0.026);
    pen.blob(first, [[0.22, -0.4], [0.36, -0.42], [0.5, -0.32], [0.48, -0.24], [0.34, -0.2], [0.22, -0.24]]);
    pen.disc(line, 0.34, -0.34, 0.02);
    for (const k of [0, 1, 2]) pen.limb(third, [[0.22, -0.34 + k * 0.04], [0.1, -0.42 + k * 0.1]], [0.03, 0.01]);
    for (const [x, y, r] of [[0.58, -0.22, 0.05], [0.64, -0.36, 0.036], [0.6, -0.08, 0.036]]) {
      for (let k = 0; k < 5; k++) pen.disc(second, ...polar(r, k * 1.257, x, y), r * 0.6);
      pen.disc(third, x, y, r * 0.5);
    }
  },
];

/** A bold stem with rolled side shoots and leaves. `grown` is how far it has come. */
function vine({ pen, first, second, third }: Tale, points: readonly Dot[], shoots: readonly number[], grown: number) {
  const spots = sampleLimb(points, [0.026, 0.024, 0.02, 0.016], 8);
  const end = Math.max(8, Math.floor((spots.length - 1) * grown));
  for (const [i, share] of shoots.entries()) {
    const at = Math.floor(share * (spots.length - 2));
    if (at >= end) continue;
    const [a, b] = [spots[at], spots[at + 1]];
    const heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const way = i % 2 ? 1 : -1;
    const r = 0.085 + (i % 3) * 0.022;
    const roll = curl(a[0], a[1], r, heading + way * 0.25, way, 1.4);
    pen.curve(first, 0.026, roll);
    const [hx, hy] = roll[roll.length - 1];
    pen.disc(third, hx, hy, r * 0.36);
    pen.disc(second, hx, hy, r * 0.16);
    // Split leaves on the outside of the roll
    for (const [k, long] of [[2, 0.1], [5, 0.075]] as const) {
      const p = roll[Math.min(k, roll.length - 1)];
      const out = Math.atan2(p[1] - hy, p[0] - hx);
      const tip = polar(long, out + way * 0.6, ...p);
      pen.form(k === 2 ? second : third, (c) => {
        c.moveTo(...p);
        c.quadraticCurveTo(...polar(long * 0.7, out - way * 0.2, ...p), ...tip);
        c.quadraticCurveTo(...polar(long * 0.5, out + way * 1.4, ...p), ...p);
      }, 0.008);
    }
  }
  pen.stroke(first, 0.036, (c) => {
    for (const [x, y] of spots.slice(0, end + 1)) c.lineTo(x, y);
  });
  const tip = spots[end];
  pen.ball(second, tip[0], tip[1], 0.032, 0.032, 0, 0.01);
}

// ── The coffee house ─────────

/** Stars with eight points between crosses */
function starTiles(pen: Pen, ground: string, star: string, dot: string, x0: number, x1: number, y0: number, y1: number, step: number) {
  pen.flat(ground, x0, y0, x1 - x0, y1 - y0);
  const rows = Math.round((y1 - y0) / step);
  const from = Math.floor(x0 / step);
  pen.clip((c) => c.rect(x0, y0, x1 - x0, y1 - y0), () => {
    pen.form(star, (c) => {
      for (let j = 0; j < rows; j++) for (let i = from; i * step < x1; i++) {
        const [x, y] = [(i + 0.5) * step, y0 + (j + 0.5) * step];
        for (let k = 0; k < 16; k++) {
          const p = polar(step * (k % 2 ? 0.37 : 0.49), (k * Math.PI) / 8, x, y);
          if (k) c.lineTo(...p);
          else c.moveTo(...p);
        }
        c.closePath();
      }
    }, 0);
    if (step * pen.pixel > 9) pen.form(dot, (c) => {
      for (let j = 0; j < rows; j++) for (let i = from; i * step < x1; i++) {
        const [x, y] = [(i + 0.5) * step, y0 + (j + 0.5) * step];
        c.moveTo(x + step * 0.17, y);
        c.arc(x, y, step * 0.17, 0, TAU);
      }
    }, 0);
  });
}

function brassTray(pen: Pen, brass: string, cup: string, line: string, x: number, y: number, own: number) {
  const dark = lerpColor(brass, line, 0.4);
  for (const side of [-1, 1]) pen.line(dark, 0.018, [x + side * 0.05, y - 0.09], [x - side * 0.06, y]);
  pen.ball(brass, x, y - 0.1, 0.13, 0.026);
  pen.disc(lerpColor(brass, cup, 0.4), x, y - 0.104, 0.1, 0.014);
  if (own < 0.7) {
    // A coffee pot with a long beak
    pen.form(brass, (c) => {
      c.moveTo(x - 0.05, y - 0.11);
      c.quadraticCurveTo(x - 0.065, y - 0.17, x - 0.03, y - 0.2);
      c.lineTo(x - 0.035, y - 0.235);
      c.lineTo(x + 0.02, y - 0.235);
      c.quadraticCurveTo(x + 0.01, y - 0.21, x + 0.035, y - 0.19);
      c.quadraticCurveTo(x + 0.07, y - 0.2, x + 0.08, y - 0.225);
      c.quadraticCurveTo(x + 0.075, y - 0.16, x + 0.04, y - 0.15);
      c.lineTo(x + 0.035, y - 0.11);
      c.closePath();
    });
    pen.poly(dark, [[x - 0.035, y - 0.235], [x - 0.008, y - 0.29], [x + 0.02, y - 0.235]]);
    pen.arc(dark, 0.013, x - 0.055, y - 0.175, 0.035, 1.7, 4.6);
  } else for (const k of [-0.05, 0.01]) pen.box(cup, x + k, y - 0.145, 0.036, 0.034, [0, 0, 0.015, 0.015], 0.008);
  pen.box(cup, x + 0.065, y - 0.143, 0.034, 0.032, [0, 0, 0.015, 0.015], 0.008);
}

const TELLING: readonly Pose[] = [
  { ...STANCES.sit, hands: [[0.24, -0.62], [0.3, -0.44]], arms: [-1, -1], mood: 'open' },
  { ...STANCES.sit, hands: [[-0.22, -0.6], [0.28, -0.62]], arms: [1, -1], mood: 'laugh' },
  { ...STANCES.sit, hands: [[0.12, -0.7], [0.32, -0.34]], arms: [-1, -1], mood: 'open' },
];
const LISTENING: readonly Pose[] = [
  { ...STANCES.sit, hands: [[0.12, -0.28], [0.1, -0.44]], arms: [1, 1], mood: 'open' },
  { ...STANCES.sit, hands: [[0.16, -0.12], [0.2, -0.1]], mood: 'smile' },
  { ...STANCES.sit, neck: [0.05, -0.34], hands: [[0.2, -0.3], [0.17, -0.42]], arms: [1, 1], mood: 'smile' },
  { ...STANCES.sitUp, hands: [[-0.1, -0.18], [0.13, -0.22]], mood: 'laugh' },
  { ...STANCES.sit, hands: [[0.24, -0.3], [0.27, -0.26]], mood: 'open' },
];

// scheme-mode: semantic
export const coffeeHouseStorytellers: PatternGenerator = {
  name: 'coffee-house-storytellers',
  displayName: 'Coffee House Storytellers',
  description:
    'In an old coffee house stories grow as bold vines over the walls: ships, palaces, a serpent and a giant bird that carries the lamp. Listeners forget their cups, a cat has heard it all before and a boy has walked into the picture.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const roomSize = getParam(options, paramDefs, 'roomSize');
    const story = getParam(options, paramDefs, 'story');
    const guests = getParam(options, paramDefs, 'guests');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.49 * roomSize, 118, 0.012);
    const { ink, pale, single } = look;
    const [slideX, slideY, firstHue, firstTale, taleStep] = rolls(forkRand(rand), 5);
    const roomAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    const line = ink;
    const brass = single ? lerpColor(ink, pale, 0.74) : near(look, 42, 0.68);
    const cream = lerpColor(pale, brass, single ? 0.06 : 0.12);
    const wood = single ? lerpColor(ink, pale, 0.24) : lerpColor(near(look, 20, 0.3), ink, 0.2);
    const [wide, high] = [1.96, 1.3];
    const [offX, offY] = [(slideX - 0.5) * wide, 0.52 + (slideY - 0.5) * 0.3];
    const stride = pick([1, 5], taleStep);
    const deepHues = colors.map((color) => toned(look, color, single ? 0.2 : 0.27));

    for (let row = Math.floor((-halfY - offY) / high); row <= Math.ceil((halfY - offY) / high); row++) {
      const floor = offY + row * high;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      for (let col = Math.floor((-halfX - shift) / wide - 0.5); col * wide + shift - wide / 2 < halfX; col++) {
        const own = rolls(roomAt(row, col), 16);
        const mirror = own[0] < 0.4;
        const serial = col + row * 3 + Math.floor(firstHue * 11);
        const wall = deepHues[wrap(serial, deepHues.length)];
        const bright = (k: number, level: number) => toned(look, colors[wrap(serial + k, colors.length)], level);
        const tale = (p: Pen): Tale => ({ pen: p, look, wall, line: lerpColor(line, wall, 0.12), first: cream, second: distinct(wall, [brass, cream], 90), third: distinct(wall, [bright(2, single ? 0.5 : 0.56), bright(3, 0.6), brass, cream], 95) });
        pen.at(shift + col * wide, floor, 1, (room) => {
          const { pixel } = room;
          const [left, right] = [-wide / 2, wide / 2];
          room.flat(wall, left - 0.01, -high, wide + 0.02, high);
          // A quiet woven ground behind the story
          room.form(lerpColor(wall, pale, 0.07), (c) => {
            for (let j = 0; j < 8; j++) for (let i = 0; i < 14; i++) {
              const [x, y] = [left + (i + (j % 2) * 0.5 + 0.25) * 0.145, -high + 0.06 + j * 0.115];
              c.moveTo(x, y - 0.028);
              c.lineTo(x + 0.018, y);
              c.lineTo(x, y + 0.028);
              c.lineTo(x - 0.018, y);
              c.closePath();
            }
          }, 0);
          const tile = bright(1, single ? 0.34 : 0.38);
          starTiles(room, tile, lerpColor(tile, cream, single ? 0.24 : 0.34), lerpColor(tile, wall, 0.6), left, right, -0.42, -0.12, 0.1);
          room.flat(brass, left, -0.445, wide, 0.028);
          room.flat(brass, left, -0.125, wide, 0.02);

          // The bench along the wall, and the raised seat of the teller
          const cushion = bright(2, single ? 0.62 : 0.5);
          room.box(wood, -0.46, -0.15, 1.4, 0.13, 0.01);
          room.box(cushion, -0.47, -0.185, 1.42, 0.05, 0.02);
          for (let i = 0; i < 12; i++) room.facet(brass, [-0.42 + i * 0.118, -0.17], [-0.385 + i * 0.118, -0.145], [-0.42 + i * 0.118, -0.12], [-0.455 + i * 0.118, -0.145]);
          room.box(wood, -0.86, -0.27, 0.3, 0.25, 0.01);
          room.box(bright(3, single ? 0.7 : 0.54), -0.88, -0.31, 0.34, 0.055, 0.02);
          room.box(wood, -0.885, -0.62, 0.05, 0.6, [0.02, 0.02, 0, 0]);
          for (const y of [-0.21, -0.12]) room.box(brass, -0.8, y, 0.18, 0.026, 0.01, 0.006);

          // The story grows out of the mouth and over the wall
          const first = Math.floor(firstTale * 6) + serial * stride;
          const main = TALES[wrap(first, TALES.length)];
          const other = TALES[wrap(first + 2 + (own[1] < 0.5 ? 1 : 0), TALES.length)];
          const base = tale(room);
          const lift = (own[2] - 0.5) * 0.06;
          vine(base, [[-0.5, -0.66], [-0.47, -0.96], [-0.2, -1.06 + lift], [-0.12, -0.72], [0.1, -0.52], [0.4, -0.58 + lift], [0.5, -0.92], [0.72, -1.06], [0.86, -0.84]], [0.1, 0.24, 0.42, 0.56, 0.66, 0.78, 0.9], 0.42 + story * 0.58);
          const biggest = 0.4 + story * 0.3;
          room.at(0.13, -0.83 + lift, biggest, (p) => main(tale(p)), (own[3] - 0.5) * 0.12, false, 0.022);
          if (own[4] < story * 1.05) room.at(0.66, -0.74 - lift, 0.24 + story * 0.2, (p) => other(tale(p)), (own[5] - 0.5) * 0.16, own[6] < 0.4, 0.026);

          // The arch around it, with its two stones in turn, and a hanging lamp
          const stone = bright(5, single ? 0.8 : 0.72);
          const spring = -0.86;
          const lobes = 9;
          const lobe = (k: number): [number, number] => {
            const a = Math.PI + (k / lobes) * Math.PI;
            return [Math.cos(a) * (wide / 2 - 0.09), spring + Math.sin(a) * 0.36];
          };
          room.form(stone, (c) => {
            for (const [x, y] of [[left - 0.02, -0.44], [left - 0.02, -high - 0.02], [right + 0.02, -high - 0.02], [right + 0.02, -0.44], [right - 0.09, -0.44]]) c.lineTo(x, y);
            for (let k = lobes; k > 0; k--) {
              const [a, b] = [lobe(k), lobe(k - 1)];
              c.lineTo(...a);
              const [mx, my] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
              const out = Math.atan2(my - spring, mx * 0.55);
              c.quadraticCurveTo(...polar(0.1, out, mx, my), ...b);
            }
            c.lineTo(left + 0.09, -0.44);
            c.closePath();
          }, 0.012, line);
          for (let k = 0; k < lobes; k++) {
            const a = Math.PI + ((k + 0.5) / lobes) * Math.PI;
            const [x, y] = [Math.cos(a) * (wide / 2 + 0.02), spring + Math.sin(a) * 0.475];
            if (y < -high + 0.03 || Math.abs(x) > right - 0.05) continue;
            room.ball(k % 2 ? bright(1, 0.5) : distinct(stone, [brass, wall], 70), x, y, 0.034, 0.034, 0, 0.008);
          }
          for (const side of [-1, 1]) {
            for (const [dx, dy, r] of [[0.1, 0.12, 0.066], [0.22, 0.07, 0.036], [0.075, 0.25, 0.036]]) {
              const [x, y] = [side * (right - dx), -high + dy];
              for (let k = 0; k < 6; k++) room.disc(bright(1, 0.46), ...polar(r * 0.62, k * 1.047, x, y), r * 0.42);
              room.disc(cream, x, y, r * 0.36);
            }
          }
          if (pixel > 40) {
            const [x, up] = [-0.68, 0.1];
            room.line(line, 0.008, [x, -high + up - 0.01], [x, -high + up + 0.16]);
            halo(room, cream, x, -high + up + 0.21, 0.13, 0.13);
            room.form(cream, (c) => {
              c.moveTo(x - 0.035, -high + up + 0.15);
              c.quadraticCurveTo(x - 0.02, -high + up + 0.185, x - 0.045, -high + up + 0.21);
              c.quadraticCurveTo(x - 0.04, -high + up + 0.265, x, -high + up + 0.265);
              c.quadraticCurveTo(x + 0.04, -high + up + 0.265, x + 0.045, -high + up + 0.21);
              c.quadraticCurveTo(x + 0.02, -high + up + 0.185, x + 0.035, -high + up + 0.15);
              c.closePath();
            });
            room.line(bright(1, 0.5), 0.014, [x - 0.036, -high + up + 0.205], [x + 0.036, -high + up + 0.205]);
          }

          const people = colors.map((color) => toned(look, color, single ? 0.5 : 0.54));
          const dress = (k: number, behind: string) => {
            const stream = guestAt(row, col, k);
            const [hat, hue] = rolls(stream, 2);
            const wear = wearOf(look, stream, behind, people);
            wear.hat = pick(['none', 'turban', 'veil', 'scarf', 'none', 'band', 'cap', 'none'] as const, hat);
            if (wear.hat === 'cap') wear.style = 0;
            if (wear.hat === 'veil' || wear.hat === 'scarf') wear.style = 1;
            wear.hatColor = distinct(wear.hair, [people[Math.floor(hue * people.length)], cream, brass], 90);
            if (hue > 0.55) wear.legs = 'skirt';
            return wear;
          };
          // Someone small walks right into the picture
          if (own[7] < 0.45) {
            const boy = { ...dress(40, wall), child: true, hat: 'none' as const, legs: 'shorts' as const, style: 0, hair: look.hairs[0] };
            room.at(-0.33, -0.8 + lift, 0.25, (p) => drawPerson(p, boy, STANCES.climb), -0.1, false, 0.05);
          }

          room.at(-0.72, -0.31, 0.56, (p) => drawPerson(p, dress(0, wall), pick(TELLING, own[8])), 0, false, 0.04);
          for (let k = 0; k < 5; k++) {
            const seat = rolls(roomAt(row, col, k + 1), 4);
            const x = -0.31 + k * 0.263 + (seat[0] - 0.5) * 0.05;
            const small = seat[1] < 0.3;
            if (seat[2] < guests) room.at(x, small ? -0.18 : -0.185, small ? 0.335 : 0.415, (p) => drawPerson(p, { ...dress(k + 1, tile), child: small }, pick(LISTENING, seat[3]), {
              held: seat[3] > 0.8 || seat[3] < 0.2 ? [null, (q) => q.box(cream, -0.03, -0.09, 0.085, 0.08, [0, 0, 0.035, 0.035], 0.02)] : undefined,
            }), 0, pick(LISTENING, seat[3]).face !== 0, 0.045);
          }

          // Floor with a carpet, brass tables and the cat
          room.flat(lerpColor(wood, pale, 0.12), left - 0.01, -0.02, wide + 0.02, 0.03);
          const rug = bright(4, single ? 0.44 : 0.4);
          room.flat(rug, left - 0.01, 0, wide + 0.02, 0.14);
          for (const y of [0.018, 0.108]) room.flat(cream, left, y, wide, 0.012);
          for (let i = 0; i < 14; i++) room.poly(i % 2 ? brass : cream, [[left + (i + 0.5) * 0.14, 0.036], [left + (i + 0.5) * 0.14 + 0.05, 0.069], [left + (i + 0.5) * 0.14, 0.102], [left + (i + 0.5) * 0.14 - 0.05, 0.069]], 0);
          const tray = 0.1 + own[9] * 0.2;
          brassTray(room, brass, cream, line, -0.12, 0.05, own[10]);
          brassTray(room, brass, cream, line, tray + 0.4, 0.06, own[11]);
          if (own[12] < 0.75) room.at(-0.46, 0.05, 0.22, (p) => sittingBeast(p, 'cat', own[12] < 0.4 ? 'sleep' : 'smile', 0.4), 0, own[13] < 0.5, 0.05);

        }, 0, mirror);
      }
      // Columns between the rooms stand on the carpet
      for (let col = Math.floor((-halfX - shift) / wide) - 1; (col + 0.5) * wide + shift < halfX + 0.2; col++) {
        const x = shift + (col + 0.5) * wide;
        const tint = toned(look, colors[wrap(col + row * 2, colors.length)], single ? 0.66 : 0.5);
        const shaft = (c: Ctx) => c.rect(x - 0.075, floor - 0.86, 0.15, 0.84);
        pen.form(cream, shaft);
        pen.clip(shaft, () => {
          for (let k = -1; k < 8; k++) pen.poly(tint, [[x - 0.08, floor - 0.8 + k * 0.13], [x + 0.08, floor - 0.86 + k * 0.13], [x + 0.08, floor - 0.8 + k * 0.13], [x - 0.08, floor - 0.74 + k * 0.13]], 0);
        });
        pen.poly(brass, [[x - 0.08, floor - 0.84], [x + 0.08, floor - 0.84], [x + 0.125, floor - 0.94], [x - 0.125, floor - 0.94]]);
        pen.box(brass, x - 0.11, floor - 0.05, 0.22, 0.09, 0.01);
      }
    }
    ctx.restore();
  },
};
