import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'puppetSize', label: 'Puppet Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripes', label: 'Stripes (broad to fine)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'singing', label: 'Singing (humming to full voice)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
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
    /** Makes flat drawings larger all round */
    readonly grow = 0,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor, grow } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor, grow / size));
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
    if (flatColor && this.grow > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = this.grow * 2;
      ctx.strokeStyle = flatColor;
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
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 300 ? 16 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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
    trace(this.grow);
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
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel) + this.grow * 2;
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

// ── Knitting ─────────

type Knit = 'even' | 'pairs' | 'rainbow' | 'zigzag' | 'spots' | 'broad' | 'darned';

interface Yarn {
  knit: Knit;
  main: string;
  second: string;
  third: string;
  /** Heel, toe and cuff */
  tip: string;
  /** Width of a stripe */
  band: number;
}

/** A knitted tube along a bent line: the stripes run round it and bend with it */
function tube(pen: Pen, yarn: Yarn, points: readonly Dot[], widths: readonly number[], { from = 0, toe = 0.1, rim, open = false }: { from?: number; toe?: number; rim?: number; open?: boolean } = {}) {
  const { ctx, look, pixel } = pen;
  const { knit, main, second, third, tip, band } = yarn;
  const spots = sampleLimb(points, widths, pixel > 110 ? 10 : 6);
  const last = spots.length - 1;
  const far = [0];
  for (let i = 1; i <= last; i++) far.push(far[i - 1] + Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]));
  const total = far[last];
  /** s runs along the tube, v from edge to edge; the rings bulge a little towards the head */
  const at = (s: number, v: number): Dot => {
    const want = Math.max(0, Math.min(total, s + (1 - v * v) * 0.035));
    let i = 1;
    while (i < last && far[i] < want) i++;
    const t = (want - far[i - 1]) / Math.max(0.0001, far[i] - far[i - 1]);
    const [a, b] = [spots[i - 1], spots[i]];
    const [before, after] = [spots[Math.max(0, i - 2)], spots[Math.min(last, i + 1)]];
    const turn = Math.atan2(mix(b[1] - before[1], after[1] - a[1], t), mix(b[0] - before[0], after[0] - a[0], t));
    const w = mix(a[2], b[2], t) * v;
    return [mix(a[0], b[0], t) - Math.sin(turn) * w, mix(a[1], b[1], t) + Math.cos(turn) * w];
  };
  const across = pixel > 110 ? 8 : 6;
  const ring = (s0: number, s1: number, color: string, jag = 0) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i <= across; i++) ctx.lineTo(...at(s0 + (i % 2 ? jag : 0), (i / across) * 2 - 1));
    for (let i = across; i >= 0; i--) ctx.lineTo(...at(s1 + (i % 2 ? jag : 0), (i / across) * 2 - 1));
    ctx.fill();
  };
  if (open) {
    // Seen from the stalls, so the cuff curves upwards
    pen.form(main, (c) => {
      for (let i = 0; i <= across; i++) c.lineTo(...at(0, 1 - (i / across) * 2));
      for (let i = 1; i < last; i++) c.lineTo(...at(far[i], -1));
      const [x, y, w] = spots[last];
      const turn = Math.atan2(y - spots[last - 1][1], x - spots[last - 1][0]);
      c.arc(x, y, w, turn - Math.PI / 2, turn + Math.PI / 2);
      for (let i = last - 1; i > 0; i--) c.lineTo(...at(far[i], 1));
      c.closePath();
    }, rim);
  } else pen.limb(main, points, widths, rim);
  const end = total - toe;
  const colors = [second, third, tip];
  if (knit === 'spots' || knit === 'darned') {
    for (let s = from + 0.03, row = 0; s < end; s += band * 1.25, row++) {
      if (knit === 'darned') {
        if (row % 2 === 0) ring(s, s + band * 0.4, second);
        continue;
      }
      for (const v of row % 2 ? [-0.55, 0.55] : [-0.95, 0, 0.95]) pen.disc(second, ...at(s, v), band * 0.4, band * 0.4);
    }
  } else {
    let row = 0;
    for (let s = from; s < end; s += band * (knit === 'pairs' ? 1.25 : knit === 'broad' ? 2.6 : knit === 'rainbow' ? 1 : 2), row++) {
      const wide = knit === 'pairs' ? band * (row % 2 ? 0.32 : 0.75) : knit === 'broad' ? band * 1.5 : band;
      ring(s, Math.min(end, s + wide), knit === 'rainbow' ? [second, main, third, tip][row % 4] : knit === 'even' || knit === 'zigzag' ? second : colors[row % 2], knit === 'zigzag' ? band * 0.7 : 0);
    }
  }
  if (toe > 0) {
    ring(end, total, tip);
    pen.disc(tip, spots[last][0], spots[last][1], spots[last][2]);
  }
  // Rows of stitches
  if (pixel > 70) {
    for (let s = from; s < total; s += 0.03) pen.line(withAlpha(look.ink, 0.13), 0.005, ...Array.from({ length: 7 }, (_, i) => at(s, i / 3 - 1)));
  }
  return { at, total };
}

// ── Puppets. The head's own frame: x runs along the upper jaw, y = -0.13 is its top. ─────────

type Eyes = 'button' | 'odd' | 'felt' | 'sleepy' | 'one';

interface Paint {
  look: Look;
  c: (hue: number, level: number) => string;
  yarn: Yarn;
  wool: string;
  trim: string;
  own: readonly number[];
}

interface Puppet {
  eyes: Eyes;
  behind?: (pen: Pen, paint: Paint) => void;
  front?: (pen: Pen, paint: Paint) => void;
  /** Hangs on the lower jaw, whose upper edge is y = 0 */
  chin?: (pen: Pen, paint: Paint) => void;
  neck?: (pen: Pen, paint: Paint) => void;
  tongue?: 'long' | 'forked';
  teeth?: 'saw' | 'buck';
}

/** Loose loops of wool */
function loops(pen: Pen, color: string, points: readonly Dot[], r: number, turn = 0) {
  points.forEach(([x, y], i) => pen.ball(i % 2 ? color : light(pen.look, color, 0.16), x, y, r, r * 0.86, i * 0.7 + turn, 0.012));
  if (pen.pixel > 80) points.forEach(([x, y], i) => pen.arc(deep(pen.look, color, 0.3), 0.008, x, y, r * 0.52, i, i + 3.6));
}
const strands = (pen: Pen, color: string, lines: readonly Dot[][], width = 0.026) => {
  for (const [round, wide] of [[deep(pen.look, color, 0.6), width + 0.018], [color, width]] as const) for (const line of lines) pen.curve(round, wide, line);
};
function button(pen: Pen, color: string, x: number, y: number, r: number) {
  const { look } = pen;
  pen.ball(color, x, y, r, r, 0, 0.014);
  pen.arc(light(look, color, 0.5), 0.009, x, y, r * 0.72, 0, TAU);
  const hole = distinct(color, [look.ink, look.pale], 90);
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) pen.disc(hole, x + dx * r * 0.27, y + dy * r * 0.27, r * 0.14);
}
const bow = (pen: Pen, color: string, x: number, y: number, s: number) => {
  for (const k of [-1, 1]) pen.poly(color, [[x, y], [x + k * s, y - s * 0.62], [x + k * s, y + s * 0.62]], 0.014);
  pen.ball(light(pen.look, color, 0.3), x, y, s * 0.26, s * 0.3, 0, 0.012);
};

