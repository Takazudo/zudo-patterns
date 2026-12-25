import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'globeSize', label: 'Globe Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ballSize', label: 'Gumball Size', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spill', label: 'Spilled Gumballs', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** From one counter down to the next, in shares of the canvas's short side. */
const ROW = 0.94;
/** Room for one machine */
const SLOT = 0.46;
const BALL = 0.0275;
/** Height of the counter's top and front, as seen */
const TOP = 0.075;
const FRONT = 0.065;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  metal: string;
  gold: string;
  brights: string[];
  sweets: string[];
  /** Pixels per unit */
  unit: number;
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** A smooth closed line through the points. */
function traceBlob(ctx: Ctx, points: readonly Dot[]) {
  const n = points.length;
  ctx.moveTo(...points[0]);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  ctx.closePath();
}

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
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceBlob(ctx, points), rim);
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
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, r, from, to);
    ctx.stroke();
  }
}

// ── Gumballs ────────────────────────────────────────────────────────────────

interface Ball {
  x: number;
  y: number;
  r: number;
  /** Picks the colour, 0 to 1 */
  tint: number;
}

/** Glass about (0, 0): an ellipse, or a box with round corners. */
interface Glass {
  rx: number;
  ry: number;
  box: boolean;
}

/** Let balls drop into a glass until they lie still. `level` is the filled share of its height. */
function settle(rand: Rand, { rx, ry, box }: Glass, radius: number, level: number): Ball[] {
  const area = box ? 4 * rx * ry * level : Math.PI * rx * ry * (level < 0.5 ? level : level * 1.12 - 0.1);
  const count = Math.max(6, Math.min(170, Math.round((area * 0.8) / (Math.PI * radius * radius))));
  const wide = radius * 2.02;
  const balls: Ball[] = [];
  // Start in loose rows from the bottom up.
  for (let row = 0; balls.length < count && row < 60; row++) {
    const y = ry - radius - row * wide * 0.88;
    const half = box ? rx : rx * Math.sqrt(Math.max(0, 1 - (y / ry) ** 2));
    const fits = Math.max(1, Math.floor((half * 2) / wide));
    for (let i = 0; i < fits && balls.length < count; i++) {
      const [a, b, size, tint] = rolls(rand, 4);
      balls.push({
        x: (i - (fits - 1) / 2 + (row % 2) * 0.35) * wide + (a - 0.5) * radius * 0.7,
        y: y + (b - 0.5) * radius * 0.5,
        r: radius * (0.93 + size * 0.14),
        tint,
      });
    }
  }
  for (let round = 0; round < 46; round++) {
    const fall = radius * (round < 34 ? 0.09 : 0.02);
    for (const ball of balls) ball.y += fall;
    balls.sort((p, q) => p.y - q.y);
    for (let i = 0; i < balls.length; i++) {
      const p = balls[i];
      for (let j = i + 1; j < balls.length; j++) {
        const q = balls[j];
        const dy = q.y - p.y;
        if (dy > radius * 2.2) break;
        const dx = q.x - p.x;
        const reach = p.r + q.r;
        const square = dx * dx + dy * dy;
        if (square >= reach * reach || square === 0) continue;
        const far = Math.sqrt(square);
        const push = ((reach - far) / far) * 0.5;
        p.x -= dx * push;
        p.y -= dy * push;
        q.x += dx * push;
        q.y += dy * push;
      }
    }
    for (const ball of balls) {
      if (box) {
        ball.x = Math.max(-rx + ball.r, Math.min(rx - ball.r, ball.x));
        ball.y = Math.min(ry - ball.r, ball.y);
      } else {
        const [ax, ay] = [rx - ball.r, ry - ball.r];
        const far = Math.hypot(ball.x / ax, ball.y / ay);
        if (far > 1) {
          ball.x /= far;
          ball.y /= far;
        }
      }
    }
  }
  return balls;
}

