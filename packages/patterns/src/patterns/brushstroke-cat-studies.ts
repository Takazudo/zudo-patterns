import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createNoise2D, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'catSize', label: 'Cat Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'inkFlow', label: 'Ink Flow (dry to wet)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'playfulness', label: 'Playfulness', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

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

// ── The brush ─────────

/** One point of a stroke: x, y and half the width of the brush there */
type Mark = readonly [number, number, number];
type Noise = (x: number, y: number) => number;

/** Even points along the smooth line through the marks. The round heel and toe of the brush are added. */
function spineOf(marks: readonly Mark[], pixel: number) {
  const at = (i: number) => marks[Math.max(0, Math.min(marks.length - 1, i))];
  const spots: [number, number, number][] = [];
  for (let i = 0; i < marks.length - 1; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const steps = Math.max(3, Math.min(16, Math.ceil((Math.hypot(c[0] - b[0], c[1] - b[1]) * pixel) / 4)));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1 | 2) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      spots.push([spline(0), spline(1), Math.max(0.002, spline(2))]);
    }
  }
  spots.push([...marks[marks.length - 1]]);
  const beyond = ([x, y, w]: Mark, [px, py]: Mark) => {
    const span = Math.hypot(x - px, y - py) || 1;
    return [0.25, 0.5, 0.75, 1].map((by): [number, number, number] => [x + ((x - px) / span) * w * by, y + ((y - py) / span) * w * by, w]);
  };
  const last = spots.length - 1;
  return [...beyond(spots[0], spots[1]).reverse(), ...spots, ...beyond(spots[last], spots[last - 1])];
}

class Brush {
  constructor(
    readonly ctx: Ctx,
    readonly noise: Noise,
    /** Pixels per unit */
    readonly pixel: number,
    readonly paper: string,
    readonly ink: string,
    readonly accent: string,
    /** How soon the strokes run dry, 0 to 1 */
    readonly thirst: number,
    readonly own: Rand,
  ) {}
  /** Ink with more or less water: 1 is black, 0 is paper */
  wash(depth: number) {
    return lerpColor(this.paper, this.ink, depth);
  }
  /** The same brush on a sheet that is moved, turned and scaled */
  at(x: number, y: number, size: number, turn: number, mirror: boolean, draw: (brush: Brush) => void) {
    const { ctx, noise, pixel, paper, ink, accent, thirst, own } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Brush(ctx, noise, pixel * size, paper, ink, accent, thirst, own));
    ctx.restore();
  }
  /**
   * One stroke. `dry` is the share of its length in which the hairs part, before
   * the ink flow of the picture is counted in. Everything is a single fill.
   */
  stroke(color: string, dry: number, ...marks: Mark[]) {
    const { ctx, noise, pixel } = this;
    const offset = this.own() * 300;
    const spots = spineOf(marks, pixel);
    const last = spots.length - 1;
    const widest = Math.max(...spots.map((spot) => spot[2]));
    const strands = Math.max(1, Math.min(46, Math.round((widest * pixel) / 1.15)));
    const far = [0];
    for (let i = 1; i <= last; i++) far.push(far[i - 1] + Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]));
    const [length, heel, toe] = [far[last], spots[0][2], spots[last][2]];
    const normals = spots.map((_, i): Dot => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      const span = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [-(b[1] - a[1]) / span, (b[0] - a[0]) / span];
    });
    // The outer hairs swing a little, so no edge is a clean curve
    const swell = spots.map((_, i) => 1 + 0.07 * noise(offset, (far[i] / widest) * 0.8));
    const drain = Math.min(0.95, dry * this.thirst * 2.3);
    const strand = (side: number, half: number, wetAt: (i: number) => boolean) => {
      const round = 1 - Math.sqrt(1 - Math.min(1, side * side));
      const [from, to] = [heel * round, length - toe * round];
      let run: number[] = [];
      const lay = () => {
        const count = run.length;
        const [fresh, full] = [run[0] === 0 || far[run[0] - 1] < from, run[count - 1] === last || far[run[count - 1] + 1] > to];
        const edge = (k: number, way: number): Dot => {
          const i = run[k];
          const thin = strands === 1 ? 1 : Math.min(1, fresh ? 1 : (k + 0.5) / 2.5, full ? 1 : (count - k - 0.7) / Math.min(6, count * 0.6));
          const off = (side + way * half * Math.max(0.12, thin)) * spots[i][2] * swell[i];
          // The round ends lie between two points of the spine
          const next = k === 0 && fresh && i > 0 ? i - 1 : k === count - 1 && full && i < last ? i + 1 : i;
          const by = next === i ? 0 : ((next < i ? from : to) - far[i]) / (far[next] - far[i] || 1);
          return [mix(spots[i][0], spots[next][0], by) + normals[i][0] * off, mix(spots[i][1], spots[next][1], by) + normals[i][1] * off];
        };
        ctx.moveTo(...edge(0, -1));
        for (let k = 1; k < count; k++) ctx.lineTo(...edge(k, -1));
        for (let k = count - 1; k >= 0; k--) ctx.lineTo(...edge(k, 1));
        ctx.closePath();
      };
      for (let i = 0; i <= last + 1; i++) {
        if (i <= last && far[i] >= from && far[i] <= to && wetAt(i)) run.push(i);
        else {
          if (run.length > 1) lay();
          run = [];
        }
      }
    };
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let s = 0; s < strands; s++) {
      const side = strands === 1 ? 0 : ((s + 0.5) / strands) * 2 - 1;
      strand(side, 1.25 / strands, (i) => {
        if (drain < 0.02) return true;
        const drained = (far[i] / length - (1 - drain)) / drain;
        if (drained <= 0) return true;
        const along = far[i] / widest;
        return (noise(side * 11 + offset, along * 0.3) * 0.32 + noise(side * 2.4 - offset, along * 0.14) * 0.26 + 0.52 - side * side * 0.08) > drained * 0.8;
      });
    }
    ctx.fill();
    // Single hairs leave lighter marks inside a broad stroke
    if (strands > 9) {
      ctx.fillStyle = lerpColor(color, this.paper, 0.16);
      ctx.beginPath();
      for (let s = 0; s < strands; s += 3) {
        const side = (((s + 0.5) / strands) * 2 - 1) * 0.9;
        strand(side, 0.3 / strands, (i) => far[i] / length < 1 - drain * 0.7 && noise(side * 5 + offset, (far[i] / widest) * 0.35) > 0.24);
      }
      ctx.fill();
    }
  }
  drop(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
    this.ctx.fill();
  }
  /** A fine line with the tip of the brush, never thinner than a pixel */
  hair(color: string, width: number, ...points: Dot[]) {
    const w = Math.max(width, 0.55 / this.pixel);
    const n = points.length - 1;
    this.stroke(color, 0, ...points.map(([x, y], i): Mark => [x, y, i === n && n > 0 ? w * 0.5 : w]));
  }
}

