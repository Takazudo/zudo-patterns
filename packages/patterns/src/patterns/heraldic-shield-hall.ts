import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shieldSize', label: 'Shield Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'charges', label: 'Charges (figures on the shields)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'crests', label: 'Helmets and Crests', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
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

// ── Charges ──
// Each fills a unit square around 0, 0 with one colour; `d` is the colour below it, used for the details.

type Charge = (p: Pen, c: string, d: string) => void;

const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1]];
const mirror = (points: readonly Pt[]): Pt[] => points.map(([x, y, c]) => [-x, y, c]);
const both = (p: Pen, points: readonly Pt[], color: string) => {
  p.fill(points, color);
  p.fill(mirror(points), color);
};
const starOf = (n: number, inner: number, r = 0.5): Pt[] =>
  Array.from({ length: n * 2 }, (_, i): Pt => {
    const [a, d] = [(i / (n * 2)) * TAU - Math.PI / 2, i % 2 ? r * inner : r];
    return [Math.cos(a) * d, Math.sin(a) * d, 1];
  });

const CHARGES: Record<string, Charge> = {
  lion(p, c, d) {
    const paw = (points: readonly Pt[]) => {
      p.fill(ribbon(points, [0.15, 0.11, 0.08, 0.1], 4), c);
      const [x, y] = points[points.length - 1];
      for (const a of [-0.7, 0, 0.7]) p.line([[x, y], [x + Math.cos(a - 0.5) * 0.09, y + Math.sin(a - 0.5) * 0.09]], c, 0.045);
    };
    p.line([[-0.14, 0.2], [-0.34, 0.14], [-0.28, -0.08], [-0.42, -0.24]], c, 0.055);
    p.fill([[-0.46, -0.16, 1], [-0.52, -0.34], [-0.34, -0.5, 1], [-0.32, -0.3], [-0.38, -0.18]], c);
    paw([[0.06, -0.14], [0.24, -0.14], [0.3, -0.26], [0.36, -0.32]]);
    paw([[0.04, -0.02], [0.22, 0.04], [0.32, -0.02], [0.4, -0.04]]);
    paw([[-0.06, 0.2], [0.12, 0.22], [0.12, 0.38], [0.24, 0.4]]);
    paw([[-0.08, 0.2], [-0.02, 0.36], [-0.14, 0.45], [-0.04, 0.48]]);
    p.fill([[-0.1, -0.24], [0.12, -0.24], [0.13, -0.02], [0.02, 0.12], [0.08, 0.3], [-0.12, 0.32], [-0.18, 0.12], [-0.08, -0.04]], c);
    p.in(0.03, -0.3, 0.42, 0.42, 0.2, (m) => m.fill(starOf(9, 0.72), c));
    p.fill([[0.06, -0.42, 1], [0.22, -0.4], [0.32, -0.32], [0.24, -0.28, 1], [0.3, -0.22], [0.14, -0.18]], c);
    p.disc(0.13, -0.33, 0.026, d);
    p.line([[-0.08, -0.22], [-0.02, -0.14], [0.06, -0.12]], d, 0.03);
    p.line([[-0.1, 0.18], [0.0, 0.2], [0.03, 0.28]], d, 0.025);
  },
  snail(p, c, d) {
    p.fill([[-0.46, 0.36, 1], [-0.2, 0.18], [0.12, 0.2], [0.24, 0.02], [0.28, -0.14], [0.42, -0.18], [0.5, -0.06], [0.44, 0.18], [0.34, 0.36, 1]], c);
    for (const x of [0.32, 0.45]) {
      p.line([[x, -0.12], [x + 0.03, -0.34]], c, 0.035);
      p.disc(x + 0.03, -0.36, 0.045, c);
    }
    p.disc(-0.1, -0.06, 0.34, d);
    p.disc(-0.1, -0.06, 0.31, c);
    p.line(Array.from({ length: 20 }, (_, i): Pt => [-0.1 + Math.cos(i * 0.62 + 0.8) * (0.23 - i * 0.0115), -0.06 + Math.sin(i * 0.62 + 0.8) * (0.23 - i * 0.0115)]), d, 0.045);
    p.disc(0.42, -0.02, 0.022, d);
  },
  bee(p, c, d) {
    both(p, [[0.06, -0.12, 1], [0.34, -0.38], [0.5, -0.26], [0.36, -0.02], [0.08, 0.0, 1]], c);
    both(p, [[0.06, 0.02, 1], [0.34, 0.04], [0.36, 0.18], [0.2, 0.22], [0.06, 0.1, 1]], c);
    p.fill([[0, -0.24], [0.17, -0.1], [0.19, 0.16], [0, 0.48, 1], [-0.19, 0.16], [-0.17, -0.1]], d);
    p.fill([[0, -0.2], [0.13, -0.08], [0.15, 0.16], [0, 0.44, 1], [-0.15, 0.16], [-0.13, -0.08]], c);
    p.disc(0, -0.3, 0.12, c);
    for (const y of [0.02, 0.15, 0.27]) p.line([[-0.13, y], [0, y + 0.03], [0.13, y]], d, 0.055);
    for (const s of [-1, 1]) p.line([[s * 0.04, -0.38], [s * 0.1, -0.48]], c, 0.03);
  },
  tower(p, c, d) {
    p.fill([[-0.3, 0.48, 1], [-0.22, 0.36, 1], [-0.22, -0.18, 1], [-0.32, -0.26, 1], [-0.32, -0.48, 1], [-0.19, -0.48, 1], [-0.19, -0.38, 1], [-0.07, -0.38, 1], [-0.07, -0.48, 1], [0.07, -0.48, 1], [0.07, -0.38, 1], [0.19, -0.38, 1], [0.19, -0.48, 1], [0.32, -0.48, 1], [0.32, -0.26, 1], [0.22, -0.18, 1], [0.22, 0.36, 1], [0.3, 0.48, 1]], c);
    p.fill([[-0.1, 0.48, 1], [-0.1, 0.24], [0, 0.14], [0.1, 0.24], [0.1, 0.48, 1]], d);
    for (const x of [-0.11, 0.11]) p.fill(box(x - 0.035, -0.1, x + 0.035, 0.05), d);
    p.line([[-0.24, -0.22], [0.24, -0.22]], d, 0.03);
  },
  teapot(p, c, d) {
    p.line([[-0.2, -0.04], [-0.42, -0.1], [-0.46, 0.1], [-0.36, 0.24], [-0.2, 0.26]], c, 0.075);
    p.fill([[0.2, 0.22, 1], [0.34, 0.08], [0.36, -0.12], [0.5, -0.24, 1], [0.44, -0.04], [0.42, 0.2], [0.22, 0.36, 1]], c);
    p.fill([[-0.2, -0.12, 1], [0.2, -0.12, 1], [0.32, 0.1], [0.26, 0.34], [0.14, 0.42, 1], [-0.14, 0.42, 1], [-0.26, 0.34], [-0.32, 0.1]], c);
    p.fill([[-0.21, -0.17, 1], [-0.12, -0.28], [0, -0.31], [0.12, -0.28], [0.21, -0.17, 1]], c);
    p.disc(0, -0.36, 0.065, c);
    p.line([[-0.24, 0.06], [0, 0.1], [0.24, 0.06]], d, 0.03);
    p.in(0, 0.23, 0.17, 0.17, 0, (s) => s.fill(starOf(5, 0.45), d));
  },
  star(p, c, d) {
    p.fill(starOf(5, 0.42, 0.54), c);
    p.disc(0, 0, 0.09, d);
  },
  moon(p, c, d) {
    // The man in the moon with his nightcap on
    p.fill([[0.02, -0.4, 1], [-0.3, -0.24], [-0.38, 0.08], [-0.2, 0.38], [0.14, 0.48, 1], [0.06, 0.34], [0.02, 0.24], [0.08, 0.16], [0.2, 0.06, 1], [0.05, -0.02], [0.0, -0.14], [0.06, -0.26]], c);
    p.fill([[-0.34, -0.2, 1], [-0.2, -0.46], [0.1, -0.54], [0.36, -0.36], [0.4, -0.14, 1], [0.24, -0.26], [0.1, -0.24, 1]], c);
    p.line([[-0.32, -0.18], [-0.1, -0.24], [0.08, -0.22]], d, 0.04);
    p.disc(0.4, -0.1, 0.07, c);
    p.line([[-0.1, -0.02], [-0.05, 0.02], [0.0, -0.01]], d, 0.03);
    p.line([[-0.08, 0.26], [0.0, 0.25]], d, 0.03);
  },
  fish(p, c, d) {
    p.fill([[0.5, 0.0], [0.32, -0.18], [0.02, -0.24], [-0.24, -0.06, 1], [-0.5, -0.24, 1], [-0.4, 0.0], [-0.5, 0.24, 1], [-0.24, 0.06, 1], [0.02, 0.24], [0.32, 0.18]], c);
    p.fill([[0.12, -0.2, 1], [-0.04, -0.38, 1], [-0.16, -0.12, 1]], c);
    p.line([[0.22, -0.17], [0.15, 0], [0.22, 0.17]], d, 0.035);
    p.disc(0.34, -0.05, 0.04, d);
    for (const [x, y] of [[0.02, -0.1], [0.02, 0.1], [-0.1, 0]] as const) p.line([[x + 0.04, y - 0.07], [x - 0.03, y], [x + 0.04, y + 0.07]], d, 0.03);
  },
  owl(p, c, d) {
    p.fill([[-0.3, -0.48, 1], [-0.12, -0.38], [0.12, -0.38], [0.3, -0.48, 1], [0.32, -0.2], [0.34, 0.12], [0.18, 0.4], [-0.18, 0.4], [-0.34, 0.12], [-0.32, -0.2]], c);
    for (const s of [-1, 1]) {
      p.disc(s * 0.14, -0.2, 0.125, d);
      p.disc(s * 0.14, -0.2, 0.055, c);
      p.line([[s * 0.24, 0.0], [s * 0.22, 0.18], [s * 0.1, 0.34]], d, 0.035);
      p.line([[s * 0.12, 0.4], [s * 0.12, 0.49]], c, 0.07);
    }
    p.fill([[-0.05, -0.14, 1], [0.05, -0.14, 1], [0, -0.02, 1]], c);
    for (const [x, y] of [[-0.07, 0.1], [0.07, 0.1], [0, 0.21]] as const) p.line([[x - 0.05, y - 0.03], [x, y + 0.03], [x + 0.05, y - 0.03]], d, 0.03);
  },
  key(p, c, d) {
    for (const [x, y] of [[0, -0.36], [-0.15, -0.22], [0.15, -0.22]] as const) p.disc(x, y, 0.135, c);
    for (const [x, y] of [[0, -0.36], [-0.15, -0.22], [0.15, -0.22]] as const) p.disc(x, y, 0.06, d);
    p.fill(box(-0.05, -0.16, 0.05, 0.48), c);
    p.fill([[0.05, 0.16, 1], [0.27, 0.16, 1], [0.27, 0.46, 1], [0.17, 0.46, 1], [0.17, 0.36, 1], [0.12, 0.36, 1], [0.12, 0.46, 1], [0.05, 0.46, 1]], c);
    p.fill(box(-0.1, -0.08, 0.1, -0.02), c);
  },
  crown(p, c, d) {
    p.fill([[-0.4, 0.34, 1], [-0.46, -0.16, 1], [-0.24, 0.06, 1], [-0.16, -0.26, 1], [0, 0.0, 1], [0.16, -0.26, 1], [0.24, 0.06, 1], [0.46, -0.16, 1], [0.4, 0.34, 1]], c);
    for (const [x, y] of [[-0.46, -0.2], [-0.16, -0.3], [0.16, -0.3], [0.46, -0.2]] as const) p.disc(x, y, 0.06, c);
    p.line([[-0.36, 0.17], [0, 0.2], [0.36, 0.17]], d, 0.03);
    for (const x of [-0.22, 0, 0.22]) p.disc(x, 0.265, 0.035, d);
  },
  rose(p, c, d) {
    const petals = (r: number, size: number, turn: number, color: string) => {
      for (let i = 0; i < 5; i++) p.disc(Math.cos((i / 5) * TAU + turn) * r, Math.sin((i / 5) * TAU + turn) * r, size, color);
    };
    p.fill(starOf(5, 0.4, 0.52).map(([x, y]): Pt => [-x, -y, 1]), c);
    petals(0.24, 0.2, -Math.PI / 2, d);
    petals(0.24, 0.178, -Math.PI / 2, c);
    petals(0.13, 0.11, Math.PI / 2, d);
    petals(0.13, 0.085, Math.PI / 2, c);
    p.disc(0, 0, 0.075, d);
  },
  rooster(p, c, d) {
    for (const [a, long] of [[-2.7, 0.44], [-2.35, 0.52], [-2.0, 0.5], [-1.7, 0.4]] as const) p.in(-0.14, 0.02, 1, 1, a + Math.PI / 2, (f) => f.fill([[-0.05, 0, 1], [-0.12, -long * 0.6], [0.02, -long, 1], [0.05, -long * 0.5], [0.05, 0, 1]], c));
    p.fill([[-0.24, -0.02], [0.02, 0.0], [0.12, -0.2], [0.16, -0.36], [0.28, -0.4], [0.44, -0.28, 1], [0.33, -0.22], [0.36, -0.08], [0.28, 0.16], [0.06, 0.28], [-0.16, 0.22]], c);
    for (const [x, y] of [[0.14, -0.42], [0.22, -0.46], [0.3, -0.42]] as const) p.disc(x, y, 0.05, c);
    p.fill([[0.3, -0.22], [0.38, -0.12], [0.3, -0.08]], c);
    p.line([[-0.02, 0.24], [0.02, 0.44], [0.12, 0.46]], c, 0.045);
    p.line([[0.12, 0.24], [0.18, 0.4], [0.3, 0.42]], c, 0.045);
    p.line([[-0.08, 0.06], [0.04, 0.16], [0.16, 0.08]], d, 0.035);
    p.disc(0.27, -0.3, 0.028, d);
  },
  hedgehog(p, c, d) {
    const spikes: Pt[] = [];
    for (let i = 0; i <= 18; i++) {
      const a = Math.PI + (i / 18) * Math.PI * 0.86;
      const r = i % 2 ? 0.3 : 0.44;
      spikes.push([-0.06 + Math.cos(a) * r, 0.22 + Math.sin(a) * r * 1.1, 1]);
    }
    p.fill([[-0.36, 0.3, 1], ...spikes, [0.38, 0.0], [0.52, 0.16, 1], [0.36, 0.3], [0.1, 0.32]], c);
    for (const [x, y] of [[-0.24, 0.02], [-0.06, -0.08], [0.1, 0.0], [-0.14, 0.16], [0.04, 0.16]] as const) p.line([[x, y + 0.05], [x, y - 0.06]], d, 0.03);
    p.disc(0.33, 0.1, 0.028, d);
    for (const x of [-0.22, 0.02, 0.24]) p.fill([[x - 0.06, 0.28, 1], [x + 0.05, 0.28, 1], [x + 0.08, 0.4], [x - 0.04, 0.4]], c);
  },
  frog(p, c, d) {
    both(p, [[0.12, 0.1], [0.36, -0.04], [0.46, 0.16], [0.34, 0.3], [0.48, 0.42, 1], [0.2, 0.42, 1], [0.24, 0.26], [0.1, 0.3]], c);
    p.fill([[0, -0.28], [0.26, -0.24], [0.32, -0.08], [0.18, 0.08], [0.2, 0.3], [0, 0.38], [-0.2, 0.3], [-0.18, 0.08], [-0.32, -0.08], [-0.26, -0.24]], c);
    for (const s of [-1, 1]) {
      p.disc(s * 0.17, -0.29, 0.11, c);
      p.disc(s * 0.17, -0.3, 0.05, d);
      p.line([[s * 0.1, 0.24], [s * 0.12, 0.42]], c, 0.07);
    }
    p.line([[-0.22, -0.09], [0, -0.02], [0.22, -0.09]], d, 0.035);
    for (const [x, y] of [[-0.06, 0.12], [0.08, 0.18], [0.0, 0.27]] as const) p.disc(x, y, 0.028, d);
  },
  boot(p, c, d) {
    p.fill([[-0.24, -0.46, 1], [0.14, -0.46, 1], [0.1, -0.1], [0.14, 0.08], [0.34, 0.16], [0.48, 0.24], [0.44, 0.4, 1], [0.06, 0.4, 1], [-0.02, 0.33, 1], [-0.06, 0.46, 1], [-0.24, 0.46, 1], [-0.24, 0.1], [-0.18, -0.12]], c);
    p.line([[-0.2, -0.32], [0.1, -0.32]], d, 0.045);
    p.line([[-0.18, 0.34], [0.0, 0.29], [0.42, 0.33]], d, 0.03);
    for (const y of [-0.16, -0.04, 0.07]) p.line([[-0.02, y], [0.09, y - 0.03]], d, 0.03);
  },
  carrot(p, c, d) {
    for (const a of [-0.5, 0, 0.5]) p.in(0, -0.18, 1, 1, a, (f) => f.fill([[-0.03, 0, 1], [-0.12, -0.18], [-0.04, -0.2], [0, -0.34, 1], [0.05, -0.2], [0.12, -0.17], [0.03, 0, 1]], c));
    p.fill([[-0.16, -0.16], [0.0, -0.2], [0.16, -0.16], [0.14, 0.1], [0.0, 0.52, 1], [-0.14, 0.1]], c);
    p.line([[-0.13, -0.02], [0.0, 0.01]], d, 0.03);
    p.line([[0.02, 0.12], [0.11, 0.1]], d, 0.03);
    p.line([[-0.08, 0.22], [0.02, 0.24]], d, 0.03);
  },
  mushroom(p, c, d) {
    p.fill([[-0.12, 0.06, 1], [0.12, 0.06, 1], [0.16, 0.42], [0, 0.47], [-0.16, 0.42]], c);
    p.fill([[-0.46, 0.08], [-0.38, -0.24], [0, -0.46], [0.38, -0.24], [0.46, 0.08], [0.2, 0.05], [0, 0.1], [-0.2, 0.05]], c);
    for (const [x, y, r] of [[-0.2, -0.16, 0.07], [0.06, -0.28, 0.06], [0.22, -0.1, 0.075], [0.0, -0.06, 0.05]] as const) p.disc(x, y, r, d);
    p.line([[-0.34, 0.09], [0, 0.13], [0.34, 0.09]], d, 0.02);
  },
  pretzel(p, c, d) {
    const loop: Pt[] = [[-0.3, 0.32], [-0.12, 0.16], [0.14, -0.06], [0.36, -0.18], [0.3, -0.4], [0.06, -0.36], [0, -0.22], [-0.06, -0.36], [-0.3, -0.4], [-0.36, -0.18], [-0.14, -0.06], [0.12, 0.16], [0.3, 0.32]];
    p.line([[-0.36, -0.2], [-0.42, 0.08], [-0.26, 0.32], [0, 0.4], [0.26, 0.32], [0.42, 0.08], [0.36, -0.2]], c, 0.13);
    p.line(loop, d, 0.17);
    p.line(loop, c, 0.115);
    for (const [x, y] of [[-0.4, 0.06], [0.38, 0.12], [0.0, 0.4], [-0.2, -0.38], [0.24, -0.36]] as const) p.disc(x, y, 0.022, d);
  },
  acorn(p, c, d) {
    p.line([[0.02, -0.28], [0.08, -0.46]], c, 0.06);
    p.fill([[-0.24, -0.04, 1], [0.24, -0.04, 1], [0.22, 0.2], [0.0, 0.48, 1], [-0.22, 0.2]], c);
    p.fill([[-0.32, -0.06], [-0.24, -0.26], [0, -0.33], [0.24, -0.26], [0.32, -0.06], [0, -0.01]], c);
    p.line([[-0.27, -0.03], [0, 0.02], [0.27, -0.03]], d, 0.035);
    for (const [x, y] of [[-0.14, -0.16], [0, -0.21], [0.14, -0.16], [-0.06, -0.09], [0.08, -0.09]] as const) p.disc(x, y, 0.026, d);
    p.line([[-0.1, 0.12], [-0.08, 0.24], [-0.02, 0.32]], d, 0.03);
  },
  goose(p, c, d) {
    p.fill([[-0.5, 0.0, 1], [-0.24, 0.02], [0.04, -0.02], [0.18, -0.14], [0.14, -0.34], [0.24, -0.47], [0.36, -0.42], [0.5, -0.32, 1], [0.34, -0.29], [0.3, -0.14], [0.34, 0.08], [0.22, 0.28], [-0.1, 0.32], [-0.36, 0.18]], c);
    p.line([[0.12, 0.1], [-0.08, 0.2], [-0.32, 0.08]], d, 0.035);
    p.line([[0.08, 0.02], [-0.1, 0.09], [-0.24, 0.04]], d, 0.03);
    p.disc(0.28, -0.38, 0.028, d);
    for (const x of [-0.04, 0.14]) p.line([[x, 0.28], [x + 0.02, 0.44], [x + 0.12, 0.46]], c, 0.045);
  },
  mouse(p, c, d) {
    p.line([[-0.3, 0.26], [-0.5, 0.16], [-0.42, -0.06], [-0.5, -0.24]], c, 0.04);
    p.fill([[-0.38, 0.32, 1], [-0.36, 0.0], [-0.08, -0.16], [0.18, -0.1], [0.4, 0.06], [0.52, 0.2], [0.4, 0.28], [0.26, 0.32, 1]], c);
    p.disc(0.08, -0.17, 0.15, c);
    p.disc(0.08, -0.17, 0.08, d);
    p.disc(0.3, 0.07, 0.032, d);
    for (const y of [0.14, 0.22]) p.line([[0.38, 0.2], [0.24, y]], d, 0.018);
    for (const x of [-0.2, 0.2]) p.fill([[x - 0.1, 0.28, 1], [x + 0.06, 0.28, 1], [x + 0.12, 0.4], [x - 0.08, 0.4]], c);
  },
  unicorn(p, c, d) {
    p.fill([[0.16, -0.32, 1], [0.44, -0.54, 1], [0.26, -0.22, 1]], c);
    p.fill([[-0.4, 0.46, 1], [-0.3, 0.08], [-0.14, -0.2], [0.04, -0.34], [0.08, -0.48, 1], [0.18, -0.32], [0.3, -0.14], [0.44, 0.04], [0.36, 0.16], [0.18, 0.1], [0.08, 0.16], [0.14, 0.46, 1]], c);
    for (const [x, y] of [[-0.04, -0.28], [-0.16, -0.14], [-0.25, 0.04], [-0.32, 0.22]] as const) p.fill([[x, y - 0.06, 1], [x - 0.16, y - 0.06], [x - 0.2, y + 0.1, 1], [x - 0.02, y + 0.12, 1]], c);
    p.line([[-0.02, -0.26], [-0.14, -0.08], [-0.22, 0.14], [-0.26, 0.4]], d, 0.035);
    p.disc(0.17, -0.17, 0.034, d);
    p.disc(0.38, 0.05, 0.022, d);
  },
  sun(p, c, d) {
    p.fill(starOf(12, 0.66, 0.54), c);
    p.disc(0, 0, 0.31, d);
    p.disc(0, 0, 0.28, c);
    for (const s of [-1, 1]) p.disc(s * 0.1, -0.05, 0.034, d);
    p.line([[-0.12, 0.08], [0, 0.14], [0.12, 0.08]], d, 0.035);
    p.line([[0, -0.02], [-0.02, 0.05]], d, 0.025);
  },
  cheese(p, c, d) {
    p.fill([[-0.46, 0.02, 1], [0.34, -0.34, 1], [0.48, 0.0, 1], [0.48, 0.34, 1], [-0.46, 0.34, 1]], c);
    p.line([[-0.44, 0.03], [0.48, 0.01]], d, 0.035);
    for (const [x, y, r] of [[-0.24, 0.18, 0.07], [0.04, 0.24, 0.05], [0.24, 0.16, 0.085], [0.18, -0.13, 0.05], [-0.08, 0.12, 0.035]] as const) p.disc(x, y, r, d);
  },
  cutlery(p, c, d) {
    p.in(0, 0, 1, 1, 0.7, (s) => {
      s.fill(ribbon([[0, -0.16], [0, 0.1], [0, 0.5]], [0.05, 0.06, 0.09], 3), c);
      s.fill([[0, -0.54], [0.12, -0.42], [0.1, -0.22], [0, -0.14], [-0.1, -0.22], [-0.12, -0.42]], c);
      s.line([[-0.04, -0.42], [-0.05, -0.3]], d, 0.03);
    });
    p.in(0, 0, 1, 1, -0.7, (s) => {
      s.line([[0, -0.2], [0, 0.5]], d, 0.12);
      s.fill(ribbon([[0, -0.16], [0, 0.1], [0, 0.5]], [0.05, 0.06, 0.09], 3), c);
      s.fill([[-0.12, -0.54, 1], [-0.06, -0.54, 1], [-0.05, -0.34, 1], [-0.03, -0.34, 1], [-0.03, -0.54, 1], [0.03, -0.54, 1], [0.03, -0.34, 1], [0.05, -0.34, 1], [0.06, -0.54, 1], [0.12, -0.54, 1], [0.1, -0.24], [0, -0.14], [-0.1, -0.24]], c);
    });
  },
  cat(p, c, d) {
    p.line([[-0.2, 0.36], [-0.44, 0.3], [-0.42, 0.02], [-0.3, -0.06]], c, 0.075);
    p.fill([[-0.24, 0.46, 1], [-0.26, 0.16], [-0.06, -0.1], [0.2, -0.06], [0.24, 0.2], [0.24, 0.46, 1]], c);
    p.fill([[-0.14, -0.5, 1], [0.0, -0.4], [0.16, -0.4], [0.3, -0.5, 1], [0.32, -0.24], [0.22, -0.06], [-0.06, -0.06], [-0.16, -0.24]], c);
    for (const x of [0.0, 0.17]) p.disc(x, -0.24, 0.035, d);
    p.line([[0.02, -0.13], [0.085, -0.16], [0.15, -0.13]], d, 0.025);
    p.line([[0.05, 0.44], [0.06, 0.24]], d, 0.03);
    for (const y of [0.04, 0.14]) p.line([[-0.2, y + 0.06], [-0.08, y]], d, 0.03);
  },
  snake(p, c, d) {
    p.line([[0.3, 0.4], [-0.1, 0.44], [-0.34, 0.32], [-0.2, 0.18], [0.14, 0.18], [0.3, 0.04], [0.12, -0.08], [-0.16, -0.1], [-0.26, -0.24], [-0.12, -0.36], [0.06, -0.38]], c, 0.11);
    p.fill([[0.02, -0.46], [0.2, -0.5], [0.36, -0.38], [0.2, -0.29], [0.02, -0.31]], c);
    p.line([[0.34, -0.38], [0.44, -0.4], [0.5, -0.47]], c, 0.025);
    p.disc(0.17, -0.41, 0.03, d);
    p.dots([[-0.1, 0.44], [-0.34, 0.32], [-0.2, 0.18], [0.14, 0.18], [0.3, 0.04], [0.12, -0.08], [-0.16, -0.1], [-0.26, -0.24]], d, 0.035, 0.09);
  },
};
const CHARGE_NAMES = Object.keys(CHARGES);
const SMALL_NAMES = ['star', 'bee', 'rose', 'snail', 'key', 'moon', 'fish', 'mushroom', 'acorn', 'crown', 'carrot', 'boot', 'cheese', 'mouse'];

