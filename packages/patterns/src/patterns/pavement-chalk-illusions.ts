import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  hasWarmth,
  nearestHue,
  pictureTest,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pictureSize', label: 'Picture Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'depth', label: 'Depth', min: 0.5, max: 1.2, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'passersby', label: 'Passers-by', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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
  /** Natural skin tones fit the palette */
  warm: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = new Set(fgColors).size === 1 || strong.length === 0;
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.5, 0.2, 0.68]) : strong,
    single,
    night: contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000'),
    warm,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : tones([0.9, 0.66, 0.78]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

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

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
    /** Colour of the rim, when it is not a dark tone of the fill */
    readonly edge?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, this.edge));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = this.edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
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
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    traceSmooth(ctx, points, closed);
    ctx.stroke();
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, r, from, to);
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

// ── People, one unit tall when upright. Their feet stand at (0, 0). ─────────

/** Joint of a two-part limb that reaches from `a` to `b`. `side` says to which side it bends. */
function joint(a: Dot, b: Dot, first: number, second: number, side: number): { joint: Dot; end: Dot } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const real = Math.hypot(dx, dy) || 0.001;
  const far = Math.min(real, (first + second) * 0.995);
  const [ux, uy] = [dx / real, dy / real];
  const along = (first * first - second * second + far * far) / (2 * far);
  const out = Math.sqrt(Math.max(0, first * first - along * along)) * side;
  return { joint: [a[0] + ux * along - uy * out, a[1] + uy * along + ux * out], end: [a[0] + ux * far, a[1] + uy * far] };
}

/** Two circles and the skin around them */
function traceCapsule(ctx: Ctx, a: Dot, ra: number, b: Dot, rb: number) {
  const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 0.001;
  const way = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const open = Math.acos(Math.max(-1, Math.min(1, (ra - rb) / far)));
  ctx.moveTo(a[0] + Math.cos(way + open) * ra, a[1] + Math.sin(way + open) * ra);
  ctx.arc(a[0], a[1], ra, way + open, way + TAU - open);
  ctx.arc(b[0], b[1], rb, way - open, way + open);
  ctx.closePath();
}

interface Who {
  skin: string;
  hair: string;
  top: string;
  trim: string;
  low: string;
  shoe: string;
  hat: string;
  kind: number;
}

interface Pose {
  hip: Dot;
  lean: number;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  elbows?: readonly [number, number];
  knees?: readonly [number, number];
  /** -1 looks left, 1 looks right, 0 looks at us */
  gaze: number;
}

function dress(look: Look, rand: Rand, floor: string): Who {
  const [a, b, c, d, e, f, g] = rolls(rand, 7);
  const { ink, pale, brights } = look;
  const skin = pick(look.skins, a);
  const top = contrastingColor(skin, [pick(withoutColor(brights, floor), b), pick(brights, c), pale, ink], 1.45);
  const low = contrastingColor(top, [pick([...withoutColor(withoutColor(brights, top), floor), ink, pale], c), ink, pale], 1.4);
  return {
    skin,
    hair: contrastingColor(skin, [pick(look.hairs, d), ink, pale], 1.4),
    top,
    trim: contrastingColor(top, [pale, ink], 1.4),
    low,
    shoe: contrastingColor(low, [pick(brights, e), pale, ink], 1.4),
    hat: contrastingColor(skin, [pick(withoutColor(brights, top), f), ink, pale], 1.4),
    kind: Math.floor(g * 60),
  };
}

function drawFolk(pen: Pen, who: Who, pose: Pose, front?: (hands: readonly Dot[]) => void) {
  const { look, pixel } = pen;
  const rim = pixel > 40 ? 0.022 : 0;
  const { hip, lean, gaze: g } = pose;
  const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
  const at = (up: number, side: number): Dot => [hip[0] + up * sin + side * cos, hip[1] - up * cos + side * sin];
  const bone = (color: string, a: Dot, ra: number, b: Dot, rb: number, edge = rim) => pen.form(color, (c) => traceCapsule(c, a, ra, b, rb), edge);
  const skirt = who.kind % 3 === 1;
  const long = who.kind % 2 === 0;
  for (const i of [0, 1]) {
    const side = i ? 1 : -1;
    const from = at(0, side * 0.05);
    const { joint: knee, end } = joint(from, pose.feet[i], 0.215, 0.215, pose.knees?.[i] ?? -(g || side));
    const bare = skirt || !long;
    bone(bare ? who.skin : who.low, knee, bare ? 0.04 : 0.054, between(knee, end, 0.9), bare ? 0.032 : 0.046);
    const way = g || side;
    bone(who.shoe, [end[0] - way * 0.01, end[1] - 0.03], 0.035, [end[0] + way * 0.055, end[1] - 0.024], 0.027);
    bone(skirt ? who.skin : who.low, from, skirt ? 0.05 : 0.072, knee, skirt ? 0.04 : 0.057);
    if (!bare) bone(who.low, between(knee, from, 0.25), 0.057, between(knee, end, 0.3), 0.052, 0);
  }
  const T = 0.27;
  if (skirt) {
    const [l, r] = [at(-0.02, -0.1), at(-0.02, 0.1)];
    pen.form(who.low, (c) => {
      c.moveTo(...l);
      c.quadraticCurveTo(l[0] - 0.05, l[1] + 0.12, l[0] - 0.09, l[1] + 0.2);
      c.quadraticCurveTo((l[0] + r[0]) / 2, l[1] + 0.25, r[0] + 0.09, r[1] + 0.2);
      c.quadraticCurveTo(r[0] + 0.05, r[1] + 0.12, ...r);
      c.closePath();
    }, rim);
  } else pen.form(who.low, (c) => traceCapsule(c, at(0.01, -0.035), 0.075, at(0.01, 0.035), 0.075), rim);
  bone(who.skin, at(T - 0.02, 0), 0.042, at(T + 0.06, 0), 0.038);
  const shirt = (c: Ctx) => {
    c.moveTo(...at(T + 0.015, -0.055));
    c.quadraticCurveTo(...at(T + 0.01, -0.125), ...at(T - 0.04, -0.13));
    c.quadraticCurveTo(...at(0.1, -0.115), ...at(-0.01, -0.115));
    c.quadraticCurveTo(...at(-0.04, 0), ...at(-0.01, 0.115));
    c.quadraticCurveTo(...at(0.1, 0.115), ...at(T - 0.04, 0.13));
    c.quadraticCurveTo(...at(T + 0.01, 0.125), ...at(T + 0.015, 0.055));
    c.quadraticCurveTo(...at(T - 0.03, 0), ...at(T + 0.015, -0.055));
  };
  pen.form(who.top, shirt, rim);
  if (pixel > 30) {
    pen.clip(shirt, () => {
      if (who.kind % 4 === 0) for (const up of [0.05, 0.12, 0.19]) pen.line(who.trim, 0.028, at(up, -0.15), at(up, 0.15));
      else if (who.kind % 4 === 1) pen.line(who.trim, 0.07, at(0.13, -0.15), at(0.13, 0.15));
      else if (who.kind % 4 === 2) for (const [up, side] of [[0.05, -0.06], [0.05, 0.06], [0.13, 0], [0.21, -0.06], [0.21, 0.06]]) pen.disc(who.trim, ...at(up, side), 0.02);
      else {
        pen.line(who.trim, 0.02, at(0.27, 0), at(-0.03, 0));
        pen.line(who.trim, 0.03, at(0.0, -0.13), at(0.0, 0.13));
      }
    });
  }
  const sleeve = who.kind % 5 < 3;
  const hands = [0, 1].map((i): Dot => {
    const side = i ? 1 : -1;
    const from = at(T - 0.035, side * 0.096);
    const { joint: elbow, end } = joint(from, pose.hands[i], 0.165, 0.165, pose.elbows?.[i] ?? (pose.hands[i][1] < from[1] ? -side : side));
    bone(sleeve ? who.top : who.skin, elbow, sleeve ? 0.042 : 0.034, between(elbow, end, 0.9), sleeve ? 0.035 : 0.027);
    pen.ball(who.skin, ...end, 0.038, 0.034, 0, rim);
    bone(who.top, from, 0.052, sleeve ? elbow : between(from, elbow, 0.65), sleeve ? 0.042 : 0.05);
    bone(sleeve ? who.top : who.skin, sleeve ? between(elbow, from, 0.25) : between(from, elbow, 0.9), sleeve ? 0.041 : 0.034, between(elbow, end, 0.3), sleeve ? 0.039 : 0.031, 0);
    return end;
  });
  front?.(hands);

  const [hx, hy] = at(T + 0.135, g * 0.01);
  pen.at(hx, hy, 1, (head) => {
    const style = who.kind % 6;
    if (style === 1 || style === 3) for (const side of [-1, 1]) head.box(who.hair, side * 0.09 - 0.034, -0.06, 0.068, style === 1 ? 0.21 : 0.15, 0.034, rim);
    head.ball(who.skin, 0, 0, 0.1, 0.105, 0, rim);
    if (g !== 0) head.ball(who.skin, -g * 0.095, 0.015, 0.02, 0.024, 0, rim * 0.7);
    const f = g * 0.032;
    if (pixel > 26) for (const x of [-0.036, 0.036]) head.disc(look.ink, f + x, 0.012, 0.012, 0.017);
    if (pixel > 55) head.arc(deep(look, who.skin, 0.62), 0.011, f + g * 0.006, 0.034, 0.028, 0.15 * Math.PI, 0.85 * Math.PI);
    if (style === 5) head.ball(who.hair, -g * 0.05, -0.13, 0.05, 0.045, 0, rim);
    if (style !== 4 && style !== 2) {
      head.form(who.hair, (c) => {
        c.moveTo(-0.108, 0.02);
        c.bezierCurveTo(-0.125, -0.15, 0.125, -0.15, 0.108, 0.02);
        c.quadraticCurveTo(0.08, -0.05, g * 0.05, -0.052);
        c.quadraticCurveTo(-0.07, -0.05, -0.108, 0.02);
      }, rim);
    } else if (style === 4) {
      // Straw hat
      head.form(who.hat, (c) => c.ellipse(0, -0.045, 0.175, 0.042, 0, 0, TAU), rim);
      head.form(who.hat, (c) => {
        c.moveTo(-0.096, -0.05);
        c.bezierCurveTo(-0.1, -0.165, 0.1, -0.165, 0.096, -0.05);
        c.quadraticCurveTo(0, -0.02, -0.096, -0.05);
      }, rim);
      head.line(contrastingColor(who.hat, [who.trim, look.ink, look.pale], 1.4), 0.02, [-0.088, -0.062], [0, -0.05], [0.088, -0.062]);
    } else {
      // Knitted hat with a bobble
      head.form(who.hat, (c) => {
        c.moveTo(-0.112, -0.02);
        c.bezierCurveTo(-0.125, -0.18, 0.125, -0.18, 0.112, -0.02);
        c.closePath();
      }, rim);
      head.line(light(look, who.hat, 0.5), 0.034, [-0.104, -0.03], [0.104, -0.03]);
      head.ball(light(look, who.hat, 0.5), 0, -0.155, 0.034, 0.034, 0, rim);
    }
  }, lean * 0.35);
}

