import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'oasisSize', label: 'Oasis Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'water', label: 'Water', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'dunes', label: 'Dunes', min: 0.3, max: 1.4, step: 0.05, defaultValue: 0.9 },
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
  straw(pen: Pen, color: string, front: boolean) {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(pen.look, 4, 0.42), pen.look.ink, pen.look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  },
  scarf(pen: Pen, color: string, front: boolean) {
    headcloth(pen, color, front);
    pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  },
  veil(pen: Pen, color: string, front: boolean) {
    headcloth(pen, color, front);
  },
  turban(pen: Pen, color: string) {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(pen.look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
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

/** The same person when only a few pixels tall: one outline round everything, then flat colours */
function drawTinyPerson(pen: Pen, { skin, hair, top, low, hat, hatColor, legs, child }: Wear, { hip, neck, hands, feet }: Pose, extra: Extras) {
  const { ctx } = pen;
  const size = child ? 0.15 : 0.125;
  const [hx, hy] = [neck[0] * 1.3, neck[1] - size];
  const hem = Math.max(feet[0][1], feet[1][1]) - 0.05;
  const gown: readonly Dot[] = legs === 'robe' || legs === 'skirt' ? [[neck[0] - 0.09, neck[1]], [neck[0] + 0.09, neck[1]], [Math.max(hip[0] + 0.12, feet[1][0]), hem], [Math.min(hip[0] - 0.12, feet[0][0]), hem]] : [[neck[0] - 0.09, neck[1]], [neck[0] + 0.09, neck[1]], [hip[0] + 0.09, hip[1] + 0.05], [hip[0] - 0.09, hip[1] + 0.05]];
  const limbs = (c: Ctx) => {
    for (const hand of hands) {
      c.moveTo(neck[0], neck[1] + 0.06);
      c.lineTo(...hand);
    }
  };
  pen.stroke(low, 0.09, (c) => {
    for (const foot of feet) {
      c.moveTo(...hip);
      c.lineTo(...foot);
    }
  });
  pen.poly(top, gown);
  pen.stroke(top, 0.07, limbs);
  pen.ball(skin, hx, hy, size);
  ctx.fillStyle = hat === 'none' ? hair : hatColor;
  ctx.beginPath();
  if (hat === 'straw') ctx.ellipse(hx, hy - size * 0.6, size * 1.7, size * 0.6, 0, 0, TAU);
  else ctx.arc(hx, hy - size * 0.15, size * 1.12, Math.PI, TAU);
  ctx.fill();
  if (extra.head) pen.at(hx, hy, size, extra.head, 0, false, 0.13);
  for (const i of [0, 1] as const) {
    const held = extra.held?.[i];
    if (held) pen.at(...hands[i], 1, held);
  }
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  if (pen.pixel < 14) {
    drawTinyPerson(pen, wear, pose, extra);
    return;
  }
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

// ── Goats, about one unit tall, their hooves at y = 0, looking right ─────────

interface Coat {
  base: string;
  /** Saddle, legs and the stripe on the face */
  patch: string;
  marked: boolean;
  horn: string;
  dark: string;
}
type GoatPose = 'stand' | 'graze' | 'leap' | 'climb' | 'lie' | 'rear' | 'back';

/** Far hind, far front, near hind, near front: where a leg starts, its knee and its hoof */
const GOAT_LEGS: Record<GoatPose, readonly (readonly [Dot, Dot, Dot])[]> = {
  stand: [[[-0.24, -0.42], [-0.2, -0.22], [-0.24, -0.02]], [[0.22, -0.44], [0.26, -0.22], [0.25, -0.02]], [[-0.34, -0.44], [-0.4, -0.22], [-0.36, -0.02]], [[0.3, -0.46], [0.33, -0.22], [0.33, -0.02]]],
  graze: [[[-0.24, -0.42], [-0.18, -0.22], [-0.22, -0.02]], [[0.22, -0.44], [0.16, -0.22], [0.1, -0.02]], [[-0.34, -0.44], [-0.42, -0.22], [-0.42, -0.02]], [[0.3, -0.46], [0.34, -0.22], [0.38, -0.02]]],
  back: [[[-0.24, -0.42], [-0.2, -0.22], [-0.24, -0.02]], [[0.22, -0.44], [0.26, -0.22], [0.25, -0.02]], [[-0.34, -0.44], [-0.4, -0.22], [-0.36, -0.02]], [[0.3, -0.46], [0.33, -0.22], [0.33, -0.02]]],
  leap: [[[-0.26, -0.44], [-0.44, -0.34], [-0.6, -0.16]], [[0.24, -0.48], [0.44, -0.46], [0.5, -0.3]], [[-0.34, -0.46], [-0.54, -0.42], [-0.72, -0.28]], [[0.32, -0.5], [0.52, -0.54], [0.6, -0.4]]],
  climb: [[[-0.26, -0.4], [-0.16, -0.22], [-0.26, 0]], [[0.24, -0.5], [0.4, -0.44], [0.42, -0.26]], [[-0.34, -0.42], [-0.34, -0.2], [-0.44, 0]], [[0.32, -0.52], [0.52, -0.5], [0.56, -0.34]]],
  rear: [[[-0.22, -0.4], [-0.1, -0.2], [-0.2, 0]], [[0.2, -0.56], [0.42, -0.62], [0.5, -0.48]], [[-0.32, -0.4], [-0.26, -0.2], [-0.4, 0]], [[0.28, -0.6], [0.48, -0.74], [0.58, -0.62]]],
  lie: [[[-0.2, -0.16], [-0.02, -0.06], [-0.16, -0.03]], [[0.26, -0.16], [0.46, -0.06], [0.28, -0.03]], [[-0.3, -0.16], [-0.08, -0.05], [-0.28, -0.02]], [[0.3, -0.16], [0.52, -0.04], [0.34, -0.02]]],
};

function drawGoat(pen: Pen, coat: Coat, pose: GoatPose = 'stand', bite?: (pen: Pen) => void) {
  const { look } = pen;
  const { base, patch, marked, horn, dark } = coat;
  const legs = GOAT_LEGS[pose];
  const drop = pose === 'lie' ? 0.3 : 0;
  const lean = pose === 'climb' ? -0.24 : pose === 'rear' ? -0.5 : pose === 'leap' ? -0.1 : 0;
  const leg = (i: number) => {
    const [hip, knee, hoof] = legs[i];
    const tone = marked ? patch : base;
    pen.limb(i < 2 ? deep(look, tone, 0.24) : tone, [hip, knee, hoof], [i % 2 ? 0.066 : 0.084, 0.04, 0.032]);
    const turn = Math.atan2(hoof[1] - knee[1], hoof[0] - knee[0]) - Math.PI / 2;
    pen.at(hoof[0], hoof[1], 1, (p) => p.box(dark, -0.036, -0.045, 0.085, 0.055, 0.012), pose === 'lie' ? 0 : turn);
  };
  leg(0);
  leg(1);
  pen.ctx.save();
  pen.ctx.translate(-0.3, -0.45 + drop);
  pen.ctx.rotate(lean);
  pen.ctx.translate(0.3, 0.45);
  const spine: readonly Dot[] = [[-0.47, -0.62], [-0.3, -0.72], [0.02, -0.69], [0.28, -0.78], [0.43, -0.66], [0.38, -0.44], [0.1, -0.35], [-0.2, -0.33], [-0.42, -0.42]];
  pen.limb(base, [[-0.42, -0.64], [-0.54, -0.76], [-0.5, -0.86]], [0.05, 0.045, 0.02]);
  pen.blob(base, spine);
  if (marked) pen.clip((c) => traceSmooth(c, spine), () => {
    pen.disc(patch, -0.06, -0.66, 0.2, 0.2);
    pen.disc(patch, 0.4, -0.5, 0.12, 0.2);
  });
  // Neck, head, horns and beard
  const [hx, hy, turn] = pose === 'graze' ? [0.62, -0.26, 0.85] : pose === 'back' ? [0.26, -1.02, 0] : pose === 'rear' ? [0.6, -1.0, 0.45] : [0.5, -1.04, 0.06];
  const flip = pose === 'back';
  pen.limb(base, pose === 'graze' ? [[0.28, -0.6], [0.46, -0.48], [0.58, -0.3]] : [[0.28, -0.62], [0.36, -0.8], [hx - (flip ? -0.02 : 0.03), hy + 0.05]], [0.15, 0.115, 0.09]);
  pen.at(hx, hy, 1, (h) => {
    for (const [dx, tone] of [[0.05, deep(look, horn, 0.25)], [-0.02, horn]] as const) h.limb(tone, [[dx, -0.1], [dx - 0.03, -0.26], [dx - 0.16, -0.36], [dx - 0.27, -0.33]], [0.036, 0.034, 0.024, 0.008]);
    h.facet(deep(look, base, 0.3), [0.13, 0.1], [0.23, 0.12], [0.14, 0.3]);
    h.blob(base, [[-0.12, -0.03], [-0.03, -0.12], [0.09, -0.11], [0.2, -0.02], [0.3, 0.06], [0.28, 0.13], [0.14, 0.14], [-0.04, 0.12]]);
    if (marked) h.limb(patch, [[0.06, -0.06], [0.2, 0.04]], [0.03, 0.022], 0);
    h.limb(marked ? patch : deep(look, base, 0.12), [[-0.04, -0.05], [-0.17, 0.0], [-0.26, 0.07]], [0.03, 0.044, 0.014]);
    const eye = distinct(base, [look.ink, look.pale], 70);
    h.disc(eye, 0.07, -0.025, 0.02, 0.026);
    h.line(eye, 0.012, [0.2, 0.1], [0.27, 0.095]);
    bite?.(h);
  }, turn, flip);
  pen.ctx.restore();
  leg(2);
  leg(3);
}

// ── The desert ─────────

/** The ground is seen at a slant, so circles on it are this flat. */
const SLANT = 0.62;

interface Sand {
  sand: string;
  bright: string;
  lee: string;
  shadow: string;
  leaf: string;
  leafDark: string;
  crops: string[];
  water: string;
  /** How much of it there is, 0 to 1 */
  level: number;
  dry: string;
  mud: string;
  mudLight: string;
  mudDark: string;
  wood: string;
  date: string;
  camel: string;
  cloths: readonly string[];
}

interface Yard {
  pen: Pen;
  look: Look;
  things: Sand;
  /** Shares of the channels that carry water now */
  water: number;
  person: (x: number, y: number, k: number, pose: Pose, more?: { child?: boolean; mirror?: boolean; size?: number; extra?: Extras; wear?: Partial<Wear> }) => void;
  /** A palm that stands at a place, with its shadow drawn before everything else */
  palm: (x: number, y: number, size: number, turn: number) => void;
  /** Things that stand up, drawn from the back to the front */
  stand: (y: number, draw: () => void) => void;
  shade: (draw: () => void) => void;
}

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.48], [0.14, -0.48]], feet: [[-0.06, 0], [0.06, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.16, -0.5], [0.22, -1.04]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.1, -0.52], [0.16, -0.54]], feet: [[-0.13, 0], [0.13, 0]] },
  carry: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.1, -1.08], [0.02, -1.08]], feet: [[-0.1, 0], [0.12, 0]] },
  dig: { hip: [-0.06, -0.45], neck: [0.12, -0.72], hands: [[0.22, -0.4], [0.32, -0.52]], feet: [[-0.14, 0], [0.1, 0]] },
  haul: { hip: [-0.06, -0.44], neck: [-0.12, -0.76], hands: [[0.16, -0.7], [0.18, -0.6]], feet: [[-0.08, 0], [0.14, 0]] },
  hang: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -1.02], [0.16, -1.02]], feet: [[-0.06, 0], [0.06, 0]], face: 0 },
  squat: { hip: [-0.08, -0.2], neck: [0.04, -0.5], hands: [[0.24, -0.2], [0.22, -0.14]], feet: [[-0.04, 0], [0.08, 0]] },
  sit: { hip: [0, -0.09], neck: [-0.02, -0.41], hands: [[0.16, -0.26], [0.14, -0.2]], feet: [[0.32, -0.02], [0.28, 0]] },
  sweep: { hip: [-0.02, -0.46], neck: [0.06, -0.77], hands: [[0.2, -0.62], [0.12, -0.46]], feet: [[-0.12, 0], [0.12, 0]] },
} satisfies Record<string, Pose>;

