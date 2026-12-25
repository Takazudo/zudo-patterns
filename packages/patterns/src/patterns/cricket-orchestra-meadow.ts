import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'grassHeight', label: 'Grass Height', type: 'slider', min: 0.2, max: 1, step: 0.01, defaultValue: 0.7 },
  { key: 'musicians', label: 'Musicians', type: 'slider', min: 0.4, max: 1, step: 0.01, defaultValue: 0.9 },
  { key: 'lights', label: 'Lights', type: 'slider', min: 0.1, max: 1, step: 0.01, defaultValue: 0.7 },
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
  wood: string;
  darkWood: string;
  nut: string;
  green: string;
  leaf: string;
  petal: string;
  petal2: string;
  gold: string;
  red: string;
  silver: string;
  shell: string;
  paper: string;
  string: string;
}

type Species = 'cricket' | 'hopper' | 'beetle' | 'ladybird' | 'moth' | 'spider';

interface Bug {
  species: Species;
  skin: string;
  coat: string;
  wing: string;
  shirt: string;
  tie: string;
  mood: 'open' | 'smile' | 'closed' | 'sing';
}

// ── Bugs. They stand on y = 0, one unit is their height without feelers. ─────────

function drawBug(pen: Pen, bug: Bug, hands: readonly [Dot, Dot], hold?: (pen: Pen) => void, behind?: (pen: Pen) => void) {
  const { look } = pen;
  const { species, skin, coat, wing } = bug;
  const legs = deep(look, skin, 0.35);
  behind?.(pen);
  if (species === 'moth') {
    for (const s of [-1, 1]) {
      pen.blob(wing, [[s * 0.06, -0.5], [s * 0.3, -0.92], [s * 0.72, -1.05], [s * 0.76, -0.72], [s * 0.5, -0.42], [s * 0.1, -0.36]]);
      pen.blob(deep(look, wing, 0.2), [[s * 0.06, -0.42], [s * 0.44, -0.44], [s * 0.56, -0.18], [s * 0.34, 0.0], [s * 0.1, -0.16]]);
      pen.blob(light(look, wing, 0.45), [[s * 0.34, -0.78], [s * 0.64, -0.92], [s * 0.66, -0.76], [s * 0.46, -0.58]], 0);
      pen.ball(bug.tie, s * 0.51, -0.76, 0.075, 0.085, 0, 0.02);
      pen.disc(look.pale, s * 0.51, -0.76, 0.032);
      pen.ball(bug.tie, s * 0.37, -0.23, 0.05, 0.055, 0, 0.018);
    }
  } else if (species === 'beetle' || species === 'ladybird') {
    pen.ball(wing, 0, -0.35, 0.27, 0.32);
    if (species === 'ladybird') pen.dots(look.ink, 0.045, [[-0.2, -0.45], [0.2, -0.45], [-0.215, -0.26], [0.215, -0.26], [-0.14, -0.12], [0.14, -0.12]]);
    else for (const s of [-1, 1]) pen.curve(light(look, wing, 0.5), 0.022, [[s * 0.17, -0.55], [s * 0.225, -0.4], [s * 0.21, -0.22]]);
  } else if (species !== 'spider') {
    // Folded wings hang like the tails of a dress coat
    for (const s of [-1, 1]) pen.blob(wing, [[s * 0.02, -0.52], [s * 0.17, -0.44], [s * 0.21, -0.2], [s * 0.15, 0.02], [s * 0.06, -0.12]]);
  }
  if (species === 'cricket' || species === 'hopper') for (const s of [-1, 1]) {
    const knee: Dot = [s * 0.33, species === 'hopper' ? -0.56 : -0.46];
    pen.limb(legs, [knee, [s * 0.29, -0.2], [s * 0.25, -0.01], [s * 0.35, 0.0]], [0.028, 0.02, 0.018, 0.018]);
    pen.limb(skin, [[s * 0.1, -0.16], [s * 0.24, -0.3], knee], [0.07, 0.062, 0.03]);
  } else if (species === 'spider') for (const s of [-1, 1]) for (const [k, up] of [0.42, 0.3, 0.16].entries()) {
    pen.limb(legs, [[s * 0.1, -0.3], [s * (0.26 + k * 0.05), -0.3 - up], [s * (0.34 + k * 0.08), 0]], [0.024, 0.02, 0.014]);
  } else for (const s of [-1, 1]) pen.limb(legs, [[s * 0.08, -0.14], [s * 0.09, -0.02], [s * 0.16, 0]], [0.038, 0.032, 0.03]);

  // Body, with a shirt front
  pen.ball(coat, 0, -0.31, species === 'spider' ? 0.2 : 0.155, 0.22);
  pen.blob(bug.shirt, [[-0.07, -0.51], [0.07, -0.51], [0.06, -0.32], [0, -0.22], [-0.06, -0.32]], 0);
  pen.dots(look.ink, 0.013, [[0, -0.42], [0, -0.34]]);
  for (const s of [-1, 1]) pen.poly(bug.tie, [[0, -0.5], [s * 0.075, -0.54], [s * 0.075, -0.455]], 0.016);
  for (const s of [-1, 1]) if (species !== 'spider') pen.limb(legs, [[s * 0.13, -0.33], [s * 0.2, -0.27], [s * 0.14, -0.2]], [0.022, 0.02, 0.018], 0.018);

  // Head
  if (species === 'moth') for (const s of [-1, 1]) {
    const line: Dot[] = [[s * 0.06, -0.84], [s * 0.16, -1.02], [s * 0.32, -1.1]];
    pen.curve(legs, 0.022, line);
    pen.lines(legs, 0.016, [0.25, 0.45, 0.65, 0.85].map((t): [Dot, Dot] => {
      const [x, y] = [s * (0.06 + t * 0.25), -0.84 - Math.sin(t * 1.4) * 0.27];
      return [[x - s * 0.05, y - 0.035], [x + s * 0.045, y + 0.045]];
    }));
  } else if (species === 'beetle' || species === 'ladybird') for (const s of [-1, 1]) {
    pen.curve(legs, 0.024, [[s * 0.06, -0.84], [s * 0.1, -0.95], [s * 0.18, -0.98]]);
    pen.disc(legs, s * 0.19, -0.98, 0.032);
  } else if (species !== 'spider') for (const s of [-1, 1]) pen.curve(legs, 0.018, [[s * 0.05, -0.84], [s * 0.12, -1.06], [s * 0.3, -1.2], [s * 0.46, -1.12]]);
  if (species === 'hopper') pen.blob(skin, [[0, -0.9], [0.15, -0.84], [0.17, -0.7], [0.09, -0.54], [0, -0.52], [-0.09, -0.54], [-0.17, -0.7], [-0.15, -0.84]]);
  else pen.ball(skin, 0, -0.71, 0.175, 0.155);
  const eye = 0.078;
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(bug.tie, 0.4), s * 0.12, -0.645, 0.03, 0.02);
    if (bug.mood === 'closed') pen.arc(look.ink, 0.02, s * eye, -0.745, 0.04, 0.25, 2.9);
    else if (bug.mood === 'smile') pen.arc(look.ink, 0.02, s * eye, -0.715, 0.04, Math.PI * 1.1, Math.PI * 1.9);
    else {
      pen.ball(look.pale, s * eye, -0.74, 0.056, 0.062, 0, 0.018);
      pen.disc(look.ink, s * eye * 0.92, -0.735, 0.03, 0.036);
      pen.disc(look.pale, s * eye * 0.92 + 0.01, -0.75, 0.011);
    }
  }
  if (species === 'spider') pen.dots(look.ink, 0.014, [[-0.05, -0.83], [0.05, -0.83]]);
  if (bug.mood === 'sing') pen.ball(bug.tie, 0, -0.625, 0.035, 0.045, 0, 0.018);
  else pen.arc(look.ink, 0.018, 0, -0.66, 0.045, 0.4, Math.PI - 0.4);

  hold?.(pen);
  for (const [k, hand] of hands.entries()) {
    const s = k ? 1 : -1;
    const shoulder: Dot = [s * 0.12, -0.47];
    const reach = Math.hypot(hand[0] - shoulder[0], hand[1] - shoulder[1]);
    const bend = Math.max(0.03, 0.17 - reach * 0.3);
    const elbow: Dot = [(shoulder[0] + hand[0]) / 2 + s * bend, (shoulder[1] + hand[1]) / 2 + bend * 0.8];
    pen.limb(coat, [shoulder, elbow, hand], [0.036, 0.032, 0.026], 0.02);
    pen.ball(bug.shirt, ...hand, 0.036, 0.036, 0, 0.018);
  }
}