// ── Chalk pictures, one unit wide. The middle is at (0, 0). ─────────────────

interface Chalk {
  /** The three strongest colours of this picture */
  a: string;
  b: string;
  c: string;
  water: string;
  leaf: string;
  stone: string;
  gold: string;
  rand: Rand;
  /** How deep the drawn holes look */
  depth: number;
}

type Picture = (pen: Pen, chalk: Chalk) => void;

/** Uneven round outline, such as a hole broken through the ground */
function ragged(rand: Rand, rx: number, ry: number, n: number, rough: number): Dot[] {
  return Array.from({ length: n }, (_, i): Dot => {
    const a = ((i + (rand() - 0.5) * 0.5) / n) * TAU;
    const r = 1 + (rand() - 0.5) * rough;
    return [Math.cos(a) * rx * r, Math.sin(a) * ry * r];
  });
}

const tracePoints = (points: readonly Dot[]) => (c: Ctx) => {
  points.forEach((p, i) => (i === 0 ? c.moveTo(...p) : c.lineTo(...p)));
  c.closePath();
};

/** A hole whose far wall goes down in bands that get darker */
function drawPit(pen: Pen, chalk: Chalk, edge: readonly Dot[], wall: string, bands: number, inside: () => void) {
  const { look } = pen;
  const fall = 0.19 * chalk.depth;
  pen.form(light(look, wall, 0.35), tracePoints(edge), 0.03);
  pen.clip(tracePoints(edge), () => {
    for (let k = 0; k <= bands; k++) {
      const t = k / bands;
      const moved = edge.map(([x, y]): Dot => [x * (1 - t * 0.12), y * (1 - t * 0.1) + 0.012 + fall * t]);
      pen.form(lerpColor(light(look, wall, 0.12), look.ink, 0.12 + t * 0.8), tracePoints(moved), 0);
    }
    inside();
  });
  // Broken lip
  const { ctx } = pen;
  ctx.beginPath();
  tracePoints(edge)(ctx);
  ctx.strokeStyle = look.pale;
  ctx.lineWidth = Math.max(0.011, 1.4 / pen.pixel);
  ctx.lineJoin = 'round';
  ctx.stroke();
}

/** Steps that lead down to the right along the far wall */
const stairs: Picture = (pen, chalk) => {
  const { look, pixel } = pen;
  const { a, b, gold, depth } = chalk;
  const edge: Dot[] = [[-0.43, -0.27], [0.43, -0.27], [0.5, 0.27], [-0.5, 0.27]];
  pen.clip(tracePoints(edge), () => {
    pen.flat(look.ink, -0.6, -0.4, 1.2, 0.8);
    const steps = 9;
    const w = 0.9 / steps;
    const drop = 0.052 * depth;
    // Far wall with courses of stone
    for (let k = 0; k < steps; k++) {
      const [x0, x1, d] = [-0.45 + k * w, -0.45 + (k + 1) * w + 0.004, (k + 1) * drop];
      const dark = Math.min(0.9, 0.06 + k * 0.1);
      pen.facet(lerpColor(light(look, a, 0.15), look.ink, dark), [x0, -0.3], [x1, -0.3], [x1, -0.27 + d], [x0, -0.27 + d]);
      for (let c = 1; c * 0.052 < d; c++) pen.line(lerpColor(look.pale, look.ink, 0.35 + dark * 0.6), 0.005, [x0, -0.27 + c * 0.052], [x1, -0.27 + c * 0.052]);
    }
    for (let k = 0; k < steps; k++) {
      const slant = (x: number, y: number): Dot => [x * (1 + ((y + 0.27) / 0.54) * 0.16), y];
      const [x0, x1, d] = [-0.45 + k * w, -0.45 + (k + 1) * w, (k + 1) * drop];
      const dark = Math.min(0.92, k * 0.105);
      const tread = lerpColor(light(look, b, 0.45), look.ink, dark);
      const quad = [slant(x0, -0.27 + d), slant(x1, -0.27 + d), slant(x1 + 0.01, 0.36 + d), slant(x0, 0.36 + d)];
      pen.facet(tread, ...quad);
      pen.line(lerpColor(look.pale, look.ink, dark * 0.95), 0.012, quad[1], quad[2]);
      if (pixel > 120) for (const t of [0.3, 0.55, 0.8]) pen.line(lerpColor(look.pale, look.ink, 0.2 + dark * 0.8), 0.004, between(quad[0], quad[3], t), between(quad[1], quad[2], t));
      // The edge of each step catches the light
      pen.facet(lerpColor(look.pale, look.ink, dark * 0.8), quad[1], [quad[1][0] - 0.016, quad[1][1]], [quad[2][0] - 0.016, quad[2][1]], quad[2]);
    }
    // Lamp on the wall
    const [lx, ly] = [0.12, -0.14];
    pen.disc(withAlpha(gold, 0.3), lx, ly, 0.13);
    pen.disc(withAlpha(gold, 0.45), lx, ly, 0.07);
    pen.box(gold, lx - 0.02, ly - 0.035, 0.04, 0.06, 0.012, 0.008);
  });
  pen.form(withAlpha(look.pale, 0), tracePoints(edge), 0.016);
  pen.line(light(look, look.ink, 0.5), 0.006, [-0.41, -0.255], [0.41, -0.255]);
};

