import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hiding', label: 'Hiding', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'quiet', label: 'Quiet', min: 0.85, max: 1.4, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
}

/** Runs through all of `list` in a seeded order before anything comes back, along a row and from row to row */
function dealer(rand: Rand, count: number): (serial: number) => number {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return (serial) => order[wrap(serial, count)];
}

type Trace = (ctx: Ctx) => void;
type Form = 'round' | 'square' | 'triangle' | 'dome' | 'egg' | 'tall' | 'drop' | 'six';

interface Play {
  look: Look;
  page: string;
  shadow: string;
  /** Every scene is drawn twice: all shadows first, so that they never fall on a shape */
  casting: boolean;
  /** The place someone hides behind */
  wall: string;
  /** Colours for the ones who hide, each easy to see on the page and next to the wall */
  crew: readonly string[];
  /** Size of the walls; those who hide keep their size */
  s: number;
  /** How far the others come out, 0 to 0.13 */
  out: number;
  /** 1, or -1 when the scene is mirrored: the light always comes from the left */
  side: number;
}

const box = (x: number, y: number, w: number, h: number, r = 0.02): Trace => (c) => c.roundRect(x, y, w, h, r);
const disc = (x: number, y: number, rx: number, ry = rx): Trace => (c) => c.ellipse(x, y, rx, ry, 0, 0, TAU);
const corners = (...points: Dot[]): Trace => (c) => {
  for (const point of points) c.lineTo(...point);
  c.closePath();
};
const dome = (x: number, y: number, r: number): Trace => (c) => {
  c.arc(x, y, r, Math.PI, TAU);
  c.closePath();
};

/** The one soft shadow, thrown over the page to the right */
function cast(pen: Pen, play: Play, trace: Trace) {
  if (!play.casting) return;
  const { ctx } = pen;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.transform(1, 0, -0.85 * play.side, 0.3, 0, 0);
  pen.form(play.shadow, trace, 0);
  ctx.restore();
}

function wall(pen: Pen, play: Play, trace: Trace, color = play.wall) {
  cast(pen, play, trace);
  return () => pen.form(color, trace, 0);
}

/** Outlines one unit tall that stand on y = 0, and how high the eyes sit */
const FORMS: Record<Form, { trace: Trace; eyes: number; half: number }> = {
  round: { trace: disc(0, -0.5, 0.5), eyes: 0.6, half: 0.48 },
  square: { trace: box(-0.45, -0.9, 0.9, 0.9, 0.06), eyes: 0.6, half: 0.45 },
  triangle: { trace: corners([0, -1.05], [0.6, 0], [-0.6, 0]), eyes: 0.42, half: 0.34 },
  dome: { trace: dome(0, 0, 0.66), eyes: 0.36, half: 0.58 },
  egg: { trace: disc(0, -0.55, 0.4, 0.55), eyes: 0.7, half: 0.39 },
  tall: { trace: box(-0.27, -1.2, 0.54, 1.2, 0.27), eyes: 0.88, half: 0.27 },
  drop: { trace: (c) => {
    c.moveTo(0, -1.12);
    c.bezierCurveTo(0.14, -0.8, 0.46, -0.66, 0.46, -0.4);
    c.arc(0, -0.42, 0.46, 0, Math.PI);
    c.bezierCurveTo(-0.46, -0.66, -0.14, -0.8, 0, -1.12);
  }, eyes: 0.5, half: 0.44 },
  six: { trace: corners(...Array.from({ length: 6 }, (_, i): Dot => polar(0.52, (i / 6) * TAU, 0, -0.45))), eyes: 0.56, half: 0.48 },
};

interface Feel {
  /** Where they look, -1 to 1 */
  gaze?: Dot;
  eyes?: 'open' | 'shut' | 'sleep';
  mouth?: 'smile' | 'puff' | 'oh' | 'none' | 'flat';
  /** Places of the hands, in the units of the body */
  hands?: readonly Dot[];
  legs?: boolean;
  turn?: number;
  shadow?: boolean;
}

