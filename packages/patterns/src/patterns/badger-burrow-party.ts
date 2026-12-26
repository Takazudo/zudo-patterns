import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tunnelSize', label: 'Tunnel Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'party', label: 'Party (tidy to festive)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'guests', label: 'Guests on the Way', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

const POSES = {
  dance: { hip: [0, -0.42], neck: [0.02, -0.74], hands: [[-0.22, -0.98], [0.24, -0.96]], feet: [[-0.14, 0], [0.12, -0.05]], arms: [1, -1], mood: 'laugh' },
  toast: { hip: [0, -0.44], neck: [0, -0.76], hands: [[-0.14, -0.44], [0.24, -0.92]], feet: [[-0.08, 0], [0.08, 0]], arms: [1, -1], mood: 'smile' },
  carry: { hip: [0, -0.44], neck: [0.02, -0.76], hands: [[0.26, -0.56], [0.28, -0.54]], feet: [[-0.13, 0], [0.13, 0]], mood: 'smile' },
  play: { hip: [0, -0.44], neck: [-0.02, -0.76], hands: [[0.2, -0.72], [0.12, -0.5]], feet: [[-0.09, 0], [0.09, 0]], mood: 'laugh' },
  push: { hip: [-0.12, -0.42], neck: [0.06, -0.68], hands: [[0.3, -0.6], [0.3, -0.48]], feet: [[-0.36, 0], [-0.1, 0]], mood: 'puff' },
  dig: { hip: [-0.04, -0.42], neck: [0.08, -0.72], hands: [[0.2, -0.44], [0.26, -0.58]], feet: [[-0.16, 0], [0.12, 0]], mood: 'smile' },
  shy: { hip: [0, -0.45], neck: [0, -0.77], hands: [[0.06, -0.54], [0.1, -0.52]], feet: [[-0.05, 0], [0.05, 0]], mood: 'smile' },
  cross: { hip: [0, -0.45], neck: [0, -0.77], hands: [[0.12, -0.58], [0.06, -0.62]], feet: [[-0.08, 0], [0.08, 0]], mood: 'puff' },
} satisfies Record<string, Pose>;

type Kind = 'badger' | 'fox' | 'rabbit' | 'mole' | 'mouse' | 'hedgehog';

