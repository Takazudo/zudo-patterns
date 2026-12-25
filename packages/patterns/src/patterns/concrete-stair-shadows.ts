import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'openings', label: 'Openings', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'sunAngle', label: 'Sun Angle (high to low)', min: 25, max: 65, step: 1, defaultValue: 45 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;

/**
 * The town is a real model: x to the right, d away from the viewer, z up, in
 * metres. Fronts are drawn without distortion; depth goes up and to the right.
 */
const KX = 0.3;
const KY = 0.44;
/** One plot, and how much higher the next terrace lies */
const PLOT_W = 4.4;
const PLOT_D = 3.4;
const RISE = 2.1;
const ROW_STEP = RISE + PLOT_D * KY;

const toScreen = (x: number, d: number, z: number): Dot => [x + d * KX, -z - d * KY];

// ── The model ───────────────────────────────────────────────────────────────

interface Opening {
  kind: 'arch' | 'round' | 'square' | 'slit';
  /** Middle and foot, measured from the wall's lower left corner */
  x: number;
  z: number;
  w: number;
  h: number;
  /** Depth of the niche */
  deep: number;
  color: string;
}
interface Block {
  x0: number;
  x1: number;
  d0: number;
  d1: number;
  z0: number;
  z1: number;
  color: string;
  /** Upright cylinder in the same box */
  round?: boolean;
  openings?: Opening[];
  /** A hole right through the wall */
  hole?: Opening;
  /** Water, tiles or a plain roof */
  roof?: 'pool' | 'tiles';
}
/** Something flat that faces the viewer, such as a leaf or a person */
interface Cutout {
  x0: number;
  x1: number;
  d0: number;
  d1: number;
  z0: number;
  z1: number;
  /** Outlines in x and z */
  shapes: Dot[][];
  draw: (ctx: Ctx) => void;
}
interface Plot {
  ground: Block;
  blocks: Block[];
  cutouts: Cutout[];
}

const isCutout = (thing: Block | Cutout): thing is Cutout => 'shapes' in thing;

function openingPath(ctx: Ctx, { kind, x, z, w, h }: Opening, dx = 0, dz = 0) {
  const [left, foot] = [x - w / 2 + dx, -(z + dz)];
  if (kind === 'round') {
    ctx.moveTo(x + dx + w / 2, foot - h / 2);
    ctx.ellipse(x + dx, foot - h / 2, w / 2, h / 2, 0, 0, TAU);
  } else if (kind === 'arch') {
    ctx.moveTo(left, foot);
    ctx.lineTo(left, foot - h + w / 2);
    ctx.arc(x + dx, foot - h + w / 2, w / 2, Math.PI, TAU);
    ctx.lineTo(left + w, foot);
    ctx.closePath();
  } else {
    ctx.rect(left, foot - h, w, h);
  }
}

const HOLE_STEPS = 20;
function holeOutline({ x, z, w, h, kind }: Opening): Dot[] {
  if (kind === 'arch') {
    const points: Dot[] = [[x - w / 2, z], [x + w / 2, z]];
    for (let i = 0; i <= HOLE_STEPS / 2; i++) {
      const angle = (i / (HOLE_STEPS / 2)) * Math.PI;
      points.push([x + (Math.cos(angle) * w) / 2, z + h - w / 2 + (Math.sin(angle) * w) / 2]);
    }
    return points;
  }
  return Array.from({ length: HOLE_STEPS }, (_, i) => [x + (Math.cos((i / HOLE_STEPS) * TAU) * w) / 2, z + h / 2 + (Math.sin((i / HOLE_STEPS) * TAU) * h) / 2]);
}

/** Footprint of a block */
function ring({ x0, x1, d0, d1, round }: Block): Dot[] {
  if (!round) return [[x0, d0], [x1, d0], [x1, d1], [x0, d1]];
  const [cx, cd, rx, rd] = [(x0 + x1) / 2, (d0 + d1) / 2, (x1 - x0) / 2, (d1 - d0) / 2];
  return Array.from({ length: 16 }, (_, i) => [cx + Math.cos((i / 16) * TAU) * rx, cd + Math.sin((i / 16) * TAU) * rd]);
}

// ── Shadows ─────────────────────────────────────────────────────────────────

/** Light moves by `a` to the right and `b` to the back while it falls one metre. */
interface Sun {
  a: number;
  b: number;
}

const area = (points: readonly Dot[]) => points.reduce((sum, [x, y], i) => sum + x * points[(i + 1) % points.length][1] - points[(i + 1) % points.length][0] * y, 0);

