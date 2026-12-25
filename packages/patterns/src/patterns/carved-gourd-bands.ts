import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gourdSize', label: 'Gourd Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'carving', label: 'Carving', min: 0.25, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'extras', label: 'Straps, Shells and Seeds', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

type Marks = Array<readonly [string, number[]]>;
const parse = (text: string): Marks =>
  [...text.matchAll(/([A-Z])([^A-Z]*)/g)].map(([, name, rest]) => [name, (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number)]);

type Pencil = Pick<Ctx, 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'bezierCurveTo' | 'closePath' | 'ellipse'>;

/** Path text with absolute numbers: M, L, Q, C, Z as in SVG, E x y rx ry [turn] for an ellipse. */
function trace(to: Pencil, path: string | Marks) {
  for (const [name, n] of typeof path === 'string' ? parse(path) : path) {
    if (name === 'M') to.moveTo(n[0], n[1]);
    else if (name === 'L') for (let i = 0; i < n.length; i += 2) to.lineTo(n[i], n[i + 1]);
    else if (name === 'Q') for (let i = 0; i < n.length; i += 4) to.quadraticCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3]);
    else if (name === 'C') for (let i = 0; i < n.length; i += 6) to.bezierCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
    else if (name === 'Z') to.closePath();
    else {
      const turn = n[4] ?? 0;
      to.moveTo(n[0] + Math.cos(turn) * n[2], n[1] + Math.sin(turn) * n[2]);
      to.ellipse(n[0], n[1], n[2], n[3], turn, 0, TAU);
    }
  }
}
function fill(ctx: Ctx, color: string, path: string | Marks) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, path);
  ctx.fill();
}
function line(ctx: Ctx, color: string, width: number, path: string | Marks) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, path);
  ctx.stroke();
}

// ── Round bodies ────────────────────────────────────────────────────────────

interface Form {
  /** Half width and height of the side view, from the top to the bottom; about 100 tall */
  side: Dot[];
  /** Part of the skin, top to bottom, that is carved: 0 to 1 */
  carved: Dot;
  /** Open at the top: 'mouth' shows the hollow */
  mouth?: boolean;
  /** Sideways bend of the neck at a height */
  sway?: (y: number) => number;
  stem?: string;
  /** Height of a waist that can hold a strap */
  waist?: number;
  /** Seen face on: bands run around the middle as rings */
  flat?: boolean;
}

const SIDE_STEPS = 72;

/** The skin of a turned body: `across` runs around it in radians, `down` along its side. */
class Skin implements Pencil {
  readonly long: number;
  private readonly rows: Array<readonly [number, number, number]> = [];
  /** Half widths and heights at even distances along the side */
  private readonly wides = new Float64Array(SIDE_STEPS + 1);
  private readonly highs = new Float64Array(SIDE_STEPS + 1);
  private readonly step: number;
  private x = 0;
  private y = 0;
  private startX = 0;
  private startY = 0;
  private stamp = { across: 0, down: 0, wide: 1, tall: 1, cos: 1, sin: 0 };

