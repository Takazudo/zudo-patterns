import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'towerSize', label: 'Tower Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dives', label: 'Dives', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'pool', label: 'Pool', min: 0.5, max: 1.4, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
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
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── Divers. The hip is at zero, a body is a little longer than one unit. ─────────

interface Dive {
  neck: Dot;
  knee: Dot;
  foot: Dot;
  /** The far hand first */
  hands: readonly [Dot, Dot];
  bends?: readonly [number, number];
  /** Turn of the head against the back */
  nod?: number;
}
const DIVES = {
  arrow: { neck: [0.02, -0.34], knee: [0.01, 0.31], foot: [-0.02, 0.62], hands: [[0.06, -0.86], [0.03, -0.87]] },
  swan: { neck: [0.11, -0.31], knee: [-0.03, 0.3], foot: [-0.17, 0.58], hands: [[-0.22, -0.62], [0.53, -0.5]], bends: [1, -1], nod: -0.3 },
  pike: { neck: [0.32, 0.0], knee: [0.13, 0.3], foot: [0.25, 0.6], hands: [[0.3, 0.44], [0.26, 0.47]], bends: [1, 1], nod: 0.2 },
  tuck: { neck: [0.1, -0.31], knee: [0.31, -0.12], foot: [0.13, 0.15], hands: [[0.31, 0.0], [0.27, 0.05]], nod: 0.35 },
  sit: { neck: [-0.02, -0.34], knee: [0.3, -0.02], foot: [0.36, 0.28], hands: [[0.24, -0.16], [0.24, -0.35]], bends: [-1, -1] },
  stand: { neck: [0, -0.34], knee: [0.01, 0.31], foot: [0, 0.62], hands: [[0.1, 0.08], [-0.02, 0.1]], bends: [-1, 1] },
  ready: { neck: [0.01, -0.34], knee: [0.02, 0.31], foot: [0, 0.62], hands: [[0.51, -0.5], [0.53, -0.42]] },
  nose: { neck: [0, -0.34], knee: [0.06, 0.31], foot: [0, 0.62], hands: [[0.1, 0.06], [0.15, -0.44]], bends: [-1, -1], nod: 0.1 },
  wave: { neck: [0, -0.34], knee: [0.01, 0.31], foot: [0, 0.62], hands: [[0.1, 0.06], [0.42, -0.68]], bends: [-1, 1], nod: -0.1 },
  leap: { neck: [0.06, -0.33], knee: [0.2, 0.24], foot: [0.08, 0.52], hands: [[-0.3, -0.56], [0.4, -0.66]], bends: [1, -1], nod: -0.15 },
} satisfies Record<string, Dive>;
type DiveName = keyof typeof DIVES;

interface Swimmer {
  skin: string;
  suit: string;
  cap: string;
  trim: string;
  /** 0 with straps, 1 trunks, 2 a striped one, 3 a cap with petals */
  kind: number;
}