// ── Shields ──

interface Look {
  ink: string;
  snow: string;
  steel: string;
  wood: string;
  straw: string;
  skin: string;
  wall: string;
  /** Light colours and dark colours: one of each always meet, never two of a kind. */
  lights: string[];
  darks: string[];
}
interface Arms { shape: number; layout: number; f: string; o: string; big: string; small: string; charged: boolean }

const even = (half: readonly Pt[]): Pt[] => [...half, ...mirror(half).reverse().filter(([x]) => Math.abs(x) > 1e-6)];
const SHIELDS: readonly (readonly Pt[])[] = [
  even([[0.5, -0.5, 1], [0.5, -0.04], [0.37, 0.32], [0, 0.7, 1]]),
  even([[0.46, -0.5, 1], [0.46, 0.3, 1], [0.4, 0.5], [0.12, 0.54], [0, 0.66, 1]]),
  even([[0, -0.56], [0.33, -0.47], [0.47, -0.2], [0.38, 0.22], [0, 0.76, 1]]),
  even([[0, -0.5], [0.38, -0.35], [0.54, 0.04], [0.38, 0.43], [0, 0.58]]),
  even([[0, -0.54, 1], [0.24, -0.43], [0.52, -0.52, 1], [0.44, -0.16], [0.49, 0.18], [0.32, 0.46], [0, 0.68, 1]]),
  [[-0.46, -0.44, 1], [-0.1, -0.5], [0.16, -0.5, 1], [0.2, -0.35], [0.38, -0.35], [0.44, -0.5, 1], [0.48, -0.44, 1], [0.44, 0.0], [0.47, 0.36], [0.2, 0.6], [-0.2, 0.6], [-0.47, 0.36], [-0.44, 0.0]],
];
const LAYOUTS = 16;
/** The layouts that are still something without a figure. */
const PLAIN_LAYOUTS = [3, 4, 5, 6, 7, 8, 11, 12, 14, 15];

