import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';


const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripWidth', label: 'Strip Width', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loops', label: 'Loops', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'stories', label: 'Stories', min: 1, max: 8, step: 1, defaultValue: 8 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#6d4430'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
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
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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

// ── The stories. A frame is one unit wide and 0.72 high about (0, 0); `t` runs from 0 to 1 ─────────

const steelOf = ({ pale, ink }: Look) => lerpColor(pale, ink, 0.3);
const on = (r: number, turn: number, x = 0, y = 0): Dot => [x + Math.cos(turn) * r, y + Math.sin(turn) * r];
/** How far `t` has gone from `a` to `b`, 0 to 1, with a soft start and end */
const part = (t: number, a: number, b: number) => {
  const u = Math.max(0, Math.min(1, (t - a) / (b - a)));
  return u * u * (3 - 2 * u);
};
/** Eyes and a mouth on a small face */
function drawFace(pen: Pen, x: number, y: number, r: number, look2: number, open = false) {
  const { ink } = pen.look;
  for (const s of [-1, 1]) pen.disc(ink, x + look2 * r * 0.25 + s * r * 0.36, y - r * 0.1, r * 0.13, r * 0.17);
  if (open) pen.disc(ink, x + look2 * r * 0.25, y + r * 0.42, r * 0.16, r * 0.2);
  else pen.arc(ink, r * 0.1, x + look2 * r * 0.25, y + r * 0.2, r * 0.28, 0.4, Math.PI - 0.4);
}
function drawMouse(pen: Pen, x: number, y: number, size: number, fat: number, turn = 0) {
  const { look } = pen;
  const fur = steelOf(look);
  pen.at(x, y, size, (one) => {
    one.curve(near(look, 350, 0.6), 0.05, [[-0.34, 0.2], [-0.6, 0.26], [-0.74, 0.06], [-0.9, 0.12]]);
    one.ball(fur, -0.1, 0.06, 0.34 + fat * 0.16, 0.28 + fat * 0.2);
    one.ball(light(look, fur, 0.5), 0.0, 0.14 + fat * 0.06, 0.18 + fat * 0.12, 0.16 + fat * 0.12, 0, 0);
    for (const [ex, ey] of [[0.12, -0.36], [0.36, -0.38]]) {
      one.ball(fur, ex, ey, 0.15);
      one.disc(near(look, 350, 0.66), ex, ey, 0.085);
    }
    one.blob(fur, [[0.06, -0.24], [0.28, -0.34], [0.48, -0.22], [0.62, -0.08], [0.42, 0.02], [0.16, 0.02]]);
    one.disc(look.ink, 0.62, -0.09, 0.05);
    one.disc(look.ink, 0.38, -0.18, 0.04, 0.05);
    for (const s of [0, 1]) one.limb(fur, [[-0.02 + s * 0.2, 0.26 + fat * 0.12], [0.06 + s * 0.2, 0.36 + fat * 0.12]], [0.06, 0.05]);
  }, turn, false, 0.05);
}
/** A round person from the waist up; `hat` is the colour of the hat, if any */
function drawBust(pen: Pen, x: number, y: number, size: number, skin: string, shirt: string, hat: string | undefined, gaze: number, open = false) {
  const { look } = pen;
  pen.at(x, y, size, (one) => {
    one.blob(shirt, [[-0.42, 0.62], [-0.36, 0.22], [-0.12, 0.1], [0.12, 0.1], [0.36, 0.22], [0.42, 0.62]]);
    one.ball(skin, 0, -0.16, 0.27, 0.3);
    if (hat) {
      one.box(hat, -0.24, -0.66, 0.48, 0.32, [0.12, 0.12, 0, 0]);
      one.box(hat, -0.4, -0.38, 0.8, 0.09, 0.04);
    } else for (const s of [-1, 1]) one.disc(look.ink, s * 0.25, -0.2, 0.05, 0.1);
    drawFace(one, 0, -0.12, 0.25, gaze, open);
  }, 0, false, 0.05);
}

