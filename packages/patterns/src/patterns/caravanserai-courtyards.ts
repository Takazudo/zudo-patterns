import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'courtyardSize', label: 'Courtyard Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament (fineness of the star tiles)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1]];

// ── Star tiles ──

interface Tile { n: number; x: number; y: number; turn: number }
interface Tiling {
  a: readonly [number, number];
  b: readonly [number, number];
  tiles: Tile[];
  /** The angle between an edge and the lines that leave its middle. */
  angle: number;
}

const ROOT3 = Math.sqrt(3);
/** Regular polygons with edges of length 1; a star stands in each, touching the middles of its edges. */
const TILINGS: readonly Tiling[] = (() => {
  const L8 = 1 + Math.SQRT2;
  const hex = (long: number): Pick<Tiling, 'a' | 'b'> => ({ a: [long, 0], b: [long / 2, (long * ROOT3) / 2] });
  /** The two places in a cell of a triangle lattice that lie between three corners. */
  const middles = (long: number, n: number, away: boolean): Tile[] =>
    [1, 2].map((k) => {
      const [x, y] = [(long * 1.5 * k) / 3, (long * ROOT3 * k) / 6];
      return { n, x, y, turn: Math.atan2(-y, -x) + (k === 2 ? Math.PI / 3 : 0) + (away ? Math.PI : 0) };
    });
  const edges = (long: number): Tile[] =>
    [0, 1, 2].map((k) => {
      const turn = (k * Math.PI) / 3;
      return { n: 4, x: (Math.cos(turn) * long) / 2, y: (Math.sin(turn) * long) / 2, turn };
    });
  const deg = Math.PI / 180;
  return [
    { a: [L8, 0], b: [0, L8], angle: 67.5 * deg, tiles: [{ n: 8, x: 0, y: 0, turn: 0 }, { n: 4, x: L8 / 2, y: L8 / 2, turn: Math.PI / 4 }] },
    { ...hex(2), angle: 60 * deg, tiles: [{ n: 6, x: 0, y: 0, turn: Math.PI / 6 }, ...middles(2, 3, false)] },
    { ...hex(2 + ROOT3), angle: 70 * deg, tiles: [{ n: 12, x: 0, y: 0, turn: 0 }, ...middles(2 + ROOT3, 3, false)] },
    { ...hex(1 + ROOT3), angle: 62 * deg, tiles: [{ n: 6, x: 0, y: 0, turn: 0 }, ...edges(1 + ROOT3), ...middles(1 + ROOT3, 3, true)] },
    { ...hex(3 + ROOT3), angle: 66 * deg, tiles: [{ n: 12, x: 0, y: 0, turn: 0 }, ...edges(3 + ROOT3), ...middles(3 + ROOT3, 6, false)] },
    { a: [L8, 0], b: [0, L8], angle: 45 * deg, tiles: [{ n: 8, x: 0, y: 0, turn: 0 }, { n: 4, x: L8 / 2, y: L8 / 2, turn: Math.PI / 4 }] },
  ];
})();

/** Fills a rectangle with one of the tilings; `edge` is the length of an edge. */
function drawTiles(p: Pen, kind: number, x0: number, y0: number, x1: number, y1: number, edge: number, colors: readonly string[], strap: string) {
  const { ctx } = p;
  p.fill(box(x0, y0, x1, y1), colors[0]);
  if (edge < p.fine * 2.2) return;
  const { a, b, tiles, angle } = TILINGS[kind];
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, y0, x1 - x0, y1 - y0);
  ctx.clip();
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const rowsOf = Math.ceil((y1 - y0) / 2 / (b[1] * edge)) + 1;
  tiles.forEach((tile, index) => {
    if (tile.n === 3 && edge < p.fine * 6) return;
    const phi = Math.PI / tile.n;
    const apothem = 0.5 / Math.tan(phi);
    const t = (apothem * Math.tan(phi)) / (Math.cos(angle) + Math.sin(angle) * Math.tan(phi));
    const inner = (t * Math.cos(angle)) / Math.sin(phi);
    const star: [number, number][] = Array.from({ length: tile.n * 2 }, (_, i) => {
      const [turn, r] = [tile.turn + i * phi, (i % 2 ? inner : apothem) * edge];
      return [Math.cos(turn) * r, Math.sin(turn) * r];
    });
    ctx.beginPath();
    const hearts: [number, number][] = [];
    for (let j = -rowsOf; j <= rowsOf; j++) {
      const y = cy + (j * b[1] + tile.y) * edge;
      const slide = (j * b[0] + tile.x) * edge;
      const half = (x1 - x0) / 2 / (a[0] * edge);
      for (let i = Math.floor(-half - slide / (a[0] * edge)) - 1; i <= Math.ceil(half - slide / (a[0] * edge)) + 1; i++) {
        const x = cx + i * a[0] * edge + slide;
        star.forEach(([dx, dy], k) => (k ? ctx.lineTo(x + dx, y + dy) : ctx.moveTo(x + dx, y + dy)));
        ctx.closePath();
        if (tile.n >= 6) hearts.push([x, y]);
      }
    }
    ctx.fillStyle = colors[1 + (index % (colors.length - 1))];
    ctx.fill();
    if (edge > p.fine * 5) {
      ctx.strokeStyle = strap;
      ctx.lineWidth = Math.max(edge * 0.11, p.fine);
      ctx.stroke();
    }
    if (tile.n >= 8 && edge > p.fine * 4) {
      // A small star in the heart of each great one
      ctx.beginPath();
      for (const [x, y] of hearts) {
        for (let i = 0; i < tile.n * 2; i++) {
          const [turn, r] = [i * phi, apothem * edge * (i % 2 ? 0.2 : 0.38)];
          ctx[i ? 'lineTo' : 'moveTo'](x + Math.cos(turn) * r, y + Math.sin(turn) * r);
        }
        ctx.closePath();
      }
      ctx.fillStyle = colors[0];
      ctx.fill();
    }
  });
  ctx.restore();
}

// ── The view: along x, into the depth d and up z ──

const LEAN = 0.4;
const FALL = 0.6;
const CELL = { w: 0.88, d: 1.16 };
const WING = { side: 0.11, back: 0.16, high: 0.2 };
const FLOOR = CELL.d - WING.back;
const at = (x: number, d: number, z = 0): Pt => [x + LEAN * d, -FALL * d - z, 1];

interface Look {
  ink: string;
  pale: string;
  sand: string;
  roof: string;
  shade: string;
  dark: string;
  tile: string[];
  red: string;
  gold: string;
  green: string;
  blue: string;
  leaf: string;
  wood: string;
  skin: string[];
  cloth: string[];
  /** Lamps are lit. */
  lit: boolean;
  glow: string;
}

function withPlane(p: Pen, m: readonly [number, number, number, number, number, number], draw: (pen: Pen) => void) {
  p.ctx.save();
  p.ctx.transform(...m);
  draw(p);
  p.ctx.restore();
}
/** Draws on the floor: x to the right, y into the depth. */
const onFloor = (p: Pen, x: number, d: number, draw: (pen: Pen) => void, z = 0) => withPlane(p, [1, 0, LEAN, -FALL, x + LEAN * d, -FALL * d - z], draw);
/** Draws on a wall that runs into the depth: x into the depth, y down. */
const onSide = (p: Pen, x: number, d: number, draw: (pen: Pen) => void) => withPlane(p, [LEAN, -FALL, 0, 1, x + LEAN * d, -FALL * d], draw);

