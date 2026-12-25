import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'armourSize', label: 'Armour Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lacing', label: 'Lacing', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'crests', label: 'Crests', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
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
  return candidates.find((color) => distance(color) >= far) ?? (candidates.length ? contrastingColor(base, candidates) : base);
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
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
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

// ── Laced plates ─────────

interface Lace {
  /** How the cords run: 0 close, 1 spaced pairs, 2 colour steps, 3 slanted corner, 4 blocks, 5 arrow, 6 rows, 7 checks */
  style: number;
  cords: readonly [string, string, string];
  lacquer: string;
  metal: string;
  /** Cords next to each other, for a plate one unit wide */
  close: number;
}
interface Plate {
  tl: Dot;
  tr: Dot;
  bl: Dot;
  br: Dot;
  /** How far the rows sag in the middle */
  bulge: number;
  /** Bends away from us at both sides, like a barrel */
  round?: boolean;
}

function cordOf({ style, cords }: Lace, col: number, row: number, cols: number, rows: number): string | undefined {
  const [main, second, third] = cords;
  const mid = (cols - 1) / 2;
  if (style === 0) return row === rows - 1 ? second : row === 0 ? third : main;
  if (style === 1) return col % 3 === 2 ? undefined : row === rows - 1 ? second : main;
  if (style === 2) return lerpColor(main, second, row / Math.max(1, rows - 1));
  if (style === 3) return col + row * (cols / rows) * 0.8 > cols * 1.12 ? second : col + row * (cols / rows) * 0.8 > cols * 0.98 ? third : main;
  if (style === 4) return (Math.floor(col / 3) + row) % 2 ? second : main;
  if (style === 5) return Math.abs(Math.abs(col - mid) - (rows - row) * (cols / rows) * 0.42) < 1.3 ? second : Math.abs(col - mid) < (rows - row) * (cols / rows) * 0.42 ? third : main;
  if (style === 6) return cords[row % 3];
  return (col + row) % 2 ? second : main;
}

function drawPlate(pen: Pen, { tl, tr, bl, br, bulge, round }: Plate, rows: number, lace: Lace) {
  const { ctx, look } = pen;
  const bend = (u: number) => (round ? 0.5 + Math.sin((u - 0.5) * 2.5) / (2 * Math.sin(1.25)) : u);
  const at = (u: number, v: number): Dot => {
    const t = bend(u);
    return [mix(mix(tl[0], tr[0], t), mix(bl[0], br[0], t), v), mix(mix(tl[1], tr[1], t), mix(bl[1], br[1], t), v) + bulge * 4 * t * (1 - t)];
  };
  const outline = (v0: number, v1: number) => (c: Ctx) => {
    for (let i = 0; i <= 8; i++) c.lineTo(...at(i / 8, v0));
    for (let i = 8; i >= 0; i--) c.lineTo(...at(i / 8, v1));
    c.closePath();
  };
  pen.form(lace.lacquer, outline(0, 1));
  const wide = Math.hypot(br[0] - bl[0], br[1] - bl[1]);
  const cols = Math.max(4, Math.round(wide * lace.close));
  const shine = light(look, lace.lacquer, 0.42);
  const strands = new Map<string, Dot[][]>();
  for (let row = 0; row < rows; row++) {
    const [v0, v1] = [row / rows, (row + 1) / rows];
    const [from, to] = [mix(v0, v1, 0.04), mix(v0, v1, 0.7)];
    for (let col = 0; col < cols; col++) {
      const color = cordOf(lace, col, row, cols, rows);
      if (!color) continue;
      const [u0, u1] = [(col + 0.12) / cols, (col + 0.88) / cols];
      const list = strands.get(color) ?? [];
      list.push([at(u0, from), at(u1, from), at(u1, to), at((u0 + u1) / 2, to + 0.06 / rows), at(u0, to)]);
      strands.set(color, list);
    }
  }
  for (const [color, list] of strands) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const points of list) {
      points.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p)));
      ctx.closePath();
    }
    ctx.fill();
  }
  if (lace.style === 1) pen.stroke(lace.cords[1], 0.011, (c) => {
    // Spaced pairs are crossed at the lower edge
    for (let row = 0; row < rows; row++) for (let col = 0; col + 1 < cols; col += 3) {
      const [v0, v1] = [(row + 0.68) / rows, (row + 0.9) / rows];
      c.moveTo(...at((col + 0.3) / cols, v0));
      c.lineTo(...at((col + 1.7) / cols, v1));
      c.moveTo(...at((col + 1.7) / cols, v0));
      c.lineTo(...at((col + 0.3) / cols, v1));
    }
  });
  // Every row throws a thin shadow, and its lacquer edge shines.
  pen.stroke(deep(look, lace.lacquer, 0.75), 0.009, (c) => {
    for (let row = 1; row < rows; row++) for (let i = 0; i <= 8; i++) c[i ? 'lineTo' : 'moveTo'](...at(i / 8, row / rows));
  });
  pen.stroke(shine, 0.0085, (c) => {
    for (let row = 0; row < rows; row++) {
      c.moveTo(...at(0.14, (row + 0.87) / rows));
      c.lineTo(...at(0.38, (row + 0.87) / rows));
      c.moveTo(...at(0.45, (row + 0.87) / rows));
      c.lineTo(...at(0.5, (row + 0.87) / rows));
    }
  });
}

// ── Crests, one unit wide, standing on (0, 0) ─────────

