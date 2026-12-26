import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'nutSize', label: 'Nut Size', min: 0.88, max: 1.12, step: 0.02, defaultValue: 1 },
  { type: 'slider', key: 'openings', label: 'Open Nuts', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'tenants', label: 'Tenants', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, inside?: () => void) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
    if (inside && !flatColor) {
      ctx.save();
      ctx.clip();
      inside();
      ctx.restore();
    }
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
    ctx.strokeStyle = this.flatColor ?? color;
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

// ── People, one unit tall, feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting */
  style: number;
  /** 0 none, 1 moustache, 2 full, 3 none but the mouth sits lower */
  beard: number;
  cut: 'trousers' | 'skirt' | 'dress' | 'coat' | 'jacket';
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The hand on the left (or behind), then the one on the right (or in front) */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** -1 looks left, 0 at us, 1 right */
  face: number;
  /** Seen from behind */
  back?: boolean;
  nod?: number;
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
}

const STAND: Pose = { hip: [0, -0.47], neck: [0, -0.79], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, arms: [1, -1], legs: [0, 0] };
const posed = (change: Partial<Pose>, base: Pose = STAND): Pose => ({ ...base, ...change });
type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm';

interface Extras {
  mood?: Mood;
  /** Another head than a human one, radius one */
  skull?: (pen: Pen) => void;
  /** Behind everything, standing at the hip */
  tail?: (pen: Pen) => void;
  /** Cloth on the body and the skirt */
  print?: (pen: Pen) => void;
  /** Cloth on the arms and on the legs */
  sleeves?: (pen: Pen) => void;
  trousers?: (pen: Pen) => void;
  /** Drawn on the head (radius one), on the chest, or in the hands; the pen stands at that place */
  hat?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Between the body and the arm in front */
  lap?: (pen: Pen) => void;
}

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs'>, face: number, back: boolean, mood: Mood, hat?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, style, beard, specs } = wear;
  const way = face < 0 ? -1 : 1;
  const sheen = light(look, hair, 0.22);
  if (style === 1) pen.ball(hair, -face * 0.5, -1.16, 0.46, 0.42);
  if (style === 3) for (const side of face ? [-way] : [-1, 1]) {
    pen.blob(hair, [[side * 0.8, -0.35], [side * 1.5, -0.45], [side * 1.72, 0.3], [side * 1.42, 0.95], [side * 1.05, 0.3]]);
    pen.ball(look.pale, side * 0.98, -0.16, 0.16, 0.2, 0, 0.05);
  }
  if (!back) {
    if (style === 2) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.06, 1.36], [0, 1.2], [-1.06, 1.36], [-1.18, 0.5], [-1.06, -0.6]]);
    if (style === 5) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.22, 0.2], [1.02, 0.72], [-1.02, 0.72], [-1.22, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, Math.cos(i * 0.4 + 2.72) * 0.94, -0.16 + Math.sin(i * 0.4 + 2.72) * 0.94, 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (!face || side !== way) pen.ball(skin, side * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 2 ? 1.36 : style === 5 ? 0.8 : style === 6 ? 0.5 : 0.62;
    if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    if (style !== 4) for (const x of [-0.45, 0, 0.45]) pen.curve(sheen, 0.06, [[x * 0.5, -0.8], [x * 1.3, -0.1], [x * 1.2, drop * 0.72]]);
    hat?.(pen);
    return;
  }
  const s = face * 0.3;
  if (style === 6) for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.4], [side * 1.12, 0], [side * 1.0, 0.36], [side * 0.8, 0.1]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.08);
    c.bezierCurveTo(-1.2, -1.38, 1.2, -1.38, 1.02, 0.08);
    if (style === 7) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.44);
      c.quadraticCurveTo(0, -0.34, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.08);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.5 + s, -0.56, -0.8 + s * 0.6, -0.24);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.08);
    }
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const rims = distinct(skin, [near(look, 44, 0.66), near(look, 5, 0.4), look.ink, look.pale], 70);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) {
      pen.form(withAlpha(near(look, 205, 0.4), 0.55), (c) => c.ellipse(x, eyeY + 0.02, 0.25, 0.25, 0, 0, TAU), 0.09, rims);
    }
  }
  if (specs) pen.line(rims, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open') pen.disc(line, s, y + 0.02, 0.15, 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, 0.09, [s - 0.16, y], [s + 0.16, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  hat?.(pen);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look } = pen;
  const { skin, top, low, trim, shoe, cut, cloth, wide, child } = wear;
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1] } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut === 'skirt' || cut === 'dress';
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036], pen.rim, extra.trousers && !bare ? () => extra.trousers?.(pen) : undefined);
    const [x, y] = foot;
    if (Math.abs(face) < 0.3) pen.ball(shoe, x + (i ? 0.012 : -0.012), y + 0.014, 0.048, 0.03);
    else pen.form(shoe, (c) => {
      const w = face < 0 ? -1 : 1;
      c.moveTo(x - w * 0.042, y - 0.01);
      c.lineTo(x + w * 0.02, y - 0.014);
      c.quadraticCurveTo(x + w * 0.095, y, x + w * 0.09, y + 0.035);
      c.lineTo(x - w * 0.042, y + 0.035);
      c.closePath();
    });
  };
  const arm = (i: 0 | 1) => {
    const start = on(0.14, (i ? 1 : -1) * 0.076 * slim);
    const joint = elbow(start, hands[i], 0.16, 0.16, arms[i]);
    const reach = Math.min(1, 0.318 / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
    const hand = between(start, hands[i], reach);
    pen.limb(face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top, [start, joint, between(joint, hand, 0.74)], [0.042, 0.035, 0.031], pen.rim, extra.sleeves && (() => extra.sleeves?.(pen)));
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  if (extra.tail) pen.at(hip[0], hip[1], 1, extra.tail);
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'jacket' ? 0.075 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : cut === 'jacket' ? 0.098 : 0.16;
  const sway = (feet[0][0] + feet[1][0]) / 2 - hip[0];
  const skirt = (c: Ctx, from: number) => {
    const y = hip[1] + hem;
    c.moveTo(...on(from, -w1 * 0.95));
    c.quadraticCurveTo(hip[0] - 0.085 * wide, hip[1] + 0.02, hip[0] - flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + sway * 0.6, y + 0.04, hip[0] + flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + 0.085 * wide, hip[1] + 0.02, ...on(from, w1 * 0.95));
    c.closePath();
  };
  const shoulders = (c: Ctx) => {
    c.moveTo(...on(0.06, -w0));
    c.quadraticCurveTo(...on(-0.02, -w0 * 0.9), ...on(-0.03, -0.026));
    c.lineTo(...on(-0.03, 0.026));
    c.quadraticCurveTo(...on(-0.02, w0 * 0.9), ...on(0.06, w0));
  };
  const trunk = (c: Ctx) => {
    shoulders(c);
    if (hem && cut !== 'skirt') {
      const [y, mid] = [hip[1] + hem, hip[0] + sway * 0.6];
      c.quadraticCurveTo(...on(0.5, w0 * 1.02), ...on(0.74, w1 * 0.94));
      c.quadraticCurveTo(hip[0] + 0.088 * wide, hip[1] + 0.03, mid + flare * wide, y);
      c.quadraticCurveTo(mid, y + 0.04, mid - flare * wide, y);
      c.quadraticCurveTo(hip[0] - 0.088 * wide, hip[1] + 0.03, ...on(0.74, -w1 * 0.94));
    } else {
      c.quadraticCurveTo(...on(0.5, w0 * 1.04), ...on(1.04, w1 * 1.04));
      c.quadraticCurveTo(...on(1.1, 0), ...on(1.04, -w1 * 1.04));
    }
    c.quadraticCurveTo(...on(0.5, -w0 * 1.02), ...on(0.06, -w0));
    c.closePath();
  };
  pen.form(top, trunk);
  if (extra.print) pen.clip(trunk, () => extra.print?.(pen));
  else if (pen.pixel > 45) pen.clip(trunk, () => {
    if (cloth === 1) for (const t of [0.2, 0.44, 0.68, 0.92]) pen.line(trim, 0.026, on(t, -0.13), on(t, 0.13));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...on(0.12 + Math.floor(i / 3) * 0.21, ((i % 3) - 1) * 0.055 + (Math.floor(i / 3) % 2) * 0.026), 0.012);
    if (cloth === 3 && !back) pen.facet(trim, on(0, -0.045 + face * 0.02), on(0, 0.045 + face * 0.02), on(0.6, face * 0.03));
    if (cloth === 4) pen.facet(trim, on(0.32, -0.13), on(0.32, 0.13), on(0.56, 0.13), on(0.56, -0.13));
  });
  if (cut === 'skirt') pen.form(low, (c) => skirt(c, 0.78));
  if (cut === 'dress') pen.clip(trunk, () => pen.curve(trim, 0.024, [[hip[0] - flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035], [hip[0] + sway * 0.6, hip[1] + hem - 0.012], [hip[0] + flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035]]));
  if (cut === 'coat') {
    pen.line(deep(look, top, 0.45), 0.012, on(0.7, 0), [hip[0] + sway * 0.6, hip[1] + hem + 0.015]);
    pen.line(trim, 0.024, on(0.86, -w1), on(0.86, w1));
  }
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, lean);
  extra.lap?.(pen);
  pen.limb(skin, [on(0.04, 0), [neck[0] + Math.sin(lean) * 0.03, neck[1] - 0.04]], [0.028, 0.027], 0);
  const size = child ? 0.128 : 0.1;
  const tilt = lean * 0.6 + nod;
  const crown = (): void => pen.at(neck[0] + Math.sin(tilt) * size * 1.15 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.15, size, (head) => {
    if (extra.skull) {
      extra.skull(head);
      extra.hat?.(head);
    } else drawHead(head, child && wear.style === 6 ? { ...wear, style: 0 } : wear, face, back, extra.mood ?? 'smile', extra.hat);
  }, tilt, false, Math.max(0.1, pen.rim / size));
  crown();
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

