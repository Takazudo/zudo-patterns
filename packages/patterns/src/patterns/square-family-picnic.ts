import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'squareSize', label: 'Square Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'relatives', label: 'Relatives', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'picnic', label: 'Picnic', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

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

// ── Relatives. Nothing here has an outline; one unit is the side of a grown-up square. ─────────

interface Cloth {
  ink: string;
  pale: string;
  shadow: string;
  /** Which way the shadows fall in this scene, 1 or -1 */
  sun: number;
  /** Colours for bodies, all clear on the ground */
  tones: readonly string[];
}

type Limbs = readonly (readonly Dot[])[];
interface Face {
  x: number;
  y: number;
  size?: number;
  mood?: 'smile' | 'happy' | 'sleep' | 'oh' | 'flat' | 'sad' | 'wink';
  look?: number;
  turn?: number;
}

function face(pen: Pen, on: string, cloth: Cloth, { x, y, size = 1, mood = 'smile', look: away = 0, turn = 0 }: Face) {
  const color = distinct(on, [cloth.ink, cloth.pale], 110);
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      const ex = s * 0.13 + away * 0.05;
      if (mood === 'happy') p.arc(color, 0.034, ex, 0.02, 0.045, Math.PI, TAU);
      else if (mood === 'sleep' || (mood === 'wink' && s > 0)) p.arc(color, 0.034, ex, -0.02, 0.045, 0, Math.PI);
      else p.disc(color, ex, 0, 0.036, 0.046);
    }
    const mx = away * 0.07;
    if (mood === 'oh') p.disc(color, mx, 0.15, 0.036, 0.046);
    else if (mood === 'flat' || mood === 'sleep') p.line(color, 0.032, [mx - 0.05, 0.13], [mx + 0.05, 0.13]);
    else if (mood === 'sad') p.arc(color, 0.032, mx, 0.19, 0.07, Math.PI * 1.2, Math.PI * 1.8);
    else p.arc(color, 0.032, mx, 0.07, 0.08, 0.2 * Math.PI, 0.8 * Math.PI);
  }, turn);
}

const limbs = (pen: Pen, color: string, lines: Limbs, width = 0.042) => {
  for (const line of lines) {
    if (line.length > 2) pen.curve(color, width, line);
    else pen.line(color, width, ...line);
  }
};
/** Two legs with small feet that stand on y = 0 */
const legs = (pen: Pen, color: string, top: number, at: readonly number[] = [-0.18, 0.18]) => {
  for (const x of at) pen.line(color, 0.042, [x, top], [x, -0.015], [x + 0.08, -0.015]);
};
/** Everybody throws the same long shadow down to the right */
const shade = (pen: Pen, cloth: Cloth, x: number, y: number, w: number, h: number) =>
  pen.facet(cloth.shadow, [x - w / 2, y], [x + w / 2, y], [x + w / 2 + cloth.sun * h * 0.62, y + h * 0.34], [x - w / 2 + cloth.sun * h * 0.62, y + h * 0.34]);

type Act = (pen: Pen, cloth: Cloth, tone: (i: number) => string, full: boolean, food: boolean) => void;

