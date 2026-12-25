import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'frontWidth', label: 'Width of the Fronts', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lights', label: 'Neon and Bulbs', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'crowd', label: 'People and Cars', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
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

interface Look { pale: string; ink: string; red: string; blue: string; green: string; gold: string; glow: string; lights: number }
interface Paint { wall: string; dark: string; trim: string; neon: string; second: string }

const both = (draw: (s: 1 | -1) => void) => {
  draw(-1);
  draw(1);
};
const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1]];
const arch = (x: number, hw: number, bottom: number, spring: number, rise: number): Pt[] => [[x - hw, bottom, 1], [x - hw, spring, 1], [x - hw * 0.72, spring - rise * 0.7], [x, spring - rise], [x + hw * 0.72, spring - rise * 0.7], [x + hw, spring, 1], [x + hw, bottom, 1]];
const bow = (x: number, y: number, rx: number, ry: number, from = Math.PI, to = TAU, n = 14): Pt[] => Array.from({ length: n + 1 }, (_, i): Pt => [x + Math.cos(mix(from, to, i / n)) * rx, y + Math.sin(mix(from, to, i / n)) * ry]);

// ── Light ──

function glow(p: Pen, x: number, y: number, r: number, color: string, strength: number) {
  const light = p.ctx.createRadialGradient(x, y, 0, x, y, r);
  light.addColorStop(0, withAlpha(color, strength));
  light.addColorStop(0.45, withAlpha(color, strength * 0.36));
  light.addColorStop(1, withAlpha(color, 0));
  p.ctx.fillStyle = light;
  p.ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

/** A glass tube; it colours the wall around it. */
function neon(p: Pen, points: readonly Pt[], color: string, look: Look, closed = false, wide = 0.011) {
  const on = look.lights;
  if (wide > p.fine * 0.6) for (const [k, a] of [[8.5, 0.07], [6.4, 0.09], [4.6, 0.13]] as const) p.line(points, withAlpha(color, a * on * 1.1), wide * k, closed);
  p.line(points, withAlpha(color, 0.5 * on), wide * 3, closed);
  p.line(points, lerpColor(look.ink, color, 0.42 + 0.58 * Math.min(1, on * 1.4)), wide * 1.5, closed);
  if (wide > p.fine * 0.9) p.line(points, lerpColor(color, '#ffffff', 0.1 + 0.6 * on), wide * 0.6, closed);
}

/** A row of bulbs with their light on the wall behind them. */
function bulbs(p: Pen, points: readonly Pt[], look: Look, gap = 0.03, closed = false) {
  const size = 0.0125;
  if (size > p.fine * 0.6) for (const [wide, a] of [[0.1, 0.05], [0.078, 0.06], [0.058, 0.09]] as const) p.line(points, withAlpha(look.glow, a * look.lights * 1.6), wide, closed);
  p.line(points, withAlpha(look.glow, 0.05 + 0.34 * look.lights), 0.036, closed);
  if (size < p.fine * 0.9) {
    p.line(points, lerpColor(look.glow, look.pale, 0.4), size * 0.8, closed);
    return;
  }
  p.ctx.setLineDash([0.0001, Math.max(gap * mix(3, 0.8, Math.min(1, look.lights * 1.25)), p.fine * 2.6)]);
  p.line(points, look.glow, size * 1.5, closed);
  p.line(points, lerpColor(look.pale, '#ffffff', 0.5), size * 0.9, closed);
  p.ctx.setLineDash([]);
}

// ── Building parts, centred on x = 0, with the pavement at y = 0 and one unit up to the highest tower ──

function block(p: Pen, hw: number, bottom: number, top: number, paint: Paint) {
  p.form(box(-hw, bottom, hw, top), paint.wall);
  const shade = p.ctx.createLinearGradient(-hw, 0, hw, 0);
  shade.addColorStop(0, withAlpha(paint.dark, 0.75));
  shade.addColorStop(0.3, withAlpha(paint.dark, 0));
  shade.addColorStop(0.7, withAlpha(paint.dark, 0));
  shade.addColorStop(1, withAlpha(paint.dark, 0.75));
  p.ctx.fillStyle = shade;
  p.ctx.fillRect(-hw, top, hw * 2, bottom - top);
  p.form(box(-hw - 0.012, top + 0.014, hw + 0.012, top - 0.008), paint.trim);
}

function fins(p: Pen, hw: number, bottom: number, top: number, n: number, color: string, wide = 0.012) {
  p.ctx.strokeStyle = color;
  p.ctx.lineWidth = Math.max(wide, p.fine * 0.8);
  p.ctx.lineCap = 'butt';
  p.ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) / n - 0.5) * 2 * hw;
    p.ctx.moveTo(x, bottom);
    p.ctx.lineTo(x, top);
  }
  p.ctx.stroke();
  p.ctx.lineCap = 'round';
}

function star(x: number, y: number, r: number, points = 5, waist = 0.45): Pt[] {
  return Array.from({ length: points * 2 }, (_, i): Pt => {
    const a = (i / (points * 2)) * TAU - Math.PI / 2;
    return [x + Math.cos(a) * r * (i % 2 ? waist : 1), y + Math.sin(a) * r * (i % 2 ? waist : 1), 1];
  });
}

/** Tall lit windows on both sides of the middle. */
function panes(p: Pen, look: Look, xs: readonly number[], bottom: number, top: number, hw: number, paint: Paint) {
  for (const x of xs) {
    both((s) => {
      p.form(box(s * x - hw, bottom, s * x + hw, top), lerpColor(paint.wall, look.glow, 0.3 + 0.62 * look.lights));
      for (const t of [0.33, 0.66]) p.line([[s * x - hw, mix(bottom, top, t)], [s * x + hw, mix(bottom, top, t)]], paint.dark, 0.006);
      p.line([[s * x, bottom], [s * x, top]], paint.dark, 0.006);
    });
  }
}

type Crown = (p: Pen, w: number, paint: Paint, look: Look) => void;

const drawZiggurat: Crown = (p, w, paint, look) => {
  const steps = [[1, -0.46], [0.78, -0.56], [0.56, -0.67], [0.36, -0.79], [0.18, -0.9]] as const;
  steps.forEach(([k, top], i) => {
    block(p, w * k, i ? steps[i - 1][1] : 0, top, paint);
    if (i) fins(p, w * k * 0.9, steps[i - 1][1], top + 0.02, 9 - i, lerpColor(paint.wall, paint.trim, 0.45));
    bulbs(p, [[-w * k, top], [w * k, top]], look);
  });
  panes(p, look, [w * 0.3, w * 0.62], -0.32, -0.43, w * 0.11, paint);
  both((s) => neon(p, [[s * w * 0.1, -0.5, 1], [s * w * 0.1, -0.86, 1]], paint.neon, look));
  neon(p, star(0, -0.95, 0.055), paint.second, look, true);
};

