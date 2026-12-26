import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gardenSize', label: 'Garden Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'plaster', label: 'Lost Plaster', min: 0.2, max: 1.3, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'birds', label: 'Birds', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
    // At a sharp bend the outline would grow spikes, so such a limb is a chain of discs and bars
    const folded = heading.some((angle, i) => i > 0 && Math.cos(angle - heading[i - 1]) < 0.6);
    const chain = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      spots.forEach(([x, y, w], i) => {
        ctx.beginPath();
        ctx.arc(x, y, w + more, 0, TAU);
        ctx.fill();
        if (i === last) return;
        const [nx, ny, nw] = spots[i + 1];
        const angle = Math.atan2(ny - y, nx - x);
        const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
        ctx.beginPath();
        ctx.moveTo(x + sin * (w + more), y - cos * (w + more));
        ctx.lineTo(nx + sin * (nw + more), ny - cos * (nw + more));
        ctx.lineTo(nx - sin * (nw + more), ny + cos * (nw + more));
        ctx.lineTo(x - sin * (w + more), y + cos * (w + more));
        ctx.fill();
      });
    };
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
    const draw = folded ? chain : paint;
    if (rim > 0) draw(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    draw(color, 0);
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

type Hat = 'none' | keyof typeof HATS;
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
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe';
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
  /** Both arms lie before the body */
  over?: boolean;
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
  const under = ['turban', 'wrap', 'flaps', 'round', 'beret'].includes(hat);
  // What hangs down behind
  if (String(hat) === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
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
  if (hat !== 'none') HATS[hat](pen, hatColor, front);
}

/** Hats on a head with a radius of one, seen from the side or from the front */
const HATS = {
  scarf(pen: Pen, color: string, front: boolean) {
    headcloth(pen, color, front);
    pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  },
  wrap(pen: Pen, color: string) {
    pen.blob(color, [[-1.08, -0.3], [-1.3, -1.1], [-0.7, -1.85], [0.3, -1.9], [1.0, -1.3], [1.04, -0.42], [0.1, -0.58]]);
    for (const k of [0, 1]) pen.curve(deep(pen.look, color, 0.35), 0.06, [[-1.0 + k * 0.2, -0.6 - k * 0.45], [-0.1, -0.95 - k * 0.4], [0.94 - k * 0.1, -0.7 - k * 0.5]]);
    pen.blob(light(pen.look, color, 0.35), [[0.2, -0.75], [0.0, -1.3], [0.42, -1.5], [0.72, -1.1], [0.66, -0.72]]);
  },
  beret(pen: Pen, color: string) {
    pen.blob(color, [[-1.2, -0.72], [-0.9, -1.3], [0.2, -1.42], [1.1, -0.98], [0.94, -0.56], [0, -0.62], [-0.9, -0.44]]);
    pen.line(color, 0.14, [0, -1.36], [0.06, -1.6]);
  },
};

function headcloth(pen: Pen, color: string, front: boolean) {
  pen.form(color, (c) => {
    c.moveTo(front ? 1.02 : 0.8, -0.36);
    c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
    c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
    c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
    c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
  });
}

/** A closed hand with a radius of one. The arm comes from the left; the fingers show when there is room. */
function drawFist(pen: Pen, skin: string) {
  if (pen.pixel < 5) {
    pen.ball(skin, 0, 0, 1);
    return;
  }
  pen.form(skin, (c) => c.roundRect(-0.95, -0.95, 2.05, 1.9, 0.8));
  for (const y of [-0.42, 0.02, 0.46]) pen.line(deep(pen.look, skin, 0.4), 0.13, [0.35, y], [1.0, y]);
  pen.limb(skin, [[-0.5, -0.5], [0.15, -0.85], [0.6, -0.55]], [0.36, 0.34, 0.28], 0.3);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, over = false } = pose;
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
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
    pen.at(hands[i][0], hands[i][1], 0.031, (hand) => drawFist(hand, skin), Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]), arms[i] < 0, 0.45);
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
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.02, -0.036);
      c.lineTo(0.03, -0.036);
      c.lineTo(0.034, 0.08);
      c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
      c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
      c.closePath();
    }), shin + (front ? toe * 0.5 : 0), toe < 0);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  if (!over) arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'robe') {
    const floor = Math.max(feet[0][1], feet[1][1]) - 0.045;
    const [x0, x1] = [Math.min(feet[0][0], feet[1][0], hip[0] - 0.08) - 0.05, Math.max(feet[0][0], feet[1][0], hip[0] + 0.08) + 0.05];
    const gown = (c: Ctx) => {
      c.moveTo(...at(0.5, -0.07 * build));
      c.quadraticCurveTo(hip[0] - 0.1 * build, hip[1] + 0.02, x0, floor);
      c.quadraticCurveTo((x0 + x1) / 2, floor + 0.03, x1, floor);
      c.quadraticCurveTo(hip[0] + 0.1 * build, hip[1] + 0.02, ...at(0.5, 0.07 * build));
      c.closePath();
    };
    pen.form(top, gown);
    if (pixel > 34) pen.clip(gown, () => {
      pen.stroke(trim, 0.03, (c) => {
        c.moveTo(x0, floor - 0.04);
        c.quadraticCurveTo((x0 + x1) / 2, floor - 0.01, x1, floor - 0.04);
      });
      if (cloth === 1) for (const t of [0.2, 0.5, 0.8]) pen.line(trim, 0.024, [mix(hip[0] - 0.07, hip[0] + 0.07, t), hip[1] - 0.1], [mix(x0, x1, t), floor]);
      if (cloth === 2) for (let i = 0; i < 9; i++) pen.disc(trim, mix(x0, x1, (i % 3) * 0.3 + 0.2 + (Math.floor(i / 3) % 2) * 0.12), mix(hip[1], floor - 0.06, (Math.floor(i / 3) + 0.5) / 3), 0.014);
    });
  }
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
  if (over) arm(0);
  arm(1);
}

// ── A cat, about one unit tall, on y = 0 ─────────

type CatPose = 'sit' | 'listen' | 'sleep' | 'walk' | 'reach';

