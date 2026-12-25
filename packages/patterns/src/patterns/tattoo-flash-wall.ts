import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sheetSize', label: 'Sheet Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'boldness', label: 'Boldness', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'parlour', label: 'Parlour', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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


const on = (r: number, turn: number, x = 0, y = 0): Dot => [x + Math.cos(turn) * r, y + Math.sin(turn) * r];

// ── Flash: bold outlines, a few flat colours, black shading that breaks up into dots ─────────

/** Draws one tattoo design in a field from -0.5 to 0.5 */
class Needle {
  constructor(
    readonly pen: Pen,
    /** The line colour */
    readonly ink: string,
    /** Paper or skin */
    readonly paper: string,
    readonly a: string,
    readonly b: string,
    readonly c: string,
    /** Width of the outline */
    readonly bold: number,
    /** How much black goes in, 0 to 1 */
    readonly black: number,
  ) {}
  at(x: number, y: number, size: number, draw: (needle: Needle) => void, turn = 0, mirror = false) {
    this.pen.at(x, y, size, (pen) => draw(new Needle(pen, this.ink, this.paper, this.a, this.b, this.c, this.bold / size ** 0.6, this.black)), turn, mirror);
  }
  form(color: string, trace: (c: Ctx) => void, bold = this.bold) {
    this.pen.form(color, trace, bold * 2, this.ink);
  }
  blob(color: string, points: readonly Dot[], bold?: number) {
    this.form(color, (c) => traceSmooth(c, points), bold);
  }
  poly(color: string, points: readonly Dot[], bold?: number) {
    this.form(color, (c) => {
      for (const point of points) c.lineTo(...point);
      c.closePath();
    }, bold);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, bold?: number) {
    this.form(color, (c) => c.ellipse(x, y, rx, ry, turn, 0, TAU), bold);
  }
  /** A thick line with a round end, outlined */
  limb(color: string, points: readonly Dot[], widths: readonly number[]) {
    this.pen.limb(this.ink, points, widths.map((w) => w + this.bold), 0);
    this.pen.limb(color, points, widths, 0);
  }
  line(...points: Dot[]) {
    this.pen.curve(this.ink, this.bold, points);
  }
  thin(...points: Dot[]) {
    this.pen.curve(this.ink, this.bold * 0.55, points);
  }
  dot(x: number, y: number, r = this.bold * 0.8) {
    this.pen.disc(this.ink, x, y, r);
  }
  /** Whip shading: strokes from the line a-b towards `way` that thin out and end in dots */
  whip(a: Dot, b: Dot, way: Dot, inside?: (c: Ctx) => void) {
    const { pen, ink, black } = this;
    const draw = () => {
      const count = Math.max(4, Math.round((Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.03) * (0.7 + black * 0.5)));
      const far = 0.55 + black * 0.65;
      const [nx, ny] = [b[0] - a[0], b[1] - a[1]].map((v) => (v / count) * 0.5);
      pen.form(ink, (c) => {
        for (let i = 0; i <= count; i++) {
          const [x, y] = between(a, b, i / count);
          const long = far * (0.62 + 0.38 * Math.abs(Math.sin(i * 2.7)));
          c.moveTo(x - nx, y - ny);
          c.lineTo(x + way[0] * long * 0.62, y + way[1] * long * 0.62);
          c.lineTo(x + nx, y + ny);
          for (let k = 0; k < 3; k++) {
            const t = long * (0.7 + k * 0.15);
            const r = Math.hypot(nx, ny) * (0.62 - k * 0.14);
            const [px, py] = [x + way[0] * t, y + way[1] * t];
            c.moveTo(px + r, py);
            c.arc(px, py, r, 0, TAU);
          }
        }
      }, 0);
    };
    if (inside) pen.clip(inside, draw);
    else draw();
  }
}

const smooth = (points: readonly Dot[]) => (c: Ctx) => traceSmooth(c, points);

function rose(n: Needle, color: string, r = 0.2) {
  n.at(0, 0, r, (one) => {
    for (let i = 0; i < 5; i++) one.ball(color, ...on(0.52, i * 1.257 + 0.32), 0.54, 0.5);
    for (let i = 0; i < 5; i++) one.whip(on(0.98, i * 1.257 + 0.02), on(0.98, i * 1.257 + 0.7), on(0.4, i * 1.257 + 0.36 + Math.PI));
    one.ball(color, 0, 0, 0.62, 0.6);
    one.pen.stroke(one.ink, one.bold, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...on(0.08 + (i / 30) * 0.5, 0.5 + (i / 30) * TAU * 1.75));
    });
    one.whip(on(0.55, 0.2), on(0.55, 1.6), [-0.22, -0.26]);
  });
}
function leaf(n: Needle, color: string, x: number, y: number, long: number, turn: number) {
  n.at(x, y, long, (one) => {
    const shape = smooth([[0, 0], [0.32, -0.24], [0.72, -0.2], [1, 0], [0.72, 0.2], [0.32, 0.22]]);
    one.form(color, shape);
    one.whip([0.05, 0.02], [0.9, 0.02], [0.04, 0.24], shape);
    one.line([0.02, 0], [0.86, 0]);
  }, turn);
}
/** An empty ribbon between two points that sags by `sag` */
function ribbon(n: Needle, color: string, half: number, sag: number, wide = 0.075) {
  const at = (t: number): Dot => [mix(-half, half, t), sag * Math.sin(t * Math.PI) + Math.sin(t * TAU) * wide * 0.5];
  for (const s of [-1, 1]) {
    const tail: Dot[] = [[s * half * 0.74, wide * 0.4], [s * (half + 0.13), wide * 0.1], [s * (half + 0.06), wide * 0.95], [s * (half + 0.13), wide * 1.9], [s * half * 0.74, wide * 2.1]];
    n.poly(color, tail);
    n.whip([s * half * 0.72, wide * 0.4], [s * half * 0.72, wide * 2.1], [s * 0.15, 0], (c) => {
      for (const point of tail) c.lineTo(...point);
      c.closePath();
    });
  }
  const band = (c: Ctx) => {
    for (let i = 0; i <= 16; i++) c.lineTo(at(i / 16)[0], at(i / 16)[1] - wide);
    for (let i = 16; i >= 0; i--) c.lineTo(at(i / 16)[0], at(i / 16)[1] + wide);
    c.closePath();
  };
  n.form(color, band);
  n.whip([-half, -wide + 0.01], [-half, wide], [0.14, 0], band);
  n.whip([half, -wide], [half, wide], [-0.14, 0], band);
}
const wing = (n: Needle, color: string, tip: string, s: number, up: number, long: number) => {
  for (let i = 4; i >= 0; i--) n.limb(i > 2 ? tip : color, [[0, 0], [s * long * (0.42 - i * 0.03), up * (0.24 - i * 0.05)], [s * long * (1 - i * 0.13), up * (0.3 - i * 0.12)]], [0.03, 0.04, 0.012]);
};
const face = (n: Needle, x: number, y: number, s: number) => {
  for (const k of [-1, 1]) n.pen.arc(n.ink, n.bold * 0.8, x + k * 0.38 * s, y, 0.17 * s, 0.1 * Math.PI, 0.9 * Math.PI);
  n.pen.arc(n.ink, n.bold * 0.8, x, y + 0.22 * s, 0.24 * s, 0.15 * Math.PI, 0.85 * Math.PI);
};