function drawField(p: Pen, { layout, f, o, big, small, charged }: Arms) {
  const on = (name: string, x: number, y: number, s: number, c: string, d: string) => {
    if (charged) p.in(x, y, s, s, 0, (q) => CHARGES[name](q, c, d));
  };
  const all = box(-0.7, -0.7, 0.7, 0.9);
  const plate = (r: number, s: number) => {
    if (!charged) return;
    p.disc(0, 0.02, r, f, o);
    p.disc(0, 0.02, r - 0.03, f);
    on(big, 0, 0.02, s, o, f);
  };
  p.fill(all, f);
  if (layout === 0) on(big, 0, 0.03, 0.76, o, f);
  else if (layout === 1) for (const [x, y] of [[-0.23, -0.22], [0.23, -0.22], [0, 0.22]] as const) on(small, x, y, 0.38, o, f);
  else if (layout === 2) {
    p.fill(box(-0.7, -0.7, 0.7, -0.18), o);
    for (const x of [-0.28, 0, 0.28]) on(small, x, -0.33, 0.21, f, o);
    on(big, 0, 0.18, 0.54, o, f);
  } else if (layout === 3) {
    p.fill(box(-0.7, -0.14, 0.7, 0.14), o);
    for (const x of [-0.29, 0, 0.29]) on(small, x, 0, 0.21, f, o);
    for (const x of [-0.24, 0.24]) on(small, x, -0.31, 0.24, o, f);
    on(small, 0, 0.35, 0.27, o, f);
    if (!charged) p.fill(box(-0.7, -0.03, 0.7, 0.03), f);
  } else if (layout === 4) {
    p.in(0, 0, 1, 1, 0.82, (b) => {
      b.fill(box(-1, -0.15, 1, 0.15), o);
      if (charged) for (const x of [-0.36, 0, 0.36]) b.in(x, 0, 0.23, 0.23, -0.82, (q) => CHARGES[small](q, f, o));
      else for (const y of [-0.24, 0.24]) b.fill(box(-1, y - 0.03, 1, y + 0.03), o);
    });
    on(small, 0.27, -0.29, 0.29, o, f);
    on(small, -0.2, 0.31, 0.27, o, f);
  } else if (layout === 5) {
    p.fill([[0, -0.2, 1], [0.7, 0.42, 1], [0.7, 0.7, 1], [0, 0.08, 1], [-0.7, 0.7, 1], [-0.7, 0.42, 1]], o);
    if (!charged) p.fill([[0, -0.48, 1], [0.7, 0.14, 1], [0.7, 0.26, 1], [0, -0.36, 1], [-0.7, 0.26, 1], [-0.7, 0.14, 1]], o);
    for (const x of [-0.27, 0.27]) on(small, x, -0.24, 0.31, o, f);
    on(small, 0, 0.36, 0.3, o, f);
  } else if (layout === 6) {
    p.fill(box(0, -0.7, 0.7, 0.02), o);
    p.fill(box(-0.7, 0.02, 0, 0.9), o);
    on(big, -0.24, -0.23, 0.36, o, f);
    on(big, 0.19, 0.22, 0.3, o, f);
    on(small, 0.24, -0.23, 0.34, f, o);
    on(small, -0.19, 0.22, 0.29, f, o);
  } else if (layout === 7) {
    for (const x of [-0.42, -0.14, 0.14, 0.42]) p.fill(box(x - 0.07, -0.7, x + 0.07, 0.9), o);
    plate(0.29, 0.42);
  } else if (layout === 8) {
    for (let i = -3; i < 3; i++) for (let j = -3; j < 5; j++) if ((i + j) % 2 === 0) p.fill(box(i * 0.17, j * 0.17, i * 0.17 + 0.17, j * 0.17 + 0.17), o);
    plate(0.28, 0.4);
  } else if (layout === 9) {
    for (let k = 0; k < 4; k++) {
      const y = 0.12 + k * 0.17;
      p.fill([...Array.from({ length: 9 }, (_, i): Pt => [-0.64 + i * 0.16, y + (i % 2 ? 0.03 : -0.03)]), ...Array.from({ length: 9 }, (_, i): Pt => [0.64 - i * 0.16, y + 0.085 + (i % 2 ? 0.03 : -0.03)])], o);
    }
    on(big, 0, -0.2, 0.52, o, f);
  } else if (layout === 10) {
    for (const s of [-1, 1]) p.in(0, 0, 1, 1, s * 0.84, (b) => b.fill(box(-1, -0.09, 1, 0.09), o));
    for (const [x, y] of [[0, -0.34], [0.33, 0.0], [-0.33, 0.0], [0, 0.35]] as const) on(small, x, y, 0.23, o, f);
  } else if (layout === 11) {
    p.disc(0, 0.04, 0.001, f);
    on(big, 0, 0.01, 0.56, o, f);
    if (!charged) p.in(0, 0.02, 0.5, 0.5, 0, (q) => CHARGES.star(q, o, f));
  } else if (layout === 12) {
    for (let k = 0; k < 8; k += 2) {
      const [a, b] = [(k / 8) * TAU, ((k + 1) / 8) * TAU];
      p.fill([[0, 0.02, 1], [Math.cos(a) * 1.4, 0.02 + Math.sin(a) * 1.4, 1], [Math.cos(b) * 1.4, 0.02 + Math.sin(b) * 1.4, 1]], o);
    }
    plate(0.27, 0.39);
  } else if (layout === 13) {
    p.fill(box(-0.1, -0.7, 0.1, 0.9), o);
    p.fill(box(-0.7, -0.13, 0.7, 0.07), o);
    for (const x of [-0.28, 0.28]) {
      on(small, x, -0.31, 0.24, o, f);
      on(small, x * 0.85, 0.22, 0.22, o, f);
    }
  } else if (layout === 14) {
    p.fill([[-0.44, -0.6, 1], [0.44, -0.6, 1], [0, 0.6, 1]], o);
    on(big, 0, -0.24, 0.36, f, o);
    for (const x of [-0.29, 0.29]) on(small, x, 0.2, 0.21, o, f);
  } else {
    // Parted down the middle, with one figure in the colours changed over
    p.fill(box(0, -0.7, 0.7, 0.9), o);
    if (charged) {
      p.clip(box(-0.7, -0.7, 0, 0.9), () => on(big, 0, 0.03, 0.72, o, f));
      p.clip(box(0, -0.7, 0.7, 0.9), () => on(big, 0, 0.03, 0.72, f, o));
    } else {
      p.fill([[-0.34, 0.02, 1], [0, -0.38, 1], [0, 0.42, 1]], o);
      p.fill([[0.34, 0.02, 1], [0, -0.38, 1], [0, 0.42, 1]], f);
    }
  }
}

