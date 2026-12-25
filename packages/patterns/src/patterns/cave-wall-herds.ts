import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createNoise2D, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Older Layers Underneath', min: 1, max: 4, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'torchlight', label: 'Torchlight', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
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

interface Pigment {
  /** Main colour of the coat. */
  coat: string;
  /** Darker colour for the back, horns and hooves. */
  dark: string;
  /** Colour of the bare wall, used where the paint thins out. */
  wall: string;
  /** Strength of the paint, 0 to 1. Older pictures are weaker. */
  force: number;
}

/** Paint that is thick at the top and thins out towards the belly. */
function blown(p: Pen, points: readonly Pt[], { coat, force }: Pigment, top: number, low: number, thin = 0.2) {
  const wash = p.ctx.createLinearGradient(0, top, 0, low);
  wash.addColorStop(0, withAlpha(coat, force));
  wash.addColorStop(0.62, withAlpha(coat, force * 0.94));
  wash.addColorStop(1, withAlpha(coat, force * (thin + 0.18)));
  p.ctx.fillStyle = wash;
  p.ctx.beginPath();
  trace(p.ctx, points);
  p.ctx.fill();
}

const soft = (color: string, { force }: Pigment, share = 1) => withAlpha(color, force * share);

/** One leg from the body to the hoof. `reach` moves the hoof, `hind` bends it at the hock. */
function drawLeg(p: Pen, x: number, top: number, reach: number, hind: boolean, wide: number, look: Pigment, far: boolean) {
  const lift = Math.min(0.12, Math.abs(reach) * 0.35);
  const foot: Pt = [x + reach - (hind ? 0.025 : 0), -lift];
  const knee: Pt = hind ? [x + reach * 0.5 - 0.04, top * 0.42 - lift * 0.5] : [x + reach * 0.62 + 0.012, top * 0.46 - lift * 0.6];
  const thigh: Pt = [mix(x, knee[0], 0.4) + (hind ? 0.02 : 0), mix(top, knee[1], 0.4)];
  const tone = far ? lerpColor(look.coat, look.wall, 0.35) : look.coat;
  p.fill(ribbon([[x, top], thigh, knee, [mix(knee[0], foot[0], 0.8), mix(knee[1], foot[1], 0.8)], foot], [wide * 1.5, wide * 1.15, wide * 0.52, wide * 0.36, wide * 0.44]), soft(tone, look, 0.95));
  p.fill([[foot[0] - wide * 0.24, foot[1] - 0.026, 1], [foot[0] + wide * 0.2, foot[1] - 0.03, 1], [foot[0] + wide * 0.42, foot[1] + 0.008, 1], [foot[0] - wide * 0.26, foot[1] + 0.008, 1]], soft(look.dark, look));
}

/** Short hairs that stand off a line. */
function drawHair(p: Pen, line: readonly Pt[], long: number, lean: number, color: string, wide = 0.012, per = 3) {
  if (p.fine > 0.02) return;
  p.ctx.strokeStyle = color;
  p.ctx.lineWidth = Math.max(wide, p.fine);
  p.ctx.beginPath();
  for (let i = 0; i < line.length - 1; i++) {
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const [x, y] = [mix(line[i][0], line[i + 1][0], t), mix(line[i][1], line[i + 1][1], t)];
      const wave = 0.8 + 0.35 * Math.sin((i * per + k) * 2.4);
      p.ctx.moveTo(x, y);
      p.ctx.quadraticCurveTo(x + lean * 0.4, y + long * wave * 0.6, x + lean, y + long * wave);
    }
  }
  p.ctx.stroke();
}

interface Gait {
  /** 0 stands, 1 gallops. */
  run: number;
  own: readonly number[];
}

/** Strides for the four legs: far hind, far front, near hind, near front. */
const strides = ({ run, own }: Gait): number[] => {
  const phase = own[0] * TAU;
  const calm = [0.05, -0.04, -0.05, 0.05].map((v, i) => v * Math.sin(phase + i));
  const fast = own[1] < 0.5 ? [-0.24, 0.24, -0.17, 0.17] : [0.13, -0.12, 0.17, -0.16];
  return calm.map((v, i) => mix(v, fast[i], run));
};

type Animal = (p: Pen, look: Pigment, gait: Gait) => void;

