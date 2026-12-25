import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'coralSize', label: 'Coral Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ruffles', label: 'Ruffles (calm to curly)', min: 0.25, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'reefLife', label: 'Reef Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** Width of one stitch, as a share of the canvas's short side, and its smallest size in pixels. */
const STITCH = 0.0178;
const MIN_STITCH = 7.5;
/** The reef is seen a little from above. */
const PITCH = 0.52;
const [PITCH_COS, PITCH_SIN] = [Math.cos(PITCH), Math.sin(PITCH)];
type Ctx = CanvasRenderingContext2D;
/** Right, up, towards the viewer */
type Vec = readonly [number, number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const mod = (value: number, by: number) => ((value % by) + by) % by;
const lightness = (color: string) => contrastRatio(color, '#000000');

// ── Crochet: a surface made of single stitches ──────────────────────────────

interface Yarn {
  /** From deep shade to light */
  tones: string[];
}

interface Stitch {
  /** Corners on the picture: start of the row left and right, end of the row right and left */
  corners: number[];
  depth: number;
  color: string;
  gap: string;
}

const LIGHT: Vec = [-0.42, 0.78, 0.46];
const TONES = 9;

class Crochet {
  readonly stitches: Stitch[] = [];
  constructor(
    /** Stitch width in the units of the piece */
    readonly gauge: number,
  ) {}

  /** How many stitches fit on a length. */
  count(length: number, least: number) {
    return Math.max(least, Math.round(length / this.gauge));
  }

  /**
   * Work `rows` rows. `solid` rows close a body, so their far side is never seen. A row may have more stitches than the one before it, as in
   * real crochet, where added stitches make the edge curl.
   */
  work(
    rows: number,
    stitchesIn: (row: number) => number,
    at: (u: number, a: number) => Vec,
    yarnAt: (row: number, stitch: number, stitches: number) => Yarn | undefined,
    { shade = () => 0, solid = () => false }: { shade?: (u: number, a: number) => number; solid?: (row: number) => boolean } = {},
  ) {
    for (let row = 0; row < rows; row++) {
      const stitches = stitchesIn(row);
      const closed = solid(row);
      let [left, leftEnd] = [at(row / rows, 0), at((row + 1) / rows, 0)];
      for (let i = 0; i < stitches; i++) {
        const a = (i + 1) / stitches;
        const [right, rightEnd] = [at(row / rows, a), at((row + 1) / rows, a)];
        const yarn = yarnAt(row, i, stitches);
        if (yarn) this.put(left, right, rightEnd, leftEnd, yarn, shade((row + 0.5) / rows, (i + 0.5) / stitches), closed);
        [left, leftEnd] = [right, rightEnd];
      }
    }
  }

  /** A round tube along bent points, closed at its tip. */
  tube(axis: readonly Vec[], radius: (u: number) => number, yarnAt: (row: number, stitch: number, stitches: number) => Yarn) {
    let length = 0;
    for (let i = 1; i < axis.length; i++) length += Math.hypot(axis[i][0] - axis[i - 1][0], axis[i][1] - axis[i - 1][1], axis[i][2] - axis[i - 1][2]);
    const last = axis.length - 1;
    const spine = (u: number): Vec => {
      const s = Math.min(last - 1e-6, u * last);
      const i = Math.floor(s);
      return [0, 1, 2].map((k) => mix(axis[i][k], axis[i + 1][k], s - i)) as unknown as Vec;
    };
    const thick = Math.max(radius(0.2), radius(0.5));
    this.work(
      this.count(length + thick, 3),
      () => this.count(TAU * thick, 6),
      (u, a) => {
        const center = spine(u);
        const [from, to] = [spine(Math.max(0, u - 0.05)), spine(Math.min(1, u + 0.05))];
        const [tx, ty] = [to[0] - from[0], to[1] - from[1]];
        const size = Math.hypot(tx, ty) || 1;
        const [r, angle] = [radius(u), a * TAU];
        const side = Math.cos(angle) * r;
        return [center[0] + (ty / size) * side, center[1] - (tx / size) * side, center[2] + Math.sin(angle) * r];
      },
      yarnAt,
      { solid: () => true },
    );
  }

  private put(p: Vec, q: Vec, r: Vec, s: Vec, yarn: Yarn, extra: number, closed: boolean) {
    const e1 = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    const e2 = [s[0] - q[0], s[1] - q[1], s[2] - q[2]];
    let [nx, ny, nz] = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const size = Math.hypot(nx, ny, nz);
    if (size < 1e-9) return;
    const back = ny * PITCH_SIN + nz * PITCH_COS < 0 ? -1 : 1;
    // All closed pieces are worked upwards and in one direction, so their far side is known.
    if (closed && back > 0) return;
    [nx, ny, nz] = [(nx / size) * back, (ny / size) * back, (nz / size) * back];
    const lit = nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2];
    const tone = Math.round(clamp01(0.4 + 0.52 * lit + extra) * (TONES - 1));
    const flat = (v: Vec): [number, number] => [v[0], v[2] * PITCH_SIN - v[1] * PITCH_COS];
    const near = (v: Vec) => v[2] * PITCH_COS + v[1] * PITCH_SIN;
    this.stitches.push({
      corners: [...flat(p), ...flat(q), ...flat(r), ...flat(s)],
      depth: near(p) + near(q) + near(r) + near(s),
      color: yarn.tones[tone],
      gap: yarn.tones[Math.max(0, tone - 3)],
    });
  }

  /** Every stitch is a V of two strands over the darker hole behind it. */
  paint(ctx: Ctx, pixel: number) {
    this.stitches.sort((a, b) => a.depth - b.depth);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const { corners: [ax, ay, bx, by, cx, cy, dx, dy], color, gap } of this.stitches) {
      // A little larger than the stitch, so that no seam shows between neighbours.
      const [ox, oy] = [(ax + bx + cx + dx) / 4, (ay + by + cy + dy) / 4];
      const grow = 1.12;
      const wide = Math.hypot(bx - ax, by - ay) * 0.25 + Math.hypot(cx - dx, cy - dy) * 0.25;
      const tiny = wide * pixel < 0.8;
      ctx.fillStyle = tiny ? color : gap;
      ctx.beginPath();
      ctx.moveTo(mix(ox, ax, grow), mix(oy, ay, grow));
      ctx.lineTo(mix(ox, bx, grow), mix(oy, by, grow));
      ctx.lineTo(mix(ox, cx, grow), mix(oy, cy, grow));
      ctx.lineTo(mix(ox, dx, grow), mix(oy, dy, grow));
      ctx.fill();
      if (tiny) continue;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(wide * 0.94, 1.1 / pixel);
      const [mx, my] = [(ax + bx) / 2, (ay + by) / 2];
      ctx.beginPath();
      ctx.moveTo(mix(dx, cx, 0.24), mix(dy, cy, 0.24));
      ctx.lineTo(mix(mx, ax, 0.12), mix(my, ay, 0.12));
      ctx.moveTo(mix(dx, cx, 0.76), mix(dy, cy, 0.76));
      ctx.lineTo(mix(mx, bx, 0.12), mix(my, by, 0.12));
      ctx.stroke();
    }
  }

  /** Loose fibres that stand off the wool. */
  fuzz(ctx: Ctx, random: Rand, pixel: number) {
    const { stitches, gauge } = this;
    ctx.lineWidth = Math.max(gauge * 0.07, 0.6 / pixel);
    ctx.lineCap = 'round';
    for (let i = 0; i < stitches.length; i++) {
      const [roll, turn, bend] = [random(), random() * TAU, random() - 0.5];
      if (roll > 0.16) continue;
      const { corners: [ax, ay, , , cx, cy], color } = stitches[i];
      const [x, y] = [(ax + cx) / 2, (ay + cy) / 2];
      const long = gauge * (0.8 + roll * 5);
      ctx.strokeStyle = withAlpha(color, 0.55);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + Math.cos(turn) * long * 0.6, y + Math.sin(turn) * long * 0.6, x + Math.cos(turn + bend) * long, y + Math.sin(turn + bend) * long);
      ctx.stroke();
    }
  }
}

