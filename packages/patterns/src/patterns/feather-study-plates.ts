import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'featherSize', label: 'Feather Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'markings', label: 'Markings', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'down', label: 'Down', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Size of one plate, as shares of the canvas's short side. */
const [PLATE_W, PLATE_H] = [0.86, 1.12];
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const ease = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

type Marking = 'plain' | 'bars' | 'spots' | 'eye' | 'tip' | 'edge' | 'chevrons' | 'streak' | 'mottle';

/** How one kind of feather is built. Lengths are shares of its own length. */
interface Kind {
  /** Breadth of the left and the right vane at their widest. */
  left: number;
  right: number;
  /** Where the vane begins above the quill, and where it is widest. */
  from: number;
  belly: number;
  /** How round the tip is: 0 is pointed, 1 is blunt. */
  blunt: number;
  /** Bend of the shaft. */
  bend: number;
  /** Share of the vane that is loose down at the base. */
  fluff: number;
  marking: Marking;
}

const KINDS: Record<string, Kind> = {
  flight: { left: 0.055, right: 0.125, from: 0.17, belly: 0.62, blunt: 0.55, bend: 0.13, fluff: 0.12, marking: 'bars' },
  tail: { left: 0.085, right: 0.095, from: 0.15, belly: 0.72, blunt: 0.9, bend: 0.07, fluff: 0.12, marking: 'bars' },
  body: { left: 0.2, right: 0.2, from: 0.13, belly: 0.62, blunt: 0.95, bend: 0.1, fluff: 0.34, marking: 'spots' },
  eye: { left: 0.17, right: 0.17, from: 0.2, belly: 0.74, blunt: 0.8, bend: 0.08, fluff: 0.2, marking: 'eye' },
  plume: { left: 0.24, right: 0.24, from: 0.08, belly: 0.45, blunt: 0.6, bend: 0.24, fluff: 1, marking: 'plain' },
  long: { left: 0.07, right: 0.08, from: 0.1, belly: 0.5, blunt: 0.1, bend: 0.2, fluff: 0.16, marking: 'chevrons' },
};

interface Feather {
  kind: Kind;
  length: number;
  bend: number;
  marking: Marking;
  /** Vane, second vane tone, marks, shaft and down. */
  vane: string;
  shaded: string;
  mark: string;
  second: string;
  shaft: string;
  fluff: string;
  rand: Rand;
}

interface Pen {
  ctx: Ctx;
  /** One pixel in drawing units. */
  px: number;
  markings: number;
  down: number;
  paper: string;
  shade: string;
}

/** Shaft of a feather that stands at the origin and grows upwards. `t` runs from quill to tip. */
function shaftOf({ length, bend }: Feather) {
  const at = (t: number): Dot => [bend * length * t * t, -length * t * (1 - 0.18 * bend * bend * t)];
  const normal = (t: number): Dot => {
    const [dx, dy] = [2 * bend * t, -1];
    const size = Math.hypot(dx, dy);
    return [-dy / size, dx / size];
  };
  return { at, normal };
}

/** Half breadth of a vane where its barbs leave the shaft. */
function vaneWidth({ kind, length }: Feather, side: number, t: number) {
  if (t <= kind.from || t >= 1) return 0;
  const rise = ease((t - kind.from) / Math.max(0.05, (kind.belly - kind.from) * 0.8));
  const fall = t < kind.belly ? 1 : Math.sqrt(Math.max(0, 1 - ((t - kind.belly) / (1 - kind.belly)) ** mix(1.4, 3.2, kind.blunt)));
  return (side < 0 ? kind.left : kind.right) * length * (0.35 + 0.65 * rise) * Math.min(1, rise * 4) * fall;
}