// ── Instruments, all made of what lies about in a meadow ─────────

interface Act {
  hands: readonly [Dot, Dot];
  species: Species;
  mood?: Bug['mood'];
  hold?: (pen: Pen, paint: Paint) => void;
  behind?: (pen: Pen, paint: Paint) => void;
  /** Drawn after the hands */
  after?: (pen: Pen, paint: Paint) => void;
}

const ACTS: readonly Act[] = [
  {
    // Half a walnut for a fiddle
    species: 'cricket',
    mood: 'closed',
    hands: [[-0.42, -0.63], [0.06, -0.4]],
    hold: (pen, p) => pen.at(-0.17, -0.52, 1, (own) => {
      own.line(p.darkWood, 0.036, [-0.1, 0], [-0.33, 0]);
      own.blob(p.nut, [[0.15, 0], [0.09, 0.1], [0, 0.085], [-0.09, 0.1], [-0.16, 0], [-0.09, -0.1], [0, -0.085], [0.09, -0.1]]);
      own.curve(deep(own.look, p.nut, 0.45), 0.014, [[-0.09, 0.05], [-0.03, 0.03], [0.02, 0.055], [0.09, 0.04]]);
      own.curve(deep(own.look, p.nut, 0.45), 0.014, [[-0.09, -0.05], [-0.03, -0.03], [0.02, -0.055], [0.09, -0.04]]);
      own.lines(p.string, 0.01, [-0.01, 0.012].map((y): [Dot, Dot] => [[-0.32, y], [0.12, y]]));
    }, 0.32),
    after: (pen, p) => pen.lines(p.string, 0.02, [[[0.1, -0.36], [-0.3, -0.62]]]),
  },
  {
    // Drums from acorn cups
    species: 'beetle',
    mood: 'open',
    hands: [[-0.25, -0.47], [0.27, -0.42]],
    hold: (pen, p) => {
      for (const [x, y, r] of [[-0.19, -0.17, 0.15], [0.19, -0.17, 0.15], [0, -0.09, 0.13]]) {
        pen.blob(p.nut, [[x - r, y], [x - r * 0.8, y + r * 0.75], [x, y + r * 1.05], [x + r * 0.8, y + r * 0.75], [x + r, y]]);
        pen.dots(deep(pen.look, p.nut, 0.4), 0.014, [-0.5, 0, 0.5].flatMap((k): Dot[] => [[x + k * r, y + r * 0.45], [x + k * r * 0.7 + r * 0.2, y + r * 0.75]]));
        pen.ball(p.paper, x, y, r, r * 0.36);
      }
    },
    after: (pen, p) => {
      pen.lines(p.darkWood, 0.026, [[[-0.28, -0.52], [-0.17, -0.24]], [[0.31, -0.48], [0.18, -0.24]]]);
      for (const [x, y] of [[-0.17, -0.23], [0.18, -0.23]]) pen.ball(p.red, x, y, 0.032, 0.032, 0, 0.016);
    },
  },
  {
    // A bellflower trumpet
    species: 'hopper',
    mood: 'closed',
    hands: [[0.1, -0.6], [0.25, -0.62]],
    hold: (pen, p) => {
      pen.limb(p.leaf, [[0.02, -0.63], [0.2, -0.64], [0.34, -0.68]], [0.018, 0.022, 0.04], 0.022);
      pen.at(0.34, -0.68, 1, (bell) => {
        bell.blob(p.petal, [[0, -0.045], [0.14, -0.1], [0.27, -0.2], [0.3, -0.08], [0.36, 0], [0.3, 0.08], [0.27, 0.2], [0.14, 0.1], [0, 0.045]]);
        bell.ball(deep(bell.look, p.petal, 0.35), 0.27, 0, 0.035, 0.12, 0, 0.018);
        bell.line(p.gold, 0.022, [0.27, 0], [0.38, -0.01]);
      }, -0.25);
    },
  },
  {
    // A cello from a pear
    species: 'cricket',
    mood: 'smile',
    hands: [[-0.19, -0.66], [0.2, -0.24]],
    hold: (pen, p) => {
      pen.line(p.darkWood, 0.04, [-0.07, -0.36], [-0.21, -0.86]);
      pen.ball(p.darkWood, -0.215, -0.88, 0.035, 0.035, 0, 0.018);
      pen.blob(p.gold, [[-0.09, -0.42], [0.0, -0.35], [0.1, -0.2], [0.09, -0.05], [-0.02, 0.01], [-0.13, -0.05], [-0.16, -0.2], [-0.14, -0.35]]);
      pen.curve(p.darkWood, 0.018, [[-0.09, -0.2], [-0.11, -0.15], [-0.08, -0.1]]);
      pen.curve(p.darkWood, 0.018, [[0.04, -0.22], [0.06, -0.17], [0.03, -0.12]]);
      pen.lines(p.string, 0.01, [[[-0.2, -0.84], [-0.04, -0.06]], [[-0.18, -0.84], [-0.015, -0.06]]]);
    },
    after: (pen, p) => pen.line(p.string, 0.024, [0.3, -0.22], [-0.2, -0.27]),
  },
  {
    // Pipes from cut stalks
    species: 'ladybird',
    mood: 'open',
    hands: [[-0.15, -0.53], [0.17, -0.55]],
    hold: (pen, p) => {
      for (let k = 0; k < 6; k++) pen.box(k % 2 ? p.leaf : p.green, -0.14 + k * 0.05, -0.61, 0.048, 0.34 - k * 0.042, 0.012, 0.016);
      pen.box(p.wood, -0.16, -0.55, 0.33, 0.04, 0.015, 0.016);
    },
  },
  {
    // A harp with a web in its frame
    species: 'spider',
    mood: 'closed',
    hands: [[0.17, -0.44], [0.32, -0.28]],
    behind: () => {},
    hold: (pen, p) => pen.at(0.33, -0.38, 1, (own) => {
      own.limb(p.wood, [[-0.18, 0.38], [-0.2, 0.0], [-0.13, -0.32]], [0.03, 0.026, 0.024]);
      own.limb(p.wood, [[-0.16, -0.3], [0.06, -0.38], [0.3, -0.24]], [0.024, 0.024, 0.02]);
      own.limb(p.wood, [[-0.18, 0.36], [0.12, 0.18], [0.29, -0.24]], [0.028, 0.026, 0.02]);
      const c: Dot = [0.03, -0.08];
      const rays = Array.from({ length: 9 }, (_, i) => polar(c[0], c[1], [0.25, 0.2, 0.26, 0.24, 0.23, 0.3, 0.3, 0.26, 0.24][i], i * 0.698 + 0.1));
      own.lines(p.string, 0.01, rays.map((r): [Dot, Dot] => [c, r]));
      for (const t of [0.3, 0.58, 0.84]) own.stroke(p.string, 0.009, (ctx) => {
        for (const r of [...rays, rays[0]]) ctx.lineTo(...between(c, r, t));
      });
      own.dots(own.look.pale, 0.014, [rays[1], rays[4], rays[6]].map((r) => between(c, r, 0.84)));
    }),
  },
  {
    // Twigs in a row, on two acorns
    species: 'beetle',
    mood: 'smile',
    hands: [[-0.2, -0.45], [0.18, -0.48]],
    hold: (pen, p) => {
      for (const x of [-0.24, 0.24]) pen.ball(p.nut, x, -0.09, 0.06, 0.09);
      for (let k = 0; k < 7; k++) pen.limb(k % 2 ? p.wood : p.gold, [[-0.3 + k * 0.1, -0.31 + k * 0.012], [-0.3 + k * 0.1, -0.11 - k * 0.012]], [0.034, 0.034], 0.02);
    },
    after: (pen, p) => {
      pen.lines(p.string, 0.02, [[[-0.22, -0.49], [-0.11, -0.26]], [[0.2, -0.52], [0.09, -0.27]]]);
      for (const [x, y] of [[-0.1, -0.25], [0.08, -0.26]]) pen.ball(p.red, x, y, 0.034, 0.034, 0, 0.016);
    },
  },
  {
    // Poppy heads for rattles
    species: 'ladybird',
    mood: 'smile',
    hands: [[-0.31, -0.6], [0.33, -0.52]],
    hold: (pen, p) => {
      for (const [x, y, a] of [[-0.31, -0.6, -0.35], [0.33, -0.52, 0.45]]) pen.at(x, y, 1, (own) => {
        own.line(p.leaf, 0.028, [0, 0.1], [0, -0.14]);
        own.blob(p.green, [[-0.04, -0.13], [-0.085, -0.22], [-0.05, -0.31], [0.05, -0.31], [0.085, -0.22], [0.04, -0.13]]);
        own.poly(p.nut, [[-0.09, -0.3], [-0.07, -0.35], [0.07, -0.35], [0.09, -0.3]], 0.016);
        own.lines(light(own.look, p.green, 0.4), 0.013, [-0.03, 0.02].map((k): [Dot, Dot] => [[k, -0.17], [k * 1.4, -0.28]]));
      }, a);
      pen.stroke(withAlpha(p.paper, 0.7), 0.018, (c) => {
        for (const s of [-1, 1]) {
          c.moveTo(s * 0.52, -0.92);
          c.quadraticCurveTo(s * 0.58, -0.83, s * 0.54, -0.74);
        }
      });
    },
  },
  {
    // A horn from an empty snail shell
    species: 'cricket',
    mood: 'open',
    hands: [[0.03, -0.37], [0.29, -0.36]],
    hold: (pen, p) => {
      pen.limb(p.shell, [[0.02, -0.62], [0.16, -0.62], [0.24, -0.5]], [0.02, 0.026, 0.04], 0.022);
      pen.ball(p.shell, 0.18, -0.35, 0.17, 0.165);
      pen.curve(deep(pen.look, p.shell, 0.5), 0.024, Array.from({ length: 15 }, (_, i) => polar(0.18, -0.35, 0.135 * (1 - i / 16), i * 0.75 - 1)));
      pen.blob(p.shell, [[0.26, -0.46], [0.36, -0.57], [0.52, -0.56], [0.48, -0.4], [0.32, -0.33]]);
      pen.ball(deep(pen.look, p.shell, 0.65), 0.46, -0.49, 0.045, 0.085, 0.35, 0.016);
    },
  },
  {
    // A pea pod with strings
    species: 'hopper',
    mood: 'smile',
    hands: [[-0.31, -0.47], [0.08, -0.32]],
    hold: (pen, p) => pen.at(-0.02, -0.34, 1, (own) => {
      own.blob(p.green, [[-0.42, 0.01], [-0.26, -0.05], [0, -0.1], [0.24, -0.09], [0.36, 0.0], [0.22, 0.09], [0, 0.1], [-0.26, 0.055]]);
      own.blob(deep(own.look, p.green, 0.45), [[-0.3, 0.0], [0, -0.055], [0.27, -0.03], [0.27, 0.03], [0, 0.055]], 0);
      for (let k = 0; k < 6; k++) own.ball(light(own.look, p.green, 0.35), -0.22 + k * 0.09, 0, 0.028 + Math.min(k, 6 - k) * 0.006, 0.028 + Math.min(k, 6 - k) * 0.006, 0, 0.014);
      own.lines(p.string, 0.009, [-0.018, 0.014].map((y): [Dot, Dot] => [[-0.38, y * 0.5], [0.32, y]]));
    }, 0.38),
  },
  {
    // Two silver seed cases as cymbals
    species: 'beetle',
    mood: 'open',
    hands: [[-0.21, -0.43], [0.21, -0.43]],
    after: (pen, p) => {
      for (const s of [-1, 1]) pen.at(s * 0.16, -0.42, 1, (own) => {
        own.ball(p.silver, 0, 0, 0.075, 0.19, 0, 0.022);
        own.disc(light(own.look, p.silver, 0.5), -0.015, -0.05, 0.03, 0.09);
        own.dots(p.darkWood, 0.016, [[0, -0.07], [0.012, 0.03], [-0.008, 0.1]]);
      }, s * 0.22);
      pen.lines(p.gold, 0.022, [-0.5, 0, 0.5].map((k): [Dot, Dot] => [[k * 0.12, -0.56 + Math.abs(k) * 0.03], [k * 0.2, -0.63 + Math.abs(k) * 0.05]]));
    },
  },
  {
    // A bent stalk for a triangle
    species: 'moth',
    mood: 'open',
    hands: [[-0.2, -0.63], [0.14, -0.36]],
    hold: (pen, p) => {
      pen.line(p.string, 0.012, [-0.2, -0.63], [-0.2, -0.54]);
      pen.stroke(deep(pen.look, p.silver, 0.6), 0.05, (c) => {
        c.moveTo(-0.07, -0.28);
        c.lineTo(-0.2, -0.53);
        c.lineTo(-0.35, -0.29);
        c.lineTo(-0.12, -0.27);
      });
      pen.stroke(p.silver, 0.026, (c) => {
        c.moveTo(-0.07, -0.28);
        c.lineTo(-0.2, -0.53);
        c.lineTo(-0.35, -0.29);
        c.lineTo(-0.12, -0.27);
      });
    },
    after: (pen, p) => pen.line(p.gold, 0.026, [0.2, -0.33], [-0.06, -0.4]),
  },
  {
    // Sings from a petal
    species: 'hopper',
    mood: 'sing',
    hands: [[-0.17, -0.4], [0.17, -0.4]],
    hold: (pen, p) => {
      pen.blob(p.petal2, [[-0.18, -0.46], [0, -0.42], [0.18, -0.46], [0.16, -0.3], [0, -0.24], [-0.16, -0.3]]);
      pen.lines(light(pen.look, p.petal2, 0.55), 0.014, [-1, 1].flatMap((s) => [0, 1, 2].map((k): [Dot, Dot] => [[s * 0.04, -0.38 + k * 0.035], [s * 0.13, -0.41 + k * 0.035]])));
      pen.line(deep(pen.look, p.petal2, 0.4), 0.016, [0, -0.42], [0, -0.25]);
    },
  },
  {
    // Dewdrops on a blade, each with its own note
    species: 'cricket',
    mood: 'smile',
    hands: [[-0.1, -0.36], [0.28, -0.4]],
    behind: (pen, p) => pen.limb(p.leaf, [[-0.42, 0], [-0.48, -0.5], [-0.3, -0.92], [0.1, -1.02], [0.46, -0.86]], [0.03, 0.03, 0.026, 0.02, 0.006]),
    after: (pen, p) => {
      for (const [k, [x, y]] of ([[-0.4, -0.55], [-0.27, -0.42], [0.4, -0.52], [0.52, -0.62]] as Dot[]).entries()) {
        pen.line(p.string, 0.01, [x, [-0.75, -0.9, -0.86, -0.86][k]], [x, y - 0.08]);
        pen.blob(p.silver, [[x, y - 0.1], [x + 0.055, y], [x, y + 0.055], [x - 0.055, y]]);
        pen.disc(pen.look.pale, x - 0.015, y, 0.014, 0.02);
      }
      pen.line(p.darkWood, 0.022, [0.29, -0.41], [0.38, -0.5]);
    },
  },
];

