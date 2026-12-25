import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'panelWidth', label: 'Panel Width', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clouds', label: 'Gold Clouds', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'cranes', label: 'Cranes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const spoke = (angle: number, r: number): [number, number] => [Math.cos(angle) * r, Math.sin(angle) * r];

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[clamp(i, 0, n - 1)]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws shapes in local units and knows how large a pixel is there, so no line gets thinner than that. */
class Pen {
  readonly ctx: Ctx;
  readonly fine: number;
  readonly edge: string;
  readonly rim: number;
  constructor(ctx: Ctx, fine: number, edge: string, rim: number) {
    this.ctx = ctx;
    this.fine = fine;
    this.edge = edge;
    this.rim = Math.max(rim, fine * 0.7);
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
  oval(x: number, y: number, rx: number, ry: number, turn: number, color: string, edge?: string) {
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, Math.max(rx, this.fine * 0.5), Math.max(ry, this.fine * 0.5), turn, 0, TAU);
    if (edge) {
      this.ctx.strokeStyle = edge;
      this.ctx.lineWidth = this.rim * 2;
      this.ctx.stroke();
    }
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  disc(x: number, y: number, r: number, color: string, edge?: string) {
    this.oval(x, y, r, r, 0, color, edge);
  }
  ring(x: number, y: number, r: number, color: string, wide: number, from = 0, to = TAU) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    this.ctx.arc(x, y, r, from, to);
    this.ctx.stroke();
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

const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1]];

interface Tones {
  night: boolean;
  pale: string;
  ink: string;
  /** Colours with a hue of their own, or tints when the palette has a single one. */
  strong: string[];
  /** The palette colour nearest to a hue. `tint` is used instead when there is only one colour. */
  hue: (degrees: number, tint: number, without?: readonly string[]) => string;
}

function readTones(bg: string, fgColors: readonly string[]): Tones {
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
  let [pale, ink] = [tones[0], tones[tones.length - 1]];
  if (contrastRatio(pale, ink) < 4) {
    if (night) pale = lerpColor(pale, '#ffffff', 0.8);
    else ink = lerpColor(ink, '#000000', 0.8);
  }
  const middle = [...new Set(fgColors)].filter((color) => contrastRatio(color, pale) >= 1.2 && contrastRatio(color, ink) >= 1.2);
  const single = middle.length < 2;
  const base = lerpColor(middle[0] ?? ink, ink, 0.3);
  return {
    night,
    pale,
    ink,
    strong: single ? [0, 0.42, 0.66, 0.2, 0.54].map((t) => lerpColor(base, pale, t)) : middle,
    hue: (degrees, tint, without = []) => {
      if (single) return lerpColor(base, pale, tint);
      return nearestHue(without.reduce<string[]>((list, color) => withoutColor(list, color), middle), degrees);
    },
  };
}

interface Look {
  ink: string;
  white: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  violet: string;
  bark: string;
  lacquer: string;
  strong: string[];
  shade: string;
  clouds: number;
  cranes: number;
}

// ── Cranes, one unit is about the length of a wing ──

const leaf = (x: number, y: number, a: number, long: number, wide: number): Pt[] => {
  const [dx, dy] = spoke(a, long);
  const [nx, ny] = spoke(a + Math.PI / 2, wide / 2);
  return [[x, y, 1], [x + dx * 0.35 + nx, y + dy * 0.35 + ny], [x + dx * 0.8 + nx * 0.8, y + dy * 0.8 + ny * 0.8], [x + dx, y + dy, 1], [x + dx * 0.8 - nx * 0.7, y + dy * 0.8 - ny * 0.7], [x + dx * 0.35 - nx, y + dy * 0.35 - ny]];
};

/** One wing: feathers fan out from an arm of three points; the inner feathers are dark. */
function drawWing(p: Pen, arm: readonly [Pt, Pt, Pt], from: number, to: number, long: readonly [number, number], look: Look, tone: string, line: string) {
  const [root, wrist, tip] = arm;
  if (p.fine > 0.07) {
    p.form([[...root], [...wrist], [tip[0], tip[1], 1], [tip[0] + Math.cos(to) * long[1], tip[1] + Math.sin(to) * long[1], 1], [wrist[0] + Math.cos((from + to) / 2) * long[1] * 0.8, wrist[1] + Math.sin((from + to) / 2) * long[1] * 0.8], [root[0] + Math.cos(from) * long[0], root[1] + Math.sin(from) * long[0], 1]], tone, line);
    p.line([[root[0] + Math.cos(from) * long[0], root[1] + Math.sin(from) * long[0]], [wrist[0] + Math.cos((from + to) / 2) * long[1] * 0.8, wrist[1] + Math.sin((from + to) / 2) * long[1] * 0.8]], look.ink, 0.12);
    return;
  }
  const n = p.fine > 0.03 ? 7 : 12;
  const at = (t: number): [number, number] => (t < 0.5 ? [mix(root[0], wrist[0], t * 2), mix(root[1], wrist[1], t * 2)] : [mix(wrist[0], tip[0], t * 2 - 1), mix(wrist[1], tip[1], t * 2 - 1)]);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const [x, y] = at(t);
    const dark = t < 0.46;
    p.form(leaf(x, y, mix(from, to, t ** 1.15), mix(long[0], long[1], t) * (dark ? 1 : 0.96 + 0.1 * Math.sin(t * 9)), (dark ? 1.35 : 1.2) / n), dark ? look.ink : tone, dark ? lerpColor(look.ink, look.white, 0.35) : line);
  }
  // Short feathers over the roots of the long ones
  for (const share of [0.52, 0.32]) {
    const shape: Pt[] = [[root[0], root[1], 1], [wrist[0], wrist[1]], [tip[0], tip[1], 1]];
    for (let i = 6; i >= 0; i--) {
      const t = i / 6;
      const [x, y] = at(t);
      const a = mix(from, to, t ** 1.15);
      const d = mix(long[0], long[1], t) * share;
      shape.push([x + Math.cos(a) * d, y + Math.sin(a) * d]);
    }
    p.form(shape, tone, line);
  }
}

