import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gadgetSize', label: 'Gadget Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cabling', label: 'Cabling (short to tangled)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'gossip', label: 'Gossip', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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

// ── Small things, about one unit large ─────────

const starPath = (points: number, outer: number, inner: number, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? inner : outer, turn + (i / points) * Math.PI));
  c.closePath();
};
const heartPath = (r: number) => (c: Ctx) => {
  c.moveTo(0, r);
  c.bezierCurveTo(-r * 1.9, -r * 0.2, -r * 0.9, -r * 1.5, 0, -r * 0.45);
  c.bezierCurveTo(r * 0.9, -r * 1.5, r * 1.9, -r * 0.2, 0, r);
};
/** Swims to the right */
const fishPath = (r: number) => (c: Ctx) => {
  c.moveTo(r, 0);
  c.quadraticCurveTo(r * 0.3, -r * 0.8, -r * 0.45, -r * 0.08);
  c.lineTo(-r, -r * 0.5);
  c.quadraticCurveTo(-r * 0.75, 0, -r, r * 0.5);
  c.lineTo(-r * 0.45, r * 0.08);
  c.quadraticCurveTo(r * 0.3, r * 0.8, r, 0);
};
/** Points to the right, starts at the origin */
const leafPath = (long: number, wide: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.quadraticCurveTo(long * 0.4, -wide, long, 0);
  c.quadraticCurveTo(long * 0.4, wide, 0, 0);
};
function note(pen: Pen, color: string, r: number, pair = false) {
  pen.disc(color, -r * 0.3, r * 0.5, r * 0.34, r * 0.25, -0.4);
  pen.line(color, r * 0.14, [0, r * 0.45], [0, -r * 0.7]);
  if (pair) {
    pen.disc(color, r * 0.6, r * 0.35, r * 0.34, r * 0.25, -0.4);
    pen.line(color, r * 0.14, [r * 0.9, r * 0.3], [r * 0.9, -r * 0.85]);
    pen.line(color, r * 0.28, [0, -r * 0.65], [r * 0.9, -r * 0.8]);
  } else pen.line(color, r * 0.16, [0, -r * 0.7], [r * 0.45, -r * 0.3]);
}

// ── Faces made of knobs and slots ─────────

type Feel = 'glad' | 'whisper' | 'gasp' | 'grin' | 'sleepy' | 'sour';

interface Paint {
  /** Enamel, a second enamel, metal */
  body: string;
  second: string;
  metal: string;
  dark: string;
  glow: string;
}

/** Two knobs with a pointer that looks to one side, and a slot below */
function face(pen: Pen, paint: Paint, x: number, y: number, size: number, feel: Feel, gaze: number, gap = 0.36) {
  const { look } = pen;
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      p.ball(paint.metal, s * gap, 0, 0.24, 0.24, 0, 0.05);
      if (feel === 'sleepy') {
        p.clip((c) => c.arc(s * gap, 0, 0.22, 0, TAU), () => p.flat(paint.second, s * gap - 0.3, -0.3, 0.6, 0.32));
        p.line(paint.dark, 0.05, [s * gap - 0.2, 0.02], [s * gap + 0.2, 0.02]);
      } else {
        const r = feel === 'gasp' ? 0.09 : 0.12;
        p.disc(paint.dark, s * gap + gaze * 0.08, feel === 'gasp' ? -0.02 : 0.02, r, r * 1.15);
        p.disc(look.pale, s * gap + gaze * 0.08 - 0.03, -0.03, 0.035);
      }
      if (feel === 'sour') p.line(paint.dark, 0.07, [s * (gap - 0.2), -0.2], [s * (gap + 0.2), -0.32]);
      if (feel === 'gasp' || feel === 'whisper') p.arc(paint.dark, 0.05, s * gap, -0.1, 0.27, 1.2 * Math.PI, 1.8 * Math.PI);
    }
    const my = 0.44;
    if (feel === 'grin' || feel === 'glad') p.form(paint.dark, (c) => {
      const w = feel === 'grin' ? 0.42 : 0.28;
      c.moveTo(-w, my - 0.06);
      c.quadraticCurveTo(0, my + 0.04, w, my - 0.06);
      c.quadraticCurveTo(0, my + (feel === 'grin' ? 0.5 : 0.3), -w, my - 0.06);
    }, 0.03);
    else if (feel === 'gasp') p.ball(paint.dark, 0, my + 0.05, 0.13, 0.17, 0, 0.03);
    else if (feel === 'whisper') p.ball(paint.dark, gaze * 0.2, my, 0.1, 0.1, 0, 0.03);
    else p.box(paint.dark, -0.22, my - 0.04, 0.44, 0.09, 0.04, 0.03);
  });
}
const shine = (pen: Pen, x: number, y: number, h: number, w = 0.06) => pen.flat(withAlpha(pen.look.pale, 0.55), x, y, w, h, w / 2);
const feet = (pen: Pen, paint: Paint, half: number) => [-1, 1].forEach((s) => pen.box(paint.dark, s * half - 0.1, -0.1, 0.2, 0.1, 0.03));

