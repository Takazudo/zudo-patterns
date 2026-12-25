import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'motifSize', label: 'Motif Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'folds', label: 'Folds', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'streetLight', label: 'Street Light', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
/** Lengths are hundredths of a storey. The sill is where a window's glass ends. */
const SILL = 15;
const WINDOW = 100;
const PIER = 17;
const BAY = WINDOW + PIER;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The path calls that `trace` needs, so a path can also go to a cloth that bends it. */
type Pencil = Pick<Ctx, 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'bezierCurveTo' | 'closePath' | 'ellipse'>;

type Marks = Array<readonly [string, number[]]>;

const parse = (text: string): Marks =>
  [...text.matchAll(/([A-Z])([^A-Z]*)/g)].map(([, name, rest]) => [name, (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number)]);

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

function shape(ctx: Ctx, color: string, path: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, path);
  ctx.fill();
}
function stroke(ctx: Ctx, color: string, width: number, path: string) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, path);
  ctx.stroke();
}

// ── Lace ────────────────────────────────────────────────────────────────────

/** Bends everything drawn through it like the cloth it is woven into. */
class Cloth implements Pencil {
  private x = 0;
  private y = 0;
  private startX = 0;
  private startY = 0;
  private cos = 1;
  private sin = 0;
  private scale = 1;
  private flip = 1;
  private cx = 0;
  private cy = 0;

  constructor(private readonly ctx: Ctx, readonly bend: (x: number, y: number) => Dot, private readonly step: number) {}

  /** Where the next motif sits on the flat cloth */
  at(cx: number, cy: number, scale: number, turn: number, flip: number) {
    Object.assign(this, { cx, cy, scale, flip, cos: Math.cos(turn), sin: Math.sin(turn) });
  }
  private put(x: number, y: number, start = false) {
    const [px, py] = [x * this.scale * this.flip, y * this.scale];
    const [bx, by] = this.bend(this.cx + px * this.cos - py * this.sin, this.cy + px * this.sin + py * this.cos);
    if (start) this.ctx.moveTo(bx, by);
    else this.ctx.lineTo(bx, by);
    this.x = x;
    this.y = y;
  }
  moveTo(x: number, y: number) {
    this.put(x, y, true);
    this.startX = x;
    this.startY = y;
  }
  lineTo(x: number, y: number) {
    const [x0, y0] = [this.x, this.y];
    const count = Math.max(1, Math.min(60, Math.ceil((Math.hypot(x - x0, y - y0) * this.scale) / this.step)));
    for (let i = 1; i <= count; i++) this.put(mix(x0, x, i / count), mix(y0, y, i / count));
  }
  quadraticCurveTo(ax: number, ay: number, x: number, y: number) {
    const [x0, y0] = [this.x, this.y];
    this.bezierCurveTo(mix(x0, ax, 2 / 3), mix(y0, ay, 2 / 3), mix(x, ax, 2 / 3), mix(y, ay, 2 / 3), x, y);
  }
  bezierCurveTo(ax: number, ay: number, bx: number, by: number, x: number, y: number) {
    const [x0, y0] = [this.x, this.y];
    const long = (Math.hypot(ax - x0, ay - y0) + Math.hypot(bx - ax, by - ay) + Math.hypot(x - bx, y - by)) * this.scale;
    const count = Math.max(2, Math.min(16, Math.ceil(long / this.step)));
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      const u = 1 - t;
      const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      this.put(p * x0 + q * ax + r * bx + s * x, p * y0 + q * ay + r * by + s * y);
    }
  }
  ellipse(x: number, y: number, rx: number, ry: number, turn: number) {
    const count = Math.max(8, Math.min(28, Math.ceil((Math.max(rx, ry) * this.scale * 6) / this.step)));
    for (let i = 1; i <= count; i++) {
      const angle = (i / count) * TAU;
      const [px, py] = [Math.cos(angle) * rx, Math.sin(angle) * ry];
      this.put(x + px * Math.cos(turn) - py * Math.sin(turn), y + px * Math.sin(turn) + py * Math.cos(turn));
    }
    this.ctx.closePath();
  }
  closePath() {
    this.ctx.closePath();
    this.x = this.startX;
    this.y = this.startY;
  }
}

/** Dense stitches with holes for the lines inside, and half dense ones. About 100 across. */
interface Motif {
  dense: Marks;
  loose: Marks;
}
const motif = (loose: string, dense: string): Motif => ({ loose: parse(loose), dense: parse(dense) });

