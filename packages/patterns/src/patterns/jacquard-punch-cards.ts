import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cardSize', label: 'Card Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'weave', label: 'Weave (just begun to finished)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'workshop', label: 'Workshop', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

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
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
      ctx.fillStyle = deep(look, color, 0.72);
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
  /** Which hair, 0 to 7 */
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
  /** How far the skirt swings, and how wide it opens */
  swing?: number;
  flare?: number;
  /** Turns of the two feet; 0 points where the face looks */
  feet?: readonly [number, number];
}

function drawHead(pen: Pen, { skin, hair, style }: Wear, face: number) {
  const { look, pixel } = pen;
  const long = style === 2 || style === 5;
  if (long) {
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
  if (style === 6) pen.limb(hair, [[-face * 0.06, -0.03], [-face * 0.12, 0.0], [-face * 0.13, 0.09]], [0.03, 0.034, 0.012]);
  if (style === 4) for (let i = 0; i < 9; i++) pen.ball(hair, Math.cos(i * 0.52 + 2.6) * 0.07, -0.02 + Math.sin(i * 0.52 + 2.6) * 0.075, 0.032);
  pen.ball(skin, 0, 0, 0.066, 0.075);
  if (style === 7) {
    // A beard and a bare crown
    pen.form(hair, (c) => {
      c.moveTo(-0.066, 0.0);
      c.bezierCurveTo(-0.07, 0.12, 0.07, 0.12, 0.066, 0.0);
      c.quadraticCurveTo(face * 0.02, 0.05, -0.066, 0.0);
    });
  } else {
    pen.form(hair, (c) => {
      c.moveTo(-0.07, 0.012 + face * 0.014);
      c.bezierCurveTo(-0.09, -0.105, 0.09, -0.105, 0.07, 0.012 - face * 0.014);
      c.quadraticCurveTo(0.045, -0.036, face * 0.03, -0.034);
      c.quadraticCurveTo(-0.04, -0.03, -0.07, 0.012 + face * 0.014);
    });
  }
  if (pixel < 90) return;
  const fx = face * 0.02;
  for (const side of [-1, 1]) {
    pen.disc(look.ink, fx + side * 0.024, 0.005, 0.0075, 0.0095);
    pen.disc(near(look, 8, 0.6), fx + side * 0.04, 0.026, 0.011, 0.008);
  }
  if (style !== 7) pen.arc(look.ink, 0.0075, fx, 0.026, 0.018, 0.12 * Math.PI, 0.88 * Math.PI);
}

function drawPerson(pen: Pen, wear: Wear, stance: Stance, extra?: { head?: (pen: Pen) => void; torso?: (pen: Pen) => void }) {
  const { skin, top, low, trim, shoe, skirt } = wear;
  const { hip, neck, legs, arms, face, swing = 0, flare = 0.15, feet = [0, 0] } = stance;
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
    }), feet[i], way < 0);
  };
  arm(0);
  leg(0);
  leg(1);
  if (skirt) {
    const [a, b] = [at(0.62, -0.064), at(0.62, 0.064)];
    const drop = 0.27;
    const hem = (t: number): Dot => [hip[0] + swing * 0.8 + (t - 0.5) * 2 * flare, hip[1] + drop - Math.abs(swing) * 0.22 * (0.5 + (t - 0.5) * Math.sign(swing || 1)) + Math.sin(t * Math.PI * 5) * 0.012];
    pen.form(low, (c) => {
      c.moveTo(...a);
      c.quadraticCurveTo(hip[0] - 0.09, hip[1] + 0.02, ...hem(0));
      for (let i = 1; i <= 10; i++) c.lineTo(...hem(i / 10));
      c.quadraticCurveTo(hip[0] + 0.09, hip[1] + 0.02, ...b);
      c.closePath();
    });
    pen.curve(trim, 0.016, Array.from({ length: 11 }, (_, i): Dot => between(hem(i / 10), hip, 0.12)));
    if (pen.pixel > 130) for (const t of [0.22, 0.5, 0.78]) pen.line(deep(pen.look, low, 0.3), 0.007, between(hem(t), hip, 0.2), between(hem(t), hip, 0.72));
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


// ── The pictures: a # is a hole in the card and a coloured stitch in the cloth ─────────

const steelOf = ({ pale, ink }: Look) => lerpColor(pale, ink, 0.3);
const WIDE = 15;
const TALL = 14;
const PICTURES: readonly (readonly string[])[] = [
  // Bird
  ['....####.......', '...######......', '.###.####......', '...#######.....', '...#########...', '...####...####.', '...###.##.#####', '....##.####.##.', '....###...##...', '.....######....', '.......#.#.....', '.......#.#.....', '....########...', '..#....#....#..'],
  // Rabbit
  ['...##..##......', '...##..##......', '...##..##......', '...##.##.......', '..######.......', '.##.#####......', '.########......', '..#########....', '...#########...', '...##########..', '...#####..###..', '...####.#..####', '...##.#..#.###.', '..###.#######..'],
  // Branch
  ['.......#.......', '......###......', '..#...###...#..', '..##..###..##..', '..###.###.###..', '...###.#.###...', '....##.#.##....', '.#....###....#.', '.###...#...###.', '..####.#.####..', '....##.#.##....', '......###......', '.......#.......', '.......#.......'],
  // Star
  ['.......#.......', '......###......', '.#....###....#.', '.###..###..###.', '..####.#.####..', '...###.#.###...', '...##.....##...', '#####..#..#####', '...##.....##...', '...###.#.###...', '..####.#.####..', '.###..###..###.', '.#....###....#.', '.......#.......'],
  // Fish
  ['......####.....', '.....#####.....', '...#######.....', '..##########..#', '.##.#####.###.#', '####.###.#.####', '#########.#.###', '.####.##.#.####', '..###.#.#.###.#', '...#########..#', '....#####......', '.....####......', '......##.......', '...............'],
  // Cat
  ['..#....#.......', '..##..##.......', '..######.......', '..#.##.#.......', '..######.......', '...#..#......#.', '...####......##', '..#######.....#', '..########....#', '..#########..##', '..#########.##.', '..###.########.', '..###.#######..', '.####.######...'],
  // Butterfly
  ['..#.........#..', '...#.......#...', '###.#.....#.###', '####.#.#.#.####', '##.##.###.##.##', '#...#.###.#...#', '##.##.###.##.##', '.#####.#.#####.', '...###.#.###...', '..####.#.####..', '.##..#.#.#..##.', '.##..#.#.#..##.', '..###.....###..', '...#.......#...'],
  // Flower
  ['.....##.##.....', '....#######....', '..##.##.##.##..', '.####.###.####.', '.####.#.#.####.', '..##.##.##.##..', '....#######....', '.....##.##.....', '.......#.......', '.##....#....##.', '.####..#..####.', '..####.#.####..', '....##.#.##....', '.......#.......'],
  // Snail
  ['#..#..#####....', '#..#.#######...', '.#.###.....##..', '.####..###..##.', '.###..##.##..##', '.###.##...#..##', '.#.#.##.#.#..##', '.###.##.###.##.', '.####.##...###.', '.#####.######..', '..############.', '..#############', '...############', '...............'],
  // Owl
  ['..##.......##..', '..###########..', '.##..#####..##.', '.#.##.###.##.#.', '.#.##.#.#.##.#.', '.##..##.##..##.', '..####...####..', '.#.#########.#.', '.##.#.#.#.#.##.', '.###.#.#.#.###.', '.##.#.#.#.#.##.', '..##.#.#.#.##..', '....##...##....', '..###########..'],
  // Squirrel
  ['.........####..', '..##....######.', '..###..###..##.', '.######.##...#.', '##.####.##.....', '#######.###....', '..#####..###...', '..######.####..', '.###.###..####.', '..##.####.####.', '....#####.####.', '...######.###..', '...#########...', '..#######......'],
];

interface Dye {
  card: string;
  cord: string;
  ground: string;
  stitch: string;
  border: string;
  warp: string;
  wood: string;
}

/** The marks of a picture as one path: `mark` adds the mark for a column and a row */
function traceMarks(c: Ctx, picture: readonly string[], mark: (c: Ctx, col: number, row: number) => void, from = 0, to = TALL) {
  for (let row = from; row < to; row++) for (let col = 0; col < WIDE; col++) if (picture[row][col] === '#') mark(c, col, row);
}

/** One card lying flat about (0, 0), with peg holes at its ends */
function drawCard(pen: Pen, color: string, w: number, h: number) {
  pen.form(color, (c) => {
    const cut = h * 0.24;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const [a, b]: [Dot, Dot] = [[sx * (w / 2), sy * (h / 2 - cut)], [sx * (w / 2 - cut), sy * (h / 2)]];
      for (const dot of sx * sy > 0 ? [a, b] : [b, a]) c.lineTo(...dot);
    }
    c.closePath();
  });
  for (const s of [-1, 1]) pen.disc(pen.look.ink, s * (w / 2 - h * 0.38), 0, h * 0.19);
}

