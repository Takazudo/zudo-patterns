import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'partySize', label: 'Party Size', type: 'slider', min: 0.35, max: 1, step: 0.01, defaultValue: 0.85 },
  { key: 'tricks', label: 'Tricks', type: 'slider', min: 0, max: 1, step: 0.01, defaultValue: 0.6 },
  { key: 'moonlight', label: 'Moonlight', type: 'slider', min: 0.1, max: 1, step: 0.01, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  fur: string;
  dark: string;
  cream: string;
  straw: string;
  leaf: string;
  red: string;
  gold: string;
  paper: string;
  wood: string;
  iron: string;
  cloth: string;
  cloth2: string;
  /** Light of the moon on upper edges, transparent when it is weak */
  gleam: string;
}

type Mood = 'open' | 'happy' | 'asleep' | 'sing';

function drawLeaf(pen: Pen, color: string, x: number, y: number, turn: number, s: number) {
  pen.at(x, y, s, (leaf) => {
    leaf.blob(color, [[0, 0.1], [-0.34, -0.2], [-0.3, -0.62], [0, -1.05], [0.3, -0.62], [0.34, -0.2]], 0.08);
    leaf.lines(light(leaf.look, color, 0.45), 0.06, [[[0, 0.16], [0, -0.85]], [[0, -0.2], [0.18, -0.4]], [[0, -0.2], [-0.18, -0.4]], [[0, -0.5], [0.14, -0.66]], [[0, -0.5], [-0.14, -0.66]]]);
  }, turn);
}

/** The face is the same on tanuki and on everything they have turned into. */
function drawFace(pen: Pen, p: Paint, mood: Mood, plain = false) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    if (!plain) pen.ball(p.dark, s * 0.135, 0.0, 0.115, 0.078, s * 0.5, 0);
    if (mood === 'asleep') pen.arc(plain ? look.ink : p.cream, 0.022, s * 0.115, -0.02, 0.042, 0.3, 2.84);
    else if (mood === 'happy') pen.arc(plain ? look.ink : p.cream, 0.022, s * 0.115, 0.012, 0.042, Math.PI * 1.12, Math.PI * 1.88);
    else {
      pen.ball(look.pale, s * 0.115, -0.008, 0.044, 0.047, 0, plain ? 0.015 : 0);
      pen.disc(look.ink, s * 0.108, -0.004, 0.025, 0.029);
      pen.disc(look.pale, s * 0.108 + 0.009, -0.014, 0.009);
    }
    if (!plain) pen.disc(p.cream, s * 0.12, -0.115, 0.045, 0.02, s * 0.35);
    pen.disc(withAlpha(p.red, 0.45), s * 0.225, 0.085, 0.04, 0.026);
  }
  pen.disc(p.cream, 0, 0.09, 0.105, 0.078);
  if (mood === 'sing') pen.ball(p.red, 0, 0.13, 0.04, 0.036, 0, 0.016);
  else pen.stroke(look.ink, 0.016, (c) => {
    c.moveTo(-0.055, 0.105);
    c.quadraticCurveTo(-0.025, 0.14, 0, 0.1);
    c.quadraticCurveTo(0.025, 0.14, 0.055, 0.105);
  });
  pen.ball(look.ink, 0, 0.055, 0.036, 0.026, 0, 0);
  pen.disc(look.pale, -0.01, 0.047, 0.009);
}

function drawHead(pen: Pen, p: Paint, mood: Mood, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (head) => {
    for (const s of [-1, 1]) {
      head.ball(p.dark, s * 0.2, -0.2, 0.08, 0.085);
      head.disc(lerpColor(p.fur, p.cream, 0.45), s * 0.195, -0.185, 0.042, 0.045);
    }
    // Tufts on the cheeks make it a tanuki
    head.blob(p.fur, [[0, -0.23], [0.19, -0.2], [0.29, -0.05], [0.38, 0.07], [0.27, 0.12], [0.24, 0.19], [0.12, 0.185], [0, 0.2], [-0.12, 0.185], [-0.24, 0.19], [-0.27, 0.12], [-0.38, 0.07], [-0.29, -0.05], [-0.19, -0.2]]);
    head.blob(lerpColor(p.fur, p.cream, 0.55), [[0.14, 0.1], [0.3, 0.05], [0.33, 0.08], [0.24, 0.12], [0.2, 0.165]], 0);
    head.blob(lerpColor(p.fur, p.cream, 0.55), [[-0.14, 0.1], [-0.3, 0.05], [-0.33, 0.08], [-0.24, 0.12], [-0.2, 0.165]], 0);
    head.curve(p.gleam, 0.026, [[-0.24, -0.12], [-0.13, -0.205], [0, -0.215], [0.13, -0.205], [0.24, -0.12]]);
    drawFace(head, p, mood);
  }, turn);
}

function drawTail(pen: Pen, p: Paint, x: number, y: number, side: number, s = 1) {
  pen.at(x, y, s, (tail) => {
    tail.limb(p.fur, [[0, 0], [0.2, 0.04], [0.33, -0.1], [0.36, -0.27]], [0.055, 0.1, 0.1, 0.035]);
    tail.blob(p.dark, [[0.25, -0.17], [0.36, -0.14], [0.45, -0.19], [0.42, -0.3], [0.35, -0.36], [0.28, -0.29]], 0);
  }, 0, side < 0);
}

type Wear = 'none' | 'hat' | 'scarf' | 'apron' | 'coat' | 'band' | 'leaf';

interface Pose {
  hands: readonly [Dot, Dot];
  mood: Mood;
  /** One foot off the ground: 1 is the right one, -1 the left */
  kick?: number;
  lean?: number;
  nod?: number;
  behind?: (pen: Pen, p: Paint) => void;
  hold?: (pen: Pen, p: Paint) => void;
  after?: (pen: Pen, p: Paint) => void;
}