function drawHead(p: Pen, neck: readonly Pt[], turn: number, look: Look, line: string) {
  const [x, y] = neck[neck.length - 1];
  p.line(neck, line, 0.075 + p.rim * 2);
  p.line(neck, look.white, 0.075);
  p.line(neck.slice(1), look.ink, 0.05);
  p.in(x, y, 1, 1, turn, (q) => {
    q.form([[0.03, -0.03], [0.24, 0.0, 1], [0.03, 0.03]], look.gold, lerpColor(look.gold, look.ink, 0.6));
    q.disc(0, 0, 0.058, look.white, line);
    q.fill([[-0.05, -0.03], [-0.01, -0.066], [0.045, -0.04], [0.02, -0.016]], look.red);
    q.disc(0.022, 0, 0.011, look.ink);
  });
}

function drawFlyingCrane(p: Pen, pose: number, look: Look) {
  const line = lerpColor(look.white, look.ink, 0.5);
  const far = lerpColor(look.white, look.ink, 0.14);
  if (pose === 0) drawWing(p, [[0.12, -0.04], [0.3, -0.36], [0.42, -0.56]], -2.75, -1.25, [0.34, 0.56], look, far, line);
  else drawWing(p, [[0.1, -0.05], [0.12, -0.36], [0.02, -0.58]], -3.0, -1.75, [0.34, 0.56], look, far, line);
  for (const d of [0, 0.045]) p.line([[-0.3, 0.04 + d * 0.4], [-0.62, 0.1 + d], [-0.98, 0.13 + d]], look.ink, 0.024);
  p.form([[0.42, -0.06], [0.24, 0.07], [-0.06, 0.12], [-0.34, 0.08], [-0.56, 0.03, 1], [-0.3, -0.04], [0.04, -0.1], [0.28, -0.11]], look.white, line);
  for (const a of [2.95, 3.1, 3.25]) p.fill(leaf(-0.28, 0.02, a, 0.3, 0.08), look.white);
  drawHead(p, pose === 0 ? [[0.32, -0.04], [0.56, -0.12], [0.76, -0.1], [0.94, -0.17]] : [[0.32, -0.04], [0.56, 0.0], [0.76, -0.1], [0.95, -0.12]], pose === 0 ? 0.05 : 0.12, look, line);
  if (pose === 0) drawWing(p, [[0.16, -0.02], [-0.02, -0.4], [-0.16, -0.62]], -3.35, -1.95, [0.42, 0.6], look, look.white, line);
  else drawWing(p, [[0.2, 0.0], [0.12, 0.3], [-0.08, 0.5]], 3.0, 1.95, [0.36, 0.6], look, look.white, line);
}

/** Stands on 0,0 and is about 1.1 high. */
function drawStandingCrane(p: Pen, pose: number, look: Look) {
  const line = lerpColor(look.white, look.ink, 0.5);
  const leg = (points: readonly Pt[]) => p.line(points, look.ink, 0.026);
  leg([[0.03, -0.38], [0.05, -0.2], [0.02, 0]]);
  leg([[-0.03, 0.005], [0.02, 0], [0.09, 0.008]]);
  if (pose === 1) leg([[-0.05, -0.38], [0.1, -0.26], [-0.02, -0.16], [0.03, -0.12]]);
  else {
    leg([[-0.06, -0.38], [-0.03, -0.2], [-0.09, 0.02]]);
    leg([[-0.14, 0.025], [-0.09, 0.02], [-0.02, 0.028]]);
  }
  p.form([[0.24, -0.58], [0.1, -0.69], [-0.14, -0.65], [-0.34, -0.5], [-0.42, -0.38, 1], [-0.2, -0.36], [0.02, -0.35], [0.18, -0.42]], look.white, line);
  // The dark plume over the tail
  for (const [a, long] of [[2.5, 0.36], [2.3, 0.38], [2.08, 0.36], [1.84, 0.3]]) p.form(leaf(-0.2, -0.56, a, long, 0.09), look.ink, lerpColor(look.ink, look.white, 0.35));
  p.form([[0.12, -0.62], [-0.08, -0.66], [-0.26, -0.55], [-0.32, -0.44, 1], [-0.1, -0.44], [0.08, -0.5]], look.white, line);
  for (const [x, y] of [[-0.02, -0.55], [-0.14, -0.52]]) p.line([[x + 0.08, y - 0.03], [x, y + 0.03], [x - 0.09, y + 0.04]], line, 0.012);
  const necks: [Pt[], number][] = [
    [[[0.17, -0.58], [0.3, -0.7], [0.24, -0.86], [0.28, -1.03]], 0.06],
    [[[0.17, -0.57], [0.31, -0.64], [0.36, -0.82], [0.35, -0.99]], -1.05],
    [[[0.18, -0.54], [0.37, -0.52], [0.45, -0.32], [0.46, -0.17]], 1.15],
  ];
  const [neck, turn] = necks[pose];
  drawHead(p, neck, turn, look, line);
}

// ── Plants, water and bridges of the painting ──

/** A pine pad: fans of needles, flat below. */
function drawPad(p: Pen, x: number, y: number, wide: number, color: string, look: Look) {
  const n = 5;
  const line = lerpColor(color, look.white, 0.4);
  if (wide < p.fine * 16) {
    const hill = Array.from({ length: 9 }, (_, i): Pt => [x - Math.cos((i / 8) * Math.PI) * wide * 0.56, y - Math.sin((i / 8) * Math.PI) * wide * 0.3]);
    p.form([[x - wide * 0.56, y + wide * 0.02, 1], ...hill, [x + wide * 0.56, y + wide * 0.02, 1]], color, lerpColor(color, look.ink, 0.5));
    return;
  }
  for (let k = 0; k < 2; k++) {
    for (let i = 0; i < n - k; i++) {
      const cx = x + ((i + k * 0.5) / (n - 1) - 0.5) * wide * 0.78;
      const cy = y - wide * (k ? 0.13 : 0) - wide * 0.04 * Math.sin(((i + 0.5) / (n - k)) * Math.PI);
      const r = wide * (0.2 - k * 0.02);
      const fan: Pt[] = [[cx - r, cy + r * 0.12, 1]];
      for (let j = 0; j <= 6; j++) fan.push([cx - Math.cos((j / 6) * Math.PI) * r, cy - Math.sin((j / 6) * Math.PI) * r * 0.86]);
      fan.push([cx + r, cy + r * 0.12, 1]);
      p.form(fan, k ? lerpColor(color, look.white, 0.08) : color, lerpColor(color, look.ink, 0.5));
      if (r > p.fine * 7) for (let j = 1; j < 6; j++) p.line([[cx, cy], [cx - Math.cos((j / 6) * Math.PI) * r * 0.82, cy - Math.sin((j / 6) * Math.PI) * r * 0.7]], line, r * 0.045);
    }
  }
}