/** Woven cloth from (0, 0) downwards: picture after picture between borders */
function drawCloth(pen: Pen, { ground, stitch, border }: Dye, picture: readonly string[], w: number, h: number, start = 0) {
  const { look } = pen;
  pen.flat(ground, -w / 2, 0, w, h);
  const pitch = w / (WIDE + 2.4);
  const lift = pitch * 0.655;
  const block = lift * (TALL + 5);
  pen.clip((c) => c.rect(-w / 2, 0, w, h), () => {
    pen.stroke(deep(look, ground, 0.16), 0.0025, (c) => {
      for (let y = lift; y < h; y += lift) {
        c.moveTo(-w / 2, y);
        c.lineTo(w / 2, y);
      }
    });
    for (let top = -start * block; top < h; top += block) {
      pen.form(stitch, (c) => traceMarks(c, picture, (d, col, row) => d.roundRect((col - WIDE / 2) * pitch, top + (row + 1.2) * lift, pitch * 1.03, lift * 0.86, lift * 0.3)), 0);
      const band = top + lift * (TALL + 2.1);
      pen.flat(border, -w / 2, band, w, lift * 2.2);
      pen.form(ground, (c) => {
        for (let x = -w / 2 + pitch * 0.6; x < w / 2; x += pitch * 1.64) {
          c.moveTo(x, band + lift * 1.1 - lift * 0.8);
          c.lineTo(x + pitch * 0.6, band + lift * 1.1);
          c.lineTo(x, band + lift * 1.1 + lift * 0.8);
          c.lineTo(x - pitch * 0.6, band + lift * 1.1);
          c.closePath();
        }
      }, 0);
    }
  });
  for (const s of [-1, 1]) pen.flat(border, s > 0 ? w / 2 - pitch * 0.4 : -w / 2, 0, pitch * 0.4, h);
}

