import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'coralSize', label: 'Coral Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'branching', label: 'Branching (narrow to wide)', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cityLife', label: 'City Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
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
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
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
    ctx.strokeStyle = color;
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

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** A line that rolls in on itself. It starts at (x, y) and first runs towards `angle`. */
function curl(x: number, y: number, r: number, angle: number, way: number, turns = 1.5): Dot[] {
  const [cx, cy] = polar(r, angle + (way * Math.PI) / 2, x, y);
  const steps = Math.ceil(turns * 9);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return polar(r * (1 - 0.8 * t), angle - (way * Math.PI) / 2 + way * t * turns * TAU, cx, cy);
  });
}

// ── One rule: every branch ends in two branches ─────────

interface Limb {
  points: readonly Dot[];
  from: number;
  to: number;
  level: number;
  /** Direction at the end */
  angle: number;
}

interface Growth {
  /** Length of the trunk, and how much of it every next branch keeps */
  trunk: number;
  keep: number;
  /** Half the angle of a fork at every level */
  spread: readonly number[];
  thick: number;
  /** How much stronger one of the two branches is */
  uneven: number;
  /** Pulls the branches upwards again */
  rise: number;
}

const LEVELS = 5;
/** Radius of the square at the end of a branch, by level */
const SQUARES: readonly number[] = [0.178, 0.132, 0.084, 0.034, 0.022];
const UP = -Math.PI / 2;
const GROWTHS: readonly Growth[] = [
  // Antlers
  { trunk: 0.4, keep: 0.79, spread: [0.62, 0.46, 0.42, 0.36, 0.34], thick: 0.112, uneven: 0, rise: 0.1 },
  // A fan
  { trunk: 0.27, keep: 0.89, spread: [0.5, 0.31, 0.24, 0.2, 0.17], thick: 0.1, uneven: 0, rise: 0 },
  // A table: first wide, then straight up
  { trunk: 0.42, keep: 0.75, spread: [0.95, 0.62, 0.56, 0.5, 0.46], thick: 0.112, uneven: 0, rise: 0.3 },
  // A crooked tree: one strong and one weak branch
  { trunk: 0.38, keep: 0.8, spread: [0.5, 0.56, 0.52, 0.46, 0.4], thick: 0.115, uneven: 0.26, rise: 0.16 },
];

function growCoral({ trunk, keep, spread, thick, uneven, rise }: Growth, wide: number, own: readonly number[]): Limb[] {
  const limbs: Limb[] = [];
  const grow = (start: Dot, angle: number, long: number, width: number, level: number, index: number) => {
    const next = width * 0.77;
    const lean = angle - UP;
    const end = polar(long, angle, ...start);
    const bend = (own[index % own.length] - 0.5) * 0.12 * long;
    const middle = polar(bend + lean * long * 0.07, angle + Math.PI / 2, ...between(start, end, 0.5));
    limbs.push({ points: [start, middle, end], from: width, to: next * 1.04, level, angle });
    if (level === LEVELS) return;
    const strong = own[(index * 5 + 3) % own.length] < 0.5 ? -1 : 1;
    for (const side of [-1, 1]) {
      const heavy = uneven * side * strong;
      const turn = side * spread[level] * wide * (1 - heavy) + (own[(index * 3 + side + 7) % own.length] - 0.5) * 0.16;
      const aim = Math.max(-1.42, Math.min(1.42, (lean + turn) * (1 - rise * (level > 0 ? 1 : 0))));
      grow(end, UP + aim, long * keep * (1 + heavy * 0.62), next * (1 + heavy * 0.3), level + 1, index * 2 + (side < 0 ? 0 : 1));
    }
  };
  grow([0, 0.03], UP + (own[0] - 0.5) * 0.12, trunk, thick, 0, 1);
  return limbs;
}

// ── The citizens. All fit into a circle of radius 0.5 around the origin. ─────────

interface Kit {
  look: Look;
  main: string;
  trim: string;
  white: string;
}
type Citizen = (pen: Pen, kit: Kit) => void;