// ── Corals. Each stands at (0, 0, 0) and fits a height of about 1. ──────────

interface Wool {
  main: Yarn;
  trim: Yarn;
  deep: Yarn;
  ruffle: number;
}

type Coral = (work: Crochet, wool: Wool, random: Rand) => void;

/** A sheet that starts as a small ring and gets more stitches in every row, until its edge has to fold. */
const bloom: Coral = (work, { main, trim, deep, ruffle }, random) => {
  const [lobes, turn, turn2] = [6 + Math.floor(random() * 3), random() * TAU, random() * TAU];
  const reach = 0.5;
  const rows = work.count(reach * 1.25, 5);
  const wave = 0.04 + 0.12 * ruffle;
  const fold = (u: number, a: number) => Math.sin(a * TAU * lobes + turn) + 0.45 * u * Math.sin(a * TAU * lobes * 2 + turn2);
  work.work(
    rows,
    (row) => work.count(TAU * reach * ((row + 1) / rows) * (0.62 + 0.75 * ruffle * (row / rows)), 6),
    (u, a) => {
      const swing = fold(u, a);
      // The folds grow wide at their crests and narrow where they turn over.
      const angle = a * TAU - ((0.75 * ruffle) / lobes) * u * u * Math.sin(2 * (a * TAU * lobes + turn));
      const r = reach * (0.08 + 0.92 * u) * (1 + 0.1 * u * swing);
      return [Math.cos(angle) * r, 0.06 + 0.42 * u ** 0.8 + wave * u * u * swing, Math.sin(angle) * r * 0.9];
    },
    (row) => (row >= rows - 1 ? trim : row < rows * 0.22 ? deep : main),
    { shade: (u, a) => 0.2 * u * fold(u, a) * 0.7 - 0.34 * (1 - u) },
  );
};

