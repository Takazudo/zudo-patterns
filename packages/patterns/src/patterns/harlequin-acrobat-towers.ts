import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.75, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'diamondSize', label: 'Diamond Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'props', label: 'Props', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Height of one stage, as a share of the canvas's short side. */
const STAGE = 1;
/** Height of one acrobat, in the same unit. All poses are written with an acrobat one unit tall. */
const TALL = 0.31;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  gold: string;
  brights: string[];
  skins: string[];
  /** Pixels per unit of an acrobat's height */
  pixel: number;
  diamond: number;
  props: number;
}

interface Suit {
  first: string;
  second: string;
  trim: string;
  cap: string;
  skin: string;
  horns: number;
}

// ── Cloth on round limbs ────────────────────────────────────────────────────

interface Spine {
  x: number[];
  y: number[];
  nx: number[];
  ny: number[];
  /** Half the width */
  w: number[];
  length: number;
}

/** Centre line of a limb from joint to joint with a soft bend, and its width along the way. */
function spineOf(from: Dot, joint: Dot, to: Dot, widths: readonly number[]): Spine {
  const cut = 0.42;
  const between = (a: Dot, b: Dot, t: number): Dot => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const [p, q] = [between(joint, from, cut), between(joint, to, cut)];
  const points: Dot[] = [from, between(from, p, 0.33), between(from, p, 0.67), p];
  for (const t of [0.17, 0.33, 0.5, 0.67, 0.83]) points.push(between(between(p, joint, t), between(joint, q, t), t));
  points.push(q, between(q, to, 0.33), between(q, to, 0.67), to);
  const n = points.length;
  const spine: Spine = { x: [], y: [], nx: [], ny: [], w: [], length: 0 };
  const along = [0];
  for (let i = 1; i < n; i++) along.push(along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  spine.length = along[n - 1] || 1;
  // Even steps make the diamonds even.
  const steps = 16;
  let k = 1;
  for (let i = 0; i <= steps; i++) {
    const at = (i / steps) * spine.length;
    while (k < n - 1 && along[k] < at) k++;
    const t = (at - along[k - 1]) / (along[k] - along[k - 1] || 1);
    const [x, y] = between(points[k - 1], points[k], Math.min(1, t));
    spine.x.push(x);
    spine.y.push(y);
    const place = (i / steps) * (widths.length - 1);
    const j = Math.min(widths.length - 2, Math.floor(place));
    spine.w.push((widths[j] + (widths[j + 1] - widths[j]) * (place - j)) / 2);
  }
  for (let i = 0; i <= steps; i++) {
    const [a, b] = [Math.max(0, i - 1), Math.min(steps, i + 1)];
    const [dx, dy] = [spine.x[b] - spine.x[a], spine.y[b] - spine.y[a]];
    const long = Math.hypot(dx, dy) || 1;
    spine.nx.push(-dy / long);
    spine.ny.push(dx / long);
  }
  return spine;
}

/** A place on the cloth: how far along (0 to 1) and how far round (-90 to 90 degrees). */
function onCloth(spine: Spine, along: number, round: number): Dot {
  const last = spine.x.length - 1;
  const at = Math.max(0, Math.min(1, along)) * last;
  const i = Math.min(last - 1, Math.floor(at));
  const t = at - i;
  const lerp = (list: number[]) => list[i] + (list[i + 1] - list[i]) * t;
  const out = Math.sin(Math.max(-TAU / 4, Math.min(TAU / 4, round))) * lerp(spine.w);
  return [lerp(spine.x) + lerp(spine.nx) * out, lerp(spine.y) + lerp(spine.ny) * out];
}

function traceSpine(ctx: Ctx, spine: Spine, from = -1, to = 1) {
  const last = spine.x.length - 1;
  for (let i = 0; i <= last; i++) ctx.lineTo(spine.x[i] + spine.nx[i] * spine.w[i] * to, spine.y[i] + spine.ny[i] * spine.w[i] * to);
  for (let i = last; i >= 0; i--) ctx.lineTo(spine.x[i] + spine.nx[i] * spine.w[i] * from, spine.y[i] + spine.ny[i] * spine.w[i] * from);
  ctx.closePath();
}

/** Diamond cloth round a limb. Diamonds get narrow towards the edges, as on something round. */
function clothe(ctx: Ctx, look: Look, spine: Spine, suit: Suit) {
  const { pixel, diamond } = look;
  const middle = spine.w[Math.floor(spine.w.length / 2)];
  const long = 0.05 * diamond;
  const rows = Math.max(2, Math.round(spine.length / long / 2) * 2);
  const round = Math.max(0.5, Math.min(1.1, (0.034 * diamond) / middle));
  ctx.lineJoin = 'round';
  ctx.strokeStyle = look.bg;
  ctx.lineWidth = Math.max(0.022, 2 / pixel);
  ctx.beginPath();
  traceSpine(ctx, spine);
  ctx.stroke();
  ctx.fillStyle = suit.first;
  ctx.fill();
  const reach = Math.ceil(TAU / 4 / round);
  ctx.fillStyle = suit.second;
  ctx.beginPath();
  for (let i = 0; i <= rows; i++) {
    for (let j = -reach; j <= reach; j++) {
      if (mod(i, 2) !== 0 || mod(j, 2) !== 0) continue;
      const corners: Dot[] = [[i - 1, j], [i, j + 1], [i + 1, j], [i, j - 1]];
      for (let side = 0; side < 4; side++) {
        const [a, b] = [corners[side], corners[(side + 1) % 4]];
        for (const t of [0, 0.34, 0.67]) {
          const point = onCloth(spine, (a[0] + (b[0] - a[0]) * t) / rows, (a[1] + (b[1] - a[1]) * t) * round);
          if (side === 0 && t === 0) ctx.moveTo(...point);
          else ctx.lineTo(...point);
        }
      }
      ctx.closePath();
    }
  }
  ctx.fill();
  ctx.fillStyle = withAlpha(look.ink, 0.17);
  ctx.beginPath();
  // The light comes from the left, so the side that looks right lies in shade.
  const shaded = spine.nx.reduce((sum, value) => sum + value, 0) > 0;
  if (shaded) traceSpine(ctx, spine, 0.35, 1);
  else traceSpine(ctx, spine, -1, -0.35);
  ctx.fill();
}

// ── Acrobats ────────────────────────────────────────────────────────────────

const UPPER_ARM = 0.18;
const LOWER_ARM = 0.175;
const THIGH = 0.235;
const SHIN = 0.235;
const TORSO = 0.29;
/** Above the ground when someone stands: shoulders where feet can stand */
const SHOULDER = 0.762;

/** Joint of a two-part limb that reaches from `a` to `b`. `side` says to which side it bends. */
function joint(a: Dot, b: Dot, first: number, second: number, side: number): { joint: Dot; end: Dot } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const real = Math.hypot(dx, dy) || 0.001;
  const far = Math.min(real, (first + second) * 0.995);
  const [ux, uy] = [dx / real, dy / real];
  const along = (first * first - second * second + far * far) / (2 * far);
  const out = Math.sqrt(Math.max(0, first * first - along * along)) * side;
  return { joint: [a[0] + ux * along - uy * out, a[1] + uy * along + ux * out], end: [a[0] + ux * far, a[1] + uy * far] };
}

