import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tubeWidth', label: 'Tube Width', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hamsters', label: 'Hamsters', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'rooms', label: 'Rooms', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between two places of the network, in shares of the canvas's short side. */
const PITCH_X = 0.385;
const PITCH_Y = 0.34;
const TUBE = 0.09;
/** Rooms are written in a box one unit high and this much wide. */
const ROOM = 0.228;
const ROOM_WIDE = 1.12;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  water: string;
  leaf: string;
  sun: string;
  blush: string;
  brights: string[];
  furs: string[];
  /** Pixels across a tube */
  pixel: number;
}

// ── Shapes ──────────────────────────────────────────────────────────────────

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  ctx.stroke();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  ctx.closePath();
  ctx.fill();
}

/** A soft closed shape through its points. */
function blob(ctx: Ctx, color: string, points: readonly Dot[]) {
  const n = points.length;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  ctx.fill();
}

/** The middle line of a tube. `at` finds a place along it and to its side. */
class Track {
  readonly along: number[] = [0];
  readonly length: number;
  private readonly heading: Dot[];
  constructor(readonly points: readonly Dot[]) {
    for (let i = 1; i < points.length; i++) {
      this.along.push(this.along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    }
    this.length = this.along[points.length - 1];
    this.heading = points.map((_, i) => {
      const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
      const span = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[0] - a[0]) / span, (b[1] - a[1]) / span];
    });
  }
  /** Point, then the direction of the track there. Runs straight on past both ends. */
  frame(s: number): [number, number, number, number] {
    const { along, points, heading } = this;
    let i = 1;
    while (i < points.length - 1 && along[i] < s) i++;
    const [a, b] = [points[i - 1], points[i]];
    const span = along[i] - along[i - 1] || 1;
    const t = (s - along[i - 1]) / span;
    const u = Math.max(0, Math.min(1, t));
    const [p, q] = [heading[i - 1], heading[i]];
    const [tx, ty] = [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u];
    const size = Math.hypot(tx, ty) || 1;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, tx / size, ty / size];
  }
  at(s: number, side: number): Dot {
    const [x, y, tx, ty] = this.frame(s);
    return [x - ty * side, y + tx * side];
  }
}

// ── Hamsters ────────────────────────────────────────────────────────────────

interface Fur {
  coat: string;
  dark: string;
  cream: string;
  skin: string;
  ink: string;
  marking: number;
}

function furOf(look: Look, roll: number): Fur {
  const coat = pick(look.furs, (roll * 7.3) % 1);
  const { ink, pale, blush } = look;
  return { coat, dark: lerpColor(coat, ink, 0.32), cream: lerpColor(coat, pale, 0.86), skin: lerpColor(blush, pale, 0.45), ink, marking: roll };
}

function seed(ctx: Ctx, look: Look, x: number, y: number, size: number, turn: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  const shell = lerpColor(look.ink, look.pale, 0.08);
  blob(ctx, shell, [[0, -0.6], [0.3, 0.05], [0.2, 0.45], [-0.2, 0.45], [-0.3, 0.05]]);
  for (const side of [-1, 0, 1]) line(ctx, lerpColor(look.pale, look.ink, 0.08), 0.07, [[side * 0.03, -0.3], [side * 0.15, 0.05], [side * 0.1, 0.34]]);
  ctx.restore();
}

type Mood = 'run' | 'carry' | 'stuck' | 'climb';

/** A hamster from the side, bent along a track. `w` is the width of the tube. */
function tubeHamster(ctx: Ctx, look: Look, fur: Fur, track: Track, middle: number, ahead: number, down: number, w: number, mood: Mood, long = 1) {
  const fat = mood === 'stuck' ? 1.3 : 1;
  const on = (u: number, v: number): Dot => track.at(middle + ahead * u * w * long, down * v * w * fat);
  const map = (points: readonly Dot[]) => points.map(([u, v]) => on(u, v));
  const spot = (color: string, u: number, v: number, r: number) => disc(ctx, color, ...on(u, v), r * w);
  spot(fur.skin, -0.88, 0.14, 0.075);
  const stride = mood === 'run' ? [0.6, 0.3, -0.36, -0.72] : [0.5, 0.26, -0.34, -0.56];
  for (const [i, u] of stride.entries()) blob(ctx, fur.skin, map([[u - 0.1, 0.37], [u + 0.06, 0.36], [u + 0.15, 0.42], [u + 0.04, 0.465 - (i % 2) * 0.03], [u - 0.1, 0.45]]));
  spot(fur.dark, 0.24, -0.35, 0.115);
  blob(ctx, fur.coat, map([[-0.86, 0.12], [-0.8, -0.18], [-0.52, -0.4], [-0.1, -0.44], [0.28, -0.41], [0.56, -0.36], [0.77, -0.17], [0.92, 0.06], [0.78, 0.26], [0.5, 0.38], [0, 0.42], [-0.46, 0.42], [-0.76, 0.34]]));
  if (fur.marking < 0.3) {
    blob(ctx, fur.cream, map([[-0.4, -0.415], [-0.16, -0.44], [0.02, -0.435], [0.06, 0], [0.0, 0.42], [-0.3, 0.42], [-0.32, 0]]));
  } else if (fur.marking < 0.62) {
    blob(ctx, fur.dark, map([[-0.78, -0.18], [-0.5, -0.39], [-0.1, -0.43], [0.24, -0.4], [0.2, -0.34], [-0.1, -0.34], [-0.46, -0.28]]));
  }
  blob(ctx, fur.cream, map([[0.88, 0.1], [0.66, 0.02], [0.42, 0.08], [0.2, 0.2], [-0.2, 0.24], [-0.6, 0.3], [-0.62, 0.385], [-0.3, 0.42], [0.1, 0.42], [0.5, 0.375], [0.76, 0.265]]));
  if (mood === 'stuck' || mood === 'carry') blob(ctx, lerpColor(fur.cream, fur.coat, 0.22), map([[0.72, 0.12], [0.5, 0.06], [0.3, 0.18], [0.36, 0.34], [0.56, 0.36], [0.74, 0.25]]));
  spot(fur.coat, 0.36, -0.36, 0.12);
  spot(fur.skin, 0.365, -0.35, 0.07);
  spot(fur.ink, 0.63, -0.1, mood === 'stuck' ? 0.078 : 0.066);
  if (look.pixel > 13) spot(look.pale, 0.655, -0.125, 0.024);
  spot(lerpColor(fur.skin, look.blush, 0.6), 0.91, 0.055, 0.05);
  if (look.pixel > 24) {
    disc(ctx, withAlpha(look.blush, 0.4), ...on(0.62, 0.13), 0.065 * w);
    for (const v of [0.08, 0.14]) line(ctx, withAlpha(fur.ink, 0.5), 0.014 * w, map([[0.76, v], [0.62, v + (v - 0.1) * 1.4]]));
    line(ctx, withAlpha(fur.ink, 0.6), 0.02 * w, map([[0.88, 0.12], [0.8, 0.18]]));
  }
  if (mood === 'carry') {
    const [x, y] = on(0.99, 0.16);
    const [, , tx, ty] = track.frame(middle + ahead * 0.99 * w * long);
    seed(ctx, look, x, y, 0.34 * w, Math.atan2(ty * ahead, tx * ahead) + Math.PI * 0.82);
  }
}

