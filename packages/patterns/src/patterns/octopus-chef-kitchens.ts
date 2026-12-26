import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chefSize', label: 'Chef Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'armReach', label: 'Arm Reach', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'kitchen', label: 'Kitchen (tidy to crowded)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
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

// ── The kitchen ─────────

interface Kitchen {
  look: Look;
  line: string;
  copper: string;
  steel: string;
  wood: string;
  green: string;
  red: string;
  gold: string;
  cream: string;
  /** Clothes and enamel, never empty */
  paints: string[];
  steam: string;
}

/** Keeps a colour of the palette as it is, unless it is very dark or very pale */
function vivid(look: Look, color: string): string {
  const level = Math.log(lightness(color) / lightness(look.ink)) / Math.max(0.05, Math.log(lightness(look.pale) / lightness(look.ink)));
  return level < 0.34 ? toned(look, color, 0.36) : level > 0.76 ? toned(look, color, 0.7) : color;
}

const steamCurl = (pen: Pen, color: string, x: number, y: number, size: number, count = 3) => {
  for (let i = 0; i < count; i++) {
    const sx = x + (i - (count - 1) / 2) * 0.09 * size;
    const lift = i % 2 ? 0.04 : 0;
    pen.curve(color, 0.022 * size, [[sx, y - lift], [sx + 0.035 * size, y - (0.07 * size) - lift], [sx - 0.03 * size, y - 0.15 * size - lift], [sx + 0.02 * size, y - 0.23 * size - lift]]);
  }
};

/** A pot that stands on y = 0, seen a little from above */
function pot(pen: Pen, k: Kitchen, color: string, w: number, h: number, broth: string, full = true) {
  for (const s of [-1, 1]) pen.stroke(k.line, 0.04, (c) => c.ellipse(s * w * 0.55, -h * 0.72, w * 0.12, h * 0.13, 0, 0, TAU));
  for (const s of [-1, 1]) pen.stroke(deep(k.look, color, 0.25), 0.018, (c) => c.ellipse(s * w * 0.55, -h * 0.72, w * 0.12, h * 0.13, 0, 0, TAU));
  pen.form(color, (c) => {
    c.moveTo(-w / 2, -h);
    c.lineTo(-w * 0.47, -h * 0.12);
    c.quadraticCurveTo(-w * 0.45, 0.02, -w * 0.3, 0.03);
    c.lineTo(w * 0.3, 0.03);
    c.quadraticCurveTo(w * 0.45, 0.02, w * 0.47, -h * 0.12);
    c.lineTo(w / 2, -h);
    c.closePath();
  });
  pen.flat(light(k.look, color, 0.45), -w * 0.4, -h * 0.82, w * 0.09, h * 0.66, 0.03);
  pen.flat(deep(k.look, color, 0.2), w * 0.3, -h * 0.86, w * 0.13, h * 0.76, 0.03);
  pen.ball(light(k.look, color, 0.2), 0, -h, w / 2, w * 0.13);
  pen.ball(full ? broth : deep(k.look, color, 0.5), 0, -h + 0.006, w * 0.43, w * 0.095, 0, 0.008);
}

function bowl(pen: Pen, k: Kitchen, color: string, w: number, h: number, inside: string) {
  pen.form(color, (c) => {
    c.moveTo(-w / 2, -h);
    c.bezierCurveTo(-w * 0.46, -h * 0.2, -w * 0.26, 0, -w * 0.18, 0);
    c.lineTo(w * 0.18, 0);
    c.bezierCurveTo(w * 0.26, 0, w * 0.46, -h * 0.2, w / 2, -h);
    c.closePath();
  });
  pen.stroke(k.cream, 0.018, (c) => {
    c.moveTo(-w * 0.45, -h * 0.68);
    c.quadraticCurveTo(0, -h * 0.5, w * 0.45, -h * 0.68);
  });
  pen.ball(light(k.look, color, 0.3), 0, -h, w / 2, w * 0.12);
  pen.ball(inside, 0, -h + 0.004, w * 0.43, w * 0.085, 0, 0.007);
}

function carrot(pen: Pen, k: Kitchen, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    for (const a of [-0.5, 0, 0.5]) p.limb(k.green, [[-0.1, 0], [-0.24, a * 0.16]], [0.018, 0.03], 0.012);
    p.form(lerpColor(k.red, k.gold, 0.45), (c) => {
      c.moveTo(-0.12, -0.055);
      c.quadraticCurveTo(0.08, -0.06, 0.24, 0);
      c.quadraticCurveTo(0.08, 0.06, -0.12, 0.055);
      c.quadraticCurveTo(-0.16, 0, -0.12, -0.055);
    }, 0.014);
    for (const a of [-0.05, 0.03, 0.1]) p.line(deep(k.look, k.red, 0.3), 0.009, [a, -0.04], [a + 0.01, -0.008]);
  }, turn);
}

function egg(pen: Pen, k: Kitchen, x: number, y: number, size: number, tilt = 0) {
  pen.at(x, y, size, (p) => {
    p.blob(k.look.pale, [[-0.17, 0.0], [-0.12, -0.055], [-0.02, -0.045], [0.08, -0.065], [0.18, -0.01], [0.12, 0.05], [0.02, 0.04], [-0.08, 0.06]], 0.014);
    p.ball(k.gold, 0.01, -0.012, 0.062, 0.042, 0, 0.01);
    p.disc(light(k.look, k.gold, 0.7), -0.012, -0.026, 0.017, 0.01);
  }, tilt);
}

function biscuit(pen: Pen, k: Kitchen, x: number, y: number, r: number, kind = 0) {
  const dough = lerpColor(k.gold, k.wood, 0.4);
  if (kind % 2) pen.form(dough, (c) => {
    for (let i = 0; i < 10; i++) c.lineTo(...polar(i % 2 ? r * 0.62 : r * 1.12, (i / 10) * TAU - 0.3, x, y));
    c.closePath();
  }, 0.01);
  else pen.ball(dough, x, y, r, r, 0, 0.01);
  for (let i = 0; i < 4; i++) pen.disc(deep(k.look, k.wood, 0.5), ...polar(r * 0.45, i * 1.6 + kind, x, y), r * 0.16);
}

// ── What an arm does. The pen stands at the tip; `turn` undoes nothing, things hang straight down. ─────────

type Job = 'stir' | 'pour' | 'salt' | 'wave' | 'flip' | 'chop' | 'taste' | 'tin' | 'whisk' | 'roll' | 'grate' | 'bell' | 'lid' | 'book' | 'lemon' | 'dough' | 'glass' | 'plate' | 'pepper' | 'ladle';

interface Tool {
  /** Lies below the arm */
  under?: (pen: Pen, k: Kitchen, paint: string) => void;
  over?: (pen: Pen, k: Kitchen, paint: string) => void;
  /** Direction of the handle where the tip winds round it; without it there is no winding */
  grip?: number;
}

const spoon = (p: Pen, color: string, [x0, y0]: Dot, [x1, y1]: Dot, r: number) => {
  p.limb(color, [[x0, y0], [x1, y1]], [0.02, 0.016], 0.014);
  p.at(x1, y1, 1, (head) => head.ball(color, r * 0.8, 0, r * 1.25, r * 0.8, 0, 0.014), Math.atan2(y1 - y0, x1 - x0));
};