// ── The stage ─────────

/** A snail that carries the conductor. It creeps to the right along y = 0. */
function drawSnail(pen: Pen, skin: string, shell: string, stripe: string, rug: string) {
  const { look } = pen;
  pen.blob(skin, [[-0.62, 0.0], [-0.3, -0.1], [0.1, -0.13], [0.33, -0.17], [0.42, -0.34], [0.55, -0.38], [0.63, -0.26], [0.58, -0.08], [0.46, 0.01], [0, 0.02]]);
  for (const [x, y] of [[0.47, -0.55], [0.6, -0.56]]) {
    pen.limb(skin, [[x + 0.02, -0.34], [x, y]], [0.022, 0.018], 0.018);
    pen.ball(look.pale, x, y, 0.036, 0.036, 0, 0.014);
    pen.disc(look.ink, x + 0.006, y + 0.004, 0.018);
  }
  pen.arc(look.ink, 0.014, 0.55, -0.24, 0.045, 0.2, 1.9);
  pen.lines(deep(look, skin, 0.3), 0.012, [-0.4, -0.2, 0, 0.2].map((x): [Dot, Dot] => [[x, -0.035], [x + 0.08, -0.02]]));
  pen.ball(shell, -0.08, -0.3, 0.34, 0.3);
  pen.clip((c) => c.ellipse(-0.08, -0.3, 0.34, 0.3, 0, 0, TAU), () => {
    for (let k = 0; k < 9; k++) pen.at(-0.08, -0.28, 1, (ray) => ray.flat(withAlpha(stripe, 0.75), 0.17, -0.028, 0.2, 0.056), (k / 9) * TAU);
    pen.disc(withAlpha(look.ink, 0.16), -0.08, -0.06, 0.4, 0.14);
  });
  pen.curve(deep(look, shell, 0.6), 0.026, Array.from({ length: 21 }, (_, i) => polar(-0.08, -0.28, 0.25 * (1 - i / 22), i * 0.62 - 0.6)));
  // A leaf makes the podium level
  pen.blob(rug, [[-0.4, -0.55], [-0.2, -0.62], [0.05, -0.62], [0.28, -0.56], [0.05, -0.53], [-0.2, -0.53]]);
  pen.line(light(look, rug, 0.4), 0.012, [-0.34, -0.56], [0.22, -0.565]);
}