// ── Cloth ─────────
type Area = readonly [number, number, number, number];

/** Fills an area with one of sixteen prints. Call it inside a clip. */
function fabric(pen: Pen, kind: number, [x0, y0, x1, y1]: Area, base: string, a: string, b: string, size: number) {
  const { ctx } = pen;
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const s = Math.max(size, 5 / pen.pixel);
  const [c0, c1, r0, r1] = [Math.floor(x0 / s), Math.ceil(x1 / s), Math.floor(y0 / s), Math.ceil(y1 / s)];
  const cells = (color: string, step: number, trace: (ctx: Ctx, x: number, y: number, c: number, r: number) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let r = Math.floor(r0 / step) * step; r <= r1; r += step) for (let c = Math.floor(c0 / step) * step; c <= c1; c += step) trace(ctx, c * s, r * s, c, r);
    ctx.fill();
  };
  const across = (color: string, width: number, at: number, upright: boolean) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    if (upright) for (let c = c0 - 1; c <= c1; c++) ctx.rect((c + at) * s, y0, width * s, y1 - y0);
    else for (let r = r0 - 1; r <= r1; r++) ctx.rect(x0, (r + at) * s, x1 - x0, width * s);
    ctx.fill();
  };
  const dot = (color: string, radius: number, dx = 0.5, dy = 0.5) => cells(color, 1, (c, x, y, i, j) => {
    const cx = x + (dx + (wrap(j, 2) ? 0.5 : 0)) * s;
    c.moveTo(cx + radius * s, y + dy * s);
    c.arc(cx, y + dy * s, radius * s, 0, TAU);
    void i;
  });
  const path = (color: string, width: number, trace: (c: Ctx, r: number) => void) => pen.stroke(color, width * s, (c) => {
    for (let r = r0 - 1; r <= r1; r++) trace(c, r);
  });
  if (kind === 0) { // Window panes
    across(a, 0.16, 0.4, true);
    across(a, 0.16, 0.4, false);
  } else if (kind === 1) { // Broad stripes
    across(a, 0.46, 0, true);
    across(b, 0.12, 0.66, true);
  } else if (kind === 2) { // Slanted stripes
    const run = Math.ceil((y1 - y0) / s) + 1;
    ctx.fillStyle = a;
    ctx.beginPath();
    for (let c = c0 - run; c <= c1; c++) {
      ctx.moveTo(c * s, y1);
      ctx.lineTo((c + 0.5) * s, y1);
      ctx.lineTo((c + 0.5) * s + (y1 - y0), y0);
      ctx.lineTo(c * s + (y1 - y0), y0);
      ctx.closePath();
    }
    ctx.fill();
  } else if (kind === 3) dot(a, 0.27);
  else if (kind === 4) cells(a, 1, (c, x, y) => { // Dog's tooth
    c.rect(x, y, s * 0.5, s * 0.5);
    c.moveTo(x + s * 0.5, y);
    c.lineTo(x + s, y - s * 0.5);
    c.lineTo(x + s, y - s * 0.25);
    c.lineTo(x + s * 0.5, y + s * 0.25);
    c.closePath();
    c.moveTo(x, y + s * 0.5);
    c.lineTo(x - s * 0.5, y + s);
    c.lineTo(x - s * 0.25, y + s);
    c.lineTo(x + s * 0.25, y + s * 0.5);
    c.closePath();
  });
  else if (kind === 5) { // Diamonds with a thread
    cells(a, 1, (c, x, y, i, j) => {
      if (wrap(i + j, 2)) return;
      c.moveTo(x + s * 0.5, y - s * 0.5);
      c.lineTo(x + s, y + s * 0.5);
      c.lineTo(x + s * 0.5, y + s * 1.5);
      c.lineTo(x, y + s * 0.5);
      c.closePath();
    });
    dot(b, 0.1);
  } else if (kind === 6) path(a, 0.3, (c, r) => { // Waves
    c.moveTo((c0 - 1) * s, (r + 0.5) * s);
    for (let i = c0 - 1; i <= c1; i++) c.quadraticCurveTo((i + 0.5) * s, (r + (wrap(i, 2) ? 0 : 1)) * s, (i + 1) * s, (r + 0.5) * s);
  });
  else if (kind === 7) { // Rings
    dot(a, 0.44);
    dot(base, 0.3);
    dot(b, 0.17);
  } else if (kind === 8) cells(a, 1, (c, x, y, i, j) => {
    if (wrap(i + j, 2)) c.rect(x, y, s, s);
  });
  else if (kind === 9) path(a, 0.28, (c, r) => { // Zigzag
    c.moveTo((c0 - 1) * s, (r + (wrap(c0 - 1, 2) ? 0.8 : 0.2)) * s);
    for (let i = c0; i <= c1 + 1; i++) c.lineTo(i * s, (r + (wrap(i, 2) ? 0.8 : 0.2)) * s);
  });
  else if (kind === 10) { // Flowers
    for (let k = 0; k < 5; k++) dot(a, 0.17, 0.5 + Math.cos(k * 1.257) * 0.23, 0.5 + Math.sin(k * 1.257) * 0.23);
    dot(b, 0.13);
  } else if (kind === 11) across(a, 0.12, 0.44, true);
  else if (kind === 12) { // Tartan
    across(withAlpha(a, 0.7), 0.42, 0, true);
    across(withAlpha(a, 0.7), 0.42, 0, false);
    across(b, 0.07, 0.68, true);
    across(b, 0.07, 0.68, false);
  } else if (kind === 13) cells(a, 1, (c, x, y, i, j) => { // Leaves
    const way = wrap(i + j, 2) ? 1 : -1;
    const [cx, cy] = [x + s * 0.5, y + s * 0.5];
    c.moveTo(cx - way * s * 0.36, cy + s * 0.36);
    c.quadraticCurveTo(cx - way * s * 0.36, cy - s * 0.3, cx + way * s * 0.36, cy - s * 0.36);
    c.quadraticCurveTo(cx + way * s * 0.36, cy + s * 0.3, cx - way * s * 0.36, cy + s * 0.36);
  });
  else if (kind === 14) { // Scales
    path(a, 0.16, (c, r) => {
      const off = wrap(r, 2) ? 0.5 : 0;
      for (let i = c0 - 1; i <= c1; i++) {
        c.moveTo((i + off) * s, r * s);
        c.arc((i + 0.5 + off) * s, r * s, s * 0.5, Math.PI, 0, true);
      }
    });
    dot(b, 0.12, 0.5, 0.16);
  } else { // Triangles
    cells(a, 1, (c, x, y, i, j) => {
      const way = wrap(j, 2) ? 0.5 : 0;
      c.moveTo(x + s * way, y + s * 0.92);
      c.lineTo(x + s * (way + 0.5), y + s * 0.08);
      c.lineTo(x + s * (way + 1), y + s * 0.92);
      c.closePath();
      void i;
    });
    dot(b, 0.1, 0.5, 0.68);
  }
}

// ── Animals ─────────
type Beast = 'mouse' | 'cat' | 'dog' | 'pig' | 'frog' | 'bear' | 'rabbit' | 'goat' | 'donkey' | 'sheep';

interface Coat {
  fur: string;
  /** Stripes, patches and the like */
  mark: string;
  /** Muzzle and belly */
  soft: string;
  /** Nose and inside of the ears */
  pink: string;
}

