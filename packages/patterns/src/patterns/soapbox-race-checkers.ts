import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cartSize', label: 'Cart Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'checks', label: 'Checks (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Checks on anything that bends ─────────

type Sheet = (u: number, v: number) => Dot;

/** A sheet of squares: `at` bends it, so that no two squares need to be alike */
function checker(pen: Pen, at: Sheet, cols: number, rows: number, dark: string, plain: string, rim?: number) {
  pen.form(plain, (c) => {
    for (let i = 0; i <= cols; i++) c.lineTo(...at(i / cols, 0));
    for (let j = 1; j <= rows; j++) c.lineTo(...at(1, j / rows));
    for (let i = cols - 1; i >= 0; i--) c.lineTo(...at(i / cols, 1));
    for (let j = rows - 1; j > 0; j--) c.lineTo(...at(0, j / rows));
    c.closePath();
  }, rim);
  pen.form(dark, (c) => {
    for (let i = 0; i < cols; i++) for (let j = i % 2; j < rows; j += 2) {
      c.moveTo(...at(i / cols, j / rows));
      c.lineTo(...at((i + 1) / cols, j / rows));
      c.lineTo(...at((i + 1) / cols, (j + 1) / rows));
      c.lineTo(...at(i / cols, (j + 1) / rows));
      c.closePath();
    }
  }, 0);
}

/** A waving flag one unit long, its pole at x = 0 */
function flag(pen: Pen, dark: string, plain: string, sway: number, pole = 1.5) {
  const { look } = pen;
  const wave: Sheet = (u, v) => [u * 1.02 - Math.sin(v * 2.2 + sway) * 0.05 * u, v * 0.68 + Math.sin(u * 5.4 + sway + v * 0.5) * 0.11 * (0.25 + u) - u * 0.08];
  pen.line(look.ink, 0.1, [0, -0.06], [0, pole]);
  pen.line(light(look, near(look, 46, 0.7), 0.3), 0.05, [0, -0.06], [0, pole]);
  checker(pen, wave, 6, 4, dark, plain, 0.05);
  // Folds: the side that turns away from the light
  for (const [from, to] of [[0.16, 0.42], [0.76, 1]]) pen.form(withAlpha(look.ink, 0.2), (c) => {
    for (let i = 0; i <= 4; i++) c.lineTo(...wave(mix(from, to, i / 4), 0));
    for (let i = 4; i >= 0; i--) c.lineTo(...wave(mix(from, to, i / 4), 1));
    c.closePath();
  }, 0);
}

// ── Carts, one unit long, wheels on y = 0, they drive to the right ─────────

interface Paint {
  main: string;
  trim: string;
}
interface Cart {
  /** Where the driver sits */
  seat: Dot;
  /** Paint that belongs to the thing, as a hue and a brightness */
  own?: readonly [number, number];
  behind?: (pen: Pen, paint: Paint) => void;
  front: (pen: Pen, paint: Paint) => void;
}

const puff = (pen: Pen, x: number, y: number, r: number, alpha = 0.85) => {
  for (const [dx, dy, s] of [[-0.9, 0.2, 0.62], [0.8, 0.25, 0.55], [0, -0.2, 1], [-0.4, 0.45, 0.6], [0.4, 0.5, 0.6]]) pen.disc(withAlpha(pen.look.pale, alpha), x + dx * r, y + dy * r, r * s);
};
const star = (pen: Pen, color: string, x: number, y: number, r: number, rim = 0) => pen.poly(color, Array.from({ length: 10 }, (_, k): Dot => polar(k % 2 ? r * 0.44 : r, k * 0.6283 - 1.571, x, y)), rim);

