import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'progress', label: 'Progress', min: 0.4, max: 0.95, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'site', label: 'Site Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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

/** How far two colours are from each other, 0 to 441 */
function apart(a: string, b: string): number {
  const [[r, g, b1], [r2, g2, b2]] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(r - r2, g - g2, b1 - b2);
}

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  return candidates.find((color) => apart(base, color) >= far) ?? contrastingColor(base, candidates);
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


const on = (r: number, turn: number, x = 0, y = 0): Dot => [x + Math.cos(turn) * r, y + Math.sin(turn) * r];

// ── Floors: every one is a plan that names its tiles one by one ─────────

const oval = (c: Ctx, x: number, y: number, rx: number, ry = rx, turn = 0) => {
  c.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};

/** Lays one tile. `inlay` is a colour inside the tile before it, without a joint. */
type Lay = (tone: number, points: Dot[], inlay?: boolean) => void;
/** Covers at least the area from (-w, -h) to (w, h); `s` is the size of the repeat */
type Plan = (w: number, h: number, s: number, lay: Lay) => void;

const cells = (half: number, step: number, visit: (i: number) => void) => {
  const count = Math.ceil(half / step) + 1;
  for (let i = -count; i <= count; i++) visit(i);
};
const arcTo = (r: number, from: number, to: number, x: number, y: number, steps = 5) => Array.from({ length: steps + 1 }, (_, i) => on(r, mix(from, to, i / steps), x, y));

const PLANS: readonly Plan[] = [
  // Octagons with small squares between them
  (w, h, s, lay) => cells(h, s, (j) => cells(w, s, (i) => {
    const [x, y, a, b] = [i * s, j * s, s / 2, s * 0.21];
    lay((i + j) & 1, [[x - b, y - a], [x + b, y - a], [x + a, y - b], [x + a, y + b], [x + b, y + a], [x - b, y + a], [x - a, y + b], [x - a, y - b]]);
    lay((i + j) & 1 ? 0 : 3, arcTo(s * 0.22, 0.39, 0.39 + TAU * 0.875, x, y, 7), true);
    const c = s / 2 - b;
    lay(2, [[x + a, y + a - c], [x + a + c, y + a], [x + a, y + a + c], [x + a - c, y + a]]);
  })),
  // Herringbone, three by one, laid crosswise
  (w, h, s, lay) => {
    const a = s * 0.36;
    const reach = (w + h) / Math.SQRT2 + s * 2;
    const turned = ([x, y]: Dot): Dot => [(x - y) * a * Math.SQRT1_2, (x + y) * a * Math.SQRT1_2];
    cells(reach, a, (y) => cells(reach, a, (x) => {
      const c = (((x - y) % 6) + 6) % 6;
      if (c !== 0 && c !== 5) return;
      const [cx, cy] = turned([x, y]);
      if (Math.abs(cx) > w + s * 1.5 || Math.abs(cy) > h + s * 1.5) return;
      const [dx, dy] = c === 0 ? [3, 1] : [1, 3];
      const stripe = (((Math.floor((x + y) / 6) % 3) + 3) % 3) === 0;
      lay(stripe ? (c === 0 ? 2 : 3) : c === 0 ? 0 : 1, [[x, y], [x + dx, y], [x + dx, y + dy], [x, y + dy]].map((p) => turned(p as unknown as Dot)));
    }));
  },
  // Fish scales
  (w, h, s, lay) => {
    const r = s * 0.42;
    cells(h, r, (j) => cells(w, r * 2, (i) => {
      const [x, y] = [i * r * 2 + (j & 1 ? r : 0), j * r];
      const shape = [...arcTo(r, 0, Math.PI, x, y, 10), ...arcTo(r, Math.PI / 2, 0, x - r, y - r, 5).slice(1), ...arcTo(r, Math.PI, Math.PI / 2, x + r, y - r, 5).slice(1)];
      lay(((j % 4) + 4) % 4, shape);
      lay((((j + 2) % 4) + 4) % 4, [...arcTo(r * 0.52, 0.2, Math.PI - 0.2, x, y + r * 0.1, 7)], true);
    }));
  },
  // Stars of triangles around a turned square
  (w, h, s0, lay) => {
    const s = s0 * 1.7;
    const q = s / 4;
    cells(h, s, (j) => cells(w, s, (i) => {
      const [x, y] = [i * s, j * s];
      lay(0, [[x, y - q], [x + q, y], [x, y + q], [x - q, y]]);
      for (let k = 0; k < 4; k++) {
        const at = (u: number, v: number): Dot => [[x + u, y + v], [x - v, y + u], [x - u, y - v], [x + v, y - u]][k] as unknown as Dot;
        lay(3, [at(0, -q), at(q, -q), at(q, 0)]);
        lay(1, [at(-q, -q), at(-q, -2 * q), at(0, -q)]);
        lay(1, [at(q, -q), at(q, -2 * q), at(0, -q)]);
        lay(2, [at(-q, -2 * q), at(q, -2 * q), at(0, -q)]);
        lay((i + j) & 1 ? 0 : 3, [at(q, -q), at(2 * q, -q), at(2 * q, -2 * q), at(q, -2 * q)]);
      }
    }));
  },
  // Cubes that seem to stand up
  (w, h, s, lay) => {
    const r = s * 0.6;
    const half = (r * Math.sqrt(3)) / 2;
    cells(h, r * 1.5, (j) => cells(w, half * 2, (i) => {
      const [x, y] = [i * half * 2 + (j & 1 ? half : 0), j * r * 1.5];
      lay(2, [[x, y - r], [x + half, y - r / 2], [x, y], [x - half, y - r / 2]]);
      lay(0, [[x - half, y - r / 2], [x, y], [x, y + r], [x - half, y + r / 2]]);
      lay(3, [[x + half, y - r / 2], [x, y], [x, y + r], [x + half, y + r / 2]]);
    }));
  },
  // Painted squares, four of them make a flower
  (w, h, s0, lay) => {
    const s = s0 * 0.86;
    cells(h, s, (j) => cells(w, s, (i) => {
      const [x, y] = [i * s, j * s];
      const [ox, oy] = [i & 1 ? -1 : 1, j & 1 ? -1 : 1];
      const at = (u: number, v: number): Dot => [x + ox * (u - 0.5) * s, y + oy * (v - 0.5) * s];
      const curve = (r: number, from: number, to: number, cu: number, cv: number, steps = 6) => arcTo(r, from, to, cu, cv, steps).map(([u, v]) => at(u, v));
      lay(2, [at(0, 0), at(1, 0), at(1, 1), at(0, 1)]);
      lay(1, [at(1, 1), ...curve(0.3, Math.PI, Math.PI * 1.5, 1, 1)], true);
      lay(0, [at(0, 0), at(0.3, 0.06), at(0.52, 0.22), at(0.66, 0.66), at(0.22, 0.52), at(0.06, 0.3)], true);
      lay(3, [at(0, 0), ...curve(0.2, 0, Math.PI / 2, 0, 0)], true);
      lay(0, [at(1, 0), ...curve(0.2, Math.PI / 2, Math.PI, 1, 0)], true);
      lay(0, [at(0, 1), ...curve(0.2, -Math.PI / 2, 0, 0, 1)], true);
    }));
  },
  // Six hexagons around a seventh
  (w, h, s, lay) => {
    const r = s * 0.44;
    const half = (r * Math.sqrt(3)) / 2;
    const around = [[0, 0], [1, 0], [-1, 1], [0, 1], [0, -1], [1, -1], [-1, 0]];
    cells(h, r * 1.5, (j) => cells(w, half * 2, (i) => {
      const q = i - Math.floor(j / 2);
      const k = (((q + 3 * j) % 7) + 7) % 7;
      const [a, b] = [q - around[k][0], j - around[k][1]];
      const flower = ((((a + 3 * b) / 7 + b) % 3) + 3) % 3;
      lay(k === 0 ? 2 : flower === 0 ? 0 : flower === 1 ? 1 : 3, arcTo(r, Math.PI / 6, Math.PI / 6 + (TAU * 5) / 6, i * half * 2 + (j & 1 ? half : 0), j * r * 1.5, 5));
    }));
  },
  // A sun whose rings run out to the corners
  (w, h, s, lay) => {
    const wide = s * 0.56;
    lay(3, arcTo(wide * 1.2, 0, TAU * (15 / 16), 0, 0, 15));
    for (let k = 0; ; k++) {
      const [r0, r1] = [wide * (k + 1.2), wide * (k + 2.2)];
      if (r0 > Math.hypot(w, h)) break;
      const n = k < 3 ? 16 : 32;
      const step = TAU / n;
      for (let i = 0; i < n; i++) {
        const a = i * step;
        if (k % 3 === 1) {
          lay(0, [on(r0, a), on(r1, a + step / 2), on(r0, a + step)]);
          lay(2, [on(r1, a - step / 2), on(r1, a + step / 2), on(r0, a)]);
        } else lay(k % 3 ? (i & 1 ? 3 : 1) : i & 1 ? 2 : 1, [on(r0, a), on(r1, a), on(r1, a + step), on(r0, a + step)]);
      }
    }
  },
];

