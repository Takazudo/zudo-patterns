import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lineSpacing', label: 'Line Spacing', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'riders', label: 'Riders', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'liftKinds', label: 'Lift Kinds', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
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
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

// ── Animals on two legs, one unit tall, standing on y = 0 ─────────

type Kind = 'mouse' | 'cat' | 'bear' | 'rabbit' | 'fox' | 'frog' | 'wombat' | 'beaver' | 'otter' | 'dog' | 'pig' | 'mole' | 'goat' | 'sheep' | 'kangaroo' | 'lion' | 'monkey' | 'penguin' | 'duck' | 'elephant' | 'hedgehog' | 'owl' | 'raccoon' | 'koala';

interface Coat {
  kind: Kind;
  base: string;
  mark: string;
  muzzle: string;
  nose: string;
  inner: string;
  /** For eyes and mouth on the fur, and on the muzzle */
  line: string;
  lip: string;
}
const FURS: Record<Kind, readonly [hue: number, level: number]> = {
  mouse: [-1, 0.66], cat: [32, 0.6], bear: [24, 0.38], rabbit: [-1, 0.86], fox: [18, 0.52], frog: [120, 0.55], wombat: [24, 0.44], beaver: [22, 0.36],
  otter: [24, 0.4], dog: [36, 0.72], pig: [350, 0.72], mole: [250, 0.46], goat: [-1, 0.9], sheep: [-1, 0.94], kangaroo: [22, 0.56], lion: [42, 0.68],
  monkey: [24, 0.4], penguin: [220, 0.2], duck: [48, 0.8], elephant: [215, 0.58], hedgehog: [28, 0.42], owl: [30, 0.46], raccoon: [-1, 0.52], koala: [-1, 0.6],
};

/** The natural colour as far as the palette has it, and clear of what lies behind */
function coatOf(look: Look, kind: Kind, behind: string, shift = 0): Coat {
  const [hue, level] = FURS[kind];
  const wanted = hue < 0 ? lerpColor(look.ink, look.pale, level) : near(look, hue, Math.max(0.12, Math.min(0.95, level + shift)));
  // A pale fur has its dark outline on a pale ground
  let base = level > 0.8 && !look.night ? wanted : distinct(behind, [wanted, light(look, wanted, 0.35), deep(look, wanted, 0.4), look.pale, look.ink], 58);
  // Fur is never so dark that eyes would have to be pale
  if (kind !== 'penguin') for (let k = 0; k < 7 && distinct(base, [look.ink, look.pale], 90) !== look.ink; k++) base = lerpColor(base, look.pale, 0.1);
  const muzzle = distinct(base, [kind === 'sheep' || kind === 'goat' ? deep(look, base, 0.24) : light(look, base, 0.62), deep(look, base, 0.35)], 34);
  const line = distinct(base, [look.ink, look.pale], 90);
  return { kind, base, mark: distinct(base, [deep(look, base, 0.45), light(look, base, 0.5)], 40), muzzle, nose: kind === 'pig' ? deep(look, base, 0.2) : line, inner: lerpColor(base, look.single ? look.pale : near(look, 355, 0.68), 0.6), line, lip: distinct(muzzle, [look.ink, look.pale], 90) };
}

/** Which animals have which ears */
const EARS: Partial<Record<Kind, 'round' | 'point' | 'long' | 'flop' | 'wide'>> = {
  mouse: 'wide', cat: 'point', bear: 'round', rabbit: 'long', fox: 'point', wombat: 'round', beaver: 'round', otter: 'round', dog: 'flop', pig: 'point', goat: 'flop', sheep: 'flop',
  kangaroo: 'long', lion: 'round', monkey: 'round', hedgehog: 'round', raccoon: 'point', koala: 'wide',
};