function drawFeather(pen: Pen, feather: Feather) {
  const { ctx, px, markings, down, paper } = pen;
  const { kind, length, rand, vane, shaded, mark, second, shaft, fluff } = feather;
  const { at, normal } = shaftOf(feather);
  const [splitRoll, phase, tipRoll] = rolls(rand, 3);

  /**
   * A point of the vane: `u` is the height at which a barb reaches the rim and
   * `s` runs along the barb. Barbs leave the shaft lower down and sweep towards
   * the tip, so the rim keeps the shape that `vaneWidth` gives it.
   */
  const sweep = mix(0.95, 1.25, tipRoll);
  const point = (u: number, s: number, side: number): Dot => {
    const w = vaneWidth(feather, side, u);
    const low = Math.max(kind.from * 0.9, u - (w / length) * sweep);
    const t = mix(low, u, s ** 1.35);
    const [x, y] = at(t);
    const [nx, ny] = normal(t);
    return [x + nx * w * s * side, y + ny * w * s * side];
  };
  const loose = kind.fluff * mix(0.55, 1.15, down);
  /** The vane is closed from here on; below it hangs loose down. */
  const closed = Math.min(0.98, kind.from + (1 - kind.from) * loose);

  // ── Down: long soft barbs that go their own ways ──
  const wisps = Math.round(Math.min(150, (length * loose * 1.05) / Math.max(0.0036, 1.7 * px)));
  ctx.lineCap = 'round';
  for (const [color, width, stretch] of [[lerpColor(fluff, pen.shade, 0.22), 1.5, 1], [fluff, 1, 0.94]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(px * 0.95, 0.0024) * width;
    ctx.beginPath();
    for (let i = 0; i < wisps; i++) {
      const t = kind.from * 0.82 + ((i + 0.5) / wisps) * (closed - kind.from * 0.7);
      for (const side of [-1, 1]) {
        const wild = Math.sin(i * 12.9898 + side * 4.1 + phase * 9);
        const wild2 = Math.sin(i * 4.1414 + side * 2.3 + phase * 5);
        const base = Math.max(vaneWidth(feather, side, Math.max(t, kind.from + 0.06)), kind.fluff > 0.9 ? 0 : (side < 0 ? kind.left : kind.right) * length * 0.5);
        const w = (base * (1.02 + 0.2 * wild) + length * 0.012) * stretch * mix(0.85, 1.12, down);
        const [x, y] = at(t);
        const [nx, ny] = normal(t);
        const lift = w * (0.55 + 0.3 * wild2);
        ctx.moveTo(x, y);
        ctx.bezierCurveTo(
          x + nx * w * side * 0.4 + ny * w * 0.05, y + ny * w * side * 0.4 - nx * w * 0.05,
          x + nx * w * side * 0.85 + ny * lift * 0.5, y + ny * w * side * 0.85 - nx * lift * 0.5,
          x + nx * w * side * (0.96 + 0.1 * wild2) + ny * lift, y + ny * w * side * (0.96 + 0.1 * wild2) - nx * lift,
        );
      }
    }
    ctx.stroke();
  }

  // ── The closed vane, one side after the other, with splits between barbs ──
  if (closed < 0.95) {
    const fine = Math.max(16, Math.min(70, Math.round((length * (1 - closed)) / (4 * px))));
    for (const side of [-1, 1]) {
      const base = side < 0 ? shaded : vane;
      const splits = [0.32, 0.55, 0.78].map((u, i) => {
        const roll = Math.abs(Math.sin(splitRoll * 50 + i * 7.7 + side * 3.1));
        return { t: mix(closed, 1, u + (roll - 0.5) * 0.18), open: roll > 0.42 ? 0.012 + 0.02 * roll : 0, deep: 0.25 + 0.4 * roll };
      }).filter((split) => split.open > 0 && split.t < 0.93);
      const outline = () => {
        ctx.moveTo(...point(closed, 0, side));
        ctx.quadraticCurveTo(...point(closed, 0.5, side), ...point(closed, 1, side));
        for (let i = 0; i <= fine; i++) {
          const t = mix(closed, 0.999, i / fine);
          const before = mix(closed, 0.999, (i - 1) / fine);
          for (const split of splits) {
            if (split.t > before && split.t <= t) {
              // Barbs that let go of each other leave a wedge open.
              ctx.lineTo(...point(split.t - split.open, 1, side));
              ctx.lineTo(...point(split.t, split.deep, side));
              ctx.lineTo(...point(split.t + split.open, 0.985, side));
            }
          }
          if (splits.every((split) => Math.abs(split.t - t) > split.open)) ctx.lineTo(...point(t, 1, side));
        }
        ctx.lineTo(...at(1));
        for (let i = 12; i >= 0; i--) ctx.lineTo(...at(mix(kind.from, 1, i / 12)));
        ctx.closePath();
      };
      ctx.fillStyle = base;
      ctx.beginPath();
      outline();
      ctx.fill();
      ctx.save();
      ctx.beginPath();
      outline();
      ctx.clip();

      // A band between two places on the shaft that follows the barbs outwards.
      const band = (t0: number, t1: number, color: string, s0 = 0, s1 = 1, wave = 0) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        const steps = 8;
        for (let i = 0; i <= steps; i++) {
          const s = mix(s0, s1, i / steps);
          const p = point(clamp01(t0 + wave * Math.sin(s * 5 + t0 * 40)), s, side);
          if (i === 0) ctx.moveTo(...p);
          else ctx.lineTo(...p);
        }
        for (let i = steps; i >= 0; i--) {
          const s = mix(s0, s1, i / steps);
          ctx.lineTo(...point(clamp01(t1 + wave * Math.sin(s * 5 + t1 * 40)), s, side));
        }
        ctx.closePath();
        ctx.fill();
      };
      const spot = (t: number, s: number, r: number, color: string, long = 1.25) => {
        const [x, y] = point(t, s, side);
        const [ax, ay] = point(Math.min(1, t + 0.02), Math.min(1, s + 0.1), side);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.ellipse(x, y, r * long, r, Math.atan2(ay - y, ax - x), 0, TAU);
        ctx.fill();
      };
      const wide = (side < 0 ? kind.left : kind.right) * length;
      const span = 1 - closed;
      switch (feather.marking) {
        case 'bars': {
          const count = Math.round(mix(4, 9, markings));
          for (let i = 0; i < count; i++) {
            const t = closed - 0.05 + ((i + 0.3 + phase * 0.4) / count) * (span + 0.02);
            band(t, t + (span / count) * mix(0.3, 0.52, markings), mark, 0, 1, 0.006);
            if (markings > 0.5) band(t + (span / count) * 0.56, t + (span / count) * 0.64, second, 0.1, 1, 0.006);
          }
          break;
        }
        case 'chevrons': {
          const count = Math.round(mix(6, 15, markings));
          for (let i = 0; i < count; i++) {
            const t = closed + ((i + 0.2) / count) * span;
            band(t, t + (span / count) * 0.42, i % 2 ? second : mark, 0, 0.86);
          }
          break;
        }
        case 'spots': {
          const rows = Math.round(mix(4, 8, markings));
          for (let i = 0; i < rows; i++) {
            const t = closed - 0.04 + ((i + 0.35) / rows) * span * 0.96;
            for (const s of [0.26, 0.74]) {
              const r = wide * mix(0.09, 0.15, markings) * (s > 0.5 ? 1 : 0.8) * mix(1.15, 0.75, i / rows);
              spot(t + (s > 0.5 ? 0 : (span / rows) * 0.5), s, r * 1.5, mark);
              spot(t + (s > 0.5 ? 0 : (span / rows) * 0.5), s, r, second);
            }
          }
          break;
        }
        case 'eye': {
          // The eye itself sits across the shaft and is painted after both vanes.
          for (let i = 0; i < 5; i++) band(closed + (i / 5) * span, closed + ((i + 0.34 * markings + 0.12) / 5) * span, withAlpha(mark, 0.4), 0.3, 1);
          break;
        }
        case 'tip':
          band(mix(0.86, 0.7, markings), 1, mark);
          band(mix(0.82, 0.64, markings), mix(0.86, 0.7, markings) - 0.01, second);
          break;
        case 'edge': {
          band(closed - 0.1, 1, mark, mix(0.84, 0.62, markings), 1);
          band(closed - 0.1, 1, second, mix(0.76, 0.52, markings), mix(0.82, 0.6, markings));
          break;
        }
        case 'streak':
          band(closed - 0.1, 0.99, mark, 0, mix(0.2, 0.46, markings));
          band(0.9, 1, mark);
          break;
        case 'mottle':
          for (let i = 0; i < 34 * markings; i++) {
            const [a, b, c] = [0, 1, 2].map((k) => Math.abs(Math.sin((i + 1) * (12.9898 + k * 7.13) + side * 2.7 + phase * 8)));
            spot(mix(closed - 0.04, 0.97, a), b, Math.max(wide, length * 0.09) * mix(0.05, 0.12, c), c > 0.75 ? second : mark, 1.9);
          }
          break;
        default:
          band(closed - 0.1, 1, withAlpha(second, 0.35), 0.5, 1);
      }

      // Every barb is one fine line, light ones between dark ones.
      const barbs = Math.round(Math.min(130, (length * (1.04 - closed)) / Math.max(0.0058, 3.1 * px)));
      for (const [color, shift] of [[withAlpha(pen.shade, 0.3), 0], [withAlpha(paper, 0.3), 0.5]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(px * 0.8, 0.0013);
        ctx.beginPath();
        for (let i = 0; i < barbs; i++) {
          const t = closed - 0.06 + ((i + shift) / barbs) * (1.05 - closed);
          if (t > 0.995 || t < kind.from + 0.01) continue;
          ctx.moveTo(...point(t, 0, side));
          ctx.quadraticCurveTo(...point(t, 0.5, side), ...point(t, 1, side));
        }
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // ── Eye spot across both vanes ──
  if (feather.marking === 'eye' && closed < 0.8) {
    const t = 0.72 + tipRoll * 0.05;
    const [x, y] = at(t);
    const [nx, ny] = normal(t);
    const r = kind.right * length * mix(0.44, 0.72, markings);
    ctx.save();
    ctx.translate(x - ny * -r * 0.5, y - nx * r * 0.5);
    ctx.rotate(Math.atan2(ny, nx));
    const drop = (s: number, color: string, dy = 0) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(0, (dy + 1.18 * s) * r);
      ctx.bezierCurveTo(-1.1 * s * r, (dy + 0.7 * s) * r, -1.05 * s * r, (dy - 1.05 * s) * r, 0, (dy - 1.05 * s) * r);
      ctx.bezierCurveTo(1.05 * s * r, (dy - 1.05 * s) * r, 1.1 * s * r, (dy + 0.7 * s) * r, 0, (dy + 1.18 * s) * r);
      ctx.fill();
    };
    drop(1.2, second);
    drop(0.98, mark);
    drop(0.74, lerpColor(second, paper, 0.4), 0.06);
    drop(0.5, mark, 0.12);
    ctx.fillStyle = second;
    ctx.beginPath();
    ctx.ellipse(0, -r * 0.08, r * 0.16, r * 0.11, 0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = withAlpha(paper, 0.32);
    ctx.lineWidth = Math.max(px * 0.8, 0.0013);
    ctx.beginPath();
    for (let i = -6; i <= 6; i++) {
      ctx.moveTo(0, i * r * 0.16);
      ctx.quadraticCurveTo(Math.sign(i + 0.5) * r * 0.5, i * r * 0.16 - r * 0.18, r, i * r * 0.16 - r * 0.55);
      ctx.moveTo(0, i * r * 0.16);
      ctx.quadraticCurveTo(-r * 0.5, i * r * 0.16 - r * 0.18, -r, i * r * 0.16 - r * 0.55);
    }
    ctx.stroke();
    ctx.restore();
  }

  // ── Shaft: thick clear quill, thin at the tip ──
  const reed = Math.max(1.5 * px, length * 0.0135);
  const rail = (grow: number, side: number) => Array.from({ length: 21 }, (_, i): Dot => {
    const t = i / 20;
    const [x, y] = at(t * 0.985);
    const [nx, ny] = normal(t);
    const w = reed * (t < 0.04 ? 0.5 + t * 12 : mix(1, 0.24, t)) * 0.5 * grow * side;
    return [x + nx * w, y + ny * w];
  });
  for (const [color, grow] of [[lerpColor(shaft, pen.shade, 0.5), 1.5], [shaft, 0.86]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    [...rail(grow, 1), ...rail(grow, -1).reverse()].forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fill();
  }
}

/** Flat shadow of a feather on the plate: vane and down as one simple shape. */
function drawShadow({ ctx, shade }: Pen, feather: Feather) {
  const { at, normal } = shaftOf(feather);
  ctx.fillStyle = withAlpha(shade, 0.17);
  ctx.beginPath();
  for (const side of [-1, 1]) {
    for (let i = 0; i <= 18; i++) {
      const t = side < 0 ? i / 18 : 1 - i / 18;
      const w = Math.max(feather.length * 0.008, vaneWidth(feather, side, Math.max(0.02, t)) * 0.97);
      const [x, y] = at(t);
      const [nx, ny] = normal(t);
      const p: Dot = [x + nx * w * side, y + ny * w * side];
      if (i === 0 && side < 0) ctx.moveTo(...p);
      else ctx.lineTo(...p);
    }
  }
  ctx.closePath();
  ctx.fill();
}

interface Spot {
  /** Place of the quill on the plate, from -0.5 to 0.5 of its size; direction (0 is up) and length. */
  x: number;
  y: number;
  turn: number;
  length: number;
  kind: keyof typeof KINDS;
  /** Feathers of one group look alike. */
  group: number;
}

/** Ways to lay a plate. Each has a large feather, some of middle size and small ones. */
const LAYOUTS: readonly (() => Spot[])[] = [
  // A wing spread like a fan.
  () => Array.from({ length: 7 }, (_, i) => ({ x: -0.3 + i * 0.03, y: 0.42 - i * 0.012, turn: mix(-0.24, 1.25, i / 6), length: mix(0.94, 0.62, (i / 6) ** 1.2), kind: 'flight' as const, group: 0 })),
  // One eye feather between two arcs of small ones.
  () => [
    { x: -0.02, y: 0.46, turn: -0.02, length: 0.98, kind: 'eye', group: 0 },
    ...[0, 1, 2].map((i) => ({ x: -0.16 - i * 0.075, y: 0.4 - i * 0.24, turn: -0.42 - i * 0.05, length: 0.3 - i * 0.02, kind: 'body' as const, group: 1 })),
    ...[0, 1, 2].map((i) => ({ x: 0.17 + i * 0.065, y: 0.4 - i * 0.24, turn: 0.42 + i * 0.05, length: 0.3 - i * 0.02, kind: 'body' as const, group: 1 })),
  ],
  // Three long feathers that bend the same way, with body feathers beside them.
  () => [
    ...[0, 1, 2].map((i) => ({ x: -0.32 + i * 0.17, y: 0.45 - i * 0.03, turn: 0.02 + i * 0.13, length: 0.96 - i * 0.12, kind: (i === 1 ? 'long' : 'tail') as keyof typeof KINDS, group: i })),
    { x: 0.27, y: 0.47, turn: 0.18, length: 0.36, kind: 'body', group: 3 },
    { x: -0.4, y: -0.12, turn: -0.1, length: 0.28, kind: 'plume', group: 3 },
  ],
  // Rows of body feathers in arcs, large below and small above.
  () => [0, 1, 2].flatMap((row) =>
    Array.from({ length: 3 + row }, (_, i) => {
      const count = 3 + row;
      const u = (i / (count - 1)) * 2 - 1;
      return { x: u * (0.31 + row * 0.02), y: 0.45 - row * 0.31 + u * u * 0.06, turn: u * 0.42, length: 0.44 - row * 0.09, kind: (row === 1 ? 'eye' : 'body') as keyof typeof KINDS, group: row };
    }),
  ),
  // A great plume of down and two flight feathers crossing below.
  () => [
    { x: -0.24, y: 0.4, turn: 0.18, length: 0.84, kind: 'plume', group: 0 },
    { x: -0.4, y: 0.4, turn: 0.95, length: 0.76, kind: 'flight', group: 1 },
    { x: 0.38, y: 0.44, turn: -0.12, length: 0.62, kind: 'tail', group: 2 },
    { x: -0.36, y: -0.2, turn: -0.05, length: 0.24, kind: 'body', group: 3 },
    { x: 0.2, y: -0.24, turn: 0.35, length: 0.22, kind: 'body', group: 3 },
  ],
  // A ring of tail feathers, as they stand on the bird.
  () => Array.from({ length: 9 }, (_, i) => {
    const u = i / 4 - 1;
    return { x: u * 0.05, y: 0.44 - Math.abs(u) * 0.02, turn: u * 0.86, length: 0.88 - Math.abs(u) * 0.14, kind: (i % 2 ? 'long' : 'eye') as keyof typeof KINDS, group: i % 2 };
  }).sort((a, b) => Math.abs(b.turn) - Math.abs(a.turn)),
];

const MARKS_FOR: Record<string, readonly Marking[]> = {
  flight: ['bars', 'tip', 'edge', 'bars', 'mottle'],
  tail: ['bars', 'streak', 'tip', 'chevrons'],
  body: ['spots', 'edge', 'bars', 'mottle', 'streak', 'spots'],
  eye: ['eye'],
  plume: ['plain'],
  long: ['chevrons', 'edge', 'bars'],
};

// scheme-mode: semantic — pale plates tinted with the foreground colours, feathers in one or two of them
export const featherStudyPlates: PatternGenerator = {
  name: 'feather-study-plates',
  displayName: 'Feather Study Plates',
  description:
    'Feathers of many birds in fine detail on pale plates: long flight feathers in a fan, eye feathers, barred and spotted ones and loose down, every barb in its place. Plumage, bird wings, natural history.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const featherSize = getParam(options, paramDefs, 'featherSize');
    const markings = getParam(options, paramDefs, 'markings');
    const down = getParam(options, paramDefs, 'down');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const px = 1 / unit;

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const bright = withoutColor(withoutColor(fgColors, ink), pale);
    const shade = lerpColor(ink, '#000000', 0.35);
    const night = contrastRatio(bg, '#000000') < 4;
    const place = forkPlaces(rand);
    const [tiltRoll, shiftX, shiftY, deal] = rolls(place(0), 4);
    const angle = (tiltRoll - 0.5) * 0.22;
    const seen = pictureTest({ width, height }, { unit, angle });
    const reach = Math.hypot(width, height) / 2 / unit;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    // The table shows between the plates.
    ctx.fillStyle = night ? lerpColor(bg, nearestHue(bright, 215), 0.2) : lerpColor(nearestHue(bright, 205), ink, 0.35);
    ctx.fillRect(-reach, -reach, reach * 2, reach * 2);

    const gap = 0.022;
    const cols = Math.ceil(reach / PLATE_W) + 2;
    const rows = Math.ceil(reach / PLATE_H) + 2;
    for (let col = -cols; col <= cols; col++) {
      const [drop] = rolls(place(1, col), 1);
      for (let row = -rows; row <= rows; row++) {
        const random = place(2, col, row);
        const cx = (col + shiftX - 0.5) * PLATE_W;
        const cy = (row + shiftY * 0.3 - 0.15 + (col & 1) * 0.42 + (drop - 0.5) * 0.12) * PLATE_H;
        if (!seen(cx, cy, 0.78)) continue;
        const [tintRoll, layoutRoll, flip, hueRoll, darkRoll, foldRoll] = rolls(random, 6);
        const number = Math.floor(deal * 60) + col * 2 + row * 3;
        const hueNo = (((number + Math.floor(hueRoll * 2)) % bright.length) + bright.length) % bright.length;
        const dusky = darkRoll < (night ? 0.5 : 0.16);
        // Paper never takes the hue of the largest feather on it.
        const tint = bright[(hueNo + 1 + Math.floor(tintRoll * Math.max(1, bright.length - 1))) % bright.length];
        const paper = dusky ? lerpColor(ink, tint, 0.2) : lerpColor(pale, tint, 0.14);
        const [w, h] = [PLATE_W - gap, PLATE_H - gap];

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate((foldRoll - 0.5) * 0.035);
        for (const [d, alpha] of [[0.014, 0.18], [0.006, 0.28]]) {
          ctx.fillStyle = withAlpha(shade, alpha);
          ctx.fillRect(-w / 2 + d * 0.6, -h / 2 + d, w, h);
        }
        ctx.fillStyle = paper;
        ctx.fillRect(-w / 2, -h / 2, w, h);
        // A frame of two thin lines, as in old picture books.
        const frame = lerpColor(paper, contrastingColor(paper, [tint, ink, pale], 1.8), 0.6);
        ctx.strokeStyle = frame;
        for (const [inset, lw] of [[0.03, 0.0042], [0.041, 0.0018]]) {
          ctx.lineWidth = Math.max(px * (lw > 0.003 ? 1.2 : 0.8), lw);
          ctx.strokeRect(-w / 2 + inset, -h / 2 + inset, w - inset * 2, h - inset * 2);
        }
        const [sx, sy] = [w - 0.11, h - 0.11];
        const layout = LAYOUTS[((number % LAYOUTS.length) + LAYOUTS.length) % LAYOUTS.length]();
        const mirror = flip < 0.5 ? -1 : 1;
        const pen: Pen = { ctx, px, markings, down, paper, shade };
        const looks = Array.from({ length: 4 }, (_, group) => {
          const [markRoll, secondRoll, toneRoll] = rolls(random, 3);
          const main = bright[(hueNo + group * (layoutRoll < 0.5 ? 2 : 3)) % bright.length];
          const vane = contrastingColor(paper, [toneRoll < 0.25 ? lerpColor(main, pale, 0.45) : toneRoll < 0.45 ? lerpColor(main, ink, 0.35) : main, lerpColor(main, dusky ? pale : ink, 0.4), dusky ? pale : ink], dusky ? 2.4 : 1.8);
          const mark = contrastingColor(vane, [lerpColor(ink, main, 0.12), pale, ink], 2);
          const second = contrastingColor(vane, [pick(withoutColor(bright, main), secondRoll), lerpColor(pale, main, 0.15), ink], 1.45);
          return { vane, shaded: lerpColor(vane, dusky ? pale : shade, 0.16), mark, second, markRoll };
        });
        const feathers = layout.map((item) => {
          const own = forkRand(random);
          const [turnRoll, lengthRoll, bendRoll] = rolls(own, 3);
          const kind = KINDS[item.kind];
          const look = looks[item.group];
          const length = item.length * sy * mix(0.96, 1.04, lengthRoll) * featherSize;
          return {
            x: item.x * sx,
            // Longer feathers grow about their middle, so they stay on the plate.
            y: item.y * sy + (length - item.length * sy) * 0.4,
            turn: item.turn + (turnRoll - 0.5) * 0.08,
            feather: {
              kind,
              length,
              bend: kind.bend * mix(0.75, 1.3, bendRoll) * (item.turn < -0.2 ? -1 : 1),
              marking: pick(MARKS_FOR[item.kind], look.markRoll),
              vane: look.vane,
              shaded: look.shaded,
              mark: look.mark,
              second: look.second,
              shaft: contrastingColor(look.vane, [lerpColor(pale, look.vane, 0.15), lerpColor(ink, look.vane, 0.2)], 1.5),
              fluff: contrastingColor(paper, [item.kind === 'plume' ? look.vane : lerpColor(look.vane, paper, 0.45), look.vane], 1.3),
              rand: own,
            } satisfies Feather,
          };
        });
        // Overlapping feathers of a fan each throw a shadow on the one below.
        for (const { x, y, turn, feather } of feathers) {
          for (const under of [true, false]) {
            ctx.save();
            ctx.scale(mirror, 1);
            ctx.translate(x + (under ? 0.007 * mirror : 0), y + (under ? 0.012 : 0));
            ctx.rotate(turn);
            if (under) drawShadow(pen, feather);
            else drawFeather(pen, feather);
            ctx.restore();
          }
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
