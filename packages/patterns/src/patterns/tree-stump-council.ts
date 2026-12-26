import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'debate', label: 'Debate (balloons and votes)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'forest', label: 'Forest (ferns, mushrooms and leaves)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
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

// ── The council. Everybody looks to the right, sits on y = 0 and is up to one unit tall. ─────────

interface Woods {
  pale: string;
  ink: string;
  fox: string;
  brown: string;
  hare: string;
  grey: string;
  slate: string;
  green: string;
  gold: string;
  sand: string;
  pink: string;
  paper: string;
}
type Vote = 'up' | 'point' | 'rest';

/** Two dots or two arcs, always small */
function lookOut(pen: Pen, on: string, spots: readonly Dot[], shut: boolean, r = 0.02) {
  const color = distinct(on, [pen.look.ink, pen.look.pale], 95);
  for (const [x, y] of spots) {
    if (shut) pen.arc(color, r * 0.75, x, y + r * 0.6, r * 1.3, Math.PI * 1.1, Math.PI * 1.9);
    else pen.disc(color, x, y, r, r * 1.15);
  }
}

/** Sitting body with a belly and feet, and arms that vote */
function sitter(pen: Pen, coat: string, belly: string, vote: Vote, build: number, head: () => void, held?: (pen: Pen) => void) {
  const { ink } = pen.look;
  const far = lerpColor(coat, ink, 0.22);
  const arm = (tone: string, points: readonly Dot[]) => pen.limb(tone, points, [0.055 * build, 0.045 * build, 0.04 * build]);
  if (vote === 'up') arm(far, [[0.09 * build, -0.4], [0.2 * build, -0.5], [0.22 * build, -0.72]]);
  else arm(far, [[0.09 * build, -0.4], [0.22 * build, -0.34], [0.3 * build, -0.36]]);
  pen.blob(coat, [[-0.02, -0.56], [0.13 * build, -0.44], [0.17 * build, -0.2], [0.13 * build, 0], [-0.17 * build, 0], [-0.22 * build, -0.18], [-0.15 * build, -0.44]]);
  pen.blob(belly, [[0.06 * build, -0.42], [0.13 * build, -0.26], [0.12 * build, -0.06], [0.0, -0.04], [-0.02, -0.26]]);
  for (const x of [-0.08, 0.13]) pen.disc(x > 0 ? far : lerpColor(coat, ink, 0.12), x * build + 0.03, -0.025, 0.095 * build, 0.04);
  head();
  const near1 = lerpColor(coat, pen.look.pale, 0.1);
  if (vote === 'up') arm(near1, [[-0.07 * build, -0.41], [-0.2 * build, -0.52], [-0.19 * build, -0.78]]);
  else if (vote === 'point') arm(near1, [[-0.04 * build, -0.4], [0.1 * build, -0.32], [0.3 * build, -0.48]]);
  else arm(near1, [[-0.05 * build, -0.4], [-0.04 * build, -0.25], [0.1 * build, -0.22]]);
  held?.(pen);
}

type Member = (pen: Pen, woods: Woods, vote: Vote, shut: boolean) => void;

const bear: Member = (pen, { brown, sand, ink }, vote, shut) =>
  sitter(pen, brown, lerpColor(brown, sand, 0.4), vote, 1.35, () => {
    for (const x of [-0.13, 0.13]) {
      pen.disc(brown, x, -0.85, 0.068);
      pen.disc(lerpColor(brown, sand, 0.55), x, -0.85, 0.036);
    }
    pen.blob(brown, [[0, -0.89], [0.17, -0.8], [0.19, -0.64], [0.06, -0.52], [-0.12, -0.54], [-0.19, -0.68], [-0.15, -0.82]]);
    pen.blob(lerpColor(brown, sand, 0.6), [[0.06, -0.7], [0.19, -0.69], [0.23, -0.61], [0.14, -0.55], [0.03, -0.58]]);
    pen.disc(ink, 0.19, -0.67, 0.032, 0.024);
    lookOut(pen, brown, [[0.0, -0.73], [0.13, -0.74]], shut);
    pen.curve(ink, 0.013, [[0.08, -0.6], [0.14, -0.585], [0.19, -0.61]]);
  });

const badger: Member = (pen, { slate, pale, ink, paper }, vote, shut) =>
  sitter(pen, slate, ink, vote === 'up' ? 'point' : vote, 1.06, () => {
    pen.disc(slate, -0.1, -0.76, 0.04);
    const mask: Dot[] = [[-0.14, -0.68], [-0.06, -0.8], [0.1, -0.76], [0.28, -0.62], [0.3, -0.56], [0.12, -0.52], [-0.08, -0.54]];
    pen.blob(pale, mask);
    pen.clip((c) => traceSmooth(c, mask), () => pen.limb(ink, [[-0.14, -0.72], [0.06, -0.68], [0.25, -0.59]], [0.05, 0.045, 0.02], 0));
    pen.disc(ink, 0.295, -0.59, 0.026, 0.022);
    pen.disc(shut ? ink : pale, 0.07, -0.685, 0.018);
    pen.curve(ink, 0.012, [[0.15, -0.545], [0.21, -0.55], [0.25, -0.57]]);
  }, (p) => {
    // Far too many papers
    for (let i = 0; i < 9; i++) p.poly(i % 3 ? paper : lerpColor(paper, ink, 0.16), [[0.2 + (i % 4) * 0.012, -0.28 - i * 0.034], [0.46 + (i % 3) * 0.016, -0.3 - i * 0.034], [0.46 + (i % 3) * 0.016, -0.272 - i * 0.034], [0.2 + (i % 4) * 0.012, -0.252 - i * 0.034]]);
    p.at(0.48, -0.66, 1, (page) => {
      page.box(paper, -0.06, -0.08, 0.12, 0.16, 0.01);
      for (const y of [-0.045, -0.01, 0.025]) page.line(lerpColor(paper, ink, 0.5), 0.01, [-0.038, y], [y > 0 ? 0.01 : 0.036, y]);
    }, 0.5);
    p.limb(lerpColor(slate, p.look.pale, 0.1), [[-0.02, -0.38], [0.12, -0.24], [0.32, -0.26]], [0.055, 0.045, 0.042]);
  });