/** Many balls at once: one path per colour keeps this fast. */
function drawBalls(ctx: Ctx, look: Look, balls: readonly Ball[], turn: number, pixel: number) {
  const { sweets } = look;
  const groups = sweets.map(() => [] as Ball[]);
  for (const ball of balls) groups[mod(Math.floor(ball.tint * 97) + Math.floor(turn * 13), sweets.length)].push(ball);
  const rounds = (list: readonly Ball[], grow: number, dx = 0, dy = 0) => {
    ctx.beginPath();
    for (const { x, y, r } of list) {
      ctx.moveTo(x + dx * r + r * grow, y + dy * r);
      ctx.arc(x + dx * r, y + dy * r, r * grow, 0, TAU);
    }
  };
  const small = (balls[0]?.r ?? 0) * pixel < 3.2;
  for (const [i, group] of groups.entries()) {
    if (group.length === 0) continue;
    const color = sweets[i];
    if (small) {
      ctx.fillStyle = color;
      rounds(group, 1.02);
      ctx.fill();
      continue;
    }
    ctx.fillStyle = deep(look, color, 0.62);
    rounds(group, 1.03);
    ctx.fill();
    ctx.fillStyle = deep(look, color, 0.24);
    rounds(group, 0.9);
    ctx.fill();
    ctx.fillStyle = color;
    rounds(group, 0.74, -0.1, -0.12);
    ctx.fill();
  }
  ctx.fillStyle = light(look, sweets[0], 0.92);
  rounds(balls, small ? 0.3 : 0.2, -0.36, -0.4);
  ctx.fill();
}

// ── Capsules with a toy inside, one unit across ─────────────────────────────

const TOYS: readonly ((pen: Pen, color: string) => void)[] = [
  (pen, color) => pen.facet(color, ...Array.from({ length: 10 }, (_, i) => [Math.sin((i / 10) * TAU) * (i % 2 ? 0.12 : 0.27), -Math.cos((i / 10) * TAU) * (i % 2 ? 0.12 : 0.27)] as const)),
  (pen, color) => {
    pen.arc(pen.look.gold, 0.06, 0, 0.06, 0.15, 0, TAU);
    pen.poly(color, [[-0.12, -0.14], [0, -0.26], [0.12, -0.14], [0, -0.02]], 0.03);
  },
  (pen, color) => {
    // Small dinosaur
    pen.blob(color, [[-0.28, 0.1], [-0.1, -0.05], [0.04, -0.1], [0.08, -0.26], [0.24, -0.26], [0.22, -0.12], [0.14, 0.06], [0.0, 0.14]], 0.03);
    for (const x of [-0.04, 0.08]) pen.line(color, 0.07, [x, 0.08], [x, 0.2]);
    pen.disc(pen.look.ink, 0.17, -0.2, 0.022);
  },
  (pen, color) => {
    pen.disc(color, -0.09, -0.06, 0.125);
    pen.disc(color, 0.09, -0.06, 0.125);
    pen.facet(color, [-0.21, -0.01], [0.21, -0.01], [0, 0.24]);
  },
];

function drawCapsule(pen: Pen, color: string, toy: string, kind: number) {
  const { ctx, look } = pen;
  pen.ball(lerpColor(look.pale, look.bg, 0.2), 0, 0, 0.5, 0.5, 0, 0.055);
  TOYS[kind % TOYS.length](pen, toy);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.5, 0, TAU);
  ctx.clip();
  pen.flat(color, -0.6, 0.12, 1.2, 0.6);
  pen.flat(light(look, color, 0.45), -0.6, 0.12, 1.2, 0.055);
  pen.disc(withAlpha(look.ink, 0.16), 0.34, 0.36, 0.4, 0.3);
  ctx.restore();
  pen.arc(look.pale, 0.055, 0, 0, 0.37, Math.PI * 1.08, Math.PI * 1.36);
}

// ── Machines. They stand at (0, 0). ─────────────────────────────────────────

interface Body {
  color: string;
  trim: string;
}

/** A turned shape: half widths at given heights, with light on the left and shade on the right. */
function turned(pen: Pen, color: string, profile: readonly Dot[], rim = 0.011) {
  const { look } = pen;
  const side = (sign: number, part: number): Dot[] => profile.map(([half, y]) => [half * sign * part, y] as const);
  pen.poly(color, [...side(-1, 1), ...side(1, 1).reverse()], rim);
  pen.facet(deep(look, color, 0.24), ...side(1, 0.42), ...side(1, 1).reverse());
  pen.facet(light(look, color, 0.42), ...side(-1, 0.72), ...side(-1, 0.52).reverse());
}