function drawDiver(pen: Pen, { skin, suit, cap, trim, kind }: Swimmer, pose: Dive, halo: string, held?: (pen: Pen) => void) {
  const { look } = pen;
  const { neck, knee, foot, hands, bends = [1, 1], nod = 0 } = pose;
  const [nx, ny] = neck;
  const l = Math.hypot(nx, ny);
  const back = Math.atan2(ny, nx) + Math.PI / 2;
  /** Along the back from the hip to the neck, and across it to the front */
  const at = (along: number, across: number): Dot => [nx * along - (ny / l) * across, ny * along + (nx / l) * across];
  const shoulder = at(0.86, 0);
  const arms = hands.map((hand, i): Dot[] => [shoulder, elbow(shoulder, hand, 0.27, 0.27, bends[i]), hand]);
  const toe: Dot = [foot[0] + (foot[0] - knee[0]) * 0.3, foot[1] + (foot[1] - knee[1]) * 0.3];
  const standing = pose === DIVES.stand || pose === DIVES.ready || pose === DIVES.nose || pose === DIVES.wave;
  const legs: Dot[] = [at(0.04, 0), knee, foot, standing ? [foot[0] + 0.12, foot[1] + 0.02] : toe];
  const torso: Dot[] = [at(0.94, 0), at(0.72, 0.008), at(0.32, 0), at(-0.02, -0.01)];
  const wide = { arm: [0.036, 0.031, 0.02], leg: [0.084, 0.058, 0.034, 0.012], body: [0.052, 0.094, 0.068, 0.09] };
  const lean = back + nod;
  const [hx, hy] = [nx + Math.sin(lean) * 0.12, ny - Math.cos(lean) * 0.12];
  // A thin bright line runs round the whole body
  for (const [points, widths] of [[arms[0], wide.arm], [legs, wide.leg], [torso, wide.body], [arms[1], wide.arm]] as const) pen.limb(halo, points, widths.map((w) => w + 0.026), 0);
  pen.disc(halo, hx, hy, 0.13);
  const [far, near2] = [deep(look, skin, 0.14), skin];
  pen.limb(far, arms[0], wide.arm);
  pen.limb(far, legs.map(([x, y]): Dot => [x + 0.03, y - 0.005]), wide.leg);
  pen.limb(near2, legs, wide.leg);
  pen.limb(near2, [at(1.08, 0), at(0.8, 0)], [0.036, 0.04]);
  pen.limb(kind === 1 ? skin : suit, torso, wide.body);
  // The suit goes down over the thigh
  const thigh = between(legs[0], knee, 0.34);
  pen.limb(suit, [at(0.12, 0), at(0, 0), thigh], [0.074, 0.09, 0.078], 0);
  pen.line(trim, 0.022, [thigh[0] - 0.06, thigh[1]], [thigh[0] + 0.06, thigh[1]]);
  if (kind === 1) pen.line(trim, 0.026, at(0.16, -0.07), at(0.16, 0.07));
  else if (kind === 2) for (const a of [0.24, 0.42, 0.6]) pen.line(trim, 0.028, at(a, -0.07), at(a, 0.07));
  else pen.curve(trim, 0.022, [at(0.8, 0.08), at(0.5, 0.02), at(0.18, -0.075)]);
  pen.at(hx, hy, 0.112, (head) => {
    head.ball(skin, 0, 0, 0.94, 1, 0, 0.12);
    const feature = distinct(skin, [look.ink, look.pale], 55);
    head.arc(feature, 0.12, 0.5, 0.0, 0.2, 0.15, Math.PI - 0.15);
    head.arc(feature, 0.1, 0.52, 0.34, 0.24, 0.3, Math.PI - 0.5);
    head.form(cap, (c) => {
      c.moveTo(1.0, -0.3);
      c.bezierCurveTo(0.9, -1.5, -1.3, -1.4, -1.06, 0.2);
      c.quadraticCurveTo(-0.9, 0.62, -0.6, 0.6);
      c.quadraticCurveTo(-0.3, -0.1, 1.0, -0.3);
    }, 0.12);
    if (kind === 3) for (let i = 0; i < 5; i++) head.disc(trim, ...polar(0.8, Math.PI * (1.02 + i * 0.17), -0.1, -0.1), 0.2);
    else head.stroke(trim, 0.13, (c) => {
      c.moveTo(-0.84, 0.32);
      c.quadraticCurveTo(-0.3, -0.36, 0.86, -0.5);
    });
  }, lean);
  pen.limb(skin, arms[1], wide.arm);
  if (held) pen.at(hands[1][0], hands[1][1], 1, held);
}

// ── The building ─────────

interface Style {
  sky: string;
  ray: string;
  stone: string;
  stoneLow: string;
  gold: string;
  line: string;
  silver: string;
  silverLow: string;
  lamp: string;
}

/** Steps from the outside to the middle: half width and height */
const TOWERS: readonly (readonly (readonly [w: number, h: number])[])[] = [
  [[0.33, 0.16], [0.24, 0.32], [0.16, 0.5], [0.085, 0.7]],
  [[0.36, 0.1], [0.27, 0.2], [0.18, 0.3], [0.09, 0.4]],
  [[0.3, 0.2], [0.21, 0.42], [0.12, 0.6]],
  [[0.43, 0.1], [0.345, 0.22], [0.26, 0.34], [0.175, 0.46], [0.09, 0.58]],
  [[0.22, 0.14], [0.15, 0.48], [0.075, 0.68]],
];