function drawGlowWorm(pen: Pen, body: string, glow: string) {
  const { look } = pen;
  for (const [k, x] of [-0.62, -0.32, 0, 0.32].entries()) pen.ball(k < 2 ? glow : body, x, -0.24 - Math.sin(k * 1.4) * 0.06, 0.24, 0.24, 0, 0.06);
  pen.disc(look.pale, -0.62, -0.26, 0.13);
  pen.ball(body, 0.62, -0.42, 0.27, 0.26, 0, 0.06);
  pen.curve(deep(look, body, 0.4), 0.05, [[0.55, -0.66], [0.5, -0.86], [0.38, -0.92]]);
  pen.curve(deep(look, body, 0.4), 0.05, [[0.72, -0.66], [0.8, -0.86], [0.94, -0.88]]);
  pen.dots(look.ink, 0.05, [[0.58, -0.46], [0.78, -0.46]]);
  pen.arc(look.ink, 0.04, 0.68, -0.37, 0.08, 0.3, 2.8);
}

/** The audience, seen from behind: dark, with light on the edge */
function drawAnt(pen: Pen, dark: string, edge: string, extra: number, hat: string) {
  const { look } = pen;
  const tilt = extra < 0.5 ? -0.12 : 0.12;
  pen.blob(dark, [[-0.34, 0.6], [-0.3, 0.05], [-0.12, -0.12], [0.12, -0.12], [0.3, 0.05], [0.34, 0.6]], 0.03);
  pen.at(0, -0.12, 1, (head) => {
    for (const s of [-1, 1]) head.curve(dark, 0.055, [[s * 0.12, -0.38], [s * 0.2, -0.66], [s * 0.42, -0.78]]);
    head.ball(dark, 0, -0.2, 0.3, 0.27, 0, 0.03);
    head.arc(edge, 0.045, 0, -0.2, 0.28, Math.PI * 1.12, Math.PI * 1.88);
    if (extra > 0.8) {
      // An acorn cap
      head.form(hat, (c) => {
        c.arc(0, -0.27, 0.3, Math.PI, TAU);
        c.closePath();
      }, 0.04);
      head.line(hat, 0.06, [0, -0.55], [0.03, -0.68]);
    }
  }, tilt);
  pen.stroke(edge, 0.04, (c) => {
    c.moveTo(-0.29, 0.1);
    c.quadraticCurveTo(-0.24, -0.06, -0.14, -0.1);
    c.moveTo(0.29, 0.1);
    c.quadraticCurveTo(0.24, -0.06, 0.14, -0.1);
  });
  if (extra > 0.3 && extra < 0.55) for (const s of [-1, 1]) {
    // Claps
    pen.limb(dark, [[s * 0.28, 0.2], [s * 0.42, -0.2], [s * 0.1, -0.72]], [0.06, 0.05, 0.045], 0.02);
    pen.disc(look.pale, s * 0.07, -0.76, 0.055, 0.075, s * 0.3);
  }
}