const CARTS: readonly Cart[] = [
  // Bathtub with a shower
  {
    seat: [-0.06, -0.31],
    behind(pen, { trim }) {
      const { look } = pen;
      pen.curve(look.ink, 0.062, [[-0.38, -0.36], [-0.39, -0.78], [-0.28, -0.9], [-0.18, -0.84]]);
      pen.curve(light(look, trim, 0.4), 0.034, [[-0.38, -0.36], [-0.39, -0.78], [-0.28, -0.9], [-0.18, -0.84]]);
      pen.blob(trim, [[-0.27, -0.8], [-0.18, -0.87], [-0.09, -0.8], [-0.18, -0.78]]);
      for (const [x, y] of [[-0.3, -0.5], [0.16, -0.46], [0.28, -0.44], [-0.2, -0.47]]) pen.ball(look.pale, x, y, 0.08, 0.075, 0, 0.018);
    },
    front(pen, { main, trim }) {
      const { look } = pen;
      const tub = light(look, main, 0.82);
      const shape = (c: Ctx) => {
        c.moveTo(-0.47, -0.42);
        c.bezierCurveTo(-0.44, -0.12, -0.32, -0.08, -0.1, -0.08);
        c.lineTo(0.16, -0.08);
        c.bezierCurveTo(0.36, -0.08, 0.42, -0.16, 0.44, -0.4);
        c.closePath();
      };
      pen.form(tub, shape);
      pen.clip(shape, () => {
        pen.flat(main, -0.6, -0.27, 1.2, 0.09);
        pen.flat(withAlpha(look.ink, 0.12), -0.6, -0.15, 1.2, 0.1);
      });
      pen.limb(look.pale, [[-0.53, -0.47], [-0.4, -0.42], [0.46, -0.41]], [0.026, 0.032, 0.03]);
      pen.curve(trim, 0.055, [[0.42, -0.42], [0.42, -0.56], [0.32, -0.57], [0.3, -0.5]]);
      for (const [x, y, r] of [[0.02, -0.45, 0.07], [0.13, -0.42, 0.06], [-0.22, -0.43, 0.06], [-0.3, -0.36, 0.045], [0.2, -0.34, 0.04]]) {
        pen.ball(look.pale, x, y, r, r, 0, 0.018);
        pen.disc(withAlpha(near(look, 205, 0.6), 0.4), x + r * 0.25, y + r * 0.25, r * 0.5);
      }
    },
  },
  // Banana
  {
    seat: [-0.04, -0.27],
    own: [48, 0.8],
    front(pen, { main }) {
      const { look } = pen;
      pen.limb(main, [[-0.54, -0.5], [-0.36, -0.27], [0.0, -0.17], [0.34, -0.27], [0.53, -0.54]], [0.028, 0.09, 0.115, 0.095, 0.035]);
      pen.limb(near(look, 24, 0.34), [[0.53, -0.54], [0.555, -0.63]], [0.035, 0.03]);
      pen.ball(near(look, 24, 0.34), -0.55, -0.52, 0.028);
      pen.curve(deep(look, main, 0.28), 0.022, [[-0.44, -0.33], [-0.1, -0.12], [0.3, -0.19], [0.46, -0.4]]);
      const peel = light(look, main, 0.45);
      pen.blob(peel, [[-0.24, -0.34], [-0.13, -0.27], [-0.17, -0.1], [-0.27, -0.03], [-0.29, -0.18]]);
      pen.blob(peel, [[0.1, -0.31], [0.2, -0.33], [0.27, -0.18], [0.24, -0.02], [0.13, -0.14]]);
      pen.blob(main, [[-0.1, -0.27], [0.06, -0.28], [0.08, -0.12], [0.0, 0.0], [-0.09, -0.12]]);
    },
  },
  // Piano with its lid open
  {
    seat: [-0.16, -0.36],
    behind(pen, { main, trim }) {
      const { look } = pen;
      pen.poly(deep(look, main, 0.25), [[-0.46, -0.44], [0.42, -0.44], [0.3, -0.92], [-0.02, -0.98], [-0.36, -0.8]]);
      pen.line(trim, 0.024, [0.34, -0.46], [0.2, -0.8]);
    },
    front(pen, { main, trim }) {
      const { look, pixel } = pen;
      pen.box(main, -0.5, -0.5, 1, 0.38, [0.03, 0.14, 0.03, 0.03]);
      pen.box(look.pale, -0.44, -0.41, 0.84, 0.15, 0.01, 0.018);
      pen.stroke(withAlpha(look.ink, 0.55), 0.01, (c) => {
        for (let i = 1; i < 14; i++) {
          c.moveTo(-0.44 + i * 0.06, -0.41);
          c.lineTo(-0.44 + i * 0.06, -0.26);
        }
      });
      for (let i = 1; i < 14; i++) if (i % 7 !== 3 && i % 7 !== 0) pen.flat(look.ink, -0.44 + i * 0.06 - 0.019, -0.41, 0.038, 0.088, 0.005);
      pen.flat(trim, -0.46, -0.21, 0.92, 0.03);
      if (pixel > 40) for (const x of [0.34, 0.42]) {
        pen.box(look.pale, x - 0.016, -0.62, 0.032, 0.12, 0.006, 0.014);
        pen.blob(near(look, 40, 0.76), [[x, -0.71], [x + 0.022, -0.65], [x, -0.62], [x - 0.022, -0.65]], 0.012);
      }
    },
  },
  // Shoe
  {
    seat: [-0.27, -0.42],
    behind(pen, { main }) {
      pen.ball(deep(pen.look, main, 0.5), -0.26, -0.53, 0.18, 0.05);
    },
    front(pen, { main, trim }) {
      const { look } = pen;
      const shape = (c: Ctx) => {
        c.moveTo(-0.45, -0.16);
        c.quadraticCurveTo(-0.5, -0.34, -0.45, -0.55);
        c.quadraticCurveTo(-0.28, -0.47, -0.09, -0.55);
        c.quadraticCurveTo(0.02, -0.38, 0.24, -0.33);
        c.quadraticCurveTo(0.5, -0.3, 0.5, -0.16);
        c.closePath();
      };
      pen.form(main, shape);
      pen.clip(shape, () => {
        pen.disc(look.pale, 0.46, -0.14, 0.2, 0.19);
        pen.flat(deep(look, main, 0.25), -0.52, -0.6, 0.13, 0.5);
      });
      pen.blob(look.pale, [[-0.24, -0.24], [-0.33, -0.33], [-0.3, -0.4], [-0.24, -0.365], [-0.18, -0.4], [-0.15, -0.33]], 0);
      for (const [x, y] of [[-0.05, -0.45], [0.05, -0.38], [0.16, -0.335]]) {
        pen.line(look.ink, 0.048, [x - 0.05, y + 0.09], [x + 0.05, y - 0.02]);
        pen.line(look.pale, 0.028, [x - 0.05, y + 0.09], [x + 0.05, y - 0.02]);
      }
      pen.curve(look.pale, 0.026, [[-0.07, -0.5], [0.02, -0.62], [0.1, -0.56], [-0.02, -0.49], [0.08, -0.42]]);
      pen.box(look.pale, -0.5, -0.2, 1.03, 0.11, 0.05);
      pen.line(trim, 0.026, [-0.46, -0.145], [0.48, -0.145]);
    },
  },
  // Rubber duck
  {
    seat: [-0.12, -0.32],
    own: [48, 0.82],
    front(pen, { main }) {
      const { look } = pen;
      pen.blob(main, [[-0.54, -0.5], [-0.44, -0.2], [-0.16, -0.09], [0.22, -0.1], [0.43, -0.26], [0.36, -0.46], [0.12, -0.38], [-0.24, -0.36]]);
      pen.ball(main, 0.33, -0.62, 0.18, 0.175);
      pen.blob(near(look, 18, 0.58), [[0.46, -0.66], [0.62, -0.64], [0.61, -0.57], [0.47, -0.54]]);
      pen.disc(look.pale, 0.37, -0.67, 0.045);
      pen.disc(look.ink, 0.38, -0.67, 0.027);
      pen.disc(withAlpha(near(look, 8, 0.6), 0.6), 0.32, -0.56, 0.035, 0.025);
      pen.blob(deep(look, main, 0.14), [[-0.36, -0.32], [-0.1, -0.33], [0.06, -0.24], [-0.1, -0.16], [-0.3, -0.18]]);
    },
  },
  // Teapot
  {
    seat: [-0.06, -0.41],
    behind(pen) {
      puff(pen, 0.42, -0.74, 0.06);
      puff(pen, 0.26, -0.84, 0.045, 0.6);
    },
    front(pen, { main, trim }) {
      const { look } = pen;
      pen.limb(main, [[-0.3, -0.47], [-0.5, -0.47], [-0.53, -0.27], [-0.33, -0.2]], [0.028, 0.03, 0.03, 0.028]);
      pen.limb(main, [[0.26, -0.22], [0.42, -0.34], [0.49, -0.58]], [0.075, 0.055, 0.03]);
      pen.ball(main, -0.04, -0.31, 0.36, 0.215);
      pen.limb(trim, [[-0.23, -0.5], [-0.06, -0.485], [0.11, -0.5]], [0.028, 0.03, 0.028]);
      for (const [x, y, r] of [[-0.22, -0.32, 0.055], [-0.02, -0.27, 0.07], [0.18, -0.33, 0.055]]) {
        for (let k = 0; k < 5; k++) pen.disc(look.pale, ...polar(r * 0.8, k * 1.257, x, y), r * 0.52);
        pen.disc(trim, x, y, r * 0.45);
      }
    },
  },
  // Bed with a patchwork quilt
  {
    seat: [-0.17, -0.31],
    behind(pen, { trim }) {
      const { look } = pen;
      pen.box(near(look, 28, 0.44), -0.51, -0.68, 0.07, 0.56, 0.02);
      pen.ball(trim, -0.475, -0.71, 0.045);
      pen.box(look.pale, -0.44, -0.55, 0.16, 0.24, 0.07);
    },
    front(pen, { main, trim }) {
      const { look } = pen;
      const wood = near(look, 28, 0.44);
      pen.box(look.pale, -0.46, -0.33, 0.9, 0.13, 0.03);
      pen.box(wood, -0.5, -0.22, 0.98, 0.1, 0.02);
      const tones = [main, look.pale, trim, light(look, main, 0.5)];
      const quilt: Sheet = (u, v) => [mix(-0.12, 0.44, u), mix(-0.42 + Math.sin(u * 3) * 0.02, -0.15 + Math.sin(u * 12.5) * 0.012, v)];
      pen.form(main, (c) => {
        for (let i = 0; i <= 8; i++) c.lineTo(...quilt(i / 8, 0));
        for (let i = 8; i >= 0; i--) c.lineTo(...quilt(i / 8, 1));
        c.closePath();
      });
      for (let i = 0; i < 5; i++) for (let j = 0; j < 2; j++) pen.facet(tones[(i * 3 + j * 2 + (i >> 1)) % 4], quilt(i / 5, j / 2), quilt((i + 1) / 5, j / 2), quilt((i + 1) / 5, (j + 1) / 2), quilt(i / 5, (j + 1) / 2));
      pen.box(wood, 0.43, -0.5, 0.07, 0.38, 0.02);
      pen.ball(trim, 0.465, -0.53, 0.045);
    },
  },
  // Cheese
  {
    seat: [-0.24, -0.38],
    own: [46, 0.78],
    front(pen, { main }) {
      const { look } = pen;
      pen.poly(light(look, main, 0.45), [[-0.5, -0.5], [-0.38, -0.55], [0.54, -0.24], [0.54, -0.19]]);
      pen.poly(main, [[-0.5, -0.5], [0.54, -0.19], [0.54, -0.1], [-0.5, -0.1]]);
      for (const [x, y, r] of [[-0.36, -0.36, 0.055], [-0.16, -0.21, 0.07], [0.02, -0.29, 0.04], [0.14, -0.19, 0.045], [-0.38, -0.17, 0.04], [0.36, -0.17, 0.035]]) {
        pen.disc(deep(look, main, 0.32), x, y, r, r * 0.86);
        pen.disc(deep(look, main, 0.16), x + r * 0.16, y + r * 0.2, r * 0.74, r * 0.62);
      }
    },
  },
  // Rocket with paper flames
  {
    seat: [-0.08, -0.34],
    behind(pen) {
      const { look } = pen;
      const [red, gold] = [near(look, 6, 0.54), near(look, 46, 0.78)];
      for (const [i, y] of [-0.36, -0.28, -0.2].entries()) pen.limb(i % 2 ? gold : red, [[-0.4, y], [-0.56, y + (i - 1) * 0.03 - 0.02], [-0.76 + i * 0.03, y + (i - 1) * 0.07]], [0.05, 0.04, 0.008]);
    },
    front(pen, { main, trim }) {
      const { look } = pen;
      pen.poly(trim, [[-0.4, -0.36], [-0.56, -0.66], [-0.44, -0.66], [-0.18, -0.42]]);
      const shape = (c: Ctx) => traceSmooth(c, [[-0.44, -0.16], [-0.45, -0.4], [-0.1, -0.45], [0.26, -0.42], [0.58, -0.28], [0.26, -0.13], [-0.1, -0.1]]);
      pen.form(main, shape);
      pen.clip(shape, () => {
        pen.flat(trim, 0.3, -0.6, 0.4, 0.6);
        pen.flat(look.pale, 0.27, -0.6, 0.035, 0.6);
        pen.flat(withAlpha(look.ink, 0.15), -0.6, -0.18, 1.3, 0.1);
      });
      for (const x of [-0.26, -0.02]) {
        pen.ball(look.pale, x, -0.28, 0.07);
        pen.disc(near(look, 205, 0.6), x, -0.28, 0.046);
      }
      star(pen, look.pale, 0.17, -0.29, 0.06);
    },
  },
  // Hot dog
  {
    seat: [-0.06, -0.33],
    behind(pen) {
      const { look } = pen;
      const bun = toned(look, near(look, 30, 0.64), 0.66);
      pen.limb(bun, [[-0.42, -0.4], [0, -0.43], [0.42, -0.4]], [0.1, 0.12, 0.1]);
    },
    front(pen) {
      const { look } = pen;
      const bun = light(look, near(look, 34, 0.68), 0.12);
      pen.limb(near(look, 8, 0.46), [[-0.52, -0.39], [-0.2, -0.36], [0.2, -0.36], [0.52, -0.39]], [0.07, 0.09, 0.09, 0.07]);
      pen.curve(near(look, 50, 0.84), 0.042, Array.from({ length: 11 }, (_, i): Dot => [-0.46 + i * 0.092, -0.4 + (i % 2 ? 0.035 : -0.035)]));
      pen.limb(bun, [[-0.42, -0.22], [0, -0.19], [0.42, -0.22]], [0.095, 0.115, 0.095]);
      pen.curve(light(look, bun, 0.5), 0.028, [[-0.36, -0.26], [0, -0.24], [0.2, -0.25]]);
      for (const x of [-0.5, -0.32, 0.36, 0.5]) pen.blob(near(look, 110, 0.58), [[x - 0.05, -0.3], [x, -0.36], [x + 0.05, -0.3], [x, -0.26]], 0.015);
    },
  },
  // Dragon
  {
    seat: [-0.12, -0.31],
    own: [130, 0.5],
    behind(pen, { trim }) {
      puff(pen, 0.74, -0.66, 0.05, 0.75);
      for (const [x, y, t] of [[-0.48, -0.38, -0.6], [-0.36, -0.33, -0.3], [0.14, -0.4, 0.2], [0.25, -0.52, 0.3], [0.28, -0.68, 0.1]]) pen.at(x, y, 1, (p) => p.facet(trim, [-0.06, 0.04], [0, -0.12], [0.07, 0.04]), t);
    },
    front(pen, { main, trim }) {
      const { look } = pen;
      pen.limb(main, [[-0.66, -0.62], [-0.5, -0.32], [-0.14, -0.21], [0.22, -0.26], [0.36, -0.54]], [0.012, 0.06, 0.125, 0.12, 0.08]);
      pen.poly(trim, [[-0.74, -0.6], [-0.66, -0.74], [-0.58, -0.62], [-0.66, -0.58]]);
      pen.curve(light(look, main, 0.6), 0.06, [[-0.26, -0.13], [0.1, -0.15], [0.3, -0.26]]);
      pen.blob(main, [[0.26, -0.56], [0.3, -0.74], [0.44, -0.78], [0.54, -0.68], [0.68, -0.66], [0.7, -0.55], [0.52, -0.5], [0.36, -0.48]]);
      pen.curve(look.ink, 0.02, [[0.69, -0.58], [0.56, -0.56], [0.46, -0.6]]);
      for (const x of [0.55, 0.62]) pen.facet(look.pale, [x - 0.02, -0.565], [x, -0.52], [x + 0.022, -0.568]);
      pen.ball(look.pale, 0.42, -0.7, 0.05, 0.055, 0, 0.018);
      pen.disc(look.ink, 0.435, -0.695, 0.026);
      pen.disc(look.ink, 0.655, -0.62, 0.014);
      for (const x of [-0.3, -0.1, 0.1]) pen.disc(withAlpha(look.pale, 0.4), x, -0.26, 0.035);
    },
  },
  // Barrel
  {
    seat: [-0.06, -0.36],
    own: [28, 0.5],
    front(pen, { main, trim }) {
      const { look } = pen;
      const shape = (c: Ctx) => {
        c.moveTo(-0.46, -0.41);
        c.quadraticCurveTo(0, -0.56, 0.46, -0.41);
        c.quadraticCurveTo(0.52, -0.26, 0.46, -0.13);
        c.quadraticCurveTo(0, -0.02, -0.46, -0.13);
        c.quadraticCurveTo(-0.52, -0.26, -0.46, -0.41);
      };
      pen.form(main, shape);
      pen.clip(shape, () => {
        pen.stroke(deep(look, main, 0.4), 0.014, (c) => {
          for (const y of [-0.42, -0.33, -0.22, -0.12]) {
            c.moveTo(-0.5, -0.27 + (y + 0.27) * 0.8);
            c.quadraticCurveTo(0, -0.27 + (y + 0.27) * 1.35, 0.5, -0.27 + (y + 0.27) * 0.8);
          }
        });
        for (const x of [-0.37, -0.2, 0.2, 0.37]) pen.curve(x < 0 ? trim : light(look, trim, 0.2), 0.055, [[x, -0.6], [x * 1.12, -0.27], [x, 0.05]]);
      });
      pen.limb(light(look, main, 0.3), [[-0.17, -0.49], [0.05, -0.49]], [0.028, 0.028]);
      pen.line(look.ink, 0.07, [0.48, -0.24], [0.58, -0.24]);
      pen.line(near(look, 46, 0.76), 0.042, [0.48, -0.24], [0.58, -0.24]);
      pen.line(near(look, 46, 0.76), 0.042, [0.55, -0.32], [0.55, -0.16]);
    },
  },
  // Armchair with a lamp
  {
    seat: [-0.12, -0.33],
    behind(pen, { main }) {
      pen.box(main, -0.46, -0.72, 0.22, 0.56, [0.1, 0.09, 0.02, 0.02]);
      for (const y of [-0.6, -0.48]) pen.disc(deep(pen.look, main, 0.45), -0.28, y, 0.016);
    },
    front(pen, { main, trim }) {
      const { look } = pen;
      pen.box(near(look, 28, 0.42), -0.5, -0.16, 1.02, 0.06, 0.02);
      pen.box(light(look, main, 0.3), -0.3, -0.36, 0.48, 0.12, 0.05);
      pen.box(main, -0.44, -0.3, 0.62, 0.15, 0.03);
      pen.box(main, -0.36, -0.43, 0.52, 0.11, 0.055);
      pen.ball(light(look, main, 0.35), 0.13, -0.375, 0.05);
      pen.line(look.ink, 0.05, [0.4, -0.16], [0.4, -0.66]);
      pen.line(near(look, 46, 0.7), 0.026, [0.4, -0.16], [0.4, -0.66]);
      pen.form(withAlpha(near(look, 50, 0.88), 0.4), (c) => {
        c.moveTo(0.3, -0.62);
        c.lineTo(0.5, -0.62);
        c.lineTo(0.62, -0.2);
        c.lineTo(0.18, -0.2);
        c.closePath();
      }, 0);
      pen.poly(trim, [[0.33, -0.86], [0.47, -0.86], [0.56, -0.64], [0.24, -0.64]]);
      pen.line(look.pale, 0.022, [0.26, -0.67], [0.54, -0.67]);
    },
  },
  // Birthday cake
  {
    seat: [-0.02, -0.41],
    behind(pen, { trim }) {
      const { look } = pen;
      for (const x of [-0.36, -0.24, 0.24, 0.36]) {
        pen.box(x < 0 ? trim : look.pale, x - 0.018, -0.66, 0.036, 0.2, 0.006, 0.016);
        pen.blob(near(look, 40, 0.78), [[x, -0.78], [x + 0.028, -0.7], [x, -0.665], [x - 0.028, -0.7]], 0.014);
      }
    },
    front(pen, { main, trim }) {
      const { look } = pen;
      const sponge = near(look, 34, 0.66);
      pen.box(sponge, -0.47, -0.38, 0.94, 0.28, 0.03);
      pen.flat(trim, -0.47, -0.24, 0.94, 0.045);
      pen.form(main, (c) => {
        c.moveTo(-0.49, -0.48);
        c.lineTo(0.49, -0.48);
        c.lineTo(0.49, -0.33);
        for (let i = 0; i < 7; i++) {
          const x = 0.49 - i * 0.14;
          c.quadraticCurveTo(x - 0.035, -0.25 - (i % 3) * 0.035, x - 0.07, -0.32);
          c.quadraticCurveTo(x - 0.105, -0.36, x - 0.14, -0.33);
        }
        c.closePath();
      });
      for (let i = 0; i < 6; i++) {
        pen.ball(look.pale, -0.42 + i * 0.168, -0.48, 0.055, 0.045, 0, 0.018);
        if (i % 2 === 0) pen.disc(near(look, 2, 0.5), -0.42 + i * 0.168, -0.53, 0.032);
      }
      for (let i = 0; i < 9; i++) pen.disc([look.pale, trim][i % 2], -0.41 + i * 0.1, -0.41 + (i % 3) * 0.025, 0.013);
    },
  },
  // Snail
  {
    seat: [0.14, -0.29],
    behind(pen, { main, trim }) {
      const { look } = pen;
      pen.ball(main, -0.18, -0.42, 0.29, 0.29);
      pen.stroke(trim, 0.05, (c) => {
        for (let i = 0; i <= 40; i++) c.lineTo(...polar(0.24 * (1 - i / 44), i * 0.34 + 1.2, -0.18, -0.42));
      });
      pen.arc(withAlpha(look.pale, 0.7), 0.035, -0.18, -0.42, 0.25, 3.5, 4.6);
    },
    front(pen) {
      const { look } = pen;
      const skin = light(look, near(look, 40, 0.66), 0.3);
      for (const [x, y] of [[0.38, -0.78], [0.52, -0.76]]) {
        pen.limb(skin, [[0.43, -0.5], [x, y]], [0.03, 0.02]);
        pen.ball(look.pale, x, y - 0.02, 0.05, 0.05, 0, 0.018);
        pen.disc(look.ink, x + 0.014, y - 0.02, 0.026);
      }
      pen.limb(skin, [[-0.56, -0.12], [-0.2, -0.16], [0.24, -0.19], [0.4, -0.34], [0.45, -0.52]], [0.02, 0.07, 0.095, 0.095, 0.09]);
      pen.arc(look.ink, 0.018, 0.47, -0.5, 0.045, 0.3, 2.3);
      pen.disc(withAlpha(near(look, 8, 0.6), 0.5), 0.4, -0.47, 0.028, 0.02);
    },
  },
  // Watermelon slice
  {
    seat: [-0.04, -0.37],
    front(pen) {
      const { look } = pen;
      const bowl = (rx: number, ry: number) => (c: Ctx) => {
        c.moveTo(-rx, -0.47);
        c.bezierCurveTo(-rx * 0.92, -0.47 + ry * 1.32, rx * 0.92, -0.47 + ry * 1.32, rx, -0.47);
        c.closePath();
      };
      pen.form(near(look, 130, 0.46), bowl(0.52, 0.4));
      pen.form(light(look, near(look, 110, 0.7), 0.6), bowl(0.46, 0.335), 0);
      pen.form(near(look, 2, 0.56), bowl(0.42, 0.295), 0);
      for (const [x, y] of [[-0.28, -0.4], [-0.12, -0.36], [0.06, -0.38], [0.24, -0.4], [-0.18, -0.26], [0.0, -0.24], [0.16, -0.27]]) pen.disc(look.ink, x, y, 0.017, 0.028, x);
    },
  },
  // Whale
  {
    seat: [-0.14, -0.38],
    own: [212, 0.44],
    behind(pen) {
      const { look } = pen;
      const water = light(look, near(look, 205, 0.6), 0.55);
      for (const [x, y] of [[0.16, -0.84], [0.44, -0.84]]) pen.limb(water, [[0.3, -0.42], [0.3, -0.66], [x, y], [x + (x - 0.3) * 0.7, y + 0.12]], [0.025, 0.03, 0.035, 0.015]);
    },
    front(pen, { main }) {
      const { look } = pen;
      pen.limb(main, [[-0.3, -0.26], [-0.5, -0.34], [-0.58, -0.58]], [0.12, 0.06, 0.035]);
      pen.blob(main, [[-0.58, -0.54], [-0.72, -0.68], [-0.62, -0.72], [-0.56, -0.62], [-0.46, -0.74], [-0.42, -0.64]]);
      const shape = (c: Ctx) => traceSmooth(c, [[-0.44, -0.3], [-0.2, -0.43], [0.2, -0.47], [0.48, -0.38], [0.55, -0.22], [0.36, -0.1], [-0.1, -0.08], [-0.36, -0.14]]);
      pen.form(main, shape);
      pen.clip(shape, () => {
        pen.disc(look.pale, 0.24, -0.04, 0.5, 0.15);
        for (const x of [-0.06, 0.06, 0.18, 0.3]) pen.line(withAlpha(look.ink, 0.35), 0.012, [x, -0.2], [x - 0.04, -0.06]);
      });
      pen.disc(look.pale, 0.35, -0.31, 0.04);
      pen.disc(look.ink, 0.36, -0.31, 0.026);
      pen.curve(look.ink, 0.018, [[0.54, -0.22], [0.44, -0.2], [0.36, -0.23]]);
      pen.blob(deep(look, main, 0.2), [[0.0, -0.25], [0.12, -0.23], [0.02, -0.04], [-0.1, -0.02]]);
    },
  },
];

