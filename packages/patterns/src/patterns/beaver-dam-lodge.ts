import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lodgeSize', label: 'Lodge Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'building', label: 'Building Work', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'wildlife', label: 'Wildlife', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 1 }),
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
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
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

interface Paint {
  sky: string;
  haze: string[];
  water: string;
  deepWater: string;
  foam: string;
  soil: string;
  mud: string;
  woods: string[];
  cut: string;
  leaf: string;
  grass: string;
  furs: string[];
  walls: string[];
  stone: string;
  cloths: string[];
  gold: string;
  red: string;
}

// ── Beavers. Feet at (0, 0), one unit tall, looking right. ─────────

interface Kit {
  fur: string;
  hat: 'none' | 'helmet' | 'cook' | 'night' | 'band';
  cloth: string;
  trim: string;
  paint: Paint;
}

const PADDLE: readonly Dot[] = [[0, -0.045], [-0.12, -0.085], [-0.3, -0.125], [-0.43, -0.08], [-0.46, 0], [-0.43, 0.08], [-0.3, 0.125], [-0.12, 0.085], [0, 0.045]];

function drawPaddle(pen: Pen, kit: Kit, x: number, y: number, turn: number) {
  const color = deep(pen.look, kit.fur, 0.55);
  pen.at(x, y, 1, (tail) => {
    tail.blob(color, PADDLE);
    if (tail.pixel > 45) tail.clip((c) => traceSmooth(c, PADDLE), () => {
      const mark = light(tail.look, color, 0.28);
      tail.lines(mark, 0.012, Array.from({ length: 7 }, (_, i): [Dot, Dot] => [[-0.5 + i * 0.075, -0.14], [-0.38 + i * 0.075, 0.14]]));
      tail.lines(mark, 0.012, Array.from({ length: 7 }, (_, i): [Dot, Dot] => [[-0.5 + i * 0.075, 0.14], [-0.38 + i * 0.075, -0.14]]));
    });
  }, turn);
}

function drawBeaverHead(pen: Pen, kit: Kit, x: number, y: number, turn = 0, asleep = false) {
  const { look, pixel } = pen;
  const { fur, hat, cloth, trim } = kit;
  pen.at(x, y, 1, (head) => {
    head.ball(deep(look, fur, 0.25), -0.12, -0.15, 0.06, 0.06);
    head.blob(fur, [[-0.02, -0.2], [0.12, -0.17], [0.2, -0.08], [0.24, 0.02], [0.19, 0.12], [0.02, 0.17], [-0.15, 0.13], [-0.21, 0], [-0.16, -0.14]]);
    // Two long front teeth
    head.box(look.pale, 0.105, 0.09, 0.05, 0.1, 0.012, 0.022);
    head.box(look.pale, 0.155, 0.09, 0.05, 0.095, 0.012, 0.022);
    head.blob(light(look, fur, 0.38), [[0.05, 0.02], [0.14, -0.015], [0.24, 0.02], [0.24, 0.1], [0.13, 0.13], [0.04, 0.1]], 0);
    head.ball(look.ink, 0.215, -0.01, 0.05, 0.036, 0, 0);
    if (asleep) head.arc(look.ink, 0.022, 0.045, -0.06, 0.035, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      head.disc(look.pale, 0.05, -0.065, 0.04);
      head.disc(look.ink, 0.06, -0.06, 0.026);
    }
    if (pixel > 60) head.lines(deep(look, fur, 0.6), 0.01, [[[0.1, 0.06], [0.02, 0.05]], [[0.1, 0.085], [0.02, 0.1]]]);
    if (hat === 'helmet') {
      head.form(cloth, (c) => {
        c.moveTo(-0.17, -0.12);
        c.bezierCurveTo(-0.15, -0.34, 0.15, -0.34, 0.17, -0.12);
        c.closePath();
      });
      head.limb(cloth, [[-0.18, -0.12], [0.24, -0.12]], [0.018, 0.018]);
      head.line(light(look, cloth, 0.5), 0.022, [0, -0.27], [0, -0.16]);
    } else if (hat === 'cook') {
      head.blob(look.pale, [[-0.13, -0.17], [-0.2, -0.3], [-0.1, -0.38], [0.02, -0.42], [0.14, -0.38], [0.2, -0.28], [0.12, -0.15]]);
      head.box(look.pale, -0.13, -0.2, 0.26, 0.07, 0.01);
    } else if (hat === 'night') {
      head.blob(cloth, [[-0.18, -0.08], [-0.1, -0.24], [-0.24, -0.32], [-0.36, -0.2], [-0.2, -0.28], [0.04, -0.3], [0.15, -0.14]]);
      head.limb(trim, [[-0.19, -0.09], [-0.02, -0.17], [0.16, -0.13]], [0.026, 0.026, 0.026], 0.02);
      head.ball(trim, -0.36, -0.18, 0.045);
    } else if (hat === 'band') {
      head.limb(cloth, [[-0.19, -0.07], [-0.02, -0.17], [0.16, -0.13]], [0.028, 0.03, 0.028], 0.02);
      head.facet(cloth, [-0.19, -0.07], [-0.32, -0.02], [-0.3, -0.12]);
    }
  }, turn);
}

/** Arms end at the given spots; the front one is drawn last, over whatever `hold` paints. */
function drawBeaver(pen: Pen, kit: Kit, hands: readonly [Dot, Dot], { lean = 0, tail = 0.25, nod = 0, apron = false, hold }: { lean?: number; tail?: number; nod?: number; apron?: boolean; hold?: (pen: Pen) => void } = {}) {
  const { look } = pen;
  const { fur, cloth, trim } = kit;
  const foot = deep(look, fur, 0.5);
  drawPaddle(pen, kit, -0.16, -0.12, tail);
  const shoulder: Dot = [0.1 + lean * 0.4, -0.52];
  const arm = (hand: Dot, dim: number) => {
    const middle = between(shoulder, hand, 0.5);
    pen.limb(deep(look, fur, dim), [shoulder, [middle[0], middle[1] + 0.05], hand], [0.075, 0.058, 0.045]);
    pen.ball(foot, hand[0], hand[1], 0.05, 0.045);
  };
  arm(hands[0], 0.3);
  pen.limb(foot, [[-0.1, -0.03], [0.1, -0.025]], [0.05, 0.035]);
  pen.limb(foot, [[0.06, -0.03], [0.27, -0.025]], [0.05, 0.035]);
  const body: Dot[] = [[0.0 + lean * 0.5, -0.68], [0.16 + lean * 0.4, -0.5], [0.24, -0.24], [0.14, -0.05], [-0.06, -0.03], [-0.21, -0.12], [-0.22, -0.34], [-0.13 + lean * 0.4, -0.58]];
  pen.blob(fur, body);
  pen.blob(light(look, fur, 0.32), [[0.1 + lean * 0.4, -0.52], [0.19, -0.36], [0.19, -0.16], [0.1, -0.07], [0.03, -0.2], [0.03, -0.4]], 0);
  if (apron) {
    pen.poly(cloth, [[0.05 + lean * 0.3, -0.5], [0.17 + lean * 0.2, -0.46], [0.23, -0.12], [0.02, -0.09], [-0.01, -0.3]]);
    pen.box(trim, 0.07, -0.28, 0.1, 0.09, 0.01, 0);
  }
  drawBeaverHead(pen, kit, 0.07 + lean * 0.62, -0.8, nod);
  hold?.(pen);
  arm(hands[1], 0);
}

function drawSwimmer(pen: Pen, kit: Kit, hold?: (pen: Pen) => void) {
  const { look } = pen;
  const foot = deep(look, kit.fur, 0.5);
  drawPaddle(pen, kit, -0.36, 0.0, 0.12);
  pen.limb(foot, [[-0.3, 0.06], [-0.46, 0.16], [-0.6, 0.15]], [0.05, 0.035, 0.05]);
  pen.blob(kit.fur, [[0.3, -0.12], [0.36, 0.0], [0.24, 0.12], [-0.05, 0.17], [-0.34, 0.09], [-0.42, 0], [-0.32, -0.1], [-0.02, -0.18]]);
  pen.blob(light(look, kit.fur, 0.3), [[0.26, 0.06], [0.1, 0.13], [-0.15, 0.13], [-0.28, 0.06], [0, 0.05]], 0);
  hold?.(pen);
  pen.limb(kit.fur, [[0.18, 0.05], [0.3, 0.17], [0.44, 0.15]], [0.06, 0.05, 0.042]);
  drawBeaverHead(pen, kit, 0.44, -0.07);
}

// ── Wood ─────────

/** A stick with pale, gnawed ends */
function drawStick(pen: Pen, wood: string, cut: string, x: number, y: number, length: number, thick: number, turn: number, rim?: number) {
  const [a, b] = [polar(x, y, length / 2, turn), polar(x, y, -length / 2, turn)];
  pen.limb(cut, [between(a, b, -0.06), between(a, b, 1.06)], [thick * 0.35, thick * 0.35], rim);
  pen.limb(wood, [a, between(a, b, 0.5), b], [thick, thick * 1.12, thick * 0.9], rim);
}

/** A log seen a little from the end */
function drawLog(pen: Pen, wood: string, cut: string, x: number, y: number, length: number, r: number, turn: number) {
  pen.at(x, y, 1, (log) => {
    log.limb(wood, [[-length / 2, 0], [length / 2, 0]], [r, r]);
    log.lines(deep(log.look, wood, 0.35), r * 0.16, [[[-length * 0.36, -r * 0.35], [length * 0.1, -r * 0.35]], [[-length * 0.15, r * 0.3], [length * 0.3, r * 0.3]]]);
    log.ball(cut, length / 2, 0, r * 0.62, r);
    log.stroke(deep(log.look, cut, 0.35), r * 0.13, (c) => c.ellipse(length / 2, 0, r * 0.3, r * 0.52, 0, 0, TAU));
  }, turn);
}