type Crest = (pen: Pen, metal: string, other: string) => void;
const both = (pen: Pen, draw: (half: Pen) => void) => {
  draw(pen);
  pen.at(0, 0, 1, draw, 0, true);
};
const CRESTS: readonly Crest[] = [
  // A moon lying on its back
  (pen, metal) => {
    pen.form(metal, (c) => {
      c.moveTo(-0.56, -0.72);
      c.bezierCurveTo(-0.62, 0.12, 0.62, 0.12, 0.56, -0.72);
      c.bezierCurveTo(0.4, -0.08, -0.4, -0.08, -0.56, -0.72);
      c.closePath();
    });
    pen.curve(light(pen.look, metal, 0.6), 0.03, [[-0.47, -0.4], [-0.32, -0.16], [-0.1, -0.07]]);
  },
  // A stag beetle
  (pen, metal, other) => {
    both(pen, (half) => {
      for (const [y, dy] of [[-0.24, 0.1], [-0.36, -0.02], [-0.46, -0.16]]) half.line(half.look.ink, 0.035, [0.1, y], [0.34, y + dy * 0.4], [0.42, y + dy + 0.08]);
      half.limb(metal, [[0.07, -0.64], [0.3, -0.8], [0.26, -1.04], [0.1, -1.12]], [0.05, 0.055, 0.04, 0.012]);
      half.poly(metal, [[0.27, -0.88], [0.14, -0.9], [0.27, -0.97]]);
    });
    pen.ball(other, 0, -0.28, 0.2, 0.28);
    pen.line(deep(pen.look, other, 0.6), 0.022, [0, -0.5], [0, -0.02]);
    pen.ball(metal, 0, -0.55, 0.16, 0.1);
    pen.ball(other, 0, -0.67, 0.12, 0.085);
    pen.line(light(pen.look, other, 0.6), 0.025, [-0.1, -0.4], [-0.11, -0.24]);
  },
  // Antlers
  (pen, metal) => {
    both(pen, (half) => {
      half.limb(metal, [[0.05, 0], [0.24, -0.26], [0.36, -0.62], [0.28, -1.02]], [0.055, 0.05, 0.04, 0.012]);
      for (const [x, y, dx, dy] of [[0.22, -0.24, 0.32, -0.12], [0.33, -0.5, 0.28, -0.2], [0.355, -0.66, -0.17, -0.2]]) half.limb(metal, [[x, y], [x + dx * 0.6, y + dy * 0.4], [x + dx, y + dy]], [0.04, 0.034, 0.01]);
    });
    pen.ball(metal, 0, -0.04, 0.1, 0.08);
  },
  // A dragonfly
  (pen, metal, other) => {
    both(pen, (half) => {
      for (const [turn, long] of [[-0.42, 0.62], [0.02, 0.56]]) half.at(0.04, -0.52, 1, (wing) => {
        wing.ball(lerpColor(pen.look.pale, metal, 0.35), long / 2, 0, long / 2, 0.09);
        wing.line(deep(wing.look, metal, 0.3), 0.018, [0.02, 0], [long * 0.9, 0]);
      }, turn);
    });
    pen.limb(other, [[0, -0.5], [0, -0.2], [0, 0.04]], [0.06, 0.045, 0.03]);
    for (const y of [-0.34, -0.22, -0.1]) pen.line(metal, 0.028, [-0.04, y], [0.04, y]);
    for (const x of [-0.07, 0.07]) pen.ball(metal, x, -0.66, 0.085);
  },
  // Hare's ears
  (pen, metal, other) => both(pen, (half) => {
    half.limb(metal, [[0.1, 0.0], [0.18, -0.36], [0.26, -0.72], [0.4, -1.04]], [0.07, 0.12, 0.13, 0.02]);
    half.limb(other, [[0.13, -0.16], [0.19, -0.4], [0.26, -0.7], [0.36, -0.92]], [0.02, 0.055, 0.06, 0.01], 0);
  }),
  // The full moon between clouds
  (pen, metal, other) => {
    pen.ball(metal, 0, -0.52, 0.42);
    pen.disc(light(pen.look, metal, 0.35), -0.05, -0.57, 0.29);
    for (const [x, y] of [[-0.22, -0.2], [0.2, -0.36]]) pen.form(other, (c) => {
      c.moveTo(x - 0.34, y);
      c.bezierCurveTo(x - 0.4, y - 0.16, x - 0.18, y - 0.2, x - 0.12, y - 0.1);
      c.bezierCurveTo(x - 0.06, y - 0.28, x + 0.18, y - 0.24, x + 0.16, y - 0.08);
      c.bezierCurveTo(x + 0.36, y - 0.16, x + 0.42, y + 0.02, x + 0.3, y);
      c.closePath();
    });
  },
  // A breaking wave
  (pen, metal, other) => {
    pen.form(other, (c) => {
      c.moveTo(-0.52, 0);
      c.bezierCurveTo(-0.5, -0.5, -0.2, -1.0, 0.34, -0.84);
      c.bezierCurveTo(0.6, -0.72, 0.5, -0.4, 0.3, -0.42);
      c.bezierCurveTo(0.42, -0.58, 0.2, -0.68, 0.08, -0.52);
      c.bezierCurveTo(-0.06, -0.3, 0.12, -0.06, 0.5, 0);
      c.closePath();
    });
    for (const k of [0, 1]) pen.curve(metal, 0.04, [[-0.38 + k * 0.13, -0.04], [-0.26 + k * 0.1, -0.42 + k * 0.04], [0.0 + k * 0.04, -0.7 + k * 0.08], [0.24 - k * 0.04, -0.73 + k * 0.06]]);
    for (const [x, y, r] of [[0.42, -0.94, 0.06], [0.58, -0.8, 0.045], [0.54, -1.02, 0.035]]) pen.ball(metal, x, y, r);
  },
  // Claws of a crab
  (pen, metal, other) => {
    both(pen, (half) => {
      half.limb(other, [[0.1, -0.1], [0.34, -0.18], [0.4, -0.46]], [0.05, 0.05, 0.055]);
      half.form(other, (c) => {
        c.moveTo(0.3, -0.5);
        c.bezierCurveTo(0.12, -0.74, 0.2, -1.0, 0.4, -1.08);
        c.quadraticCurveTo(0.32, -0.86, 0.42, -0.76);
        c.quadraticCurveTo(0.5, -0.88, 0.6, -0.92);
        c.bezierCurveTo(0.68, -0.68, 0.58, -0.5, 0.3, -0.5);
      });
      half.limb(other, [[0.12, -0.02], [0.4, 0.0], [0.52, -0.1]], [0.03, 0.03, 0.01]);
    });
    pen.ball(other, 0, -0.14, 0.24, 0.17);
    for (const x of [-0.08, 0.08]) {
      pen.line(pen.look.ink, 0.03, [x, -0.26], [x, -0.36]);
      pen.ball(metal, x, -0.4, 0.05);
    }
  },
  // A butterfly
  (pen, metal, other) => {
    both(pen, (half) => {
      half.form(other, (c) => {
        c.moveTo(0.02, -0.4);
        c.bezierCurveTo(0.16, -1.08, 0.78, -1.02, 0.52, -0.52);
        c.quadraticCurveTo(0.36, -0.34, 0.02, -0.38);
      });
      half.form(metal, (c) => {
        c.moveTo(0.02, -0.38);
        c.bezierCurveTo(0.44, -0.44, 0.54, -0.1, 0.32, -0.02);
        c.quadraticCurveTo(0.12, -0.02, 0.02, -0.3);
      });
      half.disc(metal, 0.4, -0.72, 0.09);
      half.disc(other, 0.28, -0.2, 0.05);
      half.curve(half.look.ink, 0.024, [[0.02, -0.56], [0.1, -0.78], [0.22, -0.86]]);
    });
    pen.limb(pen.look.ink, [[0, -0.6], [0, -0.3], [0, -0.08]], [0.035, 0.05, 0.02], 0);
  },
  // A fan of ginkgo leaves
  (pen, metal, other) => {
    for (const [i, turn] of [-0.75, 0.75, 0].entries()) pen.at(0, 0, 1, (leaf) => {
      leaf.form(i === 2 ? metal : other, (c) => {
        c.moveTo(-0.02, -0.12);
        c.quadraticCurveTo(-0.2, -0.5, -0.4, -0.62);
        c.bezierCurveTo(-0.34, -0.86, -0.12, -0.92, 0, -0.76);
        c.bezierCurveTo(0.12, -0.92, 0.34, -0.86, 0.4, -0.62);
        c.quadraticCurveTo(0.2, -0.5, 0.02, -0.12);
        c.lineTo(0.02, 0.02);
        c.lineTo(-0.02, 0.02);
        c.closePath();
      });
      for (const x of [-0.2, -0.07, 0.07, 0.2]) leaf.line(deep(leaf.look, i === 2 ? metal : other, 0.35), 0.018, [x * 0.2, -0.24], [x, -0.68]);
    }, turn);
  },
  // Flames
  (pen, metal, other) => {
    for (const [x, tall, wide, color] of [[-0.3, 0.7, 0.2, other], [0.3, 0.7, 0.2, other], [0, 1.02, 0.26, other], [0, 0.6, 0.14, metal]] as const) pen.form(color, (c) => {
      c.moveTo(x, 0);
      c.bezierCurveTo(x - wide * 1.4, -tall * 0.1, x - wide, -tall * 0.5, x - wide * 0.5, -tall * 0.62);
      c.quadraticCurveTo(x - wide * 0.2, -tall * 0.5, x + wide * 0.1, -tall);
      c.bezierCurveTo(x + wide * 0.4, -tall * 0.7, x + wide * 1.7, -tall * 0.3, x, 0);
    });
  },
  // Two fish that stand on their heads
  (pen, metal, other) => both(pen, (half) => {
    half.limb(other, [[0.14, -0.08], [0.36, -0.28], [0.36, -0.6], [0.2, -0.8]], [0.11, 0.13, 0.08, 0.035]);
    half.poly(metal, [[0.2, -0.76], [0.02, -0.9], [0.14, -1.04], [0.24, -0.92], [0.36, -1.02], [0.36, -0.84]]);
    for (const [x, y] of [[0.48, -0.22], [0.5, -0.38], [0.46, -0.54]]) half.poly(metal, [[x - 0.03, y - 0.06], [x + 0.1, y - 0.03], [x - 0.03, y + 0.06]]);
    for (const [x, y] of [[0.3, -0.3], [0.36, -0.44], [0.34, -0.58]]) half.arc(light(half.look, other, 0.5), 0.024, x, y, 0.06, 2.6, 5.4);
    half.disc(half.look.pale, 0.16, -0.14, 0.04);
    half.disc(half.look.ink, 0.16, -0.14, 0.018);
  }),
  // A snail
  (pen, metal, other) => {
    pen.limb(other, [[-0.52, -0.05], [0.1, -0.06], [0.4, -0.16], [0.46, -0.42]], [0.02, 0.09, 0.09, 0.075]);
    for (const [x, y] of [[0.42, -0.72], [0.58, -0.68]]) {
      pen.line(deep(pen.look, other, 0.5), 0.03, [0.47, -0.46], [x, y]);
      pen.ball(metal, x, y, 0.04);
    }
    pen.ball(metal, -0.06, -0.44, 0.36);
    pen.curve(deep(pen.look, metal, 0.5), 0.045, Array.from({ length: 13 }, (_, i): Dot => [-0.06 + Math.cos(i * 0.8 + 0.4) * (0.29 - i * 0.022), -0.44 + Math.sin(i * 0.8 + 0.4) * (0.29 - i * 0.022)]));
  },
  // Mountains with snow
  (pen, metal, other) => {
    for (const [x, tall, color] of [[-0.32, 0.6, metal], [0.34, 0.68, metal], [0, 0.98, other]] as const) {
      pen.poly(color, [[x - tall * 0.42, 0], [x, -tall], [x + tall * 0.42, 0]]);
      pen.poly(pen.look.pale, [[x, -tall], [x + tall * 0.15, -tall * 0.64], [x + tall * 0.05, -tall * 0.72], [x - tall * 0.02, -tall * 0.6], [x - tall * 0.08, -tall * 0.72], [x - tall * 0.15, -tall * 0.64]], 0.02);
    }
  },
];