type Story = (pen: Pen, t: number, skin: string) => void;
const STORIES: readonly Story[] = [
  // The mouse and the moon: a ladder, a bite, a nap
  (pen, t) => {
    const { look } = pen;
    const night = look.single ? toned(look, look.brights[0], 0.3) : near(look, 225, 0.26);
    const cheese = near(look, 46, 0.82);
    pen.flat(night, -0.55, -0.4, 1.1, 0.8);
    for (let i = 0; i < 7; i++) pen.disc(look.pale, -0.44 + ((i * 0.37) % 1) * 0.9, -0.32 + ((i * 0.23) % 1) * 0.3, 0.011);
    pen.flat(near(look, 150, 0.42), -0.55, 0.27, 1.1, 0.2);
    const eaten = part(t, 0.5, 0.86);
    pen.ball(cheese, 0.2, -0.1, 0.19);
    for (const [x, y, r] of [[0.13, -0.17, 0.03], [0.26, -0.04, 0.036], [0.14, -0.01, 0.022]]) pen.disc(deep(look, cheese, 0.25), x, y, r);
    for (let i = 0; i < 5; i++) if (eaten * 5 > i + 0.3) pen.disc(night, 0.2 + Math.cos(i * 0.62 - 2.7) * 0.15, -0.1 + Math.sin(i * 0.62 - 2.7) * 0.15, 0.09);
    const built = part(t, 0.02, 0.25);
    const [foot, head]: Dot[] = [[-0.36, 0.32], [0.05, -0.08]];
    const end = between(foot, head, built);
    if (t < 0.9 && built > 0.05) for (const d of [-0.035, 0.035]) pen.line(near(look, 24, 0.55), 0.018, [foot[0] + d, foot[1] + d], [end[0] + d, end[1] + d]);
    for (let i = 1; i < 9 && t < 0.9; i++) if (i / 9 < built) {
      const [x, y] = between(foot, head, i / 9);
      pen.line(near(look, 24, 0.55), 0.014, [x - 0.035, y - 0.035], [x + 0.035, y + 0.035]);
    }
    const climb = part(t, 0.25, 0.5);
    if (t < 0.88) {
      const [x, y] = between([-0.42, 0.22], [0.02, -0.16], climb);
      drawMouse(pen, x, y, 0.22, eaten, climb > 0 && climb < 1 ? -0.6 : 0);
    } else drawMouse(pen, 0.2, 0.02, 0.24, 1, 0.12);
  },
  // Who stole the cake?
  (pen, t, skin) => {
    const { look } = pen;
    const wall = light(look, near(look, 350, 0.76), 0.35);
    const [icing, sponge, wood] = [near(look, 340, 0.56), near(look, 42, 0.78), near(look, 24, 0.44)];
    pen.flat(wall, -0.55, -0.4, 1.1, 0.8);
    for (let i = 0; i < 6; i++) pen.flat(light(look, wall, 0.4), -0.5 + i * 0.18, -0.4, 0.06, 0.8);
    const cake = (x: number, y: number) => {
      pen.box(sponge, x - 0.14, y - 0.15, 0.28, 0.15, 0.02);
      pen.box(icing, x - 0.15, y - 0.19, 0.3, 0.08, [0.03, 0.03, 0.015, 0.015]);
      for (const d of [-0.08, 0, 0.08]) pen.limb(icing, [[x + d, y - 0.13], [x + d, y - 0.08 - Math.abs(d) * 0.2]], [0.022, 0.018], 0);
      pen.ball(near(look, 6, 0.45), x, y - 0.215, 0.034);
    };
    const thief = (x: number, y: number) => {
      const fur = near(look, 26, 0.5);
      for (const s of [-1, 1]) pen.poly(fur, [[x + s * 0.13, y - 0.06], [x + s * 0.15, y - 0.21], [x + s * 0.03, y - 0.13]]);
      pen.ball(fur, x, y, 0.155, 0.135);
      pen.ball(look.pale, x, y + 0.05, 0.075, 0.055);
      pen.box(look.ink, x - 0.125, y - 0.055, 0.25, 0.065, 0.03, 0);
      for (const s of [-1, 1]) pen.disc(look.pale, x + s * 0.055, y - 0.023, 0.021);
      pen.disc(look.ink, x, y + 0.03, 0.02);
    };
    const [rise, grab, run] = [part(t, 0.15, 0.4), part(t, 0.4, 0.55), part(t, 0.55, 0.85)];
    const x = 0.04 + run * 0.62;
    if (rise > 0 && run < 1) {
      if (run > 0) for (const s of [-1, 1]) pen.limb(near(look, 26, 0.5), [[x, 0.12], [x + s * 0.1, 0.28]], [0.05, 0.035]);
      thief(x, 0.24 - rise * 0.22);
    }
    pen.box(wood, -0.55, 0.16, 1.1, 0.06, 0);
    pen.flat(deep(look, wood, 0.25), -0.42, 0.22, 0.06, 0.2);
    pen.flat(deep(look, wood, 0.25), 0.36, 0.22, 0.06, 0.2);
    pen.box(look.pale, -0.16, 0.13, 0.4, 0.03, 0.015);
    if (run < 1) {
      cake(x, 0.13 - grab * 0.24);
      if (grab > 0) for (const s of [-1, 1]) pen.limb(near(look, 26, 0.5), [[x + s * 0.15, 0.1], [x + s * 0.17, 0.12 - grab * 0.26]], [0.035, 0.032]);
    } else for (let i = 0; i < 7; i++) pen.disc(sponge, -0.1 + i * 0.045, 0.115 + (i % 2) * 0.012, 0.014);
    const chase = part(t, 0.6, 0.8);
    if (chase > 0) drawBust(pen, -0.62 + chase * 0.34, 0.02, 0.4, skin, look.pale, look.pale, 1, true);
  },
  // The cow takes the train
  (pen, t) => {
    const { look } = pen;
    pen.flat(light(look, near(look, 200, 0.74), 0.4), -0.55, -0.4, 1.1, 0.8);
    pen.blob(near(look, 120, 0.56), [[-0.7, 0.5], [-0.6, 0.0], [-0.3, -0.1], [0, 0.03], [0.3, -0.08], [0.6, 0.04], [0.7, 0.5]], 0);
    pen.flat(light(look, near(look, 90, 0.66), 0.2), -0.55, 0.16, 1.1, 0.4);
    for (let i = 0; i < 9; i++) pen.flat(near(look, 24, 0.4), -0.52 + i * 0.13, 0.27, 0.06, 0.05);
    pen.flat(steelOf(look), -0.55, 0.265, 1.1, 0.018);
    const cow = (x: number, y: number) => {
      for (const d of [-0.09, -0.04, 0.05, 0.1]) pen.limb(look.pale, [[x + d, y - 0.07], [x + d, y]], [0.016, 0.014]);
      pen.ball(look.pale, x, y - 0.12, 0.15, 0.08);
      pen.disc(look.ink, x - 0.05, y - 0.14, 0.045, 0.034);
      pen.disc(look.ink, x + 0.05, y - 0.1, 0.03, 0.026);
      pen.ball(look.pale, x - 0.15, y - 0.2, 0.055, 0.065);
      pen.ball(near(look, 350, 0.72), x - 0.165, y - 0.165, 0.04, 0.03);
      pen.disc(look.ink, x - 0.16, y - 0.215, 0.01);
      for (const s of [-1, 1]) pen.line(near(look, 44, 0.7), 0.014, [x - 0.15 + s * 0.03, y - 0.255], [x - 0.15 + s * 0.06, y - 0.29]);
    };
    const [come, hop, leave] = [part(t, 0, 0.36), part(t, 0.42, 0.6), part(t, 0.66, 1)];
    const x = -0.95 + come * 0.86 + leave * 1.2;
    if (hop === 0) cow(0.3, 0.26);
    const red = near(look, 6, 0.44);
    // Wagon, then engine
    pen.box(near(look, 210, 0.42), x - 0.42, 0.06, 0.36, 0.15, 0.015);
    if (hop > 0) cow(mix(0.3, x - 0.2, hop), 0.26 - Math.sin(hop * Math.PI) * 0.34 - hop * 0.1);
    if (hop > 0.9) pen.box(near(look, 210, 0.42), x - 0.42, 0.1, 0.36, 0.11, 0.015);
    pen.box(red, x, 0.02, 0.28, 0.17, 0.03);
    pen.box(red, x, -0.12, 0.13, 0.26, 0.01);
    pen.box(light(look, near(look, 46, 0.86), 0.3), x + 0.03, -0.08, 0.07, 0.08, 0.01);
    pen.poly(look.ink, [[x + 0.2, 0.02], [x + 0.18, -0.1], [x + 0.27, -0.1], [x + 0.25, 0.02]]);
    pen.box(look.ink, x - 0.02, -0.15, 0.17, 0.035, 0.01, 0);
    for (const [d, r] of [[-0.34, 0.045], [-0.14, 0.045], [0.06, 0.06], [0.21, 0.05]]) {
      pen.ball(look.ink, x + d, 0.27 - r, r);
      pen.disc(near(look, 46, 0.8), x + d, 0.27 - r, r * 0.4);
    }
    for (let i = 0; i < 3; i++) pen.disc(look.pale, x + 0.2 - i * 0.12 * (come + leave), -0.17 - i * 0.055, 0.04 + i * 0.02 + Math.sin(t * 40 + i) * 0.008);
  },
  // From seed to flower, and the sun goes over
  (pen, t) => {
    const { look } = pen;
    const sky = light(look, near(look, 190, 0.72), 0.45 - Math.abs(t - 0.5) * 0.4);
    pen.flat(sky, -0.55, -0.4, 1.1, 0.8);
    pen.ball(near(look, 46, 0.8), -0.46 + t * 0.92, -0.14 - Math.sin(t * Math.PI) * 0.14, 0.075);
    pen.flat(near(look, 24, 0.4), -0.55, 0.22, 1.1, 0.3);
    pen.flat(near(look, 120, 0.46), -0.55, 0.2, 1.1, 0.035);
    const seed = near(look, 34, 0.7);
    if (t < 0.24) pen.ball(seed, 0, mix(-0.3, 0.3, part(t, 0, 0.14)), 0.028, 0.04);
    const grow = part(t, 0.16, 0.62);
    if (grow > 0) {
      const leaf = near(look, 135, 0.44);
      for (const [a, b] of [[-0.08, 0.09], [0.07, 0.1], [0, 0.12]]) pen.curve(look.pale, 0.012, [[0, 0.24], [a * 0.5 * grow, 0.24 + b * 0.5 * grow], [a * grow, 0.24 + b * grow]]);
      const top = 0.22 - grow * 0.32;
      pen.curve(deep(look, leaf, 0.5), 0.042, [[0, 0.22], [Math.sin(t * 9) * 0.03, mix(0.22, top, 0.5)], [0, top]]);
      pen.curve(leaf, 0.028, [[0, 0.22], [Math.sin(t * 9) * 0.03, mix(0.22, top, 0.5)], [0, top]]);
      for (const [k, s] of [[0.3, 1], [0.5, -1], [0.72, 1]]) if (grow > k) {
        const r = Math.min(1, (grow - k) * 3) * 0.13;
        const y = mix(0.22, top, k * 0.86);
        pen.blob(leaf, [[0, y], [s * r * 0.5, y - r * 0.55], [s * r * 1.15, y - r * 0.4], [s * r * 0.6, y + r * 0.1]]);
      }
      const bloom = part(t, 0.58, 0.78);
      const petal = near(look, 330, 0.56);
      if (grow > 0.8) for (let i = 0; i < 8; i++) {
        const fallen = t > 0.9 && i % 3 === 0;
        const turn = (i / 8) * TAU + 0.3;
        const r = 0.03 + bloom * 0.075;
        const [px, py] = fallen ? [Math.cos(turn) * 0.24, 0.19] : on(r, turn, 0, top);
        pen.ball(petal, px, py, 0.026 + bloom * 0.042, 0.02 + bloom * 0.018, fallen ? 0 : turn);
      }
      if (grow > 0.8) pen.ball(near(look, 46, 0.76), 0, top, 0.028 + bloom * 0.026);
      if (t > 0.72) {
        const [bx, by] = [mix(0.5, 0.13, part(t, 0.72, 0.9)), -0.2 + Math.sin(t * 30) * 0.03];
        pen.ball(look.pale, bx + 0.01, by - 0.045, 0.024, 0.036, 0.4);
        pen.ball(near(look, 46, 0.76), bx, by, 0.052, 0.036);
        for (const d of [-0.012, 0.018]) pen.line(look.ink, 0.013, [bx + d, by - 0.03], [bx + d, by + 0.03]);
      }
    }
  },
  // The fish that wanted a hat
  (pen, t, skin) => {
    const { look } = pen;
    pen.flat(light(look, near(look, 28, 0.76), 0.35), -0.55, -0.4, 1.1, 0.8);
    pen.disc(light(look, near(look, 46, 0.86), 0.2), 0.3, -0.22, 0.09);
    const hat = near(look, 6, 0.45);
    const jump = Math.max(0, Math.min(1, (t - 0.2) / 0.5));
    const [fx, fy] = jump >= 1 ? [-0.36 + (t - 0.7) * 0.5, 0.27] : [0.46 - jump * 0.84, 0.3 - Math.sin(jump * Math.PI) * 0.56];
    const stolen = jump > 0.5;
    const wood = near(look, 24, 0.42);
    drawBust(pen, 0.0, 0.0, 0.32, skin, near(look, 210, 0.4), stolen ? undefined : hat, stolen ? -1 : 1, jump > 0.3 && jump < 1);
    pen.poly(wood, [[-0.26, 0.1], [0.26, 0.1], [0.18, 0.25], [-0.18, 0.25]]);
    if (!stolen) pen.curve(look.ink, 0.01, [[0.12, 0.06], [0.3, -0.12], [0.38, 0.18]]);
    const sea = near(look, 195, 0.48);
    pen.form(sea, (c) => {
      c.moveTo(-0.6, 0.5);
      for (let i = 0; i <= 24; i++) c.lineTo(-0.6 + i * 0.05, 0.2 + Math.sin(i * 0.9 + t * 14) * 0.016);
      c.lineTo(0.6, 0.5);
      c.closePath();
    }, 0.01);
    const fish = near(look, 40, 0.66);
    pen.at(fx, fy, 0.3, (one) => {
      one.poly(fish, [[0.24, 0], [0.56, -0.24], [0.48, 0], [0.56, 0.24]]);
      one.blob(fish, [[-0.46, 0.02], [-0.2, -0.25], [0.12, -0.19], [0.32, 0], [0.12, 0.19], [-0.2, 0.25]]);
      one.disc(look.pale, -0.26, -0.06, 0.07);
      one.disc(look.ink, -0.27, -0.06, 0.04);
      one.arc(deep(look, fish, 0.4), 0.04, -0.16, 0.02, 0.16, -0.9, 0.9);
      if (stolen) {
        one.box(hat, -0.34, -0.52, 0.34, 0.26, [0.08, 0.08, 0, 0]);
        one.box(hat, -0.46, -0.3, 0.58, 0.07, 0.03);
      }
    }, jump > 0 && jump < 1 ? (jump - 0.5) * -1.9 : 0, false, 0.05);
    if (t > 0.18 && jump < 1) for (const [d, u] of [[-0.05, 0.08], [0.02, 0.13], [0.08, 0.07]]) pen.disc(look.pale, 0.42 + d, 0.2 - u * (1 + jump), 0.016);
  },
  // Which came first
  (pen, t) => {
    const { look } = pen;
    pen.flat(light(look, near(look, 100, 0.76), 0.45), -0.55, -0.4, 1.1, 0.8);
    for (let i = 0; i < 7; i++) pen.box(look.pale, -0.5 + i * 0.17, -0.2, 0.055, 0.36, [0.027, 0.027, 0, 0], 0.008);
    pen.box(look.pale, -0.56, -0.08, 1.12, 0.05, 0, 0.008);
    pen.flat(near(look, 110, 0.5), -0.55, 0.16, 1.1, 0.3);
    const straw = near(look, 44, 0.66);
    const shell = light(look, near(look, 28, 0.8), 0.5);
    const walk = part(t, 0.84, 1);
    const size = 0.13 + part(t, 0.4, 0.74) * 0.17;
    const nest = () => {
      pen.ball(straw, 0, 0.24, 0.22, 0.06);
      for (let i = 0; i < 7; i++) pen.line(deep(look, straw, 0.35), 0.01, [-0.2 + i * 0.06, 0.26], [-0.14 + i * 0.06, 0.2]);
    };
    if (t < 0.36) {
      const shake = t > 0.1 ? Math.sin(t * 90) * 0.12 : 0;
      pen.at(0, 0.24, 1, (egg) => {
        if (t < 0.24) {
          egg.ball(shell, 0, -0.14, 0.12, 0.155);
          egg.arc(look.pale, 0.02, 0, -0.14, 0.08, Math.PI * 1.05, Math.PI * 1.4);
          if (t > 0.1) egg.line(look.ink, 0.013, [-0.1, -0.16], [-0.05, -0.2], [0.0, -0.14], [0.05, -0.2], [0.1, -0.15]);
        } else {
          egg.ball(near(look, 48, 0.78), 0, -0.17, 0.095);
          drawFace(egg, 0, -0.18, 0.08, 0);
          egg.poly(near(look, 26, 0.6), [[-0.02, -0.165], [0.02, -0.165], [0, -0.135]], 0);
          egg.form(shell, (c) => {
            c.moveTo(-0.12, -0.12);
            for (let i = 1; i <= 6; i++) c.lineTo(-0.12 + i * 0.04, i % 2 ? -0.08 : -0.13);
            c.bezierCurveTo(0.12, 0.03, -0.12, 0.03, -0.12, -0.12);
          });
          egg.poly(shell, [[-0.09, -0.27], [-0.06, -0.33], [0, -0.355], [0.06, -0.33], [0.09, -0.27], [0.04, -0.295], [0, -0.262], [-0.04, -0.295]]);
        }
      }, shake);
      nest();
      return;
    }
    if (walk > 0) pen.ball(shell, 0, 0.13, 0.075, 0.1);
    nest();
    // The chick turns into a hen, and the hen walks off
    const old = part(t, 0.5, 0.74);
    pen.at(walk * 0.62, 0.25, size * 3, (bird) => {
      const coat = lerpColor(near(look, 48, 0.78), look.pale, old);
      for (const x of [-0.05, 0.05]) bird.line(near(look, 26, 0.6), 0.025, [x, -0.1], [x + 0.02, 0], [x + 0.07, 0]);
      if (old > 0.3) bird.blob(coat, [[-0.14, -0.16], [-0.32, -0.42], [-0.38, -0.3], [-0.36, -0.16], [-0.2, -0.08]]);
      bird.blob(coat, [[-0.24, -0.2], [-0.12, -0.28], [0.06, -0.32], [0.2, -0.22], [0.14, -0.08], [-0.08, -0.04]]);
      bird.ball(coat, 0.14, -0.36, 0.105);
      if (old > 0.3) for (const [x, r] of [[0.08, 0.035], [0.14, 0.045], [0.2, 0.035]]) bird.ball(near(look, 6, 0.46), x, -0.465, r);
      bird.poly(near(look, 26, 0.6), [[0.23, -0.385], [0.33, -0.35], [0.23, -0.32]]);
      bird.disc(look.ink, 0.17, -0.375, 0.017);
      bird.curve(deep(look, coat, 0.35), 0.018, [[-0.12, -0.19], [-0.02, -0.12], [0.08, -0.2]]);
    }, 0, false, 0.018);
  },
  // Carried away by an umbrella
  (pen, t, skin) => {
    const { look } = pen;
    pen.flat(light(look, near(look, 265, 0.62), 0.45), -0.55, -0.4, 1.1, 0.8);
    for (const [x, y] of [[-0.2, -0.2], [0.34, -0.06], [0.7, -0.24]]) {
      const cx = ((x - t * 0.7 + 1.7) % 1.3) - 0.65;
      for (const [dx, r] of [[-0.06, 0.04], [0, 0.058], [0.06, 0.042]]) pen.disc(look.pale, cx + dx, y, r, r * 0.8);
    }
    [[-0.42, 0.2, 8], [-0.2, 0.28, 45], [0.02, 0.17, 200], [0.24, 0.26, 330], [0.45, 0.2, 100]].forEach(([x, h, hue]) => {
      const wall = near(look, hue, 0.5);
      pen.box(wall, x - 0.09, 0.4 - h, 0.18, h);
      pen.poly(near(look, 20, 0.36), [[x - 0.12, 0.4 - h], [x, 0.4 - h - 0.1], [x + 0.12, 0.4 - h]]);
      pen.box(light(look, near(look, 46, 0.86), 0.2), x - 0.03, 0.4 - h + 0.05, 0.06, 0.06, 0.005);
    });
    const [x, y] = [-0.38 + t * 0.78, 0.08 - Math.sin(t * Math.PI) * 0.22];
    pen.at(x, y, 0.42, (one) => {
      const dress = near(look, 6, 0.46);
      one.limb(look.ink, [[0.06, 0.06], [0.06, -0.62]], [0.012, 0.012], 0);
      one.form(near(look, 46, 0.76), (c) => {
        c.moveTo(-0.28, -0.42);
        c.bezierCurveTo(-0.24, -0.8, 0.36, -0.8, 0.4, -0.42);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.315 - i * 0.17, -0.5, 0.23 - i * 0.17, -0.42);
        c.closePath();
      });
      for (const s of [0, 1]) one.limb(skin, [[-0.1 + s * 0.08, 0.3], [-0.16 + s * 0.08, 0.5]], [0.035, 0.03]);
      one.poly(dress, [[-0.12, 0.05], [0.02, 0.05], [0.12, 0.36], [-0.24, 0.36]]);
      one.limb(dress, [[-0.02, 0.1], [0.06, 0.04]], [0.045, 0.04]);
      one.ball(skin, -0.06, -0.08, 0.13);
      one.form(look.ink, (c) => {
        c.moveTo(-0.2, -0.04);
        c.bezierCurveTo(-0.24, -0.28, 0.1, -0.28, 0.07, -0.08);
        c.quadraticCurveTo(-0.06, -0.16, -0.2, -0.04);
      }, 0);
      drawFace(one, -0.05, -0.06, 0.12, 0.4);
    }, Math.sin(t * 7) * 0.2, false, 0.03);
    pen.curve(look.pale, 0.012, [[x - 0.4, y + 0.02], [x - 0.28, y - 0.03], [x - 0.2, y + 0.03]]);
  },
  // The rabbit does the trick
  (pen, t, skin) => {
    const { look } = pen;
    const curtain = near(look, 345, 0.42);
    pen.flat(deep(look, near(look, 280, 0.3), 0.2), -0.55, -0.4, 1.1, 0.8);
    pen.facet(withAlpha(light(look, near(look, 46, 0.86), 0.3), 0.35), [-0.1, -0.4], [0.1, -0.4], [0.34, 0.4], [-0.34, 0.4]);
    pen.flat(near(look, 28, 0.5), -0.55, 0.26, 1.1, 0.2);
    for (const s of [-1, 1]) for (let i = 0; i < 3; i++) pen.box(i % 2 ? deep(look, curtain, 0.25) : curtain, s > 0 ? 0.52 - i * 0.055 - 0.05 : -0.52 + i * 0.055, -0.4, 0.052, 0.7 - i * 0.05, [0, 0, 0.025, 0.025], 0.008);
    const [out, bow, dive] = [part(t, 0.12, 0.4), part(t, 0.45, 0.6), part(t, 0.6, 0.86)];
    if (dive < 1) pen.clip((c) => c.rect(-0.55, -0.4, 1.1, dive > 0 ? 0.53 : 0.66), () => drawBust(pen, -0.2 + dive * 0.2, -0.04 + bow * 0.04 + dive * 0.4, 0.38 * (1 - dive * 0.4), skin, look.ink, undefined, 1, dive > 0));
    const fur = look.pale;
    const rabbit = (x: number, y: number) => {
      for (const s of [-1, 1]) {
        pen.limb(fur, [[x + s * 0.035, y - 0.06], [x + s * 0.055, y - 0.23]], [0.028, 0.024]);
        pen.limb(near(look, 350, 0.7), [[x + s * 0.038, y - 0.1], [x + s * 0.052, y - 0.21]], [0.012, 0.01], 0);
      }
      pen.ball(fur, x, y + 0.12, 0.075, 0.1);
      pen.ball(fur, x, y, 0.08, 0.072);
      drawFace(pen, x, y, 0.07, 0);
    };
    if (dive <= 0) pen.clip((c) => c.rect(-0.55, -0.4, 1.1, 0.53), () => rabbit(0.12, 0.3 - out * 0.3));
    pen.form(look.ink, (c) => {
      c.moveTo(0.0, 0.12);
      c.lineTo(0.03, 0.31);
      c.lineTo(0.21, 0.31);
      c.lineTo(0.24, 0.12);
      c.closePath();
    }, 0.012, steelOf(look));
    pen.ball(look.ink, 0.12, 0.12, 0.17, 0.034, 0, 0.012);
    pen.box(near(look, 6, 0.45), 0.006, 0.15, 0.228, 0.04, 0, 0);
    if (dive > 0) {
      rabbit(0.33, 0.1);
      pen.limb(look.ink, [[0.39, 0.12], [0.2, -0.1]], [0.014, 0.014], 0);
      pen.limb(look.pale, [[0.225, -0.07], [0.2, -0.1]], [0.015, 0.015], 0);
      for (let i = 0; i < 6; i++) pen.poly(near(look, 46, 0.82), Array.from({ length: 8 }, (_, j) => on(j % 2 ? 0.01 : 0.03, (j / 8) * TAU, 0.13 + Math.cos(i * 1.05 + t * 5) * 0.13, -0.14 + Math.sin(i * 1.05 + t * 5) * 0.1)), 0);
    }
  },
];
/** Frames until a story starts again */
const LENGTH = 13;

