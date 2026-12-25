import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trackWidth', label: 'Track Width', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'trains', label: 'Trains', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'scenery', label: 'Scenery', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.85 }),
];

const TAU = Math.PI * 2;
/** One cell of the railway holds one or two pieces of track. Shares of the canvas's short side. */
const CELL = 0.46;
const TRACK = 0.076;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  wood: string;
  woodDark: string;
  woodLight: string;
  leaf: string;
  gold: string;
  fur: string;
  brights: string[];
  /** Pixels per unit */
  unit: number;
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** A pen for things drawn about their own origin. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
  ) {}
  form(color: string, trace: (ctx: Ctx) => void, rim = 0.05) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(rim, 1.3 / pixel);
    ctx.strokeStyle = deep(look, color, 0.74);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.roundRect(x, y, w, h, r);
    this.ctx.fill();
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
    this.ctx.fill();
  }
  facet(color: string, ...points: Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.fill();
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  }
  curve(color: string, width: number, a: Dot, b: Dot, c: Dot, d: Dot) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.bezierCurveTo(...b, ...c, ...d);
    ctx.stroke();
  }
}

// ── Track ───────────────────────────────────────────────────────────────────

interface Path {
  points: Dot[];
  /** Distance from the start to each point */
  along: number[];
}

function pathOf(points: Dot[]): Path {
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  return { points, along };
}

function onPath({ points, along }: Path, distance: number): Dot {
  let i = 1;
  while (i < points.length - 1 && along[i] < distance) i++;
  const t = (distance - along[i - 1]) / (along[i] - along[i - 1] || 1);
  return [mix(points[i - 1][0], points[i][0], t), mix(points[i - 1][1], points[i][1], t)];
}

function strokePath(ctx: Ctx, points: readonly Dot[], shift = 0) {
  const last = points.length - 1;
  for (let i = 0; i <= last; i++) {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(last, i + 1)]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [x, y] = [points[i][0] - ((b[1] - a[1]) / long) * shift, points[i][1] + ((b[0] - a[0]) / long) * shift];
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
}

/** Where a track crosses from one cell to the next, and in which direction. */
interface Gate {
  at: Dot;
  /** Unit vector to the right or down, across the border */
  way: Dot;
}

interface Route {
  /** Sides 0 to 3 are right, down, left, up; -1 is a buffer in the middle of the cell. */
  from: number;
  to: number;
  path: Path;
  high: boolean;
}

const STEPS = 18;

function curveBetween(from: Dot, fromWay: Dot, to: Dot, toWay: Dot): Path {
  const reach = Math.hypot(to[0] - from[0], to[1] - from[1]) * 0.4;
  const b: Dot = [from[0] + fromWay[0] * reach, from[1] + fromWay[1] * reach];
  const c: Dot = [to[0] - toWay[0] * reach, to[1] - toWay[1] * reach];
  return pathOf(
    Array.from({ length: STEPS + 1 }, (_, i) => {
      const t = i / STEPS;
      const u = 1 - t;
      const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      return [p * from[0] + q * b[0] + r * c[0] + s * to[0], p * from[1] + q * b[1] + r * c[1] + s * to[1]] as const;
    }),
  );
}

/** Wooden rails: a thick plank with two grooves and printed sleepers. */
function layTrack(ctx: Ctx, look: Look, paths: readonly Path[], width: number, thick: number) {
  const { unit } = look;
  const rim = Math.max(width * 0.1, 1.2 / unit);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  const pass = (color: string, line: number, shift = 0) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = line;
    ctx.beginPath();
    for (const { points } of paths) strokePath(ctx, points, shift);
    ctx.stroke();
  };
  const outline = deep(look, look.woodDark, 0.6);
  ctx.save();
  ctx.translate(0, thick);
  pass(outline, width + rim * 2);
  ctx.restore();
  pass(outline, width + rim * 2);
  ctx.save();
  ctx.translate(0, thick * 0.6);
  pass(look.woodDark, width);
  ctx.restore();
  pass(look.wood, width);
  if (width * unit < 9) {
    pass(outline, width * 0.36);
    return;
  }
  // Sleepers
  ctx.strokeStyle = lerpColor(look.wood, look.woodDark, 0.5);
  ctx.lineWidth = width * 0.17;
  ctx.beginPath();
  for (const path of paths) {
    const total = path.along[path.along.length - 1];
    const count = Math.max(1, Math.round(total / (width * 0.52)));
    for (let i = 0; i < count; i++) {
      const s = ((i + 0.5) / count) * total;
      const [a, b, c] = [onPath(path, s), onPath(path, Math.max(0, s - 0.004)), onPath(path, Math.min(total, s + 0.004))];
      const long = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
      const [nx, ny] = [(-(c[1] - b[1]) / long) * width * 0.4, ((c[0] - b[0]) / long) * width * 0.4];
      ctx.moveTo(a[0] - nx, a[1] - ny);
      ctx.lineTo(a[0] + nx, a[1] + ny);
    }
  }
  ctx.stroke();
  for (const side of [-1, 1]) {
    pass(look.woodLight, width * 0.19, side * width * 0.25 + width * 0.03);
    pass(outline, width * 0.12, side * width * 0.25);
  }
}

/** Seam between two pieces with the round peg of one in the socket of the other. */
function drawSeam(ctx: Ctx, look: Look, { at, way }: Gate, width: number) {
  const outline = deep(look, look.woodDark, 0.6);
  const [x, y] = way;
  const half = width / 2;
  ctx.strokeStyle = outline;
  ctx.lineWidth = Math.max(width * 0.05, 1 / look.unit);
  ctx.lineCap = 'butt';
  ctx.fillStyle = look.woodLight;
  ctx.beginPath();
  const [px, py] = [at[0] + x * width * 0.27, at[1] + y * width * 0.27];
  const angle = Math.atan2(y, x);
  ctx.moveTo(at[0] + y * width * 0.055, at[1] - x * width * 0.055);
  ctx.arc(px, py, width * 0.13, angle + Math.PI + 0.45, angle + Math.PI - 0.45);
  ctx.lineTo(at[0] - y * width * 0.055, at[1] + x * width * 0.055);
  ctx.fill();
  ctx.moveTo(at[0] - y * half, at[1] + x * half);
  ctx.lineTo(at[0] + y * half, at[1] - x * half);
  ctx.stroke();
}