type Design = (n: Needle) => void;
const DESIGNS: readonly Design[] = [
  // A swallow with a key
  (n) => {
    const body: Dot[] = [[-0.36, -0.14], [-0.22, -0.24], [0, -0.1], [0.2, 0.08], [0.1, 0.15], [-0.12, 0.08], [-0.3, -0.04]];
    n.blob(n.a, [[0.12, 0.06], [0.3, 0.12], [0.48, 0.42], [0.26, 0.2], [0.2, 0.46], [0.08, 0.14]]);
    n.blob(n.a, [[-0.12, -0.12], [0.06, -0.42], [0.42, -0.5], [0.3, -0.34], [0.36, -0.28], [0.22, -0.2], [0.24, -0.12], [0.08, 0.02]]);
    n.whip([0.02, -0.38], [0.36, -0.46], [-0.02, 0.22], smooth([[-0.12, -0.12], [0.06, -0.42], [0.42, -0.5], [0.3, -0.34], [0.36, -0.28], [0.22, -0.2], [0.24, -0.12], [0.08, 0.02]]));
    n.blob(n.a, body);
    n.blob(n.paper, [[-0.33, -0.08], [-0.2, -0.06], [0, 0.04], [0.12, 0.13], [-0.1, 0.09], [-0.28, -0.02]], n.bold * 0.6);
    n.blob(n.b, [[-0.35, -0.14], [-0.24, -0.13], [-0.2, -0.04], [-0.3, -0.04]], n.bold * 0.6);
    n.blob(n.a, [[-0.08, -0.04], [-0.28, 0.22], [-0.42, 0.24], [-0.34, 0.12], [-0.36, 0.08], [-0.24, -0.02]]);
    n.poly(n.ink, [[-0.35, -0.16], [-0.46, -0.1], [-0.35, -0.09]], 0);
    n.dot(-0.28, -0.16);
    n.line([-0.44, -0.09], [-0.45, 0.02]);
    n.ball(n.c, -0.45, 0.07, 0.045, 0.04);
    n.line([-0.45, 0.11], [-0.45, 0.33]);
    n.line([-0.45, 0.24], [-0.39, 0.24]);
    n.line([-0.45, 0.31], [-0.38, 0.31]);
  },
  // Two roses in a teacup
  (n) => {
    for (const [x, y, turn] of [[-0.14, -0.1, -2.6], [0.16, -0.1, -0.5], [0, -0.2, -1.5]]) leaf(n, n.b, x, y, 0.28, turn);
    n.at(-0.12, -0.17, 1, (one) => rose(one, n.a, 0.17));
    n.at(0.15, -0.2, 1, (one) => rose(one, n.c, 0.15));
    n.limb(n.paper, [[0.24, 0.04], [0.42, 0.02], [0.36, 0.22], [0.18, 0.24]], [0.024, 0.026, 0.026, 0.02]);
    const cup = (c: Ctx) => {
      c.moveTo(-0.32, -0.04);
      c.lineTo(0.32, -0.04);
      c.bezierCurveTo(0.3, 0.2, 0.16, 0.3, 0.1, 0.32);
      c.lineTo(-0.1, 0.32);
      c.bezierCurveTo(-0.16, 0.3, -0.3, 0.2, -0.32, -0.04);
    };
    n.form(n.paper, cup);
    n.whip([0.28, 0], [0.12, 0.32], [-0.2, -0.04], cup);
    for (const x of [-0.18, -0.02, 0.13]) n.at(x, 0.1, 0.05, (one) => { for (let i = 0; i < 5; i++) one.pen.disc(n.a, ...on(0.6, i * 1.257), 0.5); one.pen.disc(n.c, 0, 0, 0.45); });
    n.ball(n.paper, 0, 0.38, 0.34, 0.055);
    n.line([-0.16, 0.38], [0.16, 0.38]);
  },
  // An anchor that an octopus arm has caught
  (n) => {
    n.ball(n.paper, 0, -0.4, 0.075, 0.075);
    n.ball(n.paper, 0, -0.4, 0.032, 0.032);
    n.limb(n.a, [[-0.22, -0.24], [0.22, -0.24]], [0.032, 0.032]);
    const shank: Dot[] = [[0, -0.32], [0, 0.36]];
    n.limb(n.a, shank, [0.035, 0.045]);
    const arms = (c: Ctx) => {
      c.moveTo(0, 0.46);
      c.bezierCurveTo(-0.2, 0.42, -0.36, 0.3, -0.38, 0.06);
      c.lineTo(-0.47, 0.14);
      c.lineTo(-0.38, -0.08);
      c.lineTo(-0.24, 0.1);
      c.lineTo(-0.32, 0.08);
      c.bezierCurveTo(-0.28, 0.24, -0.14, 0.32, 0, 0.34);
      c.bezierCurveTo(0.14, 0.32, 0.28, 0.24, 0.32, 0.08);
      c.lineTo(0.24, 0.1);
      c.lineTo(0.38, -0.08);
      c.lineTo(0.47, 0.14);
      c.lineTo(0.38, 0.06);
      c.bezierCurveTo(0.36, 0.3, 0.2, 0.42, 0, 0.46);
    };
    n.form(n.a, arms);
    n.whip([-0.36, 0.12], [-0.02, 0.45], [0.05, -0.12], arms);
    n.whip([0.02, 0.45], [0.36, 0.12], [-0.05, -0.12], arms);
    n.limb(n.b, [[0.42, 0.46], [0.2, 0.3], [-0.08, 0.26], [-0.13, 0.12], [0.1, 0.06], [0.14, -0.08], [-0.08, -0.12], [-0.12, -0.24], [0.04, -0.3], [0.1, -0.22]], [0.075, 0.07, 0.06, 0.056, 0.05, 0.046, 0.04, 0.034, 0.026, 0.014]);
    for (const [x, y, r] of [[0.3, 0.42, 0.024], [0.18, 0.34, 0.021], [0.06, 0.32, 0.019], [-0.06, 0.29, 0.017], [0.02, 0.1, 0.015], [0.13, 0.03, 0.014], [0.02, -0.07, 0.012]]) n.ball(n.paper, x, y, r, r, 0, n.bold * 0.4);
  },
  // A panther with a butterfly on its nose
  (n) => {
    const { pen, ink, paper } = n;
    const head: Dot[] = [[-0.4, -0.3], [-0.24, -0.36], [0, -0.3], [0.24, -0.36], [0.4, -0.3], [0.38, -0.1], [0.42, 0.08], [0.3, 0.3], [0.14, 0.44], [-0.14, 0.44], [-0.3, 0.3], [-0.42, 0.08], [-0.38, -0.1]];
    n.blob(ink, head);
    for (const s of [-1, 1]) {
      n.pen.disc(n.a, s * 0.31, -0.25, 0.055, 0.045);
      pen.form(paper, (c) => {
        c.moveTo(s * 0.08, -0.04);
        c.quadraticCurveTo(s * 0.16, -0.16, s * 0.3, -0.12);
        c.quadraticCurveTo(s * 0.24, 0.0, s * 0.08, -0.04);
      }, 0);
      pen.disc(n.c, s * 0.18, -0.075, 0.042, 0.038);
      pen.disc(ink, s * 0.18, -0.075, 0.013, 0.034);
      pen.curve(withAlpha(paper, 0.9), 0.012, [[s * 0.36, 0.02], [s * 0.3, 0.16], [s * 0.2, 0.3]]);
      for (const y of [0.17, 0.22]) pen.line(paper, 0.012, [s * 0.2, y], [s * 0.47, y - 0.05 + (y - 0.17) * 2]);
      pen.curve(paper, 0.014, [[s * 0.08, -0.22], [s * 0.2, -0.23], [s * 0.28, -0.19]]);
    }
    n.blob(n.a, [[-0.14, 0.2], [0, 0.17], [0.14, 0.2], [0.12, 0.36], [0, 0.4], [-0.12, 0.36]], 0);
    for (const s of [-1, 1]) pen.facet(paper, [s * 0.12, 0.2], [s * 0.065, 0.19], [s * 0.085, 0.31]);
    pen.disc(n.b, 0, 0.35, 0.06, 0.035);
    pen.form(n.a, (c) => c.ellipse(0, 0.1, 0.07, 0.045, 0, 0, TAU), 0);
    n.at(0.02, 0.03, 0.15, (fly) => {
      for (const s of [-1, 1]) {
        fly.blob(n.c, [[0, 0], [s * 0.3, -0.8], [s * 1.05, -0.95], [s * 0.9, -0.2]]);
        fly.blob(n.b, [[0, 0], [s * 0.8, -0.1], [s * 0.75, 0.4], [s * 0.2, 0.4]]);
      }
      fly.limb(ink, [[0, -0.6], [0, 0.4]], [0.07, 0.05]);
    }, 0.12);
  },
  // A teapot that pours the sea
  (n) => {
    n.at(0.08, -0.1, 0.92, (one) => {
      one.limb(n.a, [[0.26, -0.18], [0.46, -0.2], [0.46, 0.08], [0.24, 0.12]], [0.03, 0.034, 0.034, 0.026]);
      const spout: Dot[] = [[-0.2, 0.12], [-0.3, -0.04], [-0.44, -0.2], [-0.36, -0.22], [-0.2, -0.12]];
      one.blob(n.a, spout);
      const pot: Dot[] = [[-0.3, -0.02], [-0.2, -0.24], [0, -0.3], [0.2, -0.24], [0.3, -0.02], [0.2, 0.18], [0, 0.23], [-0.2, 0.18]];
      one.blob(n.a, pot);
      one.whip([0.3, -0.12], [0.12, 0.21], [-0.2, -0.05], smooth(pot));
      one.poly(n.c, [[-0.17, -0.25], [0.17, -0.25], [0.12, -0.33], [-0.12, -0.33]]);
      one.ball(n.c, 0, -0.38, 0.045);
      one.at(-0.02, -0.02, 1, (r) => rose(r, n.b, 0.11));
    }, -0.3);
    const water: Dot[] = [[-0.4, -0.14], [-0.33, 0.0], [-0.34, 0.2], [-0.1, 0.28], [0.18, 0.26], [0.44, 0.34], [0.4, 0.46], [0, 0.48], [-0.38, 0.46], [-0.47, 0.3], [-0.43, 0.06]];
    n.blob(n.b, water);
    n.whip([-0.42, 0.47], [0.4, 0.47], [0, -0.13], smooth(water));
    for (const [x, y] of [[-0.3, 0.32], [-0.08, 0.37], [0.24, 0.36]]) n.pen.stroke(n.paper, n.bold, (c) => c.arc(x, y, 0.045, Math.PI * 0.9, Math.PI * 2.1));
    n.at(0.12, 0.25, 0.17, (boat) => {
      boat.poly(n.paper, [[0.05, -0.95], [0.05, -0.2], [0.6, -0.2]]);
      boat.poly(n.c, [[-0.05, -0.75], [-0.05, -0.2], [-0.45, -0.2]]);
      boat.poly(n.a, [[-0.65, -0.1], [0.7, -0.1], [0.4, 0.22], [-0.4, 0.22]]);
    }, 0.1);
  },
  // A snail that carries a ship
  (n) => {
    const foot: Dot[] = [[-0.46, 0.4], [-0.28, 0.28], [0.1, 0.26], [0.26, 0.1], [0.34, -0.02], [0.44, 0.02], [0.44, 0.2], [0.36, 0.4]];
    n.blob(n.c, foot);
    n.whip([-0.4, 0.42], [0.34, 0.42], [0, -0.12], smooth(foot));
    for (const [x, y] of [[0.36, -0.16], [0.46, -0.13]]) {
      n.line([0.39, 0], [x, y]);
      n.dot(x, y, 0.024);
    }
    n.dot(0.4, 0.07, 0.014);
    n.pen.arc(n.ink, n.bold * 0.7, 0.4, 0.1, 0.03, 0.2, 2.4);
    const hull = (c: Ctx) => {
      c.moveTo(-0.4, -0.06);
      c.lineTo(0.22, -0.06);
      c.bezierCurveTo(0.2, 0.2, 0.08, 0.3, -0.1, 0.3);
      c.bezierCurveTo(-0.3, 0.3, -0.38, 0.16, -0.4, -0.06);
    };
    n.form(n.a, hull);
    n.whip([-0.3, 0.26], [0.14, 0.24], [0.02, -0.16], hull);
    n.pen.stroke(n.ink, n.bold, (c) => {
      for (let i = 0; i <= 26; i++) c.lineTo(...on(0.02 + (i / 26) * 0.12, (i / 26) * TAU * 1.8, -0.09, 0.12));
    });
    n.line([-0.4, 0.0], [0.21, 0.0]);
    for (const [x, h] of [[-0.24, 0.3], [0.02, 0.38]]) {
      n.line([x, -0.06], [x, -h - 0.08]);
      const sail = (c: Ctx) => {
        c.moveTo(x - 0.1, -h);
        c.lineTo(x + 0.09, -h);
        c.quadraticCurveTo(x + 0.18, -h * 0.6, x + 0.11, -0.11);
        c.lineTo(x - 0.11, -0.11);
        c.quadraticCurveTo(x - 0.03, -h * 0.6, x - 0.1, -h);
      };
      n.form(n.paper, sail);
      n.whip([x + 0.13, -h], [x + 0.12, -0.12], [-0.1, 0.02], sail);
      n.poly(n.b, [[x, -h - 0.1], [x + 0.11, -h - 0.07], [x, -h - 0.035]]);
    }
  },
  // A moth before the full moon
  (n) => {
    const moon = (c: Ctx) => c.arc(0, -0.27, 0.19, 0, TAU);
    n.form(n.c, moon);
    for (const [x, y, r] of [[-0.07, -0.38, 0.03], [0.06, -0.4, 0.018]]) n.pen.arc(n.ink, n.bold * 0.4, x, y, r, 0, TAU);
    for (const s of [-1, 1]) {
      const upper: Dot[] = [[0, -0.06], [s * 0.2, -0.2], [s * 0.46, -0.18], [s * 0.42, 0.04], [s * 0.26, 0.14], [s * 0.04, 0.1]];
      const lower: Dot[] = [[s * 0.03, 0.08], [s * 0.24, 0.12], [s * 0.32, 0.28], [s * 0.18, 0.44], [s * 0.06, 0.26]];
      n.blob(n.b, lower);
      n.whip([s * 0.32, 0.18], [s * 0.18, 0.44], [s * -0.12, -0.06], smooth(lower));
      n.blob(n.a, upper);
      n.whip([s * 0.46, -0.16], [s * 0.32, 0.12], [s * -0.15, 0.0], smooth(upper));
      n.ball(n.c, s * 0.27, -0.04, 0.06, 0.055);
      n.dot(s * 0.27, -0.04, 0.028);
      n.thin([0, -0.16], [s * 0.08, -0.26], [s * 0.18, -0.29]);
      for (let i = 0; i < 4; i++) n.thin([s * (0.05 + i * 0.03), -0.21 - i * 0.024], [s * (0.05 + i * 0.03), -0.26 - i * 0.022]);
    }
    n.limb(n.paper, [[0, -0.12], [0, 0.3]], [0.055, 0.02]);
    for (let i = 0; i < 5; i++) n.line([-0.04 + i * 0.005, 0.0 + i * 0.055], [0.04 - i * 0.005, 0.0 + i * 0.055]);
  },
  // A snake around a candle
  (n) => {
    const wax = (c: Ctx) => c.roundRect(-0.09, -0.22, 0.18, 0.62, 0.02);
    n.form(n.paper, wax);
    n.whip([0.09, -0.2], [0.09, 0.4], [-0.12, 0], wax);
    n.blob(n.paper, [[-0.1, -0.24], [0, -0.26], [0.1, -0.24], [0.11, -0.12], [0.06, -0.16], [0.01, -0.06], [-0.04, -0.17], [-0.1, -0.1]]);
    n.line([0, -0.25], [0, -0.3]);
    n.blob(n.c, [[0, -0.5], [0.06, -0.38], [0.04, -0.28], [-0.04, -0.28], [-0.06, -0.37]]);
    n.ball(n.b, 0, 0.42, 0.2, 0.045);
    const way = (t: number): Dot => [Math.cos(t * TAU * 2.1 + 0.4) * (0.2 + t * 0.03), 0.34 - t * 0.5];
    for (const front of [false, true]) {
      const steps = 40;
      let run: Dot[] = [];
      const flush = () => {
        if (run.length > 1) n.limb(n.a, run, [0.046, 0.048]);
        run = [];
      };
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const near1 = Math.sin(t * TAU * 2.1 + 0.4) > -0.05;
        if (near1 === front) run.push(way(t));
        else flush();
      }
      flush();
      if (!front) {
        n.pen.clip(wax, () => {
          n.form(n.paper, wax);
          n.whip([0.09, -0.2], [0.09, 0.4], [-0.12, 0], wax);
        });
        n.blob(n.paper, [[-0.1, -0.24], [0, -0.26], [0.1, -0.24], [0.11, -0.12], [0.06, -0.16], [0.01, -0.06], [-0.04, -0.17], [-0.1, -0.1]]);
      }
    }
    for (let i = 2; i < 38; i += 2) {
      const [x, y] = way(i / 40);
      if (Math.sin((i / 40) * TAU * 2.1 + 0.4) > 0.15) n.dot(x, y, 0.014);
    }
    const [hx, hy] = way(1);
    n.blob(n.a, [[hx - 0.04, hy + 0.03], [hx + 0.06, hy - 0.08], [hx + 0.18, hy - 0.08], [hx + 0.2, hy - 0.01], [hx + 0.06, hy + 0.05]]);
    n.dot(hx + 0.09, hy - 0.04, 0.014);
    n.line([hx + 0.2, hy - 0.03], [hx + 0.27, hy - 0.05], [hx + 0.31, hy - 0.09]);
    n.limb(n.a, [way(0), [0.32, 0.42], [0.42, 0.34]], [0.044, 0.03, 0.008]);
  },
  // A lighthouse on a whale
  (n) => {
    const tower = (c: Ctx) => {
      c.moveTo(-0.03, 0.06);
      c.lineTo(0.0, -0.28);
      c.lineTo(0.12, -0.28);
      c.lineTo(0.15, 0.06);
      c.closePath();
    };
    for (const s of [-1, 1]) n.poly(n.c, [[0.06 + s * 0.06, -0.34], [0.06 + s * 0.42, -0.46], [0.06 + s * 0.42, -0.26]]);
    n.form(n.paper, tower);
    n.pen.clip(tower, () => {
      for (const y of [-0.21, -0.07]) n.pen.facet(n.a, [-0.1, y], [0.2, y - 0.02], [0.2, y + 0.06], [-0.1, y + 0.08]);
    });
    n.pen.stroke(n.ink, n.bold, tower);
    n.whip([0.15, -0.26], [0.17, 0.06], [-0.09, 0], tower);
    n.poly(n.paper, [[0.0, -0.29], [0.12, -0.29], [0.11, -0.39], [0.01, -0.39]]);
    n.poly(n.a, [[-0.03, -0.39], [0.15, -0.39], [0.06, -0.48]]);
    const whale: Dot[] = [[-0.44, 0.16], [-0.3, 0.02], [0, 0.0], [0.2, 0.08], [0.34, 0.2], [0.42, 0.12], [0.4, -0.06], [0.49, 0.0], [0.5, 0.2], [0.36, 0.36], [0.1, 0.42], [-0.26, 0.4], [-0.42, 0.3]];
    n.blob(n.b, whale);
    n.whip([-0.38, 0.38], [0.3, 0.38], [0, -0.15], smooth(whale));
    for (let i = 0; i < 4; i++) n.thin([-0.42 + i * 0.05, 0.28 + i * 0.02], [-0.24 + i * 0.05, 0.31 + i * 0.02], [-0.06 + i * 0.02, 0.4]);
    n.dot(-0.28, 0.17, 0.022);
    n.pen.arc(n.ink, n.bold * 0.8, -0.36, 0.18, 0.07, 0.6, 1.9);
  },
  // A hand with a flower
  (n) => {
    n.line([0.02, -0.02], [0.0, -0.22], [0.05, -0.34]);
    n.at(0.05, -0.34, 1, (one) => {
      for (let i = 0; i < 8; i++) one.ball(n.a, ...on(0.095, i * 0.785), 0.055, 0.032, i * 0.785);
      one.ball(n.c, 0, 0, 0.048);
    });
    leaf(n, n.b, 0.0, -0.14, 0.2, -2.7);
    const cuff = (c: Ctx) => c.roundRect(-0.2, 0.34, 0.34, 0.15, 0.03);
    n.limb(n.paper, [[-0.03, 0.36], [-0.03, 0.2]], [0.09, 0.12]);
    n.blob(n.paper, [[-0.18, 0.06], [-0.04, -0.02], [0.13, 0.04], [0.15, 0.2], [0.06, 0.31], [-0.12, 0.31], [-0.19, 0.2]]);
    n.limb(n.paper, [[-0.15, 0.16], [-0.17, 0.03], [-0.04, -0.03]], [0.04, 0.036, 0.03]);
    for (let i = 0; i < 4; i++) n.limb(n.paper, [[0.14 - i * 0.012, 0.02 + i * 0.066], [0.05 - i * 0.012, 0.0 + i * 0.066], [-0.03, 0.03 + i * 0.066]], [0.03, 0.032, 0.026]);
    n.whip([-0.18, 0.12], [-0.1, 0.32], [0.09, -0.02]);
    n.form(n.a, cuff);
    n.whip([-0.18, 0.49], [0.12, 0.49], [0, -0.1], cuff);
  },
  // A heart with a keyhole, wings and a ribbon
  (n) => {
    for (const s of [-1, 1]) n.at(s * 0.16, -0.06, 1, (one) => wing(one, n.paper, n.b, s, -1, 0.36));
    const heart = (c: Ctx) => {
      c.moveTo(0, 0.32);
      c.bezierCurveTo(-0.42, 0.04, -0.3, -0.34, 0, -0.16);
      c.bezierCurveTo(0.3, -0.34, 0.42, 0.04, 0, 0.32);
    };
    n.form(n.a, heart);
    n.whip([0.28, -0.12], [0.04, 0.3], [-0.16, -0.03], heart);
    n.pen.arc(n.paper, n.bold * 1.4, -0.13, -0.09, 0.08, Math.PI, Math.PI * 1.6);
    n.pen.disc(n.ink, 0, -0.03, 0.036);
    n.pen.facet(n.ink, [-0.014, -0.03], [0.014, -0.03], [0.034, 0.07], [-0.034, 0.07]);
    n.at(0, 0.24, 1, (one) => ribbon(one, n.c, 0.3, 0.05, 0.055));
  },
  // A cat in a sailor's cap
  (n) => {
    const head: Dot[] = [[-0.36, -0.28], [-0.18, -0.16], [0.18, -0.16], [0.36, -0.28], [0.36, 0.08], [0.24, 0.26], [0, 0.32], [-0.24, 0.26], [-0.36, 0.08]];
    for (const s of [-1, 1]) n.poly(n.c, [[s * 0.35, 0.02], [s * 0.38, -0.36], [s * 0.1, -0.16]]);
    n.ball(n.c, 0, 0.06, 0.37, 0.28);
    n.whip([0.36, -0.02], [0.14, 0.32], [-0.18, -0.05], smooth(head));
    for (const y of [-0.02, 0.06]) for (const s of [-1, 1]) n.line([s * 0.36, y], [s * 0.26, y + 0.02]);
    const cap = (c: Ctx) => {
      c.moveTo(-0.24, -0.16);
      c.bezierCurveTo(-0.34, -0.42, 0.34, -0.42, 0.24, -0.16);
      c.closePath();
    };
    n.form(n.paper, cap);
    n.whip([0.24, -0.2], [0.08, -0.35], [-0.1, 0.06], cap);
    n.form(n.paper, (c) => c.roundRect(-0.29, -0.23, 0.58, 0.1, 0.04));
    n.line([-0.26, -0.18], [0.26, -0.18]);
    for (const s of [-1, 1]) {
      n.ball(n.paper, s * 0.14, 0.02, 0.065, 0.055);
      n.pen.disc(n.ink, s * 0.13, 0.02, 0.022, 0.045);
      n.thin([s * 0.12, 0.15], [s * 0.44, 0.1]);
      n.thin([s * 0.12, 0.18], [s * 0.43, 0.2]);
    }
    n.poly(n.a, [[-0.035, 0.09], [0.035, 0.09], [0, 0.13]], n.bold * 0.5);
    n.pen.stroke(n.ink, n.bold * 0.8, (c) => {
      c.arc(-0.045, 0.14, 0.045, 0, Math.PI);
      c.moveTo(0.09, 0.14);
      c.arc(0.045, 0.14, 0.045, 0, Math.PI);
    });
    for (const s of [-1, 1]) n.poly(n.a, [[0, 0.38], [s * 0.2, 0.3], [s * 0.2, 0.47]]);
    n.ball(n.a, 0, 0.385, 0.045);
  },
  // A carp that jumps
  (n) => {
    const { pen } = n;
    const body: Dot[] = [[-0.3, -0.3], [-0.12, -0.42], [0.14, -0.34], [0.28, -0.08], [0.22, 0.2], [0.04, 0.34], [0.04, 0.22], [0.06, 0.02], [-0.04, -0.12], [-0.2, -0.16]];
    n.blob(n.b, [[0.1, 0.24], [0.26, 0.34], [0.3, 0.48], [0.08, 0.42], [-0.12, 0.5], [-0.12, 0.34], [0.04, 0.26]]);
    n.blob(n.b, [[0.1, -0.36], [0.34, -0.38], [0.42, -0.14], [0.34, 0.1], [0.26, 0]]);
    n.blob(n.a, body);
    pen.clip(smooth(body), () => {
      for (let row = 0; row < 7; row++) for (let i = 0; i < 6; i++) pen.arc(n.ink, n.bold * 0.55, -0.06 + i * 0.075 + (row % 2) * 0.037, -0.32 + row * 0.085, 0.045, -0.2, Math.PI * 0.8);
      pen.blob(n.a, [[-0.34, -0.3], [-0.12, -0.42], [-0.06, -0.28], [-0.12, -0.14], [-0.3, -0.16]], 0);
    });
    n.whip([0.3, -0.12], [0.1, 0.32], [-0.13, -0.02], smooth(body));
    pen.stroke(n.ink, n.bold, smooth(body));
    n.line([-0.06, -0.38], [-0.02, -0.27], [-0.08, -0.15]);
    n.ball(n.paper, -0.18, -0.3, 0.04);
    n.dot(-0.185, -0.3, 0.018);
    n.line([-0.3, -0.24], [-0.4, -0.2], [-0.38, -0.1]);
    n.blob(n.b, [[-0.04, -0.14], [-0.14, 0.02], [-0.26, 0.04], [-0.18, -0.12]]);
    for (const [x, y, r] of [[-0.36, 0.34, 0.12], [-0.12, 0.44, 0.1], [0.34, 0.42, 0.1]]) {
      n.pen.stroke(n.ink, n.bold, (c) => {
        for (let i = 0; i <= 18; i++) c.lineTo(...on(r * (0.15 + (i / 18) * 0.85), 0.6 + (i / 18) * 5.2, x, y));
      });
    }
  },
  // The sun, very pleased
  (n) => {
    for (let i = 0; i < 16; i++) {
      const turn = (i / 16) * TAU;
      if (i % 2) n.poly(n.a, [on(0.22, turn - 0.2), on(0.46, turn), on(0.22, turn + 0.2)]);
      else n.limb(n.c, [on(0.2, turn), on(0.31, turn + 0.12), on(0.4, turn - 0.06), on(0.48, turn + 0.05)], [0.04, 0.032, 0.024, 0.008]);
    }
    n.ball(n.c, 0, 0, 0.25);
    n.whip(on(0.25, -0.5), on(0.25, 1.2), [-0.15, -0.05], (c) => c.arc(0, 0, 0.25, 0, TAU));
    face(n, 0, -0.03, 0.27);
    for (const s of [-1, 1]) n.pen.disc(n.a, s * 0.15, 0.05, 0.035);
  },
  // The moon in a nightcap
  (n) => {
    const moon = (c: Ctx) => {
      c.moveTo(0.1, -0.36);
      c.bezierCurveTo(-0.48, -0.34, -0.46, 0.44, 0.14, 0.42);
      c.bezierCurveTo(0.0, 0.34, -0.06, 0.24, -0.02, 0.17);
      c.lineTo(0.06, 0.14);
      c.lineTo(0.02, 0.08);
      c.lineTo(0.1, 0.02);
      c.quadraticCurveTo(-0.02, -0.12, 0.1, -0.36);
    };
    n.form(n.c, moon);
    n.whip([-0.3, -0.16], [-0.12, 0.38], [0.17, -0.02], moon);
    n.pen.arc(n.ink, n.bold * 0.8, -0.06, -0.06, 0.05, 0.1, Math.PI - 0.1);
    n.pen.arc(n.ink, n.bold * 0.8, 0.0, 0.17, 0.05, 1.4, 2.9);
    const cap: Dot[] = [[-0.26, -0.18], [-0.2, -0.4], [0.06, -0.46], [0.3, -0.36], [0.38, -0.1], [0.28, -0.2], [0.14, -0.26], [0.08, -0.28]];
    n.blob(n.a, cap);
    n.whip([0.34, -0.3], [0.38, -0.1], [-0.13, -0.05], smooth(cap));
    n.limb(n.paper, [[-0.28, -0.17], [-0.08, -0.26], [0.11, -0.29]], [0.036, 0.04, 0.036]);
    n.ball(n.paper, 0.38, -0.05, 0.05);
    n.blob(n.b, [[0.1, 0.3], [0.17, 0.2], [0.26, 0.22], [0.33, 0.17], [0.42, 0.23], [0.47, 0.32], [0.38, 0.37], [0.18, 0.37]]);
    n.whip([0.46, 0.33], [0.14, 0.37], [0, -0.07], smooth([[0.1, 0.3], [0.17, 0.2], [0.26, 0.22], [0.33, 0.17], [0.42, 0.23], [0.47, 0.32], [0.38, 0.37], [0.18, 0.37]]));
  },
  // A strawberry as a balloon
  (n) => {
    const berry = (c: Ctx) => {
      c.moveTo(0, 0.2);
      c.bezierCurveTo(-0.44, -0.04, -0.34, -0.46, 0, -0.38);
      c.bezierCurveTo(0.34, -0.46, 0.44, -0.04, 0, 0.2);
    };
    for (const s of [-1, 1]) n.line([s * 0.16, 0.08], [s * 0.07, 0.3]);
    n.form(n.a, berry);
    n.whip([0.33, -0.24], [0.04, 0.18], [-0.18, -0.02], berry);
    for (const [x, y] of [[-0.18, -0.2], [-0.04, -0.24], [0.1, -0.2], [-0.12, -0.08], [0.03, -0.08], [-0.03, 0.06]]) n.pen.disc(n.c, x, y, 0.014, 0.022);
    for (let i = 0; i < 5; i++) leaf(n, n.b, 0, -0.36, 0.17, Math.PI * (0.1 + i * 0.2));
    n.line([0, -0.38], [0.04, -0.48]);
    const basket = (c: Ctx) => {
      c.moveTo(-0.1, 0.3);
      c.lineTo(0.1, 0.3);
      c.lineTo(0.075, 0.46);
      c.lineTo(-0.075, 0.46);
      c.closePath();
    };
    n.form(n.c, basket);
    n.whip([0.09, 0.31], [0.07, 0.46], [-0.08, 0], basket);
    n.line([-0.09, 0.38], [0.09, 0.38]);
  },
  // A jellyfish umbrella
  (n) => {
    for (const [i, x] of [-0.24, -0.12, 0.12, 0.24].entries()) n.limb(n.b, [[x, -0.02], [x + (i % 2 ? 0.07 : -0.07), 0.14], [x + (i % 2 ? -0.05 : 0.05), 0.28], [x + (i % 2 ? 0.04 : -0.04), 0.42]], [0.022, 0.02, 0.016, 0.005]);
    n.limb(n.c, [[0, 0], [0, 0.36], [0.05, 0.44], [0.11, 0.38]], [0.018, 0.018, 0.018, 0.018]);
    const bell = (c: Ctx) => {
      c.moveTo(-0.38, 0.0);
      c.bezierCurveTo(-0.38, -0.5, 0.38, -0.5, 0.38, 0.0);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.38 - (i + 0.5) * 0.19, -0.09, 0.38 - (i + 1) * 0.19, 0.0);
    };
    n.form(n.a, bell);
    n.whip([0.36, -0.2], [0.32, 0.0], [-0.17, -0.01], bell);
    for (const s of [-1, 1]) n.line([0, -0.375], [s * 0.15, -0.2], [s * 0.19, -0.01]);
    n.line([0, -0.37], [0, -0.46]);
    for (const s of [-1, 1]) n.dot(s * 0.06, -0.13, 0.02);
    n.pen.arc(n.ink, n.bold * 0.7, 0, -0.11, 0.035, 0.3, Math.PI - 0.3);
  },
  // Cherries that dance
  (n) => {
    n.line([-0.18, 0.06], [-0.1, -0.2], [0.06, -0.42]);
    n.line([0.2, 0.1], [0.18, -0.16], [0.06, -0.42]);
    leaf(n, n.b, 0.06, -0.41, 0.36, -0.1);
    leaf(n, n.b, 0.05, -0.41, 0.3, 2.9);
    for (const [x, y, s] of [[-0.2, 0.16, 1], [0.21, 0.2, -1]]) {
      for (const k of [-1, 1]) n.limb(n.paper, [[x + k * 0.06, y + 0.14], [x + k * 0.1 + s * 0.02, y + 0.26]], [0.012, 0.012]);
      for (const k of [-1, 1]) n.limb(n.c, [[x + k * 0.1 + s * 0.02, y + 0.27], [x + k * 0.1 + s * 0.02 + 0.045, y + 0.28]], [0.02, 0.02]);
      n.ball(n.a, x, y, 0.17, 0.16);
      n.whip(on(0.17, -0.5, x, y), on(0.17, 1.4, x, y), [-0.11, -0.04], (c) => c.ellipse(x, y, 0.17, 0.16, 0, 0, TAU));
      n.pen.arc(n.paper, n.bold, x, y, 0.11, Math.PI, Math.PI * 1.45);
      face(n, x - s * 0.02, y - 0.01, 0.15);
    }
  },
  // A spider that knits its web
  (n) => {
    const hub: Dot = [0.16, -0.16];
    for (let i = 0; i < 9; i++) n.thin(hub, on(i % 2 ? 0.4 : 0.34, i * 0.698, ...hub));
    for (const r of [0.1, 0.19, 0.28]) n.pen.stroke(n.ink, n.bold * 0.5, (c) => {
      c.moveTo(...on(r, 0, ...hub));
      for (let i = 1; i <= 9; i++) c.quadraticCurveTo(...on(r * 0.78, (i - 0.5) * 0.698, ...hub), ...on(r, i * 0.698, ...hub));
    });
    n.at(-0.16, 0.18, 1, (one) => {
      for (const s of [-1, 1]) for (let i = 0; i < 4; i++) one.line([s * 0.05, -0.02 + i * 0.03], [s * (0.2 + (i % 2) * 0.03), -0.14 + i * 0.09], [s * (0.26 - i * 0.01), 0.0 + i * 0.09]);
      one.ball(n.a, 0, 0.1, 0.12, 0.14);
      one.whip(on(0.13, -0.6, 0, 0.1), on(0.13, 1.4, 0, 0.1), [-0.1, -0.02], (c) => c.ellipse(0, 0.1, 0.12, 0.14, 0, 0, TAU));
      for (const [x, y] of [[-0.03, 0.05], [0.03, 0.12], [-0.03, 0.17]]) one.pen.disc(n.c, x, y, 0.018);
      one.ball(n.b, 0, -0.06, 0.075, 0.065);
      for (const s of [-1, 1]) one.dot(s * 0.028, -0.07, 0.014);
      one.pen.arc(n.ink, one.bold * 0.6, 0, -0.055, 0.03, 0.3, Math.PI - 0.3);
    });
    n.limb(n.c, [[-0.02, 0.02], [0.18, -0.02]], [0.01, 0.01]);
    n.limb(n.c, [[-0.03, -0.08], [0.15, 0.06]], [0.01, 0.01]);
  },
  // A fox among leaves
  (n) => {
    for (const [x, y, turn] of [[-0.26, 0.26, 2.5], [0.26, 0.26, 0.6], [-0.1, 0.36, 2.0], [0.1, 0.36, 1.1]]) leaf(n, n.b, x, y, 0.26, turn);
    for (const s of [-1, 1]) {
      n.poly(n.a, [[s * 0.38, -0.06], [s * 0.34, -0.47], [s * 0.07, -0.26]]);
      n.pen.facet(n.ink, [s * 0.3, -0.24], [s * 0.31, -0.4], [s * 0.19, -0.3]);
    }
    const head: Dot[] = [[-0.36, -0.16], [-0.18, -0.29], [0.18, -0.29], [0.36, -0.16], [0.37, 0.02], [0.16, 0.16], [0.05, 0.33], [-0.05, 0.33], [-0.16, 0.16], [-0.37, 0.02]];
    n.blob(n.a, head);
    n.pen.clip(smooth(head), () => {
      for (const s of [-1, 1]) n.pen.blob(n.paper, [[s * 0.4, -0.06], [s * 0.2, 0.0], [s * 0.05, 0.12], [s * 0.02, 0.36], [s * 0.4, 0.3]], 0);
    });
    n.whip([-0.17, -0.29], [0.17, -0.29], [0, 0.14], smooth(head));
    n.pen.stroke(n.ink, n.bold, smooth(head));
    for (const s of [-1, 1]) {
      n.pen.arc(n.ink, n.bold, s * 0.18, -0.06, 0.055, 0.1 * Math.PI, 0.9 * Math.PI);
      n.thin([s * 0.1, 0.2], [s * 0.28, 0.18]);
    }
    n.ball(n.ink, 0, 0.29, 0.045, 0.034, 0, 0);
  },
  // A ship's wheel with a rose for a hub
  (n) => {
    for (let i = 0; i < 8; i++) {
      const turn = (i / 8) * TAU + 0.2;
      n.limb(n.c, [on(0.1, turn), on(0.35, turn)], [0.02, 0.022]);
      n.limb(n.c, [on(0.37, turn), on(0.47, turn)], [0.026, 0.02]);
    }
    const rim = (r: number, w: number, color: string) => n.pen.stroke(color, w, (c) => c.arc(0, 0, r, 0, TAU));
    rim(0.32, 0.075 + n.bold * 2, n.ink);
    rim(0.32, 0.075, n.c);
    for (let i = 0; i < 16; i++) if (i % 2) n.whip(on(0.355, (i / 16) * TAU), on(0.355, ((i + 1) / 16) * TAU), on(0.05, ((i + 0.5) / 16) * TAU + Math.PI));
    for (let i = 0; i < 3; i++) leaf(n, n.b, 0, 0, 0.27, i * 2.094 + 0.5);
    rose(n, n.a, 0.165);
  },
  // A crab with two ices
  (n) => {
    for (const s of [-1, 1]) {
      for (let i = 0; i < 3; i++) n.line([s * 0.2, 0.18 + i * 0.05], [s * (0.36 + i * 0.01), 0.18 + i * 0.09], [s * 0.38, 0.3 + i * 0.075]);
      n.limb(n.a, [[s * 0.2, 0.08], [s * 0.36, 0.02], [s * 0.32, -0.1]], [0.03, 0.032, 0.028]);
      n.poly(n.c, [[s * 0.24, -0.16], [s * 0.36, -0.16], [s * 0.3, 0.06]]);
      n.ball(s > 0 ? n.b : n.paper, s * 0.3, -0.23, 0.09, 0.085);
      n.ball(s > 0 ? n.paper : n.b, s * 0.3, -0.34, 0.07, 0.065);
      n.pen.disc(n.a, s * 0.3, -0.42, 0.026);
      n.blob(n.a, [[s * 0.24, -0.06], [s * 0.3, -0.14], [s * 0.4, -0.12], [s * 0.42, -0.02], [s * 0.34, 0.03]]);
      n.line([s * 0.07, 0.02], [s * 0.08, -0.08]);
      n.ball(n.paper, s * 0.08, -0.11, 0.034);
      n.dot(s * 0.08, -0.11, 0.015);
    }
    const shell: Dot[] = [[-0.27, 0.12], [-0.16, 0.0], [0.16, 0.0], [0.27, 0.12], [0.18, 0.3], [0, 0.34], [-0.18, 0.3]];
    n.blob(n.a, shell);
    n.whip([-0.18, 0.31], [0.18, 0.31], [0, -0.13], smooth(shell));
    n.pen.arc(n.ink, n.bold, 0, 0.12, 0.08, 0.2, Math.PI - 0.2);
  },
  // A cactus in a boot
  (n) => {
    n.limb(n.b, [[0.02, 0.06], [0.03, -0.32]], [0.1, 0.09]);
    n.limb(n.b, [[0.12, -0.02], [0.27, -0.04], [0.28, -0.2]], [0.045, 0.05, 0.042]);
    n.limb(n.b, [[-0.06, -0.1], [-0.2, -0.12], [-0.21, -0.26]], [0.04, 0.045, 0.038]);
    n.whip([0.12, -0.36], [0.12, 0.04], [-0.09, 0]);
    for (const [x, y] of [[-0.03, -0.3], [0.0, -0.18], [-0.03, -0.06], [-0.2, -0.2], [0.27, -0.13]]) n.thin([x - 0.02, y - 0.02], [x + 0.02, y + 0.02]);
    n.at(0.04, -0.42, 1, (one) => { for (let i = 0; i < 6; i++) one.ball(n.a, ...on(0.05, i * 1.047), 0.04, 0.026, i * 1.047, n.bold * 0.6); one.ball(n.c, 0, 0, 0.026, 0.026, 0, n.bold * 0.5); });
    const boot = (c: Ctx) => {
      c.moveTo(-0.16, 0.02);
      c.lineTo(0.18, 0.02);
      c.lineTo(0.15, 0.24);
      c.bezierCurveTo(0.34, 0.26, 0.42, 0.34, 0.4, 0.44);
      c.lineTo(-0.02, 0.44);
      c.lineTo(-0.06, 0.4);
      c.lineTo(-0.08, 0.46);
      c.lineTo(-0.2, 0.46);
      c.closePath();
    };
    n.form(n.a, boot);
    n.whip([-0.18, 0.06], [-0.2, 0.44], [0.16, 0], boot);
    n.pen.at(0.02, 0.15, 0.06, (one) => one.poly(n.c, Array.from({ length: 10 }, (_, i) => on(i % 2 ? 0.45 : 1.1, -Math.PI / 2 + (i / 10) * TAU)), 0));
    n.line([-0.16, 0.08], [0.17, 0.08]);
    n.line([-0.01, 0.4], [0.38, 0.4]);
  },
  // An open eye in a flower
  (n) => {
    for (let i = 0; i < 10; i++) {
      const turn = (i / 10) * TAU;
      n.ball(i % 2 ? n.a : n.c, ...on(0.32, turn), 0.15, 0.085, turn);
      n.whip(on(0.2, turn - 0.2), on(0.2, turn + 0.2), on(0.16, turn));
    }
    n.ball(n.paper, 0, 0, 0.23);
    const eye = (c: Ctx) => {
      c.moveTo(-0.19, 0.01);
      c.quadraticCurveTo(0, -0.17, 0.19, 0.01);
      c.quadraticCurveTo(0, 0.15, -0.19, 0.01);
    };
    n.form(n.paper, eye);
    n.pen.clip(eye, () => {
      n.ball(n.b, 0, 0, 0.085);
      n.dot(0, 0, 0.045);
      n.pen.disc(n.paper, -0.025, -0.03, 0.018);
    });
    n.pen.stroke(n.ink, n.bold, eye);
    for (let i = 0; i < 5; i++) n.line([-0.12 + i * 0.06, -0.07 - Math.sin((i / 4) * Math.PI) * 0.025], [-0.15 + i * 0.075, -0.13 - Math.sin((i / 4) * Math.PI) * 0.035]);
  },
  // Just a ribbon, with nothing on it, held by two bluebirds
  (n) => {
    n.at(0, 0.06, 1, (one) => ribbon(one, n.c, 0.34, 0.13, 0.085));
    for (const s of [-1, 1]) n.at(s * 0.32, -0.2, 0.42, (bird) => {
      wing(bird, n.a, n.b, 0.6, -1, 0.7);
      bird.blob(n.a, [[-0.36, 0.1], [-0.2, -0.12], [0.1, -0.08], [0.5, 0.16], [0.44, 0.26], [0.0, 0.26], [-0.24, 0.22]]);
      bird.whip([-0.1, 0.26], [0.34, 0.25], [0, -0.16]);
      bird.poly(n.ink, [[-0.33, 0.06], [-0.48, 0.16], [-0.32, 0.16]], 0);
      bird.dot(-0.21, 0.03, 0.035);
      wing(bird, n.a, n.b, 0.5, -1, 0.6);
    }, 0, s > 0);
    n.at(0, -0.24, 1, (one) => one.poly(n.a, Array.from({ length: 10 }, (_, i) => on(i % 2 ? 0.045 : 0.11, -Math.PI / 2 + (i / 10) * TAU))));
  },
];

