import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Layers Around Each Animal', min: 1, max: 4, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'slits', label: 'Slits in the Maze', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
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

// ── Cloth ──

interface Look {
  /** The cloth on top, in which everything is cut. */
  ground: string;
  fold: string;
  thread: string;
  ink: string;
  pale: string;
  /** The cloths below, all easy to see against the top one. */
  below: string[];
}

/** One pixel-independent set of sizes for the needlework, in units of the plane. */
const FOLD = 0.0034;
const STITCH = { gap: 0.0125, thick: 0.0026, long: 0.0052 };

function flat(points: readonly Pt[]): [number, number][] {
  const n = points.length;
  const at = (i: number) => points[wrapIndex(i, n)];
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  return points.flatMap((a, i) => {
    const [b, la, lb] = [at(i + 1), lean(i), lean(i + 1)];
    return [0, 1, 2, 3, 4].map((k): [number, number] => {
      const t = k / 5;
      const u = 1 - t;
      const curve = (axis: 0 | 1) => u ** 3 * a[axis] + 3 * u * u * t * (a[axis] + la[axis]) + 3 * u * t * t * (b[axis] - lb[axis]) + t ** 3 * b[axis];
      return [curve(0), curve(1)];
    });
  });
}

const circle = (x: number, y: number, rx: number, ry = rx, n = 10): Pt[] => Array.from({ length: n }, (_, i): Pt => [x + Math.cos((i / n) * TAU) * rx, y + Math.sin((i / n) * TAU) * ry]);

/** Sews an animal, or only remembers the shapes that make its outline. */
class Needle {
  readonly outline: Pt[][] = [];
  readonly p: Pen | undefined;
  readonly look: Look;
  /** One unit of the plane in units of the animal. */
  readonly k: number;
  constructor(look: Look, k: number, p?: Pen) {
    this.look = look;
    this.k = k;
    this.p = p;
  }
  /** Belongs to the outline but is not sewn: it closes narrow places, so that the slits run past them. */
  room(points: readonly Pt[]) {
    this.outline.push([...points]);
  }
  private stitches(points: readonly Pt[], wide: number, closed: boolean, color: string) {
    const { p, k } = this;
    if (!p || STITCH.gap * k < p.fine * 3.4) return;
    p.ctx.lineCap = 'butt';
    p.ctx.setLineDash([STITCH.thick * k, (STITCH.gap - STITCH.thick) * k]);
    p.line(points, color, wide + (FOLD + STITCH.long) * 2 * k, closed);
    p.ctx.setLineDash([]);
    p.ctx.lineCap = 'round';
  }
  /** A patch of cloth with a turned edge; `inner` lie inside it, one within the other. */
  patch(points: readonly Pt[], colors: readonly string[], step = 0.075, outer = false, on = this.look.ground) {
    if (outer) this.outline.push([...points]);
    const { p, k, look } = this;
    if (!p) return;
    const [color, ...inner] = colors;
    this.stitches(points, 0, true, lerpColor(on, look.thread, 0.75));
    p.line(points, lerpColor(color, look.ink, 0.45), FOLD * 2 * k, true);
    p.fill(points, color);
    if (inner.length === 0 || step < p.fine * 2) return;
    p.clip(points, () => {
      // Every inner cloth starts one step further from the edge
      const bands = [color, ...inner];
      p.fill(points, bands[bands.length - 1]);
      for (let i = bands.length - 2; i >= 0; i--) {
        p.line(points, lerpColor(bands[i], look.ink, 0.4), (step * (i + 1) + FOLD * k) * 2, true);
        p.line(points, bands[i], step * (i + 1) * 2, true);
      }
    });
  }
  /** A slit along a line. */
  slit(points: readonly Pt[], color: string, wide: number, on: string, closed = false) {
    const { p, k, look } = this;
    if (!p || wide < p.fine * 0.9) return;
    this.stitches(points, wide, closed, lerpColor(on, look.thread, 0.6));
    p.line(points, lerpColor(color, look.ink, 0.5), wide + FOLD * 2 * k, closed);
    p.line(points, color, wide, closed);
  }
  dot(x: number, y: number, r: number, colors: readonly string[], on: string) {
    const { p, k, look } = this;
    if (!p || r < p.fine) return;
    this.stitches(circle(x, y, r), 0, true, lerpColor(on, look.thread, 0.6));
    p.disc(x, y, r + FOLD * k, lerpColor(colors[0], look.ink, 0.45));
    colors.forEach((color, i) => p.disc(x, y, r * (1 - i / colors.length), color));
  }
}

// ── Animals, about one unit in radius, made of cloths a, b, c, d ──

type Animal = (n: Needle, c: readonly string[]) => void;

const flip = (points: readonly Pt[]): Pt[] => points.map(([x, y, k]) => [-x, y, k]);
const twice = (draw: (side: (points: readonly Pt[]) => Pt[], s: 1 | -1) => void) => {
  draw((points) => [...points], 1);
  draw(flip, -1);
};

