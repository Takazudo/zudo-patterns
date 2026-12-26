import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'holeSize', label: 'Hole Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'peepers', label: 'Peepers', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'order', label: 'Order', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

/** Runs through all of `list` in a seeded order before anything comes back, along a row and from row to row */
function dealer(rand: Rand, count: number): (serial: number) => number {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return (serial) => order[wrap(serial, count)];
}

/** What a peeper is painted with. All shapes are flat and have no outlines. */
interface Paint {
  look: Look;
  sheet: string;
  /** The room behind the paper */
  room: string;
  main: string;
  soft: string;
  dark: string;
  extra: string;
  skin: string;
}

interface Peeper {
  /** Seen through the hole, which has a radius of one */
  inside?: (pen: Pen, paint: Paint) => void;
  /** Comes out of it */
  outside?: (pen: Pen, paint: Paint) => void;
}

/** An eye on a coloured face. `dx` and `dy` say where it looks. */
function eye({ look }: Paint, pen: Pen, x: number, y: number, r: number, dx = 0, dy = 0) {
  pen.disc(look.pale, x, y, r);
  pen.disc(look.ink, x + dx * r * 0.4, y + dy * r * 0.4, r * 0.55);
  pen.disc(look.pale, x + dx * r * 0.4 - r * 0.18, y + dy * r * 0.4 - r * 0.2, r * 0.16);
}