function face(pen: Pen, play: Play, color: string, eyes: number, { gaze = [0, 0], eyes: lids = 'open', mouth = 'smile' }: Feel) {
  const { look } = play;
  const dark = distinct(color, [look.ink, look.pale], 95);
  const white = distinct(dark, [look.pale, look.ink], 100);
  const y = -eyes;
  for (const s of [-1, 1]) {
    const x = s * 0.17;
    if (lids === 'open') {
      pen.disc(white, x, y, 0.145, 0.17);
      pen.disc(dark === look.pale ? look.ink : dark, x + gaze[0] * 0.06, y + gaze[1] * 0.075, 0.08, 0.092);
    } else pen.arc(dark, 0.055, x, y + (lids === 'shut' ? 0.05 : -0.05), 0.1, lids === 'shut' ? 1.08 * Math.PI : 0.08 * Math.PI, lids === 'shut' ? 1.92 * Math.PI : 0.92 * Math.PI);
  }
  const [mx, my] = [gaze[0] * 0.04, y + 0.25];
  if (mouth === 'smile') pen.arc(dark, 0.05, mx, my - 0.05, 0.1, 0.15 * Math.PI, 0.85 * Math.PI);
  if (mouth === 'flat') pen.line(dark, 0.05, [mx - 0.07, my + 0.02], [mx + 0.07, my + 0.02]);
  if (mouth === 'oh') pen.disc(dark, mx, my + 0.03, 0.05, 0.065);
  if (mouth === 'puff') {
    pen.disc(dark, mx, my + 0.03, 0.03);
    for (const s of [-1, 1]) pen.disc(lerpColor(color, dark, 0.24), s * 0.31, my - 0.01, 0.1);
  }
}

const limbOf = (play: Play, color: string) => distinct(play.page, [lerpColor(color, play.look.ink, 0.4), play.look.ink, play.look.pale], 60);

function hand(pen: Pen, play: Play, color: string, x: number, y: number, size = 0.055) {
  const tone = limbOf(play, color);
  pen.form(tone, box(x - size, y - size * 0.7, size * 2, size * 1.7, size * 0.7), 0);
}

function foot(pen: Pen, play: Play, color: string, x: number, y: number, way: number, size = 1) {
  const tone = limbOf(play, color);
  pen.form(tone, (c) => {
    c.moveTo(x - 0.035 * size * way, y);
    c.lineTo(x + 0.13 * size * way, y);
    c.quadraticCurveTo(x + 0.13 * size * way, y - 0.075 * size, x + 0.03 * size * way, y - 0.08 * size);
    c.lineTo(x - 0.035 * size * way, y - 0.08 * size);
    c.closePath();
  }, 0);
}

/** Someone small. The feet, or the lower edge without legs, are at (x, y). */
function small(pen: Pen, play: Play, form: Form, color: string, x: number, y: number, size: number, mood: Feel = {}) {
  const { trace, eyes, half } = FORMS[form];
  const { hands = [], legs, turn = 0, shadow } = mood;
  const lift = legs ? 0.2 : 0;
  if (shadow) pen.at(x, y - lift * size, size, (p) => cast(p, play, trace));
  pen.at(x, y, size, (p) => {
    const tone = limbOf(play, color);
    if (legs) for (const s of [-1, 1]) {
      p.line(tone, 0.085, [s * 0.16, -lift - 0.12], [s * 0.17, -0.05]);
      foot(p, play, color, s * 0.17, 0, s, 1.5);
    }
    p.at(0, -lift, 1, (q) => {
      q.form(color, trace, 0);
      face(q, play, color, eyes, mood);
      for (const to of hands) {
        const from: Dot = [Math.sign(to[0]) * half * 0.86, -eyes * 0.62];
        q.stroke(tone, 0.085, (c) => {
          c.moveTo(...from);
          c.quadraticCurveTo(from[0] * 1.35, (from[1] + to[1]) / 2 + 0.12, ...to);
        });
        q.disc(tone, ...to, 0.085);
      }
    });
  }, turn);
}

/** Lower edge of someone whose eyes come up over a wall of height `top` */
const over = (play: Play, form: Form, top: number, size: number) => -top + (FORMS[form].eyes - 0.2) * size - play.out;