/** The scenes reach from about -1.3 to 1.3 and stand on y = 0 */
const ACTS: readonly Act[] = [
  // Father is a little crooked, so everything on him slides
  (pen, cloth, tone, full, food) => {
    shade(pen, cloth, -0.25, 0, 0.9, 1.1);
    legs(pen, cloth.ink, -0.3, [-0.5, -0.12]);
    pen.at(-0.3, -0.66, 1, (p) => {
      p.flat(tone(0), -0.5, -0.5, 1, 1);
      p.flat(cloth.ink, -0.26, -0.61, 0.52, 0.11);
      p.flat(cloth.ink, -0.17, -0.8, 0.34, 0.2);
      face(p, tone(0), cloth, { x: 0.05, y: -0.12 });
      p.facet(distinct(tone(0), [tone(3), cloth.pale], 90), [0.05, 0.22], [-0.12, 0.13], [-0.12, 0.31]);
      p.facet(distinct(tone(0), [tone(3), cloth.pale], 90), [0.05, 0.22], [0.22, 0.13], [0.22, 0.31]);
    }, 0.15);
    limbs(pen, cloth.ink, [[[-0.78, -0.6], [-0.98, -0.45], [-0.96, -0.24]], [[0.18, -0.55], [0.42, -0.62], [0.58, -0.86]]]);
    // The basket is one of the family as well
    if (food) {
      pen.flat(tone(4), -1.14, -0.24, 0.36, 0.24);
      pen.arc(tone(4), 0.04, -0.96, -0.24, 0.14, Math.PI, TAU);
    }
    if (full) {
      shade(pen, cloth, 0.86, 0, 0.5, 0.6);
      legs(pen, cloth.ink, -0.2, [0.76, 0.96]);
      pen.flat(tone(1), 0.62, -0.66, 0.5, 0.5);
      face(pen, tone(1), cloth, { x: 0.86, y: -0.45, size: 0.8, mood: 'happy', look: -1 });
      limbs(pen, cloth.ink, [[[0.63, -0.5], [0.58, -0.7], [0.58, -0.86]], [[1.11, -0.4], [1.24, -0.3], [1.22, -0.16]]]);
    }
  },
  // The twins fit together
  (pen, cloth, tone, full) => {
    shade(pen, cloth, 0, 0, 1.4, 1.2);
    legs(pen, cloth.ink, -0.3, [-0.5, -0.24, 0.24, 0.5]);
    const top = -1.2;
    const corner: Dot[] = [[-0.7, top], [0.18, top], [0.18, top + 0.32], [-0.1, top + 0.32], [-0.1, top + 0.62], [-0.1, -0.22], [-0.7, -0.22]];
    pen.facet(tone(0), ...corner);
    pen.facet(tone(1), [0.7, -0.22], [-0.06, -0.22], [-0.06, top + 0.36], [0.22, top + 0.36], [0.22, top], [0.7, top]);
    face(pen, tone(0), cloth, { x: -0.38, y: -0.88, mood: 'happy', look: 1 });
    face(pen, tone(1), cloth, { x: 0.4, y: -0.62, mood: 'happy', look: -1 });
    limbs(pen, cloth.ink, [[[-0.7, -0.62], [-0.95, -0.74], [-1.02, -0.98]], [[0.7, -0.62], [0.95, -0.74], [1.02, -0.98]]]);
    if (full) {
      pen.flat(tone(3), -1.14, -1.1, 0.24, 0.12);
      pen.flat(tone(3), 0.9, -1.1, 0.24, 0.12);
    }
  },
  // Grandmother is nearly round by now and knits a square
  (pen, cloth, tone, full, food) => {
    shade(pen, cloth, -0.2, 0, 0.9, 1);
    pen.line(cloth.ink, 0.05, [-0.76, 0], [-0.62, -0.4], [-0.78, -1.04]);
    pen.line(cloth.ink, 0.05, [0.3, 0], [0.18, -0.4]);
    pen.flat(cloth.ink, -0.7, -0.32, 0.98, 0.07, 0.03);
    limbs(pen, cloth.ink, [[[-0.02, -0.3], [0.32, -0.32], [0.36, -0.02], [0.46, -0.02]], [[-0.2, -0.3], [0.18, -0.26], [0.2, -0.02], [0.3, -0.02]]]);
    pen.flat(tone(0), -0.68, -1.22, 0.96, 0.92, 0.36);
    pen.disc(cloth.pale, -0.2, -1.27, 0.2, 0.17);
    face(pen, tone(0), cloth, { x: -0.14, y: -0.88, mood: 'happy' });
    const rim = distinct(tone(0), [cloth.ink, cloth.pale], 110);
    for (const s of [-1, 1]) pen.stroke(rim, 0.022, (c) => c.arc(-0.14 + s * 0.13, -0.88, 0.09, 0, TAU));
    limbs(pen, cloth.ink, [[[-0.5, -0.66], [-0.2, -0.5], [0.1, -0.56]], [[0.26, -0.7], [0.4, -0.56], [0.3, -0.5]]]);
    const wool = distinct(tone(0), [tone(2), cloth.pale], 90);
    pen.flat(wool, 0.04, -0.52, 0.3, 0.3);
    pen.line(cloth.ink, 0.025, [-0.06, -0.62], [0.24, -0.46]);
    pen.line(cloth.ink, 0.025, [0.44, -0.62], [0.14, -0.46]);
    if (food) {
      pen.curve(wool, 0.026, [[0.32, -0.24], [0.56, -0.1], [0.74, 0.08], [0.92, -0.06]]);
      pen.flat(wool, 0.86, -0.22, 0.24, 0.24, 0.07);
    }
    if (full) {
      shade(pen, cloth, 0.98, -0.22, 0.28, 0.3);
      pen.at(0.98, -0.36, 1, (p) => {
        p.flat(tone(3), -0.15, -0.15, 0.3, 0.3);
        face(p, tone(3), cloth, { x: 0, y: -0.02, size: 0.56, mood: 'oh', look: -1 });
      }, -0.1);
    }
  },
  // A triangle has been invited and does not know how to sit
  (pen, cloth, tone, full) => {
    shade(pen, cloth, -0.72, 0, 0.54, 0.55);
    pen.flat(tone(1), -1.02, -0.58, 0.58, 0.58);
    face(pen, tone(1), cloth, { x: -0.7, y: -0.36, size: 0.9, mood: 'oh', look: 1 });
    limbs(pen, cloth.ink, [[[-0.5, -0.02], [-0.28, -0.12], [-0.2, -0.01], [-0.12, -0.01]], [[-0.44, -0.28], [-0.26, -0.36], [-0.22, -0.5]]]);
    shade(pen, cloth, 0.3, 0, 0.3, 0.9);
    pen.at(0.34, -0.03, 1, (p) => {
      p.facet(tone(0), [0, 0], [-0.52, -0.9], [0.52, -0.9]);
      face(p, tone(0), cloth, { x: 0, y: -0.66, mood: 'sad' });
      limbs(p, cloth.ink, [[[-0.34, -0.58], [-0.56, -0.62], [-0.7, -0.84]], [[0.34, -0.58], [0.6, -0.54], [0.76, -0.7]], [[-0.1, -0.2], [-0.3, -0.24], [-0.38, -0.08]], [[0.1, -0.2], [0.3, -0.28], [0.44, -0.16]]]);
    }, 0.17);
    if (full) {
      shade(pen, cloth, 1.14, 0, 0.36, 0.36);
      pen.flat(tone(3), 0.96, -0.36, 0.36, 0.36);
      face(pen, tone(3), cloth, { x: 1.12, y: -0.22, size: 0.62, mood: 'happy', look: -1 });
    }
  },
  // The blanket is a cousin, and there is a feast on him
  (pen, cloth, tone, full, food) => {
    const a = tone(0);
    pen.facet(cloth.shadow, [-1.02, 0.1], [1.1, 0.1], [1.1 + cloth.sun * 0.32, 0.22], [-1.02 + cloth.sun * 0.32, 0.22]);
    pen.facet(a, [-0.86, -0.78], [0.98, -0.78], [1.18, 0.1], [-1.1, 0.1]);
    pen.facet(distinct(a, [lerpColor(a, cloth.pale, 0.5), cloth.pale], 50), [-0.77, -0.7], [0.9, -0.7], [1.06, 0.02], [-0.98, 0.02], [-1.02, 0.1], [1.18, 0.1], [0.98, -0.78], [-0.86, -0.78]);
    face(pen, a, cloth, { x: -0.6, y: -0.34, mood: 'flat', look: 1 });
    limbs(pen, cloth.ink, [[[-0.86, -0.78], [-1.04, -0.86], [-1.18, -0.78]], [[-1.1, 0.1], [-1.24, 0.12], [-1.34, 0.04]]]);
    pen.flat(tone(2), 0.0, -0.76, 0.3, 0.3);
    pen.facet(cloth.pale, [0.0, -0.76], [0.3, -0.76], [0.3, -0.7], [0.24, -0.63], [0.18, -0.7], [0.12, -0.6], [0.06, -0.7], [0, -0.65]);
    pen.disc(tone(4), 0.15, -0.8, 0.055);
    if (food) {
      pen.facet(tone(4), [0.42, -0.24], [0.78, -0.24], [0.42, -0.52]);
      pen.facet(cloth.pale, [0.42, -0.31], [0.69, -0.31], [0.6, -0.38], [0.42, -0.38]);
      for (const x of [-0.16, 0.02, 0.2]) pen.flat(tone(3), x, -0.2, 0.11, 0.11);
    }
    if (full) {
      pen.at(0.98, -0.72, 1, (p) => {
        limbs(p, cloth.ink, [[[-0.1, -0.05], [-0.3, -0.02], [-0.36, 0.1]]]);
        p.flat(tone(1), -0.18, -0.46, 0.44, 0.44);
        face(p, tone(1), cloth, { x: 0.02, y: -0.28, size: 0.7, mood: 'happy', look: -1 });
        limbs(p, cloth.ink, [[[-0.17, -0.2], [-0.32, -0.16], [-0.4, -0.04]]]);
      });
    }
  },
  // Hide and seek is hard when all lie flat on their sides
  (pen, cloth, tone, full) => {
    pen.disc(cloth.shadow, 0.3, 0.06, 0.8, 0.09);
    pen.flat(cloth.ink, 0.12, -0.5, 0.13, 0.5);
    pen.flat(tone(2), -0.4, -1.5, 1.16, 1.04);
    for (const [x, y] of [[-0.2, -1.26], [0.4, -1.3], [0.12, -0.98], [0.52, -0.82]]) pen.flat(tone(4), x, y, 0.1, 0.1);
    pen.at(0.52, -0.2, 1, (p) => {
      p.flat(tone(1), -0.2, -0.2, 0.42, 0.4);
      face(p, tone(1), cloth, { x: 0.05, y: -0.03, size: 0.66, mood: 'happy' });
    });
    pen.flat(cloth.ink, 0.12, -0.5, 0.2, 0.5);
    if (full) {
      shade(pen, cloth, -0.8, 0, 0.56, 0.6);
      legs(pen, cloth.ink, -0.2, [-0.92, -0.68]);
      pen.flat(tone(0), -1.1, -0.76, 0.6, 0.6);
      limbs(pen, cloth.ink, [[[-1.08, -0.4], [-1.24, -0.5], [-0.98, -0.6]], [[-0.52, -0.4], [-0.4, -0.52], [-0.64, -0.6]]]);
      const cover = distinct(tone(0), [cloth.ink, cloth.pale], 110);
      pen.flat(cover, -1.02, -0.65, 0.16, 0.07);
      pen.flat(cover, -0.76, -0.65, 0.16, 0.07);
      pen.arc(cover, 0.03, -0.81, -0.48, 0.07, 0.4, Math.PI - 0.4);
    }
  },
  // Uncle is very long and has to be folded for the photograph
  (pen, cloth, tone, full) => {
    shade(pen, cloth, -0.66, 0, 0.36, 1.5);
    legs(pen, cloth.ink, -0.2, [-0.78, -0.56]);
    pen.flat(tone(0), -0.86, -1.6, 0.4, 1.44);
    pen.flat(deep(pen.look, tone(0), 0.24), -0.46, -1.6, 0.42, 0.36);
    face(pen, deep(pen.look, tone(0), 0.24), cloth, { x: -0.22, y: -1.46, size: 0.8, mood: 'smile', turn: 0 });
    limbs(pen, cloth.ink, [[[-0.86, -1.0], [-1.08, -0.84], [-1.0, -0.62]], [[-0.46, -1.0], [-0.26, -0.86], [-0.34, -0.66]]]);
    if (full) {
      shade(pen, cloth, 0.74, 0, 0.5, 0.7);
      legs(pen, cloth.ink, -0.18, [0.66, 0.9]);
      pen.flat(tone(1), 0.52, -0.68, 0.54, 0.54);
      pen.flat(cloth.ink, 0.26, -0.62, 0.36, 0.26, 0.03);
      pen.disc(cloth.pale, 0.38, -0.49, 0.08);
      pen.disc(cloth.ink, 0.38, -0.49, 0.04);
      limbs(pen, cloth.ink, [[[1.06, -0.36], [1.2, -0.56], [1.14, -0.8]]]);
      const on = distinct(tone(1), [cloth.ink, cloth.pale], 110);
      pen.arc(on, 0.03, 0.9, -0.44, 0.05, Math.PI, TAU);
      pen.arc(on, 0.03, 0.82, -0.32, 0.08, 0.5, Math.PI - 0.5);
    }
  },
  // The youngest one flies a kite, which is an aunt
  (pen, cloth, tone, full, food) => {
    shade(pen, cloth, -0.8, 0, 0.42, 0.45);
    legs(pen, cloth.ink, -0.18, [-0.9, -0.7]);
    pen.curve(cloth.ink, 0.022, [[-0.48, -0.5], [-0.2, -0.54], [0.2, -0.8], [0.52, -1.12]]);
    pen.flat(tone(1), -1.02, -0.58, 0.44, 0.44);
    face(pen, tone(1), cloth, { x: -0.78, y: -0.42, size: 0.7, mood: 'happy', look: 1 });
    limbs(pen, cloth.ink, [[[-0.6, -0.36], [-0.5, -0.38], [-0.46, -0.5]]]);
    pen.at(0.66, -1.24, 1, (p) => {
      if (food) {
        p.curve(cloth.ink, 0.022, [[0.04, 0.4], [0.24, 0.6], [0.08, 0.8], [0.3, 0.98]]);
        for (const [x, y] of [[0.2, 0.58], [0.1, 0.78], [0.28, 0.96]]) p.at(x, y, 1, (q) => q.flat(tone(3), -0.06, -0.06, 0.12, 0.12), 0.5);
      }
      p.facet(tone(0), [0, -0.44], [0.44, 0], [0, 0.44], [-0.44, 0]);
      p.facet(deep(p.look, tone(0), 0.2), [0, -0.44], [0.44, 0], [0, 0.44]);
      face(p, tone(0), cloth, { x: 0, y: -0.02, size: 0.9, mood: 'oh' });
    }, 0.12);
    if (full) {
      shade(pen, cloth, 0.3, 0, 0.3, 0.3);
      pen.flat(tone(4), 0.16, -0.32, 0.32, 0.32);
      face(pen, tone(4), cloth, { x: 0.32, y: -0.2, size: 0.56, mood: 'sleep' });
    }
  },
  // The teenagers prefer to stand on one corner
  (pen, cloth, tone, full) => {
    shade(pen, cloth, -0.5, 0, 0.3, 1);
    pen.facet(tone(0), [-0.5, 0], [0.0, -0.5], [-0.5, -1], [-1, -0.5]);
    face(pen, tone(0), cloth, { x: -0.5, y: -0.56, mood: 'flat' });
    const band = distinct(tone(0), [cloth.ink, cloth.pale], 110);
    pen.arc(band, 0.05, -0.5, -0.54, 0.29, Math.PI * 1.02, Math.PI * 1.98);
    for (const s of [-1, 1]) pen.flat(band, -0.5 + s * 0.29 - 0.06, -0.58, 0.12, 0.18, 0.05);
    limbs(pen, cloth.ink, [[[-0.85, -0.36], [-0.98, -0.2], [-0.84, -0.1]], [[-0.15, -0.36], [0, -0.2], [-0.14, -0.1]]]);
    if (full) {
      shade(pen, cloth, 0.62, 0, 0.3, 0.8);
      pen.facet(tone(1), [0.62, 0], [1.02, -0.4], [0.62, -0.8], [0.22, -0.4]);
      face(pen, tone(1), cloth, { x: 0.62, y: -0.45, size: 0.86, mood: 'wink', look: -1 });
      limbs(pen, cloth.ink, [[[0.92, -0.3], [1.1, -0.3], [1.16, -0.54]], [[0.32, -0.3], [0.18, -0.16], [0.3, -0.06]]]);
    }
  },
  // Mother pours tea; nobody spills on the cousin
  (pen, cloth, tone, full, food) => {
    shade(pen, cloth, -0.5, 0, 0.8, 0.95);
    legs(pen, cloth.ink, -0.2, [-0.68, -0.34]);
    pen.flat(tone(0), -0.92, -1.0, 0.84, 0.84);
    pen.facet(tone(3), [-0.92, -1.0], [-0.08, -1.0], [-0.5, -1.36]);
    face(pen, tone(0), cloth, { x: -0.44, y: -0.68, mood: 'smile', look: 1 });
    limbs(pen, cloth.ink, [[[-0.08, -0.6], [0.12, -0.56], [0.22, -0.72]], [[-0.92, -0.56], [-1.1, -0.44], [-1.04, -0.26]]]);
    pen.at(0.32, -0.8, 1, (p) => {
      p.flat(tone(4), -0.13, -0.13, 0.28, 0.26);
      p.flat(tone(4), -0.05, -0.18, 0.12, 0.05);
      p.facet(tone(4), [0.14, 0.0], [0.3, -0.12], [0.3, -0.05], [0.14, 0.1]);
    }, 0.4);
    if (food) pen.curve(tone(3), 0.03, [[0.63, -0.76], [0.72, -0.62], [0.72, -0.42]]);
    if (full) {
      shade(pen, cloth, 0.78, 0, 0.5, 0.36);
      pen.flat(cloth.pale, 0.54, -0.36, 0.44, 0.36);
      pen.arc(cloth.pale, 0.05, 0.99, -0.2, 0.09, -Math.PI / 2, Math.PI / 2);
      face(pen, cloth.pale, cloth, { x: 0.76, y: -0.22, size: 0.7, mood: 'oh' });
    }
  },
  // Grandfather lost a corner to the scissors, and a dice has to hear about it
  (pen, cloth, tone, full) => {
    shade(pen, cloth, -0.4, 0, 0.8, 0.9);
    legs(pen, cloth.ink, -0.2, [-0.58, -0.24]);
    pen.facet(tone(0), [-0.84, -1.0], [-0.24, -1.0], [-0.24, -0.86], [-0.12, -0.86], [-0.12, -0.72], [0, -0.72], [0, -0.16], [-0.84, -0.16]);
    face(pen, tone(0), cloth, { x: -0.44, y: -0.72, mood: 'smile', look: 1 });
    pen.facet(cloth.pale, [-0.64, -0.6], [-0.22, -0.6], [-0.3, -0.42], [-0.56, -0.42]);
    limbs(pen, cloth.ink, [[[0, -0.5], [0.2, -0.56], [0.3, -0.78]], [[-0.84, -0.5], [-1.02, -0.36], [-1.0, -0.02]]]);
    pen.line(cloth.ink, 0.04, [-1.08, -0.4], [-1.0, -0.44], [-1.0, 0]);
    if (full) {
      shade(pen, cloth, 0.72, 0, 0.5, 0.5);
      pen.facet(deep(pen.look, tone(1), 0.26), [0.96, 0], [1.1, -0.1], [1.1, -0.6], [0.96, -0.5]);
      pen.facet(lerpColor(tone(1), cloth.pale, 0.36), [0.46, -0.5], [0.6, -0.6], [1.1, -0.6], [0.96, -0.5]);
      pen.flat(tone(1), 0.46, -0.5, 0.5, 0.5);
      face(pen, tone(1), cloth, { x: 0.69, y: -0.32, size: 0.8, mood: 'oh', look: -1 });
    }
  },
];

