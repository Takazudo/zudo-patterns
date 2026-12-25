import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'basketSize', label: 'Basket Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'weave', label: 'Weave (fine to bold)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'steaming', label: 'Steaming', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#6d4430'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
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
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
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

// ── People, one unit tall, their feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Trousers, or a skirt whose hem swings */
  skirt: boolean;
  /** Which hair, 0 to 6 */
  style: number;
}

interface Stance {
  hip: Dot;
  neck: Dot;
  /** Knee and ankle: the leg behind, then the leg in front */
  legs: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Elbow and hand: the arm behind, then the arm in front */
  arms: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Where the face looks: -1 left, 1 right, 0 to us */
  face: number;
}

function drawHead(pen: Pen, { skin, hair, style }: Wear, face: number) {
  const { look, pixel } = pen;
  if (style === 2 || style === 5) {
    const drop = style === 2 ? 0.17 : 0.1;
    for (const side of [-1, 1]) pen.form(hair, (c) => {
      c.moveTo(side * 0.03, -0.06);
      c.lineTo(side * 0.074, -0.03);
      c.bezierCurveTo(side * 0.105, drop * 0.5, side * 0.075, drop * 0.8, side * 0.1, drop);
      c.quadraticCurveTo(side * 0.05, drop * 1.12, side * 0.034, drop * 0.72);
      c.closePath();
    });
  }
  if (style === 3) pen.ball(hair, -face * 0.045, -0.1, 0.038);
  if (style === 4) for (let i = 0; i < 9; i++) pen.ball(hair, Math.cos(i * 0.52 + 2.6) * 0.07, -0.02 + Math.sin(i * 0.52 + 2.6) * 0.075, 0.032);
  pen.ball(skin, 0, 0, 0.066, 0.075);
  if (style === 6) pen.form(hair, (c) => {
    c.moveTo(-0.066, 0);
    c.bezierCurveTo(-0.07, 0.12, 0.07, 0.12, 0.066, 0);
    c.quadraticCurveTo(face * 0.02, 0.05, -0.066, 0);
  });
  else pen.form(hair, (c) => {
    c.moveTo(-0.07, 0.012 + face * 0.014);
    c.bezierCurveTo(-0.09, -0.105, 0.09, -0.105, 0.07, 0.012 - face * 0.014);
    c.quadraticCurveTo(0.045, -0.036, face * 0.03, -0.034);
    c.quadraticCurveTo(-0.04, -0.03, -0.07, 0.012 + face * 0.014);
  });
  if (pixel < 60) return;
  const fx = face * 0.02;
  for (const side of [-1, 1]) {
    pen.disc(look.ink, fx + side * 0.024, 0.005, 0.0085, 0.0105);
    pen.disc(near(look, 8, 0.6), fx + side * 0.04, 0.026, 0.011, 0.008);
  }
  if (style !== 6) pen.arc(look.ink, 0.0075, fx, 0.026, 0.018, 0.12 * Math.PI, 0.88 * Math.PI);
}

function drawPerson(pen: Pen, wear: Wear, { hip, neck, legs, arms, face }: Stance, extra?: { head?: (pen: Pen) => void; torso?: (pen: Pen) => void }) {
  const { skin, top, low, trim, shoe, skirt } = wear;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const way = face < 0 ? -1 : 1;
  const arm = (i: 0 | 1) => {
    const shoulder = at(0.1, (i ? 1 : -1) * (face ? 0.045 * way : 0.075));
    const [elbow, hand] = arms[i];
    pen.limb(skin, [shoulder, elbow, hand], [0.03, 0.025, 0.017]);
    pen.ball(skin, hand[0], hand[1], 0.023, 0.023, 0, pen.rim * 0.7);
    pen.limb(top, [shoulder, elbow, between(elbow, hand, 0.55)], [0.037, 0.032, 0.028]);
  };
  const leg = (i: 0 | 1) => {
    const [knee, ankle] = legs[i];
    const root = at(0.98, (i ? 1 : -1) * 0.03);
    if (skirt) pen.limb(skin, [root, knee, ankle], [0.048, 0.034, 0.021]);
    else pen.limb(low, [root, knee, between(knee, ankle, 0.93)], [0.055, 0.044, 0.034]);
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.026, -0.022);
      c.lineTo(0.022, -0.022);
      c.quadraticCurveTo(0.05, 0.004, 0.088, 0.014);
      c.quadraticCurveTo(0.1, 0.034, 0.08, 0.036);
      c.lineTo(-0.03, 0.036);
      c.closePath();
    }), 0, way < 0);
  };
  arm(0);
  leg(0);
  leg(1);
  if (skirt) {
    const hem = (t: number): Dot => [hip[0] + (t - 0.5) * 0.3, hip[1] + 0.27 + Math.sin(t * Math.PI * 5) * 0.012];
    pen.form(low, (c) => {
      c.moveTo(...at(0.62, -0.064));
      c.quadraticCurveTo(hip[0] - 0.09, hip[1] + 0.02, ...hem(0));
      for (let i = 1; i <= 10; i++) c.lineTo(...hem(i / 10));
      c.quadraticCurveTo(hip[0] + 0.09, hip[1] + 0.02, ...at(0.62, 0.064));
      c.closePath();
    });
    pen.curve(trim, 0.016, Array.from({ length: 11 }, (_, i): Dot => between(hem(i / 10), hip, 0.12)));
  }
  pen.limb(skin, [at(0.05, 0), [neck[0] + face * 0.006, neck[1] - 0.035]], [0.026, 0.024]);
  pen.blob(top, [at(0, -0.035), at(0.07, -0.082), at(0.35, -0.076), at(0.66, -0.058), at(1.02, -0.07), at(1.08, 0), at(1.02, 0.07), at(0.66, 0.058), at(0.35, 0.076), at(0.07, 0.082), at(0, 0.035), at(0.03, 0)]);
  if (!skirt) pen.line(trim, 0.014, at(0.98, -0.066), at(0.98, 0.066));
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  if (extra?.torso) pen.at(neck[0], neck[1], 1, extra.torso, axis);
  pen.at(neck[0] + face * 0.012, neck[1] - 0.092, 1, (head) => {
    drawHead(head, wear, face);
    extra?.head?.(head);
  }, axis * 0.6);
  arm(1);
}

