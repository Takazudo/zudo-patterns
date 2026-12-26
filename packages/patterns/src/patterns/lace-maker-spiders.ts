import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'laceSize', label: 'Lace Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bobbins', label: 'Bobbins', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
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

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Lace. Each piece is a disc with a radius of one, made of holes and threads. ─────────

/** Threads for one piece of lace, drawn as one path so that it stays fast */
class Lace {
  constructor(
    readonly pen: Pen,
    readonly thread: string,
    readonly wide: number,
  ) {}
  /** A thread */
  run(...points: Dot[]) {
    this.pen.line(this.thread, this.wide, ...points);
  }
  ring(r: number, wide = 1, x = 0, y = 0) {
    this.pen.arc(this.thread, this.wide * wide, x, y, r, 0, TAU);
  }
  /** A closed petal or leaf between two places, with a line of holes */
  leaf(from: Dot, to: Dot, fat: number, solid: boolean) {
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    const side = (s: number): Dot => [(from[0] + to[0]) / 2 - dy * fat * s, (from[1] + to[1]) / 2 + dx * fat * s];
    const trace = (c: Ctx) => {
      c.moveTo(...from);
      c.quadraticCurveTo(...side(1), ...to);
      c.quadraticCurveTo(...side(-1), ...from);
    };
    if (solid) this.pen.form(this.thread, trace, 0);
    else this.pen.stroke(this.thread, this.wide, trace);
  }
  /** Arches around the edge with a small ring on each */
  edge(count: number, r: number, high: number) {
    const { pen, thread, wide } = this;
    pen.stroke(thread, wide, (c) => {
      for (let i = 0; i < count; i++) {
        const [a, b, m] = [(i / count) * TAU, ((i + 1) / count) * TAU, ((i + 0.5) / count) * TAU];
        c.moveTo(...polar(r, a));
        c.quadraticCurveTo(...polar(r + high * 2, m), ...polar(r, b));
        const [x, y] = polar(r + high * 1.25, m);
        c.moveTo(x + high * 0.24, y);
        c.arc(x, y, high * 0.24, 0, TAU);
      }
    });
  }
  /** A net between two rings */
  net(count: number, from: number, to: number, rows: number) {
    const { pen, thread, wide } = this;
    pen.stroke(thread, wide * 0.62, (c) => {
      for (let j = 0; j < rows; j++) {
        const [r0, r1] = [mix(from, to, j / rows), mix(from, to, (j + 1) / rows)];
        for (let i = 0; i < count; i++) {
          const a = ((i + (j % 2) * 0.5) / count) * TAU;
          c.moveTo(...polar(r1, a - Math.PI / count));
          c.lineTo(...polar(r0, a));
          c.lineTo(...polar(r1, a + Math.PI / count));
        }
      }
    });
  }
  dots(count: number, r: number, size: number, turn = 0) {
    this.pen.form(this.thread, (c) => {
      for (let i = 0; i < count; i++) {
        const [x, y] = polar(r, (i / count) * TAU + turn);
        c.moveTo(x + size, y);
        c.arc(x, y, size, 0, TAU);
      }
    }, 0);
  }
}