function glow(p: Pen, x: number, y: number, r: number, color: string, alpha: number) {
  const light = p.ctx.createRadialGradient(x, y, 0, x, y, r);
  light.addColorStop(0, withAlpha(color, alpha));
  light.addColorStop(0.45, withAlpha(color, alpha * 0.35));
  light.addColorStop(1, withAlpha(color, 0));
  p.ctx.fillStyle = light;
  p.ctx.beginPath();
  p.ctx.arc(x, y, r, 0, TAU);
  p.ctx.fill();
}

const arch = (x: number, wide: number, high: number, foot = 0): Pt[] => [
  [x - wide / 2, foot, 1],
  [x - wide / 2, foot - high * 0.52, 1],
  [x - wide * 0.42, foot - high * 0.76],
  [x, foot - high, 1],
  [x + wide * 0.42, foot - high * 0.76],
  [x + wide / 2, foot - high * 0.52, 1],
  [x + wide / 2, foot, 1],
];

/** A row of arches between x0 and x1 on y = 0, with tiles above them. */
function drawArcade(p: Pen, x0: number, x1: number, high: number, bays: number, look: Look, kind: number, edge: number, wall: string, rich: boolean) {
  p.fill(box(x0, -high, x1, 0.002), wall);
  if (rich) drawTiles(p, kind, x0, -high * 0.98, x1, -high * 0.8, edge, look.tile, look.pale);
  const pitch = (x1 - x0) / bays;
  for (let i = 0; i < bays; i++) {
    const x = x0 + (i + 0.5) * pitch;
    const own = look.tile[1 + (i % 2)];
    p.fill(box(x - pitch * 0.44, -high * 0.76, x + pitch * 0.44, 0), own);
    p.line(arch(x, pitch * 0.68, high * 0.68), look.pale, high * 0.05, true);
    p.fill(arch(x, pitch * 0.66, high * 0.67), look.dark);
    if (p.fine < high * 0.02) {
      // The niche is lit on one side
      p.fill([[x - pitch * 0.33, 0, 1], [x - pitch * 0.33, -high * 0.35, 1], [x - pitch * 0.22, -high * 0.45], [x - pitch * 0.18, 0, 1]], lerpColor(look.dark, wall, look.lit ? 0.6 : 0.35));
      for (const s of [-1, 1]) p.disc(x + s * pitch * 0.33, -high * 0.67, high * 0.03, look.gold);
    }
    p.line(box(x - pitch * 0.44, -high * 0.76, x + pitch * 0.44, 0), withAlpha(look.ink, 0.5), p.rim * 0.7, true);
  }
}

function drawDome(p: Pen, x: number, y: number, r: number, look: Look, color: string) {
  p.form(box(x - r * 0.86, y - r * 0.32, x + r * 0.86, y), look.sand);
  if (r > p.fine * 9) for (let i = 0; i < 5; i++) p.fill(arch(x + (i - 2) * r * 0.32, r * 0.18, r * 0.22, y - r * 0.04), look.dark);
  const shell: Pt[] = [[x - r * 0.86, y - r * 0.3, 1], [x - r * 1.0, y - r * 0.72], [x - r * 0.66, y - r * 1.24], [x, y - r * 1.72, 1], [x + r * 0.66, y - r * 1.24], [x + r * 1.0, y - r * 0.72], [x + r * 0.86, y - r * 0.3, 1]];
  p.form(shell, color);
  if (r > p.fine * 6) {
    p.clip(shell, () => {
      p.fill([[x + r * 0.2, y - r * 1.7], [x + r * 0.62, y - r * 0.9], [x + r * 0.4, y - r * 0.3], [x + r * 1.2, y - r * 0.3], [x + r * 1.2, y - r * 1.7]], withAlpha(look.ink, 0.22));
      for (const k of [-0.62, -0.24, 0.2, 0.6]) p.line([[x + k * r * 0.96, y - r * 0.3], [x + k * r * 1.2, y - r * 0.76], [x + k * r * 0.72, y - r * 1.24], [x, y - r * 1.7]], withAlpha(look.pale, 0.6), r * 0.05);
      p.line([[x - r, y - r * 0.4], [x + r, y - r * 0.4]], look.gold, r * 0.12);
    });
  }
  p.line([[x, y - r * 1.7], [x, y - r * 2.05]], look.gold, r * 0.07);
  p.disc(x, y - r * 1.86, r * 0.09, look.gold);
}

// ── Travellers ──

type Hold = 'cup' | 'lute' | 'book' | 'spoon' | 'rope' | 'drum' | 'jug' | 'none';
interface Person { robe: string; sash: string; hat: string; skin: string; woman: boolean; beard: boolean }

function drawFace(p: Pen, y: number, who: Person, look: Look, asleep = false) {
  const r = 0.13;
  const hair = lerpColor(look.ink, who.skin, 0.08);
  p.form([[-r, y - 0.02], [-r * 0.7, y - r * 1.05], [r * 0.7, y - r * 1.05], [r, y - 0.02], [r * 0.62, y + r * 0.95], [-r * 0.62, y + r * 0.95]], who.skin);
  for (const s of [-1, 1]) {
    if (asleep) p.line([[s * 0.075, y - 0.01], [s * 0.05, y + 0.01], [s * 0.025, y - 0.01]], look.ink, 0.016);
    else p.disc(s * 0.05, y - 0.01, 0.017, look.ink);
  }
  if (who.woman) {
    p.form([[-r * 1.12, y + 0.1, 1], [-r * 1.3, y - 0.06], [-r * 0.8, y - r * 1.35], [0, y - r * 1.55], [r * 0.8, y - r * 1.35], [r * 1.3, y - 0.06], [r * 1.12, y + 0.1, 1], [r * 0.86, y - 0.04], [0, y - r * 0.92], [-r * 0.86, y - 0.04]], who.hat);
    p.line([[-0.03, y + 0.06], [0, y + 0.07], [0.03, y + 0.06]], look.ink, 0.014);
  } else {
    if (who.beard) p.fill([[-r * 0.98, y + 0.01, 1], [-r * 0.4, y + 0.045], [0, y + 0.035], [r * 0.4, y + 0.045], [r * 0.98, y + 0.01, 1], [r * 0.7, y + 0.13], [0, y + 0.21, 1], [-r * 0.7, y + 0.13]], hair);
    else p.fill([[-0.075, y + 0.055, 1], [0, y + 0.03], [0.075, y + 0.055, 1], [0, y + 0.06]], hair);
    p.form([[-r * 1.22, y - r * 0.55], [-r * 1.1, y - r * 1.35], [0, y - r * 1.85], [r * 1.1, y - r * 1.35], [r * 1.22, y - r * 0.55], [0, y - r * 0.42]], who.hat);
    for (const s of [-1, 1]) p.line([[s * r * 1.05, y - r * 0.6], [s * 0.02, y - r * 0.98], [-s * r * 0.7, y - r * 1.48]], lerpColor(who.hat, look.ink, 0.28), 0.018);
    p.disc(0, y - r * 0.98, 0.026, who.sash);
  }
}