function eye(pen: Pen, { look, white }: Kit, x: number, y: number, r: number, way = 1) {
  pen.ball(white, x, y, r, r, 0, 0.02);
  pen.disc(look.ink, x + r * 0.25 * way, y, r * 0.58);
}
const grin = (pen: Pen, look: Look, x: number, y: number, r: number) => pen.arc(look.ink, 0.035, x, y - r * 0.4, r, 0.2 * Math.PI, 0.8 * Math.PI);

const bandedFish: Citizen = (pen, kit) => {
  const { main, trim } = kit;
  pen.blob(trim, [[-0.24, 0], [-0.5, -0.26], [-0.42, 0], [-0.5, 0.26]]);
  pen.blob(trim, [[-0.12, -0.24], [0.02, -0.44], [0.2, -0.24]]);
  const body = (c: Ctx) => traceSmooth(c, [[0.46, 0.02], [0.2, -0.27], [-0.12, -0.24], [-0.32, 0], [-0.12, 0.24], [0.2, 0.27]]);
  pen.form(main, body);
  pen.clip(body, () => {
    for (const x of [-0.16, 0.06]) pen.flat(trim, x, -0.4, 0.09, 0.8);
  });
  pen.blob(trim, [[0.02, 0.05], [-0.14, 0.22], [0.08, 0.2]]);
  eye(pen, kit, 0.28, -0.06, 0.075);
  grin(pen, pen.look, 0.36, 0.1, 0.06);
};
const tallFish: Citizen = (pen, kit) => {
  const { main, trim } = kit;
  pen.poly(trim, [[-0.2, 0], [-0.46, -0.2], [-0.4, 0.2]]);
  pen.blob(trim, [[0.2, -0.1], [-0.08, -0.5], [-0.24, -0.1]]);
  pen.blob(trim, [[0.2, 0.1], [-0.08, 0.5], [-0.24, 0.1]]);
  const body = (c: Ctx) => traceSmooth(c, [[0.42, 0.03], [0.1, -0.34], [-0.24, 0], [0.1, 0.34]]);
  pen.form(main, body);
  pen.clip(body, () => pen.line(trim, 0.09, [0.04, -0.5], [-0.04, 0.5]));
  eye(pen, kit, 0.2, -0.06, 0.07);
  grin(pen, pen.look, 0.3, 0.08, 0.05);
};
const puffer: Citizen = (pen, kit) => {
  const { look, main, trim } = kit;
  pen.form(trim, (c) => {
    for (let i = 0; i < 32; i++) c.lineTo(...polar(i % 2 ? 0.36 : 0.47, (i / 32) * TAU));
    c.closePath();
  });
  pen.ball(main, 0, 0, 0.36);
  pen.disc(lerpColor(main, look.pale, 0.55), 0.03, 0.14, 0.26, 0.17);
  for (const side of [-1, 1]) {
    eye(pen, kit, 0.04 + side * 0.15, -0.09, 0.08);
    pen.blob(trim, [[side * 0.32, 0], [side * 0.5, -0.1], [side * 0.48, 0.12]]);
  }
  pen.ball(trim, 0.04, 0.08, 0.055, 0.035, 0, 0.02);
};
const crab: Citizen = (pen, kit) => {
  const { look, main } = kit;
  for (const side of [-1, 1]) {
    for (const k of [0, 1, 2]) pen.line(deep(look, main, 0.25), 0.05, [side * 0.2, 0.18 + k * 0.03], [side * (0.42 - k * 0.06), 0.2 + k * 0.06], [side * (0.44 - k * 0.07), 0.4]);
    pen.limb(main, [[side * 0.24, 0.1], [side * 0.42, 0], [side * 0.38, -0.18]], [0.05, 0.045, 0.045]);
    pen.form(main, (c) => {
      c.moveTo(side * 0.38, -0.3);
      c.arc(side * 0.38, -0.3, 0.14, side > 0 ? -1.2 : -1.0, side > 0 ? 4.1 : 4.35);
      c.closePath();
    });
    pen.line(main, 0.045, [side * 0.09, 0], [side * 0.1, -0.16]);
    eye(pen, kit, side * 0.1, -0.18, 0.07, side * -0.4);
  }
  pen.blob(main, [[0, -0.06], [0.24, -0.02], [0.3, 0.16], [0.16, 0.32], [-0.16, 0.32], [-0.3, 0.16], [-0.24, -0.02]]);
  grin(pen, look, 0, 0.14, 0.1);
};
const shrimp: Citizen = (pen, kit) => {
  const { look, main, trim } = kit;
  pen.curve(trim, 0.03, [[0.2, -0.3], [0.42, -0.44], [0.5, -0.2]]);
  pen.curve(trim, 0.03, [[0.16, -0.32], [0.3, -0.52], [0.46, -0.48]]);
  for (const k of [0, 1, 2, 3]) pen.line(trim, 0.035, [0.1 - k * 0.09, 0.02 + k * 0.05], [0.2 - k * 0.09, 0.24 + k * 0.06]);
  pen.blob(trim, [[-0.24, 0.26], [-0.02, 0.36], [-0.12, 0.48], [-0.3, 0.38]]);
  pen.limb(main, [[0.14, -0.22], [-0.1, -0.24], [-0.28, -0.04], [-0.26, 0.24]], [0.14, 0.16, 0.13, 0.06]);
  for (const [a, b] of [[[-0.12, -0.4], [-0.04, -0.1]], [[-0.34, -0.2], [-0.17, -0.02]], [[-0.4, 0.04], [-0.2, 0.06]]] as const) pen.line(deep(look, main, 0.3), 0.028, a, b);
  eye(pen, kit, 0.17, -0.27, 0.06);
};
const octopus: Citizen = (pen, kit) => {
  const { look, main, trim } = kit;
  for (const [i, x] of [-0.3, -0.1, 0.1, 0.3].entries()) pen.limb(i % 2 ? main : deep(look, main, 0.14), [[x * 0.6, 0.06], [x * 1.1, 0.28], [x * 1.45 + (i % 2 ? 0.04 : -0.04), 0.44]], [0.075, 0.06, 0.035]);
  pen.blob(main, [[0, -0.48], [0.25, -0.32], [0.24, -0.04], [0.16, 0.16], [-0.16, 0.16], [-0.24, -0.04], [-0.25, -0.32]]);
  for (const [x, y] of [[-0.12, -0.34], [0.03, -0.39], [0.13, -0.29]]) pen.disc(trim, x, y, 0.032);
  for (const side of [-1, 1]) eye(pen, kit, side * 0.1, -0.1, 0.07);
  grin(pen, look, 0, 0.05, 0.06);
};
const snail: Citizen = (pen, kit) => {
  const { look, main, trim } = kit;
  pen.limb(trim, [[-0.36, 0.38], [0.1, 0.36], [0.3, 0.2], [0.34, 0.02]], [0.05, 0.08, 0.08, 0.07]);
  for (const x of [0.28, 0.42]) {
    pen.line(trim, 0.035, [0.34, 0], [x, -0.16]);
    eye(pen, kit, x, -0.18, 0.05);
  }
  pen.ball(main, -0.08, 0.06, 0.32);
  pen.curve(deep(look, main, 0.5), 0.045, curl(0.2, 0.12, 0.25, -1.4, -1, 1.6));
};
const star: Citizen = (pen, kit) => {
  const { look, main, trim } = kit;
  pen.blob(main, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? 0.23 : 0.47, (i / 10) * TAU - Math.PI / 2)));
  for (let i = 0; i < 5; i++) pen.disc(trim, ...polar(0.31, (i / 5) * TAU - Math.PI / 2), 0.035);
  for (const side of [-1, 1]) pen.disc(look.ink, side * 0.09, -0.05, 0.034, 0.045);
  grin(pen, look, 0, 0.05, 0.08);
};
const turtle: Citizen = (pen, kit) => {
  const { look, main, trim } = kit;
  pen.limb(trim, [[0.2, 0], [0.38, -0.08]], [0.08, 0.1]);
  for (const [x, y] of [[0.18, 0.3], [-0.24, 0.28]] as const) pen.limb(trim, [[x * 0.7, 0.1], [x, y]], [0.09, 0.05]);
  const shell = (c: Ctx) => traceSmooth(c, [[0.28, 0.1], [0.12, -0.2], [-0.12, -0.24], [-0.36, 0.02], [-0.38, 0.14], [0, 0.18]]);
  pen.form(main, shell);
  pen.clip(shell, () => {
    for (const x of [-0.26, -0.04, 0.18]) pen.ball(light(look, main, 0.4), x, -0.02, 0.085, 0.085, 0, 0.02);
  });
  eye(pen, kit, 0.4, -0.12, 0.05);
};
const jelly: Citizen = (pen, kit) => {
  const { look, main, trim } = kit;
  for (const x of [-0.2, -0.07, 0.07, 0.2]) pen.curve(trim, 0.045, [[x, 0], [x + 0.05, 0.16], [x - 0.04, 0.3], [x + 0.03, 0.46]]);
  pen.form(main, (c) => {
    c.moveTo(-0.34, 0.04);
    c.bezierCurveTo(-0.4, -0.58, 0.4, -0.58, 0.34, 0.04);
    for (const k of [0, 1, 2, 3]) c.quadraticCurveTo(0.255 - k * 0.17, 0.14, 0.17 - k * 0.17, 0.04);
    c.closePath();
  });
  for (const side of [-1, 1]) pen.disc(look.ink, side * 0.11, -0.12, 0.034, 0.045);
  grin(pen, look, 0, -0.03, 0.06);
};
const eel: Citizen = (pen, kit) => {
  const { look, main, trim } = kit;
  pen.limb(main, [[-0.4, 0.42], [-0.02, 0.4], [0.14, 0.18], [-0.1, 0], [0.02, -0.24], [0.24, -0.28]], [0.05, 0.075, 0.08, 0.085, 0.1, 0.12]);
  for (const [x, y] of [[-0.18, 0.41], [0.1, 0.3], [0.04, 0.06], [-0.07, -0.1]]) pen.disc(trim, x, y, 0.036);
  eye(pen, kit, 0.24, -0.33, 0.06);
  pen.line(look.ink, 0.03, [0.2, -0.22], [0.34, -0.23]);
};
const CITIZENS: readonly Citizen[] = [bandedFish, crab, octopus, snail, tallFish, star, shrimp, puffer, turtle, eel, jelly];