const bird = motif(
  'M20 -12C20 -32 30 -50 50 -60C52 -40 46 -20 30 -6ZM-14 6C-34 8 -52 18 -66 38L-48 36L-52 48L-34 38L-28 48L-8 26Z',
  'M57 -11C52 -13 49 -16 46 -18C41 -27 29 -27 22 -18C10 -12 -6 -6 -20 8C-6 22 14 24 28 12C36 6 40 -2 47 -7ZE38 -17 2.4 2.4' +
    'M14 -6C6 -32 -10 -50 -38 -60C-38 -50 -35 -42 -30 -36C-39 -38 -46 -38 -53 -36C-46 -26 -38 -20 -29 -17C-36 -17 -41 -15 -46 -12C-34 -2 -18 4 -2 6Z' +
    'M4 -10C-4 -26 -14 -38 -27 -47C-20 -34 -12 -20 -2 -10ZM-6 -8C-16 -18 -26 -25 -39 -30C-30 -20 -20 -12 -10 -5ZM-10 -2C-18 -7 -26 -10 -35 -11C-28 -6 -20 -1 -12 2Z' +
    'M10 8C18 10 26 6 32 -2C28 10 18 16 8 14Z' +
    'M56 -8C64 0 70 10 70 22L67 22C66 12 61 3 54 -5ZE74 12 7 3.6 -0.6E62 18 7 3.6 0.9E72 26 6 3.4 0.4',
);

const rose = motif(
  'M-26 30C-50 30 -62 44 -64 60C-46 60 -30 50 -22 36ZM26 28C48 26 62 38 66 56C48 58 32 50 22 36ZM-34 -22C-52 -30 -58 -44 -56 -58C-42 -54 -32 -44 -28 -30Z',
  'M0 -44C14 -52 32 -44 34 -30C48 -24 50 -4 40 6C42 22 28 36 14 32C4 42 -14 40 -20 30C-36 30 -46 14 -40 0C-48 -14 -38 -32 -24 -32C-20 -44 -8 -50 0 -44Z' +
    'M-2 -34C-16 -36 -28 -24 -26 -10C-22 -22 -12 -28 -2 -26ZM8 -36C22 -34 32 -22 28 -8C24 -20 16 -26 6 -28ZM32 0C32 14 20 24 6 22C16 16 24 10 26 0ZM-32 4C-28 18 -14 26 0 24C-12 18 -20 12 -24 2Z' +
    'M0 -20C-12 -20 -18 -8 -12 2C-14 -6 -8 -14 2 -14ZM6 -18C16 -14 18 -2 10 6C12 -2 10 -8 4 -12ZM-8 8C0 14 10 12 14 4C8 8 0 8 -6 4ZE1 -3 4 4',
);

const spray = motif(
  'E-30 -22 14 6 -0.9E8 -38 14 6 -2.2E34 2 14 6 0.6',
  'M-56 40C-30 34 -4 14 6 -12C12 -28 24 -42 44 -50C28 -38 18 -26 12 -10C2 18 -26 40 -56 44Z' +
    'E-34 10 17 8 0.9E-12 -8 17 8 1.1E-4 32 17 8 0.1E20 12 17 8 -0.4E34 -20 17 8 -0.2E12 -40 12 6 1.5' +
    'E-34 10 12 1.6 0.9E-12 -8 12 1.6 1.1E-4 32 12 1.6 0.1E20 12 12 1.6 -0.4E34 -20 12 1.6 -0.2E48 -52 8 8E48 -52 3 3E-52 24 5 5E30 34 5 5',
);

const butterfly = motif(
  'M-4 6C-24 10 -36 24 -30 42C-14 42 -4 28 0 12ZM4 6C24 10 36 24 30 42C14 42 4 28 0 12Z',
  'M-3 4C-14 -30 -40 -46 -58 -38C-60 -14 -38 8 -4 10ZM3 4C14 -30 40 -46 58 -38C60 -14 38 8 4 10ZE-38 -20 10 7 0.6E38 -20 10 7 -0.6E-20 -4 5 3.6 0.6E20 -4 5 3.6 -0.6' +
    'M0 -18C4 -12 4 26 0 36C-4 26 -4 -12 0 -18ZM-1 -16C-6 -28 -12 -34 -20 -36C-12 -31 -7 -24 -3 -16ZM1 -16C6 -28 12 -34 20 -36C12 -31 7 -24 3 -16Z',
);