const bison: Animal = (p, look, gait) => {
  const [a, b, c, d] = strides(gait);
  drawLeg(p, -0.33, -0.27, a, true, 0.085, look, true);
  drawLeg(p, 0.13, -0.24, b, false, 0.075, look, true);
  p.line([[-0.5, -0.43], [-0.6, -0.5], [-0.66, -0.4]], soft(look.dark, look), 0.018);
  p.fill([[-0.67, -0.43], [-0.63, -0.38], [-0.67, -0.29, 1], [-0.7, -0.36]], soft(look.dark, look));
  const body: Pt[] = [[-0.53, -0.38], [-0.46, -0.475], [-0.28, -0.47], [-0.1, -0.55], [0.06, -0.69], [0.19, -0.715], [0.32, -0.63], [0.41, -0.55], [0.5, -0.43], [0.555, -0.3], [0.52, -0.235], [0.45, -0.24], [0.42, -0.17], [0.34, -0.16], [0.24, -0.13], [0.1, -0.16], [-0.1, -0.2], [-0.27, -0.235], [-0.42, -0.2], [-0.5, -0.27]];
  blown(p, body, look, -0.7, -0.13);
  drawLeg(p, -0.42, -0.29, c, true, 0.095, look, false);
  drawLeg(p, 0.22, -0.25, d, false, 0.085, look, false);
  // Heavy dark mane over the shoulder, beard and brow
  p.fill([[-0.1, -0.55], [0.06, -0.69], [0.19, -0.715], [0.32, -0.63], [0.42, -0.545], [0.44, -0.45], [0.35, -0.4], [0.3, -0.27], [0.2, -0.3], [0.12, -0.44], [0.0, -0.49]], soft(look.dark, look, 0.82));
  p.fill([[0.36, -0.27], [0.46, -0.24], [0.45, -0.13], [0.4, -0.03, 1], [0.35, -0.12]], soft(look.dark, look, 0.9));
  drawHair(p, [[-0.08, -0.56], [0.06, -0.69], [0.19, -0.715], [0.3, -0.64]], -0.05, -0.03, soft(look.dark, look), 0.012, 4);
  drawHair(p, [[-0.02, -0.18], [0.12, -0.17], [0.28, -0.17]], 0.07, -0.02, soft(look.dark, look, 0.8), 0.011, 4);
  p.fill(ribbon([[0.37, -0.57], [0.45, -0.63], [0.53, -0.64], [0.56, -0.74]], [0.045, 0.04, 0.03, 0.006]), soft(look.dark, look));
  p.fill(ribbon([[0.31, -0.62], [0.36, -0.7], [0.43, -0.72], [0.45, -0.8]], [0.04, 0.035, 0.026, 0.006]), soft(look.dark, look, 0.8));
  p.disc(0.44, -0.42, 0.017, look.wall);
  p.disc(0.443, -0.42, 0.01, soft(look.dark, look));
  p.line([[0.52, -0.29], [0.47, -0.275]], look.wall, 0.01);
};

const horse: Animal = (p, look, gait) => {
  const [a, b, c, d] = strides(gait);
  p.fill(ribbon([[-0.47, -0.45], [-0.58, -0.47], [-0.66, -0.34], [-0.64, -0.16]], [0.05, 0.075, 0.085, 0.01]), soft(look.dark, look, 0.9));
  drawLeg(p, -0.31, -0.24, a, true, 0.08, look, true);
  drawLeg(p, 0.12, -0.23, b, false, 0.066, look, true);
  const body: Pt[] = [[-0.5, -0.37], [-0.44, -0.48], [-0.32, -0.515], [-0.12, -0.475], [0.08, -0.5], [0.2, -0.6], [0.31, -0.72], [0.37, -0.75], [0.43, -0.71], [0.53, -0.58], [0.565, -0.52], [0.54, -0.475], [0.48, -0.485], [0.4, -0.53], [0.35, -0.47], [0.31, -0.33], [0.24, -0.21], [0.1, -0.15], [-0.08, -0.135], [-0.26, -0.18], [-0.38, -0.2], [-0.48, -0.26]];
  blown(p, body, look, -0.7, -0.13, 0.12);
  drawLeg(p, -0.4, -0.27, c, true, 0.09, look, false);
  drawLeg(p, 0.21, -0.24, d, false, 0.074, look, false);
  p.fill([[0.09, -0.505], [0.17, -0.62], [0.27, -0.73], [0.35, -0.79], [0.37, -0.745], [0.31, -0.68], [0.23, -0.57], [0.14, -0.49]], soft(look.dark, look, 0.95));
  drawHair(p, [[0.09, -0.52], [0.18, -0.63], [0.28, -0.74], [0.35, -0.79]], -0.045, -0.035, soft(look.dark, look), 0.011, 4);
  p.fill([[0.5, -0.61], [0.565, -0.54], [0.55, -0.47], [0.49, -0.48], [0.47, -0.55]], soft(look.dark, look, 0.85));
  p.fill([[0.35, -0.74, 1], [0.37, -0.83, 1], [0.41, -0.74, 1]], soft(look.dark, look));
  p.disc(0.42, -0.645, 0.014, soft(look.dark, look));
  if (gait.own[2] < 0.45 && p.fine < 0.02) {
    // Rows of spots, as on the dappled horses of old caves
    for (let i = 0; i < 17; i++) p.disc(-0.38 + (i % 6) * 0.115 + (Math.floor(i / 6) % 2) * 0.05, -0.43 + Math.floor(i / 6) * 0.075, 0.019, soft(look.dark, look, 0.9));
  } else {
    p.line([[-0.24, -0.42], [-0.2, -0.33], [-0.23, -0.25]], soft(look.dark, look, 0.4), 0.014);
    p.line([[0.1, -0.44], [0.14, -0.35], [0.1, -0.26]], soft(look.dark, look, 0.45), 0.014);
  }
};

