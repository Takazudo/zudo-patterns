import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bodySize', label: 'Body Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stage', label: 'Stage', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'benchLife', label: 'Bench Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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


// ── The instrument from above. The body is one unit long around (0, 0), the neck points to -y. ─────────

type Curve = readonly [number, number, number, number, number, number];
/** The right half of the outline from the neck down to the end button, with its corners */
const HALF: readonly Curve[] = [
  [0.06, -0.502, 0.12, -0.5, 0.165, -0.46],
  [0.215, -0.415, 0.236, -0.36, 0.236, -0.305],
  [0.236, -0.245, 0.204, -0.21, 0.204, -0.175],
  [0.204, -0.155, 0.216, -0.146, 0.232, -0.139],
  [0.23, -0.13, 0.228, -0.12, 0.224, -0.115],
  [0.185, -0.115, 0.155, -0.08, 0.155, -0.03],
  [0.155, 0.03, 0.195, 0.065, 0.254, 0.073],
  [0.258, 0.08, 0.262, 0.09, 0.264, 0.098],
  [0.245, 0.105, 0.24, 0.13, 0.25, 0.16],
  [0.262, 0.2, 0.293, 0.24, 0.293, 0.3],
  [0.293, 0.43, 0.17, 0.5, 0, 0.5],
];
const START: Dot = [0, -0.5];

function traceBody(c: Ctx) {
  c.moveTo(...START);
  for (const curve of HALF) c.bezierCurveTo(...curve);
  for (let i = HALF.length - 1; i >= 0; i--) {
    const [ax, ay, bx, by] = HALF[i];
    const [ex, ey] = i ? [HALF[i - 1][4], HALF[i - 1][5]] : START;
    c.bezierCurveTo(-bx, by, -ax, ay, -ex, ey);
  }
  c.closePath();
}

/** Places on the right half of the outline, evenly spaced */
const EDGE: readonly Dot[] = (() => {
  const dense: Dot[] = [];
  let from = START;
  for (const [ax, ay, bx, by, ex, ey] of HALF) {
    for (let s = 0; s < 12; s++) {
      const t = s / 12;
      const m = 1 - t;
      const at = (p: number, q: number, r: number, e: number) => m * m * m * p + 3 * m * m * t * q + 3 * m * t * t * r + t * t * t * e;
      dense.push([at(from[0], ax, bx, ex), at(from[1], ay, by, ey)]);
    }
    from = [ex, ey];
  }
  dense.push(from);
  const even: Dot[] = [];
  let left = 0.05;
  for (let i = 1; i < dense.length; i++) {
    const step = Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]);
    left -= step;
    if (left <= 0) {
      even.push(dense[i]);
      left += 0.098;
    }
  }
  return even;
})();

interface Timber {
  raw: string;
  varnish: string;
  /** Ebony, for the fingerboard and the pegs */
  dark: string;
  accent: string;
  bench: string;
  phase: number;
  shadow: string;
}

/** Wood gets browner in the shade, not greyer */
const shade = (look: Look, wood: string, by: number) => lerpColor(wood, near(look, 14, 0.2), by);
const steelOf = ({ pale, ink }: Look) => lerpColor(pale, ink, 0.3);
const on = (r: number, turn: number, x = 0, y = 0): Dot => [x + Math.cos(turn) * r, y + Math.sin(turn) * r];

/** Straight spruce grain on a front, or the flames of maple on a back */
function drawFigure(pen: Pen, wood: string, flamed: boolean, phase: number) {
  const { look } = pen;
  if (flamed) {
    for (const side of [-1, 1]) for (let i = 0; i < 17; i++) {
      const y = -0.52 + i * 0.066 + Math.sin(i * 2.3 + phase * 9) * 0.012;
      const thick = 0.016 + ((i * 0.37 + phase) % 1) * 0.02;
      pen.form(withAlpha(i % 3 ? shade(look, wood, 0.34) : light(look, wood, 0.4), 0.55), (c) => {
        c.moveTo(0, y);
        c.quadraticCurveTo(side * 0.15, y - 0.05, side * 0.32, y - 0.035 - thick * 0.4);
        c.lineTo(side * 0.32, y - 0.035 + thick * 0.4);
        c.quadraticCurveTo(side * 0.15, y - 0.05 + thick * 1.5, 0, y + thick);
        c.closePath();
      }, 0);
    }
    pen.line(shade(look, wood, 0.4), 0.005, [0, -0.5], [0, 0.5]);
    return;
  }
  const line = withAlpha(shade(look, wood, 0.4), 0.42);
  for (let i = -9; i <= 9; i++) {
    const x = Math.sign(i) * Math.abs(i / 9) ** 0.85 * 0.285;
    pen.line(line, 0.0035, [x, -0.5], [x * 1.01, 0], [x, 0.5]);
  }
}

/** Shading of an arched plate, its light from the upper left, and the inlaid purfling line */
function drawPlate(pen: Pen, wood: string, flamed: boolean, phase: number, glossy: boolean) {
  const { look } = pen;
  pen.form(wood, traceBody);
  pen.clip(traceBody, () => {
    pen.stroke(shade(look, wood, 0.16), 0.13, traceBody);
    pen.disc(withAlpha(light(look, wood, 0.42), 0.45), -0.01, 0.24, 0.19, 0.17);
    pen.disc(withAlpha(light(look, wood, 0.42), 0.45), -0.01, -0.29, 0.15, 0.13);
    pen.disc(withAlpha(light(look, wood, 0.42), 0.4), 0, -0.02, 0.09, 0.3);
    drawFigure(pen, wood, flamed, phase);
    pen.stroke(shade(look, wood, 0.66), 0.058, traceBody);
    pen.stroke(light(look, wood, 0.12), 0.046, traceBody);
    if (glossy) {
      pen.stroke(withAlpha(look.pale, 0.75), 0.02, (c) => {
        c.moveTo(-0.19, -0.34);
        c.quadraticCurveTo(-0.17, -0.42, -0.1, -0.445);
        c.moveTo(-0.235, 0.26);
        c.quadraticCurveTo(-0.225, 0.2, -0.2, 0.17);
      });
      pen.disc(withAlpha(look.pale, 0.6), -0.225, 0.32, 0.012, 0.018);
    }
  });
}

function drawSoundHoles(pen: Pen, color: string) {
  for (const side of [-1, 1]) {
    pen.stroke(color, 0.017, (c) => {
      c.moveTo(side * 0.068, -0.055);
      c.bezierCurveTo(side * 0.105, -0.09, side * 0.118, -0.045, side * 0.108, 0.01);
      c.bezierCurveTo(side * 0.098, 0.075, side * 0.112, 0.13, side * 0.158, 0.088);
    });
    pen.disc(color, side * 0.072, -0.044, 0.0165);
    pen.disc(color, side * 0.153, 0.077, 0.0205);
    pen.line(color, 0.008, [side * 0.088, 0.018], [side * 0.126, 0.008]);
  }
}