function drawTower(pen: Pen, { stone, stoneLow, gold, line, lamp }: Style, steps: (typeof TOWERS)[number], boards: readonly number[]) {
  steps.forEach(([w, h], i) => {
    const inner = steps[i + 1]?.[0] ?? 0;
    for (const s of [-1, 1]) if (boards.includes(i)) {
      // A board of gold, with its shadow line
      const [x0, x1] = [s * (w - 0.02), s * (w + 0.13)];
      pen.poly(line, [[x0, -h + 0.012], [x1, -h + 0.012], [x0, -h + 0.05]], 0);
      pen.box(gold, Math.min(x0, x1), -h - 0.006, Math.abs(x1 - x0), 0.02, 0.004);
    }
    pen.poly(i % 2 ? stoneLow : stone, [[-w, 0.02], [-w, -h], [w, -h], [w, 0.02]]);
    pen.facet(gold, [-w, -h + 0.026], [w, -h + 0.026], [w, -h + 0.04], [-w, -h + 0.04]);
    pen.line(line, 0.004, [-w, -h + 0.055], [w, -h + 0.055]);
    // Tall fluted lines in pairs, and a lit window in every step
    for (const s of [-1, 1]) {
      const mid = s * (w + inner) * 0.5;
      const [top, bottom] = [-h + 0.075, 0];
      const half = Math.min(0.016, (w - inner) * 0.2);
      for (const d of [-0.32, 0.32]) pen.line(line, 0.004, [mid + d * (w - inner), top], [mid + d * (w - inner), bottom]);
      pen.form(lamp, (c) => {
        c.moveTo(mid - half, bottom);
        c.lineTo(mid - half, top + half + 0.01);
        c.lineTo(mid, top);
        c.lineTo(mid + half, top + half + 0.01);
        c.lineTo(mid + half, bottom);
        c.closePath();
      }, 0.005);
    }
  });
  // Middle: a door and chevrons that climb
  const [w, h] = steps[steps.length - 1];
  const wide = w * 0.52;
  for (let y = -h + 0.11; y < -0.17; y += 0.05) pen.line(gold, 0.009, [-wide, y + 0.03], [0, y], [wide, y + 0.03]);
  const door = (c: Ctx) => {
    c.moveTo(-wide, 0.02);
    c.lineTo(-wide, -0.09);
    c.arc(0, -0.09, wide, Math.PI, TAU);
    c.lineTo(wide, 0.02);
    c.closePath();
  };
  pen.form(lamp, door);
  pen.clip(door, () => {
    for (let i = 1; i < 6; i++) pen.line(line, 0.005, [0, -0.09], polar(0.2, Math.PI + (i * Math.PI) / 6, 0, -0.09));
    pen.line(line, 0.007, [-wide, -0.09], [wide, -0.09]);
    pen.line(line, 0.007, [0, -0.09], [0, 0.02]);
  });
}

/** A fan of rays: an ornament, and also the splash */
function fan(pen: Pen, colors: readonly string[], x: number, y: number, r: number, count: number, open = 1, drops?: string) {
  for (let i = 0; i < count; i++) {
    const a = -Math.PI / 2 + (((i + 0.5) / count) * 2 - 1) * open * (Math.PI / 2);
    const half = (open * Math.PI) / count / 2 * 0.86;
    const long = r * (1 - Math.abs(((i + 0.5) / count) * 2 - 1) * 0.3) * (i % 2 ? 0.84 : 1);
    pen.facet(colors[i % colors.length], [x, y], polar(long, a - half, x, y), polar(long * 1.06, a, x, y), polar(long, a + half, x, y));
    if (drops) pen.disc(drops, ...polar(long * 1.2, a, x, y), r * 0.045);
  }
}

