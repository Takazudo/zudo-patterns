import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'scrollWidth', label: 'Scroll Width', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'frames', label: 'Frames in Each Scroll', min: 2, max: 5, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'borders', label: 'Border Width', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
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

interface Look { pale: string; ink: string; red: string; blue: string; green: string; gold: string; earth: string; stripes: string }

/** Moves a colour away from the ground it lies on until it can be told apart. */
function on(color: string, ground: string, look: Look, least = 1.4) {
  const aim = contrastRatio(ground, look.pale) > contrastRatio(ground, look.ink) ? look.pale : look.ink;
  let out = color;
  for (let i = 1; i <= 7 && contrastRatio(out, ground) < least; i++) out = lerpColor(color, aim, i * 0.12);
  return out;
}

// ── People: seen from the side, looking along x, with one large eye. One unit high, feet on y = 0. ──

interface Who { skin: string; cloth: string; trim: string; hair: string; woman: boolean; hat?: string }
interface Pose { sit?: boolean; ride?: boolean; hands?: readonly [Pt, Pt]; sing?: boolean; hold?: (p: Pen) => void }

function drawEye(p: Pen, x: number, y: number, size: number, look: Look) {
  p.form([[x - size, y + size * 0.1, 1], [x - size * 0.1, y - size * 0.52], [x + size, y - size * 0.1, 1], [x + size * 0.1, y + size * 0.46]], look.pale, look.ink);
  p.disc(x + size * 0.08, y - size * 0.03, size * 0.4, look.ink);
}

function drawArm(p: Pen, from: Pt, hand: Pt, who: Who) {
  const [dx, dy] = [hand[0] - from[0], hand[1] - from[1]];
  const long = Math.hypot(dx, dy) || 1;
  const slack = Math.sqrt(Math.max(0, 0.36 ** 2 - long ** 2)) * 0.5;
  const elbow: Pt = [from[0] + dx * 0.5 - (dy / long) * slack, from[1] + dy * 0.5 + (dx / long) * slack];
  p.form(ribbon([from, elbow, hand], [0.085, 0.07, 0.05], 4), who.skin);
  p.form(ribbon([from, [mix(from[0], elbow[0], 0.5), mix(from[1], elbow[1], 0.5)]], [0.1, 0.095], 3), who.trim);
  p.disc(hand[0], hand[1], 0.04, who.skin, p.edge);
}

function drawHead(p: Pen, who: Who, look: Look, sing = false) {
  if (who.woman) {
    p.form([[0.09, -0.99], [-0.05, -1.05], [-0.18, -0.97], [-0.2, -0.82], [-0.12, -0.72], [0.0, -0.76]], who.hair);
    p.form([[-0.24, -0.9], [-0.14, -0.88], [-0.13, -0.78], [-0.22, -0.74], [-0.3, -0.81]], who.hair);
    p.disc(-0.22, -0.9, 0.04, look.gold, p.edge);
  }
  p.form([[-0.06, -0.68, 1], [-0.12, -0.82], [-0.1, -0.96], [0.0, -1.01], [0.09, -0.97], [0.115, -0.895], [0.2, -0.835, 1], [0.125, -0.8], [0.13, sing ? -0.735 : -0.76], [0.09, sing ? -0.7 : -0.72], [0.045, -0.7], [0.05, -0.66, 1]], who.skin);
  if (who.woman) p.form([[0.1, -0.98], [0.0, -1.05], [-0.14, -1.0], [-0.17, -0.84], [-0.09, -0.8], [-0.07, -0.9], [0.0, -0.96]], who.hair);
  else {
    p.form([[-0.1, -0.79, 1], [-0.17, -0.86], [-0.13, -0.98], [-0.05, -0.93]], who.hair);
    p.form([[0.13, -0.93], [0.1, -1.05], [-0.02, -1.12], [-0.17, -1.05], [-0.18, -0.93], [-0.02, -0.96]], who.hat ?? who.trim);
    p.line([[0.1, -0.97], [-0.02, -1.0], [-0.16, -0.97]], lerpColor(who.hat ?? who.trim, look.ink, 0.35), 0.02);
    p.line([[0.05, -1.05], [-0.04, -1.03], [-0.14, -1.05]], lerpColor(who.hat ?? who.trim, look.ink, 0.35), 0.02);
  }
  drawEye(p, 0.055, -0.865, 0.068, look);
  p.line([[-0.02, -0.92], [0.05, -0.945], [0.115, -0.925]], look.ink, 0.018);
  if (sing) p.form([[0.09, -0.765], [0.14, -0.775], [0.135, -0.735], [0.09, -0.735]], look.red);
  else p.line([[0.075, -0.752], [0.1, -0.748], [0.125, -0.762]], look.red, 0.022);
  if (who.woman) p.disc(-0.055, -0.79, 0.022, look.gold);
}

function drawFolk(p0: Pen, x: number, y: number, size: number, who: Who, look: Look, pose: Pose = {}, way: 1 | -1 = 1) {
  p0.in(x, y, size * way, size, 0, (p) => {
    const down = pose.sit || pose.ride ? 0.34 : 0;
    const dim = lerpColor(who.cloth, look.ink, 0.28);
    if (p.fine > 0.055) {
      p.fill(down ? [[-0.3, 0, 1], [-0.12, -0.36], [0.12, -0.36], [0.3, 0, 1]] : [[-0.2, 0, 1], [-0.12, -0.7], [0.12, -0.7], [0.2, 0, 1]], who.cloth);
      p.disc(0.01, -0.84 + down, 0.13, who.skin);
      p.fill([[0.1, -0.98 + down], [-0.04, -1.04 + down], [-0.2, -0.94 + down], [-0.2, -0.78 + down], [-0.08, -0.84 + down]], who.woman ? who.hair : (who.hat ?? who.trim));
      return;
    }
    const [front, back]: readonly [Pt, Pt] = pose.hands ?? [[0.21, -0.44], [-0.21, -0.42]];
    if (pose.sit) {
      p.form([[-0.32, 0.01], [-0.3, -0.12], [-0.12, -0.24], [0.12, -0.24], [0.32, -0.12], [0.35, 0.01], [0, 0.03]], who.cloth);
      p.line([[-0.24, -0.04], [0.04, -0.09], [0.3, -0.02]], dim, 0.025);
      p.form([[0.22, -0.05], [0.34, -0.06], [0.42, 0.01], [0.24, 0.02]], who.skin);
    } else if (pose.ride) {
      p.form(ribbon([[-0.02, -0.18], [0.14, -0.08], [0.12, 0.12]], [0.24, 0.18, 0.13], 5), who.cloth);
      p.form([[0.07, 0.11, 1], [0.17, 0.12], [0.25, 0.19], [0.07, 0.2, 1]], who.skin);
    } else if (who.woman) {
      for (const s of [-0.08, 0.1]) p.form([[s - 0.05, -0.04, 1], [s + 0.05, -0.05], [s + 0.12, 0.01], [s - 0.05, 0.01, 1]], who.skin);
      p.form([[-0.11, -0.56], [0.11, -0.56], [0.19, -0.3], [0.25, -0.04, 1], [0, -0.01], [-0.25, -0.04, 1], [-0.19, -0.3]], who.cloth);
      p.line([[-0.24, -0.08], [0, -0.055], [0.24, -0.08]], who.trim, 0.045);
      for (const s of [-0.09, 0.02, 0.12]) p.line([[s * 0.5, -0.5], [s, -0.14]], dim, 0.018);
    } else {
      for (const [s, step] of [[-0.09, -0.05], [0.08, 0.05]] as const) {
        p.form(ribbon([[s, -0.4], [s + step, -0.04]], [0.12, 0.08], 4), who.skin);
        p.form([[s + step - 0.05, -0.04, 1], [s + step + 0.04, -0.05], [s + step + 0.12, 0.01], [s + step - 0.05, 0.01, 1]], who.skin);
      }
      p.form([[-0.12, -0.54], [0.12, -0.54], [0.2, -0.26], [0.16, -0.18, 1], [0.02, -0.26], [-0.17, -0.16, 1], [-0.19, -0.3]], who.cloth);
      p.line([[-0.02, -0.5], [0.02, -0.28]], dim, 0.02);
      p.line([[0.07, -0.48], [0.13, -0.24]], dim, 0.02);
    }
    p.in(0, down, 1, 1, 0, (q) => {
      drawArm(q, [-0.09, -0.66], back, who);
      q.form([[-0.13, -0.7], [0.11, -0.7], [0.12, -0.54], [0.12, -0.5, 1], [-0.12, -0.5, 1], [-0.13, -0.56]], who.trim);
      if (who.woman) q.form([[-0.05, -0.72, 1], [0.09, -0.71, 1], [-0.02, -0.56], [-0.17, -0.44], [-0.27, -0.24, 1], [-0.33, -0.32], [-0.2, -0.56]], who.cloth);
      else q.line([[0.09, -0.7], [-0.02, -0.6], [-0.12, -0.52]], who.cloth, 0.05);
      drawHead(q, who, look, pose.sing);
      if (q.fine < 0.03) q.dots([[-0.05, -0.68], [0.02, -0.645], [0.07, -0.68]], look.gold, 0.028, 0.036);
      pose.hold?.(q);
      drawArm(q, [0.08, -0.66], front, who);
    });
  });
}

// ── Animals and things; each stands on y = 0 and looks along x ──


function drawTigerHead(p: Pen, x: number, y: number, size: number, look: Look, asleep = false) {
  p.in(x, y, size, size, 0, (q) => {
    for (const s of [-1, 1]) {
      q.form([[s * 0.82, -0.98], [s * 0.96, -0.6], [s * 0.6, -0.5], [s * 0.42, -0.86]], look.gold);
      q.disc(s * 0.7, -0.74, 0.13, look.red);
    }
    q.form([[0, -0.94], [0.62, -0.78], [0.98, -0.1], [0.74, 0.5], [0.34, 0.86], [-0.34, 0.86], [-0.74, 0.5], [-0.98, -0.1], [-0.62, -0.78]], look.gold);
    for (const s of [-1, 1]) {
      q.form([[s * 0.04, 0.3], [s * 0.42, 0.28], [s * 0.56, 0.56], [s * 0.26, 0.8], [s * 0.02, 0.66]], look.pale);
      for (const [dy, long] of [[-0.02, 0.36], [0.24, 0.32]] as const) q.fill([[s * 0.95, dy - 0.05], [s * (0.95 - long), dy + 0.05, 1], [s * 0.9, dy + 0.1]], look.stripes);
      q.fill([[s * 0.16, -0.92], [s * 0.2, -0.62, 1], [s * 0.34, -0.88]], look.stripes);
      if (asleep) q.line([[s * 0.62, -0.12], [s * 0.4, 0.02], [s * 0.18, -0.08]], look.stripes, 0.09);
      else {
        q.form([[s * 0.68, -0.2, 1], [s * 0.42, -0.44], [s * 0.12, -0.06, 1], [s * 0.42, 0.08]], look.pale, look.stripes);
        q.disc(s * 0.38, -0.17, 0.15, look.stripes);
      }
      if (q.fine < 0.1) for (const dy of [0.44, 0.58]) q.line([[s * 0.44, dy], [s * 1.12, dy - 0.12 + (dy - 0.5) * 1.6]], look.stripes, 0.035);
    }
    q.fill([[0, -0.94], [0.07, -0.74], [0, -0.5, 1], [-0.07, -0.74]], look.stripes);
    q.fill([[-0.17, 0.18], [0.17, 0.18], [0, 0.4, 1]], look.stripes);
    q.line([[-0.24, 0.54], [0, 0.44, 1], [0.24, 0.54]], look.stripes, 0.06);
  });
}