// ── Rolling stock, seen from above. The nose points right; one unit long. ───

type Vehicle = (pen: Pen, color: string, second: string, roll: number) => void;

function chassis(pen: Pen, length: number, width: number) {
  const { look } = pen;
  const dark = deep(look, look.ink, 0);
  for (const x of [-length * 0.3, length * 0.3]) {
    for (const side of [-1, 1]) pen.flat(dark, x - 0.12, side * (width / 2 + 0.02) - 0.055, 0.24, 0.11, 0.05);
  }
}

const engine: Vehicle = (pen, color, second) => {
  const { look } = pen;
  chassis(pen, 1, 0.52);
  pen.box(deep(look, color, 0.28), -0.5, -0.26, 1.0, 0.52, [0.08, 0.22, 0.22, 0.08], 0.07);
  pen.box(color, -0.12, -0.185, 0.58, 0.37, [0.05, 0.17, 0.17, 0.05], 0.05);
  pen.flat(light(look, color, 0.5), -0.1, -0.12, 0.5, 0.08, 0.04);
  for (const x of [0.02, 0.18]) pen.line(look.gold, 0.035, [x, -0.18], [x, 0.18]);
  pen.ball(look.gold, 0.1, 0, 0.075, 0.075, 0, 0.045);
  pen.ball(deep(look, second, 0.35), 0.32, 0, 0.115, 0.115, 0, 0.05);
  pen.disc(look.ink, 0.32, 0, 0.065);
  pen.box(second, -0.54, -0.32, 0.42, 0.64, 0.07, 0.07);
  pen.flat(light(look, second, 0.45), -0.49, -0.27, 0.32, 0.09, 0.04);
  pen.line(deep(look, second, 0.3), 0.03, [-0.33, -0.12], [-0.33, 0.25]);
};

const open: Vehicle = (pen, color, second, roll) => {
  const { look } = pen;
  chassis(pen, 0.92, 0.52);
  pen.box(color, -0.46, -0.28, 0.92, 0.56, 0.07, 0.07);
  pen.flat(deep(look, color, 0.5), -0.38, -0.2, 0.76, 0.4, 0.04);
  if (roll < 0.34) {
    for (const [i, y] of [-0.13, 0, 0.13].entries()) {
      pen.box(i % 2 ? look.wood : look.woodDark, -0.36, y - 0.065, 0.72, 0.13, 0.05, 0.04);
      pen.disc(look.woodLight, 0.33, y, 0.03, 0.055);
    }
  } else if (roll < 0.67) {
    const colors = [second, look.gold, look.pale, second, look.gold];
    for (const [i, [x, y]] of ([[-0.25, -0.07], [-0.08, 0.08], [0.08, -0.08], [0.24, 0.06], [-0.26, 0.12]] as const).entries()) {
      pen.ball(colors[i], x, y, 0.105, 0.105, 0, 0.04);
      pen.disc(light(look, colors[i], 0.75), x - 0.035, y - 0.035, 0.028);
    }
  } else {
    pen.box(second, -0.33, -0.17, 0.3, 0.34, 0.03, 0.045);
    pen.line(light(look, second, 0.5), 0.035, [-0.18, -0.15], [-0.18, 0.15]);
    pen.box(look.gold, 0.03, -0.17, 0.3, 0.34, 0.03, 0.045);
    pen.line(deep(look, look.gold, 0.35), 0.035, [0.06, 0], [0.3, 0]);
  }
};

const coach: Vehicle = (pen, color, second) => {
  const { look } = pen;
  chassis(pen, 0.92, 0.52);
  pen.box(second, -0.47, -0.3, 0.94, 0.6, 0.12, 0.07);
  pen.box(color, -0.42, -0.2, 0.84, 0.4, 0.1, 0.035);
  pen.flat(light(look, color, 0.5), -0.36, -0.155, 0.72, 0.075, 0.035);
  for (const x of [-0.22, 0, 0.22]) pen.ball(look.pale, x, 0.05, 0.055, 0.055, 0, 0.035);
};

const tank: Vehicle = (pen, color, second) => {
  const { look } = pen;
  chassis(pen, 0.92, 0.52);
  pen.box(look.woodDark, -0.46, -0.24, 0.92, 0.48, 0.06, 0.06);
  pen.box(color, -0.4, -0.23, 0.8, 0.46, 0.2, 0.06);
  pen.flat(light(look, color, 0.6), -0.32, -0.15, 0.6, 0.085, 0.04);
  for (const x of [-0.2, 0.2]) pen.line(second, 0.06, [x, -0.2], [x, 0.2]);
  pen.ball(look.gold, 0, 0, 0.09, 0.09, 0, 0.045);
};

const WAGONS: readonly Vehicle[] = [open, coach, open, tank];

// ── Things on the rug. They stand up, with their foot at (0, 0). ────────────

type Prop = (pen: Pen, color: string, second: string, roll: number) => void;

function shadowUnder(pen: Pen, rx: number, ry: number, x = 0.12, y = 0.02) {
  pen.disc(withAlpha(pen.look.ink, 0.26), x, y, rx, ry);
}

const fir: Prop = (pen) => {
  const { look } = pen;
  shadowUnder(pen, 0.42, 0.13);
  pen.box(look.woodDark, -0.09, -0.24, 0.18, 0.24, 0.03);
  for (const [y, w, h] of [[-0.18, 0.4, 0.5], [-0.48, 0.32, 0.46], [-0.76, 0.24, 0.42]]) {
    pen.poly(look.leaf, [[-w, y], [0, y - h], [w, y]]);
    pen.facet(deep(look, look.leaf, 0.24), [w * 0.12, y], [0, y - h], [w, y]);
  }
};

const roundTree: Prop = (pen) => {
  const { look } = pen;
  shadowUnder(pen, 0.36, 0.12);
  pen.box(look.woodDark, -0.075, -0.45, 0.15, 0.45, 0.03);
  pen.ball(look.leaf, 0, -0.76, 0.38, 0.4);
  pen.disc(light(look, look.leaf, 0.3), -0.12, -0.88, 0.15, 0.12, -0.5);
  for (const [x, y] of [[0.12, -0.6], [-0.16, -0.62], [0.14, -0.92]]) pen.disc(look.gold, x, y, 0.045);
};

