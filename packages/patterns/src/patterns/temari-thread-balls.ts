import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkRand, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ballSize', label: 'Ball Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'threadDensity', label: 'Thread Density', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'designMix', label: 'Design Mix (chrysanthemums to all)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Vec = readonly [number, number, number];

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unitVec = (v: Vec): Vec => {
  const length = Math.hypot(...v) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
};

/** Everything drawn on one ball. Threads are placed on a unit sphere and seen from +z. */
class Ball {
  constructor(
    private readonly ctx: Ctx,
    /** Where the ball's own x, y and z axes point after it has been turned. */
    private readonly axes: readonly [Vec, Vec, Vec],
    /** Radius in pixels, for the level of detail. */
    readonly px: number,
    readonly density: number,
  ) {}

  /** Threads that fit side by side into `angle` (radians). */
  threads(angle: number, min = 2): number {
    const wanted = (angle / 0.034) * this.density;
    return Math.max(min, Math.round(Math.min(wanted, (angle * this.px) / 1.95)));
  }

  /** False when a design of this size around `axis` lies wholly on the far side. */
  shows(axis: Vec, reach: number): boolean {
    return this.turn(axis)[2] > -Math.sin(Math.min(reach, Math.PI / 2));
  }

  private turn([x, y, z]: Vec): Vec {
    const [a, b, c] = this.axes;
    return [a[0] * x + b[0] * y + c[0] * z, a[1] * x + b[1] * y + c[1] * z, a[2] * x + b[2] * y + c[2] * z];
  }

  /** Add the visible part of a line through points on the sphere to the current path. */
  private follow(points: readonly Vec[]): void {
    let before: Vec | undefined;
    for (const point of points) {
      const p = this.turn(point);
      if (p[2] >= 0) {
        if (!before) this.ctx.moveTo(p[0], p[1]);
        else {
          if (before[2] < 0) this.ctx.moveTo(...this.rim(before, p));
          this.ctx.lineTo(p[0], p[1]);
        }
      } else if (before && before[2] >= 0) this.ctx.lineTo(...this.rim(before, p));
      before = p;
    }
  }

  private rim(a: Vec, b: Vec): [number, number] {
    const t = a[2] / (a[2] - b[2]);
    const x = a[0] + (b[0] - a[0]) * t;
    const y = a[1] + (b[1] - a[1]) * t;
    const length = Math.hypot(x, y) || 1;
    return [x / length, y / length];
  }

  /** The shortest way from one place on the ball to the next, as a tight thread lies. */
  geodesic(from: Vec, to: Vec): void {
    const angle = Math.acos(Math.max(-1, Math.min(1, dot(from, to))));
    const steps = Math.max(2, Math.ceil(angle * Math.min(12, 2 + this.px / 16)));
    const sin = Math.sin(angle) || 1;
    this.follow(
      Array.from({ length: steps + 1 }, (_, i): Vec => {
        const a = Math.sin(angle * (1 - i / steps)) / sin;
        const b = Math.sin((angle * i) / steps) / sin;
        return [from[0] * a + to[0] * b, from[1] * a + to[1] * b, from[2] * a + to[2] * b];
      }),
    );
  }

  /** A thread that runs around `axis` at a distance of `angle` from it. */
  circle(axis: Vec, angle: number): void {
    const [u, v] = basisOf(axis);
    const steps = Math.ceil(Math.min(56, 14 + this.px / 4));
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);
    this.follow(
      Array.from({ length: steps + 1 }, (_, i): Vec => {
        const a = (i / steps) * TAU;
        const c = Math.cos(a) * sin;
        const s = Math.sin(a) * sin;
        return [axis[0] * cos + u[0] * c + v[0] * s, axis[1] * cos + u[1] * c + v[1] * s, axis[2] * cos + u[2] * c + v[2] * s];
      }),
    );
  }

  stroke(color: string, width: number, draw: () => void): void {
    this.ctx.beginPath();
    draw();
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = width;
    this.ctx.stroke();
  }
}