const drawBird: Animal = (n, [a, b, c, d]) => {
  for (const [i, turn] of [[0, 0.36], [1, 0.12], [2, -0.12]] as const) {
    const [cs, sn] = [Math.cos(turn), Math.sin(turn)];
    const feather = ([[-0.0, -0.09], [-0.5, -0.13], [-0.72, 0, 1], [-0.5, 0.11], [0, 0.08]] as Pt[]).map(([x, y, k]): Pt => [-0.26 + x * cs - y * sn, 0.3 + (x * sn + y * cs) * -1, k]);
    n.patch(feather, i % 2 ? [c, a, d] : [b, c, a], 0.045, true);
  }
  for (const x of [-0.02, 0.2]) n.patch(ribbon([[x, 0.5], [x + 0.02, 0.76], [x + 0.06, 0.88], [x + 0.2, 0.9]], [0.08, 0.07, 0.07, 0.05], 4), [b], 0, true);
  for (const [x, y, turn] of [[0.26, -0.68, -0.5], [0.4, -0.76, -0.1], [0.53, -0.72, 0.3]] as const) n.patch([[x - 0.06, y + 0.14, 1], [x - 0.05 + turn * 0.1, y - 0.08], [x + turn * 0.3, y - 0.18, 1], [x + 0.06, y - 0.02], [x + 0.07, y + 0.14, 1]], [d], 0, true);
  n.patch([[0.62, -0.5, 1], [0.8, -0.56], [1.0, -0.42], [0.98, -0.22, 1], [0.84, -0.32], [0.62, -0.26, 1]], [b, c], 0.05, true);
  n.patch([[0.18, -0.46], [0.3, -0.66], [0.54, -0.68], [0.7, -0.52], [0.7, -0.3], [0.56, -0.12], [0.6, 0.16], [0.44, 0.46], [0.12, 0.6], [-0.2, 0.52], [-0.42, 0.3], [-0.3, 0.1], [0.02, -0.02], [0.16, -0.2]], [a, b, a], 0.06, true);
  n.patch([[0.28, -0.02], [0.36, 0.18], [0.2, 0.36], [-0.08, 0.38], [-0.56, 0.12, 1], [-0.3, 0.06], [-0.1, -0.1], [0.12, -0.12]], [c, d, b], 0.055, false, a);
  for (const [x, y] of [[0.16, 0.06], [0.0, 0.14], [-0.15, 0.14]] as const) n.slit([[x, y], [x + 0.05, y + 0.1], [x - 0.0, y + 0.17]], a, 0.032, b);
  n.dot(0.48, -0.44, 0.125, [d, c, n.look.ink], a);
};

const drawTurtle: Animal = (n, [a, b, c, d]) => {
  n.patch([[-0.07, 0.72, 1], [0.07, 0.72, 1], [0, 1.0, 1]], [b], 0, true);
  twice((side) => {
    n.patch(side([[0.3, -0.42, 1], [0.56, -0.72], [0.84, -0.8], [0.98, -0.62], [0.86, -0.4], [0.5, -0.16, 1]]), [b, a, d], 0.055, true);
    n.patch(side([[0.4, 0.42, 1], [0.66, 0.52], [0.8, 0.76], [0.64, 0.92], [0.44, 0.84], [0.24, 0.6, 1]]), [b, a, d], 0.055, true);
  });
  n.patch([[-0.12, -0.56, 1], [-0.2, -0.78], [-0.14, -0.98], [0, -1.04], [0.14, -0.98], [0.2, -0.78], [0.12, -0.56, 1]], [b, a], 0.05, true);
  const shell = circle(0, 0.06, 0.6, 0.7, 12);
  n.patch(shell, [a, d, a], 0.055, true);
  const hex = (x: number, y: number, r: number): Pt[] => Array.from({ length: 6 }, (_, i): Pt => [x + Math.cos((i / 6) * TAU) * r, y + Math.sin((i / 6) * TAU) * r * 1.04, 1]);
  for (const y of [-0.31, 0.06, 0.43]) n.patch(hex(0, y, 0.18), [c, d, b], 0.045, false, a);
  twice((side) => {
    for (const y of [-0.13, 0.25]) n.patch(side(hex(0.31, y, 0.17)), [d, c, b], 0.04, false, a);
  });
  for (const s of [-1, 1]) n.dot(s * 0.1, -0.86, 0.045, [n.look.ink], b);
};