function drawPine(p: Pen, x: number, foot: number, high: number, side: number, look: Look, r: readonly number[]) {
  const at = (dx: number, dy: number): Pt => [x + side * dx * high, foot - dy * high];
  const wide = high * 0.085;
  const dark = lerpColor(look.bark, look.ink, 0.45);
  const trunk: Pt[] = [at(-0.04, -0.02), at(0.02, 0.2), at(0.16, 0.36), at(0.1, 0.56), at(0.24, 0.74), at(0.34, 0.9)];
  const boughs: Pt[][] = [[at(0.13, 0.32), at(0.34, 0.4), at(0.6, 0.38)], [at(0.11, 0.52), at(-0.1, 0.62), at(-0.24, 0.6)], [at(0.22, 0.72), at(0.44, 0.7), at(0.62, 0.74)]];
  for (const [color, grow] of [[dark, p.rim * 2], [look.bark, 0]] as const) {
    boughs.forEach((bough) => p.line(bough, color, wide * 0.42 + grow));
    p.line(trunk.slice(0, 4), color, wide + grow);
    p.line(trunk.slice(2), color, wide * 0.62 + grow);
  }
  if (wide > p.fine * 4) for (let i = 0; i < 7; i++) {
    const [tx, ty] = at([0, 0.03, 0.1, 0.15, 0.12, 0.13, 0.2][i], 0.06 + i * 0.1);
    p.line([[tx - wide * 0.24, ty], [tx, ty + wide * 0.16], [tx + wide * 0.22, ty - wide * 0.05]], dark, wide * 0.08);
  }
  const pads: [number, number, number][] = [[0.6, 0.41, 0.42], [-0.26, 0.63, 0.38], [0.24, 0.6, 0.26], [0.66, 0.77, 0.36], [0.34, 0.95, 0.46], [0.02, 0.8, 0.3]];
  pads.forEach(([dx, dy, size], i) => {
    const [px, py] = at(dx, dy);
    drawPad(p, px, py, size * high * mix(0.9, 1.12, r[i % r.length]), lerpColor(look.green, look.ink, 0.22), look);
  });
}

/** Swirling water with a wavy shore; `top` gives its height at a place. */
function drawWater(p: Pen, u0: number, u1: number, H: number, top: (u: number) => number, look: Look, crests: boolean) {
  const water = lerpColor(look.blue, look.ink, 0.12);
  const pale = lerpColor(water, look.white, 0.66);
  const shore: Pt[] = [];
  const step = 0.05;
  for (let u = Math.floor(u0 / step) * step - step; u <= u1 + step; u += step) shore.push([u, top(u)]);
  const [first, last] = [shore[0], shore[shore.length - 1]];
  p.fill([[first[0], H + 0.02, 1], [first[0], first[1], 1], ...shore.slice(1, -1), [last[0], last[1], 1], [last[0], H + 0.02, 1]], water);
  p.line(shore, pale, 0.007);
  const rows = p.fine > 0.006 ? 3 : 6;
  for (let j = 1; j <= rows; j++) {
    p.line(shore.map(([u, v]): Pt => [u, mix(v, H, j / (rows + 0.6)) + 0.006 * Math.sin(u * 34 + j * 1.9)]), lerpColor(water, pale, j % 2 ? 0.75 : 0.45), 0.0032);
  }
  if (!crests) return;
  for (let i = Math.floor(u0 / 0.17) - 1; i <= u1 / 0.17 + 1; i++) {
    const u = (i + 0.5) * 0.17;
    const s = 0.05 + 0.014 * Math.sin(i * 2.4);
    // A breaking crest: a claw of foam that curls over
    p.in(u, top(u) + s * 0.72, s, s, 0, (q) => {
      q.form([[-1.7, 0.7, 1], [-0.9, 0.2], [-0.35, -0.62], [0.42, -0.98], [1.08, -0.62], [1.1, -0.06, 1], [0.76, -0.32], [0.42, -0.24], [0.4, 0.3], [0.9, 0.7, 1]], water, pale);
      for (const k of [0.3, 0.6]) q.line([[-1.4 + k * 0.6, 0.72], [-0.6 + k * 0.4, 0.2], [-0.12 + k * 0.3, -0.42 + k * 0.2], [0.3 + k * 0.1, -0.7 + k * 0.4]], pale, 0.08);
      for (const [x, y, r] of [[0.36, -0.98, 0.2], [0.72, -0.9, 0.22], [1.02, -0.66, 0.2], [1.16, -0.34, 0.16], [1.08, -0.06, 0.12], [0.84, -0.42, 0.13], [1.4, -0.72, 0.07], [1.0, -1.18, 0.08]]) q.disc(x, y, r, look.white, lerpColor(look.white, water, 0.7));
    });
  }
}

function drawIris(p: Pen, x: number, foot: number, high: number, look: Look, r: readonly number[]) {
  const green = lerpColor(look.green, look.ink, 0.1);
  for (let i = 0; i < 7; i += high < p.fine * 14 ? 2 : 1) {
    const lean = (i - 3) * 0.085 + (r[i % r.length] - 0.5) * 0.08;
    const tall = high * mix(0.55, 0.92, r[(i + 2) % r.length]);
    const bx = x + (i - 3) * high * 0.05;
    p.fill([[bx - high * 0.03, foot, 1], [bx + lean * tall * 0.4 - high * 0.03, foot - tall * 0.5], [bx + lean * tall * 1.5, foot - tall, 1], [bx + lean * tall * 0.5 + high * 0.03, foot - tall * 0.5], [bx + high * 0.03, foot, 1]], i % 2 ? green : lerpColor(green, look.white, 0.22));
  }
  for (let i = 0; i < 2; i++) {
    const [fx, fy] = [x + (i ? 0.17 : -0.13) * high, foot - high * (i ? 0.84 : 1.02)];
    p.line([[x + (i ? 0.04 : -0.03) * high, foot], [fx, fy]], green, high * 0.035);
    const s = high * 0.15;
    const petal = i ? look.violet : lerpColor(look.violet, look.blue, 0.4);
    p.in(fx, fy, s, s, 0, (q) => {
      const line = lerpColor(petal, look.ink, 0.45);
      for (const a of [-1.9, -1.25]) q.form(leaf(0, 0, a, 1.1, 0.72), lerpColor(petal, look.white, 0.25), line);
      for (const a of [2.75, 0.4]) q.form([[0, -0.1, 1], [Math.cos(a) * 0.7, -0.5], [Math.cos(a) * 1.35, -0.1], [Math.cos(a) * 1.3, 0.55], [Math.cos(a) * 0.7, 0.4]], petal, line);
      q.form([[0, -0.2, 1], [0.42, 0.2], [0.32, 0.86], [0, 1.02], [-0.32, 0.86], [-0.42, 0.2]], petal, line);
      q.fill([[0, -0.1, 1], [0.13, 0.25], [0, 0.62, 1], [-0.13, 0.25]], look.gold);
    });
  }
}

