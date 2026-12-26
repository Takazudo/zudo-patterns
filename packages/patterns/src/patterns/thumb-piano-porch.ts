import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pianoSize', label: 'Piano Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patterns', label: 'Patterns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'porch', label: 'Porch', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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
  band(pen: Pen, color: string) {
    pen.stroke(color, 0.24, (c) => {
      c.moveTo(-0.98, -0.36);
      c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
    });
  },
  wrap(pen: Pen, color: string) {
    pen.blob(color, [[-1.08, -0.3], [-1.3, -1.1], [-0.7, -1.85], [0.3, -1.9], [1.0, -1.3], [1.04, -0.42], [0.1, -0.58]]);
    for (const k of [0, 1]) pen.curve(deep(pen.look, color, 0.35), 0.06, [[-1.0 + k * 0.2, -0.6 - k * 0.45], [-0.1, -0.95 - k * 0.4], [0.94 - k * 0.1, -0.7 - k * 0.5]]);
    pen.blob(light(pen.look, color, 0.35), [[0.2, -0.75], [0.0, -1.3], [0.42, -1.5], [0.72, -1.1], [0.66, -0.72]]);
  },
  round(pen: Pen, color: string) {
    pen.form(color, (c) => {
      c.moveTo(-0.92, -0.42);
      c.lineTo(-0.8, -1.12);
      c.quadraticCurveTo(0, -1.42, 0.8, -1.12);
      c.lineTo(0.92, -0.46);
      c.quadraticCurveTo(0, -0.68, -0.92, -0.42);
    });
    pen.curve(distinct(color, [near(pen.look, 46, 0.76), pen.look.pale], 80), 0.14, [[-0.88, -0.62], [0, -0.86], [0.88, -0.66]]);
  },
};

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

// ── The porch ─────────

interface Porch {
  walls: readonly string[];
  floor: string;
  floorDark: string;
  thatch: string;
  thatchDark: string;
  woods: readonly string[];
  metal: string;
  metalDark: string;
  gold: string;
  cream: string;
  songs: readonly string[];
  cloths: readonly string[];
  gecko: string;
  red: string;
  glow: string;
  shadow: string;
}

/** Signs that a melody leaves on its band. Each fills a square from -1 to 1. */
const SIGNS: readonly ((pen: Pen, a: string, b: string) => void)[] = [
  (p, a, b) => {
    p.facet(a, [-1, 0], [0, -0.9], [1, 0], [0, 0.9]);
    p.facet(b, [-0.5, 0], [0, -0.45], [0.5, 0], [0, 0.45]);
  },
  (p, a) => {
    for (const x of [-0.6, 0.2]) p.stroke(a, 0.32, (c) => {
      c.moveTo(x - 0.2, -0.75);
      c.lineTo(x + 0.4, 0);
      c.lineTo(x - 0.2, 0.75);
    });
  },
  (p, a, b) => {
    p.disc(a, 0, 0, 0.82);
    p.disc(b, 0, 0, 0.5);
    p.disc(a, 0, 0, 0.22);
  },
  (p, a, b) => {
    for (let i = 0; i < 9; i++) p.disc(i % 2 ? a : b, -0.6 + (i % 3) * 0.6, -0.6 + Math.floor(i / 3) * 0.6, 0.22);
  },
  (p, a, b) => {
    for (const x of [-0.5, 0.5]) {
      p.facet(a, [x - 0.46, 0.75], [x, -0.1], [x + 0.46, 0.75]);
      p.facet(b, [x - 0.46, -0.75], [x, 0.0], [x + 0.46, -0.75]);
    }
  },
  (p, a, b) => {
    p.form(a, (c) => {
      c.moveTo(-1, 0);
      c.quadraticCurveTo(0, -1.3, 1, 0);
      c.quadraticCurveTo(0, 1.3, -1, 0);
    }, 0);
    p.disc(b, 0, 0, 0.36);
  },
  (p, a, b) => {
    for (const [i, x] of [-0.7, -0.23, 0.23, 0.7].entries()) p.flat(i % 2 ? a : b, x - 0.16, -0.8, 0.32, 1.6);
  },
];

