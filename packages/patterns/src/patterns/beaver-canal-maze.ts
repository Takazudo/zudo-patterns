import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'canalWidth', label: 'Canal Width', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dams', label: 'Dams', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const TAU = Math.PI * 2;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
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
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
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

// ── Small animals. Side view, look right, feet at y = 0, about one unit tall ─────────

interface Critter {
  /** Colour of a garment */
  dress?: string;
  /** Where the paws are */
  hands?: readonly [Dot, Dot];
  held?: (pen: Pen) => void;
  hat?: (pen: Pen) => void;
  asleep?: boolean;
}

/** Stands on its hind legs */
function mouse(pen: Pen, fur: string, { dress, hands = [[0.22, -0.4], [0.3, -0.36]], held, hat, asleep }: Critter = {}) {
  const { look } = pen;
  const inner = lerpColor(fur, near(look, 350, 0.72), 0.6);
  pen.curve(inner, 0.035, [[-0.18, -0.06], [-0.42, -0.02], [-0.52, -0.2], [-0.68, -0.24]]);
  for (const x of [-0.08, 0.12]) pen.ball(inner, x + 0.04, -0.025, 0.1, 0.035);
  pen.limb(deep(look, fur, 0.2), [[0.02, -0.5], [0.13, -0.42], hands[0]], [0.05, 0.042, 0.034]);
  pen.blob(dress ?? fur, [[-0.24, -0.06], [-0.24, -0.3], [-0.12, -0.56], [0.1, -0.56], [0.2, -0.3], [0.2, -0.06], [0, -0.02]]);
  if (dress) pen.curve(light(look, dress, 0.6), 0.03, [[-0.23, -0.1], [0, -0.06], [0.19, -0.1]]);
  pen.ball(fur, -0.12, -0.86, 0.15, 0.16, -0.2);
  pen.ball(inner, -0.12, -0.86, 0.09, 0.1, -0.2, 0);
  pen.blob(fur, [[-0.16, -0.68], [-0.06, -0.82], [0.12, -0.8], [0.32, -0.66], [0.36, -0.59], [0.2, -0.54], [-0.06, -0.53]]);
  pen.ball(fur, 0.09, -0.87, 0.12, 0.14, 0.2);
  pen.ball(inner, 0.095, -0.865, 0.07, 0.085, 0.2, 0);
  pen.disc(near(look, 350, 0.5), 0.37, -0.61, 0.035);
  if (asleep) pen.arc(look.ink, 0.024, 0.17, -0.69, 0.035, 0.1 * Math.PI, 0.9 * Math.PI);
  else pen.disc(look.ink, 0.17, -0.68, 0.028, 0.034);
  for (const y of [-0.6, -0.56]) pen.line(look.ink, 0.01, [0.24, y - 0.01], [0.44, y + (y + 0.58) * 2]);
  held?.(pen);
  pen.limb(dress ? deep(look, dress, 0.12) : fur, [[-0.02, -0.48], [0.1, -0.36], hands[1]], [0.055, 0.045, 0.034]);
  pen.ball(inner, hands[1][0], hands[1][1], 0.04);
  hat?.(pen);
}

/** Sits and looks at us a little from the side */
function frog(pen: Pen, skin: string, belly: string, { held, hat, asleep }: Critter = {}) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.blob(skin, [[s * 0.16, -0.34], [s * 0.42, -0.34], [s * 0.46, -0.12], [s * 0.3, -0.02], [s * 0.12, -0.06]]);
    pen.limb(skin, [[s * 0.24, -0.05], [s * 0.5, -0.02]], [0.05, 0.035]);
  }
  pen.blob(skin, [[-0.22, -0.06], [-0.26, -0.4], [-0.16, -0.6], [0.16, -0.6], [0.26, -0.4], [0.22, -0.06], [0, -0.01]]);
  pen.blob(belly, [[-0.14, -0.08], [-0.17, -0.34], [0, -0.48], [0.17, -0.34], [0.14, -0.08]], 0);
  for (const s of [-1, 1]) pen.limb(skin, [[s * 0.2, -0.42], [s * 0.26, -0.2], [s * 0.18, -0.03]], [0.055, 0.045, 0.045]);
  for (const s of [-1, 1]) {
    pen.ball(skin, s * 0.17, -0.88, 0.11, 0.11);
  }
  pen.blob(skin, [[-0.3, -0.66], [-0.2, -0.82], [0, -0.86], [0.2, -0.82], [0.3, -0.66], [0.2, -0.54], [0, -0.51], [-0.2, -0.54]]);
  for (const s of [-1, 1]) {
    if (asleep) pen.arc(look.ink, 0.026, s * 0.17, -0.9, 0.06, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.disc(look.pale, s * 0.17, -0.89, 0.075);
      pen.disc(look.ink, s * 0.17 + 0.015, -0.885, 0.04);
    }
  }
  pen.curve(look.ink, 0.026, [[-0.2, -0.67], [-0.1, -0.62], [0.1, -0.62], [0.2, -0.67]]);
  held?.(pen);
  hat?.(pen);
}