const deer: Animal = (p, look, gait) => {
  const [a, b, c, d] = strides(gait);
  const antler = (dx: number, dy: number, share: number) => {
    const beam: Pt[] = [[0.35 + dx, -0.8 + dy], [0.29 + dx, -0.93 + dy], [0.16 + dx, -1.04 + dy], [0.12 + dx, -1.18 + dy], [0.2 + dx, -1.29 + dy]];
    const color = soft(look.dark, look, share);
    p.fill(ribbon(beam, [0.034, 0.036, 0.034, 0.028, 0.006]), color);
    for (const [x, y, x2, y2, x3, y3] of [[0.33, -0.85, 0.42, -0.9, 0.46, -0.98], [0.28, -0.94, 0.38, -1.0, 0.39, -1.11], [0.18, -1.03, 0.28, -1.1, 0.29, -1.2], [0.13, -1.12, 0.06, -1.2, 0.07, -1.29], [0.12, -1.18, 0.04, -1.17, -0.01, -1.22]]) {
      p.fill(ribbon([[x + dx, y + dy], [x2 + dx, y2 + dy], [x3 + dx, y3 + dy]], [0.028, 0.022, 0.004]), color);
    }
  };
  antler(-0.055, 0.02, 0.62);
  drawLeg(p, -0.3, -0.31, a, true, 0.066, look, true);
  drawLeg(p, 0.12, -0.3, b, false, 0.054, look, true);
  const body: Pt[] = [[-0.46, -0.43], [-0.4, -0.51], [-0.24, -0.525], [-0.04, -0.5], [0.12, -0.53], [0.22, -0.63], [0.29, -0.76], [0.35, -0.815], [0.42, -0.79], [0.52, -0.7], [0.55, -0.665], [0.52, -0.635], [0.43, -0.65], [0.375, -0.6], [0.33, -0.46], [0.27, -0.33], [0.14, -0.27], [-0.06, -0.275], [-0.24, -0.32], [-0.36, -0.29], [-0.44, -0.34]];
  blown(p, body, look, -0.74, -0.26, 0.16);
  drawLeg(p, -0.37, -0.36, c, true, 0.076, look, false);
  drawLeg(p, 0.21, -0.33, d, false, 0.06, look, false);
  p.fill([[-0.47, -0.47], [-0.41, -0.52], [-0.41, -0.42], [-0.5, -0.38, 1]], look.wall);
  p.fill([[0.31, -0.79], [0.2, -0.83], [0.17, -0.8, 1], [0.28, -0.75]], soft(look.coat, look));
  p.fill([[0.52, -0.705], [0.555, -0.665], [0.52, -0.635], [0.49, -0.66]], soft(look.dark, look));
  p.fill([[0.12, -0.53], [0.22, -0.63], [0.29, -0.76], [0.33, -0.7], [0.27, -0.56], [0.18, -0.46]], soft(look.dark, look, 0.35));
  p.disc(0.415, -0.735, 0.014, soft(look.dark, look));
  antler(0, 0, 1);
};

const mammoth: Animal = (p, look, gait) => {
  const [a, b, c, d] = strides({ ...gait, run: gait.run * 0.35 });
  const column = (x: number, reach: number, far: boolean) => {
    p.fill(ribbon([[x, -0.32], [x + reach * 0.5, -0.17], [x + reach, -0.03], [x + reach + 0.005, 0.0]], [0.2, 0.15, 0.125, 0.135]), soft(far ? lerpColor(look.coat, look.wall, 0.35) : look.coat, look, 0.95));
    for (const dx of [-0.035, 0.005, 0.045]) p.fill([[x + reach + dx - 0.018, 0.004], [x + reach + dx, -0.022], [x + reach + dx + 0.018, 0.004]], look.wall);
  };
  column(-0.25, a, true);
  column(0.12, b, true);
  p.line([[-0.5, -0.4], [-0.55, -0.3], [-0.54, -0.2]], soft(look.dark, look), 0.018);
  const body: Pt[] = [[-0.51, -0.33], [-0.47, -0.45], [-0.36, -0.56], [-0.18, -0.66], [0.0, -0.735], [0.12, -0.74], [0.2, -0.7], [0.27, -0.79], [0.36, -0.85], [0.45, -0.8], [0.49, -0.68], [0.5, -0.52], [0.44, -0.42], [0.36, -0.36], [0.3, -0.24], [0.12, -0.18], [-0.12, -0.17], [-0.36, -0.18], [-0.48, -0.24]];
  blown(p, body, look, -0.83, -0.16, 0.3);
  const curl = gait.own[2] < 0.5 ? 1 : -1;
  p.fill(ribbon([[0.45, -0.66], [0.53, -0.48], [0.55, -0.28], [0.56 + 0.02 * curl, -0.12], [0.56 + 0.1 * curl, -0.07], [0.56 + 0.14 * curl, -0.14]], [0.13, 0.115, 0.08, 0.055, 0.045, 0.03]), soft(look.coat, look, 0.95));
  column(-0.38, c, false);
  column(0.24, d, false);
  // Long coat
  const hair = soft(look.dark, look, 0.7);
  drawHair(p, [[-0.48, -0.27], [-0.3, -0.21], [-0.1, -0.2], [0.1, -0.21], [0.3, -0.27]], 0.13, -0.015, hair, 0.013, 5);
  drawHair(p, [[-0.42, -0.45], [-0.2, -0.5], [0.05, -0.53], [0.2, -0.5]], 0.11, -0.03, soft(look.dark, look, 0.45), 0.012, 4);
  drawHair(p, [[-0.36, -0.56], [-0.18, -0.66], [0.0, -0.735], [0.12, -0.74]], -0.035, -0.03, hair, 0.011, 4);
  drawHair(p, [[0.27, -0.79], [0.36, -0.85], [0.44, -0.81]], -0.04, -0.02, hair, 0.011, 5);
  p.fill([[-0.36, -0.56], [-0.18, -0.66], [0.0, -0.735], [0.12, -0.74], [0.2, -0.7], [0.27, -0.79], [0.36, -0.85], [0.45, -0.8], [0.36, -0.76], [0.24, -0.67], [0.1, -0.67], [-0.1, -0.6]], soft(look.dark, look, 0.6));
  p.fill([[0.24, -0.66], [0.32, -0.62], [0.32, -0.5], [0.26, -0.46], [0.21, -0.55]], soft(look.dark, look, 0.55));
  // Tusks
  for (const [dx, tone] of [[-0.05, 0.75], [0, 1]] as const) {
    const tusk: Pt[] = [[0.46 + dx, -0.44], [0.55 + dx, -0.31], [0.7 + dx, -0.24], [0.82 + dx, -0.32], [0.84 + dx, -0.47], [0.77 + dx, -0.55]];
    p.fill(ribbon(tusk, [0.075, 0.075, 0.066, 0.054, 0.036, 0.006]), soft(look.dark, look, tone));
    p.fill(ribbon(tusk, [0.045, 0.045, 0.038, 0.028, 0.014, 0.002]), look.wall);
  }
  p.disc(0.43, -0.63, 0.016, look.wall);
  p.disc(0.432, -0.63, 0.01, soft(look.dark, look));
};