const BLOCK_MARKS: readonly ((pen: Pen, color: string) => void)[] = [
  (pen, color) => pen.disc(color, 0, 0, 0.115),
  (pen, color) => pen.facet(color, [-0.13, 0.1], [0, -0.13], [0.13, 0.1]),
  (pen, color) => pen.flat(color, -0.1, -0.1, 0.2, 0.2, 0.02),
  (pen, color) => {
    const { ctx } = pen;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 0.065 : 0.15;
      ctx.lineTo(Math.sin((i / 10) * TAU) * r, -Math.cos((i / 10) * TAU) * r);
    }
    ctx.fill();
  },
];

function cube(pen: Pen, x: number, y: number, color: string, mark: string, kind: number, turn = 0) {
  const { ctx, look } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  pen.poly(light(look, color, 0.35), [[-0.21, -0.42], [-0.13, -0.52], [0.29, -0.52], [0.21, -0.42]], 0.04);
  pen.poly(deep(look, color, 0.3), [[0.21, -0.42], [0.29, -0.52], [0.29, -0.1], [0.21, 0]], 0.04);
  pen.box(color, -0.21, -0.42, 0.42, 0.42, 0.02, 0.04);
  pen.flat(light(look, color, 0.72), -0.165, -0.375, 0.33, 0.33, 0.03);
  ctx.translate(0, -0.21);
  BLOCK_MARKS[kind % BLOCK_MARKS.length](pen, mark);
  ctx.restore();
}

const blocks: Prop = (pen, color, second, roll) => {
  const { look } = pen;
  const third = contrastingColor(color, [look.gold, look.leaf, look.pale], 1.3);
  shadowUnder(pen, 0.62, 0.15);
  const kind = Math.floor(roll * 4);
  cube(pen, -0.27, 0, color, deep(look, color, 0.3), kind);
  cube(pen, 0.24, 0.02, second, deep(look, second, 0.3), kind + 1);
  cube(pen, -0.04, -0.43, third, deep(look, third, 0.3), kind + 2, (roll - 0.5) * 0.3);
};

const station: Prop = (pen, color, second) => {
  const { ctx, look } = pen;
  const wall = light(look, look.wood, 0.55);
  shadowUnder(pen, 0.92, 0.16, 0.14, 0.05);
  pen.box(look.woodDark, -0.86, -0.1, 1.72, 0.17, 0.03);
  pen.flat(look.woodLight, -0.84, -0.09, 1.68, 0.06, 0.02);
  pen.box(wall, -0.56, -0.68, 1.12, 0.58);
  // Tower with a clock
  pen.box(wall, -0.2, -1.12, 0.4, 0.5);
  pen.poly(second, [[-0.29, -1.08], [0, -1.42], [0.29, -1.08]]);
  pen.facet(deep(look, second, 0.25), [0, -1.42], [0.29, -1.08], [0.05, -1.08]);
  pen.poly(color, [[-0.72, -0.62], [-0.52, -0.92], [0.52, -0.92], [0.72, -0.62]]);
  ctx.save();
  ctx.beginPath();
  for (const [x, y] of [[-0.72, -0.62], [-0.52, -0.92], [0.52, -0.92], [0.72, -0.62]]) ctx.lineTo(x, y);
  ctx.clip();
  for (let i = 0; i < 6; i++) pen.line(deep(look, color, 0.28), 0.035, [-0.5 + i * 0.2, -0.94], [-0.66 + i * 0.264, -0.62]);
  ctx.restore();
  pen.ball(look.pale, 0, -0.92, 0.13, 0.13, 0, 0.05);
  pen.line(look.ink, 0.03, [0, -1.0], [0, -0.92], [0.055, -0.89]);
  pen.box(deep(look, color, 0.25), -0.11, -0.46, 0.22, 0.36, [0.1, 0.1, 0, 0], 0.045);
  for (const x of [-0.36, 0.36]) {
    pen.box(lerpColor(look.gold, look.pale, 0.45), x - 0.1, -0.46, 0.2, 0.2, 0.02, 0.045);
    pen.line(deep(look, wall, 0.6), 0.028, [x, -0.46], [x, -0.26]);
  }
  // Two wooden travellers wait
  for (const [x, tint] of [[-0.7, second], [0.68, color]] as const) {
    pen.box(tint, x - 0.075, -0.3, 0.15, 0.24, [0.07, 0.07, 0.02, 0.02], 0.04);
    pen.ball(look.woodLight, x, -0.38, 0.08, 0.08, 0, 0.04);
  }
};

const waterTower: Prop = (pen, color, second) => {
  const { look } = pen;
  shadowUnder(pen, 0.42, 0.12);
  for (const x of [-0.26, 0.26]) pen.line(deep(look, look.woodDark, 0.35), 0.1, [x * 0.8, -0.6], [x, -0.03]);
  pen.line(deep(look, look.woodDark, 0.35), 0.05, [-0.24, -0.18], [0.22, -0.5]);
  pen.line(deep(look, look.woodDark, 0.35), 0.05, [0.24, -0.18], [-0.22, -0.5]);
  pen.box(color, -0.34, -1.02, 0.68, 0.48, 0.05);
  pen.flat(light(look, color, 0.45), -0.28, -0.98, 0.12, 0.4, 0.04);
  for (const y of [-0.92, -0.66]) pen.line(deep(look, color, 0.35), 0.04, [-0.33, y], [0.33, y]);
  pen.poly(second, [[-0.42, -1.0], [0, -1.32], [0.42, -1.0]]);
  pen.facet(deep(look, second, 0.25), [0, -1.32], [0.42, -1.0], [0.08, -1.0]);
};

const signal: Prop = (pen, color) => {
  const { look } = pen;
  shadowUnder(pen, 0.26, 0.09, 0.08);
  pen.box(look.woodDark, -0.2, -0.11, 0.4, 0.12, 0.03);
  pen.box(look.pale, -0.05, -1.0, 0.1, 0.9, 0.02);
  for (const y of [-0.8, -0.5, -0.24]) pen.flat(color, -0.045, y, 0.09, 0.12);
  pen.box(look.ink, -0.15, -1.36, 0.3, 0.48, 0.1);
  pen.disc(color, 0, -1.24, 0.085);
  pen.disc(look.leaf, 0, -1.02, 0.085);
};

