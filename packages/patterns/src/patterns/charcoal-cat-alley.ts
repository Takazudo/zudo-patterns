import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'catSize', label: 'Cat Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'smudge', label: 'Smudge (how much the hand has wiped)', min: 0.2, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'alley', label: 'Alley (how lively it is)', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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

function note(pen: Pen, color: string, r: number, pair = false) {
  pen.disc(color, -r * 0.3, r * 0.5, r * 0.34, r * 0.25, -0.4);
  pen.line(color, r * 0.14, [0, r * 0.45], [0, -r * 0.7]);
  if (pair) {
    pen.disc(color, r * 0.6, r * 0.35, r * 0.34, r * 0.25, -0.4);
    pen.line(color, r * 0.14, [r * 0.9, r * 0.3], [r * 0.9, -r * 0.85]);
    pen.line(color, r * 0.28, [0, -r * 0.65], [r * 0.9, -r * 0.8]);
  } else pen.line(color, r * 0.16, [0, -r * 0.7], [r * 0.45, -r * 0.3]);
}

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

interface Sheet {
  look: Look;
  /** Charcoal, half wiped charcoal, the paper of the wall, and what an eraser leaves */
  coal: string;
  grey: string;
  paper: string;
  wiped: string;
  /** Flat accents: windows, and two for eyes and small things */
  lamp: string;
  spot: string;
  third: string;
  smudge: number;
}

/** Unevenness of the hand, the same for the same place */
const shake = (n: number) => {
  const v = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return v - Math.floor(v);
};

/** Dashes and gaps of uneven length, as the grain of the paper leaves them */
const crumbs = (n: number, w: number, dash: number, space: number) => Array.from({ length: 10 }, (_, k) => w * (k % 2 ? space : dash) * (0.25 + shake(n * 1.7 + k) ** 2 * 2.2));

/** One broad stroke of charcoal: solid in the middle, broken at its edges, with grain inside */
function coalStroke(pen: Pen, color: string, w: number, points: readonly Dot[], n: number, gap?: string) {
  const { ctx } = pen;
  pen.stroke(color, w * 0.86, (c) => points.forEach((p) => c.lineTo(...p)));
  // Never finer than the paper can show
  const fine = Math.max(w * 0.1, 1.3 / pen.pixel);
  if (w * pen.pixel < 5) return;
  const [a, b] = [points[0], points[points.length - 1]];
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const [nx, ny] = [-(b[1] - a[1]) / long, (b[0] - a[0]) / long];
  const side = (at: number) => (c: Ctx) => points.forEach(([x, y]) => c.lineTo(x + nx * at, y + ny * at));
  ctx.save();
  ctx.lineCap = 'butt';
  for (const [k, at] of [[0, -0.47], [1, 0.47]] as const) {
    ctx.setLineDash(crumbs(n + k, w, 0.6, 0.3));
    pen.stroke(color, fine * 1.5, side(at * w));
  }
  if (gap) for (const [k, at] of [[2, -0.3], [3, -0.14], [4, 0.06], [5, 0.22], [6, 0.36]] as const) {
    ctx.setLineDash(crumbs(n + k, w, 0.34, 1.7));
    ctx.lineDashOffset = shake(n + k + 3) * w * 4;
    pen.stroke(gap, fine * (0.45 + shake(n + k) * 0.5), side(at * w));
  }
  ctx.restore();
}

/** Wiped with the thumb: three soft steps */
function wipe(pen: Pen, color: string, x: number, y: number, rx: number, ry: number, turn = 0) {
  pen.at(x, y, 1, (p) => {
    for (const [r, alpha] of [[1, 0.16], [0.78, 0.2], [0.52, 0.26]]) p.disc(withAlpha(color, alpha), 0, 0, rx * r, ry * r);
  }, turn);
}

interface Puss {
  fur?: 'coal' | 'grey' | 'white';
  eyes?: 'open' | 'shut' | 'big';
  mouth?: boolean;
  turn?: number;
}