const shark: Picture = (pen, chalk) => {
  const { look, pixel } = pen;
  const { rand, water, c, depth } = chalk;
  const edge = ragged(rand, 0.47, 0.3, 15, 0.2);
  drawPit(pen, chalk, edge, chalk.stone, 3, () => {
    const pool = edge.map(([x, y]): Dot => [x * 0.95, y * 0.93 + 0.075 * depth]);
    pen.form(lerpColor(water, look.ink, 0.35), tracePoints(pool), 0.012);
    for (const [rx, ry, t] of [[0.36, 0.2, 0.2], [0.27, 0.145, 0.05], [0.19, 0.095, -0.2]]) {
      pen.ball(lerpColor(water, t < 0 ? look.pale : look.ink, Math.abs(t)), 0, 0.12, rx, ry, 0, 0.007);
    }
  });
  // It comes up out of the water, and over the far edge
  const skin = contrastingColor(water, [lerpColor(look.ink, look.pale, 0.55), look.pale, look.ink], 1.25);
  const belly = light(look, skin, 0.75);
  pen.blob(deep(look, skin, 0.2), [[-0.17, 0.1], [-0.36, 0.06], [-0.4, 0.13], [-0.2, 0.17]]);
  pen.blob(deep(look, skin, 0.2), [[0.17, 0.1], [0.36, 0.06], [0.4, 0.13], [0.2, 0.17]]);
  pen.blob(skin, [[-0.18, 0.18], [-0.2, 0.0], [-0.19, -0.18], [-0.11, -0.33], [0, -0.42], [0.11, -0.33], [0.19, -0.18], [0.2, 0.0], [0.18, 0.18]]);
  pen.blob(belly, [[-0.12, 0.19], [-0.15, 0.06], [-0.1, 0.02], [0.1, 0.02], [0.15, 0.06], [0.12, 0.19]], 0);
  // Open mouth, the snout points at us
  pen.blob(lerpColor(look.ink, c, 0.5), [[-0.155, -0.03], [-0.13, -0.17], [0, -0.235], [0.13, -0.17], [0.155, -0.03], [0.08, 0.065], [-0.08, 0.065]], 0.012);
  pen.blob(look.ink, [[-0.09, -0.03], [-0.075, -0.12], [0, -0.16], [0.075, -0.12], [0.09, -0.03], [0, 0.025]], 0);
  const teeth = (n: number, from: number, to: number, rx: number, ry: number, cy: number, inward: number) => {
    for (let i = 0; i < n; i++) {
      const [a0, a1] = [mix(from, to, i / n), mix(from, to, (i + 1) / n)];
      const am = (a0 + a1) / 2;
      pen.facet(look.pale, [Math.cos(a0) * rx, cy + Math.sin(a0) * ry], [Math.cos(a1) * rx, cy + Math.sin(a1) * ry], [Math.cos(am) * rx * inward, cy + Math.sin(am) * ry * inward]);
    }
  };
  teeth(10, Math.PI * 1.02, TAU - 0.06, 0.148, 0.175, -0.05, 0.68);
  teeth(8, 0.25, Math.PI - 0.25, 0.14, 0.105, -0.04, 0.62);
  for (const side of [-1, 1]) {
    pen.ball(look.pale, side * 0.118, -0.245, 0.026, 0.03, side * 0.4, 0.009);
    pen.disc(look.ink, side * 0.115, -0.243, 0.013, 0.016);
    if (pixel > 120) {
      for (const y of [0.05, 0.085, 0.12]) pen.line(deep(look, skin, 0.5), 0.008, [side * 0.185, y - 0.03], [side * 0.155, y + 0.01]);
      pen.disc(deep(look, skin, 0.55), side * 0.03, -0.35, 0.008);
    }
  }
  // Splash
  for (let i = 0; i < 13; i++) {
    const a = Math.PI * (1.12 + (i / 12) * 1.76) - Math.PI / 2 - 0.65;
    const [x, y] = [Math.sin(a) * 0.25, 0.16 + Math.cos(a) * -0.02 + rand() * 0.03];
    pen.ball(i % 3 ? look.pale : light(look, water, 0.5), x, y, 0.028 + rand() * 0.024, 0.028 + rand() * 0.02, 0, 0);
  }
  for (const [x, y, r] of [[-0.3, -0.12, 0.018], [0.29, -0.16, 0.022], [-0.26, -0.28, 0.013], [0.24, -0.33, 0.012], [0.36, -0.03, 0.014]]) pen.ball(light(look, water, 0.6), x, y, r, r * 1.35, 0, 0.007);
};

const bridge: Picture = (pen, chalk) => {
  const { look, pixel } = pen;
  const { rand, a, b, water, stone, depth } = chalk;
  const n = 11;
  const top = Array.from({ length: n }, (_, i): Dot => [-0.56 + (i / (n - 1)) * 1.12, -0.17 + (rand() - 0.5) * 0.09 + (i === 0 || i === n - 1 ? 0.16 : 0)]);
  const low = Array.from({ length: n }, (_, i): Dot => [0.56 - (i / (n - 1)) * 1.12, 0.21 + (rand() - 0.5) * 0.08 - (i === 0 || i === n - 1 ? 0.17 : 0)]);
  const edge = [...top, ...low];
  pen.form(look.ink, tracePoints(edge), 0.03);
  pen.clip(tracePoints(edge), () => {
    // Layers of the far cliff
    const layers = [light(look, a, 0.4), a, light(look, stone, 0.2), b, deep(look, a, 0.2)];
    const tall = 0.056 * depth;
    for (let k = 0; k < 6; k++) {
      const shade = Math.min(0.92, k * 0.17);
      const line = top.map(([x, y], i): Dot => [x, y + k * tall + (i % 2) * 0.012]);
      pen.poly(lerpColor(layers[k % 5], look.ink, shade), [...line, [0.6, 0.5], [-0.6, 0.5]], 0);
      if (pixel > 100) for (let i = 0; i < n - 1; i++) pen.line(lerpColor(look.pale, look.ink, 0.35 + shade * 0.62), 0.005, between(line[i], line[i + 1], 0.4), [between(line[i], line[i + 1], 0.4)[0], between(line[i], line[i + 1], 0.4)[1] + tall * 0.7]);
    }
    pen.poly(lerpColor(look.ink, a, 0.06), [...top.map(([x, y], i): Dot => [x, y + 6 * tall + (i % 2) * 0.014]), [0.6, 0.5], [-0.6, 0.5]], 0);
    // River far below
    pen.curve(lerpColor(water, look.ink, 0.25), 0.03, [[-0.6, 0.17], [-0.3, 0.19], [0, 0.165], [0.3, 0.185], [0.6, 0.165]]);
    pen.curve(light(look, water, 0.5), 0.007, [[-0.5, 0.176], [-0.3, 0.186], [0.05, 0.164], [0.3, 0.18]]);
  });
  pen.curve(look.pale, 0.012, top);
  // Rope bridge, wider towards us
  const planks = 12;
  const at = (t: number, side: number): Dot => {
    const half = mix(0.062, 0.115, t);
    return [side * half + 0.03 * Math.sin(t * 3) - 0.02, mix(-0.2, 0.25, t) + Math.sin(t * Math.PI) * 0.035];
  };
  const rope = look.pale;
  for (let k = 0; k < planks; k++) {
    if (k === 7) continue;
    const [t0, t1] = [(k + 0.12) / planks, (k + 0.82) / planks];
    pen.poly(k % 2 ? light(look, b, 0.35) : light(look, b, 0.55), [at(t0, -1), at(t0, 1), at(t1, 1), at(t1, -1)], 0.008);
  }
  for (const side of [-1, 1]) {
    const rail = Array.from({ length: 9 }, (_, i): Dot => {
      const [x, y] = at(i / 8, side * 1.12);
      return [x, y - mix(0.075, 0.12, i / 8) + Math.sin((i / 8) * Math.PI) * 0.03];
    });
    pen.curve(rope, 0.012, rail);
    for (let i = 0; i < 9; i++) pen.line(rope, 0.007, rail[i], at(i / 8, side * 1.03));
    for (const t of [0, 1]) pen.line(deep(look, b, 0.35), 0.026, at(t, side * 1.12), [at(t, side * 1.12)[0], at(t, side * 1.12)[1] - mix(0.095, 0.145, t)]);
  }
};

const tower: Picture = (pen, chalk) => {
  const { look, pixel } = pen;
  const { rand, a, b, c, water, stone, leaf, gold } = chalk;
  const edge = ragged(rand, 0.42, 0.2, 14, 0.12).map(([x, y]): Dot => [x, y + 0.15]);
  drawPit(pen, chalk, edge, stone, 2, () => {
    pen.form(lerpColor(water, look.ink, 0.3), tracePoints(edge.map(([x, y]): Dot => [x * 0.95, y + 0.045])), 0.008);
    for (const [x, y, w] of [[-0.28, 0.2, 0.06], [0.26, 0.23, 0.07], [-0.2, 0.29, 0.05], [0.31, 0.15, 0.04]]) pen.line(light(look, water, 0.6), 0.007, [x - w, y], [x + w, y]);
  });
  const wall = light(look, stone, 0.35);
  const body = (x: number, base: number, top: number, w0: number, w1: number, roofed: boolean) => {
    const shape: Dot[] = [[x - w0, base], [x - w1, top], [x + w1, top], [x + w0, base]];
    const trace = (g: Ctx) => {
      g.moveTo(...shape[0]);
      g.lineTo(...shape[1]);
      g.lineTo(...shape[2]);
      g.lineTo(...shape[3]);
      g.quadraticCurveTo(x, base + w0 * 0.42, ...shape[0]);
    };
    pen.form(wall, trace);
    pen.clip(trace, () => {
      pen.facet(withAlpha(look.ink, 0.42), [x + w0 * 0.25, base + 0.1], [x + w1 * 0.3, top], [x + w1 * 1.2, top], [x + w0 * 1.3, base + 0.1]);
      pen.facet(withAlpha(look.ink, 0.2), [x - w0 * 0.1, base + 0.1], [x - w1 * 0.05, top], [x + w1 * 0.35, top], [x + w0 * 0.3, base + 0.1]);
      if (pixel < 90) return;
      const rows = Math.round((base - top) / 0.045);
      for (let r = 1; r < rows; r++) {
        const y = mix(top, base, r / rows);
        const w = mix(w1, w0, r / rows);
        pen.curve(withAlpha(look.ink, 0.34), 0.0055, [[x - w, y - w * 0.03], [x, y + w * 0.22], [x + w, y - w * 0.03]]);
        for (let i = 0; i < 4; i++) {
          const px = x - w + ((i + 0.3 + (r % 2) * 0.5) / 4) * w * 2;
          const py = y + w * 0.2 * (1 - ((px - x) / w) ** 2);
          pen.line(withAlpha(look.ink, 0.34), 0.0055, [px, py], [px, py - (base - top) / rows]);
        }
      }
    });
    if (roofed) {
      pen.form(a, (g) => {
        g.moveTo(x - w1 * 1.35, top + 0.012);
        g.lineTo(x, top - 0.16);
        g.lineTo(x + w1 * 1.35, top + 0.012);
        g.quadraticCurveTo(x, top + w1 * 0.55, x - w1 * 1.35, top + 0.012);
      });
      pen.facet(withAlpha(look.ink, 0.3), [x, top - 0.155], [x + w1 * 1.32, top + 0.012], [x + w1 * 0.2, top + 0.03]);
    }
  };
  body(-0.19, 0.17, -0.09, 0.065, 0.07, true);
  body(0.2, 0.19, -0.02, 0.06, 0.066, true);
  body(0, 0.24, -0.27, 0.13, 0.155, false);
  // Battlements and the platform on top
  pen.ball(wall, 0, -0.29, 0.178, 0.062);
  pen.ball(lerpColor(look.ink, stone, 0.3), 0, -0.295, 0.14, 0.043, 0, 0.007);
  for (let i = 0; i < 7; i++) {
    const t = Math.PI * (0.05 + (i / 6) * 0.9);
    const [x, y] = [Math.cos(t) * 0.168, -0.288 + Math.sin(t) * 0.056];
    pen.box(i > 3 ? light(look, wall, 0.3) : deep(look, wall, 0.12), x - 0.02, y - 0.05, 0.04, 0.058, 0.004, 0.009);
  }
  pen.line(deep(look, b, 0.4), 0.011, [0, -0.3], [0, -0.47]);
  pen.blob(b, [[0.004, -0.47], [0.07, -0.455], [0.14, -0.475], [0.13, -0.42], [0.07, -0.4], [0.004, -0.41]], 0.009);
  // Windows, door and ivy
  for (const [x, y, s] of [[-0.05, -0.14, 1], [0.05, -0.02, 1], [-0.19, 0.03, 0.72], [0.2, 0.07, 0.72]]) {
    pen.box(gold, x - 0.018 * s, y - 0.04 * s, 0.036 * s, 0.07 * s, [0.018 * s, 0.018 * s, 0, 0], 0.01);
  }
  pen.box(c, -0.045, 0.14, 0.09, 0.135, [0.045, 0.045, 0, 0], 0.012);
  for (const x of [-0.015, 0.015]) pen.line(deep(look, c, 0.5), 0.006, [x, 0.16], [x, 0.265]);
  for (let i = 0; i < 9; i++) pen.disc(i % 2 ? leaf : light(look, leaf, 0.3), -0.115 + Math.sin(i * 1.7) * 0.016, 0.2 - i * 0.034, 0.024 - i * 0.0012, 0.018);
};

