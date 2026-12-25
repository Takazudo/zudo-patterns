import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ropeWidth', label: 'Rope Width', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knotMix', label: 'Knot Mix', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'twist', label: 'Twist', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Side of a knot's place on the board, as a share of the canvas's short side. */
const PLACE = 0.5;
/** Knots are drawn in boxes of this many units on a side. */
const BOX = 3.1;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Knot of a rope's centre line: x, y and, where the crossings do not say it, the layer. */
type Knot = readonly [number, number, number?];

interface RopePlan {
  points: readonly Knot[];
  /** Over (o) or under (u) at each crossing, in the order in which the rope meets them */
  over?: string;
  /** Ends that are cut and bound with twine */
  whipped?: readonly [boolean, boolean];
  /** Ends that go round the edge of a pole, seen from the front */
  round?: readonly [boolean, boolean];
  /** Which of the knot's two rope colours it has */
  second?: boolean;
  /** Width at the start and at the end, as a share of the rope's width */
  taper?: readonly [number, number];
  /** Strands lie the other way round */
  back?: boolean;
}

interface Plan {
  ropes: readonly RopePlan[];
  /** Pole, ring or cleat. It is drawn above layer 0 and below layer 1. */
  prop?: 'pole' | 'ring' | 'cleat' | 'core';
}

// ── The knots ───────────────────────────────────────────────────────────────
// The orders of over and under are those of the real knots.

const BOWLINE: Plan = {
  ropes: [
    {
      points: [
        [0, -1.5], [0, -1.0], [0.08, -0.62], [0.45, -0.38], [0.62, 0.0], [0.3, 0.3], [-0.3, 0.3], [-0.64, 0.02], [-0.42, -0.42], [0.0, -0.66], [0.5, -0.68],
        [0.94, -0.3], [1.02, 0.4], [0.78, 1.1], [0.1, 1.38], [-0.62, 1.16], [-0.72, 0.72], [-0.3, 0.3], [-0.26, -0.2], [-0.4, -0.8], [-0.2, -1.2], [0.22, -1.16], [0.3, -0.7], [0.2, -0.2], [0.22, 0.34], [0.26, 0.86],
      ],
      over: 'ouuoououuouoou',
      whipped: [true, true],
    },
  ],
};

const FIGURE_EIGHT: Plan = {
  ropes: [
    {
      points: [
        [-1.5, 0.12], [-1.05, 0.06], [-0.55, 0.0], [0.0, 0.2], [0.5, 0.62], [0.98, 0.5], [1.12, 0.0], [0.9, -0.52], [0.46, -0.56], [0.0, 0.12], [-0.46, 0.6], [-0.92, 0.5], [-1.1, 0.0], [-0.9, -0.54], [-0.4, -0.66], [0.1, -0.4], [0.55, -0.04], [1.05, -0.04], [1.5, -0.1],
      ],
      over: 'uouououo',
      whipped: [true, true],
    },
  ],
};

const REEF: Plan = {
  ropes: [
    {
      points: [[-1.5, 0.42], [-1.0, 0.3], [-0.5, 0.27], [0.0, 0.5], [0.45, 0.62], [0.78, 0.4], [0.84, 0.0], [0.78, -0.4], [0.45, -0.62], [0.0, -0.5], [-0.5, -0.27], [-1.0, -0.3], [-1.5, -0.42]],
      over: 'ouoouo',
      whipped: [true, true],
    },
    {
      points: [[1.5, 0.42], [1.0, 0.3], [0.5, 0.27], [0.0, 0.5], [-0.45, 0.62], [-0.78, 0.4], [-0.84, 0.0], [-0.78, -0.4], [-0.45, -0.62], [0.0, -0.5], [0.5, -0.27], [1.0, -0.3], [1.5, -0.42]],
      over: 'uouuou',
      whipped: [true, true],
      second: true,
    },
  ],
};

