import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crabSize', label: 'Crab Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'beachSalon', label: 'Beach Salon (bare to full)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** A line that rolls in on itself. It starts at (x, y) and first runs towards `angle`. */
function curl(x: number, y: number, r: number, angle: number, way: number, turns = 1.5): Dot[] {
  const [cx, cy] = polar(r, angle + (way * Math.PI) / 2, x, y);
  const steps = Math.ceil(turns * 9);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return polar(r * (1 - 0.8 * t), angle - (way * Math.PI) / 2 + way * t * turns * TAU, cx, cy);
  });
}

// ── The salon. One unit is about the height of a crab with its claws up. ─────────

interface Salon {
  look: Look;
  red: string;
  gold: string;
  blue: string;
  green: string;
  pink: string;
  weed: string;
  steel: string;
  white: string;
}

const eyeAt = (p: Pen, x: number, y: number, r: number, side = 0) => {
  p.ball(p.look.pale, x, y, r);
  p.disc(p.look.ink, x + r * 0.28 * side, y + r * 0.1, r * 0.55);
  p.disc(p.look.pale, x + r * 0.28 * side - r * 0.16, y - r * 0.12, r * 0.18);
};
const grinAt = (p: Pen, x: number, y: number, r: number, w = 0.014) => p.arc(p.look.ink, w, x, y - r * 0.5, r, 0.2 * Math.PI, 0.8 * Math.PI);

type ShellPattern = 'stripes' | 'dots' | 'checks' | 'waves' | 'diamonds' | 'rings';
const SHELLS: readonly ShellPattern[] = ['stripes', 'dots', 'waves', 'diamonds', 'rings', 'checks'];

/** The crab without its claws. The middle of the shell is at (x, y). */
function crabBody(p: Pen, main: string, trim: string, pattern: ShellPattern, x: number, y: number, size: number, look: number, mood: 'smile' | 'worry' | 'laugh') {
  p.at(x, y, size, (c) => {
    const { ink, pale } = c.look;
    for (const side of [-1, 1]) for (const k of [0, 1, 2]) c.limb(lerpColor(main, ink, 0.2), [[side * (0.24 - k * 0.05), 0.08], [side * (0.44 - k * 0.09), 0.1 + k * 0.05], [side * (0.42 - k * 0.09), 0.33]], [0.032, 0.03, 0.016]);
    for (const side of [-1, 1]) {
      c.limb(main, [[side * 0.1, -0.12], [side * 0.11, -0.28]], [0.026, 0.024]);
      eyeAt(c, side * 0.11, -0.31, 0.062, look);
    }
    const shell = (g: Ctx) => {
      g.moveTo(-0.36, -0.03);
      g.bezierCurveTo(-0.3, -0.26, 0.3, -0.26, 0.36, -0.03);
      g.bezierCurveTo(0.34, 0.14, 0.2, 0.22, 0, 0.22);
      g.bezierCurveTo(-0.2, 0.22, -0.34, 0.14, -0.36, -0.03);
    };
    c.form(main, shell);
    c.clip(shell, () => {
      if (pattern === 'stripes') for (let k = -4; k < 5; k++) c.poly(trim, [[k * 0.1 - 0.02, -0.3], [k * 0.1 + 0.03, -0.3], [k * 0.115 + 0.03, 0.0], [k * 0.115 - 0.02, 0.0]], 0);
      else if (pattern === 'dots') for (const [dx, dy, r] of [[-0.24, -0.06, 0.036], [-0.13, -0.12, 0.04], [0, -0.08, 0.045], [0.13, -0.12, 0.04], [0.24, -0.06, 0.036], [-0.3, 0.02, 0.02], [0.3, 0.02, 0.02]]) c.disc(trim, dx, dy, r);
      else if (pattern === 'waves') for (const dy of [-0.13, -0.05]) c.curve(trim, 0.032, Array.from({ length: 13 }, (_, k): Dot => [-0.36 + k * 0.06, dy + (k % 2 ? 0.024 : -0.024)]));
      else if (pattern === 'diamonds') for (let k = -3; k < 4; k++) c.facet(trim, [k * 0.11, -0.15], [k * 0.11 + 0.045, -0.07], [k * 0.11, 0.01], [k * 0.11 - 0.045, -0.07]);
      else if (pattern === 'rings') for (const dx of [-0.2, 0, 0.2]) {
        c.disc(trim, dx, -0.07, 0.074);
        c.disc(main, dx, -0.07, 0.046);
        c.disc(trim, dx, -0.07, 0.02);
      } else for (let k = -4; k < 5; k++) for (const j of [0, 1, 2]) if ((k + j) % 2) c.flat(trim, k * 0.08 - 0.04, -0.2 + j * 0.07, 0.08, 0.07);
      c.disc(light(c.look, main, 0.35), 0, 0.17, 0.27, 0.11);
    });
    if (mood === 'laugh') c.form(deep(c.look, main, 0.7), (g) => {
      g.moveTo(-0.075, 0.08);
      g.lineTo(0.075, 0.08);
      g.quadraticCurveTo(0, 0.2, -0.075, 0.08);
    });
    else if (mood === 'worry') c.curve(ink, 0.018, [[-0.07, 0.135], [-0.035, 0.11], [0, 0.135], [0.035, 0.11], [0.07, 0.135]]);
    else grinAt(c, 0, 0.09, 0.075, 0.018);
    for (const side of [-1, 1]) c.disc(withAlpha(pale, 0.3), side * 0.15, 0.09, 0.03, 0.02);
  });
}