const falls: Picture = (pen, chalk) => {
  const { look, pixel } = pen;
  const { rand, water, stone, c, depth } = chalk;
  const edge: Dot[] = [[-0.4, -0.28], [0.4, -0.28], [0.48, 0.27], [-0.48, 0.27]];
  const fall = 0.36 * depth;
  pen.clip(tracePoints(edge), () => {
    pen.flat(look.ink, -0.6, -0.4, 1.2, 0.9);
    const back: Dot[] = [[-0.4, -0.28], [0.4, -0.28], [0.24, -0.28 + fall], [-0.24, -0.28 + fall]];
    const sides = [[[-0.4, -0.28], [-0.24, -0.28 + fall], [-0.26, 0.34], [-0.48, 0.27]], [[0.4, -0.28], [0.24, -0.28 + fall], [0.26, 0.34], [0.48, 0.27]]] as const;
    pen.facet(lerpColor(water, look.ink, 0.12), ...back);
    pen.facet(lerpColor(water, look.ink, 0.42), ...sides[0]);
    pen.facet(lerpColor(water, look.ink, 0.28), ...sides[1]);
    // Falling water
    for (let i = 0; i < (pixel > 120 ? 30 : 14); i++) {
      const u = (i + rand() * 0.8) / (pixel > 120 ? 30 : 14);
      const [t0, t1] = [rand() * 0.3, 0.5 + rand() * 0.5];
      pen.line(lerpColor(water, look.pale, 0.35 + rand() * 0.6), 0.008 + rand() * 0.008, between(between(back[0], back[1], u), between(back[3], back[2], u), t0), between(between(back[0], back[1], u), between(back[3], back[2], u), t1));
    }
    for (const [k, side] of sides.entries()) {
      for (let i = 0; i < 12; i++) {
        const u = (i + rand() * 0.8) / 12;
        const [p, q] = [between(side[0], side[3], u), between(side[1], side[2], u)];
        pen.line(lerpColor(water, look.pale, (k ? 0.55 : 0.35) + rand() * 0.3), 0.009, between(p, q, rand() * 0.25), between(p, q, 0.45 + rand() * 0.5));
      }
    }
    pen.facet(lerpColor(look.ink, water, 0.1), back[3], back[2], sides[1][2], sides[0][2]);
    // Mist and a whirl at the bottom
    const floor = -0.28 + fall;
    for (let i = 0; i < 14; i++) pen.disc(lerpColor(water, look.pale, 0.6 + (i % 3) * 0.15), -0.24 + (i / 13) * 0.48, floor + 0.005 + (i % 2) * 0.016, 0.034, 0.024);
    for (const [rx, t] of [[0.17, 0.3], [0.11, 0.55], [0.055, 0.8]]) pen.ball(lerpColor(look.ink, water, t), 0, floor + 0.12, rx, rx * 0.5, 0, 0);
  });
  // Bright water flows over the slabs to the edge
  const lip = (from: Dot, to: Dot, out: Dot) => {
    const line = Array.from({ length: 9 }, (_, i): Dot => {
      const [x, y] = between(from, to, i / 8);
      const far = i === 0 || i === 8 ? 0.3 : 0.7 + rand() * 0.6;
      return [x + out[0] * far, y + out[1] * far];
    });
    pen.form(light(look, water, 0.25), (g) => {
      traceSmooth(g, line, false);
      g.lineTo(...to);
      g.lineTo(...from);
      g.closePath();
    }, 0.012);
  };
  lip(edge[0], edge[1], [0, -0.07]);
  lip(edge[3], edge[0], [-0.07, 0]);
  lip(edge[1], edge[2], [0.07, 0]);
  pen.line(look.pale, 0.016, edge[0], edge[1]);
  pen.line(look.pale, 0.012, edge[0], edge[3]);
  pen.line(look.pale, 0.012, edge[1], edge[2]);
  // A little boat hangs over the edge
  pen.at(0.13, -0.27, 0.2, (p) => {
    p.poly(light(look, stone, 0.8), [[0.02, -0.18], [0.02, -0.85], [0.42, -0.24]], 0.03);
    p.poly(c, [[-0.03, -0.18], [-0.03, -0.72], [-0.32, -0.22]], 0.03);
    p.form(c, (g) => {
      g.moveTo(-0.5, -0.14);
      g.lineTo(0.55, -0.14);
      g.quadraticCurveTo(0.4, 0.16, 0.2, 0.16);
      g.lineTo(-0.28, 0.16);
      g.quadraticCurveTo(-0.44, 0.08, -0.5, -0.14);
    }, 0.03);
    p.line(look.pale, 0.05, [-0.42, 0], [0.44, 0]);
  }, 0.38);
};