// ── Steamers. A basket has radius 1 and is seen from a slant, so circles become ellipses. ─────────

const SQUASH = 0.5;
/** Height of one basket, and how far the next one sits above it */
const WALL = 0.36;
const DOME = 0.36;

interface Kitchen {
  cane: string;
  caneLight: string;
  caneDark: string;
  hollow: string;
  dough: string;
  green: string;
  red: string;
  gold: string;
  pink: string;
  soy: string;
  steam: string;
  /** Strips across the lid */
  strips: number;
}

const ring = (c: Ctx, r: number, y = 0, from = 0, to = TAU, back = false) => c.ellipse(0, y, r, r * SQUASH, 0, from, to, back);

function basketWall(pen: Pen, kit: Kitchen, accent: string) {
  const outline = (c: Ctx) => {
    ring(c, 1, 0, 0, Math.PI);
    ring(c, 1, -WALL, Math.PI, TAU);
    c.closePath();
  };
  pen.form(kit.cane, outline);
  const [top, bottom] = [-WALL + 0.09, -0.08];
  const band = (from: number, to: number) => (c: Ctx) => {
    ring(c, 1, to, 0, Math.PI);
    ring(c, 1, from, Math.PI, 0, true);
    c.closePath();
  };
  pen.form(kit.caneDark, band(top, bottom), 0);
  // Strips round the wall go over and under upright ones
  const uprights = pen.pixel > 40 ? 22 : 12;
  const levels = pen.pixel > 40 ? 3 : 2;
  const tall = (bottom - top) / levels;
  for (const [color, odd] of [[kit.cane, 0], [kit.caneLight, 1]] as const) pen.form(color, (c) => {
    for (let level = 0; level < levels; level++) for (let i = (level + odd) % 2; i < uprights; i += 2) {
      const [a, b] = [(i + (odd ? 0.02 : 0.2)) / uprights, (i + (odd ? 0.98 : 0.8)) / uprights].map((t) => Math.PI * (1 - t));
      const [y0, y1] = [top + level * tall + (odd ? 0.012 : 0), top + (level + 1) * tall - (odd ? 0.012 : 0)];
      c.moveTo(Math.cos(a), Math.sin(a) * SQUASH + y0);
      c.lineTo(Math.cos(b), Math.sin(b) * SQUASH + y0);
      c.lineTo(Math.cos(b), Math.sin(b) * SQUASH + y1);
      c.lineTo(Math.cos(a), Math.sin(a) * SQUASH + y1);
      c.closePath();
    }
  }, 0);
  // Shade to the right, then the hoops
  pen.clip(outline, () => {
    pen.flat(withAlpha(pen.look.ink, 0.16), 0.45, -1, 0.6, 1.6);
    pen.flat(withAlpha(pen.look.ink, 0.12), 0.75, -1, 0.4, 1.6);
  });
  pen.form(kit.caneLight, band(-0.09, 0), pen.rim * 0.7);
  pen.form(accent, band(-WALL - 0.005, -WALL + 0.09), pen.rim * 0.7);
  pen.stroke(deep(pen.look, accent, 0.45), 0.03, (c) => {
    for (const a of [0.24, 0.42, 0.72, 0.88]) for (const d of [0, 0.02]) {
      const [x, y] = [Math.cos(Math.PI * (a + d)), Math.sin(Math.PI * (a + d)) * SQUASH];
      c.moveTo(x, y - WALL + 0.01);
      c.lineTo(x, y - WALL + 0.075);
    }
  });
}

/** Points of the dome in the picture: (u, v) run over the round lid as seen from straight above */
const onDome = (u: number, v: number): Dot => [u, v * SQUASH - DOME * (1 - u * u - v * v)];
const DOME_EDGE: Dot[] = (() => {
  const upper: Dot[] = [];
  const lower: Dot[] = [];
  for (let i = 0; i <= 32; i++) {
    const u = -Math.cos((i / 32) * Math.PI);
    const rim = Math.sqrt(Math.max(0, 1 - u * u));
    const highest = Math.max(-rim, -SQUASH / (2 * DOME));
    upper.push(onDome(u, highest));
    lower.push([u, rim * SQUASH]);
  }
  return [...upper, ...lower.reverse()];
})();

type Weave = (i: number, j: number) => boolean;
const WEAVES: readonly Weave[] = [
  (i, j) => (((i + j) % 4) + 4) % 4 < 2,
  (i, j) => (i + j) % 2 === 0,
  (i, j) => ((((j % 8) + 8) % 8 < 4 ? i + j : i - j) + 400) % 4 < 2,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 2)) % 2 === 0,
];

