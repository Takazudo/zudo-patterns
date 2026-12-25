import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'garlandSize', label: 'Garland Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'harvest', label: 'Harvest (first strings to a full wall)', min: 0.35, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'wallLife', label: 'Life on the Walls', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── Things to dry. Each hangs from (0, 0) and is one unit long. ─────────

interface Larder {
  red: string;
  orange: string;
  gold: string;
  green: string;
  leaf: string;
  bulb: string;
  brown: string;
  purple: string;
  string: string;
}

type Fruit = (pen: Pen, larder: Larder, own: readonly number[]) => void;

const chilli = (color: (larder: Larder, roll: number) => string, fat = 1): Fruit => (pen, larder, own) => {
  const skin = color(larder, own[0]);
  const bend = (own[1] - 0.5) * 0.36;
  pen.limb(larder.leaf, [[0, -0.04], [0.01, 0.13]], [0.028, 0.045], pen.rim * 0.6);
  pen.limb(skin, [[0, 0.17], [bend * 0.2, 0.4], [bend * 0.7, 0.72], [bend * 1.7, 1.02]], [0.125 * fat, 0.14 * fat, 0.085 * fat, 0.012]);
  pen.curve(light(pen.look, skin, 0.5), 0.045, [[-0.05 * fat, 0.24], [bend * 0.2 - 0.055 * fat, 0.42], [bend * 0.6 - 0.03, 0.62]]);
  pen.form(larder.leaf, (c) => c.ellipse(0, 0.15, 0.12 * fat, 0.065, 0, Math.PI, TAU), pen.rim * 0.6);
};

const garlic: Fruit = (pen, { bulb, purple }) => {
  pen.limb(deep(pen.look, bulb, 0.12), [[0, -0.05], [0, 0.34]], [0.05, 0.085]);
  pen.blob(bulb, [[0, 0.2], [0.13, 0.36], [0.36, 0.52], [0.34, 0.82], [0.1, 0.96], [-0.1, 0.96], [-0.34, 0.82], [-0.36, 0.52], [-0.13, 0.36]]);
  const seam = lerpColor(purple, bulb, 0.35);
  for (const x of [-0.6, -0.1, 0.42]) pen.curve(seam, 0.035, [[x * 0.16, 0.3], [x * 0.52, 0.6], [x * 0.3, 0.92]]);
  pen.disc(deep(pen.look, bulb, 0.4), 0, 0.95, 0.1, 0.035);
};

const corn: Fruit = (pen, { gold, leaf, bulb }, own) => {
  const husk = lerpColor(bulb, leaf, 0.3);
  for (const side of [-1, 1]) pen.blob(husk, [[0, -0.06], [side * 0.2, 0.0], [side * 0.36, 0.26], [side * 0.3, 0.5], [side * 0.12, 0.3]]);
  const cob = own[0] < 0.25 ? deep(pen.look, gold, 0.35) : gold;
  const trace = (c: Ctx) => c.roundRect(-0.17, 0.12, 0.34, 0.88, [0.12, 0.12, 0.17, 0.17]);
  pen.form(cob, trace);
  pen.clip(trace, () => {
    pen.stroke(deep(pen.look, cob, 0.28), 0.028, (c) => {
      for (const x of [-0.06, 0.06]) {
        c.moveTo(x, 0.1);
        c.lineTo(x, 1);
      }
      for (let y = 0.2; y < 1; y += 0.1) {
        c.moveTo(-0.2, y);
        c.lineTo(0.2, y);
      }
    });
    pen.flat(withAlpha(pen.look.pale, 0.35), -0.15, 0.1, 0.07, 0.9);
  });
  pen.blob(husk, [[-0.16, 0.02], [0, -0.1], [0.16, 0.02], [0.08, 0.38], [0, 0.22], [-0.09, 0.34]]);
};

const mushroom: Fruit = (pen, { bulb, brown }, own) => {
  const cap = lerpColor(brown, bulb, own[0] * 0.45);
  pen.at(0, 0.4, 0.95, (p) => {
    p.form(bulb, (c) => {
      c.moveTo(-0.12, 0.02);
      c.bezierCurveTo(-0.1, 0.3, -0.2, 0.42, -0.14, 0.54);
      c.quadraticCurveTo(0, 0.62, 0.14, 0.54);
      c.bezierCurveTo(0.2, 0.42, 0.1, 0.3, 0.12, 0.02);
      c.closePath();
    });
    p.form(light(p.look, cap, 0.5), (c) => c.ellipse(0, 0.04, 0.4, 0.13, 0, 0, TAU));
    p.form(cap, (c) => {
      c.moveTo(-0.44, 0.05);
      c.bezierCurveTo(-0.42, -0.52, 0.42, -0.52, 0.44, 0.05);
      c.quadraticCurveTo(0, -0.1, -0.44, 0.05);
      c.closePath();
    });
    p.disc(light(p.look, cap, 0.45), -0.16, -0.2, 0.1, 0.05, -0.5);
  }, (own[1] - 0.5) * 0.7);
};

const herbs: Fruit = (pen, { leaf, purple, string }, own) => {
  const green = lerpColor(leaf, pen.look.pale, own[0] * 0.3);
  const blossom = own[1] < 0.45;
  for (let i = 0; i < 7; i++) {
    const a = Math.PI / 2 + (i - 3) * 0.2;
    const tip = polar(0.98 - Math.abs(i - 3) * 0.06, a);
    pen.line(deep(pen.look, green, 0.35), 0.035, [0, 0.12], tip);
    for (let k = 0; k < 4; k++) {
      const [x, y] = between([0, 0.12], tip, 0.4 + k * 0.19);
      if (blossom && k > 1) pen.disc(purple, x, y, 0.07, 0.085, a);
      else for (const side of [-1, 1]) pen.disc(i % 2 ? green : deep(pen.look, green, 0.22), ...polar(0.075, a + side * 1.1, x, y), 0.105, 0.05, a + side * 0.6);
    }
  }
  pen.limb(green, [[-0.05, -0.12], [0, 0.1]], [0.06, 0.05]);
  pen.line(string, 0.075, [-0.075, 0.1], [0.075, 0.1]);
};