/** A band of triangles around the floor, `b` wide, outside of (-w, -h) to (w, h) */
function layBorder(w: number, h: number, b: number, lay: Lay) {
  const side = (long: number, off: number, turn: number) => {
    const count = Math.max(2, Math.round((long * 2) / (b * 1.5)));
    const step = (long * 2) / count;
    const place = (u: number, v: number): Dot => [u * Math.cos(turn) - v * Math.sin(turn), u * Math.sin(turn) + v * Math.cos(turn)];
    for (let i = 0; i < count; i++) {
      const u = -long + i * step;
      lay(1, [place(u, -off), place(u + step, -off), place(u + step / 2, -off - b)]);
      if (i < count - 1) lay(2, [place(u + step / 2, -off - b), place(u + step * 1.5, -off - b), place(u + step, -off)]);
    }
    lay(2, [place(-long, -off - b), place(step / 2 - long, -off - b), place(-long, -off)]);
    lay(2, [place(long - step / 2, -off - b), place(long, -off - b), place(long, -off)]);
  };
  side(w, h, 0);
  side(w, h, Math.PI);
  side(h, w, Math.PI / 2);
  side(h, w, -Math.PI / 2);
  for (const [x, y] of [[-w - b, -h - b], [w, -h - b], [w, h], [-w - b, h]]) lay(0, [[x, y], [x + b, y], [x + b, y + b], [x, y + b]]);
}

// ── People from above; they look towards -y and are about 0.7 wide at the shoulders ─────────

interface Worker {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: string;
  /** 0 straw hat, 1 cap, 2 scarf, 3 bun, 4 curls, 5 plait */
  style: number;
}

function drawHand(pen: Pen, skin: string) {
  for (let i = 0; i < 4; i++) pen.limb(skin, [[-0.2 + i * 0.135, -0.1], [-0.25 + i * 0.165, -0.42 - (i % 3 ? 0.07 : 0)]], [0.072, 0.056], 0.05);
  pen.limb(skin, [[0.2, 0.12], [0.44, -0.14]], [0.08, 0.06], 0.05);
  pen.blob(skin, [[-0.25, -0.12], [0, -0.2], [0.26, -0.1], [0.22, 0.2], [0, 0.28], [-0.2, 0.2]], 0.05);
}

function drawTop(pen: Pen, { skin, hair, hat, trim, style }: Worker) {
  const { look } = pen;
  if (style > 0) pen.poly(skin, [[-0.05, -0.16], [0, -0.215], [0.05, -0.16]]);
  if (style === 0) {
    pen.ball(hat, 0, 0, 0.29, 0.28);
    for (const r of [0.24, 0.2]) pen.arc(deep(look, hat, 0.24), 0.012, 0, 0, r, 0, TAU);
    pen.arc(trim, 0.035, 0, 0, 0.15, 0, TAU);
    pen.disc(light(look, hat, 0.35), -0.02, -0.02, 0.11);
    return;
  }
  for (const s of [-1, 1]) pen.ball(skin, s * 0.17, 0, 0.035, 0.045);
  if (style === 5) {
    pen.limb(hair, [[0.02, 0.12], [0.07, 0.3], [0.02, 0.46]], [0.06, 0.05, 0.025]);
    pen.ball(trim, 0.03, 0.43, 0.03);
  }
  pen.ball(hair, 0, 0, 0.175, 0.18);
  if (style === 1) {
    pen.form(hat, (c) => {
      c.moveTo(-0.13, -0.09);
      c.bezierCurveTo(-0.13, -0.3, 0.13, -0.3, 0.13, -0.09);
      c.closePath();
    });
    pen.ball(hat, 0, -0.01, 0.17, 0.165);
    for (const a of [0.5, 2.1, 3.7, 5.3]) pen.line(deep(look, hat, 0.35), 0.01, [0, -0.01], on(0.16, a, 0, -0.01));
    pen.disc(trim, 0, -0.01, 0.028);
  } else if (style === 2) {
    pen.poly(hat, [[-0.03, 0.14], [-0.11, 0.27], [0, 0.22], [0.11, 0.27], [0.03, 0.14]]);
    pen.ball(hat, 0, 0, 0.18, 0.175);
    for (let i = 0; i < 9; i++) pen.disc(trim, ...on(i < 6 ? 0.12 : 0.04, i * 1.05), 0.016);
  } else if (style === 3) {
    for (const s of [-1, 0, 1]) pen.curve(light(look, hair, 0.28), 0.009, [[s * 0.08, -0.14], [s * 0.09, 0], [s * 0.03, 0.1]]);
    pen.ball(hair, 0, 0.12, 0.085);
    pen.arc(trim, 0.022, 0, 0.12, 0.085, 3.8, 5.6);
  } else if (style === 4) {
    for (let i = 0; i < 9; i++) pen.ball(hair, ...on(0.145, (i / 9) * TAU), 0.065);
    pen.disc(hair, 0, 0, 0.16);
    for (let i = 0; i < 7; i++) pen.arc(light(look, hair, 0.28), 0.01, ...on(0.1, i * 0.9), 0.03, i, i + 3.4);
  } else pen.line(light(look, hair, 0.28), 0.01, [0, -0.16], [0, 0.14]);
}