// ── Fourteen machines and a clock. Each stands on y = 0, one or two units wide. ─────────

type Machine = (pen: Pen, paint: Paint, feel: Feel, gaze: number, talk: boolean) => void;
const steam = (pen: Pen, color: string, x: number, y: number, size: number) => {
  for (const [dx, dy, r] of [[0, 0, 0.13], [0.2, -0.16, 0.18], [0.5, -0.26, 0.24], [0.84, -0.2, 0.17]]) pen.ball(color, x + dx * size, y + dy * size, r * size, r * size, 0, 0.022);
};
const MACHINES: readonly { wide: number; high: number; draw: Machine }[] = [
  { wide: 1.75, high: 1.7, draw: (pen, paint, feel, gaze, talk) => { // Kettle
    const { look } = pen;
    pen.stroke(paint.dark, 0.17, (c) => c.arc(0, -1.05, 0.58, Math.PI * 1.08, Math.PI * 1.92));
    pen.stroke(paint.second, 0.09, (c) => c.arc(0, -1.05, 0.58, Math.PI * 1.25, Math.PI * 1.75));
    pen.limb(paint.body, [[0.5, -0.5], [0.85, -0.75], [0.98, -1.1]], [0.17, 0.12, 0.09]);
    pen.solid(paint.body, (c) => {
      c.moveTo(-0.74, -0.08);
      c.bezierCurveTo(-0.92, -0.7, -0.5, -1.16, 0, -1.16);
      c.bezierCurveTo(0.5, -1.16, 0.92, -0.7, 0.74, -0.08);
      c.closePath();
    }, -0.12, -0.05);
    pen.box(paint.metal, -0.8, -0.16, 1.6, 0.16, 0.06);
    pen.ball(paint.metal, 0, -1.16, 0.32, 0.1);
    pen.ball(paint.dark, 0, -1.3, 0.09);
    shine(pen, -0.58, -0.75, 0.4);
    face(pen, paint, 0, -0.68, 0.72, feel, gaze);
    if (talk) steam(pen, lerpColor(look.pale, paint.body, 0.12), 1.08, -1.3, 1);
  } },
  { wide: 1.7, high: 1.4, draw: (pen, paint, feel, gaze, talk) => { // Toaster
    const crust = near(pen.look, 32, 0.6);
    for (const [x, up, t] of talk ? [[-0.25, 1.95, -0.25], [0.3, 1.5, 0.12]] : [[-0.25, 1.2, 0], [0.3, 1.16, 0]]) pen.at(x, -up, 1, (p) => {
      p.form(crust, (c) => {
        c.moveTo(-0.22, 0.24);
        c.lineTo(-0.22, -0.08);
        c.bezierCurveTo(-0.36, -0.32, 0.36, -0.32, 0.22, -0.08);
        c.lineTo(0.22, 0.24);
        c.closePath();
      });
      p.disc(lerpColor(crust, p.look.pale, 0.55), 0, 0.02, 0.15, 0.17);
    }, t);
    feet(pen, paint, 0.5);
    pen.solid(paint.body, (c) => {
      c.moveTo(-0.78, -0.08);
      c.lineTo(-0.78, -0.6);
      c.quadraticCurveTo(-0.76, -1.08, -0.4, -1.08);
      c.lineTo(0.4, -1.08);
      c.quadraticCurveTo(0.76, -1.08, 0.78, -0.6);
      c.lineTo(0.78, -0.08);
      c.closePath();
    }, -0.12, 0);
    pen.flat(paint.dark, -0.5, -1.05, 1.02, 0.08, 0.03);
    pen.flat(paint.second, -0.77, -0.24, 1.54, 0.1);
    pen.box(paint.dark, 0.74, -0.8, 0.2, 0.14, 0.04);
    shine(pen, -0.66, -0.82, 0.42);
    face(pen, paint, 0, -0.72, 0.72, feel, gaze);
    if (talk) for (const s of [-1, 1]) pen.arc(pen.look.pale, 0.035, s * 0.34, -1.24, 0.1, s > 0 ? -1.2 : -2.6, s > 0 ? -0.4 : -1.9);
  } },
  { wide: 2.1, high: 1.75, draw: (pen, paint, feel, gaze) => { // Mixer that goes round and round
    pen.box(paint.body, -0.9, -0.2, 1.75, 0.2, 0.09);
    pen.solid(paint.body, (c) => {
      c.moveTo(-0.86, -0.14);
      c.lineTo(-0.82, -1);
      c.lineTo(-0.34, -1);
      c.quadraticCurveTo(-0.36, -0.4, -0.2, -0.14);
      c.closePath();
    }, -0.08, 0);
    pen.line(paint.dark, 0.09, [0.42, -1.05], [0.42, -0.7]);
    pen.form(paint.metal, (c) => {
      c.moveTo(0, -0.74);
      c.lineTo(0.92, -0.74);
      c.quadraticCurveTo(0.88, -0.2, 0.62, -0.18);
      c.lineTo(0.3, -0.18);
      c.quadraticCurveTo(0.04, -0.2, 0, -0.74);
    });
    pen.ball(lerpColor(pen.look.pale, paint.second, 0.2), 0.46, -0.76, 0.46, 0.09);
    for (const t of [0.4, 2.4, 4.4]) pen.stroke(withAlpha(pen.look.pale, 0.9), 0.035, (c) => c.ellipse(0.46, -0.86, 0.6, 0.15, 0, t, t + 1.2));
    pen.solid(paint.body, (c) => c.roundRect(-0.94, -1.72, 1.86, 0.78, 0.36), -0.1, -0.06);
    pen.flat(paint.second, -0.84, -1.12, 1.6, 0.08, 0.04);
    pen.ball(paint.metal, 0.93, -1.36, 0.1, 0.2);
    face(pen, paint, 0.1, -1.46, 0.62, feel, gaze, 0.42);
  } },
  { wide: 1.65, high: 2.5, draw: (pen, paint, feel, gaze) => { // The fridge stays cool
    feet(pen, paint, 0.5);
    pen.solid(paint.body, (c) => c.roundRect(-0.74, -2.5, 1.48, 2.42, 0.3), -0.12, 0);
    pen.line(deep(pen.look, paint.body, 0.55), 0.045, [-0.73, -1.7], [0.73, -1.7]);
    for (const [y, h] of [[-2.1, 0.3], [-1.55, 0.5]]) pen.box(paint.metal, 0.5, y, 0.1, h, 0.04);
    pen.at(-0.32, -2.12, 1, (p) => {
      p.box(paint.second, -0.17, -0.14, 0.34, 0.28, 0.03);
      p.at(0, 0.01, 1, (q) => q.form(paint.glow, heartPath(0.08), 0));
    }, -0.12);
    shine(pen, -0.62, -1.5, 0.9);
    face(pen, paint, -0.06, -1.24, 0.82, feel === 'gasp' ? 'sour' : feel, gaze);
    pen.box(paint.metal, -0.5, -0.32, 1, 0.12, 0.03);
  } },
  { wide: 2.05, high: 2.1, draw: (pen, paint, feel, gaze, talk) => { // The radio knows better
    pen.line(paint.metal, 0.05, [0.5, -1.2], [1.0, -2.05]);
    pen.ball(paint.glow, 1.0, -2.08, 0.07);
    pen.solid(paint.body, (c) => {
      c.moveTo(-0.92, 0);
      c.lineTo(-0.92, -0.65);
      c.bezierCurveTo(-0.92, -1.62, 0.92, -1.62, 0.92, -0.65);
      c.lineTo(0.92, 0);
      c.closePath();
    }, -0.12, 0);
    pen.form(lerpColor(paint.second, pen.look.pale, 0.35), (c) => {
      c.moveTo(-0.66, -0.76);
      c.bezierCurveTo(-0.6, -1.34, 0.6, -1.34, 0.66, -0.76);
      c.closePath();
    });
    for (const x of [-0.44, -0.22, 0, 0.22, 0.44]) pen.line(paint.body, 0.08, [x, -0.8], [x * 0.86, -1.14 + Math.abs(x) * 0.3]);
    face(pen, paint, 0, -0.5, 0.76, feel, gaze, 0.56);
    if (talk) for (const k of [0, 1, 2]) pen.arc(paint.glow, 0.05, 1.0, -2.08, 0.2 + k * 0.14, -0.9, 0.5);
  } },
  { wide: 1.15, high: 1.4, draw: (pen, paint, feel, gaze, talk) => { // Egg timer
    pen.solid(paint.body, (c) => {
      c.moveTo(-0.5, -0.02);
      c.bezierCurveTo(-0.66, -0.7, -0.34, -1.34, 0, -1.34);
      c.bezierCurveTo(0.34, -1.34, 0.66, -0.7, 0.5, -0.02);
      c.closePath();
    }, -0.1, 0);
    pen.box(paint.second, -0.56, -0.56, 1.12, 0.12, 0.03);
    for (let i = 0; i < 7; i++) pen.line(paint.dark, 0.03, [-0.45 + i * 0.15, -0.54], [-0.45 + i * 0.15, i % 3 ? -0.5 : -0.46]);
    face(pen, paint, 0, -0.92, 0.5, talk ? 'gasp' : feel, gaze);
    pen.poly(paint.glow, [[-0.05, -0.3], [0.05, -0.3], [0, -0.44]], 0.02);
    if (talk) for (const s of [-1, 1]) for (const k of [0, 1]) pen.arc(pen.look.pale, 0.045, 0, -0.75, 0.78 + k * 0.15, s > 0 ? -0.5 : Math.PI - 0.5, s > 0 ? 0.5 : Math.PI + 0.5);
  } },
  { wide: 1.6, high: 2.0, draw: (pen, paint, feel, gaze, talk) => { // Percolator
    pen.stroke(paint.dark, 0.16, (c) => {
      c.moveTo(-0.44, -1.4);
      c.bezierCurveTo(-0.98, -1.4, -0.95, -0.6, -0.5, -0.5);
    });
    pen.limb(paint.metal, [[0.4, -0.95], [0.66, -1.15], [0.78, -1.45]], [0.16, 0.1, 0.07]);
    pen.solid(paint.metal, (c) => {
      c.moveTo(-0.56, -0.16);
      c.lineTo(-0.4, -1.55);
      c.lineTo(0.4, -1.55);
      c.lineTo(0.56, -0.16);
      c.closePath();
    }, -0.1, 0);
    pen.box(paint.body, -0.62, -0.32, 1.24, 0.32, 0.08);
    pen.form(paint.body, (c) => {
      c.moveTo(-0.44, -1.52);
      c.quadraticCurveTo(0, -1.98, 0.44, -1.52);
      c.closePath();
    });
    pen.ball(withAlpha(lerpColor(near(pen.look, 26, 0.4), pen.look.pale, 0.3), 0.95), 0, -1.86, 0.14, 0.15);
    face(pen, { ...paint, metal: pen.look.pale }, 0, -1.08, 0.62, feel, gaze);
    if (talk) for (const [x, y, r] of [[-0.05, -2.15, 0.06], [0.1, -2.3, 0.08], [-0.08, -2.48, 0.05]]) pen.ball(paint.second, x, y, r, r, 0, 0.02);
  } },
  { wide: 1.4, high: 2.2, draw: (pen, paint, feel, gaze) => { // Blender
    const juice = paint.second;
    pen.form(withAlpha(lerpColor(pen.look.pale, juice, 0.2), 0.75), (c) => {
      c.moveTo(-0.38, -0.78);
      c.lineTo(-0.56, -2.0);
      c.lineTo(0.56, -2.0);
      c.lineTo(0.38, -0.78);
      c.closePath();
    });
    pen.form(juice, (c) => {
      c.moveTo(-0.37, -0.82);
      c.lineTo(-0.49, -1.62);
      c.quadraticCurveTo(-0.24, -1.78, 0, -1.56);
      c.quadraticCurveTo(0.24, -1.4, 0.48, -1.6);
      c.lineTo(0.37, -0.82);
      c.closePath();
    }, 0.02);
    pen.stroke(lerpColor(juice, pen.look.pale, 0.55), 0.05, (c) => {
      for (let i = 0; i <= 24; i++) c.lineTo(...polar(0.03 + i * 0.011, i * 0.55, 0, -1.22));
    });
    pen.box(paint.dark, -0.6, -2.14, 1.2, 0.17, 0.05);
    pen.solid(paint.body, (c) => {
      c.moveTo(-0.62, 0);
      c.lineTo(-0.42, -0.84);
      c.lineTo(0.42, -0.84);
      c.lineTo(0.62, 0);
      c.closePath();
    }, -0.1, 0);
    face(pen, paint, 0, -0.52, 0.56, feel, gaze);
  } },
  { wide: 1.9, high: 1.25, draw: (pen, paint, feel, gaze, talk) => { // Iron
    pen.stroke(paint.dark, 0.2, (c) => {
      c.moveTo(-0.52, -0.62);
      c.bezierCurveTo(-0.6, -1.3, 0.3, -1.3, 0.42, -0.72);
    });
    pen.solid(paint.body, (c) => {
      c.moveTo(-0.86, -0.16);
      c.lineTo(-0.8, -0.66);
      c.quadraticCurveTo(0.6, -1.0, 1.0, -0.16);
      c.closePath();
    }, -0.08, -0.04);
    pen.form(paint.metal, (c) => {
      c.moveTo(-0.92, 0);
      c.lineTo(-0.88, -0.2);
      c.lineTo(1.0, -0.2);
      c.quadraticCurveTo(1.1, -0.06, 1.16, 0);
      c.closePath();
    });
    face(pen, paint, -0.14, -0.52, 0.52, feel, gaze);
    if (talk) steam(pen, lerpColor(pen.look.pale, paint.body, 0.12), 1.0, -0.36, 0.62);
  } },
  { wide: 1.7, high: 1.3, draw: (pen, paint, feel, gaze, talk) => { // Waffle iron with its mouth open
    const dough = near(pen.look, 38, 0.66);
    feet(pen, paint, 0.44);
    pen.solid(paint.body, (c) => c.roundRect(-0.76, -0.5, 1.52, 0.42, 0.16), -0.1, 0);
    pen.ball(dough, 0, -0.54, 0.7, 0.14);
    for (const x of [-0.4, -0.13, 0.13, 0.4]) pen.line(deep(pen.look, dough, 0.35), 0.035, [x, -0.44], [x * 0.9, -0.64]);
    pen.at(-0.68, -0.6, 1, (p) => {
      p.solid(paint.body, (c) => {
        c.moveTo(0, 0);
        c.lineTo(1.46, 0);
        c.bezierCurveTo(1.4, -0.76, 0.06, -0.76, 0, 0);
      }, -0.08, 0);
      p.flat(paint.metal, 0.06, -0.07, 1.34, 0.08);
      p.box(paint.dark, 1.4, -0.16, 0.24, 0.13, 0.05);
      face(p, paint, 0.74, -0.34, 0.46, feel === 'grin' || feel === 'glad' ? 'glad' : feel, gaze, 0.44);
    }, talk ? -0.42 : -0.2);
  } },
  { wide: 1.7, high: 2.15, draw: (pen, paint, feel, gaze) => { // Fan
    pen.poly(paint.body, [[-0.5, 0], [0.5, 0], [0.36, -0.2], [-0.36, -0.2]]);
    pen.box(paint.metal, -0.07, -0.7, 0.14, 0.55, 0.02);
    pen.ball(paint.dark, 0, -1.32, 0.82);
    for (let i = 0; i < 4; i++) pen.at(0, -1.32, 1, (p) => p.form(paint.second, (c) => {
      c.moveTo(0.1, 0);
      c.bezierCurveTo(0.2, -0.44, 0.66, -0.5, 0.7, -0.1);
      c.quadraticCurveTo(0.5, 0.16, 0.1, 0);
    }), (i / 4) * TAU + 0.4);
    for (let i = 0; i < 18; i++) pen.line(withAlpha(paint.metal, 0.75), 0.018, [0, -1.32], polar(0.8, (i / 18) * TAU, 0, -1.32));
    pen.stroke(paint.metal, 0.07, (c) => c.arc(0, -1.32, 0.82, 0, TAU));
    pen.ball(paint.body, 0, -1.32, 0.42);
    face(pen, paint, 0, -1.4, 0.46, feel, gaze);
  } },
  { wide: 1.95, high: 1.85, draw: (pen, paint, feel, gaze, talk) => { // Oven with a bright window
    feet(pen, paint, 0.62);
    pen.solid(paint.body, (c) => c.roundRect(-0.9, -1.75, 1.8, 1.67, 0.16), -0.12, 0);
    pen.box(paint.dark, -0.62, -0.92, 1.24, 0.66, 0.08);
    pen.flat(paint.glow, -0.54, -0.84, 1.08, 0.5, 0.05);
    const bun = near(pen.look, 28, 0.56);
    for (const x of [-0.3, 0.02, 0.34]) pen.ball(bun, x, -0.46, 0.17, 0.14, 0, 0.022);
    pen.line(paint.dark, 0.035, [-0.54, -0.36], [0.54, -0.36]);
    pen.box(paint.metal, -0.56, -1.05, 1.12, 0.08, 0.03);
    face(pen, paint, 0, -1.5, 0.52, feel === 'grin' ? 'glad' : feel, gaze, 0.72);
    pen.box(paint.metal, -0.96, -1.84, 1.92, 0.12, 0.04);
    if (talk) pen.at(0.2, -1.84, 1, (p) => {
      p.box(paint.second, -0.32, -0.36, 0.64, 0.36, 0.05);
      p.box(paint.dark, 0.3, -0.28, 0.28, 0.07, 0.03);
      p.at(-0.04, -0.5, 1, (q) => q.box(paint.metal, -0.34, -0.05, 0.68, 0.08, 0.03), -0.16);
    });
  } },
  { wide: 1.35, high: 1.6, draw: (pen, paint, feel, gaze, talk) => { // Juicer with half an orange as hat
    const orange = near(pen.look, 30, 0.64);
    pen.solid(paint.body, (c) => {
      c.moveTo(-0.52, 0);
      c.lineTo(-0.46, -0.96);
      c.lineTo(0.46, -0.96);
      c.lineTo(0.52, 0);
      c.closePath();
    }, -0.1, 0);
    pen.form(paint.metal, (c) => {
      c.moveTo(-0.66, -1.12);
      c.lineTo(0.66, -1.12);
      c.lineTo(0.5, -0.88);
      c.lineTo(-0.5, -0.88);
      c.closePath();
    });
    pen.limb(paint.metal, [[0.5, -0.98], [0.74, -0.86]], [0.08, 0.06]);
    pen.form(orange, (c) => c.arc(0, -1.14 - (talk ? 0.12 : 0), 0.42, Math.PI, 0));
    pen.ball(lerpColor(orange, pen.look.pale, 0.5), 0, -1.14 - (talk ? 0.12 : 0), 0.42, 0.08, 0, 0.025);
    face(pen, paint, 0, -0.58, 0.58, feel, gaze);
    if (talk) for (const [x, y] of [[-0.6, -1.5], [0.62, -1.44], [0.3, -1.78]]) pen.ball(orange, x, y, 0.06, 0.08, x, 0.02);
  } },
  { wide: 1.75, high: 1.6, draw: (pen, paint, feel, gaze, talk) => { // Rice cooker
    feet(pen, paint, 0.48);
    pen.solid(paint.body, (c) => {
      c.moveTo(-0.7, -0.08);
      c.bezierCurveTo(-0.86, -0.4, -0.86, -0.8, -0.74, -1.02);
      c.lineTo(0.74, -1.02);
      c.bezierCurveTo(0.86, -0.8, 0.86, -0.4, 0.7, -0.08);
      c.closePath();
    }, -0.12, 0);
    pen.at(0, talk ? -1.12 : -1.02, 1, (p) => {
      p.form(paint.second, (c) => {
        c.moveTo(-0.76, 0);
        c.bezierCurveTo(-0.6, -0.52, 0.6, -0.52, 0.76, 0);
        c.closePath();
      });
      p.ball(paint.dark, 0, -0.42, 0.11);
    }, talk ? 0.12 : 0);
    for (const s of [-1, 1]) pen.box(paint.dark, s * 0.86 - 0.1, -0.74, 0.2, 0.14, 0.05);
    face(pen, paint, 0, -0.64, 0.68, feel, gaze);
    shine(pen, -0.64, -0.8, 0.36);
  } },
  { wide: 1.5, high: 1.75, draw: (pen, paint, feel, gaze) => { // Clock with a plug, always first to know
    for (const s of [-1, 1]) pen.limb(paint.dark, [[s * 0.36, -0.3], [s * 0.5, 0]], [0.08, 0.06]);
    for (const s of [-1, 1]) pen.at(s * 0.42, -1.44, 1, (p) => p.form(paint.metal, (c) => {
      c.arc(0, 0, 0.27, Math.PI, 0);
      c.closePath();
    }), s * 0.6);
    pen.solid(paint.body, (c) => c.arc(0, -0.82, 0.68, 0, TAU), -0.1, -0.05);
    pen.disc(pen.look.pale, 0, -0.82, 0.54);
    for (let i = 0; i < 12; i++) pen.disc(paint.dark, ...polar(0.46, (i / 12) * TAU, 0, -0.82), i % 3 ? 0.022 : 0.045);
    pen.line(paint.glow, 0.05, [0, -0.82], [0.12, -1.2]);
    pen.line(paint.dark, 0.06, [0, -0.82], [-0.2, -1.02]);
    face(pen, { ...paint, metal: lerpColor(pen.look.pale, paint.second, 0.4) }, 0, -0.78, 0.46, feel, gaze, 0.42);
  } },
];