/** Convex outline, always in the same direction, so that overlapping shadows add up to one. */
function hull(points: Dot[]): Dot[] {
  const sorted = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const half = (list: Dot[]) => {
    const out: Dot[] = [];
    for (const point of list) {
      while (out.length > 1) {
        const [p, q] = [out[out.length - 2], out[out.length - 1]];
        if ((q[0] - p[0]) * (point[1] - p[1]) - (q[1] - p[1]) * (point[0] - p[0]) > 0) break;
        out.pop();
      }
      out.push(point);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

const directed = (points: Dot[], positive: boolean) => (area(points) > 0 === positive ? points : [...points].reverse());

/** Shadow outlines on a level surface at height z, as x and d. */
function shadowOnLevel(thing: Block | Cutout, z: number, { a, b }: Sun): Dot[][] {
  if (thing.z1 <= z + 0.001) return [];
  const fall = (x: number, d: number, height: number): Dot => [x + a * (height - z), d + b * (height - z)];
  if (isCutout(thing)) return thing.shapes.map((shape) => directed(shape.map(([x, h]) => fall(x, thing.d0, Math.max(h, z))), true));
  const foot = ring(thing);
  const low = Math.max(thing.z0, z);
  const outlines = [hull([...foot.map(([x, d]) => fall(x, d, low)), ...foot.map(([x, d]) => fall(x, d, thing.z1))])];
  if (thing.hole) outlines.push(directed(holeOutline(thing.hole).map(([x, h]) => fall(thing.x0 + x, (thing.d0 + thing.d1) / 2, Math.max(z, thing.z0 + h))), false));
  return outlines;
}

/** Shadow outlines on an upright surface at depth d, as x and z. */
function shadowOnWall(thing: Block | Cutout, d: number, { a, b }: Sun): Dot[][] {
  if (thing.d0 >= d - 0.001) return [];
  const fall = (x: number, depth: number, height: number): Dot => [x + (a / b) * (d - depth), height - (d - depth) / b];
  if (isCutout(thing)) return thing.shapes.map((shape) => directed(shape.map(([x, h]) => fall(x, thing.d0, h)), true));
  const foot = ring(thing).map(([x, depth]): Dot => [x, Math.min(depth, d)]);
  const outlines = [hull([...foot.map(([x, depth]) => fall(x, depth, thing.z0)), ...foot.map(([x, depth]) => fall(x, depth, thing.z1))])];
  if (thing.hole) outlines.push(directed(holeOutline(thing.hole).map(([x, h]) => fall(thing.x0 + x, Math.min(d, (thing.d0 + thing.d1) / 2), thing.z0 + h)), false));
  return outlines;
}

// ── Drawing ─────────────────────────────────────────────────────────────────

interface Look {
  sky: string;
  pale: string;
  ink: string;
  night: string;
  water: string;
  leaf: string;
  skins: string[];
  brights: string[];
  sun: Sun;
  /** How dark a shadow is, 0 to 1 */
  depth: number;
  /** Smallest line in metres that still shows */
  hair: number;
}

class Painter {
  constructor(readonly ctx: Ctx, readonly look: Look) {}

  top = (color: string) => lerpColor(color, this.look.pale, 0.42);
  side = (color: string) => lerpColor(color, this.look.night, this.look.depth * 0.86);
  dim = (color: string) => lerpColor(color, this.look.night, this.look.depth);

  /** Fill a flat face, then lay all shadows over it. */
  face(color: string, outline: () => void, shadows: Dot[][], place: (p: Dot) => Dot, box: readonly [number, number, number, number]) {
    const { ctx } = this;
    ctx.beginPath();
    outline();
    ctx.fillStyle = color;
    ctx.fill('evenodd');
    const near = shadows.filter((points) => {
      let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const [x, y] of points) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
      return x1 > box[0] && x0 < box[1] && y1 > box[2] && y0 < box[3];
    });
    if (near.length === 0) return;
    ctx.save();
    ctx.beginPath();
    outline();
    ctx.clip('evenodd');
    ctx.fillStyle = this.dim(color);
    ctx.beginPath();
    for (const points of near) {
      points.forEach((point, i) => {
        const [x, y] = place(point);
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      });
      ctx.closePath();
    }
    ctx.fill();
    ctx.restore();
  }

  /** A niche in a front wall: its back wall is lit through the opening. */
  niche(opening: Opening, wall: string, through: boolean) {
    const { ctx, look } = this;
    const { deep, x, z, w, h, color } = opening;
    const { a, b } = look.sun;
    const shape = (dx: number, dz: number) => {
      ctx.beginPath();
      openingPath(ctx, opening, dx, dz);
    };
    ctx.save();
    shape(0, 0);
    ctx.clip();
    if (through) {
      ctx.beginPath();
      ctx.rect(x - w, -z - h * 1.5, w * 2, h * 2);
      openingPath(ctx, opening, deep * KX, deep * KY);
      ctx.fillStyle = this.side(wall);
      ctx.fill('evenodd');
      ctx.save();
      ctx.clip('evenodd');
      ctx.fillStyle = this.top(wall);
      ctx.beginPath();
      ctx.moveTo(x - w * 0.2, -z + 1);
      ctx.lineTo(x - w * 0.2, -z - h * 0.4);
      ctx.lineTo(x + w, -z - h * 0.4);
      ctx.lineTo(x + w, -z + 1);
      ctx.fill();
      ctx.restore();
    } else {
      ctx.fillStyle = this.side(wall);
      ctx.fillRect(x - w, -z - h * 1.5, w * 2, h * 2);
      ctx.fillStyle = this.top(wall);
      ctx.beginPath();
      ctx.moveTo(x - w / 2, -z);
      ctx.lineTo(x + w, -z);
      ctx.lineTo(x + w, -z - deep * KY - (opening.kind === 'round' ? h * 0.3 : 0));
      ctx.lineTo(x - w / 2 + (a + KX) * deep, -z - deep * KY - (opening.kind === 'round' ? h * 0.1 : 0));
      ctx.fill();
      shape(deep * KX, deep * KY);
      ctx.fillStyle = this.dim(color);
      ctx.fill();
      ctx.clip();
      shape(deep * (KX + a / b), deep * (KY - 1 / b));
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.restore();
  }

  block(block: Block, near: readonly (Block | Cutout)[]) {
    const { ctx, look } = this;
    const { x0, x1, d0, d1, z0, z1, color, round, openings = [], hole, roof } = block;
    const { a, b } = look.sun;
    const others = near.filter((other) => other !== block);

    if (round) {
      const [cx, cd, rx, rd] = [(x0 + x1) / 2, (d0 + d1) / 2, (x1 - x0) / 2, (d1 - d0) / 2];
      const facets = 34;
      const reach = Math.hypot(a, b);
      for (let i = 0; i < facets; i++) {
        const angle = (at: number) => Math.PI * 1.08 + (at / facets) * Math.PI * 1.02;
        const [p, q] = [angle(i), angle(i + 1)];
        const middle = (p + q) / 2;
        const lit = Math.max(0, -(Math.cos(middle) * a + Math.sin(middle) * b) / reach);
        const tone = lerpColor(this.side(color), lerpColor(color, look.pale, 0.1), Math.min(1, lit * 1.25));
        const [xa, xb] = [cx + Math.cos(p) * rx, cx + Math.cos(q) * rx + (i < facets - 1 ? 0.04 : 0)];
        const [da, db] = [cd + Math.sin(p) * rd, cd + Math.sin(q) * rd];
        const depth = (da + db) / 2;
        const outline = () => [toScreen(xa, da, z0), toScreen(xb, db, z0), toScreen(xb, db, z1), toScreen(xa, da, z1)].forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        const shadows = lit > 0.05 ? others.flatMap((other) => shadowOnWall(other, depth, look.sun)) : [];
        this.face(tone, outline, shadows, ([x, z]) => toScreen(x, depth, z), [Math.min(xa, xb), Math.max(xa, xb), z0, z1]);
      }
      for (const { x, z, w, h } of openings) {
        const [sx, sy] = toScreen(x0 + x, d0 + 0.02, z0 + z);
        ctx.fillStyle = this.dim(this.side(color));
        ctx.beginPath();
        ctx.roundRect(sx - w / 2, sy - h, w, h, w / 2);
        ctx.fill();
      }
      const lid = () => {
        const points = ring(block);
        points.forEach(([x, d], i) => {
          const [sx, sy] = toScreen(x, d, z1);
          if (i) ctx.lineTo(sx, sy);
          else ctx.moveTo(sx, sy);
        });
        ctx.closePath();
      };
      this.face(this.top(color), lid, others.flatMap((other) => shadowOnLevel(other, z1, look.sun)), ([x, d]) => toScreen(x, d, z1), [x0, x1, d0, d1]);
      return;
    }

    // Right side: it never sees the sun.
    ctx.fillStyle = this.side(color);
    ctx.beginPath();
    for (const [x, y] of [toScreen(x1, d0, z0), toScreen(x1, d1, z0), toScreen(x1, d1, z1), toScreen(x1, d0, z1)]) ctx.lineTo(x, y);
    ctx.fill();

    const [fx, fy] = toScreen(x0, d0, z0);
    const front = () => {
      ctx.rect(fx, fy - (z1 - z0), x1 - x0, z1 - z0);
      if (hole) {
        ctx.translate(fx, fy);
        openingPath(ctx, hole);
        ctx.translate(-fx, -fy);
      }
    };
    this.face(color, front, others.flatMap((other) => shadowOnWall(other, d0, look.sun)), ([x, z]) => toScreen(x, d0, z), [x0, x1, z0, z1]);
    ctx.save();
    ctx.translate(fx, fy);
    for (const opening of openings) this.niche(opening, color, false);
    if (hole) this.niche({ ...hole, deep: d1 - d0 }, color, true);
    ctx.restore();

    const level = (inset: number) => () => {
      const corners = [toScreen(x0 + inset, d0 + inset, z1), toScreen(x1 - inset, d0 + inset, z1), toScreen(x1 - inset, d1 - inset, z1), toScreen(x0 + inset, d1 - inset, z1)];
      corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
    };
    const shadows = others.flatMap((other) => shadowOnLevel(other, z1, look.sun));
    const box = [x0, x1, d0, d1] as const;
    this.face(this.top(color), level(0), shadows, ([x, d]) => toScreen(x, d, z1), box);
    if (roof === 'pool') {
      this.face(look.water, level(0.26), shadows, ([x, d]) => toScreen(x, d, z1), box);
      ctx.save();
      ctx.beginPath();
      level(0.26)();
      ctx.clip();
      ctx.strokeStyle = lerpColor(look.water, look.pale, 0.6);
      ctx.lineWidth = Math.max(0.035, look.hair);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < 7; i++) {
        const [x, y] = toScreen(mix(x0, x1, mod(i * 0.37 + 0.12, 1)), mix(d0, d1, (i + 0.8) / 8), z1);
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + 0.12, y - 0.07, x + 0.24, y);
        ctx.quadraticCurveTo(x + 0.36, y + 0.07, x + 0.48, y);
      }
      ctx.stroke();
      ctx.restore();
    } else if (roof === 'tiles' && look.hair < 0.045) {
      ctx.strokeStyle = this.side(lerpColor(this.top(color), color, 0.6));
      ctx.globalAlpha = 0.4;
      ctx.lineWidth = Math.max(0.02, look.hair * 0.8);
      ctx.beginPath();
      for (let x = Math.ceil(x0 / 1.1) * 1.1; x < x1; x += 1.1) {
        ctx.moveTo(...toScreen(x, d0, z1));
        ctx.lineTo(...toScreen(x, d1, z1));
      }
      for (let d = d0 + 1.1; d < d1; d += 1.1) {
        ctx.moveTo(...toScreen(x0, d, z1));
        ctx.lineTo(...toScreen(x1, d, z1));
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }
}

// ── What stands on a plot ───────────────────────────────────────────────────

interface Build {
  look: Look;
  rand: Rand;
  /** Lower left front corner of the plot */
  x: number;
  d: number;
  z: number;
  plaster: string;
  second: string;
  concrete: string;
  openings: number;
  steps: number;
  /** Fewer and larger parts when a plot gets small */
  plain: boolean;
}

function windows(build: Build, w: number, h: number, door: boolean): Opening[] {
  const { rand, second, look, openings } = build;
  const size = mix(0.72, 1.16, openings);
  const [kind, there, spread, tone] = rolls(rand, 4);
  const color = tone < 0.5 ? second : lerpColor(second, look.pale, 0.3);
  const list: Opening[] = [];
  if (door) {
    const wide = Math.min(1.05, w * 0.36);
    list.push({ kind: kind < 0.7 ? 'arch' : 'square', x: w * (spread < 0.5 ? 0.3 : 0.7), z: 0, w: wide, h: Math.min(1.75, h * 0.72), deep: 0.55, color });
    if (there < openings) list.push({ kind: 'round', x: w * (spread < 0.5 ? 0.72 : 0.28), z: h * 0.42, w: Math.min(0.95, w * 0.3) * size, h: Math.min(0.95, w * 0.3) * size, deep: 0.32, color });
    return list;
  }
  if (there > openings) return list;
  if (kind < 0.4) list.push({ kind: 'round', x: w / 2, z: h * 0.24, w: Math.min(w * 0.5, h * 0.54) * size, h: Math.min(w * 0.5, h * 0.54) * size, deep: 0.4, color });
  else if (kind < 0.7) for (const t of [0.24, 0.5, 0.76]) list.push({ kind: 'slit', x: w * t, z: h * 0.24, w: w * 0.13 * size, h: h * 0.5 * size, deep: 0.24, color });
  else for (const t of [0.3, 0.7]) list.push({ kind: 'arch', x: w * t, z: h * 0.2, w: w * 0.25 * size, h: h * 0.56 * size, deep: 0.3, color });
  return list;
}

/** Low walls round a roof terrace */
function parapet(on: Block, color: string, height: number): Block[] {
  const { x0, x1, d0, d1, z1 } = on;
  const t = 0.16;
  const wall = { z0: z1, z1: z1 + height, color };
  return [
    { ...wall, x0, x1, d0: d1 - t, d1 },
    { ...wall, x0, x1: x0 + t, d0: d0 + t, d1: d1 - t },
    { ...wall, x0: x1 - t, x1, d0: d0 + t, d1: d1 - t },
    { ...wall, x0, x1, d0, d1: d0 + t },
  ];
}

type Builder = (build: Build) => Partial<Plot>;

const house: Builder = (build) => {
  const { rand, x, d, z, plaster, second, plain } = build;
  const [tall, wide, over, side, roofRoll] = rolls(rand, 5);
  const h = mix(2.5, 3.5, tall);
  const w = mix(3, 3.9, wide);
  const x0 = x + (PLOT_W - w) * side;
  const main: Block = { x0, x1: x0 + w, d0: d + 1.15, d1: d + PLOT_D, z0: z, z1: z + h, color: plaster, openings: windows(build, w, h, true), roof: 'tiles' };
  const uw = w * mix(0.42, 0.56, over);
  const ux = side < 0.5 ? x0 + w - uw : x0;
  const upper: Block = { x0: ux, x1: ux + uw, d0: d + 1.75, d1: d + PLOT_D, z0: z + h, z1: z + h + mix(1.5, 2.1, over), color: roofRoll < 0.6 ? second : plaster, openings: windows(build, uw, 1.7, false) };
  const low: Block = side < 0.5 ? { ...main, x1: ux } : { ...main, x0: ux + uw };
  return { blocks: [main, upper, ...(plain ? [] : parapet(low, plaster, 0.42))] };
};

/** A straight flight between two walls that climbs to the next terrace */
const frontStairs: Builder = ({ rand, x, d, z, plaster, second, concrete, steps }) => {
  const [wide, side, high, pale] = rolls(rand, 4);
  const w = mix(2.1, 2.9, wide);
  const x0 = x + 0.45 + (PLOT_W - w - 0.9) * side;
  const count = steps;
  const [from, to] = [d + 0.55, d + PLOT_D];
  const color = pale < 0.5 ? concrete : lerpColor(plaster, concrete, 0.45);
  const blocks: Block[] = Array.from({ length: count }, (_, i) => ({
    x0, x1: x0 + w, d0: mix(from, to, i / count), d1: mix(from, to, (i + 1) / count), z0: z, z1: z + (RISE * (i + 1)) / count, color,
  }));
  const cheek = 0.42;
  const wall = { d0: d + 0.35, d1: to, z0: z, color: plaster };
  blocks.push({ ...wall, x0: x0 - cheek, x1: x0, z1: z + RISE + mix(0.5, 1.2, high) });
  blocks.push({ ...wall, x0: x0 + w, x1: x0 + w + cheek, z1: z + RISE * 0.72, color: second });
  return { blocks };
};

/** A flight along a wall, up to a roof terrace */
const sideStairs: Builder = (build) => {
  const { rand, x, d, z, plaster, second, concrete, steps, plain } = build;
  const [tall, tone, extra] = rolls(rand, 3);
  const h = mix(2.3, 3, tall);
  const count = steps;
  const [left, right] = [x + 0.9, x + 4.1];
  const blocks: Block[] = Array.from({ length: count }, (_, i) => ({
    x0: mix(left, right, i / count), x1: mix(left, right, (i + 1) / count), d0: d + 0.85, d1: d + 1.75, z0: z, z1: z + h * (1 - i / count), color: tone < 0.5 ? concrete : second,
  }));
  const wall: Block = { x0: x + 0.1, x1: x + 4.15, d0: d + 1.75, d1: d + PLOT_D, z0: z, z1: z + h, color: plaster, roof: 'tiles' };
  const tower: Block = { x0: x + 0.1, x1: x + mix(1.4, 1.9, extra), d0: d + 2.1, d1: d + PLOT_D, z0: z + h, z1: z + h + mix(1.6, 2.2, extra), color: second, openings: windows(build, mix(1.4, 1.9, extra) - 0.1, 1.8, false) };
  const landing: Block = { x0: x + 0.1, x1: x + 0.9, d0: d + 0.85, d1: d + 1.75, z0: z, z1: z + h, color: plaster, openings: [] };
  const rail: Block[] = plain ? [] : [{ x0: x + 2, x1: x + 4.15, d0: d + PLOT_D - 0.16, d1: d + PLOT_D, z0: z + h, z1: z + h + 0.42, color: plaster }];
  return { blocks: [wall, landing, ...blocks, tower, ...rail] };
};

const roundTower: Builder = ({ rand, x, d, z, plaster, second, openings }) => {
  const [tall, fat, side, there, crown] = rolls(rand, 5);
  const r = mix(1.05, 1.35, fat);
  const cx = x + mix(1.6, 2.7, side);
  const cd = d + 2.05;
  const h = mix(3.4, 4.5, tall);
  const slits: Opening[] = [0.34, 0.56, 0.78].slice(0, 1 + Math.round(there * openings * 2)).map((t, i) => ({ kind: 'slit', x: r * (0.72 + i * 0.16), z: h * t - 0.4, w: 0.2, h: 0.72, deep: 0.2, color: second }));
  const tower: Block = { x0: cx - r, x1: cx + r, d0: cd - r, d1: cd + r, z0: z, z1: z + h, color: plaster, round: true, openings: slits };
  const hat: Block = { x0: cx - r * 0.55, x1: cx + r * 0.55, d0: cd - r * 0.55, d1: cd + r * 0.55, z0: z + h, z1: z + h + mix(0.5, 1, crown), color: second, round: true };
  const bench: Block = side < 0.5
    ? { x0: x + 3.3, x1: x + 4.2, d0: d + 0.9, d1: d + 1.7, z0: z, z1: z + mix(0.6, 1.4, crown), color: second }
    : { x0: x + 0.2, x1: x + 1.1, d0: d + 0.9, d1: d + 1.7, z0: z, z1: z + mix(0.6, 1.4, crown), color: second };
  return { blocks: [tower, ...(crown < 0.65 ? [hat] : []), bench] };
};

/** A tall free wall with a large round opening */
const moonGate: Builder = ({ rand, x, d, z, plaster, second, openings }) => {
  const [size, side, tall, kind] = rolls(rand, 4);
  const h = mix(3.5, 4.4, tall);
  const w = mix(2.1, 2.7, size) * mix(0.72, 1.06, openings);
  const hole: Opening = kind < 0.65 ? { kind: 'round', x: mix(1.6, 2.5, side), z: 0.42, w, h: w, deep: 0, color: second } : { kind: 'arch', x: mix(1.6, 2.5, side), z: 0, w: w * 0.8, h: h * 0.76, deep: 0, color: second };
  const wall: Block = { x0: x + 0.12, x1: x + 4.22, d0: d + 1.5, d1: d + 2.1, z0: z, z1: z + h, color: plaster, hole };
  const plinth: Block = { x0: x + (side < 0.5 ? 3 : 0.3), x1: x + (side < 0.5 ? 4 : 1.3), d0: d + 0.4, d1: d + 1.1, z0: z, z1: z + 0.7, color: second };
  return { blocks: [wall, plinth] };
};

function palm({ rand, look, x, d, z }: Build, foot: number): Cutout {
  const [tall, lean, turn] = rolls(rand, 3);
  const h = mix(2.7, 3.7, tall);
  const bend = (lean - 0.5) * 0.9;
  const at = (t: number): Dot => [x + bend * t * t, z + foot + h * t];
  const trunk: Dot[] = [];
  for (let i = 0; i <= 6; i++) trunk.push([at(i / 6)[0] - mix(0.13, 0.07, i / 6), at(i / 6)[1]]);
  for (let i = 6; i >= 0; i--) trunk.push([at(i / 6)[0] + mix(0.13, 0.07, i / 6), at(i / 6)[1]]);
  const [cx, cz] = at(1);
  const fronds: Dot[][] = Array.from({ length: 9 }, (_, i) => {
    const angle = Math.PI * (-0.18 + (i / 8) * 1.36) + (turn - 0.5) * 0.2;
    const long = mix(1.25, 1.6, mod(i * 0.61, 1));
    const spine = (t: number): Dot => [cx + Math.cos(angle) * long * t, cz + Math.sin(angle) * long * t * 0.85 - t * t * 0.72 * (1.15 - Math.sin(angle) * 0.35)];
    const upper: Dot[] = [];
    const lower: Dot[] = [];
    const cuts = 7;
    for (let k = 0; k <= cuts; k++) {
      const t = k / cuts;
      const [px, pz] = spine(t);
      const half = 0.21 * Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.88));
      upper.push([px, pz + half * 0.35]);
      // Notched like a real leaf
      lower.push([px, pz - half * 0.35]);
      if (k < cuts) lower.push([spine(t + 0.09)[0], spine(t + 0.09)[1] - half * 1.7]);
    }
    return [...upper, ...lower.reverse()];
  });
  const paint = (ctx: Ctx, color: string, points: Dot[]) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [px, pz] of points) ctx.lineTo(...toScreen(px, d, pz));
    ctx.fill();
  };
  return {
    x0: x - 1.7, x1: x + 1.7, d0: d, d1: d + 0.01, z0: z + foot, z1: z + foot + h + 1.4,
    shapes: [trunk, ...fronds],
    draw: (ctx) => {
      paint(ctx, lerpColor(look.leaf, look.night, 0.62), trunk);
      fronds.forEach((frond, i) => paint(ctx, i % 2 ? look.leaf : lerpColor(look.leaf, look.night, 0.34), frond));
    },
  };
}