type Pose = 'kneel' | 'stand' | 'sit';

function drawWorker(pen: Pen, who: Worker, pose: Pose, hands: readonly [Dot, Dot], turns: readonly [number, number] = [0, 0]) {
  const { look } = pen;
  const { skin, top, low, trim, shoe } = who;
  const kneel = pose === 'kneel';
  pen.form(withAlpha(look.ink, look.night ? 0.34 : 0.2), (c) => {
    traceSmooth(c, kneel ? [[-0.32, -0.1], [0.1, -0.26], [0.46, -0.06], [0.42, 0.5], [0.32, 0.84], [-0.1, 0.8], [-0.26, 0.4]] : [[-0.26, -0.1], [0.14, -0.16], [0.52, 0.02], [0.44, 0.34], [0.08, 0.34], [-0.26, 0.18]]);
  }, 0);
  if (kneel) {
    for (const s of [-1, 1]) {
      pen.ball(shoe, s * 0.17, 0.66, 0.085, 0.14, s * -0.12);
      pen.disc(light(look, shoe, 0.3), s * 0.17, 0.64, 0.05, 0.09, s * -0.12);
      pen.limb(low, [[s * 0.23, 0.1], [s * 0.2, 0.36], [s * 0.175, 0.56]], [0.115, 0.11, 0.075]);
    }
    pen.blob(top, [[-0.33, -0.13], [-0.18, -0.22], [0.18, -0.22], [0.33, -0.13], [0.29, 0.12], [0.24, 0.34], [0, 0.4], [-0.24, 0.34], [-0.29, 0.12]]);
    pen.limb(low, [[-0.2, 0.36], [0, 0.4], [0.2, 0.36]], [0.05, 0.06, 0.05]);
    for (const s of [-1, 1]) pen.line(trim, 0.035, [s * 0.17, -0.2], [s * -0.1, 0.36]);
  } else {
    if (pose === 'sit') for (const s of [-1, 1]) {
      pen.ball(shoe, s * 0.17, -0.62, 0.075, 0.12);
      pen.limb(low, [[s * 0.13, 0.05], [s * 0.21, -0.28], [s * 0.17, -0.52]], [0.11, 0.1, 0.075]);
    }
    else {
      pen.ball(shoe, -0.13, -0.24, 0.075, 0.13);
      pen.ball(shoe, 0.14, 0.24, 0.075, 0.13);
    }
    pen.blob(top, [[-0.35, 0.0], [-0.24, -0.13], [0, -0.15], [0.24, -0.13], [0.35, 0.0], [0.26, 0.14], [0, 0.18], [-0.26, 0.14]]);
    for (const s of [-1, 1]) pen.curve(trim, 0.035, [[s * 0.15, -0.12], [s * 0.16, 0.0], [s * 0.05, 0.16]]);
  }
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    const shoulder: Dot = [s * 0.28, kneel ? -0.12 : -0.02];
    const elbow: Dot = [mix(shoulder[0], hand[0], 0.45) + s * 0.12, mix(shoulder[1], hand[1], 0.45)];
    pen.limb(skin, [shoulder, elbow, hand], [0.07, 0.056, 0.04]);
    pen.limb(top, [shoulder, elbow, between(elbow, hand, 0.25)], [0.092, 0.08, 0.068]);
    pen.at(hand[0], hand[1], 0.24, (one) => drawHand(one, skin), turns[i], i === 0, 0.05);
  });
  pen.at(0, kneel ? -0.24 : -0.03, 1, (head) => drawTop(head, who));
}

// ── Tools and materials, in the size of the people ─────────

interface Yard {
  /** Tiles of this floor */
  tones: readonly string[];
  mortar: string;
  chalk: string;
  metal: string;
  wood: string;
  sand: string;
  hues: string[];
  worker: (seed: number) => Worker;
  roll: number;
}

const shadeOf = (pen: Pen) => withAlpha(pen.look.ink, pen.look.night ? 0.34 : 0.2);

function drawStack(pen: Pen, colors: readonly string[], x: number, y: number, turn = 0, high = 5) {
  pen.at(x, y, 1, (one) => {
    one.flat(shadeOf(pen), -0.12, -0.1, 0.36, 0.38, 0.02);
    for (let i = 0; i < high; i++) {
      const at = i * -0.022;
      const slip = ((i * 7) % 5) * 0.008 - 0.016;
      one.box(colors[i % colors.length], -0.16 + slip, -0.14 + at, 0.32, 0.32, 0.015);
    }
    const at = (high - 1) * -0.022;
    const last = colors[(high - 1) % colors.length];
    one.facet(light(pen.look, last, 0.3), [-0.12, -0.1 + at], [0.03, -0.1 + at], [-0.12, 0.05 + at]);
  }, turn);
}

function drawBucket(pen: Pen, color: string, fill: string, x: number, y: number, r = 0.17) {
  pen.disc(shadeOf(pen), x + 0.06, y + 0.08, r * 1.05);
  pen.ball(color, x, y, r);
  pen.ball(fill, x, y, r * 0.8);
  pen.arc(light(pen.look, fill, 0.5), 0.018, x, y, r * 0.55, 3.4, 5);
  pen.arc(pen.look.ink, 0.02, x, y, r * 1.06, 0.5, 2.5);
}