/** A loom one unit tall on its floor at y = 0: cards above, warp in the middle, cloth below */
function drawLoom(pen: Pen, dye: Dye, picture: readonly string[], weave: number, phase: number, style: number, workshop: number) {
  const { look } = pen;
  const { card, cord, wood, warp, stitch } = dye;
  const pale = light(look, wood, 0.32);
  const dim = deep(look, wood, 0.3);
  // Back frame, then the card chain with the machine behind it
  pen.flat(withAlpha(look.ink, look.night ? 0.32 : 0.13), -0.3, -0.93, 0.6, 0.9);
  const cardTop = -0.885;
  const pitch = 0.054;
  const [colStep, rowStep] = [0.0262, pitch / 2];
  const travel = (phase - 0.5) * 0.012;
  for (let k = 0; k < TALL / 2; k++) {
    const y = cardTop + (k + 0.5) * pitch;
    const sway = Math.sin(k * 1.9 + phase * 9) * 0.0035;
    pen.at(travel + sway, y, 1, (one) => {
      drawCard(one, k % 2 ? card : light(look, card, 0.24), 0.5, pitch * 0.94);
      one.form(look.single ? look.ink : deep(look, look.ink, 0.1), (c) => traceMarks(c, picture, (d, col, row) => {
        const [x, hy] = [(col - (WIDE - 1) / 2) * colStep, (row - k * 2 - 0.5) * rowStep];
        d.moveTo(x + 0.01, hy);
        d.arc(x, hy, 0.01, 0, TAU);
      }, k * 2, k * 2 + 2), 0);
    }, Math.sin(k * 2.7 + phase * 5) * 0.006);
    if (k) for (const x of [-0.212, 0.212]) pen.line(cord, 0.009, [travel + x - 0.008, y - pitch * 0.68], [travel + x + 0.008, y - pitch * 0.32]);
  }
  // Rollers the chain runs over, above and below
  for (const y of [-0.9, -0.5]) {
    pen.box(pale, -0.31, y - 0.024, 0.62, 0.05, 0.02);
    pen.flat(light(look, wood, 0.62), -0.3, y - 0.016, 0.6, 0.009);
    pen.stroke(look.ink, 0.006, (c) => {
      for (let i = 0; i < 12; i++) {
        c.moveTo(-0.26 + i * 0.0473, y + 0.004);
        c.lineTo(-0.26 + i * 0.0473, y + 0.007);
      }
    });
    for (const s of [-1, 1]) pen.ball(steelOf(look), s * 0.31, y, 0.03, 0.034);
  }
  // Warp threads: each rises or falls as the row of holes tells it
  const beam = -0.115;
  const reed = -0.355 + (1 - weave) * 0.06;
  const fell = mix(beam - 0.03, reed + 0.018, Math.min(1, weave * 1.15));
  const line = picture[Math.floor(phase * TALL)];
  const strands = 30;
  for (const up of [false, true]) {
    pen.stroke(up ? warp : deep(look, warp, 0.24), 0.0052, (c) => {
      for (let i = 0; i < strands; i++) {
        if ((line[Math.floor(i / 2)] === '#') !== up) continue;
        const x = (i - (strands - 1) / 2) * 0.0158;
        c.moveTo(x * 0.94, -0.475);
        c.lineTo(x, up ? -0.45 : -0.402);
        c.lineTo(x * 1.03, reed);
        c.lineTo(x * 1.03, fell);
      }
    });
    pen.form(up ? stitch : deep(look, steelOf(look), 0.5), (c) => {
      for (let i = 0; i < strands; i++) if ((line[Math.floor(i / 2)] === '#') === up) c.roundRect((i - (strands - 1) / 2) * 0.0158 - 0.0044, (up ? -0.45 : -0.402) - 0.012, 0.0088, 0.024, 0.004);
    }, 0);
  }
  // The cloth grows from the fell, bends over the breast beam and falls to the floor
  const hang = weave > 0.3 ? 0.052 + (weave - 0.2) * 0.075 : 0;
  pen.box(wood, -0.4, beam, 0.8, 0.058, 0.026);
  pen.flat(pale, -0.385, beam + 0.009, 0.77, 0.01);
  pen.box(dye.ground, -0.246, fell, 0.492, beam - fell + hang);
  pen.at(0, fell, 1, (cloth) => drawCloth(cloth, dye, picture, 0.492, beam - fell + hang));
  if (hang) {
    pen.flat(withAlpha(look.pale, 0.3), -0.246, beam + 0.004, 0.492, 0.012);
    pen.flat(withAlpha(look.ink, 0.2), -0.246, beam + 0.046, 0.492, 0.014);
  }
  // The beater with its reed, and the shuttle on its race
  pen.box(wood, -0.35, reed - 0.02, 0.7, 0.034, 0.008);
  pen.stroke(dim, 0.004, (c) => {
    for (let i = -20; i <= 20; i++) {
      c.moveTo(i * 0.0125, reed - 0.014);
      c.lineTo(i * 0.0125, reed + 0.008);
    }
  });
  const fly = mix(-0.2, 0.2, (phase * 7) % 1);
  pen.curve(stitch, 0.008, [[-0.246, fell], [mix(-0.246, fly, 0.5), reed + 0.032], [fly, reed + 0.022]]);
  pen.at(fly, reed + 0.024, 0.085, (one) => drawShuttle(one, pale, stitch), 0, false, 0.05);
  // Posts, feet
  for (const s of [-1, 1]) {
    pen.box(wood, s * 0.335 - 0.027, -0.985, 0.054, 0.985, 0.008);
    pen.flat(pale, s * 0.335 - 0.018, -0.975, 0.009, 0.95);
    pen.box(dim, s * 0.335 - 0.055, -0.03, 0.11, 0.03, 0.008);
    pen.box(pale, s * 0.335 - 0.036, -0.7, 0.072, 0.026, 0.006);
    pen.box(pale, s * 0.335 - 0.036, -0.29, 0.072, 0.026, 0.006);
  }
  // Heads of the looms: a carved crest, a row of pulleys, or a rail with bobbins
  pen.box(wood, -0.38, -0.985, 0.76, 0.045, 0.01);
  pen.flat(pale, -0.37, -0.978, 0.74, 0.009);
  if (style === 0) {
    pen.blob(wood, [[-0.3, -0.985], [-0.24, -1.02], [-0.12, -1.015], [0, -1.06], [0.12, -1.015], [0.24, -1.02], [0.3, -0.985], [0, -0.975]]);
    for (const [x, r] of [[0, 0.02], [-0.14, 0.012], [0.14, 0.012]]) pen.ball(dye.border, x, -1.012, r);
  } else if (style === 1) {
    for (let i = -2; i <= 2; i++) {
      pen.ball(i % 2 ? dye.border : pale, i * 0.12, -1.005, 0.034);
      pen.disc(look.ink, i * 0.12, -1.005, 0.01);
    }
  } else if (workshop > 0) {
    for (let i = -3; i <= 3; i++) pen.at(i * 0.095, -0.982, 0.05, (one) => drawSpool(one, wood, [dye.stitch, dye.border, dye.ground][(i + 6) % 3]), 0, false, 0.05);
  }
  for (const s of [-1, 1]) pen.ball(pale, s * 0.335, -1.008, 0.024, 0.028);
}