/** A head with a radius of one. `turn` from -1 to 1 looks to a side. */
function beastHead(pen: Pen, coat: Coat, mood: Mood = 'smile', turn = 0) {
  const { look } = pen;
  const { kind, base, mark, muzzle, nose, inner, line, lip } = coat;
  const ears = EARS[kind];
  const dx = turn * 0.3;
  if (kind === 'lion') pen.form(mark, (c) => {
    for (let i = 0; i < 14; i++) c.arc(...polar(1.12, (i / 14) * TAU, 0, 0.02), 0.34, (i / 14) * TAU - 1.3, (i / 14) * TAU + 1.3);
    c.closePath();
  });
  if (kind === 'hedgehog') pen.poly(mark, Array.from({ length: 34 }, (_, i): Dot => polar(i % 2 ? 1.08 : 1.48, (i / 34) * TAU, -dx * 0.6, -0.12)));
  if (kind === 'sheep') pen.form(base, (c) => {
    for (let i = 0; i < 10; i++) c.arc(...polar(0.92, (i / 10) * TAU, 0, -0.16), 0.4, (i / 10) * TAU - 1.2, (i / 10) * TAU + 1.2);
    c.closePath();
  });
  if (kind === 'goat') for (const s of [-1, 1]) pen.limb(light(look, nose, 0.35), [[s * 0.3, -0.7], [s * 0.5, -1.4], [s * 0.95, -1.66]], [0.17, 0.14, 0.04]);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    const ear: Dot[] = [[s * 0.6, -0.72], [s * 1.35, -0.95], [s * 1.9, -0.35], [s * 1.7, 0.5], [s * 1.1, 0.75], [s * 0.7, 0.4]];
    pen.blob(base, ear);
    pen.blob(inner, ear.map(([x, y]): Dot => [s * 1.15 + (x - s * 1.15) * 0.66, y * 0.66 - 0.03]), 0);
  }
  if (ears) for (const s of [-1, 1]) {
    if (kind === 'otter') pen.ball(base, s * 0.9 + dx * 0.4, -0.5, 0.22);
    else if (ears === 'round') {
      pen.ball(base, s * 0.7 + dx * 0.4, -0.66, 0.34);
      pen.disc(inner, s * 0.7 + dx * 0.4, -0.64, 0.18);
    } else if (ears === 'wide') {
      pen.ball(base, s * 0.92 + dx * 0.4, -0.62, 0.55);
      pen.disc(inner, s * 0.92 + dx * 0.4, -0.6, 0.35);
    } else if (ears === 'point') {
      const up = kind === 'pig' ? 0.24 : 0;
      pen.poly(base, [[s * 0.2, -0.72], [s * 0.86, -1.36 + up], [s * 1.0, -0.2]]);
      pen.facet(inner, [s * 0.44, -0.74], [s * 0.8, -1.1 + up], [s * 0.84, -0.5]);
    } else if (ears === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.48, -1.35], [s * (kind === 'rabbit' ? 0.62 : 0.86), -1.95]], [0.2, 0.3, 0.12]);
      pen.limb(inner, [[s * 0.4, -0.85], [s * 0.49, -1.35], [s * (kind === 'rabbit' ? 0.58 : 0.76), -1.76]], [0.08, 0.15, 0.05], 0);
    } else pen.limb(kind === 'dog' ? mark : muzzle, [[s * 0.66, -0.56], [s * 1.18, -0.3], [s * 1.2, 0.35]], [0.2, 0.3, 0.2]);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(base, s * 0.5 + dx, -0.72, 0.38);
  const wide = kind === 'frog' || kind === 'otter' ? 1.14 : kind === 'wombat' || kind === 'beaver' ? 1.08 : kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.8 : 1;
  const face = kind === 'sheep' ? muzzle : base;
  const skull: Dot[] = [[0, -0.92], [0.62 * wide, -0.76], [0.98 * wide, -0.12], [0.9 * wide, 0.5], [0.42 * wide, 0.9], [0, 0.96], [-0.42 * wide, 0.9], [-0.9 * wide, 0.5], [-0.98 * wide, -0.12], [-0.62 * wide, -0.76]];
  const outline = (c: Ctx) => traceSmooth(c, skull);
  pen.form(face, outline);
  pen.clip(outline, () => {
    if (kind === 'cat') for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2 + dx, -1], [x * 0.8 + dx, -0.5]], [0.11, 0.03], 0);
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.72 + dx, 0.62, 0.62, 0.5);
    if (kind === 'raccoon') for (const s of [-1, 1]) pen.disc(mark, s * 0.46 + dx, -0.05, 0.42, 0.27, s * 0.35);
    if (kind === 'penguin' || kind === 'owl' || kind === 'monkey') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.38 + dx, 0.05, 0.5, 0.52);
    if (kind === 'monkey') pen.disc(muzzle, dx, 0.5, 0.68, 0.48);
    if (kind === 'hedgehog') pen.disc(muzzle, dx, 0.3, 0.78, 0.72);
    if (kind === 'dog') pen.disc(mark, 0.5 + dx, -0.2, 0.42, 0.5, 0.2);
  });
  const patched = kind === 'penguin' || kind === 'owl' || kind === 'monkey' || kind === 'hedgehog' || kind === 'sheep';
  const [ey, gap] = kind === 'frog' ? [-0.74, 0.5] : [-0.08, kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.4 : 0.44];
  for (const s of [-1, 1]) {
    const tone = kind === 'raccoon' ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : patched ? lip : line;
    const x = s * gap + dx;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.11, x, mood === 'sleep' ? ey - 0.08 : ey + 0.1, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(tone, x, ey, 0.13, 0.17);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x - 0.04, ey - 0.06, 0.045);
    }
    if (kind !== 'frog' && kind !== 'raccoon') pen.disc(withAlpha(inner, 0.7), s * 0.68 + dx, 0.24, 0.18, 0.12);
  }
  const mx = dx * 1.7;
  if (kind === 'duck' || kind === 'penguin' || kind === 'owl') {
    const bill = distinct(muzzle, [look.single ? look.ink : near(look, 34, 0.62), look.ink, look.pale], 60);
    if (kind === 'duck') {
      if (mood === 'open' || mood === 'laugh') pen.ball(deep(look, bill, 0.35), mx, 0.52, 0.4, 0.26);
      pen.ball(bill, mx, 0.34, 0.6, 0.24);
      for (const s of [-1, 1]) pen.disc(deep(look, bill, 0.6), mx + s * 0.14, 0.27, 0.05, 0.03);
    } else pen.poly(bill, [[mx - 0.2, 0.12], [mx + 0.2, 0.12], [mx, 0.56]]);
    return;
  }
  if (kind === 'elephant') {
    pen.limb(base, [[mx, 0.1], [mx * 1.2, 0.7], [mx * 1.4 + 0.1, 1.25], [mx * 1.4 + 0.42, 1.42]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.45, 0.72, 0.98]) pen.arc(mark, 0.05, mx * 1.2, y - 0.1, 0.24, 0.8, 2.34);
    for (const s of [-1, 1]) pen.limb(look.pale, [[mx * 0.6 + s * 0.42, 0.55], [mx * 0.6 + s * 0.62, 0.85]], [0.1, 0.05]);
    return;
  }
  if (kind === 'pig') {
    pen.ball(nose, mx, 0.28, 0.42, 0.3);
    for (const s of [-1, 1]) pen.disc(deep(look, nose, 0.7), mx + s * 0.15, 0.28, 0.07, 0.11);
  } else if (kind !== 'frog' && kind !== 'sheep' && kind !== 'monkey' && kind !== 'hedgehog') {
    const big = kind === 'goat' || kind === 'kangaroo' ? 1.1 : 1;
    pen.disc(muzzle, mx, 0.42 * big, 0.5, 0.38 * big);
  }
  const my = kind === 'frog' ? 0.14 : 0.44;
  const mouth = kind === 'frog' ? line : lip;
  // The nose
  if (kind === 'mole') pen.ball(inner, mx, 0.16, 0.26, 0.2);
  else if (kind === 'koala') pen.ball(nose, mx, 0.12, 0.22, 0.34);
  else if (kind === 'wombat') pen.ball(nose, mx, 0.16, 0.34, 0.2);
  else if (kind === 'frog') for (const s of [-1, 1]) pen.disc(line, mx + s * 0.12, -0.18, 0.04);
  else if (kind === 'monkey') for (const s of [-1, 1]) pen.disc(lip, mx + s * 0.09, 0.26, 0.05);
  else if (kind !== 'pig') pen.form(kind === 'mouse' || kind === 'rabbit' || kind === 'cat' ? deep(look, inner, 0.25) : lip, (c) => {
    c.moveTo(mx - 0.2, 0.12);
    c.quadraticCurveTo(mx, 0.04, mx + 0.2, 0.12);
    c.quadraticCurveTo(mx + 0.12, 0.33, mx, 0.35);
    c.quadraticCurveTo(mx - 0.12, 0.33, mx - 0.2, 0.12);
  }, 0);
  if (kind === 'beaver') {
    for (const s of [-1, 1]) pen.box(look.pale, mx + (s < 0 ? -0.17 : 0), 0.58, 0.17, 0.32, [0, 0, 0.05, 0.05], 0.06);
  }
  if (mood === 'open' || mood === 'laugh') pen.form(deep(look, near(look, 5, 0.35), 0.3), (c) => {
    const [w, h] = mood === 'open' ? [0.17, 0.4] : [0.3, 0.46];
    c.moveTo(mx - w, my + 0.1);
    c.quadraticCurveTo(mx, my + 0.16, mx + w, my + 0.1);
    c.bezierCurveTo(mx + w, my + h, mx - w, my + h, mx - w, my + 0.1);
  }, 0);
  else if (kind === 'frog') pen.arc(mouth, 0.09, mx, -0.25, 0.7, 0.2 * Math.PI, 0.8 * Math.PI);
  else if (mood === 'puff') pen.line(mouth, 0.09, [mx - 0.14, my + 0.2], [mx + 0.14, my + 0.2]);
  else for (const s of [-1, 1]) pen.arc(mouth, 0.075, mx + s * 0.15, my + 0.02, 0.15, s < 0 ? 0.1 : 0.15 * Math.PI, s < 0 ? 0.85 * Math.PI : Math.PI - 0.1);
  if (kind === 'goat') pen.poly(base, [[mx - 0.2, 0.86], [mx + 0.2, 0.86], [mx + 0.05, 1.35]]);
  if ((kind === 'mouse' || kind === 'cat' || kind === 'otter' || kind === 'rabbit') && pen.pixel > 9) for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(line, 0.8), 0.035, [mx + s * 0.42, 0.38 + k * 0.07], [mx + s * 1.12, 0.36 + k * 0.17]);
  if (kind === 'sheep') pen.form(base, (c) => {
    for (const x of [-0.34, 0, 0.34]) c.ellipse(x + dx, -0.78, 0.27, 0.27, 0, 0, TAU);
  }, 0);
}

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