  constructor(private readonly ctx: Ctx, readonly form: Form, private readonly tip: number, pixels: number) {
    this.step = Math.max(2.4, (pixels > 0.5 ? 2.2 : 3) / pixels);
    const { side } = form;
    const count = side.length - 1;
    // A side that ends on the axis goes on round the bottom; an open one goes straight on.
    const beyond: Dot = side[count][0] === 0 ? [-side[count - 1][0], side[count - 1][1]] : [side[count][0] * 2 - side[count - 1][0], side[count][1] * 2 - side[count - 1][1]];
    const point = (i: number): Dot => (i < 0 ? [side[0][0] * 2 - side[1][0], side[0][1] * 2 - side[1][1]] : i > count ? beyond : side[i]);
    let long = 0;
    let last: Dot = side[0];
    for (let i = 0; i < count; i++) {
      const [a, b, c, d] = [point(i - 1), point(i), point(i + 1), point(i + 2)];
      for (let k = i ? 1 : 0; k <= 8; k++) {
        const t = k / 8;
        const curve = (n: 0 | 1) =>
          0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t * t * t);
        const now: Dot = [Math.max(0, curve(0)), curve(1)];
        long += Math.hypot(now[0] - last[0], now[1] - last[1]);
        this.rows.push([long, now[0], now[1]]);
        last = now;
      }
    }
    this.long = long;
    for (let i = 0, k = 1; i <= SIDE_STEPS; i++) {
      const down = (i / SIDE_STEPS) * long;
      while (k < this.rows.length - 1 && this.rows[k][0] < down) k++;
      const [low, high] = [this.rows[k - 1], this.rows[k]];
      const t = (down - low[0]) / (high[0] - low[0] || 1);
      this.wides[i] = mix(low[1], high[1], t);
      this.highs[i] = mix(low[2], high[2], t);
    }
  }
  /** Half width and height on the side at a distance from the top */
  at(down: number): Dot {
    const at = Math.max(0, Math.min(1, down / this.long)) * SIDE_STEPS;
    const i = Math.min(SIDE_STEPS - 1, Math.floor(at));
    return [mix(this.wides[i], this.wides[i + 1], at - i), mix(this.highs[i], this.highs[i + 1], at - i)];
  }
  place(across: number, down: number): Dot {
    if (this.form.flat) {
      const reach = Math.max(0, down);
      return [Math.sin(across) * reach, 8 - Math.cos(across) * reach];
    }
    const [r, y] = this.at(down);
    const angle = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, across));
    return [Math.sin(angle) * r + (this.form.sway?.(y) ?? 0), y + Math.cos(angle) * r * this.tip];
  }
  outline(): void {
    if (this.form.flat) {
      this.ctx.moveTo(this.long, 8);
      this.ctx.arc(0, 8, this.long, 0, TAU);
      return;
    }
    const { rows, ctx } = this;
    const sway = this.form.sway ?? (() => 0);
    rows.forEach(([, r, y], i) => (i ? ctx.lineTo(sway(y) + r, y) : ctx.moveTo(sway(y) + r, y)));
    for (let i = rows.length - 1; i >= 0; i--) ctx.lineTo(sway(rows[i][2]) - rows[i][1], rows[i][2]);
    ctx.closePath();
  }
  /** Where the next motif goes: its middle, and how far one of its units reaches */
  put(across: number, down: number, wide: number, tall: number, turn = 0) {
    this.stamp = { across, down, wide, tall, cos: Math.cos(turn), sin: Math.sin(turn) };
  }
  private to(x: number, y: number, start = false) {
    const { across, down, wide, tall, cos, sin } = this.stamp;
    const [bx, by] = this.place(across + (x * cos - y * sin) * wide, down + (x * sin + y * cos) * tall);
    if (start) this.ctx.moveTo(bx, by);
    else this.ctx.lineTo(bx, by);
    this.x = x;
    this.y = y;
  }
  moveTo(x: number, y: number) {
    this.to(x, y, true);
    this.startX = x;
    this.startY = y;
  }
  lineTo(x: number, y: number) {
    const [x0, y0] = [this.x, this.y];
    const { across, down, wide, tall } = this.stamp;
    const [ax, ay] = this.place(across + x0 * wide, down + y0 * tall);
    const [bx, by] = this.place(across + x * wide, down + y * tall);
    const count = Math.max(1, Math.min(40, Math.ceil(Math.hypot(ax - bx, ay - by) / this.step)));
    for (let i = 1; i <= count; i++) this.to(mix(x0, x, i / count), mix(y0, y, i / count));
  }
  quadraticCurveTo(ax: number, ay: number, x: number, y: number) {
    const [x0, y0] = [this.x, this.y];
    this.bezierCurveTo(mix(x0, ax, 2 / 3), mix(y0, ay, 2 / 3), mix(x, ax, 2 / 3), mix(y, ay, 2 / 3), x, y);
  }
  bezierCurveTo(ax: number, ay: number, bx: number, by: number, x: number, y: number) {
    const [x0, y0] = [this.x, this.y];
    const long = (Math.hypot(ax - x0, ay - y0) + Math.hypot(bx - ax, by - ay) + Math.hypot(x - bx, y - by)) * this.stamp.tall;
    const count = Math.max(2, Math.min(10, Math.ceil(long / this.step)));
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      const u = 1 - t;
      const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      this.to(p * x0 + q * ax + r * bx + s * x, p * y0 + q * ay + r * by + s * y);
    }
  }
  ellipse(x: number, y: number, rx: number, ry: number, turn: number) {
    const count = Math.max(6, Math.min(16, Math.ceil((Math.max(rx, ry) * this.stamp.tall * 5) / this.step)));
    for (let i = 1; i <= count; i++) {
      const angle = (i / count) * TAU;
      const [px, py] = [Math.cos(angle) * rx, Math.sin(angle) * ry];
      this.to(x + px * Math.cos(turn) - py * Math.sin(turn), y + px * Math.sin(turn) + py * Math.cos(turn));
    }
    this.ctx.closePath();
  }
  closePath() {
    this.ctx.closePath();
    this.x = this.startX;
    this.y = this.startY;
  }
}

const FORMS = {
  bottle: {
    side: [[4, -44], [12, -41], [16.5, -32], [14, -22], [9.5, -15], [13, -7], [27, 4], [35, 20], [31, 36], [17, 47], [0, 50]],
    carved: [0.08, 0.9], stem: 'M0 -44Q-1 -49 4 -52', waist: -15,
  },
  longneck: {
    side: [[6.6, -50], [5, -46], [4.6, -34], [5.4, -20], [12, -9], [28, 2], [36, 18], [33, 34], [18, 46], [0, 50]],
    carved: [0.12, 0.92], mouth: true, waist: -20,
  },
  bowl: {
    side: [[47, -16], [49, -6], [46, 8], [36, 23], [19, 33], [0, 36]],
    carved: [0.03, 0.86], mouth: true,
  },
  swan: {
    side: [[2.4, -48], [6, -45], [7, -36], [6, -24], [8, -13], [22, -2], [34, 12], [35, 28], [22, 43], [0, 49]],
    carved: [0.1, 0.92], waist: -13,
    sway: (y: number) => (y < -8 ? 15 * Math.sin(((-8 - y) / 40) * 2.7) : 0), stem: 'M8 -47Q3 -52 -2 -50',
  },
  hourglass: {
    side: [[22, -46], [26, -38], [24, -24], [13, -9], [10, -3], [14, 4], [28, 17], [33, 30], [24, 44], [0, 50]],
    carved: [0.04, 0.9], mouth: true, waist: -3,
  },
  rattle: {
    side: [[2, -50], [17, -47], [30, -34], [32, -20], [24, -5], [11, 5], [6.4, 13], [5.6, 26], [5.8, 40], [8, 46], [0, 49]],
    carved: [0.08, 0.56], waist: 12,
  },
  flask: {
    side: [[7, -30], [6, -24], [11, -16], [25, -4], [31, 13], [27, 32], [14, 45], [0, 48]],
    carved: [0.16, 0.92], waist: -24,
  },
  tall: {
    side: [[16, -48], [13.6, -40], [15, -28], [21, -12], [26, 6], [26, 26], [19, 43], [0, 50]],
    carved: [0.05, 0.92], mouth: true, waist: -38,
  },
  canteen: { side: [[0, -40], [0, 0]], carved: [0.12, 0.96], flat: true },
  lid: { side: [[2, -38], [14, -35.6], [29, -27], [39, -13], [41, -8]], carved: [0.12, 0.92] },
  pot: { side: [[39, -9], [42, 2], [39, 18], [28, 33], [13, 42], [0, 44]], carved: [0.06, 0.88] },
} satisfies Record<string, Form>;

