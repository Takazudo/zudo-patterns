import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'whaleSize', label: 'Whale Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'songs', label: 'Songs (quiet to far)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'depth', label: 'Depth (shallow to deep)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** A pen for things drawn about their own origin. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.018,
  ) {}
  /** A filled shape with a dark rim of its own colour. */
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2 * Math.max(rim, 0.7 / this.pixel);
    ctx.strokeStyle = lerpColor(color, this.ink, 0.74);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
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
  flat(color: string, trace: (ctx: Ctx) => void) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx);
    this.ctx.fill();
  }
  patch(color: string, points: readonly Dot[]) {
    this.flat(color, (ctx) => through(ctx, points, true));
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.flat(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU));
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim: legs, arms, tails. */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(lerpColor(color, this.ink, 0.74), width + 2 * Math.max(this.rim, 0.7 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

interface Look {
  ink: string;
  pale: string;
  blue: string;
  gold: string;
  rose: string;
  brights: string[];
}

// ── Whales, 2 long, facing right, with the middle of the body at (0, 0) ─────

type Species = 'blue' | 'humpback' | 'sperm' | 'orca' | 'beluga' | 'narwhal';

interface Whale {
  species: Species;
  skin: string;
  belly: string;
  mark: string;
  /** How far the tail is raised */
  lift: number;
  mood: 'singing' | 'open' | 'asleep';
  young: boolean;
}

interface Build {
  back: readonly Dot[];
  chest: readonly Dot[];
  eye: Dot;
  /** Top edge of the pale underside, from the chin to the tail */
  under: readonly Dot[];
}

const BUILDS: Record<Species, Build> = {
  blue: {
    back: [[1, 0.01], [0.9, -0.085], [0.62, -0.13], [0.2, -0.165], [-0.22, -0.15], [-0.6, -0.085], [-0.94, -0.032]],
    chest: [[-0.94, 0.032], [-0.55, 0.075], [-0.15, 0.14], [0.25, 0.21], [0.62, 0.22], [0.9, 0.13]],
    eye: [0.56, 0.015],
    under: [[1.1, 0.035], [0.75, 0.055], [0.5, 0.085], [0.2, 0.1], [-0.2, 0.09], [-0.7, 0.05]],
  },
  humpback: {
    back: [[1, 0.0], [0.9, -0.1], [0.62, -0.18], [0.24, -0.25], [-0.16, -0.22], [-0.3, -0.21], [-0.62, -0.1], [-0.94, -0.036]],
    chest: [[-0.94, 0.036], [-0.55, 0.1], [-0.15, 0.22], [0.25, 0.32], [0.62, 0.3], [0.9, 0.17]],
    eye: [0.52, 0.01],
    under: [[1.1, 0.04], [0.75, 0.07], [0.48, 0.12], [0.2, 0.16], [-0.2, 0.13], [-0.7, 0.05]],
  },
  sperm: {
    back: [[1, 0.0], [1.005, -0.16], [0.93, -0.25], [0.6, -0.27], [0.2, -0.25], [-0.2, -0.2], [-0.5, -0.12], [-0.94, -0.036]],
    chest: [[-0.94, 0.036], [-0.5, 0.11], [-0.1, 0.2], [0.25, 0.22], [0.5, 0.17], [0.68, 0.13], [0.95, 0.1]],
    eye: [0.42, 0.04],
    under: [[1.1, 0.1], [0.7, 0.12], [0.4, 0.15], [0.1, 0.17], [-0.4, 0.09]],
  },
  orca: {
    back: [[1, 0.02], [0.9, -0.12], [0.6, -0.23], [0.2, -0.28], [-0.2, -0.24], [-0.6, -0.11], [-0.94, -0.036]],
    chest: [[-0.94, 0.036], [-0.55, 0.1], [-0.15, 0.22], [0.25, 0.28], [0.62, 0.24], [0.9, 0.13]],
    eye: [0.66, -0.035],
    under: [[1.1, 0.05], [0.8, 0.08], [0.5, 0.12], [0.15, 0.17], [-0.15, 0.12], [-0.42, -0.02], [-0.5, 0.04], [-0.75, 0.05]],
  },
  beluga: {
    back: [[1, 0.06], [1, -0.1], [0.87, -0.23], [0.68, -0.22], [0.5, -0.22], [0.1, -0.28], [-0.25, -0.23], [-0.62, -0.11], [-0.94, -0.04]],
    chest: [[-0.94, 0.04], [-0.55, 0.12], [-0.15, 0.25], [0.25, 0.31], [0.62, 0.25], [0.88, 0.17]],
    eye: [0.7, -0.03],
    under: [[1.1, 0.12], [0.7, 0.16], [0.2, 0.2], [-0.4, 0.13]],
  },
  narwhal: {
    back: [[0.98, 0.03], [0.95, -0.12], [0.78, -0.22], [0.45, -0.24], [0.1, -0.26], [-0.25, -0.21], [-0.62, -0.1], [-0.94, -0.04]],
    chest: [[-0.94, 0.04], [-0.55, 0.11], [-0.15, 0.23], [0.25, 0.28], [0.62, 0.23], [0.86, 0.15]],
    eye: [0.68, -0.03],
    under: [[1.1, 0.08], [0.7, 0.11], [0.2, 0.15], [-0.4, 0.1]],
  },
};

function drawWhale(pen: Pen, look: Look, whale: Whale, rand: Rand) {
  const { ctx } = pen;
  const { species, skin, belly, mark, lift, mood, young } = whale;
  const build = BUILDS[species];
  const at = ([x, y]: Dot): Dot => {
    const s = Math.max(0, -0.05 - x) / 0.9;
    return [x + lift * 0.12 * s * s, y - lift * 0.42 * s * s];
  };
  const small = pen.pixel < 34;

  // Far fin, tusk and back fin first: the body covers their roots
  const far = lerpColor(skin, look.ink, 0.28);
  if (species === 'humpback') pen.blob(far, [[0.34, 0.14], [0.42, 0.3], [0.36, 0.5], [0.22, 0.56], [0.2, 0.38], [0.18, 0.16]]);
  else pen.blob(far, [[0.36, 0.1], [0.38, 0.3], [0.28, 0.4], [0.2, 0.34], [0.2, 0.12]]);
  if (species === 'narwhal' && !young) {
    const [a, b]: [Dot, Dot] = [[0.86, 0.0], [1.72, -0.2]];
    const tusk = lerpColor(look.pale, look.gold, 0.2);
    pen.poly(tusk, [[a[0], a[1] - 0.045], b, [a[0] + 0.02, a[1] + 0.045]]);
    if (!small) for (let i = 1; i < 9; i++) {
      const [x, y] = [mix(a[0], b[0], i / 9), mix(a[1], b[1], i / 9)];
      const r = 0.04 * (1 - i / 9);
      pen.line(lerpColor(tusk, look.ink, 0.5), 0.012, [x - 0.02, y - r], [x + 0.02, y + r]);
    }
  }
  const [fx, fy] = at([-0.94, 0]);
  const [gx, gy] = at([-0.8, 0]);
  const flukes = Math.atan2(fy - gy, fx - gx);
  ctx.save();
  ctx.translate(fx, fy);
  ctx.rotate(flukes);
  pen.blob(species === 'orca' ? skin : lerpColor(skin, look.ink, 0.1), [[-0.03, 0], [0.02, 0.06], [0.08, 0.17], [0.2, 0.31], [0.21, 0.2], [0.16, 0.08], [0.13, 0], [0.16, -0.08], [0.21, -0.2], [0.2, -0.31], [0.08, -0.17], [0.02, -0.06]]);
  ctx.restore();
  if (species === 'orca') pen.blob(skin, [[0.16, -0.22], [0.09, -0.4], [-0.08, -0.6], [-0.1, -0.44], [-0.11, -0.2]]);
  if (species === 'blue') pen.blob(skin, [at([-0.48, -0.08]), at([-0.54, -0.2]), at([-0.64, -0.24]), at([-0.64, -0.06])]);
  if (species === 'humpback') pen.blob(skin, [at([-0.12, -0.18]), at([-0.24, -0.3]), at([-0.4, -0.34]), at([-0.42, -0.14])]);
  if (species === 'sperm') for (const [x, r] of [[-0.3, 0.05], [-0.42, 0.04], [-0.53, 0.035]]) pen.ball(skin, ...at([x, -0.17 + (-0.3 - x) * -0.28]), r);

  // Long narrow jaw of the sperm whale
  if (species === 'sperm') pen.blob(lerpColor(belly, skin, 0.25), [[0.3, 0.12], [0.6, 0.14], [0.87, 0.13], [0.86, 0.2], [0.6, 0.23], [0.36, 0.23]]);

  const outline = [...build.back, ...build.chest].map(at);
  pen.blob(skin, outline);
  ctx.save();
  ctx.beginPath();
  through(ctx, outline, true);
  ctx.clip();
  const under = build.under.map(at);
  const tail = at([-0.9, 0.3]);
  pen.flat(belly, (c) => {
    through(c, under);
    c.lineTo(tail[0], tail[1] + 0.3);
    c.lineTo(1.2, 0.7);
    c.closePath();
  });
  if ((species === 'blue' || species === 'humpback') && !small) {
    // Throat grooves
    for (let i = 1; i < 6; i++) {
      const down = i * (species === 'blue' ? 0.026 : 0.036);
      pen.line(lerpColor(belly, look.ink, 0.34), 0.011, [1.05, 0.03 + down * 0.5], [0.7, 0.075 + down], [0.36, 0.11 + down * 1.1], [0.02, 0.115 + down]);
    }
  }
  if (species === 'orca') pen.patch(lerpColor(skin, look.pale, 0.42), [[0.06, -0.2], [-0.1, -0.12], [-0.3, -0.13], [-0.24, -0.24]]);
  if (species === 'blue' || species === 'narwhal') {
    const count = species === 'blue' ? 22 : 30;
    for (let i = 0; i < count; i++) {
      const [a, b, c] = [rand(), rand(), rand()];
      const [x, y] = at([mix(-0.75, 0.5, a), mix(-0.2, species === 'blue' ? 0.06 : 0.1, b)]);
      if (!small || i % 3 === 0) pen.disc(mark, x, y, mix(0.012, 0.03, c), mix(0.01, 0.02, c), a * 3);
    }
  }
  if (species === 'sperm' && !small) {
    for (let i = 0; i < 5; i++) pen.line(lerpColor(skin, look.pale, 0.3), 0.014, at([-0.05 - i * 0.12, -0.16 + i * 0.012]), at([-0.12 - i * 0.12, -0.02]), at([-0.05 - i * 0.12, 0.06]));
    pen.line(lerpColor(skin, look.pale, 0.45), 0.014, [0.76, -0.2], [0.68, -0.08], [0.74, 0.02]);
  }
  // Light from above lies along the back
  pen.line(lerpColor(skin, look.pale, 0.34), 0.022, ...build.back.slice(1, -1).map(([x, y]) => at([x, y + 0.045])));
  ctx.restore();

  if (species === 'humpback') {
    for (const [x, y] of [[0.9, -0.05], [0.8, -0.1], [0.7, -0.07], [0.82, -0.015], [0.68, -0.14]]) pen.disc(lerpColor(skin, look.pale, 0.5), x, y, 0.017);
    pen.blob(lerpColor(skin, look.pale, 0.08), [[0.3, 0.12], [0.2, 0.32], [0.02, 0.56], [-0.14, 0.66], [-0.17, 0.56], [-0.1, 0.4], [0, 0.2], [0.12, 0.08]]);
    if (!small) pen.line(lerpColor(skin, look.pale, 0.55), 0.02, [0.0, 0.24], [-0.1, 0.42], [-0.15, 0.58]);
  } else pen.blob(species === 'orca' ? skin : lerpColor(skin, look.ink, 0.1), species === 'beluga' ? [[0.32, 0.12], [0.26, 0.34], [0.12, 0.42], [0.05, 0.34], [0.12, 0.1]] : [[0.32, 0.1], [0.2, 0.32], [0.02, 0.42], [-0.02, 0.34], [0.1, 0.08]]);

  // Face
  const [ex, ey] = build.eye;
  const eyeSize = young ? 1.7 : 1.15;
  if (species === 'orca') pen.disc(belly, ex - 0.1, ey - 0.075, 0.115, 0.055, 0.25);
  const on = species === 'beluga' ? skin : skin;
  const line = contrastingColor(on, [look.ink, look.pale], 2.4);
  if (mood === 'open') {
    pen.disc(look.pale, ex, ey, 0.04 * eyeSize, 0.04 * eyeSize);
    pen.disc(look.ink, ex + 0.006, ey, 0.028 * eyeSize, 0.031 * eyeSize);
    pen.disc(look.pale, ex + 0.017 * eyeSize, ey - 0.014 * eyeSize, 0.01 * eyeSize);
  } else {
    const up = mood === 'singing' ? -1 : 1;
    pen.line(line, 0.022, [ex - 0.045 * eyeSize, ey], [ex, ey + up * 0.032 * eyeSize], [ex + 0.045 * eyeSize, ey]);
  }
  pen.disc(lerpColor(look.rose, skin, 0.35), ex + 0.035, ey + 0.075, 0.04, 0.026);
  if (species === 'sperm') pen.line(line, 0.018, [0.9, 0.095], [0.62, 0.115], [0.42, 0.11], [0.35, 0.08]);
  else if (species === 'beluga' || species === 'narwhal' || species === 'orca') {
    const y = build.under[0][1] - 0.02;
    if (mood === 'singing') pen.disc(lerpColor(look.ink, look.rose, 0.25), 0.9, y + 0.015, 0.045, 0.034);
    pen.line(contrastingColor(species === 'orca' ? belly : skin, [look.ink, look.pale], 2.4), 0.018, [0.96, y - 0.005], [0.88, y + 0.03], [0.78, y + 0.015], [0.74, y - 0.02]);
  } else pen.line(line, 0.018, [0.99, 0.02], [0.8, 0.05], [0.64, 0.085], [0.56, 0.075]);
}

// ── Songs ───────────────────────────────────────────────────────────────────

/** Gaps between one ring and the next, repeated: the rhythm of the song. */
const RHYTHM: Record<Species, readonly number[]> = {
  blue: [1.35],
  humpback: [0.8, 0.8, 1.7],
  sperm: [0.72, 0.72, 0.72, 1.9],
  orca: [1.05, 1.5],
  beluga: [0.95],
  narwhal: [0.7, 1.5],
};

/** One ring of a song about (0, 0). `heard` tells where this song is the one that sounds. */
function drawRing(ctx: Ctx, species: Species, r: number, index: number, turn: number, fine: number, heard: (x: number, y: number) => boolean) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  const long = r * TAU;
  const spot = (a: number, at = r): Dot => [Math.cos(a + turn) * at, Math.sin(a + turn) * at];
  /** A line through `count` places around the ring, broken where another song sounds */
  const around = (count: number, reach: (i: number) => number) => {
    let down = false;
    for (let i = 0; i <= count; i++) {
      const point = spot((i / count) * TAU, r + reach(i));
      const on = heard(...point);
      if (on && down) ctx.lineTo(...point);
      else if (on) ctx.moveTo(...point);
      down = on;
    }
  };
  if (species === 'blue') {
    const waves = Math.max(8, Math.round(long / 0.075));
    around(waves * 8, (i) => Math.sin((i / 8) * TAU + index * Math.PI) * 0.0085);
    ctx.lineWidth = Math.max(0.0068, fine);
    ctx.stroke();
  } else if (species === 'humpback') {
    around(Math.max(24, Math.round(long / 0.016)), () => 0);
    ctx.lineWidth = index % 3 === 1 ? 0.0165 : Math.max(0.0042, fine);
    ctx.stroke();
  } else if (species === 'orca') {
    around(Math.max(8, Math.round(long / 0.034)) * 2, (i) => (i % 2 ? 0.0085 : -0.0085));
    ctx.lineWidth = Math.max(0.0062, fine);
    ctx.stroke();
  } else if (species === 'sperm') {
    const count = Math.max(10, Math.round(long / 0.024));
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU;
      if (!heard(...spot(a))) continue;
      ctx.moveTo(...spot(a, r - 0.0085));
      ctx.lineTo(...spot(a, r + 0.0085));
    }
    ctx.lineWidth = Math.max(0.006, fine);
    ctx.stroke();
  } else if (species === 'beluga') {
    const count = Math.max(8, Math.round(long / 0.03));
    for (let i = 0; i < count; i++) {
      const dot = i % 3 ? 0.0056 : 0.0088;
      const [x, y] = spot(((i + (index % 2) / 2) / count) * TAU);
      if (!heard(x, y)) continue;
      ctx.moveTo(x + dot, y);
      ctx.arc(x, y, dot, 0, TAU);
    }
    ctx.fill();
  } else {
    const count = Math.max(6, Math.round(long / 0.085));
    for (let i = 0; i < count; i++) {
      const a = ((i + (index % 2) / 2) / count) * TAU;
      const half = (0.36 / count) * TAU;
      if (!heard(...spot(a))) continue;
      ctx.moveTo(...spot(a - half));
      ctx.arc(0, 0, r, a + turn - half, a + turn + half);
    }
    ctx.lineWidth = index % 2 ? 0.0115 : Math.max(0.006, fine);
    ctx.stroke();
  }
}