const onion: Fruit = (pen, { orange, purple, bulb }, own) => {
  const skin = own[0] < 0.4 ? purple : lerpColor(orange, bulb, 0.25);
  pen.limb(lerpColor(bulb, skin, 0.3), [[0, -0.08], [0.02, 0.3]], [0.035, 0.07]);
  pen.blob(skin, [[0, 0.22], [0.16, 0.36], [0.4, 0.6], [0.24, 0.9], [0, 0.98], [-0.24, 0.9], [-0.4, 0.6], [-0.16, 0.36]]);
  for (const x of [-0.5, 0.1, 0.6]) pen.curve(light(pen.look, skin, 0.35), 0.03, [[x * 0.2, 0.34], [x * 0.6, 0.62], [x * 0.24, 0.92]]);
};

const slice = (color: (larder: Larder) => string): Fruit => (pen, larder) => {
  const rind = color(larder);
  const pulp = light(pen.look, rind, 0.42);
  pen.ball(rind, 0, 0.5, 0.42, 0.46);
  pen.disc(light(pen.look, rind, 0.8), 0, 0.5, 0.35, 0.385);
  for (let i = 0; i < 8; i++) {
    const a = (i * TAU) / 8;
    pen.facet(pulp, [0, 0.5], [Math.cos(a + 0.09) * 0.32, 0.5 + Math.sin(a + 0.09) * 0.35], [Math.cos(a + 0.7) * 0.32, 0.5 + Math.sin(a + 0.7) * 0.35]);
  }
};

const persimmon: Fruit = (pen, { orange, leaf }) => {
  pen.line(deep(pen.look, leaf, 0.3), 0.05, [0, -0.05], [0, 0.25]);
  pen.blob(orange, [[0, 0.24], [0.28, 0.3], [0.36, 0.58], [0.2, 0.86], [0, 0.98], [-0.2, 0.86], [-0.36, 0.58], [-0.28, 0.3]]);
  pen.disc(withAlpha(pen.look.pale, 0.5), -0.14, 0.5, 0.08, 0.16, 0.2);
  for (const side of [-1, 0, 1]) pen.ball(leaf, side * 0.17, 0.26 - Math.abs(side) * 0.01, 0.13, 0.07, side * 0.4, pen.rim * 0.5);
};

const tomato: Fruit = (pen, { red, gold }, own) => {
  pen.at(0, 0.45, 1, (p) => {
    p.ball(red, 0, 0, 0.42, 0.4);
    p.disc(light(p.look, red, 0.28), 0, 0, 0.32, 0.3);
    for (let i = 0; i < 3; i++) {
      p.disc(red, ...polar(0.17, i * 2.1), 0.11, 0.13, i * 2.1);
      p.disc(gold, ...polar(0.17, i * 2.1), 0.035);
    }
  }, own[0] * 6);
};

const marigold: Fruit = (pen, { gold, orange }, own) => {
  const petal = own[0] < 0.5 ? gold : orange;
  const frill = (r: number) => Array.from({ length: 20 }, (_, i): Dot => polar(i % 2 ? r : r * 0.82, (i * TAU) / 20, 0, 0.44));
  pen.blob(deep(pen.look, petal, 0.14), frill(0.45));
  pen.blob(petal, frill(0.32), pen.rim * 0.5);
  pen.blob(light(pen.look, petal, 0.25), frill(0.18), pen.rim * 0.4);
};

const fish: Fruit = (pen, { purple, bulb }) => {
  const skin = lerpColor(lerpColor(pen.look.ink, pen.look.pale, 0.55), purple, 0.35);
  pen.poly(skin, [[0, 0.18], [-0.2, -0.06], [0, 0.0], [0.2, -0.06]]);
  pen.blob(skin, [[0, 0.1], [0.14, 0.4], [0.17, 0.72], [0, 1.02], [-0.17, 0.72], [-0.14, 0.4]]);
  pen.blob(bulb, [[-0.02, 0.2], [0.0, 0.5], [-0.02, 0.8], [-0.13, 0.7], [-0.1, 0.42]], 0);
  pen.stroke(deep(pen.look, skin, 0.4), 0.03, (c) => {
    for (const y of [0.34, 0.46, 0.58]) {
      c.moveTo(-0.02, y);
      c.quadraticCurveTo(0.06, y + 0.06, 0.13, y);
    }
  });
  pen.disc(pen.look.ink, 0.06, 0.84, 0.035);
};

const bayLeaves: Fruit = (pen, { leaf }, own) => {
  const color = lerpColor(leaf, pen.look.pale, own[0] * 0.25);
  for (const side of [-1, 1]) pen.at(0, 0, 1, (p) => {
    p.blob(side < 0 ? deep(p.look, color, 0.2) : color, [[0, 0.02], [0.17, 0.3], [0.13, 0.7], [0, 0.98], [-0.13, 0.7], [-0.17, 0.3]]);
    p.line(light(p.look, color, 0.4), 0.03, [0, 0.12], [0, 0.82]);
  }, side * 0.34);
};

/** Fruit, its spacing on the string, its length, and how far it swings out to both sides */
const CROPS: readonly { fruit: Fruit; step: number; long: number; splay: number }[] = [
  { fruit: chilli(({ red, orange }, roll) => (roll < 0.86 ? red : orange)), step: 0.3, long: 1.05, splay: 0.62 },
  { fruit: garlic, step: 0.62, long: 0.82, splay: 0.24 },
  { fruit: chilli(({ red }) => red), step: 0.27, long: 1, splay: 0.7 },
  { fruit: corn, step: 0.42, long: 1.12, splay: 0.2 },
  { fruit: mushroom, step: 0.6, long: 0.82, splay: 0.5 },
  { fruit: chilli(({ gold, orange, green }, roll) => (roll < 0.45 ? gold : roll < 0.75 ? orange : green)), step: 0.3, long: 0.98, splay: 0.6 },
  { fruit: herbs, step: 0.66, long: 1.12, splay: 0.16 },
  { fruit: onion, step: 0.6, long: 0.84, splay: 0.22 },
  { fruit: slice(({ orange }) => orange), step: 0.62, long: 0.78, splay: 0.3 },
  { fruit: persimmon, step: 0.56, long: 0.84, splay: 0.14 },
  { fruit: chilli(({ green, leaf }, roll) => (roll < 0.6 ? green : leaf), 1.15), step: 0.32, long: 0.9, splay: 0.55 },
  { fruit: tomato, step: 0.56, long: 0.74, splay: 0.3 },
  { fruit: marigold, step: 0.56, long: 0.72, splay: 0.2 },
  { fruit: fish, step: 0.36, long: 1.05, splay: 0.12 },
  { fruit: bayLeaves, step: 0.3, long: 0.86, splay: 0.4 },
];