type Tool = 'scissors' | 'comb' | 'dryer' | 'mirror' | 'none';

/** An arm with a claw. `angle` is where the claw points to. */
function claw(p: Pen, { look, steel, gold, blue, white }: Salon, main: string, from: Dot, to: Dot, bend: number, angle: number, tool: Tool, size = 1) {
  const mid = polar(bend, Math.atan2(to[1] - from[1], to[0] - from[0]) + Math.PI / 2, ...between(from, to, 0.5));
  p.limb(main, [from, mid, to], [0.036, 0.032, 0.04]);
  p.at(...to, 0.2 * size, (c) => {
    if (tool === 'comb') {
      c.box(gold, 0.3, -0.75, 0.24, 1.5, 0.08);
      for (let k = 0; k < 8; k++) c.box(gold, 0.5, -0.72 + k * 0.19, 0.42, 0.095, 0.03, 0.03);
    } else if (tool === 'dryer') {
      c.box(blue, 0.24, -0.1, 0.26, 0.75, 0.1);
      c.form(blue, (g) => {
        g.moveTo(0.1, -0.5);
        g.quadraticCurveTo(0.5, -0.62, 1.1, -0.36);
        g.lineTo(1.1, 0.04);
        g.quadraticCurveTo(0.5, 0.3, 0.1, 0.14);
        g.closePath();
      });
      c.ball(gold, 0.42, -0.18, 0.16);
      for (const k of [-1, 0, 1]) c.curve(white, 0.075, [[1.28, -0.16 + k * 0.24], [1.5, -0.22 + k * 0.3], [1.75, -0.12 + k * 0.36], [2.0, -0.2 + k * 0.42]]);
    } else if (tool === 'mirror') {
      c.line(look.ink, 0.2, [0.3, 0], [0.7, 0]);
      c.line(gold, 0.12, [0.3, 0], [0.7, 0]);
      c.ball(gold, 1.1, 0, 0.46);
      c.ball(lerpColor(blue, look.pale, 0.6), 1.1, 0, 0.33);
      c.line(look.pale, 0.07, [1.0, -0.14], [1.2, 0.1]);
    }
    const long = tool === 'scissors' ? 1.35 : 0.8;
    const wide = tool === 'scissors' ? 0.3 : 0.2;
    for (const side of [-1, 1]) {
      c.form(main, (g) => {
        g.moveTo(-0.05, side * 0.34);
        g.bezierCurveTo(long * 0.35, side * (0.62 + wide), long * 0.8, side * (0.5 + wide), long, side * wide * (tool === 'scissors' ? 0.7 : 0.4));
        g.bezierCurveTo(long * 0.7, side * wide * 1.1, long * 0.45, side * 0.18, 0.18, 0);
        g.closePath();
      });
      // The cutting edge
      if (tool === 'scissors') c.form(steel, (g) => {
        g.moveTo(0.22, side * 0.02);
        g.bezierCurveTo(long * 0.45, side * 0.18, long * 0.7, side * wide * 1.1, long, side * wide * 0.7);
        g.lineTo(long * 0.8, side * wide * 0.36);
        g.bezierCurveTo(long * 0.6, side * wide * 0.4, long * 0.4, 0, 0.22, side * 0.02);
      }, 0.04);
    }
    c.ball(main, 0, 0, 0.36);
    c.ball(tool === 'scissors' ? gold : light(look, main, 0.4), 0.02, 0, 0.12);
  }, angle, false, p.rim / 0.2);
}

