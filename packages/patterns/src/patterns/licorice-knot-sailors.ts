import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ropeSize', label: 'Rope Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knotKinds', label: 'Knot Kinds', min: 3, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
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

// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const STAND: Pose = { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.15, -0.45], [0.15, -0.45]], feet: [[-0.06, 0], [0.06, 0]], face: 0 };

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** The strong tones of a picture, with a grey step for each when there is one colour only */
interface Tones {
  line: string;
  white: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  coral: string;
  bright: readonly string[];
}
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const [red, gold, blue, green, plum, coral] = single
    ? [by(0.45), by(0.86), by(0.3), by(0.6), by(0.38), by(0.74)]
    : [near(look, 4, 0.5), near(look, 44, 0.7), near(look, 210, 0.42), near(look, 155, 0.48), near(look, 300, 0.44), near(look, 18, 0.66)];
  return {
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    red, gold, blue, green, plum, coral,
    bright: [red, gold, blue, coral, green, plum],
  };
}
/** A person or an animal at a place of the plane */
const put = (pen: Pen, x: number, y: number, size: number, draw: (pen: Pen) => void, mirror = false, turn = 0) => pen.at(x, y, size, draw, turn, mirror, 0.024);

// ── Knots ─────────

const COL_WIDTH = 1.62;
const ROW_HEIGHT = 1.32;
const STEP = 0.022;

interface Strand {
  /** Places at equal distances along the rope */
  spots: Dot[];
  /** Where it lies on top, as numbers of places */
  over: number[];
  /** Height of the middle of the rope at the top of the knot */
  seat: number;
}

const around = (count: number, at: (t: number) => Dot): Dot[] => Array.from({ length: count }, (_, i) => at(i / count));
/** A closed line with lobes, one of them at the bottom */
const lobed = (lobes: number, rounds: number, depth: number) => around(lobes * 16, (t) => polar(1 + depth * Math.cos(t * TAU * lobes), t * TAU * rounds + Math.PI / 2));

/** Closed lines that start at the bottom and go to the right */
const KNOTS: readonly (() => Dot[])[] = [
  () => lobed(3, -2, 0.52),
  () => lobed(5, -2, 0.34),
  () => lobed(4, -3, 0.56),
  // A heart
  () => around(48, (t) => {
    const a = Math.PI + t * TAU;
    return [-(Math.sin(a) ** 3) * 1.1, -(0.82 * Math.cos(a) - 0.3 * Math.cos(2 * a) - 0.12 * Math.cos(3 * a))];
  }),
  // A mat
  () => around(72, (t) => [Math.sin(t * TAU * 2), Math.cos(t * TAU * 3)]),
  // A bow
  () => [[0, 0.9], [0.5, 0.45], [0.85, -0.3], [0.5, -0.85], [0.1, -0.3], [-0.35, 0.3], [-0.85, 0.42], [-1.05, -0.1], [-0.6, -0.3], [0, -0.06], [0.6, 0.2], [1.05, 0.0], [0.85, -0.5], [0.3, -0.35], [-0.1, -0.2], [-0.5, -0.85], [-0.85, -0.55], [-0.5, 0.45]],
  () => lobed(5, -3, 0.5),
  // One loop in another
  () => around(56, (t) => {
    const a = t * TAU * 2 + Math.PI / 2;
    return polar(1 + 0.42 * Math.cos(t * TAU), -a + Math.PI, 0, 0.35 * Math.cos(t * TAU));
  }),
];