interface Pose {
  x: number;
  y: number;
  size: number;
  flip?: boolean;
  /** Where the front paw goes, in the hamster's own box */
  hand?: Dot;
  shut?: boolean;
  full?: boolean;
}

/** A hamster sitting upright, seen from the side. */
function sitter(ctx: Ctx, look: Look, fur: Fur, { x, y, size, flip, hand = [0.4, -0.4], shut, full }: Pose, held?: () => void) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(flip ? -size : size, size);
  disc(ctx, fur.skin, -0.42, -0.1, 0.07);
  disc(ctx, fur.dark, -0.14, -0.9, 0.12);
  blob(ctx, fur.coat, [[-0.32, 0], [-0.45, -0.26], [-0.36, -0.58], [-0.22, -0.8], [0.02, -0.96], [0.26, -0.88], [0.43, -0.7], [0.36, -0.54], [0.37, -0.25], [0.28, 0]]);
  if (fur.marking < 0.3) blob(ctx, fur.cream, [[-0.43, -0.32], [-0.38, -0.54], [0, -0.5], [0.36, -0.45], [0.36, -0.25], [0, -0.24]]);
  blob(ctx, fur.cream, [[0.41, -0.66], [0.2, -0.63], [0.1, -0.4], [0.06, -0.14], [0.18, -0.02], [0.29, -0.06], [0.36, -0.3], [0.34, -0.54]]);
  if (full) blob(ctx, lerpColor(fur.cream, fur.coat, 0.25), [[0.34, -0.66], [0.12, -0.7], [0, -0.55], [0.12, -0.43], [0.34, -0.48]]);
  disc(ctx, fur.skin, 0.2, -0.015, 0.14, 0.05);
  disc(ctx, fur.skin, -0.16, -0.015, 0.14, 0.05);
  disc(ctx, fur.coat, 0.0, -0.92, 0.13);
  disc(ctx, fur.skin, 0.005, -0.91, 0.075);
  if (shut) line(ctx, fur.ink, 0.03, [[0.14, -0.76], [0.2, -0.735], [0.26, -0.76]]);
  else {
    disc(ctx, fur.ink, 0.2, -0.77, 0.062);
    if (look.pixel > 20) disc(ctx, look.pale, 0.222, -0.795, 0.022);
  }
  disc(ctx, lerpColor(fur.skin, look.blush, 0.6), 0.43, -0.7, 0.045);
  if (look.pixel > 26) disc(ctx, withAlpha(look.blush, 0.4), 0.2, -0.6, 0.06);
  held?.();
  line(ctx, lerpColor(fur.coat, fur.dark, 0.35), 0.13, [[0.06, -0.42], [hand[0] * 0.8, hand[1]]]);
  disc(ctx, fur.skin, hand[0], hand[1], 0.07);
  ctx.restore();
}

/** Only the head, looking at us, with two paws on whatever is in front. */
function face(ctx: Ctx, look: Look, fur: Fur, x: number, y: number, size: number, paws = true) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  for (const side of [-1, 1]) {
    disc(ctx, fur.coat, side * 0.34, -0.36, 0.17);
    disc(ctx, fur.skin, side * 0.34, -0.35, 0.095);
  }
  blob(ctx, fur.coat, [[0, -0.46], [0.36, -0.32], [0.52, 0.05], [0.38, 0.38], [0, 0.46], [-0.38, 0.38], [-0.52, 0.05], [-0.36, -0.32]]);
  if (fur.marking < 0.5) blob(ctx, fur.cream, [[0, -0.44], [0.08, -0.1], [0.36, 0.1], [0.34, 0.34], [0, 0.44], [-0.34, 0.34], [-0.36, 0.1], [-0.08, -0.1]]);
  else blob(ctx, fur.cream, [[0, 0], [0.38, 0.1], [0.34, 0.34], [0, 0.44], [-0.34, 0.34], [-0.38, 0.1]]);
  for (const side of [-1, 1]) {
    disc(ctx, fur.ink, side * 0.21, -0.07, 0.075);
    if (look.pixel > 20) disc(ctx, look.pale, side * 0.21 + 0.025, -0.1, 0.027);
    disc(ctx, withAlpha(look.blush, 0.45), side * 0.33, 0.13, 0.085, 0.06);
    if (paws) disc(ctx, fur.skin, side * 0.3, 0.42, 0.1, 0.08);
  }
  disc(ctx, lerpColor(fur.skin, look.blush, 0.7), 0, 0.08, 0.06, 0.045);
  if (look.pixel > 20) line(ctx, withAlpha(fur.ink, 0.7), 0.03, [[-0.1, 0.18], [-0.05, 0.215], [0, 0.165], [0.05, 0.215], [0.1, 0.18]]);
  ctx.restore();
}

function sleeper(ctx: Ctx, look: Look, fur: Fur, x: number, y: number, size: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  blob(ctx, fur.coat, [[-0.5, 0], [-0.44, -0.3], [-0.14, -0.5], [0.24, -0.46], [0.5, -0.2], [0.54, 0]]);
  blob(ctx, fur.cream, [[0.52, -0.06], [0.3, -0.16], [0.12, -0.08], [0.02, 0], [0.3, 0.02], [0.54, 0.01]]);
  disc(ctx, fur.dark, 0.06, -0.42, 0.11);
  disc(ctx, fur.skin, 0.07, -0.41, 0.06);
  line(ctx, fur.ink, 0.035, [[0.24, -0.23], [0.3, -0.2], [0.37, -0.23]]);
  disc(ctx, lerpColor(fur.skin, look.blush, 0.6), 0.53, -0.1, 0.045);
  ctx.restore();
}