function drawTrowel(pen: Pen, { metal, wood, mortar }: Yard, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (one) => {
    one.poly(metal, [[0, -0.32], [0.09, -0.06], [0, 0], [-0.09, -0.06]]);
    one.disc(mortar, 0.01, -0.14, 0.05, 0.08);
    one.line(one.look.ink, 0.03, [0, 0], [0, 0.07]);
    one.limb(wood, [[0, 0.08], [0, 0.22]], [0.032, 0.036]);
  }, turn);
}

function drawMallet(pen: Pen, wood: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (one) => {
    one.limb(wood, [[0, 0.3], [0, -0.1]], [0.03, 0.026]);
    one.box(one.look.ink, -0.13, -0.2, 0.26, 0.13, 0.04);
    one.flat(light(one.look, one.look.ink, 0.35), -0.11, -0.185, 0.22, 0.03, 0.015);
  }, turn);
}

/** A tile that is being laid, about 0.34 wide */
const drawTile = (pen: Pen, color: string, x: number, y: number, turn = 0) => pen.at(x, y, 1, (one) => {
  one.flat(shadeOf(pen), -0.13, -0.11, 0.34, 0.34, 0.01);
  one.box(color, -0.17, -0.17, 0.34, 0.34, 0.015);
  one.facet(light(pen.look, color, 0.32), [-0.13, -0.13], [0.06, -0.13], [-0.13, 0.06]);
}, turn);

type Scene = (pen: Pen, yard: Yard) => void;

/** At the edge of the laid floor, which lies towards -y */
const SETTERS: readonly Scene[] = [
  // Sets the next tile
  (pen, y) => {
    drawTile(pen, y.tones[1], 0, -0.62);
    drawWorker(pen, y.worker(0), 'kneel', [[-0.17, -0.5], [0.17, -0.5]], [0.2, -0.2]);
    drawStack(pen, [y.tones[0], y.tones[1]], 0.66, 0.02, 0.2);
    drawBucket(pen, y.hues[0], y.mortar, -0.64, 0.0);
  },
  // Taps it down
  (pen, y) => {
    drawTile(pen, y.tones[0], -0.05, -0.62);
    drawMallet(pen, y.wood, 0.16, -0.7, -1.15);
    drawWorker(pen, y.worker(1), 'kneel', [[-0.19, -0.48], [0.42, -0.62]], [0.3, -1.1]);
    drawStack(pen, [y.tones[1], y.tones[2]], -0.68, 0.06, -0.15, 4);
    drawTrowel(pen, y, 0.62, 0.12, 0.5);
  },
  // Spreads the mortar
  (pen, y) => {
    pen.blob(y.mortar, [[-0.42, -0.5], [-0.2, -0.76], [0.2, -0.72], [0.46, -0.56], [0.3, -0.36], [-0.2, -0.34]]);
    for (let i = 0; i < 4; i++) pen.curve(deep(pen.look, y.mortar, 0.35), 0.016, [[-0.3, -0.62 + i * 0.075], [-0.05, -0.68 + i * 0.08], [0.2, -0.6 + i * 0.065]]);
    drawTrowel(pen, y, 0.24, -0.56, -0.9);
    drawWorker(pen, y.worker(2), 'kneel', [[-0.3, -0.38], [0.36, -0.48]], [0, -0.7]);
    drawBucket(pen, y.hues[1], y.mortar, 0.68, -0.06, 0.2);
    drawStack(pen, [y.tones[2], y.tones[0]], -0.68, 0.1, 0.35);
  },
  // Checks that it lies level
  (pen, y) => {
    pen.flat(shadeOf(pen), -0.5, -0.6, 1.08, 0.13, 0.02);
    pen.box(y.hues[0], -0.55, -0.66, 1.1, 0.12, 0.02);
    pen.box(light(pen.look, near(pen.look, 110, 0.8), 0.3), -0.09, -0.645, 0.18, 0.06, 0.03);
    pen.disc(pen.look.pale, 0.01, -0.615, 0.022);
    pen.line(pen.look.ink, 0.01, [-0.035, -0.64], [-0.035, -0.59]);
    pen.line(pen.look.ink, 0.01, [0.045, -0.64], [0.045, -0.59]);
    drawWorker(pen, y.worker(3), 'kneel', [[-0.36, -0.54], [0.36, -0.54]], [0.1, -0.1]);
    drawMallet(pen, y.wood, 0.64, 0.06, 0.4);
    drawBucket(pen, y.hues[1], y.mortar, -0.66, 0.06);
  },
];