function splash(pen: Pen, { silver, silverLow, sky }: Style, x: number, size: number) {
  fan(pen, [withAlpha(sky, 0.7)], x, 0.02, size * 1.12, 11, 0.9);
  fan(pen, [silver, silverLow], x, 0.02, size, 11, 0.9, silver);
}

function heron(pen: Pen, { stone, line, gold }: Style, coat: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    for (const dx of [-0.04, 0.08]) p.line(gold, 0.03, [dx, 0], [dx + 0.02, -0.36], [dx - 0.04, -0.56]);
    p.limb(coat, [[-0.42, -0.42], [-0.12, -0.62], [0.12, -0.74]], [0.03, 0.16, 0.1], 0.03);
    p.limb(stone, [[0.1, -0.74], [0.26, -0.96], [0.06, -1.14], [0.16, -1.36]], [0.08, 0.055, 0.045, 0.05], 0.03);
    p.facet(coat, [-0.46, -0.4], [-0.02, -0.72], [0.12, -0.58], [-0.1, -0.44]);
    p.ball(stone, 0.18, -1.38, 0.1, 0.085, 0, 0.03);
    p.poly(gold, [[0.24, -1.44], [0.64, -1.34], [0.24, -1.33]], 0.02);
    p.limb(line, [[0.16, -1.44], [0.0, -1.46], [-0.2, -1.36]], [0.03, 0.022, 0.004], 0);
    p.disc(line, 0.2, -1.4, 0.022);
    p.stroke(gold, 0.022, (c) => c.arc(0.2, -1.4, 0.05, 0, TAU));
    // The mark is a fan
    p.line(line, 0.03, [0.2, -0.62], [0.52, -0.94]);
    p.ball(stone, 0.6, -1.04, 0.17, 0.17, 0, 0.03);
    fan(p, [gold], 0.6, -0.96, 0.17, 5, 0.9);
  }, 0, false);
}

function penguin(pen: Pen, { line, stone, gold }: Style, x: number, y: number, size: number, mirror: boolean) {
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) p.ball(gold, s * 0.12, -0.02, 0.1, 0.04, 0, 0.02);
    p.ball(line, 0, -0.42, 0.27, 0.42, 0, 0.03);
    p.disc(stone, 0.05, -0.36, 0.17, 0.31);
    p.ball(line, 0.02, -0.86, 0.18, 0.18, 0, 0.03);
    p.disc(stone, 0.09, -0.84, 0.09, 0.1);
    p.disc(line, 0.1, -0.88, 0.025);
    p.poly(gold, [[0.16, -0.88], [0.34, -0.82], [0.16, -0.78]], 0.02);
    p.limb(line, [[-0.16, -0.62], [-0.34, -0.4], [-0.32, -0.2]], [0.06, 0.06, 0.03], 0.02);
  }, 0, mirror);
}

// ── What happens at a tower. The water lies at y = 0. ─────────

interface Site {
  pen: Pen;
  look: Look;
  style: Style;
  coat: string;
  /** Size of the tower */
  k: number;
  jump: (serial: number, x: number, y: number, turn: number, pose: DiveName, mirror?: boolean, held?: (pen: Pen) => void, size?: number) => boolean;
}
const LONG = 0.215;
/** On a step the feet stand on the stone */
const onStep = (h: number) => -h - 0.625 * LONG;

function plunge({ pen, style, jump }: Site, serial: number, x: number, size: number, turn = 0) {
  splash(pen, style, x, size);
  pen.clip((c) => c.rect(x - 0.4, -1, 0.8, 0.99), () => jump(serial, x, -0.05, Math.PI + turn, 'arrow'));
}