/** Stands on y = 0 and is one unit tall without ears and hat. */
function drawTanuki(pen: Pen, p: Paint, pose: Pose, wear: Wear, second: Wear) {
  const { look } = pen;
  const { hands, mood, kick = 0, lean = 0, nod = 0 } = pose;
  const wears = (what: Wear) => wear === what || second === what;
  pen.at(0, 0, 1, (body) => {
    drawTail(body, p, 0.14, -0.13, 1);
    pose.behind?.(body, p);
    for (const s of [-1, 1]) {
      const up = kick === s;
      const foot: Dot = up ? [s * 0.33, -0.13] : [s * 0.14, -0.02];
      body.limb(p.dark, [[s * 0.13, -0.16], [s * (up ? 0.27 : 0.15), -0.12], foot], [0.085, 0.07, 0.06]);
      body.ball(p.dark, foot[0] + s * 0.03, foot[1], 0.085, 0.045, up ? -s * 0.5 : 0);
    }
    body.blob(p.fur, [[0, -0.6], [0.17, -0.54], [0.28, -0.32], [0.26, -0.12], [0.12, -0.03], [-0.12, -0.03], [-0.26, -0.12], [-0.28, -0.32], [-0.17, -0.54]]);
    body.ball(p.cream, 0, -0.25, 0.2, 0.205, 0, 0.012);
    body.lines(withAlpha(look.ink, 0.6), 0.014, [[[-0.02, -0.2], [0.02, -0.16]], [[0.02, -0.2], [-0.02, -0.16]]]);
    if (wears('coat')) {
      // A short festival coat, open at the front
      for (const s of [-1, 1]) {
        body.blob(p.cloth, [[s * 0.06, -0.56], [s * 0.2, -0.54], [s * 0.31, -0.32], [s * 0.3, -0.12], [s * 0.17, -0.1], [s * 0.18, -0.3], [s * 0.1, -0.46]]);
        body.line(p.cloth2, 0.036, [s * 0.075, -0.54], [s * 0.165, -0.34], [s * 0.155, -0.11]);
        body.dots(p.cloth2, 0.02, [[s * 0.24, -0.4], [s * 0.255, -0.25], [s * 0.235, -0.16]]);
      }
    } else if (wears('apron')) {
      body.blob(p.cloth, [[-0.12, -0.46], [0.12, -0.46], [0.2, -0.3], [0.22, -0.08], [0, -0.05], [-0.22, -0.08], [-0.2, -0.3]]);
      body.line(p.cloth2, 0.026, [-0.24, -0.31], [0, -0.285], [0.24, -0.31]);
      body.box(light(look, p.cloth, 0.3), -0.08, -0.24, 0.16, 0.11, 0.025, 0.014);
    } else if (wears('band')) {
      body.poly(p.cloth, [[-0.27, -0.3], [0.27, -0.3], [0.26, -0.14], [-0.26, -0.14]]);
      body.lines(p.cloth2, 0.018, [-0.18, -0.06, 0.06, 0.18].map((x): [Dot, Dot] => [[x, -0.29], [x, -0.15]]));
    }
    drawHead(body, p, mood, 0, -0.74, nod);
    if (wears('scarf')) {
      body.limb(p.cloth2, [[-0.18, -0.55], [0, -0.505], [0.18, -0.55]], [0.035, 0.045, 0.035]);
      body.blob(p.cloth2, [[0.09, -0.52], [0.16, -0.5], [0.23, -0.36], [0.12, -0.34]]);
      body.ball(p.cloth2, 0.1, -0.52, 0.04, 0.036);
    }
    if (wears('hat')) body.at(0, -0.88, 1, (hat) => {
      hat.poly(p.straw, [[-0.42, 0.03], [-0.2, -0.13], [0, -0.26], [0.2, -0.13], [0.42, 0.03], [0.2, 0.075], [-0.2, 0.075]]);
      hat.lines(deep(look, p.straw, 0.35), 0.012, [-0.28, -0.14, 0, 0.14, 0.28].map((x): [Dot, Dot] => [[0, -0.24], [x, 0.06]]));
      hat.curve(deep(look, p.straw, 0.35), 0.012, [[-0.21, -0.08], [0, -0.03], [0.21, -0.08]]);
      hat.line(p.gleam, 0.026, [-0.38, 0.005], [-0.2, -0.13], [0, -0.255], [0.2, -0.13], [0.38, 0.005]);
    }, nod);
    else if (wears('leaf')) drawLeaf(body, p.leaf, nod * 0.25, -0.955, nod, 0.2);
    pose.hold?.(body, p);
    for (const [k, hand] of hands.entries()) {
      const s = k ? 1 : -1;
      const shoulder: Dot = [s * 0.2, -0.46];
      const reach = Math.hypot(hand[0] - shoulder[0], hand[1] - shoulder[1]);
      const bend = Math.max(0.02, 0.15 - reach * 0.32);
      body.limb(wears('coat') ? p.cloth : p.dark, [shoulder, [(shoulder[0] + hand[0]) / 2 + s * bend, (shoulder[1] + hand[1]) / 2 + bend * 0.7], hand], [0.062, 0.055, 0.045]);
      body.ball(p.dark, ...hand, 0.05, 0.05);
    }
    pose.after?.(body, p);
  }, lean);
}

// ── What they do ─────────

const beats = (pen: Pen, p: Paint, x: number, y: number) => {
  for (const s of [-1, 1]) for (const r of [0.31, 0.38]) pen.arc(p.gold, 0.02, x, y, r, s > 0 ? -0.45 : Math.PI - 0.45, s > 0 ? 0.45 : Math.PI + 0.45);
};

function drawFan(pen: Pen, color: string, second: string, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (fan) => {
    fan.form(color, (c) => {
      c.moveTo(0, 0.03);
      for (let k = 0; k <= 8; k++) c.lineTo(...polar(0, 0, k % 2 ? 0.2 : 0.215, -Math.PI * 0.88 + k * Math.PI * 0.095));
      c.closePath();
    });
    fan.arc(second, 0.045, 0, 0, 0.13, -Math.PI * 0.87, -Math.PI * 0.13);
    fan.lines(deep(fan.look, color, 0.4), 0.01, [1, 3, 5, 7].map((k): [Dot, Dot] => [[0, 0.02], polar(0, 0, 0.2, -Math.PI * 0.88 + k * Math.PI * 0.095)]));
  }, turn);
}

function drawBowl(pen: Pen, p: Paint, x: number, y: number, s: number) {
  pen.at(x, y, s, (bowl) => {
    bowl.form(p.red, (c) => {
      c.arc(0, 0, 0.13, 0, Math.PI);
      c.closePath();
    });
    bowl.box(p.red, -0.05, 0.11, 0.1, 0.035, 0.01);
    bowl.ball(p.cream, 0, 0, 0.13, 0.032);
    bowl.dots(p.gold, 0.02, [[-0.05, 0], [0.04, -0.005]]);
    bowl.curve(withAlpha(bowl.look.pale, 0.7), 0.018, [[-0.03, -0.07], [0.01, -0.12], [-0.03, -0.17], [0.01, -0.23]]);
  });
}