const sheep: Prop = (pen) => {
  const { look } = pen;
  const wool = contrastRatio(look.pale, look.bg) > 1.25 ? look.pale : lerpColor(look.pale, look.ink, 0.12);
  shadowUnder(pen, 0.46, 0.1);
  for (const x of [-0.24, -0.1, 0.14, 0.27]) pen.line(look.ink, 0.08, [x, -0.3], [x, -0.03]);
  pen.form(wool, (ctx) => {
    for (let i = 0; i < 11; i++) {
      const a = (i / 11) * TAU;
      const [x, y] = [Math.cos(a) * 0.32, -0.45 + Math.sin(a) * 0.19];
      ctx.moveTo(x + 0.13, y);
      ctx.arc(x, y, 0.13, 0, TAU);
    }
  });
  pen.disc(wool, 0, -0.45, 0.34, 0.22);
  pen.ball(look.ink, 0.45, -0.52, 0.14, 0.17, -0.35, 0.02);
  pen.disc(look.pale, 0.47, -0.56, 0.035);
  pen.line(look.ink, 0.07, [0.36, -0.62], [0.27, -0.6]);
};

const TALL: readonly { draw: Prop; size: number }[] = [
  { draw: station, size: 0.155 },
  { draw: blocks, size: 0.17 },
  { draw: waterTower, size: 0.155 },
  { draw: station, size: 0.15 },
  { draw: blocks, size: 0.16 },
];
const SMALL: readonly { draw: Prop; size: number }[] = [
  { draw: fir, size: 0.12 },
  { draw: roundTree, size: 0.115 },
  { draw: signal, size: 0.09 },
  { draw: sheep, size: 0.095 },
  { draw: fir, size: 0.1 },
];

/** A big cat that has lain down across the line. Two units long. */
function drawCat(pen: Pen, collar: string, awake: boolean) {
  const { ctx, look } = pen;
  const { fur } = look;
  const dark = deep(look, fur, 0.38);
  const belly = light(look, fur, 0.55);
  // Tail
  pen.curve(deep(look, fur, 0.74), 0.25, [-0.72, 0.18], [-1.25, 0.32], [-1.25, -0.3], [-0.95, -0.42]);
  pen.curve(fur, 0.19, [-0.72, 0.18], [-1.25, 0.32], [-1.25, -0.3], [-0.95, -0.42]);
  pen.line(dark, 0.17, [-0.95, -0.42], [-0.94, -0.425]);
  // Legs behind the body
  for (const [a, b] of [[[-0.55, 0.22], [-0.42, 0.62]], [[0.3, 0.25], [0.42, 0.66]]] as const) {
    pen.line(deep(look, fur, 0.74), 0.25, a, b);
    pen.line(dark, 0.19, a, b);
  }
  const body = (c: Ctx) => {
    c.moveTo(-0.82, 0.08);
    c.bezierCurveTo(-0.86, -0.42, -0.3, -0.42, 0.05, -0.36);
    c.bezierCurveTo(0.4, -0.32, 0.62, -0.32, 0.66, 0.0);
    c.bezierCurveTo(0.66, 0.32, 0.2, 0.38, -0.2, 0.38);
    c.bezierCurveTo(-0.6, 0.4, -0.8, 0.36, -0.82, 0.08);
  };
  pen.form(fur, body, 0.06);
  ctx.save();
  ctx.beginPath();
  body(ctx);
  ctx.clip();
  pen.disc(belly, 0.02, 0.36, 0.5, 0.18);
  for (const x of [-0.62, -0.42, -0.22, -0.02, 0.18]) pen.curve(dark, 0.075, [x, -0.5], [x + 0.06, -0.3], [x + 0.05, -0.2], [x - 0.02, -0.04]);
  ctx.restore();
  // Front legs over the rails
  for (const [a, b] of [[[-0.36, 0.26], [-0.14, 0.62]], [[0.48, 0.18], [0.72, 0.56]]] as const) {
    pen.line(deep(look, fur, 0.74), 0.27, a, b);
    pen.line(fur, 0.21, a, b);
    pen.line(belly, 0.19, b, [b[0] + 0.02, b[1] + 0.02]);
  }
  // Head
  ctx.save();
  ctx.translate(0.72, -0.18);
  ctx.rotate(awake ? -0.05 : 0.3);
  for (const side of [-1, 1]) {
    pen.poly(fur, [[side * 0.32, -0.1], [side * 0.31, -0.46], [side * 0.06, -0.27]], 0.06);
    pen.facet(lerpColor(belly, nearestHue(look.brights, 355), 0.3), [side * 0.27, -0.18], [side * 0.265, -0.36], [side * 0.13, -0.26]);
  }
  pen.ball(fur, 0, 0, 0.36, 0.3, 0, 0.06);
  for (const x of [-0.08, 0, 0.08]) pen.line(dark, 0.045, [x, -0.27], [x * 0.9, -0.16]);
  pen.disc(belly, 0, 0.12, 0.17, 0.12);
  if (awake) {
    for (const side of [-1, 1]) {
      pen.disc(look.gold, side * 0.16, -0.02, 0.085, 0.09);
      pen.disc(look.ink, side * 0.16, -0.02, 0.035, 0.08);
    }
  } else {
    for (const side of [-1, 1]) pen.curve(deep(look, fur, 0.8), 0.04, [side * 0.24, -0.02], [side * 0.2, 0.05], [side * 0.12, 0.05], [side * 0.08, -0.02]);
  }
  pen.facet(deep(look, nearestHue(look.brights, 355), 0.1), [-0.05, 0.06], [0.05, 0.06], [0, 0.11]);
  pen.curve(deep(look, fur, 0.8), 0.025, [-0.08, 0.15], [-0.04, 0.2], [0, 0.17], [0, 0.11]);
  pen.curve(deep(look, fur, 0.8), 0.025, [0.08, 0.15], [0.04, 0.2], [0, 0.17], [0, 0.11]);
  for (const side of [-1, 1]) {
    pen.line(look.pale, 0.02, [side * 0.18, 0.1], [side * 0.46, 0.04]);
    pen.line(look.pale, 0.02, [side * 0.18, 0.14], [side * 0.45, 0.16]);
  }
  ctx.restore();
  pen.curve(collar, 0.09, [0.44, -0.1], [0.46, 0.1], [0.62, 0.2], [0.82, 0.14]);
  pen.ball(look.gold, 0.62, 0.2, 0.065, 0.065, 0, 0.04);
}

