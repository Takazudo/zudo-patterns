import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'koalaSize', label: 'Koala Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sleepiness', label: 'Sleepiness', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'grove', label: 'Grove (leaves and trees behind)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const nth = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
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
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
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
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span, 0, 1);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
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

// ── Koalas ─────────
// One unit is about the height of a sitting koala. The wood runs through the origin of every pose.

/** Half widths of a trunk and of a branch */
const TRUNK = 0.3;
const BRANCH = 0.115;

type Mood = 'sleep' | 'snore' | 'chew' | 'peek';

interface Fur {
  main: string;
  shade: string;
  belly: string;
  inner: string;
  nose: string;
  line: string;
}

interface Kit {
  look: Look;
  furs: Fur[];
  leaves: string[];
  blossom: string;
  bubble: string;
  bird: string;
  crest: string;
  /** Asleep, or something else that this koala does when it is not */
  mood: (index: number, asleep?: Mood) => Mood;
  /** How far heads sink, 0 to 1 */
  sink: number;
}

/** A round shape with soft tufts all around */
const tufted = (x: number, y: number, r: number, tufts: number, depth: number) => Array.from({ length: tufts * 2 }, (_, i): Dot => polar(r * (i % 2 ? 1 - depth : 1), (i / tufts / 2) * TAU + 0.2, x, y));

/** A long bent gum leaf from (0, 0) down to (0, 1) */
function gumLeaf(pen: Pen, color: string, bend: number) {
  pen.form(color, (c) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(0.16 + bend, 0.2, 0.18 + bend, 0.62, bend * 0.5, 1);
    c.bezierCurveTo(-0.02 + bend * 0.4, 0.66, -0.12 + bend * 0.5, 0.3, 0, 0);
  });
  if (pen.rim > 0 && pen.pixel > 34) pen.curve(light(pen.look, color, 0.3), 0.018, [[0, 0.06], [bend * 0.7 + 0.03, 0.45], [bend * 0.55, 0.88]]);
}

/** The head has a half width of one. `dir` turns the face to the right (1) or to the left (-1). */
function drawHead(pen: Pen, { main, shade, belly, inner, nose, line }: Fur, mood: Mood, kit: Kit, dir = 0) {
  for (const side of [-1, 1]) {
    const x = side * 0.96 - dir * 0.12;
    pen.blob(main, tufted(x, -0.5, 0.58, 9, 0.13));
    pen.blob(inner, tufted(x + side * 0.03, -0.46, 0.37, 7, 0.2), 0);
  }
  pen.blob(main, [[0, -0.84], [0.62, -0.7], [0.98, -0.12], [0.9, 0.46], [0.42, 0.8], [-0.42, 0.8], [-0.9, 0.46], [-0.98, -0.12], [-0.62, -0.7]]);
  const x = dir * 0.3;
  pen.disc(belly, x, 0.52, 0.46, 0.25);
  pen.disc(light(kit.look, main, 0.28), x * 0.6, -0.5, 0.42, 0.16);
  for (const side of [-1, 1]) {
    const ex = x * 0.8 + side * 0.52;
    pen.disc(kit.blossom, ex + side * 0.12, 0.3, 0.15, 0.1);
    if (mood === 'peek' || mood === 'chew') {
      pen.disc(line, ex, 0, 0.11, 0.14);
      pen.disc(belly, ex + 0.035, -0.045, 0.04);
      if (mood === 'peek') pen.form(shade, (c) => c.ellipse(ex, 0, 0.13, 0.16, 0, Math.PI * 1.02, Math.PI * 1.98), 0);
    } else pen.arc(line, 0.085, ex, -0.06, 0.16, 0.12 * Math.PI, 0.88 * Math.PI);
  }
  // The large nose
  pen.form(nose, (c) => traceSmooth(c, [[x, -0.3], [x + 0.2, -0.2], [x + 0.27, 0.16], [x + 0.14, 0.38], [x - 0.14, 0.38], [x - 0.27, 0.16], [x - 0.2, -0.2]]), 0);
  pen.disc(lerpColor(nose, belly, 0.42), x - 0.07, -0.12, 0.07, 0.1, 0.3);
  if (mood === 'snore') {
    pen.disc(line, x, 0.58, 0.13, 0.15);
    pen.ball(kit.bubble, x + 0.5, 0.3, 0.36, 0.38, 0, 0.05);
    pen.arc(belly, 0.06, x + 0.5, 0.3, 0.23, Math.PI * 1.05, Math.PI * 1.45);
  } else if (mood === 'chew') {
    pen.at(x + 0.06, 0.56, 0.95, (leaf) => gumLeaf(leaf, kit.leaves[0], 0.18), -1.15);
    pen.arc(line, 0.06, x, 0.44, 0.16, 0.15 * Math.PI, 0.85 * Math.PI);
  } else pen.arc(shade, 0.065, x, 0.42, 0.15, 0.2 * Math.PI, 0.8 * Math.PI);
}