// ── Cats. They fill a circle with a radius of one and look to the left. ─────────

interface Coat {
  /** How dark the ink is: back, head and tail, legs that stand behind */
  body: number;
  head: number;
  tail: number;
  far: number;
}
const COATS: readonly Coat[] = [
  { body: 0.97, head: 0.97, tail: 0.97, far: 0.62 },
  { body: 0.46, head: 0.97, tail: 0.97, far: 0.32 },
  { body: 0.97, head: 0.97, tail: 0.5, far: 0.55 },
  { body: 0.42, head: 0.46, tail: 0.9, far: 0.28 },
];
type Eyes = 'open' | 'shut' | 'wide' | 'none';

function head(brush: Brush, coat: Coat, x: number, y: number, r: number, turn: number, eyes: Eyes, more?: (brush: Brush) => void) {
  brush.at(x, y, r, turn, false, (b) => {
    const color = b.wash(coat.head);
    // A gap in the ink keeps the head apart from a back of the same tone
    if (Math.abs(coat.head - coat.body) < 0.1 && coat.head > 0) b.stroke(b.paper, 0, [-0.36, 0.06, 0.77], [0, 0, 0.87], [0.36, 0.06, 0.77]);
    for (const s of [-1, 1]) b.stroke(color, 0, [s * 0.36, -0.36, 0.36], [s * 0.6, -0.84, 0.2], [s * 0.76, -1.34, 0.015]);
    b.stroke(color, 0, [-0.36, 0.06, 0.7], [0, 0, 0.8], [0.36, 0.06, 0.7]);
    if (eyes === 'none') return;
    for (const s of [-1, 1]) {
      const [ex, ey] = [s * 0.42, -0.02];
      if (eyes === 'shut') b.hair(b.paper, 0.055, [ex - 0.2, ey + 0.02], [ex, ey + 0.13], [ex + 0.2, ey + 0.02]);
      else {
        b.drop(b.paper, ex, ey, eyes === 'wide' ? 0.23 : 0.22, eyes === 'wide' ? 0.23 : 0.145, s * 0.32);
        b.drop(b.ink, ex, ey, eyes === 'wide' ? 0.07 : 0.055, eyes === 'wide' ? 0.09 : 0.125);
      }
      for (const [dy, up] of [[0.3, -0.16], [0.42, 0.06]]) b.hair(b.wash(0.8), 0.022, [s * 0.86, dy], [s * 1.3, dy + up * 0.6], [s * 1.78, dy + up * 1.9]);
    }
    b.stroke(b.accent, 0, [-0.05, 0.27, 0.075], [0.05, 0.27, 0.075]);
    b.hair(b.paper, 0.034, [-0.2, 0.46], [-0.08, 0.52], [0, 0.4], [0.08, 0.52], [0.2, 0.46]);
    more?.(b);
  });
}

