import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cubeSize', label: 'Cube Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fillings', label: 'Fillings (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'melted', label: 'Melted', min: 0.1, max: 1, step: 0.05, defaultValue: 0.4 },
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

const starOf = (n: number, inner: number, r: number, turn = -Math.PI / 2): Pt[] =>
  Array.from({ length: n * 2 }, (_, i): Pt => [...spoke(turn + (i / (n * 2)) * TAU, i % 2 ? r * inner : r), 1]);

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
  cool: string;
  red: string;
  orange: string;
  yellow: string;
  green: string;
  blue: string;
  violet: string;
  pink: string;
}
const soften = (color: string, light: string, t: number) => lerpColor(color, light, t);

/** Corners rounded with a radius, as points for the pen. */
function rounded(points: readonly Pt[], r: number): Pt[] {
  const n = points.length;
  return points.flatMap(([x, y], i): Pt[] => {
    const toward = ([ax, ay]: Pt): [number, number] => {
      const d = Math.hypot(ax - x, ay - y) || 1;
      const k = Math.min(r, d * 0.46) / d;
      return [x + (ax - x) * k, y + (ay - y) * k];
    };
    const [p, q] = [toward(points[wrapIndex(i - 1, n)]), toward(points[(i + 1) % n])];
    return [0, 0.25, 0.5, 0.75, 1].map((t): Pt => [(1 - t) ** 2 * p[0] + 2 * t * (1 - t) * x + t * t * q[0], (1 - t) ** 2 * p[1] + 2 * t * (1 - t) * y + t * t * q[1], 1]);
  });
}
const inset = (points: readonly Pt[], k: number): Pt[] => {
  const [cx, cy] = [0, 1].map((axis) => points.reduce((sum, p) => sum + p[axis as 0 | 1], 0) / points.length);
  return points.map(([x, y, s]): Pt => [cx + (x - cx) * k, cy + (y - cy) * k, s]);
};

// ── Fillings: each about one unit in radius ──

type Filling = (p: Pen, look: Look, r: readonly number[]) => void;

function leaf(p: Pen, x: number, y: number, a: number, long: number, wide: number, color: string, look: Look) {
  p.in(x, y, 1, 1, a, (q) => {
    const n = 5;
    const side = (k: number): Pt[] => Array.from({ length: n * 2 + 1 }, (_, i): Pt => {
      const t = (i + 0.5) / (n * 2 + 1);
      return [t * long, k * wide * 0.5 * Math.sin(Math.PI * t ** 0.8) * (i % 2 ? 1.08 : 0.9), 1];
    });
    q.form([[0, 0, 1], ...side(-1), [long, 0, 1], ...side(1).reverse()], color);
    if (long < q.fine * 9) return;
    q.fill([[0, 0, 1], ...side(-1), [long, 0, 1]], soften(color, look.white, 0.2));
    const vein = lerpColor(color, look.ink, 0.4);
    q.line([[0, 0], [long * 0.92, 0]], vein, 0.03);
    for (const t of [0.24, 0.44, 0.64]) for (const k of [-1, 1]) q.line([[t * long, 0], [(t + 0.15) * long, k * wide * 0.33]], vein, 0.02);
  });
}