/** An animal's head of radius one. `face` turns it from -1 to 1. */
function drawBeast(pen: Pen, kind: Beast, { fur, mark, soft, pink }: Coat, face = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const line = distinct(fur, [look.ink, look.pale], 90);
  const s = face * 0.28;
  const sides = [-1, 1] as const;
  let [eyeY, gap, noseY] = [-0.06, 0.4, 0.28];
  if (kind === 'mouse') {
    for (const k of sides) {
      pen.ball(fur, k * 0.86 - s * 0.4, -0.78, 0.6, 0.62);
      pen.disc(pink, k * 0.86 - s * 0.4, -0.74, 0.38, 0.4);
    }
    pen.blob(fur, [[0, -0.92], [0.8, -0.5], [0.86, 0.16], [0.4 + s, 0.78], [s * 1.4, 0.98], [-0.4 + s, 0.78], [-0.86, 0.16], [-0.8, -0.5]]);
    pen.disc(soft, s * 1.3, 0.56, 0.42, 0.34);
    noseY = 0.42;
  } else if (kind === 'cat') {
    for (const k of sides) {
      pen.poly(fur, [[k * 0.98, 0], [k * 0.98, -1.34], [k * 0.2, -0.8]]);
      pen.facet(pink, [k * 0.84, -0.5], [k * 0.86, -1.06], [k * 0.5, -0.8]);
    }
    pen.ball(fur, 0, 0.02, 1.06, 0.9);
    for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + s, -0.8], [x * 0.8 + s, -0.48]);
    for (const k of sides) pen.disc(soft, s * 1.2 + k * 0.2, 0.42, 0.26, 0.22);
  } else if (kind === 'dog') {
    pen.ball(fur, 0, 0, 0.92, 0.96);
    pen.disc(mark, 0.42 + s, -0.12, 0.38, 0.44);
    for (const k of sides) pen.blob(mark, [[k * 0.6, -0.86], [k * 1.12, -0.7], [k * 1.32, 0.1], [k * 1.06, 0.56], [k * 0.82, 0.1]]);
    pen.disc(soft, s * 1.3, 0.44, 0.52, 0.42);
    noseY = 0.24;
  } else if (kind === 'pig') {
    for (const k of sides) pen.blob(fur, [[k * 0.34, -0.8], [k * 0.7, -1.28], [k * 1.14, -1.02], [k * 0.94, -0.42]]);
    pen.ball(fur, 0, 0, 1.02, 0.94);
    pen.ball(mark, s * 1.5, 0.32, 0.44, 0.32);
    for (const k of sides) pen.disc(line, s * 1.5 + k * 0.16, 0.32, 0.07, 0.11);
    [eyeY, gap, noseY] = [-0.18, 0.46, 9];
  } else if (kind === 'frog') {
    for (const k of sides) pen.ball(fur, k * 0.56 + s * 0.6, -0.62, 0.42, 0.42);
    pen.ball(fur, 0, 0.06, 1.16, 0.8);
    pen.disc(soft, s * 0.6, 0.42, 0.84, 0.38);
    for (const k of sides) {
      const x = k * 0.56 + s * 0.6;
      if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.1, x, -0.62, 0.22, 0.1, Math.PI - 0.1);
      else {
        pen.disc(near(look, 52, 0.86), x, -0.64, 0.29, 0.29);
        pen.disc(look.ink, x + s * 0.4, -0.62, 0.17, 0.2);
        pen.disc(look.pale, x + s * 0.4 + 0.06, -0.7, 0.06, 0.06);
      }
      pen.disc(line, s * 1.4 + k * 0.12, -0.12, 0.05, 0.04);
    }
    const y = 0.16;
    if (mood === 'open') pen.ball(deep(look, pink, 0.4), s, y + 0.18, 0.4, 0.22, 0, 0.08);
    else if (mood === 'sour') pen.arc(line, 0.1, s, y + 0.72, 0.7, 1.28 * Math.PI, 1.72 * Math.PI);
    else pen.arc(line, 0.1, s, y - 0.62, 0.92, 0.2 * Math.PI, 0.8 * Math.PI);
    return;
  } else if (kind === 'bear') {
    for (const k of sides) {
      pen.ball(fur, k * 0.72, -0.76, 0.36, 0.36);
      pen.disc(pink, k * 0.72, -0.74, 0.19, 0.19);
    }
    pen.ball(fur, 0, 0, 1, 0.94);
    pen.disc(soft, s * 1.3, 0.4, 0.46, 0.38);
    noseY = 0.24;
  } else if (kind === 'rabbit') {
    for (const k of sides) {
      pen.blob(fur, [[k * 0.12, -0.7], [k * 0.2, -1.8], [k * 0.52, -2.1], [k * 0.72, -1.7], [k * 0.62, -0.6]]);
      pen.blob(pink, [[k * 0.28, -0.9], [k * 0.34, -1.6], [k * 0.5, -1.8], [k * 0.56, -1.5], [k * 0.48, -0.8]], 0);
    }
    pen.ball(fur, 0, 0, 0.94, 0.92);
    for (const k of sides) pen.disc(soft, s * 1.2 + k * 0.18, 0.44, 0.24, 0.2);
  } else {
    // Long faces
    const wool = kind === 'sheep';
    const up = kind === 'donkey';
    for (const k of sides) {
      if (kind === 'goat') pen.limb(mark, [[k * 0.26, -0.7], [k * 0.44, -1.5], [k * 0.86, -1.86]], [0.18, 0.14, 0.05]);
      if (up) {
        pen.blob(fur, [[k * 0.2, -0.7], [k * 0.3, -1.6], [k * 0.62, -2.06], [k * 0.86, -1.5], [k * 0.62, -0.5]]);
        pen.blob(pink, [[k * 0.38, -0.9], [k * 0.46, -1.5], [k * 0.61, -1.76], [k * 0.7, -1.4], [k * 0.54, -0.8]], 0);
      } else pen.blob(fur, [[k * 0.5, -0.5], [k * 1.2, -0.62], [k * 1.44, -0.26], [k * 0.66, -0.14]]);
    }
    pen.blob(fur, [[0, -0.9], [0.66, -0.64], [0.72, 0], [0.5 + s, 0.8], [s * 1.6, 1.12], [-0.5 + s, 0.8], [-0.72, 0], [-0.66, -0.64]]);
    pen.disc(soft, s * 1.5, 0.76, 0.46, 0.32);
    if (kind === 'goat') pen.blob(soft, [[s * 1.5 - 0.2, 1], [s * 1.5 + 0.2, 1], [s * 1.7, 1.62]]);
    if (wool) for (const [x, y, r] of [[-0.62, -0.62, 0.36], [0.62, -0.62, 0.36], [-0.3, -0.92, 0.4], [0.32, -0.92, 0.4], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, pen.rim * 0.7);
    if (up) pen.blob(mark, [[-0.26, -0.7], [0, -1.24], [0.26, -0.7], [0.1 + s, -0.36]]);
    for (const k of sides) pen.disc(line, s * 1.5 + k * 0.16, 0.66, 0.055, 0.08);
    [eyeY, gap, noseY] = [-0.16, 0.42, 9];
  }
  for (const k of sides) {
    const x = s + k * gap;
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.1, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.15, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else {
      pen.disc(line, x, eyeY, 0.12, 0.155);
      pen.disc(distinct(line, [look.pale, look.ink], 90), x + 0.04, eyeY - 0.055, 0.04, 0.045);
    }
  }
  const m = s * 1.4;
  if (noseY < 5) {
    const dark = kind === 'dog' || kind === 'bear' ? look.ink : pink;
    pen.blob(dark, [[m - 0.15, noseY - 0.06], [m, noseY - 0.1], [m + 0.15, noseY - 0.06], [m, noseY + 0.1]], 0.05);
    const dim = distinct(soft, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.disc(dim, m, noseY + 0.3, 0.13, 0.15);
    else for (const k of sides) pen.arc(dim, 0.07, m + k * 0.13, noseY + 0.14, 0.13, mood === 'sour' ? 1.1 * Math.PI : 0.05, mood === 'sour' ? 1.9 * Math.PI : Math.PI - 0.05);
  } else {
    const y = kind === 'pig' ? 0.72 : 0.9;
    const dim = distinct(kind === 'pig' ? fur : soft, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.disc(dim, m, y, 0.15, 0.11);
    else pen.arc(dim, 0.08, m, y - 0.2, 0.24, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  if (kind === 'cat' || kind === 'mouse') for (const k of sides) for (const y of [-0.06, 0.1]) pen.line(line, 0.035, [m + k * 0.42, noseY + 0.1 + y * 0.4], [m + k * 0.98, noseY + 0.06 + y * 1.6]);
}

/** Ways to lay a cat's coat on its body */
const coatOf = (look: Look, fur: string, mark?: string): Coat => ({
  fur,
  mark: mark ?? deep(look, fur, 0.34),
  soft: lerpColor(fur, look.pale, 0.62),
  pink: look.single ? lerpColor(fur, look.pale, 0.4) : near(look, 8, 0.62),
});

/** A round bird that looks right, about one unit long, feet at zero */
function plumpBird(pen: Pen, color: string, wing: string, beak: string, own: { comb?: string; mood?: Mood; tail?: number } = {}) {
  const { look } = pen;
  for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.2], [x, 0], [x + 0.09, 0]);
  pen.blob(wing, [[-0.24, -0.36], [-0.62, -0.5 - (own.tail ?? 0)], [-0.6, -0.34 - (own.tail ?? 0) * 0.6], [-0.3, -0.2]]);
  if (own.comb) for (const [x, y] of [[0.17, -0.92], [0.27, -0.95], [0.36, -0.9]]) pen.ball(own.comb, x, y, 0.06, 0.08);
  pen.poly(beak, [[0.4, -0.82], [0.58, -0.74], [0.4, -0.68]]);
  pen.blob(color, [[0.26, -0.92], [0.42, -0.8], [0.4, -0.6], [0.4, -0.36], [0.14, -0.14], [-0.2, -0.18], [-0.38, -0.4], [-0.1, -0.52], [0.1, -0.7], [0.14, -0.86]]);
  if (own.comb) pen.blob(own.comb, [[0.38, -0.68], [0.44, -0.6], [0.38, -0.52], [0.34, -0.6]]);
  pen.blob(wing, [[0.18, -0.46], [0.08, -0.26], [-0.2, -0.22], [-0.44, -0.36], [-0.12, -0.52]]);
  const line = distinct(color, [look.ink, look.pale], 90);
  if (own.mood === 'closed') pen.arc(line, 0.025, 0.3, -0.79, 0.04, 0.1, Math.PI - 0.1);
  else pen.disc(line, 0.3, -0.78, 0.035, 0.04);
}

/** Leaves on a stem */
function sprig(pen: Pen, x: number, y: number, long: number, turn: number, color: string, count = 7) {
  pen.at(x, y, long, (p) => {
    p.curve(deep(p.look, color, 0.3), 0.05, [[0, 0], [0.05, -0.5], [0, -1]]);
    for (let i = 0; i < count; i++) {
      const t = 0.18 + (i / count) * 0.8;
      const k = i % 2 ? 1 : -1;
      p.ball(color, 0.04 + k * 0.17 * (1.2 - t * 0.6), -t - 0.06, 0.17 * (1.2 - t * 0.6), 0.075, -k * 0.6, p.rim);
    }
  }, turn, false, 0.03);
}

// ── Laying out ─────────

/** Where drawing happens: about the middle of the canvas, in units of the thing that matters */
function openScene(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, unit };
}

/** The list in another order, the same for the same numbers */
function mixed<T>(list: readonly T[], rand: Rand): T[] {
  const result = [...list];
  const order = rolls(rand, list.length);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(order[i] * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Counts through the repeats of a pattern that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

interface Print {
  /** Number of the fabric */
  kind: number;
  base: string;
  a: string;
  b: string;
  size: number;
}

const fill = (pen: Pen, { kind, base, a, b, size }: Print, area: Area) => fabric(pen, kind, area, base, a, b, size);
type HatKind = 'bowler' | 'fedora' | 'top' | 'boater' | 'beret' | 'wrap' | 'scarf' | 'cap' | 'knit' | 'straw' | 'cook' | 'none';

/** Hats sit on a head of radius one */
function drawHat(pen: Pen, kind: HatKind, color: string, band: string, tilt = 0.12) {
  if (kind === 'none') return;
  if (kind === 'scarf') {
    for (const k of [-1, 1]) pen.blob(color, [[0, 1.02], [k * 0.5, 1.12], [k * 0.44, 1.52], [k * 0.12, 1.3]]);
    pen.form(color, (c) => {
      c.moveTo(-0.62, 0.98);
      c.bezierCurveTo(-1.5, 0.5, -1.4, -1.32, 0, -1.3);
      c.bezierCurveTo(1.4, -1.32, 1.5, 0.5, 0.62, 0.98);
      c.bezierCurveTo(1.12, 0.2, 0.9, -0.6, 0, -0.6);
      c.bezierCurveTo(-0.9, -0.6, -1.12, 0.2, -0.62, 0.98);
      c.closePath();
    });
    for (const [x, y] of [[-0.82, -0.62], [-0.3, -0.94], [0.3, -0.94], [0.82, -0.62], [1.1, 0], [-1.1, 0]]) pen.disc(band, x, y, 0.11);
    return;
  }
  pen.at(0, -0.5, 1, (p) => {
    if (kind === 'cap' || kind === 'knit' || kind === 'cook') {
      if (kind === 'cook') {
        for (const [x, y, r] of [[-0.6, -0.95, 0.52], [0.6, -0.95, 0.5], [0, -1.2, 0.6]]) p.ball(color, x, y, r);
        p.box(color, -0.82, -0.9, 1.64, 0.9, 0.12);
        p.flat(color, -0.7, -1.05, 1.4, 0.4);
        return;
      }
      p.form(color, (c) => {
        c.moveTo(-1.04, 0.1);
        c.bezierCurveTo(-1.1, -1.12, 1.1, -1.12, 1.04, 0.1);
        c.quadraticCurveTo(0, -0.16, -1.04, 0.1);
      });
      if (kind === 'knit') {
        p.limb(band, [[-1, 0], [0, -0.16], [1, 0]], [0.19, 0.19, 0.19]);
        p.ball(band, 0, -0.98, 0.3);
      } else p.limb(band, [[0.1, -0.06], [0.9, -0.06], [1.55, 0.12]], [0.1, 0.13, 0.05]);
      return;
    }
    if (kind === 'beret') {
      p.blob(color, [[-1.05, 0], [-1.3, -0.5], [-0.3, -0.95], [0.9, -0.75], [1.05, -0.1], [0, -0.2]]);
      p.line(deep(p.look, color, 0.5), 0.12, [-0.1, -0.88], [0, -1.08]);
      return;
    }
    if (kind === 'wrap') {
      p.blob(color, [[-1.1, 0.12], [-1.15, -0.6], [-0.5, -1.25], [0.5, -1.35], [1.2, -0.8], [1.08, 0.08], [0, -0.22]]);
      for (const k of [0, 1, 2]) p.curve(band, 0.1, [[-1 + k * 0.2, -0.05 - k * 0.36], [0, -0.45 - k * 0.32], [1 - k * 0.04, -0.1 - k * 0.42]]);
      p.blob(color, [[0.3, -1.1], [0.2, -1.8], [0.75, -1.9], [0.7, -1.4], [1.3, -1.6], [1.35, -1.1], [0.7, -0.9]]);
      return;
    }
    const high = kind === 'top' ? 1.5 : kind === 'boater' ? 0.62 : kind === 'straw' ? 0.8 : kind === 'bowler' ? 0.92 : 0.95;
    const brim = kind === 'bowler' ? 1.34 : kind === 'fedora' ? 1.62 : kind === 'straw' ? 1.95 : 1.5;
    p.form(color, (c) => {
      if (kind === 'top') {
        c.moveTo(-0.84, 0);
        c.lineTo(-0.94, -high);
        c.lineTo(0.94, -high);
        c.lineTo(0.84, 0);
      } else if (kind === 'boater') c.rect(-0.86, -high, 1.72, high);
      else if (kind === 'bowler') c.ellipse(0, 0, 0.94, high, 0, Math.PI, TAU);
      else {
        c.moveTo(-0.9, 0);
        c.bezierCurveTo(-0.9, -high * 1.1, -0.5, -high * 1.15, 0, -high * 0.8);
        c.bezierCurveTo(0.5, -high * 1.15, 0.9, -high * 1.1, 0.9, 0);
      }
      c.closePath();
    });
    p.flat(band, -0.87, -0.36, 1.74, 0.26);
    p.form(color, (c) => {
      const lift = kind === 'boater' || kind === 'top' ? 0 : 0.16;
      c.moveTo(-brim, -lift);
      c.quadraticCurveTo(0, 0.3, brim, -lift);
      c.quadraticCurveTo(brim * 0.7, 0.02 - lift, 0.8, -0.1);
      c.lineTo(-0.8, -0.1);
      c.quadraticCurveTo(-brim * 0.7, 0.02 - lift, -brim, -lift);
      c.closePath();
    });
  }, tilt);
}

/** Five petals around a middle */
function flower(pen: Pen, x: number, y: number, r: number, color: string, middle: string) {
  for (let k = 0; k < 5; k++) pen.ball(color, ...polar(r * 0.58, k * 1.257 - 1.57, x, y), r * 0.42, r * 0.42, 0, pen.rim * 0.7);
  pen.disc(middle, x, y, r * 0.34);
}

/** A note of music, about one unit high */
function note(pen: Pen, x: number, y: number, size: number, color: string, pair = false, turn = 0) {
  pen.at(x, y, size, (p) => {
    p.disc(color, 0, 0, 0.2, 0.15, -0.4);
    p.line(color, 0.09, [0.17, -0.04], [0.17, -0.85]);
    if (pair) {
      p.disc(color, 0.6, -0.08, 0.2, 0.15, -0.4);
      p.line(color, 0.09, [0.77, -0.12], [0.77, -0.93]);
      p.line(color, 0.17, [0.19, -0.82], [0.75, -0.9]);
    } else p.curve(color, 0.11, [[0.18, -0.82], [0.46, -0.6], [0.42, -0.34]]);
  }, turn);
}

const heartTrace = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.4, x, y - r * 0.4);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.4, x + r * 1.9, y - r * 0.2, x, y + r);
};

