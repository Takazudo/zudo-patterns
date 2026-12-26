import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'helperCount', label: 'Helper Count', min: 1, max: 5, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'tilt', label: 'Tilt', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Colours for many things ─────────

/** At least six clothes colours that differ from each other, whatever the palette holds */
function poolOf(look: Look): string[] {
  const levels = look.single ? [0.3, 0.52, 0.72, 0.4, 0.84, 0.62] : [0.5, 0.66, 0.4, 0.58, 0.74, 0.46];
  const count = Math.max(6, look.brights.length);
  return Array.from({ length: count }, (_, i) => toned(look, look.brights[i % look.brights.length], levels[(i + Math.floor(i / look.brights.length)) % levels.length]));
}

interface Scene {
  look: Look;
  pen: Pen;
  /** Half the picture, in units */
  halfX: number;
  halfY: number;
  pool: string[];
}
/** Puts the origin into the middle of the picture and scales it. The caller restores the context. */
function openScene(ctx: Ctx, options: PatternOptions, bg: string, fgColors: readonly string[], unit: number, rim: number): Scene {
  const look = lookOf(bg, fgColors);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { look, pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, pool: poolOf(look) };
}
const single = (look: Look) => look.single;

// ── Shapes with legs. They stand on y = 0 and are about one unit high. ─────────

type Form = 'square' | 'circle' | 'triangle' | 'bar' | 'half';
type Gaze = 'left' | 'right' | 'up' | 'down' | 'shut' | 'us';
interface Actor {
  form: Form;
  color: string;
  size: number;
  /** Turned by this angle about the feet */
  lean?: number;
  gaze?: Gaze;
  mood?: 'smile' | 'sad' | 'open' | 'none';
  /** Ends of the arms, from the middle of the shape */
  arms?: readonly Dot[];
  walk?: boolean;
  /** The triangle has given a corner away */
  cut?: boolean;
  /** Sits, so there are no legs to see */
  sits?: boolean;
}
const LEG = 0.17;

function outline(c: Ctx, form: Form, cut: boolean) {
  if (form === 'square') c.rect(-0.5, -1, 1, 1);
  else if (form === 'circle') c.arc(0, -0.55, 0.55, 0, TAU);
  else if (form === 'bar') c.rect(-0.2, -1.9, 0.4, 1.9);
  else if (form === 'half') {
    c.arc(0, 0, 0.62, Math.PI, TAU);
    c.closePath();
  } else {
    if (cut) {
      c.moveTo(-0.17, -0.8);
      c.lineTo(0.17, -0.8);
    } else c.moveTo(0, -1.12);
    c.lineTo(0.66, 0);
    c.lineTo(-0.66, 0);
    c.closePath();
  }
}

function actor(pen: Pen, x: number, y: number, { form, color, size, lean = 0, gaze = 'us', mood = 'smile', arms = [], walk = false, cut = false, sits = false }: Actor, ink: string, white: string) {
  const thin = 0.055 / size;
  const foot = sits ? 0 : LEG / size;
  pen.at(x, y, size, (p) => {
    const spread = form === 'bar' ? 0.1 : form === 'circle' ? 0.16 : 0.24;
    if (!sits) for (const s of [-1, 1]) {
      const step = walk ? s * 0.1 / size : 0;
      p.line(ink, thin, [s * spread, -foot - 0.04], [s * spread + step, 0], [s * spread + step + 0.09 / size, 0]);
    }
    p.at(0, -foot, 1, (q) => {
      const middle: Dot = form === 'bar' ? [0, -1.18] : form === 'half' ? [0, -0.26] : form === 'triangle' ? [0, -0.36] : [0, -0.5];
      const half = form === 'bar' ? 0.2 : form === 'triangle' ? 0.38 : 0.5;
      for (const [ax, ay] of arms) q.line(ink, thin, [Math.sign(ax || 1) * half * 0.94, middle[1] + 0.06], [ax, ay]);
      q.form(color, (c) => outline(c, form, cut), 0);
      // Face
      const wide = form === 'bar' ? 0.095 : 0.15;
      const [gx, gy] = [gaze === 'left' ? -1 : gaze === 'right' ? 1 : 0, gaze === 'up' ? -1 : gaze === 'down' ? 1 : 0];
      const [fx, fy] = [middle[0] + gx * (form === 'bar' ? 0.03 : 0.15), middle[1] - 0.06 + gy * 0.07];
      const dark = distinct(color, [ink, white], 120);
      for (const s of [-1, 1]) {
        if (gaze === 'shut') q.arc(dark, 0.05, fx + s * wide, fy, 0.065, 0.1, Math.PI - 0.1);
        else q.disc(dark, fx + s * wide, fy, 0.05, 0.068);
      }
      const my = fy + 0.18;
      if (mood === 'smile') q.arc(dark, 0.045, fx, my - 0.07, 0.1, 0.35, Math.PI - 0.35);
      else if (mood === 'sad') q.arc(dark, 0.045, fx, my + 0.09, 0.09, Math.PI + 0.45, TAU - 0.45);
      else if (mood === 'open') q.disc(dark, fx, my, 0.045, 0.06);
    });
  }, lean);
}

