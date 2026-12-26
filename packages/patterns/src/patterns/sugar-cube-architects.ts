import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cubeSize', label: 'Cube Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'building', label: 'Building (begun to finished)', min: 0.45, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
  };
}
const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

// ── Drawing ─────────

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Points along a smooth line, with a width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── The table top. One unit is the edge of a cube, x runs down to the right, y down to the left, z up. ─────────

const SIDE = 0.866;
const iso = (x: number, y: number, z = 0): Dot => [(x - y) * SIDE, (x + y) / 2 - z];

interface Sugar {
  top: string;
  left: string;
  right: string;
  joint: string;
  grain: string;
  spark: string;
}

/** The three faces of a cube with a crumbly edge, in a few versions, about the cell's back corner */
interface Faces {
  face: Dot[][];
  /** Place and radius of the crystals */
  grain: (readonly [number, number, number])[][];
}

function crumblyFaces(rand: Rand, count: number): Faces[] {
  const corner = (u: number, v: number, side: number): Dot => (side === 0 ? iso(u, v, 1) : side === 1 ? iso(u, 1, 1 - v) : iso(1, 1 - u, 1 - v));
  return Array.from({ length: count }, () => {
    const own = forkRand(rand);
    const face: Dot[][] = [];
    const grain: (readonly [number, number, number])[][] = [];
    for (let side = 0; side < 3; side++) {
      const steps = 5;
      const edge: Dot[] = [];
      for (const [u0, v0, u1, v1] of [[0, 0, 1, 0], [1, 0, 1, 1], [1, 1, 0, 1], [0, 1, 0, 0]]) for (let i = 0; i < steps; i++) {
        const t = i / steps;
        const inset = 0.035 + own() * 0.03 + (i === 0 ? 0.035 : 0);
        const [u, v] = [mix(u0, u1, t), mix(v0, v1, t)];
        edge.push([mix(u, 0.5, inset * 2 * Math.abs(u - 0.5) * 1.6), mix(v, 0.5, inset * 2 * Math.abs(v - 0.5) * 1.6)]);
      }
      face.push(edge.map(([u, v]) => corner(u, v, side)));
      grain.push(Array.from({ length: 8 }, () => [...corner(0.1 + own() * 0.8, 0.1 + own() * 0.8, side), 0.028 + own() * 0.03] as const));
    }
    return { face, grain };
  });
}

/** Cubes that hide nothing are left out: only faces without a neighbour in front are painted. */
interface Block {
  x: number;
  y: number;
  z: number;
  faces: readonly [boolean, boolean, boolean];
}

type Shape = (x: number, y: number, z: number) => boolean;
interface Plan {
  size: number;
  high: number;
  solid: Shape;
}

const far = (x: number, y: number, c: number) => Math.max(Math.abs(x - c), Math.abs(y - c));
/** The way around a square of side 5, starting at the back corner */
const AROUND: readonly Dot[] = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [4, 1], [4, 2], [4, 3], [4, 4], [3, 4], [2, 4], [1, 4], [0, 4], [0, 3], [0, 2], [0, 1]];

const PLANS = {
  pyramid: { size: 9, high: 5, solid: (x, y, z) => far(x, y, 4) <= 4 - z },
  tower: { size: 5, high: 9, solid: (x, y, z) => {
    const d = far(x, y, 2);
    if (z < 2) return d <= 2;
    if (z < 6) return d <= 1;
    if (z === 6) return d <= 2;
    if (z === 7) return d === 2 && (x + y) % 2 === 0;
    return false;
  } },
  stairs: { size: 5, high: 9, solid: (x, y, z) => {
    if (far(x, y, 2) <= 1) return z < 8;
    const step = AROUND.findIndex(([a, b]) => a === x && b === y);
    return z < Math.ceil(((step + 4) % 16) / 2);
  } },
  stadium: { size: 11, high: 4, solid: (x, y, z) => {
    const r = Math.hypot(x - 5, (y - 5) * 1.12);
    return r > 2.7 && r < 5.4 && z <= (r - 2.7) * 1.35 && !(Math.abs(y - 5) < 1 && x > 5);
  } },
  gate: { size: 9, high: 7, solid: (x, y, z) => {
    if (y < 3 || y > 4) return false;
    if (z > 5) return z === 6 && x % 2 === 0;
    const open = (c: number, r: number, h: number) => Math.abs(x - c) <= r && z < h - (Math.abs(x - c) === r ? 1 : 0);
    return !(open(4, 1, 4) || (x === 1 && z < 3) || (x === 7 && z < 3));
  } },
  castle: { size: 9, high: 6, solid: (x, y, z) => {
    const [a, b] = [Math.min(x, 8 - x), Math.min(y, 8 - y)];
    if (a < 2 && b < 2) return z < 4 || (z === 4 && (x + y) % 2 === 0);
    if (a === 0 || b === 0) return (z < 2 || (z === 2 && (x + y) % 2 === 0)) && !(y === 8 && Math.abs(x - 4) < 1 && z < 1);
    return far(x, y, 4) <= 1 && z < 3 + (far(x, y, 4) === 0 ? 2 : 0);
  } },
  dome: { size: 11, high: 6, solid: (x, y, z) => {
    const r = Math.hypot(x - 5, y - 5, z * 0.98);
    const hole = Math.hypot(x - 6.6, y - 7.4, z - 4.4) < 2.1;
    return r > 3.9 && r < 5.35 && !hole;
  } },
  plinth: { size: 5, high: 3, solid: (x, y, z) => (z === 0 ? far(x, y, 2) <= 2 : far(x, y, 2) <= 1) },
  block: { size: 7, high: 6, solid: (x, y, z) => {
    if (x > 3 && y > 3) return false;
    const top = 5 - (x > 4 ? 2 : 0) - (y > 5 ? 3 : y > 4 ? 1 : 0);
    const window = (z === 1 || z === 3) && ((y === 3 && x > 3 && x % 2 === 1) || (x === 3 && y > 3 && y % 2 === 1));
    return z < top && !window;
  } },
  steps: { size: 7, high: 6, solid: (x, y, z) => y > 1 && y < 5 && z <= Math.min(x, 5) && !(x > 2 && x < 5 && z < x - 1 && y !== 2) },
} satisfies Record<string, Plan>;
type PlanName = keyof typeof PLANS;