function strandOf(kind: number): Strand {
  const raw = KNOTS[kind]();
  const xs = raw.map(([x]) => x);
  const ys = raw.map(([, y]) => y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const loop = raw.map(([x, y]): Dot => [((x - (x0 + x1) / 2) / (x1 - x0)) * 0.94, ((y - y1) / (y1 - y0)) * 0.84]);
  // The lobe at the bottom opens, and its ends cross on their way out
  const cut = Math.round(loop.length * [0.075, 0.05, 0.05, 0.13, 0.05, 0.06, 0.05, 0.08][kind]);
  const open: Dot[] = [[-COL_WIDTH / 2, 0], [-0.5, 0], [-0.14, -0.03], ...loop.slice(cut, loop.length - cut + 1), [0.14, -0.03], [0.5, 0], [COL_WIDTH / 2, 0]];
  const fine = sampleLimb(open, [1], 10);
  const spots: Dot[] = [];
  let rest = 0;
  for (let i = 1; i < fine.length; i++) {
    const [a, b] = [fine[i - 1], fine[i]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; rest < far; rest += STEP) spots.push(between([a[0], a[1]], [b[0], b[1]], rest / Math.max(far, 1e-6)));
    rest -= far;
  }
  spots.push([COL_WIDTH / 2, 0]);
  // Every crossing, once for each of the two parts that meet
  const met: { at: number; key: number }[] = [];
  for (let i = 0; i < spots.length - 1; i++) for (let j = i + 4; j < spots.length - 1; j++) {
    const [a, b, c, d] = [spots[i], spots[i + 1], spots[j], spots[j + 1]];
    if (Math.abs(a[0] - c[0]) + Math.abs(a[1] - c[1]) > STEP * 3) continue;
    const side = (p: Dot, q: Dot, r: Dot) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) met.push({ at: i, key: j }, { at: j, key: i });
  }
  const over = met.sort((a, b) => a.at - b.at).filter((_, i) => i % 2 === 0).map(({ at }) => at);
  return { spots, over, seat: Math.min(...spots.filter(([x]) => Math.abs(x) < 0.07).map(([, y]) => y)) };
}

interface Sweet {
  base: string;
  twist: string;
  /** Share of the rope that the twist covers */
  share: number;
  shine: string;
}
/** A twisted sweet between two of the places of a rope */
function rope(pen: Pen, spots: readonly Dot[], from: number, to: number, w: number, { base, twist, share, shine }: Sweet, edge: string) {
  const { ctx, pixel } = pen;
  const [first, last] = [Math.max(0, from), Math.min(spots.length - 1, to)];
  const stride = pixel > 110 ? 1 : 3;
  const path = () => {
    ctx.beginPath();
    for (let i = first; i < last; i += stride) ctx.lineTo(...spots[i]);
    ctx.lineTo(...spots[last]);
  };
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  path();
  ctx.strokeStyle = edge;
  ctx.lineWidth = w + Math.max(0.024, 2 / pixel);
  ctx.stroke();
  ctx.strokeStyle = base;
  ctx.lineWidth = w;
  ctx.stroke();
  const every = Math.max(4, Math.round((w * 0.62) / STEP));
  const thick = every * STEP * share;
  ctx.fillStyle = twist;
  ctx.beginPath();
  for (let i = Math.ceil((first + 1) / every) * every; i < last; i += every) {
    const [a, b] = [spots[i - 1], spots[i + 1]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [tx, ty] = [(b[0] - a[0]) / far, (b[1] - a[1]) / far];
    const [x, y] = spots[i];
    const h = w * 0.5;
    const lean = w * 0.3;
    ctx.moveTo(x - ty * h + tx * lean, y + tx * h + ty * lean);
    ctx.lineTo(x - ty * h + tx * (lean + thick), y + tx * h + ty * (lean + thick));
    ctx.lineTo(x + ty * h + tx * (thick - lean), y - tx * h + ty * (thick - lean));
    ctx.lineTo(x + ty * h - tx * lean, y - tx * h - ty * lean);
    ctx.closePath();
  }
  ctx.fill();
  ctx.save();
  ctx.translate(-w * 0.1, -w * 0.16);
  path();
  ctx.strokeStyle = shine;
  ctx.lineWidth = Math.max(w * 0.13, 0.7 / pixel);
  ctx.stroke();
  ctx.restore();
}
const straight = (a: Dot, b: Dot): Dot[] => {
  const count = Math.max(2, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP));
  return Array.from({ length: count + 1 }, (_, i) => between(a, b, i / count));
};

// ── The crew ─────────

