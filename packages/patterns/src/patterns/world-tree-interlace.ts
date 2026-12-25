import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'weave', label: 'Weave (loops in a branch)', min: 4, max: 9, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'creatures', label: 'Creatures', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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

// ── Strands ──

interface Strand {
  x: Float64Array;
  y: Float64Array;
  nx: Float64Array;
  ny: Float64Array;
  /** The width at each sample. */
  w: Float64Array;
  last: number;
  tone: StrandTone;
  /** What the strand turns into at its last sample. */
  end: 'bite' | 'leaf' | 'root' | 'open';
}

interface StrandTone { base: string; light: string; line: string }
interface Stretch { strand: number; from: number; to: number; at: number; over: boolean }
interface Leaf { x: number; y: number; turn: number; size: number; kind: number }
interface Loop { x: number; y: number; r: number }
interface Tree { strands: Strand[]; stretches: Stretch[]; leaves: Leaf[]; loops: Loop[] }

const CELL = { w: 1.36, h: 1.16 };
/** The height at which the roots of neighbours run into each other. */
const JOINT = 0.44;
/** The surface of the earth. */
const GRASS = 0.27;
const STEP = 0.008;

function smooth(points: readonly Pt[], per = 10): Pt[] {
  const dense: Pt[] = [];
  const at = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let s = 0; s < per; s++) {
      const t = s / per;
      const curve = (axis: 0 | 1) =>
        0.5 * (2 * p1[axis] + (p2[axis] - p0[axis]) * t + (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * t * t + (3 * p1[axis] - p0[axis] - 3 * p2[axis] + p3[axis]) * t ** 3);
      dense.push([curve(0), curve(1)]);
    }
  }
  dense.push(points[points.length - 1]);
  return dense;
}

/** Even samples along a path. `width` gets the place along the path, 0 to 1. */
function makeStrand(path: readonly Pt[], width: (t: number) => number, tone: StrandTone, end: Strand['end']): Strand {
  const lengths = [0];
  for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const total = lengths[lengths.length - 1];
  const last = Math.max(8, Math.round(total / STEP));
  const make = () => new Float64Array(last + 1);
  const s: Strand = { x: make(), y: make(), nx: make(), ny: make(), w: make(), last, tone, end };
  let k = 1;
  for (let j = 0; j <= last; j++) {
    const at = (j / last) * total;
    while (k < path.length - 1 && lengths[k] < at) k++;
    const t = (at - lengths[k - 1]) / (lengths[k] - lengths[k - 1] || 1);
    s.x[j] = mix(path[k - 1][0], path[k][0], t);
    s.y[j] = mix(path[k - 1][1], path[k][1], t);
    s.w[j] = width(j / last);
  }
  // Rubs out the corners where two pieces of a path meet
  for (let round = 0; round < 3; round++) {
    for (const list of [s.x, s.y]) {
      const old = Float64Array.from(list);
      for (let j = 1; j < last; j++) {
        const reach = Math.min(4, j, last - j);
        let sum = 0;
        for (let i = -reach; i <= reach; i++) sum += old[j + i];
        list[j] = sum / (reach * 2 + 1);
      }
    }
  }
  for (let j = 0; j <= last; j++) {
    const [a, b] = [Math.max(0, j - 1), Math.min(last, j + 1)];
    const long = Math.hypot(s.x[b] - s.x[a], s.y[b] - s.y[a]) || 1;
    s.nx[j] = -(s.y[b] - s.y[a]) / long;
    s.ny[j] = (s.x[b] - s.x[a]) / long;
  }
  return s;
}

/** Finds where strands cross and decides who is on top, so that every strand goes over and under in turn. */
function weave(strands: readonly Strand[]): Stretch[] {
  const crossings: { at: [number, number]; strands: [number, number]; over?: 0 | 1 }[] = [];
  for (let a = 0; a < strands.length; a++) {
    for (let b = a; b < strands.length; b++) {
      const [s, t] = [strands[a], strands[b]];
      for (let i = 0; i < s.last; i++) {
        const [x1, y1, x2, y2] = [s.x[i], s.y[i], s.x[i + 1], s.y[i + 1]];
        for (let j = a === b ? i + 6 : 0; j < t.last; j++) {
          const [x3, y3] = [t.x[j], t.y[j]];
          const gap = Math.max(Math.abs(x3 - x1), Math.abs(y3 - y1)) / STEP;
          if (gap > 3) {
            // The next samples cannot be nearer than this
            j += Math.floor(gap * 0.9) - 2;
            continue;
          }
          const [x4, y4] = [t.x[j + 1], t.y[j + 1]];
          const d = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);
          if (Math.abs(d) < 1e-12) continue;
          const u = ((x3 - x1) * (y4 - y3) - (y3 - y1) * (x4 - x3)) / d;
          const v = ((x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)) / d;
          if (u >= 0 && u < 1 && v >= 0 && v < 1) crossings.push({ at: [i + u, j + v], strands: [a, b] });
        }
      }
    }
  }
  const visits = strands.map((_, index) =>
    crossings
      .flatMap((crossing) => ([0, 1] as const).filter((side) => crossing.strands[side] === index).map((side) => ({ crossing, side, at: crossing.at[side] })))
      .sort((p, q) => p.at - q.at),
  );
  // Follow each strand from a crossing that is settled already, so the turns fit together
  const waiting = new Set(strands.keys());
  while (waiting.size > 0) {
    let [next, most] = [-1, -1];
    for (const index of waiting) {
      const settled = visits[index].filter(({ crossing }) => crossing.over !== undefined).length;
      if (settled > most) [next, most] = [index, settled];
    }
    waiting.delete(next);
    const list = visits[next];
    const anchor = Math.max(0, list.findIndex(({ crossing }) => crossing.over !== undefined));
    const first = list[anchor];
    for (const way of [1, -1]) {
      let over = first?.crossing.over === undefined || first.crossing.over === first.side;
      for (let k = anchor; k >= 0 && k < list.length; k += way) {
        const { crossing, side } = list[k];
        if (crossing.over === undefined) crossing.over = over ? side : ((1 - side) as 0 | 1);
        over = crossing.over !== side;
      }
    }
  }
  return strands.flatMap((strand, index) => {
    const list = visits[index];
    if (list.length === 0) return [{ strand: index, from: 0, to: strand.last, at: -1, over: false }];
    return list.map(({ crossing, side, at }, k) => ({
      strand: index,
      from: k === 0 ? 0 : Math.floor((list[k - 1].at + at) / 2),
      to: k === list.length - 1 ? strand.last : Math.floor((at + list[k + 1].at) / 2),
      at,
      over: crossing.over === side,
    }));
  });
}