/** A leaf of a date palm: a bent rib with a fringe on both sides */
function frond(pen: Pen, color: string, rib: string, from: Dot, angle: number, length: number, droop: number) {
  const tip: Dot = [from[0] + Math.cos(angle) * length, from[1] + Math.sin(angle) * length * 0.72 + droop * length];
  const bend: Dot = [from[0] + Math.cos(angle) * length * 0.55, from[1] + Math.sin(angle) * length * 0.55 - length * 0.12];
  pen.limb(color, [from, bend, tip], [length * 0.07, length * 0.15, length * 0.015]);
  if (pen.pixel * length > 14) pen.curve(rib, length * 0.035, [from, bend, tip]);
}

/** A palm of a few pixels: all leaves of one colour are one shape */
function drawTinyPalm(pen: Pen, { leaf, leafDark, wood, date }: Sand, lean: number) {
  const top = -0.86;
  pen.line(deep(pen.look, wood, 0.4), 0.13, [0, 0], [lean * 0.35, -0.42], [lean, top]);
  const crown = (color: string, angles: readonly number[], long: number, rim?: number) => pen.form(color, (c) => {
    for (const a of angles) {
      const [cos, sin] = [Math.cos(a), Math.sin(a)];
      const [x, y] = [lean + cos * long, top + sin * long * 0.72 + Math.abs(cos) * 0.1];
      c.moveTo(lean, top + 0.04);
      c.quadraticCurveTo(lean + cos * long * 0.5 - 0.07, top + sin * long * 0.5 - 0.24, x, y);
      c.quadraticCurveTo(lean + cos * long * 0.5 + 0.07, top + sin * long * 0.5 + 0.14, lean, top + 0.04);
    }
  }, rim);
  crown(leafDark, [-2.9, -2.2, -1.57, -0.9, -0.2, 0.3, 2.84], 0.52);
  crown(leaf, [0.05, 0.7, 1.4, 2.4, 3.1], 0.5, 0);
  crown(light(pen.look, leaf, 0.14), [-2.3, -1.5, -0.8], 0.4, 0);
  for (const side of [-0.11, 0.11]) pen.disc(date, lean + side, top + 0.16, 0.045, 0.065);
}

