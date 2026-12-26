import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'houseSize', label: 'House Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'turf', label: 'Turf', min: 0.4, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'goats', label: 'Goats', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
  cap(pen: Pen, color: string, front: boolean) {
    pen.form(color, dome());
    pen.form(deep(pen.look, color, 0.2), (c) => {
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
  },
  bobble(pen: Pen, color: string) {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(pen.look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(pen.look, color, 0.5), 0, -1.5, 0.3);
  },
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
};

function dome(low = -0.42, high = -1.5) {
  return (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
}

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

// ── The village ─────────

/** Half a house, and the height of its walls */
const HALF = 0.36;
const WALL = 0.26;
/** More room behind every third row, for the fjord */
const GAP = 0.34;

interface Village {
  meadows: readonly string[];
  turf: string;
  turfLight: string;
  turfDark: string;
  bark: string;
  logs: readonly string[];
  doors: readonly string[];
  cream: string;
  gold: string;
  red: string;
  water: string;
  foam: string;
  rock: string;
  petals: readonly string[];
  wood: string;
  stone: string;
  shadow: string;
  coats: readonly Coat[];
}

type Line = (x: number) => number;

/** The upper edge of the turf over x, from -1 to 1: a hump, a tired saddle, a wave, a steep one and a lopsided one */
const RIDGES: readonly Line[] = [
  (x) => 0.36 * Math.sqrt(Math.max(0, 1 - x * x * 0.93)),
  (x) => 0.2 + 0.11 * x * x * (2 - x * x) - 0.12 * x ** 8,
  (x) => 0.25 + 0.075 * Math.sin(x * 3.6 + 0.6) - 0.16 * x ** 6,
  (x) => 0.46 - 0.34 * Math.sqrt(x * x + 0.03),
  (x) => 0.27 + 0.12 * x - 0.17 * x ** 4,
];

function flower(pen: Pen, color: string, heart: string, x: number, y: number, r: number) {
  for (let i = 0; i < 5; i++) pen.disc(color, ...polar(r * 0.62, i * (TAU / 5) - 1.57, x, y), r * 0.5);
  pen.disc(heart, x, y, r * 0.36);
}

/** Painted curls: a stem that rolls in, with leaves and a bloom. Drawn upwards from 0, 0, one unit tall. */
function rose(pen: Pen, a: string, b: string, heart: string) {
  for (const s of [-1, 1]) {
    pen.limb(a, [[0, 0], [s * 0.3, -0.16], [s * 0.34, -0.44], [s * 0.12, -0.48], [s * 0.14, -0.32]], [0.05, 0.07, 0.06, 0.05, 0.05], 0);
    pen.limb(b, [[s * 0.04, -0.52], [s * 0.3, -0.62], [s * 0.36, -0.84]], [0.03, 0.08, 0.02], 0);
  }
  flower(pen, b, heart, 0, -0.68, 0.24);
}

function drawHouse(pen: Pen, village: Village, kind: number, thick: number, own: readonly number[]) {
  const { look } = pen;
  const { logs, doors, cream, gold, bark, wood, stone, turf, turfLight, turfDark, petals } = village;
  const log = logs[Math.floor(own[0] * logs.length)];
  const dark = deep(look, log, 0.34);
  pen.disc(village.shadow, 0.02, 0.02, HALF * 1.2, 0.045);
  for (let i = 0; i < 6; i++) pen.ball(i % 2 ? stone : deep(look, stone, 0.14), -HALF + 0.05 + i * 0.125, 0.004, 0.07, 0.032, 0, 0.008);
  pen.box(log, -HALF, -WALL - 0.06, HALF * 2, WALL + 0.05);
  // The logs, and their ends where the walls cross
  const step = (WALL + 0.02) / 5;
  for (let i = 0; i < 5; i++) {
    const y = -0.03 - (i + 0.5) * step;
    pen.line(dark, 0.01, [-HALF, y - step / 2], [HALF, y - step / 2]);
    for (const s of [-1, 1]) {
      pen.ball(light(look, log, 0.22), s * HALF, y, 0.034, step * 0.5, 0, 0.009);
      pen.disc(dark, s * HALF, y, 0.012);
    }
  }
  const side = own[1] < 0.5 ? -1 : 1;
  const door = doors[Math.floor(own[2] * doors.length)];
  const frame = distinct(log, [cream, gold, ...doors], 80);
  const paint = distinct(door, [cream, gold, ...petals], 100);
  const paint2 = distinct(door, [gold, ...petals.slice(1), cream], 80);
  const dx = side * 0.14;
  pen.box(frame, dx - 0.095, -WALL + 0.0, 0.19, WALL, [0.05, 0.05, 0, 0], 0.01);
  pen.box(door, dx - 0.07, -WALL + 0.028, 0.14, WALL - 0.03, [0.03, 0.03, 0, 0], 0.008);
  pen.at(dx, -0.02, 0.2, (p) => rose(p, paint, paint2, door));
  pen.box(stone, dx - 0.11, -0.008, 0.22, 0.032, 0.01, 0.008);
  const wx = -side * 0.17;
  pen.box(frame, wx - 0.095, -0.215, 0.19, 0.14, 0.01, 0.01);
  pen.flat(look.night ? gold : lerpColor(village.water, look.pale, 0.5), wx - 0.07, -0.193, 0.14, 0.098);
  pen.line(frame, 0.014, [wx, -0.2], [wx, -0.09]);
  pen.line(frame, 0.014, [wx - 0.08, -0.145], [wx + 0.08, -0.145]);
  pen.box(door, wx - 0.1, -0.082, 0.2, 0.032, 0.006, 0.008);
  for (const k of [-0.06, 0, 0.06]) flower(pen, petals[(Math.floor(own[3] * 4) + 1) % petals.length], gold, wx + k, -0.094, 0.025);

  // The roof: birch bark below, then a thick cushion of grass
  const ridge = RIDGES[kind];
  const eave = -WALL + 0.0;
  const wide = HALF + 0.11;
  const top = (t: number): Dot => [t * wide, eave - ridge(t) * (0.6 + thick * 0.4)];
  const upper = Array.from({ length: 25 }, (_, i) => top(-1 + i / 12));
  const hook = top(1)[1];
  const lower = (t: number) => eave + 0.018 - 0.05 * (1 - t * t);
  pen.form(turf, (c) => {
    c.moveTo(-wide - 0.01, eave + 0.03);
    // Tufts along the ridge
    upper.forEach(([x, y], i) => {
      if (i) c.quadraticCurveTo(x - 0.03, y - 0.05 * thick - 0.012, x - 0.012, y + 0.004);
      c.lineTo(x, y);
    });
    c.lineTo(wide + 0.01, eave + 0.03);
    for (let i = 0; i <= 14; i++) c.lineTo(mix(wide, -wide, i / 14), lower(1 - i / 7) + (i % 2 ? 0.026 : 0));
    c.closePath();
  });
  for (let i = 0; i < 34; i++) {
    const t = -0.94 + (i / 33) * 1.88;
    const deepness = ((i * 7) % 10) / 10;
    const [x, y] = [t * wide, mix(top(t)[1] + 0.045, lower(t) - 0.02, deepness)];
    const color = i % 3 ? turfLight : turfDark;
    for (const k of [-1, 0, 1]) pen.line(color, 0.0095, [x + k * 0.012, y], [x + k * 0.026, y - 0.042]);
  }
  const count = Math.round(4 + thick * 6);
  for (let i = 0; i < count; i++) {
    const t = -0.8 + wrap(i * 0.618 + own[4], 1) * 1.6;
    flower(pen, petals[(i + Math.floor(own[3] * 4)) % petals.length], gold, t * wide, mix(top(t)[1] + 0.03, lower(t) - 0.03, 0.25 + ((i * 3) % 5) * 0.14), 0.026);
  }
  pen.limb(bark, [[-wide, eave + 0.036], [-wide / 2, eave - 0.004], [0, eave - 0.018], [wide / 2, eave - 0.004], [wide, eave + 0.036]], [0.013, 0.013, 0.013, 0.013, 0.013], 0.009);
  // Carved boards at both ends
  for (const s of [-1, 1]) {
    pen.limb(wood, [[s * (wide + 0.005), eave + 0.09], [s * (wide + 0.012), Math.min(hook, eave - 0.06)], [s * (wide + 0.05), Math.min(hook, eave - 0.06) - 0.055], [s * (wide + 0.065), Math.min(hook, eave - 0.06) - 0.01]], [0.02, 0.02, 0.016, 0.011], 0.011);
    pen.disc(gold, s * (wide + 0.007), eave + 0.02, 0.009);
    pen.disc(gold, s * (wide + 0.009), eave - 0.03, 0.009);
  }
  return top;
}

function drawHen(pen: Pen, body: string, red: string, gold: string) {
  const { look } = pen;
  pen.blob(body, [[-0.5, -0.62], [-0.3, -0.42], [0.06, -0.44], [0.16, -0.8], [0.34, -0.82], [0.42, -0.5], [0.3, -0.14], [-0.02, -0.02], [-0.32, -0.12]]);
  pen.blob(deep(look, body, 0.2), [[-0.28, -0.34], [0.04, -0.36], [0.06, -0.16], [-0.14, -0.14]]);
  for (const [x, y] of [[0.16, -0.86], [0.25, -0.9], [0.33, -0.84]] as const) pen.disc(red, x, y, 0.06);
  pen.poly(gold, [[0.38, -0.72], [0.54, -0.66], [0.38, -0.6]], 0.02);
  pen.disc(look.ink, 0.28, -0.7, 0.035);
}

function drawSheep(pen: Pen, wool: string, face: string) {
  const { look } = pen;
  for (const x of [-0.26, -0.14, 0.14, 0.26]) pen.limb(face, [[x, -0.3], [x, -0.02]], [0.045, 0.04]);
  pen.form(wool, (c) => {
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU;
      c.arc(Math.cos(a) * 0.32, -0.46 + Math.sin(a) * 0.17, 0.12, a - 1.2, a + 1.2);
    }
    c.closePath();
  });
  for (const [x, y] of [[-0.2, -0.5], [0, -0.42], [-0.06, -0.58], [0.14, -0.54]] as const) pen.arc(deep(look, wool, 0.3), 0.022, x, y, 0.06, 0.4, 3.6);
  pen.at(0.4, -0.68, 1, (h) => {
    for (const s of [-1, 1]) h.ball(face, s * 0.17, -0.04, 0.09, 0.045, s * 0.3);
    h.ball(face, 0, 0.03, 0.115, 0.16);
    h.ball(wool, 0, -0.13, 0.13, 0.08);
    for (const s of [-1, 1]) {
      h.disc(look.pale, s * 0.048, 0.0, 0.034);
      h.disc(look.ink, s * 0.048, 0.0, 0.016);
    }
    h.disc(look.ink, 0, 0.13, 0.028, 0.018);
  }, -0.12);
}

interface Scene {
  pen: Pen;
  village: Village;
  top: (t: number) => Dot;
  goat: (rank: number, x: number, y: number, size: number, pose: GoatPose, mirror?: boolean, turn?: number) => void;
  person: (x: number, y: number, tall: number, pose: Pose, more?: Partial<Wear>, extra?: Extras, mirror?: boolean) => void;
  bucket: (x: number, y: number, fill: string) => void;
}

const onRoof = ({ top, goat }: Scene, rank: number, t: number, pose: GoatPose, mirror = false, size = 0.29) => {
  const [x, y] = top(t);
  const [, ahead] = top(t + 0.12);
  const slope = Math.atan2(ahead - y, 0.12 * (HALF + 0.11));
  goat(rank, x, y + 0.018, size, pose, mirror, slope * 0.55);
};

const SCENES: readonly ((scene: Scene) => void)[] = [
  // The mowers
  (s) => {
    onRoof(s, 0, -0.42, 'graze');
    onRoof(s, 3, 0.45, 'stand', true);
    s.person(0.46, 0.05, 0.36, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.14, -1.0]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'open', arms: [1, 1] });
  },
  // One down, by the ladder
  (s) => {
    const { pen, village } = s;
    const [x, y] = s.top(0.5);
    onRoof(s, 1, -0.4, 'stand');
    for (const d of [-0.055, 0.055]) pen.limb(village.wood, [[x + 0.1 + d, 0.05], [x + d, y - 0.02]], [0.011, 0.011], 0.009);
    for (let i = 1; i < 8; i++) {
      const [lx, ly] = [mix(x + 0.1, x, i / 8), mix(0.05, y, i / 8)];
      pen.line(deep(pen.look, village.wood, 0.3), 0.014, [lx - 0.055, ly], [lx + 0.055, ly]);
    }
    s.person(x + 0.045, -0.13, 0.34, { hip: [0, -0.42], neck: [0, -0.74], hands: [[-0.2, -0.56], [0.2, -0.6]], feet: [[-0.07, 0], [0.08, -0.12]], face: 0, mood: 'puff', over: true }, { child: true, legs: 'trousers', hat: 'cap' }, {
      back: (p) => p.at(-0.02, 0.0, 0.72, (g) => drawGoat(g, village.coats[1], 'lie'), 0),
    });
  },
  // An egg in the best place
  (s) => {
    const { pen, village } = s;
    const [x, y] = s.top(0.4);
    pen.box(village.stone, x - 0.065, y - 0.15, 0.13, 0.2, 0.01);
    for (const [px, py] of [[-0.03, -0.1], [0.03, -0.055], [-0.025, -0.01]] as const) pen.line(deep(pen.look, village.stone, 0.4), 0.008, [x + px - 0.025, y + py], [x + px + 0.025, y + py]);
    pen.at(x, y - 0.14, 0.17, (p) => drawHen(p, village.cream, village.red, village.gold), 0, true, 0.05);
    for (let i = 0; i < 9; i++) pen.line(i % 2 ? village.turfLight : village.turf, 0.014, [x - 0.07 + i * 0.0175, y - 0.135], [x - 0.085 + i * 0.021, y - 0.19 - (i % 3) * 0.012]);
    pen.ball(pen.look.pale, x + 0.1, y + 0.01, 0.017, 0.022, 0.3, 0.007);
    for (let i = 0; i < 11; i++) pen.line(i % 2 ? village.turfLight : village.turf, 0.014, [x - 0.08 + i * 0.016, y + 0.065], [x - 0.09 + i * 0.018, y - 0.0 + (i % 3) * 0.012]);
    onRoof(s, 0, -0.4, 'graze', true);
    s.goat(4, -0.52, 0.06, 0.29, 'rear');
  },
  // It only wants to ask
  (s) => {
    const { pen } = s;
    const [x, y] = s.top(-0.42);
    pen.at(x, y + 0.02, 0.34, (p) => drawSheep(p, pen.look.pale, lerpColor(pen.look.ink, pen.look.pale, 0.14)), 0, false, 0.03);
    onRoof(s, 0, 0.4, 'back');
    s.bucket(0.44, 0.05, pen.look.pale);
  },
  // A question of rank
  (s) => {
    onRoof(s, 0, -0.38, 'rear');
    onRoof(s, 0, 0.38, 'rear', true);
    s.person(-0.5, 0.04, 0.4, { hip: [0, -0.46], neck: [0.03, -0.77], hands: [[0.12, -0.96], [0.24, -0.9]], feet: [[-0.1, 0], [0.1, 0]], mood: 'open' }, { hat: 'scarf', legs: 'skirt' }, { held: [null, (p) => {
      p.line(s.village.wood, 0.026, [-0.12, 0.3], [0.1, -0.3]);
      for (const k of [0, 1, 2, 3, 4]) p.line(k % 2 ? s.village.gold : s.village.red, 0.032, [0.1, -0.3], [0.03 + k * 0.05, -0.48 - k * 0.006 + Math.abs(k - 2) * 0.02]);
      p.line(s.village.cream, 0.03, [0.08, -0.32], [0.14, -0.34]);
    }] });
  },
  // Lunch and rest
  (s) => {
    onRoof(s, 0, 0.0, 'lie');
    s.goat(2, 0.48, 0.06, 0.3, 'graze', true);
    s.bucket(-0.46, 0.05, s.village.water);
  },
  // Off to the neighbours
  (s) => {
    const [x, y] = s.top(0.7);
    s.goat(0, x + 0.12, y - 0.09, 0.3, 'leap', false, -0.12);
    onRoof(s, 2, -0.4, 'stand');
    s.goat(5, -0.5, 0.06, 0.2, 'stand');
  },
  // Two who should be somewhere else
  (s) => {
    const [x, y] = s.top(-0.3);
    s.person(x, y + 0.02, 0.36, { hip: [0, -0.06], neck: [-0.08, -0.37], hands: [[-0.24, -0.06], [0.12, -0.24]], feet: [[0.34, 0.0], [0.38, 0.05]], mood: 'smile' }, { child: true, hat: 'straw', legs: 'shorts' });
    onRoof(s, 0, 0.42, 'lie', true, 0.27);
    s.goat(4, 0.5, 0.06, 0.29, 'climb', true);
  },
];