function drawTiger(p0: Pen, x: number, y: number, size: number, pose: 'walk' | 'sit' | 'sleep', look: Look, way: 1 | -1 = 1) {
  p0.in(x, y, size * way, size, 0, (p) => {
    const dim = lerpColor(look.gold, look.stripes, 0.2);
    const mark = (points: readonly Pt[]) => p.fine < 0.05 && p.fill(points, look.stripes);
    if (pose === 'walk') {
      p.form(ribbon([[-0.42, -0.44], [-0.64, -0.5], [-0.7, -0.76], [-0.56, -0.88]], [0.09, 0.08, 0.07, 0.08], 5), look.gold);
      for (const [a, b] of [[-0.68, -0.6], [-0.7, -0.74]] as const) mark([[a - 0.04, b], [a + 0.04, b - 0.02], [a + 0.04, b + 0.04], [a - 0.04, b + 0.05]]);
      for (const [lx, step, tone] of [[-0.22, 0.1, dim], [0.3, -0.12, dim], [-0.36, -0.06, look.gold], [0.2, 0.12, look.gold]] as const) {
        p.form(ribbon([[lx, -0.36], [lx + step * 0.3, -0.18], [lx + step, -0.05]], [0.2, 0.13, 0.11], 5), tone);
        p.form([[lx + step - 0.07, -0.06], [lx + step + 0.08, -0.06], [lx + step + 0.11, 0.01], [lx + step - 0.07, 0.01]], tone);
      }
      p.form([[-0.44, -0.48], [-0.14, -0.55], [0.2, -0.6], [0.42, -0.56], [0.42, -0.34], [0.2, -0.27], [-0.1, -0.29], [-0.32, -0.24], [-0.47, -0.34]], look.gold);
      p.fill([[-0.1, -0.31], [0.12, -0.37], [0.32, -0.32], [0.18, -0.28]], look.pale);
      for (const [i, sx] of [-0.36, -0.24, -0.12, 0.0, 0.12, 0.23].entries()) mark([[sx - 0.02, -0.55 - i * 0.008], [sx + 0.06, -0.45, 1], [sx + 0.03, -0.3 - (i % 2) * 0.06, 1], [sx - 0.01, -0.43]]);
      drawTigerHead(p, 0.46, -0.62, 0.23, look);
    } else if (pose === 'sit') {
      p.form(ribbon([[-0.24, -0.06], [-0.44, -0.04], [-0.54, -0.2], [-0.44, -0.32]], [0.09, 0.08, 0.07, 0.08], 5), look.gold);
      p.form([[0.06, -0.7], [0.2, -0.56], [0.2, -0.3], [0.14, -0.02, 1], [-0.32, 0.01], [-0.38, -0.2], [-0.24, -0.46], [-0.1, -0.66]], look.gold);
      p.fill([[0.12, -0.6], [0.19, -0.4], [0.13, -0.2], [0.04, -0.4]], look.pale);
      for (const lx of [0.02, 0.15]) {
        p.form(ribbon([[lx, -0.4], [lx + 0.01, -0.05]], [0.13, 0.1], 4), look.gold);
        p.form([[lx - 0.05, -0.05], [lx + 0.08, -0.05], [lx + 0.11, 0.01], [lx - 0.05, 0.01]], look.gold);
      }
      p.form([[-0.34, -0.2], [-0.14, -0.26], [-0.04, -0.1], [-0.02, 0.01, 1], [-0.32, 0.01]], look.gold);
      for (const [sx, sy] of [[-0.2, -0.5], [-0.27, -0.38], [-0.12, -0.6]] as const) mark([[sx - 0.02, sy], [sx + 0.12, sy + 0.03, 1], [sx - 0.04, sy + 0.05]]);
      drawTigerHead(p, 0.1, -0.76, 0.24, look);
    } else {
      p.form([[-0.5, -0.02], [-0.52, -0.2], [-0.3, -0.36], [0.0, -0.36], [0.24, -0.26], [0.5, -0.1], [0.5, 0.01], [0, 0.03]], look.gold);
      p.form(ribbon([[-0.46, -0.05], [-0.2, -0.02], [0.08, -0.04]], [0.1, 0.09, 0.08], 5), look.gold);
      for (const sx of [-0.4, -0.28, -0.16, -0.04]) mark([[sx - 0.02, -0.34], [sx + 0.05, -0.22, 1], [sx + 0.03, -0.1, 1], [sx - 0.02, -0.22]]);
      drawTigerHead(p, 0.3, -0.2, 0.21, look, true);
    }
  });
}

/** A horse with a saddle cloth, an ox or a goat. */
function drawHoofed(p0: Pen, x: number, y: number, size: number, kind: 'horse' | 'ox' | 'goat', fur: string, look: Look, way: 1 | -1 = 1) {
  p0.in(x, y, size * way, size, 0, (p) => {
    const dim = lerpColor(fur, look.ink, 0.25);
    const [horse, ox] = [kind === 'horse', kind === 'ox'];
    p.form(horse ? ribbon([[-0.44, -0.6], [-0.6, -0.5], [-0.6, -0.24]], [0.08, 0.14, 0.05], 5) : ribbon([[-0.44, -0.6], [-0.54, -0.44], [-0.52, -0.26]], [0.04, 0.03, 0.06], 5), horse ? look.ink : dim);
    for (const [lx, step, tone] of [[-0.22, 0.08, dim], [0.28, -0.08, dim], [-0.36, -0.03, fur], [0.2, 0.1, fur]] as const) {
      p.form(ribbon([[lx, -0.42], [lx + step * 0.2, -0.22], [lx + step, -0.02]], [0.17, 0.08, 0.07], 5), tone);
      p.form([[lx + step - 0.045, -0.06, 1], [lx + step + 0.04, -0.06, 1], [lx + step + 0.07, 0.01, 1], [lx + step - 0.05, 0.01, 1]], look.ink);
    }
    p.form([[-0.44, -0.6], [-0.2, -0.64], [0.04, -0.62], [0.24, ox ? -0.78 : -0.66], [0.38, -0.56], [0.34, -0.38], [0.06, -0.32], [-0.28, -0.32], [-0.46, -0.42]], fur);
    if (horse) {
      p.form([[0.16, -0.62], [0.34, -0.96], [0.5, -1.02], [0.52, -0.8], [0.42, -0.5], [0.3, -0.44]], fur);
      p.form([[0.16, -0.62], [0.24, -0.86], [0.42, -1.08], [0.44, -0.98], [0.34, -0.8], [0.28, -0.6]], look.ink);
      p.form([[0.4, -1.0], [0.5, -1.06], [0.64, -0.94], [0.8, -0.78], [0.76, -0.68], [0.6, -0.74], [0.46, -0.82]], fur);
      p.form([[0.42, -1.02], [0.44, -1.16, 1], [0.51, -1.04]], fur);
      drawEye(p, 0.57, -0.91, 0.06, look);
      p.line([[0.66, -0.94], [0.62, -0.75]], look.red, 0.03);
      p.line([[0.64, -0.8], [0.44, -0.66], [0.2, -0.66]], look.red, 0.025);
      p.form([[-0.24, -0.66, 1], [0.12, -0.65, 1], [0.14, -0.38, 1], [-0.26, -0.38, 1]], look.red);
      p.line([[-0.24, -0.42], [0.12, -0.42]], look.gold, 0.035);
      p.dots([[-0.2, -0.52], [0.1, -0.52]], look.gold, 0.05, 0.09);
    } else {
      const k = ox ? 1 : 0.86;
      if (ox) for (const s of [0, 0.1]) p.form(ribbon([[0.5 + s, -0.78], [0.5 + s * 1.6, -0.94], [0.6 + s, -1.04]], [0.07, 0.05, 0.015], 5), look.pale);
      else p.form(ribbon([[0.46, -0.78], [0.36, -0.92], [0.24, -0.9]], [0.07, 0.05, 0.015], 5), look.earth);
      p.form([[0.26, -0.68], [0.44, -0.84 * k - 0.02], [0.6, -0.78], [0.74, -0.56], [0.68, -0.46], [0.54, -0.52], [0.36, -0.44]], fur);
      p.form([[0.4, -0.76], [0.28, -0.8], [0.24, -0.7], [0.36, -0.68]], dim);
      drawEye(p, 0.53, -0.69, 0.055, look);
      if (!ox) p.form([[0.62, -0.5, 1], [0.66, -0.34, 1], [0.7, -0.5, 1]], look.pale);
      if (ox) p.line([[0.32, -0.8], [0.4, -0.62], [0.34, -0.42]], look.red, 0.045);
    }
  });
}

function drawFish(p0: Pen, x: number, y: number, size: number, color: string, look: Look, way: 1 | -1 = 1, turn = 0, crown = false) {
  p0.in(x, y, size * way, size, turn, (p) => {
    const other = on(look.gold, color, look, 1.3);
    p.form([[-0.34, 0, 1], [-0.52, -0.1], [-0.72, -0.28, 1], [-0.62, 0], [-0.72, 0.28, 1], [-0.52, 0.1]], other);
    p.form([[0.16, -0.24, 1], [-0.02, -0.4], [-0.22, -0.36, 1], [-0.24, -0.12, 1]], other);
    p.form([[0.56, 0.02], [0.4, -0.18], [0.1, -0.27], [-0.2, -0.17], [-0.42, 0], [-0.2, 0.17], [0.1, 0.27], [0.4, 0.2]], color);
    if (p.fine < 0.04) for (const [sx, tall] of [[0.08, 0.2], [-0.05, 0.17], [-0.17, 0.13], [-0.28, 0.07]] as const) p.line([[sx, -tall], [sx + 0.07, 0], [sx, tall]], lerpColor(color, look.ink, 0.45), 0.028);
    p.line([[0.2, -0.23], [0.13, 0], [0.2, 0.24]], other, 0.05);
    drawEye(p, 0.36, -0.05, 0.09, look);
    p.line([[0.53, 0.08], [0.42, 0.1]], look.ink, 0.025);
    if (crown) p.form([[0.1, -0.26, 1], [0.04, -0.5, 1], [0.14, -0.4, 1], [0.2, -0.56, 1], [0.27, -0.4, 1], [0.38, -0.48, 1], [0.34, -0.22, 1]], look.gold);
  });
}