/** A woven lid that lies on y = 0 */
function wovenLid(pen: Pen, kit: Kitchen, accent: string, own: readonly number[]) {
  const { look } = pen;
  const outline = (c: Ctx) => {
    for (const point of DOME_EDGE) c.lineTo(...point);
    c.closePath();
  };
  pen.form(kit.caneDark, outline);
  const n = Math.max(5, Math.min(kit.strips, Math.floor(pen.pixel / 2)));
  const cell = 2 / n;
  const over = pick(WEAVES, own[0]);
  const turn = (own[1] - 0.5) * 1.5;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const stripe = 2 + Math.floor(own[2] * 3);
  const dyed = own[3];
  const isDyed = (k: number) => dyed < 0.72 && ((k % (stripe * 2)) + stripe * 2) % (stripe * 2) < (dyed < 0.3 ? 1 : 2);
  const groups = new Map<string, Dot[][]>();
  const half = Math.ceil(n / 2) + 1;
  for (let i = -half; i < half; i++) for (let j = -half; j < half; j++) {
    const [cu, cv] = [(i + 0.5) * cell, (j + 0.5) * cell];
    if (cu * cu + cv * cv > (1 + cell) ** 2) continue;
    const across = over(i, j);
    // The strip on top keeps its full length here and shows a dark gap at its sides
    const [hu, hv] = across ? [cell * 0.52, cell * 0.41] : [cell * 0.41, cell * 0.52];
    const color = across ? (isDyed(j) ? accent : kit.caneLight) : isDyed(i) ? accent : kit.cane;
    const quad = [[-hu, -hv], [hu, -hv], [hu, hv], [-hu, hv]].map(([du, dv]) => {
      const [u, v] = [cu + du, cv + dv];
      return onDome(u * cos - v * sin, u * sin + v * cos);
    });
    const group = groups.get(color);
    if (group) group.push(quad);
    else groups.set(color, [quad]);
  }
  pen.clip(outline, () => {
    for (const [color, quads] of groups) pen.form(color, (c) => {
      for (const quad of quads) {
        c.moveTo(...quad[0]);
        for (const point of quad.slice(1)) c.lineTo(...point);
        c.closePath();
      }
    }, 0);
    // Light from the upper left
    pen.form(withAlpha(look.ink, 0.18), (c) => {
      c.moveTo(1.1, -0.6);
      c.quadraticCurveTo(0.5, 0.3, -0.7, 0.42);
      c.lineTo(-0.4, 0.8);
      c.lineTo(1.2, 0.8);
      c.closePath();
    }, 0);
    pen.disc(withAlpha(look.pale, 0.28), -0.34, -0.3, 0.32, 0.12, -0.25);
  });
  pen.form(kit.caneLight, (c) => {
    ring(c, 1, 0.09, 0, Math.PI);
    ring(c, 1, 0, Math.PI, 0, true);
    c.closePath();
  });
  pen.form(accent, (c) => {
    ring(c, 1, 0.02, 0, Math.PI);
    ring(c, 0.95, -0.02, Math.PI, 0, true);
    c.closePath();
  }, pen.rim * 0.6);
  // Loop to lift it
  pen.stroke(deep(look, kit.cane, 0.72), 0.13, (c) => c.ellipse(0, -DOME - 0.03, 0.13, 0.13, 0, Math.PI * 0.95, Math.PI * 2.05));
  pen.stroke(kit.caneLight, 0.075, (c) => c.ellipse(0, -DOME - 0.03, 0.13, 0.13, 0, Math.PI * 0.95, Math.PI * 2.05));
}

// ── What is inside. Each piece has a radius of about 1 and rests on y = 0.75. ─────────

type Piece = (pen: Pen, kit: Kitchen, own: readonly number[]) => void;

const dome = (pen: Pen, color: string, wide = 1, tall = 1) => {
  const trace = (c: Ctx) => {
    c.moveTo(-0.98 * wide, 0.42);
    c.bezierCurveTo(-1.02 * wide, -0.9 * tall, 1.02 * wide, -0.9 * tall, 0.98 * wide, 0.42);
    c.bezierCurveTo(0.9 * wide, 0.88, -0.9 * wide, 0.88, -0.98 * wide, 0.42);
    c.closePath();
  };
  pen.form(color, trace);
  pen.clip(trace, () => pen.form(withAlpha(pen.look.ink, 0.12), (c) => {
    c.moveTo(1.1, -0.6);
    c.quadraticCurveTo(0.8, 0.5, -0.9, 0.62);
    c.lineTo(1.1, 1);
    c.closePath();
  }, 0));
};
const face = (pen: Pen, y: number, apart = 0.34, sleepy = false) => {
  const { ink } = pen.look;
  for (const side of [-1, 1]) {
    if (sleepy) pen.arc(ink, 0.07, side * apart, y - 0.04, 0.11, 0.15 * Math.PI, 0.85 * Math.PI);
    else pen.disc(ink, side * apart, y, 0.085, 0.1);
  }
};
const pinches = (pen: Pen, color: string, n = 9) => {
  pen.stroke(color, 0.055, (c) => {
    for (let i = 0; i < n; i++) {
      const a = Math.PI * (1.08 - (i / (n - 1)) * 1.16);
      c.moveTo(Math.cos(a) * 0.1, -0.5 + Math.sin(a) * 0.05);
      c.quadraticCurveTo(Math.cos(a) * 0.5, -0.4, Math.cos(a) * 0.74, -0.1 + Math.sin(a) * 0.32);
    }
  });
};