// ── The way of a strip ─────────

interface Leg {
  /** Length of film before this leg, and its own length */
  start: number;
  long: number;
  x: number;
  spots: { x: number; y: number; turn: number; flip: number }[];
}
/**
 * One stretch of film from (0, 0) to (its end, 0); it leaves and arrives level, so
 * stretches fit together. `loop` is the radius of the circle in its middle, 0 for a
 * plain wave, below 0 for a loop that hangs down.
 */
function layLeg(loop: number, wave: number, plain: number, back: boolean, wide: number): Omit<Leg, 'start' | 'x'> & { end: number } {
  const round = TAU * Math.abs(loop) * 1.18;
  const long = plain + round;
  const steps = 72;
  const share = round / long;
  const spots: Leg['spots'] = [];
  let [x, y] = [0, 0];
  const twist = (wide * 1.3) / long;
  const turnAt = (u: number) => {
    const inLoop = share > 0 ? Math.max(0, Math.min(1, (u - 0.5) / share + 0.5)) : 0;
    const eased = inLoop + Math.sin(inLoop * TAU) * -0.05;
    return Math.sin(u * TAU) * wave - Math.sign(loop) * eased * TAU;
  };
  const flipAt = (u: number) => (back ? Math.cos(Math.PI * (part(u, 0.5 - share * 0.5 - twist, 0.5 - share * 0.5) - part(u, 0.5 + share * 0.5, 0.5 + share * 0.5 + twist))) : 1);
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    spots.push({ x, y, turn: turnAt(u), flip: flipAt(u) });
    const middle = turnAt(u + 0.5 / steps);
    x += (Math.cos(middle) * long) / steps;
    y += (Math.sin(middle) * long) / steps;
  }
  return { long, spots, end: x };
}