/** A wide band of sound with a row of signs in it. An endless one counts them from `origin`, so that a wider frame changes nothing. */
function melody(pen: Pen, points: readonly Dot[], wide: number, ground: string, a: string, b: string, seed: number, show: (x: number) => boolean, origin?: number) {
  pen.limb(ground, points, points.map((_, i) => wide * (i ? 1 : 0.35)), 0.012);
  const spots = sampleLimb(points, [1], 8);
  const pitch = wide * 2.05;
  let gone = 0;
  for (let i = 1; i < spots.length - 1; i++) {
    const [px, py] = spots[i - 1];
    const before = gone;
    gone = origin === undefined ? gone + Math.hypot(spots[i][0] - px, spots[i][1] - py) : spots[i][0] - origin;
    const count = Math.floor(gone / pitch);
    if (i === 1 || count === Math.floor(before / pitch)) continue;
    const t = (count * pitch - before) / (gone - before);
    const [x, y] = [mix(px, spots[i][0], t), mix(py, spots[i][1], t)];
    if (!show(x)) continue;
    pen.at(x, y, wide * 0.72, (p) => SIGNS[wrap(Math.floor(count / 3) * 2 + seed, SIGNS.length)](p, a, wrap(count, 2) ? b : a === ground ? b : lerpColor(b, a, 0.3)), Math.atan2(spots[i + 1][1] - y, spots[i + 1][0] - x));
  }
}

/** The hand on the right side of the board. The four fingers hold it from below, the thumb is on a tongue. */
function drawHand(pen: Pen, skin: string, press: number) {
  const line = deep(pen.look, skin, 0.42);
  pen.blob(skin, [[0.2, -0.32], [0.52, -0.26], [0.62, 0.16], [0.42, 0.5], [0.12, 0.4], [0.1, 0.0]]);
  for (let i = 0; i < 4; i++) pen.limb(skin, [[0.34, 0.02 + i * 0.15], [0.02, 0.1 + i * 0.15], [-0.14, 0.13 + i * 0.145]], [0.095, 0.085, 0.072], 0.034);
  pen.limb(skin, [[0.42, -0.14], [0.12, -0.38], [-0.24 - press * 0.12, -0.42 + press * 0.12]], [0.15, 0.115, 0.085], 0.034);
  pen.limb(lerpColor(skin, pen.look.pale, 0.5), [[-0.24 - press * 0.12, -0.44 + press * 0.12], [-0.16 - press * 0.12, -0.44 + press * 0.12]], [0.04, 0.045], 0);
  if (pen.pixel > 20) pen.arc(line, 0.02, 0.1, -0.34, 0.07, 2.2, 3.4);
}