/** Plate with a coin slot and a handle to turn, and a chute with a flap below it. */
function mechanism(pen: Pen, y: number, size: number, turn: number, trim: string, chute: number) {
  const { ctx, look } = pen;
  pen.ball(look.metal, 0, y, size, size, 0, 0.01);
  pen.disc(light(look, look.metal, 0.55), -size * 0.15, y - size * 0.18, size * 0.66);
  pen.disc(look.metal, 0, y, size * 0.6);
  ctx.save();
  ctx.translate(0, y);
  ctx.rotate(turn);
  pen.box(trim, -size * 0.86, -size * 0.2, size * 1.72, size * 0.4, size * 0.2, 0.009);
  pen.ball(light(look, trim, 0.4), 0, 0, size * 0.27, size * 0.27, 0, 0.007);
  ctx.restore();
  // Chute with its flap open
  const w = size * 1.05;
  pen.box(look.ink, -w, chute - w * 0.55, w * 2, w * 1.15, w * 0.3, 0.01);
  pen.poly(look.metal, [[-w * 0.9, chute - w * 0.5], [w * 0.9, chute - w * 0.5], [w * 1.12, chute - w * 0.02], [-w * 1.12, chute - w * 0.02]], 0.009);
  pen.facet(light(look, look.metal, 0.6), [-w * 0.8, chute - w * 0.42], [w * 0.3, chute - w * 0.42], [w * 0.3, chute - w * 0.28], [-w * 0.86, chute - w * 0.28]);
}

/** Lid with a knob; `y` is where it sits on the glass. */
function lid(pen: Pen, y: number, half: number, { color, trim }: Body, x = 0) {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x, y);
  pen.ball(trim, 0, -half * 0.86, half * 0.24, half * 0.24, 0, 0.01);
  turned(pen, color, [[half * 0.3, -half * 0.66], [half * 0.72, -half * 0.5], [half * 0.98, -half * 0.12]]);
  pen.box(trim, -half * 1.12, -half * 0.16, half * 2.24, half * 0.34, half * 0.14, 0.01);
  ctx.restore();
}

interface Filling {
  balls: readonly Ball[];
  turn: number;
  capsules: boolean;
}

function drawGlass(pen: Pen, x: number, y: number, glass: Glass, filling: Filling) {
  const { ctx, look, pixel } = pen;
  const { rx, ry, box } = glass;
  const trace = (grow = 0) => {
    ctx.beginPath();
    if (box) ctx.roundRect(-rx - grow, -ry - grow, (rx + grow) * 2, (ry + grow) * 2, 0.03 + grow);
    else ctx.ellipse(0, 0, rx + grow, ry + grow, 0, 0, TAU);
  };
  const night = contrastRatio(look.bg, '#ffffff') > contrastRatio(look.bg, '#000000');
  ctx.save();
  ctx.translate(x, y);
  trace();
  ctx.strokeStyle = deep(look, look.metal, 0.78);
  ctx.lineWidth = Math.max(0.026, 2.4 / pixel);
  ctx.stroke();
  ctx.fillStyle = lerpColor(look.bg, look.pale, night ? 0.24 : 0.75);
  ctx.fill();
  ctx.save();
  trace();
  ctx.clip();
  const { balls } = filling;
  // Balls farther back fill the gaps.
  const top = Math.min(...balls.map((ball) => ball.y + ball.r * 1.4));
  ctx.fillStyle = deep(look, look.sweets[0], 0.72);
  ctx.fillRect(-rx, top + 0.012, rx * 2, ry * 2);
  if (filling.capsules) {
    for (const [i, ball] of balls.entries()) {
      ctx.save();
      ctx.translate(ball.x, ball.y);
      ctx.rotate((ball.tint - 0.5) * 2.4);
      ctx.scale(ball.r * 2, ball.r * 2);
      const color = look.sweets[mod(i + Math.floor(filling.turn * 9), look.sweets.length)];
      drawCapsule(new Pen(ctx, look, ball.r * 2 * pixel), color, look.sweets[mod(i * 2 + 1, look.sweets.length)], i);
      ctx.restore();
    }
  } else drawBalls(ctx, look, balls, filling.turn, pixel);
  // Shade inside the far edge, tint, then reflections
  ctx.fillStyle = withAlpha(look.ink, 0.13);
  ctx.beginPath();
  ctx.rect(-rx * 1.2, -ry * 1.2, rx * 2.4, ry * 2.4);
  if (box) ctx.roundRect(-rx * 1.1, -ry * 1.1, rx * 1.95, ry * 2.02, 0.03);
  else ctx.ellipse(-rx * 0.09, -ry * 0.09, rx * 0.96, ry * 0.96, 0, 0, TAU);
  ctx.fill('evenodd');
  ctx.fillStyle = withAlpha(look.pale, 0.09);
  ctx.fillRect(-rx, -ry, rx * 2, ry * 2);
  ctx.restore();
  ctx.lineCap = 'round';
  ctx.strokeStyle = withAlpha(look.pale, 0.86);
  ctx.lineWidth = rx * 0.1;
  ctx.beginPath();
  if (box) {
    ctx.moveTo(-rx * 0.78, -ry * 0.72);
    ctx.lineTo(-rx * 0.78, ry * 0.25);
    ctx.moveTo(-rx * 0.78, ry * 0.45);
    ctx.lineTo(-rx * 0.78, ry * 0.52);
  } else {
    ctx.ellipse(0, 0, rx * 0.81, ry * 0.81, 0, Math.PI * 1.02, Math.PI * 1.36);
    ctx.moveTo(rx * 0.81 * Math.cos(Math.PI * 0.93), ry * 0.81 * Math.sin(Math.PI * 0.93));
    ctx.ellipse(0, 0, rx * 0.81, ry * 0.81, 0, Math.PI * 0.93, Math.PI * 0.89, true);
  }
  ctx.stroke();
  trace(0.001);
  ctx.strokeStyle = light(look, look.metal, 0.6);
  ctx.lineWidth = Math.max(0.007, 1 / pixel);
  ctx.stroke();
  ctx.restore();
}