const POSES: readonly Pose[] = [
  {
    // Drums on its own belly
    hands: [[-0.13, -0.27], [0.3, -0.42]],
    mood: 'happy',
    after: (pen, p) => beats(pen, p, 0, -0.26),
  },
  {
    // Dances with both arms to one side
    hands: [[-0.1, -0.98], [0.4, -0.94]],
    mood: 'sing',
    kick: 1,
    lean: -0.12,
    nod: -0.1,
  },
  {
    hands: [[-0.42, -0.66], [0.4, -0.8]],
    mood: 'happy',
    kick: -1,
    lean: 0.1,
    after: (pen, p) => {
      drawFan(pen, p.cloth2, p.gold, -0.44, -0.67, -0.5);
      drawFan(pen, p.cloth2, p.gold, 0.42, -0.82, 0.5);
    },
  },
  {
    // A bamboo flute
    hands: [[0.12, -0.6], [0.33, -0.58]],
    mood: 'asleep',
    nod: 0.08,
    after: (pen, p) => {
      pen.limb(p.gold, [[-0.06, -0.62], [0.46, -0.59]], [0.02, 0.02]);
      pen.dots(p.wood, 0.01, [[0.17, -0.61], [0.23, -0.605], [0.29, -0.6]]);
      for (const [x, y] of [[0.52, -0.74], [0.62, -0.87]]) pen.arc(p.gold, 0.02, x, y, 0.045, -0.4, 3.6);
    },
  },
  {
    // A drum with a handle
    hands: [[-0.33, -0.44], [0.24, -0.56]],
    mood: 'sing',
    after: (pen, p) => {
      pen.line(p.wood, 0.04, [-0.33, -0.36], [-0.33, -0.55]);
      pen.ball(p.red, -0.33, -0.7, 0.16, 0.16);
      pen.ball(p.paper, -0.33, -0.7, 0.125, 0.125, 0, 0.012);
      drawLeaf(pen, p.leaf, -0.31, -0.62, 0.3, 0.16);
      pen.line(p.wood, 0.03, [0.28, -0.52], [-0.12, -0.72]);
      pen.ball(p.cream, -0.13, -0.725, 0.03, 0.03, 0, 0.012);
    },
  },
  {
    // Soup
    hands: [[-0.16, -0.4], [0.22, -0.52]],
    mood: 'open',
    after: (pen, p) => {
      drawBowl(pen, p, -0.1, -0.47, 1);
      pen.lines(p.wood, 0.016, [[[0.25, -0.55], [-0.05, -0.49]], [[0.25, -0.52], [-0.05, -0.465]]]);
    },
  },
  {
    // Dumplings for the moon
    hands: [[-0.25, -0.36], [0.25, -0.36]],
    mood: 'open',
    hold: (pen, p) => {
      for (const [x, y] of [[-0.12, -0.44], [0, -0.44], [0.12, -0.44], [-0.06, -0.53], [0.06, -0.53], [0, -0.615]]) pen.ball(p.paper, x, y, 0.062, 0.056, 0, 0.016);
      pen.poly(p.wood, [[-0.26, -0.39], [0.26, -0.39], [0.23, -0.33], [-0.23, -0.33]]);
    },
  },
  {
    // Upside down on its paws
    hands: [[-0.2, -0.9], [0.2, -0.9]],
    mood: 'happy',
  },
  {
    // Three strings and a big pick
    hands: [[-0.36, -0.56], [0.12, -0.28]],
    mood: 'asleep',
    nod: -0.08,
    hold: (pen, p) => pen.at(0.04, -0.27, 1, (own) => {
      own.line(deep(own.look, p.wood, 0.5), 0.05, [-0.08, 0], [-0.55, 0]);
      own.box(p.wood, -0.1, -0.12, 0.25, 0.24, 0.05);
      own.flat(p.paper, -0.075, -0.095, 0.2, 0.19, 0.03);
      own.lines(p.gold, 0.008, [-0.016, 0, 0.016].map((y): [Dot, Dot] => [[-0.54, y], [0.1, y]]));
      own.lines(p.wood, 0.028, [-0.05, 0.05].map((y): [Dot, Dot] => [[-0.52, 0], [-0.52, y]]));
    }, 0.6),
    after: (pen, p) => pen.poly(p.cream, [[0.12, -0.25], [0.03, -0.31], [0.06, -0.22]]),
  },
  {
    // Full and asleep, one paw on the belly
    hands: [[-0.1, -0.24], [0.13, -0.21]],
    mood: 'asleep',
    nod: 0.22,
    after: (pen, p) => {
      pen.disc(pen.look.ink, 0.14, -0.66, 0.066);
      pen.disc(light(pen.look, p.cloth2, 0.75), 0.14, -0.66, 0.054);
      pen.disc(pen.look.pale, 0.12, -0.68, 0.014);
    },
  },
  {
    // Claps and calls
    hands: [[-0.06, -0.47], [0.07, -0.46]],
    mood: 'sing',
    lean: 0.06,
    after: (pen, p) => pen.lines(p.gold, 0.02, [[[-0.14, -0.38], [-0.21, -0.32]], [[0, -0.36], [0, -0.28]], [[0.15, -0.37], [0.22, -0.31]]]),
  },
  {
    // Tea from a bottle gourd
    hands: [[-0.27, -0.42], [0.29, -0.6]],
    mood: 'happy',
    after: (pen, p) => {
      pen.at(0.27, -0.7, 1, (gourd) => {
        gourd.limb(p.gold, [[0.12, 0.05], [0.0, 0.0], [-0.13, -0.03]], [0.1, 0.045, 0.062]);
        gourd.line(p.red, 0.028, [0.02, 0.055], [0.0, -0.05]);
        gourd.ball(p.wood, -0.21, -0.045, 0.025, 0.02);
      }, 0.5);
      pen.line(light(pen.look, p.cloth2, 0.7), 0.014, [0.05, -0.79], [-0.24, -0.53]);
      pen.poly(p.paper, [[-0.33, -0.53], [-0.17, -0.53], [-0.2, -0.43], [-0.3, -0.43]]);
    },
  },
];
const HANDSTAND = 7;

// ── What they turn into. A tail, paws or a nose always stay behind. ─────────

function drawPuff(pen: Pen, color: string) {
  for (const [x, y, r] of [[-0.4, -0.08, 0.13], [-0.27, -0.02, 0.1], [0.4, -0.07, 0.12], [0.28, -0.01, 0.09], [-0.47, -0.3, 0.06], [0.48, -0.32, 0.07]]) {
    pen.disc(withAlpha(color, 0.75), x, y, r, r * 0.8);
    pen.arc(withAlpha(pen.look.ink, 0.25), 0.012, x, y, r * 0.6, 0.4, 2.6);
  }
}