const soupDumpling: Piece = (pen, { dough }) => {
  dome(pen, dough);
  const fold = deep(pen.look, dough, 0.3);
  pinches(pen, fold);
  pen.ball(dough, 0, -0.5, 0.2, 0.13);
  pen.curve(fold, 0.05, [[-0.1, -0.5], [0, -0.55], [0.08, -0.48], [0, -0.45]]);
};
const pig: Piece = (pen, { pink, dough }) => {
  const skin = lerpColor(pink, dough, 0.35);
  for (const side of [-1, 1]) pen.blob(pink, [[side * 0.3, -0.42], [side * 0.72, -0.78], [side * 0.78, -0.3], [side * 0.56, -0.16]]);
  dome(pen, skin);
  pen.ball(pink, 0, 0.16, 0.34, 0.23);
  for (const side of [-1, 1]) pen.disc(deep(pen.look, pink, 0.5), side * 0.12, 0.16, 0.06, 0.1);
  face(pen, -0.12, 0.46);
};
const bear: Piece = (pen, { soy, gold, dough }) => {
  const fur = lerpColor(soy, gold, 0.4);
  for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.62, -0.42, 0.27);
    pen.disc(light(pen.look, fur, 0.5), side * 0.62, -0.4, 0.13);
  }
  dome(pen, fur);
  pen.ball(light(pen.look, dough, 0.2), 0, 0.2, 0.36, 0.27, 0, 0.03);
  pen.disc(pen.look.ink, 0, 0.09, 0.13, 0.085);
  pen.curve(pen.look.ink, 0.05, [[-0.12, 0.28], [0, 0.32], [0.12, 0.28]]);
  face(pen, -0.1, 0.42);
};
const rabbit: Piece = (pen, { dough, pink }) => {
  for (const side of [-1, 1]) pen.at(side * 0.3, -0.5, 1, (p) => {
    p.ball(dough, 0, -0.28, 0.2, 0.52);
    p.disc(pink, 0, -0.26, 0.09, 0.34);
  }, side * 0.3);
  dome(pen, dough);
  for (const side of [-1, 1]) pen.disc(pink, side * 0.52, 0.18, 0.17, 0.11);
  face(pen, 0.02, 0.32, true);
  pen.poly(pink, [[-0.09, 0.14], [0.09, 0.14], [0, 0.24]], 0);
};
const hedgehog: Piece = (pen, { soy, gold, dough }) => {
  const coat = lerpColor(soy, gold, 0.3);
  dome(pen, dough);
  const spikes: Dot[] = [];
  for (let i = 0; i <= 16; i++) spikes.push(polar(i % 2 ? 1.16 : 0.9, Math.PI * (1.02 + (i / 16) * 0.96), 0, 0.3));
  pen.poly(coat, [...spikes, [0.62, 0.1], [0.3, -0.12], [0, 0.0], [-0.3, -0.12], [-0.62, 0.1]]);
  pen.stroke(deep(pen.look, coat, 0.4), 0.06, (c) => {
    for (const [x, y] of [[-0.5, -0.2], [-0.2, -0.36], [0.12, -0.4], [0.44, -0.24], [0, -0.2]]) {
      c.moveTo(x - 0.06, y + 0.1);
      c.lineTo(x, y - 0.06);
      c.lineTo(x + 0.07, y + 0.1);
    }
  });
  pen.disc(pen.look.ink, 0, 0.26, 0.11, 0.08);
  face(pen, 0.14, 0.34);
};
const chick: Piece = (pen, { gold, red }) => {
  const down = light(pen.look, gold, 0.2);
  pen.blob(gold, [[-0.08, -0.4], [-0.24, -0.84], [0, -0.66], [0.14, -0.92], [0.18, -0.4]]);
  dome(pen, down);
  for (const side of [-1, 1]) pen.blob(gold, [[side * 0.7, 0.0], [side * 1.12, 0.2], [side * 0.98, 0.5], [side * 0.74, 0.4]]);
  pen.poly(red, [[-0.17, 0.08], [0, -0.03], [0.17, 0.08], [0, 0.24]], 0.04);
  face(pen, -0.04, 0.4);
};
const panda: Piece = (pen, { dough }) => {
  const dark = light(pen.look, pen.look.ink, 0.12);
  for (const side of [-1, 1]) pen.ball(dark, side * 0.62, -0.42, 0.26);
  dome(pen, dough);
  for (const side of [-1, 1]) {
    pen.disc(dark, side * 0.4, 0.02, 0.22, 0.27, side * 0.5);
    pen.disc(dough, side * 0.36, 0.0, 0.08);
  }
  pen.disc(dark, 0, 0.24, 0.12, 0.08);
};
const burstBun: Piece = (pen, { dough, red }) => {
  dome(pen, dough);
  pen.blob(red, [[-0.42, -0.2], [-0.16, -0.46], [0.02, -0.28], [0.3, -0.46], [0.4, -0.14], [0.14, 0.12], [-0.1, 0.0], [-0.3, 0.12]]);
  for (const [x, y] of [[-0.18, -0.2], [0.16, -0.2], [0.02, -0.04]]) pen.disc(deep(pen.look, red, 0.4), x, y, 0.09, 0.07);
  for (const side of [-1, 1]) pen.curve(deep(pen.look, dough, 0.25), 0.05, [[side * 0.52, -0.24], [side * 0.7, 0.04], [side * 0.7, 0.3]]);
};
const openDumpling: Piece = (pen, { gold, red, pink }) => {
  const skin = light(pen.look, gold, 0.35);
  pen.blob(skin, [[-0.72, -0.26], [-0.6, 0.3], [-0.66, 0.62], [0, 0.8], [0.66, 0.62], [0.6, 0.3], [0.72, -0.26], [0, -0.05]]);
  pen.stroke(deep(pen.look, skin, 0.3), 0.055, (c) => {
    for (const x of [-0.44, -0.16, 0.14, 0.42]) {
      c.moveTo(x * 1.2, 0.0);
      c.quadraticCurveTo(x, 0.3, x * 1.1, 0.64);
    }
  });
  const frill = Array.from({ length: 16 }, (_, i): Dot => [Math.cos((i * TAU) / 16) * (i % 2 ? 0.86 : 0.7), -0.24 + Math.sin((i * TAU) / 16) * (i % 2 ? 0.42 : 0.34)]);
  pen.blob(skin, frill);
  pen.ball(pink, 0, -0.27, 0.56, 0.28, 0, 0.03);
  for (const [x, y] of [[-0.14, -0.3], [0.1, -0.36], [0.06, -0.2], [0.26, -0.26], [-0.3, -0.2]]) pen.ball(red, x, y, 0.11, 0.1, 0, 0.03);
};
const crescent = (color: (kit: Kitchen) => string): Piece => (pen, kit) => {
  const skin = color(kit);
  pen.form(skin, (c) => {
    c.moveTo(-1.1, 0.5);
    c.bezierCurveTo(-0.9, -0.66, 0.9, -0.66, 1.1, 0.5);
    c.bezierCurveTo(0.6, 0.94, -0.6, 0.94, -1.1, 0.5);
    c.closePath();
  });
  const fold = deep(pen.look, skin, 0.3);
  pen.curve(fold, 0.05, [[-0.98, 0.42], [-0.5, -0.1], [0, -0.22], [0.5, -0.1], [0.98, 0.42]]);
  pen.stroke(fold, 0.05, (c) => {
    for (let i = 0; i < 6; i++) {
      const t = (i + 0.7) / 6.4;
      const x = -0.8 + t * 1.6;
      c.moveTo(x, -0.18 + (x * 1.05) ** 2 * 0.4);
      c.lineTo(x + 0.08, -0.38 + x * x * 0.55);
    }
  });
  pen.disc(withAlpha(pen.look.pale, 0.6), -0.36, 0.2, 0.22, 0.07, -0.25);
};
const leafParcel: Piece = (pen, { green, gold }) => {
  pen.blob(green, [[-0.92, 0.5], [-0.8, -0.2], [-0.1, -0.56], [0.7, -0.3], [0.94, 0.42], [0.1, 0.78]]);
  pen.poly(light(pen.look, green, 0.2), [[-0.1, -0.54], [0.68, -0.28], [0.9, 0.4], [0.06, 0.1]], 0);
  pen.stroke(deep(pen.look, green, 0.4), 0.045, (c) => {
    for (const x of [-0.6, -0.34, 0.34, 0.62]) {
      c.moveTo(x * 0.5, -0.3);
      c.lineTo(x, 0.52);
    }
  });
  pen.line(gold, 0.09, [-0.88, 0.16], [0, 0.32], [0.86, 0.1]);
  pen.line(gold, 0.09, [-0.06, -0.52], [0, 0.32], [0.08, 0.74]);
  for (const side of [-1, 1]) pen.ball(gold, side * 0.16, 0.24, 0.16, 0.08, side * 0.4, 0.03);
};
const riceRoll: Piece = (pen, { dough, pink, green, soy }) => {
  for (const y of [-0.24, 0.24]) {
    pen.box(dough, -1.02, y - 0.24, 2.04, 0.52, 0.22);
    for (const [i, x] of [-0.62, -0.16, 0.3].entries()) pen.disc(withAlpha(i % 2 ? green : pink, 0.75), x, y + 0.02, 0.2, 0.14);
    pen.disc(pink, 0.88, y + 0.02, 0.1, 0.15);
  }
  pen.stroke(soy, 0.09, (c) => {
    c.moveTo(-0.8, -0.4);
    c.quadraticCurveTo(-0.6, 0.1, -0.74, 0.46);
    c.moveTo(0.1, -0.42);
    c.quadraticCurveTo(0.0, 0, 0.12, 0.5);
  });
};
const eggTart: Piece = (pen, { gold, soy }) => {
  const crust = lerpColor(gold, soy, 0.4);
  pen.poly(crust, [[-0.92, -0.1], [-0.66, 0.6], [0, 0.78], [0.66, 0.6], [0.92, -0.1]]);
  pen.stroke(deep(pen.look, crust, 0.35), 0.05, (c) => {
    for (const x of [-0.6, -0.3, 0, 0.3, 0.6]) {
      c.moveTo(x * 1.2, 0.12);
      c.lineTo(x * 0.9, 0.62);
    }
  });
  pen.ball(crust, 0, -0.1, 0.94, 0.46);
  pen.ball(gold, 0, -0.1, 0.72, 0.33, 0, 0.03);
  pen.disc(light(pen.look, gold, 0.6), -0.24, -0.2, 0.2, 0.07, -0.2);
};
const turtle: Piece = (pen, { red, green }) => {
  for (const side of [-1, 1]) pen.ball(green, side * 0.74, 0.54, 0.26, 0.17, side * 0.4);
  dome(pen, red, 0.94);
  pen.stroke(light(pen.look, red, 0.45), 0.06, (c) => {
    c.moveTo(-0.34, -0.12);
    c.lineTo(0, -0.34);
    c.lineTo(0.34, -0.12);
    c.lineTo(0.24, 0.14);
    c.lineTo(-0.24, 0.14);
    c.closePath();
    for (const side of [-1, 1]) {
      c.moveTo(side * 0.34, -0.12);
      c.lineTo(side * 0.68, -0.14);
    }
  });
  pen.ball(green, 0, 0.5, 0.36, 0.29);
  face(pen, 0.46, 0.16);
};