const ACROSS = 3.05;
const DOWN = 2.12;

// scheme-mode: semantic — bg is the lawn, foregrounds are the family
export const squareFamilyPicnic: PatternGenerator = {
  name: 'square-family-picnic',
  displayName: 'Square Family Picnic',
  description:
    'A family of squares goes on a picnic in flat bold colours: father is a little crooked, the twins fit together, grandmother is nearly round, the blanket is a cousin, and an invited triangle does not know how to sit.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const squareSize = getParam(options, paramDefs, 'squareSize');
    const relatives = getParam(options, paramDefs, 'relatives');
    const picnic = getParam(options, paramDefs, 'picnic');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.18, 38);
    const [slideX, slideY, first, hue, strideRoll] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tones = single ? [0.36, 0.56, 0.74, 0.16].map((level) => toned(look, look.brights[0], night ? 1.02 - level * 0.7 : level)) : look.brights;
    const clear = tones.filter((color) => contrastRatio(color, bg) >= 1.45);
    const cloth: Cloth = {
      ink: night ? pale : ink,
      pale: night ? ink : pale,
      sun: 1,
      shadow: night ? lerpColor(bg, '#000000', 0.45) : lerpColor(bg, ink, 0.13),
      tones: clear.length > 0 ? clear : [ink],
    };
    // On a pale lawn the pale things need a tint
    const paper = lerpColor(pale, tones[Math.floor(hue * tones.length)], 0.08);
    if (!night) cloth.pale = contrastRatio(paper, bg) < 1.12 ? '#ffffff' : paper;
    else cloth.pale = lerpColor(ink, bg, 0.2);

    const stride = pick([1, 3, 4, 5], strideRoll);
    const offX = (slideX - 0.5) * ACROSS;
    const offY = 0.75 + (slideY - 0.5) * 1.1;
    const count = ACTS.length;
    const [r0, r1] = [Math.floor((-halfY - offY) / DOWN) - 1, Math.ceil((halfY - offY) / DOWN) + 1];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * DOWN;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      const grown: (() => void)[] = [];
      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        const [flip, more, food, start, dx, dy, tuft, size] = rolls(placeAt(row, col), 8);
        const [px, py] = [x + (dx - 0.5) * 0.24, y + (dy - 0.5) * 0.24];
        if (px + 1.9 < -halfX || px - 1.9 > halfX || py + 0.6 < -halfY || py - 2 > halfY) continue;
        const [gx, gy] = [x + ACROSS * 0.5, y + 0.18 + tuft * 0.3];
        const grass = lerpColor(bg, cloth.tones[Math.floor(start * cloth.tones.length)], 0.5);
        // On top of the shadows
        grown.push(() => {
          // A snack in the grass, on a cloth of its own
          if (((tuft * 7) % 1) < picnic) pen.at(gx, gy, 0.72, (p) => {
            const own = cloth.tones[Math.floor(size * cloth.tones.length)];
            p.facet(lerpColor(bg, own, 0.45), [-0.4, -0.2], [0.36, -0.2], [0.46, 0.12], [-0.5, 0.12]);
            p.facet(lerpColor(bg, own, 0.75), [0, -0.2], [0.36, -0.2], [0.41, -0.04], [0, -0.04]);
            p.facet(lerpColor(bg, own, 0.75), [-0.45, -0.04], [0, -0.04], [0, 0.12], [-0.5, 0.12]);
            const snack = distinct(own, [...cloth.tones, cloth.ink], 100);
            if (flip < 0.5) {
              p.flat(snack, -0.24, -0.26, 0.26, 0.22);
              p.disc(snack, 0.2, -0.08, 0.09);
              p.line(cloth.ink, 0.03, [0.2, -0.16], [0.24, -0.24]);
            } else {
              p.facet(snack, [-0.26, -0.06], [0.06, -0.06], [-0.1, -0.32]);
              p.flat(cloth.ink, 0.14, -0.32, 0.1, 0.32, 0.02);
            }
          });
          // Otherwise square flowers
          else for (const [k, high] of [[-0.1, 0.17], [0.06, 0.28]]) {
            pen.line(grass, 0.025, [gx + k, gy], [gx + k, gy - high]);
            pen.flat(grass, gx + k - 0.055, gy - high - 0.06, 0.11, 0.11);
          }
        });
        const serial = wrap((col + row * 5) * stride + Math.floor(first * count), count);
        const begin = Math.floor(start * cloth.tones.length);
        const n = cloth.tones.length;
        const tone = (i: number) => (n === 1 && i % 2 ? lerpColor(cloth.tones[0], pale, 0.3 + (i % 3) * 0.12) : cloth.tones[(begin + i) % n]);
        pen.at(px, py, squareSize * (0.96 + size * 0.1), (p) => ACTS[serial](p, { ...cloth, sun: flip < 0.5 ? -1 : 1 }, tone, more < relatives, food < picnic), 0, flip < 0.5);
      }
      for (const draw of grown) draw();
    }
    ctx.restore();
  },
};