function drawCat(pen: Pen, fur: string, dark: string, pose: CatPose) {
  const { look } = pen;
  const pink = lerpColor(fur, look.single ? look.ink : near(look, 352, 0.6), look.single ? 0.35 : 0.7);
  const head = (x: number, y: number, mood: 'open' | 'shut' | 'sleep', turn = 0) => pen.at(x, y, 0.25, (h) => {
    for (const s of [-1, 1]) {
      h.blob(fur, [[s * 0.98, 0], [s * 1.02, -0.8], [s * 0.94, -1.22], [s * 0.5, -1.02], [s * 0.14, -0.7]]);
      h.facet(pink, [s * 0.84, -0.5], [s * 0.86, -0.98], [s * 0.44, -0.78]);
    }
    const skull: readonly Dot[] = [[0, -0.82], [0.62, -0.7], [1.04, -0.1], [0.94, 0.4], [0.5, 0.74], [0, 0.8], [-0.5, 0.74], [-0.94, 0.4], [-1.04, -0.1], [-0.62, -0.7]];
    h.blob(fur, skull);
    h.clip((c) => traceSmooth(c, skull), () => {
      for (const px of [-0.26, 0, 0.26]) h.limb(dark, [[px * 1.2, -0.95], [px * 0.8, -0.46]], [0.09, 0.03], 0);
    });
    const line = distinct(fur, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) {
      if (mood === 'open') h.disc(line, s * 0.44, -0.04, 0.12, 0.18);
      else h.arc(line, 0.1, s * 0.44, mood === 'shut' ? 0.06 : -0.12, 0.2, mood === 'shut' ? Math.PI * 1.12 : 0.3, mood === 'shut' ? Math.PI * 1.88 : Math.PI - 0.3);
      if (h.pixel > 14) for (const dy of [0.24, 0.44]) h.line(line, 0.035, [s * 0.6, dy], [s * 1.36, dy + (dy - 0.34) * 0.9]);
    }
    h.facet(pink, [-0.12, 0.2], [0.12, 0.2], [0, 0.34]);
    h.curve(line, 0.06, [[-0.24, 0.4], [-0.1, 0.5], [0, 0.34], [0.1, 0.5], [0.24, 0.4]]);
  }, turn, false, 0.09);
  const stripes = (spots: readonly (readonly [Dot, Dot])[]) => {
    for (const [a, b] of spots) pen.limb(dark, [a, b], [0.028, 0.008], 0);
  };
  if (pose === 'sleep') {
    pen.blob(fur, [[-0.54, -0.06], [-0.5, -0.32], [-0.2, -0.5], [0.18, -0.48], [0.46, -0.28], [0.5, -0.02], [0, 0.0]]);
    stripes([[[-0.2, -0.48], [-0.14, -0.3]], [[0, -0.51], [0.05, -0.32]], [[0.18, -0.48], [0.2, -0.32]]]);
    pen.limb(fur, [[-0.46, -0.12], [-0.4, -0.02], [0.02, 0], [0.3, -0.04]], [0.06, 0.07, 0.062, 0.04]);
    head(0.42, -0.24, 'sleep', 0.12);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.42, -0.46], [-0.64, -0.58], [-0.62, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.034]);
    for (const [x, to] of [[-0.3, -0.4], [0.22, 0.34]]) pen.limb(deep(look, fur, 0.2), [[x, -0.36], [(x + to) / 2 + 0.03, -0.18], [to, -0.02]], [0.08, 0.05, 0.045]);
    pen.blob(fur, [[-0.46, -0.46], [-0.3, -0.58], [0.06, -0.54], [0.36, -0.58], [0.4, -0.38], [0.04, -0.25], [-0.38, -0.27]]);
    stripes([[[-0.22, -0.56], [-0.18, -0.38]], [[-0.03, -0.55], [0.02, -0.38]], [[0.16, -0.55], [0.18, -0.4]]]);
    for (const [x, to] of [[-0.34, -0.22], [0.28, 0.16]]) pen.limb(fur, [[x, -0.38], [(x + to) / 2 - 0.02, -0.18], [to, -0.02]], [0.09, 0.055, 0.048]);
    head(0.46, -0.7, 'open');
  } else if (pose === 'reach') {
    pen.limb(fur, [[-0.12, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(deep(look, fur, 0.2), [[0.06, -0.7], [0.22, -0.72], [0.34, -0.84]], [0.06, 0.05, 0.05]);
    pen.blob(fur, [[0.04, -0.86], [0.18, -0.7], [0.18, -0.4], [0.16, -0.12], [0, -0.02], [-0.24, -0.06], [-0.26, -0.3], [-0.14, -0.66]]);
    pen.limb(fur, [[-0.12, -0.18], [0.04, -0.12], [-0.02, -0.02]], [0.12, 0.08, 0.05]);
    pen.limb(fur, [[0.04, -0.7], [0.26, -0.86], [0.36, -1.08]], [0.07, 0.055, 0.052]);
    head(0.02, -0.98, 'open', -0.08);
  } else {
    pen.limb(fur, [[0.2, -0.06], [0.48, -0.02], [0.62, -0.14], [0.54, -0.3]], [0.06, 0.06, 0.055, 0.03]);
    pen.blob(fur, [[0, -0.76], [0.17, -0.64], [0.24, -0.4], [0.33, -0.12], [0.24, 0], [-0.24, 0], [-0.33, -0.12], [-0.24, -0.4], [-0.17, -0.64]]);
    stripes([[[-0.29, -0.3], [-0.16, -0.27]], [[-0.24, -0.44], [-0.13, -0.41]], [[0.29, -0.3], [0.16, -0.27]], [[0.24, -0.44], [0.13, -0.41]]]);
    for (const s of [-1, 1]) pen.limb(fur, [[s * 0.08, -0.4], [s * 0.08, -0.2], [s * 0.075, -0.03]], [0.066, 0.055, 0.052]);
    head(0, -0.84, pose === 'listen' ? 'shut' : 'open', pose === 'listen' ? -0.12 : 0);
  }
}

// ── The wall ─────────

/** One painted field. Its lower edge is at y = 0. */
const [WIDE, HIGH] = [1.36, 1.17];
const POST = 0.19;
const FRIEZE = 0.15;
const DADO = 0.19;

type Trace = (c: Ctx) => void;

/** Paint on the wall: no rims, chalky */
class Brush extends Pen {
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Brush(ctx, this.look, this.pixel * size, 0));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: Trace) {
    super.form(color, trace, 0);
  }
  limb(color: string, points: readonly Dot[], widths: readonly number[]) {
    super.limb(color, points, widths, 0);
  }
}

interface Paints {
  field: string;
  /** The same field in the shade */
  dim: string;
  leaves: readonly [string, string, string];
  wood: string;
  marble: string;
  marbleDark: string;
  water: string;
  quince: string;
  seed: string;
  petals: readonly string[];
}

interface Wall {
  brick: readonly string[];
  mortar: string;
  edge: string;
  cream: string;
  red: string;
  gold: string;
  night: string;
  green: string;
  plumes: readonly string[];
}

interface Field {
  /** For what is painted */
  brush: Pen;
  /** For what is real */
  pen: Pen;
  look: Look;
  wall: Wall;
  paints: Paints;
  /** Sizes, 0 to 1 and more */
  plaster: number;
  bird: (k: number, x: number, y: number, size: number, pose: BirdPose, mode: 'paint' | 'half' | 'real' | 'gone', more?: { mirror?: boolean; turn?: number; load?: boolean; wide?: boolean }) => void;
  roll: readonly number[];
}

/** A closed line that always runs the same way around, so shapes in one path add up. */
function ring(c: Ctx, points: readonly Dot[], smooth = true) {
  const area = points.reduce((sum, [x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length];
    return sum + x * ny - nx * y;
  }, 0);
  const list = area < 0 ? [...points].reverse() : points;
  if (smooth) traceSmooth(c, list);
  else {
    list.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
    c.closePath();
  }
}

/** Bricks behind the plaster. The wall is the same everywhere, so holes next to each other fit. */
function bricks(pen: Pen, { brick, mortar }: Wall, trace: Trace, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  const [w, h] = [0.15, 0.062];
  pen.clip(trace, () => {
    pen.flat(mortar, x0, y0, x1 - x0, y1 - y0);
    for (let j = Math.floor(y0 / h); j * h < y1; j++) for (let i = Math.floor(x0 / w) - 1; i * w < x1; i++) {
      const color = brick[wrap(i * 3 + j * 5 + (j % 3) * i, brick.length)];
      pen.flat(color, i * w + (wrap(j, 2) ? w / 2 : 0) + 0.006, j * h + 0.006, w - 0.012, h - 0.012, 0.008);
    }
  });
}

/** Where the plaster has come down */
function hole(pen: Pen, wall: Wall, x: number, y: number, size: number, seed: number, stretch = 1) {
  if (size < 0.03) return;
  const count = 11;
  const jag = (k: number) => 0.72 + 0.34 * Math.abs(Math.sin(k * 2.3 + seed * 40)) + 0.12 * Math.sin(k * 5.1 + seed * 90);
  const edge = (grow: number): Trace => (c) => {
    for (let k = 0; k < count; k++) c.lineTo(...(((r) => [x + Math.cos((k / count) * TAU) * r * stretch, y + Math.sin((k / count) * TAU) * r] as const)(size * jag(k) * grow + (grow > 1 ? 0.012 : 0))));
    c.closePath();
  };
  pen.form(wall.edge, edge(1.12), 0.012);
  const reach = size * 1.3 * Math.max(1, stretch);
  bricks(pen, wall, edge(1), [x - reach, y - reach, x + reach, y + reach]);
  // The thickness of the plaster throws a little shade
  pen.clip(edge(1), () => pen.stroke(withAlpha(pen.look.ink, 0.4), 0.03, (c) => {
    c.translate(0.012, 0.014);
    edge(1)(c);
    c.translate(-0.012, -0.014);
  }));
}

function crack(pen: Pen, color: string, x: number, y: number, angle: number, length: number, seed: number, depth = 0) {
  const points: Dot[] = [[x, y]];
  let turn = angle;
  const count = 6;
  for (let k = 1; k <= count; k++) {
    turn += Math.sin(seed * 77 + k * 3.7 + depth) * 0.75;
    points.push(polar(length / count, turn, ...points[k - 1]));
    turn = mix(turn, angle, 0.5);
  }
  pen.line(color, 0.008 - depth * 0.002, ...points);
  if (depth < 1) for (const k of [2, 4]) crack(pen, color, ...points[k], angle + (k === 2 ? 0.9 : -0.8), length * 0.42, seed + k * 0.13, depth + 1);
}

// ── What is painted ─────────

