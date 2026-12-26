import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flightSize', label: 'Flight Size', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'returns', label: 'Returns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'beach', label: 'Beach Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

/** The outline of a limb as a path, for fills and for ornament inside it */
function tube(points: readonly Dot[], widths: readonly number[], steps = 8): (ctx: Ctx) => void {
  const spots = sampleLimb(points, widths, steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  return (ctx) => {
    spots.forEach(([x, y, w], i) => {
      const spot: Dot = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
      if (i) ctx.lineTo(...spot);
      else ctx.moveTo(...spot);
    });
    ctx.arc(spots[last][0], spots[last][1], spots[last][2], heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
    for (let i = last; i >= 0; i--) ctx.lineTo(spots[i][0] - Math.sin(heading[i]) * spots[i][2], spots[i][1] + Math.cos(heading[i]) * spots[i][2]);
    ctx.arc(spots[0][0], spots[0][1], spots[0][2], heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
    ctx.closePath();
  };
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

// ── Flights ─────────

/** One flight as a band: places with the half width there */
interface Flight {
  spots: [number, number, number][];
  color: string;
  /** Left, right, top and bottom */
  bounds: [number, number, number, number];
}

/** A long round loop that starts at one hand and ends at another. `share` cuts the end off. */
function flightOf(from: Dot, to: Dot, turn: number, long: number, wide: number, half: number, share: number, twice: boolean, color: string): Flight {
  const count = twice ? 76 : 56;
  const r = long / 2.9;
  const spots = Array.from({ length: count + 1 }, (_, i): [number, number, number] => {
    const t = (i / count) * share;
    const angle = TAU * t;
    // The second round is a smaller one inside the first
    const [along, across] = twice ? [r * (2 - Math.cos(angle) - Math.cos(2 * angle)), r * (Math.sin(angle) + Math.sin(2 * angle)) * 0.9] : [((1 - Math.cos(angle)) / 2) ** 0.84 * long, Math.sin(angle) * wide];
    const [hx, hy] = between(from, to, t * t * (3 - 2 * t));
    // The end of a flight that never comes back gets thin
    const swell = 0.2 + 0.8 * Math.sin(Math.PI * Math.min(t, share < 1 ? 0.5 : 1)) ** 0.8;
    return [hx + Math.sin(turn) * along + Math.cos(turn) * across, hy - Math.cos(turn) * along + Math.sin(turn) * across, half * swell * (share < 1 ? Math.min(1, (1 - i / count) * 3 + 0.12) : 1)];
  });
  const [xs, ys] = [spots.map(([x]) => x), spots.map(([, y]) => y)];
  return { spots, color, bounds: [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] };
}

/** A part of the band, with its rim along the sides only */
function band(pen: Pen, { spots, color }: Flight, from = 0, to = spots.length - 1) {
  const { ctx, look, pixel } = pen;
  const side = (more: number, sign: number, i: number): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const [x, y, w] = spots[i];
    return [x - Math.sin(angle) * (w + more) * sign, y + Math.cos(angle) * (w + more) * sign];
  };
  const paint = (fill: string, more: number) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let i = from; i <= to; i++) ctx.lineTo(...side(more, 1, i));
    for (let i = to; i >= from; i--) ctx.lineTo(...side(more, -1, i));
    ctx.closePath();
    ctx.fill();
  };
  paint(deep(look, color, look.night ? 0.8 : 0.72), Math.max(0.017, 1.1 / pixel));
  paint(color, 0);
  // The wood turns while it flies, so the band is full of its pictures
  const mark = distinct(color, [light(look, color, 0.72), deep(look, color, 0.6)], 90);
  for (let i = Math.ceil(Math.max(3, from) / 4) * 4; i <= Math.min(to, spots.length - 4); i += 4) {
    const [x, y, w] = spots[i];
    const turn = i * 0.19;
    pen.line(mark, w * 0.42, polar(w * 0.72, turn + 0.55, x, y), polar(w * 0.34, turn - Math.PI / 2, x, y), polar(w * 0.72, turn + Math.PI - 0.55, x, y));
  }
}

/** Bands over and under each other in turn */
function weave(pen: Pen, flights: readonly Flight[]) {
  for (const flight of flights) band(pen, flight);
  for (let a = 0; a < flights.length; a++) {
    for (let b = a; b < Math.min(flights.length, a + 8); b++) {
      const [one, two] = [flights[a], flights[b]];
      if (one.bounds[1] < two.bounds[0] || two.bounds[1] < one.bounds[0] || one.bounds[3] < two.bounds[2] || two.bounds[3] < one.bounds[2]) continue;
      let count = 0;
      for (let i = 0; i < one.spots.length - 1; i++) {
        const [p, q] = [one.spots[i], one.spots[i + 1]];
        for (let j = a === b ? i + 6 : 0; j < two.spots.length - 1; j++) {
          const [r, s] = [two.spots[j], two.spots[j + 1]];
          if (Math.max(p[0], q[0]) < Math.min(r[0], s[0]) || Math.max(r[0], s[0]) < Math.min(p[0], q[0])) continue;
          const cross = (o: readonly number[], u: readonly number[], v: readonly number[]) => (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]);
          if (cross(p, q, r) * cross(p, q, s) >= 0 || cross(r, s, p) * cross(r, s, q) >= 0) continue;
          if (count++ % 2 === 0 || a === b) band(pen, one, Math.max(0, i - 3), Math.min(one.spots.length - 1, i + 4));
        }
      }
    }
  }
}