type Trick = (pen: Pen, p: Paint, mood: Mood) => void;

const TRICKS: readonly Trick[] = [
  // An iron kettle with a tail and paws
  (pen, p, mood) => {
    drawTail(pen, p, 0.26, -0.24, 1, 0.95);
    for (const [x, s] of [[-0.22, -1], [0.22, 1], [-0.08, -1], [0.09, 1]]) {
      pen.limb(p.dark, [[x, -0.14], [x + s * 0.02, -0.03]], [0.06, 0.052]);
      pen.ball(p.dark, x + s * 0.04, -0.02, 0.07, 0.036);
    }
    pen.arc(deep(pen.look, p.iron, 0.5), 0.06, 0, -0.42, 0.33, Math.PI * 1.08, Math.PI * 1.92);
    pen.ball(p.iron, 0, -0.32, 0.38, 0.27);
    pen.dots(light(pen.look, p.iron, 0.3), 0.017, [-0.28, -0.19, -0.095, 0, 0.095, 0.19, 0.28].flatMap((x): Dot[] => [[x, -0.14 - x * x * 0.4], [x * 0.9 + 0.045, -0.19 - x * x * 0.4]]));
    pen.arc(p.gleam, 0.03, 0, -0.32, 0.31, Math.PI * 1.15, Math.PI * 1.5);
    drawHead(pen, p, mood, -0.22, -0.53, -0.1);
    pen.blob(light(pen.look, p.iron, 0.12), [[0.02, -0.565], [0.16, -0.61], [0.3, -0.55], [0.28, -0.51], [0.05, -0.52]]);
    pen.ball(p.gold, 0.16, -0.63, 0.035, 0.032);
    drawLeaf(pen, p.leaf, -0.25, -0.74, -0.15, 0.2);
    for (const x of [0.32, 0.41]) pen.curve(withAlpha(pen.look.pale, 0.65), 0.028, [[x, -0.66], [x + 0.05, -0.76], [x - 0.02, -0.86], [x + 0.04, -0.97]]);
  },
  // A paper lantern with a nose
  (pen, p, mood) => {
    drawTail(pen, p, 0.2, -0.2, 1, 0.95);
    pen.disc(withAlpha(p.gold, 0.2), 0, -0.48, 0.6, 0.6);
    for (const s of [-1, 1]) {
      pen.limb(p.dark, [[s * 0.1, -0.14], [s * 0.12, -0.03]], [0.055, 0.05]);
      pen.ball(p.dark, s * 0.15, -0.02, 0.08, 0.04);
      pen.limb(p.dark, [[s * 0.28, -0.46], [s * 0.41, -0.52], [s * 0.45, -0.67]], [0.045, 0.045, 0.045]);
    }
    const shade = light(pen.look, p.gold, 0.25);
    pen.blob(shade, [[-0.17, -0.83], [0.17, -0.83], [0.31, -0.62], [0.32, -0.4], [0.17, -0.16], [-0.17, -0.16], [-0.32, -0.4], [-0.31, -0.62]]);
    pen.stroke(deep(pen.look, shade, 0.4), 0.012, (c) => {
      for (const [y, w] of [[-0.74, 0.25], [-0.65, 0.3], [-0.35, 0.31], [-0.26, 0.26]]) {
        c.moveTo(-w, y);
        c.quadraticCurveTo(0, y + 0.035, w, y);
      }
    });
    for (const y of [-0.87, -0.17]) pen.box(p.wood, -0.18, y, 0.36, 0.07, 0.02);
    pen.at(0, -0.53, 1.02, (face) => drawFace(face, p, mood, true));
    for (const s of [-1, 1]) pen.ball(p.dark, s * 0.17, -0.91, 0.065, 0.07);
    drawLeaf(pen, p.leaf, 0, -0.9, 0.1, 0.2);
  },
  // An umbrella on one leg
  (pen, p, mood) => {
    drawTail(pen, p, 0.12, -0.32, 1, 0.9);
    pen.limb(p.dark, [[0, -0.34], [0.02, -0.14], [0, -0.06]], [0.055, 0.05, 0.045]);
    // A wooden clog
    pen.box(p.wood, -0.13, -0.065, 0.28, 0.045, 0.015);
    for (const x of [-0.08, 0.06]) pen.box(p.wood, x, -0.03, 0.045, 0.045, 0.005);
    pen.poly(p.cloth, [[0, -1.12], [0.17, -0.86], [0.35, -0.42], [0.21, -0.36], [0.07, -0.41], [-0.07, -0.36], [-0.21, -0.41], [-0.35, -0.42], [-0.17, -0.86]]);
    for (const [a, b] of [[-0.28, -0.14], [0.0, 0.14]]) pen.facet(light(pen.look, p.cloth, 0.22), [0, -1.1], [a, -0.41], [b, -0.385]);
    pen.lines(deep(pen.look, p.cloth, 0.5), 0.012, [-0.21, -0.07, 0.07, 0.21].map((x): [Dot, Dot] => [[0, -1.1], [x, -0.385]]));
    pen.line(p.gleam, 0.026, [-0.33, -0.45], [-0.17, -0.86], [0, -1.1]);
    pen.line(p.wood, 0.05, [0, -1.1], [0, -1.18]);
    pen.ball(p.cream, 0, -0.62, 0.215, 0.165, 0, 0.014);
    pen.at(0, -0.65, 0.92, (face) => drawFace(face, p, mood, true));
    for (const s of [-1, 1]) {
      pen.limb(p.dark, [[s * 0.24, -0.56], [s * 0.4, -0.62], [s * 0.46, -0.76]], [0.04, 0.042, 0.042]);
      pen.ball(p.dark, s * 0.13, -0.97, 0.06, 0.065);
    }
    drawLeaf(pen, p.leaf, 0.1, -1.05, 0.5, 0.18);
  },
  // A second moon, not quite round
  (pen, p, mood) => {
    drawTail(pen, p, 0.26, -0.2, 1);
    pen.disc(withAlpha(p.gold, 0.18), 0, -0.44, 0.58);
    for (const s of [-1, 1]) {
      pen.ball(p.dark, s * 0.24, -0.79, 0.08, 0.085);
      pen.ball(p.dark, s * 0.17, -0.03, 0.09, 0.045);
    }
    const shine = light(pen.look, p.gold, 0.5);
    pen.ball(shine, 0, -0.44, 0.385, 0.385);
    pen.dots(deep(pen.look, shine, 0.12), 0.045, [[-0.24, -0.62], [0.22, -0.24], [-0.14, -0.2]]);
    pen.dots(deep(pen.look, shine, 0.12), 0.028, [[0.26, -0.58], [-0.27, -0.35], [0.05, -0.72]]);
    pen.at(0, -0.46, 1.12, (face) => drawFace(face, p, mood, true));
    drawLeaf(pen, p.leaf, 0.02, -0.81, 0.15, 0.2);
  },
  // A drum that beats itself
  (pen, p, mood) => {
    drawTail(pen, p, 0.26, -0.24, 1);
    for (const s of [-1, 1]) {
      pen.ball(p.dark, s * 0.17, -0.03, 0.09, 0.045);
      pen.ball(p.dark, s * 0.23, -0.76, 0.075, 0.08);
    }
    pen.blob(p.red, [[-0.3, -0.74], [0.3, -0.74], [0.39, -0.42], [0.3, -0.08], [-0.3, -0.08], [-0.39, -0.42]]);
    pen.ball(p.paper, 0, -0.42, 0.295, 0.31);
    pen.dots(p.gold, 0.022, Array.from({ length: 14 }, (_, k) => polar(0, -0.42, 0.335, k * 0.449)));
    pen.at(0, -0.44, 1, (face) => drawFace(face, p, mood, true));
    for (const s of [-1, 1]) {
      pen.line(p.wood, 0.035, [s * 0.5, -0.86], [s * 0.18, -0.68]);
      pen.limb(p.dark, [[s * 0.35, -0.42], [s * 0.51, -0.56], [s * 0.45, -0.8]], [0.042, 0.042, 0.045]);
    }
    drawLeaf(pen, p.leaf, 0, -0.74, -0.1, 0.2);
  },
  // A toadstool that forgot its ears
  (pen, p, mood) => {
    drawTail(pen, p, 0.16, -0.14, 1);
    pen.blob(p.cream, [[-0.17, -0.5], [0.17, -0.5], [0.2, -0.2], [0.24, -0.02], [-0.24, -0.02], [-0.2, -0.2]]);
    pen.at(0, -0.29, 0.86, (face) => drawFace(face, p, mood, true));
    for (const s of [-1, 1]) pen.ball(p.dark, s * 0.26, -0.86, 0.08, 0.085);
    pen.blob(p.cloth2, [[-0.46, -0.48], [-0.38, -0.74], [-0.16, -0.9], [0.16, -0.9], [0.38, -0.74], [0.46, -0.48], [0.2, -0.43], [-0.2, -0.43]]);
    pen.dots(p.paper, 0.052, [[-0.28, -0.63], [0.02, -0.78], [0.29, -0.6], [-0.03, -0.55]]);
    pen.curve(p.gleam, 0.026, [[-0.4, -0.66], [-0.17, -0.87], [0.16, -0.87], [0.38, -0.7]]);
    drawLeaf(pen, p.leaf, 0, -0.88, 0.2, 0.2);
  },
];