/** Swims to the right, the water line is y = 0 */
function swimmingDuck(pen: Pen, body: string, head: string, hat?: (pen: Pen) => void) {
  const { look } = pen;
  const beak = near(look, 35, 0.62);
  pen.blob(body, [[-0.62, -0.34], [-0.44, -0.24], [-0.1, -0.34], [0.2, -0.32], [0.34, -0.14], [0.2, 0.04], [-0.2, 0.06], [-0.5, -0.02]]);
  pen.blob(deep(look, body, 0.25), [[-0.44, -0.18], [-0.16, -0.28], [0.08, -0.2], [0, -0.04], [-0.26, -0.03]]);
  pen.curve(light(look, body, 0.5), 0.024, [[-0.3, -0.12], [-0.14, -0.1], [0.0, -0.16]]);
  pen.limb(head, [[0.18, -0.2], [0.24, -0.46], [0.27, -0.56]], [0.13, 0.085, 0.09]);
  pen.line(look.pale, 0.045, [0.15, -0.38], [0.33, -0.36]);
  pen.ball(head, 0.29, -0.62, 0.155, 0.145);
  pen.blob(beak, [[0.42, -0.68], [0.6, -0.61], [0.62, -0.55], [0.42, -0.54]]);
  pen.disc(look.ink, 0.35, -0.66, 0.026);
  hat?.(pen);
}

type Tint = (hue: number, level: number) => string;
interface Site {
  pen: Pen;
  tint: Tint;
  fur: string;
  /** Colour of a garment */
  dress: string;
  leaf: string;
  wood: string;
}

/** Stands and looks to the right; one unit tall */
function beaver(pen: Pen, fur: string, { dress, hands = [[0.26, -0.36], [0.32, -0.3]], held, hat, asleep }: Critter = {}) {
  const { look } = pen;
  const tail = deep(look, fur, 0.42);
  const belly = light(look, fur, 0.45);
  const flat = (c: Ctx) => { c.moveTo(-0.14, -0.1); c.bezierCurveTo(-0.3, -0.34, -0.72, -0.4, -0.74, -0.16); c.bezierCurveTo(-0.72, 0.03, -0.3, 0.02, -0.14, -0.02); c.closePath(); };
  pen.form(tail, flat);
  pen.clip(flat, () => { for (let k = 0; k < 6; k++) { pen.line(light(look, tail, 0.3), 0.014, [-0.8 + k * 0.13, 0], [-0.6 + k * 0.13, -0.4]); pen.line(light(look, tail, 0.3), 0.014, [-0.8 + k * 0.13, -0.4], [-0.6 + k * 0.13, 0]); } });
  for (const x of [-0.08, 0.14]) pen.ball(tail, x + 0.03, -0.03, 0.12, 0.04);
  pen.limb(deep(look, fur, 0.2), [[0.06, -0.5], [0.16, -0.4], hands[0]], [0.055, 0.045, 0.036]);
  pen.blob(dress ?? fur, [[-0.28, -0.06], [-0.28, -0.32], [-0.16, -0.58], [0.12, -0.58], [0.26, -0.32], [0.24, -0.06], [0, -0.02]]);
  if (dress) for (const y of [-0.16, -0.28]) pen.curve(light(look, dress, 0.6), 0.034, [[-0.26, y], [0, y + 0.05], [0.24, y]]);
  else pen.blob(belly, [[0.0, -0.08], [0.02, -0.34], [0.14, -0.44], [0.2, -0.3], [0.19, -0.08]], 0);
  for (const x of [-0.17, 0.07]) pen.ball(fur, x, -0.95, 0.07);
  pen.blob(fur, [[-0.24, -0.7], [-0.18, -0.9], [0.0, -0.97], [0.18, -0.9], [0.34, -0.74], [0.32, -0.6], [0.1, -0.52], [-0.16, -0.54]]);
  pen.poly(look.pale, [[0.2, -0.6], [0.3, -0.6], [0.29, -0.47], [0.21, -0.47]], 0.012);
  pen.line(look.ink, 0.01, [0.25, -0.59], [0.25, -0.48]);
  pen.ball(belly, 0.22, -0.65, 0.13, 0.085);
  pen.ball(look.ink, 0.32, -0.73, 0.055, 0.042);
  const eye = lightness(fur) < 0.34 ? look.pale : look.ink;
  if (asleep) pen.arc(eye, 0.024, 0.1, -0.79, 0.04, 0.1 * Math.PI, 0.9 * Math.PI);
  else pen.disc(eye, 0.1, -0.78, 0.03, 0.036);
  held?.(pen);
  pen.limb(dress ? deep(look, dress, 0.12) : fur, [[-0.06, -0.48], [0.08, -0.36], hands[1]], [0.06, 0.05, 0.04]);
  pen.ball(tail, hands[1][0], hands[1][1], 0.045);
  hat?.(pen);
}
/** In the water, only the upper part */
function swimmer(pen: Pen, fur: string, held?: (pen: Pen) => void, hat?: (pen: Pen) => void) {
  const { look } = pen;
  pen.ball(deep(look, fur, 0.42), -0.62, -0.02, 0.24, 0.08);
  pen.blob(fur, [[-0.42, 0.02], [-0.3, -0.18], [0.06, -0.2], [0.2, 0.02]]);
  pen.clip((c) => c.rect(-1, -1.5, 2.4, 1.54), () => pen.at(0.14, 0.52, 0.9, (p) => {
    for (const x of [-0.17, 0.07]) p.ball(fur, x, -0.95, 0.07);
    p.blob(fur, [[-0.24, -0.6], [-0.18, -0.9], [0.0, -0.97], [0.18, -0.9], [0.34, -0.74], [0.32, -0.6], [0.1, -0.5], [-0.16, -0.5]]);
    p.poly(look.pale, [[0.2, -0.6], [0.3, -0.6], [0.29, -0.49], [0.21, -0.49]], 0.012);
    p.ball(light(look, fur, 0.45), 0.22, -0.65, 0.13, 0.085);
    p.ball(look.ink, 0.32, -0.73, 0.055, 0.042);
    p.disc(lightness(fur) < 0.34 ? look.pale : look.ink, 0.1, -0.78, 0.03, 0.036);
    held?.(p);
    hat?.(p);
  }));
}
const helmet = (color: string) => (p: Pen) => {
  p.form(color, (c) => { c.moveTo(-0.22, -0.84); c.bezierCurveTo(-0.2, -1.16, 0.18, -1.16, 0.2, -0.86); c.closePath(); });
  p.line(color, 0.05, [-0.22, -0.84], [0.32, -0.86]);
};
const stick = (p: Pen, wood: string, a: Dot, b: Dot, w = 0.045) => {
  p.limb(wood, [a, b], [w, w * 0.85]);
  p.ball(light(p.look, wood, 0.55), b[0], b[1], w * 0.8, w, 0, 0.008);
};