const TOOLS: Record<Job, Tool> = {
  stir: { over: (p, k) => p.limb(k.wood, [[0.05, -0.24], [-0.04, 0.34]], [0.024, 0.022], 0.014), grip: 1.72 },
  ladle: {
    over: (p, k) => {
      p.limb(k.steel, [[0.02, -0.2], [0.0, 0.22]], [0.016, 0.016], 0.014);
      p.form(k.steel, (c) => {
        c.moveTo(-0.1, 0.2);
        c.quadraticCurveTo(-0.08, 0.32, 0.01, 0.32);
        c.quadraticCurveTo(0.1, 0.32, 0.12, 0.2);
        c.closePath();
      }, 0.014);
      p.form(k.red, (c) => {
        c.moveTo(-0.075, 0.28);
        c.quadraticCurveTo(-0.13, 0.42, -0.07, 0.5);
        c.quadraticCurveTo(-0.03, 0.4, -0.02, 0.3);
      }, 0.01);
    },
    grip: 1.6,
  },
  pour: {
    over: (p, k, paint) => {
      p.form(lerpColor(k.look.pale, near(k.look, 210, 0.7), 0.4), (c) => {
        c.moveTo(-0.24, -0.02);
        c.bezierCurveTo(-0.34, 0.06, -0.33, 0.28, -0.35, 0.62);
        c.lineTo(-0.29, 0.62);
        c.bezierCurveTo(-0.27, 0.3, -0.27, 0.14, -0.17, 0.05);
        c.closePath();
      }, 0.011);
      p.at(-0.03, 0, 1, (jug) => {
        jug.stroke(k.line, 0.052, (c) => c.arc(0.1, 0.02, 0.1, -1.2, 1.4));
        jug.stroke(paint, 0.028, (c) => c.arc(0.1, 0.02, 0.1, -1.2, 1.4));
        jug.form(paint, (c) => {
          c.moveTo(-0.1, -0.17);
          c.lineTo(-0.18, -0.2);
          c.quadraticCurveTo(-0.13, -0.09, -0.12, -0.02);
          c.bezierCurveTo(-0.16, 0.12, -0.1, 0.19, -0.02, 0.19);
          c.bezierCurveTo(0.09, 0.19, 0.14, 0.1, 0.09, -0.03);
          c.quadraticCurveTo(0.07, -0.1, 0.1, -0.17);
          c.closePath();
        });
        for (let i = 0; i < 5; i++) jug.disc(k.cream, ...polar(0.055, (i / 5) * TAU, -0.01, 0.07), 0.026);
        jug.disc(k.gold, -0.01, 0.07, 0.026);
      }, -0.95);
    },
    grip: 0.4,
  },
  salt: {
    over: (p, k) => {
      p.at(0, 0, 1, (s) => {
        s.box(k.look.pale, -0.065, -0.08, 0.13, 0.17, 0.03);
        s.form(k.steel, (c) => {
          c.moveTo(-0.07, 0.08);
          c.bezierCurveTo(-0.07, 0.17, 0.07, 0.17, 0.07, 0.08);
          c.closePath();
        });
        for (const x of [-0.03, 0, 0.03]) s.disc(k.line, x, 0.115, 0.009);
        s.flat(k.red, -0.065, -0.03, 0.13, 0.05);
      }, 0.5);
      for (let i = 0; i < 16; i++) p.disc(k.look.night ? k.look.pale : k.line, -0.09 - ((i * 37) % 11) * 0.008 - i * 0.003, 0.16 + i * 0.026, 0.0085);
    },
    grip: 0.5,
  },
  pepper: {
    over: (p, k, paint) => {
      p.at(0, 0, 1, (s) => {
        s.blob(paint, [[-0.055, -0.13], [0.055, -0.13], [0.032, 0.0], [0.07, 0.14], [0.06, 0.2], [-0.06, 0.2], [-0.07, 0.14], [-0.032, 0.0]]);
        s.ball(paint, 0, -0.18, 0.055, 0.05);
        s.ball(k.gold, 0, -0.24, 0.02, 0.02, 0, 0.012);
        s.flat(k.cream, -0.06, 0.13, 0.12, 0.022);
      }, 0.35);
      for (let i = 0; i < 14; i++) p.disc(k.line, -0.09 - ((i * 53) % 9) * 0.011, 0.23 + i * 0.024, 0.01);
    },
    grip: 0.35,
  },
  wave: {},
  flip: {
    under: (p, k) => {
      p.limb(k.line, [[-0.06, 0.02], [0.2, 0]], [0.026, 0.03], 0.012);
      p.at(0.44, 0.0, 1, (pan) => {
        pan.form(k.look.night ? lerpColor(k.line, k.look.pale, 0.35) : lerpColor(k.line, k.look.pale, 0.16), (c) => {
          c.moveTo(-0.27, -0.04);
          c.quadraticCurveTo(-0.23, 0.075, -0.16, 0.075);
          c.lineTo(0.16, 0.075);
          c.quadraticCurveTo(0.23, 0.075, 0.27, -0.04);
          c.closePath();
        });
        pan.ball(lerpColor(k.line, k.look.pale, 0.32), 0, -0.04, 0.27, 0.06);
      });
    },
    over: (p, k) => {
      for (const [x, s] of [[0.3, -1], [0.58, 1]]) p.curve(withAlpha(k.steam, 0.9), 0.014, [[x, -0.1], [x + s * 0.035, -0.18], [x + s * 0.02, -0.27]]);
      egg(p, k, 0.45, -0.42, 1.25, -0.35);
    },
    grip: 0,
  },
  chop: {
    over: (p, k) => {
      p.form(k.steel, (c) => {
        c.moveTo(0.03, 0.0);
        c.lineTo(0.36, 0.02);
        c.quadraticCurveTo(0.33, 0.15, 0.22, 0.16);
        c.lineTo(0.03, 0.13);
        c.closePath();
      }, 0.014);
      p.line(k.look.pale, 0.012, [0.06, 0.115], [0.21, 0.135]);
      p.limb(k.wood, [[-0.14, 0.02], [0.04, 0.03]], [0.03, 0.028], 0.014);
    },
    grip: 0.05,
  },
  taste: { over: (p, k) => spoon(p, k.steel, [0.08, 0.03], [-0.19, -0.05], 0.034), grip: 0.3 },
  tin: {},
  whisk: {
    over: (p, k) => {
      p.limb(k.wood, [[0.04, -0.2], [0, 0.04]], [0.024, 0.026], 0.014);
      p.at(0, 0.18, 1, (w) => {
        for (const r of [0.085, 0.05, 0.015]) w.stroke(k.line, 0.02, (c) => c.ellipse(0, 0, r, 0.15, 0, 0, TAU));
        for (const r of [0.085, 0.05, 0.015]) w.stroke(k.steel, 0.01, (c) => c.ellipse(0, 0, r, 0.15, 0, 0, TAU));
      }, 0.12);
    },
    grip: 1.6,
  },
  roll: {
    over: (p, k) => {
      p.limb(k.wood, [[-0.42, 0.03], [0.1, 0.03]], [0.02, 0.02], 0.014);
      p.box(light(k.look, k.wood, 0.25), -0.34, -0.035, 0.34, 0.125, 0.05);
      p.flat(light(k.look, k.wood, 0.6), -0.31, -0.012, 0.28, 0.02, 0.01);
    },
    grip: 1.57,
  },
  grate: {
    over: (p, k) => {
      p.box(k.gold, -0.12, -0.08, 0.2, 0.15, 0.02);
      for (const [x, y, r] of [[-0.07, -0.03, 0.022], [0.0, 0.03, 0.028], [0.03, -0.045, 0.016]]) p.disc(deep(k.look, k.gold, 0.25), x, y, r);
    },
    grip: 1.2,
  },
  bell: {
    over: (p, k) => {
      p.form(k.gold, (c) => {
        c.moveTo(-0.15, 0.2);
        c.bezierCurveTo(-0.1, 0.14, -0.11, 0.02, 0, 0.02);
        c.bezierCurveTo(0.11, 0.02, 0.1, 0.14, 0.15, 0.2);
        c.closePath();
      });
      p.ball(k.gold, 0, 0.21, 0.03);
      p.limb(k.wood, [[0, -0.1], [0, 0.03]], [0.026, 0.018], 0.014);
      for (const s of [-1, 1]) for (const r of [0.2, 0.26]) p.arc(k.steam, 0.014, 0, 0.12, r, s < 0 ? 2.75 : -0.4, s < 0 ? 3.55 : 0.4);
    },
    grip: 1.57,
  },
  lid: {
    over: (p, k) => {
      p.at(0, 0.09, 1, (l) => {
        l.form(k.copper, (c) => {
          c.moveTo(-0.27, 0.08);
          c.bezierCurveTo(-0.24, -0.05, 0.24, -0.05, 0.27, 0.08);
          c.closePath();
        });
        l.line(light(k.look, k.copper, 0.6), 0.016, [-0.17, 0.035], [-0.05, 0.008]);
        l.box(k.copper, -0.3, 0.07, 0.6, 0.035, 0.017);
      }, 0.2);
    },
    grip: 1.4,
  },
  book: {
    over: (p, k, paint) => {
      p.at(0.0, -0.13, 1, (b) => {
        b.box(paint, -0.26, -0.16, 0.52, 0.33, 0.02);
        for (const s of [-1, 1]) b.form(k.look.pale, (c) => {
          c.moveTo(0, -0.13);
          c.quadraticCurveTo(s * 0.12, -0.17, s * 0.24, -0.14);
          c.lineTo(s * 0.24, 0.14);
          c.quadraticCurveTo(s * 0.12, 0.11, 0, 0.15);
          c.closePath();
        }, 0.012);
        // A cake on the left, and how to stir on the right
        b.box(k.red, -0.19, -0.01, 0.13, 0.075, 0.012, 0.01);
        b.flat(k.look.pale, -0.19, 0.018, 0.13, 0.018);
        b.ball(k.red, -0.125, -0.035, 0.02, 0.02, 0, 0.008);
        b.line(k.line, 0.01, [-0.21, 0.075], [-0.04, 0.075]);
        b.stroke(k.line, 0.012, (c) => c.ellipse(0.12, 0.02, 0.07, 0.03, 0, 0.6, 5.6));
        b.line(k.wood, 0.02, [0.12, 0.02], [0.17, -0.09]);
      }, -0.12);
    },
    grip: 1.5,
  },
  lemon: {
    over: (p, k) => {
      p.form(k.gold, (c) => c.ellipse(0, 0.02, 0.1, 0.075, 0.3, 0, TAU));
      p.disc(light(k.look, k.gold, 0.5), 0.02, 0.035, 0.06, 0.042, 0.3);
      for (let i = 0; i < 5; i++) p.disc(k.gold, -0.02 + (i % 2) * 0.035, 0.14 + i * 0.06, 0.012, 0.02);
    },
    grip: 1.2,
  },
  dough: {
    under: (p, k) => {
      const base = lerpColor(k.cream, k.gold, 0.22);
      p.blob(base, [[-0.36, 0.05], [-0.2, -0.07], [0.02, -0.05], [0.22, -0.09], [0.37, 0.04], [0.24, 0.055], [0.12, 0.0], [-0.06, 0.01], [-0.22, 0.04], [-0.31, 0.12]]);
      p.curve(deep(k.look, base, 0.18), 0.012, [[-0.2, -0.02], [0, -0.022], [0.2, -0.04]]);
      for (const s of [-1, 1]) p.arc(k.steam, 0.014, 0, 0.02, 0.44, s < 0 ? 2.9 : -0.1, s < 0 ? 3.5 : 0.5);
    },
  },
  glass: {
    over: (p, k) => {
      for (const y of [-0.15, 0.13]) p.box(k.wood, -0.09, y, 0.18, 0.03, 0.01);
      p.form(lerpColor(k.look.pale, near(k.look, 205, 0.7), 0.25), (c) => {
        c.moveTo(-0.07, -0.12);
        c.lineTo(0.07, -0.12);
        c.quadraticCurveTo(0.07, -0.03, 0.012, 0.005);
        c.quadraticCurveTo(0.07, 0.04, 0.07, 0.13);
        c.lineTo(-0.07, 0.13);
        c.quadraticCurveTo(-0.07, 0.04, -0.012, 0.005);
        c.quadraticCurveTo(-0.07, -0.03, -0.07, -0.12);
      }, 0.013);
      p.poly(k.gold, [[-0.05, -0.05], [0.05, -0.05], [0, 0]], 0);
      p.poly(k.gold, [[-0.055, 0.128], [0.055, 0.128], [0, 0.07]], 0);
    },
    grip: 1.5,
  },
  plate: {
    over: (p, k) => {
      p.ball(k.look.pale, 0, -0.045, 0.27, 0.05);
      p.disc(lerpColor(k.look.pale, k.line, 0.14), 0, -0.05, 0.17, 0.026);
      p.form(k.red, (c) => {
        c.moveTo(-0.14, -0.05);
        c.bezierCurveTo(-0.13, -0.2, 0.13, -0.2, 0.14, -0.05);
        c.closePath();
      }, 0.013);
      p.disc(light(k.look, k.red, 0.5), -0.05, -0.125, 0.03, 0.014, -0.5);
      for (const x of [-0.16, 0.0, 0.16]) p.ball(k.green, x, -0.055, 0.028, 0.022, 0, 0.009);
      steamCurl(p, k.steam, 0, -0.2, 0.7, 2);
    },
  },
};