/** Heads with a radius of one, looking to the right */
function beastHead(pen: Pen, kind: Kind, fur: string, mood: Mood) {
  const { look } = pen;
  const white = lerpColor(look.pale, '#ffffff', 0.4);
  if (kind === 'mouse') {
    mouseHead(pen, fur, mood);
    return;
  }
  const eyes = (x: number, y: number, color: string) => {
    if (mood === 'laugh' || mood === 'sleep') pen.arc(color, 0.12, x, y + (mood === 'laugh' ? 0.06 : -0.06), 0.17, mood === 'laugh' ? Math.PI + 0.1 : 0.1, mood === 'laugh' ? TAU - 0.1 : Math.PI - 0.1);
    else pen.disc(color, x, y, 0.13, 0.16);
  };
  if (kind === 'badger') {
    for (const [x, y] of [[-0.62, -0.72], [0.2, -0.92]] as const) {
      pen.ball(look.ink, x, y, 0.33);
      pen.disc(white, x, y - 0.06, 0.17);
    }
    const skull: Dot[] = [[-1, 0.1], [-0.8, -0.66], [0, -0.92], [0.7, -0.52], [1.5, 0.2], [1.62, 0.52], [1.2, 0.72], [0.2, 0.84], [-0.7, 0.74]];
    pen.blob(white, skull);
    // The bold stripe over the eye
    pen.clip((c) => traceSmooth(c, skull), () => pen.blob(look.ink, [[-1.1, -0.44], [-0.4, -0.5], [0.4, -0.42], [1.34, 0.28], [1.1, 0.42], [0.3, 0.2], [-0.5, 0.26], [-1.1, 0.24]], 0));
    eyes(0.36, -0.1, white);
    pen.disc(look.ink, 1.54, 0.38, 0.23, 0.2);
    pen.curve(look.ink, 0.09, [[1.3, 0.62], [1.0, 0.66], [0.78, 0.5]]);
  } else if (kind === 'fox') {
    for (const [x, y] of [[-0.6, -0.6], [0.24, -0.78]] as const) {
      pen.poly(fur, [[x - 0.36, y + 0.14], [x - 0.06, y - 0.78], [x + 0.36, y]]);
      pen.facet(look.ink, [x - 0.13, y - 0.5], [x - 0.06, y - 0.78], [x + 0.1, y - 0.46]);
    }
    pen.blob(fur, [[-1, 0.1], [-0.76, -0.66], [0.1, -0.86], [0.76, -0.36], [1.75, 0.3], [1.6, 0.5], [0.7, 0.7], [-0.4, 0.82]]);
    pen.blob(white, [[-0.7, 0.6], [-0.2, 0.2], [0.5, 0.26], [1.6, 0.4], [0.7, 0.7], [-0.3, 0.84]], 0);
    eyes(0.46, -0.12, look.ink);
    pen.disc(look.ink, 1.74, 0.32, 0.18, 0.15);
  } else if (kind === 'rabbit') {
    for (const [x, a] of [[-0.42, -0.36], [0.08, -0.06]] as const) pen.at(x, -0.7, 1, (p) => {
      p.ball(fur, 0, -0.75, 0.27, 0.85);
      p.disc(lerpColor(fur, near(look, 355, 0.7), 0.5), 0.02, -0.72, 0.13, 0.6);
    }, a);
    pen.blob(fur, [[-0.95, 0.1], [-0.7, -0.7], [0.1, -0.86], [0.8, -0.4], [1.12, 0.2], [0.8, 0.72], [0, 0.86], [-0.7, 0.7]]);
    eyes(0.44, -0.12, look.ink);
    pen.disc(near(look, 355, 0.55), 1.06, 0.14, 0.14, 0.1);
    pen.box(white, 0.78, 0.5, 0.24, 0.24, 0.04, 0.06);
    pen.disc(lerpColor(fur, near(look, 355, 0.6), 0.45), 0.36, 0.34, 0.2, 0.14);
  } else if (kind === 'mole') {
    pen.blob(fur, [[-1, 0.1], [-0.7, -0.78], [0.2, -0.86], [0.9, -0.24], [1.45, 0.2], [1.3, 0.5], [0.5, 0.8], [-0.6, 0.76]]);
    const pink = near(look, 355, 0.68);
    pen.ball(pink, 1.42, 0.26, 0.28, 0.24);
    for (const x of [0.28, 0.84]) pen.stroke(distinct(fur, [near(look, 45, 0.7), look.pale], 90), 0.12, (c) => c.arc(x, -0.1, 0.24, 0, TAU));
    pen.line(distinct(fur, [near(look, 45, 0.7), look.pale], 90), 0.1, [0.05, -0.12], [-0.6, -0.2]);
    pen.arc(distinct(fur, [look.pale, look.ink], 90), 0.1, 0.8, 0.86, 0.24, Math.PI + 0.4, TAU - 0.4);
  } else {
    pen.form(fur, (c) => {
      for (let i = 0; i <= 18; i++) c.lineTo(...polar(i % 2 ? 1.34 : 1.02, Math.PI * (0.62 + i * 0.062), -0.1, 0));
      c.closePath();
    });
    const face = near(look, 34, 0.84);
    pen.blob(face, [[-0.3, -0.5], [0.5, -0.56], [1.5, 0.2], [1.3, 0.5], [0.4, 0.8], [-0.4, 0.66], [-0.5, 0]]);
    eyes(0.5, -0.06, look.ink);
    pen.disc(look.ink, 1.46, 0.28, 0.18);
    pen.curve(look.ink, 0.08, [[1.1, 0.5], [0.86, 0.56], [0.7, 0.42]]);
  }
}

const SCENES = ['cake', 'band', 'bedroom', 'fox', 'dance', 'kitchen', 'mole', 'lamps', 'gifts'] as const;
type Scene = (typeof SCENES)[number];
/** Size of a cell of the maze */
const CELL: Dot = [0.64, 0.5];
/** From one meadow to the next one */
const PERIOD = 9;