const strawberry: Filling = (p, look) => {
  const body: Pt[] = [[0, 0.98, 1], [-0.5, 0.5], [-0.76, -0.1], [-0.5, -0.52], [0, -0.44], [0.5, -0.52], [0.76, -0.1], [0.5, 0.5]];
  p.form(body, look.red);
  p.clip(body, () => {
    p.oval(0.52, 0.2, 0.42, 1, 0.3, lerpColor(look.red, look.ink, 0.22));
    p.oval(-0.36, -0.12, 0.2, 0.36, 0.3, soften(look.red, look.white, 0.4));
    if (p.fine < 0.05) for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) p.oval(-0.62 + i * 0.3 + (j & 1) * 0.15, -0.26 + j * 0.25, 0.032, 0.056, 0, look.yellow);
  });
  for (let i = 0; i < 6; i++) leaf(p, 0, -0.46, 0.2 + (i / 5) * (Math.PI - 0.4), 0.44, 0.24, look.green, look);
  p.tube([[0, -0.46], [0.08, -0.72], [0.2, -0.86]], look.green, 0.09);
};
const berryCluster = (which: 'red' | 'violet' | 'pink'): Filling => (p, look) => {
  const color = look[which];
  for (const [x, y, s, a] of [[-0.42, -0.28, 0.5, -0.3], [0.46, -0.18, 0.47, 0.4], [0, 0.42, 0.54, 0.1]]) {
    p.in(x, y, s, s, a, (q) => {
      q.disc(0, 0, 0.92, lerpColor(color, look.ink, 0.36), q.edge);
      for (const [n, d, size] of [[9, 0.68, 0.27], [6, 0.38, 0.27], [1, 0, 0.27]]) for (let i = 0; i < n; i++) {
        const [bx, by] = spoke((i / n) * TAU + d, d);
        q.disc(bx, by, size, lerpColor(color, look.ink, 0.12 + 0.12 * (by + bx)));
        if (q.fine < 0.09) q.disc(bx - 0.07, by - 0.08, 0.08, soften(color, look.white, 0.62));
      }
    });
  }
  leaf(p, 0.08, -0.4, -1.3, 0.62, 0.36, look.green, look);
};
const blueberries: Filling = (p, look) => {
  leaf(p, 0.3, -0.36, -0.7, 0.8, 0.4, look.green, look);
  for (const [x, y, s, a] of [[-0.44, -0.24, 0.44, 0.4], [0.4, -0.06, 0.4, 2.2], [-0.12, 0.5, 0.42, 4]]) {
    p.disc(x, y, s, look.blue, p.edge);
    p.disc(x - s * 0.12, y - s * 0.12, s * 0.76, soften(look.blue, look.white, 0.16));
    p.oval(x - s * 0.42, y - s * 0.4, s * 0.24, s * 0.15, -0.7, soften(look.blue, look.white, 0.66));
    const [cx, cy] = [x + Math.cos(a) * s * 0.3, y + Math.sin(a) * s * 0.3];
    p.fill(starOf(5, 0.55, s * 0.36, a).map(([u, v, c]): Pt => [cx + u, cy + v, c]), lerpColor(look.blue, look.ink, 0.62));
    p.disc(cx, cy, s * 0.14, soften(look.blue, look.white, 0.3));
  }
};
const citrus = (which: 'yellow' | 'orange' | 'green' | 'pink'): Filling => (p, look, r) => {
  const rind = look[which];
  const flesh = soften(rind, look.white, 0.26);
  p.disc(0, 0, 0.96, rind, p.edge);
  p.disc(0, 0, 0.85, soften(rind, look.white, 0.84));
  const n = 9;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + r[0];
    const half = Math.PI / n - 0.05;
    p.fill([[...spoke(a, 0.1), 1], [...spoke(a - half * 0.92, 0.66)], [...spoke(a - half * 0.7, 0.77)], [...spoke(a, 0.79)], [...spoke(a + half * 0.7, 0.77)], [...spoke(a + half * 0.92, 0.66)]], flesh);
    if (p.fine > 0.035) continue;
    for (const k of [-0.5, 0, 0.5]) p.line([spoke(a + half * k, 0.32), spoke(a + half * k, 0.68)], soften(rind, look.white, 0.55), 0.028);
    if (i % 4 === 1) p.fill([[...spoke(a, 0.2), 1], spoke(a - 0.12, 0.34), [...spoke(a, 0.42), 1], spoke(a + 0.12, 0.34)], soften(look.ink, look.white, 0.75));
  }
};
const kiwi: Filling = (p, look, r) => {
  p.oval(0, 0, 0.96, 0.86, r[0], lerpColor(look.green, lerpColor(look.orange, look.ink, 0.5), 0.72), p.edge);
  p.oval(0, 0, 0.87, 0.77, r[0], look.green);
  p.oval(0, 0, 0.62, 0.54, r[0], soften(look.green, look.white, 0.3));
  const n = p.fine > 0.05 ? 12 : 20;
  for (let i = 0; i < n; i++) p.line([spoke((i / n) * TAU, 0.3), spoke((i / n) * TAU, 0.7)], soften(look.green, look.white, 0.5), 0.02);
  for (let i = 0; i < n; i++) {
    const a = ((i + 0.5) / n) * TAU;
    const [x, y] = spoke(a, i % 2 ? 0.4 : 0.48);
    p.oval(x, y, 0.075, 0.034, a, look.ink);
  }
  p.oval(0, 0, 0.24, 0.17, r[0], soften(look.green, look.white, 0.82));
};
const cherries: Filling = (p, look) => {
  p.tube([[-0.44, 0.16], [-0.3, -0.4], [0.14, -0.86]], look.green, 0.075);
  p.tube([[0.44, 0.24], [0.36, -0.36], [0.14, -0.86]], look.green, 0.075);
  leaf(p, 0.14, -0.84, 0.35, 0.74, 0.38, look.green, look);
  for (const [x, y] of [[-0.44, 0.46], [0.44, 0.54]]) {
    p.disc(x, y, 0.42, look.red, p.edge);
    p.oval(x + 0.1, y + 0.12, 0.28, 0.24, 0.6, lerpColor(look.red, look.ink, 0.24));
    p.oval(x - 0.16, y - 0.16, 0.12, 0.075, -0.7, soften(look.red, look.white, 0.78));
    p.line([[x - 0.1, y - 0.33], [x, y - 0.27], [x + 0.1, y - 0.33]], lerpColor(look.red, look.ink, 0.5), 0.04);
  }
};
const mint: Filling = (p, look) => {
  p.tube([[0.04, 0.96], [-0.04, 0.3], [0, -0.3]], look.green, 0.075);
  for (const [y, long, a] of [[0.46, 0.84, 0.1], [0.0, 0.74, 0.35]]) for (const k of [-1, 1]) leaf(p, 0, y, k > 0 ? -a : Math.PI + a, long, 0.52, soften(look.green, look.white, 0.06 + y * 0.2), look);
  for (const a of [-2.3, -0.84, -1.57]) leaf(p, 0, -0.26, a, 0.66, 0.4, soften(look.green, look.white, 0.2), look);
};
const pansy: Filling = (p, look) => {
  const petal = (a: number, long: number, wide: number, color: string) => {
    p.in(0, 0, 1, 1, a, (q) => {
      q.form([[0, 0, 1], [long * 0.55, -wide * 0.52], [long * 0.94, -wide * 0.36], [long, 0], [long * 0.94, wide * 0.36], [long * 0.55, wide * 0.52]], color);
      q.line([[long * 0.62, -wide * 0.36], [long * 0.86, -wide * 0.12], [long * 0.86, wide * 0.12]], soften(color, look.white, 0.45), 0.035);
    });
  };
  const light = soften(look.yellow, look.white, 0.2);
  petal(-2.1, 0.96, 1.05, look.violet);
  petal(-1.04, 0.96, 1.05, look.violet);
  petal(Math.PI - 0.12, 0.92, 0.9, light);
  petal(0.12, 0.92, 0.9, light);
  petal(Math.PI / 2, 0.94, 1.15, light);
  const mark = lerpColor(look.violet, look.ink, 0.6);
  for (const a of [Math.PI - 0.12, 0.12, Math.PI / 2]) for (const k of [-0.3, 0, 0.3]) p.line([spoke(a + k, 0.12), spoke(a + k * 1.1, 0.5)], mark, 0.055);
  p.disc(0, 0, 0.13, look.orange, p.edge);
};
const daisy = (which: 'blue' | 'pink'): Filling => (p, look) => {
  const n = which === 'blue' ? 5 : 11;
  const color = look[which];
  for (let i = 0; i < n; i++) p.in(0, 0, 1, 1, (i / n) * TAU - 1.57, (q) => {
    const wide = n === 5 ? 0.5 : 0.25;
    q.form(n === 5 ? [[0.1, 0, 1], [0.5, -wide / 2], [0.98, 0, 1], [0.5, wide / 2]] : [[0.1, 0, 1], [0.7, -wide / 2], [0.96, 0], [0.7, wide / 2]], i % 2 && n > 5 ? soften(color, look.white, 0.3) : soften(color, look.white, 0.12));
    q.line([[0.3, 0], [0.78, 0]], soften(color, look.white, 0.62), 0.035);
  });
  p.disc(0, 0, 0.26, n === 5 ? look.ink : look.yellow, p.edge);
  for (let i = 0; i < 5; i++) p.disc(...spoke((i / 5) * TAU, 0.13), 0.05, n === 5 ? look.white : look.orange);
};
const currants: Filling = (p, look) => {
  p.tube([[0.2, -0.96], [0.04, -0.3], [-0.08, 0.8]], look.green, 0.065);
  for (const [x, y, s] of [[-0.36, -0.42, 0.25], [0.4, -0.34, 0.26], [-0.4, 0.1, 0.27], [0.34, 0.18, 0.27], [-0.26, 0.6, 0.24], [0.16, 0.66, 0.22]]) {
    p.disc(x, y, s, look.red, p.edge);
    p.disc(x + s * 0.2, y + s * 0.2, s * 0.5, soften(look.red, look.orange, 0.5));
    p.disc(x - s * 0.34, y - s * 0.36, s * 0.22, look.white);
    p.disc(x, y + s * 0.82, s * 0.15, look.ink);
  }
};
const melon: Filling = (p, look) => {
  p.form([[-0.94, -0.42, 1], [0.94, -0.42, 1], [0.76, 0.18], [0.36, 0.62], [0, 0.76], [-0.36, 0.62], [-0.76, 0.18]], look.green);
  p.fill([[-0.84, -0.42, 1], [0.84, -0.42, 1], [0.66, 0.12], [0.32, 0.5], [0, 0.62], [-0.32, 0.5], [-0.66, 0.12]], soften(look.green, look.white, 0.8));
  p.fill([[-0.74, -0.42, 1], [0.74, -0.42, 1], [0.58, 0.06], [0.28, 0.4], [0, 0.5], [-0.28, 0.4], [-0.58, 0.06]], look.red);
  for (const [x, y] of [[-0.42, -0.18], [-0.14, -0.2], [0.14, -0.2], [0.42, -0.18], [-0.26, 0.08], [0.02, 0.1], [0.28, 0.08], [0, 0.3]]) p.oval(x, y, 0.04, 0.07, 0, look.ink);
};
/** The small fish did not expect this. */
const fish: Filling = (p, look) => {
  const body: Pt[] = [[-0.92, 0.02], [-0.62, -0.42], [-0.05, -0.5], [0.42, -0.18], [0.5, 0], [0.42, 0.2], [-0.05, 0.5], [-0.62, 0.44]];
  p.form([[0.4, 0, 1], [0.78, -0.46], [0.98, -0.42], [0.82, 0], [0.98, 0.42], [0.78, 0.46]], look.yellow);
  p.form([[-0.4, -0.44, 1], [-0.16, -0.84], [0.2, -0.66], [0.18, -0.36, 1]], look.yellow);
  p.form(body, look.orange);
  p.clip(body, () => {
    p.oval(-0.2, 0.52, 0.8, 0.24, 0, soften(look.orange, look.white, 0.5));
    const scale = lerpColor(look.orange, look.ink, 0.3);
    if (p.fine < 0.05) for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) p.ring(-0.24 + i * 0.19, -0.34 + j * 0.2 + (i & 1) * 0.1, 0.1, scale, 0.026, -1.4, 1.4);
    p.line([[-0.3, -0.5], [-0.22, 0], [-0.32, 0.5]], scale, 0.045);
  });
  p.form([[-0.16, 0.12, 1], [0.12, 0.02], [0.18, 0.28], [-0.02, 0.32]], look.yellow);
  p.disc(-0.52, -0.14, 0.2, look.white, p.edge);
  p.disc(-0.55, -0.13, 0.085, look.ink);
  p.line([[-0.68, -0.42], [-0.54, -0.49], [-0.4, -0.44]], look.ink, 0.055);
  p.oval(-0.8, 0.18, 0.09, 0.115, 0.1, look.ink);
  for (const [x, y, s] of [[-0.98, -0.32, 0.09], [-0.86, -0.62, 0.065], [-1.0, -0.86, 0.1]]) p.ring(x, y, s, look.white, 0.035);
};