const space: Picture = (pen, chalk) => {
  const { look, pixel } = pen;
  const { rand, a, b, c, gold, stone } = chalk;
  const edge = ragged(rand, 0.46, 0.31, 16, 0.16);
  drawPit(pen, chalk, edge, stone, 2, () => {
    pen.form(lerpColor(look.ink, b, 0.1), tracePoints(edge.map(([x, y]): Dot => [x * 0.95, y * 0.95 + 0.055])), 0.006);
    pen.blob(lerpColor(look.ink, a, 0.38), [[-0.45, 0.2], [-0.2, 0.02], [0.05, 0.04], [0.45, -0.2], [0.45, -0.02], [0.12, 0.17], [-0.15, 0.17], [-0.4, 0.32]], 0);
    pen.blob(lerpColor(look.ink, a, 0.62), [[-0.38, 0.19], [-0.15, 0.07], [0.08, 0.08], [0.4, -0.1], [0.12, 0.12], [-0.13, 0.13]], 0);
    for (let i = 0; i < (pixel > 100 ? 46 : 20); i++) {
      const s = 0.003 + rand() ** 3 * 0.011;
      const [x, y] = [(rand() - 0.5) * 0.9, (rand() - 0.42) * 0.62];
      pen.facet(i % 4 ? look.pale : gold, [x - s, y], [x, y - s * 1.6], [x + s, y], [x, y + s * 1.6]);
    }
    // Planet with a ring
    pen.at(-0.2, 0.02, 0.2, (p) => {
      const ring = (from: number, to: number) => {
        const { ctx } = p;
        ctx.strokeStyle = light(look, c, 0.5);
        ctx.lineWidth = 0.1;
        ctx.beginPath();
        ctx.ellipse(0, 0, 0.82, 0.2, -0.35, from, to);
        ctx.stroke();
      };
      ring(Math.PI, TAU);
      p.ball(b, 0, 0, 0.5, 0.5, 0, 0.035);
      p.clip((g) => g.arc(0, 0, 0.5, 0, TAU), () => {
        for (const [y, w] of [[-0.24, 0.08], [0.02, 0.12], [0.28, 0.07]]) p.curve(light(look, b, 0.4), w, [[-0.6, y + 0.14], [0, y], [0.6, y - 0.24]]);
        p.disc(withAlpha(look.ink, 0.35), 0.26, 0.24, 0.46);
      });
      ring(0, Math.PI);
    });
    pen.ball(light(look, a, 0.3), 0.06, 0.24, 0.04, 0.04, 0, 0.007);
    pen.disc(deep(look, a, 0.2), 0.05, 0.235, 0.012);
  });
  // The rocket flies out towards us
  pen.at(0.2, -0.06, 0.4, (p) => {
    p.blob(gold, [[-0.13, 0.4], [-0.17, 0.62], [-0.05, 0.56], [0, 0.85], [0.06, 0.57], [0.17, 0.64], [0.13, 0.4]], 0.025);
    p.blob(look.pale, [[-0.06, 0.4], [-0.05, 0.52], [0, 0.62], [0.05, 0.52], [0.06, 0.4]], 0);
    for (const side of [-1, 1]) p.poly(c, [[side * 0.17, 0.1], [side * 0.38, 0.32], [side * 0.36, 0.5], [side * 0.14, 0.36]], 0.025);
    p.blob(light(look, stone, 0.8), [[0, -0.62], [0.19, -0.3], [0.22, 0.08], [0.13, 0.42], [-0.13, 0.42], [-0.22, 0.08], [-0.19, -0.3]], 0.03);
    p.form(c, (g) => {
      g.moveTo(0, -0.64);
      g.quadraticCurveTo(0.14, -0.47, 0.18, -0.3);
      g.quadraticCurveTo(0, -0.22, -0.18, -0.3);
      g.quadraticCurveTo(-0.14, -0.47, 0, -0.64);
    }, 0.025);
    p.ball(b, 0, -0.06, 0.1, 0.1, 0, 0.04);
    p.disc(look.pale, -0.03, -0.09, 0.03);
    p.facet(withAlpha(look.ink, 0.22), [0.06, 0.42], [0.09, 0], [0.08, -0.25], [0.18, -0.3], [0.22, 0.08], [0.13, 0.42]);
  }, 0.42);
};

const tentacles: Picture = (pen, chalk) => {
  const { look, pixel } = pen;
  const { rand, a, b, water, stone, gold } = chalk;
  const edge = ragged(rand, 0.4, 0.23, 14, 0.18).map(([x, y]): Dot => [x, y + 0.05]);
  drawPit(pen, chalk, edge, stone, 3, () => {
    pen.form(lerpColor(water, look.ink, 0.55), tracePoints(edge.map(([x, y]): Dot => [x * 0.93, y * 0.92 + 0.07])), 0.008);
    // Two eyes in the dark
    pen.ball(deep(look, a, 0.25), 0, 0.15, 0.17, 0.105, 0, 0.014);
    for (const side of [-1, 1]) {
      pen.ball(gold, side * 0.068, 0.115, 0.048, 0.05, 0, 0.012);
      pen.disc(look.ink, side * 0.066, 0.12, 0.013, 0.034);
    }
  });
  const arms: readonly (readonly Dot[])[] = [
    [[-0.19, 0.14], [-0.31, 0.02], [-0.27, -0.2], [-0.38, -0.33], [-0.49, -0.25], [-0.43, -0.17]],
    [[0.2, 0.14], [0.33, 0.06], [0.28, -0.12], [0.38, -0.3], [0.5, -0.24], [0.45, -0.14]],
    [[-0.08, 0.05], [-0.13, -0.14], [-0.02, -0.28], [-0.09, -0.42], [-0.2, -0.38], [-0.17, -0.31]],
    [[0.1, 0.05], [0.12, -0.1], [0.2, -0.22], [0.14, -0.36], [0.23, -0.43], [0.28, -0.36]],
    [[-0.24, 0.2], [-0.4, 0.2], [-0.47, 0.1], [-0.55, 0.16], [-0.51, 0.22]],
    [[0.24, 0.21], [0.38, 0.27], [0.49, 0.2], [0.55, 0.27], [0.49, 0.32]],
  ];
  for (const [k, spine] of arms.entries()) {
    const smooth: Dot[] = [];
    for (let i = 0; i + 1 < spine.length; i++) {
      const [p, q, r, s] = [spine[Math.max(0, i - 1)], spine[i], spine[i + 1], spine[Math.min(spine.length - 1, i + 2)]];
      for (let j = 0; j < 10; j++) {
        const t = j / 10;
        const spline = (m: 0 | 1) => 0.5 * (2 * q[m] + (r[m] - p[m]) * t + (2 * p[m] - 5 * q[m] + 4 * r[m] - s[m]) * t * t + (3 * q[m] - p[m] - 3 * r[m] + s[m]) * t * t * t);
        smooth.push([spline(0), spline(1)]);
      }
    }
    const n = smooth.length;
    const [left, right, cups]: [Dot[], Dot[], [Dot, number][]] = [[], [], []];
    smooth.forEach(([x, y], i) => {
      const [p, q] = [smooth[Math.max(0, i - 1)], smooth[Math.min(n - 1, i + 1)]];
      const far = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const half = mix(0.06, 0.004, (i / n) ** 1.1);
      const [nx, ny] = [-(q[1] - p[1]) / far, (q[0] - p[0]) / far];
      left.push([x + nx * half, y + ny * half]);
      right.push([x - nx * half, y - ny * half]);
      const side = k % 2 ? 1 : -1;
      if (i % 4 === 1 && i < n - 6) cups.push([[x + nx * half * 0.45 * side, y + ny * half * 0.45 * side], half * 0.36]);
    });
    pen.poly(a, [...left, ...right.reverse()], 0.016);
    if (pixel > 70) for (const [[x, y], r] of cups) pen.ball(light(look, b, 0.6), x, y, r, r * 0.85, 0, r * 0.4);
  }
};

const city: Picture = (pen, chalk) => {
  const { look, pixel } = pen;
  const { rand, a, b, c, gold, stone, leaf, depth } = chalk;
  const edge: Dot[] = [[-0.42, -0.28], [0.42, -0.28], [0.49, 0.28], [-0.49, 0.28]];
  pen.clip(tracePoints(edge), () => {
    const deepest = mix(0.62, 0.3, depth / 1.2);
    const V: Dot = [0, 0.04];
    const at = (x: number, y: number, s: number): Dot => [V[0] + x * s, V[1] + y * s];
    pen.flat(lerpColor(look.ink, look.pale, 0.2), -0.6, -0.4, 1.2, 0.8);
    // Streets with cars, very small
    for (const t of [-0.55, 0, 0.55]) {
      pen.line(lerpColor(look.ink, gold, 0.7), 0.004, at(t * 1.6, -2, deepest), at(t * 1.6, 2, deepest));
      pen.line(lerpColor(look.ink, gold, 0.7), 0.004, at(-2, t * 1.1, deepest), at(2, t * 1.1, deepest));
    }
    for (let i = 0; i < 16; i++) {
      const [u, v, side] = [(rand() - 0.5) * 2.2, [-0.55, 0, 0.55][i % 3], i % 2];
      const [x, y] = side ? at(v * 1.6 + 0.04, u * 0.8, deepest) : at(u, v * 1.1 + 0.035, deepest);
      pen.flat([a, look.pale, c][i % 3], x - (side ? 0.006 : 0.011), y - (side ? 0.011 : 0.006), side ? 0.012 : 0.022, side ? 0.022 : 0.012, 0.004);
    }
    const blocks: { x: number; y: number; w: number; h: number; s: number; color: string; kind: number }[] = [];
    for (let i = -2; i <= 1; i++) {
      for (let j = -2; j <= 1; j++) {
        const [tall, tint, kind, ww, hh] = rolls(rand, 5);
        blocks.push({ x: (i + 0.5) * 0.88, y: (j + 0.5) * 0.605, w: 0.28 + ww * 0.05, h: 0.18 + hh * 0.035, s: mix(deepest * 1.25, 0.98, tall ** 0.8), color: pick([a, b, c, stone], tint), kind });
      }
    }
    blocks.sort((p, q) => Math.hypot(q.x, q.y * 1.4) - Math.hypot(p.x, p.y * 1.4));
    for (const { x, y, w, h, s, color, kind } of blocks) {
      const corner = (dx: number, dy: number, scale: number) => at(x + dx * w, y + dy * h, scale);
      const wall = (p: Dot, q: Dot, shade: number) => {
        const quad = [corner(...p, s), corner(...q, s), corner(...q, deepest), corner(...p, deepest)];
        pen.facet(lerpColor(color, look.ink, shade), ...quad);
        if (pixel > 110) {
          const rows = 5;
          for (let r = 0; r < rows; r++) {
            for (let k = 0; k < 4; k++) {
              const [t0, t1] = [(r + 0.25) / rows, (r + 0.7) / rows];
              const [u0, u1] = [(k + 0.25) / 4, (k + 0.72) / 4];
              const [e0, e1] = [between(quad[0], quad[3], t0), between(quad[1], quad[2], t0)];
              const [g0, g1] = [between(quad[0], quad[3], t1), between(quad[1], quad[2], t1)];
              if ((r * 3 + k * 5 + Math.floor(kind * 9)) % 3) pen.facet(lerpColor(gold, look.ink, 0.1 + (r / rows) * 0.6), between(e0, e1, u0), between(e0, e1, u1), between(g0, g1, u1), between(g0, g1, u0));
            }
          }
        }
        pen.line(lerpColor(look.pale, look.ink, 0.45), 0.004, quad[0], quad[3]);
      };
      if (x > 0) wall([-1 / 2, 1 / 2], [-1 / 2, -1 / 2], 0.5);
      else wall([1 / 2, -1 / 2], [1 / 2, 1 / 2], 0.34);
      if (y > 0) wall([-1 / 2, -1 / 2], [1 / 2, -1 / 2], 0.6);
      else wall([1 / 2, 1 / 2], [-1 / 2, 1 / 2], 0.22);
      // Roof
      pen.poly(light(look, color, 0.42), [corner(-0.5, -0.5, s), corner(0.5, -0.5, s), corner(0.5, 0.5, s), corner(-0.5, 0.5, s)], 0.009);
      const [rx, ry] = at(x, y, s);
      if (kind < 0.35) pen.ball(leaf, rx, ry, w * s * 0.26, h * s * 0.24, 0, 0.006);
      else if (kind < 0.7) pen.poly(light(look, color, 0.1), [corner(-0.25, -0.25, s), corner(0.2, -0.25, s), corner(0.2, 0.2, s), corner(-0.25, 0.2, s)], 0.006);
      else {
        pen.ball(look.pale, rx, ry, w * s * 0.3, h * s * 0.38, 0, 0.006);
        pen.line(c, 0.012, [rx - 0.018, ry], [rx + 0.018, ry]);
      }
    }
    // A bird between the roofs
    pen.curve(look.pale, 0.012, [[-0.05, 0.03], [-0.02, 0.01], [0.005, 0.032], [0.035, 0.005], [0.07, 0.02]]);
  });
  pen.form(withAlpha(look.pale, 0), tracePoints(edge), 0.018);
};