function suitcase(pen: Pen, x: number, y: number, color: string, ink: string, size = 1) {
  pen.at(x, y, size, (p) => {
    p.arc(ink, 0.045, 0, -0.33, 0.085, Math.PI, TAU);
    p.flat(color, -0.23, -0.34, 0.46, 0.34, 0.03);
    for (const k of [-0.13, 0.09]) p.flat(ink, k, -0.34, 0.045, 0.34);
  });
}

interface Company {
  red: string;
  blue: string;
  yellow: string;
  ink: string;
  white: string;
  wall: string;
  /** Shapes a little larger or smaller */
  size: number;
  helpers: number;
  lean: (k: number) => number;
}

/** Each scene stands on y = 0 and is about 3 wide and 2.1 high */
const SCENES: readonly ((pen: Pen, set: Company) => void)[] = [
  // The circles point in all directions
  (pen, { red, blue, yellow, ink, white, size, helpers, lean }) => {
    const act = (x: number, a: Actor) => actor(pen, x, 0, a, ink, white);
    const ways: readonly (readonly [number, number, number, string, Gaze, readonly Dot[]])[] = [
      [0.52, 0, 1.02, blue, 'left', [[-0.92, -0.86]]],
      [1.4, 0, 0.56, yellow, 'right', [[1.1, -0.72]]],
      [-0.26, 0, 0.44, ink, 'down', [[0.95, -0.1]]],
      [0.6, 1, 0.42, yellow, 'up', [[0.72, -1.5]]],
      [-1.52, 0, 0.42, ink, 'up', [[-0.7, -1.4]]],
    ];
    for (const [i, [x, above, s, color, gaze, arms]] of ways.slice(0, helpers).entries()) {
      actor(pen, x, -above * (1.12 * size + LEG), { form: 'circle', color, size: s * size, gaze, arms, lean: above ? 0 : lean(i) * 0.5, mood: 'open' }, ink, white);
    }
    actor(pen, -0.92, 0, { form: 'square', color: red, size: 0.62 * size, gaze: 'right', mood: 'sad', lean: lean(6) * 0.4 }, ink, white);
    suitcase(pen, -1.26, 0.04, yellow, ink, 0.6);
  },
  // The blue bar has seen it yesterday
  (pen, { red, blue, yellow, ink, white, size, helpers, lean }) => {
    const act = (x: number, a: Actor) => actor(pen, x, 0, a, ink, white);
    act(0.38, { form: 'bar', color: blue, size: 0.86 * size, gaze: 'left', mood: 'open', lean: lean(0), arms: [[0.62, -0.92]] });
    // What he remembers
    const x = -0.52;
    for (const [bx, by, r] of [[0.02, -1.42, 0.05], [-0.12, -1.5, 0.075]]) pen.disc(white, bx, by, r);
    pen.flat(white, x - 0.62, -2.06, 0.96, 0.66, 0.2);
    pen.flat(ink, x - 0.42, -1.94, 0.56, 0.42);
    pen.flat(white, x - 0.37, -1.89, 0.46, 0.32);
    pen.flat(red, x - 0.28, -1.82, 0.16, 0.16);
    pen.disc(yellow, x - 0.02, -1.68, 0.075);
    act(-0.72, { form: 'square', color: red, size: 0.72 * size, gaze: 'right', mood: 'open', lean: lean(1) * 0.4 });
    suitcase(pen, -1.38, 0, yellow, ink, 0.7);
    if (helpers > 1) act(1.18, { form: 'half', color: yellow, size: 0.72 * size, gaze: 'left', mood: 'smile' });
    if (helpers > 3) actor(pen, 1.18, -(0.62 * 0.72 * size + LEG), { form: 'circle', color: ink, size: 0.36 * size, gaze: 'left', mood: 'open' }, ink, white);
  },
  // The triangle offers a corner
  (pen, { red, blue, yellow, ink, white, size, helpers, lean }) => {
    const act = (x: number, a: Actor) => actor(pen, x, 0, a, ink, white);
    act(0.5, { form: 'triangle', color: yellow, size: 1.3 * size, gaze: 'left', cut: true, lean: lean(0) * 0.4, arms: [[-0.72, -0.62]] });
    const [hx, hy] = [0.5 - 0.72 * 1.3 * size, -LEG - 0.62 * 1.3 * size];
    pen.at(hx, hy - 0.02, 1.3 * size, (p) => p.facet(yellow, [-0.17, 0], [0, -0.32], [0.17, 0]), -0.12);
    act(-0.94, { form: 'square', color: red, size: 0.66 * size, gaze: 'right', mood: 'open', lean: lean(2) * 0.4 });
    suitcase(pen, -1.54, 0, blue, ink, 0.66);
    if (helpers > 1) act(1.46, { form: 'triangle', color: blue, size: 0.5 * size, gaze: 'left', mood: 'open' });
    if (helpers > 3) act(-0.3, { form: 'triangle', color: ink, size: 0.36 * size, gaze: 'up', mood: 'smile' });
  },
  // The picture hangs over the hole
  (pen, { red, blue, yellow, ink, white, wall, size, helpers, lean }) => {
    const act = (x: number, a: Actor) => actor(pen, x, 0, a, ink, white);
    pen.at(0.52, -1.32, 1, (p) => {
      p.line(ink, 0.03, [-0.42, -0.5], [0, -0.72], [0.42, -0.5]);
      p.disc(ink, 0, -0.73, 0.045);
      p.flat(ink, -0.76, -0.52, 1.52, 1.04);
      p.flat(white, -0.68, -0.44, 1.36, 0.88);
      p.disc(blue, 0.38, -0.12, 0.24);
      p.facet(yellow, [-0.12, 0.44], [0.22, -0.02], [0.56, 0.44]);
      p.flat(ink, -0.6, 0.28, 0.5, 0.07);
      // Here somebody is missing
      p.form(wall, (c) => c.rect(-0.52, -0.3, 0.42, 0.42), 0);
      p.stroke(ink, 0.022, (c) => {
        c.setLineDash([0.07, 0.05]);
        c.rect(-0.52, -0.3, 0.42, 0.42);
      });
      p.ctx.setLineDash([]);
    }, lean(0) * 0.3);
    act(-0.78, { form: 'square', color: red, size: 0.66 * size, gaze: 'up', mood: 'open', lean: lean(1) * 0.3, arms: [[0.86, -1.02]] });
    suitcase(pen, -1.38, 0, yellow, ink, 0.7);
    if (helpers > 1) act(1.44, { form: 'bar', color: blue, size: 0.46 * size, gaze: 'left', mood: 'smile', lean: -lean(2) * 0.4 });
    if (helpers > 3) act(0.34, { form: 'half', color: ink, size: 0.5 * size, gaze: 'up', mood: 'smile' });
  },
  // A place for the night, under a half circle
  (pen, { red, blue, yellow, ink, white, size, helpers, lean }) => {
    const act = (x: number, a: Actor) => actor(pen, x, 0, a, ink, white);
    const s = 1.34 * size;
    for (const x of [-0.72, 0.86]) pen.flat(ink, x * size - 0.06, -0.98 * size, 0.12, 0.98 * size);
    pen.at(0.07 * size, -0.94 * size, s, (p) => {
      p.form(blue, (c) => {
        c.arc(0, 0, 0.72, Math.PI, TAU);
        c.closePath();
      }, 0);
      const dark = distinct(blue, [ink, white], 120);
      for (const k of [-1, 1]) p.disc(dark, k * 0.13, -0.32, 0.045, 0.06);
      p.arc(dark, 0.04, 0, -0.24, 0.09, 0.35, Math.PI - 0.35);
    });
    actor(pen, 0.1, 0, { form: 'square', color: red, size: 0.62 * size, gaze: 'shut', mood: 'none', lean: 0.12 + lean(0) * 0.2, sits: true }, ink, white);
    suitcase(pen, -0.42, 0, yellow, ink, 0.64);
    if (helpers > 1) act(1.46, { form: 'circle', color: yellow, size: 0.52 * size, gaze: 'left', mood: 'smile' });
    if (helpers > 3) act(-1.36, { form: 'triangle', color: ink, size: 0.56 * size, gaze: 'right', mood: 'open' });
  },
  // All of them walk along and ask
  (pen, { red, blue, yellow, ink, white, size, helpers, lean }) => {
    const act = (x: number, a: Actor) => actor(pen, x, 0, a, ink, white);
    act(1.16, { form: 'square', color: red, size: 0.76 * size, gaze: 'right', mood: 'open', walk: true, lean: 0.06 + lean(0) * 0.3, arms: [[-0.72, -0.32]] });
    suitcase(pen, 0.52, -0.06, blue, ink, 0.66);
    const train: readonly (readonly [number, Form, string, number])[] = [[-0.02, 'circle', yellow, 0.62], [-0.72, 'bar', blue, 0.6], [-1.26, 'triangle', ink, 0.54], [-1.74, 'half', yellow, 0.4]];
    for (const [i, [x, form, color, s]] of train.slice(0, helpers).entries()) act(x, { form, color, size: s * size, gaze: 'right', walk: true, lean: 0.05 + lean(i + 1) * 0.4, mood: i === 1 ? 'open' : 'smile' });
  },
  // The gap in this wall is not his either
  (pen, { red, blue, yellow, ink, white, wall, size, helpers, lean }) => {
    const act = (x: number, a: Actor) => actor(pen, x, 0, a, ink, white);
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      if (j === 1 && i === 1) continue;
      if (j === 3 && i > 2) continue;
      pen.flat([blue, yellow, blue, ink][wrap(i * 3 + j * 2, 4)], 0.04 + i * 0.42, -(j + 1) * 0.42, 0.4, 0.4);
    }
    pen.flat(deep(pen.look, wall, 0.1), 0.46, -0.84, 0.4, 0.4);
    act(-0.6, { form: 'square', color: red, size: 0.74 * size, gaze: 'right', mood: 'sad', lean: lean(0) * 0.3, arms: [[0.92, -0.62]] });
    suitcase(pen, -1.28, 0, yellow, ink, 0.7);
    if (helpers > 1) actor(pen, 0.46, -1.68, { form: 'circle', color: yellow, size: 0.4 * size, gaze: 'left', mood: 'open' }, ink, white);
    if (helpers > 3) actor(pen, 1.46, -1.26, { form: 'half', color: ink, size: 0.36 * size, gaze: 'left', mood: 'smile' }, ink, white);
  },
];