/** A spool standing on (0, 0), about one unit tall */
function drawSpool(pen: Pen, wood: string, color: string) {
  const end = light(pen.look, wood, 0.32);
  pen.box(color, -0.3, -0.86, 0.6, 0.74, 0.1);
  for (let i = 1; i < 5; i++) pen.line(deep(pen.look, color, 0.3), 0.035, [-0.28, -0.12 - i * 0.145], [0.28, -0.16 - i * 0.145]);
  for (const y of [-1, -0.14]) pen.box(end, -0.38, y, 0.76, 0.14, 0.05);
}

/** A boat shuttle two units long about (0, 0), with its bobbin */
function drawShuttle(pen: Pen, wood: string, color: string) {
  pen.form(wood, (c) => {
    c.moveTo(-1, 0);
    c.quadraticCurveTo(-0.6, -0.3, 0, -0.3);
    c.quadraticCurveTo(0.6, -0.3, 1, 0);
    c.quadraticCurveTo(0.6, 0.3, 0, 0.3);
    c.quadraticCurveTo(-0.6, 0.3, -1, 0);
  });
  pen.box(pen.look.ink, -0.5, -0.17, 1, 0.34, 0.16, 0);
  pen.box(color, -0.4, -0.13, 0.72, 0.26, 0.12, 0);
}