/** A round cap with a ribbon, on a head with a radius of one */
function sailorCap(pen: Pen, cloth: string, band: string) {
  pen.limb(band, [[-0.86, -0.5], [-1.2, -0.2], [-1.24, 0.24]], [0.08, 0.09, 0.11]);
  pen.ball(cloth, 0, -1.02, 1.0, 0.4);
  pen.box(band, -0.86, -0.92, 1.72, 0.38, 0.1);
  pen.ball(band, 0, -1.42, 0.17);
}
/** Cheeks full of sweets */
const chewing = (pen: Pen, skin: string, line: string) => {
  for (const s of [-1, 1]) pen.ball(skin, s * 0.62, 0.36, 0.42, 0.38);
  pen.disc(line, 0, 0.5, 0.1);
};

/** Half a unit wide, looks to the right */
function parrot(pen: Pen, body: string, wing: string, beak: string, feet: string, { line, white, gold }: Tones) {
  pen.limb(wing, [[-0.12, -0.3], [-0.34, -0.08], [-0.46, 0.12]], [0.09, 0.08, 0.03]);
  for (const x of [-0.07, 0.09]) {
    pen.limb(feet, [[x, -0.16], [x, -0.05]], [0.026, 0.026]);
    pen.limb(feet, [[x - 0.07, -0.02], [x + 0.11, -0.02]], [0.034, 0.034]);
  }
  pen.blob(body, [[0.02, -0.9], [0.2, -0.72], [0.22, -0.4], [0.1, -0.14], [-0.12, -0.16], [-0.24, -0.42], [-0.16, -0.76]]);
  pen.blob(wing, [[-0.14, -0.6], [0.04, -0.5], [0.02, -0.28], [-0.2, -0.1], [-0.27, -0.36]]);
  pen.curve(gold, 0.04, [[-0.16, -0.3], [-0.08, -0.26], [0, -0.32]]);
  pen.blob(beak, [[0.13, -0.84], [0.3, -0.8], [0.35, -0.64], [0.27, -0.56], [0.25, -0.65], [0.13, -0.66]]);
  pen.disc(white, 0.07, -0.74, 0.066);
  pen.disc(line, 0.085, -0.745, 0.034);
}