const garden: Builder = (build) => {
  const { rand, x, d, z, second, concrete } = build;
  const [side, water, low] = rolls(rand, 3);
  const px = x + (side < 0.5 ? 1 : 3.3);
  const planter: Block = { x0: px - 0.62, x1: px + 0.62, d0: d + 1.5, d1: d + 2.6, z0: z, z1: z + 0.5, color: second };
  const pool: Block = { x0: x + (side < 0.5 ? 1.95 : 0.2), x1: x + (side < 0.5 ? 4.2 : 2.4), d0: d + 0.6, d1: d + 2.9, z0: z, z1: z + 0.2, color: concrete, roof: 'pool' };
  const seat: Block = { x0: pool.x0, x1: pool.x1, d0: d + 1.6, d1: d + 2.8, z0: z, z1: z + mix(0.8, 1.8, low), color: second };
  return { blocks: [planter, water < 0.7 ? pool : seat], cutouts: [palm({ ...build, x: px, d: d + 2 }, 0.5)] };
};

/** One person in a long coat or dress, a little over a metre and a half tall */
function person({ rand, look, x, d, z }: Build): Cutout {
  const [skinRoll, coatRoll, hatRoll, flip] = rolls(rand, 4);
  const side = flip < 0.5 ? 1 : -1;
  const skin = pick(look.skins, skinRoll);
  const coat = contrastingColor(skin, [pick(look.brights, coatRoll), ...look.brights, look.ink], 1.9);
  const hat = contrastingColor(coat, [hatRoll < 0.5 ? look.pale : look.ink, look.pale, look.ink], 1.8);
  const p = (points: Dot[]): Dot[] => points.map(([px, pz]) => [x + px * side * 1.12, z + pz * 1.12]);
  const legs = [p([[-0.13, 0], [-0.03, 0], [0, 0.55], [-0.13, 0.55]]), p([[0.09, 0.02], [0.2, 0.02], [0.12, 0.55], [0, 0.55]])];
  const body = p([[-0.26, 0.42], [0.24, 0.42], [0.15, 0.95], [0.16, 1.22], [0.08, 1.31], [-0.08, 1.31], [-0.16, 1.22], [-0.15, 0.95]]);
  const arm = p([[0.1, 1.24], [0.2, 1.18], [0.32, 0.86], [0.24, 0.82]]);
  const head = p(Array.from({ length: 10 }, (_, i): Dot => [Math.cos((i / 10) * TAU) * 0.115, 1.44 + Math.sin((i / 10) * TAU) * 0.135]));
  const brim = p([[-0.27, 1.5], [0.27, 1.5], [0.13, 1.55], [0.11, 1.68], [-0.11, 1.68], [-0.13, 1.55]]);
  return {
    x0: x - 0.4, x1: x + 0.4, d0: d, d1: d + 0.01, z0: z, z1: z + 1.9,
    shapes: [...legs, body, arm, head, brim],
    draw: (ctx) => {
      const paint = (color: string, points: Dot[]) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const [px, pz] of points) ctx.lineTo(...toScreen(px, d, pz));
        ctx.fill();
      };
      for (const leg of legs) paint(contrastingColor(coat, [look.ink, look.pale], 1.6), leg);
      paint(coat, body);
      paint(lerpColor(coat, look.ink, 0.25), arm);
      paint(skin, head);
      paint(hat, brim);
    },
  };
}