// ── Arms: smooth lines that cross over and under each other ─────────

interface ArmPlan {
  job: Job;
  /** From the body to the tip */
  path: readonly Dot[];
  /** The side of the suckers */
  side: 1 | -1;
}

interface Arm {
  spots: [number, number, number][];
  headings: number[];
  color: string;
  side: number;
  job: Job;
  mirror: boolean;
  box: readonly [number, number];
}

const PLANS: readonly (readonly ArmPlan[])[] = [
  [
    { job: 'stir', path: [[-0.14, -0.22], [-0.4, 0.02], [-0.98, -0.02], [-1.06, -0.42], [-0.74, -0.56]], side: 1 },
    { job: 'pour', path: [[-0.14, -0.3], [-0.42, -0.42], [-0.72, -0.24], [-1.02, -0.3], [-1.16, -0.66], [-1.02, -0.82]], side: 1 },
    { job: 'salt', path: [[-0.12, -0.12], [-0.42, -0.2], [-0.5, -0.56], [-0.74, -0.7], [-0.72, -0.98]], side: -1 },
    { job: 'wave', path: [[-0.06, -0.1], [-0.3, -0.06], [-0.62, -0.42], [-0.42, -0.72], [-0.5, -1.02], [-0.36, -1.12]], side: 1 },
    { job: 'flip', path: [[0.14, -0.3], [0.44, -0.36], [0.44, -0.62], [0.68, -0.72]], side: 1 },
    { job: 'chop', path: [[0.14, -0.2], [0.4, 0.0], [0.7, -0.24], [0.56, -0.52], [0.36, -0.34], [0.4, -0.16]], side: -1 },
    { job: 'taste', path: [[0.12, -0.12], [0.38, -0.14], [0.56, -0.38], [0.34, -0.44]], side: 1 },
    { job: 'tin', path: [[0.06, -0.08], [0.36, 0.13], [0.8, 0.04], [0.92, -0.32], [1.14, -0.44], [1.2, -0.2]], side: 1 },
  ],
  [
    { job: 'dough', path: [[-0.1, -0.12], [-0.4, -0.12], [-0.6, -0.5], [-0.42, -0.78], [-0.62, -1.02]], side: 1 },
    { job: 'roll', path: [[-0.14, -0.24], [-0.36, -0.42], [-0.7, -0.44], [-0.72, -0.12]], side: -1 },
    { job: 'pepper', path: [[-0.12, -0.14], [-0.4, 0.06], [-0.84, -0.06], [-0.86, -0.46], [-1.1, -0.64]], side: 1 },
    { job: 'plate', path: [[-0.06, -0.08], [-0.34, -0.26], [-0.72, -0.22], [-1.06, -0.12], [-1.28, -0.3], [-1.22, -0.46]], side: -1 },
    { job: 'whisk', path: [[0.14, -0.24], [0.4, 0.0], [0.86, -0.1], [0.84, -0.46], [0.58, -0.48]], side: -1 },
    { job: 'glass', path: [[0.12, -0.14], [0.4, -0.26], [0.42, -0.6], [0.62, -0.72], [0.56, -1.0]], side: 1 },
    { job: 'bell', path: [[0.14, -0.3], [0.5, -0.36], [0.74, -0.66], [0.98, -0.72], [0.98, -0.94]], side: 1 },
    { job: 'tin', path: [[0.06, -0.08], [0.42, 0.14], [0.98, 0.06], [1.04, -0.36], [1.24, -0.42], [1.26, -0.2]], side: 1 },
  ],
  [
    { job: 'lid', path: [[-0.14, -0.28], [-0.38, -0.06], [-0.86, -0.12], [-0.9, -0.52], [-0.64, -0.66]], side: 1 },
    { job: 'book', path: [[-0.12, -0.16], [-0.42, -0.26], [-0.74, -0.44], [-1.0, -0.4], [-1.02, -0.6]], side: -1 },
    { job: 'lemon', path: [[-0.06, -0.08], [-0.34, -0.12], [-0.44, -0.48], [-0.32, -0.8], [-0.52, -1.02]], side: 1 },
    { job: 'grate', path: [[-0.1, -0.06], [-0.44, 0.12], [-0.98, 0.02], [-1.3, -0.12], [-1.24, -0.38]], side: 1 },
    { job: 'ladle', path: [[0.14, -0.28], [0.44, -0.46], [0.66, -0.3], [0.96, -0.44], [0.82, -0.7], [0.62, -0.6]], side: -1 },
    { job: 'taste', path: [[0.12, -0.14], [0.38, -0.12], [0.58, -0.4], [0.35, -0.45]], side: 1 },
    { job: 'wave', path: [[0.06, -0.08], [0.34, 0.06], [0.84, -0.08], [0.64, -0.66], [0.82, -0.94], [0.68, -1.1]], side: -1 },
    { job: 'salt', path: [[0.14, -0.2], [0.5, -0.12], [1.02, -0.16], [1.2, -0.5], [1.08, -0.78]], side: 1 },
  ],
];

const headingsOf = (spots: readonly (readonly number[])[]) => spots.map((_, i) => {
  const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
  return Math.atan2(b[1] - a[1], b[0] - a[0]);
});

function armOf(plan: ArmPlan, place: (dot: Dot) => Dot, size: number, color: string, mirror: boolean, steps: number): Arm {
  const path = plan.path.map(place);
  const last = path.length - 1;
  const widths = path.map((_, i) => mix(0.094, 0.032, (i / last) ** 0.8) * size);
  const spots = sampleLimb(path, widths, steps);
  const xs = spots.map((spot) => spot[0]);
  return { spots, headings: headingsOf(spots), color, side: mirror ? -plan.side : plan.side, job: plan.job, mirror, box: [Math.min(...xs) - 0.12, Math.max(...xs) + 0.12] };
}