/** A hill over the line, with a stone gate at each end and two small trees on top. */
function drawTunnel(ctx: Ctx, look: Look, path: Path, width: number, roll: number) {
  const total = path.along[path.along.length - 1];
  const half = Math.min(0.135, total * 0.36);
  const middle = total / 2;
  const [a, b] = [onPath(path, middle - half), onPath(path, middle + half)];
  const [m1, m2] = [onPath(path, middle - half * 0.7), onPath(path, middle + half * 0.7)];
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const centre = onPath(path, middle);
  const grass = look.leaf;
  const rim = Math.max(0.008, 1.2 / look.unit);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const hill = (grow: number, dx: number, dy: number) => {
    const n = 56;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const t = (i / n) * TAU;
      const bump = 1 + 0.035 * Math.sin(t * 5 + roll * TAU) + 0.03 * Math.sin(t * 3 + roll * 9);
      const u = Math.sign(Math.cos(t)) * Math.abs(Math.cos(t)) ** 0.8 * half * grow * 1.02;
      const v = Math.sin(t) * 0.135 * grow * bump;
      ctx.lineTo(centre[0] + u * cos - v * sin + dx, centre[1] + u * sin + v * cos + dy);
    }
    ctx.closePath();
  };
  ctx.fillStyle = withAlpha(look.ink, 0.26);
  hill(1.04, 0.018, 0.026);
  ctx.fill();
  const gates = [[a, m1], [b, m2]] as const;
  const atGate = (draw: () => void) => {
    for (const [end, inner] of gates) {
      ctx.save();
      ctx.translate(...end);
      ctx.rotate(Math.atan2(end[1] - inner[1], end[0] - inner[0]));
      draw();
      ctx.restore();
    }
  };
  // The dark mouth in front of each gate
  atGate(() => {
    ctx.fillStyle = withAlpha(look.ink, 0.6);
    ctx.beginPath();
    ctx.ellipse(0.004, 0, 0.026, width * 0.56, 0, 0, TAU);
    ctx.fill();
  });
  ctx.lineJoin = 'round';
  ctx.strokeStyle = deep(look, grass, 0.7);
  ctx.lineWidth = rim * 1.6;
  hill(1, 0, 0);
  ctx.stroke();
  for (const [grow, up, tint] of [[1, 0, deep(look, grass, 0.26)], [0.84, 0.014, deep(look, grass, 0.1)], [0.64, 0.03, light(look, grass, 0.12)], [0.4, 0.046, light(look, grass, 0.3)]] as const) {
    ctx.fillStyle = tint;
    hill(grow, 0, -up);
    ctx.fill();
  }
  const stone = lerpColor(look.pale, look.ink, 0.2);
  atGate(() => {
    ctx.beginPath();
    ctx.roundRect(-0.034, -width * 0.86, 0.036, width * 1.72, 0.012);
    ctx.strokeStyle = deep(look, stone, 0.7);
    ctx.lineWidth = rim * 1.6;
    ctx.stroke();
    ctx.fillStyle = stone;
    ctx.fill();
    ctx.strokeStyle = deep(look, stone, 0.45);
    ctx.lineWidth = Math.max(0.0045, 0.8 / look.unit);
    ctx.beginPath();
    for (let i = -2; i <= 2; i++) {
      ctx.moveTo(-0.032, i * width * 0.29);
      ctx.lineTo(0, i * width * 0.29);
    }
    ctx.stroke();
  });
  for (const [dx, dy, size] of [[-0.028, -0.03, 0.07], [0.03, -0.008, 0.055]]) {
    ctx.save();
    ctx.translate(centre[0] + dx, centre[1] + dy);
    ctx.scale(size, size);
    const pen = new Pen(ctx, { ...look, leaf: light(look, grass, 0.05) }, size * look.unit);
    (roll < 0.5 ? fir : roundTree)(pen, grass, grass, roll);
    ctx.restore();
  }
}