/** What stands so far. The last cubes are missing first, as on every building site. */
function raise({ size, high, solid }: Plan, share: number, rand: Rand): Block[] {
  const doubt = rolls(rand, size * size);
  const top = high * share;
  const has = (x: number, y: number, z: number) => x >= 0 && y >= 0 && z >= 0 && x < size && y < size && z < high && solid(x, y, z) && (share >= 1 || z < 1 || z < top - 0.35 + (doubt[y * size + x] - 0.5) * 2);
  const blocks: Block[] = [];
  for (let z = 0; z < high; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (!has(x, y, z)) continue;
    const faces = [!has(x, y, z + 1), !has(x, y + 1, z), !has(x + 1, y, z)] as const;
    if (faces.some(Boolean)) blocks.push({ x, y, z, faces });
  }
  return blocks;
}

// ── Ants. One unit is a cube, the feet are at y = 0, they look to the right. ─────────

interface Ant {
  body: string;
  helmet: string;
  /** Edge that keeps them off a dark ground */
  edge: string;
  eye: string;
}

function antHead(pen: Pen, { body, helmet, edge, eye }: Ant, x: number, y: number, tilt: number, worried = false) {
  pen.at(x, y, 1, (h) => {
    h.curve(body, 0.045, [[0.08, -0.12], [0.24, -0.4], [0.42, -0.36]]);
    h.curve(body, 0.045, [[0.02, -0.14], [0.1, -0.46], [0.27, -0.52]]);
    h.form(body, (c) => c.ellipse(0, 0, 0.24, 0.21, 0.15, 0, TAU), 0.05, edge);
    h.disc(eye, 0.09, -0.02, 0.068, 0.08);
    h.disc(body, 0.115, worried ? -0.05 : -0.01, 0.034, 0.042);
    h.form(helmet, (c) => {
      c.moveTo(-0.25, -0.07);
      c.bezierCurveTo(-0.27, -0.38, 0.17, -0.42, 0.2, -0.1);
      c.quadraticCurveTo(0.33, -0.1, 0.34, -0.05);
      c.quadraticCurveTo(0, -0.13, -0.25, -0.07);
    }, 0.045);
    h.stroke(light(h.look, helmet, 0.6), 0.04, (c) => c.arc(-0.02, -0.12, 0.15, Math.PI * 1.15, Math.PI * 1.6));
  }, tilt);
}

/** On six legs */
function walkingAnt(pen: Pen, ant: Ant, step: number, load?: (pen: Pen) => void) {
  const { body, edge } = ant;
  const swing = step < 0.5 ? 0.08 : -0.08;
  const legs: Dot[][] = [
    [[-0.08, -0.36], [-0.32, -0.6], [-0.52 + swing, 0]],
    [[0.02, -0.34], [-0.04, -0.62], [-0.06 - swing, 0]],
    [[0.12, -0.36], [0.3, -0.58], [0.44 + swing, 0]],
  ];
  for (const leg of legs) pen.curve(deep(pen.look, body, 0.2), 0.05, leg.map(([x, y]): Dot => [x + 0.1, y - 0.05]));
  load?.(pen);
  pen.form(body, (c) => c.ellipse(-0.58, -0.44, 0.38, 0.26, -0.18, 0, TAU), 0.05, edge);
  pen.disc(light(pen.look, body, 0.3), -0.64, -0.54, 0.2, 0.07, -0.25);
  pen.form(body, (c) => c.ellipse(-0.02, -0.4, 0.25, 0.15, -0.1, 0, TAU), 0.05, edge);
  for (const leg of legs) pen.curve(body, 0.06, leg);
  antHead(pen, ant, 0.4, -0.54, 0);
}

/** On the hind legs, with hands for other things */
function standingAnt(pen: Pen, ant: Ant, hands: readonly [Dot, Dot], tilt = 0, worried = false) {
  const { body, edge } = ant;
  for (const x of [-0.16, 0.12]) pen.curve(body, 0.065, [[0, -0.4], [x * 1.5, -0.3], [x, 0], [x + 0.1, 0]]);
  pen.form(body, (c) => c.ellipse(-0.16, -0.38, 0.36, 0.23, -0.95, 0, TAU), 0.05, edge);
  pen.disc(light(pen.look, body, 0.3), -0.24, -0.44, 0.18, 0.06, -1);
  pen.curve(body, 0.055, [[0, -0.86], hands[0].map((v, i) => (i ? (v - 0.8) / 2 + 0.1 : v / 2 - 0.05)) as unknown as Dot, hands[0]]);
  pen.form(body, (c) => c.ellipse(0.02, -0.82, 0.14, 0.23, 0.12, 0, TAU), 0.05, edge);
  pen.curve(body, 0.055, [[0.06, -0.9], hands[1].map((v, i) => (i ? (v - 0.86) / 2 + 0.12 : v / 2 + 0.06)) as unknown as Dot, hands[1]]);
  pen.curve(body, 0.05, [[0.08, -0.7], [0.2, -0.62], [0.14, -0.52]]);
  antHead(pen, ant, 0.08, -1.18, tilt, worried);
}

// ── The large things on the table ─────────

/** A teaspoon from the end of its handle at the origin to the bowl at x = long */
function spoon(pen: Pen, metal: string, long: number) {
  const { look } = pen;
  pen.form(metal, (c) => {
    c.moveTo(0, -0.24);
    c.bezierCurveTo(0.8, -0.42, 1.4, -0.12, 2.4, -0.13);
    c.lineTo(long - 2.4, -0.1);
    c.bezierCurveTo(long - 1.9, -0.7, long - 0.5, -0.92, long, 0);
    c.bezierCurveTo(long - 0.5, 0.92, long - 1.9, 0.7, long - 2.4, 0.1);
    c.lineTo(2.4, 0.13);
    c.bezierCurveTo(1.4, 0.12, 0.8, 0.42, 0, 0.24);
    c.bezierCurveTo(-0.34, 0.16, -0.34, -0.16, 0, -0.24);
  }, 0.09);
  pen.disc(deep(look, metal, 0.26), long - 1.12, 0, 0.92, 0.5);
  pen.disc(light(look, metal, 0.12), long - 1.06, 0.07, 0.8, 0.4);
  pen.line(light(look, metal, 0.7), 0.05, [0.3, -0.12], [long - 2.6, -0.045]);
  pen.disc(light(look, metal, 0.7), long - 0.72, 0.16, 0.24, 0.09, -0.5);
  for (const x of [0.32, 0.62, 0.9]) pen.ball(light(look, metal, 0.3), x, 0.04, 0.1, 0.1, 0, 0.035);
}

interface Tea {
  tea: string;
  shine: string;
  cup: string;
  trim: string;
  other: string;
}