/** Small signs that fill a sheet: flowers, dots, drops, little hearts */
const FILLERS: readonly Design[] = [
  (n) => {
    for (let i = 0; i < 5; i++) n.ball(n.c, ...on(0.27, -Math.PI / 2 + (i / 5) * TAU), 0.18);
    n.dot(0, 0, 0.13);
  },
  (n) => {
    for (let i = 0; i < 6; i++) n.dot(...on(0.36, i * 1.047), 0.07);
    n.dot(0, 0, 0.12);
  },
  (n) => n.form(n.a, (c) => {
    c.moveTo(0, 0.42);
    c.bezierCurveTo(-0.62, 0.0, -0.4, -0.5, 0, -0.2);
    c.bezierCurveTo(0.4, -0.5, 0.62, 0.0, 0, 0.42);
  }),
  (n) => n.form(n.b, (c) => {
    c.moveTo(0, -0.5);
    c.bezierCurveTo(0.14, -0.12, 0.34, 0.02, 0.32, 0.2);
    c.bezierCurveTo(0.3, 0.52, -0.3, 0.52, -0.32, 0.2);
    c.bezierCurveTo(-0.34, 0.02, -0.14, -0.12, 0, -0.5);
  }),
];

// ── Sheets, in units of the wall ─────────

interface Sheet {
  paper: string;
  a: string;
  b: string;
  c: string;
  first: number;
  roll: number;
  pin: string;
}
/** Places for the designs: x, y and size as shares of the sheet's width; up to its height */
const PLANS: readonly { tall: number; places: readonly (readonly [number, number, number])[]; small: readonly (readonly [number, number])[] }[] = [
  { tall: 1.3, places: [[0, -0.22, 0.8], [-0.24, 0.4, 0.4], [0.24, 0.4, 0.4]], small: [[-0.42, 0.13], [0.42, 0.14], [0, 0.28], [0, 0.56]] },
  { tall: 1.24, places: [[-0.23, -0.33, 0.44], [0.23, -0.3, 0.44], [-0.23, 0.26, 0.44], [0.23, 0.29, 0.44]], small: [[0, -0.55], [0, -0.02], [-0.44, -0.03], [0.44, 0.0], [0, 0.54]] },
  { tall: 0.8, places: [[-0.24, 0, 0.5], [0.26, -0.14, 0.38], [0.28, 0.24, 0.3]], small: [[0.02, 0.28], [0.03, -0.3], [-0.45, 0.32]] },
  { tall: 1.32, places: [[0, 0.16, 0.86], [-0.26, -0.44, 0.36], [0.24, -0.44, 0.38]], small: [[0, -0.56], [-0.42, -0.14], [0.43, -0.17], [-0.42, 0.56], [0.42, 0.56]] },
  { tall: 1.06, places: [[0, 0, 0.88]], small: [[-0.42, -0.42], [0.42, -0.42], [-0.42, 0.42], [0.42, 0.42]] },
];