/** Several open tubes with a turned-over lip. */
const tubes: Coral = (work, { main, trim, deep, ruffle }, random) => {
  const places = [[-0.27, 0.62, -0.1], [0.02, 0.92, -0.14], [0.29, 0.7, -0.06], [-0.11, 0.42, 0.14], [0.17, 0.34, 0.17]] as const;
  for (const [x, tall, z] of places) {
    const [h, r, lean, turn] = [tall * (0.85 + random() * 0.3), 0.105 + random() * 0.035, (random() - 0.5) * 0.16, random() * TAU];
    const rows = work.count(h, 5);
    const stitches = work.count(TAU * r, 9);
    const lip = Math.max(2, Math.round(rows * 0.16));
    work.work(
      rows + lip,
      () => stitches,
      (u, a) => {
        const row = u * (rows + lip);
        const angle = a * TAU;
        const inside = Math.max(0, row - rows) / lip;
        const t = Math.min(1, row / rows);
        const flare = 1 + 0.36 * t ** 5 + 0.07 * Math.sin(t * 13) + 0.1 * ruffle * t ** 6 * Math.sin(angle * 6 + turn);
        const radius = r * (0.92 + 0.12 * t) * flare * (1 - 0.42 * inside);
        return [x + lean * t * t + Math.cos(angle) * radius, h * t - 0.16 * h * inside, z + Math.sin(angle) * radius];
      },
      (row) => (row >= rows ? deep : row >= rows - 2 ? trim : main),
      { shade: (u) => (u > rows / (rows + lip) ? -0.5 : (u - 0.6) * 0.28), solid: (row) => row < rows - 2 },
    );
    const mouth = r * 1.2 * 0.58;
    work.work(2, () => 8, (u, a) => [x + lean + Math.cos(a * TAU) * mouth * (1 - u), h * 0.84, z + Math.sin(a * TAU) * mouth * (1 - u)], () => deep, { shade: () => -0.8 });
  }
};

/** A dome covered by one winding ridge. */
const brain: Coral = (work, { main, trim, deep }, random) => {
  const [a1, a2, turn] = [random() * TAU, random() * TAU, random() * Math.PI];
  const [rx, ry] = [0.52, 0.6];
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  /** 1 on top of a ridge, -1 at the bottom of a furrow */
  const ridge = (u: number, a: number) => {
    const [px, pz] = [Math.cos(a * TAU) * u, Math.sin(a * TAU) * u];
    const [x, z] = [px * cos - pz * sin, px * sin + pz * cos];
    return Math.sin(12.5 * x + 1.9 * Math.sin(5.2 * z + a1) + 0.9 * Math.sin(9 * z + a2));
  };
  const rows = work.count(rx * 1.5, 6);
  const down = (u: number) => (1 - u) * Math.PI * 0.5;
  work.work(
    rows,
    (row) => work.count(TAU * rx * Math.sin(down(row / rows)), 6),
    (u, a) => {
      const swell = 1 + 0.045 * ridge(Math.sin(down(u)), a);
      return [Math.cos(a * TAU) * Math.sin(down(u)) * rx * swell, Math.cos(down(u)) * ry * swell, Math.sin(a * TAU) * Math.sin(down(u)) * rx * 0.86 * swell];
    },
    (row, i, n) => {
      const g = ridge(Math.sin(down((row + 0.5) / rows)), (i + 0.5) / n);
      return g > -0.35 ? main : g > -0.75 ? trim : deep;
    },
    { solid: () => true },
  );
};