const fox: Member = (pen, { fox: coat, pale, ink }, vote, shut) => {
  pen.limb(coat, [[-0.14, -0.06], [-0.36, -0.08], [-0.42, -0.3], [-0.34, -0.46]], [0.06, 0.09, 0.09, 0.03]);
  pen.limb(pale, [[-0.41, -0.32], [-0.34, -0.47]], [0.075, 0.015]);
  sitter(pen, coat, pale, vote, 0.95, () => {
    for (const x of [-0.1, 0.05]) {
      pen.poly(x < 0 ? coat : lerpColor(coat, ink, 0.2), [[x - 0.05, -0.72], [x + 0.01, -0.92], [x + 0.09, -0.74]]);
      pen.facet(ink, [x - 0.012, -0.85], [x + 0.01, -0.92], [x + 0.04, -0.84]);
    }
    pen.blob(coat, [[-0.13, -0.68], [-0.02, -0.8], [0.12, -0.72], [0.31, -0.58], [0.12, -0.52], [-0.08, -0.55]]);
    pen.blob(pale, [[0.0, -0.58], [0.14, -0.63], [0.3, -0.585], [0.12, -0.52], [-0.06, -0.545]]);
    pen.disc(ink, 0.305, -0.592, 0.024);
    lookOut(pen, coat, [[0.07, -0.68]], shut);
  });
};

/** Hares vote with their ears */
const hare: Member = (pen, { hare: coat, pale, pink, ink }, vote, shut) => {
  pen.disc(pale, -0.2, -0.1, 0.06);
  const ear = (tone: string, points: readonly Dot[]) => {
    pen.limb(tone, points, [0.032, 0.05, 0.02]);
    pen.limb(pink, points.map(([x, y], i): Dot => (i ? [x, y] : between(points[0], points[1], 0.4))), [0.012, 0.024, 0.006]);
  };
  const back = lerpColor(coat, ink, 0.18);
  if (vote === 'up') {
    ear(back, [[0.03, -0.76], [0.08, -0.94], [0.1, -1.16]]);
    ear(coat, [[-0.06, -0.76], [-0.09, -0.95], [-0.08, -1.18]]);
  } else if (vote === 'point') {
    ear(back, [[0.03, -0.76], [0.08, -0.94], [0.1, -1.16]]);
    ear(coat, [[-0.06, -0.76], [-0.2, -0.86], [-0.34, -0.8]]);
  } else {
    ear(back, [[0.0, -0.76], [-0.14, -0.86], [-0.3, -0.86]]);
    ear(coat, [[-0.06, -0.74], [-0.2, -0.76], [-0.34, -0.68]]);
  }
  sitter(pen, coat, pale, 'rest', 0.86, () => {
    pen.blob(coat, [[-0.12, -0.68], [-0.02, -0.79], [0.12, -0.74], [0.2, -0.62], [0.08, -0.53], [-0.08, -0.55]]);
    pen.disc(pale, 0.13, -0.6, 0.065, 0.05);
    pen.disc(pink, 0.195, -0.635, 0.018, 0.014);
    lookOut(pen, coat, [[0.06, -0.69]], shut);
    pen.box(pale, 0.135, -0.57, 0.03, 0.045, 0.006);
    pen.line(lerpColor(coat, ink, 0.5), 0.006, [0.12, -0.6], [0.26, -0.58]);
    pen.line(lerpColor(coat, ink, 0.5), 0.006, [0.12, -0.61], [0.26, -0.63]);
  });
};

const deer: Member = (pen, { sand, brown, pale, ink }, vote, shut) => {
  const coat = lerpColor(sand, brown, 0.45);
  const horn = lerpColor(brown, pale, 0.42);
  for (const [s, tone] of [[1, lerpColor(horn, ink, 0.25)], [-1, horn]] as const) {
    pen.limb(tone, [[s * 0.03, -0.84], [s * 0.12 - 0.02, -1.0], [s * 0.1 - 0.02, -1.2]], [0.02, 0.016, 0.007]);
    for (const [x, y, dx] of [[0.09, -0.94, 0.12], [0.11, -1.06, 0.1]]) pen.limb(tone, [[s * x - 0.02, y], [s * (x + dx * 0.7) - 0.02, y - 0.04], [s * (x + dx) - 0.02, y - 0.13]], [0.014, 0.012, 0.006]);
  }
  sitter(pen, coat, lerpColor(coat, pale, 0.6), vote, 1.12, () => {
    for (const [x, y] of [[-0.14, -0.24], [-0.11, -0.34], [-0.17, -0.13], [-0.06, -0.18]]) pen.disc(pale, x, y, 0.018);
    pen.blob(lerpColor(coat, ink, 0.12), [[-0.06, -0.76], [-0.22, -0.84], [-0.24, -0.78], [-0.1, -0.7]]);
    pen.limb(coat, [[-0.01, -0.46], [0.0, -0.62]], [0.085, 0.065]);
    pen.blob(coat, [[-0.1, -0.74], [0, -0.86], [0.11, -0.78], [0.24, -0.63], [0.22, -0.57], [0.06, -0.59], [-0.07, -0.63]]);
    pen.disc(lerpColor(coat, pale, 0.65), 0.19, -0.61, 0.055, 0.04, 0.5);
    pen.disc(ink, 0.24, -0.62, 0.026, 0.02);
    lookOut(pen, coat, [[0.07, -0.73]], shut);
  });
};

const beaver: Member = (pen, { brown, fox: warm, pale, ink }, vote, shut) => {
  const coat = lerpColor(brown, warm, 0.4);
  const tail: Dot[] = [[-0.1, -0.03], [-0.3, -0.1], [-0.5, -0.06], [-0.5, 0.02], [-0.2, 0.02]];
  pen.blob(lerpColor(brown, ink, 0.4), tail);
  for (let i = 0; i < 4; i++) pen.line(lerpColor(brown, pale, 0.15), 0.008, [-0.24 - i * 0.07, -0.08], [-0.28 - i * 0.07, 0.01]);
  sitter(pen, coat, lerpColor(coat, pale, 0.3), vote, 1.08, () => {
    pen.disc(lerpColor(coat, ink, 0.2), -0.09, -0.78, 0.04);
    pen.blob(coat, [[-0.14, -0.68], [-0.03, -0.82], [0.12, -0.78], [0.22, -0.64], [0.12, -0.52], [-0.08, -0.54]]);
    pen.blob(lerpColor(coat, pale, 0.4), [[0.04, -0.64], [0.18, -0.68], [0.24, -0.6], [0.14, -0.54], [0.04, -0.57]]);
    pen.disc(ink, 0.2, -0.67, 0.032, 0.024);
    pen.box(pale, 0.13, -0.565, 0.055, 0.065, 0.008);
    pen.line(lerpColor(pale, ink, 0.4), 0.007, [0.158, -0.56], [0.158, -0.505]);
    lookOut(pen, coat, [[0.06, -0.72]], shut);
  });
};