function drawPalm(pen: Pen, things: Sand, turn: number) {
  const { look } = pen;
  const { leaf, leafDark, wood, date } = things;
  const lean = (turn - 0.5) * 0.36;
  if (pen.pixel < 22) {
    drawTinyPalm(pen, things, lean);
    return;
  }
  const top: Dot = [lean, -0.86];
  pen.limb(wood, [[0, 0], [lean * 0.35, -0.42], top], [0.062, 0.042, 0.038]);
  if (pen.pixel > 44) for (let i = 1; i < 8; i++) {
    const t = i / 8;
    const x = mix(0, lean, t * t * 0.6 + t * 0.4);
    pen.line(deep(look, wood, 0.42), 0.016, [x - 0.042, -0.86 * t], [x + 0.042, -0.86 * t - 0.02]);
  }
  const start = turn * 1.3;
  for (let i = 0; i < 5; i++) frond(pen, leafDark, light(look, leafDark, 0.24), top, Math.PI * 1.08 + (i / 4) * Math.PI * 0.84, 0.5, 0.05 + Math.abs(i - 2) * 0.1);
  for (const s of [-1, 1]) for (let i = 0; i < 4; i++) pen.ball(date, lean + s * 0.09 + (i % 2) * 0.05 * s, top[1] + 0.1 + i * 0.036, 0.038, 0.044, 0, 0.012);
  for (let i = 0; i < 6; i++) {
    const a = start * 0.12 + (i / 6) * Math.PI * 1.16 - Math.PI * 0.08;
    frond(pen, i % 2 ? leaf : lerpColor(leaf, leafDark, 0.45), deep(look, leaf, 0.42), top, a, 0.5, 0.1 + (Math.sin(a) > 0.6 ? -0.06 : 0.12));
  }
  for (const a of [-2.3, -1.5, -0.8]) frond(pen, light(look, leaf, 0.14), deep(look, leaf, 0.36), top, a, 0.4, 0);
}

/** One hump. Stands, or lies with its legs folded. */
function drawCamel(pen: Pen, { camel, cloths }: Sand, lying: boolean, blanket: number, shut = false) {
  const { look } = pen;
  const far = deep(look, camel, 0.22);
  const tuft = deep(look, camel, 0.42);
  const down = lying ? 0.36 : 0;
  if (!lying) for (const [x, to] of [[-0.24, -0.2], [0.24, 0.3]]) pen.limb(far, [[x, -0.46], [to, -0.26], [to - 0.02, -0.02]], [0.07, 0.036, 0.034]);
  pen.limb(tuft, [[-0.44, -0.6 + down], [-0.54, -0.44 + down], [-0.5, -0.3 + down]], [0.026, 0.022, 0.034]);
  const body: readonly Dot[] = [[-0.46, -0.58], [-0.34, -0.72], [-0.14, -0.8], [-0.02, -1.02], [0.12, -0.82], [0.34, -0.7], [0.42, -0.54], [0.26, -0.4], [-0.1, -0.38], [-0.38, -0.42]].map(([x, y]): Dot => [x, y + down]);
  pen.limb(camel, [[0.32, -0.54 + down], [0.52, -0.46 + down], [0.62, -0.72 + down], [0.62, -1.0 + down]], [0.12, 0.09, 0.066, 0.06]);
  pen.blob(camel, body);
  const cloth = cloths[blanket % cloths.length];
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.facet(cloth, [-0.22, -1.1 + down], [0.2, -1.1 + down], [0.24, -0.52 + down], [-0.26, -0.52 + down]);
    for (const y of [-0.62, -0.74]) for (let i = 0; i < 6; i++) pen.facet(light(look, distinct(cloth, [cloths[(blanket + 1) % cloths.length], look.pale], 80), 0.2), [-0.22 + i * 0.08, y + down], [-0.18 + i * 0.08, y - 0.05 + down], [-0.14 + i * 0.08, y + down]);
  });
  if (lying) {
    pen.limb(camel, [[0.24, -0.12], [0.5, -0.05], [0.3, -0.02]], [0.07, 0.045, 0.036]);
    pen.limb(camel, [[-0.32, -0.12], [-0.1, -0.04], [-0.34, -0.02]], [0.09, 0.05, 0.036]);
  } else for (const [x, to] of [[-0.34, -0.38], [0.3, 0.26]]) pen.limb(camel, [[x, -0.5], [to, -0.26], [to, -0.02]], [0.086, 0.042, 0.04]);
  pen.at(0.64, -1.06 + down, 1, (h) => {
    h.limb(tuft, [[-0.05, -0.06], [-0.1, -0.13]], [0.026, 0.016]);
    h.blob(camel, [[-0.1, -0.02], [-0.02, -0.1], [0.1, -0.08], [0.24, -0.02], [0.27, 0.06], [0.18, 0.12], [0.02, 0.09], [-0.08, 0.07]]);
    if (shut) h.arc(look.ink, 0.02, 0.04, -0.02, 0.03, 0.2, Math.PI - 0.2);
    else h.disc(look.ink, 0.05, -0.02, 0.018, 0.024);
    h.arc(look.ink, 0.014, 0.2, 0.02, 0.05, 0.7, 2);
  });
}

/** A house of mud with a flat roof, seen from the front and from above */
function drawHouse(pen: Pen, { mud, mudLight, mudDark, wood, cloths }: Sand, w: number, h: number, dome: boolean, tint: number) {
  const { look } = pen;
  const deepSide = 0.16;
  const door = cloths[tint % cloths.length];
  pen.poly(mudDark, [[w / 2, 0], [w / 2 + 0.07, -0.05], [w / 2 + 0.07, -h - 0.05], [w / 2, -h]]);
  pen.box(mud, -w / 2, -h, w, h, 0.01);
  pen.poly(mudLight, [[-w / 2, -h], [w / 2, -h], [w / 2 + 0.07, -h - deepSide], [-w / 2 + 0.07, -h - deepSide]]);
  pen.poly(lerpColor(mudLight, mudDark, 0.3), [[-w / 2 + 0.035, -h - 0.018], [w / 2 - 0.01, -h - 0.018], [w / 2 + 0.045, -h - deepSide + 0.02], [-w / 2 + 0.09, -h - deepSide + 0.02]], 0.006);
  if (dome) {
    pen.form(mudLight, (c) => {
      c.moveTo(-w * 0.3 + 0.03, -h - 0.05);
      c.bezierCurveTo(-w * 0.32 + 0.03, -h - 0.3, w * 0.32 + 0.03, -h - 0.3, w * 0.3 + 0.03, -h - 0.05);
      c.quadraticCurveTo(0.03, -h - 0.01, -w * 0.3 + 0.03, -h - 0.05);
    });
    pen.curve(light(look, mudLight, 0.6), 0.016, [[-w * 0.2 + 0.03, -h - 0.12], [-w * 0.13 + 0.03, -h - 0.19], [-w * 0.02 + 0.03, -h - 0.22]]);
  }
  for (let i = 0; i < 4; i++) pen.line(wood, 0.022, [-w * 0.38 + (i * w * 0.76) / 3, -h + 0.045], [-w * 0.38 + (i * w * 0.76) / 3, -h + 0.065]);
  pen.form(door, (c) => {
    c.moveTo(-0.045, 0);
    c.lineTo(-0.045, -h * 0.5);
    c.quadraticCurveTo(0, -h * 0.72, 0.045, -h * 0.5);
    c.lineTo(0.045, 0);
    c.closePath();
  });
  for (const s of [-1, 1]) pen.box(look.ink, s * w * 0.3 - 0.02, -h * 0.6, 0.04, 0.05, 0.02, 0);
}