// ── News that travels along the cable ─────────

const NEWS: readonly ((pen: Pen, color: string, pale: string) => void)[] = [
  (pen, color) => pen.form(color, heartPath(0.6)),
  (pen, color, pale) => { // Fish
    pen.form(color, fishPath(0.85));
    pen.disc(pale, 0.42, -0.12, 0.12);
  },
  (pen, color) => pen.poly(color, [[-0.7, 0.5], [-0.78, -0.45], [-0.36, 0], [0, -0.68], [0.36, 0], [0.78, -0.45], [0.7, 0.5]]), // Crown
  (pen, color, pale) => { // Boot
    pen.form(color, (c) => {
      c.moveTo(-0.45, -0.75);
      c.lineTo(0.15, -0.75);
      c.lineTo(0.15, 0.05);
      c.quadraticCurveTo(0.75, 0.05, 0.75, 0.55);
      c.lineTo(-0.45, 0.55);
      c.closePath();
    });
    pen.line(pale, 0.13, [-0.4, -0.45], [0.1, -0.45]);
  },
  (pen, color, pale) => { // Cake
    pen.poly(color, [[-0.75, 0.5], [0.75, 0.5], [0.75, -0.05], [-0.75, -0.3]]);
    pen.line(pale, 0.16, [-0.7, 0.12], [0.7, 0.24]);
    pen.ball(color, -0.1, -0.42, 0.2);
  },
  (pen, color, pale) => { // Cat
    pen.poly(color, [[-0.65, -0.75], [-0.2, -0.45], [0.2, -0.45], [0.65, -0.75], [0.62, 0.2], [0, 0.65], [-0.62, 0.2]]);
    for (const s of [-1, 1]) pen.disc(pale, s * 0.25, -0.05, 0.1, 0.14);
  },
  (pen, color, pale) => { // Umbrella
    pen.line(color, 0.13, [0, -0.6], [0, 0.6], [0.22, 0.7]);
    pen.form(color, (c) => {
      c.moveTo(-0.8, 0.05);
      c.bezierCurveTo(-0.7, -0.95, 0.7, -0.95, 0.8, 0.05);
      c.quadraticCurveTo(0.4, -0.2, 0, 0.05);
      c.quadraticCurveTo(-0.4, -0.2, -0.8, 0.05);
    });
    pen.line(pale, 0.07, [0, -0.6], [0, 0]);
  },
  (pen, color) => note(pen, color, 0.75, true),
];