/** A head, radius 0.22, looking at us */
function catHead(pen: Pen, d: Sheet, x: number, y: number, { fur = 'coal', eyes = 'open', mouth = false, turn = 0 }: Puss, eye: string) {
  const tone = fur === 'coal' ? d.coal : fur === 'grey' ? d.grey : d.wiped;
  const chalk = fur === 'white' ? d.coal : d.wiped;
  pen.at(x, y, 1, (p) => {
    const line = fur === 'white' ? 0.035 : 0;
    p.form(tone, (c) => {
      c.moveTo(-0.21, 0.02);
      c.lineTo(-0.23, -0.33);
      c.lineTo(-0.08, -0.19);
      c.lineTo(0.08, -0.19);
      c.lineTo(0.23, -0.33);
      c.lineTo(0.21, 0.02);
      c.quadraticCurveTo(0.17, 0.19, 0, 0.19);
      c.quadraticCurveTo(-0.17, 0.19, -0.21, 0.02);
    }, line, d.coal);
    for (const s of [-1, 1]) {
      if (eyes === 'shut') p.arc(chalk, 0.026, s * 0.095, -0.02, 0.045, 0.2, Math.PI - 0.2);
      else {
        p.disc(eye, s * 0.095, -0.02, eyes === 'big' ? 0.072 : 0.06, eyes === 'big' ? 0.078 : 0.05);
        p.disc(d.coal, s * 0.095, -0.02, eyes === 'big' ? 0.035 : 0.016, 0.044);
      }
      for (const dy of [0, 0.05]) p.line(chalk, 0.014, [s * 0.12, 0.08 + dy * 0.4], [s * 0.34, 0.05 + dy * 1.6]);
    }
    if (mouth) {
      p.disc(d.third, 0, 0.11, 0.055, 0.065);
    } else for (const s of [-1, 1]) p.arc(chalk, 0.018, s * 0.032, 0.08, 0.032, 0.1, Math.PI - 0.1);
  }, turn);
}