const DIAMOND = parse('M0 -7L2 -2L7 0L2 2L0 7L-2 2L-7 0L-2 -2Z');
const RING = parse('E0 0 0.27 0.27');
const PICOT = parse('E0 0 0.62 0.62');
const HEM_FLOWER = parse(
  'E0 2 11 11M0 -12C-10 -28 10 -28 0 -12ZM14 2C30 -10 30 12 14 2ZM-14 2C-30 -10 -30 12 -14 2ZM9 13C24 16 14 32 9 13ZM-9 13C-24 16 -14 32 -9 13ZE0 2 4 4E34 -8 4 4E-34 -8 4 4',
);
const PICTURES = [bird, rose, spray, rose, bird, butterfly];

interface Panel {
  ctx: Ctx;
  /** Outer and inner edge at the rod and at the hem */
  outer: number;
  innerTop: number;
  innerLow: number;
  top: number;
  low: number;
  /** Size of the flat cloth */
  flat: number;
  count: number;
  phase: number;
  folds: number;
  lace: string;
  shade: string;
  net: number;
  hair: number;
  pictures: number;
  scallop: number;
  valance: boolean;
}

function hang(panel: Panel, rand: Rand) {
  const { ctx, outer, innerTop, innerLow, top, low, flat, count, phase, folds, lace, shade, net, hair, pictures, scallop, valance } = panel;
  const long = low - top;
  const turn = (u: number, v: number) => u * count * TAU + phase + Math.sin(v * 2.4 + phase) * 0.35;
  const scallops = Math.max(2, Math.round(flat / scallop));
  const edge = (x: number) => long + Math.abs(Math.sin((x / flat) * scallops * Math.PI)) * scallop * 0.42;
  // Nothing sewn on may reach past the cut edge of the cloth.
  const bend = (across: number, down: number): Dot => {
    const x = Math.min(flat, Math.max(0, across));
    const y = down > long ? Math.min(down, edge(x) + 1.1) : down;
    const u = x / flat;
    const v = Math.max(0, y / long);
    const wave = turn(u, v);
    const pushed = u + ((folds * 0.92) / (count * TAU)) * Math.sin(wave) * Math.min(1, 0.45 + v);
    const inner = mix(innerTop, innerLow, v * v * (3 - 2 * Math.min(1, v)) * 0.9 + v * 0.1);
    return [mix(outer, inner, pushed), top + y + Math.cos(wave) * folds * 1.7 * Math.min(1, v * 1.2 + 0.1)];
  };
  const cloth = new Cloth(ctx, bend, Math.max(1.1, hair * 2.4));
  const outline = () => {
    cloth.at(0, 0, 1, 0, 1);
    cloth.moveTo(0, 0);
    cloth.lineTo(flat, 0);
    cloth.lineTo(flat, edge(flat));
    const steps = scallops * 8;
    for (let i = steps; i >= 0; i--) cloth.lineTo((i / steps) * flat, edge((i / steps) * flat));
    cloth.closePath();
  };

  ctx.fillStyle = withAlpha(lace, valance ? 0.3 : 0.14);
  ctx.beginPath();
  outline();
  ctx.fill();

  // Folds: threads lie closer in a valley, so it is brighter there, with a soft shade beside it.
  const slices = count * 14;
  for (let i = 0; i < slices; i++) {
    const wave = turn((i + 0.5) / slices, 0.5);
    const valley = Math.max(0, -Math.cos(wave)) ** 1.5;
    const side = Math.max(0, -Math.sin(wave)) ** 2;
    const [xa, xb] = [(i / slices) * flat, ((i + 1.12) / slices) * flat];
    for (const [color, strength] of [[lace, valley * 0.34], [shade, side * 0.3]] as const) {
      if (strength * folds < 0.02) continue;
      ctx.fillStyle = withAlpha(color, strength * mix(0.5, 1, folds));
      ctx.beginPath();
      cloth.at(0, 0, 1, 0, 1);
      cloth.moveTo(xa, 0);
      cloth.lineTo(xb, 0);
      cloth.lineTo(xb, edge(xb));
      cloth.lineTo(xa, edge(xa));
      ctx.fill();
    }
  }

  // Net
  cloth.at(0, 0, 1, 0, 1);
  ctx.strokeStyle = withAlpha(lace, 0.52);
  ctx.lineWidth = Math.max(0.17, hair * 0.75);
  for (let x = net / 2; x < flat; x += net) {
    ctx.beginPath();
    cloth.moveTo(x, 0);
    cloth.lineTo(x, edge(x));
    ctx.stroke();
  }
  for (let y = net / 2; y < long; y += net) {
    ctx.beginPath();
    cloth.moveTo(0, y);
    cloth.lineTo(flat, y);
    ctx.stroke();
  }

  const sew = ({ dense, loose }: Motif, x: number, y: number, size: number, angle: number, flip: number) => {
    cloth.at(x, y, size / 100, angle, flip);
    ctx.fillStyle = withAlpha(lace, 0.52);
    ctx.beginPath();
    trace(cloth, loose);
    ctx.fill('evenodd');
    ctx.fillStyle = withAlpha(lace, 0.96);
    ctx.beginPath();
    trace(cloth, dense);
    ctx.fill('evenodd');
  };

  // Border: a dense band with eyelets, then flowers in every scallop
  const band = valance ? 2.2 : 3.4;
  const hem = long - (valance ? 2.4 : 5.4);
  if (!valance) {
    // Half-drop rows of pictures, mirrored from row to row
    const columns = Math.max(1, Math.round(flat / (25 * pictures)));
    const cell = flat / columns;
    const rows = Math.ceil((hem - 14) / (cell * 0.98)) + 1;
    const [start] = rolls(rand, 1);
    const from = Math.floor(start * PICTURES.length);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col <= columns; col++) {
        const own = forkRand(rand);
        const [lean] = rolls(own, 1);
        const x = (col + (row % 2 ? 0 : 0.5)) * cell;
        const y = hem - (row + 0.56) * cell * 0.98;
        if (y < 9) continue;
        const outside = x < cell * 0.3 || x > flat - cell * 0.3;
        const picture = PICTURES[(from + row * 2 + col * (row % 2 ? 3 : 1)) % PICTURES.length];
        if (outside) sew(spray, x < flat / 2 ? cell * 0.26 : flat - cell * 0.26, y, cell * 0.56, x < flat / 2 ? 0.5 : -0.5, x < flat / 2 ? 1 : -1);
        else sew(picture, x, y, cell * 0.8, (lean - 0.5) * 0.24, (row + col) % 2 ? 1 : -1);
      }
    }
    // Dots between the pictures
    ctx.fillStyle = withAlpha(lace, 0.9);
    ctx.beginPath();
    for (let row = 0; row < rows * 2 + 1; row++) {
      for (let col = 0; col <= columns * 2; col++) {
        if ((row + col) % 2) continue;
        const y = hem - (row * 0.5 + 0.08) * cell * 0.98;
        if (y < 2) continue;
        cloth.at((col / (columns * 2)) * flat, y, cell / 100, 0, 1);
        trace(cloth, DIAMOND);
      }
    }
    ctx.fill();
  }
  ctx.fillStyle = withAlpha(lace, 0.86);
  ctx.beginPath();
  cloth.at(0, 0, 1, 0, 1);
  cloth.moveTo(0, hem);
  cloth.lineTo(flat, hem);
  cloth.lineTo(flat, hem + band);
  cloth.lineTo(0, hem + band);
  cloth.closePath();
  const eyelets = Math.max(4, Math.round(flat / (band * 1.25)));
  for (let i = 0; i < eyelets; i++) {
    cloth.at(((i + 0.5) / eyelets) * flat, hem + band / 2, band, 0, 1);
    trace(cloth, RING);
  }
  ctx.fill('evenodd');
  for (let i = 0; i < scallops; i++) {
    cloth.at(((i + 0.5) / scallops) * flat, long + scallop * 0.05, scallop / 100, 0, 1);
    ctx.fillStyle = withAlpha(lace, 0.92);
    ctx.beginPath();
    trace(cloth, HEM_FLOWER);
    ctx.fill('evenodd');
  }

  // Corded edges
  ctx.strokeStyle = lace;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(valance ? 0.7 : 0.9, hair * 1.4);
  ctx.beginPath();
  outline();
  ctx.stroke();
  // Picots along the scallops
  ctx.fillStyle = lace;
  ctx.beginPath();
  const picots = scallops * 7;
  for (let i = 0; i <= picots; i++) {
    const x = (i / picots) * flat;
    cloth.at(x, edge(x) + 0.5, 1, 0, 1);
    trace(cloth, PICOT);
  }
  ctx.fill();
}

