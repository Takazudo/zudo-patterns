import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beastWidth', label: 'Beast Width', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'loops', label: 'Loops', min: 2, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'relief', label: 'Relief Depth', min: 0.35, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

/** A door with its post, and a row of doors with its beam. Shares of the canvas's short side. */
const DOOR_W = 0.52;
const POST_W = 0.18;
const DOOR_H = 0.9;
const BEAM_H = 0.12;
const PITCH_X = DOOR_W + POST_W;
const PITCH_Y = DOOR_H + BEAM_H;
/** Direction towards the light. */
const LIGHT: Point = { x: -0.62, y: -0.78 };

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Steps of light on each side of the plain colour. */
const SHADES = 5;

interface Paint {
  /** From the shadow edge to the lit edge; the middle one is the plain colour. */
  tones: string[];
  dark: string;
  dim: string;
  base: string;
  bright: string;
  light: string;
  line: string;
}

interface Look {
  groove: string;
  tendril: string;
  shadow: string;
  eye: string;
  pupil: string;
  thin: number;
  relief: number;
}

function line(ctx: Ctx, color: string, width: number, cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
}

// ── Strands: every body, tail and leg is a ribbon with a changing width ──────

interface Strand {
  x: Float64Array;
  y: Float64Array;
  nx: Float64Array;
  ny: Float64Array;
  w: Float64Array;
  last: number;
  paint: Paint;
  /** 0 a leg with claws, otherwise the size of the head. */
  head: number;
  decor: number;
  /** Which side of the body faces down in the head, 1 or -1. */
  chin: 1 | -1;
}

function smoothPath(points: readonly Point[], per: number): Point[] {
  const dense: Point[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
    for (let s = 0; s < per; s++) {
      const t = s / per;
      const spline = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
      dense.push({ x: spline(p0.x, p1.x, p2.x, p3.x), y: spline(p0.y, p1.y, p2.y, p3.y) });
    }
  }
  dense.push(points[points.length - 1]);
  return dense;
}

/** Even samples along a path. `width` gets the place along the path, 0 to 1. */
function makeStrand(path: readonly Point[], step: number, width: (t: number) => number, paint: Paint, head: number, decor: number): Strand {
  const lengths = [0];
  for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  const total = lengths[lengths.length - 1];
  const last = Math.max(8, Math.min(420, Math.round(total / step)));
  const make = () => new Float64Array(last + 1);
  const strand: Strand = { x: make(), y: make(), nx: make(), ny: make(), w: make(), last, paint, head, decor, chin: 1 };
  let segment = 1;
  for (let j = 0; j <= last; j++) {
    const at = (j / last) * total;
    while (segment < path.length - 1 && lengths[segment] < at) segment++;
    const t = (at - lengths[segment - 1]) / (lengths[segment] - lengths[segment - 1] || 1);
    strand.x[j] = mix(path[segment - 1].x, path[segment].x, t);
    strand.y[j] = mix(path[segment - 1].y, path[segment].y, t);
    strand.w[j] = width(j / last);
  }
  for (let j = 0; j <= last; j++) {
    const [a, b] = [Math.max(0, j - 1), Math.min(last, j + 1)];
    const [dx, dy] = [strand.x[b] - strand.x[a], strand.y[b] - strand.y[a]];
    const long = Math.hypot(dx, dy) || 1;
    strand.nx[j] = -dy / long;
    strand.ny[j] = dx / long;
  }
  return strand;
}

interface Crossing { at: [number, number]; strands: [number, number]; over?: 0 | 1 }

/** Finds where strands cross and decides who is on top, so that every strand goes over and under in turn. */
function weave(strands: readonly Strand[]): { strand: number; from: number; to: number; over: boolean }[] {
  const crossings: Crossing[] = [];
  for (let a = 0; a < strands.length; a++) {
    for (let b = a; b < strands.length; b++) {
      const [s, t] = [strands[a], strands[b]];
      for (let i = 0; i < s.last; i++) {
        const [x1, y1, x2, y2] = [s.x[i], s.y[i], s.x[i + 1], s.y[i + 1]];
        const [left, right, top, bottom] = [Math.min(x1, x2), Math.max(x1, x2), Math.min(y1, y2), Math.max(y1, y2)];
        for (let j = a === b ? i + 4 : 0; j < t.last; j++) {
          const [x3, y3, x4, y4] = [t.x[j], t.y[j], t.x[j + 1], t.y[j + 1]];
          if ((x3 < left && x4 < left) || (x3 > right && x4 > right) || (y3 < top && y4 < top) || (y3 > bottom && y4 > bottom)) continue;
          const d = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);
          if (Math.abs(d) < 1e-12) continue;
          const u = ((x3 - x1) * (y4 - y3) - (y3 - y1) * (x4 - x3)) / d;
          const v = ((x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)) / d;
          if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
          crossings.push({ at: [i + u, j + v], strands: [a, b] });
        }
      }
    }
  }
  const visits = strands.map((_, index) =>
    crossings
      .flatMap((crossing) => ([0, 1] as const).filter((side) => crossing.strands[side] === index).map((side) => ({ crossing, side, at: crossing.at[side] })))
      .sort((p, q) => p.at - q.at),
  );
  // Follow each strand from a crossing that is settled already, so the turns fit together.
  const waiting = new Set(strands.keys());
  while (waiting.size > 0) {
    let next = -1;
    let most = -1;
    for (const index of waiting) {
      const settled = visits[index].filter(({ crossing }) => crossing.over !== undefined).length;
      if (settled > most) [next, most] = [index, settled];
    }
    waiting.delete(next);
    const list = visits[next];
    const anchor = Math.max(0, list.findIndex(({ crossing }) => crossing.over !== undefined));
    let over = list[anchor]?.crossing.over === undefined ? true : list[anchor].crossing.over === list[anchor].side;
    for (let k = anchor; k < list.length; k++) {
      const { crossing, side } = list[k];
      if (crossing.over === undefined) crossing.over = over ? side : ((1 - side) as 0 | 1);
      over = crossing.over !== side;
    }
    over = list[anchor]?.crossing.over !== list[anchor]?.side;
    for (let k = anchor - 1; k >= 0; k--) {
      const { crossing, side } = list[k];
      if (crossing.over === undefined) crossing.over = over ? side : ((1 - side) as 0 | 1);
      over = crossing.over !== side;
    }
  }
  return strands.flatMap((strand, index) => {
    const list = visits[index];
    if (list.length === 0) return [{ strand: index, from: 0, to: strand.last, over: false }];
    return list.map(({ crossing, side, at }, k) => ({
      strand: index,
      from: k === 0 ? 0 : Math.floor((list[k - 1].at + at) / 2),
      to: k === list.length - 1 ? strand.last : Math.floor((at + list[k + 1].at) / 2),
      over: crossing.over === side,
    }));
  });
}