type Kind = 'bottle' | 'longneck' | 'bowl' | 'swan' | 'hourglass' | 'rattle' | 'flask' | 'tall' | 'canteen' | 'lidded' | 'ladle';
const BIG: Kind[] = ['bottle', 'bowl', 'longneck', 'lidded', 'swan', 'hourglass'];
const LITTLE: Kind[] = ['flask', 'rattle', 'canteen', 'bowl', 'ladle', 'bottle'];
const MIDDLE: Kind[] = ['rattle', 'canteen', 'flask', 'tall', 'ladle', 'bottle', 'bowl'];

// ── What is carved into the bands. Figures are 100 long and look right. ─────

interface Figure {
  body: Marks;
  /** Thin parts */
  limbs?: Marks;
  /** Cuts through the body, in the colour of the ground */
  cuts: Marks;
  high: number;
}
const figure = (high: number, body: string, cuts: string, limbs?: string): Figure => ({ high, body: parse(body), cuts: parse(cuts), limbs: limbs ? parse(limbs) : undefined });

const FIGURES: Figure[] = [
  // Lizard
  figure(
    62,
    'M50 0C46 -9 36 -11 29 -6C20 -13 2 -13 -8 -6C-20 -2 -28 6 -38 4C-46 1 -44 -9 -37 -8C-45 -15 -55 -4 -48 7C-40 18 -20 10 -8 7C4 13 20 12 29 6C36 11 46 9 50 0Z',
    'M24 -7L20 0L24 7M14 -9L10 0L14 9M4 -8L0 0L4 8E39 -4 1.6 1.6E39 4 1.6 1.6',
    'M20 -8L26 -20L18 -28M26 -20L34 -24M20 8L26 20L18 28M26 20L34 24M-2 -7L-10 -20L-2 -28M-10 -20L-18 -24M-2 7L-10 20L-2 28M-10 20L-18 24',
  ),
  // Fish
  figure(
    50,
    'M50 0C36 -24 0 -28 -26 -4L-50 -22C-44 -6 -44 6 -50 22L-26 4C0 28 36 24 50 0ZM10 -20L-8 -30L-10 -14ZM8 20L-6 28L-10 13Z',
    'M27 -15Q18 0 27 15M14 -17Q6 0 14 17M1 -14Q-6 0 1 14M-12 -8Q-16 0 -12 8E37 -4 2.6 2.6',
  ),
  // Long-legged bird
  figure(
    92,
    'M50 -24L30 -30C26 -40 12 -38 13 -26C15 -14 8 -10 -4 -12C-20 -14 -38 -6 -50 6C-30 10 -22 16 -4 14C16 12 24 -2 22 -18C22 -22 26 -22 30 -23Z',
    'M8 -4Q-8 -8 -24 2M8 3Q-6 0 -18 7E20 -29 2.2 2.2',
    'M-4 13L-6 40L4 40M8 10L10 40L20 40',
  ),
  // Guinea fowl
  figure(
    84,
    'M44 -26C38 -36 26 -34 25 -24C22 -14 14 -18 2 -20C-22 -24 -42 -8 -46 14C-34 24 -14 28 6 24C26 20 34 4 33 -14L36 -18ZM30 -34L33 -43L37 -34Z',
    'E-26 4 2.6 2.6E-14 -6 2.6 2.6E0 -8 2.6 2.6E-14 8 2.6 2.6E0 4 2.6 2.6E13 -4 2.6 2.6E-28 16 2.6 2.6E-2 16 2.6 2.6E14 10 2.6 2.6E33 -27 2 2',
    'M-4 24L-4 40L4 40M8 22L10 40L18 40',
  ),
  // Tortoise
  figure(
    66,
    'M-32 0C-32 -34 28 -34 28 0C28 34 -32 34 -32 0ZM26 -8C36 -12 50 -8 50 0C50 8 36 12 26 8ZM-30 -5L-46 0L-30 5ZM14 -22L24 -34L32 -28L22 -16ZM14 22L24 34L32 28L22 16ZM-20 -22L-30 -33L-37 -27L-27 -15ZM-20 22L-30 33L-37 27L-27 15Z',
    'M-2 -14L10 -7L10 7L-2 14L-14 7L-14 -7ZM-2 -14L-2 -25M10 -7L21 -13M10 7L21 13M-2 14L-2 25M-14 7L-24 13M-14 -7L-24 -13E40 -3 1.6 1.6',
  ),
];

