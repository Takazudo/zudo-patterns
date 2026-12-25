import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, hasWarmth, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chairSize', label: 'Chair Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'height', label: 'Tower Height', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'balance', label: 'Balance (steady to daring)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
/** Right, back and up in the scene; a chair seat is about 0.45 high */
type Vec = readonly [number, number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mod = (value: number, by: number) => ((value % by) + by) % by;
const lightness = (color: string) => contrastRatio(color, '#000000');
const add = (a: Vec, b: Vec, by = 1): Vec => [a[0] + b[0] * by, a[1] + b[1] * by, a[2] + b[2] * by];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const times = (a: Vec, by: number): Vec => [a[0] * by, a[1] * by, a[2] * by];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unitOf = (a: Vec): Vec => times(a, 1 / (Math.hypot(...a) || 1));

// ── One slanted view for everything ─────────────────────────────────────────

const YAW = 0.56;
const RISE = 0.5;
const [COS_YAW, SIN_YAW, COS_RISE, SIN_RISE] = [Math.cos(YAW), Math.sin(YAW), Math.cos(RISE), Math.sin(RISE)];
const project = ([x, y, z]: Vec): Dot => [x * COS_YAW + y * SIN_YAW, -z * COS_RISE - (y * COS_YAW - x * SIN_YAW) * SIN_RISE];
/** The place on the floor below a point of the picture */
const floorAt = (u: number, v: number): Vec => {
  const depth = -v / SIN_RISE;
  return [u * COS_YAW - depth * SIN_YAW, u * SIN_YAW + depth * COS_YAW, 0];
};
/** Towards the viewer */
const VIEW: Vec = [COS_RISE * SIN_YAW, -COS_RISE * COS_YAW, SIN_RISE];
/** How far a shadow moves for each step down */
const SHADE_U = 0.62;
const SHADE_V = 0.3;
const FALL: Vec = [SHADE_U * COS_YAW - SHADE_V * SIN_YAW, SHADE_U * SIN_YAW + SHADE_V * COS_YAW, -1];
const LIGHT = unitOf(times(FALL, -1));

/** A place with its own directions */
interface Frame {
  at: Vec;
  x: Vec;
  y: Vec;
  z: Vec;
}
const place = (f: Frame, [x, y, z]: Vec): Vec => add(add(add(f.at, f.x, x), f.y, y), f.z, z);
const steer = (f: Frame, [x, y, z]: Vec): Vec => add(add(times(f.x, x), f.y, y), f.z, z);
const moved = (f: Frame, to: Vec): Frame => ({ ...f, at: place(f, to) });
const spun = (f: Frame, angle: number): Frame => {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return { ...f, x: steer(f, [cos, sin, 0]), y: steer(f, [-sin, cos, 0]) };
};
/** Tilted about its own y axis, so that the side at +x rises */
const tilted = (f: Frame, angle: number): Frame => {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return { ...f, x: steer(f, [cos, 0, sin]), z: steer(f, [-sin, 0, cos]) };
};

// ── Colours ─────────────────────────────────────────────────────────────────

interface Look {
  ink: string;
  pale: string;
  night: boolean;
  /** Never empty */
  brights: string[];
  floor: string;
  tile: string;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const single = new Set(fgColors).size === 1;
  // Thin legs need more contrast to the floor than a palette may offer.
  const clear = (color: string) => (contrastRatio(color, bg) < (night ? 2 : 1.35) ? lerpColor(color, night ? pale : ink, 0.32) : color);
  const strong = withoutColor(withoutColor(fgColors, ink), pale).map(clear);
  const brights = single ? [0.34, 0.62, 0.12].map((by) => lerpColor(night ? pale : ink, night ? ink : pale, by)) : strong;
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    ink,
    pale,
    night,
    brights,
    floor: lerpColor(bg, night ? pale : ink, night ? 0.1 : 0.05),
    tile: lerpColor(bg, night ? pale : ink, night ? 0.17 : 0.12),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : tones([0.88, 0.7, 0.8]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#a8622f'] : tones([0.1, 0.28, 0.04]),
  };
}

// ── Pieces: boxes and flat rounds, sorted and painted from back to front ────

interface Piece {
  /** Middle and half edges */
  at: Vec;
  a: Vec;
  b: Vec;
  c: Vec;
  color: string;
  /** Pattern on the upper side */
  seat?: { kind: number; colors: readonly [string, string] };
  round?: boolean;
  /** Something flat that faces the viewer, painted in the picture's plane */
  sprite?: (pen: Pen) => void;
  /** Which chair it belongs to, for shadows between chairs */
  level: number;
}

const corners = ({ at, a, b, c }: Piece): Vec[] => [-1, 1].flatMap((i) => [-1, 1].flatMap((j) => [-1, 1].map((k): Vec => add(add(add(at, a, i), b, j), c, k))));

/** 1 when `q` lies in front of `p`, -1 when behind, 0 when no side of `p` parts them */
function parted(p: Piece, dots: readonly Vec[]): number {
  for (const axis of [p.a, p.b, p.c]) {
    const long = dot(axis, axis);
    for (const sign of [1, -1]) {
      if (dots.every((point) => dot(sub(point, p.at), axis) * sign >= long * 0.985)) return dot(axis, VIEW) * sign > 0 ? 1 : -1;
    }
  }
  return 0;
}

function sortPieces(pieces: readonly Piece[]): Piece[] {
  const info = pieces.map((piece) => {
    const dots = corners(piece);
    const flat = dots.map(project);
    return {
      dots,
      left: Math.min(...flat.map(([x]) => x)),
      right: Math.max(...flat.map(([x]) => x)),
      top: Math.min(...flat.map(([, y]) => y)),
      bottom: Math.max(...flat.map(([, y]) => y)),
      near: dot(piece.at, VIEW),
    };
  });
  const behind: number[][] = pieces.map(() => []);
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      const [p, q] = [info[i], info[j]];
      if (p.right <= q.left || q.right <= p.left || p.bottom <= q.top || q.bottom <= p.top) continue;
      const order = parted(pieces[i], q.dots) || -parted(pieces[j], p.dots) || Math.sign(q.near - p.near);
      if (order > 0) behind[j].push(i);
      else behind[i].push(j);
    }
  }
  const done = new Uint8Array(pieces.length);
  const sorted: Piece[] = [];
  const visit = (i: number) => {
    if (done[i]) return;
    done[i] = 1;
    for (const j of behind[i]) visit(j);
    sorted.push(pieces[i]);
  };
  const order = pieces.map((_, i) => i).sort((i, j) => info[i].near - info[j].near);
  order.forEach(visit);
  return sorted;
}