/** Chillies come back again and again, the other crops take turns */
const cropAt = (index: number, roll: number) => (((index % 2) + 2) % 2 === 0 ? (roll < 0.75 ? CROPS[0] : roll < 0.9 ? CROPS[5] : CROPS[10]) : CROPS[1 + Math.floor(roll * (CROPS.length - 1))]);

/** The curve of a loose string: a catenary through both hooks that hangs `sag` below the line between them */
function hang(from: Dot, to: Dot, sag: number): (t: number) => Dot {
  const span = to[0] - from[0];
  let [low, high] = [span / 12, span * 60];
  for (let i = 0; i < 40; i++) {
    const a = (low + high) / 2;
    if (a * (Math.cosh(span / 2 / a) - 1) > sag) low = a;
    else high = a;
  }
  const a = (low + high) / 2;
  const top = a * Math.cosh(span / 2 / a);
  return (t) => [mix(from[0], to[0], t), mix(from[1], to[1], t) + top - a * Math.cosh((t - 0.5) * (span / a))];
}

interface Place {
  x: number;
  y: number;
  turn: number;
  size: number;
}

/** Hangs fruit along a string, with one soft shadow for all of it */
function garland(pen: Pen, larder: Larder, crop: (typeof CROPS)[number], string: readonly Dot[], places: readonly Place[], random: Rand) {
  const { ctx, look } = pen;
  ctx.fillStyle = withAlpha(look.ink, look.night ? 0.34 : 0.22);
  ctx.beginPath();
  for (const { x, y, turn, size } of places) {
    const [sx, sy] = [x - Math.sin(turn) * size * 0.55 + 0.014, y + Math.cos(turn) * size * 0.55 + 0.018];
    ctx.moveTo(sx, sy);
    ctx.ellipse(sx, sy, size * 0.24, size * 0.5, turn, 0, TAU);
  }
  ctx.fill();
  pen.curve(deep(look, larder.string, 0.5), 0.007, string);
  pen.curve(larder.string, 0.004, string);
  for (const { x, y, turn, size } of places) {
    const own = rolls(random, 2);
    pen.at(x, y, size, (p) => crop.fruit(p, larder, own), turn, false, 0.05);
  }
}

// ── The walls ─────────

interface House {
  plaster: string;
  brick: string;
  frame: string;
  shutter: string;
  room: string;
}

function brickPatch(pen: Pen, house: House, x: number, y: number, wide: number, tall: number, random: Rand) {
  const { look } = pen;
  const points = blobPoints(random, { x, y, rx: wide, ry: tall, points: 11, irregularity: 0.42 }).map(({ x: px, y: py }): Dot => [px, py]);
  const trace = (c: Ctx) => traceSmooth(c, points);
  const mortar = lerpColor(house.brick, look.pale, look.night ? 0.12 : 0.45);
  pen.form(mortar, trace, 0.007, deep(look, house.plaster, 0.3));
  pen.clip(trace, () => {
    const [bw, bh] = [0.046, 0.021];
    for (let row = Math.floor((y - tall * 1.5) / bh); row * bh < y + tall * 1.5; row++) for (let col = Math.floor((x - wide * 1.5) / bw) - 1; col * bw < x + wide * 1.5; col++) {
      const tone = random();
      pen.flat(tone < 0.3 ? deep(look, house.brick, 0.18) : tone > 0.75 ? light(look, house.brick, 0.18) : house.brick, (col + (row % 2 ? 0.5 : 0)) * bw, row * bh, bw - 0.005, bh - 0.004, 0.002);
    }
    // The plaster stands proud and throws a thin shadow
    pen.ctx.translate(0.004, 0.006);
    pen.stroke(withAlpha(look.ink, 0.3), 0.009, trace);
  });
  pen.ctx.save();
  pen.ctx.translate(-0.002, -0.003);
  pen.stroke(light(look, house.plaster, 0.5), 0.003, trace);
  pen.ctx.restore();
}

interface Opening {
  x: number;
  /** Lower edge */
  y: number;
  w: number;
  h: number;
  arched: boolean;
}

const openingPath = ({ x, y, w, h, arched }: Opening, more = 0) => (c: Ctx) => {
  const [half, top] = [w / 2 + more, y - h - more];
  c.moveTo(x - half, y + more * 0.4);
  if (arched) {
    c.lineTo(x - half, top + half);
    c.arc(x, top + half, half, Math.PI, TAU);
  } else {
    c.lineTo(x - half, top);
    c.lineTo(x + half, top);
  }
  c.lineTo(x + half, y + more * 0.4);
  c.closePath();
};

function shutters(pen: Pen, house: House, hole: Opening, own: readonly number[]) {
  const { look } = pen;
  const wide = hole.w * 0.5;
  for (const side of [-1, 1]) {
    if (own[0] < 0.12 && side > 0) continue;
    const drop = own[1] < 0.14 && side < 0 ? 0.09 : 0;
    pen.at(hole.x + side * (hole.w / 2 + 0.012), hole.y - hole.h, 1, (p) => {
      p.flat(withAlpha(look.ink, 0.2), 0.008, 0.01, wide, hole.h);
      p.box(house.shutter, 0, 0, wide, hole.h, 0.003);
      const slats = Math.round(hole.h / 0.019);
      for (const part of [0, 1]) {
        const [top, tall] = [0.012 + part * (hole.h / 2), hole.h / 2 - 0.02];
        p.flat(deep(look, house.shutter, 0.42), 0.01, top, wide - 0.02, tall);
        p.stroke(light(look, house.shutter, 0.2), 0.0065, (c) => {
          for (let i = 0; i < slats / 2 - 1; i++) {
            c.moveTo(0.013, top + 0.008 + i * 0.019);
            c.lineTo(wide - 0.013, top + 0.008 + i * 0.019);
          }
        });
      }
    }, side * drop, side < 0);
  }
}

