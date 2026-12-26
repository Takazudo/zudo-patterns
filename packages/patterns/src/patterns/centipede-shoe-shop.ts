import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'centipedeSize', label: 'Centipede Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shoes', label: 'Shoes (bare feet to every foot shod)', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'patience', label: 'Patience (empty shop to a long day)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

// ── Shoes. The heel is at x = -0.5, the toe at 0.5, the sole at y = 0, the leg comes in at x = -0.22. ─────────

interface Pair {
  main: string;
  trim: string;
  more: string;
  sole: string;
}
type Shoe = (pen: Pen, pair: Pair) => void;

const TOES = {
  round: [[0.12, -0.36], [0.5, -0.36], [0.5, -0.06]],
  sharp: [[0.14, -0.2], [0.42, -0.17], [0.6, -0.05]],
  slim: [[0.12, -0.24], [0.44, -0.24], [0.5, -0.06]],
  wide: [[0.06, -0.5], [0.58, -0.46], [0.54, -0.06]],
} as const;
/** The upper of a shoe that ends at height `h` */
const upper = (h: number, toe: keyof typeof TOES = 'round', low = 0.05) => (c: Ctx) => {
  const [a, b, d] = TOES[toe];
  const neck = Math.min(h, 0.38);
  c.moveTo(-0.46, -low);
  c.quadraticCurveTo(-0.5, -0.2, h > 0.4 ? -0.42 : -0.45, -h);
  c.lineTo(h > 0.4 ? 0.02 : -0.02, -h);
  c.quadraticCurveTo(h > 0.4 ? 0 : 0.02, -neck, 0.08, -neck * 0.84);
  c.bezierCurveTo(a[0], a[1], b[0], b[1], d[0], -low);
  c.closePath();
};
const flatSole = (pen: Pen, color: string, thick = 0.08, toe = 0.52) => pen.box(color, -0.49, -thick, toe + 0.49, thick, [0.03, 0.05, 0.04, 0.03], 0.02);
const heeled = (pen: Pen, color: string, tall: number, wide: number) => {
  pen.poly(color, [[-0.47, -tall - 0.03], [-0.47 + wide, -tall - 0.03], [-0.45 + wide * 0.75, 0], [-0.45, 0]], 0.02);
};
const laces = (pen: Pen, color: string, spots: readonly Dot[]) => {
  for (const [x, y] of spots) pen.line(color, 0.035, [x - 0.07, y - 0.02], [x + 0.06, y + 0.04]);
};
const pump = (tall: number, wide: number): Shoe => (pen, { main, trim, sole }) => {
  heeled(pen, sole, tall, wide);
  pen.form(main, (c) => {
    c.moveTo(-0.47, -tall - 0.02);
    c.quadraticCurveTo(-0.5, -tall - 0.2, -0.44, -tall - 0.26);
    c.quadraticCurveTo(-0.1, -tall * 0.6 - 0.02, 0.14, -0.2);
    c.quadraticCurveTo(0.5, -0.2, 0.56, 0);
    c.lineTo(0.12, 0);
    c.quadraticCurveTo(-0.12, -0.02, -0.28, -tall);
    c.closePath();
  });
  pen.ball(trim, 0.27, -0.17, 0.07, 0.05, 0, 0.015);
};

