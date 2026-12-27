import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stampSize', label: 'Stamp Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'inkTones', label: 'Ink Tones', min: 1, max: 3, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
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

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;

/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

const STEP = 1.34;
const ROW = 1.78;

/** A stamp of one ink: every part has a pale cut line around it, and what is cut stays paper */
interface Press {
  pen: Pen;
  ink: string;
  paper: string;
}
const CUT = 0.045;
const slab = ({ pen, ink, paper }: Press, points: readonly Dot[]) => pen.form(ink, (c) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
}, CUT, paper);
const lump = ({ pen, ink, paper }: Press, points: readonly Dot[]) => pen.form(ink, (c) => traceSmooth(c, points), CUT, paper);
const round = ({ pen, ink, paper }: Press, x: number, y: number, rx: number, ry = rx, turn = 0) => pen.form(ink, (c) => c.ellipse(x, y, rx, ry, turn, 0, TAU), CUT, paper);
const bar = ({ pen, ink, paper }: Press, width: number, ...points: Dot[]) => {
  pen.line(paper, width + CUT, ...points);
  pen.line(ink, width, ...points);
};
const nick = ({ pen, paper }: Press, width: number, ...points: Dot[]) => pen.line(paper, width, ...points);
const hole = ({ pen, paper }: Press, x: number, y: number, rx: number, ry = rx, turn = 0) => pen.disc(paper, x, y, rx, ry, turn);

/** A player with a potato for a body, feet on y = 0, about 1.15 tall */
function player(press: Press, way: number, hat: number, sprout: boolean, seated = false) {
  const { pen, ink } = press;
  for (const s of [-1, 1]) lump(press, [[s * 0.06, -0.2], [s * 0.2, -0.2], [s * 0.21, -0.05], [s * 0.3, 0.0], [s * 0.05, 0.01]]);
  lump(press, [[0, -0.76], [0.2, -0.64], [0.27, -0.34], [0.2, -0.12], [0, -0.09], [-0.2, -0.12], [-0.27, -0.34], [-0.2, -0.64]]);
  if (!seated) for (const y of [-0.52, -0.4, -0.28]) hole(press, 0, y, 0.022);
  nick(press, 0.035, [-0.12, -0.72], [0, -0.6], [0.12, -0.72]);
  round(press, way * 0.02, -0.92, 0.205, 0.215);
  for (const s of [-1, 1]) hole(press, way * 0.07 + s * 0.07, -0.95, 0.028, 0.036);
  round(press, way * 0.18, -0.9, 0.055, 0.045);
  pen.arc(press.paper, 0.03, way * 0.08, -0.88, 0.075, 0.25, Math.PI - 0.25);
  if (sprout) {
    // This potato still has an eye
    pen.curve(ink, 0.05, [[-0.04, -1.1], [-0.08, -1.24], [0.02, -1.34]]);
    lump(press, [[0.0, -1.32], [0.1, -1.44], [0.2, -1.36], [0.1, -1.29]]);
    lump(press, [[-0.08, -1.22], [-0.2, -1.3], [-0.24, -1.2], [-0.14, -1.15]]);
  } else if (hat === 0) {
    slab(press, [[-0.27, -1.08], [0.27, -1.08], [0.27, -1.14], [0.16, -1.14], [0.15, -1.38], [-0.15, -1.38], [-0.16, -1.14], [-0.27, -1.14]]);
    nick(press, 0.03, [-0.14, -1.19], [0.14, -1.19]);
  } else if (hat === 1) for (let i = 0; i < 7; i++) round(press, ...polar(0.22, Math.PI * (1.02 + i * 0.16), 0, -0.96), 0.075);
  else if (hat === 2) {
    lump(press, [[-0.24, -1.04], [-0.2, -1.24], [0.06, -1.28], [0.28, -1.16], [0.24, -1.05]]);
    round(press, 0, -1.29, 0.04);
  } else for (const s of [-1, 0, 1]) lump(press, [[s * 0.07 - 0.04, -1.1], [s * 0.14, -1.28], [s * 0.07 + 0.05, -1.1]]);
}
const arm = (press: Press, ...points: Dot[]) => {
  bar(press, 0.105, ...points);
  round(press, ...points[points.length - 1], 0.075);
};