function drawShield(p: Pen, arms: Arms, look: Look, wear: readonly number[], strap: boolean) {
  const { ctx } = p;
  const shape = SHIELDS[arms.shape];
  if (strap) {
    const loop: Pt[] = [[-0.34, -0.4], [-0.2, -0.62], [0, -0.8], [0.2, -0.62], [0.34, -0.4]];
    p.tube(loop, look.wood, 0.05);

    p.disc(0, -0.8, 0.045, look.straw, look.ink);
  }
  p.fill(shape.map(([x, y, c]): Pt => [x * 1.04 + 0.06, y * 1.04 + 0.07, c]), withAlpha(look.ink, 0.3));
  p.line(shape, look.ink, 0.05 + p.rim * 2, true);
  p.clip(shape, () => {
    drawField(p, arms);
    if (arms.layout === 11) {
      p.line(shape, arms.o, 0.24, true);
      if (0.05 > p.fine * 2.5) p.line(shape.map(([x, y, c]): Pt => [x * 0.88, y * 0.88 + 0.006, c]), arms.f, 0.025, true);
    }
    // The bent surface: light on one shoulder, dark towards the edges
    const bend = ctx.createLinearGradient(-0.5, -0.1, 0.5, 0.1);
    for (const [at, color, alpha] of [[0, look.ink, 0.34], [0.16, look.ink, 0.06], [0.3, look.snow, 0.34], [0.42, look.snow, 0.05], [0.66, look.ink, 0.05], [1, look.ink, 0.46]] as const) bend.addColorStop(at, withAlpha(color, alpha));
    ctx.fillStyle = bend;
    ctx.fillRect(-0.7, -0.7, 1.4, 1.6);
    if (p.fine < 0.02) {
      // Dents and cuts
      for (let k = 0; k < 3; k++) {
        const [x, y, r, a] = [(wear[k * 3] - 0.5) * 0.8, -0.4 + wear[k * 3 + 1] * 0.8, 0.035 + wear[k * 3 + 2] * 0.04, wear[k] * 6];
        const arc = (from: number, d: number, bend: number): Pt[] => [0, 1, 2, 3, 4].map((i): Pt => [x + Math.cos(from + i * bend) * d, y + Math.sin(from + i * bend) * d]);
        // Hammered in: a shadow under the upper edge, a glint on the lower one
        p.fill([...arc(3.1, r, 0.55), ...arc(3.3, r * 0.45, 0.45).reverse()], withAlpha(look.ink, 0.34));
        p.line(arc(0.7, r * 0.9, 0.28), withAlpha(look.snow, 0.55), 0.012);
        if (k < 2) {
          const long = 0.09 + wear[k + 4] * 0.12;
          const [cx, cy] = [(wear[k + 5] - 0.5) * 0.7, (wear[k + 2] - 0.45) * 0.8];
          p.fill([[cx - Math.cos(a) * long, cy - Math.sin(a) * long, 1], [cx - Math.sin(a) * 0.012, cy + Math.cos(a) * 0.012], [cx + Math.cos(a) * long, cy + Math.sin(a) * long, 1], [cx + Math.sin(a) * 0.012, cy - Math.cos(a) * 0.012]], withAlpha(look.ink, 0.5));
        }
      }
    }
  });
  p.line(shape, look.ink, 0.062 + p.rim, true);
  p.line(shape, look.steel, 0.045, true);
  if (p.fine < 0.014) {
    const nails: Pt[] = [];
    shape.forEach(([x, y], i) => {
      const [nx, ny] = shape[(i + 1) % shape.length];
      nails.push([x, y], [(x + nx) / 2, (y + ny) / 2]);
    });
    if (arms.shape < 2) for (const [x, y] of nails) p.disc(x, y, 0.016, look.ink);
  }
}