function drawSheet(pen: Pen, wide: number, tall: number, plan: number, { paper, a, b, c, first, roll, pin }: Sheet, boldness: number) {
  const { look } = pen;
  const [w, h] = [wide / 2, tall / 2];
  const curl = 0.034 + roll * 0.03;
  const corner = roll < 0.6 ? 1 : -1;
  pen.form(withAlpha(look.ink, look.night ? 0.4 : 0.2), (t) => {
    t.moveTo(-w + 0.012, -h + 0.014);
    t.lineTo(w + 0.012, -h + 0.014);
    t.lineTo(w + 0.012, h + 0.014);
    t.lineTo(-w + 0.012, h + 0.014);
  }, 0);
  pen.form(paper, (t) => {
    t.moveTo(-w, -h);
    t.lineTo(w, -h);
    t.lineTo(w, h - (corner > 0 ? curl : 0));
    if (corner > 0) t.lineTo(w - curl, h);
    if (corner < 0) t.lineTo(-w + curl, h);
    t.lineTo(-w, h - (corner < 0 ? curl : 0));
    t.closePath();
  });
  pen.stroke(withAlpha(look.ink, 0.13), 0.003, (t) => t.rect(-w + 0.016, -h + 0.016, wide - 0.032, tall - 0.032));
  const line = look.ink;
  const bold = 0.012 + boldness * 0.017;
  const { places, small } = PLANS[plan];
  places.forEach(([x, y, size], i) => pen.at(x * wide, y * wide, size * wide, (one) => {
    const [p, q, r] = [[a, b, c], [b, a, c], [a, c, b]][(first + i) % 3];
    DESIGNS[(first + i * 7) % DESIGNS.length](new Needle(one, line, paper, p, q, r, bold / (0.55 + size * 0.45), boldness));
  }, (((first * 5 + i * 3) % 7) - 3) * 0.02, i % 2 === 1));
  small.forEach(([x, y], i) => pen.at(x * wide, y * wide, 0.07 * wide, (one) => FILLERS[(first + i) % FILLERS.length](new Needle(one, line, paper, a, b, c, 0.09, boldness)), i));
  // The corner rolls up
  const cx = corner * w;
  pen.poly(deep(look, paper, 0.14), [[cx, h - curl], [cx - corner * curl, h], [cx - corner * curl * 1.02, h - curl * 0.92]], 0.003);
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(look.ink, 0.25), s * (w - 0.026) + 0.004, -h + 0.03, 0.01);
    pen.ball(pin, s * (w - 0.026), -h + 0.024, 0.0095, 0.0095, 0, 0.003);
    pen.disc(light(look, pin, 0.7), s * (w - 0.026) - 0.003, -h + 0.021, 0.0032);
  }
}