function drawBird(p0: Pen, x: number, y: number, size: number, color: string, flies: boolean, look: Look, way: 1 | -1 = 1, twig = false) {
  p0.in(x, y, size * way, size, 0, (p) => {
    const wing = lerpColor(color, look.ink, 0.35);
    if (flies) p.form([[0.0, -0.42], [-0.14, -0.8], [-0.44, -1.0, 1], [-0.34, -0.6], [-0.24, -0.36]], wing);
    else for (const lx of [-0.02, 0.08]) p.line([[lx, -0.2], [lx + 0.02, 0]], look.ink, 0.04);
    p.form([[-0.3, -0.34], [-0.62, -0.32], [-0.84, -0.2, 1], [-0.76, -0.1, 1], [-0.44, -0.16], [-0.2, -0.2]], wing);
    p.form([[0.3, -0.74], [0.42, -0.6], [0.34, -0.36], [0.1, -0.16], [-0.18, -0.18], [-0.36, -0.32], [-0.1, -0.46], [0.08, -0.56], [0.16, -0.7]], color);
    p.form([[0.4, -0.66, 1], [0.58, -0.58, 1], [0.4, -0.52, 1]], look.gold);
    if (flies) p.form([[0.08, -0.46], [0.06, -0.86], [-0.2, -1.16, 1], [-0.22, -0.76], [-0.2, -0.4]], wing);
    else p.form([[0.08, -0.44], [0.06, -0.26], [-0.3, -0.24, 1], [-0.12, -0.42]], wing);
    drawEye(p, 0.28, -0.6, 0.075, look);
    if (twig) {
      p.line([[0.56, -0.66], [0.6, -0.46]], look.green, 0.035);
      p.fill([[0.6, -0.5, 1], [0.72, -0.5], [0.7, -0.36, 1]], look.green);
    }
  });
}

/** A crown of leaves in rows on a branching trunk; one unit high. */
function drawTree(p0: Pen, x: number, y: number, size: number, look: Look, fruit = '', wide = 1) {
  p0.in(x, y, size * wide, size, 0, (p) => {
    const light = lerpColor(look.green, look.pale, 0.42);
    for (const s of [-1, 1]) p.form(ribbon([[0, -0.3], [s * 0.1, -0.42], [s * 0.24, -0.6]], [0.09, 0.07, 0.04], 4), look.earth);
    p.form([[-0.09, 0.01, 1], [-0.05, -0.2], [-0.05, -0.6, 1], [0.05, -0.6, 1], [0.05, -0.2], [0.09, 0.01, 1]], look.earth);
    p.form([[0, -1.0], [0.24, -0.95], [0.38, -0.78], [0.42, -0.58], [0.28, -0.44], [0.1, -0.5], [-0.1, -0.5], [-0.28, -0.44], [-0.42, -0.58], [-0.38, -0.78], [-0.24, -0.95]], look.green);
    if (p.fine > 0.035) return;
    p.ctx.fillStyle = light;
    p.ctx.beginPath();
    for (const [row, n] of [[-0.9, 3], [-0.78, 5], [-0.66, 6], [-0.55, 5]] as const) {
      for (let i = 0; i < n; i++) {
        const lx = ((i + 0.5) / n - 0.5) * (row < -0.85 ? 0.42 : 0.72);
        if (row > -0.6 && Math.abs(lx) < 0.12) continue;
        trace(p.ctx, [[lx, row - 0.052, 1], [lx + 0.034, row], [lx, row + 0.045, 1], [lx - 0.034, row]]);
      }
    }
    p.ctx.fill();
    if (fruit) for (const [fx, fy] of [[-0.24, -0.72], [0.06, -0.84], [0.26, -0.7], [-0.08, -0.62], [0.16, -0.58], [-0.3, -0.54]] as const) p.disc(fx, fy, 0.05, fruit, p.edge);
  });
}

function drawPalm(p0: Pen, x: number, y: number, size: number, look: Look, way: 1 | -1 = 1) {
  p0.in(x, y, size * way, size, 0, (p) => {
    p.form(ribbon([[0, 0], [0.03, -0.35], [0.12, -0.74]], [0.1, 0.07, 0.055], 5), look.earth);
    for (const [ex, ey] of [[0.5, -0.62], [0.44, -0.86], [0.2, -1.04], [-0.12, -0.96], [-0.28, -0.74], [-0.2, -0.54]] as const) p.form(ribbon([[0.12, -0.76], [mix(0.12, ex, 0.55), mix(-0.8, ey, 0.55) - 0.07], [ex, ey]], [0.05, 0.12, 0.012], 5), look.green);
    for (const s of [-1, 1]) p.disc(0.12 + s * 0.05, -0.71, 0.045, look.gold, p.edge);
  });
}

function drawHut(p0: Pen, x: number, y: number, size: number, look: Look) {
  p0.in(x, y, size, size, 0, (p) => {
    const wall = lerpColor(look.earth, look.pale, 0.55);
    p.form([[-0.36, 0.01, 1], [-0.34, -0.5, 1], [0.34, -0.5, 1], [0.36, 0.01, 1]], wall);
    p.form([[-0.11, 0.01, 1], [-0.11, -0.28], [0, -0.38], [0.11, -0.28], [0.11, 0.01, 1]], look.ink);
    if (p.fine < 0.03) for (const s of [-1, 1]) for (const [dx, dy] of [[0.23, -0.12], [0.23, -0.3], [0.19, -0.21], [0.27, -0.21]] as const) p.disc(s * dx, dy, 0.02, look.red);
    p.form([[-0.5, -0.42, 1], [-0.3, -0.7], [0, -0.92, 1], [0.3, -0.7], [0.5, -0.42, 1], [0, -0.52]], look.gold);
    for (const s of [-0.6, -0.3, 0, 0.3, 0.6]) p.line([[s * 0.16, -0.84 + Math.abs(s) * 0.05], [s * 0.6, -0.52 + Math.abs(s) * 0.02]], lerpColor(look.gold, look.ink, 0.4), 0.022);
  });
}

/** A river boat with a curled stem; the water line is y = 0. */
function drawBoat(p0: Pen, x: number, y: number, size: number, look: Look, way: 1 | -1 = 1) {
  p0.in(x, y, size * way, size, 0, (p) => {
    p.form([[-0.78, -0.34], [-0.62, -0.18], [0, -0.1], [0.56, -0.18], [0.78, -0.44], [0.9, -0.42], [0.72, -0.02], [0.4, 0.14], [-0.4, 0.14], [-0.7, -0.02]], look.red);
    p.line([[-0.7, -0.14], [0, -0.0], [0.7, -0.16]], look.gold, 0.045);
    p.dots([[-0.5, 0.06], [0, 0.08], [0.5, 0.06]], look.pale, 0.045, 0.12);
    drawEye(p, 0.68, -0.18, 0.07, look);
  });
}

function drawSun(p: Pen, x: number, y: number, r: number, look: Look, sky: string) {
  const color = on(look.gold, sky, look, 1.25);
  const rays = Array.from({ length: 24 }, (_, i): Pt => [x + Math.cos((i / 24) * TAU) * r * (i % 2 ? 1.12 : 1.55), y + Math.sin((i / 24) * TAU) * r * (i % 2 ? 1.12 : 1.55), 1]);
  p.form(rays, on(look.red, sky, look, 1.25));
  p.disc(x, y, r, color, p.edge);
  for (const s of [-1, 1]) drawEye(p, x + s * r * 0.36, y - r * 0.12, r * 0.24, look);
  p.line([[x - r * 0.28, y + r * 0.42], [x, y + r * 0.54], [x + r * 0.28, y + r * 0.42]], look.ink, r * 0.09);
}

function drawMoon(p: Pen, x: number, y: number, r: number, look: Look) {
  p.form([[x + r * 0.3, y - r, 1], [x - r * 0.7, y - r * 0.6], [x - r * 0.9, y + r * 0.2], [x - r * 0.2, y + r * 0.95], [x + r * 0.7, y + r * 0.7, 1], [x - r * 0.1, y + r * 0.2], [x - r * 0.1, y - r * 0.5]], look.pale);
}

function drawPot(p: Pen, x: number, y: number, size: number, color: string, look: Look) {
  p.form([[x - size * 0.3, y - size, 1], [x + size * 0.3, y - size, 1], [x + size * 0.2, y - size * 0.8], [x + size * 0.5, y - size * 0.4], [x + size * 0.28, y + size * 0.02], [x - size * 0.28, y + size * 0.02], [x - size * 0.5, y - size * 0.4], [x - size * 0.2, y - size * 0.8]], color);
  p.line([[x - size * 0.42, y - size * 0.44], [x, y - size * 0.36], [x + size * 0.42, y - size * 0.44]], look.pale, size * 0.09);
}

function drawLotus(p: Pen, x: number, y: number, size: number, look: Look) {
  for (const [dx, tall] of [[-0.62, 0.5], [0.62, 0.5], [-0.34, 0.8], [0.34, 0.8], [0, 0.96]] as const) p.form([[x, y, 1], [x + (dx - 0.2) * size, y - tall * size * 0.55], [x + dx * size, y - tall * size, 1], [x + (dx + 0.2) * size, y - tall * size * 0.55]], dx ? look.red : lerpColor(look.red, look.pale, 0.5));
}

// ── The stories: every frame is one unit high and reaches from -w to w ──

type Sky = 'red' | 'gold' | 'blue' | 'green' | 'pale' | 'night';
interface Scene { look: Look; w: number; sky: string; hero: Who; mate: Who; kin: Who[]; r: number[] }
type Frame = readonly [Sky, (p: Pen, s: Scene) => void];

const FULL = 1.1;

function land(p: Pen, s: Scene, top = -0.1, color = s.look.green) {
  const [w, tone] = [s.w * FULL, on(color, s.sky, s.look, 1.25)];
  p.form([[-w, top], [-w * 0.4, top - 0.025], [w * 0.2, top + 0.015], [w, top - 0.015], [w, 0.1, 1], [-w, 0.1, 1]], tone);
  if (p.fine > 0.02) return;
  p.ctx.strokeStyle = on(tone, tone, s.look, 1.5);
  p.ctx.lineWidth = Math.max(0.014, p.fine);
  p.ctx.beginPath();
  for (let i = 0; i < 11; i++) {
    const [x, y] = [(i / 10 - 0.5) * 2 * s.w * 0.95, top * (0.25 + 0.4 * (i % 2)) + 0.01];
    for (const lean of [-0.025, 0, 0.025]) {
      p.ctx.moveTo(x, y);
      p.ctx.lineTo(x + lean, y - 0.035);
    }
  }
  p.ctx.stroke();
}