type Pose = (b: Brush, coat: Coat) => void;
const tone = (b: Brush, coat: Coat) => ({ body: b.wash(coat.body), tail: b.wash(coat.tail), far: b.wash(coat.far), pale: b.wash(0.14), mid: b.wash(0.34) });

const CALM: readonly Pose[] = [
  (b, coat) => { // Sits with its back to us
    const { body, tail, pale } = tone(b, coat);
    b.stroke(pale, 0.5, [-0.95, 0.74, 0.1], [0, 0.78, 0.16], [1, 0.72, 0.08]);
    b.stroke(tail, 0.3, [0.1, 0.6, 0.1], [0.56, 0.7, 0.11], [0.86, 0.42, 0.095], [0.76, 0.08, 0.07], [0.92, -0.16, 0.02]);
    b.stroke(body, 0.36, [0, -0.3, 0.17], [-0.03, 0, 0.29], [-0.01, 0.34, 0.41], [0.02, 0.56, 0.4]);
    head(b, coat, 0, -0.5, 0.31, 0.12, 'none');
  },
  (b, coat) => { // A loaf that sleeps
    const { body, tail, pale } = tone(b, coat);
    b.stroke(pale, 0.5, [-1, 0.6, 0.12], [0, 0.66, 0.2], [1, 0.58, 0.1]);
    b.stroke(body, 0.3, [-0.42, 0.22, 0.3], [-0.05, 0.02, 0.4], [0.35, 0.12, 0.4], [0.62, 0.36, 0.22]);
    b.stroke(tail, 0.4, [0.74, 0.46, 0.09], [0.36, 0.62, 0.1], [-0.1, 0.62, 0.08], [-0.34, 0.55, 0.02]);
    head(b, coat, -0.56, 0.18, 0.31, -0.1, 'shut');
  },
  (b, coat) => { // Curled up in one round stroke
    const { body, tail, mid } = tone(b, coat);
    b.drop(mid, 0, 0.08, 0.46, 0.4);
    const ring = (from: number, to: number, r: number, widths: readonly number[]) => widths.map((w, i): Mark => [...polar(r, mix(from, to, i / (widths.length - 1)), 0, 0.06), w]);
    b.stroke(body, 0.34, ...ring(3.5, 8.1, 0.5, [0.2, 0.28, 0.33, 0.35, 0.33, 0.26, 0.18]));
    head(b, coat, -0.42, 0.26, 0.29, -0.5, 'shut');
    b.stroke(tail, 0.4, [0.42, 0.52, 0.1], [0.1, 0.72, 0.1], [-0.26, 0.7, 0.07], [-0.46, 0.6, 0.02]);
  },
  (b, coat) => { // Washes a leg
    const { body, tail, far, pale } = tone(b, coat);
    b.stroke(pale, 0.5, [-0.8, 0.78, 0.08], [0.1, 0.8, 0.16], [0.95, 0.76, 0.08]);
    b.stroke(tail, 0.4, [0.34, 0.62, 0.1], [0.72, 0.68, 0.1], [0.98, 0.5, 0.07], [0.9, 0.28, 0.02]);
    b.stroke(far, 0, [-0.1, 0.55, 0.13], [-0.4, 0.7, 0.085], [-0.66, 0.72, 0.05]);
    b.stroke(body, 0.36, [-0.06, -0.24, 0.17], [0.16, 0.02, 0.3], [0.18, 0.36, 0.4], [0.04, 0.58, 0.3]);
    b.stroke(body, 0.12, [0.02, 0.48, 0.18], [-0.36, 0.06, 0.13], [-0.62, -0.42, 0.075], [-0.72, -0.74, 0.055]);
    head(b, coat, -0.24, -0.34, 0.29, -0.55, 'shut', (h) => h.stroke(h.accent, 0, [-0.12, 0.62, 0.1], [-0.22, 0.84, 0.085]));
  },
  (b, coat) => { // Sits and looks at you
    const { body, tail, pale } = tone(b, coat);
    b.stroke(pale, 0.5, [-1, 0.76, 0.08], [0, 0.8, 0.16], [0.95, 0.74, 0.1]);
    b.stroke(body, 0.2, [0, -0.12, 0.2], [0, 0.2, 0.3], [0, 0.5, 0.37]);
    for (const s of [-1, 1]) b.stroke(body, 0, [s * 0.13, 0.2, 0.1], [s * 0.13, 0.6, 0.1], [s * 0.15, 0.78, 0.095]);
    b.hair(b.wash(coat.body > 0.7 ? 0.45 : 0.9), 0.014, [0, 0.4], [0.01, 0.62], [0, 0.84]);
    b.stroke(tail, 0.34, [0.34, 0.76, 0.09], [0.66, 0.64, 0.1], [0.72, 0.3, 0.09], [0.52, 0.12, 0.06], [0.6, -0.04, 0.02]);
    b.stroke(b.accent, 0, [-0.19, -0.02, 0.05], [0, 0.05, 0.055], [0.19, -0.02, 0.05]);
    head(b, coat, 0, -0.38, 0.38, 0, 'open');
  },
  (b, coat) => { // Sits upright and watches a fly
    const { body, tail, far, pale } = tone(b, coat);
    b.stroke(pale, 0.5, [-0.7, 0.8, 0.07], [0.2, 0.82, 0.14], [0.9, 0.78, 0.07]);
    b.stroke(tail, 0.4, [0.42, 0.68, 0.09], [0.78, 0.76, 0.09], [1.02, 0.6, 0.06], [1.04, 0.4, 0.02]);
    b.stroke(far, 0, [-0.02, 0.05, 0.12], [-0.06, 0.4, 0.075], [-0.06, 0.72, 0.055], [-0.14, 0.76, 0.04]);
    b.stroke(body, 0.3, [-0.08, -0.2, 0.17], [0.06, 0.1, 0.25], [0.24, 0.42, 0.36], [0.3, 0.6, 0.3]);
    b.stroke(body, 0, [-0.12, 0, 0.14], [-0.18, 0.36, 0.08], [-0.18, 0.72, 0.055], [-0.28, 0.77, 0.04]);
    head(b, coat, -0.18, -0.4, 0.29, -0.34, 'open');
    b.drop(b.accent, -0.8, -0.74, 0.045);
    for (const s of [-1, 1]) b.stroke(b.wash(0.34), 0, [-0.8 + s * 0.02, -0.78, 0.02], [-0.8 + s * 0.09, -0.86, 0.045]);
    b.hair(b.wash(0.34), 0.008, [-0.72, -0.72], [-0.6, -0.8], [-0.5, -0.94], [-0.42, -0.8]);
  },
  (b, coat) => { // The gap between two strokes
    const color = b.wash(0.97);
    b.stroke(color, 0.42, [-0.3, -0.94, 0.26], [-0.5, -0.42, 0.33], [-0.46, 0.2, 0.36], [-0.56, 0.72, 0.3]);
    b.stroke(b.wash(coat.far + 0.1), 0.42, [0.44, -0.86, 0.28], [0.44, -0.3, 0.34], [0.5, 0.24, 0.38], [0.5, 0.74, 0.28]);
    const cut: Coat = { body: 0, head: 0, tail: 0, far: 0 };
    b.stroke(b.paper, 0, [0, -0.14, 0.2], [0, 0.2, 0.3], [0, 0.66, 0.39]);
    b.stroke(b.paper, 0, [0.3, 0.8, 0.08], [0.62, 0.66, 0.085], [0.66, 0.34, 0.07], [0.52, 0.16, 0.02]);
    head(b, cut, 0, -0.36, 0.37, 0, 'none');
    for (const s of [-1, 1]) b.drop(b.ink, s * 0.16, -0.36, 0.055, 0.075);
    b.stroke(b.accent, 0, [-0.02, -0.24, 0.028], [0.02, -0.24, 0.028]);
  },
];