const SHOES: readonly Shoe[] = [
  // Trainers
  (pen, { main, trim, sole }) => {
    pen.form(main, upper(0.36));
    pen.facet(trim, [-0.24, -0.06], [-0.1, -0.06], [0.06, -0.26], [-0.02, -0.28]);
    laces(pen, sole, [[0.07, -0.28], [0.16, -0.24]]);
    flatSole(pen, sole, 0.09);
  },
  // Rubber boots
  (pen, { main, trim, sole }) => {
    pen.form(main, upper(0.86, 'wide'));
    pen.box(trim, -0.46, -0.9, 0.52, 0.12, 0.03);
    pen.curve(light(pen.look, main, 0.6), 0.045, [[-0.3, -0.7], [-0.31, -0.45], [-0.3, -0.3]]);
    flatSole(pen, sole, 0.09);
  },
  // Ballet slippers
  (pen, { trim }) => {
    const silk = lerpColor(near(pen.look, 350, 0.78), trim, 0.18);
    pen.form(silk, upper(0.2, 'slim', 0));
    pen.line(silk, 0.05, [-0.38, -0.2], [-0.06, -0.42]);
    pen.line(silk, 0.05, [-0.04, -0.2], [-0.36, -0.42]);
    pen.line(silk, 0.05, [-0.36, -0.44], [-0.06, -0.58]);
    pen.ball(silk, -0.02, -0.58, 0.08, 0.05, 0.5, 0.02);
    pen.disc(deep(pen.look, silk, 0.25), 0.4, -0.05, 0.1, 0.04);
  },
  // Cowboy boots
  (pen, { main, trim, sole }) => {
    heeled(pen, sole, 0.13, 0.2);
    pen.form(main, upper(0.8, 'sharp', 0.06));
    pen.facet(light(pen.look, main, 0.1), [-0.4, -0.82], [-0.2, -0.7], [0, -0.82]);
    pen.curve(trim, 0.035, [[-0.34, -0.66], [-0.2, -0.45], [-0.08, -0.66]]);
    pen.curve(trim, 0.035, [[-0.34, -0.52], [-0.2, -0.32], [-0.08, -0.52]]);
    pen.line(sole, 0.05, [-0.2, -0.04], [0.56, -0.02]);
  },
  // Clogs
  (pen, { main, trim }) => {
    const wood = near(pen.look, 40, 0.66);
    pen.form(lerpColor(wood, main, 0.35), (c) => {
      c.moveTo(-0.48, 0);
      c.quadraticCurveTo(-0.54, -0.26, -0.42, -0.34);
      c.quadraticCurveTo(-0.2, -0.26, 0, -0.38);
      c.quadraticCurveTo(0.36, -0.36, 0.62, -0.42);
      c.quadraticCurveTo(0.56, -0.02, 0.3, 0);
      c.closePath();
    });
    for (let i = 0; i < 5; i++) pen.disc(trim, ...polar(0.075, (i / 5) * TAU, 0.24, -0.2), 0.045);
    pen.disc(pen.look.pale, 0.24, -0.2, 0.04);
  },
  // Red shoes for dancing
  pump(0.24, 0.13),
  // Roller skates
  (pen, { main, trim, more, sole }) => {
    pen.form(main, (c) => {
      c.save();
      c.translate(0, -0.16);
      upper(0.5)(c);
      c.restore();
    });
    laces(pen, sole, [[0.02, -0.56], [0.08, -0.46], [0.16, -0.4]]);
    pen.box(sole, -0.46, -0.22, 0.94, 0.06, 0.02, 0.02);
    for (const x of [-0.32, 0.32]) {
      pen.ball(trim, x, -0.08, 0.11, 0.11, 0, 0.02);
      pen.disc(more, x, -0.08, 0.04);
    }
  },
  // Sandals
  (pen, { main, sole }) => {
    pen.limb(pen.look.skins[1], [[-0.24, -0.3], [-0.2, -0.16], [0.36, -0.13]], [0.12, 0.12, 0.09]);
    pen.line(main, 0.07, [-0.42, -0.08], [-0.34, -0.34], [-0.06, -0.3]);
    pen.line(main, 0.09, [0.06, -0.08], [0.14, -0.26]);
    pen.line(main, 0.09, [0.28, -0.08], [0.34, -0.23]);
    flatSole(pen, sole, 0.1);
  },
  // Two-tone brogues
  (pen, { main, trim, sole }) => {
    heeled(pen, sole, 0.06, 0.24);
    pen.form(trim, upper(0.34, 'slim', 0.07));
    pen.clip(upper(0.34, 'slim', 0.07), () => {
      pen.disc(main, 0.44, -0.08, 0.2, 0.2);
      pen.disc(main, -0.46, -0.1, 0.16, 0.22);
    });
    laces(pen, sole, [[0.06, -0.26], [0.13, -0.22]]);
    pen.line(sole, 0.06, [-0.46, -0.05], [0.5, -0.04]);
  },
  // Slippers with long ears
  (pen, { main }) => {
    const fur = light(pen.look, main, 0.72);
    pen.limb(fur, [[0.2, -0.36], [0.04, -0.56], [-0.08, -0.5]], [0.05, 0.07, 0.03]);
    pen.limb(fur, [[0.24, -0.36], [0.2, -0.6], [0.1, -0.68]], [0.05, 0.07, 0.03]);
    pen.form(fur, upper(0.26, 'wide', 0));
    pen.disc(pen.look.ink, 0.26, -0.24, 0.032);
    pen.disc(near(pen.look, 350, 0.6), 0.48, -0.18, 0.045);
    pen.disc(withAlpha(near(pen.look, 350, 0.6), 0.5), 0.34, -0.13, 0.06, 0.04);
  },
  // Shoes with a curled toe and a bell
  (pen, { main, trim, more }) => {
    pen.limb(main, [[0.2, -0.12], [0.5, -0.06], [0.64, -0.22], [0.52, -0.36], [0.42, -0.28]], [0.13, 0.08, 0.05, 0.035, 0.02]);
    pen.form(main, upper(0.4, 'slim', 0));
    pen.poly(trim, [[-0.52, -0.4], [-0.42, -0.24], [-0.32, -0.4], [-0.22, -0.24], [-0.12, -0.4], [-0.03, -0.24], [0.06, -0.4]], 0.02);
    pen.ball(more, 0.42, -0.26, 0.07, 0.07, 0, 0.02);
  },
  // Football boots
  (pen, { main, trim, sole }) => {
    for (const x of [-0.38, -0.24, 0.12, 0.26, 0.4]) pen.facet(sole, [x - 0.05, -0.12], [x + 0.05, -0.12], [x + 0.025, 0], [x - 0.025, 0]);
    pen.form(main, upper(0.36, 'slim', 0.1));
    for (const x of [-0.12, 0, 0.12]) pen.line(trim, 0.045, [x - 0.1, -0.12], [x, -0.24]);
    pen.line(sole, 0.05, [-0.44, -0.1], [0.48, -0.1]);
  },
  // Winter boots with fur
  (pen, { main, trim, sole }) => {
    pen.form(main, upper(0.6, 'wide'));
    for (let i = 0; i < 4; i++) pen.ball(light(pen.look, trim, 0.7), -0.42 + i * 0.15, -0.62, 0.1, 0.09, 0, 0.015);
    laces(pen, trim, [[0.0, -0.46], [0.05, -0.37], [0.13, -0.33]]);
    flatSole(pen, sole, 0.12, 0.54);
  },
  // One strap and a button
  (pen, { main, trim }) => {
    pen.disc(pen.look.pale, -0.12, -0.2, 0.2, 0.12);
    pen.form(main, (c) => {
      c.moveTo(-0.47, 0);
      c.quadraticCurveTo(-0.52, -0.24, -0.44, -0.32);
      c.quadraticCurveTo(-0.3, -0.12, 0.1, -0.16);
      c.quadraticCurveTo(0.2, -0.3, 0.38, -0.24);
      c.quadraticCurveTo(0.54, -0.16, 0.52, 0);
      c.closePath();
    });
    pen.line(main, 0.075, [-0.28, -0.14], [-0.14, -0.34], [0.04, -0.14]);
    pen.disc(trim, 0.0, -0.2, 0.045);
  },
  // Flippers
  (pen, { main, trim }) => {
    pen.poly(main, [[-0.2, -0.2], [0.24, -0.16], [0.82, -0.03], [0.84, 0], [-0.4, 0]]);
    pen.form(main, upper(0.26, 'slim', 0));
    for (const y of [0.05, 0.09]) pen.line(trim, 0.03, [0.28, -y * 1.3 - 0.02], [0.74, -y * 0.5]);
  },
  // Walking boots
  (pen, { main, trim, more, sole }) => {
    pen.form(main, upper(0.56));
    pen.line(more, 0.09, [-0.4, -0.56], [0, -0.56]);
    laces(pen, trim, [[0.0, -0.46], [0.03, -0.37], [0.1, -0.31], [0.19, -0.27]]);
    for (const x of [-0.44, -0.28, -0.12, 0.04, 0.2, 0.36]) pen.flat(sole, x, -0.08, 0.1, 0.08);
    pen.box(sole, -0.49, -0.12, 1.02, 0.07, 0.02, 0.02);
  },
  // Flip-flops
  (pen, { main, trim }) => {
    pen.limb(pen.look.skins[3], [[-0.24, -0.3], [-0.22, -0.14], [0.36, -0.12]], [0.12, 0.12, 0.09]);
    pen.line(trim, 0.06, [-0.12, -0.07], [0.12, -0.24], [0.34, -0.08]);
    pen.box(main, -0.5, -0.08, 1.02, 0.08, 0.04, 0.02);
  },
  // Platform shoes
  (pen, { main, trim, more }) => {
    pen.poly(trim, [[-0.47, -0.26], [0.5, -0.2], [0.5, 0], [0.06, 0], [-0.08, -0.1], [-0.18, -0.1], [-0.22, 0], [-0.47, 0]], 0.02);
    pen.line(more, 0.045, [-0.45, -0.14], [-0.2, -0.13]);
    pen.line(more, 0.045, [0.06, -0.1], [0.48, -0.1]);
    pen.at(0, -0.2, 1, (top) => top.form(main, upper(0.34, 'round', 0)));
  },
  // Space boots
  (pen, { main, trim, sole }) => {
    const suit = light(pen.look, main, 0.8);
    pen.form(suit, upper(0.66, 'wide'));
    for (const y of [0.24, 0.4, 0.56]) pen.line(trim, 0.05, [-0.43, -y], [0, -y]);
    pen.disc(trim, 0.28, -0.24, 0.07);
    flatSole(pen, sole, 0.13, 0.56);
  },
  // Loafers with tassels
  (pen, { main, trim, sole }) => {
    heeled(pen, sole, 0.05, 0.24);
    pen.form(main, upper(0.27, 'slim', 0.06));
    pen.line(trim, 0.06, [0.04, -0.13], [0.2, -0.24]);
    pen.limb(trim, [[0.18, -0.22], [0.27, -0.14]], [0.03, 0.05], 0.015);
    pen.line(sole, 0.05, [-0.46, -0.04], [0.5, -0.03]);
  },
  // High basketball boots
  (pen, { main, trim, sole }) => {
    pen.form(main, upper(0.62));
    pen.ball(trim, -0.22, -0.4, 0.1, 0.1, 0, 0);
    pen.disc(sole, 0.42, -0.14, 0.1, 0.1);
    laces(pen, sole, [[-0.02, -0.52], [-0.01, -0.42], [0.05, -0.33], [0.14, -0.28]]);
    flatSole(pen, sole, 0.09);
    pen.line(trim, 0.02, [-0.46, -0.05], [0.48, -0.05]);
  },
  // Skates for the ice
  (pen, { main, trim, more }) => {
    pen.at(0, -0.16, 1, (boot) => boot.form(light(boot.look, main, 0.62), upper(0.56, 'slim', 0)));
    laces(pen, trim, [[-0.02, -0.6], [0.0, -0.5], [0.08, -0.42]]);
    for (const x of [-0.3, 0.26]) pen.flat(more, x - 0.03, -0.18, 0.06, 0.16);
    pen.curve(lerpColor(pen.look.ink, pen.look.pale, 0.55), 0.055, [[-0.48, -0.03], [0.4, -0.02], [0.56, -0.12]]);
  },
  // Felt shoes with a bobble
  (pen, { main, trim }) => {
    pen.form(main, upper(0.32, 'wide', 0));
    pen.line(light(pen.look, trim, 0.3), 0.1, [-0.43, -0.3], [-0.03, -0.32]);
    pen.ball(trim, 0.2, -0.36, 0.12, 0.12, 0, 0.02);
  },
  // Boots with buttons
  (pen, { main, trim, sole }) => {
    heeled(pen, sole, 0.14, 0.16);
    pen.form(light(pen.look, main, 0.62), upper(0.74, 'slim', 0.06));
    pen.clip(upper(0.74, 'slim', 0.06), () => {
      pen.facet(main, [-0.6, -0.3], [0, -0.28], [0.3, -0.4], [0.7, 0], [-0.6, 0]);
    });
    for (const y of [0.34, 0.45, 0.56, 0.67]) pen.disc(trim, -0.12, -y, 0.035);
    pen.line(sole, 0.05, [-0.2, -0.04], [0.5, -0.03]);
  },
  // Rubber clogs with holes
  (pen, { main }) => {
    pen.form(main, upper(0.28, 'wide', 0));
    for (const [x, y] of [[0.16, 0.3], [0.28, 0.32], [0.22, 0.22], [0.34, 0.24], [0.42, 0.16], [0.3, 0.14]] as Dot[]) pen.disc(deep(pen.look, main, 0.6), x, -y, 0.032);
    pen.line(deep(pen.look, main, 0.25), 0.07, [-0.44, -0.24], [0.02, -0.2]);
  },
  // An iron foot from a suit of armour
  (pen, { trim }) => {
    const iron = lerpColor(lerpColor(pen.look.ink, pen.look.pale, 0.62), trim, 0.12);
    pen.form(iron, upper(0.64, 'sharp', 0));
    for (const x of [0.08, 0.2, 0.32, 0.44]) pen.curve(deep(pen.look, iron, 0.5), 0.025, [[x, -0.02], [x - 0.06, -0.12], [x - 0.02, -0.26]]);
    pen.ball(trim, -0.22, -0.34, 0.05, 0.05, 0, 0.015);
    pen.line(light(pen.look, iron, 0.6), 0.035, [-0.32, -0.56], [-0.33, -0.44]);
  },
  // Shoes with a big bow
  (pen, { main, trim, sole }) => {
    pen.form(main, upper(0.24, 'round', 0.03));
    for (const side of [-1, 1]) pen.blob(trim, [[0.2, -0.27], [0.2 + side * 0.18, -0.4], [0.2 + side * 0.2, -0.18]], 0.02);
    pen.ball(trim, 0.2, -0.27, 0.04, 0.04, 0, 0.015);
    pen.line(sole, 0.05, [-0.46, -0.02], [0.5, -0.02]);
  },
  // Moccasins with a fringe
  (pen, { trim, main }) => {
    const hide = lerpColor(near(pen.look, 28, 0.5), main, 0.25);
    pen.form(hide, upper(0.4, 'round', 0));
    for (let i = 0; i < 6; i++) pen.line(light(pen.look, hide, 0.4), 0.03, [-0.42 + i * 0.08, -0.38], [-0.43 + i * 0.08, -0.22]);
    pen.arc(trim, 0.035, 0.24, -0.16, 0.12, 1.1 * Math.PI, 2 * Math.PI);
  },
  // Striped plimsolls
  (pen, { main, trim, sole }) => {
    pen.form(main, upper(0.3));
    pen.clip(upper(0.3), () => {
      for (const x of [-0.4, -0.2, 0, 0.2, 0.4]) pen.line(trim, 0.08, [x, -0.6], [x, 0]);
    });
    flatSole(pen, sole, 0.08);
  },
  // Tall boots with thin heels
  (pen, { main, trim, sole }) => {
    pen.poly(sole, [[-0.46, -0.26], [-0.3, -0.24], [-0.4, 0], [-0.45, 0]], 0.015);
    pen.form(main, (c) => {
      c.moveTo(-0.47, -0.2);
      c.lineTo(-0.42, -0.94);
      c.lineTo(0, -0.94);
      c.quadraticCurveTo(-0.08, -0.5, 0.02, -0.34);
      c.quadraticCurveTo(0.42, -0.2, 0.56, 0);
      c.lineTo(0.14, 0);
      c.quadraticCurveTo(-0.1, -0.06, -0.26, -0.24);
      c.closePath();
    });
    pen.line(trim, 0.05, [-0.42, -0.86], [-0.01, -0.86]);
    pen.line(trim, 0.03, [-0.32, -0.8], [-0.33, -0.34]);
  },
  // Rope soles with ribbons
  (pen, { main, trim }) => {
    const rope = near(pen.look, 42, 0.74);
    pen.form(main, upper(0.24, 'round', 0.04));
    pen.line(trim, 0.04, [-0.4, -0.24], [-0.06, -0.44]);
    pen.line(trim, 0.04, [-0.02, -0.22], [-0.38, -0.44]);
    pen.box(rope, -0.49, -0.1, 1.02, 0.1, 0.04, 0.02);
    for (let i = 0; i < 9; i++) pen.line(deep(pen.look, rope, 0.4), 0.02, [-0.42 + i * 0.105, -0.08], [-0.46 + i * 0.105, -0.02]);
  },
];
const BALLET = 2;
const CLOG = 4;