function river(p: Pen, s: Scene, top: number) {
  const { look } = s;
  const w = s.w * FULL;
  const tone = on(look.blue, s.sky, look, 1.25);
  const crest = Array.from({ length: 17 }, (_, i): Pt => [-w + (i / 16) * 2 * w, top + (i % 2 ? 0.022 : -0.022)]);
  p.form([...crest, [w, 0.1, 1], [-w, 0.1, 1]], tone);
  p.ctx.strokeStyle = lerpColor(tone, look.pale, 0.5);
  p.ctx.lineWidth = Math.max(0.013, p.fine);
  p.ctx.beginPath();
  const rows = Math.max(1, Math.floor(-top / 0.11));
  for (let k = 0; k < rows; k++) {
    const y = top + 0.085 + k * 0.11;
    for (let i = 0; i < 9; i++) {
      const x = -s.w + ((i + (k % 2 ? 0.5 : 0)) / 9) * 2 * s.w;
      trace(p.ctx, [[x, y], [x + s.w * 0.055, y - 0.03], [x + s.w * 0.11, y]], false);
    }
  }
  p.ctx.stroke();
}

function starsOn(p: Pen, s: Scene) {
  for (let i = 0; i < 9; i++) p.disc((((i * 0.37 + s.r[0]) % 1) - 0.5) * 2 * s.w * 0.92, -0.95 + ((i * 0.23 + s.r[1]) % 1) * 0.42, 0.014, s.look.gold);
}

function falling(p: Pen, s: Scene, color: string, y = -0.85) {
  for (let i = 0; i < 5; i++) {
    const x = (i / 4 - 0.5) * 1.7 * s.w;
    const at = y + 0.16 * ((i * 0.6 + s.r[2]) % 1);
    p.form([[x, at - 0.04, 1], [x + 0.03, at], [x, at + 0.03], [x - 0.03, at]], color);
  }
}

function garland(p: Pen, s: Scene) {
  const { look, w } = s;
  for (let i = 0; i < 5; i++) {
    const [a, b] = [(i / 5 - 0.5) * 2 * w, ((i + 1) / 5 - 0.5) * 2 * w];
    p.line([[a, -1], [(a + b) / 2, -0.9], [b, -1]], on(look.green, s.sky, look), 0.028);
    for (const t of [0.25, 0.5, 0.75]) p.disc(mix(a, b, t), -1 + 0.4 * t * (1 - t), 0.024, on(look.gold, s.sky, look), p.edge);
  }
}

const flute = (look: Look) => (p: Pen) => p.tube([[0.13, -0.755], [0.5, -0.7]], look.earth, 0.035);
const FLUTE: readonly [Pt, Pt] = [[0.38, -0.7], [0.25, -0.72]];
const oar = (look: Look) => (p: Pen) => {
  p.tube([[0.06, -0.72], [0.42, 0.1]], look.earth, 0.035);
  p.form([[0.38, 0.02], [0.46, 0.02], [0.56, 0.24], [0.46, 0.28]], look.earth);
};

const TIGER_STORY: readonly Frame[] = [
  ['gold', (p, s) => {
    const { look, w } = s;
    drawSun(p, w * 0.12, -0.8, 0.09, look, s.sky);
    land(p, s);
    drawHut(p, -w * 0.62, -0.09, 0.62, look);
    drawHoofed(p, -w * 0.02, -0.05, 0.27, 'goat', look.pale, look, -1);
    drawPalm(p, w * 0.86, -0.08, 0.86, look, -1);
    drawFolk(p, w * 0.36, -0.04, 0.6, s.hero, look, { hands: [[0.24, -0.5], [-0.2, -0.44]], hold: (q) => q.tube([[0.12, -0.36], [0.36, -0.62]], look.earth, 0.035) });
  }],
  ['green', (p, s) => {
    const { look, w } = s;
    land(p, s, -0.1, look.earth);
    for (const [x, h] of [[-0.86, 0.94], [0.12, 0.98], [0.94, 0.9]] as const) drawTree(p, x * w, -0.07, h, look);
    drawTiger(p, w * 0.42, -0.05, 0.66, 'walk', look, -1);
    drawFolk(p, -w * 0.52, -0.03, 0.62, s.hero, look, { hands: [[0.26, -0.84], [0.16, -0.94]] });
  }],
  ['red', (p, s) => {
    const { look, w } = s;
    land(p, s);
    drawTree(p, -w * 0.78, -0.08, 0.92, look, look.gold);
    drawFolk(p, -w * 0.36, -0.05, 0.76, s.hero, look, { sit: true, hands: FLUTE, hold: flute(look) });
    drawTiger(p, w * 0.5, -0.05, 0.74, 'sit', look, -1);
    falling(p, s, on(look.pale, s.sky, look));
  }],
  ['pale', (p, s) => {
    const { look, w } = s;
    land(p, s);
    for (const x of [-0.84, 0.9]) drawTree(p, x * w, -0.09, 0.6, look, look.red);
    drawTiger(p, 0, -0.04, 0.88, 'walk', look);
    drawFolk(p, -w * 0.12, -0.45, 0.6, s.hero, look, { ride: true, hands: FLUTE, hold: flute(look) });
    drawBird(p, w * 0.42, -0.78, 0.2, look.blue, true, look, -1);
  }],
  ['night', (p, s) => {
    const { look, w } = s;
    starsOn(p, s);
    drawMoon(p, w * 0.7, -0.78, 0.11, look);
    land(p, s);
    drawHut(p, -w * 0.6, -0.09, 0.72, look);
    drawFolk(p, -w * 0.02, -0.04, 0.68, s.hero, look, { sit: true, hands: [[0.3, -0.48], [-0.2, -0.44]] });
    drawTiger(p, w * 0.52, -0.04, 0.68, 'sleep', look, -1);
  }],
];

const FLOOD_STORY: readonly Frame[] = [
  ['gold', (p, s) => {
    const { look, w } = s;
    drawSun(p, w * 0.66, -0.76, 0.1, look, s.sky);
    drawHut(p, -w * 0.12, -0.36, 0.42, look);
    drawPalm(p, w * 0.24, -0.34, 0.5, look);
    land(p, s, -0.34);
    for (const y of [-0.06, -0.14]) p.line([[-w, y], [0, y - 0.02], [w, y]], lerpColor(look.earth, look.ink, 0.2), 0.03);
    drawHoofed(p, w * 0.28, -0.06, 0.54, 'ox', look.pale, look);
    p.tube([[-w * 0.44, -0.3], [-w * 0.3, -0.1], [w * 0.4, -0.38]], look.earth, 0.03);
    drawFolk(p, -w * 0.62, -0.04, 0.62, s.mate, look, { hands: [[0.24, -0.44], [0.12, -0.5]] });
  }],
  ['night', (p, s) => {
    const { look, w } = s;
    river(p, s, -0.16);
    drawHut(p, w * 0.56, -0.12, 0.5, look);
    for (const [x, y, size] of [[-0.5, -0.82, 0.3], [0.42, -0.84, 0.34]] as const) {
      const cx = x * w;
      p.form([[cx - size, y + 0.04], [cx - size * 0.8, y - 0.1], [cx - size * 0.3, y - 0.16], [cx + size * 0.3, y - 0.15], [cx + size * 0.85, y - 0.08], [cx + size, y + 0.05], [cx + size * 0.4, y + 0.12], [cx - size * 0.4, y + 0.12]], lerpColor(look.blue, look.pale, 0.6));
      for (const e of [-1, 1]) drawEye(p, cx + e * size * 0.32, y - 0.02, size * 0.18, look);
      p.disc(cx, y + 0.07, size * 0.1, look.red, p.edge);
    }
    for (let i = 0; i < 11; i++) {
      const x = (i / 10 - 0.5) * 2 * w;
      const y = -0.62 + ((i * 0.41) % 1) * 0.2;
      p.line([[x, y], [x - 0.04, y + 0.13]], lerpColor(look.blue, look.pale, 0.65), 0.02);
    }
    for (const [x, who, way] of [[-0.6, s.hero, 1], [-0.12, s.mate, 1]] as const) drawFolk(p, x * w, -0.06, 0.52, who, look, { hands: [[0.2, -1.12], [0.04, -1.1]], hold: (q) => q.form([[-0.4, -1.1], [-0.1, -1.3], [0.3, -1.32], [0.56, -1.12, 1], [0.1, -1.14]], look.green) }, way);
  }],
  ['pale', (p, s) => {
    const { look, w } = s;
    drawHut(p, -w * 0.34, -0.02, 0.86, look);
    drawPalm(p, w * 0.86, -0.06, 0.8, look, -1);
    drawFolk(p, -w * 0.52, -0.66, 0.4, s.hero, look, { sit: true, hands: [[0.3, -0.84], [-0.2, -0.46]] });
    drawHoofed(p, -w * 0.14, -0.64, 0.24, 'goat', look.pale, look);
    drawBoat(p, w * 0.5, -0.38, 0.44, look, -1);
    drawFolk(p, w * 0.52, -0.4, 0.46, s.mate, look, { hands: [[0.24, -0.4], [0.14, -0.56]], hold: oar(look) }, -1);
    river(p, s, -0.34);
    drawFish(p, -w * 0.2, -0.12, 0.2, look.red, look);
    drawFish(p, w * 0.5, -0.13, 0.17, look.gold, look, -1);
  }],
  ['red', (p, s) => {
    const { look, w } = s;
    drawBoat(p, 0, -0.42, 0.68, look);
    drawFolk(p, -w * 0.56, -0.48, 0.5, s.mate, look, { hands: [[0.24, -0.4], [0.14, -0.56]], hold: oar(look) }, -1);
    drawFolk(p, -w * 0.12, -0.46, 0.48, s.hero, look, { sit: true, hands: [[0.3, -0.5], [0.2, -0.44]] });
    drawFolk(p, w * 0.42, -0.46, 0.38, s.kin[0], look, { sit: true }, -1);
    drawHoofed(p, w * 0.16, -0.5, 0.28, 'goat', look.pale, look);
    river(p, s, -0.36);
    drawFish(p, w * 0.05, -0.15, 0.42, look.gold, look);
    drawBird(p, w * 0.66, -0.76, 0.2, look.pale, true, look, -1, true);
  }],
  ['blue', (p, s) => {
    const { look, w } = s;
    for (const [k, c] of [look.red, look.gold, look.green].entries()) p.line([[-w * 0.92, -0.2], [-w * 0.6, -0.78 + k * 0.06], [0, -0.95 + k * 0.065], [w * 0.6, -0.78 + k * 0.06], [w * 0.92, -0.2]], c, 0.062);
    land(p, s, -0.18);
    drawHut(p, w * 0.02, -0.16, 0.5, look);
    drawFolk(p, -w * 0.56, -0.05, 0.6, s.hero, look, { hands: [[0.3, -0.8], [-0.3, -0.84]] });
    drawFolk(p, w * 0.58, -0.05, 0.6, s.mate, look, { hands: [[0.3, -0.8], [-0.3, -0.84]] }, -1);
    drawFolk(p, 0, -0.03, 0.4, s.kin[0], look, { hands: [[0.24, -0.9], [-0.26, -0.9]] });
  }],
];

