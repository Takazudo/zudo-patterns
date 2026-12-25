import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs = [
  { key: 'rhinoSize', label: 'Rhino Size', type: 'slider', min: 0.75, max: 1.45, step: 0.05, defaultValue: 1 },
  { key: 'swirl', label: 'Swirl', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { key: 'treatments', label: 'Treatments', type: 'slider', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
] satisfies ParamDef[];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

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
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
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
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#2a2224', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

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

/** Points along a smooth line, with a half width at each of them. */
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

/** Outline of an arm, a neck or a tail: half widths at each point, round ends */
const limbOf = (points: readonly Dot[], widths: readonly number[], steps = 6): Trace => (ctx) => {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  spots.forEach(([x, y, w], i) => {
    const [px, py] = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const [x1, y1, w1] = spots[last];
  ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const [x, y, w] = spots[i];
    ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
  }
  const [x0, y0, w0] = spots[0];
  ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  ctx.closePath();
};

const blobOf = (points: readonly Dot[]): Trace => (ctx) => traceSmooth(ctx, points);

const ballOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

const boxOf = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);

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
  /** One shape made of one or more outlines: the rim goes round all of them together. */
  form(color: string | CanvasGradient, traces: Trace | readonly Trace[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const list = typeof traces === 'function' ? [traces] : traces;
    if (rim > 0) {
      // Round corners cost much and do not show on small things
      ctx.lineJoin = pixel < 60 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      for (const trace of list) {
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    for (const trace of list) {
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, polyOf(points), rim);
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, blobOf(points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim?: number) {
    this.form(color, limbOf(points, widths, this.pixel > 70 ? 6 : 3), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
  }
  patch(color: string, points: readonly Dot[]) {
    this.form(color, blobOf(points), 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point))));
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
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
  clip(traces: Trace | readonly Trace[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const trace of typeof traces === 'function' ? [traces] : traces) trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── Marbled mud ────────────────────────────────
// The mud is a stack of bands. Every body that lies down pushes the bands aside like a drop in a marbling bath, every swimmer pulls them along, and whirls roll them up.
// To paint a place, all these moves are undone, last one first, and the band that was there at the beginning gives the tone.

interface Drop { x: number; y: number; rx: number; ry: number }
interface Whirl { x: number; y: number; r: number; turn: number }
/** Someone swam from here into the direction of `angle` */
interface Wake { x: number; y: number; angle: number; long: number; wide: number; pull: number }

/** Sorts moves into large squares, so that a place only looks at the moves around it. Their order stays the same. */
function around<T extends { x: number; y: number }>(list: readonly T[], reach: (item: T) => number): (x: number, y: number) => readonly T[] {
  const side = 1.5;
  const squares = new Map<number, T[]>();
  return (x, y) => {
    const [i, j] = [Math.floor(x / side), Math.floor(y / side)];
    const key = i * 4096 + j;
    let found = squares.get(key);
    if (!found) {
      const [cx, cy] = [(i + 0.5) * side, (j + 0.5) * side];
      found = list.filter((item) => Math.max(Math.abs(item.x - cx), Math.abs(item.y - cy)) < reach(item) + side);
      squares.set(key, found);
    }
    return found;
  };
}

function mudField(drops: readonly Drop[], whirls: readonly Whirl[], wakes: readonly Wake[], own: readonly number[], rough: number) {
  const far = 9;
  const dropsAt = around(drops, ({ rx }) => rx * 3);
  const wakesAt = around(wakes, ({ long }) => long);
  const whirlsAt = around(whirls, ({ r }) => r * 2.5);
  return (px: number, py: number): number => {
    let [x, y] = [px, py];
    for (const { x: cx, y: cy, rx, ry } of dropsAt(px, py)) {
      const [u, v] = [(x - cx) / rx, (y - cy) / ry];
      const d = u * u + v * v;
      if (d >= far) continue;
      const near = Math.max(1.0001, d);
      const fade = 1 - (near - 1) / (far - 1);
      const pull = Math.sqrt(1 - (fade * fade) / near);
      [x, y] = [cx + u * rx * pull, cy + v * ry * pull];
    }
    for (const { x: cx, y: cy, angle, long, wide, pull } of wakesAt(px, py)) {
      const [dx, dy] = [x - cx, y - cy];
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      const t = (dx * cos + dy * sin) / long;
      const v = (dy * cos - dx * sin) / wide;
      if (t < -1 || t > 1 || v * v > 5) continue;
      const by = pull * Math.exp(-v * v * 1.4) * (1 - (v * v) / 5) * (1 - t * t) ** 2;
      [x, y] = [x - cos * by, y - sin * by];
    }
    for (const { x: cx, y: cy, r, turn } of whirlsAt(px, py)) {
      const [dx, dy] = [x - cx, y - cy];
      const d = (dx * dx + dy * dy) / (r * r);
      if (d >= 6) continue;
      const a = turn * Math.exp(-d * 1.3) * (1 - d / 6) ** 2;
      const [cos, sin] = [Math.cos(a), Math.sin(a)];
      [x, y] = [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
    }
    return y * 10.5 + rough * (1.5 * Math.sin(x * 1.9 + own[0] * TAU + 1.2 * Math.sin(y * 1.6 + own[1] * TAU)) + 0.8 * Math.sin(x * 3.7 - y * 1.7 + own[2] * TAU)) + 0.35 * Math.sin(x * 6.1 + y * 2.3 + own[3] * TAU);
  };
}

/** Paints all bands of a field, from the lowest to the highest, as smooth shapes. Level k lies near `gap * k / 2`. */
function paintBands(ctx: Ctx, field: (x: number, y: number) => number, w: number, h: number, step: number, gap: number, levelAt: (k: number) => number, toneAt: (k: number) => string) {
  const [i0, j0] = [Math.floor(-w / step) - 1, Math.floor(-h / step) - 1];
  const [cols, rows] = [Math.ceil(w / step) + 1 - i0, Math.ceil(h / step) + 1 - j0];
  const values = new Float64Array((cols + 1) * (rows + 1));
  const [lows, highs] = [new Float64Array(rows + 1).fill(Infinity), new Float64Array(rows + 1).fill(-Infinity)];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const v = field((i0 + i) * step, (j0 + j) * step);
    values[j * (cols + 1) + i] = v;
    if (v < lows[j]) lows[j] = v;
    if (v > highs[j]) highs[j] = v;
  }
  const [low, high] = [Math.min(...lows), Math.max(...highs)];
  const first = Math.floor(low / gap - 1) * 2;
  ctx.fillStyle = toneAt(first);
  ctx.fillRect(-w, -h, w * 2, h * 2);
  let open = false;
  const to = (x: number, y: number) => {
    if (open) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    open = true;
  };
  for (let k = first + 1; k < (high / gap + 1) * 2; k++) {
    const level = levelAt(k) * gap;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) {
      const y = (j0 + j) * step;
      if (Math.max(highs[j], highs[j + 1]) <= level) continue;
      if (Math.min(lows[j], lows[j + 1]) > level) {
        ctx.rect(i0 * step, y, cols * step, step);
        continue;
      }
      const [up, down] = [j * (cols + 1), (j + 1) * (cols + 1)];
      // Whole cells above the level are one long box, cells on the border are cut.
      let run = -1;
      for (let i = 0; i <= cols; i++) {
        const end = i === cols;
        const a = end ? -1 : values[up + i] - level;
        const b = end ? -1 : values[up + i + 1] - level;
        const c = end ? -1 : values[down + i + 1] - level;
        const d = end ? -1 : values[down + i] - level;
        if (a > 0 && b > 0 && c > 0 && d > 0) {
          if (run < 0) run = i;
          continue;
        }
        if (run >= 0) ctx.rect((i0 + run) * step, y, (i - run) * step, step);
        run = -1;
        if (a <= 0 && b <= 0 && c <= 0 && d <= 0) continue;
        const x = (i0 + i) * step;
        open = false;
        if (a > 0) to(x, y);
        if (a > 0 !== b > 0) to(x + (step * a) / (a - b), y);
        if (b > 0) to(x + step, y);
        if (b > 0 !== c > 0) to(x + step, y + (step * b) / (b - c));
        if (c > 0) to(x + step, y + step);
        if (c > 0 !== d > 0) to(x + (step * d) / (d - c), y + step);
        if (d > 0) to(x, y + step);
        if (d > 0 !== a > 0) to(x, y + (step * a) / (a - d));
        ctx.closePath();
      }
    }
    ctx.fillStyle = toneAt(k);
    ctx.fill();
  }
}

// ── Rhinos. A body is about one unit long, the mud is at y = 0.

interface Coat {
  skin: string;
  fold: string;
  soft: string;
  horn: string;
  nail: string;
  /** Dry mud on the back, and its cracks */
  crust: string;
  crack: string;
}

type Eye = 'open' | 'closed' | 'cucumber' | 'sly';

/** Dry mud with cracks, inside the outline of the body */
function drawCrust(pen: Pen, body: Trace, coat: Coat, area: readonly Dot[], own: number) {
  pen.clip(body, () => {
    pen.patch(coat.crust, area);
    if (pen.pixel < 90) return;
    pen.clip(blobOf(area), () => {
      const node = (i: number, j: number): Dot => [(i + (j % 2) / 2 + 0.5 * frac(own * 7 + i * 0.618 + j * 0.37)) * 0.072 - 0.6, (j + 0.5 * frac(own * 5 + i * 0.41 + j * 0.73)) * 0.058 - 0.5];
      pen.stroke(coat.crack, 0.0055, (c) => {
        for (let j = 0; j < 14; j++) for (let i = 0; i < 17; i++) {
          c.moveTo(...node(i, j));
          c.lineTo(...node(i + 1, j));
          c.moveTo(...node(i, j));
          c.lineTo(...node(i, j + 1));
        }
      });
    });
  });
}

function drawSlice(pen: Pen, x: number, y: number, r: number, turn = 0) {
  const { look } = pen;
  const green = near(look, 135, 0.5);
  pen.ball(green, x, y, r, r * 0.92, turn);
  pen.disc(light(look, green, 0.72), x, y, r * 0.8, r * 0.73, turn);
  for (let k = 0; k < 5; k++) pen.disc(light(look, green, 0.25), ...polar(r * 0.42, (k / 5) * TAU + turn, x, y), r * 0.13, r * 0.07, (k / 5) * TAU + turn);
}

function drawEye(pen: Pen, x: number, y: number, r: number, eye: Eye, coat: Coat) {
  const { ink, pale } = pen.look;
  if (eye === 'cucumber') drawSlice(pen, x, y, r * 2.3, 0.4);
  else if (eye === 'closed') {
    pen.curve(ink, r * 0.55, [[x - r * 1.2, y - r * 0.2], [x, y + r * 0.6], [x + r * 1.2, y - r * 0.2]]);
    pen.curve(coat.fold, r * 0.3, [[x - r * 1.3, y - r * 1.4], [x, y - r * 1.8], [x + r * 1.3, y - r * 1.2]]);
  } else {
    pen.ball(pale, x, y, r * 1.35, r * 1.2, 0, pen.rim * 0.7);
    pen.disc(ink, x + (eye === 'sly' ? r * 0.5 : r * 0.15), y + r * 0.1, r * 0.78, r * 0.88);
    pen.form(coat.skin, (c) => {
      c.moveTo(x - r * 1.7, y - r * (eye === 'sly' ? 0 : 0.5));
      c.quadraticCurveTo(x, y - r * (eye === 'sly' ? 0.4 : 0.9), x + r * 1.7, y - r * (eye === 'sly' ? 0 : 0.5));
      c.quadraticCurveTo(x, y - r * 2.6, x - r * 1.7, y - r * (eye === 'sly' ? 0 : 0.5));
      c.closePath();
    }, pen.rim * 0.7);
  }
}

/** What a rhino wears on its head: 1 turban, 2 folded towel, 3 shower cap, 4 flower */
function drawHeadwear(pen: Pen, kind: number, color: string, wide: number) {
  const { look } = pen;
  const cloth = light(look, color, 0.55);
  if (kind === 1) {
    pen.form(cloth, blobOf([[-wide, 0.02], [-wide * 1.12, -0.07], [-wide * 0.7, -0.17], [0, -0.205], [wide * 0.8, -0.16], [wide * 1.12, -0.06], [wide, 0.02], [0, 0.0]]));
    for (const [x0, x1, y1] of [[-0.9, -0.25, -0.19], [-0.45, 0.3, -0.18], [0.05, 0.75, -0.14], [0.55, 1.02, -0.08]]) pen.curve(deep(look, cloth, 0.28), 0.008, [[x0 * wide, 0.0], [((x0 + x1) / 2 - 0.08) * wide, y1 * 0.5], [x1 * wide, y1]]);
    pen.ball(color, wide * 0.1, -0.2, 0.034, 0.026);
  } else if (kind === 2) {
    pen.box(cloth, -wide * 0.8, -0.055, wide * 1.6, 0.034, 0.012);
    pen.box(cloth, -wide * 0.76, -0.028, wide * 1.5, 0.034, 0.012);
    pen.line(color, 0.009, [wide * 0.3, -0.05], [wide * 0.3, 0.0]);
    pen.line(color, 0.009, [wide * 0.44, -0.05], [wide * 0.44, 0.0]);
  } else if (kind === 3) {
    pen.form(cloth, blobOf([[-wide * 1.05, 0.0], [-wide * 1.05, -0.1], [-wide * 0.4, -0.17], [wide * 0.4, -0.17], [wide * 1.05, -0.1], [wide * 1.05, 0.0]]));
    for (const [x, y] of [[-0.6, -0.08], [-0.15, -0.13], [0.3, -0.09], [0.7, -0.1], [0.05, -0.045]]) pen.disc(color, x * wide, y, 0.013);
    for (let k = 0; k < 7; k++) pen.ball(color, mix(-1.05, 1.05, k / 6) * wide, 0.004, wide * 0.19, 0.014, 0, pen.rim * 0.7);
  } else if (kind === 4) drawPetals(pen, color, 0.02, -0.03, 0.062);
}

function drawPetals(pen: Pen, color: string, x: number, y: number, r: number) {
  const { look } = pen;
  for (let k = 0; k < 6; k++) pen.ball(light(look, color, 0.25), ...polar(r * 0.62, (k / 6) * TAU, x, y), r * 0.46, r * 0.34, (k / 6) * TAU, pen.rim * 0.7);
  pen.disc(near(look, 45, 0.76), x, y, r * 0.3);
}

/** A head from the side that looks to the right; the neck is at the origin */
function drawSideHead(pen: Pen, coat: Coat, eye: Eye, wear: number, color: string, mask: string | null, smile = 0.4) {
  const { look } = pen;
  const { skin, fold, soft, horn } = coat;
  const ear = (dx: number, tone: string) => {
    pen.form(tone, blobOf([[dx - 0.03, -0.1], [dx - 0.062, -0.185], [dx - 0.035, -0.25], [dx + 0.012, -0.2], [dx + 0.03, -0.11]]));
    pen.patch(lerpColor(tone, near(look, 350, 0.6), 0.45), [[dx - 0.018, -0.13], [dx - 0.04, -0.185], [dx - 0.032, -0.22], [dx - 0.004, -0.18]]);
  };
  ear(0.085, deep(look, skin, 0.16));
  // Two horns
  pen.form(horn, (c) => {
    c.moveTo(0.265, -0.05);
    c.bezierCurveTo(0.33, -0.12, 0.35, -0.18, 0.345, -0.285);
    c.bezierCurveTo(0.42, -0.2, 0.425, -0.08, 0.385, 0.0);
    c.closePath();
  });
  pen.form(horn, (c) => {
    c.moveTo(0.165, -0.075);
    c.bezierCurveTo(0.2, -0.11, 0.215, -0.13, 0.215, -0.185);
    c.bezierCurveTo(0.25, -0.14, 0.255, -0.09, 0.245, -0.045);
    c.closePath();
  });
  for (const [x0, y0, x1, y1] of [[0.315, -0.065, 0.4, -0.04], [0.335, -0.11, 0.405, -0.09]]) pen.curve(deep(look, horn, 0.3), 0.006, [[x0, y0], [(x0 + x1) / 2, y0 + 0.012], [x1, y1]]);
  const shape = blobOf([[-0.06, -0.12], [0.03, -0.128], [0.12, -0.1], [0.2, -0.066], [0.29, -0.055], [0.375, -0.012], [0.402, 0.052], [0.372, 0.096], [0.31, 0.1], [0.22, 0.13], [0.1, 0.155], [-0.05, 0.16]]);
  pen.form(skin, shape);
  pen.clip(shape, () => {
    if (mask) pen.patch(mask, [[0.06, -0.12], [0.2, -0.08], [0.32, -0.05], [0.36, 0.0], [0.33, 0.055], [0.22, 0.07], [0.1, 0.09], [0.05, 0.0]]);
    pen.patch(soft, [[0.28, 0.115], [0.36, 0.08], [0.42, 0.07], [0.4, 0.13], [0.2, 0.18], [0.08, 0.18], [0.16, 0.13]]);
    pen.patch(skin, [[-0.1, -0.14], [0.0, -0.14], [0.01, 0.17], [-0.1, 0.17]]);
  });
  ear(-0.005, skin);
  pen.curve(fold, 0.008, [[0.02, 0.15], [0.055, 0.09], [0.045, 0.035]]);
  pen.curve(fold, 0.008, [[-0.035, -0.09], [-0.012, 0.0], [-0.03, 0.12]]);
  for (const y of [0.034, 0.052]) pen.curve(fold, 0.005, [[0.125, y], [0.155, y + 0.008], [0.185, y]]);
  pen.disc(look.ink, 0.365, 0.02, 0.0125, 0.009, 0.7);
  pen.curve(look.ink, 0.008, [[0.385, 0.076], [0.33, 0.088], [0.265, 0.08], [0.225, 0.08 - smile * 0.07]]);
  drawEye(pen, 0.152, 0.004, 0.0165, eye, coat);
  if (wear) pen.at(0.045, -0.115, 1, (p) => drawHeadwear(p, wear, color, 0.105), 0.16);
}

/** A head from the front, about 0.4 tall, with its middle at the origin */
function drawFrontHead(pen: Pen, coat: Coat, eye: Eye, wear: number, color: string, mask: string | null) {
  const { look } = pen;
  const { skin, fold, soft, horn } = coat;
  for (const s of [-1, 1]) {
    pen.form(skin, blobOf([[s * 0.085, -0.13], [s * 0.115, -0.22], [s * 0.165, -0.265], [s * 0.195, -0.2], [s * 0.165, -0.12]]));
    pen.patch(lerpColor(skin, near(look, 350, 0.6), 0.45), [[s * 0.12, -0.145], [s * 0.135, -0.2], [s * 0.165, -0.23], [s * 0.176, -0.19], [s * 0.155, -0.14]]);
  }
  const shape = blobOf([[0, -0.165], [0.1, -0.15], [0.148, -0.07], [0.135, 0.02], [0.15, 0.09], [0.135, 0.165], [0.06, 0.205], [-0.06, 0.205], [-0.135, 0.165], [-0.15, 0.09], [-0.135, 0.02], [-0.148, -0.07], [-0.1, -0.15]]);
  pen.form(skin, shape);
  pen.clip(shape, () => {
    if (mask) pen.patch(mask, [[0, -0.145], [0.095, -0.12], [0.13, -0.04], [0.11, 0.05], [0.085, 0.1], [-0.085, 0.1], [-0.11, 0.05], [-0.13, -0.04], [-0.095, -0.12]]);
    pen.patch(soft, [[-0.11, 0.17], [0, 0.145], [0.11, 0.17], [0.08, 0.23], [-0.08, 0.23]]);
  });
  for (const s of [-1, 1]) {
    pen.disc(look.ink, s * 0.078, 0.112, 0.0155, 0.0115, s * -0.5);
    pen.curve(fold, 0.006, [[s * 0.135, 0.03], [s * 0.1, 0.045], [s * 0.075, 0.03]]);
    drawEye(pen, s * 0.095, -0.045, 0.0175, eye, coat);
  }
  pen.curve(look.ink, 0.008, [[-0.075, 0.15], [-0.035, 0.168], [0, 0.16], [0.035, 0.168], [0.075, 0.15]]);
  // The horns point at us and up
  pen.form(horn, blobOf([[-0.026, -0.065], [0, -0.155], [0.026, -0.065], [0, -0.045]]));
  pen.form(horn, (c) => {
    c.moveTo(-0.05, 0.098);
    c.bezierCurveTo(-0.045, 0.0, -0.02, -0.06, 0.006, -0.115);
    c.bezierCurveTo(0.024, -0.05, 0.047, 0.01, 0.05, 0.098);
    c.quadraticCurveTo(0, 0.125, -0.05, 0.098);
    c.closePath();
  });
  for (const [y, r] of [[0.07, 0.034], [0.04, 0.028]]) pen.curve(deep(look, horn, 0.3), 0.006, [[-r, y], [0, y + 0.012], [r, y]]);
  if (wear) pen.at(0, -0.145, 1, (p) => drawHeadwear(p, wear, color, 0.125));
}

/** A short leg with three nails */
function drawLeg(pen: Pen, coat: Coat, from: Dot, to: Dot, wide = 0.07) {
  const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const middle = between(from, to, 0.55);
  pen.form(coat.skin, limbOf([from, middle, to], [wide * 1.15, wide * 0.85, wide]));
  pen.curve(coat.fold, 0.007, [polar(wide * 0.8, a - Math.PI / 2, ...middle), polar(wide * 0.18, a, ...middle), polar(wide * 0.8, a + Math.PI / 2, ...middle)]);
  for (const v of [-0.6, 0, 0.6]) pen.ball(coat.nail, ...polar(wide * 0.86, a + v, ...to), wide * 0.29, wide * 0.23, a + v + Math.PI / 2, pen.rim * 0.7);
}

const TORSO: readonly Dot[] = [[-0.47, 0.06], [-0.5, -0.09], [-0.42, -0.22], [-0.27, -0.275], [-0.08, -0.262], [0.06, -0.25], [0.19, -0.272], [0.31, -0.215], [0.37, -0.1], [0.35, 0.05], [0.2, 0.15], [-0.05, 0.17], [-0.3, 0.16]];

/** The armour from the side: three plates with deep folds and rivets */
function drawTorso(pen: Pen, coat: Coat, own: readonly number[], crusted: boolean) {
  const { look } = pen;
  const { skin, fold, soft } = coat;
  const shape = blobOf(TORSO);
  pen.form(skin, shape);
  pen.clip(shape, () => pen.patch(soft, [[-0.4, 0.11], [-0.1, 0.065], [0.22, 0.08], [0.4, 0.13], [0.2, 0.24], [-0.3, 0.24]]));
  if (crusted) drawCrust(pen, shape, coat, [[-0.46, -0.34], [0.0, -0.36], [0.3, -0.34], [0.24, -0.2], [0.13, -0.15 - own[0] * 0.05], [0.02, -0.19], [-0.1, -0.12 - own[1] * 0.06], [-0.24, -0.17], [-0.33, -0.1], [-0.44, -0.16]], own[2]);
  pen.clip(shape, () => {
    for (const line of [[[-0.25, -0.285], [-0.2, -0.13], [-0.225, 0.0], [-0.17, 0.16]], [[0.09, -0.27], [0.045, -0.12], [0.075, 0.0], [0.03, 0.18]], [[0.245, -0.275], [0.27, -0.13], [0.225, 0.02], [0.24, 0.16]]] as const) {
      pen.curve(deep(look, skin, 0.2), 0.03, line.map(([x, y]): Dot => [x + 0.014, y]));
      pen.curve(fold, 0.01, line);
    }
    pen.curve(fold, 0.008, [[-0.2, -0.02], [-0.08, 0.02], [0.06, 0.0]]);
    pen.curve(fold, 0.008, [[-0.52, -0.05], [-0.4, -0.02], [-0.225, -0.04]]);
    if (pen.pixel > 90) for (const [x, y] of [[-0.42, -0.1], [-0.36, -0.07], [-0.3, -0.1], [-0.36, -0.13], [-0.42, 0.02], [-0.35, 0.03], [-0.29, 0.0], [0.13, -0.09], [0.18, -0.06], [0.13, -0.03], [0.18, 0.0], [0.13, 0.04]]) pen.disc(fold, x, y, 0.0075);
  });
}

function drawTail(pen: Pen, coat: Coat, [x, y]: Dot, s: number) {
  pen.limb(coat.skin, [[x, y], [x + s * 0.06, y - 0.03], [x + s * 0.075, y + 0.05]], [0.018, 0.012, 0.009]);
  pen.ball(coat.horn, x + s * 0.077, y + 0.068, 0.014, 0.024);
}

// ── Treatments ─────────────────────────────────

/** A small bird that works here: `job` is 0 pecking, 1 brush, 2 cloth, 3 drops oil, 4 stands and watches */
function drawBird(pen: Pen, color: string, job: number) {
  const { look } = pen;
  const { ink } = look;
  const beak = near(look, 40, 0.68);
  for (const x of [-0.12, 0.1]) pen.line(beak, 0.05, [x, -0.2], [x, 0]);
  pen.poly(deep(look, color, 0.35), [[-0.3, -0.42], [-0.85, -0.5], [-0.8, -0.26], [-0.25, -0.24]]);
  pen.blob(color, [[-0.4, -0.36], [-0.12, -0.62], [0.26, -0.56], [0.38, -0.36], [0.16, -0.14], [-0.24, -0.16]]);
  const [hx, hy] = job === 0 ? [0.42, -0.34] : [0.3, -0.72];
  pen.ball(color, hx, hy, 0.2, 0.185);
  if (job === 0) pen.poly(beak, [[hx + 0.04, hy + 0.14], [hx + 0.22, hy + 0.36], [hx + 0.17, hy + 0.06]]);
  else pen.poly(beak, [[hx + 0.15, hy - 0.08], [hx + 0.44, hy + 0.02], [hx + 0.15, hy + 0.09]]);
  pen.disc(ink, hx + 0.06, hy - 0.04, 0.036);
  pen.blob(deep(look, color, 0.22), [[-0.28, -0.42], [0.04, -0.48], [0.08, -0.28], [-0.24, -0.22]], pen.rim * 0.8);
  if (job === 1) {
    pen.line(near(look, 28, 0.44), 0.075, [0.62, -0.86], [0.86, -0.12]);
    pen.box(near(look, 28, 0.58), 0.68, -0.14, 0.42, 0.13, 0.04);
    pen.line(look.pale, 0.07, [0.73, 0.03], [1.05, 0.03]);
  } else if (job === 2) pen.blob(light(look, near(look, 350, 0.7), 0.2), [[0.58, -0.76], [0.84, -0.7], [0.9, -0.4], [0.74, -0.2], [0.62, -0.42]]);
  else if (job === 3) {
    pen.blob(near(look, 165, 0.56), [[0.62, -0.84], [0.8, -0.8], [0.98, -0.58], [0.84, -0.44], [0.62, -0.6]]);
    for (const y of [-0.3, -0.12]) pen.disc(near(look, 48, 0.78), 0.92, y, 0.045, 0.065);
  }
  // An apron cap shows who belongs to the house
  if (job !== 4) {
    pen.box(look.pale, hx - 0.15, hy - 0.25, 0.28, 0.1, 0.04, pen.rim * 0.8);
    pen.disc(near(look, 5, 0.52), hx - 0.01, hy - 0.2, 0.035);
  }
}

function drawCoconut(pen: Pen, color: string) {
  const { look } = pen;
  const shell = near(look, 24, 0.36);
  pen.form(shell, (c) => {
    c.arc(0, 0, 0.085, -0.25, Math.PI + 0.25);
    c.closePath();
  });
  pen.ball(look.pale, 0, -0.02, 0.083, 0.024);
  pen.disc(near(look, 190, 0.8), 0, -0.018, 0.062, 0.014);
  for (const [x, y] of [[-0.03, 0.03], [0.02, 0.045], [0.04, 0.015]]) pen.disc(light(look, shell, 0.35), x, y, 0.009, 0.005, 0.5);
  pen.line(color, 0.013, [0.01, -0.02], [0.03, -0.13], [0.07, -0.145]);
  pen.line(look.ink, 0.006, [-0.03, -0.02], [-0.055, -0.15]);
  pen.form(near(look, 350, 0.62), (c) => {
    c.moveTo(-0.13, -0.115);
    c.quadraticCurveTo(-0.075, -0.2, 0.02, -0.15);
    c.quadraticCurveTo(-0.05, -0.15, -0.13, -0.115);
    c.closePath();
  });
}

/** Stones, leaves, a brush or petals: what lies on a back at height 0 */
function drawBackCare(pen: Pen, kind: number, colors: readonly string[], own: number) {
  const { look } = pen;
  if (kind === 0) for (const [k, x] of [-0.24, 0, 0.23].entries()) pen.at(x, 0.01 + (k === 1 ? 0 : 0.012), 0.155, (p) => drawBird(p, vividOf(look, nth(colors, k)), k === 1 ? 0 : frac(own * 5 + k * 0.4) < 0.5 ? 0 : 1), 0, k === 2);
  else if (kind === 1) {
    // Hot stones with steam
    const stone = near(look, 230, 0.26);
    for (const [x, n] of [[-0.22, 2], [-0.03, 3], [0.17, 1]]) for (let k = 0; k < n; k++) pen.ball(light(look, stone, k * 0.12), x + (k % 2) * 0.012, 0.0 - k * 0.043, 0.062 - k * 0.013, 0.026);
    for (const [x, y] of [[-0.22, -0.09], [-0.03, -0.14], [0.17, -0.06]]) pen.curve(look.pale, 0.01, [[x, y], [x + 0.02, y - 0.035], [x - 0.012, y - 0.07], [x + 0.012, y - 0.105]]);
  } else if (kind === 2) {
    // Wrapped in leaves
    const leaf = near(look, 138, 0.42);
    for (const [k, x] of [-0.28, -0.14, 0.0, 0.14].entries()) pen.at(x, -0.018, 0.21, (p) => {
      p.form(light(look, leaf, (k % 2) * 0.16), (c) => {
        c.moveTo(-0.5, 0.42);
        c.bezierCurveTo(-0.5, -0.3, 0.4, -0.3, 0.55, 0.5);
        c.bezierCurveTo(0.2, 0.72, -0.2, 0.7, -0.5, 0.42);
        c.closePath();
      });
      p.curve(light(look, leaf, 0.5), 0.032, [[-0.44, 0.4], [0.0, 0.2], [0.5, 0.48]]);
    });
  } else if (kind === 3) for (const [k, x] of [-0.3, -0.19, -0.07, 0.05, 0.17].entries()) drawPetals(pen, nth(colors, k), x, -0.004 + (k % 2) * 0.03, 0.05);
  else if (kind === 4) {
    // One bird with a brush, and foam
    for (const [x, y, r] of [[-0.12, 0.01, 0.05], [-0.04, -0.02, 0.062], [0.05, 0.0, 0.05], [0.12, 0.015, 0.034], [-0.19, 0.02, 0.034]]) pen.ball(look.pale, x, y, r, r * 0.8, 0, pen.rim * 0.6);
    pen.at(-0.27, 0.01, 0.23, (p) => drawBird(p, vividOf(look, colors[0]), 1));
  } else {
    // Candles on the back
    for (const [k, x] of [-0.22, -0.04, 0.14].entries()) {
      pen.disc(withAlpha(near(look, 48, 0.86), 0.4), x, -0.115, 0.06);
      pen.box(nth([look.pale, light(look, nth(colors, 1), 0.5)], k), x - 0.026, -0.075, 0.052, 0.085, 0.008);
      pen.form(near(look, 42, 0.76), (c) => {
        c.moveTo(x, -0.145);
        c.quadraticCurveTo(x + 0.03, -0.095, x, -0.084);
        c.quadraticCurveTo(x - 0.03, -0.095, x, -0.145);
      }, pen.rim * 0.7);
    }
  }
}
const vividOf = (look: Look, color: string) => toned(look, color, 0.55);

/** The mud closes in front of a body */
function drawLip(pen: Pen, x0: number, x1: number, color: string, shine: string, own: number) {
  const top = (t: number): Dot => [mix(x0, x1, t), 0.012 + 0.014 * Math.sin(t * 17 + own * 9) - 0.02 * Math.cos(t * TAU)];
  pen.form(color, (c) => {
    c.moveTo(...top(0));
    for (let k = 1; k <= 16; k++) c.lineTo(...top(k / 16));
    c.bezierCurveTo(mix(x0, x1, 0.99), 0.15, mix(x0, x1, 0.01), 0.15, ...top(0));
    c.closePath();
  }, 0);
  pen.curve(shine, 0.011, Array.from({ length: 13 }, (_, k): Dot => {
    const [x, y] = top(0.04 + (k / 12) * 0.92);
    return [x, y + 0.004];
  }));
  pen.curve(shine, 0.007, [0.2, 0.35, 0.5, 0.62].map((t): Dot => [mix(x0, x1, t), 0.112 + 0.026 * Math.sin(t * Math.PI)]));
}

type Pose = 'soak' | 'sleep' | 'back' | 'sit' | 'front' | 'mask' | 'dive' | 'swim' | 'stand' | 'calf' | 'tub';
const POSES: readonly Pose[] = ['soak', 'front', 'back', 'stand', 'mask', 'sit', 'swim', 'sleep', 'tub', 'calf', 'dive'];

interface Guest {
  pose: Pose;
  coat: Coat;
  calf: Coat;
  colors: readonly string[];
  own: readonly number[];
  /** How likely a treatment is */
  care: number;
  lip: string;
  shine: string;
  clay: string;
}

function drawGuest(pen: Pen, { pose, coat, calf, colors, own, care, lip, shine, clay }: Guest) {
  const { look, ctx } = pen;
  const { skin, fold, soft } = coat;
  const has = (k: number, much = 1) => own[k] < care * much;
  const wear = has(0, 0.85) ? 1 + Math.floor(own[1] * 4) : 0;
  const eye: Eye = has(2, 0.7) ? 'cucumber' : own[3] < 0.4 ? 'closed' : own[3] < 0.75 ? 'open' : 'sly';
  const mask = has(4, 0.35) ? clay : null;
  const cared = Math.floor(own[5] * 6);
  /** Nothing is seen below the mud */
  const above = (deepAt: number, draw: () => void) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(-2, -2, 4, 2 + deepAt);
    ctx.clip();
    draw();
    ctx.restore();
  };
  if (pose === 'soak' || pose === 'sleep' || pose === 'calf') {
    const flat = pose === 'sleep';
    above(0.06, () => {
      drawTail(pen, coat, [-0.485, -0.12], -1);
      pen.at(0, flat ? 0.055 : 0.015, 1, (p) => drawTorso(p, coat, own.slice(6), true));
    });
    if (pose === 'calf') {
      // The calf rides along, with a swimming ring
      pen.at(-0.1, -0.225, 0.52, (p) => {
        p.form(calf.skin, blobOf([[-0.3, 0.05], [-0.33, -0.16], [-0.18, -0.29], [0.02, -0.29], [0.16, -0.16], [0.16, 0.05]]));
        p.curve(calf.fold, 0.014, [[-0.12, -0.29], [-0.06, -0.12], [-0.1, 0.02]]);
        p.at(0.1, -0.24, 0.95, (q) => drawSideHead(q, calf, 'open', wear === 1 ? 4 : wear, colors[1], null, 1));
        const ring = near(look, 5, 0.56);
        p.form(ring, limbOf([[-0.36, -0.06], [-0.1, 0.02], [0.2, -0.06]], [0.05, 0.066, 0.05]));
        for (const [x, y] of [[-0.27, -0.03], [-0.1, 0.018], [0.09, -0.02]]) p.line(look.pale, 0.06, [x, y - 0.045], [x + 0.01, y + 0.045]);
        drawLeg(p, calf, [-0.02, 0.05], [0.05, 0.2], 0.055);
      });
    } else if (has(9)) pen.at(-0.05, flat ? -0.205 : -0.247, 1, (p) => drawBackCare(p, cared, colors, own[10]));
    if (flat) {
      // The chin lies on a rolled towel
      pen.box(light(look, colors[2], 0.5), 0.42, -0.035, 0.34, 0.11, 0.05);
      for (const x of [0.5, 0.56, 0.66]) pen.line(colors[2], 0.014, [x, -0.03], [x, 0.07]);
    }
    pen.at(0.33, flat ? -0.105 : -0.12, 1, (p) => drawSideHead(p, coat, flat && eye !== 'cucumber' ? 'closed' : eye, wear, colors[0], mask, 0.7), flat ? 0.04 : -0.1 + own[11] * 0.24);
    drawLip(pen, -0.56, flat ? 0.42 : 0.44, lip, shine, own[12]);
    if (!flat && has(13, 0.5)) pen.at(0.64, 0.0, 0.95, (p) => drawCoconut(p, colors[1]));
  } else if (pose === 'back') {
    above(0.06, () => {
      drawLeg(pen, { ...coat, skin: deep(look, skin, 0.14) }, [-0.22, -0.16], [-0.18, -0.42], 0.062);
      drawLeg(pen, { ...coat, skin: deep(look, skin, 0.14) }, [0.17, -0.14], [0.2, -0.36], 0.055);
      const belly = blobOf([[-0.47, 0.08], [-0.45, -0.1], [-0.3, -0.22], [-0.08, -0.275], [0.14, -0.25], [0.31, -0.15], [0.38, 0.0], [0.3, 0.12], [-0.3, 0.14]]);
      pen.form(skin, belly);
      pen.clip(belly, () => {
        pen.patch(soft, [[-0.36, -0.2], [-0.1, -0.34], [0.16, -0.32], [0.3, -0.14], [0.12, -0.11], [-0.12, -0.1], [-0.3, -0.08]]);
        for (const x of [-0.2, 0.02, 0.2]) pen.curve(fold, 0.009, [[x - 0.02, -0.3], [x + 0.025, -0.18], [x, -0.06]]);
      });
      drawLeg(pen, coat, [-0.34, -0.08], [-0.37, -0.36], 0.07);
      drawLeg(pen, coat, [0.06, -0.12], [0.03, -0.35], 0.06);
      pen.at(0.38, -0.03, 1, (p) => drawSideHead(p, coat, eye === 'open' ? 'closed' : eye, wear === 1 || wear === 3 ? wear : 0, colors[0], mask, 1), 1.12, true);
    });
    if (has(13, 0.9)) pen.at(-0.1, -0.33, 1, (p) => drawCoconut(p, colors[1]));
    else pen.at(-0.09, -0.27, 0.2, (p) => drawBird(p, vividOf(look, colors[0]), 3));
    if (has(14, 0.8)) pen.at(-0.62, -0.18, 0.24, (p) => drawBird(p, vividOf(look, colors[2]), 2));
    drawLip(pen, -0.56, 0.6, lip, shine, own[12]);
  } else if (pose === 'sit') {
    above(0.06, () => {
      drawLeg(pen, { ...coat, skin: deep(look, skin, 0.14) }, [0.16, 0.03], [0.42, -0.1], 0.066);
      const body = blobOf([[-0.38, 0.1], [-0.4, -0.14], [-0.32, -0.36], [-0.15, -0.43], [-0.01, -0.35], [0.1, -0.17], [0.12, 0.1]]);
      pen.form(skin, body);
      pen.clip(body, () => pen.patch(soft, [[-0.08, -0.36], [0.06, -0.3], [0.18, -0.1], [0.14, 0.12], [-0.06, 0.12], [-0.1, -0.12]]));
      drawCrust(pen, body, coat, [[-0.5, -0.1], [-0.42, -0.42], [-0.26, -0.44], [-0.27, -0.28], [-0.31, -0.18], [-0.27, -0.06], [-0.36, 0.1]], own[8]);
      pen.curve(fold, 0.01, [[-0.23, -0.42], [-0.18, -0.24], [-0.24, -0.08]]);
      pen.curve(fold, 0.008, [[-0.13, -0.1], [-0.02, -0.07], [0.09, -0.1]]);
      drawLeg(pen, coat, [0.04, 0.05], [0.31, -0.03], 0.072);
    });
    pen.at(-0.17, -0.42, 1, (p) => drawSideHead(p, coat, eye, wear, colors[0], mask, 0.8), -0.12);
    // A drink in the hand
    pen.at(0.2, -0.24, 0.95, (p) => drawCoconut(p, colors[1]));
    drawLeg(pen, coat, [-0.13, -0.25], [0.12, -0.2], 0.052);
    if (has(9, 0.8)) pen.at(0.44, -0.19, 0.2, (p) => drawBird(p, vividOf(look, colors[2]), 2), 0, true);
    drawLip(pen, -0.46, 0.44, lip, shine, own[12]);
  } else if (pose === 'front' || pose === 'mask') {
    above(0.06, () => {
      const body = blobOf([[-0.36, 0.08], [-0.34, -0.12], [-0.2, -0.24], [0.2, -0.24], [0.34, -0.12], [0.36, 0.08]]);
      pen.form(skin, body);
      drawCrust(pen, body, coat, [[-0.4, -0.2], [0, -0.32], [0.4, -0.2], [0.3, -0.1], [0.2, -0.15], [-0.18, -0.15], [-0.3, -0.08]], own[8]);
      for (const s of [-1, 1]) pen.curve(fold, 0.01, [[s * 0.2, -0.235], [s * 0.235, -0.12], [s * 0.2, 0.0]]);
    });
    const spa = pose === 'mask';
    pen.at(0, -0.2, 1, (p) => drawFrontHead(p, coat, spa ? 'cucumber' : eye, spa ? (wear === 3 ? 3 : 1) : wear, colors[0], spa ? clay : mask), (own[11] - 0.5) * 0.2);
    drawLip(pen, -0.44, 0.44, lip, shine, own[12]);
    // Arms on the edge
    for (const s of [-1, 1]) drawLeg(pen, coat, [s * 0.27, 0.03], [s * 0.13, 0.045], 0.05);
    if (has(9)) pen.at((own[10] < 0.5 ? -1 : 1) * 0.31, -0.13, 0.19, (p) => drawBird(p, vividOf(look, colors[2]), Math.floor(own[13] * 4)), 0, own[10] >= 0.5);
  } else if (pose === 'dive') {
    above(0.06, () => {
      const body = blobOf([[-0.3, 0.08], [-0.33, -0.14], [-0.2, -0.32], [0, -0.36], [0.2, -0.32], [0.33, -0.14], [0.3, 0.08]]);
      for (const s of [-1, 1]) drawLeg(pen, coat, [s * 0.2, -0.2], [s * 0.31, -0.4], 0.065);
      pen.form(skin, body);
      drawCrust(pen, body, coat, [[-0.36, -0.24], [0, -0.42], [0.36, -0.24], [0.2, -0.2], [0.09, -0.27], [-0.08, -0.25], [-0.2, -0.17]], own[8]);
      for (const s of [-1, 1]) {
        pen.curve(fold, 0.011, [[s * 0.03, -0.24], [s * 0.05, -0.1], [s * 0.02, 0.04]]);
        pen.curve(fold, 0.009, [[s * 0.31, -0.08], [s * 0.2, -0.04], [s * 0.09, -0.08]]);
      }
      pen.limb(skin, [[0, -0.27], [0.045, -0.37], [0.01, -0.46]], [0.024, 0.016, 0.011]);
      pen.ball(coat.horn, 0.0, -0.485, 0.022, 0.034);
    });
    drawLip(pen, -0.4, 0.4, lip, shine, own[12]);
    // Bubbles, and the tip of the horn
    pen.poly(coat.horn, [[0.5, 0.03], [0.555, -0.085], [0.58, 0.035]]);
    for (const [x, y, r] of [[0.46, -0.02, 0.034], [0.63, -0.01, 0.042], [0.68, -0.075, 0.024], [0.6, 0.045, 0.03]]) {
      pen.ball(shine, x, y, r, r, 0, pen.rim * 0.6);
      pen.disc(look.pale, x - r * 0.3, y - r * 0.3, r * 0.24);
    }
  } else if (pose === 'swim') {
    above(0.04, () => {
      const hump = blobOf([[-0.56, 0.1], [-0.5, -0.06], [-0.3, -0.13], [-0.1, -0.11], [0.05, -0.02], [0.08, 0.1]]);
      pen.form(skin, hump);
      drawCrust(pen, hump, coat, [[-0.56, -0.04], [-0.4, -0.18], [-0.1, -0.18], [0.0, -0.06], [-0.2, -0.045], [-0.36, -0.03]], own[8]);
      pen.curve(fold, 0.01, [[-0.26, -0.135], [-0.22, -0.06], [-0.25, 0.04]]);
      pen.at(0.14, -0.045, 1, (p) => drawSideHead(p, coat, 'open', 0, colors[0], null, 0.6), -0.05);
    });
    // Goggles and snorkel
    pen.ball(withAlpha(near(look, 195, 0.75), 0.65), 0.29, -0.05, 0.05, 0.043, 0, pen.rim);
    pen.arc(colors[0], 0.018, 0.29, -0.05, 0.048);
    pen.line(colors[0], 0.02, [0.24, -0.06], [0.13, -0.09]);
    pen.stroke(look.ink, 0.036, (c) => {
      c.moveTo(0.41, 0.02);
      c.quadraticCurveTo(0.33, 0.05, 0.325, -0.05);
      c.lineTo(0.31, -0.33);
    });
    pen.stroke(colors[1], 0.024, (c) => {
      c.moveTo(0.41, 0.02);
      c.quadraticCurveTo(0.33, 0.05, 0.325, -0.05);
      c.lineTo(0.31, -0.33);
    });
    if (has(9)) pen.at(-0.3, -0.12, 0.2, (p) => drawBird(p, vividOf(look, colors[2]), 4));
    drawLip(pen, -0.62, 0.12, lip, shine, own[12]);
    drawLip(pen, 0.06, 0.64, lip, shine, own[10]);
  } else if (pose === 'stand') {
    for (const [x, tone] of [[-0.24, 1], [0.24, 1], [-0.36, 0], [0.13, 0]]) {
      const leg = tone ? { ...coat, skin: deep(look, skin, 0.16) } : coat;
      above(0.05, () => {
        pen.form(leg.skin, limbOf([[x, -0.2], [x + 0.01, -0.06], [x, 0.09]], [0.088, 0.066, 0.07]));
        // Socks of mud
        const sock = limbOf([[x, -0.2], [x + 0.01, -0.06], [x, 0.09]], [0.088, 0.066, 0.07]);
        pen.clip(sock, () => pen.patch(lip, [[x - 0.11, -0.05], [x - 0.04, -0.085], [x + 0.03, -0.045], [x + 0.11, -0.08], [x + 0.11, 0.14], [x - 0.11, 0.14]]));
      });
      drawLip(pen, x - 0.105, x + 0.105, lip, shine, own[12] + x);
    }
    pen.at(0, -0.21, 1, (p) => {
      drawTail(p, coat, [-0.485, -0.12], -1);
      drawTorso(p, coat, own.slice(6), true);
      if (has(9)) p.at(-0.05, -0.262, 1, (q) => drawBackCare(q, cared, colors, own[10]));
      else {
        // A towel over the back
        const towel = light(look, colors[1], 0.5);
        p.form(towel, (c) => {
          c.moveTo(-0.17, -0.285);
          c.quadraticCurveTo(-0.05, -0.3, 0.06, -0.28);
          c.lineTo(0.075, -0.02);
          c.quadraticCurveTo(-0.05, 0.0, -0.185, -0.02);
          c.closePath();
        });
        for (const y of [-0.075, -0.05]) p.line(colors[1], 0.012, [-0.175, y], [0.068, y]);
      }
      p.at(0.33, -0.1, 1, (q) => drawSideHead(q, coat, eye, wear, colors[0], mask, 0.5), 0.06 + own[11] * 0.2);
    });
  } else {
    // In a wooden tub
    const wood = near(look, 28, 0.5);
    for (const s of [-1, 1]) drawLeg(pen, coat, [s * 0.2, -0.2], [s * 0.36, -0.36], 0.055);
    pen.at(0, -0.36, 0.95, (p) => drawFrontHead(p, coat, eye, wear, colors[0], mask), (own[11] - 0.5) * 0.24);
    pen.ball(deep(look, wood, 0.3), 0, -0.2, 0.33, 0.055);
    pen.ball(near(look, 190, 0.78), 0, -0.19, 0.3, 0.04, 0, 0);
    for (const [x, y, r] of [[-0.2, -0.2, 0.04], [-0.12, -0.185, 0.045], [0.0, -0.18, 0.04], [0.12, -0.19, 0.046], [0.21, -0.2, 0.036]]) pen.ball(look.pale, x, y, r, r * 0.75, 0, pen.rim * 0.6);
    const tub: Trace = (c) => {
      c.moveTo(-0.33, -0.2);
      c.quadraticCurveTo(0, -0.13, 0.33, -0.2);
      c.lineTo(0.28, 0.05);
      c.quadraticCurveTo(0, 0.12, -0.28, 0.05);
      c.closePath();
    };
    pen.form(wood, tub);
    pen.clip(tub, () => {
      for (let k = -4; k <= 4; k++) pen.line(deep(look, wood, 0.35), 0.008, [k * 0.075, -0.22], [k * 0.064, 0.12]);
      for (const y of [-0.11, 0.01]) pen.curve(near(look, 45, 0.7), 0.024, [[-0.34, y - 0.03], [0, y + 0.03], [0.34, y - 0.03]]);
    });
    drawLip(pen, -0.4, 0.4, lip, shine, own[12]);
  }
}

/** Small things that swim in the mud */
function drawFloater(pen: Pen, kind: number, colors: readonly string[], own: number, lip: string, shine: string) {
  const { look } = pen;
  const wood = near(look, 28, 0.46);
  if (kind === 0) pen.at(0, -0.01, 0.8, (p) => drawCoconut(p, colors[0]));
  else if (kind === 1) {
    // A duck of rubber
    const yellow = near(look, 48, 0.76);
    pen.blob(yellow, [[-0.11, -0.05], [-0.06, -0.045], [0.0, -0.06], [0.07, -0.05], [0.07, 0.02], [0.0, 0.045], [-0.08, 0.025]]);
    pen.ball(yellow, 0.05, -0.085, 0.045);
    pen.poly(near(look, 20, 0.58), [[0.085, -0.095], [0.13, -0.08], [0.085, -0.068]]);
    pen.disc(look.ink, 0.06, -0.095, 0.0075);
  } else if (kind === 2) {
    // A candle on a leaf
    const leaf = near(look, 140, 0.44);
    pen.ball(leaf, 0, 0.01, 0.12, 0.042);
    pen.disc(withAlpha(near(look, 48, 0.88), 0.4), 0, -0.105, 0.065);
    pen.box(look.pale, -0.026, -0.07, 0.052, 0.075, 0.008);
    pen.blob(near(look, 42, 0.76), [[0, -0.135], [0.016, -0.095], [0, -0.078], [-0.016, -0.095]], pen.rim * 0.7);
  } else if (kind === 3) for (const [x, y, r, k] of [[-0.05, 0, 0.05, 0], [0.05, 0.03, 0.036, 1], [0.045, -0.045, 0.028, 2]]) drawPetals(pen, nth(colors, k), x, y, r);
  else if (kind === 4) {
    // Bucket with a brush
    pen.line(wood, 0.018, [0.02, -0.05], [0.085, -0.17]);
    pen.box(look.pale, 0.06, -0.21, 0.07, 0.035, 0.01);
    pen.poly(wood, [[-0.075, -0.08], [0.075, -0.08], [0.058, 0.045], [-0.058, 0.045]]);
    pen.ball(deep(look, wood, 0.4), 0, -0.08, 0.075, 0.018);
    pen.line(near(look, 45, 0.7), 0.013, [-0.07, -0.02], [0.07, -0.02]);
  } else if (kind === 5) {
    // Bubbles
    for (const [x, y, r] of [[-0.05, 0.0, 0.04], [0.03, 0.015, 0.05], [0.0, -0.045, 0.026], [0.09, -0.02, 0.022]]) {
      pen.ball(shine, x, y, r, r, 0, pen.rim * 0.6);
      pen.disc(look.pale, x - r * 0.3, y - r * 0.3, r * 0.24);
    }
  } else {
    // A stone with a bird on it
    const stone = near(look, 225, 0.44);
    pen.blob(stone, [[-0.11, 0.02], [-0.08, -0.045], [0.02, -0.06], [0.1, -0.025], [0.11, 0.025], [0, 0.05]]);
    pen.at(0.0, -0.05, 0.2, (p) => drawBird(p, vividOf(look, colors[1]), 4), 0, own < 0.5);
  }
  if (kind !== 5 && kind !== 3) pen.curve(kind === 6 ? lip : shine, 0.01, [[-0.1, 0.045], [0, 0.07], [0.1, 0.045]]);
}

// scheme-mode: semantic — warm mud in many tones, rhinos on the other side of the brightness
export const rhinoMudSpa: PatternGenerator = {
  name: 'rhino-mud-spa',
  displayName: 'Rhino Mud Spa',
  description:
    'Rhinos take the waters in marbled mud that bends around every body and shows who swam where. Cucumber on the eyes, clay masks, towel turbans, hot stones, coconuts, and small birds that brush, polish and massage. Dry mud cracks on the armour.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const rhinoSize = getParam(options, paramDefs, 'rhinoSize');
    const swirl = getParam(options, paramDefs, 'swirl');
    const treatments = getParam(options, paramDefs, 'treatments');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 12);

    const look = lookOf(bg, fgColors);
    const { night, brights } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    // Rhinos shrink more slowly than the slider grows, so faces stay readable.
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / granularity ** 0.62, Math.min(short, 84)) * 0.46 * rhinoSize;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0085);

    // ── Who lies where
    const [colW, rowH] = [1.42, 0.74];
    const shift: Dot = [(scene[0] - 0.5) * colW, (scene[1] - 0.5) * rowH];
    interface Place { x: number; y: number; own: number[]; pose: Pose; flip: boolean; size: number }
    const places: Place[] = [];
    const drops: Drop[] = [];
    const whirls: Whirl[] = [];
    const wakes: Wake[] = [];
    const floaters: { x: number; y: number; own: number[] }[] = [];
    const turn = Math.floor(scene[2] * 11);
    for (let j = Math.floor((-h - shift[1]) / rowH) - 3; j * rowH + shift[1] < h + rowH * 3; j++) for (let i = Math.floor((-w - shift[0]) / colW) - 3; i * colW + shift[0] < w + colW * 3; i++) {
      const own = rolls(place(1, j, i), 28);
      const x = (i + (wrapIndex(j, 2) ? 0.5 : 0) + (own[0] - 0.5) * 0.12) * colW + shift[0];
      const y = (j + (own[1] - 0.5) * 0.16) * rowH + shift[1];
      const pose = POSES[wrapIndex(i * 3 + j * 5 + turn, POSES.length)];
      const flip = own[2] < 0.5;
      const size = 0.94 + own[3] * 0.14;
      places.push({ x, y, own, pose, flip, size });
      const slim = pose === 'front' || pose === 'mask' || pose === 'dive' || pose === 'tub';
      drops.push({ x: x + (slim ? 0 : flip ? -0.06 : 0.06), y: y - 0.05, rx: (slim ? 0.44 : 0.62) * size, ry: 0.2 * size });
      const way = flip ? -1 : 1;
      if (pose === 'swim') wakes.push({ x: x - way * 0.62, y: y + 0.02, angle: flip ? Math.PI : 0, long: 1.05, wide: 0.17, pull: 0.55 });
      else if (own[4] < 0.4) wakes.push({ x: x + (own[5] - 0.5) * 0.8, y: y + rowH * 0.5, angle: own[6] < 0.5 ? 0.2 : Math.PI - 0.2, long: 0.8, wide: 0.17, pull: 0.25 + swirl * 0.3 });
      whirls.push({ x: x + colW * (0.5 + (own[7] - 0.5) * 0.2), y: y + rowH * (own[8] - 0.5) * 0.5, r: 0.25 + own[9] * 0.12, turn: (own[10] < 0.5 ? -1 : 1) * swirl * (3 + own[11] * 3.6) });
      for (const k of [0, 1]) if (own[12 + k] < 0.75) {
        const spot = { x: x + colW * 0.5 + (k ? 0.24 : -0.2) + (own[14 + k] - 0.5) * 0.12, y: y + (k ? 0.1 : -0.12) + (own[16 + k] - 0.5) * 0.12, own: own.slice(18 + k * 4) };
        floaters.push(spot);
        drops.push({ x: spot.x, y: spot.y, rx: 0.11, ry: 0.07 });
      }
    }

    // ── Mud
    const earth = lerpColor(near(look, 8, 0.5), near(look, 46, 0.6), 0.35 + scene[3] * 0.4);
    const mud = (at: number) => toned(look, earth, at);
    const tones = [level(0.6, 0.22), level(0.72, 0.32), level(0.84, 0.42), level(0.5, 0.15), level(0.78, 0.37)].map(mud);
    const veins = [near(look, 48, level(0.92, 0.52)), near(look, scene[4] < 0.5 ? 345 : 200, level(0.78, 0.38)), deep(look, tones[0], 0.4)];
    const field = mudField(drops, whirls, wakes, scene.slice(5), 0.35 + swirl * 0.75);
    // Two levels belong to one band: a broad tone, then a narrow vein.
    // Small mud has fewer bands, so that each of them still shows.
    paintBands(ctx, field, w, h, Math.max(0.022, (unit < 80 ? 5 : 3.6) / unit), Math.max(1, 100 / unit), (k) => {
      const band = Math.floor(k / 2);
      return band + (k % 2 ? 0.74 : 0) + 0.24 * Math.sin(band * 2.4 + scene[9] * TAU);
    }, (k) => {
      const band = Math.floor(k / 2);
      const roll = frac(Math.sin(band * 12.9898 + scene[10] * 40) * 43758.5453);
      return k % 2 ? (roll < 0.45 ? tones[wrapIndex(band + 2, 5)] : nth(veins, Math.floor(roll * 20))) : tones[wrapIndex(band * 2, 5)];
    });

    // ── Guests and floating things, from back to front
    const clay = near(look, 165, level(0.82, 0.8));
    const coats = [215, 275, 340, 235, 165].map((hue, i): Coat => {
      const skin = lerpColor(near(look, hue, level(0.44, 0.66)), near(look, 230, level(0.42, 0.64)), 0.35);
      const crust = mud(level(0.7, 0.5));
      return { skin: i === 3 ? deep(look, skin, 0.12) : skin, fold: deep(look, skin, 0.52), soft: light(look, skin, 0.3), horn: near(look, 42, 0.86), nail: near(look, 42, 0.8), crust, crack: deep(look, crust, 0.45) };
    });
    const lip = mud(level(0.55, 0.25));
    const shine = mud(level(0.88, 0.54));
    const all = [...places.map((guest) => ({ ...guest, guest })), ...floaters.map((floater) => ({ ...floater, guest: null }))].sort((a, b) => a.y - b.y || a.x - b.x);
    for (const { x, y, own, guest } of all) {
      if (!guest) {
        if (Math.abs(x) > w + 0.2 || y > h + 0.25 || y < -h - 0.12) continue;
        const colors = [0, 1, 2].map((k) => vividOf(look, pick(brights, frac(own[0] * 7 + k * 0.4))));
        pen.at(x, y, 1, (p) => drawFloater(p, Math.floor(own[1] * 7), colors, own[2], lip, shine), 0, own[3] < 0.5);
        continue;
      }
      if (Math.abs(x) > w + 0.92 || y > h + 0.72 || y < -h - 0.14) continue;
      const colors = [0, 1, 2].map((k) => vividOf(look, pick(brights, own[24 + k])));
      const n = Math.floor(own[23] * coats.length);
      pen.at(x, y, guest.size, (p) => drawGuest(p, { pose: guest.pose, coat: coats[n], calf: nth(coats, n + 1), colors, own: own.slice(5), care: treatments, lip, shine, clay }), 0, guest.flip);
    }
    ctx.restore();
  },
};