interface House {
  look: Look;
  colors: readonly string[];
  /** Wall and floor of this room */
  wall: string;
  serial: number;
  shell: string;
  rim: string;
}

// ── Tenants. Rooms are one unit wide, with the floor at zero and the ceiling at -1.8. ─────────

type Folk = 'mouse' | 'frog' | 'rabbit' | 'bear' | 'pig' | 'cat' | 'sheep';
interface Role {
  dress?: string;
  pose?: Pose;
  mood?: Mood;
  hat?: (pen: Pen) => void;
  held?: Extras['held'];
  cut?: Wear['cut'];
  /** Drawn at another size */
  size?: number;
  mirror?: boolean;
}

/** A small tenant with an animal's head, about 1.05 tall */
function tenant(pen: Pen, house: House, kind: Folk, x: number, y: number, k: number, own: Role = {}) {
  const { look, colors, wall, serial } = house;
  const hue = { mouse: 28, frog: 125, rabbit: 40, bear: 24, pig: 350, cat: 32, sheep: 45 }[kind];
  const fur = distinct(wall, [toned(look, near(look, hue, 0.6), [0.72, 0.5, 0.62][wrap(serial + k, 3)]), look.pale, lerpColor(look.ink, look.pale, 0.3)], 70);
  const top = own.dress ?? distinct(fur, [colors[wrap(serial + k, colors.length)], colors[wrap(serial + k + 1, colors.length)], look.pale, look.ink].filter((c) => contrastRatio(c, wall) > 1.25).concat(look.pale, look.ink), 85);
  const low = distinct(top, [colors[wrap(serial + k + 2, colors.length)], look.ink, look.pale], 85);
  const wear: Wear = { skin: fur, hair: fur, top, low, trim: distinct(top, [look.pale, look.ink], 90), shoe: distinct(wall, [look.ink, look.pale], 60), style: 0, beard: 0, cut: own.cut ?? (wrap(serial + k, 2) ? 'dress' : 'trousers'), cloth: wrap(serial + k, 5), wide: 1.35, child: true, specs: false };
  const size = own.size ?? 1;
  pen.at(x, y, size, (p) => p.at(0, 0, 1, (q) => {
    const pose = own.pose ?? STAND;
    drawPerson(q, wear, { ...pose, hip: [pose.hip[0], pose.hip[1] + 0.12], neck: [pose.neck[0], pose.neck[1] + 0.12], hands: pose.hands.map(([hx, hy]): Dot => [hx, hy + 0.12]) as [Dot, Dot] }, {
      held: own.held,
      tail: kind === 'mouse' ? (t) => t.curve(coatOf(look, fur).pink, 0.03, [[-0.04, 0.06], [-0.2, 0.2], [-0.32, 0.1], [-0.42, 0.18]]) : undefined,
      skull: (h) => h.at(0, -0.1, 1.24, (s) => drawBeast(s, kind, coatOf(look, fur), pose.face, own.mood ?? 'smile')),
      hat: own.hat && ((h) => h.at(0, -0.14, 1.2, (s) => own.hat?.(s))),
    });
  }, 0, own.mirror), 0, false, pen.rim / size);
}

type Room = (pen: Pen, house: House, more: boolean) => void;
const hand = (left: Dot, right: Dot, change: Partial<Pose> = {}) => posed({ hands: [left, right], arms: [left[1] < -0.62 ? -1 : 1, right[1] < -0.62 ? 1 : -1], face: 0.3, ...change });
const wood = (house: House) => distinct(house.wall, [near(house.look, 28, 0.46), near(house.look, 28, 0.7), house.look.pale], 60);