class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit */
    readonly pixel: number,
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, flip = 1, turn = 0) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(size * flip, size);
    draw(new Pen(ctx, look, pixel * size));
    ctx.restore();
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = true) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim) {
      ctx.lineJoin = ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.028, 1.8 / pixel);
      ctx.strokeStyle = lerpColor(color, look.ink, 0.82);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, rim = true, turn = 0) {
    this.form(color, (c) => c.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  poly(color: string, points: readonly Dot[], rim = true) {
    this.form(color, (c) => {
      for (const point of points) c.lineTo(...point);
      c.closePath();
    }, rim);
  }
  line(color: string, width: number, points: readonly Dot[], rim = false) {
    const { ctx, look, pixel } = this;
    ctx.lineCap = ctx.lineJoin = 'round';
    for (const outer of rim ? [true, false] : [false]) {
      ctx.strokeStyle = outer ? lerpColor(color, look.ink, 0.82) : color;
      ctx.lineWidth = Math.max(width, 0.9 / pixel) + (outer ? Math.max(0.028, 1.8 / pixel) : 0);
      ctx.beginPath();
      points.forEach((point, i) => {
        if (i === 0) ctx.moveTo(...point);
        else if (points.length === 3 && i === 1) ctx.quadraticCurveTo(...point, ...points[2]);
        else if (points.length !== 3) ctx.lineTo(...point);
      });
      ctx.stroke();
    }
  }
}

/** Seat covers, painted in a square from -1 to 1 */
const COVERS: readonly ((c: Ctx, a: string, b: string) => void)[] = [
  // Stripes
  (c, a) => {
    c.fillStyle = a;
    for (let i = 0; i < 4; i++) c.fillRect(-0.88 + i * 0.5, -1, 0.26, 2);
  },
  // Checks
  (c, a) => {
    c.fillStyle = a;
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) if ((i + j) % 2) c.fillRect(-1 + i * 0.5, -1 + j * 0.5, 0.5, 0.5);
  },
  // Dots
  (c, a) => {
    c.fillStyle = a;
    c.beginPath();
    for (let j = 0; j < 4; j++) {
      for (let i = 0; i < 4 - (j % 2); i++) {
        const [x, y] = [-0.75 + i * 0.5 + (j % 2) * 0.25, -0.75 + j * 0.5];
        c.moveTo(x + 0.16, y);
        c.arc(x, y, 0.16, 0, TAU);
      }
    }
    c.fill();
  },
  // Woven rush in four triangles
  (c, a, b) => {
    c.strokeStyle = a;
    c.lineWidth = 0.075;
    c.beginPath();
    for (let i = 1; i <= 5; i++) c.rect(-i * 0.17, -i * 0.17, i * 0.34, i * 0.34);
    c.stroke();
    c.strokeStyle = b;
    c.beginPath();
    c.moveTo(-1, -1);
    c.lineTo(1, 1);
    c.moveTo(1, -1);
    c.lineTo(-1, 1);
    c.stroke();
  },
  // Zigzag
  (c, a) => {
    c.strokeStyle = a;
    c.lineWidth = 0.17;
    c.lineCap = 'butt';
    c.beginPath();
    for (let j = 0; j < 3; j++) for (let i = 0; i <= 8; i++) c[i ? 'lineTo' : 'moveTo'](-1 + i * 0.25, -0.62 + j * 0.62 + (i % 2 ? 0.13 : -0.13));
    c.stroke();
  },
  // One big flower
  (c, a, b) => {
    c.fillStyle = a;
    c.beginPath();
    for (let i = 0; i < 6; i++) {
      const [x, y] = [Math.cos((i / 6) * TAU) * 0.46, Math.sin((i / 6) * TAU) * 0.46];
      c.moveTo(x + 0.27, y);
      c.arc(x, y, 0.27, 0, TAU);
    }
    c.fill();
    c.fillStyle = b;
    c.beginPath();
    c.arc(0, 0, 0.24, 0, TAU);
    c.fill();
  },
  // Quilt of diamonds
  (c, a, b) => {
    c.fillStyle = a;
    c.beginPath();
    for (const [x, y] of [[0, 0], [-1, -1], [1, 1], [-1, 1], [1, -1]]) {
      c.moveTo(x, Math.max(-1, y - 0.8));
      c.lineTo(Math.min(1, x + 0.8), y);
      c.lineTo(x, Math.min(1, y + 0.8));
      c.lineTo(Math.max(-1, x - 0.8), y);
    }
    c.fill();
    c.fillStyle = b;
    c.beginPath();
    c.arc(0, 0, 0.2, 0, TAU);
    c.fill();
  },
];

const faceTone = (look: Look, color: string, normal: Vec) => {
  const lit = dot(normal, LIGHT);
  return lit > 0.5 ? lerpColor(color, look.pale, (lit - 0.5) * 0.36) : lerpColor(color, look.ink, (0.5 - lit) * 0.42);
};