const drawFan: Crown = (p, w, paint, look) => {
  const [cy, r] = [-0.47, Math.min(w * 0.96, 0.33)];
  block(p, w, 0, cy, paint);
  const wedges = 11;
  for (let i = 0; i < wedges; i++) {
    const [a, b] = [Math.PI * (1 + i / wedges), Math.PI * (1 + (i + 1) / wedges)];
    p.form([[0, cy, 1], [Math.cos(a) * r, cy + Math.sin(a) * r * 1.2, 1], [Math.cos((a + b) / 2) * r * 1.09, cy + Math.sin((a + b) / 2) * r * 1.31], [Math.cos(b) * r, cy + Math.sin(b) * r * 1.2, 1]], i % 2 ? paint.wall : paint.trim);
  }
  for (let i = 1; i < wedges; i++) {
    const a = Math.PI * (1 + i / wedges);
    neon(p, [[Math.cos(a) * r * 0.36, cy + Math.sin(a) * r * 0.43], [Math.cos(a) * r * 0.94, cy + Math.sin(a) * r * 1.13]], paint.neon, look);
  }
  p.form([...bow(0, cy, r * 0.32, r * 0.38), [r * 0.32, cy, 1], [-r * 0.32, cy, 1]], paint.dark);
  neon(p, bow(0, cy, r * 0.25, r * 0.3), paint.second, look);
  bulbs(p, [[-w, cy], [w, cy]], look);
  panes(p, look, [w * 0.24, w * 0.52, w * 0.8], -0.32, -0.43, w * 0.1, paint);
};

const drawLantern: Crown = (p, w, paint, look) => {
  const top = -0.44;
  p.form([[-w, 0, 1], [-w, top + 0.09, 1], [-w * 0.94, top + 0.02], [-w * 0.72, top, 1], [w * 0.72, top, 1], [w * 0.94, top + 0.02], [w, top + 0.09, 1], [w, 0, 1]], paint.wall);
  const t = w * 0.34;
  block(p, t, top, -0.76, paint);
  const shine = p.ctx.createLinearGradient(-t, 0, t, 0);
  for (const [k, a] of [[0, 0], [0.32, 0.45], [0.5, 0]] as const) shine.addColorStop(k, withAlpha(paint.trim, a));
  p.ctx.fillStyle = shine;
  p.ctx.fillRect(-t, -0.76, t * 2, -top + 0.76 - 0.88);
  for (const y of [-0.5, -0.57, -0.64, -0.71]) neon(p, [[-t, y], [0, y + 0.018], [t, y]], paint.neon, look);
  glow(p, 0, -0.82, 0.26, look.glow, 0.5 * look.lights + 0.15);
  p.form(box(-t * 0.74, -0.76, t * 0.74, -0.87), lerpColor(look.glow, look.pale, 0.35));
  fins(p, t * 0.74, -0.765, -0.865, 5, paint.dark, 0.01);
  p.form([[-t * 0.9, -0.865, 1], [-t * 0.7, -0.93], [0, -0.965], [t * 0.7, -0.93], [t * 0.9, -0.865, 1]], paint.trim);
  p.tube([[0, -0.96], [0, -1.0]], paint.trim, 0.012);
  for (const [i, y] of [-0.33, -0.365, -0.4].entries()) both((s) => neon(p, [[s * w * 0.42, y], [s * w * 0.86, y], [s * w * 0.97, y + 0.025], [s * w, y + 0.055]], i === 1 ? paint.second : paint.neon, look));
};

const drawTwins: Crown = (p, w, paint, look) => {
  p.form(arch(0, w * 0.62, 0, -0.5, 0.13), paint.wall);
  p.form(arch(0, w * 0.44, -0.33, -0.48, 0.11), paint.dark);
  bulbs(p, arch(0, w * 0.52, -0.33, -0.49, 0.12), look);
  const r = Math.min(w * 0.26, 0.085);
  neon(p, [[r * 0.35, -0.46 - r, 1], [-r * 0.6, -0.46 - r * 0.7], [-r * 0.9, -0.46 + r * 0.15], [-r * 0.2, -0.46 + r * 0.95], [r * 0.7, -0.46 + r * 0.7, 1], [0, -0.46 + r * 0.2], [-r * 0.05, -0.46 - r * 0.45]], paint.second, look, true);
  for (const x of [-1, 1]) {
    p.in(x * w * 0.76, 0, 1, 1, 0, (q) => {
      block(q, w * 0.24, 0, -0.68, paint);
      block(q, w * 0.17, -0.68, -0.78, paint);
      block(q, w * 0.1, -0.78, -0.87, paint);
      q.form([[-w * 0.08, -0.875, 1], [0, -0.98, 1], [w * 0.08, -0.875, 1]], paint.trim);
      for (const y of [-0.4, -0.5, -0.6]) neon(q, [[-w * 0.15, y + 0.03, 1], [0, y - 0.03, 1], [w * 0.15, y + 0.03, 1]], paint.neon, look);
      bulbs(q, [[-w * 0.24, -0.68], [w * 0.24, -0.68]], look);
      q.form(box(-w * 0.055, -0.7, w * 0.055, -0.76), look.glow);
    });
  }
};

const drawShells: Crown = (p, w, paint, look) => {
  block(p, w, 0, -0.42, paint);
  const shell = (x: number, y: number, r: number, k: number) => {
    p.form([[x - r * 0.24, y, 1], [x - r, y - r * 0.62], [x - r * 0.72, y - r * 1.28], [x, y - r * 1.55], [x + r * 0.72, y - r * 1.28], [x + r, y - r * 0.62], [x + r * 0.24, y, 1]], k % 2 ? paint.trim : paint.wall);
    for (const a of [-0.62, -0.3, 0, 0.3, 0.62]) neon(p, [[x + a * r * 0.3, y - r * 0.12], [x + a * r * 1.22, y - r * (1.36 - Math.abs(a) * 0.55)]], k % 2 ? paint.neon : paint.second, look, false, 0.009);
    bulbs(p, [[x - r, y - r * 0.62], [x - r * 0.72, y - r * 1.28], [x, y - r * 1.55], [x + r * 0.72, y - r * 1.28], [x + r, y - r * 0.62]], look, 0.028);
  };
  const r = Math.min(w * 0.36, 0.12);
  shell(0, -0.73, r * 1.15, 1);
  both((s) => shell(s * r * 0.95, -0.56, r * 1.05, 0));
  both((s) => shell(s * r * 1.85, -0.42, r, 1));
  shell(0, -0.42, r, 1);
  for (const x of [0.2, 0.5, 0.8]) both((s) => p.form(arch(s * w * x, w * 0.09, -0.32, -0.37, 0.03), look.glow));
};