// ── Helmets, crests and other things on the wall ──

/** A helmet on y = 0, one unit high, with its torn cloak and a crest. */
function drawHelmet(p: Pen, kind: number, crest: number, arms: Arms, look: Look) {
  const [light, dark] = contrastRatio(arms.f, look.ink) > contrastRatio(arms.o, look.ink) ? [arms.f, arms.o] : [arms.o, arms.f];
  const cloak: Pt[] = [[0.0, -0.98], [0.34, -1.02], [0.62, -0.86], [0.98, -0.98, 1], [0.92, -0.66], [1.18, -0.52, 1], [0.92, -0.38], [1.12, -0.04, 1], [0.82, -0.12], [0.86, 0.26, 1], [0.6, 0.02], [0.44, 0.2, 1], [0.2, 0.0]];
  for (const s of [-1, 1]) {
    p.in(0, 0, s, 1, 0, (m) => {
      m.form(cloak, dark);
      for (const fold of [[[0.3, -0.9], [0.6, -0.72], [0.9, -0.88]], [[0.36, -0.66], [0.72, -0.5], [1.06, -0.52]], [[0.36, -0.4], [0.68, -0.24], [0.98, -0.12]], [[0.34, -0.18], [0.6, -0.04], [0.76, 0.14]]] as const) m.fill(ribbon(fold as unknown as Pt[], [0.02, 0.11, 0.01], 4), light);
    });
  }
  const shine = lerpColor(look.steel, look.snow, 0.55);
  const dim = lerpColor(look.steel, look.ink, 0.3);
  if (kind === 0) {
    p.form([[-0.36, 0.04, 1], [-0.4, -0.5], [-0.3, -0.86], [0, -0.98], [0.3, -0.86], [0.4, -0.5], [0.36, 0.04, 1], [0, 0.2, 1]], look.steel);
    p.fill([[0.06, -0.95], [0.3, -0.84], [0.38, -0.5], [0.34, 0.03, 1], [0.06, 0.16, 1]], dim);
    p.fill([[-0.3, -0.42], [-0.3, -0.7], [-0.2, -0.84], [-0.22, -0.42]], shine);
    p.fill([[-0.38, -0.56, 1], [0, -0.5, 1], [0.38, -0.56, 1], [0.38, -0.47, 1], [0, -0.4, 1], [-0.38, -0.47, 1]], look.ink);
    p.line([[0, -0.94], [0, 0.16]], look.straw, 0.05);
    for (const x of [-0.24, -0.13, 0.13, 0.24]) for (const y of [-0.24, -0.1]) p.disc(x, y, 0.024, look.ink);
  } else if (kind === 1) {
    // Bars in front of the face
    p.form([[-0.4, 0.06, 1], [-0.38, -0.5], [-0.28, -0.86], [0, -0.98], [0.28, -0.86], [0.38, -0.5], [0.4, 0.06, 1], [0, 0.16]], look.steel);
    p.fill([[-0.28, -0.12, 1], [-0.27, -0.56], [0, -0.68], [0.27, -0.56], [0.28, -0.12, 1]], look.ink);
    for (const x of [-0.2, -0.1, 0, 0.1, 0.2]) p.line([[x, -0.66 + Math.abs(x) * 0.4], [x * 1.15, -0.1]], look.straw, 0.032);
    p.line([[-0.28, -0.1], [0, -0.05], [0.28, -0.1]], shine, 0.05);
    p.line([[-0.24, -0.72], [-0.12, -0.86]], shine, 0.05);
  } else {
    // Seen from the side, with a pointed visor
    p.form([[-0.36, 0.06, 1], [-0.4, -0.42], [-0.32, -0.8], [0, -0.98], [0.26, -0.84], [0.3, -0.6], [0.26, 0.06, 1]], look.steel);
    p.form([[0.0, -0.74], [0.28, -0.72], [0.66, -0.4, 1], [0.34, -0.1], [0.04, -0.14]], shine);
    p.line([[0.12, -0.55], [0.42, -0.54]], look.ink, 0.05);
    for (const [x, y] of [[0.24, -0.36], [0.36, -0.34], [0.28, -0.24]] as const) p.disc(x, y, 0.022, look.ink);
    p.disc(0.02, -0.44, 0.07, look.straw, look.ink);
    p.line([[-0.3, 0.0], [0.2, 0.0]], look.straw, 0.05);
  }
  // The twisted roll and what stands on it
  p.in(0, -0.99, 1, 1, 0, (c) => {
    if (crest === 0) {
      for (const [a, tone] of [[-0.75, dark], [0.75, dark], [-0.38, light], [0.38, light], [0, dark]] as const) c.in(0, 0, 1, 1, a, (f) => {
        f.form([[-0.05, 0, 1], [-0.13, -0.4], [-0.08, -0.72], [0.08, -0.78], [0.18, -0.62], [0.1, -0.56], [0.12, -0.36], [0.05, 0, 1]], tone);
        f.line([[0, -0.06], [-0.01, -0.62]], tone === dark ? light : dark, 0.03);
      });
    } else if (crest === 1) {
      for (const s of [-1, 1]) {
        c.form(ribbon([[s * 0.1, 0], [s * 0.38, -0.2], [s * 0.38, -0.5], [s * 0.22, -0.72]], [0.17, 0.17, 0.12, 0.09], 5), s < 0 ? light : dark);
        for (const [x, y] of [[0.3, -0.12], [0.4, -0.36]] as const) c.line([[s * (x - 0.08), y - 0.04], [s * (x + 0.06), y + 0.0]], s < 0 ? dark : light, 0.05);
      }
      c.in(0, -0.3, 0.4, 0.4, 0, (f) => CHARGES.star(f, look.straw, look.ink));
    } else if (crest === 2) {
      for (const s of [-1, 1]) for (let i = 0; i < 4; i++) c.in(s * 0.08, 0, s, 1, 0.2 + i * 0.3, (f) => f.form([[-0.05, 0, 1], [-0.07, -0.5 + i * 0.07], [0.02, -0.72 + i * 0.1, 1], [0.07, -0.44 + i * 0.06], [0.05, 0, 1]], i % 2 ? light : dark));
    } else {
      // The figure of the shield once more, standing on the helmet
      const shape = (f: Pen) => CHARGES[arms.big](f, crest % 2 ? light : look.straw, look.ink);
      c.in(0, -0.4, 0.86, 0.86, 0, (f) => {
        for (const [dx, dy] of [[-0.03, 0], [0.03, 0], [0, -0.03], [0, 0.03]] as const) f.in(dx, dy, 1, 1, 0, (g) => CHARGES[arms.big](g, look.ink, look.ink));
        shape(f);
      });
    }
    c.form([[-0.3, 0.06], [-0.3, -0.06], [0, -0.1], [0.3, -0.06], [0.3, 0.06], [0, 0.03]], light);
    for (const x of [-0.22, -0.04, 0.14]) c.fill([[x, -0.08, 1], [x + 0.09, -0.08, 1], [x + 0.03, 0.05, 1], [x - 0.06, 0.05, 1]], dark);
  });
}