function drawBloom(pen: Pen, kind: number, paint: Paint, dark: string) {
  const { look } = pen;
  if (kind === 0) {
    // A dandelion clock
    const tips = Array.from({ length: 22 }, (_, k) => polar(0, 0, 0.8 + (k % 2) * 0.16, (k / 22) * TAU));
    pen.disc(withAlpha(look.pale, 0.14), 0, 0, 1);
    pen.lines(withAlpha(look.pale, 0.55), 0.028, tips.map((t): [Dot, Dot] => [[0, 0], t]));
    pen.dots(look.pale, 0.085, tips);
    pen.dots(withAlpha(look.pale, 0.75), 0.06, Array.from({ length: 11 }, (_, k) => polar(0, 0, 0.48, k * 0.571)));
    pen.ball(paint.nut, 0, 0, 0.17, 0.17, 0, 0.05);
  } else if (kind === 1) {
    for (let k = 0; k < 13; k++) pen.at(0, 0, 1, (leaf) => leaf.ball(look.pale, 0.62, 0, 0.38, 0.14, 0, 0.04), (k / 13) * TAU);
    pen.ball(paint.gold, 0, 0, 0.31, 0.29, 0, 0.05);
  } else if (kind === 2) {
    // Bells hang in a row
    for (const [x, y, s] of [[-0.55, 0.05, 0.8], [0.05, 0.3, 1], [0.62, 0.0, 0.75]]) pen.at(x, y, s, (bell) => {
      bell.blob(paint.petal, [[-0.12, -0.4], [0.12, -0.4], [0.27, 0.0], [0.4, 0.28], [0.14, 0.22], [0, 0.36], [-0.14, 0.22], [-0.4, 0.28], [-0.27, 0.0]], 0.05);
      bell.blob(light(look, paint.petal, 0.35), [[-0.1, -0.3], [-0.02, -0.3], [-0.1, 0.1], [-0.2, 0.12]], 0);
    });
    pen.curve(dark, 0.07, [[-0.6, -0.3], [0, -0.42], [0.6, -0.32]]);
  } else if (kind === 3) {
    for (const [x, y, r] of [[-0.45, 0.0, 0.52], [0.45, 0.0, 0.52], [0, -0.3, 0.55], [0, 0.25, 0.5]]) pen.ball(y > 0.2 ? light(look, paint.petal2, 0.12) : paint.petal2, x, y, r, r * 0.86, 0, 0.05);
    pen.disc(look.ink, 0, 0, 0.18);
    pen.dots(paint.gold, 0.035, Array.from({ length: 9 }, (_, k) => polar(0, 0, 0.24, k * 0.698)));
  } else {
    // An ear of grass
    for (let k = 0; k < 6; k++) for (const s of [-1, 1]) pen.at(s * 0.13, 0.75 - k * 0.3, 1, (grain) => grain.ball(k % 2 ? paint.wood : paint.gold, 0, 0, 0.13, 0.23, 0, 0.045), s * 0.45);
    pen.ball(paint.gold, 0, -1.1, 0.11, 0.22, 0, 0.045);
  }
}

const COLUMN = 0.27;
const TERRACE = 0.252;