// ── Rooms of the lodge. The floor is y = 0, the ceiling y = -1, the walls x = ±half. ─────────

type Room = (pen: Pen, half: number, crew: (index: number, hat?: Kit['hat']) => Kit, paint: Paint, rand: Rand) => void;

const bunkRoom: Room = (pen, half, crew, paint) => {
  const { look } = pen;
  const wood = paint.woods[1];
  for (const [k, side] of [-1, 1].entries()) {
    const x = side * half * 0.52;
    for (const [j, y] of [-0.1, -0.55].entries()) {
      const kit = crew(k * 2 + j, 'night');
      pen.box(light(look, paint.cloths[0], 0.75), x - 0.42, y - 0.16, 0.84, 0.13, 0.05, 0.02);
      pen.ball(look.pale, x - 0.3, y - 0.2, 0.13, 0.085, 0, 0.02);
      pen.at(x - 0.27, y - 0.27, 0.62, (head) => drawBeaverHead(head, kit, 0, 0, -0.35, true));
      const cover = paint.cloths[(k * 2 + j) % paint.cloths.length];
      pen.blob(cover, [[x - 0.14, y - 0.18], [x - 0.02, y - 0.31], [x + 0.2, y - 0.27], [x + 0.42, y - 0.17], [x + 0.42, y - 0.02], [x - 0.14, y - 0.02]], 0.022);
      pen.lines(light(look, cover, 0.45), 0.035, [[[x + 0.05, y - 0.27], [x + 0.03, y - 0.05]], [[x + 0.24, y - 0.24], [x + 0.24, y - 0.05]]]);
      pen.box(wood, x - 0.46, y - 0.05, 0.92, 0.07, 0.01, 0.02);
    }
    for (const dx of [-0.46, 0.46]) pen.limb(wood, [[x + dx, 0], [x + dx, -0.82]], [0.03, 0.03], 0.02);
  }
};

const stoveRoom: Room = (pen, half, crew, paint) => {
  const { look } = pen;
  const iron = deep(look, paint.stone, 0.6);
  const x = half * 0.55;
  pen.limb(iron, [[x, -0.4], [x, -1.02]], [0.055, 0.055], 0.02);
  pen.ball(paint.gold, x, -0.3, 0.42, 0.42, 0, 0);
  pen.box(iron, x - 0.22, -0.52, 0.44, 0.44, 0.06, 0.02);
  pen.box(paint.gold, x - 0.14, -0.38, 0.28, 0.2, 0.03, 0);
  pen.facet(paint.red, [x - 0.1, -0.19], [x - 0.05, -0.34], [x, -0.24], [x + 0.05, -0.36], [x + 0.1, -0.19]);
  for (const dx of [-0.16, 0.16]) pen.line(iron, 0.05, [x + dx, -0.06], [x + dx, 0]);
  // Socks on a line
  pen.curve(look.ink, 0.016, [[-half * 0.95, -0.9], [-half * 0.3, -0.8], [x - 0.08, -0.86]]);
  for (const [i, t] of [0.18, 0.42, 0.66].entries()) {
    const sx = mix(-half * 0.95, x - 0.1, t);
    pen.blob(paint.cloths[i % paint.cloths.length], [[sx - 0.045, -0.84], [sx + 0.045, -0.84], [sx + 0.04, -0.66], [sx + 0.12, -0.62], [sx + 0.1, -0.56], [sx - 0.03, -0.57]], 0.018);
  }
  const towel = paint.cloths[1 % paint.cloths.length];
  pen.at(-half * 0.3, 0, 0.56, (own) => drawBeaver(own, crew(0), [[0.3, -0.7], [0.26, -0.42]], { hold: (p) => p.blob(towel, [[-0.2, -0.62], [0.02, -0.56], [0.26, -0.62], [0.3, -0.4], [0.08, -0.36], [-0.18, -0.4]]) }));
};

const larder: Room = (pen, half, crew, paint) => {
  for (const [row, y] of [-0.3, -0.62].entries()) {
    pen.limb(paint.woods[0], [[-half * 0.95, y], [half * 0.4, y]], [0.022, 0.022], 0.018);
    for (let i = 0; i < 5; i++) {
      const x = -half * 0.82 + i * half * 0.27;
      if ((i + row) % 3 === 2) {
        pen.box(light(pen.look, paint.leaf, 0.45), x - 0.07, y - 0.2, 0.14, 0.18, 0.03, 0.018);
        pen.box(paint.cloths[i % paint.cloths.length], x - 0.08, y - 0.24, 0.16, 0.055, 0.01, 0.018);
      } else for (const [dx, dy] of [[-0.05, 0.055], [0.05, 0.055], [0, 0.14]]) {
        pen.ball(paint.woods[(i + row) % paint.woods.length], x + dx, y - dy, 0.05, 0.05, 0, 0.018);
        pen.disc(paint.cut, x + dx, y - dy, 0.03);
      }
    }
  }
  for (let i = 0; i < 6; i++) drawStick(pen, paint.woods[i % paint.woods.length], paint.cut, -half * 0.6 + i * 0.13, -0.06 - (i % 2) * 0.06, 0.55, 0.022, (i % 3) * 0.12 - 0.1, 0.018);
  pen.at(half * 0.58, 0, 0.56, (own) => drawBeaver(own, crew(0), [[0.05, -0.92], [0.24, -0.86]], { hold: (p) => {
    for (const dy of [0, 0.09]) drawStick(p, paint.woods[2 % paint.woods.length], paint.cut, 0.12, -1.06 - dy, 0.7, 0.04, 0.06);
  } }), 0, true);
};

const kitchen: Room = (pen, half, crew, paint, rand) => {
  const { look } = pen;
  const iron = deep(look, paint.stone, 0.55);
  const x = half * 0.42;
  pen.lines(iron, 0.025, [[[x, -1], [x, -0.6]]]);
  for (let i = 0; i < 3; i++) pen.curve(look.pale, 0.025, [[x - 0.12 + i * 0.12, -0.66], [x - 0.08 + i * 0.12, -0.76], [x - 0.14 + i * 0.12, -0.88]]);
  for (const [i, dx] of [-0.14, 0, 0.14].entries()) pen.blob(i === 1 ? paint.gold : paint.red, [[x + dx - 0.07, -0.03], [x + dx, -0.2 - rand() * 0.05], [x + dx + 0.07, -0.03]], 0);
  for (const turn of [-0.25, 0.25]) drawStick(pen, paint.woods[0], paint.cut, x, -0.04, 0.46, 0.03, turn, 0.018);
  pen.blob(iron, [[x - 0.26, -0.56], [x - 0.27, -0.34], [x - 0.13, -0.19], [x + 0.13, -0.19], [x + 0.27, -0.34], [x + 0.26, -0.56]], 0.02);
  pen.ball(light(look, paint.leaf, 0.35), x, -0.56, 0.25, 0.05, 0, 0.02);
  pen.line(paint.woods[1], 0.04, [-half * 0.12, -0.52], [x - 0.02, -0.62]);
  pen.limb(paint.woods[0], [[-half * 0.98, -0.7], [-half * 0.5, -0.7]], [0.02, 0.02], 0.016);
  for (const [i, dx] of [0.1, 0.27, 0.44].entries()) pen.box(paint.cloths[i % paint.cloths.length], -half * 0.98 + dx - 0.05, -0.85, 0.11, 0.13, 0.02, 0.016);
  pen.at(-half * 0.38, 0, 0.56, (own) => drawBeaver(own, crew(0, 'cook'), [[0.3, -0.6], [0.42, -0.86]], { apron: true, lean: 0.1 }));
};

const nursery: Room = (pen, half, crew, paint) => {
  const { look } = pen;
  const wood = paint.woods[1];
  // Half a log as a cradle
  const x = half * 0.5;
  pen.at(x - 0.02, -0.33, 0.46, (kid) => drawBeaverHead(kid, crew(2, 'night'), 0, 0, -0.3, true));
  pen.blob(paint.cloths[0], [[x - 0.05, -0.28], [x + 0.12, -0.4], [x + 0.28, -0.26]], 0.018);
  pen.form(wood, (c) => {
    c.moveTo(x - 0.34, -0.28);
    c.quadraticCurveTo(x - 0.3, -0.04, x, -0.04);
    c.quadraticCurveTo(x + 0.3, -0.04, x + 0.34, -0.28);
    c.closePath();
  }, 0.022);
  pen.arc(deep(look, wood, 0.4), 0.03, x, -0.32, 0.31, 0.28 * Math.PI, 0.72 * Math.PI);
  // A mobile of leaves and fish above it
  pen.lines(look.ink, 0.014, [[[x, -1], [x, -0.82]], [[x - 0.24, -0.82], [x + 0.24, -0.82]], [[x - 0.22, -0.82], [x - 0.22, -0.7]], [[x + 0.22, -0.82], [x + 0.22, -0.7]]]);
  pen.ball(paint.gold, x - 0.22, -0.65, 0.06, 0.06, 0, 0.016);
  pen.ball(paint.red, x + 0.22, -0.65, 0.06, 0.06, 0, 0.016);
  pen.at(-half * 0.55, 0, 0.42, (own) => drawBeaver(own, crew(1), [[0.3, -0.9], [0.35, -0.8]], { nod: -0.25 }));
  for (const [i, [bx, by]] of ([[-0.02, -0.09], [0.1, -0.09], [0.04, -0.2]] as Dot[]).entries()) pen.box(paint.cloths[(i + 1) % paint.cloths.length], -half * 0.12 + bx, by, 0.1, 0.1, 0.01, 0.016);
  pen.ball(paint.red, -half * 0.55 + 0.17, -0.55, 0.075, 0.075, 0, 0.016);
};