const bull: Animal = (p, look, gait) => {
  const [a, b, c, d] = strides(gait);
  p.line([[-0.53, -0.47], [-0.62, -0.42], [-0.63, -0.25], [-0.61, -0.14]], soft(look.dark, look), 0.02);
  p.fill([[-0.63, -0.17], [-0.585, -0.1], [-0.61, -0.02, 1], [-0.645, -0.09]], soft(look.dark, look));
  drawLeg(p, -0.34, -0.27, a, true, 0.08, look, true);
  drawLeg(p, 0.13, -0.25, b, false, 0.07, look, true);
  const body: Pt[] = [[-0.55, -0.4], [-0.5, -0.495], [-0.36, -0.52], [-0.14, -0.5], [0.06, -0.545], [0.2, -0.61], [0.32, -0.62], [0.41, -0.62], [0.49, -0.52], [0.585, -0.395], [0.6, -0.345], [0.55, -0.315], [0.47, -0.35], [0.4, -0.39], [0.36, -0.28], [0.3, -0.17], [0.16, -0.17], [-0.06, -0.185], [-0.28, -0.22], [-0.42, -0.21], [-0.52, -0.28]];
  blown(p, body, look, -0.62, -0.16, 0.1);
  drawLeg(p, -0.43, -0.29, c, true, 0.09, look, false);
  drawLeg(p, 0.22, -0.26, d, false, 0.08, look, false);
  p.line(body.slice(1, 9), soft(look.dark, look), 0.026);
  p.fill([[0.5, -0.5], [0.59, -0.39], [0.6, -0.345], [0.55, -0.315], [0.48, -0.35], [0.46, -0.44]], soft(look.dark, look, 0.9));
  p.fill(ribbon([[0.36, -0.61], [0.45, -0.7], [0.58, -0.7], [0.63, -0.8], [0.6, -0.91]], [0.045, 0.045, 0.036, 0.026, 0.005]), soft(look.dark, look));
  p.fill(ribbon([[0.3, -0.61], [0.33, -0.74], [0.45, -0.79], [0.47, -0.9], [0.42, -0.98]], [0.04, 0.04, 0.032, 0.022, 0.005]), soft(look.dark, look, 0.85));
  p.fill([[0.31, -0.6], [0.2, -0.65], [0.17, -0.61, 1], [0.29, -0.56]], soft(look.dark, look, 0.8));
  p.disc(0.43, -0.51, 0.016, look.wall);
  p.disc(0.433, -0.51, 0.01, soft(look.dark, look));
  if (p.fine < 0.02) for (let i = 0; i < 9; i++) p.disc(0.02 + (i % 3) * 0.075 + Math.floor(i / 3) * 0.02, -0.46 + Math.floor(i / 3) * 0.06, 0.014, soft(look.dark, look, 0.8));
};

const ibex: Animal = (p, look, gait) => {
  const [a, b, c, d] = strides(gait);
  const horn = (dx: number, share: number) => {
    const arc: Pt[] = [[0.33 + dx, -0.72], [0.3 + dx, -0.9], [0.14 + dx, -1.02], [-0.06 + dx, -0.98], [-0.17 + dx, -0.83]];
    p.fill(ribbon(arc, [0.05, 0.054, 0.046, 0.034, 0.006], 6), soft(look.dark, look, share));
    if (share === 1 && p.fine < 0.014) for (const [x, y, tx, ty] of [[0.32, -0.84, 0.05, 0.0], [0.27, -0.94, 0.035, 0.035], [0.19, -1.005, 0.015, 0.045], [0.09, -1.02, -0.005, 0.045], [0.0, -1.0, -0.02, 0.035]]) p.line([[x + dx - tx * 0.6, y + ty * 0.6], [x + dx + tx * 0.6, y - ty * 0.6]], look.wall, 0.01);
  };
  horn(-0.045, 0.6);
  drawLeg(p, -0.27, -0.27, a, true, 0.075, look, true);
  drawLeg(p, 0.1, -0.26, b, false, 0.064, look, true);
  const body: Pt[] = [[-0.43, -0.38], [-0.38, -0.47], [-0.22, -0.49], [-0.02, -0.47], [0.12, -0.51], [0.22, -0.6], [0.28, -0.7], [0.35, -0.735], [0.42, -0.68], [0.5, -0.57], [0.51, -0.53], [0.47, -0.51], [0.39, -0.54], [0.34, -0.45], [0.27, -0.29], [0.12, -0.2], [-0.08, -0.2], [-0.26, -0.24], [-0.4, -0.27]];
  blown(p, body, look, -0.66, -0.19, 0.14);
  drawLeg(p, -0.35, -0.3, c, true, 0.085, look, false);
  drawLeg(p, 0.19, -0.27, d, false, 0.07, look, false);
  p.fill([[-0.42, -0.45], [-0.47, -0.53], [-0.45, -0.55, 1], [-0.37, -0.47]], soft(look.dark, look));
  p.fill([[0.44, -0.52], [0.47, -0.51], [0.46, -0.42], [0.43, -0.37, 1], [0.41, -0.46]], soft(look.dark, look));
  p.fill([[0.3, -0.7], [0.2, -0.7], [0.17, -0.66, 1], [0.28, -0.64]], soft(look.coat, look));
  p.line([[-0.36, -0.36], [-0.1, -0.33], [0.14, -0.35], [0.26, -0.44]], soft(look.dark, look, 0.5), 0.022);
  p.disc(0.4, -0.63, 0.013, soft(look.dark, look));
  horn(0, 1);
};