// ── Helmet, mask and suit. One unit is the width from shoulder guard to shoulder guard. ─────────

interface Suit {
  lace: Lace;
  other: Lace;
  bowl: string;
  metal: string;
  accent: string;
  cloth: string;
  crest: number;
  horns: boolean;
  mask: number;
}

/** Stands on (0, 0), the lower edge of its neck guard. About 0.62 wide without the crest */
function drawHelmet(pen: Pen, suit: Suit, crestSize: number, masked: boolean) {
  const { look } = pen;
  const { lace, bowl, metal, accent, crest, horns, mask } = suit;
  // Neck guard
  drawPlate(pen, { tl: [-0.2, -0.27], tr: [0.2, -0.27], bl: [-0.36, 0.0], br: [0.36, 0.0], bulge: 0.02, round: true }, 4, lace);
  pen.form(look.ink, (c) => c.ellipse(0, -0.13, 0.155, 0.16, 0, 0, TAU), 0);
  if (masked) {
    const face = mask === 0 ? look.ink : mask === 1 ? near(look, 8, 0.42) : metal;
    const line = distinct(face, [metal, look.pale, look.ink], 90);
    pen.form(lerpColor(face, look.pale, 0.08), (c) => {
      c.moveTo(-0.13, -0.17);
      c.bezierCurveTo(-0.14, -0.02, -0.07, 0.045, 0, 0.05);
      c.bezierCurveTo(0.07, 0.045, 0.14, -0.02, 0.13, -0.17);
      c.quadraticCurveTo(0.05, -0.12, 0.03, -0.18);
      c.lineTo(-0.03, -0.18);
      c.quadraticCurveTo(-0.05, -0.12, -0.13, -0.17);
    });
    pen.poly(face, [[-0.02, -0.18], [0.02, -0.18], [0.038, -0.088], [-0.038, -0.088]]);
    pen.form(look.ink, (c) => c.ellipse(0, -0.028, 0.055, 0.03, 0, 0, TAU), 0);
    for (let i = 0; i < 4; i++) pen.flat(look.pale, -0.04 + i * 0.021, -0.046, 0.016, 0.014, 0.003);
    for (const side of [-1, 1]) {
      pen.limb(line, [[side * 0.012, -0.075], [side * 0.05, -0.078], [side * 0.105, -0.045]], [0.014, 0.016, 0.003], 0);
      pen.curve(line, 0.009, [[side * 0.075, -0.115], [side * 0.1, -0.09], [side * 0.09, -0.05]]);
    }
    pen.limb(line, [[0, 0.012], [0, 0.055]], [0.016, 0.004], 0);
  } else for (const side of [-1, 1]) pen.curve(accent, 0.018, [[side * 0.14, -0.14], [side * 0.08, 0.02], [side * 0.02, 0.07]]);
  // Bowl with ribs
  const dome = (c: Ctx) => {
    c.moveTo(-0.215, -0.24);
    c.bezierCurveTo(-0.23, -0.56, 0.23, -0.56, 0.215, -0.24);
    c.closePath();
  };
  pen.form(bowl, dome);
  pen.clip(dome, () => {
    pen.stroke(metal, 0.009, (c) => {
      for (const k of [-0.9, -0.55, -0.2, 0.2, 0.55, 0.9]) {
        c.moveTo(k * 0.03, -0.478);
        c.quadraticCurveTo(k * 0.215, -0.46, k * 0.225, -0.24);
      }
    });
    pen.disc(withAlpha(look.pale, 0.34), -0.105, -0.375, 0.022, 0.07, 0.42);
  });
  pen.ball(metal, 0, -0.478, 0.034, 0.02);
  // Ears of the neck guard, and the visor
  for (const side of [-1, 1]) {
    pen.form(lace.lacquer, (c) => {
      c.moveTo(side * 0.19, -0.27);
      c.bezierCurveTo(side * 0.24, -0.31, side * 0.33, -0.3, side * 0.32, -0.22);
      c.quadraticCurveTo(side * 0.3, -0.15, side * 0.2, -0.165);
      c.closePath();
    });
    pen.ball(metal, side * 0.257, -0.23, 0.026, 0.026, 0, 0.008);
    pen.disc(accent, side * 0.257, -0.23, 0.011);
  }
  pen.form(accent, (c) => {
    c.moveTo(-0.225, -0.255);
    c.quadraticCurveTo(0, -0.315, 0.225, -0.255);
    c.quadraticCurveTo(0.16, -0.185, 0, -0.19);
    c.quadraticCurveTo(-0.16, -0.185, -0.225, -0.255);
  });
  pen.curve(metal, 0.012, [[-0.205, -0.245], [-0.11, -0.202], [0, -0.196], [0.11, -0.202], [0.205, -0.245]]);
  if (horns) for (const side of [-1, 1]) pen.form(metal, (c) => {
    c.moveTo(side * 0.03, -0.27);
    c.bezierCurveTo(side * 0.2, -0.3, side * 0.24, -0.5, side * 0.19, -0.69);
    c.lineTo(side * 0.25, -0.64);
    c.lineTo(side * 0.3, -0.71);
    c.bezierCurveTo(side * 0.37, -0.46, side * 0.24, -0.22, side * 0.03, -0.235);
    c.closePath();
  });
  pen.at(0, -0.27, crestSize * (horns ? 0.27 : 0.4), (top) => CRESTS[crest](top, metal, distinct(metal, [accent, ...lace.cords, look.ink], 80)), 0, false, 0.034);
  pen.ball(metal, 0, -0.262, 0.026, 0.022);
}