const headAt = (pen: Pen, x: number, y: number, fur: Fur, mood: Mood, kit: Kit, turn = 0, dir = 0, size = 0.29) => pen.at(x, y, size, (head) => drawHead(head, fur, mood, kit, dir), turn, false, 0.085);

/** An arm or a leg with dark claws at its end */
function limbOf(pen: Pen, color: string, fur: Fur, points: readonly Dot[], wide: number, spread = 1) {
  pen.limb(color, points, [wide * 1.15, wide, wide * 0.92]);
  const [a, b] = [points[points.length - 2], points[points.length - 1]];
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  for (const k of [-1, 0, 1]) pen.line(fur.nose, 0.026, polar(wide * 0.62, angle + k * 0.75 * spread, ...b), polar(wide * 1.32, angle + k * 0.55 * spread, ...b));
}

/** Pale dapples on the back side */
function dapples(pen: Pen, fur: Fur, spots: readonly Dot[]) {
  for (const [x, y] of spots) pen.disc(fur.belly, x, y, 0.035, 0.026);
}

/** Draws behind the wood first (`front` false), then in front of it */
type Pose = (pen: Pen, fur: Fur, kit: Kit, front: boolean, other: Fur, id: number) => void;

/** Clings to the side of the trunk with the cheek on the bark */
const hug: Pose = (pen, fur, kit, front, _, id) => {
  if (!front) {
    limbOf(pen, fur.shade, fur, [[-0.2, -0.2], [0.14, -0.32], [0.38, -0.3]], 0.085);
    return;
  }
  pen.blob(fur.main, [[-0.36, -0.42], [-0.12, -0.26], [-0.1, 0.12], [-0.22, 0.44], [-0.52, 0.5], [-0.76, 0.3], [-0.76, -0.02], [-0.58, -0.32]]);
  dapples(pen, fur, [[-0.66, 0.2], [-0.56, 0.32], [-0.68, 0.06], [-0.46, 0.4]]);
  limbOf(pen, fur.main, fur, [[-0.48, 0.32], [-0.18, 0.2], [0.12, 0.34]], 0.11);
  headAt(pen, -0.34, -0.42 + kit.sink * 0.05, fur, kit.mood(id), kit, 0.16 + kit.sink * 0.14, 0.7);
  limbOf(pen, fur.main, fur, [[-0.46, -0.06], [-0.16, 0.02], [0.18, -0.08]], 0.095);
};

/** Seen from behind: only ears, a round back and a dotted seat */
const backHug: Pose = (pen, fur, kit, front, _, id) => {
  if (!front) return;
  for (const side of [-1, 1]) {
    limbOf(pen, fur.shade, fur, [[side * 0.2, 0.34], [side * 0.38, 0.22], [side * 0.32, 0.04]], 0.1);
    limbOf(pen, fur.shade, fur, [[side * 0.16, -0.12], [side * 0.36, -0.2], [side * 0.3, -0.42]], 0.085);
  }
  pen.blob(fur.main, [[0, -0.3], [0.26, -0.16], [0.35, 0.16], [0.28, 0.46], [0, 0.55], [-0.28, 0.46], [-0.35, 0.16], [-0.26, -0.16]]);
  dapples(pen, fur, [[-0.14, 0.42], [0.02, 0.46], [0.16, 0.4], [-0.06, 0.34], [0.09, 0.3]]);
  headAt(pen, 0.02, -0.38, fur, kit.mood(id), kit, -0.2 - kit.sink * 0.14, -1.1);
};

/** Folded over the branch like a towel: the front half hangs down on this side */
const towel: Pose = (pen, fur, kit, front, _, id) => {
  if (!front) {
    for (const side of [-1, 1]) limbOf(pen, fur.shade, fur, [[side * 0.16, 0], [side * 0.25, 0.24], [side * 0.22, 0.42]], 0.09);
    return;
  }
  const sway = 0.05 * (id % 3) - 0.05;
  for (const side of [-1, 1]) limbOf(pen, fur.main, fur, [[side * 0.2, 0.22], [side * 0.3 + sway, 0.52], [side * 0.25 + sway * 2, 0.84]], 0.088);
  pen.blob(fur.main, [[-0.3, 0.02], [-0.22, -0.22], [0, -0.29], [0.22, -0.22], [0.3, 0.02], [0.27, 0.32], [0, 0.42], [-0.27, 0.32]]);
  dapples(pen, fur, [[-0.12, -0.16], [0.02, -0.2], [0.14, -0.14], [-0.04, -0.08], [0.09, -0.05]]);
  pen.curve(fur.shade, 0.022, [[-0.2, 0.1], [0, 0.14], [0.2, 0.1]]);
  headAt(pen, sway, 0.5, fur, kit.mood(id), kit, Math.PI + sway * 2);
};