const PIECES: readonly ((lace: Lace) => void)[] = [
  (l) => { // Large leaves
    for (let i = 0; i < 8; i++) l.leaf(polar(0.1, i * 0.785), polar(0.62, i * 0.785), 0.34, i % 2 === 0);
    l.ring(0.66, 1.2);
    l.net(24, 0.66, 0.86, 2);
    l.ring(0.86, 1.2);
    l.edge(16, 0.86, 0.09);
  },
  (l) => { // A star in a net
    l.net(12, 0.22, 0.84, 4);
    l.pen.form(l.thread, (c) => {
      for (let i = 0; i < 12; i++) c.lineTo(...polar(i % 2 ? 0.27 : 0.68, i * 0.5236 - Math.PI / 2));
      c.closePath();
      c.moveTo(0.17, 0);
      c.arc(0, 0, 0.17, 0, TAU, true);
    }, 0);
    l.dots(6, 0.09, 0.035);
    l.ring(0.86, 1.6);
    l.edge(20, 0.87, 0.075);
  },
  (l) => { // Rings upon rings
    for (const [n, r, s] of [[6, 0.24, 0.115], [12, 0.52, 0.125]] as const) for (let i = 0; i < n; i++) {
      const [x, y] = polar(r, (i / n) * TAU);
      l.ring(s, 1.1, x, y);
      l.pen.disc(l.thread, x, y, s * 0.38);
    }
    l.ring(0.37, 1.1);
    l.ring(0.7, 1.4);
    l.dots(26, 0.78, 0.028);
    l.ring(0.86, 1.1);
    l.edge(13, 0.86, 0.1);
  },
  (l) => { // A rose
    for (let j = 0; j < 4; j++) for (let i = 0; i < 6 + j * 2; i++) {
      const [n, r] = [6 + j * 2, 0.14 + j * 0.15];
      const a = ((i + (j % 2) * 0.5) / n) * TAU;
      const [x, y] = polar(r, a);
      l.pen.arc(l.thread, l.wide * 1.3, x, y, 0.1 + j * 0.028, a - 1.75, a + 1.75);
    }
    l.pen.disc(l.thread, 0, 0, 0.07);
    l.ring(0.78, 1.2);
    for (let i = 0; i < 36; i++) l.run(polar(0.78, i * 0.1745), polar(0.88, i * 0.1745));
    l.ring(0.88, 1.2);
    l.edge(18, 0.88, 0.075);
  },
  (l) => { // Fans
    for (let i = 0; i < 6; i++) {
      const a = i * 1.047;
      const [x, y] = polar(0.3, a);
      for (let k = -3; k < 4; k++) l.leaf([x, y], [x + Math.cos(a + k * 0.27) * 0.42, y + Math.sin(a + k * 0.27) * 0.42], 0.13, true);
      l.pen.arc(l.thread, l.wide * 1.2, x, y, 0.46, a - 0.98, a + 0.98);
    }
    l.net(12, 0.08, 0.28, 2);
    l.ring(0.29, 1.2);
    l.ring(0.84, 1.4);
    l.edge(24, 0.85, 0.065);
  },
  (l) => { // Snow
    for (let i = 0; i < 6; i++) {
      const a = i * 1.047;
      l.run([0, 0], polar(0.78, a));
      for (const r of [0.28, 0.46, 0.62]) for (const s of [-1, 1]) {
        const [x, y] = polar(r, a);
        l.leaf([x, y], [x + Math.cos(a + s * 0.85) * r * 0.42, y + Math.sin(a + s * 0.85) * r * 0.42], 0.2, true);
      }
      l.pen.disc(l.thread, ...polar(0.72, a + 0.5236), 0.055);
      l.ring(0.095, 0.8, ...polar(0.72, a + 0.5236));
    }
    l.ring(0.16, 1.3);
    l.ring(0.85, 1.4);
    l.edge(18, 0.86, 0.075);
  },
  (l) => { // Honeycomb with a sun
    const { pen, thread, wide } = l;
    pen.clip((c) => c.arc(0, 0, 0.84, 0, TAU), () => pen.stroke(thread, wide * 0.8, (c) => {
      for (let j = -5; j < 6; j++) for (let i = -5; i < 6; i++) {
        const [x, y] = [(i + (j % 2) * 0.5) * 0.24, j * 0.208];
        if (x * x + y * y < 0.14 || x * x + y * y > 0.9) continue;
        for (let k = 0; k < 7; k++) k ? c.lineTo(...polar(0.115, k * 1.047 + 0.5236, x, y)) : c.moveTo(...polar(0.115, 0.5236, x, y));
      }
    }));
    for (let i = 0; i < 12; i++) l.leaf(polar(0.14, i * 0.5236), polar(0.4, i * 0.5236), 0.16, true);
    l.ring(0.13, 1.4);
    l.ring(0.85, 1.8);
    l.edge(15, 0.86, 0.09);
  },
  (l) => { // Waves that turn
    for (let i = 0; i < 12; i++) {
      const a = i * 0.5236;
      l.pen.curve(l.thread, l.wide * (i % 2 ? 1 : 2.4), [polar(0.14, a), polar(0.36, a + 0.36), polar(0.6, a + 0.5), polar(0.82, a + 0.36)]);
      l.pen.disc(l.thread, ...polar(0.62, a + 0.76), 0.034);
      l.pen.disc(l.thread, ...polar(0.42, a + 0.66), 0.024);
    }
    l.ring(0.14, 1.6);
    l.ring(0.84, 1.4);
    l.edge(12, 0.85, 0.11);
  },
  (l) => { // Hearts of leaves in squares
    for (let i = 0; i < 4; i++) {
      const a = i * 1.5708 + 0.785;
      const [x, y] = polar(0.42, a);
      for (const s of [-1, 1]) l.leaf(polar(0.66, a), [x + Math.cos(a + s * 2.2) * 0.3, y + Math.sin(a + s * 2.2) * 0.3], 0.42, true);
      l.leaf(polar(0.08, a + 0.785), polar(0.74, a + 0.785), 0.14, false);
      l.dots(4, 0.5, 0.034, 0);
      l.dots(4, 0.32, 0.026, 0);
    }
    l.ring(0.78, 1.2);
    l.dots(30, 0.83, 0.022);
    l.ring(0.88, 1.2);
    l.edge(20, 0.88, 0.07);
  },
  (l) => { // The web that they know best
    for (let i = 0; i < 12; i++) l.run([0, 0], polar(0.84, i * 0.5236));
    for (const r of [0.2, 0.36, 0.52, 0.68, 0.84]) l.pen.stroke(l.thread, l.wide * (r > 0.8 ? 1.5 : 1), (c) => {
      for (let i = 0; i < 12; i++) {
        c.moveTo(...polar(r, i * 0.5236));
        c.quadraticCurveTo(...polar(r * 0.84, (i + 0.5) * 0.5236), ...polar(r, (i + 1) * 0.5236));
      }
    });
    l.dots(12, 0.6, 0.04, 0.2618);
    l.dots(12, 0.28, 0.024, 0.2618);
    l.edge(24, 0.84, 0.07);
  },
];

