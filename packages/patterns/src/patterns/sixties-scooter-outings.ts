import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'scooterSize', label: 'Scooter Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'riders', label: 'Riders and Friends', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'road', label: 'Road Bends', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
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
  /** Another head instead of a human one, with a radius of one */
  skull?: (pen: Pen) => void;
  /** Size of that head */
  skullSize?: number;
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
  const size = extra.skullSize ?? (wear.child ? 0.128 : 0.106);
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Woven, printed and painted patterns. The caller clips them to a shape. ─────────

type Motif = (c: Ctx, x: number, y: number, r: number, i: number, j: number) => void;
const rhomb: Motif = (c, x, y, r) => {
  c.moveTo(x, y - r);
  c.lineTo(x + r * 0.8, y);
  c.lineTo(x, y + r);
  c.lineTo(x - r * 0.8, y);
  c.closePath();
};
const spot: Motif = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};
const MOTIFS: Record<string, Motif> = {
  dots: (c, x, y, r) => spot(c, x, y, r * 0.62, 0, 0),
  diamonds: rhomb,
  checks: (c, x, y, r, i, j) => {
    if (wrap(i + j, 2) === 0) c.rect(x - r, y - r, r * 2, r * 2);
  },
  triangles: (c, x, y, r) => {
    c.moveTo(x, y - r * 0.8);
    c.lineTo(x + r * 0.86, y + r * 0.72);
    c.lineTo(x - r * 0.86, y + r * 0.72);
    c.closePath();
  },
  stars: (c, x, y, r) => {
    for (let k = 0; k < 16; k++) {
      const [a, q] = [(k / 16) * TAU - Math.PI / 2, k % 2 ? r * 0.44 : r * 0.96];
      if (k) c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
      else c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    c.closePath();
  },
  flowers: (c, x, y, r) => {
    for (let k = 0; k < 5; k++) spot(c, x + Math.cos((k / 5) * TAU - 1.57) * r * 0.56, y + Math.sin((k / 5) * TAU - 1.57) * r * 0.56, r * 0.36, 0, 0);
  },
  hearts: (c, x, y, r) => {
    c.moveTo(x, y + r * 0.8);
    c.bezierCurveTo(x - r * 1.5, y - r * 0.3, x - r * 0.6, y - r * 1.1, x, y - r * 0.35);
    c.bezierCurveTo(x + r * 0.6, y - r * 1.1, x + r * 1.5, y - r * 0.3, x, y + r * 0.8);
  },
  leaves: (c, x, y, r, i) => {
    const s = wrap(i, 2) ? 1 : -1;
    c.moveTo(x - r * 0.7 * s, y + r * 0.8);
    c.quadraticCurveTo(x - r * 0.9 * s, y - r * 0.6, x + r * 0.7 * s, y - r * 0.8);
    c.quadraticCurveTo(x + r * 0.9 * s, y + r * 0.6, x - r * 0.7 * s, y + r * 0.8);
  },
};
const WEAVES = ['bands', 'dots', 'zigzag', 'diamonds', 'stripes', 'checks', 'waves', 'stars', 'scales', 'triangles', 'slant', 'flowers', 'tartan', 'rings', 'nordic', 'hearts', 'argyle', 'leaves'] as const;
type Weave = (typeof WEAVES)[number];

/** Fills an area with one of the patterns. `step` is the size of one repeat. */
function weave(pen: Pen, kind: Weave, mark: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], wanted: number) {
  const { ctx, pixel } = pen;
  const step = Math.max(wanted, 5 / pixel);
  const [i0, i1, j0, j1] = [Math.floor(x0 / step) - 1, Math.ceil(x1 / step) + 1, Math.floor(y0 / step) - 1, Math.ceil(y1 / step) + 1];
  const grid = (motif: Motif, color: string, size = 0.5, brick = true) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) motif(ctx, (i + (brick && wrap(j, 2) ? 0.5 : 0)) * step, j * step, step * size, i, j);
    ctx.fill();
  };
  const rows = (color: string, width: number, trace: (c: Ctx, y: number, j: number) => void) => pen.stroke(color, width, (c) => {
    for (let j = j0; j <= j1; j++) trace(c, j * step, j);
  });
  const zig = (lift: number, half = 0.5) => (c: Ctx, y: number) => {
    for (let i = i0; i <= i1; i++) {
      const [px, py] = [i * step, y + (wrap(i, 2) ? lift : -lift) * step];
      if (i === i0) c.moveTo(px * half * 2, py);
      else c.lineTo(px * half * 2, py);
    }
  };
  if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(wrap(j, 3) === 2 ? second : mark, x0, j * step, x1 - x0, step * (wrap(j, 3) === 2 ? 0.24 : 0.5));
  else if (kind === 'stripes') for (let i = i0; i <= i1; i++) pen.flat(wrap(i, 3) === 2 ? second : mark, i * step, y0, step * (wrap(i, 3) === 2 ? 0.24 : 0.5), y1 - y0);
  else if (kind === 'zigzag') rows(mark, step * 0.36, zig(0.3));
  else if (kind === 'waves') rows(mark, step * 0.34, (c, y) => {
    c.moveTo(i0 * step, y);
    for (let i = i0; i <= i1; i++) c.quadraticCurveTo((i + 0.5) * step, y + (wrap(i, 2) ? 0.6 : -0.6) * step, (i + 1) * step, y);
  });
  else if (kind === 'scales') rows(mark, step * 0.17, (c, y, j) => {
    for (let i = i0; i <= i1; i++) {
      const x = (i + (wrap(j, 2) ? 0.5 : 0)) * step;
      c.moveTo(x + step * 0.5, y);
      c.arc(x, y, step * 0.5, 0, Math.PI);
    }
  });
  else if (kind === 'slant') pen.stroke(mark, step * 0.4, (c) => {
    const h = y1 - y0;
    for (let i = i0 - Math.ceil(h / step); i <= i1; i++) {
      c.moveTo(i * step, y0);
      c.lineTo(i * step + h, y1);
    }
  });
  else if (kind === 'tartan') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.55), i * step * 1.4, y0, step * 0.6, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.55), x0, j * step * 1.4, x1 - x0, step * 0.6);
    for (let i = i0; i <= i1; i++) pen.flat(second, i * step * 1.4 + step * 0.95, y0, step * 0.12, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(second, x0, j * step * 1.4 + step * 0.95, x1 - x0, step * 0.12);
  } else if (kind === 'rings') {
    grid(MOTIFS.dots, mark, 0.7);
    grid(MOTIFS.dots, second, 0.34);
  } else if (kind === 'nordic') for (let j = j0; j <= j1; j++) {
    const y = j * step;
    const row = wrap(j, 4);
    if (row === 0) pen.flat(mark, x0, y - step * 0.16, x1 - x0, step * 0.32);
    else {
      ctx.fillStyle = row === 2 ? second : mark;
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) (row === 2 ? rhomb : MOTIFS.triangles)(ctx, i * step, y, step * (row === 2 ? 0.46 : 0.4), i, j);
      ctx.fill();
    }
  } else if (kind === 'argyle') {
    ctx.fillStyle = mark;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(ctx, i * step, j * step * 1.25, step * 1.25, i, j);
    ctx.fill();
    pen.stroke(second, step * 0.09, (c) => {
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(c, i * step, j * step * 1.25 + step * 1.25, step * 1.25, i, j);
    });
  } else {
    grid(MOTIFS[kind], mark, 0.5, kind !== 'checks');
    if (kind === 'flowers') grid(MOTIFS.dots, second, 0.22);
  }
}