// ── Lifts ─────────

interface Alp {
  look: Look;
  snow: string;
  shade: string;
  dark: string;
  /** Strong colours for cabins and cables */
  paints: readonly string[];
  glass: string;
  wood: string;
  hats: readonly string[];
  behind: string;
}

interface Ride {
  alp: Alp;
  people: readonly Wear[];
  paint: string;
  second: string;
  own: readonly number[];
  /** Somebody sits in it */
  taken: boolean;
}

/** Stripes, zigzags or dots on a woolly hat. The head has a radius of one. */
const knitted = (alp: Alp, color: string, kind: number) => (h: Pen) => {
  const mark = distinct(color, [alp.look.pale, alp.paints[(kind + 1) % alp.paints.length], alp.look.ink], 90);
  if (kind % 3 === 0) h.curve(mark, 0.17, [[-0.92, -0.78], [0, -0.98], [0.9, -0.82]]);
  else if (kind % 3 === 1) h.line(mark, 0.13, ...Array.from({ length: 9 }, (_, i): Dot => [-0.86 + i * 0.215, -0.82 - Math.sin((i / 8) * Math.PI) * 0.16 + (i % 2) * 0.2]));
  else for (const [x, y] of [[-0.6, -0.88], [-0.2, -1.04], [0.22, -1.04], [0.62, -0.88]]) h.disc(mark, x, y, 0.12);
};