// ── The street outside, and what stands on the sill ─────────────────────────

interface Look {
  lace: string;
  ink: string;
  night: string;
  skyLow: string;
  walls: string[];
  lamp: string;
  frame: string;
  frameLight: string;
  frameDark: string;
  paper: string;
  paperMark: string;
  leaf: string;
  pots: string[];
  cats: string[];
  brights: string[];
}

/** Everything behind the glass, from x = -50 to 50 and down to the sill */
function street(ctx: Ctx, look: Look, light: number, high: number, rand: Rand) {
  const { night, skyLow, lamp, ink } = look;
  const bands = [night, lerpColor(night, skyLow, 0.3), lerpColor(night, skyLow, 0.62), skyLow];
  bands.forEach((color, i) => {
    ctx.fillStyle = color;
    ctx.fillRect(-52, i === 0 ? -high : -[0, 72, 58, 46][i], 104, high);
  });
  const [moonX, moonY, shift, treeX, lampX] = rolls(rand, 5);
  shape(ctx, lerpColor(lamp, look.lace, 0.5), `E${mix(-20, 24, moonX)} ${-mix(70, 80, moonY)} 5 5`);
  shape(ctx, bands[1], `E${mix(-20, 24, moonX) + 2.4} ${-mix(70, 80, moonY) - 1.4} 4.2 4.2`);

  let x = -60 + shift * 14;
  for (let i = 0; i < 8; i++) {
    const [wide, tall, tone, roof, chimney] = rolls(rand, 5);
    const lit = rolls(rand, 12);
    const w = mix(15, 23, wide);
    const h = mix(22, 38, tall);
    const wall = pick(look.walls, tone);
    const top = -SILL - h;
    ctx.fillStyle = wall;
    ctx.fillRect(x, top, w + 0.2, h + 2);
    ctx.fillStyle = lerpColor(wall, night, 0.5);
    ctx.beginPath();
    if (roof < 0.55) {
      ctx.moveTo(x - 1, top);
      ctx.lineTo(x + w / 2, top - w * 0.52);
      ctx.lineTo(x + w + 1, top);
    } else {
      ctx.moveTo(x - 1, top);
      ctx.lineTo(x + w * 0.16, top - 6.5);
      ctx.lineTo(x + w * 0.84, top - 6.5);
      ctx.lineTo(x + w + 1, top);
    }
    ctx.fill();
    ctx.fillRect(x + w * (chimney < 0.5 ? 0.2 : 0.68), top - w * 0.42, 2.6, 6);
    const columns = w > 19 ? 3 : 2;
    for (let k = 0; k < columns * 3; k++) {
      const [cx, cy] = [x + ((k % columns) + 0.5) * (w / columns), top + 3.6 + Math.floor(k / columns) * 9.6];
      if (cy > -SILL - 5) continue;
      const on = lit[k] < 0.2 + light * 0.62;
      ctx.fillStyle = on ? lerpColor(lamp, wall, lit[(k + 5) % 12] * 0.3) : lerpColor(wall, night, 0.66);
      ctx.fillRect(cx - 1.7, cy, 3.4, 5);
      ctx.fillStyle = wall;
      ctx.fillRect(cx - 0.25, cy, 0.5, 5);
      ctx.fillRect(cx - 1.7, cy + 2, 3.4, 0.5);
    }
    x += w;
  }
  ctx.fillStyle = lerpColor(night, ink, 0.3);
  ctx.fillRect(-52, -SILL - 4, 104, 6);
  // Bare tree
  const tx = mix(-34, 34, treeX);
  stroke(ctx, lerpColor(night, ink, 0.55), 1.5, `M${tx} -14L${tx + 0.6} -33`);
  stroke(ctx, lerpColor(night, ink, 0.55), 0.8, `M${tx} -28Q${tx - 5} -36 ${tx - 9} -46M${tx + 0.5} -32Q${tx + 5} -40 ${tx + 8} -50M${tx + 0.6} -33Q${tx - 1} -44 ${tx + 1} -54M${tx - 5} -37Q${tx - 5} -44 ${tx - 3} -48M${tx + 4} -39Q${tx + 10} -42 ${tx + 13} -42`);
  // Lamps, far and near, with soft halos
  for (const [lx, size] of [[mix(-42, -24, lampX), 1.05], [mix(12, 34, lampX), 1.2], [mix(-14, 2, lampX), 0.72]]) {
    const foot = -SILL + 1;
    const head = foot - 36 * size;
    for (const [r, strength] of [[15, 0.12], [10, 0.18], [6, 0.3]]) shape(ctx, withAlpha(lamp, strength * mix(0.4, 1.3, light)), `E${lx} ${head} ${r * size * mix(0.6, 1.15, light)} ${r * size * mix(0.6, 1.15, light)}`);
    stroke(ctx, ink, 0.9 * size, `M${lx} ${foot}L${lx} ${head + 3}`);
    shape(ctx, lerpColor(lamp, look.lace, 0.45), `E${lx} ${head} ${2.5 * size} ${2.9 * size}`);
    stroke(ctx, ink, 0.7 * size, `M${lx - 2.6 * size} ${head + 2.8 * size}L${lx + 2.6 * size} ${head + 2.8 * size}M${lx - 2.2 * size} ${head - 3 * size}L${lx + 2.2 * size} ${head - 3 * size}`);
  }
}