const workshop: Room = (pen, half, crew, paint) => {
  const { look } = pen;
  const iron = lerpColor(paint.stone, look.pale, 0.4);
  // Tools on the wall
  pen.at(half * 0.1, -0.8, 1, (saw) => {
    saw.poly(iron, [[-0.24, -0.05], [0.08, -0.08], [0.08, 0.05], [-0.24, 0.0]], 0.016);
    saw.box(paint.red, 0.07, -0.09, 0.11, 0.15, 0.04, 0.016);
  });
  pen.line(paint.woods[0], 0.035, [half * 0.58, -0.88], [half * 0.58, -0.66]);
  pen.box(iron, half * 0.58 - 0.09, -0.92, 0.18, 0.08, 0.01, 0.016);
  // Bench with a plank and curls of wood
  const x = half * 0.42;
  pen.limb(paint.cut, [[x - 0.5, -0.45], [x + 0.42, -0.45]], [0.032, 0.032], 0.02);
  pen.box(paint.woods[0], x - 0.42, -0.41, 0.84, 0.08, 0.01, 0.02);
  for (const dx of [-0.32, 0.32]) pen.limb(paint.woods[0], [[x + dx, -0.34], [x + dx, 0]], [0.03, 0.03], 0.018);
  for (const [i, dx] of [-0.15, 0.02, 0.2].entries()) pen.arc(paint.cut, 0.022, x + dx, -0.05 - (i % 2) * 0.02, 0.05, 0.4, 5);
  pen.at(-half * 0.42, 0, 0.56, (own) => drawBeaver(own, crew(0, 'band'), [[0.36, -0.84], [0.46, -0.82]], { apron: true, lean: 0.12, hold: (p) => p.box(paint.red, 0.36, -0.94, 0.26, 0.1, 0.02) }));
};

const bathRoom: Room = (pen, half, crew, paint) => {
  const { look } = pen;
  const x = half * 0.35;
  pen.at(x + 0.05, -0.3, 0.5, (kid) => {
    drawBeaverHead(kid, crew(0), 0, -0.4);
    kid.limb(crew(0).fur, [[-0.12, -0.1], [-0.3, -0.35], [-0.34, -0.62]], [0.07, 0.055, 0.045]);
  });
  for (const [dx, dy, r] of [[-0.3, -0.45, 0.07], [-0.2, -0.5, 0.09], [-0.05, -0.46, 0.07], [0.1, -0.45, 0.08], [0.24, -0.5, 0.09], [0.33, -0.44, 0.06], [-0.28, -0.7, 0.04], [0.3, -0.78, 0.05]]) pen.ball(light(look, paint.water, 0.75), x + dx, dy, r, r, 0, 0.014);
  pen.poly(paint.woods[1], [[x - 0.4, -0.44], [x + 0.4, -0.44], [x + 0.32, -0.02], [x - 0.32, -0.02]], 0.022);
  pen.lines(deep(look, paint.woods[1], 0.45), 0.016, [-0.22, -0.07, 0.08, 0.23].map((dx): [Dot, Dot] => [[x + dx * 1.15, -0.42], [x + dx * 0.95, -0.04]]));
  for (const y of [-0.34, -0.12]) pen.line(paint.gold, 0.035, [x - 0.4 - (y + 0.44) * -0.18 + 0.0, y], [x + 0.4 - (y + 0.44) * 0.18, y]);
  pen.at(-half * 0.58, 0, 0.55, (own) => drawBeaver(own, crew(1, 'band'), [[0.3, -0.62], [0.42, -0.72]], { hold: (p) => {
    p.line(paint.woods[0], 0.045, [0.3, -0.6], [0.62, -0.86]);
    p.ball(look.pale, 0.64, -0.88, 0.09, 0.07, -0.6);
  } }));
};

const parlour: Room = (pen, half, crew, paint) => {
  const { look } = pen;
  pen.box(paint.woods[0], half * 0.36, -0.86, half * 0.56, 0.84, 0.02, 0.02);
  for (const [row, y] of [-0.82, -0.55, -0.28].entries()) {
    pen.flat(deep(look, paint.woods[0], 0.5), half * 0.4, y, half * 0.48, 0.23);
    for (let i = 0; i < 6; i++) pen.flat(paint.cloths[(i + row) % paint.cloths.length], half * 0.41 + i * half * 0.077, y + 0.04 + ((i * 3 + row) % 4) * 0.012, half * 0.064, 0.19 - ((i * 3 + row) % 4) * 0.012);
  }
  const x = -half * 0.4;
  const chair = paint.cloths[1 % paint.cloths.length];
  pen.blob(chair, [[x - 0.32, -0.06], [x - 0.34, -0.62], [x - 0.18, -0.74], [x - 0.04, -0.6], [x + 0.02, -0.06]], 0.022);
  pen.at(x - 0.06, -0.12, 0.54, (own) => drawBeaver(own, crew(0), [[0.36, -0.55], [0.4, -0.46]], { tail: 0.55, nod: 0.12, hold: (p) => {
    p.poly(paint.red, [[0.26, -0.68], [0.46, -0.6], [0.66, -0.7], [0.66, -0.42], [0.46, -0.32], [0.26, -0.4]]);
    p.line(look.pale, 0.03, [0.46, -0.58], [0.46, -0.35]);
  } }));
  pen.box(chair, x - 0.36, -0.26, 0.5, 0.2, 0.07, 0.022);
  // A picture of a very large tree
  pen.box(paint.gold, -0.03, -0.86, 0.26, 0.3, 0.01, 0.018);
  pen.flat(light(look, paint.sky, 0.4), 0.0, -0.83, 0.2, 0.24);
  pen.line(paint.woods[0], 0.03, [0.1, -0.61], [0.1, -0.7]);
  pen.disc(paint.leaf, 0.1, -0.73, 0.075);
};

const wetHall: Room = (pen, half, crew, paint) => {
  const { look } = pen;
  for (const [i, x] of [-half * 0.72, -half * 0.42, half * 0.72].entries()) {
    pen.disc(look.ink, x, -0.84, 0.028);
    pen.blob(paint.cloths[i % paint.cloths.length], [[x - 0.03, -0.82], [x + 0.03, -0.82], [x + 0.12, -0.46], [x - 0.11, -0.44]], 0.018);
  }
  pen.at(0.1, 0.16, 0.6, (own) => drawBeaver(own, crew(0), [[0.36, -0.36], [0.42, -0.3]], { lean: 0.08, nod: -0.12 }));
  pen.form(paint.water, (c) => c.ellipse(0.05, 0.05, half * 0.58, 0.16, 0, 0, TAU), 0);
  pen.stroke(paint.foam, 0.03, (c) => c.ellipse(0.05, -0.0, half * 0.5, 0.07, 0, 0.1, Math.PI * 0.95));
  for (const [dx, dy] of [[-0.3, -0.24], [-0.36, -0.42], [0.44, -0.3]]) pen.ball(paint.foam, dx, dy, 0.03, 0.045, 0, 0);
};

const ROOMS: readonly Room[] = [stoveRoom, kitchen, larder, nursery, workshop, parlour, bathRoom];

// ── Neighbours ─────────

function drawTrout(pen: Pen, color: string, spots: string) {
  const { look } = pen;
  pen.poly(deep(look, color, 0.2), [[-0.4, 0], [-0.66, -0.2], [-0.58, 0], [-0.66, 0.2]]);
  pen.facet(deep(look, color, 0.2), [-0.08, -0.15], [0.06, -0.32], [0.16, -0.14]);
  pen.blob(color, [[0.52, 0.02], [0.3, -0.16], [0, -0.2], [-0.42, -0.05], [-0.42, 0.05], [0, 0.18], [0.3, 0.15]]);
  pen.blob(light(look, color, 0.55), [[0.48, 0.05], [0.2, 0.08], [-0.38, 0.03], [0, 0.17], [0.3, 0.14]], 0);
  pen.dots(spots, 0.028, [[0.1, -0.08], [-0.03, -0.1], [-0.15, -0.05], [0.02, 0.0], [-0.27, -0.03], [0.2, -0.05]]);
  pen.arc(deep(look, color, 0.5), 0.02, 0.24, 0, 0.13, -0.9, 0.9);
  pen.disc(look.pale, 0.4, -0.03, 0.045);
  pen.disc(look.ink, 0.41, -0.03, 0.025);
}

function drawDuck(pen: Pen, head: string, body: string, beak: string) {
  const { look } = pen;
  pen.blob(body, [[0.3, -0.3], [0.32, -0.08], [0, 0.04], [-0.36, -0.06], [-0.52, -0.3], [-0.3, -0.27], [0, -0.32]]);
  pen.blob(deep(look, body, 0.3), [[0.12, -0.24], [0.05, -0.08], [-0.2, -0.09], [-0.36, -0.22], [-0.1, -0.26]], 0.02);
  pen.limb(head, [[0.24, -0.22], [0.27, -0.42]], [0.085, 0.07]);
  pen.blob(beak, [[0.36, -0.55], [0.55, -0.5], [0.54, -0.45], [0.36, -0.44]]);
  pen.ball(head, 0.29, -0.51, 0.125, 0.115);
  pen.line(look.pale, 0.035, [0.17, -0.3], [0.34, -0.29]);
  pen.disc(look.pale, 0.33, -0.54, 0.032);
  pen.disc(look.ink, 0.34, -0.54, 0.02);
}