const CLOVE_HITCH: Plan = {
  prop: 'pole',
  ropes: [
    { points: [[-0.1, 1.45, 1], [-0.12, 0.95, 1], [-0.2, 0.35, 1], [-0.33, -0.15, 1], [-0.42, -0.48, 1]], whipped: [true, false], round: [false, true] },
    { points: [[0.44, 0.48, 1], [0.34, 0.15, 1], [0.2, -0.35, 1], [0.12, -0.95, 1], [0.1, -1.45, 1]], whipped: [false, true], round: [true, false] },
    // The turn that rides over both and holds them
    { points: [[-0.8, 0.48, 2], [-0.42, 0.26, 2], [0.0, 0.0, 2], [0.42, -0.26, 2], [0.8, -0.48, 2]], round: [true, true] },
  ],
};

const CLEAT: Plan = {
  prop: 'cleat',
  ropes: [
    {
      points: [
        [-1.3, 1.25, 0], [-0.95, 0.72, 0], [-0.4, 0.5, 0], [0.3, 0.48, 0], [0.76, 0.3, 0], [0.86, 0.0, 0], [0.72, -0.34, 0], [0.4, -0.3, 1], [0.0, -0.02, 1], [-0.4, 0.27, 1], [-0.74, 0.3, 1], [-0.88, 0.0, 0], [-0.72, -0.36, 0],
        [-0.4, -0.3, 2], [0.0, 0.0, 2], [0.42, 0.34, 2], [0.8, 0.66, 2], [1.0, 1.02, 2], [1.02, 1.42, 2],
      ],
      whipped: [true, true],
    },
  ],
};

const RING_SPLICE: Plan = {
  prop: 'ring',
  ropes: [
    { points: [[-0.12, -1.5, 0], [-0.04, -1.0, 0], [0.0, -0.5, 0], [0.16, -0.2, 0]], whipped: [true, false] },
    { points: [[0.0, -0.42, 1], [0.3, -0.12, 1], [0.38, 0.24, 1], [0.24, 0.56, 1], [0.0, 0.66, 1], [-0.24, 0.56, 0], [-0.38, 0.24, 0], [-0.3, -0.12, 0], [0.0, -0.42, 0]] },
    // The unlaid strands are tucked back into the rope, over one and under one.
    { points: [[0.08, -0.22, 2], [0.03, -0.5, 2], [0.0, -0.8, 2], [-0.05, -1.08, 2]], taper: [1.5, 0.95], back: true },
  ],
};

/** Three sets of three turns at right angles round a ball, seen from a corner. */
function monkeyFist(): Plan {
  const R = 0.82;
  const view = (x: number, y: number, z: number): [number, number] => {
    const long = Math.hypot(x, y, z);
    const [a, b, c] = [(x / long) * R, (y / long) * R, (z / long) * R];
    return [(a - b) * Math.SQRT1_2, (a + b - 2 * c) / Math.sqrt(6) + 0.3];
  };
  const ropes: RopePlan[] = [{ points: [[0.1, -0.2, 0], [0.0, -0.75, 0], [0.12, -1.08, 0], [0.02, -1.5, 0]], whipped: [false, true] }];
  for (let face = 0; face < 3; face++) {
    for (const [i, a] of [-0.6, 0, 0.6].entries()) {
      const points: Knot[] = [];
      for (let k = 0; k <= 9; k++) {
        // From behind the edge of the ball to under the first turn of the next face
        const t = mix(-1.15, 1.02, k / 9);
        const [u, v] = t < -1 ? [-1, 1 - (-1 - t) * 1] : [t, 1];
        const at: [number, number, number] = face === 0 ? [v, u, a] : face === 1 ? [a, v, u] : [u, a, v];
        points.push([...view(...at), i === 2 ? 2 : 1]);
      }
      ropes.push({ points, taper: [1.12, 1.12] });
    }
  }
  return { ropes, prop: 'core' };
}