function drawWell(pen: Pen, { mud, mudLight, mudDark, water, wood }: Sand) {
  const { look } = pen;
  pen.form(mudDark, (c) => {
    c.ellipse(0, -0.12, 0.17, 0.095, 0, Math.PI, 0);
    c.lineTo(0.17, 0);
    c.ellipse(0, 0, 0.17, 0.095, 0, 0, Math.PI);
    c.closePath();
  });
  for (let i = 0; i < 6; i++) pen.line(deep(look, mudDark, 0.3), 0.01, [-0.15 + i * 0.06, -0.05 + Math.sin((i / 5) * Math.PI) * 0.08], [-0.15 + i * 0.06, 0.0 + Math.sin((i / 5) * Math.PI) * 0.08]);
  pen.ball(mudLight, 0, -0.12, 0.17, 0.095);
  pen.ball(deep(look, water, 0.4), 0, -0.12, 0.12, 0.062, 0, 0.01);
  pen.disc(water, 0.01, -0.105, 0.09, 0.036);
  for (const s of [-1, 1]) pen.limb(wood, [[s * 0.15, -0.1], [s * 0.13, -0.5]], [0.022, 0.018]);
  pen.limb(wood, [[-0.2, -0.48], [0.2, -0.48]], [0.024, 0.024]);
  pen.ball(mud, 0, -0.46, 0.055);
  pen.line(look.ink, 0.012, [0.05, -0.46], [0.05, -0.24]);
  pen.poly(wood, [[0.0, -0.26], [0.1, -0.26], [0.085, -0.15], [0.015, -0.15]], 0.012);
}

// ── Gardens. A garden is a circle with a radius of one on the ground. ─────────

/** Draws flat on the ground */
const onGround = (yard: Yard, draw: (pen: Pen) => void) => {
  const { ctx } = yard.pen;
  ctx.save();
  ctx.scale(1, SLANT);
  draw(yard.pen);
  ctx.restore();
};

const wedge = (from: number, to: number, r0: number, r1: number) => (c: Ctx) => {
  c.arc(0, 0, r1, from, to);
  c.arc(0, 0, r0, to, from, true);
  c.closePath();
};

/** Rows of plants in a piece of ground */
function sow(pen: Pen, crop: number, { crops, leafDark, date }: Sand, trace: (c: Ctx) => void, turn: number) {
  const { look } = pen;
  const base = crops[crop % crops.length];
  pen.form(base, trace, 0.012);
  const ink = deep(look, base, 0.42);
  if (pen.pixel < 60) {
    // Beds of a few pixels: fewer rows, in one stroke
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    pen.clip(trace, () => pen.stroke(crop % 3 ? ink : light(look, base, 0.42), 0.034, (c) => {
      for (let i = -6; i <= 6; i++) {
        c.moveTo(-sin * i * 0.18 - cos * 1.1, cos * i * 0.18 - sin * 1.1);
        c.lineTo(-sin * i * 0.18 + cos * 1.1, cos * i * 0.18 + sin * 1.1);
      }
    }));
    return;
  }
  pen.clip(trace, () => {
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const rows = pen.pixel > 130 ? 18 : 12;
    for (let i = -rows; i <= rows; i++) {
      const at = (i / rows) * 1.1;
      const [x, y] = [-sin * at, cos * at];
      if (crop % 3 === 2 && pen.pixel > 70) for (let j = -rows; j <= rows; j++) pen.disc(j % 3 ? light(look, leafDark, 0.12) : date, x + cos * (j / rows) * 1.1, y + sin * (j / rows) * 1.1, 0.032);
      else pen.line(crop % 3 ? ink : light(look, base, 0.42), crop % 3 ? 0.02 : 0.034, [x - cos * 1.2, y - sin * 1.2], [x + cos * 1.2, y + sin * 1.2]);
    }
  });
}

/** Mud banks with water between them, or a dry bed */
function channel(pen: Pen, { mudLight, water, dry, level }: Sand, wet: boolean, trace: (c: Ctx) => void, wide = 0.05) {
  const width = wide * (0.72 + level * 0.4);
  pen.stroke(deep(pen.look, mudLight, 0.4), width * 2.1, trace);
  pen.stroke(mudLight, width * 1.75, trace);
  pen.stroke(wet ? water : dry, width, trace);
}

const spoke = (a: number, r0: number, r1: number) => (c: Ctx) => {
  c.moveTo(...polar(r0, a));
  c.lineTo(...polar(r1, a));
};

function pond(pen: Pen, { mudLight, water, level }: Sand, x: number, y: number, full: number) {
  const { look } = pen;
  const r = full * (0.62 + level * 0.54);
  pen.ball(mudLight, x, y, r * 1.22);
  pen.ball(water, x, y, r, r, 0, 0.014);
  for (const [k, from] of [[0.72, 3.4], [0.45, 0.3]]) pen.arc(light(look, water, 0.55), r * 0.09, x, y, r * k, from, from + 1.5);
}

type Garden = (yard: Yard, roll: number) => void;

/** Date palms all round. The young ones stand in front, so that the garden stays in sight. */
function ringOfPalms(palm: Yard['palm'], count: number, turn: number, open = 0) {
  for (let i = 0; i < count; i++) {
    const a = ((i + turn) / count) * TAU;
    const front = Math.max(0, Math.sin(a));
    const [x, y] = polar(0.9 + front * 0.07, a);
    if (Math.abs(y) < open) continue;
    palm(x, y * SLANT, mix(0.52, 0.19, front ** 0.7) + ((i * 7) % 5) * 0.014, ((i * 3) % 7) / 7);
  }
}

const jar = (color: string) => (p: Pen) => {
  p.blob(color, [[-0.05, -0.16], [0.05, -0.16], [0.04, -0.12], [0.1, -0.04], [0.05, 0.03], [-0.05, 0.03], [-0.1, -0.04], [-0.04, -0.12]], 0.014);
};
const hoe = (wood: string, iron: string) => (p: Pen) => {
  p.line(p.look.ink, 0.034, [-0.14, -0.22], [0.16, 0.34]);
  p.line(wood, 0.02, [-0.14, -0.22], [0.16, 0.34]);
  p.poly(iron, [[0.14, 0.3], [0.2, 0.33], [0.1, 0.44], [0.06, 0.4]], 0.012);
};

/** A round pool that feeds eight channels, some of them at a time */
const wheelGarden: Garden = ({ pen, things, water, person, palm, stand }, roll) => {
  const yard = { pen, things } as Yard;
  const turn = 0.2 + roll * 0.5;
  onGround(yard, (g) => {
    for (let i = 0; i < 8; i++) {
      const [a, b] = [turn + (i / 8) * TAU, turn + ((i + 1) / 8) * TAU];
      sow(g, i * 3 + Math.floor(i / 2) + Math.floor(roll * 5), things, wedge(a, b, 0.2, 0.76), (a + b) / 2);
    }
    channel(g, things, water > 0.45, (c) => c.arc(0, 0, 0.77, 0, TAU), 0.035);
    for (let i = 0; i < 8; i++) channel(g, things, ((i * 5) % 8) / 8 < water, spoke(turn + (i / 8) * TAU, 0.2, 0.77), 0.052);
    pond(g, things, 0, 0, 0.23);
  });
  ringOfPalms(palm, 13, roll);
  // A child fills a jar, the keeper of the water opens the next gate
  stand(0.0, () => {
    person(-0.36, 0.0, 0, STANCES.dig, { extra: { held: [null, hoe(things.wood, pen.look.pale)] } });
    person(0.4, 0.08, 1, STANCES.squat, { mirror: true, child: true, extra: { held: [null, jar(things.date)] } });
  });
  stand(0.32, () => person(0.08, 0.4, 2, STANCES.carry, { extra: { head: (h) => h.at(0, -1.0, 7.4, jar(things.cloths[1 % things.cloths.length])) } }));
};