/** Head and shoulders at a window */
function bust(pen: Pen, ride: Ride, k: number, x: number, y: number, size: number, mood: Mood, face: -1 | 0 | 1 = 0) {
  const wear = ride.people[k];
  pen.at(x, y, size, (p) => {
    p.blob(wear.top, [[-0.95, 2.1], [-0.8, 1.2], [0, 0.95], [0.8, 1.2], [0.95, 2.1]], 0.12);
    drawHead(p, wear, face, mood);
    knitted(ride.alp, wear.hatColor, k + Math.floor(ride.own[4] * 3))(p);
  }, 0, false, 0.14);
}

/** Sits on a bench. The seat is y = 0. */
function sitter(pen: Pen, ride: Ride, k: number, x: number, pose: Partial<Pose>, extra: Extras = {}) {
  const wear = ride.people[k];
  const tint = ride.alp.paints[(k * 2 + 1) % ride.alp.paints.length];
  pen.at(x, 0, 0.92, (p) => {
    drawPerson(p, wear, { hip: [0, -0.03], neck: [0, -0.33], hands: [[-0.12, -0.06], [0.12, -0.06]], feet: [[-0.06, 0.36], [0.06, 0.36]], face: 0, mood: 'smile', ...pose }, { ...extra, head: (h) => {
      knitted(ride.alp, wear.hatColor, k + Math.floor(ride.own[4] * 3))(h);
      extra.head?.(h);
    } });
    for (const s of [-1, 1]) p.limb(tint, [[s * 0.07 - 0.03, 0.4], [s * 0.07 + 0.03, 0.44]], [0.03, 0.03], 0.024);
    for (const s of [-1, 1]) p.limb(tint, [[s * 0.08 + s * 0.05, 0.3], [s * 0.08, 0.41], [s * 0.08 - s * 0.03, 0.56]], [0.02, 0.026, 0.026], 0.022);
  });
}
const rod = (pen: Pen, alp: Alp, ...points: Dot[]) => {
  pen.line(alp.dark, 0.062, ...points);
};