// ── The workshop ─────────

interface Maker {
  look: Look;
  line: string;
  body: string;
  mark: string;
  shoe: string;
  hat: string;
  rim: string;
  kind: number;
  mood: number;
}

/** A round spider that sits above its work, one unit wide. The front feet reach the places in `reach`. */
function drawSpider(pen: Pen, { look, line, body, mark, shoe, hat, rim, kind, mood }: Maker, reach: readonly Dot[]) {
  const dark = deep(look, body, 0.32);
  // Four legs hold on, four work
  for (const s of [-1, 1]) for (const k of [0, 1]) {
    const foot: Dot = [s * (0.46 + k * 0.1), -0.32 - k * 0.24];
    pen.limb(dark, [[s * 0.2, -0.06], [s * (0.42 + k * 0.05), -0.36 - k * 0.24], foot, [s * (0.56 + k * 0.08), -0.16 - k * 0.22]], [0.036, 0.03, 0.026, 0.02]);
    pen.ball(shoe, s * (0.57 + k * 0.08), -0.13 - k * 0.22, 0.046, 0.036);
  }
  reach.forEach(([x, y], i) => {
    const s = i % 2 ? 1 : -1;
    pen.limb(body, [[s * 0.2, 0.06], [s * 0.36 + x * 0.3, 0.02 + y * 0.2], [x, y]], [0.036, 0.03, 0.02]);
    pen.ball(shoe, x, y, 0.042, 0.036);
  });
  const shape = (c: Ctx) => c.ellipse(0, 0, 0.32, 0.29, 0, 0, TAU);
  pen.form(body, shape);
  pen.clip(shape, () => {
    if (kind === 0) for (const y of [-0.2, -0.06, 0.18]) pen.flat(mark, -0.4, y, 0.8, 0.055);
    if (kind === 1) for (let i = 0; i < 14; i++) pen.disc(mark, -0.28 + (i % 5) * 0.14 + (Math.floor(i / 5) % 2) * 0.07, -0.22 + Math.floor(i / 5) * 0.2, 0.026);
    if (kind === 2) for (const s of [-1, 1]) pen.disc(mark, s * 0.3, -0.06, 0.12, 0.2);
    if (kind === 3) pen.disc(mark, 0, 0.26, 0.24, 0.15);
    pen.disc(withAlpha(look.pale, 0.22), -0.12, -0.17, 0.12, 0.07, -0.5);
  });
  const dot = distinct(body, [look.ink, look.pale], 95);
  for (const s of [-1, 1]) {
    if (mood === 1) pen.arc(dot, 0.024, s * 0.11, 0.0, 0.04, Math.PI, TAU);
    else {
      pen.ball(look.pale, s * 0.11, -0.01, 0.062, 0.066, 0, 0.01);
      pen.disc(look.ink, s * 0.11, 0.014, 0.033);
    }
    pen.disc(lerpColor(body, near(look, 6, 0.6), look.single ? 0.1 : 0.5), s * 0.21, 0.08, 0.038, 0.026);
    if (kind % 2 === 0) {
      pen.disc(withAlpha(rim, 0.22), s * 0.11, 0, 0.088);
      pen.arc(rim, 0.024, s * 0.11, 0, 0.088, 0, TAU);
    }
  }
  if (kind % 2 === 0) pen.line(rim, 0.022, [-0.026, -0.01], [0.026, -0.01]);
  pen.arc(dot, 0.02, 0, 0.07, 0.06, 0.3, Math.PI - 0.3);
  // Hats
  if (kind === 0) {
    pen.form(hat, (c) => {
      c.moveTo(-0.26, -0.18);
      c.bezierCurveTo(-0.28, -0.46, 0.28, -0.46, 0.26, -0.18);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.208 - i * 0.104, -0.12, 0.156 - i * 0.104, -0.18);
      c.closePath();
    });
  } else if (kind === 1) {
    pen.ball(hat, 0, -0.24, 0.3, 0.055);
    pen.box(hat, -0.17, -0.45, 0.34, 0.21, [0.08, 0.08, 0, 0]);
    pen.flat(distinct(hat, [mark, look.pale], 80), -0.165, -0.31, 0.33, 0.05);
  } else if (kind === 2) {
    pen.ball(hat, 0, -0.31, 0.12, 0.1);
    for (const s of [-0.4, 0.4]) pen.line(look.pale, 0.018, [s * 0.2, -0.24], [s * 0.7, -0.5]);
  } else {
    pen.form(hat, (c) => {
      c.moveTo(-0.24, -0.2);
      c.quadraticCurveTo(-0.32, -0.46, 0.06, -0.42);
      c.quadraticCurveTo(0.36, -0.38, 0.27, -0.2);
      c.quadraticCurveTo(0, -0.28, -0.24, -0.2);
    });
    pen.disc(look.pale, 0.02, -0.43, 0.034);
  }
  pen.arc(withAlpha(line, 0), 0.001, 0, 0, 0.01, 0, 1);
}