/** Skin, a light on the back, spots and a row of suckers, from one point of the arm to another */
function drawArm(pen: Pen, k: Kitchen, { spots, headings, color, side }: Arm, from = 0, to = spots.length - 1) {
  const { ctx, pixel } = pen;
  const edge = (more: number, sign: number, share = 1) => (i: number): Dot => {
    const [x, y, w] = spots[i];
    return [x + Math.sin(headings[i]) * (w * share + more) * sign, y - Math.cos(headings[i]) * (w * share + more) * sign];
  };
  const band = (fill: string, more: number) => {
    const [a, b] = [edge(more, 1), edge(more, -1)];
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let i = from; i <= to; i++) ctx.lineTo(...a(i));
    if (to === spots.length - 1) {
      const [x, y, w] = spots[to];
      ctx.arc(x, y, w + more, headings[to] - Math.PI / 2, headings[to] + Math.PI / 2);
    }
    for (let i = to; i >= from; i--) ctx.lineTo(...b(i));
    ctx.closePath();
    ctx.fill();
  };
  band(k.line, Math.max(0.016, 1.1 / pixel));
  band(color, 0);
  // The belly of the arm is paler and holds the suckers
  const belly = lerpColor(color, k.cream, 0.42);
  const [rim, inner] = [edge(0, -side), edge(0, -side, 0.16)];
  ctx.fillStyle = belly;
  ctx.beginPath();
  for (let i = from; i <= to; i++) ctx.lineTo(...rim(i));
  for (let i = to; i >= from; i--) ctx.lineTo(...inner(i));
  ctx.closePath();
  ctx.fill();
  if (pixel < 60) return;
  const shine = edge(0, side, 0.55);
  ctx.strokeStyle = lerpColor(color, k.look.pale, 0.3);
  ctx.lineWidth = Math.max(0.012, 0.8 / pixel);
  ctx.beginPath();
  for (let i = from; i <= Math.min(to, Math.floor(spots.length * 0.8)); i++) ctx.lineTo(...shine(i));
  ctx.stroke();
  // Suckers keep their places when only a part of the arm is drawn
  let run = 0;
  const middle = edge(0, -side, 0.58);
  for (let i = 1; i <= to; i++) {
    const [x, y, w] = spots[i];
    const step = Math.hypot(x - spots[i - 1][0], y - spots[i - 1][1]);
    run += step;
    if (run < w * 1.15 + 0.012) continue;
    run = 0;
    if (i < from || i < 5) continue;
    const [sx, sy] = middle(i);
    const r = w * 0.36;
    ctx.fillStyle = lerpColor(color, k.line, 0.5);
    ctx.beginPath();
    ctx.arc(sx, sy, r + 0.004, 0, TAU);
    ctx.fill();
    ctx.fillStyle = k.cream;
    ctx.beginPath();
    ctx.arc(sx, sy, r * 0.74, 0, TAU);
    ctx.fill();
    ctx.fillStyle = lerpColor(color, k.line, 0.25);
    ctx.beginPath();
    ctx.arc(sx, sy, r * 0.3, 0, TAU);
    ctx.fill();
  }
}

interface Crossing {
  x: number;
  y: number;
  /** The two arms and the point where they meet */
  arms: readonly [number, number];
  at: readonly [number, number];
  /** Flat crossings hide more of the lower arm */
  flat: number;
  /** Which of the two lies on top */
  top?: 0 | 1;
}

/** Where arms cross; along each arm, over and under take turns. */
function weave(arms: readonly Arm[]): Crossing[] {
  const found: Crossing[] = [];
  for (let i = 0; i < arms.length; i++) for (let j = i + 1; j < arms.length; j++) {
    const [a, b] = [arms[i], arms[j]];
    if (a.box[1] < b.box[0] || b.box[1] < a.box[0]) continue;
    for (let s = 6; s < a.spots.length - 1; s++) for (let t = 6; t < b.spots.length - 1; t++) {
      const [[x1, y1], [x2, y2]] = [a.spots[s], a.spots[s + 1]];
      const [[x3, y3], [x4, y4]] = [b.spots[t], b.spots[t + 1]];
      if (Math.abs(x1 - x3) > 0.15 || Math.abs(y1 - y3) > 0.15) continue;
      const det = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);
      if (Math.abs(det) < 1e-9) continue;
      const u = ((x3 - x1) * (y4 - y3) - (y3 - y1) * (x4 - x3)) / det;
      const v = ((x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)) / det;
      if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
      found.push({ x: x1 + (x2 - x1) * u, y: y1 + (y2 - y1) * u, arms: [i, j], at: [s, t], flat: 1 / Math.max(0.55, Math.abs(Math.sin(a.headings[s] - b.headings[t]))) });
    }
  }
  arms.forEach((_, i) => {
    let over = i % 2 === 0;
    const own = found.filter((spot) => spot.arms.includes(i)).map((spot) => ({ spot, me: spot.arms[0] === i ? 0 : 1 } as const));
    for (const { spot, me } of own.sort((a, b) => a.spot.at[a.me] - b.spot.at[b.me])) {
      spot.top ??= over ? me : me === 0 ? 1 : 0;
      over = spot.top !== me;
    }
  });
  return found;
}

function drawWeave(pen: Pen, k: Kitchen, arms: readonly Arm[]) {
  for (const arm of arms) drawArm(pen, k, arm);
  for (const { x, y, arms: pair, at, flat, top } of weave(arms)) {
    if (top !== 0) continue;
    // The first of the two was drawn earlier, so its part lies below: paint it once more
    const arm = arms[pair[0]];
    const other = arms[pair[1]];
    const r = (arm.spots[at[0]][2] + other.spots[at[1]][2]) * flat + 0.03;
    const { ctx } = pen;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.clip();
    drawArm(pen, k, arm, Math.max(0, at[0] - 18), Math.min(arm.spots.length - 1, at[0] + 18));
    ctx.restore();
  }
}

/** The tip of an arm wound round a handle */
function winding(pen: Pen, k: Kitchen, color: string, angle: number) {
  pen.at(0, 0, 1, (p) => {
    for (const [x, w] of [[-0.046, 0.03], [0.004, 0.027], [0.05, 0.022]]) {
      p.limb(color, [[x - 0.03, -0.042], [x, -0.004], [x + 0.026, 0.042]], [w * 0.8, w, w * 0.75], 0.015);
      p.disc(k.cream, x + 0.012, 0.02, w * 0.36);
    }
  }, angle);
}

// ── The cook ─────────

function chefHead(pen: Pen, k: Kitchen, color: string, kind: number, spots: readonly number[]) {
  const { look, line, cream } = k;
  const dark = lerpColor(color, line, 0.26);
  const mantle: readonly Dot[] = [[0, -1.12], [0.2, -1.07], [0.31, -0.9], [0.3, -0.7], [0.21, -0.52], [0.21, -0.36], [0.3, -0.14], [0.2, 0.0], [0, 0.02], [-0.2, 0.0], [-0.3, -0.14], [-0.21, -0.36], [-0.21, -0.52], [-0.3, -0.7], [-0.31, -0.9], [-0.2, -1.07]];
  pen.blob(color, mantle, 0.026);
  pen.clip((c) => traceSmooth(c, mantle), () => {
    pen.blob(dark, [[0.36, -1.1], [0.36, 0.1], [0.12, 0.1], [0.17, -0.36], [0.17, -0.55], [0.25, -0.75], [0.25, -0.95], [0.14, -1.1]], 0);
    spots.forEach((roll, i) => pen.disc(i % 3 ? dark : light(look, color, 0.4), -0.27 + ((i * 0.618) % 1) * 0.5, -1.06 + roll * 0.34, 0.018 + roll * 0.022, 0.016 + roll * 0.02));
  });
  // Eyes on small hills, with the flat pupils of an octopus
  for (const s of [-1, 1]) {
    pen.ball(color, s * 0.135, -0.64, 0.085, 0.08, 0, 0.018);
    pen.ball(cream, s * 0.135, -0.63, 0.057, 0.055, 0, 0.01);
    pen.box(line, s * 0.135 - 0.038, -0.648, 0.076, 0.044, 0.02, 0);
    pen.disc(look.pale, s * 0.135 - 0.018, -0.638, 0.009);
    pen.form(color, (c) => {
      const lid = kind === 2 ? 0.75 : 0.62;
      c.arc(s * 0.135, -0.634, 0.066, Math.PI + lid, TAU - lid);
      c.closePath();
    }, 0.01);
    pen.disc(lerpColor(color, k.red, 0.45), s * 0.17, -0.505, 0.042, 0.027);
  }
  if (kind === 1) for (const s of [-1, 1]) pen.form(line, (c) => {
    c.moveTo(0, -0.5);
    c.bezierCurveTo(s * 0.06, -0.55, s * 0.12, -0.44, s * 0.2, -0.53);
    c.bezierCurveTo(s * 0.17, -0.42, s * 0.06, -0.42, 0, -0.47);
  }, 0);
  if (kind === 2) pen.ball(line, 0, -0.47, 0.03, 0.036, 0, 0);
  else pen.arc(line, 0.018, 0, kind === 1 ? -0.47 : -0.53, 0.07, 0.2 * Math.PI, 0.8 * Math.PI);
}

function chefHat(pen: Pen, k: Kitchen, kind: number, paint: string) {
  const white = lerpColor(k.look.pale, k.cream, 0.3);
  const fold = lerpColor(white, k.line, 0.2);
  pen.at(0.02, -1.03, 1, (hat) => {
    if (kind === 0) {
      hat.form(white, (c) => {
        c.moveTo(-0.17, -0.08);
        c.bezierCurveTo(-0.34, -0.14, -0.3, -0.34, -0.15, -0.31);
        c.bezierCurveTo(-0.12, -0.42, 0.1, -0.42, 0.13, -0.32);
        c.bezierCurveTo(0.3, -0.36, 0.34, -0.14, 0.18, -0.08);
        c.closePath();
      }, 0.022);
      for (const x of [-0.09, 0, 0.09]) hat.curve(fold, 0.012, [[x, -0.1], [x * 1.3, -0.17], [x * 1.25, -0.24]]);
    } else if (kind === 1) {
      hat.poly(white, [[-0.17, -0.06], [-0.2, -0.4], [0.2, -0.42], [0.17, -0.06]], 0.022);
      for (const x of [-0.12, -0.06, 0, 0.06, 0.12]) hat.line(fold, 0.01, [x, -0.1], [x * 1.18, -0.39]);
      hat.ball(white, 0, -0.41, 0.2, 0.04, -0.05, 0.02);
    } else {
      hat.form(paint, (c) => {
        c.moveTo(-0.2, -0.05);
        c.bezierCurveTo(-0.36, -0.2, -0.1, -0.3, 0.05, -0.27);
        c.bezierCurveTo(0.3, -0.26, 0.36, -0.12, 0.2, -0.05);
        c.closePath();
      }, 0.022);
      for (const [x, y] of [[-0.14, -0.15], [0, -0.2], [0.15, -0.15], [-0.05, -0.11], [0.08, -0.11]]) hat.disc(k.cream, x, y, 0.02);
    }
    hat.box(white, -0.19, -0.1, 0.38, 0.115, 0.03, 0.02);
    hat.flat(kind === 1 ? paint : fold, -0.185, kind === 1 ? -0.075 : -0.005, 0.37, kind === 1 ? 0.045 : 0.012);
  }, kind === 1 ? 0.05 : -0.08);
}