interface Pose {
  hip: Dot;
  /** Which way the body points, 0 is upright, in radians clockwise. */
  lean?: number;
  /** Sideways bow of the body, for a backbend. */
  bow?: number;
  /** Left and right as the viewer sees them on an upright figure */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  elbows?: readonly [number, number];
  knees?: readonly [number, number];
  /** Stands with flat feet; otherwise the toes are stretched. */
  flat?: boolean;
  /** Turn of the head against the body */
  nod?: number;
}

class Acrobat {
  private neck: Dot;
  private up: Dot;
  private arms: { spine: Spine; hand: Dot; from: Dot }[];
  private legs: { spine: Spine; foot: Dot; knee: Dot }[];
  private body: Spine;

  constructor(
    private ctx: Ctx,
    private look: Look,
    readonly suit: Suit,
    private pose: Pose,
  ) {
    const lean = pose.lean ?? 0;
    this.up = [Math.sin(lean), -Math.cos(lean)];
    const [ux, uy] = this.up;
    const across: Dot = [-uy, ux];
    const { hip } = pose;
    this.neck = [hip[0] + ux * TORSO, hip[1] + uy * TORSO];
    const at = (up: number, side: number): Dot => [hip[0] + ux * up + across[0] * side, hip[1] + uy * up + across[1] * side];
    const bow = pose.bow ?? 0;
    this.body = spineOf(at(-0.035, 0), at(TORSO * 0.45, bow), at(TORSO, 0), [0.15, 0.135, 0.122, 0.15, 0.176, 0.12]);
    this.arms = [-1, 1].map((side, i) => {
      const from = at(TORSO - 0.034, side * 0.072);
      const { joint: elbow, end } = joint(from, pose.hands[i], UPPER_ARM, LOWER_ARM, pose.elbows?.[i] ?? side);
      return { spine: spineOf(from, elbow, end, [0.066, 0.062, 0.054, 0.05, 0.04]), hand: end, from };
    });
    this.legs = [-1, 1].map((side, i) => {
      const from = at(0, side * 0.04);
      const { joint: knee, end } = joint(from, pose.feet[i], THIGH, SHIN, pose.knees?.[i] ?? -side);
      return { spine: spineOf(from, knee, end, [0.098, 0.09, 0.07, 0.064, 0.044]), foot: end, knee };
    });
  }

  drawLegs() {
    const { ctx, look, suit } = this;
    for (const [i, { spine, foot, knee }] of this.legs.entries()) {
      clothe(ctx, look, spine, suit);
      // Pointed shoe
      const turn = this.pose.flat === false ? Math.atan2(foot[1] - knee[1], foot[0] - knee[0]) : i === 0 ? Math.PI : 0;
      const down = this.pose.flat === false || i === 1 ? 1 : -1;
      ctx.save();
      ctx.translate(...foot);
      ctx.rotate(turn);
      ctx.scale(1, down);
      ctx.fillStyle = suit.cap;
      ctx.strokeStyle = look.bg;
      ctx.lineWidth = Math.max(0.016, 1.4 / look.pixel);
      ctx.beginPath();
      ctx.moveTo(-0.034, -0.026);
      ctx.bezierCurveTo(0.0, -0.034, 0.05, -0.02, 0.09, -0.036);
      ctx.bezierCurveTo(0.112, -0.044, 0.108, -0.07, 0.092, -0.066);
      ctx.bezierCurveTo(0.13, -0.09, 0.15, -0.03, 0.09, 0.008);
      ctx.bezierCurveTo(0.05, 0.026, 0.0, 0.024, -0.03, 0.022);
      ctx.bezierCurveTo(-0.048, 0.01, -0.046, -0.014, -0.034, -0.026);
      ctx.stroke();
      ctx.fill();
      ctx.restore();
    }
  }