const WEDDING_STORY: readonly Frame[] = [
  ['red', (p, s) => {
    const { look, w } = s;
    garland(p, s);
    land(p, s, -0.09, look.gold);
    drawFolk(p, -w * 0.62, -0.04, 0.72, s.kin[0], look, { hands: [[0.32, -0.62], [0.2, -0.68]], hold: (q) => q.form([[0.14, -0.78, 1], [0.5, -0.94, 1], [0.7, -1.08, 1], [0.66, -0.76, 1], [0.48, -0.84, 1], [0.16, -0.73, 1]], look.gold) });
    drawFolk(p, 0, -0.04, 0.72, s.kin[1], look, { hands: [[0.3, -0.5], [-0.3, -0.5]], hold: (q) => {
      q.form([[-0.24, -0.62, 1], [0.24, -0.62, 1], [0.27, -0.48], [0.24, -0.34, 1], [-0.24, -0.34, 1], [-0.27, -0.48]], look.blue);
      for (const x of [-0.16, 0, 0.16]) q.line([[x - 0.06, -0.6], [x + 0.06, -0.36]], look.pale, 0.02);
    } });
    drawFolk(p, w * 0.62, -0.04, 0.72, s.kin[2], look, { hands: [[0.3, -0.84], [0.1, -0.9]], hold: (q) => q.disc(0.2, -0.98, 0.09, look.gold, q.edge) }, -1);
  }],
  ['blue', (p, s) => {
    const { look, w } = s;
    land(p, s);
    drawHoofed(p, w * 0.08, -0.05, 0.72, 'horse', look.pale, look);
    drawFolk(p, w * 0.04, -0.5, 0.52, s.mate, look, { ride: true, hands: [[0.3, -0.56], [-0.18, -0.48]] });
    drawFolk(p, -w * 0.66, -0.04, 0.6, s.kin[0], look, { hands: [[0.2, -0.62], [0.1, -0.5]], hold: (q) => {
      q.tube([[0.16, -0.3], [0.36, -1.24]], look.earth, 0.03);
      q.form([[-0.08, -1.18, 1], [0.1, -1.44], [0.4, -1.52], [0.72, -1.36], [0.84, -1.08, 1], [0.38, -1.2]], look.red);
      q.dots([[-0.02, -1.2], [0.38, -1.24], [0.78, -1.12]], look.gold, 0.05, 0.09);
    } });
  }],
  ['gold', (p, s) => {
    const { look, w } = s;
    garland(p, s);
    land(p, s, -0.1, look.red);
    drawFolk(p, -w * 0.24, -0.05, 0.86, s.hero, look, { sit: true, hands: [[0.42, -0.5], [-0.24, -0.46]] });
    drawFolk(p, w * 0.5, -0.05, 0.8, s.kin[2], look, { sit: true, hands: [[0.4, -0.5], [0.2, -0.46]] }, -1);
    drawLotus(p, -w * 0.78, -0.08, 0.2, look);
    drawPot(p, w * 0.92, -0.04, 0.2, look.blue, look);
  }],
  ['green', (p, s) => {
    const { look, w } = s;
    land(p, s, -0.09, look.gold);
    for (const x of [-0.82, 0.82]) {
      p.tube([[x * w, -0.06], [x * w, -0.8]], look.earth, 0.05);
      for (const l of [-1, 1]) p.form(ribbon([[x * w, -0.62], [x * w + l * 0.1, -0.72], [x * w + l * 0.14, -0.56]], [0.03, 0.09, 0.01], 4), look.green);
    }
    p.form([[-w * 0.95, -0.76, 1], [-w * 0.5, -0.9], [0, -0.98, 1], [w * 0.5, -0.9], [w * 0.95, -0.76, 1], [0, -0.82]], look.red);
    p.dots([[-w * 0.88, -0.775], [0, -0.835], [w * 0.88, -0.775]], look.gold, 0.035, 0.07);
    const ring = (q: Pen) => {
      q.line([[0.22, -0.72], [0.18, -0.52], [0.32, -0.44], [0.42, -0.56], [0.36, -0.74]], look.gold, 0.055);
      q.dots([[0.22, -0.72], [0.18, -0.52], [0.32, -0.44], [0.42, -0.56], [0.36, -0.74]], look.red, 0.05, 0.1);
    };
    drawFolk(p, -w * 0.46, -0.04, 0.7, s.hero, look, { hands: [[0.3, -0.62], [0.26, -0.56]], hold: ring });
    drawFolk(p, w * 0.48, -0.04, 0.72, s.mate, look, { hands: [[0.3, -0.62], [0.26, -0.56]], hold: ring }, -1);
    drawPot(p, 0, -0.04, 0.16, look.red, look);
    p.form([[0, -0.36, 1], [0.05, -0.24], [0, -0.19], [-0.05, -0.24]], look.gold);
  }],
  ['pale', (p, s) => {
    const { look, w } = s;
    land(p, s);
    drawPalm(p, w * 0.02, -0.08, 0.86, look);
    p.tube([[-w * 0.92, -0.5], [w * 0.92, -0.5]], look.earth, 0.04);
    p.form([[-0.27, -0.2, 1], [-0.27, -0.6, 1], [-0.32, -0.62, 1], [0, -0.86, 1], [0.32, -0.62, 1], [0.27, -0.6, 1], [0.27, -0.2, 1]], look.red);
    p.form([[-0.18, -0.26, 1], [-0.18, -0.5], [0, -0.62], [0.18, -0.5], [0.18, -0.26, 1]], look.gold);
    p.clip([[-0.18, -0.26, 1], [-0.18, -0.5], [0, -0.62], [0.18, -0.5], [0.18, -0.26, 1]], () => drawFolk(p, -0.03, -0.1, 0.5, s.hero, look, { sit: true }));
    p.dots([[-0.25, -0.62], [0, -0.79], [0.25, -0.62]], look.gold, 0.035, 0.06);
    drawFolk(p, -w * 0.74, -0.04, 0.62, s.kin[0], look, { hands: [[0.12, -0.78], [-0.14, -0.78]] });
    drawFolk(p, w * 0.7, -0.04, 0.62, s.kin[1], look, { hands: [[0.12, -0.78], [-0.14, -0.78]] });
  }],
];

const BIRD_TREE_STORY: readonly Frame[] = [
  ['pale', (p, s) => {
    const { look, w } = s;
    drawSun(p, w * 0.6, -0.78, 0.1, look, s.sky);
    land(p, s, -0.12, look.earth);
    p.tube([[w * 0.36, -0.1], [w * 0.36, -0.36]], look.green, 0.03);
    for (const [d, y] of [[-1, -0.24], [1, -0.28], [-1, -0.36], [1, -0.38]] as const) p.form([[w * 0.36, y, 1], [w * 0.36 + d * 0.07, y - 0.07], [w * 0.36 + d * 0.15, y - 0.05, 1], [w * 0.36 + d * 0.08, y + 0.01]], look.green);
    drawFolk(p, -w * 0.4, -0.05, 0.74, s.hero, look, { hands: [[0.36, -0.56], [0.22, -0.44]], hold: (q) => {
      q.in(0.34, -0.42, 1, 1, 1.0, (j) => drawPot(j, 0, 0.1, 0.26, look.red, look));
      q.line([[0.5, -0.42], [0.62, -0.34], [0.66, -0.2]], look.blue, 0.035);
    } });
    drawBird(p, -w * 0.86, -0.08, 0.2, look.blue, false, look);
  }],
  ['gold', (p, s) => {
    const { look, w } = s;
    land(p, s);
    drawTree(p, w * 0.3, -0.06, 0.78, look, '', 0.9);
    for (const [x, y, k, way] of [[0.14, -0.82, look.red, 1], [0.56, -0.76, look.blue, -1]] as const) drawBird(p, x * w, y, 0.22, k, false, look, way);
    drawFolk(p, -w * 0.5, -0.05, 0.8, s.hero, look, { sit: true, hands: [[0.34, -0.7], [-0.2, -0.44]], hold: (q) => drawBird(q, 0.36, -0.72, 0.24, look.pale, false, look, -1) });
  }],
  ['red', (p, s) => {
    const { look, w } = s;
    land(p, s, -0.07);
    drawTree(p, 0, -0.04, 0.97, look, look.gold, Math.min(1.5, w / 0.44));
    const birds = [look.pale, look.blue, look.gold, look.red, look.pale, look.blue, look.gold];
    for (const [i, [x, y]] of [[-0.7, -0.52], [-0.4, -0.72], [0.02, -0.76], [0.44, -0.7], [0.72, -0.5], [-0.24, -0.5], [0.28, -0.48]].entries()) drawBird(p, x * w, y, 0.2, birds[i], false, look, i % 2 ? 1 : -1);
    p.form([[-w * 0.7, -0.06], [-w * 0.8, -0.16], [-w * 0.42, -0.16], [-w * 0.5, -0.06]], look.earth);
    for (const x of [-0.68, -0.6, -0.52]) p.disc(x * w, -0.17, 0.035, look.pale, p.edge);
  }],
  ['blue', (p, s) => {
    const { look, w } = s;
    land(p, s);
    drawTree(p, -w * 0.12, -0.06, 0.94, look, look.red, 1.25);
    p.line([[w * 0.2, -0.56], [w * 0.36, -0.2]], look.ink, 0.018);
    p.line([[w * 0.44, -0.56], [w * 0.62, -0.2]], look.ink, 0.018);
    p.tube([[w * 0.3, -0.19], [w * 0.68, -0.21]], look.earth, 0.04);
    drawFolk(p, w * 0.5, -0.2, 0.46, s.kin[0], look, { sit: true, hands: [[0.26, -0.7], [-0.2, -0.74]] });
    drawFolk(p, -w * 0.68, -0.04, 0.6, s.hero, look, { hands: [[0.3, -0.66], [0.2, -0.5]], hold: (q) => q.disc(0.32, -0.72, 0.07, look.red, q.edge) });
    drawFolk(p, -w * 0.12, -0.03, 0.4, s.kin[1], look, { hands: [[0.12, -1.16], [-0.1, -1.16]] }, -1);
  }],
  ['green', (p, s) => {
    const { look, w } = s;
    drawSun(p, 0, -0.42, 0.14, look, s.sky);
    for (const [x, h, c] of [[-0.55, -0.34, look.gold], [0.6, -0.32, look.red], [0, -0.2, look.earth]] as const) p.form([[x * w - 0.5, 0.1, 1], [x * w - 0.24, h * 0.7], [x * w, h], [x * w + 0.24, h * 0.7], [x * w + 0.5, 0.1, 1]], on(c, s.sky, look, 1.25));
    for (const [x, y] of [[-0.62, -0.28], [0.5, -0.27], [0.02, -0.16], [-0.24, -0.08], [0.78, -0.12]] as const) drawTree(p, x * w, y, 0.2, look);
    for (const [i, [x, y]] of [[-0.62, -0.66], [-0.12, -0.72], [0.4, -0.64], [0.72, -0.8]].entries()) drawBird(p, x * w, y + 0.06, 0.26, [look.pale, look.blue, look.gold, look.red][i], true, look, 1, true);
  }],
];