function apron(pen: Pen, k: Kitchen, kind: number, paint: string) {
  const cloth = kind === 0 ? k.cream : paint;
  const trim = kind === 0 ? paint : k.cream;
  const shape = (c: Ctx) => {
    c.moveTo(-0.12, -0.36);
    c.quadraticCurveTo(0, -0.33, 0.12, -0.36);
    c.quadraticCurveTo(0.15, -0.24, 0.24, -0.17);
    c.quadraticCurveTo(0.28, 0.02, 0.24, 0.1);
    c.quadraticCurveTo(0, 0.15, -0.24, 0.1);
    c.quadraticCurveTo(-0.28, 0.02, -0.24, -0.17);
    c.quadraticCurveTo(-0.15, -0.24, -0.12, -0.36);
  };
  for (const s of [-1, 1]) pen.line(trim === k.cream ? cloth : trim, 0.03, [s * 0.11, -0.35], [s * 0.2, -0.45]);
  pen.form(cloth, shape, 0.022);
  pen.clip(shape, () => {
    if (kind === 0) for (let i = -5; i <= 5; i++) pen.flat(trim, i * 0.066 - 0.014, -0.4, 0.028, 0.6);
    else if (kind === 1) for (let i = 0; i < 28; i++) pen.disc(trim, -0.24 + (i % 7) * 0.08 + (Math.floor(i / 7) % 2) * 0.04, -0.3 + Math.floor(i / 7) * 0.12, 0.016);
    else pen.flat(trim, -0.3, 0.05, 0.6, 0.03);
  });
  pen.form(kind === 0 ? k.cream : lerpColor(cloth, k.line, 0.12), (c) => {
    c.moveTo(-0.1, -0.12);
    c.lineTo(0.1, -0.12);
    c.lineTo(0.09, 0.01);
    c.quadraticCurveTo(0, 0.05, -0.09, 0.01);
    c.closePath();
  }, 0.014);
  // Something looks out of the pocket
  if (kind === 1) carrot(pen, k, 0.02, -0.13, 0.55, 1.3);
  else if (kind === 2) for (const x of [-0.04, 0.03]) pen.limb(k.wood, [[x, -0.02], [x * 1.4, -0.2]], [0.012, 0.018], 0.01);
}

// ── Lobster and guests ─────────

/** One unit tall, stands on y = 0 and carries a tray; looks to the right */
function lobster(pen: Pen, k: Kitchen, shell: string, load: number) {
  const { look, line } = k;
  const dark = lerpColor(shell, line, 0.3);
  for (const [x, y] of [[-0.13, 0], [-0.05, 0], [0.05, 0], [0.13, 0]]) pen.limb(dark, [[x * 0.6, -0.2], [x * 1.5, -0.1], [x * 1.2, y]], [0.02, 0.016, 0.01], 0.014);
  // Tail behind, bent to the left
  for (const [x, y, r] of [[-0.38, -0.06, 0.075], [-0.3, -0.13, 0.09], [-0.2, -0.2, 0.105]]) pen.ball(shell, x, y, r, r * 0.85, 0.5, 0.02);
  for (const a of [-0.5, 0, 0.5]) pen.at(-0.43, -0.03, 1, (p) => p.ball(dark, -0.06, 0, 0.055, 0.026, 0, 0.014), a);
  pen.limb(shell, [[-0.1, -0.44], [-0.27, -0.42], [-0.3, -0.56]], [0.03, 0.03, 0.03], 0.02);
  pen.blob(shell, [[-0.13, -0.2], [-0.15, -0.42], [-0.13, -0.66], [0, -0.76], [0.13, -0.66], [0.15, -0.42], [0.13, -0.2], [0, -0.14]], 0.022);
  // A waiter's white shirt and bow tie
  pen.form(look.pale, (c) => {
    c.moveTo(-0.09, -0.5);
    c.lineTo(0.09, -0.5);
    c.quadraticCurveTo(0.12, -0.3, 0.07, -0.19);
    c.lineTo(-0.07, -0.19);
    c.quadraticCurveTo(-0.12, -0.3, -0.09, -0.5);
  }, 0.014);
  for (const s of [-1, 1]) pen.poly(line, [[0, -0.48], [s * 0.075, -0.52], [s * 0.075, -0.44]], 0);
  for (const y of [-0.38, -0.29]) pen.disc(line, 0, y, 0.013);
  // Worried eyes on stalks and feelers that shake
  for (const s of [-1, 1]) {
    pen.limb(shell, [[s * 0.05, -0.7], [s * 0.085, -0.84]], [0.018, 0.016], 0.014);
    pen.ball(look.pale, s * 0.09, -0.87, 0.045, 0.045, 0, 0.014);
    pen.disc(line, s * 0.09 + 0.014, -0.862, 0.02);
    pen.curve(dark, 0.013, [[s * 0.03, -0.73], [s * 0.1, -0.96], [s * 0.2, -1.02], [s * 0.26, -1.12], [s * 0.36, -1.12]]);
  }
  pen.curve(line, 0.014, [[-0.05, -0.6], [-0.018, -0.622], [0.012, -0.598], [0.045, -0.62]]);
  const drop = near(look, 205, 0.7);
  for (const [x, y] of [[-0.23, -0.82], [0.24, -0.84], [-0.27, -0.7]]) pen.blob(drop, [[x, y - 0.045], [x + 0.024, y + 0.01], [x, y + 0.03], [x - 0.024, y + 0.01]], 0.01);
  // Tray on one claw, a napkin over the other
  const claw = (x: number, y: number, turn: number) => pen.at(x, y, 1, (p) => {
    p.blob(shell, [[-0.06, 0.05], [-0.09, -0.06], [-0.045, -0.17], [0.0, -0.06], [0.05, -0.15], [0.09, -0.04], [0.05, 0.05]], 0.02);
  }, turn);
  pen.poly(look.pale, [[-0.4, -0.52], [-0.2, -0.52], [-0.22, -0.3], [-0.3, -0.27], [-0.38, -0.32]], 0.014);
  claw(-0.3, -0.58, -0.3);
  pen.limb(shell, [[0.1, -0.5], [0.24, -0.46], [0.3, -0.6]], [0.03, 0.03, 0.028], 0.02);
  claw(0.3, -0.64, 0.12);
  pen.at(0.32, -0.8, 1, (tray) => {
    tray.ball(k.steel, 0, 0, 0.29, 0.045, 0, 0.018);
    if (load % 3 === 0) {
      tray.form(light(look, k.steel, 0.4), (c) => {
        c.moveTo(-0.19, -0.01);
        c.bezierCurveTo(-0.18, -0.25, 0.18, -0.25, 0.19, -0.01);
        c.closePath();
      }, 0.018);
      tray.ball(k.steel, 0, -0.2, 0.026, 0.026, 0, 0.014);
      tray.line(look.pale, 0.02, [-0.11, -0.08], [-0.06, -0.14]);
    } else if (load % 3 === 1) {
      for (const [x, tone] of [[-0.13, k.red], [0.03, k.gold], [0.17, k.green]] as const) {
        tray.poly(tone, [[x - 0.05, -0.17], [x + 0.05, -0.17], [x + 0.03, -0.01], [x - 0.03, -0.01]], 0.014);
        tray.ball(look.pale, x, -0.17, 0.05, 0.014, 0, 0.01);
      }
    } else {
      tray.at(0, -0.01, 0.62, (p) => {
        for (const [w, y, tone] of [[0.5, 0, look.pale], [0.36, -0.15, k.red], [0.22, -0.3, look.pale]] as const) p.box(tone, -w / 2, y - 0.15, w, 0.15, 0.03, 0.024);
        p.ball(k.red, 0, -0.49, 0.04, 0.04, 0, 0.02);
      });
    }
  }, 0.13);
}