function traceRibbon(ctx: Ctx, s: Strand, from: number, to: number, a: number, b: number) {
  for (let j = from; j <= to; j++) {
    const [x, y] = [s.x[j] + s.nx[j] * s.w[j] * a, s.y[j] + s.ny[j] * s.w[j] * a];
    if (j === from) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  for (let j = to; j >= from; j--) ctx.lineTo(s.x[j] + s.nx[j] * s.w[j] * b, s.y[j] + s.ny[j] * s.w[j] * b);
  ctx.closePath();
}

function drawStretch(ctx: Ctx, s: Strand, start: number, end: number, look: Look, lifted: boolean) {
  const from = Math.max(0, start - 1);
  const to = Math.min(s.last, end + 1);
  if (to - from < 1) return;
  const { tones, line: ink } = s.paint;
  const { thin } = look;
  if (lifted) {
    ctx.save();
    ctx.translate(-LIGHT.x * 0.011 * look.relief, -LIGHT.y * 0.011 * look.relief);
    ctx.fillStyle = look.shadow;
    ctx.beginPath();
    traceRibbon(ctx, s, start, Math.min(end, s.last), 0.56, -0.56);
    ctx.fill();
    ctx.restore();
  }
  line(ctx, look.groove, Math.max(0.0075, thin * 1.6), 'butt');
  ctx.beginPath();
  for (const side of [0.5, -0.5]) {
    for (let j = start; j <= Math.min(end, s.last); j++) {
      const [x, y] = [s.x[j] + s.nx[j] * s.w[j] * side, s.y[j] + s.ny[j] * s.w[j] * side];
      if (j === start) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  ctx.fillStyle = s.paint.base;
  ctx.beginPath();
  traceRibbon(ctx, s, from, to, 0.5, -0.5);
  ctx.fill();
  // Rounded edges: each piece of rim is as bright as it faces the light
  for (const side of [1, -1]) {
    let run = from;
    const toneAt = (j: number) => Math.round((s.nx[j] * LIGHT.x + s.ny[j] * LIGHT.y) * side * SHADES) + SHADES;
    for (let j = from + 1; j <= to; j++) {
      const tone = toneAt(run);
      if (toneAt(j) === tone && j < to) continue;
      if (tone !== SHADES) {
        ctx.fillStyle = tones[tone];
        ctx.beginPath();
        traceRibbon(ctx, s, run, j, side * 0.5, side * 0.24);
        ctx.fill();
      }
      run = j;
    }
  }
  // Carved lines on the back
  const middle = s.w[(from + to) >> 1];
  if (middle < thin * 6) return;
  if (s.decor === 0) {
    line(ctx, ink, Math.max(middle * 0.075, thin * 0.8), 'butt');
    ctx.beginPath();
    for (let j = from; j <= to; j++) ctx.lineTo(s.x[j], s.y[j]);
    ctx.stroke();
  } else if (s.decor === 1) {
    ctx.fillStyle = ink;
    ctx.beginPath();
    for (let j = from; j < to; j++) {
      if (j % 4 !== 0) continue;
      const r = s.w[j] * 0.105;
      ctx.moveTo(s.x[j] + r, s.y[j]);
      ctx.arc(s.x[j], s.y[j], r, 0, TAU);
    }
    ctx.fill();
  } else {
    line(ctx, ink, Math.max(middle * 0.06, thin * 0.8), 'butt');
    ctx.beginPath();
    for (let j = Math.max(1, from); j < to; j++) {
      if (j % 3 !== 0) continue;
      const w = s.w[j] * 0.24;
      ctx.moveTo(s.x[j] + s.nx[j] * w, s.y[j] + s.ny[j] * w);
      ctx.quadraticCurveTo(s.x[j - 1], s.y[j - 1], s.x[j] - s.nx[j] * w, s.y[j] - s.ny[j] * w);
    }
    ctx.stroke();
  }
}

/** The head looks along +x from the end of the neck at the origin; the neck is 1 wide. `part` splits it so a prey fits between the jaws. */
function drawHead(ctx: Ctx, paint: Paint, look: Look, part: 'jaw' | 'skull', thin: number) {
  const { dim, base, bright, light, line: ink } = paint;
  const groove = Math.max(0.16, thin * 1.6);
  const cut = (fill: string) => {
    line(ctx, look.groove, groove);
    ctx.stroke();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  if (part === 'jaw') {
    ctx.beginPath();
    ctx.moveTo(-0.1, 0.1);
    ctx.bezierCurveTo(0.3, 0.75, 0.9, 1.05, 1.6, 1.12);
    ctx.bezierCurveTo(2.1, 1.16, 2.5, 1.0, 2.55, 0.72);
    ctx.bezierCurveTo(2.62, 0.95, 2.86, 0.96, 2.92, 0.72);
    ctx.bezierCurveTo(2.96, 1.3, 2.4, 1.62, 1.7, 1.56);
    ctx.bezierCurveTo(0.9, 1.5, 0.2, 1.1, -0.1, 0.5);
    ctx.closePath();
    cut(dim);
    return;
  }
  // Long crest that streams back from the brow and curls
  ctx.beginPath();
  ctx.moveTo(0.95, -0.72);
  ctx.bezierCurveTo(0.4, -1.35, -0.5, -1.35, -1.1, -0.98);
  ctx.bezierCurveTo(-1.6, -0.7, -1.95, -0.95, -1.8, -1.3);
  ctx.bezierCurveTo(-1.7, -1.52, -1.42, -1.46, -1.4, -1.26);
  ctx.bezierCurveTo(-1.55, -1.92, -2.3, -1.7, -2.24, -1.1);
  ctx.bezierCurveTo(-2.16, -0.42, -1.4, -0.32, -0.86, -0.56);
  ctx.bezierCurveTo(-0.4, -0.76, 0.1, -0.7, 0.3, -0.3);
  ctx.closePath();
  cut(bright);
  // Skull with a long lip that turns up at the tip
  const skull = () => {
    ctx.beginPath();
    ctx.moveTo(-0.3, 0.5);
    ctx.lineTo(-0.3, -0.5);
    ctx.bezierCurveTo(0.2, -0.62, 0.5, -0.95, 1.05, -0.9);
    ctx.bezierCurveTo(1.7, -0.84, 2.1, -0.42, 2.66, -0.5);
    ctx.bezierCurveTo(2.9, -0.54, 2.96, -0.84, 2.74, -0.92);
    ctx.bezierCurveTo(3.1, -1.12, 3.5, -0.76, 3.36, -0.32);
    ctx.bezierCurveTo(3.22, 0.1, 2.7, 0.2, 2.2, 0.16);
    ctx.bezierCurveTo(1.6, 0.12, 1.2, 0.24, 0.84, 0.52);
    ctx.bezierCurveTo(0.5, 0.78, 0.0, 0.74, -0.3, 0.5);
    ctx.closePath();
  };
  skull();
  cut(base);
  if (thin > 0.4) {
    ctx.fillStyle = look.eye;
    ctx.beginPath();
    ctx.arc(0.95, -0.28, 0.34, 0, TAU);
    ctx.fill();
    return;
  }
  ctx.save();
  skull();
  ctx.clip();
  line(ctx, light, 0.2);
  ctx.beginPath();
  ctx.moveTo(-0.3, -0.5);
  ctx.bezierCurveTo(0.2, -0.62, 0.5, -0.95, 1.05, -0.9);
  ctx.bezierCurveTo(1.7, -0.84, 2.1, -0.42, 2.66, -0.5);
  ctx.stroke();
  ctx.restore();
  // Almond eye that points forwards
  ctx.beginPath();
  ctx.moveTo(0.3, -0.12);
  ctx.bezierCurveTo(0.42, -0.72, 1.1, -0.78, 1.84, -0.26);
  ctx.bezierCurveTo(1.3, 0.0, 0.66, 0.16, 0.3, -0.12);
  ctx.closePath();
  ctx.fillStyle = look.eye;
  ctx.fill();
  line(ctx, ink, Math.max(0.09, thin * 0.9));
  ctx.stroke();
  ctx.fillStyle = look.pupil;
  ctx.beginPath();
  ctx.arc(0.92, -0.3, 0.2, 0, TAU);
  ctx.fill();
  if (thin < 0.16) {
    ctx.beginPath();
    ctx.moveTo(2.3, -0.3);
    ctx.bezierCurveTo(2.5, -0.1, 2.9, -0.12, 3.0, -0.36);
    ctx.moveTo(-0.24, 0.12);
    ctx.bezierCurveTo(0.0, 0.42, 0.3, 0.42, 0.56, 0.24);
    ctx.stroke();
  }
}

/** Three claws at the end of a leg. */
function drawClaws(ctx: Ctx, s: Strand, look: Look) {
  const j = s.last;
  const angle = Math.atan2(-s.nx[j], s.ny[j]);
  const w = s.w[j];
  for (const turn of [-0.75, 0, 0.75]) {
    ctx.save();
    ctx.translate(s.x[j], s.y[j]);
    ctx.rotate(angle + turn);
    ctx.scale(w, w);
    ctx.beginPath();
    ctx.moveTo(-0.3, -0.36);
    ctx.bezierCurveTo(0.5, -0.6, 1.3, -0.3, 1.6, 0.4);
    ctx.bezierCurveTo(1.0, 0.1, 0.5, 0.26, -0.3, 0.36);
    ctx.closePath();
    line(ctx, look.groove, Math.max(0.16, (look.thin * 1.4) / w));
    ctx.stroke();
    ctx.fillStyle = turn < 0 ? s.paint.bright : s.paint.base;
    ctx.fill();
    ctx.restore();
  }
}

// ── What is carved into a panel ─────────────────────────────────────────────

interface Panel { x: number; y: number; w: number; h: number }

type Body = { path: Point[]; width: (t: number) => number; paint: Paint; decor: number; legs: readonly [number, number][]; bites: boolean };

/** Slim neck, strong shoulder and hip, long thin tail. */
const beastShape = (w: number) => (t: number) =>
  w * (0.5 + 0.5 * Math.exp(-(((t - 0.24) / 0.12) ** 2)) + 0.4 * Math.exp(-(((t - 0.56) / 0.1) ** 2))) * (t > 0.6 ? mix(1, 0.3, (t - 0.6) / 0.4) : 1);
const snakeShape = (w: number) => (t: number) => w * (t > 0.7 ? mix(1, 0.4, (t - 0.7) / 0.3) : 1);

function bodiesFor(design: number, { w, h }: Panel, wide: number, loops: number, paints: readonly Paint[], random: Rand): Body[] {
  const own = rolls(random, 5);
  const flip = own[0] < 0.5 ? 1 : -1;
  const main = wide * 0.074;
  const slim = wide * 0.031;
  const [hw, hh] = [w / 2 - slim, h / 2 - slim];
  const [first, second, third] = [paints[0], paints[1 % paints.length], paints[2 % paints.length]];
  /** A strand that runs down the panel in loops. Two of them, mirrored, make a chain of rings. */
  const running = (side: number, turns: number, reach: number, from: number, to: number, pull: number, phase = 0): Point[] => {
    const steps = Math.round(turns * 22);
    return Array.from({ length: steps + 1 }, (_, i) => {
      const a = phase + (i / steps) * turns * Math.PI;
      return { x: side * Math.sin(a) * hw * reach, y: mix(from, to, i / steps) * hh + Math.sin(2 * a) * pull * hh * ((to - from) / turns) };
    });
  };
  const place = (points: readonly (readonly [number, number])[], turn = 1) => smoothPath(points.map(([x, y]) => ({ x: x * hw * flip * turn, y: y * hh * turn })), 14);

  if (design === 0) {
    // The great beast with a snake around it
    return [
      {
        path: place([[0.1, -0.62], [-0.42, -0.66], [-0.66, -0.34], [-0.4, -0.08], [0.16, -0.04], [0.6, 0.16], [0.52, 0.46], [0.02, 0.5], [-0.46, 0.46], [-0.7, 0.7], [-0.3, 0.92], [0.24, 0.8], [0.62, 0.9]]),
        width: beastShape(main * 1.12), paint: first, decor: 1, legs: [[0.27, 1], [0.57, -1]], bites: true,
      },
      { path: running(flip, loops, 0.92, -0.86, 0.94, 0.62), width: snakeShape(slim * 1.15), paint: second, decor: 0, legs: [], bites: true },
    ];
  }
  if (design === 1) {
    // Two beasts, one the mirror image of the other
    return [1, -1].map((side) => ({
      path: running(side, loops, 0.94, -0.78, 0.96, 0.58, 0.5),
      width: beastShape(main * 0.82), paint: side > 0 ? first : second, decor: side > 0 ? 1 : 2, legs: [], bites: true,
    }));
  }
  if (design === 2) {
    // Beasts coiled into wheels, with a snake woven through the coils
    const wheels = Math.max(1, Math.round((h / w) * 1.05));
    const [rx, ry] = [hw, (hh / wheels) * 1.02];
    return Array.from({ length: wheels }, (_, k) => {
      const cy = ((k + 0.5) / wheels - 0.5) * 2 * hh;
      const turn = (k % 2 ? -1 : 1) * flip;
      const start = own[1] * TAU + k * 2;
      const coil = Array.from({ length: 81 }, (__, i) => {
        const t = i / 80;
        const a = start + turn * t * TAU * 1.6;
        const reach = mix(0.3, 0.8, t ** 0.85);
        return { x: Math.cos(a) * reach * rx, y: cy + Math.sin(a) * reach * ry };
      });
      const petals = loops + 2;
      const ring = Array.from({ length: 141 }, (__, i) => {
        const a = start + 1 - turn * (i / 140) * TAU * 0.985;
        const reach = 0.72 + 0.27 * Math.cos(a * petals);
        return { x: Math.cos(a) * reach * rx, y: cy + Math.sin(a) * reach * ry };
      });
      return [
        { path: coil, width: beastShape(main * 0.9), paint: k % 2 ? second : first, decor: k % 2 ? 2 : 1, legs: [], bites: true },
        { path: ring, width: () => slim * 0.9, paint: third, decor: 0, legs: [], bites: false },
      ];
    }).flat();
  }
  if (design === 3) {
    // Two beasts chase each other round the middle, each one bites the other
    const chase = [[-0.02, -0.2], [0.42, -0.3], [0.66, -0.58], [0.3, -0.84], [-0.32, -0.8], [-0.68, -0.48], [-0.5, -0.12], [0.02, 0.06], [0.5, 0.2], [0.72, 0.5], [0.5, 0.86], [0.06, 0.92]] as const;
    return [
      ...[1, -1].map((turn) => ({
        path: place(chase, turn), width: beastShape(main * 0.98), paint: turn > 0 ? first : second, decor: turn > 0 ? 1 : 2, legs: [[0.25, turn > 0 ? 1 : 1]] as [number, number][], bites: true,
      })),
      { path: running(1, loops, 0.94, -0.94, 0.94, 0.5, 0.3), width: snakeShape(slim * 0.9), paint: third, decor: 0, legs: [], bites: false },
    ];
  }
  if (design === 4) {
    // A ladder of lying figure eights with a snake through all of them
    const rungs = Math.max(2, Math.min(5, Math.round((h / w) * (0.5 + loops * 0.26))));
    const eights: Body[] = Array.from({ length: rungs }, (_, k) => {
      const tall = (hh / (rungs - 0.12 * (rungs - 1))) * 1.0;
      const cy = mix(-hh + tall, hh - tall, rungs > 1 ? k / (rungs - 1) : 0.5);
      const side = (k % 2 ? -1 : 1) * flip;
      const path = Array.from({ length: 71 }, (__, i) => {
        const a = -1.1 + (i / 70) * TAU * 1.06;
        return { x: side * Math.sin(a) * hw * 0.94, y: cy + Math.sin(2 * a) * tall };
      });
      return { path, width: beastShape(Math.min(main * 0.85, tall * 0.36)), paint: paints[k % paints.length], decor: k % 3, legs: [], bites: true };
    });
    return [...eights, { path: running(flip, rungs * 2, 0.62, -0.97, 0.97, 0.2, 0.9), width: snakeShape(slim * 0.85), paint: paints[rungs % paints.length], decor: 0, legs: [], bites: false }];
  }
  // One beast that climbs up in bends
  return [{ path: running(flip, loops + 1, 0.86, -0.8, 0.96, -0.14, 0.4), width: beastShape(main * 1.15), paint: first, decor: 1, legs: [], bites: false }];
}

/** Leads the neck to a strand nearby and lets the jaws close on it. */
function reachForPrey(body: Point[], others: readonly Point[][], reach: number, bounds: Panel): Point[] {
  const start = body[0];
  const ahead = body[Math.min(3, body.length - 1)];
  const away = Math.atan2(start.y - ahead.y, start.x - ahead.x);
  let best: { point: Point; angle: number } | undefined;
  let bestCost = Infinity;
  for (const path of [...others, body.slice(Math.floor(body.length * 0.3))]) {
    for (let i = 2; i < path.length - 2; i += 2) {
      const point = path[i];
      const [dx, dy] = [point.x - start.x, point.y - start.y];
      const distance = Math.hypot(dx, dy);
      if (distance < reach * 1.5 || distance > reach * 5) continue;
      if (Math.abs(point.x) > bounds.w / 2 - reach * 0.5 || Math.abs(point.y) > bounds.h / 2 - reach * 0.5) continue;
      const turn = Math.abs(Math.atan2(Math.sin(Math.atan2(dy, dx) - away), Math.cos(Math.atan2(dy, dx) - away)));
      if (turn > 1.5) continue;
      const cross = Math.abs(Math.sin(Math.atan2(path[i + 1].y - path[i - 1].y, path[i + 1].x - path[i - 1].x) - Math.atan2(dy, dx)));
      const cost = Math.abs(distance / reach - 2.2) + turn * 1.6 + (1 - cross) * 2.5;
      if (cost < bestCost) [best, bestCost] = [{ point, angle: Math.atan2(dy, dx) }, cost];
    }
  }
  if (!best) return body;
  const neck = { x: best.point.x - Math.cos(best.angle) * reach, y: best.point.y - Math.sin(best.angle) * reach };
  const bend = Math.hypot(neck.x - start.x, neck.y - start.y) * 0.45;
  const c1 = { x: start.x + Math.cos(away) * bend, y: start.y + Math.sin(away) * bend };
  const c2 = { x: neck.x - Math.cos(best.angle) * bend, y: neck.y - Math.sin(best.angle) * bend };
  const lead = Array.from({ length: 10 }, (_, i) => {
    const q = i / 10;
    const m = 1 - q;
    const at = (a: number, b: number, c: number, d: number) => a * m ** 3 + 3 * b * m * m * q + 3 * c * m * q * q + d * q ** 3;
    return { x: at(neck.x, c2.x, c1.x, start.x), y: at(neck.y, c2.y, c1.y, start.y) };
  });
  return [...lead, ...body];
}

function drawCarving(ctx: Ctx, panel: Panel, design: number, wide: number, loops: number, paints: readonly Paint[], look: Look, random: Rand) {
  // A lying panel holds the same carving, turned on its side
  const lying = panel.w > panel.h;
  const bodies = bodiesFor(design, lying ? { ...panel, w: panel.h, h: panel.w } : panel, wide, loops, paints, random);
  if (lying) for (const body of bodies) body.path = body.path.map(({ x, y }) => ({ x: y, y: -x }));
  const step = Math.max(0.0075, look.thin * 2.2);
  const lead = bodies.map((body, i) =>
    body.bites ? reachForPrey(body.path, bodies.filter((_, k) => k !== i).map((other) => other.path), body.width(0) * 2.1 + 0.012, panel) : body.path,
  );
  const strands: Strand[] = [];
  const hips: { x: number; y: number; r: number; dir: number; paint: Paint }[] = [];
  bodies.forEach((body, i) => {
    const s = makeStrand(lead[i], step, body.width, body.paint, body.bites || design === 5 ? Math.max(body.width(0.02), Math.min(0.03, Math.min(panel.w, panel.h) * 0.15)) : 0, body.decor);
    // The chin points towards the inside of the bend
    const k = Math.min(s.last, 12);
    s.chin = s.nx[0] * (s.x[k] - s.x[0]) + s.ny[0] * (s.y[k] - s.y[0]) > 0 ? 1 : -1;
    for (const [at, side] of body.legs) {
      const j = Math.round(at * s.last);
      const reach = s.w[j];
      const [tx, ty] = [s.ny[j], -s.nx[j]];
      const go = (out: number, along: number): Point => ({
        x: Math.max(-panel.w / 2 + 0.02, Math.min(panel.w / 2 - 0.02, s.x[j] + s.nx[j] * side * out * reach + tx * along * reach)),
        y: Math.max(-panel.h / 2 + 0.02, Math.min(panel.h / 2 - 0.02, s.y[j] + s.ny[j] * side * out * reach + ty * along * reach)),
      });
      const leg = makeStrand(smoothPath([go(0, 0), go(0.9, 0.5), go(1.7, -0.1), go(2.5, -0.9), go(3.2, -0.4)], 8), step, (t) => reach * mix(0.46, 0.24, t), body.paint, 0, 0);
      strands.push(leg);
      hips.push({ x: s.x[j], y: s.y[j], r: reach * 0.4, dir: side, paint: body.paint });
    }
    strands.push(s);
  });

  const { thin, relief } = look;
  // Small curls in low relief fill the ground wherever there is room
  if (thin < 0.0065) {
    const across = Math.max(4, Math.round(panel.w / 0.024));
    const down = Math.max(4, Math.round(panel.h / 0.024));
    const curls: { x: number; y: number; r: number }[] = [];
    for (let row = 0; row < down; row++) {
      for (let col = 0; col < across; col++) {
        const [x, y] = [((col + 0.5) / across - 0.5) * panel.w, ((row + 0.5) / down - 0.5) * panel.h];
        let room = Math.min(0.036, panel.w / 2 - Math.abs(x), panel.h / 2 - Math.abs(y));
        for (const s of strands) {
          for (let j = 0; j <= s.last && room > 0.011; j += 2) room = Math.min(room, Math.hypot(s.x[j] - x, s.y[j] - y) - s.w[j] / 2 - 0.004);
          if (s.head > 0) room = Math.min(room, Math.hypot(s.x[0] + s.ny[0] * -s.head * 1.2 - x, s.y[0] + s.nx[0] * s.head * 1.2 - y) - s.head * 1.7);
        }
        if (room > 0.011) curls.push({ x, y, r: room });
      }
    }
    curls.sort((a, b) => b.r - a.r);
    const kept: typeof curls = [];
    for (const curl of curls) {
      const reach = kept.reduce((most, other) => Math.min(most, Math.hypot(other.x - curl.x, other.y - curl.y) - other.r), curl.r);
      if (reach > 0.0105) kept.push({ ...curl, r: reach });
    }
    for (const [color, dx] of [[look.groove, 0.0028], [look.tendril, 0]] as const) {
      ctx.beginPath();
      for (const { x, y, r } of kept) {
        const dir = Math.round((x + y) * 1000) % 2 ? 1 : -1;
        const turns = r > 0.018 ? 1.7 : 1.1;
        for (let i = 0; i <= 24; i++) {
          const a = x * 40 + dir * (i / 24) * TAU * turns;
          const reach = r * mix(0.86, 0.12, i / 24);
          const [px, py] = [x + dx + Math.cos(a) * reach, y + dx + Math.sin(a) * reach];
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
      }
      line(ctx, color, Math.max(0.0046, thin));
      ctx.stroke();
    }
  }
  // Everything throws one deep shadow into the ground
  ctx.save();
  ctx.translate(-LIGHT.x * 0.02 * relief, -LIGHT.y * 0.02 * relief);
  ctx.fillStyle = look.shadow;
  ctx.beginPath();
  for (const s of strands) traceRibbon(ctx, s, 0, s.last, 0.52, -0.52);
  ctx.fill();
  ctx.restore();

  const heads = strands.filter((s) => s.head > 0);
  const withHead = (s: Strand, part: 'jaw' | 'skull') => {
    ctx.save();
    ctx.translate(s.x[0], s.y[0]);
    ctx.rotate(Math.atan2(s.nx[0], -s.ny[0]));
    ctx.scale(s.head, -s.head * s.chin);
    drawHead(ctx, s.paint, look, part, thin / s.head);
    ctx.restore();
  };
  const pieces = weave(strands);
  for (const { strand, from, to, over } of pieces) if (!over) drawStretch(ctx, strands[strand], from, to, look, false);
  for (const s of strands) if (s.head === 0 && hips.length > 0 && s.last < 90 && s.w[s.last] > thin * 1.5 && s.w[s.last] > s.w[0] * 0.5 && s.w[0] !== s.w[s.last]) drawClaws(ctx, s, look);
  for (const s of heads) withHead(s, 'jaw');
  for (const { strand, from, to, over } of pieces) if (over) drawStretch(ctx, strands[strand], from, to, look, true);
  for (const { x, y, r, dir, paint } of hips) {
    if (r < thin * 4) continue;
    line(ctx, paint.line, Math.max(r * 0.16, thin * 0.9));
    ctx.beginPath();
    for (let i = 0; i <= 30; i++) {
      const a = dir * (i / 30) * TAU * 1.5;
      const reach = r * mix(1.05, 0.15, i / 30);
      ctx.lineTo(x + Math.cos(a) * reach, y + Math.sin(a) * reach);
    }
    ctx.stroke();
  }
  for (const s of heads) withHead(s, 'skull');
}

// ── Wood and iron ───────────────────────────────────────────────────────────

/** Long wavy lines with a knot here and there. */
function drawGrain(ctx: Ctx, panel: Panel, color: string, upright: boolean, thin: number, random: Rand) {
  const [long, wide] = upright ? [panel.h, panel.w] : [panel.w, panel.h];
  const count = Math.max(2, Math.round(wide / Math.max(0.011, thin * 4)));
  const knot = { at: (random() - 0.5) * long * 0.8, side: (random() - 0.5) * wide };
  const phase = random() * TAU;
  line(ctx, color, Math.max(0.0016, thin * 0.8), 'butt');
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const v = ((i + 0.5) / count - 0.5) * wide;
    for (let k = 0; k <= 14; k++) {
      const u = (k / 14 - 0.5) * long;
      const near = Math.exp(-(((u - knot.at) / 0.045) ** 2)) * Math.sign(v - knot.side || 1) * Math.max(0, 0.012 - Math.abs(v - knot.side) * 0.3);
      const bend = v + Math.sin(u * 9 + phase + i * 0.35) * 0.0022 + near;
      const [x, y] = upright ? [panel.x + bend, panel.y + u] : [panel.x + u, panel.y + bend];
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
}

interface Iron { fill: string; lit: string; dark: string }

function drawNail(ctx: Ctx, x: number, y: number, r: number, iron: Iron, thin: number) {
  if (r < thin * 1.2) return;
  for (const [color, dx, dy, size] of [[iron.dark, 0.0, 0.0, 1.35], [iron.fill, 0, 0, 1], [iron.lit, -0.28, -0.3, 0.42]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x + dx * r, y + dy * r, r * size, 0, TAU);
    ctx.fill();
  }
}

/** A strap hinge that splits into scrolls. It starts at the origin and runs along +x. */
function drawHinge(ctx: Ctx, long: number, thick: number, iron: Iron, thin: number) {
  const scrolls = () => {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(long, 0);
    for (const [at, size] of [[0.36, 1], [0.7, 0.86]]) {
      for (const side of [-1, 1]) {
        ctx.moveTo(long * at, 0);
        ctx.bezierCurveTo(long * at + thick * 1.6 * size, side * thick * 0.4, long * at + thick * 3.4 * size, side * thick * 1.2 * size, long * at + thick * 2.9 * size, side * thick * 2.3 * size);
        ctx.bezierCurveTo(long * at + thick * 2.4 * size, side * thick * 3 * size, long * at + thick * 1.3 * size, side * thick * 2.6 * size, long * at + thick * 1.7 * size, side * thick * 1.8 * size);
      }
    }
  };
  for (const [color, grow, dy] of [[iron.dark, 0.7, 0.12], [iron.fill, 0, 0]] as const) {
    ctx.save();
    ctx.translate(0, dy * thick);
    scrolls();
    line(ctx, color, thick * (0.62 + grow * 0.6));
    ctx.stroke();
    ctx.lineWidth = thick * (1 + grow * 0.6);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(long, 0);
    ctx.stroke();
    // Pointed end
    ctx.fillStyle = color;
    ctx.beginPath();
    const g = grow * 0.35 * thick;
    ctx.moveTo(long - thick, -thick * 1.05 - g);
    ctx.lineTo(long + thick * 1.7 + g * 1.6, 0);
    ctx.lineTo(long - thick, thick * 1.05 + g);
    ctx.lineTo(long - thick * 0.4, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  line(ctx, iron.lit, Math.max(thick * 0.14, thin * 0.8));
  ctx.beginPath();
  ctx.moveTo(thick * 0.4, -thick * 0.28);
  ctx.lineTo(long * 0.96, -thick * 0.28);
  ctx.stroke();
  for (const at of [0.12, 0.55, 0.88]) drawNail(ctx, long * at, 0, thick * 0.3, iron, thin);
}

// scheme-mode: semantic — each door takes a foreground as its paint, beasts are tinted wood, gold and pale tones
export const carvedBeastDoors: PatternGenerator = {
  name: 'carved-beast-doors',
  displayName: 'Carved Beast Doors',
  description:
    'Old wooden doors and posts with deep carvings: slim beasts and snakes bite one another and wind into woven loops, framed by iron hinges, nails and wood grain. Norse, stave church, knotwork, relief, medieval.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beastWidth = getParam(options, paramDefs, 'beastWidth');
    const loops = getParam(options, paramDefs, 'loops');
    const relief = getParam(options, paramDefs, 'relief');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const thin = 1 / unit;
    const seen = pictureTest(options, { unit });

    // ── Colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const [pale, ink] = [tones[0], tones[tones.length - 1]];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const single = new Set(pool).size === 1;
    const colors = withoutColor(withoutColor(pool, ink), pale);
    const wood = single ? lerpColor(pool[0], night ? bg : pale, night ? 0.45 : 0.3) : lerpColor(nearestHue(colors, 25), ink, 0.34);
    const deep = lerpColor(ink, bg, night ? 0.35 : 0);
    const gold = nearestHue(colors, 44);
    const paintOf = (color: string): Paint => {
      const k = mix(0.4, 1, relief);
      return {
        tones: Array.from({ length: SHADES * 2 + 1 }, (_, i) => {
          const facing = (i - SHADES) / SHADES;
          return facing < 0 ? lerpColor(color, deep, -facing * 0.64 * k) : lerpColor(color, pale, facing * 0.68 * k);
        }),
        dark: lerpColor(color, deep, 0.62 * k),
        dim: lerpColor(color, deep, 0.36 * k),
        base: color,
        bright: lerpColor(color, pale, 0.34 * k),
        light: lerpColor(color, pale, 0.66 * k),
        line: lerpColor(color, deep, 0.6),
      };
    };
    const iron: Iron = { fill: lerpColor(ink, pale, night ? 0.3 : 0.2), lit: lerpColor(ink, pale, 0.6), dark: lerpColor(deep, ink, 0.6) };
    const plank = (tint: string, light: number) => lerpColor(lerpColor(wood, tint, 0.18), light > 0 ? pale : deep, Math.abs(light));
    const firstColor = Math.floor(place(0)() * colors.length);
    const firstDesign = Math.floor(place(1)() * 5);

    /** Ground and beast colours of one panel. */
    const schemeOf = (index: number) => {
      const paint = colors[wrapIndex(firstColor + index, colors.length)];
      const ground = single ? lerpColor(deep, pool[0], night ? 0.22 : 0.0) : lerpColor(paint, deep, 0.62);
      const lights = [lerpColor(wood, pale, 0.5), gold, lerpColor(pale, wood, 0.12), nearestHue(withoutColor(colors, gold), 12), lerpColor(paint, pale, 0.45)];
      const usable = lights.filter((color) => contrastRatio(color, ground) >= 2.4);
      const list = usable.length >= 2 ? usable : [lerpColor(pale, wood, 0.15), lerpColor(pale, ground, 0.35)];
      const shift = wrapIndex(index, list.length);
      const paints = list.map((_, i) => paintOf(list[(i + shift) % list.length]));
      const look: Look = {
        groove: lerpColor(ground, deep, 0.72),
        tendril: lerpColor(ground, single ? pale : paint, single ? 0.24 : 0.5),
        shadow: withAlpha(lerpColor(ground, deep, 0.9), 0.5 + 0.3 * relief),
        eye: pale,
        pupil: lerpColor(ground, deep, 0.8),
        thin,
        relief,
      };
      return { paint, ground, paints, look };
    };

    const carvedPanel = (panel: Panel, index: number, design: number, wide: number, turns: number, random: Rand, frame: string, arch: number) => {
      const { ground, paints, look } = schemeOf(index);
      const trace = (grow: number) => {
        const [l, r, t, b] = [panel.x - panel.w / 2 - grow, panel.x + panel.w / 2 + grow, panel.y - panel.h / 2 - grow, panel.y + panel.h / 2 + grow];
        const top = Math.min(arch * panel.w * 0.5, panel.h * 0.3);
        ctx.beginPath();
        ctx.moveTo(l, b);
        ctx.lineTo(l, t + top);
        ctx.bezierCurveTo(l, t + top * 0.4, l + (r - l) * 0.2, t, (l + r) / 2, t);
        ctx.bezierCurveTo(r - (r - l) * 0.2, t, r, t + top * 0.4, r, t + top);
        ctx.lineTo(r, b);
        ctx.closePath();
      };
      if (arch === 0) {
        ctx.beginPath();
        ctx.rect(panel.x - panel.w / 2 - 0.012, panel.y - panel.h / 2 - 0.012, panel.w + 0.024, panel.h + 0.024);
        ctx.fillStyle = frame;
        ctx.fill();
        ctx.beginPath();
        ctx.rect(panel.x - panel.w / 2, panel.y - panel.h / 2, panel.w, panel.h);
      } else {
        trace(0.012);
        ctx.fillStyle = frame;
        ctx.fill();
        trace(0);
      }
      ctx.fillStyle = ground;
      ctx.fill();
      ctx.save();
      ctx.clip();
      // Tool marks in the ground
      if (thin < 0.004) {
        line(ctx, lerpColor(ground, pale, 0.1), 0.0028);
        ctx.beginPath();
        for (let i = 0; i < 90; i++) {
          const [a, b] = [random(), random()];
          const [x, y] = [panel.x + (a - 0.5) * panel.w, panel.y + (b - 0.5) * panel.h];
          ctx.moveTo(x, y);
          ctx.lineTo(x + 0.008, y + 0.003);
        }
        ctx.stroke();
      } else for (let i = 0; i < 180; i++) random();
      // The upper and left walls of the hollow lie in the shade
      ctx.fillStyle = withAlpha(look.groove, 0.75);
      const wall = 0.016 * mix(0.5, 1, relief);
      ctx.fillRect(panel.x - panel.w / 2, panel.y - panel.h / 2, panel.w, wall);
      ctx.fillRect(panel.x - panel.w / 2, panel.y - panel.h / 2, wall, panel.h);
      ctx.translate(panel.x, panel.y + (arch ? panel.h * 0.02 : 0));
      const inner = arch ? { ...panel, h: panel.h * 0.93 } : panel;
      drawCarving(ctx, { x: 0, y: 0, w: inner.w - 0.03, h: inner.h - 0.03 }, design, wide, turns, paints, look, random);
      ctx.restore();
    };

    const board = (panel: Panel, color: string, upright: boolean, random: Rand) => {
      ctx.fillStyle = color;
      ctx.fillRect(panel.x - panel.w / 2 - thin * 0.3, panel.y - panel.h / 2 - thin * 0.3, panel.w + thin * 0.6, panel.h + thin * 0.6);
      ctx.save();
      ctx.beginPath();
      ctx.rect(panel.x - panel.w / 2, panel.y - panel.h / 2, panel.w, panel.h);
      ctx.clip();
      drawGrain(ctx, panel, lerpColor(color, deep, 0.24), upright, thin, random);
      ctx.restore();
      line(ctx, lerpColor(color, pale, 0.28), Math.max(0.0035, thin), 'butt');
      ctx.beginPath();
      ctx.moveTo(panel.x - panel.w / 2 + 0.002, panel.y + panel.h / 2);
      ctx.lineTo(panel.x - panel.w / 2 + 0.002, panel.y - panel.h / 2 + 0.002);
      ctx.lineTo(panel.x + panel.w / 2, panel.y - panel.h / 2 + 0.002);
      ctx.stroke();
      line(ctx, lerpColor(color, deep, 0.62), Math.max(0.0045, thin), 'butt');
      ctx.beginPath();
      ctx.moveTo(panel.x - panel.w / 2, panel.y + panel.h / 2 - 0.002);
      ctx.lineTo(panel.x + panel.w / 2 - 0.002, panel.y + panel.h / 2 - 0.002);
      ctx.lineTo(panel.x + panel.w / 2 - 0.002, panel.y - panel.h / 2);
      ctx.stroke();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.fillStyle = deep;
    ctx.fillRect(-width / 2 / unit, -height / 2 / unit, width / unit, height / unit);

    const cols = Math.ceil(width / 2 / unit / PITCH_X) + 1;
    const rows = Math.ceil(height / 2 / unit / PITCH_Y) + 1;
    const shift = (place(2)() - 0.5) * PITCH_X;
    for (let row = -rows; row <= rows; row++) {
      const cy = row * PITCH_Y + BEAM_H * 0.5;
      for (let col = -cols; col <= cols; col++) {
        const cx = (col + wrapIndex(row, 2) * 0.5) * PITCH_X + shift;
        if (!seen(cx, cy, 0.62)) continue;
        const random = place(3, col, row);
        const own = rolls(random, 8);
        const index = col * 2 + row * 3;
        const design = wrapIndex(firstDesign + col + row * 2, 5);
        const tint = schemeOf(index).paint;

        // Door: frame, one or two carved panels, hinges on the rails
        const door: Panel = { x: cx + POST_W / 2, y: cy, w: DOOR_W - 0.012, h: DOOR_H - 0.012 };
        const base = plank(tint, own[0] < 0.5 ? 0.08 : -0.06);
        board(door, base, true, random);
        const stile = 0.052;
        const rail = 0.088;
        const split = own[1] < 0.45;
        const frame = lerpColor(base, deep, 0.5);
        const inner = { x: door.x, w: door.w - stile * 2 };
        const [top, bottom] = [door.y - door.h / 2 + rail, door.y + door.h / 2 - rail];
        const railAt: number[] = [door.y - door.h / 2 + rail * 0.5, door.y + door.h / 2 - rail * 0.5];
        if (split) {
          const cut = mix(top, bottom, own[2] < 0.5 ? 0.4 : 0.6);
          railAt.push(cut);
          const [h1, h2] = [cut - rail * 0.5 - top, bottom - cut - rail * 0.5];
          // A low panel has room for a single pair or one long beast only
          const fit = (h: number): [number, number, number] =>
            h < inner.w * 0.85 ? [own[3] < 0.55 ? 1 : 5, beastWidth * 0.72, Math.max(2, loops - 1)] : [design, beastWidth * 0.92, Math.max(2, Math.round(loops * 0.7))];
          carvedPanel({ ...inner, y: top + h1 / 2, h: h1 }, index, ...fit(h1), random, frame, 0);
          carvedPanel({ ...inner, y: bottom - h2 / 2, h: h2 }, index + 1, ...fit(h2), random, frame, 0);
        } else {
          carvedPanel({ ...inner, y: (top + bottom) / 2, h: bottom - top }, index, design, beastWidth, loops, random, frame, own[2] < 0.5 ? 1 : 0);
        }
        const side = own[4] < 0.5 ? 1 : -1;
        for (const y of railAt) {
          ctx.save();
          ctx.translate(door.x - (side * door.w) / 2, y);
          ctx.scale(side, 1);
          drawHinge(ctx, door.w * mix(0.62, 0.78, own[5]), Math.max(0.0125, thin * 1.6), iron, thin);
          ctx.restore();
        }
        // Ring to pull the door
        const [rx, ry] = [door.x + side * (door.w / 2 - stile * 0.5), door.y + door.h * 0.06];
        if (thin < 0.007) {
          for (const [color, extra] of [[iron.dark, 0.006], [iron.fill, 0]] as const) {
            line(ctx, color, 0.0075 + extra);
            ctx.beginPath();
            ctx.arc(rx, ry + 0.022, 0.02, 0, TAU);
            ctx.stroke();
          }
          drawNail(ctx, rx, ry, 0.011, iron, thin);
        }
        for (const nx of [-1, 1]) {
          for (let k = 0; k < 6; k++) {
            const y = mix(top, bottom, (k + 0.5) / 6);
            if (nx === side && Math.abs(y - ry) < 0.06) continue;
            drawNail(ctx, door.x + nx * (door.w / 2 - stile * 0.45), y, 0.0065, iron, thin);
          }
        }

        // Post on the left of the door
        const post: Panel = { x: cx - DOOR_W / 2, y: cy, w: POST_W, h: DOOR_H };
        const postTint = plank(schemeOf(index + 2).paint, own[6] < 0.5 ? 0.2 : 0.12);
        board(post, postTint, true, random);
        carvedPanel({ x: post.x, y: post.y, w: POST_W - 0.046, h: DOOR_H - 0.07 }, index + 2, own[7] < 0.35 ? 5 : 1, beastWidth * (own[7] < 0.35 ? 0.42 : 0.36), own[7] < 0.35 ? loops + 2 : loops + 4, random, lerpColor(postTint, deep, 0.5), 0);
        for (const y of [-1, 1]) drawNail(ctx, post.x, post.y + y * (DOOR_H / 2 - 0.017), 0.009, iron, thin);
      }

      // Beam over the row, with a carved row of leaves between two ledges
      const beamY = cy - DOOR_H / 2 - BEAM_H / 2;
      const beamTint = plank(colors[wrapIndex(firstColor + row, colors.length)], 0.04);
      const reach = Math.ceil(width / 2 / unit / PITCH_X) + 1;
      for (let i = -reach; i <= reach; i++) {
        const x = (i + 0.25 + wrapIndex(row, 2) * 0.5) * PITCH_X + shift;
        if (!seen(x, beamY, PITCH_X * 0.6)) continue;
        const random = place(4, i, row);
        board({ x, y: beamY, w: PITCH_X, h: BEAM_H }, beamTint, false, random);
        const ground = schemeOf(row).look.groove;
        ctx.fillStyle = ground;
        ctx.fillRect(x - PITCH_X / 2, beamY - 0.034, PITCH_X, 0.068);
        const count = 6;
        const paints = [paintOf(lerpColor(wood, pale, 0.42)), paintOf(contrastingColor(ground, [gold, pale], 2))];
        for (let k = 0; k < count; k++) {
          const lx = x + ((k + 0.5) / count - 0.5) * PITCH_X;
          const flip = k % 2 ? 1 : -1;
          const { dark, base, line: mark } = paints[k % 2];
          const s = PITCH_X / count;
          for (const [color, grow, dy] of [[dark, 0, 0.004], [base, 0, 0]] as const) {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.moveTo(lx - s * 0.56, beamY + flip * 0.024 + dy);
            ctx.bezierCurveTo(lx - s * 0.3, beamY - flip * (0.044 + grow) + dy, lx + s * 0.2, beamY - flip * 0.036 + dy, lx + s * 0.5, beamY - flip * 0.022 + dy);
            ctx.bezierCurveTo(lx + s * 0.3, beamY + flip * 0.0 + dy, lx + s * 0.1, beamY + flip * 0.034 + dy, lx - s * 0.56, beamY + flip * 0.024 + dy);
            ctx.fill();
          }
          line(ctx, mark, Math.max(0.003, thin * 0.8));
          ctx.beginPath();
          ctx.moveTo(lx - s * 0.44, beamY + flip * 0.018);
          ctx.quadraticCurveTo(lx - s * 0.1, beamY - flip * 0.012, lx + s * 0.36, beamY - flip * 0.018);
          ctx.stroke();
          drawNail(ctx, lx + s * 0.5, beamY - 0.047, 0.005, iron, thin);
        }
      }
    }
    ctx.restore();
  },
};