/** Long arms, upright around 0, 0 and two units long. */
function drawPoleArm(p: Pen, kind: number, cloth: string, sign: string, look: Look) {
  const shine = lerpColor(look.steel, look.snow, 0.4);
  if (kind === 2) {
    // A sword, point down
    p.form([[-0.055, -0.5, 1], [0.055, -0.5, 1], [0.045, 0.7, 1], [0, 0.86, 1], [-0.045, 0.7, 1]], shine);
    p.line([[0, -0.44], [0, 0.5]], look.steel, 0.025);
    p.tube([[0, -0.54], [0, -0.78]], look.wood, 0.05);
    p.form([[-0.24, -0.56], [0.24, -0.56], [0.24, -0.48], [-0.24, -0.48]], look.straw);
    p.disc(0, -0.82, 0.06, look.straw, look.ink);
    return;
  }
  p.tube([[0, -0.7], [0, 1]], look.wood, 0.045);
  if (kind === 0) {
    p.form([[0, -1.06, 1], [0.05, -0.8], [0.03, -0.66, 1], [-0.03, -0.66, 1], [-0.05, -0.8]], shine);
    p.form([[0.03, -0.72, 1], [0.24, -0.84, 1], [0.32, -0.62], [0.22, -0.42, 1], [0.03, -0.54, 1]], look.steel);
    p.form([[-0.03, -0.66, 1], [-0.2, -0.66], [-0.26, -0.52, 1], [-0.12, -0.58], [-0.03, -0.56, 1]], look.steel);
  } else {
    p.form([[0, -1.06, 1], [0.07, -0.86], [0.02, -0.72, 1], [-0.02, -0.72, 1], [-0.07, -0.86]], shine);
    p.form([[0.03, -0.66, 1], [0.3, -0.62], [0.5, -0.68], [0.62, -0.56, 1], [0.46, -0.52], [0.6, -0.4, 1], [0.32, -0.42], [0.03, -0.38, 1]], cloth);
    p.disc(0.2, -0.53, 0.05, sign);
  }
}