/** A foot that still waits: bare, or in a sock with a hole */
function drawFoot(pen: Pen, color: string, skin: string, sock: boolean) {
  pen.limb(sock ? color : skin, [[-0.24, -0.42], [-0.24, -0.14], [0.3, -0.11]], [0.1, 0.13, 0.11]);
  if (sock) {
    pen.disc(skin, 0.33, -0.12, 0.065);
    pen.line(pen.look.pale, 0.05, [-0.34, -0.36], [-0.14, -0.36]);
  } else for (let i = 0; i < 3; i++) pen.ball(skin, 0.3 + i * 0.075, -0.04 - i * 0.01, 0.05, 0.05, 0, 0.015);
}

// ── The bodies. Each is five units long, with the head at the right end. ─────────

const LONG = 5.5;
const TALL = 2.12;
const RING = 0.35;
const WAYS: readonly (readonly Dot[])[] = [
  [[0.1, -0.56], [0.5, -0.66], [1.15, -1.36], [1.8, -1.22], [2.35, -0.66], [2.85, -0.62], [3.4, -1.24], [4.0, -1.42], [4.5, -0.98], [4.98, -1.12]],
  [[0.12, -1.0], [0.42, -0.6], [0.95, -0.62], [1.6, -1.16], [2.3, -1.5], [3.05, -1.36], [3.55, -0.78], [4.05, -0.6], [4.5, -0.92], [4.92, -1.5]],
  [[0.1, -0.6], [0.55, -0.8], [0.98, -1.4], [1.5, -1.4], [1.9, -0.78], [2.4, -0.62], [2.85, -1.02], [3.3, -1.46], [3.85, -1.3], [4.25, -0.78], [4.66, -0.72], [5.0, -1.08]],
  [[0.12, -1.3], [0.7, -1.46], [1.25, -1.0], [1.7, -0.62], [2.3, -0.64], [2.9, -1.16], [3.6, -1.5], [4.2, -1.16], [4.6, -0.84], [4.98, -1.06]],
];
/** Rings at even steps along a way: place and heading */
const RINGS = WAYS.map((way) => {
  const line = sampleLimb(way, [0], 16);
  const rings: [number, number, number][] = [];
  let [run, next] = [0, 0.1];
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const step = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (next <= run + step) {
      const t = (next - run) / step;
      rings.push([mix(a[0], b[0], t), mix(a[1], b[1], t), Math.atan2(b[1] - a[1], b[0] - a[0])]);
      next += RING;
    }
    run += step;
  }
  return rings;
});
/** Where there is room under the body, for each of the ways, and where there is room above it */
const UNDER: readonly (readonly number[])[] = [[1.4, 3.72], [2.4], [1.22, 3.44], [0.5, 3.3]];
const ABOVE: readonly (readonly number[])[] = [[2.6], [0.75, 3.95], [2.18, 4.4], [1.95]];

