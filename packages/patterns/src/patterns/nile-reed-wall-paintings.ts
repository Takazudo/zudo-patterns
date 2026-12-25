import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rowHeight', label: 'Row Height', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bustle', label: 'Bustle', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'aging', label: 'Aging (chipped plaster)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.4 },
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

interface Paint {
  ground: string;
  ink: string;
  pale: string;
  linen: string;
  red: string;
  gold: string;
  green: string;
  leaf: string;
  blue: string;
  water: string;
  wave: string;
  man: string;
  woman: string;
  hair: string;
  straw: string;
  /** Strong colours for dresses, collars and jars. */
  cloth: string[];
}

// ── People. 1 tall, feet at y = 0, looking right. Head from the side, shoulders from the front. ──

type XY = readonly [number, number];

interface Pose {
  hip: XY;
  /** Bend of the body from the hip, forwards when positive. */
  lean?: number;
  feet: readonly [XY, XY];
  hands: readonly [XY, XY];
  /** Which way each elbow points: 1 down or back, -1 up or forwards. */
  elbows?: readonly [1 | -1, 1 | -1];
  seated?: boolean;
  /** Look back over the shoulder. */
  back?: boolean;
}

interface Dress {
  woman: boolean;
  sash: string;
  dress: string;
  collar: string;
  crown: 'none' | 'lotus' | 'band' | 'bald';
}

/** The middle joint of a bent arm or leg. */
function joint([ax, ay]: XY, [bx, by]: XY, upper: number, lower: number, side: number): XY {
  const [dx, dy] = [bx - ax, by - ay];
  const d = Math.max(0.001, Math.min(Math.hypot(dx, dy), (upper + lower) * 0.999));
  const along = (upper * upper - lower * lower + d * d) / (2 * d);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  const long = Math.hypot(dx, dy) || 1;
  return [ax + (dx / long) * along - (dy / long) * out, ay + (dy / long) * along + (dx / long) * out];
}

function drawFoot(p: Pen, [x, y]: XY, skin: string) {
  p.form([[x - 0.032, y - 0.05], [x - 0.036, y - 0.008], [x - 0.01, y, 1], [x + 0.1, y, 1], [x + 0.108, y - 0.014], [x + 0.06, y - 0.026], [x + 0.03, y - 0.055]], skin);
}

function drawArm(p: Pen, from: XY, to: XY, side: number, skin: string, bangle: string) {
  const elbow = joint(from, to, 0.175, 0.17, side);
  const mid = (a: XY, b: XY, t: number): Pt => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
  p.form(ribbon([[...from], mid(from, elbow, 0.5), [...elbow], mid(elbow, to, 0.55), [...to]], [0.056, 0.054, 0.044, 0.042, 0.03], 3), skin);
  const angle = Math.atan2(to[1] - elbow[1], to[0] - elbow[0]);
  p.in(to[0], to[1], 1, 1, angle, (h) => {
    h.form([[-0.012, -0.018], [0.03, -0.022], [0.062, -0.006], [0.058, 0.008], [0.03, 0.02], [-0.012, 0.016]], skin);
    h.fill([[-0.02, -0.014], [0.0, -0.017], [0.0, 0.017], [-0.02, 0.014]], skin);
  });
  if (p.fine < 0.012) {
    for (const [a, b, t] of [[from, elbow, 0.55], [elbow, to, 0.8]] as const) {
      const [x, y] = mid(a, b, t);
      const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
      p.in(x, y, 1, 1, turn, (h) => h.fill([[-0.012, -0.026, 1], [0.012, -0.025, 1], [0.012, 0.025, 1], [-0.012, 0.026, 1]], bangle));
    }
  }
}

function drawPerson(p: Pen, pose: Pose, { woman, sash, dress, collar, crown }: Dress, paint: Paint) {
  const skin = woman ? paint.woman : paint.man;
  const { hip, feet, hands, lean = 0, elbows = [1, 1], seated = false } = pose;
  const turn = (x: number, y: number): XY => [hip[0] + x * Math.cos(lean) - y * Math.sin(lean), hip[1] + x * Math.sin(lean) + y * Math.cos(lean)];
  const shoulders = [turn(-0.125, -0.29), turn(0.13, -0.29)] as const;
  drawArm(p, shoulders[0], hands[0], elbows[0], skin, collar);

  // Legs
  const knees = feet.map((foot) => joint([hip[0], hip[1] + 0.02], [foot[0], foot[1] - 0.035], 0.245, 0.245, -1));
  for (const i of [0, 1]) {
    const [foot, knee] = [feet[i], knees[i]];
    drawFoot(p, foot, skin);
    p.form(ribbon([[hip[0], hip[1] + 0.01], [mix(hip[0], knee[0], 0.55), mix(hip[1], knee[1], 0.55)], [...knee], [mix(knee[0], foot[0], 0.4) - 0.006, mix(knee[1], foot[1], 0.4)], [foot[0], foot[1] - 0.035]], [0.1, 0.095, 0.064, 0.068, 0.04], 4), skin);
  }

  // Chest from the front, waist from the side
  const chest = [[-0.135, -0.3], [-0.05, -0.325], [0.05, -0.325], [0.14, -0.3], [0.128, -0.255], [0.082, -0.19], [0.062, -0.1], [0.072, 0.01], [-0.066, 0.01], [-0.058, -0.1], [-0.078, -0.19], [-0.12, -0.255]].map(([x, y]): Pt => turn(x, y));
  p.form(chest, skin);

  // Clothes
  if (woman) {
    const [k0, k1] = knees;
    const low = Math.max(feet[0][1], feet[1][1]) - 0.075;
    const gown: Pt[] = seated
      ? [[...turn(-0.085, -0.2), 1], [...turn(0.09, -0.2), 1], turn(0.066, -0.08), turn(0.08, -0.06), [k1[0] - 0.01, k1[1] - 0.055], [k1[0] + 0.045, k1[1] + 0.0], [mix(k1[0], feet[1][0], 0.8) + 0.045, low, 1], [mix(k0[0], feet[0][0], 0.8) - 0.05, low, 1], [k0[0] - 0.05, k0[1] + 0.06], [hip[0] - 0.03, hip[1] + 0.055], [hip[0] - 0.085, hip[1] + 0.01], turn(-0.058, -0.09)]
      : [[...turn(-0.085, -0.2), 1], [...turn(0.09, -0.2), 1], turn(0.064, -0.09), [hip[0] + 0.075, hip[1] + 0.02], [k1[0] + 0.04, k1[1]], [mix(k1[0], feet[1][0], 0.8) + 0.04, low, 1], [mix(k0[0], feet[0][0], 0.8) - 0.04, low, 1], [k0[0] - 0.035, k0[1]], [hip[0] - 0.09, hip[1] + 0.02], turn(-0.058, -0.09)];
    p.form(gown, dress);
    const trim = contrastingColor(dress, [paint.linen, paint.gold, paint.ink], 1.7);
    if (p.fine < 0.012) {
      p.clip(gown, () => {
        const [x0, x1] = [hip[0] - 0.3, hip[0] + 0.45];
        for (let i = 0; i < 11; i++) {
          const y = hip[1] - 0.16 + i * 0.055;
          p.line([[x0, y, 1], ...Array.from({ length: 14 }, (_, j): Pt => [mix(x0, x1, (j + 1) / 14), y + (j % 2 ? 0 : 0.028), 1])], trim, 0.006);
        }
      });
      p.line([[mix(k0[0], feet[0][0], 0.8) - 0.045, low - 0.018], [mix(k1[0], feet[1][0], 0.8) + 0.045, low - 0.018]], sash, 0.022);
    }
    p.line([[...turn(-0.08, -0.2)], [...turn(-0.06, -0.31)]], dress, 0.03);
    p.line([[...turn(0.085, -0.2)], [...turn(0.07, -0.31)]], dress, 0.03);
    p.line([[...turn(-0.064, -0.13)], [...turn(0.068, -0.13)]], sash, 0.026);
  } else {
    const [k0, k1] = knees;
    const reach = seated ? 0.86 : 0.8;
    const front: XY = [mix(hip[0], k1[0], reach), mix(hip[1], k1[1], reach)];
    const rear: XY = [mix(hip[0], k0[0], reach), mix(hip[1], k0[1], reach)];
    const kilt: Pt[] = seated
      ? [[...turn(-0.066, -0.075), 1], [...turn(0.07, -0.075), 1], [mix(hip[0], front[0], 0.5), Math.min(hip[1], front[1]) - 0.055], [front[0] + 0.02, front[1] - 0.05, 1], [front[0] + 0.03, front[1] + 0.06, 1], [rear[0], rear[1] + 0.055], [hip[0] - 0.02, hip[1] + 0.055], [hip[0] - 0.08, hip[1] + 0.01]]
      : [[...turn(-0.066, -0.075), 1], [...turn(0.07, -0.075), 1], [hip[0] + 0.088, hip[1] + 0.02], [Math.max(front[0], rear[0]) + 0.085, front[1] + 0.02, 1], [hip[0] + 0.02, front[1] + 0.042], [Math.min(front[0], rear[0]) - 0.06, rear[1] + 0.01, 1], [hip[0] - 0.088, hip[1] + 0.02]];
    p.form(kilt, paint.linen);
    if (p.fine < 0.012) {
      const fold = lerpColor(paint.linen, paint.ink, 0.35);
      const to = seated ? front : ([Math.max(front[0], rear[0]) + 0.05, front[1] + 0.01] as XY);
      for (const t of [0.15, 0.4, 0.65, 0.9]) p.line([[...turn(mix(-0.03, 0.055, t), -0.05)], [mix(hip[0] - 0.05, to[0], t), mix(hip[1] + 0.05, to[1] + (seated ? 0.02 : 0.01), t)]], fold, 0.005);
    }
    p.line([[...turn(-0.066, -0.075)], [...turn(0.07, -0.075)]], sash, 0.03);
    if (!seated) p.form([[...turn(0.02, -0.075), 1], [...turn(0.062, -0.075), 1], [hip[0] + 0.085, front[1] - 0.02, 1], [hip[0] + 0.03, front[1] + 0.015, 1]], sash);
  }

  // Broad collar in rows of beads
  const [nx, ny] = turn(0.005, -0.315);
  p.in(nx, ny, 1, 1, lean * 0.7, (n) => {
    n.fill([[-0.035, 0.03], [-0.03, -0.06], [0.035, -0.06], [0.04, 0.03]], skin);
    for (const [r, color] of [[0.098, collar], [0.075, paint.linen], [0.056, sash]] as const) n.fill([[-r, -0.008, 1], [-r * 0.85, r * 0.55], [0, r * 0.98], [r * 0.85, r * 0.55], [r, -0.008, 1], [0, -0.03]], color);
    n.fill([[-0.034, 0.012], [-0.03, -0.06], [0.036, -0.06], [0.04, 0.012], [0.003, 0.026]], skin);
  });

  // Head
  const [hx, hy] = turn(0.006, -0.36);
  p.in(hx, hy, pose.back ? -0.165 : 0.165, 0.165, 0, (h) => {
    const face: Pt[] = [[-0.3, -0.85], [0.1, -1.0], [0.36, -0.86], [0.46, -0.66], [0.46, -0.58, 1], [0.6, -0.4], [0.58, -0.34], [0.49, -0.32, 1], [0.56, -0.255], [0.5, -0.205, 1], [0.54, -0.15], [0.47, -0.09, 1], [0.45, 0.0], [0.33, 0.07], [0.1, 0.02], [0.0, 0.12], [-0.3, 0.1]];
    h.form(face, skin);
    if (crown === 'bald') {
      h.form([[-0.42, -0.42], [-0.5, -0.75], [-0.2, -1.04], [0.14, -1.05], [0.38, -0.86], [0.42, -0.72], [0.2, -0.78], [0.02, -0.62], [0.0, -0.4], [-0.14, -0.2]], lerpColor(skin, paint.ink, 0.35));
    } else {
      const long = woman ? 0.42 : 0.1;
      h.form([[0.4, -0.76, 1], [0.34, -0.95], [0.08, -1.12], [-0.26, -1.1], [-0.52, -0.86], [-0.58, -0.4], [-0.55, long, 1], [-0.12, long + 0.02, 1], [0.02, -0.1], [0.06, -0.42], [0.2, -0.68]], paint.hair, lerpColor(paint.hair, paint.pale, 0.35));
      if (h.fine < 0.07) {
        const strand = lerpColor(paint.hair, paint.pale, 0.35);
        for (const x of [-0.42, -0.28, -0.14]) h.line([[x * 0.55 + 0.1, -1.0], [x - 0.02, -0.55], [x, long - 0.05]], strand, 0.022);
      }
      if (crown !== 'none') h.line([[0.41, -0.78], [0.1, -0.86], [-0.28, -0.84], [-0.56, -0.7]], sash, 0.1);
      if (crown === 'lotus') {
        h.line([[-0.1, -1.08], [0.24, -1.18], [0.5, -1.1]], paint.leaf, 0.05);
        drawLotus(h, 0.55, -1.02, 0.34, 1.75, paint, paint.cloth[0]);
      }
    }
    // The eye is seen from the front
    h.fill([[0.12, -0.55], [0.26, -0.67], [0.42, -0.56, 1], [0.27, -0.48]], paint.pale);
    h.disc(0.28, -0.575, 0.07, paint.ink);
    h.line([[0.44, -0.56], [0.27, -0.68], [0.1, -0.55], [-0.04, -0.53]], paint.ink, 0.04);
    h.line([[0.42, -0.55], [0.27, -0.48], [0.12, -0.54]], paint.ink, 0.03);
    h.line([[0.42, -0.72], [0.25, -0.79], [0.05, -0.7]], paint.ink, 0.045);
    if (h.fine < 0.05) {
      h.disc(0.03, -0.38, 0.055, skin, h.edge);
      h.line([[0.52, -0.205], [0.4, -0.215]], lerpColor(skin, paint.ink, 0.6), 0.028);
    }
  });
  drawArm(p, shoulders[1], hands[1], elbows[1], skin, collar);
}