// ── The tree ──

const PITCH = 0.052;
const [TRUNK_TOP, TRUNK_FOOT] = [0.0, 0.25];

/** Two strands that swing around a line, so that round loops open between their crossings. */
function pairAround(line: readonly Pt[], loops: number, widest: number, narrow: number): { sides: [Pt[], Pt[]]; loops: Loop[] } {
  const guide = makeStrand(smooth(line, 12), () => 0, { base: '', light: '', line: '' }, 'open');
  const reach = (t: number) => mix(PITCH / 2, mix(widest, narrow, t), Math.min(1, t / 0.13));
  const turns = [0];
  for (let j = 1; j <= guide.last; j++) turns.push(turns[j - 1] + 1 / Math.max(reach(j / guide.last), narrow * 0.8));
  const scale = (loops + 0.5) / turns[guide.last];
  const sides: [Pt[], Pt[]] = [[], []];
  const centres: Loop[] = [];
  let next = 1;
  for (let j = 0; j <= guide.last; j++) {
    const q = turns[j] * scale;
    const swing = (Math.tanh(1.7 * Math.cos(Math.PI * q)) / Math.tanh(1.7)) * reach(j / guide.last);
    sides[0].push([guide.x[j] + guide.nx[j] * swing, guide.y[j] + guide.ny[j] * swing]);
    sides[1].push([guide.x[j] - guide.nx[j] * swing, guide.y[j] - guide.ny[j] * swing]);
    if (q >= next) {
      centres.push({ x: guide.x[j], y: guide.y[j], r: reach(j / guide.last) });
      next++;
    }
  }
  return { sides, loops: centres };
}

/** The six places of the plaited trunk, followed from top to foot. */
function plait(slot: number): { path: Pt[]; foot: number } {
  const swaps = 5;
  const path: Pt[] = [];
  let at = slot;
  for (let s = 0; s < swaps; s++) {
    const pairs = s % 2 === 0;
    const partner = (at % 2 === 0) === pairs ? at + 1 : at - 1;
    const to = partner < 0 || partner > 5 ? at : partner;
    for (let i = 0; i < 6; i++) {
      const t = i / 6;
      const ease = t * t * (3 - 2 * t);
      path.push([(mix(at, to, ease) - 2.5) * PITCH, mix(TRUNK_TOP, TRUNK_FOOT, (s + t) / swaps)]);
    }
    at = to;
  }
  path.push([(at - 2.5) * PITCH, TRUNK_FOOT]);
  return { path, foot: at };
}

const CROWNS: readonly (readonly Pt[])[] = [
  // Out along the bottom, over the top and in
  [[0.13, 0.0], [0.155, -0.06], [0.27, -0.105], [0.44, -0.1], [0.57, -0.19], [0.59, -0.36], [0.48, -0.5], [0.32, -0.5], [0.225, -0.4], [0.215, -0.3]],
  // Up beside the trunk, out over the top and back in from below
  [[0.13, 0.0], [0.165, -0.1], [0.2, -0.26], [0.245, -0.41], [0.36, -0.515], [0.51, -0.48], [0.595, -0.34], [0.565, -0.185], [0.45, -0.1], [0.33, -0.12]],
];
/** The large round place that a branch leaves open in its middle. */
const EYE: Loop = { x: 0.402, y: -0.305, r: 0.112 };
const ROOTS: readonly (readonly Pt[])[] = [
  [[0.026, 0.25], [0.05, 0.31], [0.02, 0.4], [-0.09, 0.45], [-0.2, 0.43], [-0.27, 0.35], [-0.35, 0.33]],
  [[0.078, 0.25], [0.11, 0.33], [0.17, 0.45], [0.29, 0.5], [0.39, 0.45], [0.4, 0.36], [0.47, 0.31]],
  [[0.13, 0.25], [0.17, 0.295], [0.27, 0.35], [0.4, 0.4], [0.51, JOINT], [0.54, JOINT]],
];

