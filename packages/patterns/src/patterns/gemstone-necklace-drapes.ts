import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, tossLayout, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gemSize', label: 'Gem Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'strands', label: 'Strands', min: 2, max: 5, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'sparkle', label: 'Sparkle', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = () => void;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function paint(ctx: Ctx, color: string, draw: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  draw();
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, draw: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  draw();
  ctx.stroke();
}

function clipped(ctx: Ctx, outline: Trace, draw: Trace) {
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  draw();
  ctx.restore();
}

/** Filled shape with a gap line around it, so neighbours of one colour stay apart. */
function cut(ctx: Ctx, color: string, gap: string, draw: Trace, width = 0.045) {
  stroke(ctx, gap, width, draw);
  paint(ctx, color, draw);
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  paint(ctx, color, () => ctx.arc(x, y, r, 0, TAU));
}

/** [x, y], or [x, y, 1] for a sharp corner. */
type Knot = readonly [number, number, 1?];

/** Closed curve through the knots. Curves break at corners. */
function spline(ctx: Ctx, knots: readonly Knot[]) {
  const count = knots.length;
  ctx.moveTo(knots[0][0], knots[0][1]);
  for (let i = 0; i < count; i++) {
    const [a, b] = [knots[i], knots[(i + 1) % count]];
    const [before, after] = [knots[(i - 1 + count) % count], knots[(i + 2) % count]];
    const [ax, ay] = a[2] ? [(b[0] - a[0]) / 3, (b[1] - a[1]) / 3] : [(b[0] - before[0]) / 6, (b[1] - before[1]) / 6];
    const [bx, by] = b[2] ? [(b[0] - a[0]) / 3, (b[1] - a[1]) / 3] : [(after[0] - a[0]) / 6, (after[1] - a[1]) / 6];
    ctx.bezierCurveTo(a[0] + ax, a[1] + ay, b[0] - bx, b[1] - by, b[0], b[1]);
  }
  ctx.closePath();
}
type Point = readonly [number, number];

// ── Stones ──────────────────────────────────────────────────────────────────

interface Cut {
  rim: readonly Point[];
  /** Long steps instead of kite facets. */
  stepped?: boolean;
}

const ring = (count: number, rx: number, ry: number): Point[] =>
  Array.from({ length: count }, (_, i): Point => [Math.sin((i / count) * TAU) * rx, -Math.cos((i / count) * TAU) * ry]);

const ROUND: Cut = { rim: ring(10, 1, 1) };
const OVAL: Cut = { rim: ring(12, 0.76, 1.04) };
const EMERALD: Cut = { stepped: true, rim: [[-0.42, -1], [0.42, -1], [0.72, -0.7], [0.72, 0.7], [0.42, 1], [-0.42, 1], [-0.72, 0.7], [-0.72, -0.7]] };
const CUSHION: Cut = { rim: [[-0.5, -0.94], [0, -1], [0.5, -0.94], [0.94, -0.5], [1, 0], [0.94, 0.5], [0.5, 0.94], [0, 1], [-0.5, 0.94], [-0.94, 0.5], [-1, 0], [-0.94, -0.5]] };
const PEAR: Cut = { rim: [[0, -1.24], [0.22, -0.8], [0.5, -0.36], [0.7, 0.1], [0.66, 0.54], [0.4, 0.88], [0, 1], [-0.4, 0.88], [-0.66, 0.54], [-0.7, 0.1], [-0.5, -0.36], [-0.22, -0.8]] };
const MARQUISE: Cut = { rim: [[0, -1.2], [0.28, -0.72], [0.46, -0.24], [0.46, 0.24], [0.28, 0.72], [0, 1.2], [-0.28, 0.72], [-0.46, 0.24], [-0.46, -0.24], [-0.28, -0.72]] };
const HEART: Cut = { rim: [[0, -0.52], [0.3, -0.86], [0.72, -0.86], [1, -0.5], [0.94, -0.04], [0.56, 0.48], [0, 1.02], [-0.56, 0.48], [-0.94, -0.04], [-1, -0.5], [-0.72, -0.86], [-0.3, -0.86]] };

/** Light falls from the upper left. */
const LIGHT = -2.2;

interface Jeweller {
  ctx: Ctx;
  /** Pixels in one local unit. */
  px: number;
  gap: string;
  glow: string;
  sparkle: number;
}