const well: Picture = (pen, chalk) => {
  const { look, pixel } = pen;
  const { a, b, gold, depth, rand } = chalk;
  const rings = 8;
  const ring = (k: number) => {
    const s = 1 - (k / rings) * 0.66 * Math.min(1, depth);
    return { x: 0, y: k * 0.0195 * depth, rx: 0.4 * s, ry: 0.27 * s };
  };
  pen.ball(light(look, a, 0.3), 0, 0, 0.455, 0.318);
  if (pixel > 80) for (let i = 0; i < 22; i++) {
    const t = (i / 22) * TAU;
    pen.line(look.pale, 0.008, [Math.cos(t) * 0.405, Math.sin(t) * 0.275], [Math.cos(t) * 0.452, Math.sin(t) * 0.315]);
  }
  for (let k = 0; k < rings; k++) {
    const { x, y, rx, ry } = ring(k);
    const next = ring(k + 1);
    const shade = Math.min(0.9, 0.1 + (k / rings) * 0.85);
    pen.ball(lerpColor(k % 2 ? a : light(look, a, 0.16), look.ink, shade), x, y, rx, ry, 0, 0);
    pen.ctx.strokeStyle = lerpColor(look.pale, look.ink, 0.2 + shade * 0.75);
    pen.ctx.lineWidth = Math.max(0.005, 0.8 / pixel);
    pen.ctx.beginPath();
    pen.ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    if (pixel > 80) for (let i = 0; i < 18; i++) {
      const t = ((i + (k % 2) * 0.5) / 18) * TAU;
      pen.ctx.moveTo(x + Math.cos(t) * rx, y + Math.sin(t) * ry);
      pen.ctx.lineTo(next.x + Math.cos(t) * next.rx, next.y + Math.sin(t) * next.ry);
    }
    pen.ctx.stroke();
  }
  // Treasure glows at the bottom
  const { y, rx, ry } = ring(rings);
  pen.ball(look.ink, 0, y, rx, ry, 0, 0);
  pen.disc(withAlpha(gold, 0.35), 0, y, rx * 1.35, ry * 1.35);
  pen.clip((g) => g.ellipse(0, y, rx, ry, 0, 0, TAU), () => {
    for (let i = 0; i < 26; i++) {
      const [px, py] = [(rand() - 0.5) * rx * 1.9, y + (rand() - 0.25) * ry * 1.4];
      pen.ball(i % 5 ? gold : light(look, gold, 0.6), px, py, 0.018, 0.013, rand(), 0.005);
    }
    pen.box(b, -0.05, y - 0.03, 0.1, 0.055, 0.008, 0.007);
    pen.box(light(look, b, 0.2), -0.055, y - 0.055, 0.11, 0.034, [0.025, 0.025, 0, 0], 0.007);
  });
  // Ladder over the near edge, narrower on the way down
  const [top, foot] = [[0.16, -0.36], [0.035, y - ry * 0.3]] as const;
  const at = (t: number, side: number): Dot => {
    const half = mix(0.062, 0.02, t);
    return [mix(top[0], foot[0], t) + side * half, mix(top[1], foot[1], t)];
  };
  for (let k = 0; k <= 9; k++) {
    const t = 1 - (1 - (k + 0.6) / 10) ** 1.35;
    pen.line(lerpColor(light(look, b, 0.6), look.ink, t * 0.4), mix(0.02, 0.009, t), at(t, -1), at(t, 1));
  }
  for (const side of [-1, 1]) pen.poly(light(look, b, 0.35), [at(0, side), [at(0, side)[0] + side * 0.018, at(0, side)[1]], [at(1, side)[0] + side * 0.006, at(1, side)[1]], at(1, side)], 0.006);
};

const crevasse: Picture = (pen, chalk) => {
  const { look, pixel } = pen;
  const { rand, water, gold, depth } = chalk;
  const n = 9;
  const ice = lerpColor(water, look.pale, 0.62);
  const top = Array.from({ length: n }, (_, i): Dot => [-0.5 + (i / (n - 1)) * 1.0, -0.2 + (i % 2 ? 0.05 : -0.045) + (rand() - 0.5) * 0.07 + (i === 0 || i === n - 1 ? 0.2 : 0)]);
  const low = Array.from({ length: n }, (_, i): Dot => [0.5 - (i / (n - 1)) * 1.0, 0.24 + (i % 2 ? 0.045 : -0.04) + (rand() - 0.5) * 0.06 - (i === 0 || i === n - 1 ? 0.21 : 0)]);
  const edge = [...top, ...low];
  // Snow around the crack
  pen.blob(look.pale, edge.map(([x, y]): Dot => [x * 1.13, y * 1.24]), 0);
  pen.form(look.ink, tracePoints(edge), 0.02);
  pen.clip(tracePoints(edge), () => {
    const tall = 0.075 * depth;
    for (let k = 0; k < 5; k++) {
      for (let i = 0; i < n - 1; i++) {
        const [p, q] = [top[i], top[i + 1]];
        const jag = (t: number, d: number): Dot => [between(p, q, t)[0], between(p, q, t)[1] + d * tall];
        const shade = Math.min(0.95, k * 0.21 + (i % 2 ? 0.16 : 0));
        pen.facet(lerpColor(ice, k > 1 ? look.ink : water, shade), jag(0, k), jag(1, k), jag(1, k + 1.02), jag(0, k + 1.02));
        if (pixel > 100 && k < 4) pen.line(lerpColor(look.pale, look.ink, 0.1 + k * 0.22), 0.006, jag(0.3, k + 0.1), jag(0.45, k + 0.85));
      }
    }
    pen.poly(look.ink, [...top.map(([x, y]): Dot => [x, y + 5 * tall]), [0.6, 0.5], [-0.6, 0.5]], 0);
    // Ledges
    for (const [x, y, w] of [[-0.2, 0.0, 0.13], [0.21, 0.1, 0.12]]) {
      pen.poly(lerpColor(ice, look.ink, 0.35), [[x - w, y], [x + w, y], [x + w * 0.5, y + 0.09], [x - w * 0.3, y + 0.11]], 0.008);
      pen.poly(look.pale, [[x - w, y], [x - w * 0.6, y - 0.03], [x + w * 0.7, y - 0.035], [x + w, y], [x + w * 0.3, y + 0.022], [x - w * 0.5, y + 0.02]], 0.008);
    }
    for (let i = 0; i < 9; i++) {
      const x = -0.42 + i * 0.105;
      const y = top[Math.min(n - 1, Math.floor(((x + 0.5) / 1.0) * n))][1] + 0.02;
      pen.facet(look.pale, [x - 0.013, y], [x + 0.013, y], [x, y + 0.07 + rand() * 0.05]);
    }
  });
  const penguin = (x: number, y: number, s: number, tilt: number, flip: boolean) =>
    pen.at(x, y, s, (p) => {
      const coat = lerpColor(look.ink, water, 0.18);
      for (const side of [-1, 1]) p.blob(coat, [[side * 0.2, -0.6], [side * 0.42, -0.42], [side * 0.46, -0.2], [side * 0.24, -0.34]], 0.035);
      p.blob(coat, [[0, -1], [0.18, -0.92], [0.2, -0.7], [0.29, -0.4], [0.22, -0.04], [-0.22, -0.04], [-0.29, -0.4], [-0.2, -0.7], [-0.18, -0.92]], 0.035);
      p.blob(look.pale, [[0.03, -0.66], [0.18, -0.48], [0.17, -0.12], [-0.14, -0.1], [-0.17, -0.44]], 0);
      p.ball(look.pale, 0.06, -0.83, 0.095, 0.085, 0, 0);
      p.disc(look.ink, 0.08, -0.84, 0.026);
      p.poly(gold, [[0.14, -0.86], [0.33, -0.79], [0.14, -0.76]], 0.02);
      for (const side of [-1, 1]) p.ball(gold, side * 0.11, -0.02, 0.09, 0.04, 0, 0.02);
    }, tilt, flip);
  penguin(-0.22, -0.01, 0.17, 0, false);
  penguin(0.2, 0.09, 0.19, -0.05, true);
  penguin(0.02, -0.21, 0.16, 0.24, true);
};