const drawFish: Animal = (n, [a, b, c, d]) => {
  n.patch([[-0.42, 0, 1], [-0.68, -0.18], [-0.98, -0.5, 1], [-0.86, 0.0], [-0.98, 0.5, 1], [-0.68, 0.18]], [b, d, a], 0.055, true);
  n.patch([[0.3, -0.42, 1], [0.12, -0.74], [-0.3, -0.76, 1], [-0.22, -0.52], [-0.34, -0.3, 1]], [c, b], 0.05, true);
  n.patch([[0.16, 0.44, 1], [0.0, 0.76], [-0.28, 0.72, 1], [-0.2, 0.36, 1]], [c, b], 0.05, true);
  n.patch([[0.98, 0.02], [0.78, -0.3], [0.38, -0.5], [-0.08, -0.44], [-0.44, -0.16], [-0.6, 0], [-0.44, 0.16], [-0.08, 0.46], [0.38, 0.52], [0.78, 0.32]], [a, c, a], 0.055, true);
  n.slit([[0.42, -0.36], [0.3, 0.0], [0.42, 0.38]], d, 0.045, a);
  for (const [x, long] of [[0.16, 0.27], [0.0, 0.25], [-0.16, 0.18], [-0.31, 0.1]] as const) n.slit([[x, -long], [x - 0.1, 0], [x, long]], [b, d, c, b][Math.round((0.16 - x) / 0.16)], 0.05, a);
  n.dot(0.63, -0.12, 0.13, [d, b, n.look.ink], a);
  n.slit([[0.92, 0.12], [0.76, 0.14], [0.66, 0.1]], n.look.ink, 0.025, a);
};

const drawFrog: Animal = (n, [a, b, c, d]) => {
  twice((side) => {
    n.room(side(circle(0.82, 0.92, 0.14)));
    n.room(side(circle(0.88, -0.8, 0.16)));
    n.patch(side(ribbon([[0.26, 0.34], [0.62, 0.14], [0.86, 0.36], [0.6, 0.62], [0.72, 0.86]], [0.26, 0.25, 0.19, 0.15, 0.1], 5)), [b, d, b], 0.04, true);
    for (const a2 of [0.0, 0.7, 1.4]) n.patch(side(ribbon([[0.7, 0.84], [0.74 + Math.cos(a2) * 0.1, 0.86 + Math.sin(a2) * 0.09], [0.74 + Math.cos(a2) * 0.2, 0.86 + Math.sin(a2) * 0.16]], [0.07, 0.05, 0.08], 3)), [b], 0);
    n.patch(side(ribbon([[0.3, -0.2], [0.62, -0.3], [0.68, -0.58], [0.84, -0.74]], [0.2, 0.16, 0.12, 0.08], 5)), [b, d], 0.035, true);
    for (const a2 of [-1.5, -0.8, -0.1]) n.patch(side(ribbon([[0.8, -0.72], [0.82 + Math.cos(a2) * 0.1, -0.74 + Math.sin(a2) * 0.1], [0.82 + Math.cos(a2) * 0.18, -0.74 + Math.sin(a2) * 0.17]], [0.07, 0.05, 0.08], 3)), [b], 0);
  });
  n.patch([[0, -0.86], [0.28, -0.76], [0.42, -0.5], [0.36, -0.24], [0.42, 0.14], [0.3, 0.52], [0, 0.7], [-0.3, 0.52], [-0.42, 0.14], [-0.36, -0.24], [-0.42, -0.5], [-0.28, -0.76]], [a, c, a], 0.055, true);
  twice((side, s) => {
    n.dot(s * 0.27, -0.64, 0.15, [d, b, n.look.ink], a);
    n.slit(side([[0.18, -0.24], [0.24, 0.06], [0.14, 0.4]]), d, 0.05, a);
  });
  n.patch([[0, -0.3, 1], [0.1, -0.1], [0, 0.1, 1], [-0.1, -0.1]], [b, c], 0.04, false, a);
  n.patch([[0, 0.16, 1], [0.08, 0.32], [0, 0.5, 1], [-0.08, 0.32]], [b, c], 0.035, false, a);
  n.slit([[-0.14, -0.72], [0, -0.68], [0.14, -0.72]], n.look.ink, 0.022, a);
};