// ── Plants ──

/** An open lotus. The stalk ends at (x, y); `turn` 0 looks up. */
function drawLotus(p: Pen, x: number, y: number, r: number, turn: number, paint: Paint, color: string) {
  p.in(x, y, r, r, turn, (f) => {
    const leaf = (angle: number, long: number, wide: number, tone: string) => {
      const [c, s] = [Math.cos(angle - Math.PI / 2), Math.sin(angle - Math.PI / 2)];
      const at = (u: number, v: number, corner?: 1): Pt => [c * u - s * v, s * u + c * v, corner];
      f.form([at(0, 0, 1), at(long * 0.5, wide), at(long, 0, 1), at(long * 0.5, -wide)], tone);
    };
    if (f.fine > 0.16) {
      f.fill([[0, 0.05, 1], [-0.8, -0.75, 1], [-0.3, -0.7, 1], [0, -1, 1], [0.3, -0.7, 1], [0.8, -0.75, 1]], color);
      return;
    }
    for (const a of [-0.62, 0.62]) leaf(a, 0.98, 0.17, paint.pale);
    for (const a of [-0.32, 0.32]) leaf(a, 1.02, 0.17, color);
    leaf(0, 1.06, 0.18, paint.pale);
    for (const a of [-0.98, 0.98]) leaf(a, 0.95, 0.16, paint.leaf);
    leaf(-0.48, 0.72, 0.11, paint.leaf);
    leaf(0.48, 0.72, 0.11, paint.leaf);
    leaf(0, 0.62, 0.11, paint.leaf);
  });
}

function drawBud(p: Pen, x: number, y: number, r: number, turn: number, paint: Paint, color: string) {
  p.in(x, y, r, r, turn, (f) => {
    f.form([[0, 0.05, 1], [-0.24, -0.3], [0, -1, 1], [0.24, -0.3]], color);
    f.form([[0, 0.05, 1], [-0.25, -0.22], [-0.15, -0.72, 1], [0, -0.32, 1], [0.15, -0.72, 1], [0.25, -0.22]], paint.leaf);
  });
}

/** Papyrus: a tall stalk with a fan of threads. */
function drawPapyrus(p: Pen, x: number, foot: number, tall: number, bend: number, r: number, paint: Paint, tone: string, open: boolean) {
  const [tx, ty] = [x + bend, foot - tall];
  p.tube([[x, foot], [x + bend * 0.25, foot - tall * 0.5], [tx, ty]], tone, Math.max(0.011, r * 0.13));
  p.in(tx, ty, r, r, bend * 1.4, (f) => {
    if (!open) {
      f.form([[-0.09, 0.05, 1], [-0.24, -0.35], [-0.05, -1.05, 1], [0.05, -1.05, 1], [0.24, -0.35], [0.09, 0.05, 1]], tone);
      return;
    }
    const fan: Pt[] = [[-0.08, 0.08, 1], [-0.38, -0.3], [-1, -0.72, 1], [-0.52, -0.98], [0, -1.08], [0.52, -0.98], [1, -0.72, 1], [0.38, -0.3], [0.08, 0.08, 1]];
    f.form(fan, lerpColor(tone, paint.gold, 0.22));
    if (f.fine < 0.09) {
      for (let i = -4; i <= 4; i++) f.line([[i * 0.012, 0], [i * 0.075, -0.4], [i * 0.21, -1.02 + Math.abs(i) * 0.062]], paint.leaf, 0.04);
      f.line([[-0.98, -0.73], [-0.52, -0.96], [0, -1.05], [0.52, -0.96], [0.98, -0.73]], paint.red, 0.07);
    }
    f.form([[-0.09, 0.1, 1], [-0.22, -0.22], [-0.24, -0.4, 1], [0, -0.2], [0.24, -0.4, 1], [0.22, -0.22], [0.09, 0.1, 1]], paint.leaf);
  });
}

// ── Animals ──

/** A goose, 1 tall, feet at y = 0, looking right. `dip` 1 puts its bill to the ground. */
function drawGoose(p: Pen, pose: 'walk' | 'graze' | 'back', step: number, tones: readonly string[], paint: Paint) {
  const [back, wing, breast] = tones;
  for (const s of [-1, 1]) {
    const foot = 0.03 + s * 0.09 * step;
    p.tube([[0.02 + s * 0.04, -0.27], [mix(0.02, foot, 0.7), -0.12], [foot, -0.02]], paint.red, 0.032);
    p.form([[foot - 0.03, -0.035, 1], [foot + 0.13, -0.01, 1], [foot + 0.11, 0, 1], [foot - 0.03, 0, 1]], paint.red);
  }
  const neck: Pt[] = pose === 'graze' ? [[0.25, -0.5], [0.42, -0.46], [0.5, -0.3], [0.56, -0.17]] : pose === 'back' ? [[0.22, -0.5], [0.38, -0.58], [0.4, -0.76], [0.28, -0.88]] : [[0.24, -0.5], [0.37, -0.6], [0.37, -0.76], [0.42, -0.88]];
  p.form(ribbon(neck, [0.2, 0.13, 0.1, 0.1]), breast);
  // Tail and body
  p.form([[-0.42, -0.5, 1], [-0.66, -0.6], [-0.72, -0.52, 1], [-0.7, -0.44, 1], [-0.58, -0.36], [-0.34, -0.28]], paint.ink);
  p.form([[-0.52, -0.5], [-0.24, -0.63], [0.1, -0.63], [0.32, -0.55], [0.39, -0.4], [0.24, -0.24], [-0.06, -0.2], [-0.36, -0.29]], back);
  p.fill([[0.2, -0.57], [0.34, -0.53], [0.385, -0.4], [0.24, -0.25], [0.08, -0.22], [0.2, -0.38]], breast);
  p.form([[-0.62, -0.52, 1], [-0.3, -0.6], [0.06, -0.58], [0.19, -0.47], [0.1, -0.36], [-0.2, -0.36], [-0.44, -0.43]], wing);
  if (p.fine < 0.03) {
    p.fill([[0.02, -0.575], [0.13, -0.545], [0.185, -0.47], [0.1, -0.37], [0.0, -0.37], [0.06, -0.47]], paint.pale);
    for (let i = 0; i < 4; i++) p.line([[-0.5 + i * 0.13, -0.51 - i * 0.012], [-0.36 + i * 0.13, -0.46], [-0.2 + i * 0.09, -0.375]], paint.ink, 0.014);
    for (let i = 0; i < 3; i++) p.line([[-0.14 + i * 0.1, -0.265 + i * 0.008], [-0.1 + i * 0.1, -0.295], [-0.05 + i * 0.1, -0.26]], paint.ink, 0.012);
  }
  // Head
  const [hx, hy, turn] = pose === 'graze' ? [0.575, -0.135, 1.05] : pose === 'back' ? [0.25, -0.905, -0.1] : [0.45, -0.915, 0.12];
  p.in(hx, hy, pose === 'back' ? -1 : 1, 1, turn, (h) => {
    h.form([[0.04, -0.045], [0.17, -0.005], [0.19, 0.022, 1], [0.05, 0.035]], paint.red);
    h.form([[-0.085, 0.02], [-0.07, -0.055], [0.01, -0.075], [0.07, -0.035], [0.065, 0.035], [-0.02, 0.055]], breast);
    h.fill([[-0.085, 0.01], [-0.07, -0.055], [0.01, -0.077], [0.055, -0.05], [-0.01, -0.03]], back);
    h.disc(0.015, -0.018, 0.021, paint.pale);
    h.disc(0.018, -0.018, 0.013, paint.ink);
  });
}