/** The red bridge: an arch with rails and posts. */
function drawArchBridge(p: Pen, x0: number, x1: number, foot: number, look: Look) {
  const w = x1 - x0;
  const rise = w * 0.26;
  const line = lerpColor(look.red, look.ink, 0.6);
  const arch = (t: number, up: number): Pt => [mix(x0, x1, t), foot - Math.sin(t * Math.PI) * rise - up];
  const curve = (up: number, from = 0, to = 1): Pt[] => Array.from({ length: 9 }, (_, i) => arch(mix(from, to, i / 8), up));
  for (const t of [0.24, 0.5, 0.76]) p.tube([arch(t, 0), [mix(x0, x1, t), foot + 0.06]], lerpColor(look.red, look.ink, 0.35), w * 0.03, line);
  p.line(curve(w * 0.1, 0.02, 0.98), line, w * 0.022 + p.rim * 2);
  p.line(curve(w * 0.1, 0.02, 0.98), lerpColor(look.red, look.ink, 0.25), w * 0.022);
  p.tube(curve(0), look.red, w * 0.055, line);
  p.line(curve(w * 0.012), lerpColor(look.red, look.white, 0.4), w * 0.01);
  for (let i = 0; i <= 6; i++) {
    const t = mix(0.02, 0.98, i / 6);
    const [px, py] = arch(t, -w * 0.02);
    p.tube([[px, py, 1], [px, py - w * 0.135, 1]], look.red, w * 0.024, line);
    p.disc(px, py - w * 0.15, w * 0.018, look.gold, line);
  }
  p.tube(curve(w * 0.075, 0.02, 0.98), look.red, w * 0.018, line);
}

/** Planks that change direction over the marsh. */
function drawPlankBridge(p: Pen, x0: number, foot: number, w: number, look: Look) {
  const line = lerpColor(look.bark, look.ink, 0.6);
  const s = w / 4;
  for (let i = 0; i < 4; i++) {
    const x = x0 + i * s * 1.02;
    const y = foot - (i % 2 ? 0.045 : 0);
    const slope = i % 2 ? 0.035 : -0.035;
    for (const [dx, dy] of [[0.14, 0], [0.86, slope]]) p.tube([[x + s * dx, y + dy, 1], [x + s * dx, y + dy + 0.06, 1]], lerpColor(look.bark, look.ink, 0.25), 0.011, line);
    for (const k of [0, 1]) p.form([[x, y + k * 0.021, 1], [x + s * 1.12, y + slope + k * 0.021, 1], [x + s * 1.12, y + slope + 0.019 + k * 0.021, 1], [x, y + 0.019 + k * 0.021, 1]], lerpColor(look.bark, look.white, k ? 0.16 : 0.34), line);
  }
}

/** A bank of mist from flat rounded bars, with soft edges and flakes of leaf around it. */
function drawCloud(p: Pen, x: number, y: number, wide: number, color: string, rim: string, r: readonly number[]) {
  const bar = 0.044;
  const bars = [[-0.28, -1, 0.42], [0.02, 0, 1], [0.2, 1, 0.62], [-0.3, 2, 0.4]].slice(0, r[0] < 0.4 ? 3 : 4);
  const path = (grow: number, dy = 0) => {
    p.ctx.beginPath();
    for (const [shift, level, share] of bars) {
      const half = (wide * share) / 2;
      const cx = x + shift * wide * (r[1] < 0.5 ? 1 : -1);
      const cy = y + (level - 0.5) * bar * 0.76 + dy;
      const h = bar / 2 + grow;
      p.ctx.moveTo(cx - half, cy - h);
      p.ctx.arc(cx + half - h, cy, h, -Math.PI / 2, Math.PI / 2);
      p.ctx.arc(cx - half + h, cy, h, Math.PI / 2, (Math.PI * 3) / 2);
      p.ctx.closePath();
    }
  };
  if (p.fine < 0.016) for (const [grow, alpha] of [[0.016, 0.22], [0.01, 0.3], [0.005, 0.5]]) {
    p.ctx.fillStyle = withAlpha(color, alpha);
    path(grow);
    p.ctx.fill();
  }
  p.ctx.fillStyle = rim;
  path(0);
  p.ctx.fill();
  p.ctx.fillStyle = color;
  path(-0.0035, -0.002);
  p.ctx.fill();
  if (p.fine < 0.006) {
    for (let i = 0; i < 9; i++) {
      const s = 0.004 + 0.005 * r[(i + 3) % r.length];
      const [fx, fy] = [x + (r[i % r.length] - 0.5) * wide * 1.2, y + (r[(i + 4) % r.length] - 0.5) * 0.24];
      p.in(fx, fy, s, s, r[(i + 1) % r.length] * 3, (q) => q.fill(box(-1, -1, 1, 1), withAlpha(color, 0.8)));
    }
  }
}

// ── The painting: `u` runs over all panels from 0 to `W`, `v` from the top 0 to `H` ──

interface Painting {
  W: number;
  H: number;
  scene: number;
  ground: string;
  r: readonly number[];
}