/** Flat along the branch, the chin on the wood, two paws in the air */
const lounge: Pose = (pen, fur, kit, front, _, id) => {
  if (!front) {
    limbOf(pen, fur.shade, fur, [[-0.4, 0], [-0.36, 0.26], [-0.42, 0.46]], 0.09);
    limbOf(pen, fur.shade, fur, [[0.2, 0], [0.16, 0.24], [0.22, 0.4]], 0.08);
    return;
  }
  pen.blob(fur.main, [[-0.68, -0.12], [-0.6, -0.42], [-0.3, -0.52], [0.05, -0.42], [0.32, -0.3], [0.36, -0.04], [0, 0.02], [-0.5, 0.04]]);
  dapples(pen, fur, [[-0.56, -0.2], [-0.5, -0.32], [-0.42, -0.2], [-0.36, -0.36]]);
  limbOf(pen, fur.main, fur, [[-0.42, -0.14], [-0.56, 0.18], [-0.5, 0.46]], 0.11);
  limbOf(pen, fur.main, fur, [[0.1, -0.14], [0.02, 0.2], [0.08, 0.52]], 0.09);
  headAt(pen, 0.42, -0.18 + kit.sink * 0.05, fur, kit.mood(id, 'snore'), kit, 0.1 + kit.sink * 0.16, 0.2);
};

/** Sits in the fork, arms on the belly, the head has sunk */
const sit: Pose = (pen, fur, kit, front, _, id) => {
  if (!front) return;
  pen.blob(fur.main, [[-0.02, -0.72], [0.22, -0.56], [0.34, -0.2], [0.26, 0.06], [0, 0.12], [-0.28, 0.06], [-0.34, -0.2], [-0.24, -0.56]]);
  pen.blob(fur.belly, [[0, -0.6], [0.15, -0.44], [0.2, -0.16], [0, 0.02], [-0.2, -0.16], [-0.15, -0.44]], 0);
  for (const side of [-1, 1]) {
    limbOf(pen, fur.main, fur, [[side * 0.2, -0.04], [side * 0.36, 0.04], [side * 0.3, 0.24]], 0.105);
    pen.limb(fur.main, [[side * 0.25, -0.46], [side * 0.32, -0.22], [side * 0.05, -0.18]], [0.1, 0.088, 0.075]);
  }
  headAt(pen, 0.03, -0.76 + kit.sink * 0.13, fur, kit.mood(id), kit, 0.08 + kit.sink * 0.2);
};

/** Leans back against the trunk with the legs up */
const recline: Pose = (pen, fur, kit, front, _, id) => {
  if (!front) return;
  limbOf(pen, fur.shade, fur, [[0.16, -0.18], [0.44, -0.34], [0.68, -0.2]], 0.1);
  pen.blob(fur.main, [[-0.36, -0.62], [-0.12, -0.6], [0.14, -0.4], [0.3, -0.14], [0.2, 0.06], [-0.1, 0.08], [-0.36, -0.06], [-0.44, -0.36]]);
  pen.blob(fur.belly, [[-0.14, -0.52], [0.06, -0.36], [0.2, -0.14], [0.06, -0.06], [-0.14, -0.22]], 0);
  limbOf(pen, fur.main, fur, [[0.08, -0.02], [0.4, -0.12], [0.66, 0.02]], 0.11);
  pen.limb(fur.main, [[-0.22, -0.4], [-0.02, -0.16], [0.16, -0.22]], [0.1, 0.088, 0.075]);
  headAt(pen, -0.24, -0.74, fur, kit.mood(id, 'snore'), kit, -0.3 - kit.sink * 0.2, 0.3);
};

/** Two friends, one arm around the neighbour */
const pair: Pose = (pen, fur, kit, front, other, id) => {
  if (!front) return;
  for (const side of [1, -1]) {
    const own = side > 0 ? other : fur;
    pen.at(side * 0.27, 0, 0.94, (p) => {
      p.blob(own.main, [[0, -0.7], [0.22, -0.54], [0.31, -0.2], [0.24, 0.06], [0, 0.11], [-0.24, 0.06], [-0.31, -0.2], [-0.22, -0.54]]);
      p.blob(own.belly, [[0, -0.56], [0.14, -0.4], [0.17, -0.14], [0, 0.02], [-0.17, -0.14], [-0.14, -0.4]], 0);
      for (const k of [-1, 1]) limbOf(p, own.main, own, [[k * 0.16, -0.04], [k * 0.27, 0.06], [k * 0.22, 0.24]], 0.095);
      p.limb(own.main, [[side * 0.24, -0.44], [side * 0.3, -0.2], [side * 0.06, -0.14]], [0.095, 0.084, 0.07]);
    });
  }
  headAt(pen, 0.2, -0.74 + kit.sink * 0.06, other, kit.mood(id + 1), kit, -0.24 - kit.sink * 0.1);
  headAt(pen, -0.24, -0.68 + kit.sink * 0.06, fur, kit.mood(id), kit, 0.34 + kit.sink * 0.1);
  limbOf(pen, fur.main, fur, [[-0.12, -0.38], [0.14, -0.32], [0.4, -0.38]], 0.082);
};