function leafStroke(pen: Pen, color: string, x: number, y: number, length: number, angle: number, fat = 0.24, rib?: string) {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  pen.form(color, (c) => {
    c.moveTo(0, 0);
    c.quadraticCurveTo(length * 0.4, -length * fat * 2, length, -length * 0.04);
    c.quadraticCurveTo(length * 0.4, length * fat * 1.7, 0, 0);
  });
  if (rib && pen.pixel * length > 14) pen.line(rib, length * 0.045, [length * 0.12, 0], [length * 0.78, -length * 0.03]);
  ctx.restore();
}

function fruit(pen: Pen, { quince, seed, leaves }: Paints, kind: number, x: number, y: number, size: number, open: boolean) {
  const { look } = pen;
  pen.at(x, y, size, (f) => {
    if (kind === 0) {
      f.blob(deep(look, quince, 0.16), [[0, -0.92], [0.5, -0.5], [0.92, 0.1], [0.66, 0.78], [0.1, 0.8], [-0.62, 0.84], [-0.92, 0.2], [-0.46, -0.5]]);
      f.blob(quince, [[-0.06, -0.86], [0.32, -0.44], [0.66, 0.1], [0.42, 0.66], [-0.1, 0.68], [-0.66, 0.72], [-0.86, 0.16], [-0.42, -0.5]]);
      f.disc(light(look, quince, 0.55), -0.4, 0.04, 0.15, 0.26, 0.3);
      for (const a of [-0.6, 0, 0.6]) leafStroke(f, leaves[0], 0.02, 0.72, 0.36, Math.PI / 2 + a, 0.3);
    } else {
      f.disc(deep(look, seed, 0.16), 0.06, 0.06, 0.9);
      f.disc(seed, -0.06, 0, 0.82);
      f.form(seed, (c) => {
        c.moveTo(-0.3, 0.7);
        for (const [k, px] of [-0.4, -0.2, 0, 0.2, 0.4].entries()) c.lineTo(px, k % 2 ? 0.94 : 1.34);
        c.lineTo(0.3, 0.7);
      });
      if (open) {
        f.blob(look.pale, [[-0.5, -0.3], [0.1, -0.56], [0.56, -0.1], [0.2, 0.46], [-0.4, 0.3]]);
        for (let i = 0; i < 8; i++) f.disc(deep(look, seed, 0.3), ...polar(i ? 0.3 : 0, i * 0.9, 0.02, -0.06), 0.13);
      } else f.disc(light(look, seed, 0.5), -0.4, -0.3, 0.14, 0.24, 0.5);
    }
  }, 0);
}

/** A tree whose crown is a few cushions of broad leaves, with plaster between them */
function tree(field: Field, x: number, y: number, size: number, kind: number, seed: number) {
  const { brush, paints } = field;
  const { leaves, wood } = paints;
  brush.at(x, y, size, (p) => {
    const lean = Math.sin(seed * 50) * 0.05;
    p.limb(wood, [[0, 0.02], [0.02 - lean, -0.24], [lean, -0.5]], [0.042, 0.03, 0.022]);
    const cushions: readonly (readonly [number, number, number])[] = [[lean, -0.98, 0.19], [-0.27, -0.84, 0.18], [0.3, -0.85, 0.18], [-0.4, -0.6, 0.16], [0.42, -0.6, 0.16], [0.02, -0.7, 0.2]];
    for (const [cx, cy] of cushions) p.limb(wood, [[lean, -0.44], [cx * 0.5 + lean, mix(-0.44, cy, 0.55)], [cx, cy]], [0.02, 0.014, 0.008]);
    cushions.forEach(([cx, cy, r], n) => {
      p.blob(leaves[0], Array.from({ length: 8 }, (_, i) => polar(r * (0.72 + 0.14 * Math.sin(i * 2.7 + seed * 30 + n)), (i / 8) * TAU, cx, cy)));
      const count = 13;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * TAU + seed * 9 + n;
        const [lx, ly] = polar(r * (i % 2 ? 0.34 : 0.62), a, cx, cy);
        const lit = Math.cos(a + 2.2) > 0.1;
        leafStroke(p, leaves[i % 2 ? (lit ? 2 : 1) : lit ? 1 : 0], lx, ly, r * 0.68, a + Math.sin(i * 5 + n) * 0.5, 0.25, leaves[i % 2 ? 0 : 1]);
      }
    });
    cushions.forEach(([cx, cy, r], n) => {
      for (const k of n % 2 ? [0, 1] : [0]) {
        const [fx, fy] = polar(r * 0.52, 1.2 + k * 2.4 + n * 1.7 + seed * 5, cx, cy);
        fruit(p, paints, kind, fx, fy, 0.058, n === 1 && k === 0);
      }
    });
  });
}

function iris(pen: Pen, { leaves, petals, quince }: Paints, tint: number) {
  for (const [a, l] of [[-1.95, 0.24], [-1.2, 0.26], [-1.7, 0.34], [-1.4, 0.32]] as const) leafStroke(pen, leaves[a < -1.6 ? 1 : 0], 0, 0.02, l, a, 0.09);
  for (const [x, y, s] of [[-0.06, -0.38, 1], [0.08, -0.3, 0.84]] as const) {
    pen.line(leaves[1], 0.014, [x * 0.2, 0], [x, y]);
    const color = petals[tint % petals.length];
    for (const a of [-0.9, -Math.PI + 0.9]) leafStroke(pen, color, x, y - 0.01, 0.08 * s, a, 0.42);
    for (const a of [0.7, Math.PI - 0.7, Math.PI / 2]) leafStroke(pen, light(pen.look, color, 0.3), x, y - 0.01, 0.085 * s, a, 0.4);
    pen.disc(quince, x, y, 0.016 * s);
  }
}
function poppies(pen: Pen, { leaves, petals, seed }: Paints, tint: number) {
  for (const a of [-2.7, -2.2, -0.9, -0.4]) leafStroke(pen, leaves[a < -1.5 ? 1 : 0], 0, 0.01, 0.17, a, 0.2);
  for (const [i, [x, y]] of ([[-0.11, -0.27], [0.02, -0.36], [0.13, -0.23]] as const).entries()) {
    pen.curve(leaves[1], 0.012, [[0, 0], [x * 0.4, y * 0.6], [x, y]]);
    const color = i === 1 ? petals[(tint + 1) % petals.length] : tint % 2 ? seed : petals[tint % petals.length];
    for (const a of [0.2, 2.94, -1.57]) pen.disc(a < 0 ? deep(pen.look, color, 0.14) : color, ...polar(0.03, a, x, y), 0.042, 0.036);
    pen.disc(leaves[0], x, y - 0.006, 0.016);
  }
}
function roseBush(pen: Pen, { leaves, petals }: Paints, tint: number) {
  for (const [x, y, r] of [[-0.12, -0.08, 0.1], [0.12, -0.08, 0.1], [0, -0.16, 0.12]] as const) {
    pen.disc(leaves[0], x, y, r);
    for (let i = 0; i < 7; i++) leafStroke(pen, leaves[1 + (i % 2)], ...polar(r * 0.42, i * 0.9 + 0.4, x, y), 0.08, i * 0.9 + 0.4, 0.28);
  }
  for (const [i, [x, y]] of ([[-0.14, -0.13], [0.03, -0.22], [0.15, -0.1], [-0.03, -0.09]] as const).entries()) {
    const color = petals[(tint + (i % 2)) % petals.length];
    pen.disc(color, x, y, 0.04);
    pen.arc(deep(pen.look, color, 0.3), 0.01, x, y, 0.021, 0.3, 4.4);
    pen.disc(light(pen.look, color, 0.45), x - 0.005, y - 0.004, 0.009);
  }
}
const SHRUBS: readonly ((pen: Pen, paints: Paints, tint: number) => void)[] = [iris, poppies, roseBush];

/** A low fence of reeds */
function fence(pen: Pen, { marble, marbleDark }: Paints, gate: number) {
  const [y0, y1] = [-0.19, -0.02];
  const step = 0.105;
  const count = Math.ceil(WIDE / step) + 1;
  for (let i = 0; i < count; i++) {
    const x = -WIDE / 2 + i * step;
    if (Math.abs(x + step / 2 - gate) < 0.1) continue;
    pen.line(marbleDark, 0.017, [x, y0], [x + step, y1]);
    pen.line(marble, 0.017, [x + step, y0], [x, y1]);
  }
  for (const y of [y0, y1]) for (const [a, b] of [[-WIDE / 2, gate - 0.1], [gate + 0.1, WIDE / 2]] as const) if (b > a) pen.line(marble, 0.026, [a, y], [b, y]);
  for (const x of [gate - 0.1, gate + 0.1]) if (Math.abs(x) < WIDE / 2) {
    pen.line(marble, 0.034, [x, 0], [x, -0.27]);
    pen.disc(marble, x, -0.29, 0.032);
  }
}