const PICTURES: readonly Picture[] = [stairs, shark, city, tower, bridge, tentacles, falls, space, crevasse, well];

/** Where people like to stand: [x, y, pose], in shares of the picture's width */
type Post = readonly [number, number, 'balance' | 'peek' | 'point' | 'shout' | 'walk'];
const POSTS: readonly (readonly Post[])[] = [
  [[-0.1, 0.285, 'balance'], [-0.55, -0.12, 'peek'], [0.56, 0.0, 'point']],
  [[-0.5, 0.18, 'shout'], [0.46, 0.27, 'shout'], [0.52, -0.16, 'point']],
  [[0.14, 0.29, 'balance'], [-0.54, 0.06, 'peek'], [0.5, -0.2, 'shout']],
  [[-0.44, 0.24, 'point'], [0.45, 0.3, 'walk'], [-0.38, -0.12, 'shout']],
  [[0.0, 0.05, 'balance'], [-0.4, -0.2, 'peek'], [0.42, 0.29, 'point']],
  [[-0.36, 0.33, 'shout'], [0.1, 0.35, 'peek'], [0.58, 0.02, 'shout']],
  [[-0.2, 0.29, 'balance'], [0.56, 0.1, 'shout'], [-0.57, 0.02, 'peek']],
  [[-0.38, 0.29, 'balance'], [0.5, 0.16, 'point'], [-0.44, -0.24, 'peek']],
  [[-0.08, 0.3, 'balance'], [0.52, 0.16, 'peek'], [-0.52, -0.1, 'point']],
  [[-0.3, 0.27, 'balance'], [0.45, 0.13, 'peek'], [-0.46, -0.12, 'point']],
];

const POSES: Record<Post[2], Pose> = {
  balance: { hip: [0, -0.42], lean: 0.09, hands: [[-0.42, -0.72], [0.42, -0.62]], feet: [[-0.02, 0], [0.17, -0.1]], elbows: [1, -1], knees: [-1, -1], gaze: 1 },
  peek: { hip: [-0.05, -0.4], lean: 0.42, hands: [[-0.05, -0.36], [0.12, -0.34]], feet: [[-0.09, 0], [0.05, 0]], elbows: [1, 1], knees: [-1, -1], gaze: 1 },
  point: { hip: [0, -0.42], lean: 0.04, hands: [[-0.17, -0.42], [0.38, -0.6]], feet: [[-0.07, 0], [0.07, 0]], elbows: [-1, 1], gaze: 1 },
  shout: { hip: [-0.02, -0.41], lean: -0.2, hands: [[-0.2, -0.92], [0.13, -0.94]], feet: [[-0.13, -0.01], [0.09, 0]], elbows: [1, -1], gaze: 1 },
  walk: { hip: [0, -0.41], lean: 0.08, hands: [[-0.16, -0.46], [0.2, -0.47]], feet: [[-0.15, -0.01], [0.14, 0]], elbows: [-1, -1], gaze: 1 },
};
const KNEEL: Pose = { hip: [-0.06, -0.2], lean: 0.62, hands: [[-0.02, -0.02], [0.4, -0.06]], feet: [[-0.3, 0], [0.12, 0]], elbows: [1, 1], knees: [-1, -1], gaze: 1 };

function drawBucket(pen: Pen, color: string, chalks: readonly string[], roll: number) {
  const { look } = pen;
  for (const [i, chalk] of chalks.entries()) {
    pen.at(-0.24 + i * 0.12, -0.62 - (i % 2) * 0.05, 1, (p) => p.box(light(look, chalk, 0.25), -0.05, -0.26, 0.1, 0.4, 0.02, 0.03), (i - 2) * 0.13 + (roll - 0.5) * 0.2);
  }
  pen.poly(color, [[-0.4, -0.66], [0.4, -0.66], [0.3, 0], [-0.3, 0]], 0.045);
  pen.facet(deep(look, color, 0.28), [0.12, -0.64], [0.38, -0.64], [0.29, -0.01], [0.08, -0.01]);
  pen.line(light(look, color, 0.6), 0.06, [-0.4, -0.66], [0.4, -0.66]);
  pen.arc(deep(look, color, 0.6), 0.035, 0, -0.62, 0.42, 0.25, Math.PI - 0.25);
}

/** Small line drawings between the pictures */
function drawDoodle(pen: Pen, kind: number, color: string) {
  const w = 0.075;
  if (kind === 0) {
    pen.arc(color, w, 0, 0, 0.24, 0, TAU);
    for (let k = 0; k < 9; k++) pen.line(color, w, [Math.cos((k / 9) * TAU) * 0.36, Math.sin((k / 9) * TAU) * 0.36], [Math.cos((k / 9) * TAU) * 0.52, Math.sin((k / 9) * TAU) * 0.52]);
  } else if (kind === 1) pen.curve(color, w, [[0, 0.42], [-0.42, 0.02], [-0.3, -0.32], [0, -0.14], [0.3, -0.32], [0.42, 0.02]], true);
  else if (kind === 2) {
    for (let k = 0; k < 4; k++) pen.poly(withAlpha(color, 0.12), [[-0.2, -0.9 + k * 0.42], [0.2, -0.9 + k * 0.42], [0.2, -0.48 + k * 0.42], [-0.2, -0.48 + k * 0.42]], 0);
    for (let k = 0; k <= 4; k++) pen.line(color, w * 0.8, [-0.2 - (k === 2 || k === 3 ? 0.2 : 0), -0.9 + k * 0.42], [0.2 + (k === 2 || k === 3 ? 0.2 : 0), -0.9 + k * 0.42]);
    for (const side of [-1, 1]) pen.line(color, w * 0.8, [side * 0.2, -0.9], [side * 0.2, 0.78]);
    for (const side of [-1, 1]) pen.line(color, w * 0.8, [side * 0.4, -0.06], [side * 0.4, 0.36]);
  } else if (kind === 3) {
    pen.curve(color, w, [[-0.5, 0.2], [-0.25, -0.2], [0, 0.2], [0.25, -0.2], [0.5, 0.2]]);
    pen.curve(color, w, [[-0.5, 0.42], [-0.25, 0.02], [0, 0.42], [0.25, 0.02], [0.5, 0.42]]);
  } else {
    for (let k = 0; k < 5; k++) pen.arc(color, w * 0.9, Math.cos((k / 5) * TAU) * 0.27, Math.sin((k / 5) * TAU) * 0.27, 0.17, 0, TAU);
    pen.disc(color, 0, 0, 0.09);
  }
}