/** The body of a violin, upright, with the dent that every print has. One long. */
function fiddle(press: Press) {
  lump(press, [[0, -0.52], [0.15, -0.48], [0.17, -0.36], [0.11, -0.26], [0.2, -0.1], [0.13, 0.03], [0, 0.05], [-0.13, 0.03], [-0.2, -0.1], [-0.11, -0.26], [-0.17, -0.36], [-0.15, -0.48]]);
  bar(press, 0.06, [0, -0.5], [0, -0.92]);
  slab(press, [[-0.07, -0.9], [0.07, -0.9], [0.05, -1.0], [-0.05, -1.0]]);
  // The dent: always in the same place
  press.pen.facet(press.paper, [0.23, -0.17], [0.06, -0.12], [0.1, -0.05], [0.24, -0.02]);
  for (const s of [-1, 1]) nick(press, 0.02, [s * 0.02, -0.44], [s * 0.02, -0.06]);
  nick(press, 0.026, [-0.1, -0.22], [-0.08, -0.12]);
}

type Print = (press: Press, hat: number, sprout: boolean) => void;
const PRINTS: readonly Print[] = [
  // Violin
  (p, hat, sprout) => {
    player(p, 1, hat, sprout);
    p.pen.at(0.13, -0.6, 0.62, (pen) => fiddle({ ...p, pen }), 1.15);
    arm(p, [-0.2, -0.6], [-0.3, -0.36], [0.05, -0.36]);
    bar(p, 0.03, [-0.12, -0.24], [0.44, -0.7]);
    arm(p, [0.2, -0.56], [0.42, -0.5], [0.55, -0.72]);
  },
  // The harp was too hard and is a comb
  (p, hat, sprout) => {
    p.pen.at(-0.2, 0, 1, (pen) => player({ ...p, pen }, 1, hat, sprout));
    slab(p, [[0.1, -1.16], [0.66, -1.3], [0.7, -1.16], [0.16, -1.0]]);
    for (let i = 0; i < 6; i++) bar(p, 0.045, [0.17 + i * 0.09, -1.06 - i * 0.02], [0.17 + i * 0.09, -0.12 - (i === 3 ? 0.42 : 0)]);
    arm(p, [-0.06, -0.6], [0.08, -0.66], [0.24, -0.56]);
    arm(p, [-0.38, -0.56], [-0.28, -0.3], [0.2, -0.3]);
  },
  // Double bass
  (p, hat, sprout) => {
    p.pen.at(-0.16, 0, 1, (pen) => player({ ...p, pen }, 1, hat, sprout));
    p.pen.at(0.3, -0.08, 1.24, (pen) => fiddle({ ...p, pen }), 0.05);
    arm(p, [-0.02, -0.62], [0.12, -0.86], [0.32, -0.94]);
    arm(p, [-0.36, -0.56], [-0.32, -0.3], [0.1, -0.32]);
    bar(p, 0.034, [0.02, -0.3], [0.64, -0.36]);
  },
  // Trumpet
  (p, hat, sprout) => {
    player(p, 1, hat, sprout);
    slab(p, [[0.2, -0.93], [0.52, -0.95], [0.74, -1.12], [0.76, -0.68], [0.52, -0.85], [0.2, -0.87]]);
    for (const x of [0.32, 0.39, 0.46]) bar(p, 0.03, [x, -0.94], [x, -1.02]);
    arm(p, [0.18, -0.6], [0.36, -0.58], [0.38, -0.8]);
    arm(p, [-0.2, -0.58], [-0.36, -0.4], [-0.22, -0.26]);
  },
  // Big drum
  (p, hat, sprout) => {
    player(p, 1, hat, sprout, true);
    round(p, 0.14, -0.36, 0.34);
    p.pen.stroke(p.paper, 0.035, (c) => c.arc(0.14, -0.36, 0.25, 0, TAU));
    for (let i = 0; i < 8; i++) nick(p, 0.03, polar(0.26, i * 0.785, 0.14, -0.36), polar(0.34, i * 0.785 + 0.2, 0.14, -0.36));
    arm(p, [-0.2, -0.6], [-0.36, -0.66], [-0.34, -0.9]);
    bar(p, 0.035, [-0.36, -0.9], [-0.16, -1.3]);
    round(p, -0.14, -1.32, 0.075);
    arm(p, [0.2, -0.62], [0.42, -0.76], [0.5, -0.6]);
  },
  // Conductor
  (p, hat, sprout) => {
    slab(p, [[-0.36, 0], [0.36, 0], [0.32, -0.14], [-0.32, -0.14]]);
    p.pen.at(0, -0.15, 0.96, (pen) => {
      const q = { ...p, pen };
      player(q, 1, hat, sprout);
      for (const s of [-1, 1]) slab(q, [[s * 0.06, -0.2], [s * 0.24, -0.2], [s * 0.32, 0.06]]);
      arm(q, [-0.2, -0.6], [-0.4, -0.66], [-0.44, -0.94]);
      arm(q, [0.2, -0.6], [0.42, -0.62], [0.46, -0.88]);
      bar(q, 0.03, [0.46, -0.88], [0.62, -1.3]);
    });
  },
  // Tuba
  (p, hat, sprout) => {
    player(p, -1, hat, sprout, true);
    lump(p, [[0.02, -0.12], [-0.12, -0.32], [0.04, -0.52], [0.24, -0.48], [0.34, -0.28], [0.24, -0.1]]);
    slab(p, [[0.2, -0.5], [0.36, -0.42], [0.46, -0.86], [0.66, -1.12], [0.12, -1.2], [0.26, -0.9]]);
    p.pen.stroke(p.paper, 0.03, (c) => c.ellipse(0.1, -0.3, 0.12, 0.12, 0, 0, TAU));
    nick(p, 0.03, [0.2, -1.12], [0.58, -1.06]);
    arm(p, [-0.2, -0.6], [-0.3, -0.36], [-0.02, -0.3]);
    arm(p, [0.18, -0.62], [0.34, -0.6], [0.32, -0.4]);
  },
  // Accordion
  (p, hat, sprout) => {
    player(p, 1, hat, sprout, true);
    slab(p, [[-0.34, -0.58], [-0.18, -0.62], [-0.16, -0.24], [-0.38, -0.2]]);
    slab(p, [[0.34, -0.58], [0.18, -0.62], [0.16, -0.24], [0.38, -0.2]]);
    for (let i = 0; i < 5; i++) slab(p, [[-0.17 + i * 0.068, -0.6 - (i % 2) * 0.03], [-0.11 + i * 0.068, -0.63 + (i % 2) * 0.03], [-0.11 + i * 0.068, -0.2], [-0.17 + i * 0.068, -0.23]]);
    for (const y of [-0.5, -0.4, -0.3]) for (const s of [-1, 1]) hole(p, s * 0.27, y, 0.024);
    for (const s of [-1, 1]) arm(p, [s * 0.2, -0.64], [s * 0.46, -0.52], [s * 0.42, -0.34]);
  },
  // Cymbals
  (p, hat, sprout) => {
    player(p, 1, hat, sprout);
    for (const s of [-1, 1]) {
      arm(p, [s * 0.2, -0.6], [s * 0.42, -0.5], [s * 0.4, -0.76]);
      round(p, s * 0.42, -0.84, 0.1, 0.27, s * 0.2);
      nick(p, 0.028, [s * 0.4, -1.0], [s * 0.44, -0.68]);
      for (const k of [-1, 0, 1]) bar(p, 0.03, [s * 0.6, -0.86 + k * 0.14], [s * 0.7, -0.88 + k * 0.2]);
    }
  },
  // Clarinet
  (p, hat, sprout) => {
    player(p, 1, hat, sprout);
    slab(p, [[0.16, -0.88], [0.22, -0.92], [0.52, -0.36], [0.62, -0.26], [0.42, -0.14], [0.42, -0.3]]);
    for (const t of [0.3, 0.45, 0.6, 0.75]) hole(p, mix(0.19, 0.48, t), mix(-0.9, -0.28, t), 0.02);
    arm(p, [0.18, -0.62], [0.28, -0.48], [0.36, -0.6]);
    arm(p, [-0.2, -0.58], [-0.16, -0.3], [0.4, -0.42]);
  },
  // Triangle, and nothing else until the end
  (p, hat, sprout) => {
    player(p, -1, hat, sprout);
    for (const s of [CUT + 0.05, 0.05]) p.pen.line(s > 0.06 ? p.paper : p.ink, s, [0.4, -0.86], [0.64, -0.42], [0.18, -0.42], [0.38, -0.82]);
    arm(p, [0.2, -0.62], [0.36, -0.7], [0.4, -0.94]);
    arm(p, [-0.2, -0.58], [-0.34, -0.36], [-0.14, -0.28]);
    bar(p, 0.035, [-0.2, -0.32], [0.16, -0.18]);
  },
  // Kettle drums
  (p, hat, sprout) => {
    p.pen.at(0, -0.2, 0.96, (pen) => player({ ...p, pen }, 1, hat, sprout, true));
    for (const s of [-1, 1]) {
      arm(p, [s * 0.18, -0.78], [s * 0.42, -0.86], [s * 0.36, -0.62]);
      bar(p, 0.03, [s * 0.36, -0.62], [s * 0.26, -0.46]);
      lump(p, [[s * 0.3 - 0.27, -0.42], [s * 0.3 + 0.27, -0.42], [s * 0.3 + 0.2, -0.14], [s * 0.3, -0.03], [s * 0.3 - 0.2, -0.14]]);
      nick(p, 0.034, [s * 0.3 - 0.25, -0.34], [s * 0.3 + 0.25, -0.34]);
      bar(p, 0.05, [s * 0.3 - 0.12, -0.08], [s * 0.3 - 0.16, 0]);
      bar(p, 0.05, [s * 0.3 + 0.12, -0.08], [s * 0.3 + 0.16, 0]);
    }
  },
];