// ── Rooms ───────────────────────────────────────────────────────────────────

interface Stage {
  look: Look;
  /** The colours of this room: its main colour and two for the furniture */
  main: string;
  second: string;
  third: string;
  random: Rand;
  /** How many hamsters are at home, 0 to 2 */
  guests: number;
}
type Room = (ctx: Ctx, stage: Stage) => void;
const FLOOR = 0.4;
const deep = (look: Look, color: string, by = 0.25) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

const wheelRoom: Room = (ctx, { look, main, second, random, guests }) => {
  const r = 0.42;
  const [from, tone] = rolls(random, 2);
  poly(ctx, deep(look, second), [[-0.05, 0], [0.05, 0], [0.2, 0.5], [-0.2, 0.5]]);
  line(ctx, light(look, main, 0.2), 0.03, []);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI + from;
    line(ctx, light(look, second, 0.45), 0.024, [[Math.cos(a) * r, Math.sin(a) * r], [-Math.cos(a) * r, -Math.sin(a) * r]]);
  }
  disc(ctx, second, 0, 0, 0.065);
  if (guests > 0) {
    const inner = r - 0.17;
    const track = new Track(Array.from({ length: 25 }, (_, i): Dot => [Math.sin((i / 24 - 0.5) * 3.4 + 0.22) * inner, Math.cos((i / 24 - 0.5) * 3.4 + 0.22) * inner]));
    tubeHamster(ctx, look, furOf(look, tone), track, track.length / 2, 1, 1, 0.3, 'run');
  }
  ctx.strokeStyle = second;
  ctx.lineWidth = 0.055;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.stroke();
  if (look.pixel > 18) {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * TAU + from;
      line(ctx, light(look, second, 0.6), 0.016, [[Math.cos(a) * (r - 0.02), Math.sin(a) * (r - 0.02)], [Math.cos(a) * (r + 0.02), Math.sin(a) * (r + 0.02)]]);
    }
  }
};

const bedroom: Room = (ctx, { look, second, third, random, guests }) => {
  const [tone, tone2] = rolls(random, 2);
  // Night light and a picture
  disc(ctx, withAlpha(look.sun, 0.3), -0.33, -0.2, 0.17);
  blob(ctx, look.sun, [[-0.35, -0.31], [-0.25, -0.24], [-0.25, -0.13], [-0.35, -0.08], [-0.3, -0.19]]);
  // A nest of wood shavings in a box
  const straw = light(look, look.sun, 0.5);
  blob(ctx, straw, [[-0.4, 0.32], [-0.36, 0.12], [-0.1, 0.18], [0.2, 0.16], [0.42, 0.08], [0.44, 0.32]]);
  if (guests > 0) sleeper(ctx, look, furOf(look, tone), -0.02, 0.24, 0.56);
  if (guests > 1) sleeper(ctx, look, furOf(look, tone2), 0.2, 0.27, 0.42);
  blob(ctx, second, [[-0.32, 0.36], [-0.32, 0.1], [-0.18, 0.02], [0.02, 0.1], [0.06, 0.36]]);
  if (look.pixel > 18) for (const [x, y] of [[-0.22, 0.13], [-0.08, 0.15], [-0.15, 0.24], [-0.26, 0.24], [-0.02, 0.24]]) disc(ctx, light(look, second, 0.65), x, y, 0.022);
  blob(ctx, lerpColor(straw, look.sun, 0.4), [[-0.46, 0.4], [-0.44, 0.24], [-0.2, 0.28], [0.1, 0.24], [0.44, 0.22], [0.46, 0.4]]);
  if (look.pixel > 18) for (let i = 0; i < 9; i++) line(ctx, i % 2 ? straw : deep(look, look.sun, 0.3), 0.02, [[-0.4 + i * 0.1, 0.36], [-0.44 + i * 0.1 + (i % 3) * 0.04, 0.24]]);
  rect(ctx, third, -0.5, 0.31, 1, 0.1, 0.03);
};

const pantry: Room = (ctx, { look, second, third, random, guests }) => {
  const [tone, tone2] = rolls(random, 2);
  rect(ctx, deep(look, second), 0.02, -0.16, 0.48, 0.035);
  for (const [i, x] of [0.1, 0.25, 0.4].entries()) {
    rect(ctx, light(look, pick(look.brights, (i * 0.37 + tone) % 1), 0.25), x - 0.055, -0.32, 0.11, 0.16, 0.03);
    rect(ctx, deep(look, third), x - 0.045, -0.35, 0.09, 0.035, 0.01);
  }
  // A heap of sunflower seeds
  const heap: Dot[] = [[0.02, 0.36], [0.12, 0.36], [0.22, 0.36], [0.32, 0.36], [0.42, 0.36], [0.08, 0.27], [0.18, 0.27], [0.28, 0.27], [0.38, 0.27], [0.15, 0.18], [0.25, 0.18], [0.33, 0.18], [0.22, 0.09]];
  for (const [i, [x, y]] of heap.entries()) seed(ctx, look, x, y, 0.16, ((i * 2.4) % 1.6) - 0.8);
  if (guests > 0) sitter(ctx, look, furOf(look, tone), { x: -0.24, y: FLOOR, size: 0.56, hand: [0.46, -0.42], full: true }, () => seed(ctx, look, 0.52, -0.5, 0.3, 0.3));
  if (guests > 1) face(ctx, look, furOf(look, tone2), 0.24, 0.0, 0.24);
};