/** Height of each animal with its horns, when its body is 1 long. */
const ANIMALS: readonly { draw: Animal; size: number }[] = [
  { draw: bison, size: 1 },
  { draw: horse, size: 0.96 },
  { draw: deer, size: 0.84 },
  { draw: mammoth, size: 1.06 },
  { draw: bull, size: 1.04 },
  { draw: ibex, size: 0.84 },
];

/** A hand held to the wall while paint is blown over it. Fingers up, about 1 tall. */
function drawHand(p: Pen, color: string, wall: string, force: number, own: readonly number[]) {
  const spray = p.ctx.createRadialGradient(0, -0.05, 0.2, 0, -0.05, 0.95);
  spray.addColorStop(0, withAlpha(color, force));
  spray.addColorStop(0.5, withAlpha(color, force * 0.75));
  spray.addColorStop(1, withAlpha(color, 0));
  p.ctx.fillStyle = spray;
  p.ctx.beginPath();
  p.ctx.arc(0, -0.05, 0.95, 0, TAU);
  p.ctx.fill();
  p.fill([[-0.21, -0.06], [-0.2, 0.2], [-0.12, 0.42], [-0.1, 0.72, 1], [0.13, 0.72, 1], [0.15, 0.42], [0.21, 0.2], [0.22, -0.08], [0.0, -0.14]], wall);
  const spread = 0.8 + own[0] * 0.5;
  for (const [x, y, angle, long, wide] of [[-0.165, -0.02, -0.3, 0.44, 0.105], [-0.055, -0.08, -0.1, 0.54, 0.115], [0.06, -0.08, 0.08, 0.51, 0.112], [0.165, -0.02, 0.28, 0.4, 0.1], [-0.18, 0.24, -0.95, 0.4, 0.12]]) {
    const a = angle * spread;
    p.ctx.strokeStyle = wall;
    p.ctx.lineWidth = wide;
    p.ctx.beginPath();
    p.ctx.moveTo(x, y);
    p.ctx.lineTo(x + Math.sin(a) * (long - wide / 2), y - Math.cos(a) * (long - wide / 2));
    p.ctx.stroke();
  }
}

/** Hunters who dance: strong legs, thin waists and flying hair. 1 tall, feet at y = 0. */
function drawDancer(p: Pen, kind: number, color: string, wall: string, force: number) {
  const tone = withAlpha(color, force);
  const limb = (points: readonly Pt[], widths: readonly number[]) => p.fill(ribbon(points, widths, 6), tone);
  const poses = [
    { legs: [[[0.02, -0.5], [0.2, -0.4], [0.17, -0.18], [0.3, -0.12]], [[0, -0.5], [-0.12, -0.28], [-0.1, -0.03], [0.0, 0]]], arms: [[[0.07, -0.79], [0.24, -0.88], [0.22, -1.06]], [[-0.05, -0.79], [-0.22, -0.7], [-0.3, -0.86]]], lean: 0.05 },
    { legs: [[[0.02, -0.5], [0.18, -0.27], [0.3, -0.06], [0.39, -0.08]], [[-0.02, -0.5], [-0.22, -0.34], [-0.4, -0.22], [-0.45, -0.31]]], arms: [[[0.12, -0.76], [0.31, -0.7], [0.46, -0.78]], [[0.03, -0.79], [-0.15, -0.86], [-0.3, -0.76]]], lean: 0.12 },
    { legs: [[[0.02, -0.5], [0.18, -0.3], [0.08, -0.06], [0.19, -0.02]], [[0, -0.5], [-0.06, -0.26], [-0.17, -0.03], [-0.07, 0]]], arms: [[[0.09, -0.78], [0.27, -0.66], [0.42, -0.72]], [[-0.04, -0.79], [-0.2, -0.92], [-0.12, -1.07]]], lean: 0.03 },
  ] as { legs: Pt[][]; arms: Pt[][]; lean: number }[];
  const { legs, arms, lean } = poses[kind % 3];
  for (const leg of legs) limb(leg, [0.13, 0.115, 0.05, 0.03]);
  p.fill([[-0.12 + lean, -0.82], [0.13 + lean, -0.82], [0.06 + lean * 0.5, -0.62], [0.075, -0.47], [-0.075, -0.47], [-0.04 + lean * 0.5, -0.62]], tone);
  for (const arm of arms) limb(arm, [0.06, 0.05, 0.03]);
  p.disc(0.03 + lean * 1.3, -0.92, 0.072, tone);
  // Skirt of grass, with a gap of bare wall above it
  p.line([[-0.08, -0.525], [0.08, -0.525]], wall, 0.022);
  p.fill([[-0.08, -0.5, 1], [0.085, -0.5, 1], [0.16, -0.36, 1], [0.07, -0.39, 1], [0.02, -0.34, 1], [-0.05, -0.39, 1], [-0.14, -0.35, 1]], tone);
  if (kind % 3 === 0) {
    // Mask with antlers
    for (const s of [-1, 1]) p.line([[0.09 + s * 0.02, -0.97], [0.09 + s * 0.1, -1.07], [0.09 + s * 0.07, -1.2]], tone, 0.022);
    for (const s of [-1, 1]) p.line([[0.09 + s * 0.09, -1.08], [0.09 + s * 0.17, -1.15]], tone, 0.02);
    p.line([[0.12, -1.02], [0.35, -1.12]], tone, 0.022);
  } else if (kind % 3 === 1) {
    // Bow in the front hand, a plume behind
    p.line([[0.38, -1.06], [0.53, -0.94], [0.56, -0.76], [0.5, -0.58], [0.34, -0.48]], tone, 0.026);
    p.line([[0.38, -1.06, 1], [0.34, -0.48, 1]], tone, 0.01);
    p.fill(ribbon([[0.13, -0.98], [-0.01, -1.05], [-0.14, -1.0]], [0.03, 0.045, 0.006]), tone);
  } else {
    // A torch and a drum
    p.disc(0.47, -0.7, 0.085, tone);
    p.disc(0.47, -0.7, 0.05, wall);
    p.fill([[-0.15, -1.08], [-0.2, -1.17], [-0.12, -1.33, 1], [-0.05, -1.17], [-0.09, -1.08]], tone);
  }
}