type Hat = (pen: Pen, color: string, trim: string) => void;
/** Hats sit on a head with a radius of one */
const HATS: readonly Hat[] = [
  // A top hat with a feather
  (pen, color, trim) => {
    pen.limb(trim, [[0.5, -1.1], [0.95, -1.9], [0.7, -2.5]], [0.08, 0.2, 0.05], 0.05);
    pen.box(color, -0.6, -2.1, 1.2, 1.3, 0.1, 0.09);
    pen.flat(trim, -0.6, -1.25, 1.2, 0.26);
    pen.ball(color, 0, -0.84, 1.12, 0.2, 0, 0.09);
  },
  // A straw hat with cherries
  (pen, color, trim) => {
    pen.ball(color, 0, -0.8, 1.5, 0.3, 0, 0.09);
    pen.form(color, (c) => c.ellipse(0, -0.86, 0.76, 0.76, 0, Math.PI, TAU), 0.09);
    pen.line(trim, 0.2, [-0.72, -0.96], [0.72, -0.96]);
    for (const x of [0.4, 0.75]) pen.ball(near(pen.look, 0, 0.42), x, -1.1, 0.2, 0.2, 0, 0.06);
  },
  // A knitted hat
  (pen, color, trim) => {
    pen.ball(trim, 0, -1.92, 0.34, 0.34, 0, 0.09);
    pen.form(color, (c) => c.ellipse(0, -0.7, 0.92, 1.1, 0, Math.PI, TAU), 0.09);
    for (const x of [-0.45, 0, 0.45]) pen.line(trim, 0.1, [x * 0.8, -1.6], [x, -1]);
    pen.box(trim, -1.02, -0.98, 2.04, 0.4, 0.18, 0.09);
  },
  // A bowler hat
  (pen, color, trim) => {
    pen.form(color, (c) => c.ellipse(0, -0.86, 0.8, 0.9, 0, Math.PI, TAU), 0.09);
    pen.line(trim, 0.2, [-0.76, -0.98], [0.76, -0.98]);
    pen.ball(color, 0, -0.8, 1.16, 0.18, 0, 0.09);
  },
  // A beret
  (pen, color, trim) => {
    pen.line(color, 0.14, [-0.1, -1.4], [-0.02, -1.7]);
    pen.ball(color, -0.2, -1.04, 1.2, 0.46, -0.16, 0.09);
    pen.line(trim, 0.14, [-0.7, -0.68], [0.76, -0.78]);
  },
  // A pointed hat with a tassel
  (pen, color, trim) => {
    pen.poly(color, [[-0.78, -0.72], [0.1, -2.3], [0.8, -0.72]], 0.09);
    pen.ball(trim, 0.1, -2.3, 0.24, 0.24, 0, 0.07);
    for (const [x, y] of [[-0.3, -1], [0.2, -1.1], [0.05, -1.6]] as Dot[]) pen.disc(trim, x, y, 0.13);
  },
];

interface Scene {
  pen: Pen;
  own: readonly number[];
  color: (index: number) => string;
  pair: (index: number) => Pair;
  wall: string;
  wood: string;
  first: number;
}
const wear = ({ pair }: Scene, pen: Pen, kind: number, x: number, y: number, size: number, tone: number, turn = 0, mirror = false, dim = false) => {
  const own = pair(tone);
  // Shoes on the far side stand in the shadow of the body
  const shaded = (color: string) => (dim ? deep(pen.look, color, 0.3) : color);
  pen.at(x, y, size, (foot) => SHOES[wrap(kind, SHOES.length)](foot, { main: shaded(own.main), trim: shaded(own.trim), more: shaded(own.more), sole: shaded(own.sole) }), turn, mirror, 0.045);
};