const PIECES: readonly Piece[] = [
  soupDumpling,
  pig,
  crescent(({ dough }) => dough),
  bear,
  openDumpling,
  rabbit,
  burstBun,
  chick,
  crescent(({ green, dough }) => lerpColor(green, dough, 0.35)),
  panda,
  leafParcel,
  hedgehog,
  crescent(({ pink, dough }) => lerpColor(pink, dough, 0.45)),
  eggTart,
  turtle,
  riceRoll,
];

/** Where the pieces lie in the round, back to front, with their size */
const SETTINGS: readonly { size: number; at: readonly Dot[] }[] = [
  { size: 0.32, at: [[-0.36, -0.34], [0.36, -0.34], [-0.52, 0.3], [0, 0.02], [0.52, 0.3], [0, 0.62]] },
  { size: 0.36, at: [[0, -0.46], [-0.46, 0.1], [0.46, 0.1], [0, 0.54]] },
  { size: 0.42, at: [[-0.02, -0.4], [-0.42, 0.3], [0.42, 0.3]] },
  { size: 0.28, at: [[0, -0.6], [-0.52, -0.24], [0.52, -0.24], [0, 0.0], [-0.5, 0.36], [0.5, 0.36], [0, 0.62]] },
];

/** The open top of a basket whose upper hoop lies at y = -WALL */
function filling(pen: Pen, kit: Kitchen, own: readonly number[], count: number) {
  pen.form(kit.caneLight, (c) => ring(c, 1, -WALL));
  pen.form(kit.hollow, (c) => ring(c, 0.88, -WALL + 0.01), pen.rim * 0.7);
  pen.clip((c) => ring(c, 0.88, -WALL + 0.01), () => {
    pen.form(kit.cane, (c) => ring(c, 0.87, -WALL + 0.13), 0);
    pen.stroke(kit.caneDark, 0.025, (c) => {
      for (let i = -6; i <= 6; i++) {
        c.moveTo(i * 0.15, -1.1);
        c.lineTo(i * 0.15, 0.4);
        c.moveTo(-1, -WALL + 0.13 + i * 0.075);
        c.lineTo(1, -WALL + 0.13 + i * 0.075);
      }
    });
  });
  if (own[2] < 0.6) pen.form(own[2] < 0.35 ? pen.look.pale : light(pen.look, kit.green, 0.15), (c) => {
    const n = 14;
    for (let i = 0; i < n * 2; i++) {
      const [x, y] = polar(i % 2 ? 0.8 : 0.7, (i * Math.PI) / n);
      if (i === 0) c.moveTo(x, y * SQUASH - WALL + 0.12);
      else c.lineTo(x, y * SQUASH - WALL + 0.12);
    }
    c.closePath();
  }, pen.rim * 0.5);
  const { size, at } = pick(SETTINGS, own[1]);
  const kind = Math.floor(own[0] * PIECES.length);
  const mixed = own[3] < 0.35;
  at.forEach(([x, y], i) => {
    if (i >= count) return;
    pen.disc(withAlpha(pen.look.ink, 0.22), x + 0.03, y * SQUASH - WALL + 0.17, size * 1.05, size * 0.4);
    pen.at(x, y * SQUASH - WALL + 0.14 - size * 0.55, size, (p) => PIECES[(kind + (mixed ? i * 5 : 0)) % PIECES.length](p, kit, own), (own[4] - 0.5) * 0.16, false, 0.075);
  });
}