function makeTree(design: number, loops: number, tones: readonly StrandTone[], serpent: StrandTone, joint: StrandTone): Tree {
  const flip = (points: readonly Pt[]): Pt[] => points.map(([x, y, c]) => [-x, y, c]);
  const fat = 0.043;
  const crown = pairAround(CROWNS[design], loops, 0.084, 0.056);
  const heart = pairAround([[0, 0.0], [0, -0.1], [0, -0.25], [0, -0.4], [0, -0.5]], 3, design === 0 ? 0.078 : 0.066, design === 0 ? 0.062 : 0.07);
  // At the top the two strands of the middle part and bow over the root of the trees above
  const top: Pt[] = [[0.09, -0.57], [0.125, -0.66], [0.15, -0.76], [0.225, -0.8], [0.265, -0.755]];
  const strands: Strand[] = [];
  for (const side of [1, -1] as const) {
    const turn = (points: readonly Pt[]) => (side === 1 ? [...points] : flip(points));
    // Slots 5, 4 and 3 on the right of the trunk; their mirror images on the left
    for (const [slot, tone] of [[5, 0], [4, 1], [3, 2]] as const) {
      const above = slot === 3 ? heart.sides[heart.sides[0][0][0] > 0 ? 0 : 1] : crown.sides[crown.sides[0][0][0] > crown.sides[1][0][0] === (slot === 5) ? 0 : 1];
      const { path, foot } = plait(slot);
      const [rootOf, mirrored] = foot > 2 ? [foot - 3, false] : [2 - foot, true];
      const root = ROOTS[rootOf];
      const below = smooth(mirrored ? flip(root) : root, 10);
      const up = [...above].reverse();
      if (slot === 4) up.unshift(...biteOf(above));
      const tip = slot === 3 ? smooth([above[above.length - 1], ...(above[above.length - 1][0] > 0 ? top : flip(top))], 10).reverse() : [];
      const whole = turn([...tip, ...up, ...path.slice(1, -1), ...below]);
      // Drawn from the root to the crown, so that the end of the strand is up in the tree
      whole.reverse();
      strands.push(makeStrand(whole, (t) => fat * (rootOf === 2 ? mix(0.92, 0.6, t) : t < 0.12 ? mix(0.25, 1, t / 0.12) : mix(1.05, slot === 3 ? 0.72 : 0.55, t)), tones[tone], slot === 5 ? 'leaf' : 'bite'));
    }
  }
  // The root that joins the trees above
  const y = JOINT - CELL.h;
  strands.push(makeStrand(smooth([[-0.14, y], [-0.07, y + 0.003], [0.07, y + 0.003], [0.14, y]], 8), () => fat * 0.92, joint, 'open'));
  strands.push(makeStrand(smooth([[-0.5, 0.5], [-0.42, 0.51], [-0.33, 0.45], [-0.27, 0.42], [-0.2, 0.5], [-0.1, 0.52], [-0.02, 0.47], [0.05, 0.39], [0.13, 0.36], [0.22, 0.4], [0.27, 0.45], [0.36, 0.52], [0.46, 0.5], [0.5, 0.44], [0.475, 0.38]], 10), (t) => 0.034 * Math.min(1, 0.16 + t * 2.4), serpent, 'bite'));

  const taken = (x: number, y0: number) =>
    strands.some((s) => {
      for (let j = 0; j <= s.last; j++) {
        const gap = Math.hypot(s.x[j] - x, s.y[j] - y0) - 0.03;
        if (gap < 0) return true;
        j += Math.floor((gap / STEP) * 0.9);
      }
      return false;
    });
  const leaves: Leaf[] = [];
  strands.forEach((s, k) => {
    if (s.end === 'open' || k === strands.length - 1) return;
    let count = k;
    for (let j = 6; j < s.last - 3; j += 7) {
      if (s.y[j] > -0.03) continue;
      const side = count++ % 2 ? 1 : -1;
      const size = 0.075 + (0.025 * ((count * 7) % 5)) / 4;
      const turn = Math.atan2(s.ny[j] * side + s.nx[j] * 0.5, s.nx[j] * side - s.ny[j] * 0.5);
      const [tx, ty] = [s.x[j] + Math.cos(turn) * (size + 0.012), s.y[j] + Math.sin(turn) * (size + 0.012)];
      if (taken(tx, ty) || Math.hypot(Math.abs(tx) - EYE.x, ty - EYE.y) < EYE.r) continue;
      leaves.push({ x: s.x[j], y: s.y[j], turn, size, kind: count });
    }
  });
  const both = [...crown.loops, EYE];
  return { strands, stretches: weave(strands), leaves, loops: [...both, ...both.map((l) => ({ ...l, x: -l.x })), ...heart.loops] };
}

/** Leads the end of a strand on, across its partner, so that the head at its tip can bite the next branch. */
function biteOf(path: readonly Pt[]): Pt[] {
  const [a, b] = [path[path.length - 6], path[path.length - 1]];
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [[b[0] + ((b[0] - a[0]) / long) * 0.03, b[1] + ((b[1] - a[1]) / long) * 0.03]];
}

interface Look {
  ground: string;
  /** The shade of the crown and the earth, which lie behind the strands. */
  mass: string;
  soil: string;
  ink: string;
  pale: string;
  red: string;
  gold: string;
  green: string;
  leaf: string;
  blue: string;
  snow: string;
  furs: string[];
}

function drawStretch(ctx: Ctx, tree: Tree, piece: Stretch, look: Look, thin: number) {
  const s = tree.strands[piece.strand];
  const skip = Math.max(1, Math.floor((thin * 3) / STEP));
  const side = (from: number, to: number, a: number, add: number) => {
    for (let j = from; ; j = Math.min(to, j + skip)) {
      const r = s.w[j] * a + add * Math.sign(a);
      ctx.lineTo(s.x[j] + s.nx[j] * r, s.y[j] + s.ny[j] * r);
      if (j === to) break;
    }
  };
  const band = (from: number, to: number, a: number, b: number, add: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    side(from, to, a, add);
    for (let j = to; ; j = Math.max(from, j - skip)) {
      const r = s.w[j] * b + add * Math.sign(b);
      ctx.lineTo(s.x[j] + s.nx[j] * r, s.y[j] + s.ny[j] * r);
      if (j === from) break;
    }
    ctx.closePath();
    ctx.fill();
  };
  const from = Math.max(0, piece.from - 1);
  const to = Math.min(s.last, piece.to + 1);
  const rim = Math.max(0.0032, thin * 0.8);
  if (piece.over) {
    const reach = Math.ceil((s.w[from] * 0.95) / STEP);
    const y = s.y[Math.round(piece.at)];
    band(Math.max(from, Math.floor(piece.at) - reach), Math.min(to, Math.ceil(piece.at) + reach), 0.5, -0.5, rim + 0.005, y < 0.02 && y > -0.56 ? look.mass : y > GRASS + 0.04 ? look.soil : look.ground);
  }
  band(from, to, 0.5, -0.5, rim, s.tone.line);
  // Runs a little further than its outline, so that no seam shows where two stretches meet
  const [start, stop] = [Math.max(0, from - skip - 1), Math.min(s.last, to + skip + 1)];
  band(start, stop, 0.5, -0.5, 0, s.tone.base);
  if (s.w[(from + to) >> 1] >= thin * 5) band(start, stop, 0.24, -0.02, 0, s.tone.light);
}