const PUPPETS: readonly Puppet[] = [
  { // Lion
    eyes: 'button',
    behind: (pen, { wool }) => loops(pen, wool, [[0.12, -0.24], [0.02, -0.26], [-0.09, -0.24], [-0.18, -0.17], [-0.23, -0.07], [-0.24, 0.04], [-0.22, 0.15], [-0.17, 0.25], [0.18, -0.19]], 0.08),
    front: (pen, { wool, look }) => {
      loops(pen, wool, [[0.03, -0.16], [-0.06, -0.13], [-0.1, -0.03], [-0.1, 0.08]], 0.062, 1);
      pen.blob(look.ink, [[0.38, -0.11], [0.5, -0.1], [0.46, -0.02], [0.41, -0.02]]);
    },
  },
  { // Rabbit
    eyes: 'felt',
    teeth: 'buck',
    behind: (pen, { yarn, c }) => {
      pen.at(0.02, -0.09, 1, (p) => {
        p.limb(yarn.main, [[0, 0], [0.02, -0.2], [0.0, -0.38]], [0.04, 0.062, 0.03]);
        p.limb(c(345, 0.72), [[0.0, -0.08], [0.02, -0.2], [0.005, -0.33]], [0.016, 0.03, 0.012], 0);
      }, 0.34);
    },
    front: (pen, { yarn, c }) => {
      pen.limb(yarn.main, [[-0.03, -0.08], [-0.13, -0.26], [-0.25, -0.33], [-0.31, -0.2]], [0.04, 0.058, 0.05, 0.028]);
      pen.limb(c(345, 0.72), [[-0.06, -0.14], [-0.14, -0.25], [-0.23, -0.3]], [0.014, 0.026, 0.02], 0);
      pen.ball(c(345, 0.6), 0.45, -0.08, 0.042);
    },
  },
  { // Dragon
    eyes: 'odd',
    tongue: 'forked',
    behind: (pen, { wool }) => {
      for (let i = 0; i < 6; i++) pen.at(0.2 - i * 0.085, i < 4 ? -0.11 : -0.06 + (i - 4) * 0.12, 1, (p) => p.poly(wool, [[-0.06, 0.04], [0, -0.13], [0.06, 0.04]]), i < 3 ? 0 : -(i - 2) * 0.42);
    },
    front: (pen, { look, wool }) => {
      for (const x of [0.36, 0.42]) pen.disc(look.ink, x, -0.07, 0.013, 0.017);
      pen.poly(wool, [[-0.09, 0.02], [-0.24, -0.02], [-0.19, 0.06], [-0.24, 0.13], [-0.08, 0.11]]);
    },
  },
  { // Grandmother
    eyes: 'button',
    behind: (pen, { look }) => {
      const grey = lerpColor(look.pale, look.ink, 0.14);
      loops(pen, grey, [[-0.05, -0.3], [0.03, -0.27], [-0.1, -0.24], [-0.02, -0.23]], 0.07);
    },
    front: (pen, { look, c }) => {
      const grey = lerpColor(look.pale, look.ink, 0.14);
      loops(pen, grey, [[0.06, -0.17], [-0.02, -0.17], [-0.1, -0.13], [-0.14, -0.05], [-0.14, 0.04]], 0.058);
      for (const [x, y] of [[0.1, -0.09], [0.24, -0.1]]) {
        pen.disc(withAlpha(c(200, 0.8), 0.4), x, y, 0.072);
        pen.arc(c(46, 0.6), 0.02, x, y, 0.074, 0, TAU);
      }
      pen.curve(c(46, 0.6), 0.012, [[0.03, -0.08], [-0.07, 0.0], [-0.09, 0.14], [-0.04, 0.26]]);
      for (const x of [-0.06, 0.0]) pen.line(c(30, 0.5), 0.014, [x - 0.1, -0.36], [x + 0.13, -0.22]);
    },
    neck: (pen, { look }) => {
      for (let i = 0; i < 7; i++) pen.ball(look.pale, -0.12 + i * 0.04, 0.02 + Math.sin((i / 6) * Math.PI) * 0.05, 0.026, 0.026, 0, 0.01);
    },
  },
  { // The gentleman bass
    eyes: 'felt',
    front: (pen, { look, wool, c }) => {
      const hat = look.ink;
      pen.at(0.02, -0.13, 1, (p) => {
        p.box(hat, -0.1, -0.27, 0.2, 0.27, [0.03, 0.03, 0, 0], 0.012);
        p.flat(wool, -0.1, -0.075, 0.2, 0.05);
        p.ball(hat, 0, 0, 0.17, 0.028, 0, 0.012);
        p.line(light(look, hat, 0.45), 0.014, [-0.06, -0.23], [-0.06, -0.11]);
      }, -0.16);
      pen.arc(c(46, 0.66), 0.018, 0.12, -0.08, 0.075, 0, TAU);
      pen.curve(c(46, 0.66), 0.01, [[0.06, -0.03], [0.0, 0.12], [0.02, 0.28]]);
      strands(pen, wool, [[[0.4, 0.05], [0.3, 0.06], [0.24, 0.12], [0.18, 0.06]], [[0.4, 0.05], [0.48, 0.05], [0.53, 0.11], [0.58, 0.05]]], 0.036);
      pen.ball(c(4, 0.52), 0.44, -0.04, 0.04);
    },
    neck: (pen, { wool }) => bow(pen, wool, 0.07, 0.05, 0.1),
  },
  { // Dog
    eyes: 'button',
    tongue: 'long',
    front: (pen, { wool, look }) => {
      pen.limb(wool, [[0.0, -0.1], [-0.1, -0.06], [-0.14, 0.1], [-0.11, 0.22]], [0.04, 0.062, 0.075, 0.05]);
      pen.ball(look.ink, 0.45, -0.08, 0.05, 0.042);
      pen.disc(look.pale, 0.435, -0.095, 0.012);
      pen.blob(wool, [[0.06, -0.12], [0.14, -0.15], [0.19, -0.08], [0.13, -0.01], [0.05, -0.03]], 0);
    },
    neck: (pen, { trim, c }) => {
      pen.curve(trim, 0.045, [[-0.12, 0.02], [0.0, 0.06], [0.11, 0.01]]);
      pen.ball(c(46, 0.7), 0.03, 0.1, 0.04);
    },
  },
  { // Cat
    eyes: 'felt',
    behind: (pen, { yarn }) => pen.poly(yarn.main, [[0.08, -0.08], [0.16, -0.3], [0.24, -0.09]]),
    front: (pen, { yarn, c, look }) => {
      pen.poly(yarn.main, [[-0.11, -0.07], [-0.05, -0.31], [0.06, -0.11]]);
      pen.poly(c(345, 0.7), [[-0.07, -0.1], [-0.04, -0.24], [0.03, -0.12]], 0);
      pen.poly(c(345, 0.56), [[0.4, -0.12], [0.49, -0.1], [0.44, -0.05]]);
      for (const y of [-0.05, 0, 0.05]) pen.line(look.pale, 0.012, [0.33, y * 0.6], [0.12, y * 1.8 + 0.02]);
    },
    neck: (pen, { trim, c }) => {
      pen.curve(trim, 0.03, [[-0.12, 0.02], [0.0, 0.06], [0.11, 0.01]]);
      pen.ball(c(46, 0.7), 0.05, 0.09, 0.035);
    },
  },
  { // Punk
    eyes: 'sleepy',
    behind: (pen, { wool, trim }) => {
      for (let i = 0; i < 9; i++) {
        const a = -0.55 - i * 0.24;
        pen.limb(i % 3 === 1 ? trim : wool, [[-0.02 + Math.cos(a) * 0.1, Math.sin(a) * 0.1], [-0.02 + Math.cos(a) * 0.37, 0.02 + Math.sin(a) * 0.36]], [0.036, 0.013]);
      }
    },
    front: (pen, { look }) => {
      const steel = light(look, look.ink, 0.72);
      pen.arc(steel, 0.017, 0.4, 0.06, 0.035, 0, TAU);
      // A safety pin through the cheek
      pen.line(steel, 0.017, [-0.05, 0.03], [0.05, 0.09]);
      pen.curve(steel, 0.017, [[-0.05, 0.03], [-0.035, 0.0], [0.065, 0.06], [0.05, 0.09]]);
    },
    neck: (pen, { look }) => {
      pen.curve(look.ink, 0.055, [[-0.12, 0.02], [0.0, 0.06], [0.11, 0.01]]);
      for (const x of [-0.09, -0.02, 0.05, 0.1]) pen.poly(look.pale, [[x - 0.018, 0.04], [x, -0.02], [x + 0.018, 0.04]], 0.008);
    },
  },
  { // The diva
    eyes: 'sleepy',
    behind: (pen, { wool }) => loops(pen, wool, [[-0.14, 0.32], [-0.2, 0.22], [-0.22, 0.09], [-0.2, -0.05], [-0.13, -0.18], [-0.02, -0.26], [0.1, -0.24], [-0.13, 0.12]], 0.09),
    front: (pen, { wool, c, look }) => {
      loops(pen, wool, [[0.02, -0.19], [-0.07, -0.14], [-0.12, -0.04], [-0.12, 0.08]], 0.07, 2);
      const gold = c(46, 0.72);
      pen.at(0.07, -0.21, 1, (p) => {
        p.poly(gold, [[-0.12, 0.03], [-0.13, -0.08], [-0.06, -0.02], [0, -0.13], [0.06, -0.02], [0.13, -0.08], [0.12, 0.03]]);
        for (const [x, y] of [[-0.13, -0.09], [0, -0.14], [0.13, -0.09]]) p.ball(look.pale, x, y, 0.02, 0.02, 0, 0.009);
      }, 0.05);
    },
    neck: (pen, { c }) => {
      for (let i = 0; i < 6; i++) pen.ball(c(190, 0.62), -0.1 + i * 0.045, 0.03 + Math.sin((i / 5) * Math.PI) * 0.06, 0.03, 0.034, 0, 0.01);
    },
  },
  { // Crocodile
    eyes: 'odd',
    teeth: 'saw',
    front: (pen, { look, yarn }) => {
      for (const x of [0.28, 0.36, 0.44]) pen.ball(yarn.tip, x, -0.115 + (x - 0.28) * 0.2, 0.034, 0.03);
      pen.disc(look.ink, 0.45, -0.045, 0.014);
    },
    neck: (pen, { trim }) => bow(pen, trim, 0.06, 0.05, 0.085),
  },
  { // Parrot
    eyes: 'button',
    behind: (pen, { wool, trim, c }) => {
      for (const [i, color] of [wool, trim, c(48, 0.7), wool].entries()) pen.limb(color, [[0, -0.08], [-0.06 - i * 0.05, -0.24], [-0.02 - i * 0.1, -0.38 + i * 0.05]], [0.03, 0.04, 0.02]);
    },
    front: (pen, { c }) => {
      pen.form(c(42, 0.66), (x) => {
        x.moveTo(0.33, -0.14);
        x.quadraticCurveTo(0.62, -0.16, 0.6, 0.15);
        x.quadraticCurveTo(0.5, 0.06, 0.36, 0.12);
        x.quadraticCurveTo(0.3, 0, 0.33, -0.14);
      });
      pen.disc(c(42, 0.3), 0.42, -0.06, 0.014);
    },
  },
  { // Unicorn
    eyes: 'felt',
    behind: (pen, { wool, trim, yarn }) => {
      pen.poly(yarn.main, [[-0.02, -0.08], [0.0, -0.26], [0.08, -0.1]]);
      strands(pen, wool, [[[-0.04, -0.12], [-0.2, -0.1], [-0.2, 0.08], [-0.3, 0.16]], [[-0.08, 0.0], [-0.24, 0.06], [-0.2, 0.22], [-0.3, 0.3]]], 0.056);
      strands(pen, trim, [[[-0.06, -0.06], [-0.24, -0.02], [-0.2, 0.15], [-0.31, 0.23]], [[-0.08, 0.1], [-0.2, 0.16], [-0.18, 0.32], [-0.26, 0.4]]], 0.05);
    },
    front: (pen, { c, wool, look }) => {
      pen.poly(c(46, 0.74), [[0.1, -0.12], [0.2, -0.46], [0.21, -0.12]]);
      for (const t of [0.25, 0.5, 0.74]) pen.line(c(46, 0.44), 0.014, [0.1 + t * 0.1, -0.12 - t * 0.32], [0.21, -0.17 - t * 0.27]);
      strands(pen, wool, [[[0.08, -0.13], [0.0, -0.2], [-0.07, -0.13]], [[0.1, -0.14], [0.04, -0.06], [0.08, 0.0]]], 0.045);
      pen.disc(look.ink, 0.43, -0.06, 0.014, 0.018);
    },
  },
  { // Moose with pipe cleaners
    eyes: 'button',
    behind: (pen, { c }) => strands(pen, c(28, 0.44), [[[0.1, -0.1], [0.16, -0.26], [0.32, -0.34], [0.33, -0.46]], [[0.17, -0.27], [0.18, -0.42]], [[0.25, -0.31], [0.26, -0.43]]], 0.034),
    front: (pen, { c }) => {
      strands(pen, c(28, 0.44), [[[0.0, -0.11], [-0.08, -0.26], [-0.25, -0.32], [-0.27, -0.44]], [[-0.09, -0.27], [-0.1, -0.42]], [[-0.18, -0.3], [-0.19, -0.42]]], 0.034);
      pen.ball(c(4, 0.52), 0.45, -0.05, 0.062);
      pen.disc(light(pen.look, c(4, 0.52), 0.6), 0.43, -0.075, 0.015);
    },
    neck: (pen, { wool, trim }) => {
      pen.limb(wool, [[-0.13, 0.04], [0, 0.08], [0.12, 0.04]], [0.045, 0.05, 0.045]);
      pen.limb(wool, [[0.04, 0.09], [0.07, 0.2], [0.05, 0.3]], [0.035, 0.04, 0.04]);
      for (const y of [0.18, 0.25]) pen.line(trim, 0.018, [0.03, y], [0.1, y]);
    },
  },
  { // Mouse
    eyes: 'button',
    behind: (pen, { yarn }) => pen.ball(yarn.main, 0.14, -0.22, 0.1),
    front: (pen, { yarn, c, look }) => {
      pen.ball(yarn.main, -0.06, -0.2, 0.125);
      pen.disc(c(345, 0.72), -0.06, -0.195, 0.082);
      pen.ball(c(345, 0.58), 0.46, -0.05, 0.038);
      for (const y of [-0.04, 0.01, 0.06]) pen.line(look.ink, 0.01, [0.38, y * 0.7], [0.2, y * 1.7]);
    },
  },
  { // The painter tenor
    eyes: 'sleepy',
    front: (pen, { trim, wool }) => {
      pen.at(-0.01, -0.15, 1, (p) => {
        p.blob(trim, [[-0.18, 0.02], [-0.2, -0.06], [-0.04, -0.15], [0.16, -0.09], [0.17, 0.0], [0.05, 0.03]]);
        p.line(deep(p.look, trim, 0.3), 0.024, [-0.03, -0.14], [-0.01, -0.19]);
      }, -0.12);
      strands(pen, wool, [[[0.4, 0.03], [0.32, 0.02], [0.25, 0.05], [0.21, 0.0]], [[0.4, 0.03], [0.48, 0.02], [0.53, 0.05], [0.57, 0.0]]], 0.022);
    },
    chin: (pen, { wool }) => strands(pen, wool, [[[0.24, 0.14], [0.27, 0.2], [0.25, 0.26]], [[0.27, 0.13], [0.31, 0.19], [0.3, 0.25]]], 0.03),
    neck: (pen, { trim }) => {
      pen.limb(trim, [[-0.12, 0.03], [0, 0.07], [0.12, 0.03]], [0.035, 0.04, 0.035]);
      pen.poly(trim, [[0.05, 0.07], [0.2, 0.14], [0.06, 0.19]]);
    },
  },
  { // Winter bass with a long beard
    eyes: 'button',
    front: (pen, { trim, wool, look, c }) => {
      pen.at(0.01, -0.1, 1, (p) => {
        p.blob(trim, [[-0.16, 0.02], [-0.14, -0.13], [0, -0.22], [0.14, -0.13], [0.16, 0.02]]);
        for (const x of [-0.08, 0, 0.08]) p.curve(light(look, trim, 0.4), 0.014, [[x, 0.0], [x * 0.9, -0.1], [x * 0.4, -0.19]]);
        p.limb(wool, [[-0.15, 0.03], [0, 0.015], [0.15, 0.03]], [0.035, 0.037, 0.035]);
        loops(p, wool, [[-0.03, -0.24], [0.04, -0.25], [0.01, -0.29]], 0.05);
      }, -0.1);
      pen.ball(c(4, 0.54), 0.44, -0.04, 0.05);
    },
    chin: (pen, { look }) => strands(pen, lerpColor(look.pale, look.ink, 0.1), Array.from({ length: 7 }, (_, i) => [[0.03 + i * 0.04, 0.1], [0.05 + i * 0.03 + (i % 2) * 0.02, 0.24], [0.06 + i * 0.025, 0.36 - Math.abs(i - 3) * 0.035]]), 0.034),
  },
  { // Little monster
    eyes: 'one',
    teeth: 'saw',
    behind: (pen, { c }) => {
      for (const [x, s] of [[-0.09, -1], [0.2, 1]]) pen.limb(c(44, 0.76), [[x, -0.09], [x + s * 0.03, -0.2], [x + s * 0.1, -0.27]], [0.05, 0.035, 0.01]);
    },
    front: (pen, { wool, yarn }) => {
      strands(pen, wool, [[[0.05, -0.13], [0.03, -0.23], [-0.03, -0.27]], [[0.05, -0.13], [0.06, -0.25], [0.05, -0.31]], [[0.05, -0.13], [0.1, -0.22], [0.15, -0.26]]], 0.024);
      for (const [x, y] of [[0.32, -0.02], [0.38, 0.03], [0.3, 0.05]]) pen.disc(deep(pen.look, yarn.main, 0.4), x, y, 0.014);
    },
  },
];
// ── One puppet on its arm. The rail is y = 0, the head looks to the right. ─────────