/** An openwork fan on a short stem. Holes in the net grow towards a scalloped edge. */
const fan: Coral = (work, { main, trim, ruffle }, random) => {
  const [turn, bend] = [random() * TAU, (random() - 0.5) * 0.3];
  const rows = work.count(0.86, 7);
  const span = 2.35;
  work.work(
    rows,
    (row) => work.count(span * 0.94 * (0.12 + (0.88 * (row + 1)) / rows), 3),
    (u, a) => {
      const angle = (a - 0.5) * span + bend * u;
      const r = 0.1 + 0.86 * u * (1 + 0.05 * u * Math.sin(a * 34));
      const wave = (0.03 + 0.1 * ruffle) * u * u * Math.sin(a * TAU * 3.5 + turn);
      return [Math.sin(angle) * r * 0.8, 0.02 + Math.cos(angle) * r * 0.98, wave];
    },
    (row, i, n) => {
      if (row >= rows - 1) return trim;
      const rib = Math.round((i / n) * 9) !== Math.round(((i + 1) / n) * 9);
      return row < 3 || rib || row % 3 === 0 ? main : undefined;
    },
  );
  work.tube([[0, -0.04, 0.02], [0, 0.16, 0.02]], () => 0.055, () => main);
};

/** Forked fingers with round tips in another colour. */
const fingers: Coral = (work, { main, trim }, random) => {
  const grow = (x: number, y: number, z: number, angle: number, long: number, thick: number, level: number) => {
    const bend = (random() - 0.5) * 0.5;
    const [ex, ey] = [x + Math.sin(angle + bend) * long, y + Math.cos(angle + bend) * long];
    const ez = z + (random() - 0.5) * 0.12;
    const tip = level === 0;
    const axis: Vec[] = [[x, y, z], [x + Math.sin(angle) * long * 0.5, y + Math.cos(angle) * long * 0.5, (z + ez) / 2], [ex, ey, ez]];
    work.tube(axis, (u) => thick * (tip ? 1.02 - 0.16 * u + 0.22 * Math.max(0, u - 0.6) : 1 - 0.2 * u) * Math.sqrt(tip ? clamp01((1 - u) * 7) : 1), (row, _i, n) => (tip && row * (TAU * thick) / n > long * 0.62 ? trim : main));
    if (tip) return;
    const split = 0.34 + random() * 0.18;
    grow(ex, ey, ez, angle + bend * 0.5 - split, long * 0.78, thick * 0.84, level - 1);
    grow(ex, ey, ez, angle + bend * 0.5 + split, long * 0.72, thick * 0.84, level - 1);
  };
  grow(-0.1, 0, -0.04, -0.42, 0.33, 0.082, 2);
  grow(0.12, 0, 0.02, 0.4, 0.31, 0.08, 2);
};

/** Plates on a stem, one above the other, with a curled rim. */
const plates: Coral = (work, { main, trim, deep, ruffle }, random) => {
  work.tube([[0, 0, 0], [0.03, 0.4, 0], [0, 0.76, 0]], (u) => 0.1 - 0.03 * u, () => deep);
  for (const [height, size, side] of [[0.24, 0.52, -0.05], [0.5, 0.41, 0.07], [0.74, 0.29, -0.02]] as const) {
    const [turn, lobes] = [random() * TAU, 5 + Math.floor(random() * 3)];
    const rows = work.count(size, 4);
    work.work(
      rows,
      (row) => work.count((TAU * size * (row + 1)) / rows, 6),
      (u, a) => {
        const wave = Math.sin(a * TAU * lobes + turn);
        const r = size * u * (1 + 0.05 * wave);
        return [side + Math.cos(a * TAU) * r, height + 0.04 - 0.05 * u * u + (0.02 + 0.06 * ruffle) * u ** 3 * wave, Math.sin(a * TAU) * r * 0.86];
      },
      (row) => (row >= rows - 1 ? trim : row % 4 === 3 ? deep : main),
      { shade: (u) => (u - 0.75) * 0.3 },
    );
  }
};