/** A guest at the bar, seen from behind: head and shoulders over y = 0 */
function guest(pen: Pen, k: Kitchen, kind: number, coat: string, rand: Rand) {
  const { look, line } = k;
  const [hairRoll, skinRoll, handRoll] = rolls(rand, 3);
  const fur = [lerpColor(line, look.pale, 0.28), lerpColor(line, look.pale, 0.55), k.wood, look.pale][Math.floor(hairRoll * 4)];
  const person = kind % 5 === 0 || kind % 5 === 2;
  const hair = pick(look.hairs, hairRoll);
  const skin = person ? distinct(hair, [pick(look.skins, skinRoll), ...look.skins], 60) : fur;
  // Fork and spoon wait
  for (const s of [-1, 1]) if (s > 0 || handRoll < 0.6) {
    pen.limb(coat, [[s * 0.2, -0.05], [s * 0.3, -0.15], [s * 0.3, -0.28]], [0.06, 0.05, 0.045], 0.022);
    pen.line(k.steel, 0.026, [s * 0.3, -0.3], [s * 0.31, -0.5]);
    if (s > 0) for (const dx of [-0.03, 0, 0.03]) pen.line(k.steel, 0.014, [0.31 + dx, -0.5], [0.31 + dx, -0.58]);
    else pen.ball(k.steel, -0.31, -0.54, 0.036, 0.05, 0, 0.014);
    pen.ball(skin, s * 0.3, -0.32, 0.048, 0.045, 0, 0.02);
  }
  pen.form(coat, (c) => {
    c.moveTo(-0.27, 0.3);
    c.bezierCurveTo(-0.3, -0.05, -0.18, -0.13, 0, -0.13);
    c.bezierCurveTo(0.18, -0.13, 0.3, -0.05, 0.27, 0.3);
    c.closePath();
  }, 0.024);
  if (person) {
    pen.flat(skin, -0.05, -0.2, 0.1, 0.1);
    for (const s of [-1, 1]) pen.ball(skin, s * 0.15, -0.31, 0.03, 0.04, 0, 0.016);
    pen.ball(hair, 0, -0.33, 0.15, 0.16, 0, 0.022);
    if (kind % 5 === 0) pen.ball(hair, 0, -0.52, 0.07, 0.065, 0, 0.02);
    else pen.blob(hair, [[-0.15, -0.36], [-0.17, -0.12], [0, -0.06], [0.17, -0.12], [0.15, -0.36]], 0.02);
  } else {
    const ear = kind % 5;
    if (ear === 1) for (const s of [-1, 1]) pen.poly(fur, [[s * 0.03, -0.44], [s * 0.15, -0.57], [s * 0.17, -0.34]], 0.022);
    if (ear === 3) for (const s of [-1, 1]) pen.ball(fur, s * 0.12, -0.46, 0.055, 0.055, 0, 0.022);
    if (ear === 4) for (const s of [-1, 1]) pen.at(s * 0.06, -0.42, 1, (p) => p.ball(fur, 0, -0.12, 0.04, 0.14, 0, 0.022), s * 0.16);
    pen.ball(fur, 0, -0.31, 0.17, 0.155, 0, 0.022);
    if (ear === 1) for (const x of [-0.06, 0, 0.06]) pen.line(lerpColor(fur, line, 0.35), 0.022, [x, -0.44], [x * 0.9, -0.36]);
  }
}

// ── Things on hooks and shelves ─────────

type Hung = (pen: Pen, k: Kitchen, paint: string) => void;
/** They hang from (0, 0) */
const HUNG: readonly Hung[] = [
  (p, k) => { // Copper pan from below
    p.limb(k.copper, [[0, 0], [0, 0.24]], [0.02, 0.022], 0.016);
    p.ball(k.copper, 0, 0.4, 0.175);
    p.ball(light(k.look, k.copper, 0.3), 0, 0.4, 0.13, 0.13, 0, 0);
    p.arc(light(k.look, k.copper, 0.75), 0.022, 0, 0.4, 0.092, 3.3, 4.6);
  },
  (p, k) => { // Copper pot from the side
    p.arc(k.line, 0.026, 0, 0.08, 0.08, Math.PI, TAU);
    p.at(0, 0.34, 1, (q) => {
      q.form(k.copper, (c) => {
        c.moveTo(-0.19, -0.2);
        c.lineTo(-0.17, 0.02);
        c.quadraticCurveTo(-0.15, 0.07, -0.08, 0.07);
        c.lineTo(0.08, 0.07);
        c.quadraticCurveTo(0.15, 0.07, 0.17, 0.02);
        c.lineTo(0.19, -0.2);
        c.closePath();
      });
      q.box(k.copper, -0.21, -0.24, 0.42, 0.05, 0.02);
      q.flat(light(k.look, k.copper, 0.6), -0.13, -0.16, 0.032, 0.17, 0.015);
    });
    p.line(k.line, 0.022, [-0.08, 0.08], [-0.15, 0.14]);
    p.line(k.line, 0.022, [0.08, 0.08], [0.15, 0.14]);
  },
  (p, k) => { // Ladle
    p.limb(k.steel, [[0, 0], [0, 0.32]], [0.016, 0.014], 0.014);
    p.form(k.steel, (c) => {
      c.moveTo(-0.09, 0.31);
      c.bezierCurveTo(-0.09, 0.44, 0.09, 0.44, 0.09, 0.31);
      c.closePath();
    });
  },
  (p, k) => { // A string of garlic
    p.line(k.wood, 0.02, [0, 0], [0, 0.5]);
    for (let i = 0; i < 5; i++) p.blob(k.cream, [[i % 2 ? 0.05 : -0.05, 0.04 + i * 0.09], [i % 2 ? 0.12 : 0.02, 0.12 + i * 0.09], [i % 2 ? 0.05 : -0.05, 0.17 + i * 0.09], [i % 2 ? -0.02 : -0.12, 0.12 + i * 0.09]], 0.014);
  },
  (p, k) => { // Skimmer
    p.limb(k.steel, [[0, 0], [0, 0.28]], [0.014, 0.014], 0.014);
    p.ball(k.steel, 0, 0.36, 0.095);
    for (let i = 0; i < 7; i++) p.disc(k.line, ...(i ? polar(0.055, (i / 6) * TAU, 0, 0.36) : [0, 0.36] as Dot), 0.012);
  },
  (p, k) => { // Red peppers
    for (let i = 0; i < 7; i++) p.limb(k.red, [[0, 0.03 + i * 0.05], [(i % 2 ? 1 : -1) * 0.07, 0.09 + i * 0.05], [(i % 2 ? 1 : -1) * 0.09, 0.17 + i * 0.05]], [0.022, 0.024, 0.008], 0.012);
    p.line(k.green, 0.02, [0, 0], [0, 0.38]);
  },
  (p, k, paint) => { // Pot holder
    p.line(k.line, 0.016, [0, 0], [0, 0.06]);
    p.box(paint, -0.11, 0.06, 0.22, 0.22, 0.03);
    for (const [x, y] of [[-0.055, 0.115], [0.055, 0.115], [0, 0.17], [-0.055, 0.225], [0.055, 0.225]]) p.disc(k.cream, x, y, 0.022);
  },
  (p, k) => { // Colander
    p.line(k.line, 0.016, [0, 0], [0, 0.06]);
    p.form(k.steel, (c) => {
      c.moveTo(-0.17, 0.08);
      c.bezierCurveTo(-0.15, 0.34, 0.15, 0.34, 0.17, 0.08);
      c.closePath();
    });
    for (let i = 0; i < 9; i++) p.disc(k.line, -0.09 + (i % 5) * 0.045 + (i > 4 ? 0.022 : 0), i > 4 ? 0.2 : 0.14, 0.01);
  },
];

/** They stand on y = 0 */
const STANDING: readonly Hung[] = [
  (p, k, paint) => { // Jar with pasta
    p.box(lerpColor(k.look.pale, paint, 0.1), -0.09, -0.27, 0.18, 0.27, 0.03);
    for (let i = 0; i < 5; i++) p.line(k.gold, 0.016, [-0.055 + i * 0.027, -0.02], [-0.06 + i * 0.03, -0.2]);
    p.box(paint, -0.1, -0.31, 0.2, 0.05, 0.015);
  },
  (p, k, paint) => { // Teapot
    p.stroke(k.line, 0.045, (c) => c.arc(-0.13, -0.11, 0.07, 1.4, 5));
    p.stroke(paint, 0.022, (c) => c.arc(-0.13, -0.11, 0.07, 1.4, 5));
    p.limb(paint, [[0.1, -0.08], [0.18, -0.12], [0.22, -0.2]], [0.035, 0.025, 0.018]);
    p.ball(paint, 0, -0.105, 0.14, 0.105);
    p.ball(paint, 0, -0.205, 0.07, 0.022);
    p.ball(k.gold, 0, -0.235, 0.022);
    for (const a of [0, 1, 2, 3, 4]) p.disc(k.cream, ...polar(0.04, a * 1.257, 0, -0.1), 0.018);
  },
  (p, k) => { // Herb in a pot
    for (const [x, y] of [[-0.08, -0.26], [0.0, -0.32], [0.09, -0.25], [-0.04, -0.2], [0.05, -0.19]]) p.ball(k.green, x, y, 0.06, 0.045, x * 4, 0.014);
    p.poly(k.copper, [[-0.09, -0.15], [0.09, -0.15], [0.065, 0], [-0.065, 0]]);
    p.box(k.copper, -0.1, -0.17, 0.2, 0.04, 0.01);
  },
  (p, k, paint) => { // Stack of plates
    for (let i = 0; i < 5; i++) p.ball(i % 2 ? paint : k.look.pale, 0, -0.02 - i * 0.034, 0.16, 0.024, 0, 0.014);
  },
  (p, k, paint) => { // Bottle
    p.form(k.green, (c) => {
      c.moveTo(-0.06, 0);
      c.lineTo(-0.06, -0.19);
      c.quadraticCurveTo(-0.055, -0.25, -0.022, -0.28);
      c.lineTo(-0.022, -0.36);
      c.lineTo(0.022, -0.36);
      c.lineTo(0.022, -0.28);
      c.quadraticCurveTo(0.055, -0.25, 0.06, -0.19);
      c.lineTo(0.06, 0);
      c.closePath();
    });
    p.flat(paint, -0.06, -0.16, 0.12, 0.09);
    p.box(k.wood, -0.018, -0.39, 0.036, 0.04, 0.008, 0.012);
  },
  (p, k) => { // Scales
    p.poly(k.red, [[-0.11, 0], [-0.07, -0.13], [0.07, -0.13], [0.11, 0]]);
    p.ball(k.look.pale, 0, -0.065, 0.045, 0.045, 0, 0.012);
    p.line(k.line, 0.012, [0, -0.065], [0.022, -0.092]);
    p.form(k.steel, (c) => {
      c.moveTo(-0.15, -0.19);
      c.quadraticCurveTo(0, -0.1, 0.15, -0.19);
      c.closePath();
    });
    for (const x of [-0.05, 0.03]) p.ball(k.red, x, -0.21, 0.04, 0.036, 0, 0.012);
  },
  (p, k, paint) => { // Two cups
    for (const [x, y] of [[-0.08, 0], [0.08, 0], [0, -0.115]]) {
      p.stroke(k.line, 0.026, (c) => c.arc(x + 0.068, y - 0.055, 0.03, -1.4, 1.4));
      p.box(x ? paint : k.cream, x - 0.06, y - 0.11, 0.12, 0.11, [0.01, 0.01, 0.04, 0.04]);
    }
  },
];

