import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flagSize', label: 'Flag Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ropes', label: 'Ropes', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mice', label: 'Mice', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** Animals that wear clothes: their fur is the skin. No human hair, no shoes. */
function beastWear(look: Look, fur: string, top: string, low: string, trim: string, cloth: number, legs: Wear['legs'] = 'bare'): Wear {
  return { skin: fur, hair: fur, top, low, trim, shoe: deep(look, fur, 0.22), hat: 'none', hatColor: trim, style: 0, cloth, legs, sleeve: 0.45, build: 1.12, child: false };
}

/** The head of a mouse with a radius of one, looking to the right */
function mouseHead(pen: Pen, fur: string, mood: Mood = 'smile') {
  const { look } = pen;
  const inner = lerpColor(fur, look.single ? look.pale : near(look, 355, 0.72), 0.6);
  const feature = distinct(fur, [look.ink, look.pale], 70);
  for (const [x, y, r] of [[0.25, -0.98, 0.66], [-0.72, -0.72, 0.8]] as const) {
    pen.ball(fur, x, y, r);
    pen.disc(inner, x + 0.04, y + 0.04, r * 0.64);
  }
  pen.blob(fur, [[-0.95, 0], [-0.6, -0.74], [0.2, -0.78], [0.86, -0.2], [1.55, 0.34], [1.3, 0.62], [0.4, 0.82], [-0.6, 0.74]]);
  pen.disc(feature, 1.52, 0.36, 0.2, 0.18);
  if (mood === 'laugh' || mood === 'sleep' || mood === 'shut') pen.arc(feature, 0.12, 0.42, -0.02, 0.18, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
  else pen.disc(feature, 0.42, -0.08, 0.15, 0.2);
  pen.disc(inner, 0.2, 0.38, 0.22, 0.15);
  if (mood === 'open') pen.disc(feature, 0.98, 0.62, 0.15, 0.18);
  else pen.curve(feature, 0.09, [[1.2, 0.58], [0.95, 0.66], [0.74, 0.5]]);
  if (pen.pixel > 9) for (const y of [0.2, 0.46]) pen.line(withAlpha(feature, 0.75), 0.045, [1.08, 0.34], [0.72, y - 0.16 + (y - 0.3) * 0.8]);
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
  walk: { hip: [0, -0.42], neck: [0.04, -0.7], hands: [[-0.18, -0.46], [0.22, -0.5]], feet: [[-0.15, -0.01], [0.13, 0]] },
  balance: { hip: [0, -0.42], neck: [-0.02, -0.7], hands: [[-0.3, -0.74], [0.32, -0.72]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, 1], mood: 'open' },
  wave: { hip: [0, -0.42], neck: [0, -0.7], hands: [[-0.14, -0.42], [0.26, -0.96]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, -1], mood: 'laugh' },
  push: { hip: [-0.05, -0.41], neck: [0.05, -0.68], hands: [[0.26, -0.5], [0.28, -0.46]], feet: [[-0.2, -0.01], [0.08, 0]], mood: 'open' },
  sell: { hip: [0, -0.42], neck: [0, -0.7], hands: [[0.2, -0.66], [0.27, -0.6]], feet: [[-0.07, 0], [0.07, 0]], mood: 'laugh' },
  stop: { hip: [0, -0.42], neck: [-0.03, -0.7], hands: [[0.22, -0.74], [0.24, -0.58]], feet: [[-0.08, 0], [0.1, 0]], mood: 'open' },
  sit: { hip: [0, -0.05], neck: [-0.02, -0.34], hands: [[-0.17, -0.02], [0.17, -0.14]], feet: [[0.1, 0.3], [0.19, 0.27]], legs: [-1, -1], mood: 'laugh' },
  hang: { hip: [0.02, 0.62], neck: [0, 0.32], hands: [[-0.05, 0], [0.07, 0]], feet: [[-0.07, 1.02], [0.14, 0.98]], mood: 'laugh' },
  dive: { hip: [0, -0.4], neck: [0, -0.1], hands: [[-0.26, 0.1], [0.26, 0.1]], feet: [[-0.03, -0.84], [0.05, -0.84]], arms: [1, -1], legs: [1, -1], mood: 'laugh' },
} satisfies Record<string, Pose>;

/** A swallow that bumps into everything */
function swallow(pen: Pen, back: string, belly: string, throat: string) {
  const { look } = pen;
  pen.poly(back, [[-0.3, -0.02], [-0.92, -0.2], [-0.52, 0.02], [-0.9, 0.2], [-0.28, 0.08]]);
  pen.blob(back, [[0.05, -0.08], [-0.12, -0.44], [-0.5, -0.72], [-0.3, -0.36], [-0.2, -0.04]]);
  pen.blob(belly, [[0.52, 0.02], [0.3, 0.16], [-0.1, 0.17], [-0.42, 0.04], [-0.1, -0.06], [0.3, -0.12]]);
  pen.blob(back, [[0.55, -0.02], [0.44, -0.17], [0.2, -0.16], [-0.2, -0.1], [-0.46, 0.02], [-0.1, 0.03], [0.26, 0.02]]);
  pen.blob(throat, [[0.55, 0], [0.42, 0.1], [0.28, 0.08], [0.36, 0]], 0);
  pen.poly(look.ink, [[0.53, -0.05], [0.7, 0], [0.53, 0.03]], 0);
  pen.disc(distinct(back, [look.pale, look.ink], 90), 0.42, -0.07, 0.03);
  pen.blob(back, [[0.16, -0.04], [0.2, -0.3], [0.02, -0.72], [-0.1, -0.86], [-0.08, -0.4], [-0.08, -0.02]]);
}

interface Flag {
  x: number;
  y: number;
  turn: number;
}
type Role = 'walk' | 'cheese' | 'pram' | 'meet' | 'bungee' | 'sit' | 'home' | 'balance' | 'hang' | 'swallow' | 'wave' | 'none';
const ROLES: readonly Role[] = ['cheese', 'walk', 'meet', 'pram', 'bungee', 'home', 'swallow', 'sit', 'balance', 'hang', 'wave'];
const [SPAN, DOWN] = [2.9, 0.8];

// scheme-mode: semantic — sky toned from the bg, foregrounds for flags, tents and small shirts
export const buntingMouseWalk: PatternGenerator = {
  name: 'bunting-mouse-walk',
  displayName: 'Bunting Mouse Walk',
  description:
    'High above the fair the mice use the bunting as a street: one sells cheese at the third flag, a pram goes downhill, two cannot pass each other, one bungee jumps on a thread, a swallow keeps bumping in, and a flag is the curtain of a home.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const flagSize = getParam(options, paramDefs, 'flagSize');
    const ropes = getParam(options, paramDefs, 'ropes');
    const mice = getParam(options, paramDefs, 'mice');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 128);
    const seed = rolls(forkRand(rand), 9);
    const ropeAt = forkPlaces(rand);
    const flagAt = forkPlaces(rand);
    const mouseAt = forkPlaces(rand);
    const fairAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * SPAN, (seed[1] - 0.5) * DOWN];
    const white = lerpColor(pale, '#ffffff', 0.4);
    const paints = brights.map((color) => toned(look, color, night ? 0.6 : 0.5));

    // ── The fair far below: small tents and roofs in quiet tones
    const sky = night ? toned(look, lerpColor(bg, near(look, 225, 0.3), 0.5), 0.12) : lerpColor(bg, near(look, 200, 0.8), single ? 0.16 : 0.42);
    pen.flat(sky, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const faint = (color: string, by: number) => lerpColor(sky, color, by);
    const lane = 0.62;
    for (let row = Math.floor((-halfY - offY) / lane) - 1; row <= Math.ceil((halfY - offY) / lane) + 1; row++) {
      const y = offY + row * lane + 0.2;
      const shift = offX + wrap(row, 2) * 0.33;
      for (let col = Math.floor((-halfX - shift) / 0.62) - 1; col * 0.62 + shift < halfX + 0.5; col++) {
        const [a, b, c2, d] = rolls(fairAt(row, col), 4);
        const x = shift + col * 0.62 + (a - 0.5) * 0.18;
        const size = 0.2 + b * 0.09;
        const paint = pick(paints, c2);
        if (d < 0.5) {
          // A striped tent from above
          const n = 12;
          for (let k = 0; k < n; k++) pen.facet(faint(k % 2 ? paint : white, night ? 0.24 : 0.3), [x, y], polar(size, (k / n) * TAU, x, y), polar(size, ((k + 1) / n) * TAU, x, y));
          pen.disc(faint(paint, 0.5), x, y, 0.022);
        } else if (d < 0.86) {
          const h = size * 0.72;
          const [l, t, r, b2, m] = [x - size, y - h, x + size, y + h, size * 0.55];
          const tone = (by: number) => faint(paint, by + (night ? 0 : 0.04));
          pen.facet(tone(0.16), [l, t], [r, t], [x + m, y], [x - m, y]);
          pen.facet(tone(0.32), [l, b2], [r, b2], [x + m, y], [x - m, y]);
          pen.facet(tone(0.22), [l, t], [x - m, y], [l, b2]);
          pen.facet(tone(0.27), [r, t], [x + m, y], [r, b2]);
        } else for (const [dx, dy, r] of [[-0.1, 0, 0.11], [0.08, -0.06, 0.12], [0.05, 0.09, 0.1]] as const) pen.disc(faint(near(look, 130, 0.5), night ? 0.24 : 0.28), x + dx, y + dy, r);
      }
      for (let i = Math.floor((-halfX - shift) / 0.17); i * 0.17 + shift < halfX; i++) if (fairAt(row, i, 9)() < 0.5) pen.disc(faint(night ? near(look, 45, 0.8) : ink, night ? 0.5 : 0.24), shift + i * 0.17, y + 0.3, 0.012);
    }

    // ── Strings that cross: each hangs between two pegs of a slanting board
    const down = DOWN / ropes;
    const roleShift = Math.floor(seed[2] * ROLES.length);
    const [order, stride] = [pick([1, 2, 3, 4, 5], seed[3]), pick([3, 5, 7, 8], seed[4])];
    const weaveShift = Math.floor(seed[5] * WEAVES.length);
    const hueShift = Math.floor(seed[6] * paints.length);
    const [fw, fh] = [0.32 * flagSize, 0.4 * flagSize];

    const drawFlag = ({ x, y, turn }: Flag, row: number, k: number, part: 'whole' | 'home' = 'whole') => {
      const own = rolls(flagAt(row, k), 3);
      const base = wrap(k + row, 4) === 0 ? white : paints[wrap(k * 2 + row + hueShift, paints.length)];
      const mark = distinct(base, [paints[wrap(k + row * 2 + 1, paints.length)], paints[wrap(k + 2, paints.length)], white, ink].filter((color) => color === white || contrastRatio(color, base) >= 1.7), 110);
      const second = distinct(mark, [distinct(base, [pick(paints, own[0]), white, ink], 90), ink, white], 60);
      const kind = WEAVES[wrap(k * 5 + row * 3 + weaveShift, WEAVES.length)];
      const cloth: Dot[] = [[-fw / 2, 0], [fw / 2, 0], [0.02, fh]];
      pen.at(x + 0.05, y + 0.06, 1, (p) => p.facet(withAlpha(ink, night ? 0.35 : 0.16), ...cloth), turn);
      pen.at(x, y, 1, (p) => {
        const shape = (c: Ctx) => {
          c.moveTo(...cloth[0]);
          c.lineTo(...cloth[1]);
          c.quadraticCurveTo(fw * 0.2, fh * 0.5, ...cloth[2]);
          c.quadraticCurveTo(-fw * 0.3, fh * 0.45, ...cloth[0]);
        };
        if (part === 'home') {
          // The curtain is pulled aside
          const room = lerpColor(near(look, 40, 0.75), white, 0.2);
          p.form(room, shape);
          p.clip(shape, () => {
            p.box(lerpColor(room, ink, 0.4), -0.09, 0.03, 0.1, 0.075, 0.01, 0.008);
            p.disc(near(look, 6, 0.5), 0.05, 0.16, 0.024);
          });
          p.at(-0.005, 0.2, 0.062, (h) => mouseHead(h, lerpColor(ink, pale, 0.66), 'sleep'), 0, false, 0.14);
          const drape = (c: Ctx) => {
            c.moveTo(-fw / 2, 0);
            c.lineTo(-0.0, 0);
            c.quadraticCurveTo(-fw * 0.1, fh * 0.34, -fw * 0.32, fh * 0.42);
            c.lineTo(-fw * 0.22, fh * 0.56);
            c.quadraticCurveTo(-fw * 0.36, fh * 0.4, -fw / 2, 0);
          };
          p.form(base, drape);
          p.clip(drape, () => weave(p, kind, mark, second, [-fw / 2, 0, fw / 2, fh], 0.1 * flagSize));
        } else {
          p.form(base, shape);
          p.clip(shape, () => {
            weave(p, kind, mark, second, [-fw / 2, 0, fw / 2, fh], 0.115 * flagSize);
            // The side away from the light
            p.facet(withAlpha(ink, night ? 0.3 : 0.2), [0.02, -0.01], [fw / 2 + 0.02, -0.01], [0.02, fh]);
          });
        }
        p.box(lerpColor(base, contrastRatio(base, ink) > 6 ? ink : white, 0.4), -fw / 2 - 0.008, -0.012, fw + 0.016, 0.03, 0.012);
      }, turn);
    };

    const furs = [lerpColor(ink, pale, 0.62), lerpColor(ink, pale, 0.84), single ? lerpColor(ink, pale, 0.5) : lerpColor(near(look, 26, 0.5), pale, 0.25), lerpColor(ink, pale, 0.42)];
    const sag = 0.34;
    const [firstRow, lastRow] = [Math.floor((-halfY - 1.2) / down) - 1, Math.ceil((halfY + 0.9) / down) + 1];
    for (let row = firstRow; row <= lastRow; row++) {
      const lean = (wrap(row, 2) ? 1 : -1) * (0.34 + ropeAt(row, 0)() * 0.24);
      const shift = offX + wrap(row * 0.41, 1) * SPAN;
      const y0 = offY + row * down;
      const [firstSpan, lastSpan] = [Math.floor((-halfX - shift) / SPAN) - 1, Math.ceil((halfX - shift) / SPAN)];
      for (let col = firstSpan; col <= lastSpan; col++) {
        // From peg to peg; even and odd strings lean the other way and cross
        const x0 = shift + col * SPAN;
        const side = wrap(col, 2) ? 1 : -1;
        const [a, b]: [Dot, Dot] = [[x0, y0 - side * lean * 0.5], [x0 + SPAN, y0 + side * lean * 0.5]];
        const at = (t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) + sag * 4 * t * (1 - t)];
        const angle = (t: number) => Math.atan2(at(t + 0.01)[1] - at(t - 0.01)[1], at(t + 0.01)[0] - at(t - 0.01)[0]);
        if (Math.min(a[1], b[1]) - 0.7 > halfY || Math.max(a[1], b[1]) + sag + 0.6 < -halfY) continue;
        const cord = distinct(sky, [night ? pale : ink], 60);
        pen.curve(withAlpha(ink, 0.14), 0.022, Array.from({ length: 13 }, (_, i) => [at(i / 12)[0] + 0.05, at(i / 12)[1] + 0.07]));

        const step = fw + 0.075 * flagSize;
        const count = Math.floor((SPAN - 0.1) / step);
        const roles: { t: number; role: Role; k: number }[] = [];
        for (const [i, t] of [0.17, 0.5, 0.83].entries()) {
          const role: Role = mouseAt(row, col, i, 5)() < mice ? ROLES[wrap((col * 3 + i) * order + row * stride + roleShift, ROLES.length)] : 'none';
          roles.push({ t, role, k: i });
        }
        const homes = roles.filter(({ role }) => role === 'home').map(({ t }) => Math.round(t * count - 0.5));
        for (let k = 0; k < count; k++) {
          const t = (k + 0.5) / count;
          const [x, y] = at(t);
          if (x < -halfX - fw || x > halfX + fw) continue;
          drawFlag({ x, y, turn: angle(t) * 0.8 }, row, col * count + k, homes.includes(k) ? 'home' : 'whole');
        }
        pen.curve(lerpColor(cord, sky, 0.1), 0.026, Array.from({ length: 13 }, (_, i) => at(i / 12)));
        pen.curve(lerpColor(cord, night ? ink : pale, 0.45), 0.009, Array.from({ length: 13 }, (_, i) => [at(i / 12)[0], at(i / 12)[1] - 0.005]));
        pen.ball(near(look, 42, 0.7), a[0], a[1], 0.045);

        // ── The street
        for (const { t, role, k } of roles) {
          const [x, y] = at(t);
          if (role === 'none' || x < -halfX - 0.6 || x > halfX + 0.6) continue;
          const slope = angle(t);
          const own = rolls(mouseAt(row, col, k), 8);
          const downhill = slope < 0;
          const mouse = (dx: number, stance: keyof typeof STANCES, n: number, toLeft: boolean, held?: Extras['held'], size = 0.4, dy = 0) => {
            const roll = rolls(mouseAt(row, col, k, n), 6);
            const fur = distinct(sky, [pick(furs, roll[0]), ...furs], 45);
            const top = distinct(fur, [pick(paints, roll[1]), ...paints, white, ink], 80);
            const wear = beastWear(look, fur, top, distinct(top, [pick(paints, roll[2]), white, ink], 80), distinct(top, [white, pick(paints, roll[3]), ink], 80), Math.floor(roll[4] * 5), roll[5] < 0.4 ? 'skirt' : 'shorts');
            const [mx, my] = [x + dx, at(t + dx / SPAN)[1] - 0.012 + dy];
            const hat = roll[3];
            pen.at(mx, my, size, (p) => drawPerson(p, wear, STANCES[stance], {
              skull: (h) => {
                mouseHead(h, fur, (STANCES[stance] as Pose).mood ?? 'smile');
                if (hat < 0.24) {
                  h.box(wear.trim, -0.62, -1.5, 0.9, 0.62, [0.14, 0.14, 0, 0]);
                  h.box(wear.trim, -0.95, -0.95, 1.55, 0.16, 0.08);
                } else if (hat < 0.44) for (const s of [-1, 1]) h.poly(wear.trim, [[-0.2, -0.86], [-0.2 + s * 0.5, -1.18], [-0.2 + s * 0.5, -0.6]]);
              },
              skullSize: 0.145,
              back: (tail) => tail.curve(lerpColor(fur, near(look, 355, 0.6), single ? 0 : 0.35), 0.026, stance === 'hang' || stance === 'dive' ? [[-0.05, 0.28], [-0.2, 0.42], [-0.16, 0.6], [-0.3, 0.7]] : [[-0.05, 0.3], [-0.22, 0.36], [-0.32, 0.2], [-0.46, 0.22]]),
              held,
            }), stance === 'hang' || stance === 'dive' ? 0 : slope * 0.5, toLeft, 0.032);
          };
          const cheese = near(look, 46, 0.76);
          const wedge = (p: Pen) => {
            p.poly(cheese, [[-0.02, 0], [0.22, -0.03], [0.02, -0.15]], 0.02);
            p.disc(lerpColor(cheese, ink, 0.4), 0.07, -0.04, 0.02);
          };
          if (role === 'walk') {
            mouse(-0.12, 'walk', 0, downhill, own[0] < 0.5 ? [null, (p) => {
              p.box(paints[0], -0.08, 0.02, 0.18, 0.14, 0.03);
              p.arc(ink, 0.02, 0.01, 0.02, 0.05, Math.PI, TAU);
            }] : undefined);
            mouse(0.14, 'walk', 1, downhill, undefined, 0.29);
          } else if (role === 'wave' || role === 'balance') mouse(0, role, 0, own[1] < 0.5, role === 'balance' ? [null, (p) => {
            // A paper parasol
            p.line(ink, 0.02, [0, 0.06], [0.03, -0.3]);
            p.form(paints[1 % paints.length], (c) => {
              c.arc(0.03, -0.27, 0.24, Math.PI, 0);
              c.closePath();
            });
            for (const u of [-0.12, 0.03, 0.18]) p.curve(white, 0.018, [[0.03, -0.51], [mix(0.03, u, 0.75), -0.4], [u, -0.27]]);
          }] : undefined);
          else if (role === 'sit') {
            mouse(-0.11, 'sit', 0, false, [null, wedge]);
            mouse(0.13, 'sit', 1, true, undefined, 0.36);
          } else if (role === 'hang') {
            mouse(0, 'hang', 0, own[1] < 0.5);
            mouse(-0.24, 'stop', 1, false, undefined, 0.36);
          } else if (role === 'home') {
            for (const s of [-1, 1]) pen.disc(near(look, 6, 0.5), x + s * 0.1, y - 0.045, 0.03);
            pen.box(paints[wrap(k + 2, paints.length)], x - 0.14, y - 0.04, 0.28, 0.045, 0.012);
            mouse(0.3, 'wave', 0, true, undefined, 0.36);
          } else if (role === 'meet') {
            mouse(-0.14, 'stop', 0, false);
            mouse(0.14, 'stop', 1, true);
            for (const s of [-1, 0, 1]) pen.line(near(look, 6, 0.5), 0.015, [x + s * 0.04, y - 0.46], [x + s * 0.07, y - 0.53 - (s ? 0 : 0.02)]);
          } else if (role === 'cheese') {
            // The stall stands with one leg on each side of the rope
            const [sx, sy] = [x + 0.12, y - 0.02];
            mouse(-0.02, 'sell', 0, false);
            pen.box(lerpColor(near(look, 28, 0.5), ink, 0.1), sx - 0.17, sy - 0.17, 0.36, 0.05, 0.01);
            for (const lx of [-0.13, 0.13]) pen.line(ink, 0.018, [sx + lx, sy - 0.12], [sx + lx * 0.8, sy + 0.01]);
            pen.at(sx - 0.05, sy - 0.17, 0.6, wedge);
            pen.ball(cheese, sx + 0.12, sy - 0.2, 0.045, 0.035);
            for (const lx of [-0.18, 0.2]) pen.line(ink, 0.014, [sx + lx, sy - 0.16], [sx + lx, sy - 0.5]);
            for (let i = 0; i < 6; i++) pen.form(i % 2 ? white : near(look, 6, 0.5), (c) => {
              const ax = sx - 0.22 + i * 0.077;
              c.moveTo(ax, sy - 0.56);
              c.lineTo(ax + 0.077, sy - 0.56);
              c.lineTo(ax + 0.077, sy - 0.48);
              c.arc(ax + 0.0385, sy - 0.48, 0.0385, 0, Math.PI);
              c.closePath();
            }, 0.008);
            mouse(0.46, 'walk', 1, true, undefined, 0.32);
          } else if (role === 'pram') {
            const dir = downhill ? -1 : 1;
            mouse(-dir * 0.12, 'push', 0, dir < 0);
            pen.at(x + dir * 0.13, at(t + (dir * 0.13) / SPAN)[1] - 0.05, 0.2, (p) => {
              const cloth = paints[wrap(row + col, paints.length)];
              p.line(ink, 0.06, [-0.7, -0.62], [-0.4, -0.3]);
              p.form(cloth, (c) => {
                c.moveTo(-0.5, -0.5);
                c.lineTo(0.55, -0.5);
                c.bezierCurveTo(0.5, 0, -0.4, 0, -0.5, -0.5);
              });
              p.at(-0.06, -0.62, 0.21, (h) => mouseHead(h, furs[1], 'laugh'), 0, false, 0.14);
              p.form(lerpColor(cloth, ink, 0.2), (c) => {
                c.moveTo(0.06, -0.5);
                c.arc(0.06, -0.5, 0.52, -Math.PI / 2, 0);
                c.closePath();
              });
              for (const wx of [-0.28, 0.32]) {
                p.ball(white, wx, 0.06, 0.18);
                p.disc(ink, wx, 0.06, 0.05);
              }
            }, slope, dir < 0, 0.06);
            for (const j of [0, 1, 2]) pen.line(withAlpha(cord, 0.7), 0.011, [x - dir * (0.3 + j * 0.02), y - 0.3 + j * 0.07], [x - dir * (0.42 + j * 0.03), y - 0.32 + j * 0.07]);
          } else if (role === 'bungee') {
            const drop = 0.72;
            pen.stroke(near(look, 6, 0.5), 0.014, (c) => {
              c.moveTo(x, y);
              for (let i = 1; i <= 14; i++) c.lineTo(x + (i % 2 ? 0.022 : -0.022) * (i < 14 ? 1 : 0), y + (drop - 0.33) * (i / 14));
            });
            mouse(0, 'dive', 0, false, undefined, 0.38, drop);
            mouse(-0.2, 'stop', 1, false, undefined, 0.34);
          } else {
            pen.at(x + 0.02, y - 0.24, 0.3, (p) => swallow(p, lerpColor(near(look, 225, 0.3), ink, night ? 0 : 0.2), white, near(look, 10, 0.5)), 0.2, own[1] < 0.5, 0.035);
            for (let i = 0; i < 5; i++) {
              const angleOf = -2.6 + i * 0.52;
              pen.line(near(look, 45, 0.76), 0.016, polar(0.3, angleOf, x, y - 0.18), polar(0.37, angleOf, x, y - 0.18));
            }
          }
        }
      }
    }
    ctx.restore();
  },
};