function fountain(pen: Pen, { marble, marbleDark, water }: Paints) {
  const { look } = pen;
  const spray = light(look, water, 0.5);
  for (const s of [-1, 1]) for (const [r, h] of [[0.16, 0.2], [0.26, 0.13]] as const) pen.curve(spray, 0.022, [[0, -0.56], [s * r * 0.4, -0.58 - h], [s * r, -0.6 - h * 0.35], [s * r * 1.16, -0.46]]);
  pen.curve(spray, 0.03, [[0, -0.54], [0, -0.86]]);
  pen.disc(spray, 0, -0.88, 0.035);
  pen.poly(marbleDark, [[-0.14, 0.02], [-0.05, -0.12], [-0.055, -0.38], [0.055, -0.38], [0.05, -0.12], [0.14, 0.02]]);
  pen.poly(marble, [[-0.14, 0.02], [-0.05, -0.12], [-0.055, -0.38], [0.01, -0.38], [0.0, -0.12], [0.05, 0.02]]);
  pen.disc(marble, 0, -0.2, 0.075, 0.03);
  pen.form(marbleDark, (c) => {
    c.moveTo(-0.37, -0.47);
    c.bezierCurveTo(-0.26, -0.32, 0.26, -0.32, 0.37, -0.47);
    c.closePath();
  });
  for (let i = -3; i <= 3; i++) leafStroke(pen, marble, i * 0.07, -0.37 - Math.abs(i) * 0.008, 0.09, -Math.PI / 2 + i * 0.24, 0.3);
  pen.disc(marble, 0, -0.475, 0.39, 0.06);
  pen.disc(water, 0, -0.478, 0.34, 0.042);
  pen.curve(spray, 0.012, [[-0.2, -0.48], [-0.12, -0.47], [-0.04, -0.485], [0.04, -0.475]]);
}

/** A garland arch */
function roseArch(pen: Pen, { marble, leaves, petals }: Paints, tint: number) {
  for (const s of [-1, 1]) for (const d of [0, 0.075]) pen.line(marble, 0.02, [s * (0.36 + d), 0.02], [s * (0.36 + d), -0.5]);
  for (const r of [0.36, 0.435]) pen.stroke(marble, 0.02, (c) => c.arc(0, -0.5, r, Math.PI, TAU));
  const path = (t: number): Dot => (t < 0.28 ? [-0.4, mix(0, -0.5, t / 0.28)] : t > 0.72 ? [0.4, mix(-0.5, 0, (t - 0.72) / 0.28)] : polar(0.4, Math.PI + ((t - 0.28) / 0.44) * Math.PI, 0, -0.5));
  for (let i = 0; i < 52; i++) {
    const [x, y] = path((i + 0.5) / 52);
    leafStroke(pen, leaves[i % 3], x, y, 0.105, i * 2.4, 0.27);
  }
  for (let i = 0; i < 19; i++) {
    const [px, py] = path((i + 0.5) / 19);
    const [x, y] = [px + (i % 2 ? 0.035 : -0.035), py];
    const color = petals[(tint + i) % petals.length];
    pen.disc(color, x, y, 0.045);
    pen.arc(deep(pen.look, color, 0.3), 0.011, x, y, 0.024, 0.3, 4.4);
    pen.disc(light(pen.look, color, 0.45), x, y, 0.01);
  }
}

// ── Birds. One unit tall, their feet at y = 0, looking right. ─────────

type BirdPose = 'stand' | 'sing' | 'fly' | 'peck' | 'walk';

interface Plumage {
  back: string;
  breast: string;
  wing: string;
  mark: string;
  bill: string;
  /** 0 plain, 1 spotted, 2 collar, 3 crest, 4 cap, 5 long tail */
  kind: number;
}

const HEADS: Record<BirdPose, readonly [number, number, number]> = { stand: [0.24, -0.88, 0], sing: [0.2, -0.96, -0.55], fly: [0.46, -0.62, -0.12], peck: [0.46, -0.36, 0.7], walk: [0.3, -0.9, 0.05] };
const BODIES: Record<BirdPose, readonly Dot[]> = {
  stand: [[-0.36, -0.28], [-0.24, -0.52], [0.0, -0.74], [0.22, -0.84], [0.38, -0.66], [0.38, -0.4], [0.22, -0.18], [-0.04, -0.12], [-0.24, -0.16]],
  sing: [[-0.34, -0.22], [-0.24, -0.48], [-0.02, -0.76], [0.18, -0.9], [0.36, -0.7], [0.4, -0.42], [0.24, -0.18], [-0.02, -0.1], [-0.22, -0.12]],
  fly: [[-0.44, -0.42], [-0.2, -0.6], [0.12, -0.68], [0.42, -0.6], [0.42, -0.44], [0.18, -0.28], [-0.14, -0.28]],
  peck: [[-0.42, -0.42], [-0.3, -0.62], [-0.04, -0.7], [0.24, -0.6], [0.46, -0.4], [0.38, -0.22], [0.18, -0.16], [-0.1, -0.14], [-0.32, -0.24]],
  walk: [[-0.36, -0.32], [-0.22, -0.54], [0.04, -0.74], [0.28, -0.84], [0.42, -0.66], [0.4, -0.4], [0.24, -0.2], [-0.02, -0.14], [-0.24, -0.2]],
};

const tailOf = (pose: BirdPose): readonly [Dot, number] => {
  const root: Dot = pose === 'fly' ? [-0.36, -0.42] : pose === 'peck' ? [-0.34, -0.5] : [-0.28, -0.26];
  return [root, pose === 'fly' ? Math.PI * 1.0 : pose === 'peck' ? Math.PI * 1.14 : pose === 'sing' ? Math.PI * 0.76 : Math.PI * 0.88];
};
const FLAP: readonly (readonly Dot[])[] = [
  [[0.18, -0.5], [0.14, -0.78], [-0.02, -1.14], [-0.3, -1.3], [-0.26, -0.96], [-0.34, -0.72], [-0.14, -0.46]],
  [[0.1, -0.54], [0.24, -0.86], [0.2, -1.22], [0.42, -1.02], [0.36, -0.6]],
];

/** The outline, for shadows and for the place where a bird has been */
const birdOutline = (pose: BirdPose, kind: number): Trace => (c) => {
  const [hx, hy, turn] = HEADS[pose];
  ring(c, BODIES[pose]);
  ring(c, Array.from({ length: 10 }, (_, i) => polar(0.19, (i / 10) * TAU, hx, hy)));
  ring(c, [polar(0.17, turn - 0.4, hx, hy), polar(0.4, turn, hx, hy), polar(0.17, turn + 0.4, hx, hy)], false);
  const [root, a] = tailOf(pose);
  const long = kind === 5 ? 0.86 : 0.54;
  ring(c, [polar(0.07, a + Math.PI / 2, ...root), polar(long, a + 0.24, ...root), polar(long * 1.04, a, ...root), polar(long, a - 0.24, ...root), polar(0.07, a - Math.PI / 2, ...root)], false);
  if (pose === 'fly') for (const wing of FLAP) ring(c, wing);
  else for (const x of [0, 0.14]) ring(c, [[x - 0.02, -0.2], [x + 0.02, -0.2], [x + 0.04, 0], [x - 0.0, 0]], false);
};