// ── Pampas grass, the pot and what else belongs to the night ─────────

function drawPampas(pen: Pen, stem: string, plume: string, shine: string, x: number, y: number, h: number, lean: number) {
  const tip: Dot = [x + lean * h, y - h];
  const bend: Dot = [x + lean * h * 0.25, y - h * 0.62];
  pen.stroke(stem, 0.0055, (c) => {
    c.moveTo(x, y);
    c.quadraticCurveTo(...bend, ...tip);
    for (const [t, s] of [[0.2, -1], [0.34, 1], [0.48, -1]]) {
      const from = between([x, y], bend, t);
      c.moveTo(...from);
      c.quadraticCurveTo(from[0] + s * h * 0.12, from[1] - h * 0.26, from[0] + s * h * 0.27, from[1] - h * 0.12);
    }
  });
  const s = Math.sign(lean) || 1;
  // A sheaf of soft hairs that hangs over to the side the wind blows
  for (const [color, w, first] of [[plume, 0.0072, 0], [shine, 0.003, 0.5]] as const) pen.stroke(color, w, (c) => {
    for (let k = first; k < 8; k++) {
      const from = between(bend, tip, 0.35 + (k % 4) * 0.16);
      const a = -Math.PI / 2 + s * (0.12 + k * 0.2);
      const long = h * (0.4 - k * 0.014);
      const top: Dot = [from[0] + Math.cos(a - s * 0.35) * long * 0.62, from[1] + Math.sin(a - s * 0.35) * long * 0.62];
      c.moveTo(...from);
      c.quadraticCurveTo(...top, from[0] + Math.cos(a + s * 0.16) * long, from[1] + Math.sin(a + s * 0.16) * long);
    }
  });
}

function drawPot(pen: Pen, p: Paint, glow: string) {
  const { look } = pen;
  pen.disc(withAlpha(glow, 0.2), 0, -0.1, 0.95, 0.4);
  pen.disc(withAlpha(glow, 0.25), 0, -0.08, 0.6, 0.26);
  for (const [x, y, a] of [[-0.18, 0.02, 0.3], [0.18, 0.02, -0.3], [0, 0.05, 0]]) pen.at(x, y, 1, (log) => {
    log.box(p.wood, -0.26, -0.04, 0.52, 0.085, 0.04);
    log.ball(light(look, p.wood, 0.4), 0.24, 0, 0.03, 0.042, 0, 0.014);
  }, a);
  for (const [x, h, w] of [[-0.28, 0.25, 0.09], [0.28, 0.24, 0.09], [-0.13, 0.31, 0.1], [0.14, 0.3, 0.1], [0, 0.35, 0.11]]) {
    pen.blob(p.red, [[x - w, -0.01], [x - w * 0.7, -h * 0.5], [x + w * 0.1, -h], [x + w * 0.75, -h * 0.45], [x + w, -0.01]], 0.012);
    pen.blob(glow, [[x - w * 0.5, 0], [x - w * 0.2, -h * 0.4], [x + w * 0.1, -h * 0.62], [x + w * 0.5, 0]], 0);
  }
  pen.blob(p.iron, [[-0.46, -0.6], [-0.5, -0.4], [-0.36, -0.16], [0, -0.1], [0.36, -0.16], [0.5, -0.4], [0.46, -0.6]]);
  pen.blob(withAlpha(glow, 0.3), [[-0.4, -0.24], [0, -0.17], [0.4, -0.24], [0.3, -0.14], [0, -0.1], [-0.3, -0.14]], 0);
  pen.arc(p.gleam, 0.026, 0, -0.44, 0.42, Math.PI * 0.86, Math.PI * 1.12);
  pen.ball(light(look, p.iron, 0.16), 0, -0.6, 0.52, 0.115);
  pen.ball(lerpColor(p.gold, p.wood, 0.3), 0, -0.595, 0.44, 0.082, 0, 0.014);
  // Radish, carrot, leek and tofu
  for (const [x, y] of [[-0.25, -0.61], [0.08, -0.57], [0.28, -0.615]]) pen.ball(p.cream, x, y, 0.062, 0.03, 0, 0.012);
  for (const [x, y] of [[-0.09, -0.62], [0.17, -0.6]]) pen.ball(p.red, x, y, 0.042, 0.022, 0, 0.012);
  pen.dots(p.leaf, 0.018, [[-0.17, -0.565], [0.0, -0.625], [-0.31, -0.585], [0.22, -0.565]]);
  for (const s of [-1, 1]) pen.arc(p.iron, 0.045, s * 0.53, -0.56, 0.06, 0, TAU);
}