function drawLeaf(p: Pen, leaf: Leaf, look: Look) {
  const tone = [look.green, look.leaf, look.green, look.gold][leaf.kind % 4];
  p.in(leaf.x, leaf.y, leaf.size, leaf.size, leaf.turn, (l) => {
    l.form([[0, 0, 1], [0.3, -0.3], [0.72, -0.24], [1.08, 0.02, 1], [0.7, 0.24], [0.3, 0.26]], tone);
    if (l.fine < 0.12) l.line([[0.06, 0], [0.5, -0.03], [0.9, 0.01]], lerpColor(tone, look.ground, 0.55), 0.05);
  });
}

/** A beast's head at the end of a strand, one strand wide, looking along x. */
function drawHead(p: Pen, tone: StrandTone, look: Look) {
  p.form([[-0.5, 0.42, 1], [0.1, 0.5], [0.7, 0.62], [1.5, 0.75], [1.72, 0.5, 1], [1.2, 0.42], [0.55, 0.16, 1]], tone.base, tone.line);
  p.form([[-0.3, -0.5, 1], [-0.7, -1.0], [-1.45, -1.05, 1], [-1.05, -0.72], [-0.75, -0.3, 1]], tone.light, tone.line);
  p.form([[-0.55, 0.5, 1], [-0.6, -0.42], [0.05, -0.92], [0.85, -0.86], [1.5, -0.7], [2.0, -0.72], [2.15, -0.35], [1.95, 0.0, 1], [1.66, -0.2], [1.05, -0.16], [0.55, 0.12], [0.35, 0.42, 1]], tone.base, tone.line);
  p.fill([[1.25, -0.16, 1], [1.5, -0.2, 1], [1.4, 0.1, 1]], look.snow);
  p.form([[0.12, -0.4], [0.42, -0.66], [0.86, -0.42, 1], [0.46, -0.26]], look.snow, tone.line);
  p.disc(0.5, -0.45, 0.13, look.ink);
}

// ── Worlds and animals ──

const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1]];