  drawBody() {
    const { ctx, look, suit, body } = this;
    clothe(ctx, look, body, suit);
    ctx.fillStyle = suit.trim;
    if (look.pixel < 60) return;
    for (const at of [0.42, 0.6, 0.78]) {
      const [x, y] = onCloth(body, at, 0);
      ctx.beginPath();
      ctx.arc(x, y, 0.012, 0, TAU);
      ctx.fill();
    }
  }

  drawArm(i: 0 | 1) {
    const { ctx, look, suit } = this;
    const { spine, hand } = this.arms[i];
    clothe(ctx, look, spine, suit);
    // Cuff and hand
    const last = spine.x.length - 1;
    ctx.strokeStyle = suit.trim;
    ctx.lineWidth = 0.02;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(spine.x[last] - spine.nx[last] * 0.024, spine.y[last] - spine.ny[last] * 0.024);
    ctx.lineTo(spine.x[last] + spine.nx[last] * 0.024, spine.y[last] + spine.ny[last] * 0.024);
    ctx.stroke();
    ctx.fillStyle = suit.skin;
    ctx.beginPath();
    ctx.arc(hand[0] + spine.ny[last] * 0.016, hand[1] - spine.nx[last] * 0.016, 0.026, 0, TAU);
    ctx.fill();
  }

  drawArms() {
    this.drawArm(0);
    this.drawArm(1);
  }

  drawHead() {
    const { ctx, look, suit, neck } = this;
    const { ink, bg, pale, pixel } = look;
    ctx.save();
    ctx.translate(...neck);
    ctx.rotate(Math.atan2(this.up[0], -this.up[1]) + (this.pose.nod ?? 0));
    ctx.lineJoin = 'round';
    // Ruff
    const ruff = contrastingColor(suit.first, [suit.trim, pale, ink], 1.4);
    for (const [paint, grow] of [[bg, 0.012], [ruff, 0]] as const) {
      ctx.fillStyle = paint;
      ctx.beginPath();
      for (let i = 0; i < 7; i++) {
        const x = (i / 6 - 0.5) * 0.17;
        const y = -0.012 + (x / 0.085) ** 2 * -0.018;
        ctx.moveTo(x + 0.026 + grow, y);
        ctx.arc(x, y, 0.026 + grow, 0, TAU);
      }
      ctx.fill();
    }
    // Head
    const [cx, cy, r] = [0, -0.092, 0.066];
    ctx.fillStyle = suit.skin;
    ctx.strokeStyle = bg;
    ctx.lineWidth = Math.max(0.014, 1.2 / pixel);
    ctx.beginPath();
    ctx.ellipse(cx, cy, r, r * 1.08, 0, 0, TAU);
    ctx.stroke();
    ctx.fill();
    if (pixel > 45) {
      const mask = contrastingColor(suit.skin, [ink, suit.cap, pale], 2.4);
      ctx.fillStyle = mask;
      ctx.beginPath();
      ctx.moveTo(-0.06, cy - 0.022);
      ctx.quadraticCurveTo(-0.03, cy - 0.036, 0, cy - 0.016);
      ctx.quadraticCurveTo(0.03, cy - 0.036, 0.06, cy - 0.022);
      ctx.quadraticCurveTo(0.058, cy + 0.016, 0.026, cy + 0.016);
      ctx.quadraticCurveTo(0.008, cy + 0.014, 0, cy + 0.002);
      ctx.quadraticCurveTo(-0.008, cy + 0.014, -0.026, cy + 0.016);
      ctx.quadraticCurveTo(-0.058, cy + 0.016, -0.06, cy - 0.022);
      ctx.fill();
      ctx.fillStyle = suit.skin;
      ctx.beginPath();
      ctx.arc(-0.027, cy - 0.006, 0.0095, 0, TAU);
      ctx.arc(0.027, cy - 0.006, 0.0095, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = mask;
      ctx.lineWidth = 0.009;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, cy + 0.018, 0.024, 0.18 * Math.PI, 0.82 * Math.PI);
      ctx.stroke();
    }
    // Cap with horns and bells
    const horns = suit.horns === 2 ? [[-1, 0.13, 0.06], [1, 0.13, 0.06]] : [[-1, 0.13, 0.04], [1, 0.13, 0.04], [0, 0.03, 0.165]];
    const top = cy - 0.034;
    for (const pass of [0, 1]) {
      for (const [k, [dir, out, rise]] of horns.entries()) {
        const s = dir === 0 ? 1 : dir;
        ctx.beginPath();
        if (dir === 0) {
          ctx.moveTo(-0.045, top);
          ctx.quadraticCurveTo(-0.03, top - 0.09, out, top - rise + 0.03);
          ctx.quadraticCurveTo(0.03, top - 0.05, 0.045, top);
        } else {
          ctx.moveTo(-0.004 * s, top + 0.004);
          ctx.bezierCurveTo(0.002 * s, top - 0.115, 0.1 * s, top - 0.13, out * s, top - rise * 0.4 + 0.03);
          ctx.bezierCurveTo(0.1 * s, top - 0.035, 0.08 * s, top - 0.03, 0.066 * s, top + 0.012);
        }
        ctx.closePath();
        if (pass === 0) {
          ctx.strokeStyle = bg;
          ctx.lineWidth = Math.max(0.018, 1.6 / pixel);
          ctx.stroke();
          continue;
        }
        ctx.fillStyle = k === 0 ? suit.first : k === 1 ? suit.second : suit.cap;
        ctx.fill();
        ctx.fillStyle = look.gold;
        ctx.beginPath();
        ctx.arc(out * s, dir === 0 ? top - rise + 0.022 : top - rise * 0.4 + 0.04, 0.018, 0, TAU);
        ctx.fill();
      }
    }
    ctx.strokeStyle = contrastingColor(suit.skin, [suit.cap, suit.trim, ink], 1.4);
    ctx.lineWidth = 0.022;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-0.06, top + 0.008);
    ctx.quadraticCurveTo(0, top - 0.018, 0.06, top + 0.008);
    ctx.stroke();
    ctx.restore();
  }

  draw() {
    this.drawLegs();
    this.drawBody();
    this.drawArms();
    this.drawHead();
  }
}