function table(pen: Pen, house: House, x: number, w: number, h: number) {
  const tone = wood(house);
  for (const s of [-1, 1]) pen.line(deep(house.look, tone, 0.25), 0.05, [x + s * w * 0.38, -h], [x + s * w * 0.42, 0]);
  pen.box(tone, x - w / 2, -h - 0.05, w, 0.07, 0.02);
}

const ROOMS: Record<string, Room> = {
  bath: (pen, house) => {
    const { look, colors } = house;
    const water = lerpColor(near(look, 205, 0.7), look.pale, 0.3);
    tenant(pen, house, 'mouse', 0.02, 0.0, 0, { mood: 'closed', cut: 'dress', pose: hand([-0.3, -0.62], [0.3, -0.84], { hip: [0, -0.4], neck: [0, -0.66] }), held: [null, (p) => { // A brush for the back
      p.line(near(look, 30, 0.6), 0.03, [0, 0.05], [0.04, -0.3]);
      p.box(look.pale, 0.0, -0.42, 0.1, 0.14, 0.03);
    }] });
    pen.form(distinct(house.wall, [look.pale, colors[0]], 60), (c) => {
      c.moveTo(-0.5, -0.46);
      c.lineTo(0.5, -0.46);
      c.bezierCurveTo(0.48, -0.1, 0.32, -0.08, 0.2, -0.08);
      c.lineTo(-0.2, -0.08);
      c.bezierCurveTo(-0.32, -0.08, -0.48, -0.1, -0.5, -0.46);
    });
    for (const s of [-1, 1]) pen.ball(near(look, 44, 0.7), s * 0.24, -0.04, 0.05);
    for (const [x, y, r] of [[-0.38, -0.5, 0.1], [-0.22, -0.56, 0.12], [0.24, -0.53, 0.1], [0.38, -0.5, 0.08], [0.02, -0.5, 0.1], [-0.36, -0.86, 0.045], [0.3, -1.3, 0.05], [-0.26, -1.36, 0.035]]) pen.ball(water, x, y, r, r, 0, 0.02);
  },
  towel: (pen, house, more) => {
    const { look, colors } = house;
    pen.line(wood(house), 0.04, [-0.36, -1.16], [0.36, -1.16]);
    for (const [x, k] of [[-0.18, 1], [0.18, 2]]) {
      pen.box(colors[wrap(house.serial + k, colors.length)], x - 0.13, -1.18, 0.26, 0.38, 0.02);
      pen.flat(look.pale, x - 0.13, -0.92, 0.26, 0.05);
    }
    if (more) tenant(pen, house, 'frog', 0, 0, 1, { size: 0.72, mood: 'smile', pose: hand([-0.13, -0.5], [0.13, -0.5], { arms: [1, -1] }), held: [null, (p) => p.at(0.05, 0.02, 0.24, (d) => plumpBird(d, near(look, 48, 0.8), near(look, 40, 0.66), near(look, 10, 0.5)), 0, false, 0.08)] });
  },
  couple: (pen, house) => { // The wedding
    const { look } = house;
    const bells = near(look, 46, 0.76);
    pen.stroke(near(look, 130, 0.5), 0.08, (c) => c.arc(0, -0.92, 0.46, Math.PI, TAU));
    for (let i = 0; i < 7; i++) flower(pen, ...polar(0.46, Math.PI + (i / 6) * Math.PI, 0, -0.92), 0.09, i % 2 ? look.pale : near(look, 350, 0.62), bells);
    tenant(pen, house, 'mouse', -0.21, 0, 0, { size: 0.86, dress: look.ink, cut: 'coat', mood: 'smile', pose: hand([-0.13, -0.46], [0.17, -0.5]), hat: (h) => drawHat(h, 'top', look.ink, look.pale) });
    tenant(pen, house, 'mouse', 0.22, 0, 1, { size: 0.86, mirror: true, dress: look.pale, cut: 'dress', mood: 'closed', pose: hand([-0.13, -0.46], [0.17, -0.5]), hat: (h) => {
      h.blob(withAlpha(look.pale, 0.75), [[0, -1.2], [-0.9, -0.9], [-1.5, 0.9], [-1.0, 1.3], [-0.7, 0]], 0.05);
      flower(h, 0, -0.98, 0.34, near(look, 350, 0.62), bells);
    } });
  },
  cake: (pen, house, more) => {
    const { look, colors } = house;
    table(pen, house, 0.12, 0.62, 0.36);
    [[0.42, 0.2], [0.3, 0.17], [0.18, 0.15]].reduce((y, [w, h], i) => {
      pen.box(i % 2 ? colors[0] : look.pale, 0.12 - w / 2, y - h, w, h, 0.03);
      for (let k = 0; k < 5 - i; k++) pen.disc(i % 2 ? look.pale : colors[0], 0.12 - w / 2 + ((k + 0.5) * w) / (5 - i), y - h + 0.03, 0.035, 0.05);
      return y - h;
    }, -0.41);
    pen.form(near(look, 5, 0.5), heartTrace(0.12, -1.0, 0.07));
    if (more) tenant(pen, house, 'rabbit', -0.25, 0, 2, { size: 0.7, mood: 'open', pose: hand([-0.13, -0.5], [0.26, -0.7]) });
  },
  teacher: (pen, house) => { // A very small school
    const { look } = house;
    pen.box(look.single ? look.ink : near(look, 140, 0.22), -0.42, -1.42, 0.84, 0.52, 0.02, 0.05);
    for (const [k, p] of [[0, [[-0.3, -1.06], [-0.18, -1.3], [-0.06, -1.06]]], [1, [[0.02, -1.06], [0.02, -1.28], [0.2, -1.28], [0.2, -1.06], [0.02, -1.06]]]] as [number, Dot[]][]) pen.line(k ? near(look, 48, 0.86) : look.pale, 0.035, ...p, p[0]);
    pen.stroke(look.pale, 0.03, (c) => c.arc(0.3, -1.16, 0.07, 0, TAU));
    tenant(pen, house, 'frog', -0.12, 0, 0, { size: 0.92, cut: 'coat', mood: 'open', pose: hand([-0.13, -0.46], [0.27, -0.86], { face: 0.2 }), held: [null, (p) => p.line(wood(house), 0.022, [-0.02, 0.04], [0.14, -0.34])] });
  },
  pupils: (pen, house, more) => {
    const { look } = house;
    for (const [x, y, k, kind] of [[-0.2, -0.36, 1, 'mouse'], [0.2, -0.36, 2, 'pig'], [0, -0.0, 3, 'rabbit']] as const) {
      if (!more && k === 2) continue;
      tenant(pen, house, kind, x, y + 0.16, k, { size: 0.56, mood: k === 3 ? 'closed' : 'open', pose: hand(k === 1 ? [-0.24, -1.0] : [-0.14, -0.5], [0.14, -0.5], { face: k === 2 ? -0.4 : 0 }) });
      pen.box(wood(house), x - 0.19, y - 0.18, 0.38, 0.2, 0.02);
      pen.poly(look.pale, [[x - 0.1, y - 0.18], [x, y - 0.21], [x + 0.1, y - 0.18], [x, y - 0.155]], 0.014);
    }
  },
  fiddler: (pen, house) => {
    const { look, colors } = house;
    tenant(pen, house, 'cat', 0, 0, 0, { mood: 'closed', pose: hand([-0.19, -0.66], [0.2, -0.62], { nod: -0.14, arms: [1, -1] }) });
    pen.at(-0.06, -0.62, 0.42, (p) => {
      p.blob(near(look, 18, 0.46), [[-0.1, 0.1], [0.08, 0.26], [0.26, 0.14], [0.36, 0.3], [0.62, 0.2], [0.6, -0.12], [0.36, -0.14], [0.24, -0.08], [0.06, -0.2], [-0.1, -0.08]]);
      p.limb(look.ink, [[-0.1, 0], [-0.52, -0.06]], [0.04, 0.03]);
      p.line(look.pale, 0.03, [-0.44, -0.04], [0.4, 0.06]);
      p.line(near(look, 30, 0.7), 0.035, [0.44, 0.58], [0.08, -0.56]);
    }, 0, false, 0.05);
    note(pen, -0.3, -1.3, 0.24, distinct(house.wall, [colors[1 % colors.length], look.ink, look.pale], 90), true);
    note(pen, 0.26, -1.46, 0.2, distinct(house.wall, [look.ink, look.pale], 90));
  },
  dancers: (pen, house, more) => {
    tenant(pen, house, 'pig', more ? -0.18 : 0, 0, 1, { size: 0.86, cut: 'dress', mood: 'laugh', pose: hand([-0.26, -0.94], [0.26, -0.8], { feet: [[-0.1, 0], [0.22, -0.12]], legs: [1, -1] }) });
    if (more) tenant(pen, house, 'mouse', 0.27, 0, 2, { size: 0.62, mirror: true, mood: 'laugh', pose: hand([-0.2, -0.9], [0.3, -0.9], { feet: [[-0.18, -0.08], [0.08, 0]] }) });
  },
  cook: (pen, house) => {
    const { look, colors } = house;
    tenant(pen, house, 'bear', -0.1, 0, 0, { dress: look.pale, mood: 'smile', pose: hand([-0.13, -0.46], [0.27, -0.66]), hat: (h) => drawHat(h, 'cook', look.pale, look.pale), held: [null, (p) => p.line(wood(house), 0.035, [0, -0.16], [0.04, 0.2])] });
    pen.box(look.ink, 0.04, -0.3, 0.44, 0.3, 0.02);
    pen.disc(near(look, 30, 0.66), 0.26, -0.13, 0.12, 0.08);
    pen.box(colors[0], 0.07, -0.56, 0.38, 0.26, [0.02, 0.02, 0.08, 0.08]);
    for (const [x, y, r] of [[0.2, -0.74, 0.06], [0.32, -0.92, 0.08], [0.22, -1.14, 0.1]]) pen.disc(withAlpha(look.pale, 0.7), x, y, r);
  },
  eater: (pen, house, more) => {
    const { look, colors } = house;
    if (more) tenant(pen, house, 'pig', 0, 0, 1, { mood: 'open', pose: hand([-0.22, -0.72], [0.22, -0.72], { arms: [1, -1], face: 0 }), held: [(p) => p.line(look.pale, 0.03, [0, 0.06], [0, -0.2]), (p) => p.line(look.pale, 0.03, [0, 0.06], [0, -0.2])] });
    table(pen, house, 0, 0.86, 0.42);
    pen.box(colors[1 % colors.length], -0.22, -0.58, 0.44, 0.12, [0.02, 0.02, 0.1, 0.1]);
    for (let i = 0; i < 5; i++) pen.ball(near(look, i % 2 ? 100 : 12, 0.55), -0.15 + i * 0.075, -0.62, 0.06, 0.06);
  },
  bunks: (pen, house, more) => {
    const { look, colors } = house;
    const tone = wood(house);
    for (const s of [-1, 1]) pen.box(tone, s * 0.42 - 0.03, -1.5, 0.06, 1.5, 0.02);
    ['rabbit', 'mouse', 'frog'].forEach((kind, i) => {
      const y = -0.1 - i * 0.47;
      pen.box(tone, -0.44, y, 0.88, 0.06, 0.01);
      pen.box(look.pale, -0.4, y - 0.12, 0.26, 0.12, 0.04);
      if (i === 1 && !more) return;
      pen.at(-0.22, y - 0.17, 0.145, (h) => drawBeast(h, kind as Beast, coatOf(look, distinct(look.pale, [near(look, [40, 28, 125][i], 0.6), look.ink], 60)), 0.2, 'closed'), -0.5, false, 0.13);
      pen.blob(colors[wrap(house.serial + i, colors.length)], [[-0.1, y - 0.02], [-0.08, y - 0.17], [0.12, y - 0.23], [0.36, y - 0.14], [0.4, y - 0.01]]);
    });
  },
  reader: (pen, house) => {
    const { look, colors } = house;
    const seat = distinct(house.wall, [colors[wrap(house.serial, colors.length)], ...colors], 70);
    pen.box(seat, -0.4, -1.0, 0.56, 0.9, [0.24, 0.24, 0.05, 0.05]);
    tenant(pen, house, 'sheep', -0.06, 0, 1, { mood: 'smile', cut: 'trousers', pose: posed({ hip: [-0.05, -0.42], neck: [-0.05, -0.76], feet: [[0.2, 0], [0.27, 0]], legs: [-1, -1], arms: [-1, -1], hands: [[0.17, -0.62], [0.24, -0.6]], face: 0.5 }), held: [null, (p) => {
      p.poly(near(look, 5, 0.46), [[-0.14, -0.14], [0.04, -0.1], [0.2, -0.17], [0.2, 0.06], [0.04, 0.12], [-0.14, 0.08]], 0.02);
      p.poly(look.pale, [[-0.12, -0.13], [0.04, -0.09], [0.18, -0.15], [0.18, 0.03], [0.04, 0.09], [-0.12, 0.05]], 0.012);
    }] });
    pen.box(seat, -0.44, -0.44, 0.14, 0.38, 0.05);
  },
  painter: (pen, house) => {
    const { look, colors } = house;
    tenant(pen, house, 'rabbit', -0.2, 0, 0, { size: 0.86, mood: 'calm', cut: 'coat', pose: hand([-0.13, -0.46], [0.28, -0.72]), hat: (h) => h.at(0.1, -0.1, 0.8, (q) => drawHat(q, 'beret', look.ink, look.pale)), held: [null, (p) => p.line(look.ink, 0.03, [-0.08, 0.06], [0.09, -0.06])] });
    const tone = wood(house);
    for (const x of [0.1, 0.44]) pen.line(tone, 0.04, [0.27, -1.1], [x, 0]);
    pen.box(look.pale, 0.08, -1.0, 0.38, 0.5, 0.01);
    pen.disc(colors[0], 0.27, -0.76, 0.12, 0.13);
    for (const s of [-1, 1]) pen.disc(colors[0], 0.27 + s * 0.09, -0.9, 0.05);
    pen.disc(look.ink, 0.27, -0.74, 0.03);
  },
  model: (pen, house, more) => {
    const { look, colors } = house;
    pen.box(colors[wrap(house.serial + 1, colors.length)], -0.24, -0.26, 0.48, 0.26, 0.03);
    if (more) tenant(pen, house, 'bear', 0, -0.26, 2, { size: 0.92, mood: 'calm', cut: 'coat', pose: hand([-0.14, -0.5], [0.05, -0.62], { arms: [1, -1], face: -0.4, nod: -0.1 }), hat: (h) => drawHat(h, 'top', look.ink, colors[0]) });
    else pen.at(0, -0.26, 0.4, (p) => sprig(p, 0, 0, 1.6, 0, near(look, 130, 0.5)));
  },
  garden: (pen, house, more) => {
    const { look, colors } = house;
    const green = distinct(house.wall, [near(look, 130, 0.5), near(look, 130, 0.75), look.ink], 50);
    for (const [x, y, k] of [[-0.26, 0, 0], [0.26, 0, 1], [0, -0.9, 2]]) {
      if (k === 2) pen.box(wood(house), -0.36, -0.9, 0.72, 0.05, 0.01);
      for (const t of [-0.5, 0, 0.5]) sprig(pen, x + t * 0.08, y - 0.14, 0.4, t, green, 6);
      pen.poly(colors[wrap(k + house.serial, colors.length)], [[x - 0.13, y - 0.2], [x + 0.13, y - 0.2], [x + 0.09, y], [x - 0.09, y]]);
    }
    if (more) flower(pen, 0.0, -1.42, 0.13, near(look, 350, 0.6), near(look, 48, 0.86));
  },
  waters: (pen, house) => {
    const { look, colors } = house;
    tenant(pen, house, 'sheep', 0.14, 0, 0, { mirror: true, mood: 'smile', cut: 'dress', pose: hand([-0.13, -0.46], [0.24, -0.72]), hat: (h) => drawHat(h, 'straw', near(look, 44, 0.78), colors[0]), held: [null, (p) => {
      p.poly(near(look, 205, 0.55), [[0.0, -0.12], [0.18, -0.12], [0.2, 0.08], [-0.02, 0.08]], 0.02);
      p.line(near(look, 205, 0.55), 0.045, [0.18, 0.04], [0.34, -0.12]);
      for (const [x, y] of [[0.4, -0.04], [0.44, 0.08], [0.38, 0.16]]) p.disc(lerpColor(near(look, 205, 0.7), look.pale, 0.3), x, y, 0.02, 0.035);
    }] });
  },
  knits: (pen, house) => { // The scarf goes on next door
    const { look, colors } = house;
    const wool = distinct(house.wall, [colors[wrap(house.serial, colors.length)], ...colors, look.pale], 85);
    tenant(pen, house, 'cat', -0.14, 0, 0, { mood: 'closed', cut: 'dress', pose: hand([0.0, -0.62], [0.17, -0.62], { arms: [1, -1] }), held: [(p) => p.line(look.pale, 0.025, [-0.12, 0.1], [0.16, -0.12]), (p) => p.line(look.pale, 0.025, [0.1, 0.12], [-0.12, -0.14])] });
    const scarf: Dot[] = [[-0.04, -0.5], [0.1, -0.3], [-0.1, -0.12], [0.2, -0.06], [0.62, -0.08]];
    pen.limb(wool, scarf, [0.085], pen.rim, () => fabric(pen, 1, [-0.4, -0.7, 0.8, 0.1], wool, distinct(wool, [look.pale, look.ink], 90), colors[0], 0.13));
    pen.ball(wool, -0.34, -0.1, 0.12);
  },
  scarf: (pen, house, more) => {
    const { look, colors } = house;
    const wool = distinct(house.wall, [colors[wrap(house.serial, colors.length)], ...colors, look.pale], 85);
    const print = () => fabric(pen, 1, [-0.7, -1.3, 0.6, 0.1], wool, distinct(wool, [look.pale, look.ink], 90), colors[0], 0.13);
    if (more) tenant(pen, house, 'frog', 0.06, 0, 2, { mood: 'laugh', pose: hand([-0.24, -0.9], [0.24, -0.9], { face: 0 }) });
    pen.limb(wool, [[-0.6, -0.08], [-0.24, -0.08], [-0.02, -0.28], [0.26, -0.42], [-0.02, -0.56], [-0.18, -0.68], [0.06, -0.7], [0.3, -0.64]], [0.08], pen.rim, print);
  },
  phone: (pen, house) => {
    const { look, colors } = house;
    tenant(pen, house, 'mouse', -0.04, 0, 0, { mood: 'laugh', pose: hand([-0.16, -0.5], [0.2, -0.88]), held: [null, (p) => p.limb(look.ink, [[-0.02, -0.1], [0.05, 0], [-0.02, 0.1]], [0.045, 0.025, 0.045])] });
    pen.box(colors[1 % colors.length], 0.24, -1.2, 0.2, 0.28, 0.03);
    pen.disc(look.pale, 0.34, -1.08, 0.07);
    pen.curve(look.ink, 0.02, [[0.34, -0.92], [0.4, -0.7], [0.28, -0.62], [0.24, -0.78]]);
  },
  moth: (pen, house, more) => { // Dresses in the wardrobe, and a guest who is hungry
    const { look, colors } = house;
    pen.line(wood(house), 0.045, [-0.42, -1.34], [0.42, -1.34]);
    for (const [i, x] of [-0.27, 0.02, 0.3].entries()) {
      const tone = distinct(house.wall, [colors[wrap(house.serial + i, colors.length)], look.pale, ...colors], 70);
      pen.line(look.ink, 0.02, [x, -1.34], [x, -1.24]);
      pen.poly(tone, [[x - 0.1, -1.24], [x + 0.1, -1.24], [x + 0.09, -1.0], [x + 0.16, -0.62], [x - 0.16, -0.62], [x - 0.09, -1.0]]);
      if (i === 1) for (const [dx, y, r] of [[-0.03, -0.9, 0.045], [0.06, -0.76, 0.035]]) pen.disc(house.wall, x + dx, y, r);
    }
    if (more) pen.at(0, -0.3, 1, (p) => {
      for (const s of [-1, 1]) {
        p.blob(look.pale, [[0, -0.06], [s * 0.3, -0.26], [s * 0.38, -0.02], [s * 0.14, 0.08]]);
        p.disc(colors[0], s * 0.24, -0.09, 0.055);
      }
      p.limb(near(look, 30, 0.5), [[0, -0.16], [0, 0.14]], [0.075, 0.05]);
      p.ball(near(look, 30, 0.62), 0, -0.24, 0.12);
      for (const s of [-1, 1]) {
        p.disc(look.ink, s * 0.045, -0.25, 0.02, 0.028);
        p.curve(look.ink, 0.02, [[s * 0.04, -0.34], [s * 0.1, -0.46], [s * 0.18, -0.46]]);
      }
      p.arc(look.ink, 0.016, 0, -0.22, 0.045, 0.4, Math.PI - 0.4);
    });
  },
};
const PAIRS: readonly (readonly [keyof typeof ROOMS, keyof typeof ROOMS])[] = [
  ['bath', 'towel'], ['couple', 'cake'], ['teacher', 'pupils'], ['fiddler', 'dancers'], ['cook', 'eater'],
  ['bunks', 'reader'], ['painter', 'model'], ['garden', 'waters'], ['knits', 'scarf'], ['phone', 'moth'],
];
/** After the pairs come: full of nut, a closed one, the squirrel, the sailor */
const KINDS = Array.from({ length: PAIRS.length + 4 }, (_, i) => i);