/** Flat coil that starts in the middle, for a rope of half width `w`. */
function coil(w: number): Plan {
  const points: Knot[] = [];
  const pitch = w * 2.04;
  const turns = Math.max(2, Math.floor((1.12 - w * 0.6) / pitch)) + 0.2;
  const count = Math.round(turns * 14);
  for (let i = 0; i <= count; i++) {
    const t = (i / count) * turns;
    const r = w * 0.42 + t * pitch;
    points.push([Math.cos(t * TAU + 0.3) * r, Math.sin(t * TAU + 0.3) * r, 0]);
  }
  const [x, y] = points[points.length - 1];
  const long = Math.hypot(x, y);
  const [tx, ty] = [-y / long, x / long];
  points.push([x + tx * 0.35 + (x / long) * 0.08, y + ty * 0.35 + (y / long) * 0.08, 0], [x + tx * 0.7 + (x / long) * 0.3, y + ty * 0.7 + (y / long) * 0.3, 0]);
  return { ropes: [{ points, whipped: [false, true] }] };
}

// ── Rope ────────────────────────────────────────────────────────────────────

interface Lump {
  /** Outline of one turn of a strand */
  shape: [number, number][];
  dark: [number, number][];
  light: [number, number][];
  layer: number;
  index: number;
  second: boolean;
  twine: boolean;
}

interface Run {
  layer: number;
  points: [number, number][];
  w: number;
}

interface Laid {
  lumps: Lump[];
  runs: Run[];
  ends: { x: number; y: number; w: number; layer: number; second: boolean; round: boolean }[];
  prop: Plan['prop'];
}

interface Sample {
  x: number;
  y: number;
  s: number;
  layer: number;
}

function sampleRope(points: readonly Knot[]): Sample[] {
  const at = (i: number) => points[Math.min(points.length - 1, Math.max(0, i))];
  const out: Sample[] = [];
  let s = 0;
  const push = (x: number, y: number, layer: number) => {
    const last = out[out.length - 1];
    if (last) s += Math.hypot(x - last.x, y - last.y);
    out.push({ x, y, s, layer });
  };
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = 0; k < 12; k++) {
      const t = k / 12;
      const curve = (d: 0 | 1) => 0.5 * (2 * p1[d] + (p2[d] - p0[d]) * t + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t * t + (3 * p1[d] - p0[d] - 3 * p2[d] + p3[d]) * t * t * t);
      push(curve(0), curve(1), (t < 0.5 ? p1[2] : p2[2]) ?? 0);
    }
  }
  const last = points[points.length - 1];
  push(last[0], last[1], last[2] ?? 0);
  return out;
}

/** Place on the rope at the distance `s` from its start: point, normal. */
function placeOn(samples: readonly Sample[], s: number) {
  const last = samples.length - 1;
  let i = 1;
  while (i < last && samples[i].s < s) i++;
  const [p, q] = [samples[i - 1], samples[i]];
  const span = q.s - p.s || 1;
  const t = (s - p.s) / span;
  const [a, b] = [samples[Math.max(0, i - 2)], samples[Math.min(last, i + 1)]];
  const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return { x: mix(p.x, q.x, t), y: mix(p.y, q.y, t), nx: -(b.y - a.y) / long, ny: (b.x - a.x) / long };
}