const PLAYFUL: readonly Pose[] = [
  (b, coat) => { // Stretches
    const { body, tail, far, pale } = tone(b, coat);
    b.stroke(pale, 0.5, [-1.1, 0.8, 0.07], [0, 0.82, 0.14], [0.9, 0.78, 0.08]);
    b.stroke(far, 0, [0.5, -0.1, 0.17], [0.62, 0.2, 0.1], [0.74, 0.42, 0.065], [0.66, 0.74, 0.05]);
    b.stroke(tail, 0.4, [0.5, -0.32, 0.09], [0.82, -0.48, 0.095], [0.9, -0.8, 0.085], [0.66, -0.96, 0.025]);
    b.stroke(body, 0.16, [-0.4, 0.34, 0.18], [-0.1, 0.18, 0.19], [0.2, -0.12, 0.24], [0.42, -0.18, 0.26]);
    b.stroke(body, 0, [0.42, -0.1, 0.22], [0.38, 0.2, 0.13], [0.5, 0.42, 0.07], [0.42, 0.72, 0.055], [0.32, 0.76, 0.04]);
    for (const [dy, color] of [[-0.04, far], [0.03, body]] as const) b.stroke(color, 0, [-0.38, 0.38 + dy, 0.14], [-0.68, 0.62 + dy, 0.08], [-1.02, 0.72 + dy, 0.055]);
    head(b, coat, -0.54, 0.3, 0.27, -0.12, 'shut');
  },
  (b, coat) => { // An arched back and every hair on end
    const { body, tail, far, pale } = tone(b, coat);
    b.stroke(pale, 0.5, [-0.95, 0.78, 0.07], [0, 0.8, 0.14], [0.95, 0.76, 0.08]);
    for (const [x, lean] of [[-0.28, 0.05], [0.42, 0.1]]) b.stroke(far, 0, [x, 0, 0.11], [x + lean, 0.4, 0.05], [x + lean, 0.72, 0.042]);
    b.stroke(tail, 0.6, [0.52, -0.1, 0.07], [0.76, -0.3, 0.13], [0.78, -0.64, 0.17], [0.7, -0.98, 0.1]);
    b.stroke(body, 0.2, [-0.5, 0.02, 0.15], [-0.36, -0.3, 0.19], [0, -0.52, 0.22], [0.34, -0.34, 0.23], [0.5, 0, 0.17]);
    for (const [x, lean] of [[-0.48, -0.06], [0.54, 0.05]]) b.stroke(body, 0, [x, 0.02, 0.13], [x + lean, 0.4, 0.06], [x + lean, 0.72, 0.045], [x + lean - 0.08, 0.76, 0.035]);
    for (let i = 0; i < 6; i++) {
      const a = Math.PI * (1.18 + i * 0.13);
      b.stroke(body, 0, [...polar(0.62, a, 0, -0.02), 0.035], [...polar(0.92, a + 0.1, 0, -0.02), 0.006]);
    }
    head(b, coat, -0.62, -0.06, 0.28, 0.1, 'wide');
  },
  (b, coat) => { // Falls off the table, and so does the cup
    const { body, tail, far, mid } = tone(b, coat);
    b.stroke(mid, 0.5, [0.26, -0.72, 0.075], [-0.3, -0.7, 0.085], [-1.05, -0.74, 0.07]);
    b.stroke(mid, 0.5, [-0.72, -0.66, 0.05], [-0.74, 0, 0.05], [-0.72, 0.6, 0.04]);
    b.stroke(tail, 0.4, [0.6, 0.12, 0.09], [0.88, 0, 0.09], [0.86, -0.3, 0.07], [1.04, -0.46, 0.02]);
    for (const [x, tx, ty] of [[0.06, 0.02, -0.52], [0.5, 0.62, -0.5]]) b.stroke(far, 0, [x, 0.06, 0.11], [mix(x, tx, 0.6), -0.26, 0.065], [tx, ty, 0.05]);
    b.stroke(body, 0.24, [-0.1, 0.1, 0.19], [0.18, 0.26, 0.25], [0.52, 0.14, 0.21]);
    for (const [x, tx, ty] of [[-0.06, -0.28, -0.42], [0.42, 0.4, -0.5]]) b.stroke(body, 0, [x, 0.08, 0.13], [mix(x, tx, 0.6), -0.2, 0.075], [tx, ty, 0.055]);
    head(b, coat, -0.32, 0.26, 0.28, 2.75, 'wide');
    b.at(0.82, 0.58, 0.2, 0.7, false, (cup) => {
      cup.stroke(cup.accent, 0.1, [0, -0.5, 0.62], [0, 0.05, 0.58], [0, 0.42, 0.38]);
      cup.stroke(cup.accent, 0, [0.5, -0.4, 0.09], [1, -0.3, 0.1], [0.92, 0.2, 0.1], [0.42, 0.3, 0.08]);
    });
    for (const [x, y, r] of [[0.52, 0.72, 0.035], [0.6, 0.88, 0.022], [1.06, 0.42, 0.028]]) b.drop(b.accent, x, y, r);
    for (const x of [-0.3, 0.12, 0.44]) b.hair(mid, 0.014, [x, 0.66], [x + 0.02, 0.82], [x, 0.98]);
  },
  (b, coat) => { // Jumps at a butterfly
    const { body, tail, far, pale } = tone(b, coat);
    b.stroke(pale, 0.7, [-0.5, 0.84, 0.05], [0.1, 0.86, 0.1], [0.9, 0.82, 0.05]);
    b.stroke(far, 0, [-0.34, -0.06, 0.12], [-0.66, 0, 0.07], [-0.9, 0.18, 0.05]);
    b.stroke(far, 0, [0.4, 0.3, 0.15], [0.56, 0.58, 0.075], [0.84, 0.72, 0.05]);
    b.stroke(tail, 0.4, [0.52, 0.14, 0.09], [0.82, -0.06, 0.09], [0.84, -0.4, 0.075], [1, -0.6, 0.02]);
    b.stroke(body, 0.2, [-0.36, -0.12, 0.18], [0, 0.02, 0.2], [0.38, 0.22, 0.24]);
    b.stroke(body, 0, [-0.38, -0.12, 0.13], [-0.74, -0.2, 0.075], [-1.02, -0.12, 0.055]);
    b.stroke(body, 0, [0.44, 0.24, 0.17], [0.76, 0.46, 0.08], [1.04, 0.52, 0.05]);
    head(b, coat, -0.5, -0.32, 0.28, 0.12, 'open');
    b.at(-0.86, -0.76, 0.2, -0.3, false, (fly) => {
      for (const s of [-1, 1]) {
        fly.stroke(fly.accent, 0, [s * 0.16, -0.06, 0.12], [s * 0.62, -0.46, 0.34]);
        fly.stroke(fly.accent, 0, [s * 0.14, 0.12, 0.1], [s * 0.46, 0.44, 0.24]);
        fly.hair(fly.ink, 0.04, [0, -0.4], [s * 0.14, -0.72], [s * 0.34, -0.9]);
      }
      fly.stroke(fly.ink, 0, [0, -0.36, 0.09], [0, 0.44, 0.05]);
    });
  },
  (b, coat) => { // On its back with a ball of wool
    const { body, tail, far, pale } = tone(b, coat);
    b.stroke(pale, 0.5, [-1.05, 0.8, 0.07], [0, 0.82, 0.15], [1.05, 0.78, 0.08]);
    b.stroke(tail, 0.4, [0.52, 0.58, 0.1], [0.84, 0.66, 0.1], [1.06, 0.46, 0.08], [1, 0.22, 0.02]);
    for (const [x, tx, ty] of [[-0.2, -0.06, -0.06], [0.36, 0.3, -0.12]]) b.stroke(far, 0, [x, 0.4, 0.12], [mix(x, tx, 0.7), 0.16, 0.07], [tx, ty, 0.052]);
    b.stroke(body, 0.24, [-0.32, 0.5, 0.21], [0.04, 0.54, 0.26], [0.42, 0.5, 0.24]);
    for (const [x, kx, tx, ty] of [[-0.28, -0.42, -0.3, -0.12], [0.44, 0.62, 0.5, -0.16]]) b.stroke(body, 0, [x, 0.42, 0.14], [kx, 0.14, 0.08], [tx, ty, 0.056]);
    head(b, coat, -0.64, 0.46, 0.29, -1.05, 'open');
    b.drop(b.accent, 0.06, -0.38, 0.27);
    for (const [turn, bend] of [[0.3, 0.16], [0.3, -0.02], [0.3, -0.18], [-0.9, 0.1], [-0.9, -0.12]]) b.at(0.06, -0.38, 0.27, turn, false, (ball) => ball.hair(ball.paper, 0.035, [-0.8, bend * 2.2], [0, bend * 4.4], [0.8, bend * 2.2]));
    b.hair(b.accent, 0.017, [0.3, -0.3], [0.56, -0.44], [0.6, -0.72], [0.34, -0.8], [0.4, -0.58], [0.74, -0.56], [0.98, -0.8]);
  },
  (b, coat) => { // Looks over the edge at a fish
    const { tail, far, mid } = tone(b, coat);
    b.stroke(tail, 0.3, [0.5, 0.3, 0.1], [0.56, -0.12, 0.1], [0.36, -0.44, 0.09], [0.56, -0.72, 0.08], [0.76, -0.56, 0.025]);
    head(b, coat, -0.24, 0, 0.44, 0, 'wide');
    b.stroke(mid, 0.4, [-1.06, 0.36, 0.12], [0, 0.34, 0.15], [1.06, 0.38, 0.12]);
    for (const x of [-0.62, 0.12]) {
      b.stroke(b.wash(coat.head), 0, [x, 0.2, 0.1], [x, 0.36, 0.1]);
      for (const s of [-1, 0, 1]) b.hair(b.paper, 0.01, [x + s * 0.05, 0.36], [x + s * 0.055, 0.43]);
    }
    for (const x of [-0.8, 0.84]) b.stroke(far, 0.5, [x, 0.52, 0.055], [x + 0.02, 0.78, 0.05], [x, 1, 0.04]);
    b.at(0.7, 0.13, 0.3, -0.06, false, (fish) => {
      fish.stroke(fish.accent, 0, [-0.62, 0, 0.14], [-0.2, 0, 0.36], [0.34, 0, 0.2], [0.6, 0, 0.09]);
      for (const s of [-1, 1]) fish.stroke(fish.accent, 0, [0.58, 0, 0.1], [0.92, s * 0.32, 0.12]);
      fish.drop(fish.paper, -0.46, -0.08, 0.07);
      fish.hair(fish.paper, 0.03, [-0.24, -0.22], [-0.16, 0], [-0.24, 0.24]);
    });
  },
  (b, coat) => { // Walks past, tail up
    const { body, tail, far, pale } = tone(b, coat);
    b.stroke(pale, 0.5, [-1, 0.78, 0.07], [0, 0.8, 0.14], [0.9, 0.76, 0.08]);
    for (const [x, kx, tx] of [[-0.34, -0.26, -0.14], [0.5, 0.66, 0.78]]) b.stroke(far, 0, [x, 0.14, 0.13], [kx, 0.42, 0.065], [tx, 0.72, 0.048]);
    b.stroke(tail, 0.36, [0.52, 0, 0.09], [0.8, -0.2, 0.085], [0.7, -0.54, 0.08], [0.88, -0.8, 0.065], [1.06, -0.62, 0.02]);
    b.stroke(body, 0.22, [-0.42, 0.04, 0.19], [0, 0.06, 0.2], [0.44, 0.06, 0.22]);
    for (const [x, kx, tx] of [[-0.44, -0.6, -0.7], [0.46, 0.4, 0.34]]) b.stroke(body, 0, [x, 0.12, 0.15], [kx, 0.42, 0.075], [tx, 0.72, 0.052], [tx - 0.09, 0.76, 0.038]);
    head(b, coat, -0.62, -0.22, 0.3, -0.06, 'open');
    b.stroke(b.accent, 0, [-0.62, 0.06, 0.045], [-0.44, 0.04, 0.05], [-0.36, -0.1, 0.04]);
  },
  (b, coat) => { // Hangs over a branch
    const { body, tail, far, mid } = tone(b, coat);
    b.stroke(tail, 0.4, [0.4, -0.06, 0.08], [0.66, 0.24, 0.085], [0.6, 0.62, 0.08], [0.78, 0.86, 0.02]);
    for (const [x, tx] of [[-0.14, -0.1], [0.24, 0.2]]) b.stroke(far, 0, [x, 0, 0.1], [x, 0.3, 0.06], [tx, 0.56, 0.05]);
    b.stroke(mid, 0.5, [-1.08, 0.12, 0.09], [-0.2, 0.02, 0.12], [1.08, -0.1, 0.07]);
    b.stroke(body, 0.2, [-0.36, 0, 0.19], [0, -0.16, 0.23], [0.36, -0.06, 0.22]);
    for (const [x, tx] of [[-0.3, -0.24], [0.4, 0.42]]) b.stroke(body, 0, [x, -0.04, 0.13], [x - 0.02, 0.28, 0.07], [tx, 0.66, 0.056]);
    head(b, coat, -0.56, 0.06, 0.29, -0.3, 'shut');
    for (const [x, y, turn] of [[0.8, -0.24, -0.6], [0.98, -0.02, 0.5], [-0.96, -0.02, -2.4]]) b.at(x, y, 0.2, turn, false, (leaf) => leaf.stroke(leaf.accent, 0, [0, 0, 0.05], [0.4, 0, 0.26], [0.95, 0, 0.02]));
  },
  (b, coat) => { // One stroke, two flicks, one drop
    const { body } = tone(b, coat);
    b.stroke(body, 0.5, [-0.44, -0.44, 0.13], [0.06, -0.46, 0.24], [0.46, -0.04, 0.32], [0.3, 0.5, 0.26], [-0.3, 0.72, 0.13], [-0.86, 0.56, 0.08], [-1, 0.3, 0.05]);
    for (const [x, tx, ty] of [[-0.42, -0.6, -0.9], [-0.12, -0.08, -0.96]]) b.stroke(body, 0, [x, -0.48, 0.1], [mix(x, tx, 0.5), -0.7, 0.075], [tx, ty, 0.008]);
    b.hair(b.paper, 0.016, [-0.5, -0.5], [-0.42, -0.44], [-0.34, -0.5]);
    for (const dy of [-0.05, 0.05]) b.hair(b.wash(0.8), 0.009, [-0.5, -0.32 + dy], [-0.74, -0.28 + dy * 1.6], [-0.96, -0.26 + dy * 3]);
    b.drop(b.accent, -0.585, -0.4, 0.055, 0.047);
  },
];