interface Wire {
  color: string;
  fleck: string;
  width: number;
}

/** A cable covered in woven cloth */
function cable(pen: Pen, wire: Wire, points: readonly Dot[]) {
  const { ctx, look } = pen;
  const trace = (c: Ctx) => traceSmooth(c, points, false);
  pen.stroke(deep(look, wire.color, 0.75), wire.width + 0.05, trace);
  pen.stroke(wire.color, wire.width, trace);
  if (pen.pixel * wire.width < 3) return;
  ctx.save();
  ctx.setLineDash([wire.width * 0.55, wire.width * 1.1]);
  ctx.strokeStyle = wire.fleck;
  ctx.lineWidth = wire.width * 0.5;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
  ctx.restore();
}

/** Points to the right; the pins end at the origin. */
function plug(pen: Pen, color: string, metal: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    for (const s of [-1, 1]) p.box(metal, -0.2, s * 0.07 - 0.025, 0.2, 0.05, 0.01, 0.018);
    p.form(color, (c) => {
      c.moveTo(-0.17, -0.17);
      c.lineTo(-0.17, 0.17);
      c.lineTo(-0.36, 0.15);
      c.quadraticCurveTo(-0.46, 0.09, -0.54, 0.06);
      c.lineTo(-0.54, -0.06);
      c.quadraticCurveTo(-0.46, -0.09, -0.36, -0.15);
      c.closePath();
    });
  }, turn);
}