const bath: Room = (ctx, { look, main, second, random, guests }) => {
  const [tone, tone2] = rolls(random, 2);
  const pipe = deep(look, second, 0.1);
  line(ctx, pipe, 0.035, [[0.4, 0.2], [0.4, -0.3], [0.2, -0.3]]);
  poly(ctx, pipe, [[0.16, -0.3], [0.24, -0.3], [0.3, -0.22], [0.1, -0.22]]);
  for (const [x, y] of [[0.13, -0.14], [0.2, -0.1], [0.27, -0.14], [0.16, -0.04], [0.25, -0.04]]) disc(ctx, look.water, x, y, 0.014, 0.026);
  if (guests > 0) face(ctx, look, furOf(look, tone), -0.12, 0.04, 0.42, false);
  if (guests > 1) face(ctx, look, furOf(look, tone2), 0.24, 0.08, 0.3, false);
  const foam = lerpColor(look.pale, look.water, 0.14);
  for (const [x, y, r] of [[-0.38, 0.16, 0.07], [-0.27, 0.2, 0.08], [-0.12, 0.22, 0.07], [0.03, 0.2, 0.08], [0.16, 0.21, 0.07], [0.29, 0.17, 0.08], [0.36, 0.2, 0.06], [-0.12, -0.17, 0.05], [-0.06, -0.2, 0.04]]) disc(ctx, foam, x, y, r);
  const tub = contrastRatio(look.pale, main) > 1.4 ? look.pale : light(look, second, 0.5);
  for (const x of [-0.28, 0.28]) disc(ctx, look.sun, x, 0.38, 0.045);
  poly(ctx, tub, [[-0.46, 0.18], [0.46, 0.18], [0.34, 0.37], [-0.34, 0.37]]);
  rect(ctx, lerpColor(tub, main, 0.35), -0.49, 0.16, 0.98, 0.05, 0.025);
  // A rubber duck on the rim
  disc(ctx, look.sun, 0.36, 0.12, 0.06, 0.045);
  disc(ctx, look.sun, 0.39, 0.06, 0.036);
  disc(ctx, look.ink, 0.4, 0.05, 0.009);
};

const library: Room = (ctx, { look, second, third, random, guests }) => {
  const [tone, tone2, shift] = rolls(random, 3);
  const wood = deep(look, third, 0.35);
  for (const y of [-0.16, 0.06]) {
    rect(ctx, wood, -0.5, y, 0.5, 0.03);
    for (let i = 0; i < 7; i++) {
      const h = 0.11 + ((i * 7 + Math.round(shift * 9)) % 4) * 0.014;
      rect(ctx, look.brights[(i + Math.round(shift * 5)) % look.brights.length], -0.46 + i * 0.058, y - h, 0.046, h, 0.006);
    }
  }
  // Standing lamp, wing chair, reader
  line(ctx, wood, 0.022, [[-0.3, 0.4], [-0.3, 0.0]]);
  disc(ctx, withAlpha(look.sun, 0.25), -0.3, 0.06, 0.17);
  poly(ctx, look.sun, [[-0.36, -0.06], [-0.24, -0.06], [-0.18, 0.08], [-0.42, 0.08]]);
  rect(ctx, deep(look, second, 0.3), 0.26, -0.18, 0.2, 0.56, 0.08);
  if (guests > 0) {
    sitter(ctx, look, furOf(look, tone), { x: 0.14, y: 0.3, size: 0.54, flip: true, hand: [0.5, -0.34] }, () => {
      poly(ctx, deep(look, third), [[0.36, -0.26], [0.62, -0.38], [0.66, -0.68], [0.4, -0.54]]);
      poly(ctx, look.pale, [[0.38, -0.29], [0.61, -0.4], [0.64, -0.65], [0.42, -0.53]]);
    });
  }
  if (guests > 1) face(ctx, look, furOf(look, tone2), 0.38, -0.2, 0.24);
  rect(ctx, second, 0.0, 0.24, 0.44, 0.15, 0.05);
};

const garden: Room = (ctx, { look, second, third, random, guests }) => {
  const [tone, tone2, bloom] = rolls(random, 3);
  for (const [x, h, s] of [[0.36, 0.52, 0.105], [0.12, 0.34, 0.085]] as const) {
    const top = 0.26 - h;
    line(ctx, look.leaf, 0.028, [[x, 0.26], [x, top]]);
    for (const side of [-1, 1]) blob(ctx, look.leaf, [[x, 0.14 - side * 0.04], [x + side * 0.09, 0.04 - side * 0.04], [x + side * 0.15, 0.05 - side * 0.04], [x + side * 0.08, 0.13 - side * 0.04]]);
    const petal = h > 0.4 ? look.sun : pick(look.brights, bloom);
    for (let i = 0; i < 9; i++) disc(ctx, petal, x + Math.cos((i / 9) * TAU) * s * 0.8, top + Math.sin((i / 9) * TAU) * s * 0.8, s * 0.4, s * 0.24, (i / 9) * TAU);
    disc(ctx, deep(look, look.sun, 0.62), x, top, s * 0.52);
    poly(ctx, second, [[x - 0.085, 0.25], [x + 0.085, 0.25], [x + 0.06, 0.4], [x - 0.06, 0.4]]);
    rect(ctx, light(look, second, 0.3), x - 0.095, 0.23, 0.19, 0.045, 0.01);
  }
  if (guests > 0) {
    sitter(ctx, look, furOf(look, tone), { x: -0.27, y: FLOOR, size: 0.54, hand: [0.46, -0.5] }, () => {
      poly(ctx, third, [[0.46, -0.6], [0.72, -0.54], [0.66, -0.3], [0.44, -0.36]]);
      line(ctx, third, 0.05, [[0.68, -0.42], [0.88, -0.5]]);
      for (const [x, y] of [[0.92, -0.4], [0.88, -0.3], [0.95, -0.28]]) disc(ctx, look.water, x, y, 0.025, 0.04);
    });
  }
  if (guests > 1) face(ctx, look, furOf(look, tone2), 0.24, 0.3, 0.24);
};

const ballPit: Room = (ctx, { look, random, guests }) => {
  const [tone, tone2, shift] = rolls(random, 3);
  const balls = (rows: readonly number[], jog: number) => {
    for (const [row, y] of rows.entries()) {
      for (let i = 0; i < 8; i++) {
        const x = -0.5 + (i + ((row + jog) % 2) * 0.5) * 0.135;
        if (x > 0.52) continue;
        const color = look.brights[(i * 2 + row * 3 + Math.floor(shift * 7) + jog) % look.brights.length];
        disc(ctx, color, x, y, 0.078);
        if (look.pixel > 16) disc(ctx, light(look, color, 0.6), x - 0.025, y - 0.028, 0.02);
      }
    }
  };
  // Pennants
  line(ctx, deep(look, look.sun), 0.012, [[-0.54, -0.3], [-0.2, -0.24], [0.2, -0.24], [0.54, -0.3]]);
  for (let i = 0; i < 6; i++) poly(ctx, look.brights[(i + Math.floor(shift * 5)) % look.brights.length], [[-0.42 + i * 0.16, -0.265], [-0.32 + i * 0.16, -0.265], [-0.37 + i * 0.16, -0.15]]);
  balls([0.1], 1);
  if (guests > 0) face(ctx, look, furOf(look, tone), -0.18, 0.04, 0.4);
  if (guests > 1) face(ctx, look, furOf(look, tone2), 0.24, 0.0, 0.34);
  balls([0.2, 0.31, 0.42], 0);
};