function wheel(pen: Pen, x: number, r: number, kind: number, tyre: string, disc: string, hub: string, turn: number) {
  const { look } = pen;
  pen.ball(tyre, x, -r, r, r, 0, 0.022);
  if (kind < 0.5) {
    pen.disc(look.pale, x, -r, r * 0.74);
    pen.stroke(disc, 0.022, (c) => {
      for (let i = 0; i < 4; i++) {
        c.moveTo(...polar(r * 0.7, turn + i * 0.785, x, -r));
        c.lineTo(...polar(r * 0.7, turn + i * 0.785 + Math.PI, x, -r));
      }
    });
  } else {
    pen.disc(disc, x, -r, r * 0.72);
    for (let i = 0; i < 4; i++) pen.disc(deep(look, disc, 0.5), ...polar(r * 0.42, turn + i * 1.571, x, -r), r * 0.14);
  }
  pen.disc(hub, x, -r, r * 0.24);
}

// ── Drivers, their hips at 0, 0 ─────────

interface Racer {
  skin: string;
  top: string;
  scarf: string;
  helmet: string;
  /** Second colour of the squares on the helmet */
  square: string | null;
  /** 0 both hands on the wheel, 1 one arm up, 2 both up */
  pose: 0 | 1 | 2;
}

function helmetHead(pen: Pen, { skin, helmet, square }: Racer) {
  const { look } = pen;
  pen.ball(skin, 0.025, 0.02, 0.078, 0.08);
  pen.ball(skin, 0.103, 0.028, 0.016, 0.014, 0, 0.012);
  const dome = (c: Ctx) => {
    c.arc(0, 0, 0.108, -0.16, Math.PI * 0.74, true);
    c.quadraticCurveTo(-0.01, 0.06, 0.0, -0.012);
    c.closePath();
  };
  pen.form(helmet, dome);
  if (square) pen.clip(dome, () => {
    // Squares on a ball get narrow towards its edge
    const on = (i: number, j: number): Dot => [Math.sin((i / 6 - 0.5) * Math.PI) * 0.11 * Math.cos((j / 6 - 0.5) * 2), Math.sin((j / 6 - 0.5) * Math.PI) * 0.11];
    pen.form(square, (c) => {
      for (let i = 0; i < 6; i++) for (let j = i % 2; j < 6; j += 2) {
        c.moveTo(...on(i, j));
        c.lineTo(...on(i + 1, j));
        c.lineTo(...on(i + 1, j + 1));
        c.lineTo(...on(i, j + 1));
        c.closePath();
      }
    }, 0);
  });
  else pen.arc(withAlpha(look.pale, 0.8), 0.02, 0, 0, 0.078, 3.6, 4.7);
  pen.line(look.ink, 0.026, [-0.02, 0.0], [0.05, -0.002]);
  pen.disc(look.ink, 0.062, 0.004, 0.016, 0.02);
  pen.arc(look.ink, 0.013, 0.058, 0.04, 0.026, 0.2, 2.2);
}