function drawCentipede(scene: Scene, way: number, seat: number, shod: number) {
  const { pen, own, color, first } = scene;
  const { look } = pen;
  const rings = RINGS[way];
  const [coat, band] = [color(seat), distinct(color(seat), [light(look, color(seat), 0.62), color(seat + 1), look.pale], 70)];
  const last = rings.length - 1;
  const slippers = own[6] < 0.34 ? 4 + Math.floor(own[7] * 5) : -9;
  const rows = [
    { shift: RING / 2, far: 0.3, dim: true },
    { shift: 0, far: 0.43, dim: false },
  ];
  for (const { shift, far, dim } of rows) for (let i = 1; i <= last - 1; i++) {
    const [x0, y0, turn] = rings[i];
    const x = x0 + Math.cos(turn) * shift;
    const y = y0 + Math.sin(turn) * shift;
    // Legs stand out from the belly, and hang a little
    const lean = Math.PI / 2 + turn * 0.4;
    const swing = (((i * 0.755 + (dim ? 0.3 : 0)) % 1) - 0.5) * 0.24;
    const [fx, fy] = polar(far + 0.02, lean + swing, x, y);
    const sock = color(i + (dim ? 3 : 1));
    const number = i * 2 + (dim ? 1 : 0);
    const kind = number * 7 + seat * 5 + first;
    const dressed = ((number * 0.755 + own[3]) % 1) < shod;
    const tilt = (lean - Math.PI / 2) * 0.9 + swing * 0.8;
    const size = dim ? 0.29 : 0.34;
    // The leg meets the shoe at its heel
    const ankle: Dot = [fx - Math.cos(tilt) * 0.22 * size + Math.sin(tilt) * 0.2 * size, fy - Math.sin(tilt) * 0.22 * size - Math.cos(tilt) * 0.2 * size];
    pen.limb(dim ? deep(look, coat, 0.3) : deep(look, coat, 0.1), [[x, y], between([x, y], ankle, 0.5), ankle], [0.045, 0.036, 0.034], 0.014);
    if (dressed) wear(scene, pen, Math.abs(i - slippers) < 3 ? BALLET : kind, fx, fy, size, i + (dim ? 2 : 0) + seat, tilt, false, dim);
    else pen.at(fx, fy, size, (foot) => drawFoot(foot, sock, look.skins[wrap(seat, 5)], number % 3 !== 0), tilt, false, 0.045);
  }
  // The body: a round tube with a band at every ring
  const [xs, ys] = [rings.map((r) => r[0]), rings.map((r) => r[1])];
  const spine = rings.map((_, i): Dot => [xs[i], ys[i]]);
  const thick = spine.map((_, i) => (i === 0 ? 0.075 : i === 1 ? 0.13 : 0.17));
  pen.limb(coat, spine, thick, 0.035);
  rings.forEach(([x, y, turn], i) => {
    if (i === 0) return;
    const w = thick[i];
    const across = (at: number, along: number): Dot => [x + Math.cos(turn) * along + Math.sin(turn) * at * w, y + Math.sin(turn) * along - Math.cos(turn) * at * w];
    const wide = 0.052;
    const kind = wrap(seat, 4);
    if (kind === 0 || kind === 3) pen.form(band, (c) => {
      c.moveTo(...across(0.97, -wide));
      c.quadraticCurveTo(...across(0, wide * 0.4), ...across(-0.97, -wide));
      c.lineTo(...across(-0.97, wide));
      c.quadraticCurveTo(...across(0, wide * 2.4), ...across(0.97, wide));
      c.closePath();
    }, 0);
    if (kind === 1) pen.disc(band, ...across(0.1, 0), 0.07);
    if (kind === 2) pen.facet(band, across(0.92, -0.1), across(0.92, 0.1), across(-0.2, 0));
    pen.curve(deep(look, coat, 0.42), 0.018, [across(0.95, -RING / 2), across(0, -RING / 2 + 0.05), across(-0.95, -RING / 2)]);
  });
  pen.curve(withAlpha(look.pale, 0.42), 0.036, spine.slice(1).map(([x, y], i): Dot => [x + Math.sin(rings[i + 1][2]) * 0.105, y - Math.cos(rings[i + 1][2]) * 0.105]));
  // The head
  const [hx, hy] = spine[last];
  pen.at(hx + 0.1, hy - 0.1, 0.25, (head) => {
    for (const [x, bend] of [[-0.3, -0.3], [0.45, 0.35]]) {
      head.curve(deep(look, coat, 0.6), 0.1, [[x, -0.7], [x + bend, -1.5], [x + bend * 3.4, -1.7]]);
      head.ball(band, x + bend * 3.4, -1.7, 0.18, 0.18, 0, 0.07);
    }
    head.ball(coat, 0, 0, 1, 0.96, 0, 0.12);
    const line = distinct(coat, [look.ink, look.pale], 90);
    const blush = lerpColor(coat, near(look, 0, 0.55), 0.55);
    head.disc(blush, -0.42, 0.36, 0.2, 0.14);
    head.disc(blush, 0.74, 0.34, 0.16, 0.14);
    if (seat % 3 === 0) for (const x of [-0.14, 0.52]) head.arc(line, 0.12, x, 0.02, 0.17, 1.1 * Math.PI, 1.9 * Math.PI);
    else for (const x of [-0.14, 0.52]) head.disc(line, x, 0, 0.13, 0.18);
    head.arc(line, 0.11, 0.2, 0.28, 0.28, 0.12 * Math.PI, 0.88 * Math.PI);
    head.at(-0.02, 0.08, 1, (top) => HATS[wrap(seat, HATS.length)](top, distinct(coat, [color(seat + 2), color(seat + 3), look.pale], 80), distinct(color(seat + 2), [color(seat + 4), look.pale, look.ink], 80)), -0.12, false, 0.09);
  });
}

// ── Who else is in the shop. The floor is y = 0, there is room for 0.85 up and 0.6 to each side. ─────────

function drawBox(pen: Pen, color: string, x: number, y: number, w: number, h: number, open = false) {
  const { look } = pen;
  pen.box(color, x - w / 2, y - h, w, h, 0.012, 0.018);
  if (open) {
    pen.poly(look.pale, [[x - w * 0.44, y - h], [x - w * 0.36, y - h - 0.09], [x - w * 0.16, y - h - 0.03], [x + w * 0.04, y - h - 0.1], [x + w * 0.24, y - h - 0.03], [x + w * 0.44, y - h - 0.07], [x + w * 0.46, y - h]], 0.014);
  } else pen.box(light(look, color, 0.24), x - w / 2 - 0.02, y - h, w + 0.04, h * 0.32, 0.01, 0.018);
  pen.flat(look.pale, x - w * 0.16, y - h * 0.52, w * 0.32, h * 0.32, 0.01);
  pen.line(deep(look, color, 0.3), 0.014, [x - w * 0.09, y - h * 0.32], [x + w * 0.09, y - h * 0.32]);
}
/** A round little face in the middle of a head with a radius of one */
function drawFace(pen: Pen, base: string, asleep = false) {
  const { look } = pen;
  const line = distinct(base, [look.ink, look.pale], 90);
  for (const x of [-0.36, 0.36]) {
    if (asleep) pen.arc(line, 0.12, x, -0.06, 0.18, 0.1 * Math.PI, 0.9 * Math.PI);
    else pen.disc(line, x, -0.02, 0.13, 0.17);
    pen.disc(withAlpha(near(look, 0, 0.55), 0.5), x * 1.75, 0.34, 0.17, 0.12);
  }
  pen.arc(line, 0.1, 0, 0.2, 0.26, 0.15 * Math.PI, 0.85 * Math.PI);
}