function paintScene(p: Pen, { W, H, scene, ground, r }: Painting, look: Look, u0: number, u1: number) {
  const shows = (from: number, to: number) => to > u0 && from < u1;
  const dark = contrastRatio(ground, look.white) > contrastRatio(ground, look.ink);
  // Squares of leaf that overlap a little
  const leafSize = 0.062;
  if (leafSize > p.fine * 6) {
    for (let j = 0; j * leafSize < H; j++) {
      for (let i = Math.floor(u0 / leafSize); i * leafSize < u1; i++) {
        const t = Math.sin(i * 12.9 + j * 78.2 + r[0] * 50) * 43758.5;
        const tone = t - Math.floor(t);
        p.fill(box(i * leafSize, j * leafSize, (i + 1) * leafSize + 0.0015, (j + 1) * leafSize + 0.0015), lerpColor(ground, tone < 0.5 ? look.white : look.ink, Math.abs(tone - 0.5) * 0.15));
      }
    }
    const seam = lerpColor(ground, look.ink, 0.17);
    for (let j = 1; j * leafSize < H; j++) p.line([[u0 - 0.01, j * leafSize], [u1 + 0.01, j * leafSize]], seam, 0.0018);
    for (let i = Math.floor(u0 / leafSize); i * leafSize < u1; i++) p.line([[i * leafSize, 0], [i * leafSize, H]], seam, 0.0018);
  }
  const mirror = r[1] < 0.5;
  const side = mirror ? -1 : 1;
  const at = (t: number) => (mirror ? 1 - t : t) * W;

  // Sun or moon
  if (scene !== 1) {
    const [sx, sy, size] = [at(0.7), H * 0.25, H * 0.13];
    if (shows(sx - size, sx + size)) {
      p.disc(sx, sy, size, dark ? look.white : look.red);
      p.ring(sx, sy, size * 0.93, dark ? lerpColor(look.white, look.ink, 0.12) : lerpColor(look.red, look.white, 0.22), 0.004);
    }
  }
  // Far hills
  const hill = lerpColor(ground, look.green, dark ? 0.4 : 0.55);
  if (scene === 2 || scene === 3) {
    for (const [t, wide, high] of [[0.1, 0.5, 0.3], [0.42, 0.42, 0.22], [0.86, 0.5, 0.26]]) {
      const x = at(t);
      if (shows(x - wide * W * 0.5, x + wide * W * 0.5)) p.form([[x - wide * W * 0.5, H * 0.72, 1], [x - wide * W * 0.24, H * (0.72 - high * 0.8)], [x, H * (0.72 - high)], [x + wide * W * 0.26, H * (0.72 - high * 0.72)], [x + wide * W * 0.5, H * 0.72, 1]], lerpColor(hill, look.blue, t * 0.35), lerpColor(hill, look.ink, 0.35));
    }
  }
  const cloud = lerpColor(ground, look.white, dark ? 0.2 : 0.4);
  const rim = lerpColor(ground, look.ink, 0.28);
  const bank = (i: number, v: number, t = (i * 0.618 + r[2]) % 1) => {
    const s = (k: number) => r[(i * 5 + k) % r.length];
    if ((i * 0.37) % 1 > look.clouds + 0.1) return;
    const wide = mix(0.24, 0.42, s(1)) * mix(0.75, 1.15, look.clouds);
    const x = W * t;
    if (shows(x - wide * 0.8, x + wide * 0.8)) drawCloud(p, x, v * H, wide, cloud, rim, [s(1), s(2), s(3), s(4), s(5), s(6), s(7)]);
  };
  for (let i = 0; i < 5; i++) bank(i, [0.12, 0.34, 0.2, 0.44, 0.08][i]);

  // Water and what stands in it
  const wave = (u: number) => H * (scene === 0 ? 0.8 : scene === 1 ? 0.78 : 0.84) + 0.022 * Math.sin(u * 5.2 + r[3] * 6) + 0.012 * Math.sin(u * 11 + r[4] * 6);
  if (scene === 2) {
    const [a, b] = [Math.min(at(0.3), at(0.66)), Math.max(at(0.3), at(0.66))];
    drawWater(p, u0, u1, H, wave, look, false);
    if (shows(a - 0.03, b + 0.03)) drawArchBridge(p, a, b, H * 0.84, look);
  }
  const pines: [number, number, number, number][] = scene === 0 ? [[0.03, 0.96, 0.8, 1]] : scene === 1 ? [] : scene === 2 ? [[0.9, 0.95, 0.7, -1], [0.06, 1, 0.5, 1]] : [[0.1, 0.97, 0.86, 1], [0.97, 1, 0.5, -1]];
  for (const [t, foot, high, way] of pines) {
    const x = at(t);
    if (shows(x - high * H, x + high * H)) drawPine(p, x, foot * H, high * H, way * side, look, r.slice(5));
  }
  if (scene === 0) drawWater(p, u0, u1, H, wave, look, true);
  if (scene === 1) {
    drawWater(p, u0, u1, H, wave, look, false);
    const [px, pw] = [W * 0.18, W * 0.62];
    if (shows(px, px + pw * 1.1)) drawPlankBridge(p, px, H * 0.8, pw, look);
  }
  if (scene === 3) {
    const ground2 = lerpColor(ground, look.green, 0.42);
    p.form([[-0.05, H + 0.05, 1], [-0.05, H * 0.86, 1], [W * 0.2, H * 0.81], [W * 0.5, H * 0.88], [W * 0.8, H * 0.82], [W + 0.05, H * 0.88, 1], [W + 0.05, H + 0.05, 1]], ground2, lerpColor(ground2, look.ink, 0.4));
  }

  // Cranes
  const many = (n: number) => Math.max(1, Math.round(n * look.cranes));
  const flying: [number, number, number][] = scene === 1 ? [[0.8, 0.2, 0.15], [0.2, 0.3, 0.17], [0.52, 0.14, 0.13]] : scene === 3 ? [[0.36, 0.2, 0.17], [0.88, 0.2, 0.13]] : [[0.4, 0.4, 0.22], [0.62, 0.52, 0.17], [0.86, 0.36, 0.18], [0.24, 0.18, 0.14], [0.52, 0.16, 0.13], [0.95, 0.62, 0.13]];
  flying.slice(0, many(flying.length)).forEach(([t, v, s], i) => {
    const size = s * mix(0.92, 1.12, r[(i + 6) % r.length]);
    const x = at(t);
    if (!shows(x - size * 1.4, x + size * 1.4)) return;
    p.in(x, v * H, -side * size, size, -side * (0.12 + 0.2 * (r[(i + 9) % r.length] - 0.5)), (q) => drawFlyingCrane(q, (i + Math.floor(r[7] * 2)) % 2, look));
  });
  const standing: [number, number, number][] = scene === 1 ? [[0.36, 0.8, 0.42], [0.88, 0.94, 0.4], [0.6, 0.77, 0.38]] : scene === 3 ? [[0.56, 0.93, 0.46], [0.38, 0.96, 0.4], [0.72, 0.95, 0.42], [0.86, 0.97, 0.3]] : [];
  standing.slice(0, many(standing.length)).forEach(([t, v, s], i) => {
    const x = at(t);
    const size = s * H * mix(0.94, 1.1, r[(i + 4) % r.length]);
    if (shows(x - size, x + size)) p.in(x, v * H, (i % 2 ? 1 : -1) * side * size, size, 0, (q) => drawStandingCrane(q, (i + Math.floor(r[8] * 3)) % 3, look));
  });

  // Irises in front, and grass on the shore
  if (scene === 1 || scene === 2) {
    const n = scene === 1 ? 9 : 4;
    for (let i = 0; i < n; i++) {
      const t = scene === 1 ? (i + 0.5) / n : [0.2, 0.74, 0.8, 0.14][i];
      const x = at(t + (r[(i + 2) % r.length] - 0.5) * 0.04);
      const high = H * mix(0.24, 0.36, r[(i * 3 + 1) % r.length]) * (scene === 1 ? 1 : 0.8);
      if (scene === 1 && [0.36, 0.88, 0.6].some((crane) => Math.abs(crane - t) < 0.07)) continue;
      if (shows(x - high * 0.6, x + high * 0.6)) drawIris(p, x, H * mix(0.94, 1.02, r[(i + 5) % r.length]), high, look, r.slice(i % 5));
    }
  }
  // Clouds in front drift to a place where they hide no crane
  const cranes = [...flying.slice(0, many(flying.length)), ...standing.slice(0, many(standing.length)).map(([t, v, s]): [number, number, number] => [t, v - 0.24, s * H * 1.2])];
  for (let i = 5; i < 8; i++) {
    const v = [0.7, 0.93, 0.6][i - 5];
    const spot = [0, 1, 2, 3, 4, 5].map((k) => (i * 0.618 + r[2] + k / 6) % 1).find((t) => cranes.every(([c, y, s]) => Math.abs(at(c) - t * W) > 0.17 + s * 0.6 || Math.abs(y - v) * H > 0.17));
    if (spot !== undefined) bank(i, v, spot);
  }
}