/** A cushion with a crown of curled feelers. */
const anemone: Coral = (work, { main, trim, deep }, random) => {
  const rows = work.count(0.42, 4);
  work.work(
    rows,
    () => work.count(TAU * 0.27, 10),
    (u, a) => {
      const r = 0.25 + 0.05 * Math.sin(u * 2.6);
      return [Math.cos(a * TAU) * r, 0.36 * u, Math.sin(a * TAU) * r * 0.9];
    },
    (row) => (row % 3 === 1 ? deep : main),
    { solid: () => true },
  );
  const full = work.gauge < 0.09 ? 1 : 0.6;
  for (const [ring, most, out] of [[0, 9, 1], [1, 8, 0.72], [2, 5, 0.36]] as const) {
    const count = Math.round(most * full);
    for (let i = 0; i < count; i++) {
      const angle = ((i + ring * 0.5 + (random() - 0.5) * 0.4) / count) * TAU;
      const [dx, dz, up] = [Math.cos(angle), Math.sin(angle), 0.26 + 0.16 * ring + random() * 0.12];
      const curl = 0.2 + random() * 0.14;
      const axis = Array.from({ length: 7 }, (_, k): Vec => {
        const t = k / 6;
        const reach = 0.16 * out + (0.34 * out + 0.03) * Math.sin(t * 2.1);
        return [dx * reach, 0.34 + up * Math.sin(t * 2.5) + (t > 0.7 ? (t - 0.7) * curl : 0), dz * reach * 0.86];
      });
      work.tube(axis, (u) => 0.047 * (1 - 0.25 * u) * Math.sqrt(clamp01((1 - u) * 9)), (row, _i, n) => ((row * TAU * 0.045) / n > 0.34 ? trim : main));
    }
  }
};

/** A ball full of raised bobbles. */
const bobbles: Coral = (work, { main, trim, deep }, random) => {
  const [r, turn] = [0.42, random()];
  const rows = work.count(r * 2.4, 7);
  const dots = Array.from({ length: 34 }, (_, i): Vec => {
    const y = 1 - (i + 0.5) * (1.7 / 34);
    const angle = (i + turn) * 2.39996;
    const flat = Math.sqrt(1 - y * y);
    return [Math.cos(angle) * flat, y, Math.sin(angle) * flat];
  });
  const ball = (u: number, a: number): Vec => {
    const down = mix(2.5, 0.02, u);
    return [Math.cos(a * TAU) * Math.sin(down), Math.cos(down), Math.sin(a * TAU) * Math.sin(down)];
  };
  const bump = ([x, y, z]: Vec) => {
    let best = -1;
    for (const [dx, dy, dz] of dots) best = Math.max(best, x * dx + y * dy + z * dz);
    return clamp01((best - 0.955) / 0.035);
  };
  work.work(
    rows,
    (row) => work.count(TAU * r * Math.sin(mix(2.5, 0.02, (row + 0.5) / rows)), 6),
    (u, a) => {
      const p = ball(u, a);
      const size = r * (1 + 0.13 * Math.sqrt(bump(p)));
      return [p[0] * size, 0.34 + p[1] * size, p[2] * size];
    },
    (row, i, n) => {
      const b = bump(ball((row + 0.5) / rows, (i + 0.5) / n));
      return b > 0.5 ? trim : b > 0.08 ? deep : main;
    },
    { solid: () => true },
  );
};

const CORALS: readonly Coral[] = [bloom, tubes, brain, fan, fingers, plates, anemone, bobbles];
/** Corals that are low enough to stand in front of others */
const LOW: readonly Coral[] = [brain, bloom, anemone, bobbles];

// ── Things that live or lie on the reef ─────────────────────────────────────

function knittedFish(work: Crochet, { main, trim, deep, ruffle }: Wool, random: Rand) {
  const [long, turn, stripe] = [0.86, random() * TAU, 3 + Math.floor(random() * 2)];
  const girth = (u: number) => 0.29 * Math.sin(Math.PI * Math.min(1, u * 0.94 + 0.02) ** 0.82) ** 0.75 + 0.012;
  const rows = work.count(long, 9);
  work.work(
    rows,
    (row) => work.count(TAU * girth((row + 0.7) / rows) * 0.8, 6),
    (u, a) => [long * (0.5 - u), Math.cos(a * TAU) * girth(u), Math.sin(a * TAU) * girth(u) * 0.6],
    (row) => (row < rows * 0.2 ? main : Math.floor(row / stripe) % 2 ? trim : main),
    { solid: () => true },
  );
  const fin = (x: number, y: number, dx: number, dy: number, wide: number, tall: number) => {
    const size = Math.hypot(dx, dy);
    const [ux, uy] = [dx / size, dy / size];
    const finRows = work.count(tall, 3);
    work.work(
      finRows,
      (row) => work.count(wide * (0.6 + row / finRows), 3),
      (u, a) => {
        const spread = (a - 0.5) * wide * (0.45 + 1.05 * u);
        return [x + ux * tall * u - uy * spread, y + uy * tall * u + ux * spread, 0.02 + (0.03 + 0.05 * ruffle) * u * Math.sin(a * TAU * 2 + turn)];
      },
      (row) => (row === finRows - 1 ? trim : deep),
    );
  };
  fin(-0.36, 0, -1, 0, 0.36, 0.3);
  fin(0.02, 0.24, -0.5, 1, 0.3, 0.17);
  fin(0.0, -0.22, -0.7, -1, 0.2, 0.13);
}