function driver(pen: Pen, racer: Racer) {
  const { skin, top, scarf, pose } = racer;
  const { look } = pen;
  const shoulder: Dot = [0.0, -0.18];
  const arm = (elbow: Dot, hand: Dot) => {
    pen.limb(skin, [shoulder, elbow, hand], [0.035, 0.03, 0.022]);
    pen.ball(skin, hand[0], hand[1], 0.032, 0.03, 0, 0.018);
    pen.limb(top, [shoulder, elbow, between(elbow, hand, 0.6)], [0.045, 0.04, 0.036], 0.022);
  };
  if (pose === 2) arm([-0.12, -0.28], [-0.15, -0.47]);
  else arm([0.1, -0.1], [0.23, -0.16]);
  pen.limb(scarf, [[-0.03, -0.22], [-0.17, -0.27], [-0.29, -0.22], [-0.42, -0.28]], [0.03, 0.036, 0.034, 0.02], 0.022);
  pen.blob(top, [[-0.09, 0.08], [-0.1, -0.12], [-0.05, -0.22], [0.05, -0.21], [0.1, -0.1], [0.09, 0.08]], 0.026);
  pen.limb(scarf, [[-0.06, -0.21], [0.05, -0.205]], [0.034, 0.034], 0.02);
  if (pose < 2) {
    pen.line(look.ink, 0.034, [0.21, -0.02], [0.24, -0.13]);
    pen.ball(look.ink, 0.245, -0.14, 0.026, 0.075, 0.45, 0);
  }
  pen.at(0.012, -0.32, 1.12, (p) => helmetHead(p, racer));
  if (pose === 0) arm([0.08, -0.05], [0.225, -0.11]);
  else arm([0.12, -0.28], [0.14, -0.48]);
}