/** On the open ground */
const PLANNERS: readonly Scene[] = [
  // Draws a circle with a string and a piece of chalk
  (pen, y) => {
    for (const r of [0.92, 0.7]) pen.arc(y.chalk, 0.026, 0.1, -1.05, r, 0.15, 2.95);
    pen.line(y.hues[0], 0.018, [0.1, -1.05], [0.14, -0.36]);
    pen.ball(y.wood, 0.1, -1.05, 0.05);
    drawWorker(pen, y.worker(4), 'kneel', [[-0.32, -0.36], [0.14, -0.42]], [0.2, -0.1]);
    pen.line(pen.look.pale, 0.045, [0.14, -0.4], [0.15, -0.32]);
  },
  // Smooths the sand with a long board
  (pen, y) => {
    for (let i = 0; i < 5; i++) pen.line(light(pen.look, y.sand, 0.3), 0.018, [-0.62 + i * 0.31, -0.52], [-0.6 + i * 0.31, -1.05]);
    pen.flat(shadeOf(pen), -0.74, -0.48, 1.6, 0.12);
    pen.box(y.wood, -0.8, -0.56, 1.6, 0.13, 0.02);
    drawWorker(pen, y.worker(5), 'stand', [[-0.34, -0.42], [0.34, -0.42]], [0.1, -0.1]);
  },
  // Stirs mortar in a trough
  (pen, y) => {
    pen.flat(shadeOf(pen), -0.42, -1.08, 1.0, 0.68, 0.06);
    pen.box(y.hues[1], -0.5, -1.16, 1.0, 0.68, 0.06);
    pen.box(y.mortar, -0.43, -1.09, 0.86, 0.54, 0.05);
    pen.curve(deep(pen.look, y.mortar, 0.3), 0.022, [[-0.3, -0.8], [-0.1, -0.98], [0.14, -0.86], [0.02, -0.72], [-0.12, -0.8]]);
    pen.line(y.wood, 0.045, [0.22, 0.12], [0.06, -0.82]);
    pen.box(y.metal, -0.1, -0.92, 0.3, 0.1, 0.02);
    drawWorker(pen, y.worker(6), 'stand', [[-0.02, -0.44], [0.24, -0.18]], [0.5, -0.4]);
    pen.blob(light(pen.look, y.sand, 0.5), [[0.66, -0.5], [0.96, -0.56], [1.12, -0.44], [1.1, -0.06], [0.98, 0.0], [0.7, -0.02], [0.62, -0.12]]);
    pen.line(deep(pen.look, y.sand, 0.4), 0.016, [0.7, -0.4], [1.06, -0.44]);
  },
  // Pushes a barrow of sand
  (pen, y) => {
    for (const s of [-1, 1]) pen.line(y.wood, 0.045, [s * 0.3, -0.3], [s * 0.2, -1.2]);
    pen.box(pen.look.ink, -0.055, -1.42, 0.11, 0.3, 0.05);
    pen.form(shadeOf(pen), (c) => c.roundRect(-0.32, -1.1, 0.8, 0.66, 0.1), 0);
    pen.blob(y.hues[0], [[-0.38, -0.56], [-0.32, -1.1], [0, -1.24], [0.32, -1.1], [0.38, -0.56], [0, -0.48]]);
    pen.blob(light(pen.look, y.sand, 0.4), [[-0.29, -0.62], [-0.22, -1.02], [0, -1.12], [0.23, -1.0], [0.29, -0.62], [0, -0.56]]);
    pen.blob(light(pen.look, y.sand, 0.65), [[-0.14, -0.72], [-0.08, -0.94], [0.1, -0.92], [0.12, -0.74]], 0);
    drawWorker(pen, y.worker(7), 'stand', [[-0.3, -0.36], [0.3, -0.36]], [0, 0]);
  },
  // Two of them look at the plan and point to different places
  (pen, y) => {
    pen.flat(shadeOf(pen), -0.44, -0.66, 1.0, 0.68);
    pen.box(near(pen.look, 215, 0.4), -0.5, -0.72, 1.0, 0.68, 0.01);
    pen.stroke(pen.look.pale, 0.016, (c) => {
      c.rect(-0.44, -0.66, 0.88, 0.56);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) {
        c.moveTo(-0.16 + i * 0.29, -0.52 + j * 0.28);
        c.arc(-0.29 + i * 0.29, -0.52 + j * 0.28, 0.13, 0, TAU);
      }
    });
    drawWorker(pen, y.worker(8), 'stand', [[-0.26, -0.1], [0.12, -0.34]], [0.4, -0.2]);
    pen.at(0.08, -0.84, 1, (one) => drawWorker(one, y.worker(9), 'stand', [[-0.36, -0.16], [0.22, -0.3]], [0.5, -0.2]), Math.PI);
  },
];

function drawCat(pen: Pen, fur: string, patch: string) {
  pen.form(shadeOf(pen), (c) => c.ellipse(0.06, 0.12, 0.2, 0.42, 0, 0, TAU), 0);
  pen.limb(fur, [[0, 0.38], [0.12, 0.6], [0.0, 0.8], [0.12, 0.96]], [0.05, 0.05, 0.045, 0.03]);
  for (const [x, yy] of [[-0.15, -0.2], [0.17, -0.06], [-0.17, 0.3], [0.15, 0.4]]) pen.ball(fur, x, yy, 0.06, 0.09);
  pen.blob(fur, [[-0.15, -0.16], [0, -0.24], [0.15, -0.16], [0.17, 0.12], [0.18, 0.36], [0, 0.46], [-0.18, 0.36], [-0.17, 0.12]]);
  for (const k of [-0.04, 0.1, 0.24]) pen.curve(patch, 0.045, [[-0.13, k + 0.03], [0, k], [0.13, k + 0.03]]);
  for (const s of [-1, 1]) pen.poly(fur, [[s * 0.03, -0.42], [s * 0.15, -0.54], [s * 0.16, -0.36]]);
  pen.ball(fur, 0, -0.33, 0.165, 0.15);
  pen.facet(patch, [-0.06, -0.46], [0.06, -0.46], [0, -0.34]);
  pen.ball(fur, 0, -0.45, 0.06, 0.045);
  pen.disc(near(pen.look, 8, 0.55), 0, -0.485, 0.02, 0.014);
}

/** On the finished floor */
const RESTERS: readonly Scene[] = [
  // The cat has walked through the mortar
  (pen, y) => {
    for (let i = 0; i < 7; i++) for (const s of [-1, 1]) {
      const at = on(1.15 + i * 0.3, 1.45 - i * 0.16, -0.1, -0.75);
      pen.at(at[0], at[1], 1, (one) => {
        one.disc(y.mortar, s * 0.09, s * 0.07, 0.05, 0.045);
        for (let k = -1; k <= 1; k++) one.disc(y.mortar, s * 0.09 + k * 0.04, s * 0.07 - 0.06 + Math.abs(k) * 0.012, 0.018);
      }, -i * 0.16 - 0.1);
    }
    const fur = distinct(y.tones[0], [near(pen.look, 28, 0.6), pen.look.pale, near(pen.look, 28, 0.25)], 90);
    drawCat(pen, fur, distinct(fur, [near(pen.look, 24, 0.4), pen.look.pale], 60));
  },
  // Tea and a sandwich
  (pen, y) => {
    pen.box(y.wood, -0.3, -0.1, 0.6, 0.34, 0.02);
    drawWorker(pen, y.worker(10), 'sit', [[-0.22, -0.34], [0.26, -0.36]], [0.6, -0.5]);
    pen.ball(pen.look.pale, 0.28, -0.44, 0.09);
    pen.disc(near(pen.look, 28, 0.35), 0.28, -0.44, 0.065);
    pen.poly(near(pen.look, 40, 0.75), [[-0.28, -0.42], [-0.08, -0.46], [-0.16, -0.58]]);
    pen.box(y.hues[1], 0.5, -0.26, 0.34, 0.26, 0.04);
    pen.ball(near(pen.look, 10, 0.45), 0.6, -0.13, 0.065);
    pen.ball(near(pen.look, 50, 0.7), 0.73, -0.13, 0.055);
  },
  // Washes the floor until it shines
  (pen, y) => {
    for (const r of [0.2, 0.34, 0.48]) pen.arc(withAlpha(pen.look.pale, 0.55), 0.035, 0.2, -0.62, r, 3.2 + r, 6.6 - r);
    drawWorker(pen, y.worker(11), 'kneel', [[-0.24, -0.46], [0.22, -0.56]], [0, -0.3]);
    pen.box(near(pen.look, 50, 0.7), 0.12, -0.72, 0.22, 0.14, 0.05);
    drawBucket(pen, y.metal, near(pen.look, 200, 0.6), -0.66, -0.1, 0.19);
  },
  // Brings more tiles
  (pen, y) => {
    drawWorker(pen, y.worker(12), 'stand', [[-0.2, -0.3], [0.2, -0.3]], [0.3, -0.3]);
    drawStack(pen, [y.tones[1], y.tones[0], y.tones[2]], 0, -0.36, 0, 6);
  },
  // Pigeons inspect the work
  (pen, y) => {
    for (const [i, [px, py, turn]] of [[-0.4, -0.1, 0.5], [0.05, 0.25, -0.7], [0.4, -0.25, 2.2]].entries()) pen.at(px, py, 0.8, (one) => {
      const coat = i === 1 ? pen.look.pale : near(pen.look, 215, 0.55);
      one.disc(shadeOf(pen), 0.05, 0.06, 0.12, 0.2);
      one.poly(deep(pen.look, coat, 0.3), [[-0.06, 0.14], [0.06, 0.14], [0.09, 0.34], [-0.09, 0.34]]);
      one.ball(coat, 0, 0, 0.12, 0.2);
      for (const s of [-1, 1]) one.limb(deep(pen.look, coat, 0.2), [[s * 0.08, -0.1], [s * 0.1, 0.18]], [0.05, 0.02]);
      one.poly(near(pen.look, 30, 0.6), [[-0.02, -0.3], [0.02, -0.3], [0, -0.36]]);
      one.ball(near(pen.look, 160, 0.4), 0, -0.23, 0.068);
    }, turn);
    for (let i = 0; i < 6; i++) pen.disc(y.hues[0], ...on(0.3 + (i % 3) * 0.1, i * 1.1), 0.02);
  },
];