// scheme-mode: semantic — bg for the walls, foregrounds for cooks, copper and enamel
export const octopusChefKitchens: PatternGenerator = {
  name: 'octopus-chef-kitchens',
  displayName: 'Octopus Chef Kitchens',
  description:
    'Octopus cooks run their kitchens alone: eight arms weave over and under each other to stir, flip, chop, taste, pour, salt and wave, one arm is in the biscuit tin, and a nervous lobster serves the guests.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chefSize = getParam(options, paramDefs, 'chefSize');
    const armReach = getParam(options, paramDefs, 'armReach');
    const kitchen = getParam(options, paramDefs, 'kitchen');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 74);
    const [slideX, slideY, firstPlan, firstHue, firstGuest, planStep] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.62, 1.98];
    const [offX, offY] = [(slideX - 0.5) * across, 0.34 + (slideY - 0.5) * 0.3];
    const line = lerpColor(ink, pale, night ? 0.02 : 0.04);
    const colors = look.brights;
    const wood = lerpColor(near(look, 30, 0.45), ink, 0.1);
    const k: Kitchen = {
      look,
      line,
      copper: single ? toned(look, colors[0], 0.55) : lerpColor(near(look, 18, 0.5), near(look, 35, 0.6), 0.35),
      steel: lerpColor(ink, pale, 0.68),
      wood,
      green: single ? toned(look, colors[0], 0.4) : near(look, 130, 0.46),
      red: near(look, 6, 0.48),
      gold: near(look, 46, 0.74),
      cream: lerpColor(pale, near(look, 44, 0.85), single ? 0 : 0.18),
      paints: single ? [colors[1], colors[0], colors[2]] : colors.map((color) => vivid(look, color)),
      steam: night ? lerpColor(ink, pale, 0.75) : pale,
    };
    const reach = halfX + 0.1;
    const rows = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY) / down) + 1];

    for (let row = rows[0]; row <= rows[1]; row++) {
      // y = 0 is the back edge of the worktop
      const base = offY + row * down;
      const [top, floor] = [base + 0.62 - down, base + 0.62];
      if (top > halfY || top + down < -halfY - 0.1) continue;
      const shift = offX + wrap(row, 2) * across * 0.5 + wrap(row, 3) * 0.2;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const wall = night ? toned(look, lerpColor(bg, hue, 0.45), 0.15) : lerpColor(bg, hue, single ? 0.1 : 0.17);
      const joint = night ? lerpColor(wall, pale, 0.09) : lerpColor(wall, hue, 0.16);
      const lower = night ? toned(look, lerpColor(bg, hue, 0.6), 0.25) : lerpColor(wall, hue, 0.34);
      const front = single ? toned(look, hue, night ? 0.3 : 0.26) : lerpColor(toned(look, hue, night ? 0.36 : 0.3), ink, 0.1);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];

      pen.flat(wall, -reach, top, reach * 2, down);
      // Tiles on the lower part of the wall
      pen.flat(lower, -reach, base - 0.62, reach * 2, 0.7);
      const tile = 0.155;
      if (unit * tile > 5) {
        ctx.fillStyle = wall;
        ctx.beginPath();
        for (let i = Math.floor((-halfX - shift) / tile) - 1; i * tile + shift < halfX; i++) for (let j = 0; j < 4; j++) ctx.roundRect(shift + (i + (j % 2) * 0.5) * tile + 0.006, base - 0.62 + j * tile + 0.006, tile - 0.012, tile - 0.012, 0.014);
        ctx.fill();
        ctx.fillStyle = joint;
        ctx.beginPath();
        for (let i = Math.floor((-halfX - shift) / tile) - 1; i * tile + shift < halfX; i++) if (wrap(i, 3) === 0) ctx.arc(shift + (i + 0.5) * tile, base - 0.62 + tile / 2, tile * 0.24, 0, TAU);
        ctx.fill();
      }
      pen.flat(lerpColor(lower, line, 0.25), -reach, base - 0.645, reach * 2, 0.035);

      // Rail with pans, and shelves between the cooks
      const rail = top + 0.12;
      pen.box(wood, -reach, top - 0.02, reach * 2, 0.07, 0, 0.012);
      pen.line(k.steel, 0.026, [-reach, rail], [reach, rail]);
      const hook = 0.29;
      for (let i = Math.floor((-halfX - shift) / hook) - 1; i * hook + shift < halfX + 0.3; i++) {
        const [what, there, tint, size] = rolls(wallAt(row, i, 1), 4);
        const x = shift + i * hook;
        // The hats and the high arms need room in the middle of each cell
        const near0 = Math.abs(wrap(i * hook + across / 2, across) - across / 2);
        if (there > kitchen * 1.08 || near0 < 0.34 * chefSize) continue;
        pen.line(line, 0.014, [x, rail - 0.02], [x, rail + 0.05]);
        pen.at(x, rail + 0.03, (near0 < 0.75 ? 0.6 : 0.8) + size * 0.12, (p) => pick(HUNG, what)(p, k, pick(k.paints, tint)));
      }
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const shelf = wallAt(row, col, 2);
        const [there, a, b, c1, d] = rolls(shelf, 5);
        if (there > kitchen + 0.1) continue;
        const y = base - 0.72;
        pen.box(wood, x - 0.4, y, 0.8, 0.045, 0.008);
        for (const s of [-1, 1]) pen.poly(wood, [[x + s * 0.3, y + 0.04], [x + s * 0.3, y + 0.13], [x + s * 0.22, y + 0.04]]);
        [a, b, c1].forEach((roll, i) => pen.at(x - 0.27 + i * 0.27, y, 0.82, (p) => STANDING[Math.floor(roll * 97) % STANDING.length](p, k, pick(k.paints, (roll * 7 + d) % 1))));
      }

      // Worktop and its front with ovens and drawers
      const topColor = night ? lerpColor(wood, pale, 0.34) : lerpColor(wood, pale, 0.5);
      pen.box(topColor, -reach, base - 0.03, reach * 2, 0.2, 0, 0.014);
      pen.flat(light(look, topColor, 0.4), -reach, base - 0.02, reach * 2, 0.02);
      pen.box(deep(look, topColor, 0.35), -reach, base + 0.17, reach * 2, 0.045, 0, 0.01);
      pen.flat(front, -reach, base + 0.215, reach * 2, floor - base - 0.215);
      const panel = across / 4;
      for (let i = Math.floor((-halfX - shift) / panel) - 1; i * panel + shift < halfX + panel; i++) {
        const x = shift + (i + 0.5) * panel;
        const y = base + 0.25;
        if (wrap(i, 4) === 0) {
          pen.box(lerpColor(ink, pale, 0.2), x - 0.28, y, 0.56, 0.32, 0.03);
          pen.box(lerpColor(k.gold, k.red, 0.4), x - 0.21, y + 0.07, 0.42, 0.2, 0.03, 0.012);
          pen.flat(light(look, k.gold, 0.4), x - 0.17, y + 0.17, 0.34, 0.06, 0.03);
          for (const s of [-1, 0, 1]) pen.ball(deep(look, k.wood, 0.1), x + s * 0.11, y + 0.19, 0.045, 0.035, 0, 0.01);
          pen.line(k.steel, 0.022, [x - 0.2, y + 0.03], [x + 0.2, y + 0.03]);
        } else {
          pen.box(light(look, front, 0.1), x - 0.27, y, 0.54, 0.13, 0.02, 0.012);
          pen.box(light(look, front, 0.1), x - 0.27, y + 0.16, 0.54, 0.18, 0.02, 0.012);
          for (const dy of [0.065, 0.24]) pen.ball(k.gold, x, y + dy, 0.024, 0.024, 0, 0.012);
        }
      }

      const steps = unit > 150 ? 12 : 9;
      const arms: Arm[] = [];
      const cooks: { x: number; mirror: boolean; plan: number; color: string; paint: string; kind: number; own: Rand; from: number }[] = [];
      for (let col = from; col <= to; col++) {
        const own = cellAt(row, col);
        const [flip, lean] = rolls(own, 2);
        const serial = col + row * 2;
        const plan = wrap(serial * (planStep < 0.5 ? 1 : 2) + Math.floor(firstPlan * 3), 3);
        const x = shift + col * across + (lean - 0.5) * 0.1;
        const mirror = flip < 0.5;
        const pool = k.paints.filter((color) => contrastRatio(color, wall) >= 1.6);
        const shades = pool.length > 1 ? pool : k.paints;
        const start = wrap(serial + Math.floor(firstHue * 5), shades.length);
        const color = shades[start];
        cooks.push({ x, mirror, plan, color, paint: distinct(color, [...shades.slice(start + 1), ...shades, line], 90), kind: wrap(serial + Math.floor(firstHue * 3), 3), own, from: arms.length });
        const place = ([px, py]: Dot): Dot => {
          // Arms grow from the body, so only what lies outside of it follows the reach
          const stretch = mix(1, armReach, Math.min(1, Math.hypot(px, py + 0.2) / 0.6));
          const [ax, ay] = [px * stretch * mix(chefSize, 1, 0.35), py * mix(stretch, 1, 0.4) * (py < 0 ? mix(chefSize, 1, 0.5) : 1)];
          return [x + (mirror ? -ax : ax), base + ay];
        };
        for (const job of PLANS[plan]) arms.push(armOf(job, place, chefSize, color, mirror, steps));
      }
      const each = (draw: (p: Pen, cook: (typeof cooks)[number]) => void) => {
        for (const cook of cooks) pen.at(cook.x, base, chefSize, (p) => draw(p, cook));
      };
      each((p, cook) => {
        p.disc(withAlpha(line, 0.2), 0, 0.09, 0.95, 0.05);
        chefHead(p, k, cook.color, cook.kind, rolls(cook.own, 12));
        chefHat(p, k, cook.kind, cook.paint);
      });
      // What stands on the worktop lies below the arms
      const tips = (cook: (typeof cooks)[number], job: Job) => arms.slice(cook.from, cook.from + 8).find((arm) => arm.job === job)?.spots.at(-1);
      for (const cook of cooks) {
        const at = (job: Job, dx: number, draw: (p: Pen) => void, y = 0.06) => {
          const tip = tips(cook, job);
          if (tip) pen.at(tip[0] + (cook.mirror ? -dx : dx), base + y, 1, draw, 0, cook.mirror);
        };
        at('stir', -0.05, (p) => {
          p.box(line, -0.27, 0.0, 0.54, 0.05, 0.02);
          for (const s of [-2, -1, 0, 1, 2]) p.blob(near(look, 205, 0.6), [[s * 0.08 - 0.03, 0.01], [s * 0.08, -0.05], [s * 0.08 + 0.03, 0.01]], 0.008);
          pot(p, k, cook.paint, 0.48, 0.3, lerpColor(k.red, k.gold, 0.35));
          steamCurl(p, k.steam, -0.12, -0.36, 1.1);
        });
        at('ladle', 0.02, (p) => pot(p, k, k.copper, 0.44, 0.2, k.red));
        at('lid', -0.02, (p) => {
          pot(p, k, k.copper, 0.5, 0.32, k.green);
          for (const [x, y] of [[-0.12, -0.33], [0.06, -0.345], [0.14, -0.32]]) p.ball(light(look, k.green, 0.4), x, y, 0.03, 0.02, 0, 0.008);
          steamCurl(p, k.steam, 0, -0.4, 1);
        });
        at('pour', -0.34, (p) => bowl(p, k, cook.paint, 0.4, 0.2, lerpColor(pale, near(look, 210, 0.7), 0.4)));
        at('whisk', 0.0, (p) => {
          bowl(p, k, k.cream, 0.44, 0.24, k.gold);
          for (const s of [-1, 1]) p.curve(k.steam, 0.014, [[s * 0.24, -0.26], [s * 0.3, -0.32], [s * 0.27, -0.38]]);
        });
        at('chop', 0.14, (p) => {
          p.box(light(look, wood, 0.25), -0.3, -0.01, 0.66, 0.07, 0.02);
          carrot(p, k, 0.24, -0.05, 0.9, Math.PI);
          for (const [x, y] of [[-0.08, -0.03], [-0.16, -0.025], [-0.22, -0.045]]) p.ball(lerpColor(k.red, k.gold, 0.5), x, y, 0.036, 0.034, 0, 0.012);
        });
        at('roll', -0.16, (p) => {
          p.disc(withAlpha(pale, 0.7), 0, 0.03, 0.42, 0.05);
          p.blob(lerpColor(k.cream, k.gold, 0.22), [[-0.34, 0.03], [-0.2, -0.03], [0.1, -0.035], [0.34, 0.02], [0.16, 0.065], [-0.2, 0.065]], 0.014);
        }, 0.07);
        at('grate', 0.02, (p) => {
          p.poly(k.steel, [[-0.07, -0.34], [0.07, -0.34], [0.12, 0], [-0.12, 0]]);
          p.arc(line, 0.024, 0, -0.35, 0.05, Math.PI, TAU);
          for (let i = 0; i < 9; i++) p.disc(line, -0.05 + (i % 3) * 0.05, -0.27 + Math.floor(i / 3) * 0.08, 0.012);
          p.blob(k.gold, [[-0.2, 0.05], [-0.1, 0.0], [0.08, 0.0], [0.2, 0.05]], 0.012);
        });
        at('salt', -0.14, (p) => {
          if (cook.plan === 2) bowl(p, k, cook.paint, 0.36, 0.17, k.green);
        });
        at('lemon', -0.02, (p) => bowl(p, k, k.cream, 0.3, 0.14, k.gold));
        at('tin', 0.02, (p) => {
          p.box(k.red, -0.19, -0.26, 0.38, 0.26, [0, 0, 0.03, 0.03]);
          p.flat(k.cream, -0.19, -0.17, 0.38, 0.1);
          for (const x of [-0.11, 0, 0.11]) biscuit(p, k, x, -0.12, 0.036, 1);
          p.ball(deep(look, k.red, 0.45), 0, -0.26, 0.19, 0.045);
          for (const [x, i] of [[-0.11, 0], [0.12, 1]]) biscuit(p, k, x, -0.27, 0.05, i);
          p.at(0.26, -0.02, 1, (lid) => {
            lid.ball(k.red, 0, -0.13, 0.05, 0.17);
            lid.disc(light(look, k.red, 0.3), 0.01, -0.13, 0.028, 0.13);
          }, 0.24);
        });
      }

      for (const arm of arms) under(pen, k, arm, chefSize);
      drawWeave(pen, k, arms);
      // The front rim of the tin hides the thief's tip
      for (const cook of cooks) {
        const tip = tips(cook, 'tin');
        if (tip) pen.at(tip[0], base + 0.06, 1, (p) => {
          p.form(k.red, (c) => {
            c.ellipse(0, -0.26, 0.19, 0.045, 0, Math.PI, 0, true);
            c.lineTo(0.19, -0.17);
            c.lineTo(-0.19, -0.17);
            c.closePath();
          }, 0.012);
        }, 0, cook.mirror);
      }
      each((p, cook) => apron(p, k, cook.kind, cook.paint));
      for (const arm of arms) over(pen, k, arm, distinct(arm.color, [...k.paints, k.cream], 100), chefSize);

      // The waiter hurries along the worktop, the guests sit in front of it
      for (let col = from; col <= to; col++) {
        const [there, x, load, turn] = rolls(guestAt(row, col, 9), 4);
        if (wrap(col + row, 2) !== 0 && there > kitchen - 0.3) continue;
        pen.at(shift + (col + 0.5) * across + (x - 0.5) * 0.2, base + 0.17, 0.64, (p) => lobster(p, k, distinct(wall, [k.red, near(look, 14, 0.5), ...k.paints], 70), Math.floor(load * 3)), 0, turn < 0.5);
      }
      const seat = across / 5;
      for (let i = Math.floor((-halfX - shift) / seat) - 1; i * seat + shift < halfX + seat; i++) {
        const own = guestAt(row, i, 3);
        const [there, dx, tint] = rolls(own, 3);
        if (there > kitchen * 0.72) continue;
        const coat = distinct(front, [pick(k.paints, tint), ...k.paints, k.cream], 80);
        pen.at(shift + (i + 0.5) * seat + (dx - 0.5) * 0.12, floor - 0.1, 0.74, (p) => guest(p, k, wrap(i + Math.floor(firstGuest * 5) + row * 2, 5), coat, own));
      }
    }
    ctx.restore();
  },
};

function atTip(pen: Pen, { spots, mirror }: Arm, size: number, draw: (pen: Pen) => void) {
  const [x, y] = spots[spots.length - 1];
  pen.at(x, y, size, draw, 0, mirror);
}
const under = (pen: Pen, k: Kitchen, arm: Arm, size: number) => atTip(pen, arm, mix(size, 1, 0.5), (p) => TOOLS[arm.job].under?.(p, k, arm.color));
const over = (pen: Pen, k: Kitchen, arm: Arm, paint: string, size: number) => atTip(pen, arm, mix(size, 1, 0.5), (p) => {
  const { over: draw, grip } = TOOLS[arm.job];
  draw?.(p, k, paint);
  if (grip !== undefined) winding(p, k, arm.color, grip);
});