// ── Neighbours ──────────────────────────────────────────────────────────────

function drawFish(pen: Pen, look: Look, color: string, x: number, y: number, size: number, turn: number) {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  const own = new Pen(ctx, look.ink, pen.pixel * size, 0.05);
  own.form(color, (c) => {
    through(c, [[1, 0], [0.4, -0.4], [-0.3, -0.3], [-0.6, 0], [-0.3, 0.3], [0.4, 0.4]], true);
    c.moveTo(-0.45, 0);
    c.lineTo(-1.05, -0.42);
    c.lineTo(-0.9, 0);
    c.lineTo(-1.05, 0.42);
    c.closePath();
  });
  own.disc(contrastingColor(color, [look.ink, look.pale], 2), 0.55, -0.08, 0.1);
  ctx.restore();
}

function drawDiver(pen: Pen, look: Look, suit: string, trim: string, skin: string) {
  // Swims to the right and holds an underwater microphone; 2 long
  const dark = lerpColor(look.ink, look.pale, 0.1);
  for (const [y, k] of [[-0.02, 0.1], [0.12, -0.08]]) {
    pen.limb(lerpColor(suit, look.ink, 0.2), 0.17, [-0.25, 0.08], [-0.6, y], [-0.9, y + k]);
    pen.poly(trim, [[-0.88, y + k - 0.07], [-1.3, y + k * 2.4 - 0.16], [-1.36, y + k * 2.4 + 0.1], [-0.88, y + k + 0.08]]);
  }
  pen.form(trim, (c) => c.roundRect(-0.3, -0.36, 0.66, 0.24, 0.12));
  pen.limb(suit, 0.33, [-0.24, 0.05], [0.28, -0.02]);
  pen.limb(suit, 0.14, [0.26, 0.04], [0.46, 0.26], [0.78, 0.2]);
  pen.ball(skin, 0.84, 0.18, 0.08);
  pen.line(dark, 0.05, [0.86, 0.2], [0.94, 0.5]);
  pen.ball(lerpColor(look.gold, look.pale, 0.2), 0.95, 0.56, 0.1, 0.13);
  pen.ball(skin, 0.6, -0.1, 0.2);
  pen.form(suit, (c) => {
    c.arc(0.58, -0.12, 0.23, Math.PI * 0.62, Math.PI * 1.78);
    c.closePath();
  });
  pen.form(trim, (c) => c.roundRect(0.6, -0.24, 0.24, 0.17, 0.06));
  pen.disc(lerpColor(look.pale, look.blue, 0.2), 0.73, -0.155, 0.075, 0.05);
  pen.ball(trim, 0.52, -0.06, 0.08);
  pen.line(dark, 0.045, [0.74, 0.02], [0.5, 0.12], [0.2, -0.2]);
}