/** One small world inside the unit circle. */
function drawWorld(p: Pen, kind: number, look: Look, turn: number) {
  const { ctx } = p;
  const day = lerpColor(look.blue, look.snow, 0.62);
  const dusk = lerpColor(look.red, look.snow, 0.45);
  const dark = lerpColor(look.blue, look.ink, 0.6);
  p.disc(0, 0, 1.16, look.gold, look.ink);
  p.disc(0, 0, 0.98, [day, dusk, dark][[0, 1, 0, 2, 0, 1, 2, 0, 1, 2][kind]], look.ink);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.98, 0, TAU);
  ctx.clip();
  const hills = (y: number, color: string) => p.fill([[-1.1, 1.1, 1], [-1.1, y + 0.1, 1], [-0.4, y - 0.12], [0.3, y + 0.1], [1.1, y - 0.1, 1], [1.1, 1.1, 1]], color);
  const pine = (x: number, y: number, s: number, color: string) => {
    for (const k of [0, 1, 2]) p.fill([[x - s * (0.32 - k * 0.07), y - k * s * 0.3, 1], [x, y - s * (0.55 + k * 0.3), 1], [x + s * (0.32 - k * 0.07), y - k * s * 0.3, 1]], color);
  };
  if (kind === 0) {
    // Mountains and a sun
    p.disc(0.4, -0.4, 0.26, look.gold);
    p.fill([[-1.2, 0.6, 1], [-0.35, -0.55, 1], [0.35, 0.6, 1]], look.blue);
    p.fill([[-0.35, -0.55, 1], [-0.1, -0.15, 1], [-0.3, -0.05, 1], [-0.42, -0.2, 1], [-0.62, -0.16, 1]], look.snow);
    p.fill([[-0.1, 0.6, 1], [0.5, -0.12, 1], [1.2, 0.6, 1]], dark);
    hills(0.5, look.green);
  } else if (kind === 1) {
    // A ship at sea
    p.disc(-0.45, -0.35, 0.24, look.gold);
    p.fill([[-0.42, -0.5, 1], [0.42, -0.5, 1], [0.5, 0.12], [-0.34, 0.12]], look.snow);
    p.fill([[-0.14, -0.5, 1], [0.14, -0.5, 1], [0.2, 0.12], [-0.08, 0.12]], look.red);
    p.fill([[-0.8, -0.05, 1], [-0.62, 0.22], [0, 0.32], [0.62, 0.22], [0.82, -0.12, 1], [0.6, 0.56, 1], [-0.58, 0.56, 1]], look.ink);
    p.fill([[-1.1, 1.1, 1], [-1.1, 0.42, 1], [-0.7, 0.52], [-0.35, 0.4], [0, 0.52], [0.35, 0.4], [0.7, 0.52], [1.1, 0.42, 1], [1.1, 1.1, 1]], look.blue);
  } else if (kind === 2) {
    // A long hall on a meadow
    hills(0.3, look.green);
    p.fill(box(-0.6, 0.0, 0.6, 0.46), look.gold);
    for (const x of [-0.45, 0.33]) p.fill(box(x, 0.16, x + 0.12, 0.3), look.ink);
    p.fill([[-0.78, 0.1, 1], [-0.52, -0.42, 1], [0.52, -0.42, 1], [0.78, 0.1, 1]], look.red);
    for (const s of [-1, 1]) p.line([[s * 0.46, -0.3], [s * 0.6, -0.56], [s * 0.76, -0.52]], look.ink, 0.08);
    p.line([[-0.5, -0.42], [0.5, -0.42]], look.ink, 0.07);
    p.fill([[-0.14, 0.46, 1], [-0.14, 0.2], [0.14, 0.2], [0.14, 0.46, 1]], look.ink);
  } else if (kind === 3) {
    // A forest under the moon
    p.disc(0.3, -0.42, 0.26, look.snow);
    p.disc(0.42, -0.5, 0.22, dark);
    pine(-0.5, 0.6, 1, look.leaf);
    pine(0.55, 0.6, 0.85, look.leaf);
    pine(0.02, 0.75, 1.15, look.green);
    hills(0.7, look.ink);
  } else if (kind === 4) {
    // Ice and a bear-white floe
    p.fill([[-0.7, 0.4, 1], [-0.42, -0.3, 1], [-0.2, -0.05, 1], [0.05, -0.62, 1], [0.4, 0.0, 1], [0.6, -0.2, 1], [0.85, 0.4, 1]], look.snow);
    p.fill([[0.05, -0.62, 1], [0.4, 0.0, 1], [0.2, 0.4, 1], [0.08, 0.0, 1]], lerpColor(look.blue, look.snow, 0.4));
    p.fill(box(-1.1, 0.36, 1.1, 1.1), look.blue);
    p.fill([[-0.8, 0.6, 1], [-0.1, 0.52], [0.2, 0.62, 1], [-0.2, 0.74]], look.snow);
  } else if (kind === 5) {
    // A mountain of fire
    p.fill([[-1, 0.75, 1], [-0.3, -0.12, 1], [0.3, -0.12, 1], [1, 0.75, 1]], look.ink);
    p.fill([[-0.3, -0.12, 1], [0.3, -0.12, 1], [0.24, 0.1], [0.12, 0.45], [0, 0.12], [-0.12, 0.28], [-0.22, 0.02]], look.gold);
    for (const [x, s] of [[-0.18, 0.5], [0.16, 0.62], [0, 0.78]] as const) p.fill([[x - 0.13, -0.14], [x - 0.08, -0.14 - s * 0.5], [x + 0.05, -0.14 - s, 1], [x + 0.13, -0.3]], x === 0 ? look.gold : look.red);
    p.fill(box(-1.1, 0.72, 1.1, 1.1), look.red);
  } else if (kind === 6) {
    // Stars and a crescent
    p.disc(-0.1, 0.05, 0.5, look.gold);
    p.disc(0.12, -0.08, 0.44, dark);
    for (const [x, y, s] of [[0.42, 0.1, 0.2], [0.2, -0.6, 0.15], [-0.62, -0.5, 0.13], [0.35, 0.62, 0.14]] as const) p.fill([[x, y - s, 1], [x + s * 0.3, y - s * 0.3, 1], [x + s, y, 1], [x + s * 0.3, y + s * 0.3, 1], [x, y + s, 1], [x - s * 0.3, y + s * 0.3, 1], [x - s, y, 1], [x - s * 0.3, y - s * 0.3, 1]], look.snow);
  } else if (kind === 7) {
    // An orchard with bees' colours
    hills(0.35, look.green);
    for (const [x, s] of [[-0.45, 0.8], [0.4, 1]] as const) {
      p.line([[x, 0.6], [x, 0.0]], look.ink, 0.12 * s);
      p.disc(x, -0.12 * s, 0.36 * s, look.leaf);
      for (const [a, b] of [[-0.14, -0.2], [0.14, -0.1], [0, 0.08]] as const) p.disc(x + a * s, b * s - 0.05, 0.075, look.red);
    }
  } else if (kind === 8) {
    // A tower on a rock
    p.disc(0.45, -0.45, 0.22, look.snow);
    p.fill([[-0.8, 0.9, 1], [-0.5, 0.3, 1], [0.45, 0.24, 1], [0.8, 0.9, 1]], look.ink);
    p.fill([[-0.3, 0.3, 1], [-0.24, -0.35, 1], [0.24, -0.35, 1], [0.3, 0.3, 1]], look.snow);
    p.fill([[-0.36, -0.33, 1], [0, -0.82, 1], [0.36, -0.33, 1]], look.blue);
    p.fill([[-0.09, 0.3, 1], [-0.09, 0.06], [0.09, 0.06], [0.09, 0.3, 1]], look.ink);
    p.disc(0, -0.14, 0.08, look.ink);
  } else {
    // Whales' water at night
    p.fill(box(-1.1, 0.1, 1.1, 1.1), look.blue);
    p.disc(-0.4, -0.5, 0.2, look.snow);
    p.fill([[-0.7, 0.2, 1], [-0.45, -0.18], [0.1, -0.2], [0.45, 0.08], [0.6, 0.2, 1]], look.ink);
    p.fill([[0.45, 0.14, 1], [0.55, -0.12], [0.42, -0.34, 1], [0.64, -0.26], [0.88, -0.36, 1], [0.72, -0.06], [0.66, 0.2, 1]], look.ink);
    p.disc(-0.38, -0.02, 0.05, look.snow);
    p.line([[-0.2, -0.24], [-0.26, -0.5], [-0.42, -0.56]], look.snow, 0.07);
  }
  ctx.restore();
  if (turn > 0.5 && p.fine < 0.05) p.line([[-0.62, -0.5], [-0.42, -0.68], [-0.18, -0.79]], lerpColor(look.snow, day, 0.2), 0.07);
}

function spiral(p: Pen, x: number, y: number, r: number, from: number, way: 1 | -1, color: string, wide: number) {
  if (r < p.fine * 4) return;
  const points: Pt[] = [];
  for (let i = 0; i <= 18; i++) {
    const [a, d] = [from + way * i * 0.5, r * (1 - i / 21)];
    points.push([x + Math.cos(a) * d, y + Math.sin(a) * d]);
  }
  p.line(points, color, wide, false);
}

function drawLeg(p: Pen, spine: readonly Pt[], wide: number, color: string, look: Look) {
  p.form(ribbon(spine, [wide * 1.9, wide * 1.15, wide * 0.8, wide], 3), color);
  const [x, y] = spine[spine.length - 1];
  p.form([[x - wide * 0.5, y - 0.03, 1], [x + wide * 0.5, y - 0.03, 1], [x + wide * 1.0, y + 0.05, 1], [x - wide * 0.5, y + 0.05, 1]], look.ink);
}

