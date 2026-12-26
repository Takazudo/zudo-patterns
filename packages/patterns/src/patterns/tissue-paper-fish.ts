import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, paperGrain, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fishSize', label: 'Fish Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Layers', min: 1, max: 4, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'seaweed', label: 'Seaweed', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const span = (count: number) => Array.from({ length: count }, (_, i) => i);
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const shifted = (points: readonly Dot[], dx: number, dy: number): Dot[] => points.map(([x, y]) => [x + dx, y + dy]);
const lightness = (color: string) => contrastRatio(color, '#000000');
/** The same number between 0 and 1 for the same place, so that a tear stays where it is */
const grit = (i: number, k: number) => {
  const value = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return value - Math.floor(value);
};

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Fish shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels. The backing scale is taken out here, so the oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.72, smallest));
}

function through(ctx: Ctx, points: readonly Dot[]) {
  const n = points.length;
  const at = (i: number) => points[clamp(i, 0, n - 1)];
  ctx.moveTo(...points[0]);
  for (let i = 0; i < n - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
}

/** Points along a closed smooth outline */
function around(points: readonly Dot[], steps: number, smooth: boolean): Dot[] {
  const n = points.length;
  const out: Dot[] = [];
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [-1, 0, 1, 2].map((k) => points[wrapIndex(i + k, n)]);
    const count = Math.max(1, Math.round(steps * Math.hypot(c[0] - b[0], c[1] - b[1])));
    for (let s = 0; s < count; s++) {
      const t = s / count;
      const spline = (k: 0 | 1) => (smooth ? 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t) : mix(b[k], c[k], t));
      out.push([spline(0), spline(1)]);
    }
  }
  return out;
}

interface Look {
  ground: string;
  /** Sheets of tissue, light enough to let the next one through */
  sheets: readonly string[];
  pencil: string;
  /** Paper of the eyes and light on the glue */
  shine: string;
  night: boolean;
}

interface Tear {
  /** How far the edge wanders, in units of the thing */
  rough?: number;
  strength?: number;
  folds?: number;
  holes?: readonly (readonly [number, number, number])[];
  smooth?: boolean;
}