/** A chair made from a scallop, at x */
function shellChair(p: Pen, { look, gold }: Salon, tint: string, x: number) {
  p.box(gold, x - 0.03, -0.12, 0.06, 0.12);
  p.ball(gold, x, 0, 0.12, 0.03);
  p.form(tint, (c) => {
    c.moveTo(x - 0.06, -0.08);
    for (let k = 0; k <= 7; k++) {
      const [a, b] = [-Math.PI + 0.12 + (k / 8) * 2.9, -Math.PI + 0.12 + ((k + 1) / 8) * 2.9];
      if (k === 0) c.lineTo(...polar(0.27, a, x, -0.24));
      c.quadraticCurveTo(...polar(0.32, (a + b) / 2, x, -0.24), ...polar(0.27, b, x, -0.24));
    }
    c.lineTo(x + 0.06, -0.08);
    c.closePath();
  });
  for (let k = 1; k < 8; k++) p.line(deep(look, tint, 0.26), 0.012, [x + (k - 4) * 0.012, -0.1], polar(0.255, -Math.PI + 0.12 + (k / 8) * 2.9, x, -0.24));
}

function cape(p: Pen, tint: string, dots: string, x: number, y = -0.36) {
  const bell = (c: Ctx) => {
    c.moveTo(x - 0.05, y);
    c.bezierCurveTo(x - 0.1, y + 0.03, x - 0.2, -0.12, x - 0.2, -0.07);
    c.quadraticCurveTo(x, -0.02, x + 0.2, -0.07);
    c.bezierCurveTo(x + 0.2, -0.12, x + 0.1, y + 0.03, x + 0.05, y);
    c.closePath();
  };
  p.form(tint, bell);
  p.clip(bell, () => {
    for (let j = 0; j < 4; j++) for (let k = -3; k < 4; k++) p.disc(dots, x + k * 0.075 + (j % 2) * 0.037, -0.09 - j * 0.07, 0.013);
  });
}

/** Long weed that grows on a head: wavy bands from `at` */
function weedLock(p: Pen, color: string, x: number, y: number, long: number, angle: number, wide = 0.03) {
  const points: Dot[] = [];
  for (let k = 0; k <= 5; k++) points.push(polar(((k % 2) - 0.5) * wide * 1.3, angle + Math.PI / 2, ...polar((long * k) / 5, angle, x, y)));
  p.limb(color, points, [wide, wide * 0.9, wide * 0.8, wide * 0.7, wide * 0.55, wide * 0.25]);
}