/** Beasts stand on y = 0, look along x and are about one unit high. */
function drawDeer(p: Pen, fur: string, mark: string, look: Look, horned: 'antlers' | 'horns') {
  const back = lerpColor(fur, look.ink, 0.3);
  drawLeg(p, [[-0.3, -0.45], [-0.2, -0.27], [-0.3, -0.15], [-0.24, -0.03]], 0.07, back, look);
  drawLeg(p, [[0.26, -0.45], [0.46, -0.38], [0.45, -0.22], [0.55, -0.16]], 0.065, back, look);
  p.form([[-0.44, -0.56, 1], [-0.58, -0.66], [-0.6, -0.5], [-0.46, -0.44, 1]], look.snow);
  drawLeg(p, [[-0.36, -0.45], [-0.33, -0.27], [-0.48, -0.15], [-0.44, -0.03]], 0.075, fur, look);
  drawLeg(p, [[0.3, -0.45], [0.3, -0.28], [0.27, -0.15], [0.3, -0.03]], 0.07, fur, look);
  if (horned === 'antlers') {
    for (const [dx, tone] of [[0.07, lerpColor(look.gold, look.ink, 0.3)], [0, look.gold]] as const) {
      const beam: Pt[] = [[0.42 + dx, -1.0], [0.26 + dx, -1.14], [0.2 + dx, -1.32], [0.32 + dx, -1.5]];
      const tines: Pt[][] = [[[0.3 + dx, -1.1], [0.42 + dx, -1.2]], [[0.22 + dx, -1.2], [0.06 + dx, -1.26]], [[0.2 + dx, -1.32], [0.36 + dx, -1.34]], [[0.24 + dx, -1.42], [0.12 + dx, -1.5]]];
      for (const t of [beam, ...tines]) p.line(t, p.edge, 0.05 + p.rim * 2);
      for (const t of [beam, ...tines]) p.line(t, tone, 0.05);
    }
  } else {
    p.form(ribbon([[0.42, -1.0], [0.32, -1.18], [0.12, -1.22], [0.02, -1.06], [0.12, -0.98]], [0.11, 0.1, 0.08, 0.05, 0.015], 5), look.gold);
    p.form([[0.52, -0.84, 1], [0.6, -0.66, 1], [0.64, -0.84, 1]], look.snow);
  }
  p.form([[-0.44, -0.6], [-0.18, -0.67], [0.08, -0.62], [0.2, -0.76], [0.29, -0.96], [0.42, -1.04], [0.6, -0.99], [0.78, -0.9], [0.75, -0.82], [0.58, -0.81], [0.48, -0.7], [0.43, -0.5], [0.3, -0.38], [0.05, -0.37], [-0.2, -0.42], [-0.36, -0.34], [-0.5, -0.44]], fur);
  p.form([[0.36, -0.98, 1], [0.18, -1.02], [0.12, -0.94], [0.26, -0.9], [0.38, -0.92, 1]], mark);
  spiral(p, -0.32, -0.5, 0.13, 0.6, 1, mark, 0.035);
  spiral(p, 0.3, -0.52, 0.11, 2.6, -1, mark, 0.035);
  p.line([[-0.14, -0.6], [0.0, -0.56], [0.1, -0.5]], mark, 0.03);
  p.disc(0.53, -0.93, 0.042, look.snow, look.ink);
  p.disc(0.54, -0.93, 0.022, look.ink);
}

function drawWolf(p: Pen, fur: string, mark: string, look: Look) {
  const back = lerpColor(fur, look.ink, 0.3);
  drawLeg(p, [[-0.32, -0.42], [-0.16, -0.27], [-0.26, -0.13], [-0.14, -0.03]], 0.085, back, look);
  drawLeg(p, [[0.24, -0.45], [0.42, -0.32], [0.5, -0.18], [0.62, -0.14]], 0.08, back, look);
  p.form(ribbon([[-0.44, -0.46], [-0.68, -0.44], [-0.88, -0.6], [-0.84, -0.86], [-0.62, -0.88], [-0.6, -0.72]], [0.1, 0.19, 0.24, 0.2, 0.12, 0.02], 5), fur);
  p.line([[-0.6, -0.46], [-0.78, -0.58], [-0.76, -0.78]], mark, 0.035);
  drawLeg(p, [[-0.4, -0.42], [-0.42, -0.26], [-0.6, -0.14], [-0.54, -0.03]], 0.09, fur, look);
  drawLeg(p, [[0.28, -0.42], [0.26, -0.26], [0.18, -0.13], [0.24, -0.03]], 0.085, fur, look);
  p.fill([[0.68, -0.8, 1], [0.96, -0.82, 1], [0.94, -0.62, 1], [0.7, -0.62, 1]], look.red);
  p.form([[0.5, -0.6, 1], [0.72, -0.66, 1], [1.0, -0.66, 1], [0.96, -0.55], [0.7, -0.5], [0.52, -0.44]], fur);
  p.form([[-0.54, -0.44], [-0.34, -0.6], [0.05, -0.58], [0.26, -0.72], [0.36, -0.86], [0.34, -1.08, 1], [0.52, -0.95], [0.74, -0.96], [1.08, -1.0], [1.12, -0.88], [0.94, -0.82, 1], [0.7, -0.74, 1], [0.6, -0.56], [0.5, -0.38], [0.2, -0.3], [-0.1, -0.37], [-0.36, -0.3], [-0.52, -0.34]], fur);
  for (const x of [0.8, 0.92, 1.03]) p.fill([[x - 0.035, -0.85, 1], [x + 0.035, -0.86, 1], [x, -0.76, 1]], look.snow);
  spiral(p, -0.38, -0.44, 0.13, 0.4, 1, mark, 0.035);
  spiral(p, 0.32, -0.5, 0.13, 2.4, -1, mark, 0.035);
  for (const k of [0, 1, 2]) p.line([[-0.14 + k * 0.12, -0.56], [-0.08 + k * 0.12, -0.5], [-0.1 + k * 0.12, -0.42]], mark, 0.03);
  p.fill([[0.52, -0.84, 1], [0.64, -0.92], [0.74, -0.86, 1], [0.62, -0.82]], look.snow);
  p.disc(0.64, -0.866, 0.03, look.ink);
  p.disc(1.08, -0.96, 0.045, look.ink);
}