/** Neck, pegbox and the scroll seen from the front */
function drawNeck(pen: Pen, wood: string, dark: string, finished: boolean, pegs: boolean) {
  const { look } = pen;
  if (pegs) for (const [y, side] of [[-0.915, -1], [-0.955, 1], [-0.995, -1], [-1.035, 1]] as const) {
    pen.limb(dark, [[-side * 0.03, y], [side * 0.075, y]], [0.009, 0.012]);
    pen.ball(dark, side * 0.105, y, 0.03, 0.02);
    pen.disc(light(look, dark, 0.45), side * 0.1, y - 0.006, 0.013, 0.006);
  }
  pen.poly(wood, [[-0.052, -0.47], [-0.036, -0.87], [0.036, -0.87], [0.052, -0.47]]);
  pen.form(wood, (c) => {
    c.moveTo(-0.043, -0.87);
    c.bezierCurveTo(-0.047, -0.96, -0.032, -1.02, -0.032, -1.07);
    c.bezierCurveTo(-0.075, -1.07, -0.075, -1.15, -0.036, -1.155);
    c.bezierCurveTo(-0.03, -1.185, 0.03, -1.185, 0.036, -1.155);
    c.bezierCurveTo(0.075, -1.15, 0.075, -1.07, 0.032, -1.07);
    c.bezierCurveTo(0.032, -1.02, 0.047, -0.96, 0.043, -0.87);
    c.closePath();
  });
  pen.form(shade(look, wood, 0.62), (c) => {
    c.moveTo(-0.022, -0.885);
    c.lineTo(-0.016, -1.05);
    c.quadraticCurveTo(0, -1.068, 0.016, -1.05);
    c.lineTo(0.022, -0.885);
    c.closePath();
  }, 0);
  for (const side of [-1, 1]) pen.stroke(shade(look, wood, 0.45), 0.007, (c) => {
    c.arc(side * 0.045, -1.113, 0.018, 0, TAU);
    c.moveTo(side * 0.014, -1.075);
    c.lineTo(side * 0.012, -1.17);
  });
  if (finished) {
    pen.poly(dark, [[-0.034, -0.875], [0.034, -0.875], [0.06, -0.13], [0.03, -0.112], [-0.03, -0.112], [-0.06, -0.13]]);
    pen.facet(light(look, dark, 0.2), [-0.031, -0.86], [-0.02, -0.86], [-0.036, -0.13], [-0.055, -0.135]);
    pen.flat(look.pale, -0.036, -0.885, 0.072, 0.014, 0.004);
  }
}

function drawFittings(pen: Pen, { raw, dark, accent }: Timber) {
  const { look } = pen;
  pen.form(dark, (c) => {
    c.moveTo(-0.05, 0.215);
    c.quadraticCurveTo(0, 0.19, 0.05, 0.215);
    c.bezierCurveTo(0.055, 0.32, 0.022, 0.4, 0.022, 0.465);
    c.lineTo(-0.022, 0.465);
    c.bezierCurveTo(-0.022, 0.4, -0.055, 0.32, -0.05, 0.215);
  });
  pen.curve(light(look, dark, 0.35), 0.007, [[-0.032, 0.235], [-0.032, 0.31], [-0.014, 0.42]]);
  pen.line(accent, 0.012, [-0.01, 0.46], [-0.006, 0.505]);
  pen.line(accent, 0.012, [0.01, 0.46], [0.006, 0.505]);
  pen.blob(dark, [[-0.05, 0.4], [-0.12, 0.36], [-0.21, 0.36], [-0.235, 0.42], [-0.18, 0.47], [-0.08, 0.475]]);
  pen.curve(light(look, dark, 0.35), 0.01, [[-0.2, 0.4], [-0.15, 0.39], [-0.1, 0.41]]);
  // The bridge from above with its shadow, and the strings
  pen.flat(withAlpha(look.ink, 0.28), -0.052, 0.046, 0.12, 0.034, 0.01);
  pen.box(raw, -0.062, 0.02, 0.124, 0.024, 0.008);
  const string = lerpColor(look.pale, look.ink, 0.1);
  for (let i = 0; i < 4; i++) {
    const k = i - 1.5;
    pen.line(string, 0.0065, [k * 0.015, -0.88], [k * 0.031, 0.03], [k * 0.02, 0.215]);
    pen.disc(accent, k * 0.02, 0.222, 0.0075);
  }
}