/** A sea horse as a taxi, with somebody in the saddle. It looks to the right and is one unit tall. */
function taxi(pen: Pen, kit: Kit, saddle: string, lamp: string, rider: ((pen: Pen) => void) | null) {
  const { look, main, trim } = kit;
  pen.curve(deep(look, main, 0.72), 0.13, curl(-0.05, 0.2, 0.17, 1.7, -1, 1.25));
  pen.curve(main, 0.085, curl(-0.05, 0.2, 0.17, 1.7, -1, 1.25));
  pen.form(trim, (c) => {
    c.moveTo(-0.14, -0.12);
    for (const k of [0, 1, 2]) c.lineTo(-0.36 + k * 0.03, -0.1 + k * 0.09), c.lineTo(-0.22, -0.04 + k * 0.08);
    c.closePath();
  });
  if (rider) pen.at(-0.17, -0.3, 0.42, rider, 0, false, 0.05);
  pen.limb(main, [[0.08, -0.42], [-0.02, -0.26], [0.06, -0.04], [0, 0.16], [-0.06, 0.26]], [0.1, 0.09, 0.15, 0.1, 0.055]);
  for (const k of [0, 1, 2, 3]) pen.arc(deep(look, main, 0.28), 0.022, 0.08 - k * 0.012, -0.1 + k * 0.08, 0.09 - k * 0.01, -0.5, 1.2);
  pen.limb(main, [[0.12, -0.42], [0.36, -0.36]], [0.09, 0.045]);
  for (const k of [0, 1, 2]) pen.line(trim, 0.04, [0.02 + k * 0.05, -0.5], [-0.02 + k * 0.06, -0.58]);
  pen.blob(saddle, [[-0.14, -0.14], [0.02, -0.17], [0.12, -0.06], [0.02, 0.04], [-0.1, -0.02]]);
  eye(pen, kit, 0.12, -0.45, 0.05);
  pen.line(look.ink, 0.02, [0.32, -0.32], [0.32, -0.2]);
  pen.ball(lamp, 0.32, -0.16, 0.05, 0.06, 0, 0.025);
}