/** Rings on the table: a circle becomes an ellipse. */
const [WIDE, FLAT] = [1.2247, 0.7071];
const round = (c: Ctx, r: number, y = 0, x = 0) => c.ellipse(x, y, r * WIDE, r * FLAT, 0, 0, TAU);

function teaCup(pen: Pen, { tea, shine, cup, trim, other }: Tea, ant: (pen: Pen, x: number, y: number, size: number, kind: number, mirror: boolean) => void) {
  const { look } = pen;
  pen.form(withAlpha(look.ink, 0.26), (c) => round(c, 5.7, 0.5, 0.5), 0);
  pen.form(deep(look, cup, 0.16), (c) => round(c, 5.6, 0.22), 0.09);
  pen.form(cup, (c) => round(c, 5.6), 0.05);
  pen.form(trim, (c) => { round(c, 5.35); round(c, 4.75); }, 0);
  pen.clip((c) => round(c, 5.36), () => {
    pen.form(cup, (c) => round(c, 4.75), 0);
    for (let i = 0; i < 28; i++) {
      const [x, y] = [Math.cos((i / 28) * TAU) * 5.05 * WIDE, Math.sin((i / 28) * TAU) * 5.05 * FLAT];
      pen.disc(i % 2 ? cup : other, x, y, 0.24, 0.15);
    }
  });
  pen.form(deep(look, cup, 0.14), (c) => round(c, 3.1, 0.05), 0);
  pen.form(withAlpha(look.ink, 0.22), (c) => round(c, 2.9, 0.1, 0.5), 0);
  // The handle, then the bowl
  const rim = -3.9;
  pen.stroke(deep(look, cup, 0.72), 0.82, (c) => { c.moveTo(3.6, rim + 0.9); c.bezierCurveTo(6.4, rim + 0.3, 6.2, rim + 3.2, 2.9, rim + 3.2); });
  pen.stroke(cup, 0.66, (c) => { c.moveTo(3.6, rim + 0.9); c.bezierCurveTo(6.4, rim + 0.3, 6.2, rim + 3.2, 2.9, rim + 3.2); });
  pen.stroke(trim, 0.16, (c) => { c.moveTo(3.8, rim + 0.8); c.bezierCurveTo(6.3, rim + 0.3, 6.1, rim + 3.1, 3, rim + 3.1); });
  const bowl = (c: Ctx) => {
    c.moveTo(-3.6 * WIDE, rim);
    c.bezierCurveTo(-3.5 * WIDE, rim + 2.9, -2.4 * WIDE, 0.1, -1.7 * WIDE, 0.5);
    c.quadraticCurveTo(0, 1.35, 1.7 * WIDE, 0.5);
    c.bezierCurveTo(2.4 * WIDE, 0.1, 3.5 * WIDE, rim + 2.9, 3.6 * WIDE, rim);
    c.closePath();
  };
  pen.form(cup, bowl, 0.1);
  pen.clip(bowl, () => {
    pen.blob(withAlpha(look.ink, 0.14), [[1.6, -4.4], [5.2, -4.2], [4.2, 0.6], [0.6, 1.4], [2.6, -0.6]], 0);
    // Painted flowers
    for (const [x, y, s] of [[-2.7, -1.6, 0.62], [-0.4, -0.72, 0.74], [1.95, -1.4, 0.62], [-1.7, 0.02, 0.36], [0.95, -0.02, 0.36]]) {
      for (let p = 0; p < 6; p++) pen.disc(trim, x + Math.cos(p * 1.047) * s * 0.62, y + Math.sin(p * 1.047) * s * 0.6, s * 0.36, s * 0.33);
      pen.disc(other, x, y, s * 0.3);
    }
    pen.stroke(trim, 0.2, (c) => c.ellipse(0, rim + 0.4, 3.6 * WIDE, 3.6 * FLAT, 0, 0.05, Math.PI - 0.05));
  });
  pen.form(cup, (c) => round(c, 3.6, rim), 0.08);
  pen.form(deep(look, cup, 0.28), (c) => round(c, 3.34, rim + 0.02), 0);
  pen.clip((c) => round(c, 3.34, rim + 0.02), () => {
    pen.form(tea, (c) => round(c, 3.24, rim + 0.42), 0);
    pen.stroke(shine, 0.12, (c) => c.ellipse(0.1, rim + 0.42, 2.6 * WIDE, 2.5 * FLAT, 0, Math.PI * 1.08, Math.PI * 1.5));
    pen.stroke(shine, 0.08, (c) => c.ellipse(1, rim + 0.7, 0.9, 0.42, 0, 0, TAU));
  });
  ant(pen, 1, rim + 0.62, 1, 5, false);
  ant(pen, -3.75, rim - 1.35, 1, 6, false);
}

/** Spilt tea: thin and flat, so the cloth shows through, with a bright rim on the far side */
function puddle(pen: Pen, { tea, shine }: Tea, outline: readonly Dot[], glints: readonly (readonly [number, number, number])[]) {
  const { look } = pen;
  const edge = outline.map(([x, y]) => iso(x, y));
  pen.blob(withAlpha(look.ink, 0.3), edge.map(([x, y]): Dot => [x + 0.06, y + 0.12]), 0);
  pen.blob(withAlpha(light(look, tea, 0.1), 0.86), edge, 0);
  const inside = (c: Ctx) => traceSmooth(c, edge);
  pen.clip(inside, () => {
    pen.stroke(withAlpha(deep(look, tea, 0.4), 0.6), 0.34, inside);
    pen.ctx.translate(0, 0.16);
    pen.stroke(withAlpha(shine, 0.4), 0.1, inside);
  });
  for (const [x, y, r] of glints) {
    const [px, py] = iso(x, y);
    pen.stroke(shine, 0.12, (c) => c.ellipse(px, py, r * WIDE, r * FLAT, 0, Math.PI * 1.08, Math.PI * 1.6));
  }
}

// ── What a building site is about ─────────

type Lot = PlanName | 'cup' | 'plans' | 'depot' | 'dam';
const LOTS: readonly Lot[] = ['tower', 'stadium', 'dome', 'cup', 'stairs', 'castle', 'plans', 'pyramid', 'plinth', 'gate', 'dam', 'block', 'steps', 'depot'];
const PITCH = 13;