function paintPiece(pen: Pen, piece: Piece, shade: readonly (readonly Dot[])[]) {
  const { ctx, look, pixel } = pen;
  if (piece.sprite) {
    const [x, y] = project(add(piece.at, piece.c, -1));
    pen.at(x, y, 1, piece.sprite);
    return;
  }
  // Far away a leg is thinner than a pixel, so its sides are not worth telling apart.
  if (pixel < (look.night ? 80 : 45)) {
    ctx.beginPath();
    for (const point of hullOf(corners(piece).map(project))) ctx.lineTo(...point);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 0.9 / pixel;
    ctx.fillStyle = piece.seat ? piece.color : faceTone(look, piece.color, unitOf(piece.c));
    ctx.strokeStyle = look.night ? ctx.fillStyle : lerpColor(piece.color, look.ink, 0.55);
    ctx.stroke();
    ctx.fill();
    return;
  }
  const line = Math.max(0.0085, 1.15 / pixel);
  const { at, a, b, c, color } = piece;
  const sides: { middle: Vec; u: Vec; v: Vec; normal: Vec; top: boolean }[] = [];
  for (const [axis, u, v] of [[a, b, c], [b, c, a], [c, a, b]] as const) {
    for (const sign of [1, -1]) {
      const normal = unitOf(times(axis, sign));
      if (dot(normal, VIEW) > 0.001) sides.push({ middle: add(at, axis, sign), u, v, normal, top: axis === c && sign > 0 });
    }
  }
  ctx.lineJoin = 'round';
  ctx.lineWidth = line;
  ctx.strokeStyle = lerpColor(color, look.ink, 0.84);
  const rim = (middle: Vec, r = 1): Dot[] => Array.from({ length: 24 }, (_, i) => project(add(add(middle, a, Math.cos((i / 24) * TAU) * r), b, Math.sin((i / 24) * TAU) * r)));
  if (piece.round) {
    const [low, high] = [rim(add(at, c, -1)), rim(add(at, c))];
    ctx.beginPath();
    for (const ring of [low, high]) {
      ring.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
      ctx.closePath();
    }
    ctx.lineWidth = line * 2;
    ctx.stroke();
    // The band between the two rounds
    ctx.fillStyle = lerpColor(color, look.ink, 0.22);
    ctx.beginPath();
    for (let i = 0; i < 24; i++) {
      const j = (i + 1) % 24;
      ctx.moveTo(...low[i]);
      ctx.lineTo(...low[j]);
      ctx.lineTo(...high[j]);
      ctx.lineTo(...high[i]);
      ctx.closePath();
    }
    ctx.fill('nonzero');
  }
  for (const { middle, u, v, normal, top } of sides) {
    if (piece.round && !top) continue;
    const outline = piece.round ? rim(middle) : [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => project(add(add(middle, u, i), v, j)));
    const trace = () => {
      ctx.beginPath();
      for (const point of outline) ctx.lineTo(...point);
      ctx.closePath();
    };
    trace();
    ctx.fillStyle = faceTone(look, color, normal);
    ctx.fill();
    if (top && (piece.seat || shade.length > 0)) {
      ctx.save();
      ctx.clip();
      if (piece.seat && pixel * Math.hypot(...a) > 9) {
        const [o, du, dv] = [project(middle), project(a), project(b)];
        ctx.save();
        ctx.transform(du[0], du[1], dv[0], dv[1], o[0], o[1]);
        COVERS[piece.seat.kind](ctx, piece.seat.colors[0], piece.seat.colors[1]);
        ctx.restore();
      }
      if (shade.length > 0) {
        ctx.fillStyle = withAlpha(look.ink, look.night ? 0.5 : 0.34);
        ctx.beginPath();
        for (const hull of shade) {
          hull.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
          ctx.closePath();
        }
        ctx.fill('nonzero');
      }
      ctx.restore();
      ctx.lineWidth = line;
      ctx.strokeStyle = lerpColor(color, look.ink, 0.84);
      trace();
    }
    ctx.stroke();
  }
}