// ── Props ───────────────────────────────────────────────────────────────────

function circle(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

/** Large ball with bent bands and a star */
function bigBall(ctx: Ctx, look: Look, x: number, y: number, r: number, first: string, second: string, turn: number) {
  circle(ctx, look.bg, x, y, r + 0.014);
  circle(ctx, first, x, y, r);
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.clip();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.fillStyle = second;
  for (const [a, b] of [[-1.02, -0.52], [-0.02, 0.5]]) {
    ctx.beginPath();
    ctx.ellipse(0, 0, Math.abs(a) * r, r * 1.02, 0, TAU / 4, (TAU * 3) / 4, a > 0);
    ctx.ellipse(0, 0, Math.abs(b) * r, r * 1.02, 0, (TAU * 3) / 4, TAU / 4, b < 0);
    ctx.fill();
  }
  star(ctx, look.pale, 0.5 * r, -0.28 * r, r * 0.3, 0.2);
  ctx.rotate(-turn);
  ctx.fillStyle = withAlpha(look.ink, 0.2);
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.1, -0.5, 2.2);
  ctx.arc(-r * 0.34, -r * 0.34, r * 1.1, 1.9, -0.2, true);
  ctx.fill();
  ctx.restore();
}

function star(ctx: Ctx, color: string, x: number, y: number, r: number, turn: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const out = i % 2 === 0 ? r : r * 0.46;
    ctx.lineTo(x + Math.sin((i / 10) * TAU + turn) * out, y - Math.cos((i / 10) * TAU + turn) * out);
  }
  ctx.closePath();
  ctx.fill();
}

/** A round pedestal, `top` above the floor */
function drum(ctx: Ctx, look: Look, x: number, w: number, top: number, first: string, second: string) {
  const [half, foot] = [w * 0.42, w * 0.5];
  const shape = () => {
    ctx.beginPath();
    ctx.moveTo(x - half, -top);
    ctx.lineTo(x + half, -top);
    ctx.lineTo(x + foot, 0);
    ctx.lineTo(x - foot, 0);
    ctx.closePath();
  };
  ctx.strokeStyle = look.bg;
  ctx.lineWidth = 0.028;
  shape();
  ctx.stroke();
  ctx.fillStyle = first;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = second;
  ctx.beginPath();
  const n = 5;
  for (let i = 0; i < n; i++) {
    const at = (k: number, wide: number) => x - Math.cos((Math.max(0, Math.min(n, k)) / n) * Math.PI) * wide;
    ctx.moveTo(at(i, half), -top);
    ctx.lineTo(at(i + 1, half), -top);
    ctx.lineTo(at(i + 0.5, foot), 0);
    ctx.closePath();
  }
  ctx.fill();
  ctx.fillStyle = withAlpha(look.ink, 0.18);
  ctx.fillRect(x + half * 0.45, -top, w, top);
  ctx.restore();
  ctx.fillStyle = look.gold;
  for (const [y, wide] of [[-top - 0.012, half + 0.02], [-0.03, foot + 0.02]]) {
    ctx.beginPath();
    ctx.roundRect(x - wide, y, wide * 2, 0.034, 0.012);
    ctx.fill();
  }
}

function hoop(ctx: Ctx, look: Look, color: string, x: number, y: number, r: number) {
  for (const [paint, width] of [[look.bg, 0.046], [color, 0.024]] as const) {
    ctx.strokeStyle = paint;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.stroke();
  }
}

function club(ctx: Ctx, look: Look, color: string, x: number, y: number, turn: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-0.01, 0.11);
  ctx.bezierCurveTo(-0.012, 0.03, -0.034, 0, -0.03, -0.06);
  ctx.bezierCurveTo(-0.026, -0.11, 0.026, -0.11, 0.03, -0.06);
  ctx.bezierCurveTo(0.034, 0, 0.012, 0.03, 0.01, 0.11);
  ctx.fill();
  circle(ctx, look.gold, 0, 0.11, 0.017);
  ctx.fillStyle = contrastingColor(color, [look.pale, look.ink], 1.5);
  ctx.fillRect(-0.028, -0.03, 0.056, 0.02);
  ctx.restore();
}

/** Things in the air between two hands */
function juggle(ctx: Ctx, look: Look, left: Dot, right: Dot, high: number, kind: number, tint: number) {
  const count = 3 + Math.round(look.props * 3);
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    const x = left[0] + (right[0] - left[0]) * t + (t - 0.5) * 0.12;
    const y = left[1] + (right[1] - left[1]) * t - 4 * high * t * (1 - t) - 0.05;
    const color = pick(look.brights, (tint + i * 0.31) % 1);
    if (kind < 0.5) circle(ctx, color, x, y, 0.036);
    else club(ctx, look, color, x, y, (t - 0.5) * 3.4);
  }
}