/** It sees the matter differently, so its head is upside down */
const owl: Member = (pen, { slate, brown, pale, gold, ink }, vote) => {
  const coat = lerpColor(brown, slate, 0.35);
  pen.blob(coat, [[0, -0.6], [0.2, -0.46], [0.22, -0.2], [0.1, 0], [-0.1, 0], [-0.22, -0.2], [-0.2, -0.46]]);
  const belly = lerpColor(coat, pale, 0.62);
  pen.blob(belly, [[0, -0.44], [0.14, -0.32], [0.12, -0.08], [-0.12, -0.08], [-0.14, -0.32]]);
  for (let j = 0; j < 3; j++) for (let i = -1; i <= 1; i++) pen.arc(coat, 0.014, (i + (j % 2) * 0.5) * 0.08 - 0.02, -0.34 + j * 0.08, 0.026, 0, Math.PI);
  for (const s of [-1, 1]) pen.blob(lerpColor(coat, ink, 0.22), vote === 'up' && s > 0 ? [[0.14, -0.42], [0.34, -0.62], [0.42, -0.6], [0.32, -0.38], [0.18, -0.24]] : [[s * 0.16, -0.44], [s * 0.25, -0.26], [s * 0.18, -0.06], [s * 0.12, -0.22]]);
  pen.at(0, -0.6, 0.2, (head) => {
    for (const s of [-1, 1]) head.poly(coat, [[s * 0.4, -0.7], [s * 1.0, -1.25], [s * 0.96, -0.3]]);
    head.blob(coat, [[0, -0.92], [0.86, -0.6], [1.02, 0.1], [0.6, 0.8], [0, 0.94], [-0.6, 0.8], [-1.02, 0.1], [-0.86, -0.6]]);
    for (const s of [-1, 1]) {
      head.disc(belly, s * 0.43, -0.02, 0.47);
      head.disc(gold, s * 0.41, -0.02, 0.27);
      head.disc(ink, s * 0.38, -0.02, 0.13);
    }
    head.poly(lerpColor(gold, ink, 0.2), [[-0.15, 0.1], [0.15, 0.1], [0, 0.5]]);
  }, vote === 'rest' ? 0.35 : 2.7);
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.limb(gold, [[s * 0.07 + k * 0.022, -0.03], [s * 0.07 + k * 0.034, 0.015]], [0.012, 0.007]);
};

const mole: Member = (pen, { slate, pink, ink, brown, pale }, vote, shut) => {
  const coat = lerpColor(slate, ink, 0.35);
  const hill: Dot[] = [[-0.42, 0.02], [-0.26, -0.16], [0, -0.22], [0.26, -0.16], [0.42, 0.02]];
  pen.blob(coat, [[-0.18, -0.08], [-0.17, -0.36], [-0.04, -0.52], [0.12, -0.44], [0.18, -0.22], [0.16, -0.06]]);
  pen.limb(lerpColor(coat, pale, 0.16), [[0.04, -0.37], [0.2, -0.36], [0.3, -0.34]], [0.07, 0.045, 0.026]);
  pen.disc(pink, 0.32, -0.34, 0.04, 0.034);
  for (const k of [-1, 1]) pen.line(lerpColor(coat, pale, 0.4), 0.007, [0.24, -0.34], [0.36, -0.36 + k * 0.05]);
  if (shut) pen.arc(pale, 0.013, 0.09, -0.41, 0.022, Math.PI * 1.1, Math.PI * 1.9);
  else pen.line(pale, 0.013, [0.07, -0.42], [0.11, -0.415]);
  // Both hands turned up: what is it about, please?
  for (const s of [-1, 1]) {
    const [x, y] = [s * 0.27 + 0.02, vote === 'rest' ? -0.2 : -0.36];
    pen.limb(lerpColor(coat, ink, 0.1), [[s * 0.1, -0.2], [s * 0.2, -0.18], [x, y + 0.04]], [0.045, 0.04, 0.036]);
    for (const k of [-1, 0, 1]) pen.limb(pink, [[x, y + 0.02], [x + k * 0.034, y - 0.05]], [0.024, 0.012]);
  }
  pen.blob(brown, hill);
  for (const [x, y] of [[-0.2, -0.08], [0.05, -0.13], [0.2, -0.05], [-0.05, -0.04]]) pen.disc(lerpColor(brown, ink, 0.3), x, y, 0.024, 0.016);
};

const hedgehog: Member = (pen, { brown, sand, ink, pale }, vote, shut) => {
  const spikes = lerpColor(brown, ink, 0.35);
  for (let i = 0; i < 15; i++) {
    const a = Math.PI * (0.62 + i * 0.075);
    pen.poly(i % 2 ? spikes : lerpColor(spikes, sand, 0.22), [polar(0.24, a - 0.13, 0, -0.26), polar(0.4, a, 0, -0.26), polar(0.24, a + 0.13, 0, -0.26)]);
  }
  pen.disc(spikes, -0.02, -0.26, 0.27);
  pen.blob(sand, [[0.0, -0.46], [0.16, -0.42], [0.34, -0.31], [0.18, -0.24], [0.17, -0.02], [0.0, 0], [-0.04, -0.24]]);
  pen.disc(ink, 0.35, -0.32, 0.026);
  pen.disc(lerpColor(sand, ink, 0.2), 0.02, -0.42, 0.036);
  lookOut(pen, sand, [[0.15, -0.36]], shut, 0.018);
  pen.disc(lerpColor(sand, pale, 0.5), 0.09, -0.12, 0.055, 0.075);
  pen.limb(sand, vote === 'up' ? [[0.03, -0.2], [0.02, -0.36], [0.06, -0.56]] : [[0.05, -0.2], [0.16, -0.16], [0.24, -0.2]], [0.03, 0.026, 0.026]);
  pen.disc(lerpColor(sand, ink, 0.25), 0.1, -0.012, 0.06, 0.024);
};