/** Convex outline, always turning the same way, so that shadows join into one */
function hullOf(points: readonly Dot[]): Dot[] {
  const sorted = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const half = (list: readonly Dot[]) => {
    const chain: Dot[] = [];
    for (const point of list) {
      while (chain.length > 1) {
        const [p, q] = [chain[chain.length - 2], chain[chain.length - 1]];
        if ((q[0] - p[0]) * (point[1] - p[1]) - (q[1] - p[1]) * (point[0] - p[0]) > 0) break;
        chain.pop();
      }
      chain.push(point);
    }
    chain.pop();
    return chain;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/** Shadow of a piece on a plane through `on` */
function shadowOn(piece: Piece, on: Vec, normal: Vec): Dot[] {
  const down = dot(FALL, normal);
  return hullOf(corners(piece).map((point) => project(add(point, FALL, dot(sub(on, point), normal) / down))));
}

// ── Chairs. Feet at z = 0, the back is at +y. ───────────────────────────────

interface Paint {
  frame: string;
  other: string;
  cover: readonly [string, string];
  kind: number;
}

interface Seat {
  /** Middle of the free part of the seat */
  at: Vec;
}

/** Collects the pieces of one thing in its own frame */
class Joiner {
  readonly pieces: Piece[] = [];
  constructor(
    readonly frame: Frame,
    readonly level: number,
  ) {}
  slab(at: Vec, w: number, d: number, h: number, color: string, more: Partial<Piece> = {}) {
    const { frame, level } = this;
    this.pieces.push({ at: place(frame, at), a: times(frame.x, w / 2), b: times(frame.y, d / 2), c: times(frame.z, h / 2), color, level, ...more });
  }
  bar(from: Vec, to: Vec, thick: number, color: string, wide = thick) {
    const { frame, level } = this;
    const [p, q] = [place(frame, from), place(frame, to)];
    const c = times(sub(q, p), 0.5);
    const along = unitOf(c);
    const side = unitOf(Math.abs(dot(along, frame.x)) > 0.9 ? cross(along, frame.y) : cross(frame.y, along));
    this.pieces.push({ at: times(add(p, q), 0.5), a: times(side, wide / 2), b: times(cross(along, side), thick / 2), c, color, level });
  }
}

type Chair = (j: Joiner, paint: Paint) => Seat;

const S = 0.45;
/** Seat middle for the next chair, clear of the back */
const FREE: Vec = [0, -0.02, S + 0.02];

const legs = (j: Joiner, color: string, thick = 0.036, back = true) => {
  for (const x of [-0.18, 0.18]) {
    j.bar([x, -0.175, 0], [x, -0.19, S - 0.02], thick, color);
    j.bar([x, 0.165, 0], [x, 0.2, S - 0.02], thick, color);
    if (back) j.bar([x, 0.225, S - 0.02], [x, 0.3, S + 0.47], thick, color);
  }
};
const seatOf = (j: Joiner, { frame, cover, kind }: Paint, h = 0.04) => {
  j.slab([0, -0.01, S], 0.44, 0.45, h, frame);
  j.slab([0, -0.015, S + h / 2 + 0.006], 0.39, 0.39, 0.012, cover[0], { seat: { kind, colors: [cover[1], frame] } });
};
/** A point on the slanting back */
const backAt = (x: number, up: number): Vec => [x, 0.225 + (up / 0.47) * 0.075, S + up];

const slatChair: Chair = (j, paint) => {
  legs(j, paint.frame);
  seatOf(j, paint);
  for (const up of [0.15, 0.28, 0.41]) j.bar(backAt(-0.18, up), backAt(0.18, up), 0.022, paint.other, 0.075);
  j.bar([-0.18, -0.18, 0.18], [0.18, -0.18, 0.18], 0.022, paint.frame);
  return { at: FREE };
};
const spindleChair: Chair = (j, paint) => {
  legs(j, paint.frame);
  seatOf(j, paint);
  for (const x of [-0.11, -0.037, 0.037, 0.11]) j.bar(backAt(x, 0.02), backAt(x, 0.42), 0.02, paint.other);
  j.bar(backAt(-0.21, 0.46), backAt(0.21, 0.46), 0.032, paint.frame, 0.075);
  for (const x of [-0.18, 0.18]) j.bar([x, -0.18, 0.15], [x, 0.18, 0.15], 0.022, paint.frame);
  return { at: FREE };
};
const heartChair: Chair = (j, paint) => {
  legs(j, paint.frame);
  seatOf(j, paint);
  j.bar(backAt(0, 0.06), backAt(0, 0.45), 0.026, paint.other, 0.23);
  j.bar(backAt(-0.18, 0.44), backAt(0.18, 0.44), 0.03, paint.frame, 0.05);
  return { at: FREE };
};
const bentChair: Chair = (j, paint) => {
  legs(j, paint.frame, 0.03, false);
  j.slab([0, -0.01, S], 0.46, 0.46, 0.036, paint.frame);
  j.slab([0, -0.01, S + 0.024], 0.4, 0.4, 0.012, paint.cover[0], { round: true, seat: { kind: paint.kind, colors: [paint.cover[1], paint.frame] } });
  const hoop = (wide: number, tall: number, count: number, color: string) => {
    const at = (i: number): Vec => {
      const t = (i / count) * Math.PI;
      return backAt(-Math.cos(t) * wide, 0.01 + Math.sin(t) ** 0.7 * tall);
    };
    for (let i = 0; i < count; i++) j.bar(at(i), at(i + 1), 0.028, color);
  };
  hoop(0.2, 0.48, 9, paint.frame);
  hoop(0.11, 0.33, 7, paint.other);
  return { at: FREE };
};
const schoolChair: Chair = (j, paint) => {
  legs(j, paint.other, 0.026);
  j.slab([0, -0.01, S], 0.44, 0.45, 0.03, paint.frame, { seat: { kind: paint.kind, colors: [paint.cover[1], paint.other] } });
  j.bar(backAt(0, 0.2), backAt(0, 0.45), 0.024, paint.frame, 0.42);
  return { at: [0, -0.02, S + 0.015] };
};
const stool: Chair = (j, paint) => {
  legs(j, paint.frame, 0.044, false);
  seatOf(j, paint, 0.055);
  for (const y of [-0.18, 0.18]) j.bar([-0.18, y, 0.14], [0.18, y, 0.14], 0.026, paint.other);
  for (const x of [-0.18, 0.18]) j.bar([x, -0.18, 0.22], [x, 0.18, 0.22], 0.026, paint.other);
  return { at: [0, 0, S + 0.04] };
};
const panelChair: Chair = (j, paint) => {
  legs(j, paint.frame, 0.04);
  seatOf(j, paint);
  // Two crossed laths
  j.bar(backAt(-0.16, 0.05), backAt(0.16, 0.38), 0.022, paint.other, 0.04);
  j.bar(backAt(0.16, 0.05), backAt(-0.16, 0.38), 0.022, paint.other, 0.04);
  j.bar(backAt(-0.2, 0.43), backAt(0.2, 0.43), 0.032, paint.frame, 0.09);
  j.bar([-0.18, -0.18, 0.16], [0.18, 0.18, 0.16], 0.02, paint.other);
  return { at: FREE };
};
const throne: Chair = (j, paint) => {
  for (const x of [-0.19, 0.19]) {
    j.slab([x, -0.18, S / 2], 0.055, 0.055, S, paint.frame);
    j.slab([x, 0.18, S / 2], 0.055, 0.055, S, paint.frame);
    j.slab([x * 1.2, 0.25, S + 0.36], 0.055, 0.055, 0.76, paint.frame);
    j.slab([x * 1.2, 0.25, S + 0.775], 0.09, 0.09, 0.07, paint.frame, { round: true });
    j.slab([x * 1.22, -0.2, S + 0.11], 0.04, 0.045, 0.19, paint.frame);
    j.slab([x * 1.22, 0.01, S + 0.215], 0.05, 0.46, 0.03, paint.frame);
  }
  j.slab([0, 0, S], 0.5, 0.52, 0.06, paint.frame);
  j.slab([0, -0.03, S + 0.04], 0.41, 0.42, 0.02, paint.cover[0], { seat: { kind: paint.kind, colors: [paint.cover[1], paint.frame] } });
  j.slab([0, 0.25, S + 0.4], 0.38, 0.035, 0.62, paint.cover[0]);
  j.slab([0, 0.228, S + 0.42], 0.22, 0.012, 0.36, paint.cover[1]);
  j.slab([0, 0.25, S + 0.76], 0.4, 0.05, 0.09, paint.frame);
  j.slab([0, 0.25, S + 0.85], 0.16, 0.045, 0.09, paint.frame);
  return { at: [0, -0.035, S + 0.05] };
};
const armchair: Chair = (j, paint) => {
  const [cloth, trim] = paint.cover;
  for (const x of [-0.24, 0.24]) for (const y of [-0.22, 0.24]) j.slab([x, y, 0.035], 0.05, 0.05, 0.07, paint.frame);
  j.slab([0, 0, 0.17], 0.6, 0.6, 0.2, cloth);
  j.slab([0, -0.05, 0.31], 0.43, 0.48, 0.08, lerpColor(cloth, trim, 0.25), { seat: { kind: paint.kind, colors: [trim, paint.frame] } });
  for (const x of [-0.27, 0.27]) j.slab([x, -0.03, 0.38], 0.11, 0.54, 0.22, cloth);
  j.slab([0, 0.265, 0.5], 0.65, 0.1, 0.46, cloth);
  j.slab([0, 0.265, 0.745], 0.65, 0.12, 0.03, trim);
  return { at: [0, -0.06, 0.35] };
};
const rocker: Chair = (j, paint) => {
  for (const x of [-0.19, 0.19]) {
    const arc = (t: number): Vec => [x, t * 0.4, 0.018 + t * t * 0.13];
    for (let i = 0; i < 8; i++) j.bar(arc(-1 + i / 4), arc(-0.75 + i / 4), 0.034, paint.other);
    j.bar([x, -0.17, 0.05], [x, -0.18, S - 0.02], 0.036, paint.frame);
    j.bar([x, 0.17, 0.05], [x, 0.2, S - 0.02], 0.036, paint.frame);
    j.bar([x, 0.225, S - 0.02], [x, 0.32, S + 0.52], 0.036, paint.frame);
    j.bar([x * 1.1, -0.17, S + 0.02], [x * 1.1, -0.17, S + 0.19], 0.026, paint.frame);
    j.bar([x * 1.1, -0.21, S + 0.2], [x * 1.1, 0.24, S + 0.2], 0.03, paint.other, 0.05);
  }
  seatOf(j, paint);
  for (const x of [-0.12, -0.04, 0.04, 0.12]) j.bar(backAt(x, 0.02), backAt(x, 0.46), 0.022, paint.other);
  j.bar(backAt(-0.21, 0.5), backAt(0.21, 0.5), 0.034, paint.frame, 0.09);
  return { at: FREE };
};
const highChair: Chair = (j, paint) => {
  const top = 0.72;
  for (const x of [-1, 1]) {
    j.bar([x * 0.19, -0.18, 0], [x * 0.15, -0.14, top], 0.034, paint.frame);
    j.bar([x * 0.19, 0.18, 0], [x * 0.15, 0.15, top], 0.034, paint.frame);
    j.bar([x * 0.15, 0.17, top], [x * 0.15, 0.2, top + 0.36], 0.032, paint.frame);
    j.bar([x * 0.17, -0.18, top + 0.16], [x * 0.17, 0.18, top + 0.16], 0.026, paint.other);
  }
  j.bar([-0.17, -0.165, 0.26], [0.17, -0.165, 0.26], 0.03, paint.other, 0.07);
  j.slab([0, 0, top + 0.01], 0.35, 0.35, 0.04, paint.frame);
  j.slab([0, 0, top + 0.04], 0.3, 0.3, 0.012, paint.cover[0], { seat: { kind: paint.kind, colors: [paint.cover[1], paint.frame] } });
  j.bar([0, 0.19, top + 0.1], [0, 0.2, top + 0.34], 0.022, paint.cover[1], 0.27);
  j.slab([0, -0.2, top + 0.18], 0.4, 0.17, 0.022, paint.other);
  return { at: [0, 0, top + 0.05] };
};
const roundStool: Chair = (j, paint) => {
  for (let i = 0; i < 4; i++) {
    const [cos, sin] = [Math.cos((i + 0.5) * (TAU / 4)), Math.sin((i + 0.5) * (TAU / 4))];
    j.bar([cos * 0.235, sin * 0.235, 0], [cos * 0.17, sin * 0.17, 0.5], 0.034, paint.frame);
  }
  for (let i = 0; i < 4; i++) {
    const at = (k: number): Vec => [Math.cos((k + 0.5) * (TAU / 4)) * 0.205, Math.sin((k + 0.5) * (TAU / 4)) * 0.205, 0.2];
    j.bar(at(i), at(i + 1), 0.022, paint.other);
  }
  j.slab([0, 0, 0.525], 0.46, 0.46, 0.05, paint.frame, { round: true });
  j.slab([0, 0, 0.556], 0.38, 0.38, 0.012, paint.cover[0], { round: true, seat: { kind: paint.kind, colors: [paint.cover[1], paint.frame] } });
  return { at: [0, 0, 0.562] };
};
const deckChair: Chair = (j, paint) => {
  for (const x of [-0.2, 0.2]) {
    j.bar([x, -0.19, 0.012], [x, 0.3, 0.86], 0.03, paint.frame);
    j.bar([x * 0.86, 0.19, 0.012], [x * 0.86, -0.2, 0.42], 0.03, paint.other);
  }
  j.bar([-0.2, -0.19, 0.015], [0.2, -0.19, 0.015], 0.03, paint.frame);
  j.bar([-0.18, 0.19, 0.015], [0.18, 0.19, 0.015], 0.03, paint.other);
  j.bar([-0.21, 0.3, 0.86], [0.21, 0.3, 0.86], 0.035, paint.frame);
  j.bar([-0.19, -0.2, 0.42], [0.19, -0.2, 0.42], 0.035, paint.other);
  // The canvas hangs between the two rails, in strips of two colours.
  const sag = (t: number): Vec => [0, mix(-0.2, 0.29, t) + 0.02 * Math.sin(t * Math.PI), mix(0.43, 0.86, t ** 1.7) - 0.17 * Math.sin(Math.min(1, t * 1.25) * Math.PI)];
  for (let i = 0; i < 6; i++) {
    const [p, q] = [sag(i / 6), sag((i + 1) / 6)];
    for (let k = 0; k < 5; k++) {
      const x = (k - 2) * 0.072;
      j.bar([x, p[1], p[2]], [x, q[1], q[2]], 0.012, paint.cover[k % 2], 0.072);
    }
  }
  return { at: [0, -0.02, 0.33] };
};
const directorChair: Chair = (j, paint) => {
  for (const y of [-0.16, 0.16]) {
    j.bar([-0.19, y, 0], [0.19, y + 0.03, S - 0.01], 0.03, paint.frame);
    j.bar([0.19, y + 0.03, 0], [-0.19, y, S - 0.01], 0.03, paint.frame);
  }
  j.slab([0, 0.0, S + 0.006], 0.42, 0.42, 0.02, paint.cover[0], { seat: { kind: 0, colors: [paint.cover[1], paint.frame] } });
  for (const x of [-0.2, 0.2]) {
    j.bar([x, 0.2, S], [x, 0.22, S + 0.46], 0.03, paint.frame);
    j.bar([x, -0.19, S], [x, -0.19, S + 0.2], 0.03, paint.frame);
    j.bar([x, -0.22, S + 0.21], [x, 0.2, S + 0.21], 0.026, paint.frame, 0.055);
  }
  j.bar([0, 0.21, S + 0.27], [0, 0.22, S + 0.46], 0.022, paint.cover[0], 0.41);
  return { at: [0, 0, S + 0.02] };
};

/** These carry another chair on their seat. */
const CARRIERS: readonly Chair[] = [slatChair, spindleChair, heartChair, bentChair, schoolChair, stool, panelChair];
const BASES: readonly Chair[] = [armchair, throne, ...CARRIERS];
/** These only stand on top. */
const TOPS: readonly Chair[] = [rocker, deckChair, highChair, roundStool, directorChair, throne];

// ── Cats and people, flat in the picture. Feet at (0, 0), one person is 1 tall. ──

const catSits = (coat: string, mark: string) => (pen: Pen) => pen.at(0, 0, 0.3, (p) => {
  p.line(coat, 0.14, [[0.24, -0.08], [0.62, -0.02], [0.56, -0.42]], true);
  p.form(coat, (c) => {
    c.moveTo(-0.3, 0);
    c.bezierCurveTo(-0.4, -0.5, -0.2, -0.72, 0.0, -0.74);
    c.bezierCurveTo(0.24, -0.7, 0.42, -0.4, 0.34, 0);
    c.closePath();
  });
  p.form(coat, (c) => {
    c.moveTo(-0.32, -0.9);
    c.lineTo(-0.34, -1.24);
    c.lineTo(-0.12, -1.08);
    c.lineTo(0.12, -1.08);
    c.lineTo(0.34, -1.24);
    c.lineTo(0.32, -0.9);
    c.quadraticCurveTo(0.26, -0.62, 0, -0.62);
    c.quadraticCurveTo(-0.26, -0.62, -0.32, -0.9);
  });
  for (const x of [-0.14, 0.14]) {
    p.ball(p.look.pale, x, -0.89, 0.075, 0.085, false);
    p.ball(p.look.ink, x, -0.88, 0.035, 0.07, false);
  }
  p.ball(p.look.ink, 0, -0.77, 0.04, 0.03, false);
  for (const x of [-0.12, 0, 0.12]) p.line(mark, 0.05, [[x, -1.06], [x * 0.9, -0.99]]);
  for (const y of [-0.5, -0.34, -0.18]) p.line(mark, 0.05, [[0.32 - y * 0.02, y], [0.16, y + 0.03]]);
  p.ball(p.look.pale, -0.06, -0.03, 0.09, 0.05);
  p.ball(p.look.pale, 0.12, -0.03, 0.09, 0.05);
});

interface Dress {
  suit: string;
  trim: string;
  extra: string;
  skin: string;
  hair: string;
}

const face = (p: Pen, x: number, y: number, { skin, hair }: Dress, turned = false) => p.at(x, y, 1, (h) => {
  h.ball(skin, 0, 0, 0.088, 0.1);
  h.form(hair, (c) => {
    c.arc(0, -0.022, 0.094, Math.PI * 0.95, TAU * 1.02);
    c.quadraticCurveTo(0.02, -0.06, -0.09, -0.005);
  });
  h.ball(hair, 0, -0.125, 0.042);
  for (const ex of [-0.03, 0.036]) h.ball(h.look.ink, ex, 0.008, 0.012, 0.014, false);
  h.line(h.look.ink, 0.011, [[-0.025, 0.05], [0.004, 0.066], [0.034, 0.048]]);
}, 1, turned ? Math.PI : 0);

const ACROBATS: readonly ((pen: Pen, dress: Dress) => void)[] = [
  // On one leg, the other one high behind
  (p, d) => {
    p.line(d.skin, 0.075, [[0, -0.44], [0.02, -0.22], [0, -0.03]], true);
    p.line(d.skin, 0.075, [[0.02, -0.46], [0.24, -0.5], [0.5, -0.72]], true);
    p.ball(d.trim, 0.02, -0.02, 0.07, 0.03);
    p.ball(d.trim, 0.52, -0.75, 0.05, 0.034, true, -0.9);
    p.line(d.skin, 0.06, [[-0.1, -0.78], [-0.3, -0.86], [-0.46, -0.98]], true);
    p.form(d.suit, (c) => {
      c.moveTo(-0.15, -0.82);
      c.quadraticCurveTo(-0.02, -0.88, 0.05, -0.8);
      c.quadraticCurveTo(0.03, -0.62, 0.12, -0.46);
      c.quadraticCurveTo(0.02, -0.36, -0.08, -0.44);
      c.quadraticCurveTo(-0.06, -0.62, -0.15, -0.82);
    });
    p.form(d.trim, (c) => c.ellipse(0.02, -0.46, 0.22, 0.055, -0.12, 0, TAU));
    p.line(d.skin, 0.06, [[0.02, -0.78], [0.2, -0.82], [0.34, -0.96]], true);
    face(p, -0.08, -0.95, d);
  },
  // Handstand
  (p, d) => {
    for (const x of [-0.11, 0.11]) p.line(d.skin, 0.07, [[x, -0.02], [x * 1.25, -0.16], [x * 0.9, -0.34]], true);
    p.line(d.suit, 0.09, [[0.03, -0.66], [0.2, -0.86], [0.16, -1.1]], true);
    p.line(d.suit, 0.09, [[-0.03, -0.66], [-0.16, -0.9], [-0.34, -1.0]], true);
    p.ball(d.trim, 0.16, -1.13, 0.04, 0.06);
    p.ball(d.trim, -0.38, -1.02, 0.06, 0.036, true, 0.4);
    p.form(d.suit, (c) => c.roundRect(-0.12, -0.7, 0.24, 0.4, 0.08));
    for (const y of [-0.62, -0.52, -0.42]) p.line(d.trim, 0.035, [[-0.11, y], [0.11, y]]);
    face(p, 0, -0.18, d, true);
  },
  // Juggler
  (p, d) => {
    for (const x of [-0.07, 0.07]) {
      p.line(d.suit, 0.095, [[x * 0.7, -0.46], [x * 1.3, -0.24], [x, -0.05]], true);
      p.ball(d.trim, x + 0.02, -0.02, 0.07, 0.03);
    }
    for (const side of [-1, 1]) {
      p.line(d.trim, 0.07, [[side * 0.1, -0.8], [side * 0.27, -0.68], [side * 0.24, -0.9]], true);
      p.ball(d.skin, side * 0.24, -0.94, 0.042);
    }
    p.form(d.suit, (c) => c.roundRect(-0.12, -0.86, 0.24, 0.42, 0.08));
    for (const x of [-0.06, 0, 0.06]) p.line(d.trim, 0.024, [[x, -0.84], [x, -0.46]]);
    face(p, 0, -0.97, d);
    for (let i = 0; i < 5; i++) {
      const t = (i + 0.5) / 5;
      p.ball(i % 2 ? d.trim : d.suit, mix(-0.3, 0.3, t), -1.12 - Math.sin(t * Math.PI) * 0.24, 0.052);
    }
  },
  // Sits on the seat with a cup of tea
  (p, d) => {
    for (const x of [-0.07, 0.08]) {
      p.line(d.extra, 0.1, [[x, -0.12], [x * 1.3 - 0.06, -0.12], [x * 1.4 - 0.1, 0.16]], true);
      p.ball(d.trim, x * 1.4 - 0.13, 0.2, 0.075, 0.034);
    }
    p.form(d.suit, (c) => c.roundRect(-0.13, -0.52, 0.26, 0.44, 0.08));
    p.line(d.suit, 0.075, [[0.1, -0.44], [0.28, -0.3], [0.2, -0.46]], true);
    p.line(d.suit, 0.075, [[-0.1, -0.44], [-0.26, -0.36], [-0.3, -0.24]], true);
    p.ball(d.skin, 0.19, -0.5, 0.04);
    p.ball(d.skin, -0.31, -0.22, 0.04);
    p.poly(p.look.pale, [[0.17, -0.62], [0.31, -0.62], [0.28, -0.53], [0.2, -0.53]]);
    face(p, 0, -0.64, d);
  },
];

/** The careful waiter with a tray of cups */
const waiter = (d: Dress) => (p: Pen) => {
  const { ink, pale } = p.look;
  const dark = lerpColor(ink, d.suit, 0.25);
  for (const [x, foot] of [[-0.05, -0.13], [0.06, 0.16]]) {
    p.line(dark, 0.105, [[x, -0.48], [mix(x, foot, 0.4), -0.26], [foot, -0.05]], true);
    p.ball(ink, foot + 0.03, -0.02, 0.08, 0.034);
  }
  p.line(pale, 0.085, [[-0.09, -0.8], [-0.24, -0.64], [-0.1, -0.56]], true);
  p.form(pale, (c) => c.roundRect(-0.13, -0.86, 0.26, 0.42, 0.07));
  p.form(d.suit, (c) => {
    c.moveTo(-0.13, -0.84);
    c.lineTo(-0.02, -0.62);
    c.lineTo(0.09, -0.86);
    c.lineTo(0.13, -0.84);
    c.lineTo(0.13, -0.46);
    c.lineTo(-0.13, -0.46);
    c.closePath();
  });
  p.poly(d.trim, [[-0.08, -0.86], [-0.02, -0.82], [0.05, -0.87], [0.05, -0.79], [-0.02, -0.82], [-0.08, -0.78]]);
  p.poly(pale, [[-0.13, -0.5], [0.13, -0.5], [0.15, -0.2], [-0.14, -0.2]]);
  p.poly(pale, [[-0.17, -0.58], [-0.05, -0.58], [-0.06, -0.4], [-0.16, -0.38]]);
  face(p, 0.01, -0.97, d);
  p.line(ink, 0.024, [[-0.025, -0.945], [0.03, -0.955], [0.075, -0.94]]);
  p.line(pale, 0.085, [[0.1, -0.8], [0.32, -0.76], [0.3, -1.0]], true);
  p.ball(d.skin, 0.3, -1.04, 0.045);
  p.ball(lerpColor(ink, pale, 0.7), 0.3, -1.1, 0.25, 0.045);
  // Cups on cups
  for (const [x, y] of [[0.17, 0], [0.3, 0], [0.43, 0], [0.235, 1], [0.365, 1], [0.3, 2]]) {
    const top = -1.13 - y * 0.1;
    p.poly(y % 2 ? d.trim : pale, [[x - 0.06, top - 0.09], [x + 0.06, top - 0.09], [x + 0.04, top], [x - 0.04, top]]);
  }
};

// ── The scene ───────────────────────────────────────────────────────────────

/** Columns and rows of towers, in shorter picture sides at granularity 1 */
const LATTICE: Dot = [0.56, 0.4];
/** One unit of the scene in shorter picture sides */
const CHAIR = 0.25;

// scheme-mode: semantic — bg tints the floor, foregrounds paint chairs, covers and clothes, the darkest colour draws edges and shadows
export const stackedChairTowers: PatternGenerator = {
  name: 'stacked-chair-towers',
  displayName: 'Stacked Chair Towers',
  description:
    'Chairs of every kind are stacked into leaning towers that should not stand: stools, thrones, rockers, deck chairs and a high chair, held level by books. Acrobats balance on top, cats sit inside, a waiter tiptoes past. 3D, isometric, circus.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chairSize = getParam(options, paramDefs, 'chairSize');
    const tall = getParam(options, paramDefs, 'height');
    const balance = getParam(options, paramDefs, 'balance');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeRand = forkPlaces(rand);
    const look = lookOf(bg, fgColors);
    const { brights, ink, pale } = look;
    const side = Math.min(width, height) / granularity;
    const unit = side * CHAIR * chairSize;
    const inPicture = pictureTest({ width, height }, { unit });

    ctx.fillStyle = look.floor;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit);

    // ── Floor tiles, along the directions of the scene
    const tile = 0.62 / chairSize;
    const reach = (width / unit / 2 + height / unit / 2 / SIN_RISE) * 1.05;
    const span = Math.ceil(reach / tile) + 1;
    const kind = Math.floor(whole() * 2);
    ctx.fillStyle = look.tile;
    ctx.beginPath();
    for (let j = -span; j <= span; j++) {
      for (let i = -span; i <= span; i++) {
        if (kind === 0 ? mod(i + j, 2) : false) continue;
        const [x, y] = [i * tile, j * tile];
        const [mx, my] = project([x + tile / 2, y + tile / 2, 0]);
        if (!inPicture(mx, my, tile)) continue;
        // Whole tiles, or small ones set in the corners of large ones
        const inset = kind === 0 ? 0 : tile * 0.03;
        const shape: Vec[] = kind === 0 ? [[x, y, 0], [x + tile, y, 0], [x + tile, y + tile, 0], [x, y + tile, 0]] : [[x + tile / 4, y + inset, 0], [x + tile - inset, y + tile / 4, 0], [x + (tile * 3) / 4, y + tile - inset, 0], [x + inset, y + (tile * 3) / 4, 0]];
        shape.forEach((point, n) => (n ? ctx.lineTo(...project(point)) : ctx.moveTo(...project(point))));
        ctx.closePath();
      }
    }
    ctx.fill();

    const stepX = LATTICE[0] / CHAIR / chairSize;
    const stepY = LATTICE[1] / CHAIR / chairSize;
    const [offX, offY] = [whole() * stepX, whole() * stepY];
    const first = Math.floor(whole() * brights.length);
    const bright = (i: number) => brights[mod(first + i, brights.length)];

    interface Group {
      foot: number;
      pieces: Piece[];
      extra?: { at: Dot; draw: (pen: Pen) => void; flip: number };
      level: number;
      tops: Map<number, { on: Vec; normal: Vec }>;
    }
    const groups: Group[] = [];
    const half = [width / unit / 2, height / unit / 2];
    const small = unit * 0.036 < 1.3;
    // A black cat would vanish on a dark floor.
    const black = look.night ? lerpColor(ink, pale, 0.6) : ink;

    const paintOf = (random: Rand): Paint => {
      const [a, b, c, k, pale1] = [random(), random(), random(), random(), random()];
      const start = Math.floor(a * brights.length);
      const frame = bright(start);
      const other = b < 0.5 ? frame : bright(start + 1);
      const base = pale1 < 0.6 ? lerpColor(pale, bright(start + 1), 0.12) : bright(start + 2);
      const second = pale1 < 0.6 ? bright(start + 1 + Math.floor(c * 2)) : lerpColor(pale, bright(start), 0.1);
      return { frame, other, cover: [base, second], kind: Math.floor(k * COVERS.length) };
    };
    const dressOf = (random: Rand): Dress => {
      const [a, b, c, d] = [random(), random(), random(), random()];
      const start = Math.floor(a * brights.length);
      return { suit: bright(start), trim: b < 0.5 ? pale : bright(start + 1), extra: bright(start + 2), skin: pick(look.skins, c), hair: pick(look.hairs, d) };
    };

    const [rowFrom, rowTo] = [Math.floor((-half[1] - offY) / stepY) - 1, Math.ceil((half[1] + 5.4 - offY) / stepY) + 1];
    const [colFrom, colTo] = [Math.floor((-half[0] - 2.4 - offX) / stepX) - 1, Math.ceil((half[0] + 1.2 - offX) / stepX) + 1];
    for (let row = rowFrom; row <= rowTo; row++) {
      for (let col = colFrom; col <= colTo; col++) {
        const random = placeRand(row, col);
        const shift = mod(row, 2) * 0.5;
        const [u, v] = [(col + shift + (random() - 0.5) * 0.2) * stepX + offX, (row + (random() - 0.5) * 0.2) * stepY + offY];
        const [role, count, turn, crown, who, flip] = [random(), random(), random(), random(), random(), random()];
        // Every third place stays low, so that the floor and its shadows show.
        const low = mod(col + row * 2, 3) === 0;
        const levels = low ? 1 : 2 + Math.floor((0.35 + 0.65 * count) * (1.2 + 4.4 * tall));
        const own = forkRand(random);
        const crew = forkRand(random);
        if (Math.abs(u) > half[0] + 0.9 + levels * 0.36 || v < -half[1] - 0.5 || v > half[1] + 0.6 + levels * 0.5 + 1.4) continue;

        const start: Frame = { at: floorAt(u, v), x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
        const group: Group = { foot: v, pieces: [], level: levels, tops: new Map() };
        if (low && role < 0.42) {
          const dress = dressOf(crew);
          group.extra = { at: [u, v], draw: waiter(dress), flip: flip < 0.5 ? -1 : 1 };
          groups.push(group);
          continue;
        }
        // Most backs stand on the two far sides, where they do not hide the seat.
        const facing = (roll: number) => (roll < 0.45 ? 0 : roll < 0.88 ? 1 : roll < 0.94 ? 2 : 3);
        let quarter = facing(turn);
        let frame = spun(start, quarter * (Math.PI / 2) + (own() - 0.5) * 0.3);
        let lean = 0;
        let last = -1;
        for (let level = 0; level < levels; level++) {
          const [choice, spin, twist, tip, wiggle, cat] = [own(), own(), own(), own(), own(), own()];
          const paint = paintOf(own);
          const isTop = level === levels - 1;
          const isTopKind = isTop && (low ? choice < 0.75 : crown < 0.62);
          const list = isTopKind ? TOPS : level === 0 ? BASES : CARRIERS;
          let index = Math.floor(spin * list.length);
          if (!isTopKind && list[index] === CARRIERS[last]) index = (index + 1) % list.length;
          const chair = list[index];
          last = CARRIERS.indexOf(chair);
          if (level > 0) {
            const next = facing(twist);
            frame = spun(frame, (next - quarter) * (Math.PI / 2) + (wiggle - 0.5) * 0.2 * (0.3 + balance));
            quarter = next;
            // One side rests on books, which tips the rest of the tower.
            const want = (tip < 0.5 ? -1 : 1) * (Math.abs(lean) > 0.2 ? -Math.sign(lean) * Math.sign(tip - 0.5) : 1);
            const angle = want * balance * (0.085 + 0.125 * Math.abs(tip - 0.5) * 2);
            if (Math.abs(angle) > 0.012) {
              const edge = -Math.sign(angle) * 0.2;
              const thick = Math.abs(Math.sin(angle)) * 0.385;
              const books = new Joiner(frame, level);
              const volumes = thick > 0.03 ? 2 : 1;
              for (let n = 0; n < volumes; n++) books.slab([-edge * 0.93, (n - 0.5) * 0.02 * volumes, (thick * (n + 0.5)) / volumes], 0.12, 0.4 - n * 0.04, thick / volumes - 0.001, bright(level + n * 2));
              group.pieces.push(...books.pieces);
              const pivot = moved(frame, [edge, 0, 0]);
              frame = moved(tilted(pivot, angle), [-edge, 0, 0]);
              lean += angle * frame.x[0];
            }
          }
          const joiner = new Joiner(frame, level);
          const seat = chair(joiner, paint);
          group.pieces.push(...joiner.pieces);
          const next = moved(frame, seat.at);
          group.tops.set(level, { on: next.at, normal: next.z });
          // Cats fit between the legs of the chair above.
          if (cat < (isTop ? 0.0 : 0.3) && !small) {
            const coat = lerpColor(pick([black, ...brights], twist), pale, 0.12);
            group.pieces.push({ at: add(next.at, [0, 0, 1], 0.17), a: [0.1, 0, 0], b: [0, 0.1, 0], c: [0, 0, 0.17], color: coat, level, sprite: catSits(coat, lerpColor(coat, ink, 0.45)) });
          }
          frame = next;
          if (isTop) {
            const dress = dressOf(crew);
            const [x, y] = project(next.at);
            const mirrored = flip < 0.5 ? -1 : 1;
            const sitter = isTopKind || low;
            if (low ? who < 0.55 : who < 0.86) {
              const cats = who < (sitter ? 0.3 : 0.12);
              const coat = lerpColor(pick([black, ...brights], who * 3.1 % 1), pale, 0.12);
              const draw = cats ? catSits(coat, lerpColor(coat, ink, 0.45)) : (p: Pen) => (sitter && chair !== roundStool ? ACROBATS[3] : pick(ACROBATS.slice(0, 3), (who * 7.3) % 1))(p, dress);
              if (cats || chair !== highChair) group.extra = { at: [x, y], draw, flip: mirrored };
            }
          }
        }
        groups.push(group);
      }
    }

    // ── All shadows on the floor join into one.
    ctx.fillStyle = withAlpha(ink, look.night ? 0.55 : 0.26);
    ctx.beginPath();
    for (const group of groups) {
      for (const piece of group.pieces) {
        if (piece.sprite) continue;
        const hull = shadowOn(piece, [0, 0, 0], [0, 0, 1]);
        hull.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
        ctx.closePath();
      }
      if (group.pieces.length === 0 && group.extra) {
        const [x, y] = group.extra.at;
        ctx.moveTo(x + 0.42, y);
        ctx.ellipse(x + 0.14, y - 0.01, 0.28, 0.06, -0.2, 0, TAU);
      }
    }
    ctx.fill('nonzero');

    groups.sort((p, q) => p.foot - q.foot);
    for (const group of groups) {
      const above = new Map<number, Piece[]>();
      for (const piece of group.pieces) if (!piece.sprite) above.set(piece.level, [...(above.get(piece.level) ?? []), piece]);
      for (const piece of sortPieces(group.pieces)) {
        const top = piece.seat && !small ? group.tops.get(piece.level) : undefined;
        const over = above.get(piece.level + 1);
        // Shadows of the chair above fall on the seat, through its gaps.
        paintPiece(pen, piece, top && over ? over.map((other) => shadowOn(other, top.on, top.normal)) : []);
      }
      if (group.extra) {
        const { at, draw, flip } = group.extra;
        pen.at(at[0], at[1], 1.12, draw, flip);
      }
    }
    ctx.restore();
  },
};