interface Machine {
  /** Room it takes to the left and right */
  half: number;
  glasses: (size: number) => { x: number; y: number; glass: Glass }[];
  under: (pen: Pen, body: Body, turn: number, size: number) => void;
  over: (pen: Pen, body: Body, size: number) => void;
}

const classic: Machine = {
  half: 0.21,
  glasses: (s) => [{ x: 0, y: -0.35 - 0.19 * s, glass: { rx: 0.2 * s, ry: 0.2 * s, box: false } }],
  under(pen, body, turn, s) {
    turned(pen, body.trim, [[0.19, -0.035], [0.2, 0]]);
    turned(pen, body.color, [[0.12, -0.33], [0.125, -0.24], [0.15, -0.1], [0.185, -0.035]]);
    turned(pen, body.trim, [[0.13 * s, -0.375], [0.14 * s, -0.33]]);
    mechanism(pen, -0.225, 0.054, turn, body.trim, -0.09);
  },
  over: (pen, body, s) => lid(pen, -0.35 - 0.37 * s, 0.085 * s, body),
};

const stand: Machine = {
  half: 0.2,
  glasses: (s) => [{ x: 0, y: -0.525 - 0.165 * s, glass: { rx: 0.175 * s, ry: 0.175 * s, box: false } }],
  under(pen, body, turn, s) {
    const { look } = pen;
    turned(pen, body.trim, [[0.03, -0.09], [0.06, -0.05], [0.15, -0.022], [0.155, 0]]);
    turned(pen, look.metal, [[0.022, -0.32], [0.022, -0.07]]);
    pen.ball(body.trim, 0, -0.2, 0.036, 0.024, 0, 0.01);
    turned(pen, body.color, [[0.105, -0.52], [0.112, -0.44], [0.105, -0.34], [0.07, -0.3]]);
    turned(pen, body.trim, [[0.115 * s, -0.55], [0.12 * s, -0.515]]);
    mechanism(pen, -0.462, 0.042, turn, body.trim, -0.365);
  },
  over: (pen, body, s) => lid(pen, -0.525 - 0.325 * s, 0.075 * s, body),
};