function drawBobbin(pen: Pen, x: number, y: number, turn: number, wood: string, bead: string, thread: string) {
  pen.at(x, y, 1, (p) => {
    p.limb(wood, [[0, 0], [0, 0.05], [0, 0.13], [0, 0.2]], [0.018, 0.012, 0.024, 0.017]);
    p.flat(thread, -0.014, 0.022, 0.028, 0.055);
    p.ball(bead, 0, 0.235, 0.022);
  }, turn, false, 0.01);
}

type Customer = (pen: Pen, look: Look, line: string, color: string, thread: string) => void;
/** Each one stands on y = 0 */
const CUSTOMERS: readonly Customer[] = [
  (pen, look, line, color, thread) => { // The beetle with a new collar
    for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.limb(look.ink, [[s * 0.12, -0.12 - k * 0.1], [s * 0.26, -0.16 - k * 0.1], [s * 0.28, -0.03 - k * 0.1]], [0.016, 0.016, 0.012], 0);
    pen.ball(color, 0, -0.22, 0.17, 0.22);
    pen.line(deep(look, color, 0.6), 0.018, [0, -0.42], [0, 0]);
    pen.ball(deep(look, color, 0.5), 0, -0.5, 0.11, 0.1);
    for (const s of [-1, 1]) {
      pen.curve(line, 0.016, [[s * 0.04, -0.58], [s * 0.1, -0.68], [s * 0.18, -0.68]]);
      pen.disc(look.pale, s * 0.04, -0.52, 0.03);
      pen.disc(look.ink, s * 0.04, -0.515, 0.015);
    }
    for (let i = 0; i < 9; i++) {
      const [x, y] = [Math.cos(0.2 + i * 0.342) * 0.17, -0.4 + Math.sin(0.2 + i * 0.342) * 0.05];
      pen.ball(thread, x, y, 0.046, 0.05, 0, 0.012);
      pen.disc(deep(look, thread, 0.5), x, y, 0.016);
    }
  },
  (pen, look, line, color, thread) => { // The snail has a curtain now
    const skin = lerpColor(near(look, 36, 0.72), look.pale, 0.25);
    pen.limb(skin, [[-0.32, -0.04], [0.1, -0.05], [0.28, -0.12], [0.32, -0.34]], [0.02, 0.055, 0.06, 0.05]);
    for (const s of [0, 1]) {
      pen.limb(skin, [[0.3 + s * 0.05, -0.36], [0.28 + s * 0.13, -0.5]], [0.016, 0.012]);
      pen.ball(look.pale, 0.28 + s * 0.13, -0.51, 0.032);
      pen.disc(look.ink, 0.285 + s * 0.13, -0.51, 0.015);
    }
    pen.ball(color, -0.05, -0.27, 0.23);
    pen.stroke(deep(look, color, 0.5), 0.026, (c) => {
      for (let i = 0; i <= 20; i++) c.lineTo(...polar(0.2 - i * 0.0085, i * 0.55 + 2.6, -0.05, -0.27));
    });
    const opening = (c: Ctx) => c.ellipse(-0.0, -0.18, 0.13, 0.13, 0, 0, TAU);
    pen.form(deep(look, color, 0.75), opening);
    pen.clip(opening, () => {
      for (const s of [-1, 1]) for (let k = 0; k < 4; k++) pen.line(thread, 0.018, [s * (0.03 + k * 0.03), -0.32], [s * (0.07 + k * 0.026), -0.04]);
      for (const y of [-0.24, -0.16, -0.08]) for (const s of [-1, 1]) pen.line(thread, 0.012, [s * 0.03, y], [s * 0.15, y]);
    });
    pen.disc(line, 0.35, -0.3, 0.008);
  },
  (pen, look, line, color, thread) => { // The fly models
    for (const s of [-1, 1]) pen.form(withAlpha(look.pale, 0.65), (c) => c.ellipse(s * 0.2, -0.46, 0.19, 0.09, s * -0.5, 0, TAU), 0.014, line);
    for (const s of [-1, 1]) {
      pen.limb(look.ink, [[s * 0.06, -0.14], [s * 0.06, 0]], [0.016, 0.014], 0);
      pen.limb(look.ink, [[s * 0.09, -0.4], [s * 0.2, -0.32], [s * 0.11, -0.24]], [0.016, 0.015, 0.012], 0);
    }
    pen.poly(thread, [[-0.08, -0.42], [0.08, -0.42], [0.22, -0.1], [-0.22, -0.1]]);
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3 + j; i++) pen.disc(color, (i - (2 + j) / 2) * 0.075, -0.33 + j * 0.09, 0.02);
    for (let i = 0; i < 6; i++) pen.ball(thread, -0.19 + i * 0.076, -0.095, 0.038, undefined, 0, 0.01);
    pen.ball(lerpColor(look.ink, look.pale, 0.3), 0, -0.53, 0.12, 0.11);
    for (const s of [-1, 1]) {
      pen.ball(near(look, 4, 0.5), s * 0.075, -0.56, 0.06, 0.07);
      pen.disc(look.pale, s * 0.075 - 0.015, -0.585, 0.017);
    }
    pen.arc(look.pale, 0.014, 0, -0.5, 0.035, 0.3, Math.PI - 0.3);
  },
  (pen, look, line, color, thread) => { // A ladybird with an umbrella of lace
    pen.line(line, 0.018, [0.17, -0.14], [0.17, -0.6]);
    pen.form(thread, (c) => {
      c.moveTo(-0.1, -0.56);
      c.bezierCurveTo(-0.06, -0.84, 0.4, -0.84, 0.44, -0.56);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.386 - i * 0.108, -0.5, 0.332 - i * 0.108, -0.56);
      c.closePath();
    });
    for (let i = 0; i < 5; i++) pen.disc(color, -0.02 + i * 0.095, -0.61 - Math.sin(((i + 0.5) / 5) * Math.PI) * 0.05, 0.024);
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.limb(look.ink, [[-0.05 + s * 0.12, -0.12 - k * 0.12], [-0.05 + s * 0.23, -0.02 - k * 0.12]], [0.015, 0.012], 0);
    pen.ball(look.ink, -0.05, -0.36, 0.1, 0.09);
    pen.ball(near(look, 4, 0.48), -0.05, -0.18, 0.18, 0.18);
    pen.line(look.ink, 0.018, [-0.05, -0.36], [-0.05, 0]);
    for (const [x, y] of [[-0.14, -0.24], [0.04, -0.24], [-0.14, -0.1], [0.04, -0.1]]) pen.disc(look.ink, x, y, 0.028);
    for (const s of [-1, 1]) {
      pen.disc(look.pale, -0.05 + s * 0.045, -0.38, 0.026);
      pen.disc(look.ink, -0.05 + s * 0.045, -0.375, 0.012);
    }
  },
];