function drawHeld(p: Pen, hold: Hold, x: number, y: number, look: Look) {
  if (hold === 'cup') {
    p.form([[x - 0.06, y - 0.08, 1], [x + 0.06, y - 0.08, 1], [x + 0.035, y + 0.02], [x - 0.035, y + 0.02]], look.pale);
    if (p.fine < 0.03) p.line([[x, y - 0.12], [x + 0.03, y - 0.17], [x - 0.01, y - 0.22]], withAlpha(look.pale, 0.8), 0.02);
  } else if (hold === 'jug') p.form([[x - 0.05, y - 0.2, 1], [x + 0.05, y - 0.2, 1], [x + 0.03, y - 0.13], [x + 0.1, y - 0.02], [x + 0.05, y + 0.06], [x - 0.05, y + 0.06], [x - 0.1, y - 0.02], [x - 0.03, y - 0.13]], look.blue);
  else if (hold === 'book') {
    p.form([[x - 0.16, y - 0.12, 1], [x, y - 0.07, 1], [x + 0.16, y - 0.12, 1], [x + 0.16, y + 0.04, 1], [x, y + 0.09, 1], [x - 0.16, y + 0.04, 1]], look.pale);
    p.line([[x, y - 0.06], [x, y + 0.08]], look.ink, 0.015);
  } else if (hold === 'spoon') p.tube([[x, y], [x + 0.16, y + 0.3]], look.wood, 0.035);
  else if (hold === 'drum') {
    p.form([[x - 0.13, y - 0.1, 1], [x + 0.13, y - 0.1, 1], [x + 0.05, y + 0.06], [x + 0.09, y + 0.2, 1], [x - 0.09, y + 0.2, 1], [x - 0.05, y + 0.06]], look.red);
    p.form([[x - 0.13, y - 0.1], [x, y - 0.14], [x + 0.13, y - 0.1], [x, y - 0.06]], look.pale);
  }
}

/** Stands or sits on y = 0; a standing person is one unit high. */
function drawPerson(p: Pen, sits: boolean, who: Person, hold: Hold, look: Look, lift = 0) {
  if (p.fine > 0.09) {
    // Only a bell of cloth and a head are left when this small
    const high = sits ? 0.56 : 0.86;
    p.fill([[-0.26, 0, 1], [0, -high, 1], [0.26, 0, 1]], who.robe);
    p.disc(0, -high, 0.13, who.hat);
    return;
  }
  const fold = lerpColor(who.robe, look.ink, 0.3);
  const y = sits ? -0.72 : -0.96;
  if (sits) {
    p.form([[-0.4, 0.02], [-0.44, -0.1], [-0.26, -0.22], [0, -0.16], [0.26, -0.22], [0.44, -0.1], [0.4, 0.02], [0, 0.05]], fold);
    p.form([[-0.13, -0.58], [0.13, -0.58], [0.23, -0.44], [0.24, -0.14, 1], [0, -0.08], [-0.24, -0.14, 1], [-0.23, -0.44]], who.robe);
    p.line([[-0.2, -0.24], [0, -0.21], [0.2, -0.24]], who.sash, 0.07);
  } else {
    for (const s of [-1, 1]) p.form([[s * 0.03, -0.05, 1], [s * 0.15, -0.05, 1], [s * 0.2, 0.02], [s * 0.03, 0.02, 1]], look.wood);
    p.form([[-0.13, -0.82], [0.13, -0.82], [0.22, -0.68], [0.2, -0.42], [0.27, -0.04, 1], [0, -0.02], [-0.27, -0.04, 1], [-0.2, -0.42], [-0.22, -0.68]], who.robe);
    p.line([[-0.18, -0.48], [0, -0.45], [0.18, -0.48]], who.sash, 0.07);
    p.line([[-0.06, -0.4], [-0.08, -0.08]], fold, 0.025);
    p.line([[0.09, -0.4], [0.12, -0.1]], fold, 0.025);
  }
  p.line([[0, y + 0.2], [0, sits ? -0.28 : -0.52]], fold, 0.022);
  const [sy, hy] = [y + 0.24, y + 0.42 - lift];
  if (hold === 'lute') {
    p.in(0, y + 0.42, 1, 1, -0.4, (l) => {
      l.form([[-0.02, -0.04, 1], [0.34, -0.03, 1], [0.34, 0.03, 1], [-0.02, 0.04, 1]], look.wood);
      l.form([[-0.32, 0], [-0.22, -0.13], [-0.04, -0.09], [0.06, 0], [-0.04, 0.09], [-0.22, 0.13]], look.gold);
      l.disc(-0.15, 0, 0.04, look.ink);
    });
  }
  const hands: [number, number][] = hold === 'lute' ? [[-0.16, y + 0.46], [0.2, y + 0.34]] : hold === 'none' ? [[-0.16, y + 0.46], [0.16, y + 0.46]] : [[-0.08, hy + 0.02], [0.08, hy]];
  if (hold !== 'lute' && hold !== 'none' && hold !== 'rope') drawHeld(p, hold, 0, hy - (hold === 'book' ? 0.02 : 0.04), look);
  for (const s of [-1, 1] as const) {
    const [hx, hand] = hands[s < 0 ? 0 : 1];
    p.form(ribbon([[s * 0.17, sy], [s * 0.27, sy + 0.14], [hx, hand]], [0.12, 0.13, 0.1], 4), who.robe);
    p.disc(hx, hand, 0.045, who.skin, p.edge);
  }
  drawFace(p, y, who, look);
}

function drawSleeper(p: Pen, who: Person, look: Look) {
  p.form([[0.18, -0.02, 1], [0.2, -0.17], [0.52, -0.2], [0.56, -0.02, 1]], look.pale);
  p.in(0.36, -0.2, 0.95, 0.95, 1.35, (h) => {
    h.in(0, 0.0, 1, 1, 0, (f) => drawFace(f, 0, who, look, true));
  });
  p.form([[-0.62, 0.02], [-0.64, -0.13], [-0.4, -0.22], [-0.1, -0.24], [0.14, -0.3], [0.24, -0.16], [0.22, 0.03]], who.robe);
  p.line([[-0.5, -0.02], [-0.44, -0.18]], who.sash, 0.05);
  p.line([[-0.26, 0.0], [-0.2, -0.2]], who.sash, 0.05);
  p.line([[-0.02, 0.0], [0.05, -0.24]], who.sash, 0.05);
}