/** A lemon tree or a palm from above, one unit in radius */
function drawTree(pen: Pen, pot: string, fruit: string, roll: number) {
  const { look } = pen;
  const green = near(look, 130, 0.36);
  pen.disc(shadeOf(pen), 0.16, 0.2, 0.95);
  if (roll < 0.5) {
    pen.ball(pot, 0, 0, 0.42);
    pen.disc(near(look, 28, 0.25), 0, 0, 0.34);
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * TAU + roll * 4;
      const [tip, mid] = [on(0.98, a + 0.16), on(0.55, a)];
      pen.limb(i % 2 ? green : light(look, green, 0.18), [[0, 0], mid, tip], [0.05, 0.13, 0.015]);
      pen.curve(deep(look, green, 0.4), 0.02, [[0, 0], mid, tip]);
    }
    return;
  }
  pen.box(pot, -0.6, -0.6, 1.2, 1.2, 0.08);
  pen.blob(green, Array.from({ length: 18 }, (_, i) => on(i % 2 ? 0.95 : 0.8, (i / 18) * TAU)));
  pen.blob(light(look, green, 0.2), Array.from({ length: 14 }, (_, i) => on(i % 2 ? 0.6 : 0.48, (i / 14) * TAU, -0.1, -0.12)), 0);
  for (let i = 0; i < 9; i++) pen.ball(fruit, ...on(0.2 + ((i * 0.618) % 1) * 0.55, i * 2.4 + roll * 6), 0.1, 0.085, i);
}