const STANCES = {
  drive: { hip: [0, -0.5], neck: [0.05, -0.82], hands: [[0.37, -0.68], [0.39, -0.66]], feet: [[0.25, -0.19], [0.29, -0.18]], mood: 'smile' },
  hug: { hip: [0, -0.5], neck: [0.06, -0.82], hands: [[0.24, -0.66], [0.26, -0.62]], feet: [[0.1, -0.16], [0.14, -0.14]], mood: 'laugh' },
  side: { hip: [0, -0.5], neck: [-0.01, -0.82], hands: [[-0.24, -1.0], [0.2, -0.72]], feet: [[0.1, -0.12], [0.02, -0.11]], arms: [1, 1], mood: 'laugh' },
  child: { hip: [0, -0.46], neck: [0.02, -0.76], hands: [[-0.2, -0.95], [0.24, -0.9]], feet: [[-0.06, -0.04], [0.08, -0.04]], mood: 'laugh' },
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.24, -0.98]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, -1], mood: 'laugh' },
  picnic: { hip: [0, -0.07], neck: [-0.03, -0.39], hands: [[0.16, -0.36], [0.2, -0.33]], feet: [[0.34, -0.02], [0.38, 0]], mood: 'smile' },
  fix: { hip: [-0.06, -0.26], neck: [0.06, -0.55], hands: [[0.3, -0.34], [0.3, -0.24]], feet: [[-0.3, -0.03], [0.14, 0]], mood: 'puff' },
} satisfies Record<string, Pose>;

// ── Scooters. Wheels stand on y = 0, the front looks to the right, about 1.1 units long. ─────────

interface Paint {
  body: string;
  second: string;
  seat: string;
  weave: Weave;
  chrome: string;
  tyre: string;
  mirrors?: number;
}