/** Looks along x; lies or stands on y = 0 and is about one unit long. */
function drawCamel(p: Pen, stands: boolean, fur: string, cloth: string, trim: string, look: Look) {
  const dim = lerpColor(fur, look.ink, 0.25);
  const lift = stands ? -0.5 : 0;
  if (stands) {
    for (const [x, tone, dx] of [[-0.3, dim, 0.04], [0.3, dim, 0.06], [-0.4, fur, -0.02], [0.22, fur, 0.0]] as const) {
      p.form(ribbon([[x, -0.62], [x + 0.02 + dx, -0.36], [x - 0.02 + dx, -0.18], [x + dx, -0.02]], [0.18, 0.1, 0.07, 0.075], 4), tone);
      p.form([[x + dx - 0.06, -0.04, 1], [x + dx + 0.06, -0.04, 1], [x + dx + 0.09, 0.02], [x + dx - 0.06, 0.02, 1]], dim);
    }
  }
  p.in(0, lift, 1, 1, 0, (c) => {
    c.line([[-0.5, -0.34], [-0.6, -0.2], [-0.56, -0.08]], c.edge, 0.035 + c.rim * 2);
    c.line([[-0.5, -0.34], [-0.6, -0.2], [-0.56, -0.08]], fur, 0.035);
    const body: Pt[] = [[-0.5, stands ? -0.16 : -0.02], [-0.54, -0.3], [-0.36, -0.46], [-0.22, -0.54], [-0.08, -0.74], [0.08, -0.56], [0.26, -0.44], [0.4, -0.3], [0.52, -0.34], [0.6, -0.54], [0.58, -0.76], [0.64, -0.9], [0.76, -0.93], [0.88, -0.84], [1.0, -0.8], [1.0, -0.71], [0.86, -0.69], [0.74, -0.7], [0.74, -0.48], [0.66, -0.22], [0.46, stands ? -0.08 : 0.0], [0.0, stands ? -0.1 : 0.02], [-0.36, stands ? -0.12 : 0.02]];
    c.form(body, fur);
    c.form([[0.62, -0.9, 1], [0.56, -1.0], [0.66, -0.98], [0.68, -0.91, 1]], dim);
    if (!stands) {
      c.form([[0.16, 0.02, 1], [0.2, -0.1], [0.46, -0.12], [0.64, -0.03], [0.6, 0.05], [0.3, 0.05]], dim);
      c.form([[-0.54, 0.03, 1], [-0.48, -0.16], [-0.24, -0.14], [-0.12, 0.0], [-0.2, 0.05], [-0.44, 0.05]], dim);
    }
    c.form([[-0.3, -0.5], [-0.09, -0.78], [0.12, -0.55], [0.2, -0.18, 1], [-0.34, -0.18, 1]], cloth);
    c.line([[-0.31, -0.24], [0.18, -0.24]], trim, 0.05);
    c.dots([[-0.24, -0.4], [0.12, -0.4]], trim, 0.06, 0.11);
    for (const x of [-0.3, -0.18, -0.06, 0.06, 0.18]) c.line([[x, -0.17], [x, -0.1]], trim, 0.03);
    c.line([[0.72, -0.92], [0.76, -0.7]], trim, 0.035);
    c.line([[0.62, -0.62], [0.72, -0.58]], trim, 0.04);
    c.disc(0.67, -0.55, 0.03, look.gold);
    if (stands) c.disc(0.76, -0.83, 0.025, look.ink);
    else c.line([[0.72, -0.82], [0.76, -0.8], [0.8, -0.82]], look.ink, 0.02);
    c.line([[0.9, -0.74], [0.98, -0.745]], look.ink, 0.015);
  });
}

function drawBales(p: Pen, look: Look, r: number) {
  const bale = (x: number, y: number, s: number, color: string, rope: string) => {
    p.form([[x - 0.2 * s, y], [x - 0.22 * s, y - 0.14 * s], [x - 0.18 * s, y - 0.28 * s], [x, y - 0.31 * s], [x + 0.18 * s, y - 0.28 * s], [x + 0.22 * s, y - 0.14 * s], [x + 0.2 * s, y], [x, y + 0.02 * s]], color);
    p.line([[x - 0.08 * s, y + 0.01], [x - 0.09 * s, y - 0.3 * s]], rope, 0.035);
    p.line([[x + 0.08 * s, y + 0.01], [x + 0.09 * s, y - 0.3 * s]], rope, 0.035);
    p.line([[x - 0.21 * s, y - 0.15 * s], [x + 0.21 * s, y - 0.15 * s]], rope, 0.035);
  };
  const { cloth } = look;
  const k = Math.floor(r * cloth.length);
  const [a, b, c] = [0, 1, 2].map((n) => cloth[wrapIndex(k + n, cloth.length)]);
  bale(-0.24, 0, 1, a, look.pale);
  bale(0.22, 0, 1.05, b, look.pale);
  bale(-0.02, -0.29, 0.95, c, look.pale);
}

function drawTree(p: Pen, kind: number, look: Look) {
  p.form([[-0.16, -0.18, 1], [0.16, -0.18, 1], [0.11, 0.02, 1], [-0.11, 0.02, 1]], look.tile[1]);
  p.line([[-0.13, -0.12], [0.13, -0.12]], look.pale, 0.03);
  if (kind === 0) {
    p.form([[0, -1.3, 1], [0.15, -0.8], [0.14, -0.34], [0, -0.2], [-0.14, -0.34], [-0.15, -0.8]], look.leaf);
    for (const [x, y] of [[-0.03, -0.9], [0.05, -0.65], [-0.05, -0.45]] as const) p.line([[x, y - 0.14], [x + 0.02, y]], look.green, 0.04);
  } else {
    p.tube([[0, -0.18], [0.02, -0.55]], look.wood, 0.06);
    p.form([[-0.32, -0.6], [-0.36, -0.8], [-0.2, -1.0], [0, -1.06], [0.2, -1.0], [0.36, -0.8], [0.32, -0.6], [0.1, -0.5], [-0.1, -0.5]], look.leaf);
    p.fill([[-0.28, -0.8], [-0.16, -0.96], [0.04, -0.99], [-0.06, -0.86]], look.green);
    for (const [x, y] of [[-0.2, -0.68], [0.02, -0.76], [0.2, -0.66], [0.12, -0.9], [-0.08, -0.6]] as const) p.disc(x, y, 0.055, kind === 1 ? look.gold : look.red);
  }
}

function drawPot(p: Pen, look: Look) {
  if (look.lit) glow(p, 0, -0.1, 0.9, look.glow, 0.55);
  for (const s of [-1, 1]) p.tube([[s * 0.24, 0.02], [s * 0.2, -0.26]], look.ink, 0.03);
  for (const [x, h, tone] of [[-0.12, 0.2, look.red], [0.12, 0.22, look.red], [0, 0.27, look.glow]] as const) p.form([[x - 0.08, 0.02], [x - 0.07, -h * 0.5], [x, -h, 1], [x + 0.07, -h * 0.5], [x + 0.08, 0.02]], tone);
  p.form([[-0.3, -0.56, 1], [0.3, -0.56, 1], [0.33, -0.38], [0.18, -0.21], [-0.18, -0.21], [-0.33, -0.38]], look.wood);
  p.form([[-0.3, -0.56], [0, -0.62], [0.3, -0.56], [0, -0.5]], look.gold);
  for (const [x, y] of [[-0.1, -0.7], [0.08, -0.8], [-0.02, -0.94]] as const) p.line([[x, y], [x + 0.04, y - 0.06], [x, y - 0.12]], withAlpha(look.pale, 0.8), 0.035);
}

function drawSacks(p: Pen, look: Look, r: number) {
  [[-0.34, 0, 0], [0.0, 0.05, 1], [0.34, 0, 2]].forEach(([x, y, k]) => {
    p.form([[x - 0.17, y], [x - 0.19, y - 0.14], [x - 0.14, y - 0.24, 1], [x + 0.14, y - 0.24, 1], [x + 0.19, y - 0.14], [x + 0.17, y], [x, y + 0.03]], look.pale);
    p.form([[x - 0.15, y - 0.24], [x, y - 0.46, 1], [x + 0.15, y - 0.24], [x, y - 0.2]], [look.red, look.gold, look.green][wrapIndex(k + Math.floor(r * 3), 3)]);
  });
}

function drawTeaSet(p: Pen, look: Look) {
  p.form([[-0.3, -0.02], [0, -0.08], [0.3, -0.02], [0, 0.05]], look.gold);
  p.form([[-0.1, -0.06], [-0.14, -0.2], [-0.05, -0.31, 1], [0.05, -0.31, 1], [0.14, -0.2], [0.1, -0.06]], look.pale);
  p.line([[0.12, -0.16], [0.21, -0.19], [0.24, -0.28]], look.ink, 0.03);
  p.disc(0, -0.35, 0.035, look.red);
  for (const x of [-0.2, 0.19]) p.fill([[x - 0.04, -0.08, 1], [x + 0.04, -0.08, 1], [x + 0.025, 0, 1], [x - 0.025, 0, 1]], look.pale);
}