const drawSpire: Crown = (p, w, paint, look) => {
  block(p, w, 0, -0.42, paint);
  block(p, w * 0.66, -0.42, -0.52, paint);
  p.form([[-w * 0.36, -0.52, 1], [-w * 0.2, -0.64], [-0.018, -0.92], [0, -1.0, 1], [0.018, -0.92], [w * 0.2, -0.64], [w * 0.36, -0.52, 1]], paint.trim);
  for (const x of [-0.1, 0, 0.1]) p.line([[x * w * 1.6, -0.54], [x * w * 0.5, -0.78]], paint.dark, 0.008);
  for (const [i, [y, r]] of ([[-0.62, 0.72], [-0.72, 0.52], [-0.81, 0.34]] as const).entries()) {
    neon(p, bow(0, y, w * r, 0.034, 0, TAU, 20), i % 2 ? paint.second : paint.neon, look, true, 0.012);
    p.form([[-w * (0.24 - i * 0.075), y + 0.0, 1], [w * (0.24 - i * 0.075), y + 0.0, 1], [w * (0.21 - i * 0.07), y - 0.045, 1], [-w * (0.21 - i * 0.07), y - 0.045, 1]], paint.trim);
  }
  glow(p, 0, -0.985, 0.1, look.glow, 0.7);
  p.disc(0, -0.985, 0.016, look.pale);
  bulbs(p, [[-w, -0.42], [w, -0.42]], look);
  bulbs(p, [[-w * 0.66, -0.52], [w * 0.66, -0.52]], look);
  for (const x of [0.22, 0.5, 0.78]) both((s) => p.disc(s * w * x, -0.384, 0.026, look.glow, paint.dark));
};

const drawBlade: Crown = (p, w, paint, look) => {
  block(p, w, 0, -0.44, paint);
  block(p, w * 0.72, -0.44, -0.55, paint);
  fins(p, w * 0.68, -0.44, -0.53, 12, lerpColor(paint.wall, paint.trim, 0.5));
  const t = Math.max(0.06, w * 0.26);
  p.form([[-t, -0.3, 1], [-t, -0.86, 1], [-t * 0.75, -0.95], [0, -0.99], [t * 0.75, -0.95], [t, -0.86, 1], [t, -0.3, 1]], paint.dark);
  bulbs(p, [[-t * 0.98, -0.31, 1], [-t * 0.98, -0.86, 1], [-t * 0.73, -0.945], [0, -0.985], [t * 0.73, -0.945], [t * 0.98, -0.86, 1], [t * 0.98, -0.31, 1]], look, 0.028);
  for (let i = 0; i < 7; i++) neon(p, [[-t * 0.6, -0.36 - i * 0.07, 1], [0, -0.42 - i * 0.07, 1], [t * 0.6, -0.36 - i * 0.07, 1]], i % 2 ? paint.second : paint.neon, look, false, 0.013);
  panes(p, look, [w * 0.5, w * 0.8], -0.32, -0.41, w * 0.1, paint);
  bulbs(p, [[-w, -0.44], [-t * 1.2, -0.44]], look);
  bulbs(p, [[t * 1.2, -0.44], [w, -0.44]], look);
};

const drawCascade: Crown = (p, w, paint, look) => {
  for (const [i, [k, top]] of ([[1, -0.5], [0.8, -0.62], [0.6, -0.74], [0.4, -0.86]] as const).entries()) {
    const line: Pt[] = [[-w * k, -0.3, 1], [-w * k, top + 0.1], [-w * k * 0.8, top + 0.018], [-w * k * 0.4, top], [w * k * 0.4, top], [w * k * 0.8, top + 0.018], [w * k, top + 0.1], [w * k, -0.3, 1]];
    p.form(i ? line : [[-w, 0, 1], ...line.slice(1, -1), [w, 0, 1]], i % 2 ? paint.trim : paint.wall);
    neon(p, line.map(([x, y, c]): Pt => [x * 0.93, y + 0.022, c]), i % 2 ? paint.second : paint.neon, look, false, 0.012);
  }
  p.form(arch(0, w * 0.2, -0.3, -0.7, 0.09), paint.dark);
  for (const x of [-0.1, 0, 0.1]) p.form(arch(x * w * 1.25, w * 0.045, -0.33, -0.66 - (x ? 0 : 0.04), 0.03), look.glow);
  p.form([[-0.02, -0.86, 1], [0, -0.98, 1], [0.02, -0.86, 1]], paint.trim);
};

const drawGlobe: Crown = (p, w, paint, look) => {
  block(p, w, 0, -0.44, paint);
  block(p, w * 0.56, -0.44, -0.57, paint);
  block(p, w * 0.32, -0.57, -0.67, paint);
  fins(p, w * 0.3, -0.57, -0.65, 5, paint.dark);
  const [cy, r] = [-0.8, Math.min(0.12, w * 0.46)];
  glow(p, 0, cy, r * 2.4, look.glow, 0.35 * look.lights + 0.1);
  p.disc(0, cy, r, lerpColor(look.blue, look.pale, 0.25), paint.dark);
  p.clip(bow(0, cy, r, r, 0, TAU, 20).slice(0, -1), () => {
    for (const [x, y, k] of [[-0.35, -0.3, 0.45], [0.42, 0.1, 0.4], [-0.15, 0.62, 0.34], [0.3, -0.72, 0.25]] as const) p.fill([[x * r - k * r, cy + y * r], [x * r, cy + y * r - k * r * 0.8], [x * r + k * r, cy + y * r + 0.1 * r], [x * r + k * r * 0.2, cy + y * r + k * r * 0.9]], lerpColor(look.green, look.pale, 0.2));
  });
  for (const k of [0.38, 0.99]) neon(p, bow(0, cy, r * k, r, 0, TAU, 20).slice(0, -1), paint.neon, look, true, 0.007);
  neon(p, bow(0, cy, r * 1.55, r * 0.36, 0, TAU, 22).slice(0, -1), paint.second, look, true, 0.012);
  bulbs(p, [[-w, -0.44], [w, -0.44]], look);
  bulbs(p, [[-w * 0.56, -0.57], [w * 0.56, -0.57]], look);
  both((s) => neon(p, star(s * w * 0.78, -0.53, 0.05, 4, 0.35), paint.second, look, true));
  panes(p, look, [w * 0.22, w * 0.5, w * 0.78], -0.32, -0.41, w * 0.09, paint);
};