/** A curved wood with invented stripes, about `size` wide */
function boomerang(pen: Pen, x: number, y: number, size: number, turn: number, wood: string, trims: readonly string[], kind: number) {
  pen.at(x, y, size, (p) => {
    const points: Dot[] = [[-0.46, 0.27], [-0.25, 0.02], [0, -0.13], [0.25, 0.02], [0.46, 0.27]];
    const outline = tube(points, [0.075, 0.105, 0.125, 0.105, 0.075], 6);
    p.form(wood, outline, 0.055);
    p.clip(outline, () => {
      for (const s of [-1, 1]) {
        const across = (t: number, width: number, color: string) => p.line(color, width, [s * (0.1 + t * 0.36) - 0.14 * s, t * 0.38 - 0.24 + 0.24], [s * (0.1 + t * 0.36) + 0.14 * s, t * 0.38 - 0.24 - 0.06]);
        if (kind === 0) for (const [t, k] of [[0.3, 0], [0.6, 1], [0.9, 0]]) across(t, 0.085, trims[k]);
        else if (kind === 1) p.line(trims[0], 0.07, [0, -0.13], [s * 0.25, 0.02], [s * 0.5, 0.31]);
        else if (kind === 2) for (const t of [0.15, 0.45, 0.75, 1.05]) p.disc(trims[t > 0.4 && t < 0.8 ? 1 : 0], s * (0.02 + t * 0.4), -0.13 + t * 0.34 - 0.02, 0.05);
        else {
          p.facet(trims[0], [s * 0.3, -0.2], [s * 0.8, -0.2], [s * 0.6, 0.6], [s * 0.2, 0.24]);
          across(0.42, 0.06, trims[1]);
        }
      }
    });
  }, turn);
}

// ── What comes home ─────────

interface Beach {
  look: Look;
  red: string;
  yellow: string;
  sand: string;
  sea: string;
  line: string;
  wood: string;
}

const gull = (p: Pen, { look, yellow, line }: Beach, asleep: boolean) => {
  const white = look.night ? look.pale : lerpColor(look.pale, look.bg, 0.05);
  for (const x of [-0.05, 0.05]) p.line(deep(look, yellow, 0.2), 0.025, [x, 0.02], [x, -0.12]);
  p.blob(white, [[-0.34, -0.2], [-0.14, -0.32], [0.06, -0.38], [0.14, -0.56], [0.27, -0.55], [0.3, -0.42], [0.22, -0.2], [0.04, -0.08], [-0.14, -0.1]], 0.028);
  p.blob(lerpColor(look.ink, look.pale, 0.5), [[-0.42, -0.2], [-0.2, -0.3], [0.04, -0.32], [0.08, -0.2], [-0.08, -0.13]], 0.024);
  p.poly(yellow, [[0.28, -0.5], [0.43, -0.45], [0.28, -0.42]], 0.02);
  if (asleep) p.arc(line, 0.022, 0.21, -0.49, 0.03, 0.2, Math.PI - 0.2);
  else p.disc(line, 0.21, -0.48, 0.022);
};