const waterBar: Room = (ctx, { look, second, third, random, guests }) => {
  const [tone, tone2, level] = rolls(random, 3);
  // Upside-down bottle with a spout
  rect(ctx, withAlpha(look.pale, 0.85), 0.14, -0.42, 0.24, 0.36, 0.05);
  rect(ctx, look.water, 0.155, -0.32 + level * 0.12, 0.21, 0.25 - level * 0.12, [0, 0, 0.04, 0.04]);
  for (const [x, y, r] of [[0.22, -0.13, 0.02], [0.28, -0.17, 0.014], [0.24, -0.2, 0.011]]) disc(ctx, look.pale, x, y, r);
  rect(ctx, second, 0.16, -0.08, 0.2, 0.06, 0.015);
  line(ctx, lerpColor(look.ink, look.pale, 0.55), 0.034, [[0.26, -0.02], [0.26, 0.06], [0.16, 0.11]]);
  disc(ctx, look.water, 0.14, 0.16, 0.018, 0.028);
  // A bowl with cheese and carrot
  poly(ctx, look.sun, [[0.2, 0.3], [0.42, 0.3], [0.4, 0.17]]);
  for (const [x, y] of [[0.36, 0.23], [0.31, 0.28]]) disc(ctx, deep(look, look.sun, 0.3), x, y, 0.016);
  poly(ctx, third, [[0.14, 0.29], [0.48, 0.29], [0.42, 0.4], [0.2, 0.4]]);
  if (guests > 0) sitter(ctx, look, furOf(look, tone), { x: -0.12, y: FLOOR, size: 0.6, hand: [0.42, -0.36] });
  if (guests > 1) face(ctx, look, furOf(look, tone2), -0.36, 0.24, 0.3);
};

const observatory: Room = (ctx, { look, second, third, random, guests }) => {
  const [tone, tone2, tilt] = rolls(random, 3);
  for (const [x, y, r] of [[-0.3, -0.2, 0.05], [0.02, -0.33, 0.04], [0.36, -0.06, 0.035], [-0.42, 0.02, 0.03]]) {
    poly(ctx, look.sun, Array.from({ length: 10 }, (_, i): Dot => [x + Math.sin((i / 10) * TAU) * (i % 2 ? r * 0.42 : r), y - Math.cos((i / 10) * TAU) * (i % 2 ? r * 0.42 : r)]));
  }
  for (const x of [0.06, 0.2, 0.34]) line(ctx, deep(look, third, 0.3), 0.024, [[0.2, 0.08], [x, 0.4]]);
  ctx.save();
  ctx.translate(0.2, 0.06);
  ctx.rotate(-0.55 - tilt * 0.25);
  rect(ctx, second, -0.2, -0.055, 0.42, 0.11, 0.02);
  rect(ctx, light(look, second, 0.5), 0.14, -0.075, 0.1, 0.15, 0.015);
  rect(ctx, deep(look, second), -0.27, -0.03, 0.08, 0.06, 0.01);
  ctx.restore();
  if (guests > 0) sitter(ctx, look, furOf(look, tone), { x: -0.24, y: FLOOR, size: 0.6, hand: [0.46, -0.46] });
  if (guests > 1) face(ctx, look, furOf(look, tone2), 0.36, 0.28, 0.24);
};

const teaRoom: Room = (ctx, { look, second, third, random, guests }) => {
  const [tone, tone2] = rolls(random, 2);
  // Hanging lamp
  line(ctx, deep(look, second), 0.014, [[0, -0.5], [0, -0.3]]);
  poly(ctx, second, [[-0.05, -0.32], [0.05, -0.32], [0.12, -0.2], [-0.12, -0.2]]);
  disc(ctx, look.sun, 0, -0.19, 0.035);
  if (guests > 0) sitter(ctx, look, furOf(look, tone), { x: -0.33, y: FLOOR, size: 0.52, hand: [0.48, -0.44] });
  if (guests > 1) sitter(ctx, look, furOf(look, tone2), { x: 0.33, y: FLOOR, size: 0.52, flip: true, hand: [0.48, -0.44] });
  rect(ctx, deep(look, third, 0.35), -0.025, 0.2, 0.05, 0.2);
  // Cake
  rect(ctx, look.blush, -0.075, 0.06, 0.15, 0.1, 0.02);
  rect(ctx, look.pale, -0.075, 0.05, 0.15, 0.04, 0.02);
  disc(ctx, look.sun, 0, 0.03, 0.022);
  for (const side of [-1, 1]) rect(ctx, look.water, side * 0.15 - 0.03, 0.1, 0.06, 0.06, [0.005, 0.005, 0.02, 0.02]);
  rect(ctx, third, -0.23, 0.16, 0.46, 0.05, 0.02);
};

const ROOMS: { draw: Room; round?: boolean }[] = [
  { draw: wheelRoom, round: true },
  { draw: bedroom },
  { draw: pantry },
  { draw: bath },
  { draw: library },
  { draw: garden },
  { draw: ballPit },
  { draw: waterBar },
  { draw: observatory },
  { draw: teaRoom },
];

// ── The network ─────────────────────────────────────────────────────────────

type Way = 0 | 1 | 2 | 3;
/** Right, down, left, up */
const WAYS: readonly Dot[] = [[1, 0], [0, 1], [-1, 0], [0, -1]];

interface Place {
  x: number;
  y: number;
  ways: Way[];
  kind: 'room' | 'drum' | 'bend';
  room: number;
  random: Rand;
}