const GUESTS: readonly ((scene: Scene) => void)[] = [
  // The salesman, a beetle on a ladder of boxes, holds up one more shoe
  (scene) => {
    const { pen, color } = scene;
    const { look } = pen;
    drawBox(pen, color(1), -0.2, 0, 0.62, 0.19);
    drawBox(pen, color(3), 0.28, 0, 0.34, 0.16);
    drawBox(pen, color(2), -0.18, -0.19, 0.5, 0.17);
    drawBox(pen, color(4), -0.24, -0.36, 0.4, 0.15);
    const shell = distinct(scene.wall, [color(0), color(2)], 90);
    pen.at(-0.22, -0.51, 0.19, (bug) => {
      for (const side of [-1, 1]) bug.limb(look.ink, [[side * 0.3, -0.5], [side * 0.4, 0]], [0.09, 0.08], 0);
      bug.limb(look.ink, [[0.5, -1], [1.1, -1.1], [1.6, -1.5]], [0.08, 0.07, 0.07], 0);
      bug.limb(look.ink, [[-0.5, -1], [-0.95, -0.7], [-0.6, -0.5]], [0.08, 0.07, 0.07], 0);
      bug.ball(shell, 0, -0.92, 0.72, 0.8, 0, 0.09);
      bug.line(deep(look, shell, 0.6), 0.08, [0, -1.6], [0, -0.2]);
      for (const [x, y] of [[-0.36, -1.1], [0.36, -1.1], [-0.3, -0.6], [0.3, -0.6]] as Dot[]) bug.disc(deep(look, shell, 0.6), x, y, 0.12);
      bug.poly(look.pale, [[0, -1.45], [-0.32, -1.62], [-0.32, -1.3]], 0.05);
      bug.poly(look.pale, [[0, -1.45], [0.32, -1.62], [0.32, -1.3]], 0.05);
      const face = lerpColor(look.ink, look.pale, 0.72);
      for (const side of [-1, 1]) bug.curve(look.ink, 0.08, [[side * 0.2, -2.3], [side * 0.4, -2.7], [side * 0.75, -2.72]]);
      bug.at(0, -1.96, 0.52, (head) => {
        head.ball(face, 0, 0, 1, 0.92, 0, 0.16);
        drawFace(head, face);
      });
    });
    wear(scene, pen, scene.first + 3, 0.2, -0.72, 0.34, 2, -0.3);
  },
  // A spider with only eight feet has been waiting for some time
  (scene) => {
    const { pen, color } = scene;
    const { look } = pen;
    const seat = scene.wood;
    pen.box(seat, -0.4, -0.3, 0.8, 0.09, 0.03, 0.02);
    for (const x of [-0.34, 0.27]) pen.box(deep(look, seat, 0.2), x, -0.21, 0.07, 0.21, 0, 0.02);
    const fur = distinct(scene.wall, [lerpColor(look.ink, color(0), 0.25), lerpColor(look.pale, color(0), 0.4)], 90);
    for (const side of [-1, 1]) for (let i = 0; i < 4; i++) {
      const foot: Dot = [side * (0.1 + i * 0.135), -0.05];
      pen.limb(fur, [[side * 0.1, -0.46], [side * (0.24 + i * 0.1), -0.66 + i * 0.05], [side * (0.13 + i * 0.14), -0.3], foot], [0.024, 0.022, 0.02, 0.02], 0.01);
      pen.limb(color(i + 1), [[foot[0], -0.13], foot, [foot[0] + side * 0.05, -0.03]], [0.026, 0.03, 0.026], 0.012);
    }
    pen.ball(fur, 0, -0.48, 0.2, 0.19, 0, 0.02);
    pen.at(0, -0.68, 0.125, (head) => {
      const face = lerpColor(look.pale, color(0), 0.2);
      head.ball(face, 0, 0, 1, 0.92, 0, 0.16);
      drawFace(head, face);
      HATS[3](head, color(2), look.pale);
    });
  },
  // The snail came for one
  (scene) => {
    const { pen, color } = scene;
    const { look } = pen;
    const body = lerpColor(near(look, 80, 0.7), look.pale, 0.2);
    pen.limb(body, [[-0.46, -0.05], [-0.1, -0.07], [0.2, -0.1], [0.32, -0.34], [0.33, -0.5]], [0.03, 0.06, 0.09, 0.08, 0.09], 0.022);
    pen.ball(color(1), -0.1, -0.33, 0.27, 0.26, 0, 0.022);
    pen.stroke(light(look, color(1), 0.65), 0.045, (c) => {
      for (let i = 0; i <= 34; i++) c.lineTo(...polar(0.02 + i * 0.0058, i * 0.42 + 0.8, -0.1, -0.33));
    });
    for (const x of [0.27, 0.39]) {
      pen.line(body, 0.03, [x + 0.02, -0.54], [x + (x < 0.3 ? -0.02 : 0.05), -0.7]);
      pen.ball(look.ink, x + (x < 0.3 ? -0.02 : 0.05), -0.71, 0.03, 0.03, 0, 0);
    }
    pen.arc(look.ink, 0.018, 0.37, -0.47, 0.05, 0.1 * Math.PI, 0.8 * Math.PI);
    wear(scene, pen, CLOG, 0.24, 0, 0.42, 4);
  },
  // A ladybird before the mirror
  (scene) => {
    const { pen, color } = scene;
    const { look } = pen;
    const frame = distinct(scene.wall, [color(3), color(1)], 80);
    pen.line(deep(look, frame, 0.3), 0.04, [0.12, 0], [0.24, -0.2], [0.44, 0]);
    pen.box(frame, 0.02, -0.82, 0.5, 0.74, 0.22, 0.02);
    const glass = lerpColor(near(look, 200, 0.82), look.pale, 0.35);
    pen.box(glass, 0.07, -0.77, 0.4, 0.64, 0.18, 0.014);
    wear(scene, pen, scene.first + 9, 0.28, -0.2, 0.28, 1, 0, true);
    pen.line(look.pale, 0.025, [0.14, -0.5], [0.26, -0.66]);
    const red = near(look, 4, 0.42);
    pen.limb(look.ink, [[-0.28, -0.2], [-0.29, -0.06]], [0.022, 0.022], 0);
    pen.limb(look.ink, [[-0.18, -0.2], [-0.13, -0.12]], [0.022, 0.022], 0);
    pen.form(red, (c) => c.ellipse(-0.26, -0.34, 0.2, 0.19, 0, 0, TAU), 0.022);
    pen.line(look.ink, 0.018, [-0.26, -0.52], [-0.26, -0.16]);
    for (const [x, y] of [[-0.36, -0.4], [-0.16, -0.4], [-0.34, -0.27], [-0.18, -0.27]] as Dot[]) pen.disc(look.ink, x, y, 0.035);
    const face = lerpColor(look.ink, look.pale, 0.78);
    for (const side of [-1, 1]) pen.curve(distinct(scene.wall, [look.ink, look.pale], 90), 0.018, [[-0.24 + side * 0.05, -0.64], [-0.24 + side * 0.09, -0.76], [-0.24 + side * 0.16, -0.76]]);
    pen.at(-0.24, -0.58, 0.115, (head) => {
      head.ball(face, 0, 0, 1, 0.9, 0, 0.16);
      drawFace(head, face);
    });
    wear(scene, pen, 5, -0.24, 0, 0.26, 3);
    wear(scene, pen, 5, -0.03, -0.05, 0.26, 3, -0.4);
  },
  // Two ants bring the largest boot
  (scene) => {
    const { pen, color } = scene;
    const { look } = pen;
    const ant = distinct(scene.wall, [lerpColor(look.ink, near(look, 15, 0.3), 0.4), look.pale], 90);
    for (const x of [-0.3, 0.26]) {
      for (const d of [-0.07, 0, 0.07]) pen.line(ant, 0.022, [x + d * 0.6, -0.12], [x + d * 1.6, 0]);
      for (const side of [-1, 1]) pen.line(ant, 0.022, [x + 0.02, -0.18], [x + side * 0.1, -0.24], [x + side * 0.08, -0.36]);
      pen.ball(ant, x - 0.12, -0.13, 0.085, 0.065, 0, 0.012);
      pen.ball(ant, x, -0.15, 0.05, 0.05, 0, 0.012);
      pen.at(x + 0.09, -0.2, 0.075, (head) => {
        head.ball(ant, 0, 0, 1, 0.9, 0, 0.14);
        drawFace(head, ant);
      });
    }
    wear(scene, pen, own1(scene), 0, -0.35, 0.72, 2);
    drawBox(pen, color(3), 0.55, 0, 0.26, 0.13);
  },
  // Everything that was not right today
  (scene) => {
    const { pen, color } = scene;
    drawBox(pen, color(0), -0.34, 0, 0.44, 0.2, true);
    drawBox(pen, color(2), 0.2, 0, 0.5, 0.18);
    drawBox(pen, color(4), 0.16, -0.18, 0.42, 0.16);
    drawBox(pen, color(1), 0.22, -0.34, 0.46, 0.15);
    wear(scene, pen, scene.first + 1, -0.36, -0.22, 0.36, 2, -0.5);
    wear(scene, pen, scene.first + 5, 0.2, -0.5, 0.38, 4);
  },
  // A worm lives in an old boot and needs nothing
  (scene) => {
    const { pen, color } = scene;
    const { look } = pen;
    const boot = color(2);
    const skin = lerpColor(near(look, 350, 0.64), look.pale, 0.15);
    const patch = distinct(boot, [color(0), color(1), look.pale], 85);
    pen.limb(skin, [[-0.18, -0.4], [-0.14, -0.62], [-0.24, -0.74], [-0.16, -0.86]], [0.055, 0.055, 0.055, 0.06], 0.02);
    for (const [x, y] of [[-0.15, -0.62], [-0.21, -0.69], [-0.22, -0.76]] as Dot[]) pen.line(deep(look, skin, 0.25), 0.014, [x - 0.045, y + 0.01], [x + 0.04, y - 0.01]);
    pen.at(-0.15, -0.88, 0.09, (head) => {
      head.ball(skin, 0, 0, 1, 0.92, 0, 0.16);
      drawFace(head, skin);
      HATS[4](head, color(1), look.pale);
    });
    pen.at(0.02, 0, 0.78, (house) => {
      house.form(boot, upper(0.72, 'wide'));
      house.box(patch, -0.46, -0.78, 0.52, 0.12, 0.04);
      house.form(patch, (c) => c.roundRect(-0.32, -0.3, 0.19, 0.25, [0.1, 0.1, 0, 0]), 0.022);
      house.disc(look.ink, -0.18, -0.17, 0.018);
      house.box(lerpColor(look.pale, near(look, 50, 0.9), 0.4), 0.18, -0.3, 0.16, 0.14, 0.02, 0.022);
      house.line(deep(look, boot, 0.6), 0.02, [0.26, -0.3], [0.26, -0.16]);
      house.line(deep(look, boot, 0.6), 0.02, [0.18, -0.23], [0.34, -0.23]);
      flatSole(house, deep(look, boot, 0.55), 0.06, 0.54);
    });
  },
  // Brushes, tins and laces
  (scene) => {
    const { pen, color } = scene;
    const { look } = pen;
    for (const [x, y, tone] of [[-0.34, 0, 1], [-0.12, 0, 3], [-0.24, -0.13, 2]] as const) {
      pen.box(color(tone), x - 0.11, y - 0.12, 0.22, 0.12, 0.02, 0.018);
      pen.box(light(look, color(tone), 0.5), x - 0.12, y - 0.13, 0.24, 0.045, 0.02, 0.018);
    }
    pen.at(0.26, 0, 1, (brush) => {
      for (let i = 0; i < 9; i++) brush.line(look.pale, 0.026, [-0.2 + i * 0.05, -0.12], [-0.21 + i * 0.053, -0.01]);
      brush.box(scene.wood, -0.25, -0.21, 0.5, 0.1, 0.05, 0.018);
    });
    pen.curve(color(4), 0.03, [[-0.1, -0.02], [0.02, -0.3], [0.2, -0.34], [0.12, -0.5], [-0.06, -0.42], [0.1, -0.28], [0.34, -0.5], [0.44, -0.26]]);
  },
];
const own1 = (scene: Scene) => [1, 3, 12, 23][Math.floor(scene.own[5] * 4)];