function basisOf(axis: Vec): readonly [Vec, Vec] {
  const u = unitVec(cross(axis, Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  return [u, cross(axis, u)];
}

/** A place at `angle` from `axis`, in the direction `turn` around it. */
function placeAround(axis: Vec, [u, v]: readonly [Vec, Vec], turn: number, angle: number): Vec {
  const c = Math.cos(turn) * Math.sin(angle);
  const s = Math.sin(turn) * Math.sin(angle);
  const k = Math.cos(angle);
  return [axis[0] * k + u[0] * c + v[0] * s, axis[1] * k + u[1] * c + v[1] * s, axis[2] * k + u[2] * c + v[2] * s];
}

interface Silk {
  color: string;
  /** Every other thread is a little darker, so single threads can be told apart. */
  shade: string;
}

const silkOf = (color: string): Silk => ({
  color,
  shade: contrastRatio(color, '#000000') < 2 ? lighten(color, 0.2) : darken(color, 0.76),
});

/** Which silk thread number `i` of `count` has: broad bands with fine contrast lines between them. */
function bandSilk(silks: readonly Silk[], i: number, count: number, bands: number): Silk {
  const at = (i / count) * bands;
  const band = Math.floor(at);
  return silks[band % silks.length];
}

function drawObi(ball: Ball, axis: Vec, silks: readonly Silk[], half: number): void {
  const count = ball.threads(half * 2, 5);
  const width = ((half * 2) / count) * 1.12;
  for (let i = 0; i < count; i++) {
    const edge = Math.abs((i + 0.5) / count - 0.5) * 2;
    const silk = silks[edge > 0.78 ? 1 % silks.length : edge > 0.5 ? 2 % silks.length : 0];
    ball.stroke(i % 2 ? silk.shade : silk.color, width, () => ball.circle(axis, Math.PI / 2 - half + ((i + 0.5) / count) * half * 2));
  }
}

/** Zigzag rounds between `count` guide lines, in two sets that lie over each other. */
function drawKiku(ball: Ball, axis: Vec, silks: readonly Silk[], points: number, reach: number): void {
  if (!ball.shows(axis, reach)) return;
  const basis = basisOf(axis);
  const spread = reach * 0.62;
  const rounds = ball.threads(spread, 5);
  const width = (spread / rounds) * 1.0;
  const step = Math.PI / points;
  for (let i = 0; i < rounds; i++) {
    const outer = reach - spread + ((i + 1) / rounds) * spread;
    const inner = 0.07 + (i / rounds) * reach * 0.24;
    const silk = bandSilk(silks, i, rounds, 5);
    for (const set of [0, 1]) {
      ball.stroke(i % 2 ? silk.shade : silk.color, width, () => {
        for (let k = 0; k < points; k++) {
          const tip = (k * 2 + set) * step;
          const point = placeAround(axis, basis, tip, outer);
          ball.geodesic(placeAround(axis, basis, tip - step, inner), point);
          ball.geodesic(point, placeAround(axis, basis, tip + step, inner));
        }
      });
    }
  }
}

/** Nested polygons that grow outwards, `sets` of them turned against each other and worked band by band. */
function drawPolygons(ball: Ball, axis: Vec, silks: readonly Silk[], corners: number, sets: number, from: number, to: number, bands: number, turn = 0): void {
  if (!ball.shows(axis, to)) return;
  const basis = basisOf(axis);
  const slope = Math.cos(Math.PI / corners);
  // Distance from the axis to the middle of an edge whose corners are at `angle`.
  const middle = (angle: number) => Math.atan(Math.tan(angle) * slope);
  const rounds = ball.threads((middle(to) - middle(from)) / bands, 1);
  const total = rounds * bands;
  const cornerAt = (i: number) => {
    const m = middle(from) + (i / total) * (middle(to) - middle(from));
    return Math.atan(Math.tan(m) / slope);
  };
  const width = ((middle(to) - middle(from)) / total) * 1.15;
  for (let band = 0; band < bands; band++) {
    for (let set = 0; set < sets; set++) {
      const silk = silks[(band + (sets > 1 ? set * 2 : 0)) % silks.length];
      const offset = turn + (set / sets) * (TAU / corners);
      for (let i = 0; i < rounds; i++) {
        const angle = cornerAt(band * rounds + i + 0.5);
        ball.stroke(i % 2 ? silk.shade : silk.color, width, () => {
          for (let k = 0; k < corners; k++) {
            ball.geodesic(
              placeAround(axis, basis, offset + (k / corners) * TAU, angle),
              placeAround(axis, basis, offset + ((k + 1) / corners) * TAU, angle),
            );
          }
        });
      }
    }
  }
}

const CUBE: readonly Vec[] = [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]];
const GOLDEN = (1 + Math.sqrt(5)) / 2;
const TWELVE: readonly Vec[] = [1, -1].flatMap((a) =>
  [GOLDEN, -GOLDEN].flatMap((b): Vec[] => [unitVec([0, a, b]), unitVec([a, b, 0]), unitVec([b, 0, a])]),
);

function drawDesign(ball: Ball, kind: number, silks: readonly Silk[], variant: number): void {
  const pole: Vec = [0, 0, 1];
  const south: Vec = [0, 0, -1];
  if (kind === 0) {
    const points = [8, 10, 12, 6][Math.floor(variant * 4)];
    for (const axis of [pole, south]) drawKiku(ball, axis, silks, points, 1.36);
    drawObi(ball, pole, [silks[silks.length - 1], ...silks], 0.12);
  } else if (kind === 1) {
    // Squares around six centres. Their corners meet, so the ball looks woven.
    for (const axis of CUBE) {
      const [u, v] = basisOf(axis);
      // Line the corners up with the neighbouring centres.
      const aligned = [u, v].some((side) => CUBE.some((other) => dot(side, other) > 0.99)) ? 0 : Math.PI / 4;
      drawPolygons(ball, axis, silks, 4, 1, 0.06, 0.84, 6, aligned);
    }
  } else if (kind === 2) {
    const corners = variant < 0.5 ? 3 : 4;
    for (const axis of [pole, south]) {
      drawPolygons(ball, axis, silks, corners, 2, corners === 3 ? 0.62 : 0.5, 1.22, 4);
      drawKiku(ball, axis, [...silks].reverse(), corners * 2, corners === 3 ? 0.36 : 0.4);
    }
    drawObi(ball, pole, silks, 0.1);
  } else if (kind === 3) {
    // Twelve pentagon stars.
    TWELVE.forEach((axis, i) => {
      const silk = [silks[i % silks.length], silks[(i + 1) % silks.length], silks[(i + 2) % silks.length]];
      drawKiku(ball, axis, silk, 5, 0.62);
    });
  } else {
    for (const axis of [CUBE[2], CUBE[4], CUBE[0]]) drawObi(ball, axis, silks, 0.24);
    if (ball.px < 18) return;
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) drawKiku(ball, unitVec([x, y, z]), silks, 6, 0.5);
  }
}