// scheme-mode: semantic
export const coralBranchCities: PatternGenerator = {
  name: 'coral-branch-cities',
  displayName: 'Coral Branch Cities',
  description:
    'Corals grow into cities by one rule: every branch ends in two branches. Each fork is a square with a market, sea horses are the taxis, a shell lift goes up the trunk, the newest twigs are rooms for shrimps and a crab at the foot holds the plan.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const coralSize = getParam(options, paramDefs, 'coralSize');
    const branching = getParam(options, paramDefs, 'branching');
    const cityLife = getParam(options, paramDefs, 'cityLife');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.6, 150, 0.01);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstHue, firstGrowth, wave] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const lifeAt = forkPlaces(rand);

    const [wide, high] = [1.62, 1.5];
    const [offX, offY] = [(slideX - 0.5) * wide, 0.62 + (slideY - 0.5) * 0.4];
    const sea = single ? lerpColor(ink, pale, night ? 0.16 : 0.84) : toned(look, near(look, 205, 0.4), night ? 0.2 : 0.72);
    const lights = [sea, lerpColor(sea, pale, night ? 0.09 : 0.3), lerpColor(sea, single ? pale : near(look, 170, night ? 0.4 : 0.9), night ? 0.24 : 0.4)];
    const gold = single ? lerpColor(ink, pale, 0.86) : near(look, 46, 0.8);
    const sand = single ? lerpColor(ink, pale, night ? 0.4 : 0.66) : lerpColor(near(look, 40, night ? 0.5 : 0.7), pale, night ? 0.06 : 0.25);
    const rock = lerpColor(sand, ink, 0.32);
    const reach = halfX + 0.1;

    // Light runs through the water in bands
    pen.flat(lights[0], -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    for (let i = Math.floor((-halfY - 0.4) / 0.42); i * 0.42 < halfY + 0.4; i++) {
      const top = (x: number, more: number) => i * 0.42 + Math.sin(x * 1.7 + i * 1.9 + wave * TAU) * 0.09 + Math.sin(x * 3.1 - i) * 0.035 + more;
      const thick = (x: number) => 0.1 + 0.07 * Math.sin(x * 1.1 + i * 2.3);
      pen.form(lights[1 + wrap(i, 2)], (c) => {
        for (let x = -reach; x <= reach + 0.12; x += 0.12) c.lineTo(x, top(x, 0));
        for (let x = reach + 0.12; x >= -reach - 0.12; x -= 0.12) c.lineTo(x, top(x, thick(x)));
        c.closePath();
      }, 0);
    }

    for (let row = Math.floor((-halfY - offY) / high); row <= Math.ceil((halfY - offY) / high) + 1; row++) {
      const base = offY + row * high;
      if (base - high * 1.3 > halfY || base + 0.35 < -halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / wide - 0.7), Math.ceil((halfX - shift) / wide + 0.7)];

      // Suburbs far away, seen through the water
      const far = lerpColor(sea, single ? (night ? pale : ink) : near(look, 230, night ? 0.6 : 0.36), night ? 0.2 : 0.22);
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 1), 16);
        const limbs = growCoral(GROWTHS[wrap(col + row, 2) ? 1 : 0], 0.95, own);
        ctx.save();
        ctx.translate(shift + (col + 0.5) * wide, base + 0.05);
        ctx.scale(0.84, 0.84);
        for (let level = 0; level <= 4; level++) pen.stroke(far, 0.16 * 0.76 ** level, (c) => {
          for (const limb of limbs) if (limb.level === level) {
            c.moveTo(...limb.points[0]);
            c.quadraticCurveTo(limb.points[1][0], limb.points[1][1], limb.points[2][0], limb.points[2][1]);
          }
        });
        ctx.restore();
      }

      // The sea floor
      const floor = (more: number) => (c: Ctx) => {
        const step = 0.09;
        const at = (x: number): Dot => [x, base + more + Math.sin((x - shift) * 3.9) * 0.025 + Math.sin((x - shift) * 1.6 + row) * 0.03];
        for (let x = -reach; x <= reach + step; x += step) c.lineTo(...at(x));
        for (let x = reach + step; x >= -reach - step; x -= step) c.lineTo(x, base + more + 0.15 + Math.sin(x * 7 + row * 2) * 0.03);
        c.closePath();
      };
      pen.form(rock, floor(0.05), 0.012);
      pen.form(sand, floor(-0.015), 0.012);

      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col), 64);
        const life = rolls(lifeAt(row, col), 40);
        const serial = col * 2 + row * 3 + Math.floor(firstHue * 12);
        const growth = GROWTHS[wrap(col + row * 3 + Math.floor(firstGrowth * 4), 4)];
        const main = distinct(sea, [0, 1, 2, 3].map((k) => toned(look, colors[wrap(serial + k, colors.length)], single ? (night ? 0.68 : 0.42) : night ? 0.56 : 0.52)), 88);
        const line = lerpColor(main, ink, 0.76);
        const size = coralSize * (0.98 + own[1] * 0.08);
        const limbs = growCoral(growth, branching, own.slice(2));
        const tones = Array.from({ length: LEVELS + 1 }, (_, level) => lerpColor(main, pale, 0.06 + level * 0.075));
        const kitOf = (k: number, behind: string): Kit => {
          const body = distinct(behind, [colors[wrap(serial + 1 + k, colors.length)], colors[wrap(serial + 2 + k * 2, colors.length)], ...colors, ink].map((color) => toned(look, color, single ? 0.4 : 0.52)), 95);
          return { look, main: body, trim: distinct(body, [colors[wrap(serial + 3 + k, colors.length)], gold, pale].map((color) => toned(look, color, 0.72)), 80), white: pale };
        };
        const plaza = lerpColor(pale, gold, single ? 0.06 : 0.22);

        pen.at(shift + col * wide + (own[63] - 0.5) * 0.08, base, size, (city) => {
          // Roots
          city.blob(line, [[-0.28, 0.07], [-0.13, -0.09], [0.13, -0.09], [0.28, 0.07], [0.12, 0.085], [-0.12, 0.085]], 0);
          for (const limb of limbs) city.limb(line, limb.points, [limb.from + 0.013, (limb.from + limb.to) / 2 + 0.013, limb.to + 0.013], 0);
          city.blob(main, [[-0.255, 0.06], [-0.115, -0.085], [0.115, -0.085], [0.255, 0.06], [0.11, 0.072], [-0.11, 0.072]], 0);
          for (const limb of limbs) city.limb(tones[limb.level], limb.points, [limb.from, (limb.from + limb.to) / 2, limb.to], 0);
          // Light from the left on every branch
          for (const limb of limbs) if (limb.level < 4) {
            const [a, b, d] = limb.points.map(([x, y], i): Dot => polar([limb.from, (limb.from + limb.to) / 2, limb.to][i] * 0.68, limb.angle - Math.PI / 2, x, y));
            const upright = limb.angle - UP > -1.3;
            if (upright) city.stroke(lerpColor(tones[limb.level], pale, 0.42), limb.to * 0.22, (c) => {
              c.moveTo(...between(a, b, 0.5));
              c.quadraticCurveTo(...b, ...between(b, d, 0.6));
            });
          }
          // Windows with balconies, two by two
          const glass = night || single ? gold : lerpColor(gold, pale, 0.1);
          for (const [i, limb] of limbs.entries()) {
            if (limb.level === 0 || limb.level > 3) continue;
            const long = Math.hypot(limb.points[2][0] - limb.points[0][0], limb.points[2][1] - limb.points[0][1]);
            const w = limb.to * 0.36;
            const [a, b] = [[0, 0.34, 0.4, 0.5][limb.level], [0, 0.62, 0.6, 0.5][limb.level]];
            const count = Math.max(1, Math.round((long * (b - a)) / (w * 4.6)));
            for (let k = 0; k <= count; k++) {
              const t = mix(a, b, k / count);
              const [x, y] = t < 0.5 ? between(limb.points[0], limb.points[1], t * 2) : between(limb.points[1], limb.points[2], t * 2 - 1);
              // Not behind a square
              if (limbs.some(({ level, points }) => level < 4 && Math.hypot(points[2][0] - x, points[2][1] - y) < SQUARES[level] * 1.14 + w * 1.5)) continue;
              const lit = own[(i * 7 + k * 3) % 60] < 0.25 + cityLife * 0.6;
              city.at(x + w * 0.25, y, w, (window) => {
                window.form(lit ? glass : line, (c) => c.roundRect(-0.8, -1.1, 1.6, 2, [0.8, 0.8, 0.1, 0.1]), 0.32, line);
                if (limb.level < 3) window.line(line, 0.36, [-1.25, 1.1], [1.25, 1.1]);
              });
            }
          }
          // The newest twigs: rooms for shrimps, or buds
          for (const [i, limb] of limbs.entries()) {
            if (limb.level < LEVELS) continue;
            const [x, y] = limb.points[2];
            const room = own[i % 60];
            const r = limb.to * 1.5;
            if (room < 0.36) {
              city.ball(lerpColor(main, pale, 0.62), x, y, r * 1.35, r * 1.35, 0, 0.011);
              city.disc(line, x, y, r * 0.86);
              if (own[(i + 9) % 60] < cityLife) city.at(x + r * 0.1, y, r * 2.3, (p) => shrimp(p, kitOf(i, line)), 0, i % 2 === 0, 0.03);
            } else {
              city.ball(lerpColor(main, pale, 0.5), x, y, r, r, 0, 0.01);
              city.disc(lerpColor(main, pale, 0.82), x, y, r * 0.42);
            }
          }
          // Every fork is a square. The first three have a market.
          for (const [i, limb] of limbs.entries()) {
            if (limb.level === LEVELS) continue;
            const [x, y] = limb.points[2];
            const r = SQUARES[limb.level];
            if (limb.level > 2) {
              city.ball(limb.level === 3 ? plaza : lerpColor(main, pale, 0.7), x, y, r, r, 0, 0.009);
              continue;
            }
            const round = (c: Ctx) => c.arc(x, y, r, 0, TAU);
            city.ball(lerpColor(main, pale, 0.4), x, y, r * 1.14, r * 1.14, 0, 0.013);
            city.form(plaza, round, 0.009, line);
            const canvas = [toned(look, colors[wrap(serial + 1 + i, colors.length)], single ? 0.5 : 0.54), pale];
            city.clip(round, () => {
              city.flat(lerpColor(plaza, rock, 0.55), x - r, y + r * 0.56, r * 2, r);
              if (limb.level < 2) {
                // Awning
                const strip = (r * 2) / 6;
                for (let k = 0; k < 6; k++) city.form(canvas[k % 2], (c) => c.roundRect(x - r + k * strip, y - r, strip, r * (0.46 + (k === 0 || k === 5 ? 0.1 : 0)), [0, 0, strip / 2, strip / 2]), 0.007, line);
              } else for (const k of [-1, 0, 1]) city.facet(canvas[0], [x + k * r * 0.6 - r * 0.26, y - r * 0.86], [x + k * r * 0.6 + r * 0.26, y - r * 0.86], [x + k * r * 0.6, y - r * 0.4]);
            });
            const people = limb.level === 0 ? 2 : 1;
            for (let k = 0; k < people; k++) {
              if (life[(i * 2 + k) % 32] > cityLife) continue;
              const citizen = CITIZENS[wrap(Math.floor(own[5] * 11) + i * 3 + k * 4, CITIZENS.length)];
              const s = r * (people > 1 ? 1.04 : 1.3);
              city.at(x + (people > 1 ? (k ? 0.44 : -0.44) * r : 0), y + r * (people > 1 ? 0.24 : 0.12), s, (p) => citizen(p, kitOf(i * 2 + k, plaza)), 0, people > 1 ? k === 1 : own[i % 60] < 0.5, 0.05);
            }
            if (limb.level === 0) {
              // Goods on a table between them
              city.box(lerpColor(rock, ink, 0.1), x - 0.045, y + 0.075, 0.09, 0.05, 0.008, 0.008);
              for (const k of [-1, 0, 1]) city.ball(canvas[0], x + k * 0.026, y + 0.066, 0.014, 0.014, 0, 0.006);
            }
          }
          // The lift in the trunk
          const shaft = growth.trunk - 0.17;
          const w = growth.thick * 0.46;
          city.form(lerpColor(main, ink, 0.6), (c) => c.roundRect(-w, -shaft, w * 2, shaft + 0.035, w), 0.009, line);
          const lift = -shaft + w * 1.4 + life[33] * Math.max(0, shaft - w * 2.4);
          city.line(gold, 0.007, [0, -shaft + 0.01], [0, lift - w]);
          city.form(gold, (c) => {
            c.moveTo(-w * 0.9, lift + w * 0.7);
            c.bezierCurveTo(-w * 1.6, lift - w * 1.5, w * 1.6, lift - w * 1.5, w * 0.9, lift + w * 0.7);
            c.closePath();
          }, 0.008, line);
          if (life[34] < cityLife) city.at(0, lift + w * 0.05, w * 1.5, (p) => CITIZENS[wrap(Math.floor(own[6] * 11), 11)](p, kitOf(40, gold)), 0, false, 0.05);
        });

        // The architect with the plan
        const side = own[62] < 0.5 ? -1 : 1;
        if (life[35] < cityLife) pen.at(shift + col * wide + side * 0.42, base - 0.075, 0.29, (p) => {
          crab(p, { look, main: single ? lerpColor(ink, pale, 0.44) : near(look, 10, 0.5), trim: gold, white: pale });
          p.at(0, 0.18, 1, (sheet) => {
            sheet.box(pale, -0.3, -0.1, 0.6, 0.34, 0.02, 0.03);
            const plan = growCoral(GROWTHS[1], 1.1, own).filter((limb) => limb.level < 4);
            sheet.at(0, 0.21, 0.27, (tree) => tree.stroke(single ? ink : near(look, 220, 0.3), 0.08, (c) => {
              for (const limb of plan) {
                c.moveTo(...limb.points[0]);
                c.lineTo(...limb.points[2]);
              }
            }));
            for (const k of [-1, 1]) sheet.ball(single ? lerpColor(ink, pale, 0.44) : near(look, 10, 0.5), k * 0.31, 0.06, 0.06, 0.05, 0, 0.03);
          });
        }, 0, false, 0.045);
        // Shells and weed beside the way
        pen.at(shift + col * wide - side * 0.4, base + 0.03, 0.2, (p) => snail(p, kitOf(50, sand)), 0, side > 0, 0.05);
        for (const [k, dx] of [0.7, 0.76, 0.83].entries()) pen.limb(single ? lerpColor(ink, pale, night ? 0.5 : 0.3) : near(look, 130, night ? 0.5 : 0.42), [[shift + (col + 0) * wide + dx, base + 0.02], [shift + col * wide + dx + 0.03, base - 0.1], [shift + col * wide + dx - 0.02, base - 0.2 - (k % 2) * 0.09]], [0.02, 0.024, 0.008], 0.01);
      }

      // Taxis between the cities
      for (let col = from; col <= to; col++) {
        const life = rolls(lifeAt(row, col, 1), 12);
        const serial = col + row * 2 + Math.floor(firstHue * 12);
        const x = shift + (col + 0.5) * wide;
        const kitOf = (k: number): Kit => {
          const body = distinct(sea, [colors[wrap(serial + k, colors.length)], ...colors, ink].map((color) => toned(look, color, night ? 0.66 : 0.5)), 90);
          return { look, main: body, trim: distinct(body, [gold, colors[wrap(serial + k + 1, colors.length)], pale], 80), white: pale };
        };
        const guest = CITIZENS[[0, 5, 7, 2, 6][wrap(serial, 5)]];
        if (life[0] < cityLife) pen.at(x + (life[1] - 0.5) * 0.1, base - 0.42 - life[2] * 0.06, 0.4, (p) => taxi(p, kitOf(1), toned(look, colors[wrap(serial + 3, colors.length)], 0.42), gold, life[3] < 0.85 ? (q) => guest(q, kitOf(4)) : null), 0, life[4] < 0.5, 0.03);
        if (life[5] < cityLife) pen.at(x + (life[6] - 0.5) * 0.3, base - 0.86 - life[7] * 0.1, 0.19, (p) => CITIZENS[[0, 4, 10, 7, 8][wrap(serial * 2 + 1, 5)]](p, kitOf(2)), 0, life[8] < 0.5, 0.05);
        for (let k = 0; k < 3; k++) pen.stroke(lerpColor(sea, pale, night ? 0.5 : 0.8), 0.008, (c) => c.arc(x + 0.2 + k * 0.02, base - 0.62 - k * 0.07, 0.014 + k * 0.005, 0, TAU));
      }
    }
    ctx.restore();
  },
};