function drawBird(pen: Pen, plume: Plumage, pose: BirdPose, wide = false) {
  const { look } = pen;
  const { back, breast, wing, mark, bill, kind } = plume;
  const line = distinct(back, [look.ink, look.pale], 90);
  const [root, tail] = tailOf(pose);
  const long = kind === 5 ? 0.86 : 0.54;
  for (const [i, turn] of [0.2, -0.2, 0].entries()) pen.limb(i === 2 ? mark : wing, [root, polar(long * 0.5, tail + turn * 0.8, ...root), polar(long * (i === 2 ? 1 : 0.94), tail + turn, ...root)], [0.07, 0.068, 0.045]);
  if (pose === 'fly') pen.blob(deep(look, wing, 0.24), FLAP[1]);
  else for (const [x, far] of pose === 'walk' ? ([[-0.02, -0.1], [0.12, 0.16]] as const) : ([[0, 0.02], [0.14, 0.02]] as const)) pen.line(bill, 0.036, [x, -0.2], [x + far, 0], [x + far + 0.08, 0.01]);
  const trace: Trace = (c) => traceSmooth(c, BODIES[pose]);
  pen.form(back, trace);
  pen.clip(trace, () => {
    if (pose === 'fly') pen.disc(breast, 0.24, -0.34, 0.36, 0.17, -0.1);
    else if (pose === 'peck') pen.disc(breast, 0.24, -0.2, 0.34, 0.2, 0.3);
    else pen.disc(breast, 0.32, -0.38, 0.28, 0.4, 0.16);
    if (kind === 1) for (let i = 0; i < 12; i++) pen.disc(mark, 0.12 + (i % 4) * 0.09, (pose === 'fly' ? -0.44 : pose === 'peck' ? -0.4 : -0.62) + Math.floor(i / 4) * 0.13 + (i % 2) * 0.06, 0.03);
  });
  const [hx, hy, turn] = HEADS[pose];
  if (kind === 2) pen.limb(mark, [polar(0.2, turn + 2.5, hx, hy), polar(0.2, turn + 0.9, hx, hy)], [0.05, 0.05]);
  pen.at(hx, hy, 1, (h) => {
    if (kind === 3) for (const a of [-2.7, -2.3, -1.9]) {
      h.limb(mark, [polar(0.12, a), polar(0.38, a - 0.1)], [0.045, 0.034]);
      h.disc(line, ...polar(0.38, a - 0.1), 0.026);
    }
    const open = pose === 'sing' ? 0.34 : 0.04;
    h.at(0.13, 0.0, 1, (b) => b.poly(bill, [[0, -0.07], [0.24, 0.0], [0, 0.03]]), -open * 0.6, false, 0.02);
    h.at(0.13, 0.03, 1, (b) => b.poly(deep(look, bill, 0.16), [[0, -0.03], [0.2, 0.0], [0, 0.05]]), open * 0.7, false, 0.02);
    const skull: Trace = (c) => c.ellipse(0, 0, 0.195, 0.18, 0, 0, TAU);
    h.form(back, skull);
    h.clip(skull, () => {
      h.disc(breast, 0.1, 0.13, 0.17, 0.11);
      if (kind === 4 || kind === 5) h.disc(mark, -0.03, -0.14, 0.2, 0.12);
    });
    const face = distinct(back, [look.ink, look.pale], 90);
    if (wide) {
      h.ball(look.pale, 0.06, -0.03, 0.07, 0.07, 0, 0.02);
      h.disc(look.ink, 0.075, -0.03, 0.032);
    } else if (pose === 'sing') h.arc(face, 0.026, 0.05, 0.0, 0.04, Math.PI * 1.1, Math.PI * 1.9);
    else h.disc(face, 0.065, -0.03, 0.03);
  }, turn);
  if (pose === 'fly') {
    pen.blob(wing, FLAP[0]);
    for (const [a, b] of [[[-0.02, -0.62], [-0.16, -1.08]], [[-0.1, -0.56], [-0.22, -0.86]]] as const) pen.line(light(look, wing, 0.45), 0.04, a, b);
    return;
  }
  const low = pose === 'peck' ? [-0.02, -0.44] : [0.0, -0.5];
  pen.at(low[0], low[1], 1, (w) => {
    w.blob(wing, [[0.16, -0.1], [0.02, -0.18], [-0.2, -0.02], [-0.46, 0.22], [-0.2, 0.2], [0.02, 0.2], [0.16, 0.08]]);
    for (const k of [0, 1]) w.curve(light(look, wing, 0.45), 0.036, [[-0.3 + k * 0.16, 0.12 - k * 0.02], [-0.12 + k * 0.1, 0.08 - k * 0.05], [0.02 + k * 0.05, -0.02 - k * 0.04]]);
  }, pose === 'peck' ? -0.36 : 0);
}

function drawPeacock(pen: Pen, plume: Plumage, [eye, heart]: readonly [string, string]) {
  const { look } = pen;
  const { back, wing, mark, bill } = plume;
  // The train hangs down over the edge
  pen.blob(wing, [[-0.1, -0.5], [-0.42, -0.36], [-0.8, 0.1], [-1.02, 0.74], [-0.74, 0.86], [-0.46, 0.66], [-0.16, 0.14], [0.06, -0.22]]);
  for (const [x, y] of [[-0.42, -0.1], [-0.24, 0.02], [-0.62, 0.18], [-0.42, 0.28], [-0.8, 0.46], [-0.58, 0.54], [-0.86, 0.7]] as const) {
    pen.disc(mark, x, y, 0.095, 0.08, -0.9);
    pen.disc(eye, x, y, 0.06, 0.05, -0.9);
    pen.disc(heart, x + 0.008, y, 0.028);
  }
  for (const x of [0, 0.14]) pen.line(bill, 0.036, [x, -0.2], [x + 0.02, 0], [x + 0.1, 0.01]);
  pen.blob(back, [[-0.24, -0.4], [-0.1, -0.56], [0.12, -0.66], [0.22, -0.98], [0.26, -1.2], [0.42, -1.22], [0.42, -0.96], [0.42, -0.62], [0.32, -0.3], [0.06, -0.16], [-0.16, -0.22]]);
  pen.blob(eye, [[0.1, -0.5], [-0.06, -0.54], [-0.34, -0.26], [-0.1, -0.24], [0.1, -0.3]]);
  for (const a of [-2.0, -1.7, -1.4]) {
    const tip = polar(0.3, a, 0.34, -1.26);
    pen.line(back, 0.022, [0.34, -1.26], tip);
    pen.disc(mark, ...tip, 0.035);
  }
  pen.poly(bill, [[0.44, -1.3], [0.64, -1.22], [0.44, -1.18]], 0.02);
  pen.ball(back, 0.35, -1.24, 0.13);
  pen.disc(look.pale, 0.39, -1.26, 0.05);
  pen.disc(look.ink, 0.4, -1.26, 0.026);
}

function drawBee(pen: Pen, gold: string, stripe: string) {
  const { look } = pen;
  for (const [x, turn] of [[-0.12, -0.5], [0.1, 0.1]] as const) pen.ball(light(look, stripe, 0.86), x, -0.42, 0.17, 0.27, turn);
  const body: Trace = (c) => c.ellipse(0, 0, 0.46, 0.33, 0, 0, TAU);
  pen.form(gold, body);
  pen.clip(body, () => {
    for (const x of [-0.34, -0.08]) pen.flat(stripe, x, -0.4, 0.14, 0.8);
  });
  for (const x of [0.36, 0.46]) pen.curve(stripe, 0.035, [[0.3, -0.26], [x, -0.42], [x + 0.1, -0.44]]);
  pen.disc(look.ink, 0.28, -0.05, 0.045, 0.06);
  pen.arc(look.ink, 0.03, 0.34, 0.06, 0.07, 0.4, Math.PI * 0.8);
}

// ── The pictures ─────────

const shrubs = (field: Field, spots: readonly number[]) => spots.forEach((x, i) => field.brush.at(x, -0.06, 1 + Math.sin(i * 3 + field.roll[0] * 20) * 0.08, (p) => SHRUBS[(i + Math.floor(field.roll[1] * 3)) % 3](p, field.paints, i + Math.floor(field.roll[2] * 4)), 0, i % 2 === 1));

type Picture = (field: Field) => void;

/** One has pecked a hole in the picture and found bricks */
const quinces: Picture = (field) => {
  const { brush, pen, wall, paints, bird, plaster, roll } = field;
  shrubs(field, [-0.56, -0.3, 0.3, 0.56]);
  tree(field, -0.04, -0.06, 0.92, 0, roll[3]);
  fence(brush, paints, -0.04);
  const size = 0.1 + plaster * 0.09;
  hole(pen, wall, 0.5, -0.5, size, roll[4], 1.1);
  for (const [i, [x, y]] of ([[0.42, -0.05], [0.56, -0.02], [0.5, -0.09]] as const).entries()) pen.poly(i ? wall.edge : wall.brick[0], [[x - 0.03, y], [x, y - 0.03], [x + 0.034, y - 0.008], [x + 0.016, y + 0.016]], 0.01);
  bird(0, 0.5 - size * 1.1 - 0.13, -0.4, 0.31, 'peck', 'real', { wide: true });
  bird(1, 0.16, -0.84, 0.26, 'stand', 'half', { mirror: true });
  bird(2, -0.46, -0.76, 0.26, 'sing', 'paint');
  bird(3, -0.2, -0.5, 0.24, 'stand', 'paint');
  bird(4, 0.12, -0.02, 0.28, 'walk', 'real', { load: true });
  bird(5, 0.52, -0.8, 0.25, 'fly', 'half');
};