type Scene = (pen: Pen, play: Play) => void;

const SCENES: readonly Scene[] = [
  // A round one behind the square, and he forgot his foot
  (pen, play) => {
    const h = 0.8 * play.s;
    const front = wall(pen, play, box(-h / 2, -h, h, h));
    small(pen, play, 'round', play.crew[0], 0.02, over(play, 'round', h, 0.52), 0.52, { gaze: [1, 0.3], mouth: 'none' });
    pen.line(limbOf(play, play.crew[0]), 0.05, [h / 2 - 0.1, -0.12], [h / 2 + 0.05, -0.04]);
    foot(pen, play, play.crew[0], h / 2 + 0.05, 0, 1, 1.2);
    front();
    for (const x of [-0.2, 0.24]) hand(pen, play, play.crew[0], x, -h);
  },
  // The triangle counts, with closed eyes and the face to the post
  (pen, play) => {
    const h = 1.08 * play.s;
    wall(pen, play, box(0.12, -h, 0.26 * play.s, h))();
    small(pen, play, 'triangle', play.crew[0], -0.22, 0, 0.56, { eyes: 'shut', mouth: 'oh', legs: true, shadow: true, hands: [[0.6, -0.72], [0.62, -0.5]], turn: 0.08 });
    [0.055, 0.042, 0.03].forEach((r, i) => pen.disc(play.crew[1], -0.5 + i * 0.03 - i * i * 0.02, -0.72 - i * 0.14, r));
  },
  // He is grey, so nobody can see him
  (pen, play) => {
    const grey = lerpColor(play.page, play.look.ink, play.look.night ? 0.4 : 0.17);
    small(pen, play, 'square', play.look.night ? lerpColor(play.page, play.look.pale, 0.24) : grey, 0, 0, 0.7, { eyes: 'shut', legs: true, shadow: true, hands: [[-0.64, -0.2], [0.64, -0.2]] });
    small(pen, play, 'drop', play.crew[1], 0.62, 0, 0.26, { gaze: [-1, -0.6], mouth: 'oh', legs: true, shadow: true });
  },
  // The smallest has gone home already
  (pen, play) => {
    const w = 0.33 * play.s;
    const h = 0.52 * play.s;
    const roof = corners([-w * 1.3, -h], [0, -h - w * 1.15], [w * 1.3, -h]);
    const house = wall(pen, play, box(-w, -h, w * 2, h));
    const top = wall(pen, play, roof, play.crew[0]);
    house();
    top();
    const lamp = play.look.single ? play.look.pale : near(play.look, 48, 0.86);
    pen.form(lamp, box(-w * 0.72, -h * 0.84, w * 0.92, h * 0.62), 0);
    pen.clip(box(-w * 0.72, -h * 0.84, w * 0.92, h * 0.62), () => small(pen, play, 'round', distinct(lamp, [play.crew[1], ...play.crew, play.look.ink], 80), -w * 0.26, -h * 0.12, 0.29, { eyes: 'sleep' }));
    pen.form(play.crew[0], box(w * 0.4, -h * 0.6, w * 0.4, h * 0.6), 0);
    for (let i = 0; i < 5; i++) pen.disc(play.shadow, w * 0.6 + i * 0.13, 0.07 + (i % 2) * 0.05, 0.036, 0.022);
  },
  // Much too wide for the pole
  (pen, play) => {
    const h = 1.12 * play.s;
    const front = wall(pen, play, box(-0.05 * play.s, -h, 0.1 * play.s, h));
    small(pen, play, 'dome', play.crew[0], 0, 0, 0.78, { gaze: [0, -0.2], mouth: 'none', legs: true, shadow: true, hands: [] });
    front();
    pen.form(play.crew[1], disc(0, -h, 0.1 * play.s), 0);
    for (const y of [-0.5, -0.36]) hand(pen, play, play.crew[0], 0, y, 0.075);
  },
  // Three under one lid
  (pen, play) => {
    const r = 0.56 * play.s;
    const lid = -0.4 - play.out * 0.6;
    cast(pen, play, dome(0, lid, r));
    (['round', 'square', 'egg'] as const).forEach((form, i) => small(pen, play, form, play.crew[i], (i - 1) * r * 0.62, 0, 0.42, { gaze: [1 - i, 0], legs: true, mouth: i === 1 ? 'smile' : 'none' }));
    pen.form(play.wall, dome(0, lid, r), 0);
    pen.form(play.wall, box(-r - 0.04, lid - 0.05, r * 2 + 0.08, 0.05), 0);
    pen.disc(play.wall, 0, lid - r - 0.03, 0.07);
  },
  // The ring has a window
  (pen, play) => {
    const r = 0.5 * play.s;
    const inside = r * 0.56;
    const front = wall(pen, play, (c) => {
      c.arc(0, -r, r, 0, TAU);
      c.closePath();
      c.moveTo(inside, -r);
      c.arc(0, -r, inside, 0, TAU, true);
    });
    pen.clip(disc(0, -r, inside + 0.02), () => small(pen, play, 'six', play.crew[0], 0.03, -r + 0.36 - play.out, 0.62, { gaze: [-1, 0.2], mouth: 'smile' }));
    front();
    for (const x of [-0.11, 0.13]) hand(pen, play, play.crew[0], x, -r + inside);
  },
  // Holds a circle in front of himself and is a circle now
  (pen, play) => {
    const r = 0.36 * play.s;
    small(pen, play, 'triangle', play.crew[0], 0, 0, 0.86, { gaze: [1, 0], legs: true, shadow: true, mouth: 'none' });
    const x = -0.16 + play.out * -1.2;
    pen.line(limbOf(play, play.crew[0]), 0.045, [x, -0.02], [x, -0.4]);
    pen.disc(play.wall, x, -0.62, r);
    pen.arc(light(play.look, play.wall, 0.4), 0.03, x, -0.62, r * 0.78, 1.05 * Math.PI, 1.45 * Math.PI);
    hand(pen, play, play.crew[0], x, -0.16, 0.065);
  },
  // Under the folded corner
  (pen, play) => {
    const h = 0.92 * play.s;
    const fold = h * (0.5 + play.out);
    const sheet = corners([-h / 2, -h], [h / 2 - fold, -h], [h / 2, -h + fold], [h / 2, 0], [-h / 2, 0]);
    cast(pen, play, sheet);
    small(pen, play, 'round', play.crew[0], h / 2 - fold * 0.36, -h + fold * 0.92, 0.46, { gaze: [-0.6, 0.6], mouth: 'none' });
    pen.form(play.wall, sheet, 0);
    pen.facet(light(play.look, play.wall, 0.5), [h / 2 - fold, -h], [h / 2, -h + fold], [h / 2 - fold, -h + fold]);
    hand(pen, play, play.crew[0], h / 2 - fold * 0.66, -h + fold * 0.36);
  },
  // A curtain with six shoes
  (pen, play) => {
    const w = 0.54 * play.s;
    const h = 0.86 * play.s;
    const up = -0.13 - play.out * 0.7;
    const front = wall(pen, play, box(-w, -h, w * 2, h + up, 0.1));
    [0, 1, 2].forEach((i) => {
      const x = (i - 1) * w * 0.62;
      for (const s of [-1, 1]) {
        pen.line(limbOf(play, play.crew[i]), 0.05, [x + s * 0.06, up - 0.05], [x + s * 0.06, -0.04]);
        foot(pen, play, play.crew[i], x + s * 0.06, 0, i === 1 ? s : 1 - i, 1);
      }
    });
    front();
    // One has cut a hole for one eye
    pen.disc(play.look.ink, w * 0.42, -h * 0.68, 0.1);
    pen.disc(play.look.pale, w * 0.42, -h * 0.68, 0.072);
    pen.disc(play.look.ink, w * 0.42 - 0.025, -h * 0.68 + 0.01, 0.036);
  },
  // A tower of blocks, and one of them holds his breath
  (pen, play) => {
    const { s } = play;
    const [a, b] = [0.4 * s, 0.34 * s];
    wall(pen, play, box(-a * 0.7, -a, a * 1.4, a))();
    cast(pen, play, disc(0, -a - 0.24, 0.24));
    wall(pen, play, corners([-b * 0.8, -a - 0.45], [0, -a - 0.45 - b], [b * 0.8, -a - 0.45]), play.crew[1])();
    small(pen, play, 'round', play.crew[0], 0, -a, 0.48, { gaze: [1, 0], mouth: 'puff' });
  },
  // Head first behind the big triangle
  (pen, play) => {
    const h = 0.96 * play.s;
    const front = wall(pen, play, corners([-h * 0.58, 0], [0, -h], [h * 0.58, 0]));
    const tone = limbOf(play, play.crew[0]);
    pen.at(h * 0.3, -h * 0.5 - play.out, 1, (p) => {
      p.disc(play.crew[0], -0.05, 0.1, 0.2);
      for (const [x, y, k] of [[-0.04, -0.3, 0.2], [0.16, -0.22, 0.6]]) {
        p.line(tone, 0.055, [x * 0.5 - 0.04, 0], [x, y]);
        p.at(x, y, 1, (q) => foot(q, play, play.crew[0], 0, 0.03, 1, 1.25), k);
      }
    }, 0.35);
    front();
    small(pen, play, 'egg', play.crew[1], -h * 0.66, 0, 0.3, { gaze: [1, -0.6], legs: true, shadow: true, mouth: 'oh' });
  },
  // Side by side, each behind the next smaller one
  (pen, play) => {
    const { s } = play;
    const peek = (form: Form, color: string, x: number, y: number, size: number) => small(pen, play, form, color, x + play.out, y, size, { gaze: [1, 0], mouth: 'none', turn: 0.42 });
    const tall = wall(pen, play, box(-0.62 * s, -1 * s, 0.4 * s, 1 * s));
    const disk = wall(pen, play, disc(0.16 * s, -0.27 * s, 0.27 * s), play.crew[1]);
    peek('tall', play.crew[0], -0.27 * s, -0.42 * s, 0.4);
    tall();
    peek('round', play.crew[2], 0.32 * s, -0.12 * s, 0.38);
    disk();
  },
  // In the pot plant
  (pen, play) => {
    const { s, look } = play;
    const leaf = distinct(play.page, [look.single ? play.wall : near(look, 135, look.night ? 0.56 : 0.42), ...play.crew], 70);
    const pot = corners([-0.3 * s, -0.36 * s], [0.3 * s, -0.36 * s], [0.21 * s, 0], [-0.21 * s, 0]);
    const front = wall(pen, play, pot);
    const blade = (turn: number, size: number, color: string) => pen.at(0, -0.34 * s, size * s, (p) => {
      p.form(color, (c) => {
        c.moveTo(0, 0);
        c.quadraticCurveTo(-0.26, -0.45, 0, -1);
        c.quadraticCurveTo(0.26, -0.45, 0, 0);
      }, 0);
      p.line(play.page, 0.02, [0, -0.1], [0, -0.7]);
    }, turn);
    for (const [turn, size] of [[-0.95, 0.62], [0.95, 0.62], [-0.45, 0.82], [0.45, 0.82]]) blade(turn, size, leaf);
    small(pen, play, 'egg', distinct(leaf, [play.crew[0], ...play.crew], 80), 0, -0.24 * s - play.out, 0.5, { gaze: [-0.8, 0], mouth: 'none' });
    for (const [turn, size] of [[-0.75, 0.6], [0.75, 0.6], [0, 0.34], [-0.3, 0.3], [0.3, 0.3]]) blade(turn, size, deep(look, leaf, 0.22));
    front();
    pen.form(deep(look, play.wall, 0.22), box(-0.33 * s, -0.42 * s, 0.66 * s, 0.1 * s), 0);
  },
  // Among his equals
  (pen, play) => {
    const r = 0.17 * play.s;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 3 + j; i++) {
      const [x, y] = [(i - 1 - j / 2) * r * 2.3, -(1 - j) * r * 2.25];
      if (i === 1 && j === 0) small(pen, play, 'round', play.wall, x, y - play.out, r * 2, { gaze: [1, 0], mouth: 'puff', shadow: true });
      else wall(pen, play, disc(x, y - r, r))();
    }
  },
  // The big one has noticed
  (pen, play) => {
    const h = 0.94 * play.s;
    cast(pen, play, disc(-0.08, -h / 2, h / 2));
    small(pen, play, 'square', play.crew[0], h * 0.42 + play.out, 0, 0.42, { gaze: [1, -0.2], mouth: 'smile', legs: true });
    small(pen, play, 'round', play.wall, -0.08, 0, h, { gaze: [1, 0.9], mouth: 'flat' });
    for (const y of [-0.3, -0.18]) hand(pen, play, play.crew[0], h * 0.3, y, 0.045);
  },
];