/** Between the canals. The origin is the ground, about 1.1 wide. */
const JOBS: readonly ((site: Site) => void)[] = [
  ({ pen, tint, fur, dress }) => { // The plan is upside down
    beaver(pen, fur, { dress, hands: [[0.3, -0.62], [0.36, -0.34]], hat: helmet(tint(45, 0.75)), held: (p) => {
      p.poly(tint(210, 0.4), [[0.24, -0.68], [0.8, -0.74], [0.84, -0.24], [0.28, -0.2]]);
      p.line(p.look.pale, 0.022, [0.34, -0.58], [0.5, -0.6], [0.51, -0.44], [0.66, -0.46], [0.68, -0.62]);
      p.line(p.look.pale, 0.022, [0.36, -0.3], [0.6, -0.33], [0.6, -0.4]);
      p.poly(p.look.pale, [[0.7, -0.42], [0.78, -0.43], [0.75, -0.3]], 0);
    } });
  },
  ({ pen, tint, fur, dress }) => beaver(pen, fur, { dress, hands: [[0.3, -0.56], [0.3, -0.24]], held: (p) => { // One brings a door
    p.box(tint(4, 0.5), 0.22, -1.08, 0.5, 1.02, 0.01);
    for (const y of [-0.98, -0.52]) p.box(deep(p.look, tint(4, 0.5), 0.24), 0.3, y, 0.34, 0.36, 0.01, 0.01);
    p.ball(tint(45, 0.75), 0.64, -0.56, 0.035);
  } }),
  ({ pen, tint, fur, wood, dress }) => { // This tree is nearly done
    pen.poly(wood, [[0.34, 0.02], [0.4, -0.3], [0.48, -0.38], [0.4, -0.46], [0.36, -1.2], [0.64, -1.2], [0.6, -0.46], [0.52, -0.38], [0.6, -0.3], [0.68, 0.02]]);
    pen.poly(light(pen.look, wood, 0.6), [[0.4, -0.3], [0.48, -0.38], [0.4, -0.46], [0.6, -0.46], [0.52, -0.38], [0.6, -0.3]], 0);
    for (const [x, y, r] of [[0.3, -1.26, 0.24], [0.68, -1.3, 0.26], [0.5, -1.5, 0.28]]) pen.ball(tint(130, 0.42), x, y, r);
    pen.at(-0.04, 0, 0.96, (p) => beaver(p, fur, { dress, hands: [[0.34, -0.5], [0.36, -0.26]] }));
    for (const [x, y] of [[0.3, -0.03], [0.74, -0.02], [0.24, 0.04]]) pen.poly(light(pen.look, wood, 0.6), [[x, y], [x + 0.07, y - 0.03], [x + 0.06, y + 0.03]], 0.008);
  },
  ({ pen, fur, wood, dress }) => { beaver(pen, fur, { dress, hands: [[0.12, -1.0], [0.24, -0.98]], held: (p) => { for (const y of [-1.04, -1.12]) stick(p, wood, [-0.62, y], [0.7, y - 0.02]); } }); },
  ({ pen, tint }) => { // The way costs three flies
    const { look } = pen;
    pen.at(-0.2, 0, 0.8, (p) => frog(p, tint(120, 0.62), light(look, tint(60, 0.82), 0.4), { hat: (q) => { q.box(look.ink, -0.13, -1.26, 0.26, 0.26, 0.02); q.box(look.ink, -0.22, -1.03, 0.44, 0.05, 0.02); } }));
    pen.box(tint(30, 0.5), 0.12, -0.36, 0.54, 0.36, 0.02);
    pen.box(tint(4, 0.52), 0.08, -0.42, 0.62, 0.09, 0.02);
    pen.box(withAlpha(look.pale, 0.7), 0.4, -0.68, 0.2, 0.26, 0.04);
    for (const [x, y] of [[0.46, -0.5], [0.54, -0.6], [0.52, -0.48]]) pen.disc(look.ink, x, y, 0.022);
    pen.poly(look.pale, [[0.12, -0.44], [0.34, -0.48], [0.38, -0.42], [0.16, -0.38]]);
    for (const [x, y] of [[0.1, -0.98], [0.3, -0.86]]) { pen.disc(look.ink, x, y, 0.028); for (const s of [-1, 1]) pen.ball(look.pale, x + s * 0.035, y - 0.03, 0.03, 0.018, s * -0.5, 0.007); }
  },
  ({ pen, tint, fur, dress }) => beaver(pen, fur, { dress, hands: [[0.24, -0.4], [0.3, -0.34]], held: (p) => { // A barrow full of mud
    p.poly(tint(4, 0.5), [[0.3, -0.4], [0.96, -0.4], [0.82, -0.14], [0.42, -0.14]]);
    p.blob(tint(25, 0.36), [[0.34, -0.4], [0.5, -0.58], [0.76, -0.56], [0.92, -0.4]]);
    p.line(p.look.ink, 0.04, [0.26, -0.36], [0.5, -0.24]);
    p.ball(p.look.ink, 0.84, -0.07, 0.085);
    p.disc(p.look.pale, 0.84, -0.07, 0.03);
  }, hat: helmet(tint(45, 0.75)) }),
  ({ pen, tint, fur, wood }) => { // Lunch: the other half of the tree
    pen.ball(wood, 0, -0.1, 0.5, 0.12);
    pen.at(-0.08, -0.16, 0.82, (p) => beaver(p, fur, { asleep: true, hands: [[0.26, -0.56], [0.36, -0.52]], held: (q) => stick(q, wood, [0.1, -0.52], [0.66, -0.56], 0.05) }));
    pen.box(tint(200, 0.5), 0.36, -0.34, 0.16, 0.18, 0.03);
  },
  ({ pen, tint, fur, dress }) => { // Mother and two apprentices
    pen.at(-0.1, 0, 0.98, (p) => beaver(p, fur, { dress, hands: [[0.3, -0.5], [0.4, -0.7]], hat: (q) => q.line(tint(4, 0.52), 0.08, [-0.2, -0.86], [0.02, -0.98], [0.2, -0.88]) }));
    for (const [x, s] of [[0.36, 0.5], [0.66, 0.44]]) pen.at(x, 0.02, s, (p) => beaver(p, light(p.look, fur, 0.16), { hat: helmet(tint(45, 0.75)) }), 0, true);
  },
  ({ pen, tint, fur, wood, dress }) => { // Saws, because teeth are for eating
    for (const [x0, x1] of [[0.32, 0.42], [0.86, 0.76]]) pen.line(wood, 0.06, [x0, 0.02], [x1, -0.32]);
    stick(pen, wood, [0.24, -0.38], [0.98, -0.38], 0.09);
    pen.at(-0.06, 0, 0.96, (p) => beaver(p, fur, { dress, hands: [[0.3, -0.56], [0.36, -0.6]], held: (q) => { q.poly(lerpColor(q.look.pale, q.look.ink, 0.3), [[0.36, -0.64], [0.86, -0.42], [0.82, -0.32], [0.34, -0.5]]); q.ball(tint(4, 0.5), 0.36, -0.58, 0.08); } }));
  },
];