function parasol(ctx: Ctx, look: Look, hand: Dot, first: string, second: string, turn: number) {
  ctx.save();
  ctx.translate(...hand);
  ctx.rotate(turn);
  ctx.strokeStyle = contrastingColor(look.bg, [look.gold, look.ink, look.pale], 1.4);
  ctx.lineWidth = 0.014;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, 0.07);
  ctx.lineTo(0, -0.34);
  ctx.stroke();
  for (let i = 0; i < 5; i++) {
    const [a, b] = [i / 5, (i + 1) / 5].map((t) => -Math.cos(t * Math.PI) * 0.21);
    ctx.fillStyle = i % 2 === 0 ? first : second;
    ctx.beginPath();
    ctx.moveTo(0, -0.33);
    ctx.quadraticCurveTo(a * 0.95, -0.3, a, -0.18);
    ctx.quadraticCurveTo((a + b) / 2, -0.215, b, -0.18);
    ctx.quadraticCurveTo(b * 0.95, -0.3, 0, -0.33);
    ctx.fill();
  }
  ctx.restore();
}

// ── Formations ──────────────────────────────────────────────────────────────

interface Turn {
  ctx: Ctx;
  look: Look;
  /** Height of the stage in acrobats */
  room: number;
  /** A new costume, never the one before */
  suit: () => Suit;
  rand: Rand;
  /** Eight random numbers for props and small changes */
  roll: number[];
}

const stand = (x: number, y: number, hands: readonly [Dot, Dot], spread = 0.095): Pose => ({ hip: [x, y - Math.sqrt((THIGH + SHIN) ** 2 - (spread - 0.04) ** 2) * 0.985], hands, feet: [[x - spread, y], [x + spread, y]], flat: true });
const spreadArms = (x: number, y: number, rise: number): [Dot, Dot] => [[x - 0.37, y - SHOULDER - rise], [x + 0.37, y - SHOULDER - rise]];

/** Rows of people on each other's shoulders; everyone holds the ankles above. */
function pyramid(turn: Turn, base: number, levels: number) {
  const { ctx, look, suit, roll } = turn;
  const pitch = 0.36;
  const people: { x: number; y: number; level: number; i: number }[] = [];
  for (let level = 0; level < levels; level++) for (let i = 0; i < Math.max(1, base - level); i++) people.push({ x: (i - (Math.max(1, base - level) - 1) / 2) * pitch, y: -level * SHOULDER, level, i });
  const single = base === 1;
  const last = levels - 1;
  const built = people.map(({ x, y, level, i }) => {
    const count = Math.max(1, base - level);
    const top = level === last;
    const ankle = (px: number): Dot => [px, y - SHOULDER - 0.1];
    const free: [Dot, Dot] = [[x - 0.34, y - SHOULDER + 0.02 - roll[level] * 0.12], [x + 0.34, y - SHOULDER + 0.02 - roll[level + 1] * 0.12]];
    const hands: [Dot, Dot] = top ? [[x - 0.27, y - SHOULDER - 0.12], [x + 0.27, y - SHOULDER - 0.12]] : single ? [ankle(x - 0.092), ankle(x + 0.092)] : [i > 0 ? ankle(x - 0.092) : free[0], i < count - 1 ? ankle(x + 0.092) : free[1]];
    return new Acrobat(ctx, look, suit(), { ...stand(x, y, hands), elbows: [-1, 1], nod: (roll[(i + level * 2) % 8] - 0.5) * 0.16 });
  });
  for (let level = 0; level < levels; level++) {
    const row = built.filter((_, k) => people[k].level === level);
    const below = built.filter((_, k) => people[k].level === level - 1);
    for (const one of row) one.drawLegs();
    // Hands close round the ankles that were just drawn.
    for (const one of below) one.drawArms();
    for (const one of row) {
      one.drawBody();
      one.drawHead();
    }
  }
  for (const [k, one] of built.entries()) if (people[k].level === last) one.drawArms();
  const topY = -last * SHOULDER;
  juggle(ctx, look, [-0.27, topY - SHOULDER - 0.14], [0.27, topY - SHOULDER - 0.14], 0.34, roll[4], roll[5]);
  if (!single) {
    for (const side of [-1, 1]) {
      if (roll[side < 0 ? 6 : 7] > look.props) continue;
      const x = side * ((base - 1) * pitch * 0.5 + 0.34);
      club(ctx, look, pick(look.brights, roll[side < 0 ? 6 : 7]), x + side * 0.01, -SHOULDER - 0.13, side * 0.2);
    }
  }
}

/** One stands on a ball, one stands upside down on their hands. */
function handToHand({ ctx, look, suit, roll }: Turn, onBall: boolean) {
  const r = 0.27;
  const y = onBall ? -r * 2 + 0.01 : 0;
  if (onBall) bigBall(ctx, look, 0, -r, r, pick(look.brights, roll[0]), look.pale, roll[1] * TAU);
  const spread = onBall ? 0.06 : 0.12;
  const grip = y - SHOULDER - 0.3;
  const lower = new Acrobat(ctx, look, suit(), { ...stand(0, y, [[-0.1, grip], [0.1, grip]], spread), elbows: [-1, 1] });
  const hipY = grip - 0.335 - TORSO + 0.034;
  const open = roll[2] < 0.5;
  const upper = new Acrobat(ctx, look, suit(), {
    hip: [0, hipY],
    lean: Math.PI,
    hands: [[0.1, grip - 0.02], [-0.1, grip - 0.02]],
    feet: open ? [[0.42, hipY - 0.14], [-0.42, hipY - 0.14]] : [[0.05, hipY - 0.465], [-0.2, hipY - 0.32]],
    knees: open ? [1, -1] : [1, 1],
    elbows: [1, -1],
    flat: false,
  });
  lower.drawLegs();
  lower.drawBody();
  lower.drawHead();
  upper.drawLegs();
  upper.drawBody();
  upper.drawHead();
  lower.drawArms();
  upper.drawArms();
  if (open && roll[3] < look.props) for (const side of [-1, 1]) hoop(ctx, look, pick(look.brights, roll[4 + (side + 1) / 2]), side * 0.4, hipY - 0.03, 0.12);
}

