import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'otterSize', label: 'Otter Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'togetherness', label: 'Togetherness (drifting to big rafts)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'waves', label: 'Waves', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (x: number, y: number, r: number, angle: number): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.25);
  const single = strong.every((color) => color === ink || color === pale);
  return {
    bg,
    ink,
    pale,
    brights: single ? [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
  };
}
const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp01(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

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
      ctx.lineWidth = Math.max(rim, 1.1 / pixel);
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
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), 0);
  }
  /** Many small discs of one colour */
  dots(color: string, r: number, spots: readonly Dot[]) {
    this.form(
      color,
      (ctx) => {
        for (const [x, y] of spots) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      },
      0,
    );
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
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
      trace(Math.max(rim, 1.1 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  /** Many short lines of one colour */
  lines(color: string, width: number, list: readonly (readonly [Dot, Dot])[]) {
    this.stroke(color, width, (ctx) => {
      for (const [from, to] of list) {
        ctx.moveTo(...from);
        ctx.lineTo(...to);
      }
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
}

// ── One otter from above, on its back. One unit long, the belly at (0, 0), the head towards -y. ─────────

const ACTS = ['paws', 'crack', 'pup', 'kelp', 'hide', 'cheeks', 'hello', 'urchin', 'yawn', 'toes', 'treat', 'crab', 'star'] as const;
type Act = (typeof ACTS)[number];
/** What an otter can do while both paws are held by its neighbours */
const HELD_ACTS: readonly Act[] = ['paws', 'kelp', 'pup', 'crab', 'star', 'yawn'];
/** What it can do with one free paw */
const HALF_ACTS: readonly Act[] = ['hello', 'urchin', 'treat', 'cheeks', 'kelp', 'pup'];

interface Coat {
  fur: string;
  face: string;
  belly: string;
  paw: string;
  kelp: string;
  /** Colours for shells, toys and other finds */
  toys: readonly string[];
  /** Eyes: 0 open, 1 asleep, 2 smiling */
  eyes: number;
  /** Which treat, and other small choices */
  extra: number;
  sway: number;
}

const HEAD_Y = -0.355;
const SHOULDER: Dot = [0.088, -0.19];
const TORSO: readonly Dot[] = [[-0.07, -0.28], [-0.118, -0.18], [-0.145, 0], [-0.122, 0.16], [-0.06, 0.28], [0, 0.31], [0.06, 0.28], [0.122, 0.16], [0.145, 0], [0.118, -0.18], [0.07, -0.28], [0, -0.3]];

function drawFoot(pen: Pen, color: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (foot) => {
    foot.blob(color, [[-0.026, -0.02], [-0.042, 0.05], [-0.062, 0.122], [-0.028, 0.146], [0.012, 0.152], [0.052, 0.138], [0.046, 0.05], [0.026, -0.02]]);
    if (foot.pixel > 90) foot.lines(deep(foot.look, color, 0.5), 0.008, [[[-0.02, 0.05], [-0.032, 0.115]], [[0.002, 0.05], [0.0, 0.122]], [[0.022, 0.05], [0.03, 0.115]]]);
  }, turn);
}

/** The part that lies in the water */
function drawBody(pen: Pen, { fur, belly, paw, sway }: Coat, act: Act) {
  pen.limb(fur, [[0, 0.22], [sway * 0.05, 0.36], [sway * 0.13, 0.5]], [0.052, 0.04, 0.02]);
  if (act !== 'toes') for (const side of [-1, 1]) drawFoot(pen, paw, side * 0.085, 0.25, side * -(0.42 + sway * side * 0.12));
  pen.blob(fur, TORSO);
  pen.blob(belly, [[0, -0.25], [-0.07, -0.18], [-0.088, 0], [-0.064, 0.15], [0, 0.21], [0.064, 0.15], [0.088, 0], [0.07, -0.18]], 0);
  if (pen.pixel > 80) {
    const tuft = deep(pen.look, belly, 0.3);
    for (const [x, y] of [[-0.03, 0.05], [0.035, 0.09], [0, 0.15], [-0.045, 0.13], [0.05, -0.02]]) pen.line(tuft, 0.007, [x - 0.012, y - 0.012], [x, y + 0.008], [x + 0.012, y - 0.012]);
  }
}

function drawHead(pen: Pen, { fur, face, paw, eyes, toys, extra }: Coat, act: Act) {
  const { look, pixel } = pen;
  pen.at(0, HEAD_Y, 1, (head) => {
    for (const side of [-1, 1]) head.ball(fur, side * 0.1, -0.06, 0.027, 0.025);
    head.blob(face, [[0, -0.108], [0.07, -0.092], [0.114, -0.03], [0.122, 0.035], [0.08, 0.088], [0, 0.104], [-0.08, 0.088], [-0.122, 0.035], [-0.114, -0.03], [-0.07, -0.092]]);
    head.blob(lerpColor(face, fur, 0.35), [[0, -0.1], [0.064, -0.084], [0.09, -0.045], [0.04, -0.04], [0, -0.022], [-0.04, -0.04], [-0.09, -0.045], [-0.064, -0.084]], 0);
    const white = light(look, face, 0.6);
    if (act === 'yawn') head.ball(near(look, 5, 0.4), 0, 0.066, 0.026, 0.026, 0, 0.012);
    for (const side of [-1, 1]) head.disc(white, side * 0.032, 0.036, 0.038, 0.031);
    head.blob(look.ink, [[-0.034, 0.002], [0, -0.01], [0.034, 0.002], [0.013, 0.03], [-0.013, 0.03]], 0);
    if (pixel > 60) head.disc(light(look, look.ink, 0.45), -0.012, 0.003, 0.009, 0.004);
    if (pixel > 75) {
      for (const side of [-1, 1]) head.lines(deep(look, face, 0.45), 0.0055, [0, 1, 2].map((i): [Dot, Dot] => [[side * 0.052, 0.03 + i * 0.011], [side * 0.15, 0.012 + i * 0.028]]));
    }
    for (const side of [-1, 1]) {
      const [x, y] = [side * 0.057, -0.018];
      if (act === 'yawn' || eyes === 1) head.arc(look.ink, 0.0115, x, y - 0.006, 0.017, 0.12 * Math.PI, 0.88 * Math.PI);
      else if (eyes === 2) head.arc(look.ink, 0.0115, x, y + 0.008, 0.017, 1.1 * Math.PI, 1.9 * Math.PI);
      else {
        head.disc(look.ink, x, y, 0.016, 0.018);
        if (pixel > 60) head.disc(look.pale, x - 0.004, y - 0.006, 0.005);
      }
    }
    if (act !== 'yawn') head.curve(look.ink, 0.009, [[-0.03, 0.058], [-0.013, 0.067], [0, 0.05], [0.013, 0.067], [0.03, 0.058]]);
    if (act === 'star') drawStar(head, pick(toys, extra), 0.02, -0.095, 0.066, extra * 3);
    if (act === 'hide') {
      for (const side of [-1, 1]) {
        head.limb(fur, [[side * 0.088, 0.16], [side * 0.13, 0.06], [side * 0.055, -0.01]], [0.036, 0.032, 0.03]);
        head.ball(paw, side * 0.05, -0.016, 0.036, 0.031);
      }
    }
  });
}

function drawStar(pen: Pen, color: string, x: number, y: number, r: number, turn: number) {
  const points = Array.from({ length: 10 }, (_, i) => polar(x, y, i % 2 ? r * 0.46 : r, turn + (i / 10) * TAU));
  pen.blob(color, points);
  if (pen.pixel > 60) pen.dots(light(pen.look, color, 0.55), r * 0.075, points.filter((_, i) => i % 2 === 0).flatMap((p): Dot[] => [between([x, y], p, 0.35), between([x, y], p, 0.62)]));
}

/** A fan shell with its hinge at (0, 0) */
function drawShell(pen: Pen, color: string, x: number, y: number, r: number, turn: number) {
  pen.at(x, y, r, (shell) => {
    shell.form(color, (c) => {
      c.moveTo(-0.3, 0.12);
      for (let i = 0; i <= 5; i++) {
        const [a, b] = [Math.PI * (1.02 - i * 0.2067 + 0.2067), Math.PI * (1.02 - i * 0.2067)];
        if (i === 0) c.lineTo(Math.cos(b), -Math.sin(b) * 1.05);
        else c.quadraticCurveTo(Math.cos((a + b) / 2) * 1.16, -Math.sin((a + b) / 2) * 1.2, Math.cos(b), -Math.sin(b) * 1.05);
      }
      c.lineTo(0.3, 0.12);
      c.closePath();
    }, 0.02 / r);
    if (shell.pixel > 12) shell.lines(deep(pen.look, color, 0.42), 0.07, [-0.72, -0.26, 0.26, 0.72].map((dx): [Dot, Dot] => [[dx * 0.24, 0], [dx, -0.72 + Math.abs(dx) * 0.35]]));
  }, turn);
}

function drawUrchin(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.lines(deep(pen.look, color, 0.45), r * 0.13, Array.from({ length: 16 }, (_, i): [Dot, Dot] => [polar(x, y, r * 0.5, i * 0.3927), polar(x, y, r * (i % 2 ? 1.12 : 0.92), i * 0.3927)]));
  pen.disc(color, x, y, r * 0.66);
  pen.dots(light(pen.look, color, 0.5), r * 0.075, [0, 1, 2, 3, 4].map((i) => polar(x, y, r * 0.34, i * 1.257)));
}

function drawCrab(pen: Pen, color: string, x: number, y: number, r: number) {
  const { look } = pen;
  pen.at(x, y, r, (crab) => {
    for (const side of [-1, 1]) {
      for (const k of [0, 1, 2]) crab.line(deep(look, color, 0.3), 0.13, [side * 0.6, 0.1 + k * 0.15], [side * (1.05 + k * 0.03), k * 0.32], [side * 1.15, 0.28 + k * 0.32]);
      crab.limb(color, [[side * 0.6, -0.1], [side * 0.98, -0.4], [side * 0.72, -0.8]], [0.1, 0.1, 0.1], 0.1);
      crab.ball(color, side * 0.66, -0.92, 0.25, 0.2, side * 0.5, 0.1);
      crab.facet(deep(look, color, 0.72), [side * 0.68, -0.88], [side * 0.42, -1.14], [side * 0.62, -1.18]);
    }
    crab.ball(color, 0, 0.08, 0.76, 0.52, 0, 0.1);
    for (const side of [-1, 1]) {
      crab.disc(look.pale, side * 0.24, -0.36, 0.16);
      crab.disc(look.ink, side * 0.24, -0.33, 0.08);
    }
    crab.arc(look.ink, 0.07, 0, 0.1, 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
  });
}

/** Finds that never came out of the sea */
function drawTreat(pen: Pen, { toys, extra }: Coat, x: number, y: number) {
  const { look } = pen;
  const [a, b] = [pick(toys, (extra * 7) % 1), pick(toys, (extra * 7 + 0.4) % 1)];
  pen.at(x, y, 1, (toy) => {
    if (extra < 0.3) {
      // A small guitar
      toy.at(0, 0, 1, (guitar) => {
        guitar.limb(deep(look, a, 0.55), [[0.05, 0], [0.24, 0]], [0.014, 0.014], 0.014);
        guitar.box(deep(look, a, 0.55), 0.225, -0.024, 0.05, 0.048, 0.01, 0.014);
        guitar.blob(a, [[-0.13, -0.01], [-0.1, -0.075], [-0.04, -0.065], [0.02, -0.05], [0.07, -0.05], [0.085, 0], [0.07, 0.05], [0.02, 0.05], [-0.04, 0.065], [-0.1, 0.075]]);
        guitar.disc(look.ink, 0.0, 0, 0.026);
        guitar.lines(look.pale, 0.005, [-0.009, 0, 0.009].map((dy): [Dot, Dot] => [[-0.09, dy], [0.25, dy]]));
      }, -0.5);
    } else if (extra < 0.6) {
      // Two scoops in a cone
      const cone = near(look, 35, 0.6);
      toy.poly(cone, [[-0.05, 0], [0.05, 0], [0, 0.13]]);
      toy.lines(deep(look, cone, 0.4), 0.007, [[[-0.03, 0.01], [0.015, 0.09]], [[0.03, 0.01], [-0.015, 0.09]], [[0, 0.01], [0.028, 0.055]], [[0, 0.01], [-0.028, 0.055]]]);
      toy.ball(a, 0, -0.035, 0.06, 0.052);
      toy.ball(b, 0.004, -0.105, 0.05, 0.045);
      toy.ball(near(look, 5, 0.45), 0.01, -0.16, 0.02, 0.02, 0, 0.014);
    } else if (extra < 0.82) {
      // An alarm clock
      for (const side of [-1, 1]) {
        toy.ball(a, side * 0.05, -0.075, 0.032, 0.026, side * 0.6);
        toy.line(look.ink, 0.016, [side * 0.045, 0.06], [side * 0.065, 0.09]);
      }
      toy.ball(a, 0, 0, 0.082);
      toy.disc(look.pale, 0, 0, 0.06);
      toy.line(look.ink, 0.013, [0, -0.04], [0, 0], [0.03, 0.016]);
    } else {
      // A cup of tea on a saucer
      toy.ball(b, 0, 0, 0.1, 0.1);
      toy.ball(light(look, b, 0.6), 0, 0, 0.068, 0.068, 0, 0.012);
      toy.arc(light(look, b, 0.6), 0.022, 0.075, 0, 0.026, -1.4, 1.4);
      toy.disc(near(look, 25, 0.35), 0, 0, 0.052);
      toy.curve(look.pale, 0.012, [[-0.02, -0.02], [0.012, -0.045], [-0.012, -0.08], [0.016, -0.115]]);
    }
  });
}

/** Arms, things on the belly and the head: all that stays above the water */
function drawTop(pen: Pen, coat: Coat, act: Act, hands: readonly [Dot | undefined, Dot | undefined]) {
  const { look } = pen;
  const { fur, paw, kelp, toys, extra } = coat;
  // Shoulders stay above the water, so the arms never look cut off
  pen.disc(fur, 0, -0.2, 0.108, 0.088);
  pen.disc(coat.belly, 0, -0.165, 0.066, 0.062);
  const arm = (side: number, elbow: Dot, hand: Dot) => {
    pen.limb(fur, [[side * SHOULDER[0], SHOULDER[1]], elbow, hand], [0.042, 0.034, 0.028]);
    pen.ball(paw, hand[0], hand[1], 0.034, 0.032);
  };
  if (act === 'kelp') {
    for (const [k, y] of [-0.13, -0.01, 0.12].entries()) {
      const tilt = (k % 2 ? -1 : 1) * 0.035;
      const half = 0.15 - Math.abs(y) * 0.12;
      for (const side of [-1, 1]) {
        const root: Dot = [side * half, y - side * tilt];
        pen.limb(deep(look, kelp, 0.2), [root, [side * (half + 0.07), root[1] + 0.05], [side * (half + 0.1), root[1] + 0.13]], [0.008, 0.026, 0.004], 0.016);
      }
      pen.limb(kelp, [[-half, y + tilt], [0, y + 0.035], [half, y - tilt]], [0.02, 0.036, 0.02], 0.018);
      pen.curve(light(look, kelp, 0.35), 0.008, [[-half * 0.8, y + tilt * 0.8 + 0.008], [0, y + 0.035], [half * 0.8, y - tilt * 0.8 + 0.008]]);
      pen.ball(light(look, kelp, 0.3), (k - 1) * 0.06, y + 0.05, 0.022, 0.02, 0, 0.014);
    }
  }
  if (act === 'pup') {
    const baby: Coat = { ...coat, fur: light(look, fur, 0.4), face: light(look, coat.face, 0.45), belly: light(look, coat.belly, 0.4), eyes: extra < 0.5 ? 1 : 0, sway: -coat.sway };
    pen.at(0.005, 0.07, 0.56, (pup) => {
      drawBody(pup, baby, 'paws');
      drawTop(pup, baby, 'paws', [undefined, undefined]);
    }, (extra - 0.5) * 0.7, false, 0.036);
  }
  if (act === 'crab') drawCrab(pen, near(look, 5, 0.48), 0.01, -0.02, 0.075);
  if (act === 'toes') for (const side of [-1, 1]) drawFoot(pen, paw, side * 0.07, 0.11, Math.PI + side * 0.3);
  const target = (side: number): readonly [Dot, Dot] => {
    const s = side;
    switch (act) {
      case 'crack':
        return s < 0 ? [[-0.17, -0.1], [-0.06, 0.0]] : [[0.2, -0.13], [0.07, -0.13]];
      case 'pup':
        return [[s * 0.18, -0.06], [s * 0.1, 0.05]];
      case 'cheeks':
        return [[s * 0.18, -0.2], [s * 0.105, -0.31]];
      case 'hello':
        return s > 0 ? [[0.19, -0.26], [0.23, -0.42]] : [[-0.16, -0.1], [-0.05, -0.08]];
      case 'urchin':
      case 'treat':
        return [[s * 0.18, -0.1], [s * 0.075, -0.05]];
      case 'yawn':
        return [[s * 0.2, -0.3], [s * 0.15, -0.5]];
      case 'toes':
        return [[s * 0.17, -0.1], [s * 0.1, 0.02]];
      default:
        return [[s * 0.15, -0.1], [s * 0.042, -0.125]];
    }
  };
  if (act === 'hide') drawHead(pen, coat, act);
  if (act === 'urchin') drawUrchin(pen, near(look, 290, 0.4), 0.0, -0.06, 0.085);
  if (act === 'treat') drawTreat(pen, coat, 0, -0.06);
  if (act === 'crack') {
    drawShell(pen, pick(toys, extra), 0, 0.035, 0.085, 0);
    pen.lines(look.pale, 0.012, [-0.9, -0.3, 0.3, 0.9].map((a): [Dot, Dot] => [polar(0.01, -0.05, 0.09, a - Math.PI / 2 - 0.5), polar(0.01, -0.05, 0.135, a - Math.PI / 2 - 0.5)]));
  }
  for (const side of [-1, 1]) {
    const held = hands[side < 0 ? 0 : 1];
    if (act === 'hide' && !held) continue;
    const [elbow, hand] = held ? [[mix(side * SHOULDER[0], held[0], 0.5) + side * 0.012, mix(SHOULDER[1], held[1], 0.5) + 0.03] as Dot, held] : target(side);
    arm(side, elbow, hand);
  }
  if (act === 'crack') pen.blob(toned(look, look.ink, 0.5), [[0.0, -0.13], [0.03, -0.175], [0.085, -0.17], [0.1, -0.13], [0.06, -0.095], [0.015, -0.1]]);
  if (act !== 'hide') drawHead(pen, coat, act);
}

// ── Rafts: who lies where, and whose paws meet ─────────

interface Member {
  x: number;
  y: number;
  turn: number;
}
interface Raft {
  members: Member[];
  /** Pairs of neighbours; the first one gives the paw on its +x side when `forward` is set */
  links: (readonly [number, number])[];
  forward: boolean;
  reach: number;
}

function ring(n: number, inward: boolean): Raft {
  const r = inward ? 0.36 + Math.max(0.15, (n * 0.285) / TAU) : Math.max(0.34, (n * 0.4) / TAU - 0.06);
  return {
    members: Array.from({ length: n }, (_, i) => {
      const a = (i / n) * TAU;
      return { x: Math.cos(a) * r, y: Math.sin(a) * r, turn: a + (inward ? -Math.PI / 2 : Math.PI / 2) };
    }),
    links: Array.from({ length: n }, (_, i) => [i, (i + 1) % n] as const),
    forward: !inward,
    reach: r + 0.44,
  };
}

/** Side by side along a bow that follows the swell */
function chain(n: number, bow: number, spread: number): Raft {
  const members = Array.from({ length: n }, (_, i): Member => {
    const t = i - (n - 1) / 2;
    const a = t * bow;
    return { x: Math.abs(bow) < 0.01 ? t * spread : (Math.sin(a) / bow) * spread, y: Math.abs(bow) < 0.01 ? 0 : ((1 - Math.cos(a)) / bow) * spread + (i % 2 ? 0.05 : -0.05), turn: a + (i % 2 ? 0.07 : -0.05) };
  });
  const middle = members.reduce((sum, { y }) => sum + y, 0) / n;
  for (const member of members) member.y -= middle;
  return { members, links: Array.from({ length: n - 1 }, (_, i) => [i, i + 1] as const), forward: true, reach: Math.max(0.52, Math.hypot(members[0].x, 0.32) + 0.1) };
}

const toWorld = ({ x, y, turn }: Member, [px, py]: Dot): Dot => [x + px * Math.cos(turn) - py * Math.sin(turn), y + px * Math.sin(turn) + py * Math.cos(turn)];
const toLocal = ({ x, y, turn }: Member, [px, py]: Dot): Dot => {
  const [dx, dy] = [px - x, py - y];
  return [dx * Math.cos(turn) + dy * Math.sin(turn), dy * Math.cos(turn) - dx * Math.sin(turn)];
};

// scheme-mode: the sea takes the palette's greenest colour, otters its warmest one, finds and toys the rest
export const seaOtterRafts: PatternGenerator = {
  name: 'sea-otter-rafts',
  displayName: 'Sea Otter Rafts',
  description:
    'Sea otters float on their backs in chains, rings and stars and hold paws so nobody drifts off, crack shells on their bellies, carry pups, yawn and wrap themselves in kelp, while slow green waves lap over them.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const otterSize = getParam(options, paramDefs, 'otterSize');
    const togetherness = getParam(options, paramDefs, 'togetherness');
    const waves = getParam(options, paramDefs, 'waves');

    const look = lookOf(bg, fgColors);
    const unit = Math.min(width, height) / granularity;
    const inPicture = pictureTest(options, { unit });
    const seaHue = look.single ? look.brights[0] : nearestHue(look.brights, 160);
    const water = toned(look, seaHue, look.single ? (look.night ? 0.42 : 0.62) : look.night ? 0.38 : 0.55);
    const under = deep(look, water, 0.3);
    const swell = light(look, water, 0.16);
    const foam = light(look, water, 0.82);
    const kelpColor = toned(look, look.single ? look.brights[1] : lerpColor(seaHue, nearestHue(look.brights, 48), 0.5), look.night ? 0.42 : 0.34);
    const brown = look.single ? look.brights[1] : lerpColor(nearestHue(look.brights, 38), nearestHue(look.brights, 14), 0.4);
    const furs = (look.single ? [0.05, 0.2, 0.0, 0.28] : [0.22, 0.32, 0.15, 0.4]).map((level) => toned(look, brown, level));
    const toys = withoutColor(look.brights, seaHue);

    const strandAt = forkPlaces(rand);
    const swellAt = forkPlaces(rand);
    const heroRand = forkRand(rand);
    const [heroX, heroY, heroTurn] = rolls(heroRand, 3);
    const hero = { x: width / 2 + (heroX - 0.5) * 0.7 * unit, y: height / 2 + (heroY - 0.5) * 0.2 * unit, r: 0.36 * otterSize * unit };
    const tossed = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.006,
      accept: (x, y, r) => Math.hypot(x - hero.x, y - hero.y) > hero.r + r,
      tiers: [
        { radius: 0.32 * otterSize, jitter: 0.1 },
        { radius: 0.2 * otterSize, jitter: 0.1 },
        { radius: 0.145 * otterSize, jitter: 0.06 },
        { radius: 0.045, jitter: 0.35, fill: unit < 230 ? 0.25 : 0.75 },
      ],
    });

    ctx.fillStyle = water;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const sea = new Pen(ctx, look, unit, 0.005);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // ── Kelp that drifts just below the surface
    const strandGap = 0.62;
    for (let k = -Math.ceil((halfY + halfX * 0.3) / strandGap) - 1; k <= Math.ceil((halfY + halfX * 0.3) / strandGap) + 1; k++) {
      const [a, b, start] = rolls(strandAt(k, 7777), 3);
      const at = (s: number): Dot => [s, (k + start * 0.6) * strandGap + s * 0.22 + Math.sin(s * 2.3 + a * TAU) * 0.1 + Math.sin(s * 5.1 + b * TAU) * 0.035];
      const step = 0.075;
      const spots: Dot[] = [];
      const leaf = lerpColor(under, kelpColor, 0.3);
      for (let i = Math.floor(-halfX / step) - 2; i <= halfX / step + 2; i++) {
        const [x, y] = at(i * step);
        spots.push([x, y]);
        if (!inPicture(x, y, 0.2)) continue;
        const [turn, long] = rolls(strandAt(k, i), 2);
        const side = i % 2 ? 1 : -1;
        const heading = 0.35 + side * (0.6 + turn * 0.6);
        const tip = polar(x, y, 0.11 + long * 0.07, heading);
        const bow = polar(x, y, 0.07, heading + side * 0.35);
        sea.limb(leaf, [[x, y], bow, tip], [0.004, 0.017, 0.003], 0);
        sea.disc(leaf, ...polar(x, y, 0.012, heading), 0.012);
      }
      sea.curve(leaf, 0.009, spots);
    }

    // ── Plan every otter first: bodies lie under the waves, heads and paws above them
    interface Plan {
      x: number;
      y: number;
      size: number;
      turn: number;
      mirror: boolean;
      coat: Coat;
      act: Act;
      hands: [Dot | undefined, Dot | undefined];
    }
    const plans: Plan[] = [];
    const finds: ((pen: Pen) => void)[] = [];
    const items = [{ ...hero, rotation: heroTurn * TAU, tier: 0, rand: heroRand }, ...tossed];
    for (const [index, { x: px, y: py, r: pr, rotation, tier, rand: own }] of items.entries()) {
      const [x, y, r] = [(px - width / 2) / unit, (py - height / 2) / unit, pr / unit];
      if (!inPicture(x, y, r * 1.1)) continue;
      const [kind, one, two, shift] = rolls(own, 4);
      if (tier === 3) {
        const color = pick(toys, two);
        const turn = rotation;
        if (kind < 0.3) finds.push((pen) => pen.at(x, y, r * 6, (sprig) => {
          for (const [i, side] of [-1, 1, -1, 1].entries()) sprig.limb(kelpColor, [[-0.1 + i * 0.06, 0], [-0.03 + i * 0.06, side * 0.05], [0.05 + i * 0.06, side * 0.1]], [0.006, 0.022, 0.004], 0.014);
          sprig.curve(deep(look, kelpColor, 0.4), 0.012, [[-0.18, 0.02], [-0.05, -0.01], [0.13, 0.01]]);
          for (const [bx, by] of [[-0.09, 0.02], [0.02, -0.025], [0.13, 0.01]]) sprig.ball(light(look, kelpColor, 0.25), bx, by, 0.024, 0.02, 0, 0.014);
        }, turn));
        else if (kind < 0.5) finds.push((pen) => pen.at(x, y, r * 7, (thing) => drawShell(thing, color, 0, 0.05, 0.1, 0), turn));
        else if (kind < 0.62) finds.push((pen) => pen.at(x, y, r * 7, (thing) => drawUrchin(thing, near(look, 290, 0.4), 0, 0, 0.1)));
        else if (kind < 0.74) finds.push((pen) => pen.at(x, y, r * 7, (thing) => drawStar(thing, color, 0, 0, 0.13, turn)));
        else finds.push((pen) => {
          // Small fish under the surface
          for (const [i, [dx, dy]] of ([[0, 0], [1.5, 0.6], [0.5, 1.5]] as Dot[]).entries()) pen.at(x + dx * r * 0.7, y + dy * r * 0.6, r * (1 - i * 0.12), (fish) => fish.form(under, (c) => {
            c.ellipse(0, 0, 0.62, 0.24, 0, 0, TAU);
            c.moveTo(-0.5, 0);
            c.lineTo(-0.98, -0.28);
            c.lineTo(-0.98, 0.28);
            c.closePath();
          }, 0), (shift - 0.5) * 1.2);
        });
        continue;
      }
      const big = Math.round(mix(3, 6.6, togetherness) + (shift - 0.5) * 1.2);
      let raft: Raft;
      const spread = mix(0.46, 0.37, togetherness);
      const middle = index === 0;
      if (tier === 0) raft = kind < 0.36 ? ring(Math.max(4, big), true) : kind < 0.7 || middle ? ring(Math.max(5, big + 1), false) : chain(Math.max(3, big - 1), one < 0.5 ? 0.22 : -0.22, spread);
      else if (tier === 1) raft = kind < 0.3 + 0.35 * (1 - togetherness) ? chain(1, 0, 0) : kind < 0.85 ? chain(2, one < 0.5 ? 0.3 : -0.3, spread) : chain(3, one < 0.5 ? 0.3 : -0.3, spread);
      else raft = chain(1, 0, 0);
      // Rings may lie at any angle; the others keep their faces more or less upright.
      const lean = tier === 0 && raft.links.length === raft.members.length ? rotation : (rotation / TAU - 0.5) * (tier === 0 ? 0.7 : 2);
      const size = tier === 0 ? r / raft.reach : Math.min(0.335 * otterSize, (r * (raft.members.length > 1 ? 1.1 : 1.04)) / raft.reach);
      const hands = raft.members.map((): [Dot | undefined, Dot | undefined] => [undefined, undefined]);
      for (const [a, b] of raft.links) {
        const slips = own() > 0.45 + togetherness * 0.6;
        if (slips) continue;
        const [first, second] = [raft.members[a], raft.members[b]];
        const [s1, s2] = raft.forward ? [1, -1] : [-1, 1];
        const [p, q] = [toWorld(first, [s1 * SHOULDER[0], SHOULDER[1]]), toWorld(second, [s2 * SHOULDER[0], SHOULDER[1]])];
        const meet = between(p, q, 0.5);
        const gap = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
        const slide: Dot = [((q[0] - p[0]) / gap) * 0.017, ((q[1] - p[1]) / gap) * 0.017];
        hands[a][s1 < 0 ? 0 : 1] = toLocal(first, [meet[0] - slide[0], meet[1] - slide[1]]);
        hands[b][s2 < 0 ? 0 : 1] = toLocal(second, [meet[0] + slide[0], meet[1] + slide[1]]);
      }
      const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
      const startAct = Math.floor(one * ACTS.length);
      raft.members.forEach((member, i) => {
        const [furRoll, faceRoll, actRoll, eyeRoll, extra, sway, kelpRoll] = rolls(own, 7);
        const held = hands[i].filter(Boolean).length;
        const free = ACTS[(startAct + i * 5) % ACTS.length];
        const act = held === 2 ? (actRoll < 0.3 ? 'paws' : pick(HELD_ACTS, faceRoll)) : held === 1 ? pick(HALF_ACTS, actRoll) : free;
        const fur = pick(furs, furRoll);
        const [mx, my] = [member.x * size, member.y * size];
        plans.push({
          x: x + mx * cos - my * sin,
          y: y + mx * sin + my * cos,
          size,
          turn: member.turn + lean,
          mirror: false,
          act,
          hands: hands[i],
          coat: {
            fur,
            face: lerpColor(toned(look, brown, 0.72 + faceRoll * 0.1), look.pale, 0.35),
            belly: light(look, fur, 0.26),
            paw: deep(look, fur, 0.35),
            kelp: kelpRoll < 0.5 ? kelpColor : light(look, kelpColor, 0.2),
            toys,
            eyes: eyeRoll < 0.4 ? 0 : eyeRoll < 0.72 ? 1 : 2,
            extra,
            sway: sway * 2 - 1,
          },
        });
      });
    }

    const eachOtter = (pen: Pen, draw: (pen: Pen, plan: Plan) => void) => {
      for (const plan of plans) if (inPicture(plan.x, plan.y, plan.size * 0.66)) pen.at(plan.x, plan.y, plan.size, (own) => draw(own, plan), plan.turn, plan.mirror, 0.024);
    };
    // Shadow below, and a bright line of still water around every body
    const shade = new Pen(ctx, look, unit, 0, withAlpha(deep(look, water, 0.62), 0.5));
    ctx.save();
    ctx.translate(0.012, 0.022);
    eachOtter(shade, (pen, { coat, act }) => drawBody(pen, coat, act));
    ctx.restore();
    eachOtter(sea, (pen) => {
      pen.curve(swell, 0.13, TORSO, true);
      pen.curve(foam, 0.045, TORSO, true);
    });
    eachOtter(sea, (pen, { coat, act }) => drawBody(pen, coat, act));

    // ── Swells: crescents of water that slide over whatever floats there
    const [stepX, stepY] = [0.62, 0.15];
    const cover = withAlpha(swell, 0.5 + waves * 0.16);
    for (let j = -Math.ceil(halfY / stepY) - 2; j <= Math.ceil(halfY / stepY) + 1; j++) {
      for (let i = -Math.ceil(halfX / stepX) - 2; i <= Math.ceil(halfX / stepX) + 1; i++) {
        const [dx, dy, wide, tall, there, lop] = rolls(swellAt(i, j), 6);
        if (there > 0.42 + waves * 0.5) continue;
        const half = (0.2 + wide * 0.17) * (0.8 + waves * 0.3);
        const rise = (0.035 + tall * 0.035) * (0.45 + waves * 0.95);
        const [x, y] = [(i + (j % 2 ? 0.5 : 0) + (dx - 0.5) * 0.6) * stepX, (j + (dy - 0.5) * 0.7) * stepY + Math.sin(i * 0.9) * 0.03];
        if (!inPicture(x, y, half * 1.1)) continue;
        const top = x + (lop - 0.5) * half * 0.7;
        // The upper edge of the crescent, `sink` below the crest
        const crest = (c: Ctx, sink: number, back = false) => {
          const [from, to] = back ? [x + half, x - half] : [x - half, x + half];
          if (!back) c.moveTo(from, y + rise);
          c.bezierCurveTo(mix(top, from, 0.55), y - rise + sink, mix(top, to, 0.55), y - rise + sink, to, y + rise);
        };
        sea.form(cover, (c) => {
          crest(c, 0);
          c.bezierCurveTo(x + half * 0.5, y + rise * 1.9, x - half * 0.5, y + rise * 1.9, x - half, y + rise);
        }, 0);
        sea.form(foam, (c) => {
          crest(c, 0);
          crest(c, 0.012 + waves * 0.009, true);
        }, 0);
        sea.stroke(withAlpha(foam, 0.55), 0.0035, (c) => {
          c.moveTo(mix(top, x - half, 0.6), y + rise * 0.72);
          c.quadraticCurveTo(top, y - rise * 0.35, mix(top, x + half, 0.5), y + rise * 0.6);
        });
      }
    }

    for (const find of finds) find(sea);
    eachOtter(sea, (pen, { coat, act, hands }) => drawTop(pen, coat, act, hands));
    ctx.restore();
  },
};