/** Lay the ropes of a knot: cut them into turns of strand and give every turn its layer. */
function lay(plan: Plan, w: number, twist: number, mirrored: boolean): Laid {
  const laid: Laid = { lumps: [], runs: [], ends: [], prop: plan.prop };
  const sampled = plan.ropes.map(({ points }) => sampleRope(points));

  // Crossings, along each rope
  const met: { s: number }[][] = plan.ropes.map(() => []);
  if (plan.ropes.some(({ over }) => over)) {
    for (let a = 0; a < sampled.length; a++) {
      for (let b = a; b < sampled.length; b++) {
        for (let i = 1; i < sampled[a].length; i++) {
          for (let j = b === a ? i + 3 : 1; j < sampled[b].length; j++) {
            const [p, q, u, v] = [sampled[a][i - 1], sampled[a][i], sampled[b][j - 1], sampled[b][j]];
            const [dx, dy, ex, ey] = [q.x - p.x, q.y - p.y, v.x - u.x, v.y - u.y];
            const det = dx * ey - dy * ex;
            if (Math.abs(det) < 1e-9) continue;
            const t = ((u.x - p.x) * ey - (u.y - p.y) * ex) / det;
            const r = ((u.x - p.x) * dy - (u.y - p.y) * dx) / det;
            if (t < 0 || t >= 1 || r < 0 || r >= 1) continue;
            met[a].push({ s: mix(p.s, q.s, t) });
            met[b].push({ s: mix(u.s, v.s, r) });
          }
        }
      }
    }
    for (const list of met) list.sort((p, q) => p.s - q.s);
  }

  plan.ropes.forEach((rope, r) => {
    const samples = sampled[r];
    const total = samples[samples.length - 1].s;
    const over = rope.over ?? '';
    const layerAt = (s: number) => {
      if (over) {
        let best = Number.POSITIVE_INFINITY;
        let layer = 0;
        met[r].forEach((crossing, i) => {
          const away = Math.abs(crossing.s - s);
          if (away < best) [best, layer] = [away, away < w * 2.4 && over[i] === 'o' ? 1 : 0];
        });
        return layer;
      }
      let i = 0;
      while (i < samples.length - 1 && samples[i].s < s) i++;
      return samples[i].layer;
    };
    const widthAt = (s: number) => w * (rope.taper ? mix(rope.taper[0], rope.taper[1], s / total) : 1);
    const [headBound, tailBound] = [rope.whipped?.[0] ? w * 1.9 : 0, rope.whipped?.[1] ? w * 1.9 : 0];
    /** Band across the rope between two shares of its width */
    const band = (middle: number, long: number, slant: number, from: number, to: number, inset: number): [number, number][] => {
      const [left, right]: [number, number][][] = [[], []];
      for (let k = 0; k <= 6; k++) {
        const n = mix(from, to, k / 6);
        // A strand comes up from under the rope and goes down again, so it is steepest in the middle.
        const lean = slant * (0.75 * n + 0.25 * n * n * n);
        const half = long * (0.5 - inset) * (1 - 0.18 * n * n * n * n);
        const reach = widthAt(middle) * n * (1 + 0.02 * Math.cos(n * 3));
        for (const [list, side] of [[left, -1], [right, 1]] as const) {
          const at = Math.min(total, Math.max(0, middle + lean + side * half));
          const p = placeOn(samples, at);
          list.push([p.x + p.nx * reach, p.y + p.ny * reach]);
        }
      }
      return [...left, ...right.reverse()];
    };
    const add = (middle: number, long: number, slant: number, index: number, twine: boolean) => {
      const { nx, ny } = placeOn(samples, middle);
      // Light comes from the upper left.
      const facing = nx * (mirrored ? 1 : -1) * 0.6 - ny * 0.8;
      const lit = facing > 0 ? 1 : -1;
      laid.lumps.push({
        shape: band(middle, long, slant, -1, 1, 0),
        dark: band(middle, long, slant, lit * -1, lit * -0.36, 0.06),
        light: band(middle, long, slant, lit * 0.36, lit * 0.7, 0.16),
        layer: layerAt(middle),
        index,
        second: rope.second ?? false,
        twine,
      });
    };
    const pitch = w * mix(1.5, 0.62, twist);
    const slant = w * mix(1.5, 0.75, twist) * (rope.back ? -1 : 1);
    const inner = total - headBound - tailBound;
    const count = Math.max(2, Math.round(inner / pitch));
    for (let i = 0; i < count; i++) add(headBound + ((i + 0.5) / count) * inner, inner / count, slant, i, false);
    for (const [side, bound, start] of [[0, headBound, 0], [1, tailBound, total - tailBound]]) {
      if (rope.round?.[side]) {
        const at = side ? total : 0;
        const p = placeOn(samples, at);
        laid.ends.push({ x: p.x, y: p.y, w: widthAt(at), layer: layerAt(at), second: rope.second ?? false, round: true });
      }
      if (!bound) continue;
      // The last bit of rope past the binding
      const outer = start === 0 ? 0 : total;
      for (let i = 0; i < 5; i++) add(start + ((i + 0.5) / 5) * bound * 0.72 + (start === 0 ? bound * 0.28 : 0), bound * 0.144, 0, i, true);
      add(start === 0 ? bound * 0.14 : total - bound * 0.14, bound * 0.28, 0, 0, false);
      const p = placeOn(samples, outer);
      laid.ends.push({ x: p.x, y: p.y, w: widthAt(outer), layer: layerAt(outer), second: rope.second ?? false, round: false });
    }
    // Parts of the rope on one layer, for the shadows
    let run: Run | undefined;
    for (const { x, y, s } of samples) {
      const layer = layerAt(s);
      if (!run || run.layer !== layer) {
        const before: Run | undefined = run;
        run = { layer, points: before ? [before.points[before.points.length - 1]] : [], w };
        laid.runs.push(run);
      }
      run.points.push([x, y]);
    }
  });
  return laid;
}