const FISH_STORY: readonly Frame[] = [
  ['pale', (p, s) => {
    const { look, w } = s;
    drawSun(p, -w * 0.66, -0.8, 0.09, look, s.sky);
    drawBoat(p, -w * 0.22, -0.4, 0.52, look);
    drawFolk(p, -w * 0.26, -0.44, 0.52, s.mate, look, { hands: [[0.3, -0.7], [0.2, -0.6]] });
    river(p, s, -0.36);
    p.line([[w * 0.02, -0.8], [w * 0.4, -0.72], [w * 0.62, -0.5]], look.ink, 0.016);
    const net: Pt[] = [[w * 0.62, -0.54], [w * 0.9, -0.12], [w * 0.62, -0.05], [w * 0.36, -0.14]];
    p.clip(net, () => {
      for (let i = -6; i < 7; i++) for (const d of [-1, 1]) p.line([[w * 0.62 + i * 0.06 - d * 0.3, -0.6], [w * 0.62 + i * 0.06 + d * 0.3, 0]], look.pale, 0.012);
    });
    p.line(net, look.pale, 0.022, true);
    for (const [x, y, c, way] of [[-0.6, -0.14, look.red, 1], [-0.08, -0.2, look.gold, 1], [0.1, -0.08, look.green, -1]] as const) drawFish(p, x * w, y, 0.17, c, look, way);
  }],
  ['gold', (p, s) => {
    const { look, w } = s;
    drawFish(p, w * 0.42, -0.42, 0.68, look.red, look, -1, 0.2, true);
    drawBoat(p, -w * 0.62, -0.34, 0.32, look);
    drawFolk(p, -w * 0.66, -0.36, 0.46, s.mate, look, { hands: [[0.24, -0.86], [0.12, -0.94]] });
    river(p, s, -0.28);
  }],
  ['green', (p, s) => {
    const { look, w } = s;
    river(p, s, -0.94);
    for (const [x, c, way] of [[-0.72, look.pale, 1], [0.7, look.gold, -1], [0.1, look.pale, 1]] as const) drawFish(p, x * w, -0.13, 0.17, c, look, way);
    for (const x of [-0.8, 0.84]) p.line([[x * w, 0], [x * w + 0.05, -0.14], [x * w - 0.02, -0.3], [x * w + 0.04, -0.46]], look.green, 0.035);
    drawFish(p, 0, -0.4, 0.84, look.red, look, 1, -0.08, true);
    drawFolk(p, -w * 0.06, -0.5, 0.52, s.mate, look, { ride: true, hands: [[0.32, -0.5], [-0.26, -0.6]] });
  }],
  ['night', (p, s) => {
    const { look, w } = s;
    land(p, s, -0.08, look.blue);
    for (const [x, h] of [[-0.02, 0.86], [0.42, 0.64], [0.86, 0.7]] as const) {
      p.form([[x * w - 0.12, -0.06, 1], [x * w - 0.12, -h + 0.26, 1], [x * w + 0.12, -h + 0.26, 1], [x * w + 0.12, -0.06, 1]], look.gold);
      p.form([[x * w - 0.15, -h + 0.27], [x * w - 0.14, -h + 0.12], [x * w, -h, 1], [x * w + 0.14, -h + 0.12], [x * w + 0.15, -h + 0.27]], look.red);
      p.form([[x * w - 0.06, -0.06, 1], [x * w - 0.06, -0.24], [x * w, -0.32, 1], [x * w + 0.06, -0.24], [x * w + 0.06, -0.06, 1]], look.ink);
    }
    drawFish(p, w * 0.36, -0.28, 0.42, look.red, look, -1, 0, true);
    drawFolk(p, -w * 0.62, -0.04, 0.66, s.mate, look, { hands: [[0.25, -0.62], [0.24, -0.58]] });
    for (const [x, y] of [[-0.8, -0.86], [-0.3, -0.9], [-0.42, -0.74]] as const) drawFish(p, x * w, y, 0.12, look.pale, look, x < -0.4 ? 1 : -1);
  }],
  ['blue', (p, s) => {
    const { look, w } = s;
    land(p, s, -0.26);
    drawHut(p, w * 0.54, -0.22, 0.64, look);
    drawFolk(p, w * 0.12, -0.16, 0.58, s.hero, look, { hands: [[0.32, -0.6], [0.2, -0.5]] }, -1);
    drawFolk(p, -w * 0.48, -0.16, 0.62, s.mate, look, { hands: [[0.34, -0.6], [0.22, -0.54]], hold: (q) => drawLotus(q, 0.36, -0.58, 0.24, look) });
    river(p, s, -0.13);
    drawFish(p, -w * 0.62, -0.08, 0.22, look.red, look, 1, -0.3, true);
  }],
];

const PAINTER_STORY: readonly Frame[] = [
  ['green', (p, s) => {
    const { look, w } = s;
    land(p, s, -0.1, look.gold);
    drawTree(p, w * 0.5, -0.06, 0.92, look, look.red, 1.15);
    drawFolk(p, -w * 0.22, -0.05, 0.7, s.mate, look, { hands: [[0.38, -0.84], [-0.24, -0.46]], hold: (q) => q.disc(0.42, -0.88, 0.05, look.red, q.edge) });
    p.form([[-w * 0.86, -0.05], [-w * 0.92, -0.2, 1], [-w * 0.52, -0.2, 1], [-w * 0.58, -0.05]], look.earth);
    for (const [i, x] of [-0.84, -0.72, -0.6].entries()) p.disc(x * w, -0.21, 0.045, [look.red, look.pale, look.blue][i], p.edge);
  }],
  ['red', (p, s) => {
    const { look, w } = s;
    land(p, s, -0.12, look.gold);
    p.form([[-w * 0.06, -0.05, 1], [w * 0.1, -0.2, 1], [w * 0.95, -0.2, 1], [w * 0.88, -0.05, 1]], look.pale);
    drawFish(p, w * 0.58, -0.125, 0.12, look.blue, look);
    drawFolk(p, -w * 0.24, -0.06, 0.82, s.mate, look, { sit: true, hands: [[0.42, -0.38], [-0.2, -0.44]], hold: (q) => q.line([[0.34, -0.56], [0.48, -0.36]], look.earth, 0.03) });
    for (const [i, x] of [-0.92, -0.74].entries()) drawPot(p, x * w, -0.05 - i * 0.02, 0.14, [look.blue, look.green][i], look);
    p.form([[w * 0.36, -0.94, 1], [w * 0.92, -0.94, 1], [w * 0.92, -0.42, 1], [w * 0.36, -0.42, 1]], look.pale);
    drawBird(p, w * 0.62, -0.5, 0.34, look.green, false, look, -1);
  }],
  ['blue', (p, s) => {
    const { look, w } = s;
    drawHut(p, w * 0.66, -0.18, 0.44, look);
    land(p, s, -0.16);
    drawPalm(p, -w * 0.8, -0.12, 0.72, look);
    p.line([[-w, -0.03], [0, -0.05], [w, -0.12]], look.gold, 0.05);
    drawFolk(p, 0, -0.05, 0.78, s.mate, look, { hands: [[0.22, -0.58], [-0.14, -0.74]], hold: (q) => {
      for (const [i, c] of [look.pale, look.gold, look.red].entries()) q.tube([[-0.5, -0.6 - i * 0.07], [0.24, -0.72 - i * 0.05]], c, 0.055);
    } });
  }],
  ['gold', (p, s) => {
    const { look, w } = s;
    land(p, s, -0.1, look.red);
    p.form([[-w * 0.02, -0.96, 1], [w * 0.4, -0.96, 1], [w * 0.4, -0.12, 1], [-w * 0.02, -0.12, 1]], look.pale);
    drawBird(p, w * 0.2, -0.68, 0.22, look.blue, false, look);
    drawFish(p, w * 0.2, -0.52, 0.16, look.red, look);
    drawLotus(p, w * 0.19, -0.18, 0.16, look);
    drawFolk(p, -w * 0.5, -0.05, 0.78, s.mate, look, { sing: true, hands: [[0.44, -0.72], [-0.28, -0.6]], hold: (q) => q.line([[0.4, -0.7], [0.62, -0.78]], look.earth, 0.03) });
    drawFolk(p, w * 0.72, -0.04, 0.5, s.kin[0], look, { sit: true, hands: [[0.24, -0.6], [0.16, -0.56]] }, -1);
  }],
  ['night', (p, s) => {
    const { look, w } = s;
    starsOn(p, s);
    drawMoon(p, -w * 0.12, -0.8, 0.1, look);
    land(p, s);
    drawTree(p, w * 0.6, -0.06, 0.9, look, look.gold, 1.1);
    drawHut(p, -w * 0.66, -0.1, 0.58, look);
    drawFolk(p, w * 0.1, -0.05, 0.76, s.mate, look, { sit: true, hands: FLUTE, hold: flute(look) }, -1);
    drawBird(p, w * 0.5, -0.76, 0.2, look.pale, false, look, -1);
  }],
];

const STORIES = [TIGER_STORY, WEDDING_STORY, FLOOD_STORY, FISH_STORY, BIRD_TREE_STORY, PAINTER_STORY];
/** Which moments are told when a scroll is short, always in their order. */
const MOMENTS = [[0, 3], [0, 2, 4], [0, 1, 3, 4], [0, 1, 2, 3, 4]];

// ── Leaf borders ──

interface Trim { kind: number; band: string; leaf: string; bloom: string }

