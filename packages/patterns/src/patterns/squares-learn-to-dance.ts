import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'squareSize', label: 'Square Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'daring', label: 'Daring (stiff to wild)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'class', label: 'Class (few to many)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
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
}

// ── Dancers. The side of a square is one, the floor is at y = 0. ─────────

/** Where a foot is, and where its toe points: 0 right, π left, the sole below */
type Foot = readonly [number, number, number];
interface Step {
  /** Middle of the body, and its turn */
  body: Dot;
  turn: number;
  /** Left first */
  feet: readonly [Foot, Foot];
  hands: readonly [Dot, Dot];
  /** How far knees and elbows bend out, as a share of the way */
  knees?: readonly [number, number];
  elbows?: readonly [number, number];
  /** Room to the left and right of the middle */
  room?: number;
  /** Quiet lines that show the movement */
  trail?: (pen: Pen, tone: string) => void;
}
const [RIGHT, LEFT] = [0, Math.PI];
const arcs = (pen: Pen, tone: string, x: number, y: number, r: number, from: number, to: number, count = 2) => {
  for (let i = 0; i < count; i++) pen.arc(tone, 0.028, x, y, r + i * 0.13, from + i * 0.08, to - i * 0.08);
};
const ghost = (pen: Pen, tone: string, x: number, y: number, turn: number) => pen.at(x, y, 1, (p) => p.stroke(tone, 0.028, (c) => c.rect(-0.5, -0.5, 1, 1)), turn);
const spin = (pen: Pen, tone: string, x: number, y: number, rx: number, ry: number) => {
  for (const [i, from] of [0.2, Math.PI + 0.2].entries()) pen.stroke(tone, 0.028, (c) => c.ellipse(x, y, rx * (1 - i * 0.12), ry * (1 - i * 0.12), 0, from, from + 2.3));
};