function tracePoints(ctx: Ctx, points: readonly Point[]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

/** A cut stone: a ring of facets, each lit by the way it faces, around a flat table. */
function drawStone(job: Jeweller, cut: Cut, tone: Tone, x: number, y: number, r: number, turn: number, metal?: Tone) {
  const { ctx, sparkle, glow } = job;
  const size = r * job.px;
  const [cos, sin] = [Math.cos(turn) * r, Math.sin(turn) * r];
  const at = ([px, py]: Point, scale = 1): Point => [x + (px * cos - py * sin) * scale, y + (px * sin + py * cos) * scale];
  const { rim, stepped } = cut;
  const count = rim.length;
  if (metal) {
    const collar = rim.map((point) => at(point, 1.2));
    stroke(ctx, metal.deep, Math.max(r * 0.12, 1 / job.px), () => tracePoints(ctx, collar));
    paint(ctx, metal.mid, () => tracePoints(ctx, collar));
  }
  const outer = rim.map((point) => at(point));
  paint(ctx, tone.mid, () => tracePoints(ctx, outer));
  if (size < 3.2) return;
  const reach = mix(0.45, 1, sparkle);
  const shades = [lerpColor(tone.mid, tone.deep, reach * 1.25 > 1 ? 1 : reach * 1.25), lerpColor(tone.mid, tone.deep, reach * 0.55), tone.mid, lerpColor(tone.mid, tone.light, reach * 0.8), lerpColor(tone.light, glow, reach * 0.55)];
  const facets: Point[][][] = [[], [], [], [], []];
  const add = (points: Point[], flicker: number) => {
    const cx = points.reduce((sum, [px]) => sum + px, 0) / points.length - x;
    const cy = points.reduce((sum, [, py]) => sum + py, 0) / points.length - y;
    const lit = Math.cos(Math.atan2(cy, cx) - LIGHT) + flicker;
    facets[Math.max(0, Math.min(4, Math.round(lit * 1.7 + 2)))].push(points);
  };
  const table: Point[] = [];
  for (let i = 0; i < count; i++) {
    const [a, b] = [rim[i], rim[(i + 1) % count]];
    table.push(stepped ? at(a, 0.5) : at([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 0.6));
  }
  for (let i = 0; i < count; i++) {
    const next = (i + 1) % count;
    if (stepped) {
      add([at(rim[i]), at(rim[next]), at(rim[next], 0.75), at(rim[i], 0.75)], -0.2);
      add([at(rim[i], 0.75), at(rim[next], 0.75), table[next], table[i]], 0.25);
    } else {
      add([outer[i], outer[next], table[i]], i % 2 ? 0.35 : -0.35);
      add([outer[next], table[i], table[next]], i % 2 ? -0.3 : 0.4);
    }
  }
  facets.forEach((list, i) => {
    if (list.length) paint(ctx, shades[i], () => list.forEach((points) => tracePoints(ctx, points)));
  });
  paint(ctx, lerpColor(tone.mid, tone.light, 0.3 * reach), () => tracePoints(ctx, table));
  if (size > 7) {
    // The bright half of the table
    clipped(ctx, () => tracePoints(ctx, table), () =>
      paint(ctx, shades[4], () => {
        ctx.moveTo(x - r * 1.3, y - r * 1.3);
        ctx.lineTo(x + r * 0.5, y - r * 1.3);
        ctx.lineTo(x - r * 1.3, y + r * 0.42);
        ctx.closePath();
        ctx.moveTo(x + r * 0.62, y - r * 1.3);
        ctx.lineTo(x + r * 0.78, y - r * 1.3);
        ctx.lineTo(x - r * 1.3, y + r * 0.78);
        ctx.lineTo(x - r * 1.3, y + r * 0.62);
        ctx.closePath();
      }),
    );
  }
  if (metal && size > 9) {
    paint(ctx, metal.light, () => {
      for (let i = 0; i < 4; i++) {
        const [cx, cy] = at(rim[Math.floor(((i + 0.5) / 4) * count)], 1.06);
        ctx.moveTo(cx + r * 0.13, cy);
        ctx.arc(cx, cy, r * 0.13, 0, TAU);
      }
    });
  }
}

function drawPearl({ ctx, px, glow }: Jeweller, tone: Tone, x: number, y: number, r: number) {
  disc(ctx, tone.deep, x, y, r);
  if (r * px < 2) return;
  disc(ctx, tone.mid, x - r * 0.1, y - r * 0.12, r * 0.86);
  if (r * px < 4) return;
  disc(ctx, tone.light, x - r * 0.22, y - r * 0.26, r * 0.55);
  disc(ctx, glow, x - r * 0.36, y - r * 0.4, r * 0.2);
}

function drawGlint(ctx: Ctx, color: string, x: number, y: number, r: number) {
  paint(ctx, color, () => {
    for (let i = 0; i < 8; i++) {
      const reach = i % 2 ? r * 0.16 : i % 4 ? r * 0.66 : r;
      const angle = (i / 8) * TAU - Math.PI / 2;
      if (i) ctx.lineTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
      else ctx.moveTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
    }
    ctx.closePath();
  });
}

// ── Hanging curves ──────────────────────────────────────────────────────────

interface Hang {
  length: number;
  /** Place and direction at a distance from the middle of the curve, measured along it. */
  at: (distance: number) => { x: number; y: number; turn: number };
}

/** A chain held at two points, sagging `depth` below them. */
function catenary([x0, y0]: Point, [x1, y1]: Point, depth: number): Hang {
  const half = (x1 - x0) / 2;
  let [low, high] = [half * 0.12, half * 40];
  for (let i = 0; i < 40; i++) {
    const a = (low + high) / 2;
    if (a * (Math.cosh(half / a) - 1) > depth) low = a;
    else high = a;
  }
  const a = (low + high) / 2;
  const slope = (y1 - y0) / (x1 - x0);
  const length = 2 * a * Math.sinh(half / a);
  return {
    length,
    at: (distance) => {
      const x = a * Math.asinh(distance / a);
      return {
        x: (x0 + x1) / 2 + x,
        y: (y0 + y1) / 2 + slope * x + depth - a * (Math.cosh(x / a) - 1),
        turn: Math.atan(slope - Math.sinh(x / a)),
      };
    },
  };
}

interface Bead {
  x: number;
  y: number;
  turn: number;
  r: number;
  /** 0 at the low point, then counted outwards on both sides. */
  rank: number;
}

/** Beads touching each other from the low point outwards, so both sides match. */
function string(hang: Hang, radius: (share: number) => number, space: number): Bead[] {
  const beads: Bead[] = [];
  const middle = radius(0);
  beads.push({ ...hang.at(0), r: middle, rank: 0 });
  for (const side of [-1, 1]) {
    let distance = middle + space;
    for (let rank = 1; rank < 400; rank++) {
      const r = radius(Math.min(1, (distance * 2) / hang.length));
      if (distance + r > hang.length / 2) break;
      beads.push({ ...hang.at(side * (distance + r)), r, rank });
      distance += 2 * r + space;
    }
  }
  return beads;
}

const tracePath = (ctx: Ctx, hang: Hang, drop = 0) => {
  for (let i = 0; i <= 30; i++) {
    const { x, y } = hang.at((i / 30 - 0.5) * hang.length);
    if (i) ctx.lineTo(x, y + drop);
    else ctx.moveTo(x, y + drop);
  }
};

interface Make {
  a: Tone;
  b: Tone;
  pearl: Tone;
  metal: Tone;
  size: number;
  hang: Hang;
}

/** Interlocked links, every other one seen from its edge. */
function links({ ctx, px, gap }: Jeweller, metal: Tone, hang: Hang, size: number) {
  const beads = string(hang, () => size, -size * 0.42);
  const width = Math.max(size * 0.42, 1.1 / px);
  const flat = beads.filter(({ rank }) => rank % 2 === 0);
  const edge = beads.filter(({ rank }) => rank % 2);
  const oval = ({ x, y, turn }: Bead) => {
    ctx.moveTo(x + Math.cos(turn) * size * 0.94, y + Math.sin(turn) * size * 0.94);
    ctx.ellipse(x, y, size * 0.94, size * 0.62, turn, 0, TAU);
  };
  const bar = ({ x, y, turn }: Bead) => {
    ctx.moveTo(x - Math.cos(turn) * size * 0.8, y - Math.sin(turn) * size * 0.8);
    ctx.lineTo(x + Math.cos(turn) * size * 0.8, y + Math.sin(turn) * size * 0.8);
  };
  stroke(ctx, gap, width * 2.2, () => beads.forEach(oval));
  stroke(ctx, metal.deep, width * 1.5, () => flat.forEach(oval));
  stroke(ctx, metal.mid, width, () => flat.forEach(oval));
  stroke(ctx, metal.deep, width * 1.5, () => edge.forEach(bar));
  stroke(ctx, metal.light, width * 0.9, () => edge.forEach(bar));
}

function fineChain({ ctx, px, gap }: Jeweller, metal: Tone, hang: Hang) {
  const width = Math.max(0.0062, 1.2 / px);
  stroke(ctx, gap, width * 3, () => tracePath(ctx, hang));
  stroke(ctx, metal.mid, width, () => tracePath(ctx, hang));
  if (px < 260) return;
  ctx.save();
  ctx.setLineDash([0, 0.0135]);
  stroke(ctx, metal.light, width * 1.7, () => tracePath(ctx, hang));
  ctx.restore();
}

type Strand = (job: Jeweller, make: Make) => void;

const halo = ({ ctx, px, gap }: Jeweller, beads: readonly Bead[]) =>
  paint(ctx, gap, () => {
    const rim = Math.max(0.007, 1.4 / px);
    for (const { x, y, r } of beads) {
      ctx.moveTo(x + r + rim, y);
      ctx.arc(x, y, r + rim, 0, TAU);
    }
  });

const swell = (small: number, large: number, size: number) => (share: number) => mix(large, small, share ** 0.8) * size;

const riviere: Strand = (job, { a, b, metal, size, hang }) => {
  const beads = string(hang, swell(0.021, 0.042, size), 0.004);
  halo(job, beads);
  for (const { x, y, turn, r, rank } of beads) drawStone(job, rank % 2 ? ROUND : CUSHION, rank % 2 ? b : a, x, y, r * 0.83, turn, metal);
};

const ovals: Strand = (job, { a, b, metal, size, hang }) => {
  const beads = string(hang, (share) => mix(0.047, 0.03, share) * size, 0.006);
  fineChain(job, metal, hang);
  halo(job, beads.flatMap((bead) => (bead.rank % 2 ? [-0.5, 0.5].map((s) => ({ ...bead, x: bead.x + Math.cos(bead.turn) * bead.r * s, y: bead.y + Math.sin(bead.turn) * bead.r * s, r: bead.r * 0.5 })) : [bead])));
  for (const { x, y, turn, r, rank } of beads) {
    if (rank % 2) {
      for (const s of [-0.5, 0.5]) drawStone(job, ROUND, b, x + Math.cos(turn) * r * s * 1.05, y + Math.sin(turn) * r * s * 1.05, r * 0.42, turn, metal);
    } else drawStone(job, rank % 4 ? EMERALD : OVAL, a, x, y, r * 0.84, turn + Math.PI / 2, metal);
  }
};

const pearls: Strand = (job, { pearl, a, metal, size, hang }) => {
  const beads = string(hang, swell(0.016, 0.03, size), 0.0015);
  halo(job, beads);
  for (const { x, y, turn, r, rank } of beads) {
    if (rank % 6 === 3) drawStone(job, ROUND, a, x, y, r * 0.84, turn, metal);
    else drawPearl(job, pearl, x, y, r);
  }
};

const heavyLinks: Strand = (job, { metal, size, hang }) => links(job, metal, hang, 0.031 * size);

const drops: Strand = (job, { a, b, metal, pearl, size, hang }) => {
  const { ctx, px } = job;
  const beads = string(hang, () => 0.017 * size, 0.01).filter(({ x, y }) => Math.abs(y - hang.at(hang.length / 2).y) > 0.03 && Number.isFinite(x));
  const hung = beads.filter(({ rank }) => rank % 2 === 0);
  const fall = ({ rank }: Bead) => (rank % 4 === 0 ? 0.075 : 0.04) * size * (1 - Math.min(0.45, rank * 0.022));
  const wire = Math.max(0.005, 1 / px);
  stroke(ctx, job.gap, wire * 5, () => hung.forEach((bead) => { ctx.moveTo(bead.x, bead.y); ctx.lineTo(bead.x, bead.y + fall(bead) * 1.5); }));
  stroke(ctx, metal.mid, wire * 1.4, () => hung.forEach((bead) => { ctx.moveTo(bead.x, bead.y); ctx.lineTo(bead.x, bead.y + fall(bead)); }));
  fineChain(job, metal, hang);
  halo(job, beads);
  for (const bead of beads) {
    const { x, y, r, rank, turn } = bead;
    if (rank % 2) drawPearl(job, metal, x, y, r * 0.62);
    else drawStone(job, ROUND, b, x, y, r * 0.8, turn, metal);
  }
  for (const bead of hung) {
    const [x, y, r] = [bead.x, bead.y + fall(bead), 0.023 * size * (bead.rank % 4 ? 0.78 : 1)];
    paint(ctx, job.gap, () => { ctx.moveTo(x + r * 1.1, y + r * 1.4); ctx.arc(x, y + r * 1.4, r * 1.16, 0, TAU); });
    if (bead.rank % 4 === 0) drawStone(job, PEAR, a, x, y + r * 1.25, r, 0, metal);
    else drawPearl(job, pearl, x, y + r * 0.95, r * 0.8);
  }
};

const stations: Strand = (job, { b, metal, size, hang }) => {
  fineChain(job, metal, hang);
  const beads = string(hang, () => 0.021 * size, 0.052);
  halo(job, beads.map((bead) => ({ ...bead, r: bead.r * 0.66 })));
  for (const { x, y, turn, r, rank } of beads) {
    if (rank % 2) drawPearl(job, metal, x, y, r * 0.62);
    else drawStone(job, MARQUISE, b, x, y, r * 0.95, turn + Math.PI / 2, metal);
  }
};

/** Flat metal plates side by side, like a collar. */
const plates: Strand = (job, { a, metal, size, hang }) => {
  const { ctx, px, gap } = job;
  const beads = string(hang, (share) => mix(0.021, 0.014, share) * size, 0.002);
  const tall = (r: number) => r * 2;
  const plate = ({ x, y, turn, r }: Bead, grow: number) => {
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const [w, h] = [r * grow, tall(r) * mix(grow, 1, 0.4)];
    tracePoints(ctx, ([[-w * 0.86, -h], [w * 0.86, -h], [w, h], [-w, h]] as const).map(([lx, ly]): Point => [x + lx * cos - ly * sin, y + lx * sin + ly * cos]));
  };
  paint(ctx, gap, () => beads.forEach((bead) => plate(bead, 1.5)));
  paint(ctx, metal.deep, () => beads.forEach((bead) => plate(bead, 1.02)));
  paint(ctx, metal.mid, () => beads.forEach((bead) => plate(bead, 0.82)));
  if (px * 0.02 * size < 3) return;
  paint(ctx, metal.light, () => beads.filter(({ x }) => x < hang.at(0).x + 0.02).forEach((bead) => plate({ ...bead, x: bead.x - bead.r * 0.4, r: bead.r }, 0.3)));
  for (const { x, y, turn, r, rank } of beads) if (rank % 3 === 0) drawStone(job, ROUND, a, x, y, r * 0.62, turn);
};

const STRANDS: readonly Strand[] = [riviere, pearls, drops, heavyLinks, ovals, stations, plates];
/** How far each strand reaches below its own curve. */
const HEFT = [0.042, 0.03, 0.02, 0.02, 0.046, 0.012, 0.044];

// ── Pendants, hanging from (0, 0), about one unit tall ──────────────────────

interface Charm {
  a: Tone;
  b: Tone;
  pearl: Tone;
  metal: Tone;
}

type Pendant = (job: Jeweller, charm: Charm) => void;

const crowned = (job: Jeweller, tone: Tone | undefined, metal: Tone, cut: Cut, y: number, r: number, count: number, size: number) => {
  // Small stones in a ring that follows the outline of the big one
  const { rim } = cut;
  const lengths = rim.map(([x, ry], i) => Math.hypot(rim[(i + 1) % rim.length][0] - x, rim[(i + 1) % rim.length][1] - ry));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  for (let k = 0; k < count; k++) {
    let rest = ((k + 0.5) / count) * total;
    let i = 0;
    while (rest > lengths[i]) rest -= lengths[i++];
    const t = rest / lengths[i];
    const next = rim[(i + 1) % rim.length];
    const [x, ry] = [mix(rim[i][0], next[0], t) * r * 1.36, y + mix(rim[i][1], next[1], t) * r * 1.34];
    if (tone) drawStone(job, ROUND, tone, x, ry, size * 0.8, k, metal);
    else drawPearl(job, metal, x, ry, size);
  }
};

const back = ({ ctx, gap }: Jeweller, color: string, cut: Cut, y: number, r: number, rim = 0.07) => {
  const shape = () => tracePoints(ctx, cut.rim.map(([x, ry]): Point => [x * r, y + ry * r]));
  stroke(ctx, gap, rim, shape);
  paint(ctx, color, shape);
};

const pearDrop: Pendant = (job, { a, b, metal, pearl }) => {
  back(job, metal.deep, PEAR, 0.56, 0.47);
  drawStone(job, PEAR, a, 0, 0.56, 0.29, 0, metal);
  crowned(job, b, metal, PEAR, 0.56, 0.3, 18, 0.056);
  drawPearl(job, pearl, 0, 1.13, 0.075);
};

const emeraldDrop: Pendant = (job, { a, b, metal, pearl }) => {
  const { ctx } = job;
  stroke(ctx, metal.mid, 0.026, () => [-0.24, 0, 0.24].forEach((x) => { ctx.moveTo(x, 0.7); ctx.lineTo(x, x ? 0.95 : 1.05); }));
  for (const x of [-0.24, 0.24]) drawStone(job, PEAR, b, x, 1.02, 0.09, 0, metal);
  drawPearl(job, pearl, 0, 1.12, 0.09);
  back(job, metal.deep, EMERALD, 0.46, 0.5);
  drawStone(job, EMERALD, a, 0, 0.46, 0.35, 0, metal);
  crowned(job, undefined, metal, EMERALD, 0.46, 0.35, 22, 0.04);
};

const sunburst: Pendant = (job, { a, b, metal, pearl }) => {
  const { ctx } = job;
  const rays = (reach: number, width: number, from: number) => () => {
    for (let i = from; i < 16; i += 2) {
      const angle = (i / 16) * TAU;
      ctx.moveTo(Math.cos(angle - width) * 0.2, 0.56 + Math.sin(angle - width) * 0.2);
      ctx.lineTo(Math.cos(angle) * reach, 0.56 + Math.sin(angle) * reach);
      ctx.lineTo(Math.cos(angle + width) * 0.2, 0.56 + Math.sin(angle + width) * 0.2);
    }
  };
  stroke(ctx, job.gap, 0.08, rays(0.55, 0.24, 0));
  stroke(ctx, job.gap, 0.08, rays(0.42, 0.24, 1));
  paint(ctx, metal.deep, rays(0.42, 0.24, 1));
  paint(ctx, metal.mid, rays(0.55, 0.24, 0));
  for (let i = 1; i < 16; i += 2) drawPearl(job, pearl, Math.cos((i / 16) * TAU) * 0.44, 0.56 + Math.sin((i / 16) * TAU) * 0.44, 0.045);
  disc(ctx, metal.deep, 0, 0.56, 0.31);
  crowned(job, b, metal, ROUND, 0.56, 0.2, 12, 0.055);
  drawStone(job, ROUND, a, 0, 0.56, 0.18, 0.2, metal);
};

const moon: Pendant = (job, { a, b, metal, pearl }) => {
  const { ctx } = job;
  const crescent = () => {
    ctx.arc(0, 0.52, 0.46, -0.72, Math.PI + 0.72);
    ctx.arc(0, 0.34, 0.375, Math.PI + 0.46, -0.46, true);
    ctx.closePath();
  };
  cut(ctx, metal.mid, job.gap, crescent, 0.08);
  clipped(ctx, crescent, () => {
    ctx.globalAlpha = 0.6;
    paint(ctx, metal.deep, () => { ctx.arc(0.1, 0.6, 0.6, 0, TAU); ctx.arc(-0.06, 0.46, 0.46, 0, TAU, true); });
  });
  for (const [angle, r] of [[1.57, 0.07], [1.12, 0.058], [2.02, 0.058], [0.7, 0.046], [2.44, 0.046], [0.32, 0.034], [2.82, 0.034]]) {
    drawStone(job, ROUND, b, Math.cos(angle) * 0.385, 0.5 + Math.sin(angle) * 0.385, r, angle, metal);
  }
  stroke(ctx, metal.mid, 0.024, () => { ctx.moveTo(0, 0); ctx.lineTo(0, 0.2); });
  drawStone(job, PEAR, a, 0, 0.36, 0.17, 0, metal);
  drawPearl(job, pearl, 0, 1.08, 0.08);
};

const heart: Pendant = (job, { a, metal, pearl }) => {
  back(job, metal.deep, HEART, 0.5, 0.5);
  drawStone(job, HEART, a, 0, 0.5, 0.33, 0, metal);
  crowned(job, undefined, pearl, HEART, 0.5, 0.34, 20, 0.05);
  drawPearl(job, pearl, 0, 1.12, 0.08);
};

const flower: Pendant = (job, { a, b, metal, pearl }) => {
  const { ctx } = job;
  disc(ctx, job.gap, 0, 0.5, 0.52);
  for (const side of [-1, 1]) drawStone(job, MARQUISE, b, side * 0.3, 0.98, 0.17, side * -0.9, metal);
  for (let i = 0; i < 7; i++) {
    const angle = (i / 7) * TAU;
    drawStone(job, PEAR, a, Math.sin(angle) * 0.29, 0.5 - Math.cos(angle) * 0.29, 0.155, angle + Math.PI, metal);
  }
  drawStone(job, ROUND, b, 0, 0.5, 0.12, 0, metal);
  drawPearl(job, pearl, 0, 1.16, 0.08);
};

const butterfly: Pendant = (job, { a, b, metal, pearl }) => {
  const { ctx } = job;
  paint(ctx, job.gap, () => { ctx.ellipse(0, 0.46, 0.62, 0.42, 0, 0, TAU); });
  for (const side of [-1, 1]) {
    drawStone(job, PEAR, a, side * 0.34, 0.33, 0.24, side * -2.1, metal);
    drawStone(job, PEAR, b, side * 0.23, 0.68, 0.165, side * -2.75, metal);
    stroke(ctx, metal.mid, 0.02, () => { ctx.moveTo(0, 0.2); ctx.quadraticCurveTo(side * 0.06, 0.05, side * 0.16, 0.03); });
    drawPearl(job, metal, side * 0.17, 0.03, 0.028);
  }
  for (const [y, r] of [[0.24, 0.06], [0.37, 0.075], [0.5, 0.068], [0.62, 0.056], [0.72, 0.044]]) drawPearl(job, metal, 0, y, r);
  stroke(ctx, metal.mid, 0.018, () => { ctx.moveTo(0, 0.76); ctx.lineTo(0, 0.98); });
  drawPearl(job, pearl, 0, 1.04, 0.085);
};

const PENDANTS: readonly Pendant[] = [pearDrop, sunburst, butterfly, emeraldDrop, moon, flower, heart];

// scheme-mode: semantic — bg behind the jewels; stones, pearls and metal from fgColors, the warmest of them as gold
export const gemstoneNecklaceDrapes: PatternGenerator = {
  name: 'gemstone-necklace-drapes',
  displayName: 'Gemstone Necklace Drapes',
  description:
    'Jewelled necklaces hang in deep curves, strand under strand: faceted stones in gold collars, graduated pearls, heavy links, fringes of drops, and a big pendant at the low point like a treasure display.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gemSize = getParam(options, paramDefs, 'gemSize');
    const strands = Math.round(getParam(options, paramDefs, 'strands'));
    const sparkle = getParam(options, paramDefs, 'sparkle');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const places = forkPlaces(rand);
    const dust = forkRand(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = [...new Set(withoutColor(visible.length ? visible : fgColors, bg))];
    const tone = (color: string): Tone => {
      const dark = contrastRatio(color, ink) < 1.6;
      const mid = dark ? lerpColor(color, pale, 0.12) : color;
      return { mid, light: lerpColor(mid, pale, 0.4), deep: lerpColor(mid, ink, dark ? 0.6 : 0.36) };
    };
    const dyes = pool.length < 4 ? pool.flatMap((color) => [color, lerpColor(color, bg, 0.34), lerpColor(color, bg, 0.62)]) : pool;
    const tones = dyes.map(tone);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const glow = lerpColor(pale, '#ffffff', 0.4);
    const goldColor = nearestHue(pool, 42);
    const gold = tone(goldColor);
    const plainSilver = night ? lerpColor(pale, ink, 0.24) : lerpColor(pale, ink, 0.45);
    const silver: Tone = { mid: plainSilver, light: lerpColor(plainSilver, pale, 0.6), deep: lerpColor(plainSilver, ink, 0.45) };
    const nacre = night ? lerpColor(pale, tones[0].mid, 0.12) : lerpColor(pale, pick(tones, 0.5).mid, 0.3);
    const pearlTones: Tone[] = [
      { mid: nacre, light: lerpColor(nacre, pale, 0.7), deep: lerpColor(nacre, ink, 0.34) },
      ...tones.slice(0, 2).map(({ mid }) => {
        const tint = lerpColor(mid, pale, 0.5);
        return { mid: tint, light: lerpColor(tint, pale, 0.6), deep: lerpColor(tint, ink, 0.34) };
      }),
    ];
    const stones = tones.filter(({ mid }) => contrastRatio(mid, bg) >= 1.5 && mid !== gold.mid);
    const jewels = stones.length ? stones : tones;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const job: Jeweller = { ctx, px: unit, gap: bg, glow, sparkle };

    const [SPAN, FALL] = [0.94, 0.57];
    const start = places(0);
    const [startX, startY] = [start() * SPAN, start() * FALL];
    const hook = (i: number, j: number): Point => {
      const own = places(1, i, j);
      const row = places(2, j)();
      return [(i + (row - 0.5) * 0.4 + (own() - 0.5) * 0.22) * SPAN - startX, (j + (own() - 0.5) * 0.27) * FALL - startY];
    };
    const [firstI, lastI] = [Math.floor((-halfX + startX) / SPAN) - 2, Math.ceil((halfX + startX) / SPAN) + 1];
    const [firstJ, lastJ] = [Math.floor((-halfY + startY) / FALL) - 2, Math.ceil((halfY + startY) / FALL)];

    // ── Velvet behind the jewels, hung on the same hooks
    const cloth = lerpColor(bg, pick(tones, start()).mid, night ? 0.2 : 0.15);
    const cloths = [cloth, lerpColor(cloth, night ? ink : bg, 0.45)];
    for (let j = lastJ; j >= firstJ; j--) {
      for (let i = firstI; i <= lastI; i++) {
        const [left, right] = [hook(i, j), hook(i + 1, j)];
        const swags = [0.05, 0.13, 0.2, 0.27, 0.35].map((depth) => catenary(left, right, depth));
        for (let fold = 1; fold < swags.length; fold++) {
          paint(ctx, cloths[fold % 2], () => {
            tracePath(ctx, swags[fold - 1]);
            for (let k = 30; k >= 0; k--) {
              const { x, y } = swags[fold].at((k / 30 - 0.5) * swags[fold].length);
              ctx.lineTo(x, y);
            }
            ctx.closePath();
          });
        }
      }
    }

    // ── Dust of light
    const glints = tossLayout(dust, { width, height, granularity, tiers: [{ radius: 0.026, jitter: 0.4, fill: 0.5 }], gap: 0.07 });
    for (const { x, y, r, rand: own } of glints) {
      const [roll, shade] = [own(), own()];
      if (r < 2.4 || roll > sparkle) continue;
      drawGlint(ctx, lerpColor(pick(tones, shade).mid, bg, 0.25), (x - width / 2) / unit, (y - height / 2) / unit, (r / unit) * mix(0.6, 1, sparkle));
    }

    // ── Necklaces, the upper rows in front
    for (let j = lastJ; j >= firstJ; j--) {
      for (let i = firstI; i <= lastI; i++) {
        const own = places(3, i, j);
        const [left, right] = [hook(i, j), hook(i + 1, j)];
        const metal = own() < 0.72 ? gold : silver;
        const deepest = mix(0.42, 0.54, own());
        const count = strands > 2 && own() < 0.3 ? strands - 1 : strands;
        const order = STRANDS.map((strand, k) => ({ strand, k, key: own() })).sort((p, q) => p.key - q.key);
        const from = Math.floor(own() * jewels.length);
        const [charmRoll, ...glintRolls] = Array.from({ length: 13 }, own);
        for (let k = 0; k < count; k++) {
          const share = k / (count - 1);
          const depth = mix(0.15, deepest, share ** 0.92);
          const inset = mix(0.05, 0.004, share);
          const make: Make = {
            a: jewels[(from + k * 2) % jewels.length],
            b: jewels[(from + k * 2 + 1 + (k % 2)) % jewels.length],
            pearl: pearlTones[k % pearlTones.length],
            metal: k === 1 && metal === gold ? silver : metal,
            size: gemSize * (order[k].k === 2 ? 0.9 : 1),
            hang: catenary([left[0] + inset, left[1]], [right[0] - inset, right[1]], depth),
          };
          order[k].strand(job, make);
          if (k < count - 1) continue;
          // Pendant at the low point
          const low = make.hang.at(0);
          const size = 0.215 * mix(1, gemSize, 0.7);
          ctx.save();
          ctx.translate(low.x, low.y + HEFT[order[k].k] * make.size + 0.014);
          ctx.scale(size, size);
          const near: Jeweller = { ...job, px: unit * size };
          stroke(ctx, bg, 0.13, () => ctx.arc(0, 0.0, 0.09, 0, TAU));
          stroke(ctx, metal.deep, 0.07, () => ctx.arc(0, 0.0, 0.09, 0, TAU));
          stroke(ctx, metal.mid, 0.045, () => ctx.arc(0, 0.0, 0.09, 0, TAU));
          PENDANTS[Math.floor(charmRoll * PENDANTS.length)](near, {
            a: jewels[(from + 3) % jewels.length], b: jewels[(from + 5) % jewels.length], pearl: pearlTones[0], metal,
          });
          ctx.restore();
          // Light catches a few stones
          for (let g = 0; g < 4; g++) {
            if (glintRolls[g] > sparkle) continue;
            const spot = make.hang.at((glintRolls[g + 4] - 0.5) * make.hang.length * 0.8);
            const r = mix(0.03, 0.058, glintRolls[g + 8]) * mix(0.6, 1.15, sparkle);
            drawGlint(ctx, night ? glow : pale, spot.x, spot.y, r);
          }
        }
        ctx.save();
        ctx.translate(...(left as [number, number]));
        // Rosette on the hook
        const size = 0.062;
        ctx.scale(size, size);
        const near: Jeweller = { ...job, px: unit * size };
        disc(ctx, bg, 0, 0, 1.22);
        disc(ctx, metal.deep, 0, 0, 1.08);
        for (let p = 0; p < 8; p++) drawPearl(near, metal, Math.cos((p / 8) * TAU) * 0.76, Math.sin((p / 8) * TAU) * 0.76, 0.3);
        drawStone(near, ROUND, jewels[from], 0, 0, 0.5, 0.3, metal);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