// ── Drawing ─────────────────────────────────────────────────────────────────

const polygon = (ctx: Ctx, points: readonly (readonly [number, number])[]) => {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
};

interface RopePaint {
  base: string;
  dark: string;
  light: string;
  tracer: string;
  tracerDark: string;
  tracerLight: string;
}

interface Hardware {
  main: string;
  light: string;
  dark: string;
}

function drawProp(ctx: Ctx, prop: Plan['prop'], ink: string, metal: Hardware, line: number, shadow: string) {
  const shape = (trace: () => void, color: string) => {
    ctx.beginPath();
    trace();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = line;
    ctx.stroke();
  };
  const plain = (trace: () => void, color: string) => {
    ctx.beginPath();
    trace();
    ctx.fillStyle = color;
    ctx.fill();
  };
  if (prop === 'pole') {
    plain(() => ctx.roundRect(-1.3, -0.24, 2.72, 0.72, 0.1), shadow);
    shape(() => ctx.roundRect(-1.36, -0.34, 2.72, 0.68, 0.08), metal.main);
    plain(() => ctx.rect(-1.32, 0.12, 2.64, 0.19), metal.dark);
    plain(() => ctx.rect(-1.32, -0.25, 2.64, 0.09), metal.light);
    for (const x of [-1.36, 1.18]) shape(() => ctx.roundRect(x, -0.4, 0.18, 0.8, 0.05), metal.dark);
  } else if (prop === 'ring') {
    const ring = (r: number) => ctx.arc(0, 0.92, r, 0, TAU);
    ctx.lineWidth = 0.2;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 0.2 + line * 2;
    ctx.beginPath();
    ring(0.48);
    ctx.stroke();
    ctx.lineWidth = 0.2;
    ctx.strokeStyle = metal.main;
    ctx.beginPath();
    ring(0.48);
    ctx.stroke();
    ctx.lineWidth = 0.055;
    ctx.strokeStyle = metal.light;
    ctx.beginPath();
    ctx.arc(0, 0.92, 0.52, Math.PI * 0.95, Math.PI * 1.55);
    ctx.stroke();
    ctx.strokeStyle = metal.dark;
    ctx.beginPath();
    ctx.arc(0, 0.92, 0.52, -0.1, Math.PI * 0.6);
    ctx.stroke();
  } else if (prop === 'cleat') {
    const horns = () => {
      ctx.moveTo(-1.3, -0.12);
      ctx.quadraticCurveTo(-0.8, -0.1, -0.44, -0.2);
      ctx.quadraticCurveTo(0, -0.28, 0.44, -0.2);
      ctx.quadraticCurveTo(0.8, -0.1, 1.3, -0.12);
      ctx.quadraticCurveTo(1.44, -0.02, 1.3, 0.09);
      ctx.quadraticCurveTo(0.8, 0.12, 0.44, 0.2);
      ctx.quadraticCurveTo(0, 0.26, -0.44, 0.2);
      ctx.quadraticCurveTo(-0.8, 0.12, -1.3, 0.09);
      ctx.quadraticCurveTo(-1.44, -0.02, -1.3, -0.12);
    };
    ctx.save();
    ctx.translate(0.06, 0.1);
    plain(horns, shadow);
    ctx.restore();
    shape(horns, metal.main);
    plain(() => {
      ctx.moveTo(-1.26, -0.06);
      ctx.quadraticCurveTo(0, -0.24, 1.26, -0.06);
      ctx.quadraticCurveTo(0, -0.14, -1.26, -0.06);
    }, metal.light);
    plain(() => {
      ctx.moveTo(-1.26, 0.05);
      ctx.quadraticCurveTo(0, 0.12, 1.26, 0.05);
      ctx.quadraticCurveTo(0, 0.3, -1.26, 0.05);
    }, metal.dark);
  } else if (prop === 'core') {
    plain(() => ctx.arc(0, 0.3, 0.86, 0, TAU), ink);
  }
}