// scheme-mode: tonal — always a night meadow, the palette is used from its darkest colour up and glows gold near the lights
export const cricketOrchestraMeadow: PatternGenerator = {
  name: 'cricket-orchestra-meadow',
  displayName: 'Cricket Orchestra Meadow',
  description:
    'A night concert at the roots of a meadow: crickets, beetles and spiders play walnut fiddles, acorn drums, bellflower trumpets and a web harp, a moth conducts from a snail, glow worms are the footlights and ants listen.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const grassHeight = getParam(options, paramDefs, 'grassHeight');
    const musicians = getParam(options, paramDefs, 'musicians');
    const lights = getParam(options, paramDefs, 'lights');

    const look = lookOf(bg, fgColors);
    const { brights, single } = look;
    const place = forkPlaces(rand);
    const [skyRoll, moonX, moonY, startRoll, snailRoll, bloomTurn, colorTurn] = rolls(forkRand(rand), 7);
    const blue = single ? brights[0] : nearestHue(brights, skyRoll < 0.5 ? 225 : 262);
    const green = single ? brights[0] : nearestHue(brights, 135);
    const brown = single ? brights[1] : lerpColor(nearestHue(brights, 38), nearestHue(brights, 14), 0.42);
    const skyTop = toned(look, blue, 0.1);
    const skyLow = toned(look, lerpColor(blue, green, 0.35), 0.34);
    const glow = light(look, near(look, 48, 0.86), 0.25);
    const cool = withoutColor(brights, green);

    const { width, height } = enterVisibleFrame(ctx, options);
    const [overX, overY] = [(options.width - width) / 2, (options.height - height) / 2];
    const unit = Math.min(height, width / 1.35) / (granularity > 1 ? granularity ** 0.68 : granularity);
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

    const sky = ctx.createLinearGradient(0, 0, 0, tall * 0.7);
    sky.addColorStop(0, skyTop);
    sky.addColorStop(1, skyLow);
    ctx.fillStyle = sky;
    ctx.fillRect(-half, -farY, half * 2, tall + farY * 2);

    // ── Rows, from the front up. Every fourth row belongs to an audience.
    const front = tall - 0.108;
    const count = Math.max(2, Math.floor((front - 0.36) / TERRACE) + 1);
    const groundOf = (k: number) => front - k * TERRACE;
    const highest = groundOf(count - 1);
    const pale = Math.min(0.5, 0.3 + 0.2 * lights);

    // Moon and stars over the last row
    const moon: Dot = [(moonX < 0.5 ? -1 : 1) * (wide / 2 - 0.26 - moonY * 0.1), 0.13 + moonY * 0.05];
    for (const [r, a] of [[0.17, 0.06], [0.12, 0.09]]) pen.disc(withAlpha(look.pale, a), ...moon, r);
    pen.disc(light(look, near(look, 48, 0.9), 0.55), ...moon, 0.075);
    pen.disc(withAlpha(skyTop, 0.16), moon[0] + 0.02, moon[1] - 0.02, 0.018);
    pen.disc(withAlpha(skyTop, 0.12), moon[0] - 0.026, moon[1] + 0.018, 0.026, 0.02);
    const starGap = 0.14;
    const stars: [Dot[], Dot[]] = [[], []];
    for (let j = -Math.ceil(farY / starGap) - 1; j * starGap < highest; j++) for (let i = -Math.ceil(half / starGap); i <= half / starGap; i++) {
      const [dx, dy, there] = rolls(place(1, i, j), 3);
      const spot: Dot = [(i + dx) * starGap, (j + dy) * starGap];
      if (there < 0.6 && Math.hypot(spot[0] - moon[0], spot[1] - moon[1]) > 0.12) stars[there < 0.15 ? 1 : 0].push(spot);
    }
    pen.dots(withAlpha(look.pale, 0.75), 0.0026, stars[0]);
    pen.dots(look.pale, 0.0048, stars[1]);

    // ── Who plays where, and which lights are on
    const columns = Math.ceil((half + 0.2) / COLUMN) + 1;
    const snailAt = (snailRoll - 0.5) * Math.max(0.3, wide - 0.9);
    const role = (k: number) => (k % 4 === 3 && k === count - 1 ? 2 : k % 4);
    const isSnail = (k: number, x: number) => {
      if (role(k) !== 1) return undefined;
      const shift = snailAt + (k > 3 ? k * 0.37 : 0);
      const lap = Math.round((x - shift) / 2.2);
      return lap * 2.2 + shift;
    };
    const lamps: { x: number; y: number; k: number }[] = [];
    for (let k = 0; k < count; k++) for (let i = -columns; i <= columns; i++) {
      const [there, dx] = rolls(place(2, k, i), 2);
      if (role(k) !== 3 && there < lights * 1.05) lamps.push({ x: (i + 0.5) * COLUMN + (dx - 0.5) * 0.05, y: groundOf(k) + 0.052, k });
    }
    const lit = (x: number, y: number) => clamp01(lamps.reduce((sum, lamp) => sum + Math.exp(-((lamp.x - x) ** 2 + (lamp.y - y) ** 2) / 0.018), 0)) * (0.35 + lights * 0.65);

    const grassTone = (level: number, by = 0) => toned(look, lerpColor(green, blue, 0.18 + by * 0.4), level);
    const blade = (x: number, y: number, h: number, lean: number, w: number, color: string, edge?: string) => {
      const tip: Dot = [x + lean * h, y - h];
      const trace = (c: Ctx) => {
        c.moveTo(x - w, y);
        c.quadraticCurveTo(x - w + lean * h * 0.1, y - h * 0.6, ...tip);
        c.quadraticCurveTo(x + w + lean * h * 0.2, y - h * 0.55, x + w, y);
        c.closePath();
      };
      pen.form(color, trace, 0);
      if (edge) pen.stroke(edge, 0.0035, (c) => {
        c.moveTo(x - w, y);
        c.quadraticCurveTo(x - w + lean * h * 0.1, y - h * 0.6, ...tip);
      });
    };
    const paintAt = (level: number): Paint => ({
      wood: toned(look, brown, level),
      darkWood: toned(look, brown, level * 0.6),
      nut: toned(look, lerpColor(brown, near(look, 40, 0.6), 0.45), level + 0.14),
      green: toned(look, green, level + 0.12),
      leaf: toned(look, lerpColor(green, near(look, 70, 0.6), 0.3), level + 0.02),
      petal: toned(look, nearestHue(cool.length ? cool : brights, 275), level + 0.14),
      petal2: near(look, 5, level + 0.1),
      gold: near(look, 46, level + 0.26),
      red: near(look, 8, level + 0.06),
      silver: lerpColor(near(look, 205, level + 0.3), look.pale, 0.45),
      shell: toned(look, lerpColor(brown, near(look, 40, 0.7), 0.6), level + 0.22),
      paper: light(look, near(look, 44, level + 0.36), 0.35),
      string: light(look, near(look, 44, level + 0.4), 0.45),
    });

    // ── The wall of grass behind the last row, with flowers high above everybody
    const reach = Math.min(0.5, highest) * (0.4 + 0.7 * grassHeight);
    for (const [layer, tone] of [0.24, 0.2, 0.15].entries()) {
      const gap = 0.034 + layer * 0.012;
      for (let i = -Math.ceil(half / gap) - 1; i <= half / gap + 1; i++) {
        const [dx, h, lean, w] = rolls(place(3 + layer, i, 0), 4);
        const x = (i + dx) * gap;
        blade(x, highest + 0.05, reach * (0.75 + h * 0.6 - layer * 0.1), (lean - 0.5) * 0.5, 0.008 + w * 0.009, grassTone(tone, 1 - layer * 0.4), layer === 2 && h > 0.6 ? grassTone(0.34) : undefined);
      }
    }
    const bloomGap = 0.23;
    const blooms = paintAt(0.42);
    for (let i = -Math.ceil(half / bloomGap) - 1; i <= half / bloomGap + 1; i++) {
      const [dx, h, lean, size, tint] = rolls(place(6, i, 0), 5);
      const x = (i + 0.2 + dx * 0.6) * bloomGap;
      const y = highest - reach * (0.7 + h * 0.36);
      const kind = Math.floor(bloomTurn * 5 + Math.abs(i) * 2 + (i < 0 ? 1 : 0)) % 5;
      const stem = grassTone(0.28, 0.2);
      pen.curve(stem, 0.011, [[x - (lean - 0.5) * 0.14, highest + 0.04], [x + (lean - 0.5) * 0.02, (highest + y) / 2], [x, y]]);
      pen.blob(stem, [[x - (lean - 0.5) * 0.06, highest - reach * 0.3], [x + 0.045, highest - reach * 0.42], [x + 0.08, highest - reach * 0.36], [x + 0.04, highest - reach * 0.3]], 0);
      const own = tint < 0.5 ? blooms : { ...blooms, petal: blooms.petal2, petal2: blooms.petal };
      pen.at(x, y, 0.05 + size * 0.022, (bloom) => drawBloom(bloom, kind, own, stem), (lean - 0.5) * 0.4, false, 0.05);
    }

    // ── Every row: ground, grass between the players, lights, then the players
    const kindTurn = Math.floor(startRoll * ACTS.length);
    for (let k = count - 1; k >= 0; k--) {
      const y = groundOf(k);
      const [a, b] = rolls(place(7, k), 2);
      const top = (x: number) => y - 0.012 + Math.sin(x * 3.1 + a * TAU) * 0.012 + Math.sin(x * 7.3 + b * TAU) * 0.005;
      const listens = role(k) === 3;
      const deepGround = grassTone(0.13 + 0.05 * Math.min(1, k / 3), 0.6);
      // Tall blades stand only between the columns, so nobody is hidden
      for (let i = -columns; i <= columns; i++) for (let n = 0; n < 5; n++) {
        const [dx, h, lean, w, there] = rolls(place(8, k, i, n), 5);
        const x = (i + 0.5) * COLUMN + (dx - 0.5) * 0.075;
        const near0 = isSnail(k, x);
        if (there > 0.75 || (near0 !== undefined && Math.abs(x - near0) < 0.36)) continue;
        const shine = lit(x, y);
        blade(x, y + 0.03, (0.1 + grassHeight * 0.3) * (0.6 + h * 0.6), (lean - 0.5) * 0.34, 0.006 + w * 0.006, grassTone(0.2 + shine * 0.2, 0.2), shine > 0.3 ? grassTone(0.5) : undefined);
      }
      pen.form(deepGround, (c) => {
        for (let x = -half - 0.05; x <= half + 0.05; x += 0.04) c.lineTo(x, top(x));
        c.lineTo(half + 0.05, tall + farY + 0.1);
        c.lineTo(-half - 0.05, tall + farY + 0.1);
        c.closePath();
      }, 0);
      const mossGap = 0.021;
      for (const [tone, from] of [[0.26, 0], [0.36, 0.5]]) pen.lines(grassTone(tone, 0.2), 0.004, Array.from({ length: Math.ceil((half * 2) / mossGap) }, (_, n): [Dot, Dot] => {
        const i = n - Math.ceil(half / mossGap);
        const [dx, h, lean] = rolls(place(9, k, i), 3);
        const x = (i + dx + from) * mossGap;
        const level = top(x) + 0.004 + (from ? 0.05 * h : 0);
        return [[x, level], [x + (lean - 0.5) * 0.016, level - 0.012 - h * 0.012]];
      }));
      for (let i = -columns; i <= columns; i++) {
        const [dx, dy, r, what] = rolls(place(10, k, i), 4);
        const [x, py] = [(i + dx) * COLUMN, y + 0.075 + dy * 0.07];
        const shine = lit(x, y + 0.05);
        if (what < 0.5) pen.ball(toned(look, lerpColor(blue, brown, 0.4), 0.26 + shine * 0.25), x, py, 0.012 + r * 0.014, 0.008 + r * 0.008, 0, 0.004);
        else if (what < 0.75) for (const s of [-1, 0, 1]) pen.disc(grassTone(0.28 + shine * 0.2), x + s * 0.011, py - (s ? 0 : 0.011), 0.01, 0.009);
      }
      // Pools of light on the ground
      for (const lamp of lamps) if (lamp.k === k) {
        const pool = ctx.createRadialGradient(lamp.x, lamp.y, 0, lamp.x, lamp.y, 0.17);
        pool.addColorStop(0, withAlpha(glow, pale));
        pool.addColorStop(0.35, withAlpha(glow, pale * 0.4));
        pool.addColorStop(1, withAlpha(glow, 0));
        ctx.fillStyle = pool;
        ctx.fillRect(lamp.x - 0.17, lamp.y - 0.17, 0.34, 0.34);
      }

      if (listens || k === 0) {
        // Ants sit with their backs to us, below the row that plays
        const seat = 0.078;
        const level = listens ? y + 0.075 : tall - 0.03;
        if (listens) for (let i = -Math.ceil(half / seat); i <= half / seat; i++) {
          const [dx, extra, size] = rolls(place(11, k, i), 3);
          const x = (i + 0.5 + (dx - 0.5) * 0.4) * seat;
          pen.at(x, level - 0.012, 0.062 + size * 0.018, (ant) => drawAnt(ant, toned(look, brown, 0.1), withAlpha(glow, 0.35 + lights * 0.4), extra, toned(look, brown, 0.4)), 0, false, 0.03);
        }
      }
      if (listens) continue;

      const players: { x: number; y: number; draw: () => void }[] = [];
      for (let i = -columns; i <= columns; i++) {
        const [dx, dy, size, there, tint, tint2, moodRoll, mirrorRoll] = rolls(place(12, k, i), 8);
        const x = i * COLUMN + (dx - 0.5) * 0.045;
        const snail = isSnail(k, x);
        if (snail !== undefined && Math.abs(x - snail) < 0.38) continue;
        // Nobody sits right behind the conductor
        const below = isSnail(k - 1, x);
        if (below !== undefined && Math.abs(x - below) < 0.15) continue;
        if (there > musicians * 1.04 && !(k < 3 && i === 0)) {
          // An empty place grows toadstools
          const shine = lit(x, y);
          const paint = paintAt(0.26 + shine * 0.22);
          for (const [mx, h] of [[-0.03, 0.05 + tint * 0.03], [0.022, 0.032 + tint2 * 0.02], [0.056, 0.022]]) {
            const foot = top(x + mx) + 0.014;
            pen.limb(paint.paper, [[x + mx, foot], [x + mx, foot - h]], [0.008, 0.006]);
            pen.form(moodRoll < 0.5 ? paint.red : paint.nut, (c) => {
              c.ellipse(x + mx, foot - h, 0.012 + h * 0.36, 0.008 + h * 0.3, 0, Math.PI, TAU);
              c.closePath();
            });
          }
          continue;
        }
        const act = ACTS[(((kindTurn + i * 3 + k * 5) % ACTS.length) + ACTS.length) % ACTS.length];
        const shine = lit(x, y - 0.04);
        const level = 0.3 + shine * 0.26;
        const paint = paintAt(level);
        const n = Math.floor(tint * brights.length + colorTurn * 7) + i * i;
        const coat = toned(look, brights[n % brights.length], level * (tint2 < 0.35 ? 0.62 : 1));
        const { species } = act;
        const skin = species === 'spider' ? toned(look, blue, level + 0.12) : species === 'moth' ? light(look, paint.nut, 0.3) : species === 'cricket' ? toned(look, lerpColor(brown, green, tint2 * 0.6), level + 0.14) : species === 'hopper' ? toned(look, lerpColor(green, near(look, 70, 0.6), tint2 * 0.6), level + 0.2) : toned(look, brown, level + 0.02);
        const bug: Bug = {
          species,
          skin,
          coat: distinct(skin, [coat, toned(look, cool[(n + 1) % cool.length] ?? green, level), look.ink], 60),
          wing: species === 'ladybird' ? paint.red : species === 'moth' ? toned(look, cool[n % cool.length] ?? green, level + 0.26) : species === 'beetle' ? toned(look, brights[(n + 2) % brights.length], level + 0.05) : light(look, skin, 0.3),
          shirt: light(look, near(look, 210, level + 0.4), 0.5),
          tie: distinct(look.pale, [toned(look, brights[(n + 3) % brights.length], level), paint.red]),
          mood: moodRoll < 0.3 ? 'smile' : (act.mood ?? 'open'),
        };
        const s = (0.19 + size * 0.024) * (1 - 0.05 * Math.min(k, 2));
        const base = top(x) + 0.012 + dy * 0.012;
        players.push({ x, y: base, draw: () => {
          // Seats: a toadstool, a pebble or bare moss
          const stand = tint2 < 0.36 ? 0.05 : tint2 < 0.6 ? 0.03 : 0;
          if (stand > 0.04) {
            pen.limb(paint.paper, [[x, base - 0.03], [x, base + 0.012]], [0.02, 0.026]);
            pen.form(paint.red, (c) => {
              c.ellipse(x, base - 0.03, 0.088, 0.034, 0, Math.PI, TAU);
              c.ellipse(x, base - 0.03, 0.088, 0.012, 0, 0, Math.PI);
            });
            pen.dots(paint.paper, 0.0075, [[x - 0.055, base - 0.038], [x + 0.03, base - 0.03], [x + 0.064, base - 0.036], [x - 0.02, base - 0.028]]);
          } else if (stand) pen.blob(toned(look, lerpColor(blue, brown, 0.35), level + 0.06), [[x - 0.09, base + 0.012], [x - 0.07, base - 0.025], [x, base - 0.034], [x + 0.075, base - 0.022], [x + 0.09, base + 0.012]]);
          else pen.disc(withAlpha(look.ink, 0.35), x, base, 0.07, 0.012);
          pen.at(x, base - stand - (stand > 0.04 ? 0.008 : 0), s, (own) => {
            drawBug(own, bug, act.hands, act.hold && ((p) => act.hold!(p, paint)), act.behind && ((p) => act.behind!(p, paint)));
            act.after?.(own, paint);
          }, (mirrorRoll - 0.5) * 0.1, mirrorRoll < 0.5, 0.024);
        } });
      }
      for (const { draw } of players) draw();
      if (role(k) === 1) {
        for (let lap = Math.floor((-half - 1) / 2.2); lap <= Math.ceil((half + 1) / 2.2); lap++) {
          const x = isSnail(k, lap * 2.2)!;
          const [tint, coatRoll] = rolls(place(13, k, lap), 2);
          const shine = lit(x, y);
          const paint = paintAt(0.36 + shine * 0.24);
          const base = top(x) + 0.02;
          pen.disc(withAlpha(look.ink, 0.35), x, base, 0.3, 0.018);
          const back = tint < 0.5;
          const main = toned(look, pick(cool.length ? cool : brights, coatRoll), 0.6);
          pen.at(x, base, 0.47, (snail) => drawSnail(snail, light(look, paint.nut, 0.15), main, light(look, main, 0.5), paint.green), 0, back, 0.013);
          const spot = x + (back ? 0.03 : -0.03);
          // The moth conducts, a halo behind it
          const halo = ctx.createRadialGradient(spot, base - 0.42, 0, spot, base - 0.42, 0.26);
          halo.addColorStop(0, withAlpha(glow, 0.4 * lights + 0.08));
          halo.addColorStop(1, withAlpha(glow, 0));
          ctx.fillStyle = halo;
          ctx.fillRect(spot - 0.26, base - 0.68, 0.52, 0.52);
          pen.at(spot, base - 0.275, 0.255, (moth) => {
            drawBug(moth, { species: 'moth', skin: light(look, paint.nut, 0.45), coat: look.ink, wing: toned(look, pick(brights, tint), 0.76), shirt: look.pale, tie: near(look, 8, 0.52), mood: 'sing' }, [[-0.33, -0.72], [0.33, -0.66]]);
            moth.line(look.pale, 0.026, [0.31, -0.62], [0.52, -1.0]);
          }, 0, false, 0.022);
        }
      }
      for (const lamp of lamps) if (lamp.k === k) {
        const [flip] = rolls(place(14, k, Math.round(lamp.x / COLUMN)), 1);
        const bulb = lamp.x + (flip < 0.5 ? 0.019 : -0.019);
        const halo = ctx.createRadialGradient(bulb, lamp.y - 0.01, 0, bulb, lamp.y - 0.01, 0.115);
        halo.addColorStop(0, withAlpha(glow, 0.75));
        halo.addColorStop(0.3, withAlpha(glow, pale * 0.55));
        halo.addColorStop(1, withAlpha(glow, 0));
        ctx.fillStyle = halo;
        ctx.fillRect(bulb - 0.115, lamp.y - 0.125, 0.23, 0.23);
        pen.at(lamp.x, lamp.y, 0.04, (worm) => drawGlowWorm(worm, grassTone(0.56, 0), glow), 0, flip < 0.5, 0.06);
      }
    }

    // ── The front seats
    const seat = 0.092;
    for (let i = -Math.ceil(half / seat) - 1; i <= half / seat + 1; i++) {
      const [dx, extra, size] = rolls(place(15, 0, i), 3);
      pen.at((i + (dx - 0.5) * 0.35) * seat, tall - 0.012 - size * 0.012, 0.078 + size * 0.02, (ant) => drawAnt(ant, toned(look, brown, 0.08), withAlpha(glow, 0.4 + lights * 0.4), extra, toned(look, brown, 0.42)), 0, false, 0.03);
    }
    pen.flat(toned(look, brown, 0.08), -half, tall + 0.03, half * 2, farY + 0.1);

    // Sparks drift up from the lights
    const spark = 0.2;
    const sparks: Dot[] = [];
    for (let j = -Math.ceil(farY / spark); j * spark < tall; j++) for (let i = -Math.ceil(half / spark); i <= half / spark; i++) {
      const [dx, dy, there] = rolls(place(16, i, j), 3);
      if (there < lights * 0.8) sparks.push([(i + dx) * spark, (j + dy) * spark]);
    }
    pen.dots(withAlpha(glow, 0.22), 0.0105, sparks);
    pen.dots(glow, 0.0042, sparks);
    ctx.restore();
    ctx.restore();
  },
};