function drawSteam(pen: Pen, color: string) {
  for (const [x, s] of [[-0.24, 1], [0.03, -1], [0.27, 1]]) pen.limb(color, [[x, -0.66], [x + s * 0.09, -0.86], [x - s * 0.05, -1.04], [x + s * 0.08, -1.24], [x, -1.42]], [0.02, 0.045, 0.05, 0.035, 0.008], 0);
}

function drawCloud(pen: Pen, color: string, edge: string, x: number, y: number, w: number, layers: number, turn: number) {
  // Long bands with round ends, as in old picture scrolls
  const bands = Array.from({ length: layers }, (_, k) => {
    const wide = w * (1 - Math.abs(k - (layers - 1) * 0.45) * 0.24);
    return [x + Math.sin(turn * 9 + k * 2.4) * w * 0.26 - wide / 2, y + k * 0.026, wide] as const;
  });
  const trace = (c: Ctx) => {
    for (const [bx, by, wide] of bands) c.roundRect(bx, by, wide, 0.0275, 0.0137);
  };
  pen.form(color, trace, 0);
  pen.stroke(edge, 0.0028, (c) => {
    for (const [k, [bx, by, wide]] of bands.entries()) {
      const from = bx + wide * (k ? 0.68 : 0.08);
      c.moveTo(from, by);
      c.lineTo(bx + wide - 0.014, by);
      c.arc(bx + wide - 0.0137, by + 0.0137, 0.0137, -Math.PI / 2, Math.PI / 2);
    }
  });
}

const COLUMN = 0.255;
const ROW = 0.262;