/** Seen from behind: it watches the street. */
function cat(ctx: Ctx, look: Look, coat: string, x: number, flip: number, turn: number) {
  const mark = lerpColor(coat, contrastingColor(coat, [look.ink, look.lace], 2), 0.6);
  ctx.save();
  ctx.translate(x, -SILL + 0.6);
  ctx.scale(flip, 1);
  stroke(ctx, coat, 2.9, 'M7 -2C15 -1 14 6 10 9C8 11 9 14 12 14');
  stroke(ctx, mark, 2.9, 'M9.6 9.6C8 11.4 9 14 12 14');
  shape(ctx, coat, 'M-10 0C-13 -10 -9 -20 -5 -24L5 -24C9 -20 13 -10 10 0Z');
  ctx.save();
  ctx.translate(0, -27);
  ctx.rotate((turn - 0.5) * 0.3);
  shape(ctx, coat, 'M-7.6 1C-8.6 -5 -7.4 -8 -7 -9L-6.8 -15L-2.4 -10.6Q0 -11.2 2.4 -10.6L6.8 -15L7 -9C7.4 -8 8.6 -5 7.6 1C6 6 -6 6 -7.6 1Z');
  stroke(ctx, mark, 1, 'M0 -10L0 -5M-2.6 -9.6L-2.4 -6M2.6 -9.6L2.4 -6');
  ctx.restore();
  stroke(ctx, mark, 1.2, 'M-9.6 -11Q-6 -12 -4.4 -9.6M9.6 -11Q6 -12 4.4 -9.6M-10.4 -6Q-7 -7 -5.4 -4.8M10.4 -6Q7 -7 5.4 -4.8M-7 -16Q-4.6 -17 -3.4 -15M7 -16Q4.6 -17 3.4 -15');
  ctx.restore();
}