/** Head and shoulders of somebody at the window */
function neighbour(pen: Pen, x: number, y: number, size: number, own: readonly number[]) {
  const { look } = pen;
  const top = pick(look.brights, own[0]);
  const skin = distinct(top, [pick(look.skins, own[1]), ...look.skins], 60);
  pen.at(x, y, size, (p) => {
    p.blob(top, [[-0.15, 0.2], [-0.13, -0.02], [0, -0.07], [0.13, -0.02], [0.15, 0.2]]);
    p.limb(skin, [[0, -0.03], [0, -0.1]], [0.028, 0.026]);
    p.at(0, -0.15, 1, (q) => drawHead(q, { skin, hair: distinct(skin, [pick(look.hairs, own[2]), ...look.hairs], 50), top, low: top, trim: top, shoe: top, skirt: false, style: Math.floor(own[3] * 7) }, own[4] < 0.33 ? -1 : own[4] < 0.66 ? 1 : 0));
    for (const side of [-1, 1]) {
      p.limb(top, [[side * 0.13, 0.03], [side * 0.17, 0.13], [side * 0.02, 0.15]], [0.034, 0.03, 0.026]);
      p.ball(skin, side * 0.01, 0.152, 0.024, 0.021);
    }
  }, 0, false, 0.02);
}

/** A cat; its feet are at y = 0 and it is about one unit long */
function cat(pen: Pen, coat: string, pose: number) {
  const { look } = pen;
  const mark = distinct(coat, [deep(look, coat, 0.35), light(look, coat, 0.45)], 40);
  const eye = contrastingColor(coat, [look.ink, look.pale], 2.5);
  const head = (x: number, y: number, asleep: boolean) => pen.at(x, y, 1, (p) => {
    for (const side of [-1, 1]) p.poly(coat, [[side * 0.03, -0.09], [side * 0.15, -0.24], [side * 0.16, -0.03]]);
    p.ball(coat, 0, 0, 0.17, 0.145);
    for (const side of [-1, 1]) {
      if (asleep) p.arc(eye, 0.018, side * 0.07, -0.02, 0.035, 0.1 * Math.PI, 0.9 * Math.PI);
      else p.disc(eye, side * 0.07, -0.015, 0.02, 0.028);
      p.line(eye, 0.01, [side * 0.09, 0.05], [side * 0.22, 0.035]);
    }
    p.disc(near(look, 350, 0.6), 0, 0.035, 0.022, 0.016);
  });
  if (pose < 0.36) {
    // Walks with its tail up
    pen.limb(coat, [[-0.4, -0.3], [-0.56, -0.5], [-0.5, -0.74], [-0.38, -0.78]], [0.05, 0.045, 0.04, 0.03]);
    for (const [x, far] of [[-0.3, 1], [0.18, 1], [-0.38, 0], [0.28, 0]]) pen.limb(far ? deep(look, coat, 0.2) : coat, [[x, -0.25], [x + (far ? 0.07 : -0.03), -0.03]], [0.06, 0.04]);
    pen.blob(coat, [[-0.44, -0.3], [-0.3, -0.43], [0.1, -0.4], [0.34, -0.42], [0.36, -0.22], [0, -0.17], [-0.38, -0.17]]);
    for (const x of [-0.2, -0.06, 0.08]) pen.line(mark, 0.035, [x, -0.4], [x + 0.02, -0.29]);
    head(0.42, -0.48, false);
  } else if (pose < 0.7) {
    // Sits
    pen.limb(coat, [[0.1, -0.06], [0.34, -0.03], [0.4, -0.16]], [0.05, 0.045, 0.03]);
    pen.blob(coat, [[-0.2, 0], [-0.24, -0.2], [-0.12, -0.5], [0.08, -0.5], [0.22, -0.2], [0.2, 0]]);
    pen.disc(light(look, coat, 0.4), -0.03, -0.22, 0.08, 0.15);
    pen.line(mark, 0.025, [-0.05, -0.02], [-0.05, -0.12]);
    head(-0.02, -0.6, false);
  } else {
    // Sleeps with one paw over the edge
    pen.blob(coat, [[-0.46, 0], [-0.42, -0.2], [-0.1, -0.3], [0.24, -0.24], [0.42, -0.02]]);
    for (const x of [-0.24, -0.1, 0.04]) pen.line(mark, 0.035, [x, -0.27], [x + 0.03, -0.15]);
    pen.limb(coat, [[-0.42, -0.06], [-0.54, 0.04], [-0.5, 0.26]], [0.05, 0.045, 0.03]);
    head(0.32, -0.12, true);
    pen.limb(coat, [[0.16, -0.04], [0.19, 0.16]], [0.05, 0.045]);
  }
}

function flowerBox(pen: Pen, larder: Larder, x: number, y: number, wide: number, own: readonly number[]) {
  const { look } = pen;
  const bloom = pick([larder.red, larder.gold, larder.purple, larder.orange], own[0]);
  const n = Math.round(wide / 0.022);
  for (let i = 0; i < n; i++) {
    const px = x - wide / 2 + (i + 0.5) * (wide / n);
    const tall = 0.026 + ((i * 7) % 5) * 0.004;
    pen.disc(i % 2 ? larder.leaf : larder.green, px, y - tall * 0.5, 0.014, 0.018);
    if (i % 2 === 0) {
      for (let k = 0; k < 5; k++) pen.disc(bloom, ...polar(0.0075, k * 1.257, px, y - tall - 0.008), 0.0062);
      pen.disc(look.pale, px, y - tall - 0.008, 0.004);
    }
  }
  pen.box(near(look, 18, 0.5), x - wide / 2, y - 0.012, wide, 0.034, 0.004);
}

function balcony(pen: Pen, house: House, x: number, y: number, wide: number) {
  const { look } = pen;
  const iron = lerpColor(look.ink, house.shutter, 0.18);
  const top = y - 0.105;
  const curl = wide / Math.round(wide / 0.042);
  const railing = (c: Ctx) => {
    for (let gx = x - wide / 2; gx < x + wide / 2 + 0.001; gx += curl) {
      c.moveTo(gx, top);
      c.lineTo(gx, y);
      if (gx + curl > x + wide / 2 + 0.001) continue;
      c.moveTo(gx + curl / 2 + 0.011, top + 0.035);
      c.ellipse(gx + curl / 2, top + 0.035, 0.011, 0.017, 0, 0, TAU);
      c.moveTo(gx, y - 0.018);
      c.quadraticCurveTo(gx + curl / 2, y - 0.055, gx + curl, y - 0.018);
    }
    c.moveTo(x - wide / 2 - 0.006, top);
    c.lineTo(x + wide / 2 + 0.006, top);
  };
  pen.stroke(withAlpha(look.pale, 0.35), 0.0085, railing);
  pen.stroke(iron, 0.005, railing);
  pen.line(iron, 0.01, [x - wide / 2 - 0.006, top], [x + wide / 2 + 0.006, top]);
  pen.flat(withAlpha(look.ink, 0.22), x - wide / 2, y + 0.02, wide, 0.022);
  pen.box(light(look, house.plaster, 0.35), x - wide / 2 - 0.018, y - 0.004, wide + 0.036, 0.026, 0.004);
  for (const side of [-1, 1]) pen.blob(light(look, house.plaster, 0.2), [[x + side * wide * 0.4 - 0.012, y + 0.022], [x + side * wide * 0.4 + 0.012, y + 0.022], [x + side * wide * 0.4 + 0.008, y + 0.048], [x + side * wide * 0.4 - 0.008, y + 0.048]]);
}