type Stand = 'sit' | 'walk' | 'arch' | 'loaf' | 'leap' | 'sing' | 'back' | 'curl' | 'reach';
/** One cat of a few strokes, feet at y = 0, looking to the right, about 1 long */
function cat(pen: Pen, d: Sheet, pose: Stand, n: number, puss: Puss = {}) {
  const { fur = 'coal' } = puss;
  const tone = fur === 'coal' ? d.coal : fur === 'grey' ? d.grey : d.wiped;
  const eye = n % 2 ? d.lamp : d.spot;
  const grain = fur === 'coal' ? d.grey : fur === 'grey' ? d.wiped : d.grey;
  const body = (points: Dot[], widths: number[]) => {
    if (fur === 'white') pen.limb(d.coal, points, widths.map((w) => w + 0.032), 0);
    pen.limb(tone, points, widths, 0);
  };
  const tail = (points: Dot[]) => {
    const smooth = sampleLimb(points, [1], 5).map(([x, y]): Dot => [x, y]);
    if (fur === 'white') pen.stroke(d.coal, 0.16, (c) => smooth.forEach((p) => c.lineTo(...p)));
    coalStroke(pen, tone, 0.11, smooth, n);
  };
  const leg = (...points: Dot[]) => body(points, points.map((_, i) => (i ? 0.058 : 0.085)));
  /** Strokes of the side of the coal along the back */
  const strokes = (...list: [Dot, Dot, Dot][]) => {
    if (pen.pixel < 40) return;
    list.forEach((points, i) => {
      pen.ctx.save();
      pen.ctx.setLineDash(crumbs(n + i, 0.2, 0.6, 0.4));
      pen.curve(grain, 0.024, points, false);
      pen.ctx.restore();
    });
  };
  if (pose === 'sit') {
    tail([[-0.2, -0.08], [-0.46, -0.04], [-0.58, -0.22], [-0.48, -0.36]]);
    body([[-0.14, -0.2], [-0.04, -0.46], [0.08, -0.72]], [0.25, 0.21, 0.13]);
    leg([0.08, -0.4], [0.13, -0.05]);
    leg([-0.02, -0.3], [0.02, -0.05]);
    strokes([[-0.32, -0.2], [-0.22, -0.44], [-0.06, -0.66]], [[-0.24, -0.12], [-0.14, -0.32], [-0.04, -0.52]]);
    catHead(pen, d, 0.14, -0.9, puss, eye);
  } else if (pose === 'walk') {
    tail([[-0.46, -0.44], [-0.68, -0.62], [-0.66, -0.88], [-0.52, -0.98]]);
    leg([-0.36, -0.36], [-0.46, -0.18], [-0.36, -0.04]);
    leg([-0.28, -0.36], [-0.18, -0.04]);
    leg([0.26, -0.38], [0.2, -0.04]);
    leg([0.32, -0.4], [0.46, -0.2], [0.42, -0.05]);
    body([[-0.36, -0.42], [0, -0.44], [0.32, -0.5]], [0.17, 0.155, 0.16]);
    strokes([[-0.4, -0.52], [0, -0.54], [0.3, -0.6]], [[-0.3, -0.4], [0, -0.42], [0.2, -0.44]]);
    catHead(pen, d, 0.5, -0.68, puss, eye);
  } else if (pose === 'arch') {
    tail([[-0.38, -0.4], [-0.52, -0.7], [-0.48, -1.0], [-0.6, -1.2]]);
    leg([-0.34, -0.4], [-0.38, -0.04]);
    leg([-0.24, -0.4], [-0.24, -0.04]);
    leg([0.24, -0.4], [0.26, -0.04]);
    leg([0.32, -0.4], [0.4, -0.05]);
    body([[-0.32, -0.36], [-0.2, -0.66], [0.04, -0.78], [0.24, -0.62], [0.34, -0.42]], [0.13, 0.17, 0.18, 0.16, 0.14]);
    for (let k = 0; k < 9; k++) {
      const a = Math.PI * (1.06 + k * 0.11);
      pen.line(tone, 0.04, [Math.cos(a) * 0.36 + 0.02, -0.52 + Math.sin(a) * 0.4], [Math.cos(a) * (0.47 + shake(n + k) * 0.06) + 0.02, -0.52 + Math.sin(a) * 0.53]);
    }
    catHead(pen, d, 0.46, -0.44, puss, eye);
  } else if (pose === 'loaf') {
    tail([[-0.36, -0.1], [-0.56, 0.0], [-0.6, 0.22], [-0.5, 0.36]]);
    body([[-0.28, -0.19], [0, -0.22], [0.26, -0.2]], [0.19, 0.22, 0.18]);
    strokes([[-0.4, -0.22], [-0.1, -0.36], [0.16, -0.36]], [[-0.3, -0.14], [0, -0.2], [0.2, -0.18]]);
    catHead(pen, d, 0.32, -0.42, puss, eye);
  } else if (pose === 'leap') {
    tail([[-0.46, -0.5], [-0.7, -0.46], [-0.86, -0.6]]);
    leg([-0.36, -0.46], [-0.6, -0.26], [-0.74, -0.28]);
    leg([-0.3, -0.42], [-0.46, -0.16], [-0.6, -0.12]);
    leg([0.3, -0.62], [0.56, -0.62], [0.7, -0.7]);
    leg([0.28, -0.56], [0.52, -0.46], [0.66, -0.5]);
    body([[-0.34, -0.48], [0, -0.62], [0.32, -0.66]], [0.17, 0.15, 0.15]);
    strokes([[-0.4, -0.58], [-0.06, -0.72], [0.24, -0.76]]);
    catHead(pen, d, 0.46, -0.86, puss, eye);
  } else if (pose === 'sing') {
    tail([[-0.2, -0.06], [-0.44, -0.12], [-0.4, -0.4], [-0.56, -0.5]]);
    body([[-0.12, -0.2], [-0.02, -0.46], [0.1, -0.74]], [0.24, 0.2, 0.13]);
    leg([0.12, -0.56], [0.3, -0.5], [0.4, -0.62]);
    leg([0.02, -0.3], [0.08, -0.05]);
    strokes([[-0.3, -0.2], [-0.2, -0.44], [-0.04, -0.68]]);
    catHead(pen, d, 0.14, -0.94, { ...puss, mouth: true, eyes: 'shut', turn: -0.3 }, eye);
  } else if (pose === 'back') { // It looks at the moon, not at us
    tail([[0.06, -0.08], [0.4, 0.02], [0.52, 0.24], [0.36, 0.4]]);
    body([[0, -0.2], [0, -0.44], [0, -0.7]], [0.27, 0.21, 0.13]);
    pen.poly(tone, [[-0.2, -0.78], [-0.21, -1.14], [-0.07, -1.02], [0.07, -1.02], [0.21, -1.14], [0.2, -0.78], [0, -0.68]], 0);
    strokes([[-0.12, -0.2], [-0.1, -0.44], [-0.04, -0.66]], [[0.12, -0.16], [0.1, -0.4], [0.06, -0.62]]);
  } else if (pose === 'curl') {
    body([[0.28, -0.12], [0.12, -0.3], [-0.16, -0.28], [-0.3, -0.12]], [0.13, 0.17, 0.18, 0.14]);
    body([[-0.3, -0.1], [0, -0.08], [0.26, -0.08]], [0.1, 0.09, 0.07]);
    strokes([[0.24, -0.26], [0, -0.42], [-0.26, -0.3]], [[0.16, -0.2], [0, -0.28], [-0.18, -0.2]]);
    catHead(pen, d, 0.3, -0.2, { ...puss, eyes: 'shut', turn: 0.3 }, eye);
  } else { // Stands up against something on the right
    tail([[-0.24, -0.2], [-0.48, -0.1], [-0.62, -0.26]]);
    leg([-0.16, -0.24], [-0.2, -0.05]);
    leg([-0.06, -0.26], [0.02, -0.05]);
    leg([0.12, -0.82], [0.36, -0.96], [0.42, -1.12]);
    leg([0.1, -0.74], [0.32, -0.76], [0.42, -0.86]);
    body([[-0.12, -0.26], [-0.04, -0.54], [0.08, -0.82]], [0.2, 0.17, 0.14]);
    strokes([[-0.28, -0.3], [-0.18, -0.56], [-0.04, -0.8]]);
    catHead(pen, d, 0.12, -1.06, puss, eye);
  }
}