const HEAD: Dot = [-0.02, -0.74];
/** Where the fold of the mouth begins */
const FOLD: Dot = [0.11, -0.645];

interface Act {
  /** 0 closed, 1 as wide as it goes */
  open: number;
  /** How far the arm leans */
  lean: number;
  sleeve: string;
  skin: string;
  /** Holds something in its mouth */
  bite?: (pen: Pen) => void;
  sad?: boolean;
}

function drawEye(pen: Pen, { look, c, trim, yarn }: Paint, eyes: Eyes, x: number, y: number, far: boolean) {
  if (eyes === 'button' || (eyes === 'odd' && far)) {
    button(pen, distinct(yarn.main, eyes === 'odd' ? [trim, look.pale, look.ink] : [look.ink, look.pale], 120), x, y, eyes === 'odd' ? 0.045 : 0.054);
    return;
  }
  const r = eyes === 'one' ? 0.098 : 0.062;
  pen.ball(look.pale, x, y, r, r * 1.06);
  pen.disc(eyes === 'one' ? c(190, 0.42) : look.ink, x + r * 0.3, y - r * 0.12, r * 0.52);
  if (eyes === 'one') pen.disc(look.ink, x + r * 0.36, y - r * 0.12, r * 0.28);
  pen.disc(look.pale, x + r * 0.44, y - r * 0.32, r * 0.16);
  if (eyes === 'sleepy') {
    const lid = deep(look, yarn.main, 0.24);
    pen.form(lid, (d) => {
      d.ellipse(x, y, r * 1.06, r * 1.12, -0.12, Math.PI, TAU);
      d.closePath();
    }, 0.012);
    for (const k of [0, 1, 2]) pen.line(look.ink, 0.013, [x + r * (0.5 + k * 0.24), y - r * (0.1 + k * 0.02)], [x + r * (1.0 + k * 0.32), y - r * (0.75 - k * 0.3)]);
  }
}