/** The well, and a queue of goats that keeps its order */
const wellGarden: Garden = ({ pen, things, water, person, palm, stand, shade }, roll) => {
  const yard = { pen, things } as Yard;
  onGround(yard, (g) => {
    g.clip((c) => c.arc(0, 0, 0.78, 0, TAU), () => {
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) sow(g, i * 2 + j * 3 + Math.floor(roll * 6), things, (c) => c.rect(-0.8 + i * 0.41, -0.8 + j * 0.41, 0.36, 0.36), (i + j) % 2 ? 0 : Math.PI / 2);
      for (let k = 1; k < 4; k++) {
        channel(g, things, ((k * 5 + 1) % 7) / 7 < water, (c) => {
          c.moveTo(-0.82 + k * 0.41, -0.8);
          c.lineTo(-0.82 + k * 0.41, 0.8);
        }, 0.04);
        if (k !== 2) channel(g, things, ((k * 3 + 2) % 7) / 7 < water, (c) => {
          c.moveTo(-0.8, -0.82 + k * 0.41);
          c.lineTo(0.8, -0.82 + k * 0.41);
        }, 0.04);
      }
      g.flat(things.mudLight, -1, -0.16, 2, 0.34);
      g.disc(things.mudLight, -0.3, 0, 0.32);
    });
    g.stroke(deep(g.look, things.mudLight, 0.35), 0.03, (c) => c.arc(0, 0, 0.78, 0, TAU));
  });
  shade(() => pen.disc(things.shadow, -0.08, 0.05, 0.28, 0.08));
  ringOfPalms(palm, 14, roll, 0.2);
  stand(0.02, () => {
    pen.at(-0.32, 0.03, 1, (p) => drawWell(p, things), 0, false, 0.016);
    person(-0.64, 0.07, 3, STANCES.haul);
  });
  stand(0.05, () => {
    const coats = [things.mudLight, things.camel, pen.look.ink, pen.look.pale, things.wood];
    for (let i = 0; i < 5; i++) pen.at(0.05 + i * 0.235, 0.07 + (i % 2) * 0.03, 0.3, (p) => drawGoat(p, { base: coats[(i + Math.floor(roll * 5)) % 5], patch: coats[(i + 2) % 5], marked: i % 3 === 1, horn: lerpColor(p.look.pale, things.wood, 0.35), dark: p.look.ink }, i === 4 ? 'back' : 'stand'), 0, true, 0.045);
  });
  stand(0.34, () => person(0.3, 0.38, 4, STANCES.dig, { mirror: true, extra: { held: [null, hoe(things.wood, pen.look.pale)] } }));
};

/** Washing between the palms */
const washGarden: Garden = ({ pen, look, things, water, person, palm, stand, shade }, roll) => {
  const yard = { pen, things } as Yard;
  onGround(yard, (g) => {
    for (let i = 0; i < 6; i++) sow(g, i * 2 + Math.floor(roll * 7), things, wedge((i / 6) * TAU + 0.5, ((i + 1) / 6) * TAU + 0.5, 0.5, 0.78), (i / 6) * TAU + 1);
    g.ball(things.mudLight, 0, 0, 0.5, 0.5, 0, 0.014);
    channel(g, things, water > 0.35, (c) => c.arc(0, 0, 0.51, 0, TAU), 0.045);
    pond(g, things, -0.1, 0.2, 0.2);
  });
  ringOfPalms(palm, 12, roll);
  const lines: readonly (readonly [Dot, Dot, number])[] = [[[-0.5, -0.26], [0.5, -0.28], 6], [[-0.36, -0.06], [0.62, -0.06], 6]];
  lines.forEach(([a, b, count], row) => {
    shade(() => {
      for (let i = 0; i < count; i++) {
        const [x, y] = between(a, b, (i + 0.5) / count);
        pen.facet(things.shadow, [x - 0.05, y], [x + 0.07, y], [x + 0.2, y + 0.07], [x + 0.08, y + 0.07]);
      }
    });
    stand(a[1], () => {
      for (const [x, y] of [a, b]) pen.limb(things.wood, [[x, y], [x, y - 0.32]], [0.018, 0.014], 0.012);
      pen.curve(look.ink, 0.01, [[a[0], a[1] - 0.3], [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 0.27], [b[0], b[1] - 0.3]]);
      for (let i = 0; i < count; i++) {
        const [x, y] = between(a, b, (i + 0.5) / count);
        const tone = (i + row) % 3 === 2 ? look.pale : things.cloths[(i * 2 + row) % things.cloths.length];
        const [w, h] = [0.058, i % 2 ? 0.2 : 0.15];
        const hem = (c: Ctx) => {
          c.moveTo(x - w, y - 0.285);
          c.lineTo(x + w, y - 0.285);
          c.quadraticCurveTo(x + w * 1.25, y - 0.285 + h * 0.6, x + w + 0.02, y - 0.285 + h);
          c.quadraticCurveTo(x, y - 0.265 + h, x - w + 0.02, y - 0.285 + h);
          c.closePath();
        };
        pen.form(tone, hem, 0.012);
        if ((i + row) % 2) pen.clip(hem, () => {
          for (let k = 0; k < 4; k++) pen.flat(distinct(tone, [things.cloths[(i + 1) % things.cloths.length], look.pale], 80), x - 0.1, y - 0.25 + k * 0.05, 0.2, 0.018);
        });
      }
    });
  });
  stand(0.0, () => person(-0.16, 0.0, 5, STANCES.hang));
  stand(0.16, () => {
    person(-0.38, 0.15, 6, STANCES.squat, { extra: { held: [null, (p) => p.blob(things.cloths[2 % things.cloths.length], [[-0.06, -0.02], [0.08, 0], [0.12, 0.1], [0, 0.14], [-0.08, 0.08]], 0.014)] } });
    person(0.26, 0.24, 7, STANCES.wave, { child: true, size: 0.8 });
  });
};