// scheme-mode: semantic — bg tints the paths, foregrounds become the glazes of the tiles
export const tileSetterCourtyards: PatternGenerator = {
  name: 'tile-setter-courtyards',
  displayName: 'Tile Setter Courtyards',
  description:
    'Courtyard floors from above, only half laid: glazed octagons, fish scales, herringbone, cubes and sun rings grow out of a chalk plan on bare sand, among kneeling tile setters, mortar tubs, tile stacks, strings and a cat that leaves its footprints.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const progress = getParam(options, paramDefs, 'progress');
    const site = getParam(options, paramDefs, 'site');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstPlan, firstColor, firstSetter, firstPlanner, firstRester] = rolls(forkRand(rand), 7);
    const courtAt = forkPlaces(rand);
    const tileAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.003);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[1], look.brights[0], look.brights[2]] : look.brights;

    const stone = look.night ? toned(look, lerpColor(bg, near(look, 40, 0.4), 0.3), 0.3) : light(look, near(look, 40, 0.7), 0.62);
    const sand = look.single ? lerpColor(ink, pale, look.night ? 0.3 : 0.56) : toned(look, lerpColor(near(look, 40, 0.5), stone, 0.35), look.night ? 0.36 : 0.62);
    const chalk = light(look, pale, 0.5);
    const mortar = lerpColor(sand, pale, 0.42);
    const metal = lerpColor(ink, pale, 0.72);
    const wood = near(look, 30, 0.5);

    const [w, h, b] = [0.4, 0.285, 0.042];
    const gap = 0.115;
    const [across, down] = [(w + b) * 2 + gap, (h + b) * 2 + gap];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    // Paths of big slabs between the courts
    pen.flat(stone, -halfX, -halfY, halfX * 2, halfY * 2);
    const slab = across / 9;
    pen.stroke(lerpColor(stone, ink, 0.2), 0.0035, (c) => {
      for (let j = Math.floor((-halfY - offY) / slab); j * slab + offY < halfY; j++) {
        c.moveTo(-halfX, j * slab + offY);
        c.lineTo(halfX, j * slab + offY);
        for (let i = Math.floor((-halfX - offX) / slab) - 1; i * slab + offX < halfX; i++) {
          const x = (i + (j & 1 ? 0.5 : 0)) * slab + offX;
          c.moveTo(x, j * slab + offY);
          c.lineTo(x, (j + 1) * slab + offY);
        }
      }
    });

    const workerOf = (roll: number, ground: string) => (seed: number): Worker => {
      const at = (k: number) => (roll * 97 + seed * 0.618 + k * 0.377) % 1;
      const skin = pick(look.skins, at(1));
      const turn = Math.floor(at(2) * colors.length);
      const cloth = [...colors.slice(turn), ...colors.slice(0, turn), pale, ink];
      const top = distinct(skin, [...cloth.filter((color) => apart(ground, color) >= 80), pale, ink], 95);
      const low = distinct(top, [pick([near(look, 220, 0.3), deep(look, colors[turn], 0.5), ink], at(3)), ink, pale], 70);
      const hair = pick(look.hairs, at(4));
      const style = wrap(Math.floor(roll * 6) + seed, 6);
      const hat = style === 0 ? (look.single ? light(look, colors[0], 0.6) : toned(look, near(look, 46, 0.7), 0.74)) : distinct(top, [colors[wrap(turn + 1, colors.length)], ...colors, pale], 90);
      return { skin, hair, top, low, trim: distinct(top, [low, pale, ink], 80), shoe: near(look, 28, 0.18), hat, style };
    };

    const rows = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    for (let row = rows[0]; row <= rows[1]; row++) {
      const cy = (row + 0.5) * down + offY;
      const slide = offX + wrap(row, 2) * across * 0.42;
      for (let col = Math.floor((-halfX - slide) / across) - 1; col * across + slide < halfX + across; col++) {
        const cx = (col + 0.5) * across + slide;
        if (Math.abs(cx) > halfX + across * 0.55 || Math.abs(cy) > halfY + down * 0.55) continue;
        const [turnRoll, shareRoll, wearRoll, planRoll, s1, s2, along, roll, helper, rest] = rolls(courtAt(row, col), 10);
        const serial = col + row * 3;
        const plan = wrap(serial + Math.floor(firstPlan * PLANS.length), PLANS.length);
        const hue = wrap(serial * 2 + Math.floor(firstColor * 7), colors.length);
        const main = colors[hue];
        const second = distinct(main, [...colors.slice(hue + 1), ...colors.slice(0, hue), pale], 100);
        const dark = distinct(second, [ink, deep(look, main, 0.6)], 60);
        const tones = [main, second, distinct(main, [light(look, main, 0.86), pale, ink], 110), planRoll < 0.6 ? dark : distinct(main, [deep(look, second, 0.5), ink], 60)];
        // From the laid corner towards the bare one
        const turn = turnRoll * TAU;
        const [dx, dy] = [Math.cos(turn), Math.sin(turn)];
        const span = Math.abs(dx) * (w + b) + Math.abs(dy) * (h + b);
        const share = Math.min(1.06, progress * (0.66 + shareRoll * 0.68));
        const edge = -span + share * span * 2;
        const plot = edge + 0.42;

        const jitter = tileAt(row, col);
        interface Tile { points: Dot[]; tone: number; shade: number; inlays: { tone: number; points: Dot[] }[]; crack: boolean }
        const sort = (area: { w: number; h: number }) => {
          const [laid, planned]: [Tile[], Dot[][]] = [[], []];
          let last: Tile | undefined;
          let drawn = false;
          const lay: Lay = (tone, points, inlay) => {
            if (inlay) {
              if (last) last.inlays.push({ tone, points });
              else if (drawn) planned.push(points);
              return;
            }
            const [a, fault] = [jitter(), jitter()];
            last = undefined;
            drawn = false;
            let [x, y] = [0, 0];
            for (const point of points) {
              x += point[0] / points.length;
              y += point[1] / points.length;
            }
            if (Math.abs(x) > area.w || Math.abs(y) > area.h) return;
            const far = x * dx + y * dy + (a - 0.5) * 0.035;
            if (far < edge) {
              last = { points, tone: fault > 0.985 ? (tone + 1) % 4 : tone, shade: Math.floor(a * 3), inlays: [], crack: fault < 0.02 };
              laid.push(last);
            } else if (far < plot) {
              drawn = true;
              planned.push(points);
            }
          };
          return { laid, planned, lay };
        };
        const floor = sort({ w: w + 0.1 * tileSize, h: h + 0.1 * tileSize });
        PLANS[plan](w, h, 0.112 * tileSize, floor.lay);
        const band = sort({ w: w + b, h: h + b });
        layBorder(w, h, b, band.lay);

        pen.at(cx, cy, 1, (yard) => {
          const [ow, oh] = [w + b, h + b];
          // Kerb and sand
          yard.box(lerpColor(stone, pale, 0.35), -ow - 0.013, -oh - 0.013, ow * 2 + 0.026, oh * 2 + 0.026, 0.008);
          yard.flat(sand, -ow, -oh, ow * 2, oh * 2);
          yard.form(lerpColor(sand, ink, 0.16), (c) => {
            for (let i = 0; i < 46; i++) oval(c, (((i * 0.618 + roll) % 1) - 0.5) * ow * 1.96, (((i * 0.755 + s1) % 1) - 0.5) * oh * 1.94, 0.0022 + (i % 3) * 0.0013);
          }, 0);
          yard.form(lerpColor(sand, pale, 0.3), (c) => {
            for (let i = 0; i < 30; i++) oval(c, (((i * 0.618 + s2) % 1) - 0.5) * ow * 1.96, (((i * 0.755 + roll) % 1) - 0.5) * oh * 1.94, 0.003);
          }, 0);

          const trace = (c: Ctx, points: readonly Dot[], shrink = 0) => {
            if (!shrink) {
              points.forEach((point, i) => (i ? c.lineTo(...point) : c.moveTo(...point)));
              return c.closePath();
            }
            let [x, y, r] = [0, 0, 0];
            for (const point of points) {
              x += point[0] / points.length;
              y += point[1] / points.length;
            }
            for (const point of points) r += Math.hypot(point[0] - x, point[1] - y) / points.length;
            const k = 1 - shrink / r;
            points.forEach((point, i) => {
              const at: Dot = [x + (point[0] - x) * k, y + (point[1] - y) * k];
              if (i) c.lineTo(...at);
              else c.moveTo(...at);
            });
            c.closePath();
          };
          const joint = Math.max(0.0032, 0.9 / unit);
          const layer = ({ laid, planned }: { laid: Tile[]; planned: Dot[][] }, clip: (c: Ctx) => void) => yard.clip(clip, () => {
            yard.stroke(withAlpha(chalk, 0.85), 0.0034, (c) => {
              for (const points of planned) trace(c, points);
            });
            // Thickness, then the bed of mortar, then the tiles
            for (const [ox1, oy1, color] of [[0.009, 0.013, shadeOf(pen)], [0.003, 0.0065, lerpColor(mortar, ink, 0.45)]] as const) yard.at(ox1, oy1, 1, (one) => one.form(color, (c) => {
              for (const { points } of laid) trace(c, points);
            }, 0));
            yard.form(mortar, (c) => {
              for (const { points } of laid) trace(c, points);
            }, 0);
            for (let tone = 0; tone < 4; tone++) for (let shade = 0; shade < 3; shade++) yard.form(lerpColor(tones[tone], shade ? ink : pale, [0.07, 0.01, 0.08][shade]), (c) => {
              for (const tile of laid) if (tile.tone === tone && tile.shade === shade) trace(c, tile.points, joint);
            }, 0);
            for (let tone = 0; tone < 4; tone++) yard.form(tones[tone], (c) => {
              for (const { inlays } of laid) for (const inlay of inlays) if (inlay.tone === tone) trace(c, inlay.points, inlay.points.length > 5 ? 0 : joint * 0.4);
            }, 0);
            yard.stroke(lerpColor(ink, pale, 0.2), 0.0024, (c) => {
              for (const { points, crack } of laid) if (crack) {
                const [p, q, r] = [points[0], points[Math.floor(points.length / 2)], points[1]];
                c.moveTo(...p);
                c.lineTo(mix(p[0], q[0], 0.4) + (r[0] - p[0]) * 0.12, mix(p[1], q[1], 0.4) + (r[1] - p[1]) * 0.12);
                c.lineTo(mix(p[0], q[0], 0.6), mix(p[1], q[1], 0.6));
                c.lineTo(...q);
              }
            });
            // Light on the glaze
            if (unit * tileSize > 150) yard.stroke(withAlpha(pale, 0.42), 0.0032, (c) => {
              for (const { points } of laid) {
                let best = 0;
                let score = -9;
                points.forEach((p, i) => {
                  const q = points[(i + 1) % points.length];
                  const value = -(p[0] + q[0]) - (p[1] + q[1]) * 1.4;
                  if (value > score) [best, score] = [i, value];
                });
                const [p, q] = [points[best], points[(best + 1) % points.length]];
                const m = points.reduce((sum, point) => [sum[0] + point[0] / points.length, sum[1] + point[1] / points.length], [0, 0]);
                const at = (point: Dot): Dot => [mix(point[0], m[0], 0.24), mix(point[1], m[1], 0.24)];
                c.moveTo(...between(at(p), at(q), 0.12));
                c.lineTo(...between(at(p), at(q), 0.7));
              }
            });
          });
          layer(band, (c) => c.rect(-ow, -oh, ow * 2, oh * 2));
          layer(floor, (c) => c.rect(-w, -h, w * 2, h * 2));

          // People; the smallest courts keep at least one
          const hues = [main, second, ...colors].map((color) => distinct(sand, [color, ...colors, ink], 70));
          const yardOf = (seed: number, ground: string): Yard => ({ tones, mortar, chalk, metal, wood, sand, hues, worker: workerOf((wearRoll + seed * 0.37) % 1, ground), roll });
          const size = 0.165;
          const taken: Dot[] = [];
          /** Nobody works on somebody else's hands */
          const free = ([x, y]: Dot) => taken.every(([x2, y2]) => Math.hypot(x - x2, y - y2) > 0.235);
          const inside = (x: number, y: number, margin: number) => Math.abs(x) <= ow - margin && Math.abs(y) <= oh - margin;
          const face = Math.atan2(-dx, dy);
          const spot = (far: number, side: number): Dot => [dx * far - dy * side, dy * far + dx * side];
          if (share < 0.97) {
            const far = edge + 0.1;
            // A string marks the next row
            const ends = [-1, 1].map((s) => {
              let k = 0;
              while (k < 0.6 && inside(...spot(edge + 0.055, s * (k + 0.01)), 0.012)) k += 0.01;
              return spot(edge + 0.055, s * k);
            });
            yard.line(hues[1], 0.004, ends[0], ends[1]);
            for (const [x, y] of ends) yard.ball(wood, x, y, 0.009);
            // Setters side by side along the edge
            const places = [-0.42, -0.14, 0.14, 0.42].map((s) => s + (along - 0.5) * 0.12).filter((s) => inside(...spot(far, s), 0.055));
            const wanted = places.length > 2 ? places.filter((_, i) => i % 2 === (rest < 0.5 ? 0 : 1)) : places.slice(0, 1);
            wanted.forEach((side, i) => {
              if (i > 0 && helper > site * 1.1) return;
              taken.push(spot(far, side));
              yard.at(...spot(far, side), size, (one) => SETTERS[wrap(serial + i * 2 + Math.floor(firstSetter * 4), 4)](one, yardOf(i, sand)), face, false, 0.018);
            });
            // Someone on the open ground, as far from the edge as there is room
            const back = spot(Math.min(span * 0.62, edge + 0.42), (along - 0.5) * 0.3);
            const place: Dot = [Math.max(-ow + 0.15, Math.min(ow - 0.15, back[0])), Math.max(-oh + 0.14, Math.min(oh - 0.14, back[1]))];
            if (place[0] * dx + place[1] * dy > edge + 0.24 && free(place) && s1 < 0.25 + site * 0.8) yard.at(...place, size, (one) => PLANNERS[wrap(serial * 2 + Math.floor(firstPlanner * 5), 5)](one, yardOf(3, sand)), Math.atan2(place[0], -place[1]) + Math.PI + (s2 - 0.5), false, 0.018);
          }
          // Someone or something on the finished floor
          const front = spot(Math.max(-span * 0.55, edge - 0.36), (0.5 - along) * 0.34);
          const place: Dot = [Math.max(-ow + 0.13, Math.min(ow - 0.13, front[0])), Math.max(-oh + 0.13, Math.min(oh - 0.13, front[1]))];
          if (place[0] * dx + place[1] * dy < edge - 0.13 && free(place) && s2 < 0.2 + site * 0.8) yard.at(...place, size, (one) => RESTERS[wrap(serial * 2 + (row & 1) + Math.floor(firstRester * 5), 5)](one, yardOf(5, main)), roll * TAU, false, 0.018);
        });
      }
    }

    // Trees where the paths meet
    for (let row = rows[0]; row <= rows[1] + 1; row++) {
      const y = row * down + offY;
      const slide = offX + wrap(row, 2) * across * 0.42;
      for (let col = Math.floor((-halfX - slide) / across) - 1; col * across + slide < halfX + across; col++) {
        const [kind, there, size, pot, second] = rolls(treeAt(row, col), 5);
        for (const [k, dx] of [[0, 0], [1, 0.5]]) {
          if ((k ? second : there) > 0.35 + site * 0.5) continue;
          pen.at(col * across + slide + dx * across, y, k ? 0.062 : 0.088 + size * 0.02, (one) => drawTree(one, pick(colors, pot), distinct(near(look, 130, 0.36), [near(look, 48, 0.7), pale], 80), (kind + k * 0.5) % 1), kind * 6, false, 0.035);
        }
      }
    }
    ctx.restore();
  },
};