// ── Customers behind the counter: one unit from the counter (y = 0) to the top of the head ─────────

interface Guest {
  skin: string;
  hair: string;
  shirt: string;
  trim: string;
  a: string;
  b: string;
  c: string;
  style: number;
  designs: readonly number[];
  pose: number;
}

function drawFist(pen: Pen, skin: string, x: number, y: number, turn: number, mirror: boolean) {
  pen.at(x, y, 1, (hand) => {
    hand.ball(skin, 0, 0, 0.052, 0.056);
    for (let i = 0; i < 4; i++) hand.limb(skin, [[-0.036, -0.036 + i * 0.024], [0.022, -0.038 + i * 0.025]], [0.0135, 0.0145], 0.006);
    hand.limb(skin, [[0.036, 0.045], [0.046, 0.0], [0.01, -0.012]], [0.017, 0.016, 0.014], 0.006);
  }, turn, mirror);
}
function drawTattoo(pen: Pen, guest: Guest, which: number, x: number, y: number, size: number, turn: number) {
  const { look } = pen;
  const { skin } = guest;
  const line = contrastRatio(look.ink, skin) > contrastRatio(look.pale, skin) ? look.ink : look.pale;
  const [a, b, c] = [guest.a, guest.b, guest.c].map((color) => distinct(skin, [color, guest.a, guest.b, guest.c, line], 60));
  pen.at(x, y, size, (one) => DESIGNS[guest.designs[which % guest.designs.length] % DESIGNS.length](new Needle(one, line, skin, a, b, c, 0.026, 0.35)), turn);
}