const drawWings: Crown = (p, w, paint, look) => {
  block(p, w, 0, -0.46, paint);
  block(p, w * 0.4, -0.46, -0.66, paint);
  both((s) => {
    for (const [i, [reach, tip]] of ([[1.04, -0.84], [0.94, -0.74], [0.82, -0.65], [0.68, -0.57]] as const).entries()) {
      p.form([[s * w * 0.14, -0.6 + i * 0.03, 1], [s * w * 0.5, -0.71 + i * 0.045], [s * w * reach, tip, 1], [s * w * (reach - 0.06), tip + 0.09], [s * w * 0.55, -0.58 + i * 0.03], [s * w * 0.14, -0.53 + i * 0.02, 1]], i % 2 ? paint.wall : paint.trim);
      neon(p, [[s * w * 0.24, -0.6 + i * 0.03], [s * w * 0.52, -0.675 + i * 0.04], [s * w * (reach - 0.07), tip + 0.045]], i % 2 ? paint.second : paint.neon, look);
    }
  });
  p.disc(0, -0.63, Math.min(0.1, w * 0.36), paint.dark);
  bulbs(p, bow(0, -0.63, Math.min(0.1, w * 0.36), Math.min(0.1, w * 0.36), 0, TAU, 16).slice(0, -1), look, 0.03, true);
  neon(p, star(0, -0.63, Math.min(0.075, w * 0.27), 8, 0.5), paint.second, look, true);
  p.form([[-w * 0.13, -0.73, 1], [-w * 0.07, -0.86], [0, -0.96, 1], [w * 0.07, -0.86], [w * 0.13, -0.73, 1]], paint.trim);
  bulbs(p, [[-w, -0.46], [w, -0.46]], look);
  panes(p, look, [w * 0.18, w * 0.5, w * 0.8], -0.32, -0.43, w * 0.1, paint);
};

const CROWNS: readonly Crown[] = [drawZiggurat, drawFan, drawLantern, drawTwins, drawShells, drawSpire, drawBlade, drawCascade, drawGlobe, drawWings];

// ── Pictures on boards and in show cases, drawn from -1 to 1; there is never any writing ──

function drawPicture(p0: Pen, x: number, y: number, hw: number, hh: number, kind: number, look: Look) {
  p0.ctx.save();
  p0.ctx.beginPath();
  p0.ctx.rect(x - hw, y - hh, hw * 2, hh * 2);
  p0.ctx.clip();
  const [a, b, c] = [[look.blue, look.gold, look.red], [look.red, look.pale, look.ink], [look.gold, look.red, look.blue], [look.green, look.pale, look.red]][kind % 4];
  p0.ctx.fillStyle = a;
  p0.ctx.fillRect(x - hw, y - hh, hw * 2, hh * 2);
  p0.in(x, y, Math.min(hw, hh * 1.2), hh, 0, (p) => {
    const far = 4;
    if (kind === 0) {
      p.disc(0.4, -0.35, 0.36, b);
      p.fill(box(-far, 0.42, far, 1), look.ink);
      p.fill([[-0.8, 0.2, 1], [0.8, 0.2, 1], [0.55, 0.62, 1], [-0.6, 0.62, 1]], c);
      p.fill(box(-0.4, -0.12, 0.3, 0.2), look.pale);
      for (const s of [-0.25, 0.05]) p.fill(box(s - 0.07, -0.55, s + 0.09, -0.12), c);
    } else if (kind === 1) {
      // Two faces close to each other
      for (const s of [-1, 1]) {
        p.fill([[s * 1.0, 1, 1], [s * 0.34, 1], [s * 0.36, 0.55], [s * 0.2, 0.5], [s * 0.16, 0.24], [s * 0.06, 0.06, 1], [s * 0.2, -0.24], [s * 0.3, -0.62], [s * 0.72, -0.76], [s * 1.0, -0.4]], s < 0 ? b : look.gold);
        p.fill([[s * 1.02, 0.3], [s * 0.66, 0.1], [s * 0.6, -0.3], [s * 0.26, -0.46], [s * 0.36, -0.82], [s * 0.86, -0.86], [s * 1.1, -0.4]], c);
      }
    } else if (kind === 2) {
      p.fill([[-far, 1, 1], [-0.2, 0.0], [0.2, 0.0], [far, 1, 1]], look.pale);
      p.fill([[-0.52, 0.8, 1], [-0.52, -0.2], [0, -0.66], [0.52, -0.2], [0.52, 0.8, 1]], c);
      p.disc(0, -0.08, 0.2, look.pale);
      p.fill([[-0.68, 0.94, 1], [-0.5, 0.56, 1], [0.5, 0.56, 1], [0.68, 0.94, 1]], b);
    } else if (kind === 3) {
      p.disc(0, -0.1, 0.5, look.gold);
      p.fill([[-1.4, 1, 1], [-0.5, -0.3, 1], [0.1, 0.5, 1], [0.5, 0.05, 1], [1.4, 1, 1]], look.ink);
      p.fill([[-0.5, -0.3, 1], [-0.24, 0.05, 1], [-0.46, 0.0, 1], [-0.72, 0.06, 1]], b);
    } else if (kind === 4) {
      p.disc(0, -0.05, 0.72, b);
      p.fill([[-0.5, 1, 1], [-0.44, 0.3], [-0.3, 0.1], [-0.4, -0.5, 1], [-0.16, -0.3], [0.16, -0.3], [0.4, -0.5, 1], [0.3, 0.1], [0.44, 0.3], [0.5, 1, 1]], look.ink);
      both((s) => p.disc(s * 0.15, -0.06, 0.08, look.green));
    } else if (kind === 5) {
      p.disc(0.55, 0.5, 0.5, b);
      p.in(-0.15, -0.1, 1, 1, 0.5, (q) => {
        q.fill([[0, -0.85, 1], [0.24, -0.3], [0.2, 0.4, 1], [-0.2, 0.4, 1], [-0.24, -0.3]], look.pale);
        both((s) => q.fill([[s * 0.18, 0.1, 1], [s * 0.44, 0.55, 1], [s * 0.18, 0.4, 1]], c));
        q.fill([[-0.14, 0.42, 1], [0, 0.95, 1], [0.14, 0.42, 1]], look.gold);
        q.disc(0, -0.22, 0.1, a);
      });
    } else if (kind === 6) {
      p.fill([[-0.8, 1, 1], [-0.5, 0.5], [0, 0.4], [0.5, 0.5], [0.8, 1, 1]], look.ink);
      p.fill([[-0.3, -0.2, 1], [0.3, -0.2, 1], [0.26, 0.3], [0, 0.55], [-0.26, 0.3]], look.pale);
      p.fill([[-0.7, -0.16], [-0.34, -0.22, 1], [-0.3, -0.72], [0, -0.64], [0.3, -0.72], [0.34, -0.22, 1], [0.7, -0.16], [0, -0.04]], look.ink);
      p.line([[-0.34, -0.3], [0, -0.24], [0.34, -0.3]], c, 0.12);
    } else {
      p.disc(-0.4, -0.3, 0.32, look.gold);
      p.fill([[-far, 0.55], [0, 0.5], [far, 0.55], [far, 1, 1], [-far, 1, 1]], look.blue);
      p.fill([[-0.4, 0.62], [0.2, 0.3], [0.9, 0.62]], look.gold);
      p.line([[0.2, 0.4], [0.24, 0.0], [0.38, -0.34]], look.ink, 0.1);
      for (const [ex, ey] of [[0.95, -0.2], [0.8, -0.62], [0.3, -0.8], [-0.12, -0.4], [0.0, -0.08]] as const) p.fill(ribbon([[0.38, -0.36], [mix(0.38, ex, 0.5), mix(-0.36, ey, 0.5) - 0.1], [ex, ey]], [0.06, 0.18, 0.02], 4), look.ink);
    }
  });
  p0.ctx.restore();
}