function drawPuppet(pen: Pen, puppet: Puppet, paint: Paint, { open, lean, sleeve, skin, bite, sad }: Act) {
  const { look, yarn, c } = paint;
  const base: Dot = [-0.05 - lean, 0.12];
  const up = -0.1 - open * 0.42;
  const down = 0.16 + open * 0.5;
  const turned = ([x, y]: Dot, [cx, cy]: Dot, a: number): Dot => [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)];
  const jaw = (points: Dot[], a: number) => points.map((point) => turned(point, FOLD, a));

  // ── A real arm in a real sleeve
  const wrist = -0.055 - lean * 0.8;
  pen.ball(deep(look, yarn.tip, 0.66), wrist, -0.238, 0.092, 0.03);
  pen.limb(skin, [base, [wrist, -0.27]], [0.072, 0.066]);
  pen.limb(sleeve, [[base[0], 0.1], [base[0], -0.02]], [0.132, 0.122]);
  pen.box(light(look, sleeve, 0.4), base[0] - 0.137, -0.115, 0.274, 0.075, 0.02);
  pen.ball(c(46, 0.7), base[0] + 0.09, -0.077, 0.018, 0.018, 0, 0.008);

  pen.at(...HEAD, 1, (p) => {
    puppet.behind?.(p, paint);
    if (puppet.eyes !== 'one') drawEye(p, paint, puppet.eyes, 0.215, -0.15, true);
  }, up * 0.8);

  // ── The fold of the mouth: lining, tongue, lower jaw
  const lining = c(345, 0.2);
  const [tipUp, tipDown] = [jaw([[0.34, 0.02]], up)[0], jaw([[0.29, 0.02]], down)[0]];
  tube(pen, yarn, jaw([[-0.15, 0.1], [-0.02, 0.09], [0.12, 0.075], [0.25, 0.06]], down), [0.08, 0.085, 0.078, 0.06], { from: 0.06, toe: 0.06 });
  pen.at(...FOLD, 1, (p) => puppet.chin?.(p, paint), down);
  pen.form(lining, (d) => {
    d.moveTo(...jaw([[-0.03, 0]], (up + down) / 2)[0]);
    d.lineTo(...tipUp);
    d.quadraticCurveTo(...jaw([[0.2 + open * 0.08, 0]], (up + down) / 2)[0], ...tipDown);
    d.closePath();
  });
  pen.facet(c(345, 0.42), jaw([[0.02, 0]], up)[0], tipUp, jaw([[0.21, 0.05 + open * 0.02]], up)[0]);
  const flesh = light(look, c(345, 0.62), 0.25);
  if (puppet.tongue === 'forked') {
    const root = jaw([[0.06, 0]], (up + down) / 2)[0];
    strands(pen, flesh, [[root, jaw([[0.36, 0.0]], 0.05)[0], jaw([[0.47, -0.05]], 0.05)[0]], [root, jaw([[0.36, 0.0]], 0.05)[0], jaw([[0.46, 0.07]], 0.05)[0]]], 0.026);
  } else if (puppet.tongue === 'long') pen.limb(flesh, [...jaw([[0.06, -0.01], [0.27, -0.02]], down), [tipDown[0] + 0.07, tipDown[1] + 0.05], [tipDown[0] + 0.06, tipDown[1] + 0.17]], [0.03, 0.045, 0.05, 0.042]);
  else pen.limb(flesh, jaw([[0.05, -0.02], [0.14, -0.045], [0.235, -0.035]], down), [0.025, 0.045, 0.036], 0.012);
  if (puppet.teeth === 'saw') for (let i = 0; i < 5; i++) pen.poly(look.pale, jaw([[0.03 + i * 0.05, 0.015], [0.055 + i * 0.05, -0.035], [0.08 + i * 0.05, 0.015]], down), 0.008);
  bite?.(pen);

  // ── Arm and upper jaw are one tube; its heel sits on the wrist
  const spine: Dot[] = [[wrist, -0.235], [-0.08 - lean * 0.4, -0.42], [-0.055, -0.62], [0.02, -0.76], ...jaw([[0.1, -0.13], [0.22, -0.125], [0.31, -0.105]], up)];
  const { at } = tube(pen, yarn, spine, [0.104, 0.115, 0.13, 0.135, 0.128, 0.118, 0.09], { from: 0.07, toe: 0.085, open: true });
  pen.poly(yarn.tip, [at(-0.02, -1), at(-0.02, -0.5), at(-0.02, 0), at(-0.02, 0.5), at(-0.02, 1), at(0.06, 1.05), at(0.06, 0.5), at(0.06, 0), at(0.06, -0.5), at(0.06, -1.05)]);
  for (const v of [-0.7, -0.35, 0, 0.35, 0.7]) pen.line(deep(look, yarn.tip, 0.3), 0.012, at(-0.02, v), at(0.05, v));
  pen.blob(yarn.tip, [at(0.38, -1), at(0.42, -0.62), at(0.5, -0.4), at(0.58, -0.62), at(0.63, -1), at(0.5, -1.03)], 0);
  if (yarn.knit === 'darned') {
    const [x, y] = at(0.24, 0.2);
    pen.box(yarn.third, x - 0.062, y - 0.058, 0.124, 0.116, 0.02, 0.01);
    for (const k of [-0.035, 0, 0.035]) {
      pen.line(yarn.tip, 0.011, [x + k, y - 0.075], [x + k, y + 0.075]);
      pen.line(yarn.tip, 0.011, [x - 0.08, y + k], [x + 0.08, y + k]);
    }
  }
  if (puppet.teeth === 'saw') for (let i = 0; i < 5; i++) pen.poly(look.pale, jaw([[0.06 + i * 0.052, -0.012], [0.086 + i * 0.052, 0.045], [0.112 + i * 0.052, -0.012]], up), 0.008);
  if (puppet.teeth === 'buck') for (const x of [0.26, 0.315]) pen.box(look.pale, ...jaw([[x, -0.02]], up)[0], 0.05, 0.075, 0.012, 0.01);

  pen.at(...HEAD, 1, (p) => {
    drawEye(p, paint, puppet.eyes, puppet.eyes === 'one' ? 0.12 : 0.1, puppet.eyes === 'one' ? -0.12 : -0.09, false);
    if (sad) for (const [x, y] of [[0.1, -0.165], [0.215, -0.225]]) p.curve(deep(look, yarn.tip, 0.5), 0.034, [[x - 0.05, y + 0.02], [x, y], [x + 0.04, y - 0.025]]);
    puppet.front?.(p, paint);
  }, up * 0.8);
  pen.at(-0.075, -0.51, 1, (p) => puppet.neck?.(p, paint), 0.05);
}