// scheme-mode: semantic — a red, a blue and a yellow of the palette with its ink, on pale fields
export const redSquareLost: PatternGenerator = {
  name: 'red-square-lost',
  displayName: 'Red Square Lost',
  description:
    'A red square with a suitcase has lost its picture and asks everyone: the circles point in all directions, a blue bar has seen it yesterday, a triangle offers a corner, and the picture hangs on, with a gap in it.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'shapeSize');
    const helpers = getParam(options, paramDefs, 'helperCount');
    const tilt = getParam(options, paramDefs, 'tilt');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.196, 40);
    const [slideX, slideY, first, fields] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const { look, pen, halfX, halfY } = openScene(ctx, options, bg, fgColors, unit, 0);
    const { single, night } = look;

    // On a dark ground the pale tone draws the legs
    const [ink, white] = night ? [look.pale, look.ink] : [look.ink, look.pale];
    const at = (k: number) => lerpColor(white, ink, k);
    const red = single ? at(0.96) : nearestHue(look.brights, 4);
    const rest = withoutColor(look.brights, red);
    const blue = single ? at(0.55) : distinct(red, [nearestHue(rest, 215), ...rest, at(0.55)], 80);
    const yellow = single ? at(0.36) : distinct(blue, [distinct(red, [nearestHue(rest, 46), ...rest, at(0.4)], 80), ...rest.filter((c) => c !== blue), at(0.4)], 80);
    const black = single ? at(0.76) : ink;
    const walls = single ? [0, 0.08, 0.15, 0.04].map(at) : [white, lerpColor(white, yellow, 0.24), lerpColor(white, blue, night ? 0.3 : 0.2), lerpColor(white, ink, night ? 0.12 : 0.07)];

    const wides = [3.7, 3.35, 3.95];
    const cycle = wides[0] + wides[1] + wides[2];
    const pitch = 2.62;
    const offY = halfY / getOversampleScale(options) - 0.16 - slideY * 0.2;
    pen.flat(walls[0], -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let row = Math.floor((-halfY - offY) / pitch); row * pitch + offY - pitch < halfY; row++) {
      const bottom = row * pitch + offY + 0.24;
      const shift = (slideX - 0.5) * cycle + wrap(row, 3) * 1.63;
      for (let n = Math.floor((-halfX - shift) / cycle) - 1; n * cycle + shift < halfX; n++) {
        let x = n * cycle + shift;
        for (let i = 0; i < 3; i++) {
          const wide = wides[wrap(i + row, 3)];
          const left = x;
          x += wide;
          if (left > halfX || x < -halfX) continue;
          const col = n * 3 + i;
          const own = rolls(cellAt(row, col), 12);
          const wall = walls[wrap(col + row * 2 + Math.floor(fields * 4), 4)];
          pen.flat(wall, left, bottom - pitch - 0.01, wide + 0.01, pitch + 0.02);
          pen.flat(lerpColor(wall, ink, 0.1), left, bottom - 0.52, wide + 0.01, 0.53);
          const scene = SCENES[wrap(col + row * 4 + Math.floor(first * 7), 7)];
          const lean = (k: number) => (own[2 + (k % 9)] - 0.5) * tilt * 0.75;
          pen.at((left + x) / 2, bottom - 0.26, 0.98, (p) => scene(p, { red, blue, yellow, ink: black, white, wall, size, helpers, lean }), 0, own[0] < 0.5);
        }
      }
    }
    ctx.restore();
  },
};