/** A hand piano, one unit wide. Its tongues run down from the bridge. */
function drawPiano(pen: Pen, { woods, metal, metalDark, gold, cream, red }: Porch, kind: number, own: readonly number[]) {
  const wood = woods[Math.floor(own[0] * woods.length)];
  const dark = deep(pen.look, wood, 0.42);
  const accent = distinct(wood, [cream, gold, red], 80);
  if (kind === 1 || kind === 3) {
    // A gourd behind the board makes it loud
    const gourd = lerpColor(gold, wood, kind === 1 ? 0.3 : 0.6);
    pen.ball(gourd, 0, 0.02, 0.6, 0.55);
    for (let i = 0; i < 20; i++) {
      const [x, y] = polar(1, (i / 20) * TAU);
      if (i % 2) pen.facet(deep(pen.look, gourd, 0.5), [x * 0.57, y * 0.52 + 0.02], polar(0.5, (i / 20) * TAU - 0.12), polar(0.5, (i / 20) * TAU + 0.12));
    }
  }
  const board: readonly Dot[] = kind === 2 ? [[-0.4, -0.42], [0.4, -0.42], [0.46, 0.1], [0.3, 0.46], [-0.3, 0.46], [-0.46, 0.1]] : kind === 3 ? [[-0.34, -0.4], [0.34, -0.4], [0.36, 0.42], [-0.36, 0.42]] : [[-0.44, -0.4], [0.44, -0.4], [0.38, 0.44], [-0.38, 0.44]];
  pen.poly(wood, board);
  // Carving at the lower end
  for (let i = 0; i < 6; i++) pen.facet(accent, [-0.3 + i * 0.1, 0.4], [-0.25 + i * 0.1, 0.31], [-0.2 + i * 0.1, 0.4]);
  pen.disc(dark, 0, 0.2, 0.075);
  pen.arc(accent, 0.02, 0, 0.2, 0.1, 0, TAU);
  const count = 11;
  for (let i = 0; i < count; i++) {
    const t = (i / (count - 1)) * 2 - 1;
    const x = t * 0.3;
    const end = 0.12 - Math.abs(t) * 0.17 + (i % 2 ? -0.05 : 0.0);
    pen.box(i % 2 ? metalDark : metal, x - 0.022, -0.47 + Math.abs(t) * 0.03, 0.044, end + 0.47 - Math.abs(t) * 0.03, [0.01, 0.01, 0.022, 0.022], 0.013);
  }
  pen.box(dark, -0.37, -0.31, 0.74, 0.045, 0.02, 0.013);
  pen.line(metal, 0.022, [-0.36, -0.36], [0.36, -0.36]);
  // Rings that buzz along
  for (const s of [-1, 1]) pen.ball(gold, s * 0.3, 0.32, 0.045, 0.045, 0, 0.014);
}

function drawGecko(pen: Pen, color: string, spot: string) {
  const { look } = pen;
  for (const [a, b, c] of [[[0.08, -0.62], [0.3, -0.7], [0.36, -0.92]], [[-0.08, -0.6], [-0.3, -0.5], [-0.42, -0.66]], [[0.08, -0.26], [0.3, -0.24], [0.3, -0.02]], [[-0.06, -0.24], [-0.26, -0.3], [-0.38, -0.12]]] as const) {
    pen.limb(color, [a, b, c], [0.055, 0.045, 0.035]);
    for (const k of [-0.7, 0, 0.7]) pen.ball(color, ...polar(0.075, Math.atan2(c[1] - b[1], c[0] - b[0]) + k, c[0], c[1]), 0.028, 0.028, 0, 0.018);
  }
  pen.limb(color, [[0.0, -0.8], [0.06, -0.5], [-0.02, -0.2], [0.14, 0.06], [0.0, 0.24], [-0.16, 0.18]], [0.09, 0.13, 0.11, 0.07, 0.045, 0.014]);
  pen.blob(color, [[-0.02, -1.14], [0.15, -1.0], [0.13, -0.82], [-0.02, -0.76], [-0.16, -0.84], [-0.17, -1.02]]);
  for (const s of [-1, 1]) {
    pen.disc(look.pale, s * 0.11 - 0.01, -0.99, 0.048);
    pen.disc(look.ink, s * 0.11 - 0.01, -0.99, 0.024);
  }
  pen.arc(look.ink, 0.018, -0.01, -0.92, 0.06, 0.3, Math.PI - 0.3);
  for (const [x, y] of [[0.05, -0.62], [0.05, -0.46], [0.0, -0.3], [0.05, -0.12]] as const) pen.disc(spot, x, y, 0.034);
}