/** Two carry a third who lies stretched out between them, and someone small stands on top. */
function livingBridge({ ctx, look, suit, roll }: Turn) {
  const lift = -SHOULDER - 0.31;
  const [ax, bx] = [-0.42, 0.42];
  const carriers = [ax, bx].map((x) => new Acrobat(ctx, look, suit(), { ...stand(x, 0, [[x - 0.09, lift], [x + 0.09, lift]], 0.11), elbows: [-1, 1] }));
  const y = lift - 0.06;
  const flyer = new Acrobat(ctx, look, suit(), { hip: [0.02, y], lean: -Math.PI / 2, hands: [[-0.62, y + 0.02], [-0.6, y - 0.12]], feet: [[0.49, y + 0.02], [0.49, y - 0.03]], knees: [1, 1], elbows: [1, -1], flat: false, nod: 0.5 });
  for (const one of carriers) one.draw();
  flyer.drawLegs();
  flyer.drawBody();
  flyer.drawArms();
  flyer.drawHead();
  for (const one of carriers) one.drawArms();
  ctx.save();
  ctx.translate(0.1, y - 0.072);
  ctx.scale(0.86, 0.86);
  const small = new Acrobat(ctx, look, suit(), { ...stand(0, 0, spreadArms(0, 0, 0.08), 0.07), elbows: [-1, 1] });
  small.draw();
  parasol(ctx, look, [0.37, -SHOULDER - 0.1], pick(look.brights, roll[2]), look.pale, 0.12);
  if (roll[3] < look.props) bigBall(ctx, look, -0.37, -SHOULDER - 0.2, 0.075, pick(look.brights, roll[4]), look.pale, roll[5] * 6);
  ctx.restore();
}

/** A backbend makes the arch, a friend stands on it. */
function backbend({ ctx, look, suit, roll }: Turn) {
  const arch = new Acrobat(ctx, look, suit(), { hip: [0.11, -0.44], lean: -Math.PI / 2 - 0.12, bow: 0.05, hands: [[-0.33, -0.02], [-0.25, -0.02]], feet: [[0.32, 0], [0.4, 0]], knees: [-1, -1], elbows: [1, 1], flat: true, nod: -0.7 });
  arch.draw();
  const upper = new Acrobat(ctx, look, suit(), { ...stand(-0.02, -0.5, [[-0.28, -0.5 - SHOULDER - 0.1], [0.24, -0.5 - SHOULDER - 0.1]], 0.08), elbows: [-1, 1] });
  upper.draw();
  juggle(ctx, look, [-0.28, -0.52 - SHOULDER - 0.1], [0.24, -0.52 - SHOULDER - 0.1], 0.42, roll[1], roll[2]);
}

function ropes(ctx: Ctx, look: Look, room: number, xs: readonly number[], y: number) {
  ctx.strokeStyle = contrastingColor(look.bg, [look.gold, look.ink, look.pale], 1.4);
  ctx.lineWidth = Math.max(0.014, 1 / look.pixel);
  ctx.beginPath();
  for (const x of xs) {
    ctx.moveTo(x, -room);
    ctx.lineTo(x, y);
  }
  ctx.stroke();
}

/** Splits on the rings, and a juggler on a drum below */
function rings({ ctx, look, suit, room, roll }: Turn) {
  const y = -Math.min(room - 0.62, 2.25);
  const wide = 0.2;
  ropes(ctx, look, room, [-wide, wide], y - 0.075);
  for (const x of [-wide, wide]) hoop(ctx, look, look.gold, x, y, 0.07);
  const hip: Dot = [0, y + 0.07 + 0.3 + TORSO];
  const flyer = new Acrobat(ctx, look, suit(), { hip, hands: [[-wide, y + 0.075], [wide, y + 0.075]], feet: [[-0.45, hip[1] + 0.02], [0.45, hip[1] + 0.02]], knees: [1, -1], elbows: [-1, 1], flat: false });
  flyer.draw();
  drum(ctx, look, 0, 0.5, 0.27, pick(look.brights, roll[0]), look.pale);
  const seated = new Acrobat(ctx, look, suit(), { hip: [0, -0.33], hands: [[-0.25, -0.62], [0.25, -0.62]], feet: [[-0.17, -0.03], [0.17, -0.03]], knees: [1, -1], elbows: [-1, 1], flat: true });
  seated.draw();
  if (roll[3] < look.props + 0.2) for (const side of [-1, 1]) bigBall(ctx, look, side * 0.25, -0.72, 0.066, pick(look.brights, roll[4 + (side + 1) / 2]), look.pale, roll[2] * 6);
}