const FILLINGS: Filling[] = [
  strawberry, citrus('yellow'), blueberries, daisy('pink'), cherries, citrus('orange'), mint, berryCluster('red'), kiwi, pansy, citrus('green'), currants, fish, berryCluster('violet'), melon, daisy('blue'), citrus('pink'),
];
/** Loose bits that fit between and inside: a berry, a petal, a small leaf. */
function drawBit(p: Pen, look: Look, r: readonly number[]) {
  const kind = Math.floor(r[0] * 4);
  if (kind === 0) leaf(p, -0.9, 0, 0, 1.8, 0.95, look.green, look);
  else if (kind === 1) {
    p.disc(0, 0, 0.8, look.blue, p.edge);
    p.fill(starOf(5, 0.55, 0.32), lerpColor(look.blue, look.ink, 0.6));
    p.oval(-0.36, -0.36, 0.2, 0.12, -0.7, soften(look.blue, look.white, 0.7));
  } else if (kind === 2) {
    p.disc(0, 0, 0.75, look.red, p.edge);
    p.oval(-0.26, -0.28, 0.24, 0.15, -0.7, soften(look.red, look.white, 0.8));
  } else p.form([[-0.9, 0, 1], [-0.1, -0.5], [0.8, -0.3], [0.9, 0.1], [0, 0.5]], soften(pick([look.pink, look.yellow, look.violet], r[1]), look.white, 0.25));
}