/** Cards on cords along a path; the picture stands across the band, one row on each card */
function drawBand(pen: Pen, path: (t: number) => Dot, count: number, long: number, dye: Dye, picture: readonly string[], first: number) {
  const { look } = pen;
  const steps = Array.from({ length: count + 1 }, (_, i) => path(i / count));
  for (const side of [-0.3, 0.3]) pen.stroke(dye.cord, 0.0045, (c) => steps.forEach(([x, y], i) => {
    const [a, b] = [steps[Math.max(0, i - 1)], steps[Math.min(count, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    c.lineTo(x - Math.sin(turn) * side * long, y + Math.cos(turn) * side * long);
  }));
  for (let i = 0; i < count; i++) {
    const [[ax, ay], [bx, by]] = [steps[i], steps[i + 1]];
    const wide = Math.hypot(bx - ax, by - ay);
    pen.at((ax + bx) / 2, (ay + by) / 2, 1, (one) => {
      drawCard(one, i % 2 ? dye.card : light(look, dye.card, 0.24), long, wide * 0.86);
      const row = (first + i) % (TALL + 2);
      if (row < TALL) one.form(look.ink, (c) => traceMarks(c, picture, (d, col) => {
        const x = (col - (WIDE - 1) / 2) * long * 0.052;
        d.moveTo(x + long * 0.02, 0);
        d.arc(x, 0, long * 0.02, 0, TAU);
      }, row, row + 1), 0);
    }, Math.atan2(by - ay, bx - ax) + Math.PI / 2);
  }
}

// ── Between the looms; each scene stands on (0, 0) and people are one unit tall ─────────

const STAND: Stance = {
  hip: [0, -0.48],
  neck: [0.01, -0.79],
  legs: [[[-0.03, -0.26], [-0.05, -0.036]], [[0.05, -0.26], [0.05, -0.036]]],
  arms: [[[-0.12, -0.64], [-0.1, -0.5]], [[0.13, -0.64], [0.1, -0.5]]],
  face: 1,
};

function drawYarn(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.ball(color, x, y, r);
  const dark = deep(pen.look, color, 0.32);
  for (const [turn, k] of [[0.5, 0.35], [0.5, 0.75], [-0.9, 0.5], [2.2, 0.45]]) pen.stroke(dark, r * 0.09, (c) => c.ellipse(x, y, r * 0.86, r * 0.86 * k, turn, -0.4, 2.4));
  pen.arc(light(pen.look, color, 0.5), r * 0.1, x, y, r * 0.7, Math.PI * 1.1, Math.PI * 1.45);
}

/** A cat about one unit long that looks to the right; `play` lifts a paw */
function drawCat(pen: Pen, fur: string, patch: string, play: boolean) {
  const { look } = pen;
  pen.limb(fur, [[-0.42, -0.12], [-0.62, -0.2], [-0.66, -0.46], [-0.54, -0.6]], [0.055, 0.055, 0.05, 0.035]);
  for (const x of [-0.34, -0.18]) pen.limb(fur, [[x, -0.24], [x + 0.02, -0.03]], [0.08, 0.045]);
  pen.blob(fur, [[-0.46, -0.14], [-0.44, -0.36], [-0.2, -0.45], [0.08, -0.42], [0.22, -0.3], [0.16, -0.12], [-0.1, -0.08]]);
  for (const x of [-0.3, -0.14, 0.0]) pen.limb(patch, [[x, -0.42], [x + 0.03, -0.28]], [0.032, 0.01], 0);
  pen.limb(fur, [[0.08, -0.26], [0.12, -0.03]], [0.07, 0.045]);
  pen.limb(fur, play ? [[0.18, -0.28], [0.36, -0.3], [0.46, -0.44]] : [[0.18, -0.24], [0.24, -0.03]], play ? [0.065, 0.05, 0.045] : [0.07, 0.045]);
  pen.at(0.24, -0.5, 1, (head) => {
    for (const s of [-1, 1]) head.poly(fur, [[s * 0.17, -0.02], [s * 0.15, -0.26], [s * 0.02, -0.13]]);
    head.ball(fur, 0, 0, 0.185, 0.16);
    head.facet(patch, [-0.05, -0.155], [0.05, -0.155], [0, -0.04]);
    for (const s of [-1, 1]) {
      head.disc(look.ink, 0.03 + s * 0.075, -0.01, 0.022, 0.03);
      head.line(look.ink, 0.01, [0.03 + s * 0.1, 0.06], [0.03 + s * 0.22, 0.04]);
    }
    head.disc(near(look, 8, 0.6), 0.03, 0.045, 0.022, 0.016);
  });
}

interface Shop {
  dye: Dye;
  picture: readonly string[];
  wear: Wear;
  hues: string[];
  wall: string;
  roll: number;
}
const SCENES: readonly ((pen: Pen, shop: Shop) => void)[] = [
  // The weaver brings the next shuttle, its thread still on the big spool
  (pen, { dye, wear, hues, roll }) => {
    pen.at(0.36, 0, 0.26, (one) => drawSpool(one, dye.wood, hues[0]), 0, false, 0.05);
    drawPerson(pen, wear, { ...STAND, neck: [0.02, -0.79], arms: [[[-0.14, -0.68], [-0.2, -0.54]], [[0.14, -0.7], [0.24, -0.8]]] });
    pen.curve(hues[0], 0.014, [[0.36, -0.2], [0.46, -0.42 - roll * 0.1], [0.38, -0.66], [0.27, -0.84]]);
    pen.at(0.27, -0.85, 0.14, (one) => drawShuttle(one, light(pen.look, dye.wood, 0.3), hues[0]), -0.35, false, 0.06);
    pen.ball(wear.skin, 0.245, -0.812, 0.024);
    pen.at(-0.28, 0, 0.2, (one) => drawSpool(one, dye.wood, hues[1]), 0, false, 0.05);
  },
  // Laces new cards; the chain folds itself into a basket
  (pen, { dye, wear, picture, hues }) => {
    const basket = near(pen.look, 34, 0.6);
    drawPerson(pen, wear, { ...STAND, hip: [-0.12, -0.48], neck: [-0.1, -0.79], legs: [[[-0.15, -0.26], [-0.18, -0.036]], [[-0.08, -0.26], [-0.08, -0.036]]], arms: [[[-0.06, -0.66], [0.06, -0.72]], [[-0.02, -0.62], [0.1, -0.54]]] });
    pen.at(0, 0, 1, (one) => drawBand(one, (t) => [0.22 + Math.sin(t * 4) * 0.03, -0.92 + t * 0.7], 10, 0.3, dye, picture, 2));
    for (const [x, y] of [[0.075, -0.725], [0.1, -0.545]]) {
      pen.ball(wear.skin, x, y, 0.026);
      for (let i = 0; i < 3; i++) pen.limb(wear.skin, [[x, y + (i - 1) * 0.013], [x + 0.036, y + (i - 1) * 0.015]], [0.008, 0.007], 0.004);
    }
    pen.poly(basket, [[0.04, -0.24], [0.42, -0.24], [0.38, 0], [0.08, 0]]);
    for (let i = 0; i < 3; i++) pen.line(deep(pen.look, basket, 0.35), 0.012, [0.05 + i * 0.01, -0.19 + i * 0.065], [0.41 - i * 0.01, -0.19 + i * 0.065]);
    pen.box(hues[1], 0.03, -0.265, 0.4, 0.04, 0.02);
  },
  // A cat in the yarn
  (pen, { hues, wall, dye }) => {
    const basket = near(pen.look, 34, 0.6);
    const fur = distinct(wall, [near(pen.look, 28, 0.6), pen.look.pale, pen.look.ink], 70);
    drawYarn(pen, hues[2], -0.32, -0.34, 0.11);
    drawYarn(pen, hues[0], -0.17, -0.36, 0.12);
    drawYarn(pen, hues[1], -0.24, -0.47, 0.1);
    pen.poly(basket, [[-0.46, -0.3], [-0.02, -0.3], [-0.07, 0], [-0.41, 0]]);
    for (let i = 0; i < 4; i++) pen.line(deep(pen.look, basket, 0.35), 0.012, [-0.445 + i * 0.012, -0.25 + i * 0.065], [-0.035 - i * 0.012, -0.25 + i * 0.065]);
    pen.box(light(pen.look, basket, 0.3), -0.48, -0.325, 0.48, 0.04, 0.02);
    pen.curve(hues[0], 0.013, [[-0.1, -0.4], [0.02, -0.5], [0.1, -0.3], [0.05, -0.12], [0.14, -0.01], [0.3, -0.02], [0.4, -0.1]]);
    pen.at(0.2, 0, 0.42, (one) => drawCat(one, fur, distinct(fur, [near(pen.look, 24, 0.4), pen.look.pale], 60), true), 0, false, 0.025);
    drawYarn(pen, hues[0], 0.45, -0.09, 0.09);
    pen.at(-0.5, 0, 0.15, (one) => drawSpool(one, dye.wood, hues[2]), 0, false, 0.05);
  },
  // A rack of spools
  (pen, { hues, dye }) => {
    const { look } = pen;
    pen.box(dye.wood, -0.36, -0.96, 0.045, 0.96, 0.01);
    pen.box(dye.wood, 0.315, -0.96, 0.045, 0.96, 0.01);
    const list = [...hues, dye.stitch, look.pale];
    for (let row = 0; row < 4; row++) {
      const y = -0.05 - row * 0.235;
      for (let i = 0; i < 4; i++) if ((row * 4 + i) % 7 !== 5) pen.at(-0.225 + i * 0.15, y, 0.165, (one) => drawSpool(one, dye.wood, list[(row * 3 + i * 2) % list.length]), 0, false, 0.05);
      pen.box(light(look, dye.wood, 0.25), -0.38, y, 0.76, 0.03, 0.006);
    }
    pen.box(light(look, dye.wood, 0.25), -0.4, -0.98, 0.8, 0.035, 0.01);
  },
  // Punches a card at the lever press; the little round scraps fly
  (pen, { dye, wear, hues, picture, roll }) => {
    const { look } = pen;
    pen.box(dye.wood, 0.02, -0.4, 0.42, 0.04, 0.01);
    for (const x of [0.06, 0.38]) pen.limb(dye.wood, [[x, -0.37], [x + (x > 0.2 ? 0.02 : -0.02), 0]], [0.018, 0.014]);
    pen.limb(steelOf(look), [[0.36, -0.41], [0.36, -0.62], [0.24, -0.66]], [0.03, 0.026, 0.024]);
    pen.limb(steelOf(look), [[0.24, -0.66], [0.24, -0.47]], [0.022, 0.012]);
    drawPerson(pen, wear, { ...STAND, hip: [-0.18, -0.42], neck: [-0.13, -0.74], legs: [[[-0.02, -0.4], [-0.04, -0.036]], [[0.0, -0.36], [0.02, -0.036]]], arms: [[[-0.02, -0.56], [0.1, -0.46]], [[0.0, -0.62], [0.14, -0.74]]], face: 1 });
    pen.limb(near(look, 8, 0.5), [[0.34, -0.63], [0.16, -0.76]], [0.013, 0.017]);
    pen.ball(wear.skin, 0.15, -0.755, 0.024);
    pen.at(0.22, -0.425, 1, (one) => {
      one.poly(dye.card, [[-0.16, 0.02], [-0.13, -0.035], [0.17, -0.035], [0.14, 0.02]]);
      for (let i = 0; i < 9; i++) if (picture[5][i + 3] === '#') one.disc(look.ink, -0.105 + i * 0.026, -0.008, 0.008, 0.006);
    });
    pen.box(hues[1], -0.28, -0.4, 0.18, 0.045, 0.02);
    for (const x of [-0.25, -0.13]) pen.limb(dye.wood, [[x, -0.36], [x, 0]], [0.014, 0.012]);
    for (let i = 0; i < 12; i++) pen.disc(i % 3 ? dye.card : hues[i % 2], 0.06 + ((i * 0.37 + roll) % 1) * 0.36, -0.34 + ((i * 0.61 + roll) % 1) * 0.32, 0.012);
  },
  // Holds up the finished piece
  (pen, { dye, wear, picture }) => {
    drawPerson(pen, wear, { ...STAND, neck: [0, -0.79], hip: [0, -0.48], arms: [[[-0.18, -0.8], [-0.25, -0.76]], [[0.18, -0.8], [0.25, -0.76]]], face: 0 });
    pen.at(0, -0.74, 1, (cloth) => {
      cloth.form(dye.ground, (c) => c.rect(-0.28, 0, 0.56, 0.6));
      drawCloth(cloth, dye, picture, 0.56, 0.6, 0);
      cloth.stroke(dye.border, 0.011, (c) => {
        for (let i = 0; i <= 18; i++) {
          c.moveTo(-0.275 + i * 0.0306, 0.6);
          c.lineTo(-0.275 + i * 0.0306, 0.65);
        }
      });
    });
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) pen.limb(wear.skin, [[s * (0.215 + i * 0.021), -0.765], [s * (0.217 + i * 0.021), -0.715]], [0.011, 0.01], 0.006);
  },
  // Winds bobbins at the wheel
  (pen, { dye, wear, hues, roll }) => {
    const { look } = pen;
    const [x, y, r] = [0.27, -0.36, 0.2];
    for (const [a, b] of [[0.16, 0], [0.4, 0]]) pen.limb(dye.wood, [[x, y], [a, b]], [0.016, 0.014]);
    pen.arc(deep(look, dye.wood, 0.5), 0.05, x, y, r, 0, TAU);
    pen.arc(light(look, dye.wood, 0.2), 0.032, x, y, r, 0, TAU);
    for (let i = 0; i < 8; i++) {
      const turn = roll + (i * TAU) / 8;
      pen.line(light(look, dye.wood, 0.2), 0.014, [x, y], [x + Math.cos(turn) * (r - 0.02), y + Math.sin(turn) * (r - 0.02)]);
    }
    pen.ball(hues[1], x, y, 0.032);
    pen.box(hues[2], -0.32, -0.36, 0.2, 0.045, 0.02);
    for (const leg of [-0.28, -0.16]) pen.limb(dye.wood, [[leg, -0.32], [leg, 0]], [0.014, 0.012]);
    drawPerson(pen, wear, { ...STAND, hip: [-0.21, -0.4], neck: [-0.18, -0.72], legs: [[[-0.05, -0.38], [-0.07, -0.036]], [[-0.03, -0.34], [0.0, -0.036]]], arms: [[[-0.06, -0.56], [0.06, -0.62]], [[-0.04, -0.6], [0.09, -0.52]]], face: 1 });
    pen.line(hues[0], 0.012, [0.07, -0.63], [x - 0.02, y - r]);
    pen.at(0.07, -0.5, 0.12, (one) => drawSpool(one, dye.wood, hues[0]), 0.3, false, 0.05);
    pen.ball(wear.skin, 0.085, -0.535, 0.022);
  },
];

/** A skein of yarn that hangs from (0, 0) */
function drawSkein(pen: Pen, color: string, tie: string) {
  const dark = deep(pen.look, color, 0.3);
  pen.blob(color, [[0, -0.02], [0.13, 0.05], [0.14, 0.3], [0.17, 0.52], [0.1, 0.66], [-0.1, 0.66], [-0.17, 0.52], [-0.14, 0.3], [-0.13, 0.05]]);
  for (const x of [-0.08, 0, 0.08]) pen.curve(dark, 0.02, [[x * 0.7, 0.06], [x * 0.9, 0.3], [x * 1.2, 0.6]]);
  pen.box(tie, -0.155, 0.27, 0.31, 0.06, 0.03);
  pen.disc(pen.look.ink, 0, 0, 0.035);
}

// scheme-mode: semantic — bg for the wall, foregrounds for threads, cards, cloth and people
export const jacquardPunchCards: PatternGenerator = {
  name: 'jacquard-punch-cards',
  displayName: 'Jacquard Punch Cards',
  description:
    'Weaving looms ruled by chains of punched cards. The cards travel over rollers, threads rise and fall, and the cloth below shows the same bird, owl, leaf or star that is in the holes. Weavers, spools, shuttles, a cat in the yarn.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const cardSize = getParam(options, paramDefs, 'cardSize');
    const weave = getParam(options, paramDefs, 'weave');
    const workshop = getParam(options, paramDefs, 'workshop');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstPicture, firstScene, firstWall] = rolls(forkRand(rand), 5);
    const loomAt = forkPlaces(rand);
    const sceneAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tall = 0.62 * cardSize;
    const [across, down] = [tall * 0.8 + 0.27, tall * 1.075 + 0.05];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.08];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const wood = look.single ? toned(look, look.brights[0], look.night ? 0.5 : 0.42) : near(look, 26, look.night ? 0.48 : 0.44);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground - down + 0.05;
      if (top > halfY || ground < -halfY - 0.06) continue;
      const hue = colors[wrap(row + Math.floor(firstWall * 7), colors.length)];
      const wall = look.single ? lerpColor(bg, look.night ? pale : ink, 0.05 + wrap(row, 2) * 0.05) : look.night ? toned(look, lerpColor(bg, hue, 0.26), 0.17) : lerpColor(bg, hue, 0.2);
      pen.flat(wall, -halfX, top - 0.01, halfX * 2, down);
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];

      const cell = (col: number) => {
        const [pictureRoll, a, b, c, cardRoll, warpRoll, phase, styleRoll] = rolls(loomAt(row, col), 8);
        const serial = col + row * 3;
        const picture = PICTURES[wrap(serial * 4 + Math.floor(firstPicture * PICTURES.length) + Math.floor(pictureRoll * 2), PICTURES.length)];
        const stitch = pick(colors, a);
        const weft = distinct(stitch, [light(look, pick(colors, b), look.night ? 0.62 : 0.72), pale, ink], 130);
        const card = distinct(wall, [cardRoll < 0.6 ? light(look, near(look, 42, 0.86), 0.5) : light(look, pick(colors, cardRoll * 2.5 - 1.5), 0.66), pale, light(look, wood, 0.6)], 34);
        const clear = (color: string, least: number) => contrastRatio(color, weft) >= least;
        const onWeft = (color: string) => [toned(look, color, 0.42), toned(look, color, 0.78), color].find((tone) => clear(tone, 3)) ?? contrastingColor(weft, [ink, pale]);
        const dye: Dye = { card, cord: distinct(card, [near(look, 8, 0.5), ink], 90), ground: weft, stitch: onWeft(stitch), border: onWeft(pick(colors, c)), warp: distinct(wall, [pick(colors, warpRoll), ...colors, pale], 80), wood };
        return { dye, picture, phase, style: Math.floor(styleRoll * 3) };
      };

      // Chains of cards swing from loom to loom, behind everything
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const { dye, picture, phase } = cell(col);
        const [left, right] = [x + tall * 0.24, x + across - tall * 0.24];
        const high = ground - tall * 0.93;
        const sag = tall * (0.16 + phase * 0.05);
        pen.at(0, 0, 1, (band) => drawBand(band, (t) => [mix(left, right, t), high + sag * (1 - (2 * t - 1) ** 2)], Math.round(13 / Math.sqrt(cardSize)), tall * 0.26, dye, picture, 0));
      }
      // The floor under them all
      pen.box(light(look, wood, look.night ? 0.08 : 0.42), -halfX - 0.1, ground - 0.018, halfX * 2 + 0.2, 0.075, 0, 0);
      pen.flat(deep(look, wood, 0.12), -halfX, ground + 0.03, halfX * 2, 0.03);
      pen.stroke(withAlpha(ink, 0.25), 0.003, (c) => {
        for (let i = Math.floor(-halfX / 0.16); i * 0.16 < halfX; i++) {
          c.moveTo(i * 0.16, ground - 0.018);
          c.lineTo(i * 0.16 - 0.02, ground + 0.03);
        }
      });
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const { dye, picture, phase, style } = cell(col);
        pen.at(x, ground, tall, (loom) => drawLoom(loom, dye, picture, weave, phase, style, workshop), 0, false, 0.0055);

        const [there, topRoll, lowRoll, skinRoll, hairRoll, mirrorRoll, roll, h1, h2, h3] = rolls(sceneAt(row, col), 10);
        const serial = col + row * 2;
        const kind = wrap(serial * 3 + Math.floor(firstScene * SCENES.length), SCENES.length);
        const middle = x + across / 2;
        const shirt = distinct(wall, [pick(colors, topRoll), ...colors, pale], 80);
        const wear: Wear = { skin: pick(look.skins, skinRoll), hair: pick(look.hairs, hairRoll), top: shirt, low: distinct(shirt, [toned(look, pick(colors, lowRoll), 0.36), ink, ...colors], 80), trim: pale, shoe: ink, skirt: lowRoll < 0.45, style: Math.floor(hairRoll * 7.9) };
        const hues = [h1, h2, h3].map((h) => distinct(wall, [pick(colors, h), ...colors, pale], 70));
        if (there < 0.05 + workshop * 1.1) pen.at(middle, ground, 0.355, (scene) => SCENES[kind](scene, { dye, picture, wear, hues, wall, roll }), 0, mirrorRoll < 0.5, 0.011);
        else {
          pen.at(middle, ground - tall * 0.72, 0.26, (one) => drawSkein(one, hues[1], hues[2]), 0, false, 0.016);
          for (const [i, dx, dy] of [[0, -0.055, 0], [1, 0.04, 0], [2, -0.01, 0.083]]) pen.at(middle + dx, ground - dy, 0.085, (one) => drawSpool(one, wood, hues[i]), 0, false, 0.05);
        }
      }
    }
    ctx.restore();
  },
};