// ── What every picture house has at the pavement: doors, a ticket booth, show cases and a lit canopy ──

function drawEntrance(p: Pen, w: number, kind: number, roll: number, paint: Paint, look: Look, clerk: Who) {
  const warm = lerpColor(paint.dark, lerpColor(look.glow, look.pale, 0.3), 0.55 + 0.45 * look.lights);
  p.form(box(-w * 1.0, 0, w * 1.0, -0.23), paint.dark);
  p.fill(box(-w * 0.62, 0, w * 0.62, -0.21), warm);
  both((s) => {
    // Doors with round handles, seen against the bright hall
    for (const x of [0.36, 0.52]) {
      p.line(box(s * w * x - w * 0.075, -0.004, s * w * x + w * 0.075, -0.165), paint.wall, 0.011, true);
      p.disc(s * w * (x - 0.02), -0.08, 0.009, paint.wall);
    }
    p.line([[s * w * 0.28, -0.185], [s * w * 0.6, -0.185]], paint.wall, 0.008);
    p.form(box(s * w * 0.67, -0.03, s * w * 0.95, -0.2), look.gold);
    drawPicture(p, s * w * 0.81, -0.115, w * 0.115, 0.072, (kind + (s > 0 ? 3 : 0) + Math.floor(roll * 8)) % 8, look);
  });
  const b = Math.min(w * 0.24, 0.07);
  p.form([[-b, 0.012, 1], [-b, -0.075, 1], [b, -0.075, 1], [b, 0.012, 1]], paint.trim);
  for (const k of [-0.5, 0, 0.5]) p.line([[b * k, 0.0], [b * k, -0.062]], paint.wall, 0.008);
  p.form(box(-b * 0.86, -0.075, b * 0.86, -0.158), lerpColor(warm, '#ffffff', 0.3));
  if (p.fine < 0.02) {
    p.fill([[-0.03, -0.077, 1], [-0.026, -0.097], [0.026, -0.097], [0.03, -0.077, 1]], clerk.coat);
    p.disc(0, -0.114, 0.019, clerk.skin);
    p.fill([[-0.022, -0.118, 1], [-0.018, -0.137], [0.018, -0.137], [0.022, -0.118, 1]], clerk.hat);
  }
  p.form([[-b * 1.15, -0.155, 1], [-b * 0.8, -0.178], [0, -0.198], [b * 0.8, -0.178], [b * 1.15, -0.155, 1]], paint.neon);
  bulbs(p, [[-b * 1.05, -0.158], [b * 1.05, -0.158]], look, 0.024);
}

function drawCanopy(p: Pen, w: number, kind: number, roll: number, paint: Paint, look: Look) {
  const hw = w * 1.02;
  const [low, high] = [-0.215, -0.31];
  const face: Pt[] =
    kind % 3 === 0
      ? [[-hw, low, 1], [-hw, high + 0.02, 1], [-hw * 0.58, high + 0.02, 1], [-hw * 0.58, high - 0.035, 1], [hw * 0.58, high - 0.035, 1], [hw * 0.58, high + 0.02, 1], [hw, high + 0.02, 1], [hw, low, 1]]
      : kind % 3 === 1
        ? [[-hw * 0.9, low, 1], [-hw, low - 0.03], [-hw, high + 0.03], [-hw * 0.9, high, 1], [hw * 0.9, high, 1], [hw, high + 0.03], [hw, low - 0.03], [hw * 0.9, low, 1]]
        : [[-hw, low, 1], [-hw, high + 0.03, 1], [0, high - 0.035, 1], [hw, high + 0.03, 1], [hw, low, 1]];
  p.form(face, paint.dark);
  glow(p, 0, low + 0.02, w * 1.2, look.glow, 0.22 + 0.25 * look.lights);
  const board = lerpColor(look.pale, look.glow, 0.25);
  const top = high + (kind % 3 === 0 ? -0.012 : 0.022);
  const half = hw * (kind % 3 === 0 ? 0.53 : kind % 3 === 1 ? 0.86 : 0.62);
  p.form(box(-half, low - 0.022, half, top), board);
  if (roll < 0.5) {
    // Plain bars where another street would have words
    for (const [y, k] of [[mix(low - 0.022, top, 0.7), 0.78], [mix(low - 0.022, top, 0.3), 0.5]] as const) p.line([[-half * k, y], [half * k, y]], y < mix(low, top, 0.5) ? look.red : look.ink, 0.017);
    both((s) => p.fill(star(s * half * 0.8, mix(low - 0.022, top, 0.3), 0.018), look.red));
  } else {
    const n = 3;
    for (let i = 0; i < n; i++) drawPicture(p, (i - 1) * half * 0.64, (low - 0.022 + top) / 2, half * 0.29, (low - 0.022 - top) * 0.43, i === 1 ? Math.floor(roll * 16) % 8 : (Math.floor(roll * 16) + 3) % 8, look);
  }
  neon(p, face.map(([x, y, c]): Pt => [x * 1.0, y, c]), paint.neon, look, true, 0.009);
  bulbs(p, [[-hw * 0.94, low + 0.003], [hw * 0.94, low + 0.003]], look, 0.026);
}

// ── People in coats, seen from the side, one unit high ──

interface Who { skin: string; coat: string; hat: string; legs: string }
type Guest = 'man' | 'woman' | 'child' | 'umbrella' | 'dog';