/** What lies behind the legs of the rider */
function scooterBack(pen: Pen, paint: Paint) {
  const { look } = pen;
  const { body, chrome, tyre } = paint;
  // Fork and front wheel
  pen.ball(tyre, 0.42, -0.12, 0.125);
  pen.disc(chrome, 0.42, -0.12, 0.07);
  pen.disc(body, 0.42, -0.12, 0.032);
  pen.ball(tyre, -0.34, -0.12, 0.125);
  pen.disc(chrome, -0.34, -0.12, 0.07);
  // Floor board and leg shield
  pen.form(deep(look, body, 0.24), (c) => {
    c.moveTo(0.27, -0.76);
    c.lineTo(0.345, -0.76);
    c.bezierCurveTo(0.41, -0.5, 0.36, -0.28, 0.24, -0.14);
    c.lineTo(-0.1, -0.12);
    c.lineTo(-0.1, -0.19);
    c.lineTo(0.18, -0.2);
    c.bezierCurveTo(0.26, -0.34, 0.27, -0.5, 0.27, -0.76);
  });
}

function scooterFront(pen: Pen, paint: Paint) {
  const { look } = pen;
  const { body, second, seat, weave: kind, chrome, tyre } = paint;
  const shine = lerpColor(look.pale, '#ffffff', 0.5);
  // The seat
  const cushion = (c: Ctx) => c.roundRect(-0.46, -0.545, 0.52, 0.105, [0.05, 0.05, 0.03, 0.03]);
  pen.form(seat, cushion);
  pen.clip(cushion, () => weave(pen, kind, distinct(seat, [look.pale, look.ink], 100), body, [-0.47, -0.56, 0.08, -0.43], 0.07));
  // The round cheek at the back
  const cheek = (c: Ctx) => {
    c.moveTo(0.03, -0.43);
    c.bezierCurveTo(-0.06, -0.47, -0.4, -0.47, -0.5, -0.4);
    c.bezierCurveTo(-0.62, -0.32, -0.62, -0.18, -0.55, -0.12);
    c.lineTo(-0.47, -0.12);
    c.bezierCurveTo(-0.46, -0.24, -0.23, -0.25, -0.2, -0.12);
    c.lineTo(-0.02, -0.12);
    c.bezierCurveTo(0.02, -0.2, 0.05, -0.34, 0.03, -0.43);
    c.closePath();
  };
  pen.form(body, cheek);
  pen.clip(cheek, () => {
    pen.ball(second, -0.27, -0.27, 0.2, 0.095, -0.1);
    pen.curve(withAlpha(shine, 0.85), 0.02, [[-0.42, -0.31], [-0.3, -0.345], [-0.16, -0.335]]);
    pen.form(withAlpha(look.ink, 0.17), (c) => c.rect(-0.7, -0.17, 0.8, 0.1), 0);
    pen.curve(withAlpha(shine, 0.8), 0.022, [[-0.52, -0.37], [-0.36, -0.42], [-0.1, -0.415]]);
  });
  pen.line(chrome, 0.026, [-0.3, -0.1], [-0.6, -0.08]);
  pen.disc(near(look, 6, 0.46), -0.59, -0.27, 0.026, 0.036);
  // Mudguard
  const guard = (c: Ctx) => {
    c.moveTo(0.26, -0.13);
    c.bezierCurveTo(0.27, -0.33, 0.56, -0.34, 0.585, -0.12);
    c.bezierCurveTo(0.5, -0.19, 0.38, -0.2, 0.26, -0.13);
  };
  pen.form(body, guard);
  pen.curve(withAlpha(shine, 0.85), 0.016, [[0.35, -0.23], [0.43, -0.26], [0.51, -0.22]]);
  // Shield edge, neck, lamp and handle
  pen.curve(second, 0.032, [[0.33, -0.74], [0.375, -0.52], [0.34, -0.3], [0.27, -0.2]]);
  pen.limb(body, [[0.3, -0.72], [0.31, -0.84]], [0.04, 0.045]);
  pen.ball(body, 0.35, -0.83, 0.075, 0.065);
  pen.ball(shine, 0.405, -0.83, 0.03, 0.05);
  pen.limb(tyre, [[0.3, -0.85], [0.23, -0.87]], [0.022, 0.024], 0.01);
  const mirrors = paint.mirrors ?? 1;
  for (let i = 0; i < mirrors; i++) {
    const a = mirrors === 1 ? -1.7 : -2.7 + (i / (mirrors - 1)) * 2.5;
    const far = mirrors === 1 ? 0.18 : 0.2 + (i % 2) * 0.13;
    const [x, y] = polar(far, a, 0.32, -0.84);
    pen.line(chrome, 0.016, [0.32, -0.85], [x, y]);
    pen.ball(chrome, x, y, 0.045);
    pen.disc(lerpColor(near(look, 205, 0.8), shine, 0.4), x, y, 0.03);
  }
}