/** Things on the wall. They hang from y = 0 and are up to one unit high and wide */
const WALL: readonly ((scene: Scene) => void)[] = [
  // A shelf with the best pieces
  (scene) => {
    const { pen, color, first } = scene;
    for (const x of [-0.42, 0.42]) pen.line(deep(pen.look, scene.wood, 0.3), 0.03, [x, 0.5], [x, 0.66]);
    pen.box(scene.wood, -0.62, 0.46, 1.24, 0.07, 0.02, 0.018);
    wear(scene, pen, first + 2, -0.38, 0.46, 0.34, 1);
    wear(scene, pen, first + 12, 0.03, 0.46, 0.34, 2);
    drawBox(pen, color(3), 0.42, 0.46, 0.3, 0.15);
    drawBox(pen, color(4), 0.42, 0.31, 0.26, 0.13);
  },
  // A lamp
  ({ pen, color }) => {
    const { look } = pen;
    pen.line(distinct(look.bg, [look.ink, look.pale], 90), 0.02, [0, 0], [0, 0.16]);
    pen.disc(lerpColor(look.pale, near(look, 50, 0.9), 0.4), 0, 0.42, 0.13, 0.09);
    pen.form(color(2), (c) => {
      c.moveTo(-0.07, 0.14);
      c.lineTo(0.07, 0.14);
      c.quadraticCurveTo(0.12, 0.28, 0.32, 0.4);
      c.lineTo(-0.32, 0.4);
      c.quadraticCurveTo(-0.12, 0.28, -0.07, 0.14);
    });
  },
  // The sign of the shop
  (scene) => {
    const { pen, color } = scene;
    const line = distinct(pen.look.bg, [pen.look.ink, pen.look.pale], 90);
    pen.line(line, 0.02, [-0.24, 0], [-0.24, 0.12]);
    pen.line(line, 0.02, [0.24, 0], [0.24, 0.12]);
    pen.ball(color(1), 0, 0.32, 0.42, 0.29, 0, 0.022);
    pen.stroke(pen.look.pale, 0.024, (c) => c.ellipse(0, 0.32, 0.36, 0.235, 0, 0, TAU));
    wear(scene, pen, 5, 0, 0.42, 0.42, 3);
  },
  // Laces by the yard
  ({ pen, color, wood }) => {
    pen.box(wood, -0.5, 0.02, 1, 0.06, 0.03, 0.018);
    for (let i = 0; i < 7; i++) {
      const [x, y] = [-0.42 + i * 0.14, 0.3 + ((i * 0.755) % 1) * 0.26];
      pen.curve(color(i), 0.032, [[x - 0.03, 0.06], [x - 0.04, y], [x, y + 0.04], [x + 0.04, y], [x + 0.03, 0.06]]);
    }
  },
  // The clock says nothing new
  ({ pen, color }) => {
    const { look } = pen;
    pen.ball(color(3), 0, 0.32, 0.27, 0.27, 0, 0.022);
    pen.disc(look.pale, 0, 0.32, 0.21);
    for (let i = 0; i < 12; i++) pen.disc(look.ink, ...polar(0.17, (i / 12) * TAU, 0, 0.32), i % 3 ? 0.009 : 0.016);
    pen.line(look.ink, 0.026, [0, 0.32], [0.09, 0.26]);
    pen.line(look.ink, 0.018, [0, 0.32], [-0.03, 0.18]);
  },
];