/** One hangs by the knees from a trapeze and holds another by the hands. */
function trapeze({ ctx, look, suit, room, roll }: Turn) {
  const y = -Math.min(room - 0.42, 2.5);
  ropes(ctx, look, room, [-0.2, 0.2], y);
  const hip: Dot = [0, y + 0.19];
  const catcher = new Acrobat(ctx, look, suit(), { hip, lean: Math.PI, hands: [[0.06, hip[1] + TORSO + 0.31], [-0.06, hip[1] + TORSO + 0.31]], feet: [[0.12, y + 0.17], [-0.12, y + 0.17]], knees: [-1, 1], elbows: [1, -1], flat: false });
  const grip = hip[1] + TORSO + 0.3;
  const low = grip + 0.33 + TORSO - 0.034;
  const swing = roll[0] < 0.5 ? -1 : 1;
  const flyer = new Acrobat(ctx, look, suit(), { hip: [swing * 0.05, low], lean: -swing * 0.12, hands: [[-0.06, grip], [0.06, grip]], feet: [[swing * 0.3 - 0.03, low + 0.34], [swing * 0.2 + 0.03, low + 0.42]], knees: [-swing, -swing], elbows: [-1, 1], flat: false });
  ctx.strokeStyle = look.gold;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.03;
  catcher.drawBody();
  ctx.beginPath();
  ctx.moveTo(-0.24, y);
  ctx.lineTo(0.24, y);
  ctx.strokeStyle = look.gold;
  ctx.lineWidth = 0.032;
  ctx.stroke();
  catcher.drawLegs();
  catcher.drawHead();
  flyer.drawLegs();
  flyer.drawBody();
  flyer.drawHead();
  catcher.drawArms();
  flyer.drawArms();
  if (low + 0.46 < -0.3) bigBall(ctx, look, -swing * 0.12, -0.17, 0.17, pick(look.brights, roll[3]), look.pale, roll[4] * TAU);
}

/** A ride on one wheel with something in the air */
function unicycle({ ctx, look, suit, roll }: Turn) {
  const r = 0.2;
  const hub = -r - 0.012;
  const turn = roll[0] * TAU;
  const pedal = (k: number): Dot => [0.085 * Math.cos(turn + k * Math.PI), hub + 0.085 * Math.sin(turn + k * Math.PI)];
  const seat = -0.63;
  hoop(ctx, look, contrastingColor(look.bg, [look.ink, look.pale], 1.8), 0, hub, r);
  ctx.strokeStyle = contrastingColor(look.bg, [look.gold, look.ink], 1.4);
  ctx.lineWidth = 0.008;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    ctx.moveTo(0, hub);
    ctx.lineTo(Math.cos(turn + (i / 8) * TAU) * r, hub + Math.sin(turn + (i / 8) * TAU) * r);
  }
  ctx.stroke();
  const rider = new Acrobat(ctx, look, suit(), { hip: [0, seat - 0.02], hands: [[-0.27, seat - 0.34], [0.27, seat - 0.34]], feet: [pedal(0)[0] < 0 ? pedal(0) : pedal(1), pedal(0)[0] < 0 ? pedal(1) : pedal(0)], knees: [1, -1], elbows: [-1, 1], flat: true });
  ctx.strokeStyle = look.gold;
  ctx.lineWidth = 0.028;
  ctx.beginPath();
  ctx.moveTo(0, hub);
  ctx.lineTo(0, seat + 0.03);
  ctx.moveTo(...pedal(0));
  ctx.lineTo(...pedal(1));
  ctx.stroke();
  rider.draw();
  juggle(ctx, look, [-0.27, seat - 0.38], [0.27, seat - 0.38], 0.62, roll[1], roll[2]);
}

/** Width in acrobats, and how to draw it */
const FORMATIONS: readonly (readonly [number, (turn: Turn) => void])[] = [
  [1.62, (turn) => pyramid(turn, 3, 3)],
  [0.92, (turn) => trapeze(turn)],
  [0.86, (turn) => pyramid(turn, 1, 3)],
  [1.62, (turn) => livingBridge(turn)],
  [0.98, (turn) => handToHand(turn, true)],
  [1.06, (turn) => rings(turn)],
  [1.2, (turn) => pyramid(turn, 2, 2)],
  [0.96, (turn) => backbend(turn)],
  [0.86, (turn) => unicycle(turn)],
  [0.98, (turn) => handToHand(turn, false)],
];