// scheme-mode: semantic — bg tints the pale sails, foregrounds for the sweets and the crew
export const licoriceKnotSailors: PatternGenerator = {
  name: 'licorice-knot-sailors',
  displayName: 'Licorice Knot Sailors',
  description:
    'The ship has loaded liquorice by mistake, and now every rope is a sweet. The anchor hangs on a toffee, somebody has eaten the ladder, two sailors stick to their knots for ever, and the parrot leaves black feet.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ropeSize = getParam(options, paramDefs, 'ropeSize');
    const knots = getParam(options, paramDefs, 'knotKinds');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tones = tonesOf(look);
    const { line, white, red, gold, blue, green, plum, coral, bright } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.32, 86);
    const own = forkRand(rand);
    const [slideX, slideY, firstKnot, firstSweet, firstGag, firstRest] = rolls(own, 6);
    const knotDeck = deckOf(own, 8);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.012);
    const by = (level: number) => lerpColor(ink, pale, level);

    const [offX, offY] = [(slideX - 0.5) * COL_WIDTH, (slideY - 0.5) * 0.7 + 0.55];
    const ground = single ? by(night ? 0.3 : 0.94) : lerpColor(near(look, 205, night ? 0.36 : 0.9), bg, 0.15);
    const seam = lerpColor(ground, night ? pale : ink, 0.07);
    const black = lerpColor(line, ink, 0.4);
    const w = 0.125 * ropeSize;
    const sweets: readonly Sweet[] = [
      { base: black, twist: lerpColor(black, pale, 0.3), share: 0.34, shine: lerpColor(black, pale, 0.55) },
      { base: single ? by(0.55) : red, twist: single ? by(0.36) : lerpColor(red, ink, 0.36), share: 0.36, shine: lerpColor(red, white, 0.55) },
      { base: white, twist: single ? by(0.4) : red, share: 0.52, shine: white },
      { base: black, twist: single ? by(0.72) : gold, share: 0.4, shine: lerpColor(black, pale, 0.55) },
      { base: single ? by(0.8) : coral, twist: black, share: 0.4, shine: lerpColor(coral, white, 0.6) },
    ];
    const edges = sweets.map(({ base }) => (night && base === black ? lerpColor(ink, pale, 0.06) : deep(look, base, 0.72)));
    const strands = Array.from({ length: 8 }, (_, i) => strandOf(i));

    // Sails in the distance
    for (const i of repeats(offX, 0.54, hx)) {
      pen.flat(i % 2 ? seam : ground, offX + i * 0.54, -hy - 0.1, 0.54, hy * 2 + 0.2);
      pen.line(lerpColor(seam, night ? pale : ink, 0.06), 0.008, [offX + i * 0.54 + 0.03, -hy], [offX + i * 0.54 + 0.03, hy]);
    }

    const sailor = (row: number, col: number, salt: number): Wear => {
      const rand2 = wearAt(row, col, salt);
      const wear = wearOf(look, rand2, ground, bright);
      const striped = distinct(ground, [white, blue], 40);
      const trim = distinct(striped, [[blue, red, line, green][wrap(col + row + salt, 4)], blue, white], 90);
      return { ...wear, top: striped, trim, cloth: 1, low: distinct(striped, [[line, blue, red, plum][wrap(col * 2 + salt, 4)], line, white], 80), legs: wear.legs === 'skirt' ? 'shorts' : wear.legs };
    };
    const capOf = (at: number) => (head: Pen) => sailorCap(head, white, [blue, red, line][wrap(at, 3)]);

    for (const row of repeats(offY, ROW_HEIGHT, hy, 1.2)) {
      const y0 = row * ROW_HEIGHT + offY;
      const shift = offX + (wrap(row, 2) - 0.5) * 0.36;
      const sweetOf = (at: number) => wrap(at + Math.floor(firstSweet * 5), 5);
      const rowSweet = sweetOf(row * 2);
      const upper = sweetOf((row - 1) * 2);
      for (const col of repeats(shift, COL_WIDTH, hx, 1)) {
        const place = col + row * 2;
        const roll = rolls(cellAt(row, col), 8);
        const strand = strands[knotDeck[wrap(place + Math.floor(firstKnot * 8), knots)]];
        const sweet = sweets[rowSweet];
        const rest = wrap(col + row * 3 + Math.floor(firstRest * 4), 4);
        const there = roll[0] < crew || rest === 2;

        pen.at(shift + col * COL_WIDTH, y0, 1, (p) => {
          const wear = sailor(row, col, 1);
          // Looks out of the knot
          if (rest === 1 && there) put(p, 0, -0.03, 0.58, (q) => drawPerson(q, wear, { ...STAND, hands: [[-0.2, -0.74], [0.2, -0.74]], arms: [-1, 1], mood: 'laugh' }, { head: capOf(place) }));
          rope(p, strand.spots, 0, strand.spots.length - 1, w, sweet, edges[rowSweet]);
          const reach = Math.ceil((w * 0.86) / STEP);
          for (const at of strand.over) rope(p, strand.spots, at - reach, at + reach, w, sweet, edges[rowSweet]);
          const seat = strand.seat - w * 0.5;
          if (!there) return;
          if (rest === 0) {
            // Sits on top and has a bite
            put(p, 0, seat, 0.5, (q) => drawPerson(q, wear, { hip: [0, -0.07], neck: [0.02, -0.4], hands: [[-0.04, -0.46], [0.14, -0.44]], feet: [[-0.12, 0.2], [0.14, 0.18]], face: 0, mood: 'smile', legs: [1, -1] }, {
              head: capOf(place),
              held: [null, (h) => h.limb(sweets[sweetOf(place + 1)].base, [[-0.07, -0.02], [0.06, 0.03], [0.1, 0.16]], [0.03, 0.03, 0.03])],
            }));
          } else if (rest === 2) {
            // Sticks for ever
            const side = roll[1] < 0.5 ? -1 : 1;
            put(p, side * 0.49, w * -0.5, 0.56, (q) => {
              const hands: [Dot, Dot] = [[-0.36, -0.86], [-0.3, -0.62]];
              for (const [i, [x, y]] of hands.entries()) for (const k of [-1, 0, 1]) q.curve(sweets[rowSweet].base, 0.03, [[x, y], [x - 0.08, y + 0.03 + k * 0.02], [x - 0.24, y + k * 0.08 + i * 0.03]]);
              drawPerson(q, wear, { hip: [0.1, -0.41], neck: [0.03, -0.73], hands, feet: [[-0.1, 0], [0.12, 0]], face: -1, nod: 0.25, mood: 'puff' }, { head: capOf(place) });
            }, side < 0);
          } else {
            // The parrot with the black feet
            const tone = distinct(ground, [[red, green, blue, gold][wrap(place, 4)], line], 60);
            put(p, 0, seat, 0.62, (q) => parrot(q, tone, distinct(tone, [[gold, red, coral, blue][wrap(place, 4)], white], 70), distinct(tone, [gold, line], 70), black, tones), roll[2] < 0.5);
          }
        });

        // ── Between two knots ─────────
        const gx = shift + (col + 0.5) * COL_WIDTH;
        const gag = wrap(col * 2 + row * 3 + Math.floor(firstGag * 6), 6);
        const here = roll[3] < crew;
        pen.at(gx, y0, 1, (p) => {
          const top = -ROW_HEIGHT + w * 0.4;
          const deck = -w * 0.5;
          const wear = sailor(row, col, 2);
          const hang = sweets[upper];
          const strip = (from: Dot, to: Dot, thick = 0.07) => {
            const spots = straight(from, to);
            rope(p, spots, 0, spots.length - 1, thick, hang, edges[upper]);
          };
          if (gag === 0) {
            // The anchor hangs on a sweet
            const toffee = [gold, coral, green][wrap(place, 3)];
            for (const s of [-1, 1]) p.poly(lerpColor(toffee, white, 0.35), [[0, top + 0.17], [s * 0.09, top + 0.02 + (s < 0 ? 0 : 0.27)], [s * -0.09, top + 0.02 + (s < 0 ? 0 : 0.27)]]);
            p.ball(toffee, 0, top + 0.17, 0.11, 0.09);
            p.arc(white, 0.022, 0, top + 0.17, 0.05, 0, 4.4);
            const metal = distinct(ground, [blue, line], 70);
            p.at(0, top + 0.35, 1, (a) => {
              a.arc(metal, 0.035, 0, 0, 0.045, 0, TAU);
              a.limb(metal, [[0, 0.05], [0, 0.4]], [0.028, 0.034]);
              a.limb(metal, [[-0.1, 0.1], [0.1, 0.1]], [0.024, 0.024]);
              a.limb(metal, [[-0.2, 0.24], [-0.13, 0.37], [0, 0.42], [0.13, 0.37], [0.2, 0.24]], [0.012, 0.034, 0.04, 0.034, 0.012]);
              for (const s of [-1, 1]) a.poly(metal, [[s * 0.23, 0.17], [s * 0.25, 0.31], [s * 0.13, 0.25]]);
            }, (roll[4] - 0.5) * 0.2);
            if (here) put(p, 0, deck, 0.44, (q) => drawPerson(q, wear, { ...STAND, hands: [[-0.17, -1.02], [0.17, -1.02]], arms: [1, -1], mood: 'open' }, { head: capOf(place) }));
          } else if (gag === 1) {
            // Somebody has eaten the ladder
            strip([-0.14, top], [-0.14, top + 0.46]);
            strip([0.14, top], [0.14, top + 0.3]);
            for (const y of [0.12, 0.27]) strip([-0.14, top + y], [0.14, top + y], 0.055);
            for (const [x, y] of [[-0.14, 0.47], [0.14, 0.31]] as const) for (const k of [-1, 0, 1]) p.disc(ground, x + k * 0.03, top + y + 0.012, 0.022);
            if (here) put(p, 0, deck, 0.6, (q) => drawPerson(q, { ...wear, build: 1.4 }, { ...STAND, hands: [[-0.1, -0.52], [0.24, -0.72]], arms: [1, 1], mood: 'shut' }, {
              head: (h) => {
                chewing(h, wear.skin, line);
                capOf(place)(h);
              },
              held: [null, (h) => h.limb(hang.base, [[-0.05, 0], [0.11, -0.05]], [0.036, 0.036])],
            }));
          } else if (gag === 2) {
            // On tiptoe for the end of a rope
            strip([0.02, top], [0.02, -0.6]);
            if (here) put(p, -0.06, deck, 0.56, (q) => drawPerson(q, wear, { hip: [-0.02, -0.46], neck: [-0.02, -0.78], hands: [[0.02, -1.14], [0.14, -1.02]], feet: [[-0.1, -0.02], [0.04, -0.02]], face: 1, nod: -0.2, mood: 'laugh' }, { head: capOf(place) }));
          } else if (gag === 3) {
            // The ship is steered with a liquorice wheel
            const wheel = sweets[sweetOf(place + 1)];
            p.limb(gold, [[0.12, deck], [0.12, -0.36]], [0.05, 0.035]);
            if (here) put(p, -0.14, deck, 0.6, (q) => drawPerson(q, wear, { hip: [-0.05, -0.45], neck: [-0.02, -0.77], hands: [[0.24, -0.84], [0.22, -0.5]], feet: [[-0.14, 0], [0.04, 0]], face: 1, mood: 'smile' }, { head: capOf(place) }));
            p.at(0.13, -0.42, 0.2, (q) => {
              for (let i = 0; i < 8; i++) q.limb(gold, [polar(0.8, i * TAU / 8), polar(1.3, i * TAU / 8)], [0.07, 0.11]);
              q.ball(wheel.base, 0, 0, 1);
              q.stroke(wheel.twist, 0.16, (c) => {
                for (let i = 0; i <= 44; i++) c.lineTo(...polar(0.92 * (1 - i / 46), (i / 44) * TAU * 3));
              });
            }, roll[5] * TAU, false, 0.05);
          } else if (gag === 4) {
            // Mixed sweets, and a nap
            const block = (x: number, y: number, k: number) => {
              const [a, b] = [[coral, white, gold][wrap(k, 3)], [black, black, black][wrap(k, 3)]];
              for (let i = 0; i < 5; i++) p.flat(i % 2 ? b : a, x - 0.1, y - 0.18 + i * 0.036, 0.2, 0.037);
              p.stroke(line, 0.012, (c) => c.roundRect(x - 0.1, y - 0.18, 0.2, 0.18, 0.012));
            };
            block(-0.2, deck, 0);
            block(0.02, deck, 1);
            block(0.24, deck, 2);
            p.ball(coral, -0.09, deck - 0.27, 0.095);
            for (let i = 0; i < 9; i++) p.disc(white, ...polar(0.03 + (i % 3) * 0.026, i * 2.4, -0.09, deck - 0.27), 0.011);
            block(0.13, deck - 0.18, 0);
            if (here) put(p, 0.13, deck - 0.36, 0.5, (q) => drawPerson(q, wear, { hip: [0, -0.07], neck: [-0.03, -0.4], hands: [[-0.12, -0.16], [0.12, -0.16]], feet: [[-0.1, 0.22], [0.12, 0.2]], face: 0, nod: -0.2, mood: 'sleep', legs: [1, -1] }, { head: capOf(place) }));
          } else {
            // A swing, tied with great confidence
            strip([-0.17, top], [-0.17, -0.5], 0.055);
            strip([0.17, top], [0.17, -0.5], 0.055);
            p.box(gold, -0.24, -0.5, 0.48, 0.06, 0.02);
            if (here) put(p, 0, -0.5, 0.54, (q) => drawPerson(q, wear, { hip: [0, -0.07], neck: [0, -0.4], hands: [[-0.31, -0.5], [0.31, -0.5]], feet: [[-0.1, 0.36], [0.1, 0.36]], face: 0, mood: 'laugh', arms: [-1, 1], legs: [1, -1] }, { head: capOf(place) }));
          }
        });
      }
    }
    ctx.restore();
  },
};