/** A band of ornament from (x, y) along `long`, seen with `wide` across; turned for the upright sides. */
function drawBorder(p: Pen, x: number, y: number, long: number, wide: number, upright: boolean, trim: Trim, look: Look) {
  const { ctx } = p;
  ctx.save();
  ctx.translate(x, y);
  if (upright) ctx.rotate(Math.PI / 2);
  ctx.fillStyle = trim.band;
  ctx.fillRect(-long / 2, -wide / 2, long, wide);
  const step = wide * [1.5, 0.95, 1.0, 0.9, 1.9, 0.8][trim.kind];
  const n = Math.max(2, Math.round(long / step));
  const s = long / n;
  const h = wide * 0.5;
  if (wide > p.fine * 4) {
    const all = (color: string, draw: (cx: number, way: 1 | -1) => void) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let i = 0; i < n; i++) draw(-long / 2 + (i + 0.5) * s, i % 2 ? 1 : -1);
      ctx.fill();
    };
    const dot = (cx: number, cy: number, r: number) => {
      ctx.moveTo(cx + r, cy);
      ctx.arc(cx, cy, r, 0, TAU);
    };
    if (trim.kind === 0) {
      ctx.strokeStyle = trim.leaf;
      ctx.lineWidth = Math.max(wide * 0.09, p.fine);
      ctx.beginPath();
      trace(ctx, Array.from({ length: n + 1 }, (_, i): Pt => [-long / 2 + i * s, (i % 2 ? 1 : -1) * h * 0.4]), false);
      ctx.stroke();
      all(trim.leaf, (cx, way) => trace(ctx, [[cx - s * 0.2, way * h * 0.1, 1], [cx - s * 0.02, -way * h * 0.72], [cx + s * 0.4, -way * h * 0.7, 1], [cx + s * 0.18, -way * h * 0.08]]));
      all(trim.bloom, (cx, way) => dot(cx + s * 0.12, way * h * 0.52, h * 0.26));
    } else if (trim.kind === 1) {
      all(trim.leaf, (cx) => trace(ctx, [[cx - s * 0.5, h * 0.92, 1], [cx - s * 0.42, -h * 0.1], [cx, -h * 0.9, 1], [cx + s * 0.42, -h * 0.1], [cx + s * 0.5, h * 0.92, 1]]));
      all(trim.bloom, (cx) => trace(ctx, [[cx - s * 0.22, h * 0.92, 1], [cx - s * 0.2, h * 0.2], [cx, -h * 0.35, 1], [cx + s * 0.2, h * 0.2], [cx + s * 0.22, h * 0.92, 1]]));
    } else if (trim.kind === 2) {
      all(trim.leaf, (cx) => trace(ctx, [[cx - s * 0.48, h, 1], [cx - s * 0.36, -h * 0.35], [cx + s * 0.36, -h * 0.35], [cx + s * 0.48, h, 1]]));
      all(trim.bloom, (cx) => dot(cx, h * 0.45, h * 0.27));
      all(trim.leaf, (cx) => dot(cx + s * 0.5 - (cx > long / 2 - s ? s * 0.12 : 0), -h * 0.55, h * 0.17));
    } else if (trim.kind === 3) {
      all(trim.leaf, (cx) => trace(ctx, [[cx - s * 0.5, h, 1], [cx, -h * 0.9, 1], [cx + s * 0.5, h, 1]]));
      all(trim.bloom, (cx) => trace(ctx, [[cx - s * 0.2, h, 1], [cx, h * 0.1, 1], [cx + s * 0.2, h, 1]]));
    } else if (trim.kind === 4) {
      all(trim.leaf, (cx) => {
        for (const d of [-1, 1]) trace(ctx, [[cx + d * s * 0.2, 0, 1], [cx + d * s * 0.32, -h * 0.6], [cx + d * s * 0.5, 0, 1], [cx + d * s * 0.32, h * 0.6]]);
      });
      all(trim.bloom, (cx) => {
        for (let k = 0; k < 5; k++) dot(cx + Math.cos((k / 5) * TAU) * h * 0.4, Math.sin((k / 5) * TAU) * h * 0.4, h * 0.3);
      });
      all(trim.band, (cx) => dot(cx, 0, h * 0.2));
    } else {
      for (const d of [-1, 1]) all(d < 0 ? trim.leaf : trim.bloom, (cx) => trace(ctx, [[cx - s * 0.45, 0, 1], [cx - s * 0.1, d * h * 0.75], [cx + s * 0.55, d * h * 0.8, 1], [cx + s * 0.25, d * h * 0.18]]));
    }
  }
  ctx.strokeStyle = look.ink;
  ctx.lineWidth = Math.max(0.0028, p.fine * 0.8);
  ctx.strokeRect(-long / 2, -wide / 2, long, wide);
  ctx.restore();
}

// ── People between the scrolls; about one unit high and wide, floor at y = 0 ──

function drawBetween(p: Pen, kind: number, s: Scene) {
  const { look } = s;
  const mat = (color: string) => {
    p.form([[-0.62, 0.0, 1], [-0.5, -0.13, 1], [0.5, -0.13, 1], [0.62, 0.0, 1]], color);
    p.line([[-0.54, -0.035], [0.54, -0.035]], on(look.gold, color, look), 0.025);
    p.line([[-0.49, -0.1], [0.49, -0.1]], on(look.gold, color, look), 0.02);
  };
  const paints = (x: number) => {
    for (const [i, c] of [look.red, look.gold, look.blue].entries()) {
      p.form([[x + i * 0.13 - 0.055, -0.07], [x + i * 0.13 + 0.055, -0.07], [x + i * 0.13 + 0.04, 0.0], [x + i * 0.13 - 0.04, 0.0]], look.earth);
      p.form([[x + i * 0.13 - 0.055, -0.07], [x + i * 0.13, -0.09], [x + i * 0.13 + 0.055, -0.07], [x + i * 0.13, -0.05]], c);
    }
  };
  if (kind === 0) {
    // The painter sings and points to the picture above
    mat(look.red);
    drawFolk(p, -0.1, -0.05, 0.9, s.mate, look, { sit: true, sing: true, hands: [[0.3, -0.95], [0.12, -0.42]], hold: (q) => {
      q.tube([[0.28, -0.88], [0.42, -1.22]], look.earth, 0.028);
      q.form([[-0.0, -0.58, 1], [0.24, -0.58, 1], [0.18, -0.46], [0.22, -0.34, 1], [0.02, -0.34, 1], [0.06, -0.46]], look.earth);
      q.line([[0.0, -0.57], [0.24, -0.57]], look.pale, 0.03);
    } });
    for (const [i, [x, y]] of [[0.22, -0.52], [0.34, -0.5], [0.46, -0.55], [0.58, -0.62]].entries()) p.disc(x, y, 0.022 + i * 0.006, [look.gold, look.red][i % 2], p.edge);
  } else if (kind === 1) {
    mat(look.blue);
    p.form([[0.02, -0.03, 1], [0.1, -0.11, 1], [0.56, -0.11, 1], [0.56, -0.03, 1]], look.pale);
    drawFish(p, 0.36, -0.07, 0.07, look.red, look);
    drawFolk(p, -0.18, -0.06, 0.9, s.hero, look, { sit: true, hands: [[0.42, -0.34], [-0.2, -0.44]], hold: (q) => q.line([[0.34, -0.54], [0.48, -0.34]], look.earth, 0.03) });
    paints(-0.62);
  } else if (kind === 2) {
    mat(look.green);
    for (const [i, x] of [-0.36, 0.02, 0.38].entries()) drawFolk(p, x, -0.05, [0.66, 0.56, 0.62][i], s.kin[i], look, { sit: true, hands: i === 1 ? [[0.26, -0.98], [-0.2, -0.44]] : [[0.24, -0.5], [0.12, -0.44]] }, i === 2 ? -1 : 1);
  } else {
    // A basket of rolled scrolls, paint pots and a bird
    for (const [i, x] of [-0.36, -0.24, -0.12, -0.02].entries()) {
      p.tube([[x * 0.6 - 0.09, -0.14], [x * 1.25 - 0.08 + i * 0.03, -0.62 - (i % 2) * 0.14]], [look.pale, look.gold, look.pale, look.red][i], 0.095);
      p.disc(x * 1.25 - 0.08 + i * 0.03, -0.62 - (i % 2) * 0.14, 0.055, lerpColor(look.pale, look.ink, 0.15), p.edge);
    }
    p.form([[-0.5, -0.32, 1], [0.12, -0.32, 1], [0.06, 0.0], [-0.42, 0.0]], look.earth);
    for (const y of [-0.24, -0.15, -0.06]) p.line([[-0.46, y], [0.08, y]], lerpColor(look.earth, look.pale, 0.4), 0.022);
    drawBird(p, 0.36, -0.07, 0.42, look.blue, false, look, -1);
    paints(0.24);
  }
}