/** A village in the middle, with somebody asleep on the roof */
const villageGarden: Garden = ({ pen, things, water, person, palm, stand, shade }, roll) => {
  const yard = { pen, things } as Yard;
  onGround(yard, (g) => {
    for (let i = 0; i < 10; i++) sow(g, i * 2 + Math.floor(roll * 9), things, wedge((i / 10) * TAU, ((i + 1) / 10) * TAU - 0.05, 0.56, 0.79), (i / 10) * TAU + 0.3);
    g.ball(things.mudLight, 0, 0, 0.56, 0.56, 0, 0.014);
    channel(g, things, water > 0.3, (c) => c.arc(0, 0, 0.56, 0.4, 0.4 + TAU * mix(0.45, 1, water)), 0.045);
  });
  const houses: readonly (readonly [number, number, number, number, boolean])[] = [[-0.2, -0.16, 0.26, 0.2, false], [0.16, -0.18, 0.24, 0.26, true], [-0.36, 0.06, 0.24, 0.17, true], [0.34, 0.03, 0.26, 0.19, false], [0.0, 0.12, 0.28, 0.2, false]];
  houses.forEach(([x, y, w, h, dome], i) => {
    shade(() => pen.facet(things.shadow, [x - w / 2, y], [x + w / 2 + 0.05, y - 0.04], [x + w / 2 + 0.22, y + 0.05], [x + 0.12, y + 0.09]));
    stand(y, () => pen.at(x, y, 1, (p) => drawHouse(p, things, w, h, dome !== roll > 0.5 && i !== 4, i), 0, false, 0.014));
  });
  ringOfPalms(palm, 13, roll);
  stand(0.121, () => pen.at(0.03, -0.13, 1, (p) => {
    // Asleep on the roof under a striped cloth
    p.at(-0.1, -0.03, 0.03, (h) => drawHead(h, { skin: h.look.skins[1], hair: h.look.hairs[0], style: 0, hat: 'none', hatColor: things.date }, 0, 'sleep'), -1.2, false, 0.13);
    p.blob(things.cloths[0], [[-0.07, -0.05], [0.04, -0.07], [0.12, -0.05], [0.12, 0], [-0.07, 0]], 0.012);
    for (const x of [-0.02, 0.03, 0.08]) p.line(p.look.pale, 0.014, [x, -0.055], [x + 0.005, -0.005]);
  }));
  stand(0.24, () => {
    person(-0.2, 0.27, 8, STANCES.carry, { extra: { head: (h) => h.at(0, -1.0, 7.4, jar(things.date)) } });
    person(0.3, 0.25, 9, STANCES.stand);
    person(0.42, 0.27, 10, STANCES.wave, { child: true, size: 0.78 });
  });
};

/** A spring that winds out from the middle */
const spiralGarden: Garden = ({ pen, look, things, water, person, palm, stand }, roll) => {
  const yard = { pen, things } as Yard;
  const coil = (from: number, to: number) => (c: Ctx) => {
    for (let i = 0; i <= 60; i++) {
      const t = mix(from, to, i / 60);
      c.lineTo(...polar(0.16 + t * 0.6, roll * TAU + t * TAU * 1.9));
    }
  };
  onGround(yard, (g) => {
    g.ball(things.crops[1 % things.crops.length], 0, 0, 0.78, 0.78, 0, 0.014);
    g.clip((c) => c.arc(0, 0, 0.78, 0, TAU), () => {
      for (let k = 0; k < 5; k++) g.stroke(things.crops[(k + Math.floor(roll * 6)) % things.crops.length], 0.075, (c) => {
        for (let i = 0; i <= 70; i++) c.lineTo(...polar(0.22 + (i / 70) * 0.72 + k * 0.012, roll * TAU + (i / 70) * TAU * 1.9 - 0.5 - k * 0.55));
      });
      if (g.pixel > 60) for (let i = 0; i < 74; i++) {
        const t = i / 74;
        g.disc(i % 4 ? things.leafDark : things.date, ...polar(0.24 + t * 0.6, roll * TAU + t * TAU * 1.9 * 2.02 - 0.8), 0.03);
      }
    });
    channel(g, things, false, coil(0, 1), 0.06);
    channel(g, things, true, coil(0, mix(0.2, 1, water)), 0.06);
    pond(g, things, 0, 0, 0.17);
  });
  ringOfPalms(palm, 13, roll);
  palm(-0.4, -0.12, 0.44, 0.2);
  palm(0.42, 0.04, 0.44, 0.8);
  stand(0.1, () => {
    person(-0.14, 0.12, 11, STANCES.sit);
    person(0.12, 0.13, 12, STANCES.sit, { mirror: true });
    pen.at(-0.0, 0.14, 1, (p) => {
      p.ball(lerpColor(look.pale, things.date, 0.5), 0, 0, 0.055, 0.026, 0, 0.01);
      p.at(0, -0.01, 0.4, jar(things.cloths[0]));
    });
  });
  stand(0.3, () => person(-0.36, 0.33, 13, STANCES.dig, { extra: { held: [null, hoe(things.wood, look.pale)] } }));
};

const GARDENS: readonly Garden[] = [wheelGarden, wellGarden, washGarden, villageGarden, spiralGarden];

// ── What happens in the sand between them ─────────

const steps = (pen: Pen, color: string, from: Dot, to: Dot, count: number, bend = 0.05) => {
  for (let i = 0; i < count; i++) {
    const [x, y] = between(from, to, i / count);
    const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
    pen.disc(color, x + (i % 2 ? 0.012 : -0.012) * Math.sin(a), y + Math.sin((i / count) * Math.PI * 2) * bend + (i % 2 ? 0.013 : -0.013), 0.017, 0.01, a);
  }
};

const EVENTS: readonly ((yard: Yard, roll: number) => void)[] = [
  // The camel fits its shade exactly
  ({ pen, look, things }) => {
    pen.limb(things.shadow, [[-0.24, 0.0], [-0.08, 0.07]], [0.022, 0.018], 0);
    pen.form(withAlpha(look.ink, look.night ? 0.62 : 0.5), (c) => {
      for (let i = 0; i <= 22; i++) {
        const a = (i / 22) * TAU;
        const r = i % 2 ? 0.2 : 0.29;
        c.lineTo(0.06 + Math.cos(a) * r, 0.13 + Math.sin(a) * r * 0.42);
      }
      c.closePath();
    }, 0);
    pen.at(-0.24, 0.01, 0.42, (p) => drawPalm(p, things, 0.6), 0, false, 0.03);
    pen.at(0.03, 0.18, 0.31, (p) => drawCamel(p, things, true, 1, true), 0, false, 0.05);
  },
  // Took a wrong turn on the way to the beach
  ({ pen, look, things, person }) => {
    steps(pen, things.lee, [-0.5, -0.12], [0.0, 0.1], 11, 0.07);
    pen.disc(things.shadow, 0.13, 0.11, 0.15, 0.03);
    const ring = things.cloths[0];
    person(0.04, 0.11, 14, STANCES.stand, {
      wear: { legs: 'shorts', sleeve: 0.45, cloth: 1, hat: 'none', style: 0 },
      size: 1.3,
      extra: {
        chest: (p) => {
          p.ball(ring, 0, 0.27, 0.2, 0.085, 0, 0.02);
          p.ball(p.look.skins[0], 0, 0.25, 0.11, 0.032, 0, 0.016);
          for (const a of [0.3, 1.2, 2, 2.9]) p.limb(look.pale, [polar(0.13, a, 0, 0.26).map((v, i) => (i ? 0.26 + (v - 0.26) * 0.42 : v)) as unknown as Dot, polar(0.195, a, 0, 0.27).map((v, i) => (i ? 0.27 + (v - 0.27) * 0.42 : v)) as unknown as Dot], [0.022, 0.022], 0);
        },
        head: (h) => {
          // Tinted goggles with a coloured rim, and a snorkel
          for (const s of [-1, 1]) h.ball(lerpColor(things.water, look.ink, 0.25), s * 0.36, -0.02, 0.32, 0.26, 0, 0.14);
          h.stroke(things.date, 0.16, (c) => {
            c.moveTo(0.4, 0.5);
            c.quadraticCurveTo(1.3, 0.5, 1.26, -0.4);
            c.lineTo(1.2, -1.2);
          });
        },
      },
    });
    for (const s of [-1, 1]) pen.blob(things.date, [[0.04 + s * 0.02, 0.1], [0.04 + s * 0.09, 0.125], [0.04 + s * 0.06, 0.155], [0.04 + s * 0.005, 0.12]], 0.01);
  },
  // The dune was over there yesterday
  ({ pen, look, things, person }) => {
    const tip = (c: Ctx) => {
      c.moveTo(-0.62, 0.14);
      c.quadraticCurveTo(-0.44, -0.16, -0.12, -0.17);
      c.quadraticCurveTo(0.16, -0.16, 0.24, 0.14);
      c.quadraticCurveTo(0.08, 0.0, -0.14, 0.0);
      c.quadraticCurveTo(-0.4, 0.02, -0.62, 0.14);
      c.closePath();
    };
    pen.form(things.bright, tip, 0.012, things.lee);
    pen.form(things.lee, (c) => {
      c.moveTo(-0.12, -0.17);
      c.quadraticCurveTo(0.16, -0.16, 0.24, 0.14);
      c.quadraticCurveTo(0.08, 0.0, -0.14, 0.0);
      c.quadraticCurveTo(0.0, -0.08, -0.12, -0.17);
      c.closePath();
    }, 0);
    for (let i = 0; i < 5; i++) {
      const x = -0.34 + i * 0.16;
      pen.limb(things.wood, [[x, 0.2 - (i === 1 ? 0.02 : 0)], [x, 0.09]], [0.011, 0.009], 0.009);
      pen.ball(i < 3 ? things.cloths[0] : look.pale, x, 0.085, 0.02, 0.02, 0, 0.008);
    }
    pen.disc(things.shadow, 0.46, 0.14, 0.12, 0.025);
    person(0.38, 0.14, 15, STANCES.sweep, { mirror: true, extra: { held: [null, (p) => {
      p.line(look.ink, 0.034, [0.14, -0.3], [0.12, 0.38]);
      p.line(things.wood, 0.02, [0.14, -0.3], [0.12, 0.38]);
      p.poly(things.date, [[0.08, 0.3], [0.16, 0.3], [0.24, 0.48], [0.02, 0.48]], 0.014);
    }] } });
  },
  // On the way to the next pool
  ({ pen, look, things, person }, roll) => {
    steps(pen, things.lee, [-0.5, 0.13], [-0.3, 0.13], 5, 0.0);
    for (const [x, k] of [[-0.14, Math.floor(roll * 3)]]) {
      pen.disc(things.shadow, x + 0.08, 0.13, 0.19, 0.03);
      pen.at(x, 0.12, 0.33, (p) => {
        drawCamel(p, things, false, k);
        for (const s of [-1, 1]) p.blob(s < 0 ? things.cloths[k % things.cloths.length] : things.date, [[s * 0.15 - 0.1, -0.86], [s * 0.15 + 0.08, -0.88], [s * 0.15 + 0.1, -0.62], [s * 0.15 - 0.12, -0.62]]);
      }, 0, false, 0.05);
    }
    pen.curve(look.ink, 0.008, [[0.1, -0.19], [0.16, -0.03], [0.24, -0.04]]);
    pen.disc(things.shadow, 0.3, 0.13, 0.1, 0.02);
    person(0.21, 0.13, 16, STANCES.walk);
  },
];