// scheme-mode: semantic — every acrobat wears two foreground colours, the warmest yellow trims the stage
export const harlequinAcrobatTowers: PatternGenerator = {
  name: 'harlequin-acrobat-towers',
  displayName: 'Harlequin Acrobat Towers',
  description:
    'Acrobats in diamond suits stand on one another\'s shoulders in towers and pyramids, make bridges, balance on balls, ride a unicycle, juggle and hang from rings and a trapeze on a circus stage. Harlequin, jester, commedia dell\'arte, circus troupe, argyle.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const diamondSize = getParam(options, paramDefs, 'diamondSize');
    const props = getParam(options, paramDefs, 'props');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.35);
    const brights = strong.length > 0 ? strong : withoutColor(fgColors, bg);
    const unit = Math.min(width, height) / granularity;
    const tall = TALL * figureSize;
    const look: Look = {
      bg,
      ink,
      pale,
      gold: nearestHue(brights, 45),
      brights,
      skins: hasWarmth(fgColors) ? ['#f3cfae', '#d29a6e', '#9a6443'] : [lerpColor(brights[0], pale, 0.8), lerpColor(brights[0], pale, 0.62)],
      pixel: tall * unit,
      // Small figures wear fewer, larger diamonds.
      diamond: diamondSize * Math.max(1, 3.8 / (0.05 * tall * unit)),
      props,
    };

    const place = forkPlaces(rand);
    const visible = pictureTest({ width, height }, { unit });
    const [shiftX, shiftY, tint] = rolls(place(0), 3);
    const halfX = width / 2 / unit;
    const halfY = height / 2 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // The backdrop is one large, faint argyle.
    const [dw, dh] = [0.17, 0.27];
    ctx.fillStyle = lerpColor(bg, pick(brights, tint), 0.1);
    ctx.beginPath();
    for (let j = -Math.ceil(halfY / dh) - 1; j <= Math.ceil(halfY / dh) + 1; j++) {
      for (let i = -Math.ceil(halfX / dw / 2) - 1; i <= Math.ceil(halfX / dw / 2) + 1; i++) {
        const [x, y] = [(i * 2 + (j & 1)) * dw, j * dh];
        ctx.moveTo(x, y - dh);
        ctx.lineTo(x + dw, y);
        ctx.lineTo(x, y + dh);
        ctx.lineTo(x - dw, y);
        ctx.closePath();
      }
    }
    ctx.fill();

    const floorHigh = 0.075;
    const rows = Math.ceil(halfY / STAGE) + 1;
    const drawRow = (row: number) => {
      const floor = (row + 0.46 + (shiftY - 0.5) * 0.12) * STAGE;
      if (floor + floorHigh + 0.1 < -halfY || floor - STAGE > halfY) return;
      const order = FORMATIONS.map((_, i) => ({ i, at: place(1, row, i)() })).sort((a, b) => a.at - b.at).map(({ i }) => i);
      const drawOne = (k: number, x: number) => {
        const random = place(2, row, k);
        const roll = rolls(random, 8);
        if (!visible(x, floor - STAGE / 2, 0.55)) return;
        let worn = Math.floor(roll[6] * 97);
        const suit = (): Suit => {
          const [jump, other, skin, horns] = rolls(random, 4);
          worn += 1 + (jump < 0.25 ? 1 : 0);
          const first = brights[worn % brights.length];
          const rest = withoutColor(brights, first);
          const second = contrastingColor(first, [pick([pale, ...rest], other), pale, bg, ink], 1.55);
          return { first, second, trim: contrastingColor(first, [look.gold, pale, ink], 1.3), cap: pick(rest, (other * 7) % 1), skin: pick(look.skins, skin), horns: horns < 0.5 ? 2 : 3 };
        };
        ctx.save();
        ctx.translate(x, floor);
        ctx.scale(roll[7] < 0.5 ? -tall : tall, tall);
        FORMATIONS[order[mod(k, order.length)]][1]({ ctx, look, room: (STAGE - floorHigh) / tall, suit, rand: random, roll });
        ctx.restore();
      };
      // Bunting behind the acrobats
      const top = floor - STAGE + floorHigh;
      const flag = 0.115;
      const line = contrastingColor(bg, [look.gold, ink, pale], 1.4);
      for (let i = Math.floor(-halfX / flag) - 1; i <= halfX / flag + 1; i++) {
        const sag = (at: number) => top + 0.035 + Math.sin((mod(at, 9) / 9) * Math.PI) * 0.05;
        const [y0, y1] = [sag(i), sag(i + 0.999)];
        ctx.fillStyle = [...brights, pale][mod(i + row * 2, brights.length + 1)];
        ctx.beginPath();
        ctx.moveTo(i * flag + 0.01, y0);
        ctx.lineTo((i + 1) * flag - 0.01, y1);
        ctx.lineTo((i + 0.5) * flag, (y0 + y1) / 2 + 0.095);
        ctx.fill();
        ctx.strokeStyle = line;
        ctx.lineWidth = 0.005;
        ctx.beginPath();
        ctx.moveTo(i * flag, y0);
        ctx.lineTo((i + 1) * flag, y1);
        ctx.stroke();
      }
      // Confetti
      for (let i = Math.floor(-halfX / 0.13) - 1; i <= halfX / 0.13 + 1; i++) {
        for (let j = 0; j < 7; j++) {
          const [there, dx, dy, color, size, spin] = rolls(place(3, row, i, j), 6);
          if (there > props * 0.42) continue;
          const [x, y, s] = [(i + dx) * 0.13, top + 0.14 + (j + dy) * 0.105, 0.008 + size * 0.009];
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(spin * TAU);
          ctx.fillStyle = pick(brights, color);
          ctx.beginPath();
          for (const [a, b] of [[0, -1.5], [1, 0], [0, 1.5], [-1, 0]]) ctx.lineTo(a * s, b * s);
          ctx.fill();
          ctx.restore();
        }
      }
      // Stage
      const board = brights[mod(row + Math.floor(tint * 31), brights.length)];
      ctx.fillStyle = board;
      ctx.fillRect(-halfX - 0.1, floor, halfX * 2 + 0.2, floorHigh);
      ctx.fillStyle = contrastingColor(board, [pale, ink], 1.6);
      ctx.beginPath();
      for (let i = Math.floor(-halfX / 0.09) - 1; i <= halfX / 0.09 + 1; i++) {
        const x = i * 0.09;
        ctx.moveTo(x, floor + 0.016);
        ctx.lineTo(x + 0.03, floor + floorHigh / 2 + 0.002);
        ctx.lineTo(x, floor + floorHigh - 0.012);
        ctx.lineTo(x - 0.03, floor + floorHigh / 2 + 0.002);
        ctx.closePath();
      }
      ctx.fill();
      ctx.fillStyle = look.gold;
      ctx.fillRect(-halfX - 0.1, floor - 0.006, halfX * 2 + 0.2, 0.014);
      ctx.fillRect(-halfX - 0.1, floor + floorHigh - 0.006, halfX * 2 + 0.2, 0.01);

      // Both ways from the middle, so a wider canvas only adds to the ends.
      const wide = (k: number) => FORMATIONS[order[mod(k, order.length)]][0] * tall;
      const start = (shiftX + place(5, row)() - 1) * 0.6;
      for (let k = 0, x = start; x < halfX + 0.6; x += wide(k), k++) drawOne(k, x + wide(k) / 2);
      for (let k = -1, x = start; x > -halfX - 0.6; x -= wide(k), k--) drawOne(k, x - wide(k) / 2);
    };
    for (let row = -rows; row <= rows; row++) drawRow(row);
    ctx.restore();
  },
};