/** The water is only paint, but some of it has come out */
const basin: Picture = (field) => {
  const { brush, pen, paints, wall, look, bird, roll } = field;
  shrubs(field, [-0.6, -0.36, 0.36, 0.6]);
  tree(field, -0.52, -0.06, 0.72, 1, roll[3]);
  tree(field, 0.52, -0.06, 0.72, 0, roll[4]);
  fence(brush, paints, 2);
  brush.at(0, 0, 1.12, (p) => fountain(p, paints));
  const list = wall.plumes;
  const a = distinct(paints.field, [list[Math.floor(roll[5] * list.length)], ...list, look.pale], 110);
  const [b, c, d] = [distinct(a, [wall.gold, look.pale], 80), distinct(paints.field, [paints.leaves[2], paints.leaves[0]], 70), distinct(a, [wall.gold, look.pale], 90)];
  brush.at(-0.33, -0.54, 0.34, (p) => drawPeacock(p, { back: a, breast: b, wing: c, mark: d, bill: d, kind: 0 }, [distinct(d, [list[1 % list.length], ...list], 90), look.ink]), 0);
  bird(6, 0.3, -0.53, 0.27, 'peck', 'real', { mirror: true });
  bird(7, 0.2, -0.84, 0.26, 'fly', 'half', { mirror: true });
  bird(8, 0.5, -0.76, 0.23, 'sing', 'paint', { mirror: true });
  bird(9, -0.5, -0.8, 0.23, 'stand', 'paint');
  bird(10, 0.42, -0.02, 0.27, 'stand', 'real', { mirror: true });
  for (const [x, y, s] of [[0.1, 0.06, 1], [0.15, 0.14, 1.3], [0.08, 0.2, 0.9]] as const) pen.at(x, y, 0.03 * s, (p) => p.form(lerpColor(paints.water, look.pale, 0.2), (q) => {
    q.moveTo(0, -1.3);
    q.quadraticCurveTo(1.6, 0.9, 0, 0.9);
    q.quadraticCurveTo(-1.6, 0.9, 0, -1.3);
  }, 0.3));
};

/** One leaf more */
const painter: Picture = (field) => {
  const { brush, paints, bird, roll } = field;
  shrubs(field, [-0.6, -0.08, 0.2, 0.58]);
  tree(field, -0.26, -0.06, 0.94, 1, roll[3]);
  fence(brush, paints, -0.26);
  leafStroke(brush, paints.leaves[2], 0.16, -0.84, 0.17, -0.5, 0.3, paints.leaves[0]);
  bird(11, -0.5, -0.78, 0.26, 'stand', 'paint');
  bird(12, -0.2, -0.86, 0.26, 'sing', 'half', { mirror: true });
  bird(13, -0.08, -0.5, 0.24, 'stand', 'paint', { mirror: true });
  bird(14, -0.56, -0.02, 0.28, 'stand', 'real');
};

/** One of the bees is real. It does not know which. */
const arch: Picture = (field) => {
  const { brush, paints, bird, roll } = field;
  shrubs(field, [-0.6, -0.16, 0.16, 0.6]);
  fence(brush, paints, 0);
  brush.at(0, 0, 1.12, (p) => roseArch(p, paints, Math.floor(roll[3] * 4)));
  bird(15, 0.04, -0.33, 0.33, 'fly', 'gone');
  bird(17, 0.48, -0.78, 0.26, 'sing', 'half', { mirror: true });
  bird(18, -0.5, -0.84, 0.25, 'stand', 'paint');
  bird(19, 0.22, -0.02, 0.28, 'walk', 'real', { load: true, mirror: true });
  bird(20, -0.2, -0.02, 0.26, 'stand', 'real');
};

/** Most of them have gone; the holes still fit */
const empty: Picture = (field) => {
  const { brush, paints, bird, roll } = field;
  shrubs(field, [-0.58, -0.2, 0.16, 0.56]);
  tree(field, 0.3, -0.06, 0.92, 0, roll[3]);
  fence(brush, paints, 0.3);
  bird(21, -0.36, -0.7, 0.36, 'fly', 'gone');
  bird(22, -0.44, -0.36, 0.32, 'stand', 'gone');
  bird(23, 0.3, -0.82, 0.27, 'sing', 'gone', { mirror: true });
  bird(24, 0.5, -0.56, 0.25, 'stand', 'paint', { mirror: true });
  bird(25, 0.1, -0.62, 0.25, 'stand', 'half');
  bird(26, -0.12, -0.02, 0.28, 'walk', 'real', { load: true });
  bird(27, 0.24, -0.02, 0.26, 'walk', 'real');
};

const PICTURES: readonly Picture[] = [quinces, basin, painter, arch, empty];