const SMALL = {
  leaf: parse('M0 -50C26 -26 26 26 0 50C-26 26 -26 -26 0 -50Z'),
  rib: parse('M0 -38L0 38M0 -14L10 -24M0 -14L-10 -24M0 6L12 -6M0 6L-12 -6M0 24L9 14M0 24L-9 14'),
  wave: parse('M-50 50C-50 -30 -10 -62 24 -36C48 -14 32 22 8 16C-8 10 -4 -12 12 -8C4 -24 -20 -10 -16 16C-10 46 30 50 50 50Z'),
  triangle: parse('M-50 50L0 -46L50 50Z'),
  hatch: parse('M-30 32L30 32M-20 12L20 12M-10 -8L10 -8'),
  diamond: parse('M0 -48L46 0L0 48L-46 0Z'),
  core: parse('M0 -26L25 0L0 26L-25 0ZM0 -8L8 0L0 8L-8 0Z'),
  dot: parse('E0 0 26 26'),
  box: parse('M-50 -50L0 -50L0 0L-50 0ZM0 0L50 0L50 50L0 50Z'),
  net: parse('M-50 -50L50 50M50 -50L-50 50'),
  zigzag: parse('M-50 14L0 -40L50 14M-50 40L0 -14L50 40'),
};

interface Tone {
  skin: string;
  burn: string;
  cut: string;
  leather: string;
  shell: string;
  bead: string;
}

/** One band around the body between two distances from its top */
function carve(ctx: Ctx, skin: Skin, tone: Tone, from: number, to: number, kind: number, dark: boolean, shift: number, pixels: number) {
  const tall = to - from;
  const middle = (from + to) / 2;
  const radius = skin.form.flat ? middle : Math.max(1, skin.at(middle)[0]);
  const ground = dark ? tone.burn : tone.skin;
  const mark = dark ? tone.cut : tone.burn;
  const thin = Math.max(0.75, 0.9 / pixels);
  const half = skin.form.flat ? Math.PI : Math.PI / 2;
  const fine = tall * pixels > 5;
  if (dark) {
    ctx.fillStyle = tone.burn;
    ctx.beginPath();
    skin.put(0, 0, 1, 1);
    skin.moveTo(-half, from);
    skin.lineTo(half, from);
    skin.lineTo(half, to);
    skin.lineTo(-half, to);
    skin.closePath();
    ctx.fill();
  }
  // How many fit around the whole body; they shrink with it.
  const fit = (aspect: number) => {
    const count = Math.max(4, Math.round((radius * TAU) / (tall * aspect)));
    const step = TAU / count;
    const spots: number[] = [];
    if (skin.form.flat) for (let i = 0; i < count; i++) spots.push((i - count / 2) * step);
    else for (let i = -Math.ceil(half / step); i <= Math.ceil(half / step); i++) if (Math.abs((i + shift - 0.5) * step) < half + step / 2) spots.push((i + shift - 0.5) * step);
    return { spots, step };
  };
  const stamp = (path: Marks, spots: number[], wide: number, high: number, color: string, stroke = 0, down = middle) => {
    ctx.beginPath();
    for (const across of spots) {
      skin.put(across, down, wide / 100, high / 100);
      trace(skin, path);
    }
    if (stroke) {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(stroke, 0.7 / pixels);
      ctx.stroke();
    } else {
      ctx.fillStyle = color;
      ctx.fill('evenodd');
    }
  };
  const between = (spots: number[], step: number) => spots.map((across) => across + step / 2);
  const inside = dark ? ground : tone.cut;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (kind >= 100) {
    const { body, limbs, cuts, high } = FIGURES[(kind - 100) % FIGURES.length];
    const long = (tall * 0.84 * 100) / high;
    const { spots } = fit((long * 1.12) / tall);
    const wide = long / radius;
    if (limbs) stamp(limbs, spots, wide, long, mark, long * 0.04);
    stamp(body, spots, wide, long, mark);
    if (fine) stamp(cuts, spots, wide, long, inside, long * 0.024);
  } else if (kind === 0) {
    const { spots, step } = fit(1.05);
    stamp(SMALL.triangle, spots, step * 0.94, tall * 0.9, mark);
    if (fine) stamp(SMALL.hatch, spots, step * 0.94, tall * 0.9, inside, thin * 0.8);
    stamp(SMALL.dot, between(spots, step), step * 0.3, tall * 0.32, mark, 0, middle - tall * 0.24);
  } else if (kind === 1) {
    const { spots, step } = fit(1.5);
    stamp(SMALL.wave, spots, step, tall * 0.8, mark);
  } else if (kind === 2) {
    const { spots, step } = fit(0.95);
    stamp(SMALL.diamond, spots, step * 0.96, tall * 0.9, mark);
    if (fine) stamp(SMALL.core, spots, step * 0.96, tall * 0.9, inside);
  } else if (kind === 3) {
    const { spots, step } = fit(0.62);
    stamp(SMALL.leaf, spots, step * 0.94, tall * 0.92, mark);
    if (fine) stamp(SMALL.rib, spots, step * 0.94, tall * 0.92, inside, thin * 0.8);
  } else if (kind === 4) {
    const { spots, step } = fit(1);
    stamp(SMALL.box, spots, step, tall * 0.94, mark);
  } else if (kind === 5) {
    const { spots, step } = fit(0.8);
    stamp(SMALL.zigzag, spots, step, tall * 0.94, mark, tall * 0.13);
  } else if (kind === 6) {
    const { spots, step } = fit(0.62);
    stamp(SMALL.net, spots, step, tall, mark, thin);
    if (fine) stamp(SMALL.dot, between(spots, step), step * 0.34, tall * 0.26, mark);
  } else {
    const { spots, step } = fit(0.8);
    stamp(SMALL.dot, spots, step * 1.2, tall * 0.98, mark);
    if (fine) stamp(SMALL.dot, spots, step * 0.5, tall * 0.4, inside);
  }
}