const STAGES: readonly ((pen: Pen, timber: Timber) => void)[] = [
  // A plank with the outline in pencil, the first corner sawn away
  (pen, { raw, accent, phase }) => {
    const { look } = pen;
    const pencil = shade(look, raw, 0.62);
    pen.poly(raw, [[-0.36, -0.66], [0.36, -0.66], [0.36, 0.1], [0.3, 0.12], [0.3, 0.32], [0.24, 0.47], [0.16, 0.58], [-0.36, 0.58]]);
    pen.clip((c) => c.rect(-0.36, -0.66, 0.72, 1.24), () => {
      for (let i = 0; i < 13; i++) {
        const x = -0.33 + i * 0.056;
        pen.curve(withAlpha(shade(look, raw, 0.4), 0.45), 0.005, [[x, -0.66], [x + Math.sin(i + phase * 8) * 0.012, -0.3], [x - 0.006, 0.1], [x + 0.008, 0.6]]);
      }
      pen.ball(shade(look, raw, 0.35), 0.26, -0.5, 0.024, 0.04, 0, 0);
      for (const k of [1.6, 2.3]) pen.stroke(withAlpha(shade(look, raw, 0.4), 0.6), 0.006, (c) => c.ellipse(0.26, -0.5, 0.024 * k, 0.045 * k, 0, 0, TAU));
    });
    pen.form(withAlpha(light(look, raw, 0.6), 0.7), traceBody, 0);
    pen.stroke(pencil, 0.012, traceBody);
    // The circles that the outline is made of
    const circles = withAlpha(accent, 0.85);
    for (const [x, y, r] of [[0, -0.305, 0.236], [0, 0.26, 0.293], [0.33, -0.03, 0.175], [-0.33, -0.03, 0.175]]) {
      pen.clip((c) => c.rect(-0.36, -0.66, 0.655, 1.24), () => pen.arc(circles, 0.007, x, y, r, 0, TAU));
      if (Math.abs(x) < 0.3) pen.disc(accent, x, y, 0.012);
    }
    pen.line(circles, 0.007, [0, -0.64], [0, 0.56]);
    for (const y of [-0.305, 0.26]) pen.line(circles, 0.007, [-0.34, y], [0.28, y]);
    pen.poly(raw, [[0.35, 0.3], [0.46, 0.22], [0.44, 0.5], [0.3, 0.6], [0.22, 0.62], [0.32, 0.5]]);
  },
  // Ribs bent around the mould
  (pen, { raw, varnish, accent, phase }) => {
    const { look } = pen;
    const mould = shade(look, raw, 0.34);
    pen.form(raw, traceBody);
    pen.clip(traceBody, () => {
      pen.flat(mould, -0.4, -0.6, 0.8, 1.2);
      for (let i = 0; i < 30; i++) pen.line(withAlpha(shade(look, mould, 0.4), 0.4), 0.004, [-0.3, -0.5 + i * 0.035], [0.3, -0.49 + i * 0.035]);
      pen.stroke(shade(look, raw, 0.6), 0.082, traceBody);
      pen.stroke(raw, 0.066, traceBody);
      // Flames in the bent wood
      for (const [x, y] of EDGE) for (const s of [-1, 1]) pen.line(withAlpha(shade(look, raw, 0.45), 0.7), 0.012, [s * x * 0.86, y * 0.93], [s * x, y]);
    });
    for (const s of [-1, 1]) {
      pen.poly(light(look, raw, 0.35), [[s * 0.15, -0.2], [s * 0.2, -0.16], [s * 0.2, -0.13], [s * 0.15, -0.1], [s * 0.12, -0.15]]);
      pen.poly(light(look, raw, 0.35), [[s * 0.16, 0.06], [s * 0.23, 0.08], [s * 0.225, 0.1], [s * 0.17, 0.15], [s * 0.13, 0.1]]);
      for (const [x, y, r] of [[0.13, -0.33, 0.032], [0.09, 0, 0.03], [0.18, 0.27, 0.036], [0.1, 0.38, 0.032]]) {
        pen.ball(pen.look.night ? shade(look, mould, 0.7) : shade(look, mould, 0.5), s * x, y, r);
      }
      // Clamps press the waist in
      pen.at(s * 0.16, -0.03, 1, (one) => {
        one.box(accent, -0.075, -0.045, 0.05, 0.09, 0.02);
        one.limb(steelOf(look), [[-0.03, 0], [0.19, 0]], [0.012, 0.012]);
        one.box(accent, 0.0, -0.06, 0.045, 0.12, 0.015);
        one.limb(varnish, [[0.13, 0], [0.24, 0]], [0.024, 0.026]);
      }, 0, s < 0);
    }
    pen.box(light(look, raw, 0.35), -0.055, -0.475, 0.11, 0.07, 0.01);
    pen.box(light(look, raw, 0.35), -0.055, 0.405, 0.11, 0.07, 0.01);
    pen.line(shade(look, mould, 0.6), 0.008, [0, -0.39 + phase * 0.01], [0, 0.39]);
  },
  // The open body: linings, blocks, bass bar and sound post
  (pen, { raw, dark, accent, phase }) => {
    const { look } = pen;
    drawNeck(pen, raw, dark, false, false);
    pen.form(raw, traceBody);
    const inside = shade(look, raw, 0.2);
    pen.clip(traceBody, () => {
      pen.flat(inside, -0.4, -0.6, 0.8, 1.2);
      drawFigure(pen, inside, true, phase);
      pen.stroke(withAlpha(look.ink, 0.28), 0.12, (c) => {
        c.translate(0.008, 0.012);
        traceBody(c);
        c.translate(-0.008, -0.012);
      });
      pen.stroke(shade(look, raw, 0.6), 0.1, traceBody);
      pen.stroke(light(look, raw, 0.25), 0.088, traceBody);
      pen.stroke(shade(look, raw, 0.5), 0.05, traceBody);
      pen.stroke(raw, 0.042, traceBody);
    });
    for (const s of [-1, 1]) {
      pen.poly(light(look, raw, 0.4), [[s * 0.15, -0.2], [s * 0.2, -0.165], [s * 0.2, -0.13], [s * 0.15, -0.1], [s * 0.125, -0.15]]);
      pen.poly(light(look, raw, 0.4), [[s * 0.16, 0.06], [s * 0.23, 0.08], [s * 0.225, 0.1], [s * 0.17, 0.15], [s * 0.135, 0.1]]);
    }
    pen.box(light(look, raw, 0.4), -0.07, -0.475, 0.14, 0.08, 0.012);
    pen.box(light(look, raw, 0.4), -0.07, 0.4, 0.14, 0.08, 0.012);
    pen.limb(light(look, raw, 0.55), [[-0.055, -0.28], [-0.062, 0], [-0.07, 0.28]], [0.009, 0.017, 0.009]);
    pen.ball(light(look, raw, 0.6), 0.075, 0.07, 0.018);
    // The maker's paper, without a word
    pen.at(-0.14, 0.24, 1, (paper) => {
      paper.box(look.pale, -0.05, -0.035, 0.1, 0.07, 0.004);
      paper.stroke(accent, 0.006, (c) => c.arc(0, 0, 0.02, 0, TAU));
      paper.curve(accent, 0.006, [[-0.035, 0.012], [-0.02, -0.012], [0, 0.01], [0.02, -0.012], [0.035, 0.012]]);
    }, 0.1);
  },
  // Glued shut: spool clamps all around
  (pen, { raw, varnish, dark, phase }) => {
    const { look } = pen;
    drawNeck(pen, raw, dark, false, false);
    drawPlate(pen, raw, false, phase, false);
    drawSoundHoles(pen, shade(look, raw, 0.78));
    const steel = steelOf(look);
    for (const [i, [x, y]] of EDGE.entries()) for (const s of [-1, 1]) {
      if (Math.abs(x) < 0.07 && y < 0) continue;
      pen.ball(i % 2 ? varnish : light(look, varnish, 0.35), s * x, y, 0.036);
      pen.disc(light(look, varnish, 0.55), s * x - 0.008, y - 0.01, 0.018, 0.014);
      pen.ball(steel, s * x, y, 0.013);
    }
  },
  // White wood with fresh marks of the gouge
  (pen, { raw, dark, phase }) => {
    const { look } = pen;
    drawNeck(pen, raw, dark, false, false);
    drawPlate(pen, light(look, raw, 0.25), false, phase, false);
    const mark = withAlpha(shade(look, raw, 0.45), 0.6);
    for (let i = 0; i < 26; i++) {
      const [x, y] = on(0.07 + ((i * 0.618) % 1) * 0.13, i * 2.4 + phase * 5, 0, i % 2 ? 0.27 : -0.3);
      pen.stroke(mark, 0.006, (c) => c.ellipse(x, y, 0.02, 0.011, i, 0.2, Math.PI - 0.2));
    }
    drawSoundHoles(pen, shade(look, raw, 0.78));
    pen.line(shade(look, raw, 0.4), 0.005, [0, -0.5], [0, 0.5]);
  },
  // Half of it shines with wet varnish
  (pen, timber) => {
    const { look } = pen;
    const { raw, varnish, dark, accent, phase } = timber;
    drawNeck(pen, raw, dark, false, false);
    drawPlate(pen, raw, false, phase, false);
    pen.clip((c) => {
      c.moveTo(-0.4, -0.6);
      c.lineTo(0.4, -0.6);
      c.lineTo(0.4, 0.02);
      traceSmoothOn(c, [[0.4, 0.0], [0.27, 0.05], [0.2, -0.02], [0.13, 0.13], [0.06, 0.06], [0, 0.2], [-0.07, 0.09], [-0.13, 0.17], [-0.2, 0.03], [-0.27, 0.1], [-0.4, 0.04]]);
      c.closePath();
    }, () => drawPlate(pen, varnish, false, phase, true));
    drawSoundHoles(pen, shade(look, raw, 0.8));
    // The brush at work
    pen.at(0.09, 0.14, 1, (brush) => {
      brush.disc(withAlpha(look.ink, 0.2), 0.03, 0.25, 0.03, 0.28);
      brush.form(varnish, (c) => {
        c.moveTo(-0.05, 0.02);
        c.quadraticCurveTo(0, -0.06, 0.05, 0.02);
        c.lineTo(0.045, 0.11);
        c.lineTo(-0.045, 0.11);
        c.closePath();
      });
      brush.box(steelOf(look), -0.047, 0.1, 0.094, 0.065, 0.01);
      brush.limb(accent, [[0, 0.17], [0, 0.32], [0, 0.52]], [0.03, 0.024, 0.014]);
    }, -0.6);
  },
  // The back in full flame
  (pen, { varnish, dark, phase }) => {
    const { look } = pen;
    for (const [y, side] of [[-0.915, -1], [-0.955, 1], [-0.995, -1], [-1.035, 1]] as const) pen.ball(dark, side * 0.09, y, 0.035, 0.02);
    pen.limb(varnish, [[0, -1.13], [0, -1.02], [0, -0.87], [0, -0.5]], [0.036, 0.034, 0.042, 0.05]);
    for (const s of [-1, 1]) pen.ball(varnish, s * 0.04, -1.12, 0.03, 0.036);
    pen.line(deep(look, varnish, 0.5), 0.008, [0, -1.16], [0, -0.93]);
    for (let i = 0; i < 5; i++) pen.line(withAlpha(deep(look, varnish, 0.5), 0.5), 0.014, [-0.036, -0.84 + i * 0.075], [0.036, -0.82 + i * 0.075]);
    drawPlate(pen, varnish, true, phase, true);
    pen.form(varnish, (c) => c.arc(0, -0.497, 0.05, Math.PI, TAU));
  },
  // Ready to play
  (pen, timber) => {
    const { look } = pen;
    const { varnish, dark, phase } = timber;
    drawNeck(pen, varnish, dark, true, true);
    drawPlate(pen, varnish, false, phase, true);
    drawSoundHoles(pen, deep(look, varnish, 0.86));
    pen.poly(dark, [[-0.045, -0.51], [0.045, -0.51], [0.06, -0.13], [0.03, -0.112], [-0.03, -0.112], [-0.06, -0.13]]);
    pen.facet(light(look, dark, 0.2), [-0.043, -0.52], [-0.028, -0.52], [-0.036, -0.13], [-0.055, -0.135]);
    drawFittings(pen, timber);
  },
];