// scheme-mode: semantic — bg and the warmest foreground make the rock, foregrounds by hue make the pigments
export const caveWallHerds: PatternGenerator = {
  name: 'cave-wall-herds',
  displayName: 'Cave Wall Herds',
  description:
    'Prehistoric cave painting by torchlight: herds of bison, horses, deer, bulls and mammoths in blown ochre and charcoal, with hand prints and dancing hunters on rough rock with cracks. Stone age, ice age, rock art.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const layers = Math.round(getParam(options, paramDefs, 'layers'));
    const torchlight = getParam(options, paramDefs, 'torchlight');
    const granularity = getParam(options, paramDefs, 'granularity');
    const oversample = getOversampleScale(options);
    const place = forkPlaces(rand);
    const noise = createNoise2D(forkRand(rand));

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
    const strong = single ? [middle[0] ?? lerpColor(ink, pale, 0.25)] : middle;
    const red = nearestHue(strong, 12);
    const gold = nearestHue(withoutColor(strong, red), 42);
    const wall = single ? lerpColor(pale, ink, night ? 0.3 : 0.14) : lerpColor(lerpColor(pale, gold, 0.34), night ? bg : lerpColor(red, ink, 0.3), night ? 0.24 : 0.1);
    const black = lerpColor(ink, wall, 0.04);
    const rust = single ? lerpColor(strong[0], ink, 0.3) : lerpColor(red, ink, 0.22);
    const brown = single ? lerpColor(strong[0], ink, 0.65) : lerpColor(red, ink, 0.6);
    const ochre = single ? lerpColor(strong[0], pale, 0.3) : lerpColor(gold, red, 0.32);
    const rest = withoutColor(withoutColor(strong, red), gold);
    const extra = single ? brown : lerpColor(rest[0], ink, 0.35);
    /** Pigment that can be told from the rock. */
    const firm = (color: string) => {
      let tone = color;
      for (let i = 0; i < 6 && contrastRatio(tone, wall) < 1.6; i++) tone = lerpColor(tone, ink, 0.3);
      return tone;
    };
    const bright = contrastRatio(ochre, wall) >= 1.12 && !single ? ochre : firm(ochre);
    const coats: [string, string][] = [[firm(rust), black], [bright, brown], [brown, black], [firm(rust), black], [black, black], [firm(extra), black]];

    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = short / granularity;
    const thin = 1 / unit;
    ctx.fillStyle = wall;
    ctx.fillRect((-(oversample - 1) * width) / 2 - 1, (-(oversample - 1) * height) / 2 - 1, width * oversample + 2, height * oversample + 2);
    ctx.translate(width / 2, height / 2);
    const [halfX, halfY] = [(width * oversample) / 2 / unit, (height * oversample) / 2 / unit];
    const seen = pictureTest({ width: width * oversample, height: height * oversample }, { unit });

    ctx.save();
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, thin, black, 0.001);
    const [wayRoll, kindRoll, liftRoll, coatRoll] = rolls(place(0), 4);
    const way = wayRoll < 0.5 ? 1 : -1;

    const paintAnimal = (kind: number, x: number, y: number, long: number, turn: number, dir: number, coat: [string, string], force: number, own: readonly number[], run: number) => {
      const { draw, size } = ANIMALS[wrapIndex(kind, ANIMALS.length)];
      if (!seen(x, y - long * 0.4, long * 0.8)) return;
      pen.in(x, y, dir * long * size, long * size, turn, (p) => draw(p, { coat: coat[0], dark: coat[1], wall, force }, { run, own }));
    };

    // ── Older pictures, large and faded ──
    for (let layer = layers; layer >= 1; layer--) {
      const step = 0.94;
      const cols = Math.ceil(halfX / step) + 2;
      const rows = Math.ceil(halfY / 0.62) + 2;
      const [dx, dy] = rolls(place(1, layer), 2);
      for (let row = -rows; row <= rows; row++) {
        for (let col = -cols; col <= cols; col++) {
          const own = rolls(place(2, layer, col, row), 8);
          if (own[7] > 0.74) continue;
          const x = (col + dx + (row % 2) * 0.5 + (own[0] - 0.5) * 0.4) * step;
          const y = (row + dy + (own[1] - 0.5) * 0.4) * 0.62;
          paintAnimal(Math.floor(own[2] * 6), x, y, mix(0.5, 0.72, own[3]) * animalSize, (own[4] - 0.5) * 0.3, own[5] < 0.5 ? 1 : -1, pick(coats, own[6]), (single ? 0.32 : 0.42) - 0.07 * layer, own, own[4] * 0.6);
        }
      }
    }

    // ── The newest herds walk in long lines, large and small ones in turn ──
    const PITCH = 0.79 * mix(1, animalSize, 0.75);
    const rows = Math.ceil(halfY / PITCH) + 1;
    const lift = (liftRoll - 0.5) * 0.3;
    for (let row = -rows; row <= rows; row++) {
      const own = rolls(place(3, row), 6);
      const dir = own[0] < 0.75 ? way : -way;
      const base = (row + 0.5) * PITCH + lift;
      const wave = (x: number) => Math.sin(x * 2.1 + own[1] * TAU) * 0.05 + Math.sin(x * 4.7 + own[2] * TAU) * 0.018;
      const lead = Math.floor(kindRoll * 6) + row * 2 + (wrapIndex(row, 3) === 0 ? 1 : 0);

      // Small herd above the big animals
      const small = 0.235 * animalSize;
      const smallStep = small * 1.02;
      const smallBase = base - PITCH * 0.69;
      const group = 7;
      for (let i = Math.floor(-halfX / smallStep) - 2; i * smallStep < halfX + small * 2; i++) {
        const r = rolls(place(4, row, i), 8);
        const at = wrapIndex(i + Math.floor(own[3] * group), group);
        const x = (i + own[4]) * smallStep;
        const y = smallBase + wave(x + 1.3) * 0.8 + (r[1] - 0.5) * 0.03;
        if (at < 4) paintAnimal(lead + 3 + (Math.floor(i / group) % 2) * 2, x, y, small * mix(0.9, 1.12, r[2]), wave(x + 0.1) - wave(x), dir, coats[wrapIndex(Math.floor(coatRoll * 6) + row + 2 + (r[3] < 0.3 ? 1 : 0), coats.length)], 0.94, r, 1);
        else if (at === 5 && seen(x, y, 0.3)) {
          const what = r[4];
          if (what < 0.42) pen.in(x, y - 0.03, 0.095 * (r[5] < 0.5 ? -1 : 1), 0.095, (r[6] - 0.5) * 0.5, (p) => drawHand(p, r[7] < 0.7 ? rust : black, wall, 0.95, r));
          else {
            for (const [n, dx] of [[0, -0.1], [1, 0.03], [2, 0.16]] as const) pen.in(x + dx, y + 0.01 + (n % 2) * 0.012, 0.15 * dir, 0.15, 0, (p) => drawDancer(p, n + Math.floor(r[5] * 3), what < 0.72 ? black : rust, wall, 0.95));
          }
        }
      }

      // The big ones
      const big = 0.5 * animalSize;
      const step = big * 1.12;
      for (let i = Math.floor(-halfX / step) - 2; i * step < halfX + big * 2; i++) {
        const r = rolls(place(5, row, i), 8);
        const x = (i + own[5] + (r[0] - 0.5) * 0.14) * step;
        const y = base + wave(x) + (r[1] - 0.5) * 0.03;
        const kind = lead + (wrapIndex(i, 4) === 3 ? 1 : 0);
        if (wrapIndex(i + row, 5) === 4 && r[5] < 0.55) {
          // A gap in the herd holds a group of hands
          for (let n = 0; n < 4; n++) {
            const h = rolls(place(6, row, i, n), 6);
            const [hx, hy] = [x + (n - 1.5) * 0.115 + (h[0] - 0.5) * 0.03, y - 0.2 + (n % 2 ? 0.1 : -0.06) + (h[1] - 0.5) * 0.05];
            if (seen(hx, hy, 0.15)) pen.in(hx, hy, 0.105 * (h[2] < 0.5 ? -1 : 1), 0.105, (h[3] - 0.5) * 0.7, (p) => drawHand(p, [rust, black, ochre][Math.floor(h[4] * 3)], wall, 0.95, h));
          }
          continue;
        }
        paintAnimal(kind, x, y, big * mix(0.92, 1.12, r[2]), wave(x + 0.05) - wave(x - 0.05), dir, coats[wrapIndex(Math.floor(coatRoll * 6) + row + (r[3] < 0.35 ? 1 : r[3] < 0.5 ? 2 : 0), coats.length)], 0.97, r, r[4] < 0.45 ? 0.75 : 0.1);
      }

      // Rows of dots, as counted by somebody long ago
      const mark = 0.86;
      for (let i = Math.floor(-halfX / mark) - 1; i * mark < halfX + mark; i++) {
        const r = rolls(place(7, row, i), 5);
        if (r[0] > 0.55) continue;
        const [x, y] = [(i + r[1]) * mark, base + 0.045 + r[2] * 0.02];
        const count = 4 + Math.floor(r[3] * 5);
        for (let n = 0; n < count; n++) if (0.011 > thin * 1.2) pen.disc(x + n * 0.032, y + Math.sin(n * 0.7 + r[4] * 6) * 0.006, 0.011, r[4] < 0.6 ? rust : black);
      }
    }
    ctx.restore();

    // ── Rock: grain, sprayed edges, bulges and torchlight. Works on raw pixels. ──
    const image = ctx.getImageData(0, 0, options.width, options.height);
    const { data } = image;
    const [w, h] = [options.width, options.height];
    const source = new Uint8ClampedArray(data);
    const [mx, my] = [w / 2, h / 2];
    const cell = 5;
    const cols = Math.ceil(w / cell) + 2;
    const lines = Math.ceil(h / cell) + 2;
    // The cells are laid from the middle, so a larger canvas has the same middle
    const [ox, oy] = [(((mx % cell) + cell) % cell) - cell, (((my % cell) + cell) % cell) - cell];
    const rock = short / granularity ** 0.45;
    const bulge = (x: number, y: number) => {
      const [u, v] = [(x * 0.89 - y * 0.46) / rock, (x * 0.46 + y * 0.89) / rock];
      const folds = noise(u * 1.3 + noise(u * 1.1, v * 1.1 + 9) * 0.5, v * 2.1);
      const ridge = 1 - Math.sqrt(noise(u * 0.9 + 31, v * 1.6 + folds * 0.25) ** 2 + 0.006);
      return 0.15 * folds + 0.075 * ridge * ridge + 0.016 * noise(u * 4.1 + 20, v * 5.2) + 0.0045 * noise(u * 11, v * 14 + 40) + 0.0016 * noise(u * 30, v * 34 + 70);
    };
    const [tx, ty] = rolls(place(8), 2).map((v, i) => (v - 0.5) * (i ? height * 0.35 : width * 0.45));
    const reach = Math.hypot(width, height) * 0.5;
    const light = new Float32Array(cols * lines);
    const heights = new Float32Array((cols + 1) * (lines + 1));
    for (let j = 0; j <= lines; j++) for (let i = 0; i <= cols; i++) heights[j * (cols + 1) + i] = bulge(ox + i * cell - mx, oy + j * cell - my) * rock;
    for (let j = 0; j < lines; j++) {
      for (let i = 0; i < cols; i++) {
        const at = j * (cols + 1) + i;
        const [gx, gy] = [(heights[at + 1] - heights[at]) / cell, (heights[at + cols + 1] - heights[at]) / cell];
        const [px, py] = [tx - (ox + i * cell - mx), ty - (oy + j * cell - my)];
        const far = Math.hypot(px, py);
        // The torch hangs in front of the wall, a little above the middle of its pool of light
        const [lx, ly, lz] = [px, py - short * 0.22, short * 0.5];
        const facing = (-gx * lx - gy * ly + lz) / (Math.hypot(lx, ly, lz) * Math.hypot(gx, gy, 1));
        const pool = 1 - Math.min(1, far / reach) ** 1.5;
        light[j * cols + i] = mix(0.95 + (facing - 0.85) * 0.35, 0.24 + 0.58 * facing + 0.42 * pool, torchlight);
      }
    }
    const tile = 256;
    const dust = forkRand(rand);
    const grains = Float32Array.from({ length: tile * tile }, () => dust() + dust() - 1);
    const spray = Math.max(0.6, Math.min(5, 0.0062 * unit));
    const [wr, wg, wb] = hexToRgb(wall);
    const [sr, sg, sb] = hexToRgb(lerpColor(ink, single ? ink : red, 0.14));
    const [gr, gg, gb] = hexToRgb(lerpColor(pale, gold, single ? 0 : 0.25));
    const anchorX = Math.floor(mx);
    const anchorY = Math.floor(my);
    for (let y = 0; y < h; y++) {
      const fy = (y - oy) / cell;
      const j = Math.floor(fy);
      const v = fy - j;
      const ry = ((y - anchorY) & 255) * tile;
      const ry2 = (((y - anchorY) >> 1) & 255) * tile;
      for (let x = 0; x < w; x++) {
        const fx = (x - ox) / cell;
        const i = Math.floor(fx);
        const u = fx - i;
        const at = j * cols + i;
        const lit = (light[at] * (1 - u) + light[at + 1] * u) * (1 - v) + (light[at + cols] * (1 - u) + light[at + cols + 1] * u) * v;
        const cx = (x - anchorX) & 255;
        const g1 = grains[ry + cx];
        const g2 = grains[ry + ((cx + 101) & 255)];
        const coarse = grains[ry2 + (((x - anchorX) >> 1) & 255)];
        const sx = Math.min(w - 1, Math.max(0, Math.round(x + g1 * Math.abs(g1) * spray)));
        const sy = Math.min(h - 1, Math.max(0, Math.round(y + g2 * Math.abs(g2) * spray)));
        const from = (sy * w + sx) * 4;
        // Pits in the rock stay bare
        const bare = coarse > 0.2 ? Math.min(0.45, (coarse - 0.2) * 0.5) : 0;
        const shade = lit + coarse * 0.045 + g2 * 0.025;
        const to = (y * w + x) * 4;
        const dim = Math.max(0, Math.min(0.66, 1 - shade));
        const glow = Math.max(0, Math.min(0.5, (shade - 1) * 0.9));
        const r = source[from] + (wr - source[from]) * bare;
        const g = source[from + 1] + (wg - source[from + 1]) * bare;
        const b = source[from + 2] + (wb - source[from + 2]) * bare;
        data[to] = r + (sr - r) * dim + (gr - r) * glow;
        data[to + 1] = g + (sg - g) * dim + (gg - g) * glow;
        data[to + 2] = b + (sb - b) * dim + (gb - b) * glow;
      }
    }
    ctx.putImageData(image, 0, 0);

    // ── Cracks ──
    const crackCell = 0.8 * short / granularity ** 0.45;
    const cracks = Math.ceil((Math.max(width, height) * oversample) / 2 / crackCell) + 1;
    for (let j = -cracks; j <= cracks; j++) {
      for (let i = -cracks; i <= cracks; i++) {
        const random = place(9, i, j);
        const r = rolls(random, 30);
        if (r[0] > 0.5) continue;
        let [x, y] = [(i + r[1]) * crackCell, (j + r[2]) * crackCell];
        if (Math.abs(x) > (width * oversample) / 2 + crackCell || Math.abs(y) > (height * oversample) / 2 + crackCell) continue;
        let angle = r[3] * TAU;
        const points: Pt[] = [[x, y, 1]];
        for (let n = 0; n < 11; n++) {
          angle += (r[4 + n] - 0.5) * 1.3;
          const long = crackCell * mix(0.03, 0.09, r[16 + n]);
          x += Math.cos(angle) * long;
          y += Math.sin(angle) * long * 0.8;
          points.push([x, y, 1]);
        }
        const widths = points.map((_, n) => Math.max(1, short * 0.0052 * Math.sin(((n + 0.6) / 12) * Math.PI)));
        const deep = ribbon(points, widths, 1);
        ctx.fillStyle = withAlpha(pale, 0.22);
        ctx.beginPath();
        trace(ctx, deep.map(([a, b]): Pt => [a + short * 0.0022, b + short * 0.0026, 1]));
        ctx.fill();
        ctx.fillStyle = withAlpha(ink, 0.72);
        ctx.beginPath();
        trace(ctx, deep.map(([a, b]): Pt => [a, b, 1]));
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