// scheme-mode: semantic — earth in layers toned from the palette, foregrounds for rooms, garlands and clothes
export const badgerBurrowParty: PatternGenerator = {
  name: 'badger-burrow-party',
  displayName: 'Badger Burrow Party',
  description:
    'Under the hill the badgers give a party, and the way in is a real maze: a guest has come out in the wrong bedroom, a cake is stuck in the tunnel, the mole complains about the noise, a fox was invited to be polite, and somebody is already digging a second exit.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tunnelSize = getParam(options, paramDefs, 'tunnelSize');
    const party = getParam(options, paramDefs, 'party');
    const guests = getParam(options, paramDefs, 'guests');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.345, 120);
    const seed = rolls(forkRand(rand), 9);
    const wayAt = forkPlaces(rand);
    const roomAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const earthAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * CELL[0], -1.02 + (seed[1] - 0.5) * 0.16];
    const white = lerpColor(pale, '#ffffff', 0.4);
    const paints = single ? [0.42, 0.72, 0.28].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, night ? 0.62 : 0.5));
    const softs = single ? [0.94, 0.84].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, 0.84));
    const soil = single ? brights[0] : near(look, 22, 0.36);
    const earth = [0.4, 0.33, 0.27, 0.36].map((level) => toned(look, soil, level - (night ? 0.08 : 0)));
    const floor = night ? lerpColor(toned(look, soil, 0.42), near(look, 40, 0.5), 0.3) : lerpColor(single ? toned(look, brights[0], 0.88) : near(look, 38, 0.8), pale, 0.25);
    const rim = toned(look, soil, night ? 0.1 : 0.16);
    const lamp = single ? toned(look, brights[0], 0.96) : near(look, 46, 0.86);
    const grass = single ? toned(look, brights[0], 0.5) : near(look, 130, night ? 0.36 : 0.46);
    const sky = lerpColor(toned(look, near(look, 225, 0.3), 0.24), ink, 0.1);
    const wood = single ? toned(look, brights[0], 0.4) : near(look, 26, 0.42);
    const fox = single ? toned(look, brights[0], 0.66) : near(look, 20, 0.6);
    const grey = lerpColor(ink, pale, 0.52);
    const furs: Record<Kind, string> = { badger: lerpColor(ink, pale, 0.42), fox, rabbit: lerpColor(near(look, 32, 0.7), pale, 0.4), mole: lerpColor(ink, pale, 0.24), mouse: grey, hedgehog: near(look, 24, 0.34) };
    const sceneShift = Math.floor(seed[2] * SCENES.length);
    const order = pick([1, 2, 4, 5, 7], seed[3]);
    // The same scene comes back four places further in the next row of rooms
    const stride = order * (seed[4] < 0.5 ? 2 : 7);

    // The last row of each period is the sky and the first one the hill, the maze lies below
    const depth = (row: number) => wrap(row, PERIOD);
    const at = (row: number, col: number): Dot => [offX + col * CELL[0], offY + row * CELL[1]];
    const rows = [Math.floor((-halfY - offY) / CELL[1]) - 2, Math.ceil((halfY - offY) / CELL[1]) + 2] as const;
    const cols = [Math.floor((-halfX - offX) / CELL[0]) - 2, Math.ceil((halfX - offX) / CELL[0]) + 2] as const;
    const isEarth = (row: number) => depth(row) >= 1 && depth(row) <= PERIOD - 2;
    // Every second row has rooms, each two cells to the side
    const roomHere = (row: number, col: number) => isEarth(row) && depth(row) % 2 === 1 && wrap(col + (depth(row) % 4 === 1 ? 0 : 1) + Math.floor(seed[5] * 2), 2) === 0;

    // ── Earth in layers
    const wavy = (y: number, k: number) => (x: number) => y + Math.sin(x * 1.7 + k * 1.3 + seed[6] * TAU) * 0.07 + Math.sin(x * 4.1 + k) * 0.02;
    const left = Math.floor((-halfX - 0.2) / 0.12) * 0.12;
    const below = (color: string, crest: (x: number) => number, down: number) => pen.form(color, (c) => {
      for (let x = left; x < halfX + 0.3; x += 0.12) c.lineTo(x, crest(x));
      c.lineTo(halfX + 0.3, down);
      c.lineTo(left, down);
      c.closePath();
    }, 0);
    pen.flat(earth[0], -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let row = rows[0]; row <= rows[1]; row++) if (isEarth(row)) below(earth[wrap(Math.floor(depth(row) * 0.7), earth.length)], wavy(at(row, 0)[1] - CELL[1] * 0.5, depth(row)), halfY + 1);
    for (let row = rows[0]; row <= rows[1]; row++) if (isEarth(row)) for (let col = cols[0] * 2; col <= cols[1] * 2; col++) {
      const own = rolls(earthAt(row, col), 5);
      const [x, y] = [offX + (col + own[0]) * CELL[0] * 0.5, at(row, 0)[1] + (own[1] - 0.5) * CELL[1]];
      const tone = lerpColor(earth[1], pale, 0.2 + own[2] * 0.12);
      if (own[3] < 0.35) pen.ball(tone, x, y, 0.03 + own[4] * 0.03, 0.022 + own[4] * 0.02, own[2] * 3, 0.006);
      else if (own[3] < 0.6) pen.disc(deep(look, earth[2], 0.3), x, y, 0.02, 0.014);
      else if (own[3] < 0.68) pen.curve(lerpColor(earth[1], pale, 0.34), 0.012, [[x, y - 0.1], [x + 0.03, y - 0.03], [x - 0.02, y + 0.04], [x + 0.04, y + 0.12]]);
    }

    // ── The maze. From every cell one way leads up or to the right, so that all are joined and there is only one way.
    const wide = 0.118 * tunnelSize;
    const ways: Dot[][] = [];
    const curls: { row: number; col: number; flat: boolean }[] = [];
    for (let row = rows[0]; row <= rows[1]; row++) if (isEarth(row)) for (let col = cols[0]; col <= cols[1]; col++) {
      const own = rolls(wayAt(row, col), 4);
      const [x, y] = at(row, col);
      const top = depth(row) === 1;
      const flat = top || own[0] < 0.52;
      const bend = (own[1] - 0.5) * 0.12;
      const [bx, by] = flat ? at(row, col + 1) : at(row - 1, col);
      ways.push([[x, y], flat ? [(x + bx) / 2, (y + by) / 2 + bend] : [(x + bx) / 2 + bend, (y + by) / 2], [bx, by]]);
      curls.push({ row, col, flat });
      // Doors to the meadow
      if (top && own[2] < 0.24) ways.push([[x, y], [x + bend * 2, y - 0.2], [x + bend, y - CELL[1] * 0.72]]);
    }
    const dig = (color: string, w: number, room: number) => {
      pen.stroke(color, w * 2, (c) => {
        for (const way of ways) traceSmooth(c, way, false);
      });
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let row = rows[0]; row <= rows[1]; row++) for (let col = cols[0]; col <= cols[1]; col++) if (roomHere(row, col)) {
        const [x, y] = at(row, col);
        c0(x, y, room);
      }
      ctx.fill();
    };
    const [rx, ry] = [0.4 * tunnelSize, 0.27 * tunnelSize];
    const c0 = (x: number, y: number, more: number) => {
      ctx.moveTo(x + rx + more, y);
      ctx.ellipse(x, y, rx + more, ry + more, 0, 0, TAU);
    };
    dig(rim, wide + 0.028, 0.03);
    dig(floor, wide, 0);
    if (wide * unit > 14) pen.stroke(lerpColor(floor, soil, 0.22), 0.012, (c) => {
      for (const way of ways) if (Math.abs(way[2][0] - way[0][0]) > 0.4) traceSmooth(c, way.map(([x, y]): Dot => [x, y + wide * 0.72]), false);
    });

    // ── The meadow with moon, grass and gates
    for (let row = rows[0]; row <= rows[1]; row++) if (depth(row) === 0) {
      const y = at(row, 0)[1];
      const hill = wavy(y + 0.12, 9);
      const up = y - CELL[1] * 1.5;
      if (up > halfY || y + 0.4 < -halfY) continue;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(left, up);
      ctx.lineTo(halfX + 0.3, up);
      for (let x = Math.ceil((halfX + 0.3) / 0.12) * 0.12; x >= left - 0.12; x -= 0.12) ctx.lineTo(x, hill(x));
      ctx.closePath();
      ctx.clip();
      pen.flat(sky, -halfX - 1, up - 0.1, halfX * 2 + 2, 1.3);
      for (let i = Math.floor((-halfX - offX) / 0.35); i * 0.35 + offX < halfX; i++) {
        const own = rolls(earthAt(row, i, 1), 3);
        pen.disc(lamp, offX + (i + own[0]) * 0.35, up + 0.05 + own[1] * 0.6, 0.007 + own[2] * 0.008);
      }
      const moonGap = 3.6;
      for (let i = Math.floor((-halfX - offX) / moonGap) - 1; i * moonGap + offX < halfX + 1; i++) {
        const mx = (i + 0.5 + (seed[7] - 0.5) * 0.5) * moonGap + offX;
        pen.disc(withAlpha(lamp, 0.2), mx, up + 0.46, 0.26);
        pen.disc(lerpColor(lamp, white, 0.5), mx, up + 0.46, 0.17);
      }
      ctx.restore();
      pen.stroke(grass, 0.055, (c) => {
        for (let x = left; x < halfX + 0.3; x += 0.12) c.lineTo(x, hill(x));
      });
      pen.stroke(grass, 0.016, (c) => {
        for (let i = Math.floor(left / 0.035); i * 0.035 < halfX + 0.2; i++) {
          const x = i * 0.035;
          c.moveTo(x, hill(x));
          c.lineTo(x + Math.sin(i * 2.7) * 0.03, hill(x) - 0.05 - (Math.sin(i * 1.9) + 1) * 0.022);
        }
      });
    }

    const beast = (kind: Kind, x: number, y: number, size: number, pose: Pose, k: number, mirror = false, extra: Extras = {}) => {
      const fur = furs[kind];
      const [r1, r2, r3, r4] = rolls(crowdAt(Math.round((y - offY) / CELL[1]), Math.round((x - offX) / CELL[0]), k), 4);
      const top = distinct(fur, [pick(paints, r1), white], 80);
      const low = distinct(top, [pick(paints, r2), ...paints, white], 80);
      const wear = beastWear(look, fur, top, low, distinct(top, [pick(softs, r3), white, ink], 90), Math.floor(r4 * 5), r4 < 0.4 ? 'skirt' : 'shorts');
      pen.at(x, y, size, (p) => {
        p.disc(withAlpha(ink, 0.22), 0, 0, 0.2, 0.04);
        drawPerson(p, wear, pose, {
          skullSize: kind === 'mouse' ? 0.13 : 0.155,
          ...extra,
          back: (b) => {
            if (kind === 'fox') b.limb(fur, [[-0.04, 0.32], [-0.26, 0.4], [-0.34, 0.22], [-0.28, 0.08]], [0.03, 0.08, 0.085, 0.02]);
            else if (kind === 'mouse') b.limb(near(look, 355, 0.62), [[-0.03, 0.32], [-0.2, 0.4], [-0.32, 0.3]], [0.016, 0.014, 0.008]);
            else b.limb(kind === 'rabbit' ? white : fur, [[-0.05, 0.31], [-0.13, 0.3]], [0.05, 0.045]);
            extra.back?.(b);
          },
          skull: (h) => {
            beastHead(h, kind, fur, pose.mood ?? 'smile');
            if (party > 0.45 && kind !== 'mole') {
              // Paper hats
              const paper = distinct(ink, [pick(softs, r2), white], 60);
              h.poly(paper, [[-0.62, -0.78], [0.42, -0.98], [-0.3, -1.95]]);
              h.ball(pick(paints, r3), -0.3, -1.95, 0.17);
            }
          },
        });
      }, 0, mirror, 0.028);
    };
    const mug = (h: Pen) => {
      h.box(lamp, -0.035, -0.11, 0.08, 0.1, 0.012);
      h.ball(white, 0.005, -0.12, 0.05, 0.022, 0, 0.01);
    };
    const gift = (x: number, y: number, s: number, k: number) => {
      const paint = paints[wrap(k, paints.length)];
      const tie = distinct(paint, [softs[wrap(k + 1, softs.length)], white], 80);
      pen.box(paint, x - s / 2, y - s, s, s, 0.008);
      pen.flat(tie, x - s * 0.1, y - s, s * 0.2, s);
      for (const side of [-1, 1]) pen.ball(tie, x + side * s * 0.16, y - s * 1.1, s * 0.17, s * 0.11, side * 0.5, 0.006);
    };
    const cake = (x: number, y: number, s: number, tiers: number) => {
      for (let k = 0; k < tiers; k++) {
        const w = s * (1 - k * 0.24);
        const top = y - (k + 1) * s * 0.36;
        pen.box(k % 2 ? softs[wrap(k, softs.length)] : near(look, 352, 0.72), x - w / 2, top, w, s * 0.38, 0.012);
        pen.stroke(white, s * 0.1, (c) => {
          const n = Math.max(3, Math.round(5 - k));
          for (let i = 0; i <= n; i++) {
            const px = x - w / 2 + (i / n) * w;
            if (i) c.quadraticCurveTo(px - w / n / 2, top + s * 0.18, px, top + s * 0.03);
            else c.moveTo(px, top + s * 0.03);
          }
        });
      }
      for (const k of [-1, 0, 1]) {
        const cx = x + k * s * 0.13;
        const top = y - tiers * s * 0.36;
        pen.line(paints[wrap(k + 1, paints.length)], s * 0.055, [cx, top], [cx, top - s * 0.17]);
        pen.ball(lamp, cx, top - s * 0.24, s * 0.035, s * 0.06, 0, 0.004);
      }
    };

    // ── The rooms
    const drawn: { row: number; col: number }[] = [];
    for (let row = rows[0]; row <= rows[1]; row++) for (let col = cols[0]; col <= cols[1]; col++) if (roomHere(row, col)) {
      const [x, y] = at(row, col);
      if (Math.abs(x) - 0.6 > halfX || Math.abs(y) - 0.5 > halfY) continue;
      drawn.push({ row, col });
    }
    for (const { row, col } of drawn) {
      const [x, y] = at(row, col);
      const own = rolls(roomAt(row, col), 8);
      const scene: Scene = SCENES[wrap(Math.floor(col / 2) * order + row * stride + sceneShift, SCENES.length)];
      const paper = softs[wrap(col + row * 2, softs.length)];
      const wall = night ? lerpColor(paper, floor, 0.55) : lerpColor(paper, white, 0.25);
      const ground = y + ry * 0.66;
      pen.clip((c) => c.ellipse(x, y, rx, ry, 0, 0, TAU), () => {
        pen.flat(wall, x - rx, y - ry, rx * 2, ry * 2);
        weave(pen, pick(['stripes', 'dots', 'diamonds', 'flowers', 'checks', 'leaves', 'zigzag', 'stars'] as const, own[0]), lerpColor(wall, night ? pale : soil, 0.17), lerpColor(wall, soil, 0.1), [x - rx, y - ry, x + rx, ground], 0.1);
        pen.disc(withAlpha(lamp, 0.4), x, y - ry * 0.5, 0.2, 0.18);
        pen.flat(lerpColor(wood, floor, 0.35), x - rx, ground - 0.02, rx * 2, ry);
        pen.flat(lerpColor(wood, floor, 0.1), x - rx, ground - 0.02, rx * 2, 0.012);
      });
      pen.stroke(rim, 0.014, (c) => {
        c.ellipse(x, y, rx, ry, 0, -Math.PI + 0.62, -0.62);
      });
      // Lamp and garland
      pen.line(ink, 0.008, [x, y - ry], [x, y - ry + 0.05]);
      pen.poly(paints[wrap(col + row, paints.length)], [[x - 0.05, y - ry + 0.085], [x - 0.02, y - ry + 0.045], [x + 0.02, y - ry + 0.045], [x + 0.05, y - ry + 0.085]]);
      pen.ball(lamp, x, y - ry + 0.09, 0.02, 0.016, 0, 0.005);
      if (own[1] < party + 0.05) for (let k = 0; k < 9; k++) if (k !== 4) {
        const t = (k - 4) / 4.5;
        const gx = x + t * rx * 0.84;
        const gy = y - ry * Math.sqrt(1 - (t * 0.84) ** 2) + 0.035 + Math.sin(((k % 4) / 4) * Math.PI) * 0.012;
        pen.poly(paints[wrap(k + col, paints.length)], [[gx - 0.026, gy], [gx + 0.026, gy], [gx, gy + 0.055]], 0.005);
      }
      const S = 0.31 * tunnelSize;
      if (scene === 'cake') {
        pen.box(wood, x - 0.13, ground - 0.09, 0.26, 0.022);
        for (const s of [-1, 1]) pen.line(wood, 0.018, [x + s * 0.1, ground - 0.07], [x + s * 0.1, ground + 0.02]);
        cake(x, ground - 0.09, 0.16, 2);
        beast('badger', x - 0.22, ground + 0.03, S, POSES.toast, 0, false, { held: [null, mug] });
        beast('badger', x + 0.22, ground + 0.03, S, POSES.dance, 1, true);
      } else if (scene === 'band') {
        beast('badger', x - 0.18, ground + 0.03, S, POSES.play, 0, false, { held: [null, (h) => {
          h.ball(wood, 0.02, 0.02, 0.09, 0.075);
          h.ball(wood, 0.0, -0.1, 0.06, 0.055);
          h.line(ink, 0.024, [0, 0.0], [0.04, -0.3]);
          h.line(white, 0.012, [-0.12, 0.06], [0.16, -0.04]);
        }] });
        beast('badger', x + 0.14, ground + 0.03, S, { ...POSES.play, hands: [[0.1, -0.5], [0.24, -0.56]] }, 1, false, { held: [null, (h) => {
          h.box(paints[0], -0.14, 0.02, 0.24, 0.17, 0.02);
          h.box(white, -0.14, 0.0, 0.24, 0.03, 0.01);
        }] });
        for (const [nx, ny] of [[0.0, -0.1], [0.27, -0.05]]) {
          pen.disc(ink, x + nx, y + ny, 0.017, 0.013);
          pen.line(ink, 0.008, [x + nx + 0.015, y + ny], [x + nx + 0.015, y + ny - 0.06], [x + nx + 0.035, y + ny - 0.045]);
        }
      } else if (scene === 'bedroom') {
        // Somebody sleeps, and a guest is wrong here
        pen.box(wood, x - 0.32, ground - 0.17, 0.022, 0.2, 0.01);
        pen.box(white, x - 0.3, ground - 0.09, 0.42, 0.06, 0.02);
        pen.at(x - 0.22, ground - 0.115, 0.052, (h) => beastHead(h, 'badger', furs.badger, 'sleep'), -0.2, false, 0.11);
        const quilt: Dot[] = [[x - 0.17, ground - 0.13], [x - 0.02, ground - 0.17], [x + 0.13, ground - 0.1], [x + 0.13, ground], [x - 0.17, ground]];
        const cover = paints[wrap(col + 1, paints.length)];
        pen.blob(cover, quilt);
        pen.clip((c) => traceSmooth(c, quilt), () => weave(pen, 'checks', distinct(cover, [white, ink], 80), white, [x - 0.2, ground - 0.2, x + 0.16, ground], 0.05));
        beast('rabbit', x + 0.24, ground + 0.04, S * 0.92, { ...POSES.shy, mood: 'open' }, 1, true);
      } else if (scene === 'fox') {
        beast('fox', x + 0.17, ground + 0.03, S * 1.08, POSES.shy, 0, true, { held: [null, (h) => {
          for (const k of [-1, 0, 1]) {
            h.line(grass, 0.016, [0, 0.03], [k * 0.05, -0.1]);
            h.ball(paints[wrap(k + 1, paints.length)], k * 0.055, -0.12, 0.034);
          }
        }] });
        beast('badger', x - 0.17, ground + 0.03, S, { ...POSES.toast, hands: [[0.14, -0.5], [0.28, -0.62]] }, 1);
      } else if (scene === 'dance') {
        beast('badger', x - 0.2, ground + 0.03, S, POSES.dance, 0);
        beast(own[3] < 0.5 ? 'hedgehog' : 'mouse', x + 0.04, ground + 0.045, S * 0.8, POSES.dance, 1, true);
        beast('badger', x + 0.25, ground + 0.03, S, POSES.dance, 2, true);
      } else if (scene === 'kitchen') {
        pen.box(lerpColor(ink, pale, 0.3), x + 0.06, ground - 0.15, 0.2, 0.17, 0.02);
        pen.ball(lamp, x + 0.16, ground - 0.05, 0.05, 0.04);
        pen.box(lerpColor(ink, pale, 0.5), x + 0.09, ground - 0.23, 0.14, 0.08, 0.015);
        for (const k of [0, 1]) pen.curve(white, 0.014, [[x + 0.13 + k * 0.05, ground - 0.25], [x + 0.11 + k * 0.06, ground - 0.29], [x + 0.14 + k * 0.05, ground - 0.33]]);
        beast('badger', x - 0.13, ground + 0.03, S, { ...POSES.toast, hands: [[-0.14, -0.44], [0.32, -0.74]] }, 0, false, { held: [null, (h) => h.line(wood, 0.026, [0, 0.03], [0.2, -0.02])] });
        beast('mouse', x - 0.28, ground + 0.02, S * 0.62, POSES.carry, 1, false);
      } else if (scene === 'mole') {
        beast('mole', x - 0.17, ground + 0.03, S * 0.95, POSES.cross, 0);
        beast('badger', x + 0.17, ground + 0.03, S, { ...POSES.shy, mood: 'open' }, 1, true);
        // An angry curl above the mole
        pen.curve(ink, 0.012, Array.from({ length: 22 }, (_, i) => polar(0.006 + i * 0.0016, i * 0.75, x - 0.02, y - ry * 0.5)));
      } else if (scene === 'lamps') {
        for (const s of [-1, 1]) pen.line(wood, 0.014, [x + s * 0.045 + 0.1, ground + 0.03], [x + 0.1 + s * 0.02, y - ry * 0.52]);
        for (const k of [0, 1, 2, 3, 4]) pen.line(wood, 0.011, [x + 0.06 + k * 0.004, ground - k * 0.06], [x + 0.14 - k * 0.004, ground - k * 0.06]);
        beast('badger', x + 0.06, ground - 0.1, S * 0.86, { ...POSES.toast, hands: [[0.12, -0.7], [0.16, -1.0]] }, 0);
        beast('badger', x - 0.22, ground + 0.03, S, POSES.carry, 1, false, { held: [null, (h) => {
          for (let k = 0; k < 4; k++) h.poly(paints[wrap(k, paints.length)], [[-0.08 + k * 0.07, 0.0], [-0.02 + k * 0.07, 0.0], [-0.05 + k * 0.07, 0.1]], 0.016);
        }] });
      } else {
        for (const [k, [dx, s]] of ([[-0.09, 0.12], [0.03, 0.09], [0.12, 0.12]] as const).entries()) gift(x + dx, ground + 0.02, s, k + col);
        gift(x - 0.02, ground - 0.09, 0.08, col + 4);
        beast('badger', x - 0.26, ground + 0.03, S, POSES.dance, 0);
        beast(own[3] < 0.5 ? 'hedgehog' : 'rabbit', x + 0.27, ground + 0.03, S * 0.85, POSES.carry, 1, true, { held: [null, (h) => h.box(paints[wrap(col, paints.length)], -0.05, -0.1, 0.14, 0.13, 0.01)] });
      }
    }

    // ── Guests, a cake and diggers in the tunnels
    const S2 = 0.215 * tunnelSize;
    for (const { row, col, flat } of curls) {
      const own = rolls(roomAt(row, col, 1), 7);
      if (own[0] > guests * 0.62) continue;
      const [x, y] = at(row, col);
      if (Math.abs(x) - 0.5 > halfX || Math.abs(y) - 0.4 > halfY) continue;
      const foot = wide * 0.72;
      // People need a level floor, so only cells without a room and level ways count
      const here = roomHere(row, col) ? null : ([x, y + foot] as Dot);
      if (!here) continue;
      const mirror = own[1] < 0.5;
      const kind = pick(['mouse', 'rabbit', 'hedgehog', 'badger', 'mouse', 'fox'] as const, own[2]);
      if (own[3] < 0.3 && flat && depth(row) % 2 === 0) {
        // The cake is stuck, one pulls and one pushes
        cake(x + CELL[0] * 0.5, y + foot + 0.04, wide * 1.7, 2);
        beast('badger', x + CELL[0] * 0.5 - 0.17, y + foot + 0.02, S2, POSES.push, 0);
      } else if (own[3] < 0.36) {
        beast('badger', here[0], here[1], S2, POSES.dig, 1, mirror, { held: [null, (h) => {
          h.limb(wood, [[-0.16, -0.12], [0.2, 0.22]], [0.016, 0.016]);
          h.poly(lerpColor(ink, pale, 0.6), [[0.13, 0.22], [0.25, 0.13], [0.38, 0.36], [0.25, 0.42]]);
        }] });
        for (const [dx, dy] of [[0.13, 0.0], [0.16, -0.03], [0.19, 0.0]]) pen.disc(earth[2], here[0] + (mirror ? -dx : dx), here[1] + dy, 0.02);
      } else if (own[3] < 0.7) beast(kind, here[0], here[1], S2, POSES.carry, 2, mirror, { held: [null, (h) => {
        h.box(paints[wrap(col + row, paints.length)], -0.07, -0.13, 0.19, 0.17, 0.01);
        h.line(white, 0.03, [0.025, -0.13], [0.025, 0.04]);
      }] });
      else beast(kind, here[0], here[1], S2, POSES.toast, 3, mirror, { held: [null, (h) => {
        // A small lantern
        h.line(ink, 0.016, [0, 0], [0.02, 0.06]);
        h.ball(lamp, 0.02, 0.12, 0.06, 0.07);
      }] });
    }
    // ── Late guests in the meadow
    for (let row = rows[0]; row <= rows[1]; row++) if (depth(row) === 0) for (let col = cols[0]; col <= cols[1]; col++) {
      const own = rolls(roomAt(row, col, 2), 4);
      const [x, y] = at(row, col);
      if (own[0] > guests * 0.5 || Math.abs(x) - 0.4 > halfX || Math.abs(y) - 0.5 > halfY) continue;
      const hy = wavy(y + 0.12, 9)(x) + 0.02;
      beast(pick(['rabbit', 'hedgehog', 'mouse', 'fox'] as const, own[1]), x, hy, S2 * 1.15, POSES.carry, 4, own[2] < 0.5, { held: [null, (h) => {
        h.box(paints[wrap(col, paints.length)], -0.07, -0.13, 0.19, 0.17, 0.01);
        h.line(white, 0.03, [0.025, -0.13], [0.025, 0.04]);
      }] });
    }
    ctx.restore();
  },
};