/** A note that is really a ball of wool with its thread hanging loose */
function woolNote(pen: Pen, color: string, x: number, y: number, size: number, twin: boolean, turn: number) {
  pen.at(x, y, size, (p) => {
    const dark = deep(p.look, color, 0.42);
    const heads = twin ? [[-0.22, 0.04], [0.26, -0.04]] : [[0, 0]];
    const top = twin ? -0.7 : -0.72;
    for (const [hx, hy] of heads) strands(p, color, [[[hx + 0.13, hy], [hx + 0.15, hy - 0.3], [hx + 0.13, hy + top]]], 0.05);
    if (twin) strands(p, color, [[[-0.09, -0.66], [0.15, -0.76], [0.39, -0.74], [0.56, -0.84], [0.68, -0.74]]], 0.075);
    else strands(p, color, [[[0.13, -0.72], [0.3, -0.6], [0.4, -0.42], [0.32, -0.3], [0.27, -0.42], [0.4, -0.5]]], 0.05);
    for (const [hx, hy] of heads) {
      p.ball(color, hx, hy, 0.165, 0.14, -0.3, 0.03);
      for (const k of [-0.07, 0, 0.07]) p.curve(dark, 0.018, [[hx - 0.12, hy + k + 0.03], [hx, hy + k - 0.02], [hx + 0.12, hy + k - 0.05]]);
      p.curve(dark, 0.018, [[hx - 0.05, hy - 0.11], [hx + 0.02, hy], [hx - 0.01, hy + 0.12]]);
    }
  }, turn);
}