// ── Small things between the towers ─────────

const teapot: Piece = (pen, { gold }, own) => {
  const { look } = pen;
  const clay = pick(look.brights, own[0]);
  const mark = distinct(clay, [look.pale, gold, look.ink]);
  pen.disc(withAlpha(look.ink, 0.25), 0.15, 0.62, 1.15, 0.34);
  pen.stroke(deep(look, clay, 0.72), 0.26, (c) => c.ellipse(-0.98, -0.05, 0.36, 0.42, 0, 0.4 * Math.PI, 1.7 * Math.PI));
  pen.stroke(clay, 0.15, (c) => c.ellipse(-0.98, -0.05, 0.36, 0.42, 0, 0.4 * Math.PI, 1.7 * Math.PI));
  pen.limb(clay, [[0.6, 0.2], [1.05, 0.0], [1.24, -0.52]], [0.24, 0.15, 0.1]);
  pen.blob(clay, [[-0.9, 0.0], [-0.5, -0.62], [0.5, -0.62], [0.92, 0.0], [0.6, 0.62], [-0.6, 0.62]]);
  for (let i = 0; i < 6; i++) pen.disc(mark, ...polar(0.24, (i * TAU) / 6, 0, 0.06), 0.13, 0.13);
  pen.disc(gold, 0, 0.06, 0.11);
  pen.ball(clay, 0, -0.62, 0.52, 0.2);
  pen.ball(mark, 0, -0.86, 0.13);
};
const cup: Piece = (pen, { green }, own) => {
  const { look } = pen;
  const glaze = pick(look.brights, own[0]);
  pen.disc(withAlpha(look.ink, 0.25), 0.1, 0.5, 0.86, 0.3);
  pen.form(glaze, (c) => {
    c.moveTo(-0.8, -0.3);
    c.bezierCurveTo(-0.7, 0.5, -0.4, 0.6, 0, 0.6);
    c.bezierCurveTo(0.4, 0.6, 0.7, 0.5, 0.8, -0.3);
    c.closePath();
  });
  pen.curve(light(look, glaze, 0.5), 0.07, [[-0.56, 0.16], [0, 0.36], [0.56, 0.16]]);
  pen.ball(light(look, glaze, 0.5), 0, -0.3, 0.8, 0.36);
  pen.disc(lerpColor(green, look.pale, 0.35), 0, -0.27, 0.66, 0.27);
};
const sauce: Piece = (pen, { soy, red, green }, own) => {
  const { look } = pen;
  const glaze = pick(look.brights, own[0]);
  pen.disc(withAlpha(look.ink, 0.25), 0.1, 0.2, 1.02, 0.52);
  pen.ball(glaze, 0, 0.08, 1, 0.5);
  pen.ball(look.pale, 0, 0, 0.98, 0.48, 0, 0.03);
  const liquid = own[1] < 0.5 ? deep(look, soy, 0.35) : red;
  pen.disc(liquid, 0, 0.03, 0.72, 0.33);
  pen.arc(withAlpha(look.pale, 0.7), 0.06, -0.1, 0.02, 0.4, 3.4, 4.6);
  for (const [x, y] of [[0.14, 0.06], [-0.2, 0.12], [0.34, -0.06]]) pen.disc(green, x, y, 0.09, 0.05);
};
const chopsticks: Piece = (pen, _kit, own) => {
  const stick = pick(pen.look.brights, own[0]);
  for (const y of [-0.12, 0.14]) {
    pen.limb(stick, [[-1.3, y * 0.7], [1.3, y]], [0.05, 0.09]);
    pen.limb(distinct(stick, [pen.look.pale, pen.look.ink]), [[0.8, y * 0.96], [1.28, y]], [0.05, 0.06], 0);
  }
};
const SMALL: readonly Piece[] = [cup, sauce, teapot, cup, chopsticks, sauce, teapot];

// ── A trolley pushed through the town of towers, one unit tall ─────────