/** The cook sleeps in a hammock between two hooks */
function hammock(pen: Pen, larder: Larder, string: (t: number) => Dot, own: readonly number[]) {
  const { look } = pen;
  const cloth = distinct(larder.red, [pick(look.brights, own[0]), pick(look.brights, own[1]), look.pale], 90);
  const trim = distinct(cloth, [look.pale, look.ink, larder.gold]);
  const line = Array.from({ length: 17 }, (_, i) => string(i / 16));
  const inner = line.slice(3, 14);
  const [middleX, middleY] = string(0.5);
  pen.ctx.save();
  pen.ctx.translate(0.016, 0.03);
  pen.stroke(withAlpha(look.ink, 0.22), 0.07, (c) => traceSmooth(c, inner, false));
  pen.ctx.restore();
  for (const end of [line.slice(0, 4), line.slice(13)]) for (const more of [-0.018, 0, 0.018]) pen.line(larder.string, 0.004, end[0] === line[0] ? end[0] : end[3], [(end[0] === line[0] ? end[3] : end[0])[0], (end[0] === line[0] ? end[3] : end[0])[1] + more]);
  const lower = inner.map(([x, y], i): Dot => [x, y + 0.085 * Math.sin(((i + 0.6) / 11.2) * Math.PI) ** 0.6]);
  const skin = pick(look.skins, own[2]);
  const coat = look.pale;
  // Feet at one end, the head on a pillow at the other
  const [headX, headY] = string(0.27);
  const [feetX, feetY] = string(0.76);
  for (const more of [0, 0.03]) pen.at(feetX + more, feetY - 0.012, 0.3, (p) => {
    p.limb(distinct(cloth, [look.ink, look.pale]), [[-0.14, 0.03], [0.02, -0.06]], [0.05, 0.045]);
    p.blob(skin, [[0.0, -0.05], [0.0, -0.16], [0.04, -0.2], [0.09, -0.16], [0.07, -0.04]]);
  });
  pen.blob(coat, [[headX + 0.03, headY + 0.03], [headX + 0.06, headY - 0.03], [middleX, middleY - 0.055], [feetX - 0.04, feetY - 0.025], [feetX - 0.02, feetY + 0.03], [middleX, middleY + 0.04]]);
  pen.form(trim, (c) => {
    c.moveTo(middleX - 0.03, middleY - 0.05);
    c.quadraticCurveTo(middleX + 0.03, middleY - 0.062, middleX + 0.07, middleY - 0.034);
    c.lineTo(middleX + 0.06, middleY + 0.05);
    c.lineTo(middleX - 0.04, middleY + 0.05);
    c.closePath();
  });
  pen.at(headX + 0.012, headY - 0.028, 0.5, (p) => {
    p.ball(light(look, trim, 0.4), -0.05, 0.05, 0.13, 0.07, 0.3);
    p.ball(skin, 0, 0, 0.085, 0.078, 0.5);
    p.arc(look.ink, 0.011, 0.028, -0.005, 0.02, 0.35 * Math.PI, 1.15 * Math.PI);
    p.curve(pick(look.hairs, own[3]), 0.028, [[0.02, 0.045], [0.055, 0.03], [0.08, 0.0]]);
    p.disc(near(look, 8, 0.62), 0.068, 0.015, 0.018);
    // Tall hat, pulled over the forehead
    p.box(coat, -0.12, -0.11, 0.07, 0.17, 0.02);
    p.blob(coat, [[-0.12, -0.1], [-0.2, -0.17], [-0.28, -0.12], [-0.3, 0], [-0.24, 0.1], [-0.14, 0.09]]);
  }, 0.25, false, 0.022);
  pen.form(cloth, (c) => {
    for (const point of inner) c.lineTo(...point);
    for (const point of [...lower].reverse()) c.lineTo(...point);
    c.closePath();
  });
  for (const at of [0.35, 0.65]) pen.curve(trim, 0.007, inner.map((point, i): Dot => between(point, lower[i], at)));
  // One arm hangs down with a spoon
  const [armX, armY] = string(0.4);
  pen.limb(coat, [[armX, armY - 0.012], [armX - 0.012, armY + 0.05]], [0.015, 0.012]);
  pen.limb(skin, [[armX - 0.012, armY + 0.05], [armX - 0.008, armY + 0.105]], [0.009, 0.008]);
  pen.line(larder.brown, 0.009, [armX - 0.028, armY + 0.1], [armX + 0.03, armY + 0.135]);
  pen.ball(larder.brown, armX + 0.04, armY + 0.141, 0.016, 0.011, 0.5);
}