// ── Nuts, one unit high ─────────

const NUT: readonly Dot[] = [[0, -0.55], [0.13, -0.47], [0.34, -0.38], [0.48, -0.12], [0.47, 0.18], [0.3, 0.42], [0, 0.5], [-0.3, 0.42], [-0.47, 0.18], [-0.48, -0.12], [-0.34, -0.38], [-0.13, -0.47]];
const HOLLOW: readonly Dot[] = [[0.06, -0.42], [0.24, -0.35], [0.4, -0.12], [0.4, 0.14], [0.25, 0.35], [0.07, 0.39], [0.03, 0.27], [0.08, 0.14], [0.03, 0.01], [0.08, -0.13], [0.03, -0.27]];

function wrinkles(pen: Pen, tone: string, roll: number) {
  for (let i = 0; i < 9; i++) for (const s of [-1, 1]) {
    const [x, y] = [s * (0.09 + wrap(i * 0.618 + roll, 1) * 0.32), -0.4 + i * 0.095];
    pen.curve(tone, 0.02, [[x - 0.07, y - 0.03], [x - 0.03, y + 0.02], [x + 0.02, y - 0.015], [x + 0.07, y + 0.035]]);
  }
}

function closedNut(pen: Pen, { look, shell, rim, colors, serial }: House) {
  const trace = (c: Ctx) => traceSmooth(c, NUT);
  pen.form(shell, trace);
  pen.clip(trace, () => {
    pen.disc(withAlpha(look.pale, 0.2), -0.18, -0.16, 0.22, 0.28, 0.3);
    wrinkles(pen, rim, serial * 0.37);
    pen.limb(rim, [[0, -0.6], [0.02, -0.2], [-0.02, 0.2], [0, 0.56]], [0.035], 0);
    pen.limb(lerpColor(shell, look.pale, 0.3), [[0, -0.6], [0.02, -0.2], [-0.02, 0.2], [0, 0.56]], [0.014], 0);
  });
  // A bell and a lit window
  const paint = colors[wrap(serial, colors.length)];
  pen.box(distinct(shell, [paint, look.pale], 70), -0.32, 0.03, 0.2, 0.3, [0.1, 0.1, 0.01, 0.01], 0.014);
  pen.disc(near(look, 46, 0.8), -0.16, 0.2, 0.014);
  pen.box(near(look, 48, 0.88), 0.13, -0.14, 0.18, 0.17, 0.02, 0.018);
  pen.line(rim, 0.014, [0.22, -0.14], [0.22, 0.03]);
  pen.line(rim, 0.014, [0.13, -0.055], [0.31, -0.055]);
}