function drawGuest(p0: Pen, x: number, y: number, size: number, kind: Guest, who: Who, look: Look, way: 1 | -1) {
  p0.in(x, y, size * way, size, 0, (p) => {
    if (p.fine > 0.12) {
      p.fill([[-0.16, 0, 1], [-0.12, -0.74], [0.12, -0.74], [0.16, 0, 1]], who.coat);
      p.disc(0, -0.86, 0.13, who.hat);
      return;
    }
    if (kind === 'dog') {
      for (const lx of [-0.2, -0.12, 0.12, 0.2]) p.line([[lx, -0.18], [lx, -0.01]], who.coat, 0.055);
      p.form([[-0.26, -0.3], [0.1, -0.32], [0.24, -0.46], [0.36, -0.44], [0.46, -0.34], [0.32, -0.28], [0.22, -0.14], [-0.22, -0.14]], who.coat);
      p.form([[0.22, -0.46], [0.16, -0.36], [0.22, -0.28], [0.27, -0.38]], who.hat);
      p.line([[-0.25, -0.28], [-0.36, -0.42]], who.coat, 0.05);
      p.disc(0.34, -0.39, 0.018, look.ink);
      return;
    }
    const woman = kind === 'woman' || kind === 'umbrella';
    const fold = lerpColor(who.coat, look.ink, 0.3);
    for (const lx of [-0.06, 0.07]) {
      p.line([[lx, -0.32], [lx, -0.03]], woman ? who.skin : who.legs, woman ? 0.06 : 0.1);
      p.form([[lx - 0.05, -0.04, 1], [lx + 0.05, -0.05], [lx + 0.13, 0.005], [lx - 0.05, 0.01, 1]], look.ink);
    }
    p.form(woman ? [[-0.1, -0.76], [0.1, -0.76], [0.13, -0.5], [0.2, -0.2, 1], [-0.2, -0.2, 1], [-0.14, -0.5]] : [[-0.14, -0.76], [0.13, -0.76], [0.17, -0.5], [0.16, -0.2, 1], [-0.17, -0.2, 1], [-0.17, -0.5]], who.coat);
    p.line([[0.05, -0.72], [0.07, -0.22]], fold, 0.022);
    p.line([[-0.13, -0.47], [0.14, -0.47]], woman ? who.hat : fold, 0.045);
    p.form([[-0.06, -0.76, 1], [-0.11, -0.9], [-0.06, -0.98], [0.07, -0.98], [0.11, -0.91], [0.155, -0.865, 1], [0.11, -0.84], [0.08, -0.78], [0.04, -0.75, 1]], who.skin);
    p.disc(0.06, -0.89, 0.016, look.ink);
    if (woman) {
      p.form([[0.13, -0.93], [0.09, -1.03], [-0.04, -1.07], [-0.15, -0.98], [-0.15, -0.83], [-0.09, -0.79], [-0.06, -0.9]], who.hat);
      p.line([[0.1, -0.945], [-0.13, -0.9]], fold, 0.03);
      p.form([[-0.15, -0.75], [0, -0.8], [0.14, -0.75], [0.11, -0.68], [-0.12, -0.68]], look.pale);
    } else {
      p.form([[0.24, -0.93], [0.11, -0.965, 1], [0.1, -1.06], [0, -1.05], [-0.1, -1.08], [-0.12, -0.97, 1], [-0.22, -0.93], [0, -0.92]], who.hat);
      p.line([[0.1, -0.985], [-0.11, -0.985]], look.ink, 0.03);
    }
    if (kind === 'umbrella') {
      p.line([[0.17, -0.56], [0.19, -1.36]], look.ink, 0.026);
      p.form([[-0.32, -1.12, 1], [-0.2, -1.32], [0.18, -1.45], [0.56, -1.32], [0.7, -1.12, 1], [0.52, -1.16], [0.36, -1.11, 1], [0.19, -1.16], [0.02, -1.11, 1], [-0.16, -1.16]], who.legs);
      p.line([[0.18, -1.44], [0.06, -1.14]], lerpColor(who.legs, look.ink, 0.35), 0.022);
      p.line([[0.19, -1.44], [0.34, -1.14]], lerpColor(who.legs, look.ink, 0.35), 0.022);
      p.form(ribbon([[0.02, -0.7], [0.08, -0.52], [0.18, -0.6]], [0.1, 0.09, 0.07], 4), who.coat);
      p.disc(0.18, -0.6, 0.032, who.skin);
    } else {
      p.form(ribbon([[0.0, -0.7], [-0.03, -0.53], [0.08, -0.38]], [0.11, 0.1, 0.08], 4), who.coat);
      p.disc(0.09, -0.37, 0.034, who.skin);
      if (kind === 'woman') p.form([[0.03, -0.34, 1], [0.15, -0.34, 1], [0.17, -0.22, 1], [0.01, -0.22, 1]], who.hat);
      if (kind === 'child') {
        p.line([[0.09, -0.38], [0.2, -1.2]], look.pale, 0.016);
        p.form(bow(0.2, -1.38, 0.16, 0.19, 0, TAU, 10).slice(0, -1), who.legs);
      }
    }
  });
}

/** A round-shouldered car, one unit long, that drives along x. */
function drawCar(p0: Pen, x: number, y: number, size: number, color: string, taxi: boolean, look: Look, driver: Who, way: 1 | -1) {
  p0.in(x, y, size * way, size, 0, (p) => {
    const beam = p.ctx.createLinearGradient(0.48, 0, 1.15, 0);
    beam.addColorStop(0, withAlpha(look.glow, 0.6));
    beam.addColorStop(1, withAlpha(look.glow, 0));
    p.ctx.fillStyle = beam;
    p.ctx.beginPath();
    trace(p.ctx, [[0.46, -0.2, 1], [1.15, -0.3, 1], [1.15, 0.04, 1], [0.46, -0.13, 1]]);
    p.ctx.fill();
    const shade = lerpColor(color, look.ink, 0.4);
    p.form([[-0.5, -0.1], [-0.48, -0.22], [-0.36, -0.36], [-0.22, -0.43], [0.02, -0.43], [0.1, -0.27], [0.36, -0.26], [0.46, -0.2], [0.47, -0.08], [0, -0.06]], color);
    p.form([[-0.26, -0.26, 1], [-0.25, -0.34], [-0.18, -0.385], [-0.12, -0.385, 1], [-0.12, -0.26, 1]], lerpColor(look.glow, look.pale, 0.3));
    p.form([[-0.09, -0.26, 1], [-0.09, -0.385, 1], [-0.01, -0.385], [0.055, -0.26, 1]], lerpColor(look.glow, look.pale, 0.3));
    p.disc(-0.045, -0.3, 0.033, driver.skin);
    p.fill([[-0.09, -0.312, 1], [-0.045, -0.35], [0.0, -0.312, 1]], driver.hat);
    if (taxi) p.dots([[-0.44, -0.2], [0.42, -0.2]], look.ink, 0.028, 0.055);
    else p.line([[-0.46, -0.2], [0.1, -0.215], [0.44, -0.195]], lerpColor(color, look.pale, 0.6), 0.016);
    for (const wx of [-0.3, 0.29]) {
      p.form([[wx - 0.18, -0.07], [wx - 0.13, -0.19], [wx + 0.02, -0.215], [wx + 0.13, -0.15], [wx + 0.17, -0.05], [wx, -0.09]], shade);
      p.disc(wx, -0.085, 0.088, look.ink);
      p.disc(wx, -0.085, 0.045, look.pale);
      p.disc(wx, -0.085, 0.02, shade);
    }
    p.disc(0.455, -0.185, 0.032, look.glow, look.ink);
    p.disc(-0.49, -0.17, 0.017, look.red);
  });
}