// scheme-mode: semantic — bg tints the tiles, foregrounds for enamel, cables and news
export const kitchenGadgetGossip: PatternGenerator = {
  name: 'kitchen-gadget-gossip',
  displayName: 'Kitchen Gadget Gossip',
  description:
    'At night the kitchen machines hang on one woven cable and talk: the kettle boils over with news, the toaster throws it up, the mixer goes round and round about it, the fridge stays cool and an egg timer ends the talk.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gadgetSize = getParam(options, paramDefs, 'gadgetSize');
    const cabling = getParam(options, paramDefs, 'cabling');
    const gossip = getParam(options, paramDefs, 'gossip');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.158, 24);
    const [slideX, slideY, firstMachine, firstHue, strideRoll, firstNews] = rolls(forkRand(rand), 6);
    const gadgetAt = forkPlaces(rand);
    const cableAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.95, 4.05];
    const [offX, offY] = [(slideX - 0.5) * across, 0.75 + (slideY - 0.5) * 0.8];
    const colors = single ? [0.42, 0.6, 0.78].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const stride = pick([1, 2, 4, 7], strideRoll);
    const metal = lerpColor(ink, pale, 0.8);
    const dark = lerpColor(ink, pale, 0.06);
    const glow = near(look, 44, 0.8);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const board = offY + row * down;
      const top = board - down + 1.12;
      if (top > halfY || board + 1.2 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      // Tiles in the dark, with a pale one here and there
      const wall = toned(look, lerpColor(night ? bg : ink, hue, single ? 0.4 : 0.62), night ? 0.2 : 0.17);
      pen.flat(deep(look, wall, 0.4), -halfX - 1, top, halfX * 2 + 2, down);
      const tile = 0.48;
      for (let j = 0; j * tile < down - 1.1; j++) for (let i = Math.floor((-halfX - shift) / tile) - 1; i * tile + shift < halfX; i++) {
        const roll = gadgetAt(row, i, j + 50)();
        const [x, y] = [shift + i * tile, top + j * tile];
        pen.flat(lerpColor(wall, pale, 0.03 + roll * 0.07), x + 0.015, y + 0.015, tile - 0.03, tile - 0.03, 0.03);
        if (wrap(i + j * 2, 5) === 0) for (const k of [0, 1, 2, 3]) pen.at(x + tile / 2, y + tile / 2, 1, (p) => p.form(lerpColor(wall, hue, 0.45), leafPath(0.2, 0.09), 0), (k / 4) * TAU + 0.785);
      }
      // The counter: a top, then a front in which the cables hang
      const wood = lerpColor(near(look, 28, 0.46), ink, 0.08);
      const front = night ? toned(look, lerpColor(bg, colors[wrap(row + 2, colors.length)], 0.4), 0.3) : lerpColor(pale, colors[wrap(row + 2 + Math.floor(firstHue * 7), colors.length)], single ? 0.2 : 0.3);
      pen.flat(front, -halfX - 1, board, halfX * 2 + 2, 1.14);
      for (let i = Math.floor((-halfX - shift) / 0.3) - 1; i * 0.3 + shift < halfX; i++) pen.flat(lerpColor(front, ink, 0.09), shift + i * 0.3, board, 0.15, 1.14);
      pen.box(wood, -halfX - 1, board - 0.06, halfX * 2 + 2, 0.24, 0);
      pen.flat(light(look, wood, 0.35), -halfX - 1, board - 0.03, halfX * 2 + 2, 0.06);
      pen.flat(withAlpha(ink, 0.2), -halfX - 1, board + 0.18, halfX * 2 + 2, 0.1);
      pen.box(dark, -halfX - 1, board + 1.1, halfX * 2 + 2, 0.08, 0, 0);

      const from = Math.floor((-halfX - shift) / across) - 1;
      const kindAt = (col: number) => wrap((col + row * 5) * stride + Math.floor(firstMachine * MACHINES.length), MACHINES.length);
      const paintOf = (col: number): Paint => {
        const [a, b] = rolls(gadgetAt(row, col), 2);
        const base = colors[wrap(col * 2 + row + Math.floor(a * 2), colors.length)];
        const body = distinct(wall, [toned(look, base, 0.6), toned(look, base, 0.76), pale], 90);
        return { body, second: distinct(body, [toned(look, pick(colors, b), 0.7), ...colors, pale], 100), metal: distinct(body, [metal, lerpColor(ink, pale, 0.5)], 60), dark, glow };
      };
      for (let col = from; (col - 1.6) * across + shift < halfX; col++) {
        const x = shift + col * across;
        const { wide, high, draw } = MACHINES[kindAt(col)];
        const paint = paintOf(col);
        const [, , feelRoll, gazeRoll, talkRoll, dx] = rolls(gadgetAt(row, col), 6);
        const half = (wide / 2) * gadgetSize * 1.1;
        const cx = x + (dx - 0.5) * 0.2;
        // From this machine over the edge, around, and into the back of the next one
        const [bend, size, twist, picture, tint] = rolls(cableAt(row, col), 5);
        const next = x + across + (rolls(gadgetAt(row, col + 1), 6)[5] - 0.5) * 0.2;
        const nextHalf = (MACHINES[kindAt(col + 1)].wide / 2) * gadgetSize * 1.1;
        const start: Dot = [cx + half * 0.7, board - 0.2];
        const end: Dot = [next - nextHalf - 0.02, board - 0.24];
        const wireColor = distinct(front, [toned(look, pick(colors, tint), night ? 0.66 : 0.44), ...colors, ink, pale], 100);
        const wire: Wire = { color: wireColor, fleck: distinct(wireColor, [pale, ink], 90), width: 0.13 };
        const r = (0.17 + size * 0.09) * (0.55 + cabling * 0.75);
        const mid = (start[0] + end[0]) / 2 + (bend - 0.5) * 0.3;
        const low = board + 0.44 + cabling * 0.18;
        const loops = cabling > 0.35 + twist * 0.3 ? 2 : 1;
        const line: Dot[] = [start, [start[0] + 0.24, board - 0.14], [start[0] + 0.34, board + 0.2]];
        for (let k = 0; k < loops; k++) {
          const lx = mid + (loops > 1 ? (k - 0.5) * (r * 2.5) : 0);
          for (const t of [2.6, 1.4, 0.2, -1.1, -2.4, 2.6, 1.5]) line.push(polar(r, t, lx + (t === 1.5 ? r * 0.4 : 0), low));
        }
        line.push([end[0] - 0.62, board + 0.22], [end[0] - 0.66, board - 0.08], [end[0] - 0.5, board - 0.24]);

        const talk = talkRoll < 0.25 + gossip * 0.6;
        const feels: readonly Feel[] = talk ? ['grin', 'gasp', 'whisper', 'glad'] : ['glad', 'sleepy', 'sour', 'whisper'];
        pen.disc(withAlpha(ink, 0.34), cx, board - 0.01, half * 1.12, 0.07);
        pen.at(cx, board - 0.03, gadgetSize * 1.1, (p) => draw(p, paint, pick(feels, feelRoll), gazeRoll < 0.5 ? -1 : 1, talk));
        cable(pen, wire, line);
        plug(pen, toned(look, wireColor, single ? 0.3 : 0.34), metal, end[0] + 0.04, end[1], 0);
        const toneOf = (k: number) => distinct(pale, [toned(look, colors[wrap(col + k * 2, colors.length)], 0.42), ink], 100);
        const news = (k: number) => NEWS[wrap(col * 3 + k * 4 + row + Math.floor(firstNews * 8), NEWS.length)];
        // Sparks and a small picture travel along the cable
        if (picture < gossip) {
          const [sx, sy] = line[loops > 1 ? 9 : 5];
          pen.form(glow, (c) => {
            for (let i = 0; i < 18; i++) c.lineTo(...polar(i % 2 ? 0.27 : 0.36, (i / 18) * TAU, sx, sy));
            c.closePath();
          });
          pen.disc(pale, sx, sy, 0.23);
          pen.at(sx, sy, 0.17, (p) => news(0)(p, toneOf(0), pale), 0, false, 0.05);
        }
        if (twist < gossip) pen.at(end[0] - 0.62, board + 0.1, 0.2, (p) => p.form(glow, starPath(4, 1, 0.36, 0.3), 0.1));
        // What it says goes up over the wall
        const room = down - 1.2 - high * gadgetSize * 1.1;
        if (talk && room > 1.05) {
          const [bx, by, br] = [cx + (gazeRoll < 0.5 ? -0.3 : 0.3), board - high * gadgetSize * 1.1 - 0.3 - Math.min(0.62, room * 0.42), Math.min(0.62, room * 0.42)];
          const side = gazeRoll < 0.5 ? 1 : -1;
          const cloud = (c: Ctx) => {
            for (let i = 0; i <= 9; i++) {
              const t = (i / 9) * TAU - Math.PI / 2;
              if (i) c.quadraticCurveTo(...polar(br * 1.42, t - TAU / 18, bx, by), ...polar(br, t, bx, by));
              else c.moveTo(...polar(br, t, bx, by));
            }
          };
          pen.form(pale, cloud);
          for (const [d, q] of [[1.22, 0.13], [1.5, 0.08]]) pen.ball(pale, bx + side * br * 0.34 * d, by + br * d, br * q * 1.3, br * q * 1.3, 0, 0.025);
          pen.at(bx, by, br * 0.72, (p) => news(1)(p, toneOf(1), pale), (bend - 0.5) * 0.3, false, 0.05);
        }
      }
    }
    ctx.restore();
  },
};