// scheme-mode: semantic — rug from the background, wood from the most orange colour, leaves from the greenest
export const toyTrainTracks: PatternGenerator = {
  name: 'toy-train-tracks',
  displayName: 'Toy Train Tracks',
  description:
    'Wooden toy railway spread over a rug: grooved rails with curves, switches, bridges and tunnels, little steam engines pulling loaded wagons, stations, trees, building blocks, and a big cat asleep across the line. Nursery, playroom, train set.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trackWidth = getParam(options, paramDefs, 'trackWidth');
    const trains = getParam(options, paramDefs, 'trains');
    const scenery = getParam(options, paramDefs, 'scenery');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const single = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    const brights = single ? [0.26, 0.62, 0.44].map((by) => lerpColor(ink, pale, contrastRatio(bg, ink) < 2 ? by + 0.2 : by)) : strong;
    const warm = hasWarmth(fgColors);
    const timber = single || !warm ? lerpColor(ink, pale, 0.74) : lerpColor(nearestHue(brights, 36), pale, 0.32);
    const look: Look = {
      bg,
      ink,
      pale,
      wood: timber,
      woodDark: lerpColor(timber, ink, 0.3),
      woodLight: lerpColor(timber, pale, 0.5),
      leaf: single ? brights[2] : nearestHue(brights, 140),
      gold: single ? brights[1] : nearestHue(brights, 45),
      fur: warm && !single ? lerpColor(nearestHue(brights, 24), pale, 0.18) : lerpColor(ink, pale, 0.5),
      brights,
      unit,
    };
    const place = forkPlaces(rand);
    const [turnRoll, shiftX, shiftY, firstColour, firstProp, rugRoll] = rolls(place(0), 6);
    const angle = (turnRoll - 0.5) * 0.7;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    /** From the turned lattice to the picture. Things are drawn upright. */
    const at = (x: number, y: number): Dot => [x * cos - y * sin, x * sin + y * cos];
    const visible = pictureTest({ width, height }, { unit });
    const w = TRACK * trackWidth;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const boxX = (Math.abs(cos) * width + Math.abs(sin) * height) / 2 / unit;
    const boxY = (Math.abs(sin) * width + Math.abs(cos) * height) / 2 / unit;

    // ── Rug: rows of diamonds inside diamonds
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const dye = contrastingColor(bg, [pick(brights, rugRoll), ink], 1.5);
    const weave = [0.1, 0.035, 0.13, 0.015].map((by) => lerpColor(bg, dye, night ? by * 1.2 : by));
    const D = CELL * 1.5;
    ctx.save();
    ctx.rotate(angle);
    for (let j = -Math.ceil(boxY / D) - 1; j <= Math.ceil(boxY / D) + 1; j++) {
      for (let i = -Math.ceil(boxX / D) - 1; i <= Math.ceil(boxX / D) + 1; i++) {
        for (const [ox, oy] of [[0, 0], [0.5, 0.5]]) {
          const [x, y] = [(i + shiftX + ox) * D, (j + shiftY + oy) * D];
          if (!visible(...at(x, y), D * 0.5)) continue;
          for (const [k, size] of [0.49, 0.37, 0.27, 0.13].entries()) {
            const s = size * D;
            ctx.fillStyle = weave[k];
            ctx.beginPath();
            ctx.moveTo(x - s, y);
            ctx.lineTo(x, y - s);
            ctx.lineTo(x + s, y);
            ctx.lineTo(x, y + s);
            ctx.fill();
          }
        }
      }
    }
    ctx.restore();

    // ── The network
    const raw = (i: number, j: number, side: number): boolean => {
      if (side === 2) return raw(i - 1, j, 0);
      if (side === 3) return raw(i, j - 1, 1);
      return place(1, i, j, side)() < 0.6;
    };
    const sides = [0, 1, 2, 3];
    const patch = (i: number, j: number): number => {
      // A lone end gets a second track most of the time, so few lines stop at a buffer.
      if (sides.filter((side) => raw(i, j, side)).length !== 1) return -1;
      const [keep, which] = rolls(place(2, i, j), 2);
      if (keep < 0.22) return -1;
      return pick(sides.filter((side) => !raw(i, j, side)), which);
    };
    const near: readonly Dot[] = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    const joined = (i: number, j: number, side: number) =>
      raw(i, j, side) || patch(i, j) === side || patch(i + near[side][0], j + near[side][1]) === (side + 2) % 4;
    const gate = (i: number, j: number, side: number): Gate => {
      if (side === 2) return gate(i - 1, j, 0);
      if (side === 3) return gate(i, j - 1, 1);
      const [slide, lean] = rolls(place(3, i, j, side), 2);
      const off = (slide - 0.5) * 0.26 * CELL;
      const way = (side === 0 ? 0 : TAU / 4) + (lean - 0.5) * 0.62 + angle;
      const [x, y] = [(i + shiftX - 0.5) * CELL, (j + shiftY - 0.5) * CELL];
      return {
        at: side === 0 ? at(x + CELL / 2, y + off) : at(x + off, y + CELL / 2),
        way: [Math.cos(way), Math.sin(way)],
      };
    };
    const middleOf = (i: number, j: number) => at((i + shiftX - 0.5) * CELL, (j + shiftY - 0.5) * CELL);
    const cells = new Map<string, Route[]>();
    const routesOf = (i: number, j: number): Route[] => {
      const key = `${i},${j}`;
      const known = cells.get(key);
      if (known) return known;
      const [which, over] = rolls(place(4, i, j), 2);
      const open = sides.filter((side) => joined(i, j, side));
      const inward = (side: number): [Dot, Dot] => {
        const { at: point, way } = gate(i, j, side);
        return [point, side < 2 ? [-way[0], -way[1]] : way];
      };
      const run = (from: number, to: number, high = false): Route => {
        const [a, aWay] = inward(from);
        if (to < 0) {
          const middle = middleOf(i, j);
          const end: Dot = [mix(a[0], middle[0], 0.92), mix(a[1], middle[1], 0.92)];
          return { from, to, high, path: curveBetween(a, aWay, end, aWay) };
        }
        const [b, bWay] = inward(to);
        return { from, to, high, path: curveBetween(a, aWay, b, [-bWay[0], -bWay[1]]) };
      };
      let routes: Route[] = [];
      if (open.length === 1) routes = [run(open[0], -1)];
      else if (open.length === 2) routes = [run(open[0], open[1])];
      else if (open.length === 3) {
        const stem = open.find((side) => !open.includes((side + 2) % 4)) ?? 0;
        const main = open.filter((side) => side !== stem);
        routes = [run(main[0], main[1]), run(stem, main[which < 0.5 ? 0 : 1])];
      } else if (open.length === 4) {
        if (which < 0.72) routes = over < 0.5 ? [run(0, 2), run(1, 3, true)] : [run(1, 3), run(0, 2, true)];
        else routes = over < 0.5 ? [run(0, 1), run(2, 3)] : [run(1, 2), run(3, 0)];
      }
      cells.set(key, routes);
      return routes;
    };

    const [cols, rows] = [Math.ceil(boxX / CELL) + 2, Math.ceil(boxY / CELL) + 2];
    const seen: { i: number; j: number; routes: Route[] }[] = [];
    for (let j = -rows; j <= rows; j++) {
      for (let i = -cols; i <= cols; i++) {
        if (visible(...middleOf(i, j), CELL * 0.85)) seen.push({ i, j, routes: routesOf(i, j) });
      }
    }
    const low = seen.flatMap(({ routes }) => routes.filter(({ high }) => !high).map(({ path }) => path));
    const thick = 0.011;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = withAlpha(ink, night ? 0.45 : 0.22);
    ctx.lineWidth = w * 1.12;
    ctx.beginPath();
    ctx.save();
    ctx.translate(0.014, 0.024);
    for (const { points } of low) strokePath(ctx, points);
    ctx.restore();
    ctx.stroke();
    layTrack(ctx, look, low, w, thick);
    if (w * unit > 12) {
      for (const { i, j } of seen) for (const side of [0, 1]) if (joined(i, j, side)) drawSeam(ctx, look, gate(i, j, side), w);
    }

    const boxed = (x: number, y: number, size: number, turn: number, draw: (pen: Pen) => void, mirror = false) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(mirror ? -size : size, size);
      draw(new Pen(ctx, look, size * unit));
      ctx.restore();
    };

    // Buffers
    for (const { routes } of seen) {
      for (const { to, path } of routes) {
        if (to >= 0) continue;
        const [end, before] = [path.points[STEPS], path.points[STEPS - 1]];
        boxed(end[0], end[1], w, Math.atan2(end[1] - before[1], end[0] - before[0]), (pen) => {
          pen.box(look.woodDark, -0.16, -0.72, 0.34, 1.44, 0.08, 0.09);
          const red = nearestHue(brights, 5);
          for (const y of [-0.48, 0, 0.48]) pen.flat(y === 0 ? look.pale : red, -0.11, y - 0.2, 0.24, 0.4, 0.05);
          for (const y of [-0.32, 0.32]) pen.ball(look.ink, -0.24, y, 0.12, 0.12, 0, 0.02);
        });
      }
    }

    // ── Trains, one in every block of three by two cells
    interface Car {
      x: number;
      y: number;
      turn: number;
      high: boolean;
      draw: (pen: Pen) => void;
    }
    const cars: Car[] = [];
    const blockOf = (i: number, j: number) => [Math.floor(i / 3), Math.floor(j / 2)] as const;
    const spots = new Map<string, { i: number; j: number }>();
    for (const { i, j } of seen) {
      for (const [di, dj] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const [bi, bj] = blockOf(i + di, j + dj);
        spots.set(`${bi},${bj}`, { i: bi, j: bj });
      }
    }
    const carLength = Math.min(w * 1.95, 0.17);
    const cats: { x: number; y: number; tint: number; pet: number }[] = [];
    const busy = new Set<string>();
    const startOf = (bi: number, bj: number) => [bi * 3 + Math.floor(rolls(place(5, bi, bj), 1)[0] * 2), bj * 2] as const;
    // The train nearest to the middle always runs.
    let star = '';
    let starGap = Infinity;
    for (const [key, { i: bi, j: bj }] of spots) {
      const [i, j] = startOf(bi, bj);
      const gap = Math.hypot(...middleOf(i, j));
      if (gap < starGap && routesOf(i, j).length > 0) [star, starGap] = [key, gap];
    }
    for (const { i: bi, j: bj } of spots.values()) {
      if (mod(bi + bj * 2 + Math.floor(firstColour * 2), 2) !== 0) continue;
      const pet = rolls(place(5, bi, bj), 6)[5];
      const [i, j] = [bi * 3 + Math.floor(pet * 3), bj * 2 + 1];
      const route = routesOf(i, j)[0]?.path;
      const [x, y] = route ? onPath(route, route.along[STEPS] / 2) : middleOf(i, j);
      cats.push({ x, y, tint: i + j, pet });
      busy.add(`${i},${j}`);
    }
    const trainOrder = [...spots].sort(([a], [b]) => Number(b === star) - Number(a === star));
    for (const [key, { i: bi, j: bj }] of trainOrder) {
      const [column, chance, count, tint, way] = rolls(place(5, bi, bj), 5);
      const load = place(6, bi, bj);
      const [i, j] = [bi * 3 + Math.floor(column * 2), bj * 2];
      const start = routesOf(i, j)[0];
      if (!start || (chance > trains && star !== key)) continue;
      // Follow the line forwards and backwards from this cell.
      const follow = (side: number): { points: Dot[]; high: boolean[] } => {
        const points: Dot[] = [];
        const highs: boolean[] = [];
        let [ci, cj, out] = [i, j, side];
        for (let k = 0; k < 2 && out >= 0; k++) {
          [ci, cj] = [ci + near[out][0], cj + near[out][1]];
          const enter = (out + 2) % 4;
          const next = routesOf(ci, cj).find(({ from, to }) => from === enter || to === enter);
          if (!next) break;
          const forward = next.from === enter;
          const steps = forward ? next.path.points : [...next.path.points].reverse();
          points.push(...steps.slice(1));
          highs.push(...steps.slice(1).map(() => next.high));
          out = forward ? next.to : next.from;
        }
        return { points, high: highs };
      };
      const ahead = follow(start.to);
      const behind = follow(start.from);
      let points = [...behind.points.reverse(), ...start.path.points, ...ahead.points];
      let highs = [...behind.high.reverse(), ...start.path.points.map(() => start.high), ...ahead.high];
      const own = behind.points.length + STEPS / 2;
      if (way < 0.5) {
        points = points.reverse();
        highs = highs.reverse();
      }
      const path = pathOf(points);
      const total = path.along[points.length - 1];
      const middle = path.along[way < 0.5 ? points.length - 1 - own : own];
      const wagons = Math.max(1, 2 + Math.floor(count * 2) + Math.round((trains - 0.85) * 4.5));
      const pitch = carLength * 1.13;
      let front = Math.min(total - carLength * 0.75, middle + (wagons * pitch) / 2);
      const colour = Math.floor(firstColour * 13 + tint * 7);
      const others = [...cars];
      const carAt = (s: number) => {
        const [a, b] = [onPath(path, s - carLength * 0.3), onPath(path, s + carLength * 0.3)];
        return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, turn: Math.atan2(b[1] - a[1], b[0] - a[0]) };
      };
      const blocked = ({ x, y }: { x: number; y: number }, room: number) =>
        others.some((car) => Math.hypot(car.x - x, car.y - y) < carLength * 1.6 * room) ||
        cats.some((cat) => Math.hypot((cat.x - x) / (0.2 + carLength * 0.7 * room), (cat.y + 0.02 - y) / (0.13 + carLength * 0.7 * room)) < 1);
      // A train waits in front of a cat or another train.
      while (front > carLength * 0.5 && blocked(carAt(front), 1.5)) front -= carLength * 0.2;
      for (let k = 0; k <= wagons; k++) {
        const s = front - k * pitch;
        const roll = load();
        if (s < carLength * 0.5) continue;
        const { x, y, turn } = carAt(s);
        if (blocked({ x, y }, 1)) break;
        busy.add(`${i},${j}`);
        if (!visible(x, y, carLength)) continue;
        const color = brights[mod(colour + k * 2, brights.length)];
        const rest = withoutColor(brights, color);
        const second = rest[mod(colour + k, rest.length)];
        const vehicle = k === 0 ? engine : WAGONS[mod(colour + k * 3, WAGONS.length)];
        let index = 0;
        while (index < points.length - 1 && path.along[index] < s) index++;
        cars.push({ x, y, turn, high: highs[index], draw: (pen) => vehicle(pen, color, second, roll) });
      }
    }
    const drive = (high: boolean) => {
      const lift = high ? 0.016 : 0;
      const group = cars.filter((car) => car.high === high);
      ctx.fillStyle = withAlpha(ink, 0.34);
      for (const { x, y, turn } of group) {
        ctx.save();
        ctx.translate(x + 0.01, y + 0.02 - lift);
        ctx.rotate(turn);
        ctx.beginPath();
        ctx.roundRect(-carLength * 0.52, -carLength * 0.32, carLength * 1.04, carLength * 0.64, carLength * 0.1);
        ctx.fill();
        ctx.restore();
      }
      for (const { x, y, turn, draw } of group) {
        const size = carLength * 1.1;
        // Side of the thing, seen a little from the front
        ctx.save();
        ctx.translate(x, y - lift);
        ctx.rotate(turn);
        ctx.fillStyle = ink;
        ctx.beginPath();
        ctx.roundRect(-size * 0.6, -size * 0.05, size * 1.2, size * 0.1, size * 0.05);
        ctx.fill();
        ctx.restore();
        boxed(x, y - lift, size, turn, draw);
      }
    };
    drive(false);

    // ── Tunnels hide what is inside them
    for (const { i, j, routes } of seen) {
      const [chance, roll] = rolls(place(7, i, j), 2);
      if (routes.length !== 1 || routes[0].to < 0 || mod(i + j, 2) === 1 || chance > 0.3 + scenery * 0.5 || busy.has(`${i},${j}`)) continue;
      drawTunnel(ctx, look, routes[0].path, w, roll);
    }

    // ── Bridges
    for (const { i, j, routes } of seen) {
      for (const { high, path } of routes) {
        if (!high) continue;
        const roof = brights[mod(i * 3 + j * 5, brights.length)];
        const lift = path.points.map((_, k) => Math.sin((k / STEPS) * Math.PI) ** 1.4);
        ctx.lineCap = 'butt';
        ctx.strokeStyle = withAlpha(ink, night ? 0.55 : 0.32);
        ctx.lineWidth = w * 1.3;
        ctx.beginPath();
        path.points.forEach(([x, y], k) => ctx.lineTo(x + 0.03 * lift[k], y + 0.06 * lift[k]));
        ctx.stroke();
        const deck = pathOf(path.points.map(([x, y], k) => [x, y - 0.016 * lift[k]] as const));
        const middle = deck.points.slice(3, STEPS - 2);
        // Painted walls beside the track
        for (const [color, line] of [[deep(look, roof, 0.74), w * 1.5 + 0.012], [deep(look, roof, 0.3), w * 1.5]] as const) {
          ctx.strokeStyle = color;
          ctx.lineWidth = line;
          ctx.beginPath();
          strokePath(ctx, middle.map(([x, y]) => [x, y + 0.014] as const));
          ctx.stroke();
        }
        ctx.strokeStyle = roof;
        ctx.lineWidth = w * 1.5;
        ctx.beginPath();
        strokePath(ctx, middle);
        ctx.stroke();
        layTrack(ctx, look, [deck], w, 0);
        const posts = [middle[0], middle[middle.length - 1]];
        for (const [k, [x, y]] of posts.entries()) {
          const inner = k === 0 ? middle[1] : middle[middle.length - 2];
          const long = Math.hypot(inner[0] - x, inner[1] - y) || 1;
          const [nx, ny] = [-(inner[1] - y) / long, (inner[0] - x) / long];
          for (const side of [-1, 1]) boxed(x + nx * side * w * 0.68, y + ny * side * w * 0.68, w * 0.2, 0, (pen) => pen.ball(look.gold, 0, 0, 1, 1, 0, 0.3));
        }
      }
    }
    drive(true);

    // ── Scenery on the free corners, and the cats, from back to front
    const standing: { y: number; draw: () => void }[] = [];
    for (const { i, j } of seen) {
      const random = place(8, i, j);
      const [chance, dx, dy, roll, tint, flip, kindRoll, small] = rolls(random, 8);
      const [x, y] = at((i + shiftX) * CELL + (dx - 0.5) * 0.03, (j + shiftY) * CELL + (dy - 0.5) * 0.03);
      const color = brights[mod(Math.floor(firstColour * 11) + i * 2 + j * 3, brights.length)];
      const second = withoutColor(brights, color)[Math.floor(tint * Math.max(1, brights.length - 1))] ?? color;
      const place2 = mod(i + j * 2 + Math.floor(firstProp * 5), 5);
      if (mod(i + j, 2) === 0 && chance < 0.35 + scenery * 0.6) {
        const { draw, size } = TALL[place2];
        standing.push({ y: y + 0.07, draw: () => boxed(x, y + 0.075, size, 0, (pen) => draw(pen, color, second, roll)) });
      } else {
        // A small group: two or three things of the same kind
        const { draw, size } = SMALL[Math.floor(kindRoll * SMALL.length) % SMALL.length];
        const members = Math.floor((0.35 + small * 0.65) * scenery * 3.6 + 0.4);
        for (let k = 0; k < Math.min(3, members); k++) {
          const a = (k / 3) * TAU + roll * TAU;
          const [px, py] = [x + Math.cos(a) * 0.062, y + 0.04 + Math.sin(a) * 0.05];
          const [grow] = rolls(place(9, i, j, k), 1);
          standing.push({ y: py, draw: () => boxed(px, py, size * (0.85 + grow * 0.3), 0, (pen) => draw(pen, color, second, grow), flip < 0.5) });
        }
      }
    }
    for (const { x, y, tint, pet } of cats) {
      if (!visible(x, y, 0.3)) continue;
      standing.push({
        y: y + 0.05,
        draw: () => {
          ctx.fillStyle = withAlpha(ink, 0.28);
          ctx.beginPath();
          ctx.ellipse(x + 0.02, y + 0.07, 0.2, 0.075, 0, 0, TAU);
          ctx.fill();
          boxed(x, y, 0.185, (pet - 0.5) * 0.4, (pen) => drawCat(pen, brights[mod(tint, brights.length)], pet > 0.55), mod(Math.floor(pet * 97), 2) === 0);
        },
      });
    }
    standing.sort((a, b) => a.y - b.y);
    for (const { draw } of standing) draw();
    ctx.restore();
  },
};