type Guest = (p: Pen, salon: Salon) => void;
/** The heads of the guests. The neck is at (0, 0), the head about 0.32 wide. */
const fishGuest: Guest = (p, { look, gold, red, weed, green }) => {
  for (const [k, a] of [-2.7, -2.35, -2.0, -1.65, -1.3, -0.95].entries()) weedLock(p, k % 2 ? green : weed, 0, -0.18, 0.32, a, 0.032);
  p.poly(red, [[-0.12, -0.12], [-0.25, -0.2], [-0.23, -0.02]]);
  p.ball(gold, 0, -0.12, 0.17, 0.145);
  for (const x of [-0.08, -0.01]) p.arc(deep(look, gold, 0.3), 0.012, x - 0.02, -0.12, 0.07, -0.8, 0.8);
  eyeAt(p, 0.075, -0.15, 0.036, 1);
  p.form(red, (c) => c.ellipse(0.155, -0.09, 0.034, 0.03, 0, 0, TAU));
  for (const [k, x] of [-0.12, -0.04, 0.04].entries()) p.ball(k % 2 ? green : weed, x, -0.255, 0.05, 0.036);
};
const turtleGuest: Guest = (p, { look, green, red, pink }) => {
  // Coral curls
  p.form(red, (c) => {
    for (const [x, y, r] of [[-0.14, -0.2, 0.08], [-0.1, -0.31, 0.085], [0.01, -0.36, 0.09], [0.12, -0.3, 0.085], [0.15, -0.19, 0.075], [0, -0.24, 0.12]]) {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    }
  });
  for (const [x, y] of [[-0.12, -0.27], [0.0, -0.35], [0.11, -0.28]]) p.curve(deep(look, red, 0.3), 0.012, curl(x, y, 0.045, 0.6, 1, 1.4));
  p.box(green, -0.055, -0.08, 0.11, 0.1, 0.03);
  p.ball(green, 0, -0.14, 0.135, 0.12);
  for (const side of [-1, 1]) {
    p.disc(look.ink, side * 0.055, -0.15, 0.017, 0.021);
    p.disc(pink, side * 0.09, -0.11, 0.022, 0.016);
  }
  grinAt(p, 0, -0.1, 0.04);
};
const urchinGuest: Guest = (p, { look, blue, pink }) => {
  const dark = lerpColor(blue, look.ink, 0.35);
  p.form(dark, (c) => {
    for (let k = 0; k < 26; k++) {
      const a = -Math.PI / 2 + ((k - 12.5) / 26) * 5.4;
      const cut = k > 15;
      c.lineTo(...polar(0.14, a - 0.09, 0, -0.17));
      c.lineTo(...polar(cut ? 0.2 : 0.36, a, 0, -0.17));
    }
    c.closePath();
  });
  p.ball(blue, 0, -0.16, 0.14, 0.13);
  for (const side of [-1, 1]) {
    eyeAt(p, side * 0.055, -0.17, 0.034, 0.6);
    p.disc(pink, side * 0.095, -0.12, 0.022, 0.016);
  }
  grinAt(p, 0, -0.1, 0.038);
};
const walrusGuest: Guest = (p, { look, pink, weed, green, white }) => {
  const skin = lerpColor(pink, look.ink, 0.22);
  p.ball(skin, 0, -0.16, 0.18, 0.17);
  // A beard down to the floor
  for (const [k, x] of [-0.13, 0.13, -0.08, 0.08, -0.03, 0.03].entries()) weedLock(p, k % 2 ? green : weed, x, -0.09, 0.32 + (k % 3) * 0.03, Math.PI / 2 - x * 1.2, 0.036);
  for (const side of [-1, 1]) {
    p.disc(look.ink, side * 0.07, -0.21, 0.017, 0.021);
    p.poly(white, [[side * 0.03, -0.09], [side * 0.07, -0.09], [side * 0.055, 0.05]]);
  }
  for (const side of [-1, 1]) p.ball(light(look, skin, 0.4), side * 0.055, -0.115, 0.066, 0.05);
  p.ball(look.ink, 0, -0.155, 0.03, 0.02, 0, 0);
  for (const x of [-0.06, 0, 0.06]) weedLock(p, weed, x, -0.31, 0.1, -Math.PI / 2 + x * 5, 0.022);
};
const sealGuest: Guest = (p, { look, white, steel }) => {
  const skin = lerpColor(steel, look.ink, 0.3);
  p.ball(skin, 0, -0.17, 0.165, 0.175);
  for (const side of [-1, 1]) {
    p.curve(look.ink, 0.014, [[side * 0.05, -0.2], [side * 0.075, -0.19], [side * 0.1, -0.2]]);
    p.line(white, 0.022, [side * 0.045, -0.26], [side * 0.1, -0.25]);
    p.limb(white, [[side * 0.02, -0.105], [side * 0.14, -0.08], [side * 0.26, -0.13], [side * 0.29, -0.21]], [0.042, 0.052, 0.034, 0.012]);
  }
  p.ball(look.ink, 0, -0.14, 0.036, 0.026, 0, 0);
};
const otterGuest: Guest = (p, { look, gold, pink, weed, red }) => {
  const fur = lerpColor(gold, look.ink, 0.42);
  // A fan of coral stands up like a comb
  p.form(pink, (c) => {
    c.moveTo(-0.05, -0.24);
    for (let k = 0; k <= 6; k++) {
      const a = -2.5 + k * 0.31;
      c.lineTo(...polar(0.33, a, 0, -0.18));
      c.lineTo(...polar(0.25, a + 0.155, 0, -0.18));
    }
    c.lineTo(0.05, -0.24);
    c.closePath();
  });
  for (const side of [-1, 1]) p.ball(fur, side * 0.13, -0.26, 0.036);
  p.ball(fur, 0, -0.16, 0.16, 0.145);
  p.disc(light(look, fur, 0.6), 0, -0.11, 0.095, 0.075);
  for (const side of [-1, 1]) p.disc(look.ink, side * 0.06, -0.19, 0.017, 0.02);
  p.ball(look.ink, 0, -0.145, 0.028, 0.02, 0, 0);
  p.form(red, (c) => {
    c.moveTo(-0.035, -0.1);
    c.lineTo(0.035, -0.1);
    c.quadraticCurveTo(0, -0.045, -0.035, -0.1);
  }, 0.006);
  p.ball(weed, 0, -0.29, 0.03, 0.022);
};