const tank: Machine = {
  half: 0.2,
  glasses: (s) => [{ x: 0, y: -0.28 - 0.185 * s, glass: { rx: 0.17 * s, ry: 0.185 * s, box: true } }],
  under(pen, body, turn) {
    const { look } = pen;
    for (const x of [-0.14, 0.14]) pen.box(look.metal, x - 0.025, -0.05, 0.05, 0.05, 0.01, 0.01);
    pen.box(body.color, -0.185, -0.285, 0.37, 0.245, 0.03, 0.011);
    pen.flat(deep(look, body.color, 0.22), 0.09, -0.283, 0.093, 0.241, [0, 0.028, 0.028, 0]);
    pen.flat(light(look, body.color, 0.45), -0.17, -0.27, 0.022, 0.2, 0.01);
    pen.line(body.trim, 0.016, [-0.13, -0.265], [0.13, -0.265]);
    mechanism(pen, -0.2, 0.05, turn, body.trim, -0.092);
  },
  over(pen, body, s) {
    const top = -0.28 - 0.37 * s;
    pen.box(body.trim, -0.19 * s, top - 0.025, 0.38 * s, 0.04, 0.012, 0.011);
    turned(pen, body.color, [[0.07 * s, top - 0.085], [0.155 * s, top - 0.062], [0.17 * s, top - 0.025]]);
    pen.ball(body.trim, 0, top - 0.1, 0.02, 0.02, 0, 0.01);
  },
};

const twins: Machine = {
  half: 0.3,
  glasses: (s) => [-1, 1].map((side) => ({ x: side * 0.155, y: -0.42 - 0.135 * s, glass: { rx: 0.142 * s, ry: 0.142 * s, box: false } })),
  under(pen, body, turn, s) {
    const { ctx, look } = pen;
    turned(pen, body.trim, [[0.03, -0.09], [0.07, -0.05], [0.18, -0.022], [0.185, 0]]);
    turned(pen, look.metal, [[0.024, -0.24], [0.024, -0.07]]);
    pen.box(body.trim, -0.25, -0.245, 0.5, 0.035, 0.015, 0.011);
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(side * 0.155, 0);
      turned(pen, side < 0 ? body.color : body.trim, [[0.082, -0.425], [0.095, -0.34], [0.1, -0.245]]);
      turned(pen, look.metal, [[0.094 * s, -0.45], [0.098 * s, -0.42]]);
      mechanism(pen, -0.365, 0.034, turn * side, side < 0 ? body.trim : body.color, -0.283);
      ctx.restore();
    }
  },
  over(pen, body, s) {
    for (const side of [-1, 1]) lid(pen, -0.42 - 0.265 * s, 0.062 * s, side < 0 ? body : { color: body.trim, trim: body.color }, side * 0.155);
  },
};

const deco: Machine = {
  half: 0.2,
  glasses: (s) => [{ x: 0, y: -0.34 - 0.225 * s, glass: { rx: 0.155 * s, ry: 0.235 * s, box: false } }],
  under(pen, body, turn, s) {
    const { look } = pen;
    // Stepped fins
    for (const [half, top] of [[0.2, -0.1], [0.17, -0.18], [0.14, -0.26]]) {
      for (const side of [-1, 1]) pen.poly(body.trim, [[side * 0.08, top], [side * half, top + 0.03], [side * (half + 0.01), 0], [side * 0.08, 0]], 0.01);
    }
    turned(pen, body.color, [[0.1, -0.33], [0.112, -0.3], [0.112, 0]]);
    turned(pen, look.metal, [[0.11 * s, -0.365], [0.12 * s, -0.33]]);
    for (const y of [-0.3, -0.285]) pen.line(light(look, body.color, 0.5), 0.006, [-0.09, y], [0.09, y]);
    mechanism(pen, -0.212, 0.048, turn, body.trim, -0.085);
  },
  over(pen, body, s) {
    lid(pen, -0.34 - 0.44 * s, 0.068 * s, body);
  },
};

const MACHINES: readonly Machine[] = [classic, stand, tank, twins, deco];