// scheme-mode: semantic — bg for the quiet page, foregrounds for the shapes
export const cornerHidingShapes: PatternGenerator = {
  name: 'corner-hiding-shapes',
  displayName: 'Corner Hiding Shapes',
  description:
    'Hide and seek on a very calm page: a round one behind a square has forgotten his foot, the triangle counts with closed eyes, one thinks he is invisible because he is grey, and the smallest has already gone home.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const hiding = getParam(options, paramDefs, 'hiding');
    const quiet = getParam(options, paramDefs, 'quiet');

    const look = lookOf(bg, fgColors);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 62);
    const [slideX, slideY, wallRoll] = rolls(forkRand(rand), 3);
    const sceneOf = dealer(forkRand(rand), SCENES.length);
    const place = forkPlaces(rand);

    const levels = look.night ? [0.62, 0.78, 0.5] : [0.5, 0.36, 0.62];
    const paints = levels.flatMap((level) => look.brights.map((color) => toned(look, color, level)));
    const shadow = lerpColor(bg, look.night ? '#000000' : look.ink, look.night ? 0.34 : 0.1);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const room = 0.62 + quiet * 0.38 + (shapeSize - 1) * 0.5;
    const [stepX, stepY] = [1.75 * room * (0.8 + quiet * 0.2), 1.42 * room];
    const [offX, offY] = [(slideX - 0.5) * stepX, (slideY - 0.5) * stepY];

    for (const casting of [true, false]) for (const row of span(-halfH, halfH, stepY, offY)) for (const col of span(-halfW, halfW, stepX, offX)) {
      const [dx, dy, flip, hue, other] = rolls(place(col, row), 5);
      const x = offX + (col + wrap(row, 2) * 0.5 + (dx - 0.5) * 0.12) * stepX;
      const y = offY + (row + (dy - 0.5) * 0.12) * stepY + 0.5;
      if (Math.abs(x) > halfW + 1.9 || y < -halfH - 0.3 || y > halfH + 1.6) continue;
      const seat = Math.floor(wallRoll * 9) + col * 2 + row * 3 + Math.floor(hue * 2);
      const color = distinct(bg, [paints[wrap(seat, look.brights.length)], ...paints, look.ink, look.pale], 85);
      const rest = [1, 2, 3, 4].map((i) => paints[wrap(seat + i + Math.floor(other * 2), look.brights.length)]);
      const free = [...rest, ...paints, look.pale, look.ink].filter((candidate) => distinct(bg, [candidate, look.ink], 60) === candidate);
      const first = distinct(color, free, 90);
      const second = distinct(first, free.filter((candidate) => candidate !== color), 70);
      const third = distinct(second, free.filter((candidate) => candidate !== color && candidate !== first), 50);
      const mirror = flip < 0.5;
      const play: Play = { look, page: bg, shadow, casting, wall: color, crew: [first, second, third], s: shapeSize, out: (1 - hiding) * 0.13, side: mirror ? -1 : 1 };
      ctx.globalAlpha = casting ? 0 : 1;
      pen.at(x, y, 1, (p) => SCENES[sceneOf(col + row * 5)](p, play), 0, mirror);
    }
    ctx.restore();
  },
};