export const centipedeShoeShop: PatternGenerator = {
  name: 'centipede-shoe-shop',
  displayName: 'Centipede Shoe Shop',
  description: 'Centipedes in hats wind through a shoe shop and wear another shoe on every foot: rubber boots, trainers, roller skates, one clog and a row of ballet slippers. A beetle serves from a ladder of boxes, a spider waits, and a snail came for one.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const [places, order] = [forkPlaces(rand), forkRand(rand)];
    const [slideX, slideY, firstColor, firstShoe, firstGuest, firstWall, firstSeat, firstWay] = rolls(order, 8);
    const size = getParam(options, paramDefs, 'centipedeSize');
    const shod = getParam(options, paramDefs, 'shoes');
    const patience = getParam(options, paramDefs, 'patience');
    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), size * 0.262, 72);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [reach, depth] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.022);

    const shades = look.single ? [0.5, 0.3, 0.7, 0.4, 0.6].map((level) => toned(look, brights[0], level)) : brights.map((color) => (night ? toned(look, color, Math.max(0.5, Math.min(0.78, Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)))))) : color));
    const color = (n: number) => shades[wrap(n + Math.floor(firstColor * 12), shades.length)];
    const pair = (n: number): Pair => {
      const main = color(n);
      const sole = n % 3 === 0 ? lerpColor(pale, near(look, 40, 0.7), 0.2) : n % 3 === 1 ? lerpColor(ink, pale, night ? 0.3 : 0.12) : pale;
      return { main, trim: distinct(main, [color(n + 1), color(n + 2), pale, ink], 85), more: distinct(main, [color(n + 3), pale, ink], 85), sole: distinct(main, [sole, pale, ink], 70) };
    };
    const wood = near(look, 30, night ? 0.44 : 0.52);
    const tint = night ? 0.17 : 0.2;

    const [cols, rows] = [Math.ceil(reach / LONG) + 2, Math.ceil(depth / TALL) + 2];
    for (let row = -rows; row <= rows; row++) {
      const y = (row + slideY) * TALL;
      if (y - TALL - 0.35 > depth || y + 0.4 < -depth) continue;
      const wall = lerpColor(bg, color(row * 3 + 1), tint);
      const paper = lerpColor(wall, night ? pale : color(row * 3 + 1), night ? 0.06 : 0.14);
      pen.flat(wall, -reach - 0.1, y - TALL, reach * 2 + 0.2, TALL + 0.3);
      // Wallpaper
      const first = Math.floor((-reach - slideX) / 0.36) - 1;
      for (let i = first; (i + slideX) * 0.36 < reach + 0.4; i++) {
        const x = (i + slideX) * 0.36;
        if (wrap(row, 3) === 0) pen.flat(paper, x, y - TALL, 0.16, TALL);
        else for (let k = 0; k < 6; k++) {
          const [px, py] = [x + (k % 2) * 0.18, y - TALL + 0.2 + k * 0.34];
          if (wrap(row, 3) === 1) pen.disc(paper, px, py, 0.05);
          else pen.facet(paper, [px, py - 0.08], [px + 0.06, py], [px, py + 0.08], [px - 0.06, py]);
        }
      }
    }
    for (let row = -rows; row <= rows; row++) {
      const y = (row + slideY) * TALL;
      if (y - TALL - 0.35 > depth || y + 0.4 < -depth) continue;
      const wall = lerpColor(bg, color(row * 3 + 1), tint);
      const floor = lerpColor(lerpColor(bg, wood, night ? 0.36 : 0.42), pale, night ? 0 : 0.1);
      pen.flat(floor, -reach - 0.1, y - 0.14, reach * 2 + 0.2, 0.34);
      pen.line(deep(look, floor, 0.35), 0.03, [-reach - 0.1, y - 0.14], [reach + 0.1, y - 0.14]);
      pen.line(deep(look, floor, 0.16), 0.02, [-reach - 0.1, y + 0.05], [reach + 0.1, y + 0.05]);
      pen.flat(deep(look, floor, 0.4), -reach - 0.1, y + 0.17, reach * 2 + 0.2, 0.05);
      const back = wrap(row, 2) === 1;
      const seats: { scene: Scene; x: number; way: number; seat: number }[] = [];
      for (let col = -cols; col <= cols; col++) {
        const x = (col + slideX - 0.5 + wrap(row, 2) * 0.43) * LONG;
        if (x > reach + 0.7 || x + LONG < -reach - 0.7) continue;
        const own = rolls(places(col, row), 12);
        const seat = col * (back ? -1 : 1) + row * 5 + Math.floor(firstSeat * 12);
        seats.push({ x, way: wrap(col + row * 3 + Math.floor(firstWay * WAYS.length), WAYS.length), seat: wrap(seat, 12), scene: { pen, own, color: (n) => color(n + col + row * 3), pair, wall, wood, first: wrap(Math.floor(firstShoe * SHOES.length) + col * 11 + row * 17, SHOES.length) } });
      }
      const spot = (base: number, at: number) => base + (back ? LONG - 0.35 - at : at);
      for (const { scene, x, way, seat } of seats) {
        ABOVE[way].forEach((at, i) => pen.at(spot(x, at), y - TALL + 0.21, 1, (own) => WALL[wrap(seat * 2 + i + Math.floor(firstWall * WALL.length), WALL.length)]({ ...scene, pen: own })));
      }
      for (const { scene, x, way, seat } of seats) {
        UNDER[way].forEach((at, i) => {
          if ((scene.own[8 + i] * 0.98) >= patience) return;
          const cx = spot(x, at);
          pen.disc(withAlpha(ink, night ? 0.35 : 0.16), cx, y + 0.05, 0.56, 0.06);
          pen.at(cx, y + 0.05, 0.94, (own) => GUESTS[wrap(seat * 3 + i + Math.floor(firstGuest * GUESTS.length), GUESTS.length)]({ ...scene, pen: own }), 0, scene.own[10] < 0.5);
        });
        pen.at(back ? x + LONG - 0.35 : x, y + 0.02, 1, (own) => drawCentipede({ ...scene, pen: own }, way, seat, shod), 0, back);
      }
    }
    ctx.restore();
  },
};
