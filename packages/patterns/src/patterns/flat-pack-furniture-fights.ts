import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'partSize', label: 'Part Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mishaps', label: 'Mishaps (all fits to nothing fits)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'rooms', label: 'Rooms (bare to furnished)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

const POSES = {
  sit: { hip: [0, -0.07], neck: [-0.05, -0.38], hands: [[0.1, -0.12], [0.16, -0.14]], feet: [[0.3, -0.02], [0.36, 0]], mood: 'puff' },
  sulk: { hip: [0, -0.07], neck: [0.03, -0.38], hands: [[0.16, -0.18], [0.12, -0.2]], feet: [[0.26, 0], [0.2, 0]], mood: 'puff', nod: 0.12 },
  kneel: { hip: [-0.06, -0.24], neck: [0.04, -0.54], hands: [[0.28, -0.4], [0.3, -0.3]], feet: [[-0.3, -0.03], [0.14, 0]], mood: 'smile' },
  hammer: { hip: [-0.05, -0.42], neck: [0.05, -0.74], hands: [[0.24, -0.5], [0.06, -1.04]], feet: [[-0.16, 0], [0.14, 0]], arms: [1, -1], mood: 'open' },
  hold: { hip: [-0.03, -0.44], neck: [0.02, -0.76], hands: [[0.3, -0.84], [0.28, -0.6]], feet: [[-0.2, 0], [0.08, 0]], mood: 'open' },
  look: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.24, -0.62], [0.22, -0.66]], feet: [[-0.06, 0], [0.07, 0]], mood: 'smile' },
  scratch: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -0.46], [0.1, -1.02]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, -1], mood: 'puff' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.24, -1.02], [0.24, -1.02]], feet: [[-0.09, 0], [0.09, 0]], face: 0, arms: [-1, 1], mood: 'laugh' },
  ears: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.93], [0.13, -0.93]], feet: [[-0.07, 0], [0.07, 0]], face: 0, arms: [-1, 1], mood: 'shut' },
  knock: { hip: [-0.02, -0.46], neck: [0.02, -0.78], hands: [[0.24, -0.86], [0.08, -0.5]], feet: [[-0.08, 0], [0.06, 0]], mood: 'open' },
  cup: { hip: [0, -0.25], neck: [-0.03, -0.57], hands: [[0.12, -0.46], [0.18, -0.52]], feet: [[0.24, 0], [0.28, 0]], mood: 'shut' },
} satisfies Record<string, Pose>;

const DEPTH: Dot = [0.42, -0.34];
/** A place on the floor plan: to the right, up and away from us */
const inRoom = (x: number, up: number, far: number): Dot => [x + far * DEPTH[0], -up + far * DEPTH[1]];

/** A board or a box in slanted projection. x, up and far are its lower left front corner. */
function block(pen: Pen, wood: string, [x, up, far]: readonly [number, number, number], [w, h, d]: readonly [number, number, number], rim?: number) {
  const { look } = pen;
  const p = (a: number, b: number, c: number) => inRoom(x + a, up + b, far + c);
  pen.poly(deep(look, wood, 0.26), [p(w, 0, 0), p(w, 0, d), p(w, h, d), p(w, h, 0)], rim);
  pen.poly(light(look, wood, 0.3), [p(0, h, 0), p(w, h, 0), p(w, h, d), p(0, h, d)], rim);
  pen.poly(wood, [p(0, 0, 0), p(w, 0, 0), p(w, h, 0), p(0, h, 0)], rim);
}

/** An open shelf: back panel, sides and boards */
function shelf(pen: Pen, wood: string, inside: string, [x, up, far]: readonly [number, number, number], [w, h, d]: readonly [number, number, number], boards: readonly number[]) {
  const t = 0.035;
  block(pen, wood, [x, up, far], [w, h, d]);
  const [x0, y0] = inRoom(x, up, far);
  pen.box(inside, x0 + t, y0 - h + t, w - t * 2, h - t * 2);
  // The left wall seen from within
  pen.facet(light(pen.look, wood, 0.12), [x0 + t, y0 - h + t], [x0 + t + 0.05, y0 - h + t + 0.0], [x0 + t + 0.05, y0 - t - 0.04], [x0 + t, y0 - t]);
  for (const [i, b] of boards.entries()) {
    const slope = i % 2 ? 0.0 : 0;
    pen.poly(light(pen.look, wood, 0.2), [[x0 + t, y0 - h * b], [x0 + w - t, y0 - h * b + slope], [x0 + w - t, y0 - h * b + t + slope], [x0 + t, y0 - h * b + t]], 0.01);
  }
}