const SHOWS: readonly { tower: number; boards: readonly number[]; play: (site: Site) => void }[] = [
  { tower: 0, boards: [1, 3], play: (site) => { // Two arcs like the lines of the building
    const { k, jump, pen, style } = site;
    const h = 0.7 * k;
    for (const s of [-1, 1]) {
      splash(pen, style, s * 0.6, 0.15);
      const n = s > 0 ? 10 : 0;
      jump(n + 3, s * 0.585, -0.19, s * 2.9, 'arrow', s < 0);
      jump(n + 2, s * 0.545, -h * 0.76, s * 1.5, 'pike', s < 0);
      jump(n + 1, s * 0.345, -h - 0.09, s * 0.75, 'swan', s < 0);
      jump(n + 4, s * 0.31 * k, onStep(0.32 * k), 0, 'ready', s < 0);
    }
    jump(20, 0, onStep(h), 0, 'wave');
  } },
  { tower: 1, boards: [0], play: (site) => { // A fan of ladies
    const { k, jump, pen, style } = site;
    const y = -0.4 * k - 0.015;
    fan(pen, [style.gold, style.stone], 0, y, 0.15, 9, 1);
    for (let i = 0; i < 7; i++) {
      const a = (i - 3) * 0.44;
      jump(i, Math.sin(a) * 0.29, y - Math.cos(a) * 0.29, a, 'arrow', i < 3);
    }
    for (const s of [-1, 1]) {
      jump(s > 0 ? 7 : 8, s * 0.42 * k, onStep(0.1 * k), 0, s > 0 ? 'nose' : 'ready', s < 0);
      splash(pen, style, s * 0.6, 0.1);
    }
  } },
  { tower: 2, boards: [2], play: (site) => { // One still holds his tea
    const { k, jump, style, look } = site;
    jump(1, 0.41, -0.6 * k + 0.05, 0.22, 'sit', false, (h) => {
      h.ball(look.pale, 0.02, 0.05, 0.12, 0.028, 0, 0.012);
      h.form(look.pale, (c) => {
        c.moveTo(-0.05, -0.08);
        c.lineTo(0.11, -0.08);
        c.quadraticCurveTo(0.1, 0.04, 0.03, 0.04);
        c.quadraticCurveTo(-0.04, 0.04, -0.05, -0.08);
      }, 0.014);
      for (const dx of [0, 0.06]) h.curve(style.stone, 0.014, [[dx, -0.13], [dx + 0.03, -0.19], [dx, -0.25]]);
    }, 1.14);
    jump(2, -0.41, -0.6 * k - 0.0, -1.0, 'swan', true, undefined, 1.14);
    jump(3, 0, onStep(0.6 * k), 0, 'nose');
    for (const s of [-1, 1]) {
      jump(s > 0 ? 4 : 5, s * 0.262 * k, onStep(0.2 * k), 0, s > 0 ? 'wave' : 'stand', s < 0);
      plunge(site, s > 0 ? 6 : 7, s * 0.55, 0.19, s * 0.08);
    }
  } },
  { tower: 4, boards: [1], play: (site) => { // The judge is a heron
    const { k, jump, pen, style, coat } = site;
    heron(pen, style, coat, -0.01, -0.68 * k, 0.185);
    for (const s of [-1, 1]) {
      jump(s > 0 ? 1 : 2, s * 0.38, -0.7 * k, s * (s > 0 ? 1.9 : 1.2), s > 0 ? 'tuck' : 'swan', s < 0, undefined, 1.1);
      jump(s > 0 ? 3 : 4, s * 0.22 * k, onStep(0.48 * k), 0, s > 0 ? 'ready' : 'wave', s < 0);
      plunge(site, s > 0 ? 5 : 6, s * 0.44, 0.24, s * -0.06);
      jump(s > 0 ? 7 : 8, s * 0.6, -0.36, s * 2.5, 'swan', s < 0);
    }
  } },
  { tower: 3, boards: [4], play: (site) => { // The queue on the steps
    const { k, jump, pen, style } = site;
    const steps = TOWERS[3];
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) {
      const x = s * ((steps[i][0] + steps[i + 1][0]) / 2) * k;
      if (s > 0 && i === 1) penguin(pen, style, x, -steps[i][1] * k, 0.17, true);
      else jump((s > 0 ? 0 : 5) + i, x, onStep(steps[i][1] * k), 0, i === 2 && s < 0 ? 'nose' : 'stand', s > 0);
    }
    for (const s of [-1, 1]) {
      jump(s > 0 ? 11 : 12, s * 0.36, -0.58 * k - 0.2, s * 0.8, s > 0 ? 'leap' : 'swan', s < 0);
      jump(s > 0 ? 13 : 14, s * 0.56, -0.4, s * 2.6, 'pike', s < 0);
      splash(pen, style, s * 0.57, 0.14);
    }
  } },
];