function drawLantern(p: Pen, look: Look) {
  if (look.lit) glow(p, 0, -0.2, 1.5, look.glow, 0.62);
  p.form([[-0.12, -0.04, 1], [-0.2, -0.24], [-0.1, -0.42, 1], [0.1, -0.42, 1], [0.2, -0.24], [0.12, -0.04, 1]], look.lit ? look.glow : look.pale);
  p.line([[0, -0.42], [0, -0.04]], look.ink, 0.03);
  p.line([[-0.18, -0.24], [0.18, -0.24]], look.ink, 0.03);
  p.form([[-0.13, -0.42, 1], [0, -0.58, 1], [0.13, -0.42, 1]], look.wood);
  p.form(box(-0.14, -0.05, 0.14, 0.02), look.wood);
}

function drawPeacock(p: Pen, look: Look) {
  for (let i = 0; i < 7; i++) p.in(-0.1, -0.24, 1, 1, -2.2 + i * 0.3, (f) => {
    f.form([[0, -0.05, 1], [0.5, -0.09], [0.64, 0], [0.5, 0.09], [0, 0.05, 1]], look.green);
    f.disc(0.52, 0, 0.055, look.gold);
    f.disc(0.52, 0, 0.028, look.ink);
  });
  p.line([[0.02, -0.12], [0.02, 0]], look.ink, 0.03);
  p.form([[-0.18, -0.2], [0.02, -0.34], [0.12, -0.5], [0.14, -0.62], [0.24, -0.6], [0.3, -0.54, 1], [0.22, -0.5], [0.22, -0.28], [0.06, -0.1]], look.blue);
  p.disc(0.2, -0.57, 0.016, look.pale);
}

function drawFountain(p: Pen, x: number, d: number, r: number, look: Look) {
  const ring = (size: number, z: number): Pt[] => Array.from({ length: 16 }, (_, i): Pt => {
    const [turn, far] = [(i / 16) * TAU + Math.PI / 8, i % 2 ? size * 0.84 : size];
    return at(x + Math.cos(turn) * far, d + Math.sin(turn) * far, z);
  });
  p.form(ring(r, 0), look.tile[1]);
  p.form(ring(r, 0.03), look.pale);
  p.form(ring(r * 0.78, 0.03), look.blue);
  const [cx, cy] = at(x, d, 0.03);
  for (const [dx, dy, w] of [[-0.35, 0.1, 0.3], [0.1, -0.18, 0.36], [0.15, 0.2, 0.26]] as const) p.line([[cx + (dx - w / 2) * r, cy + dy * r], [cx + dx * r, cy + dy * r - 0.004], [cx + (dx + w / 2) * r, cy + dy * r]], lerpColor(look.blue, look.pale, 0.6), 0.005);
  p.form([[cx - 0.02, cy, 1], [cx - 0.012, cy - 0.06, 1], [cx + 0.012, cy - 0.06, 1], [cx + 0.02, cy, 1]], look.pale);
  p.form([[cx - 0.055, cy - 0.075], [cx, cy - 0.085], [cx + 0.055, cy - 0.075], [cx + 0.02, cy - 0.055], [cx - 0.02, cy - 0.055]], look.gold);
  for (const s of [-1, 1]) for (const w of [0.03, 0.06]) p.line([[cx, cy - 0.08], [cx + s * w * 0.6, cy - 0.15 + w * 0.4], [cx + s * w, cy - 0.04 + w * 0.3]], lerpColor(look.blue, look.pale, 0.75), 0.006);
}

/** A rug on the floor, with its middle at x, d. */
function drawRug(p: Pen, x: number, d: number, w: number, h: number, look: Look, k: number, turn = 0) {
  const [a, b, c] = [0, 1, 2].map((n) => look.cloth[wrapIndex(k + n, look.cloth.length)]);
  onFloor(p, x, d, (f) =>
    f.in(0, 0, 1, 1, turn, (q) => {
      for (const s of [-1, 1]) for (let i = 0; i <= 8; i++) q.line([[s * (w / 2), (i / 8 - 0.5) * h * 0.94], [s * (w / 2 + 0.018), (i / 8 - 0.5) * h * 0.94]], look.pale, 0.005);
      q.form(box(-w / 2, -h / 2, w / 2, h / 2), a);
      q.fill(box(-w / 2 + 0.018, -h / 2 + 0.018, w / 2 - 0.018, h / 2 - 0.018), look.pale);
      q.fill(box(-w / 2 + 0.028, -h / 2 + 0.028, w / 2 - 0.028, h / 2 - 0.028), b);
      const star = (r: number, color: string) => q.fill(Array.from({ length: 16 }, (_, i): Pt => [Math.cos((i / 16) * TAU) * r * (i % 2 ? 0.76 : 1), Math.sin((i / 16) * TAU) * r * (i % 2 ? 0.76 : 1), 1]), color);
      const r = Math.min(w, h) * 0.32;
      if (r > q.fine * 3) {
        star(r, c);
        star(r * 0.62, look.pale);
        star(r * 0.36, a);
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) q.fill([[sx * (w / 2 - 0.03), sy * (h / 2 - 0.03), 1], [sx * (w / 2 - 0.03 - r * 0.6), sy * (h / 2 - 0.03), 1], [sx * (w / 2 - 0.03), sy * (h / 2 - 0.03 - r * 0.6), 1]], c);
      }
      q.dots([[-w / 2 + 0.01, -h / 2 + 0.01, 1], [w / 2 - 0.01, -h / 2 + 0.01, 1], [w / 2 - 0.01, h / 2 - 0.01, 1], [-w / 2 + 0.01, h / 2 - 0.01, 1]], look.pale, 0.007, 0.02);
    }),
  );
}

/** Pigeons, a cat, washing and mats on the flat roofs. */
function drawRoofLife(p: Pen, look: Look, r: readonly number[], left: number, right: number) {
  const pigeon = (x: number, y: number, s: number) => {
    p.form([[x - 0.02 * s, y - 0.012], [x - 0.004 * s, y - 0.022], [x + 0.006 * s, y - 0.034], [x + 0.016 * s, y - 0.028], [x + 0.012 * s, y - 0.012], [x - 0.002 * s, y - 0.004], [x - 0.028 * s, y - 0.006, 1]], look.pale);
  };
  const [bx, by] = at(0, FLOOR + WING.back * 0.7, WING.high);
  for (let k = 0; k < 3; k++) if (r[k + 20] < 0.6) pigeon(bx + left + (right - left) * (0.32 + k * 0.045 + (r[k + 24] - 0.5) * 0.02), by + 0.02, r[k + 28] < 0.5 ? 1 : -1);
  // The narrow roof between two courts
  const [mx, my] = at(left / 2, mix(0.5, 0.72, r[45]), WING.high);
  if (r[46] < 0.36) {
    const fur = pick([look.gold, look.dark, look.pale], r[45]);
    p.in(mx, my, 0.05, 0.05, 0, (c) => {
      c.line([[-0.5, -0.1], [-0.9, -0.2], [-0.8, -0.6]], c.edge, 0.16 + c.rim * 2);
      c.line([[-0.5, -0.1], [-0.9, -0.2], [-0.8, -0.6]], fur, 0.16);
      c.form([[-0.6, 0.05, 1], [-0.62, -0.36], [-0.1, -0.56], [0.4, -0.4], [0.5, 0.05, 1]], fur);
      c.form([[0.1, -0.3], [0.12, -0.96, 1], [0.32, -0.74], [0.52, -0.74], [0.7, -0.96, 1], [0.74, -0.34], [0.42, -0.14]], fur);
      for (const x of [0.3, 0.54]) c.line([[x - 0.07, -0.5], [x, -0.45], [x + 0.07, -0.5]], look.ink, 0.05);
    });
  } else if (r[46] < 0.68) {
    const [a, b] = [at(left / 2, 0.42, WING.high), at(left / 2, 0.82, WING.high)];
    for (const [x, y] of [a, b]) p.tube([[x, y], [x, y - 0.1]], look.wood, 0.006);
    p.line([[a[0], a[1] - 0.1], [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 0.085], [b[0], b[1] - 0.1]], look.ink, 0.003);
    for (let k = 0; k < 4; k++) {
      const t = 0.2 + k * 0.2;
      const [x, y] = [mix(a[0], b[0], t), mix(a[1], b[1], t) - 0.1 + Math.sin(t * Math.PI) * 0.014];
      p.form([[x - 0.014, y + 0.012, 1], [x + 0.014, y - 0.012, 1], [x + 0.016, y + 0.04, 1], [x - 0.012, y + 0.066, 1]], look.cloth[wrapIndex(k + Math.floor(r[45] * 5), look.cloth.length)]);
    }
  } else {
    for (const k of [0, 1, 2]) {
      const [x, y] = at(left / 2, 0.5 + k * 0.09 + r[45] * 0.2, WING.high);
      p.form([[x - 0.012, y - 0.05, 1], [x + 0.012, y - 0.05, 1], [x + 0.01, y - 0.04], [x + 0.026, y - 0.02], [x + 0.012, y], [x - 0.012, y], [x - 0.026, y - 0.02], [x - 0.01, y - 0.04]], k % 2 ? look.blue : look.red);
    }
  }
}