/** Goes on along a smooth line without a new start */
function traceSmoothOn(c: Ctx, points: readonly Dot[]) {
  c.lineTo(...points[0]);
  for (let i = 0; i < points.length - 1; i++) {
    const [p, a, b, q] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    c.bezierCurveTo(a[0] + (b[0] - p[0]) / 6, a[1] + (b[1] - p[1]) / 6, b[0] - (q[0] - a[0]) / 6, b[1] - (q[1] - a[1]) / 6, b[0], b[1]);
  }
}

// ── Shavings: a ribbon that stands on its edge and rolls up ─────────

function drawShaving(pen: Pen, wood: string, turns: number, tail: number, high: number, phase: number) {
  const { look, ctx } = pen;
  const steps = Math.round(turns * 18);
  const path: Dot[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    path.push(on(0.1 + 0.9 * t ** 1.15, phase * TAU + t * turns * TAU));
  }
  // The end of the roll swings away
  const [lx, ly] = path[path.length - 1];
  const way = phase * TAU + turns * TAU + Math.PI / 2;
  for (let i = 1; i <= 14 && tail > 0; i++) {
    const t = i / 14;
    path.push([lx + Math.cos(way - t * 0.9) * tail * t, ly + Math.sin(way - t * 0.9) * tail * t]);
  }
  const lift: Dot = [0.1 * high, -high];
  const inside = shade(look, wood, 0.34);
  const parts = path.slice(1).map((b, i) => ({ a: path[i], b }));
  parts.sort((p, q) => p.a[1] + p.b[1] - q.a[1] - q.b[1]);
  pen.stroke(withAlpha(look.ink, look.night ? 0.3 : 0.16), 0.2, (c) => {
    c.translate(0.12, 0.16);
    for (const p of path) c.lineTo(...p);
    c.translate(-0.12, -0.16);
  });
  ctx.lineJoin = 'round';
  for (const { a, b } of parts) {
    const facing = (b[0] - a[0]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
    const face = lerpColor(inside, wood, Math.max(0, Math.min(1, 0.5 - facing * 0.6)));
    pen.form(face, (c) => {
      c.moveTo(...a);
      c.lineTo(...b);
      c.lineTo(b[0] + lift[0], b[1] + lift[1]);
      c.lineTo(a[0] + lift[0], a[1] + lift[1]);
      c.closePath();
    }, 0.014, face);
  }
  const edge = (color: string, width: number, dx: number, dy: number) => pen.stroke(color, width, (c) => {
    for (const [x, y] of path) c.lineTo(x + dx, y + dy);
  });
  edge(shade(look, wood, 0.62), 0.05, 0, 0);
  edge(shade(look, wood, 0.62), 0.11, lift[0], lift[1]);
  edge(light(look, wood, 0.5), 0.06, lift[0], lift[1]);
}

// ── What lies between the instruments, in a field about one unit wide and high ─────────

interface Bench extends Timber {
  hues: string[];
  roll: number;
}

const potShadow = (pen: Pen, x: number, y: number, r: number) => pen.disc(withAlpha(pen.look.ink, pen.look.night ? 0.34 : 0.18), x + r * 0.16, y + r * 0.2, r);

/** A scroll that lies on its side; the spiral is cut in steps */
function drawScroll(pen: Pen, wood: string) {
  const { look } = pen;
  const cut = shade(look, wood, 0.55);
  pen.form(wood, (c) => {
    c.moveTo(-0.62, 0.42);
    c.lineTo(-0.66, 0.2);
    c.bezierCurveTo(-0.4, 0.14, -0.1, 0.12, -0.02, -0.1);
    c.bezierCurveTo(0.02, -0.38, 0.5, -0.42, 0.56, -0.04);
    c.bezierCurveTo(0.58, 0.26, 0.3, 0.36, 0.12, 0.34);
    c.bezierCurveTo(-0.1, 0.36, -0.36, 0.42, -0.62, 0.42);
    c.closePath();
  });
  pen.curve(cut, 0.014, [[-0.62, 0.27], [-0.3, 0.22], [-0.04, 0.12], [0.06, -0.08]]);
  for (const x of [-0.5, -0.36, -0.22, -0.09]) pen.ball(shade(look, wood, 0.72), x, 0.32 - x * 0.02 - 0.04, 0.024);
  const spiral = (color: string, width: number, by: number) => pen.stroke(color, width, (c) => {
    for (let i = 0; i <= 64; i++) {
      const t = i / 64;
      c.lineTo(...on(0.035 + 0.27 * t ** 1.3, 0.6 - (1 - t) * TAU * 2.35 + 1.5, 0.27 + by - t * 0.02, -0.02 + by));
    }
  });
  spiral(cut, 0.034, 0);
  spiral(light(look, wood, 0.5), 0.016, -0.013);
  pen.ball(light(look, wood, 0.3), 0.27, -0.02, 0.05);
}

/** A bridge that lies flat, with its little heart */
function drawBridge(pen: Pen, wood: string) {
  const { look } = pen;
  const hole = shade(look, wood, 0.72);
  pen.form(wood, (c) => {
    c.moveTo(-0.46, -0.16);
    c.quadraticCurveTo(0, -0.46, 0.46, -0.16);
    c.bezierCurveTo(0.42, -0.04, 0.3, -0.06, 0.34, 0.06);
    c.bezierCurveTo(0.38, 0.16, 0.5, 0.14, 0.5, 0.3);
    c.lineTo(0.2, 0.3);
    c.quadraticCurveTo(0.16, 0.16, 0, 0.16);
    c.quadraticCurveTo(-0.16, 0.16, -0.2, 0.3);
    c.lineTo(-0.5, 0.3);
    c.bezierCurveTo(-0.5, 0.14, -0.38, 0.16, -0.34, 0.06);
    c.bezierCurveTo(-0.3, -0.06, -0.42, -0.04, -0.46, -0.16);
  });
  pen.form(hole, (c) => {
    c.moveTo(0, 0.07);
    c.bezierCurveTo(-0.16, -0.05, -0.07, -0.16, 0, -0.09);
    c.bezierCurveTo(0.07, -0.16, 0.16, -0.05, 0, 0.07);
  }, 0);
  for (const s of [-1, 1]) {
    pen.disc(hole, s * 0.23, -0.02, 0.05, 0.075);
    pen.line(hole, 0.03, [s * 0.23, 0.02], [s * 0.2, 0.14]);
  }
}

/** A gouge or a brush: the blade points to -y */
function drawGouge(pen: Pen, handle: string, wide: number) {
  const { look } = pen;
  const steel = steelOf(look);
  pen.form(steel, (c) => {
    c.moveTo(-wide, -0.5);
    c.quadraticCurveTo(0, -0.56, wide, -0.5);
    c.lineTo(wide * 0.8, -0.3);
    c.lineTo(0.025, -0.05);
    c.lineTo(-0.025, -0.05);
    c.lineTo(-wide * 0.8, -0.3);
    c.closePath();
  });
  pen.line(light(look, steel, 0.8), 0.014, [-wide * 0.4, -0.48], [-wide * 0.35, -0.3]);
  pen.limb(handle, [[0, -0.02], [0, 0.12], [0, 0.34], [0, 0.46]], [0.05, 0.068, 0.056, 0.066]);
  pen.box(look.night ? light(look, steel, 0.2) : steel, -0.05, -0.05, 0.1, 0.05, 0.01);
  pen.line(light(look, handle, 0.45), 0.018, [-0.025, 0.08], [-0.022, 0.38]);
}

/** An open pot of varnish with runs down its side */
function drawPot(pen: Pen, color: string, steel: string, brush: string | undefined, turn: number) {
  const { look } = pen;
  potShadow(pen, 0, 0, 1);
  pen.ball(steel, 0, 0, 1);
  pen.stroke(light(look, steel, 0.6), 0.07, (c) => c.arc(0, 0, 0.92, Math.PI * 0.9, Math.PI * 1.6));
  pen.ball(deep(look, color, 0.4), 0, 0, 0.82);
  pen.disc(color, 0.05, 0.06, 0.75);
  pen.arc(light(look, color, 0.6), 0.09, 0, 0, 0.5, Math.PI * 1.05, Math.PI * 1.5);
  pen.limb(color, [on(0.76, turn), on(1.06, turn)], [0.2, 0.15], 0);
  pen.disc(color, ...on(1.36, turn + 0.1), 0.14, 0.12);
  if (brush) {
    pen.limb(steelOf(look), [on(0.5, turn + 2.4), on(0.95, turn + 2.5)], [0.17, 0.15]);
    pen.limb(brush, [on(0.95, turn + 2.5), on(1.9, turn + 2.62)], [0.13, 0.07]);
  }
}

function drawStringCoil(pen: Pen, color: string, tie: string) {
  for (let i = 0; i < 7; i++) pen.stroke(i % 2 ? color : light(pen.look, color, 0.5), 0.045, (c) => c.ellipse(Math.sin(i * 2) * 0.09, Math.cos(i * 1.7) * 0.09, 0.78, 0.7, i * 0.5, 0, TAU));
  pen.limb(tie, [[-0.12, 0.62], [0.12, 0.9]], [0.12, 0.12]);
  pen.curve(color, 0.045, [[0.6, 0.4], [0.95, 0.7], [1.2, 0.3], [1.4, 0.5]]);
}

const BLOCKS: readonly ((pen: Pen, bench: Bench) => void)[] = [
  // Three pots of varnish and trial strips
  (pen, { varnish, hues, raw }) => {
    const { look } = pen;
    const steel = steelOf(look);
    pen.at(0.2, 0.26, 1, (strip) => {
      strip.box(raw, -0.09, -0.24, 0.18, 0.5, 0.01);
      [varnish, hues[0], deep(look, varnish, 0.4), hues[1]].forEach((color, i) => strip.flat(color, -0.07, -0.21 + i * 0.115, 0.14, 0.09, 0.02));
    }, 0.5);
    pen.at(-0.2, -0.2, 0.2, (pot) => drawPot(pot, varnish, steel, hues[1], 0.6), 0, false, 0.06);
    pen.at(0.2, -0.16, 0.15, (pot) => drawPot(pot, hues[0], hues[1], undefined, 1.9), 0, false, 0.08);
    pen.at(-0.14, 0.22, 0.16, (pot) => drawPot(pot, hues[2], steel, raw, 2.7), 0, false, 0.08);
  },
  // The scroll takes shape
  (pen, { raw, varnish, roll }) => {
    pen.at(0.02, 0.04, 1, (one) => one.form(withAlpha(pen.look.ink, 0.17), (c) => c.ellipse(0.05, 0.16, 0.6, 0.2, -0.2, 0, TAU), 0));
    pen.at(-0.02, 0, 0.74, (one) => drawScroll(one, roll < 0.55 ? raw : varnish), -0.18, false, 0.02);
    pen.at(0.33, 0.3, 0.55, (one) => drawGouge(one, varnish, 0.06), -0.8, false, 0.024);
    for (let i = 0; i < 5; i++) pen.at(0.02 + i * 0.07, 0.32 + ((i * 37) % 5) * 0.03, 0.035, (one) => drawShaving(one, raw, 1.3, 0, 0.7, i * 0.23), 0, false, 0.05);
  },
  // Bridges cut out of maple
  (pen, { raw, varnish, hues }) => {
    pen.box(hues[0], -0.44, -0.42, 0.88, 0.84, 0.03);
    pen.stroke(light(pen.look, hues[0], 0.6), 0.01, (c) => c.roundRect(-0.4, -0.38, 0.8, 0.76, 0.02));
    [[-0.2, -0.22, 0.05], [0.2, -0.17, -0.12], [-0.17, 0.12, -0.08], [0.21, 0.16, 0.12]].forEach(([x, y, turn], i) => {
      pen.at(x + 0.012, y + 0.018, 0.37, (one) => one.form(withAlpha(pen.look.ink, 0.22), (c) => c.roundRect(-0.46, -0.28, 0.92, 0.56, 0.1), 0), turn);
      pen.at(x, y, 0.37, (one) => drawBridge(one, i === 2 ? varnish : raw), turn, false, 0.03);
    });
    pen.at(0.02, 0.37, 0.5, (one) => drawGouge(one, varnish, 0.035), 1.45, false, 0.024);
  },
  // A roll of gouges
  (pen, { varnish, hues, raw }) => {
    const cloth = hues[1];
    pen.box(cloth, -0.46, -0.2, 0.92, 0.6, 0.04);
    pen.at(0, 0, 1, (one) => {
      for (let i = 0; i < 5; i++) one.at(-0.35 + i * 0.175, 0.0 - (i % 2) * 0.03, 0.84, (tool) => drawGouge(tool, [varnish, hues[2], raw, hues[0], varnish][i], [0.05, 0.075, 0.04, 0.09, 0.03][i]), Math.PI + (i - 2) * 0.03, false, 0.018);
    });
    pen.box(deep(pen.look, cloth, 0.18), -0.46, 0.12, 0.92, 0.28, 0.03);
    for (let i = 0; i < 4; i++) pen.line(light(pen.look, cloth, 0.5), 0.008, [-0.26 + i * 0.175, 0.13], [-0.26 + i * 0.175, 0.39]);
  },
  // Little brass planes and a cup of tea
  (pen, { varnish, hues, raw }) => {
    const { look } = pen;
    const brass = near(look, 44, 0.66);
    pen.at(-0.22, -0.18, 1, (one) => {
      potShadow(one, 0, 0, 0.17);
      one.form(brass, (c) => c.ellipse(0, 0, 0.13, 0.2, 0, 0, TAU));
      one.disc(light(look, brass, 0.4), -0.02, -0.02, 0.09, 0.15);
      one.box(deep(look, brass, 0.6), -0.07, -0.03, 0.14, 0.05, 0.01);
      one.box(steelOf(look), -0.05, 0.0, 0.1, 0.14, 0.01);
      one.ball(varnish, 0, 0.02, 0.05);
    }, 0.4);
    pen.at(-0.05, 0.24, 0.7, (one) => {
      potShadow(one, 0, 0, 0.17);
      one.form(brass, (c) => c.ellipse(0, 0, 0.13, 0.2, 0, 0, TAU));
      one.box(steelOf(look), -0.05, 0.0, 0.1, 0.14, 0.01);
      one.ball(hues[2], 0, 0.02, 0.05);
    }, -0.7);
    pen.at(0.24, 0.02, 0.2, (cup) => {
      potShadow(cup, 0, 0, 1.15);
      cup.ball(light(look, hues[0], 0.6), 0, 0, 1.15);
      cup.stroke(hues[0], 0.08, (c) => c.arc(0, 0, 0.98, 0, TAU));
      cup.limb(hues[0], [[0.6, -0.1], [1.05, -0.16], [1.05, 0.2], [0.6, 0.14]], [0.09, 0.09, 0.09, 0.09]);
      cup.ball(hues[0], 0, 0, 0.72);
      cup.ball(near(look, 24, 0.36), 0, 0, 0.58);
      cup.arc(withAlpha(look.pale, 0.7), 0.06, 0, 0, 0.4, 3.4, 4.6);
    }, 0, false, 0.05);
    pen.at(-0.33, 0.34, 0.09, (one) => drawShaving(one, raw, 2.2, 0.8, 0.6, 0.3), 0, false, 0.03);
  },
];

/** A cello case, open, with somebody asleep on the velvet */
function drawCase(pen: Pen, { hues, bench, phase }: Bench) {
  const { look } = pen;
  const shell = distinct(bench, [deep(look, hues[0], 0.25), look.ink], 70);
  const velvet = distinct(shell, [light(look, hues[1], 0.15), hues[2], look.pale], 90);
  const trace = (grow: number) => (c: Ctx) => {
    const g = grow;
    c.moveTo(-0.08 - g, -1.02);
    c.bezierCurveTo(-0.1 - g, -1.2 - g, 0.1 + g, -1.2 - g, 0.08 + g, -1.02);
    c.lineTo(0.09 + g, -0.62);
    c.bezierCurveTo(0.12 + g, -0.5 - g * 0.6, 0.27 + g, -0.5, 0.27 + g, -0.3);
    c.bezierCurveTo(0.27 + g, -0.16, 0.2 + g, -0.1, 0.22 + g, 0);
    c.bezierCurveTo(0.24 + g, 0.1, 0.34 + g, 0.14, 0.34 + g, 0.3);
    c.bezierCurveTo(0.34 + g, 0.52 + g, 0.18, 0.58 + g, 0, 0.58 + g);
    c.bezierCurveTo(-0.18, 0.58 + g, -0.34 - g, 0.52 + g, -0.34 - g, 0.3);
    c.bezierCurveTo(-0.34 - g, 0.14, -0.24 - g, 0.1, -0.22 - g, 0);
    c.bezierCurveTo(-0.2 - g, -0.1, -0.27 - g, -0.16, -0.27 - g, -0.3);
    c.bezierCurveTo(-0.27 - g, -0.5, -0.12 - g, -0.5 - g * 0.6, -0.09 - g, -0.62);
    c.closePath();
  };
  for (const y of [-0.7, -0.28, 0.32]) pen.box(steelOf(look), y === -0.7 ? 0.1 : y < 0 ? 0.29 : 0.36, y - 0.05, 0.06, 0.1, 0.015);
  pen.form(shell, trace(0.05));
  pen.stroke(light(look, shell, 0.35), 0.012, trace(0.032));
  pen.form(velvet, trace(-0.004));
  pen.clip(trace(-0.004), () => {
    pen.stroke(deep(look, velvet, 0.28), 0.09, trace(-0.004));
    // Buttoned velvet
    for (let row = -9; row <= 5; row++) for (let i = -3; i <= 3; i++) {
      const [x, y] = [(i + (row & 1) * 0.5) * 0.12, row * 0.115 + 0.03];
      pen.line(deep(look, velvet, 0.18), 0.007, [x - 0.06, y - 0.1155], [x, y], [x + 0.06, y - 0.1155]);
      pen.disc(deep(look, velvet, 0.4), x, y, 0.011);
    }
  });
  pen.box(shell, -0.1, -0.78, 0.2, 0.07, 0.02);
  const fur = distinct(velvet, [near(look, 28, 0.62), look.pale, look.ink], 90);
  const patch = distinct(fur, [deep(look, fur, 0.42), light(look, fur, 0.6)], 50);
  pen.at(0, 0.27, 0.27, (cat) => drawSleepingCat(cat, fur, patch), phase * 5, false, 0.03);
}

/** Rolled up, seen from above, one unit in radius */
function drawSleepingCat(pen: Pen, fur: string, patch: string) {
  const { look } = pen;
  potShadow(pen, 0, 0, 0.96);
  pen.blob(fur, [[-0.9, 0.1], [-0.78, -0.5], [-0.25, -0.86], [0.4, -0.8], [0.86, -0.35], [0.9, 0.25], [0.5, 0.76], [-0.1, 0.88], [-0.66, 0.66]]);
  for (let i = 0; i < 7; i++) {
    const turn = -2.7 + i * 0.52;
    pen.limb(patch, [on(0.86, turn), on(0.52, turn + 0.12)], [0.075, 0.02], 0);
  }
  pen.arc(deep(look, fur, 0.4), 0.035, 0.05, 0, 0.42, -2.6, 0.7);
  // The tail comes around to the nose
  pen.limb(fur, [[0.78, 0.1], [0.74, 0.58], [0.3, 0.86], [-0.2, 0.82], [-0.5, 0.62]], [0.17, 0.17, 0.16, 0.15, 0.1]);
  for (const [x, y, turn] of [[0.74, 0.44, 0.3], [0.44, 0.76, 1.1], [0.02, 0.86, 1.6]]) pen.limb(patch, [on(0.14, turn, x, y), on(-0.14, turn, x, y)], [0.05, 0.05], 0);
  pen.at(-0.36, 0.28, 1, (head) => {
    for (const s of [-1, 1]) {
      head.poly(fur, [[s * 0.36, -0.1], [s * 0.34, -0.52], [s * 0.05, -0.32]]);
      head.facet(near(look, 8, 0.66), [s * 0.29, -0.2], [s * 0.29, -0.41], [s * 0.13, -0.3]);
    }
    head.ball(fur, 0, 0, 0.38, 0.33);
    head.facet(patch, [-0.1, -0.32], [0.1, -0.32], [0, -0.1]);
    for (const s of [-1, 1]) {
      head.arc(look.ink, 0.035, s * 0.16, -0.02, 0.075, 0.15 * Math.PI, 0.85 * Math.PI);
      head.line(look.ink, 0.016, [s * 0.2, 0.12], [s * 0.48, 0.08]);
      head.line(look.ink, 0.016, [s * 0.2, 0.17], [s * 0.46, 0.2]);
    }
    head.disc(near(look, 8, 0.6), 0, 0.1, 0.05, 0.035);
    head.stroke(look.ink, 0.022, (c) => {
      c.arc(-0.045, 0.145, 0.045, 0, Math.PI);
      c.moveTo(0.09, 0.145);
      c.arc(0.045, 0.145, 0.045, 0, Math.PI);
    });
  }, -0.35);
}

/** A mouse with a bow, from above; its nose points along -y, towards the strings at y = -0.5 */
function drawMouse(pen: Pen, fur: string, stick: string, coat: string) {
  const { look } = pen;
  potShadow(pen, 0, 0.1, 0.42);
  pen.curve(deep(look, fur, 0.2), 0.05, [[0, 0.5], [0.12, 0.85], [-0.14, 1.05], [0.02, 1.35]]);
  for (const s of [-1, 1]) pen.ball(near(look, 10, 0.72), s * 0.24, 0.44, 0.09, 0.14, s * -0.4);
  pen.blob(fur, [[0, -0.22], [0.26, -0.06], [0.36, 0.24], [0.22, 0.5], [0, 0.56], [-0.22, 0.5], [-0.36, 0.24], [-0.26, -0.06]]);
  pen.blob(coat, [[-0.27, -0.06], [0.27, -0.06], [0.34, 0.16], [0.24, 0.32], [-0.24, 0.32], [-0.34, 0.16]]);
  pen.line(deep(look, coat, 0.4), 0.025, [0, -0.02], [0, 0.32]);
  pen.limb(fur, [[-0.24, 0], [-0.36, -0.22], [-0.2, -0.46]], [0.08, 0.07, 0.05]);
  pen.limb(fur, [[0.24, 0], [0.4, -0.2], [0.3, -0.46]], [0.08, 0.07, 0.05]);
  // The bow lies across the strings
  pen.line(look.pale, 0.05, [-1.0, -0.48], [0.86, -0.58]);
  pen.limb(stick, [[-1.05, -0.56], [0, -0.72], [0.92, -0.64]], [0.03, 0.03, 0.035]);
  pen.box(look.ink, 0.6, -0.68, 0.16, 0.13, 0.03);
  pen.ball(near(look, 10, 0.72), 0.3, -0.5, 0.06);
  for (const s of [-1, 1]) {
    pen.ball(fur, s * 0.24, -0.2, 0.2);
    pen.disc(near(look, 10, 0.72), s * 0.24, -0.2, 0.125);
  }
  pen.blob(fur, [[0, -0.56], [0.13, -0.38], [0.18, -0.2], [0, -0.06], [-0.18, -0.2], [-0.13, -0.38]]);
  pen.disc(near(look, 8, 0.6), 0, -0.55, 0.045);
  for (const s of [-1, 1]) pen.disc(look.ink, s * 0.085, -0.36, 0.03);
}

/** Small things that fit beside a neck, about one unit long */
const LITTLE: readonly ((pen: Pen, bench: Bench) => void)[] = [
  (pen, { raw, phase }) => pen.at(0, 0, 0.42, (one) => drawShaving(one, raw, 2.6, 1.3, 0.75, phase), 0, false, 0.04),
  (pen, { dark, hues }) => {
    for (const [i, x] of [-0.36, -0.12, 0.12, 0.36].entries()) pen.at(x, (i % 2) * 0.08, 1, (peg) => {
      peg.limb(dark, [[0, -0.1], [0, 0.42]], [0.045, 0.026]);
      peg.ball(dark, 0, -0.24, 0.1, 0.15);
      peg.disc(light(pen.look, dark, 0.4), -0.03, -0.28, 0.03, 0.06);
      peg.ball(hues[1], 0, -0.41, 0.03);
    }, (i - 1.5) * 0.1);
  },
  (pen, { hues }) => pen.at(0, 0, 0.42, (one) => drawStringCoil(one, steelOf(pen.look), hues[0]), 0, false, 0.05),
  (pen, { raw, varnish }) => {
    pen.at(-0.16, 0.02, 0.75, (one) => drawBridge(one, raw), 0.3, false, 0.03);
    pen.at(0.32, 0.12, 0.7, (one) => drawGouge(one, varnish, 0.07), 0.2, false, 0.03);
  },
  (pen, { raw, varnish, phase }) => {
    pen.at(-0.14, 0.08, 0.32, (one) => drawShaving(one, raw, 2, 1.2, 0.8, phase), 0, false, 0.045);
    pen.at(0.32, -0.2, 0.2, (one) => drawShaving(one, light(pen.look, varnish, 0.45), 2.2, 0.9, 0.7, phase + 0.4), 0, false, 0.06);
  },
  (pen, { hues }) => {
    // A pair of compasses and a pencil
    const { look } = pen;
    pen.limb(steelOf(look), [[0, -0.44], [-0.24, 0.42]], [0.04, 0.012]);
    pen.limb(steelOf(look), [[0, -0.44], [0.22, 0.4]], [0.04, 0.012]);
    pen.arc(hues[1], 0.03, 0, -0.44, 0.4, Math.PI * 0.41, Math.PI * 0.6);
    pen.ball(hues[1], 0, -0.44, 0.08);
    pen.at(0.42, 0, 1, (one) => {
      one.poly(hues[0], [[-0.05, -0.42], [0.05, -0.42], [0.05, 0.3], [-0.05, 0.3]]);
      one.poly(light(look, hues[0], 0.75), [[-0.05, 0.3], [0.05, 0.3], [0, 0.45]]);
      one.facet(look.ink, [-0.017, 0.4], [0.017, 0.4], [0, 0.45]);
    }, 0.25);
  },
];

// scheme-mode: semantic — bg for the bench, foregrounds for woods, varnish and tools
export const violinMakerBench: PatternGenerator = {
  name: 'violin-maker-bench',
  displayName: "Violin Maker's Bench",
  description:
    'A luthier workbench from above with violins, violas and cellos in all stages: plank with pencil circles, bent ribs, open body, spool clamps, white wood, wet varnish, strings. Curly shavings, scrolls, bridges, a cat in a cello case, a mouse with a bow.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const bodySize = getParam(options, paramDefs, 'bodySize');
    const stage = getParam(options, paramDefs, 'stage');
    const benchLife = getParam(options, paramDefs, 'benchLife');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstStage, firstBlock, benchRoll, firstLittle] = rolls(forkRand(rand), 6);
    const slotAt = forkPlaces(rand);
    const sideAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const shadow = withAlpha(ink, look.night ? 0.36 : 0.2);

    // The bench: long boards with their grain
    const hue = look.single ? ink : lerpColor(pick(colors, benchRoll), near(look, 30, 0.6), 0.45);
    const bench = look.night ? toned(look, lerpColor(bg, hue, 0.24), 0.17) : lerpColor(bg, hue, look.single ? 0.16 : 0.4);
    pen.flat(bench, -halfX, -halfY, halfX * 2, halfY * 2);
    const board = 0.235;
    for (let i = Math.floor(-halfY / board) - 1; i * board < halfY; i++) {
      const top = i * board + (slideY - 0.5) * board;
      pen.flat(lerpColor(bench, look.night ? pale : ink, 0.02 + wrap(i, 3) * 0.025), -halfX, top, halfX * 2, board);
      pen.line(withAlpha(ink, look.night ? 0.5 : 0.28), 0.0035, [-halfX, top], [halfX, top]);
      for (let k = 0; k < 4; k++) {
        const y = top + board * (0.18 + k * 0.21);
        pen.stroke(withAlpha(look.night ? pale : ink, 0.09), 0.0025, (c) => {
          for (let x = Math.floor(-halfX / 0.2) - 1; x * 0.2 < halfX + 0.2; x++) c.lineTo(x * 0.2, y + Math.sin(x * 1.3 + i * 2.1 + k) * 0.012);
        });
      }
    }

    const raw = light(look, look.single ? look.brights[0] : near(look, 38, 0.8), look.single ? 0.72 : 0.42);
    const across = 0.345 * bodySize;
    const shift = (slideX - 0.5) * across;
    const items: { col: number; slot: number; x: number; y: number; kind: number }[] = [];
    // Every column is an endless row of slots; a cello, a violin, a viola, and shorter things between them
    const LONG = [0.9, 0.34, 0.62, 0.68, 0.34, 0.62];
    for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + across; col++) {
      const place = (slot: number) => {
        const kind = wrap(slot + col * 2 + Math.floor(firstLittle * 61), LONG.length);
        return { kind, long: LONG[kind] * bodySize };
      };
      const start = (slotAt(col, 977)() - 0.5) * 0.9 * bodySize;
      for (let slot = 0, y = start; y < halfY + 0.6; slot++) {
        const { kind, long } = place(slot);
        items.push({ col, slot, x: col * across + shift, y: y + long / 2, kind });
        y += long;
      }
      for (let slot = -1, y = start; y > -halfY - 0.6; slot--) {
        const { kind, long } = place(slot);
        y -= long;
        items.push({ col, slot, x: col * across + shift, y: y + long / 2, kind });
      }
    }

    // How often each stage turns up, from the plank to the strings
    const SHARES = [0.6, 0.9, 0.9, 0.8, 0.8, 1.1, 1, 2].map((share, i) => share * Math.exp((stage - 0.55) * (i - 3.5) * 1.1));
    const sum = (count: number) => SHARES.slice(0, count).reduce((a, b) => a + b, 0);
    const total = sum(SHARES.length);

    // Chips and dust
    const grid = 0.13;
    for (let i = Math.floor(-halfX / grid) - 1; i * grid < halfX; i++) for (let j = Math.floor(-halfY / grid) - 1; j * grid < halfY; j++) {
      const [there, a, b, turn, size] = rolls(sideAt(i, j, 9), 5);
      if (there > benchLife * 0.9) continue;
      const [px, py] = [(i + a) * grid, (j + b) * grid];
      if (size < 0.72) pen.at(px, py, 0.02 + size * 0.02, (one) => one.curve(size < 0.2 ? raw : shade(look, raw, 0.16), 0.24, [[-0.7, 0.3], [-0.2, -0.5], [0.4, -0.3], [0.5, 0.3], [0.1, 0.3]]), turn * TAU);
      else pen.at(px, py, 0.02, (one) => one.poly(raw, [[-0.6, -0.3], [0.5, -0.5], [0.7, 0.2], [-0.3, 0.5]], 0.12), turn * TAU);
    }

    for (const { col, slot, x, y, kind } of items) {
      const [stageRoll, varnishRoll, tilt, side, phase, extra, h1, h2, h3, levelRoll] = rolls(slotAt(col, slot), 10);
      const serial = slot * 2 + col * 5;
      // Low-discrepancy steps, so neighbours are never in the same stage
      const even = (slot * 0.618034 + col * 0.414214 + firstStage + stageRoll * 0.2 + 1000) % 1;
      const step = Math.max(0, SHARES.findIndex((_, i) => even * total < sum(i + 1)));
      const amber = near(look, 38, 0.6 + levelRoll * 0.1);
      const tone = varnishRoll < 0.34 ? near(look, 10, 0.44 + levelRoll * 0.14) : varnishRoll < 0.64 ? lerpColor(amber, near(look, 10, 0.36), 0.25 + levelRoll * 0.4) : varnishRoll < 0.74 ? amber : toned(look, pick(colors, varnishRoll * 3.8 - 2.8), 0.44 + levelRoll * 0.12);
      const varnish = distinct(bench, [look.single ? toned(look, look.brights[0], 0.3 + levelRoll * 0.2) : tone, near(look, 12, 0.4), ink, pale], 60);
      const hues = [h1, h2, h3].map((h) => distinct(bench, [pick(colors, h), ...colors, pale], 75));
      if (hues[1] === hues[0]) hues[1] = distinct(hues[0], [colors[1 % colors.length], ...colors, pale], 80);
      const bits: Bench = { raw, varnish, dark: distinct(varnish, [lerpColor(ink, varnish, 0.08), pale], 50), accent: distinct(raw, [hues[0], hues[1], ink], 110), bench, phase, shadow, hues, roll: extra };
      const flip = wrap(col, 2) === 1;

      if (kind === 1 || kind === 4) {
        const block = wrap(serial * 3 + Math.floor(firstBlock * 40) + (kind === 4 ? 2 : 0), BLOCKS.length);
        pen.at(x + (side - 0.5) * 0.03, y, 0.335 * bodySize, (field) => BLOCKS[block](field, bits), (tilt - 0.5) * 0.3, side < 0.5, 0.012);
        continue;
      }
      const body = (kind === 0 ? 0.52 : kind === 3 ? 0.385 : 0.35) * bodySize;
      const lean = (tilt - 0.5) * (kind === 0 ? 0.12 : 0.26) + (flip ? Math.PI : 0);
      const along = body * 0.315;
      const [cx, cy] = [x + (side - 0.5) * (kind === 0 ? 0.01 : 0.05) + Math.sin(lean) * -along, y + Math.cos(lean) * along];

      // Small things and shavings beside the neck
      for (const s of [-1, 1]) {
        const [there, which, turn, size, mood] = rolls(sideAt(col, slot, s), 5);
        const off = kind === 0 ? 0.13 : 0.12;
        const [lx, ly] = [s * off * bodySize, -body * (0.86 + there * 0.08)];
        const px = cx + lx * Math.cos(lean) - ly * Math.sin(lean);
        const py = cy + lx * Math.sin(lean) + ly * Math.cos(lean);
        const little = which < 0.35 ? (s > 0 ? 0 : 4) : wrap(serial + s + Math.floor(firstLittle * 12), LITTLE.length);
        if (there > benchLife * 1.05) continue;
        pen.at(px, py, (0.135 + size * 0.04) * bodySize * (kind === 0 ? 1.15 : 1), (one) => LITTLE[little](one, { ...bits, phase: mood }), turn * TAU, false, 0.03);
      }

      const asleep = kind === 0 && wrap(slot + col, 2) === 0 && extra < benchLife * 1.1;
      const draw = asleep ? (one: Pen) => drawCase(one, bits) : (one: Pen) => STAGES[step](one, bits);
      // The shadow of body and neck on the bench
      pen.at(cx + 0.014, cy + 0.018, body, (one) => {
        if (asleep) return one.form(shadow, (c) => {
          c.roundRect(-0.39, 0.0, 0.78, 0.64, 0.3);
          c.roundRect(-0.32, -0.55, 0.64, 0.5, 0.24);
        }, 0);
        if (step === 0) return one.flat(shadow, -0.36, -0.66, 0.72, 1.24);
        one.form(shadow, traceBody, 0);
        if (step > 1) one.limb(shadow, [[0, -1.12], [0, -0.5]], [0.05, 0.05], 0);
      }, lean);
      pen.at(cx, cy, body, draw, lean, false, 0.0085);

      // Who tests the sound?
      if (!asleep && step === STAGES.length - 1 && extra < benchLife * 0.6) {
        const [mx, my] = [0.24, 0.17];
        pen.at(cx, cy, body, (one) => {
          one.at(mx, my, 0.24, (mouse) => drawMouse(mouse, distinct(varnish, [lerpColor(pale, ink, 0.4), pale], 60), hues[1], hues[0]), -1.25, false, 0.035);
          for (let i = 0; i < 3; i++) one.arc(distinct(bench, [hues[2], pale], 80), 0.012, 0, 0.02, 0.37 + i * 0.05, Math.PI * 1.1 - 0.35, Math.PI * 1.1 + 0.15);
        }, lean, false, 0.0085);
      }
    }
    ctx.restore();
  },
};