function drawGuestHead(pen: Pen, { skin, hair, a, trim, style }: Guest) {
  const { look } = pen;
  const y = -0.83;
  const ear = (s: number) => pen.ball(skin, s * 0.118, y + 0.01, 0.024, 0.034);
  if (style === 0 || style === 5) pen.blob(hair, [[-0.15, y - 0.08], [0, y - 0.18], [0.15, y - 0.08], [0.17, y + 0.12], [0.15, y + 0.24], [0.08, y + 0.2], [-0.08, y + 0.2], [-0.15, y + 0.24], [-0.17, y + 0.12]]);
  if (style === 3) pen.ball(hair, 0, y - 0.2, 0.075);
  ear(-1);
  ear(1);
  pen.form(skin, (c) => {
    c.moveTo(-0.12, y - 0.04);
    c.bezierCurveTo(-0.12, y + 0.1, -0.07, y + 0.16, 0, y + 0.16);
    c.bezierCurveTo(0.07, y + 0.16, 0.12, y + 0.1, 0.12, y - 0.04);
    c.bezierCurveTo(0.12, y - 0.18, -0.12, y - 0.18, -0.12, y - 0.04);
  });
  const crown = (low: number) => (c: Ctx) => {
    c.moveTo(-0.128, y + low);
    c.bezierCurveTo(-0.15, y - 0.2, 0.15, y - 0.2, 0.128, y + low);
    c.quadraticCurveTo(0.1, y - 0.07, 0.03, y - 0.085);
    c.quadraticCurveTo(-0.08, y - 0.08, -0.128, y + low);
  };
  if (style === 1) {
    // Shaved, with a long beard
    pen.form(hair, (c) => {
      c.moveTo(-0.12, y + 0.0);
      c.bezierCurveTo(-0.13, y + 0.2, -0.05, y + 0.3, 0, y + 0.31);
      c.bezierCurveTo(0.05, y + 0.3, 0.13, y + 0.2, 0.12, y + 0.0);
      c.quadraticCurveTo(0.08, y + 0.07, 0, y + 0.05);
      c.quadraticCurveTo(-0.08, y + 0.07, -0.12, y + 0.0);
    });
    for (const x of [-0.05, 0, 0.05]) pen.curve(light(look, hair, 0.25), 0.007, [[x, y + 0.13], [x * 0.9, y + 0.2], [x * 0.5, y + 0.26]]);
    pen.arc(light(look, skin, 0.6), 0.012, 0, y - 0.04, 0.085, Math.PI * 1.15, Math.PI * 1.4);
  } else if (style === 2) {
    // A crest
    pen.form(hair, (c) => {
      c.moveTo(-0.045, y - 0.1);
      for (let i = 0; i < 5; i++) {
        c.lineTo(-0.07 + i * 0.036, y - 0.27 + Math.abs(i - 2) * 0.02);
        c.lineTo(-0.03 + i * 0.02, y - 0.15);
      }
      c.lineTo(0.045, y - 0.1);
      c.closePath();
    });
  } else if (style === 4) {
    // A knotted scarf
    for (const s of [-1, 1]) pen.blob(a, [[0.0, y - 0.13], [s * 0.09, y - 0.22], [s * 0.12, y - 0.15]]);
    pen.form(a, crown(-0.03));
    for (const [x, dy] of [[-0.07, -0.1], [0, -0.115], [0.07, -0.1], [0.035, -0.135], [-0.035, -0.135]]) pen.disc(trim, x, y + dy, 0.011);
    pen.ball(a, 0, y - 0.135, 0.024);
  } else {
    pen.form(hair, crown(style === 3 ? -0.03 : 0.0));
    if (style === 6) for (let i = 0; i < 9; i++) pen.ball(hair, ...on(0.13, Math.PI * (1.04 + i * 0.115), 0, y - 0.02), 0.045);
  }
  if (style === 3) for (const s of [-1, 1]) {
    pen.ball(a, s * 0.05, y + 0.01, 0.037, 0.033);
    pen.line(look.ink, 0.009, [0.018 * s, y + 0.005], [0, y + 0.0]);
  }
  for (const s of [-1, 1]) {
    if (style !== 3) pen.disc(look.ink, s * 0.047, y + 0.005, 0.0105, 0.0135);
    pen.curve(style === 1 ? hair : deep(look, skin, 0.5), 0.0085, [[s * 0.028, y - 0.035], [s * 0.05, y - 0.045], [s * 0.074, y - 0.032]]);
    pen.disc(near(look, 8, 0.62), s * 0.072, y + 0.052, 0.019, 0.013);
  }
  pen.curve(deep(look, skin, 0.45), 0.008, [[0.0, y + 0.015], [0.012, y + 0.044], [-0.006, y + 0.05]]);
  pen.arc(look.ink, 0.0095, 0, y + 0.07, 0.038, 0.15 * Math.PI, 0.85 * Math.PI);
}