// scheme-mode: night-ground (the sky and the wet street are the darkest colour of the palette with some blue)
export const decoCinemaFronts: PatternGenerator = {
  name: 'deco-cinema-fronts',
  displayName: 'Deco Cinema Fronts',
  description:
    'A street of old picture houses at night: stepped towers, fan crowns, neon tubes and rows of bulbs, ticket booths, queues with umbrellas and round cars, all mirrored in the wet pavement. Art deco movie theatre, retro city, film.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const frontWidth = getParam(options, paramDefs, 'frontWidth');
    const lights = getParam(options, paramDefs, 'lights');
    const crowd = getParam(options, paramDefs, 'crowd');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const thin = 1 / unit;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const seen = pictureTest(options, { unit });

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
    const strong = single ? [0, 0.4, 0.66, 0.2, 0.54].map((t) => lerpColor(lerpColor(base, ink, 0.4), pale, t)) : middle;
    const hue = (degrees: number, tint: number, without: string[] = []) => {
      const left = without.reduce((list, color) => withoutColor(list, color), strong);
      return single ? lerpColor(lerpColor(base, ink, 0.4), pale, tint) : nearestHue(left, degrees);
    };
    const red = hue(355, 0.34);
    const gold = hue(45, 0.72, [red]);
    const blue = hue(215, 0.14, [red, gold]);
    const green = hue(160, 0.5, [red, gold, blue]);
    const deep = contrastRatio(ink, pale) > 9 ? ink : lerpColor(ink, '#000000', 0.45);
    const sky = lerpColor(deep, blue, 0.2);
    const low = lerpColor(deep, blue, 0.46);
    const look: Look = { pale, ink: deep, red, blue, green, gold, glow: lerpColor(gold, pale, 0.42), lights };
    // Light tubes have to shine against dark walls
    const shine = (color: string) => {
      let out = color;
      for (let i = 1; i <= 8 && contrastRatio(out, deep) < 5; i++) out = lerpColor(color, pale, i * 0.11);
      return out;
    };
    const tubes = [...new Set([red, blue, green, gold, ...strong].map(shine))];
    const skins = hasWarmth([bg, ...fgColors]) ? ['#e8bd95', '#c98f63', '#8f5a3a', '#f0cda9'] : [lerpColor(pale, base, 0.14)];
    const dress = (r: Rand): Who => {
      const own = rolls(r, 4);
      const skin = pick(skins, own[0]);
      const clothes = [red, blue, green, gold, pale, lerpColor(blue, pale, 0.4), lerpColor(red, deep, 0.35)].filter((color) => contrastRatio(color, skin) > 1.25 && contrastRatio(color, deep) > 1.5);
      const list = clothes.length > 1 ? clothes : [lerpColor(skin, deep, 0.5), lerpColor(skin, deep, 0.3)];
      const coat = pick(list, own[1]);
      const rest = list.filter((color) => color !== coat);
      return { skin, coat, hat: pick(rest, own[2]), legs: pick(rest, own[3]) };
    };

    ctx.save();
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, thin, deep, 0.0013);

    // ── Streets lie above each other; the wet road of one fades into the night sky of the next ──
    const TALL = 0.72;
    const GROUND = 0.235;
    const w = 0.27 * frontWidth;
    const pitch = 2 * w * TALL + 0.05;
    const [shift, order, lean] = rolls(place(0), 3);
    const stride = [1, 3, 7, 9][Math.floor(order * 4)];

    const street = (row: number) => {
      const y = row + GROUND + (lean - 0.5) * 0.02;
      const [slide] = rolls(place(1, row), 1);
      const [i0, i1] = [Math.floor((-halfX - 0.35) / pitch - slide) - 1, Math.ceil((halfX + 0.35) / pitch - slide) + 1];
      const x = (i: number) => (i + slide) * pitch;
      const [left, right] = [-halfX - 0.1, halfX + 0.1];

      // Sky, stars, moon, searchlights and the dark town behind
      const air = ctx.createLinearGradient(0, y - 0.74, 0, y);
      air.addColorStop(0, sky);
      air.addColorStop(1, low);
      ctx.fillStyle = air;
      ctx.fillRect(left, y - 0.74, right - left, 0.745);
      for (let i = i0; i <= i1; i++) {
        const r = rolls(place(2, i, row), 12);
        for (let k = 0; k < 4; k++) pen.disc(x(i) + (r[k] - 0.5) * pitch, y - 0.72 + r[k + 4] * 0.3, 0.0022 + 0.002 * r[k + 8], withAlpha(pale, 0.75));
        if (wrapIndex(i + Math.floor(shift * 5), 5) === 0) {
          glow(pen, x(i + 0.5), y - 0.62, 0.16, pale, 0.3);
          pen.disc(x(i + 0.5), y - 0.62, 0.045, lerpColor(pale, gold, 0.12));
          for (const [mx, my, mr] of [[-0.014, -0.012, 0.01], [0.016, 0.01, 0.008], [-0.006, 0.02, 0.006]] as const) pen.disc(x(i + 0.5) + mx, y - 0.62 + my, mr, lerpColor(pale, blue, 0.25));
        }
        const house = lerpColor(low, deep, 0.45);
        for (let k = 0; k < 3; k++) {
          const [hx, hw, top] = [x(i) + (k - 1) * pitch * 0.34, pitch * (0.13 + 0.09 * r[k]), 0.2 + 0.2 * r[k + 3]];
          pen.fill(box(hx - hw, y, hx + hw, y - top), house);
          if (thin < 0.004) for (let n = 0; n < 5; n++) pen.fill(box(hx - hw * 0.7 + ((n * 0.37 + r[k]) % 1) * hw * 1.3, y - top + 0.03 + n * 0.021, hx - hw * 0.7 + ((n * 0.37 + r[k]) % 1) * hw * 1.3 + 0.007, y - top + 0.04 + n * 0.021), withAlpha(look.glow, 0.5));
        }
      }
      for (let i = i0; i <= i1; i++) {
        const r = rolls(place(2, i, row), 12);
        if (r[8] < lights * 0.75) {
          const turn = (r[9] - 0.5) * 0.9;
          pen.in(x(i + 0.5), y - 0.2, 1, 1, turn, (p) => {
            const beam = ctx.createLinearGradient(0, 0, 0, -0.52);
            beam.addColorStop(0, withAlpha(look.glow, 0.5));
            beam.addColorStop(1, withAlpha(look.glow, 0));
            ctx.fillStyle = beam;
            ctx.beginPath();
            trace(p.ctx, [[-0.008, 0, 1], [-0.055, -0.52, 1], [0.055, -0.52, 1], [0.008, 0, 1]]);
            ctx.fill();
          });
        }
      }

      // Road and pavement
      const road = ctx.createLinearGradient(0, y, 0, y + 0.27);
      road.addColorStop(0, lerpColor(low, deep, 0.25));
      road.addColorStop(0.9, sky);
      road.addColorStop(1, sky);
      ctx.fillStyle = road;
      ctx.fillRect(left, y, right - left, 0.275);

      const paints: Paint[] = [];
      for (let i = i0; i <= i1; i++) {
        const r = rolls(place(3, i, row), 6);
        const walls = [red, blue, green, gold, ...strong];
        const color = walls[wrapIndex(i + row * 2 + Math.floor(shift * 12), Math.min(walls.length, 5))];
        let wall = lerpColor(color, deep, contrastRatio(color, deep) > 4 ? 0.5 : 0.3);
        for (let k = 1; k <= 6 && contrastRatio(wall, low) < 1.4; k++) wall = lerpColor(color, pale, k * 0.07);
        const lit = tubes.filter((tube) => contrastRatio(tube, wall) > 1.7);
        const list = lit.length ? lit : [look.glow];
        const first = pick(list, r[0]);
        const others = list.filter((tube) => tube !== first);
        paints.push({ wall, dark: lerpColor(wall, deep, 0.62), trim: lerpColor(color, pale, 0.32), neon: first, second: others.length ? pick(others, r[1]) : look.glow });
      }

      // ── The mirror in the wet street: broken strips under every light ──
      const strips = (cx: number, wide: number, color: string, strength: number, seed: number, from = 0.045, to = 0.25) => {
        const n = 11;
        ctx.lineCap = 'round';
        for (let k = 0; k < n; k++) {
          const t = k / (n - 1);
          const roll = (Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453) % 1;
          const wave = Math.abs(roll);
          if (wave < 0.14) continue;
          const half = (wide / 2) * (0.35 + 0.75 * wave) * (1 + t * 0.25);
          const off = roll * 0.018 * (0.4 + t);
          const at = mix(from, to, t ** 1.15);
          pen.line([[cx + off - half, at + y], [cx + off + half, at + y]], withAlpha(color, strength * (1 - t) ** 0.9), 0.0075 + 0.004 * t);
        }
      };
      ctx.fillStyle = lerpColor(low, pale, 0.16);
      ctx.fillRect(left, y - 0.002, right - left, 0.034);
      ctx.fillStyle = lerpColor(low, pale, 0.34);
      ctx.fillRect(left, y + 0.03, right - left, 0.005);
      for (let i = i0; i <= i1; i++) {
        const paint = paints[i - i0];
        const [cx, half] = [x(i), w * TALL];
        const key = i * 7.13 + row * 3.77;
        const k = 0.3 + 0.75 * lights;
        strips(cx, half * 1.9, paint.wall, 0.6, key + 5);
        strips(cx, half * 0.95, look.glow, 0.85 * k, key);
        both((s) => strips(cx + s * half * 0.72, half * 0.34, paint.neon, 0.8 * k, key + s));
        strips(cx, half * 0.3, paint.second, 0.9 * k, key + 3, 0.09, 0.27);
      }

      // ── The picture houses ──
      for (let i = i0; i <= i1; i++) {
        if (!seen(x(i), y - TALL / 2, TALL * 0.62)) continue;
        const paint = paints[i - i0];
        const r = rolls(place(4, i, row), 3);
        const clerk = dress(place(5, i, row));
        const design = wrapIndex(i * stride + row * 4 + Math.floor(shift * 10), 10);
        pen.in(x(i), y, TALL, TALL, 0, (p) => {
          CROWNS[design](p, w, paint, look);
          drawEntrance(p, w, design, r[0], paint, look, clerk);
          drawCanopy(p, w, design, r[1], paint, look);
          glow(p, 0, -0.02, w * 1.1, look.glow, 0.2 + 0.2 * lights);
        });
      }

      // Street lamps between the houses
      for (let i = i0; i <= i1; i++) {
        const lx = x(i + 0.5);
        if (!seen(lx, y - 0.12, 0.2)) continue;
        glow(pen, lx, y - 0.235, 0.075, look.glow, 0.55);
        pen.tube([[lx, y + 0.015], [lx, y - 0.21]], lerpColor(low, pale, 0.3), 0.0055);
        pen.form([[lx - 0.012, y + 0.02, 1], [lx - 0.006, y - 0.02], [lx + 0.006, y - 0.02], [lx + 0.012, y + 0.02, 1]], lerpColor(low, pale, 0.3));
        both((s) => {
          pen.line([[lx, y - 0.2], [lx + s * 0.017, y - 0.205], [lx + s * 0.021, y - 0.222]], lerpColor(low, pale, 0.3), 0.004);
          pen.disc(lx + s * 0.021, y - 0.235, 0.0125, lerpColor(look.glow, '#ffffff', 0.45), deep);
        });
        strips(lx, 0.035, look.glow, 0.7, i * 3.1 + row + 0.5);
      }

      // ── People: a queue on each side of the booth, and walkers ──
      for (let i = i0; i <= i1; i++) {
        const r = rolls(place(6, i, row), 20);
        const side = r[0] < 0.5 ? 1 : -1;
        for (let k = 0; k < 6; k++) {
          const who = dress(place(7, i, row, k));
          if (r[k + 1] > crowd * 1.05) continue;
          const px = x(i) + side * (k < 4 ? 0.078 + k * 0.043 + 0.01 * r[k + 7] : -0.09 - (k - 4) * 0.055 - 0.02 * r[k + 7]);
          if (!seen(px, y - 0.05, 0.14)) continue;
          const kind = (['man', 'woman', 'umbrella', 'man', 'child', 'woman', 'man', 'dog'] as const)[Math.floor((r[13] * 8 + k * 3) % 8)];
          drawGuest(pen, px, y + 0.018 + 0.01 * (k % 2), kind === 'child' || kind === 'dog' ? 0.085 : 0.118 + 0.01 * r[k + 7], kind, who, look, side > 0 === k < 4 ? -1 : 1);
        }
      }

      // Cars on the road, with their own light in the wet
      for (let i = i0; i <= i1; i++) {
        const r = rolls(place(8, i, row), 4);
        const driver = dress(place(9, i, row));
        if (wrapIndex(i, 2) || r[0] > 0.15 + crowd * 0.75) continue;
        const [cx, way] = [x(i) + (r[1] - 0.5) * pitch * 0.7, r[2] < 0.5 ? 1 : -1] as const;
        if (!seen(cx, y + 0.09, 0.4)) continue;
        const color = pick([red, gold, green, blue, pale], r[3]);
        const cy = y + 0.135;
        ctx.fillStyle = withAlpha(deep, 0.55);
        ctx.fillRect(cx - 0.15, cy - 0.012, 0.3, 0.022);
        strips(cx, 0.24, color, 0.55, i + 0.3, 0.155, 0.225);
        strips(cx + way * 0.19, 0.09, look.glow, 0.8, i + 0.7, 0.15, 0.24);
        drawCar(pen, cx, cy, 0.32, color, color === gold, look, driver, way);
      }
    };
    for (let row = Math.floor(-halfY - 0.52); row <= Math.ceil(halfY + 0.52); row++) if (row - 0.54 < halfY && row + 0.54 > -halfY) street(row);
    ctx.restore();
  },
};
