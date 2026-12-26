import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'reindeerSize', label: 'Reindeer Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'antlers', label: 'Antlers', min: 0.5, max: 1.25, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'tundra', label: 'Tundra', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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
  bobble(pen: Pen, color: string) {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(pen.look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(pen.look, color, 0.5), 0, -1.5, 0.3);
  },
  scarf(pen: Pen, color: string, front: boolean) {
    headcloth(pen, color, front);
    pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  },
  flaps(pen: Pen, color: string, front: boolean) {
    const trim = distinct(color, [near(pen.look, 46, 0.76), pen.look.pale, pen.look.ink], 80);
    for (const side of front ? [-1, 1] : [-0.42]) pen.blob(color, [[side * 0.94 - 0.24, -0.6], [side * 0.94 + 0.24, -0.6], [side * 0.98 + 0.2, 0.3], [side * 0.98, 0.62], [side * 0.98 - 0.22, 0.3]]);
    pen.form(color, dome(-0.34, -1.66));
    pen.limb(trim, [[-1.02, -0.42], [0, -0.6], [1, -0.46]], [0.15, 0.15, 0.15]);
    pen.limb(trim, [[0, -1.3], [0.3, -1.75], [0.62, -1.5]], [0.08, 0.12, 0.2]);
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

// ── The herd. About one unit to the top of the head, hooves at y = 0, looking right. ─────────

interface Coat {
  base: string;
  mane: string;
  saddle: string;
  sock: string;
  horn: string;
  /** 0 plain, 1 dapples, 2 large patches, 3 a dark back */
  kind: number;
}
type Gait = 'walk' | 'trot' | 'graze' | 'look' | 'stand';

const GAITS: Record<Gait, readonly (readonly [Dot, Dot, Dot])[]> = {
  walk: [[[-0.3, -0.42], [-0.2, -0.24], [-0.3, -0.02]], [[0.2, -0.42], [0.32, -0.24], [0.28, -0.02]], [[-0.36, -0.42], [-0.42, -0.24], [-0.5, -0.03]], [[0.24, -0.42], [0.18, -0.22], [0.08, -0.02]]],
  trot: [[[-0.3, -0.44], [-0.44, -0.34], [-0.64, -0.24]], [[0.22, -0.46], [0.42, -0.42], [0.5, -0.24]], [[-0.36, -0.42], [-0.26, -0.24], [-0.2, -0.04]], [[0.24, -0.44], [0.5, -0.3], [0.68, -0.2]]],
  graze: [[[-0.3, -0.42], [-0.24, -0.24], [-0.3, -0.02]], [[0.2, -0.42], [0.34, -0.22], [0.4, -0.02]], [[-0.38, -0.42], [-0.44, -0.24], [-0.42, -0.02]], [[0.22, -0.42], [0.16, -0.22], [0.12, -0.02]]],
  look: [[[-0.3, -0.42], [-0.24, -0.24], [-0.28, -0.02]], [[0.2, -0.42], [0.26, -0.22], [0.26, -0.02]], [[-0.38, -0.42], [-0.44, -0.24], [-0.42, -0.02]], [[0.24, -0.42], [0.2, -0.22], [0.16, -0.02]]],
  stand: [[[-0.3, -0.42], [-0.24, -0.24], [-0.28, -0.02]], [[0.2, -0.42], [0.26, -0.22], [0.26, -0.02]], [[-0.38, -0.42], [-0.44, -0.24], [-0.42, -0.02]], [[0.24, -0.42], [0.2, -0.22], [0.16, -0.02]]],
};

/** One antler in profile, from its root: a beam with everything that grows on it. Four of them, all different. */
const ANTLERS: readonly (readonly (readonly Dot[])[])[] = [
  [[[0, 0], [-0.16, -0.2], [-0.2, -0.46], [0, -0.74]], [[-0.2, -0.44], [-0.34, -0.56]], [[-0.12, -0.6], [-0.24, -0.76]], [[-0.02, -0.7], [-0.1, -0.88]], [[-0.02, -0.7], [0.12, -0.8]], [[-0.12, -0.14], [0.04, -0.26], [0.06, -0.38]], [[0.04, -0.27], [0.15, -0.32]], [[0.02, -0.02], [0.16, -0.08], [0.24, -0.02]], [[0.14, -0.07], [0.22, -0.16]]],
  [[[0, 0], [-0.2, -0.14], [-0.32, -0.38], [-0.2, -0.64]], [[-0.32, -0.36], [-0.48, -0.42]], [[-0.27, -0.54], [-0.42, -0.66]], [[-0.21, -0.62], [-0.3, -0.84]], [[-0.21, -0.62], [-0.08, -0.82]], [[-0.14, -0.1], [-0.02, -0.3], [-0.06, -0.44]], [[-0.02, -0.3], [0.1, -0.4]], [[0.02, -0.02], [0.2, -0.12], [0.26, -0.24]], [[0.16, -0.1], [0.28, -0.08]]],
  [[[0, 0], [-0.08, -0.24], [-0.1, -0.52], [0.1, -0.78]], [[-0.1, -0.36], [-0.26, -0.44]], [[-0.08, -0.54], [-0.24, -0.66]], [[0.02, -0.68], [-0.08, -0.86]], [[0.09, -0.76], [0.08, -0.94]], [[0.09, -0.76], [0.24, -0.82]], [[-0.04, -0.14], [0.12, -0.26], [0.14, -0.4]], [[0.02, -0.02], [0.18, -0.06], [0.28, 0.02]], [[0.16, -0.05], [0.26, -0.12]]],
  [[[0, 0], [-0.24, -0.18], [-0.26, -0.46], [-0.04, -0.6]], [[-0.27, -0.34], [-0.42, -0.36]], [[-0.24, -0.5], [-0.36, -0.64]], [[-0.14, -0.57], [-0.2, -0.76]], [[-0.05, -0.6], [-0.04, -0.78]], [[-0.05, -0.6], [0.1, -0.66]], [[-0.14, -0.1], [0.02, -0.2], [0.04, -0.34]], [[0.02, -0.2], [0.14, -0.24]], [[0.02, -0.02], [0.2, -0.06], [0.26, 0.04]]],
];

function drawAntler(pen: Pen, color: string, style: number, size: number, spread = 1) {
  const parts = ANTLERS[style];
  const { look, pixel } = pen;
  const at = ([x, y]: Dot): Dot => [x * size * spread, y * size];
  // First all rims, then all fillings, so the tines grow out of the beam
  for (const pass of [0, 1]) for (const [i, part] of parts.entries()) {
    const wide = i ? 0.024 : 0.034;
    const more = pass ? 0 : Math.max(0.018, 0.8 / pixel);
    pen.limb(pass ? color : deep(look, color, 0.74), part.map(at), part.map((_, k) => mix(wide, i ? 0.013 : 0.026, k / (part.length - 1)) + more), 0);
  }
}

function drawReindeer(pen: Pen, coat: Coat, gait: Gait, style: number, antlers: number, more: { calf?: boolean; shut?: boolean; low?: boolean; front?: (pen: Pen) => void } = {}) {
  const { look } = pen;
  const { base, mane, saddle, sock, horn, kind } = coat;
  const { calf = false, shut = false, low = false } = more;
  const far = deep(look, base, 0.24);
  const legs = GAITS[gait];
  const drawLeg = (i: number) => {
    const [a, b, c] = legs[i];
    pen.limb(i < 2 ? far : base, [a, b, c], [i % 2 ? 0.075 : 0.1, 0.046, 0.034]);
    pen.limb(i < 2 ? deep(look, sock, 0.2) : sock, [between(b, c, 0.25), between(b, c, 0.9)], [0.04, 0.036], 0);
    const a2 = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.PI / 2;
    pen.at(c[0], c[1], 1, (h) => h.poly(deep(look, look.ink, 0.1), [[-0.035, -0.035], [0.035, -0.035], [0.06, 0.03], [-0.045, 0.03]], 0.014), a2 * 0.6);
  };
  drawLeg(0);
  drawLeg(1);
  pen.blob(mane, [[-0.44, -0.58], [-0.54, -0.6], [-0.58, -0.5], [-0.48, -0.44]]);
  const body: readonly Dot[] = [[-0.48, -0.5], [-0.42, -0.63], [-0.16, -0.64], [0.14, -0.7], [0.32, -0.64], [0.36, -0.44], [0.16, -0.31], [-0.2, -0.32], [-0.42, -0.36]];
  const trace = (c: Ctx) => traceSmooth(c, body);
  drawLeg(2);
  drawLeg(3);
  pen.form(base, trace);
  pen.clip(trace, () => {
    pen.disc(mane, -0.05, -0.27, 0.36, 0.09);
    if (kind === 1) for (let i = 0; i < 11; i++) pen.disc(mane, -0.38 + (i % 6) * 0.13 + (i > 5 ? 0.06 : 0), i > 5 ? -0.46 : -0.57, 0.026);
    if (kind === 2) {
      pen.blob(saddle, [[-0.4, -0.7], [-0.12, -0.7], [-0.08, -0.5], [-0.24, -0.44], [-0.38, -0.5]], 0);
      pen.blob(saddle, [[0.08, -0.52], [0.26, -0.5], [0.24, -0.32], [0.06, -0.34]], 0);
    }
    if (kind === 3) pen.limb(saddle, [[-0.5, -0.62], [0, -0.66], [0.3, -0.7]], [0.05, 0.07, 0.07], 0);
  });
  // The haunch
  pen.arc(deep(look, base, 0.42), 0.02, -0.3, -0.44, 0.14, -0.9, 0.7);
  const [hx, hy, turn] = gait === 'graze' ? [0.52, -0.3, 1.0] : gait === 'trot' ? [0.52, -0.84, -0.12] : gait === 'look' ? [0.4, -0.86, 0] : [0.5, -0.8, 0.06];
  pen.limb(base, [[0.2, -0.54], [mix(0.22, hx, 0.55), mix(-0.54, hy, 0.5)], [hx, hy + 0.04]], [0.16, 0.12, 0.085]);
  // The beard under the neck
  const beard: readonly Dot[] = gait === 'graze' ? [[0.22, -0.5], [0.4, -0.38], [0.5, -0.24], [0.42, -0.1], [0.36, -0.16], [0.3, -0.12], [0.24, -0.26], [0.18, -0.3]] : [[0.2, -0.6], [hx - 0.06, hy + 0.08], [hx + 0.06, hy + 0.16], [0.46, -0.42], [0.4, -0.3], [0.34, -0.36], [0.28, -0.26], [0.2, -0.38]];
  pen.blob(mane, beard);
  const eye = distinct(base, [look.ink, look.pale], 80);
  const size = calf ? antlers * 0.3 : low ? antlers * 0.72 : antlers;
  if (gait === 'look') {
    // The face from the front
    pen.at(hx, hy, 1, (h) => {
      for (const s of [-1, 1]) {
        h.at(s * 0.055, -0.1, 1, (a) => drawAntler(a, horn, style, size, -0.9), 0, s < 0);
        h.blob(base, [[s * 0.09, -0.07], [s * 0.2, -0.15], [s * 0.29, -0.1], [s * 0.2, -0.02]]);
      }
      h.blob(base, [[0, -0.14], [0.12, -0.09], [0.115, 0.04], [0.085, 0.2], [0, 0.26], [-0.085, 0.2], [-0.115, 0.04], [-0.12, -0.09]]);
      h.disc(mane, 0, 0.19, 0.07, 0.055);
      h.disc(look.ink, 0, 0.16, 0.042, 0.03);
      for (const s of [-1, 1]) {
        if (shut) h.arc(eye, 0.02, s * 0.07, 0.0, 0.03, 0.2, Math.PI - 0.2);
        else h.disc(eye, s * 0.072, 0.0, 0.02, 0.028);
      }
      more.front?.(h);
    });
    return;
  }
  pen.at(hx, hy, 1, (h) => {
    h.at(0.05, -0.06, 1, (a) => drawAntler(a, deep(look, horn, 0.24), style, size, 0.92), 0.16);
    h.blob(deep(look, base, 0.1), [[-0.06, -0.04], [-0.2, -0.1], [-0.27, -0.03], [-0.16, 0.04]]);
    h.blob(base, [[-0.08, -0.06], [0.06, -0.1], [0.2, -0.02], [0.35, 0.08], [0.36, 0.17], [0.26, 0.2], [0.08, 0.15], [-0.06, 0.1]]);
    h.blob(mane, [[0.24, 0.08], [0.36, 0.09], [0.36, 0.17], [0.27, 0.19]], 0);
    h.disc(look.ink, 0.345, 0.09, 0.026, 0.022);
    if (shut) h.arc(eye, 0.018, 0.11, -0.002, 0.026, 0.2, Math.PI - 0.2);
    else h.disc(eye, 0.11, 0.0, 0.021, 0.026);
    h.at(0.0, -0.07, 1, (a) => drawAntler(a, horn, style, size));
    more.front?.(h);
  }, turn);
}

// ── Camp ─────────

interface Land {
  rows: readonly string[];
  lichen: readonly string[];
  red: string;
  leafGold: string;
  moss: string;
  berry: string;
  water: string;
  foam: string;
  wood: string;
  wool: readonly string[];
  shadow: string;
  coats: readonly Coat[];
  smoke: string;
}

function drawTent(pen: Pen, { wood, wool, smoke }: Land, tint: number) {
  const { look } = pen;
  for (const [x, y] of [[-0.12, -1.16], [0.02, -1.2], [0.14, -1.13]] as const) pen.limb(wood, [[-x * 1.6, -0.6], [x, y]], [0.02, 0.016]);
  const cloth = wool[tint % wool.length];
  const other = distinct(cloth, [wool[(tint + 1) % wool.length], ...wool, look.pale], 80);
  const shape = (c: Ctx) => {
    c.moveTo(-0.56, 0);
    c.quadraticCurveTo(-0.2, -0.5, -0.07, -0.98);
    c.lineTo(0.07, -0.98);
    c.quadraticCurveTo(0.2, -0.5, 0.56, 0);
    c.quadraticCurveTo(0, 0.07, -0.56, 0);
  };
  pen.form(cloth, shape);
  pen.clip(shape, () => {
    // Bands of a pattern that nobody else has
    pen.flat(other, -0.6, -0.2, 1.2, 0.09);
    for (let i = 0; i < 9; i++) pen.facet(look.pale, [-0.54 + i * 0.13, -0.3], [-0.475 + i * 0.13, -0.41], [-0.41 + i * 0.13, -0.3]);
    for (let i = 0; i < 9; i++) pen.disc(cloth, -0.5 + i * 0.125, -0.155, 0.024);
    pen.flat(other, -0.4, -0.62, 0.8, 0.05);
    for (let i = 0; i < 5; i++) pen.disc(look.pale, -0.16 + i * 0.08, -0.72, 0.02);
    pen.facet(withAlpha(look.ink, 0.16), [0.56, 0.05], [0.07, -1], [0.02, -1], [0.26, 0.05]);
  });
  pen.poly(look.night ? near(look, 44, 0.72) : lerpColor(cloth, look.ink, 0.7), [[-0.13, 0.025], [0.0, -0.44], [0.13, 0.025]], 0.02);
  pen.poly(other, [[0.13, 0.025], [0.0, -0.44], [0.2, 0.02]], 0.02);
  pen.curve(smoke, 0.05, [[0.02, -1.26], [0.1, -1.38], [-0.0, -1.5], [0.12, -1.66]]);
}

function drawSledge(pen: Pen, { wood, wool }: Land, tint: number) {
  const { look } = pen;
  for (const x of [-0.3, 0, 0.26]) pen.line(deep(look, wood, 0.3), 0.034, [x, -0.03], [x, -0.14]);
  pen.limb(wood, [[-0.5, -0.02], [0.4, -0.02], [0.56, -0.12]], [0.022, 0.022, 0.018]);
  pen.blob(wood, [[-0.52, -0.28], [-0.46, -0.12], [0.36, -0.12], [0.62, -0.3], [0.3, -0.24], [-0.3, -0.22]]);
  pen.blob(wool[tint % wool.length], [[-0.42, -0.22], [-0.36, -0.46], [-0.14, -0.5], [0.0, -0.36], [0.02, -0.2]]);
  for (const x of [-0.28, -0.12]) pen.line(look.pale, 0.03, [x, -0.47], [x + 0.02, -0.2]);
}

function drawHound(pen: Pen, fur: string, chest: string, paw: boolean) {
  const { look } = pen;
  pen.limb(fur, [[-0.24, -0.2], [-0.42, -0.4], [-0.32, -0.6], [-0.16, -0.52]], [0.08, 0.1, 0.09, 0.05]);
  pen.blob(fur, [[-0.28, -0.02], [-0.3, -0.24], [-0.1, -0.5], [0.1, -0.62], [0.2, -0.4], [0.18, -0.02]]);
  pen.blob(chest, [[0.04, -0.56], [0.2, -0.48], [0.2, -0.2], [0.08, -0.16]], 0);
  pen.limb(fur, [[0.12, -0.3], [0.14, -0.02]], [0.06, 0.05]);
  if (paw) pen.limb(fur, [[0.14, -0.36], [0.34, -0.34], [0.42, -0.48]], [0.06, 0.05, 0.045]);
  for (const [x, a] of [[0.0, -0.2], [0.16, 0.14]] as const) pen.at(x, -0.84, 1, (e) => e.poly(fur, [[-0.07, 0.04], [0, -0.16], [0.07, 0.04]]), a);
  pen.blob(fur, [[-0.08, -0.72], [0.04, -0.88], [0.2, -0.86], [0.3, -0.72], [0.42, -0.66], [0.38, -0.56], [0.2, -0.54], [0.0, -0.56]]);
  pen.blob(chest, [[0.16, -0.66], [0.4, -0.66], [0.36, -0.57], [0.18, -0.56]], 0);
  pen.disc(look.ink, 0.41, -0.65, 0.034);
  pen.disc(look.ink, 0.21, -0.73, 0.026);
}

function drawGrouse(pen: Pen, body: string, wing: string, red: string) {
  const { look } = pen;
  for (const x of [-0.04, 0.12]) pen.limb(look.pale, [[x, -0.2], [x + 0.02, -0.03]], [0.05, 0.05]);
  pen.blob(body, [[-0.6, -0.36], [-0.3, -0.62], [0.04, -0.66], [0.2, -0.9], [0.4, -0.88], [0.44, -0.66], [0.34, -0.3], [0.04, -0.14], [-0.3, -0.18]]);
  pen.blob(wing, [[-0.5, -0.38], [-0.16, -0.58], [0.12, -0.5], [0.04, -0.28], [-0.24, -0.26]]);
  pen.disc(look.ink, 0.33, -0.76, 0.035);
  pen.limb(red, [[0.26, -0.86], [0.38, -0.86]], [0.03, 0.02], 0);
  pen.poly(look.ink, [[0.44, -0.78], [0.56, -0.7], [0.43, -0.68]], 0);
}

function drawBirch(pen: Pen, { leafGold, wood }: Land, lean: number) {
  const { look } = pen;
  for (const [x, y] of [[-0.18, -0.6], [0.04, -0.8], [0.22, -0.55]] as const) {
    pen.limb(lerpColor(wood, look.pale, 0.72), [[0, 0], [x * 0.3 + lean, y * 0.5], [x + lean, y]], [0.034, 0.026, 0.014]);
    if (pen.pixel > 40) for (const t of [0.3, 0.55]) pen.line(look.ink, 0.018, [x * t * 0.6 + lean * t - 0.02, y * t], [x * t * 0.6 + lean * t + 0.02, y * t]);
  }
  for (let i = 0; i < 17; i++) {
    const [x, y] = polar(0.12 + (i % 4) * 0.09, i * 2.4, lean + 0.02, -0.66);
    pen.ball(i % 3 ? leafGold : light(look, leafGold, 0.35), x, y, 0.085, 0.065, i, 0.014);
  }
}

export const reindeerLichenHerds: PatternGenerator = {
  name: 'reindeer-lichen-herds',
  displayName: 'Reindeer Lichen Herds',
  description:
    'A herd flows over autumn hills and through a cold river, its antlers like a forest that walks. Calves race, one carries the washing, a dog counts, a herder has coffee, and a pale one behind a thin birch believes that nobody sees him.',
  paramDefs,

  // scheme-mode: semantic — bg tints the hills, foregrounds give moss, leaves, wool and coats
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const reindeerSize = getParam(options, paramDefs, 'reindeerSize');
    const antlers = getParam(options, paramDefs, 'antlers');
    const tundra = getParam(options, paramDefs, 'tundra');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52 * reindeerSize, 112 * reindeerSize);
    const [slideX, slideY, firstRow, firstCast, stepRoll] = rolls(forkRand(rand), 5);
    const herdAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const groundAt = forkPlaces(rand);

    const main = look.brights[0];
    const tone = (hue: number, level: number) => (single ? toned(look, main, level) : near(look, hue, level));
    const soft = (color: string, by: number) => lerpColor(color, bg, night ? by * 0.9 : by * 0.5);
    const brown = single ? toned(look, main, 0.3) : lerpColor(near(look, 24, 0.36), ink, 0.3);
    const cream = lerpColor(tone(42, 0.88), pale, night ? 0.3 : 0.55);
    const bone = lerpColor(tone(42, 0.84), pale, 0.5);
    const grey = lerpColor(lerpColor(ink, pale, 0.52), brown, 0.3);
    const coat = (base: string, kind: number, saddle: string, mane = cream): Coat => ({ base, kind, saddle, mane, sock: lerpColor(base, ink, 0.45), horn: bone });
    const land: Land = {
      rows: single ? [0.7, 0.5, 0.84, 0.6].map((level) => soft(toned(look, main, night ? level * 0.7 : level), 0.4)) : [soft(near(look, 44, night ? 0.5 : 0.76), 0.3), soft(near(look, 14, night ? 0.36 : 0.56), 0.3), soft(lerpColor(near(look, 150, night ? 0.44 : 0.72), pale, night ? 0.05 : 0.35), 0.3), soft(near(look, 100, night ? 0.42 : 0.62), 0.3)],
      lichen: [lerpColor(tone(150, 0.8), pale, night ? 0.1 : 0.55), lerpColor(tone(60, 0.85), pale, night ? 0.1 : 0.4)],
      red: tone(6, night ? 0.42 : 0.46),
      leafGold: tone(44, 0.7),
      moss: tone(130, night ? 0.36 : 0.44),
      berry: tone(350, 0.4),
      water: tone(212, night ? 0.36 : 0.44),
      foam: lerpColor(tone(205, 0.7), pale, 0.4),
      wood: single ? toned(look, main, 0.42) : lerpColor(near(look, 28, 0.46), ink, 0.12),
      wool: single ? [0.24, 0.62, 0.86].map((level) => toned(look, main, level)) : look.brights.map((color) => toned(look, color, night ? 0.56 : 0.44)),
      shadow: withAlpha(ink, night ? 0.36 : 0.22),
      smoke: withAlpha(pale, night ? 0.4 : 0.75),
      coats: [
        coat(brown, 3, lerpColor(brown, ink, 0.4)),
        coat(lerpColor(brown, tone(28, 0.6), 0.6), 0, brown),
        coat(grey, 1, brown),
        coat(lerpColor(cream, brown, 0.1), 2, lerpColor(brown, tone(24, 0.5), 0.4), pale),
        coat(lerpColor(tone(36, 0.7), brown, 0.24), 3, brown),
        coat(lerpColor(brown, ink, 0.5), 1, ink, lerpColor(cream, brown, 0.3)),
        coat(lerpColor(grey, tone(220, 0.4), 0.3), 2, cream),
      ],
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const down = 0.47;
    const slot = 0.56;
    const offY = (slideY - 0.5) * down;
    const offX = (slideX - 0.5) * slot;
    const rowShift = Math.floor(firstRow * 5);
    const castShift = Math.floor(firstCast * 60);
    const stride = pick([1, 7, 11, 13], stepRoll);
    const castOf = (row: number, col: number) => wrap((col + row * 7) * stride + castShift, 60);
    const isEvent = (row: number, col: number) => castOf(row, col) % 5 === 2 && wrap(row + rowShift, 5) !== 1;
    pen.flat(land.rows[0], -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 2; row++) {
      const kind = wrap(row + rowShift, 5);
      const river = kind === 1;
      const base = offY + row * down;
      const [phase, wave] = rolls(groundAt(row, 0), 2);
      /** The ground under a place: every band is a long low hill */
      const hill = (x: number) => base + Math.sin(x * (1.1 + wave * 0.5) + phase * TAU) * (river ? 0.012 : 0.05) + Math.sin(x * 2.7 + phase * 9) * (river ? 0.006 : 0.016);
      const color = river ? land.water : land.rows[[0, 0, 1, 2, 3][kind]];
      const crest = river ? 0.13 : 0.2;
      const step = Math.max(0.05, 8 / unit);
      pen.form(color, (c) => {
        c.moveTo(-halfX - 0.2, base + down * 1.6);
        for (let x = -halfX - 0.2; x < halfX + 0.2 + step; x += step) c.lineTo(x, hill(x) - crest);
        c.lineTo(halfX + 0.2, base + down * 1.6);
      }, 0.012, deep(look, color, 0.5));
      const [first, last] = [Math.floor((-halfX - offX) / slot) - 1, Math.ceil((halfX - offX) / slot) + 1];

      // Lichen, moss and red leaves in large spots, or water
      for (let col = first * 2; col <= last * 2; col++) {
        const own = rolls(groundAt(row, col + 7000), 6);
        const x = offX + (col + own[0] * 0.7) * slot * 0.5;
        if (river) {
          const y = hill(x) - 0.06 + (wrap(col, 3) / 3) * 0.24;
          pen.curve(land.foam, 0.013, [[x - 0.13, y], [x - 0.06, y - 0.02], [x, y], [x + 0.06, y - 0.018], [x + 0.13, y + 0.004]]);
          continue;
        }
        if (own[1] > tundra) continue;
        const y = hill(x) - 0.1 + wrap(col, 3) * 0.1;
        const r = 0.06 + own[2] * 0.06;
        const what = Math.floor(own[3] * 4);
        if (what < 2) {
          // A cushion of lichen with a ring in it
          const pad = land.lichen[what];
          pen.form(pad, (c) => {
            for (let i = 0; i < 9; i++) c.arc(...polar(r, (i / 9) * TAU, x, y), r * 0.42, (i / 9) * TAU - 1.3, (i / 9) * TAU + 1.3);
            c.closePath();
          }, 0.008, deep(look, pad, 0.4));
          pen.arc(deep(look, pad, 0.22), 0.012, x, y, r * 0.66, own[4] * 6, own[4] * 6 + 4.4);
          pen.disc(deep(look, pad, 0.22), x, y, r * 0.24);
        } else if (what === 2) {
          for (let i = 0; i < 9; i++) {
            const a = (i / 9) * TAU + own[4];
            const [lx, ly] = polar(r * (i % 2 ? 0.95 : 0.5), a, x, y);
            pen.ball(i % 3 ? land.red : land.berry, lx, ly, r * 0.46, r * 0.28, a, 0.006);
          }
        } else {
          pen.blob(land.moss, Array.from({ length: 7 }, (_, i) => polar(r * (1.1 + Math.sin(i * 2.6 + own[4] * 9) * 0.3), (i / 7) * TAU, x, y)), 0.006);
          for (let i = 0; i < 5; i++) pen.disc(land.red, ...polar(r * 0.55, i * 1.26 + own[5], x, y), 0.015);
        }
      }

      // The herd and its people. All of them stand on the hill.
      for (let col = first; col <= last; col++) {
        const own = rolls(herdAt(row, col), 9);
        const x = offX + (col + (wrap(row, 2) ? 0.5 : 0) + (own[0] - 0.5) * 0.16) * slot;
        const y = hill(x) + (own[1] - 0.5) * 0.04;
        const turnIndex = castOf(row, col);
        const cover = land.coats[wrap(col * 3 + row * 2 + Math.floor(own[2] * 3), land.coats.length)];
        const size = 0.46 + own[3] * 0.05;
        const style = Math.floor(own[4] * 4);
        const deer = (dx: number, k: number, gait: Gait, more?: Parameters<typeof drawReindeer>[5], fur = cover) => {
          pen.disc(land.shadow, x + dx, y + 0.005, k * 0.56, k * 0.07);
          pen.at(x + dx, y, k, (p) => drawReindeer(p, fur, gait, style, antlers, more), 0, false, 0.026);
        };
        const person = (dx: number, tall: number, pose: Pose, more: Partial<Wear> = {}, extra?: Extras) => {
          const people = crowdAt(row, col, Math.round(dx * 100));
          const wear = wearOf(look, people, color, land.wool);
          const [a, b] = rolls(people, 2);
          Object.assign(wear, { hat: a < 0.45 ? 'flaps' : a < 0.75 ? 'bobble' : 'scarf', legs: b < 0.6 ? 'skirt' : 'trousers', sleeve: 0.95, cloth: 1 + Math.floor(b * 4) } satisfies Partial<Wear>, more);
          wear.hatColor = distinct(wear.hair, [land.wool[Math.floor(b * land.wool.length)], ...land.wool, pale], 80);
          pen.disc(land.shadow, x + dx, y + 0.005, tall * 0.2, tall * 0.05);
          pen.at(x + dx, y, tall, (p) => drawPerson(p, wear, pose, extra), 0, false, 0.034);
        };
        if (river) {
          if (own[5] < 0.86) pen.at(x, y - 0.0, size, (p) => {
            // Only the back and the head are above the water
            p.clip((c) => c.rect(-2, -3, 4, 2.66), () => drawReindeer(p, cover, 'walk', style, antlers));
            p.limb(land.foam, [[-0.62, -0.32], [-0.2, -0.36], [0.2, -0.35], [0.6, -0.31]], [0.018, 0.03, 0.03, 0.016], 0);
            p.curve(land.foam, 0.02, [[-0.9, -0.2], [-0.5, -0.24], [-0.1, -0.2], [0.3, -0.24]]);
          }, 0.0, false, 0.026);
          else pen.at(x, y - 0.03, 0.26, (p) => {
            p.disc(land.foam, 0, 0.02, 0.8, 0.12);
            p.blob(grey, [[-0.6, 0.02], [-0.4, -0.34], [0.1, -0.42], [0.56, -0.2], [0.62, 0.04]]);
            p.at(0.0, -0.38, 0.62, (g) => drawGrouse(g, cream, lerpColor(brown, cream, 0.4), land.red));
          }, 0, false, 0.04);
          continue;
        }
        // What the others do, one of them now and then between the reindeer
        if (isEvent(row, col)) {
          const event = Math.floor(turnIndex / 5);
          if (event === 0 || event === 6) {
            // Coffee
            person(-0.06, 0.44, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.52], [0.13, -0.72]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'shut' }, {}, { held: [null, (p) => {
              p.box(land.wood, -0.045, -0.06, 0.09, 0.08, [0.01, 0.01, 0.03, 0.03], 0.02);
              p.curve(pale, 0.018, [[-0.01, -0.09], [0.02, -0.14], [-0.02, -0.18], [0.01, -0.23]]);
            }] });
            pen.at(x + 0.17, y + 0.02, 0.22, (p) => {
              for (const a of [-0.5, 0.5]) p.limb(land.wood, [[-0.3 * Math.sign(a), 0], [0.3 * Math.sign(a), -0.06]], [0.05, 0.05]);
              p.blob(land.leafGold, [[-0.2, -0.04], [-0.12, -0.3], [0, -0.16], [0.08, -0.4], [0.2, -0.04]]);
              p.blob(ink, [[-0.22, -0.4], [-0.16, -0.66], [0.16, -0.66], [0.22, -0.4]]);
              p.limb(ink, [[0.16, -0.5], [0.34, -0.64]], [0.05, 0.03]);
              p.arc(lerpColor(ink, pale, 0.3), 0.04, 0, -0.66, 0.16, Math.PI, TAU);
            }, 0, false, 0.04);
          } else if (event === 1 || event === 7) {
            deer(0, size, 'stand', { front: (h) => {
              // Washing between the tines
              const list = land.wool;
              const hang = (hx: number, hy: number, c: string, sock: boolean) => {
                if (sock) h.limb(c, [[hx, hy], [hx + 0.01, hy + 0.13], [hx + 0.08, hy + 0.16]], [0.034, 0.034, 0.03], 0.016);
                else h.poly(c, [[hx - 0.09, hy], [hx - 0.05, hy + 0.05], [hx - 0.045, hy + 0.2], [hx + 0.055, hy + 0.2], [hx + 0.06, hy + 0.05], [hx + 0.1, hy], [hx + 0.05, hy - 0.02], [hx - 0.04, hy - 0.02]], 0.016);
              };
              const k = antlers;
              hang(-0.36 * k, -0.52 * k, list[0], false);
              hang(-0.18 * k, -0.74 * k, list[1 % list.length], true);
              hang(0.1 * k, -0.82 * k, distinct(color, [pale, ink], 60), false);
              hang(0.16 * k, -0.34 * k, list[2 % list.length], true);
            } }, land.coats[1]);
          } else if (event === 2 || event === 8) {
            // The dog has a stone for each of them
            pen.disc(land.shadow, x - 0.02, y + 0.005, 0.14, 0.02);
            for (let i = 0; i < 5; i++) pen.ball(i % 2 ? grey : cream, x + 0.14 + (i % 3) * 0.055 + (i > 2 ? 0.027 : 0), y - (i > 2 ? 0.035 : 0), 0.026, 0.02, 0, 0.008);
            pen.at(x - 0.06, y, 0.33, (p) => drawHound(p, lerpColor(ink, pale, 0.14), cream, true), 0, false, 0.034);
          } else if (event === 3) {
            // Nobody sees him
            deer(-0.02, size * 1.04, 'look', { shut: true }, { ...land.coats[3], base: lerpColor(cream, pale, 0.5), kind: 0, mane: pale });
            pen.at(x + 0.2, y + 0.03, 0.42, (p) => drawBirch(p, land, 0), 0, false, 0.03);
          } else if (event === 4 || event === 9) {
            for (const [dx, k] of [[-0.14, 0.27], [0.15, 0.3]] as const) deer(dx, k, 'trot', { calf: true }, land.coats[wrap(turnIndex + Math.round(k * 100), 5)]);
          } else if (event === 5 || event === 11) {
            pen.disc(land.shadow, x, y + 0.01, 0.32, 0.04);
            pen.at(x, y, 0.58, (p) => drawTent(p, land, Math.floor(own[6] * 6)), 0, false, 0.02);
          } else {
            pen.at(x - 0.04, y, 0.5, (p) => {
              drawSledge(p, land, Math.floor(own[6] * 6));
              const wear = wearOf(look, crowdAt(row, col, 77), color, land.wool);
              Object.assign(wear, { hat: 'bobble', child: true, sleeve: 0.95, legs: 'trousers' } satisfies Partial<Wear>);
              p.at(0.18, -0.22, 0.62, (s) => drawPerson(s, wear, { hip: [0, -0.06], neck: [-0.02, -0.38], hands: [[0.2, -0.66], [-0.24, -0.66]], feet: [[0.24, -0.02], [0.28, 0]], face: 0, mood: 'laugh', arms: [1, -1] }));
            }, 0, false, 0.026);
          }
          continue;
        }
        if (turnIndex % 5 === 4 && turnIndex % 15 !== 4) {
          // A herder walks with them, and one more behind
          deer(0.1, size, 'walk');
          const staff = (p: Pen) => {
            p.line(deep(look, land.wood, 0.6), 0.04, [-0.05, -0.62], [0.07, 0.46]);
            p.line(land.wood, 0.022, [-0.05, -0.62], [0.07, 0.46]);
          };
          person(-0.24, 0.43, { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[-0.1, -0.54], [0.2, -0.62]], feet: [[-0.13, 0], [0.13, 0]], mood: own[7] < 0.5 ? 'smile' : 'puff' }, {}, { held: [null, staff] });
          continue;
        }
        // Whoever stands before a little scene keeps the head down
        const [left, right] = wrap(row, 2) ? [col, col + 1] : [col - 1, col];
        const hides = isEvent(row - 1, right) || (isEvent(row - 1, left) && own[7] > 0.5);
        const gait = hides ? 'graze' : own[7] < 0.42 ? 'walk' : own[7] < 0.6 ? 'graze' : own[7] < 0.8 ? 'look' : 'trot';
        deer(0, size, gait, hides ? { low: true } : undefined);
        if (own[8] < 0.16 && tundra > 0.4) pen.at(x + slot * 0.42, y + 0.05, 0.13, (p) => drawGrouse(p, cream, lerpColor(brown, cream, 0.4), land.red), 0, own[6] < 0.5, 0.05);
      }
    }
    ctx.restore();
  },
};