/** Hanging tassel. Its knot sits on (0, 0) and the fringe points along +x. */
function drawTassel(ctx: Ctx, silk: Silk, band: Silk, size: number, rand: Rand): void {
  const strands = 9;
  ctx.lineCap = 'round';
  for (let i = 0; i < strands; i++) {
    const t = (i / (strands - 1)) * 2 - 1;
    const sway = (rand() - 0.5) * 0.12;
    ctx.beginPath();
    ctx.moveTo(size * 0.2, t * size * 0.1);
    ctx.quadraticCurveTo(size * 0.55, t * size * 0.24, size * (1.14 - Math.abs(t) * 0.1 + sway), t * size * 0.32);
    ctx.strokeStyle = i % 2 ? silk.shade : silk.color;
    ctx.lineWidth = size * 0.1;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(size * 0.12, 0, size * 0.17, 0, TAU);
  ctx.fillStyle = silk.color;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(size * 0.29, -size * 0.15);
  ctx.lineTo(size * 0.29, size * 0.15);
  ctx.strokeStyle = band.color;
  ctx.lineWidth = size * 0.1;
  ctx.stroke();
}

// scheme-mode: semantic — wound balls and silk threads from fgColors, bg joins in as a pale thread
export const temariThreadBalls: PatternGenerator = {
  name: 'temari-thread-balls',
  displayName: 'Temari Thread Balls',
  description:
    'Japanese temari balls wound with silk thread: embroidered chrysanthemums, stars, woven diamonds and sashes that bend around each sphere, with tassels and loose thread ends.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const ballSize = getParam(options, paramDefs, 'ballSize');
    const threadDensity = getParam(options, paramDefs, 'threadDensity');
    const designMix = getParam(options, paramDefs, 'designMix');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const colors = [...new Set(withoutColor(fgColors, bg))];
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.27 * ballSize, jitter: 0.1 },
        { radius: 0.155 * ballSize, jitter: 0.14 },
        { radius: 0.062 * ballSize, jitter: 0.2, fill: 0.75 },
      ],
    });

    ctx.lineJoin = 'round';
    for (const item of items) {
      const random = item.rand;
      const [baseRoll, kindRoll, mixRoll, variant, tasselRoll, tilt, spin] = Array.from({ length: 7 }, random);
      const details = forkRand(random);
      const base = colors[Math.floor(baseRoll * colors.length)];
      const others = colors.filter((color) => color !== base);
      const shift = Math.floor(details() * Math.max(1, others.length));
      const rotated = [...others.slice(shift), ...others.slice(0, shift)];
      const strong = rotated.filter((color) => contrastRatio(color, base) >= 1.7);
      const weak = rotated.filter((color) => !strong.includes(color));
      const pale = contrastRatio(bg, base) >= 1.7 ? [lerpColor(bg, base, 0.12)] : [];
      const chosen = [...strong.slice(0, 1), ...pale, ...strong.slice(1, 3), ...weak].slice(0, 4);
      if (chosen.length < 3) chosen.push(lerpColor(base, bg, 0.45), ...(chosen.length < 2 ? [darken(base, 0.6)] : []));
      const silks = chosen.map(silkOf);
      const wound = silkOf(base);
      const r = item.r;

      ctx.save();
      ctx.translate(item.x, item.y);
      if (item.tier === 2 && tasselRoll < 0.45) {
        ctx.rotate(item.rotation);
        ctx.translate(-r * 0.7, 0);
        drawTassel(ctx, wound, silks[0], r * 1.35, details);
        ctx.restore();
        continue;
      }

      if (item.tier === 1 && tasselRoll < 0.5) {
        // Tassel on a loop of cord, tucked under the ball.
        ctx.save();
        ctx.rotate(Math.PI / 2 + (tilt - 0.5) * 1.1);
        ctx.translate(r * 1.02, 0);
        drawTassel(ctx, silks[0], silks[1 % silks.length], r * 0.52, details);
        ctx.restore();
      } else if (item.tier === 0) {
        // A loose thread end curls out from below.
        ctx.beginPath();
        for (let i = 0; i <= 40; i++) {
          const t = i / 40;
          const along = item.rotation + t * 0.62;
          const out = r * (0.97 + 0.22 * Math.sin(t * Math.PI * 0.8));
          const loop = item.rotation + Math.PI + t * TAU * 1.25;
          ctx.lineTo(Math.cos(along) * out + Math.cos(loop) * r * 0.075, Math.sin(along) * out + Math.sin(loop) * r * 0.075);
        }
        ctx.strokeStyle = silks[0].color;
        ctx.lineWidth = Math.max(1, r * 0.022);
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      ctx.scale(r, r);
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, TAU);
      ctx.fillStyle = base;
      ctx.fill();
      ctx.save();
      ctx.clip();

      const kind = item.tier === 2 ? 4 : mixRoll < designMix ? Math.floor(kindRoll * 5) : 0;
      // Turn the main flower towards the viewer, but never straight at them.
      const lean = 0.25 + tilt * 0.6;
      const around = spin * TAU;
      const forward: Vec = [Math.sin(lean) * Math.cos(around), Math.sin(lean) * Math.sin(around), Math.cos(lean)];
      const [u, v] = basisOf(forward);
      const roll = item.rotation;
      const x: Vec = [u[0] * Math.cos(roll) + v[0] * Math.sin(roll), u[1] * Math.cos(roll) + v[1] * Math.sin(roll), u[2] * Math.cos(roll) + v[2] * Math.sin(roll)];
      const ball = new Ball(ctx, [x, cross(forward, x), forward], r, threadDensity);

      ctx.lineCap = 'butt';
      const wraps = Math.round(Math.min(46 * threadDensity, r / 2.2));
      for (const part of [0, 1]) {
        ball.stroke(part ? lighten(base, 0.12) : wound.shade, 0.009, () => {
          for (let i = 0; i < wraps / 2; i++) {
            const a = details() * TAU;
            const h = details() * 2 - 1;
            const s = Math.sqrt(1 - h * h);
            ball.circle([Math.cos(a) * s, Math.sin(a) * s, h], Math.PI / 2 - 0.1 + details() * 0.2);
          }
        });
      }
      drawDesign(ball, kind, silks, variant);

      // One flat step of shade gives the ball its volume.
      ctx.beginPath();
      ctx.arc(0, 0, 1.02, 0, TAU);
      ctx.arc(-0.13, -0.17, 0.98, 0, TAU, true);
      ctx.fillStyle = withAlpha(darken(base, 0.18), 0.26);
      ctx.fill();
      ctx.restore();
      ctx.restore();
    }
  },
};