/** Runs along x with its feet on y = 0. */
function drawSquirrel(p: Pen, fur: string, mark: string, look: Look) {
  p.form(ribbon([[-0.34, -0.2], [-0.62, -0.3], [-0.72, -0.62], [-0.44, -0.84], [-0.24, -0.66], [-0.4, -0.58]], [0.12, 0.28, 0.34, 0.3, 0.18, 0.04], 6), fur);
  p.line([[-0.46, -0.24], [-0.68, -0.44], [-0.58, -0.7], [-0.4, -0.74]], mark, 0.05);
  for (const [x, dx] of [[-0.24, -0.16], [0.24, 0.2]] as const) p.form([[x - 0.08, -0.18], [x + 0.1, -0.2], [x + dx + 0.08, 0.02, 1], [x + dx - 0.08, 0.02, 1]], lerpColor(fur, look.ink, 0.2));
  p.form([[-0.42, -0.22], [-0.24, -0.42], [0.08, -0.36], [0.2, -0.46], [0.16, -0.72, 1], [0.34, -0.6], [0.52, -0.56], [0.64, -0.42], [0.72, -0.27], [0.64, -0.19], [0.44, -0.16], [0.22, -0.06], [-0.2, -0.05], [-0.4, -0.1]], fur);
  p.form([[0.3, -0.56, 1], [0.32, -0.8, 1], [0.46, -0.56, 1]], fur);
  p.fill([[0.7, -0.24], [0.6, -0.19], [0.42, -0.17], [0.5, -0.27]], look.snow);
  spiral(p, -0.2, -0.21, 0.12, 0.6, 1, mark, 0.045);
  p.disc(0.48, -0.4, 0.075, look.snow, look.ink);
  p.disc(0.5, -0.4, 0.042, look.ink);
  p.disc(0.72, -0.24, 0.035, look.ink);
}

/** Sits on y = 0 with lifted wings, about one unit high. */
function drawEagle(p: Pen, fur: string, mark: string, look: Look) {
  const tail: Pt[] = [[-0.12, -0.1, 1], [0.12, -0.1, 1], [0.2, 0.24, 1], [0.07, 0.19, 1], [0, 0.28, 1], [-0.07, 0.19, 1], [-0.2, 0.24, 1]];
  p.form(tail, mark);
  for (const s of [-1, 1]) {
    p.in(s * 0.14, -0.4, s, 1, 0, (w) => {
      for (let i = 0; i < 5; i++) {
        const a = mix(-1.35, 0.25, i / 4);
        const long = mix(0.74, 0.4, i / 4);
        w.in(0.1, -0.06, 1, 1, a, (f) => f.form([[0, -0.08, 1], [long * 0.6, -0.1], [long, 0.0, 1], [long * 0.6, 0.08], [0, 0.08, 1]], i % 2 ? mark : fur));
      }
      w.form([[-0.08, 0.16], [-0.06, -0.22], [0.1, -0.42], [0.26, -0.3], [0.3, -0.04], [0.16, 0.12]], fur);
      spiral(w, 0.1, -0.1, 0.12, 1.4, -1, mark, 0.035);
    });
    p.form([[s * 0.03, -0.12, 1], [s * 0.15, -0.12, 1], [s * 0.17, 0.05, 1], [s * 0.02, 0.05, 1]], look.gold);
  }
  p.form([[0, -0.78], [0.17, -0.62], [0.2, -0.34], [0.1, -0.08], [0, -0.03, 1], [-0.1, -0.08], [-0.2, -0.34], [-0.15, -0.62]], fur);
  for (let i = 0; i < 3; i++) for (let k = 0; k <= i; k++) p.line([[(k - i / 2) * 0.12 - 0.045, -0.5 + i * 0.12], [(k - i / 2) * 0.12, -0.45 + i * 0.12], [(k - i / 2) * 0.12 + 0.045, -0.5 + i * 0.12]], mark, 0.03);
  p.form([[-0.15, -0.66], [-0.12, -0.9], [0.05, -0.97], [0.18, -0.88], [0.32, -0.83], [0.34, -0.68, 1], [0.24, -0.72], [0.14, -0.7], [0.08, -0.6]], look.snow);
  p.form([[0.16, -0.89, 1], [0.32, -0.85], [0.35, -0.67, 1], [0.24, -0.73], [0.16, -0.73, 1]], look.gold);
  p.disc(0.07, -0.82, 0.045, look.ink);
}