/** All hang from (0, 0) */
type Lift = (pen: Pen, ride: Ride) => void;
const bench = (pen: Pen, { alp, paint }: Ride, half: number) => {
  rod(pen, alp, [0, 0], [0, 0.16]);
  pen.stroke(alp.dark, 0.06, (c) => {
    c.moveTo(-half, 0.6);
    c.lineTo(-half, 0.24);
    c.quadraticCurveTo(-half, 0.15, -half + 0.1, 0.15);
    c.lineTo(half - 0.1, 0.15);
    c.quadraticCurveTo(half, 0.15, half, 0.24);
    c.lineTo(half, 0.6);
  });
  pen.box(paint, -half, 0.36, half * 2, 0.2, 0.05);
};
const seat = (pen: Pen, { paint, alp }: Ride, half: number) => pen.box(deep(alp.look, paint, 0.2), -half - 0.03, 0.58, half * 2 + 0.06, 0.09, 0.04);
const LIFTS: readonly Lift[] = [
  (pen, ride) => { // Chair for two. They wave, every hour
    bench(pen, ride, 0.35);
    seat(pen, ride, 0.35);
    if (ride.taken) pen.at(0, 0.6, 1, (p) => {
      const side = ride.own[1] < 0.5 ? -1 : 1;
      sitter(p, ride, 0, -0.17, side < 0 ? { hands: [[-0.24, -0.6], [0.1, -0.06]], arms: [-1, -1], mood: 'laugh' } : { mood: 'smile' });
      sitter(p, ride, 1, 0.17, side > 0 ? { hands: [[-0.1, -0.06], [0.24, -0.6]], arms: [1, 1], mood: 'laugh' } : { mood: 'shut' });
    });
  },
  (pen, ride) => { // Round cabin
    const { alp, paint, second } = ride;
    rod(pen, alp, [0, 0], [0, 0.24]);
    pen.ball(paint, 0, 0.58, 0.42, 0.4);
    const glass: Trace = (c) => c.roundRect(-0.32, 0.34, 0.64, 0.32, 0.12);
    pen.form(alp.glass, glass);
    if (ride.taken) pen.clip(glass, () => {
      bust(pen, ride, 0, -0.14, 0.53, 0.115, 'smile');
      bust(pen, ride, 1, 0.15, 0.55, 0.115, 'open');
    });
    pen.line(alp.dark, 0.026, [0, 0.35], [0, 0.65]);
    pen.flat(second, -0.38, 0.74, 0.76, 0.07);
    pen.line(alp.dark, 0.03, [-0.22, 1.0], [0.22, 1.0]);
  },
  (pen, ride) => { // The large one, and a bear has the best seat
    const { alp, paint, second } = ride;
    pen.poly(alp.dark, [[-0.03, 0], [0.03, 0], [0.2, 0.26], [-0.2, 0.26]], 0.02);
    pen.box(paint, -0.56, 0.24, 1.12, 0.74, 0.1);
    pen.flat(second, -0.55, 0.78, 1.1, 0.08);
    const glass: Trace = (c) => c.roundRect(-0.49, 0.32, 0.98, 0.38, 0.05);
    pen.form(alp.glass, glass);
    pen.clip(glass, () => {
      if (!ride.taken) return;
      bust(pen, ride, 0, 0.32, 0.52, 0.115, 'puff', -1);
      const bear = coatOf(alp.look, 'bear', alp.glass);
      pen.box(ride.alp.paints[(ride.alp.paints.indexOf(paint) + 2) % ride.alp.paints.length], -0.43, 0.4, 0.56, 0.4, 0.1);
      pen.at(-0.15, 0.54, 0.19, (h) => {
        h.blob(bear.base, [[-1.1, 1.8], [-0.7, 0.8], [0.7, 0.8], [1.1, 1.8]], 0.1);
        beastHead(h, bear, 'shut');
        h.limb(second, [[-0.7, 0.86], [0, 1.05], [0.7, 0.86]], [0.18, 0.2, 0.18], 0.08);
      }, 0, false, 0.1);
    });
    pen.box(paint, -0.5, 0.17, 1.0, 0.08, 0.03);
  },
  (pen, ride) => { // Under a hood, with the emergency chocolate
    const { alp, paint } = ride;
    bench(pen, ride, 0.24);
    seat(pen, ride, 0.24);
    if (ride.taken) pen.at(0, 0.6, 1.04, (p) => sitter(p, ride, 0, 0, { hands: [[-0.02, -0.34], [0.16, -0.2]], arms: [1, -1], mood: 'puff' }, {
      held: [null, (h) => {
        h.box(alp.wood, -0.06, -0.15, 0.13, 0.17, 0.015, 0.02);
        h.line(light(alp.look, alp.wood, 0.4), 0.014, [0, -0.14], [0, 0]);
        h.flat(paint, -0.07, -0.05, 0.15, 0.08);
      }],
    }));
    pen.form(withAlpha(alp.glass, 0.22), (c) => {
      c.moveTo(-0.34, 0.6);
      c.bezierCurveTo(-0.4, 0.02, 0.4, 0.02, 0.34, 0.6);
      c.quadraticCurveTo(0, 0.52, -0.34, 0.6);
    }, 0.036, alp.dark);
  },
  (pen, ride) => { // A basket, for one who sleeps
    const { alp, paint, second } = ride;
    for (const s of [-1, 1]) rod(pen, alp, [0, 0], [s * 0.3, 0.56]);
    if (ride.taken) bust(pen, ride, 0, 0, 0.36, 0.13, 'sleep');
    pen.form(alp.wood, (c) => {
      c.moveTo(-0.38, 0.56);
      c.lineTo(0.38, 0.56);
      c.quadraticCurveTo(0.34, 0.98, 0, 0.98);
      c.quadraticCurveTo(-0.34, 0.98, -0.38, 0.56);
    });
    if (pen.pixel > 44) for (const y of [0.68, 0.8]) pen.line(deep(alp.look, alp.wood, 0.4), 0.026, ...Array.from({ length: 9 }, (_, i): Dot => [-0.3 + i * 0.075, y + (i % 2) * 0.05]));
    pen.box(paint, -0.42, 0.5, 0.84, 0.11, 0.05);
    pen.poly(second, [[0.1, 0.57], [0.32, 0.57], [0.21, 0.76]], 0.024);
  },
  (pen, ride) => { // The bath tub was cheaper
    const { alp, paint, second } = ride;
    for (const s of [-1, 1]) rod(pen, alp, [0, 0], [s * 0.4, 0.52]);
    if (ride.taken) {
      bust(pen, ride, 1, 0.16, 0.42, 0.12, 'laugh', -1);
      const penguin = coatOf(alp.look, 'penguin', alp.snow);
      pen.at(-0.2, 0.44, 0.14, (h) => {
        h.blob(penguin.base, [[-1, 2], [-0.7, 0.7], [0.7, 0.7], [1, 2]], 0.1);
        beastHead(h, penguin, 'smile', 0.4);
      }, 0, false, 0.12);
    }
    pen.form(alp.look.pale, (c) => {
      c.moveTo(-0.5, 0.54);
      c.lineTo(0.5, 0.54);
      c.bezierCurveTo(0.46, 1.02, 0.3, 1.0, 0, 1.0);
      c.bezierCurveTo(-0.3, 1.0, -0.46, 1.02, -0.5, 0.54);
    });
    pen.flat(paint, -0.44, 0.74, 0.88, 0.08);
    pen.box(second, -0.54, 0.5, 1.08, 0.08, 0.04);
    for (const s of [-1, 1]) pen.ball(alp.dark, s * 0.24, 1.02, 0.05, 0.04, 0, 0);
  },
];