// ── The screen in the room ──

interface Screen {
  x: number;
  floor: number;
  panels: number;
  wide: number;
  tall: number;
  /** How far the folds stand back. */
  fold: number;
  painting: Painting;
  brocade: string;
  thread: string;
}
const TURN = 0.93;

function drawScreen(p: Pen, s: Screen, look: Look, halfX: number) {
  const { ctx } = p;
  const step = s.wide * TURN;
  const near = (i: number) => (i % 2 ? -s.fold : 0);
  const frame = 0.008;
  const border = 0.026;
  // Shadows on the mats
  ctx.fillStyle = look.shade;
  ctx.beginPath();
  for (let i = 0; i < s.panels; i++) {
    const [x0, x1] = [s.x + i * step, s.x + (i + 1) * step];
    const [y0, y1] = [s.floor + near(i), s.floor + near(i + 1)];
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x1 + 0.07, y1 + 0.052);
    ctx.lineTo(x0 + 0.07, y0 + 0.052);
    ctx.closePath();
  }
  ctx.fill();
  for (let i = 0; i < s.panels; i++) {
    const [x0, x1] = [s.x + i * step, s.x + (i + 1) * step];
    if (x1 < -halfX - 0.02 || x0 > halfX + 0.02) continue;
    const slope = (near(i + 1) - near(i)) / s.wide;
    const high = s.tall + (frame + border) * 2;
    ctx.save();
    ctx.transform(TURN, slope, 0, 1, x0, s.floor + near(i) - high);
    const q = new Pen(ctx, p.fine, p.edge, p.rim);
    q.fill(box(0, 0, s.wide, high), look.lacquer);
    const [bx0, bx1] = [frame * 0.7, s.wide - frame * 0.7];
    q.fill(box(bx0, frame, bx1, high - frame), s.brocade);
    // Brocade: diamonds with a stitch in the middle
    const cell = 0.0215;
    if (cell > p.fine * 3.5) {
      ctx.fillStyle = s.thread;
      ctx.beginPath();
      const n = Math.round((bx1 - bx0) / cell);
      for (const y of [frame + border / 2, high - frame - border / 2]) {
        for (let k = 0; k < n; k++) {
          const x = mix(bx0, bx1, (k + 0.5) / n);
          ctx.moveTo(x - cell * 0.42, y);
          ctx.lineTo(x, y - border * 0.38);
          ctx.lineTo(x + cell * 0.42, y);
          ctx.lineTo(x, y + border * 0.38);
          ctx.closePath();
        }
      }
      ctx.fill();
      ctx.fillStyle = s.brocade;
      ctx.beginPath();
      for (const y of [frame + border / 2, high - frame - border / 2]) for (let k = 0; k < n; k++) ctx.rect(mix(bx0, bx1, (k + 0.5) / n) - cell * 0.1, y - cell * 0.1, cell * 0.2, cell * 0.2);
      ctx.fill();
    }
    const [px0, px1] = [i === 0 ? frame + border * 0.8 : frame * 0.7, i === s.panels - 1 ? s.wide - frame - border * 0.8 : s.wide - frame * 0.7];
    const [py0, py1] = [frame + border, high - frame - border];
    q.fill(box(px0 - (i === 0 ? 0.003 : 0), py0 - 0.003, px1 + (i === s.panels - 1 ? 0.003 : 0), py1 + 0.003), look.gold);
    q.fill(box(px0, py0, px1, py1), s.painting.ground);
    q.clip(box(px0, py0, px1, py1), () => {
      ctx.translate(-i * s.wide, py0);
      paintScene(q, s.painting, look, i * s.wide + px0, i * s.wide + px1);
    });
    // Panels that turn away from the light are darker, most of all in the fold.
    const away = i % 2 === 1;
    q.fill(box(0, 0, s.wide, high), withAlpha(away ? look.ink : look.white, away ? 0.24 : 0.07));
    const fold = ctx.createLinearGradient(0, 0, s.wide, 0);
    fold.addColorStop(away ? 0 : 1, withAlpha(look.ink, 0.24));
    fold.addColorStop(away ? 0.35 : 0.72, withAlpha(look.ink, 0));
    ctx.fillStyle = fold;
    ctx.fillRect(0, 0, s.wide, high);
    // Metal corners
    for (const cx of [0, 1]) {
      for (const cy of [0, 1]) {
        const [x, y] = [cx * s.wide, cy * high];
        const [dx, dy] = [(cx ? -1 : 1) * 0.021, (cy ? -1 : 1) * 0.021];
        q.fill([[x, y, 1], [x + dx, y, 1], [x + dx * 0.62, y + dy * 0.62], [x, y + dy, 1]], look.gold);
      }
    }
    ctx.restore();
    p.line([[x0, s.floor + near(i)], [x0, s.floor + near(i) - high]], look.ink, 0.0025);
  }
}