/** A mother asleep on all fours, the child on her back is wide awake and eats */
const mother: Pose = (pen, fur, kit, front, other, id) => {
  if (!front) {
    limbOf(pen, fur.shade, fur, [[0.24, -0.1], [0.3, 0.06], [0.22, 0.2]], 0.085);
    limbOf(pen, fur.shade, fur, [[-0.24, -0.1], [-0.2, 0.08], [-0.26, 0.2]], 0.095);
    return;
  }
  pen.blob(fur.main, [[-0.6, -0.2], [-0.52, -0.52], [-0.2, -0.64], [0.14, -0.56], [0.34, -0.32], [0.26, -0.06], [-0.1, 0.02], [-0.5, 0.02]]);
  dapples(pen, fur, [[-0.5, -0.24], [-0.46, -0.12], [-0.38, -0.2], [-0.4, -0.34]]);
  limbOf(pen, fur.main, fur, [[-0.34, -0.16], [-0.4, 0.02], [-0.24, 0.13]], 0.115);
  limbOf(pen, fur.main, fur, [[0.14, -0.22], [0.18, -0.02], [0.32, 0.12]], 0.095);
  headAt(pen, 0.42, -0.4 + kit.sink * 0.1, fur, kit.mood(id), kit, 0.12 + kit.sink * 0.14, 0.4);
  pen.at(-0.24, -0.6, 0.56, (p) => {
    p.blob(other.main, [[0, -0.66], [0.24, -0.4], [0.28, 0], [0, 0.14], [-0.28, 0], [-0.24, -0.4]]);
    p.blob(other.belly, [[0.02, -0.5], [0.15, -0.28], [0.13, -0.02], [-0.12, -0.02], [-0.12, -0.28]], 0);
    for (const k of [-1, 1]) limbOf(p, other.main, other, [[k * 0.18, -0.02], [k * 0.36, 0.06], [k * 0.4, 0.24]], 0.095);
    headAt(p, 0.03, -0.74, other, 'chew', kit, -0.08, 0.2, 0.33);
    limbOf(p, other.main, other, [[0.2, -0.36], [0.4, -0.28], [0.42, -0.46]], 0.075);
  }, 0, false, 0.036);
};

/** Hangs by the armpits, the rest dangles */
const dangle: Pose = (pen, fur, kit, front, _, id) => {
  if (!front) {
    const sway = ((id % 3) - 1) * 0.06;
    for (const side of [-1, 1]) limbOf(pen, side > 0 ? fur.main : fur.shade, fur, [[side * 0.14, 0.5], [side * 0.17 + sway, 0.72], [side * 0.15 + sway * 2, 0.96]], 0.1);
    pen.blob(fur.main, [[0, -0.16], [0.24, 0], [0.27 + sway * 0.5, 0.36], [0.18 + sway, 0.62], [sway, 0.68], [-0.18 + sway, 0.62], [-0.27 + sway * 0.5, 0.36], [-0.24, 0]]);
    pen.blob(fur.belly, [[0, 0.1], [0.15, 0.2], [0.16 + sway * 0.5, 0.42], [sway, 0.56], [-0.16 + sway * 0.5, 0.42], [-0.15, 0.2]], 0);
    return;
  }
  headAt(pen, 0, -0.24 + kit.sink * 0.06, fur, kit.mood(id), kit, -0.1 - kit.sink * 0.14);
  for (const side of [-1, 1]) limbOf(pen, fur.main, fur, [[side * 0.24, -0.06], [side * 0.4, -0.12], [side * 0.44, 0.17]], 0.085);
};

/** Rolled up: a ball with two ears, nothing else to see */
const ball: Pose = (pen, fur, kit, front, _, id) => {
  if (!front) return;
  pen.ball(fur.main, -0.02, -0.32, 0.42, 0.39);
  pen.arc(fur.shade, 0.024, 0.02, -0.28, 0.33, 0.25 * Math.PI, 1.05 * Math.PI);
  dapples(pen, fur, [[-0.3, -0.2], [-0.24, -0.1], [-0.12, -0.06], [-0.26, -0.32], [-0.14, -0.18]]);
  headAt(pen, 0.16, -0.4, fur, kit.mood(id), kit, 0.7 + kit.sink * 0.3, 0.5);
  limbOf(pen, fur.main, fur, [[-0.2, 0], [0.04, -0.02], [0.28, -0.08]], 0.095);
  pen.limb(fur.main, [[0.42, -0.3], [0.44, -0.12], [0.24, -0.16]], [0.085, 0.08, 0.075]);
};