type Trace = (ctx: Ctx) => void;

// ── On the ground ─────────

const LONG: Dot = [0.62, 0.2];

/** A fir with its long blue shadow */
function fir(pen: Pen, alp: Alp, x: number, y: number, size: number, tone: string) {
  pen.at(x, y, size, (p) => {
    p.facet(alp.shade, [-0.08, 0], [LONG[0] * 1.5, LONG[1] * 1.5], [0.14, 0.02]);
    p.flat(alp.wood, -0.04, -0.12, 0.08, 0.14);
    for (const [w, a, b] of [[0.3, -0.08, -0.46], [0.24, -0.32, -0.68], [0.17, -0.54, -0.9]]) p.poly(tone, [[-w, a], [0, b], [w, a]], 0.03);
    p.facet(alp.snow, [-0.09, -0.74], [0, -0.92], [0.09, -0.74], [0.03, -0.69], [-0.03, -0.75]);
    p.facet(alp.snow, [-0.24, -0.16], [-0.14, -0.3], [-0.04, -0.26], [-0.12, -0.17]);
  });
}

/** Uphill, and quicker than all of them */
function racer(pen: Pen, ride: Ride) {
  const { alp, paint } = ride;
  pen.at(0, 0, 1, (p) => {
    for (const y of [0.06, 0.13]) p.line(alp.shade, 0.035, [-1.0, y + 0.02], [-0.2, y]);
    p.facet(alp.shade, [-0.1, 0.05], [LONG[0], LONG[1] + 0.05], [0.3, 0.05]);
    p.limb(paint, [[-0.46, 0.06], [0.3, 0.06], [0.48, -0.04]], [0.032, 0.036, 0.02], 0.03);
    p.limb(paint, [[-0.38, 0.12], [0.38, 0.12], [0.56, 0.02]], [0.032, 0.036, 0.02], 0.03);
    const wear = ride.people[1];
    drawPerson(p, wear, { hip: [-0.08, -0.4], neck: [0.12, -0.66], hands: [[0.34, -0.5], [-0.22, -0.5]], feet: [[-0.16, 0.05], [0.16, 0.08]], face: 1, mood: 'laugh', nod: -0.1 }, {
      head: knitted(alp, wear.hatColor, 1),
      held: [(h) => h.line(alp.dark, 0.026, [0, 0], [-0.16, 0.5]), (h) => h.line(alp.dark, 0.026, [0, 0], [-0.24, 0.46])],
    });
    for (const [a, b] of [[-0.6, -0.4], [-0.68, -0.24], [-0.56, -0.1]]) p.line(alp.shade, 0.05, [a, b + 0.1], [a + 0.24, b]);
  }, -0.42);
}

function hut(pen: Pen, alp: Alp, paint: string) {
  pen.facet(alp.shade, [-0.4, 0.02], [1.0, 0.34], [0.46, 0.0]);
  pen.box(alp.wood, -0.4, -0.42, 0.8, 0.44);
  for (const y of [-0.3, -0.16]) pen.line(deep(alp.look, alp.wood, 0.35), 0.024, [-0.38, y], [0.38, y]);
  pen.box(paint, -0.1, -0.28, 0.2, 0.3, 0.02);
  for (const s of [-1, 1]) pen.box(alp.paints[1 % alp.paints.length], s * 0.26 - 0.07, -0.3, 0.14, 0.15, 0.015, 0.024);
  pen.poly(alp.snow, [[-0.56, -0.38], [0, -0.82], [0.56, -0.38], [0.44, -0.33], [0, -0.66], [-0.44, -0.33]]);
  pen.box(alp.dark, 0.18, -0.86, 0.12, 0.2, 0, 0.02);
}