export const sugarCubeArchitects: PatternGenerator = {
  name: 'sugar-cube-architects',
  displayName: 'Sugar Cube Architects',
  description:
    'Ants in helmets build with sugar cubes on a checked tablecloth: a stadium, a castle, winding stairs, a dome that is a problem and a proud copy of nothing, with teaspoon cranes, a huge cup and a drop of tea that comes nearer.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cubeSize = getParam(options, paramDefs, 'cubeSize');
    const building = getParam(options, paramDefs, 'building');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 1 / 24, 10) * cubeSize;
    const [slideX, slideY, firstHue, firstLot, wayX, wayY] = rolls(forkRand(rand), 6);
    const lotAt = forkPlaces(rand);
    const antAt = forkPlaces(rand);
    const crumbs = crumblyFaces(forkRand(rand), 6);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.045);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const hue = (k: number) => colors[wrap(k + Math.floor(firstHue * 7), colors.length)];

    // ── The tablecloth
    // Yellow and orange would turn into mud at this brightness
    const strong = colors.filter((color) => {
      const { h, s } = rgbToHsl(...hexToRgb(color));
      return s < 15 || h < 24 || h > 75;
    });
    const base = strong.length ? strong[Math.floor(firstHue * strong.length)] : hue(0);
    const cloth = look.single ? lerpColor(ink, pale, night ? 0.3 : 0.4) : toned(look, base, night ? 0.34 : 0.44);
    pen.flat(cloth, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const [offX, offY] = [(slideX - 0.5) * PITCH, (slideY - 0.5) * PITCH];
    const span = Math.ceil((halfX / SIDE + halfY * 2) / 1) + 4;
    const check = PITCH / 4;
    const band = (along: boolean, at: number, w: number, color: string) => {
      const p = (s: number, t: number) => (along ? iso(offX + t, offY + s) : iso(offX + s, offY + t));
      pen.facet(color, p(at, -span), p(at, span), p(at + w, span), p(at + w, -span));
    };
    const weave = withAlpha(lerpColor(cloth, pale, 0.9), 0.2);
    const thread = withAlpha(ink, 0.13);
    for (let k = Math.floor(-span / check) - 6; k * check < span + 20; k++) for (const along of [true, false]) {
      band(along, k * check, check / 2, weave);
      band(along, k * check + check * 0.72, check * 0.07, thread);
    }

    // ── Things to paint with
    const cast = look.single ? ink : near(look, 235, 0.32);
    const sugarOf = (base: string): Sugar => ({
      top: base,
      left: lerpColor(base, cast, 0.16),
      right: lerpColor(base, cast, 0.34),
      joint: lerpColor(base, cast, 0.55),
      grain: lerpColor(base, cast, 0.3),
      spark: lerpColor(base, '#ffffff', 0.8),
    });
    const brown = look.single ? lerpColor(ink, pale, 0.66) : lerpColor(near(look, 30, 0.66), pale, 0.16);
    const white = sugarOf(pale);
    const cane = sugarOf(brown);
    const pink = sugarOf(look.single ? lerpColor(ink, pale, 0.82) : lerpColor(near(look, 350, 0.74), pale, 0.4));
    const steel = look.single ? lerpColor(ink, pale, 0.72) : lerpColor(near(look, 210, 0.7), pale, 0.35);
    const fine = unit > 13;
    const shade = withAlpha(ink, 0.24);
    const antBody = distinct(cloth, [look.single ? ink : lerpColor(ink, near(look, 12, 0.3), 0.3), ink, pale], 60);
    const antEdge = lerpColor(cloth, pale, 0.55);

    const cube = (sugar: Sugar, { x, y, z, faces }: Block, version: number) => {
      const crumb = crumbs[version % crumbs.length];
      const [px, py] = iso(x, y, z);
      ctx.save();
      ctx.translate(px, py);
      ctx.fillStyle = sugar.joint;
      ctx.beginPath();
      if (faces[0]) for (const [i, p] of [iso(0, 0, 1), iso(1, 0, 1), iso(1, 1, 1), iso(0, 1, 1)].entries()) i ? ctx.lineTo(...p) : ctx.moveTo(...p);
      if (faces[1]) for (const [i, p] of [iso(0, 1, 1), iso(1, 1, 1), iso(1, 1, 0), iso(0, 1, 0)].entries()) i ? ctx.lineTo(...p) : ctx.moveTo(...p);
      if (faces[2]) for (const [i, p] of [iso(1, 1, 1), iso(1, 0, 1), iso(1, 0, 0), iso(1, 1, 0)].entries()) i ? ctx.lineTo(...p) : ctx.moveTo(...p);
      ctx.fill();
      for (const [side, tone] of [sugar.top, sugar.left, sugar.right].entries()) {
        if (!faces[side]) continue;
        ctx.fillStyle = tone;
        ctx.beginPath();
        for (const spot of crumb.face[side]) ctx.lineTo(...spot);
        ctx.fill();
        if (!fine) continue;
        for (const [spots, color] of [[crumb.grain[side], side ? (side === 1 ? sugar.right : sugar.joint) : sugar.grain], [crumbs[(version + 3) % crumbs.length].grain[side], sugar.spark]] as const) {
          ctx.fillStyle = color;
          for (const [x, y, size] of spots) ctx.fillRect(x, y, size, size);
        }
      }
      ctx.restore();
    };
    const ALL = [true, true, true] as const;
    /** A single cube drawn about the middle of its base */
    const loose = (p: Pen, x: number, y: number, sugar = white, version = 0, turn = 0, size = 1) => p.at(x, y, size, () => cube(sugar, { x: -0.5, y: -0.5, z: 0, faces: ALL }, version), turn);

    const antOf = (roll: number): Ant => ({ body: antBody, helmet: distinct(antBody, [colors[Math.floor(roll * colors.length)], ...colors, pale], 90), edge: antEdge, eye: contrastRatio(antBody, pale) > contrastRatio(antBody, ink) ? pale : ink });
    const SIZE = 1.35;
    /** One ant with something to do */
    const actor = (p: Pen, x: number, y: number, roll: number, deed: number, mirror: boolean, turn = 0, size = SIZE) => p.at(x, y, size, (a) => {
      const ant = antOf(roll);
      const s = 1 / size;
      if (deed !== 5) a.disc(shade, -0.08, 0.02, deed < 2 ? 0.85 : 0.4, deed < 2 ? 0.15 : 0.11);
      if (deed === 0) walkingAnt(a, ant, roll * 7 % 1, (c) => loose(c, -0.14, -0.62, roll < 0.2 ? cane : roll > 0.9 ? pink : white, Math.floor(roll * 6), -0.08, s));
      else if (deed === 1) walkingAnt(a, ant, roll * 7 % 1);
      else if (deed === 2) standingAnt(a, ant, [[-0.36, -1.28], [0.42, -1.3]], -0.12); // Waves both hands
      else if (deed === 3) standingAnt(a, ant, [[-0.24, -0.72], [0.5, -1.06]], 0.08); // Points
      else if (deed === 4) standingAnt(a, ant, [[0.02, -1.44], [0.34, -0.8]], 0.28, true); // Scratches the helmet
      else if (deed === 5) { // Has a swim
        for (const r of [0.75, 0.5]) a.stroke(withAlpha(pale, 0.7), 0.05, (c) => c.ellipse(0, 0, r, r * 0.42, 0, 0, TAU));
        a.clip((c) => c.rect(-1, -2, 2, 2), () => a.at(0, 0.5, 1, (b) => standingAnt(b, ant, [[-0.4, -1.1], [0.42, -1.14]], -0.1)));
        a.stroke(colors[1 % colors.length], 0.2, (c) => c.ellipse(0, -0.02, 0.38, 0.17, 0, 0, TAU));
        a.ctx.setLineDash([0.18, 0.2]);
        a.stroke(pale, 0.13, (c) => c.ellipse(0, -0.02, 0.38, 0.17, 0, 0, TAU));
        a.ctx.setLineDash([]);
      } else if (deed === 6) { // Jumps
        a.at(0, -0.4, 1, (b) => standingAnt(b, ant, [[-0.44, -1.36], [0.5, -1.4]], -0.2), 0.25);
      } else { // Pushes a cube along
        loose(a, 0.95, 0.02, white, 2, 0, s);
        walkingAnt(a, ant, 0.2);
        a.curve(ant.body, 0.055, [[0.12, -0.42], [0.34, -0.36], [0.5, -0.4]]);
      }
    }, turn, mirror);

    const teaTones: Tea = {
      tea: look.single ? lerpColor(ink, pale, night ? 0.12 : 0.08) : lerpColor(near(look, 40, 0.42), near(look, 5, 0.38), 0.5),
      shine: lerpColor(near(look, 40, 0.8), pale, 0.4),
      cup: look.single ? lerpColor(pale, ink, 0.05) : lerpColor(pale, hue(1), 0.06),
      trim: distinct(pale, [toned(look, hue(1), 0.42), ink], 90),
      other: distinct(pale, [toned(look, hue(2), 0.55), ink], 90),
    };

    // ── The building sites, from the back to the front
    const strideX = pick([3, 5, 11], wayX);
    const strideY = pick([4, 6, 8], wayY);
    const reach = Math.ceil(span / PITCH) + 2;
    for (let sum = -reach * 2; sum <= reach * 2; sum++) for (let i = -reach; i <= reach; i++) {
      const j = sum - i;
      const middle = iso(offX + (i + 0.5) * PITCH, offY + (j + 0.5) * PITCH);
      if (Math.abs(middle[0]) > halfX + PITCH * SIDE + 1 || middle[1] < -halfY - PITCH * 0.6 || middle[1] > halfY + PITCH * 0.5 + 11) continue;
      const lot = LOTS[wrap(i * strideX + j * strideY + Math.floor(firstLot * LOTS.length), LOTS.length)];
      const own = rolls(lotAt(i, j), 14);
      const stage = Math.min(1, building * (0.8 + own[0] * 0.36));
      const sugar = own[1] < 0.72 ? white : own[1] < 0.88 ? cane : pink;
      const second = sugar === white ? (own[2] < 0.5 ? cane : pink) : white;
      const banner = distinct(cloth, [hue(1 + Math.floor(own[3] * 5)), pale], 90);
      const [ox, oy] = [offX + i * PITCH, offY + j * PITCH];
      pen.at(...iso(ox, oy), 1, (site) => {
        const items: { key: number; draw: () => void }[] = [];
        const put = (x: number, y: number, z: number, draw: (p: Pen, at: Dot) => void, more = 0) => items.push({ key: x + y + z + more, draw: () => draw(site, iso(x, y, z)) });
        const flag = (x: number, y: number, z: number, high = 2.2) => put(x, y, z, (p, [px, py]) => {
          p.line(ink, 0.1, [px, py], [px, py - high]);
          p.blob(banner, [[px, py - high], [px + 0.6, py - high - 0.14], [px + 1.35, py - high + 0.1], [px + 1.2, py - high + 0.5], [px + 0.62, py - high + 0.5], [px, py - high + 0.72]]);
        }, 0.6);
        const ants = rolls(antAt(i, j), 36);
        let turnOf = 0;
        const ask = () => ants[turnOf++ % ants.length];
        /** An ant, if the crew is large enough. Its numbers are drawn anyway. */
        const hire = (x: number, y: number, z: number, deed: number, mirror: boolean, turn = 0, always = false) => {
          const [there, paint] = [ask(), ask()];
          if (always || there < crew) put(x, y, z, (p, [px, py]) => actor(p, px, py, paint, deed, mirror, turn), 0.5);
        };

        if (lot in PLANS) {
          const name = lot as PlanName;
          const plan: Plan = PLANS[name];
          const share = name === 'dome' ? 1 : name === 'gate' ? Math.min(1, stage * 1.1) : stage;
          const blocks = raise(plan, share, lotAt(i, j, 1));
          const at = Math.floor((PITCH - 2 - plan.size) / 2) + 0.5;
          const heights = new Map<string, number>();
          for (const { x, y, z } of blocks) heights.set(`${x},${y}`, Math.max(heights.get(`${x},${y}`) ?? 0, z + 1));
          const topOf = (x: number, y: number) => heights.get(`${x},${y}`) ?? 0;
          // Its shadow falls to the right
          site.form(shade, (c) => {
            for (const [key, h] of heights) {
              const [x, y] = key.split(',').map(Number);
              if (topOf(x + 1, y) >= h && topOf(x + 2, y) >= h) continue;
              const long = h * 0.55;
              for (const [k, p] of [iso(at + x + 0.5, at + y), iso(at + x + 1 + long, at + y - long * 0.3), iso(at + x + 1 + long, at + y + 1 - long * 0.3), iso(at + x + 0.5, at + y + 1)].entries()) k ? c.lineTo(...p) : c.moveTo(...p);
              c.closePath();
            }
          }, 0);
          for (const block of blocks) {
            const { x, y, z } = block;
            const accent = name === 'castle' ? z >= 4 : name === 'tower' ? z === 6 : name === 'gate' ? z === 6 : name === 'stadium' ? z % 2 === 1 : name === 'plinth' ? z === 1 : name === 'pyramid' ? z % 2 === 1 && own[4] < 0.6 : false;
            put(at + x, at + y, z, () => cube(accent ? second : sugar, { ...block, x: at + x, y: at + y }, (x * 3 + y * 5 + z * 7) % 6));
          }
          const summit = (x: number, y: number): [number, number, number] => [at + x + 0.5, at + y + 0.5, topOf(x, y)];
          const mid = (plan.size - 1) / 2;
          if (name === 'pyramid') {
            if (share > 0.9) flag(...summit(4, 4));
            hire(at + 4.5, at + 7.5, topOf(4, 7), 0, false, -0.5, true);
            hire(at + 7.5, at + 3.5, topOf(7, 3), 0, true, 0.5);
            hire(at + 5.5, at + 5.5, topOf(5, 5), 2, false);
          } else if (name === 'stadium') {
            put(at + 5.5, at + 5.5, 0, (p) => {
              p.facet(withAlpha(near(look, 130, 0.5), 0.9), iso(at + 3.6, at + 3.8), iso(at + 7.4, at + 3.8), iso(at + 7.4, at + 7.2), iso(at + 3.6, at + 7.2));
              p.stroke(withAlpha(pale, 0.8), 0.08, (c) => round(c, 0.8, iso(at + 5.5, at + 5.5)[1], iso(at + 5.5, at + 5.5)[0]));
            }, -9);
            hire(at + 4.9, at + 5.3, 0, 1, false, 0, true);
            put(at + 5.9, at + 5.5, 0, (p, [px, py]) => p.ball(pale, px, py - 0.24, 0.26, 0.26, 0, 0.06), 0.7);
            hire(at + 6.7, at + 5.6, 0, 6, true, 0);
            for (let k = 0; k < 7; k++) {
              const a = Math.PI * (0.92 + k * 0.17);
              const [x, y] = [Math.round(5 + Math.cos(a) * 4.4), Math.round(5 + Math.sin(a) * 3.9)];
              if (topOf(x, y)) hire(at + x + 0.5, at + y + 0.5, topOf(x, y), k % 2 ? 2 : 6, k > 3);
            }
          } else if (name === 'tower' || name === 'stairs') {
            if (share > 0.85) flag(...summit(2, 2));
            if (name === 'stairs') for (const [k, deed] of [[11, 0], [7, 0], [3, 1]] as const) {
              const step = (k + 12) % 16;
              const [x, y] = AROUND[step];
              if (topOf(x, y)) hire(at + x + 0.5, at + y + 0.5, topOf(x, y), deed, k < 9, k < 9 ? 0.4 : -0.4, k === 7);
            }
            hire(at + mid, at + plan.size + 1.2, 0, 3, true, 0, true);
            hire(at + plan.size + 1.2, at + mid, 0, 7, true);
            // The spoon crane: the handle carries a cube, the bowl a counterweight
            put(at + plan.size + 1.6, at + 1.6, 0, (p) => {
              const [bx, by] = [at + plan.size + 1.2, at + 0.8];
              for (let k = 0; k < 5; k++) cube(second, { x: bx, y: by, z: k, faces: ALL }, k);
              const [hx, hy] = iso(bx + 0.5, by + 0.5, 5.35);
              const turn = 0.42;
              p.at(hx, hy, 1, (q) => {
                q.at(-6.2, 0, 1, (r) => spoon(r, steel, 10.2));
                for (const [k, dx] of [2.5, 3.3].entries()) q.at(dx, -0.1, 1, (r) => loose(r, 0, 0, k ? white : cane, k + 1, -0.2));
              }, turn);
              const [tx, ty] = [hx - Math.cos(turn) * 6, hy - Math.sin(turn) * 6];
              p.line(ink, 0.08, [tx, ty], [tx, ty + 2.6]);
              loose(p, tx, ty + 4.1, second, 4);
              p.line(ink, 0.08, [tx - 0.84, ty + 3.15], [tx, ty + 2.6], [tx + 0.84, ty + 3.15]);
              p.poly(banner, [[hx - 0.5, hy + 0.42], [hx, hy - 0.16], [hx + 0.5, hy + 0.42]]);
            }, 5);
          } else if (name === 'dome') {
            // Matches prop it up
            for (const [x, y, h, lean] of [[8.4, 10.6, 5.2, 0.9], [10.6, 8.2, 5, -1], [9.8, 9.8, 4.6, 0.2]]) put(at + x, at + y, 0, (p, [px, py]) => {
              p.line(ink, 0.26, [px, py], [px + lean, py - h]);
              p.line(near(look, 42, 0.72), 0.15, [px, py], [px + lean, py - h]);
              p.ball(near(look, 8, 0.48), px + lean, py - h, 0.19, 0.24, 0, 0.05);
            }, 2);
            for (const [k, [x, y]] of [[9.4, 11.3], [11.2, 9.3], [7.4, 11.5]].entries()) put(at + x, at + y, 0, (p, [px, py]) => loose(p, px, py, sugar, k, (own[5 + k] - 0.5) * 0.7));
            put(at + 8, at + 8.6, 3.4, (p, [px, py]) => {
              loose(p, px, py + 0.4, sugar, 2, 0.5);
              for (const dx of [-0.5, 0.1, 0.6]) p.line(withAlpha(pale, 0.9), 0.08, [px + dx, py - 1.4], [px + dx + 0.1, py - 2.1]);
            }, 6);
            hire(at + 8.4, at + 11.6, 0, 4, false, 0, true);
            hire(at + 11.7, at + 7.4, 0, 3, true);
            hire(at + 5.5, at + 5.5, topOf(5, 5), 2, false);
          } else if (name === 'plinth') {
            // Nothing stands on it, and everybody has come to see it.
            const [cx, cy] = iso(at + 2.5, at + 2.5, 2);
            put(at + 2.5, at + 2.5, 2, (p) => {
              for (let k = 0; k < 9; k++) if (k !== 2) {
                const a = Math.PI * (1 + (k + 0.5) / 9);
                p.line(withAlpha(pale, 0.95), 0.1, [cx + Math.cos(a) * 1.8, cy - 1.7 + Math.sin(a) * 1.8], [cx + Math.cos(a) * 2.5, cy - 1.7 + Math.sin(a) * 2.5]);
              }
            }, 3);
            const posts: Dot[] = [[-1, 6], [2.5, 6], [6, 6], [6, 2.5], [6, -1]];
            for (const [k, [x, y]] of posts.entries()) put(at + x, at + y, 0, (p, [px, py]) => {
              if (k) {
                const [qx, qy] = iso(at + posts[k - 1][0], at + posts[k - 1][1]);
                p.curve(near(look, 5, 0.46), 0.17, [[px, py - 1.05], [(px + qx) / 2, (py + qy) / 2 - 0.62], [qx, qy - 1.05]]);
              }
              p.line(ink, 0.2, [px, py], [px, py - 1.1]);
              p.ball(near(look, 45, 0.72), px, py - 1.2, 0.17, 0.17, 0, 0.05);
            }, 0.2);
            hire(at + 1, at + 7.4, 0, 3, false, 0, true);
            hire(at + 3, at + 7.6, 0, 2, false);
            hire(at + 7.4, at + 3.6, 0, 3, true, 0, true);
            hire(at + 7.6, at + 1.4, 0, 4, true);
            hire(at + 5.4, at + 7.8, 0, 1, true);
          } else if (name === 'castle') {
            if (share > 0.8) flag(...summit(4, 4));
            hire(at + 4.5, at + 9.6, 0, 7, true, 0.2, true);
            if (topOf(8, 4)) hire(at + 8.5, at + 4.5, topOf(8, 4), 3, false);
            hire(at + 0.9, at + 7.9, topOf(0, 7), 2, false);
          } else if (name === 'gate') {
            hire(at + 4.5, at + 6.4, 0, 0, false, 0.35, true);
            hire(at + 2.5, at + 4.5, topOf(2, 4), 1, true);
            hire(at + 6.5, at + 4.5, topOf(6, 4), 6, true);
            put(at + 8.8, at + 6.4, 0, (p, [px, py]) => { // A ladder of matches
              for (const dx of [-0.32, 0.32]) p.line(near(look, 42, 0.72), 0.13, [px + dx, py], [px + dx - 1.4, py - 5.4]);
              for (let k = 1; k < 9; k++) p.line(near(look, 30, 0.5), 0.12, [px - 0.32 - k * 0.156, py - k * 0.6], [px + 0.32 - k * 0.156, py - k * 0.6]);
              actor(p, px - 0.55, py - 2.7, own[6], 0, true, 1.1, 1.1);
            }, 1);
          } else {
            const [bx, by] = name === 'block' ? [6, 6] : [3, 6.6];
            hire(at + bx, at + by, 0, 3, true, 0, true);
            hire(at + bx + 1.6, at + by - 1.6, 0, 0, true);
            if (topOf(1, 1)) hire(at + 1.5, at + 1.5, topOf(1, 1), 2, false);
            if (topOf(5, 3)) hire(at + 5.5, at + 3.5, topOf(5, 3), 1, false);
            if (name === 'steps') for (const x of [1, 3]) hire(at + x + 0.5, at + 3.5, topOf(x, 3), 0, false, 0.5);
            for (const [k, [x, y]] of [[9, 7.4], [8, 8.4], [8.4, 9.2]].entries()) put(at + x - 1, at + y - 1, 0, (p, [px, py]) => loose(p, px, py, k === 1 ? second : sugar, k + 2));
          }
        } else if (lot === 'cup') {
          put(5.5, 5.5, 0, (p, [px, py]) => p.at(px, py, 1, (q) => teaCup(q, teaTones, (r, x, y, _size, deed, mirror) => actor(r, x, y, own[4 + deed], deed, mirror))));
          put(7.4, 2.2, 3, (p) => { // Steam
            const [sx, sy] = iso(5.5, 5.5, 4.6);
            for (const [k, dx] of [-1.5, 0.2, 1.7].entries()) p.limb(withAlpha(pale, 0.5), [[sx + dx, sy], [sx + dx - 0.5, sy - 1.1], [sx + dx + 0.4, sy - 2.1 - k * 0.2], [sx + dx, sy - 3.2]], [0.1, 0.26, 0.22, 0.04], 0);
          }, 20);
          hire(10.8, 9.2, 0, 3, true, 0, true);
        } else if (lot === 'dam') {
          // The tea comes nearer
          put(0, 0, 0, (p) => {
            puddle(p, teaTones, [[0.4, 0.6], [3.2, 0.2], [5, 1.2], [6.9, 1.5], [7.3, 3.4], [6.3, 4.6], [7.2, 6], [6.4, 7.4], [4.6, 6.6], [3.2, 7.6], [1.4, 6.6], [2, 4.8], [0.5, 3.6], [1, 2.2]], [[3.6, 3.6, 2.1], [3.8, 3.8, 1.2], [6, 6.1, 0.5]]);
            for (const [x, y, r] of [[8.6, 2, 0.6], [1, 8.8, 0.7], [9.6, 3, 0.32], [2.6, 9.4, 0.34]]) puddle(p, teaTones, Array.from({ length: 7 }, (_, k) => polar(r, (k / 7) * TAU, x, y)), [[x, y, r * 0.6]]);
          }, -9);
          put(3.6, 3.9, 0, (p, [px, py]) => { // A raft
            p.stroke(withAlpha(pale, 0.7), 0.07, (c) => round(c, 1.05, py - 0.4, px));
            loose(p, px, py, white, 1, 0.1);
            actor(p, px, py - 0.95, own[9], 2, false);
          });
          for (let k = 0; k < 7; k++) for (let z = 0; z < 2; z++) {
            const [x, y] = [k < 4 ? 8 : 8 - (k - 3), k < 4 ? 5 + k : 8];
            if (z && (k > 4 || k < 1) && stage < 0.97) continue;
            put(x, y, z, () => cube(z ? second : sugar, { x, y, z, faces: ALL }, k + z));
          }
          hire(9.9, 7.3, 0, 7, true, 0, true);
          hire(8.6, 10, 0, 0, false, -0.2, true);
          hire(6.4, 10.4, 0, 6, true, 0);
          hire(10.4, 4.4, 0, 2, true, 0, true);
          hire(8.5, 6.5, 2, 4, true);
        } else if (lot === 'plans') {
          // A large sheet with a drawing of something wonderful
          put(5, 5, 0, (p) => {
            const paper = look.single ? lerpColor(ink, pale, 0.1) : toned(look, near(look, 215, 0.3), 0.26);
            const lines = lerpColor(paper, pale, 0.85);
            const q = (u: number, v: number) => iso(1.6 + u * 8.2, 1.6 + v * 8.2);
            p.facet(shade, iso(1.8, 2), iso(10.2, 2), iso(10.2, 10.2), iso(1.8, 10.2));
            p.poly(paper, [q(0, 0), q(1, 0), q(1, 1), q(0, 1)]);
            for (let k = 1; k < 10; k++) for (const [a, b] of [[q(k / 10, 0.03), q(k / 10, 0.97)], [q(0.03, k / 10), q(0.97, k / 10)]]) p.line(lerpColor(paper, pale, 0.2), 0.04, a, b);
            const draw = (...spots: Dot[]) => p.line(lines, 0.11, ...spots.map(([u, v]) => q(u, v)));
            const circle = (u: number, v: number, r: number) => p.stroke(lines, 0.11, (c) => round(c, r * 8.2, q(u, v)[1], q(u, v)[0]));
            draw([0.16, 0.84], [0.16, 0.5], [0.24, 0.5], [0.24, 0.36], [0.33, 0.24], [0.42, 0.36], [0.42, 0.5], [0.5, 0.5], [0.5, 0.84], [0.16, 0.84]);
            draw([0.28, 0.84], [0.28, 0.68], [0.38, 0.68], [0.38, 0.84]);
            circle(0.74, 0.3, 0.16);
            circle(0.74, 0.3, 0.1);
            circle(0.74, 0.3, 0.03);
            draw([0.6, 0.62], [0.88, 0.62], [0.88, 0.84], [0.6, 0.84], [0.6, 0.62], [0.88, 0.84]);
            draw([0.1, 0.92], [0.92, 0.92]);
            for (const u of [0.1, 0.5, 0.92]) draw([u, 0.89], [u, 0.95]);
          }, -9);
          for (const [k, [x, y]] of [[2, 2], [9.4, 2], [2, 9.4]].entries()) put(x, y, 0, (p, [px, py]) => loose(p, px, py, k ? second : sugar, k));
          hire(6.4, 9.9, 0, 3, true, 0, true);
          hire(9.8, 5.4, 0, 4, true, 0, true);
          hire(3.4, 10, 0, 3, false);
          hire(10, 7.6, 0, 1, true);
          put(10.2, 9.8, 0, (p, [px, py]) => { // A pencil much larger than the draughtsman
            p.at(px, py, 1, (q) => {
              q.poly(near(look, 42, 0.78), [[0, 0], [-0.62, -0.72], [-0.1, -1]]);
              q.poly(ink, [[0, 0], [-0.2, -0.24], [-0.04, -0.32]], 0.02);
              q.poly(banner, [[-0.62, -0.72], [-0.1, -1], [-3.1, -6.4], [-3.62, -6.1]]);
              q.line(light(look, banner, 0.5), 0.09, [-0.5, -1], [-3.4, -6.1]);
              q.poly(steel, [[-3.1, -6.4], [-3.62, -6.1], [-3.9, -6.6], [-3.38, -6.9]]);
              actor(q, -0.75, -0.05, own[7], 2, false);
            });
          }, 4);
        } else {
          // The depot: a box that has fallen over
          const [w, h] = [4, 3];
          put(3, 3, 0, (p) => {
            const card = banner;
            const [b, c, d] = [iso(1, 2 + w, 0), iso(1, 2 + w, h), iso(1, 2, h)];
            const far4 = [iso(5.5, 2, 0), iso(5.5, 2 + w, 0), iso(5.5, 2 + w, h), iso(5.5, 2, h)];
            p.facet(shade, iso(1, 2), iso(7, 1), iso(7, 5), iso(1, 2 + w));
            p.poly(light(look, card, 0.24), [d, c, far4[2], far4[3]]);
            p.poly(card, [b, c, far4[2], far4[1]]);
            p.poly(deep(look, card, 0.7), [far4[0], far4[1], far4[2], far4[3]]);
            p.disc(pale, ...between(between(b, c, 0.5), between(far4[1], far4[2], 0.5), 0.45), 0.95, 0.95);
            p.at(...between(between(b, c, 0.5), between(far4[1], far4[2], 0.5), 0.45), 0.6, (q) => walkingAnt(q, { ...antOf(own[8]), body: distinct(pale, [toned(look, card, 0.3), ink], 90) }, 0));
            p.poly(card, [far4[1], far4[2], [far4[2][0] + 0.4, far4[2][1] + 1.1], [far4[1][0] + 0.5, far4[1][1] + 1.2]]);
          });
          const heap: [number, number, number][] = [[5, 2, 0], [5, 3, 0], [5, 4, 0], [5, 3, 1], [6, 2.4, 0], [6, 3.6, 0], [6.4, 5, 0], [7.4, 3, 0], [7.2, 4.4, 0], [5.6, 3.2, 1], [8.4, 4.8, 0], [7.4, 6.2, 0], [9.2, 2.8, 0], [6, 7, 0], [6, 7, 1], [5, 7, 0], [6, 8, 0], [5, 8, 0], [5, 8, 1], [5, 7, 1]];
          for (const [k, [x, y, z]] of heap.entries()) put(x + 0.5, y + 0.5, z, (p, [px, py]) => loose(p, px, py, k % 7 === 3 ? second : sugar, k, k < 13 && z === 0 && k > 4 ? Math.sin(k * 5) * 0.35 : 0), 0.4);
          hire(9.6, 5.6, 0, 0, false, 0.3, true);
          hire(8.8, 8.4, 0, 0, true, -0.3, true);
          hire(3.6, 8.6, 0, 3, false);
          hire(5.5, 8.5, 2, 2, false);
        }

        // ── A caravan along the front of the site
        const lane = PITCH - 0.9;
        const count = 3;
        for (let k = 0; k < count; k++) {
          const t = ((k + 0.2 + own[10] * 0.6) / count) * PITCH;
          const forward = wrap(j, 2) === 0;
          if (lot === 'cup' && t > 3 && t < 9.5) { ask(); ask(); continue; }
          hire(t, lane, 0, k % 4 === 3 ? 1 : 0, !forward, forward ? 0.42 : 0.42);
        }
        for (let k = 0; k < 3; k++) {
          const t = ((k + own[11] * 0.7) / 3) * PITCH;
          const forward = wrap(i, 2) === 0;
          if (lot === 'cup' && t > 3 && t < 9.5) { ask(); ask(); continue; }
          hire(lane, t, 0, k % 3 === 2 ? 1 : 0, forward, -0.42);
        }
        items.sort((a, b) => a.key - b.key);
        for (const { draw } of items) draw();
      });
    }
    ctx.restore();
  },
};
