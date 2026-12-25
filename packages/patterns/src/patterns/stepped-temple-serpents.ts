import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'templeSize', label: 'Temple Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'serpents', label: 'Serpents', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'jungle', label: 'Jungle', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[Math.max(0, Math.min(n - 1, i))]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

/** The outline of a tube along a smooth line; `widths` belong to the points of the line. */
function ribbon(spine: readonly Pt[], widths: readonly number[], per = 5): Pt[] {
  const n = spine.length;
  const at = (i: number) => spine[Math.max(0, Math.min(n - 1, i))];
  const place = (s: number): [number, number] => {
    const i = Math.max(0, Math.min(n - 2, Math.floor(s)));
    const t = s - i;
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const curve = (axis: 0 | 1) =>
      0.5 * (2 * p1[axis] + (p2[axis] - p0[axis]) * t + (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * t * t + (3 * p1[axis] - p0[axis] - 3 * p2[axis] + p3[axis]) * t ** 3);
    return [curve(0), curve(1)];
  };
  const [left, right]: Pt[][] = [[], []];
  const steps = (n - 1) * per;
  for (let i = 0; i <= steps; i++) {
    const s = i / per;
    const [x, y] = place(s);
    const [x1, y1] = place(Math.max(0, s - 0.06));
    const [x2, y2] = place(Math.min(n - 1, s + 0.06));
    const long = Math.hypot(x2 - x1, y2 - y1) || 1;
    const k = Math.min(n - 2, Math.floor(s));
    const wide = mix(widths[k], widths[k + 1], s - k) / 2;
    const [nx, ny] = [(-(y2 - y1) / long) * wide, ((x2 - x1) / long) * wide];
    const corner = i === 0 || i === steps ? 1 : undefined;
    left.push([x + nx, y + ny, corner]);
    right.push([x - nx, y - ny, corner]);
  }
  return [...left, ...right.reverse()];
}

/** A pen that knows the smallest line worth drawing at the current scale. */
class Pen {
  readonly ctx: Ctx;
  /** One pixel in local units. */
  readonly fine: number;
  readonly edge: string;
  readonly rim: number;
  constructor(ctx: Ctx, fine: number, edge: string, rim: number) {
    this.ctx = ctx;
    this.fine = fine;
    this.edge = edge;
    this.rim = Math.max(rim, fine * 0.8);
  }
  fill(points: readonly Pt[], color: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.fill();
  }
  line(points: readonly Pt[], color: string, wide: number, closed = false) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    trace(this.ctx, points, closed);
    this.ctx.stroke();
  }
  /** A filled shape with an outline around it. */
  form(points: readonly Pt[], color: string, edge = this.edge) {
    this.line(points, edge, this.rim * 2, true);
    this.fill(points, color);
  }
  tube(points: readonly Pt[], color: string, wide: number, edge = this.edge) {
    this.line(points, edge, wide + this.rim * 2);
    this.line(points, color, wide);
  }
  disc(x: number, y: number, r: number, color: string, edge?: string) {
    this.ctx.beginPath();
    this.ctx.arc(x, y, Math.max(r, this.fine * 0.6), 0, TAU);
    if (edge) {
      this.ctx.strokeStyle = edge;
      this.ctx.lineWidth = this.rim * 2;
      this.ctx.stroke();
    }
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  dots(points: readonly Pt[], color: string, size: number, gap: number) {
    if (size < this.fine * 0.8) return;
    this.ctx.setLineDash([0.0001, Math.max(gap, this.fine * 2.4)]);
    this.line(points, color, size);
    this.ctx.setLineDash([]);
  }
  /** Draw in a moved, scaled and turned frame. */
  in(x: number, y: number, sx: number, sy: number, turn: number, draw: (pen: Pen) => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    if (turn) this.ctx.rotate(turn);
    this.ctx.scale(sx, sy);
    draw(new Pen(this.ctx, this.fine / Math.abs(sy), this.edge, this.rim / Math.abs(sy)));
    this.ctx.restore();
  }
  clip(points: readonly Pt[], draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
}

/** The colours of one row; rows far away are paler. */
interface Look {
  ink: string;
  pale: string;
  gold: string;
  red: string;
  green: string;
  leaf: string;
  deep: string;
  blue: string;
  trunk: string;
  skins: string[];
  bright: string[];
}

interface Stone {
  front: string;
  side: string;
  ledge: string;
  trim: string;
  accent: string;
  line: string;
}

interface Station {
  x: number;
  y: number;
  angle: number;
}

/** Even steps along a smooth line. */
function walk(points: readonly Pt[], step: number): Station[] {
  const n = points.length;
  const at = (i: number) => points[Math.max(0, Math.min(n - 1, i))];
  const dense: [number, number][] = [];
  for (let i = 0; i < n - 1; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let s = 0; s < 14; s++) {
      const t = s / 14;
      const curve = (k: 0 | 1) => 0.5 * (2 * p1[k] + (p2[k] - p0[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t * t + (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * t ** 3);
      dense.push([curve(0), curve(1)]);
    }
  }
  dense.push([points[n - 1][0], points[n - 1][1]]);
  const stations: Station[] = [];
  let left = 0;
  for (let i = 1; i < dense.length; i++) {
    const [[ax, ay], [bx, by]] = [dense[i - 1], dense[i]];
    const long = Math.hypot(bx - ax, by - ay);
    const angle = Math.atan2(by - ay, bx - ax);
    while (left <= long && long > 0) {
      stations.push({ x: mix(ax, bx, left / long), y: mix(ay, by, left / long), angle });
      left += step;
    }
    left -= long;
  }
  return stations;
}

// ── Feathered serpent ──

/** Head that looks along +x, about 1 long from the neck to the nose. */
function drawSerpentHead(p: Pen, [a, b, c]: readonly string[], look: Look) {
  const { ink, pale, gold, red } = look;
  // Ruff of plumes behind the jaw
  const plumes = 9;
  for (let i = 0; i < plumes; i++) {
    const turn = mix(-2.75, 2.35, i / (plumes - 1));
    const long = 0.78 - 0.16 * Math.abs(i / (plumes - 1) - 0.42);
    p.in(0.08, -0.05, 1, 1, turn, (f) => {
      f.form([[0.1, -0.05, 1], [long * 0.6, -0.12], [long, -0.02, 1], [long * 0.6, 0.11], [0.1, 0.05, 1]], [a, b, gold, c][i % 4]);
      if (f.fine < 0.05) {
        f.line([[0.2, 0], [long * 0.86, -0.012]], ink, 0.018);
        f.disc(long * 0.72, -0.01, 0.045, pale);
      }
    });
  }
  // Tongue, lower jaw, upper jaw with a curled nose
  p.form(ribbon([[0.6, 0.12], [0.86, 0.2], [1.04, 0.1], [1.18, 0.2]], [0.07, 0.06, 0.045, 0.01]), red);
  p.form(ribbon([[0.98, 0.13], [1.12, 0.04], [1.22, 0.06]], [0.045, 0.035, 0.01]), red);
  p.form([[-0.1, 0.06], [0.14, 0.24], [0.44, 0.33], [0.76, 0.31], [0.83, 0.23], [0.7, 0.19], [0.42, 0.13], [0.2, 0.02]], b);
  p.form([[0.24, 0.02, 1], [0.76, 0.04, 1], [0.74, 0.2, 1], [0.42, 0.14, 1]], ink);
  for (const x of [0.42, 0.55, 0.68]) p.fill([[x - 0.035, 0.215, 1], [x, 0.11, 1], [x + 0.035, 0.225, 1]], pale);
  p.form([[-0.16, 0.12], [-0.2, -0.18], [-0.02, -0.36], [0.24, -0.4], [0.42, -0.29], [0.62, -0.24], [0.76, -0.33], [0.74, -0.45], [0.64, -0.43, 1], [0.7, -0.58], [0.88, -0.56], [0.97, -0.36], [0.93, -0.1], [0.84, 0.03], [0.6, 0.05], [0.36, 0.02], [0.14, 0.12]], a);
  for (const [x, long] of [[0.84, 0.17], [0.7, 0.12], [0.57, 0.1]]) p.form([[x - 0.045, 0.0, 1], [x + 0.045, -0.01, 1], [x + 0.005, long, 1]], pale);
  if (p.fine < 0.05) {
    p.line([[-0.1, 0.06], [0.16, 0.01], [0.38, -0.06], [0.64, -0.06], [0.86, -0.04]], b, 0.05);
    p.dots([[0.42, -0.14], [0.62, -0.13], [0.82, -0.17]], gold, 0.05, 0.1);
  }
  // Eye under a scroll-shaped brow
  p.form([[0.02, -0.2], [0.06, -0.46], [0.24, -0.56], [0.42, -0.46], [0.4, -0.33], [0.28, -0.4], [0.18, -0.32], [0.2, -0.18]], c);
  p.disc(0.23, -0.2, 0.125, pale, ink);
  p.disc(0.26, -0.19, 0.062, ink);
}

/** Body of feathers from the tail to the neck, laid like roof tiles. */
function drawSerpent(p: Pen, path: readonly Pt[], wide: number, colors: readonly string[], look: Look, head: number) {
  const step = Math.max(wide * 0.52, p.fine * 2.6);
  const line = walk(path, step);
  const n = line.length;
  if (n < 4) return;
  const thick = (i: number) => wide * Math.min(1, 0.22 + (i / n) * 3.2) * (i > n - 6 ? mix(0.86, 1, (n - i) / 6) : 1);
  const spine = line.map(({ x, y }): Pt => [x, y]);
  const outline = ribbon(spine, line.map((_, i) => thick(i)), 1);
  // A dark edge keeps the body clear of the wall
  p.line(outline, look.ink, p.rim * 2 + wide * 0.12, true);
  p.fill(outline, colors[0]);
  const rows = wide > p.fine * 9 ? 3 : 1;
  for (let i = 0; i < n; i++) {
    const { x, y, angle } = line[i];
    const w = thick(i);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const at = (u: number, v: number, corner?: 1): Pt => [x + cos * u - sin * v, y + sin * u + cos * v, corner];
    const color = [colors[0], colors[1], look.gold, colors[2]][i % 4];
    if (i % 5 === 2 && i > 5 && i < n - 4) {
      // Longer plumes on the back
      for (const side of [-1]) p.form([at(step, side * w * 0.36, 1), at(-step * 0.5, side * w * 0.92), at(-step * 2.0, side * w * 1.02, 1), at(-step, side * w * 0.4, 1)], [colors[1], look.gold, colors[2]][Math.floor(i / 5) % 3]);
    }
    const [front, back] = [step * 0.9, -step * 1.15];
    if (rows === 1) p.fill([at(front, -w / 2, 1), at(front, w / 2, 1), at(-step * 0.2, w / 2, 1), at(back, 0, 1), at(-step * 0.2, -w / 2, 1)], color);
    else {
      for (const v of [-0.33, 0.33, 0]) {
        const half = w * 0.18;
        const c = v * w;
        const reach = v ? back * 0.72 : back;
        const tone = v ? lerpColor(color, look.ink, 0.16) : color;
        const feather = [at(front, c - half, 1), at(front, c + half, 1), at(reach * 0.4, c + half), at(reach, c, 1), at(reach * 0.4, c - half)];
        if (wide > p.fine * 18) p.form(feather, tone, lerpColor(color, look.ink, 0.6));
        else p.fill(feather, tone);
      }
    }
  }
  const { x, y, angle } = line[n - 1];
  const flip = Math.cos(angle) < 0 ? -1 : 1;
  p.in(x, y, head, head * flip, angle, (h) => drawSerpentHead(h, colors, look));
}

// ── Pyramid. Front width 1, foot at y = 0, light from the left. ──

const DEPTH_X = 0.42;
const DEPTH_Y = 0.17;
const BODY = 0.52;

interface Plan {
  tiers: number;
  inset: number;
  /** Shift of the front plane at a height share from 0 to 1. */
  shift: (t: number) => number;
  half: (t: number) => number;
  level: (t: number) => number;
}

function planFor(tiers: number): Plan {
  const inset = 0.33 / tiers;
  const total = 0.33 * 0.62;
  return {
    tiers,
    inset,
    shift: (t) => t * total * DEPTH_X,
    half: (t) => 0.5 - 0.33 * t,
    level: (t) => -(BODY * t + total * DEPTH_Y * t),
  };
}

function drawMask(p: Pen, x: number, y: number, size: number, stone: Stone, look: Look) {
  p.in(x, y, size, size, 0, (m) => {
    for (const s of [-1, 1]) {
      m.form([[s * 0.4, -0.75, 1], [s * 0.68, -0.72, 1], [s * 0.68, -0.18, 1], [s * 0.4, -0.2, 1]], stone.accent);
      m.disc(s * 0.54, -0.45, 0.1, look.gold);
    }
    m.form([[-0.34, -1.06, 1], [-0.2, -0.94, 1], [-0.1, -1.16, 1], [0, -0.96, 1], [0.1, -1.16, 1], [0.2, -0.94, 1], [0.34, -1.06, 1], [0.38, -0.86, 1], [-0.38, -0.86, 1]], stone.trim);
    m.form([[-0.42, -0.88, 1], [0.42, -0.88, 1], [0.42, -0.2], [0.28, 0, 1], [-0.28, 0, 1], [-0.42, -0.2]], look.gold);
    for (const s of [-1, 1]) {
      m.fill([[s * 0.06, -0.58, 1], [s * 0.16, -0.68], [s * 0.3, -0.66], [s * 0.37, -0.56, 1], [s * 0.24, -0.49]], look.pale);
      m.disc(s * 0.21, -0.58, 0.066, look.ink);
      m.line([[s * 0.06, -0.72], [s * 0.2, -0.79], [s * 0.37, -0.72]], look.ink, 0.05);
      m.fill([[s * 0.24, -0.42, 1], [s * 0.39, -0.42, 1], [s * 0.39, -0.33, 1], [s * 0.24, -0.33, 1]], look.red);
    }
    m.line([[0.0, -0.66], [-0.02, -0.5], [-0.1, -0.38], [0, -0.345], [0.1, -0.38]], lerpColor(look.gold, look.ink, 0.6), 0.045);
    m.form([[-0.24, -0.22], [-0.1, -0.25], [0, -0.235], [0.1, -0.25], [0.24, -0.22], [0.12, -0.08], [-0.12, -0.08]], look.red);
    m.line([[-0.2, -0.2], [0, -0.175], [0.2, -0.2]], look.pale, 0.05);
  });
}

/** A framed strip of zigzag, discs or steps on the face of a tier. */
function drawFrieze(p: Pen, x0: number, x1: number, top: number, low: number, design: number, stone: Stone, look: Look) {
  const tall = low - top;
  if (x1 - x0 < tall * 0.6) return;
  p.fill([[x0, top, 1], [x1, top, 1], [x1, low, 1], [x0, low, 1]], stone.accent);
  if (tall < p.fine * 4) return;
  const step = (x1 - x0) / Math.max(1, Math.round((x1 - x0) / (tall * 0.95)));
  const count = Math.round((x1 - x0) / step);
  const bright = contrastingColor(stone.accent, [look.gold, look.pale, look.ink], 1.5);
  if (design === 0) {
    const zig: Pt[] = [];
    for (let i = 0; i <= count; i++) {
      zig.push([x0 + i * step, low - tall * 0.12, 1]);
      if (i < count) zig.push([x0 + (i + 0.5) * step, top + tall * 0.16, 1]);
    }
    p.fill([[x0, low, 1], ...zig, [x1, low, 1]], bright);
    p.line(zig, stone.line, tall * 0.1);
  } else if (design === 1) {
    for (let i = 0; i < count; i++) {
      p.disc(x0 + (i + 0.5) * step, (top + low) / 2, tall * 0.34, bright);
      p.disc(x0 + (i + 0.5) * step, (top + low) / 2, tall * 0.14, stone.line);
    }
  } else {
    for (let i = 0; i < count; i++) {
      const [x, w, h] = [x0 + i * step, step / 4, tall / 4];
      p.fill([[x, low, 1], [x, low - h, 1], [x + w, low - h, 1], [x + w, low - h * 2, 1], [x + w * 2, low - h * 2, 1], [x + w * 2, low - h * 3.2, 1], [x + w * 3, low - h * 3.2, 1], [x + w * 3, low, 1]], bright);
    }
  }
}

function drawPyramid(p: Pen, plan: Plan, design: number, stone: Stone, look: Look, own: readonly number[]) {
  const { tiers, shift, half, level } = plan;
  const depth = (k: number) => 0.62 * (1 - 0.66 * (k / tiers));
  for (let k = 0; k < tiers; k++) {
    const t = k / tiers;
    const [s, h, y0] = [shift(t), half(t), level(t)];
    const y1 = y0 - BODY / tiers;
    const [dx, dy] = [depth(k) * DEPTH_X, -depth(k) * DEPTH_Y];
    const slope = 0.014;
    const right = s + h;
    p.form([[right, y0, 1], [right + dx, y0 + dy, 1], [right + dx - slope, y1 + dy, 1], [right - slope, y1, 1]], stone.side);
    p.form([[s - h, y0, 1], [right, y0, 1], [right - slope, y1, 1], [s - h + slope, y1, 1]], stone.front);
    p.form([[s - h + slope, y1, 1], [right - slope, y1, 1], [right + dx - slope, y1 + dy, 1], [s - h + slope + dx, y1 + dy, 1]], stone.ledge);
    const tall = BODY / tiers;
    const [top, low] = [y1 + tall * 0.2, y0 - tall * 0.24];
    const kind = (design + k) % 3;
    if (k === 1 && tall > p.fine * 10) {
      for (const side of [-1, 1]) {
        drawFrieze(p, s + (side < 0 ? -h + 0.03 : 0.3), s + (side < 0 ? -0.3 : h - 0.03), top, low, kind, stone, look);
        drawMask(p, s + side * 0.215, y0 - tall * 0.05, tall * 0.82, stone, look);
      }
    } else {
      drawFrieze(p, s - h + 0.03, s - 0.13, top, low, kind, stone, look);
      drawFrieze(p, s + 0.13, right - 0.03, top, low, kind, stone, look);
    }
    // The same band goes on around the shaded side
    const from = 0.12;
    const cut = lerpColor(stone.accent, look.ink, 0.45);
    p.fill([[right + dx * from - slope * 0.3, low + dy * from, 1], [right + dx * 0.9 - slope * 0.3, low + dy * 0.9, 1], [right + dx * 0.9 - slope * 0.8, top + dy * 0.9, 1], [right + dx * from - slope * 0.8, top + dy * from, 1]], cut);
  }

  // Steep stairs
  const [sx, sy] = [shift(1), level(1)];
  const wide = 0.088;
  const stair = (from: number, to: number, a: number, b: number): Pt[] => [[sx * from + a, sy * from, 1], [sx * from + b, sy * from, 1], [sx * to + b, sy * to, 1], [sx * to + a, sy * to, 1]];
  p.form(stair(0, 1, wide + 0.034, wide + 0.056), stone.side);
  p.form(stair(0, 1, -wide, wide), stone.front);
  const steps = Math.max(8, Math.min(26, Math.floor(BODY / (p.fine * 3.2))));
  for (let i = 0; i < steps; i++) p.fill(stair((i + 0.56) / steps, (i + 1) / steps, -wide, wide), stone.ledge);
  for (let i = 0; i < steps; i++) p.fill(stair(i / steps, (i + 0.24) / steps, -wide, wide), lerpColor(stone.front, look.ink, 0.38));
  for (const side of [-1, 1]) p.form(stair(0, 1.005, side * wide - (side < 0 ? 0.036 : 0), side * wide + (side < 0 ? 0 : 0.036)), stone.trim);

  // Carved snake heads at the foot of the stairs
  for (const side of [-1, 1]) {
    p.in(side * (wide + 0.03), -0.028, side * 0.105, 0.105, 0, (h) => {
      for (const [a, tone] of [[-1.25, stone.accent], [-0.75, look.gold], [-0.25, stone.accent]] as const) h.in(0.0, -0.2, 1, 1, a, (f) => f.form([[-0.13, 0, 1], [-0.16, -0.46], [0, -0.74, 1], [0.16, -0.46], [0.13, 0, 1]], tone));
      h.form([[-0.32, 0.28, 1], [-0.3, -0.24], [0.0, -0.44], [0.36, -0.4], [0.66, -0.34], [0.8, -0.54], [1.02, -0.46], [1.08, -0.14], [0.94, 0.02], [0.4, 0.05], [0.9, 0.14], [0.84, 0.28, 1]], stone.trim);
      h.fill([[0.36, 0.0], [0.9, -0.01, 1], [0.86, 0.15, 1], [0.4, 0.09]], look.red);
      h.fill([[0.72, -0.02, 1], [0.86, -0.02, 1], [0.79, 0.13, 1]], look.pale);
      h.form([[0.1, -0.16], [0.24, -0.3], [0.44, -0.2, 1], [0.26, -0.1]], look.gold);
      h.disc(0.28, -0.2, 0.05, look.ink);
    });
  }

  // The house on top
  p.in(sx + 0.03, sy - 0.006, 1, 1, 0, (h) => {
    const [w, tall] = [0.15, 0.115];
    const [dx, dy] = [0.075, -0.03];
    h.form([[w, 0, 1], [w + dx, dy, 1], [w + dx, dy - tall, 1], [w, -tall, 1]], stone.side);
    h.form([[-w, 0, 1], [w, 0, 1], [w, -tall, 1], [-w, -tall, 1]], stone.front);
    h.form([[-0.05, 0, 1], [0.05, 0, 1], [0.05, -0.078, 1], [-0.05, -0.078, 1]], look.ink);
    for (const s of [-1, 1]) h.form([[s * 0.075 - 0.012, 0, 1], [s * 0.075 + 0.012, 0, 1], [s * 0.075 + 0.012, -0.088, 1], [s * 0.075 - 0.012, -0.088, 1]], stone.accent);
    const lip = 0.022;
    h.form([[w + lip, -tall, 1], [w + lip + dx, dy - tall, 1], [w + dx, dy - tall - 0.062, 1], [w - 0.012, -tall - 0.062, 1]], stone.side);
    h.form([[-w - lip, -tall, 1], [w + lip, -tall, 1], [w - 0.012, -tall - 0.062, 1], [-w + 0.012, -tall - 0.062, 1]], stone.trim);
    drawFrieze(h, -w + 0.012, w - 0.012, -tall - 0.052, -tall - 0.014, design % 3, { ...stone, accent: stone.accent }, look);
    // Roof comb with a mask or a row of merlons
    const roof = -tall - 0.062;
    if (own[0] < 0.55) {
      h.form([[-0.1, roof, 1], [0.1, roof, 1], [0.1, roof - 0.05, 1], [0.06, roof - 0.05, 1], [0.06, roof - 0.1, 1], [-0.06, roof - 0.1, 1], [-0.06, roof - 0.05, 1], [-0.1, roof - 0.05, 1]], stone.front);
      drawMask(h, 0, roof - 0.004, 0.092, stone, look);
    } else {
      for (let i = 0; i < 5; i++) {
        const x = -0.116 + i * 0.058;
        h.form([[x - 0.022, roof, 1], [x + 0.022, roof, 1], [x + 0.022, roof - 0.026, 1], [x + 0.01, roof - 0.026, 1], [x + 0.01, roof - 0.05, 1], [x - 0.01, roof - 0.05, 1], [x - 0.01, roof - 0.026, 1], [x - 0.022, roof - 0.026, 1]], i % 2 ? stone.accent : stone.trim);
      }
    }
  });
}

/** A visitor on the stairs, 1 tall. */
function drawVisitor(p: Pen, skin: string, cloak: string, plume: string, look: Look) {
  p.form([[-0.1, 0, 1], [-0.08, -0.2], [0.08, -0.2], [0.1, 0, 1]], skin);
  p.form([[-0.2, -0.14, 1], [-0.17, -0.5], [-0.08, -0.7], [0.08, -0.7], [0.17, -0.5], [0.2, -0.14, 1]], cloak);
  p.line([[-0.17, -0.24], [0, -0.21], [0.17, -0.24]], look.gold, 0.05);
  for (const a of [-0.7, 0, 0.7]) p.in(0, -0.92, 1, 1, a, (f) => f.form([[-0.05, 0, 1], [-0.09, -0.22], [0, -0.38, 1], [0.09, -0.22], [0.05, 0, 1]], a ? plume : look.gold));
  p.disc(0, -0.82, 0.125, skin, p.edge);
  p.line([[-0.115, -0.88], [0.115, -0.88]], cloak, 0.05);
}

// ── Plants and birds ──

function drawMaize(p: Pen, x: number, foot: number, tall: number, look: Look, own: readonly number[]) {
  if (tall < p.fine * 34) {
    // Far away only the silhouette and the cobs are left
    for (const [lean, tone] of [[-0.3, look.leaf], [0.32, look.green], [0.02, look.leaf]] as const) p.fill([[x - tall * 0.05, foot, 1], [x + lean * tall * 0.7, foot - tall * 0.62], [x + lean * tall, foot - tall * (1 - Math.abs(lean)), 1], [x + lean * tall * 0.4, foot - tall * 0.5], [x + tall * 0.05, foot, 1]], tone);
    p.disc(x + (own[1] - 0.5) * tall * 0.3, foot - tall * 0.5, tall * 0.1, look.gold);
    return;
  }
  p.in(x, foot, tall, tall, (own[0] - 0.5) * 0.16, (m) => {
    const blade = (y: number, side: number, long: number, tone: string) =>
      m.form(ribbon([[0, y], [side * long * 0.45, y - 0.17], [side * long, y - 0.02], [side * long * 1.12, y + 0.12]], [0.03, 0.075, 0.05, 0.004]), tone);
    m.form(ribbon([[0, 0], [0.01, -0.5], [0, -0.93]], [0.05, 0.04, 0.02]), look.leaf);
    blade(-0.2, -1, 0.34, look.leaf);
    blade(-0.3, 1, 0.36, look.green);
    blade(-0.52, -1, 0.32, look.green);
    blade(-0.64, 1, 0.28, look.leaf);
    for (const [y, side] of [[-0.42, 1], [-0.56, -1]] as const) {
      m.in(side * 0.03, y, side, 1, 0.42, (c) => {
        c.line([[0, -0.21], [0.03, -0.27], [0.0, -0.32]], look.red, 0.02);
        c.form([[-0.045, 0, 1], [-0.056, -0.12], [0, -0.24], [0.056, -0.12], [0.045, 0, 1]], look.gold);
        if (c.fine < 0.014) for (const dx of [-0.026, 0, 0.026]) c.dots([[dx, -0.05], [dx, -0.19]], lerpColor(look.gold, look.ink, 0.35), 0.013, 0.027);
        c.form([[-0.05, 0.02, 1], [-0.075, -0.07], [-0.05, -0.14, 1], [0, -0.04, 1], [0.05, -0.14, 1], [0.075, -0.07], [0.05, 0.02, 1]], look.green);
      });
    }
    for (const a of [-0.5, 0, 0.5]) m.line([[0, -0.9], [a * 0.1, -1.0], [a * 0.24, -1.07 + Math.abs(a) * 0.06]], look.gold, 0.022);
  });
}

function drawPalm(p: Pen, x: number, foot: number, tall: number, look: Look, own: readonly number[]) {
  const lean = (own[0] - 0.5) * 0.3 * tall;
  const [tx, ty] = [x + lean, foot - tall * 0.74];
  p.form(ribbon([[x, foot], [x + lean * 0.3, foot - tall * 0.4], [tx, ty]], [tall * 0.07, tall * 0.045, tall * 0.045]), look.trunk);
  for (const a of [-2.05, 2.05, -1.5, 1.5, -0.95, 0.95, -0.4, 0.4]) {
    const long = tall * 0.4;
    const [ex, ey] = [tx + Math.sin(a) * long, ty - Math.cos(a) * long * 0.7 + tall * 0.05];
    const [mx, my] = [tx + Math.sin(a) * long * 0.5, ty - Math.cos(a) * long * 0.42 - tall * 0.09];
    p.form(ribbon([[tx, ty], [mx, my], [ex, ey]], [tall * 0.03, tall * 0.1, tall * 0.006], 7), Math.abs(a) > 1.2 ? look.leaf : look.green);
    p.line([[tx, ty], [mx, my], [ex, ey]], look.deep, tall * 0.01);
  }
}

/** A tall forest tree with a flat crown in layers. */
function drawCeiba(p: Pen, x: number, foot: number, tall: number, look: Look, own: readonly number[]) {
  p.form([[x - tall * 0.13, foot, 1], [x - tall * 0.04, foot - tall * 0.12], [x - tall * 0.032, foot - tall * 0.6, 1], [x + tall * 0.032, foot - tall * 0.6, 1], [x + tall * 0.04, foot - tall * 0.12], [x + tall * 0.13, foot, 1], [x + tall * 0.02, foot - tall * 0.03, 1]], look.trunk);
  for (const s of [-1, 1]) p.form(ribbon([[x, foot - tall * 0.45], [x + s * tall * 0.1, foot - tall * 0.58], [x + s * tall * 0.2, foot - tall * 0.66]], [tall * 0.04, tall * 0.03, tall * 0.015]), look.trunk);
  const puffs = [[-0.2, -0.66, 0.17], [0.21, -0.68, 0.18], [0.0, -0.78, 0.22], [-0.1, -0.9, 0.15], [0.13, -0.92, 0.13]];
  puffs.forEach(([dx, dy, r], i) => {
    const wide = r * (0.94 + own[1] * 0.16);
    const crown: Pt[] = Array.from({ length: 18 }, (_, k): Pt => {
      const a = (k / 18) * TAU;
      const bump = k % 2 ? 1 : 0.88;
      return [x + (dx + Math.cos(a) * wide * bump) * tall, foot + (dy + Math.sin(a) * wide * 0.56 * bump) * tall];
    });
    p.form(crown, i % 2 ? look.leaf : look.green);
    if (tall * wide > p.fine * 16) {
      for (let k = 0; k < 7; k++) {
        const [lx, ly] = [x + (dx + (((k * 0.37 + own[2]) % 1) - 0.5) * wide * 1.3) * tall, foot + (dy + (((k * 0.61 + own[3]) % 1) - 0.5) * wide * 0.62) * tall];
        p.line([[lx - tall * 0.02, ly], [lx, ly - tall * 0.012], [lx + tall * 0.02, ly]], look.deep, tall * 0.008);
      }
    }
  });
}

/** A tuft of large leaves at the foot of a wall. */
function drawBush(p: Pen, x: number, foot: number, size: number, look: Look, own: readonly number[], flower: string) {
  const leaves = [-1.25, 1.25, -0.85, 0.85, -0.42, 0.42, 0.02];
  leaves.forEach((a, i) => {
    p.in(x, foot, size, size, a + (own[i % own.length] - 0.5) * 0.2, (l) => {
      const long = 0.74 + own[(i + 2) % own.length] * 0.3;
      l.form([[-0.03, 0, 1], [-0.17, -long * 0.42], [-0.1, -long * 0.8], [0, -long, 1], [0.1, -long * 0.8], [0.17, -long * 0.42], [0.03, 0, 1]], [look.leaf, look.green, look.deep][i % 3]);
      if (l.fine < 0.03) {
        l.line([[0, -0.05], [0, -long * 0.9]], lerpColor(look.green, look.pale, 0.35), 0.018);
        for (const s of [-1, 1]) for (const y of [0.3, 0.5, 0.68]) l.line([[0, -long * y], [s * 0.1, -long * (y + 0.1)]], lerpColor(look.green, look.pale, 0.35), 0.012);
      }
    });
  });
  if (own[3] < 0.55) {
    const [fx, fy] = [x + (own[0] - 0.5) * size * 0.4, foot - size * 0.72];
    for (let k = 0; k < 5; k++) p.in(fx, fy, size, size, (k / 5) * TAU, (f) => f.form([[0, 0, 1], [-0.07, -0.1], [0, -0.2, 1], [0.07, -0.1]], flower));
    p.disc(fx, fy, size * 0.05, look.gold, p.edge);
  }
}

/** A macaw. Perched it is 1 tall, in flight 1 wide; it looks right. */
function drawMacaw(p: Pen, flying: boolean, [a, b, c]: readonly string[], look: Look, beat: number) {
  const head = (x: number, y: number) => {
    p.form([[x - 0.12, y + 0.08], [x - 0.12, y - 0.07], [x, y - 0.14], [x + 0.11, y - 0.09], [x + 0.13, y + 0.02], [x + 0.06, y + 0.11]], a);
    p.fill([[x + 0.02, y - 0.05], [x + 0.11, y - 0.07], [x + 0.12, y + 0.04], [x + 0.03, y + 0.05]], look.pale);
    p.form([[x + 0.1, y - 0.075, 1], [x + 0.21, y - 0.05], [x + 0.21, y + 0.09, 1], [x + 0.14, y + 0.03], [x + 0.11, y + 0.05]], look.ink);
    p.disc(x + 0.055, y - 0.015, 0.022, look.ink);
  };
  if (flying) {
    const wing = (up: boolean) => {
      const s = up ? -1 : 1;
      p.in(0, 0, 1, s, s * (0.12 - beat * 0.3), (w) => {
        for (let i = 0; i < 6; i++) {
          // Flight feathers, the outer ones longest
          const [rx, ry, tx, ty] = [mix(0.06, -0.12, i / 5), mix(0.3, 0.06, i / 5), mix(-0.1, -0.33, (i / 5) ** 0.8), mix(0.72, 0.2, i / 5)];
          w.form([[rx + 0.045, ry - 0.02, 1], [mix(rx, tx, 0.6) + 0.055, mix(ry, ty, 0.6)], [tx, ty, 1], [mix(rx, tx, 0.6) - 0.035, mix(ry, ty, 0.6) - 0.02], [rx - 0.05, ry - 0.03, 1]], i % 2 ? c : lerpColor(c, look.ink, 0.2));
        }
        w.form([[0.14, 0.0, 1], [0.15, 0.2], [0.07, 0.4], [-0.04, 0.33], [-0.15, 0.16], [-0.15, 0.0, 1]], b);
        w.fill([[0.12, 0.0, 1], [0.13, 0.18], [0.07, 0.29], [-0.01, 0.2], [-0.08, 0.0, 1]], a);
      });
    };
    wing(true);
    for (const [dy, tone] of [[-0.03, c], [0.035, b], [0, a]] as const) p.form([[-0.2, -0.03 + dy, 1], [-0.7 + Math.abs(dy) * 4, dy, 1], [-0.2, 0.03 + dy, 1]], tone);
    p.form([[-0.26, 0], [-0.04, -0.09], [0.2, -0.07], [0.26, 0.02], [0.12, 0.09], [-0.1, 0.08]], a);
    head(0.27, -0.02);
    wing(false);
  } else {
    for (const [dx, tone] of [[-0.05, c], [0.05, b], [0, a]] as const) p.form([[-0.09 + dx, -0.36, 1], [0.05 + dx, -0.36, 1], [-0.1 + dx, 0.32 - Math.abs(dx) * 2, 1]], tone);
    p.form([[-0.08, -0.84], [0.1, -0.84], [0.17, -0.6], [0.1, -0.34], [-0.04, -0.24], [-0.13, -0.42], [-0.14, -0.66]], a);
    p.form([[-0.12, -0.72], [0.02, -0.7], [0.03, -0.48], [-0.1, -0.14, 1], [-0.17, -0.42]], c);
    p.fill([[-0.11, -0.7], [0.01, -0.68], [0.0, -0.55], [-0.14, -0.52]], b);
    head(0.02, -0.86);
  }
}

// scheme-mode: semantic — bg tints the sky and far rows, foregrounds by hue for leaves, stone, sun and serpents
export const steppedTempleSerpents: PatternGenerator = {
  name: 'stepped-temple-serpents',
  displayName: 'Stepped Temple Serpents',
  description:
    'Stepped pyramids with steep stairs, masks and zigzag friezes rise from the jungle while feathered serpents wind down their steps, with macaws, maize fields and a low sun. Mesoamerica, Maya and Aztec age, Mexico.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const templeSize = getParam(options, paramDefs, 'templeSize');
    const serpents = getParam(options, paramDefs, 'serpents');
    const jungle = getParam(options, paramDefs, 'jungle');
    const granularity = getParam(options, paramDefs, 'granularity');
    const oversample = getOversampleScale(options);
    const place = forkPlaces(rand);

    // ── Colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    let [pale, ink] = [tones[0], tones[tones.length - 1]];
    if (contrastRatio(pale, ink) < 4) {
      if (night) pale = lerpColor(pale, '#ffffff', 0.8);
      else ink = lerpColor(ink, '#000000', 0.8);
    }
    const middle = [...new Set(fgColors)].filter((color) => contrastRatio(color, pale) >= 1.2 && contrastRatio(color, ink) >= 1.2);
    const single = middle.length < 2;
    const base = middle[0] ?? ink;
    const strong = single ? [0.08, 0.45, 0.72, 0.28, 0.6].map((t) => lerpColor(lerpColor(base, ink, 0.4), pale, t)) : middle;
    const hue = (degrees: number, tint: number, without: string[] = []) =>
      single ? lerpColor(lerpColor(base, ink, 0.4), pale, tint) : nearestHue(without.reduce((list, color) => withoutColor(list, color), strong), degrees);
    const green = hue(140, 0.3);
    const gold = hue(44, 0.78, [green]);
    const red = hue(8, 0.12, [green, gold]);
    const blue = hue(215, 0.2, [green, gold, red]);
    const sky = lerpColor(bg, single ? pale : night ? blue : lerpColor(gold, red, 0.35), night ? (single ? 0.06 : 0.17) : 0.16);
    const warm = hasWarmth(fgColors) && !single;
    const lookAt = (haze: number): Look => {
      const far = (color: string) => lerpColor(color, sky, haze);
      return {
        ink: far(lerpColor(ink, pale, night ? 0.02 : 0)),
        pale: far(pale),
        gold: far(gold),
        red: far(red),
        green: far(lerpColor(green, ink, night ? 0.22 : 0.02)),
        leaf: far(lerpColor(green, ink, night ? 0.45 : 0.28)),
        deep: far(lerpColor(green, ink, night ? 0.66 : 0.55)),
        blue: far(blue),
        trunk: far(lerpColor(single ? base : lerpColor(red, gold, 0.4), ink, 0.45)),
        skins: warm ? ['#8a5433', '#a86a42', '#6f4228'].map(far) : [far(lerpColor(pale, ink, 0.45))],
        bright: strong.map(far),
      };
    };

    const { width, height } = enterVisibleFrame(ctx, options);
    const marginX = ((oversample - 1) * width) / 2;
    const marginY = ((oversample - 1) * height) / 2;
    const short = Math.min(width, height);
    const unit = short / granularity;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const penAt = (look: Look, rim: number) => new Pen(ctx, 1, look.ink, rim);

    // ── Sky with a stepped sun and stepped clouds ──
    ctx.fillStyle = sky;
    ctx.fillRect(-marginX, -marginY, width * oversample, height * oversample);
    const whole = rolls(place(0), 8);
    const heading = whole[0] < 0.5 ? 1 : -1;
    const sunR = short * mix(0.2, 0.25, whole[1]);
    const [sunX, sunY] = [width * mix(0.2, 0.8, whole[2]), height * 0.27];
    const sunTone = single ? lerpColor(sky, night ? pale : base, night ? 0.75 : 0.42) : lerpColor(gold, sky, 0.12);
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * TAU;
      ctx.fillStyle = lerpColor(sky, i % 2 ? sunTone : single ? base : red, i % 2 ? 0.55 : single ? 0.18 : 0.32);
      ctx.beginPath();
      ctx.moveTo(sunX + Math.cos(a - 0.1) * sunR * 1.1, sunY + Math.sin(a - 0.1) * sunR * 1.1);
      ctx.lineTo(sunX + Math.cos(a) * sunR * (i % 2 ? 1.42 : 1.28), sunY + Math.sin(a) * sunR * (i % 2 ? 1.42 : 1.28));
      ctx.lineTo(sunX + Math.cos(a + 0.1) * sunR * 1.1, sunY + Math.sin(a + 0.1) * sunR * 1.1);
      ctx.fill();
    }
    [[1.04, lerpColor(sky, single ? base : red, single ? 0.3 : 0.62)], [0.95, sunTone], [0.7, lerpColor(sunTone, single ? base : red, single ? 0.16 : 0.24)], [0.62, sunTone]].forEach(([r, tone]) => {
      ctx.fillStyle = tone as string;
      ctx.beginPath();
      ctx.arc(sunX, sunY, sunR * (r as number), 0, TAU);
      ctx.fill();
    });
    const cloud = lerpColor(sky, pale, night ? 0.24 : 0.7);
    const puff = 0.045 * Math.max(unit, short * 0.45);
    for (let i = 0; i < 5; i++) {
      const r = rolls(place(1, i), 4);
      const [cx, cy] = [width * ((i + r[0]) / 5), height * mix(0.05, 0.3, r[1])];
      ctx.fillStyle = cloud;
      const n = 4 + Math.floor(r[2] * 3);
      for (let k = 0; k < 3; k++) {
        const half = (n - k * 1.5) * puff * 0.62;
        ctx.fillRect(cx - half + k * puff * 0.3 * (r[3] < 0.5 ? 1 : -1), cy - k * puff * 0.52, half * 2, puff * 0.53);
      }
    }

    // ── Rows of temples, planned from the front row up ──
    const crest = height * 0.5;
    const front = height * 0.91;
    const nearOf = (y: number) => Math.max(0, Math.min(1, (y - crest) / (front - crest)));
    const rows: { y: number; near: number; row: number }[] = [];
    for (let y = front, row = 0; y > crest - 0.05 * unit && row < 60; row++) {
      rows.push({ y, near: nearOf(y), row });
      y -= (0.22 + 0.13 * nearOf(y)) * unit;
    }
    rows.reverse();

    const stones = (single ? [0.62, 0.45, 0.74].map((t) => lerpColor(lerpColor(base, ink, 0.4), pale, t)) : withoutColor(withoutColor(strong, green), blue).map((color) => lerpColor(color, pale, 0.3)));
    const offset = Math.floor(whole[3] * 12);

    for (const { y: ground, near, row } of rows) {
      const haze = 0.62 * (1 - near) ** 1.2;
      const look = lookAt(haze);
      const own = rolls(place(2, row), 8);
      const size = unit * mix(0.46, 0.94, near) * templeSize;
      const s = unit * mix(0.46, 0.94, near);
      const pitch = size * 1.32;
      const pen = penAt(look, 0.0022 * s);
      const left = (step: number, shift: number) => Math.floor((-marginX - shift) / step) - 1;
      const right = width + marginX;

      // Hill and the wall of trees behind the temples
      const swell = (x: number) => ground - s * (0.2 + 0.035 * Math.sin((x / s) * 2.2 + own[0] * TAU) + 0.02 * Math.sin((x / s) * 5.1 + own[1] * TAU));
      const slice = Math.max(3, s * 0.05);
      const ridge: Pt[] = [];
      for (let i = left(slice, 0); i * slice < right + slice; i++) ridge.push([i * slice, swell(i * slice) + (i % 2 ? s * 0.012 : 0)]);
      ctx.fillStyle = look.deep;
      ctx.beginPath();
      ctx.moveTo(ridge[0][0], height + marginY);
      for (const [x, y] of ridge) ctx.lineTo(x, y);
      ctx.lineTo(right + slice * 2, height + marginY);
      ctx.fill();
      const treeStep = s * 0.25;
      for (let i = left(treeStep, 0); i * treeStep < right + treeStep; i++) {
        const r = rolls(place(3, row, i), 8);
        if (r[0] > 0.25 + 0.75 * jungle) continue;
        const x = (i + r[1]) * treeStep;
        const foot = swell(x) + s * 0.05;
        if (r[2] < 0.5) drawCeiba(pen, x, foot, s * mix(0.24, 0.36, r[3]), look, r);
        else drawPalm(pen, x, foot, s * mix(0.22, 0.34, r[3]), look, r);
      }
      ctx.fillStyle = lerpColor(look.green, look.gold, 0.25);
      ctx.beginPath();
      ctx.rect(-marginX, ground - s * 0.1, width * oversample, height);
      ctx.fill();

      // Maize between the temples
      const maizeStep = s * 0.085;
      for (const line of [0, 1]) {
        const foot = ground - s * (0.052 - line * 0.05);
        for (let i = left(maizeStep, 0); i * maizeStep < right + maizeStep; i++) {
          const r = rolls(place(4, row, i, line), 4);
          drawMaize(pen, (i + line * 0.5 + r[1] * 0.2) * maizeStep, foot, s * mix(0.13, 0.17, r[2]), look, r);
        }
      }

      // Temples
      const shift = own[2] * pitch;
      for (let i = left(pitch, shift); i * pitch + shift < right + pitch; i++) {
        const cx = i * pitch + shift;
        const r = rolls(place(5, row, i), 14);
        const at = wrapIndex(i + row + offset, stones.length);
        const face = lerpColor(stones[at], sky, haze);
        const others = withoutColor(look.bright, look.bright[wrapIndex(at + 1, look.bright.length)]);
        const stone: Stone = {
          front: face,
          side: lerpColor(face, look.ink, night ? 0.5 : 0.42),
          ledge: lerpColor(face, look.pale, 0.55),
          trim: contrastingColor(face, [others[wrapIndex(i + offset, others.length)], look.red, look.blue, look.ink], 1.4),
          accent: contrastingColor(face, [others[wrapIndex(i + offset + 1, others.length)], look.blue, look.red, look.ink], 1.5),
          line: lerpColor(face, look.ink, 0.72),
        };
        const plan = planFor(4 + Math.floor(r[0] * 3));
        const mirror = r[1] < 0.5 ? 1 : -1;
        pen.in(cx, ground, size, size, 0, (p) => {
          drawPyramid(p, plan, Math.floor(r[2] * 3), stone, look, r.slice(3));
          const guests = 1 + Math.floor(r[4] * 3);
          for (let k = 0; k < guests; k++) {
            const t = (k + 0.3 + r[5 + k] * 0.5) / guests;
            const color = look.bright[wrapIndex(i + k * 2, look.bright.length)];
            p.in(plan.shift(t) + (r[6 + k] - 0.5) * 0.1, plan.level(t), 0.062, 0.062, 0, (v) => drawVisitor(v, pick(look.skins, r[7]), contrastingColor(face, [color, look.pale, look.ink], 1.5), look.red, look));
          }
          const wants = wrapIndex(i + row, 2) === 0 ? 0 : 0.42;
          if (r[8] * 0.58 + wants > serpents || size < 60) return;
          const passes = 3;
          const path: Pt[] = [];
          const levels = Array.from({ length: passes }, (_, k) => mix(0.86, 0.2, k / (passes - 1)));
          let side = mirror;
          path.push([plan.shift(1) - side * 0.12, plan.level(1.0) - 0.0]);
          levels.forEach((t, k) => {
            const lower = k < passes - 1 ? mix(t, levels[k + 1], 0.5) : t * 0.45;
            const reach = plan.half(t) * 0.78;
            path.push([plan.shift(t) - side * reach * 0.55, plan.level(t + 0.05)], [plan.shift(t) + side * reach, plan.level(t - 0.07)]);
            path.push([plan.shift(lower) + side * (plan.half(lower) * 0.96), plan.level(lower)]);
            side = -side;
          });
          // Along the ground and up again
          const [ex] = path[path.length - 1];
          const out = Math.sign(ex);
          path.push([ex - out * 0.12, 0.012], [ex + out * 0.05, 0.05], [ex + out * 0.19, 0.0], [ex + out * 0.19, -0.13], [ex + out * 0.27, -0.2]);
          const colors = [look.bright[wrapIndex(i + 3 + offset, look.bright.length)], look.green, look.red];
          colors[0] = contrastingColor(face, [colors[0], look.blue, look.green, look.ink], 1.45);
          drawSerpent(p, path, 0.068, colors, look, 0.2);
        });
      }

      // Bushes, flowers and macaws in front
      const bushStep = s * 0.2;
      for (let i = left(bushStep, 0); i * bushStep < right + bushStep; i++) {
        const r = rolls(place(6, row, i), 9);
        if (r[0] > 0.15 + 0.6 * jungle) continue;
        drawBush(pen, (i + r[1]) * bushStep, ground + s * mix(0.045, 0.085, r[2]), s * mix(0.08, 0.14, r[3]), look, r.slice(1), look.bright[wrapIndex(i, look.bright.length)]);
      }
    }

    // ── Macaws on the wing ──
    const look = lookAt(0);
    const birdStep = Math.max(unit * 0.62, short * 0.2);
    const flock = penAt(look, 0.002 * unit);
    for (let i = Math.floor(-marginX / birdStep) - 1; i * birdStep < width + marginX + birdStep; i++) {
      const r = rolls(place(7, i), 6);
      if (r[0] > 0.72) continue;
      const wide = Math.max(unit * 0.15, short * 0.045) * mix(0.8, 1.1, r[1]);
      const at = Math.floor(r[2] * look.bright.length);
      flock.in((i + r[3]) * birdStep, height * mix(0.08, 0.36, r[4]), wide * heading, wide, -0.25 * r[5], (p) =>
        drawMacaw(p, true, [look.bright[at], look.bright[wrapIndex(at + 1, look.bright.length)], look.bright[wrapIndex(at + 2, look.bright.length)]], look, r[5]),
      );
    }
    ctx.restore();
  },
};