/** Cats, about 1 tall when sitting, looking right. */
function drawCat(p: Pen, pose: 'sit' | 'stalk' | 'eat', fur: string, stripe: string, paint: Paint) {
  const small = p.fine > 0.035;
  const head = (x: number, y: number, turn: number) =>
    p.in(x, y, 1, 1, turn, (h) => {
      h.form([[-0.13, -0.08], [-0.125, -0.27, 1], [-0.02, -0.17], [0.03, -0.29, 1], [0.1, -0.13], [0.19, -0.04], [0.235, 0.015], [0.2, 0.07], [0.09, 0.09], [-0.06, 0.09], [-0.13, 0.02]], fur);
      h.fill([[-0.1, -0.12, 1], [-0.1, -0.22, 1], [-0.045, -0.15, 1]], stripe);
      h.fill([[0.015, -0.16, 1], [0.028, -0.24, 1], [0.065, -0.14, 1]], paint.red);
      h.fill([[0.05, -0.045], [0.1, -0.085], [0.155, -0.035, 1], [0.1, -0.01]], paint.gold);
      h.disc(0.108, -0.045, 0.02, paint.ink);
      if (!small) {
        h.line([[0.16, -0.03], [0.1, -0.095], [0.03, -0.045], [-0.04, -0.03]], paint.ink, 0.016);
        h.disc(0.228, 0.012, 0.018, paint.red);
        for (const d of [-0.02, 0.03]) h.line([[0.18, 0.045], [0.3, 0.03 + d]], paint.pale, 0.009);
      }
    });
  const ringTail = (spine: Pt[]) => {
    p.form(ribbon(spine, spine.map((_, i) => (i === spine.length - 1 ? 0.055 : 0.075))), fur);
    if (!small) for (let i = 1; i < spine.length; i++) p.disc(spine[i][0], spine[i][1], 0.03, stripe);
  };
  const bars = (lines: readonly (readonly Pt[])[]) => {
    if (!small) for (const l of lines) p.line(l, stripe, 0.03);
  };
  if (pose === 'sit') {
    ringTail([[-0.26, -0.05], [-0.46, -0.06], [-0.56, -0.2], [-0.5, -0.38], [-0.56, -0.5]]);
    p.form([[-0.32, 0, 1], [-0.36, -0.2], [-0.24, -0.46], [-0.06, -0.68], [0.06, -0.8], [0.2, -0.72], [0.22, -0.52], [0.18, -0.3], [0.19, -0.05], [0.29, -0.035], [0.29, 0, 1]], fur);
    bars([[[-0.3, -0.3], [-0.2, -0.27], [-0.13, -0.32]], [[-0.22, -0.43], [-0.12, -0.38], [-0.06, -0.42]], [[-0.13, -0.56], [-0.04, -0.5], [0.02, -0.54]], [[-0.34, -0.15], [-0.24, -0.13], [-0.17, -0.18]]]);
    p.line([[0.07, -0.02], [-0.02, -0.16], [-0.14, -0.24]], stripe, 0.022);
    p.line([[0.1, -0.02], [0.1, -0.3]], stripe, 0.018);
    p.form([[-0.03, -0.72], [0.1, -0.64], [0.24, -0.68], [0.23, -0.73], [0.1, -0.71], [-0.01, -0.77]], paint.cloth[0]);
    head(0.1, -0.85, 0);
  } else {
    const low = pose === 'eat' ? 0.05 : 0;
    ringTail(pose === 'eat' ? [[-0.5, -0.36], [-0.66, -0.5], [-0.6, -0.68], [-0.7, -0.82]] : [[-0.5, -0.36], [-0.72, -0.34], [-0.86, -0.46], [-0.8, -0.62]]);
    for (const [x, foot, tone] of [[-0.36, -0.28, 0.25], [0.32, 0.46, 0.25], [-0.42, -0.5, 0], [0.26, 0.2, 0]] as const) {
      p.form(ribbon([[x, -0.32], [mix(x, foot, 0.5) + (x < 0 ? -0.03 : 0.02), -0.16], [foot, -0.03], [foot + 0.07, -0.022]], [0.17, 0.1, 0.07, 0.05]), lerpColor(fur, paint.ink, tone));
    }
    p.form([[-0.54, -0.32], [-0.46, -0.48], [-0.2, -0.46], [0.08, -0.45], [0.32, -0.5 + low], [0.44, -0.4 + low], [0.34, -0.25], [0.02, -0.24], [-0.3, -0.21]], fur);
    bars([-0.36, -0.22, -0.08, 0.06, 0.2].map((x): Pt[] => [[x, -0.45], [x + 0.03, -0.37], [x - 0.01, -0.29]]));
    if (pose === 'eat') head(0.5, -0.25, 0.75);
    else head(0.5, -0.5, 0.12);
  }
}

/** Fish, 1 long, centred, swimming right. */
function drawFish(p: Pen, kind: number, color: string, trim: string, paint: Paint) {
  const small = p.fine > 0.05;
  if (kind === 0) {
    // Perch with a long back fin
    p.form([[0.2, -0.2], [0.02, -0.38], [-0.3, -0.34, 1], [-0.24, -0.16], [-0.2, 0.18], [-0.1, 0.34, 1], [0.1, 0.22]], trim);
    p.form([[-0.3, 0, 1], [-0.42, -0.1], [-0.56, -0.22, 1], [-0.5, 0], [-0.56, 0.22, 1], [-0.42, 0.1]], trim);
    p.form([[0.5, 0.0], [0.34, -0.16], [0.08, -0.26], [-0.2, -0.16], [-0.38, -0.05], [-0.38, 0.05], [-0.2, 0.16], [0.08, 0.24], [0.34, 0.14]], color);
  } else {
    // Slim mullet with a forked tail
    p.form([[-0.3, 0, 1], [-0.58, -0.2, 1], [-0.46, 0], [-0.58, 0.2, 1]], trim);
    p.form([[0.1, -0.1, 1], [-0.02, -0.26, 1], [-0.12, -0.1, 1], [-0.1, 0.1, 1], [0.0, 0.22, 1], [0.12, 0.1, 1]], trim);
    p.form([[0.52, 0.01], [0.32, -0.11], [0.0, -0.14], [-0.3, -0.05], [-0.4, 0], [-0.3, 0.06], [0.0, 0.14], [0.32, 0.1]], color);
  }
  const deep = kind === 0 ? 1 : 0.55;
  if (!small) {
    for (const x of [-0.22, -0.1, 0.02, 0.14]) p.line([[x, -0.12 * deep], [x + 0.05, 0], [x, 0.12 * deep]], trim, 0.028);
    p.line([[0.26, -0.16 * deep], [0.21, 0], [0.26, 0.16 * deep]], p.edge, 0.022);
  }
  p.disc(0.36, -0.03, 0.038, paint.pale);
  p.disc(0.365, -0.03, 0.022, paint.ink);
}

/** A duck that flies up out of the reeds, 1 long, looking right. */
function drawDuck(p: Pen, beat: number, tones: readonly string[], paint: Paint) {
  const [body, wing, tip] = tones;
  /** A wing that points along +y, its front edge on the right. */
  const spread = (turn: number, far: boolean) =>
    p.in(0.1, far ? -0.02 : 0.05, far ? 0.92 : 1, far ? 0.92 : 1, turn, (w) => {
      const outline: Pt[] = [[0.13, -0.04, 1], [0.17, 0.2], [0.12, 0.46], [-0.02, 0.74, 1], [-0.06, 0.62, 1], [-0.12, 0.6, 1], [-0.13, 0.48, 1], [-0.18, 0.44, 1], [-0.17, 0.32, 1], [-0.21, 0.27, 1], [-0.17, 0.12], [-0.12, -0.04, 1]];
      w.form(outline, wing);
      w.fill([[0.115, 0, 1], [0.145, 0.2], [0.1, 0.42], [0.03, 0.5], [0.02, 0.32], [-0.06, 0.2], [-0.12, 0.12], [-0.1, 0, 1]], paint.pale);
      w.fill([[0.115, 0, 1], [0.14, 0.18], [0.09, 0.36], [0.03, 0.24], [-0.09, 0.08], [-0.08, 0, 1]], tip);
      if (w.fine < 0.03) for (const [x, y, x2, y2] of [[0.06, 0.5, -0.05, 0.62], [0.01, 0.38, -0.125, 0.5], [-0.04, 0.26, -0.17, 0.34]]) w.line([[x, y], [x2, y2]], w.edge, 0.012);
    });
  spread(Math.PI + 0.62 - beat * 0.35, true);
  p.form([[-0.34, 0.04], [-0.6, -0.02, 1], [-0.56, 0.07, 1], [-0.62, 0.15, 1], [-0.34, 0.15]], paint.ink);
  p.form(ribbon([[-0.4, 0.1], [-0.12, 0.1], [0.14, 0.05], [0.38, -0.04], [0.54, -0.08]], [0.1, 0.23, 0.2, 0.09, 0.08]), body);
  p.form([[0.46, -0.03], [0.5, -0.14], [0.6, -0.165], [0.69, -0.1], [0.64, -0.03]], tip);
  p.form([[0.66, -0.12], [0.84, -0.085], [0.85, -0.05, 1], [0.65, -0.045]], paint.gold);
  p.disc(0.585, -0.105, 0.024, paint.pale);
  p.disc(0.59, -0.105, 0.014, paint.ink);
  spread(0.62 + beat * 0.3, false);
}

// ── Things ──

function drawJar(p: Pen, x: number, foot: number, tall: number, color: string, band: string, stand = false) {
  p.in(x, foot, tall, tall, 0, (j) => {
    if (stand) for (const s of [-1, 1]) j.tube([[s * 0.24, 0], [s * 0.16, -0.24]], p.edge, 0.05);
    j.form([[-0.05, -0.02], [-0.22, -0.28], [-0.24, -0.58], [-0.12, -0.8], [-0.1, -0.92], [-0.15, -1, 1], [0.15, -1, 1], [0.1, -0.92], [0.12, -0.8], [0.24, -0.58], [0.22, -0.28], [0.05, -0.02]], color);
    j.line([[-0.225, -0.6], [0, -0.57], [0.225, -0.6]], band, 0.07);
    j.line([[-0.2, -0.68], [0, -0.65], [0.2, -0.68]], band, 0.035);
  });
}