/** A mouse who has found the sweet of a lifetime. Looks right, one unit tall. */
function drawMouse(pen: Pen, fur: string) {
  const { look } = pen;
  const pink = lerpColor(nearestHue(look.brights, 355), look.pale, 0.4);
  pen.curve(deep(look, pink, 0.3), 0.07, [-0.35, -0.12], [-0.8, -0.02], [-0.85, -0.4], [-1.1, -0.2]);
  pen.blob(fur, [[-0.42, -0.02], [-0.44, -0.36], [-0.16, -0.62], [0.14, -0.5], [0.18, -0.18], [0.1, -0.01]], 0.06);
  pen.disc(light(look, fur, 0.5), 0.04, -0.22, 0.12, 0.2);
  pen.ball(fur, 0.02, -0.9, 0.17, 0.17, 0, 0.06);
  pen.disc(pink, 0.02, -0.9, 0.1);
  pen.blob(fur, [[-0.12, -0.62], [0.02, -0.82], [0.24, -0.76], [0.46, -0.56], [0.24, -0.45], [0.0, -0.46]], 0.06);
  pen.disc(look.ink, 0.45, -0.57, 0.045);
  pen.disc(look.ink, 0.22, -0.65, 0.04);
  for (const y of [-0.38, -0.24]) {
    pen.line(deep(look, fur, 0.74), 0.13, [0.08, y - 0.02], [0.38, y]);
    pen.line(fur, 0.08, [0.08, y - 0.02], [0.38, y]);
  }
  for (const x of [-0.25, 0.02]) pen.ball(pink, x, -0.03, 0.12, 0.05, 0, 0.04);
}