const frog: Member = (pen, { green, pale, gold, ink }, vote, shut) => {
  const dark = lerpColor(green, ink, 0.22);
  for (const s of [-1, 1]) {
    pen.limb(dark, [[s * 0.1, -0.08], [s * 0.3, -0.18], [s * 0.18, -0.02]], [0.07, 0.055, 0.03]);
    for (const k of [0, 1, 2]) pen.limb(dark, [[s * 0.2, -0.02], [s * (0.2 + k * 0.05), 0.012]], [0.016, 0.012]);
  }
  pen.blob(green, [[0, -0.5], [0.2, -0.4], [0.24, -0.2], [0.12, 0], [-0.12, 0], [-0.24, -0.2], [-0.2, -0.4]]);
  pen.blob(lerpColor(green, pale, 0.65), [[0, -0.27], [0.16, -0.22], [0.1, -0.02], [-0.1, -0.02], [-0.16, -0.22]]);
  for (const s of [-1, 1]) {
    pen.disc(green, s * 0.12, -0.5, 0.075);
    pen.disc(gold, s * 0.12, -0.51, 0.046);
    if (shut) pen.line(ink, 0.014, [s * 0.12 - 0.035, -0.51], [s * 0.12 + 0.035, -0.51]);
    else pen.disc(ink, s * 0.12 + 0.01, -0.51, 0.026, 0.018);
  }
  pen.curve(ink, 0.014, [[-0.15, -0.36], [0, -0.32], [0.15, -0.36]]);
  if (vote === 'up') pen.limb(green, [[0.15, -0.26], [0.26, -0.34], [0.25, -0.6]], [0.036, 0.028, 0.026]);
  else pen.limb(green, [[0.15, -0.26], [0.22, -0.14], [0.16, -0.04]], [0.036, 0.028, 0.026]);
};

const squirrel: Member = (pen, { fox: coat, brown, pale, ink, gold }, vote, shut) => {
  const tone = lerpColor(coat, brown, 0.35);
  pen.limb(lerpColor(tone, ink, 0.14), [[-0.1, -0.05], [-0.32, -0.14], [-0.32, -0.5], [-0.18, -0.72], [-0.36, -0.82]], [0.05, 0.12, 0.15, 0.12, 0.04]);
  pen.limb(lerpColor(tone, pale, 0.25), [[-0.3, -0.2], [-0.31, -0.48], [-0.2, -0.68]], [0.02, 0.045, 0.02]);
  sitter(pen, tone, pale, vote, 0.78, () => {
    for (const x of [-0.07, 0.04]) {
      pen.limb(tone, [[x, -0.7], [x - 0.02, -0.88]], [0.035, 0.012]);
      pen.limb(lerpColor(tone, ink, 0.3), [[x - 0.018, -0.86], [x - 0.03, -0.93]], [0.013, 0.004]);
    }
    pen.blob(tone, [[-0.11, -0.64], [0, -0.75], [0.12, -0.69], [0.2, -0.58], [0.08, -0.51], [-0.08, -0.53]]);
    pen.disc(pale, 0.12, -0.565, 0.055, 0.04);
    pen.disc(ink, 0.195, -0.595, 0.018);
    lookOut(pen, tone, [[0.06, -0.64]], shut);
  }, (p) => {
    if (vote === 'up') return;
    p.disc(gold, 0.2, -0.26, 0.05, 0.062);
    p.blob(brown, [[0.14, -0.29], [0.2, -0.345], [0.26, -0.29], [0.2, -0.28]]);
  });
};

const mouse: Member = (pen, { grey, pink, ink, pale }, vote, shut) => {
  pen.curve(pink, 0.018, [[-0.1, -0.03], [-0.3, 0], [-0.4, -0.12], [-0.3, -0.2]]);
  sitter(pen, grey, pale, vote, 0.62, () => {
    pen.disc(lerpColor(grey, ink, 0.18), 0.05, -0.74, 0.08);
    pen.blob(grey, [[-0.09, -0.62], [0, -0.7], [0.11, -0.64], [0.23, -0.54], [0.08, -0.48], [-0.06, -0.5]]);
    pen.disc(grey, -0.08, -0.74, 0.1);
    pen.disc(pink, -0.075, -0.735, 0.062);
    pen.disc(pink, 0.225, -0.55, 0.02);
    lookOut(pen, grey, [[0.08, -0.6]], shut, 0.017);
  });
};

// ── What they talk about. Each picture is drawn inside a circle of radius one. ─────────

interface Ink {
  pen: Pen;
  line: string;
  tints: readonly string[];
}

const ACORN = (pen: Pen, line: string, cup: string, nut: string, x = 0, y = 0, r = 1) => pen.at(x, y, r, (p) => {
  p.blob(nut, [[-0.42, -0.05], [0.42, -0.05], [0.34, 0.42], [0, 0.78], [-0.34, 0.42]]);
  p.blob(cup, [[-0.54, -0.02], [-0.42, -0.4], [0, -0.52], [0.42, -0.4], [0.54, -0.02], [0, 0.06]]);
  p.line(line, 0.12, [0, -0.5], [0.1, -0.78]);
});