/** The conductor: a striped glove with separate fingers and a knitting needle for a baton */
function drawGlove(pen: Pen, { look, c, yarn, trim }: Paint, beat: number, sleeve: string) {
  const glove = yarn.main;
  const seam = deep(look, glove, 0.36);
  const knit: Yarn = { ...yarn, knit: 'even', band: Math.max(0.04, yarn.band) };
  const needle = distinct(glove, [trim, look.pale, look.ink], 90);
  pen.at(0.02, -0.22, 1, (p) => {
    for (const [points, wide] of [
      [[[0.08, -0.26], [0.2, -0.46], [0.31, -0.66]], 0.046],
      [[[0.06, -0.3], [0.12, -0.56], [0.09, -0.76]], 0.053],
      [[[0.0, -0.3], [0.01, -0.57], [-0.09, -0.72]], 0.055],
    ] as [Dot[], number][]) tube(p, knit, points, [wide + 0.006, wide, wide - 0.008], { from: 0.1, toe: 0.07 });
    p.limb(glove, [[0.02, 0.06], [0.02, -0.14]], [0.1, 0.11]);
    p.blob(glove, [[-0.11, -0.12], [-0.15, -0.3], [-0.09, -0.45], [0.05, -0.47], [0.16, -0.36], [0.15, -0.16], [0.08, -0.08]]);
    for (const [x, y] of [[-0.03, -0.4], [0.03, -0.4], [0.085, -0.36]]) p.line(seam, 0.014, [x, y], [x - 0.005, y + 0.17]);
    for (const [y, color] of [[-0.09, yarn.second], [-0.04, yarn.tip]] as const) p.curve(color, 0.032, [[-0.085, y - 0.02], [0.02, y + 0.005], [0.12, y - 0.02]]);
    // The needle goes between finger and thumb
    p.line(deep(look, needle, 0.6), 0.054, [-0.17, -0.4], [-0.62, -0.72]);
    p.line(needle, 0.034, [-0.17, -0.4], [-0.62, -0.72]);
    tube(p, knit, [[-0.08, -0.38], [-0.2, -0.54], [-0.29, -0.47]], [0.057, 0.052, 0.044], { from: 0.09, toe: 0.06 });
    tube(p, knit, [[-0.09, -0.2], [-0.2, -0.31], [-0.27, -0.42]], [0.058, 0.052, 0.042], { from: 0.09, toe: 0.06 });
    // Swings of the last bar
    for (const r of [0.13, 0.2]) p.arc(withAlpha(needle, 0.75), 0.016, -0.62, -0.72, r, 2.4 + beat, 3.7 + beat);
  }, -0.06);
  pen.limb(sleeve, [[0.04, 0.2], [0.03, -0.1]], [0.18, 0.155]);
  pen.box(look.pale, -0.115, -0.25, 0.29, 0.1, 0.02);
  pen.ball(c(46, 0.7), 0.11, -0.2, 0.022);
}

/** A picture of the missing half, held by the teeth */
function wanted(pen: Pen, { look, yarn }: Paint) {
  pen.at(0.36, -0.48, 1, (p) => {
    p.box(look.pale, -0.17, -0.2, 0.34, 0.42, 0.012);
    const shape: Dot[] = [[-0.05, -0.12], [-0.05, 0.0], [-0.02, 0.1], [0.09, 0.12]];
    tube(p, { ...yarn, band: 0.034 }, shape, [0.04, 0.042, 0.05, 0.036], { toe: 0.03, rim: 0.012 });
    // The empty place beside it
    const ctx = p.ctx;
    ctx.save();
    ctx.setLineDash([0.025, 0.024]);
    ctx.lineWidth = 0.011;
    ctx.strokeStyle = look.ink;
    ctx.beginPath();
    traceSmooth(ctx, [[0.05, -0.15], [0.13, -0.15], [0.13, -0.02], [0.15, 0.05], [0.1, 0.05], [0.05, -0.02]]);
    ctx.stroke();
    ctx.restore();
  }, 0.12);
}

/** Moths come to every concert. They say it is for the music. */
function moth(pen: Pen, x: number, y: number, size: number, fork: boolean) {
  const { look } = pen;
  pen.at(x, y, size, (p) => {
    const wing = near(look, 36, 0.72);
    for (const s of [-1, 1]) {
      p.blob(wing, [[s * 0.08, -0.05], [s * 0.45, -0.5], [s * 0.8, -0.42], [s * 0.74, -0.05], [s * 0.3, 0.14]], 0.05);
      p.blob(light(look, wing, 0.35), [[s * 0.08, 0.05], [s * 0.42, 0.06], [s * 0.58, 0.3], [s * 0.36, 0.46], [s * 0.1, 0.26]], 0.05);
      p.disc(near(look, 28, 0.44), s * 0.55, -0.27, 0.09);
      p.curve(look.ink, 0.045, [[s * 0.05, -0.36], [s * 0.14, -0.56], [s * 0.3, -0.62]]);
      p.disc(look.ink, s * 0.055, -0.27, 0.035);
    }
    const coat = near(look, 28, 0.6);
    p.blob(coat, [[0, -0.42], [0.13, -0.28], [0.12, 0.1], [0, 0.42], [-0.12, 0.1], [-0.13, -0.28]], 0.05);
    for (const s of [-1, 1]) p.disc(look.ink, s * 0.055, -0.27, 0.036);
    if (fork) {
      p.poly(look.pale, [[-0.13, -0.13], [0.13, -0.13], [0, 0.12]], 0.03);
      p.line(look.ink, 0.05, [0.16, -0.02], [0.42, 0.1]);
      p.line(look.ink, 0.05, [0.42, 0.24], [0.42, -0.22]);
      for (const k of [0.34, 0.5]) p.line(look.ink, 0.04, [k, -0.22], [k, -0.06]);
      p.line(look.ink, 0.04, [0.34, -0.06], [0.5, -0.06]);
    }
  });
}
const ACROSS = 1.24;
const DOWN = 1.42;