// scheme-mode: tinted-ground (a clay wall mixed from background and a warm colour of the palette)
export const unrolledStoryScrolls: PatternGenerator = {
  name: 'unrolled-story-scrolls',
  displayName: 'Unrolled Story Scrolls',
  description:
    'Long painted story scrolls hang unrolled beside each other: a girl and a tiger, a flood and a river boat, a wedding, a wonder fish, a tree of birds, in frames with leaf borders; a painter sings the tale. Bengal patachitra, folk art.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const scrollWidth = getParam(options, paramDefs, 'scrollWidth');
    const frames = Math.round(getParam(options, paramDefs, 'frames'));
    const borders = getParam(options, paramDefs, 'borders');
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
    const red = hue(8, 0.26);
    const gold = hue(45, 0.68, [red]);
    const blue = hue(215, 0.12, [red, gold]);
    const green = hue(130, 0.46, [red, gold, blue]);
    const natural = hasWarmth([bg, ...fgColors]);
    const outline = contrastRatio(ink, pale) > 7 ? ink : lerpColor(ink, '#000000', 0.5);
    const look: Look = {
      pale: lerpColor(pale, '#ffffff', 0.25),
      ink: outline,
      red,
      blue,
      green,
      gold,
      earth: natural ? lerpColor('#a4693f', gold, 0.15) : lerpColor(gold, ink, 0.42),
      stripes: contrastRatio(outline, gold) > 2.4 ? outline : lerpColor(outline, '#000000', 0.6),
    };
    const skins = natural ? ['#8a5230', '#a9683f', '#c58a5a', '#6e3f25'] : [lerpColor(pale, base, 0.14), lerpColor(pale, base, 0.3)];
    const skies: Record<Sky, string> = {
      red: lerpColor(red, pale, 0.1),
      gold: lerpColor(gold, pale, 0.28),
      blue: lerpColor(blue, pale, 0.6),
      green: lerpColor(green, pale, 0.52),
      pale: lerpColor(pale, gold, 0.14),
      night: lerpColor(blue, ink, 0.62),
    };
    const wall = night ? lerpColor(bg, red, 0.13) : lerpColor(lerpColor(bg, gold, 0.3), red, 0.2);
    const chalk = on(look.pale, wall, look, 1.25);
    const cord = night ? on(look.earth, wall, look, 2.2) : look.ink;

    ctx.save();
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, thin, look.ink, 0.0016);

    // ── Sizes ──
    const HIGH = 0.285;
    const wide = 0.35 * scrollWidth;
    const band = mix(0.014, 0.046, borders);
    const EDGE = 0.009;
    const full = wide + 2 * (band + EDGE);
    const pitch = full + 0.085;
    const long = frames * (HIGH + band) + band + EDGE * 2;
    const period = long + 0.5;
    const [shift, order, drift, lead] = rolls(place(0), 4);
    const stories = STORIES.map((_, i) => STORIES[(i * (order < 0.5 ? 1 : 5) + Math.floor(shift * 6)) % 6]);

    const person = (rand2: Rand, woman: boolean): Who => {
      const own = rolls(rand2, 4);
      const skin = pick(skins, own[0]);
      const clothes = [red, blue, green, gold, look.pale].filter((color) => contrastRatio(color, skin) >= 1.22);
      const list = clothes.length ? clothes : [lerpColor(skin, ink, 0.6), lerpColor(skin, pale, 0.8)];
      const cloth = pick(list, own[1]);
      const rest = list.filter((color) => contrastRatio(color, cloth) >= 1.15);
      const trim = rest.length ? pick(rest, own[2]) : lerpColor(cloth, ink, 0.45);
      return { skin, cloth, trim, hair: look.ink, woman, hat: rest.length > 1 ? rest[(rest.indexOf(trim) + 1) % rest.length] : trim };
    };
    const dressed = (who: Who, sky: string): Who => ({ ...who, cloth: on(who.cloth, sky, look, 1.2), trim: on(who.trim, sky, look, 1.12) });

    // ── A chalk vine on the wall between the columns ──
    const [c0, c1] = [Math.floor((-halfX - 0.1) / pitch) - 1, Math.ceil((halfX + 0.1) / pitch) + 1];
    if (thin < 0.012) {
      for (let c = c0; c <= c1; c++) {
        const x = (c + 0.5) * pitch;
        const STEP = 0.075;
        const [v0, v1] = [Math.floor(-halfY / STEP) - 2, Math.ceil(halfY / STEP) + 2];
        const vine = Array.from({ length: v1 - v0 + 1 }, (_, i): Pt => [x + (wrapIndex(v0 + i, 2) ? 0.007 : -0.007), (v0 + i) * STEP]);
        pen.line(vine, chalk, 0.0035);
        ctx.fillStyle = chalk;
        ctx.beginPath();
        for (let v = v0; v <= v1; v++) {
          const [d, y] = [wrapIndex(v, 2) ? 1 : -1, v * STEP];
          trace(ctx, [[x + d * 0.007, y, 1], [x + d * 0.024, y - 0.026], [x + d * 0.03, y - 0.048, 1], [x + d * 0.008, y - 0.03]]);
          ctx.moveTo(x - d * 0.02 + 0.005, y - 0.012);
          ctx.arc(x - d * 0.02, y - 0.012, 0.005, 0, TAU);
        }
        ctx.fill();
      }
    }

    const drawScroll = (c: number, j: number, top: number) => {
      const own = rolls(place(1, c, j), 9);
      const story = stories[wrapIndex(c + 2 * j, 6)];
      const bright = [red, blue, green, gold, look.pale, look.ink];
      const kind = wrapIndex(c * 2 + j + Math.floor(lead * 6), 6);
      const bandColor = bright[wrapIndex(c + j * 3 + Math.floor(drift * 6), 6)];
      const leaves = bright.filter((color) => contrastRatio(color, bandColor) > 1.5);
      const leaf = leaves.length ? pick(leaves, own[0]) : on(look.pale, bandColor, look, 1.8);
      const blooms = leaves.filter((color) => contrastRatio(color, leaf) > 1.25);
      const trim: Trim = { kind, band: bandColor, leaf, bloom: blooms.length ? pick(blooms, own[1]) : lerpColor(leaf, bandColor, 0.5) };
      const folk = place(2, c, j);
      const cast = { hero: person(folk, true), mate: person(folk, false), kin: [person(folk, true), person(folk, false), person(folk, true)] };
      const paper = lerpColor(look.pale, gold, 0.16);
      const back = lerpColor(paper, look.earth, 0.3);

      ctx.save();
      ctx.translate((c + 0) * pitch, top);
      ctx.rotate((own[2] - 0.5) * 0.028);
      const p = pen;
      // Cord, nail and the shadow on the wall
      p.line([[-full * 0.42, 0], [0, -0.06, 1], [full * 0.42, 0]], cord, 0.0045);
      p.disc(0, -0.06, 0.009, look.gold, look.ink);
      ctx.fillStyle = withAlpha(look.ink, night ? 0.4 : 0.22);
      ctx.fillRect(-full / 2 + 0.016, 0.01, full, long + 0.045);
      ctx.fillStyle = paper;
      ctx.fillRect(-full / 2, 0, full, long);
      ctx.strokeStyle = look.ink;
      ctx.lineWidth = Math.max(0.003, thin * 0.8);
      ctx.strokeRect(-full / 2, 0, full, long);

      const seenAt = (y: number, r: number) => seen(c * pitch, top + y, r);
      const reach = Math.hypot(wide / 2 + band, HIGH / 2) + 0.04;
      for (let k = 0; k < frames; k++) {
        const y = EDGE + band + k * (HIGH + band);
        if (!seenAt(y + HIGH / 2, reach)) continue;
        const [skyName, draw] = story[MOMENTS[frames - 2][k]];
        const sky = skies[skyName];
        const w = wide / 2 / HIGH;
        const s: Scene = { look, w, sky, hero: dressed(cast.hero, sky), mate: dressed(cast.mate, sky), kin: cast.kin.map((who) => dressed(who, sky)), r: rolls(place(3, c, j, k), 4) };
        ctx.save();
        ctx.beginPath();
        ctx.rect(-wide / 2, y, wide, HIGH);
        ctx.clip();
        ctx.fillStyle = sky;
        ctx.fillRect(-wide / 2, y, wide, HIGH);
        p.in(0, y + HIGH, HIGH, HIGH, 0, (q) => draw(q, s));
        ctx.restore();
        for (const x of [-1, 1]) drawBorder(p, x * (wide / 2 + band / 2), y + HIGH / 2, HIGH + band, band, true, trim, look);
      }
      for (let k = 0; k <= frames; k++) {
        const y = EDGE + band / 2 + k * (HIGH + band);
        if (seenAt(y, full / 2 + 0.06)) drawBorder(p, 0, y, wide + 2 * band, band, false, trim, look);
      }

      // Soft creases where the paper was folded, and a bend along both edges
      const bend = ctx.createLinearGradient(-full / 2, 0, full / 2, 0);
      for (const [t, a] of [[0, 0.3], [0.05, 0.08], [0.14, 0], [0.86, 0], [0.95, 0.08], [1, 0.3]] as const) bend.addColorStop(t, withAlpha(look.ink, a));
      ctx.fillStyle = bend;
      ctx.fillRect(-full / 2, 0, full, long);
      const folds = 1 + Math.floor(own[3] * 3);
      for (let k = 0; k < folds; k++) {
        const y = long * ((k + 0.35 + own[4 + k] * 0.4) / folds);
        if (!seenAt(y, full)) continue;
        const crease = ctx.createLinearGradient(0, y - 0.035, 0, y + 0.03);
        crease.addColorStop(0, withAlpha(look.ink, 0));
        crease.addColorStop(0.53, withAlpha(look.ink, 0.24));
        crease.addColorStop(0.55, withAlpha(look.pale, 0.24));
        crease.addColorStop(0.75, withAlpha(look.pale, 0.05));
        crease.addColorStop(1, withAlpha(look.pale, 0));
        ctx.fillStyle = crease;
        ctx.fillRect(-full / 2, y - 0.035, full, 0.065);
      }

      // The stick at the top and the part that is still rolled up below
      p.form([[-full / 2 - 0.012, -0.012, 1], [full / 2 + 0.012, -0.012, 1], [full / 2 + 0.012, 0.012, 1], [-full / 2 - 0.012, 0.012, 1]], look.earth);
      for (const x of [-1, 1]) p.disc(x * (full / 2 + 0.018), 0, 0.0145, red, look.ink);
      const thick = 0.026 + own[7] * 0.012;
      const y = long + thick * 0.6;
      const shine = ctx.createLinearGradient(0, y - thick, 0, y + thick);
      for (const [t, color] of [[0, lerpColor(back, look.ink, 0.3)], [0.28, lerpColor(back, look.pale, 0.55)], [0.6, back], [1, lerpColor(back, look.ink, 0.45)]] as const) shine.addColorStop(t, color);
      ctx.fillStyle = shine;
      ctx.fillRect(-full / 2 - 0.004, y - thick, full + 0.008, thick * 2);
      ctx.strokeStyle = look.ink;
      ctx.lineWidth = Math.max(0.003, thin * 0.8);
      ctx.strokeRect(-full / 2 - 0.004, y - thick, full + 0.008, thick * 2);
      for (const x of [-1, 1]) {
        p.in(x * (full / 2 + 0.004), y, thick * 0.62, thick, 0, (q) => {
          q.disc(0, 0, 1, paper, look.ink);
          if (q.fine < 0.2) q.line(Array.from({ length: 15 }, (_, i): Pt => [Math.cos(i * 0.9) * (0.85 - i * 0.055), Math.sin(i * 0.9) * (0.85 - i * 0.055)]), look.ink, 0.09);
        });
      }
      ctx.restore();
    };

    for (let c = c0; c <= c1; c++) {
      const [phase] = rolls(place(4, c), 1);
      const [j0, j1] = [Math.floor((-halfY - period - 0.1) / period - phase), Math.ceil((halfY + 0.1) / period - phase)];
      for (let j = j0; j <= j1; j++) {
        const top = (j + phase) * period;
        const r = rolls(place(5, c, j), 3);
        const floor = top + long + 0.4;
        if (seen(c * pitch, floor - 0.14, 0.34)) {
          const folk = place(6, c, j);
          const s: Scene = { look, w: 0.6, sky: wall, hero: dressed(person(folk, true), wall), mate: dressed(person(folk, false), wall), kin: [0, 1, 2].map((k) => dressed(person(folk, k !== 1), wall)), r };
          const size = Math.min(0.3, full * 0.74);
          pen.in(c * pitch, floor - 0.02, r[1] < 0.5 ? size : -size, size, 0, (p) => drawBetween(p, wrapIndex(c * 3 + j * 2 + Math.floor(shift * 24) + (r[2] < 0.3 ? 1 : 0), 4), s));
        }
        if (seen(c * pitch, top + long / 2, long / 2 + 0.3)) drawScroll(c, j, top);
      }
    }
    ctx.restore();
  },
};