function poodle(pen: Pen, coat: string, collar: string) {
  const { look } = pen;
  // Sits and steers
  pen.limb(coat, [[-0.12, -0.52], [0.0, -0.36], [0.12, -0.2]], [0.06, 0.04, 0.03]);
  pen.ball(coat, 0.14, -0.2, 0.05);
  pen.ball(coat, -0.26, -0.72, 0.05);
  pen.limb(coat, [[-0.14, -0.58], [-0.22, -0.68]], [0.02, 0.02]);
  pen.blob(coat, [[-0.14, -0.5], [-0.12, -0.72], [0, -0.86], [0.11, -0.76], [0.1, -0.54], [0, -0.48]]);
  for (const [x, y, r] of [[0.02, -0.78, 0.1], [-0.04, -0.7, 0.09], [0.07, -0.69, 0.09]] as const) pen.ball(coat, x, y, r, r, 0, 0.016);
  pen.limb(coat, [[0.05, -0.74], [0.18, -0.72], [0.31, -0.82]], [0.036, 0.028, 0.026]);
  pen.ball(coat, 0.3, -0.84, 0.04);
  pen.limb(coat, [[0.02, -0.84], [0.04, -0.94]], [0.05, 0.05], 0);
  pen.line(collar, 0.035, [-0.03, -0.875], [0.09, -0.87]);
  pen.blob(coat, [[0, -1.06], [0.1, -1.08], [0.26, -1.0], [0.27, -0.95], [0.1, -0.92], [0, -0.95]]);
  pen.disc(look.ink, 0.27, -0.985, 0.022);
  for (const [x, y, r] of [[-0.05, -1.0, 0.06], [-0.06, -0.92, 0.055], [0.02, -1.13, 0.075], [0.09, -1.12, 0.055]] as const) pen.ball(coat, x, y, r, r, 0, 0.016);
  // Sun glasses
  pen.box(distinct(coat, [collar, look.ink], 90), 0.1, -1.055, 0.085, 0.05, 0.018, 0.012);
}

type Outing = 'solo' | 'pair' | 'family' | 'poodle' | 'wedding' | 'bakery' | 'nun' | 'mirrors' | 'ditch' | 'suit';
const OUTINGS: readonly Outing[] = ['family', 'pair', 'poodle', 'wedding', 'bakery', 'nun', 'solo', 'mirrors', 'suit', 'ditch', 'pair'];
const [ACROSS, DOWN] = [1.42, 1.02];