const [SIN, COS] = [Math.sin(0.68), Math.cos(0.68)];
const PITCH = 0.47;
const ROW = 0.375;

// scheme-mode: semantic — table from the background, ice from the coolest colour, fruit from the matching hues
export const fruitInIceCubes: PatternGenerator = {
  name: 'fruit-in-ice-cubes',
  displayName: 'Fruit in Ice Cubes',
  description:
    'Clear ice cubes stacked on a wet table with strawberries, citrus slices, blueberries, mint, pansies and one surprised little fish frozen inside. The fruit bends at every face, with frosty bubbles, cracks, drops and melting puddles. Summer drink, frozen, fresh.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cubeSize = getParam(options, paramDefs, 'cubeSize');
    const fillings = getParam(options, paramDefs, 'fillings');
    const melted = getParam(options, paramDefs, 'melted');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // ── Colours ──
    const { night, pale, ink, hue } = readTones(bg, fgColors);
    const white = lerpColor(pale, '#ffffff', 0.8);
    const cool = hue(208, 0.34);
    const green = hue(125, 0.3, [cool]);
    const red = hue(4, 0.1);
    const look: Look = {
      ink,
      white,
      cool,
      red,
      orange: hue(28, 0.45, [red]),
      yellow: hue(48, 0.62, [red]),
      green,
      blue: hue(235, 0.05, [green]),
      violet: hue(285, 0.2, [green]),
      pink: hue(340, 0.5, [red]),
    };
    const ice = lerpColor(cool, white, contrastRatio(cool, white) > 3.4 ? 0.72 : 0.58);
    const deep = lerpColor(cool, ink, 0.3);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, 1 / unit, lerpColor(ink, cool, 0.24), 0.0013);
    const [shiftX, shiftY, fillRoll] = rolls(place(0), 3);
    const pitch = PITCH * cubeSize;
    const row = ROW * cubeSize;

    const drops = (x: number, y: number, size: number) => {
      pen.oval(x + size * 0.12, y + size * 0.16, size, size * 0.9, 0, withAlpha(deep, 0.5));
      pen.oval(x, y, size, size * 0.86, 0, lerpColor(ice, cool, 0.2));
      pen.oval(x - size * 0.3, y - size * 0.32, size * 0.32, size * 0.24, -0.5, white);
    };
    const puddle = (x: number, y: number, rx: number, ry: number, r: readonly number[]) => {
      const points = Array.from({ length: 11 }, (_, i): Pt => {
        const k = 0.8 + 0.34 * r[i % r.length];
        return [x + Math.cos((i / 11) * TAU) * rx * k, y + Math.sin((i / 11) * TAU) * ry * k];
      });
      const at = (k: number): Pt[] => points.map(([a, b]) => [mix(x, a, k), mix(y, b, k)]);
      pen.fill(points.map(([a, b]): Pt => [a + 0.004, b + 0.007]), withAlpha(deep, 0.4));
      pen.fill(points, lerpColor(bg, cool, night ? 0.34 : 0.2));
      pen.fill(at(0.84), lerpColor(bg, cool, night ? 0.26 : 0.13));
      pen.line(at(0.93).slice(5, 9), withAlpha(white, 0.85), 0.0045);
      pen.line(at(0.8).slice(1, 4), withAlpha(white, 0.7), 0.004);
    };

    const drawCube = (x: number, ground: number, col: number, line: number, level: number) => {
      const r = rolls(place(1, col, line, level), 30);
      const h = 0.142 * cubeSize * mix(0.92, 1.08, r[0]);
      const melt = clamp(melted * mix(0.6, 1.3, r[1]));
      const tall = 2 * h * COS * mix(1, 0.78, melt);
      const front = Math.PI / 2 + (r[2] - 0.5) * 1.1;
      const corner = (k: number, up: number): Pt => [x + Math.cos(front + (k * Math.PI) / 2) * h * Math.SQRT2, ground + Math.sin(front + (k * Math.PI) / 2) * h * Math.SQRT2 * SIN - up, 1];
      const [f, l, b, rt] = [0, 1, 2, 3].map((k) => corner(k, 0));
      const [tf, tl, tb, tr] = [0, 1, 2, 3].map((k) => corner(k, tall));
      const round = h * mix(0.16, 0.62, melt);
      const hull = rounded([tl, tb, tr, rt, f, l], round);
      const main = wrapIndex(col * 5 + line * 7 + level * 3 + Math.floor(fillRoll * FILLINGS.length), FILLINGS.length);
      const fruit = [look.red, look.yellow, look.blue, look.pink, look.red, look.orange, look.green, look.red, look.green, look.violet, look.green, look.red, look.orange, look.violet, look.red, look.blue, look.pink][main];

      // Ground: water, a shadow and the light that comes out of the ice with some colour of the fruit
      if (level === 0) {
        if (melt > 0.2) puddle(x + h * 0.1, ground + h * 0.3, h * mix(1.3, 1.95, melt), h * mix(0.85, 1.35, melt), r.slice(3, 14));
        const cast = (dx: number, dy: number, k: number) => rounded(inset([l, f, rt, b], k).map(([a, c]): Pt => [a + dx * h, c + dy * h]), round);
        pen.fill(cast(0.42, 0.24, 1.02), withAlpha(night ? ink : deep, 0.34));
        pen.fill(cast(0.5, 0.3, 0.68), withAlpha(lerpColor(fruit, white, 0.45), 0.75));
        pen.fill(cast(0.56, 0.36, 0.32), withAlpha(white, 0.8));
      } else pen.fill(rounded(inset([l, f, rt, b], 1).map(([a, c]): Pt => [a + 0.05 * h, c + 0.1 * h]), round), withAlpha(deep, 0.35));

      pen.line(hull, lerpColor(deep, ink, 0.2), pen.rim * 2.4, true);
      pen.fill(hull, withAlpha(lerpColor(ice, white, 0.35), 0.93));
      const mid: [number, number] = [x, ground - tall * 0.5];
      const faces = [
        { points: [tl, tb, tr, tf], tint: lerpColor(ice, white, 0.55), move: [0.02, -0.2, 1.02, 0.84, 0.1] },
        { points: [tl, tf, f, l], tint: ice, move: [-0.13, 0.08, 0.96, 1.02, -0.09] },
        { points: [tf, tr, rt, f], tint: lerpColor(ice, cool, 0.2), move: [0.15, 0.13, 1.08, 1.0, 0.07] },
      ].map((face) => ({ ...face, points: rounded(inset(face.points, 0.93), round * 0.8) }));

      const detail = h > pen.fine * 26;
      const plain = h < pen.fine * 21;
      const contents = (move: readonly number[]) => {
        const size = h * mix(0.66, 0.9, clamp(fillings * 1.1));
        pen.in(mid[0] + move[0] * h, mid[1] + move[1] * h, size * move[2], size * move[3], move[4] + (r[14] - 0.5) * 0.9, (p) => {
          // Small pieces around the large one
          const extra = Math.floor(fillings * 5.2 * mix(0.5, 1, r[15]));
          for (let i = 0; i < extra; i++) {
            const [ex, ey] = spoke(0.7 + i * 2.4 + r[16] * 3, 1.12);
            p.in(ex, ey, 0.25, 0.25, r[17] * 6 + i * 2, (q) => drawBit(q, look, [r[(18 + i) % 30], r[(22 + i) % 30]]));
          }
          FILLINGS[main](p, look, r.slice(20));
        });
      };
      if (plain) {
        for (const { points, tint } of faces) pen.fill(points, tint);
        contents([0, 0, 1, 0.95, 0]);
      } else pen.clip(hull, () => {
        for (const { points, tint, move } of faces) {
          pen.fill(points, tint);
          pen.clip(points, () => {
            // The far edges and the milky core
            for (const to of [l, tb, rt]) pen.line([[b[0], b[1]], [to[0], to[1]]], withAlpha(white, 0.55), h * 0.05);
            const glow = ctx.createRadialGradient(mid[0], mid[1], h * 0.1, mid[0], mid[1], h * 1.1);
            glow.addColorStop(0, withAlpha(white, 0.85));
            glow.addColorStop(1, withAlpha(white, 0));
            ctx.fillStyle = glow;
            ctx.fillRect(x - h * 2, ground - h * 4, h * 4, h * 6);
            contents(move);
            pen.fill(points, withAlpha(tint, 0.1));
          });
        }
        // Fine bubbles run outwards from the core
        if (detail) {
          const lines = 15;
          for (let i = 0; i < lines; i++) {
            const a = (i / lines) * TAU + r[4];
            const from = h * mix(0.62, 0.86, r[(i * 3) % 30]);
            const [dx, dy] = spoke(a, 1);
            for (let k = 0; k < 4; k++) pen.oval(mid[0] + dx * (from + k * h * 0.12), mid[1] + dy * (from + k * h * 0.12) * 0.95, h * 0.034 * (1 - k * 0.17), h * 0.018, a, withAlpha(white, 0.9));
          }
        }
        // A white cloud in front of the filling
        for (const [dx, dy, s] of [[-0.35, 0.42, 0.34], [-0.12, 0.52, 0.28], [0.42, -0.36, 0.24]]) pen.oval(mid[0] + dx * h, mid[1] + dy * h, s * h, s * h * 0.6, 0.3, withAlpha(white, 0.32));
        // Cracks
        if (detail && r[5] < 0.6) {
          const side = r[6] < 0.5 ? -1 : 1;
          const start: [number, number] = [mid[0] + side * h * 1.1, mid[1] + h * (r[7] - 0.2)];
          const crack: Pt[] = [[...start, 1], [start[0] - side * h * 0.26, start[1] - h * 0.16, 1], [start[0] - side * h * 0.36, start[1] + h * 0.1, 1], [start[0] - side * h * 0.72, start[1] - h * 0.06, 1]];
          pen.fill([...crack.slice(0, 3), [start[0] - side * h * 0.1, start[1] + h * 0.2, 1]], withAlpha(white, 0.5));
          pen.line(crack, withAlpha(deep, 0.6), h * 0.03);
          pen.line(crack.map(([a, c]): Pt => [a, c - h * 0.025, 1]), white, h * 0.028);
        }
      });
      // Shine: the near edges, a window on top and a long glare at the left
      const edge = (from: Pt, to: Pt) => {
        const on = (t: number): Pt => [mix(from[0], to[0], t), mix(from[1], to[1], t)];
        if (!plain) pen.line([on(0.1), on(0.92)], withAlpha(white, 0.4), h * 0.1);
        pen.line([on(0.1), on(0.6)], white, h * 0.042);
        pen.line([on(0.7), on(0.88)], white, h * 0.036);
      };
      edge(tf, tl);
      edge(tf, tr);
      edge(tf, f);
      if (!plain) {
        const on = (u: number, v: number): Pt => [mix(mix(tl[0], tf[0], u), mix(l[0], f[0], u), v), mix(mix(tl[1], tf[1], u), mix(l[1], f[1], u), v), 1];
        pen.fill([on(0.1, 0.16), on(0.2, 0.16), on(0.2, 0.66), on(0.1, 0.72)], withAlpha(white, 0.8));
        pen.fill([on(0.25, 0.16), on(0.29, 0.16), on(0.29, 0.5), on(0.25, 0.53)], withAlpha(white, 0.65));
        const top = (u: number, v: number): Pt => [mix(mix(tb[0], tl[0], u), mix(tr[0], tf[0], u), v), mix(mix(tb[1], tl[1], u), mix(tr[1], tf[1], u), v), 1];
        pen.fill([top(0.14, 0.12), top(0.4, 0.12), top(0.34, 0.24), top(0.14, 0.24)], withAlpha(white, 0.85));
        // Drops run down and gather at the foot
        const count = Math.round(melt * 6);
        for (let i = 0; i < count; i++) {
          const right = r[8 + i] < 0.5;
          const [u, v] = [0.15 + 0.7 * r[14 + i], 0.3 + 0.62 * r[20 + i]];
          const [p0, p1, p2, p3] = right ? [tf, tr, f, rt] : [tl, tf, l, f];
          drops(mix(mix(p0[0], p1[0], u), mix(p2[0], p3[0], u), v), mix(mix(p0[1], p1[1], u), mix(p2[1], p3[1], u), v), h * mix(0.05, 0.1, r[i + 3]));
        }
      }
      return tall;
    };

    // ── The table ──
    const reach = 0.5;
    const first = Math.floor((-halfY - reach) / row);
    const lines: { y: number; cols: number[]; line: number; offset: number }[] = [];
    for (let line = first; line * row < halfY + reach + 0.4; line++) {
      const offset = (shiftX + (line & 1) * 0.5) * pitch;
      const from = Math.floor((-halfX - reach - offset) / pitch);
      const cols: number[] = [];
      for (let col = from; col * pitch + offset < halfX + reach; col++) cols.push(col);
      lines.push({ y: (line + shiftY) * row, cols, line, offset });
    }
    const spot = (col: number, line: number, offset: number, y: number) => {
      const [jx, jy, use] = rolls(place(2, col, line), 3);
      return { x: col * pitch + offset + (jx - 0.5) * 0.1 * cubeSize, y: y + (jy - 0.5) * 0.09 * cubeSize, use };
    };
    // Spilled drops, chips and fruit lie between the cubes
    for (const { y, cols, line, offset } of lines) {
      for (const col of cols) {
        const { x, y: ground, use } = spot(col, line, offset, y);
        const r = rolls(place(3, col, line), 24);
        if (use < 0.14) {
          puddle(x, ground - 0.04, 0.17, 0.11, r);
          for (let i = 0; i < 5; i++) {
            const [dx, dy] = spoke(i * 1.26 + r[1] * 6, 0.05 + 0.075 * r[i + 2]);
            const size = i === 0 ? 0.07 : 0.03;
            const at: [number, number] = i === 0 ? [x, ground - 0.05] : [x + dx * 1.5, ground - 0.04 + dy];
            pen.oval(at[0] + size * 0.24, at[1] + size * 0.3, size * 1.05, size * 0.9, 0, withAlpha(ink, 0.26));
            if (i === 0) pen.in(at[0], at[1], size, size, r[7] * 6, (p) => FILLINGS[Math.floor(r[8] * FILLINGS.length) === 12 ? 1 : Math.floor(r[8] * FILLINGS.length)](p, look, r.slice(9)));
            else pen.in(at[0], at[1], size, size, r[i + 9] * 6, (p) => drawBit(p, look, [r[i + 13], r[i + 17]]));
          }
        }
        for (let i = 0; i < 5; i++) {
          const [dx, dy, s] = [r[i], r[i + 5], r[i + 10]];
          const size = mix(0.004, 0.011, s * s);
          if (size > pen.fine) drops(x + (dx - 0.5) * pitch, ground + (dy - 0.6) * row, size);
        }
        // Chips of ice
        if (r[20] < 0.5) {
          const [cx, cy, s] = [x + pitch * 0.5 + (r[21] - 0.5) * 0.05, ground + row * 0.08, 0.026];
          const chip: Pt[] = [[cx - s, cy, 1], [cx - s * 0.2, cy - s * 0.9, 1], [cx + s, cy - s * 0.4, 1], [cx + s * 0.8, cy + s * 0.5, 1], [cx - s * 0.3, cy + s * 0.7, 1]];
          pen.fill(chip.map(([a, b]): Pt => [a + 0.009, b + 0.009, 1]), withAlpha(ink, 0.24));
          pen.form(chip, ice);
          pen.fill([chip[0], chip[1], [cx, cy + s * 0.1, 1]], white);
          pen.fill([[cx, cy + s * 0.1, 1], chip[3], chip[4]], lerpColor(ice, cool, 0.35));
        }
      }
    }
    for (const { y, cols, line, offset } of lines) {
      for (const col of cols) {
        const { x, y: ground, use } = spot(col, line, offset, y);
        if (use < 0.14) continue;
        const tall = drawCube(x, ground, col, line, 0);
        if (use > 0.8) drawCube(x + (use - 0.9) * 0.2, ground - tall, col, line, 1);
      }
    }
    ctx.restore();
  },
};