function drawSuit(pen: Pen, suit: Suit, crestSize: number) {
  const { look } = pen;
  const { lace, other, metal, accent, cloth } = suit;
  // The box it is stored in serves as its stand.
  const box = deep(look, near(look, 14, 0.3), 0.2);
  pen.box(box, -0.3, -0.2, 0.6, 0.2, 0.012);
  pen.box(box, -0.33, -0.235, 0.66, 0.05, 0.012);
  for (const x of [-0.3, 0.24]) for (const y of [-0.18, -0.045]) pen.flat(metal, x, y, 0.06, 0.045, 0.006);
  for (const side of [-1, 1]) {
    // Sleeve and glove
    pen.limb(cloth, [[side * 0.36, -0.86], [side * 0.43, -0.58], [side * 0.36, -0.33]], [0.085, 0.09, 0.06]);
    for (const [y, x, w] of [[-0.52, 0.43, 0.082], [-0.46, 0.417, 0.077], [-0.4, 0.395, 0.07]]) pen.line(metal, 0.012, [side * (x - w), y], [side * (x + w), y - 0.012]);
    pen.limb(suit.bowl, [[side * 0.405, -0.44], [side * 0.36, -0.32]], [0.052, 0.045]);
    pen.ball(accent, side * 0.335, -0.268, 0.052, 0.062, side * 0.5);
  }
  // Skirt of five loose panels
  for (const [x, turn] of [[-0.225, 0.2], [0.225, -0.2], [-0.118, 0.1], [0.118, -0.1], [0, 0]]) pen.at(x, -0.5, 1, (panel) => drawPlate(panel, { tl: [-0.062, 0], tr: [0.062, 0], bl: [-0.078, 0.34], br: [0.078, 0.34], bulge: 0.012 }, 4, lace), turn);
  // Cuirass
  drawPlate(pen, { tl: [-0.23, -0.93], tr: [0.23, -0.93], bl: [-0.235, -0.51], br: [0.235, -0.51], bulge: 0.026, round: true }, 6, other);
  pen.form(suit.bowl, (c) => {
    c.moveTo(-0.215, -1.0);
    c.quadraticCurveTo(0, -0.93, 0.215, -1.0);
    c.lineTo(0.235, -0.875);
    c.quadraticCurveTo(0, -0.835, -0.235, -0.875);
    c.closePath();
  });
  pen.curve(metal, 0.013, [[-0.225, -0.893], [0, -0.858], [0.225, -0.893]]);
  for (const x of [-0.13, 0, 0.13]) pen.disc(metal, x, -0.922 + (1 - (x / 0.2) ** 2) * 0.012, 0.018);
  // Belt with a bow
  pen.curve(accent, 0.036, [[-0.236, -0.512], [0, -0.486], [0.236, -0.512]]);
  for (const side of [-1, 1]) {
    pen.limb(accent, [[0, -0.48], [side * 0.05, -0.4], [side * 0.035, -0.32]], [0.012, 0.014, 0.018], 0.01);
    pen.form(accent, (c) => {
      c.moveTo(0, -0.488);
      c.bezierCurveTo(side * 0.04, -0.56, side * 0.13, -0.54, side * 0.11, -0.49);
      c.bezierCurveTo(side * 0.1, -0.45, side * 0.04, -0.45, 0, -0.488);
    }, 0.012);
  }
  pen.ball(accent, 0, -0.488, 0.022, 0.022, 0, 0.012);
  // Shoulder guards hang from cords
  for (const side of [-1, 1]) {
    pen.curve(accent, 0.02, [[side * 0.14, -1.0], [side * 0.24, -0.99], [side * 0.34, -0.96]]);
    pen.at(side * 0.365, -0.95, 1, (guard) => {
      drawPlate(guard, { tl: [-0.115, 0], tr: [0.115, 0], bl: [-0.135, 0.43], br: [0.135, 0.43], bulge: 0.016, round: true }, 6, lace);
      guard.box(suit.bowl, -0.122, -0.045, 0.244, 0.055, 0.02);
      for (const x of [-0.07, 0, 0.07]) guard.disc(metal, x, -0.018, 0.012);
    }, side * -0.13);
  }
  // Tassels at the chest
  for (const side of [-1, 1]) {
    pen.line(accent, 0.013, [side * 0.12, -0.9], [side * 0.12, -0.78]);
    pen.limb(accent, [[side * 0.12, -0.785], [side * 0.12, -0.68]], [0.012, 0.024], 0.012);
    pen.ball(metal, side * 0.12, -0.79, 0.017, 0.017, 0, 0.009);
  }
  pen.at(0, -0.985, 1, (head) => drawHelmet(head, suit, crestSize, true));
}