function drawLoaf(p: Pen, x: number, y: number, r: number, kind: number, paint: Paint) {
  const crust = lerpColor(paint.gold, paint.red, 0.3);
  if (kind % 3 === 0) p.form([[x - r, y, 1], [x - r * 0.8, y - r * 0.8], [x, y - r * 1.15], [x + r * 0.8, y - r * 0.8], [x + r, y, 1]], crust);
  else if (kind % 3 === 1) p.form([[x - r * 0.62, y, 1], [x, y - r * 1.9, 1], [x + r * 0.62, y, 1]], paint.pale);
  else p.form([[x - r, y - r * 0.2], [x - r * 0.6, y - r * 0.85], [x + r * 0.6, y - r * 0.85], [x + r, y - r * 0.2], [x + r * 0.6, y], [x - r * 0.6, y]], paint.gold);
  if (p.fine < r * 0.3) p.line([[x - r * 0.4, y - r * 0.35], [x + r * 0.4, y - r * 0.55]], paint.red, r * 0.14);
}

function drawTree(p: Pen, x: number, foot: number, tall: number, fruit: string, palm: boolean, paint: Paint, own: number[]) {
  if (palm) {
    p.form(ribbon([[x, foot], [x + 0.01, foot - tall * 0.4], [x, foot - tall * 0.72]], [0.08, 0.055, 0.06]), paint.straw);
    if (p.fine < 0.014) for (let i = 1; i < 9; i++) p.line([[x - 0.03, foot - i * tall * 0.078], [x + 0.005, foot - i * tall * 0.078 + 0.018], [x + 0.036, foot - i * tall * 0.078]], p.edge, 0.008);
    for (const a of [-1.75, 1.75, -1.25, 1.25, -0.75, 0.75, -0.28, 0.28]) {
      const long = tall * 0.36;
      const [ex, ey] = [x + Math.sin(a) * long, foot - tall * 0.72 - Math.cos(a) * long * 0.75 + Math.abs(a) * 0.02];
      const [mx, my] = [mix(x, ex, 0.5), mix(foot - tall * 0.72, ey, 0.5) - 0.05];
      p.form(ribbon([[x, foot - tall * 0.72], [mx, my], [ex, ey]], [0.03, 0.075, 0.005], 6), a > 0 ? paint.green : lerpColor(paint.green, paint.leaf, 0.6));
      p.line([[x, foot - tall * 0.72], [mx, my], [ex, ey]], paint.leaf, 0.009);
    }
    for (const s of [-1, 1]) for (let i = 0; i < 6; i++) p.disc(x + s * (0.05 + (i % 2) * 0.03), foot - tall * (0.68 - i * 0.022), 0.019, fruit, p.edge);
    return;
  }
  p.form(ribbon([[x, foot], [x, foot - tall * 0.25], [x, foot - tall * 0.5]], [0.075, 0.05, 0.05]), paint.straw);
  for (const s of [-1, 1]) p.tube([[x, foot - tall * 0.4], [x + s * 0.09, foot - tall * 0.52], [x + s * 0.14, foot - tall * 0.65]], paint.straw, 0.025);
  const crown: Pt[] = Array.from({ length: 12 }, (_, i): Pt => {
    const a = (i / 12) * TAU;
    return [x + Math.cos(a) * tall * 0.27, foot - tall * 0.7 + Math.sin(a) * tall * 0.3];
  });
  p.form(crown, paint.green);
  if (p.fine < 0.014) {
    p.clip(crown, () => {
      for (let row = 0; row < 7; row++) {
        for (let i = -4; i <= 4; i++) {
          const [lx, ly] = [x + (i + (row % 2) * 0.5) * 0.068, foot - tall * 0.97 + row * tall * 0.092];
          p.fill([[lx, ly - 0.03, 1], [lx + 0.022, ly], [lx, ly + 0.032, 1], [lx - 0.022, ly]], paint.leaf);
        }
      }
    });
  }
  for (let i = 0; i < 9; i++) {
    const a = i * 2.4 + own[0] * 6;
    const d = Math.sqrt((i + 0.5) / 9) * 0.23 * tall;
    p.disc(x + Math.cos(a) * d, foot - tall * 0.7 + Math.sin(a) * d * 1.1, 0.026, fruit, p.edge);
  }
}

// ── Scenes. People are 1 tall, the ground is y = 0, x runs from 0 to `wide`. ──

interface Scene {
  wide: number;
  draw: (p: Pen, paint: Paint, own: number[], dress: (i: number, woman: boolean, crown?: Dress['crown']) => Dress) => void;
}