const LODGE = ({ pen, tint, wood, fur }: Site) => {
  pen.form(deep(pen.look, wood, 0.25), (c) => { c.moveTo(-0.66, 0.04); c.bezierCurveTo(-0.6, -1.0, 0.6, -1.0, 0.66, 0.04); c.closePath(); });
  for (let k = 0; k < 13; k++) {
    const a = -Math.PI + ((k + 0.5) / 13) * Math.PI;
    const [x, y] = [Math.cos(a) * 0.52, Math.sin(a) * 0.62];
    stick(pen, k % 3 ? wood : light(pen.look, wood, 0.2), [x - 0.24, y + (k % 2 ? 0.16 : 0.04) + 0.08], [x + 0.24, y + (k % 2 ? 0.02 : 0.18) + 0.08], 0.05);
  }
  pen.form(pen.look.ink, (c) => { c.moveTo(-0.2, 0.05); c.lineTo(-0.2, -0.2); c.arc(0, -0.2, 0.2, Math.PI, TAU); c.lineTo(0.2, 0.05); c.closePath(); });
  pen.clip((c) => c.rect(-0.3, -0.5, 0.6, 0.55), () => pen.at(-0.04, 0.24, 0.5, (p) => beaver(p, fur)));
  pen.box(tint(4, 0.5), 0.26, -0.98, 0.12, 0.24, 0.01);
  pen.line(pen.look.ink, 0.024, [-0.1, -0.66], [-0.1, -1.0]);
  pen.poly(tint(45, 0.75), [[-0.1, -1.0], [0.12, -0.93], [-0.1, -0.85]]);
};