function drawCat(pen: Pen, coat: string, patch: string) {
  // Asleep in a helmet that lies on its back: only head, back, paw and tail look out.
  const { look } = pen;
  pen.form(coat, (c) => {
    c.moveTo(-0.24, 0);
    c.bezierCurveTo(-0.26, -0.24, 0.12, -0.28, 0.24, 0);
    c.closePath();
  });
  pen.limb(patch, [[-0.03, -0.15], [0.02, -0.08]], [0.05, 0.03], 0);
  pen.limb(patch, [[0.1, -0.13], [0.13, -0.06]], [0.035, 0.025], 0);
  pen.at(-0.17, -0.1, 1, (head) => {
    head.poly(coat, [[-0.1, 0], [-0.095, -0.13], [-0.03, -0.085], [0.03, -0.085], [0.095, -0.13], [0.1, 0]]);
    head.ball(coat, 0, 0, 0.11, 0.086);
    head.disc(patch, 0.05, -0.045, 0.045, 0.03, 0.5);
    for (const side of [-1, 1]) {
      head.arc(look.ink, 0.011, side * 0.045, -0.008, 0.02, 0.2, Math.PI - 0.2);
      head.line(look.ink, 0.006, [side * 0.05, 0.03], [side * 0.13, 0.022]);
    }
    head.disc(near(look, 5, 0.6), 0, 0.02, 0.012, 0.009);
  }, -0.22);
  pen.limb(coat, [[0.2, -0.03], [0.3, 0.02], [0.31, 0.16], [0.24, 0.23]], [0.035, 0.035, 0.03, 0.02]);
  pen.limb(patch, [[0.298, 0.14], [0.24, 0.23]], [0.026, 0.016], 0);
}