/** Things that sit on the wood when it returns; the pen stands on it, half a unit is wide */
const GIFTS: readonly ((pen: Pen, beach: Beach) => void)[] = [
  // Somebody's hat
  (p, { look, yellow, red }) => {
    p.ball(yellow, 0, -0.1, 0.36, 0.09);
    p.form(yellow, (c) => {
      c.moveTo(-0.19, -0.12);
      c.bezierCurveTo(-0.18, -0.38, 0.18, -0.38, 0.19, -0.12);
      c.quadraticCurveTo(0, -0.07, -0.19, -0.12);
    });
    p.stroke(red, 0.055, (c) => {
      c.moveTo(-0.18, -0.16);
      c.quadraticCurveTo(0, -0.11, 0.18, -0.16);
    });
    p.disc(look.pale, 0.16, -0.2, 0.05);
    p.disc(red, 0.16, -0.2, 0.02);
  },
  (p, beach) => gull(p, beach, true),
  // A fish that has not noticed
  (p, { look, red, line }) => {
    const color = look.single ? toned(look, look.brights[0], 0.6) : near(look, 190, 0.6);
    p.poly(deep(look, color, 0.15), [[-0.2, -0.22], [-0.42, -0.38], [-0.38, -0.2], [-0.42, -0.06]], 0.026);
    p.blob(color, [[0.34, -0.2], [0.16, -0.36], [-0.08, -0.34], [-0.24, -0.2], [-0.08, -0.09], [0.16, -0.07]], 0.026);
    for (const x of [-0.08, 0.02]) p.arc(light(look, color, 0.6), 0.03, x - 0.06, -0.21, 0.09, -0.9, 0.9);
    p.disc(look.pale, 0.2, -0.24, 0.045);
    p.disc(line, 0.21, -0.24, 0.022);
    p.arc(red, 0.024, 0.27, -0.2, 0.04, 0.5, 2.2);
  },
  // An ice cream, still cold
  (p, { look, yellow, red }) => {
    p.poly(yellow, [[-0.11, -0.2], [0.11, -0.2], [0, 0.04]], 0.026);
    p.line(deep(look, yellow, 0.35), 0.016, [-0.06, -0.18], [0.04, -0.06]);
    p.line(deep(look, yellow, 0.35), 0.016, [0.06, -0.18], [-0.04, -0.06]);
    for (const [x, y, c] of [[-0.09, -0.29, look.pale], [0.09, -0.29, red], [0, -0.43, look.single ? look.pale : near(look, 160, 0.72)]] as const) p.ball(c, x, y, 0.12, 0.115, 0, 0.026);
  },
  // A sock from the washing line, with its peg
  (p, { look, red, yellow }) => {
    const sock = tube([[-0.04, -0.44], [-0.02, -0.22], [0.02, -0.12], [0.2, -0.08]], [0.09, 0.095, 0.1, 0.085], 5);
    p.form(look.pale, sock, 0.028);
    p.clip(sock, () => {
      for (const y of [-0.42, -0.3, -0.18]) p.line(red, 0.055, [-0.2, y], [0.16, y + 0.02]);
      p.disc(red, 0.27, -0.06, 0.09);
    });
    p.box(yellow, -0.075, -0.58, 0.06, 0.16, 0.02, 0.02);
  },
  // A crab enjoying the ride
  (p, { look, red, line }) => {
    for (const s of [-1, 1]) {
      p.limb(red, [[s * 0.16, -0.14], [s * 0.3, -0.24], [s * 0.26, -0.38]], [0.028, 0.026, 0.02], 0.022);
      p.ball(red, s * 0.25, -0.43, 0.075, 0.06, s * -0.6, 0.022);
      p.facet(deep(look, red, 0.72), [s * 0.24, -0.45], [s * 0.2, -0.53], [s * 0.29, -0.51]);
      p.line(deep(look, red, 0.5), 0.026, [s * 0.12, -0.06], [s * 0.26, 0.01]);
      p.line(deep(look, red, 0.3), 0.022, [s * 0.06, -0.22], [s * 0.07, -0.33]);
      p.ball(look.pale, s * 0.07, -0.35, 0.042, undefined, 0, 0.016);
      p.disc(line, s * 0.06, -0.35, 0.018);
    }
    p.ball(red, 0, -0.14, 0.2, 0.12, 0, 0.026);
    p.arc(line, 0.02, 0, -0.17, 0.06, 0.3, Math.PI - 0.3);
  },
  // The little brother of the wood itself
  (p, { look, yellow, red }) => {
    boomerang(p, 0, -0.18, 0.46, 0.4, yellow, [red, look.ink], 0);
    p.arc(look.pale, 0.03, 0, -0.18, 0.31, -2.4, -1.5);
    p.arc(look.pale, 0.03, 0, -0.18, 0.31, 0.6, 1.4);
  },
];

// ── Throwers, feet on y = 0, about 0.85 units tall ─────────

interface Role {
  /** Where the flight begins, and where it ends when that is another place */
  hand: Dot;
  home?: Dot;
  /** This one never comes back */
  never?: boolean;
  /** Nothing is thrown here */
  idle?: boolean;
  draw: (pen: Pen, wear: Wear, beach: Beach, roll: number) => void;
}

const wearing = (wear: Wear, more: Partial<Wear>): Wear => ({ ...wear, ...more });
const bent = (points: Dot[], widths: number[], color: string, p: Pen) => p.limb(color, points, widths, 0.026);

function deckChair(p: Pen, wear: Wear, { look, wood }: Beach) {
  p.line(deep(look, wood, 0.72), 0.056, [-0.44, -0.78], [0.3, 0]);
  p.line(deep(look, wood, 0.72), 0.056, [-0.4, 0], [0.42, -0.34]);
  p.line(wood, 0.032, [-0.44, -0.78], [0.3, 0]);
  p.line(wood, 0.032, [-0.4, 0], [0.42, -0.34]);
  const cloth = tube([[-0.43, -0.76], [-0.2, -0.38], [0.08, -0.2], [0.42, -0.34]], [0.035, 0.035, 0.035, 0.035], 6);
  p.form(wear.trim, cloth, 0.026);
  p.clip(cloth, () => {
    for (let i = 0; i < 9; i++) p.line(wear.low, 0.045, [-0.44 + i * 0.11, -0.9], [-0.48 + i * 0.12, 0]);
  });
}