function starfish(work: Crochet, { main, trim }: Wool, random: Rand) {
  const turn = random() * TAU;
  const rows = work.count(0.5, 5);
  work.work(
    rows,
    (row) => work.count(TAU * 0.42 * ((row + 1) / rows), 10),
    (u, a) => {
      const r = 0.52 * u * (0.36 + 0.64 * ((1 + Math.cos(a * TAU * 5)) / 2) ** 1.25);
      return [Math.cos(a * TAU + turn) * r, Math.sin(a * TAU + turn) * r, 0.13 * (1 - u * u)];
    },
    (row, i, n) => (Math.cos((i / n) * TAU * 5) > 0.8 && row % 2 === 1 ? trim : main),
  );
}

function yarnBall(ctx: Ctx, color: string, ink: string, pale: string, pixel: number, random: Rand) {
  const r = 0.34;
  const trace = () => {
    ctx.beginPath();
    ctx.arc(0, -r, r, 0, TAU);
  };
  const tail = () => {
    ctx.beginPath();
    ctx.moveTo(r * 0.5, -r * 0.16);
    ctx.bezierCurveTo(r * 1.6, r * 0.5, r * 1.9, -r * 0.6, r * 2.5, -r * 0.1);
    ctx.bezierCurveTo(r * 2.9, r * 0.25, r * 2.5, r * 0.6, r * 2.1, r * 0.35);
  };
  ctx.lineCap = 'round';
  for (const [tone, width] of [[lerpColor(color, ink, 0.45), 0.05], [color, 0.032]] as const) {
    ctx.strokeStyle = tone;
    ctx.lineWidth = Math.max(width, 1.4 / pixel);
    tail();
    ctx.stroke();
  }
  trace();
  ctx.fillStyle = lerpColor(color, ink, 0.42);
  ctx.fill();
  ctx.save();
  trace();
  ctx.clip();
  const strand = Math.max(0.04, 2.6 / pixel);
  const turn = random() * TAU;
  // Winding on winding: each one is a lens of strands that crosses the one below.
  for (const [angle, shift, wide] of [[0, 0, 1.1], [1.1, -0.3, 0.62], [2.3, 0.34, 0.5], [3.5, 0.1, 0.4]]) {
    ctx.save();
    ctx.translate(0, -r);
    ctx.rotate(turn + angle);
    ctx.beginPath();
    ctx.ellipse(0, shift * r, r * 1.08, wide * r, 0, 0, TAU);
    ctx.fillStyle = lerpColor(color, ink, 0.42);
    ctx.fill();
    ctx.clip();
    const lines = Math.ceil((wide * r) / strand) + 1;
    ctx.strokeStyle = lerpColor(color, pale, wide > 1 ? 0 : 0.1);
    ctx.lineWidth = strand * 0.74;
    ctx.beginPath();
    for (let i = -lines; i <= lines; i++) {
      const y = shift * r + i * strand;
      ctx.moveTo(-r * 1.1, shift * r + i * strand * 0.25);
      ctx.quadraticCurveTo(0, y * 1.7 - shift * r * 0.7, r * 1.1, shift * r + i * strand * 0.25);
    }
    ctx.stroke();
    ctx.restore();
  }
  ctx.fillStyle = withAlpha(ink, 0.2);
  ctx.beginPath();
  ctx.rect(-r * 1.2, -r * 2.2, r * 2.4, r * 2.4);
  ctx.arc(-r * 0.2, -r * 1.22, r * 1.02, 0, TAU, true);
  ctx.fill();
  ctx.restore();
}

function crochetHook(ctx: Ctx, metal: string, grip: string, ink: string, pale: string) {
  const line = (color: string, width: number, from: number, to: number, shift = 0) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(from, shift);
    ctx.lineTo(to, shift);
    ctx.stroke();
  };
  line(lerpColor(metal, ink, 0.55), 0.062, -0.1, 0.4);
  line(metal, 0.042, -0.1, 0.4);
  ctx.fillStyle = metal;
  ctx.strokeStyle = lerpColor(metal, ink, 0.55);
  ctx.lineWidth = 0.02;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(0.38, 0.021);
  ctx.lineTo(0.47, 0.03);
  ctx.quadraticCurveTo(0.56, 0.02, 0.55, -0.02);
  ctx.quadraticCurveTo(0.53, -0.055, 0.45, -0.05);
  ctx.lineTo(0.48, -0.018);
  ctx.lineTo(0.38, -0.015);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
  line(lerpColor(grip, ink, 0.5), 0.112, -0.46, -0.1);
  line(grip, 0.088, -0.46, -0.1);
  line(lerpColor(grip, pale, 0.5), 0.018, -0.44, -0.14, -0.022);
}