/** Back to front. Two things that hide each other are apart along at least one axis. */
function inOrder<T extends Block | Cutout>(things: T[]): T[] {
  const e = 0.001;
  const behind = (p: T, q: T) => p.d0 >= q.d1 - e || p.x1 <= q.x0 + e || p.z1 <= q.z0 + e;
  const rest = [...things];
  const out: T[] = [];
  while (rest.length > 0) {
    let next = rest.findIndex((thing) => rest.every((other) => other === thing || !(behind(other, thing) && !behind(thing, other))));
    if (next < 0) next = 0;
    out.push(...rest.splice(next, 1));
  }
  return out;
}

// scheme-mode: semantic — palette hues for plaster, sky, water and leaves; lightest and darkest colour for sun and shade
export const concreteStairShadows: PatternGenerator = {
  name: 'concrete-stair-shadows',
  displayName: 'Concrete Stair Shadows',
  description:
    'Bold modern houses of concrete and coloured plaster climb a hill in hard sunlight. Long sharp shadows fold over stairs, round openings, curved towers and roof terraces, with pools, palms and one small person under a strip of sky.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const openings = getParam(options, paramDefs, 'openings');
    const sunAngle = getParam(options, paramDefs, 'sunAngle');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const [mirror, plasterRoll, slide, order, cloudRoll] = rolls(rand, 5);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = [...new Set(withoutColor(withoutColor(byLight, ink), pale))].filter((color) => contrastRatio(color, pale) >= 1.3);
    const poor = found.length < 2;
    const colors = poor ? [0.42, 0.86, 0.62].map((t) => lerpColor(ink, pale, t)) : found;
    const dark = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const blue = poor ? colors[0] : nearestHue(colors, 212);
    // Walls keep to a few neighbouring colours, so the shadows stay the strongest thing.
    const walls = withoutColor(colors, blue);
    const start = Math.floor(plasterRoll * walls.length);
    const plasters = [0, 1, 2].map((i) => walls[(start + i) % walls.length]).map((color) => (contrastRatio(color, pale) > 6 ? lerpColor(color, pale, 0.3) : color));
    const night = lerpColor(ink, blue, poor ? 0 : 0.38);
    const concrete = lerpColor(pale, night, poor ? 0.06 : 0.16);
    const tilt = ((sunAngle - 25) / 40) * 0.95 + 0.42;
    const look: Look = {
      sky: dark ? lerpColor(blue, night, 0.35) : poor ? lerpColor(ink, pale, 0.3) : lerpColor(blue, pale, 0.14),
      pale,
      ink,
      night,
      water: lerpColor(blue, pale, 0.3),
      leaf: poor ? lerpColor(ink, pale, 0.16) : nearestHue(withoutColor(colors, blue), 135),
      skins: !poor && hasWarmth(found) ? ['#e9b58c', '#b87a52', '#7a4a30'] : [lerpColor(ink, pale, 0.7), lerpColor(ink, pale, 0.4)],
      brights: colors,
      sun: { a: tilt, b: 0.62 },
      depth: poor ? 0.7 : 0.52,
      hair: 0,
    };

    // ── Sizes ──
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = (short * 0.09 * blockSize) / Math.pow(granularity, 0.78);
    look.hair = 0.9 / unit;
    const painter = new Painter(ctx, look);
    ctx.fillStyle = look.sky;
    ctx.fillRect(0, 0, width, height);
    // Flat clouds and the upper edge of the sky
    ctx.fillStyle = lerpColor(look.sky, pale, 0.5);
    for (let i = 0; i < 4; i++) {
      const [cx, cy, long] = rolls(place(i, 0, 7), 3);
      const [x, y, w] = [((i + cx + cloudRoll) / 4) * width, short * mix(0.03, 0.17, cy), short * mix(0.16, 0.34, long)];
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y, w, short * 0.022, short * 0.011);
      ctx.roundRect(x - w * 0.2, y - short * 0.018, w * 0.55, short * 0.024, short * 0.012);
      ctx.fill();
    }

    ctx.translate(width / 2, short * 0.13 + 5.1 * unit);
    ctx.scale(mirror < 0.5 ? unit : -unit, unit);
    const half = width / unit / 2;
    const depth = (height - short * 0.13) / unit - 5.1;
    const rows = Math.max(1, Math.ceil((depth + 1) / ROW_STEP));
    const cols = Math.ceil((half + rows * PLOT_D * KX) / PLOT_W) + 2;
    const steps = unit > 26 ? 9 : unit > 15 ? 7 : 5;
    const plain = unit < 15;
    const slideX = (slide - 0.5) * PLOT_W;

    // Row 0 is the highest terrace, against the sky.
    const originX = (row: number, col: number) => col * PLOT_W + slideX + row * (PLOT_D * KX + PLOT_W * 0.38);
    const plots = new Map<string, Plot>();
    const spin = Math.floor(order * 7);
    const makePlot = (row: number, col: number): Plot => {
      const own = place(col, row);
      const [kindRoll, tone, swap] = rolls(own, 3);
      const build: Build = {
        look, rand: forkRand(own), x: originX(row, col), d: -row * PLOT_D, z: -row * RISE,
        plaster: plasters[Math.floor(tone * 3)], second: plasters[(Math.floor(tone * 3) + (swap < 0.5 ? 1 : 2)) % 3], concrete, openings, steps, plain,
      };
      // Neighbours in a row and across rows always get different buildings.
      const slot = mod(col * 2 + row * 3 + spin + (kindRoll < 0.3 ? 1 : 0), 7);
      const builders: Builder[] = row === 0 ? [house, moonGate, roundTower, sideStairs, garden, house, moonGate] : [frontStairs, house, garden, sideStairs, frontStairs, roundTower, moonGate];
      const { blocks = [], cutouts = [] } = builders[slot](build);
      return {
        ground: { x0: build.x, x1: build.x + PLOT_W, d0: build.d, d1: build.d + PLOT_D, z0: build.z - RISE, z1: build.z, color: concrete, roof: 'tiles' },
        blocks,
        cutouts,
      };
    };
    const plotAt = (row: number, col: number): Plot => {
      const key = `${row} ${col}`;
      let plot = plots.get(key);
      if (!plot) {
        plot = makePlot(row, col);
        plots.set(key, plot);
      }
      return plot;
    };
    // One person, as close to the middle as the houses in front allow
    const walkerRand = forkRand(rand);
    const spots: { row: number; col: number; x: number; far: number }[] = [];
    for (let row = 0; row < Math.min(rows, 5); row++) {
      const middle = Math.floor(-originX(row, 0) / PLOT_W);
      for (let col = middle - 2; col <= middle + 3; col++) {
        for (const dx of [0.7, 2.2, 3.7]) {
          const x = originX(row, col) + dx;
          const d = -row * PLOT_D + 0.28;
          const [sx, sy] = toScreen(x, d, -row * RISE);
          if (sy > depth - 0.3 || Math.abs(sx) > half - 1) continue;
          const hidden = [plotAt(row, col - 1), plotAt(row, col), ...[-3, -2, -1, 0, 1].flatMap((c) => [plotAt(row + 1, col + c), plotAt(row + 2, col + c - 1)])].some((plot) =>
            [...plot.blocks, ...plot.cutouts].some((block) => {
              if (block.d0 > d) return false;
              const [bx, by] = toScreen(block.x0, block.d0, block.z0);
              const back = block.d1 - block.d0;
              return bx < sx + 0.5 && bx + block.x1 - block.x0 + back * KX > sx - 0.5 && by > sy - 1.9 && by - (block.z1 - block.z0) - back * KY < sy + 0.1;
            }),
          );
          if (!hidden) spots.push({ row, col, x, far: Math.hypot(sx, (sy - depth * 0.4) * 1.4) });
        }
      }
    }
    const spot = spots.sort((p, q) => p.far - q.far)[0];
    if (spot) {
      const { row, col, x } = spot;
      plotAt(row, col).cutouts.push(person({ look, rand: walkerRand, x, d: -row * PLOT_D + 0.28, z: -row * RISE, plaster: concrete, second: concrete, concrete, openings, steps, plain }));
    }

    const base = (row: number) => Math.floor(-originX(row, 0) / PLOT_W);
    for (let row = 0; row < rows + 1; row++) {
      const middle = base(row);
      const shown = (col: number) => {
        const left = originX(row, col) - row * PLOT_D * KX;
        return left < half + 1 && left + PLOT_W + PLOT_D * KX > -half - 1;
      };
      const range = Array.from({ length: cols * 2 + 6 }, (_, i) => middle - cols - 3 + i).filter(shown);
      const near = (col: number): (Block | Cutout)[] => {
        const list: (Block | Cutout)[] = [];
        // Light comes from the left and the front, so only plots there can cast a shadow here.
        for (const [r, from, to] of [[row, col - 2, col], [row + 1, col - 4, col + 1]]) {
          for (let c = from; c <= to; c++) {
            const plot = plotAt(r, c);
            list.push(...plot.blocks, ...plot.cutouts);
          }
        }
        return list;
      };
      for (const col of range) painter.block(plotAt(row, col).ground, near(col));
      for (const col of range) {
        const plot = plotAt(row, col);
        const casters = near(col);
        for (const thing of inOrder<Block | Cutout>([...plot.blocks, ...plot.cutouts])) {
          if (isCutout(thing)) thing.draw(ctx);
          else painter.block(thing, casters);
        }
      }
    }
    ctx.restore();
  },
};