const PEEPERS: readonly Peeper[] = [
  // Here an eye
  {
    inside: (pen, p) => {
      pen.disc(p.main, 0, 0, 1.3);
      pen.disc(p.look.pale, 0, 0.12, 0.72, 0.6);
      pen.disc(p.extra, 0.1, 0.16, 0.42);
      pen.disc(p.look.ink, 0.1, 0.16, 0.22);
      pen.disc(p.look.pale, 0, 0.04, 0.09);
      pen.form(p.dark, (c) => {
        c.moveTo(-1.2, 0.1);
        c.quadraticCurveTo(0, -0.62, 1.2, 0.1);
        c.lineTo(1.2, -1.2);
        c.lineTo(-1.2, -1.2);
        c.closePath();
      });
    },
  },
  // There a trunk
  {
    inside: (pen, p) => {
      pen.disc(p.main, 0, -0.3, 1.05, 0.95);
      for (const s of [-1, 1]) eye(p, pen, s * 0.5, -0.36, 0.13, 0, 1);
    },
    outside: (pen, p) => {
      pen.limb(p.main, [[0, -0.2], [0, 0.6], [0.12, 1.12], [0.56, 1.3], [0.9, 1.06]], [0.34, 0.28, 0.22, 0.18, 0.15]);
      for (const y of [0.24, 0.48, 0.72]) pen.line(p.dark, 0.05, [-0.15 + y * 0.02, y], [0.17 + y * 0.03, y]);
      pen.disc(p.soft, 0.94, 1.0, 0.13, 0.1, -0.6);
    },
  },
  // Only a hole
  {},
  // One looks out and sees you
  {
    inside: (pen, p) => {
      pen.disc(p.main, 0, 0.28, 0.86, 0.8);
      for (const s of [-1, 1]) {
        pen.poly(p.main, [[s * 0.8, 0.1], [s * 0.76, -0.86], [s * 0.18, -0.42]]);
        pen.poly(p.soft, [[s * 0.7, -0.12], [s * 0.68, -0.62], [s * 0.36, -0.38]]);
        eye(p, pen, s * 0.36, 0.12, 0.25);
        for (const y of [0.42, 0.56]) pen.line(p.dark, 0.035, [s * 0.34, y], [s * 0.78, y + (y - 0.5) * 0.6]);
      }
      pen.poly(p.dark, [[-0.09, 0.4], [0.09, 0.4], [0, 0.5]]);
    },
  },
  // A finger says hello
  {
    outside: (pen, p) => {
      const fold = lerpColor(p.skin, p.look.ink, 0.28);
      pen.limb(p.skin, [[0.1, 0.98], [0.08, 0.4]], [0.36, 0.5]);
      pen.limb(p.skin, [[-0.32, 0.4], [-0.4, -0.2], [-0.36, -0.82]], [0.17, 0.165, 0.15]);
      for (const x of [0.02, 0.27, 0.5]) {
        pen.limb(p.skin, [[x, 0.02 + x * 0.16], [x, 0.36]], [0.135, 0.135]);
        pen.line(fold, 0.035, [x - 0.125, 0.1 + x * 0.16], [x - 0.125, 0.4]);
        pen.arc(fold, 0.035, x, 0.38, 0.12, 0, Math.PI);
      }
      pen.limb(p.skin, [[-0.4, 0.72], [-0.1, 0.62], [0.18, 0.5]], [0.17, 0.15, 0.13]);
      pen.curve(fold, 0.035, [[-0.24, 0.5], [0.0, 0.46], [0.2, 0.37]]);
      for (const s of [-1, 1]) pen.disc(p.look.ink, -0.36 + s * 0.065, -0.76, 0.03);
      pen.arc(p.look.ink, 0.035, -0.365, -0.66, 0.07, 0.1 * Math.PI, 0.9 * Math.PI);
    },
  },
  // The neck of a giraffe, who is looking elsewhere
  {
    inside: (pen, p) => {
      pen.limb(p.main, [[-0.42, 1.3], [-0.2, 0.2], [0.1, -1.3]], [0.5, 0.42, 0.36]);
      for (const [x, y, r] of [[-0.44, 0.62, 0.17], [-0.1, 0.4, 0.14], [-0.26, 0.02, 0.17], [0.1, -0.16, 0.13], [-0.1, -0.5, 0.16], [0.22, -0.62, 0.11]]) pen.poly(p.dark, [0, 1, 2, 3, 4].map((i) => polar(r * (1 + (i % 2) * 0.24), i * TAU / 5 + x * 3, x, y)));
    },
  },
  // An arm that wants something
  {
    inside: (pen, p) => {
      pen.disc(p.main, -0.1, 0.0, 0.7, 0.8);
      for (const s of [-1, 1]) eye(p, pen, -0.1 + s * 0.28, -0.24, 0.2, 1, 1);
    },
    outside: (pen, p) => {
      pen.limb(p.main, [[0.1, 0.5], [0.56, 0.72], [1.04, 0.86], [1.3, 0.5], [1.06, 0.26], [0.92, 0.48]], [0.24, 0.21, 0.16, 0.12, 0.08, 0.04]);
      for (const [x, y, r] of [[0.52, 0.82, 0.07], [0.82, 0.92, 0.06], [1.08, 0.86, 0.05], [1.26, 0.64, 0.04]]) pen.disc(p.soft, x, y, r);
    },
  },
  // An owl, awake
  {
    inside: (pen, p) => {
      pen.disc(p.main, 0, 0.3, 0.92, 1.1);
      for (const s of [-1, 1]) {
        pen.poly(p.main, [[s * 0.86, -0.1], [s * 0.72, -0.9], [s * 0.2, -0.56]]);
        pen.disc(p.soft, s * 0.36, -0.06, 0.38);
        eye(p, pen, s * 0.36, -0.06, 0.24, -s * 0.3, 0);
      }
      pen.poly(p.extra, [[-0.13, 0.08], [0.13, 0.08], [0, 0.36]]);
      for (const [x, y] of [[-0.3, 0.6], [0, 0.6], [0.3, 0.6], [-0.15, 0.8], [0.15, 0.8]]) pen.arc(p.dark, 0.06, x, y, 0.11, 0, Math.PI);
    },
  },
  // Behind this one is the sea
  {
    inside: (pen, p) => {
      const sea = near(p.look, 205, 0.5);
      pen.flat(sea, -1.3, -0.5, 2.6, 2);
      for (let i = -3; i < 4; i++) pen.disc(sea, i * 0.4, -0.5, 0.22, 0.13);
      const fish = distinct(sea, [p.extra, p.main, p.look.pale], 80);
      pen.poly(fish, [[-0.38, 0.22], [-0.86, -0.08], [-0.86, 0.52]]);
      pen.disc(fish, 0.06, 0.22, 0.56, 0.36);
      pen.disc(lerpColor(fish, p.look.pale, 0.4), -0.04, 0.26, 0.16, 0.1, 0.4);
      eye(p, pen, 0.36, 0.14, 0.12, 0.4, 0);
      for (const [x, y, r] of [[0.7, -0.1, 0.07], [0.62, -0.32, 0.05]]) pen.disc(p.look.pale, x, y, r);
    },
  },
  // Somebody has just left
  {
    inside: (pen, p) => {
      pen.disc(p.main, 0.1, 0.42, 0.56, 0.5);
      for (const s of [-1, 1]) pen.disc(p.soft, 0.1 + s * 0.3, 0.86, 0.2, 0.12);
    },
    outside: (pen, p) => {
      pen.limb(p.dark, [[0.1, 0.3], [-0.3, 0.16], [-0.62, 0.7], [-0.96, 1.0], [-0.86, 1.34], [-1.16, 1.42]], [0.06, 0.06, 0.055, 0.05, 0.04, 0.02]);
    },
  },
  // A beak too long for the room
  {
    inside: (pen, p) => {
      pen.disc(p.look.ink, -0.3, 0.06, 0.74, 0.9);
      pen.disc(p.look.pale, -0.14, 0.28, 0.44, 0.5);
      pen.disc(p.main, -0.12, -0.24, 0.24);
      eye(p, pen, -0.12, -0.24, 0.15, 1, 0.4);
    },
    outside: (pen, p) => {
      pen.form(p.extra, (c) => {
        c.moveTo(0.12, -0.16);
        c.bezierCurveTo(0.66, -0.42, 1.4, -0.24, 1.42, 0.42);
        c.bezierCurveTo(1.16, 0.16, 0.7, 0.26, 0.14, 0.28);
        c.closePath();
      });
      pen.form(p.main, (c) => {
        c.moveTo(0.14, 0.08);
        c.bezierCurveTo(0.7, 0.02, 1.2, 0.02, 1.42, 0.42);
        c.bezierCurveTo(1.12, 0.22, 0.7, 0.4, 0.14, 0.34);
        c.closePath();
      });
      pen.disc(p.look.ink, 1.36, 0.28, 0.07, 0.12, -0.4);
    },
  },
  // Many teeth, and very friendly
  {
    inside: (pen, p) => {
      pen.box(p.main, -1.3, -0.3, 2.6, 0.5, 0);
      pen.disc(p.main, -0.3, -0.32, 0.26);
      eye(p, pen, -0.3, -0.34, 0.16, 0.5, 0.2);
      pen.flat(p.dark, -1.3, 0.2, 2.6, 0.5);
      for (let i = -4; i < 5; i++) {
        pen.poly(p.look.pale, [[i * 0.26 - 0.12, 0.18], [i * 0.26 + 0.12, 0.18], [i * 0.26, 0.4]]);
        pen.poly(p.look.pale, [[i * 0.26 + 0.01, 0.6], [i * 0.26 + 0.25, 0.6], [i * 0.26 + 0.13, 0.4]]);
      }
      pen.flat(p.main, -1.3, 0.58, 2.6, 0.8);
      for (const x of [0.62, 0.84]) pen.disc(p.dark, x, -0.18, 0.05);
    },
  },
  // A nose with a moustache
  {
    inside: (pen, p) => pen.disc(p.skin, 0, 0, 1.4),
    outside: (pen, p) => {
      const hair = distinct(p.sheet, [p.dark, p.look.ink], 60);
      for (const s of [-1, 1]) pen.form(hair, (c) => {
        c.moveTo(0, 0.28);
        c.bezierCurveTo(s * 0.4, 0.1, s * 0.86, 0.5, s * 1.3, 0.02);
        c.bezierCurveTo(s * 1.24, 0.74, s * 0.5, 0.92, 0, 0.56);
        c.closePath();
      });
      const nose = lerpColor(p.skin, p.look.ink, 0.14);
      pen.disc(nose, 0, 0.04, 0.34, 0.4);
      for (const s of [-1, 1]) pen.disc(nose, s * 0.28, 0.2, 0.17);
      for (const s of [-1, 1]) pen.disc(p.look.ink, s * 0.44, -0.44, 0.09, 0.12);
    },
  },
  // Looks back, with a spyglass
  {
    inside: (pen, p) => {
      pen.disc(p.skin, -0.34, 0.16, 0.66);
      pen.disc(p.main, -0.4, -0.38, 0.72, 0.36);
      pen.flat(p.main, -1.1, -0.36, 1.5, 0.16);
      pen.arc(p.look.ink, 0.06, -0.36, 0.3, 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
      pen.disc(p.look.ink, -0.6, 0.02, 0.07);
    },
    outside: (pen, p) => {
      pen.poly(p.dark, [[-0.2, -0.08], [-0.16, 0.18], [0.5, 0.24], [0.5, -0.2]]);
      pen.poly(p.extra, [[0.46, -0.24], [0.46, 0.28], [1.12, 0.4], [1.12, -0.36]]);
      pen.disc(p.dark, 1.12, 0.02, 0.17, 0.4);
      pen.disc(p.look.pale, 1.14, 0.02, 0.11, 0.3);
    },
  },
  // Goes in here and comes out here
  {
    inside: (pen, p) => pen.disc(p.dark, 0, 0.9, 0.9, 0.36),
    outside: (pen, p) => {
      const way: Dot[] = [[-0.3, 0.62], [-0.44, 0], [-0.2, -0.7], [0.36, -1.16], [0.98, -0.88], [0.9, -0.34], [0.5, -0.2]];
      pen.limb(p.main, way, [0.2, 0.2, 0.19, 0.18, 0.17, 0.17, 0.2]);
      const spots = sampleLimb(way, [0], 4);
      for (let i = 2; i < spots.length - 4; i += 3) pen.disc(p.soft, spots[i][0], spots[i][1], 0.085);
      pen.disc(p.main, 0.42, -0.18, 0.27, 0.2);
      eye(p, pen, 0.4, -0.26, 0.1, -0.6, 0.4);
      pen.curve(p.extra, 0.045, [[0.18, -0.12], [0.02, -0.08], [-0.08, -0.14]]);
    },
  },
  // Hangs upside down, as always
  {
    inside: (pen, p) => {
      for (const s of [-1, 1]) {
        pen.poly(p.dark, [[s * 0.2, -0.7], [s * 0.96, -0.62], [s * 0.72, 0.1], [s * 0.42, -0.06], [s * 0.2, 0.2]]);
        pen.line(p.dark, 0.08, [s * 0.14, -1.1], [s * 0.14, -0.6]);
        pen.poly(p.main, [[s * 0.4, 0.4], [s * 0.52, 0.94], [s * 0.06, 0.66]]);
      }
      pen.disc(p.main, 0, -0.26, 0.36, 0.5);
      pen.disc(p.main, 0, 0.32, 0.44, 0.4);
      for (const s of [-1, 1]) eye(p, pen, s * 0.18, 0.4, 0.13);
      pen.arc(p.look.ink, 0.05, 0, 0.18, 0.14, 1.1 * Math.PI, 1.9 * Math.PI);
    },
  },
  // Only the ears are ready
  {
    inside: (pen, p) => {
      pen.disc(p.main, 0, 0.98, 0.66, 0.6);
      for (const s of [-1, 1]) eye(p, pen, s * 0.27, 0.68, 0.16, 0, -1);
    },
    outside: (pen, p) => {
      for (const s of [-1, 1]) {
        pen.limb(p.main, s < 0 ? [[-0.24, 0.5], [-0.34, -0.3], [-0.42, -1.16]] : [[0.24, 0.5], [0.36, -0.46], [0.86, -0.5]], [0.17, 0.22, 0.13]);
        pen.limb(p.soft, s < 0 ? [[-0.28, 0.24], [-0.34, -0.3], [-0.4, -0.94]] : [[0.27, 0.24], [0.36, -0.36], [0.66, -0.46]], [0.07, 0.1, 0.05]);
      }
    },
  },
  // The moon wanted to see as well
  {
    inside: (pen, p) => {
      const gold = near(p.look, 50, 0.8);
      pen.disc(gold, 0.16, 0.24, 0.8);
      pen.disc(lerpColor(gold, p.look.ink, 0.12), 0.5, 0.56, 0.16);
      pen.disc(lerpColor(gold, p.look.ink, 0.12), -0.3, 0.68, 0.1);
      for (const s of [-1, 1]) pen.arc(p.look.ink, 0.06, 0.06 + s * 0.26, 0.12, 0.11, 0.1 * Math.PI, 0.9 * Math.PI);
      pen.arc(p.look.ink, 0.06, 0.06, 0.3, 0.18, 0.2 * Math.PI, 0.8 * Math.PI);
      for (const [x, y] of [[-0.62, -0.42], [0.1, -0.78], [0.66, -0.62]]) pen.disc(p.look.pale, x, y, 0.06);
    },
  },
];

/** A small one who has brought his own hole */
function bringer(pen: Pen, p: Paint) {
  pen.disc(withAlpha(p.look.ink, 0.12), 0.1, 0.92, 0.8, 0.08);
  pen.disc(p.room, 0.5, 0.2, 0.36, 0.62, 0.12);
  pen.disc(p.main, -0.24, 0.1, 0.4, 0.5);
  for (const [x, y] of [[-0.42, 0.88], [-0.08, 0.88]]) {
    pen.line(p.main, 0.12, [x + 0.02, 0.48], [x, y - 0.04]);
    pen.disc(p.main, x + 0.05, y - 0.02, 0.13, 0.07);
  }
  pen.limb(p.main, [[-0.02, 0.16], [0.26, 0.42], [0.46, 0.3]], [0.08, 0.07, 0.07]);
  for (const s of [-1, 1]) {
    pen.limb(p.main, [[-0.24 + s * 0.12, -0.3], [-0.24 + s * 0.22, -0.62]], [0.05, 0.03]);
    pen.disc(p.extra, -0.24 + s * 0.23, -0.66, 0.08);
    eye(p, pen, -0.2 + s * 0.15, -0.06, 0.12, 0.6, 0);
  }
  pen.arc(p.look.ink, 0.045, -0.18, 0.12, 0.11, 0.1 * Math.PI, 0.9 * Math.PI);
}

// scheme-mode: semantic — bg is the paper, foregrounds for who is behind it
export const paperHolePeepers: PatternGenerator = {
  name: 'paper-hole-peepers',
  displayName: 'Paper Hole Peepers',
  description:
    'A sheet of paper has holes, and somebody is behind each of them: here an eye, there a trunk, one hole is only a hole, one looks out and sees you, a finger says hello, and a small one has brought his own hole.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const holeSize = getParam(options, paramDefs, 'holeSize');
    const peepers = getParam(options, paramDefs, 'peepers');
    const order = getParam(options, paramDefs, 'order');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.28, 66);
    const [slideX, slideY] = rolls(forkRand(rand), 2);
    const peeperOf = dealer(forkRand(rand), PEEPERS.length + 1);
    const holeAt = forkPlaces(rand);

    const sheet = night ? lerpColor(bg, pale, 0.07) : bg;
    const shade = lerpColor(sheet, ink, night ? 0.5 : 0.22);
    ctx.fillStyle = sheet;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [stepX, stepY] = [1.16, 1.04];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY];
    const colors = brights.map((color) => toned(look, color, night ? 0.6 : 0.52));

    for (const row of span(-halfH, halfH, stepY, offY, 1)) for (const col of span(-halfW, halfW, stepX, offX, 1)) {
      const own = holeAt(col, row);
      const [dx, dy, size, shape, turn, hue, home, mirror, tone, wobble] = rolls(own, 10);
      const loose = 1 - order;
      const x = offX + (col + wrap(row, 2) * 0.5 + (dx - 0.5) * 0.3 * loose) * stepX;
      const y = offY + (row + (dy - 0.5) * 0.3 * loose) * stepY;
      const r = (0.35 + (size - 0.5) * 0.12 * (0.4 + loose * 0.6)) * holeSize;
      if (Math.abs(x) > halfW + r * 1.6 || Math.abs(y) > halfH + r * 1.6) continue;
      const pickAt = Math.floor(hue * colors.length);
      const [skinRoll] = rolls(own, 1);
      const roomBase = night ? lerpColor(ink, colors[wrap(pickAt + 2, colors.length)], 0.2) : lerpColor(ink, colors[wrap(pickAt + 2, colors.length)], 0.34);
      const room = distinct(sheet, [tone < 0.35 ? lerpColor(colors[wrap(pickAt + 1, colors.length)], pale, 0.45) : roomBase, roomBase, ink, lerpColor(ink, pale, 0.3)], 50);
      const main = distinct(room, [colors[pickAt], ...colors, lerpColor(pale, ink, 0.4), pale], 75);
      const paint: Paint = {
        look,
        sheet,
        room,
        main,
        soft: lerpColor(main, pale, 0.5),
        dark: lerpColor(main, ink, 0.42),
        extra: distinct(main, [colors[wrap(pickAt + 1, colors.length)], ...colors, pale], 80),
        skin: distinct(room, [look.skins[Math.floor(skinRoll * look.skins.length)], ...look.skins, pale], 60),
      };
      const which = peeperOf(col + row * 5);
      const angle = (turn - 0.5) * 0.5 * (0.3 + loose * 0.7);
      if (which === PEEPERS.length) {
        // The own hole needs clear paper around it
        pen.at(x, y, r * 1.04, (p) => bringer(p, { ...paint, main: distinct(sheet, [colors[pickAt], ...colors, ink, pale], 75) }), angle * 0.3, mirror < 0.5);
        continue;
      }
      const cut = (c: Ctx) => {
        if (shape < 0.45) {
          c.moveTo(1, 0);
          c.arc(0, 0, 1, 0, TAU);
        } else if (shape < 0.72) c.roundRect(-0.9, -0.9, 1.8, 1.8, 0.05);
        else {
          // Torn by hand
          for (let i = 0; i < 26; i++) {
            const far = 0.93 + 0.1 * Math.sin(i * 2.4 + wobble * 9) + 0.07 * Math.sin(i * 1.3 + wobble * 20);
            c.lineTo(...polar(far, (i / 26) * TAU, 0, 0));
          }
          c.closePath();
        }
      };
      pen.at(x, y, r, (p) => {
        if (shape >= 0.72) {
          // The torn edge shows the white inside of the paper
          p.at(0, 0, 1.09, (q) => q.form(lerpColor(sheet, pale, night ? 0.45 : 0.85), cut), wobble);
        }
        p.form(shade, cut);
        p.clip(cut, () => {
          p.at(0.05, 0.075, 1, (q) => q.form(room, cut));
          if (home < peepers) p.at(0, 0, 1, (q) => PEEPERS[which].inside?.(q, paint), -angle * 0.5, mirror < 0.5);
          // The paper throws a thin shadow on everything behind it
          ctx.fillStyle = withAlpha(ink, 0.26);
          ctx.beginPath();
          ctx.rect(-2, -2, 4, 4);
          ctx.save();
          ctx.translate(0.05, 0.075);
          cut(ctx);
          ctx.restore();
          ctx.fill('evenodd');
        });
        if (home < peepers) p.at(0, 0, 1, (q) => PEEPERS[which].outside?.(q, paint), -angle * 0.5, mirror < 0.5);
      }, angle);
    }
    ctx.restore();
  },
};