/** On the way down, and nothing can wake this one */
const faller: Pose = (pen, fur, kit, front) => {
  if (!front) return;
  pen.at(0.02, 0.62, 1, (p) => {
    for (const [x, y, long] of [[-0.44, -0.5, 0.3], [-0.18, -0.74, 0.34], [0.12, -0.78, 0.3], [0.4, -0.56, 0.26]]) p.line(kit.look.night ? kit.look.pale : fur.shade, 0.022, [x, y], [x, y - long]);
    p.at(0, 0, 1, (q) => {
      for (const [side, y] of [[-1, 0.18], [1, 0.12]]) limbOf(q, fur.main, fur, [[side * 0.16, 0.16], [side * 0.38, y + 0.12], [side * 0.48, y - 0.1]], 0.105);
      q.blob(fur.main, [[0, -0.42], [0.24, -0.28], [0.32, 0.04], [0.2, 0.28], [0, 0.32], [-0.2, 0.28], [-0.32, 0.04], [-0.24, -0.28]]);
      q.blob(fur.belly, [[0, -0.3], [0.15, -0.14], [0.17, 0.08], [0, 0.22], [-0.17, 0.08], [-0.15, -0.14]], 0);
      for (const [side, y] of [[-1, -0.5], [1, -0.36]]) limbOf(q, fur.main, fur, [[side * 0.2, -0.2], [side * 0.44, -0.26], [side * 0.58, y]], 0.088);
      headAt(q, 0.02, -0.5, fur, 'sleep', kit, 0.16);
    }, 2.5);
  });
};

/** The cockatoo has given up: beak closed, crest down, one wing over an ear */
const cockatoo: Pose = (pen, _, kit, front) => {
  if (!front) return;
  const { bird, crest, look } = kit;
  const shade = deep(look, bird, 0.2);
  pen.limb(shade, [[-0.14, -0.2], [-0.26, 0.14], [-0.3, 0.42]], [0.12, 0.1, 0.05]);
  for (const x of [-0.04, 0.08]) pen.line(deep(look, crest, 0.5), 0.04, [x, -0.06], [x + 0.02, -0.12]);
  pen.blob(bird, [[-0.02, -0.72], [0.17, -0.5], [0.2, -0.22], [0.06, -0.06], [-0.14, -0.1], [-0.24, -0.34], [-0.18, -0.58]]);
  for (const [k, dy] of [[0, 0], [1, 0.07], [2, 0.14]] as const) pen.limb(crest, [[-0.02, -0.92 + dy * 0.4], [-0.18, -0.96 + dy], [-0.34 + k * 0.03, -0.84 + dy]], [0.05, 0.036, 0.014]);
  pen.ball(bird, 0.03, -0.8, 0.19, 0.18);
  pen.form(deep(look, look.ink, 0), (c) => {
    c.moveTo(0.18, -0.88);
    c.quadraticCurveTo(0.36, -0.86, 0.3, -0.64);
    c.quadraticCurveTo(0.24, -0.72, 0.16, -0.72);
    c.closePath();
  }, 0);
  pen.line(look.ink, 0.03, [0.03, -0.82], [0.13, -0.8]);
  pen.disc(kit.blossom, 0.08, -0.72, 0.05, 0.035);
  pen.blob(bird, [[-0.2, -0.5], [-0.02, -0.52], [0.04, -0.34], [-0.02, -0.12], [-0.18, 0.02], [-0.25, -0.24]]);
  for (const y of [-0.38, -0.28, -0.18]) pen.curve(shade, 0.018, [[-0.2, y], [-0.1, y + 0.04], [0, y]]);
};

/** What sits on a branch, with its distance from the trunk. A fork seat leans on the trunk. */
const SEATS: readonly { pose: Pose; out: number }[] = [
  { pose: towel, out: 0.98 },
  { pose: sit, out: 0.72 },
  { pose: lounge, out: 1.02 },
  { pose: pair, out: 1 },
  { pose: dangle, out: 1.02 },
  { pose: mother, out: 1 },
  { pose: recline, out: 0.76 },
  { pose: faller, out: 1.05 },
  { pose: ball, out: 0.8 },
  { pose: cockatoo, out: 0.8 },
];