// ── Spectators ─────────

const front: Stance['legs'] = [[[-0.045, -0.24], [-0.05, -0.036]], [[0.045, -0.24], [0.05, -0.036]]];
const CHEERS: readonly Stance['arms'][] = [
  [[[-0.17, -0.86], [-0.15, -1.04]], [[0.17, -0.86], [0.16, -1.06]]],
  [[[-0.14, -0.62], [-0.04, -0.62]], [[0.17, -0.84], [0.2, -1.02]]],
  [[[-0.15, -0.66], [-0.03, -0.72]], [[0.15, -0.66], [0.03, -0.72]]],
  [[[-0.17, -0.84], [-0.22, -1.02]], [[0.13, -0.6], [0.11, -0.46]]],
];
/** A driver who has to catch up with the cart */
const RUN: Stance = {
  hip: [0, -0.46],
  neck: [0.08, -0.77],
  legs: [[[-0.1, -0.27], [-0.29, -0.23]], [[0.15, -0.31], [0.2, -0.09]]],
  arms: [[[0.2, -0.86], [0.33, -1.0]], [[0.23, -0.72], [0.42, -0.78]]],
  face: 1,
};

function straw(pen: Pen, turn = 0) {
  const { look } = pen;
  const gold = near(look, 46, look.night ? 0.72 : 0.76);
  // A bale: top, front and two strings
  pen.poly(light(look, gold, 0.35), [[-0.5, -0.36], [-0.36, -0.54], [0.62, -0.54], [0.5, -0.36]]);
  pen.poly(deep(look, gold, 0.18), [[0.5, -0.36], [0.62, -0.54], [0.62, -0.16], [0.5, 0]]);
  pen.poly(gold, [[-0.5, -0.36], [0.5, -0.36], [0.5, 0], [-0.5, 0]]);
  pen.stroke(deep(look, gold, 0.4), 0.02, (c) => {
    for (let i = 0; i < 11; i++) {
      const [x, y] = [-0.44 + ((i * 0.37 + turn) % 1) * 0.86, -0.32 + ((i * 0.61) % 1) * 0.28];
      c.moveTo(x, y);
      c.lineTo(x + 0.07, y + (i % 2 ? 0.02 : -0.02));
    }
  });
  pen.stroke(near(look, 6, 0.46), 0.035, (c) => {
    for (const x of [-0.22, 0.24]) {
      c.moveTo(x, 0);
      c.lineTo(x, -0.36);
      c.lineTo(x + 0.12, -0.54);
    }
  });
}

function tree(pen: Pen, own: number) {
  const { look } = pen;
  const green = near(look, 125, look.night ? 0.52 : 0.42 + own * 0.12);
  pen.disc(withAlpha(look.ink, 0.22), 0.16, 0.01, 0.34, 0.07);
  pen.limb(near(look, 26, 0.36), [[0, 0], [0.01, -0.36]], [0.05, 0.035]);
  pen.blob(green, [[-0.3, -0.42], [-0.36, -0.66], [-0.18, -0.9], [0.08, -0.98], [0.32, -0.82], [0.36, -0.56], [0.2, -0.36], [-0.06, -0.34]]);
  for (const [x, y, r] of [[-0.16, -0.7, 0.09], [0.1, -0.8, 0.1], [0.16, -0.54, 0.08], [-0.1, -0.5, 0.06]]) pen.arc(light(look, green, 0.35), 0.035, x, y, r, 3.3, 5.6);
}