function drawHeron(pen: Pen, body: string, beak: string) {
  const { look } = pen;
  pen.lines(beak, 0.025, [[[-0.02, -0.4], [-0.03, 0]], [[0.06, -0.4], [0.07, -0.18]], [[0.07, -0.18], [-0.02, -0.1]]]);
  pen.blob(body, [[0.14, -0.62], [0.13, -0.46], [-0.06, -0.38], [-0.32, -0.3], [-0.2, -0.48], [0, -0.62]]);
  pen.limb(light(look, body, 0.6), [[0.08, -0.55], [0.18, -0.68], [0.06, -0.8], [0.12, -0.93]], [0.055, 0.035, 0.03, 0.035], 0.02);
  pen.poly(beak, [[0.17, -0.97], [0.44, -0.91], [0.17, -0.91]], 0.018);
  pen.ball(light(look, body, 0.6), 0.13, -0.94, 0.06, 0.05, 0, 0.02);
  pen.curve(look.ink, 0.022, [[0.13, -0.98], [0.02, -0.97], [-0.1, -0.9]]);
  pen.disc(look.ink, 0.15, -0.95, 0.014);
}

function drawDragonfly(pen: Pen, color: string) {
  for (const [dx, a] of [[0.02, -1.9], [0.1, -1.3], [0.02, 1.9], [0.1, 1.3]]) pen.at(dx, 0, 1, (wing) => wing.ball(light(pen.look, color, 0.75), 0.22, 0, 0.22, 0.055, 0, 0.02), a);
  pen.limb(color, [[0.18, 0], [-0.42, 0.03]], [0.045, 0.02], 0.02);
  pen.ball(color, 0.21, 0, 0.055, 0.055, 0, 0.02);
}

function drawSongbird(pen: Pen, color: string, breast: string, beak: string) {
  const { look } = pen;
  pen.blob(deep(look, color, 0.2), [[-0.3, -0.42], [-0.86, -0.2], [-0.8, -0.05], [-0.28, -0.2]], 0.07);
  pen.lines(beak, 0.05, [[[-0.05, -0.15], [-0.05, 0]], [[0.12, -0.15], [0.12, 0]]]);
  pen.blob(color, [[-0.42, -0.34], [-0.1, -0.7], [0.12, -0.98], [0.42, -0.98], [0.52, -0.72], [0.42, -0.3], [0.08, -0.1], [-0.28, -0.14]], 0.07);
  pen.blob(breast, [[0.2, -0.66], [0.48, -0.66], [0.38, -0.28], [0.08, -0.14], [0.04, -0.4]], 0);
  pen.blob(deep(look, color, 0.35), [[-0.4, -0.34], [-0.05, -0.56], [0.12, -0.42], [-0.12, -0.22]], 0);
  pen.poly(beak, [[0.5, -0.86], [0.78, -0.76], [0.5, -0.7]], 0.05);
  pen.disc(look.pale, 0.34, -0.82, 0.075);
  pen.disc(look.ink, 0.35, -0.82, 0.05);
}

/** A hole in the ground and who lives in it */
function drawBurrow(pen: Pen, paint: Paint, kind: number) {
  const { look } = pen;
  const den = lerpColor(look.ink, paint.soil, 0.45);
  pen.limb(den, [[0.2, 0.1], [0.75, -0.2], [0.85, -0.75]], [0.2, 0.16, 0.15], 0);
  pen.disc(den, 0, 0, 0.7, 0.46);
  if (kind === 0) {
    // Mole
    const fur = toned(look, paint.stone, 0.42);
    pen.blob(fur, [[-0.55, 0.38], [-0.5, -0.05], [-0.15, -0.3], [0.2, -0.2], [0.5, 0.12], [0.3, 0.36]], 0.05);
    pen.ball(paint.red, 0.5, 0.1, 0.07, 0.07, 0, 0.04);
    pen.disc(look.ink, 0.26, -0.02, 0.035);
    for (const x of [-0.05, 0.25]) pen.blob(light(look, paint.red, 0.5), [[x, 0.22], [x + 0.16, 0.2], [x + 0.18, 0.4], [x - 0.02, 0.4]], 0.04);
  } else if (kind === 1) {
    // Hedgehog, asleep
    const spikes = paint.woods[2];
    pen.poly(spikes, Array.from({ length: 25 }, (_, i) => polar(-0.1, 0.38, i % 2 ? 0.42 : 0.56, Math.PI * (1 + i / 24))), 0.04);
    pen.blob(paint.cut, [[0.12, 0.38], [0.14, 0.02], [0.36, 0.08], [0.58, 0.32], [0.4, 0.4]], 0.05);
    pen.disc(look.ink, 0.57, 0.31, 0.05);
    pen.arc(look.ink, 0.035, 0.33, 0.17, 0.06, 0.2, 2.9);
  } else if (kind === 2) {
    // Rabbit
    const fur = lerpColor(paint.stone, look.pale, 0.45);
    pen.ball(fur, -0.18, 0.12, 0.34, 0.27, 0, 0.05);
    pen.disc(look.pale, -0.5, 0.18, 0.1);
    for (const [x, a] of [[0.16, -0.9], [0.26, -0.5]]) pen.at(x, -0.12, 1, (ear) => ear.ball(fur, -0.16, 0, 0.2, 0.07, 0, 0.045), a + 0.5);
    pen.ball(fur, 0.27, 0.0, 0.2, 0.18, 0, 0.05);
    pen.disc(look.ink, 0.34, -0.04, 0.035);
    pen.disc(paint.red, 0.47, 0.02, 0.035);
  } else {
    // Two mice sharing seeds
    for (const side of [-1, 1]) pen.at(side * 0.28, 0.32, 1, (mouse) => {
      const fur = side < 0 ? paint.cut : toned(look, paint.stone, 0.62);
      mouse.curve(fur, 0.04, [[-0.2, 0], [-0.34, -0.1], [-0.3, -0.26]]);
      mouse.blob(fur, [[-0.22, 0.04], [-0.2, -0.2], [0.0, -0.36], [0.24, -0.2], [0.12, 0.04]], 0.045);
      mouse.ball(fur, -0.03, -0.36, 0.1, 0.11, 0, 0.04);
      mouse.disc(look.ink, 0.1, -0.22, 0.03);
    }, 0, side > 0);
    pen.dots(paint.gold, 0.06, [[-0.04, 0.32], [0.07, 0.34], [0.01, 0.24]]);
  }
}

function drawTree(pen: Pen, x: number, y: number, s: number, color: string, round: boolean) {
  pen.line(deep(pen.look, color, 0.35), s * 0.08, [x, y], [x, y - s * 0.5]);
  if (round) pen.blob(color, [[x, y - s], [x + s * 0.26, y - s * 0.84], [x + s * 0.3, y - s * 0.5], [x + s * 0.1, y - s * 0.3], [x - s * 0.14, y - s * 0.3], [x - s * 0.3, y - s * 0.52], [x - s * 0.24, y - s * 0.84]], 0);
  else for (const [k, w] of [0.3, 0.24, 0.16].entries()) pen.facet(color, [x - s * w, y - s * (0.16 + k * 0.24)], [x, y - s * (0.56 + k * 0.23)], [x + s * w, y - s * (0.16 + k * 0.24)]);
}

// ── Close-ups in circles, as in a field guide ─────────

type CloseUp = (pen: Pen, paint: Paint, kit: Kit) => void;
const CLOSE_UPS: readonly CloseUp[] = [
  // Teeth at work
  (pen, paint, kit) => {
    pen.flat(paint.woods[0], -1, 0.45, 2, 1);
    pen.facet(paint.cut, [-0.75, 0.45], [0, 0.95], [0.75, 0.45]);
    pen.blob(light(pen.look, kit.fur, 0.38), [[-1.1, -1.1], [1.1, -1.1], [0.85, -0.05], [0, 0.12], [-0.85, -0.05]], 0);
    pen.ball(pen.look.ink, 0, -0.5, 0.42, 0.28, 0, 0);
    for (const x of [-0.31, 0.01]) pen.box(pen.look.pale, x, 0.02, 0.3, 0.52, 0.07, 0.06);
  },
  // The scaly tail
  (pen, _, kit) => pen.at(0.55, 0.25, 2.6, (tail) => drawPaddle(tail, kit, 0.12, 0, 0.45)),
  // Rings of a gnawed trunk
  (pen, paint) => {
    pen.ball(paint.woods[0], 0, 0, 0.82, 0.78, 0, 0);
    pen.ball(paint.cut, 0, 0, 0.7, 0.66, 0, 0);
    for (const r of [0.54, 0.38, 0.22]) pen.stroke(deep(pen.look, paint.cut, 0.35), 0.05, (c) => c.ellipse(0.04, 0.02, r, r * 0.92, 0.3, 0, TAU));
    pen.disc(deep(pen.look, paint.cut, 0.45), 0.05, 0.02, 0.07);
  },
  // A webbed footprint
  (pen, paint) => {
    const mark = deep(pen.look, paint.mud, 0.5);
    pen.blob(light(pen.look, paint.mud, 0.25), [[-0.12, 0.72], [-0.68, -0.4], [-0.3, -0.52], [0, -0.68], [0.32, -0.52], [0.68, -0.38], [0.14, 0.72]], 0);
    for (const [x, y] of [[-0.62, -0.38], [-0.32, -0.6], [0, -0.7], [0.32, -0.6], [0.62, -0.36]]) pen.limb(mark, [[x * 0.25, 0.4], [x, y]], [0.14, 0.1], 0);
    pen.ball(mark, 0, 0.5, 0.22, 0.26, 0, 0);
  },
  // Sticks, mud and stones in layers
  (pen, paint) => {
    pen.flat(paint.mud, -1, -1, 2, 2);
    for (let i = 0; i < 5; i++) drawStick(pen, paint.woods[i % paint.woods.length], paint.cut, (i % 2) * 0.4 - 0.2, -0.75 + i * 0.36, 1.5, 0.12, (i % 3) * 0.25 - 0.25, 0.05);
    for (const [x, y] of [[-0.5, -0.3], [0.45, 0.2], [-0.25, 0.55]]) pen.ball(paint.stone, x, y, 0.24, 0.18, 0.2, 0.05);
  },
  // Leaves and catkins, the favourite food
  (pen, paint) => {
    pen.line(paint.woods[1], 0.1, [-0.8, 0.6], [0.6, -0.6]);
    for (const [x, y, a] of [[-0.35, 0.2, -2.2], [0.1, -0.2, -2.3], [-0.1, 0.02, 0.6], [0.35, -0.38, 0.5]]) pen.at(x, y, 1, (leaf) => {
      leaf.blob(paint.leaf, [[0, 0], [0.25, -0.17], [0.58, 0], [0.25, 0.17]], 0.05);
      leaf.line(light(pen.look, paint.leaf, 0.4), 0.04, [0.05, 0], [0.48, 0]);
    }, a);
  },
];