// ── Things on the mats, one unit high ──

type Thing = (p: Pen, look: Look, a: string, b: string, r: readonly number[]) => void;
const THINGS: Thing[] = [
  // Paper lantern in a wooden frame
  (p, look, _a, _b) => {
    const glow = lerpColor(look.gold, look.white, 0.72);
    p.form(box(-0.27, -0.94, 0.27, -0.16), glow);
    p.oval(0, -0.52, 0.2, 0.26, 0, lerpColor(glow, look.white, 0.6));
    for (const x of [-0.27, 0, 0.27]) p.line([[x, -0.98], [x, 0]].slice(0, 2).map(([a, b]): Pt => [a, x === 0 && b === 0 ? -0.16 : b]), look.lacquer, 0.045);
    for (const y of [-0.94, -0.68, -0.42, -0.16]) p.line([[-0.27, y], [0.27, y]], look.lacquer, y === -0.94 || y === -0.16 ? 0.05 : 0.025);
  },
  // Vase with a blossoming branch
  (p, look, a, b) => {
    const twig = lerpColor(look.bark, look.ink, 0.3);
    p.line([[0, -0.4], [0.06, -0.62], [-0.08, -0.82], [0.1, -1.08]], twig, 0.045);
    p.line([[-0.06, -0.78], [-0.3, -0.92], [-0.42, -0.9]], twig, 0.035);
    p.line([[0.05, -0.62], [0.3, -0.74], [0.4, -0.88]], twig, 0.035);
    for (const [x, y, s] of [[0.1, -1.08, 0.09], [-0.02, -0.92, 0.08], [-0.3, -0.92, 0.09], [-0.44, -0.88, 0.07], [0.26, -0.72, 0.08], [0.41, -0.9, 0.09], [0.16, -0.68, 0.06]]) {
      for (let i = 0; i < 5; i++) p.disc(x + Math.cos((i / 5) * TAU) * s * 0.62, y + Math.sin((i / 5) * TAU) * s * 0.62, s * 0.5, b);
      p.disc(x, y, s * 0.28, look.gold);
    }
    p.form([[-0.09, -0.46, 1], [0.09, -0.46, 1], [0.07, -0.38], [0.24, -0.24], [0.2, -0.05], [0.12, 0, 1], [-0.12, 0, 1], [-0.2, -0.05], [-0.24, -0.24], [-0.07, -0.38]], a);
    p.line([[-0.2, -0.2], [0, -0.16], [0.2, -0.2]], lerpColor(a, look.white, 0.6), 0.03);
    p.line([[-0.14, -0.3], [-0.17, -0.2]], lerpColor(a, look.white, 0.7), 0.04);
  },
  // Low table with a teapot and cups
  (p, look, a, b) => {
    for (const x of [-0.5, 0.5]) p.form([[x - 0.05, -0.28, 1], [x + 0.05, -0.28, 1], [x + 0.07, 0, 1], [x - 0.03, 0, 1]], look.lacquer);
    p.form([[-0.62, -0.34, 1], [-0.52, -0.46, 1], [0.52, -0.46, 1], [0.62, -0.34, 1], [0.62, -0.27, 1], [-0.62, -0.27, 1]], lerpColor(look.lacquer, look.red, 0.5));
    p.line([[-0.6, -0.34], [0.6, -0.34]], look.gold, 0.02);
    p.line([[-0.32, -0.62], [-0.2, -0.84], [-0.02, -0.62]], look.ink, 0.035);
    p.form([[-0.38, -0.5], [-0.32, -0.64], [-0.02, -0.64], [0.04, -0.5], [-0.04, -0.4], [-0.3, -0.4]], a);
    p.line([[0.02, -0.52], [0.13, -0.62]], a, 0.055);
    for (const x of [0.24, 0.43]) p.form([[x - 0.075, -0.52, 1], [x + 0.075, -0.52, 1], [x + 0.05, -0.4], [x - 0.05, -0.4]], b);
  },
  // Little pine in a tray
  (p, look, a) => {
    p.form([[-0.34, -0.2, 1], [0.34, -0.2, 1], [0.28, -0.02, 1], [-0.28, -0.02, 1]], a);
    p.fill(box(-0.33, -0.2, 0.33, -0.16), lerpColor(a, look.white, 0.4));
    p.tube([[-0.06, -0.2], [0.06, -0.36], [-0.08, -0.52], [0.04, -0.72]], look.bark, 0.08);
    p.line([[0, -0.44], [0.22, -0.5]], look.bark, 0.045);
    const green = lerpColor(look.green, look.ink, 0.2);
    drawPad(p, 0.26, -0.5, 0.42, green, look);
    drawPad(p, -0.22, -0.6, 0.44, green, look);
    drawPad(p, 0.05, -0.78, 0.5, green, look);
  },
  // Cushions with a sleeping cat
  (p, look, a, b, r) => {
    for (const [y, color] of [[0, a], [-0.13, b]] as const) {
      p.form([[-0.52, y - 0.12], [-0.5, y - 0.02], [0, y], [0.5, y - 0.02], [0.52, y - 0.12], [0, y - 0.16]], color);
      p.disc(0, y - 0.13, 0.03, look.gold);
    }
    const fur = r[0] < 0.5 ? look.white : lerpColor(look.gold, look.white, 0.25);
    const line = lerpColor(fur, look.ink, 0.6);
    p.form([[-0.4, -0.3], [-0.3, -0.5], [0, -0.58], [0.28, -0.5], [0.4, -0.34], [0.26, -0.24], [-0.28, -0.24]], fur, line);
    p.form([[0.1, -0.52, 1], [0.13, -0.66, 1], [0.22, -0.57], [0.32, -0.57], [0.41, -0.64, 1], [0.43, -0.44], [0.32, -0.3], [0.16, -0.32]], fur, line);
    for (const x of [0.2, 0.34]) p.line([[x - 0.035, -0.45], [x, -0.42], [x + 0.035, -0.45]], line, 0.02);
    p.line([[-0.38, -0.3], [-0.12, -0.22], [0.14, -0.26]], line, 0.075 + p.rim * 2);
    p.line([[-0.38, -0.3], [-0.12, -0.22], [0.14, -0.26]], fur, 0.075);
    for (const x of [-0.22, -0.08, 0.04]) p.line([[x, -0.56], [x + 0.02, -0.46]], lerpColor(look.bark, look.ink, 0.2), 0.035);
  },
];