function trolley(pen: Pen, kit: Kitchen, own: readonly number[], load: (pen: Pen, at: number) => void) {
  const { look } = pen;
  const steel = lerpColor(look.ink, look.pale, 0.74);
  const apron = look.pale;
  const top = pick(look.brights, own[0]);
  pen.disc(withAlpha(look.ink, 0.25), 0.36, 0.05, 0.75, 0.13);
  const skin = pick(look.skins, own[1]);
  drawPerson(pen, { skin, hair: distinct(skin, [pick(look.hairs, own[2]), ...look.hairs], 50), top, low: distinct(top, [look.ink, pick(look.brights, own[3])]), trim: kit.gold, shoe: look.ink, skirt: own[4] < 0.5, style: Math.floor(own[5] * 6) }, {
    hip: [-0.24, -0.5], neck: [-0.17, -0.8], face: 1,
    legs: [[[-0.32, -0.27], [-0.44, -0.05]], [[-0.13, -0.28], [-0.14, -0.03]]],
    arms: [[[-0.04, -0.66], [0.1, -0.62]], [[-0.07, -0.64], [0.07, -0.58]]],
  }, {
    torso: (p) => p.form(apron, (c) => {
      c.moveTo(0.0, 0.05);
      c.lineTo(0.075, 0.05);
      c.lineTo(0.1, 0.42);
      c.lineTo(-0.02, 0.42);
      c.closePath();
    }),
    head: (p) => {
      p.box(apron, -0.075, -0.115, 0.15, 0.055, 0.02);
    },
  });
  for (const x of [0.2, 0.94]) {
    pen.ball(look.ink, x, -0.02, 0.055);
    pen.disc(steel, x, -0.02, 0.022);
  }
  for (const x of [0.16, 0.96]) pen.line(steel, 0.035, [x, -0.64], [x, -0.05]);
  for (const y of [-0.14, -0.42]) {
    pen.poly(lerpColor(steel, look.ink, 0.15), [[0.12, y], [1.0, y], [1.0, y + 0.05], [0.12, y + 0.05]]);
    pen.poly(steel, [[0.18, y - 0.12], [0.94, y - 0.12], [1.0, y], [0.12, y]]);
    load(pen, y);
  }
  pen.line(steel, 0.035, [0.16, -0.64], [0.07, -0.64], [0.07, -0.56]);
}