// scheme-mode: overlay — chalk uses the strong colours, the pavement is a grey between background and darkest colour
export const pavementChalkIllusions: PatternGenerator = {
  name: 'pavement-chalk-illusions',
  displayName: 'Pavement Chalk Illusions',
  description:
    'Street art in chalk that seems to open the ground: stairs into the dark, a shark that bursts out, a rope bridge over a canyon, a castle tower, a waterfall and a city far below, with passers-by who balance along the edge. Trompe l’oeil, anamorphic, optical illusion.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pictureSize = getParam(options, paramDefs, 'pictureSize');
    const depth = getParam(options, paramDefs, 'depth');
    const passersby = getParam(options, paramDefs, 'passersby');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, single, night, warm } = look;
    const paving = night ? lerpColor(ink, pale, 0.3) : lerpColor(ink, pale, 0.66);
    const water = single ? brights[0] : nearestHue(brights, 210);
    const leaf = single ? brights[2] : nearestHue(brights, 130);
    const gold = single ? lerpColor(ink, pale, 0.9) : lerpColor(nearestHue(brights, 46), pale, 0.2);
    const place = forkPlaces(rand);
    const [shiftX, shiftY, firstPicture, stepRoll, firstColour] = rolls(place(0), 5);
    const visible = pictureTest({ width, height }, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const thin = 1 / unit;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // ── Slabs
    const [slabX, slabY] = [0.235, 0.165];
    const drawJoints = (alpha: number) => {
      ctx.strokeStyle = withAlpha(ink, alpha);
      ctx.lineWidth = Math.max(0.0045, 1 * thin);
      ctx.beginPath();
      for (let j = Math.floor(-halfY / slabY) - 1; j * slabY < halfY + slabY; j++) {
        const y = (j + shiftY) * slabY;
        ctx.moveTo(-halfX - 0.1, y);
        ctx.lineTo(halfX + 0.1, y);
        for (let i = Math.floor(-halfX / slabX) - 1; i * slabX < halfX + slabX; i++) {
          const x = (i + shiftX + mod(j, 2) * 0.5) * slabX;
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + slabY);
        }
      }
      ctx.stroke();
    };
    for (let j = Math.floor(-halfY / slabY) - 1; j * slabY < halfY + slabY; j++) {
      for (let i = Math.floor(-halfX / slabX) - 2; i * slabX < halfX + slabX; i++) {
        const [tone] = rolls(place(1, i, j), 1);
        ctx.fillStyle = lerpColor(paving, tone < 0.5 ? ink : pale, Math.abs(tone - 0.5) * 0.17);
        ctx.fillRect((i + shiftX + mod(j, 2) * 0.5) * slabX, (j + shiftY) * slabY, slabX + thin, slabY + thin);
      }
    }
    drawJoints(night ? 0.6 : 0.42);

    const [COL, ROW] = [0.99, 0.63];
    const size = 0.84 * pictureSize;
    interface Spot {
      i: number;
      j: number;
      x: number;
      y: number;
      kind: number;
      scale: number;
      turn: number;
      mirror: boolean;
    }
    const spots: Spot[] = [];
    const step = [3, 7, 1, 9][Math.floor(stepRoll * 4)];
    for (let j = Math.floor(-halfY / ROW) - 2; (j - 1) * ROW < halfY + ROW; j++) {
      for (let i = Math.floor(-halfX / COL) - 2; (i - 1) * COL < halfX + COL; i++) {
        const [dx, dy, scale, turn, mirror] = rolls(place(2, i, j), 5);
        const x = (i + shiftX - 0.5 + mod(j, 2) * 0.5) * COL + (dx - 0.5) * 0.07;
        const y = (j + (shiftY - 0.5) * 0.6) * ROW + (dy - 0.5) * 0.04;
        if (!visible(x, y, 0.75)) continue;
        spots.push({ i, j, x, y, kind: mod(Math.floor(firstPicture * 10) + (i + j * 4) * step, 10), scale: size * (0.92 + scale * 0.12), turn: (turn - 0.5) * 0.14, mirror: mirror < 0.5 });
      }
    }

    // ── Doodles and dust in the gaps
    const strong = brights.map((color) => contrastingColor(paving, [light(look, color, 0.3), pale], 1.35));
    for (let j = Math.floor(-halfY / (ROW / 2)) - 2; (j - 1) * (ROW / 2) < halfY; j++) {
      for (let i = Math.floor(-halfX / (COL / 3)) - 2; (i - 1) * (COL / 3) < halfX; i++) {
        const [dx, dy, kind, tint, scale, turn, chance] = rolls(place(3, i, j), 7);
        const [x, y] = [(i + dx) * (COL / 3), (j + dy) * (ROW / 2)];
        if (chance < 0.4 || !visible(x, y, 0.1)) continue;
        if (spots.some((spot) => Math.hypot((x - spot.x) / 0.62, (y - spot.y) / 0.44) < spot.scale)) continue;
        const s = 0.07 + scale * 0.035;
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(s, s * 0.8);
        ctx.rotate((turn - 0.5) * 0.9);
        drawDoodle(new Pen(ctx, look, s * unit), Math.floor(kind * 5), pick([...strong, pale], tint));
        ctx.restore();
      }
    }

    // ── Pictures
    for (const { i, j, x, y, kind, scale, turn, mirror } of spots) {
      const n = brights.length;
      const at = Math.floor(firstColour * n) + i * 2 + j;
      const tint = (k: number) => brights[mod(at + k, n)];
      const chalk: Chalk = { a: tint(0), b: tint(1), c: tint(2), water, leaf, stone: lerpColor(paving, warm ? lerpColor(tint(3), pale, 0.4) : pale, 0.35), gold, rand: place(5, i, j), depth };
      // Rubbed chalk dust around the picture
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(mirror ? -scale : scale, scale);
      const pen = new Pen(ctx, look, scale * unit, 0.013, pale);
      const dust = place(6, i, j);
      ctx.strokeStyle = withAlpha(pale, 0.3);
      ctx.lineWidth = 0.012;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let k = 0; k < 52; k++) {
        const a = dust() * TAU;
        const r = 0.96 + dust() * 0.22;
        const [px, py] = [Math.cos(a) * 0.5 * r, Math.sin(a) * 0.345 * r];
        const long = 0.03 + dust() * 0.05;
        ctx.moveTo(px - long, py + long * 0.55);
        ctx.lineTo(px + long, py - long * 0.55);
      }
      ctx.stroke();
      PICTURES[kind](pen, chalk);
      // Bare pavement shows through the strokes
      if (scale * unit > 90) {
        ctx.fillStyle = withAlpha(paving, 0.62);
        ctx.beginPath();
        const specks = Math.min(900, Math.round(scale * unit * 1.5));
        for (let k = 0; k < specks; k++) {
          const a = dust() * TAU;
          const r = Math.sqrt(dust());
          const s = 0.0018 + dust() * 0.004;
          ctx.rect(Math.cos(a) * r * 0.54, Math.sin(a) * r * 0.42 - 0.02, s * (1 + dust() * 2.4), s);
        }
        ctx.fill();
      }
      ctx.restore();
    }
    drawJoints(night ? 0.3 : 0.2);

    // ── People and buckets, from back to front
    const things: { y: number; draw: () => void }[] = [];
    const shadow = (x: number, y: number, rx: number, ry: number) => {
      ctx.fillStyle = withAlpha(ink, night ? 0.5 : 0.32);
      ctx.beginPath();
      ctx.ellipse(x + rx * 0.45, y + ry * 0.1, rx, ry, 0.12, 0, TAU);
      ctx.fill();
    };
    const boxed = (x: number, y: number, s: number, mirror: boolean, draw: (pen: Pen) => void, turn = 0) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(mirror ? -s : s, s);
      draw(new Pen(ctx, look, s * unit));
      ctx.restore();
    };
    const TALL = 0.205;
    for (const { i, j, x, y, kind, scale, turn, mirror } of spots) {
      const [order, bucketSide, artist, chalkRoll, tint, ...chances] = rolls(place(7, i, j), 8);
      const flip = mirror ? -1 : 1;
      const posts = POSTS[kind];
      for (let k = 0; k < 3; k++) {
        const [px, py, pose] = posts[k];
        if (chances[k] > passersby && !(k === Math.floor(order * 3))) continue;
        const [lx, ly] = [px * scale * flip, py * scale];
        const [wx, wy] = [x + lx * Math.cos(turn) - ly * Math.sin(turn), y + lx * Math.sin(turn) + ly * Math.cos(turn)];
        const who = dress(look, place(8, i, j, k), paving);
        const inward = px === 0 || pose === 'balance' ? chances[k] < 0.4 : px * flip > 0;
        things.push({
          y: wy,
          draw: () => {
            shadow(wx, wy, 0.052, 0.014);
            boxed(wx, wy, TALL, inward, (pen) => drawFolk(pen, who, POSES[pose]));
          },
        });
      }
      // The artist kneels at the near corner, beside a bucket of chalk
      const side = bucketSide < 0.5 ? -1 : 1;
      const [bx, by] = [x + side * scale * 0.4, y + scale * 0.43];
      if (artist < 0.25 + passersby * 0.45) {
        const who = dress(look, place(8, i, j, 5), paving);
        things.push({
          y: by - 0.01,
          draw: () => {
            shadow(bx, by - 0.01, 0.075, 0.016);
            boxed(bx, by - 0.01, TALL, side > 0, (pen) => drawFolk(pen, who, KNEEL, (hands) => pen.at(...hands[1], 1, (p) => p.box(light(look, pick(brights, tint), 0.3), -0.012, -0.03, 0.026, 0.085, 0.006, 0.014), 0.6)));
          },
        });
      }
      const [cx, cy] = [bx + side * 0.12, by - 0.005];
      things.push({
        y: cy,
        draw: () => {
          shadow(cx, cy, 0.036, 0.012);
          for (let k = 0; k < 3; k++) {
            boxed(cx - side * (0.06 + k * 0.026), cy + 0.012 + (k % 2) * 0.014, 0.05, false, (pen) => pen.box(light(look, brights[mod(Math.floor(tint * 9) + k, brights.length)], 0.25), -0.24, -0.06, 0.48, 0.12, 0.03, 0.05), chalkRoll * 3 + k);
          }
          boxed(cx, cy, 0.078, false, (pen) => drawBucket(pen, pick(brights, tint), [0, 1, 2, 3, 4].map((k) => (k === 2 ? pale : brights[mod(Math.floor(tint * 9) + k, brights.length)])), chalkRoll));
        },
      });
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
    ctx.restore();
  },
};