const ROW = 0.86;

// scheme-mode: semantic — bg mats, gold from the warm colour, water, leaves and robes of the painting from the nearest hues
export const foldingScreenCranes: PatternGenerator = {
  name: 'folding-screen-cranes',
  displayName: 'Folding Screen Cranes',
  description:
    'Japanese folding screens stand in zigzag on straw mats, and one painting runs over all their panels: cranes, gold leaf and clouds, irises, pines, breaking waves and a red bridge in brocade frames. Byobu, gold leaf, Japan, tearoom.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const panelWidth = getParam(options, paramDefs, 'panelWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // ── Colours ──
    const { night, pale, ink, strong, hue } = readTones(bg, fgColors);
    const white = lerpColor(pale, '#ffffff', 0.4);
    const gold = hue(43, 0.66);
    const red = hue(8, 0.2, [gold]);
    const green = hue(145, 0.36, [gold, red]);
    const blue = hue(212, 0.02, [gold, red, green]);
    const look: Look = {
      ink,
      white,
      red,
      gold,
      blue,
      green,
      violet: hue(285, 0.12, [gold, red, green]),
      bark: lerpColor(lerpColor(red, gold, 0.35), ink, 0.42),
      lacquer: lerpColor(ink, red, night ? 0.34 : 0.14),
      strong,
      shade: withAlpha(ink, night ? 0.5 : 0.26),
      clouds: getParam(options, paramDefs, 'clouds'),
      cranes: getParam(options, paramDefs, 'cranes'),
    };
    const mat = night ? lerpColor(bg, lerpColor(gold, green, 0.4), 0.2) : lerpColor(bg, lerpColor(gold, green, 0.45), 0.2);

    ctx.save();
    ctx.fillStyle = mat;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, 1 / unit, lerpColor(ink, bg, night ? 0 : 0.08), 0.0013);
    const [shiftX, shiftY, sceneRoll, groundRoll, thingRoll] = rolls(place(0), 5);

    // ── Straw mats ──
    const [mw, mh] = [0.78, 0.29];
    const weave = lerpColor(mat, night ? pale : ink, 0.08);
    const cloth = lerpColor(mat, night ? green : lerpColor(green, ink, 0.3), night ? 0.32 : 0.5);
    const top = Math.floor((-halfY - shiftY * mh) / mh);
    for (let j = top; j * mh + shiftY * mh < halfY; j++) {
      const y = (j + shiftY) * mh;
      if (pen.fine < 0.005) for (let k = 1; k < 20; k++) pen.line([[-halfX - 0.01, y + (k / 20) * mh], [halfX + 0.01, y + (k / 20) * mh]], weave, 0.0016);
      pen.fill(box(-halfX - 0.01, y - 0.007, halfX + 0.01, y + 0.007), cloth);
      for (let i = Math.floor(-halfX / mw) - 1; i * mw < halfX + mw; i++) pen.line([[(i + shiftX + (j & 1) * 0.5) * mw, y], [(i + shiftX + (j & 1) * 0.5) * mw, y + mh]], lerpColor(mat, ink, 0.35), 0.003);
    }

    // ── Rows of screens, the far row first ──
    const wide = 0.198 * panelWidth;
    const panels = 6;
    const gap = 0.3;
    const pitch = panels * wide * TURN + gap;
    const scenes = [0, 1, 3, 2];
    for (let row = Math.floor((-halfY - 0.3) / ROW) - 1; (row - 0.5) * ROW < halfY + 0.5; row++) {
      const floor = (row + 0.44) * ROW + (shiftY - 0.5) * 0.1;
      if (floor + 0.2 < -halfY || floor - 0.8 > halfY) continue;
      const offset = (shiftX - 0.5) * pitch * 0.6 - pitch * 0.5 + (row & 1) * pitch * 0.5;
      for (let col = Math.floor((-halfX - offset) / pitch) - 1; offset + col * pitch < halfX + 0.1; col++) {
        const x = offset + col * pitch;
        const r = rolls(place(1, col, row), 20);
        const n = col + row * 3;
        // Things beside the screen, behind its shadow
        const kind = wrapIndex(n + Math.floor(thingRoll * THINGS.length), THINGS.length);
        const between = x + panels * wide * TURN + gap * 0.5;
        const a = strong[Math.floor(r[14] * strong.length)];
        const b = pick(withoutColor(strong, a), r[15]);
        if (x < halfX && x + pitch > -halfX) {
          const scene = scenes[wrapIndex(n + Math.floor(sceneRoll * 4), 4)];
          const tone = wrapIndex(n + Math.floor(groundRoll * 5), 5);
          const ground = tone === 3 ? lerpColor(blue, ink, 0.45) : tone === 1 ? lerpColor(lerpColor(gold, white, 0.62), ink, 0.04) : lerpColor(gold, white, 0.16);
          drawScreen(
            pen,
            {
              x,
              floor,
              panels,
              wide,
              tall: 0.6,
              fold: 0.052,
              painting: { W: panels * wide, H: 0.6, scene, ground, r },
              brocade: lerpColor(contrastingColor(ground, [a, b, ink], 1.4), ink, 0.12),
              thread: lerpColor(gold, white, 0.35),
            },
            look,
            halfX,
          );
        }
        const size = [0.31, 0.29, 0.21, 0.28, 0.22][kind];
        const [tx, ty] = [between + (r[16] - 0.5) * 0.04, floor + 0.03];
        if (Math.abs(tx) < halfX + 0.3) {
          pen.oval(tx + 0.03, ty + 0.004, size * [0.5, 0.42, 0.78, 0.5, 0.68][kind], size * 0.12, 0, look.shade);
          pen.in(tx, ty, size, size, 0, (p) => THINGS[kind](p, look, contrastingColor(mat, [a, b, ink], 1.4), b, r));
        }
        // A smaller thing in front of the picture
        const second = wrapIndex(kind + 2, 5);
        const fx = x + mix(0.2, 0.8, r[17]) * panels * wide * TURN;
        if (Math.abs(fx) < halfX + 0.2) {
          const s2 = [0.17, 0.14, 0.15, 0.13, 0.15][second];
          pen.oval(fx + 0.02, floor + 0.098, s2 * 0.6, s2 * 0.12, 0, look.shade);
          pen.in(fx, floor + 0.095, s2, s2, 0, (p) => THINGS[second](p, look, contrastingColor(mat, [b, a, ink], 1.4), a, r));
        }
      }
    }
    ctx.restore();
  },
};