/** A mop. Nobody dares to say it. */
function mopGuest(p: Pen, { look, white, gold }: Salon) {
  p.line(look.ink, 0.056, [0.015, -0.3], [0.06, -0.72]);
  p.line(gold, 0.034, [0.015, -0.3], [0.06, -0.72]);
  p.box(gold, -0.07, -0.33, 0.16, 0.06, 0.02);
  for (let k = 0; k < 11; k++) {
    const x = (k - 5) / 5;
    p.limb(k % 2 ? white : lerpColor(white, look.ink, 0.16), [[x * 0.07, -0.28], [x * 0.17, -0.16], [x * 0.2 + (k % 2 ? 0.012 : -0.012), 0.0], [x * 0.21, 0.09 + (k % 3) * 0.02]], [0.021, 0.025, 0.023, 0.016]);
  }
}

function octopusGuest(p: Pen, { look, pink, red, gold, green, weed }: Salon, x: number) {
  // Pays eight times
  const hands: readonly Dot[] = [[-0.36, -0.44], [-0.42, -0.26], [-0.36, -0.08], [-0.18, -0.02], [0.14, -0.02], [0.3, -0.1], [0.36, -0.26], [0.32, -0.42]];
  for (const [k, [hx, hy]] of hands.entries()) {
    const side = hx < 0 ? -1 : 1;
    p.limb(k % 2 ? pink : lerpColor(pink, look.ink, 0.14), [[x + side * 0.05, -0.32], [x + hx * 0.6, hy * 0.6 - 0.08], [x + hx, hy]], [0.05, 0.04, 0.026]);
    p.ball(gold, x + hx * 1.08, hy - 0.035, 0.042);
    p.arc(deep(look, gold, 0.4), 0.009, x + hx * 1.08, hy - 0.035, 0.024, 0, TAU);
  }
  for (const [k, a] of [-2.6, -2.2, -1.8, -1.35, -0.95, -0.55].entries()) weedLock(p, k % 2 ? green : weed, x, -0.6, 0.3, a, 0.03);
  p.form(pink, (c) => {
    c.moveTo(x - 0.13, -0.3);
    c.bezierCurveTo(x - 0.26, -0.56, x - 0.18, -0.76, x, -0.76);
    c.bezierCurveTo(x + 0.18, -0.76, x + 0.26, -0.56, x + 0.13, -0.3);
    c.closePath();
  });
  for (const [dx, dy] of [[-0.11, -0.6], [-0.03, -0.68], [0.09, -0.64]]) p.disc(lerpColor(pink, red, 0.6), x + dx, dy, 0.02);
  for (const side of [-1, 1]) eyeAt(p, x + side * 0.065, -0.5, 0.04, 0.5);
  grinAt(p, x, -0.41, 0.045);
}

/** A striped pole with a gold ball */
function barberPole(p: Pen, { look, red, blue, gold }: Salon, x: number, y: number, tall: number) {
  const [w, top] = [0.085, y - tall];
  p.box(look.pale, x - w / 2, top, w, tall, 0.01);
  p.clip((c) => c.rect(x - w / 2, top, w, tall), () => {
    for (let k = -1; k * 0.1 < tall + 0.1; k++) p.poly(k % 2 ? blue : red, [[x - w / 2, top + k * 0.1 + 0.05], [x + w / 2, top + k * 0.1], [x + w / 2, top + k * 0.1 + 0.045], [x - w / 2, top + k * 0.1 + 0.095]], 0);
  });
  p.form(look.pale, (c) => c.rect(x - w / 2, top, 0, 0), 0);
  p.box(gold, x - w * 0.7, top - 0.03, w * 1.4, 0.045, 0.01);
  p.box(gold, x - w * 0.7, y - 0.03, w * 1.4, 0.045, 0.01);
  p.ball(gold, x, top - 0.07, 0.05);
}