/** Splits the carved part of the skin into bands: a figure band at the widest place, smaller ones above and below. */
function dress(ctx: Ctx, skin: Skin, tone: Tone, carving: number, rand: Rand, pixels: number) {
  const own = rolls(rand, 42);
  const { long, form } = skin;
  const [top, bottom] = [form.carved[0] * long, form.carved[1] * long];
  let widest = top;
  let most = 0;
  for (let k = 0; k <= 40; k++) {
    const down = mix(top, bottom, k / 40);
    const r = form.flat ? (k === 26 ? 99 : 0) : skin.at(down)[0];
    if (r > most) [widest, most] = [down, r];
  }
  const reach = form.flat ? long : most;
  const tall = Math.min(bottom - top, Math.max(9, reach * mix(0.5, 0.62, own[0])));
  const middle = Math.max(top + tall / 2, Math.min(bottom - tall / 2, widest));
  const dark = own[1] < 0.5;
  const edges = [middle - tall / 2, middle + tall / 2];
  carve(ctx, skin, tone, middle - tall / 2, middle + tall / 2, 100 + Math.floor(own[2] * FIGURES.length), dark, own[3], pixels);
  const count = Math.round(mix(-1.2, 9, carving));
  for (const way of [-1, 1]) {
    let at = middle + (way * tall) / 2;
    for (let i = 0; i < count; i++) {
      const at0 = 4 + i * 4 + (way > 0 ? 2 : 0);
      const [kindRoll, highRoll, slide] = [own[at0], own[at0 + 1], own[(at0 * 7) % own.length]];
      const gap = i % 2 ? 2.2 : 0;
      const start = at + way * gap;
      const r = form.flat ? Math.abs(start) : skin.at(start)[0];
      const high = Math.max(4.4, 3.2 / pixels, Math.min(12, r * mix(0.24, 0.36, highRoll)) * (i % 2 ? 0.8 : 1.12));
      const end = start + way * high;
      if (end < top || end > bottom) break;
      const slim = r < 11;
      const kind = slim ? [5, 7, 4][Math.floor(kindRoll * 3)] : Math.floor(kindRoll * 8);
      carve(ctx, skin, tone, Math.min(start, end), Math.max(start, end), kind, i % 2 ? dark : !dark, slide, pixels);
      edges.push(start, end);
      at = end;
    }
  }
  const half = form.flat ? Math.PI : Math.PI / 2;
  const thin = Math.max(0.75, 0.9 / pixels);
  ctx.lineCap = 'butt';
  for (const [color, width] of [[tone.burn, thin * (pixels > 0.45 ? 2.6 : 1.3)], [tone.cut, pixels > 0.45 ? thin * 1.1 : 0]] as const) {
    if (width === 0) continue;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    skin.put(0, 0, 1, 1);
    for (const edge of edges) {
      skin.moveTo(-half, edge);
      skin.lineTo(half, edge);
    }
    ctx.stroke();
  }
}

/** Light from the left; the shade follows the round of the body. */
function round(ctx: Ctx, skin: Skin, dark: string, light: string) {
  if (skin.form.flat) {
    ctx.fillStyle = withAlpha(dark, 0.2);
    ctx.beginPath();
    ctx.arc(0, 8, skin.long, 0, TAU);
    ctx.arc(-skin.long * 0.1, 8 - skin.long * 0.08, skin.long * 0.93, 0, TAU, true);
    ctx.fill('evenodd');
    return;
  }
  for (const [color, strength, from, to] of [[dark, 0.13, 0.62, 1.6], [dark, 0.17, 1.02, 1.6], [light, 0.16, -0.86, -0.5]] as const) {
    ctx.fillStyle = withAlpha(color, strength);
    ctx.beginPath();
    skin.put(0, 0, 1, 1);
    skin.moveTo(from, 0);
    skin.lineTo(from, skin.long);
    skin.lineTo(to, skin.long);
    skin.lineTo(to, 0);
    skin.closePath();
    ctx.fill();
  }
}

const COWRIE = {
  rim: parse('E0 0 7.6 10.8'),
  shell: parse('E0 0 6.6 9.8'),
  slit: parse('M0.4 -7Q-1.4 0 0.4 7'),
  teeth: parse('M-0.4 -4L-2.8 -4.6M-0.8 -1.4L-3.4 -1.6M-0.8 1.4L-3.4 1.6M-0.4 4L-2.8 4.6M0.4 -4L2.8 -4.6M0.2 -1.4L2.8 -1.6M0.2 1.4L2.8 1.6M0.4 4L2.8 4.6'),
};

function cowrie(ctx: Ctx, { shell, burn }: Tone, x: number, y: number, size: number, turn: number, pixels: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size / 10, size / 10);
  fill(ctx, burn, COWRIE.rim);
  fill(ctx, shell, COWRIE.shell);
  line(ctx, burn, 1.5, COWRIE.slit);
  if (size * pixels > 2) line(ctx, burn, 0.8, COWRIE.teeth);
  ctx.restore();
}