// scheme-mode: semantic — bg tints the paving, the darkest tones make the road and the squares, all hues paint the carts
export const soapboxRaceCheckers: PatternGenerator = {
  name: 'soapbox-race-checkers',
  displayName: 'Soapbox Race Checkers',
  description:
    'A race of home-made soapbox carts down a winding street: a bathtub, a banana, a piano, a shoe, a teapot and a dragon on wheels rush past checkered flags, bent finish lines, straw bales and a cheering crowd, and one cart has lost its driver.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cartSize = getParam(options, paramDefs, 'cartSize');
    const checks = getParam(options, paramDefs, 'checks');
    const crowd = getParam(options, paramDefs, 'crowd');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 8);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const one = look.single;
    const ground = one ? lerpColor(bg, night ? pale : ink, night ? 0.13 : 0.1) : lerpColor(night ? bg : pale, near(look, 38, night ? 0.5 : 0.74), night ? 0.2 : 0.34);
    const road = one ? lerpColor(ink, pale, night ? 0.36 : 0.42) : lerpColor(lerpColor(ink, pale, night ? 0.34 : 0.4), near(look, 225, 0.4), 0.22);
    const [dark, plain] = [lerpColor(ink, pale, night ? 0.03 : 0), pale];
    const reds = near(look, 4, night ? 0.56 : 0.5);
    const golds = near(look, 48, 0.8);

    // The hill shrinks more slowly than the control grows and stops at a few pixels.
    const over = getOversampleScale(options);
    const short = Math.min(width, height) / over;
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.6 : granularity), Math.min(short, 72));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0035);

    // ── The street: long reaches one above the other, joined by hairpin bends left and right
    const reach = 0.6;
    const drop = 0.49;
    const half = 0.085;
    const bend = drop / 2;
    const span = reach * 2 + drop + half * 2 + 0.16;
    const slide: Dot = [(scene[0] - 0.5) * span, (scene[1] - 0.5) * drop * 2];
    const originOf = (col: number): Dot => [col * span + slide[0], slide[1] + (col & 1 ? drop : 0) + (place(1, col)() - 0.5) * 0.16];
    const heads = (col: number, row: number) => ((row + col) & 1 ? -1 : 1);
    /** Height of the middle of the road */
    const roadY = (col: number, row: number) => {
      const own = rolls(place(2, col, row), 3);
      const y = originOf(col)[1] + row * drop;
      return (x: number) => y + Math.sin((x / reach) * (2.3 + own[0] * 1.2) + own[1] * TAU) * (0.03 + own[2] * 0.02) * Math.max(0, 1 - (x / reach) ** 2) ** 2;
    };

    interface Item {
      y: number;
      draw: () => void;
    }
    const items: Item[] = [];
    const cols: number[] = [];
    for (let col = Math.floor((-w - slide[0]) / span - 0.6); col <= (w - slide[0]) / span + 0.6; col++) cols.push(col);
    const rowsOf = (col: number) => {
      const y = originOf(col)[1];
      const list: number[] = [];
      for (let row = Math.floor((-h - y) / drop) - 1; row <= (h - y) / drop + 1.6; row++) list.push(row);
      return list;
    };

    // ── Paving
    pen.flat(ground, -w, -h, w * 2, h * 2);
    const stone = 0.06;
    pen.stroke(one ? withAlpha(ink, 0.12) : night ? light(look, ground, 0.1) : deep(look, ground, 0.1), 0.0035, (c) => {
      for (let row = Math.floor(-h / stone) - 1; row * stone < h + stone; row++) for (let k = Math.floor(-w / stone) - 1; k * stone < w + stone; k++) {
        const x = (k + (row & 1) * 0.5) * stone;
        c.moveTo(x - stone * 0.46, row * stone);
        c.quadraticCurveTo(x, row * stone - stone * 0.62, x + stone * 0.46, row * stone);
      }
    });
    const scrap = 0.12;
    for (let row = Math.floor(-h / scrap) - 1; row * scrap < h + scrap; row++) for (let k = Math.floor(-w / scrap) - 1; k * scrap < w + scrap; k++) {
      // Confetti
      const own = rolls(place(3, row, k), 5);
      if (own[4] < 0.7) pen.at((k + own[0]) * scrap, (row + own[1]) * scrap, 0.012, (p) => p.flat(pick([reds, golds, ...brights], own[2]), -0.5, -0.25, 1, 0.5), own[3] * 3);
    }

    // ── Asphalt, kerbs and marks
    for (const col of cols) {
      const [ox] = originOf(col);
      const middle: Dot[] = [];
      /** Where each reach starts: dashes are counted from there, whatever part of the street is in view */
      const starts: number[] = [];
      for (const row of rowsOf(col)) {
        starts.push(middle.length);
        const way = heads(col, row);
        const y = roadY(col, row);
        for (let i = 0; i <= 24; i++) {
          const x = way * mix(-reach, reach, i / 24);
          middle.push([ox + x, y(x)]);
        }
        const mid = originOf(col)[1] + (row + 0.5) * drop;
        for (let i = 1; i < 14; i++) {
          const a = -Math.PI / 2 + (i / 14) * Math.PI;
          middle.push([ox + way * (reach + Math.cos(a) * bend), mid + Math.sin(a) * bend]);
        }
      }
      const side = (off: number) => middle.map(([x, y], i): Dot => {
        const [a, b] = [middle[Math.max(0, i - 1)], middle[Math.min(middle.length - 1, i + 1)]];
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [x - ((b[1] - a[1]) / long) * off, y + ((b[0] - a[0]) / long) * off];
      });
      const trail = (points: readonly Dot[]) => (c: Ctx) => {
        for (const point of points) c.lineTo(...point);
      };
      const dashes = (points: readonly Dot[]) => (c: Ctx) => {
        for (const [i, from] of starts.entries()) for (let k = from; k <= Math.min(points.length - 1, starts[i + 1] ?? points.length); k++) c[k === from ? 'moveTo' : 'lineTo'](...points[k]);
      };
      pen.stroke(withAlpha(ink, night ? 0.4 : 0.2), half * 2 + 0.05, trail(middle.map(([x, y]): Dot => [x + 0.008, y + 0.014])));
      pen.stroke(pale, half * 2 + 0.036, trail(middle));
      // Painted kerb stones
      ctx.setLineDash([0.036, 0.036]);
      ctx.lineCap = 'butt';
      ctx.strokeStyle = reds;
      ctx.lineWidth = 0.02;
      for (const s of [-1, 1]) {
        ctx.beginPath();
        dashes(side(s * (half + 0.008)))(ctx);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      pen.stroke(road, half * 2, trail(middle));
      ctx.setLineDash([0.05, 0.045]);
      ctx.lineCap = 'butt';
      ctx.strokeStyle = withAlpha(pale, 0.5);
      ctx.lineWidth = 0.007;
      ctx.beginPath();
      dashes(side(-0.012))(ctx);
      ctx.stroke();
      ctx.setLineDash([]);

      for (const row of rowsOf(col)) {
        const way = heads(col, row);
        const y = roadY(col, row);
        const base = originOf(col)[1] + row * drop;
        const own = rolls(place(4, col, row), 60);
        const at = (x: number): Dot => [ox + x, y(x)];
        const shown = (x: number, r = 0.2) => Math.abs(ox + x) < w + r;

        // Tyre marks: pairs that swerve along the road and skid through the bend
        const rubber = withAlpha(ink, 0.36);
        for (let k = 0; k < 3; k++) {
          const from = -reach + own[k] * 0.7;
          const long = 0.25 + own[k + 3] * 0.4;
          for (const gap of [0, 0.022]) pen.stroke(rubber, 0.006, (c) => {
            for (let i = 0; i <= 12; i++) {
              const x = Math.min(reach, from + (long * i) / 12);
              c.lineTo(ox + x, y(x) + (own[k + 6] - 0.5) * 0.08 + gap + Math.sin(i * 0.55 + own[k + 9] * 6) * 0.018);
            }
          });
        }
        for (let k = 0; k < 2; k++) for (const gap of [0, 0.022]) pen.stroke(rubber, 0.007, (c) => {
          for (let i = 0; i <= 12; i++) {
            const a = -1.5 + own[k + 12] * 0.8 + (i / 12) * 1.7;
            const r = bend + (own[k + 14] - 0.5) * 0.06 + gap + (i / 12) * 0.035;
            c.lineTo(ox + way * (reach + Math.cos(a) * r), base + bend + Math.sin(a) * r);
          }
        });

        const theme = (((row + col * 2 + Math.floor(scene[2] * 3)) % 3) + 3) % 3;
        /** Slot of the finish line, or of the cart without a driver */
        const special = own[16] < 0.5 ? 1 : 2;
        const slot = (k: number) => -0.465 + k * 0.31;

        // ── Finish
        if (theme === 1) {
          const x = slot(special);
          const line: Sheet = (u, v) => {
            const px = x + way * (mix(-0.1, 0.1, v) + (u - 0.5) * 0.062 + Math.sin(v * Math.PI) * 0.012);
            return [ox + px, y(px) + mix(-half + 0.004, half - 0.004, v)];
          };
          checker(pen, line, 3, 8, dark, plain, 0);
          const post = (v: number): Dot => {
            const px = x + way * mix(-0.112, 0.112, v);
            return [ox + px, y(px) + mix(-half - 0.018, half + 0.02, v)];
          };
          const tall = 0.31;
          const pole = ([px, py]: Dot) => {
            pen.disc(withAlpha(ink, 0.3), px + 0.01, py + 0.002, 0.02, 0.008);
            pen.box(pale, px - 0.0085, py - tall, 0.017, tall, 0.004);
            for (let i = 0; i < 6; i++) pen.facet(reds, [px - 0.0085, py - 0.03 - i * 0.05], [px + 0.0085, py - 0.045 - i * 0.05], [px + 0.0085, py - 0.02 - i * 0.05], [px - 0.0085, py - 0.005 - i * 0.05]);
            pen.ball(golds, px, py - tall - 0.006, 0.014);
          };
          const [far, close] = [post(0), post(1)];
          items.push({ y: far[1], draw: () => pole(far) });
          items.push({
            y: close[1] + 0.02,
            draw: () => {
              pole(close);
              const cloth: Sheet = (u, v) => [mix(far[0], close[0], u), mix(far[1], close[1], u) - tall + 0.012 + Math.sin(u * Math.PI) * 0.024 + v * (0.082 + Math.sin(u * 9) * 0.004)];
              checker(pen, cloth, 9, 3, dark, plain);
              pen.facet(withAlpha(ink, 0.16), cloth(0.55, 0), cloth(1, 0), cloth(1, 1), cloth(0.55, 1));
            },
          });
        }

        // ── Fence and crowd on the upper side
        const fenceY = (x: number) => y(x) - half - 0.028;
        const board = 0.15;
        items.push({
          y: base - half - 0.034,
          draw: () => {
            const step = 0.092;
            for (let k = -7; k <= 7; k++) {
              const person = rolls(place(5, col, row, k), 16);
              const x = k * step + (person[0] - 0.5) * 0.03;
              if (person[1] > crowd || !shown(x)) continue;
              const child = person[2] < 0.24;
              const skin = pick(look.skins, person[3]);
              const top = distinct(skin, [pick(brights, person[4]), pick(brights, person[5]), pale], 80);
              const wear: Wear = { skin, hair: pick(look.hairs, person[6]), top, low: distinct(top, [...(person[13] < 0.45 ? [lerpColor(ink, pale, 0.12)] : []), pick(brights, person[14]), pick(brights, person[14] * 0.5)].filter((color) => contrastRatio(color, ground) >= 1.6).concat(pale, ink), 80), trim: distinct(top, [pale, golds], 70), shoe: ink, skirt: person[15] < 0.2, style: Math.floor(person[7] * 7) };
              const arms = CHEERS[Math.floor(person[8] * CHEERS.length)];
              const lean = (person[9] - 0.5) * 0.06;
              pen.at(ox + x, fenceY(x) - (k & 1 ? 0.012 : 0), child ? 0.18 : 0.225, (p) => {
                if (person[10] < checks * 0.34) p.at(arms[1][1][0], arms[1][1][1] - 0.05, 0.3, (q) => flag(q, dark, plain, person[11] * 6, 1.05), 0.2, person[12] < 0.5, 0.05);
                drawPerson(p, wear, { hip: [0, -0.46], neck: [lean, -0.78], legs: front, arms, face: person[12] < 0.4 ? -1 : person[12] < 0.8 ? 1 : 0 });
              }, 0, false, 0.018);
            }
            // Boards, each bent along the road
            for (let k = -4; k < 4; k++) {
              if (!shown((k + 0.5) * board)) continue;
              const kind = rolls(place(6, col, row, k), 3);
              const sheet: Sheet = (u, v) => {
                const x = (k + u) * board;
                return [ox + x, fenceY(x) - 0.058 * (1 - v)];
              };
              if (kind[0] < checks * 0.62) checker(pen, sheet, 8, 3, kind[1] < 0.72 ? dark : reds, plain);
              else {
                const paint = pick(brights, kind[2]);
                const second = distinct(paint, [pale, golds], 80);
                pen.poly(paint, [sheet(0, 0), sheet(0.5, 0), sheet(1, 0), sheet(1, 1), sheet(0.5, 1), sheet(0, 1)]);
                if (kind[1] < 0.5) for (let i = 0; i < 4; i++) pen.facet(second, sheet((i + 0.1) / 4, 0.12), sheet((i + 0.5) / 4, 0.12), sheet((i + 0.9) / 4, 0.5), sheet((i + 0.5) / 4, 0.88), sheet((i + 0.1) / 4, 0.88), sheet((i + 0.5) / 4, 0.5));
                else for (let i = 0; i < 5; i++) pen.disc(second, ...sheet(0.1 + i * 0.2, i % 2 ? 0.66 : 0.34), 0.0125);
              }
            }
          },
        });

        // ── Carts
        const first = Math.floor(own[17] * CARTS.length);
        for (let k = 0; k < 4; k++) {
          const cart = rolls(place(7, col, row, k), 24);
          const x = slot(k) + (cart[0] - 0.5) * 0.04;
          if (!shown(x, 0.3) || (theme === 1 && k === special)) continue;
          const lost = theme === 2 && k === special;
          const chaser = theme === 2 && k === special - way;
          const lane = 0.036 + (cart[1] - 0.5) * 0.045;
          const [px, py] = [ox + x, y(x) + lane];
          const slope = Math.atan2(y(x + 0.05) - y(x - 0.05), 0.1);
          const skin = pick(look.skins, cart[2]);
          const top = distinct(skin, [pick(brights, cart[3]), pick(brights, cart[4]), pale], 80);
          const squared = cart[5] < checks * 0.8;
          const racer: Racer = {
            skin,
            top,
            scarf: distinct(top, [pick(brights, cart[6]), reds, golds, pale], 80),
            helmet: squared ? plain : distinct(road, [pick(brights, cart[7]), golds, pale], 80),
            square: squared ? (cart[8] < 0.7 ? dark : reds) : null,
            pose: cart[9] < 0.5 ? 0 : cart[9] < 0.86 ? 1 : 2,
          };
          if (chaser) {
            // The driver without a cart
            items.push({
              y: py,
              draw: () => {
                const size = 0.215;
                pen.disc(withAlpha(ink, 0.36), px + 0.01, py + 0.006, 0.05, 0.011);
                pen.at(px, py, size, (p) => {
                  const wear: Wear = { skin, hair: ink, top, low: distinct(road, [pale, pick(brights, cart[10])], 90), trim: golds, shoe: distinct(road, [reds, golds], 80), skirt: false, style: 0 };
                  p.limb(racer.scarf, [[0.06, -0.78], [-0.1, -0.84], [-0.24, -0.78], [-0.38, -0.86]], [0.022, 0.028, 0.026, 0.014]);
                  drawPerson(p, wear, RUN, { head: (q) => q.at(-0.008, -0.012, 0.86, (r) => helmetHead(r, racer)) });
                  for (const [i, lx] of [-0.5, -0.6, -0.46].entries()) p.line(withAlpha(pale, 0.7), 0.018, [lx, -0.62 + i * 0.2], [lx - 0.18, -0.62 + i * 0.2]);
                }, slope, way < 0, 0.02);
              },
            });
            continue;
          }
          const form = CARTS[(((first + k * 5 + row * 3) % CARTS.length) + CARTS.length) % CARTS.length];
          const main = distinct(road, form.own ? [near(look, ...form.own), pick(brights, cart[11]), pale] : [pick(brights, cart[11]), pick(brights, cart[12]), pale], 64);
          const trim = distinct(main, [pick(brights, cart[13]), golds, reds, pale], 90);
          const size = 0.255 * cartSize * (0.95 + cart[14] * 0.1);
          const hop = cart[15] < 0.25 || lost ? 0.014 : 0;
          items.push({
            y: py,
            draw: () => {
              pen.disc(withAlpha(ink, 0.4), px + 0.01, py + 0.004, size * 0.54, 0.014, slope);
              pen.at(px, py - hop, size, (p) => {
                // Dust and speed
                for (const [i, dx] of [-0.62, -0.76, -0.9].entries()) puff(p, dx, -0.05 - i * 0.03, 0.055 - i * 0.012, 0.5 - i * 0.12);
                p.stroke(withAlpha(pale, 0.6), 0.016, (c) => {
                  for (const [i, ly] of [-0.52, -0.38, -0.24].entries()) {
                    c.moveTo(-0.6 - i * 0.05, ly);
                    c.lineTo(-0.78 - ((i * 0.4 + cart[16]) % 1) * 0.16, ly);
                  }
                });
                const paint: Paint = { main, trim };
                const r = 0.125 + cart[17] * 0.03;
                const tyre = lerpColor(ink, pale, 0.08);
                const disc = distinct(tyre, [pick(brights, cart[18]), golds, pale], 80);
                p.at(0.05, -0.035, 1, (q) => {
                  for (const wx of [-0.3, 0.3]) q.ball(deep(look, tyre, 0.2), wx, -r, r, r, 0, 0.02);
                });
                if (cart[19] < checks * 0.6) p.at(-0.46, -0.98, 0.36, (q) => flag(q, dark, plain, cart[20] * 6, 1.7), 0, true, 0.05);
                form.behind?.(p, paint);
                if (!lost) p.at(form.seat[0], form.seat[1], 1, (q) => driver(q, racer), (cart[21] - 0.6) * 0.16);
                else {
                  // Nobody holds the wheel
                  p.line(ink, 0.034, [form.seat[0] + 0.2, form.seat[1] - 0.02], [form.seat[0] + 0.24, form.seat[1] - 0.2]);
                  p.ball(ink, form.seat[0] + 0.245, form.seat[1] - 0.21, 0.03, 0.085, 0.45, 0);
                }
                form.front(p, paint);
                for (const wx of [-0.3, 0.3]) wheel(p, wx, r, cart[22], tyre, disc, golds, cart[23] * 3 + wx);
              }, slope + (lost ? -way * 0.07 : (cart[21] - 0.5) * 0.05), way < 0, 0.026);
            },
          });
        }

        // ── Straw on the lower side
        for (let k = 0; k < 7; k++) {
          const x = -0.54 + k * 0.18 + (own[20 + k] - 0.5) * 0.05;
          if (own[27 + k] < 0.52 && shown(x)) {
            const [sx, sy] = [at(x)[0], at(x)[1] + half + 0.044];
            items.push({ y: sy + 0.01, draw: () => pen.at(sx, sy, 0.078, (p) => straw(p, own[34 + k]), 0, false, 0.035) });
          }
        }

        // ── Hairpin: a bent wall, or a heap of straw
        if (shown(way * (reach + bend), 0.4)) {
          const mid = base + bend;
          const walled = own[41] < 0.35 + checks * 0.5;
          const r = bend + half + 0.032;
          const wall = (from: number, to: number) => (u: number, v: number): Dot => {
            const a = mix(from, to, u);
            const [cx, cy] = [Math.cos(a), Math.sin(a)];
            return [ox + way * (reach + cx * (r + (1 - v) * 0.05)), mid + cy * r - (1 - v) * 0.072];
          };
          if (walled) for (const [from, to] of [[-1.45, 0], [0, 1.45]]) items.push({
            y: from < 0 ? mid - r : mid + r * 0.9,
            draw: () => {
              const sheet = wall(from, to);
              if (own[42] < 0.25 + checks * 0.6) checker(pen, sheet, 14, 4, own[43] < 0.7 ? dark : reds, plain);
              else checker(pen, sheet, 7, 1, reds, plain);
            },
          });
          else for (let i = 0; i < 9; i++) {
            const a = -1.4 + i * 0.35;
            const [sx, sy] = [ox + way * (reach + Math.cos(a) * (r + 0.015)), mid + Math.sin(a) * (r + 0.01) + 0.02];
            items.push({
              y: sy,
              draw: () => {
                pen.at(sx, sy, 0.088, (p) => straw(p, own[44 + (i % 4)]), 0, false, 0.035);
                if (i % 2) pen.at(sx + 0.012, sy - 0.044, 0.076, (p) => straw(p, own[45 + (i % 4)]), 0, false, 0.035);
              },
            });
          }
          // Inside the bend: a big flag
          const [fx, fy] = [ox + way * (reach + 0.05), mid + 0.09];
          items.push({
            y: fy,
            draw: () => {
              pen.disc(withAlpha(ink, 0.24), fx + 0.012, fy, 0.026, 0.008);
              pen.at(fx, fy - 0.21, 0.145, (p) => flag(p, own[50] < 0.75 ? dark : reds, plain, own[51] * 6, 1.45), 0, way > 0, 0.03);
            },
          });
        }

        // ── Open corner between two bends: trees, or a cup for the winner
        for (let k = 0; k < 3; k++) {
          const own2 = rolls(place(8, col, row, k), 4);
          const [tx, ty] = [ox - way * (reach + 0.13 + k * 0.115), base + bend + 0.06 + ((k * 0.62) % 1) * 0.1 - 0.03];
          if (Math.abs(tx) > w + 0.2) continue;
          if (k === 1 && own2[0] < 0.5) items.push({
            y: ty,
            draw: () => pen.at(tx, ty, 0.12, (p) => {
              p.disc(withAlpha(ink, 0.24), 0.1, 0, 0.62, 0.08);
              p.box(reds, -0.5, -0.24, 1, 0.24, 0.02);
              p.box(pale, -0.17, -0.44, 0.34, 0.44, 0.02);
              star(p, golds, 0, -0.22, 0.1);
              p.arc(golds, 0.045, -0.15, -0.86, 0.09, 1.2, 5.1);
              p.arc(golds, 0.045, 0.15, -0.86, 0.09, -1.9, 1.9);
              p.form(golds, (c) => {
                c.moveTo(-0.17, -1.0);
                c.bezierCurveTo(-0.17, -0.62, -0.04, -0.68, -0.04, -0.54);
                c.lineTo(-0.12, -0.46);
                c.lineTo(0.12, -0.46);
                c.lineTo(0.04, -0.54);
                c.bezierCurveTo(0.04, -0.68, 0.17, -0.62, 0.17, -1.0);
                c.closePath();
              });
              p.line(light(look, golds, 0.7), 0.03, [-0.09, -0.94], [-0.07, -0.78]);
            }, 0, false, 0.03),
          });
          else items.push({ y: ty, draw: () => pen.at(tx, ty, 0.16 + own2[1] * 0.05, (p) => tree(p, own2[2]), 0, own2[3] < 0.5, 0.028) });
        }
      }
    }
    items.sort((a, b) => a.y - b.y);
    for (const { draw } of items) draw();
    ctx.restore();
  },
};