// scheme-mode: tonal — always a moonlit night between the darkest and the lightest palette colour, coats and scarves bring the bright ones
export const tanukiMoonParty: PatternGenerator = {
  name: 'tanuki-moon-party',
  displayName: 'Tanuki Moon Party',
  description:
    'Under a full moon, tanuki in straw hats, scarves and aprons drum on their bellies and dance around a pot of soup. With a leaf on the head some have become kettles, lanterns and umbrellas, but tails and noses give them away.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const partySize = getParam(options, paramDefs, 'partySize');
    const tricks = getParam(options, paramDefs, 'tricks');
    const moonlight = getParam(options, paramDefs, 'moonlight');

    const look = lookOf(bg, fgColors);
    const { brights, single } = look;
    const place = forkPlaces(rand);
    const [skyRoll, moonRoll, moonRise, startRoll, potRoll, trickTurn, colorTurn, windRoll, rowRoll, slopeRoll] = rolls(forkRand(rand), 10);
    const blue = single ? brights[0] : nearestHue(brights, skyRoll < 0.6 ? 225 : 195);
    const green = single ? brights[0] : nearestHue(brights, 130);
    const brown = single ? brights[1] : lerpColor(nearestHue(brights, 38), nearestHue(brights, 14), 0.42);
    const glow = light(look, near(look, 46, 0.84), 0.2);
    const moonColor = light(look, near(look, 48, 0.92), 0.6);
    const cloths = withoutColor(brights, brown);

    const { width, height } = enterVisibleFrame(ctx, options);
    const [overX, overY] = [(options.width - width) / 2, (options.height - height) / 2];
    const unit = Math.min(height, width / 1.3) / (granularity > 1 ? granularity ** 0.68 : granularity);
    ctx.save();
    ctx.beginPath();
    ctx.rect(-overX, -overY, options.width, options.height);
    ctx.clip();
    const [wide, tall] = [width / unit, height / unit];
    const [farX, farY] = [overX / unit, overY / unit];
    ctx.scale(unit, unit);
    ctx.translate(wide / 2, 0);
    const half = wide / 2 + farX;
    const pen = new Pen(ctx, look, unit, 0.006);

    // ── Rows of ground, the last one is the crest of a hill below the moon
    const front = tall - 0.062;
    const skyShare = Math.max(0.39, tall * 0.27);
    const count = Math.max(2, Math.floor((front - skyShare) / ROW) + 1);
    const groundOf = (k: number) => front - k * ROW;
    const crest = groundOf(count - 1);
    const day = moonlight * 0.14;

    const sky = ctx.createLinearGradient(0, 0, 0, crest + 0.1);
    sky.addColorStop(0, toned(look, blue, 0.1 + day * 0.5));
    sky.addColorStop(1, toned(look, blue, 0.26 + day));
    ctx.fillStyle = sky;
    ctx.fillRect(-half, -farY, half * 2, tall + farY * 2);
    const starGap = 0.12;
    const stars: [Dot[], Dot[]] = [[], []];
    for (let j = -Math.ceil(farY / starGap) - 1; j * starGap < crest; j++) for (let i = -Math.ceil(half / starGap); i <= half / starGap; i++) {
      const [dx, dy, there] = rolls(place(1, i, j), 3);
      if (there < 0.75) stars[there < 0.16 ? 1 : 0].push([(i + dx) * starGap, (j + dy) * starGap]);
    }
    pen.dots(withAlpha(look.pale, 0.7), 0.0024, stars[0]);
    pen.dots(look.pale, 0.0046, stars[1]);

    const moonR = Math.min(crest * 0.43, wide * 0.2);
    const moon: Dot = [(moonRoll - 0.5) * wide * 0.62, crest * (0.44 + moonRise * 0.1)];
    for (const [r, a] of [[2.5, 0.07], [1.9, 0.09], [1.42, 0.13]]) pen.disc(withAlpha(moonColor, a * (0.25 + moonlight * 1.1)), ...moon, moonR * r);
    pen.disc(lerpColor(moonColor, toned(look, blue, 0.5), (1 - moonlight) * 0.4), ...moon, moonR);
    pen.clip((c) => c.arc(...moon, moonR, 0, TAU), () => {
      // Grey seas
      for (const [x, y, r] of [[-0.35, -0.25, 0.3], [-0.05, -0.42, 0.2], [0.3, -0.1, 0.26], [0.1, 0.3, 0.22], [-0.42, 0.3, 0.16], [0.48, 0.32, 0.12]]) pen.disc(withAlpha(toned(look, brown, 0.6), 0.16), moon[0] + x * moonR, moon[1] + y * moonR, r * moonR, r * moonR * 0.86);
    });
    const cloudColor = lerpColor(toned(look, blue, 0.44 + day), look.pale, 0.12);
    const cloudGap = 0.62;
    for (let i = -Math.ceil(half / cloudGap) - 1; i <= half / cloudGap + 1; i++) for (const layer of [0, 1]) {
      const [dx, dy, w, turn] = rolls(place(2, i, layer), 4);
      const y = crest * (layer ? 0.62 : 0.1) + dy * crest * 0.22;
      drawCloud(pen, withAlpha(cloudColor, 0.82), withAlpha(look.pale, 0.25 + moonlight * 0.4), (i + dx) * cloudGap, y, 0.26 + w * 0.3, 2 + Math.floor(turn * 3), turn);
    }

    // ── Pots stand in every third row, each with its own ring of dancers
    const potRow = Math.floor(rowRoll * 3) % Math.min(3, count);
    const isPot = (k: number) => k % 3 === potRow;
    const LAP = 1.75;
    const potAt = (k: number, x: number) => {
      const shift = (potRoll - 0.5) * Math.max(0.3, wide - 1.1) + (k > 2 ? k * 0.41 : 0);
      return Math.round((x - shift) / LAP) * LAP + shift;
    };
    const groundTone = (level: number) => toned(look, lerpColor(green, blue, 0.42), level + day * 0.8);
    const wind = windRoll < 0.5 ? -1 : 1;
    const paintAt = (level: number, c1: number, c2: number): Paint => {
      const cloth = toned(look, cloths[Math.floor(c1 * cloths.length) % cloths.length] ?? blue, level + 0.12);
      return {
        fur: toned(look, brown, level + 0.08 + (c2 - 0.5) * 0.1),
        dark: toned(look, brown, 0.13 + level * 0.14),
        cream: lerpColor(toned(look, lerpColor(brown, near(look, 44, 0.7), 0.5), level + 0.42), look.pale, 0.25),
        straw: toned(look, near(look, 44, 0.7), level + 0.34),
        leaf: toned(look, lerpColor(green, near(look, 80, 0.6), 0.3), level + 0.16),
        red: near(look, 8, level + 0.1),
        gold: near(look, 46, level + 0.38),
        paper: lerpColor(near(look, 44, level + 0.5), look.pale, 0.55),
        wood: toned(look, brown, level + 0.16),
        iron: toned(look, lerpColor(blue, brown, 0.4), 0.2 + level * 0.12),
        cloth,
        cloth2: distinct(cloth, [toned(look, cloths[Math.floor(c2 * cloths.length + 1) % cloths.length] ?? green, level + 0.3), look.pale], 80),
        gleam: withAlpha(moonColor, moonlight * 0.75),
      };
    };
    const kinds = Math.floor(startRoll * POSES.length);
    const firstTrick = Math.floor(trickTurn * TRICKS.length);
    const wears: readonly (readonly [Wear, Wear])[] = [['hat', 'scarf'], ['apron', 'none'], ['coat', 'none'], ['scarf', 'leaf'], ['hat', 'coat'], ['band', 'leaf'], ['scarf', 'none'], ['hat', 'apron'], ['coat', 'leaf'], ['band', 'hat']];

    interface Guest {
      y: number;
      draw: () => void;
    }
    /** `n` runs along the row, so neighbours never do or wear the same */
    const guest = (x: number, y: number, size: number, k: number, n: number, warmth: number, dances: boolean, own: Rand): Guest => {
      const [trickRoll, c1, c2, moodRoll, mirror, wobble] = rolls(own, 6);
      const level = 0.29 + day * 0.7 + warmth * 0.14;
      const p = paintAt(level, (c1 + colorTurn + n * 0.37) % 1, c2);
      return {
        y,
        draw: () => {
          pen.disc(withAlpha(look.ink, 0.34), x, y, size * 0.36, size * 0.055);
          const step = Math.abs(n * 5 + k * 3);
          if (trickRoll < tricks * (dances ? 0.22 : 0.62)) {
            pen.at(x, y, size * 1.02, (own2) => {
              TRICKS[(firstTrick + Math.abs(n) + k * 2) % TRICKS.length](own2, p, moodRoll < 0.4 ? 'happy' : moodRoll < 0.8 ? 'open' : 'sing');
              if (moodRoll > 0.45) drawPuff(own2, light(look, cloudColor, 0.35));
            }, (wobble - 0.5) * 0.12, mirror < 0.5, 0.02);
            return;
          }
          const index = dances ? [1, 2, 10, 1, 0, 2, 4][step % 7] : (kinds + step) % POSES.length;
          const pose = POSES[index];
          const [first, second] = wears[(step + Math.floor(c2 * 3)) % wears.length];
          if (index === HANDSTAND) pen.at(x, y - size * 1.0, size, (own2) => drawTanuki(own2, p, pose, first === 'hat' ? 'coat' : first, 'none'), Math.PI + (wobble - 0.5) * 0.2, mirror < 0.5, 0.02);
          else pen.at(x, y, size, (own2) => drawTanuki(own2, p, pose, first, second), (wobble - 0.5) * 0.08, mirror < 0.5, 0.02);
        },
      };
    };

    const columns = Math.ceil((half + 0.2) / COLUMN) + 1;
    for (let k = count - 1; k >= 0; k--) {
      const y = groundOf(k);
      const [a, b] = rolls(place(3, k), 2);
      const back = k === count - 1;
      const swell = back ? 0.022 : 0.012;
      // The hill falls to one side, or to both
      const slope = (x: number) => (slopeRoll < 0.34 ? (x * x) / wide - wide * 0.06 : slopeRoll < 0.67 ? x * 0.5 : -x * 0.5) * (back ? 0.13 : 0.07);
      const top = (x: number) => y - 0.02 + slope(x) + Math.sin(x * 2.3 + a * TAU) * swell + Math.sin(x * 5.9 + b * TAU) * 0.006;
      // Pampas grass stands behind the guests, high along the crest and lower in front
      const gap = back ? 0.05 : 0.085;
      for (let i = -Math.ceil(half / gap) - 1; i <= half / gap + 1; i++) {
        const [dx, h, lean, there] = rolls(place(4, k, i), 4);
        const x = (i + dx) * gap;
        const edge = clamp01((Math.abs(x) / (wide / 2) - 0.45) / 0.5);
        if (there > (back ? 0.5 + edge * 0.5 : 0.42)) continue;
        const tone = back ? 0.62 : 0.52;
        drawPampas(pen, groundTone(0.34), toned(look, near(look, 40, 0.7), tone + day), withAlpha(moonColor, 0.35 + moonlight * 0.5), x, top(x) + 0.03, (back ? 0.13 + edge * 0.13 : 0.12) + h * 0.08, wind * (0.12 + lean * 0.3));
      }
      const ground = groundTone(0.19 + 0.035 * Math.min(2, k));
      pen.form(ground, (c) => {
        for (let x = -half - 0.05; x <= half + 0.05; x += 0.04) c.lineTo(x, top(x));
        c.lineTo(half + 0.05, tall + farY + 0.1);
        c.lineTo(-half - 0.05, tall + farY + 0.1);
        c.closePath();
      }, 0);
      pen.stroke(withAlpha(moonColor, 0.12 + moonlight * 0.4), 0.004, (c) => {
        for (let x = -half - 0.05; x <= half + 0.05; x += 0.04) c.lineTo(x, top(x));
      });
      const tuft = 0.05;
      const blades: [Dot, Dot][] = [];
      const petals: Dot[] = [];
      for (let i = -Math.ceil(half / tuft); i <= half / tuft; i++) for (const layer of [0, 1, 2]) {
        const [dx, dy, lean, kind] = rolls(place(5, k, i, layer), 4);
        const [x, gy] = [(i + dx) * tuft, y + 0.02 + slope((i + dx) * tuft) + (layer + dy) * (ROW / 3)];
        if (kind < 0.6) for (const s of [-1, 0, 1]) blades.push([[x + s * 0.004, gy], [x + s * 0.011 + lean * 0.006 * wind, gy - 0.016 - (s ? 0 : 0.006)]]);
        else if (kind < 0.72) petals.push([x, gy]);
      }
      pen.lines(groundTone(0.34), 0.0042, blades);
      pen.dots(toned(look, nearestHue(brights, 275), 0.56 + day), 0.006, petals.flatMap(([x, gy]) => Array.from({ length: 5 }, (_, n) => polar(x, gy, 0.0075, n * 1.257))));
      pen.dots(glow, 0.0045, petals);

      const guests: Guest[] = [];
      for (let i = -columns; i <= columns; i++) {
        const own = place(6, k, i);
        const [dx, dy, size, there] = rolls(own, 4);
        const x = (i + (k % 2) * 0.5) * COLUMN + (dx - 0.5) * 0.05;
        const pot = isPot(k) ? potAt(k, x) : undefined;
        if (pot !== undefined && Math.abs(x - pot) < 0.53) continue;
        // The row in front leaves the pot free
        const beyond = isPot(k + 1) && k + 1 < count ? potAt(k + 1, x) : undefined;
        if (beyond !== undefined && Math.abs(x - beyond) < 0.16) continue;
        if (there > partySize * 1.03) {
          if (there > 0.5) guests.push({ y: y - 0.03, draw: () => {
            // A paper lamp waits for the next guest
            const p = paintAt(0.34 + day, colorTurn, dx);
            const foot = top(x) + 0.03;
            pen.disc(withAlpha(glow, 0.14), x, foot - 0.065, 0.1);
            pen.disc(withAlpha(glow, 0.2), x, foot - 0.065, 0.062);
            pen.box(p.wood, x - 0.03, foot - 0.012, 0.06, 0.012, 0.003);
            pen.box(p.paper, x - 0.026, foot - 0.095, 0.052, 0.083, 0.006);
            pen.disc(withAlpha(glow, 0.8), x, foot - 0.05, 0.016, 0.024);
            pen.lines(p.wood, 0.004, [[[x - 0.026, foot - 0.068], [x + 0.026, foot - 0.068]], [[x, foot - 0.093], [x, foot - 0.012]]]);
          } });
          continue;
        }
        const s = (back ? 0.15 : 0.182) + size * 0.026;
        guests.push(guest(x, top(x) + 0.03 + dy * 0.012, s, k, i, 0, false, own));
      }
      if (isPot(k)) for (let lap = Math.floor((-half - 1) / LAP); lap <= Math.ceil((half + 1) / LAP); lap++) {
        const x = potAt(k, lap * LAP);
        const foot = top(x) + (k ? 0.07 : 0.035);
        const p = paintAt(0.32 + day * 0.7, colorTurn, 0.4);
        // The ring: far ones first, the pot, then those nearer to us
        const ring = [-2.62, -2.08, -1.06, -0.52, 0.12, 3.02, 0.86, 2.28];
        for (const [n, angle] of ring.entries()) {
          const own = place(7, k, lap * 16 + n);
          const [wobble, there] = rolls(own, 2);
          if (n > 1 && there > partySize * 1.25) continue;
          const [gx, gy] = [x + Math.cos(angle) * 0.41, foot + Math.sin(angle) * 0.075 - 0.012 + (wobble - 0.5) * 0.008];
          guests.push(guest(gx, gy, 0.165 + Math.sin(angle) * 0.022, k, n + lap * 3, 1, true, own));
        }
        guests.push({ y: foot, draw: () => {
          pen.at(x, foot, 0.25, (pot) => {
            drawPot(pot, p, glow);
            drawSteam(pot, withAlpha(look.pale, 0.3));
          }, 0, false, 0.018);
        } });
        // The cook stands behind the pot with a ladle
        guests.push({ y: foot - 0.05, draw: () => pen.at(x, foot - 0.062, 0.19, (cook) => drawTanuki(cook, paintAt(0.42 + day * 0.7, 0.2 + colorTurn, 0.7), {
          hands: [[-0.34, -0.62], [0.33, -0.66]],
          mood: 'sing',
          after: (own, paint) => {
            own.limb(paint.wood, [[0.3, -0.92], [0.36, -0.3]], [0.022, 0.026]);
            own.ball(paint.wood, 0.3, -0.98, 0.09, 0.065);
            drawBowl(own, paint, -0.36, -0.7, 1);
          },
        }, 'apron', 'hat'), 0, false, 0.02) });
      }
      guests.sort((p, q) => p.y - q.y);
      for (const { draw } of guests) draw();
    }
    ctx.restore();
    ctx.restore();
  },
};