/** Beads and shells on cords that hang from a leather strap around the waist */
function strap(ctx: Ctx, skin: Skin, tone: Tone, waist: number, rand: Rand, pixels: number) {
  const own = rolls(rand, 6);
  let down = 0;
  for (let k = 0; k <= 200; k++) if (skin.at((k / 200) * skin.long)[1] <= waist) down = (k / 200) * skin.long;
  const [r, y] = skin.at(down);
  const sway = skin.form.sway?.(y) ?? 0;
  const drop = Math.min(22, 40 - y);
  for (let i = 0; i < 3; i++) {
    const x = sway + (i - 1) * Math.max(4, r * 0.52);
    const long = drop * mix(0.6, 1, own[i]);
    const lean = (i - 1) * mix(2, 6, own[i + 3]);
    line(ctx, tone.leather, Math.max(0.9, 0.8 / pixels), `M${x} ${y + 2}Q${x + lean * 0.3} ${y + long * 0.5} ${x + lean} ${y + long}`);
    for (const t of [0.34, 0.56]) {
      fill(ctx, tone.burn, `E${x + lean * t * t} ${y + long * t} 2.3 2.3`);
      fill(ctx, i % 2 ? tone.shell : tone.bead, `E${x + lean * t * t} ${y + long * t} 1.8 1.8`);
    }
    cowrie(ctx, tone, x + lean, y + long + 3, 5.4, lean * 0.03, pixels);
  }
  for (const [color, wide] of [[tone.burn, 7.4], [tone.leather, 5.8]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = wide;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    skin.put(0, 0, 1, 1);
    skin.moveTo(-1.57, down);
    skin.lineTo(1.57, down);
    ctx.stroke();
  }
  if (pixels < 0.35) return;
  ctx.strokeStyle = tone.cut;
  ctx.lineWidth = 0.9;
  ctx.setLineDash([2, 1.6]);
  ctx.beginPath();
  skin.put(0, 0, 1, 1);
  skin.moveTo(-1.4, down);
  skin.lineTo(1.4, down);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** A loose net of seeds over the head of a rattle */
function seedNet(ctx: Ctx, skin: Skin, tone: Tone) {
  const [from, to] = [skin.long * 0.07, skin.long * 0.55];
  const [rows, columns] = [5, 11];
  const at = (row: number, col: number) => skin.place(((col + (row % 2) / 2) / columns) * TAU, mix(from, to, row / rows));
  ctx.strokeStyle = tone.leather;
  ctx.lineWidth = 0.9;
  for (let row = 0; row < rows; row++) {
    for (let col = -3; col <= 3; col++) {
      const [x, y] = at(row, col);
      for (const next of row % 2 ? [col, col + 1] : [col - 1, col]) {
        const [nx, ny] = at(row + 1, next);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(nx, ny);
        ctx.stroke();
        fill(ctx, tone.burn, `E${(x + nx) / 2} ${(y + ny) / 2} 2.3 2.3`);
        fill(ctx, (row + col) % 2 ? tone.shell : tone.bead, `E${(x + nx) / 2} ${(y + ny) / 2} 1.8 1.8`);
      }
    }
  }
}

function gourd(ctx: Ctx, kind: Kind, tone: Tone, carving: number, extras: number, rand: Rand, pixels: number) {
  const bands = forkRand(rand);
  const others = forkRand(rand);
  const cords = forkRand(rand);
  const [strapped, netted, fold] = rolls(rand, 3);
  const edge = Math.max(1.5, 1.2 / pixels);
  const body = (form: Form, tip: number, stream: Rand) => {
    const skin = new Skin(ctx, form, tip, pixels);
    ctx.save();
    ctx.fillStyle = tone.skin;
    ctx.beginPath();
    skin.outline();
    ctx.fill();
    // Too small for anything to show outside the outline, and a clip is slow.
    if (pixels > 0.8) ctx.clip();
    dress(ctx, skin, tone, carving, stream, pixels);
    round(ctx, skin, tone.burn, tone.cut);
    ctx.restore();
    ctx.strokeStyle = tone.burn;
    ctx.lineWidth = edge;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    skin.outline();
    ctx.stroke();
    return skin;
  };
  /** The open top with its hollow */
  const mouth = (form: Form, tip: number) => {
    const [r, y] = form.side[0];
    fill(ctx, tone.burn, `E0 ${y} ${r + edge / 2} ${r * tip + edge / 2}`);
    fill(ctx, lerpColor(tone.skin, tone.cut, 0.5), `E0 ${y} ${r - 0.4} ${r * tip - 0.4}`);
    const rim = Math.min(3.4, r * 0.2);
    fill(ctx, tone.burn, `E0 ${y} ${r - rim} ${r * tip - rim * 0.7}`);
    if (r > 30) {
      fill(ctx, lerpColor(tone.burn, tone.skin, 0.3), `E0 ${y + r * tip * 0.34} ${r * 0.78} ${r * tip * 0.52}`);
      for (let i = 0; i < 9; i++) fill(ctx, i % 2 ? tone.bead : tone.shell, `E${(i - 4) * 5.4} ${y + r * tip * 0.24 + ((i * 7) % 3) * 1.8} 3.2 2.4 ${i}`);
    }
  };
  if (kind === 'lidded') {
    body(FORMS.pot, 0.2, bands);
    const lid = new Skin(ctx, FORMS.lid, 0.2, pixels);
    fill(ctx, tone.burn, 'E0 -8.4 43 9.4');
    ctx.save();
    ctx.beginPath();
    lid.outline();
    ctx.ellipse(0, -8, 41, 8.2, 0, 0, TAU);
    ctx.clip();
    fill(ctx, tone.skin, 'M-60 -60L60 -60L60 20L-60 20Z');
    dress(ctx, lid, tone, carving, others, pixels);
    round(ctx, lid, tone.burn, tone.cut);
    ctx.restore();
    line(ctx, tone.burn, edge, 'M-41 -8C-38 -24 -18 -37 0 -38C18 -37 38 -24 41 -8');
    line(ctx, tone.burn, edge * 1.4, 'M-41 -8Q-36 0.6 0 0.8Q36 0.6 41 -8');
    fill(ctx, tone.burn, 'E0 -42 6.4 6.4');
    fill(ctx, tone.leather, 'E0 -42 4.8 4.8');
    fill(ctx, tone.cut, 'E-1.6 -43.4 1.3 1.3');
  } else if (kind === 'ladle') {
    line(ctx, tone.burn, 11 + edge * 2, 'M0 -46Q3 -20 0 4');
    line(ctx, tone.skin, 11, 'M0 -46Q3 -20 0 4');
    line(ctx, tone.burn, 1.6, 'M-4.4 -40L6 -43M-4 -34L6.6 -37M-3.6 -28L7 -31M-3.4 -22L7 -25M-3.6 -16L6.6 -19');
    line(ctx, tone.cut, 0.9, 'M-4 -37L6 -40M-3.6 -31L6.4 -34M-3.4 -25L6.6 -28M-3.4 -19L6.4 -22');
    const rim: Form = { side: [[0, 0], [0, 27]], carved: [0.66, 0.98], flat: true };
    ctx.save();
    ctx.translate(0, 14);
    body(rim, 0, bands);
    fill(ctx, tone.burn, 'E0 8 18 18');
    fill(ctx, lerpColor(tone.skin, tone.cut, 0.6), 'E0 8 16.8 16.8');
    fill(ctx, lerpColor(tone.skin, tone.burn, 0.16), 'M-16.8 8C-16.8 -13 16.8 -13 16.8 8C12 -5 -10 -5 -16.8 8Z');
    ctx.translate(0, 9);
    ctx.scale(0.24, 0.24);
    fill(ctx, tone.burn, FIGURES[1].body);
    line(ctx, tone.cut, 2.4, FIGURES[1].cuts);
    ctx.restore();
  } else if (kind === 'canteen') {
    const cord = 'M-9 -34C-40 -52 -58 0 -34 32M9 -34C40 -52 58 0 34 32';
    line(ctx, tone.burn, 4.6, cord);
    line(ctx, tone.leather, 3, cord);
    fill(ctx, tone.burn, 'M-10 -28L-8 -46L8 -46L10 -28Z');
    fill(ctx, tone.skin, 'M-8 -28L-6.4 -44L6.4 -44L8 -28Z');
    fill(ctx, tone.leather, 'M-8 -44L-6 -50L6 -50L8 -44Z');
    body({ ...FORMS.canteen, side: [[0, 0], [0, 40]] }, 0, bands);
    const middle = 'E0 8 6.4 6.4';
    fill(ctx, tone.burn, middle);
    cowrie(ctx, tone, 0, 8, 5, fold * TAU, pixels);
  } else {
    const form: Form = FORMS[kind];
    const tip = kind === 'bowl' ? 0.27 : 0.2;
    if (form.stem) {
      line(ctx, tone.burn, 5, form.stem);
      line(ctx, tone.leather, 2.8, form.stem);
    }
    if (kind === 'tall') {
      const cord = 'M-14 -36C-44 -34 -40 2 -26 10M14 -36C44 -34 40 2 26 10';
      line(ctx, tone.burn, 4.6, cord);
      line(ctx, tone.leather, 3, cord);
    }
    if (kind === 'flask') {
      fill(ctx, tone.burn, 'M-8 -30L-5.6 -44Q0 -50 5.6 -44L8 -30Z');
      fill(ctx, tone.leather, 'M-6 -31L-4 -43Q0 -47.4 4 -43L6 -31Z');
    }
    const skin = body(form, tip, bands);
    if (form.mouth) mouth(form, tip);
    if (kind === 'rattle' && netted < extras * 0.8) seedNet(ctx, skin, tone);
    if (form.waist !== undefined && strapped < extras) strap(ctx, skin, tone, form.waist, cords, pixels);
  }
}

/** Shells, beans and beads that fill the gaps; about 50 from the middle to the edge */
function trinket(ctx: Ctx, tone: Tone, kind: number, rand: Rand, pixels: number) {
  const own = rolls(rand, 8);
  if (kind < 0.34) {
    cowrie(ctx, tone, 0, 0, 34, 0, pixels);
  } else if (kind < 0.67) {
    for (let i = 0; i < 3; i++) {
      const angle = (i / 3) * TAU + own[i];
      const [x, y] = [Math.cos(angle) * 21, Math.sin(angle) * 21];
      const color = i === 1 ? tone.shell : i ? tone.leather : tone.bead;
      fill(ctx, tone.burn, `E${x} ${y} 18 13 ${angle + own[i + 3] * 3}`);
      fill(ctx, color, `E${x} ${y} 15.6 10.8 ${angle + own[i + 3] * 3}`);
      fill(ctx, contrastingColor(color, [tone.burn, tone.cut], 2), `E${x} ${y} 4.6 3 ${angle + own[i + 3] * 3}`);
    }
  } else {
    line(ctx, tone.leather, 3, 'E0 0 27 25');
    const beads = (radius: number, own?: number): Marks =>
      Array.from({ length: 11 }, (_, i) => i)
        .filter((i) => own === undefined || i % 3 === own)
        .map((i) => ['E', [Math.cos((i / 11) * TAU) * 27, Math.sin((i / 11) * TAU) * 25, radius, radius]]);
    fill(ctx, tone.burn, beads(7.8));
    [tone.bead, tone.shell, tone.leather].forEach((color, i) => fill(ctx, color, beads(6.2, i)));
    cowrie(ctx, tone, 0, 26, 13, 0.2, pixels);
  }
}

// scheme-mode: semantic — warm colours for the gourds, lightest colour for cuts and shells, a cool or plain colour for the cloth
export const carvedGourdBands: PatternGenerator = {
  name: 'carved-gourd-bands',
  displayName: 'Carved Gourd Bands',
  description:
    'Dried gourds as bowls, bottles, flasks, ladles and rattles, carved and burned with bands of lizards, fish, birds, waves and triangles that curve around their bodies, with leather straps, cowrie shells and seeds.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { width, height } = options;
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gourdSize = getParam(options, paramDefs, 'gourdSize');
    const carving = getParam(options, paramDefs, 'carving');
    const extras = getParam(options, paramDefs, 'extras');
    const granularity = getParam(options, paramDefs, 'granularity');
    const layout = forkRand(rand);
    const [clothRoll, weave] = rolls(rand, 2);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = [...new Set(withoutColor(withoutColor(byLight, ink), pale))].filter((color) => contrastRatio(color, pale) >= 1.15);
    const poor = found.length < 2;
    const tint = (t: number) => lerpColor(ink, pale, t);
    const gold = poor ? tint(0.7) : nearestHue(found, 42);
    const rust = poor ? tint(0.5) : nearestHue(withoutColor(found, gold), 14);
    const cool = poor ? [tint(0.24)] : [nearestHue(withoutColor(found, gold), 215), nearestHue(withoutColor(found, gold), 150)];
    const skins = poor ? [tint(0.78), tint(0.64), tint(0.54)] : [lerpColor(gold, rust, 0.12), lerpColor(gold, rust, 0.45), lerpColor(rust, ink, 0.22), lerpColor(lerpColor(gold, rust, 0.6), ink, 0.42), lerpColor(gold, pale, 0.3)];
    const cloth = clothRoll < 0.4 ? lerpColor(pale, poor ? ink : cool[0], 0.1) : lerpColor(pick(cool, weave), ink, poor ? 0.2 : 0.3);
    const beads = poor ? [tint(0.2), tint(0.6)] : withoutColor(found, gold);

    // ── Cloth with small woven marks, on the same endless plane as the gourds ──
    const unit = (Math.min(width, height) / granularity) * gourdSize;
    ctx.fillStyle = cloth;
    ctx.fillRect(0, 0, width, height);
    const thread = lerpColor(cloth, contrastingColor(cloth, [pale, ink], 2.5), 0.2);
    const cell = unit * 0.085;
    const [across, down] = [Math.ceil(width / 2 / cell) + 1, Math.ceil(height / 2 / cell) + 1];
    ctx.strokeStyle = thread;
    ctx.lineWidth = Math.max(0.7, cell * 0.07);
    ctx.lineCap = 'butt';
    ctx.beginPath();
    for (let row = -down; row <= down; row++) for (let col = -across; col <= across; col++) {
      const [x, y] = [width / 2 + (col + (row % 2 ? 0.5 : 0)) * cell, height / 2 + row * cell];
      const reach = cell * 0.2;
      if (row % 4 === 0) {
        ctx.moveTo(x - reach, y);
        ctx.lineTo(x + reach, y);
        ctx.moveTo(x, y - reach);
        ctx.lineTo(x, y + reach);
      } else {
        ctx.moveTo(x - reach, y + reach * 0.7);
        ctx.lineTo(x, y - reach * 0.7);
        ctx.lineTo(x + reach, y + reach * 0.7);
      }
    }
    ctx.stroke();

    const items = tossLayout(layout, {
      width,
      height,
      granularity: granularity / gourdSize,
      gap: 0,
      tiers: [
        { radius: 0.235, jitter: 0.07 },
        { radius: 0.15, jitter: 0.12 },
        { radius: 0.092, jitter: 0.12 },
        { radius: 0.036, jitter: 0.32 },
      ],
    });
    // Shells and seeds lie under the gourds that lean over them.
    for (const { x, y, r, rotation, tier, rand: own } of [...items.filter((item) => item.tier > 2), ...items.filter((item) => item.tier <= 2)]) {
      const [kindRoll, skinRoll, tilt, bead, there, leatherRoll] = rolls(own, 6);
      const shapes = forkRand(own);
      if (tier > 2 && there > extras) continue;
      const size = r / (tier > 2 ? 50 : 45);
      if (Math.abs(x - width / 2) > width / 2 + r * 1.3 || Math.abs(y - height / 2) > height / 2 + r * 1.3) continue;
      const kind = pick([BIG, MIDDLE, LITTLE][Math.min(2, tier)], kindRoll);
      const skin = contrastingColor(cloth, [pick(skins, skinRoll), ...skins], 1.35);
      const tone: Tone = {
        skin,
        burn: lerpColor(skin, ink, poor ? 0.92 : 0.82),
        cut: lerpColor(pale, skin, 0.08),
        leather: poor ? tint(0.3) : lerpColor(pick([rust, gold], leatherRoll), ink, 0.38),
        shell: lerpColor(pale, gold, 0.08),
        bead: pick(beads, bead),
      };
      const lying = kind === 'rattle' || kind === 'ladle' || kind === 'canteen' ? rotation : kind === 'bowl' || kind === 'lidded' ? (tilt - 0.5) * 0.3 : (tilt - 0.5) * 0.9;
      ctx.save();
      ctx.translate(x, y);
      if (tier <= 2) {
        ctx.fillStyle = withAlpha(ink, 0.22);
        ctx.beginPath();
        const low = kind === 'bowl' ? 30 : 38;
        ctx.ellipse(size * 5, size * low * Math.cos(lying) * 0.62 + size * 6, size * (kind === 'bowl' || kind === 'lidded' ? 48 : 38), size * 25, 0, 0, TAU);
        ctx.fill();
      }
      ctx.rotate(tier > 2 ? rotation : lying);
      ctx.scale(size, size);
      if (tier > 2) trinket(ctx, tone, kindRoll, shapes, size);
      else gourd(ctx, kind, tone, carving, extras, shapes, size);
      ctx.restore();
    }
  },
};