function snowman(pen: Pen, alp: Alp, paint: string) {
  pen.facet(alp.shade, [-0.2, 0.04], [LONG[0] * 1.5, LONG[1] * 1.6], [0.24, 0]);
  pen.ball(alp.look.pale, 0, -0.18, 0.27, 0.24);
  pen.ball(alp.look.pale, 0, -0.54, 0.19, 0.18);
  pen.limb(paint, [[-0.17, -0.4], [0, -0.35], [0.17, -0.4]], [0.04, 0.05, 0.04], 0.024);
  for (const s of [-1, 1]) {
    pen.disc(alp.dark, s * 0.065, -0.58, 0.022, 0.028);
    pen.line(alp.dark, 0.034, [s * 0.24, -0.26], [s * 0.42, -0.46]);
  }
  pen.facet(alp.paints[0], [0, -0.55], [0.17, -0.51], [0, -0.49]);
  pen.box(alp.dark, -0.13, -0.88, 0.26, 0.2, 0.02, 0);
  pen.box(alp.dark, -0.2, -0.71, 0.4, 0.05, 0.02, 0);
}

/** Carries the cables. Its top is (0, 0). */
function tower(pen: Pen, alp: Alp, paint: string, station: boolean) {
  pen.facet(alp.shade, [-0.05, 0.6], [LONG[0] * 1.2, 0.6 + LONG[1] * 1.2], [0.08, 0.6]);
  pen.poly(lerpColor(alp.dark, alp.snow, 0.45), [[-0.05, 0], [0.05, 0], [0.1, 0.62], [-0.1, 0.62]]);
  if (station) {
    pen.poly(paint, [[-0.38, 0.0], [-0.3, -0.2], [0.3, -0.2], [0.38, 0.0], [0.3, 0.16], [-0.3, 0.16]]);
    pen.form(alp.snow, (c) => {
      c.moveTo(-0.36, -0.16);
      c.quadraticCurveTo(-0.3, -0.34, 0, -0.33);
      c.quadraticCurveTo(0.3, -0.34, 0.36, -0.16);
      c.quadraticCurveTo(0.18, -0.21, 0, -0.16);
      c.quadraticCurveTo(-0.18, -0.21, -0.36, -0.16);
    });
    pen.ball(alp.snow, 0, 0.0, 0.12, 0.12, 0, 0.03);
    pen.line(alp.dark, 0.026, [0, 0], [0, -0.07]);
    pen.line(alp.dark, 0.026, [0, 0], [0.05, 0.03]);
    return;
  }
  pen.box(alp.dark, -0.24, -0.05, 0.48, 0.1, 0.05, 0);
  for (const s of [-1, 1]) pen.ball(paint, s * 0.19, 0, 0.085, 0.085, 0, 0.03);
}