/** A mirror in a frame of shells */
function shellMirror(p: Pen, { look, blue, gold }: Salon, tint: string, x: number, y: number) {
  p.box(gold, x - 0.018, y, 0.036, -y);
  for (const side of [-1, 1]) p.limb(gold, [[x, -0.1], [x + side * 0.07, 0.005]], [0.018, 0.016]);
  p.form(tint, (c) => {
    for (let k = 0; k < 12; k++) {
      const [sx, sy] = [x + Math.cos((k / 12) * TAU) * 0.145, y + Math.sin((k / 12) * TAU) * 0.2];
      c.moveTo(sx + 0.05, sy);
      c.arc(sx, sy, 0.05, 0, TAU);
    }
  });
  p.ball(lerpColor(blue, look.pale, 0.66), x, y, 0.135, 0.19);
  p.line(look.pale, 0.022, [x - 0.06, y + 0.02], [x + 0.03, y - 0.1]);
  p.line(look.pale, 0.014, [x - 0.03, y + 0.07], [x + 0.06, y - 0.05]);
}

// scheme-mode: semantic
export const crabClawBarbers: PatternGenerator = {
  name: 'crab-claw-barbers',
  displayName: 'Crab Claw Barbers',
  description:
    'The crabs have opened a hair salon on the beach. One of them cuts two at once, the sea urchin wants it a little shorter, the octopus pays eight times, a mop has come in and nobody dares to say it, and the old seal wants only his moustache done.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const crabSize = getParam(options, paramDefs, 'crabSize');
    const customers = getParam(options, paramDefs, 'customers');
    const beachSalon = getParam(options, paramDefs, 'beachSalon');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.45, 126, 0.0105);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, first, firstShell, wave] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    const [wide, high] = [1.36, 1.14];
    const [offX, offY] = [(slideX - 0.5) * wide, 0.5 + (slideY - 0.5) * 0.4];
    const reach = halfX + 0.1;
    const grey = (level: number) => lerpColor(ink, pale, level);
    const tone = (at: number, level: number, flat: number) => (single ? grey(flat) : near(look, at, level));
    const salon: Salon = {
      look,
      red: tone(6, 0.52, 0.4),
      gold: tone(44, 0.72, 0.8),
      blue: tone(212, 0.44, 0.34),
      green: tone(135, 0.44, 0.3),
      pink: tone(338, 0.68, 0.72),
      weed: single ? grey(0.5) : lerpColor(near(look, 100, 0.5), near(look, 50, 0.5), 0.25),
      steel: grey(0.8),
      white: pale,
    };
    const sand = single ? grey(night ? 0.2 : 0.92) : lerpColor(toned(look, near(look, 40, 0.8), night ? 0.28 : 0.84), night ? ink : pale, night ? 0.12 : 0.24);
    const sandLine = lerpColor(sand, single ? ink : near(look, 30, 0.44), night ? 0.36 : 0.26);
    const sea = single ? grey(night ? 0.34 : 0.66) : toned(look, near(look, 200, 0.5), night ? 0.36 : 0.6);
    const shells = colors.map((color) => toned(look, color, night ? 0.54 : 0.5));

    for (let row = Math.floor((-halfY - offY) / high) - 1; row <= Math.ceil((halfY - offY) / high) + 1; row++) {
      const base = offY + row * high;
      if (base - high - 0.2 > halfY || base + 0.4 < -halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / wide - 0.7), Math.ceil((halfX - shift) / wide + 0.7)];
      const shore = (x: number, more: number) => base - 0.5 + more + Math.sin((x - shift) * TAU / wide * 2 + wave * TAU) * 0.03;

      // The sea behind, with waves, and the sand in front of it
      pen.flat(sea, -reach, base - high + 0.12, reach * 2, high * 0.62);
      for (const [j, y] of [base - high + 0.14, base - high + 0.27, base - high + 0.4].entries()) {
        const step = wide / 8;
        const start = Math.floor((-reach - shift) / step) - 1;
        pen.form(lerpColor(sea, j % 2 ? pale : ink, j % 2 ? 0.26 : 0.12), (c) => {
          c.moveTo(-reach, y + 0.2);
          for (let i = start; i * step + shift < reach + step; i++) {
            const x = shift + (i + (j % 2) * 0.5) * step;
            c.quadraticCurveTo(x + step * 0.42, y - 0.045, x + step * 0.5, y);
            c.quadraticCurveTo(x + step * 0.6, y + 0.045, x + step, y + 0.022);
          }
          c.lineTo(reach, y + 0.24);
          c.closePath();
        }, 0.008);
      }
      const beach = (more: number) => (c: Ctx) => {
        for (let x = -reach; x <= reach + 0.05; x += 0.05) c.lineTo(x, shore(x, more));
        c.lineTo(reach + 0.05, base + 0.3);
        c.lineTo(-reach, base + 0.3);
        c.closePath();
      };
      pen.form(pale, beach(-0.035), 0.008);
      pen.form(sand, beach(0.015), 0);
      for (let i = Math.floor((-reach - shift) / (wide / 5)); i * (wide / 5) + shift < reach; i++) for (const j of [0, 1, 2]) {
        const [x, y] = [shift + (i + (j % 2) * 0.5) * (wide / 5), base - 0.34 + j * 0.19];
        pen.curve(sandLine, 0.012, [[x, y], [x + 0.045, y - 0.018], [x + 0.09, y], [x + 0.135, y - 0.018]]);
      }

      for (let col = from; col <= to; col++) {
        const x0 = shift + col * wide;
        const own = rolls(cellAt(row, col), 10);
        // Towels
        if (own[0] < beachSalon) {
          const [a, b] = [pick([salon.red, salon.blue, salon.gold, salon.pink], own[1]), pale];
          const [tx, ty, w] = [x0 - 0.5, base + 0.06, 0.4];
          for (let k = 0; k < 6; k++) pen.poly(k % 2 ? b : a, [[tx + (k * w) / 6 + 0.06, ty - 0.02], [tx + ((k + 1) * w) / 6 + 0.06, ty - 0.02], [tx + ((k + 1) * w) / 6, ty + 0.13], [tx + (k * w) / 6, ty + 0.13]], 0.008);
        }
        if (own[2] < beachSalon) barberPole(pen, salon, x0 - wide / 2 + 0.03, base - 0.12, 0.66);
      }
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 1), 10);
        const crowd = rolls(guestAt(row, col), 6);
        const x0 = shift + col * wide;
        const scene = wrap(col + row * 3 + Math.floor(first * 7), 7);
        const main = shells[wrap(col + row * 2 + Math.floor(firstShell * 5), shells.length)];
        const trim = distinct(main, [pick([pale, salon.gold, salon.pink], own[1]), pale, ink], 110);
        const pattern = SHELLS[wrap(col * 5 + row + Math.floor(firstShell * 6), 6)];
        const tint = distinct(main, [pick([salon.pink, salon.blue, salon.gold], own[2]), salon.pink, salon.blue, pale], 90);
        const sheet = distinct(tint, [pick([pale, salon.blue, salon.red], own[3]), pale, salon.blue], 90);
        const dots = distinct(sheet, [salon.red, pale, ink], 90);
        const has = (k: number) => crowd[k] < customers;
        pen.at(x0, base, 1, (p) => {
          const s = crabSize;
          if (scene === 0) {
            // Two at once
            crabBody(p, main, trim, pattern, 0, -0.42, s * 1.08, 0, 'laugh');
            for (const side of [-1, 1]) {
              shellChair(p, salon, tint, side * 0.42);
              if (has(side + 1)) {
                cape(p, sheet, dots, side * 0.42);
                p.at(side * 0.42, -0.35, 0.92, (q) => (side < 0 ? fishGuest : turtleGuest)(q, salon));
              }
              claw(p, salon, main, [side * 0.27 * s, -0.5], [side * 0.2, -0.86], side * -0.08, side < 0 ? Math.PI - 0.5 : 0.5, 'scissors', s);
            }
            return;
          }
          if (scene === 6) {
            // They wait on a towel, with a small crab that sweeps the hair
            const line = ([otterGuest, turtleGuest, fishGuest] as const);
            for (const [k, x] of [-0.42, -0.08, 0.26].entries()) {
              p.at(x, -0.02, 1, (q) => {
                shellChair(q, salon, [tint, salon.gold, tint][k], 0);
                if (!has(k)) return;
                q.form([salon.blue, salon.red, salon.green][k], (c) => {
                  c.moveTo(-0.06, -0.36);
                  c.bezierCurveTo(-0.17, -0.3, -0.17, -0.12, -0.13, -0.07);
                  c.lineTo(0.13, -0.07);
                  c.bezierCurveTo(0.17, -0.12, 0.17, -0.3, 0.06, -0.36);
                });
                q.at(0, -0.33, 0.9, (g) => line[k](g, salon));
                if (k === 1) q.poly(pale, [[-0.16, -0.26], [0, -0.23], [0.16, -0.26], [0.16, -0.1], [0, -0.07], [-0.16, -0.1]]);
                if (k === 1) for (const y of [-0.2, -0.15]) for (const side of [-1, 1]) q.line(salon.blue, 0.012, [side * 0.03, y], [side * 0.13, y - 0.02]);
              });
            }
            crabBody(p, main, trim, pattern, 0.56, -0.14, s * 0.5, -1, 'smile');
            claw(p, salon, main, [0.45, -0.17], [0.42, -0.3], 0.02, -1.6, 'none', 0.6);
            return;
          }
          const mood = scene === 3 ? 'worry' : own[4] < 0.5 ? 'smile' : 'laugh';
          const [cx, gx] = [0.27, -0.24];
          shellMirror(p, salon, distinct(tint, [salon.gold, salon.red, pale], 80), -0.56, -0.56);
          crabBody(p, main, trim, pattern, cx, -0.4, s * 1.06, -0.8, mood);
          if (scene === 2) {
            shellChair(p, salon, tint, gx + 0.02);
            if (has(0)) octopusGuest(p, salon, gx + 0.02);
            claw(p, salon, main, [cx - 0.26 * s, -0.46], [0.22, -0.72], 0.05, Math.PI - 0.05, 'dryer', s * 0.95);
            claw(p, salon, main, [cx + 0.28 * s, -0.46], [cx + 0.27, -0.8], -0.08, -1.5, 'comb', s * 0.9);
            return;
          }
          shellChair(p, salon, tint, gx);
          if (scene === 3) {
            if (has(0)) p.at(gx, -0.3, 1, (q) => mopGuest(q, salon));
            claw(p, salon, main, [cx - 0.26 * s, -0.46], [0.09, -0.62], 0.05, Math.PI + 0.1, 'comb', s * 0.9);
            claw(p, salon, main, [cx + 0.28 * s, -0.46], [cx + 0.29, -0.76], -0.08, -1.6, 'scissors', s);
            // Drops of sweat
            for (const [x, y] of [[cx - 0.22, -0.86], [cx + 0.04, -0.94]]) p.form(lerpColor(salon.blue, pale, 0.5), (c) => {
              c.moveTo(x, y - 0.045);
              c.quadraticCurveTo(x + 0.04, y + 0.02, x, y + 0.025);
              c.quadraticCurveTo(x - 0.04, y + 0.02, x, y - 0.045);
            }, 0.008);
            return;
          }
          const guest = scene === 1 ? urchinGuest : scene === 4 ? sealGuest : walrusGuest;
          if (has(0)) {
            cape(p, sheet, dots, gx);
            p.at(gx, -0.35, 1.06, (q) => guest(q, salon));
          }
          if (scene === 4) {
            claw(p, salon, main, [cx - 0.26 * s, -0.42], [0.15, -0.5], 0.03, Math.PI - 0.05, 'scissors', s * 0.86);
            claw(p, salon, main, [cx + 0.28 * s, -0.46], [cx + 0.26, -0.78], -0.08, -1.7, 'mirror', s);
          } else {
            claw(p, salon, main, [cx - 0.26 * s, -0.48], [0.1, -0.78], 0.06, Math.PI - (scene === 1 ? 0.25 : 0.5), 'scissors', s * 0.95);
            claw(p, salon, main, [cx + 0.28 * s, -0.46], [cx + 0.27, -0.78], -0.08, -1.5, scene === 1 ? 'mirror' : 'comb', s * 0.9);
          }
          // What was cut off
          if (has(0)) for (let k = 0; k < 6; k++) {
            const [x, y, a] = [gx - 0.24 + k * 0.1, 0.045 + (k % 3) * 0.03, k * 1.3];
            if (scene === 1) p.line(lerpColor(salon.blue, ink, 0.3), 0.018, [x, y], polar(0.075, a, x, y));
            else p.curve(scene === 4 ? pale : salon.weed, 0.02, curl(x, y, 0.028, a, 1, 0.8));
          }
        });
        // A small helper in front
        if (own[7] < beachSalon * 0.8 && scene !== 6) {
          const [hx, hy] = [x0 + 0.46, base + 0.12];
          const mate = shells[wrap(col + row * 2 + Math.floor(firstShell * 5) + 1, shells.length)];
          crabBody(pen, mate, pale, SHELLS[wrap(col + 2, 6)], hx, hy - 0.09, 0.34, own[8] < 0.5 ? -1 : 1, 'smile');
          for (const side of [-1, 1]) claw(pen, salon, mate, [hx + side * 0.09, hy - 0.11], [hx + side * 0.17, hy - 0.2], side * -0.02, -Math.PI / 2 + side * 0.3, 'none', 0.42);
        }
      }
    }
    ctx.restore();
  },
};