// scheme-mode: background tints the walls, cords, lacquer and crests take turns through the palette
export const samuraiArmourLacing: PatternGenerator = {
  name: 'samurai-armour-lacing',
  displayName: 'Samurai Armour Lacing',
  description:
    'Old Japanese armour on its storage boxes: lacquered plates laced with coloured cords in close rows, spaced pairs, colour steps and arrows, helmets with moons, beetles, antlers, waves and snails as crests, masks, sleeves, and a cat asleep in a helmet.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const armourSize = getParam(options, paramDefs, 'armourSize');
    const lacing = getParam(options, paramDefs, 'lacing');
    const crests = getParam(options, paramDefs, 'crests');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = (Math.min(width, height) * armourSize) / granularity;
    const plan = forkRand(rand);
    const [slideX, slideY, shelfX, crestStart, catAt, wallRoll] = rolls(plan, 6);
    const suitAt = forkPlaces(rand);
    const shelfAt = forkPlaces(rand);
    const colors = look.single ? [ink, look.brights[1], look.brights[0]] : look.brights;
    const gold = look.single ? look.brights[2] : near(look, 45, 0.72);
    const wood = near(look, 26, look.night ? 0.42 : 0.5);
    const walls = colors.slice(0, 4).map((color) => (look.single ? lerpColor(bg, look.night ? pale : ink, 0.1) : look.night ? toned(look, lerpColor(bg, color, 0.4), 0.24) : lerpColor(bg, color, 0.3)));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [SUIT, pitch, shelfPitch, period, shelfHigh] = [0.39, 0.445, 0.285, 0.93, 0.29];
    // Dark coats would hide the sleeping face.
    const coats = [...look.hairs.filter((color) => contrastRatio(color, ink) > 2.2), lerpColor(ink, pale, 0.55)];
    const crestSize = mix(0.72, 1.14, (crests - 0.3) / 0.7);
    const offX = (slideX - 0.5) * pitch;
    const floorOf = (k: number) => (k + 0.5) * period - 0.245 + (slideY - 0.5) * 0.1;

    const suitOf = (own: Rand, place: number): Suit => {
      const [styleA, styleB, main, second, third, lacquerRoll, bowlRoll, accentRoll, clothRoll, horns, mask, metalRoll] = rolls(own, 12);
      const dark = [ink, lerpColor(ink, near(look, 10, 0.4), 0.65), lerpColor(ink, pick(colors, lacquerRoll), 0.35)];
      const lacquer = pick(dark, lacquerRoll);
      const a = distinct(lacquer, [pick(colors, main), ...colors, pale], 90);
      const b = distinct(a, [pick([pale, ...colors], second), pale, ...colors], 100);
      const c = distinct(b, [pick([...colors, pale], third), ...colors, ink].filter((color) => color !== a), 80);
      const metal = metalRoll < 0.72 ? gold : lerpColor(pale, ink, 0.16);
      const bowl = pick([ink, lacquer, near(look, 10, 0.34), lerpColor(ink, pale, 0.2)], bowlRoll);
      const close = mix(26, 58, (lacing - 0.3) / 0.7);
      const lace: Lace = { style: Math.floor(styleA * 8), cords: [a, b, c], lacquer, metal, close };
      return {
        lace,
        other: { ...lace, style: styleB < 0.5 ? lace.style : Math.floor((styleB - 0.5) * 16) },
        bowl,
        metal,
        accent: distinct(bowl, [pick(withoutColor(colors, a), accentRoll), ...colors, pale], 90),
        cloth: distinct(lacquer, [pick(colors, clothRoll), ...colors, pale], 80),
        // Neighbours never share a crest.
        crest: (((place * 5 + Math.floor(crestStart * CRESTS.length)) % CRESTS.length) + CRESTS.length) % CRESTS.length,
        horns: horns < 0.08 + crests * 0.32,
        mask: Math.floor(mask * 3),
      };
    };
    const board = (y: number) => {
      pen.flat(withAlpha(ink, look.night ? 0.4 : 0.2), -halfX, y + 0.02, halfX * 2, 0.022);
      pen.box(wood, -halfX - 0.1, y, halfX * 2 + 0.2, 0.024, 0);
      pen.flat(light(look, wood, 0.35), -halfX, y + 0.002, halfX * 2, 0.005);
      for (let i = Math.floor(-halfX / 0.4); i <= halfX / 0.4 + 1; i++) pen.line(deep(look, wood, 0.35), 0.003, [i * 0.4, y + 0.004], [i * 0.4, y + 0.022]);
    };

    const rowFrom = Math.floor((-halfY - 0.4) / period) - 1;
    const rowTo = Math.ceil((halfY + 0.4) / period);
    // Walls: folding screens behind the suits, a plain niche behind the shelf
    for (let k = rowFrom; k <= rowTo; k++) {
      const floor = floorOf(k);
      const wall = walls[(((k + Math.floor(wallRoll * walls.length)) % walls.length) + walls.length) % walls.length];
      const next = walls[(((k + 1 + Math.floor(wallRoll * walls.length)) % walls.length) + walls.length) % walls.length];
      pen.flat(wall, -halfX, floor - (period - shelfHigh), halfX * 2, period - shelfHigh + 0.002);
      const panel = pitch / 2;
      for (let i = Math.floor((-halfX - offX) / panel); i <= (halfX - offX) / panel; i++) {
        const x = offX + i * panel;
        pen.flat(lerpColor(wall, i % 2 ? pale : ink, i % 2 ? 0.16 : 0.05), x, floor - (period - shelfHigh), panel, period - shelfHigh);
        pen.line(lerpColor(wall, ink, 0.35), 0.004, [x, floor - (period - shelfHigh)], [x, floor]);
      }
      // Gold clouds over the screens
      for (let i = Math.floor(-halfX / 0.36) - 1; i <= halfX / 0.36 + 1; i++) {
        const [dx, dy, size] = rolls(shelfAt(k * 3 + 1, i), 3);
        const [x, y, s] = [(i + dx * 0.6) * 0.36, floor - 0.14 - dy * 0.4, 0.05 + size * 0.03];
        pen.form(lerpColor(wall, gold, look.night ? 0.42 : 0.5), (c) => {
          c.roundRect(x - s * 2.2, y, s * 4.4, s * 0.55, s * 0.27);
          c.roundRect(x - s * 1.2, y - s * 0.5, s * 3.2, s * 0.55, s * 0.27);
          c.roundRect(x - s * 1.5, y + s * 0.5, s * 2.4, s * 0.5, s * 0.25);
        }, 0);
      }
      pen.flat(lerpColor(next, ink, look.night ? 0.2 : 0.1), -halfX, floor, halfX * 2, shelfHigh);
      for (let y = 0; y < 3; y++) for (let i = Math.floor(-halfX / 0.075) - 1; i <= halfX / 0.075 + 1; i++) pen.disc(lerpColor(next, pale, look.night ? 0.12 : 0.36), (i + (y % 2) * 0.5) * 0.075, floor + 0.07 + y * 0.07, 0.007);
    }

    // Shelves with single pieces
    const middle = Math.round(-floorOf(0) / period);
    const shelfBase = (shelfX - 0.5) * shelfPitch;
    const catCell = Math.round((catAt - 0.5) * 3);
    for (let k = rowFrom; k <= rowTo; k++) {
      const y = floorOf(k) + shelfHigh;
      if (y < -halfY - 0.05 || y - shelfHigh - 0.1 > halfY) continue;
      board(y);
      for (let i = Math.floor((-halfX - shelfBase) / shelfPitch) - 1; i <= Math.ceil((halfX - shelfBase) / shelfPitch) + 1; i++) {
        const own = shelfAt(k * 3, i);
        const [kindRoll, one, two, three] = rolls(own, 4);
        const suit = suitOf(own, k * 11 + i * 2 + 1);
        const x = shelfBase + i * shelfPitch;
        const isCat = k === middle && i === catCell;
        const kind = isCat ? 9 : Math.abs(i) % 2 ? 0 : 1 + Math.floor(kindRoll * 5);
        pen.disc(withAlpha(ink, look.night ? 0.35 : 0.18), x, y, 0.1, 0.008);
        if (kind === 0) {
          // A helmet on a turned stand
          pen.box(wood, x - 0.012, y - 0.06, 0.024, 0.06, 0.004);
          pen.box(deep(look, wood, 0.2), x - 0.05, y - 0.014, 0.1, 0.014, 0.004);
          pen.at(x, y - 0.034, 0.325, (helmet) => drawHelmet(helmet, suit, crestSize * 0.86, one < 0.4), 0, false, 0.013);
        } else if (kind === 9 || kind === 1) {
          pen.at(x, y, 0.4, (nest) => {
            if (kind === 9 || two < 0.35) nest.at(0, -0.31, 1, (cat) => drawCat(cat, pick(coats, one), pale));
            else for (let r = 0; r < 3; r++) nest.limb(pick(colors, (r + one) / 3), [[-0.12 + r * 0.11, -0.28], [-0.14 + r * 0.13, -0.48]], [0.05, 0.05]);
            nest.form(suit.bowl, (c) => {
              c.moveTo(-0.24, -0.27);
              c.bezierCurveTo(-0.25, 0.09, 0.25, 0.09, 0.24, -0.27);
              c.closePath();
            });
            nest.stroke(suit.metal, 0.011, (c) => {
              for (const t of [-0.85, -0.45, 0, 0.45, 0.85]) {
                c.moveTo(t * 0.24, -0.26);
                c.quadraticCurveTo(t * 0.22, -0.06, t * 0.05, -0.005);
              }
            });
            drawPlate(nest, { tl: [-0.35, -0.37], tr: [0.35, -0.37], bl: [-0.245, -0.22], br: [0.245, -0.22], bulge: 0.045, round: true }, 3, suit.lace);
            nest.disc(withAlpha(pale, 0.35), -0.14, -0.12, 0.022, 0.06, -0.4);
          }, 0, false, 0.013);
        } else if (kind === 2) {
          // One shoulder guard leans on the wall
          pen.at(x, y - 0.21, 0.42, (guard) => {
            drawPlate(guard, { tl: [-0.21, 0], tr: [0.21, 0], bl: [-0.25, 0.5], br: [0.25, 0.5], bulge: 0.012 }, 5, suit.lace);
            guard.box(suit.bowl, -0.22, -0.06, 0.44, 0.075, 0.025);
            for (const dx of [-0.14, 0, 0.14]) guard.disc(suit.metal, dx, -0.022, 0.016);
          }, 0, false, 0.012);
        } else if (kind === 3) {
          // A pair of shin guards
          for (const side of [-1, 1]) pen.at(x + side * 0.05, y - 0.005, 0.42, (shin) => {
            shin.poly(suit.cloth, [[-0.105, -0.44], [0.105, -0.44], [0.085, 0], [-0.085, 0]]);
            for (let j = 0; j < 5; j++) {
              shin.box(suit.bowl, -0.078 + j * 0.0335, -0.35, 0.024, 0.31, 0.012, 0.01);
              shin.disc(suit.metal, -0.066 + j * 0.0335, -0.32, 0.007);
            }
            shin.form(suit.accent, (c) => {
              c.moveTo(-0.12, -0.42);
              c.quadraticCurveTo(0, -0.56, 0.12, -0.42);
              c.quadraticCurveTo(0, -0.34, -0.12, -0.42);
            });
            shin.line(suit.accent, 0.02, [-0.09, -0.12], [0.09, -0.12]);
          }, side * 0.05, false, 0.013);
        } else if (kind === 4) {
          // A round fan and a roll of cord
          pen.at(x - 0.025, y, 0.4, (fan) => {
            fan.box(fan.look.ink, -0.014, -0.3, 0.028, 0.3, 0.01);
            fan.form(suit.accent, (c) => {
              c.moveTo(0, -0.17);
              c.bezierCurveTo(-0.3, -0.12, -0.26, -0.42, -0.14, -0.42);
              c.bezierCurveTo(-0.26, -0.62, 0.26, -0.62, 0.14, -0.42);
              c.bezierCurveTo(0.26, -0.42, 0.3, -0.12, 0, -0.17);
            });
            fan.at(0, -0.26, 0.24, (sign) => CRESTS[suit.crest](sign, suit.metal, pale), 0, false, 0.04);
            fan.box(fan.look.ink, -0.018, -0.17, 0.036, 0.17, 0.01);
          }, -0.1, false, 0.013);
          pen.at(x + 0.075, y - 0.035, 0.036, (roll) => {
            roll.ball(suit.lace.cords[0], 0, 0, 1);
            for (const r of [0.72, 0.48, 0.24]) roll.arc(deep(look, suit.lace.cords[0], 0.35), 0.09, 0, 0, r, 0, TAU);
          }, 0, false, 0.12);
        } else {
          // A mask on a small stand
          pen.at(x, y, 0.62, (stand) => {
            stand.box(deep(stand.look, wood, 0.15), -0.12, -0.02, 0.24, 0.02, 0.005);
            stand.box(wood, -0.014, -0.12, 0.028, 0.1, 0.004);
            const face = three < 0.4 ? near(look, 8, 0.44) : three < 0.7 ? gold : lerpColor(ink, pale, 0.12);
            const line = distinct(face, [pale, ink], 90);
            stand.at(0, -0.12, 1, (mask) => {
              mask.form(face, (c) => {
                c.moveTo(-0.13, -0.17);
                c.bezierCurveTo(-0.14, 0.0, -0.07, 0.065, 0, 0.07);
                c.bezierCurveTo(0.07, 0.065, 0.14, 0.0, 0.13, -0.17);
                c.quadraticCurveTo(0.06, -0.11, 0.035, -0.2);
                c.lineTo(-0.035, -0.2);
                c.quadraticCurveTo(-0.06, -0.11, -0.13, -0.17);
              });
              mask.poly(light(look, face, 0.12), [[-0.022, -0.2], [0.022, -0.2], [0.042, -0.095], [-0.042, -0.095]]);
              mask.form(ink, (c) => c.ellipse(0, -0.02, 0.06, 0.034, 0, 0, TAU));
              for (let j = 0; j < 4; j++) mask.flat(pale, -0.045 + j * 0.0235, -0.042, 0.019, 0.016, 0.003);
              for (const side of [-1, 1]) {
                mask.limb(line, [[side * 0.014, -0.075], [side * 0.055, -0.08], [side * 0.112, -0.03]], [0.015, 0.018, 0.003], 0);
                mask.curve(line, 0.009, [[side * 0.08, -0.12], [side * 0.106, -0.09], [side * 0.098, -0.05]]);
                mask.curve(suit.accent, 0.013, [[side * 0.127, -0.13], [side * 0.18, -0.06], [side * 0.15, 0.06], [side * 0.17, 0.11]]);
              }
              mask.limb(line, [[0, 0.025], [0, 0.085]], [0.018, 0.004], 0);
            });
          }, 0, false, 0.01);
        }
      }
    }

    // The suits stand in front of their screens
    for (let k = rowFrom; k <= rowTo; k++) {
      const floor = floorOf(k);
      if (floor < -halfY - 0.05 || floor - 0.8 > halfY) continue;
      board(floor);
      for (let i = Math.floor((-halfX - offX) / pitch) - 1; i <= Math.ceil((halfX - offX) / pitch) + 1; i++) {
        const own = suitAt(k, i);
        const suit = suitOf(own, k * 11 + i * 2);
        const x = offX + (i + (Math.abs(k) % 2) * 0.5) * pitch;
        if (Math.abs(x) > halfX + 0.3) continue;
        pen.disc(withAlpha(ink, look.night ? 0.4 : 0.2), x, floor, 0.2, 0.011);
        pen.at(x, floor + 0.002, SUIT, (stand) => drawSuit(stand, suit, crestSize), 0, false, 0.0125);
      }
    }
    ctx.restore();
  },
};