/** From stiff to wild */
const STEPS: readonly Step[] = [
  { body: [0, -1.12], turn: 0, feet: [[-0.2, 0, LEFT], [0.2, 0, RIGHT]], hands: [[-0.6, -0.72], [0.6, -0.72]], room: 0.68 },
  { body: [0, -1.12], turn: 0, feet: [[-0.13, 0, LEFT], [0.13, 0, RIGHT]], hands: [[-0.6, -0.74], [0.6, -0.74]], room: 0.68 },
  // First bend of the knees
  { body: [0, -0.94], turn: 0, feet: [[-0.3, 0, LEFT], [0.3, 0, RIGHT]], hands: [[-0.76, -0.62], [0.76, -0.62]], knees: [0.3, -0.3], elbows: [0.2, -0.2], room: 0.8 },
  // Heel forward
  { body: [-0.03, -1.12], turn: -0.05, feet: [[-0.2, 0, LEFT], [0.52, -0.03, -0.55]], hands: [[-0.72, -0.85], [0.7, -0.95]], elbows: [0.28, -0.3], room: 0.86 },
  // Hands up
  { body: [0, -1.12], turn: 0.05, feet: [[-0.2, 0, LEFT], [0.22, 0, RIGHT]], hands: [[-0.52, -1.92], [0.56, -1.9]], elbows: [0.24, -0.24], room: 0.8 },
  // The first one that dares to tilt
  { body: [0.04, -1.16], turn: 0.2, feet: [[-0.12, 0, LEFT], [0.62, -0.32, -0.3]], hands: [[-0.8, -1.42], [0.86, -0.96]], elbows: [0.14, 0.14], room: 0.95, trail: (p, t) => arcs(p, t, 0.04, -1.16, 0.86, -2.6, -1.9) },
  // One arm to the sky
  { body: [0, -1.12], turn: -0.16, feet: [[-0.42, 0, LEFT], [0.26, 0, RIGHT]], hands: [[-0.7, -0.62], [0.74, -2.0]], knees: [0.18, 0], elbows: [-0.32, 0], room: 0.95, trail: (p, t) => arcs(p, t, 0, -1.12, 0.92, -2.4, -1.75) },
  // High kick
  { body: [-0.1, -1.15], turn: -0.3, feet: [[-0.1, 0, LEFT], [0.92, -1.12, -1.2]], hands: [[-0.86, -1.5], [0.5, -1.98]], elbows: [0.12, 0.2], room: 1.1, trail: (p, t) => arcs(p, t, 0, -0.75, 1.0, -0.05, 0.75) },
  // On tiptoe
  { body: [0, -1.3], turn: 0.12, feet: [[-0.16, 0, 1.25], [0.12, -0.4, 0.6]], hands: [[-0.86, -1.34], [0.86, -1.5]], knees: [0, -0.4], elbows: [-0.2, 0.2], room: 0.95, trail: (p, t) => spin(p, t, 0, -0.16, 0.6, 0.13) },
  // It rolls
  { body: [0.1, -0.68], turn: 0.62, feet: [[-0.6, -0.12, 2.6], [-0.42, -1.4, 3.9]], hands: [[0.72, -0.02], [0.86, -1.2]], elbows: [0.2, -0.2], room: 1.2, trail: (p, t) => {
    ghost(p, t, -0.62, -0.62, 0.3);
    ghost(p, t, -1.1, -0.5, 0);
  } },
  // Leaning back under an invisible stick
  { body: [-0.1, -0.86], turn: -0.86, feet: [[0.12, 0, RIGHT], [0.52, 0, RIGHT]], hands: [[-1.05, -0.72], [-0.32, -1.86]], knees: [-0.42, -0.42], elbows: [0.1, 0.1], room: 1.15 },
  // A diamond that turns on one toe
  { body: [0, -1.42], turn: Math.PI / 4, feet: [[0, 0, 1.45], [0.36, -0.52, 2.3]], hands: [[-0.16, -2.5], [0.16, -2.5]], knees: [0, -0.5], elbows: [0.34, -0.34], room: 0.98, trail: (p, t) => spin(p, t, 0, -1.42, 1.02, 0.24) },
  // Cartwheel
  { body: [0, -1.12], turn: 2.6, feet: [[0.72, -1.9, -0.9], [-0.42, -2.02, -2.4]], hands: [[0.48, -0.04], [-0.3, -0.02]], room: 1.1, trail: (p, t) => arcs(p, t, 0, -1.1, 1.08, 2.75, 3.75) },
  // A leap with both legs apart
  { body: [0, -1.62], turn: -0.12, feet: [[-1.04, -1.12, 2.8], [1.04, -1.3, -0.35]], hands: [[-0.7, -2.3], [0.8, -2.36]], elbows: [0.12, -0.12], room: 1.3, trail: (p, t) => {
    for (const x of [-0.3, 0, 0.3]) p.line(t, 0.028, [x, -0.72], [x, -0.42 + Math.abs(x) * 0.3]);
  } },
  // Heels together in the air
  { body: [0.1, -1.62], turn: 0.34, feet: [[-0.62, -0.72, 2.2], [-0.42, -0.62, -0.7]], hands: [[-0.5, -2.3], [0.96, -2.1]], knees: [-0.3, -0.45], elbows: [0.2, -0.2], room: 1.1, trail: (p, t) => {
    for (const x of [-0.2, 0.1, 0.4]) p.line(t, 0.028, [x, -0.6], [x, -0.32]);
  } },
  // On one hand
  { body: [0, -1.14], turn: Math.PI + 0.16, feet: [[0.44, -2.12, -0.4], [-0.5, -1.86, -2.7]], hands: [[-0.06, -0.02], [-0.9, -1.3]], knees: [0.2, 0.3], elbows: [0, 0.1], room: 1.05, trail: (p, t) => spin(p, t, 0, -0.12, 0.5, 0.11) },
  // Spinning on a corner
  { body: [0, -0.72], turn: Math.PI / 4 + 0.08, feet: [[-1.16, -0.6, 2.9], [0.94, -1.56, -0.8]], hands: [[-0.78, -1.5], [0.86, -0.1]], elbows: [0.2, 0.24], room: 1.3, trail: (p, t) => spin(p, t, 0, -0.08, 0.72, 0.14) },
];

interface Style {
  body: string;
  shade: string;
  limb: string;
  shoe: string;
  hand: string;
}

const bend = (from: Dot, to: Dot, by: number): Dot => {
  const [x, y] = between(from, to, 0.5);
  return [x - (to[1] - from[1]) * by, y + (to[0] - from[0]) * by];
};