function drawHen(pen: Pen, body: string, wing: string, red: string, gold: string) {
  const { look } = pen;
  for (const [x, far] of [[-0.06, -0.12], [0.1, 0.16]] as const) pen.line(gold, 0.04, [x, -0.2], [x + far * 0.5, -0.1], [x + far, 0], [x + far + 0.09, 0.0]);
  pen.blob(wing, [[-0.3, -0.42], [-0.62, -0.74], [-0.7, -0.52], [-0.58, -0.3], [-0.34, -0.22]]);
  pen.blob(body, [[-0.44, -0.44], [-0.1, -0.46], [0.14, -0.72], [0.22, -0.96], [0.4, -0.96], [0.46, -0.6], [0.32, -0.26], [0.02, -0.14], [-0.3, -0.2]]);
  pen.blob(wing, [[-0.26, -0.42], [0.08, -0.42], [0.1, -0.24], [-0.1, -0.22]]);
  if (pen.pixel > 24) for (const [x, y] of [[0.2, -0.5], [0.3, -0.42], [0.28, -0.6], [0.16, -0.36]] as const) pen.disc(wing, x, y, 0.025);
  for (const [x, y] of [[0.2, -1.0], [0.3, -1.05], [0.4, -0.99]] as const) pen.disc(red, x, y, 0.06);
  pen.poly(gold, [[0.44, -0.88], [0.6, -0.82], [0.44, -0.76]], 0.02);
  pen.disc(red, 0.44, -0.7, 0.04, 0.06);
  pen.arc(look.ink, 0.024, 0.34, -0.85, 0.035, Math.PI * 1.1, Math.PI * 1.9);
}

function drawChair(pen: Pen, wood: string, seat: string) {
  for (const x of [-0.2, 0.2]) pen.limb(wood, [[x, 0], [x * 0.94, -0.88]], [0.03, 0.026]);
  for (const y of [-0.84, -0.66]) pen.limb(wood, [[-0.18, y], [0.18, y]], [0.034, 0.034]);
  pen.poly(seat, [[-0.24, -0.44], [0.24, -0.44], [0.28, -0.34], [-0.28, -0.34]]);
  for (const x of [-0.26, 0.26]) pen.limb(wood, [[x, 0.03], [x, -0.34]], [0.03, 0.03]);
}