function screw(pen: Pen, metal: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    p.poly(metal, [[-0.05, -0.1], [0.05, -0.1], [0.03, 0.42], [0, 0.52], [-0.03, 0.42]]);
    for (const k of [0, 1, 2, 3]) p.line(deep(p.look, metal, 0.6), 0.03, [-0.07, 0.02 + k * 0.1], [0.07, -0.02 + k * 0.1]);
    p.ball(metal, 0, -0.13, 0.16, 0.08);
    p.line(deep(p.look, metal, 0.6), 0.035, [-0.07, -0.13], [0.07, -0.13]);
  }, turn, false, 0.05);
}

/** The plan has pictures only */
function plan(pen: Pen, x: number, y: number, size: number, paper: string, mark: string) {
  pen.at(x, y, size, (p) => {
    const sheet: Dot[] = [[0, 0], [0.5, 0], [0.68, -0.28], [0.18, -0.28]];
    p.poly(paper, sheet);
    p.line(mark, 0.02, [0.25, 0], [0.43, -0.28]);
    p.poly(lerpColor(paper, mark, 0.3), [[0.1, -0.05], [0.2, -0.05], [0.29, -0.2], [0.19, -0.2]], 0.014);
    p.line(mark, 0.02, [0.35, -0.06], [0.44, -0.06], [0.52, -0.2], [0.43, -0.2], [0.35, -0.06]);
    p.line(mark, 0.018, [0.4, -0.13], [0.48, -0.13]);
  }, 0, false, 0.02);
}

function cat(pen: Pen, fur: string, mark: string, collar: string) {
  const { look } = pen;
  const line = distinct(fur, [look.ink, look.pale], 80);
  pen.limb(fur, [[-0.12, -0.04], [-0.3, -0.02], [-0.36, -0.16], [-0.3, -0.24]], [0.035, 0.035, 0.03, 0.026]);
  pen.blob(fur, [[-0.16, 0], [-0.17, -0.16], [-0.06, -0.3], [0.05, -0.32], [0.13, -0.16], [0.13, 0]]);
  for (const k of [0, 1, 2]) pen.line(mark, 0.022, [-0.15 + k * 0.012, -0.1 - k * 0.06], [-0.07, -0.11 - k * 0.055]);
  for (const x of [0.03, 0.1]) pen.ball(fur, x, -0.015, 0.045, 0.025);
  pen.line(collar, 0.03, [-0.04, -0.31], [0.1, -0.3]);
  for (const s of [-1, 1]) pen.poly(fur, [[0.03 + s * 0.02, -0.46], [0.03 + s * 0.13, -0.58], [0.03 + s * 0.125, -0.4]]);
  pen.ball(fur, 0.03, -0.41, 0.135, 0.115);
  for (const s of [-1, 1]) {
    pen.arc(line, 0.017, 0.03 + s * 0.055, -0.41, 0.026, Math.PI + 0.2, TAU - 0.2);
    pen.line(line, 0.009, [0.03 + s * 0.07, -0.37], [0.03 + s * 0.18, -0.385]);
  }
  pen.disc(near(look, 6, 0.55), 0.03, -0.375, 0.017, 0.012);
  pen.arc(line, 0.012, 0.03, -0.375, 0.03, 0.5, 2.6);
}

function dog(pen: Pen, fur: string, collar: string, held: string) {
  const { look } = pen;
  for (const x of [-0.17, 0.1]) pen.limb(deep(look, fur, 0.2), [[x + 0.04, -0.14], [x + 0.05, -0.02]], [0.035, 0.03]);
  pen.limb(fur, [[-0.2, -0.24], [-0.33, -0.36], [-0.3, -0.44]], [0.03, 0.028, 0.018]);
  pen.blob(fur, [[-0.24, -0.16], [-0.18, -0.3], [0.08, -0.3], [0.2, -0.24], [0.16, -0.12], [-0.16, -0.11]]);
  for (const x of [-0.19, 0.09]) pen.limb(fur, [[x, -0.16], [x, -0.02]], [0.04, 0.034]);
  pen.limb(fur, [[0.13, -0.24], [0.21, -0.36]], [0.07, 0.07]);
  pen.line(collar, 0.035, [0.11, -0.31], [0.23, -0.27]);
  pen.blob(fur, [[0.12, -0.42], [0.22, -0.51], [0.32, -0.44], [0.43, -0.39], [0.42, -0.31], [0.26, -0.31], [0.14, -0.34]]);
  pen.limb(held, [[0.36, -0.18], [0.4, -0.5]], [0.035, 0.028]);
  pen.blob(deep(look, fur, 0.35), [[0.18, -0.48], [0.1, -0.44], [0.08, -0.28], [0.16, -0.27], [0.2, -0.38]]);
  pen.disc(look.ink, 0.28, -0.42, 0.017);
  pen.disc(look.ink, 0.43, -0.37, 0.024);
}