/** The shadow of a palm on the sand, to the right of it */
function drawPalmShade(pen: Pen, { shadow }: Sand, crown = true) {
  pen.limb(shadow, [[0, 0], [0.3, 0.1]], [0.03, 0.022], 0);
  if (!crown) return;
  pen.form(shadow, (c) => {
    for (let i = 0; i <= 18; i++) {
      const a = (i / 18) * TAU;
      const r = i % 2 ? 0.17 : 0.36;
      c.lineTo(0.42 + Math.cos(a) * r, 0.14 + Math.sin(a) * r * 0.42);
    }
    c.closePath();
  }, 0);
}

// scheme-mode: semantic — bg tints the sand, foregrounds give gardens, water and cloth
export const oasisWellGardens: PatternGenerator = {
  name: 'oasis-well-gardens',
  displayName: 'Oasis Well Gardens',
  description:
    'Round oases lie like green coins in raked dunes, seen from above: date palms in rings, channels that share the water by turns, goats queueing at the well, washing day, a camel in a shade that fits and a swimmer who took a wrong turn.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const oasisSize = getParam(options, paramDefs, 'oasisSize');
    const water = getParam(options, paramDefs, 'water');
    const dunes = getParam(options, paramDefs, 'dunes');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47, 88);
    const [slideX, slideY, firstGarden, firstEvent, gardenStep] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const crestAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const warmSand = lerpColor(near(look, 38, night ? 0.6 : 0.8), pale, night ? 0 : 0.42);
    const sand = single ? lerpColor(bg, look.brights[0], night ? 0.26 : 0.16) : night ? lerpColor(bg, warmSand, 0.72) : warmSand;
    const green = single ? toned(look, look.brights[0], night ? 0.5 : 0.4) : near(look, 140, night ? 0.5 : 0.42);
    const gold = single ? toned(look, look.brights[0], 0.75) : near(look, 44, 0.72);
    const mud = lerpColor(single ? toned(look, look.brights[0], 0.62) : near(look, 22, 0.56), sand, 0.4);
    const things: Sand = {
      sand,
      bright: lerpColor(sand, pale, night ? 0.14 : 0.45),
      lee: lerpColor(sand, single ? ink : lerpColor(near(look, 18, 0.4), ink, night ? 0.35 : 0.1), night ? 0.46 : 0.36),
      shadow: withAlpha(ink, night ? 0.4 : 0.26),
      leaf: single ? toned(look, look.brights[0], 0.46) : lerpColor(green, gold, 0.12),
      leafDark: deep(look, green, night ? 0.34 : 0.3),
      crops: single ? [0.62, 0.82, 0.5, 0.7, 0.9].map((level) => toned(look, look.brights[0], level)) : [lerpColor(green, gold, 0.45), lerpColor(green, pale, 0.3), deep(look, green, 0.12), lerpColor(gold, pale, 0.2), lerpColor(green, pale, 0.12)],
      water: single ? toned(look, look.brights[0], night ? 0.86 : 0.3) : near(look, 205, night ? 0.62 : 0.5),
      level: water,
      dry: lerpColor(mud, ink, 0.24),
      mud,
      mudLight: lerpColor(mud, pale, 0.42),
      mudDark: lerpColor(mud, ink, 0.3),
      wood: single ? toned(look, look.brights[0], 0.36) : lerpColor(near(look, 24, 0.4), ink, night ? 0.1 : 0.24),
      date: single ? gold : lerpColor(gold, near(look, 14, 0.5), 0.3),
      camel: single ? toned(look, look.brights[0], 0.68) : lerpColor(near(look, 28, 0.56), gold, 0.35),
      cloths: (single ? [0.3, 0.55, 0.8].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color) => toned(look, color, night ? 0.62 : 0.48))),
    };

    // Fields turn yellow where the water is short
    const thirst = Math.max(0, 0.85 - water) * 0.95;
    things.crops = things.crops.map((crop, i) => lerpColor(crop, i % 2 ? things.mudLight : lerpColor(gold, sand, 0.4), thirst));

    // Where the gardens are
    const [across, down] = [1.86, 0.92];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.5];
    const home = (row: number, col: number): readonly [number, number, number, readonly number[]] => {
      const own = rolls(placeAt(row, col), 6);
      return [offX + (col + (wrap(row, 2) ? 0.5 : 0)) * across + (own[0] - 0.5) * 0.16, offY + (row + 0.5) * down + (own[1] - 0.5) * 0.08, oasisSize * (0.5 + own[2] * 0.09), own];
    };
    const rows = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    const cols = [Math.floor((-halfX - offX) / across) - 2, Math.ceil((halfX - offX) / across) + 1];
    const homes: (readonly [number, number, number, readonly number[], number, number])[] = [];
    const middle = (row: number) => offY + (row + 0.5) * down;
    for (let row = rows[0]; row <= rows[1]; row++) for (let col = cols[0]; col <= cols[1]; col++) homes.push([...home(row, col), row, col]);

    // Ripples, raked around every garden
    pen.flat(sand, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const gap = 0.135;
    const stepX = Math.max(0.04, 5 / unit);
    const count = Math.ceil((halfX * 2 + 0.3) / stepX);
    const crest = (k: number) => {
      const [phase, wave, long, swell, start] = rolls(crestAt(k), 5);
      const base = k * gap;
      const edge = -halfX - 0.15;
      const push = new Float64Array(count + 1);
      // Every garden pushes the ripples near it aside
      for (const [hx, y, r, , row] of homes) {
        if (Math.abs(y - base) >= 0.9) continue;
        const above = base - middle(row);
        const fade = Math.exp(-Math.abs(above) * 1.1) * Math.sign(above || 1);
        const last = Math.min(count, Math.floor((hx + r * 3 - edge) / stepX));
        for (let i = Math.max(0, Math.ceil((hx - r * 3 - edge) / stepX)); i <= last; i++) {
          const side = (edge + i * stepX - hx) / (r * 1.5);
          const radius = r * SLANT * 1.16 * Math.exp(-(side ** 4) * 0.8);
          push[i] += fade * (Math.sqrt(above * above + radius * radius) - Math.abs(above));
        }
      }
      return Array.from({ length: count + 1 }, (_, i): readonly [number, number, number] => {
        const x = edge + i * stepX;
        const y = base + Math.sin(x * (1.7 + wave) + phase * TAU) * 0.028 * dunes + Math.sin(x * 4.1 + long * TAU + k * 0.6) * 0.012 * dunes + push[i];
        const thick = Math.max(0, Math.sin(x * (0.9 + swell * 0.8) + start * TAU) * 0.6 + 0.5) * 0.05 * (0.35 + dunes * 0.75);
        return [x, y, thick];
      });
    };
    for (let k = Math.floor(-halfY / gap) - 4; k <= Math.ceil(halfY / gap) + 4; k++) {
      const spots = crest(k);
      const band = (color: string, from: number, to: number) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const [x, y, t] of spots) ctx.lineTo(x, y + t * from);
        for (let i = spots.length - 1; i >= 0; i--) ctx.lineTo(spots[i][0], spots[i][1] + spots[i][2] * to);
        ctx.fill();
      };
      band(things.bright, -0.9, 0);
      band(things.lee, 0, 1);
      pen.stroke(lerpColor(things.lee, sand, 0.25), 0.007, (c) => {
        for (const [x, y] of spots) c.lineTo(x, y);
      });
    }

    const crowd = things.cloths;
    /** Whether something that stands at a place of a garden reaches into the picture, with everything it carries */
    const seenFrom = (x: number, y: number, kx: number, ky: number) => (dx: number, dy: number, size: number) => Math.abs(x + dx * kx) < halfX + size * ky && y + dy * ky > -halfY - size * ky * 0.4 && y + dy * ky < halfY + size * ky * 1.9;
    const yardAt = (spot: Pen, place: readonly [number, number], scale: number, seen: (x: number, y: number, size: number) => boolean, shades: (() => void)[], standing: (readonly [number, () => void])[]): Yard => ({
      pen: spot,
      look,
      things,
      water,
      stand: (y, draw) => standing.push([y, draw]),
      shade: (draw) => shades.push(draw),
      palm: (x, y, size, turn) => {
        if (!seen(x, y, size)) return;
        shades.push(() => spot.at(x, y, size, (p) => drawPalmShade(p, things)));
        standing.push([y, () => spot.at(x, y, size, (p) => drawPalm(p, things, turn), 0, false, 0.026)]);
      },
      person: (x, y, k, pose, { child = false, mirror = false, size = 1, extra, wear: more } = {}) => {
        const tall = (child ? 0.22 : 0.29) * size * scale;
        if (!seen(x, y, tall)) return;
        const own = crowdAt(...place, k);
        const wear = wearOf(look, own, things.crops[0], crowd);
        const [hatRoll, legRoll] = rolls(own, 2);
        wear.hat = hatRoll < 0.3 ? 'turban' : hatRoll < 0.5 ? 'veil' : hatRoll < 0.68 ? 'scarf' : hatRoll < 0.86 ? 'straw' : 'none';
        wear.hatColor = distinct(wear.top, [hatRoll > 0.68 ? gold : pick([pale, ...crowd], legRoll), pale, gold, ink], 70);
        if (legRoll < 0.62 && pose !== STANCES.squat && pose !== STANCES.sit) wear.legs = 'robe';
        Object.assign(wear, more, { child });
        spot.at(x, y, tall, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.05);
      },
    });
    const show = (shades: readonly (() => void)[], standing: (readonly [number, () => void])[]) => {
      for (const draw of shades) draw();
      standing.sort(([a], [b]) => a - b);
      for (const [, draw] of standing) draw();
    };

    const stride = pick([1, 4], gardenStep);
    // The sand between two gardens of a row
    for (const [x, y, r, own, row, col] of homes) {
      const [nextX] = home(row, col + 1);
      const [ex, ey] = [(x + nextX) / 2 + 0.02, y + 0.02];
      if (Math.abs(ex) > halfX + 0.7 || ey > halfY + 0.6 || ey < -halfY - 0.35 || r < 0) continue;
      pen.at(ex, ey, 0.98, (spot) => {
        const shades: (() => void)[] = [];
        const standing: (readonly [number, () => void])[] = [];
        EVENTS[wrap(col + row * 2 + Math.floor(firstEvent * 4), EVENTS.length)](yardAt(spot, [row, col + 5000], 0.68, seenFrom(ex, ey, own[4] < 0.4 ? -0.98 : 0.98, 0.98), shades, standing), own[3]);
        show(shades, standing);
      }, 0, own[4] < 0.4);
    }
    for (const [x, y, r, own, row, col] of homes) {
      if (Math.abs(x) > halfX + r * 1.3 || y > halfY + r * 1.2 || y < -halfY - r * 0.85) continue;
      pen.at(x, y, r, (spot) => {
        const shades: (() => void)[] = [];
        const standing: (readonly [number, () => void])[] = [];
        // The edge of the green, a low wall and a worn path
        spot.ctx.save();
        spot.ctx.scale(1, SLANT);
        spot.disc(things.lee, 0.05, 0.08, 1.12);
        spot.form(things.leafDark, (c) => {
          for (let i = 0; i < 30; i++) c.arc(...polar(0.98, (i / 30) * TAU), 0.085, (i / 30) * TAU - 1.3, (i / 30) * TAU + 1.3);
          c.closePath();
        }, 0.02);
        spot.ball(lerpColor(things.leafDark, green, 0.55), 0, 0, 0.96, 0.96, 0, 0);
        spot.ball(things.mudLight, 0, 0, 0.82, 0.82, 0, 0.016);
        spot.ctx.restore();
        GARDENS[wrap(col * stride + row * 2 + Math.floor(firstGarden * 5), GARDENS.length)](yardAt(spot, [row, col], 1, seenFrom(x, y, r, r), shades, standing), own[5]);
        show(shades, standing);
      }, 0, false, 0.014);
    }
    ctx.restore();
  },
};