export const thumbPianoPorch: PatternGenerator = {
  name: 'thumb-piano-porch',
  displayName: 'Thumb Piano Porch',
  description:
    'Evening on the porch: careful hands hold thumb pianos of wood and gourd, and every note climbs the wall as a band of signs. An uncle plays with closed eyes, children answer on tins, a gecko dances, and a neighbour has brought a chair to stay.',
  paramDefs,

  // scheme-mode: semantic — bg tints the evening wall, foregrounds give melodies, cloth and wood
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pianoSize = getParam(options, paramDefs, 'pianoSize');
    const patterns = getParam(options, paramDefs, 'patterns');
    const porch = getParam(options, paramDefs, 'porch');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52, 112);
    const [slideX, slideY, firstCast, firstWall, songRoll] = rolls(forkRand(rand), 5);
    const seatAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const songAt = forkPlaces(rand);

    const main = look.brights[0];
    const tone = (hue: number, level: number) => (single ? toned(look, main, level) : near(look, hue, level));
    const gold = tone(44, 0.74);
    const cream = lerpColor(tone(42, 0.88), pale, 0.5);
    const brown = single ? toned(look, main, 0.32) : lerpColor(near(look, 22, 0.4), ink, 0.24);
    const goods: Porch = {
      walls: single ? [toned(look, main, night ? 0.14 : 0.74), toned(look, main, night ? 0.24 : 0.56)] : night ? [lerpColor(near(look, 230, 0.24), bg, 0.5), lerpColor(near(look, 14, 0.3), bg, 0.45)] : [lerpColor(near(look, 24, 0.72), pale, 0.3), lerpColor(near(look, 200, 0.62), pale, 0.42)],
      floor: lerpColor(brown, tone(30, 0.6), 0.5),
      floorDark: lerpColor(brown, ink, 0.2),
      thatch: lerpColor(gold, brown, 0.3),
      thatchDark: lerpColor(gold, brown, 0.68),
      woods: single ? [0.5, 0.36, 0.66].map((level) => toned(look, main, level)) : [near(look, 22, 0.42), lerpColor(near(look, 34, 0.62), brown, 0.2), lerpColor(brown, ink, 0.1)],
      metal: lerpColor(ink, pale, 0.86),
      metalDark: lerpColor(ink, pale, 0.4),
      gold,
      cream,
      songs: single ? [0.2, 0.42, 0.94].map((level) => toned(look, main, night ? 1 - level * 0.7 : level)) : [near(look, 6, 0.44), near(look, 160, 0.38), near(look, 215, 0.36), near(look, 285, 0.38), near(look, 44, 0.74)],
      cloths: single ? [0.24, 0.6, 0.86].map((level) => toned(look, main, level)) : look.brights.map((color) => toned(look, color, night ? 0.6 : 0.48)),
      gecko: tone(120, 0.62),
      red: tone(6, 0.46),
      glow: withAlpha(gold, night ? 0.24 : 0.36),
      shadow: withAlpha(ink, 0.28),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down, floorHigh, roofHigh] = [0.62, 1.2, 0.17, 0.11];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.7 + 0.3];
    const castShift = Math.floor(firstCast * 10);
    const stride = pick([1, 9], songRoll);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const y = offY + row * down;
      if (y + floorHigh < -halfY || y - down > halfY + 0.1) continue;
      const wall = goods.walls[wrap(row + Math.floor(firstWall * 2), 2)];
      const shift = offX + (wrap(row, 2) ? across / 2 : 0);
      const [first, last] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const top = y - down + floorHigh;
      const [left, wide] = [-halfX - 0.1, halfX * 2 + 0.2];
      pen.flat(wall, left, top, wide, down);
      const cast = (col: number) => wrap((col + row * 4) * stride + castShift, 10);

      // Lamps, before the music so that it passes through their light
      for (let col = first; col <= last; col++) if (wrap(col + row, 3) === 0 && porch > 0.3) {
        const x = shift + (col + 0.5) * across;
        for (const r of [0.34, 0.22]) pen.disc(goods.glow, x, top + 0.34, r);
      }

      // The melodies: two long bands, and one from every piano
      const show = (x: number) => Math.abs(x) < halfX + 0.15;
      const songs = goods.songs.map((song) => (contrastRatio(song, wall) < 1.35 ? distinct(wall, [cream, ink, ...goods.songs], 100) : song));
      const pattern = (ground: string): [string, string] => [distinct(ground, [cream, ink], 110), distinct(ground, [gold, goods.red, cream, ink], 110)];
      const [phase, tint] = rolls(songAt(row, 5000), 2);
      const broad = 0.035 + patterns * 0.03;
      const long = (middle: number, swing: number, turn: number, index: number) => {
        const step = across / 2;
        const points: Dot[] = [];
        for (let k = Math.floor((-halfX - shift) / step) - 4; k <= Math.ceil((halfX - shift) / step) + 4; k++) points.push([shift + k * step, y + middle + Math.sin(k * 1.35 + turn) * swing]);
        const ground = songs[(index + Math.floor(tint * 5)) % songs.length];
        melody(pen, points, broad, ground, ...pattern(ground), index * 2 + Math.floor(phase * 5), show, shift);
      };
      long(-0.86, 0.05, phase * TAU, 0);
      if (patterns > 0.45) long(-0.62, 0.11, phase * TAU + 2.2, 1);
      for (let col = first; col <= last; col++) {
        const x = shift + col * across;
        const own = rolls(songAt(row, col), 3);
        if (Math.abs(x) > halfX + 0.7 || [2, 5, 8].includes(cast(col))) continue;
        const s = own[0] < 0.5 ? -1 : 1;
        const ground = songs[wrap(col * 2 + Math.floor(tint * 5), songs.length)];
        const turn = s * (0.27 + own[1] * 0.04);
        const curl: Dot[] = [[x + s * 0.12, y - 0.36], [x + turn, y - 0.44], [x + turn * 1.06, y - 0.64], [x + turn * 0.86, y - 0.84]];
        for (let i = 0; i < 6; i++) curl.push(polar(0.13 - i * 0.018, (s > 0 ? -0.2 : Math.PI + 0.2) - s * i * 1.05, x + turn * 0.86 - s * 0.12, y - 0.88));
        melody(pen, patterns > 0.3 ? curl : curl.slice(0, 5), broad * 0.8, ground, ...pattern(ground), col * 3, () => true);
      }

      // Roof: thatch with a painted beam
      pen.flat(goods.floorDark, left, top, wide, roofHigh * 0.5);
      for (let k = Math.floor((left - offX) / 0.055); offX + k * 0.055 < halfX + 0.1; k++) {
        const x = offX + k * 0.055;
        pen.limb(wrap(k, 3) ? goods.thatch : goods.thatchDark, [[x, top], [x + 0.008, top + roofHigh + wrap(k * 7, 5) * 0.009]], [0.031, 0.018], 0.009);
      }
      // Floor: boards, and a border under them
      pen.box(goods.floor, left, y - 0.05, wide, floorHigh, 0);
      pen.line(goods.floorDark, 0.012, [left, y + 0.03], [left + wide, y + 0.03]);
      for (let k = Math.floor((left - offX) / 0.31) - 1; offX + k * 0.31 < halfX + 0.3; k++) {
        const x = offX + k * 0.31;
        pen.line(goods.floorDark, 0.01, [x, y - 0.05], [x - 0.03, y + 0.03]);
        pen.line(goods.floorDark, 0.01, [x + 0.15, y + 0.03], [x + 0.13, y + 0.09]);
      }
      pen.flat(goods.floorDark, left, y + 0.09, wide, 0.03);

      for (let col = first; col <= last; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 0.6) continue;
        const own = rolls(seatAt(row, col), 8);
        const role = cast(col);
        // A lamp, a gecko or a post between two neighbours
        const gap = x + across / 2;
        if (wrap(col + row, 3) === 0 && porch > 0.3) {
          pen.line(ink, 0.012, [gap, top + 0.08], [gap, top + 0.24]);
          pen.at(gap, top + 0.34, 0.1, (p) => {
            p.box(goods.metalDark, -0.4, -1, 0.8, 0.3, 0.1, 0.12);
            p.box(goods.gold, -0.5, -0.72, 1, 1.1, 0.24, 0.12);
            p.blob(cream, [[-0.2, 0.1], [0, -0.5], [0.2, 0.1], [0, 0.26]], 0);
            p.box(goods.metalDark, -0.56, 0.34, 1.12, 0.26, 0.1, 0.12);
          });
        } else if (wrap(col + row, 3) === 1 && own[0] < porch) pen.at(gap, top + 0.42, 0.24, (p) => drawGecko(p, goods.gecko, goods.gold), own[1] - 0.5, own[2] < 0.5, 0.04);

        const person = (dx: number, dy: number, tall: number, pose: Pose, k: number, more: Partial<Wear> = {}, extra?: Extras, mirror = false) => {
          const people = crowdAt(row, col, k);
          const wear = wearOf(look, people, wall, goods.cloths);
          const [hatRoll, hatTint] = rolls(people, 2);
          Object.assign(wear, { hat: hatRoll < 0.34 ? 'wrap' : hatRoll < 0.54 ? 'round' : hatRoll < 0.64 ? 'straw' : hatRoll < 0.78 ? 'band' : 'none', cloth: 1 + Math.floor(own[3] * 4) } satisfies Partial<Wear>, more);
          wear.hatColor = distinct(wear.hair, [wear.hat === 'straw' ? gold : goods.cloths[Math.floor(hatTint * goods.cloths.length)], gold, cream], 80);
          pen.at(x + dx, y + dy, tall, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.022);
          return wear;
        };
        const stool = (dx: number) => {
          const wood = goods.woods[Math.floor(own[4] * 3)];
          pen.box(wood, x + dx - 0.13, y - 0.23, 0.26, 0.05, 0.015);
          for (const s of [-1, 1]) pen.limb(wood, [[x + dx + s * 0.09, y - 0.18], [x + dx + s * 0.12, y + 0.0]], [0.018, 0.018]);
        };
        pen.disc(goods.shadow, x, y + 0.01, 0.24, 0.025);
        if (role === 2) {
          // The children have an answer
          for (const [dx, k] of [[-0.14, 1], [0.15, 2]] as const) {
            const up = k === 1;
            person(dx, 0.0, 0.56, { hip: [0, -0.1], neck: [0, -0.42], hands: [[-0.2, up ? -0.66 : -0.32], [0.2, up ? -0.32 : -0.7]], feet: [[-0.16, 0], [0.16, 0]], face: 0, mood: 'laugh', arms: [1, -1] }, k, { child: true, legs: 'shorts' }, { held: [0, 1].map(() => (p: Pen) => p.limb(goods.cream, [[0, 0.02], [0, -0.13]], [0.013, 0.018])) as unknown as Extras['held'] });
            pen.box(goods.metal, x + dx - 0.085, y - 0.13, 0.17, 0.17, 0.012);
            pen.flat(songs[k % songs.length], x + dx - 0.08, y - 0.085, 0.16, 0.08);
            for (let i = 0; i < 4; i++) pen.disc(cream, x + dx - 0.06 + i * 0.04, y - 0.045, 0.012);
            pen.ball(goods.metalDark, x + dx, y - 0.13, 0.085, 0.024, 0, 0.01);
          }
        } else if (role === 5) {
          // Here for the evening
          person(0.03, 0.02, 0.8, { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.2, -0.62], [-0.16, -0.54]], feet: [[-0.13, 0], [0.13, 0]], mood: 'laugh', arms: [1, 1] }, 1, {}, { back: (p) => p.at(-0.26, 0.42, 0.52, (c) => drawChair(c, goods.woods[1], goods.red), 0.24) });
        } else if (role === 8) {
          person(0, 0.02, 0.8, { hip: [0.03, -0.44], neck: [-0.03, -0.75], hands: [[-0.26, -1.0], [0.25, -0.92]], feet: [[-0.12, 0], [0.15, -0.05]], face: 0, nod: 0.12, mood: 'shut', arms: [1, -1] }, 1, { legs: 'skirt' });
        } else {
          stool(0);
          const uncle = role === 0 || role === 6;
          const wear = person(0, 0.0, 0.92, { hip: [0, -0.26], neck: [0, -0.575], hands: [[-0.21, -0.3], [0.21, -0.3]], feet: [[-0.12, 0], [0.12, 0]], face: 0, nod: (own[5] - 0.5) * 0.24, mood: uncle ? 'shut' : own[6] < 0.4 ? 'smile' : own[6] < 0.7 ? 'laugh' : 'puff' }, 1, uncle ? { style: 6, hat: 'round' } : {});
          pen.at(x, y - 0.27, 0.42 * pianoSize, (p) => {
            drawPiano(p, goods, Math.floor(own[7] * 4), own);
            p.at(0.4, 0.06, 0.48, (h) => drawHand(h, wear.skin, own[1]), 0, false, 0.034);
            p.at(-0.4, 0.06, 0.48, (h) => drawHand(h, wear.skin, own[2]), 0, true, 0.034);
          }, (own[5] - 0.5) * 0.12, false, 0.022);
        }
        if (wrap(col * 2 + row, 5) === 0) pen.at(x + across * 0.47, y + 0.09, 0.2, (p) => drawHen(p, own[4] < 0.5 ? cream : lerpColor(brown, goods.red, 0.4), own[4] < 0.5 ? brown : gold, goods.red, gold), 0, own[3] < 0.5, 0.045);
        // A carved post now and then
        if (wrap(col + row, 3) === 2 && porch > 0.5) {
          const post = goods.woods[2];
          pen.box(post, gap - 0.035, top + roofHigh, 0.07, down - floorHigh - roofHigh - 0.0, 0.006);
          for (let i = 0; i < 8; i++) {
            const py = top + roofHigh + 0.09 + i * 0.112;
            if (i % 2) pen.facet(gold, [gap - 0.028, py], [gap, py - 0.035], [gap + 0.028, py], [gap, py + 0.035]);
            else pen.flat(cream, gap - 0.034, py - 0.008, 0.068, 0.016);
          }
        }
      }
    }
    ctx.restore();
  },
};