// scheme-mode: semantic — land and road toned from the bg, foregrounds for scooters and clothes
export const sixtiesScooterOutings: PatternGenerator = {
  name: 'sixties-scooter-outings',
  displayName: 'Sixties Scooter Outings',
  description:
    'The whole town rides out on round scooters in the colours of the sixties: a family of six on one, a poodle steers, a wedding overtakes a bakery, a nun wins, one has more mirrors than road, and in the ditch two share an ice cream and wait.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const scooterSize = getParam(options, paramDefs, 'scooterSize');
    const riders = getParam(options, paramDefs, 'riders');
    const road = getParam(options, paramDefs, 'road');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 132);
    const seed = rolls(forkRand(rand), 10);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const sideAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, 0.5 + (seed[1] - 0.5) * 0.4];
    const reach = halfX + 0.4;
    const white = lerpColor(pale, '#ffffff', 0.4);
    const paints = single ? [0.42, 0.7, 0.28, 0.86].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, night ? 0.62 : 0.52));
    const softs = single ? [0.9, 0.6].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, 0.82));
    const asphalt = night ? toned(look, lerpColor(ink, near(look, 230, 0.4), 0.4), 0.3) : lerpColor(lerpColor(ink, pale, 0.42), near(look, 225, 0.5), 0.2);
    const lands = [near(look, 95, 0.66), near(look, 45, 0.76), near(look, 20, 0.7), near(look, 160, 0.66)].map((color) => (night ? toned(look, lerpColor(bg, color, 0.45), 0.2) : lerpColor(bg, color, single ? 0.3 : 0.5)));
    const iced = near(look, 350, 0.76);
    const outingShift = Math.floor(seed[2] * OUTINGS.length);
    const [order, stride] = [pick([1, 2, 3, 4, 5, 7], seed[3]), pick([3, 4, 6, 8], seed[4])];
    const phase = seed[5] * TAU;
    const direction = seed[6] < 0.5;

    // The road runs in soft waves; every lane keeps its distance to the next
    const bend = (x: number, lane: number) => (Math.sin(x * 1.05 + phase + lane * 0.5) * 0.2 + Math.sin(x * 2.1 + phase * 2 + lane * 0.5) * 0.05) * road;
    const lanes: { lane: number; y: number }[] = [];
    for (let lane = Math.floor((-halfY - offY) / DOWN) - 1; lane <= Math.ceil((halfY - offY) / DOWN) + 2; lane++) lanes.push({ lane, y: offY + lane * DOWN });
    const band = (color: string, a: (x: number) => number, b: (x: number) => number) => pen.form(color, (c) => {
      for (let x = -reach; x <= reach + 0.12; x += 0.12) c.lineTo(x, a(x));
      for (let x = reach + 0.12; x >= -reach; x -= 0.12) c.lineTo(x, b(x));
      c.closePath();
    }, 0);
    pen.flat(lands[0], -reach, -halfY - 1, reach * 2, halfY * 2 + 2);

    for (const { lane, y } of lanes) {
      const at = (x: number) => y + bend(x, lane);
      const shift = offX + wrap(lane, 2) * ACROSS * 0.5;
      const land = lands[wrap(lane + Math.floor(seed[7] * 4), lands.length)];
      const next = lands[wrap(lane + 1 + Math.floor(seed[7] * 4), lands.length)];
      // Hills in wide bands behind the road
      band(land, (x) => at(x) - DOWN + 0.2, (x) => at(x) + 0.1);
      band(lerpColor(land, next, 0.4), (x) => at(x) - 0.42 + Math.sin(x * 1.7 + lane * 2) * 0.12, (x) => at(x) + 0.1);
      band(lerpColor(land, next, 0.75), (x) => at(x) - 0.2 + Math.sin(x * 2.4 + lane) * 0.06, (x) => at(x) + 0.1);

      // ── Cypresses, cafes and petrol pumps
      for (let i = Math.floor((-reach - shift) / (ACROSS / 2)) - 1; i * (ACROSS / 2) + shift < reach + 0.3; i++) {
        const own = rolls(sideAt(lane, i), 6);
        const x = shift + (i + 0.5) * (ACROSS / 2) + (own[0] - 0.5) * 0.2;
        const foot = at(x) - 0.13;
        const green = lerpColor(single ? toned(look, brights[0], 0.4) : near(look, 140, night ? 0.44 : 0.34), land, 0.12);
        if (own[1] < 0.5) for (const [k, dx] of [0, 0.13, -0.12].entries()) {
          if (k > own[2] * 3) continue;
          const h = 0.68 - k * 0.14;
          pen.blob(green, [[x + dx, foot - h], [x + dx + 0.055, foot - h * 0.55], [x + dx + 0.06, foot - h * 0.16], [x + dx, foot + 0.01], [x + dx - 0.06, foot - h * 0.16], [x + dx - 0.055, foot - h * 0.55]]);
          pen.curve(light(look, green, 0.25), 0.014, [[x + dx - 0.02, foot - h * 0.76], [x + dx - 0.03, foot - h * 0.4]]);
        } else if (own[1] < 0.68) {
          // Two pumps below a thin roof
          const paint = pick(paints, own[3]);
          pen.limb(white, [[x, foot], [x, foot - 0.56]], [0.022, 0.022]);
          pen.poly(paint, [[x - 0.34, foot - 0.61], [x + 0.36, foot - 0.67], [x + 0.36, foot - 0.61], [x - 0.34, foot - 0.55]]);
          pen.line(white, 0.018, [x - 0.31, foot - 0.582], [x + 0.33, foot - 0.638]);
          for (const dx of [-0.15, 0.15]) {
            pen.box(paint, x + dx - 0.055, foot - 0.27, 0.11, 0.28, 0.02);
            pen.ball(white, x + dx, foot - 0.32, 0.06);
            pen.flat(white, x + dx - 0.035, foot - 0.22, 0.07, 0.07, 0.01);
            pen.curve(ink, 0.012, [[x + dx + 0.055, foot - 0.2], [x + dx + 0.1, foot - 0.12], [x + dx + 0.06, foot - 0.05]]);
          }
        } else if (own[1] < 0.88) {
          // A cafe with an awning
          const wall = pick(softs, own[3]);
          const paint = distinct(wall, [pick(paints, own[4]), ink], 60);
          pen.box(night ? lerpColor(wall, land, 0.4) : wall, x - 0.27, foot - 0.5, 0.54, 0.51, [0.02, 0.02, 0, 0]);
          pen.box(lerpColor(near(look, 210, 0.5), ink, 0.2), x - 0.2, foot - 0.27, 0.19, 0.17, 0.01);
          pen.box(paint, x + 0.06, foot - 0.29, 0.13, 0.3, [0.06, 0.06, 0, 0]);
          for (let k = 0; k < 8; k++) pen.form(k % 2 ? white : paint, (c) => {
            const ax = x - 0.3 + k * 0.075;
            c.moveTo(ax, foot - 0.4);
            c.lineTo(ax + 0.075, foot - 0.4);
            c.lineTo(ax + 0.075, foot - 0.31);
            c.arc(ax + 0.0375, foot - 0.31, 0.0375, 0, Math.PI);
            c.closePath();
          }, 0.007);
          pen.ball(wall, x - 0.12, foot - 0.54, 0.06, 0.05);
        } else {
          pen.ball(green, x, foot - 0.32, 0.2, 0.15);
          pen.ball(light(look, green, 0.12), x - 0.12, foot - 0.26, 0.12, 0.1);
          pen.line(near(look, 25, 0.35), 0.03, [x, foot - 0.18], [x, foot]);
        }
      }

      // ── The road with its kerbs and dashes
      band(white, (x) => at(x) - 0.135, (x) => at(x) + 0.215);
      band(asphalt, (x) => at(x) - 0.105, (x) => at(x) + 0.185);
      for (let i = Math.floor(-reach / 0.3); i * 0.3 < reach; i++) pen.curve(white, 0.022, [[i * 0.3, at(i * 0.3) + 0.045], [i * 0.3 + 0.075, at(i * 0.3 + 0.075) + 0.045], [i * 0.3 + 0.15, at(i * 0.3 + 0.15) + 0.045]]);
    }

    for (const { lane, y } of lanes) {
      const at = (x: number) => y + bend(x, lane);
      const shift = offX + wrap(lane, 2) * ACROSS * 0.5;
      const toLeft = wrap(lane, 2) === 0 ? direction : !direction;
      const dir = toLeft ? -1 : 1;
      if (y - 1.3 > halfY || y + 0.5 < -halfY) continue;
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) {
        const own = rolls(placeAt(lane, col), 12);
        const x = shift + col * ACROSS + (own[0] - 0.5) * 0.12;
        const ground = at(x) + 0.05;
        const slope = Math.atan2(at(x + 0.3) - at(x - 0.3), 0.6);
        const planned = OUTINGS[wrap(col * order + lane * stride + outingShift, OUTINGS.length)];
        const outing: Outing = own[1] < riders + 0.1 ? planned : 'solo';
        const s = 0.72 * scooterSize;
        const body = paints[wrap(col * 2 + lane * 3 + Math.floor(seed[8] * 7), paints.length)];
        const paint: Paint = {
          body,
          second: distinct(body, [white, softs[wrap(col, softs.length)], ink], 80),
          seat: distinct(body, [paints[wrap(col + lane + 2, paints.length)], ink, white], 90),
          weave: pick(['checks', 'stripes', 'dots', 'diamonds', 'zigzag', 'tartan', 'flowers'] as const, own[2]),
          chrome: lerpColor(ink, pale, 0.78),
          tyre: night ? lerpColor(ink, pale, 0.12) : ink,
          mirrors: outing === 'mirrors' ? 9 : 1,
        };
        if (outing === 'wedding') Object.assign(paint, { body: white, second: iced, seat: iced });
        const wearFor = (k: number, hat?: Hat): Wear => {
          const roll = crowdAt(lane, col, k);
          const wear = wearOf(look, roll, body, [...paints, ...softs]);
          const [h, c] = rolls(roll, 2);
          wear.hat = hat ?? (h < 0.34 ? 'helmet' : h < 0.56 ? 'scarf' : h < 0.7 ? 'band' : 'none');
          if (wear.hat === 'scarf' && wear.style === 6) wear.style = 1;
          wear.hatColor = distinct(wear.hair, [pick(paints, c), white], 80);
          return wear;
        };
        const trail = (p: Pen, wear: Wear, long = 1) => p.limb(wear.hatColor, [[-0.05, -0.02], [-0.2 * long, -0.06], [-0.32 * long, 0.02], [-0.46 * long, -0.05]], [0.025, 0.035, 0.036, 0.02]);
        const shades = (h: Pen) => {
          for (const ex of [0.24, 0.74]) h.ball(lerpColor(ink, near(look, 20, 0.4), 0.3), ex, -0.02, 0.2, 0.17, 0, 0.08);
          h.line(ink, 0.08, [-0.3, -0.08], [0.24, -0.06]);
        };

        pen.at(x, ground, s, (p) => {
          p.disc(withAlpha(ink, 0.32), 0, 0.02, 0.62, 0.05);
          if (outing === 'ditch') return;
          for (const k of [0, 1, 2]) p.line(withAlpha(white, 0.8), 0.018, [-0.74 - k * 0.04, -0.2 - k * 0.14], [-0.94 - k * 0.07, -0.2 - k * 0.14]);
          scooterBack(p, paint);
          if (outing === 'poodle') {
            const mistress = wearFor(1, 'scarf');
            mistress.legs = 'skirt';
            if (mistress.style === 6) mistress.style = 1;
            p.at(-0.28, 0, 1, (q) => drawPerson(q, mistress, STANCES.side, { head: shades, back: (b) => trail(b, mistress) }));
            scooterFront(p, paint);
            poodle(p, distinct(body, [white, iced], 60), paints[wrap(col + 3, paints.length)]);
            return;
          }
          if (outing === 'family') {
            // Six on one: grandmother at the back, a baby on the shoulders
            const kids = [wearFor(3), wearFor(4)];
            for (const kid of kids) kid.child = true;
            p.at(-0.5, -0.02, 0.94, (q) => drawPerson(q, wearFor(2, 'scarf'), STANCES.hug));
            p.at(-0.3, -0.24, 0.6, (q) => drawPerson(q, kids[0], STANCES.child));
            p.at(-0.2, 0, 1, (q) => drawPerson(q, wearFor(1), STANCES.hug));
            scooterFront(p, paint);
            p.at(-0.02, 0, 1, (q) => drawPerson(q, wearFor(0, 'none'), STANCES.drive));
            p.at(0.02, -0.78, 0.56, (q) => {
              q.at(0, 0.02, 1, (r) => drawPerson(r, { ...kids[1], hat: 'bobble' }, { ...STANCES.child, hip: [0, -0.2], neck: [0.02, -0.5], hands: [[-0.2, -0.76], [0.22, -0.72]], feet: [[0.12, 0.02], [0.16, 0.04]] }));
            });
            p.at(0.2, -0.24, 0.5, (q) => {
              const small = wearFor(5, 'cap');
              small.child = true;
              drawPerson(q, small, STANCES.child);
            });
            return;
          }
          if (outing === 'wedding') {
            const bride = wearFor(1, 'veil');
            Object.assign(bride, { top: white, low: white, trim: iced, legs: 'skirt', hatColor: withAlpha(white, 0.82), cloth: 0, style: bride.style === 6 ? 2 : bride.style });
            p.at(-0.26, 0, 1, (q) => drawPerson(q, bride, STANCES.side, { held: [(h) => {
              for (let k = 0; k < 6; k++) h.ball(k % 2 ? iced : paints[0], ...polar(0.055, k * 1.05, 0, -0.06), 0.04, 0.04, 0, 0.012);
            }, null] }));
            scooterFront(p, paint);
            const groom = wearFor(0, 'top');
            Object.assign(groom, { top: lerpColor(ink, near(look, 225, 0.3), 0.3), low: lerpColor(ink, near(look, 225, 0.3), 0.3), trim: white, legs: 'trousers', sleeve: 0.95, hatColor: ink, cloth: 0 });
            p.at(0, 0, 1, (q) => drawPerson(q, groom, STANCES.drive));
            // Tins on strings
            for (const k of [0, 1, 2]) {
              p.curve(paint.chrome, 0.012, [[-0.58, -0.14], [-0.72 - k * 0.07, -0.1 + k * 0.02], [-0.82 - k * 0.08, -0.05]]);
              p.box(k === 1 ? iced : paint.chrome, -0.9 - k * 0.08, -0.09 + (k % 2) * 0.04, 0.07, 0.08, 0.01, 0.012);
            }
            return;
          }
          if (outing === 'bakery') {
            const crust = near(look, 32, 0.58);
            for (const [bx, a] of [[-0.42, -0.25], [-0.34, 0], [-0.27, 0.22]] as const) p.limb(crust, [[bx, -0.86], [bx + Math.sin(a) * 0.4, -0.86 - Math.cos(a) * 0.44]], [0.045, 0.04]);
            scooterFront(p, paint);
            p.box(near(look, 28, 0.44), -0.56, -0.9, 0.36, 0.35, 0.02);
            p.clip((c) => c.rect(-0.56, -0.9, 0.36, 0.35), () => weave(p, 'checks', near(look, 34, 0.64), crust, [-0.56, -0.9, -0.2, -0.55], 0.08));
            for (const [bx, by] of [[-0.47, -0.93], [-0.3, -0.93]] as const) {
              p.ball(crust, bx, by, 0.09, 0.055);
              for (const k of [-1, 0, 1]) p.line(lerpColor(crust, ink, 0.4), 0.014, [bx + k * 0.035, by - 0.035], [bx + k * 0.035 + 0.02, by + 0.02]);
            }
            const baker = wearFor(0, 'baker');
            Object.assign(baker, { top: white, hatColor: white, trim: body, cloth: 0, sleeve: 0.45 });
            p.at(0, 0, 1, (q) => drawPerson(q, baker, STANCES.drive));
            return;
          }
          if (outing === 'pair') {
            const friend = wearFor(1, 'scarf');
            p.at(-0.25, 0, 1, (q) => drawPerson(q, friend, own[3] < 0.5 ? STANCES.side : STANCES.hug, { back: (b) => trail(b, friend), head: own[4] < 0.6 ? shades : undefined }));
          }
          scooterFront(p, paint);
          const driver = wearFor(0, outing === 'nun' ? 'none' : outing === 'mirrors' ? 'helmet' : undefined);
          if (outing === 'nun') {
            const habit = night ? lerpColor(ink, pale, 0.34) : lerpColor(ink, near(look, 225, 0.4), 0.25);
            Object.assign(driver, { top: habit, low: habit, trim: white, legs: 'skirt', cloth: 0, sleeve: 0.95, style: 0, hair: driver.skin });
            p.at(0, 0, 1, (q) => drawPerson(q, driver, STANCES.drive, {
              back: (b) => b.blob(habit, [[0.02, -0.2], [-0.12, -0.12], [-0.34, -0.06], [-0.44, 0.06], [-0.3, 0.12], [-0.06, 0.14]]),
              skull: (h) => {
                h.form(habit, (c) => traceSmooth(c, [[0.5, -1.2], [-0.5, -1.22], [-1.24, -0.4], [-1.3, 0.8], [-0.5, 1.3], [0.3, 1.1]]));
                h.ball(white, 0.1, 0.04, 1.02, 1.08);
                h.ball(driver.skin, 0.32, 0.05, 0.72, 0.8, 0, 0.05);
                const line = distinct(driver.skin, [ink, pale], 55);
                for (const ex of [0.32, 0.76]) h.arc(line, 0.1, ex, 0.02, 0.13, Math.PI + 0.2, TAU - 0.2);
                h.arc(line, 0.1, 0.54, 0.3, 0.24, 0.2, Math.PI - 0.2);
              },
            }));
            // She wins: a flag and a cup
            p.line(paint.chrome, 0.016, [-0.5, -0.5], [-0.56, -1.22]);
            for (let k = 0; k < 12; k++) p.flat((k + Math.floor(k / 4)) % 2 ? white : ink, -0.88 + (k % 4) * 0.08, -1.22 + Math.floor(k / 4) * 0.08, 0.081, 0.081);
            return;
          }
          if (outing === 'suit') Object.assign(driver, { top: softs[wrap(col, softs.length)], low: softs[wrap(col, softs.length)], legs: 'trousers', sleeve: 0.95, trim: paints[0], cloth: 0, hat: 'straw', hatColor: near(look, 42, 0.8) });
          p.at(0, 0, 1, (q) => drawPerson(q, driver, STANCES.drive, {
            back: outing === 'solo' ? (b) => trail(b, driver, 1.2) : undefined,
            head: outing === 'suit' || outing === 'solo' ? shades : undefined,
            chest: outing === 'suit' ? (c) => c.poly(paints[0], [[0.05, 0.06], [0.08, 0.08], [0.06, 0.24], [0.02, 0.22]], 0.01) : undefined,
          }));
        }, slope, toLeft, 0.018);

        if (outing === 'ditch') {
          // The scooter lies on its side, two share an ice cream, a third one looks at the engine
          pen.at(x - dir * 0.18, ground - 0.02, s, (p) => {
            scooterBack(p, paint);
            scooterFront(p, paint);
          }, dir * -0.34, toLeft, 0.018);
          const cone = (h: Pen) => {
            h.poly(near(look, 34, 0.6), [[-0.05, -0.05], [0.05, -0.05], [0, 0.1]], 0.014);
            h.ball(iced, 0, -0.09, 0.062, 0.062, 0, 0.014);
            h.ball(white, 0.02, -0.17, 0.05, 0.05, 0, 0.014);
          };
          pen.at(x + dir * 0.34, ground + 0.02, s * 0.98, (p) => drawPerson(p, wearFor(0), STANCES.picnic, { held: [null, cone] }), 0, false, 0.018);
          pen.at(x + dir * 0.34 + 0.36, ground + 0.02, s * 0.98, (p) => drawPerson(p, wearFor(1, 'scarf'), STANCES.picnic), 0, true, 0.018);
        } else if (own[5] < riders * 0.4) {
          // Somebody waves from the kerb
          const wx = x + ACROSS / 2;
          pen.at(wx, at(wx) - 0.1, 0.46, (p) => {
            const wear = wearFor(8);
            wear.child = own[6] < 0.5;
            if (wear.hat === 'helmet') wear.hat = 'straw';
            drawPerson(p, wear, STANCES.stand);
          }, 0, own[7] < 0.5, 0.026);
        }
      }
    }
    ctx.restore();
  },
};