/** A plain knitted ground: rows of small Vs. */
function drawSeabed(ctx: Ctx, water: string, dark: string, light: string, w: number, h: number, size: number) {
  ctx.fillStyle = water;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  const [cols, rows] = [Math.ceil(w / 2 / size) + 1, Math.ceil(h / 2 / (size * 0.72)) + 1];
  ctx.lineCap = 'round';
  for (const [tone, width, shift] of [[dark, 0.4, 0], [light, 0.17, -0.06]] as const) {
    ctx.strokeStyle = tone;
    ctx.lineWidth = size * width;
    ctx.beginPath();
    for (let row = -rows; row <= rows; row++) {
      const y = row * size * 0.72 + shift * size;
      for (let col = -cols; col <= cols; col++) {
        const x = col * size;
        ctx.moveTo(x - size * 0.3, y - size * 0.3);
        ctx.lineTo(x - size * 0.06, y + size * 0.24);
        ctx.moveTo(x + size * 0.3, y - size * 0.3);
        ctx.lineTo(x + size * 0.06, y + size * 0.24);
      }
    }
    ctx.stroke();
  }
}

// scheme-mode: semantic — bg tinted water, one wool colour and one trim per coral, palest and darkest colours for light and shade
export const crochetCoralReef: PatternGenerator = {
  name: 'crochet-coral-reef',
  displayName: 'Crochet Coral Reef',
  description:
    'A coral reef in wool: ruffled blooms, tubes, brain corals, lace fans and curly anemones, stitch by stitch, with knitted fish, starfish, balls of yarn and crochet hooks. Crochet, knitting, craft, underwater, hyperbolic.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const coralSize = getParam(options, paramDefs, 'coralSize');
    const ruffles = getParam(options, paramDefs, 'ruffles');
    const reefLife = getParam(options, paramDefs, 'reefLife');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const whole = forkRand(rand);
    const unit = Math.min(width, height) / granularity;
    const stitch = Math.max(STITCH, MIN_STITCH / unit);

    // ── Wool
    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const cool = nearestHue(fgColors, 200);
    const single = new Set(fgColors).size === 1;
    const water = lerpColor(bg, cool, night ? 0.2 : single ? 0.14 : 0.3);
    const clear = fgColors.filter((color) => contrastRatio(color, water) >= 1.2);
    const wools = single ? [0, 0.34, 0.6].map((by) => lerpColor(fgColors[0], night ? ink : pale, by)) : clear.length > 1 ? withoutColor(clear, night ? bg : ink) : clear.length > 0 ? clear : [...fgColors];
    const yarns = new Map<string, Yarn>();
    const yarnOf = (color: string): Yarn => {
      let yarn = yarns.get(color);
      if (!yarn) {
        yarn = {
          tones: Array.from({ length: TONES }, (_, i) => {
            const t = i / (TONES - 1);
            return t < 0.6 ? lerpColor(color, ink, (0.6 - t) * 1.02) : lerpColor(color, pale, (t - 0.6) * 0.85);
          }),
        };
        yarns.set(color, yarn);
      }
      return yarn;
    };
    const woolOf = (color: string, roll: number): Wool => {
      const other = contrastingColor(color, [pick(withoutColor(wools, color), roll), lerpColor(color, pale, 0.75), lerpColor(color, ink, 0.5)], 1.35);
      return { main: yarnOf(color), trim: yarnOf(other), deep: yarnOf(lerpColor(color, ink, 0.34)), ruffle: ruffles };
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    drawSeabed(ctx, water, lerpColor(water, ink, night ? 0.3 : 0.1), lerpColor(water, pale, night ? 0.05 : 0.25), width / unit, height / unit, Math.max(0.045, 12 / unit));

    // ── The reef: staggered rows from back to front
    const visible = pictureTest({ width, height }, { unit });
    const [stepX, stepY] = [0.42, 0.26];
    const cols = Math.ceil(width / unit / 2 / stepX) + 2;
    const rows = Math.ceil(height / unit / 2 / stepY) + 3;
    const shift = Math.floor(whole() * 1000);
    const shade = withAlpha(ink, night ? 0.45 : 0.15);
    const metal = lerpColor(cool, pale, 0.6);

    /** Draw one stitched piece with its foot at (x, y). */
    const stitched = (x: number, y: number, size: number, turn: number, mirror: boolean, random: Rand, make: (work: Crochet) => void) => {
      const work = new Crochet(stitch / size);
      make(work);
      ctx.save();
      ctx.translate(x, y);
      if (turn) ctx.rotate(turn);
      ctx.scale(mirror ? -size : size, size);
      if (stitch * unit > MIN_STITCH) work.fuzz(ctx, random, unit * size);
      work.paint(ctx, unit * size);
      ctx.restore();
    };
    const pool = (x: number, y: number, rx: number, ry: number) => {
      ctx.fillStyle = shade;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
      ctx.fill();
    };

    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const random = place(0, col, row);
        const [dx, dy, sizeRoll, kindRoll, trimRoll, flip, turn, lifeRoll] = Array.from({ length: 8 }, random);
        const x = (col + mod(row, 2) * 0.5 + (dx - 0.5) * 0.3) * stepX;
        const y = (row + (dy - 0.5) * 0.35) * stepY + 0.12;
        const at = mod(col * 3 + row * 5 + shift, 97);
        if (!visible(x, y - 0.2, 0.42 * coralSize)) continue;
        const color = wools[mod(col + row * 2 + shift, wools.length)];
        const wool = woolOf(color, trimRoll);
        if (mod(col * 2 + row * 3 + shift, 7) === 0) {
          // A clearing between the corals
          const thing = lifeRoll;
          if (kindRoll > 0.25 + 0.75 * reefLife) continue;
          if (thing < 0.4) {
            pool(x, y + 0.03, 0.15, 0.13);
            stitched(x, y - 0.03, 0.3, 0, false, random, (work) => starfish(work, wool, random));
          } else {
            pool(x + 0.02, y + 0.01, 0.13, 0.045);
            ctx.save();
            ctx.translate(x, y);
            ctx.scale(flip < 0.5 ? -0.36 : 0.36, 0.36);
            yarnBall(ctx, color, ink, pale, unit * 0.36, random);
            ctx.restore();
            if (thing > 0.62) {
              ctx.save();
              ctx.translate(x + (flip - 0.5) * 0.12, y + 0.02);
              ctx.rotate((turn - 0.5) * 1.1 + (flip < 0.5 ? Math.PI : 0));
              ctx.scale(0.4, 0.4);
              crochetHook(ctx, metal, wools[mod(col + row * 2 + shift + 1, wools.length)], ink, pale);
              ctx.restore();
            }
          }
          continue;
        }
        const small = sizeRoll < 0.3;
        const kinds = small ? LOW : CORALS;
        const coral = kinds[mod(at + Math.floor(kindRoll * 2) * 3, kinds.length)];
        const size = (small ? 0.3 : 0.4 + 0.1 * sizeRoll) * coralSize;
        pool(x + size * 0.08, y + size * 0.03, size * 0.44, size * 0.14);
        stitched(x, y, size, (turn - 0.5) * 0.16, flip < 0.5, random, (work) => coral(work, wool, random));
      }
    }

    // ── Knitted fish pass in front
    const [fishX, fishY] = [0.72, 0.5];
    const fishCols = Math.ceil(width / unit / 2 / fishX) + 1;
    const fishRows = Math.ceil(height / unit / 2 / fishY) + 1;
    for (let row = -fishRows; row <= fishRows; row++) {
      for (let col = -fishCols; col <= fishCols; col++) {
        const random = place(1, col, row);
        const [dx, dy, chance, sizeRoll, colorRoll, trimRoll, turn, flip] = Array.from({ length: 8 }, random);
        const x = (col + mod(row, 2) * 0.5 + (dx - 0.5) * 0.5) * fishX;
        const y = (row + (dy - 0.5) * 0.4) * fishY;
        const size = 0.22 + sizeRoll * 0.1;
        if (chance > 0.1 + 0.75 * reefLife || !visible(x, y, size)) continue;
        const color = pick(wools, colorRoll);
        const mirror = flip < 0.5;
        stitched(x, y, size, (turn - 0.5) * 0.5, mirror, random, (work) => knittedFish(work, woolOf(color, trimRoll), random));
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((turn - 0.5) * 0.5);
        ctx.scale(mirror ? -size : size, size);
        for (const [r, tone] of [[0.075, ink], [0.056, pale], [0.03, ink]] as const) {
          ctx.fillStyle = tone;
          ctx.beginPath();
          ctx.arc(0.27, -0.06, r, 0, TAU);
          ctx.fill();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
