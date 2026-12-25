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
  { type: 'slider', key: 'machineSize', label: 'Machine Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steps', label: 'Steps', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'mess', label: 'Mess', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

// ── Tones: palette colours with a set brightness, so that the machine reads without its hues ───────

interface Tones {
  look: Look;
  ink: string;
  pale: string;
  /** Any colour with a brightness between ink (0) and pale (1) */
  toned: (color: string, level: number) => string;
  red: string;
  gold: string;
  green: string;
  blue: string;
  violet: string;
  grey: string;
}

function tonesOf(look: Look): Tones {
  const { ink, pale, brights, single } = look;
  const span = Math.log(lightness(pale) / lightness(ink));
  const toned = (color: string, level: number) => {
    if (span < 0.05) return color;
    const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
    return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
  };
  const near = (hue: number, level: number) => toned(single ? brights[0] : nearestHue(brights, hue), level);
  return { look, ink, pale, toned, red: near(8, 0.48), gold: near(45, 0.8), green: near(140, 0.46), blue: near(214, 0.4), violet: near(290, 0.42), grey: lerpColor(ink, pale, 0.62) };
}


function fish(pen: Pen, color: string, stripe: string, s: number, y = 0) {
  pen.form(color, (c) => {
    c.moveTo(-0.42 * s, y);
    c.bezierCurveTo(-0.2 * s, y - 0.34 * s, 0.14 * s, y - 0.24 * s, 0.26 * s, y - 0.03 * s);
    c.lineTo(0.46 * s, y - 0.22 * s);
    c.quadraticCurveTo(0.38 * s, y, 0.46 * s, y + 0.22 * s);
    c.lineTo(0.26 * s, y + 0.03 * s);
    c.bezierCurveTo(0.14 * s, y + 0.24 * s, -0.2 * s, y + 0.34 * s, -0.42 * s, y);
  });
  for (const x of [-0.1, 0.04]) pen.arc(stripe, 0.05 * s, (x - 0.16) * s, y, 0.18 * s, -0.8, 0.8);
  pen.disc(pen.look.pale, -0.26 * s, y - 0.05 * s, 0.055 * s);
  pen.disc(pen.look.ink, -0.27 * s, y - 0.05 * s, 0.028 * s);
}

const star = (pen: Pen, color: string, x: number, y: number, r: number, rim?: number) =>
  pen.form(color, (c) => {
    for (let i = 0; i < 10; i++) c.lineTo(x + Math.sin((i * TAU) / 10) * r * (i % 2 ? 0.45 : 1), y - Math.cos((i * TAU) / 10) * r * (i % 2 ? 0.45 : 1));
    c.closePath();
  }, rim);

// ── The chain: a red ball sets off one step, that step pulls a red cord, the cord frees the next ball ─────────
// Every step fills a slot one unit wide with a shelf at y = 1. All slots share the two crossings below, so any order works.

const CORD = 0.1;
const ROLL = 0.44;

interface Kit {
  pen: Pen;
  c: Tones;
  /** Two colours that change from slot to slot */
  a: string;
  b: string;
  /** The ball and the cord */
  chain: string;
  /** Lines of motion */
  mark: string;
  roll: number[];
}
type Step = (kit: Kit) => void;

function cord({ pen, c, chain }: Kit, trace: (ctx: Ctx) => void) {
  const { ctx, pixel } = pen;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [color, width, least] of [[c.ink, 0.024, 1.8], [chain, 0.0135, 1]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, least / pixel);
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
}

/** A rod down from the shelf above */
function hanger(pen: Pen, c: Tones, x: number, y: number) {
  pen.line(c.ink, 0.028, [x, y], [x, -0.05]);
  pen.line(c.toned(c.grey, 0.45), 0.012, [x, y], [x, -0.05]);
}

function pulley({ pen, c }: Kit, x: number, y: number) {
  hanger(pen, c, x, y);
  pen.ball(c.grey, x, y, 0.036);
  pen.disc(c.ink, x, y, 0.012);
}

/** What hangs at (x, y) goes down and pulls the cord out to the right */
function pulled(kit: Kit, x: number, y: number) {
  cord(kit, (ctx) => {
    ctx.moveTo(x, y);
    ctx.lineTo(x, CORD + 0.05);
    ctx.arc(x + 0.05, CORD + 0.05, 0.05, Math.PI, Math.PI * 1.5);
    ctx.lineTo(1.01, CORD);
  });
  pulley(kit, x + 0.05, CORD + 0.05);
}

/** The cord comes in from the left and lifts what is tied to it at (x, y) */
function lifted(kit: Kit, x: number, y: number) {
  cord(kit, (ctx) => {
    ctx.moveTo(-0.01, CORD);
    ctx.lineTo(x - 0.05, CORD);
    ctx.arc(x - 0.05, CORD + 0.05, 0.05, -Math.PI / 2, 0);
    ctx.lineTo(x, y);
  });
  pulley(kit, x - 0.05, CORD + 0.05);
}

/** Short strokes behind a thing that moves towards `angle` */
function swish({ pen, mark }: Kit, x: number, y: number, angle: number, length: number, gap: number, count = 3) {
  const [u, v] = [Math.cos(angle), Math.sin(angle)];
  for (let i = 0; i < count; i++) {
    const side = (i - (count - 1) / 2) * gap;
    const far = length * (i % 2 ? 1 : 0.65);
    pen.line(mark, 0.012, [x - v * side, y + u * side], [x - v * side - u * far, y + u * side - v * far]);
  }
}

function rolling(kit: Kit, x: number, y: number, angle?: number) {
  const { pen, c, chain } = kit;
  if (angle !== undefined) swish(kit, x - Math.cos(angle) * 0.065, y - Math.sin(angle) * 0.065, angle, 0.07, 0.032);
  pen.ball(chain, x, y, 0.048);
  pen.arc(contrastingColor(chain, [c.pale, c.ink], 1.5), 0.012, x, y, 0.03, -0.4, 1.9);
  pen.disc(c.toned(chain, 0.8), x - 0.017, y - 0.02, 0.012);
}

function track({ pen, c }: Kit, ...points: Dot[]) {
  pen.curve(c.ink, 0.046, points);
  pen.curve(c.toned(c.gold, 0.72), 0.024, points);
}
const trackIn = (kit: Kit, ...points: Dot[]) => track(kit, [-0.01, ROLL], ...points);
const trackOut = (kit: Kit, ...points: Dot[]) => track(kit, ...points, [1.01, ROLL]);

const post = ({ pen, c }: Kit, x: number, from: number, to = 1, color = c.grey, width = 0.035) => pen.box(color, x - width / 2, from, width, to - from, 0.01);

/** A plank on a wedge, from its low end to its high end */
function seesaw({ pen, c, a }: Kit, low: Dot, high: Dot) {
  const middle = between(low, high, 0.5);
  pen.poly(c.toned(c.gold, 0.4), [[middle[0], middle[1]], [middle[0] + 0.08, 1], [middle[0] - 0.08, 1]]);
  pen.line(c.ink, 0.052, low, high);
  pen.line(a, 0.03, low, high);
}

function flame(pen: Pen, c: Tones, x: number, y: number, s: number) {
  pen.form(c.toned(c.red, 0.56), (g) => {
    g.moveTo(x, y - 0.62 * s);
    g.bezierCurveTo(x + 0.1 * s, y - 0.3 * s, x + 0.34 * s, y - 0.24 * s, x + 0.27 * s, y + 0.06 * s);
    g.bezierCurveTo(x + 0.2 * s, y + 0.3 * s, x - 0.2 * s, y + 0.3 * s, x - 0.27 * s, y + 0.06 * s);
    g.bezierCurveTo(x - 0.32 * s, y - 0.2 * s, x - 0.04 * s, y - 0.3 * s, x, y - 0.62 * s);
  }, 0.012);
  pen.disc(c.toned(c.gold, 0.9), x, y + 0.06 * s, 0.14 * s, 0.16 * s);
}

function puff({ pen, c }: Kit, x: number, y: number, s: number) {
  pen.form(c.toned(c.grey, 0.93), (g) => {
    for (const [dx, dy, r] of [[-0.3, 0.05, 0.3], [0.05, -0.15, 0.36], [0.36, 0.06, 0.26], [0.04, 0.2, 0.3]]) {
      g.moveTo(x + (dx + r) * s, y + dy * s);
      g.arc(x + dx * s, y + dy * s, r * s, 0, TAU);
    }
  }, 0.02, c.toned(c.grey, 0.45));
}

const egg = (pen: Pen, color: string, x: number, y: number, s: number, turn = 0) =>
  pen.at(x, y, s, (p) => p.form(color, (g) => {
    g.moveTo(0, -0.5);
    g.bezierCurveTo(0.3, -0.5, 0.42, 0, 0.38, 0.16);
    g.bezierCurveTo(0.32, 0.5, -0.32, 0.5, -0.38, 0.16);
    g.bezierCurveTo(-0.42, 0, -0.3, -0.5, 0, -0.5);
  }), turn, false, 0.012 / s);

function toast(pen: Pen, c: Tones, x: number, y: number, s: number, turn = 0) {
  pen.at(x, y, s, (p) => {
    p.form(c.toned(c.gold, 0.5), (g) => {
      g.moveTo(-0.4, 0.45);
      g.lineTo(-0.4, -0.08);
      g.bezierCurveTo(-0.62, -0.5, -0.2, -0.5, 0, -0.45);
      g.bezierCurveTo(0.2, -0.5, 0.62, -0.5, 0.4, -0.08);
      g.lineTo(0.4, 0.45);
      g.closePath();
    });
    p.form(c.toned(c.gold, 0.86), (g) => g.roundRect(-0.3, -0.32, 0.6, 0.67, 0.12), 0);
  }, turn, false, 0.012 / s);
}

function cup(pen: Pen, c: Tones, color: string, x: number, y: number, s: number, turn = 0) {
  pen.at(x, y, s, (p) => {
    p.arc(c.ink, 0.2, 0.42, -0.02, 0.17, -1.5, 1.5);
    p.arc(color, 0.1, 0.42, -0.02, 0.17, -1.5, 1.5);
    p.form(color, (g) => g.roundRect(-0.42, -0.4, 0.84, 0.8, [0.04, 0.04, 0.3, 0.3]));
    p.line(light(pen.look, color, 0.6), 0.07, [-0.28, -0.22], [-0.28, 0.12]);
  }, turn, false, 0.012 / s);
}

function hen(pen: Pen, c: Tones, x: number, y: number, s: number) {
  pen.at(x, y, s, (p) => {
    for (const k of [0, 1, 2]) p.ball(k % 2 ? c.pale : c.toned(c.gold, 0.6), 0.44, -0.18 - k * 0.1, 0.2, 0.08, -0.4 - k * 0.35);
    p.form(c.pale, (g) => {
      g.moveTo(-0.32, -0.42);
      g.bezierCurveTo(-0.2, -0.62, -0.02, -0.5, -0.02, -0.28);
      g.bezierCurveTo(0.1, -0.12, 0.3, -0.14, 0.5, -0.26);
      g.bezierCurveTo(0.56, 0.2, 0.3, 0.44, 0, 0.44);
      g.bezierCurveTo(-0.36, 0.44, -0.44, 0.1, -0.32, -0.42);
    });
    // Both wings up: it has just heard the bell
    p.form(c.toned(c.gold, 0.72), (g) => {
      g.moveTo(-0.08, 0.12);
      g.bezierCurveTo(-0.02, -0.2, 0.12, -0.5, 0.34, -0.62);
      g.quadraticCurveTo(0.3, -0.44, 0.42, -0.4);
      g.quadraticCurveTo(0.3, -0.26, 0.38, -0.14);
      g.bezierCurveTo(0.3, 0.1, 0.1, 0.22, -0.08, 0.12);
    });
    for (const k of [0, 1, 2]) p.ball(c.red, -0.26 + k * 0.085, -0.56 + k * 0.02, 0.055, 0.075);
    p.poly(c.gold, [[-0.32, -0.38], [-0.52, -0.42], [-0.34, -0.3]]);
    p.poly(c.gold, [[-0.33, -0.31], [-0.48, -0.24], [-0.32, -0.25]]);
    p.ball(c.red, -0.28, -0.17, 0.05, 0.08);
    p.disc(c.ink, -0.2, -0.4, 0.04);
  }, 0, false, 0.012 / s);
}

function mouse(pen: Pen, c: Tones, x: number, y: number, s: number, turn: number) {
  pen.at(x, y, s, (p) => {
    p.curve(c.ink, 0.1, [[-0.4, 0.12], [-0.66, 0.16], [-0.78, -0.06]]);
    p.curve(c.toned(c.red, 0.72), 0.05, [[-0.4, 0.12], [-0.66, 0.16], [-0.78, -0.06]]);
    for (const [fx, fy] of [[-0.42, 0.42], [-0.2, 0.4], [0.2, 0.4], [0.46, 0.34]]) p.line(c.ink, 0.07, [fx * 0.6, 0.16], [fx, fy]);
    p.form(c.toned(c.grey, 0.7), (g) => {
      g.moveTo(-0.46, 0.18);
      g.bezierCurveTo(-0.5, -0.3, 0.1, -0.36, 0.34, -0.16);
      g.quadraticCurveTo(0.56, -0.04, 0.64, 0.1);
      g.bezierCurveTo(0.4, 0.3, -0.2, 0.3, -0.46, 0.18);
    });
    p.ball(c.toned(c.red, 0.76), 0.2, -0.24, 0.13);
    p.disc(c.ink, 0.42, -0.03, 0.045);
    p.disc(c.ink, 0.64, 0.09, 0.05);
  }, turn, false, 0.012 / s);
}

/** Leaping to the left, with a tail that sweeps out to the right */
function cat(pen: Pen, c: Tones, coat: string, x: number, y: number, s: number) {
  const dark = c.toned(coat, 0.36);
  pen.at(x, y, s, (p) => {
    const tail: Dot[] = [[0.42, -0.06], [0.66, -0.1], [0.78, -0.38], [0.98, -0.5]];
    p.curve(c.ink, 0.17, tail);
    p.curve(coat, 0.11, tail);
    for (const [from, to] of [[[0.3, 0.12], [0.5, 0.44]], [[0.2, 0.14], [0.32, 0.5]], [[-0.24, 0.08], [-0.56, 0.36]], [[-0.3, 0], [-0.68, 0.2]]] as const) {
      p.line(c.ink, 0.17, from, to);
      p.line(coat, 0.11, from, to);
    }
    p.ball(coat, 0.06, 0, 0.46, 0.22, 0.08);
    for (const k of [0, 1, 2]) p.line(dark, 0.05, [0.06 + k * 0.13, -0.2 + k * 0.015], [0.04 + k * 0.13, -0.04]);
    p.form(coat, (g) => {
      g.moveTo(-0.62, -0.1);
      g.lineTo(-0.62, -0.46);
      g.lineTo(-0.46, -0.33);
      g.lineTo(-0.3, -0.33);
      g.lineTo(-0.14, -0.46);
      g.lineTo(-0.14, -0.1);
      g.bezierCurveTo(-0.18, 0.14, -0.58, 0.14, -0.62, -0.1);
    });
    for (const e of [-0.48, -0.28]) p.disc(c.ink, e, -0.14, 0.035, 0.05);
    p.facet(c.red, [-0.42, -0.06], [-0.34, -0.06], [-0.38, -0.01]);
    p.disc(c.toned(c.red, 0.5), -0.38, 0.045, 0.04, 0.03);
  }, -0.12, false, 0.012 / s);
}

/** Steps in which the ball arrives and something goes down on the cord */
const BALL_STEPS: readonly Step[] = [
  // The bell startles a hen, and it hops onto the pan
  (kit) => {
    const { pen, c, a } = kit;
    trackIn(kit, [0.14, 0.46], [0.25, 0.5]);
    rolling(kit, 0.21, 0.42, 0.15);
    pen.line(c.ink, 0.03, [0.4, 0.3], [0.4, 0.2], [0.33, 0.2], [0.33, -0.06]);
    pen.form(c.gold, (g) => {
      g.moveTo(0.3, 0.52);
      g.quadraticCurveTo(0.33, 0.48, 0.335, 0.4);
      g.bezierCurveTo(0.34, 0.27, 0.46, 0.27, 0.465, 0.4);
      g.quadraticCurveTo(0.47, 0.48, 0.5, 0.52);
      g.closePath();
    });
    pen.disc(c.ink, 0.4, 0.55, 0.024);
    for (const r of [0.15, 0.19]) for (const side of [0, Math.PI]) pen.arc(kit.mark, 0.012, 0.4, 0.42, r, side - 0.45, side + 0.45);
    pen.ball(c.toned(c.gold, 0.46), 0.2, 0.96, 0.17, 0.06);
    for (const [x, y, t] of [[0.12, 0.89, -0.3], [0.2, 0.87, 0], [0.28, 0.89, 0.3]]) egg(pen, t ? c.pale : c.toned(c.gold, 0.88), x, y, 0.1, t);
    pen.form(c.toned(c.gold, 0.58), (g) => {
      g.moveTo(0.02, 0.92);
      g.quadraticCurveTo(0.2, 1.0, 0.38, 0.92);
      g.quadraticCurveTo(0.36, 1.01, 0.2, 1.01);
      g.quadraticCurveTo(0.04, 1.01, 0.02, 0.92);
    });
    pulled(kit, 0.72, 0.36);
    pen.line(c.ink, 0.014, [0.52, 0.86], [0.72, 0.35], [0.92, 0.86]);
    hen(pen, c, 0.71, 0.71, 0.36);
    pen.form(a, (g) => {
      g.moveTo(0.48, 0.85);
      g.lineTo(0.96, 0.85);
      g.quadraticCurveTo(0.9, 0.95, 0.72, 0.95);
      g.quadraticCurveTo(0.54, 0.95, 0.48, 0.85);
    });
    swish(kit, 0.93, 0.64, Math.PI / 2, 0.1, 0.035, 2);
  },
  // A seesaw swings the boot, the boot kicks a sack of flour
  (kit) => {
    const { pen, c, a, b } = kit;
    trackIn(kit, [0.08, 0.45], [0.13, 0.49]);
    seesaw(kit, [0.08, 0.93], [0.46, 0.78]);
    rolling(kit, 0.13, 0.84, Math.PI / 2);
    pen.line(c.ink, 0.032, [0.47, 0.78], [0.44, 0.5]);
    pen.line(c.grey, 0.014, [0.47, 0.78], [0.44, 0.5]);
    pen.line(c.ink, 0.03, [0.42, 0.28], [0.42, -0.06]);
    pen.line(c.ink, 0.05, [0.44, 0.5], [0.42, 0.28], [0.53, 0.5]);
    pen.line(b, 0.028, [0.44, 0.5], [0.42, 0.28], [0.53, 0.5]);
    pen.ball(c.grey, 0.42, 0.28, 0.034);
    pen.at(0.56, 0.57, 0.27, (boot) => {
      boot.form(a, (g) => {
        g.moveTo(-0.22, -0.5);
        g.lineTo(0.16, -0.5);
        g.lineTo(0.18, 0.02);
        g.bezierCurveTo(0.5, 0.06, 0.62, 0.18, 0.6, 0.36);
        g.lineTo(-0.24, 0.36);
        g.closePath();
      });
      boot.box(c.ink, -0.28, 0.33, 0.9, 0.1, 0.03, 0);
      boot.box(light(pen.look, a, 0.5), -0.26, -0.54, 0.46, 0.13, 0.04);
      for (const y of [-0.28, -0.14, 0]) boot.line(c.pale, 0.04, [0.04, y], [0.17, y + 0.04]);
    }, -0.62, false, 0.045);
    pen.arc(kit.mark, 0.012, 0.42, 0.3, 0.36, 0.75, 1.25);
    pen.arc(kit.mark, 0.012, 0.42, 0.3, 0.42, 0.85, 1.2);
    pulled(kit, 0.84, 0.52);
    pen.box(c.toned(c.gold, 0.42), 0.66, 0.94, 0.3, 0.06, 0.01);
    pen.at(0.85, 0.66, 0.27, (sack) => {
      sack.form(c.toned(c.gold, 0.88), (g) => {
        g.moveTo(-0.1, -0.42);
        g.bezierCurveTo(-0.5, -0.3, -0.5, 0.46, -0.36, 0.5);
        g.quadraticCurveTo(0, 0.56, 0.36, 0.5);
        g.bezierCurveTo(0.5, 0.46, 0.5, -0.3, 0.1, -0.42);
        g.lineTo(0.2, -0.58);
        g.lineTo(-0.2, -0.58);
        g.closePath();
      });
      sack.line(c.red, 0.08, [-0.11, -0.41], [0.11, -0.41]);
      sack.line(c.toned(c.gold, 0.45), 0.045, [0, 0.36], [0, -0.14]);
      for (const y of [-0.08, 0.06, 0.2]) for (const side of [-1, 1]) sack.disc(c.toned(c.gold, 0.5), side * 0.09, y, 0.1, 0.045, side * -0.8);
    }, 0.2, false, 0.045);
    swish(kit, 0.72, 0.56, Math.PI / 2, 0.08, 0.035, 2);
    puff(kit, 0.72, 0.9, 0.09);
  },
  // The candle rolls under a thread and burns it, the weight falls
  (kit) => {
    const { pen, c, a, b } = kit;
    trackIn(kit, [0.05, 0.52], [0.08, 0.76], [0.16, 0.9], [0.22, 0.93]);
    rolling(kit, 0.17, 0.83, 0.7);
    const flameAt: Dot = [0.42, 0.44];
    pen.line(c.ink, 0.016, [0.18, 0.32], [0.37, 0.36]);
    pen.line(c.ink, 0.016, [0.46, 0.37], [0.72, 0.5]);
    pen.ball(c.grey, 0.18, 0.32, 0.028);
    pen.line(c.toned(c.red, 0.6), 0.02, [0.36, 0.358], [0.375, 0.361]);
    pen.line(c.toned(c.red, 0.6), 0.02, [0.455, 0.368], [0.47, 0.375]);
    pen.box(a, 0.29, 0.88, 0.27, 0.06, 0.02);
    for (const x of [0.35, 0.5]) {
      pen.ball(c.grey, x, 0.96, 0.038);
      pen.disc(c.ink, x, 0.96, 0.012);
    }
    pen.form(c.pale, (g) => {
      g.moveTo(0.365, 0.88);
      g.lineTo(0.365, 0.56);
      g.quadraticCurveTo(0.42, 0.52, 0.475, 0.56);
      g.lineTo(0.475, 0.64);
      g.quadraticCurveTo(0.5, 0.7, 0.475, 0.74);
      g.lineTo(0.475, 0.88);
      g.closePath();
    });
    pen.line(c.toned(c.grey, 0.75), 0.016, [0.4, 0.6], [0.4, 0.72]);
    pen.line(c.ink, 0.014, [0.42, 0.55], [0.42, 0.49]);
    flame(pen, c, ...flameAt, 0.17);
    swish(kit, 0.29, 0.79, 0, 0.06, 0.04, 2);
    pulled(kit, 0.76, 0.46);
    pen.arc(c.ink, 0.045, 0.76, 0.52, 0.045, 0, TAU);
    pen.arc(c.grey, 0.02, 0.76, 0.52, 0.045, 0, TAU);
    pen.poly(b, [[0.69, 0.57], [0.83, 0.57], [0.91, 0.82], [0.61, 0.82]]);
    pen.facet(light(pen.look, b, 0.4), [0.71, 0.59], [0.74, 0.59], [0.69, 0.79], [0.65, 0.79]);
    star(pen, c.pale, 0.77, 0.71, 0.055, 0);
    for (const x of [0.62, 0.9]) swish(kit, x, 0.54, Math.PI / 2, 0.1, 0.03, 2);
  },
  // Cheese drops in front of a mouse, and its wheel winds the cord
  (kit) => {
    const { pen, c, a, b } = kit;
    trackIn(kit, [0.1, 0.45], [0.17, 0.46]);
    rolling(kit, 0.14, 0.385, 0.05);
    const [x, y, r] = [0.52, 0.66, 0.29];
    pen.poly(c.toned(c.gold, 0.42), [[x - 0.04, y], [x + 0.04, y], [x + 0.22, 1], [x + 0.15, 1], [x, y + 0.08], [x - 0.15, 1], [x - 0.22, 1]]);
    pen.disc(withAlpha(c.pale, 0.3), x, y, r);
    for (let k = 0; k < 12; k++) pen.line(k % 3 ? c.toned(c.grey, 0.5) : a, 0.014, [x, y], [x + Math.cos(k * 0.5236 + 0.2) * r, y + Math.sin(k * 0.5236 + 0.2) * r]);
    pen.arc(c.ink, 0.062, x, y, r, 0, TAU);
    pen.arc(a, 0.038, x, y, r, 0, TAU);
    mouse(pen, c, x - 0.02, y + 0.155, 0.24, 0);
    pen.line(c.ink, 0.034, [0.2, 0.34], [0.27, 0.42], [0.58, 0.5]);
    pen.line(b, 0.018, [0.2, 0.34], [0.27, 0.42], [0.58, 0.5]);
    pen.ball(c.grey, 0.27, 0.42, 0.024);
    pen.line(c.ink, 0.01, [0.6, 0.5], [0.67, 0.69]);
    pen.poly(c.gold, [[0.6, 0.79], [0.75, 0.79], [0.75, 0.73], [0.67, 0.69]]);
    for (const [u, v] of [[0.66, 0.76], [0.72, 0.755]]) pen.disc(c.toned(c.gold, 0.5), u, v, 0.012);
    for (const at of [3.5, 5.2]) {
      pen.arc(kit.mark, 0.012, x, y, r + 0.055, at, at + 0.5);
      pen.arc(kit.mark, 0.012, x, y, r + 0.085, at + 0.1, at + 0.4);
    }
    pen.ball(b, x + 0.02, y, 0.05);
    pulled(kit, 0.92, 0.58);
    cord(kit, (g) => {
      g.moveTo(0.92, 0.57);
      g.quadraticCurveTo(0.9, 0.64, x + 0.06, y + 0.04);
    });
  },
  // The ball opens the tap, juice fills the jug
  (kit) => {
    const { pen, c, a } = kit;
    const juice = c.toned(c.gold, 0.74);
    trackIn(kit, [0.1, 0.45], [0.16, 0.45]);
    for (const x of [0.17, 0.41]) post(kit, x, 0.78, 1, c.toned(c.gold, 0.42));
    pen.box(c.toned(c.blue, 0.9), 0.13, 0.52, 0.32, 0.28, 0.05);
    pen.flat(juice, 0.14, 0.59, 0.3, 0.2, 0.04);
    for (const [x, y] of [[0.2, 0.63], [0.31, 0.61], [0.38, 0.66], [0.25, 0.72]]) {
      pen.ball(c.toned(c.red, 0.62), x, y, 0.042);
      pen.disc(c.green, x + 0.012, y - 0.034, 0.014, 0.008);
    }
    pen.box(a, 0.12, 0.49, 0.34, 0.05, 0.02);
    pen.line(c.ink, 0.036, [0.33, 0.49], [0.31, 0.37]);
    pen.ball(c.gold, 0.305, 0.36, 0.03);
    pen.arc(kit.mark, 0.012, 0.33, 0.49, 0.17, -1.35, -0.9);
    rolling(kit, 0.22, 0.385, 0);
    const pipe: Dot[] = [[0.44, 0.75], [0.52, 0.74], [0.62, 0.64], [0.55, 0.54], [0.48, 0.63], [0.57, 0.72], [0.68, 0.6], [0.72, 0.57], [0.735, 0.64]];
    pen.curve(c.ink, 0.062, pipe);
    pen.curve(c.toned(c.blue, 0.9), 0.04, pipe);
    pen.curve(juice, 0.022, pipe);
    pen.line(c.ink, 0.034, [0.735, 0.65], [0.735, 0.86]);
    pen.line(juice, 0.022, [0.735, 0.65], [0.735, 0.86]);
    pulled(kit, 0.81, 0.62);
    pen.arc(c.ink, 0.02, 0.81, 0.74, 0.11, Math.PI, TAU);
    pen.form(c.toned(c.blue, 0.92), (g) => {
      g.moveTo(0.68, 0.72);
      g.lineTo(0.92, 0.72);
      g.lineTo(0.9, 0.93);
      g.lineTo(0.72, 0.93);
      g.closePath();
    });
    pen.facet(juice, [0.705, 0.79], [0.905, 0.79], [0.892, 0.92], [0.728, 0.92]);
    pen.line(juice, 0.022, [0.735, 0.7], [0.735, 0.82]);
    for (const [x, y] of [[0.78, 0.84], [0.84, 0.87], [0.82, 0.81]]) pen.disc(c.pale, x, y, 0.011);
    swish(kit, 0.96, 0.8, Math.PI / 2, 0.1, 0.035, 2);
  },
  // The ball lights the stove, steam turns the windmill
  (kit) => {
    const { pen, c, a, b } = kit;
    trackIn(kit, [0.035, 0.5], [0.04, 0.74], [0.075, 0.86]);
    pen.box(b, 0.14, 0.82, 0.38, 0.18, 0.03);
    for (const x of [0.24, 0.33, 0.42]) {
      flame(pen, c, x, 0.79, 0.1);
      pen.disc(c.pale, x, 0.92, 0.018);
    }
    pen.line(c.ink, 0.024, [0.16, 0.75], [0.5, 0.75]);
    rolling(kit, 0.09, 0.88, 0.8);
    pen.arc(c.ink, 0.05, 0.33, 0.52, 0.09, Math.PI, TAU);
    pen.arc(a, 0.026, 0.33, 0.52, 0.09, Math.PI, TAU);
    pen.poly(a, [[0.4, 0.64], [0.52, 0.53], [0.545, 0.56], [0.44, 0.71]]);
    pen.form(a, (g) => {
      g.moveTo(0.2, 0.74);
      g.bezierCurveTo(0.17, 0.5, 0.49, 0.5, 0.46, 0.74);
      g.closePath();
    });
    pen.curve(light(pen.look, a, 0.55), 0.02, [[0.235, 0.69], [0.25, 0.62], [0.28, 0.585]]);
    pen.ball(c.gold, 0.33, 0.54, 0.024);
    puff(kit, 0.57, 0.49, 0.075);
    puff(kit, 0.63, 0.6, 0.05);
    const [x, y] = [0.78, 0.6];
    post(kit, x, y);
    pen.at(x, y, 1, (mill) => {
      for (let k = 0; k < 6; k++) {
        const w = k * 1.047 + 0.3;
        mill.at(0, 0, 1, (blade) => blade.form(k % 2 ? c.pale : c.red, (g) => {
          g.moveTo(0, 0);
          g.quadraticCurveTo(0.06, -0.09, 0.19, -0.07);
          g.quadraticCurveTo(0.2, 0, 0.17, 0.03);
          g.closePath();
        }), w);
      }
      mill.ball(c.gold, 0, 0, 0.03);
    });
    for (const from of [-2.4, 0.2]) pen.arc(kit.mark, 0.012, x, y, 0.225, from, from + 0.7);
    pulled(kit, 0.86, 0.3);
    cord(kit, (g) => {
      g.moveTo(0.86, 0.3);
      g.lineTo(0.86, 0.72);
      g.quadraticCurveTo(0.85, 0.8, 0.78, 0.8);
    });
    pen.ball(c.toned(c.gold, 0.5), 0.78, 0.8, 0.045);
  },
  // The ball presses the toaster, toast flies into the basket
  (kit) => {
    const { pen, c, a, b } = kit;
    trackIn(kit, [0.06, 0.46], [0.1, 0.5]);
    toast(pen, c, 0.3, 0.63, 0.17);
    pen.form(a, (g) => g.roundRect(0.15, 0.66, 0.36, 0.33, [0.09, 0.09, 0.03, 0.03]));
    pen.line(light(pen.look, a, 0.55), 0.022, [0.2, 0.74], [0.2, 0.88]);
    pen.box(c.ink, 0.22, 0.65, 0.22, 0.024, 0.01, 0);
    star(pen, light(pen.look, a, 0.7), 0.35, 0.84, 0.06, 0);
    pen.line(c.ink, 0.04, [0.15, 0.8], [0.06, 0.8]);
    pen.line(b, 0.02, [0.14, 0.8], [0.06, 0.8]);
    rolling(kit, 0.075, 0.73, Math.PI / 2);
    toast(pen, c, 0.38, 0.4, 0.17, 0.35);
    toast(pen, c, 0.6, 0.31, 0.17, 1.1);
    swish(kit, 0.34, 0.54, -1.2, 0.07, 0.04);
    swish(kit, 0.5, 0.34, -0.2, 0.06, 0.04);
    pulled(kit, 0.8, 0.46);
    pen.line(c.ink, 0.014, [0.62, 0.7], [0.8, 0.45], [0.97, 0.7]);
    toast(pen, c, 0.75, 0.68, 0.17, -0.4);
    toast(pen, c, 0.86, 0.69, 0.17, 0.3);
    pen.form(c.toned(c.gold, 0.6), (g) => {
      g.moveTo(0.61, 0.7);
      g.lineTo(0.98, 0.7);
      g.lineTo(0.92, 0.88);
      g.lineTo(0.67, 0.88);
      g.closePath();
    });
    for (const y of [0.76, 0.82]) pen.line(c.toned(c.gold, 0.36), 0.014, [0.64, y], [0.95, y]);
    for (const x of [0.71, 0.79, 0.87]) pen.line(c.toned(c.gold, 0.36), 0.014, [x, 0.71], [x, 0.87]);
    swish(kit, 0.79, 0.98, -Math.PI / 2, 0.05, 0.08);
  },
  // The ball wakes the clock, its bird dives with the cord
  (kit) => {
    const { pen, c, a, b } = kit;
    trackIn(kit, [0.12, 0.47], [0.2, 0.62], [0.26, 0.86]);
    pen.line(c.ink, 0.02, [0.34, 0.66], [0.3, 0.86]);
    pen.ball(c.gold, 0.3, 0.87, 0.05);
    pen.arc(kit.mark, 0.012, 0.34, 0.6, 0.33, 1.15, 1.45);
    pen.line(c.ink, 0.02, [0.42, 0.66], [0.42, 0.8]);
    pen.blob(c.toned(c.gold, 0.4), [[0.39, 0.8], [0.45, 0.8], [0.45, 0.9], [0.42, 0.93], [0.39, 0.9]]);
    pen.box(a, 0.21, 0.32, 0.31, 0.36, 0.02);
    pen.poly(b, [[0.15, 0.36], [0.365, 0.14], [0.58, 0.36], [0.54, 0.4], [0.365, 0.23], [0.19, 0.4]]);
    pen.ball(c.pale, 0.34, 0.52, 0.105);
    for (let k = 0; k < 12; k++) pen.disc(c.ink, 0.34 + Math.sin(k * 0.5236) * 0.08, 0.52 - Math.cos(k * 0.5236) * 0.08, k % 3 ? 0.005 : 0.01);
    pen.line(c.ink, 0.017, [0.34, 0.46], [0.34, 0.52], [0.385, 0.545]);
    rolling(kit, 0.2, 0.75, 1.2);
    // Folding arm
    for (let k = 0; k < 3; k++) {
      const [x, y] = [0.52 + k * 0.07, 0.42 + k * 0.045];
      pen.line(c.ink, 0.026, [x, y - 0.03], [x + 0.07, y + 0.075]);
      pen.line(c.grey, 0.012, [x, y - 0.03], [x + 0.07, y + 0.075]);
      pen.line(c.ink, 0.026, [x, y + 0.03], [x + 0.07, y + 0.015]);
      pen.line(c.grey, 0.012, [x, y + 0.03], [x + 0.07, y + 0.015]);
    }
    pulled(kit, 0.89, 0.68);
    pen.at(0.78, 0.6, 0.24, (bird) => {
      bird.poly(c.blue, [[-0.3, -0.06], [-0.62, -0.18], [-0.6, 0.12], [-0.3, 0.12]]);
      bird.ball(c.blue, 0, 0, 0.38, 0.26);
      bird.ball(c.toned(c.blue, 0.7), -0.08, 0.02, 0.2, 0.12, 0.2);
      bird.ball(c.blue, 0.28, -0.16, 0.2);
      bird.poly(c.gold, [[0.44, -0.2], [0.66, -0.1], [0.44, -0.06]]);
      bird.disc(c.pale, 0.32, -0.2, 0.07);
      bird.disc(c.ink, 0.34, -0.2, 0.035);
      for (const k of [-1, 0, 1]) bird.line(c.ink, 0.05, [0.2 + k * 0.05, -0.34], [0.16 + k * 0.1, -0.48]);
    }, 0.6, false, 0.05);
    swish(kit, 0.67, 0.44, 0.6, 0.06, 0.05);
    for (const [x, y, s] of [[0.66, 0.84, 1], [0.78, 0.9, 0.8]]) {
      pen.disc(kit.mark, x, y, 0.022 * s, 0.017 * s, -0.4);
      pen.line(kit.mark, 0.01, [x + 0.018 * s, y], [x + 0.018 * s, y - 0.08 * s], [x + 0.05 * s, y - 0.06 * s]);
    }
  },
  // The ball topples a tower of cups, the teapot falls
  (kit) => {
    const { pen, c, a, b } = kit;
    trackIn(kit, [0.12, 0.45], [0.24, 0.47]);
    rolling(kit, 0.21, 0.395, 0.05);
    const paints = [a, c.pale, b, c.gold, c.red];
    const pile: [number, number, number][] = [[0.34, 0.93, 0], [0.345, 0.82, 0.03], [0.36, 0.71, 0.08], [0.39, 0.6, 0.2], [0.45, 0.49, 0.45]];
    pile.forEach(([x, y, turn], k) => {
      pen.ball(c.toned(paints[k], 0.8), x, y + 0.05, 0.1, 0.018, turn);
      cup(pen, c, paints[k], x, y, 0.13, turn);
    });
    cup(pen, c, c.green, 0.57, 0.42, 0.13, 1.3);
    pen.arc(kit.mark, 0.012, 0.34, 0.9, 0.47, -1.35, -1.12);
    pen.arc(kit.mark, 0.012, 0.34, 0.9, 0.53, -1.3, -1.1);
    pulled(kit, 0.8, 0.5);
    pen.at(0.8, 0.68, 0.3, (pot) => {
      pot.arc(c.ink, 0.17, 0.4, 0, 0.2, -1.6, 1.6);
      pot.arc(b, 0.09, 0.4, 0, 0.2, -1.6, 1.6);
      pot.form(b, (g) => {
        g.moveTo(-0.3, 0.12);
        g.quadraticCurveTo(-0.5, 0.06, -0.62, -0.26);
        g.lineTo(-0.5, -0.3);
        g.quadraticCurveTo(-0.44, -0.12, -0.28, -0.1);
      });
      pot.ball(b, 0.04, 0.02, 0.4, 0.36);
      pot.form(light(pen.look, b, 0.4), (g) => g.ellipse(0.04, -0.27, 0.22, 0.09, 0, Math.PI, TAU));
      pot.ball(c.gold, 0.04, -0.4, 0.07);
      for (const x of [-0.16, 0.04, 0.24]) pot.disc(c.pale, x, 0.06, 0.06);
    }, 0.35, false, 0.04);
    pen.line(c.toned(c.gold, 0.5), 0.022, [0.6, 0.66], [0.58, 0.8]);
    for (const [x, y] of [[0.57, 0.88], [0.61, 0.93], [0.55, 0.95]]) pen.disc(c.toned(c.gold, 0.5), x, y, 0.014, 0.02);
    for (const x of [0.66, 0.96]) swish(kit, x, 0.5, Math.PI / 2, 0.08, 0.03, 2);
  },
];

/** Steps in which the cord goes up and the next ball leaves to the right */
const CORD_STEPS: readonly Step[] = [
  // A flap opens under a jar full of balls
  (kit) => {
    const { pen, c, a } = kit;
    for (const x of [0.3, 0.62]) post(kit, x, 0.62, 1, c.toned(c.gold, 0.42));
    pen.box(a, 0.22, 0.9, 0.48, 0.1, 0.02);
    pen.ball(c.toned(c.blue, 0.92), 0.46, 0.38, 0.215);
    pen.clip((g) => g.arc(0.46, 0.38, 0.205, 0, TAU), () => {
      for (let i = 0; i < 5; i++) {
        for (let k = 0; k < 6; k++) {
          const [x, y] = [0.26 + k * 0.083 + (i % 2) * 0.041, 0.57 - i * 0.072];
          pen.ball([kit.chain, c.gold, kit.chain, c.blue, c.green][(i * 2 + k) % 5], x, y, 0.04, 0.04, 0, 0.009);
        }
      }
    });
    pen.arc(c.pale, 0.02, 0.46, 0.38, 0.165, 3.5, 4.4);
    pen.box(a, 0.32, 0.12, 0.28, 0.06, 0.02);
    pen.poly(a, [[0.3, 0.56], [0.62, 0.56], [0.55, 0.7], [0.37, 0.7]]);
    trackOut(kit, [0.5, 0.78], [0.62, 0.76], [0.76, 0.6], [0.88, 0.48]);
    lifted(kit, 0.16, 0.6);
    pen.line(c.ink, 0.044, [0.14, 0.62], [0.44, 0.76]);
    pen.line(c.gold, 0.024, [0.14, 0.62], [0.44, 0.76]);
    swish(kit, 0.12, 0.72, -Math.PI / 2, 0.08, 0.04, 2);
    rolling(kit, 0.52, 0.735);
    rolling(kit, 0.86, 0.42, -0.6);
  },
  // A tilted can pours over a water wheel, a paddle pushes the ball
  (kit) => {
    const { pen, c, a, b } = kit;
    const water = c.toned(c.blue, 0.7);
    const [x, y, r] = [0.58, 0.68, 0.22];
    pen.curve(water, 0.05, [[0.36, 0.44], [0.43, 0.45], [0.47, 0.54], [0.47, 0.62]]);
    pen.curve(c.pale, 0.012, [[0.37, 0.44], [0.43, 0.46], [0.465, 0.56]]);
    lifted(kit, 0.13, 0.32);
    pen.at(0.21, 0.42, 0.28, (can) => {
      can.arc(c.ink, 0.15, -0.36, -0.06, 0.26, 1.7, 4.6);
      can.arc(a, 0.08, -0.36, -0.06, 0.26, 1.7, 4.6);
      can.poly(a, [[0.28, 0.24], [0.62, -0.18], [0.7, -0.12], [0.3, 0.38]]);
      can.form(a, (g) => g.roundRect(-0.34, -0.32, 0.66, 0.72, 0.06));
      can.poly(a, [[0.52, -0.28], [0.8, -0.1], [0.74, -0.02], [0.54, -0.14]]);
      can.box(light(pen.look, a, 0.5), -0.34, -0.12, 0.66, 0.1, 0, 0);
    }, 0.62, false, 0.045);
    pen.poly(c.toned(c.gold, 0.42), [[x - 0.03, y], [x + 0.03, y], [x + 0.18, 1], [x + 0.11, 1], [x, y + 0.1], [x - 0.11, 1], [x - 0.18, 1]]);
    for (let k = 0; k < 8; k++) {
      const w = k * 0.7854 + 0.2;
      const [u, v] = [Math.cos(w), Math.sin(w)];
      pen.line(c.toned(c.gold, 0.36), 0.026, [x, y], [x + u * r, y + v * r]);
      pen.line(c.ink, 0.04, [x + u * r * 0.86 - v * 0.05, y + v * r * 0.86 + u * 0.05], [x + u * r * 1.12, y + v * r * 1.12]);
      pen.line(b, 0.02, [x + u * r * 0.86 - v * 0.05, y + v * r * 0.86 + u * 0.05], [x + u * r * 1.12, y + v * r * 1.12]);
    }
    pen.arc(c.ink, 0.05, x, y, r * 0.8, 0, TAU);
    pen.arc(b, 0.028, x, y, r * 0.8, 0, TAU);
    pen.ball(c.gold, x, y, 0.035);
    for (const from of [-1.9, 2.2]) pen.arc(kit.mark, 0.012, x, y, r + 0.075, from, from + 0.6);
    pen.box(c.toned(c.blue, 0.56), 0.3, 0.93, 0.52, 0.07, 0.02);
    for (const [u, v] of [[0.36, 0.88], [0.44, 0.86], [0.78, 0.89]]) pen.disc(water, u, v, 0.014, 0.02);
    trackOut(kit, [0.82, 0.5], [0.9, 0.47]);
    rolling(kit, 0.87, 0.405, 0);
  },
  // The pan flips an egg onto the seesaw
  (kit) => {
    const { pen, c, a, b } = kit;
    pen.box(b, 0.12, 0.86, 0.32, 0.14, 0.03);
    for (const x of [0.2, 0.28, 0.36]) flame(pen, c, x, 0.83, 0.095);
    lifted(kit, 0.1, 0.62);
    pen.line(c.ink, 0.05, [0.08, 0.62], [0.26, 0.7]);
    pen.line(c.toned(c.gold, 0.44), 0.028, [0.08, 0.62], [0.26, 0.7]);
    pen.at(0.34, 0.73, 0.3, (pan) => pan.form(c.toned(c.grey, 0.34), (g) => {
      g.moveTo(-0.38, -0.12);
      g.lineTo(0.38, -0.12);
      g.quadraticCurveTo(0.32, 0.12, 0.2, 0.12);
      g.lineTo(-0.2, 0.12);
      g.quadraticCurveTo(-0.32, 0.12, -0.38, -0.12);
    }), 0.38, false, 0.04);
    pen.arc(kit.mark, 0.012, 0.26, 0.72, 0.24, -1.1, -0.5);
    pen.at(0.44, 0.36, 0.24, (fried) => {
      fried.blob(c.pale, [[-0.46, 0.02], [-0.3, -0.26], [0.02, -0.2], [0.34, -0.3], [0.48, 0.0], [0.24, 0.2], [-0.02, 0.28], [-0.32, 0.24]]);
      fried.ball(c.gold, 0, -0.01, 0.17, 0.15);
      fried.disc(c.pale, -0.05, -0.06, 0.04);
    }, -0.35, false, 0.05);
    swish(kit, 0.36, 0.52, -1.1, 0.07, 0.05);
    seesaw(kit, [0.54, 0.93], [0.9, 0.79]);
    pen.ball(c.pale, 0.58, 0.885, 0.09, 0.02, -0.36);
    const flight: Dot[] = [[0.56, 0.42], [0.62, 0.52], [0.61, 0.72]];
    for (let k = 0; k < 6; k++) pen.disc(kit.mark, ...between(k < 3 ? flight[0] : flight[1], k < 3 ? flight[1] : flight[2], (k % 3) / 3), 0.009);
    trackOut(kit, [0.78, 0.4], [0.88, 0.45]);
    for (let k = 0; k < 5; k++) pen.disc(kit.mark, 0.89 - k * k * 0.004, 0.72 - k * 0.065, 0.009);
    rolling(kit, 0.84, 0.365, 0);
  },
  // The cover comes off the fish, the cat leaps and its tail sweeps the ball away
  (kit) => {
    const { pen, c, a, b } = kit;
    lifted(kit, 0.22, 0.36);
    pen.form(c.toned(c.grey, 0.86), (g) => {
      g.moveTo(0.08, 0.56);
      g.bezierCurveTo(0.08, 0.34, 0.36, 0.34, 0.36, 0.56);
      g.closePath();
    });
    pen.curve(c.pale, 0.018, [[0.12, 0.52], [0.14, 0.46], [0.19, 0.43]]);
    pen.ball(c.gold, 0.22, 0.385, 0.026);
    swish(kit, 0.22, 0.6, -Math.PI / 2, -0.07, 0.09);
    pen.box(a, 0.04, 0.9, 0.38, 0.1, 0.02);
    pen.ball(c.pale, 0.23, 0.89, 0.18, 0.026);
    pen.at(0.23, 0.83, 0.26, (dish) => fish(dish, c.blue, c.pale, 1), 0, false, 0.045);
    post(kit, 0.86, 0.5, 1, c.toned(c.gold, 0.42));
    pen.box(b, 0.52, 0.86, 0.26, 0.05, 0.02);
    for (const x of [0.56, 0.74]) post(kit, x, 0.91, 1, c.toned(c.gold, 0.42), 0.028);
    pen.ball(c.red, 0.65, 0.84, 0.12, 0.034);
    trackOut(kit, [0.79, 0.47], [0.9, 0.47]);
    cat(pen, c, [c.gold, c.toned(c.grey, 0.72), c.toned(c.gold, 0.56)][Math.floor(kit.roll[0] * 3)], 0.58, 0.6, 0.36);
    swish(kit, 0.72, 0.76, -2.5, 0.07, 0.045);
    rolling(kit, 0.94, 0.385, 0);
  },
  // A lever presses the bellows and blows the ball up a tube
  (kit) => {
    const { pen, c, a, b } = kit;
    lifted(kit, 0.1, 0.4);
    pen.poly(c.toned(c.gold, 0.42), [[0.24, 0.48], [0.31, 1], [0.17, 1]]);
    pen.box(c.toned(c.gold, 0.5), 0.33, 0.88, 0.3, 0.05, 0.015);
    pen.form(a, (g) => {
      g.moveTo(0.35, 0.88);
      for (let k = 1; k <= 3; k++) {
        g.lineTo(0.31, 0.88 - k * 0.075 + 0.035);
        g.lineTo(0.35, 0.88 - k * 0.075);
      }
      g.lineTo(0.59, 0.655);
      for (let k = 3; k >= 1; k--) {
        g.lineTo(0.63, 0.88 - k * 0.075 + 0.035);
        g.lineTo(0.59, 0.88 - (k - 1) * 0.075);
      }
      g.closePath();
    });
    for (const y of [0.73, 0.805]) pen.line(deep(pen.look, a, 0.5), 0.012, [0.35, y], [0.59, y]);
    pen.box(c.toned(c.gold, 0.5), 0.33, 0.61, 0.28, 0.05, 0.015);
    pen.line(c.ink, 0.05, [0.08, 0.41], [0.48, 0.58]);
    pen.line(b, 0.028, [0.08, 0.41], [0.48, 0.58]);
    pen.ball(c.grey, 0.24, 0.478, 0.026);
    swish(kit, 0.52, 0.53, Math.PI / 2, 0.08, 0.05);
    const tube: Dot[] = [[0.62, 0.92], [0.76, 0.92], [0.82, 0.8], [0.82, 0.5]];
    pen.curve(c.ink, 0.13, tube);
    pen.curve(c.toned(c.blue, 0.88), 0.104, tube);
    pen.curve(c.pale, 0.014, [[0.79, 0.76], [0.79, 0.54]]);
    for (const y of [0.76, 0.66]) pen.ball(kit.chain, 0.822, y, 0.04, 0.04, 0, 0.01);
    pen.line(kit.mark, 0.012, [0.66, 0.92], [0.74, 0.915]);
    trackOut(kit, [0.9, 0.46]);
    puff(kit, 0.8, 0.41, 0.07);
    rolling(kit, 0.88, 0.33, -0.7);
    swish(kit, 0.7, 0.42, Math.PI, 0.06, 0.05);
  },
  // Gears drive a belt that carries balls up
  (kit) => {
    const { pen, c, a, b } = kit;
    const gear = (x: number, y: number, r: number, teeth: number, color: string, turn: number) => {
      pen.form(color, (g) => {
        for (let i = 0; i < teeth * 4; i++) {
          const w = turn + ((i + 0.5) / (teeth * 4)) * TAU;
          const far = i % 4 < 2 ? r * 1 + 0.02 : r - 0.018;
          g.lineTo(x + Math.cos(w) * far, y + Math.sin(w) * far);
        }
        g.closePath();
      });
      pen.disc(light(pen.look, color, 0.45), x, y, r * 0.62);
      for (let k = 0; k < 4; k++) pen.line(color, r * 0.2, [x, y], [x + Math.cos(turn + k * 1.571) * r * 0.66, y + Math.sin(turn + k * 1.571) * r * 0.66]);
      pen.ball(c.grey, x, y, r * 0.2);
    };
    const [from, to]: [Dot, Dot] = [[0.42, 0.84], [0.86, 0.5]];
    post(kit, 0.8, 0.56);
    post(kit, 0.5, 0.8);
    pen.line(c.ink, 0.13, from, to);
    pen.line(c.toned(c.grey, 0.4), 0.105, from, to);
    pen.line(c.toned(c.grey, 0.66), 0.05, from, to);
    for (const end of [from, to]) pen.ball(c.gold, ...end, 0.034);
    const slope = Math.atan2(to[1] - from[1], to[0] - from[0]);
    for (const [k, t] of [0.12, 0.42, 0.72].entries()) {
      const [x, y] = between(from, to, t);
      const [u, v] = [x + Math.sin(slope) * 0.1, y - Math.cos(slope) * 0.1];
      pen.line(c.ink, 0.026, [x - 0.055 + Math.sin(slope) * 0.055, y - Math.cos(slope) * 0.055 + 0.04], [u - 0.055, v + 0.035]);
      if (k === 1) egg(pen, c.pale, u, v, 0.1, slope);
      else rolling(kit, u, v);
    }
    lifted(kit, 0.12, 0.44);
    gear(0.2, 0.44, 0.09, 9, a, 0.1);
    gear(0.27, 0.64, 0.115, 12, b, 0.32);
    gear(0.42, 0.84, 0.09, 9, c.gold, 0.2);
    pen.arc(kit.mark, 0.012, 0.27, 0.64, 0.165, 2.2, 3.1);
    pen.arc(kit.mark, 0.012, 0.2, 0.44, 0.14, -1, -0.2);
    trackOut(kit, [0.93, 0.44]);
    rolling(kit, 0.95, 0.375, 0);
    cup(pen, c, a, 0.12, 0.93, 0.13);
  },
  // Slices of bread fall like dominoes
  (kit) => {
    const { pen, c, a, b } = kit;
    for (const x of [0.16, 0.5, 0.8]) post(kit, x, 0.56, 1, c.toned(c.gold, 0.42));
    pen.box(b, 0.08, 0.53, 0.77, 0.045, 0.01);
    lifted(kit, 0.12, 0.3);
    const slice = (x: number, turn: number) => pen.at(x, 0.53, 1, (s) => {
      s.form(c.toned(c.gold, 0.5), (g) => g.roundRect(-0.022, -0.21, 0.044, 0.21, 0.02));
      s.flat(c.toned(c.gold, 0.88), -0.012, -0.195, 0.024, 0.18, 0.01);
    }, turn);
    slice(0.2, 0.95);
    slice(0.31, 0.82);
    slice(0.42, 0.66);
    slice(0.53, 0.46);
    slice(0.64, 0.24);
    slice(0.75, 0.03);
    pen.line(c.ink, 0.03, [0.12, 0.3], [0.12, 0.5]);
    pen.line(a, 0.014, [0.12, 0.31], [0.12, 0.49]);
    for (const [x, k] of [[0.5, 0], [0.63, 1]]) pen.arc(kit.mark, 0.012, x, 0.53, 0.26, -1.5 + k * 0.1, -1.15 + k * 0.1);
    trackOut(kit, [0.84, 0.5], [0.92, 0.46]);
    rolling(kit, 0.86, 0.42, 0);
    // Butter and jam wait below
    pen.ball(c.pale, 0.33, 0.965, 0.15, 0.026);
    pen.poly(c.toned(c.gold, 0.88), [[0.23, 0.95], [0.23, 0.86], [0.41, 0.86], [0.41, 0.95]]);
    pen.facet(c.toned(c.gold, 0.78), [0.36, 0.865], [0.405, 0.865], [0.405, 0.945], [0.36, 0.945]);
    for (const [x, jam] of [[0.6, c.red], [0.7, c.violet]] as const) {
      pen.box(jam, x - 0.042, 0.83, 0.084, 0.17, 0.02);
      pen.box(c.pale, x - 0.03, 0.89, 0.06, 0.06, 0.008, 0);
      pen.box(a, x - 0.046, 0.8, 0.092, 0.04, 0.012);
    }
  },
  // A screw turns in its tube and lifts the balls
  (kit) => {
    const { pen, c, a, b } = kit;
    const [from, to]: [Dot, Dot] = [[0.24, 0.87], [0.78, 0.42]];
    post(kit, 0.68, 0.58);
    pen.poly(c.toned(c.gold, 0.42), [[0.12, 1], [0.2, 0.86], [0.32, 0.86], [0.42, 1]]);
    pen.line(c.ink, 0.2, from, to);
    pen.line(c.toned(c.blue, 0.9), 0.174, from, to);
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    pen.at(from[0], from[1], 1, (tube) => {
      tube.line(c.grey, 0.03, [0, 0], [length, 0]);
      for (let k = 0; k < 6; k++) {
        const x = 0.02 + k * 0.118;
        tube.curve(c.ink, 0.036, [[x, 0.078], [x + 0.018, 0], [x + 0.06, -0.078]]);
        tube.curve(b, 0.018, [[x, 0.078], [x + 0.018, 0], [x + 0.06, -0.078]]);
        if (k < 5) tube.ball(k % 2 ? c.gold : kit.chain, x + 0.082, 0.036, 0.036, 0.036, 0, 0.01);
      }
      tube.line(c.pale, 0.012, [0.04, -0.066], [length - 0.06, -0.066]);
    }, Math.atan2(to[1] - from[1], to[0] - from[0]));
    lifted(kit, 0.12, 0.8);
    pen.ball(a, 0.18, 0.92, 0.085);
    pen.ball(light(pen.look, a, 0.5), 0.18, 0.92, 0.045);
    pen.disc(c.ink, 0.18, 0.92, 0.014);
    cord(kit, (g) => g.arc(0.18, 0.92, 0.066, 3.3, 5));
    pen.arc(kit.mark, 0.012, 0.18, 0.92, 0.12, -0.9, -0.1);
    pen.arc(kit.mark, 0.012, 0.18, 0.92, 0.15, -0.8, -0.2);
    trackOut(kit, [0.87, 0.45], [0.93, 0.46]);
    rolling(kit, 0.92, 0.395, 0.2);
    // Sugar
    pen.box(c.pale, 0.8, 0.88, 0.15, 0.12, 0.03);
    pen.box(a, 0.79, 0.85, 0.17, 0.04, 0.015);
  },
  // The latch frees a spoon, and the spoon throws the ball into a funnel
  (kit) => {
    const { pen, c, a, b } = kit;
    lifted(kit, 0.13, 0.7);
    pen.line(c.ink, 0.034, [0.13, 0.7], [0.13, 0.8], [0.19, 0.8]);
    pen.line(c.gold, 0.016, [0.13, 0.7], [0.13, 0.8], [0.19, 0.8]);
    pen.poly(b, [[0.38, 0.8], [0.52, 1], [0.24, 1]]);
    pen.arc(c.ink, 0.024, 0.3, 0.9, 0.05, 2.2, 5.2);
    pen.at(0.38, 0.78, 1, (spoon) => {
      spoon.line(c.ink, 0.052, [0.2, 0], [-0.2, 0]);
      spoon.line(c.grey, 0.03, [0.2, 0], [-0.2, 0]);
      spoon.ball(c.grey, -0.27, 0, 0.1, 0.06);
      spoon.disc(c.toned(c.grey, 0.86), -0.27, -0.005, 0.07, 0.038);
    }, 1.05);
    for (const r of [0.24, 0.29]) pen.arc(kit.mark, 0.012, 0.38, 0.78, r, 3.35, 3.9);
    for (let k = 0; k < 8; k++) {
      const t = k / 8;
      pen.disc(kit.mark, mix(0.26, 0.76, t), 0.48 - Math.sin(t * Math.PI) * 0.2 - t * 0.12, 0.01);
    }
    rolling(kit, 0.55, 0.24, 0.25);
    post(kit, 0.78, 0.5, 1, c.toned(c.gold, 0.42));
    trackOut(kit, [0.79, 0.52], [0.88, 0.47]);
    pen.poly(a, [[0.66, 0.34], [0.92, 0.34], [0.83, 0.46], [0.83, 0.52], [0.75, 0.52], [0.75, 0.46]]);
    pen.box(light(pen.look, a, 0.45), 0.64, 0.31, 0.3, 0.045, 0.02);
    rolling(kit, 0.93, 0.395, 0.1);
    // Bowl of cereal
    pen.form(c.pale, (g) => {
      g.moveTo(0.54, 0.84);
      g.lineTo(0.9, 0.84);
      g.quadraticCurveTo(0.87, 1, 0.78, 1);
      g.lineTo(0.66, 1);
      g.quadraticCurveTo(0.57, 1, 0.54, 0.84);
    });
    pen.line(a, 0.026, [0.575, 0.91], [0.865, 0.91]);
    for (let k = 0; k < 7; k++) pen.arc(c.toned(c.gold, k % 2 ? 0.56 : 0.72), 0.02, 0.58 + k * 0.047, 0.825 - (k % 2) * 0.018, 0.018, 0, TAU);
  },
];

/** Two slots wide: the reason for it all. The ball rolls on overhead, once around a loop. */
function drawBreakfast(kit: Kit, skin: string, hair: string) {
  const { pen, c, a, b, roll } = kit;
  const x = 1.08;
  // The one who waits
  const sleeve = contrastingColor(skin, [a, b, c.pale], 1.4);
  const trim = contrastingColor(sleeve, [c.pale, c.ink], 1.4);
  pen.box(c.toned(c.gold, 0.4), x - 0.23, 0.5, 0.46, 0.4, [0.12, 0.12, 0, 0]);
  pen.form(sleeve, (g) => {
    g.moveTo(x - 0.25, 0.92);
    g.bezierCurveTo(x - 0.24, 0.76, x - 0.14, 0.75, x, 0.75);
    g.bezierCurveTo(x + 0.14, 0.75, x + 0.24, 0.76, x + 0.25, 0.92);
    g.closePath();
  });
  for (const u of [-0.17, -0.085, 0.085, 0.17]) pen.line(trim, 0.014, [x + u, 0.79], [x + u, 0.9]);
  pen.poly(c.pale, [[x - 0.08, 0.76], [x + 0.08, 0.76], [x + 0.06, 0.86], [x, 0.9], [x - 0.06, 0.86]]);
  for (const side of [-1, 1]) {
    pen.line(c.ink, 0.085, [x + side * 0.24, 0.87], [x + side * 0.285, 0.8]);
    pen.line(sleeve, 0.06, [x + side * 0.24, 0.87], [x + side * 0.285, 0.8]);
    pen.line(c.ink, 0.026, [x + side * 0.29, 0.82], [x + side * 0.29, 0.62]);
    pen.line(c.grey, 0.014, [x + side * 0.29, 0.82], [x + side * 0.29, 0.62]);
    if (side < 0) {
      for (const k of [-1, 0, 1]) pen.line(c.ink, 0.014, [x - 0.29 + k * 0.022, 0.66], [x - 0.29 + k * 0.022, 0.59]);
    } else pen.box(c.grey, x + 0.275, 0.57, 0.034, 0.12, [0.016, 0.016, 0, 0]);
    pen.ball(skin, x + side * 0.29, 0.77, 0.036);
  }
  for (const side of [-1, 1]) pen.ball(skin, x + side * 0.125, 0.65, 0.026, 0.034);
  pen.ball(skin, x, 0.65, 0.125, 0.118);
  pen.form(hair, (g) => {
    g.moveTo(x - 0.13, 0.63);
    g.quadraticCurveTo(x - 0.1, 0.545, x, 0.56);
    g.quadraticCurveTo(x + 0.1, 0.545, x + 0.13, 0.63);
    g.quadraticCurveTo(x + 0.13, 0.52, x, 0.52);
    g.quadraticCurveTo(x - 0.13, 0.52, x - 0.13, 0.63);
  });
  for (const side of [-1, 1]) {
    pen.arc(c.ink, 0.013, x + side * 0.05, 0.64, 0.02, 0.15 * Math.PI, 0.85 * Math.PI);
    pen.disc(withAlpha(c.red, 0.45), x + side * 0.08, 0.685, 0.02, 0.013);
  }
  pen.form(c.toned(c.red, 0.3), (g) => {
    g.arc(x, 0.692, 0.034, 0, Math.PI);
    g.closePath();
  });
  if (roll[0] % 0.02 < 0.01) {
    // Nightcap
    pen.form(b, (g) => {
      g.moveTo(x - 0.115, 0.56);
      g.bezierCurveTo(x - 0.08, 0.4, x + 0.08, 0.36, x + 0.24, 0.5);
      g.quadraticCurveTo(x + 0.15, 0.49, x + 0.115, 0.56);
      g.closePath();
    });
    pen.box(c.pale, x - 0.13, 0.54, 0.26, 0.042, 0.02);
    pen.ball(c.pale, x + 0.25, 0.52, 0.036);
  } else {
    // Straight out of bed, with a sleeping mask pushed up
    pen.form(hair, (g) => {
      g.moveTo(x - 0.135, 0.63);
      for (const [u, v] of [[-0.2, 0.6], [-0.15, 0.55], [-0.2, 0.49], [-0.11, 0.49], [-0.1, 0.42], [-0.03, 0.46], [0.03, 0.4], [0.07, 0.47], [0.16, 0.44], [0.14, 0.52], [0.21, 0.55], [0.135, 0.63]]) g.lineTo(x + u, v);
      g.quadraticCurveTo(x + 0.08, 0.56, x, 0.57);
      g.quadraticCurveTo(x - 0.08, 0.56, x - 0.135, 0.63);
    });
    pen.box(b, x - 0.105, 0.52, 0.21, 0.052, 0.024);
    for (const side of [-1, 1]) pen.arc(c.pale, 0.009, x + side * 0.05, 0.538, 0.018, 0.1 * Math.PI, 0.9 * Math.PI);
  }
  // The table
  const cloth = c.pale;
  for (const u of [0.2, 1.8]) pen.box(c.toned(c.gold, 0.42), u - 0.03, 0.9, 0.06, 0.1, 0.01);
  pen.form(cloth, (g) => {
    g.moveTo(0.1, 0.885);
    g.lineTo(1.9, 0.885);
    g.lineTo(1.93, 0.975);
    for (let k = 0; k < 14; k++) {
      const [u, v] = [1.93 - (k * 1.86) / 14, 1.93 - ((k + 1) * 1.86) / 14];
      g.quadraticCurveTo((u + v) / 2, 1.02, v, 0.975);
    }
    g.closePath();
  });
  for (let k = 0; k < 14; k++) pen.disc(a, 1.93 - ((k + 0.5) * 1.86) / 14, 0.955, 0.014);
  // Eggs and toast
  pen.ball(light(pen.look, a, 0.2), x, 0.885, 0.17, 0.022);
  for (const u of [-0.07, 0.07]) {
    pen.ball(c.pale, x + u, 0.87, 0.07, 0.018, 0, 0.009);
    pen.form(c.gold, (g) => g.ellipse(x + u, 0.868, 0.03, 0.028, 0, Math.PI, TAU), 0.009);
  }
  cup(pen, c, a, 0.62, 0.83, 0.13);
  puff(kit, 0.63, 0.71, 0.035);
  if (roll[1] < 0.5) {
    for (let k = 0; k < 4; k++) toast(pen, c, 0.27 + k * 0.055, 0.8, 0.15, 0.06);
    pen.line(c.ink, 0.022, [0.2, 0.875], [0.52, 0.875]);
  } else {
    // Pancakes
    pen.ball(c.toned(b, 0.8), 0.35, 0.88, 0.17, 0.02);
    for (let k = 0; k < 5; k++) pen.ball(c.toned(c.gold, k % 2 ? 0.56 : 0.7), 0.35 + (k % 2) * 0.01, 0.86 - k * 0.032, 0.13, 0.021);
    pen.poly(c.pale, [[0.32, 0.69], [0.39, 0.69], [0.39, 0.725], [0.32, 0.725]]);
    pen.curve(c.toned(c.red, 0.5), 0.022, [[0.24, 0.735], [0.26, 0.76], [0.255, 0.8]]);
  }
  if (roll[2] < 0.5) {
    pen.poly(c.toned(c.blue, 0.9), [[1.5, 0.68], [1.64, 0.68], [1.62, 0.885], [1.52, 0.885]]);
    pen.facet(c.toned(c.gold, 0.74), [1.512, 0.73], [1.628, 0.73], [1.614, 0.875], [1.526, 0.875]);
    pen.line(c.red, 0.016, [1.58, 0.84], [1.64, 0.6]);
  } else {
    // Boiled egg with its hat on
    pen.poly(a, [[1.5, 0.78], [1.64, 0.78], [1.61, 0.84], [1.63, 0.885], [1.51, 0.885], [1.53, 0.84]]);
    egg(pen, c.pale, 1.57, 0.755, 0.13);
    pen.form(c.red, (g) => {
      g.moveTo(1.5, 0.75);
      g.quadraticCurveTo(1.52, 0.65, 1.57, 0.62);
      g.quadraticCurveTo(1.62, 0.65, 1.64, 0.75);
      g.closePath();
    });
    pen.ball(c.pale, 1.57, 0.62, 0.022);
  }
  pen.box(roll[1] < 0.5 ? c.red : c.violet, 1.69, 0.76, 0.12, 0.125, 0.025);
  pen.box(c.pale, 1.71, 0.8, 0.08, 0.05, 0.01, 0);
  pen.box(b, 1.68, 0.725, 0.14, 0.045, 0.014);
  // Overhead track
  const [lx, ly, r] = [0.5, 0.3, 0.15];
  for (const u of [0.24, 0.98, 1.5]) hanger(pen, c, u, 0.42);
  track(kit, [-0.01, ROLL], [0.24, 0.455], [lx, ly + r], [lx + r * 0.72, ly + r * 0.7], [lx + r, ly], [lx + r * 0.7, ly - r * 0.7], [lx, ly - r], [lx - r * 0.7, ly - r * 0.7], [lx - r, ly], [lx - r * 0.72, ly + r * 0.7], [lx, ly + r + 0.004], [0.7, 0.42], [0.98, 0.38], [1.5, 0.4], [2.01, ROLL]);
  rolling(kit, lx + r * 0.5, ly - r * 0.36, -1.2);
  rolling(kit, 1.5, 0.335, 0.05);
}

/** At the end of a row the ball winds down to the next one. `drop` is the height of a row. */
function drawSpiral(kit: Kit, drop: number) {
  const { pen, c, a } = kit;
  const [x, r, laps] = [0.235, 0.155, 5];
  const step = drop / laps;
  const strand = (from: Dot, to: Dot, sag: number, color: string) => {
    const way: Dot[] = [from, [mix(from[0], to[0], 0.2), mix(from[1], to[1], 0.2) + sag * 0.7], [x, (from[1] + to[1]) / 2 + sag], [mix(from[0], to[0], 0.8), mix(from[1], to[1], 0.8) + sag * 0.7], to];
    pen.curve(c.ink, 0.074, way);
    pen.curve(color, 0.05, way);
  };
  for (let k = 0; k < laps; k++) strand([x + r, ROLL + (k + 0.5) * step], [k === laps - 1 ? -0.01 : x - r, ROLL + (k + 1) * step], -0.02, c.toned(c.gold, 0.44));
  pen.box(a, x - 0.026, ROLL - 0.2, 0.052, drop + 0.3, 0.02);
  pen.ball(c.gold, x, ROLL - 0.22, 0.045);
  for (let k = 0; k < laps; k++) {
    strand([k ? x - r : -0.01, ROLL + k * step], [x + r, ROLL + (k + 0.5) * step], 0.03, c.toned(c.gold, 0.72));
    if (k % 2 === 0) rolling(kit, x + (k - 2) * 0.03, ROLL + (k + 0.25) * step - 0.035, 0.35);
  }
}

// scheme-mode: background colour tints the kitchen wall, the ball and the cord take the reddest palette colour, the machine parts share the others
export const breakfastMachineChain: PatternGenerator = {
  name: 'breakfast-machine-chain',
  displayName: 'Breakfast Machine Chain',
  description:
    'A mad kitchen machine in one long chain: a red ball sets off every step and a red cord frees the next ball, past a startled hen, a kicking boot, a burning thread, flying toast, a leaping cat and juice in pipes, until breakfast is served.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const machineSize = getParam(options, paramDefs, 'machineSize');
    const steps = getParam(options, paramDefs, 'steps');
    const mess = getParam(options, paramDefs, 'mess');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, night, single, warm } = look;
    const tones = tonesOf(look);
    const { toned, red, gold, green, blue, violet, grey } = tones;
    const place = forkPlaces(rand);
    const [shiftX, shiftY, firstBall, firstCord, wallRoll] = rolls(place(0), 5);
    const visible = pictureTest({ width, height }, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.005);

    // ── Kitchen wall
    const wallHue = single ? brights[0] : [blue, green, violet][Math.floor(wallRoll * 3)];
    const wall = (level: number) => toned(lerpColor(wallHue, bg, 0.3), level);
    const [plain, joint, flower] = night ? [wall(0.2), wall(0.13), wall(0.25)] : [wall(0.88), wall(0.8), wall(0.81)];
    ctx.fillStyle = plain;
    ctx.fillRect(-halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const TILE = 0.088;
    ctx.strokeStyle = joint;
    ctx.lineWidth = Math.max(0.004, 0.7 / unit);
    ctx.beginPath();
    for (let i = Math.floor(-halfX / TILE - shiftY); (i + shiftY) * TILE < halfX; i++) {
      ctx.moveTo((i + shiftY) * TILE, -halfY);
      ctx.lineTo((i + shiftY) * TILE, halfY);
    }
    for (let j = Math.floor(-halfY / TILE - shiftX); (j + shiftX) * TILE < halfY; j++) {
      ctx.moveTo(-halfX, (j + shiftX) * TILE);
      ctx.lineTo(halfX, (j + shiftX) * TILE);
    }
    ctx.stroke();
    ctx.fillStyle = flower;
    ctx.beginPath();
    for (let j = Math.floor(-halfY / TILE - shiftX) - 1; (j + shiftX) * TILE < halfY; j++) {
      for (let i = Math.floor(-halfX / TILE - shiftY) - 1; (i + shiftY) * TILE < halfX; i++) {
        if (mod(i + j * 2, 5)) continue;
        const [x, y] = [(i + shiftY + 0.5) * TILE, (j + shiftX + 0.5) * TILE];
        for (let k = 0; k < 4; k++) {
          const [u, v] = [x + Math.cos(k * 1.571 + 0.785) * TILE * 0.2, y + Math.sin(k * 1.571 + 0.785) * TILE * 0.2];
          ctx.moveTo(u + TILE * 0.13, v);
          ctx.arc(u, v, TILE * 0.13, 0, TAU);
        }
      }
    }
    ctx.fill();

    const SLOT = 0.43 * machineSize;
    const DROP = 1.15;
    const TURN = 0.47;
    const SLOTS = 4;
    const [BLOCK, ROW] = [(SLOTS + TURN) * SLOT, DROP * SLOT];
    const colours = single ? [toned(red, 0.34), toned(red, 0.72), toned(red, 0.54)] : [green, blue, violet, toned(gold, 0.62), toned(green, 0.7), toned(blue, 0.68)];
    const mark = night ? toned(grey, 0.82) : toned(grey, 0.3);
    const chain = single ? toned(red, night ? 0.94 : 0.14) : night ? toned(red, 0.54) : red;
    const skins = warm ? look.skins : [toned(gold, 0.86), toned(gold, 0.66)];
    const kitAt = (stage: Pen, at: number, roll: number[]): Kit => ({ pen: stage, c: tones, a: colours[mod(at, colours.length)], b: colours[mod(at + 1 + Math.floor(roll[2] * (colours.length - 2)), colours.length)], chain, mark, roll });

    interface Pair {
      i: number;
      j: number;
      p: number;
      /** Left and top edge */
      x: number;
      y: number;
      roll: number[];
    }
    const pairs: Pair[] = [];
    const turns: Pair[] = [];
    for (let j = Math.floor(-halfY / ROW) - 3; (j - 1) * ROW < halfY; j++) {
      for (let i = Math.floor(-halfX / BLOCK) - 2; (i - 1) * BLOCK < halfX; i++) {
        const [left, y] = [(i + shiftX) * BLOCK, (j + shiftY) * ROW];
        for (let p = 0; p < SLOTS / 2; p++) {
          const x = left + p * 2 * SLOT;
          if (visible(x + SLOT, y + ROW / 2, SLOT * 1.25)) pairs.push({ i, j, p, x, y, roll: rolls(place(1, i, j, p), 5) });
        }
        const end = left + (mod(j, 2) ? 0 : SLOTS * SLOT);
        if (visible(end + (mod(j, 2) ? -0.5 : 0.5) * TURN * SLOT, y + ROW, SLOT)) turns.push({ i, j, p: 0, x: end, y, roll: rolls(place(2, i, j), 5) });
      }
    }

    // ── What went wrong before: splashes on the wall
    for (const { i, j, p, x, y } of pairs) {
      for (let k = 0; k < 6; k++) {
        const [chance, u, v, size, tint] = rolls(place(3, i, j, p, k), 5);
        if (chance > mess * 0.8) continue;
        const color = night ? toned(pick([red, gold, violet], tint), 0.42) : toned(pick([red, gold, violet], tint), 0.74);
        pen.at(x + u * SLOT * 2, y + (0.16 + v * 0.66) * SLOT, SLOT * (0.1 + size * 0.12), (splash) => {
          splash.blob(color, Array.from({ length: 14 }, (_, n): Dot => {
            const r = n % 2 ? 0.24 : 0.36 + 0.3 * mod(Math.sin(n * 7.3 + tint * 40), 1);
            return [Math.cos(n * 0.4488) * r, Math.sin(n * 0.4488) * r];
          }), 0);
          splash.line(color, 0.09, [0.05, 0.1], [0.05, 0.5 + size * 0.5]);
          for (const [a, b] of [[-0.6, -0.35], [0.62, -0.2], [0.45, 0.52]]) splash.disc(color, a, b, 0.07);
        });
      }
    }

    for (const { i, j, x, y, roll } of turns) pen.at(x, y, SLOT, (stage) => drawSpiral(kitAt(stage, i + j, roll), DROP), 0, mod(j, 2) === 1, 0.011);

    // ── Shelves
    for (const { i, j, p, x, y, roll } of pairs) {
      for (const k of [0, 1]) {
        pen.at(x + k * SLOT, y, SLOT, (shelf) => {
          shelf.flat(withAlpha(ink, night ? 0.35 : 0.16), 0.02, 1.03, 0.98, 0.05);
          const wood = [toned(gold, 0.5), toned(gold, 0.6), toned(gold, 0.4)][mod(i + j + p * 2 + k, 3)];
          for (const u of [0.1, 0.9]) shelf.poly(toned(grey, 0.5), [[u - 0.014, 1.03], [u + 0.014, 1.03], [u + 0.014, 1.1], [u - 0.014, 1.1]]);
          shelf.box(wood, 0.005, 1, 0.99, 0.042, 0.008);
          shelf.line(toned(gold, 0.3), 0.007, [0.12 + roll[3] * 0.2, 1.022], [0.5 + roll[4] * 0.3, 1.022]);
        }, 0, false, 0.011);
      }
    }

    // ── The chain
    for (const { i, j, p, x, y, roll } of pairs) {
      const back = mod(j, 2) === 1;
      const q = i * 2 + p;
      const at = q * 2 + j * 3 + Math.floor(firstBall * 6);
      const [from, side] = back ? [x + SLOT * 2, -1] : [x, 1];
      if (roll[0] > mix(0.35, 1, steps)) {
        pen.at(from, y, SLOT, (stage) => drawBreakfast(kitAt(stage, at, roll), pick(skins, roll[3]), pick(look.hairs, roll[4])), 0, back, 0.011);
      } else {
        const lap = Math.floor(j / 3);
        const ball = mod(Math.floor(firstBall * 9) + q + j * 3 + lap, BALL_STEPS.length);
        const pull = mod(Math.floor(firstCord * 9) + q * 2 + j * 3 + lap * 2, CORD_STEPS.length);
        pen.at(from, y, SLOT, (stage) => BALL_STEPS[ball](kitAt(stage, at, roll)), 0, back, 0.011);
        pen.at(from + side * SLOT, y, SLOT, (stage) => CORD_STEPS[pull](kitAt(stage, at + 2, roll)), 0, back, 0.011);
      }
    }

    // ── Crumbs, shells, spoons and jam on the shelves
    for (const { i, j, p, x, y } of pairs) {
      for (let k = 0; k < 9; k++) {
        const [chance, u, kind, tint, turn] = rolls(place(4, i, j, p, k), 5);
        if (chance > mess) continue;
        pen.at(x + (0.06 + u * 1.88) * SLOT, y + SLOT, SLOT, (thing) => {
          if (kind < 0.3) {
            for (let n = 0; n < 6; n++) thing.disc(toned(gold, n % 2 ? 0.4 : 0.7), (mod(tint * 7 + n * 0.37, 1) - 0.5) * 0.16, -0.008 - (n % 3) * 0.006, 0.008, 0.006);
          } else if (kind < 0.55) {
            const jam = toned(pick([red, violet, gold], tint), 0.6);
            thing.form(jam, (c) => {
              c.moveTo(-0.09, -0.004);
              c.quadraticCurveTo(0, -0.022, 0.1, -0.004);
              c.lineTo(0.08, 0.05);
              c.quadraticCurveTo(0.065, 0.075, 0.05, 0.05);
              c.quadraticCurveTo(0.035, 0.03, 0.02, 0.06);
              c.lineTo(0.02, 0.09 + turn * 0.06);
              c.quadraticCurveTo(0, 0.12 + turn * 0.06, -0.02, 0.09 + turn * 0.06);
              c.lineTo(-0.02, 0.05);
              c.quadraticCurveTo(-0.05, 0.03, -0.09, -0.004);
            }, 0.008);
          } else if (kind < 0.78) {
            for (const [ox, t] of [[-0.03, -0.5], [0.05, 0.7]]) {
              thing.at(ox, -0.03, 0.08, (shell) => shell.poly(pale, [[-0.4, 0], [-0.24, -0.14], [-0.1, 0.02], [0.06, -0.14], [0.2, 0], [0.4, -0.1], [0.3, 0.3], [0, 0.42], [-0.3, 0.3]]), t, false, 0.1);
            }
          } else {
            thing.at(0, -0.014, 1, (spoon) => {
              spoon.line(ink, 0.024, [-0.02, 0], [0.12, -0.004]);
              spoon.line(grey, 0.011, [-0.02, 0], [0.12, -0.004]);
              spoon.ball(grey, -0.045, 0, 0.034, 0.015, 0, 0.012);
            });
          }
        }, 0, turn < 0.5, 0.008);
      }
    }
    ctx.restore();
  },
};