const ROLES: readonly Role[] = [
  // The great throw, right after it
  { hand: [0.33, -0.8], draw: (p, wear) => drawPerson(p, wear, { hip: [0, -0.44], neck: [0.09, -0.73], hands: [[-0.24, -0.56], [0.33, -0.86]], feet: [[-0.27, -0.02], [0.2, 0]], mood: 'laugh' }) },
  // Both hands up for the catch
  { hand: [0.03, -1.14], draw: (p, wear) => drawPerson(p, wear, { hip: [0, -0.45], neck: [0, -0.75], hands: [[-0.12, -1.06], [0.15, -1.06]], feet: [[-0.16, 0], [0.16, 0]], face: 0, mood: 'open' }) },
  // Asleep, and catches it anyway
  {
    hand: [0.13, -0.86],
    draw: (p, wear, beach) => {
      deckChair(p, wear, beach);
      drawPerson(p, wearing(wear, { style: 6, build: 1.3, legs: 'shorts', hat: 'straw', hatColor: beach.yellow, sleeve: 0.45 }), { hip: [0.03, -0.3], neck: [-0.2, -0.56], hands: [[-0.02, -0.3], [0.13, -0.84]], feet: [[0.4, -0.12], [0.48, -0.05]], arms: [1, 1], legs: [-1, -1], nod: 0.1, mood: 'sleep' });
    },
  },
  // Still waiting for the one of last summer
  {
    hand: [0.2, -0.86],
    never: true,
    draw: (p, wear, { look, line }) => {
      drawPerson(p, wear, { hip: [0, -0.46], neck: [0.01, -0.77], hands: [[-0.13, -0.5], [0.17, -0.93]], feet: [[-0.07, 0], [0.08, 0]], arms: [1, -1], mood: 'puff' });
      p.line(light(look, line, 0.2), 0.02, [0.1, -0.94], [0.2, -0.95]);
    },
  },
  // In the beach chair with fat tyres
  {
    hand: [0.3, -0.98],
    draw: (p, wear, { look, line, yellow }) => {
      p.line(line, 0.045, [-0.2, -0.36], [0.16, -0.34], [0.3, -0.12]);
      p.line(line, 0.045, [-0.2, -0.36], [-0.25, -0.72]);
      drawPerson(p, wearing(wear, { legs: 'trousers' }), { hip: [-0.05, -0.4], neck: [0, -0.71], hands: [[-0.22, -0.72], [0.3, -0.98]], feet: [[0.3, -0.08], [0.31, -0.06]], legs: [-1, -1], mood: 'laugh' });
      for (const [x, r] of [[-0.06, 0.23], [0.32, 0.09]]) {
        p.ball(lerpColor(look.ink, look.pale, 0.12), x, -r, r, r, 0, 0.02);
        p.ball(yellow, x, -r, r * 0.6, r * 0.6, 0, 0.02);
        if (r > 0.1) for (let i = 0; i < 6; i++) p.line(line, 0.014, [x, -r], polar(r * 0.58, i * 1.05 + 0.3, x, -r));
        p.disc(line, x, -r, r * 0.16);
      }
    },
  },
  // Too small for this one
  {
    hand: [0.3, -0.6],
    draw: (p, wear, { wood, red, yellow }) => {
      boomerang(p, 0.16, -0.5, 1.02, -1.15, wood, [red, yellow], 0);
      drawPerson(p, wearing(wear, { child: true, legs: 'shorts', sleeve: 0.45, build: 1.05 }), { hip: [-0.1, -0.32], neck: [-0.12, -0.56], hands: [[0.12, -0.44], [0.1, -0.62]], feet: [[-0.24, 0], [0, -0.01]], mood: 'smile' });
    },
  },
  // On one leg, between the legs
  { hand: [-0.3, -0.88], draw: (p, wear) => drawPerson(p, wear, { hip: [0.02, -0.46], neck: [-0.05, -0.76], hands: [[0.24, -0.66], [-0.3, -0.92]], feet: [[-0.02, 0], [0.32, -0.42]], legs: [-1, -1], face: -1, mood: 'shut' }) },
  // The dog is quicker than all of them
  {
    hand: [0.42, -0.86],
    draw: (p, _, { look, line, red }) => {
      const coat = look.single ? toned(look, look.brights[0], 0.72) : lerpColor(near(look, 32, 0.62), look.pale, 0.3);
      const dark = deep(look, coat, 0.45);
      bent([[-0.34, -0.42], [-0.5, -0.58], [-0.46, -0.76]], [0.04, 0.036, 0.022], dark, p);
      bent([[-0.24, -0.4], [-0.36, -0.22], [-0.46, -0.06]], [0.07, 0.042, 0.034], deep(look, coat, 0.2), p);
      bent([[0.08, -0.5], [0.24, -0.4], [0.32, -0.5]], [0.06, 0.038, 0.034], deep(look, coat, 0.2), p);
      const body = tube([[-0.28, -0.42], [-0.04, -0.52], [0.18, -0.64]], [0.12, 0.11, 0.12]);
      p.form(coat, body, 0.026);
      p.clip(body, () => {
        p.ball(dark, -0.12, -0.6, 0.13, 0.1, 0.3, 0);
        p.disc(dark, -0.36, -0.34, 0.09);
      });
      bent([[-0.2, -0.36], [-0.3, -0.16], [-0.24, -0.02]], [0.08, 0.044, 0.034], coat, p);
      bent([[0.14, -0.54], [0.32, -0.56], [0.4, -0.66]], [0.06, 0.038, 0.034], coat, p);
      p.line(red, 0.06, [0.12, -0.74], [0.27, -0.6]);
      p.blob(coat, [[0.14, -0.84], [0.24, -0.96], [0.38, -0.96], [0.56, -0.98], [0.56, -0.88], [0.42, -0.84], [0.36, -0.7], [0.2, -0.7]], 0.026);
      p.blob(coat, [[0.34, -0.76], [0.48, -0.76], [0.5, -0.7], [0.34, -0.67]], 0.022);
      p.ball(line, 0.56, -0.96, 0.035, 0.028);
      p.disc(line, 0.35, -0.9, 0.022);
      p.blob(dark, [[0.2, -0.94], [0.1, -0.86], [0.02, -0.68], [0.12, -0.64], [0.22, -0.76]], 0.024);
    },
  },
  // Grandmother throws while she knits
  {
    hand: [-0.28, -0.92],
    draw: (p, wear, { look, line, wood, red }) => {
      p.line(deep(look, wood, 0.72), 0.054, [0.16, -0.34], [0.24, 0]);
      p.line(deep(look, wood, 0.72), 0.054, [-0.12, -0.34], [-0.18, 0]);
      p.line(wood, 0.03, [0.16, -0.34], [0.24, 0]);
      p.line(wood, 0.03, [-0.12, -0.34], [-0.18, 0]);
      p.box(wood, -0.18, -0.36, 0.38, 0.05, 0.02);
      p.limb(wood, [[0.18, -0.34], [0.25, -0.72]], [0.022, 0.022]);
      drawPerson(p, wearing(wear, { hair: lerpColor(look.ink, look.pale, 0.76), style: 2, legs: 'skirt', sleeve: 0.95, build: 1.15, hat: 'none' }), { hip: [0.08, -0.4], neck: [0.04, -0.7], hands: [[0.02, -0.5], [-0.28, -0.92]], feet: [[-0.17, 0], [-0.1, 0]], legs: [1, 1], arms: [-1, 1], face: -1, mood: 'smile' });
      p.box(red, -0.24, -0.54, 0.22, 0.3, 0.03, 0.022);
      for (const y of [-0.47, -0.4, -0.33]) p.line(light(look, red, 0.6), 0.026, [-0.21, y], [-0.05, y]);
      p.line(line, 0.018, [-0.3, -0.6], [0.04, -0.5]);
    },
  },
  // Jumps for it
  {
    hand: [0.16, -1.2],
    draw: (p, wear) => drawPerson(p, wear, { hip: [-0.02, -0.56], neck: [0.03, -0.86], hands: [[-0.26, -0.8], [0.14, -1.18]], feet: [[-0.26, -0.2], [0.1, -0.16]], legs: [-1, -1], mood: 'laugh', point: true }),
  },
  // Two who only want to eat their sandwiches, under a pan and a bucket
  {
    hand: [0, -0.8],
    idle: true,
    draw: (p, wear, { look, red, line }, roll) => {
      const other = wearing(wear, { top: wear.low, low: wear.top, trim: look.pale, skin: look.skins[(Math.floor(roll * 5) + 2) % look.skins.length], hair: look.hairs[1], style: 1, legs: 'shorts' });
      const metal = lerpColor(look.ink, look.pale, 0.62);
      const pan = (h: Pen) => {
        h.form(metal, (c) => {
          c.moveTo(-1.15, -0.4);
          c.bezierCurveTo(-1.2, -1.75, 1.2, -1.75, 1.15, -0.4);
          c.quadraticCurveTo(0, -0.62, -1.15, -0.4);
        });
        h.limb(deep(look, metal, 0.3), [[1.1, -0.6], [2.1, -0.75]], [0.13, 0.16]);
      };
      const bucket = (h: Pen) => {
        h.poly(red, [[-1.3, -0.2], [-0.95, -1.75], [0.95, -1.75], [1.3, -0.2]]);
        h.line(light(look, red, 0.55), 0.2, [-1.16, -0.62], [1.16, -0.62]);
        h.arc(line, 0.1, 0, -0.3, 1.25, 0.15, Math.PI - 0.15);
      };
      for (const [x, who, mirror, hat] of [[-0.2, wear, false, bucket], [0.24, other, true, pan]] as const) p.at(x, 0, 0.94, (q) => drawPerson(q, wearing(who, { hat: 'none' }), { hip: [-0.06, -0.09], neck: [-0.05, -0.39], hands: [[0.13, -0.25], [0.12, -0.32]], feet: [[0.26, -0.02], [0.3, 0]], legs: [-1, -1], face: 0, mood: 'puff' }, { head: hat, held: [null, (h) => h.poly(look.pale, [[-0.05, 0.01], [0.07, 0.02], [0.02, -0.08]], 0.02)] }), 0, mirror);
    },
  },
  // Backwards through the legs, because forwards is too easy
  { hand: [-0.36, -0.42], draw: (p, wear) => drawPerson(p, wear, { hip: [0.1, -0.5], neck: [-0.14, -0.6], hands: [[-0.3, -0.24], [-0.36, -0.44]], feet: [[-0.06, 0], [0.28, 0]], legs: [1, 1], arms: [-1, -1], face: -1, nod: 0.1, mood: 'open' }) },
];
const ORDER = [0, 2, 9, 7, 4, 10, 1, 3, 5, 0, 8, 6, 11, 1];