function openNut(pen: Pen, house: House, more: readonly [boolean, boolean], pair: (typeof PAIRS)[number] | null) {
  const { look, shell, rim, colors, serial } = house;
  const outline = (c: Ctx) => traceSmooth(c, NUT);
  pen.form(shell, outline);
  pen.clip(outline, () => {
    for (let i = 0; i < 30; i++) {
      const a = (i / 30) * TAU;
      pen.curve(rim, 0.016, [polar(0.62, a), polar(0.5, a + 0.09), polar(0.44, a - 0.02)]);
    }
  });
  for (const s of [-1, 1] as const) {
    // Both rooms follow the same wavy wall
    const points = HOLLOW.map(([x, y], i): Dot => (s > 0 || i < 6 ? [s * x, y] : [-(0.11 - x), y]));
    const room = (c: Ctx) => traceSmooth(c, points);
    const hue = colors[wrap(serial + (s > 0 ? 1 : 3), colors.length)];
    const wall = pair ? (look.night ? toned(look, hue, look.single ? 0.2 : 0.3) : lerpColor(hue, look.pale, look.single ? 0.5 : 0.62)) : toned(look, shell, look.night ? 0.12 : 0.2);
    pen.form(wall, room, 0.03, lerpColor(shell, look.pale, 0.55));
    pen.clip(room, () => {
      if (pair) {
        const print = lerpColor(wall, look.night ? look.ink : hue, 0.22);
        pen.at(s * 0.21, 0, 1, (p) => fabric(p, [11, 3, 13, 2, 5, 10][wrap(serial + (s > 0 ? 2 : 0), 6)], [-0.25, -0.45, 0.25, 0.24], wall, print, print, 0.07));
        const floor = lerpColor(near(look, 28, look.night ? 0.3 : 0.5), wall, 0.15);
        pen.flat(floor, s > 0 ? 0 : -0.5, 0.23, 0.5, 0.2);
        pen.flat(lerpColor(floor, look.ink, 0.2), s > 0 ? 0 : -0.5, 0.23, 0.5, 0.012);
        // A lamp for everybody
        const glow = near(look, 48, 0.88);
        pen.disc(withAlpha(glow, look.night ? 0.3 : 0.4), s * 0.21, -0.27, 0.1);
        pen.line(look.ink, 0.007, [s * 0.21, -0.42], [s * 0.21, -0.31]);
        pen.poly(colors[wrap(serial + 2, colors.length)], [[s * 0.21 - 0.05, -0.275], [s * 0.21 + 0.05, -0.275], [s * 0.21 + 0.022, -0.32], [s * 0.21 - 0.022, -0.32]], 0.008);
        pen.at(s * 0.215, 0.3, 0.385, (p) => ROOMS[pair[s < 0 ? 0 : 1]](p, { ...house, wall }, more[s < 0 ? 0 : 1]), 0, false, 0.024);
      } else {
        // Really full of nut
        const kernel = lerpColor(near(look, 38, 0.8), look.pale, 0.25);
        const lobes: Dot[] = [[0.1, -0.33], [0.26, -0.25], [0.33, -0.08], [0.32, 0.1], [0.21, 0.27], [0.1, 0.3], [0.13, 0.12], [0.08, 0], [0.13, -0.14]];
        pen.at(0, 0, 1, (p) => {
          p.blob(kernel, lobes);
          for (const d of [[[0.14, -0.24], [0.22, -0.14], [0.17, -0.06], [0.28, -0.02]], [[0.27, 0.06], [0.19, 0.07], [0.24, 0.17], [0.15, 0.2]], [[0.27, -0.16], [0.24, -0.08]]] as Dot[][]) p.curve(deep(look, kernel, 0.32), 0.018, d);
          for (const x of [0.17, 0.26]) p.disc(look.ink, x, -0.17, 0.014, 0.02);
        }, 0, s < 0);
      }
    });
  }
  // Curtains and hinges
  if (pair && serial % 3 !== 1) for (const s of [-1, 1]) pen.clip((c) => traceSmooth(c, HOLLOW.map(([x, y]): Dot => [s * x, y])), () => {
    pen.blob(colors[wrap(serial + (s > 0 ? 4 : 5), colors.length)], [[s * 0.44, -0.4], [s * 0.3, -0.36], [s * 0.35, -0.1], [s * 0.37, 0.1], [s * 0.45, 0.14]], 0.01);
  });
  for (const y of [-0.12, 0.14]) {
    pen.box(near(look, 46, 0.74), 0.435, y - 0.04, 0.085, 0.08, 0.015, 0.012);
    pen.disc(look.ink, 0.478, y, 0.011);
  }
}