// scheme-mode: semantic — every tube and room takes one foreground colour, the background is the wall
export const hamsterTunnelCity: PatternGenerator = {
  name: 'hamster-tunnel-city',
  displayName: 'Hamster Tunnel City',
  description:
    'A city of see-through tubes with rings, bends and slides joins little rooms: a running wheel, a pantry, a bath, a library, a garden and a ball pit. Hamsters run through it, carry seeds, sleep and get stuck. Pets, rodents, habitat, maze, toy.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hamsters = getParam(options, paramDefs, 'hamsters');
    const roomShare = getParam(options, paramDefs, 'rooms');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');
    const tube = TUBE * getParam(options, paramDefs, 'tubeWidth');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const brights = strong.length > 0 ? strong : withoutColor(fgColors, bg);
    const warm = hasWarmth(fgColors);
    const look: Look = {
      bg,
      ink,
      pale,
      water: nearestHue(brights, 205),
      leaf: nearestHue(brights, 130),
      sun: nearestHue(brights, 45),
      blush: warm ? '#e58a86' : lerpColor(nearestHue(brights, 350), pale, 0.3),
      brights,
      furs: warm
        ? ['#d3924f', '#a96a3c', '#e2b98a', '#8d8480', '#c9a37a']
        : [0.25, 0.5, 0.1].map((by, i) => lerpColor(brights[i % brights.length], i === 2 ? ink : pale, by)),
      pixel: tube * unit,
    };
    const { pixel } = look;
    const place = forkPlaces(rand);
    const visible = pictureTest({ width, height }, { unit });
    const [shiftX, shiftY, firstRoom, firstColour] = rolls(place(0), 4);

    // ── Who is joined to whom ──
    // Every place has a tube to the left or upwards, so there are no islands.
    const joined = (gx: number, gy: number, way: Way): boolean => {
      if (way === 0) return joined(gx + 1, gy, 2);
      if (way === 1) return joined(gx, gy + 1, 3);
      const [turn, extra] = rolls(place(1, gx, gy), 2);
      return (turn < 0.5) === (way === 2) || extra < 0.42;
    };
    const placeAt = (gx: number, gy: number): Place => {
      const random = place(2, gx, gy);
      const [jx, jy, roll] = rolls(random, 3);
      const ways = ([0, 1, 2, 3] as const).filter((way) => joined(gx, gy, way));
      const across = ways.length === 2 && (ways[1] - ways[0]) % 2 === 0;
      const isRoom = ways.length === 1 || roll < roomShare * (across ? 1.35 : 1);
      return {
        x: (gx + shiftX) * PITCH_X + (jx - 0.5) * 0.075,
        y: (gy + shiftY) * PITCH_Y + (jy - 0.5) * 0.06,
        ways,
        kind: isRoom ? 'room' : ways.length === 2 ? 'bend' : 'drum',
        room: mod(gx * 3 + gy * 4 + Math.floor(firstRoom * ROOMS.length), ROOMS.length),
        random,
      };
    };
    const colourAt = (...at: number[]) => brights[mod(Math.floor(firstColour * 31) + at.reduce((sum, value, i) => sum + value * (i * 2 + 1), 0), brights.length)];
    const drum = tube * 0.8;
    const bend = Math.max(0.098, tube * 1.02);
    /** Where a tube starts at a place. */
    const port = ({ x, y, kind, room }: Place, way: Way): Dot => {
      const [dx, dy] = WAYS[way];
      const round = ROOMS[room].round;
      const reach = kind === 'drum' ? drum * 0.94 : kind === 'bend' ? bend : dx !== 0 ? ROOM * (round ? 0.52 : ROOM_WIDE / 2) : ROOM * (round ? 0.52 : 0.5);
      const drop = kind === 'room' && dx !== 0 && !round ? ROOM * 0.1 : 0;
      return [x + dx * reach, y + dy * reach + drop];
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // Pegboard on the wall
    const holes = 0.0575;
    ctx.fillStyle = lerpColor(bg, contrastRatio(bg, ink) > 3 ? ink : pale, 0.1);
    ctx.beginPath();
    const [holesX, holesY] = [Math.ceil(width / 2 / unit / holes), Math.ceil(height / 2 / unit / holes)];
    for (let i = -holesX; i <= holesX; i++) for (let j = -holesY; j <= holesY; j++) {
      ctx.moveTo(i * holes + 0.004, j * holes);
      ctx.arc(i * holes, j * holes, 0.004, 0, TAU);
    }
    ctx.fill();

    const ring = (at: Dot, way: Dot, color: string, w = tube) => {
      const angle = Math.atan2(way[1], way[0]);
      ctx.save();
      ctx.translate(...at);
      ctx.rotate(angle);
      ctx.scale(w, w);
      rect(ctx, lerpColor(color, ink, 0.12), -0.13, -0.62, 0.26, 1.24, 0.09);
      // The light comes from above and from the left.
      const lit = Math.abs(way[0]) > 0.7 ? (way[0] > 0 ? -1 : 1) : way[1] > 0 ? 1 : -1;
      rect(ctx, lerpColor(color, pale, 0.5), -0.13, lit < 0 ? -0.48 : 0.24, 0.26, 0.24, 0.02);
      if (pixel > 22) rect(ctx, withAlpha(ink, 0.22), 0.05, -0.6, 0.06, 1.2, 0.03);
      ctx.restore();
    };

    const glass = (track: Track, color: string, swell: { at: number; by: number } | null, inside: () => void) => {
      const steps = Math.max(16, Math.min(48, Math.ceil((track.length * unit) / 5)));
      const half = (s: number) => {
        const near = swell ? Math.max(0, 1 - ((s - swell.at) / (tube * 1.25)) ** 2) : 0;
        return (tube / 2) * (1 + near * near * (swell?.by ?? 0));
      };
      const band = (from: number, to: number, s0 = 0, s1 = track.length) => {
        const points: Dot[] = [];
        for (let i = 0; i <= steps; i++) points.push(track.at(s0 + ((s1 - s0) * i) / steps, half(s0 + ((s1 - s0) * i) / steps) * from));
        for (let i = steps; i >= 0; i--) points.push(track.at(s0 + ((s1 - s0) * i) / steps, half(s0 + ((s1 - s0) * i) / steps) * to));
        return points;
      };
      const [, , tx, ty] = track.frame(track.length / 2);
      const under = Math.abs(tx) > 0.5 ? Math.sign(tx) : -Math.sign(ty);
      poly(ctx, lerpColor(bg, color, 0.3), band(-1, 1));
      poly(ctx, lerpColor(bg, color, 0.46), band(under * 0.55, under));
      inside();
      poly(ctx, withAlpha(color, 0.1), band(-1, 1));
      const edge = lerpColor(color, ink, 0.18);
      for (const side of [-1, 1]) poly(ctx, edge, band(side * 0.94, side * 1.06));
      const gap = track.length * 0.7;
      poly(ctx, withAlpha(pale, 0.8), band(-under * 0.62, -under * 0.8, 0, gap - tube * 0.1));
      poly(ctx, withAlpha(pale, 0.8), band(-under * 0.62, -under * 0.8, gap + tube * 0.1, track.length));
    };

    /** The traffic in one tube. */
    const traffic = (track: Track, random: Rand, color: string, straight: boolean) => {
      const [here, ahead, kind, tone, where, bulge, belly] = rolls(random, 7);
      const long = Math.max(0.62, Math.min(1, (track.length / tube - 0.36) / 1.95));
      const room = track.length - tube * 2.1 * long;
      const busy = here < hamsters * 0.92 && track.length > tube * 1.35;
      const mood: Mood = kind < 0.4 ? 'run' : kind < 0.72 || !straight ? 'carry' : 'stuck';
      const at = track.length / 2 + Math.max(0, room) * (where - 0.5) * 0.8;
      const [, , tx, ty] = track.frame(at);
      const dir = ahead < 0.5 ? 1 : -1;
      const down = Math.abs(tx) > 0.35 ? Math.sign(tx) : belly < 0.5 ? 1 : -1;
      const stuck = busy && mood === 'stuck';
      glass(track, color, stuck ? { at, by: 0.36 + bulge * 0.06 } : null, () => {
        if (!busy) return;
        tubeHamster(ctx, look, furOf(look, tone), track, at, dir, down, tube, mood, long);
      });
      if (stuck && pixel > 16) {
        // Drops of effort around the bulge
        for (const [u, v] of [[0.85, -1.0], [0.45, -1.16], [0.02, -1.08]]) {
          const [x, y] = track.at(at + dir * u * tube, down * v * tube);
          disc(ctx, drops, x, y, tube * 0.07, tube * 0.11, Math.atan2(ty, tx) + u * dir - 0.4);
        }
      }
    };

    const drops = contrastingColor(bg, [lerpColor(look.water, pale, 0.3), look.water], 1.4);
    const cols = Math.ceil(width / 2 / unit / PITCH_X) + 2;
    const rows = Math.ceil(height / 2 / unit / PITCH_Y) + 2;
    const city: { at: [number, number]; here: Place }[] = [];
    for (let gy = -rows; gy <= rows; gy++) for (let gx = -cols; gx <= cols; gx++) city.push({ at: [gx, gy], here: placeAt(gx, gy) });

    // Small things on the wall between the tubes
    for (const { at: [gx, gy], here } of city) {
      const next = placeAt(gx + 1, gy + 1);
      const [x, y] = [(here.x + next.x) / 2, (here.y + next.y) / 2];
      if (!visible(x, y, 0.06)) continue;
      const random = place(5, gx, gy);
      const [kind, tint, turn, jx, jy] = rolls(random, 5);
      const color = lerpColor(bg, pick(brights, tint), 0.55);
      ctx.save();
      ctx.translate(x + (jx - 0.5) * 0.04, y + (jy - 0.5) * 0.03);
      ctx.rotate((turn - 0.5) * 0.9);
      ctx.scale(0.041, 0.041);
      if (kind < 0.3) poly(ctx, color, Array.from({ length: 10 }, (_, i): Dot => [Math.sin((i / 10) * TAU) * (i % 2 ? 0.45 : 1), -Math.cos((i / 10) * TAU) * (i % 2 ? 0.45 : 1)]));
      else if (kind < 0.6) {
        disc(ctx, color, 0, 0.3, 0.6, 0.48);
        for (const [px, py] of [[-0.75, -0.2], [-0.28, -0.62], [0.28, -0.62], [0.75, -0.2]]) disc(ctx, color, px, py, 0.23, 0.3);
      } else if (kind < 0.8) {
        for (let i = 0; i < 6; i++) disc(ctx, color, Math.cos((i / 6) * TAU) * 0.6, Math.sin((i / 6) * TAU) * 0.6, 0.38);
        disc(ctx, bg, 0, 0, 0.32);
      } else {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(0, 0.95);
        ctx.bezierCurveTo(-1.5, -0.1, -0.75, -1.25, 0, -0.45);
        ctx.bezierCurveTo(0.75, -1.25, 1.5, -0.1, 0, 0.95);
        ctx.fill();
      }
      ctx.restore();
    }

    const rings: (() => void)[] = [];
    for (const { at: [gx, gy], here } of city) {
      for (const way of [0, 1] as const) {
        if (!here.ways.includes(way)) continue;
        const there = placeAt(gx + (way === 0 ? 1 : 0), gy + (way === 1 ? 1 : 0));
        const [from, to] = [port(here, way), port(there, (way + 2) as Way)];
        const [dx, dy] = WAYS[way];
        const span = Math.hypot(to[0] - from[0], to[1] - from[1]);
        if (!visible((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, span / 2 + tube * 1.4)) continue;
        const random = place(3, gx, gy, way);
        const [slide, side] = rolls(random, 2);
        const pull = span * 0.45;
        const wave = slide < 0.6 ? (side < 0.5 ? -1 : 1) * Math.min(0.05, (span * span) / (34 * tube)) : 0;
        const points = Array.from({ length: 29 }, (_, i): Dot => {
          const t = i / 28;
          const u = 1 - t;
          const at = (a: number, b: number, c: number, d: number) => u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
          const sway = wave * Math.sin(t * TAU) * Math.sin(t * Math.PI);
          return [at(from[0], from[0] + dx * pull, to[0] - dx * pull, to[0]) + dy * sway, at(from[1], from[1] + dy * pull, to[1] - dy * pull, to[1]) + dx * sway];
        });
        traffic(new Track(points), random, colourAt(gx, gy, way), true);
        const hoop = colourAt(gx, gy, way + 1);
        rings.push(() => {
          ring(from, WAYS[way], hoop);
          ring(to, WAYS[way], hoop);
        });
      }
    }

    // ── Bends and junctions ──
    for (const { at: [gx, gy], here } of city) {
      if (here.kind === 'room' || !visible(here.x, here.y, 0.14)) continue;
      const { x, y, ways } = here;
      const random = place(4, gx, gy);
      const color = colourAt(gx, gy, 3);
      if (here.kind === 'bend') {
        const [a, b] = [port(here, ways[0]), port(here, ways[1])];
        const points = Array.from({ length: 19 }, (_, i): Dot => {
          const t = i / 18;
          const [p, q, r] = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
          return [a[0] * p + x * q + b[0] * r, a[1] * p + y * q + b[1] * r];
        });
        traffic(new Track(points), random, color, false);
        continue;
      }
      const [peek, tone] = rolls(random, 2);
      disc(ctx, lerpColor(bg, color, 0.3), x, y, drum);
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, drum, 0, TAU);
      ctx.clip();
      disc(ctx, lerpColor(bg, color, 0.46), x, y + drum * 1.45, drum * 1.2);
      if (peek < hamsters * 0.85) face(ctx, look, furOf(look, tone), x, y + drum * 0.18, drum * 1.25);
      ctx.restore();
      disc(ctx, withAlpha(color, 0.1), x, y, drum);
      ctx.strokeStyle = lerpColor(color, ink, 0.18);
      ctx.lineWidth = tube * 0.07;
      ctx.beginPath();
      ctx.arc(x, y, drum, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = withAlpha(pale, 0.8);
      ctx.lineWidth = tube * 0.09;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(x, y, drum * 0.78, Math.PI * 1.08, Math.PI * 1.42);
      ctx.stroke();
    }

    // ── Rooms ──
    for (const { at: [gx, gy], here } of city) {
      if (here.kind !== 'room' || !visible(here.x, here.y, 0.2)) continue;
      const { x, y, ways, room } = here;
      const random = place(6, gx, gy);
      const [roofRoll, home, crowd, tint] = rolls(random, 4);
      const main = colourAt(gx, gy, 5);
      const others = withoutColor(brights, main);
      const second = others[Math.floor(tint * others.length)];
      const third = others[(Math.floor(tint * others.length) + 1) % others.length];
      const open = ways.includes(3);
      const { draw, round } = ROOMS[room];
      const guests = home < hamsters * 1.2 ? (crowd < (hamsters - 0.35) * 0.7 ? 2 : 1) : 0;
      const back = lerpColor(bg, main, 0.2);
      const edge = lerpColor(main, ink, 0.18);
      const half = ROOM_WIDE / 2;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(ROOM, ROOM);
      const outline = () => {
        ctx.beginPath();
        if (round) ctx.arc(0, 0, 0.53, 0, TAU);
        else ctx.roundRect(-half, -0.5, ROOM_WIDE, 1, [0.13, 0.13, 0.09, 0.09]);
      };
      // Roof
      if (!open && !round) {
        const roof = second;
        const shape = Math.floor(roofRoll * 4);
        if (shape === 0) {
          rect(ctx, deep(look, third), 0.22, -0.86, 0.13, 0.3);
          poly(ctx, roof, [[-half - 0.09, -0.46], [0, -0.88], [half + 0.09, -0.46]]);
          poly(ctx, deep(look, roof), [[0, -0.88], [half + 0.09, -0.46], [half - 0.1, -0.46]]);
          disc(ctx, look.pale, 0, -0.61, 0.07);
          disc(ctx, deep(look, roof, 0.5), 0, -0.61, 0.046);
        } else if (shape === 1) {
          ctx.fillStyle = roof;
          ctx.beginPath();
          ctx.ellipse(0, -0.44, half * 0.86, 0.32, 0, Math.PI, TAU);
          ctx.fill();
          disc(ctx, light(look, roof, 0.5), -0.2, -0.6, 0.13, 0.05, -0.5);
          line(ctx, deep(look, third), 0.025, [[0, -0.75], [0, -1.02]]);
          poly(ctx, third, [[0, -1.03], [0.2, -0.96], [0, -0.88]]);
        } else if (shape === 2) {
          for (let i = 0; i < 6; i++) rect(ctx, i % 2 ? light(look, roof, 0.7) : roof, -half - 0.04 + (i * (ROOM_WIDE + 0.08)) / 6, -0.68, (ROOM_WIDE + 0.08) / 6 + 0.004, 0.24, [0.02, 0.02, 0.08, 0.08]);
          rect(ctx, deep(look, roof), -half - 0.05, -0.71, ROOM_WIDE + 0.1, 0.05, 0.02);
        } else {
          rect(ctx, roof, -half - 0.03, -0.6, ROOM_WIDE + 0.06, 0.16, 0.05);
          for (const [i, px] of [-0.36, -0.12, 0.12, 0.36].entries()) {
            blob(ctx, look.leaf, [[px, -0.6], [px - 0.1, -0.7 - (i % 2) * 0.05], [px, -0.8 - (i % 2) * 0.06], [px + 0.1, -0.7]]);
            disc(ctx, i % 2 ? look.sun : third, px, -0.77 - (i % 2) * 0.05, 0.045);
          }
        }
      }
      ctx.fillStyle = back;
      outline();
      ctx.fill();
      ctx.save();
      outline();
      ctx.clip();
      if (!round) rect(ctx, lerpColor(bg, main, 0.42), -half, 0.12, ROOM_WIDE, 0.4);
      draw(ctx, { look, main, second, third, random, guests });
      ctx.restore();
      // Glass
      ctx.save();
      outline();
      ctx.clip();
      const shine = withAlpha(pale, 0.34);
      poly(ctx, shine, [[-0.5, -0.12], [-0.12, -0.5], [0.0, -0.5], [-0.5, 0.0]]);
      poly(ctx, shine, [[-0.5, 0.05], [0.05, -0.5], [0.09, -0.5], [-0.5, 0.09]]);
      if (!round) {
        rect(ctx, edge, -half, FLOOR, ROOM_WIDE, 0.12);
        rect(ctx, light(look, main, 0.35), -half, FLOOR, ROOM_WIDE, 0.028);
      }
      ctx.restore();
      ctx.strokeStyle = edge;
      ctx.lineWidth = Math.max(0.035, 1.1 / (ROOM * unit));
      outline();
      ctx.stroke();
      if (open && !round) {
        rect(ctx, second, -half - 0.03, -0.56, ROOM_WIDE + 0.06, 0.12, 0.05);
        rect(ctx, light(look, second, 0.45), -half + 0.02, -0.54, ROOM_WIDE - 0.04, 0.03, 0.015);
      }
      ctx.restore();
    }
    for (const draw of rings) draw();
    ctx.restore();
  },
};