// scheme-mode: semantic — water and grass are tints, furs are browns, clothes and doors take the foreground colours
export const beaverCanalMaze: PatternGenerator = {
  name: 'beaver-canal-maze',
  displayName: 'Beaver Canal Maze',
  description:
    'A true maze of canals that beavers dug until nobody could find the way: dams, bridges, a ferry for one, a lost duck, a foreman with the plan upside down, somebody with a door, and a frog who sells the way for flies.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const canalWidth = getParam(options, paramDefs, 'canalWidth');
    const dams = getParam(options, paramDefs, 'dams');
    const traffic = getParam(options, paramDefs, 'traffic');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.156, 58);
    const tint: Tint = (hue, level) => near(look, hue, level);
    const digs = forkRand(rand);
    const [turnJob, turnSwim, inAt, outAt] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const nodeAt = forkPlaces(rand);
    const grassAt = forkPlaces(rand);

    const grass = night ? tint(145, 0.3) : tint(130, single ? 0.72 : 0.56);
    const water = night ? tint(205, single ? 0.62 : 0.5) : tint(200, single ? 0.42 : 0.74);
    const earth = night ? tint(25, 0.24) : tint(28, single ? 0.3 : 0.42);
    const wood = tint(30, night ? 0.56 : 0.5);
    const leaf = tint(135, night ? 0.44 : 0.4);
    const furs = [tint(22, night ? 0.46 : 0.38), tint(28, night ? 0.56 : 0.48), tint(18, night ? 0.4 : 0.32)];
    const dyes = [tint(4, 0.52), tint(45, 0.72), tint(290, 0.5), tint(215, 0.4), tint(345, 0.64)];

    const frame = enterVisibleFrame(ctx, options);
    ctx.fillStyle = grass;
    ctx.fillRect(-1, -1, frame.width + 2, frame.height + 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [wide, high] = [frame.width / unit, frame.height / unit];
    const cols = Math.max(2, Math.round(wide / 1.42));
    const rows = Math.max(2, Math.round(high / 1.24));
    const [cw, ch] = [wide / cols, high / rows];
    const canal = 0.52 * canalWidth;

    // ── Dig: a random walk that never meets itself, so exactly one way joins any two places
    const middle = Array.from({ length: cols * rows }, (_, id): Dot => {
      const [i, j] = [id % cols, Math.floor(id / cols)];
      const [dx, dy] = rolls(cellAt(i, j), 2);
      return [(i + 0.5 + (dx - 0.5) * 0.2) * cw, (j + 0.54 + (dy - 0.5) * 0.12) * ch];
    });
    const open = Array.from({ length: cols * rows }, () => new Set<number>());
    const around = (id: number) => {
      const [i, j] = [id % cols, Math.floor(id / cols)];
      return [i > 0 ? id - 1 : -1, i < cols - 1 ? id + 1 : -1, j > 0 ? id - cols : -1, j < rows - 1 ? id + cols : -1].filter((other) => other >= 0);
    };
    const seen = new Set([0]);
    const trail = [0];
    while (trail.length) {
      const here = trail[trail.length - 1];
      const free = around(here).filter((other) => !seen.has(other));
      if (!free.length) { trail.pop(); continue; }
      const next = free[Math.floor(digs() * free.length)];
      open[here].add(next);
      open[next].add(here);
      seen.add(next);
      trail.push(next);
    }
    const start = Math.floor(inAt * rows) * cols;
    const goal = Math.floor(outAt * rows) * cols + cols - 1;
    const from = new Map<number, number>([[start, start]]);
    for (const id of from.keys()) for (const next of open[id]) if (!from.has(next)) from.set(next, id);
    const way = new Set([goal]);
    for (let id = goal; id !== start; id = from.get(id) ?? start) way.add(from.get(id) ?? start);

    const door = (a: number, b: number): Dot => {
      const [i, j] = [a % cols, Math.floor(a / cols)];
      if (b === a + 1 || b === a - 1) return [(i + (b > a ? 1 : 0)) * cw, (j + 0.54) * ch];
      return [(i + 0.5) * cw, (j + (b > a ? 1 : 0)) * ch];
    };
    const waterway = (c: Ctx, dy: number) => {
      for (let id = 0; id < cols * rows; id++) {
        const [mx, my] = middle[id];
        const ends = [...open[id]].map((other) => door(id, other));
        if (id === start) ends.push([-0.5, my]);
        if (id === goal) ends.push([wide + 0.5, my]);
        for (const [k, a] of ends.entries()) {
          if (ends.length === 1) { c.moveTo(a[0], a[1] + dy); c.lineTo(mx, my + dy); }
          for (const b of ends.slice(k + 1)) { c.moveTo(a[0], a[1] + dy); c.quadraticCurveTo(mx, my + dy, b[0], b[1] + dy); }
        }
      }
    };

    // ── Mown stripes and small plants between the canals, then the water
    for (let i = 0; i < wide / 0.34; i++) for (let j = 0; j < high / 0.34; j++) {
      const [show, dx, dy, kind] = rolls(grassAt(i, j), 4);
      if (show > 0.42) continue;
      const [x, y] = [(i + dx) * 0.34, (j + dy) * 0.34];
      if (kind < 0.7) for (const s of [-1, 0, 1]) pen.line(kind < 0.35 ? leaf : light(look, grass, 0.3), 0.02, [x, y], [x + s * 0.05, y - 0.08]);
      else { pen.disc(pale, x, y, 0.035); pen.disc(tint(45, 0.75), x, y, 0.015); }
    }
    pen.stroke(ink, canal + 0.13, (c) => { waterway(c, -0.05); });
    pen.stroke(light(look, leaf, 0.12), canal + 0.1, (c) => { waterway(c, -0.05); });
    pen.stroke(earth, canal, (c) => { waterway(c, -0.07); });
    pen.stroke(deep(look, water, 0.24), canal, (c) => { waterway(c, 0.0); });
    pen.stroke(water, canal - 0.05, (c) => { waterway(c, 0.05); });

    // ── Everything that stands or swims, from the back to the front
    const things: { y: number; draw: () => void }[] = [];
    const put = (y: number, draw: () => void) => things.push({ y, draw });
    const foam = lerpColor(water, pale, 0.65);
    for (let id = 0; id < cols * rows; id++) {
      const [i, j] = [id % cols, Math.floor(id / cols)];
      const own = cellAt(i, j + 5000);
      const [show, kindRoll, flip, damRoll, reed, furRoll, dye, rx] = rolls(own, 8);
      const [x, y] = middle[id];
      for (const [k, other] of [...open[id]].entries()) {
        const [ax, ay] = door(id, other);
        const [px, py] = [mix(x, ax, 0.6 + rx * 0.3), mix(y, ay, 0.6 + rx * 0.3) + 0.06];
        pen.curve(foam, 0.02, [[px - 0.12, py + k * 0.03], [px - 0.04, py - 0.025 + k * 0.03], [px + 0.04, py + 0.015 + k * 0.03], [px + 0.12, py - 0.015 + k * 0.03]]);
      }
      const fur = furs[Math.floor(furRoll * 3)];
      const site = (p: Pen): Site => ({ pen: p, tint, fur, dress: dyes[Math.floor(dye * 5)], leaf, wood });
      // Dams and gates only where the way does not go; bridges over the way
      const [behind, over] = [from.get(id) ?? id, way.has(id)];
      let held = false;
      if (behind !== id) {
        const [dx, dy] = door(id, behind);
        const level = Math.abs(behind - id) === 1;
        if (damRoll < dams * (over ? 0.5 : 0.62)) {
          held = !level;
          if (over) put(dy + (level ? canal * 0.7 : 0.1), () => pen.at(dx, dy, 1, (p) => { // A bridge
            const w = canal / 2 + 0.14;
            if (level) {
              for (const s of [-1, 1]) for (let k = 0; k < 2; k++) p.line(deep(look, wood, 0.3), 0.06, [s * 0.2, (k - 0.5) * canal * 0.8], [s * 0.2, (k - 0.5) * canal * 0.8 + 0.16]);
              for (let k = 0; k < 7; k++) p.box(k % 2 ? wood : light(look, wood, 0.24), -0.22, -w - 0.04 + (k / 7) * w * 2, 0.44, (w * 2) / 7 - 0.01, 0.01, 0.01);
              for (const s of [-1, 1]) p.line(tint(4, 0.52), 0.05, [s * 0.23, -w - 0.14], [s * 0.23, w - 0.14]);
            } else {
              p.form(wood, (c) => { c.moveTo(-w - 0.08, 0.12); c.quadraticCurveTo(0, -0.3, w + 0.08, 0.12); c.lineTo(w + 0.08, 0.24); c.quadraticCurveTo(0, -0.1, -w - 0.08, 0.24); c.closePath(); });
              for (let k = -3; k <= 3; k++) p.line(deep(look, wood, 0.35), 0.014, [k * w * 0.27, -0.07 + (k * k) * 0.018], [k * w * 0.27, 0.05 + (k * k) * 0.018]);
              p.curve(tint(4, 0.52), 0.045, [[-w, -0.12], [0, -0.32], [w, -0.12]]);
              for (const k of [-0.9, 0, 0.9]) p.line(tint(4, 0.52), 0.035, [k * w, k ? -0.12 : -0.32], [k * w, k ? 0.1 : -0.08]);
            }
          }));
          else if (reed < 0.7) put(dy + 0.18, () => pen.at(dx, dy, 1, (p) => { // A dam of sticks
            const w = canal / 2 + 0.16;
            if (level) for (let k = 0; k < 9; k++) stick(p, k % 3 === 1 ? light(look, wood, 0.24) : k % 3 ? deep(look, wood, 0.2) : wood, [-0.24 + (k % 4) * 0.05, -w + (k / 8) * w * 2 + (k % 2) * 0.1], [0.26 - (k % 3) * 0.05, -w + (k / 8) * w * 2 - (k % 2) * 0.08], 0.052);
            else {
              p.blob(earth, [[-w, 0.16], [-w * 0.6, -0.08], [0, -0.14], [w * 0.6, -0.08], [w, 0.16]]);
              for (let k = 0; k < 9; k++) stick(p, k % 3 === 1 ? light(look, wood, 0.24) : k % 3 ? deep(look, wood, 0.2) : wood, [-w + (k % 3) * 0.12, 0.16 - k * 0.036 + (k % 2) * 0.05], [w - (k % 4) * 0.09, 0.16 - k * 0.036 - (k % 2) * 0.04], 0.05);
            }
            p.curve(foam, 0.026, level ? [[0.32, -w * 0.6], [0.36, 0], [0.32, w * 0.6]] : [[-w * 0.6, 0.26], [0, 0.31], [w * 0.6, 0.26]]);
          }));
          else put(dy + 0.18, () => pen.at(dx, dy, 1, (p) => { // A gate with two wings
            const w = canal / 2 + 0.04;
            const color = dyes[Math.floor(dye * 5)];
            if (level) { p.box(color, -0.07, -w - 0.18, 0.14, w * 2 + 0.2, 0.01); for (const y0 of [-w - 0.1, 0, w - 0.1]) p.line(pale, 0.035, [-0.05, y0], [0.05, y0]); p.ball(wood, 0, -w - 0.22, 0.1); p.ball(wood, 0, w, 0.1); } else {
              for (const s of [-1, 1]) { p.box(color, s < 0 ? -w : 0.01, -0.22, w - 0.01, 0.42, 0.01); p.line(pale, 0.04, [s * 0.04, 0.14], [s * (w - 0.05), -0.16]); p.line(wood, 0.1, [s * (w + 0.02), 0.22], [s * (w + 0.02), -0.36]); }
            }
          }));
        }
      }
      if (show < traffic * 0.62 && !held) {
        const kind = wrapIndex(i * 3 + j * 2 + Math.floor(turnSwim * 7), 7);
        put(y + 0.12, () => pen.at(x, y + 0.13, 0.6, (p) => {
          const { fur: coat } = site(p);
          for (const r of [0.6, 0.82]) p.arc(foam, 0.022, 0, 0.0, r, 0.12, 0.7);
          p.curve(foam, 0.026, [[-0.9, 0.08], [-0.2, 0.12], [0.5, 0.08]]);
          if (kind === 0) { // Lost, for the third time
            swimmingDuck(p, pale, tint(140, 0.4));
            for (const [dx, dy, r] of [[0.62, -0.92, 0.05], [0.74, -1.08, 0.07]]) p.ball(pale, dx, dy, r);
            p.blob(pale, [[0.6, -1.2], [0.94, -1.16], [1.1, -1.36], [0.92, -1.62], [0.58, -1.6], [0.44, -1.38]]);
            p.box(tint(45, 0.75), 0.68, -1.4, 0.2, 0.15, 0.01, 0.01);
            p.poly(tint(4, 0.5), [[0.62, -1.39], [0.78, -1.53], [0.94, -1.39]], 0.01);
          } else if (kind === 3) { // A ferry for one
            for (const k of [0, 1, 2]) stick(p, k === 1 ? light(look, wood, 0.2) : wood, [-0.66, -0.02 + k * 0.07], [0.66, -0.02 + k * 0.07], 0.06);
            p.at(-0.34, -0.04, 0.95, (q) => beaver(q, coat, { hands: [[0.26, -0.56], [0.3, -0.42]], held: (r) => r.line(tint(35, 0.6), 0.05, [0.22, -1.16], [0.42, 0.3]), hat: (r) => { r.box(tint(215, 0.32), -0.18, -1.08, 0.36, 0.17, 0.06); r.line(tint(45, 0.75), 0.05, [-0.16, -0.92], [0.28, -0.9]); } }));
            p.at(0.38, -0.04, 0.56, (q) => mouse(q, tint(30, 0.6), { dress: tint(345, 0.6), hands: [[0.12, -0.3], [0.2, -0.3]], held: (r) => r.box(tint(28, 0.4), 0.06, -0.28, 0.3, 0.24, 0.03) }), 0, true);
          } else if (kind === 5) { // In a barrel, with a paddle
            p.at(0, 0.2, 0.96, (q) => beaver(q, coat, { hands: [[0.34, -0.6], [0.4, -0.5]], held: (r) => { r.line(tint(35, 0.6), 0.05, [0.2, -0.84], [0.62, 0.0]); r.ball(tint(35, 0.6), 0.64, 0.04, 0.08, 0.13, -0.45); } }));
            p.poly(wood, [[-0.42, -0.28], [0.42, -0.28], [0.34, 0.1], [-0.34, 0.1]]);
            for (const k of [-0.2, 0, 0.2]) p.line(deep(look, wood, 0.35), 0.02, [k, -0.26], [k * 0.86, 0.08]);
            for (const k of [-0.2, 0.02]) p.line(ink, 0.04, [-0.4 - k * 0.2, k], [0.4 + k * 0.2, k]);
          } else swimmer(p, coat, kind === 1 || kind === 6 ? (q) => stick(q, wood, [0.12, -0.44], [0.62, -0.66], 0.05) : kind === 2 ? (q) => { q.line(leaf, 0.03, [0.3, -0.52], [0.62, -0.72]); for (const [lx, ly] of [[0.5, -0.74], [0.66, -0.76], [0.6, -0.62]]) q.ball(leaf, lx, ly, 0.1, 0.05, -0.5); } : undefined, kind === 4 ? helmet(tint(45, 0.75)) : undefined);
        }, 0, flip < 0.5));
      }
    }
    // ── On the corners of the banks
    for (let j = 1; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      const own = nodeAt(i, j);
      const [show, flip, furRoll, dye, dx, tree] = rolls(own, 6);
      const [x, y] = [(i + (dx - 0.5) * 0.12) * cw, j * ch + 0.12];
      const site = (p: Pen): Site => ({ pen: p, tint, fur: furs[Math.floor(furRoll * 3)], dress: dyes[Math.floor(dye * 5)], leaf, wood });
      const edge = i === 0 || i === cols || j === rows;
      const job = wrapIndex(i * 2 + j * 5 + Math.floor(turnJob * JOBS.length), JOBS.length);
      // A canal between two corners passes straight through: find out if somebody can stand here
      const lodge = wrapIndex(i * 3 + j * 4 + Math.floor(turnJob * 11), 11) === 0;
      if (!edge && show < traffic * 0.8) put(y, () => { pen.disc(withAlpha(ink, 0.2), x + 0.05, y, 0.4, 0.06); pen.at(x, y, lodge ? 0.72 : 0.64, (p) => (lodge ? LODGE : JOBS[job])(site(p)), 0, flip < 0.5); });
      else put(y, () => pen.at(x, y - (j === rows ? 0.1 : 0), 0.72, (p) => {
        if (tree < 0.34) { // Gnawed stump with chips
          p.poly(wood, [[-0.2, 0.03], [-0.14, -0.2], [0, -0.36], [0.14, -0.2], [0.2, 0.03]]);
          p.poly(light(look, wood, 0.6), [[-0.14, -0.2], [0, -0.36], [0.14, -0.2], [0, -0.15]]);
          for (const [cx, cy] of [[0.3, 0.02], [-0.3, 0.04], [0.36, -0.05]]) p.poly(light(look, wood, 0.6), [[cx, cy], [cx + 0.07, cy - 0.04], [cx + 0.05, cy + 0.02]], 0.008);
        } else if (tree < 0.68) { // Birch
          p.limb(pale, [[0, 0.02], [0.02, -0.8]], [0.07, 0.05]);
          for (const y0 of [-0.16, -0.32, -0.5]) p.line(ink, 0.02, [-0.04, y0], [0.02, y0 - 0.01]);
          for (const [cx, cy, r] of [[-0.2, -0.74, 0.22], [0.22, -0.8, 0.22], [0.0, -1.0, 0.27]]) p.ball(leaf, cx, cy, r);
          for (const [cx, cy] of [[-0.2, -0.78], [0.18, -0.86], [0, -1.08]]) p.disc(light(look, leaf, 0.24), cx, cy, 0.08);
        } else for (const [k, h] of [[-0.18, 0.5], [-0.06, 0.74], [0.07, 0.6], [0.19, 0.42]]) { p.line(leaf, 0.035, [k * 0.6, 0.02], [k, -h]); p.limb(tint(22, 0.4), [[k, -h], [k * 1.05, -h - 0.18]], [0.045, 0.045]); }
      }));
    }
    for (const { draw } of things.sort((a, b) => a.y - b.y)) draw();
    ctx.restore();
  },
};