const SCENES = 10;
/** From the wall that hides the front of the floor to the arches at the back. */
const SEEN_FLOOR = [0.4, FLOOR - 0.05] as const;
type Thing = [x: number, y: number, draw: (p: Pen) => void];

/** What happens in a courtyard. Things have places from 0 to 1 across and into the depth of the floor. */
function sceneOf(kind: number, look: Look, r: readonly number[], folk: (n: number) => Person, here: (n: number) => boolean): { rugs: [number, number, number, number, number][]; pool?: [number, number, number]; beds?: boolean; things: Thing[] } {
  const furs = [lerpColor(look.gold, look.sand, 0.35), lerpColor(look.wood, look.sand, 0.45), lerpColor(look.pale, look.sand, 0.3)];
  const cloth = (n: number) => look.cloth[wrapIndex(Math.floor(r[0] * 7) + n, look.cloth.length)];
  const person = (n: number, x: number, y: number, sits: boolean, hold: Hold, size = 0.105): Thing[] => (here(n) ? [[x, y, (p) => p.in(0, 0, r[n + 1] < 0.5 ? size : -size, size, 0, (q) => drawPerson(q, sits, folk(n), hold, look))]] : []);
  const camel = (n: number, x: number, y: number, stands: boolean, way: 1 | -1): Thing[] => (here(n) ? [[x, y, (p) => p.in(0, 0, 0.165 * way, 0.165, 0, (q) => drawCamel(q, stands, furs[n % 3], cloth(n), look.gold, look))]] : []);
  const sleeper = (n: number, x: number, y: number, way: 1 | -1): Thing[] => (here(n) ? [[x, y, (p) => p.in(0, -0.006, 0.125 * way, 0.125, 0, (q) => drawSleeper(q, folk(n), look))]] : []);
  const put = (x: number, y: number, size: number, draw: (p: Pen) => void): Thing => [x, y, (p) => p.in(0, 0, size, size, 0, draw)];
  const lamp = (x: number, y: number) => put(x, y, 0.09, (p) => drawLantern(p, look));
  const tree = (x: number, y: number, k: number) => put(x, y, 0.16, (p) => drawTree(p, k, look));
  const bales = (x: number, y: number) => put(x, y, 0.15, (p) => drawBales(p, look, r[2]));
  const sacks = (x: number, y: number, n: number) => put(x, y, 0.13, (p) => drawSacks(p, look, r[n]));
  switch (kind) {
    case 0:
      return { rugs: [], things: [...camel(0, 0.24, 0.72, false, 1), ...camel(1, 0.74, 0.9, true, -1), ...camel(2, 0.68, 0.2, false, -1), bales(0.16, 0.14), ...person(3, 0.46, 0.42, false, 'rope'), sacks(0.93, 0.6, 3)] };
    case 1:
      return { rugs: [[0.5, 0.42, 0.52, 0.42, 0]], things: [put(0.5, 0.36, 0.12, (p) => drawTeaSet(p, look)), ...person(0, 0.3, 0.6, true, 'cup'), ...person(1, 0.7, 0.56, true, 'cup'), ...person(2, 0.5, 0.78, true, 'none'), ...person(3, 0.24, 0.22, true, 'cup'), ...person(4, 0.78, 0.18, true, 'none'), lamp(0.06, 0.8), tree(0.95, 0.92, 1), ...person(5, 0.94, 0.42, false, 'jug')] };
    case 2:
      return { rugs: [[0.26, 0.78, 0.26, 0.22, 1]], pool: [0.62, 0.42, 0.13], things: [...person(0, 0.24, 0.8, true, 'lute'), ...person(1, 0.5, 0.9, true, 'drum'), ...person(2, 0.2, 0.28, false, 'none'), ...person(3, 0.93, 0.74, true, 'cup'), ...person(4, 0.94, 0.2, true, 'none'), tree(0.78, 0.96, 0), lamp(0.36, 0.1)] };
    case 3:
      return { rugs: [[0.28, 0.72, 0.32, 0.2, 0], [0.72, 0.5, 0.32, 0.2, 2], [0.3, 0.2, 0.32, 0.2, 1]], things: [...sleeper(0, 0.28, 0.7, 1), ...sleeper(1, 0.72, 0.48, -1), ...sleeper(2, 0.3, 0.17, 1), lamp(0.52, 0.9), lamp(0.54, 0.3), ...camel(3, 0.84, 0.92, false, -1), bales(0.84, 0.12)] };
    case 4:
      return { rugs: [[0.24, 0.68, 0.3, 0.3, 0], [0.62, 0.74, 0.28, 0.26, 1], [0.4, 0.2, 0.38, 0.26, 2], [0.86, 0.36, 0.22, 0.34, 3]], things: [...person(0, 0.44, 0.96, false, 'none'), ...person(1, 0.62, 0.44, false, 'none'), ...person(2, 0.12, 0.4, false, 'none'), bales(0.88, 0.94), ...person(3, 0.84, 0.36, true, 'cup')] };
    case 5:
      return { rugs: [[0.5, 0.82, 0.34, 0.24, 1]], things: [...person(0, 0.5, 0.82, true, 'book'), lamp(0.24, 0.92), lamp(0.76, 0.92), ...person(1, 0.16, 0.5, true, 'none', 0.09), ...person(2, 0.38, 0.34, true, 'none', 0.08), ...person(3, 0.62, 0.36, true, 'cup', 0.09), ...person(4, 0.85, 0.52, true, 'none', 0.08), ...person(5, 0.24, 0.12, true, 'none', 0.09), ...person(6, 0.76, 0.12, true, 'none', 0.09)] };
    case 6:
      return { rugs: [], things: [put(0.48, 0.5, 0.15, (p) => drawPot(p, look)), ...person(0, 0.34, 0.68, false, 'spoon'), ...person(1, 0.78, 0.7, false, 'jug'), ...person(2, 0.16, 0.24, true, 'cup'), ...person(3, 0.8, 0.28, true, 'cup'), ...person(4, 0.5, 0.1, true, 'cup'), sacks(0.12, 0.9, 5), tree(0.95, 0.96, 0)] };
    case 7:
      return { rugs: [[0.3, 0.76, 0.34, 0.26, 3]], things: [sacks(0.3, 0.6, 1), sacks(0.78, 0.8, 2), ...person(0, 0.3, 0.86, true, 'none'), ...person(1, 0.6, 0.5, false, 'jug'), ...person(2, 0.14, 0.26, false, 'none'), ...camel(3, 0.74, 0.18, false, 1), bales(0.94, 0.5)] };
    case 8:
      return { rugs: [], pool: [0.5, 0.5, 0.1], beds: true, things: [tree(0.2, 0.84, 1), tree(0.8, 0.84, 2), tree(0.16, 0.26, 0), tree(0.84, 0.26, 1), put(0.34, 0.2, 0.17, (p) => drawPeacock(p, look)), ...person(0, 0.72, 0.6, true, 'book'), ...person(1, 0.3, 0.62, true, 'lute')] };
    default:
      return { rugs: [[0.42, 0.46, 0.44, 0.36, 2]], things: [...person(0, 0.22, 0.52, true, 'none'), ...person(1, 0.62, 0.52, true, 'cup'), put(0.42, 0.4, 0.12, (p) => {
        p.form([[-0.3, 0, 1], [-0.2, -0.16, 1], [0.34, -0.16, 1], [0.24, 0, 1]], look.wood);
        for (const [x, y, c] of [[-0.16, -0.06, look.red], [0.0, -0.1, look.pale], [0.14, -0.05, look.red], [0.2, -0.12, look.pale]] as const) p.disc(x, y, 0.035, c, look.ink);
      }), ...person(2, 0.4, 0.86, false, 'none'), ...camel(3, 0.84, 0.94, true, -1), lamp(0.06, 0.86), ...person(4, 0.86, 0.22, true, 'drum'), ...person(5, 0.12, 0.12, true, 'none')] };
  }
}