// scheme-mode: semantic
export const koalaEucalyptusNaps: PatternGenerator = {
  name: 'koala-eucalyptus-naps',
  displayName: 'Koala Eucalyptus Naps',
  description: 'Koalas sleep all over a grove of pale gum trees: folded over a branch like a towel, arms around the trunk or around a friend, one falls and does not wake, a child on a back chews, and a cockatoo has given up',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const koalaSize = getParam(options, paramDefs, 'koalaSize');
    const sleepiness = getParam(options, paramDefs, 'sleepiness');
    const grove = getParam(options, paramDefs, 'grove');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.235 * koalaSize, 46);
    const [slideX, slideY, firstSeat, strideRoll, firstFur, flip] = rolls(forkRand(rand), 6);
    const treeAt = forkPlaces(rand);
    const koalaAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);
    const backAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const level = (day: number, dark: number) => (night ? dark : day);

    // ── Colours
    const grey = (hue: number, at: number, by: number) => lerpColor(near(look, hue, at), lerpColor(ink, pale, night ? at * 0.9 : at), single ? 0 : by);
    const air = night ? toned(look, lerpColor(bg, near(look, 170, 0.3), 0.55), 0.2) : lerpColor(bg, near(look, 150, 0.66), single ? 0.42 : 0.34);
    const furs = ([[212, 0.54, 0.5], [225, 0.66, 0.62], [25, 0.5, 0.45], [290, 0.5, 0.55]] as const).map(([hue, at, by]): Fur => {
      const main = grey(hue, at * level(1, 0.92), by);
      return {
        main,
        shade: deep(look, main, 0.26),
        belly: light(look, main, 0.72),
        inner: lerpColor(light(look, main, 0.6), near(look, 8, 0.72), single ? 0 : 0.35),
        nose: deep(look, main, 0.82),
        line: deep(look, main, 0.88),
      };
    });
    const bark = lerpColor(toned(look, pale, level(0.97, 0.82)), near(look, 40, 0.8), single ? 0.05 : 0.18);
    const peels = [near(look, 16, level(0.62, 0.52)), near(look, 42, level(0.74, 0.62)), near(look, 150, level(0.62, 0.5)), near(look, 28, level(0.44, 0.36))].map((color) => lerpColor(color, bark, 0.22));
    const leaves = [near(look, 145, level(0.4, 0.42)), near(look, 165, level(0.52, 0.52)), near(look, 120, level(0.3, 0.32))];
    const kit: Kit = {
      look,
      furs,
      leaves,
      blossom: near(look, 6, level(0.62, 0.64)),
      bubble: light(look, air, night ? 0.45 : 0.75),
      bird: toned(look, pale, 0.98),
      crest: near(look, 46, 0.76),
      mood: (index, asleep = 'sleep') => ((index * 0.618034) % 1 < sleepiness ? asleep : index % 2 ? 'peek' : 'chew'),
      sink: sleepiness,
    };

    // ── The forest behind: pale trunks, leaves and sleeping balls in two flat tones
    const [far, farther] = [lerpColor(air, near(look, 160, level(0.42, 0.4)), 0.34), lerpColor(air, near(look, 160, level(0.5, 0.36)), 0.17)];
    pen.flat(air, -halfX, -halfY, halfX * 2, halfY * 2);
    for (const [layer, tone, pitch, wide] of [[0, farther, 0.92, 0.13], [1, far, 1.55, 0.19]] as const) {
      for (let i = Math.floor(-halfX / pitch) - 1; i * pitch < halfX + 1; i++) {
        const [shift, there, lean, size] = rolls(backAt(layer, i), 4);
        if (there > 0.35 + grove * 0.75) continue;
        const x = (i + 0.2 + shift * 0.6) * pitch;
        const at = (y: number) => x + Math.sin(y * 0.6 + lean * 6) * 0.12;
        const spine: Dot[] = [];
        for (let y = (Math.floor(-halfY / 0.7) - 1) * 0.7; y < halfY + 1.4; y += 0.7) spine.push([at(y), y]);
        pen.limb(tone, spine, [wide * (0.8 + size * 0.5)], 0);
        for (let k = Math.floor(-halfY / 1.9) - 1; k * 1.9 < halfY + 1; k++) {
          const own = rolls(backAt(layer, i, k), 5);
          const y = (k + own[0]) * 1.9;
          const side = own[1] < 0.5 ? -1 : 1;
          pen.limb(tone, [[at(y), y], [at(y) + side * 0.4, y - 0.2], [at(y) + side * 0.7, y - 0.8]], [0.08, 0.06, 0.02], 0);
          if (own[2] < 0.55) pen.at(at(y) + side * 0.3, y - 0.42, 0.8 + own[3] * 0.15, (p) => {
            p.disc(tone, 0, 0, 0.32, 0.36);
            p.disc(tone, 0, -0.34, 0.25, 0.22);
            for (const ear of [-1, 1]) p.disc(tone, ear * 0.24, -0.48, 0.14);
          }, side * 0.2);
          else for (let n = 0; n < 5; n++) pen.at(at(y) + side * 0.7, y - 0.8, 0.5 + own[4] * 0.2, (p) => gumLeaf(p, tone, 0.1), (n - 2) * 0.45, n % 2 === 0, 0);
        }
      }
    }

    // ── Trees in front: columns with a branch in every row, to the left and to the right by turns
    const [across, down] = [2.42, 1.82];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const turnFirst = flip < 0.5 ? 0 : 1;
    const seatStride = pick([1, 3, 7, 9], strideRoll);
    interface Tree {
      col: number;
      at: (y: number) => number;
      wide: (y: number) => number;
      rows: { row: number; y: number; side: number }[];
    }
    const trees: Tree[] = [];
    for (let col = Math.floor((-halfX - offX) / across) - 1; offX + (col - 1) * across < halfX + 1; col++) {
      const [bend, phase, stagger] = rolls(treeAt(col), 3);
      const x = offX + col * across;
      const at = (y: number) => x + Math.sin(y * 0.75 + phase * TAU) * (0.08 + bend * 0.12);
      const rows: Tree['rows'] = [];
      const lift = offY + (wrapIndex(col, 2) * 0.24 + (stagger - 0.5) * 0.3) * down;
      for (let row = Math.floor((-halfY - lift) / down) - 1; lift + row * down < halfY + 2.6; row++) rows.push({ row, y: lift + row * down, side: wrapIndex(row + turnFirst, 2) ? 1 : -1 });
      trees.push({ col, at, wide: (y) => TRUNK * (0.94 + Math.sin(y * 1.7 + phase * 9) * 0.08), rows });
    }
    /** The branch and where it is `out` units away from the trunk */
    const branchOf = ({ at }: Tree, { y, side }: Tree['rows'][number]) => {
      const x = at(y);
      const points: Dot[] = [[x, y + 0.2], [x + side * 0.42, y + 0.02], [x + side * 1.05, y - 0.04], [x + side * 1.55, y - 0.22], [x + side * 1.86, y - 0.66], [x + side * 1.98, y - 1.2]];
      return points;
    };
    const leafGroup = (x: number, y: number, count: number, size: number, own: number[], spread = 1) => {
      for (let n = 0; n < count; n++) {
        const roll = own[n % own.length];
        const angle = ((n + 0.5) / count - 0.5) * 2 * spread + (roll - 0.5) * 0.3;
        pen.at(x, y, size * (0.8 + roll * 0.36), (p) => gumLeaf(p, nth(leaves, n + Math.floor(roll * 3)), 0.06 + roll * 0.14), angle, n % 2 === 0, 0.05);
      }
    };
    const seated = trees.flatMap((tree) => tree.rows.map((node) => {
      const own = rolls(koalaAt(tree.col, node.row), 6);
      const serial = (node.row * 3 + tree.col * 4) * seatStride + Math.floor(firstSeat * SEATS.length);
      const seat = nth(SEATS, serial);
      const coat = node.row + tree.col * 2 + Math.floor(firstFur * 4);
      const x = tree.at(node.y) + node.side * seat.out;
      return { tree, node, own, seat, x, y: node.y - BRANCH - 0.02 + (seat.out > 0.9 ? 0 : 0.02), fur: nth(furs, coat), other: nth(furs, coat + 1), id: wrapIndex(node.row * 5 + tree.col * 3, 97) };
    }));
    const fallers = seated.filter(({ seat }) => seat.pose === faller);
    /** Nobody sleeps right where another one falls past */
    const isFree = (x: number, y: number, reach: number) => fallers.every((guest) => Math.hypot(guest.x - x, guest.y + 0.62 - y) > reach);
    const guests = seated.filter(({ seat, x, y }) => seat.pose === faller || isFree(x, y - 0.35, 1.15));
    const climbers = trees.flatMap((tree) => tree.rows.flatMap((node) => {
      const own = rolls(koalaAt(tree.col, node.row, 1), 4);
      const y = node.y - down * 0.37;
      if (wrapIndex(node.row + tree.col, 2) === 1 && own[0] > 0.35) return [];
      if (!isFree(tree.at(y) - node.side * 0.45, y, 1.15)) return [];
      return [{ tree, x: tree.at(y), y, mirror: node.side < 0, pose: own[1] < 0.55 ? hug : backHug, fur: nth(furs, node.row * 3 + tree.col + 1 + Math.floor(firstFur * 4)), id: wrapIndex(node.row * 7 + tree.col * 2 + 1, 97) }];
    }));
    const visible = (x: number, y: number) => Math.abs(x) < halfX + 1.2 && Math.abs(y) < halfY + 1.3;
    const seatPen = (guest: (typeof guests)[number], front: boolean) => {
      if (visible(guest.x, guest.y)) pen.at(guest.x, guest.y, 1, (p) => guest.seat.pose(p, guest.fur, kit, front, guest.other, guest.id), 0, guest.node.side < 0);
    };
    const climbPen = (climber: (typeof climbers)[number], front: boolean) => {
      if (visible(climber.x, climber.y)) pen.at(climber.x, climber.y, 1, (p) => climber.pose(p, climber.fur, kit, front, climber.fur, climber.id), 0, climber.mirror);
    };

    // Branch tips and their leaves hang behind the trunks
    for (const tree of trees) for (const node of tree.rows) {
      const points = branchOf(tree, node);
      const own = rolls(leafAt(tree.col, node.row), 9);
      pen.limb(bark, points.slice(2), [BRANCH * 0.96, 0.088, 0.06, 0.03]);
      const [tipX, tipY] = points[5];
      if (visible(tipX, tipY)) {
        leafGroup(tipX, tipY, Math.round(3 + grove * 5), 0.74, own, 1.5);
        const [bx, by] = points[4];
        leafGroup(bx, by, Math.round(1 + grove * 2), 0.62, own.slice(3), 0.9);
        if (own[8] < 0.55) for (const [dx, dy] of [[-0.1, 0.1], [0.1, 0.16]]) {
          for (let n = 0; n < 9; n++) pen.line(kit.blossom, 0.024, [tipX + dx, tipY + dy], polar(0.13, Math.PI * (0.02 + n * 0.12), tipX + dx, tipY + dy));
          pen.ball(leaves[2], tipX + dx, tipY + dy - 0.02, 0.055, 0.05);
        }
      }
    }
    for (const guest of guests) seatPen(guest, false);
    for (const climber of climbers) climbPen(climber, false);

    // Trunks with peeling bark, one smooth shape with their branches
    for (const tree of trees) {
      const { at, wide } = tree;
      const [left, right]: [Dot[], Dot[]] = [[], []];
      for (let y = (Math.floor(-halfY / 0.35) - 2) * 0.35; y < halfY + 1; y += 0.35) {
        left.push([at(y) - wide(y), y]);
        right.push([at(y) + wide(y), y]);
      }
      const outline = [...left, ...[...right].reverse()];
      const trace = (c: Ctx) => traceSmooth(c, outline);
      const arms = tree.rows.map((node) => branchOf(tree, node).slice(0, 3));
      for (const points of arms) pen.limb(bark, points, [0.2, 0.135, BRANCH * 0.96]);
      pen.form(bark, trace);
      for (const points of arms) pen.limb(bark, points, [0.2, 0.135, BRANCH * 0.96], 0);
      pen.clip(trace, () => {
        for (let k = Math.floor((-halfY - 1) / 0.36); k * 0.36 < halfY + 1; k++) {
          const own = rolls(treeAt(tree.col, k), 5);
          const [x, y] = [at(k * 0.36) + (own[0] - 0.5) * TRUNK * 1.9, k * 0.36];
          const [long, thin] = [0.34 + own[1] * 0.56, 0.06 + own[2] * 0.09];
          const color = nth(peels, k + Math.floor(own[3] * 2.4));
          pen.form(color, (c) => {
            c.moveTo(x, y - long);
            c.bezierCurveTo(x + thin * 1.6, y - long * 0.4, x + thin * 0.8, y + long * 0.5, x + thin * 0.3, y + long);
            c.bezierCurveTo(x - thin * 1.5, y + long * 0.4, x - thin * 0.8, y - long * 0.5, x, y - long);
          }, 0);
          if (own[4] < 0.45) pen.curve(deep(look, bark, 0.32), 0.016, [[x - thin * 2, y + 0.12], [x - thin, y + 0.15], [x + thin, y + 0.13]]);
        }
        const shade = right.map(([x, y]): Dot => [x - 0.09, y]);
        pen.poly(withAlpha(ink, night ? 0.24 : 0.12), [...right, ...shade.reverse()], 0);
      });
      // Long strips that have come off
      for (let k = Math.floor((-halfY - 1) / 1.5); k * 1.5 < halfY + 1; k++) {
        const own = rolls(treeAt(tree.col, k, 1), 4);
        const y = (k + own[0]) * 1.5;
        const side = own[1] < 0.5 ? -1 : 1;
        const x = at(y) + side * (wide(y) - 0.04);
        pen.limb(nth(peels, Math.floor(own[2] * 4)), [[x, y - 0.42], [x + side * 0.05, y - 0.1], [x + side * 0.17, y + 0.2], [x + side * 0.14, y + 0.46]], [0.03, 0.06, 0.05, 0.01]);
      }
    }
    // A few leaves and twigs on the trunks, below the sleepers
    for (const tree of trees) for (const node of tree.rows) {
      const own = rolls(leafAt(tree.col, node.row, 1), 8);
      if (own[7] > grove * 0.8) continue;
      const y = node.y + 0.16;
      leafGroup(tree.at(y) - node.side * TRUNK * 0.8, y, Math.round(2 + grove * 2), 0.56, own, 0.8);
    }
    for (const climber of climbers) climbPen(climber, true);
    for (const guest of guests) seatPen(guest, true);

    ctx.restore();
  },
};