// ── What lies on the table; each about two units wide around (0, 0) ─────────

function drawReel(pen: Pen, metal: string, film: string, holes: number) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, look.night ? 0.34 : 0.16), 0.08, 0.1, 1);
  pen.ball(film, 0, 0, 0.9);
  for (const r of [0.84, 0.77, 0.7]) pen.arc(light(look, film, 0.22), 0.016, 0, 0, r, 0, TAU);
  pen.form(metal, (c) => {
    c.arc(0, 0, 1, 0, TAU);
    for (let i = 0; i < holes; i++) {
      const [x, y] = on(0.58, (i / holes) * TAU);
      const r = holes > 4 ? 0.2 : 0.27;
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU, true);
    }
    c.moveTo(0.1, 0);
    c.arc(0, 0, 0.1, 0, TAU, true);
  });
  pen.arc(light(look, metal, 0.6), 0.05, 0, 0, 0.92, Math.PI, Math.PI * 1.5);
  pen.arc(deep(look, metal, 0.35), 0.03, 0, 0, 0.2, 0, TAU);
  for (let i = 0; i < 3; i++) pen.disc(look.ink, ...on(0.15, i * 2.1), 0.028);
}
function drawScissors(pen: Pen, grip: string) {
  const { look } = pen;
  const steel = steelOf(look);
  for (const s of [-1, 1]) {
    pen.poly(s > 0 ? steel : light(look, steel, 0.4), [[-0.12, s * 0.02], [0.1, s * -0.1], [1, s * -0.36], [0.2, s * 0.08]]);
    pen.limb(grip, [[-0.06, s * 0.02], [-0.34, s * 0.16]], [0.075, 0.07]);
    pen.stroke(deep(look, grip, 0.72), 0.19, (c) => c.ellipse(-0.66, s * 0.3, 0.27, 0.19, s * -0.4, 0, TAU));
    pen.stroke(grip, 0.13, (c) => c.ellipse(-0.66, s * 0.3, 0.27, 0.19, s * -0.4, 0, TAU));
  }
  pen.ball(look.pale, 0, 0, 0.055);
}
function drawClapper(pen: Pen, board: string, stripe: string) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, look.night ? 0.34 : 0.16), 0.08, 0.3, 0.9, 0.6);
  pen.box(board, -0.84, -0.24, 1.68, 1.04, 0.06);
  for (const y of [0.18, 0.46]) pen.line(light(look, board, 0.5), 0.025, [-0.72, y], [0.72, y]);
  pen.line(light(look, board, 0.5), 0.025, [-0.1, 0.18], [-0.1, 0.72]);
  for (const [y, turn] of [[-0.36, 0], [-0.52, -0.3]]) pen.at(-0.8, y, 1, (bar) => {
    bar.box(stripe, 0, -0.1, 1.64, 0.2, 0.03);
    for (let i = 0; i < 5; i++) bar.facet(board, [0.12 + i * 0.33, 0.1], [0.28 + i * 0.33, 0.1], [0.4 + i * 0.33, -0.1], [0.24 + i * 0.33, -0.1]);
  }, turn);
  pen.ball(steelOf(look), -0.76, -0.42, 0.07);
}
function drawCan(pen: Pen, metal: string, label: string, film: string) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, look.night ? 0.34 : 0.16), 0.08, 0.1, 0.92);
  pen.ball(metal, 0, 0, 0.92);
  pen.ball(deep(look, metal, 0.3), 0, 0, 0.8);
  pen.disc(film, 0, 0, 0.7);
  for (const r of [0.6, 0.48, 0.36, 0.25]) pen.arc(light(look, film, 0.24), 0.018, 0, 0, r, 0, TAU);
  pen.at(0.44, -0.4, 1, (lid) => {
    lid.ball(light(look, metal, 0.25), 0, 0, 0.86);
    lid.arc(deep(look, metal, 0.2), 0.03, 0, 0, 0.74, 0, TAU);
    lid.box(label, -0.42, -0.2, 0.84, 0.4, 0.05);
    lid.ball(look.pale, -0.2, 0, 0.1);
    for (const y of [-0.06, 0.06]) lid.line(look.pale, 0.035, [0, y], [0.3, y]);
  });
}
function drawLens(pen: Pen, grip: string, inside: (pen: Pen) => void) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, look.night ? 0.34 : 0.18), 0.1, 0.13, 1.02);
  pen.limb(grip, [[0.8, 0.8], [1.62, 1.62]], [0.11, 0.16]);
  pen.limb(steelOf(look), [[0.7, 0.7], [0.92, 0.92]], [0.08, 0.08]);
  pen.clip((c) => c.arc(0, 0, 0.96, 0, TAU), () => inside(pen));
  pen.arc(deep(look, look.ink, 0), 0.2, 0, 0, 1, 0, TAU);
  pen.arc(steelOf(look), 0.14, 0, 0, 1, 0, TAU);
  pen.arc(withAlpha(look.pale, 0.75), 0.07, 0, 0, 0.8, Math.PI * 1.05, Math.PI * 1.4);
}