/** Arms and legs, then the body; the second hand comes in front when `front` says so. */
function drawDancer(pen: Pen, step: Step, style: Style, round = false, front = false) {
  const { body, turn, feet, hands, knees = [0, 0], elbows = [0, 0] } = step;
  const local = (x: number, y: number): Dot => [body[0] + x * Math.cos(turn) - y * Math.sin(turn), body[1] + x * Math.sin(turn) + y * Math.cos(turn)];
  const width = 0.052;
  const arm = (i: 0 | 1) => {
    const [from, to] = [local(i ? 0.47 : -0.47, -0.02), hands[i]];
    pen.stroke(style.limb, width, (c) => {
      c.moveTo(...from);
      c.quadraticCurveTo(...bend(from, to, elbows[i] * 1.5), ...to);
    });
    pen.disc(style.hand, to[0], to[1], 0.062);
  };
  for (const i of [0, 1] as const) {
    const [from, to] = [local(i ? 0.22 : -0.22, round ? 0.43 : 0.47), feet[i]];
    const ankle: Dot = [to[0] + Math.sin(to[2]) * 0.075 * (Math.cos(to[2]) < 0 ? -1 : 1), to[1] - Math.max(Math.abs(Math.cos(to[2])) * 0.075, Math.sin(to[2]) * 0.235)];
    pen.stroke(style.limb, width, (c) => {
      c.moveTo(...from);
      c.quadraticCurveTo(...bend(from, ankle, knees[i] * 1.6), ...ankle);
    });
    const flip = Math.cos(to[2]) < 0;
    pen.at(ankle[0], ankle[1], 1, (p) => p.form(style.shoe, (c) => {
      c.moveTo(-0.055, -0.04);
      c.lineTo(0.05, -0.04);
      c.quadraticCurveTo(0.23, -0.015, 0.235, 0.075);
      c.lineTo(-0.075, 0.075);
      c.quadraticCurveTo(-0.085, 0, -0.055, -0.04);
      c.closePath();
    }, 0), flip ? to[2] - Math.PI : to[2], flip);
  }
  arm(0);
  if (!front) arm(1);
  pen.at(body[0], body[1], 1, (p) => {
    if (round) {
      p.disc(style.body, 0, 0, 0.5);
      p.form(style.shade, (c) => c.arc(0, 0, 0.5, -Math.PI / 4, Math.PI * 0.75), 0);
    } else {
      p.flat(style.body, -0.5, -0.5, 1, 1, 0.015);
      p.facet(style.shade, [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]);
    }
  }, turn);
  if (front) arm(1);
}

const TEACHER: Step = { body: [0, -1.14], turn: 0, feet: [[-0.12, 0, LEFT], [0.34, -0.02, -0.3]], hands: [[-0.78, -0.84], [0.98, -1.72]], elbows: [0.5, 0.1], room: 1.15 };

/** Several dancers with one plan. Each draws `width` wide around its middle. */
interface Group {
  room: number;
  draw: (pen: Pen, style: (index: number) => Style, tone: string) => void;
}
const GROUPS: readonly Group[] = [
  { room: 1.5, draw(pen, style, tone) { // A pair that turns and leans out
    spin(pen, tone, 0, -0.04, 1.24, 0.2);
    drawDancer(pen, { body: [-0.86, -1.14], turn: -0.26, feet: [[-0.42, 0, LEFT], [-0.16, 0, LEFT]], hands: [[-1.5, -1.8], [0, -1.02]], knees: [0.1, 0.1], elbows: [0.1, 0] }, style(0));
    drawDancer(pen, { body: [0.86, -1.14], turn: 0.26, feet: [[0.16, 0, RIGHT], [0.42, 0, RIGHT]], hands: [[0, -1.02], [1.5, -1.8]], knees: [-0.1, -0.1], elbows: [0, -0.1] }, style(1));
  } },
  { room: 1.05, draw(pen, style, tone) { // A small one goes up
    pen.at(0, -2.12, 0.62, (p) => drawDancer(p, { body: [0, -0.7], turn: Math.PI / 4, feet: [[-0.98, -0.34, 2.8], [0.98, -0.34, 0.34]], hands: [[-0.66, -1.56], [0.66, -1.56]], elbows: [0.1, -0.1] }, style(2)));
    drawDancer(pen, { body: [0, -1.06], turn: 0, feet: [[-0.34, 0, LEFT], [0.34, 0, RIGHT]], hands: [[-0.36, -2.06], [0.36, -2.06]], knees: [0.2, -0.2], elbows: [0.42, -0.42] }, style(0));
    arcs(pen, tone, 0, -2.5, 0.86, -2.0, -1.14);
  } },
  { room: 1.45, draw(pen, style, tone) { // A tango dip
    drawDancer(pen, { body: [0.62, -0.86], turn: 1.12, feet: [[0.24, 0, RIGHT], [0.56, 0, RIGHT]], hands: [[-0.34, -1.5], [1.5, -0.62]], knees: [0.24, 0.16] }, style(1));
    drawDancer(pen, { body: [-0.52, -1.2], turn: 0.16, feet: [[-1.06, 0, LEFT], [0.0, 0, RIGHT]], hands: [[-1.24, -1.72], [0.92, -0.42]], knees: [0, -0.2], elbows: [0.14, 0.3] }, style(0), false, true);
    arcs(pen, tone, 0.6, -0.86, 0.98, -0.7, 0.05);
  } },
];
/** The tired one lies flat like a rug. */
const TIRED: Group = { room: 1.35, draw(pen, style, tone) {
  const { body, shade: dark, limb, shoe, hand } = style(0);
  pen.stroke(limb, 0.052, (c) => {
    c.moveTo(0.5, -0.12);
    c.quadraticCurveTo(0.86, -0.36, 1.1, -0.07);
    c.moveTo(0.66, -0.2);
    c.lineTo(1.24, -0.18);
    c.moveTo(-0.5, -0.24);
    c.quadraticCurveTo(-0.86, -0.42, -1.1, -0.1);
    c.moveTo(-0.6, -0.08);
    c.lineTo(-1.0, -0.02);
  });
  pen.disc(hand, -1.1, -0.09, 0.062);
  pen.disc(hand, -1.02, -0.02, 0.062);
  for (const [x, y] of [[1.14, -0.06], [1.27, -0.18]] as const) pen.at(x, y, 1, (p) => p.form(shoe, (c) => {
    c.moveTo(-0.04, 0.06);
    c.lineTo(0.075, 0.06);
    c.lineTo(0.075, -0.24);
    c.quadraticCurveTo(-0.01, -0.22, -0.04, -0.06);
    c.closePath();
  }, 0), 0.2);
  pen.facet(dark, [-0.78, -0.09], [0.62, -0.09], [0.62, 0], [-0.78, 0]);
  pen.facet(dark, [0.62, 0], [0.62, -0.09], [0.86, -0.34], [0.86, -0.25]);
  pen.facet(body, [-0.78, -0.09], [0.62, -0.09], [0.86, -0.34], [-0.54, -0.34]);
  for (const [x, y, r] of [[-0.3, -0.62, 0.05], [-0.06, -0.86, 0.075], [0.24, -1.12, 0.1]] as const) pen.stroke(tone, 0.028, (c) => c.arc(x, y, r, 0, TAU));
} };