function bin(pen: Pen, d: Sheet, n: number, lid: boolean) {
  pen.poly(d.coal, [[-0.44, -0.86], [0.44, -0.86], [0.36, 0], [-0.36, 0]], 0);
  pen.poly(d.grey, [[-0.36, -0.8], [0.36, -0.8], [0.3, -0.05], [-0.3, -0.05]], 0);
  for (const [k, x] of [[0, -0.2], [1, 0], [2, 0.2]]) coalStroke(pen, d.coal, 0.07, [[x * 1.1, -0.74], [x * 0.95, -0.08]], n + k);
  coalStroke(pen, d.wiped, 0.06, [[-0.3, -0.7], [-0.26, -0.2]], n + 4);
  if (lid) coalStroke(pen, d.coal, 0.14, [[-0.54, -0.9], [0.54, -0.92]], n + 7, d.grey);
}

function fishBone(pen: Pen, tone: string, dark: string) {
  for (const [color, grow] of [[dark, 0.05], [tone, 0]] as const) {
    pen.line(color, 0.05 + grow, [-0.46, 0], [0.34, 0]);
    for (let k = 0; k < 4; k++) pen.line(color, 0.045 + grow, [-0.24 + k * 0.15, -0.13 - k * 0.012], [-0.18 + k * 0.15, 0], [-0.24 + k * 0.15, 0.13 + k * 0.012]);
    pen.line(color, 0.05 + grow, [-0.6, -0.14], [-0.45, 0], [-0.6, 0.14]);
  }
  pen.poly(tone, [[0.32, -0.17], [0.6, -0.02], [0.32, 0.17]], 0);
  pen.stroke(dark, 0.03, (c) => [[0.32, -0.17], [0.6, -0.02], [0.32, 0.17], [0.32, -0.17]].forEach(([x, y]) => c.lineTo(x, y)));
  pen.disc(dark, 0.41, -0.04, 0.032);
}