// scheme-mode: semantic — bg for the board, tints of the foregrounds for the plaques, foregrounds for rope, tracer thread and metal
export const sailorKnotBoard: PatternGenerator = {
  name: 'sailor-knot-board',
  displayName: 'Sailor Knot Board',
  description:
    'A display board of real sailor knots in thick twisted rope with whipped ends: bowline, figure eight, reef knot, clove hitch on a pole, monkey fist, ring splice, cleat hitch and coil, some with a coloured tracer thread. Nautical, marine.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ropeWidth = getParam(options, paramDefs, 'ropeWidth');
    const knotMix = getParam(options, paramDefs, 'knotMix');
    const twist = getParam(options, paramDefs, 'twist');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, dark] = night ? [strongest, bg] : [bg, strongest];
    const ink = night ? lerpColor(bg, '#000000', 0.3) : dark;
    const colours = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = colours.length > 1 ? colours : [strongest, lerpColor(bg, strongest, 0.55)];
    const woods = [0, 0.05, 0.1].map((t) => lerpColor(bg, night ? light : dark, t));

    const unit = Math.min(width, height) / granularity;
    // Knots shrink more slowly once they get small, so the strands stay readable.
    const size = PLACE * Math.hypot(unit, 190);
    const visible = pictureTest(options, { unit: size });
    const [slideX, slideY, firstKind, firstPaint] = [whole(), whole(), Math.floor(whole() * 97), Math.floor(whole() * 97)];

    // The board: planks with grooves
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    const plank = size / 4;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    for (let i = -Math.ceil(height / 2 / plank) - 1; i <= Math.ceil(height / 2 / plank) + 1; i++) {
      const [tone, a, b, c] = Array.from({ length: 4 }, placeOf(0, i));
      const y = (i + slideY) * plank;
      ctx.fillStyle = woods[Math.floor(tone * woods.length)];
      ctx.fillRect(-width / 2 - 2, y, width + 4, plank);
      ctx.fillStyle = withAlpha(dark, night ? 0.7 : 0.3);
      ctx.fillRect(-width / 2 - 2, y, width + 4, Math.max(1, plank * 0.035));
      // Grain
      ctx.fillStyle = withAlpha(dark, night ? 0.35 : 0.1);
      for (const roll of [a, b, c]) ctx.fillRect(-width / 2 - 2, y + plank * mix(0.15, 0.92, roll), width + 4, Math.max(0.6, plank * 0.014));
    }

    const laidCache = new Map<string, Laid>();
    const KINDS = ['bowline', 'eight', 'reef', 'clove', 'fist', 'splice', 'cleat', 'coil'] as const;
    const order = [...KINDS];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(whole() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const kinds = Math.max(3, Math.round(knotMix * order.length));
    const knotOf = (kind: (typeof KINDS)[number], thick: boolean, mirrored: boolean) => {
      const key = `${kind}${thick}${mirrored}`;
      const known = laidCache.get(key);
      if (known) return known;
      const w = (thick ? 0.165 : 0.125) * ropeWidth;
      const plan =
        kind === 'bowline' ? BOWLINE
        : kind === 'eight' ? FIGURE_EIGHT
        : kind === 'reef' ? REEF
        : kind === 'clove' ? CLOVE_HITCH
        : kind === 'cleat' ? CLEAT
        : kind === 'splice' ? RING_SPLICE
        : kind === 'fist' ? monkeyFist()
        : coil(w);
      const laid = lay(plan, w, twist, mirrored);
      laidCache.set(key, laid);
      return laid;
    };

    const cols = Math.ceil(width / size / 2) + 2;
    const rows = Math.ceil(height / size / 2) + 2;
    ctx.scale(size, size);
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const rolls = Array.from({ length: 12 }, placeOf(1, row, col));
        const [x, y] = [col + slideX - 0.5 + (row & 1) * 0.5, row + slideY - 0.5];
        if (!visible(x, y, 0.75)) continue;
        // Rows sit half a place apart. This count differs between a knot and all six around it, for any mix of three or more.
        const count = col + ((row & 1) + 3 * row) / 2 + firstKind;
        const step = ((count % kinds) + kinds) % kinds;
        const kind = order[step];
        const paintAt = (i: number) => pool[(((col * 2 + row * 3 + firstPaint + i) % pool.length) + pool.length) % pool.length];

        // Plaque
        const plaqueColor = rolls[0] < 0.5 ? lerpColor(bg, paintAt(0), 0.9) : lerpColor(bg, paintAt(0), night ? 0.2 : 0.16);
        const disc = rolls[8] < 0.28;
        const half = disc ? 0.475 : 0.46;
        const plaque = (dx: number, dy: number, inset: number) => {
          ctx.beginPath();
          ctx.roundRect(x - half + dx + inset, y - half + dy + inset, (half - inset) * 2, (half - inset) * 2, disc ? half - inset : 0.05 - inset * 0.5);
        };
        ctx.fillStyle = withAlpha(ink, 0.28);
        plaque(0.012, 0.018, 0);
        ctx.fill();
        ctx.fillStyle = plaqueColor;
        plaque(0, 0, 0);
        ctx.fill();
        const rim = contrastRatio(plaqueColor, light) > contrastRatio(plaqueColor, dark) ? light : dark;
        ctx.strokeStyle = withAlpha(rim, 0.55);
        ctx.lineWidth = 0.007;
        plaque(0, 0, 0.03);
        ctx.stroke();

        const usable = [light, ...pool.slice(firstPaint % pool.length), ...pool.slice(0, firstPaint % pool.length)].filter((color) => contrastRatio(color, plaqueColor) >= 1.7 && contrastRatio(color, ink) >= 1.8);
        const ropeColors = usable.length ? usable : [contrastRatio(light, plaqueColor) > 1.3 ? light : lerpColor(light, dark, 0.35)];
        const first = ropeColors[Math.floor(rolls[1] * rolls[1] * ropeColors.length)];
        const others = ropeColors.filter((color) => color !== first);
        const second = others.length ? others[Math.floor(rolls[2] * others.length)] : lerpColor(first, dark, 0.32);
        const traced = rolls[3] < 0.5;
        const tracer = pool.filter((color) => color !== first && contrastRatio(color, first) >= 1.35 && contrastRatio(color, plaqueColor) >= 1.35)[Math.floor(rolls[4] * 2)] ?? lerpColor(first, dark, 0.45);
        const ropePaint = (base: string): RopePaint => {
          const thread = traced ? tracer : base;
          return {
            base,
            dark: lerpColor(base, dark, 0.34),
            light: lerpColor(base, '#ffffff', night ? 0.3 : 0.45),
            tracer: thread,
            tracerDark: lerpColor(thread, dark, 0.34),
            tracerLight: lerpColor(thread, '#ffffff', 0.3),
          };
        };
        const paints = [ropePaint(first), ropePaint(second)];
        const twine = contrastRatio(tracer, first) >= 1.3 ? tracer : dark;
        const metalColor = pool.find((color) => color !== first && color !== second && contrastRatio(color, plaqueColor) >= 1.3) ?? lerpColor(plaqueColor, dark, 0.4);
        const metal: Hardware = { main: metalColor, light: lerpColor(metalColor, light, 0.5), dark: lerpColor(metalColor, dark, 0.4) };

        const mirrored = rolls[5] < 0.5;
        const laid = knotOf(kind, rolls[6] < 0.55, mirrored);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((rolls[7] - 0.5) * 0.16);
        const scale = 0.9 / BOX;
        ctx.scale(mirrored ? -scale : scale, scale);
        const line = Math.max(0.028, 0.9 / (size * scale));
        ctx.lineJoin = 'round';
        const shadowOf = (runs: readonly Run[], alpha: number, far: number) => {
          ctx.strokeStyle = withAlpha(ink, alpha);
          ctx.lineCap = 'butt';
          for (const run of runs) {
            ctx.lineWidth = run.w * 2.1;
            ctx.beginPath();
            run.points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px + far * (mirrored ? -0.7 : 0.7), py + far) : ctx.lineTo(px + far * (mirrored ? -0.7 : 0.7), py + far)));
            ctx.stroke();
          }
        };
        shadowOf(laid.runs, 0.22, 0.09);
        const paintLayer = (layer: number) => {
          for (const end of laid.ends) {
            if (end.layer !== layer) continue;
            const { base, dark: shade } = paints[end.second ? 1 : 0];
            ctx.fillStyle = end.round ? base : shade;
            ctx.strokeStyle = ink;
            ctx.lineWidth = line;
            ctx.beginPath();
            ctx.arc(end.x, end.y, end.w * (end.round ? 1 : 0.86), 0, TAU);
            ctx.fill();
            ctx.stroke();
          }
          for (const lump of laid.lumps) {
            if (lump.layer !== layer) continue;
            const paint = paints[lump.second ? 1 : 0];
            const thread = lump.index % 3 === 0;
            const [base, shade, shine] = lump.twine
              ? [twine, lerpColor(twine, dark, 0.35), lerpColor(twine, light, 0.35)]
              : thread
                ? [paint.tracer, paint.tracerDark, paint.tracerLight]
                : [paint.base, paint.dark, paint.light];
            ctx.beginPath();
            polygon(ctx, lump.shape);
            ctx.fillStyle = base;
            ctx.strokeStyle = ink;
            ctx.lineWidth = lump.twine ? line * 0.7 : line;
            ctx.stroke();
            ctx.fill();
            ctx.fillStyle = shade;
            ctx.beginPath();
            polygon(ctx, lump.dark);
            ctx.fill();
            ctx.fillStyle = shine;
            ctx.beginPath();
            polygon(ctx, lump.light);
            ctx.fill();
          }
        };
        paintLayer(0);
        if (laid.prop) drawProp(ctx, laid.prop, ink, metal, line, withAlpha(ink, 0.25));
        if (laid.prop === 'core') {
          ctx.save();
          ctx.beginPath();
          ctx.arc(0, 0.3, 0.92, 0, TAU);
          ctx.clip();
        }
        for (const layer of [1, 2]) {
          shadowOf(laid.runs.filter((run) => run.layer === layer), 0.3, 0.06);
          paintLayer(layer);
        }
        if (laid.prop === 'core') {
          ctx.restore();
          ctx.strokeStyle = ink;
          ctx.lineWidth = line * 1.6;
          ctx.beginPath();
          ctx.arc(0, 0.3, 0.92, 0, TAU);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