function pot(ctx: Ctx, look: Look, x: number, rand: Rand) {
  const [kind, tone, flower, size] = rolls(rand, 4);
  const color = pick(look.pots, tone);
  const bloom = contrastingColor(look.leaf, [pick(look.brights, flower), ...look.brights, look.lace], 1.4);
  const dark = lerpColor(look.leaf, look.ink, 0.3);
  ctx.save();
  ctx.translate(x, -SILL + 0.8);
  ctx.scale(mix(0.95, 1.12, size), mix(0.95, 1.12, size));
  if (kind < 0.5) {
    // Geranium
    stroke(ctx, dark, 0.9, 'M0 -10Q-3 -18 -6 -25M0 -10Q1 -20 1 -30M0 -10Q4 -18 8 -24');
    shape(ctx, dark, 'E-6 -14 5 3.6 0.4E6 -13 5 3.6 -0.4E0 -17 5 4');
    shape(ctx, look.leaf, 'E-3 -12 4.4 3E4 -17 4 3 -0.3E-7 -18 3.6 2.6 0.5');
    for (const [fx, fy, r] of [[-6, -26, 4], [1, -31, 4.6], [8, -25, 3.8]]) {
      for (let i = 0; i < 6; i++) shape(ctx, i % 2 ? bloom : lerpColor(bloom, look.lace, 0.25), `E${(fx + Math.cos((i / 6) * TAU) * r * 0.55).toFixed(2)} ${(fy + Math.sin((i / 6) * TAU) * r * 0.5).toFixed(2)} ${r * 0.5} ${r * 0.46}`);
    }
  } else if (kind < 0.78) {
    // Cactus
    shape(ctx, look.leaf, 'M-4.6 -8C-6 -30 6 -30 4.6 -8Z');
    stroke(ctx, look.leaf, 3.4, 'M4 -14L9 -14L9 -20M-4 -18L-8.4 -18L-8.4 -24');
    stroke(ctx, dark, 0.6, 'M-1.8 -10L-2 -23M1.8 -10L2 -23M0 -10L0 -24');
    shape(ctx, bloom, 'E0 -25.4 2.6 1.8E9 -21.6 1.6 1.4');
  } else {
    // Ivy that trails over the edge
    stroke(ctx, dark, 0.8, 'M-3 -10C-12 -16 -14 -4 -13 6M3 -10C12 -18 15 -6 14 3M0 -10Q0 -18 3 -22');
    shape(ctx, look.leaf, 'E-8 -13 3 2 0.5E-13 -7 3 2 1.2E-13 1 3 2 1.8E-12 7 2.4 1.8 1E8 -14 3 2 -0.5E14 -8 3 2 -1.2E14 0 3 2 -1.8E1 -15 3.4 2.4E3 -22 3 2 -0.8E-2 -19 3 2 0.6');
  }
  shape(ctx, color, 'M-7 -11L7 -11L5.4 0L-5.4 0Z');
  shape(ctx, lerpColor(color, look.lace, 0.3), 'M-7.8 -12.4L7.8 -12.4L7.4 -9L-7.4 -9Z');
  ctx.restore();
}