/** Tissue paper, glue and a pencil */
class Tissue {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly layers: number,
    readonly seed: number,
  ) {}
  at(x: number, y: number, size: number, draw: (tissue: Tissue) => void, turn = 0, mirror = false, seed = 0) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Tissue(ctx, this.look, this.pixel * size, this.layers, this.seed + seed));
    ctx.restore();
  }
  private trace(points: readonly Dot[]) {
    for (const [i, [x, y]] of points.entries()) if (i) this.ctx.lineTo(x, y);
    else this.ctx.moveTo(x, y);
    this.ctx.closePath();
  }
  /**
   * One torn piece. Pieces darken each other like glass on a light table, and glow
   * into each other on a dark ground, so that two colours always make a third.
   */
  sheet(shape: readonly Dot[], color: string, own: number, { rough = 0.011, strength = 1, folds = 4, holes = [], smooth = true }: Tear = {}) {
    const { ctx, look, pixel } = this;
    const seed = this.seed * 17 + own * 5.3;
    const outline = around(shape, pixel / 4, smooth);
    const n = outline.length;
    if (n < 3) return;
    const least = 0.8 / pixel;
    const wander = Math.max(rough, least * 0.7);
    const torn = (out: number, k: number, wild: number) => outline.map(([x, y], i): Dot => {
      const [a, b] = [outline[wrapIndex(i - 1, n)], outline[(i + 1) % n]];
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const long = Math.hypot(dx, dy) || 1;
      // Slow waves of the tear, and fibres on top
      const slow = Math.sin(i * 0.37 + seed + k) * Math.sin(i * 0.11 + seed * 1.3) + Math.sin(i * 0.17 + seed * 2.1 + k) * 0.7 + Math.sin(i * 0.83 + seed) * 0.35;
      const by = out + wander * wild * slow * 0.75 + (grit(i, seed + k) - 0.5) * Math.min(wander, 2.2 / pixel) * wild;
      return [x + (dy / long) * by, y - (dx / long) * by];
    });
    const turn = outline.reduce((sum, [x, y], i) => sum + x * outline[(i + 1) % n][1] - outline[(i + 1) % n][0] * y, 0) > 0 ? 1 : -1;
    const punch = () => {
      for (const [x, y, r] of holes) {
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
    };
    const inner = torn(-0.3 * wander * turn, 1, 0.9);
    ctx.save();
    ctx.globalCompositeOperation = look.night ? 'screen' : 'multiply';
    // The rim is only a few fibres thick
    const rim = Math.max(wander * 1.2, 1.6 / pixel);
    for (const [out, alpha] of [[rim * turn, 0.22], [rim * 0.4 * turn, 0.22]] as const) {
      ctx.fillStyle = withAlpha(color, alpha * strength);
      ctx.beginPath();
      this.trace(torn(out, 1, 1.25));
      punch();
      ctx.fill('evenodd');
    }
    ctx.fillStyle = withAlpha(color, 0.68 * strength);
    ctx.beginPath();
    this.trace(inner);
    punch();
    ctx.fill('evenodd');
    if (folds > 0 && pixel > 30) {
      ctx.beginPath();
      this.trace(inner);
      punch();
      ctx.clip('evenodd');
      for (const f of span(folds)) {
        const corner = (k: number) => outline[Math.floor(grit(f * 3 + k, seed + 11) * n)];
        const [a, b, c] = [corner(0), corner(1), corner(2)];
        ctx.fillStyle = withAlpha(color, (0.14 + grit(f, seed) * 0.16) * strength);
        ctx.beginPath();
        ctx.moveTo(...a);
        ctx.lineTo(...b);
        ctx.lineTo(...c);
        ctx.fill();
        // The fold itself is dark on one side and bright on the other
        const bend: Dot = [(a[0] + b[0]) / 2 + (grit(f, seed + 2) - 0.5) * 0.05, (a[1] + b[1]) / 2 + (grit(f, seed + 3) - 0.5) * 0.05];
        const wide = Math.max(0.0045, 0.8 / pixel);
        for (const [by, tone, alpha, blend] of [[0, color, 0.55, true], [wide, look.night ? look.ground : look.shine, 0.42, false]] as const) {
          ctx.globalCompositeOperation = blend ? (look.night ? 'screen' : 'multiply') : 'source-over';
          ctx.strokeStyle = withAlpha(tone, alpha * strength);
          ctx.lineWidth = wide;
          ctx.beginPath();
          ctx.moveTo(a[0] + by, a[1] + by);
          ctx.lineTo(bend[0] + by, bend[1] + by);
          ctx.lineTo(b[0] + by, b[1] + by);
          ctx.stroke();
        }
        ctx.globalCompositeOperation = look.night ? 'screen' : 'multiply';
      }
    }
    ctx.restore();
  }
  /**
   * A few pencil lines, each drawn twice because the first one was nearly right.
   * `free` lines are not on a fish, which matters on a dark ground.
   */
  pencil(path: readonly Dot[], width = 0.009, alpha = 0.9, free = false) {
    const { ctx, look, pixel } = this;
    const wide = Math.max(width * 0.8, 0.9 / pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [by, thin, soft] of [[0, 1, 1], [wide * 0.9, 0.55, 0.55]] as const) {
      ctx.strokeStyle = withAlpha(look.night && !free ? look.ground : look.pencil, alpha * soft);
      ctx.lineWidth = wide * thin;
      ctx.beginPath();
      through(ctx, path.map(([x, y], i): Dot => [x + by * (i % 2 ? 1 : -0.6), y + by * (i % 2 ? -0.4 : 1)]));
      ctx.stroke();
    }
  }
  /** `lid` 0 is wide awake, 0.5 bored, 1 asleep */
  eye(x: number, y: number, r: number, looks: Dot = [0.2, 0], lid = 0) {
    const { ctx, look, pixel } = this;
    const line = Math.max(0.007, 0.9 / pixel);
    ctx.fillStyle = withAlpha(look.shine, 0.95);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    ctx.fillStyle = look.night ? look.ground : look.pencil;
    if (lid < 0.9) {
      ctx.beginPath();
      ctx.arc(x + looks[0] * r, y + looks[1] * r + lid * r * 0.3, r * 0.56, 0, TAU);
      ctx.fill();
    }
    if (lid > 0) {
      const down = mix(-1, 0.3, lid);
      const lidded = span(9).map((i): Dot => {
        const a = mix(Math.PI + Math.asin(-down), TAU - Math.asin(-down), i / 8);
        return [x + Math.cos(a) * r, y + Math.sin(a) * r];
      });
      ctx.fillStyle = look.sheets[wrapIndex(this.seed, look.sheets.length)];
      ctx.beginPath();
      this.trace(lidded);
      ctx.fill();
      ctx.strokeStyle = look.night ? look.ground : look.pencil;
      ctx.lineWidth = line * 1.3;
      ctx.beginPath();
      ctx.moveTo(...lidded[0]);
      ctx.quadraticCurveTo(x, y + down * r + r * 0.3, ...lidded[8]);
      ctx.stroke();
    }
    ctx.strokeStyle = look.night ? look.ground : look.pencil;
    ctx.lineWidth = line;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.stroke();
  }
  /** Glue that came out at the edge and dried clear */
  glue(x: number, y: number, r: number, own: number) {
    const { ctx, look, pixel } = this;
    const blob = span(9).map((i): Dot => polar(r * (0.82 + grit(i, own) * 0.36), (i / 9) * TAU, x, y));
    const outline = around(blob, 90, true);
    ctx.save();
    ctx.globalCompositeOperation = look.night ? 'screen' : 'multiply';
    ctx.fillStyle = withAlpha(look.night ? look.sheets[0] : look.pencil, 0.1);
    ctx.beginPath();
    this.trace(shifted(outline, r * 0.1, r * 0.16));
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = withAlpha(look.shine, look.night ? 0.16 : 0.34);
    ctx.beginPath();
    this.trace(outline);
    ctx.fill();
    ctx.strokeStyle = withAlpha(look.shine, 0.95);
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(r * 0.2, 1.1 / pixel);
    ctx.beginPath();
    ctx.arc(x, y, r * 0.6, Math.PI * 1.05, Math.PI * 1.55);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, r * 0.6, Math.PI * 0.16, Math.PI * 0.24);
    ctx.stroke();
  }
}

// ── Fish. One unit is about the length of the fish, and it looks along the x axis. ─────────