// scheme-mode: semantic — plaster, bricks and leaves are mixed from the palette, foregrounds give the fields and the plumage
export const frescoGardenBirds: PatternGenerator = {
  name: 'fresco-garden-birds',
  displayName: 'Fresco Garden Birds',
  description:
    'A garden painted on an old wall, with quinces, pomegranates, a low fence and a fountain. Its birds have started to leave the plaster: some are half out, some left a hole in their shape, and one has pecked through the picture and found bricks.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gardenSize = getParam(options, paramDefs, 'gardenSize');
    const plaster = getParam(options, paramDefs, 'plaster');
    const birds = getParam(options, paramDefs, 'birds');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.49 * gardenSize, 105 * gardenSize);
    const [slideX, slideY, firstPicture, firstField, step] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const flockAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const brush = new Brush(ctx, look, unit, 0);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const main = look.brights[0];
    const tone = (hue: number, level: number) => (single ? toned(look, main, level) : near(look, hue, level));
    /** Old paint has lost some of its strength */
    const chalk = (color: string, by = 0.14) => lerpColor(color, single ? pale : lerpColor(near(look, 40, 0.8), pale, 0.4), night ? by * 0.6 : by);
    const cream = lerpColor(tone(42, 0.86), pale, night ? 0.2 : 0.55);
    const wall: Wall = {
      brick: [tone(16, 0.46), lerpColor(tone(16, 0.46), pale, 0.22), lerpColor(tone(20, 0.5), ink, 0.22), lerpColor(tone(28, 0.55), pale, 0.1)],
      mortar: lerpColor(tone(34, 0.6), ink, night ? 0.5 : 0.3),
      edge: night ? lerpColor(cream, ink, 0.1) : lerpColor(cream, pale, 0.4),
      cream: night ? lerpColor(cream, ink, 0.2) : cream,
      red: chalk(tone(8, night ? 0.32 : 0.36), 0.08),
      gold: tone(44, 0.7),
      night: single ? toned(look, main, 0.16) : lerpColor(near(look, 220, 0.24), ink, 0.35),
      green: chalk(tone(150, 0.36), 0.06),
      plumes: single ? [0.3, 0.7, 0.5, 0.9].map((level) => toned(look, main, level)) : look.brights.map((color) => toned(look, color, night ? 0.6 : 0.5)),
    };
    const grounds = [chalk(tone(185, night ? 0.4 : 0.66), 0.2), chalk(tone(8, night ? 0.32 : 0.42), 0.08), chalk(tone(42, night ? 0.56 : 0.76), 0.12), chalk(wall.night, 0.06), chalk(tone(130, night ? 0.36 : 0.74), 0.34)];
    if (single) grounds.splice(0, 5, ...[0.72, 0.4, 0.86, 0.2, 0.6].map((level) => toned(look, main, night ? level * 0.7 : level)));
    const paintsFor = (field: string): Paints => {
      const dark = contrastRatio(field, '#000000') < 5.5;
      const [a, b, c] = dark ? [0.36, 0.52, 0.7] : [0.26, 0.4, 0.55];
      const green = (hue: number, level: number) => chalk(tone(hue, level), 0.1);
      return {
        field,
        dim: lerpColor(field, ink, 0.26),
        leaves: [green(150, a), green(135, b), green(100, c)],
        wood: chalk(lerpColor(tone(24, dark ? 0.5 : 0.36), ink, 0.1), 0.1),
        marble: lerpColor(cream, field, 0.1),
        marbleDark: lerpColor(cream, field, 0.44),
        water: chalk(tone(200, dark ? 0.6 : 0.42), 0.1),
        quince: chalk(tone(46, 0.8), 0.06),
        seed: chalk(dark && contrastRatio(field, tone(6, 0.45)) < 1.7 ? tone(350, 0.7) : tone(6, 0.45), 0.06),
        petals: (single ? [0.92, 0.6, 0.78, 0.3] : [tone(340, 0.68), pale, tone(280, dark ? 0.62 : 0.4), tone(20, 0.6)]).map((color) => chalk(typeof color === 'number' ? toned(look, main, color) : color, 0.1)),
      };
    };

    const [across, down] = [WIDE + POST, HIGH + FRIEZE + DADO];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.7 + 0.55];
    const rows = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    const cols = [Math.floor((-halfX - offX) / across) - 2, Math.ceil((halfX - offX) / across) + 1];
    const stride = pick([1, 2, 3, 4], step);

    for (let row = rows[0]; row <= rows[1]; row++) {
      const y = offY + row * down;
      if (y + DADO < -halfY - 0.1 || y - HIGH - FRIEZE > halfY + 0.3) continue;
      const shift = offX + (wrap(row, 2) ? across / 2 : 0);
      const [left, right] = [-halfX - 0.1, halfX + 0.1];
      // The frieze: a wave that runs, and a row of leaves
      const deco = wrap(row + Math.floor(firstField * 5), 2);
      const top = y - HIGH - FRIEZE;
      pen.flat(deco ? wall.night : wall.red, left, top, right - left, FRIEZE);
      const beat = across / 12;
      for (let k = Math.floor((left - shift) / beat) - 1; shift + k * beat < right; k++) {
        const x = shift + k * beat;
        if (deco) {
          brush.limb(wall.cream, [[x - 0.02, top + 0.118], [x + 0.03, top + 0.105], [x + 0.055, top + 0.052], [x + 0.1, top + 0.04], [x + 0.108, top + 0.074], [x + 0.08, top + 0.08]], [0.012, 0.018, 0.016, 0.014, 0.012, 0.008]);
        } else {
          for (const a of [-0.9, -0.45, 0, 0.45, 0.9]) leafStroke(brush, k % 2 ? wall.gold : wall.cream, x + beat / 2, top + 0.125, a ? 0.075 : 0.088, -Math.PI / 2 + a, 0.17);
          brush.disc(k % 2 ? wall.cream : wall.gold, x, top + 0.114, 0.011);
        }
      }
      for (const line of [top, top + FRIEZE - 0.022]) pen.flat(wall.cream, left, line, right - left, 0.022);

      // The dado: stone that somebody has painted, too
      pen.flat(deco ? wall.red : wall.night, left, y, right - left, DADO);

      for (let col = cols[0]; col <= cols[1]; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + WIDE / 2 + POST + 0.15) continue;
        const own = rolls(placeAt(row, col), 12);
        const paints = paintsFor(grounds[wrap(col * 2 + row * 3 + Math.floor(firstField * 5), 5)]);
        const picture = PICTURES[wrap(col * stride + row * 2 + Math.floor(firstPicture * 5), 5)];

        // Panels of the dado
        for (const s of [-1, 0, 1]) {
          const px = x + s * 0.46;
          brush.box(deco ? lerpColor(wall.red, ink, 0.25) : lerpColor(wall.night, pale, 0.12), px - 0.2, y + 0.06, 0.4, 0.108);
          brush.poly(s ? wall.gold : wall.cream, [[px - 0.17, y + 0.114], [px, y + 0.068], [px + 0.17, y + 0.114], [px, y + 0.16]]);
          brush.poly(s ? wall.green : wall.red, [[px - 0.1, y + 0.114], [px, y + 0.087], [px + 0.1, y + 0.114], [px, y + 0.141]]);
        }

        // The post on the right of the field: vases and leaves on top of each other
        const post = x + WIDE / 2;
        brush.flat(deco ? wall.gold : wall.green, post, y - HIGH, POST, HIGH);
        for (const edge of [post, post + POST - 0.02]) brush.flat(wall.cream, edge, y - HIGH, 0.02, HIGH);
        const stem = post + POST / 2;
        const paint = deco ? wall.red : wall.cream;
        brush.line(paint, 0.012, [stem, y - 0.04], [stem, y - HIGH + 0.05]);
        for (let k = 0; k < 7; k++) {
          const py = y - 0.1 - k * 0.153;
          if (k % 3 === 0) {
            brush.form(paint, (c) => {
              c.moveTo(stem - 0.042, py - 0.05);
              c.bezierCurveTo(stem - 0.06, py + 0.02, stem - 0.016, py + 0.02, stem - 0.026, py + 0.05);
              c.lineTo(stem + 0.026, py + 0.05);
              c.bezierCurveTo(stem + 0.016, py + 0.02, stem + 0.06, py + 0.02, stem + 0.042, py - 0.05);
            });
          } else for (const s of [-1, 1]) {
            leafStroke(brush, paint, stem, py + 0.03, 0.075, s > 0 ? -0.5 : Math.PI + 0.5, 0.22);
            brush.disc(deco ? wall.cream : wall.gold, stem + s * 0.036, py - 0.044, 0.017);
          }
        }

        // The field itself
        const area: Trace = (c) => c.rect(-WIDE / 2, -HIGH, WIDE, HIGH);
        const real: (() => void)[] = [];
        pen.at(x, y, 1, (plain) => {
          const paint = new Brush(ctx, look, unit, 0);
          plain.clip(area, () => {
            paint.flat(paints.field, -WIDE / 2, -HIGH, WIDE, HIGH);
            // Uneven plaster, and the darker garden behind the fence
            for (let k = 0; k < 7; k++) paint.blob(withAlpha(k % 2 ? pale : ink, k % 2 ? 0.1 : 0.06), Array.from({ length: 7 }, (_, i) => polar((0.16 + own[k % 6] * 0.12) * (0.8 + 0.3 * Math.sin(i * 2.2 + k)), (i / 7) * TAU, (own[(k * 5) % 12] - 0.5) * WIDE, -own[(k * 7 + 3) % 12] * HIGH)));
            paint.form(paints.dim, (c) => {
              c.moveTo(-WIDE / 2, 0);
              for (let k = 0; k <= 9; k++) c.quadraticCurveTo(-WIDE / 2 + (k - 0.5) * (WIDE / 9), -0.33 - own[k] * 0.06, -WIDE / 2 + k * (WIDE / 9), -0.24 - own[(k + 2) % 12] * 0.04);
              c.lineTo(WIDE / 2, 0);
            });
          });
          const field: Field = {
            brush: paint,
            pen: plain,
            look,
            wall,
            paints,
            plaster,
            roll: own,
            bird: (k, bx, by, size, pose, mode, { mirror = false, turn = 0, load = false, wide = false } = {}) => {
              const [rank, kindRoll, a, b, c] = rolls(flockAt(row, col, k), 5);
              if (rank > birds + 0.02 && k > 0 && mode !== 'gone') return;
              const kind = Math.floor(kindRoll * 6);
              const list = wall.plumes;
              const at = Math.floor(a * list.length);
              const clear = (color: string) => distinct(paints.field, [color, ...list, cream], 90);
              const back = clear(list[at]);
              const wing = distinct(back, [list[(at + 1 + Math.floor(b * 3)) % list.length], ...list, pale], 80);
              const plume: Plumage = { back, wing, breast: distinct(back, [c < 0.5 ? cream : lerpColor(list[(at + 2) % list.length], pale, 0.5), cream, ink], 80), mark: distinct(wing, [c < 0.4 ? wall.gold : pale, wall.gold, ink], 80), bill: distinct(paints.field, [wall.gold, tone(18, 0.5), ink], 70), kind };
              const faded = (color: string) => chalk(lerpColor(color, paints.field, 0.14), 0.16);
              const old: Plumage = { ...plume, back: faded(back), wing: faded(wing), breast: faded(plume.breast), mark: faded(plume.mark), bill: faded(plume.bill) };
              if (mode === 'paint' || mode === 'half') paint.at(bx, by, size, (p) => drawBird(p, old, pose), turn, mirror);
              if (mode === 'paint') return;
              const shape = birdOutline(pose, kind);
              if (mode === 'gone') {
                plain.at(bx, by, size, (p) => {
                  p.form(wall.edge, shape, 0.12, wall.edge);
                  p.stroke(deep(look, wall.edge, 0.5), 0.012, shape);
                }, turn, mirror);
                // The bricks do not turn with the bird
                ctx.save();
                ctx.beginPath();
                ctx.save();
                ctx.translate(bx, by);
                ctx.scale(mirror ? -size : size, size);
                shape(ctx);
                ctx.restore();
                ctx.clip();
                bricks(plain, wall, (c2) => c2.rect(bx - size * 1.4, by - size * 1.6, size * 2.8, size * 2), [bx - size * 1.4, by - size * 1.6, bx + size * 1.4, by + size * 0.4]);
                ctx.restore();
                return;
              }
              const living = () => plain.at(bx, by, size, (p) => {
                const half: Trace = (q) => {
                  q.moveTo(-0.1, -2);
                  for (let i = 0; i <= 8; i++) q.lineTo(-0.06 + (i % 2 ? 0.07 : -0.03), -1.5 + i * 0.22);
                  q.lineTo(-0.1, 1);
                  q.lineTo(2, 1);
                  q.lineTo(2, -2);
                  q.closePath();
                };
                const show = () => {
                  ctx.save();
                  ctx.translate(mirror ? -0.17 : 0.17, 0.13);
                  ctx.beginPath();
                  shape(ctx);
                  ctx.fillStyle = withAlpha(ink, night ? 0.5 : 0.34);
                  ctx.fill();
                  ctx.restore();
                  if (load) {
                    // Everything it owns
                    p.line(deep(look, wall.gold, 0.7), 0.07, [0.42, -0.62], [-0.5, -1.06]);
                    p.line(wall.gold, 0.04, [0.42, -0.62], [-0.5, -1.06]);
                    p.blob(wall.plumes[(at + 2) % list.length], [[-0.5, -1.06], [-0.34, -0.9], [-0.3, -0.68], [-0.5, -0.56], [-0.72, -0.68], [-0.68, -0.9]]);
                    for (const [dx, dy] of [[-0.44, -0.78], [-0.58, -0.72], [-0.52, -0.88]] as const) p.disc(cream, dx, dy, 0.034);
                    p.poly(wall.plumes[(at + 2) % list.length], [[-0.5, -1.04], [-0.66, -1.16], [-0.62, -1.0]], 0.03);
                    p.poly(wall.plumes[(at + 2) % list.length], [[-0.5, -1.04], [-0.36, -1.18], [-0.36, -1.0]], 0.03);
                  }
                  drawBird(p, plume, pose, wide);
                };
                if (mode === 'half') {
                  p.clip(half, show);
                  // Flakes where it comes off the wall
                  for (const [i, [fx, fy]] of ([[-0.14, -0.94], [-0.18, -0.1], [-0.04, 0.02], [0.02, -1.04]] as const).entries()) p.poly(i % 2 ? paints.field : wall.edge, [[fx - 0.06, fy], [fx, fy - 0.06], [fx + 0.06, fy + 0.02], [fx, fy + 0.05]], 0.02);
                } else show();
              }, turn, mirror, 0.045);
              real.push(living);
            },
          };
          plain.clip(area, () => {
            // Broken corners belong to the wall behind the picture
            picture(field);
            const cracks = lerpColor(paints.field, ink, 0.5);
            const corner = own[5] < 0.5 ? -1 : 1;
            const lost = plaster * (0.14 + own[6] * 0.12);
            crack(plain, cracks, corner * (WIDE / 2 - 0.12), -HIGH + 0.1, corner > 0 ? 2.3 : 0.8, 0.34 + plaster * 0.4, own[7]);
            crack(plain, cracks, -corner * (WIDE / 2), -0.52 - own[8] * 0.2, corner > 0 ? -0.5 : Math.PI + 0.4, 0.24 + plaster * 0.3, own[9]);
            hole(plain, wall, corner * (WIDE / 2 - 0.03), -HIGH + 0.03, lost, own[8], 1.25);
          });
          // A frame around it
          plain.stroke(wall.cream, 0.026, (c) => c.rect(-WIDE / 2 + 0.013, -HIGH + 0.013, WIDE - 0.026, HIGH - 0.026));
          plain.stroke(deco ? wall.night : wall.red, 0.012, (c) => c.rect(-WIDE / 2 + 0.036, -HIGH + 0.036, WIDE - 0.072, HIGH - 0.072));
        });
        // The ledge below, on which one can stand
        const ledge = () => pen.at(x, y, 1, (plain) => {
          plain.box(wall.edge, -across / 2 - 0.01, -0.022, across + 0.02, 0.05, 0.006);
          plain.flat(withAlpha(ink, 0.3), -across / 2, 0.03, across, 0.022);
          for (const draw of real) draw();
          const people = crowdAt(row, col);
          if (picture === painter) {
            const wear = wearOf(look, people, paints.field);
            Object.assign(wear, { hat: 'wrap', legs: 'trousers', hatColor: distinct(wear.hair, [wall.gold, pale, ink], 75), sleeve: 0.95 } satisfies Partial<Wear>);
            const wood = tone(30, 0.58);
            plain.at(0.36, 0, 1, (p) => {
              p.limb(deep(look, wood, 0.2), [[-0.02, -0.62], [-0.2, 0.0]], [0.018, 0.02]);
              for (const [k, t] of [0.2, 0.42, 0.64, 0.86].entries()) p.box(wood, mix(0, 0.2, 1 - t) - 0.05 + k * 0.004, -0.62 * t - 0.012, 0.13, 0.028, 0.006);
              p.limb(wood, [[0, -0.64], [0.2, 0.0]], [0.018, 0.02]);
              p.at(0.13, -0.27, 0.6, (body) => {
                drawPerson(body, wear, { hip: [0.02, -0.46], neck: [-0.06, -0.77], hands: [[-0.16, -0.58], [-0.36, -0.86]], feet: [[-0.03, 0.02], [0.09, 0.23]], face: -1, nod: -0.04, mood: 'puff' }, {
                  held: [
                    (h) => {
                      h.arc(ink, 0.012, 0, 0.04, 0.05, Math.PI, TAU);
                      h.box(wall.edge, -0.06, 0.04, 0.12, 0.1, [0, 0, 0.03, 0.03], 0.018);
                      h.flat(paints.leaves[1], -0.055, 0.045, 0.11, 0.03);
                    },
                    (h) => {
                      h.line(deep(look, wood, 0.6), 0.036, [0.12, 0.06], [-0.13, -0.08]);
                      h.line(wood, 0.02, [0.12, 0.06], [-0.13, -0.08]);
                      h.poly(paints.leaves[2], [[-0.12, -0.05], [-0.1, -0.1], [-0.22, -0.13]], 0.014);
                    },
                  ],
                });
              }, 0, false, 0.03);
            });
          }
          if (picture === arch) {
            const stripe = lerpColor(ink, pale, 0.06);
            const bee = (p: Pen, x1: number, y1: number, size: number, turn: number, gold: string, dark: string) => p.at(x1, y1, size, (b) => drawBee(b, gold, dark), turn);
            bee(new Brush(ctx, look, unit, 0), -0.22, -0.86, 0.17, 0.2, chalk(wall.gold, 0.2), lerpColor(stripe, paints.field, 0.3));
            plain.disc(withAlpha(ink, 0.3), 0.215, -0.79, 0.085, 0.06);
            plain.curve(withAlpha(ink, 0.5), 0.008, [[-0.1, -0.98], [-0.04, -0.8], [0.03, -0.92], [0.05, -0.82], [0.1, -0.86]]);
            plain.at(0.18, -0.87, 0.21, (b) => drawBee(b, wall.gold, stripe), 0.1, false, 0.05);
          }
          if (picture === quinces || (picture === empty && own[10] < 0.6)) {
            const fur = own[11] < 0.4 ? tone(28, 0.58) : own[11] < 0.7 ? lerpColor(ink, pale, 0.12) : cream;
            plain.at(picture === quinces ? -0.4 : 0.52, 0.0, 0.42, (cat) => drawCat(cat, fur, deep(look, fur, 0.36), picture === quinces ? 'reach' : 'sit'), 0, false, 0.05);
          }
        });
        ledge();
      }
    }
    ctx.restore();
  },
};