function drawGuest(pen: Pen, guest: Guest) {
  const { look } = pen;
  const { skin, shirt, trim, pose } = guest;
  const arm = (s: number, elbow: Dot, wrist: Dot, sleeve: number) => {
    const shoulder: Dot = [s * 0.225, -0.5];
    const mid = between(shoulder, elbow, 0.5);
    pen.limb(skin, [shoulder, mid, elbow], [0.082, 0.08, 0.056]);
    pen.limb(skin, [elbow, between(elbow, wrist, 0.4), wrist], [0.058, 0.063, 0.04]);
    pen.limb(skin, [between(shoulder, elbow, 0.7), elbow, between(elbow, wrist, 0.2)], [0.066, 0.054, 0.058], 0);
    pen.limb(shirt, [shoulder, between(shoulder, elbow, sleeve)], [0.098, 0.092]);
    pen.line(trim, 0.014, ...([1, -1] as const).map((k): Dot => {
      const [x, y] = between(shoulder, elbow, sleeve);
      const turn = Math.atan2(elbow[1] - shoulder[1], elbow[0] - shoulder[0]) + (k * Math.PI) / 2;
      return on(0.086, turn, x, y);
    }));
    return { mid: between(shoulder, elbow, 0.62), low: between(elbow, wrist, 0.45), turn: Math.atan2(wrist[1] - elbow[1], wrist[0] - elbow[0]) };
  };
  pen.limb(skin, [[0, -0.52], [0, -0.7]], [0.075, 0.062]);
  pen.form(shirt, (c) => {
    c.moveTo(-0.24, 0.02);
    c.bezierCurveTo(-0.2, -0.2, -0.26, -0.36, -0.29, -0.5);
    c.quadraticCurveTo(-0.24, -0.6, -0.075, -0.61);
    c.quadraticCurveTo(0, -0.5, 0.075, -0.61);
    c.quadraticCurveTo(0.24, -0.6, 0.29, -0.5);
    c.bezierCurveTo(0.26, -0.36, 0.2, -0.2, 0.24, 0.02);
    c.closePath();
  });
  pen.stroke(trim, 0.014, (c) => {
    c.moveTo(-0.075, -0.6);
    c.quadraticCurveTo(0, -0.49, 0.075, -0.6);
  });
  if (guest.style % 2) for (let i = 0; i < 5; i++) pen.curve(withAlpha(trim, 0.85), 0.018, [[-0.215 - Math.abs(i - 1) * 0.004, -0.4 + i * 0.09], [0, -0.385 + i * 0.09], [0.215 + Math.abs(i - 1) * 0.004, -0.4 + i * 0.09]]);
  drawGuestHead(pen, guest);
  if (pose === 0) {
    // Both arms up
    for (const s of [-1, 1]) {
      const { mid } = arm(s, [s * 0.47, -0.5], [s * 0.39, -0.8], 0.24);
      drawFist(pen, skin, s * 0.375, -0.85, 0, s < 0);
      drawTattoo(pen, guest, s < 0 ? 0 : 1, mid[0], mid[1] - 0.005, 0.175, s * 0.1);
    }
  } else if (pose === 1) {
    // One forearm turned to us, a cup in the other hand
    const right = arm(1, [0.42, -0.2], [0.32, -0.52], 0.3);
    drawFist(pen, skin, 0.305, -0.575, -0.1, false);
    drawTattoo(pen, guest, 0, right.low[0] + 0.012, right.low[1] + 0.02, 0.15, right.turn + Math.PI / 2);
    arm(-1, [-0.36, -0.2], [-0.2, -0.28], 0.42);
    pen.box(guest.a, -0.22, -0.41, 0.13, 0.15, 0.02);
    pen.limb(guest.a, [[-0.09, -0.38], [-0.04, -0.37], [-0.05, -0.3], [-0.09, -0.29]], [0.011, 0.011, 0.011, 0.011]);
    for (let i = 0; i < 4; i++) pen.limb(skin, [[-0.21, -0.38 + i * 0.033], [-0.14, -0.375 + i * 0.033]], [0.0165, 0.0165], 0.007);
    for (const x of [-0.18, -0.13]) pen.curve(withAlpha(look.pale, 0.8), 0.012, [[x, -0.44], [x + 0.02, -0.48], [x - 0.01, -0.52], [x + 0.01, -0.56]]);
  } else if (pose === 2) {
    // Rolls up a sleeve and points at the news
    const left = arm(-1, [-0.42, -0.24], [-0.33, 0.0], 0.16);
    drawTattoo(pen, guest, 0, left.mid[0] + 0.012, left.mid[1] - 0.02, 0.19, 0.5);
    arm(1, [0.3, -0.2], [-0.02, -0.29], 0.5);
    pen.ball(skin, -0.06, -0.3, 0.05, 0.044);
    pen.limb(skin, [[-0.07, -0.315], [-0.165, -0.335]], [0.0165, 0.0135], 0.007);
    for (let i = 0; i < 3; i++) pen.limb(skin, [[-0.05, -0.305 + i * 0.022], [-0.095, -0.298 + i * 0.024]], [0.0145, 0.0145], 0.007);
    pen.limb(skin, [[-0.045, -0.335], [-0.07, -0.37]], [0.016, 0.013], 0.007);
  } else {
    // Arms crossed, both full of pictures
    const left = arm(-1, [-0.36, -0.2], [0.1, -0.25], 0.3);
    const right = arm(1, [0.36, -0.2], [-0.1, -0.33], 0.3);
    drawTattoo(pen, guest, 0, right.low[0] + 0.02, right.low[1], 0.11, right.turn + Math.PI);
    drawTattoo(pen, guest, 1, left.mid[0], left.mid[1], 0.13, 0.4);
    drawTattoo(pen, guest, 2, right.mid[0], right.mid[1], 0.13, -0.4);
    for (let i = 0; i < 4; i++) pen.limb(skin, [[-0.13, -0.37 + i * 0.027], [-0.19, -0.35 + i * 0.027]], [0.015, 0.014], 0.007);
    for (let i = 0; i < 4; i++) pen.limb(skin, [[0.2 + i * 0.004, -0.24 + i * 0.012], [0.245 + i * 0.004, -0.225 + i * 0.016]], [0.013, 0.012], 0.007);
  }
}

// ── What stands on the counter; the counter is y = 0, about one unit wide ─────────

interface Counter {
  hues: string[];
  steel: string;
  roll: number;
}
const COUNTER: readonly ((pen: Pen, counter: Counter) => void)[] = [
  // Bottles of ink
  (pen, { hues, steel }) => {
    const { look } = pen;
    for (let i = 0; i < 6; i++) {
      const x = -0.42 + i * 0.165;
      const color = hues[i % hues.length];
      const tall = 0.2 + ((i * 3) % 4) * 0.035;
      pen.box(color, x - 0.06, -tall, 0.12, tall, 0.025);
      pen.flat(look.pale, x - 0.06, -tall * 0.68, 0.12, tall * 0.34);
      pen.disc(color, x, -tall * 0.51, tall * 0.11);
      pen.poly(steel, [[x - 0.035, -tall], [x + 0.035, -tall], [x + 0.01, -tall - 0.09], [x - 0.01, -tall - 0.09]]);
      pen.line(light(look, color, 0.7), 0.014, [x - 0.04, -tall + 0.03], [x - 0.04, -0.03]);
    }
  },
  // A lamp over an open sketchbook
  (pen, { hues, steel }) => {
    const { look } = pen;
    pen.ball(steel, -0.32, -0.025, 0.15, 0.035);
    pen.limb(steel, [[-0.32, -0.04], [-0.42, -0.42]], [0.016, 0.016]);
    pen.limb(steel, [[-0.42, -0.42], [-0.08, -0.62]], [0.016, 0.016]);
    pen.ball(hues[0], -0.42, -0.42, 0.034);
    pen.facet(withAlpha(near(look, 48, 0.9), 0.35), [-0.1, -0.5], [0.12, -0.56], [0.46, -0.02], [-0.06, -0.02]);
    pen.poly(hues[0], [[-0.12, -0.67], [-0.02, -0.7], [0.14, -0.55], [-0.12, -0.45]]);
    pen.poly(look.pale, [[0.0, -0.02], [0.2, -0.05], [0.42, -0.02], [0.4, -0.13], [0.2, -0.155], [0.02, -0.13]]);
    pen.line(deep(look, look.pale, 0.4), 0.01, [0.2, -0.05], [0.2, -0.155]);
    pen.curve(hues[1], 0.016, [[0.06, -0.08], [0.1, -0.12], [0.13, -0.08], [0.16, -0.12]]);
    pen.at(0.31, -0.09, 0.035, (one) => one.poly(hues[2], Array.from({ length: 10 }, (_, i) => on(i % 2 ? 0.45 : 1.1, (i / 10) * TAU)), 0));
  },
  // The parlour cat, with a small anchor of its own
  (pen, { hues }) => {
    const { look } = pen;
    const fur = distinct(hues[0], [look.pale, near(look, 28, 0.6), look.ink], 90);
    const patch = distinct(fur, [near(look, 24, 0.45), look.pale], 60);
    pen.limb(fur, [[0.3, -0.06], [0.52, -0.05], [0.56, 0.1], [0.48, 0.2]], [0.05, 0.05, 0.045, 0.03]);
    pen.blob(fur, [[-0.3, -0.02], [-0.34, -0.2], [-0.12, -0.32], [0.2, -0.3], [0.38, -0.14], [0.36, 0.0], [0, 0.0]]);
    for (const x of [0.02, 0.13, 0.24]) pen.limb(patch, [[x, -0.31], [x + 0.03, -0.18]], [0.026, 0.01], 0);
    pen.limb(fur, [[-0.24, -0.04], [-0.38, -0.02]], [0.05, 0.045]);
    pen.at(-0.26, -0.32, 1, (head) => {
      for (const s of [-1, 1]) head.poly(fur, [[s * 0.15, -0.02], [s * 0.14, -0.23], [s * 0.02, -0.12]]);
      head.ball(fur, 0, 0, 0.165, 0.14);
      for (const s of [-1, 1]) {
        head.arc(look.ink, 0.016, s * 0.065, -0.01, 0.033, 0.1 * Math.PI, 0.9 * Math.PI);
        head.line(look.ink, 0.009, [s * 0.08, 0.05], [s * 0.21, 0.035]);
      }
      head.disc(near(look, 8, 0.6), 0, 0.04, 0.02, 0.015);
    });
    pen.at(0.1, -0.12, 0.13, (one) => DESIGNS[2](new Needle(one, contrastingColor(fur, [look.ink, look.pale]), fur, hues[1], hues[2], hues[0], 0.04, 0.2)));
  },
  // A plant, a jar of brushes, a stack of paper
  (pen, { hues, steel }) => {
    const { look } = pen;
    const green = near(look, 140, 0.46);
    for (let i = 0; i < 7; i++) {
      const turn = -Math.PI / 2 + (i - 3) * 0.32;
      pen.limb(i % 2 ? green : light(look, green, 0.25), [[-0.24, -0.18], on(0.24, turn, -0.24, -0.2), on(0.4, turn + (i - 3) * 0.12, -0.24, -0.2)], [0.02, 0.05, 0.008]);
    }
    pen.poly(hues[0], [[-0.36, -0.22], [-0.12, -0.22], [-0.16, 0], [-0.32, 0]]);
    for (const [i, x] of [0.06, 0.1, 0.14, 0.18].entries()) pen.limb([hues[1], steel, hues[2], look.ink][i], [[x, -0.15], [x + (i - 1.5) * 0.04, -0.38 - (i % 2) * 0.05]], [0.011, 0.013]);
    pen.box(light(look, steel, 0.4), 0.02, -0.19, 0.2, 0.19, 0.02);
    for (let i = 0; i < 4; i++) pen.box(i % 2 ? look.pale : light(look, hues[i % 3], 0.6), 0.28 + (i % 2) * 0.012, -0.035 - i * 0.034, 0.24, 0.034, 0.006);
  },
];