function sewCat(n: Needle, x: number, y: number, k: number, [a, b, c, d]: readonly string[], small: boolean) {
  const at = (points: readonly Pt[]): Pt[] => points.map(([px, py, q]) => [x + px * k, y + py * k, q]);
  n.patch(at(ribbon([[0.3, 0.62], [0.68, 0.66], [0.82, 0.3], [0.62, 0.02], [0.72, -0.18]], [0.16, 0.18, 0.18, 0.16, 0.08], 5)), [b, d], 0.045 * k, true);
  n.patch(at([[-0.22, -0.2], [0.22, -0.2], [0.42, 0.16], [0.46, 0.6], [0.36, 0.8, 1], [-0.36, 0.8, 1], [-0.46, 0.6], [-0.42, 0.16]]), small ? [a, c] : [a, b, a], 0.06 * k, true);
  n.patch(at([[-0.4, -0.94, 1], [-0.2, -0.78], [0.2, -0.78], [0.4, -0.94, 1], [0.46, -0.5], [0.34, -0.18], [0, -0.06], [-0.34, -0.18], [-0.46, -0.5]]), small ? [a, c, a] : [a, c, a], 0.055 * k, true);
  for (const s of [-1, 1]) {
    n.patch(at([[s * 0.33, -0.8, 1], [s * 0.22, -0.68], [s * 0.37, -0.6, 1]]), [d], 0, false, a);
    n.patch(at([[s * 0.06, -0.44, 1], [s * 0.18, -0.55], [s * 0.32, -0.46, 1], [s * 0.18, -0.38]]), [d], 0, false, a);
    n.dot(x + s * 0.19 * k, y - 0.465 * k, 0.045 * k, [n.look.ink], d);
    if (!small) for (const dy of [0, 0.08]) n.slit(at([[s * 0.16, -0.26 + dy * 0.6], [s * 0.36, -0.3 + dy * 1.3]]), n.look.ink, 0.016 * k, a);
  }
  n.patch(at([[-0.07, -0.34, 1], [0.07, -0.34, 1], [0, -0.25, 1]]), [b], 0, false, a);
  n.slit(at([[-0.11, -0.2], [-0.05, -0.17], [0, -0.215, 1], [0.05, -0.17], [0.11, -0.2]]), n.look.ink, 0.018 * k, a);
}

const drawCats: Animal = (n, [a, b, c, d]) => {
  n.room([[0, 0], [0.62, 0.02], [0.74, 0.3], [0.6, 0.9], [-0.6, 0.9], [-0.56, 0.3]]);
  sewCat(n, 0, -0.1, 0.98, [a, b, c, d], false);
  // The kittens sit in front, each in a cloth of its own
  n.patch([[-0.2, 0.1], [0.2, 0.1], [0.24, 0.36], [0, 0.48], [-0.24, 0.36]].map(([x, y]): Pt => [x, y]), [c, d, b], 0.05, false, a);
  sewCat(n, -0.36, 0.56, 0.46, [b, a, d, c], true);
  sewCat(n, 0.22, 0.6, 0.46, [d, c, a, b], true);
};

const drawCrab: Animal = (n, [a, b, c, d]) => {
  n.room([[0, -0.6, 1], [0.36, -0.52, 1], [0.56, -0.24], [0.9, 0.12], [0.86, 0.44], [0.7, 0.68], [0.52, 0.48], [0.2, 0.56], [-0.2, 0.56], [-0.52, 0.48], [-0.7, 0.68], [-0.86, 0.44], [-0.9, 0.12], [-0.56, -0.24], [-0.36, -0.52, 1]]);
  twice((side) => {
    for (const [i, y] of [-0.02, 0.2, 0.4].entries()) n.patch(side(ribbon([[0.44, y], [0.74 - i * 0.04, y - 0.08 + i * 0.06], [0.94 - i * 0.1, y + 0.16 + i * 0.08]], [0.13, 0.1, 0.04], 5)), [b, d], 0.03, true);
    n.patch(side(ribbon([[0.36, -0.2], [0.62, -0.36], [0.6, -0.6]], [0.16, 0.14, 0.12], 5)), [b], 0, true);
    n.patch(side([[0.52, -0.56, 1], [0.34, -0.78], [0.5, -1.0, 1], [0.56, -0.8], [0.7, -0.76, 1], [0.76, -1.0, 1], [0.92, -0.76], [0.76, -0.52]]), [a, d, b], 0.05, true);
    n.patch(side(ribbon([[0.14, -0.3], [0.17, -0.54]], [0.07, 0.06], 3)), [a], 0, true);
    n.patch(side(circle(0.17, -0.58, 0.09)), [d], 0, true);
  });
  n.patch([[0, -0.38], [0.4, -0.3], [0.64, -0.02], [0.5, 0.36], [0.2, 0.52], [-0.2, 0.52], [-0.5, 0.36], [-0.64, -0.02], [-0.4, -0.3]], [a, c, d, a], 0.055, true);
  twice((side, s) => {
    n.dot(s * 0.17, -0.58, 0.04, [n.look.ink], d);
    n.patch(side([[0.1, 0.0], [0.28, -0.06], [0.34, 0.14], [0.14, 0.26]]), [b, c], 0.04, false, a);
  });
  n.slit([[-0.14, 0.34], [0, 0.4], [0.14, 0.34]], n.look.ink, 0.025, a);
};