function pawPrint(brush: Brush, x: number, y: number, size: number, turn: number, color: string) {
  brush.at(x, y, size, turn, false, (b) => {
    b.stroke(color, 0, [-0.22, 0.34, 0.3], [0, 0.18, 0.34], [0.22, 0.34, 0.3]);
    for (const [dx, dy, a] of [[-0.62, -0.18, -0.5], [-0.24, -0.56, -0.14], [0.24, -0.56, 0.14], [0.62, -0.18, 0.5]]) b.drop(color, dx, dy, 0.17, 0.24, a);
  });
}

// scheme-mode: semantic — bg is the paper, the strongest colour the ink, one other colour the accent
export const brushstrokeCatStudies: PatternGenerator = {
  name: 'brushstroke-cat-studies',
  displayName: 'Brushstroke Cat Studies',
  description:
    'Cats in as few brush strokes as possible on calm paper: one stroke is a back, one a tail and a drop is the nose. They wash, stretch, fall off the table or are only the gap between two strokes, with paw prints all over.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const catSize = getParam(options, paramDefs, 'catSize');
    const inkFlow = getParam(options, paramDefs, 'inkFlow');
    const playfulness = getParam(options, paramDefs, 'playfulness');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 1, 150);

    const strongest = contrastingColor(bg, fgColors, 9);
    const ink = contrastRatio(strongest, bg) < 3 ? contrastingColor(bg, ['#ffffff', '#111111'], 9) : strongest;
    const accents = withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.7);
    const [accentRoll, firstCalm, firstPlay, firstCoat, trailTurn, trailShift] = rolls(forkRand(rand), 6);
    const accent = accents.length > 0 ? pick(accents, accentRoll) : lerpColor(bg, ink, 0.6);
    const noise = createNoise2D(forkRand(rand));
    const trailAt = forkPlaces(rand);

    const items = tossLayout(rand, {
      width,
      height,
      granularity: Math.min(width, height) / unit,
      gap: 0.022,
      tiers: [
        { radius: 0.315 * catSize, jitter: 0.06 },
        { radius: 0.165 * catSize, jitter: 0.12 },
        { radius: 0.036, jitter: 0.4, fill: 0.2 },
      ],
    });

    // Paw prints walk over the sheet, and around the cats
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(-0.5 + trailTurn);
    const reach = Math.hypot(width, height) / 2;
    const [step, lane] = [unit * 0.1, unit * 1.02];
    const [cos, sin] = [Math.cos(-0.5 + trailTurn), Math.sin(-0.5 + trailTurn)];
    const inPicture = pictureTest({ width, height }, { unit: 1, angle: -0.5 + trailTurn });
    for (let row = Math.floor(-reach / lane) - 1; row * lane < reach + lane; row++) {
      for (let i = Math.floor(-reach / step); i * step < reach; i++) {
        const own = trailAt(row, i);
        const x = i * step;
        const path = (at: number) => (row + trailShift) * lane + Math.sin(at / unit / 0.6 + row * 2.1) * unit * 0.16;
        const y = path(x) + (wrap(i, 2) ? 1 : -1) * unit * 0.034;
        if (!inPicture(x, y, unit * 0.05)) continue;
        const [px, py] = [width / 2 + x * cos - y * sin, height / 2 + x * sin + y * cos];
        if (items.some((item) => item.tier < 2 && Math.hypot(item.x - px, item.y - py) < item.r * 0.97)) continue;
        const brush = new Brush(ctx, noise, 1, bg, ink, accent, 0, own);
        pawPrint(brush, x, y, unit * 0.036, Math.PI / 2 + Math.atan2(path(x + 1) - path(x), 1), lerpColor(bg, ink, 0.2));
      }
    }
    ctx.restore();

    for (const { x, y, r, rotation, tier, rand: own } of items) {
      // The place on the sheet, counted from the middle, so that neighbours differ on a canvas of any size
      const cell = tier === 0 ? 0.63 * catSize + 0.022 : 0.33 * catSize + 0.022;
      const place = Math.round((x - width / 2) / unit / cell) + Math.round((y - height / 2) / unit / cell) * 3 + tier * 4;
      const [mood, side, coatRoll, tilt] = rolls(own, 4);
      const brush = new Brush(ctx, noise, 1, bg, ink, accent, 0.12 + (1 - inkFlow) * 0.68, own);
      if (tier === 2) {
        // Ink that fell off the brush. More of it when the brush is wet.
        const color = coatRoll < 0.3 ? accent : lerpColor(bg, ink, coatRoll < 0.6 ? 0.4 : 0.92);
        const grow = 0.45 + inkFlow * 0.75;
        brush.drop(color, x, y, r * 0.42 * grow, r * 0.38 * grow, rotation);
        for (let i = 0; i < 4; i++) {
          const [turn, away, size] = rolls(own, 3);
          if (i / 4 < inkFlow) brush.drop(color, ...polar(r * (0.6 + away * 0.7) * grow, rotation + (turn - 0.5) * 2, x, y), r * (0.07 + size * 0.12) * grow);
        }
        continue;
      }
      const lively = mood < playfulness;
      const pose = lively ? PLAYFUL[wrap(place * 4 + Math.floor(firstPlay * PLAYFUL.length), PLAYFUL.length)] : CALM[wrap(place * 3 + Math.floor(firstCalm * CALM.length), CALM.length)];
      const coat = COATS[wrap(Math.floor(firstCoat * COATS.length) + (coatRoll < 0.55 ? 0 : place), COATS.length)];
      brush.at(x, y, r * 0.97, (tilt - 0.5) * 0.16, side < 0.5, (b) => pose(b, coat));
    }
  },
};