const MISHAPS = ['couple', 'loved', 'plan', 'inside', 'shoe', 'boat', 'lean', 'table', 'bed', 'drawers', 'last', 'crooked'] as const;
const NEAT = ['reading', 'tea'] as const;
const ACROSS = 1.5;
const DOWN = 1.3;

// scheme-mode: semantic — rooms toned from the bg, foregrounds for furniture, rugs and clothes
export const flatPackFurnitureFights: PatternGenerator = {
  name: 'flat-pack-furniture-fights',
  displayName: 'Flat Pack Furniture Fights',
  description:
    'The cupboard came in a flat box with one screw too few: a couple has not spoken since step four, a chair has five legs and is loved, the cat has the plan, somebody is inside and has closed it, a father hammers with a shoe, and the box is the best part.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const partSize = getParam(options, paramDefs, 'partSize');
    const mishaps = getParam(options, paramDefs, 'mishaps');
    const rooms = getParam(options, paramDefs, 'rooms');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 132);
    const seed = rolls(forkRand(rand), 9);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const partsAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, 0.62 + (seed[1] - 0.5) * 0.4];
    const white = lerpColor(pale, '#ffffff', 0.4);
    const paints = single ? [0.42, 0.7, 0.28].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, night ? 0.62 : 0.5));
    const softs = single ? [0.9, 0.66, 0.78].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, 0.8));
    const woods = single ? [0.8, 0.6, 0.92].map((level) => toned(look, brights[0], level)) : [near(look, 36, 0.74), near(look, 28, 0.56), lerpColor(near(look, 40, 0.88), pale, 0.4)];
    const metal = lerpColor(ink, pale, 0.68);
    const card = single ? toned(look, brights[0], 0.72) : near(look, 32, 0.66);
    const floorBase = lerpColor(night ? toned(look, bg, 0.2) : bg, single ? brights[0] : near(look, 30, night ? 0.36 : 0.7), night ? 0.34 : 0.42);
    const sceneShift = Math.floor(seed[2] * MISHAPS.length);
    const [order, stride] = [pick([1, 5, 7, 11], seed[3]), pick([3, 4, 8], seed[4])];
    const tint = Math.floor(seed[5] * 8);
    pen.flat(floorBase, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      // The front edge of the floor of this row
      const y = offY + row * DOWN;
      if (y - DOWN - 0.3 > halfY || y + 0.1 < -halfY) continue;
      const shift = offX + wrap(row, 2) * ACROSS * 0.47;
      const cols = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1] as const;
      const deepest = 1.62;
      const back = y + DEPTH[1] * deepest;
      const lean = DEPTH[0] * deepest;
      const wallTop = y - DOWN + 0.06;

      for (let col = cols[0]; col <= cols[1]; col++) {
        const x = shift + col * ACROSS;
        if (x > halfX + 0.2 || x + ACROSS + lean < -halfX) continue;
        const own = rolls(placeAt(row, col), 14);
        const furnished = own[0] < rooms;
        const soft = softs[wrap(col * 2 + row * 3 + tint, softs.length)];
        const wall = night ? lerpColor(toned(look, bg, 0.24), soft, 0.24) : lerpColor(bg, soft, single ? 0.5 : 0.62);
        // ── Floor boards run away from us
        const floor = lerpColor(floorBase, col % 2 ? ink : pale, 0.06);
        pen.poly(floor, [[x, y], [x + ACROSS, y], [x + ACROSS + lean, back], [x + lean, back]], 0);
        pen.stroke(lerpColor(floor, night ? pale : ink, 0.13), 0.007, (c) => {
          for (let k = 0; k < 9; k++) {
            const bx = x + (k / 9) * ACROSS;
            c.moveTo(bx, y);
            c.lineTo(bx + lean, back);
            const t = 0.2 + ((k * 0.37) % 0.6);
            c.moveTo(bx + lean * t, mix(y, back, t));
            c.lineTo(bx + ACROSS / 9 + lean * t, mix(y, back, t));
          }
        });
        // ── The back wall with paper, skirting and what hangs on it
        const wx = x + lean;
        const area = (c: Ctx) => c.rect(wx, wallTop, ACROSS, back - wallTop);
        pen.form(wall, area, 0);
        if (furnished) pen.clip(area, () => weave(pen, pick(['stripes', 'dots', 'diamonds', 'leaves', 'flowers', 'zigzag'] as const, own[1]), lerpColor(wall, night ? pale : ink, 0.08), lerpColor(wall, pale, 0.4), [wx, wallTop, wx + ACROSS, back], 0.15));
        pen.flat(night ? lerpColor(wall, pale, 0.3) : white, wx, back - 0.045, ACROSS, 0.045);
        if (own[2] < rooms) {
          const hx = wx + 0.3 + own[3] * 0.6;
          const hy = wallTop + 0.08;
          if (own[4] < 0.45) {
            pen.box(white, hx - 0.17, hy, 0.34, 0.34);
            pen.flat(night ? near(look, 225, 0.2) : near(look, 205, 0.8), hx - 0.14, hy + 0.03, 0.28, 0.28);
            pen.disc(night ? white : near(look, 45, 0.86), hx + 0.06, hy + 0.12, 0.045);
            pen.line(white, 0.022, [hx, hy], [hx, hy + 0.33]);
            for (const s of [-1, 1]) pen.poly(pick(paints, own[5]), [[hx + s * 0.2, hy - 0.03], [hx + s * 0.09, hy - 0.03], [hx + s * 0.16, hy + 0.16], [hx + s * 0.13, hy + 0.37], [hx + s * 0.23, hy + 0.37]], 0.008);
          } else for (const [k, [dx, dy, w, h]] of ([[-0.2, 0.02, 0.18, 0.24], [0.04, 0.05, 0.2, 0.15]] as const).entries()) {
            pen.box(k ? woods[0] : ink, hx + dx, hy + dy, w, h);
            pen.box(softs[wrap(col + k, softs.length)], hx + dx + 0.022, hy + dy + 0.022, w - 0.044, h - 0.044, 0, 0);
            pen.clip((c) => c.rect(hx + dx + 0.022, hy + dy + 0.022, w - 0.044, h - 0.044), () => {
              pen.disc(paints[wrap(col + k + 1, paints.length)], hx + dx + w * 0.4, hy + dy + h * 0.45, 0.045);
              pen.disc(paints[wrap(col + k + 3, paints.length)], hx + dx + w * 0.7, hy + dy + h * 0.98, 0.09, 0.06);
            });
          }
        }
        // ── The rug
        const rug = paints[wrap(col * 3 + row + tint, paints.length)];
        if (own[6] < 0.35 + rooms * 0.6) {
          const rugAt = (a: number, b: number): Dot => [x + 0.2 + a * 1.08 + b * DEPTH[0] * 1.1, y - 0.12 + b * DEPTH[1] * 1.1];
          const corners = [rugAt(0, 0), rugAt(1, 0), rugAt(1, 1), rugAt(0, 1)];
          const base = night ? toned(look, rug, 0.4) : lerpColor(rug, pale, 0.12);
          const mark = distinct(base, [softs[wrap(col + row, softs.length)], white, ink], 90);
          pen.poly(base, corners, 0.01);
          pen.clip((c) => {
            for (const corner of corners) c.lineTo(...corner);
            c.closePath();
          }, () => {
            ctx.save();
            ctx.transform(1, 0, DEPTH[0] / DEPTH[1], 1, x + 0.2 - ((y - 0.12) * DEPTH[0]) / DEPTH[1], 0);
            weave(pen, pick(['diamonds', 'zigzag', 'argyle', 'checks', 'rings', 'scales', 'bands', 'nordic'] as const, own[7]), mark, lerpColor(mark, base, 0.4), [-0.1, y - 0.55, 1.2, y - 0.08], 0.13);
            ctx.restore();
          });
          pen.stroke(mark, 0.02, (c) => {
            for (const corner of [rugAt(0.03, 0.06), rugAt(0.97, 0.06), rugAt(0.97, 0.94), rugAt(0.03, 0.94), rugAt(0.03, 0.06)]) c.lineTo(...corner);
          });
        }
        // ── A thin wall between two rooms, low enough to look over
        const low = 0.17;
        pen.poly(night ? lerpColor(wall, pale, 0.2) : lerpColor(wall, white, 0.4), [[x, y], [x, y - low], [x + lean, back - low], [x + lean, back]], 0.01);
        pen.line(white, 0.03, [x, y - low], [x + lean, back - low], [x + lean, wallTop]);
      }

      // ── Furniture and people, over the walls so that nobody is cut
      for (let col = cols[0]; col <= cols[1]; col++) {
        const x = shift + col * ACROSS;
        if (x > halfX + 0.4 || x + ACROSS + 0.8 < -halfX) continue;
        const own = rolls(placeAt(row, col, 1), 8);
        const rug = paints[wrap(col * 3 + row + tint, paints.length)];
        const wood = woods[wrap(col + row, woods.length)];
        const paint = distinct(rug, [paints[wrap(col + row * 2 + 2, paints.length)], ...paints, pale], 90);
        const inside = deep(look, wood, 0.5);
        const wearFor = (k: number, child = false): Wear => {
          const roll = crowdAt(row, col, k);
          const wear = wearOf(look, roll, k % 2 ? rug : wood, [...paints, ...softs]);
          const h = roll();
          wear.child = child;
          if (child && wear.style === 6) wear.style = 4;
          wear.hat = h < 0.14 ? 'band' : h < 0.24 ? 'cap' : h < 0.32 ? 'scarf' : 'none';
          return wear;
        };
        const man = (p: Pen, k: number, px: number, py: number, size: number, pose: Pose, extra: Extras = {}, mirror = false, child = false) => {
          p.disc(withAlpha(ink, 0.2), px + 0.02, py, size * 0.24, size * 0.05);
          p.at(px, py, size, (q) => drawPerson(q, wearFor(k, child), pose, extra), 0, mirror, 0.02);
        };
        const heart = (p: Pen, hx: number, hy: number, s: number) => p.form(near(look, 355, 0.52), (c) => MOTIFS.hearts(c, hx, hy, s, 0, 0), 0.01);
        const huff = (p: Pen, hx: number, hy: number) => p.curve(night ? pale : ink, 0.016, Array.from({ length: 26 }, (_, i) => polar(0.01 + i * 0.0026, i * 0.7, hx + i * 0.003, hy)));
        const key = (h: Pen) => h.line(metal, 0.022, [0, 0.04], [0, -0.14], [0.08, -0.14]);
        const scene = own[0] < mishaps + 0.04 ? MISHAPS[wrap(col * order + row * stride + sceneShift, MISHAPS.length)] : pick(NEAT, own[1]);

        // ── Loose parts at the front edge
        const parts = rolls(partsAt(row, col), 10);
        for (const k of [0, 1, 2]) {
          if (parts[k] > 0.4 + mishaps * 0.5) continue;
          const px = x + 0.24 + k * 0.42 + parts[3 + k] * 0.2;
          const kind = Math.floor(parts[6 + k] * 5);
          const fy = y - 0.035 - parts[3 + k] * 0.03;
          if (kind === 0) block(pen, woods[wrap(k + col + 1, woods.length)], [px, -fy, 0], [0.34, 0.025, 0.12], 0.008);
          else if (kind === 1) screw(pen, metal, px, fy - 0.02, 0.17, 1.3 + parts[3 + k]);
          else if (kind === 2) for (const j of [0, 1, 2]) pen.limb(woods[0], [[px + j * 0.08, fy + (j % 2) * 0.03], [px + j * 0.08 + 0.05, fy - 0.03 + (j % 2) * 0.03]], [0.015, 0.015], 0.008);
          else if (kind === 3) for (const j of [0, 1]) screw(pen, metal, px + j * 0.12, fy - 0.03, 0.15, 1.9 - j * 0.9);
          else pen.line(metal, 0.022, [px, fy], [px + 0.13, fy - 0.03], [px + 0.15, fy - 0.08]);
        }

        // The scene stands in the middle of the room
        pen.at(x + 0.98, y - 0.2, partSize, (p) => {
          const S = 0.68;
          if (scene === 'couple') {
            shelf(p, wood, inside, [-0.24, 0, 0.5], [0.46, 0.52, 0.24], [0.62]);
            p.at(0.02, -0.34, 1, (q) => block(q, wood, [-0.1, 0, 0], [0.42, 0.035, 0.2]), 0.36);
            man(p, 0, -0.34, 0.06, S, POSES.sulk, {}, true);
            man(p, 1, 0.36, 0.06, S, POSES.sulk);
            huff(p, -0.42, -0.42);
            huff(p, 0.5, -0.42);
          } else if (scene === 'loved') {
            const chair = (q: Pen) => {
              for (const [lx, far] of [[0.04, 0.8], [0.3, 0.8], [0.0, 0], [0.16, 0], [0.31, 0]] as const) block(q, wood, [lx, 0, far * 0.3], [0.035, 0.26, 0.03]);
              block(q, paint, [-0.02, 0.26, 0], [0.4, 0.04, 0.3]);
              block(q, wood, [-0.02, 0.3, 0.28], [0.035, 0.36, 0.03]);
              block(q, wood, [0.34, 0.3, 0.28], [0.035, 0.36, 0.03]);
              for (const h of [0.42, 0.56]) block(q, paint, [0.0, h, 0.28], [0.36, 0.06, 0.03]);
            };
            p.at(-0.05, 0, 1.1, chair);
            man(p, 0, -0.36, 0.06, S, POSES.kneel);
            for (const [hx, hy, s] of [[-0.1, -0.88, 0.07], [0.12, -0.8, 0.05], [0.34, -0.84, 0.04]] as const) heart(p, hx, hy, s);
            man(p, 1, 0.55, -0.02, S, POSES.scratch, {}, true);
          } else if (scene === 'plan') {
            shelf(p, wood, inside, [0.02, 0, 0.5], [0.44, 0.46, 0.24], [0.5]);
            p.poly(wood, [[0.5, -0.02], [0.56, 0], [0.42, -0.5], [0.36, -0.52]]);
            plan(p, -0.6, 0.1, 0.9, white, ink);
            p.at(-0.26, -0.02, 1, (q) => cat(q, pick([ink, near(look, 28, 0.6), white], own[2]), pick([lerpColor(ink, pale, 0.3), near(look, 24, 0.36), card], own[2]), paint));
            man(p, 0, 0.26, 0.09, S, { ...POSES.kneel, hands: [[0.16, 0], [0.24, -0.04]], neck: [0.12, -0.42], mood: 'open' }, {}, true);
            man(p, 1, 0.62, -0.06, S, POSES.scratch, {}, true);
          } else if (scene === 'inside') {
            block(p, paint, [-0.3, 0, 0.3], [0.62, 0.82, 0.3]);
            const [cx, cy] = inRoom(-0.3, 0, 0.3);
            p.line(deep(look, paint, 0.5), 0.014, [cx + 0.31, cy - 0.8], [cx + 0.31, cy - 0.02]);
            for (const s of [0, 1]) p.box(light(look, paint, 0.2), cx + 0.05 + s * 0.31, cy - 0.32, 0.21, 0.26, 0, 0.008);
            // A gap in the door with a face
            p.box(deep(look, paint, 0.8), cx + 0.08, cy - 0.7, 0.46, 0.22, 0.02);
            p.clip((c) => c.rect(cx + 0.08, cy - 0.7, 0.46, 0.22), () => p.at(cx + 0.3, cy - 0.56, 0.115, (h) => drawHead(h, wearFor(0), 0, 'open'), 0, false, 0.12));
            const hand = wearFor(0).skin;
            for (const s of [0.13, 0.47]) for (const k of [0, 1, 2]) p.ball(hand, cx + s + k * 0.022, cy - 0.485, 0.014, 0.024, 0, 0.007);
            man(p, 1, -0.5, 0.08, S, POSES.knock);
            man(p, 2, 0.6, 0.1, S * 0.72, POSES.cheer, {}, false, true);
          } else if (scene === 'shoe') {
            shelf(p, wood, inside, [0.02, 0, 0.34], [0.5, 0.62, 0.24], [0.36, 0.68]);
            p.at(0.12, -0.72, 1, (q) => block(q, paint, [0, 0, 0], [0.5, 0.04, 0.24]), -0.2);
            man(p, 0, -0.2, 0.08, S * 1.05, POSES.hammer, { held: [null, (h) => h.at(0, -0.04, 1, (q) => {
              q.form(paint, (c) => {
                c.moveTo(-0.05, 0.04);
                c.lineTo(-0.05, -0.1);
                c.lineTo(0.02, -0.1);
                c.quadraticCurveTo(0.06, -0.03, 0.2, -0.02);
                c.quadraticCurveTo(0.24, 0.04, 0.18, 0.05);
                c.closePath();
              });
              q.line(ink, 0.025, [-0.05, 0.055], [0.19, 0.06]);
            }, -0.6)] });
            for (const a of [-2.4, -1.9, -1.4]) p.line(near(look, 45, 0.7), 0.02, polar(0.1, a, 0.14, -0.86), polar(0.17, a, 0.14, -0.86));
            man(p, 1, -0.56, 0.06, S * 0.7, POSES.ears, {}, false, true);
          } else if (scene === 'boat') {
            // The box as a ship with a flag
            man(p, 0, -0.08, -0.1, S * 0.74, { ...POSES.cheer, hands: [[-0.2, -1.0], [0.26, -0.72]] }, {}, false, true);
            man(p, 1, 0.24, -0.12, S * 0.7, { ...POSES.look, hands: [[0.12, -0.92], [0.16, -0.9]], mood: 'laugh' }, { held: [null, (h) => h.limb(paint, [[-0.02, 0], [0.16, -0.02]], [0.03, 0.045])] }, false, true);
            p.limb(wood, [[0.5, -0.1], [0.5, -0.8]], [0.014, 0.014]);
            p.poly(paint, [[0.51, -0.79], [0.76, -0.7], [0.51, -0.6]]);
            block(p, card, [-0.38, 0, 0], [0.94, 0.3, 0.26]);
            p.poly(deep(look, card, 0.45), [inRoom(-0.35, 0.3, 0.02), inRoom(0.53, 0.3, 0.02), inRoom(0.53, 0.3, 0.24), inRoom(-0.35, 0.3, 0.24)], 0);
            p.at(-0.08, -0.13, S * 0.74, (q) => q.limb(deep(look, card, 0.45), [[-0.1, -0.2], [0.1, -0.2]], [0.02, 0.02], 0));
            p.poly(card, [[-0.38, -0.3], [-0.56, -0.42], [-0.52, -0.16], [-0.38, 0]]);
            p.poly(card, [[-0.38, -0.3], [0.56, -0.3], [0.56, 0], [-0.38, 0]]);
            for (const k of [0, 1, 2]) p.ball(deep(look, card, 0.5), -0.18 + k * 0.27, -0.16, 0.06);
            p.curve(paint, 0.024, Array.from({ length: 11 }, (_, i): Dot => [-0.46 + i * 0.11, 0.05 + (i % 2) * 0.05]));
          } else if (scene === 'lean') {
            p.at(0.42, 0, 1, (q) => {
              shelf(q, wood, inside, [-0.42, 0, 0], [0.42, 0.96, 0.22], [0.25, 0.5, 0.74]);
              for (const [bx, by, c2] of [[-0.35, -0.29, 0], [-0.28, -0.29, 1], [-0.32, -0.53, 2], [-0.2, -0.53, 3]] as const) q.box(paints[wrap(c2 + col, paints.length)], bx, by - 0.13, 0.055, 0.13, 0, 0.008);
            }, -0.3);
            man(p, 0, -0.4, 0.05, S, POSES.hold);
            man(p, 1, 0.62, 0.08, S * 0.95, POSES.scratch, {}, true);
          } else if (scene === 'table') {
            // All legs point up
            block(p, paint, [-0.34, 0.02, 0.2], [0.8, 0.05, 0.42]);
            for (const [lx, far] of [[-0.31, 0.56], [0.39, 0.56], [-0.31, 0.22], [0.39, 0.22]] as const) if (lx < 0 || far > 0.3) block(p, wood, [lx, 0.07, far], [0.045, 0.36, 0.04]);
            man(p, 0, 0.12, -0.12, S, { ...POSES.sit, mood: 'open' }, { held: [null, key] });
            p.at(-0.44, 0.1, 0.92, (q) => dog(q, near(look, 28, 0.5), paint, wood), 0, true);
            man(p, 1, 0.66, 0.02, S, POSES.scratch, {}, true);
          } else if (scene === 'bed') {
            block(p, wood, [0.44, 0, 0.1], [0.04, 0.46, 0.44]);
            block(p, wood, [-0.44, 0.08, 0.1], [0.88, 0.1, 0.44]);
            p.at(-0.34, -0.24, S, (q) => drawPerson(q, { ...wearFor(0), hat: 'none' }, { hip: [0.5, -0.05], neck: [0.17, -0.05], hands: [[0.5, 0.02], [0.4, 0.06]], feet: [[0.94, -0.02], [0.96, 0.02]], mood: 'sleep' }));
            const quilt: Dot[] = [[-0.02, -0.36], [0.4, -0.36], [0.5, -0.12], [0.04, -0.1], [-0.08, -0.2]];
            p.blob(paint, quilt);
            p.clip((c) => traceSmooth(c, quilt), () => weave(p, 'checks', light(look, paint, 0.6), pale, [-0.2, -0.5, 0.6, 0], 0.09));
            for (const [k, zx] of [0.0, 0.1, 0.22].entries()) p.ball(white, -0.34 + zx, -0.5 - k * 0.12, 0.028 + k * 0.014);
            // One leg is missing, books help out
            for (const k of [0, 1]) p.box(paints[wrap(k + col, paints.length)], 0.26, -0.035 - k * 0.035, 0.2, 0.035, 0, 0.008);
            block(p, wood, [-0.42, 0, 0.12], [0.06, 0.08, 0.05]);
            man(p, 1, 0.68, 0.08, S, { ...POSES.look, mood: 'puff' }, { held: [null, key] }, true);
          } else if (scene === 'drawers') {
            block(p, wood, [-0.24, 0, 0.36], [0.5, 0.72, 0.26]);
            const [dx, dy] = inRoom(-0.24, 0, 0.36);
            for (const [k, out] of [0.3, 0.17, 0.05].entries()) {
              const top = dy - 0.24 - k * 0.23;
              p.box(inside, dx + 0.03, top, 0.44, 0.19, 0, 0.008);
              const [ox, oy] = [-DEPTH[0] * out, -DEPTH[1] * out];
              p.poly(deep(look, paint, 0.2), [[dx + 0.47, top + 0.01], [dx + 0.47 + ox, top + 0.01 + oy], [dx + 0.47 + ox, top + 0.17 + oy], [dx + 0.47, top + 0.17]], 0.008);
              p.poly(deep(look, wood, 0.35), [[dx + 0.03, top + 0.01], [dx + 0.47, top + 0.01], [dx + 0.47 + ox, top + 0.01 + oy], [dx + 0.03 + ox, top + 0.01 + oy]], 0.008);
              p.box(paint, dx + 0.03 + ox, top + 0.01 + oy, 0.44, 0.16, 0.01);
              p.ball(metal, dx + 0.25 + ox, top + 0.09 + oy + (k === 1 ? 0.05 : 0), 0.024);
            }
            p.at(dx + 0.24, dy - 0.75, 0.86, (q) => cat(q, white, card, near(look, 6, 0.5)));
            man(p, 0, -0.5, 0.1, S, POSES.scratch);
            man(p, 1, 0.58, 0.12, S * 0.7, { ...POSES.cheer, mood: 'open' }, {}, false, true);
          } else if (scene === 'last') {
            // Everything is sorted and one screw is missing
            for (const k of [0, 1, 2, 3]) block(p, woods[wrap(k, woods.length)], [-0.5 + k * 0.03, 0.03 * k, 0.55], [0.7 - k * 0.07, 0.03, 0.3], 0.009);
            for (const k of [0, 1, 2, 3, 4, 5]) if (k !== 4) screw(p, metal, -0.36 + k * 0.13, 0.03, 0.2, 0);
            p.ctx.setLineDash([0.03, 0.03]);
            p.stroke(night ? pale : ink, 0.012, (c) => c.ellipse(0.16, 0.06, 0.055, 0.09, 0, 0, TAU));
            p.ctx.setLineDash([]);
            man(p, 0, -0.42, 0.12, S, { ...POSES.kneel, neck: [0.1, -0.48], hands: [[0.2, -0.02], [0.32, -0.3]], mood: 'open' }, { held: [null, (h) => {
              h.line(wood, 0.03, [0, 0], [0.03, -0.09]);
              h.ball(withAlpha(near(look, 205, 0.86), 0.8), 0.05, -0.17, 0.08, 0.08, 0, 0.022);
            }] });
            man(p, 1, 0.52, 0.02, S, { ...POSES.cheer, hands: [[-0.26, -0.7], [0.26, -0.7]], arms: [1, -1], mood: 'puff' });
          } else if (scene === 'crooked') {
            p.at(0.02, -0.12, 1, (q) => {
              shelf(q, wood, inside, [-0.3, 0, 0], [0.56, 0.72, 0.24], [0.4]);
              q.poly(paint, [[-0.3, -0.72], [-0.54, -0.62], [-0.54, 0.08], [-0.3, 0]]);
              q.poly(paint, [[0.26, -0.5], [0.52, -0.62], [0.56, 0.02], [0.27, 0.12]]);
              q.ball(metal, -0.5, -0.26, 0.02);
              q.ball(metal, 0.32, -0.16, 0.02);
              q.at(-0.02, -0.04, S * 0.72, (r) => drawPerson(r, wearFor(2, true), { ...POSES.sit, face: 0, neck: [0, -0.36], feet: [[-0.14, 0], [0.14, 0]], hands: [[-0.2, -0.5], [0.2, -0.5]], arms: [-1, 1], mood: 'laugh' }));
            }, 0.09);
            man(p, 0, -0.56, 0.14, S, { ...POSES.look, mood: 'open' }, { held: [null, key] });
            man(p, 1, 0.68, 0.1, S, POSES.hold, {}, true);
          } else {
            shelf(p, wood, inside, [-0.12, 0, 0.5], [0.56, 0.72, 0.24], [0.34, 0.68]);
            const [sx, sy] = inRoom(-0.12, 0, 0.5);
            for (let k = 0; k < 12; k++) p.box(paints[wrap(k * 2 + col, paints.length)], sx + 0.05 + (k % 6) * 0.07, sy - (k < 6 ? 0.245 : 0.49) - 0.14 - (k % 3) * 0.015, 0.055, 0.14 + (k % 3) * 0.015, 0, 0.007);
            p.ball(near(look, 120, 0.44), sx + 0.14, sy - 0.12, 0.08, 0.07);
            p.box(paint, sx + 0.09, sy - 0.1, 0.1, 0.07);
            block(p, wood, [-0.5, 0, 0], [0.26, 0.17, 0.2]);
            man(p, 0, -0.34, 0, S, POSES.cup, { held: [null, (h) => (scene === 'tea' ? h.box(white, -0.01, -0.07, 0.09, 0.08, 0.02) : h.poly(white, [[-0.1, -0.1], [0.02, -0.02], [0.13, -0.1], [0.13, 0.06], [0.02, 0.12], [-0.1, 0.06]]))] });
            p.at(0.4, 0.06, 0.8, (q) => cat(q, near(look, 28, 0.6), near(look, 24, 0.36), paint));
          }
        }, 0, false, 0.012);
      }
      // The edge of the floor
      pen.flat(night ? lerpColor(floorBase, ink, 0.4) : lerpColor(floorBase, ink, 0.32), -halfX - 0.1, y, halfX * 2 + 0.2, 0.065);
    }
    ctx.restore();
  },
};