const drawButterfly: Animal = (n, [a, b, c, d]) => {
  twice((side) => {
    n.patch(side(ribbon([[0.04, -0.4], [0.12, -0.7], [0.3, -0.88], [0.34, -0.78]], [0.04, 0.035, 0.05, 0.03], 5)), [b], 0, true);
    n.patch(side([[0.05, 0.08, 1], [0.44, 0.1], [0.78, 0.3], [0.72, 0.68], [0.5, 0.92, 1], [0.3, 0.7], [0.1, 0.42]]), [b, d, a, c], 0.06, true);
    n.patch(side([[0.05, 0.08, 1], [0.1, -0.34], [0.5, -0.76], [0.92, -0.78], [0.98, -0.4], [0.74, 0.0], [0.4, 0.14]]), [a, c, b, d], 0.065, true);
    n.patch(side([[0.38, -0.22], [0.54, -0.44], [0.72, -0.48], [0.66, -0.26], [0.5, -0.1]]), [c, d, a], 0.04, false, b);
  });
  n.patch([[0, -0.52], [0.1, -0.4], [0.07, -0.2], [0.1, 0.1], [0, 0.62, 1], [-0.1, 0.1], [-0.07, -0.2], [-0.1, -0.4]], [d], 0, true);
  for (const y of [-0.12, 0.02, 0.16, 0.3]) n.slit([[-0.05, y], [0.05, y]], a, 0.03, d);
};

const drawOwl: Animal = (n, [a, b, c, d]) => {
  for (const s of [-1, 1]) n.patch([[s * 0.06, 0.74, 1], [s * 0.3, 0.74, 1], [s * 0.38, 0.94, 1], [s * 0.18, 0.88, 1], [s * 0.02, 0.96, 1]], [d], 0, true);
  n.patch([[-0.56, -0.96, 1], [-0.28, -0.8], [0, -0.76], [0.28, -0.8], [0.56, -0.96, 1], [0.6, -0.4], [0.66, 0.2], [0.42, 0.72], [0, 0.86], [-0.42, 0.72], [-0.66, 0.2], [-0.6, -0.4]], [a, c, a], 0.055, true);
  n.patch([[-0.3, 0.04], [0.3, 0.04], [0.34, 0.4], [0, 0.7], [-0.34, 0.4]], [d, b, c], 0.05, false, a);
  twice((side, s) => {
    n.patch(side([[0.4, -0.12], [0.6, 0.1], [0.56, 0.44], [0.36, 0.64, 1], [0.38, 0.3]]), [b, d], 0.045, false, a);
    n.dot(s * 0.26, -0.4, 0.23, [b, d, c, n.look.ink], a);
  });
  n.patch([[-0.08, -0.26, 1], [0.08, -0.26, 1], [0, -0.04, 1]], [d], 0, false, a);
  for (const [x, y] of [[-0.12, 0.2], [0.12, 0.2], [0, 0.36]] as const) n.slit([[x - 0.07, y - 0.03], [x, y + 0.05], [x + 0.07, y - 0.03]], a, 0.028, b);
};

/** Small ones for the places in between. */
const drawFlower: Animal = (n, [a, b, c, d]) => {
  for (let i = 0; i < 6; i++) {
    const t = (i / 6) * TAU;
    const petal = ([[0.1, -0.12], [0.6, -0.3], [0.96, 0], [0.6, 0.3], [0.1, 0.12]] as const).map(([x, y]): Pt => [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t)]);
    n.patch(petal, [a, c, b], 0.09, true);
  }
  n.dot(0, 0, 0.3, [d, b], a);
};
const drawKitten: Animal = (n, c) => sewCat(n, 0, 0.1, 0.95, c, true);

const GREAT: readonly Animal[] = [drawBird, drawTurtle, drawCats, drawFish, drawFrog, drawOwl, drawCrab, drawButterfly];
const LITTLE: readonly Animal[] = [drawFish, drawBird, drawFlower, drawButterfly, drawKitten, drawTurtle];

interface Sewn { x: number; y: number; r: number; turn: number; way: 1 | -1; animal: Animal; colors: string[]; shapes: Pt[][]; reach: number }