const stand = (x: number, hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({
  hip: [x, -0.5],
  feet: [[x - 0.13, 0], [x + 0.1, 0]],
  hands: [[x + hands[0][0], hands[0][1]], [x + hands[1][0], hands[1][1]]],
  ...more,
});
const kneel = (x: number, hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({
  hip: [x, -0.17],
  feet: [[x - 0.1, 0], [x + 0.1, 0]],
  hands: [[x + hands[0][0], hands[0][1]], [x + hands[1][0], hands[1][1]]],
  seated: true,
  ...more,
});
const sit = (x: number, hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({
  hip: [x, -0.31],
  feet: [[x + 0.2, 0], [x + 0.25, 0]],
  hands: [[x + hands[0][0], hands[0][1]], [x + hands[1][0], hands[1][1]]],
  seated: true,
  ...more,
});


function drawTable(p: Pen, x: number, wide: number, tall: number, paint: Paint) {
  p.form([[x - 0.035, 0, 1], [x - 0.02, -tall, 1], [x + 0.02, -tall, 1], [x + 0.035, 0, 1]], paint.straw);
  p.form([[x - 0.09, 0, 1], [x - 0.05, -0.035, 1], [x + 0.05, -0.035, 1], [x + 0.09, 0, 1]], paint.straw);
  p.form([[x - wide / 2, -tall - 0.03, 1], [x + wide / 2, -tall - 0.03, 1], [x + wide / 2 - 0.03, -tall, 1], [x - wide / 2 + 0.03, -tall, 1]], paint.straw);
}

const MUSIC: readonly Scene[] = [
  {
    // A harpist on one knee and a dancer
    wide: 1.75,
    draw(p, paint, own, dress) {

      drawPerson(p, kneel(0.3, [[0.4, -0.46], [0.36, -0.58]], { feet: [[0.26, 0], [0.5, 0]] }), dress(0, false, own[0] < 0.5 ? 'bald' : 'band'), paint);
      const bow: Pt[] = [[0.44, -0.05], [0.68, -0.04], [0.9, -0.26], [0.93, -0.62], [0.82, -0.98]];
      for (let i = 0; i < 9; i++) {
        const t = i / 8;
        p.line([[mix(0.5, 0.82, t), mix(-0.07, -0.07, t) - t * 0.02, 1], [mix(0.86, 0.835, t), mix(-0.94, -0.42, t ** 1.4), 1]], paint.ink, 0.007);
      }
      p.form(ribbon(bow, [0.15, 0.17, 0.09, 0.05, 0.04]), paint.cloth[2 % paint.cloth.length]);
      p.dots([[0.5, -0.05], [0.68, -0.05], [0.83, -0.18]], paint.pale, 0.03, 0.055);
      drawLotus(p, 0.815, -0.99, 0.1, -0.2, paint, paint.cloth[0]);

      drawPerson(p, { hip: [1.35, -0.5], lean: -0.1, feet: [[1.24, 0], [1.52, -0.12]], hands: [[1.02, -0.98], [1.62, -0.98]], elbows: [1, -1] }, dress(1, true, 'lotus'), paint);
    },
  },
  {
    // Lute, double flute and clapping hands
    wide: 1.95,
    draw(p, paint, own, dress) {
      drawPerson(p, stand(0.28, [[0.28, -0.68], [0.05, -0.55]], { elbows: [1, 1] }), dress(2, true, 'band'), paint);
      p.tube([[0.22, -0.52, 1], [0.8, -0.86, 1]], paint.straw, 0.026);
      p.form([[0.12, -0.52], [0.22, -0.6], [0.38, -0.62], [0.44, -0.58], [0.38, -0.49], [0.24, -0.43]], paint.cloth[1 % paint.cloth.length]);
      p.disc(0.29, -0.53, 0.03, paint.ink);
      p.line([[0.79, -0.85, 1], [0.76, -0.72, 1]], paint.cloth[0], 0.018);
      drawPerson(p, stand(1.0, [[0.3, -0.74], [0.32, -0.7]], { elbows: [1, 1] }), dress(3, true, 'lotus'), paint);
      p.tube([[1.115, -0.905, 1], [1.45, -0.62, 1]], paint.gold, 0.016);
      p.tube([[1.115, -0.905, 1], [1.5, -0.72, 1]], paint.gold, 0.016);
      drawPerson(p, stand(1.62, [[-0.28, -0.8], [-0.29, -0.76]], { back: true, elbows: [-1, 1] }), dress(4, own[1] < 0.5, 'band'), paint);
    },
  },
  {
    // A guest in a chair at a table full of food, with a cat below
    wide: 1.6,
    draw(p, paint, own, dress) {
      for (const s of [-1, 1]) p.form(ribbon([[0.3 + s * 0.13, -0.26], [0.3 + s * 0.14, -0.12], [0.3 + s * 0.12 + 0.02, 0]], [0.05, 0.03, 0.045]), paint.straw);
      p.form([[0.1, -0.28, 1], [0.05, -0.68, 1], [0.1, -0.68, 1], [0.15, -0.3, 1], [0.46, -0.3, 1], [0.46, -0.25, 1], [0.1, -0.25, 1]], paint.straw);
      p.in(0.3, 0, 0.24, 0.24, 0, (c) => drawCat(c, own[2] < 0.5 ? 'sit' : 'eat', paint.gold, lerpColor(paint.gold, paint.ink, 0.6), paint));
      drawPerson(p, sit(0.28, [[0.42, -0.53], [0.26, -0.74]], { elbows: [1, 1] }), dress(5, own[3] < 0.6, 'lotus'), paint);
      p.tube([[0.56, -0.72], [0.6, -0.86], [0.55, -0.94]], paint.leaf, 0.014);
      drawLotus(p, 0.55, -0.93, 0.13, -0.9, paint, paint.cloth[0]);
      drawTable(p, 0.98, 0.5, 0.36, paint);
      for (let i = 0; i < 5; i++) drawLoaf(p, 0.8 + i * 0.09, -0.39, 0.05, i + Math.floor(own[4] * 3), paint);
      for (let i = 0; i < 3; i++) drawLoaf(p, 0.87 + i * 0.1, -0.47, 0.055, i * 2 + 1, paint);
      for (let i = 0; i < 9; i++) p.disc(0.98 + ((i % 3) - 1) * 0.035, -0.58 - Math.floor(i / 3) * 0.034, 0.023, paint.cloth[2 % paint.cloth.length], p.edge);
      drawLotus(p, 0.84, -0.57, 0.13, -0.5, paint, paint.cloth[0]);
      drawLotus(p, 1.12, -0.57, 0.13, 0.5, paint, paint.cloth[0]);
      drawJar(p, 1.34, 0, 0.42, paint.cloth[1 % paint.cloth.length], paint.gold, true);
      drawJar(p, 1.52, 0, 0.36, paint.blue, paint.pale, true);
    },
  },
];

const BAKERY: readonly Scene[] = [
  {
    // Grinding flour and kneading dough
    wide: 1.9,
    draw(p, paint, own, dress) {
      p.form([[0.5, 0, 1], [0.52, -0.13], [0.7, -0.17], [0.94, -0.06], [0.98, 0, 1]], lerpColor(paint.straw, paint.ink, 0.2));
      p.fill([[0.58, -0.145], [0.7, -0.2], [0.82, -0.13], [0.7, -0.14]], paint.pale);
      drawPerson(p, kneel(0.28, [[0.44, -0.2], [0.4, -0.215]], { lean: 0.55, elbows: [1, 1] }), dress(1, true, 'band'), paint);
      p.form([[0.62, -0.2], [0.68, -0.255], [0.78, -0.24], [0.8, -0.18], [0.72, -0.17]], paint.pale);
      drawTable(p, 1.62, 0.42, 0.34, paint);
      p.form([[1.42, -0.37, 1], [1.47, -0.48], [1.58, -0.44], [1.68, -0.5], [1.79, -0.44], [1.82, -0.37, 1]], paint.pale);
      drawPerson(p, stand(1.22, [[0.32, -0.49], [0.4, -0.51]], { lean: 0.32, elbows: [1, 1] }), dress(0, false, own[0] < 0.5 ? 'none' : 'bald'), paint);
    },
  },
  {
    // A clay oven with bread in the fire
    wide: 1.75,
    draw(p, paint, own, dress) {
      p.form([[0.2, 0, 1], [0.24, -0.28], [0.36, -0.52], [0.52, -0.6], [0.68, -0.52], [0.8, -0.28], [0.84, 0, 1]], lerpColor(paint.red, paint.gold, 0.35));
      for (const y of [-0.16, -0.32]) p.line([[0.24 + (y < -0.2 ? 0.04 : 0), y], [0.52, y + 0.03], [0.8 - (y < -0.2 ? 0.04 : 0), y]], lerpColor(paint.red, paint.ink, 0.35), 0.014);
      p.form([[0.38, 0, 1], [0.38, -0.12], [0.52, -0.2], [0.66, -0.12], [0.66, 0, 1]], paint.ink);
      p.fill([[0.4, 0, 1], [0.42, -0.1, 1], [0.47, -0.05, 1], [0.52, -0.165, 1], [0.57, -0.05, 1], [0.62, -0.1, 1], [0.64, 0, 1]], paint.gold);
      for (const [x, s] of [[0.36, -1], [0.52, 1], [0.67, -1]]) {
        const y = x === 0.52 ? -0.6 : -0.52;
        p.form([[x - 0.045, y + 0.02, 1], [x - 0.06, y - 0.08], [x + s * 0.02, y - 0.2, 1], [x + 0.055, y - 0.07], [x + 0.045, y + 0.02, 1]], x === 0.52 ? paint.gold : paint.red);
      }
      drawPerson(p, kneel(1.22, [[-0.2, -0.3], [-0.24, -0.24]], { back: true, feet: [[1.1, 0], [1.34, 0]], elbows: [-1, -1] }), dress(2, false, 'band'), paint);
      p.tube([[1.05, -0.27, 1], [0.62, -0.1, 1]], paint.straw, 0.02);
      for (let i = 0; i < 6; i++) drawLoaf(p, 1.48 + (i % 3) * 0.1 + (i > 2 ? 0.05 : 0), i > 2 ? -0.08 : 0, 0.052, i + Math.floor(own[1] * 3), paint);
    },
  },
  {
    // Loaves on trays, carried on the head
    wide: 1.9,
    draw(p, paint, own, dress) {
      for (const [x, i] of [[0.35, 3], [0.98, 4]] as const) {
        drawPerson(p, stand(x, [[0.12 * (i === 3 ? 1 : 2.2), i === 3 ? -1.06 : -0.42], [0.2, -1.06]], { elbows: [-1, 1] }), dress(i, i === 4 && own[2] < 0.5, 'none'), paint);
        p.form([[x - 0.24, -1.1, 1], [x + 0.28, -1.1, 1], [x + 0.24, -1.06, 1], [x - 0.2, -1.06, 1]], paint.straw);
        for (let k = 0; k < 4; k++) drawLoaf(p, x - 0.15 + k * 0.115, -1.1, 0.054, k + i, paint);
        for (let k = 0; k < 3; k++) drawLoaf(p, x - 0.095 + k * 0.115, -1.17, 0.05, k * 2 + i, paint);
      }
      drawJar(p, 1.4, 0, 0.46, paint.cloth[1 % paint.cloth.length], paint.gold);
      drawJar(p, 1.62, 0, 0.52, paint.gold, paint.red);
      drawJar(p, 1.51, 0, 0.36, paint.blue, paint.pale);
    },
  },
];

const GARDEN: readonly Scene[] = [
  {
    // Fruit pickers under a fig tree
    wide: 1.75,
    draw(p, paint, own, dress) {
      drawTree(p, 0.78, 0, 1.12, paint.cloth[0], false, paint, own);
      drawPerson(p, stand(0.33, [[0.27, -0.42], [0.3, -0.9]], { elbows: [1, 1] }), dress(0, false, 'band'), paint);
      drawPerson(p, stand(1.24, [[-0.3, -0.84], [-0.18, -0.44]], { back: true, elbows: [-1, -1] }), dress(1, true, 'none'), paint);
      p.form([[0.93, -0.38, 1], [1.13, -0.38, 1], [1.1, -0.24], [0.96, -0.24]], paint.straw);
      for (let i = 0; i < 4; i++) p.disc(0.965 + i * 0.044, -0.39 - (i % 2) * 0.02, 0.026, paint.cloth[0], p.edge);
    },
  },
  {
    // Lifting water with a pole and a bucket
    wide: 2.0,
    draw(p, paint, own, dress) {
      const dip = own[0] * 0.12;
      p.form(ribbon([[1.02, 0], [1.03, -0.4], [1.0, -0.86]], [0.1, 0.07, 0.05]), paint.straw);
      p.tube([[0.52, -1.02 + dip, 1], [1.42, -0.72 - dip, 1]], paint.straw, 0.03);
      p.form([[1.36, -0.78 - dip], [1.5, -0.78 - dip], [1.53, -0.62 - dip], [1.42, -0.55 - dip], [1.33, -0.63 - dip]], lerpColor(paint.red, paint.ink, 0.2));
      p.line([[0.53, -1.01 + dip, 1], [0.53, -0.34 + dip, 1]], paint.ink, 0.01);
      p.form([[0.44, -0.34 + dip, 1], [0.62, -0.34 + dip, 1], [0.58, -0.17 + dip], [0.48, -0.17 + dip]], paint.cloth[1 % paint.cloth.length]);
      drawPerson(p, stand(0.24, [[0.28, -0.7 + dip], [0.28, -0.56 + dip]], { elbows: [1, 1], lean: 0.08 }), dress(2, false, 'none'), paint);
      // Beds of lettuce
      p.form([[1.2, 0, 1], [1.22, -0.07, 1], [1.96, -0.07, 1], [1.98, 0, 1]], paint.water);
      for (let i = 0; i < 4; i++) {
        const x = 1.31 + i * 0.185;
        for (const s of [-0.7, 0.7, 0]) p.in(x, -0.07, 1, 1, s, (l) => l.form([[0, 0, 1], [-0.05, -0.16], [0, -0.32 + Math.abs(s) * 0.09, 1], [0.05, -0.16]], s ? paint.leaf : paint.green));
      }
    },
  },
  {
    // Date palms and a flower carrier
    wide: 1.8,
    draw(p, paint, own, dress) {
      drawTree(p, 0.35, 0, 1.18, paint.red, true, paint, own);
      drawTree(p, 1.52, 0, 1.0, paint.red, true, paint, own);
      drawPerson(p, stand(0.95, [[-0.2, -0.76], [0.24, -0.76]], { elbows: [1, 1] }), dress(4, false, 'band'), paint);
      p.tube([[0.58, -0.83], [0.95, -0.87], [1.32, -0.83]], paint.straw, 0.024);
      for (const x of [0.6, 1.3]) {
        p.line([[x, -0.83, 1], [x - 0.08, -0.48, 1]], paint.ink, 0.008);
        p.line([[x, -0.83, 1], [x + 0.08, -0.48, 1]], paint.ink, 0.008);
        for (const s of [-0.5, 0, 0.5]) drawLotus(p, x + s * 0.12, -0.5 - (s ? 0 : 0.05), 0.12, s, paint, paint.cloth[0]);
        p.form([[x - 0.1, -0.49, 1], [x + 0.1, -0.49, 1], [x + 0.06, -0.32], [x - 0.06, -0.32]], paint.cloth[1 % paint.cloth.length]);
      }
    },
  },
  {
    // A grape arbour
    wide: 1.8,
    draw(p, paint, _own, dress) {
      for (const x of [0.12, 1.66]) p.form([[x - 0.022, 0, 1], [x - 0.018, -1.08, 1], [x + 0.018, -1.08, 1], [x + 0.022, 0, 1]], paint.straw);
      p.tube([[0.04, -1.08, 1], [1.74, -1.08, 1]], paint.straw, 0.03);
      p.tube([[0.12, -0.02], [0.2, -0.4], [0.1, -0.8], [0.3, -1.05]], paint.leaf, 0.026);
      const grape = lerpColor(paint.cloth[2 % paint.cloth.length], paint.ink, 0.15);
      for (let i = 0; i < 8; i++) {
        const x = 0.24 + i * 0.19;
        const drop = 0.02 + (i % 3) * 0.015;
        for (const s of [-1, 1]) p.form([[x + s * 0.02, -1.1, 1], [x + s * 0.12, -1.16], [x + s * 0.12, -1.02], [x + s * 0.04, -0.98 - drop, 1]], i % 2 ? paint.green : paint.leaf);
        for (let k = 0; k < 6; k++) p.disc(x + [-0.03, 0.03, 0, -0.017, 0.017, 0][k], -1.0 + [0, 0, 0.012, 0.045, 0.045, 0.085][k], 0.024, grape, p.edge);
      }
      drawPerson(p, stand(0.6, [[-0.02, -0.98], [0.22, -0.96]], { elbows: [-1, 1] }), dress(3, true, 'none'), paint);
      drawPerson(p, stand(1.3, [[-0.2, -0.96], [-0.22, -0.42]], { back: true, elbows: [1, -1] }), dress(5, false, 'band'), paint);
      p.form([[0.92, 0, 1], [0.87, -0.24, 1], [1.17, -0.24, 1], [1.12, 0, 1]], paint.straw);
      for (let i = 0; i < 6; i++) p.disc(0.91 + i * 0.044, -0.25 - (i % 2) * 0.025, 0.026, grape, p.edge);
      p.line([[0.88, -0.15], [1.02, -0.13], [1.16, -0.15]], p.edge, 0.01);

    },
  },
];

const TRADES = [MUSIC, BAKERY, GARDEN] as const;

// ── Boats in the reeds. The water's lower edge is y = 0. ──

const DECK = -0.4;

function drawHull(p: Pen, paint: Paint, color: string, tip: string) {
  const spine: Pt[] = [[-1.3, -1.0], [-1.2, -0.68], [-0.88, -0.38], [-0.44, -0.29], [0, -0.275], [0.44, -0.29], [0.88, -0.38], [1.2, -0.68], [1.3, -1.0]];
  p.form(ribbon(spine, [0.07, 0.11, 0.2, 0.25, 0.26, 0.25, 0.2, 0.11, 0.07], 6), color);
  if (p.fine < 0.014) {
    const line = lerpColor(color, paint.ink, 0.4);
    for (const side of [-0.07, 0, 0.07]) p.line(spine.slice(1, 8).map(([x, y], i): Pt => [x, y + side * [0.5, 0.8, 1, 1, 1, 0.8, 0.5][i]]), line, 0.007);
  }
  for (let i = -5; i <= 5; i++) {
    const x = i * 0.185;
    const y = -0.275 - Math.abs(x) ** 3 * 0.15;
    const h = 0.128 - Math.abs(x) ** 2 * 0.03;
    p.form([[x - 0.02, y - h, 1], [x + 0.02, y - h, 1], [x + 0.02, y + h, 1], [x - 0.02, y + h, 1]], i % 2 ? tip : paint.red);
  }
  for (const s of [-1, 1]) {
    p.in(s * 1.31, -1.0, 0.17 * s, 0.17, 0.25, (f) => {
      f.form([[-0.25, 0.1, 1], [-0.42, -0.3], [-0.85, -0.85, 1], [0, -1.05], [0.85, -0.85, 1], [0.42, -0.3], [0.25, 0.1, 1]], paint.green);
      f.form([[-0.26, 0.12, 1], [-0.36, -0.2], [0, -0.42, 1], [0.36, -0.2], [0.26, 0.12, 1]], tip);
    });
  }
}

type DressMaker = Parameters<Scene['draw']>[3];

function drawBoat(p: Pen, kind: number, paint: Paint, own: number[], dress: DressMaker) {
  const [c0, c1, c2] = [paint.cloth[0], paint.cloth[1 % paint.cloth.length], paint.cloth[2 % paint.cloth.length]];
  const deck = (pose: Pose): Pose => ({
    ...pose,
    hip: [pose.hip[0], pose.hip[1] + DECK],
    feet: [[pose.feet[0][0], pose.feet[0][1] + DECK], [pose.feet[1][0], pose.feet[1][1] + DECK]],
    hands: [[pose.hands[0][0], pose.hands[0][1] + DECK], [pose.hands[1][0], pose.hands[1][1] + DECK]],
  });
  if (kind === 0) {
    // A family on an outing: a poler, a lady with lotus, a child and the cat
    p.tube([[-1.02, -1.62, 1], [-0.62, 0.02, 1]], paint.straw, 0.026);
    drawPerson(p, deck(stand(-0.66, [[-0.2, -0.73], [-0.1, -0.42]], { back: true, elbows: [-1, -1], lean: -0.1 })), dress(0, false, 'band'), paint);
    drawPerson(p, deck(stand(0.12, [[-0.14, -0.4], [0.3, -0.72]], { elbows: [1, 1], feet: [[0.02, 0], [0.2, 0]] })), dress(1, true, 'lotus'), paint);
    for (const [dx, turn] of [[0, 0.5], [0.05, 0.1], [-0.02, -0.3]] as const) {
      p.tube([[0.42, -0.68 + DECK], [0.45 + dx, -0.88 + DECK]], paint.leaf, 0.013);
      drawLotus(p, 0.45 + dx * 1.6, -0.87 + DECK, 0.15, turn, paint, c0);
    }
    p.in(0.62, DECK + 0.02, 0.62, 0.62, 0, (k) => drawPerson(k, kneel(0, [[0.2, -0.28], [0.42, -0.02]], { lean: 0.35, elbows: [1, 1] }), dress(2, own[0] < 0.5, 'none'), paint));
    p.in(1.0, DECK - 0.03, 0.37, 0.37, 0, (k) => drawCat(k, 'sit', paint.gold, lerpColor(paint.gold, paint.ink, 0.62), paint));
  } else if (kind === 1) {
    // Fishermen pull a net full of fish
    drawJar(p, -0.42, DECK + 0.01, 0.36, c1, paint.gold);
    drawJar(p, -0.25, DECK + 0.01, 0.3, paint.blue, paint.pale);
    drawPerson(p, deck(sit(-0.92, [[0.1, -0.42], [-0.12, -0.36]], { back: true, elbows: [1, -1], hip: [-0.86, -0.2], feet: [[-0.6, 0], [-0.55, 0]] })), dress(3, false, 'bald'), paint);
    p.tube([[-0.82, -0.8, 1], [-1.12, -0.14, 1]], paint.straw, 0.024);
    p.form([[-1.09, -0.24, 1], [-1.04, -0.2, 1], [-1.14, 0.03], [-1.23, 0.0], [-1.2, -0.12]], c0);
    drawPerson(p, deck(stand(0.18, [[0.36, -0.42], [0.4, -0.5]], { lean: 0.28, elbows: [1, 1] })), dress(4, false, 'none'), paint);
    drawPerson(p, deck(stand(0.66, [[0.34, -0.34], [0.4, -0.42]], { lean: 0.36, elbows: [1, 1] })), dress(5, false, 'band'), paint);
    const net: Pt[] = [[1.02, -0.86, 1], [1.24, -0.72], [1.5, -0.36], [1.42, -0.12], [1.16, -0.12], [1.06, -0.4]];
    p.fill(net, lerpColor(paint.water, paint.pale, 0.35));
    p.clip(net, () => {
      p.in(1.24, -0.52, 0.3, 0.3, 1.0, (f) => drawFish(f, 0, c0, c1, paint));
      p.in(1.33, -0.33, 0.32, 0.32, 0.4, (f) => drawFish(f, 1, paint.pale, c2, paint));
      p.in(1.2, -0.22, 0.28, 0.28, -0.3, (f) => drawFish(f, 0, paint.gold, paint.red, paint));
      if (p.fine < 0.02) {
        for (let i = 0; i < 9; i++) {
          p.line([[0.95 + i * 0.07, -0.95, 1], [0.75 + i * 0.1, 0, 1]], paint.straw, 0.008);
          p.line([[0.8, -0.8 + i * 0.09, 1], [1.6, -0.75 + i * 0.09, 1]], paint.straw, 0.008);
        }
      }
    });
    p.line(net, p.edge, 0.014, true);
  } else {
    // Travellers under an awning, a harpist and a rower
    for (const x of [-0.62, 0.14]) p.tube([[x, DECK + 0.02, 1], [x, DECK - 0.92, 1]], paint.straw, 0.028);
    drawPerson(p, deck(sit(-0.42, [[0.26, -0.44], [0.24, -0.66]], { hip: [-0.42, -0.24], feet: [[-0.18, 0], [-0.13, 0]] })), dress(1, true, 'lotus'), paint);
    p.form([[-0.56, DECK, 1], [-0.56, DECK - 0.2, 1], [-0.28, DECK - 0.2, 1], [-0.28, DECK, 1]], c2);
    drawBud(p, -0.17, DECK - 0.68, 0.14, 0.2, paint, c0);
    p.form([[-0.74, DECK - 0.92, 1], [-0.6, DECK - 1.04], [-0.24, DECK - 1.1], [0.12, DECK - 1.04], [0.26, DECK - 0.92, 1]], c1);
    const drops = 9;
    for (let i = 0; i < drops; i++) p.form([[-0.74 + (i / drops), DECK - 0.92, 1], [-0.74 + (i + 1) / drops, DECK - 0.92, 1], [-0.74 + (i + 0.5) / drops, DECK - 0.84, 1]], i % 2 ? paint.gold : c0);
    p.in(0.3, DECK + 0.02, 0.78, 0.78, 0, (k) => {
      for (let i = 0; i < 6; i++) k.line([[0.3 + i * 0.035, -0.12, 1], [0.44 + i * 0.012, -0.86 + i * 0.1, 1]], paint.ink, 0.008);
      drawPerson(k, kneel(0.02, [[0.32, -0.46], [0.28, -0.6]], { feet: [[-0.04, 0], [0.18, 0]] }), dress(2, own[1] < 0.5, 'band'), paint);
      k.form(ribbon([[0.24, -0.06], [0.4, -0.06], [0.54, -0.28], [0.52, -0.6], [0.4, -0.92]], [0.12, 0.14, 0.08, 0.045, 0.035]), paint.gold);
    });
    drawPerson(p, deck(stand(1.0, [[-0.02, -0.55], [0.13, -0.36]], { lean: 0.1, elbows: [1, 1], hip: [0.93, -0.5], feet: [[0.82, -0.02], [1.02, -0.03]] })), dress(3, false, 'none'), paint);
    p.tube([[0.86, -1.18, 1], [1.24, -0.06, 1]], paint.straw, 0.024);
    p.form([[1.17, -0.2, 1], [1.22, -0.24, 1], [1.33, -0.02], [1.27, 0.06], [1.2, 0.0]], c0);
  }
}

/** Water as the old painters drew it: a flat blue band with rows of zigzag. */
function drawWater(p: Pen, x0: number, x1: number, top: number, low: number, paint: Paint) {
  p.ctx.fillStyle = paint.water;
  p.ctx.fillRect(x0, top, x1 - x0, low - top);
  const gap = Math.max(0.062, p.fine * 5);
  const step = gap * 0.85;
  const count = Math.max(1, Math.round((low - top) / gap));
  p.ctx.lineJoin = 'miter';
  p.ctx.strokeStyle = paint.wave;
  p.ctx.lineWidth = Math.max(0.013, p.fine * 1.1);
  p.ctx.beginPath();
  for (let row = 0; row < count; row++) {
    const y = top + ((row + 0.5) / count) * (low - top);
    for (let i = Math.floor(x0 / step); i * step < x1 + step; i++) p.ctx[i === Math.floor(x0 / step) ? 'moveTo' : 'lineTo'](i * step, y + (i % 2 ? gap * 0.24 : -gap * 0.24));
  }
  p.ctx.stroke();
  p.ctx.lineJoin = 'round';
}

// ── Borders ──

type Edge = 'lotus' | 'blocks' | 'stars' | 'petals';

function drawEdge(p: Pen, kind: Edge, y: number, tall: number, x0: number, x1: number, paint: Paint, shift: number) {
  const { ctx } = p;
  const bar = (top: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x0, y + top * tall, x1 - x0, h * tall + p.fine * 0.6);
  };
  const { cloth, ink, pale } = paint;
  if (kind === 'stars') {
    bar(0, 1, paint.blue);
    const step = tall * 0.47;
    const rows = 2;
    for (let row = 0; row < rows; row++) {
      for (let i = Math.floor(x0 / step) - 1; i * step < x1 + step; i++) {
        const [cx, cy] = [(i + (row % 2) * 0.5) * step, y + tall * mix(0.29, 0.71, row / (rows - 1))];
        const r = Math.max(tall * 0.2, p.fine * 2.2);
        ctx.strokeStyle = paint.gold;
        ctx.lineWidth = Math.max(r * 0.34, p.fine);
        ctx.lineCap = 'butt';
        ctx.beginPath();
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * TAU - Math.PI / 2;
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
        }
        ctx.stroke();
        ctx.lineCap = 'round';
        if (r > p.fine * 5) p.disc(cx, cy, r * 0.22, paint.red);
      }
    }
    bar(0, 0.045, paint.gold);
    bar(0.955, 0.045, paint.gold);
  } else if (kind === 'blocks') {
    bar(0, 1, ink);
    const colors = [paint.red, pale, paint.blue, pale, paint.green, pale, paint.gold, pale];
    const step = tall * 1.15;
    for (let i = Math.floor(x0 / step) - 1; i * step < x1 + step; i++) {
      const color = colors[wrapIndex(i + shift, colors.length)];
      ctx.fillStyle = color;
      const wide = wrapIndex(i + shift, 2) ? 0.42 : 1.36;
      ctx.fillRect((i + 0.5 - wide / 2) * step, y + tall * 0.2, wide * step - Math.max(tall * 0.16, p.fine), tall * 0.6);
    }
  } else if (kind === 'petals') {
    bar(0, 1, pale);
    const step = tall * 0.52;
    for (let i = Math.floor(x0 / step) - 1; i * step < x1 + step; i++) {
      const color = [paint.blue, cloth[0], paint.green, paint.gold][wrapIndex(i + shift, 4)];
      const [a, b] = [i * step, (i + 1) * step - Math.max(step * 0.12, p.fine)];
      p.fill([[a, y + tall * 0.1, 1], [b, y + tall * 0.1, 1], [b, y + tall * 0.55], [(a + b) / 2, y + tall * 0.94], [a, y + tall * 0.55]], color);
    }
    bar(0, 0.07, ink);
    bar(0.95, 0.05, ink);
  } else {
    bar(0, 1, pale);
    const step = tall * 1.05;
    for (let i = Math.floor(x0 / step) - 1; i * step < x1 + step; i++) {
      const x = i * step;
      p.line([[x, y + tall * 0.84], [x + step / 2, y + tall * 0.97], [x + step, y + tall * 0.84]], paint.leaf, tall * 0.05);
      if (wrapIndex(i + shift, 2)) drawBud(p, x, y + tall * 0.86, tall * 0.62, 0, paint, cloth[0]);
      else drawLotus(p, x, y + tall * 0.88, tall * 0.74, 0, paint, paint.blue);
    }
    bar(0, 0.05, ink);
    bar(0.95, 0.05, ink);
  }
}

type Row = 'boats' | 'trades' | 'geese' | 'cats';
/** Height of each kind of row as a share of the canvas's short side, and in heads of its figures. */
const ROWS: Record<Row, { tall: number; high: number }> = {
  boats: { tall: 0.47, high: 1.84 },
  trades: { tall: 0.34, high: 1.34 },
  geese: { tall: 0.17, high: 1.24 },
  cats: { tall: 0.17, high: 1.26 },
};
const EDGE_TALL: Record<Edge, number> = { lotus: 0.072, blocks: 0.03, stars: 0.1, petals: 0.045 };

// scheme-mode: semantic — bg tints the plaster, foregrounds by hue for water, reeds and skin, the darkest and palest for outlines and linen
export const nileReedWallPaintings: PatternGenerator = {
  name: 'nile-reed-wall-paintings',
  displayName: 'Nile Reed Wall Paintings',
  description:
    'Tomb-style wall paintings in rows, newly invented: papyrus boats in the reeds, geese, cats, fish, harpists, bakers and gardeners between lotus borders and blue ceilings of stars. Ancient Egypt, hieroglyph age, fresco.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const rowHeight = getParam(options, paramDefs, 'rowHeight');
    const bustle = getParam(options, paramDefs, 'bustle');
    const aging = getParam(options, paramDefs, 'aging');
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
    const red = hue(8, 0.12);
    const gold = hue(44, 0.72, [red]);
    const green = hue(140, 0.42, [red, gold]);
    const cool = hue(215, 0.05, [red, gold, green]);
    const warm = hasWarmth(fgColors) && !single;
    const plaster = lerpColor(lerpColor(pale, gold, single ? 0.08 : 0.16), bg, night ? 0.1 : 0.4);
    const paint: Paint = {
      ground: plaster,
      ink,
      pale: lerpColor(pale, plaster, 0.1),
      linen: lerpColor(pale, '#ffffff', night ? 0.2 : 0.4),
      red,
      gold,
      green,
      leaf: lerpColor(green, ink, 0.42),
      blue: lerpColor(cool, ink, night ? 0.45 : 0.25),
      water: lerpColor(cool, pale, 0.5),
      wave: lerpColor(cool, ink, 0.25),
      man: warm ? '#a8552f' : lerpColor(ink, pale, 0.36),
      woman: warm ? '#d99a5b' : lerpColor(ink, pale, 0.68),
      hair: lerpColor(ink, cool, 0.12),
      straw: lerpColor(gold, pale, 0.25),
      cloth: strong.length > 2 ? [red, cool, ...withoutColor(withoutColor(strong, red), cool)] : strong,
    };
    const edge = lerpColor(red, ink, single ? 0.5 : 0.45);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const [x0, x1] = [-halfX - 0.02, halfX + 0.02];
    const pen = new Pen(ctx, thin, edge, 0.0016);

    const [startRoll, liftRoll, tradeRoll, wayRoll, edgeRoll, smallRoll] = rolls(place(0), 6);
    const start = startRoll < 0.6 ? 0 : 2;
    const trade = Math.floor(tradeRoll * 3);
    const kindOf = (i: number): Row => {
      const at = wrapIndex(i + start, 4);
      if (at === 0) return 'boats';
      if (at === 2) return 'trades';
      return wrapIndex(Math.floor((i + start) / 2) + (smallRoll < 0.5 ? 0 : 1), 2) ? 'geese' : 'cats';
    };
    const tallOf = (i: number) => ROWS[kindOf(i)].tall * rowHeight;
    const edgeOf = (i: number): Edge => {
      const above = kindOf(i);
      if (kindOf(i + 1) === 'boats' && above !== 'boats') return 'stars';
      return (['lotus', 'petals', 'blocks'] as const)[wrapIndex(i + Math.floor(edgeRoll * 3), 3)];
    };

    const dressFor = (seed: number): DressMaker => (i, woman, crown = 'none') => {
      const { cloth } = paint;
      const at = seed + i * 2;
      const dress = contrastingColor(paint.woman, [cloth[wrapIndex(at, cloth.length)], cloth[wrapIndex(at + 1, cloth.length)], paint.linen, ink], 1.55);
      const sash = contrastingColor(woman ? dress : paint.linen, [cloth[wrapIndex(at + 1, cloth.length)], cloth[wrapIndex(at + 2, cloth.length)], gold, ink], 1.5);
      return { woman, dress, sash, collar: contrastingColor(woman ? paint.woman : paint.man, [paint.blue, cloth[wrapIndex(at + 3, cloth.length)], ink, pale], 1.5), crown };
    };

    const drawRow = (i: number, top: number, tall: number) => {
      const kind = kindOf(i);
      const { high } = ROWS[kind];
      const s = tall / high;
      const floor = top + tall;
      const own = rolls(place(1, i), 6);
      const way = own[0] < 0.5 ? 1 : -1;
      // On a dark palette the narrow rows are painted on the dark wall itself
      const ground = night && (kind === 'geese' || kind === 'cats') ? lerpColor(bg, cool, single ? 0 : 0.14) : paint.ground;
      const clear = (colors: string[]) => {
        const left = colors.filter((color) => contrastRatio(color, ground) >= 1.6);
        return left.length > 0 ? left : [pale];
      };
      ctx.fillStyle = ground;
      ctx.fillRect(x0, top - thin, x1 - x0, tall + thin * 2);
      const p = (x: number, flip: number, draw: (pen: Pen) => void, size = 1, y = floor) => pen.in(x, y, s * size * flip, s * size, 0, draw);

      if (kind === 'boats') {
        const pitch = 3.12 * s * mix(1.14, 1, bustle);
        const shift = (own[1] - 0.5) * 0.7 * pitch + wrapIndex(i, 2) * pitch * 0.5;
        const from = Math.floor((x0 - shift) / pitch) - 1;
        const reeds = pitch / 13;
        // Reeds stand thick behind the boats
        for (let k = Math.floor((x0 - shift) / reeds) - 2; k * reeds + shift < x1 + reeds * 2; k++) {
          const r = rolls(place(2, i, k), 6);
          const near = Math.abs(wrapIndex(k + 6, 13) - 6) / 6;
          const x = (k + mix(0.2, 0.8, r[0])) * reeds + shift;
          p(x, 1, (q) => {
            if (near < 0.42 && r[5] < 0.72) return;
            drawPapyrus(q, 0, -0.18, near > 0.62 ? mix(0.84, 1.02, r[1]) : mix(1.1, 1.44, r[1]), (r[2] - 0.5) * 0.24, mix(0.13, 0.18, r[3]), paint, r[4] < 0.5 ? paint.green : lerpColor(paint.green, paint.leaf, 0.5), r[4] < 0.72);
          });
        }
        for (let k = from; (k - 1) * pitch + shift < x1; k++) {
          const cx = k * pitch + shift;
          if (!seen(cx + pitch / 2, floor - tall / 2, pitch * 0.6)) continue;
          const r = rolls(place(3, i, k), 12);
          for (let n = 0; n < 1 + Math.round(bustle * 2); n++) {
            const size = mix(0.5, 0.58, r[2 + n]);
            p(cx + pitch / 2 + (n - 1) * 0.52 * s * way, way, (q) => {
              q.ctx.rotate(-0.28 - r[3 + n] * 0.2);
              const c = paint.cloth;
              drawDuck(q, r[4 + n], [c[wrapIndex(k + n, c.length)], paint.blue, c[wrapIndex(k + n + 2, c.length)]], paint);
            }, size, floor - s * (1.44 + (n % 2) * 0.08));
          }
        }
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, floor - 0.36 * s, x1 - x0, 0.36 * s);
        ctx.clip();
        pen.in(0, floor, s, s, 0, (q) => drawWater(q, x0 / s, x1 / s, -0.36, 0, paint));
        ctx.restore();
        for (let k = from; (k - 1) * pitch + shift < x1; k++) {
          const cx = k * pitch + shift;
          const r = rolls(place(4, i, k), 12);
          if (seen(cx, floor - tall / 2, 1.6 * s)) {
            p(cx, way, (q) => {
              drawHull(q, paint, paint.straw, paint.cloth[wrapIndex(k + 1, paint.cloth.length)]);
              drawBoat(q, wrapIndex(k + Math.floor(own[2] * 3), 3), paint, r, dressFor(Math.floor(r[1] * 8)));
            });
          }
          // Lotus and fish in the water between two boats
          for (let n = 0; n < 2 + Math.round(bustle * 2); n++) {
            const c = paint.cloth;
            const x = cx + (n - 1.5) * 0.62 * s + pitch * 0.08;
            p(x, r[n] < 0.5 ? 1 : -1, (q) => drawFish(q, Math.floor(r[n + 3] * 2), [c[0], paint.gold, paint.pale][wrapIndex(n + k, 3)], c[wrapIndex(n + k + 1, c.length)], paint), mix(0.26, 0.32, r[n + 5]), floor - s * (n % 2 ? 0.055 : 0.075));
          }
          for (let n = 0; n < 3; n++) {
            const x = cx + pitch * 0.5 + (n - 1) * 0.2 * s;
            p(x, 1, (q) => {
              q.tube([[0, 0.02], [0.02, -0.26], [(n - 1) * 0.05, -0.42 - (n % 2) * 0.12]], paint.leaf, 0.02);
              if (n === 1) drawLotus(q, 0, -0.53, 0.2, 0, paint, paint.cloth[0]);
              else drawBud(q, (n - 1) * 0.05, -0.41, 0.16, (n - 1) * 0.3, paint, paint.cloth[0]);
            });
          }
        }
      } else if (kind === 'trades') {
        const scenes = TRADES[wrapIndex(trade + Math.floor((i + start) / 4), 3)];
        const gap = mix(0.55, 0.12, bustle);
        const total = scenes.reduce((sum, scene) => sum + scene.wide + gap, 0) * s;
        const shift = own[1] * total;
        for (let loop = Math.floor((x0 - shift) / total) - 1; loop * total + shift < x1; loop++) {
          let x = loop * total + shift;
          scenes.forEach((scene, n) => {
            const wide = (scene.wide + gap) * s;
            if (seen(x + wide / 2, floor - tall / 2, wide * 0.6)) {
              const r = rolls(place(5, i, loop, n), 8);
              p(x + (gap / 2) * s + (way < 0 ? scene.wide * s : 0), way, (q) => scene.draw(q, paint, r, dressFor(Math.floor(r[7] * 9) + n)));
              if (bustle > 0.55) {
                p(x + 0.02 * s, 1, (q) => {
                  drawJar(q, 0, 0, 0.26, paint.cloth[wrapIndex(n + loop, paint.cloth.length)], paint.gold);
                  drawBud(q, 0, -0.27, 0.15, 0, paint, paint.cloth[0]);
                });
              }
            }
            x += wide;
          });
        }
      } else if (kind === 'geese') {
        const pitch = mix(1.75, 1.2, bustle) * s;
        const shift = own[1] * pitch;
        const cloth = clear(paint.cloth);
        for (let k = Math.floor((x0 - shift) / pitch) - 1; (k - 1) * pitch + shift < x1; k++) {
          const r = rolls(place(6, i, k), 6);
          const x = k * pitch + shift;
          if (wrapIndex(k, 6) === 5) {
            p(x, way, (q) => {
              drawPapyrus(q, -0.18, 0, 0.72, -0.08, 0.2, paint, paint.green, true);
              drawPapyrus(q, 0.2, 0, 0.6, 0.08, 0.17, paint, paint.green, true);
              drawPapyrus(q, 0.02, 0, 0.86, 0.02, 0.2, paint, lerpColor(paint.green, paint.leaf, 0.5), true);
            });
            continue;
          }
          const n = wrapIndex(k + Math.floor(own[2] * 5), cloth.length);
          const breast = lerpColor(paint.gold, pale, 0.55);
          p(x, way, (q) => {
            const pose = (['walk', 'back', 'graze', 'walk', 'graze'] as const)[wrapIndex(k * 2 + Math.floor(own[3] * 5), 5)];
            drawGoose(q, pose, r[1] < 0.5 ? 1 : -0.6, [cloth[n], lerpColor(cloth[wrapIndex(n + 1, cloth.length)], ink, 0.12), breast], paint);
            if (r[2] < 0.4) for (const dx of [-0.62, -0.86]) q.in(dx, 0, 0.36, 0.36, 0, (g) => drawGoose(g, 'walk', dx < -0.7 ? 1 : -0.6, [breast, paint.gold, breast], paint));
          }, r[2] < 0.4 ? 0.94 : 1.04);
        }
      } else {
        const pitch = mix(1.9, 1.35, bustle) * s;
        const shift = own[1] * pitch;
        const furs = clear(single ? [paint.gold, lerpColor(ink, pale, 0.45), ink] : [paint.gold, lerpColor(gold, pale, 0.55), lerpColor(ink, pale, 0.45)]);
        for (let k = Math.floor((x0 - shift) / pitch) - 1; (k - 1) * pitch + shift < x1; k++) {
          const r = rolls(place(7, i, k), 6);
          const fur = pick(furs, r[1]);
          const mode = wrapIndex(k + Math.floor(own[2] * 4), 4);
          p(k * pitch + shift, mode === 1 ? -way : way, (q) => {
            const stripe = contrastingColor(fur, [lerpColor(fur, ink, 0.6), pale], 1.4);
            drawCat(q, mode === 0 || mode === 3 ? 'sit' : mode === 1 ? 'eat' : 'stalk', fur, stripe, paint);
            if (mode === 3) q.in(0.42, 0, 0.55, 0.55, 0, (c) => drawCat(c, 'sit', pick(furs, r[2]), lerpColor(pick(furs, r[2]), ink, 0.6), paint));
            else if (mode === 0) drawJar(q, 0.56, 0, 0.62, paint.cloth[wrapIndex(k, paint.cloth.length)], paint.gold);
            else q.in(mode === 1 ? 0.76 : 0.86, -0.1, 0.5, 0.5, mode === 1 ? 0.1 : -0.7, (f) => drawFish(f, Math.floor(r[3] * 2), paint.cloth[wrapIndex(k + 1, paint.cloth.length)], paint.gold, paint));
          });
        }
      }
      ctx.fillStyle = edge;
      ctx.fillRect(x0, floor - Math.max(0.0035, thin), x1 - x0, Math.max(0.0035, thin) + thin);
    };

    let y = (liftRoll - 0.5) * 0.24 - tallOf(0) / 2;
    const first = y;
    for (let i = 0; y < halfY + 0.1 && i < 200; i++) {
      drawRow(i, y, tallOf(i));
      y += tallOf(i);
      drawEdge(pen, edgeOf(i), y, EDGE_TALL[edgeOf(i)], x0, x1, paint, Math.floor(wayRoll * 8));
      y += EDGE_TALL[edgeOf(i)];
    }
    y = first;
    for (let i = -1; y > -halfY - 0.1 && i > -200; i--) {
      y -= EDGE_TALL[edgeOf(i)] + tallOf(i);
      drawRow(i, y, tallOf(i));
      drawEdge(pen, edgeOf(i), y + tallOf(i), EDGE_TALL[edgeOf(i)], x0, x1, paint, Math.floor(wayRoll * 8));
    }

    // ── Chips and cracks in the plaster ──
    const cell = 0.21;
    const chip = lerpColor(plaster, lerpColor(ink, gold, 0.35), 0.28);
    for (let cy = Math.floor(-halfY / cell) - 1; cy * cell < halfY + cell; cy++) {
      for (let cx = Math.floor(-halfX / cell) - 1; cx * cell < halfX + cell; cx++) {
        const random = place(8, cx, cy);
        const r = rolls(random, 6);
        if (r[0] > aging * 0.85) continue;
        const [px, py] = [(cx + r[1]) * cell, (cy + r[2]) * cell];
        const size = mix(0.006, 0.02 + 0.026 * aging, r[3] ** 2.4);
        const shape = (grow: number): Pt[] => blobPoints(place(9, cx, cy), { x: px, y: py, rx: size * grow, ry: size * grow * mix(0.55, 1, r[4]), points: 8, irregularity: 0.42 }).map((point) => [point.x, point.y]);
        if (size < thin * 1.5) continue;
        pen.fill(shape(1.18), lerpColor(plaster, '#ffffff', 0.35));
        pen.fill(shape(1), chip);
        if (r[5] < 0.3 && size > thin * 5) {
          const a = r[4] * TAU;
          const long = size * 5;
          const crack: Pt[] = [0, 0.3, 0.55, 0.8, 1].map((t, n): Pt => [px + Math.cos(a) * long * t + (n % 2 ? 0.2 : -0.2) * size, py + Math.sin(a) * long * t + (n % 2 ? -0.25 : 0.2) * size, 1]);
          pen.line(crack, chip, 0.0018);
        }
      }
    }
    ctx.restore();
  },
};