// scheme-mode: semantic
export const squaresLearnToDance: PatternGenerator = {
  name: 'squares-learn-to-dance',
  displayName: 'Squares Learn to Dance',
  description: 'Squares take a dancing lesson: stiff ones in the first row, one that already tilts, one that rolls, pairs that turn, a diamond on tiptoe, a large one that needs space and a tired one flat on the floor. The teacher is a circle.',
  paramDefs,

  generate(ctx, options) {
    const { width: fullWidth, height: fullHeight, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const place = forkPlaces(rand);
    const [firstColor, teacherAt, teacherRow, bigAt] = rolls(rand, 4);
    const squareSize = getParam(options, paramDefs, 'squareSize');
    const daring = getParam(options, paramDefs, 'daring');
    const crowd = getParam(options, paramDefs, 'class');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    // A floor of planks, as quiet as the background
    const wood = look.single ? look.brights[0] : near(look, 32, night ? 0.35 : 0.7);
    const floor = lerpColor(bg, wood, night ? 0.15 : 0.2);
    ctx.fillStyle = floor;
    ctx.fillRect(0, 0, fullWidth, fullHeight);
    const { width, height } = enterVisibleFrame(ctx, options);
    const wanted = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.34, 74);
    const rows = Math.max(1, Math.round(height / wanted));
    const tall = height / rows;
    const gap = lerpColor(floor, night ? pale : ink, night ? 0.09 : 0.1);
    const other = lerpColor(floor, wood, night ? 0.06 : 0.12);
    const plank = tall / 3;
    const margin = Math.max(width, height);
    for (let j = -Math.ceil(margin / plank / 2); j < (height + margin / 2) / plank; j++) {
      const y = (j + 0.4) * plank;
      const own = rolls(place(j, 7), 2);
      const long = plank * 9;
      for (let x = -margin / 2 - own[0] * long, k = 0; x < width + margin / 2; x += long, k++) {
        if (wrap(j * 3 + k, 4) === 0) {
          ctx.fillStyle = other;
          ctx.fillRect(x, y, long, plank);
        }
        ctx.fillStyle = gap;
        ctx.fillRect(x, y, Math.max(1, plank * 0.03), plank);
      }
      ctx.fillStyle = gap;
      ctx.fillRect(-margin / 2, y, width + margin, Math.max(1, plank * 0.03));
    }

    const shown = brights.filter((color) => contrastRatio(color, floor) >= 1.5);
    const pool = shown.length > 0 ? shown : [night ? pale : ink];
    const limb = night ? lerpColor(pale, floor, 0.04) : lerpColor(ink, floor, 0.02);
    const tone = lerpColor(floor, limb, 0.32);
    const styleAt = (index: number): Style => {
      const body = pool[wrap(index + Math.floor(firstColor * 7), pool.length)];
      const shoe = distinct(floor, [pool[wrap(index + 2 + Math.floor(firstColor * 7), pool.length)], limb], 90);
      return { body, shade: deep(look, body, 0.16), limb, shoe, hand: limb };
    };
    const base = tall * 0.355 * squareSize;
    const pen = new Pen(ctx, look, 1, 0);
    const teacherIn = Math.floor(teacherRow * Math.min(rows, 3));
    for (let row = 0; row < rows; row++) {
      const y = (row + 1) * tall - tall * 0.1;
      const random = place(row);
      let x = -base * (0.2 + random() * 0.4);
      let last = -1;
      let taught = wrap(row, 3) !== teacherIn;
      let large = wrap(row + (bigAt < 0.5 ? 0 : 1), 2) === 0;
      let tired = wrap(row, 2) === 0;
      const teacherX = width * (rows === 1 ? 0.36 : 0.1 + teacherAt * 0.36);
      for (let i = 0; i < 400 && x < width + base * 1.5; i++) {
        const own = rolls(random, 8);
        const across = Math.max(0, Math.min(1, x / width));
        const wild = Math.max(0, Math.min(0.999, (across * 0.84 - 0.06 + (rows > 1 ? (row / (rows - 1)) * 0.26 : 0.1) + (own[0] - 0.5) * 0.16) * daring));
        // Few dancers leave wide gaps, many stand close together
        const breath = mix(1.6, 0.84, crowd) * mix(0.96, 1.04, across);
        const serial = row * 5 + i;
        const put = (room: number, size: number, draw: (p: Pen) => void, mirror = false, wide = room) => {
          const s = base * size;
          x += room * s * breath;
          const lift = 0;
          pen.disc(withAlpha(ink, night ? 0.35 : 0.13), x, y + s * 0.02, wide * s * 0.72, s * 0.09);
          pen.at(x, y + lift, s, draw, 0, mirror);
          x += room * s * breath;
        };
        if (!taught && x + base * 1.2 > teacherX) {
          taught = true;
          const style = styleAt(serial);
          const suit = night ? pale : ink;
          put(1.25, 1.12, (p) => {
            p.line(limb, 0.04, [0.98, -1.72], [1.46, -2.12]);
            drawDancer(p, TEACHER, { ...style, body: suit, shade: lerpColor(suit, night ? ink : pale, 0.16), shoe: pool[wrap(serial, pool.length)] }, true);
          });
          last = -1;
          continue;
        }
        if (large && wild > 0.4) {
          large = false;
          const s = 1.72;
          put(0.92, s, (p) => {
            arcs(p, tone, 0, -1.02, 0.9, Math.PI * 0.84, Math.PI * 1.12);
            arcs(p, tone, 0, -1.02, 0.9, -Math.PI * 0.12, Math.PI * 0.16);
            drawDancer(p, { body: [0, -0.88], turn: 0.1, feet: [[-0.3, 0, LEFT], [0.36, 0, RIGHT]], hands: [[-0.86, -1.02], [0.86, -0.72]], knees: [0.16, -0.16], elbows: [0.1, 0.1] }, styleAt(serial));
          });
          last = -1;
          continue;
        }
        if (tired && wild > 0.68) {
          tired = false;
          put(TIRED.room, 1, (p) => TIRED.draw(p, (k) => styleAt(serial + k), tone), own[1] < 0.5);
          last = -1;
          continue;
        }
        if (wild > 0.5 && own[2] < 0.24) {
          const group = GROUPS[wrap(i + row, GROUPS.length)];
          put(group.room, 0.94, (p) => group.draw(p, (k) => styleAt(serial + k * 2), tone), own[1] < 0.5);
          last = -1;
          continue;
        }
        let index = Math.floor(wild * STEPS.length * 0.999 + (own[3] - 0.5) * wild * 4.5);
        index = Math.max(0, Math.min(STEPS.length - 1, index));
        if (index > 1 && index === last) index = index > STEPS.length - 3 ? index - 2 : index + 1;
        last = index;
        const step = STEPS[index];
        // The beginners are all alike
        const size = 1 + (own[4] - 0.55) * 0.5 * Math.max(0, wild - 0.25);
        put(step.room ?? 1, size, (p) => {
          step.trail?.(p, tone);
          drawDancer(p, step, styleAt(serial));
        }, index > 2 && own[1] < 0.5);
      }
    }
    ctx.restore();
  },
};