function drawSubmarine(pen: Pen, look: Look, hull: string, trim: string) {
  pen.poly(trim, [[-0.9, 0], [-1.2, -0.3], [-1.2, 0.3]]);
  pen.form(hull, (c) => c.roundRect(-0.2, -0.62, 0.5, 0.4, 0.12));
  pen.limb(trim, 0.07, [0.06, -0.58], [0.06, -0.86], [0.26, -0.86]);
  pen.form(hull, (c) => c.ellipse(0, 0, 1, 0.42, 0, 0, TAU));
  pen.line(lerpColor(hull, look.ink, 0.4), 0.04, [-0.9, 0.16], [0, 0.3], [0.9, 0.16]);
  for (const x of [-0.5, 0, 0.5]) {
    pen.ball(trim, x, -0.04, 0.16);
    pen.disc(lerpColor(look.gold, look.pale, 0.5), x, -0.04, 0.115);
  }
  pen.disc(look.ink, 0.5, 0.0, 0.05, 0.08);
}

function drawJelly(pen: Pen, look: Look, color: string, sway: number) {
  for (let i = -2; i <= 2; i++) pen.line(lerpColor(color, look.pale, i % 2 ? 0.45 : 0.1), 0.07, [i * 0.26, 0], [i * 0.28 + sway * 0.2, 0.5], [i * 0.24 - sway * 0.2, 0.95], [i * 0.3 + sway * 0.25, 1.35 - Math.abs(i) * 0.12]);
  pen.blob(color, [[-0.72, 0.1], [-0.66, -0.36], [0, -0.74], [0.66, -0.36], [0.72, 0.1], [0.36, 0], [0, 0.12], [-0.36, 0]]);
  pen.line(lerpColor(color, look.pale, 0.55), 0.08, [-0.42, -0.3], [-0.2, -0.5], [0.08, -0.56]);
  for (const x of [-0.18, 0.18]) pen.disc(look.ink, x, -0.16, 0.055, 0.075);
}

