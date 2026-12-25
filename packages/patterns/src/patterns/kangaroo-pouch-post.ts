import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hopSize', label: 'Hop Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mail', label: 'Mail', min: 0.25, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'landscape', label: 'Landscape', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const frac = (value: number) => value - Math.floor(value);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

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
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  // A palette of equal colours gets black or white as its second tone.
  if (contrastRatio(pale, ink) < 2) [pale, ink] = night ? ['#ffffff', ink] : [pale, '#000000'];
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
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#2a2224', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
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

/** Points along a smooth line, with a half width at each of them. */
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

/** Outline of an arm, a neck or a tail: half widths at each point, round ends */
const limbOf = (points: readonly Dot[], widths: readonly number[], steps = 6): Trace => (ctx) => {
  const spots = sampleLimb(points, widths, points.length < 3 ? 1 : steps);
  const last = spots.length - 1;
  const heading = spots.map((_, i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    return Math.atan2(b[1] - a[1], b[0] - a[0]);
  });
  spots.forEach(([x, y, w], i) => {
    const [px, py] = [x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w];
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  const [x1, y1, w1] = spots[last];
  ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
  for (let i = last; i >= 0; i--) {
    const [x, y, w] = spots[i];
    ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
  }
  const [x0, y0, w0] = spots[0];
  ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
  ctx.closePath();
};

const blobOf = (points: readonly Dot[]): Trace => (ctx) => traceSmooth(ctx, points);

const ballOf = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (ctx) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const polyOf = (points: readonly Dot[]): Trace => (ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

const boxOf = (x: number, y: number, w: number, h: number, r: number | number[] = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);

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
  /** One shape made of one or more outlines: the rim goes round all of them together. */
  form(color: string | CanvasGradient, traces: Trace | readonly Trace[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const list = typeof traces === 'function' ? [traces] : traces;
    if (rim > 0) {
      // Round corners cost much and do not show on small things
      ctx.lineJoin = pixel < 60 ? 'bevel' : 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      for (const trace of list) {
        ctx.beginPath();
        trace(ctx);
        ctx.stroke();
      }
    }
    ctx.fillStyle = color;
    for (const trace of list) {
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, boxOf(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, polyOf(points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, ballOf(x, y, rx, ry, turn), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.form(color, boxOf(x, y, w, h, r), 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, ballOf(x, y, rx, ry, turn), 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point))));
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from = 0, to = TAU) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: Trace) {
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
  clip(traces: Trace | readonly Trace[], draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    for (const trace of typeof traces === 'function' ? [traces] : traces) trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── Kangaroos, about one unit tall when they stand, facing right ─────────

interface Pose {
  /** Height of the hip above the ground of the pose */
  up: number;
  /** 0 is upright, 1.5 lies flat in the air */
  lean: number;
  /** Knee, heel and toe, measured from the hip */
  leg: readonly [Dot, Dot, Dot];
  tail: readonly [Dot, Dot, Dot];
  /** Elbow and paw of the far arm, then of the near arm, in the plane of the body */
  arms: readonly [Dot, Dot, Dot, Dot];
  nod: number;
  /** Ears laid back by the wind */
  ears?: number;
}

const PAWS = {
  hang: [[0.13, -0.22], [0.2, -0.17], [0.11, -0.2], [0.17, -0.13]],
  reach: [[0.17, -0.31], [0.29, -0.36], [0.16, -0.27], [0.29, -0.28]],
  wave: [[0.12, -0.23], [0.19, -0.17], [0.15, -0.38], [0.21, -0.52]],
  hips: [[0.14, -0.22], [0.08, -0.12], [0.13, -0.2], [0.05, -0.12]],
} satisfies Record<string, Pose['arms']>;

const POSES = {
  crouch: { up: 0.27, lean: 0.6, leg: [[0.17, 0.0], [-0.09, 0.19], [0.17, 0.25]], tail: [[-0.18, 0.06], [-0.36, 0.2], [-0.6, 0.23]], arms: PAWS.hang, nod: -0.4 },
  push: { up: 0.44, lean: 0.72, leg: [[0.07, 0.13], [-0.15, 0.26], [-0.06, 0.43]], tail: [[-0.18, 0], [-0.38, 0.07], [-0.62, 0.02]], arms: PAWS.hang, nod: -0.6, ears: 0.3 },
  rise: { up: 0.3, lean: 0.85, leg: [[0.03, 0.16], [-0.17, 0.26], [-0.33, 0.42]], tail: [[-0.2, -0.02], [-0.42, 0.02], [-0.66, -0.07]], arms: PAWS.reach, nod: -0.75, ears: 0.6 },
  float: { up: 0.25, lean: 1.05, leg: [[0.17, 0.09], [-0.05, 0.19], [0.17, 0.31]], tail: [[-0.2, -0.03], [-0.42, -0.1], [-0.66, -0.06]], arms: PAWS.reach, nod: -0.95, ears: 0.6 },
  dive: { up: 0.25, lean: 0.8, leg: [[0.19, 0.03], [0.1, 0.22], [0.35, 0.24]], tail: [[-0.18, -0.06], [-0.37, -0.17], [-0.58, -0.27]], arms: PAWS.reach, nod: -0.65, ears: 0.5 },
  land: { up: 0.31, lean: 0.42, leg: [[0.2, 0.03], [0.03, 0.24], [0.3, 0.29]], tail: [[-0.18, 0.0], [-0.36, -0.08], [-0.54, -0.24]], arms: PAWS.wave, nod: -0.3 },
  stand: { up: 0.33, lean: 0.04, leg: [[0.15, 0.06], [-0.06, 0.25], [0.2, 0.31]], tail: [[-0.17, 0.13], [-0.33, 0.28], [-0.6, 0.3]], arms: PAWS.hips, nod: 0.05 },
  give: { up: 0.33, lean: 0.24, leg: [[0.15, 0.06], [-0.06, 0.25], [0.2, 0.31]], tail: [[-0.17, 0.12], [-0.33, 0.28], [-0.6, 0.28]], arms: PAWS.reach, nod: -0.05 },
  greet: { up: 0.35, lean: -0.12, leg: [[0.15, 0.07], [-0.05, 0.27], [0.21, 0.33]], tail: [[-0.18, 0.13], [-0.32, 0.29], [-0.56, 0.33]], arms: PAWS.wave, nod: 0.1 },
  // Somersault with the feet first
  roll: { up: 0.25, lean: 1.9, leg: [[0.17, 0.02], [0.05, 0.2], [0.26, 0.31]], tail: [[-0.18, -0.08], [-0.3, -0.24], [-0.24, -0.44]], arms: PAWS.reach, nod: -1.1, ears: 0.8 },
  rest: { up: 0.17, lean: -0.75, leg: [[0.17, -0.02], [0.3, 0.12], [0.5, 0.06]], tail: [[-0.1, 0.12], [-0.02, 0.16], [0.2, 0.16]], arms: PAWS.hips, nod: 0.55 },
} satisfies Record<string, Pose>;
type PoseName = keyof typeof POSES;

interface Coat {
  fur: string;
  belly: string;
  ear: string;
  cap: string;
  scarf: string;
}

const BODY: readonly Dot[] = [[-0.15, 0.04], [-0.145, -0.13], [-0.085, -0.31], [-0.02, -0.43], [0.045, -0.44], [0.085, -0.34], [0.13, -0.16], [0.15, 0.0], [0.08, 0.12], [-0.05, 0.14]];

/** The whole animal in one flat colour, for the moments before and after */
function drawGhost(pen: Pen, color: string, name: PoseName, edge: string) {
  const { up, lean, leg, tail, nod, ears = 0 }: Pose = POSES[name];
  pen.at(0, -up, 1, (p) => {
    const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
    const out = ([x, y]: Dot): Dot => [x * cos - y * sin, x * sin + y * cos];
    const head = out([0.03, -0.49]);
    const turn = lean + nod;
    const inHead = ([x, y]: Dot): Dot => [head[0] + x * Math.cos(turn) - y * Math.sin(turn), head[1] + x * Math.sin(turn) + y * Math.cos(turn)];
    p.form(color, [
      limbOf([[0, 0.02], ...tail], [0.1, 0.07, 0.045, 0.014], 4),
      blobOf(BODY.map(out)),
      limbOf([[0, 0], leg[0]], [0.12, 0.075]),
      limbOf([leg[0], leg[1]], [0.05, 0.028]),
      limbOf([leg[1], leg[2]], [0.032, 0.02]),
      limbOf([out([0.03, -0.42]), head], [0.06, 0.05]),
      blobOf(([[-0.06, 0.0], [-0.02, -0.055], [0.07, -0.03], [0.16, 0.015], [0.15, 0.05], [0.04, 0.05], [-0.03, 0.045]] as Dot[]).map(inHead)),
      limbOf([[-0.03, -0.035], [-0.05 - ears * 0.07, -0.13 + ears * 0.03]].map((d) => inHead(d as unknown as Dot)), [0.024, 0.014]),
    ], 0.012, edge);
  });
}

function drawKangaroo(pen: Pen, coat: Coat, name: PoseName, inPouch: ((pen: Pen) => void) | null, held: ((pen: Pen) => void) | null) {
  const { look } = pen;
  const { fur, belly, ear, cap, scarf } = coat;
  const { up, lean, leg, tail, arms, nod, ears = 0 }: Pose = POSES[name];
  const far = deep(look, fur, 0.26);
  const [knee, heel, toe] = leg;
  const drawHind = (color: string, dx: number, dy: number) => {
    const move = ([x, y]: Dot): Dot => [x + dx, y + dy];
    pen.form(color, limbOf([move(heel), between(move(heel), move(toe), 0.5), move(toe)], [0.03, 0.034, 0.02]));
    pen.form(color, limbOf([move(knee), move(heel)], [0.052, 0.027]));
    if (pen.pixel > 130) pen.line(look.ink, 0.008, between(move(heel), move(toe), 0.86), between(move(heel), move(toe), 1.03));
  };
  pen.at(0, -up, 1, (all) => {
    pen = all;
    drawHind(far, 0.055, -0.018);
    pen.form(fur, limbOf([[0.02, 0.03], ...tail], [0.105, 0.075, 0.047, 0.014]));
    const body = (draw: (p: Pen) => void) => all.at(0, 0, 1, draw, lean);
    const arm = (p: Pen, elbow: Dot, paw: Dot, color: string) => {
      p.form(color, limbOf([[0.055, -0.34], elbow, paw], [0.034, 0.025, 0.019]));
      if (p.pixel > 130) for (const k of [-1, 0, 1]) p.line(look.ink, 0.006, paw, polar(0.026, Math.atan2(paw[1] - elbow[1], paw[0] - elbow[0]) + k * 0.6, ...paw));
    };
    body((p) => {
      arm(p, arms[0], arms[1], far);
      p.form(fur, blobOf(BODY));
      p.form(belly, blobOf([[0.045, -0.4], [0.075, -0.33], [0.118, -0.16], [0.138, 0], [0.075, 0.105], [0.03, 0.03], [0.02, -0.16], [0.02, -0.32]]), 0);
      // What peeks out of the pouch, then the pouch in front of it
      if (inPouch) p.at(0.112, -0.05, 1.3, inPouch, 0.62 - lean * 0.36, false, p.rim / 1.3);
      p.form(light(look, fur, 0.22), (c) => {
        c.moveTo(0.012, -0.075);
        c.quadraticCurveTo(0.1, inPouch ? -0.02 : -0.052, 0.176, -0.085);
        c.bezierCurveTo(0.225, 0.04, 0.14, 0.13, 0.06, 0.115);
        c.bezierCurveTo(0.0, 0.09, -0.012, 0, 0.012, -0.075);
        c.closePath();
      });
      if (p.pixel > 110) p.curve(deep(look, fur, 0.4), 0.006, [[0.02, -0.045], [0.1, inPouch ? 0.006 : -0.024], [0.178, -0.055]]);
    });
    // Thigh
    pen.form(fur, blobOf([[-0.13, -0.02], [-0.04, -0.12], [knee[0] * 0.75, knee[1] - 0.075], [knee[0] + 0.045, knee[1] + 0.005], [knee[0] - 0.01, knee[1] + 0.055], [0.0, 0.12], [-0.1, 0.1]]));
    drawHind(fur, 0, 0);
    pen.form(fur, blobOf([[-0.115, -0.015], [-0.04, -0.105], [knee[0] * 0.75, knee[1] - 0.062], [knee[0] + 0.035, knee[1] + 0.002], [knee[0] - 0.015, knee[1] + 0.044], [0.0, 0.105], [-0.09, 0.085]]), 0);
    if (pen.pixel > 110) pen.curve(deep(look, fur, 0.35), 0.007, [[-0.03, -0.075], [knee[0] * 0.7, knee[1] - 0.035], [knee[0] + 0.0, knee[1] + 0.02]]);
    body((p) => {
      p.form(fur, limbOf([[0.02, -0.36], [0.03, -0.49]], [0.062, 0.046]));
      p.form(scarf, limbOf([[-0.045, -0.395], [0.03, -0.375], [0.09, -0.395]], [0.021, 0.025, 0.021]));
      p.form(scarf, limbOf([[-0.035, -0.39], [-0.1, -0.36 - ears * 0.03], [-0.16, -0.39 - ears * 0.06]], [0.018, 0.022, 0.026]));
      p.at(0.03, -0.5, 1, (head) => {
        const flap = (dx: number, color: string, inner: string | null) => {
          const tip: Dot = [-0.055 - ears * 0.08 + dx, -0.15 + ears * 0.045];
          head.form(color, limbOf([[-0.025 + dx * 0.5, -0.035], between([-0.025 + dx * 0.5, -0.035], tip, 0.55), tip], [0.022, 0.033, 0.009]));
          if (inner && head.pixel > 60) head.form(inner, limbOf([between([-0.025 + dx * 0.5, -0.035], tip, 0.3), tip], [0.016, 0.005]), 0);
        };
        flap(0.05, far, null);
        head.form(fur, blobOf([[-0.062, 0.005], [-0.03, -0.055], [0.045, -0.045], [0.13, -0.002], [0.168, 0.02], [0.155, 0.052], [0.06, 0.056], [-0.03, 0.05]]));
        head.form(belly, blobOf([[0.09, 0.022], [0.15, 0.034], [0.15, 0.05], [0.05, 0.053], [-0.01, 0.045], [0.03, 0.03]]), 0);
        flap(0, fur, ear);
        head.disc(look.ink, 0.16, 0.022, 0.017, 0.014);
        if (head.pixel > 60) {
          head.disc(look.ink, 0.055, -0.006, 0.012, 0.015);
          if (head.pixel > 150) head.disc(look.pale, 0.059, -0.011, 0.0045);
          head.arc(look.ink, 0.007, 0.105, 0.02, 0.026, 0.25 * Math.PI, 0.7 * Math.PI);
        }
        head.form(cap, [(c) => {
          c.moveTo(-0.035, -0.052);
          c.bezierCurveTo(-0.045, -0.115, 0.045, -0.115, 0.05, -0.042);
          c.closePath();
        }, limbOf([[0.03, -0.045], [0.088, -0.036]], [0.009, 0.007])]);
      }, nod);
      arm(p, arms[2], arms[3], fur);
      if (held) p.at(arms[3][0] + 0.02, arms[3][1], 1, held, -lean);
    });
  });
}

// ── Things to post: they stand at (0, 0) and look out upwards, about 0.2 tall ─────────

interface Kit {
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  pale: string;
  ink: string;
  fur: string;
}
type Thing = (pen: Pen, kit: Kit) => void;

function drawLetter(pen: Pen, paper: string, stamp: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    p.box(paper, -0.5, -0.34, 1, 0.68, 0.04);
    p.line(p.look.ink, 0.035, [-0.48, -0.3], [0, 0.08], [0.48, -0.3]);
    p.flat(stamp, 0.2, 0.06, 0.2, 0.2);
  }, turn, false, pen.rim / size);
}

const THINGS: readonly Thing[] = [
  (p, { pale, red, gold, blue }) => {
    drawLetter(p, light(p.look, blue, 0.6), red, 0.05, -0.08, 0.13, 0.5);
    drawLetter(p, pale, red, -0.035, -0.1, 0.15, -0.35);
    drawLetter(p, light(p.look, gold, 0.5), blue, 0.015, -0.05, 0.14, 0.1);
  },
  (p, { gold, red }) => {
    p.box(gold, -0.075, -0.15, 0.15, 0.2, 0.01);
    p.flat(red, -0.014, -0.15, 0.028, 0.2);
    p.flat(red, -0.075, -0.08, 0.15, 0.024);
    for (const s of [-1, 1]) p.ball(red, s * 0.03, -0.167, 0.032, 0.018, s * 0.5);
  },
  // Cactus with a flower
  (p, { green, red, pale }) => {
    p.form(green, [limbOf([[0, 0.02], [0, -0.17]], [0.043, 0.04]), limbOf([[0.02, -0.07], [0.085, -0.075], [0.085, -0.135]], [0.019, 0.021, 0.018]), limbOf([[-0.02, -0.04], [-0.08, -0.05], [-0.08, -0.1]], [0.018, 0.019, 0.017])]);
    for (const [x, y] of [[-0.018, -0.15], [0.016, -0.12], [-0.016, -0.09], [0.018, -0.055], [0.086, -0.11]]) p.line(pale, 0.006, [x - 0.008, y - 0.006], [x + 0.008, y + 0.006]);
    for (let k = 0; k < 5; k++) p.ball(red, ...polar(0.022, k * 1.257, 0, -0.215), 0.017);
    p.disc(pale, 0, -0.215, 0.012);
  },
  // Goldfish in its bowl
  (p, { blue, red, pale }) => {
    p.ball(light(p.look, blue, 0.72), 0, -0.095, 0.098, 0.09);
    p.form(light(p.look, blue, 0.3), (c) => {
      c.arc(0, -0.095, 0.088, 0.02 * Math.PI, 0.98 * Math.PI);
      c.closePath();
    }, 0);
    p.form(red, [ballOf(0.012, -0.075, 0.04, 0.026), polyOf([[-0.02, -0.075], [-0.066, -0.105], [-0.06, -0.045]])], 0.006);
    p.disc(p.look.ink, 0.032, -0.081, 0.007);
    p.arc(pale, 0.01, 0, -0.095, 0.074, 1.1 * Math.PI, 1.35 * Math.PI);
    p.form(pale, ballOf(0, -0.178, 0.062, 0.014));
  },
  // A joey
  (p, { fur, pale, ink }) => {
    for (const s of [-1, 1]) p.form(fur, limbOf([[s * 0.028, -0.13], [s * 0.055, -0.235]], [0.02, 0.012]));
    p.form(fur, ballOf(0.0, -0.095, 0.066, 0.062));
    p.form(pale, ballOf(0.022, -0.07, 0.036, 0.026), 0);
    p.disc(ink, 0.034, -0.082, 0.012, 0.009);
    for (const s of [-1, 1]) p.disc(ink, 0.008 + s * 0.027, -0.108, 0.009, 0.011);
    for (const s of [-1, 1]) p.form(fur, ballOf(s * 0.052, -0.03, 0.02, 0.016));
  },
  // Umbrella
  (p, { plum, ink, pale }) => {
    p.line(ink, 0.013, [0, 0.03], [0, -0.17]);
    p.form(plum, limbOf([[0, -0.02], [0, -0.12], [0, -0.2]], [0.018, 0.03, 0.005]));
    p.curve(pale, 0.006, [[-0.02, -0.06], [0.02, -0.09], [-0.014, -0.13]]);
    p.curve(ink, 0.016, [[0, -0.2], [0.004, -0.245], [0.04, -0.25], [0.045, -0.215]]);
  },
  // Balloon
  (p, { red, pale, ink }) => {
    p.curve(ink, 0.006, [[0, 0], [0.025, -0.1], [0, -0.2]]);
    p.form(red, [ballOf(0, -0.3, 0.078, 0.095), polyOf([[-0.016, -0.195], [0, -0.215], [0.016, -0.195]])]);
    p.arc(pale, 0.012, -0.01, -0.31, 0.05, 1.05 * Math.PI, 1.4 * Math.PI);
  },
  // Horn
  (p, { gold, ink }) => {
    p.form(gold, [limbOf([[-0.02, 0.03], [0, -0.13]], [0.016, 0.018]), polyOf([[-0.018, -0.1], [-0.085, -0.225], [0.095, -0.235], [0.02, -0.1]])]);
    p.form(ink, ballOf(0.005, -0.23, 0.09, 0.02, -0.05));
  },
  // Sunflowers
  (p, { gold, green, ink }) => {
    for (const [x, y, r] of [[-0.05, -0.15, 0.036], [0.055, -0.17, 0.038], [0, -0.23, 0.042]]) {
      p.line(green, 0.016, [x * 0.2, 0.02], [x, y]);
      for (let k = 0; k < 9; k++) p.disc(k % 2 ? gold : deep(p.look, gold, 0.18), ...polar(r, k * 0.698, x, y), r * 0.42);
      p.disc(ink, x, y, r * 0.66);
    }
    p.form(green, blobOf([[0, -0.03], [0.07, -0.09], [0.04, -0.02]]));
  },
  // Two loaves
  (p, { gold, pale }) => {
    for (const [x, t] of [[-0.03, -0.22], [0.035, 0.16]]) p.at(x, 0.02, 1, (q) => {
      q.form(deep(q.look, gold, 0.24), limbOf([[0, 0], [0, -0.1], [0, -0.22]], [0.03, 0.036, 0.024]));
      for (const y of [-0.08, -0.13, -0.18]) q.line(light(q.look, gold, 0.5), 0.012, [-0.018, y + 0.012], [0.016, y - 0.012]);
    }, t);
    p.form(pale, polyOf([[-0.065, 0.03], [-0.085, -0.06], [0.095, -0.07], [0.07, 0.03]]));
  },
  // Clock without numbers
  (p, { blue, pale, ink, gold }) => {
    for (const s of [-1, 1]) p.form(gold, ballOf(s * 0.055, -0.185, 0.032, 0.024, s * 0.6));
    p.ball(blue, 0, -0.1, 0.092);
    p.disc(pale, 0, -0.1, 0.068);
    for (let k = 0; k < 8; k++) p.disc(ink, ...polar(0.054, k * 0.785, 0, -0.1), 0.006);
    p.line(ink, 0.011, [-0.025, -0.13], [0, -0.1], [0.036, -0.108]);
  },
  // Lamp
  (p, { gold, red, ink }) => {
    p.line(ink, 0.016, [0, 0.02], [0, -0.13]);
    p.form(red, polyOf([[-0.045, -0.24], [0.045, -0.24], [0.092, -0.12], [-0.092, -0.12]]));
    for (let k = -2; k < 3; k++) p.disc(gold, k * 0.036, -0.112, 0.013);
  },
  // Guitar, neck up
  (p, { red, ink, gold }) => {
    p.form(red, [ballOf(0, 0.0, 0.085, 0.07), ballOf(0, -0.075, 0.062, 0.055)]);
    p.disc(ink, 0, -0.055, 0.026);
    p.form(ink, limbOf([[0, -0.08], [0, -0.25]], [0.014, 0.012]));
    p.form(gold, boxOf(-0.024, -0.3, 0.048, 0.06, 0.012));
  },
  // Snail that is in a hurry
  (p, { plum, gold, ink, pale }) => {
    p.form(gold, limbOf([[-0.07, -0.02], [0.03, -0.03], [0.085, -0.075], [0.09, -0.12]], [0.024, 0.03, 0.026, 0.024]));
    for (const dx of [-0.012, 0.022]) {
      p.line(gold, 0.01, [0.09 + dx * 0.4, -0.13], [0.09 + dx, -0.18]);
      p.disc(ink, 0.09 + dx, -0.182, 0.01);
    }
    p.ball(plum, -0.02, -0.095, 0.068);
    p.curve(pale, 0.011, Array.from({ length: 12 }, (_, i) => polar(0.052 - i * 0.0042, i * 0.8, -0.02, -0.095)));
  },
  // Teapot
  (p, { blue, pale }) => {
    p.form(blue, limbOf([[0.05, -0.05], [0.1, -0.09], [0.115, -0.15]], [0.024, 0.017, 0.014]));
    p.stroke(p.look.ink, 0.024, (c) => c.arc(-0.085, -0.08, 0.036, 0.4 * Math.PI, 1.6 * Math.PI));
    p.stroke(blue, 0.013, (c) => c.arc(-0.085, -0.08, 0.036, 0.4 * Math.PI, 1.6 * Math.PI));
    p.ball(blue, 0, -0.07, 0.085, 0.075);
    p.form(pale, limbOf([[-0.04, -0.14], [0.04, -0.14]], [0.014, 0.014]));
    p.ball(blue, 0, -0.17, 0.018);
    for (const x of [-0.04, 0, 0.04]) p.disc(pale, x, -0.07, 0.012);
  },
];

// ── Landscape, everything stands on y = 0 ─────────

interface Land {
  look: Look;
  kit: Kit;
  soil: string;
  bark: string;
  tuft: string;
  mound: string;
}

function drawTree(pen: Pen, { look, bark, tuft }: Land, own: readonly number[]) {
  const twigs: Trace[] = [];
  const tips: Dot[] = [];
  const grow = (x: number, y: number, a: number, long: number, wide: number, depth: number, n: number) => {
    const end = polar(long, a, x, y);
    const mid = between([x, y], end, 0.55);
    twigs.push(limbOf([[x, y], [mid[0] + Math.sin(a) * long * 0.09 * (n % 2 ? 1 : -1), mid[1]], end], [wide, wide * 0.82, wide * 0.62], 3));
    if (depth === 0) {
      tips.push(end);
      return;
    }
    const open = 0.42 + frac(own[0] * 7 + n * 0.618) * 0.3;
    grow(...end, a - open, long * 0.74, wide * 0.62, depth - 1, n * 2 + 1);
    grow(...end, a + open * 0.85, long * 0.68, wide * 0.58, depth - 1, n * 2 + 2);
  };
  grow(0, 0.02, -Math.PI / 2 + (own[1] - 0.5) * 0.3, 0.32, 0.034, 3, 0);
  if (own[2] < 0.65) for (const [k, [x, y]] of tips.entries()) if (frac(own[3] + k * 0.618) < 0.8) pen.form(k % 2 ? tuft : light(look, tuft, 0.2), ballOf(x, y - 0.015, 0.09, 0.04, (k % 3) * 0.12 - 0.12));
  pen.form(bark, twigs);
  if (pen.pixel > 120) for (const y of [-0.08, -0.15, -0.23]) pen.line(deep(look, bark, 0.4), 0.008, [-0.016, y], [0.006, y - 0.006]);
}

function drawMound(pen: Pen, { look, mound }: Land, own: readonly number[]) {
  const peaks: readonly Dot[] = [[-0.14, 0.26 + own[0] * 0.14], [0.02, 0.44 + own[1] * 0.18], [0.16, 0.2 + own[2] * 0.14]];
  const cones = peaks.map(([x, tall]): Trace => (c) => {
    c.moveTo(x - 0.1, 0.02);
    c.bezierCurveTo(x - 0.085, -tall * 0.5, x - 0.045, -tall * 0.75, x - 0.02, -tall);
    c.quadraticCurveTo(x, -tall - 0.03, x + 0.024, -tall);
    c.bezierCurveTo(x + 0.04, -tall * 0.7, x + 0.09, -tall * 0.45, x + 0.105, 0.02);
    c.closePath();
  });
  pen.form(mound, cones);
  pen.clip(cones, () => {
    for (const [x, tall] of peaks) {
      pen.form(deep(look, mound, 0.2), blobOf([[x + 0.03, -tall], [x + 0.02, -tall * 0.5], [x + 0.03, 0.02], [x + 0.13, 0.03], [x + 0.08, -tall * 0.5]]), 0);
      if (pen.pixel > 80) for (let k = 1; k < 5; k++) pen.line(deep(look, mound, 0.45), 0.01, [x - 0.05 + (k % 2) * 0.03, -tall * k * 0.2], [x - 0.02 + (k % 2) * 0.03, -tall * k * 0.2 - 0.02]);
    }
  });
  pen.disc(look.ink, 0.0, -0.05, 0.026, 0.032);
}

function drawTuft(pen: Pen, color: string, own: number) {
  pen.form(color, (c) => {
    c.moveTo(-0.09, 0.01);
    for (let k = 0; k < 7; k++) {
      const a = -Math.PI + 0.35 + k * 0.4;
      const [x, y] = polar(0.13 + 0.07 * frac(own + k * 0.618), a, 0, 0);
      c.lineTo(x, y);
      c.lineTo(-0.075 + k * 0.025, -0.02);
    }
    c.lineTo(0.09, 0.01);
    c.closePath();
  }, 0);
}

/** Letter boxes of several kinds, their slot on the left side */
function drawLetterBox(pen: Pen, land: Land, kind: number, color: string, full: boolean) {
  const { look, kit, bark } = land;
  const slot = (x: number, y: number, wide: number) => {
    if (full) drawLetter(pen, kit.pale, kit.red, x, y - 0.035, 0.16, -0.18);
    pen.form(look.ink, boxOf(x - wide / 2, y, wide, 0.026, 0.01), 0);
  };
  if (kind === 0) {
    pen.box(deep(look, color, 0.3), -0.12, -0.06, 0.24, 0.07, 0.015);
    pen.box(color, -0.1, -0.56, 0.2, 0.52, 0.01);
    pen.form(color, (c) => {
      c.moveTo(-0.125, -0.55);
      c.bezierCurveTo(-0.12, -0.68, 0.12, -0.68, 0.125, -0.55);
      c.closePath();
    });
    slot(0, -0.47, 0.13);
    pen.box(kit.pale, -0.055, -0.38, 0.11, 0.08, 0.01);
    for (const k of [-1, 0, 1]) pen.disc(color, k * 0.03, -0.34, 0.01);
    pen.line(deep(look, color, 0.4), 0.01, [-0.07, -0.25], [0.07, -0.25]);
  } else if (kind === 1) {
    pen.form(bark, limbOf([[0.01, 0], [0, -0.34]], [0.024, 0.02]));
    pen.form(color, (c) => {
      c.moveTo(-0.19, -0.32);
      c.lineTo(-0.19, -0.44);
      c.arc(-0.1, -0.44, 0.09, Math.PI, Math.PI * 1.5);
      c.lineTo(0.12, -0.53);
      c.arc(0.12, -0.44, 0.09, Math.PI * 1.5, TAU);
      c.lineTo(0.21, -0.32);
      c.closePath();
    });
    pen.form(kit.pale, (c) => {
      c.moveTo(-0.19, -0.32);
      c.lineTo(-0.19, -0.44);
      c.arc(-0.1, -0.44, 0.09, Math.PI, TAU);
      c.lineTo(-0.01, -0.32);
      c.closePath();
    });
    slot(-0.1, -0.42, 0.1);
    pen.line(look.ink, 0.014, [0.12, -0.42], [0.12, -0.63]);
    pen.poly(kit.red, [[0.12, -0.64], [0.22, -0.605], [0.12, -0.565]]);
  } else if (kind === 2) {
    // A little house on a stump
    pen.form(bark, polyOf([[-0.13, 0.01], [-0.09, -0.26], [0.09, -0.26], [0.13, 0.01]]));
    pen.box(color, -0.13, -0.47, 0.26, 0.21, 0.01);
    pen.poly(kit.red, [[-0.18, -0.46], [0, -0.63], [0.18, -0.46]]);
    slot(0, -0.39, 0.13);
    pen.disc(kit.gold, 0, -0.52, 0.025);
  } else {
    // An old boot
    pen.form(bark, limbOf([[0, 0], [0, -0.24]], [0.02, 0.02]));
    pen.form(color, blobOf([[-0.09, -0.56], [0.07, -0.57], [0.075, -0.38], [0.2, -0.33], [0.22, -0.25], [0.04, -0.24], [-0.09, -0.25], [-0.075, -0.4]]));
    pen.form(deep(look, color, 0.45), limbOf([[-0.09, -0.24], [0.22, -0.24]], [0.018, 0.018]));
    slot(-0.01, -0.5, 0.11);
    if (pen.pixel > 80) for (const y of [-0.43, -0.38, -0.33]) pen.line(kit.pale, 0.012, [0.03, y], [0.08, y + 0.01]);
  }
}

/** Neighbours who wait for the post */
function drawNeighbour(pen: Pen, { look, kit }: Land, kind: number) {
  const { ink, pale } = look;
  const letter = () => drawLetter(pen, pale, kit.blue, 0.2, -0.24, 0.16, 0.2);
  if (kind === 0) {
    // Wombat
    const fur = near(look, 24, look.night ? 0.56 : 0.36);
    for (const x of [-0.17, 0.08]) pen.form(deep(look, fur, 0.25), limbOf([[x, -0.1], [x + 0.03, -0.02]], [0.05, 0.05]));
    pen.form(fur, blobOf([[-0.28, -0.12], [-0.2, -0.3], [0.02, -0.33], [0.18, -0.24], [0.17, -0.06], [-0.05, -0.02], [-0.24, -0.03]]));
    pen.form(fur, [ballOf(0.18, -0.22, 0.12, 0.1), ballOf(0.12, -0.32, 0.034), ballOf(0.22, -0.32, 0.032)]);
    pen.disc(ink, 0.28, -0.22, 0.034, 0.028);
    pen.disc(ink, 0.19, -0.25, 0.014);
    pen.form(fur, limbOf([[0.05, -0.1], [0.12, -0.02]], [0.045, 0.045]));
    pen.arc(ink, 0.012, 0.23, -0.18, 0.03, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (kind === 1) {
    // Lizard with a frill, upright with joy
    const skin = near(look, 95, look.night ? 0.66 : 0.52);
    pen.form(skin, limbOf([[0, -0.1], [-0.14, -0.03], [-0.34, -0.04]], [0.05, 0.03, 0.008]));
    const frill: Dot[] = Array.from({ length: 18 }, (_, k) => polar(k % 2 ? 0.125 : 0.16, (k / 18) * TAU, 0.03, -0.34));
    pen.poly(kit.red, frill);
    pen.disc(light(look, kit.red, 0.35), 0.03, -0.34, 0.09);
    pen.form(skin, [limbOf([[-0.02, -0.06], [0, -0.2], [0.04, -0.33]], [0.055, 0.05, 0.036]), limbOf([[0.02, -0.35], [0.13, -0.34]], [0.044, 0.026])]);
    for (const x of [-0.04, 0.04]) pen.form(skin, limbOf([[0, -0.08], [x, -0.01], [x + 0.05, -0.005]], [0.025, 0.018, 0.012]));
    pen.form(skin, limbOf([[0.02, -0.22], [0.12, -0.22]], [0.018, 0.013]));
    pen.disc(ink, 0.06, -0.37, 0.013);
    letter();
  } else {
    // Echidna
    const quill = near(look, 32, look.night ? 0.44 : 0.28);
    const dome: Dot[] = Array.from({ length: 23 }, (_, k) => polar(k % 2 ? 0.2 : 0.27, Math.PI + (k / 22) * Math.PI, 0, -0.03));
    pen.form(near(look, 30, 0.62), [ballOf(0.19, -0.09, 0.07, 0.06), limbOf([[0.22, -0.08], [0.36, -0.05]], [0.024, 0.011])]);
    pen.poly(quill, [...dome, [0.2, 0.01], [-0.2, 0.01]]);
    for (let k = 1; k < 10; k++) pen.line(light(look, quill, 0.62), 0.012, polar(0.12, Math.PI + k * 0.314, 0, -0.03), polar(0.17, Math.PI + k * 0.314, 0, -0.03));
    pen.disc(ink, 0.2, -0.115, 0.013);
  }
}

// scheme-mode: semantic — the plain in the reddest colour, furs in warm tones, post in all colours
export const kangarooPouchPost: PatternGenerator = {
  name: 'kangaroo-pouch-post',
  displayName: 'Kangaroo Pouch Post',
  description:
    'Kangaroos in postal caps deliver the mail across a red plain. Every leap is a dotted arc that shows the same animal from take-off to landing. A cactus, a goldfish and a joey peek out of the pouches, letters fly, and wombats wait at odd letter boxes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hopSize = getParam(options, paramDefs, 'hopSize');
    const mail = getParam(options, paramDefs, 'mail');
    const landscape = getParam(options, paramDefs, 'landscape');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const level = (day: number, dark: number) => (night ? dark : day);
    // Animals shrink more slowly than the slider grows, so what they carry stays readable.
    const short = Math.min(width, height) / getOversampleScale(options);
    const unit = Math.max(short / granularity ** 0.62, Math.min(short, 84)) * 0.82;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [w, h] = [width / unit / 2, height / unit / 2];
    const pen = new Pen(ctx, look, unit, 0.0045);

    const red = near(look, 12, level(0.62, 0.3));
    const soils = [red, lerpColor(red, near(look, 30, level(0.72, 0.36)), 0.5), lerpColor(red, near(look, 350, level(0.54, 0.24)), 0.55)];
    const kit: Kit = {
      red: near(look, 355, 0.5),
      gold: near(look, 44, 0.76),
      blue: near(look, 210, 0.42),
      green: near(look, 140, 0.44),
      plum: near(look, 290, 0.42),
      pale,
      ink,
      fur: near(look, 30, 0.6),
    };
    const furs = [near(look, 34, level(0.78, 0.8)), near(look, 22, level(0.36, 0.62)), near(look, 215, level(0.72, 0.72)), lerpColor(pale, near(look, 36, 0.8), 0.3), near(look, 300, level(0.4, 0.66))];
    const S = 0.37;
    const gapY = 0.45 * (0.5 + 0.5 * hopSize);
    const cell = 1.26 * hopSize;
    const shiftY = (scene[0] - 0.5) * gapY;
    const crest = (j: number, x: number) => {
      const own = scene[1] * 20 + j * 2.4;
      return shiftY + j * gapY + (Math.sin(x * 1.9 + own) * 0.032 + Math.sin(x * 4.3 + own * 1.7) * 0.012) * (0.4 + landscape);
    };
    const first = Math.floor((-h - shiftY) / gapY) - 1;
    const last = Math.ceil((h - shiftY + 0.62 * hopSize) / gapY) + 1;
    // First the hills with everything that is past or still to come, then the animals of now
    for (const now of [false, true]) for (let j = first; j <= last; j++) {
      const soil = soils[wrapIndex(j, 3)];
      const land: Land = {
        look,
        kit,
        soil,
        bark: distinct(soil, [lerpColor(pale, near(look, 30, 0.7), 0.3), pale], 60),
        tuft: near(look, 100, level(0.6, 0.5)),
        mound: deep(look, near(look, 8, level(0.5, 0.34)), 0.12),
      };
      const move = rolls(place(1, j), 3);
      if (!now) {
      // ── The hill
      const line: Dot[] = [];
      for (let x = Math.floor(-w / 0.12) * 0.12 - 0.12; x < w + 0.24; x += 0.12) line.push([x, crest(j, x)]);
      const lower = Math.min(h + 0.05, crest(j, 0) + gapY + 0.16);
      if (lower > -h) {
        ctx.fillStyle = soil;
        ctx.beginPath();
        traceSmooth(ctx, line, false);
        ctx.lineTo(w + 0.3, lower);
        ctx.lineTo(-w - 0.3, lower);
        ctx.fill();
        pen.curve(light(look, soil, level(0.42, 0.2)), 0.011, line);
        for (const [k, dy] of [[0, 0.07], [1, 0.16], [2, 0.27]]) pen.stroke(k % 2 ? deep(look, soil, 0.13) : light(look, soil, level(0.2, 0.1)), 0.008, (c) => {
          const dash = 0.33 + k * 0.05;
          for (let i = Math.floor(-w / dash) - 1; i * dash < w; i++) for (const [t0, t1] of [[0, 0.48], [0.76, 0.86]]) {
            const [xa, xb] = [(i + t0 + frac(scene[2] * 9 + j * 0.37 + k * 0.6)) * dash, (i + t1 + frac(scene[2] * 9 + j * 0.37 + k * 0.6)) * dash];
            c.moveTo(xa, crest(j, xa) + dy);
            c.quadraticCurveTo((xa + xb) / 2, crest(j, (xa + xb) / 2) + dy, xb, crest(j, xb) + dy);
          }
        });
      }
      // ── Landscape on the crest
      const step = 0.24;
      for (let i = Math.floor(-w / step) - 2; (i - 1) * step < w; i++) {
        const own = rolls(place(2, j, i), 9);
        const x = (i + move[0] + own[0] * 0.6) * step;
        const y = crest(j, x);
        if (y < -h - 0.02 || y > h + 0.5) continue;
        const size = 0.3 + own[1] * 0.16;
        if (own[2] < landscape * 0.22) pen.at(x, y, size * 1.1, (p) => drawTree(p, land, own.slice(3)), 0, own[3] < 0.5, 0.012);
        else if (own[2] < landscape * 0.4) pen.at(x, y, size * 0.85, (p) => drawMound(p, land, own.slice(3)), 0, own[3] < 0.5, 0.012);
        else if (own[2] < 0.35 + landscape * 0.5) for (const k of [0, 1, 2]) pen.at(x + k * 0.05, crest(j, x + k * 0.05) + own[4 + k] * 0.13, 0.3 + own[4 + k] * 0.12, (p) => drawTuft(p, k % 2 ? deep(look, land.tuft, 0.2) : land.tuft, own[5]));
      }
      }
      // ── Leaps
      const way = wrapIndex(j + Math.floor(scene[3] * 2), 2) ? 1 : -1;
      for (let i = Math.floor(-w / cell) - 2; (i - 1) * cell < w; i++) {
        const own = rolls(place(3, j, i), 26);
        const from = (i + scene[6] + j * 0.46 + (own[0] - 0.5) * 0.16) * cell;
        const long = cell * (0.66 + own[1] * 0.08);
        const high = (0.22 + own[2] * 0.2) * hopSize;
        const to = from + long;
        if (to < -w - 0.35 || from > w + 0.7) continue;
        const [a, b] = way > 0 ? [from, to] : [to, from];
        const [ya, yb] = [crest(j, a), crest(j, b)];
        if (Math.min(ya, yb) - high - S > h || Math.max(ya, yb) < -h) continue;
        /** On the arc; `share` makes flatter lines below it */
        const arc = (t: number, share = 1): Dot => [mix(a, b, t), mix(ya, yb, t) - 4 * high * share * t * (1 - t) - 0.012];
        const index = i * 5 + j * 3;
        const color = distinct(soil, [nth(furs, index + scene[4] * 5), nth(furs, index + 2 + scene[4] * 5), nth(furs, index + 3 + scene[4] * 5)], 90);
        const accent = toned(look, pick(brights, own[3]), level(0.44, 0.7));
        // The same animal five times, once in full colour
        const moments: readonly (readonly [number, PoseName])[] = [[0, 'crouch'], [0.17, 'rise'], [0.5, own[4] < 0.24 ? 'roll' : 'float'], [0.81, 'dive'], [1, 'land']];
        const hero = own[5] < 0.26 ? 1 : own[5] < 0.76 ? 2 : own[5] < 0.95 ? 3 : 4;
        const at = (t: number): Dot => {
          const [x, y] = arc(t);
          return [x, y + (t > 0 && t < 1 ? S * 0.12 : 0.012)];
        };
        if (!now) {
        moments.forEach(([t, name], k) => {
          if (k === hero) return;
          const [x, y] = at(t);
          const near = 1 - Math.abs(k - hero) * 0.17;
          pen.at(x, y, S, (p) => drawGhost(p, lerpColor(soil, color, 0.36 * near), name, lerpColor(soil, pale, 0.4 * near)), 0, way < 0);
        });
        // Lines of the leap, the main one dotted
        for (const [share, tone] of [[0.55, 0.22], [0.7, 0.36], [0.85, 0.52]]) pen.curve(lerpColor(soil, pale, tone * level(1, 0.7)), 0.007, Array.from({ length: 13 }, (_, k) => arc(k / 12, share)));
        const dots = Math.round(26 * hopSize + high * 20);
        ctx.fillStyle = pale;
        ctx.beginPath();
        for (let k = 0; k <= dots; k++) {
          const [x, y] = arc(k / dots);
          const r = Math.max(k % 4 ? 0.0075 : 0.012, 0.8 / unit);
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
        ctx.fill();
        for (const [x, y] of [[a, ya], [b, yb]]) {
          const dust = light(look, soil, level(0.5, 0.26));
          pen.form(dust, [-2, -1, 0, 1, 2].map((k) => ballOf(x + k * 0.032, y - 0.004 - (k % 2 ? 0 : 0.008), 0.022 - Math.abs(k) * 0.004, 0.014)), 0);
        }
          continue;
        }
        const [t, name] = moments[hero];
        const [x, y] = at(t);
        const coat: Coat = {
          fur: color,
          belly: distinct(color, [light(look, color, 0.62), deep(look, color, 0.4)], 45),
          ear: lerpColor(color, near(look, 0, 0.7), 0.6),
          cap: distinct(color, [toned(look, pick(brights, own[6]), 0.42), kit.blue, ink], 90),
          scarf: distinct(color, [toned(look, pick(brights, own[7]), 0.52), kit.red, pale], 80),
        };
        const thing = nth(THINGS, i * 7 + j * 4 + scene[5] * THINGS.length);
        // Letters that have fallen out, and joeys that sort them in the air
        const letters = Math.round(mail * 6);
        for (let k = 0; k < letters; k++) {
          const [lx, ly] = arc(clamp(t - 0.12 - k * 0.085 - own[8] * 0.03, -0.1, 1), 1.12);
          pen.at(0, 0, 1, (p) => drawLetter(p, k % 3 ? pale : light(look, nth(brights, k + index), 0.6), nth(brights, k * 2 + index + 1), lx, ly - 0.03 - frac(own[9] + k * 0.618) * 0.1, 0.062, (frac(own[10] + k * 0.382) - 0.5) * 2.2));
        }
        pen.at(x, y, S, (p) => drawKangaroo(p, coat, name, own[11] < 0.25 + mail ? (q) => thing(q, { ...kit, fur: light(look, color, 0.25) }) : null, null), 0, way < 0, 0.012);
        if (own[12] < mail * 0.62) {
          const [jx, jy] = arc(t > 0.5 || (t === 0.5 && own[13] < 0.5) ? t - 0.42 : t + 0.42, 1.35);
          pen.at(jx, jy, S * 0.5, (p) => drawKangaroo(p, { ...coat, fur: nth(furs, index + 3), belly: light(look, nth(furs, index + 3), 0.6), cap: accent }, own[14] < 0.5 ? 'float' : 'rise', null, (q) => drawLetter(q, pale, kit.red, 0.06, -0.02, 0.24, 0.2)), 0, own[15] < 0.5 ? way > 0 : way < 0, 0.018);
        }
        // ── Between two leaps somebody gets a letter
        const free = cell - long;
        const spot = (way > 0 ? to : from) + way * free * 0.62;
        const sy = crest(j, spot);
        if (own[16] < 0.25 + mail * 0.7) {
          pen.at(spot, sy + 0.006, S * 0.74, (p) => drawLetterBox(p, land, Math.floor(own[17] * 4), distinct(soil, [toned(look, pick(brights, own[18]), level(0.5, 0.62)), kit.gold, kit.blue], 70), own[19] < mail), 0, way < 0, 0.014);
          pen.at(spot + way * 0.15, crest(j, spot + way * 0.15) + 0.012, S * 0.72, (p) => drawNeighbour(p, land, Math.floor(own[20] * 3)), 0, way > 0, 0.014);
        } else {
          pen.at(spot, sy + 0.008, S, (p) => drawKangaroo(p, { ...coat, fur: nth(furs, index + 1), belly: light(look, nth(furs, index + 1), 0.6) }, (['stand', 'greet', 'rest', 'give'] as const)[Math.floor(own[21] * 4)], (q) => nth(THINGS, index + 6)(q, kit), null), 0, own[22] < 0.5, 0.012);
        }
      }
    }
    ctx.restore();
  },
};