function shoe(pen: Pen, tone: string, dark: string) {
  pen.form(tone, (c) => {
    c.moveTo(-0.22, -0.2);
    c.lineTo(-0.02, -0.2);
    c.quadraticCurveTo(0.06, -0.06, 0.28, -0.02);
    c.quadraticCurveTo(0.36, 0.06, 0.32, 0.1);
    c.lineTo(-0.24, 0.1);
    c.closePath();
  }, 0.03, dark);
  pen.line(dark, 0.055, [-0.24, 0.12], [0.33, 0.12]);
}

type Scene = (pen: Pen, d: Sheet, n: number) => void;
/** Down in the alley: up to 3 wide, less than 1.9 high */
const GROUND: readonly Scene[] = [
  (pen, d, n) => { // The singer gets a shoe
    pen.at(-0.5, 0, 1, (p) => bin(p, d, n, true));
    pen.at(-0.52, -0.96, 0.92, (p) => cat(p, d, 'sing', n));
    for (const [x, y, r] of [[0.1, -1.72, 0.1], [0.4, -1.5, 0.08]]) pen.at(x, y, r / 0.1, (p) => note(p, d.coal, 0.1));
    pen.at(0.62, -1.02, 1.15, (p) => shoe(p, d.third, d.coal), 0.5, true);
    for (const y of [0, 0.12]) coalStroke(pen, d.grey, 0.05, [[0.96, -1.28 + y], [1.32, -1.46 + y]], n + 3);
    pen.at(0.92, 0, 0.9, (p) => cat(p, d, 'sit', n + 1, { fur: 'white', eyes: 'shut' }), 0, true);
  },
  (pen, d, n) => { // Treasure
    pen.at(-0.86, 0, 1, (p) => cat(p, d, 'walk', n, { eyes: 'big' }));
    pen.at(0.02, -0.26, 1, (p) => fishBone(p, d.wiped, d.coal), -0.16);
    pen.at(0.96, 0, 1, (p) => cat(p, d, 'loaf', n + 1, { fur: 'grey', eyes: 'big' }), 0, true);
  },
  (pen, d, n) => { // Up the stairs one after the other
    for (let k = 0; k < 5; k++) {
      pen.flat(k % 2 ? d.grey : lerpColor(d.grey, d.paper, 0.35), -1.1 + k * 0.5, -0.24 * (k + 1), 2.5 - k * 0.5, 0.25);
      coalStroke(pen, d.coal, 0.1, [[-1.12 + k * 0.5, -0.24 * (k + 1)], [1.42, -0.24 * (k + 1)]], n + k, d.grey);
    }
    pen.at(-0.32, -0.55, 0.84, (p) => cat(p, d, 'walk', n), -0.4);
    pen.at(1.02, -1.24, 0.78, (p) => cat(p, d, 'sit', n + 1, { fur: 'white' }), 0, true);
  },
  (pen, d, n) => { // My wall. No, mine
    for (const s of [-1, 1]) {
      pen.at(s * 0.72, 0, 1.06, (p) => cat(p, d, 'arch', n + s, { fur: s < 0 ? 'coal' : 'grey', eyes: 'big', mouth: true }), 0, s > 0);
      for (const y of [-0.6, -0.76]) pen.line(d.coal, 0.045, [s * 0.1, y - 0.36], [s * 0.2, y - 0.5]);
    }
  },
  (pen, d, n) => { // The best kitchen of the town lies on its side
    pen.at(-0.2, -0.42, 1, (p) => bin(p, d, n, false), 1.5);
    pen.ball(d.coal, 0.6, -0.42, 0.13, 0.42, 0, 0);
    pen.at(0.66, 0.02, 0.9, (p) => cat(p, d, 'loaf', n, { eyes: 'big' }));
    pen.at(-0.34, -0.8, 0.92, (p) => cat(p, d, 'curl', n + 1, { fur: 'white' }));
    pen.at(1.34, -0.08, 0.6, (p) => fishBone(p, d.wiped, d.coal), 0.3);
  },
  (pen, d, n) => { // The pipe leads to the kitchen
    for (const y of [0, -0.62, -1.24]) coalStroke(pen, d.coal, 0.2, [[0.62, y], [0.62, y - 0.6]], n - y, d.grey);
    for (const y of [-0.62, -1.24]) coalStroke(pen, d.coal, 0.12, [[0.44, y], [0.8, y]], n + y);
    pen.at(0.16, 0, 1.08, (p) => cat(p, d, 'reach', n));
    pen.at(-0.94, 0, 0.94, (p) => cat(p, d, 'back', n + 1, { fur: 'grey' }));
    pen.at(1.24, 0, 0.62, (p) => cat(p, d, 'sit', n + 2, { fur: 'white', eyes: 'big' }), 0, true);
  },
];