/** The squirrel knocks politely, with a hammer. It stands left of a nut. */
function squirrel(pen: Pen, { look }: House, fur: string) {
  const coat = coatOf(look, fur);
  pen.limb(fur, [[-0.12, -0.12], [-0.42, -0.1], [-0.5, -0.5], [-0.34, -0.86], [-0.56, -0.98]], [0.07, 0.14, 0.19, 0.17, 0.06]);
  pen.limb(coat.soft, [[-0.4, -0.2], [-0.48, -0.5], [-0.34, -0.8]], [0.03, 0.07, 0.04], 0);
  for (const x of [-0.08, 0.1]) pen.limb(fur, [[x, -0.2], [x + 0.02, -0.03], [x + 0.12, -0.02]], [0.09, 0.05, 0.035]);
  pen.blob(fur, [[0.02, -0.66], [0.17, -0.5], [0.2, -0.24], [0.08, -0.08], [-0.12, -0.1], [-0.17, -0.3], [-0.1, -0.54]]);
  pen.disc(coat.soft, 0.08, -0.32, 0.09, 0.18);
  const iron = lerpColor(look.ink, look.pale, 0.6);
  pen.limb(near(look, 30, 0.6), [[0.36, -0.44], [0.4, -0.82]], [0.018, 0.018], 0.012);
  pen.box(iron, 0.32, -0.9, 0.22, 0.09, 0.015, 0.014);
  pen.limb(fur, [[0.06, -0.52], [0.22, -0.4], [0.37, -0.56]], [0.05, 0.04, 0.035]);
  pen.limb(fur, [[0.0, -0.5], [0.0, -0.36], [0.12, -0.34]], [0.045, 0.036, 0.034]);
  pen.at(0.08, -0.78, 0.17, (h) => {
    for (const k of [-1, 1]) h.blob(fur, [[k * 0.3, -0.7], [k * 0.52, -1.7], [k * 0.94, -0.5]]);
    drawBeast(h, 'bear', coat, 0.6, 'closed');
  }, 0, false, 0.1);
  pen.at(0.08, -0.8, 0.17, (h) => drawHat(h, 'bowler', look.ink, near(look, 5, 0.5), 0.1), 0, false, 0.1);
}

/** Half a shell on a puddle, with a leaf for a sail */
function boat(pen: Pen, house: House) {
  const { look, shell, rim, colors } = house;
  const water = near(look, 208, look.night ? 0.4 : 0.6);
  pen.blob(water, [[-0.6, 0.2], [-0.3, 0.06], [0.2, 0.05], [0.58, 0.18], [0.5, 0.42], [0.1, 0.5], [-0.42, 0.44]], 0);
  for (const [x, y] of [[-0.42, 0.34], [0.26, 0.42], [0.36, 0.24]]) pen.curve(lerpColor(water, look.pale, 0.6), 0.018, [[x - 0.09, y], [x - 0.03, y - 0.03], [x + 0.03, y + 0.01], [x + 0.09, y - 0.02]]);
  pen.limb(wood({ ...house, wall: look.bg }), [[0.02, 0.1], [0.04, -0.54]], [0.016, 0.012], 0.01);
  const leaf = near(look, 125, look.night ? 0.62 : 0.5);
  pen.blob(leaf, [[0.06, -0.54], [0.34, -0.34], [0.4, -0.06], [0.22, -0.02], [0.06, -0.06], [0.12, -0.3]]);
  for (const y of [-0.38, -0.24, -0.12]) pen.line(deep(look, leaf, 0.35), 0.01, [0.09, y], [0.26 + (y + 0.38) * 0.4, y + 0.06]);
  pen.poly(colors[0], [[0.04, -0.54], [-0.13, -0.5], [0.04, -0.45]], 0.01);
  tenant(pen, { ...house, wall: look.bg }, 'mouse', -0.18, 0.18, 0, { size: 0.5, mood: 'laugh', dress: look.pale, cut: 'trousers', pose: hand([-0.13, -0.46], [0.24, -0.86]), hat: (h) => drawHat(h, 'cap', near(look, 215, 0.3), look.pale) });
  pen.form(shell, (c) => {
    c.moveTo(-0.5, 0.03);
    c.quadraticCurveTo(0, 0.12, 0.5, 0.0);
    c.bezierCurveTo(0.46, 0.4, 0.2, 0.44, 0, 0.44);
    c.bezierCurveTo(-0.24, 0.44, -0.46, 0.36, -0.5, 0.03);
  });
  for (let i = 0; i < 6; i++) pen.curve(rim, 0.018, [[-0.36 + i * 0.13, 0.14], [-0.33 + i * 0.12, 0.22], [-0.36 + i * 0.13, 0.28], [-0.28 + i * 0.1, 0.36]]);
  pen.limb(water, [[-0.5, 0.42], [0, 0.46], [0.5, 0.4]], [0.05, 0.06, 0.05], 0);
}

/** A walnut leaf: a stem with leaflets on both sides, one unit long */
function walnutLeaf(pen: Pen, color: string) {
  const vein = deep(pen.look, color, 0.3);
  pen.line(vein, 0.03, [0, 0], [0, -0.8]);
  for (let i = 0; i < 7; i++) {
    const y = i === 6 ? -0.72 : -0.16 - Math.floor(i / 2) * 0.23;
    const a = i === 6 ? 0 : (i % 2 ? 1 : -1) * 1.05;
    pen.at(0, y, i === 6 ? 0.42 : 0.4, (p) => {
      p.blob(color, [[0, 0], [0.2, -0.36], [0.17, -0.72], [0, -1], [-0.17, -0.72], [-0.2, -0.36]]);
      p.line(vein, 0.035, [0, -0.05], [0, -0.85]);
    }, a, false, 0.035);
  }
}

// scheme-mode: semantic — nut browns and leaf greens from the palette, tints of the palette as wallpaper, full colours for the tenants
export const walnutShellRooms: PatternGenerator = {
  name: 'walnut-shell-rooms',
  displayName: 'Walnut Shell Rooms',
  description:
    'Open the walnuts and somebody is at home: a mouse in the bath, a wedding, a very small school, a scarf that grows into the next room, a sailor in half a shell, and a squirrel that knocks politely with a hammer.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const nutSize = getParam(options, paramDefs, 'nutSize');
    const openings = getParam(options, paramDefs, 'openings');
    const tenants = getParam(options, paramDefs, 'tenants');

    const look = lookOf(bg, fgColors);
    const { ink, night } = look;
    const [slideX, slideY, firstRoll] = rolls(forkRand(rand), 3);
    const order = mixed(KINDS, forkRand(rand));
    const nutAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openScene(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.44, 104, 0.011);

    const colors = look.brights;
    const green = look.single ? colors[1] : near(look, 125, night ? 0.4 : 0.52);
    const soil = look.single ? lerpColor(bg, night ? look.pale : ink, 0.1) : lerpColor(bg, green, night ? 0.16 : 0.24);
    pen.flat(soil, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [stepX, stepY] = [1.06, 0.98];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY];
    const rows = repeats(offY, stepY, halfY, 0.8);
    const xOf = (col: number, row: number) => offX + (col + (wrap(row, 2) ? 0.5 : 0)) * stepX;

    // Leaves in the gaps
    for (const row of rows) for (const col of repeats(offX, stepX, halfX, 1.2)) {
      const [turn, tone, there] = rolls(leafAt(row, col), 3);
      const [x, y] = [xOf(col, row) + stepX * 0.5, offY + row * stepY + stepY * 0.33];
      pen.at(x, y, 0.62, (p) => walnutLeaf(p, lerpColor(soil, green, 0.45 + tone * 0.55)), turn * TAU, false, 0.02);
      if (there < 0.5) pen.at(x, y - 0.06, 0.46, (p) => walnutLeaf(p, lerpColor(soil, green, 0.7 + tone * 0.3)), (turn + 0.4) * TAU, false, 0.025);
    }

    const nuts = rows.flatMap((row) => repeats(offX, stepX, halfX, 1.1).map((col) => ({ row, col })));
    for (const { row, col } of nuts) {
      const [jx, jy, tilt, open, one, two, tone] = rolls(nutAt(row, col), 7);
      const serial = col + row * 5 + Math.floor(firstRoll * order.length);
      const kind = order[wrap(serial, order.length)];
      const nutBrown = look.single ? toned(look, colors[0], night ? 0.5 + tone * 0.2 : 0.4 + tone * 0.2) : lerpColor(near(look, 24, night ? 0.44 : 0.46), near(look, 40, 0.62), 0.25 + tone * 0.5);
      const shell = distinct(soil, [nutBrown, toned(look, nutBrown, night ? 0.6 : 0.34)], 50);
      const house: House = { look, colors, wall: soil, serial: wrap(serial * 3 + row, 60), shell, rim: deep(look, shell, 0.42) };
      const [x, y] = [xOf(col, row) + (jx - 0.5) * 0.06, offY + row * stepY + (jy - 0.5) * 0.06];
      if (Math.abs(x) > halfX + 0.75 || Math.abs(y) > halfY + 0.7) continue;
      pen.disc(withAlpha(ink, night ? 0.4 : 0.22), x + 0.03, y + 0.06, 0.5 * nutSize, 0.5 * nutSize);
      const lean = (tilt - 0.5) * 0.34;
      pen.at(x, y, nutSize, (p) => {
        if (kind < PAIRS.length && open < openings) openNut(p, house, [one < tenants, two < tenants], PAIRS[kind]);
        else if (kind === PAIRS.length) openNut(p, house, [true, true], null);
        else if (kind === PAIRS.length + 3) boat(p, house);
        else closedNut(p, house);
      }, kind === PAIRS.length + 3 ? lean * 0.3 : lean);
      if (kind === PAIRS.length + 2) {
        const fur = distinct(shell, [near(look, 16, night ? 0.66 : 0.42), near(look, 16, 0.3), look.pale, ink], 42);
        pen.at(x - 0.35, y + 0.46, 0.66, (p) => squirrel(p, house, fur), 0, false, 0.016);
        for (const [dx, dy] of [[0.02, -0.12], [0.1, -0.2], [0.13, -0.06]]) pen.line(look.pale, 0.014, [x + dx, y + dy + 0.02], [x + dx + 0.04, y + dy - 0.02]);
      }
    }
    ctx.restore();
  },
};