/** Five times of the day: how far the colours lean towards which light, and whether the lamps are lit. */
const HOURS = ['dawn', 'morning', 'noon', 'evening', 'night'] as const;

// scheme-mode: tinted-ground (walls in a sandy tint of the palette; every courtyard leans towards the light of its hour)
export const caravanseraiCourtyards: PatternGenerator = {
  name: 'caravanserai-courtyards',
  displayName: 'Caravanserai Courtyards',
  description:
    'Travellers rest in the courtyards of a caravanserai seen from above: arcades with star tiles, fountains, camels, carpets, tea, bales of cloth, sleeping merchants, lamps and stories from dawn to night. Silk road, Persian, bazaar.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const courtyardSize = getParam(options, paramDefs, 'courtyardSize');
    const ornament = getParam(options, paramDefs, 'ornament');
    const travellers = getParam(options, paramDefs, 'travellers');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = (Math.min(width, height) / granularity) * 0.95 * courtyardSize;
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
    const red = hue(10, 0.2);
    const gold = hue(44, 0.7, [red]);
    const green = hue(150, 0.45, [red, gold]);
    const blue = hue(205, 0.06, [red, gold, green]);
    const other = hue(290, 0.33, [red, gold, green, blue]);
    const warm = hasWarmth(fgColors) && !single;
    const deep = lerpColor(ink, blue, 0.32);
    const lookAt = (hour: (typeof HOURS)[number]): Look => {
      const [light, share] = { dawn: [lerpColor(red, pale, 0.45), 0.2], morning: [pale, 0.12], noon: [gold, 0.05], evening: [lerpColor(red, gold, 0.35), 0.3], night: [deep, 0.54] }[hour] as [string, number];
      const t = (color: string, much = 1) => lerpColor(color, light, share * much);
      const lit = night || hour === 'night' || hour === 'evening';
      // On a dark palette the walls and floors lie in the dark, and the tiles, clothes and lamps shine
      const dusk = night ? { dawn: 0.62, morning: 0.56, noon: 0.68, evening: 0.64, night: 0.74 }[hour] : 0;
      const sand = lerpColor(lerpColor(lerpColor(pale, gold, single ? 0.12 : 0.24), red, single ? 0 : 0.08), lerpColor(deep, bg, 0.3), dusk);
      const cloth = [red, blue, gold, green, ...(single ? [] : [other]), pale].map((color) => t(color, 0.35));
      const clear = cloth.filter((color) => contrastRatio(color, t(sand)) > 1.7);
      return {
        ink,
        pale: t(pale, 0.6),
        sand: t(sand),
        roof: t(lerpColor(sand, lerpColor(red, ink, 0.3), 0.14)),
        shade: t(lerpColor(sand, lerpColor(red, ink, 0.45), 0.24)),
        dark: t(lerpColor(ink, blue, 0.22), 0.4),
        tile: [pale, blue, gold, green, red].map((color) => t(color, 0.7)),
        red: t(red, 0.5),
        gold: t(gold, 0.4),
        green: t(green, 0.6),
        blue: t(lerpColor(blue, pale, 0.12), 0.6),
        leaf: t(lerpColor(green, ink, night ? 0.2 : 0.35), 0.6),
        wood: t(lerpColor(lerpColor(red, gold, 0.3), ink, 0.45), 0.4),
        skin: (warm ? ['#e2b08a', '#c08457', '#8f5a38'] : [lerpColor(pale, ink, 0.12), lerpColor(pale, ink, 0.3), lerpColor(pale, ink, 0.48)]).map((color) => lerpColor(color, light, share * 0.35)),
        cloth: night && clear.length > 1 ? clear : cloth,
        lit,
        glow: lerpColor(gold, pale, 0.35),
      };
    };
    const looks = HOURS.map(lookAt);

    ctx.save();
    ctx.fillStyle = looks[1].roof;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, thin, ink, 0.0018);
    const [shiftX, shiftY, hourRoll, sceneRoll] = rolls(place(0), 4);
    const [ox, oy] = [(shiftX - 0.5) * CELL.w, 0.46 + (shiftY - 0.5) * 0.4];
    const rise = CELL.d * FALL;
    const edge = mix(0.062, 0.026, ornament);

    const top = Math.ceil((halfY + oy) / rise) + 1;
    const bottom = Math.floor((oy - halfY) / rise) - 1;
    for (let j = top; j >= bottom; j--) {
      const [rowX, rowY] = [ox + LEAN * j * CELL.d, oy - rise * j];
      for (let i = Math.floor((-halfX - rowX) / CELL.w) - 2; i <= Math.ceil((halfX - rowX) / CELL.w) + 1; i++) {
        const [x, y] = [rowX + i * CELL.w, rowY];
        if (!seen(x + 0.7, y - 0.42, 0.95)) continue;
        const r = rolls(place(1, i, j), 48);
        const hour = wrapIndex(i * 2 + j + Math.floor(hourRoll * 5), 5);
        const dress = Math.floor(r[40] * 4);
        const own = looks[hour];
        const [t0, t1, t2, t3, t4] = own.tile;
        const look: Look = { ...own, tile: [[t0, t1, t2, t3], [t0, t4, t1, t2], [lerpColor(t1, ink, 0.25), t0, t2, t4], [t0, t3, t4, t1]][dress] };
        const kind = wrapIndex(i * 3 + j * 7 + Math.floor(sceneRoll * SCENES), SCENES);
        const tiling = wrapIndex(i + j * 4 + Math.floor(r[41] * 2), TILINGS.length);
        pen.in(x, y, 1, 1, 0, (p) => {
          const [left, right] = [WING.side, CELL.w];
          // The wing on the left: its wall towards the court and its roof
          p.form([at(0, 0, WING.high), at(left, 0, WING.high), at(left, FLOOR, WING.high), at(0, FLOOR, WING.high)], look.roof);
          onSide(p, left, 0, (w) => {
            drawArcade(w, 0.02, FLOOR, WING.high, 6, look, wrapIndex(tiling + 1, 6), WING.high * 0.045, look.shade, ornament > 0.4);
            w.line([[0, -WING.high], [FLOOR, -WING.high]], ink, p.rim * 2);
          });
          // The floor
          const floorTiles = look.tile.map((color, k) => lerpColor(color, look.sand, k ? (night ? 0.45 : 0.52) : night ? 0.86 : 0.4));
          onFloor(p, 0, 0, (f) => drawTiles(f, tiling, left, WING.high / FALL - 0.02, right, FLOOR, edge, floorTiles, lerpColor(look.pale, look.sand, night ? 0.72 : 0.3)));
          p.fill([at(left, 0), at(left + 0.05, 0), at(left + 0.05, FLOOR), at(left, FLOOR)], withAlpha(ink, 0.16));
          // The wing at the back
          p.form([at(0, FLOOR, WING.high), at(right, FLOOR, WING.high), at(right, CELL.d, WING.high), at(0, CELL.d, WING.high)], look.roof);
          p.fill([at(left, FLOOR, 0), at(right, FLOOR, 0), at(right, FLOOR - 0.035, 0), at(left, FLOOR - 0.035, 0)], withAlpha(ink, 0.2));
          const [fx, fy] = at(0, FLOOR);
          p.in(fx, fy, 1, 1, 0, (w) => {
            drawArcade(w, left, right, WING.high, 7, look, wrapIndex(tiling + 3, 6), WING.high * 0.045, look.sand, ornament > 0.4);
            w.line([[left, -WING.high], [right, -WING.high]], ink, p.rim * 2);
            for (let k = 0; k < 20; k++) {
              const mx = left + ((k + 0.5) / 20) * (right - left);
              if (0.012 > w.fine * 2) w.form([[mx - 0.011, -WING.high, 1], [mx - 0.011, -WING.high - 0.016, 1], [mx, -WING.high - 0.026, 1], [mx + 0.011, -WING.high - 0.016, 1], [mx + 0.011, -WING.high, 1]], look.sand);
            }
          });
          const domes = [look.tile[1], look.tile[2], look.tile[3]];
          const roof = at(0, FLOOR + WING.back * 0.45, WING.high);
          drawDome(p, roof[0] + left * 0.5, roof[1], 0.066, look, domes[0]);
          if (r[42] < 0.7) drawDome(p, roof[0] + left + (right - left) * 0.2, roof[1], 0.045, look, domes[1]);
          if (r[43] < 0.7) drawDome(p, roof[0] + left + (right - left) * 0.8, roof[1], 0.045, look, domes[1]);
          drawRoofLife(p, look, r, left, right);
          // The great gate in the middle
          p.in(fx + (left + right) / 2, fy, 1, 1, 0, (g) => {
            g.form(box(-0.12, -0.3, 0.12, 0), look.sand);
            drawTiles(g, wrapIndex(tiling + 2, 6), -0.108, -0.288, 0.108, 0, mix(0.02, 0.012, ornament), look.tile, look.pale);
            g.form(arch(0, 0.156, 0.236), look.pale);
            g.form(arch(0, 0.138, 0.222), look.dark);
            if (look.lit) glow(g, 0, -0.08, 0.11, look.glow, 0.8);
            g.line([[0, -0.215], [0, -0.16]], look.gold, 0.004);
            g.in(0, -0.115, 0.075, 0.075, 0, (q) => drawLantern(q, look));
            for (const s of [-1, 1]) {
              g.form(box(s * 0.12 - 0.014, -0.37, s * 0.12 + 0.014, 0), look.sand);
              g.form([[s * 0.12 - 0.018, -0.37, 1], [s * 0.12 - 0.018, -0.39], [s * 0.12, -0.42, 1], [s * 0.12 + 0.018, -0.39], [s * 0.12 + 0.018, -0.37, 1]], domes[0]);
            }
          });

          // ── The people and their things ──
          const wide = right - left;
          const depth = SEEN_FLOOR[1] - SEEN_FLOOR[0];
          // The next wing hides the right edge of the floor
          const spot = (a: number, b: number) => [left + (0.03 + a * 0.84) * wide, SEEN_FLOOR[0] + b * depth] as const;
          const folk = (n: number): Person => {
            const skin = pick(look.skin, r[n + 8]);
            const colors = look.cloth;
            const k = Math.floor(r[n + 16] * colors.length);
            const robe = contrastingColor(skin, [colors[k], colors[wrapIndex(k + 1, colors.length)], colors[wrapIndex(k + 2, colors.length)], look.blue, look.pale, ink], 1.6);
            return {
              robe,
              sash: contrastingColor(robe, [colors[wrapIndex(k + 2, colors.length)], look.gold, look.pale, ink], 1.5),
              hat: contrastingColor(robe, [colors[wrapIndex(k + 3, colors.length)], look.pale, look.red, ink], 1.4),
              skin,
              woman: r[n + 24] < 0.4,
              beard: r[n + 32] < 0.6,
            };
          };
          const scene = sceneOf(kind, look, r, folk, (n) => r[(n * 5 + 3) % 40] < travellers || n === 0);
          if (scene.beds) {
            for (const [a, b] of [[0.2, 0.8], [0.8, 0.8], [0.2, 0.2], [0.8, 0.2]] as const) {
              const [bx, bd] = spot(a, b);
              onFloor(p, bx, bd, (f) => {
                f.form(box(-0.14, -0.13, 0.14, 0.13), look.leaf);
                f.dots([[-0.1, -0.09], [0.1, -0.09], [0.1, 0.09], [-0.1, 0.09], [-0.1, -0.05]], look.red, 0.018, 0.05);
              });
            }
          }
          for (const [a, b, w, h, k] of scene.rugs) drawRug(p, ...spot(a, b), w, h, look, k + Math.floor(r[44] * 4), 0);
          if (scene.pool) drawFountain(p, ...spot(scene.pool[0], scene.pool[1]), scene.pool[2], look);
          for (const [a, b, draw] of [...scene.things].sort((m, n) => n[1] - m[1])) {
            const [sx, sy] = at(...spot(a, b));
            p.in(sx, sy, 1, 1, 0, (q) => {
              q.fill([[-0.06, 0.004], [0, -0.008], [0.07, 0.004], [0, 0.016]], withAlpha(ink, 0.22));
              draw(q);
            });
          }
          if (look.lit) {
            // A string of star lamps over the court
            const [a, b] = [at(left, 0.6, WING.high), at(right, 0.86, WING.high)];
            const sag = (t: number): Pt => [mix(a[0], b[0], t), mix(a[1], b[1], t) + Math.sin(t * Math.PI) * 0.05];
            p.line([sag(0), sag(0.25), sag(0.5), sag(0.75), sag(1)], ink, 0.004);
            for (const [k, t] of [0.12, 0.37, 0.63, 0.88].entries()) {
              const [lx, ly] = sag(t);
              glow(p, lx, ly + 0.03, 0.12, look.glow, 0.6);
              p.in(lx, ly + 0.03, 0.03, 0.03, r[k + 4], (s) => s.form(Array.from({ length: 16 }, (_, n): Pt => [Math.cos((n / 16) * TAU) * (n % 2 ? 0.55 : 1), Math.sin((n / 16) * TAU) * (n % 2 ? 0.55 : 1), 1]), k % 2 ? look.glow : pale));
            }
          }
        });
      }
    }
    ctx.restore();
  },
};