type Hues = readonly [string, string, string];
type Fish = (t: Tissue, hues: Hues, own: readonly number[]) => void;

/** A long strip along a line */
const strip = (path: readonly Dot[], widths: readonly number[]): Dot[] => {
  const edge = (side: number) => path.map(([x, y], i): Dot => {
    const [a, b] = [path[Math.max(0, i - 1)], path[Math.min(path.length - 1, i + 1)]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const w = widths[Math.min(widths.length - 1, i)] * side;
    return [x - ((b[1] - a[1]) / long) * w, y + ((b[0] - a[0]) / long) * w];
  });
  return [...edge(1), ...edge(-1).reverse()];
};
const disc = (x: number, y: number, rx: number, ry = rx, points = 9): Dot[] => span(points).map((i) => [x + Math.cos((i / points) * TAU) * rx, y + Math.sin((i / points) * TAU) * ry]);
/** Lines in a fin that spread from its root */
const rays = (t: Tissue, x: number, y: number, long: number, from: number, to: number, count: number) => {
  for (const i of span(count)) t.pencil([polar(long * 0.3, mix(from, to, i / (count - 1)), x, y), polar(long * (i % 2 ? 0.9 : 0.75), mix(from, to, i / (count - 1)) + 0.06, x, y)], 0.006, 0.6);
};
const gill = (t: Tissue, x: number, h: number, y = 0) => t.pencil([[x, y - h], [x - h * 0.5, y], [x, y + h * 0.9]], 0.011);
/** Pencil scales, only as many as there was patience for */
const scales = (t: Tissue, spots: readonly Dot[], r: number) => {
  for (const [x, y] of spots) t.pencil([[x, y - r], [x - r * 0.8, y], [x, y + r]], 0.006, 0.55);
};

const CARP: readonly Dot[] = [[0.5, 0.03], [0.42, -0.1], [0.24, -0.21], [0, -0.25], [-0.22, -0.16], [-0.38, -0.05], [-0.38, 0.05], [-0.22, 0.15], [0, 0.22], [0.26, 0.19], [0.43, 0.12]];
const TAIL: readonly Dot[] = [[-0.28, 0], [-0.4, -0.08], [-0.56, -0.22], [-0.64, -0.22], [-0.57, -0.02], [-0.65, 0.19], [-0.56, 0.2], [-0.4, 0.08]];
const HEAD: readonly Dot[] = [[0.51, 0.03], [0.43, -0.1], [0.28, -0.2], [0.17, -0.17], [0.13, 0], [0.17, 0.17], [0.28, 0.19], [0.44, 0.12]];

const FISH: Record<string, Fish> = {
  /** Round scales of two colours, and very pleased with them */
  scaled: (t, [a, b, c], own) => {
    t.sheet(TAIL, b, 1);
    t.sheet([[0.2, -0.16], [0.08, -0.34], [-0.08, -0.4], [-0.26, -0.33], [-0.24, -0.14], [0, -0.18]], b, 2);
    t.sheet([[0.1, 0.16], [0.02, 0.32], [-0.08, 0.36], [-0.08, 0.18]], b, 3);
    t.sheet(CARP, a, 4, { folds: 5 });
    if (t.layers > 1) t.sheet(HEAD, a, 5, { folds: 2 });
    if (t.layers > 1) for (const row of span(3)) for (const k of span(4 - (row % 2))) {
      const [x, y] = [0.06 - k * 0.115 - (row % 2) * 0.058, (row - 1) * 0.105 * (1 - k * 0.14)];
      t.sheet(disc(x, y, 0.062 - k * 0.006, 0.066 - k * 0.007, 7), (row + k) % 2 ? c : b, 10 + row * 5 + k, { folds: 0, strength: 0.85 });
    }
    t.sheet([[0.14, 0.04], [0.02, 0.1], [-0.1, 0.2], [-0.02, 0.22], [0.12, 0.14]], c, 6, { folds: 1 });
    gill(t, 0.2, 0.13);
    rays(t, 0.14, 0.08, 0.2, 2.4, 2.75, 3);
    rays(t, -0.3, 0, 0.3, 2.7, 3.6, 5);
    t.eye(0.33, -0.055, 0.052, [0.25, 0]);
    t.pencil([[0.5, 0.05], [0.44, 0.075], [0.38, 0.06]], 0.01);
    if (own[0] < 0.5) t.glue(-0.32, 0.02, 0.032, 3);
  },
  /** A round one, who holds his breath */
  round: (t, [a, b, c]) => {
    for (const i of span(11)) {
      const angle = 0.5 + (i / 11) * (TAU - 1);
      t.sheet([polar(0.27, angle - 0.13, -0.02, 0), polar(0.4, angle, -0.02, 0), polar(0.27, angle + 0.13, -0.02, 0)], b, 20 + i, { folds: 0, smooth: false });
    }
    t.sheet([[-0.28, 0], [-0.42, -0.12], [-0.52, -0.08], [-0.48, 0], [-0.53, 0.09], [-0.42, 0.11]], c, 1, { folds: 1 });
    t.sheet(disc(-0.02, 0, 0.31, 0.3, 11), a, 2, { folds: 5 });
    if (t.layers > 1) t.sheet([[0.24, 0.12], [0.1, 0.1], [-0.14, 0.1], [-0.28, 0.06], [-0.2, 0.24], [0, 0.3], [0.18, 0.24]], c, 3, { folds: 2, strength: 0.8 });
    if (t.layers > 2) for (const [i, [x, y, r]] of ([[-0.06, -0.19, 0.05], [-0.18, -0.09, 0.042], [0.05, -0.1, 0.036], [-0.05, -0.02, 0.05]] as const).entries()) t.sheet(disc(x, y, r), b, 6 + i, { folds: 0 });
    t.sheet([[-0.02, 0.05], [-0.14, 0.0], [-0.2, 0.07], [-0.14, 0.15]], b, 11, { folds: 1 });
    rays(t, 0, 0.06, 0.2, 2.8, 3.35, 3);
    t.eye(0.16, -0.08, 0.06, [0.3, -0.1]);
    // Puffed cheek and a tiny mouth
    t.pencil([[0.12, 0.05], [0.2, 0.02], [0.24, 0.08], [0.18, 0.13]], 0.009);
    t.pencil([[0.262, 0.03], [0.285, 0.008], [0.3, 0.03], [0.282, 0.052], [0.262, 0.03]], 0.01);
  },
  /** A flat one, both eyes on the same side and proud of it */
  flat: (t, [a, b, c]) => {
    t.sheet([[0.46, 0.03], [0.34, -0.2], [0.12, -0.31], [-0.12, -0.29], [-0.32, -0.15], [-0.32, 0.17], [-0.12, 0.31], [0.12, 0.32], [0.34, 0.22]], b, 1, { rough: 0.022, folds: 3 });
    t.sheet([[-0.3, 0], [-0.42, -0.1], [-0.55, -0.13], [-0.53, 0], [-0.55, 0.14], [-0.42, 0.11]], b, 2);
    t.sheet([[0.49, 0.03], [0.36, -0.13], [0.12, -0.21], [-0.14, -0.19], [-0.37, -0.03], [-0.37, 0.05], [-0.14, 0.21], [0.12, 0.23], [0.36, 0.17]], a, 3, { folds: 5 });
    if (t.layers > 1) for (const [i, [x, y, r]] of ([[0.06, 0.08, 0.06], [-0.1, -0.08, 0.07], [-0.2, 0.06, 0.045], [0.1, -0.1, 0.045], [-0.04, 0.12, 0.035]] as const).entries()) t.sheet(disc(x, y, r, r * 0.85), c, 6 + i, { folds: 0 });
    rays(t, 0, 0, 0.36, 1.15, 2.1, 6);
    rays(t, 0, 0, 0.34, -2.1, -1.1, 6);
    t.pencil([[0.2, 0.02], [0, 0.0], [-0.18, 0.02], [-0.34, 0.01]], 0.008, 0.7);
    t.eye(0.35, -0.035, 0.045, [0.1, -0.35]);
    t.eye(0.24, -0.1, 0.05, [0.1, -0.35]);
    t.pencil([[0.47, 0.07], [0.41, 0.1], [0.36, 0.07]], 0.011);
  },
  /** All sails and no hurry */
  sail: (t, [a, b, c]) => {
    t.sheet([[0.1, -0.2], [-0.02, -0.42], [-0.22, -0.62], [-0.34, -0.66], [-0.26, -0.42], [-0.2, -0.16]], b, 1);
    t.sheet([[0.1, 0.2], [-0.02, 0.4], [-0.2, 0.58], [-0.32, 0.62], [-0.25, 0.4], [-0.2, 0.16]], b, 2);
    t.sheet([[-0.18, 0], [-0.3, -0.08], [-0.44, -0.17], [-0.42, 0], [-0.44, 0.16], [-0.3, 0.08]], c, 3, { folds: 2 });
    t.sheet([[0.36, 0.02], [0.26, -0.1], [0.08, -0.24], [-0.1, -0.23], [-0.24, -0.06], [-0.24, 0.06], [-0.1, 0.23], [0.08, 0.25], [0.26, 0.13]], a, 4, { folds: 4 });
    if (t.layers > 1) for (const [i, [x, h, w]] of ([[0.12, 0.23, 0.03], [-0.02, 0.27, 0.045], [-0.17, 0.17, 0.03]] as const).entries()) t.sheet(strip([[x, -h], [x - 0.02, 0], [x, h]], [w, w, w]), c, 6 + i, { folds: 1, strength: 0.9 });
    t.pencil([[0.06, 0.24], [0.14, 0.42], [0.06, 0.6]], 0.01, 0.9, true);
    rays(t, 0.02, -0.18, 0.44, -2.35, -1.85, 4);
    rays(t, 0.02, 0.18, 0.4, 1.9, 2.35, 4);
    t.eye(0.215, -0.02, 0.042, [0.1, 0], 0.5);
    t.pencil([[0.36, 0.035], [0.32, 0.05], [0.3, 0.075]], 0.01);
  },
  /** Torn once and mended with a strip */
  mended: (t, [a, b, c]) => {
    t.sheet(shifted(TAIL, 0.01, -0.015), b, 1);
    t.sheet([[0.22, -0.2], [0.1, -0.35], [-0.1, -0.36], [-0.2, -0.28], [-0.12, -0.2]], b, 2, { folds: 2 });
    // Two halves that do not quite meet
    t.sheet([[0.5, 0.03], [0.42, -0.11], [0.24, -0.21], [0.05, -0.245], [0.09, -0.1], [0.03, 0.02], [0.08, 0.12], [0.03, 0.225], [0.26, 0.2], [0.43, 0.12]], a, 3, { folds: 3, rough: 0.014 });
    t.sheet([[0.0, -0.27], [-0.22, -0.19], [-0.4, -0.06], [-0.4, 0.03], [-0.24, 0.13], [-0.03, 0.2], [0.02, 0.1], [-0.03, 0.0], [0.03, -0.12]], a, 4, { folds: 3, rough: 0.014 });
    if (t.layers > 1) t.sheet(HEAD, c, 5, { folds: 2, strength: 0.75 });
    const patch = (turn: number, x: number, y: number, long: number): Dot[] => strip([polar(-long, turn, x, y), polar(-long * 0.4, turn, x, y), polar(long * 0.4, turn, x, y), polar(long, turn, x, y)], [0.05, 0.047, 0.05, 0.048]);
    t.sheet(patch(0.16, 0.02, -0.02, 0.17), c, 6, { folds: 2, smooth: false });
    // Stitches in pencil, in case the glue gives up
    for (const i of span(5)) t.pencil([[-0.1 + i * 0.055, -0.085 + i * 0.01], [-0.085 + i * 0.055, 0.02 + i * 0.01]], 0.009, 0.8);
    gill(t, 0.23, 0.12);
    t.eye(0.34, -0.05, 0.05, [0.15, 0.15], 0.35);
    t.pencil([[0.5, 0.06], [0.45, 0.07], [0.39, 0.1]], 0.011);
    t.glue(0.17, 0.045, 0.028, 5);
    t.glue(-0.14, -0.06, 0.022, 8);
  },
  /** The bubbles came from somewhere */
  punched: (t, [a, b, c]) => {
    const holes = [[0.08, -0.12, 0.034], [-0.03, 0.04, 0.045], [-0.14, -0.08, 0.036], [0.12, 0.06, 0.028], [-0.24, 0.03, 0.026], [-0.06, -0.16, 0.022]] as const;
    t.sheet([[-0.28, 0], [-0.4, -0.1], [-0.5, -0.27], [-0.62, -0.3], [-0.54, -0.08], [-0.52, 0.06], [-0.6, 0.24], [-0.48, 0.23], [-0.38, 0.08]], c, 1);
    t.sheet([[0.24, -0.2], [0.02, -0.33], [-0.2, -0.3], [-0.3, -0.16], [0, -0.2]], b, 2, { folds: 2 });
    t.sheet(CARP, a, 3, { folds: 5, holes });
    if (t.layers > 1) t.sheet(HEAD, b, 4, { folds: 2, strength: 0.7 });
    t.sheet([[0.08, 0.13], [-0.02, 0.24], [-0.12, 0.34], [-0.16, 0.26], [-0.08, 0.14]], b, 5, { folds: 1 });
    t.eye(0.34, -0.06, 0.055, [-0.35, -0.2]);
    t.pencil([[0.49, 0.06], [0.45, 0.08], [0.44, 0.04], [0.49, 0.03]], 0.01);
    t.pencil([[0.25, -0.13], [0.34, -0.155], [0.41, -0.13]], 0.009);
    gill(t, 0.21, 0.12);
    // Out they float
    for (const [i, [x, y, r]] of ([[0.0, -0.42, 0.045], [-0.12, -0.52, 0.036], [0.12, -0.5, 0.034], [0.04, -0.62, 0.026], [-0.02, -0.72, 0.022]] as const).entries()) t.sheet(disc(x, y, r, r, 10), i % 3 === 1 ? b : a, 10 + i, { folds: 0, rough: 0.003 });
  },
  /** Whiskers in pencil, and not amused */
  whiskers: (t, [a, b, c]) => {
    t.sheet([[-0.28, 0], [-0.42, -0.12], [-0.6, -0.14], [-0.64, 0.02], [-0.58, 0.16], [-0.42, 0.13]], b, 1, { folds: 3 });
    t.sheet([[0.1, -0.13], [0.02, -0.28], [-0.06, -0.3], [-0.08, -0.12]], c, 2, { folds: 1 });
    t.sheet([[-0.02, 0.12], [-0.2, 0.24], [-0.36, 0.2], [-0.3, 0.08]], c, 3, { folds: 1 });
    t.sheet([[0.5, 0.02], [0.44, -0.12], [0.3, -0.18], [0.12, -0.15], [-0.14, -0.1], [-0.4, -0.05], [-0.4, 0.06], [-0.14, 0.13], [0.14, 0.17], [0.32, 0.18], [0.46, 0.12]], a, 4, { folds: 5 });
    if (t.layers > 1) t.sheet([[0.51, 0.02], [0.45, -0.12], [0.3, -0.18], [0.16, -0.14], [0.14, 0.02], [0.18, 0.16], [0.32, 0.18], [0.46, 0.12]], b, 5, { folds: 2, strength: 0.8 });
    if (t.layers > 2) t.sheet(strip([[0.1, -0.02], [-0.1, 0], [-0.36, 0.01]], [0.035, 0.03, 0.012]), c, 6, { folds: 0 });
    t.sheet([[0.16, 0.07], [0.02, 0.13], [-0.04, 0.24], [0.08, 0.2], [0.18, 0.13]], c, 7, { folds: 1 });
    t.eye(0.35, -0.07, 0.042, [0.2, 0.1], 0.55);
    t.pencil([[0.29, -0.13], [0.36, -0.13], [0.42, -0.095]], 0.014);
    t.pencil([[0.49, 0.045], [0.42, 0.04], [0.34, 0.09]], 0.012);
    for (const [dx, dy] of [[0.2, 0.12], [0.16, 0.2], [0.04, 0.24]]) t.pencil([[0.44, 0.07], [0.44 + dx * 0.5, 0.07 + dy * 0.8], [0.44 + dx, 0.07 + dy]], 0.009, 0.9, true);
    t.pencil([[0.46, 0.0], [0.6, -0.1], [0.68, -0.06]], 0.009, 0.9, true);
  },
  /** Longer than planned: there was a strip left over */
  ribbon: (t, [a, b, c]) => {
    const line = span(9).map((i): Dot => [0.5 - i * 0.145, Math.sin(i * 0.95 + 0.2) * (0.06 + i * 0.008)]);
    t.sheet(strip(shifted(line.slice(1), 0, -0.07), [0.01, 0.05, 0.06, 0.055, 0.06, 0.05, 0.04, 0.01]), b, 1, { rough: 0.02, folds: 2 });
    t.sheet(strip(line, [0.05, 0.078, 0.08, 0.078, 0.074, 0.066, 0.054, 0.04, 0.008]), a, 2, { folds: 5 });
    if (t.layers > 1) for (const i of [2, 3, 4, 5, 6]) t.sheet(strip([[line[i][0] - 0.01, line[i][1] - 0.09 + i * 0.006], [line[i][0] + 0.012, line[i][1] + 0.09 - i * 0.006]], [0.026, 0.03]), c, 4 + i, { folds: 0 });
    t.sheet([[0.32, 0.05], [0.24, 0.06], [0.16, 0.15], [0.24, 0.16]], b, 3, { folds: 0 });
    t.eye(0.44, -0.0, 0.036, [0, 0], 1);
    t.pencil([[0.54, 0.05], [0.49, 0.06], [0.45, 0.07]], 0.01);
    gill(t, 0.345, 0.05, 0.075);
  },
  /** Brings his own light */
  lantern: (t, [a, b, c]) => {
    t.sheet([[-0.2, 0], [-0.32, -0.12], [-0.46, -0.14], [-0.42, 0.02], [-0.46, 0.16], [-0.32, 0.13]], b, 1, { folds: 2 });
    t.sheet([[0.04, -0.22], [-0.08, -0.36], [-0.2, -0.34], [-0.2, -0.16]], b, 2, { folds: 1 });
    t.sheet([[0.36, 0.0], [0.3, -0.16], [0.12, -0.27], [-0.08, -0.25], [-0.26, -0.07], [-0.26, 0.08], [-0.1, 0.24], [0.12, 0.27], [0.34, 0.2], [0.42, 0.1]], a, 3, { folds: 5 });
    // A mouth as wide as the fish, with a smile as crooked as a tear can be
    if (t.layers > 1) t.sheet([[0.42, 0.09], [0.3, 0.05], [0.14, 0.08], [0.04, 0.14], [0.12, 0.27], [0.34, 0.21]], b, 4, { folds: 1 });
    t.pencil([[0.41, 0.09], [0.3, 0.06], [0.14, 0.085], [0.06, 0.04]], 0.013);
    for (const i of span(4)) t.pencil([[0.14 + i * 0.065, 0.08 - i * 0.006], [0.165 + i * 0.065, 0.13 - i * 0.006], [0.19 + i * 0.065, 0.075 - i * 0.006]], 0.008);
    t.sheet(disc(0.46, -0.24, 0.17), c, 6, { folds: 0, strength: 0.32 });
    t.sheet(disc(0.46, -0.24, 0.08), c, 5, { folds: 1 });
    t.pencil([[0.14, -0.27], [0.24, -0.42], [0.4, -0.42], [0.46, -0.32]], 0.013, 0.9, true);
    t.sheet([[-0.04, 0.04], [-0.16, 0.02], [-0.2, 0.12], [-0.08, 0.14]], c, 7, { folds: 0 });
    t.eye(0.17, -0.1, 0.055, [0.4, -0.25]);
  },
  /** Shy. Somebody has put weed in front of it, and that was kind. */
  shy: (t, [a, b, c]) => {
    t.sheet(TAIL.map(([x, y]): Dot => [x * 0.94 + 0.02, y * 0.8]), b, 1);
    t.sheet([[0.12, -0.18], [-0.02, -0.33], [-0.18, -0.32], [-0.16, -0.16]], b, 2, { folds: 1 });
    t.sheet([[0.44, 0.02], [0.36, -0.13], [0.18, -0.22], [-0.06, -0.21], [-0.32, -0.06], [-0.32, 0.06], [-0.06, 0.21], [0.18, 0.22], [0.36, 0.15]], a, 3, { folds: 4 });
    if (t.layers > 1) t.sheet(disc(0.29, 0.07, 0.07), c, 4, { folds: 0, strength: 0.8 });
    t.sheet([[0.1, 0.03], [-0.04, 0.02], [-0.12, 0.12], [0.02, 0.15]], c, 5, { folds: 1 });
    gill(t, 0.13, 0.12);
    t.eye(0.265, -0.055, 0.062, [-0.35, 0.25]);
    t.pencil([[0.42, 0.06], [0.39, 0.075], [0.37, 0.06]], 0.01);
  },
};

/** The big ones and the middle ones, dealt in a fixed order */
const LARGE = ['scaled', 'round', 'mended', 'sail', 'punched', 'shy', 'flat', 'whiskers'] as const;
const MIDDLE = ['flat', 'ribbon', 'lantern', 'scaled', 'round', 'whiskers', 'sail', 'punched'] as const;

function fry(t: Tissue, [a, b]: Hues, asleep: boolean) {
  t.sheet([[-0.22, 0], [-0.5, -0.24], [-0.44, 0], [-0.5, 0.24]], b, 1, { folds: 0, smooth: false });
  t.sheet([[0.5, 0.02], [0.26, -0.2], [0, -0.23], [-0.3, 0], [0, 0.22], [0.26, 0.2]], a, 2, { folds: 1, rough: 0.02 });
  t.eye(0.24, -0.04, 0.075, [0.2, 0], asleep ? 1 : 0);
}

/** Seaweed from a long strip that was torn, not cut */
function weed(t: Tissue, x: number, y: number, long: number, color: string, own: readonly number[]) {
  const wave = own[0] * TAU;
  const wide = 0.045 + own[1] * 0.05;
  const path = span(9).map((i): Dot => [x + Math.sin(wave + i * 0.8) * 0.09 + (own[2] - 0.5) * i * 0.05, y - (i / 8) * long]);
  t.sheet(strip(path, [wide * 0.8, wide, wide * 1.1, wide * 0.92, wide, wide * 0.85, wide * 0.8, wide * 0.55, 0.012]), color, Math.round(own[3] * 90), { folds: 3, rough: 0.012, strength: 0.8 });
  if (own[4] < 0.45) for (const i of [2, 3, 4, 5, 6]) {
    const [px, py] = path[i];
    const s = i % 2 ? 1 : -1;
    t.sheet([[px, py + 0.06], [px + s * 0.1, py - 0.03], [px + s * 0.2, py - 0.16], [px + s * 0.08, py - 0.12], [px, py - 0.04]], color, 40 + i, { folds: 0, strength: 0.8 });
  }
}

// scheme-mode: semantic — bg as a quiet ground, foregrounds as sheets of tissue that mix where they meet, the darkest as pencil
export const tissuePaperFish: PatternGenerator = {
  name: 'tissue-paper-fish',
  displayName: 'Tissue Paper Fish',
  description:
    'Fish torn from tissue paper swim over each other, and where two meet a third colour appears: a round one, a flat one, a shy one behind weed, one mended with a strip, one that lost its bubbles to the hole punch, with glue that shines.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fishSize = getParam(options, paramDefs, 'fishSize');
    const layers = getParam(options, paramDefs, 'layers');
    const seaweed = getParam(options, paramDefs, 'seaweed');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 82);

    const night = lightness(bg) < contrastRatio(bg, '#ffffff');
    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    let [light, dark] = [byLight[0], byLight[byLight.length - 1]];
    if (contrastRatio(light, dark) < 6) [light, dark] = [lerpColor(light, '#ffffff', 0.75), lerpColor(dark, '#000000', 0.75)];
    const ground = night ? lerpColor(bg, dark, 0.35) : lerpColor(bg, light, 0.6);
    // Tissue lets light through: strong colours are thinned, on a dark ground weak ones glow more
    const tissue = (color: string) => {
      let sheet = color;
      for (let i = 0; i < 12; i++) {
        const value = lightness(sheet);
        if (night) sheet = value > 6.6 ? lerpColor(sheet, dark, 0.1) : value < 3.8 ? lerpColor(sheet, light, 0.12) : sheet;
        else sheet = value < 8.4 ? lerpColor(sheet, light, 0.12) : value > 15 ? lerpColor(sheet, dark, 0.05) : sheet;
      }
      return sheet;
    };
    const [slideX, slideY, hueRoll, weedRoll, dealRoll] = rolls(forkRand(rand), 5);
    const vivid = fgColors.filter((color, i) => fgColors.indexOf(color) === i && contrastRatio(color, bg) > 1.25);
    const sheets = (vivid.length > 0 ? vivid : [night ? light : dark]).map(tissue);
    while (sheets.length < 3) sheets.push(lerpColor(sheets[0], sheets.length % 2 ? (night ? dark : light) : night ? light : dark, sheets.length % 2 ? 0.42 : 0.2));
    const look: Look = { ground, sheets, pencil: night ? light : dark, shine: light, night };
    const hue = (i: number) => sheets[wrapIndex(i + Math.floor(hueRoll * sheets.length), sheets.length)];

    const placeAt = forkPlaces(rand);
    const grain = forkRand(rand);
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const page = new Tissue(ctx, look, unit, layers, 1);

    const [CELL, LINE] = [1.94, 1.26];
    const [offX, offY] = [(slideX - 0.5) * CELL, (slideY - 0.5) * LINE];
    const cells: { row: number; col: number; x: number; y: number; serial: number; own: number[] }[] = [];
    for (let row = Math.floor((-halfY - offY) / LINE) - 2; row * LINE + offY < halfY + 1.6 + LINE; row++) for (let col = Math.floor((-halfX - offX) / CELL) - 1; col * CELL + offX < halfX + CELL; col++) {
      const own = rolls(placeAt(row, col), 40);
      cells.push({ row, col, own, x: (col + (wrapIndex(row, 2) ? 0.16 : -0.08)) * CELL + offX, y: (row + (wrapIndex(col, 2) ? 0.5 : 0)) * LINE + offY, serial: col + row * 3 + Math.floor(dealRoll * 8) });
    }
    const seen = (x: number, y: number, r: number) => Math.abs(x) < halfX + r && Math.abs(y) < halfY + r;
    const large = (serial: number) => LARGE[wrapIndex(serial, LARGE.length)];
    const huesOf = (k: number): Hues => [hue(k), hue(k + 1), hue(k + 2)];

    // Large pale pieces, so that the water is not quite empty
    if (layers > 2) for (const { x, y, own } of cells) {
      if (own[0] < 0.7) page.sheet(span(8).map((i) => polar((0.5 + own[1 + (i % 4)] * 0.4) * (i % 2 ? 1 : 0.8), (i / 8) * TAU, x + 0.9 + own[5] * 0.4, y - 0.3)).map(([px, py]): Dot => [px, y - 0.3 + (py - y + 0.3) * 0.62]), hue(Math.floor(own[6] * 5)), Math.round(own[7] * 50), { strength: layers > 3 ? 0.26 : 0.15, folds: 3, rough: 0.02 });
    }
    const weeds = (front: boolean) => {
      for (const { x, y, own, serial } of cells) {
        const shy = large(serial) === 'shy';
        for (const k of span(4)) {
          const roll = own.slice(8 + k * 4);
          const [wx, wy, long] = shy ? [x + [0.08, 0.36, 0.56, -0.3][k] * fishSize * (own[30] < 0.5 ? 1 : -1), y + 0.8 + roll[1] * 0.2, 1.4 + roll[2] * 0.5] : [x + CELL * 0.5 + (k - 1.5) * 0.19 + roll[0] * 0.12, y + 0.9 + roll[1] * 0.4, 1.2 + roll[2] * 1.1];
          // The shy one keeps its cover whatever the slider says
          if ((shy ? k < 2 || roll[3] < seaweed : roll[3] < seaweed * 0.95 && own[29] < 0.62) && front === shy && seen(wx, wy - long / 2, long)) weed(page, wx, wy, long, hue(Math.floor(weedRoll * 5) + (k % 2) + (own[28] < 0.3 ? 1 : 0)), roll);
        }
      }
    };
    weeds(false);
    for (const { x, y, own, serial } of cells) if (seen(x, y, 1.3)) {
      const kind = large(serial);
      page.at(x + (own[24] - 0.5) * 0.2, y + (own[25] - 0.5) * 0.26, 1.52 * fishSize, (t) => {
        if (layers > 3) t.sheet(disc(-0.05, 0.02, 0.42, 0.24), hue(serial + 3), 60, { strength: 0.4, folds: 3, rough: 0.02 });
        FISH[kind](t, huesOf(serial), own);
      }, (own[26] - 0.5) * 0.36, own[30] < 0.5, wrapIndex(serial, 97));
    }
    weeds(true);
    // The middle ones swim where four big ones leave a gap, and go over them
    for (const { col, x, y, own, serial } of cells) {
      const [mx, my] = [x + CELL * 0.5 + (own[31] - 0.5) * 0.3, y + (wrapIndex(col, 2) ? -0.26 : 0.26) * LINE + (own[32] - 0.5) * 0.36];
      if (!seen(mx, my, 0.8)) continue;
      if (own[33] < 0.66) page.at(mx, my, 0.84 * fishSize, (t) => FISH[MIDDLE[wrapIndex(serial + Math.floor(serial / 8), MIDDLE.length)]](t, huesOf(serial + 2), own.slice(5)), (own[34] - 0.5) * 0.7, own[35] < 0.5, 41 + wrapIndex(serial, 89));
      else for (const k of span(6)) {
        // A small school. One of them has turned round, one has dropped off.
        const turned = k === 4;
        page.at(mx + (own[35] < 0.5 ? -1 : 1) * (0.42 - k * 0.17 + (k % 2) * 0.06), my + (k % 3 - 1) * 0.19 + own[36 + (k % 3)] * 0.05, 0.27 * fishSize, (t) => fry(t, huesOf(serial + (turned ? 1 : 2)), k === 5), (own[36] - 0.5) * 0.4 + (k === 5 ? 0.5 : 0), own[35] < 0.5 !== turned, 60 + k);
      }
    }
    // Punched bubbles and drops of glue
    for (const { x, y, own } of cells) for (const k of span(3)) {
      const [bx, by] = [x + 0.7 + own[k + 9] * 0.7, y - 0.5 - k * 0.13 - own[k + 14] * 0.1];
      if (!seen(bx, by, 0.2)) continue;
      page.sheet(disc(bx, by, 0.055 - k * 0.012, 0.055 - k * 0.012, 10), hue(k + Math.floor(own[39] * 4)), k, { folds: 0, rough: 0.003 });
      if (k === 0) page.glue(x + (own[37] - 0.5) * 1.1, y + 0.2 + own[38] * 0.2, 0.034 + own[36] * 0.02, 4);
    }
    ctx.restore();
    paperGrain(ctx, grain, { width, height, strength: 0.03, size: 1.2 });
  },
};