function drawCandle(p: Pen, look: Look) {
  const { ctx } = p;
  const glow = ctx.createRadialGradient(0, -0.62, 0, 0, -0.62, 1.5);
  glow.addColorStop(0, withAlpha(look.straw, 0.5));
  glow.addColorStop(0.4, withAlpha(look.straw, 0.18));
  glow.addColorStop(1, withAlpha(look.straw, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, -0.62, 1.5, 0, TAU);
  ctx.fill();
  p.tube([[0, 0.42], [0.0, 0.2], [0, 0.02]], look.ink, 0.07);
  p.form([[-0.1, 0.36, 1], [0.1, 0.36, 1], [0.08, 0.6], [-0.08, 0.6]], look.steel);
  p.form([[-0.28, -0.04, 1], [0.28, -0.04, 1], [0.18, 0.12], [-0.18, 0.12]], look.steel);
  p.form([[-0.1, -0.4], [0.1, -0.4], [0.11, -0.05, 1], [-0.11, -0.05, 1]], look.snow);
  p.form([[0, -0.82, 1], [0.1, -0.58], [0, -0.45], [-0.1, -0.58]], look.straw);
}

function drawBanner(p: Pen, arms: Arms, look: Look, tails: boolean) {
  const { ctx } = p;
  for (const x of [-0.5, 0.5]) p.in(x * 1.05, 0.06, 0.62, 0.62, 0, (s) => drawPoleArm(s, 0, arms.o, arms.f, look));
  const cloth: Pt[] = tails
    ? [[-0.38, -0.5, 1], [0.38, -0.5, 1], [0.37, 0.1], [0.4, 0.72, 1], [0.2, 0.62], [0, 0.46, 1], [-0.2, 0.62], [-0.4, 0.72, 1], [-0.37, 0.1]]
    : [[-0.38, -0.5, 1], [0.38, -0.5, 1], [0.36, 0.0], [0.38, 0.5, 1], [0.13, 0.56, 1], [0, 0.72, 1], [-0.13, 0.56, 1], [-0.38, 0.5, 1], [-0.36, 0.0]];
  p.fill(cloth.map(([x, y, c]): Pt => [x + 0.05, y + 0.05, c]), withAlpha(look.ink, 0.28));
  p.line(cloth, look.ink, p.rim * 2, true);
  p.clip(cloth, () => {
    p.in(0, 0, 0.9, 0.9, 0, (q) => drawField(q, arms));
    p.line(cloth, look.straw, 0.07, true);
    const folds = ctx.createLinearGradient(-0.38, 0, 0.38, 0.05);
    [0, 0.14, 0.27, 0.42, 0.57, 0.7, 0.84, 1].forEach((at, k) => folds.addColorStop(at, k % 2 ? withAlpha(look.snow, 0.18) : withAlpha(look.ink, 0.22)));
    ctx.fillStyle = folds;
    ctx.fillRect(-0.5, -0.6, 1, 1.5);
  });
  p.tube([[-0.46, -0.53], [0.46, -0.53]], look.wood, 0.055);
  for (const x of [-0.48, 0.48]) p.disc(x, -0.53, 0.05, look.straw, look.ink);
  p.line([[-0.32, -0.55], [0, -0.8], [0.32, -0.55]], look.ink, 0.022);
  p.disc(0, -0.8, 0.035, look.straw, look.ink);
}

/** The guard has fallen asleep in his niche. Feet on y = 0, one unit high. */
function drawGuard(p: Pen, arms: Arms, look: Look, r: readonly number[]) {
  const niche: Pt[] = [[-0.5, 0.03, 1], [-0.5, -0.66, 1], [-0.42, -0.94], [0, -1.16, 1], [0.42, -0.94], [0.5, -0.66, 1], [0.5, 0.03, 1]];
  p.line(niche, look.ink, 0.12 + p.rim * 2, true);
  p.line(niche, lerpColor(look.wall, look.snow, 0.4), 0.12, true);
  p.fill(niche, lerpColor(look.wall, look.ink, 0.55));
  for (const [x, y] of [[-0.5, -0.3], [0.5, -0.3], [-0.5, -0.62], [0.5, -0.62], [-0.33, -1.01], [0.33, -1.01]] as const) p.line([[x * 0.92, y * 0.985], [x * 1.0, y]], look.ink, 0.012);
  const dim = (c: string) => lerpColor(c, look.ink, 0.2);
  p.in(0.36, -0.5, 0.5, 0.5, 0.07, (h) => drawPoleArm(h, 0, arms.o, arms.f, look));
  p.form(box(-0.27, -0.3, 0.2, -0.23), look.wood);
  for (const x of [-0.24, 0.13]) p.form(box(x, -0.23, x + 0.05, 0.02), look.wood);
  // Legs in two colours, stretched out
  for (const [s, tone] of [[-1, arms.f], [1, arms.o]] as const) {
    const x = -0.03 + s * 0.1;
    p.form(ribbon([[x, -0.32], [x + s * 0.09, -0.27], [x + s * 0.12, -0.14], [x + s * 0.11, -0.02]], [0.14, 0.14, 0.1, 0.07], 4), tone);
    p.form([[x + s * 0.07, -0.05, 1], [x + s * 0.17, -0.06], [x + s * 0.3, 0.0, 1], [x + s * 0.2, 0.03], [x + s * 0.07, 0.03, 1]], look.wood);
  }
  const coat: Pt[] = [[-0.12, -0.67], [0.06, -0.68], [0.17, -0.58], [0.2, -0.24, 1], [-0.24, -0.24, 1], [-0.21, -0.56]];
  p.line(coat, look.ink, p.rim * 2, true);
  p.clip(coat, () => {
    p.fill(box(-0.4, -0.8, -0.02, 0), arms.o);
    p.fill(box(-0.02, -0.8, 0.4, 0), arms.f);
  });
  p.in(-0.02, -0.46, 0.2, 0.2, 0, (c) => {
    c.disc(0, 0, 0.62, look.straw, look.ink);
    CHARGES[arms.small](c, look.ink, look.straw);
  });
  // One arm around the halberd, one hand on the belly
  p.form(ribbon([[0.14, -0.6], [0.24, -0.5], [0.34, -0.55]], [0.13, 0.11, 0.08], 5), dim(arms.o));
  p.disc(0.355, -0.56, 0.042, look.skin, look.ink);
  p.form(ribbon([[-0.17, -0.6], [-0.26, -0.44], [-0.1, -0.32]], [0.13, 0.12, 0.08], 5), dim(arms.f));
  p.disc(-0.08, -0.31, 0.042, look.skin, look.ink);
  p.in(0.02, -0.72, 1, 1, 0.42, (h) => {
    h.form([[-0.11, -0.12], [0, -0.17], [0.11, -0.12], [0.1, 0.02], [0, 0.08], [-0.1, 0.02]], look.skin);
    for (const s of [-1, 1]) h.line([[s * 0.085, -0.05], [s * 0.05, -0.03], [s * 0.02, -0.05]], look.ink, 0.014);
    h.fill([[0, 0.015], [0.03, 0.035], [0, 0.06], [-0.03, 0.035]], look.ink);
    h.form([[0, -0.03], [0.025, 0.0], [0.09, 0.025, 1], [0.03, 0.025], [0, 0.012], [-0.03, 0.025], [-0.09, 0.025, 1], [-0.025, 0.0]], look.wood);
    h.form([[-0.24, -0.08], [-0.13, -0.13], [-0.11, -0.26], [0, -0.31], [0.11, -0.26], [0.13, -0.13], [0.24, -0.08], [0, -0.05]], look.steel);
    h.line([[-0.13, -0.13], [0, -0.105], [0.13, -0.13]], look.ink, 0.014);
    h.line([[-0.06, -0.24], [-0.03, -0.27]], look.snow, 0.03);
  });
  p.disc(0.115, -0.65, 0.035 + r[0] * 0.025, withAlpha(look.snow, 0.55), withAlpha(look.ink, 0.6));
  // A cat or a mouse keeps him company
  if (r[1] < 0.5) {
    p.in(-0.37, 0.0, 1, 1, 0, (c) => {
      const fur = look.lights[1];
      c.form([[-0.14, 0.02, 1], [-0.16, -0.08], [-0.02, -0.14], [0.12, -0.1], [0.15, 0.0], [0.1, 0.03]], fur);
      c.form([[-0.02, -0.04], [0.0, -0.17, 1], [0.05, -0.12], [0.1, -0.12], [0.15, -0.17, 1], [0.16, -0.04], [0.08, 0.02]], fur);
      for (const x of [0.04, 0.11]) c.line([[x - 0.018, -0.06], [x, -0.05], [x + 0.018, -0.06]], look.ink, 0.012);
      c.line([[-0.13, 0.0], [-0.02, 0.02], [0.08, 0.02]], look.ink, 0.012);
    });
  } else p.in(-0.37, -0.06, 0.18, 0.18, 0, (c) => CHARGES.mouse(c, look.lights[0], look.ink));
}

const CELL = { w: 0.54, h: 0.68 };

// scheme-mode: tinted-ground (a wall in a tint of the background; lights and darks of the palette meet on every shield)
export const heraldicShieldHall: PatternGenerator = {
  name: 'heraldic-shield-hall',
  displayName: 'Heraldic Shield Hall',
  description:
    'A castle wall full of bent and dented shields, with lions, snails, bees, towers, teapots and stars on bars, bends and checks, helmets with crests, banners and a guard asleep in a niche. Coat of arms, medieval, knight.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shieldSize = getParam(options, paramDefs, 'shieldSize');
    const charges = getParam(options, paramDefs, 'charges');
    const crests = getParam(options, paramDefs, 'crests');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = (Math.min(width, height) / granularity) * 0.78 * shieldSize;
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
    const red = hue(8, 0.18);
    const gold = hue(46, 0.72, [red]);
    const green = hue(140, 0.3, [red, gold]);
    const cool = hue(215, 0.08, [red, gold, green]);
    const snow = lerpColor(pale, '#ffffff', 0.35);
    // Pulled towards `to` until it stands out from `from`
    const apart = (color: string, from: string, to: string, least: number) => {
      let out = color;
      for (let i = 1; i <= 9 && contrastRatio(out, from) < least; i++) out = lerpColor(color, to, i * 0.1);
      return out;
    };
    const yellow = apart(gold, ink, snow, 5.2);
    const darks = [red, cool, green, hue(290, 0.42, [red, gold, green, cool])].map((color) => apart(color, yellow, ink, 2.5));
    const look: Look = {
      ink,
      snow,
      steel: lerpColor(lerpColor(pale, ink, 0.38), cool, 0.12),
      wood: lerpColor(lerpColor(red, gold, 0.3), ink, night ? 0.5 : 0.46),
      straw: yellow,
      skin: hasWarmth(fgColors) && !single ? '#e0a987' : lerpColor(pale, ink, 0.16),
      wall: lerpColor(lerpColor(bg, night ? pale : ink, night ? 0.13 : 0.1), single ? base : cool, 0.08),
      lights: [snow, yellow],
      darks: [...darks, lerpColor(ink, cool, 0.12)],
    };

    ctx.save();
    ctx.fillStyle = look.wall;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, thin, ink, 0.0022);
    const [shiftX, shiftY, guardX, guardY] = rolls(place(0), 4);
    const [ox, oy] = [(shiftX - 0.5) * CELL.w, 0.02 + (shiftY - 0.5) * 0.3];
    const rows = [Math.floor((-halfY - oy) / CELL.h) - 1, Math.ceil((halfY - oy) / CELL.h) + 1];

    // ── The wall ──
    const STONE = { w: 0.27, h: CELL.h / 6 };
    for (let j = rows[0] * 6; j <= rows[1] * 6; j++) {
      const y = oy + j * STONE.h;
      if (Math.abs(y) > halfY + STONE.h) continue;
      for (let i = Math.floor((-halfX - ox) / STONE.w) - 2; i <= Math.ceil((halfX - ox) / STONE.w) + 1; i++) {
        const [a, b, c] = rolls(place(2, i, j), 3);
        const x = ox + (i + (wrapIndex(j, 2) ? 0.5 : 0) + (a - 0.5) * 0.2) * STONE.w;
        const color = lerpColor(look.wall, b < 0.5 ? snow : ink, 0.03 + c * 0.07);
        if (0.012 > thin) pen.fill([[x + 0.01, y + 0.012], [x + STONE.w * 0.9, y + 0.008], [x + STONE.w * 0.92, y + STONE.h - 0.01], [x + 0.006, y + STONE.h - 0.008]], color);
      }
    }
    for (let j = rows[0]; j <= rows[1]; j++) {
      const y = oy + j * CELL.h + CELL.h / 2;
      pen.fill(box(-halfX - 0.1, y, halfX + 0.1, y + 0.05), withAlpha(ink, 0.22));
      pen.fill(box(-halfX - 0.1, y - 0.042, halfX + 0.1, y + 0.02), ink);
      pen.fill(box(-halfX - 0.1, y - 0.04 + pen.rim, halfX + 0.1, y + 0.018 - pen.rim), look.wood);
      pen.fill(box(-halfX - 0.1, y - 0.04 + pen.rim, halfX + 0.1, y - 0.026), lerpColor(look.wood, look.straw, 0.35));
      const step = 0.09;
      if (0.03 > thin * 4) {
        for (let i = Math.floor((-halfX - ox) / step) - 1; i <= Math.ceil((halfX - ox) / step) + 1; i++) {
          const x = ox + i * step;
          pen.fill([[x - 0.02, y - 0.004, 1], [x, y - 0.018, 1], [x + 0.02, y - 0.004, 1], [x, y + 0.01, 1]], wrapIndex(i, 2) ? look.straw : lerpColor(look.wood, ink, 0.45));
        }
      }
    }

    // ── What hangs there ──
    const bag = CHARGE_NAMES;
    for (let j = rows[0]; j <= rows[1]; j++) {
      const y = oy + j * CELL.h;
      const slide = ox + (wrapIndex(j, 2) ? CELL.w / 2 : 0);
      for (const layer of [0, 1]) {
        for (let i = Math.floor((-halfX - slide) / CELL.w) - 1; i <= Math.ceil((halfX - slide) / CELL.w) + 1; i++) {
          const x = slide + i * CELL.w;
          if (!seen(x, y, 0.56)) continue;
          const r = rolls(place(3, i, j), 40);
          const lightField = wrapIndex(i + j, 2) === 0;
          const [light, dark] = [look.lights[r[0] < 0.5 ? 0 : 1], look.darks[wrapIndex(i * 2 + j + Math.floor(r[1] * 2), look.darks.length)]];
          const charged = r[2] < charges;
          const arms: Arms = {
            shape: Math.floor(r[3] * SHIELDS.length),
            layout: charged ? Math.floor(r[4] * LAYOUTS) : pick(PLAIN_LAYOUTS, r[4]),
            f: lightField ? light : dark,
            o: lightField ? dark : light,
            // Walks through the whole list, so that neighbours never carry the same figure
            big: bag[wrapIndex(i * 5 + j * 11 + Math.floor(shiftX * 28), bag.length)],
            small: pick(SMALL_NAMES, r[5]),
            charged,
          };
          if (layer === 0) {
            // Between two shields
            const kind = Math.floor(r[6] * 5);
            pen.in(x + CELL.w / 2, y + 0.02, 1, 1, 0, (g) => {
              if (kind < 2) g.in(0, 0.06, 0.13, 0.13, 0, (c) => drawCandle(c, look));
              else if (kind === 2) g.in(0, 0, 0.16, 0.16, 0, (c) => drawPoleArm(c, 2, dark, light, look));
              else if (kind === 3) g.in(0, 0.02, 0.13, 0.13, 0, (c) => drawShield(c, { ...arms, shape: 3, layout: r[7] < 0.5 ? 0 : 12, charged: r[7] < 0.5, big: arms.small, f: arms.o, o: arms.f }, look, r.slice(10), false));
              else g.in(0, 0.02, 0.1, 0.1, 0, (c) => {
                c.line([[-0.4, -0.2], [0, -0.9], [0.4, -0.2]], look.ink, 0.06);
                c.form(ribbon([[-0.46, -0.24], [-0.3, 0.3], [0.2, 0.42], [0.6, 0.0]], [0.14, 0.26, 0.38, 0.52], 5), look.lights[1]);
                c.line([[0.36, 0.0], [0.56, 0.26]], look.ink, 0.07);
                c.disc(0, -0.9, 0.09, look.steel, look.ink);
              });
            });
            continue;
          }
          // Few guards, and never two close to each other in a row
          const post = i + Math.floor(guardX * 6);
          const [gx, gy] = rolls(place(4, Math.floor(post / 6), Math.floor(j / 2)), 2);
          const guard = wrapIndex(post, 6) === Math.floor(gx * 2) && wrapIndex(j, 2) === Math.floor(((gy + guardY) % 1) * 2);
          const [bx] = rolls(place(5, Math.floor(i / 4), j), 1);
          const banner = !guard && wrapIndex(i, 4) === Math.floor(bx * 3);
          if (guard) pen.in(x, y + CELL.h / 2 - 0.054, 0.44, 0.44, 0, (g) => drawGuard(g, arms, look, r.slice(8)));
          else if (banner) pen.in(x, y - 0.015, 0.42, 0.42, 0, (b) => drawBanner(b, { ...arms, layout: arms.layout === 11 ? 0 : arms.layout }, look, r[8] < 0.5));
          else if (r[9] < crests) {
            // The helmet covers the upper edge, so nothing small may stand there
            const layout = { 2: 3, 9: 0, 14: 0 }[arms.layout] ?? arms.layout;
            pen.in(x, y + 0.105, 0.3, 0.3, (r[11] - 0.5) * 0.2, (s) => drawShield(s, { ...arms, layout }, look, r.slice(12), false));
            pen.in(x, y - 0.045, 0.15 * (r[24] < 0.5 ? 1 : -1), 0.15, 0, (h) => drawHelmet(h, Math.floor(r[22] * 3), Math.floor(r[23] * 6), arms, look));
          } else {
            const crossed = r[25] < 0.55;
            if (crossed) for (const s of [-1, 1]) pen.in(x, y, 0.28 * s, 0.28, s * 0.66, (w) => drawPoleArm(w, Math.floor(r[26] * 3), arms.o, arms.f, look));
            pen.in(x, y + 0.0, 0.385, 0.385, (r[11] - 0.5) * (crossed ? 0.08 : 0.22), (s) => drawShield(s, arms, look, r.slice(12), !crossed));
          }
        }
      }
    }
    ctx.restore();
  },
};