/** Boats on the line y = 0, about 2 wide */
function drawBoat(pen: Pen, look: Look, kind: number, hull: string, trim: string) {
  const { ink, pale } = look;
  const wood = lerpColor(look.gold, pale, 0.3);
  if (kind < 0.36) {
    pen.line(lerpColor(wood, ink, 0.5), 0.07, [0, 0], [0, -1.75]);
    pen.blob(pale, [[0.08, -1.65], [0.62, -0.9], [0.86, -0.3], [0.08, -0.28]]);
    pen.blob(trim, [[-0.08, -1.45], [-0.42, -0.8], [-0.66, -0.3], [-0.08, -0.28]]);
    pen.blob(hull, [[-0.95, -0.2], [0, -0.14], [1.05, -0.24], [0.72, 0.2], [-0.66, 0.2]]);
    pen.line(lerpColor(hull, pale, 0.5), 0.05, [-0.82, -0.05], [0, 0.0], [0.9, -0.07]);
  } else if (kind < 0.7) {
    // A trawler with a lamp
    pen.form(pale, (c) => c.roundRect(-0.5, -0.86, 0.62, 0.62, 0.05));
    pen.form(trim, (c) => c.rect(-0.58, -0.98, 0.78, 0.14));
    for (const x of [-0.34, -0.06]) pen.disc(lerpColor(look.gold, pale, 0.3), x, -0.6, 0.09);
    pen.line(lerpColor(ink, pale, 0.2), 0.06, [0.5, -0.2], [0.5, -1.2]);
    pen.line(lerpColor(ink, pale, 0.2), 0.03, [0.5, -1.18], [1.0, -0.36]);
    pen.ball(look.gold, 0.5, -1.22, 0.08);
    pen.blob(hull, [[-0.98, -0.28], [0, -0.2], [0.7, -0.26], [1.14, -0.46], [0.86, 0.2], [-0.8, 0.2]]);
    pen.line(pale, 0.06, [-0.86, -0.1], [0, -0.03], [0.96, -0.16]);
  } else {
    // Someone listens at the end of a cable
    const skin = lerpColor(look.rose, pale, 0.55);
    pen.blob(trim, [[-0.34, -0.1], [-0.3, -0.56], [0, -0.68], [0.24, -0.5], [0.24, -0.1]]);
    pen.ball(skin, 0, -0.86, 0.2);
    pen.form(lerpColor(ink, look.rose, 0.25), (c) => {
      c.arc(0, -0.9, 0.22, Math.PI * 0.95, Math.PI * 2.05);
      c.closePath();
    });
    pen.ball(look.gold, -0.18, -0.84, 0.08);
    pen.line(ink, 0.035, [0.02, -0.84], [0.06, -0.82], [0.1, -0.84]);
    pen.limb(trim, 0.13, [0.12, -0.46], [0.46, -0.3], [0.62, -0.34]);
    pen.blob(hull, [[-0.92, -0.26], [0, -0.14], [0.94, -0.28], [0.66, 0.2], [-0.66, 0.2]]);
  }
}