// scheme-mode: semantic — ink and pale make the charcoal, three foregrounds are flat accents
export const charcoalCatAlley: PatternGenerator = {
  name: 'charcoal-cat-alley',
  displayName: 'Charcoal Cat Alley',
  description:
    'An alley in charcoal, and it belongs to the cats: a fish bone is the treasure, one sings on the bin and gets a shoe, a window lights up, and the moon has the thumb print of the artist.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const catSize = getParam(options, paramDefs, 'catSize');
    const smudge = getParam(options, paramDefs, 'smudge');
    const alley = getParam(options, paramDefs, 'alley');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.155, 30, 0);
    const [slideX, slideY, firstTale, taleStep, tint, firstTop] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);

    const paper = lerpColor(ink, pale, night ? 0.5 : 0.8);
    const sky = lerpColor(ink, pale, night ? 0.2 : 0.46);
    const wiped = lerpColor(ink, pale, night ? 0.86 : 0.97);
    const grey = lerpColor(ink, pale, night ? 0.3 : 0.4);
    const accents = single ? [toned(look, look.brights[0], 0.66), toned(look, look.brights[0], 0.52), toned(look, look.brights[0], 0.42)] : [near(look, 46, 0.78), near(look, tint < 0.5 ? 150 : 200, 0.6), near(look, 8, 0.54)];
    const sheet: Sheet = { look, coal: lerpColor(ink, '#000000', 0.25), grey, paper, wiped, lamp: accents[0], spot: accents[1], third: accents[2], smudge };
    const { coal } = sheet;

    const [W, H] = [3.5, 3.55];
    const [offX, offY] = [(slideX - 0.5) * W, 0.75 + (slideY - 0.5) * 1.4];
    const step = pick([1, 5], taleStep);
    const topStep = pick([1, 3], tint);
    pen.flat(sky, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const [row0, row1] = [Math.floor((-halfY - offY) / H), Math.ceil((halfY - offY + 3.4) / H)];
    for (let row = row0; row <= row1; row++) {
      const y = offY + row * H;
      const shift = offX + wrap(row, 2) * W * 0.5 + wrap(row, 3) * 0.3;
      const [c0, c1] = [Math.floor((-halfX - shift) / W - 0.7), Math.ceil((halfX - shift) / W + 0.7)];
      const top = -1.86;

      // Sky: broad strokes of the side of the coal, and what the hand has wiped
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * W;
        const [a, b, c] = rolls(cellAt(row, col, 7), 3);
        const n = row * 31 + col * 7;
        for (let k = 0; k < 4; k++) coalStroke(pen, lerpColor(sky, coal, 0.3 + (k % 2) * 0.16), 0.3, [[x - 1.9 + k * 0.9 + a * 0.3, y + top + 0.1], [x - 1.4 + k * 0.9 + b * 0.4, y - H + 0.4]], n + k, sky);
        wipe(pen, wiped, x + (b - 0.5) * 2, y - 2.75, 0.9 * smudge, 0.34 * smudge, -0.5 + c * 0.4);
        const place = col + row * 2;
        pen.clip((q) => q.rect(x - W, y - H + 0.12, W * 2, H + top), () => {
          if (wrap(place, 2) === 0) {
            // The moon, and the thumb of the artist
            const [mx, my] = [x + 0.7 + (a - 0.5) * 0.5, y - 2.6];
            for (const [r, alpha] of [[1.02, 0.22], [0.86, 0.3]]) pen.disc(withAlpha(wiped, alpha), mx, my, r * (0.8 + smudge * 0.2));
            pen.disc(wiped, mx, my, 0.68);
            pen.at(mx + 0.2, my + 0.12, 1, (p) => {
              for (let k = 0; k < 5; k++) p.stroke(lerpColor(wiped, grey, 0.62), 0.036, (q) => {
                for (let i = 0; i <= 14; i++) {
                  const t = Math.PI * (0.86 + (i / 14) * 1.3);
                  q.lineTo(Math.cos(t) * (0.05 + k * 0.065), Math.sin(t) * (0.08 + k * 0.085) + 0.04 + (i > 12 ? 0.05 : 0));
                }
              });
              p.arc(lerpColor(wiped, grey, 0.62), 0.036, 0.02, 0.42, 0.2, Math.PI * 1.2, Math.PI * 1.8);
            }, 0.5);
          } else {
            // A house looks over the wall. One window is awake
            const [hx, wide] = [x - 1.0 + a * 0.4, 2.1];
            pen.poly(lerpColor(sky, coal, 0.62), [[hx, y + top + 0.1], [hx, y - 3.1], [hx + wide * 0.5, y - 3.5], [hx + wide, y - 3.1], [hx + wide, y + top + 0.1]], 0);
            coalStroke(pen, coal, 0.17, [[hx - 0.16, y - 3.02], [hx + wide * 0.5, y - 3.48]], n + 11, grey);
            coalStroke(pen, coal, 0.17, [[hx + wide * 0.5, y - 3.48], [hx + wide + 0.16, y - 3.02]], n + 12, grey);
            for (const k of [0, 1]) {
              const awake = k === (b < 0.5 ? 0 : 1);
              const [wx, wy] = [hx + 0.56 + k * 0.98, y - 2.5];
              if (awake) {
                pen.flat(sheet.lamp, wx - 0.29, wy - 0.4, 0.58, 0.74);
                // Who sings there?
                if (cellAt(row, col, 3)() * 0.999 < alley) pen.clip((q) => q.rect(wx - 0.29, wy - 0.4, 0.58, 0.74), () => {
                  pen.limb(coal, [[wx - 0.03, wy + 0.4], [wx - 0.02, wy + 0.16]], [0.2, 0.14], 0);
                  pen.disc(coal, wx - 0.02, wy - 0.06, 0.13, 0.15);
                  pen.poly(coal, [[wx - 0.16, wy - 0.1], [wx + 0.02, wy - 0.36], [wx + 0.22, wy - 0.3], [wx + 0.12, wy - 0.1]], 0);
                  pen.limb(coal, [[wx + 0.06, wy + 0.2], [wx + 0.24, wy + 0.04]], [0.05], 0);
                });
                for (const s of [-1, 1]) pen.poly(grey, [[wx + s * 0.3, wy - 0.42], [wx + s * 0.5, wy - 0.5], [wx + s * 0.5, wy + 0.46], [wx + s * 0.3, wy + 0.36]], 0);
              } else pen.flat(grey, wx - 0.26, wy - 0.38, 0.52, 0.7);
              coalStroke(pen, coal, 0.07, [[wx - 0.32, wy + 0.38], [wx + 0.32, wy + 0.38]], n + k);
              if (!awake) {
                coalStroke(pen, coal, 0.05, [[wx, wy - 0.38], [wx, wy + 0.32]], n + k + 2);
                coalStroke(pen, coal, 0.05, [[wx - 0.26, wy - 0.04], [wx + 0.26, wy - 0.04]], n + k + 3);
              }
            }
          }
        });
      }

      // The wall: paper, a few stones, broad smudges
      const [left, wide] = [-halfX - 1, halfX * 2 + 2];
      pen.flat(paper, left, y + top, wide, -top + 0.4);
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * W;
        const [a, b, c] = rolls(cellAt(row, col, 8), 3);
        const n = row * 17 + col * 13;
        wipe(pen, grey, x + (a - 0.5) * 2.4, y - 1.1, 1.05 * smudge, 0.46 * smudge, -0.35 + b * 0.5);
        wipe(pen, grey, x + 1.5 - c, y - 0.3, 0.9 * smudge, 0.24 * smudge, 0.05);
        for (let k = 0; k < 7; k++) {
          const [bx, by] = [x - 1.7 + shake(n + k) * 3.4, y - 1.56 + (k % 5) * 0.3];
          coalStroke(pen, lerpColor(paper, grey, 0.72), 0.07, [[bx, by], [bx + 0.42, by + 0.01], [bx + 0.42, by + 0.2]], n + k);
        }
        pen.flat(lerpColor(grey, paper, 0.2), x - W / 2, y + 0.08, W + 0.02, 0.34);
        for (let k = 0; k < 3; k++) coalStroke(pen, coal, 0.14, [[x - W / 2 + k * (W / 3), y + 0.06 + shake(n + k) * 0.03], [x - W / 2 + (k + 1.06) * (W / 3), y + 0.06 + shake(n + k + 1) * 0.03]], n + k, grey);
        for (let k = 0; k < 3; k++) coalStroke(pen, coal, 0.2, [[x - W / 2 + k * (W / 3), y + top + shake(n + k + 4) * 0.03], [x - W / 2 + (k + 1.04) * (W / 3), y + top + shake(n + k + 5) * 0.03]], n + k + 8, grey);
      }

      for (let col = c0; col <= c1; col++) {
        const x = shift + col * W;
        const [a, b, c, e] = rolls(cellAt(row, col), 4);
        const place = col + row * 2;
        const n = Math.abs(place * 3 + Math.floor(firstTale * 11));
        const there = (k: number) => cellAt(row, col, k)() * 0.999 < alley;
        const tale = wrap(place * step + Math.floor(firstTale * 6), GROUND.length);
        if (there(1)) {
          // Light, so that the black stands out
          wipe(pen, wiped, x, y - 0.6, 1.5, 0.62);
          pen.at(x + (a - 0.5) * 0.2, y, catSize, (p) => GROUND[tale](p, sheet, n), 0, b < 0.5);
        } else pen.at(x, y, catSize, (p) => cat(p, sheet, 'curl', n), 0, b < 0.5);
        // Up on the wall
        const poses = ['back', 'walk', 'loaf', 'leap', 'sit', 'arch'] as const;
        for (const k of [0, 1]) if (there(4 + k)) {
          const kind = poses[wrap(place * topStep + k * 3 + Math.floor(firstTop * 6), poses.length)];
          const house = wrap(place, 2) === 1;
          const [px, py] = [x + (k ? (house ? 1.35 : 0.7) : house ? -1.3 : -0.75) + (c - 0.5) * 0.3, y + top - 0.08 - (kind === 'leap' ? 0.2 : 0)];
          wipe(pen, wiped, px, py - 0.5, 0.86, 0.72);
          pen.at(px, py, catSize * 0.92, (p) => cat(p, sheet, kind, n + k + 5, { fur: k ? 'grey' : 'coal', eyes: 'big' }), 0, (k ? e : a) < 0.5);
        }
      }
    }
    ctx.restore();
  },
};