// scheme-mode: semantic — bg for the cutting table, foregrounds for film, frames and tools
export const filmStripStories: PatternGenerator = {
  name: 'film-strip-stories',
  displayName: 'Film Strip Stories',
  description:
    'Strips of cinema film loop, twist, show their back and pile up on the cutting table. Each frame moves the story on: a mouse eats the moon, a thief takes the cake, a cow boards the train. Reels, scissors, clips, a magnifier.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const stripWidth = getParam(options, paramDefs, 'stripWidth');
    const loops = getParam(options, paramDefs, 'loops');
    const stories = Math.round(getParam(options, paramDefs, 'stories'));

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, tiltRoll, firstStory, tableRoll, firstFilm, firstThing] = rolls(forkRand(rand), 7);
    const legAt = forkPlaces(rand);
    const stripAt = forkPlaces(rand);
    const thingAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    const tilt = (tiltRoll < 0.5 ? -1 : 1) * (0.1 + Math.abs(tiltRoll - 0.5) * 0.16);
    ctx.rotate(tilt);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [w2, h2] = [width / 2 / unit, height / 2 / unit];
    const halfX = w2 * Math.cos(tilt) + h2 * Math.abs(Math.sin(tilt));
    const halfY = h2 * Math.cos(tilt) + w2 * Math.abs(Math.sin(tilt));
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const table = look.single ? lerpColor(bg, look.night ? pale : ink, 0.07) : look.night ? toned(look, lerpColor(bg, pick(colors, tableRoll), 0.24), 0.15) : lerpColor(bg, pick(colors, tableRoll), 0.2);
    pen.flat(table, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const wide = 0.185 * stripWidth;
    const frame = wide * 1.05;
    const picture = wide * 0.944;
    const down = 0.13 + wide * 1.75;
    const shade = withAlpha(ink, look.night ? 0.42 : 0.24);
    const bases = look.single ? [look.night ? toned(look, look.brights[1], 0.34) : ink] : [285, 215, 20, 150].map((hue) => (look.night ? toned(look, nearestHue(colors, hue), 0.34) : lerpColor(ink, nearestHue(colors, hue), 0.24)));
    const bandY = (row: number) => (row + slideY) * down;

    // Tools under the film, in the gaps between the strips
    const drawThing = (row: number, col: number) => {
      const [dx, dy, turn, kindRoll, a, b] = rolls(thingAt(row, col), 6);
      const step = 0.62;
      const [x, y] = [(col + wrap(row, 2) * 0.5 + slideX + (dx - 0.5) * 0.3) * step, bandY(row) + down * 0.5 + (dy - 0.5) * 0.04];
      if (Math.abs(x) > halfX + 0.25 || Math.abs(y) > halfY + 0.25) return;
      const kind = wrap(col * 2 + row * 3 + Math.floor(firstThing * 5 + kindRoll * 1.3), 5);
      const hue = distinct(table, [pick(colors, a), ...colors, pale], 80);
      const film = bases[wrap(row + col, bases.length)];
      pen.at(x, y, 0.15, (one) => {
        if (kind < 2) drawReel(one, kind ? distinct(table, [steelOf(look), hue], 50) : hue, film, b < 0.5 ? 3 : 5);
        else if (kind === 2) drawScissors(one, hue);
        else if (kind === 3) drawClapper(one, distinct(table, [film, ink], 60), pale);
        else drawCan(one, distinct(table, [steelOf(look), pale], 40), hue, film);
      }, (turn - 0.5) * (kind === 3 ? 0.7 : 5), false, 0.028);
    };

    const last = Math.ceil((halfY + 0.4) / down) + 1;
    for (let row = -last; row <= last; row++) {
      const base = bandY(row);
      for (let col = Math.floor(-halfX / 0.62) - 2; col <= Math.ceil(halfX / 0.62) + 1; col++) drawThing(row, col);
      if (Math.abs(base) > halfY + 0.62) continue;
      const [shift, filmRoll] = rolls(stripAt(row, 0), 2);
      const film = bases[wrap(row + Math.floor(firstFilm * 4 + filmRoll), bases.length)];
      const behind = light(look, distinct(table, [near(look, [30, 200, 345, 110][wrap(row, 4)], 0.56), film], 50), 0.24);

      // Lay the legs from the middle to both sides
      const legs: Leg[] = [];
      const lay = (index: number) => {
        const [wants, size, side, waveRoll, plainRoll, backRoll] = rolls(legAt(row, index), 6);
        const loop = wants < loops * 1.15 ? wide * (0.92 + size * 0.5) * (side < 0.62 ? 1 : -1) : 0;
        return layLeg(loop, (0.24 + waveRoll * 0.42) * (loop ? 0.7 : side < 0.5 ? 1 : -1), 0.62 + plainRoll * 0.5, backRoll < (loop ? 0.4 : 0.3), wide);
      };
      const from = (shift + slideX - 1) * 0.8;
      let [x, start] = [from, 0];
      for (let k = 0; x < halfX + 0.5; k++) {
        const leg = lay(k);
        legs.push({ ...leg, x, start });
        x += leg.end;
        start += leg.long;
      }
      [x, start] = [from, 0];
      for (let k = -1; x > -halfX - 0.5; k--) {
        const leg = lay(k);
        x -= leg.end;
        start -= leg.long;
        legs.unshift({ ...leg, x, start });
      }
      const at = (s: number) => {
        const leg = legs.find((one) => s < one.start + one.long) ?? legs[legs.length - 1];
        const u = Math.max(0, Math.min(1, (s - leg.start) / leg.long)) * (leg.spots.length - 1);
        const i = Math.min(leg.spots.length - 2, Math.floor(u));
        const [a, b] = [leg.spots[i], leg.spots[i + 1]];
        return { x: leg.x + mix(a.x, b.x, u - i), y: base + mix(a.y, b.y, u - i), turn: mix(a.turn, b.turn, u - i), flip: mix(a.flip, b.flip, u - i) };
      };
      /** A place on the film: `s` along it, `d` across it, -1 and 1 at its edges */
      const spot = (s: number, d: number): Dot => {
        const { x: px, y: py, turn, flip } = at(s);
        const half = (d * wide * Math.abs(flip)) / 2;
        return [px - Math.sin(turn) * half, py + Math.cos(turn) * half];
      };
      const band = (c: Ctx, a: number, b: number, d0: number, d1: number, steps: number) => {
        c.moveTo(...spot(a, d0));
        for (let i = 1; i <= steps; i++) c.lineTo(...spot(mix(a, b, i / steps), d0));
        for (let i = steps; i >= 0; i--) c.lineTo(...spot(mix(a, b, i / steps), d1));
        c.closePath();
      };
      const skin = pick(look.skins, filmRoll);

      const drawFrame = (n: number) => {
        const [a, b] = [n * frame, (n + 1) * frame];
        const middle = at((a + b) / 2);
        const reachOut = wide + 0.02;
        const c = Math.cos(tilt);
        const s = Math.sin(tilt);
        const [sx, sy] = [middle.x * c - middle.y * s, middle.x * s + middle.y * c];
        if (Math.abs(sx) > w2 + reachOut || Math.abs(sy) > h2 + reachOut) return;
        const front = middle.flip > 0;
        const tone = front ? film : behind;
        pen.form(tone, (d) => band(d, a - frame * 0.012, b + frame * 0.012, -1, 1, 5), 0);
        for (const d of [-1, 1]) pen.line(front ? light(look, film, 0.3) : deep(look, behind, 0.4), 0.0035, ...Array.from({ length: 6 }, (_, i) => spot(mix(a, b, i / 5), d * 0.985)));
        // Perforations along both edges
        pen.form(lerpColor(table, ink, look.night ? 0.1 : 0.06), (d) => {
          for (const side of [-0.86, 0.86]) for (let i = 0; i < 5; i++) band(d, a + frame * (i + 0.28) * 0.2, a + frame * (i + 0.74) * 0.2, side - 0.055, side + 0.055, 1);
        }, 0);
        const window = (d: Ctx) => band(d, a + frame * 0.045, b - frame * 0.045, -0.7, 0.7, 5);
        const span = Math.floor(n / LENGTH);
        const step = wrap(n, LENGTH);
        if (!front) {
          pen.form(deep(look, behind, 0.16), window, 0);
          pen.form(light(look, behind, 0.2), (d) => band(d, a + frame * 0.2, a + frame * 0.34, -0.7, 0.7, 2), 0);
          return;
        }
        const story = STORIES[(wrap(row * 3 + span, stories) + Math.floor(firstStory * STORIES.length)) % STORIES.length];
        pen.clip(window, () => {
          ctx.translate(middle.x, middle.y);
          ctx.rotate(middle.turn);
          ctx.scale(1, Math.max(0.04, middle.flip));
          pen.at(0, 0, picture * 1.03, (one) => story(one, step / (LENGTH - 1), skin), 0, false, 0.013);
        });
        // The film shines where it bends up to the lamp
        const bend = Math.sin(middle.turn);
        if (Math.abs(bend) > 0.35) pen.form(withAlpha(bend < 0 ? pale : ink, Math.min(0.2, (Math.abs(bend) - 0.35) * 0.3)), (d) => band(d, a, b, -1, 1, 5), 0);
        if (step === 0) {
          // Tape where two stories meet
          pen.form(withAlpha(near(look, 44, 0.82), 0.82), (d) => band(d, a - frame * 0.1, a + frame * 0.1, -1.08, 1.08, 2), 0);
          pen.line(withAlpha(ink, 0.5), 0.003, spot(a, -1.05), spot(a, 1.05));
        }
      };

      // Half a leg at a time, each with its shadow, so that loops lie on themselves
      const stops = legs.flatMap((leg) => [leg.start, leg.start + leg.long / 2]).map((s) => Math.round(s / frame));
      stops.push(Math.round((legs[legs.length - 1].start + legs[legs.length - 1].long) / frame));
      for (let k = 0; k + 1 < stops.length; k++) {
        const [a, b] = [stops[k], stops[k + 1]];
        if (b <= a) continue;
        ctx.save();
        ctx.translate(0.011, 0.018);
        pen.form(shade, (d) => band(d, (a + 0.9) * frame, b * frame, -1, 1, Math.max(4, (b - a) * 3)), 0);
        ctx.restore();
        for (let n = a; n < b; n++) drawFrame(n);
      }

      // Clips on the edge, and a magnifier over a frame
      legs.forEach((leg, k) => {
        const [clipRoll, where, lensRoll, a, over] = rolls(legAt(row, leg.start === 0 ? 500 : Math.round(leg.start * 1000) + 1000, k === 0 ? 1 : 0), 5);
        const n = Math.round((leg.start + leg.long * (0.08 + where * 0.08)) / frame);
        const { x: cx, y: cy, turn, flip } = at((n + 0.5) * frame);
        const hue = distinct(table, [pick(colors, a), ...colors], 80);
        if (clipRoll < 0.5 && flip > 0.9) pen.at(...spot(n * frame, -1), 0.05, (clip) => {
          clip.box(hue, -0.34, -0.62, 0.3, 1.5, 0.1);
          clip.box(light(look, hue, 0.3), 0.04, -0.62, 0.3, 1.5, 0.1);
          clip.box(steelOf(look), -0.42, -0.08, 0.84, 0.22, 0.08);
        }, turn, false, 0.07);
        else if (lensRoll < 0.62 && flip > 0.9) {
          const span = Math.floor(n / LENGTH);
          const story = STORIES[(wrap(row * 3 + span, stories) + Math.floor(firstStory * STORIES.length)) % STORIES.length];
          pen.at(cx, cy, 0.135, (lens) => drawLens(lens, hue, (glass) => {
            glass.flat(film, -1, -1, 2, 2);
            glass.at(0, 0, 2.5, (big) => {
              big.clip((d) => d.rect(-0.5, -0.36, 1, 0.72), () => story(big, wrap(n, LENGTH) / (LENGTH - 1), skin));
            }, turn, false, 0.013);
          }), over < 0.5 ? 0 : 1.5, false, 0.03);
        }
      });
    }
    ctx.restore();
  },
};