// scheme-mode: semantic — bg tints the plaster, hues pick the crops, brights paint shutters and clothes
export const chilliGarlandWalls: PatternGenerator = {
  name: 'chilli-garland-walls',
  displayName: 'Chilli Garland Walls',
  description:
    'Strings of red chillies, garlic, corn, mushrooms, herbs and orange slices hang in swags to dry on old house walls with worn plaster, brick, shutters and balconies. Cats, ladders and a cook asleep in a hammock. Harvest, kitchen.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const garlandSize = getParam(options, paramDefs, 'garlandSize');
    const harvest = getParam(options, paramDefs, 'harvest');
    const wallLife = getParam(options, paramDefs, 'wallLife');
    const granularity = getParam(options, paramDefs, 'granularity');
    const scene = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const { width, height } = options;

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights, single } = look;
    const larder: Larder = {
      red: single ? lerpColor(ink, pale, night ? 0.9 : 0.05) : near(look, 3, night ? 0.6 : 0.42),
      orange: near(look, 22, night ? 0.72 : 0.6),
      gold: near(look, 47, night ? 0.84 : 0.74),
      green: near(look, 110, night ? 0.68 : 0.5),
      leaf: near(look, 140, night ? 0.5 : 0.34),
      bulb: lerpColor(pale, near(look, 30, 0.7), 0.08),
      brown: near(look, 24, night ? 0.52 : 0.38),
      purple: near(look, 300, night ? 0.6 : 0.4),
      string: near(look, 36, 0.7),
    };

    // Everything shrinks more slowly than the control grows and stops at a few pixels.
    const over = getOversampleScale(options);
    const short = Math.min(width, height) / over;
    const unit = Math.max(short / (granularity > 1 ? granularity ** 0.62 : granularity), Math.min(short, 70));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0036);

    // ── Houses stand side by side; storeys run through all of them
    const storey = 0.56;
    const lot = 0.78;
    const [slideX, slideY] = [(scene[0] - 0.5) * lot, (scene[1] - 0.5) * storey];
    const edgeOf = (col: number) => (col + (place(1, col)() - 0.5) * 0.24) * lot + slideX;
    const topOf = (row: number) => row * storey + slideY;
    const cols = [Math.floor((-w - slideX) / lot) - 2, Math.ceil((w - slideX) / lot) + 1];
    const rows = [Math.floor((-h - slideY) / storey) - 1, Math.ceil((h - slideY) / storey)];
    const tint = Math.floor(scene[2] * brights.length);
    const houseOf = (col: number, row: number): House => {
      const own = rolls(place(2, col), 4);
      const paint = brights[(((col * 2 + tint) % brights.length) + brights.length) % brights.length];
      const plaster = single
        ? lerpColor(bg, night ? pale : ink, [0.12, 0.24, 0.18][((col % 3) + 3) % 3])
        : night
          ? lerpColor(bg, paint, 0.27)
          : lerpColor(pale, light(look, paint, 0.25), 0.4);
      const theirs = rolls(place(3, col, row), 2);
      const shutter = distinct(plaster, [pick(brights, own[1]), pick(brights, own[2]), ...brights], 95);
      return { plaster, brick: lerpColor(near(look, 14, night ? 0.36 : 0.55), plaster, 0.25), shutter: theirs[0] < 0.12 ? distinct(plaster, [pick(brights, theirs[1])], 95) : shutter, frame: night ? lerpColor(pale, plaster, 0.2) : pale, room: night ? lerpColor(near(look, 45, 0.75), plaster, 0.15) : lerpColor(ink, near(look, 210, 0.35), 0.45) };
    };

    const sills: { x: number; y: number; w: number; own: number[] }[] = [];
    for (let col = cols[0]; col <= cols[1]; col++) {
      const [left, right] = [edgeOf(col), edgeOf(col + 1)];
      if (right < -w || left > w) continue;
      for (let row = rows[0]; row <= rows[1]; row++) {
        const y = topOf(row);
        const house = houseOf(col, row);
        const random = place(4, col, row);
        pen.flat(house.plaster, left, y, right - left + 0.002, storey + 0.002);
        // Stains and cracks
        pen.flat(withAlpha(ink, night ? 0.16 : 0.06), left, y, right - left, 0.07);
        for (let k = 0; k < 4; k++) {
          const [px, py, r] = [random(), random(), random()];
          const [sx, sy] = [mix(left + 0.08, right - 0.14, px), y + 0.08 + py * (storey - 0.14)];
          // Marks of the trowel
          pen.stroke(k % 2 ? deep(look, house.plaster, 0.09) : light(look, house.plaster, 0.22), 0.004, (c) => {
            for (let s = 0; s < 3; s++) {
              c.moveTo(sx + s * 0.012, sy + s * 0.011);
              c.quadraticCurveTo(sx + 0.03 + r * 0.02, sy + s * 0.011 - 0.006, sx + 0.05 + r * 0.03 + s * 0.008, sy + s * 0.011);
            }
          });
        }
        pen.stroke(deep(look, house.plaster, 0.25), 0.0025, (c) => {
          for (let k = 0; k < 2; k++) {
            let [px, py] = [mix(left + 0.05, right - 0.05, random()), y + random() * storey * 0.6];
            c.moveTo(px, py);
            for (let s = 0; s < 4; s++) {
              px += (random() - 0.5) * 0.05;
              py += 0.012 + random() * 0.022;
              c.lineTo(px, py);
            }
          }
        });
        pen.clip((c) => c.rect(left, y, right - left, storey), () => {
          for (let k = 0; k < 2; k++) {
            const [px, py, r] = [random(), random(), random()];
            const patch = forkRand(random);
            if (k && r < 0.45) continue;
            brickPatch(pen, house, k ? (px < 0.5 ? left : right) : mix(left + 0.06, right - 0.06, px), y + 0.1 + py * (storey - 0.14), 0.05 + r * 0.07, 0.035 + r * 0.045, patch);
          }
        });
        // Stones at the corner between two houses
        for (let k = 0; k < 9; k++) {
          const wide = k % 2 ? 0.05 : 0.034;
          pen.box(light(look, house.plaster, night ? 0.14 : 0.45), left - 0.004, y + 0.03 + k * 0.0585, wide, 0.054, 0.004, 0.0025);
        }

        // Windows, or a door with a balcony
        const slots = right - left > 0.84 ? 2 : 1 + (random() < 0.72 ? 1 : 0);
        for (let slot = 0; slot < 2; slot++) {
          const own = rolls(random, 14);
          if (slot >= slots) continue;
          const x = mix(left + 0.05, right, slots === 1 ? 0.5 + (own[0] - 0.5) * 0.16 : 0.27 + slot * 0.48);
          const door = own[1] < 0.3;
          const hole: Opening = { x, y: y + (door ? storey - 0.035 : storey - 0.13), w: door ? 0.16 : 0.135 + own[2] * 0.02, h: door ? 0.35 : 0.235, arched: own[3] < 0.4 };
          if (hole.x < -w - 0.3 || hole.x > w + 0.3) continue;
          if (!hole.arched) shutters(pen, house, hole, own.slice(4));
          pen.form(house.frame, openingPath(hole, 0.02));
          pen.form(house.room, openingPath(hole), 0.004);
          pen.clip(openingPath(hole), () => {
            const [half, top] = [hole.w / 2, hole.y - hole.h];
            if (own[6] < 0.45) for (const side of [-1, 1]) {
              // Curtains
              const lace = lerpColor(pale, house.shutter, own[7] < 0.5 ? 0.1 : 0.5);
              pen.blob(lace, [[x + side * half, top - 0.02], [x + side * 0.012, top - 0.02], [x + side * half * 0.5, top + hole.h * 0.42], [x + side * half * 0.75, hole.y + 0.02], [x + side * half * 1.1, hole.y + 0.02]]);
            }
            if (own[8] < wallLife * 0.62) neighbour(pen, x + (own[9] - 0.5) * 0.02, hole.y - (door ? 0.13 : 0.036), 0.27, own.slice(9));
          });
          if (own[8] >= wallLife * 0.62) pen.stroke(house.frame, 0.009, (c) => {
            c.moveTo(x, hole.y);
            c.lineTo(x, hole.y - hole.h);
            c.moveTo(x - hole.w / 2, hole.y - hole.h * 0.52);
            c.lineTo(x + hole.w / 2, hole.y - hole.h * 0.52);
          });
          if (door) balcony(pen, house, x, y + storey - 0.03, 0.34);
          else {
            pen.box(house.frame, x - hole.w / 2 - 0.03, hole.y, hole.w + 0.06, 0.02, 0.003);
            if (own[10] < 0.42) flowerBox(pen, larder, x, hole.y - 0.006, hole.w * 0.98, own.slice(11));
            else if (own[8] >= wallLife * 0.62) sills.push({ x, y: hole.y, w: hole.w, own: own.slice(8) });
          }
        }
      }
    }

    // ── Ledges between the storeys, with cats, pots and baskets
    const coats = [ink, lerpColor(ink, pale, 0.9), near(look, 26, night ? 0.66 : 0.55), lerpColor(ink, pale, 0.5)];
    for (let row = rows[0]; row <= rows[1] + 1; row++) {
      const y = topOf(row);
      const stone = night ? lerpColor(bg, pale, 0.34) : lerpColor(pale, ink, 0.16);
      pen.flat(withAlpha(ink, night ? 0.4 : 0.2), -w, y + 0.01, w * 2, 0.022);
      pen.flat(deep(look, stone, 0.55), -w, y - 0.019, w * 2, 0.036);
      pen.flat(stone, -w, y - 0.016, w * 2, 0.022);
      pen.flat(light(look, stone, 0.5), -w, y - 0.016, w * 2, 0.007);
      pen.stroke(deep(look, stone, 0.5), 0.0022, (c) => {
        for (let k = Math.floor(-w / 0.17); k * 0.17 < w; k++) {
          c.moveTo(k * 0.17, y - 0.016);
          c.lineTo(k * 0.17, y + 0.006);
        }
      });
      const step = 0.27;
      for (let k = Math.floor((-w - slideX) / step) - 1; k * step + slideX < w + step; k++) {
        const own = rolls(place(5, row, k), 8);
        const x = (k + 0.2 + own[0] * 0.6) * step + slideX;
        if (own[1] > 0.3 + wallLife * 0.5) continue;
        if (own[2] < 0.36) pen.at(x, y - 0.017, 0.12, (p) => cat(p, distinct(houseOf(0, row).plaster, [pick(coats, own[3]), ...coats], 90), own[4]), 0, own[5] < 0.5, 0.034);
        else if (own[2] < 0.7) {
          // A basket of chillies
          pen.at(x, y - 0.017, 0.085, (p) => {
            for (let i = 0; i < 7; i++) p.at(-0.42 + i * 0.14, -0.5 - (i % 2) * 0.1, 0.5, (q) => CROPS[own[6] < 0.6 ? 0 : 5].fruit(q, larder, [((i * 3) % 7) / 7, (i % 3) / 2]), 2.3 + i * 0.28);
            const straw = near(look, 38, night ? 0.6 : 0.64);
            p.poly(straw, [[-0.62, -0.52], [0.62, -0.52], [0.46, 0], [-0.46, 0]]);
            p.stroke(deep(look, straw, 0.35), 0.035, (c) => {
              for (let i = -3; i <= 3; i++) {
                c.moveTo(i * 0.16, -0.5);
                c.lineTo(i * 0.13, -0.02);
              }
              for (const d of [-0.35, -0.18]) {
                c.moveTo(-0.56, d);
                c.lineTo(0.56, d);
              }
            });
            p.line(straw, 0.09, [-0.62, -0.52], [0.62, -0.52]);
          }, 0, false, 0.05);
        } else {
          // A potted plant
          pen.at(x, y - 0.017, 0.1, (p) => {
            for (let i = 0; i < 6; i++) p.at(0, -0.4, 1, (q) => q.blob(i % 2 ? larder.leaf : larder.green, [[0, 0], [0.13, -0.3], [0, -0.72], [-0.13, -0.3]]), (i - 2.5) * 0.42);
            p.poly(near(look, 16, 0.52), [[-0.28, -0.42], [0.28, -0.42], [0.2, 0], [-0.2, 0]]);
            p.box(near(look, 16, 0.6), -0.32, -0.5, 0.64, 0.12, 0.03);
          }, 0, false, 0.045);
        }
      }
    }
    for (const { x, y, own } of sills) if (own[3] < wallLife * 0.7) pen.at(x, y, 0.115, (p) => cat(p, distinct(houseOf(0, 0).room, [pick(coats, own[4]), ...coats], 100), own[5] < 0.5 ? 0.8 : 0.5), 0, own[1] < 0.5, 0.036);

    // ── Garlands from hook to hook under every ledge
    const long = 0.077 * garlandSize;
    const span = 0.36;
    const shiftOf = (row: number) => place(6, row)() * span;
    const hookOf = (row: number, k: number): Dot => {
      const own = place(7, row, k);
      return [(k + (own() - 0.5) * 0.3) * span + shiftOf(row), topOf(row) + 0.026 + own() * 0.02];
    };
    for (let row = rows[0]; row <= rows[1]; row++) {
      if (topOf(row) > h || topOf(row) + storey < -h) continue;
      const first = Math.floor((-w - shiftOf(row)) / span) - 1;
      for (let k = first; k * span + shiftOf(row) < w + span; k++) {
        const [from, to] = [hookOf(row, k), hookOf(row, k + 1)];
        const random = place(8, row, k);
        const own = rolls(random, 12);
        const [stringA, stringB, bunch] = [forkRand(random), forkRand(random), forkRand(random)];
        if (to[0] < -w - 0.05 || from[0] > w + 0.05) continue;
        const strand = (sag: number, crop: (typeof CROPS)[number], size: number, pattern: Rand) => {
          const curve = hang(from, to, sag);
          const string = Array.from({ length: 25 }, (_, i) => curve(i / 24));
          const lengths = [0];
          for (let i = 1; i < string.length; i++) lengths.push(lengths[i - 1] + Math.hypot(string[i][0] - string[i - 1][0], string[i][1] - string[i - 1][1]));
          const total = lengths[24];
          const count = Math.max(3, Math.round(total / (crop.step * size)));
          const places: Place[] = [];
          let segment = 1;
          for (let i = 0; i < count; i++) {
            const at = ((i + 0.5) / count) * total;
            while (segment < 24 && lengths[segment] < at) segment++;
            const [x, y] = between(string[segment - 1], string[segment], (at - lengths[segment - 1]) / (lengths[segment] - lengths[segment - 1]));
            places.push({ x, y, turn: (i % 2 ? 1 : -1) * crop.splay * (0.45 + pattern() * 0.7) + (pattern() - 0.5) * 0.2, size: size * (0.88 + pattern() * 0.24) });
          }
          garland(pen, larder, crop, string, places, pattern);
        };
        const swing = (((k + row * 2) % 4) + 4) % 4 === 1 && own[0] < 0.12 + wallLife * 0.34;
        if (swing) hammock(pen, larder, hang([from[0], from[1] + 0.05], [to[0], to[1] + 0.05], 0.13), own.slice(1));
        else {
          const sag = 0.13 + own[1] * 0.07;
          if (own[2] < 0.35 + harvest * 0.65) strand(sag + (own[3] < harvest ? 0.045 : 0), cropAt(k + row, own[4]), long * 1.12, stringA);
          if (own[3] < harvest) strand(sag * 0.4, cropAt(k + row + 1, own[5]), long * 0.8, stringB);
        }
        // A long bunch from the hook itself
        if (own[6] < 0.25 + harvest * 0.55) {
          const crop = own[7] < 0.5 ? CROPS[2] : pick([CROPS[1], CROPS[3], CROPS[6], CROPS[7], CROPS[5], CROPS[14]], own[8]);
          const tall = 0.15 + own[9] * 0.13;
          const count = Math.round(tall / (long * crop.step * 0.62));
          const places = Array.from({ length: count }, (_, i): Place => ({ x: from[0] + (i % 2 ? 1 : -1) * 0.004, y: from[1] + 0.012 + (i / count) * tall, turn: (i % 2 ? 1 : -1) * (0.3 + crop.splay * 0.8) * (1 - (i / count) * 0.55) + (bunch() - 0.5) * 0.25, size: long * (0.9 + bunch() * 0.25) }));
          garland(pen, larder, crop, [from, [from[0], from[1] + tall]], places, bunch);
        }
        pen.disc(withAlpha(ink, 0.3), from[0] + 0.004, from[1] - 0.001, 0.011);
        pen.ball(near(look, 40, 0.55), from[0], from[1] - 0.004, 0.009, 0.009, 0, 0.004);
      }
    }

    // ── Ladders, with somebody who hangs up the next string
    const step = 1.02;
    for (let row = rows[0]; row <= rows[1]; row++) for (let k = Math.floor(-w / step) - 1; k * step < w + step; k++) {
      const own = rolls(place(9, row, k), 9);
      if (own[0] > wallLife * 0.42) continue;
      const [x, y] = [(k + own[1]) * step, topOf(row + 1) - 0.017];
      const flip = own[2] < 0.5;
      const timber = near(look, 34, night ? 0.66 : 0.6);
      pen.at(x, y, 1, (p) => {
        const rail = (dx: number, t: number): Dot => [dx + t * 0.12, -t * 0.47];
        p.ctx.save();
        p.ctx.translate(0.018, 0.012);
        for (const dx of [-0.034, 0.034]) p.line(withAlpha(ink, 0.2), 0.011, rail(dx, 0), rail(dx, 1));
        p.ctx.restore();
        for (const dx of [-0.034, 0.034]) p.line(deep(look, timber, 0.65), 0.014, rail(dx, 0), rail(dx, 1));
        for (let i = 1; i < 11; i++) {
          p.line(deep(look, timber, 0.65), 0.012, rail(-0.034, i / 11), rail(0.034, i / 11));
          p.line(timber, 0.007, rail(-0.034, i / 11), rail(0.034, i / 11));
        }
        for (const dx of [-0.034, 0.034]) p.line(timber, 0.0085, rail(dx, 0), rail(dx, 1));
        const top = distinct(houseOf(0, row).plaster, [pick(brights, own[3]), pick(brights, own[4]), ink], 90);
        const skin = distinct(top, [pick(look.skins, own[5]), ...look.skins], 60);
        const [px, py] = rail(0, 0.36);
        p.at(px - 0.012, py, 0.27, (q) => drawPerson(q, { top, skin, hair: distinct(skin, [pick(look.hairs, own[6]), ...look.hairs], 50), low: distinct(top, [ink, pale, pick(brights, own[4])]), trim: larder.gold, shoe: ink, skirt: own[7] < 0.4, style: Math.floor(own[8] * 6) }, {
          hip: [-0.03, -0.5], neck: [0.04, -0.8], face: 1,
          legs: [[[0.0, -0.26], [-0.04, -0.03]], [[0.12, -0.36], [0.07, -0.17]]],
          arms: [[[0.16, -0.72], [0.24, -0.6]], [[0.17, -0.95], [0.22, -1.14]]],
        }), 0, false, 0.018);
        const [hx, hy] = [px - 0.012 + 0.22 * 0.27, py - 1.14 * 0.27];
        for (let i = 0; i < 7; i++) p.at(hx + (i % 2 ? 0.003 : -0.003), hy + i * 0.012, long * 0.85, (q) => CROPS[0].fruit(q, larder, [i / 9, (i % 3) / 2]), (i % 2 ? 1 : -1) * 0.5, false, 0.05);
      }, 0, flip);
    }
    ctx.restore();
  },
};