// scheme-mode: tinted-ground (the background colour leans towards the leaves; the strands take the strongest colours)
export const worldTreeInterlace: PatternGenerator = {
  name: 'world-tree-interlace',
  displayName: 'World Tree Interlace',
  description:
    'A giant ash whose branches and roots weave over and under into knots, with small worlds held in the loops, an eagle, a squirrel, deer, wolves and a serpent biting the boughs. Norse, Celtic knotwork, Yggdrasil, Viking.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const loops = Math.round(getParam(options, paramDefs, 'weave'));
    const creatures = getParam(options, paramDefs, 'creatures');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = (Math.min(width, height) / granularity) * 0.9 * treeSize;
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
    const red = hue(12, 0.18);
    const gold = hue(44, 0.72, [red]);
    const green = hue(140, 0.5, [red, gold]);
    const cool = hue(215, 0.05, [red, gold, green]);
    const ground = lerpColor(bg, single ? base : green, night ? 0.06 : 0.12);
    // Pushed away from the ground until it can be seen on it
    const firm = (color: string, least: number) => {
      let out = color;
      for (let i = 1; i <= 8 && contrastRatio(out, ground) < least; i++) out = lerpColor(color, night ? pale : ink, i * 0.11);
      return out;
    };
    const look: Look = {
      ground,
      mass: lerpColor(ground, green, single ? 0.2 : night ? 0.22 : 0.3),
      soil: lerpColor(ground, single ? ink : lerpColor(red, ink, 0.45), night ? 0.3 : 0.32),
      ink,
      pale,
      red,
      gold,
      green: firm(green, 1.35),
      leaf: firm(lerpColor(green, ink, 0.35), 1.35),
      blue: cool,
      snow: lerpColor(pale, '#ffffff', 0.35),
      furs: [],
    };
    const edge = ink;
    const strandTone = (color: string): StrandTone => {
      const own = firm(color, 1.7);
      return { base: own, light: lerpColor(own, look.snow, 0.42), line: edge };
    };
    const bark = strandTone(lerpColor(red, ink, night ? 0.12 : 0.22));
    const sap = strandTone(gold);
    const deep = strandTone(lerpColor(lerpColor(red, gold, 0.2), night ? pale : ink, night ? 0.45 : 0.62));
    const scales = strandTone(cool);
    look.furs = [red, gold, cool, pale].map((color) => firm(color, 1.5));

    const turf = lerpColor(green, ground, 0.25);

    ctx.save();
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, thin, edge, 0.0028);

    const trees = [0, 1].map((design) => makeTree(design, loops, [bark, sap, deep], scales, bark));
    const [shiftX, shiftY, flipRoll] = rolls(place(0), 3);
    const [ox, oy] = [(shiftX - 0.5) * CELL.w, 0.05 + (shiftY - 0.5) * 0.36];
    const rows = [Math.floor((-halfY - oy) / CELL.h) - 1, Math.ceil((halfY - oy) / CELL.h) + 1];
    for (let j = rows[0]; j <= rows[1]; j++) {
      const y = oy + j * CELL.h;
      const slide = ox + (wrapIndex(j, 2) ? CELL.w / 2 : 0);
      for (let i = Math.floor((-halfX - slide) / CELL.w) - 1; i <= Math.ceil((halfX - slide) / CELL.w) + 1; i++) {
        const x = slide + i * CELL.w;
        if (!seen(x, y - 0.12, 1.08)) continue;
        const r = rolls(place(1, i, j), 64);
        const tree = trees[(wrapIndex(i + j, 2) + (flipRoll < 0.5 ? 0 : 1)) % 2];
        pen.in(x, y, 1, 1, 0, (p) => {
          // The island that the tree stands on, and the shade of its crown
          p.form([[-0.62, 0.31], [-0.5, GRASS + 0.01], [-0.2, GRASS - 0.012], [0.2, GRASS - 0.012], [0.5, GRASS + 0.01], [0.62, 0.31], [0.58, 0.42], [0.46, 0.54], [0.2, 0.6], [-0.2, 0.6], [-0.46, 0.54], [-0.58, 0.42]], look.soil, edge);
          p.fill([[-0.62, 0.312, 1], [-0.5, GRASS + 0.01], [-0.2, GRASS - 0.012], [0.2, GRASS - 0.012], [0.5, GRASS + 0.01], [0.62, 0.312, 1], [0.5, 0.302], [0.3, 0.318], [0.1, 0.296], [-0.1, 0.314], [-0.3, 0.296], [-0.5, 0.316]], turf);
          ctx.fillStyle = look.mass;
          ctx.beginPath();
          for (let k = 0; k < 22; k++) {
            const a = (k / 22) * TAU;
            const [cx, cy] = [Math.cos(a) * 0.53, -0.305 + Math.sin(a) * 0.235];
            ctx.moveTo(cx + 0.12, cy);
            ctx.arc(cx, cy, 0.11 + 0.012 * (k % 3), 0, TAU);
          }
          ctx.ellipse(0, -0.305, 0.53, 0.25, 0, 0, TAU);
          ctx.fill();
          for (const leaf of tree.leaves) drawLeaf(p, leaf, look);
          const first = Math.floor(r[0] * 10);
          let count = 0;
          tree.loops.forEach((loop, k) => {
            const size = loop.r - (loop === EYE || loop.r === EYE.r ? 0 : 0.034);
            if (size < 0.012) return;
            if (size > 0.026) p.in(loop.x, loop.y, size * 0.9, size * 0.9, 0, (w) => drawWorld(w, (first + count++ * 3) % 10, look, r[8 + (k % 20)]));
            else p.disc(loop.x, loop.y, size * 0.8, k % 2 ? look.red : look.gold, edge);
          });
          for (const piece of tree.stretches) if (!piece.over) drawStretch(ctx, tree, piece, look, thin);
          for (const piece of tree.stretches) if (piece.over) drawStretch(ctx, tree, piece, look, thin);
          for (const s of tree.strands) {
            if (s.end === 'open') continue;
            const e = s.last;
            const turn = Math.atan2(-s.nx[e], s.ny[e]);
            if (s.end === 'leaf') {
              for (const [a, long, kind] of [[-0.75, 0.075, 0], [0.75, 0.075, 1], [0, 0.1, 2]] as const) drawLeaf(p, { x: s.x[e], y: s.y[e], turn: turn + a, size: long, kind }, look);
            } else p.in(s.x[e], s.y[e], 0.036, 0.036 * (s.x[e] > 0 ? 1 : -1), turn, (h) => drawHead(h, s.tone, look));
          }
          const fur = (roll: number): [string, string] => {
            const own = pick(look.furs, roll);
            return [own, contrastRatio(own, look.ink) > contrastRatio(own, look.snow) ? lerpColor(own, look.ink, 0.75) : lerpColor(own, look.snow, 0.8)];
          };
          for (const s of [-1, 1]) {
            const at = s < 0 ? 1 : 2;
            if (r[30 + at] > creatures) continue;
            const kind = Math.floor(r[at] * 3);
            p.in(s * 0.43, GRASS + 0.002, -s * 0.2, 0.2, 0, (b) => (kind === 1 ? drawWolf(b, ...fur(r[3 + at]), look) : drawDeer(b, ...fur(r[3 + at]), look, kind === 0 ? 'antlers' : 'horns')));
          }
          const climb = r[6] < 0.5 ? 1 : -1;
          if (r[34] < creatures) p.in(climb * 0.112, 0.1, 0.14, -0.14 * climb, Math.PI / -2, (q) => drawSquirrel(q, ...fur(r[7]), look));
          if (r[35] < creatures) p.in(0, JOINT - CELL.h - 0.02, 0.22 * (r[36] < 0.5 ? 1 : -1), 0.22, 0, (e) => drawEagle(e, ...fur(r[37]), look));
        });
      }
    }
    ctx.restore();
  },
};