type Cast = 'solo' | 'duet' | 'trio' | 'glove' | 'lost';
const PROGRAMME: readonly Cast[] = ['solo', 'duet', 'solo', 'glove', 'solo', 'trio', 'duet', 'solo', 'lost', 'solo', 'trio'];
const KNITS: readonly Knit[] = ['even', 'pairs', 'rainbow', 'zigzag', 'broad', 'spots', 'darned'];

// scheme-mode: semantic — a theatre toned from the bg, foregrounds for socks, wool, velvet and brass
export const sockPuppetChoir: PatternGenerator = {
  name: 'sock-puppet-choir',
  displayName: 'Sock Puppet Choir',
  description:
    'A choir of sock puppets sings from theatre boxes and balconies: striped, zigzag, spotted, darned and odd socks with button eyes, wool hair, hats, glasses and long tongues. A glove conducts with a knitting needle, notes are loose wool, moths listen. Funny knitted stripes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const puppetSize = getParam(options, paramDefs, 'puppetSize');
    const stripes = getParam(options, paramDefs, 'stripes');
    const singing = getParam(options, paramDefs, 'singing');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 145);
    const scene = rolls(forkRand(rand), 9);
    const placeAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * ACROSS, 0.36 + (scene[1] - 0.5) * 0.3];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const c = (hue: number, level: number) => near(look, hue, level);

    const wall = night ? lerpColor(bg, c(270, 0.3), 0.35) : lerpColor(bg, c(36, 0.86), single ? 0.2 : 0.35);
    const paper = lerpColor(wall, night ? pale : ink, 0.07);
    const velvet = c(pick([350, 4, 215, 160], scene[2]), night ? 0.36 : 0.42);
    const gold = c(44, night ? 0.66 : 0.7);
    const front = night ? lerpColor(bg, pale, 0.24) : lerpColor(pale, c(36, 0.8), 0.35);
    const dusk = night ? lerpColor(bg, ink, 0.45) : lerpColor(c(270, 0.16), ink, 0.25);
    pen.flat(wall, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let i = Math.floor((-halfX - offX) / 0.155) - 1; offX + i * 0.155 < halfX + 1; i += 2) pen.flat(paper, offX + i * 0.155, -halfY - 1, 0.155, halfY * 2 + 2);

    const stride = pick([4, 7, 3], scene[3]);
    const stage = pick([5, 3, 7], scene[4]);
    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const y = offY + row * DOWN;
      const boxes = wrap(row + Math.floor(scene[5] * 2), 2) === 0;
      const shift = offX + (boxes ? 0 : ACROSS * 0.5);
      const columns: { col: number; x: number; own: number[]; place: Rand }[] = [];
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) {
        const place = placeAt(row, col);
        columns.push({ col, x: shift + (col + 0.5) * ACROSS, own: rolls(place, 40), place });
      }

      // ── Behind the singers
      for (const { x } of columns) {
        if (!boxes) {
          pen.at(x - ACROSS / 2, y - 0.72, 1, (p) => {
            // A lamp between two singers
            p.line(gold, 0.03, [0, 0.14], [0, 0]);
            for (const s of [-1, 1]) {
              p.curve(gold, 0.026, [[0, 0.1], [s * 0.07, 0.12], [s * 0.1, 0.02]]);
              p.disc(withAlpha(light(look, c(48, 0.9), 0.3), night ? 0.24 : 0.5), s * 0.1, -0.07, 0.11);
              p.blob(light(look, c(48, 0.9), 0.4), [[s * 0.1 - 0.04, 0], [s * 0.1 - 0.03, -0.08], [s * 0.1, -0.14], [s * 0.1 + 0.03, -0.08], [s * 0.1 + 0.04, 0]], 0.012);
            }
          });
          continue;
        }
        const arch = (more: number) => (d: Ctx) => {
          d.moveTo(x - 0.5 - more, y + 0.05);
          d.lineTo(x - 0.5 - more, y - 0.62);
          d.bezierCurveTo(x - 0.5 - more, y - 1.12 - more, x + 0.5 + more, y - 1.12 - more, x + 0.5 + more, y - 0.62);
          d.lineTo(x + 0.5 + more, y + 0.05);
          d.closePath();
        };
        pen.form(gold, arch(0.045));
        pen.form(dusk, arch(0), 0.012);
        pen.clip(arch(0), () => {
          for (const s of [-1, 1]) {
            pen.form(velvet, (d) => {
              d.moveTo(x + s * 0.02, y - 1.12);
              d.bezierCurveTo(x + s * 0.2, y - 0.8, x + s * 0.4, y - 0.62, x + s * 0.41, y - 0.4);
              d.quadraticCurveTo(x + s * 0.38, y - 0.2, x + s * 0.36, y + 0.1);
              d.lineTo(x + s * 0.6, y + 0.1);
              d.lineTo(x + s * 0.6, y - 1.12);
              d.closePath();
            });
            for (const t of [0.34, 0.68]) pen.curve(deep(look, velvet, 0.34), 0.02, [[x + s * (0.1 + t * 0.3), y - 1.02], [x + s * (0.36 + t * 0.12), y - 0.7], [x + s * (0.42 + t * 0.07), y - 0.42]]);
            pen.line(gold, 0.035, [x + s * 0.39, y - 0.41], [x + s * 0.52, y - 0.4]);
          }
        });
      }

      // ── The singers, cut off where the rail hides them
      ctx.save();
      ctx.beginPath();
      ctx.rect(-halfX - 1, y - 2, halfX * 2 + 2, 2.05);
      ctx.clip();
      for (const { col, x, own, place } of columns) {
        const backdrop = boxes ? dusk : wall;
        const clear = brights.map((color) => toned(look, color, 0.4 + own[1] * 0.2)).filter((color) => distinct(backdrop, [color, backdrop], 95) === color);
        const pool = clear.length > 1 ? clear : [...clear, ...[0.4, 0.62, 0.85].map((level) => toned(look, brights[0], level))].filter((color) => distinct(backdrop, [color, backdrop], 60) === color);
        const colors = pool.length > 0 ? pool : [pale, ink];
        const number = wrap(col * stage + row * 4 + Math.floor(scene[6] * PROGRAMME.length), PROGRAMME.length);
        const cast = PROGRAMME[number];
        const role = wrap(col * stride + row * 5 + Math.floor(scene[7] * PUPPETS.length), PUPPETS.length);
        const mirror = own[2] < 0.5;
        const wear = wrap(Math.floor(own[3] * 5) + col, 5);
        const skin = pick(look.skins, own[4]);
        const sleeve = distinct(backdrop, [distinct(skin, [toned(look, brights[wear % brights.length], 0.5), pale, ink], 80), pale, ink], 70);

        const yarnOf = (k: number): Paint => {
          const roll = rolls(place, 7);
          const at = Math.floor(roll[0] * colors.length);
          const main = colors[at];
          const rest = [...colors.slice(at + 1), ...colors.slice(0, at)];
          const second = distinct(main, [roll[1] < 0.5 ? pale : pick(rest.length > 0 ? rest : [pale], roll[2]), pale, ink], 85);
          const third = distinct(main, [pick([...rest, pale], roll[3]), pale, ink], 80);
          const tip = distinct(main, [pick([...rest, pale], roll[4]), ...rest, pale, ink], 70);
          return {
            look,
            c,
            own,
            wool: distinct(backdrop, [distinct(main, [pick(rest.length > 0 ? rest : [pale], roll[5]), ...rest, pale], 80), ...colors, pale], 80),
            trim: distinct(main, [pick(brights, roll[6]), ...brights, pale], 90),
            yarn: { knit: KNITS[wrap(role + k * 2 + number, KNITS.length)], main, second, third, tip, band: mix(0.1, 0.034, stripes) },
          };
        };
        const voice = (roll: number) => singing * (0.45 + roll * 0.55);
        const note = (paint: Paint, nx: number, ny: number, size: number, k: number) => {
          if (own[10 + k] < singing) woolNote(pen, distinct(backdrop, [paint.wool, paint.yarn.main, ...colors], 80), nx, ny, size, own[14 + k] < 0.4, (own[18 + k] - 0.5) * 0.5);
        };
        const side = mirror ? -1 : 1;
        const size = puppetSize;

        if (cast === 'solo') {
          const paint = yarnOf(0);
          const s = size * 1.04;
          pen.at(x - side * 0.14, y, s, (p) => drawPuppet(p, PUPPETS[role], paint, { open: voice(own[5]), lean: (own[6] - 0.5) * 0.12, sleeve, skin }), 0, mirror);
          note(paint, x + side * 0.46, y - 1.0, 0.27, 0);
          note(paint, x + side * 0.27, y - 1.17, 0.19, 1);
        } else if (cast === 'duet') {
          // Two arms of the same person, two odd socks
          [-1, 1].forEach((s, k) => {
            const paint = yarnOf(k + 1);
            pen.at(x + s * 0.43, y, size * (k ? 0.82 : 0.74), (p) => drawPuppet(p, PUPPETS[wrap(role + k * 5 + 1, PUPPETS.length)], paint, { open: voice(own[5 + k]) * (k ? 1 : 0.8), lean: -0.05, sleeve, skin }), 0, s > 0);
            if (k) note(paint, x + (own[22] - 0.5) * 0.1, y - 0.98, 0.24, 2);
          });
        } else if (cast === 'trio') {
          // The children's voices
          for (const k of [1, 0, 2]) {
            const paint = yarnOf(k + 1);
            pen.at(x + (k - 1) * 0.35 - side * 0.06, y, size * (k === 1 ? 0.78 : 0.5), (p) => drawPuppet(p, PUPPETS[wrap(role + k * 5 + 3, PUPPETS.length)], paint, { open: voice(own[5 + k]), lean: (own[24 + k] - 0.5) * 0.1, sleeve: colors[wrap(wear + k, colors.length)], skin: look.skins[wrap(Math.floor(own[4] * 5) + k, look.skins.length)] }), 0, mirror);
          }
        } else if (cast === 'glove') pen.at(x + side * 0.08, y, size * 1.12, (p) => drawGlove(p, yarnOf(0), (own[23] - 0.5) * 0.6, night ? distinct(backdrop, [ink, c(215, 0.42), pale], 70) : ink), 0, mirror);
        else {
          // The other half is right behind
          const paint = yarnOf(0);
          const plain: Puppet = { eyes: 'button' };
          pen.at(x - side * 0.3, y + 0.3, size * 0.92, (p) => drawPuppet(p, plain, paint, { open: 0.05, lean: 0, sleeve, skin }), 0, !mirror);
          pen.at(x + side * 0.02, y, size * 1.02, (p) => drawPuppet(p, plain, paint, { open: 0.12, lean: 0.03, sleeve, skin, sad: true, bite: (q) => wanted(q, paint) }), 0, mirror);
        }
      }

      ctx.restore();

      // ── The front of the boxes, or one long balcony
      const rail = (x0: number, w: number) => {
        pen.box(velvet, x0, y - 0.045, w, 0.095, 0.045);
        pen.line(light(look, velvet, 0.35), 0.014, [x0 + 0.04, y - 0.018], [x0 + w - 0.04, y - 0.018]);
      };
      if (!boxes) {
        pen.box(front, -halfX - 1, y + 0.02, halfX * 2 + 2, 0.29, 0);
        pen.flat(gold, -halfX - 1, y + 0.262, halfX * 2 + 2, 0.026);
      }
      for (const { x } of columns) {
        if (boxes) {
          pen.form(front, (d) => {
            d.moveTo(x - 0.57, y);
            d.lineTo(x + 0.57, y);
            d.bezierCurveTo(x + 0.6, y + 0.2, x + 0.42, y + 0.3, x + 0.1, y + 0.32);
            d.lineTo(x - 0.1, y + 0.32);
            d.bezierCurveTo(x - 0.42, y + 0.3, x - 0.6, y + 0.2, x - 0.57, y);
          });
          pen.ball(gold, x, y + 0.34, 0.07, 0.035);
          rail(x - 0.6, 1.2);
        }
        // Garlands with a sock for a coat of arms
        for (const s of [-1, 1]) pen.curve(gold, 0.026, [[x + s * 0.09, y + 0.1], [x + s * 0.24, y + 0.19], [x + s * 0.4, y + 0.1]]);
        pen.limb(gold, [[x - 0.025, y + 0.08], [x - 0.025, y + 0.16], [x + 0.055, y + 0.2]], [0.03, 0.032, 0.026]);
      }
      if (!boxes) rail(-halfX - 1, halfX * 2 + 2);
      for (const { x, own } of columns) {
        if (own[26] < 0.42) moth(pen, x + (own[27] < 0.5 ? -1 : 1) * 0.5, y - 0.085, 0.13, own[28] < 0.6);
        else if (own[26] > 0.7) {
          // A ball of wool has rolled away
          const [bx, color] = [x + (own[27] - 0.5) * 0.2 + 0.5, pick(brights, own[29])];
          pen.curve(color, 0.016, [[bx, y + 0.0], [bx - 0.1, y - 0.05], [bx - 0.16, y + 0.12], [bx - 0.12, y + 0.24], [bx - 0.18, y + 0.36]]);
          pen.ball(color, bx, y - 0.1, 0.07);
          for (const k of [-0.03, 0, 0.03]) pen.curve(deep(look, color, 0.4), 0.009, [[bx - 0.055, y - 0.1 + k], [bx, y - 0.12 + k], [bx + 0.055, y - 0.085 + k]]);
        }
      }
    }
    ctx.restore();
  },
};