// ── The valley: bank, lodge, dam and lower stream, then the same way back ─────────

const CELL = 2.5;
const SHORE = 0.58;
const LOW_WATER = 0.76;
const BED = 0.93;
const TALL = 1.13;
const LODGE_X = 1.09;
const DAM_X = 2.05;

/** Outer shell of the lodge around its waterline, `grow` further out */
const dome = (grow: number, foot: number): Dot[] => {
  const top = 24;
  return [
    [-0.63 - grow, foot],
    ...Array.from({ length: top + 1 }, (_, i): Dot => {
      const a = Math.PI * (1 - i / top);
      return [Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** 0.8 * (0.575 + grow), -(Math.sin(a) ** 0.92) * (0.435 + grow)];
    }),
    [0.63 + grow, foot],
  ];
};

// scheme-mode: water takes the bluest colour, wood and fur the warmest ones, room walls soft tints of all of them
export const beaverDamLodge: PatternGenerator = {
  name: 'beaver-dam-lodge',
  displayName: 'Beaver Dam and Lodge',
  description:
    'A beaver lodge cut open like a field guide diagram: tunnels under water, bunk beds, a stove room, a kitchen and a larder of twigs, beside a dam of gnawed sticks with builders, a felled tree, trout, ducks and close-ups in circles.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lodgeSize = getParam(options, paramDefs, 'lodgeSize');
    const building = getParam(options, paramDefs, 'building');
    const wildlife = getParam(options, paramDefs, 'wildlife');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { night, single } = look;
    const brown = single ? look.brights[1] : lerpColor(nearestHue(look.brights, 38), nearestHue(look.brights, 14), 0.42);
    const blue = single ? look.brights[0] : nearestHue(look.brights, 205);
    const green = single ? look.brights[0] : nearestHue(look.brights, 130);
    const cloths = look.brights;
    const sky = night ? lerpColor(bg, toned(look, blue, 0.4), 0.42) : lerpColor(toned(look, blue, 0.84), look.pale, single ? 0.6 : 0.3);
    const paint: Paint = {
      sky,
      haze: [0.3, 0.55, 0.8].map((by) => lerpColor(sky, toned(look, green, night ? 0.4 : 0.56), by)),
      water: toned(look, blue, night ? 0.44 : 0.62),
      deepWater: toned(look, blue, night ? 0.32 : 0.48),
      foam: light(look, toned(look, blue, 0.7), 0.7),
      soil: toned(look, brown, night ? 0.2 : 0.26),
      mud: toned(look, brown, night ? 0.32 : 0.4),
      woods: [toned(look, brown, 0.44), toned(look, brown, 0.56), toned(look, brown, 0.34)],
      cut: lerpColor(toned(look, brown, 0.88), look.pale, 0.4),
      leaf: toned(look, green, night ? 0.6 : 0.48),
      grass: toned(look, green, night ? 0.46 : 0.42),
      furs: (single ? [0.12, 0.24, 0.06] : [0.3, 0.38, 0.23]).map((level) => toned(look, brown, level)),
      walls: look.brights.map((color) => lerpColor(toned(look, color, single ? 0.9 : 0.8), look.pale, 0.12)),
      stone: toned(look, lerpColor(brown, blue, 0.6), 0.6),
      cloths,
      gold: near(look, 46, 0.78),
      red: near(look, 6, single ? 0.4 : 0.52),
    };

    const { width, height } = enterVisibleFrame(ctx, options);
    const overX = (options.width - width) / 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(-overX, (height - options.height) / 2, options.width, options.height);
    ctx.clip();
    const wish = Math.min(height, width / 1.5) / (granularity > 1 ? granularity ** 0.68 : granularity);
    const rows = Math.max(1, Math.floor(height / wish + 0.22));
    const rowHeight = height / rows;
    const unit = Math.min(wish, rowHeight) / TALL;
    /** Room left over in tall frames: most of it goes to the sky */
    const spare = rowHeight / unit - TALL;
    const [slide, mirrorRoll] = rolls(whole, 2);
    // In narrow frames only the lodge and the dam fit.
    const roomy = clamp01((width / unit - 1.2) / 0.9);
    const focus = mix(1.4, 1.2, roomy) + (slide - 0.5) * mix(0.24, 0.62, roomy);
    const flip = mirrorRoll < 0.5;

    const kitOf = (own: Rand, hat?: Kit['hat']): Kit => {
      const [fur, cloth, trim] = rolls(own, 3);
      const a = pick(cloths, cloth);
      return { fur: pick(paint.furs, fur), hat: hat ?? 'none', cloth: a, trim: contrastingColor(a, [pick(cloths, trim), look.pale, look.ink], 1.4), paint };
    };

    const drawCell = (pen: Pen, row: number, cell: number, fromSky: number, toSoil: number) => {
      const own = place(row, cell, 1);
      // ── Far shore
      for (const [k, color] of paint.haze.entries()) {
        const y = SHORE - 0.02 - (2 - k) * 0.075;
        for (let i = 0; i < 15; i++) {
          const [dx, tall] = rolls(own, 2);
          const x = ((i + dx) / 15) * CELL;
          drawTree(pen, x, y + 0.04, (0.13 + tall * 0.13) * (0.8 + k * 0.15), color, (i * 7 + k) % 5 < 1);
        }
        pen.flat(color, 0, y + 0.01, CELL, SHORE + 0.3 - y);
      }

      // ── Water behind the dam and below it
      const upperRight = DAM_X;
      pen.flat(paint.water, 0, SHORE, upperRight, BED + 0.1 - SHORE);
      pen.form(paint.deepWater, (c) => {
        c.moveTo(0, SHORE + 0.17);
        for (let i = 0; i <= 12; i++) c.lineTo((i / 12) * upperRight, SHORE + 0.17 + Math.sin(i * 1.9) * 0.012);
        c.lineTo(upperRight, BED + 0.1);
        c.lineTo(0, BED + 0.1);
        c.closePath();
      }, 0);
      pen.flat(paint.water, upperRight, LOW_WATER, CELL - upperRight, BED + 0.1 - LOW_WATER);
      pen.flat(paint.deepWater, upperRight, LOW_WATER + 0.1, CELL - upperRight, BED - LOW_WATER);
      for (const [y, from, to] of [[SHORE, 0.2, upperRight - 0.1], [LOW_WATER, upperRight, CELL + 0.05]] as const) {
        pen.line(paint.foam, 0.009, [from, y], [to, y]);
        pen.lines(withAlpha(paint.foam, 0.6), 0.005, Array.from({ length: 9 }, (): [Dot, Dot] => {
          const [a, b, c] = rolls(own, 3);
          const x = mix(from + 0.05, to - 0.12, a);
          return [[x, y + 0.02 + b * 0.05], [x + 0.03 + c * 0.05, y + 0.02 + b * 0.05]];
        }));
      }

      // ── Bed, bank and what lies below
      pen.form(paint.soil, (c) => {
        c.moveTo(-0.05, SHORE - 0.075);
        c.lineTo(0, SHORE - 0.075);
        c.bezierCurveTo(0.13, SHORE - 0.075, 0.2, SHORE - 0.04, 0.24, SHORE + 0.04);
        c.bezierCurveTo(0.29, SHORE + 0.2, 0.34, BED - 0.03, 0.5, BED);
        c.bezierCurveTo(1.0, BED + 0.03, 1.6, BED - 0.02, 1.9, BED);
        c.bezierCurveTo(2.1, BED + 0.02, 2.3, BED - 0.01, CELL + 0.05, BED);
        c.lineTo(CELL + 0.05, toSoil + 0.05);
        c.lineTo(-0.05, toSoil + 0.05);
        c.closePath();
      }, 0.008);
      pen.limb(paint.grass, [[-0.02, SHORE - 0.075], [0.1, SHORE - 0.072], [0.18, SHORE - 0.045], [0.24, SHORE + 0.02]], [0.02, 0.022, 0.018, 0.006], 0);
      const layer = 0.34;
      for (let i = 0; BED + Math.floor(i / 26) * layer < toSoil; i++) {
        const [dx, dy, r, tone] = rolls(place(row, cell, 2, i), 4);
        const [x, y] = [dx * CELL, BED + 0.045 + (Math.floor(i / 26) + dy) * layer];
        pen.ball(tone < 0.5 ? paint.stone : light(look, paint.soil, 0.16), x, y, 0.012 + r * 0.02, 0.009 + r * 0.013, dx, 0);
      }
      pen.stroke(light(look, paint.soil, 0.14), 0.008, (c) => {
        for (let k = 1; BED + k * 0.075 < toSoil; k++) {
          const y = BED + k * 0.075;
          for (let i = 0; i < 6; i++) {
            c.moveTo((i + (k % 2) * 0.5) * 0.4, y);
            c.quadraticCurveTo((i + (k % 2) * 0.5) * 0.4 + 0.1, y + 0.016, (i + (k % 2) * 0.5) * 0.4 + 0.21, y);
          }
        }
      });
      for (let i = 0; i < 9; i++) {
        const [dx, dy, kind, turn] = rolls(own, 4);
        const [x, y] = [(i + dx) * (CELL / 9), BED + 0.22 + (i % 3) * 0.14 + dy * 0.08];
        if (y > toSoil - 0.03) continue;
        if (kind < 0.4) pen.stroke(light(look, paint.soil, 0.5), 0.009, (c) => {
          for (let k = 0; k <= 26; k++) c.lineTo(...polar(x, y, 0.006 + k * 0.0016, turn * 6 + k * 0.62));
        });
        else if (kind < 0.75) pen.limb(near(look, 8, 0.62), [[x - 0.05, y], [x - 0.02, y - 0.02], [x + 0.015, y + 0.012], [x + 0.05, y - 0.008]], [0.007, 0.009, 0.009, 0.005], 0.004);
        else pen.ball(paint.stone, x, y, 0.05, 0.034, turn, 0);
      }
      // Water plants on the bed
      for (let i = 0; i < 13; i++) {
        const [dx, tall, sway] = rolls(own, 3);
        const x = i < 9 ? (i % 2 ? 0.33 + dx * 0.14 : 1.7 + dx * 0.14) : 2.37 + dx * 0.12;
        const h = (i < 9 ? 0.09 : 0.05) + tall * 0.1;
        pen.limb(i % 2 ? paint.leaf : paint.grass, [[x, BED + 0.015], [x + (sway - 0.5) * 0.05, BED - h * 0.5], [x + (sway - 0.5) * 0.02, BED - h]], [0.009, 0.007, 0.002], 0);
      }

      // ── Trout in both ponds
      const fish = Math.round(2 + wildlife * 6);
      for (let i = 0; i < 8; i++) {
        const [dx, dy, size, turn] = rolls(own, 4);
        if (i >= fish) continue;
        const low = i % 4 === 3;
        const left = i % 2 === 0;
        const x = low ? 2.4 + dx * 0.07 : left ? 0.34 + dx * 0.07 : 1.74 + dx * 0.05;
        const y = low ? LOW_WATER + 0.07 + dy * 0.05 : SHORE + 0.09 + ((i >> 1) % 3) * 0.08 + dy * 0.03;
        pen.at(x, y, 0.085 + size * 0.04, (own2) => drawTrout(own2, i % 3 ? toned(look, brown, 0.66) : paint.stone, i % 3 ? paint.red : look.ink), (turn - 0.5) * 0.3, turn < 0.5, 0.035);
      }

      // ── The lodge
      const bottom = BED + 0.02 - SHORE;
      pen.at(LODGE_X, SHORE, 1, (lodge) => {
        const s = lodgeSize;
        const shell = (grow: number) => dome(grow, bottom / s).map(([x, y]): Dot => [x * s, y * s]);
        const wood = place(row, cell, 2);
        // Sticks that poke out all around
        for (let i = 0; i < 64; i++) {
          const [t, out, turn, long, tone] = rolls(wood, 5);
          const a = Math.PI * (1 - (i + t) / 64);
          const [x, y] = [Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** 0.8 * 0.585 * s, -(Math.sin(a) ** 0.92) * 0.445 * s];
          const along = Math.atan2(Math.cos(a) * 0.45, Math.sin(a) * 0.6);
          drawStick(lodge, pick(paint.woods, tone), paint.cut, x + out * 0.01, y + out * 0.012, 0.13 + long * 0.13, 0.0085 + tone * 0.005, along + (turn - 0.5) * 1.15, 0.006);
        }
        lodge.poly(paint.mud, shell(0), 0.008);
        lodge.clip((c) => {
          for (const p of shell(0)) c.lineTo(...p);
          c.closePath();
        }, () => {
          for (let i = 0; i < 84; i++) {
            const [t, d, turn, long, tone] = rolls(wood, 5);
            const a = Math.PI * (1 - t);
            const depth = 0.97 - d * 0.34;
            const under = i % 4 === 0;
            const [x, y] = under ? [(t * 2 - 1) * 0.7 * s, d * bottom] : [Math.cos(a) * 0.57 * depth * s, -Math.sin(a) * 0.43 * depth * s];
            const along = under ? 0 : Math.atan2(Math.cos(a) * 0.45, Math.sin(a) * 0.64);
            drawStick(lodge, deep(look, pick(paint.woods, tone), 0.12), paint.cut, x, y, 0.1 + long * 0.12, 0.008 + tone * 0.005, along + (turn - 0.5) * 0.7, 0.005);
          }
          // Below the waterline the pond shows through a little
          lodge.flat(withAlpha(paint.deepWater, 0.18), -1, 0, 2, 1);
        });
        // Two tunnels lead from the wet hall down to the pond
        const tunnels: Dot[][] = [
          [[-0.05, 0.03], [-0.1, 0.11], [-0.3, 0.17], [-0.48, 0.2], [-0.72, 0.17]],
          [[0.07, 0.03], [0.13, 0.09], [0.32, 0.13], [0.48, 0.22], [0.72, 0.25]],
        ].map((path) => path.map(([x, y]): Dot => [x * s, y * Math.min(1.15, s)]));
        // Cut off at the wall, so both mouths open into the pond
        lodge.clip((c) => {
          for (const p of shell(0.004)) c.lineTo(...p);
          c.closePath();
        }, () => {
          for (const path of tunnels) lodge.curve(deep(look, paint.mud, 0.6), 0.112, path);
          for (const path of tunnels) lodge.curve(paint.water, 0.094, path);
        });
        for (const [k, path] of tunnels.entries()) {
          const kit = kitOf(place(row, cell, 20 + k));
          const [x, y] = between(path[2], path[3], 0.45);
          lodge.at(x, y, 0.105, (swimmer) => drawSwimmer(swimmer, kit, (p) => drawStick(p, paint.woods[1], paint.cut, 0.66, 0.02, 0.75, 0.04, 1.15)), k ? -2.75 : 0.1, false, 0.045);
          for (let b = 0; b < 4; b++) lodge.ball(paint.foam, ...between(path[1], path[2], b * 0.24), 0.006 + (b % 2) * 0.004, undefined, 0, 0);
        }
        // Rooms
        const plan = place(row, cell, 3);
        const order = ROOMS.map((room) => ({ room, key: plan() })).sort((a, b) => a.key - b.key).map(({ room }) => room);
        // Upstairs there are two rooms, one hall or a big and a small room, below one cellar or two
        const [upstairs, cellars] = rolls(place(row, cell, 5), 2);
        const upper = upstairs < 0.36 ? [[-0.16, 0.29], [0.16, 0.29]] : upstairs < 0.62 ? [[0, 0.52]] : upstairs < 0.81 ? [[-0.105, 0.4], [0.21, 0.19]] : [[-0.21, 0.19], [0.105, 0.4]];
        const lower = cellars < 0.5 ? [[0, 0.27]] : [[-0.17, 0.22], [0.13, 0.27]];
        const rooms: { room: Room; x: number; y: number; w: number; h: number }[] = [
          { room: wetHall, x: 0.0, y: 0.0, w: 0.27, h: 0.135 },
          { room: order[0], x: -0.303, y: -0.005, w: 0.28, h: 0.135 },
          { room: order[1], x: 0.303, y: -0.005, w: 0.28, h: 0.135 },
          ...upper.map(([x, w], i) => ({ room: order[2 + i], x, y: -0.16, w, h: 0.128 })),
          { room: bunkRoom, x: 0.0, y: -0.308, w: 0.265, h: 0.105 },
          ...lower.map(([x, w], i) => ({ room: order[4 + i], x, y: 0.33, w, h: 0.112 })),
        ];
        for (const [i, { room, x, y, w, h }] of rooms.entries()) {
          const wall = paint.walls[(i + Math.floor(plan() * 3)) % paint.walls.length];
          lodge.at(x * s, y * s, h * s, (inside) => {
            const half = w / h / 2;
            const box = (c: Ctx) => c.roundRect(-half, -1, half * 2, 1, [0.36, 0.36, 0.08, 0.08]);
            inside.form(wall, box, 0.075, deep(look, paint.mud, 0.62));
            inside.clip(box, () => {
              inside.flat(deep(look, wall, 0.09), -half, -1, half * 2, 0.36);
              inside.dots(deep(look, wall, 0.14), 0.02, Array.from({ length: 14 }, (_, k): Dot => [-half + (k % 7) * half * 0.32 + (k > 6 ? 0.15 : 0.05), k > 6 ? -0.45 : -0.75]));
              inside.flat(paint.woods[0], -half, -0.035, half * 2, 0.08);
            });
            const crew = place(row, cell, 30 + i);
            const kits = Array.from({ length: 5 }, () => kitOf(crew));
            room(inside, half, (index, hat) => ({ ...kits[index % 5], hat: hat ?? 'none' }), paint, crew);
          }, 0, flipped(row, cell), 0.022);
        }
        // A little ladder up to the bunks
        for (const dx of [-0.011, 0.011]) lodge.line(paint.cut, 0.005, [dx * s, -0.17 * s], [dx * s, -0.31 * s]);
        lodge.lines(paint.cut, 0.0045, Array.from({ length: 6 }, (_, k): [Dot, Dot] => [-0.011, 0.011].map((dx): Dot => [dx * s, mix(-0.17, -0.31, (k + 0.5) / 6) * s]) as [Dot, Dot]));
        // The lookout, and a chimney of twigs that smokes
        const top = -0.45 * s;
        for (const dx of [-0.02, 0.0, 0.02]) drawStick(lodge, paint.woods[1], paint.cut, 0.17 * s + dx, top + 0.02, 0.09, 0.008, 1.5 + dx * 6, 0.005);
        for (let i = 0; i < 4; i++) lodge.ball(withAlpha(look.pale, 0.75 - i * 0.13), 0.17 * s + 0.012 * i * (i % 2 ? 1 : 1.5), top - 0.05 - i * 0.035, 0.016 + i * 0.007, 0.012 + i * 0.006, 0, 0);
        const guard = kitOf(place(row, cell, 40), 'band');
        lodge.at(-0.06 * s, top + 0.012, 0.125, (watch) => drawBeaver(watch, guard, [[0.3, -0.72], [0.42, -0.8]], { hold: (p) => {
          p.limb(paint.gold, [[0.24, -0.86], [0.44, -0.9]], [0.04, 0.05]);
          p.limb(deep(look, paint.gold, 0.35), [[0.46, -0.9], [0.62, -0.94]], [0.06, 0.065]);
        } }), 0, false, 0.036);
      });

      // ── The dam
      const wood = place(row, cell, 4);
      const crest = SHORE - 0.035 - building * 0.03;
      const wall: Dot[] = [[DAM_X - 0.2, BED + 0.03], [DAM_X - 0.13, SHORE + 0.12], [DAM_X - 0.07, crest], [DAM_X + 0.04, crest + 0.005], [DAM_X + 0.13, SHORE + 0.1], [DAM_X + 0.25, LOW_WATER + 0.05], [DAM_X + 0.31, BED + 0.03]];
      const across = (y: number): Dot => {
        const t = clamp01((y - crest) / (BED - crest));
        return [mix(DAM_X - 0.07, DAM_X - 0.19, t ** 0.8), mix(DAM_X + 0.04, DAM_X + 0.3, t ** 0.85)];
      };
      const drawSticks = (count: number, total: number, poke: number, dim: number) => {
        for (let i = 0; i < total; i++) {
          const [t, side, turn, long, tone] = rolls(wood, 5);
          if (i >= count) continue;
          const y = mix(crest + 0.01, BED, t);
          const [from, to] = across(y);
          drawStick(pen, deep(look, pick(paint.woods, tone), dim), paint.cut, mix(from - poke, to + poke, side), y, 0.12 + long * 0.17, 0.009 + tone * 0.007, (turn - 0.5) * 1.5 + (side > 0.6 ? 0.55 : side < 0.3 ? -0.5 : 0), 0.0065);
        }
      };
      drawSticks(26 + building * 22, 48, 0.02, 0.18);
      pen.blob(paint.mud, wall, 0.008);
      for (let i = 0; i < 13; i++) {
        const [t, side, r] = rolls(wood, 3);
        const y = mix(crest + 0.08, BED + 0.01, t);
        const [from, to] = across(y);
        pen.ball(paint.stone, mix(from + 0.03, to - 0.03, side), y, 0.02 + r * 0.022, 0.015 + r * 0.015, side, 0.007);
      }
      drawSticks(34 + building * 36, 70, -0.01, 0);
      // Water finds its way through
      for (const [dx, y0, y1] of [[0.14, SHORE + 0.09, LOW_WATER], [0.2, SHORE + 0.15, LOW_WATER]]) {
        pen.limb(paint.foam, [[DAM_X + dx, y0], [DAM_X + dx + 0.045, y0 + 0.02], [DAM_X + dx + 0.075, y1]], [0.004, 0.009, 0.013], 0);
        for (const d of [-0.03, 0, 0.03]) pen.ball(paint.foam, DAM_X + dx + 0.078 + d, y1 - 0.004, 0.02, 0.012, 0, 0);
      }

      // ── Builders at work
      const crewSize = Math.round(2 + building * 5);
      const crew = Array.from({ length: 7 }, (_, i) => kitOf(place(row, cell, 50 + i), i % 2 ? 'helmet' : 'band'));
      const worker = (index: number, x: number, y: number, size: number, draw: (pen: Pen, kit: Kit) => void, turn = 0, mirror = false) => {
        if (index < crewSize) pen.at(x, y, size, (own2) => draw(own2, { ...crew[index], hat: index === 4 ? 'none' : 'helmet' }), turn, mirror, 0.034);
      };
      worker(0, DAM_X - 0.045, crest + 0.012, 0.15, (p, kit) => drawBeaver(p, kit, [[0.0, -0.98], [0.26, -0.96]], { hold: (q) => drawLog(q, paint.woods[1], paint.cut, 0.1, -1.13, 1.1, 0.095, -0.1) }));
      worker(1, DAM_X + 0.115, SHORE + 0.075, 0.145, (p, kit) => drawBeaver(p, kit, [[0.34, -0.5], [0.42, -0.62]], { lean: 0.1, hold: (q) => {
        q.poly(paint.stone, [[0.4, -0.66], [0.62, -0.6], [0.6, -0.5]], 0.03);
        q.poly(paint.red, [[-0.06, -0.3], [0.2, -0.3], [0.16, -0.04], [-0.02, -0.04]]);
        q.blob(paint.mud, [[-0.06, -0.3], [0.07, -0.38], [0.2, -0.3]], 0.03);
      } }), 0.12);
      worker(2, DAM_X - 0.33, SHORE + 0.13, 0.14, (p, kit) => drawSwimmer(p, kit, (q) => {
        drawStick(q, paint.woods[0], paint.cut, 0.72, 0.03, 1.0, 0.05, 0.28);
        for (const [x, y] of [[1.0, -0.05], [1.16, 0.06], [1.24, 0.2]]) q.ball(paint.leaf, x, y, 0.1, 0.06, 0.5);
      }));
      worker(4, DAM_X + 0.33, LOW_WATER + 0.02, 0.14, (p, kit) => drawBeaver(p, kit, [[0.3, -0.88], [0.4, -0.94]], { tail: -0.1, nod: -0.15, hold: (q) => drawStick(q, paint.woods[2], paint.cut, 0.42, -0.98, 1.05, 0.05, -0.55) }), 0, true);

      // ── The bank: a felled tree, a stump with the plan, the engineer, a saw for two
      const ground = SHORE - 0.085;
      // A tree in the middle of the bank, half gnawed through; the next stretch draws its other half
      pen.poly(paint.woods[2], [[-0.075, ground + 0.03], [-0.055, ground - 0.07], [-0.022, ground - 0.115], [-0.05, ground - 0.16], [-0.04, -1], [0.04, -1], [0.05, ground - 0.16], [0.022, ground - 0.115], [0.055, ground - 0.07], [0.075, ground + 0.03]], 0.008);
      pen.facet(paint.cut, [-0.055, ground - 0.07], [-0.022, ground - 0.115], [-0.05, ground - 0.16], [0.05, ground - 0.16], [0.022, ground - 0.115], [0.055, ground - 0.07]);
      for (const [x, y, r, k] of [[0.13, 0.13, 0.1, 0], [0.0, 0.06, 0.13, 1], [0.1, 0.02, 0.1, 2], [0.0, 0.2, 0.075, 2]]) for (const side of [-1, 1]) pen.ball(k === 1 ? paint.leaf : k ? light(look, paint.leaf, 0.14) : deep(look, paint.leaf, 0.2), side * x, y - (spare > 0 ? spare * 0.3 : 0), r, r * 0.82, 0, 0);
      drawLog(pen, paint.woods[0], paint.cut, 0.33, SHORE - 0.022, 0.24, 0.026, 0.14);
      for (const [dx, dy, a] of [[0.0, 0, -0.9], [0.035, 0.0, -0.3], [0.05, 0.012, 0.35], [0.02, 0.015, 1.1], [0.01, -0.012, -1.6], [0.06, 0, -0.75]]) pen.at(0.43 + dx, SHORE - 0.01 + dy, 1, (leaf) => {
        leaf.blob(a > 0 ? paint.leaf : light(look, paint.leaf, 0.2), [[0, 0], [0.028, -0.019], [0.062, 0], [0.028, 0.019]], 0.006);
        leaf.line(deep(look, paint.leaf, 0.3), 0.004, [0.008, 0], [0.05, 0]);
      }, a);
      pen.poly(paint.woods[0], [[0.095, ground + 0.02], [0.11, ground - 0.07], [0.205, ground - 0.07], [0.225, ground + 0.045]], 0.008);
      pen.facet(paint.cut, [0.11, ground - 0.07], [0.14, ground - 0.108], [0.155, ground - 0.09], [0.172, ground - 0.112], [0.205, ground - 0.07]);
      pen.at(0.158, ground - 0.03, 1, (sheet) => {
        sheet.box(light(look, blue, 0.72), -0.042, -0.034, 0.084, 0.064, 0.003, 0.005);
        sheet.stroke(toned(look, blue, 0.36), 0.0045, (c) => {
          c.moveTo(-0.032, 0.014);
          c.quadraticCurveTo(-0.012, -0.036, 0.008, 0.014);
          c.moveTo(0.016, 0.014);
          c.lineTo(0.021, -0.012);
          c.lineTo(0.033, 0.014);
          c.moveTo(-0.036, 0.014);
          c.lineTo(0.036, 0.014);
        });
        sheet.dots(paint.red, 0.005, [[-0.036, -0.028], [0.036, -0.028]]);
      }, -0.05);
      worker(3, 0.285, SHORE - 0.028, 0.15, (p, kit) => drawBeaver(p, kit, [[0.32, -0.6], [0.44, -0.72]], { nod: 0.1, hold: (q) => q.box(paint.gold, 0.18, -0.52, 0.16, 0.13, 0.02) }), 0, true);
      worker(5, LODGE_X + 0.37 * lodgeSize, SHORE - 0.335 * lodgeSize, 0.135, (p, kit) => drawBeaver(p, kit, [[0.34, -0.42], [0.36, -0.98]], { lean: 0.1, tail: 0.5, hold: (q) => {
        q.line(paint.cut, 0.05, [0.36, -0.94], [0.56, -1.2]);
        q.box(paint.stone, 0.44, -1.34, 0.26, 0.15, 0.03);
        drawStick(q, paint.woods[1], paint.cut, 0.5, -0.38, 0.62, 0.05, 1.2);
      } }), 0.45);
      worker(6, 0.355, SHORE - 0.045, 0.13, (p, kit) => drawBeaver(p, kit, [[0.3, -0.38], [0.4, -0.3]], { lean: 0.14, nod: 0.3, hold: (q) => {
        q.poly(paint.stone, [[0.3, -0.36], [0.66, -0.12], [0.6, -0.02], [0.24, -0.26]], 0.03);
        q.box(paint.red, 0.2, -0.46, 0.15, 0.14, 0.04);
      } }), 0.12);

      // ── Ducks, a heron and dragonflies
      const birds = place(row, cell, 5);
      const [d1, d2, d3, d4] = rolls(birds, 4);
      const duck = (x: number, y: number, size: number, mirror: boolean, head: string) => pen.at(x, y, size, (p) => drawDuck(p, head, toned(look, brown, 0.7), paint.gold), 0, mirror, 0.04);
      duck(1.74 + d1 * 0.03, SHORE + 0.006, 0.085, d2 < 0.5, toned(look, green, 0.34));
      if (wildlife > 0.35) duck(2.42 + d2 * 0.03, LOW_WATER + 0.006, 0.085, false, paint.woods[2]);
      if (wildlife > 0.5) for (const k of [0, 1]) duck(2.35 - k * 0.05 + d2 * 0.03, LOW_WATER + 0.006, 0.05, false, paint.gold);
      if (wildlife > 0.45) pen.at(CELL - 0.02, LOW_WATER + 0.05, 0.27, (p) => drawHeron(p, paint.stone, paint.gold), 0, true, 0.022);
      for (let i = 0; i < 4; i++) {
        const [dx, dy, turn] = rolls(birds, 3);
        if (i < Math.round(wildlife * 4)) pen.at(i % 2 ? 0.3 + dx * 0.15 : 1.7 + dx * 0.6, SHORE - 0.17 - dy * 0.12, 0.075, (p) => drawDragonfly(p, pick(cloths, turn)), (turn - 0.5) * 1.2 + d3 * 0.2, d4 < 0.5, 0.03);
      }

      const songs = place(row, cell, 7);
      const lively = Math.round(wildlife * 8);
      for (let i = 0; i < 8; i++) {
        const [slot, size, color, side] = rolls(songs, 4);
        // 3 steps on, so that few birds already sit all over the roof
        const seat = (i * 3) % 8;
        // The top is left to the lookout
        const a = Math.PI * ((seat < 4 ? 0.1 : 0.21) + (seat + slot * 0.5) * 0.094);
        const [x, y] = [Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** 0.8 * 0.6, -(Math.sin(a) ** 0.92) * 0.462];
        if (i < lively) pen.at(LODGE_X + x * lodgeSize, SHORE + y * lodgeSize, 0.055 + size * 0.02, (p) => drawSongbird(p, pick(cloths, color), lerpColor(paint.gold, look.pale, 0.55), paint.gold), 0, side < 0.5, 0.07);
      }
      const homes = [0.95, 1.3, 1.95, 0.3, 2.28];
      const den = Math.floor(songs() * 4);
      for (const [i, x] of homes.entries()) if (i < Math.round(wildlife * 6 - 0.6)) pen.at(x, BED + 0.105, 0.1, (p) => drawBurrow(p, paint, (den + i) % 4), 0, i % 2 === 1, 0.04);

      // ── Close-ups on guide lines
      const guide = place(row, cell, 6);
      const topics = CLOSE_UPS.map((draw) => ({ draw, key: guide() })).sort((a, b) => a.key - b.key);
      const s = lodgeSize;
      const spots: { at: Dot; to: Dot; r: number }[] = [
        { at: [0.4, SHORE - 0.32], to: [0.34, SHORE - 0.03], r: 0.085 },
        { at: [1.8, SHORE - 0.38], to: [DAM_X - 0.02, crest + 0.05], r: 0.09 },
        { at: [2.2, SHORE - 0.3], to: [DAM_X + 0.1, SHORE + 0.13], r: 0.075 },
        { at: [0.62, BED + 0.1], to: [LODGE_X - 0.5 * s, SHORE + 0.15], r: 0.062 },
        { at: [1.62, BED + 0.1], to: [DAM_X - 0.1, BED - 0.06], r: 0.066 },
      ];
      if (spare > 0.28) spots.push({ at: [0.84, SHORE - 0.64], to: [LODGE_X - 0.2 * s, SHORE - 0.42 * s], r: 0.1 }, { at: [1.45, SHORE - 0.68], to: [LODGE_X + 0.3 * s, SHORE - 0.36 * s], r: 0.11 });
      for (const [i, { at, to, r }] of spots.entries()) {
        if (at[1] - r < fromSky + 0.015 || at[1] + r > toSoil - 0.01) continue;
        const away = Math.hypot(to[0] - at[0], to[1] - at[1]);
        const edge = between(at, to, r / away);
        const line = at[1] > BED ? look.pale : contrastingColor(paint.sky, [look.ink, look.pale], 2.5);
        pen.line(line, 0.006, edge, to);
        pen.ball(line, to[0], to[1], 0.01, 0.01, 0, 0);
        const back = i % 2 ? paint.walls[i % paint.walls.length] : look.pale;
        const kit = kitOf(guide);
        pen.at(at[0], at[1], r, (disc) => {
          const circle = (c: Ctx) => c.arc(0, 0, 1, 0, TAU);
          disc.form(back, circle, 0);
          disc.clip(circle, () => topics[i % topics.length].draw(disc, paint, kit));
          disc.stroke(line, 0.075, circle);
        }, 0, false, 0.05);
      }
    };
    /** Every other cell runs the other way, so ponds meet ponds and banks meet banks. */
    const flipped = (row: number, cell: number) => ((cell + (flip ? 1 : 0) + row) & 1) === 1;

    for (let row = 0; row < rows; row++) {
      const top = row * rowHeight;
      const lift = spare > 0 ? spare * 0.74 : spare * 0.5;
      const [fromSky, toSoil] = [-lift - (row === 0 ? 0.02 : 0), rowHeight / unit - lift + 0.01];
      ctx.save();
      if (rows > 1) {
        ctx.beginPath();
        ctx.rect(-overX, row === 0 ? -options.height : top, options.width, row === 0 || row === rows - 1 ? options.height * 3 : rowHeight);
        ctx.clip();
      }
      ctx.translate(width / 2, top + lift * unit);
      ctx.scale(unit, unit);
      const half = options.width / 2 / unit + 0.02;
      const pen = new Pen(ctx, look, unit, 0.006);
      const far = (options.height - height) / 2 / unit;
      const [skyTop, soilEnd] = [fromSky - (row === 0 ? far : 0), toSoil + (row === rows - 1 ? far : 0)];
      pen.flat(paint.sky, -half, skyTop, half * 2, SHORE + 0.2 - skyTop);
      const [sunX, sunY] = rolls(place(row, 0, 8), 2);
      const sx = (sunX < 0.5 ? -1 : 1) * Math.min(width / 2 / unit - 0.18, 0.72 + sunY * 0.1);
      pen.disc(lerpColor(paint.sky, paint.gold, 0.3), sx, 0.12 - lift * 0.5, 0.115);
      pen.disc(lerpColor(paint.sky, paint.gold, 0.75), sx, 0.12 - lift * 0.5, 0.085);
      const drift = 0.36;
      for (let i = -Math.ceil(half / drift) - 1; i <= half / drift; i++) {
        const [dx, dy, wide] = rolls(place(row, i, 9), 3);
        const [x, y, w] = [(i + dx) * drift, 0.06 + dy * 0.16 - dy * lift, 0.09 + wide * 0.09];
        pen.form(withAlpha(look.pale, night ? 0.22 : 0.7), (c) => {
          c.roundRect(x - w, y, w * 2, 0.028, 0.014);
          c.roundRect(x - w * 0.55, y - 0.02, w * 1.3, 0.03, 0.015);
        }, 0);
      }
      const first = Math.floor((focus - half) / CELL) - 1;
      const order: number[] = [];
      for (let cell = first; (cell - 1) * CELL <= focus + half; cell++) order.push(cell);
      for (const cell of order) {
        const back = flipped(row, cell);
        // The middle cell keeps its lodge at the focus, whichever way it runs.
        const turned = flipped(row, 0) ? -1 : 1;
        const x = turned * (cell * CELL - focus);
        const [from, to] = turned > 0 ? [x, x + CELL] : [x - CELL, x];
        if (to < -half || from > half) continue;
        const start = back ? to : from;
        ctx.save();
        ctx.translate(start, 0);
        if (back) ctx.scale(-1, 1);
        ctx.beginPath();
        ctx.rect(-0.002, skyTop, CELL + 0.004, soilEnd - skyTop);
        ctx.clip();
        drawCell(pen, row, cell, fromSky, soilEnd);
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
    ctx.restore();
  },
};