// scheme-mode: semantic
export const decoDiverTowers: PatternGenerator = {
  name: 'deco-diver-towers',
  displayName: 'Deco Diver Towers',
  description: 'High divers leap from stepped towers into a silver pool: they turn in arcs like the lines of the building, one still holds his tea, ladies in caps open like a fan, and the judge is a heron.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const towerSize = getParam(options, paramDefs, 'towerSize');
    const dives = getParam(options, paramDefs, 'dives');
    const pool = getParam(options, paramDefs, 'pool');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.6, 145);
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const [slideX, slideY, firstShow, strideRoll, firstHue, hueStep] = rolls(rand, 6);
    const crewAt = forkPlaces(rand);
    const stride = pick([1, 2, 3, 4], strideRoll);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.008);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down, frieze] = [1.4, 1.26, 0.1];
    const depth = 0.2 * pool;
    const panel = down - depth - frieze;
    const offX = (slideX - 0.5) * across;
    const offY = 0.34 + (slideY - 0.5) * 0.3;
    const reach = halfX + 0.1;
    const line = lerpColor(ink, brights[0], 0.06);
    const gold = single ? toned(look, brights[0], night ? 0.7 : 0.5) : near(look, 44, night ? 0.68 : 0.62);
    const cool = [...brights].sort((a, b) => contrastRatio(b, gold) - contrastRatio(a, gold));

    const [topRow, lowRow] = [Math.floor((-halfY - offY) / down), Math.ceil((halfY - offY) / down) + 1];
    for (let row = topRow; row <= lowRow; row++) {
      const water = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = single ? brights[0] : cool[wrap(row * (1 + Math.floor(hueStep * 2)) + Math.floor(firstHue * cool.length), cool.length)];
      const style: Style = {
        sky: toned(look, hue, night ? 0.2 : single ? 0.5 : 0.46),
        ray: toned(look, hue, night ? 0.29 : single ? 0.61 : 0.57),
        stone: lerpColor(pale, single ? pale : near(look, 40, 0.86), 0.25),
        stoneLow: lerpColor(pale, line, night ? 0.24 : 0.13),
        gold,
        line,
        silver: lerpColor(pale, single ? brights[0] : near(look, 210, 0.66), 0.16),
        silverLow: toned(look, single ? brights[0] : lerpColor(near(look, 210, 0.6), pale, 0.35), night ? 0.6 : 0.68),
        lamp: single ? lerpColor(pale, ink, 0.1) : lerpColor(near(look, 47, 0.86), pale, 0.2),
      };
      const { sky, ray, silver, silverLow, stone } = style;
      const suits = [toned(look, near(look, 8, 0.5), night ? 0.52 : 0.38), line, pale, gold, toned(look, brights[wrap(row, brights.length)], night ? 0.6 : 0.32)];
      const top = water - panel;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];

      // Sky with rays that meet between the towers
      pen.box(sky, -reach, top, reach * 2, panel + 0.05, 0, 0);
      const showAt = (col: number) => SHOWS[wrap((col + row * 3) * stride + Math.floor(firstShow * SHOWS.length), SHOWS.length)];
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const [w, h] = [across / 2, panel];
        const high = 0.5 * towerSize;
        pen.clip((c) => c.rect(x - w, top, across, h + 0.02), () => {
          for (let i = 0; i < 28; i += 2) {
            const a = ((i - 0.5) / 28) * TAU;
            pen.facet(ray, [x, water - high], polar(2, a, x, water - high), polar(2, a + TAU / 28, x, water - high));
          }
          for (const r of [0.44, 0.462, 0.62]) pen.stroke(r > 0.6 ? withAlpha(stone, 0.55) : gold, r > 0.6 ? 0.005 : 0.008, (c) => c.arc(x, water - high, r, 0, TAU));
        });
      }
      for (let col = from; col <= to; col++) {
        // Between two towers stands a tall fluted pillar with a fan
        const px = shift + (col + 0.5) * across;
        const tall = panel * 0.5;
        for (const [half, height2] of [[0.032, tall * 0.92], [0.017, tall]]) pen.box(half > 0.02 ? style.stoneLow : stone, px - half, water - height2, half * 2, height2 + 0.02, 0);
        fan(pen, [gold, stone], px, water - tall, 0.12, 9, 1);
        pen.ball(gold, px, water - tall, 0.026);
      }

      for (let col = from; col <= to; col++) pen.at(shift + col * across, water, 1, (spot) => {
        const { tower, boards, play } = showAt(col);
        spot.at(0, 0, towerSize, (p) => drawTower(p, style, TOWERS[tower], boards));
        play({
          pen: spot,
          look,
          style,
          coat: night ? silverLow : lerpColor(line, silverLow, 0.25),
          k: towerSize,
          jump: (serial, x, y, turn, pose, mirror = false, held, size = 1) => {
            const own = crewAt(row, col, serial);
            const [stay, a, b, c, d] = rolls(own, 5);
            if (stay >= dives) return false;
            const skin = pick(look.skins, a);
            const suit = distinct(skin, [suits[Math.floor(b * suits.length)], ...suits].filter((color) => contrastRatio(color, sky) > 1.35), 80);
            const cap = distinct(skin, [suits[Math.floor(c * suits.length)], suit, ...suits], 80);
            spot.at(x, y, LONG * size, (p) => drawDiver(p, { skin, suit, cap, trim: distinct(suit, [gold, pale, line], 90), kind: tower === 1 ? 3 : Math.floor(d * 4) }, DIVES[pose], stone, held), turn, mirror, 0.018);
            return true;
          },
        });
      });

      // The pool: flat scales of silver
      const size = 0.088;
      const lines = Math.ceil(depth / (size * 0.5)) + 1;
      const pool2 = (c: Ctx) => c.rect(-reach, water - 0.004, reach * 2, depth + 0.004);
      pen.clip(pool2, () => {
        pen.box(silverLow, -reach, water - 0.01, reach * 2, depth + 0.02, 0, 0);
        for (let j = lines; j >= 0; j--) {
          const y = water + j * size * 0.5;
          const first = Math.floor((-reach - shift) / (size * 2)) - 1;
          for (let i = first; shift + i * size * 2 < reach + size; i++) {
            const x = shift + (i + (j % 2) * 0.5) * size * 2;
            pen.ball(j % 2 ? silver : silverLow, x, y, size, size, 0, 0.006);
            for (const r of [0.66, 0.36]) pen.stroke(j % 2 ? silverLow : silver, 0.009, (c) => c.arc(x, y, size * r, 0, Math.PI));
          }
        }
      });
      pen.line(line, 0.008, [-reach, water], [reach, water]);
      pen.line(stone, 0.008, [-reach, water + 0.012], [reach, water + 0.012]);

      // A frieze of steps closes the pool
      const edge = water + depth;
      pen.box(line, -reach, edge, reach * 2, frieze, 0, 0);
      for (const y of [0.012, 0.024, frieze - 0.024, frieze - 0.012]) pen.line(gold, 0.004, [-reach, edge + y], [reach, edge + y]);
      const step = 0.14;
      for (let i = Math.floor((-reach - shift) / step) - 1; shift + i * step < reach + step; i++) {
        const x = shift + i * step;
        const base = edge + frieze - 0.03;
        pen.facet(i % 2 ? gold : stone, [x - 0.054, base], [x - 0.054, base - 0.013], [x - 0.034, base - 0.013], [x - 0.034, base - 0.027], [x - 0.015, base - 0.027], [x - 0.015, base - 0.04], [x + 0.015, base - 0.04], [x + 0.015, base - 0.027], [x + 0.034, base - 0.027], [x + 0.034, base - 0.013], [x + 0.054, base - 0.013], [x + 0.054, base]);
      }
    }
    ctx.restore();
  },
};