// scheme-mode: semantic — white slopes with blue shadows, lifts and clothes in the bright colours
export const skiLiftLabyrinth: PatternGenerator = {
  name: 'ski-lift-labyrinth',
  displayName: 'Ski Lift Labyrinth',
  description:
    'The lifts cross so cleverly that nobody has arrived yet. Two wave at each other every hour, a bear has the best seat in the cabin, somebody eats the emergency chocolate, and one skier overtakes them all, uphill.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lineSpacing = getParam(options, paramDefs, 'lineSpacing');
    const riders = getParam(options, paramDefs, 'riders');
    const liftKinds = getParam(options, paramDefs, 'liftKinds');
    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.182, 34);
    const [slideX, slideY, order, bend] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const clothes = forkPlaces(rand);
    const deck = deckOf(rand, LIFTS.length);

    const few = fewHues(look);
    const tone = (hue: number, level: number, plain: number) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
    const snow = lerpColor(pale, tone(210, 0.9, 0.94), 0.16);
    const paints = [tone(6, 0.5, 0.34), tone(46, 0.78, 0.78), tone(165, 0.46, 0.24), tone(215, 0.42, 0.52), tone(320, 0.5, 0.42)];
    const alp: Alp = {
      look, snow, paints, shade: lerpColor(snow, tone(212, 0.6, 0.5), 0.6), dark: toned(look, ink, 0.06), glass: lerpColor(tone(200, 0.76, 0.8), pale, 0.4),
      wood: tone(26, 0.42, 0.44), hats: paints, behind: snow,
    };
    const firs = [tone(150, 0.32, 0.24), tone(165, 0.4, 0.34)];

    ctx.fillStyle = snow;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.032);
    const [wide, high] = [2.36 * lineSpacing, 1.34 * lineSpacing];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high];
    const start = Math.floor(order * 40);

    // Soft slopes
    for (const row of repeats(offY, high * 1.5, hy, high * 2)) {
      const y0 = offY + row * high * 1.5;
      const ridge: Dot[] = repeats(0, 0.7, hx, 1.4).map((i) => [i * 0.7, y0 + Math.sin(i * 0.52 + row * 2.4 + bend * 6) * 0.42 + Math.sin(i * 0.23 + row) * 0.3]);
      pen.form(lerpColor(snow, alp.shade, 0.24), (c) => {
        traceSmooth(c, ridge, false);
        for (const [x, y] of [...ridge].reverse()) c.lineTo(x, y + 0.42 + Math.sin(x * 0.8 + row) * 0.26);
        c.closePath();
      }, 0);
    }

    // Every tower has one line up, to the left or to the right: so there is one way between any two of them
    interface Node { x: number; y: number; row: number; col: number; right: boolean; own: number[] }
    const nodes: Node[] = [];
    for (const row of repeats(offY, high, hy, high * 1.6)) for (const col of repeats(offX, wide, hx, wide)) {
      const own = rolls(place(row, col), 14);
      nodes.push({ x: offX + (col + wrap(row, 2) / 2) * wide, y: offY + row * high, row, col, right: own[0] < 0.5, own });
    }
    const dressed = (node: Node): Ride => {
      const { row, col, own } = node;
      const rand2 = clothes(row, col);
      const people = [0, 1].map((): Wear => {
        const wear = wearOf(look, forkRand(rand2), snow, paints);
        return { ...wear, hat: 'bobble', hatColor: distinct(wear.hair, [paints[Math.floor(own[5] * 5)], paints[1], pale], 80), legs: 'trousers', sleeve: 0.95 };
      });
      const k = Math.floor(own[6] * 5);
      return { alp, people, paint: paints[k], second: paints[(k + 1 + Math.floor(own[7] * 3)) % 5], own, taken: own[8] * 0.98 < riders };
    };
    // Where no line runs there is room for the mountain
    for (const node of nodes) {
      const { x, y, right, own } = node;
      const [gx, gy] = [x + ((right ? -1 : 1) * wide) / 4, y - high / 2 + 0.5];
      if (!see(gx, gy, 1.4)) continue;
      const kind = own[9];
      if (kind < 0.24) continue;
      if (kind < 0.36) pen.at(gx, gy, 1, (p) => hut(p, alp, paints[Math.floor(own[6] * 5)]));
      else if (kind < 0.45) pen.at(gx, gy, 1, (p) => snowman(p, alp, paints[Math.floor(own[7] * 5)]));
      else for (const [k, [dx, dy, s]] of ([[-0.3, -0.16, 0.8], [0.26, -0.1, 0.92], [-0.02, 0.1, 1.06]] as const).entries()) if (k < 1 + own[10] * 3) fir(pen, alp, gx + dx, gy + dy, s, firs[(k + Math.floor(own[11] * 2)) % 2]);
    }
    const lines = nodes.flatMap((node) => {
      const { x, y, right, own } = node;
      const up = { node, a: [x, y] as Dot, b: [x + ((right ? 1 : -1) * wide) / 2, y - high] as Dot, paint: right ? paints[0] : paints[3], level: false };
      return own[1] < 0.24 ? [up, { node, a: [x, y] as Dot, b: [x + wide, y] as Dot, paint: paints[2], level: true }] : [up];
    });
    // Thick cables, up and down again
    for (const [extra, dark] of [[0.066, true], [0, false]] as const) for (const { a, b, paint } of lines) pen.line(dark ? alp.dark : paint, 0.1 + extra, a, b);
    for (const { a, b, paint } of lines) pen.line(light(look, paint, 0.6), 0.026, a, b);
    for (const { x, y, own } of nodes) if (see(x, y, 1)) pen.at(x, y, 1, (p) => tower(p, alp, paints[own[2] < 0.5 ? 1 : 4], own[3] < 0.3));
    const kinds = 1 + liftKinds * (LIFTS.length - 1);
    for (const { node, a, b, level } of lines) {
      const t = level ? 0.5 : 0.44;
      const [x, y] = between(a, b, t);
      if (!see(x, y + 0.5, 0.95)) continue;
      const ride = dressed(node);
      const at = dealt(deck, node.col * 2 + node.row * 3 + start + (level ? 1 : 0));
      const lift = LIFTS[at < kinds - 0.4 ? at : 0];
      pen.at(x, y, 0.98, (p) => {
        p.box(alp.dark, -0.09, -0.07, 0.18, 0.1, 0.04, 0);
        lift(p, ride);
      }, (node.own[12] - 0.5) * 0.14);
    }
    // One is quicker without
    for (const node of nodes) if (node.own[9] < 0.24) {
      const [gx, gy] = [node.x + ((node.right ? -1 : 1) * wide) / 4, node.y - high / 2 + 0.42];
      if (see(gx, gy, 1.2)) pen.at(gx, gy, 1.06, (p) => racer(p, dressed(node)), 0, node.right);
    }
    ctx.restore();
  },
};