// scheme-mode: semantic — bg tints the wall, foregrounds for inks, papers and customers
export const tattooFlashWall: PatternGenerator = {
  name: 'tattoo-flash-wall',
  displayName: 'Tattoo Flash Wall',
  description:
    'A tattoo parlour wall full of flash sheets with bold outlines and black whip shading: swallows, roses, anchors, a panther, a teapot that pours the sea, a snail with a ship, empty ribbons. Customers show off their arms, ink bottles and a cat on the counter.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const sheetSize = getParam(options, paramDefs, 'sheetSize');
    const boldness = getParam(options, paramDefs, 'boldness');
    const parlour = getParam(options, paramDefs, 'parlour');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstDesign, firstWall, firstGuest] = rolls(forkRand(rand), 5);
    const sheetAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;
    const down = 1.02;
    const offY = 0.36 + (slideY - 0.5) * 0.08;
    const steel = lerpColor(pale, ink, 0.3);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const desk = offY + row * down;
      const top = desk - down + 0.155;
      if (top > halfY || desk < -halfY - 0.16) continue;
      const hue = look.brights[wrap(row + Math.floor(firstWall * 7), look.brights.length)];
      const wall = look.single ? lerpColor(bg, look.night ? pale : ink, look.night ? 0.14 : 0.42) : look.night ? toned(look, lerpColor(bg, hue, 0.4), 0.22) : toned(look, lerpColor(bg, hue, 0.72), 0.56);
      const shade = (by: number) => lerpColor(wall, look.night ? pale : ink, by);

      // Panelled wall
      pen.flat(wall, -halfX, top - 0.01, halfX * 2, down);
      const panel = 0.19;
      const shift = (slideX - 0.5) * 0.4 + wrap(row, 2) * 0.23;
      pen.stroke(shade(0.16), 0.004, (c) => {
        for (let i = Math.floor((-halfX - shift) / panel); i * panel + shift < halfX; i++) {
          c.moveTo(i * panel + shift, top);
          c.lineTo(i * panel + shift, desk);
        }
      });

      // Columns of sheets, a little crooked and close together
      const wide = 0.345 * sheetSize;
      const across = wide * 1.07;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + across; col++) {
        const order: { plan: number; tall: number; y: number; tilt: number; dx: number; paperRoll: number; a: number; b: number; c: number; first: number; roll: number; pinRoll: number; k: number }[] = [];
        let y = top + 0.025 - sheetAt(row, col, 99)() * 0.2 * sheetSize;
        for (let k = 0; k < 5 && y < desk - 0.1; k++) {
          const [planRoll, tilt, dx, paperRoll, a, b, c, first, roll, pinRoll] = rolls(sheetAt(row, col, k), 10);
          const plan = wrap(col * 2 + k * 3 + row + Math.floor(planRoll * 2), PLANS.length);
          const tall = PLANS[plan].tall * wide;
          order.push({ plan, tall, y: y + tall / 2, tilt, dx, paperRoll, a, b, c, first, roll, pinRoll, k });
          y += tall + 0.022;
        }
        pen.clip((c) => c.rect(-halfX, top - 0.004, halfX * 2, down), () => {
          for (const item of order.reverse()) {
            const paper = look.single ? lerpColor(pale, ink, item.paperRoll * 0.1) : item.paperRoll < 0.6 ? lerpColor(pale, hue, 0.04 + item.paperRoll * 0.06) : light(look, pick(colors, item.paperRoll * 2.5 - 1.5), 0.78);
            // Three inks that stay apart from each other and from the paper
            const a = distinct(paper, [pick(colors, item.a), ...colors], 120);
            const b = distinct(paper, [colors[wrap(colors.indexOf(a) + 1 + Math.floor(item.b * (colors.length - 1)), colors.length)], ...colors], 90);
            const c = distinct(a, [near(look, 44, 0.76), pick(colors, item.c), ...colors], 70);
            const first = wrap(col * 5 + item.k * 11 + row * 3 + Math.floor(firstDesign * DESIGNS.length), DESIGNS.length);
            const pin = distinct(paper, [pick(colors, item.pinRoll), steel], 90);
            const sheet: Sheet = { paper, a, b, c, first, roll: item.roll, pin };
            pen.at(col * across + shift + (item.dx - 0.5) * 0.02, item.y, 1, (one) => drawSheet(one, wide, item.tall, item.plan, sheet, boldness), (item.tilt - 0.5) * 0.1, false, 0.0045);
          }
        });
      }

      // Customers lean on the counter
      const seat = 0.43;
      const seated = (i: number, there: number) => wrap(i + row, 2) === 0 && there < 0.2 + parlour * 0.95;
      const list = [];
      for (let i = Math.floor((-halfX - shift) / seat) - 1; i * seat + shift < halfX + seat; i++) list.push(i);
      for (const i of list) {
        const [there, skinRoll, hairRoll, shirtRoll, trimRoll, dx, sizeRoll, a, b, thing] = rolls(guestAt(row, i), 10);
        const x = (i + 0.5) * seat + shift + (dx - 0.5) * 0.06;
        const hues = [shirtRoll, a, b].map((roll) => distinct(wall, [pick(colors, roll), ...colors, pale], 70));
        if (!seated(i, there)) continue;
        const turn = Math.floor(shirtRoll * colors.length);
        const shirt = distinct(wall, [...colors.slice(turn), ...colors.slice(0, turn), pale, ink], 95);
        const skin = distinct(shirt, [pick(look.skins, skinRoll), ...look.skins], 70);
        const wear: Guest = {
          skin,
          hair: distinct(skin, [pick(look.hairs, hairRoll), ...look.hairs], 70),
          shirt,
          trim: distinct(shirt, [trimRoll < 0.5 ? pale : ink, pale], 90),
          a: hues[1],
          b: hues[2],
          c: near(look, 44, 0.74),
          style: wrap(i * 3 + row + Math.floor(firstGuest * 7), 7),
          designs: [0, 1, 2].map((k) => wrap(i * 7 + k * 5 + Math.floor(thing * DESIGNS.length), DESIGNS.length)),
          pose: wrap(Math.floor((i + row) / 2) + Math.floor(firstGuest * 4), 4),
        };
        pen.at(x + 0.014, desk + 0.01, 0.5 + sizeRoll * 0.05, (one) => one.form(withAlpha(ink, look.night ? 0.3 : 0.16), (c) => {
          c.roundRect(-0.28, -0.6, 0.56, 0.62, 0.12);
          c.roundRect(-0.13, -1.0, 0.26, 0.4, 0.13);
        }, 0));
        pen.at(x, desk + 0.01, 0.5 + sizeRoll * 0.05, (one) => drawGuest(one, wear), 0, trimRoll < 0.5, 0.0095);
      }

      // The counter
      const board = look.night ? toned(look, lerpColor(bg, hue, 0.36), 0.34) : toned(look, near(look, 24, 0.4), 0.4);
      pen.box(light(look, board, 0.28), -halfX - 0.1, desk, halfX * 2 + 0.2, 0.024, 0, 0.004);
      pen.flat(board, -halfX, desk + 0.026, halfX * 2, 0.13);
      pen.form(lerpColor(board, ink, 0.22), (c) => {
        for (let i = Math.floor((-halfX - shift) / 0.115) - 1; i * 0.115 + shift < halfX; i++) c.roundRect(i * 0.115 + shift + 0.012, desk + 0.045, 0.091, 0.086, 0.01);
      }, 0);
      pen.form(lerpColor(board, near(look, 44, 0.7), 0.75), (c) => {
        for (let i = Math.floor((-halfX - shift) / 0.115) - 1; i * 0.115 + shift < halfX; i++) {
          const [cx, cy] = [i * 0.115 + shift + 0.0575, desk + 0.088];
          c.moveTo(cx, cy - 0.022);
          c.lineTo(cx + 0.022, cy);
          c.lineTo(cx, cy + 0.022);
          c.lineTo(cx - 0.022, cy);
          c.closePath();
        }
      }, 0);
      for (const i of list) {
        const [there, , , shirtRoll, trimRoll, dx, , a, b, thing] = rolls(guestAt(row, i), 10);
        const x = (i + 0.5) * seat + shift + (dx - 0.5) * 0.06;
        if (seated(i, there)) continue;
        if (there > 0.35 + parlour * 0.8) continue;
        const hues = [shirtRoll, a, b].map((roll) => distinct(wall, [pick(colors, roll), ...colors, pale], 70));
        if (hues[1] === hues[0]) hues[1] = distinct(hues[0], [...colors, pale], 80);
        const kind = wrap(Math.floor((i + row) / 2) + (wrap(i + row, 2) ? 0 : 2) + row + Math.floor(firstGuest * 4), COUNTER.length);
        pen.at(x, desk + 0.012, 0.35, (one) => COUNTER[kind](one, { hues, steel, roll: thing }), 0, trimRoll < 0.5, 0.013);
      }
    }
    ctx.restore();
  },
};