/** A note as thick as a potato allows */
function note(press: Press, kind: number) {
  if (kind === 0) {
    bar(press, 0.07, [0.12, 0], [0.12, -0.46]);
    slab(press, [[0.1, -0.5], [0.32, -0.34], [0.28, -0.22], [0.12, -0.34]]);
    round(press, 0, 0, 0.14, 0.11, -0.3);
  } else {
    bar(press, 0.06, [-0.1, 0], [-0.1, -0.42]);
    bar(press, 0.06, [0.28, -0.04], [0.28, -0.48]);
    slab(press, [[-0.14, -0.46], [0.32, -0.54], [0.32, -0.4], [-0.14, -0.32]]);
    round(press, -0.2, 0, 0.13, 0.1, -0.3);
    round(press, 0.18, -0.04, 0.13, 0.1, -0.3);
  }
}

// scheme-mode: semantic — bg tints the paper, three foregrounds are the inks
export const potatoStampOrchestra: PatternGenerator = {
  name: 'potato-stamp-orchestra',
  displayName: 'Potato Stamp Orchestra',
  description:
    'The orchestra has been cut from potatoes, so every violin has the same dent. The harp was too hard and is a comb, somebody prints a wrong note in red, and one player still has an eye that sprouts.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stampSize = getParam(options, paramDefs, 'stampSize');
    const tones = getParam(options, paramDefs, 'inkTones');
    const players = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.196 * stampSize, 46);
    const [slideX, slideY, turnPrint, turnHat, turnInk] = rolls(forkRand(rand), 5);
    const deck = deckOf(rand, PRINTS.length);
    const placeAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.026);

    const paper = night ? lerpColor(tone(210, 0.17, 0.12), bg, 0.3) : lerpColor(lerpColor(pale, '#ffffff', single ? 0 : 0.4), bg, 0.4);
    const inks = night ? [lerpColor(pale, tone(42, 0.9, 0.95), 0.4), tone(42, 0.74, 0.74), tone(195, 0.66, 0.56)] : [lerpColor(ink, tone(222, 0.26, 0.1), 0.6), tone(150, 0.4, 0.42), tone(36, 0.6, 0.58)];
    const red = tone(4, night ? 0.6 : 0.5, night ? 0.64 : 0.34);
    const flesh = night ? tone(46, 0.8, 0.86) : tone(46, 0.84, 0.9);
    const peel = tone(28, 0.44, 0.44);
    const skins = [tone(26, 0.7, 0.8), tone(22, 0.42, 0.44), tone(26, 0.56, 0.62)];
    const faint = lerpColor(paper, inks[0], 0.13);

    pen.flat(paper, -hx, -hy, hx * 2, hy * 2);
    const [offX, offY] = [(slideX - 0.5) * STEP * 4, (slideY - 0.5) * ROW * 0.9];

    /** Uneven ink: small bare spots and a worn edge, clipped to nothing but the stamp's own area */
    const worn = (p: Pen, own: readonly number[], x: number, y: number, count: number, spread: number) => {
      if (p.pixel < 34) return;
      for (let i = 0; i < count; i++) {
        const [a, b] = [wrap(own[1] * 7 + i * 0.618, 1), wrap(own[2] * 5 + i * 0.755, 1)];
        p.disc(paper, x + (a - 0.5) * spread, y - b * spread * 1.05, 0.012 + wrap(i * 0.37, 1) * 0.022, 0.012 + wrap(i * 0.61, 1) * 0.013, a * 3);
      }
    };

    for (const row of repeats(offY, ROW, hy, 1.4)) {
      const floor = offY + row * ROW + 0.72;
      // Five lines rolled in one go, and a stage of half potatoes
      for (let k = 0; k < 5; k++) pen.stroke(faint, 0.034, (c) => {
        for (let i = Math.floor(-hx * 2) - 1; i <= hx * 2 + 1; i++) c.lineTo(i / 2, floor - 1.12 + k * 0.17 + Math.sin(i * 0.35 + row * 2) * 0.05);
      });
      const border = inks[wrap(row + Math.floor(turnInk * 3), 3) % tones];
      for (const i of repeats(offX, STEP / 4, hx, 0.3)) {
        const x = offX + (i * STEP) / 4;
        const own = rolls(placeAt(row, i, 70), 2);
        const color = lerpColor(border, paper, own[0] < 0.2 ? 0.45 : own[0] * 0.14);
        pen.at(x, floor + 0.05, 1, (p) => {
          p.form(color, (c) => {
            c.arc(0, 0, 0.145, 0, Math.PI);
            c.closePath();
          }, 0);
          p.line(paper, 0.03, [0, 0.03], [0, 0.11]);
          for (const s of [-1, 1]) p.line(paper, 0.03, [s * 0.05, 0.03], [s * 0.09, 0.075]);
        }, (own[1] - 0.5) * 0.14);
      }

      const shift = offX + wrap(row, 2) * STEP * 0.5;
      for (const col of repeats(shift, STEP, hx, 1.1)) {
        const x = shift + col * STEP;
        const own = rolls(placeAt(row, col), 8);
        const id = col * [1, 5, 7][wrap(row, 3)] + row * 4;
        const main = inks[wrap(id + Math.floor(turnInk * 3), 3) % tones];
        const ghost = own[3] < 0.18;
        const color = lerpColor(main, paper, ghost ? 0.42 : own[3] < 0.5 ? 0.12 : 0);
        const lean = (own[4] - 0.5) * (own[5] < 0.2 ? 0.5 : 0.16);
        const draw = PRINTS[deck[wrap(id + Math.floor(turnPrint * 12), 12)]];
        if (own[0] < players) {
          if (own[6] < 0.2) pen.at(x + 0.09, floor - 0.05, 1, (p) => draw({ pen: p, ink: lerpColor(paper, main, 0.3), paper }, Math.floor(turnHat * 4 + id * 1) & 3, false), lean, own[7] < 0.4);
          pen.at(x, floor, 1, (p) => {
            draw({ pen: p, ink: color, paper }, wrap(id * 3 + Math.floor(turnHat * 4), 4), wrap(id, 7) === 3);
            worn(p, own, 0, 0, ghost ? 26 : 12, 1.0);
          }, lean, own[7] < 0.4);
        } else if (own[6] < 0.5) {
          // An instrument without a player: two violins, and both have the dent
          for (const [k, dx] of [-0.26, 0.26].entries()) pen.at(x + dx, floor - 0.08, 1.12, (p) => fiddle({ pen: p, ink: k ? lerpColor(main, paper, 0.4) : color, paper }), lean + (k ? 0.12 : -0.12));
        } else {
          // The one who prints: a hand with half a potato, and the wrong note in red
          pen.at(x - 0.1, floor - 0.28, 1.25, (p) => note({ pen: p, ink: red, paper }, 1), -0.12);
          const skin = skins[Math.floor(own[1] * 3)];
          pen.at(x + 0.24, floor - 0.86, 1, (p) => {
            p.limb(inks[0], [[0.72, -0.5], [0.42, -0.24]], [0.15, 0.14]);
            p.ball(peel, 0, 0.02, 0.27, 0.22);
            p.ball(flesh, -0.03, 0.06, 0.23, 0.17, 0, 0.014);
            p.at(0, 0.12, 0.42, (q) => note({ pen: q, ink: red, paper: flesh }, 0));
            p.ball(skin, 0.3, -0.12, 0.17, 0.15);
            for (const [a, b] of [[0.16, -0.2], [0.23, -0.05], [0.25, 0.08]]) p.limb(skin, [[0.34, b - 0.03], [a, b]], [0.055, 0.05]);
          }, 0.1);
        }
        // Notes between the players, one of them wrong
        if (own[2] > 0.76) pen.at(x + STEP / 2, floor - 1.06, 0.46, (p) => fiddle({ pen: p, ink: lerpColor(inks[wrap(id + 1, 3) % tones], paper, 0.1), paper }), (own[4] - 0.5) * 0.9);
        else if (own[5] > 0.25) pen.at(x + STEP / 2, floor - 1.22 + own[6] * 0.16, 0.62, (p) => note({ pen: p, ink: own[2] < 0.24 ? red : lerpColor(inks[wrap(id + 1, 3) % tones], paper, 0.1), paper }, own[1] < 0.5 ? 0 : 1), (own[4] - 0.5) * 0.7);
      }
    }
    ctx.restore();
  },
};