const WORDS: Record<string, (ink: Ink) => void> = {
  acorn: ({ pen, line, tints }) => ACORN(pen, line, tints[1], tints[0]),
  /** Seen from the other side */
  upside: ({ pen, line, tints }) => pen.at(0, 0, 1, (p) => ACORN(p, line, tints[1], tints[2]), Math.PI),
  path: ({ pen, line, tints }) => {
    pen.limb(tints[0], [[-0.3, 0.75], [0.3, 0.35], [-0.3, 0.0], [0.15, -0.35], [0.0, -0.62]], [0.26, 0.2, 0.14, 0.09, 0.04]);
    pen.line(line, 0.09, [0.55, 0.6], [0.55, -0.2]);
    pen.poly(tints[1], [[0.25, -0.35], [0.75, -0.35], [0.95, -0.17], [0.75, 0.0], [0.25, 0.0]]);
  },
  moon: ({ pen, line, tints }) => {
    pen.form(tints[0], (c) => {
      c.arc(0, 0, 0.68, Math.PI * 0.32, Math.PI * 1.62);
      c.quadraticCurveTo(-0.35, 0, 0.68 * Math.cos(Math.PI * 0.32), 0.68 * Math.sin(Math.PI * 0.32));
    });
    for (const [x, y, r] of [[0.42, -0.2, 0.09], [0.6, 0.24, 0.07], [0.2, 0.12, 0.05]]) pen.disc(line, x, y, r);
  },
  /** No axes in this forest */
  noAxe: ({ pen, line, tints }) => {
    pen.limb(tints[1], [[-0.42, 0.62], [0.28, -0.52]], [0.08, 0.07]);
    pen.blob(line, [[0.08, -0.56], [0.36, -0.72], [0.74, -0.34], [0.56, 0.02], [0.4, -0.2]]);
    for (const s of [-1, 1]) pen.limb(tints[2], [[-0.66, s * -0.62], [0.66, s * 0.62]], [0.085, 0.085]);
  },
  /** His thoughts go round and round */
  tangle: ({ pen, line }) => pen.curve(line, 0.12, Array.from({ length: 22 }, (_, i): Dot => polar(0.08 + i * 0.03, i * 0.72, 0, 0.02))),
  papers: ({ pen, line, tints }) => {
    for (const [i, turn] of [-0.3, 0, 0.28].entries()) pen.at((i - 1) * 0.22, 0.05, 1, (p) => {
      p.box(i === 1 ? tints[0] : lerpColor(tints[0], line, 0.25), -0.34, -0.62, 0.68, 1.1, 0.06);
      if (i === 2) for (let k = 0; k < 4; k++) p.line(line, 0.07, [-0.2, -0.4 + k * 0.22], [k === 3 ? 0 : 0.2, -0.4 + k * 0.22]);
    }, turn);
  },
  /** Something short */
  short: ({ pen, line }) => pen.disc(line, 0, 0.05, 0.3),
  carrot: ({ pen, line, tints }) => {
    for (const a of [-0.5, 0, 0.5]) pen.limb(tints[1], [[0.28, -0.32], polar(0.55, a - 0.8, 0.28, -0.32)], [0.05, 0.1]);
    pen.blob(tints[2], [[0.1, -0.44], [0.42, -0.14], [-0.1, 0.36], [-0.62, 0.68], [-0.3, 0.1]]);
    for (const [x, y] of [[0.0, -0.08], [-0.16, 0.2]]) pen.line(line, 0.05, [x, y], [x + 0.18, y + 0.13]);
  },
  sprout: ({ pen, line, tints }) => {
    pen.limb(line, [[0, 0.65], [0.02, 0.1], [0, -0.2]], [0.06, 0.05, 0.04]);
    for (const s of [-1, 1]) pen.blob(tints[1], [[0, -0.15], [s * 0.3, -0.62], [s * 0.78, -0.62], [s * 0.6, -0.18]]);
    pen.limb(tints[0], [[-0.6, 0.66], [0.6, 0.66]], [0.09, 0.09]);
  },
  den: ({ pen, line, tints }) => {
    pen.blob(tints[1], [[-0.85, 0.55], [-0.5, -0.3], [0.1, -0.6], [0.65, -0.1], [0.85, 0.55]]);
    pen.form(line, (c) => {
      c.moveTo(-0.3, 0.58);
      c.arc(0, 0.22, 0.3, Math.PI, TAU);
      c.lineTo(0.3, 0.58);
      c.closePath();
    });
  },
  dam: ({ pen, line, tints }) => {
    for (const [x, y, half] of [[0, 0.36, 0.68], [0.05, 0.06, 0.52], [-0.04, -0.24, 0.34]]) {
      pen.limb(tints[1], [[x - half, y], [x + half, y]], [0.13, 0.13]);
      pen.disc(line, x + half, y, 0.1);
    }
    for (const y of [0.6, 0.76]) pen.curve(tints[0], 0.07, [[-0.7, y], [-0.35, y - 0.08], [0, y], [0.35, y - 0.08], [0.7, y]]);
  },
  pond: ({ pen, line, tints }) => {
    pen.disc(tints[0], 0, 0.25, 0.78, 0.36);
    pen.disc(tints[1], -0.2, 0.22, 0.3, 0.13);
    pen.arc(line, 0.08, 0.36, -0.2, 0.2, Math.PI * 1.1, Math.PI * 1.9);
    pen.arc(line, 0.08, -0.15, -0.45, 0.2, Math.PI * 1.1, Math.PI * 1.9);
  },
  leaf: ({ pen, line, tints }) => {
    pen.blob(tints[2], [[-0.55, 0.55], [-0.5, -0.1], [0.05, -0.6], [0.65, -0.65], [0.6, -0.05], [0.1, 0.45]]);
    pen.curve(line, 0.07, [[-0.7, 0.7], [-0.2, 0.15], [0.45, -0.45]]);
  },
  cheese: ({ pen, line, tints }) => {
    pen.poly(tints[0], [[-0.7, 0.42], [0.7, 0.42], [0.7, 0.0], [-0.7, 0.32]]);
    pen.poly(lerpColor(tints[0], line, 0.18), [[-0.7, 0.3], [0.7, -0.02], [0.3, -0.42]]);
    for (const [x, y, r] of [[0.3, 0.24, 0.1], [-0.12, 0.33, 0.06], [0.52, 0.12, 0.05]]) pen.disc(line, x, y, r);
  },
};

interface Speaker {
  draw: Member;
  size: number;
  /** Height of the mouth */
  mouth: number;
  words: readonly (keyof typeof WORDS)[];
}
const LARGE: readonly Speaker[] = [
  { draw: bear, size: 0.44, mouth: 0.62, words: ['short', 'short'] },
  { draw: deer, size: 0.42, mouth: 0.62, words: ['noAxe', 'sprout'] },
  { draw: beaver, size: 0.4, mouth: 0.6, words: ['dam', 'path'] },
];
const MIDDLE: readonly Speaker[] = [
  { draw: badger, size: 0.4, mouth: 0.58, words: ['papers', 'papers'] },
  { draw: hare, size: 0.36, mouth: 0.6, words: ['carrot', 'moon'] },
  { draw: fox, size: 0.38, mouth: 0.6, words: ['den', 'moon'] },
  { draw: hare, size: 0.38, mouth: 0.6, words: ['sprout', 'carrot'] },
  { draw: squirrel, size: 0.37, mouth: 0.58, words: ['acorn', 'acorn'] },
];
const SMALL: readonly Speaker[] = [
  { draw: owl, size: 0.36, mouth: 0.72, words: ['upside', 'upside'] },
  { draw: mole, size: 0.4, mouth: 0.42, words: ['tangle', 'tangle'] },
  { draw: hedgehog, size: 0.36, mouth: 0.44, words: ['leaf', 'path'] },
  { draw: frog, size: 0.34, mouth: 0.52, words: ['pond', 'moon'] },
  { draw: mouse, size: 0.32, mouth: 0.62, words: ['cheese', 'noAxe'] },
];

/** Balloons are leaves and clouds. Both have a radius of about one. */
function balloonShape(kind: number): (c: Ctx) => void {
  if (kind === 0) return (c) => traceSmooth(c, [[0, -1.16], [0.62, -0.72], [0.98, 0.02], [0.66, 0.7], [0, 1.02], [-0.66, 0.7], [-0.98, 0.02], [-0.62, -0.72]]);
  if (kind === 1) return (c) => {
    const lobes = 8;
    for (let i = 0; i < lobes; i++) {
      const a = (i / lobes) * TAU;
      const [x, y] = polar(0.72, a);
      c.arc(x, y, 0.4, a - 1.05, a + 1.05);
    }
    c.closePath();
  };
  // An oak leaf with round lobes
  return (c) => traceSmooth(c, Array.from({ length: 14 }, (_, i) => polar(i % 2 ? 0.88 : 1.12, (i / 14) * TAU + 0.2)));
}