export const turfRoofGoats: PatternGenerator = {
  name: 'turf-roof-goats',
  displayName: 'Turf Roof Goats',
  description:
    'Log houses with thick grass roofs stand on a slope above the fjord, and goats do the mowing. One goat per roof is a rule that nobody keeps. A boy carries one down a ladder, a hen lays in the chimney grass and a sheep has climbed up to ask.',
  paramDefs,

  // scheme-mode: semantic — bg tints the meadows, foregrounds give turf, logs, doors and flowers
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const houseSize = getParam(options, paramDefs, 'houseSize');
    const thick = getParam(options, paramDefs, 'turf');
    const goats = getParam(options, paramDefs, 'goats');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52 * houseSize, 112 * houseSize);
    const [slideX, slideY, firstRow, firstScene, stepRoll] = rolls(forkRand(rand), 5);
    const houseAt = forkPlaces(rand);
    const goatAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const groundAt = forkPlaces(rand);

    const main = look.brights[0];
    const tone = (hue: number, level: number) => (single ? toned(look, main, level) : near(look, hue, level));
    const wash = (color: string, by: number) => lerpColor(color, night ? bg : pale, by);
    const green = tone(140, night ? 0.4 : 0.42);
    const gold = tone(44, 0.72);
    const cream = lerpColor(tone(42, 0.86), pale, 0.5);
    const brown = single ? toned(look, main, 0.34) : lerpColor(near(look, 22, 0.4), ink, 0.24);
    const goatOf = (base: string, patch: string, marked: boolean): Coat => ({ base, patch, marked, horn: lerpColor(cream, brown, 0.35), dark: lerpColor(ink, pale, 0.06) });
    const village: Village = {
      meadows: single ? [0.84, 0.66, 0.76].map((level) => toned(look, main, night ? level * 0.42 : level)) : [wash(near(look, 80, night ? 0.4 : 0.76), night ? 0.5 : 0.35), wash(near(look, 46, night ? 0.42 : 0.8), night ? 0.55 : 0.35), wash(near(look, 150, night ? 0.36 : 0.7), night ? 0.45 : 0.4)],
      turf: green,
      turfLight: lerpColor(green, gold, 0.42),
      turfDark: deep(look, green, 0.34),
      bark: cream,
      logs: single ? [0.5, 0.3, 0.62].map((level) => toned(look, main, level)) : [near(look, 22, 0.44), lerpColor(near(look, 34, 0.6), brown, 0.3), brown, lerpColor(near(look, 6, 0.44), ink, 0.12)],
      doors: single ? [0.2, 0.74, 0.44].map((level) => toned(look, main, level)) : [near(look, 215, 0.4), near(look, 6, 0.44), near(look, 150, 0.36), near(look, 285, 0.4)],
      cream,
      gold,
      red: tone(6, 0.46),
      water: tone(210, night ? 0.36 : 0.46),
      foam: lerpColor(tone(205, 0.72), pale, 0.4),
      rock: lerpColor(lerpColor(ink, tone(230, 0.5), 0.6), bg, night ? 0.3 : 0.4),
      petals: single ? [pale, toned(look, main, 0.86), toned(look, main, 0.24)] : [pale, near(look, 340, 0.66), near(look, 44, 0.8), near(look, 285, 0.52)],
      wood: single ? toned(look, main, 0.5) : lerpColor(near(look, 30, 0.54), ink, 0.08),
      stone: lerpColor(lerpColor(ink, pale, 0.62), bg, night ? 0.2 : 0.2),
      shadow: withAlpha(ink, night ? 0.4 : 0.22),
      coats: [goatOf(pale, brown, false), goatOf(lerpColor(tone(28, 0.6), brown, 0.25), pale, true), goatOf(lerpColor(ink, pale, 0.14), cream, true), goatOf(cream, lerpColor(brown, ink, 0.2), true), goatOf(lerpColor(lerpColor(ink, pale, 0.55), brown, 0.2), pale, true), goatOf(brown, cream, true)],
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.14, 0.71];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const rowShift = Math.floor(firstRow * 3);
    const stride = pick([1, 3, 5, 7], stepRoll);
    pen.flat(village.meadows[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const pitch = down + GAP / 3;
    for (let row = Math.floor((-halfY - offY) / pitch) - 2; row <= Math.ceil((halfY - offY) / pitch) + 3; row++) {
      const base = offY + row * down + Math.floor((row + rowShift) / 3) * GAP;
      const [phase, tilt] = rolls(groundAt(row, 0), 2);
      const hill = (x: number) => base + Math.sin(x * (0.9 + tilt * 0.3) + phase * TAU) * 0.055;
      const meadow = village.meadows[wrap(row + rowShift, village.meadows.length)];
      const step = Math.max(0.06, 8 / unit);
      const ground = (color: string, lift: number, line: Line = hill, edge = 0.012) => pen.form(color, (c) => {
        c.moveTo(-halfX - 0.2, base + down * 1.3);
        for (let x = -halfX - 0.2; x < halfX + 0.2 + step; x += step) c.lineTo(x, line(x) - lift);
        c.lineTo(halfX + 0.2, base + down * 1.3);
      }, edge, deep(look, color, 0.5));
      // The fjord lies behind every third row
      if (wrap(row + rowShift, 3) === 0) {
        ground(village.rock, 0.58, (x) => base - Math.abs(Math.sin(x * 1.3 + phase * 7)) * 0.2 - Math.abs(Math.sin(x * 3.1 + phase * 3)) * 0.06);
        ground(village.water, 0.56, () => base);
        for (let k = Math.floor((-halfX - offX) / 0.24) - 1; offX + k * 0.24 < halfX + 0.4; k++) {
          const [x, y] = [offX + k * 0.24, base - 0.5 + wrap(k * 2, 5) * 0.05];
          // A boat with somebody who has no goats
          if (wrap(k, 9) === 4) pen.at(x, base - 0.42, 0.3, (p) => {
            const wear = wearOf(look, crowdAt(row, k, 9), village.water);
            p.at(0, -0.04, 0.7, (q) => drawPerson(q, { ...wear, hat: 'cap' }, { hip: [0, -0.1], neck: [-0.03, -0.42], hands: [[0.2, -0.28], [0.22, -0.24]], feet: [[0.2, 0], [0.24, 0]] }));
            p.blob(village.logs[0], [[-0.62, -0.24], [-0.3, -0.12], [0.3, -0.12], [0.62, -0.26], [0.36, 0.06], [-0.36, 0.06]]);
            p.line(village.cream, 0.035, [-0.46, -0.06], [0.46, -0.06]);
            p.limb(village.wood, [[0.12, -0.24], [0.44, 0.12]], [0.022, 0.04]);
          }, 0, false, 0.035);
          pen.curve(village.foam, 0.011, [[x - 0.09, y], [x - 0.04, y - 0.014], [x, y], [x + 0.05, y - 0.012]]);
        }
      }
      ground(meadow, 0.14);
      const [first, last] = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
      const spot = (col: number) => offX + (col + (wrap(row, 2) ? 0.5 : 0)) * across;
      // Flowers, and a fence from house to house
      for (let k = first * 8; k <= last * 8; k++) {
        const own = rolls(groundAt(row, k + 9000), 4);
        const x = offX + (k + own[0]) * across * 0.125;
        const y = hill(x) + 0.05 + own[1] * 0.2;
        if (own[2] < 0.6) flower(pen, village.petals[Math.floor(own[3] * village.petals.length)], gold, x, y, 0.022 + own[2] * 0.014);
        else for (const d of [-1, 0, 1]) pen.line(village.turf, 0.01, [x + d * 0.012, y], [x + d * 0.028, y - 0.05]);
      }
      for (let col = first; col <= last; col++) {
        const [a, b] = [spot(col) + HALF - 0.02, spot(col + 1) - HALF + 0.02];
        for (const lift of [0.06, 0.12]) pen.line(village.wood, 0.018, [a, hill(a) - lift], [b, hill(b) - lift]);
        for (let i = 0; i < 6; i++) {
          const x = mix(a, b, (i + 0.5) / 6);
          pen.limb(village.wood, [[x + 0.02, hill(x) + 0.01], [x - 0.02, hill(x) - 0.17]], [0.011, 0.009], 0.009);
        }
      }
      for (let col = first; col <= last; col++) {
        const x = spot(col);
        if (Math.abs(x) > halfX + 0.95) continue;
        const own = rolls(houseAt(row, col), 6);
        pen.at(x, hill(x) + 0.03, 1, (p) => {
          const top = drawHouse(p, village, wrap(col * 2 + row * 3 + Math.floor(own[5] * 2), RIDGES.length), thick, own);
          const index = wrap((col + row * 3) * stride + Math.floor(firstScene * 8), SCENES.length);
          let count = 0;
          SCENES[index]({
            pen: p,
            village,
            top,
            bucket: (bx, by, fill) => {
              p.form(village.wood, (c) => {
                c.moveTo(bx - 0.055, by - 0.1);
                c.lineTo(bx - 0.042, by);
                c.lineTo(bx + 0.042, by);
                c.lineTo(bx + 0.055, by - 0.1);
              });
              p.ball(fill, bx, by - 0.1, 0.055, 0.016, 0, 0.01);
              p.arc(deep(look, village.wood, 0.4), 0.01, bx, by - 0.1, 0.058, Math.PI, TAU);
            },
            goat: (rank, gx, gy, size, pose, mirror = false, turn = 0) => {
              const coatRoll = goatAt(row, col, count++)();
              if (rank / 6 > goats) return;
              const coat = village.coats[wrap(Math.floor(coatRoll * 6) + count * 2, 6)];
              p.at(gx, gy, size, (g) => drawGoat(g, coat, pose), turn, mirror, 0.04);
            },
            person: (px, py, tall, pose, more = {}, extra, mirror = false) => {
              const people = crowdAt(row, col, Math.round(px * 100));
              const wear = wearOf(look, people, meadow);
              const roll = people();
              Object.assign(wear, { hat: roll < 0.4 ? 'bobble' : roll < 0.7 ? 'scarf' : 'straw' } satisfies Partial<Wear>, more);
              wear.hatColor = distinct(wear.hair, [wear.hat === 'straw' ? gold : pick(look.brights, roll), gold, pale], 80);
              p.at(px, py, tall, (q) => drawPerson(q, wear, pose, extra), 0, mirror, 0.036);
            },
          });
        });
      }
    }
    ctx.restore();
  },
};