/** Soft puffs that rise and drift */
function steamUp(pen: Pen, color: string, own: readonly number[], strength: number, curls = true) {
  const { ctx } = pen;
  const drift = (own[0] - 0.5) * 0.7;
  const tall = 1.1 + strength * 1.3;
  for (let i = 0; i < 9; i++) {
    const t = (i + 0.5) / 9;
    const x = drift * t * t * 1.6 + Math.sin(t * 5 + own[1] * TAU) * 0.28 * (0.4 + t) + (own[(i % 5) + 2] - 0.5) * 0.5;
    const y = -t * tall;
    const r = 0.3 + t * 0.42;
    const cloud = ctx.createRadialGradient(x, y, 0, x, y, r);
    const alpha = (0.2 + 0.36 * strength) * (1 - t) ** 0.8;
    cloud.addColorStop(0, withAlpha(color, alpha));
    cloud.addColorStop(0.55, withAlpha(color, alpha * 0.55));
    cloud.addColorStop(1, withAlpha(color, 0));
    ctx.fillStyle = cloud;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  if (!curls) return;
  // Curls that hold the shape together at a distance
  for (const [k, side] of [-0.8, 0.7].entries()) {
    const start = side * 0.4;
    const high = tall * (0.55 + own[k + 3] * 0.4);
    pen.stroke(withAlpha(color, 0.2 + 0.34 * strength), 0.075, (c) => {
      c.moveTo(start, -0.12);
      c.bezierCurveTo(start - 0.28, -high * 0.35, start + 0.34, -high * 0.5, start + drift * 0.3, -high * 0.8);
      c.bezierCurveTo(start + drift * 0.3 - 0.16, -high, start + drift * 0.3 + 0.18, -high * 1.08, start + drift * 0.3 + 0.16, -high * 0.9);
    });
  }
}

// scheme-mode: semantic — bg and a cool hue make the floor, a golden hue the cane, brights dye the strips
export const steamerBasketTowers: PatternGenerator = {
  name: 'steamer-basket-towers',
  displayName: 'Steamer Basket Towers',
  description:
    'Leaning towers of bamboo steamers with woven lids, open to show dumplings, custard tarts and buns shaped like pigs, bears and hedgehogs. Steam, teapots, sauce dishes and trolleys fill the gaps. Dim sum, bao, basketry.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const basketSize = getParam(options, paramDefs, 'basketSize');
    const weave = getParam(options, paramDefs, 'weave');
    const steaming = getParam(options, paramDefs, 'steaming');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const cane = single ? lerpColor(ink, pale, night ? 0.6 : 0.62) : lerpColor(near(look, 44, night ? 0.8 : 0.72), near(look, 28, 0.6), 0.22);
    const kit: Kitchen = {
      cane,
      caneLight: light(look, cane, 0.5),
      caneDark: deep(look, cane, 0.5),
      hollow: deep(look, cane, 0.62),
      dough: lerpColor(pale, cane, 0.08),
      green: near(look, 120, 0.46),
      red: near(look, 6, 0.44),
      gold: near(look, 46, night ? 0.84 : 0.72),
      pink: near(look, 350, 0.68),
      soy: near(look, 22, 0.32),
      steam: lerpColor(pale, bg, night ? 0.06 : 0),
      strips: Math.round(mix(17, 7, (weave - 0.3) / 0.7)),
    };
    const accents = [...brights, kit.caneLight];

    // Baskets shrink more slowly than the control grows and stop at a few pixels.
    const over = getOversampleScale(options);
    const short = Math.min(width, height) / over;
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.56 : granularity), Math.min(short, 74));
    const cool = single ? lerpColor(ink, pale, night ? 0.2 : 0.02) : near(look, 185, night ? 0.3 : 0.45);
    const floor = night ? lerpColor(bg, cool, 0.4) : lerpColor(cool, bg, 0.3);
    ctx.fillStyle = floor;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.004);

    // Floor tiles lie at the same slant as the baskets
    const tile = 0.2;
    pen.form(night ? light(look, floor, 0.07) : deep(look, floor, 0.09), (c) => {
      const reach = Math.ceil((w + h / SQUASH) / tile) + 1;
      for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) {
        if ((i + j) % 2) continue;
        const [x, y] = [((i - j) * tile) / 2, ((i + j) * tile * SQUASH) / 2];
        if (Math.abs(x) > w + tile || Math.abs(y) > h + tile) continue;
        c.moveTo(x, y - (tile * SQUASH) / 2);
        c.lineTo(x + tile / 2, y);
        c.lineTo(x, y + (tile * SQUASH) / 2);
        c.lineTo(x - tile / 2, y);
        c.closePath();
      }
    }, 0);

    // ── Towers stand on the floor plane, which is laid out as seen from above
    const size = basketSize;
    /** How far steam rises above the top basket, in radii */
    const plume = 1.85 + steaming * 1.3;
    const tallest = 0.17 * size * (4 * WALL + plume);
    const field = { width: width + 0.6 * unit, height: (height + 2 * tallest * unit) / SQUASH };
    const items = tossLayout(rand, {
      ...field,
      granularity: Math.min(field.width, field.height) / unit,
      gap: 0.012,
      tiers: [
        { radius: 0.165 * size, jitter: 0.06, fill: 0.68 },
        { radius: 0.105 * size, jitter: 0.12, fill: 0.72 },
        { radius: 0.046, jitter: 0.12 },
      ],
    }).map((item) => ({ ...item, x: (item.x - field.width / 2) / unit, y: ((item.y - field.height / 2) / unit) * SQUASH, r: item.r / unit }));
    items.sort((a, b) => a.y - b.y);

    for (const { x, y, r, tier, rand: random } of items) {
      const own = rolls(random, 12);
      const big = tier === 0;
      if (x < -w - r * 3 || x > w + r * 3 || y < -h - r || y > h + tallest) continue;
      if (tier === 2) {
        if (y > h + r * 2 || unit * r < 3) continue;
        pen.at(x, y, r * 0.8, (p) => pick(SMALL, own[0])(p, kit, own.slice(1)), (own[9] - 0.5) * 0.3, own[8] < 0.5, 0.07);
        continue;
      }
      if (tier === 1 && own[11] < 0.27) {
        const tall = 0.2;
        if (y - tall > h) continue;
        pen.at(x - 0.05, y, tall, (p) => trolley(p, kit, own, (q, at) => {
          for (const [k, dx] of [0.36, 0.76].entries()) q.at(dx, at - 0.03, 0.19, (b) => {
            basketWall(b, kit, pick(accents, own[6 + k]));
            if (at < -0.3) filling(b, kit, [own[k + 7], 0.3, 0.2, 0.9, 0.5], 4);
            else wovenLid(b, kit, pick(accents, own[8 - k]), own.slice(k));
          }, 0, false, 0.08);
        }), 0, own[10] < 0.5, 0.012);
        continue;
      }
      // A tower: baskets get a little narrower, slide and tilt as it grows
      const radius = r * 0.94;
      const floors = big ? 2 + Math.floor(own[0] * 4) : 1 + Math.floor(own[0] * 5);
      if (y - ((floors - 1) * WALL + plume) * radius > h) continue;
      const lean = (own[1] - 0.5) * 0.3;
      const open = own[2] < 0.6;
      pen.disc(withAlpha(ink, night ? 0.4 : 0.26), x + radius * 0.2, y + radius * 0.1, radius * 1.16, radius * 0.6);
      const top = { x, y, turn: 0 };
      for (let k = 0; k < floors; k++) {
        const more = rolls(random, 6);
        const step = (more[0] - 0.5) * 0.16 + lean * (k ? 1 : 0);
        top.x += step * radius * 0.8;
        if (k) top.y -= WALL * radius;
        top.turn = k ? (more[1] - 0.5) * 0.08 + lean * 0.22 : 0;
        pen.at(top.x, top.y, radius, (p) => {
          basketWall(p, kit, pick(accents, more[2]));
          if (k === floors - 1 && open) filling(p, kit, [own[3], own[4], own[5], own[6], own[7]], own[8] < 0.8 ? 9 : 4);
        }, top.turn, false, 0.03);
      }
      const lidOf = pick(accents, own[9]);
      const lidRolls = rolls(random, 5);
      if (!open) pen.at(top.x, top.y - WALL * radius, radius * 1.03, (p) => wovenLid(p, kit, lidOf, lidRolls), top.turn + (own[10] - 0.5) * 0.1, false, 0.03);
      else {
        // The lid leans on the foot of its tower
        if (own[10] < 0.55) pen.at(x + (own[9] < 0.5 ? -1 : 1) * radius * 0.92, y + radius * 0.12, radius * 0.86, (p) => wovenLid(p, kit, lidOf, lidRolls), (own[9] < 0.5 ? -1 : 1) * -0.5, false, 0.03);
        const vapour = rolls(random, 8);
        pen.at(top.x, top.y - WALL * radius, radius, (p) => steamUp(p, kit.steam, vapour, steaming));
      }
      if (!open && own[10] > 0.6) {
        const vapour = rolls(random, 8);
        pen.at(top.x + radius * 0.5, top.y - WALL * radius * 0.8, radius * 0.6, (p) => steamUp(p, kit.steam, vapour, steaming * 0.7));
      }
    }
    // Loose wisps, drawn over everything
    const wisps = 0.62;
    for (let row = Math.floor(-h / wisps) - 1; row <= h / wisps + 2; row++) for (let col = Math.floor(-w / wisps) - 1; col <= w / wisps + 1; col++) {
      const own = rolls(place(row, col), 10);
      if (own[8] < 0.55) pen.at((col + own[8]) * wisps, (row + own[9]) * wisps, 0.17, (p) => steamUp(p, kit.steam, own, steaming * 0.6, false));
    }
    ctx.restore();
  },
};