// scheme-mode: semantic — lightest colour for the lace, darkest and blue for the evening, a warm one for the lamps
export const laceCurtainWindow: PatternGenerator = {
  name: 'lace-curtain-window',
  displayName: 'Lace Curtain Window',
  description:
    'White lace curtains with birds, roses, butterflies and leaves in fine net hang in soft folds before an evening street. A cat and flower pots sit on the windowsill, and warm lamps shine through the scalloped lace.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const motifSize = getParam(options, paramDefs, 'motifSize');
    const folds = getParam(options, paramDefs, 'folds');
    const streetLight = getParam(options, paramDefs, 'streetLight');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const [slide, paperRoll, frameRoll, glowRoll] = rolls(rand, 4);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = [...new Set(withoutColor(withoutColor(byLight, ink), pale))].filter((color) => contrastRatio(color, pale) >= 1.25);
    const poor = found.length < 2;
    const tint = (t: number) => lerpColor(ink, pale, t);
    const colors = poor ? [tint(0.3), tint(0.5), tint(0.16)] : found;
    const blue = poor ? tint(0.24) : nearestHue(colors, 220);
    const warm = poor ? tint(0.86) : nearestHue(withoutColor(colors, blue), 42);
    const leaf = poor ? tint(0.36) : nearestHue(withoutColor(colors, blue), 135);
    const night = lerpColor(blue, ink, poor ? 0.62 : 0.56);
    const glow = pick([10, 330, 35], glowRoll);
    const paper = lerpColor(pick(withoutColor(colors, warm), paperRoll), ink, poor ? 0.1 : 0.32);
    const frame = frameRoll < 0.5 ? lerpColor(pale, blue, 0.3) : lerpColor(poor ? tint(0.4) : nearestHue(colors, 26), ink, 0.42);
    const look: Look = {
      lace: pale,
      ink,
      night,
      skyLow: lerpColor(poor ? tint(0.52) : nearestHue(withoutColor(colors, blue), glow), night, 0.36),
      walls: colors.map((color) => lerpColor(color, night, 0.62)),
      lamp: lerpColor(warm, pale, 0.18),
      frame,
      frameLight: lerpColor(frame, pale, 0.4),
      frameDark: lerpColor(frame, ink, 0.4),
      paper,
      paperMark: lerpColor(paper, pale, 0.16),
      leaf: lerpColor(leaf, ink, 0.12),
      pots: colors.map((color) => contrastingColor(night, [color, lerpColor(color, pale, 0.3)], 1.6)),
      cats: (poor ? [tint(0.05), tint(0.3), tint(0.5)] : [lerpColor(nearestHue(withoutColor(colors, blue), 26), pale, 0.1), pale, lerpColor(pale, night, 0.42), warm]).filter(
        (coat, i) => i === 0 || contrastRatio(coat, lerpColor(night, blue, 0.4)) > 1.9,
      ),
      brights: colors,
    };

    // ── Storeys ──
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity / 100;
    const storeys = Math.max(1, Math.round(height / (unit * 100)));
    const high = height / storeys / unit;
    const hair = 1 / unit;
    const half = width / unit / 2;
    const bays = Math.ceil(half / BAY) + 1;
    const net = Math.max(1.55, 4.6 * hair);

    for (let storey = 0; storey < storeys; storey++) {
      const row = storey - Math.floor(storeys / 2);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, (height * storey) / storeys, width, height / storeys + 1);
      ctx.clip();
      ctx.translate(width / 2, (height * (storey + 1)) / storeys);
      ctx.scale(unit, unit);
      // Wallpaper with stripes and small sprigs
      ctx.fillStyle = look.paper;
      ctx.fillRect(-half, -high - 1, half * 2, high + 2);
      for (let bay = -bays; bay <= bays; bay++) {
        const own = place(bay, row);
        const [catSide, catX, potShift, catTurn, foldA, foldB, foldC, catThere, widthRoll, catCoat] = rolls(own, 10);
        const outside = forkRand(own);
        const potA = forkRand(own);
        const potB = forkRand(own);
        const potC = forkRand(own);
        const laceA = forkRand(own);
        const laceB = forkRand(own);
        const laceC = forkRand(own);
        const x0 = bay * BAY + (slide - 0.5) * 44 + (row % 2 ? BAY / 2 : 0);
        if (Math.abs(x0) - BAY / 2 - 4 > half) continue;
        ctx.save();
        ctx.translate(x0, 0);
        for (let i = 0; i < 2; i++) {
          ctx.fillStyle = look.paperMark;
          ctx.fillRect(WINDOW / 2 + 3 + i * 9.4, -high - 1, 1.2, high + 1);
          for (let y = 6; y < high; y += 13) shape(ctx, look.paperMark, `E${WINDOW / 2 + 8.4} ${-y} 1.5 2.4E${WINDOW / 2 + 6.4} ${-y + 2.6} 1.6 1 0.6E${WINDOW / 2 + 10.4} ${-y + 2.6} 1.6 1 -0.6`);
        }
        ctx.save();
        ctx.beginPath();
        ctx.rect(-WINDOW / 2, -high - 1, WINDOW, high + 1 - SILL);
        ctx.clip();
        street(ctx, look, streetLight, high + 2, outside);
        ctx.restore();

        // Frame of the window: two casements with a cross bar
        const bar = (x: number, y: number, w: number, h: number) => {
          ctx.fillStyle = look.frame;
          ctx.fillRect(x, y, w, h);
          ctx.fillStyle = look.frameLight;
          if (h > w) ctx.fillRect(x, y, w * 0.3, h);
          else ctx.fillRect(x, y, w, h * 0.3);
          ctx.fillStyle = look.frameDark;
          if (h > w) ctx.fillRect(x + w * 0.82, y, w * 0.18, h);
          else ctx.fillRect(x, y + h * 0.8, w, h * 0.2);
        };
        bar(-WINDOW / 2, -66, WINDOW, 1.9);
        bar(-1.6, -high - 1, 3.2, high + 1 - SILL);
        bar(-WINDOW / 2 - 2.6, -high - 1, 3.4, high + 1 - SILL);
        bar(WINDOW / 2 - 0.8, -high - 1, 3.4, high + 1 - SILL);

        // Sill, pots and the cat
        const flip = catSide < 0.5 ? 1 : -1;
        ctx.fillStyle = look.frame;
        ctx.fillRect(-WINDOW / 2 - 5, -SILL, WINDOW + 10, 3.6);
        ctx.fillStyle = look.frameLight;
        ctx.fillRect(-WINDOW / 2 - 5, -SILL, WINDOW + 10, 1.2);
        ctx.fillStyle = look.frameDark;
        ctx.fillRect(-WINDOW / 2 - 3, -SILL + 3.6, WINDOW + 6, 1.5);
        pot(ctx, look, flip * mix(-39, -34, potShift), potA);
        pot(ctx, look, flip * mix(27, 32, potShift), potB);
        if (catThere < 0.86) cat(ctx, look, pick(look.cats, catCoat), flip * mix(-2, 7, catX), flip, catTurn);
        else pot(ctx, look, flip * mix(-3, 5, catX), potC);

        // ── Curtains ──
        const gap = mix(9, 16, widthRoll);
        const hung = { ctx, top: -high + 4, folds, lace: look.lace, shade: night, net, hair, pictures: motifSize, valance: false, scallop: 9 };
        hang({ ...hung, outer: -WINDOW / 2 - 4, innerTop: -1, innerLow: -gap, low: -SILL - 8, flat: 54, count: 5, phase: foldA * TAU }, laceA);
        hang({ ...hung, outer: WINDOW / 2 + 4, innerTop: 1, innerLow: gap + 2, low: -SILL - 8, flat: 54, count: 5, phase: foldB * TAU }, laceB);
        hang({ ...hung, outer: -WINDOW / 2 - 5, innerTop: WINDOW / 2 + 5, innerLow: WINDOW / 2 + 5, low: -high + 15, flat: 118, count: 12, phase: foldC * TAU, valance: true, scallop: 9.8 }, laceC);
        const rod = lerpColor(warm, ink, 0.2);
        stroke(ctx, rod, 1.9, `M${-WINDOW / 2 - 7} ${-high + 3.4}L${WINDOW / 2 + 7} ${-high + 3.4}`);
        shape(ctx, rod, `E${-WINDOW / 2 - 7.4} ${-high + 3.4} 2.2 2.2E${WINDOW / 2 + 7.4} ${-high + 3.4} 2.2 2.2`);
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