// scheme-mode: semantic — the brightest colours become sand, foam and gulls
export const boomerangBeachThrows: PatternGenerator = {
  name: 'boomerang-beach-throws',
  displayName: 'Boomerang Beach Throws',
  description:
    'Everybody on the beach throws boomerangs and nobody has a free head: great loops fly out over the sea and back, one comes home with a hat, one with a gull that sleeps on it, one never, and one is caught by a sleeping man.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const flightSize = getParam(options, paramDefs, 'flightSize');
    const returns = getParam(options, paramDefs, 'returns');
    const life = getParam(options, paramDefs, 'beach');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.275, 54);
    const [slideX, slideY, first, step, firstColor] = rolls(forkRand(rand), 5);
    const throwAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const groundAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = halfX + 0.1;

    const blue = single ? look.brights[0] : near(look, 200, 0.5);
    const warm = single ? look.brights[0] : near(look, 42, 0.78);
    const sea = night ? toned(look, lerpColor(bg, blue, 0.55), 0.24) : lerpColor(toned(look, blue, single ? 0.66 : 0.68), pale, 0.08);
    const sand = night ? toned(look, lerpColor(bg, single ? warm : near(look, 32, 0.6), 0.78), 0.4) : lerpColor(toned(look, warm, 0.86), pale, 0.3);
    const line = night ? lerpColor(ink, sea, 0.12) : lerpColor(ink, blue, 0.06);
    const beach: Beach = {
      look,
      sand,
      sea,
      line,
      red: single ? toned(look, look.brights[0], night ? 0.66 : 0.3) : near(look, 6, 0.5),
      yellow: single ? toned(look, look.brights[0], 0.8) : near(look, 46, 0.76),
      wood: single ? toned(look, look.brights[0], 0.6) : lerpColor(near(look, 28, 0.56), pale, 0.1),
    };
    // Bands stand out from the sea
    const clear = [...brights, pale].map((color) => (contrastRatio(color, sea) >= 1.6 ? color : toned(look, color, night ? 0.66 : 0.34)));

    const [across, down] = [0.98, 1.96];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.4 + 0.62];
    const stride = pick([1, 3, 5, 9, 11, 13], step);
    pen.flat(sea, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    const [rowFrom, rowTo] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    for (let row = rowFrom; row <= rowTo; row++) {
      const y = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 4, Math.ceil((halfX - shift) / across) + 4];
      const shore = (x: number, top: boolean, more = 0) => (top ? y - 0.36 - more + Math.sin(x * 1.5 + row * 2.1) * 0.07 + Math.sin(x * 3.7 + row) * 0.022 : y + 0.36 + more + Math.sin(x * 1.3 + row * 1.7 + 2) * 0.06 + Math.sin(x * 4.1 - row) * 0.02);
      const bank = (color: string, more: number) => pen.form(color, (c) => {
        for (let x = Math.floor(-reach / 0.12) * 0.12; x <= reach + 0.12; x += 0.12) c.lineTo(x, shore(x, true, more));
        for (let x = Math.ceil(reach / 0.12) * 0.12; x >= -reach - 0.12; x -= 0.12) c.lineTo(x, shore(x, false, more));
        c.closePath();
      }, 0);
      // Waves
      for (let i = Math.floor(-reach / 0.42) - 1; i * 0.42 < reach; i++) for (const k of [0, 1, 2]) {
        const [jx, jy, size] = rolls(groundAt(row, i, k), 3);
        const [x, wy, w] = [(i + jx) * 0.42, y - 1.36 + k * 0.28 + jy * 0.14, 0.09 + size * 0.09];
        pen.curve(lerpColor(sea, k % 2 ? pale : deep(look, blue, 0.2), 0.36), 0.024, [[x - w, wy], [x - w * 0.5, wy - 0.035], [x, wy], [x + w * 0.5, wy - 0.035], [x + w, wy]]);
      }
      bank(lerpColor(sea, pale, night ? 0.16 : 0.34), 0.13);
      bank(night ? lerpColor(pale, sea, 0.3) : pale, 0.06);
      bank(sand, 0);
      bank(sand, -0.03);
      for (let i = Math.floor(-reach / 0.09) - 1; i * 0.09 < reach; i++) {
        const [jx, jy, kind] = rolls(groundAt(row, i, 4), 3);
        pen.disc(lerpColor(sand, kind < 0.5 ? ink : pale, night ? 0.24 : kind < 0.5 ? 0.2 : 0.7), (i + jx) * 0.09, y - 0.25 + jy * 0.54, 0.011 + kind * 0.008);
      }

      // Parasols, towels and castles
      for (let col = from; col <= to; col++) {
        const [there, kind, jx, tint, lean] = rolls(groundAt(row, col, 7), 5);
        const x = shift + (col + 0.5) * across + (jx - 0.5) * 0.2;
        if (there > life * 0.92 || Math.abs(x) > halfX + 1) continue;
        const [one, two] = [clear[Math.floor(tint * 7.9) % clear.length], pale];
        if (kind < 0.62) pen.at(x, y - 0.17, 0.9, (p) => {
          p.disc(withAlpha(ink, 0.18), 0.12, 0.02, 0.38, 0.07);
          p.line(deep(look, beach.wood, 0.7), 0.046, [0, 0], [0, -0.86]);
          p.line(light(look, beach.wood, 0.3), 0.024, [0, 0], [0, -0.86]);
          const shade = distinct(sea, [one, pale], 70);
          for (let i = 0; i < 6; i++) p.form(i % 2 ? shade : distinct(shade, [two, one, ink], 60), (c) => {
            const [a, b] = [-0.44 + i * 0.147, -0.44 + (i + 1) * 0.147];
            c.moveTo(0, -0.96);
            c.quadraticCurveTo(a * 0.86, -0.92, a, -0.62);
            c.quadraticCurveTo((a + b) / 2, -0.69, b, -0.62);
            c.quadraticCurveTo(b * 0.86, -0.92, 0, -0.96);
          }, 0.022);
          p.ball(shade, 0, -0.97, 0.03);
        }, (lean - 0.5) * 0.5);
        else if (kind < 0.84) pen.at(x, y - 0.05, 1, (p) => {
          // A castle, with a boomerang in it
          const wall = lerpColor(deep(look, sand, 0.16), beach.wood, 0.2);
          for (const [cx, h] of [[-0.15, 0.2], [0.15, 0.22], [0, 0.34]]) {
            p.poly(wall, [[cx - 0.11, 0], [cx - 0.085, -h], [cx + 0.085, -h], [cx + 0.11, 0]], 0.02);
            for (const s of [-1, 0, 1]) p.box(wall, cx + s * 0.066 - 0.022, -h - 0.045, 0.044, 0.055, 0, 0.016);
          }
          p.form(deep(look, wall, 0.6), (c) => {
            c.moveTo(-0.045, 0);
            c.lineTo(-0.045, -0.07);
            c.arc(0, -0.07, 0.045, Math.PI, TAU);
            c.lineTo(0.045, 0);
          }, 0);
          boomerang(p, 0.02, -0.42, 0.3, 1.9, one, [two, beach.red], 0);
        });
        else pen.at(x, y - 0.06, 1, (p) => {
          p.poly(one, [[-0.34, 0.05], [-0.24, -0.09], [0.34, -0.09], [0.26, 0.05]], 0.022);
          for (const k of [0, 1, 2]) p.facet(two, [-0.24 + k * 0.17, 0.045], [-0.15 + k * 0.17, -0.085], [-0.09 + k * 0.17, -0.085], [-0.17 + k * 0.17, 0.045]);
          p.ball(beach.yellow, 0.1, -0.14, 0.1, 0.1, 0, 0.02);
          p.arc(beach.red, 0.026, 0.04, -0.14, 0.08, -0.9, 0.9);
        });
      }

      // Everybody on this bank, and their throws
      const people = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const [side, jx, jy, long, wide, turn, half, stays, gift, where, spin, wood] = rolls(throwAt(row, col), 12);
        const role = ROLES[ORDER[wrap((col + row * 5) * stride + Math.floor(first * ORDER.length), ORDER.length)]];
        // Most throw with the wind, which turns from bank to bank
        const wind = (wrap(row, 2) ? 1 : -1) * (side < 0.22 ? -1 : 1);
        const way = role.hand[0] < -0.05 ? -wind : wind;
        const [x, py] = [shift + col * across + (jx - 0.5) * 0.16, y + (jy - 0.5) * 0.12 + 0.04];
        const size = 0.84;
        const hand = (dot: Dot): Dot => [x + dot[0] * size * way, py + dot[1] * size];
        const color = clear[wrap(col * 2 + row * 3 + Math.floor(firstColor * clear.length), clear.length)];
        const lost = role.never || stays > returns + 0.05;
        const outward = wind * (0.25 + turn * 0.8);
        // Short and long flights take turns
        const far = 1.0 + wrap(col * 2 + row, 3) * 0.3 + long * 0.22;
        const twice = !lost && wrap(col + row, 3) !== 1 && wide < returns * 0.6;
        const flight = flightOf(hand(role.hand), hand(role.home ?? role.hand), outward, far * flightSize, far * (0.3 + wide * 0.1) * flightSize, (0.064 + half * 0.016) * (0.6 + flightSize * 0.4), lost ? 0.62 : 1, twice, color);
        return { col, x, py, way, size, role, flight, lost, twice, gift, where, spin, color, wood };
      }).filter(({ x }) => Math.abs(x) < halfX + 3.4);

      const throws = people.filter(({ role }) => !role.idle);
      weave(pen, throws.map(({ flight }) => flight));

      for (const { x, py, way, size, role, col, gift } of people) {
        if (Math.abs(x) > halfX + 0.9) continue;
        pen.disc(withAlpha(ink, 0.22), x + 0.06, py + 0.01, 0.3, 0.055);
        const stream = wearAt(row, col);
        const [head, legs] = rolls(stream, 2);
        const plain = wearOf(look, stream, sea);
        const wear = wearing(plain, { hat: pick(['none', 'straw', 'none', 'cap', 'scarf', 'none', 'band', 'bow'] as const, head), legs: legs < 0.45 ? 'shorts' : legs < 0.78 ? 'skirt' : 'trousers', sleeve: plain.sleeve > 0.6 && legs < 0.8 ? 0.45 : plain.sleeve, shoe: distinct(sand, [plain.skin, plain.trim, ink], 60) });
        pen.at(x, py, size, (p) => role.draw(p, wear, beach, gift), 0, way < 0);
      }
      // The woods themselves fly in front of everybody
      for (const { col, py, flight, lost, twice, gift, where, spin, color, wood } of throws) {
        const place = wrap(col * 0.382 + row * 0.27, 1);
        const t = lost ? 0.93 : twice ? (place < 0.5 ? 0.15 + place * 0.16 : 0.69 + place * 0.16) : 0.26 + place * 0.44;
        const at = Math.round(t * (flight.spots.length - 1));
        const [bx, by] = flight.spots[at];
        if (Math.abs(bx) > halfX + 0.8) continue;
        const body = distinct(color, [pick(clear, wood), beach.yellow, pale, beach.red], 95);
        const trims = [distinct(body, [pale, beach.red, ink], 90), distinct(body, [beach.red, ink, pale], 90)];
        pen.curve(withAlpha(ink, 0.24), 0.07, [[bx - 0.2, py + 0.16], [bx - 0.04, py + 0.1], [bx + 0.2, py + 0.15]]);
        const loaded = !lost && gift < returns * 0.85 - 0.06;
        const tilt = loaded ? (spin - 0.5) * 0.5 : spin * 6;
        const r = 0.31;
        for (const a of [0, Math.PI]) for (const more of [0, 0.075]) pen.arc(night ? pale : lerpColor(pale, sea, 0.06), 0.028, bx, by, r + more, a + tilt + (loaded ? 0.6 : 0) + more * 2, a + tilt + (loaded ? 1.5 : 1.1) - more * 2);
        boomerang(pen, bx, by, 0.52, tilt, body, trims, Math.floor(wood * 3.99));
        if (loaded) pen.at(bx, by - 0.03, 0.72, (p) => GIFTS[Math.floor(where * 997) % GIFTS.length](p, beach), tilt * 0.6, spin < 0.5, 0.032);
      }
      // Shells, stars and lost things in front
      for (let i = Math.floor(-reach / 0.5) - 1; i * 0.5 < reach; i++) {
        const [there, jx, jy, kind, turn] = rolls(groundAt(row, i, 9), 5);
        if (there > life * 0.7) continue;
        pen.at((i + jx) * 0.5, y + 0.17 + jy * 0.12, 1, (p) => {
          if (kind < 0.4) p.form(kind < 0.2 ? pale : light(look, beach.red, 0.5), (c) => {
            c.moveTo(0, 0.04);
            for (let k = 0; k <= 4; k++) c.lineTo(...polar(k % 2 ? 0.062 : 0.074, Math.PI * (1.08 + k * 0.21), 0, 0.02));
            c.closePath();
          }, 0.016);
          else if (kind < 0.75) p.form(beach.red, (c) => {
            for (let k = 0; k < 10; k++) c.lineTo(...polar(k % 2 ? 0.036 : 0.085, (k * Math.PI) / 5));
            c.closePath();
          }, 0.018);
          else {
            p.poly(beach.yellow, [[-0.075, -0.12], [0.075, -0.12], [0.055, 0.03], [-0.055, 0.03]], 0.02);
            p.arc(line, 0.018, 0, -0.12, 0.072, Math.PI, TAU);
          }
        }, turn - 0.5);
      }
    }
    ctx.restore();
  },
};