// scheme-mode: semantic — sweets in all foreground colours, wallpaper from the background, one colour per machine
export const gumballMachineGlobes: PatternGenerator = {
  name: 'gumball-machine-globes',
  displayName: 'Gumball Machine Globes',
  description:
    'Glass globes packed with shining gumballs stand on sweet shop counters: round, square, twin and tall machines with a handle to turn and an open flap, balls that roll out and bounce away, and capsules with tiny toys. Candy, retro vending, arcade.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const globeSize = getParam(options, paramDefs, 'globeSize');
    const ballSize = getParam(options, paramDefs, 'ballSize');
    const spill = getParam(options, paramDefs, 'spill');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const single = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const brights = single ? [0.16, 0.6, 0.36].map((by) => lerpColor(ink, pale, night ? by + 0.2 : by)) : strong;
    const look: Look = {
      bg,
      ink,
      pale,
      metal: lerpColor(ink, pale, 0.72),
      gold: single ? brights[1] : nearestHue(brights, 45),
      brights,
      sweets: single ? [...brights, lerpColor(ink, pale, 0.88)] : [...brights, lerpColor(pale, brights[0], 0.12)],
      unit,
    };
    const place = forkPlaces(rand);
    const [shiftX, shiftY, firstKind, firstColour, stripeRoll] = rolls(place(0), 5);
    const visible = pictureTest({ width, height }, { unit });

    /** Packings are worked out once per kind and shared. */
    const packings = new Map<string, Ball[]>();
    const packing = (kind: number, part: number, variant: number, glass: Glass, capsules: boolean) => {
      const key = `${kind},${part},${variant},${capsules}`;
      let balls = packings.get(key);
      if (!balls) {
        const stream = place(1, kind, part, variant, capsules ? 1 : 0);
        const [full] = rolls(stream, 1);
        balls = settle(stream, glass, BALL * ballSize * (capsules ? 1.9 : 1), 0.7 + full * 0.14);
        packings.set(key, balls);
      }
      return balls;
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const boxed = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (pen: Pen) => void) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(mirror ? -size : size, size);
      draw(new Pen(ctx, look, size * unit));
      ctx.restore();
    };

    const [rows, cols] = [Math.ceil(halfY / ROW) + 1, Math.ceil(halfX / SLOT) + 2];
    for (let row = -rows; row <= rows; row++) {
      const floor = (row + shiftY * 0.5 + 0.22) * ROW;
      if (floor - ROW - 0.2 > halfY || floor + TOP + FRONT < -halfY - 0.3) continue;
      const dye = brights[mod(row + Math.floor(stripeRoll * 7), brights.length)];
      // Striped wallpaper, from the counter above down to this one
      const ceiling = floor - ROW + TOP + FRONT;
      const wall = lerpColor(bg, dye, night ? 0.13 : 0.12);
      ctx.fillStyle = wall;
      ctx.fillRect(-halfX, ceiling, halfX * 2, floor - ceiling + 0.01);
      ctx.fillStyle = lerpColor(bg, dye, night ? 0.24 : 0.24);
      const stripe = 0.115;
      ctx.beginPath();
      for (let i = Math.floor(-halfX / stripe / 2) - 1; i * stripe * 2 < halfX + stripe; i++) ctx.rect((i * 2 + shiftX) * stripe, ceiling, stripe, floor - ceiling);
      ctx.fill();
      // Awning edge under the counter above
      const lobe = 0.115;
      ctx.fillStyle = withAlpha(ink, night ? 0.35 : 0.14);
      ctx.beginPath();
      for (let i = Math.floor(-halfX / lobe) - 1; i * lobe < halfX + lobe; i++) ctx.arc((i + 0.5 + shiftX) * lobe, ceiling + 0.022, lobe / 2, 0, Math.PI);
      ctx.fill();
      const other = contrastingColor(dye, [look.pale, look.ink], 1.5);
      for (const [k, tint] of [dye, lerpColor(other, dye, 0.1)].entries()) {
        ctx.fillStyle = tint;
        for (let i = Math.floor(-halfX / lobe) - 1; i * lobe < halfX + lobe; i++) {
          if (mod(i, 2) !== k) continue;
          ctx.beginPath();
          ctx.arc((i + 0.5 + shiftX) * lobe, ceiling, lobe / 2, 0, Math.PI);
          ctx.fill();
        }
      }
      // Counter: top and front
      const board = lerpColor(dye, ink, 0.22);
      const top = night ? lerpColor(bg, dye, 0.5) : lerpColor(pale, dye, 0.3);
      ctx.fillStyle = top;
      ctx.fillRect(-halfX, floor - TOP * 0.45, halfX * 2, TOP * 1.45);
      ctx.fillStyle = light(look, top, 0.35);
      ctx.fillRect(-halfX, floor - TOP * 0.45, halfX * 2, 0.008);
      ctx.fillStyle = board;
      ctx.fillRect(-halfX, floor + TOP, halfX * 2, FRONT);
      ctx.fillStyle = light(look, board, 0.3);
      ctx.fillRect(-halfX, floor + TOP, halfX * 2, 0.012);
      ctx.fillStyle = deep(look, board, 0.5);
      ctx.fillRect(-halfX, floor + TOP + FRONT - 0.01, halfX * 2, 0.01);

      const front: { y: number; draw: () => void }[] = [];
      for (let i = -cols; i <= cols; i++) {
        const [dx, dy, tint, second, variant, turn, sizeRoll, roll] = rolls(place(2, row, i), 8);
        const kind = mod(Math.floor(firstKind * 5) + i * 2 + row * 3, 5);
        const machine = MACHINES[kind];
        // Every third machine is a big one, every third a small one.
        const rank = mod(i + row * 2 + Math.floor(firstKind * 17), 3);
        const size = [1.16, 0.94, 0.68][rank] * (0.95 + sizeRoll * 0.1);
        const x = (i + shiftX + (dx - 0.5) * 0.16) * SLOT;
        const y = floor + (dy - 0.3) * TOP * 0.3;
        const body: Body = {
          color: brights[mod(Math.floor(firstColour * 11) + i + row * 2, brights.length)],
          trim: look.gold,
        };
        body.trim = contrastingColor(body.color, [look.gold, pick(brights, second), look.pale], 1.35);
        const capsules = mod(i * 2 + row + Math.floor(firstKind * 7), 7) === 0;
        const handle = (turn - 0.5) * 2.2;
        if (visible(x, y - 0.4, 0.62)) {
          ctx.fillStyle = withAlpha(ink, night ? 0.45 : 0.24);
          ctx.beginPath();
          ctx.ellipse(x + 0.035 * size, y + 0.004, machine.half * size * 1.12, 0.03 * size, 0, 0, TAU);
          ctx.fill();
          boxed(x, y, size, 0, false, (pen) => {
            machine.under(pen, body, handle, globeSize);
            for (const [part, { x: gx, y: gy, glass }] of machine.glasses(globeSize).entries()) {
              const balls = packing(kind, part, Math.floor(variant * 5), glass, capsules);
              drawGlass(pen, gx, gy, glass, { balls, turn: tint + part * 0.3, capsules });
            }
            machine.over(pen, body, globeSize);
          });
        }

        // What has rolled out: a few on the counter, some that bounce off it
        const r = BALL * ballSize * (0.95 + sizeRoll * 0.2);
        for (let k = 0; k < 6; k++) {
          const [a, b, chance, color, big, spin] = rolls(place(3, row, i, k), 6);
          if (chance > spill * 1.05) continue;
          const bx = x + (a - 0.5) * SLOT * 1.1;
          const by = floor + TOP * (0.25 + b * 0.55);
          const isCapsule = k === 0 && big < 0.55;
          const size2 = isCapsule ? r * 1.9 : r * (0.95 + big * 0.35);
          if (!visible(bx, by, 0.2)) continue;
          front.push({
            y: by,
            draw: () => {
              ctx.fillStyle = withAlpha(ink, night ? 0.45 : 0.28);
              ctx.beginPath();
              ctx.ellipse(bx + size2 * 0.35, by, size2 * 1.1, size2 * 0.34, 0, 0, TAU);
              ctx.fill();
              if (isCapsule) {
                boxed(bx, by - size2 * 0.92, size2 * 2, (spin - 0.5) * 1.6, false, (pen) =>
                  drawCapsule(pen, pick(brights, color), pick(look.sweets, spin), Math.floor(spin * 4)));
              } else {
                drawBalls(ctx, look, [{ x: bx, y: by - size2 * 0.92, r: size2, tint: color }], 0, unit);
              }
            },
          });
        }
        if (roll < 0.25 + spill * 0.55 && visible(x + 0.2, floor, 0.5)) {
          // One ball hops along the counter
          const way = turn < 0.5 ? 1 : -1;
          const size2 = r * 1.1;
          const hops: Dot[] = [];
          const y0 = floor + TOP * 0.7;
          let from = x + way * 0.05;
          for (const [span, high] of [[0.17, 0.15], [0.13, 0.085]] as const) {
            for (let s = 0; s <= 10; s++) hops.push([from + way * span * (s / 10), y0 - size2 - high * 4 * (s / 10) * (1 - s / 10)]);
            from += way * span;
          }
          const stop = 15;
          front.push({
            y: y0,
            draw: () => {
              ctx.strokeStyle = night ? pale : ink;
              ctx.lineWidth = Math.max(0.0055, 1.1 / unit);
              ctx.lineCap = 'round';
              ctx.setLineDash([0.001, 0.02]);
              ctx.beginPath();
              for (const point of hops.slice(0, stop)) ctx.lineTo(...point);
              ctx.stroke();
              ctx.setLineDash([]);
              const [hx, hy] = hops[stop];
              ctx.fillStyle = withAlpha(ink, night ? 0.4 : 0.2);
              ctx.beginPath();
              ctx.ellipse(hx, y0, size2 * 0.9, size2 * 0.26, 0, 0, TAU);
              ctx.fill();
              drawBalls(ctx, look, [{ x: hx, y: hy, r: size2, tint: second }], 0.3, unit);
            },
          });
        }
        if (mod(i * 3 + row * 5 + Math.floor(firstColour * 13), 8) === 0 && visible(x + SLOT / 2, floor, 0.2)) {
          const mx = x + SLOT * 0.5;
          const my = floor + TOP * 0.62;
          const mirror = variant < 0.5;
          front.push({
            y: my,
            draw: () => {
              const fur = lerpColor(ink, pale, hasWarmth(fgColors) ? 0.55 : 0.5);
              ctx.fillStyle = withAlpha(ink, night ? 0.45 : 0.26);
              ctx.beginPath();
              ctx.ellipse(mx, my + 0.004, 0.085, 0.014, 0, 0, TAU);
              ctx.fill();
              boxed(mx, my, 0.115, 0, mirror, (pen) => drawMouse(pen, fur));
              const big = r * 1.45;
              drawBalls(ctx, look, [{ x: mx + (mirror ? -1 : 1) * (0.042 + big), y: my - big * 0.98, r: big, tint }], 0.6, unit);
            },
          });
        }
      }
      front.sort((a, b) => a.y - b.y);
      for (const { draw } of front) draw();
    }
    ctx.restore();
  },
};