/** Places of the balloons in the crown, and which speaker each belongs to */
const CROWN: readonly { at: Dot; r: number; who: number }[] = [
  { at: [0.0, -1.16], r: 0.19, who: 4 },
  { at: [-0.33, -1.07], r: 0.18, who: 0 },
  { at: [0.34, -1.08], r: 0.18, who: 1 },
  { at: [-0.5, -0.8], r: 0.185, who: 2 },
  { at: [0.51, -0.81], r: 0.185, who: 3 },
  { at: [0.17, -0.85], r: 0.165, who: 5 },
  { at: [-0.18, -0.84], r: 0.15, who: 6 },
];

// scheme-mode: semantic — bg tints the mist, foregrounds for trunks, coats and balloons
export const treeStumpCouncil: PatternGenerator = {
  name: 'tree-stump-council',
  displayName: 'Tree Stump Council',
  description:
    'The forest meets around a stump: a badger has too many papers, an owl sees it upside down, hares vote with their ears, a mole asks what it is about, a bear says one word, and all balloons grow together into a tree.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const debate = getParam(options, paramDefs, 'debate');
    const forest = getParam(options, paramDefs, 'forest');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 62);
    const [slideX, slideY, firstLarge, firstMiddle, firstSmall, firstHue] = rolls(forkRand(rand), 6);
    const councilAt = forkPlaces(rand);
    const seatAt = forkPlaces(rand);
    const plantAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const reach = halfX + 0.1;
    const [across, down] = [1.42, 1.56];
    const [offX, offY] = [(slideX - 0.5) * across, 0.62 + (slideY - 0.5) * 0.24];

    const leafy = single ? look.brights[0] : near(look, 135, 0.42);
    const woods: Woods = {
      pale,
      ink,
      fox: lerpColor(near(look, 18, 0.54), near(look, 34, 0.6), 0.3),
      brown: lerpColor(near(look, 24, 0.36), ink, 0.12),
      hare: lerpColor(near(look, 34, 0.62), pale, 0.34),
      grey: lerpColor(ink, pale, 0.6),
      slate: lerpColor(lerpColor(ink, pale, 0.42), near(look, 215, 0.45), 0.4),
      green: near(look, 110, 0.58),
      gold: near(look, 44, 0.78),
      sand: lerpColor(near(look, 36, 0.7), pale, 0.3),
      pink: lerpColor(near(look, 4, 0.62), pale, 0.3),
      paper: lerpColor(pale, near(look, 42, 0.8), single ? 0 : 0.12),
    };
    const mistOf = (row: number) => {
      const hue = single ? look.brights[wrap(row, 2)] : near(look, [150, 45, 200, 100][wrap(row + Math.floor(firstHue * 4), 4)], 0.5);
      return night ? toned(look, lerpColor(bg, lerpColor(hue, leafy, 0.4), 0.5), 0.2) : lerpColor(bg, lerpColor(hue, leafy, 0.35), single ? 0.34 : 0.5);
    };
    const fills = single ? [woods.paper, lerpColor(woods.paper, look.brights[0], 0.18), woods.paper] : [woods.paper, lerpColor(woods.paper, near(look, 100, 0.66), 0.32), lerpColor(woods.paper, near(look, 44, 0.8), 0.4), lerpColor(woods.paper, near(look, 12, 0.66), 0.26)];

    const rows = Array.from({ length: Math.ceil((halfY - offY) / down) + 2 - Math.floor((-halfY - offY) / down) }, (_, i) => Math.floor((-halfY - offY) / down) + i);
    // First the forest, from below to above, so that each clearing hides the tops of the trunks under it
    for (const row of [...rows].reverse()) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const mist = mistOf(row);
      const top = ground + 0.1 - down;
      pen.flat(mist, -reach, top, reach * 2, down);
      const from = Math.floor((-halfX - 0.9 - shift) / across);
      const to = Math.ceil((halfX + 0.9 - shift) / across);

      // Trunks far away in the mist, then the large ones that frame each meeting
      for (let i = Math.floor((-halfX - shift) / 0.22) - 1; i * 0.22 + shift < halfX + 0.3; i++) {
        const [px, wide, tone] = rolls(plantAt(row, i, 1), 3);
        const [x, w] = [shift + (i + px) * 0.22, 0.03 + wide * 0.045];
        const color = lerpColor(mist, night ? pale : ink, (night ? 0.05 : 0.09) + tone * 0.07);
        pen.facet(color, [x - w, top], [x + w, top], [x + w * 1.25, ground], [x - w * 1.25, ground]);
      }
      const bark = night ? lerpColor(woods.brown, mist, 0.2) : lerpColor(woods.brown, ink, 0.16);
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const [lean, hollow, side] = rolls(plantAt(row, col, 2), 3);
        const w = 0.115;
        pen.blob(bark, [[x - w * 0.8 + lean * 0.05, top], [x + w * 0.8 + lean * 0.05, top], [x + w * 0.72, ground - 0.7], [x + w * 0.95, ground - 0.2], [x + w * 2.3, ground + 0.06], [x, ground + 0.1], [x - w * 2.3, ground + 0.06], [x - w * 0.95, ground - 0.2], [x - w * 0.72, ground - 0.7]]);
        const groove = lerpColor(bark, ink, 0.32);
        const shine = lerpColor(bark, pale, 0.16);
        for (const [dx, y0, y1] of [[-0.055, -1.2, -0.8], [0.03, -1.1, -0.55], [-0.03, -0.62, -0.2], [0.06, -0.45, -0.12], [-0.07, -0.4, -0.1]]) pen.limb(dx < 0 ? shine : groove, [[x + dx, ground + y0], [x + dx * 0.8 + 0.01, ground + (y0 + y1) / 2], [x + dx * 1.1, ground + y1]], [0.006, 0.013, 0.004]);
        // Somebody listens from a hollow
        const [hx, hy] = [x + (side - 0.5) * 0.03, ground - 0.62 - hollow * 0.2];
        pen.disc(shine, hx, hy, 0.074, 0.098);
        pen.disc(lerpColor(ink, bark, 0.1), hx, hy, 0.06, 0.084);
        if (hollow < 0.7) pen.clip((c) => c.ellipse(hx, hy, 0.06, 0.084, 0, 0, TAU), () => pen.at(hx, hy + 0.1, 0.2, (p) => (hollow < 0.35 ? owl : mouse)(p, woods, 'rest', false), 0, side < 0.5));
        else for (const s of [-1, 1]) pen.disc(woods.gold, hx + s * 0.02, hy, 0.008);
      }

      // The floor of the clearing
      const moss = night ? toned(look, lerpColor(mist, leafy, 0.5), 0.3) : lerpColor(mist, single ? look.brights[1] : lerpColor(leafy, ink, 0.12), single ? 0.42 : 0.62);
      // Leaves hang down from its lower edge and are the roof of the next one
      for (const [drop, tone, step] of [[0.36, lerpColor(moss, ink, 0.34), 0.17], [0.29, lerpColor(moss, ink, 0.16), 0.13]] as const) for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + 0.2; i++) {
        const [px, low, turn] = rolls(plantAt(row, i, drop > 0.3 ? 11 : 12), 3);
        const [x, y] = [shift + (i + px * 0.6) * step, ground + drop - 0.07 + low * 0.07];
        for (const a of [-0.5, 0.25, 0.9]) pen.blob(tone, [[x, y - 0.12], [x + a * 0.13 + 0.05, y - 0.02], [x + a * 0.12, y + 0.09 + turn * 0.03], [x + a * 0.13 - 0.06, y - 0.02]]);
      }
      pen.form(moss, (c) => {
        c.moveTo(-reach, ground + 0.24);
        for (let x = -reach; x <= reach + 0.1; x += 0.1) c.lineTo(x, ground - 0.075 + Math.sin(x * 4.4 + row) * 0.012 + Math.sin(x * 1.7 + row * 2) * 0.022);
        c.lineTo(reach + 0.1, ground + 0.24);
        for (let x = reach + 0.1; x > -reach; x -= 0.16) c.quadraticCurveTo(x - 0.08, ground + 0.31, x - 0.16, ground + 0.24);
        c.closePath();
      });
      for (let i = Math.floor((-halfX - shift) / 0.13) - 1; i * 0.13 + shift < halfX + 0.2; i++) {
        const [px, py, tint, turn, there] = rolls(plantAt(row, i, 3), 5);
        if (there > forest) continue;
        const [x, y] = [shift + (i + px) * 0.13, ground - 0.02 + py * 0.24];
        const color = [woods.gold, woods.fox, lerpColor(moss, pale, 0.3), lerpColor(moss, ink, 0.25)][Math.floor(tint * 4)];
        pen.blob(color, [polar(0.028, turn * TAU, x, y), polar(0.013, turn * TAU + 1.6, x, y), polar(0.028, turn * TAU + Math.PI, x, y), polar(0.013, turn * TAU - 1.6, x, y)]);
      }
    }

    // Then the meetings
    for (const row of rows) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const mist = mistOf(row);
      const from = Math.floor((-halfX - 0.9 - shift) / across);
      const to = Math.ceil((halfX + 0.9 - shift) / across);
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const serial = col + row * 2;
        const cast = [
          LARGE[wrap(serial + Math.floor(firstLarge * 3), 3)],
          LARGE[wrap(serial + 1 + Math.floor(firstLarge * 3), 3)],
          MIDDLE[wrap(serial * 2 + Math.floor(firstMiddle * 5), 5)],
          MIDDLE[wrap(serial * 2 + 1 + Math.floor(firstMiddle * 5), 5)],
          SMALL[wrap(serial * 2 + Math.floor(firstSmall * 5), 5)],
          SMALL[wrap(serial * 2 + 3 + Math.floor(firstSmall * 5), 5)],
        ];
        const seats: readonly { x: number; y: number; high: number; mirror: boolean; seat: 'log' | 'cap' | 'stump' | 'none' }[] = [
          { x: -0.29, y: -0.02, high: 0.05, mirror: false, seat: 'log' },
          { x: 0.3, y: -0.02, high: 0.05, mirror: true, seat: 'log' },
          { x: -0.5, y: 0.1, high: 0.09, mirror: false, seat: 'cap' },
          { x: 0.5, y: 0.1, high: 0.09, mirror: true, seat: 'cap' },
          { x: 0, y: 0.05, high: 0.2, mirror: councilAt(row, col)() < 0.5, seat: 'stump' },
          { x: 0.25, y: 0.16, high: 0, mirror: true, seat: 'none' },
        ];
        const talk = seats.map((_, k) => {
          const [mood, vote, word] = rolls(seatAt(row, col, k), 3);
          return { shut: mood < 0.3, vote: (vote < debate * 0.62 ? 'up' : vote < 0.8 ? 'point' : 'rest') as Vote, word: Math.floor(word * 2) };
        });
        const mouthOf = (k: number): Dot => {
          const { x: sx, y: sy, high, mirror } = seats[k];
          const { size, mouth } = cast[k];
          return [x + sx + (mirror ? -1 : 1) * size * 0.29, ground + sy - high - size * 1.08 * mouth];
        };

        // The voices are roots that join into one trunk
        const voice = night ? lerpColor(woods.brown, pale, 0.24) : lerpColor(lerpColor(woods.brown, near(look, 24, 0.44), 0.6), woods.gold, single ? 0 : 0.16);
        const knot: Dot = [x, ground - 0.6];
        const crown: Dot = [x + 0.01, ground - 0.78];
        const said = CROWN.map((balloon, i) => ({ ...balloon, i, there: i < 4 || councilAt(row, col, i)() < debate * 1.15 }));
        const branches = said.filter(({ there, who }) => there && who < 6);
        for (const { at, i } of branches) {
          const end: Dot = [x + at[0], ground + at[1]];
          pen.limb(i % 2 ? voice : lerpColor(voice, ink, 0.1), [between(knot, crown, 0.5), between(crown, end, 0.45), end], [0.036, 0.026, 0.014]);
        }
        pen.limb(voice, [[x, ground - 0.5], knot, crown, [x, ground - 0.95]], [0.05, 0.046, 0.044, 0.024]);

        const seated = (k: number) => {
          const { x: sx, y: sy, high, mirror, seat } = seats[k];
          const [px, py] = [x + sx, ground + sy];
          const wood = lerpColor(woods.brown, pale, 0.18);
          pen.disc(withAlpha(ink, 0.22), px, py + 0.012, 0.19, 0.032);
          if (seat === 'log') {
            pen.box(wood, px - 0.17, py - high - 0.035, 0.34, 0.09, 0.045);
            pen.line(lerpColor(wood, ink, 0.3), 0.007, [px - 0.1, py - 0.045], [px + 0.06, py - 0.04]);
            for (const [r, tone] of [[0.045, lerpColor(wood, pale, 0.45)], [0.028, wood], [0.013, lerpColor(wood, pale, 0.45)]] as const) pen.disc(tone, px + (mirror ? 0.15 : -0.15), py - high + 0.01, r * 0.8, r);
          } else if (seat === 'cap') {
            pen.limb(lerpColor(pale, woods.sand, 0.4), [[px, py - 0.06], [px, py]], [0.045, 0.06]);
            const cap = [woods.fox, woods.gold, near(look, 4, 0.46)][wrap(serial + k, 3)];
            pen.form(cap, (c) => {
              c.moveTo(px - 0.17, py - 0.035);
              c.bezierCurveTo(px - 0.16, py - 0.14, px + 0.16, py - 0.14, px + 0.17, py - 0.035);
              c.quadraticCurveTo(px, py - 0.01, px - 0.17, py - 0.035);
            });
            for (const [dx, dy, r] of [[-0.09, -0.06, 0.016], [-0.02, -0.075, 0.011], [0.09, -0.06, 0.018]]) pen.disc(pale, px + dx, py + dy, r, r * 0.7);
          } else if (seat === 'stump') {
            const cut = lerpColor(woods.sand, wood, 0.15);
            pen.blob(wood, [[px - 0.2, py - 0.2], [px - 0.2, py - 0.08], [px - 0.32, py + 0.045], [px - 0.1, py + 0.02], [px, py + 0.075], [px + 0.13, py + 0.02], [px + 0.33, py + 0.05], [px + 0.2, py - 0.08], [px + 0.2, py - 0.2]]);
            for (const dx of [-0.13, -0.05, 0.05, 0.12]) pen.limb(lerpColor(wood, ink, 0.32), [[px + dx, py - 0.13], [px + dx * 1.1, py - 0.03]], [0.008, 0.004]);
            pen.disc(lerpColor(wood, ink, 0.3), px, py - 0.198, 0.212, 0.06);
            pen.disc(cut, px, py - 0.205, 0.2, 0.053);
            for (const r of [0.75, 0.5, 0.26]) pen.stroke(lerpColor(cut, wood, 0.6), 0.007, (c) => c.ellipse(px + 0.01, py - 0.205, 0.2 * r, 0.053 * r, 0, 0, TAU));
          }
          const { draw, size } = cast[k];
          pen.at(px, py - high, size * 1.08, (p) => draw(p, woods, talk[k].vote, talk[k].shut), 0, mirror);
        };
        // Thin roots start behind each head
        for (const { who } of branches) {
          const [mx, my] = mouthOf(who);
          const bend: Dot = [mix(mx, x, 0.4), Math.min(my - 0.1, ground - 0.42)];
          pen.limb(voice, who === 4 ? [[x + (mx - x) * 0.6, my - 0.05], [x, ground - 0.55]] : [[mx, my - 0.035], bend, [x, ground - 0.57]], who === 4 ? [0.008, 0.04] : [0.006, 0.016, 0.03]);
        }
        for (const k of [0, 1, 4, 2, 3, 5]) seated(k);

        // Leaves and clouds with what everybody means
        for (const { at, r, who, i, there } of said) {
          if (!there) continue;
          const [kindRoll, tilt, fill] = rolls(councilAt(row, col, i + 20), 3);
          const size = r * balloonSize * (0.96 + tilt * 0.1);
          const kind = Math.floor(kindRoll * 3);
          const turn = at[0] * 0.9 + (tilt - 0.5) * 0.3;
          const paper = fills[Math.floor(fill * fills.length)];
          pen.at(x + at[0], ground + at[1], size, (p) => {
            const shape = balloonShape(kind);
            p.ctx.save();
            p.ctx.rotate(turn);
            p.ctx.translate(0.07, 0.09);
            p.form(withAlpha(ink, 0.24), shape);
            p.ctx.translate(-0.07, -0.09);
            p.form(paper, shape);
            // Light veins, as in a leaf
            const vein = lerpColor(paper, leafy, 0.3);
            if (kind !== 1) p.clip(shape, () => {
              p.line(vein, 0.045, [0, 1.2], [0, -1.2]);
              for (const y of [-0.5, -0.1, 0.3, 0.7]) for (const s of [-1, 1]) p.line(vein, 0.035, [0, y], [s * 0.9, y - 0.45]);
            });
            p.ctx.restore();
            const tints = [woods.gold, single ? look.brights[0] : leafy, near(look, 14, 0.5)].map((color) => distinct(paper, [color, lerpColor(color, ink, 0.4), ink], 70));
            const speaker = cast[Math.min(5, who)];
            const word = who === 6 ? (['noAxe', 'path', 'moon', 'acorn'] as const)[wrap(serial, 4)] : speaker.words[talk[who].word];
            p.at(0, 0.02, 0.7, (q) => WORDS[word]({ pen: q, line: lerpColor(ink, leafy, 0.12), tints }), turn * 0.25);
          });
        }
      }

      // Ferns and mushrooms grow in front of the trunks
      for (let col = from; col <= to; col++) for (const s of [-1, 1]) {
        const [there, tall, what] = rolls(plantAt(row, col, 7 + s), 3);
        if (there > forest * 1.1) continue;
        const [x, y] = [shift + (col + 0.5) * across + s * (0.07 + tall * 0.06), ground + 0.15];
        const green = night ? lerpColor(leafy, mist, 0.15) : lerpColor(leafy, ink, 0.22);
        if (what < 0.68) for (let f = 0; f < 5; f++) {
          const a = -Math.PI / 2 + (f - 2) * 0.42;
          const long = 0.2 + tall * 0.12 - Math.abs(f - 2) * 0.02;
          const tip = polar(long, a + (f - 2) * 0.12, x, y);
          const rib = between([x, y], tip, 0.55);
          pen.limb(green, [[x, y], [rib[0], rib[1] - 0.02], tip], [0.008, 0.007, 0.003]);
          for (let k = 1; k < 7; k++) for (const e of [-1, 1]) {
            const t = k / 7;
            const p = between([x, y], tip, t);
            pen.limb(f % 2 ? green : lerpColor(green, pale, 0.12), [[p[0], p[1] - 0.02 * Math.sin(t * Math.PI)], polar(0.06 * (1.1 - t), a + e * 1.05, p[0], p[1] - 0.02 * Math.sin(t * Math.PI))], [0.012, 0.004]);
          }
        } else for (const [dx, h, r] of [[0, 0.13, 0.06], [0.08, 0.08, 0.042]]) {
          pen.limb(lerpColor(pale, woods.sand, 0.3), [[x + dx, y], [x + dx, y - h]], [0.017, 0.013]);
          pen.form(near(look, 4, 0.46), (c) => {
            c.arc(x + dx, y - h + 0.012, r, Math.PI, TAU);
            c.closePath();
          });
          for (const [ex, ey] of [[-0.5, -0.35], [0.1, -0.65], [0.55, -0.3]]) pen.disc(pale, x + dx + ex * r, y - h + 0.012 + ey * r, r * 0.13);
        }
      }
    }
    ctx.restore();
  },
};