// scheme-mode: semantic — sea from the bluest colour, songs and boats from the rest, whales between the darkest and the palest
export const whaleSongRings: PatternGenerator = {
  name: 'whale-song-rings',
  displayName: 'Whale Song Rings',
  description:
    'Humpback, sperm, blue whales, orcas, belugas and narwhals sing in the deep sea. Each song spreads in rings of its own rhythm, and where two songs cross, stars appear. With calves, divers, fish and boats. Ocean, sound waves.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const whaleSize = getParam(options, paramDefs, 'whaleSize');
    const songs = getParam(options, paramDefs, 'songs');
    const depth = getParam(options, paramDefs, 'depth');
    // Whales shrink more slowly than the slider grows, so the species stay readable.
    const zoom = getParam(options, paramDefs, 'granularity') ** 0.66;
    const place = forkPlaces(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? [0.3, 0.5, 0.7].map((by) => lerpColor(ink, pale, by)) : strong;
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const blue = single ? brights[0] : nearestHue(brights, 215);
    const warm = withoutColor(brights, blue);
    const gold = nearestHue(warm, 45);
    const rose = nearestHue(warm, 8);
    const look: Look = { ink, pale, blue, gold, rose, brights };

    const { width: W, height: H } = enterVisibleFrame(ctx, options);
    const unit = Math.min(W, H) / zoom;
    const [spillX, spillY] = [(options.width - W) / 2, (options.height - H) / 2];
    ctx.scale(unit, unit);
    const [width, height] = [W / unit, H / unit];
    const [left, right, top, bottom] = [-spillX / unit, (W + spillX) / unit, -spillY / unit, (H + spillY) / unit];
    const middle = width / 2;
    const boxed = (x: number, y: number, size: number, turn: number, flip: boolean, draw: (pen: Pen) => void, rim?: number) => {
      ctx.save();
      ctx.translate(x, y);
      if (flip) ctx.scale(-1, 1);
      ctx.rotate(turn);
      ctx.scale(size, size);
      draw(new Pen(ctx, ink, size * unit, rim));
      ctx.restore();
    };
    const [skyRoll, skyHigh, rayRoll, swellRoll] = rolls(place(0), 4);

    // ── Air and sea
    const surface = Math.min(0.2, height * 0.2);
    const sky = night ? lerpColor(ink, blue, 0.16) : lerpColor(pale, gold, single ? 0 : 0.24);
    ctx.fillStyle = sky;
    ctx.fillRect(left, top, right - left, surface - top + 0.1);
    const orbX = middle + (skyRoll < 0.5 ? -1 : 1) * width * mix(0.14, 0.38, skyHigh);
    for (const [r, by] of [[0.15, 0.2], [0.1, 1]]) {
      ctx.fillStyle = lerpColor(sky, lerpColor(gold, pale, night ? 0.5 : 0.15), by);
      ctx.beginPath();
      ctx.arc(orbX, surface - 0.03, r, 0, TAU);
      ctx.fill();
    }
    const bright = lerpColor(blue, pale, mix(night ? 0.32 : 0.52, night ? 0.1 : 0.3, depth));
    const dark = lerpColor(blue, ink, mix(night ? 0.45 : 0.2, night ? 0.84 : 0.74, depth));
    const seaAt = (y: number) => lerpColor(bright, dark, clamp01((y - surface) / Math.max(0.3, height - surface)) ** mix(1, 0.62, depth));
    const wave = (x: number, row: number) => Math.sin((x - middle) * 4.1 + row * 2.3 + swellRoll * TAU) * 0.011 + Math.sin((x - middle) * 9.7 + row * 1.1) * 0.005;
    const bands = Math.max(6, Math.round((height - surface) / 0.12));
    const step = Math.max(0.03, 4 / unit);
    for (let band = 0; band < bands; band++) {
      const y = surface + ((height - surface) * band) / bands;
      ctx.fillStyle = seaAt(y + ((height - surface) * 0.6) / bands);
      ctx.beginPath();
      ctx.moveTo(left, bottom + 1);
      for (let x = left; x < right + step; x += step) ctx.lineTo(x, y + wave(x, band));
      ctx.lineTo(right + step, bottom + 1);
      ctx.fill();
    }

    // ── Everything from here on stays under water
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(left, bottom);
    for (let x = left; x < right + step; x += step) ctx.lineTo(x, surface + wave(x, 0));
    ctx.lineTo(right + step, bottom);
    ctx.clip();
    const beam = 0.36;
    for (let i = Math.floor((left - middle) / beam) - 3; middle + i * beam < right + 1; i++) {
      const [a, b, c] = rolls(place(1, i), 3);
      const x = middle + (i + a * 0.6) * beam;
      const wide = mix(0.03, 0.11, b);
      const long = Math.max(0.2, height - surface) * mix(0.55, 1, c) * mix(1.1, 0.5, depth);
      const slant = -0.34 - rayRoll * 0.16;
      const light = ctx.createLinearGradient(0, surface, 0, surface + long);
      light.addColorStop(0, lerpColor(bright, pale, 0.75));
      light.addColorStop(1, bright);
      ctx.globalAlpha = 0.24;
      ctx.fillStyle = light;
      ctx.beginPath();
      ctx.moveTo(x, surface - 0.03);
      ctx.lineTo(x + wide, surface - 0.03);
      ctx.lineTo(x + wide * 2.2 + slant * long, surface + long);
      ctx.lineTo(x + slant * long, surface + long);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // ── Whales first in the plan, since the songs lie under them
    const items = tossLayout(rand, {
      width: W,
      height: H,
      granularity: zoom,
      gap: 0.015,
      tiers: [{ radius: 0.31, jitter: 0.1 }, { radius: 0.185, jitter: 0.16 }, { radius: 0.075, jitter: 0.3, fill: 0.75 }],
      accept: (_x, y, r) => y - r * 0.72 > surface * unit && y + r * 0.5 < H,
    });
    const [order] = rolls(place(2), 1);
    const kinds: readonly Species[] = ['humpback', 'orca', 'sperm', 'beluga', 'blue', 'narwhal'];
    const lengths: Record<Species, number> = { blue: 1.08, humpback: 1, sperm: 1, orca: 0.94, beluga: 0.88, narwhal: 0.8 };
    const coat = (species: Species, y: number, roll: number): { skin: string; belly: string; mark: string } => {
      const sea = seaAt(y);
      const seen = (color: string) => (contrastRatio(color, sea) < 1.42 ? lerpColor(color, contrastRatio(pale, sea) > 2 ? pale : ink, 0.34) : color);
      const grey = lerpColor(ink, pale, 0.5);
      const skins: Record<Species, string> = {
        blue: lerpColor(lerpColor(blue, pale, 0.45), grey, 0.15),
        humpback: lerpColor(lerpColor(ink, blue, 0.3), pale, 0.16),
        sperm: lerpColor(lerpColor(grey, roll < 0.5 ? rose : gold, single ? 0 : 0.3), ink, 0.12),
        orca: lerpColor(ink, blue, 0.08),
        beluga: lerpColor(pale, blue, 0.05),
        narwhal: lerpColor(lerpColor(grey, blue, 0.3), pale, 0.4),
      };
      const skin = species === 'orca' || species === 'beluga' ? skins[species] : seen(skins[species]);
      return { skin, belly: species === 'beluga' ? lerpColor(skin, blue, 0.14) : lerpColor(pale, skin, 0.1), mark: species === 'blue' ? lerpColor(skin, pale, 0.4) : lerpColor(skin, ink, 0.55) };
    };
    const whales = items
      .filter(({ tier }) => tier < 2)
      .map(({ x, y, r, tier, rand: own }, index) => {
        const [flipRoll, tilt, lift, mood, calf, colorRoll, ringTurn, tintRoll] = rolls(own, 8);
        const species = kinds[(Math.floor(order * 6) + index) % 6];
        const flip = flipRoll < 0.5;
        const turn = (tilt - 0.42) * 0.62;
        const size = (r / unit) * lengths[species] * whaleSize;
        const [cx, cy] = [x / unit, y / unit];
        const head: Dot = [cx + (flip ? -1 : 1) * Math.cos(turn) * size * 0.62, cy + Math.sin(turn) * size * 0.62];
        return { species, flip, turn, size, x: cx, y: cy, head, lift: mix(0.25, 1.15, lift), mood, calf: tier === 0 && calf < 0.62, colorRoll, ringTurn, tintRoll, own };
      });

    // ── Songs
    const gap = 0.034;
    const fine = 1.1 / unit;
    const tones = [lerpColor(pale, gold, single ? 0 : 0.12), lerpColor(gold, pale, 0.25), lerpColor(rose, pale, 0.45), lerpColor(blue, pale, 0.7), lerpColor(nearestHue(warm, 160), pale, 0.45), lerpColor(nearestHue(warm, 290), pale, 0.55)];
    const singers = whales.map((whale) => {
      const reach = whale.size * 0.62 + mix(0.1, 0.62, songs) * mix(0.8, 1.15, whale.tintRoll);
      const beat = RHYTHM[whale.species];
      const rings: { r: number; fade: number }[] = [];
      let r = whale.size * 0.42;
      for (let i = 0; r < reach; i++) {
        rings.push({ r, fade: clamp01(1.12 - (r / reach) ** 2 * 0.86) });
        r += gap * beat[i % beat.length];
      }
      const tone = tones[kinds.indexOf(whale.species)];
      return { ...whale, reach, rings, tone: contrastRatio(tone, seaAt(whale.y)) < 1.7 ? lerpColor(tone, pale, 0.6) : tone };
    });
    // A song gives way where a neighbour's song arrives, but keeps the water close around its own whale.
    const apart = (a: (typeof singers)[number], b: (typeof singers)[number]) => Math.hypot(b.head[0] - a.head[0], b.head[1] - a.head[1]);
    const shareOf = (a: (typeof singers)[number], b: (typeof singers)[number]) => Math.max(0, Math.min(b.reach, apart(a, b) - a.size * 0.72));
    for (const a of singers) {
      const { species, head, rings, tone, ringTurn, reach } = a;
      const rivals = singers.flatMap((b) => {
        const share = b === a ? 0 : shareOf(a, b);
        return share > 0 && apart(a, b) < reach + share ? [[b.head[0] - head[0], b.head[1] - head[1], share * share] as const] : [];
      });
      const heard = (x: number, y: number) => {
        const [px, py] = [head[0] + x, head[1] + y];
        return px > left - 0.05 && px < right + 0.05 && py > surface - 0.05 && py < bottom + 0.05 && rivals.every(([bx, by, r2]) => (x - bx) ** 2 + (y - by) ** 2 > r2);
      };
      ctx.save();
      ctx.translate(...head);
      ctx.strokeStyle = tone;
      ctx.fillStyle = tone;
      rings.forEach(({ r, fade }, i) => {
        ctx.globalAlpha = fade;
        drawRing(ctx, species, r, i, ringTurn * TAU, fine, heard);
      });
      ctx.restore();
    }
    // Where the rings of two songs meet, a third pattern grows out of both rhythms.
    const spark = lerpColor(pale, gold, 0.1);
    singers.forEach((a, i) => {
      for (const b of singers.slice(i + 1)) {
        const d = apart(a, b);
        if (d >= a.reach + b.reach || d < 1e-6) continue;
        const [dx, dy] = [b.head[0] - a.head[0], b.head[1] - a.head[1]];
        const [mostA, mostB] = [shareOf(b, a), shareOf(a, b)];
        const others = singers.filter((c) => c !== a && c !== b && Math.min(apart(a, c) - a.reach, apart(b, c) - b.reach) < c.reach);
        const nodes = new Map<string, Dot>();
        a.rings.forEach((ra, m) => {
          if (ra.r > mostA) return;
          b.rings.forEach((rb, n) => {
            if (rb.r > mostB || ra.r + rb.r <= d || Math.abs(ra.r - rb.r) >= d) return;
            const along = (d * d + ra.r * ra.r - rb.r * rb.r) / (2 * d);
            const off = Math.sqrt(Math.max(0, ra.r * ra.r - along * along));
            const weakest = Math.max(ra.r / a.reach, rb.r / b.reach);
            for (const side of [-1, 1]) {
              const x = a.head[0] + (dx * along - side * dy * off) / d;
              const y = a.head[1] + (dy * along + side * dx * off) / d;
              if (x < left - 0.02 || x > right + 0.02 || y < surface || y > bottom + 0.02) continue;
              if (others.some((c) => Math.hypot(x - c.head[0], y - c.head[1]) < c.reach * weakest)) continue;
              nodes.set(`${side},${m},${n}`, [x, y]);
            }
          });
        });
        ctx.strokeStyle = spark;
        ctx.lineWidth = Math.max(0.0034, fine * 0.8);
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        for (const [key, [x, y]] of nodes) {
          const [side, m, n] = key.split(',').map(Number);
          for (const next of [n + 1, n - 1]) {
            const to = nodes.get(`${side},${m + 1},${next}`);
            if (!to) continue;
            ctx.moveTo(x, y);
            ctx.lineTo(...to);
          }
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
        for (const [key, [x, y]] of nodes) {
          const [, m, n] = key.split(',').map(Number);
          ctx.beginPath();
          if ((m + n) % 2) {
            for (let k = 0; k < 8; k++) {
              const long = k % 2 ? 0.0052 : 0.0165;
              ctx.lineTo(x + Math.cos((k / 8) * TAU) * long, y + Math.sin((k / 8) * TAU) * long);
            }
            ctx.fillStyle = spark;
          } else {
            ctx.arc(x, y, 0.0078, 0, TAU);
            ctx.fillStyle = m % 2 ? a.tone : b.tone;
          }
          ctx.fill();
        }
      }
    });
    ctx.globalAlpha = 1;

    // ── Sea floor with rocks, coral and weed
    const floor = (x: number) => height - 0.045 + Math.sin((x - middle) * 3.3 + skyRoll * TAU) * 0.018 + Math.sin((x - middle) * 7.9) * 0.008;
    const sand = lerpColor(dark, ink, 0.35);
    const plant = 0.105;
    for (let i = Math.floor((left - middle) / plant) - 1; middle + i * plant < right + plant; i++) {
      const [a, b, c, d] = rolls(place(3, i), 4);
      const x = middle + (i + a) * plant;
      const tone = lerpColor(pick(brights, d), dark, 0.42);
      boxed(x, floor(x) + 0.012, mix(0.06, 0.13, b), 0, false, (pen) => {
        if (c < 0.4) for (let k = -1; k <= 1; k++) pen.line(tone, 0.13, [k * 0.24, 0], [k * 0.3 + 0.12, -0.42], [k * 0.34 - 0.1, -0.8], [k * 0.44 + 0.08, -1.2 + Math.abs(k) * 0.35]);
        else if (c < 0.68) for (const [bx, by] of [[0, -0.9], [-0.42, -0.62], [0.42, -0.7], [-0.18, -0.74], [0.24, -0.98]]) pen.limb(tone, 0.12, [0, 0], [bx * 0.5, by * 0.5], [bx, by]);
        else pen.blob(lerpColor(sand, blue, 0.16), [[-0.7, 0.1], [-0.55, -0.35], [-0.1, -0.55], [0.4, -0.4], [0.75, 0.1]]);
      });
    }
    ctx.fillStyle = sand;
    ctx.beginPath();
    ctx.moveTo(left, bottom + 0.1);
    for (let x = left; x < right + step; x += step) ctx.lineTo(x, floor(x));
    ctx.lineTo(right + step, bottom + 0.1);
    ctx.fill();

    // ── Small company
    const suits = withoutColor(withoutColor(warm, gold), rose);
    items
      .filter(({ tier }) => tier === 2)
      .forEach(({ x, y, r, rand: own }) => {
        const [kind, tone, second, flip, turn, sway, skinRoll] = rolls(own, 7);
        const [cx, cy, size] = [x / unit, y / unit, r / unit];
        const lively = (roll: number) => {
          const color = lerpColor(pick(warm, roll), pale, 0.22);
          return contrastRatio(color, seaAt(cy)) < 1.6 ? lerpColor(color, pale, 0.45) : color;
        };
        if (kind < 0.5) {
          const color = lively(tone);
          boxed(cx, cy, size, 0, flip < 0.5, (pen) => {
            for (let i = 0; i < 8; i++) {
              const a = i * 2.4 + second * 6;
              const far = Math.sqrt((i + 0.4) / 8) * 1.15;
              drawFish(pen, look, i % 4 === 3 ? lerpColor(color, pale, 0.5) : color, Math.cos(a) * far, Math.sin(a) * far * 0.62, 0.25, (turn - 0.5) * 0.7);
            }
          });
        } else if (kind < 0.72) boxed(cx, cy - size * 0.2, size * 0.8, (turn - 0.5) * 0.5, flip < 0.5, (pen) => drawJelly(pen, look, lively(second), sway * 2 - 1), 0.03);
        else if (kind < 0.92 || size < 0.07) {
          const skins = single ? [lerpColor(ink, pale, 0.75)] : [lerpColor(rose, pale, 0.6), lerpColor(lerpColor(rose, gold, 0.5), ink, 0.3)];
          boxed(cx, cy, size * 0.92, (turn - 0.5) * 0.7, flip < 0.5, (pen) => drawDiver(pen, look, lively(tone), lively((tone + 0.4) % 1), pick(skins, skinRoll)), 0.03);
          for (let i = 0; i < 4; i++) {
            ctx.strokeStyle = lerpColor(seaAt(cy), pale, 0.7);
            ctx.lineWidth = Math.max(0.003, fine);
            ctx.beginPath();
            ctx.arc(cx + (flip < 0.5 ? -1 : 1) * size * 0.6 + Math.sin(i * 2) * 0.012, cy - size * 0.5 - i * 0.026, 0.005 + i * 0.002, 0, TAU);
            ctx.stroke();
          }
        } else boxed(cx, cy, size * 0.95, (turn - 0.5) * 0.3, flip < 0.5, (pen) => drawSubmarine(pen, look, lerpColor(pick(suits.length ? suits : warm, tone), pale, 0.15), lively(second)), 0.03);
      });

    // ── The singers
    for (const { species, flip, turn, size, x, y, lift, mood, calf, colorRoll, own } of singers) {
      const colors = coat(species, y, colorRoll);
      const voice = mood < 0.62 ? 'singing' : mood < 0.88 ? 'open' : 'asleep';
      if (calf) {
        const down = Math.min(y + size * 0.52, height - 0.12);
        boxed(x + (flip ? 1 : -1) * size * 0.28, down, size * 0.42, turn - 0.12, flip, (pen) => drawWhale(pen, look, { species, ...colors, skin: lerpColor(colors.skin, species === 'orca' ? ink : pale, 0.14), lift: 1.3 - lift * 0.5, mood: 'open', young: true }, own), 0.026);
      }
      boxed(x, y, size, turn, flip, (pen) => drawWhale(pen, look, { species, ...colors, lift, mood: voice, young: false }, own), 0.012);
    }
    ctx.restore();

    // ── Boats and foam on the surface
    const berth = 0.42;
    for (let i = Math.floor((left - middle) / berth) - 1; middle + i * berth < right + berth; i++) {
      const [a, b, c, d, e, f] = rolls(place(4, i), 6);
      if (a > 0.8) continue;
      const x = middle + (i + 0.2 + b * 0.6) * berth;
      const y = surface + wave(x, 0);
      const size = mix(0.05, 0.078, c);
      if (a > 0.62) {
        // A tail waves goodbye
        boxed(x, y + 0.01, size * 1.1, (b - 0.5) * 0.3, false, (pen) => pen.blob(night ? lerpColor(blue, pale, 0.3) : lerpColor(ink, blue, 0.3), [[-0.16, 0.06], [-0.1, -0.5], [-0.4, -0.9], [-1, -1.06], [-0.5, -1.3], [0, -1.02], [0.5, -1.3], [1, -1.06], [0.4, -0.9], [0.1, -0.5], [0.16, 0.06]]), 0.03);
      } else boxed(x, y - size * 0.06, size, Math.sin(b * 9) * 0.07, f < 0.5, (pen) => drawBoat(pen, look, (((d * 0.3 + i * 0.36) % 1) + 1) % 1, pick(brights, e), pick(brights, (e + 0.4) % 1)), 0.035);
    }
    ctx.lineCap = 'round';
    for (const [drop, tone, wide] of [[0.004, lerpColor(bright, pale, 0.75), 0.009], [0.022, lerpColor(bright, pale, 0.4), 0.005]] as const) {
      ctx.strokeStyle = tone;
      ctx.lineWidth = wide;
      ctx.beginPath();
      for (let x = left; x < right + step; x += step) ctx.lineTo(x, surface + wave(x, 0) + drop);
      ctx.stroke();
    }
    ctx.restore();
  },
};