// scheme-mode: ink-ground (the top cloth is the background when that is dark, otherwise a deep red or the darkest colour)
export const molaLayeredAnimals: PatternGenerator = {
  name: 'mola-layered-animals',
  displayName: 'Mola Layered Animals',
  description:
    'Birds, turtles, fish, frogs, owls and a cat with kittens cut from layers of bright cloth, with folded edges and tiny stitches; slits run around each animal and turn into a maze. Reverse applique, textile, folk art, San Blas.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const layers = Math.round(getParam(options, paramDefs, 'layers'));
    const slits = getParam(options, paramDefs, 'slits');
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
    const red = single ? lerpColor(base, ink, 0.55) : nearestHue(strong, 6);
    const ground = night ? bg : lerpColor(red, ink, single ? 0 : 0.34);
    // Every cloth below has to show in a narrow slit
    const lift = (color: string) => {
      let out = color;
      for (let i = 1; i <= 8 && contrastRatio(out, ground) < 1.75; i++) out = lerpColor(color, pale, i * 0.11);
      return out;
    };
    const others = single ? [0.42, 0.7, 0.95, 0.56, 0.82].map((t) => lerpColor(base, pale, t)) : withoutColor(strong, night ? bg : red);
    const cloths = [...new Set([...others, lerpColor(pale, '#ffffff', 0.15), ...(night && !single ? [red] : [])].map(lift))];
    const look: Look = {
      ground,
      fold: lerpColor(ground, pale, 0.18),
      thread: pale,
      ink: contrastRatio(ink, pale) > 6 ? ink : lerpColor(ink, '#000000', 0.5),
      pale,
      below: cloths,
    };

    ctx.save();
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, thin, ink, 0.0016);
    const [kindRoll, littleRoll, shiftX, shiftY] = rolls(place(0), 4);

    // ── Where the animals go ──
    const RING = { pitch: 0.031, wide: 0.0165 };
    const zone = 0.012 + layers * RING.pitch;
    const items: Sewn[] = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.105,
      tiers: [
        { radius: 0.215 * animalSize, jitter: 0.05 },
        { radius: 0.088 * animalSize, jitter: 0.12, fill: 0.85 },
      ],
    }).map((item) => {
      const [x, y, r] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit, item.r / unit];
      const own = rolls(item.rand, 6);
      const spot = Math.floor(x / 0.44) + 3 * Math.floor(y / 0.44);
      const great = item.tier === 0;
      const animal = great ? GREAT[wrapIndex(spot + Math.floor(kindRoll * 8), 8)] : pick(LITTLE, (own[0] + littleRoll) % 1);
      const from = Math.floor(own[1] * cloths.length);
      const step = own[2] < 0.5 ? 1 : cloths.length - 1;
      const picked: string[] = [];
      for (let k = 0; k < cloths.length && picked.length < 4; k++) {
        const color = cloths[wrapIndex(from + k * step, cloths.length)];
        if (picked.length === 0 || contrastRatio(color, picked[picked.length - 1]) > 1.12) picked.push(color);
      }
      while (picked.length < 4) picked.push(picked.length % 2 ? lerpColor(picked[0], ink, 0.45) : (picked[1] ?? pale));
      const free = animal === drawTurtle || animal === drawFrog || animal === drawCrab || animal === drawButterfly || animal === drawFlower;
      const turn = free ? (own[3] - 0.5) * (animal === drawButterfly || animal === drawCrab ? 0.9 : 2.4) : (own[3] - 0.5) * 0.3;
      const way = own[4] < 0.5 ? 1 : -1;
      const needle = new Needle(look, 1 / r);
      animal(needle, picked);
      const [cs, sn] = [Math.cos(turn) * r, Math.sin(turn) * r];
      const shapes = needle.outline.map((shape) => shape.map(([px, py, k]): Pt => [x + px * way * cs - py * sn, y + px * way * sn + py * cs, k]));
      return { x, y, r, turn, way, animal, colors: picked, shapes, reach: r * 1.12 } as Sewn;
    }).filter(({ x, y, reach }) => seen(x, y, reach + zone + 0.16));

    // ── The maze ──
    const s = mix(0.06, 0.032, slits);
    const wide = s * 0.4;
    const [i0, i1, j0, j1] = [Math.floor(-halfX / s) - 3, Math.ceil(halfX / s) + 3, Math.floor(-halfY / s) - 3, Math.ceil(halfY / s) + 3];
    const cols = i1 - i0 + 1;
    const taken = new Uint8Array(cols * (j1 - j0 + 1));
    const clear = zone + wide * 0.5 + 0.0135;
    const outlines = items.flatMap(({ shapes }) => shapes.map(flat));
    const span = clear / s;
    for (const line of outlines) {
      const crossed = new Map<number, number[]>();
      let last: readonly [number, number] = [1e9, 1e9];
      for (let k = 0, m = line.length - 1; k < line.length; m = k++) {
        const [ax, ay, bx, by] = [line[m][0] / s, line[m][1] / s, line[k][0] / s, line[k][1] / s];
        for (let j = Math.max(j0, Math.ceil(Math.min(ay, by))); j <= Math.min(j1, Math.ceil(Math.max(ay, by)) - 1); j++) {
          const hit = ax + ((bx - ax) * (j - ay)) / (by - ay);
          const row = crossed.get(j);
          if (row) row.push(hit);
          else crossed.set(j, [hit]);
        }
        const parts = Math.ceil(Math.hypot(bx - ax, by - ay) / 0.6);
        for (let q = 0; q < parts; q++) {
          const [px, py] = [mix(ax, bx, q / parts), mix(ay, by, q / parts)];
          if ((px - last[0]) ** 2 + (py - last[1]) ** 2 < 0.09) continue;
          last = [px, py];
          for (let j = Math.max(j0, Math.ceil(py - span)); j <= Math.min(j1, py + span); j++) {
            const half = Math.sqrt(span * span - (j - py) ** 2);
            for (let i = Math.max(i0, Math.ceil(px - half)); i <= Math.min(i1, px + half); i++) taken[(j - j0) * cols + i - i0] = 1;
          }
        }
      }
      for (const [j, row] of crossed) {
        row.sort((a, b) => a - b);
        for (let k = 0; k + 1 < row.length; k += 2) for (let i = Math.max(i0, Math.ceil(row[k])); i <= Math.min(i1, row[k + 1]); i++) taken[(j - j0) * cols + i - i0] = 1;
      }
    }
    // Scraps of cloth lie under the maze; a slit never runs from one scrap to the next
    const SCRAP = 0.27;
    const scraps = new Map<number, [number, number, number]>();
    const scrapOf = (px: number, py: number) => {
      const [cx, cy] = [Math.floor(px / SCRAP), Math.floor(py / SCRAP)];
      let best: [number, number, number] = [9, 0, 0];
      for (let b = cy - 1; b <= cy + 1; b++) {
        for (let a = cx - 1; a <= cx + 1; a++) {
          const key = a * 65536 + b;
          let own = scraps.get(key);
          if (!own) scraps.set(key, (own = rolls(place(1, a, b), 3) as [number, number, number]));
          const d = Math.max(Math.abs((a + own[0]) * SCRAP - px), Math.abs((b + own[1]) * SCRAP - py));
          if (d < best[0]) best = [d, key, Math.floor(own[2] * cloths.length)];
        }
      }
      return best;
    };
    const scrapAt = new Map<number, [number, number, number]>();
    const scrap = (i: number, j: number) => {
      const at = (j - j0) * cols + i - i0;
      let own = scrapAt.get(at);
      if (!own) scrapAt.set(at, (own = scrapOf(i * s, j * s)));
      return own;
    };
    const paths: { lines: [number, number, number, number][]; dots: [number, number][] }[] = cloths.map(() => ({ lines: [], dots: [] }));
    const joined = new Set<number>();
    const STEPS = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;
    const isFree = (i: number, j: number) => i >= i0 && i <= i1 && j >= j0 && j <= j1 && !taken[(j - j0) * cols + i - i0];
    for (let j = j0 + 1; j < j1; j++) {
      for (let i = i0 + 1; i < i1; i++) {
        if (!isFree(i, j)) continue;
        const [roll, bend] = rolls(place(2, i, j), 2);
        const [, home, color] = scrap(i, j);
        // Every knot of the net reaches for one neighbour, so the slits branch and turn but never close
        const first = Math.floor(roll * 4);
        for (let k = 0; k < 4; k++) {
          const [di, dj] = STEPS[(first + k * (bend < 0.5 ? 1 : 3)) % 4];
          if (!isFree(i + di, j + dj) || scrap(i + di, j + dj)[1] !== home) continue;
          const at = (j - j0) * cols + i - i0;
          joined.add(at);
          joined.add(at + di + dj * cols);
          paths[color].lines.push([i * s, j * s, (i + di) * s, (j + dj) * s]);
          break;
        }
      }
    }
    for (let j = j0 + 1; j < j1; j++) for (let i = i0 + 1; i < i1; i++) if (isFree(i, j) && !joined.has((j - j0) * cols + i - i0)) paths[scrap(i, j)[2]].dots.push([i * s, j * s]);
    const strokeAll = (list: (typeof paths)[number], color: string, thick: number, dx = 0, dy = 0) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(thick, thin * 0.9);
      ctx.beginPath();
      for (const [ax, ay, bx, by] of list.lines) {
        ctx.moveTo(ax + dx, ay + dy);
        ctx.lineTo(bx + dx, by + dy);
      }
      for (const [x, y] of list.dots) {
        ctx.moveTo(x + dx - s * 0.12, y + dy);
        ctx.lineTo(x + dx + s * 0.12, y + dy);
      }
      ctx.stroke();
    };
    const sewn = STITCH.gap > thin * 3.4;
    paths.forEach((list, k) => {
      const color = cloths[k];
      if (sewn) {
        ctx.lineCap = 'butt';
        ctx.setLineDash([STITCH.thick, STITCH.gap - STITCH.thick]);
        ctx.lineDashOffset = -STITCH.gap * 0.4;
        strokeAll(list, lerpColor(ground, pale, 0.5), wide + (FOLD + STITCH.long) * 2);
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
        ctx.lineCap = 'round';
      }
      if (wide > thin * 3) strokeAll(list, look.fold, wide + FOLD * 2);
      strokeAll(list, wide > thin * 3 ? lerpColor(color, ink, 0.5) : color, wide);
      if (wide > thin * 3) strokeAll(list, color, wide * 0.8, wide * 0.05, wide * 0.09);
    });

    // ── The slits that follow the animals; where two of them meet, they run together ──
    const around = (color: string, far: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(far * 2, thin);
      for (const { shapes } of items) {
        ctx.beginPath();
        for (const shape of shapes) trace(ctx, shape);
        ctx.stroke();
      }
    };
    const folded = FOLD > thin * 0.9;
    // One stitch across the edge of the cloth every few steps along the line that keeps `far` from the animals
    const REACH = zone + 0.03;
    const cell = REACH / 4;
    const buckets = new Map<number, [number, number][]>();
    const bucket = (px: number, py: number) => Math.floor(px / cell) * 65536 + Math.floor(py / cell);
    for (const line of sewn ? outlines : []) {
      line.forEach(([ax, ay], i) => {
        const [bx, by] = line[wrapIndex(i + 1, line.length)];
        const parts = Math.ceil(Math.hypot(bx - ax, by - ay) / 0.006);
        for (let k = 0; k < parts; k++) {
          const at: [number, number] = [mix(ax, bx, k / parts), mix(ay, by, k / parts)];
          const key = bucket(...at);
          const own = buckets.get(key);
          if (own) own.push(at);
          else buckets.set(key, [at]);
        }
      });
    }
    const isClear = (px: number, py: number, far: number) => {
      const wideCells = Math.ceil(far / cell);
      for (let b = -wideCells; b <= wideCells; b++) {
        for (let a = -wideCells; a <= wideCells; a++) {
          const own = buckets.get(bucket(px + a * cell, py + b * cell));
          if (own) for (const [x, y] of own) if ((x - px) ** 2 + (y - py) ** 2 < far * far * 0.95) return false;
        }
      }
      return true;
    };
    const hem = (far: number) => {
      ctx.beginPath();
      for (const line of outlines) {
        const n = line.length;
        const area = line.reduce((sum, [ax, ay], i) => sum + ax * line[wrapIndex(i + 1, n)][1] - line[wrapIndex(i + 1, n)][0] * ay, 0);
        const out = area > 0 ? 1 : -1;
        const angle = (i: number) => {
          const [[ax, ay], [bx, by]] = [line[wrapIndex(i, n)], line[wrapIndex(i + 1, n)]];
          return Math.atan2(-(bx - ax) * out, (by - ay) * out);
        };
        let left = STITCH.gap / 2;
        const put = (px: number, py: number, turn: number) => {
          const [nx, ny] = [Math.cos(turn), Math.sin(turn)];
          if (!isClear(px + nx * far, py + ny * far, far)) return;
          ctx.moveTo(px + nx * far, py + ny * far);
          ctx.lineTo(px + nx * (far + STITCH.long), py + ny * (far + STITCH.long));
        };
        for (let i = 0; i < n; i++) {
          const [[ax, ay], [bx, by]] = [line[i], line[wrapIndex(i + 1, n)]];
          const long = Math.hypot(bx - ax, by - ay);
          const turn = angle(i);
          for (; left < long; left += STITCH.gap) put(mix(ax, bx, left / long), mix(ay, by, left / long), turn);
          left -= long;
          const bend = Math.atan2(Math.sin(angle(i + 1) - turn), Math.cos(angle(i + 1) - turn));
          if (bend * out <= 0) continue;
          const arc = Math.abs(bend) * far;
          for (; left < arc; left += STITCH.gap) put(bx, by, turn + (left / arc) * bend);
          left -= arc;
        }
      }
      ctx.strokeStyle = lerpColor(ground, pale, 0.55);
      ctx.lineWidth = STITCH.thick;
      ctx.lineCap = 'butt';
      ctx.stroke();
      ctx.lineCap = 'round';
    };
    const clearest = [...cloths].sort((a, b) => contrastRatio(b, ground) - contrastRatio(a, ground)).slice(0, 4);
    const rings = Array.from({ length: layers }, (_, k) => clearest[wrapIndex(Math.floor(shiftX * 7) + k * (shiftY < 0.5 ? 1 : 3), clearest.length)]);
    for (let k = layers; k >= 1; k--) {
      const far = k * RING.pitch;
      if (sewn) hem(far + FOLD);
      if (folded) {
        around(look.fold, far + FOLD);
        around(lerpColor(rings[k - 1], ink, 0.5), far);
      }
      around(rings[k - 1], far - (folded ? RING.wide * 0.16 : 0));
      if (folded) around(look.fold, far - RING.wide);
      around(ground, far - RING.wide - FOLD);
    }
    ctx.fillStyle = ground;
    for (const { shapes } of items) {
      for (const shape of shapes) {
        ctx.beginPath();
        trace(ctx, shape);
        ctx.fill();
      }
    }
    for (const { x, y, r, turn, way, animal, colors, reach } of items) {
      if (!seen(x, y, reach)) continue;
      pen.in(x, y, r * way, r, turn, (p) => animal(new Needle(look, 1 / r, p), colors));
    }
    ctx.restore();
  },
};