// scheme-mode: semantic — bg for the thread or the cloth, foregrounds for pillows, spiders and customers
export const laceMakerSpiders: PatternGenerator = {
  name: 'lace-maker-spiders',
  displayName: 'Lace Maker Spiders',
  description:
    'Round friendly spiders keep a lace workshop: open lace with leaves, stars and nets on dark cushions, threads that run to a hundred bobbins, a collar for a beetle, a curtain for a snail, and a fly that models and may go home later.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const laceSize = getParam(options, paramDefs, 'laceSize');
    const bobbins = getParam(options, paramDefs, 'bobbins');
    const customers = getParam(options, paramDefs, 'customers');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstPiece, step, firstHue] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.345 * laceSize, 72);

    const colors = look.single ? [look.brights[0]] : look.brights.map((color) => toned(look, color, 0.48));
    const line = lerpColor(ink, colors[0], 0.06);
    const thread = lerpColor(pale, near(look, 42, 0.88), look.single ? 0 : 0.12);
    const floor = look.single ? toned(look, colors[0], night ? 0.24 : 0.5) : night ? toned(look, lerpColor(bg, colors[0], 0.3), 0.14) : lerpColor(bg, near(look, 30, 0.6), 0.34);
    const wood = near(look, 28, 0.46);
    const [across, down] = [1.62, 1.44];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const stride = pick([1, 3, 7, 9], step);

    // Checked tablecloth under the cushions
    pen.flat(floor, -halfX, -halfY, halfX * 2, halfY * 2);
    const tile = 0.27;
    for (let j = Math.floor((-halfY - offY) / tile) - 1; j * tile + offY < halfY; j++) for (let i = Math.floor((-halfX - offX) / tile) - 1; i * tile + offX < halfX; i++) {
      if (wrap(i + j, 2)) pen.flat(lerpColor(floor, night ? pale : ink, 0.07), i * tile + offX, j * tile + offY, tile, tile);
    }

    const cells: [number, number][] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + 1; row++) for (let col = Math.floor((-halfX - offX) / across) - 2; col * across + offX < halfX + 1.6; col++) cells.push([row, col]);
    const spot = (row: number, col: number): Dot => {
      const [dx, dy] = rolls(cellAt(row, col, 1), 2);
      return [offX + (col + wrap(row, 2) * 0.5) * across + (dx - 0.5) * 0.12, offY + row * down + (dy - 0.5) * 0.1];
    };
    const near_ = ([x, y]: Dot, r: number) => Math.abs(x) < halfX + r && Math.abs(y) < halfY + r;

    for (const [row, col] of cells) {
      const [x, y] = spot(row, col);
      if (!near_([x, y], 1.05)) continue;
      const own = cellAt(row, col);
      const [turn, tint, mood, bead, kind, hat] = rolls(own, 6);
      const serial = col + row * 4;
      const base = colors[wrap(serial + Math.floor(firstHue * 7), colors.length)];
      // Dark cloth lets the pale thread shine
      const cushion = look.single ? lerpColor(ink, base, night ? 0.18 : 0.08) : toned(look, base, night ? 0.24 : 0.26);
      const r = 0.56;
      pen.at(x, y, 1, (p) => {
        p.disc(withAlpha(ink, 0.26), 0.04, 0.08, 0.76, 0.72);
        const edge = lerpColor(cushion, pale, 0.24);
        p.form(edge, (c) => {
          for (let i = 0; i < 20; i++) {
            const [cx, cy] = polar(0.69, i * 0.31416);
            c.moveTo(cx + 0.11, cy);
            c.arc(cx, cy, 0.11, 0, TAU);
          }
          c.moveTo(0.72, 0);
          c.arc(0, 0, 0.72, 0, TAU);
        }, 0.03, line);
        p.ball(cushion, 0, 0, 0.7, 0.7, 0, 0.012);
        for (let i = 0; i < 20; i++) p.line(lerpColor(cushion, ink, 0.3), 0.012, polar(0.71, (i + 0.5) * 0.31416), polar(0.655, (i + 0.5) * 0.31416));
        const piece = wrap(serial * stride + Math.floor(firstPiece * PIECES.length), PIECES.length);
        p.at(0, -0.02, r, (lace) => PIECES[piece](new Lace(lace, thread, 0.034)), (turn - 0.5) * 0.5);

        // Threads run from the edge down to the bobbins
        const count = Math.round(mix(6, 17, bobbins));
        const span = mix(0.5, 1.05, bobbins);
        const ends = Array.from({ length: count }, (_, i): [Dot, Dot, number] => {
          const t = count > 1 ? (i / (count - 1)) * 2 - 1 : 0;
          const a = Math.PI / 2 - t * span * 0.62;
          return [polar(r * 0.98, a, 0, -0.02), polar(0.82 + (i % 2) * 0.09, Math.PI / 2 - t * span, 0, -0.03), Math.PI / 2 - t * span];
        });
        for (const [from, to] of ends) p.line(thread, 0.0115, from, to);
        ends.forEach(([, to, a], i) => drawBobbin(p, ...to, a - Math.PI / 2, i % 3 ? lerpColor(wood, pale, 0.2) : lerpColor(wood, ink, 0.2), colors[wrap(i + Math.floor(bead * 7), colors.length)], thread));
        // Pins
        for (let i = 0; i < 9; i++) p.ball(colors[wrap(i + serial, colors.length)], ...polar(r * 1.02, 0.25 + i * 0.33, 0, -0.02), 0.021, undefined, 0, 0.008);

        const body = distinct(cushion, [colors[wrap(serial + 1 + Math.floor(tint * 3), colors.length)], ...colors, lerpColor(ink, pale, 0.6), pale], 95);
        const soft = light(look, body, look.single ? 0.25 : 0.12);
        const hatColor = distinct(soft, [colors[Math.floor(hat * colors.length)], ...colors, pale, ink], 100);
        const spider: Maker = { look, line, body: soft, mark: distinct(soft, [pale, ink], 80), shoe: hatColor, hat: hatColor, rim: distinct(soft, [near(look, 46, 0.76), ink, pale], 90), kind: Math.floor(kind * 4), mood: mood < 0.35 ? 1 : 0 };
        const side = turn < 0.5 ? -1 : 1;
        const job = wrap(serial * 3 + Math.floor(firstHue * 5), 8);
        if (job === 5) {
          // This one made a doily and lives in it
          p.disc(cushion, 0, 0, 0.33);
          p.arc(thread, 0.026, 0, 0, 0.33, 0, TAU);
          p.at(0, 0, 0.8, (s) => drawSpider(s, { ...spider, mood: 1 }, [[-0.5, 0.3], [0.5, 0.3], [-0.26, 0.5], [0.26, 0.5]]), 0, false, 0.018);
          return;
        }
        if (job === 2) p.at(side * -0.5, -0.4, 1, (n) => {
          // A pattern on paper, to compare
          n.box(pale, -0.17, -0.2, 0.34, 0.4, 0.02);
          for (let i = 0; i < 8; i++) n.disc(cushion, ...polar(0.1, i * 0.785, 0, -0.04), 0.017);
          n.arc(cushion, 0.014, 0, -0.04, 0.045, 0, TAU);
          for (const v of [0.11, 0.15]) n.line(cushion, 0.012, [-0.1, v], [0.1, v]);
        }, side * -0.2);
        p.at(side * 0.42, -0.5, 0.78, (s) => drawSpider(s, spider, job === 2 ? [[side * -0.62 - 0.1, 0.1], [side * -0.62 + 0.1, 0.22], [side * 0.05 - 0.14, 0.7], [side * 0.1 + 0.18, 0.66]] : [[-side * 0.5 - 0.1, 0.5], [side * -0.3 + 0.16, 0.62], [side * 0.05 - 0.14, 0.74], [side * 0.1 + 0.18, 0.7]]), 0, false, 0.018);
      }, 0, false, 0.014);
    }

    // Customers wait where the cushions leave room
    for (const [row, col] of cells) {
      const [x, y] = spot(row, col);
      const [there, hue, dx, turn] = rolls(cellAt(row, col, 2), 4);
      if (there > customers || !near_([x + across / 2, y + 0.4], 0.8)) continue;
      // Beside the spider of the cushion below
      const [lean] = rolls(cellAt(row + 1, col + wrap(row, 2)), 1);
      const color = distinct(floor, [colors[Math.floor(hue * colors.length)], ...colors, pale], 90);
      pen.at(x + across / 2 + (lean < 0.5 ? 1 : -1) * 0.2 + (dx - 0.5) * 0.06, y + 0.8, 0.78, (p) => {
        p.disc(withAlpha(ink, 0.22), 0, 0, 0.26, 0.05);
        CUSTOMERS[wrap(col + row * 2 + Math.floor(firstPiece * 4), CUSTOMERS.length)](p, look, line, color, thread);
      }, 0, turn < 0.5, 0.017);
    }
    ctx.restore();
  },
};
