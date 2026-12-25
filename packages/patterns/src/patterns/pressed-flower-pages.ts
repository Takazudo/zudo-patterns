import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, forkPlaces, forkRand, nearestHue, paintBlend, pictureTest, traceClosedPath, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plantSize', label: 'Plant Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fading', label: 'Fading (fresh to very old)', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  { type: 'slider', key: 'tape', label: 'Paper Tape', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Height of an album page, as a share of the canvas's short side. */
const PAGE = 0.82;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

interface PetalShape {
  long: number;
  wide: number;
  /** Depth of the dent at the tip, 0 to 1. A negative value gives a pointed tip. */
  dent?: number;
  veins?: number;
}

/** Flat, dry and see-through plant parts. Plants stand on (0, 0) and are about 100 tall. */
class Press {
  constructor(
    readonly ctx: Ctx,
    readonly random: Rand,
    readonly pixels: number,
    private readonly paper: string,
    private readonly ink: string,
    private readonly fading: number,
  ) {}

  private dry(color: string): string {
    const { paper, ink, fading } = this;
    return lerpColor(color, lerpColor(paper, ink, 0.42), fading * 0.5);
  }

  /** Paint one thin layer; where layers overlap both can be seen */
  film(color: string, alpha: number, path: () => void) {
    const { ctx } = this;
    const tone = this.dry(color);
    ctx.save();
    ctx.globalCompositeOperation = paintBlend(tone, this.paper);
    ctx.globalAlpha = alpha * mix(1, 0.62, this.fading);
    ctx.fillStyle = tone;
    ctx.beginPath();
    path();
    ctx.fill();
    ctx.restore();
  }

  vein(color: string, width: number, alpha: number, path: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = lerpColor(this.dry(color), this.ink, 0.32);
    ctx.lineWidth = Math.max(width, 0.7 / this.pixels);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    path();
    ctx.stroke();
    ctx.restore();
  }

  petal(color: string, x: number, y: number, angle: number, { long, wide, dent = 0, veins = 3 }: PetalShape) {
    const { ctx, random } = this;
    const [a, b, c, d] = [random(), random(), random(), random()];
    const [l, w] = [long * (0.9 + a * 0.2), wide * (0.88 + b * 0.24)];
    const lean = (c - 0.5) * w * 0.3;
    const trace = (k: number) => {
      const [kl, kw] = [l * k, w * k];
      ctx.moveTo(0, 0);
      if (dent < 0) {
        ctx.bezierCurveTo(-kw * 0.75, -kl * 0.28, -kw * 0.55, -kl * 0.75, lean, -kl);
        ctx.bezierCurveTo(kw * 0.55, -kl * 0.75, kw * 0.75, -kl * 0.28, 0, 0);
      } else {
        ctx.bezierCurveTo(-kw * 0.7, -kl * 0.24, -kw * 0.98, -kl * 0.9, -kw * 0.3 + lean, -kl * (0.98 + d * 0.06));
        ctx.quadraticCurveTo(lean, -kl * (1.05 - dent * 0.36), kw * 0.3 + lean, -kl);
        ctx.bezierCurveTo(kw * 0.98, -kl * 0.88, kw * 0.7, -kl * 0.24, 0, 0);
      }
      ctx.closePath();
    };
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    this.film(color, 0.62, () => trace(1));
    // Colour lasts longest near the heart of the flower
    this.film(color, 0.34, () => trace(0.66));
    this.vein(color, 0.35, 0.55, () => trace(1));
    if (veins > 0 && l * this.pixels > 16) {
      this.vein(color, 0.3, 0.38, () => {
        for (let i = 0; i < veins; i++) {
          const side = veins === 1 ? 0 : (i / (veins - 1)) * 2 - 1;
          ctx.moveTo(side * w * 0.06, -l * 0.12);
          ctx.quadraticCurveTo(side * w * 0.5, -l * 0.45, side * w * 0.36 + lean, -l * (0.86 - Math.abs(side) * 0.08));
        }
      });
    }
    ctx.restore();
  }

  stem(color: string, width: number, points: string) {
    const { ctx } = this;
    const n = points.trim().split(/\s+/).map(Number);
    const count = n.length / 2;
    const at = (i: number) => Math.max(0, Math.min(count - 1, i)) * 2;
    ctx.save();
    ctx.strokeStyle = this.dry(color);
    ctx.globalAlpha = 0.92;
    ctx.lineWidth = Math.max(width, 1 / this.pixels);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(n[0], n[1]);
    for (let i = 0; i < count - 1; i++) {
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      ctx.bezierCurveTo(n[b] + (n[c] - n[a]) / 6, n[b + 1] + (n[c + 1] - n[a + 1]) / 6, n[c] - (n[d] - n[b]) / 6, n[c + 1] - (n[d + 1] - n[b + 1]) / 6, n[c], n[c + 1]);
    }
    ctx.stroke();
    ctx.restore();
  }

  leaf(color: string, x: number, y: number, angle: number, long: number, wide: number, ribs = 5) {
    const { ctx, random } = this;
    const bend = (random() - 0.5) * long * 0.3;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    this.film(color, 0.8, () => {
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-wide, -long * 0.25, -wide * 0.8 + bend, -long * 0.7, bend, -long);
      ctx.bezierCurveTo(wide * 0.8 + bend, -long * 0.7, wide, -long * 0.25, 0, 0);
    });
    this.vein(color, 0.45, 0.7, () => {
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(0, -long * 0.55, bend, -long * 0.97);
      if (long * this.pixels < 22) return;
      for (let i = 1; i <= ribs; i++) {
        const t = i / (ribs + 1.4);
        const [cx, reach] = [bend * t * t, wide * 0.62 * Math.sin(Math.PI * (0.18 + t * 0.8))];
        for (const s of [-1, 1]) {
          ctx.moveTo(cx, -long * t);
          ctx.lineTo(cx + s * reach, -long * (t + 0.13));
        }
      }
    });
    ctx.restore();
  }

  dots(color: string, alpha: number, spots: [number, number, number][]) {
    this.film(color, alpha, () => {
      for (const [x, y, r] of spots) {
        this.ctx.moveTo(x + r, y);
        this.ctx.arc(x, y, r, 0, TAU);
      }
    });
  }

  at(x: number, y: number, scale: number, turn: number, draw: (press: Press) => void, flip = false) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.scale(flip ? -scale : scale, scale);
    draw(new Press(ctx, forkRand(this.random), this.pixels * scale, this.paper, this.ink, this.fading));
    ctx.restore();
  }
}

/** Petals around a heart, one of them often gone */
function bloom(p: Press, color: string, x: number, y: number, count: number, shape: PetalShape, lost = true) {
  const [turn, gone] = [p.random() * TAU, p.random()];
  const missing = lost && gone < 0.45 ? Math.floor((gone / 0.45) * count) : -1;
  for (let i = 0; i < count; i++) {
    const jitter = (p.random() - 0.5) * 0.3;
    // Every second petal first, so neighbours lie over and under each other
    const k = (i * 2) % count + (count % 2 === 0 && i >= count / 2 ? 1 : 0);
    if (k !== missing) p.petal(color, x, y, turn + (k / count) * TAU + jitter, shape);
  }
}

interface Tones {
  /** Two bright petal colours chosen for the page */
  a: string;
  b: string;
  red: string;
  blue: string;
  violet: string;
  yellow: string;
  green: string;
  /** A duller second green */
  moss: string;
  dark: string;
}
type Plant = (p: Press, tones: Tones) => void;

const poppy: Plant = (p, { red, green, dark }) => {
  p.stem(green, 1.3, '0 0 3 -24 -3 -48 4 -70');
  p.stem(green, 1.1, '2 -22 16 -40 24 -60 32 -64 36 -57');
  p.petal(green, 36, -58, Math.PI * 0.94, { long: 13, wide: 9, dent: -1, veins: 1 });
  p.petal(red, 36, -50, Math.PI * 0.98, { long: 8, wide: 6 });
  for (const [x, y, a, l] of [[1, -10, -1.1, 25], [2, -18, 1.2, 24], [-1, -36, -0.95, 20]]) {
    p.leaf(green, x, y, a, l, 3);
    for (const [t, s] of [[0.35, -1], [0.45, 1], [0.6, -1], [0.7, 1]]) p.leaf(green, x + Math.sin(a) * l * t, y - Math.cos(a) * l * t, a + s * 0.8, l * 0.4, 1.7, 0);
  }
  bloom(p, red, 4, -76, 5, { long: 24, wide: 21, dent: 0.25, veins: 7 });
  p.dots(dark, 0.85, [[4, -76, 4]]);
  p.dots(dark, 0.7, Array.from({ length: 18 }, (_, i) => [4 + Math.cos((i / 18) * TAU) * (6.5 + p.random() * 3), -76 + Math.sin((i / 18) * TAU) * (6.5 + p.random() * 3), 0.8] as [number, number, number]));
};

const cosmos: Plant = (p, { a, yellow, green }) => {
  p.stem(green, 1.1, '0 0 -3 -26 3 -50 0 -72');
  p.stem(green, 0.9, '-2 -28 -14 -44 -23 -52 -25 -60');
  for (const [x, y, s] of [[-2, -14, 1], [-1, -22, -1], [2, -42, 1], [2, -52, -1]]) {
    for (let i = 0; i < 4; i++) p.stem(green, 0.55, `${x} ${y} ${x + s * (6 + i * 2)} ${y - 5 - i * 3} ${x + s * (13 + i * 2)} ${y - 6 - i * 5}`);
  }
  bloom(p, a, 0, -77, 8, { long: 21, wide: 9.4, dent: 0.5, veins: 4 });
  p.dots(yellow, 0.95, [[0, -77, 4.6]]);
  p.dots(green, 0.6, [[-1, -78, 1], [1.6, -76, 1], [0.6, -79, 0.9], [-1.4, -75, 0.9]]);
  // The second flower lies on its side
  for (const t of [-0.75, 0.75, -0.4, 0.4, 0]) p.petal(a, -25, -61, t, { long: 17, wide: 7.6, dent: 0.4 });
  p.petal(green, -25, -58, 0, { long: 6, wide: 5 });
};

const pansy: Plant = (p, { violet, yellow, green, dark }) => {
  p.stem(green, 1.2, '0 0 6 -22 2 -46 -4 -62');
  p.stem(green, 1.1, '3 -12 16 -26 22 -38');
  p.leaf(green, 4, -22, 1, 24, 9);
  p.leaf(green, 3, -14, -1.1, 26, 9);
  p.leaf(green, 4, -36, -0.9, 18, 7);
  const face = (x: number, y: number, s: number) => {
    p.petal(violet, x, y, -0.42, { long: 21 * s, wide: 19 * s, veins: 5 });
    p.petal(violet, x, y, 0.46, { long: 21 * s, wide: 19 * s, veins: 5 });
    p.petal(yellow, x, y, -1.62, { long: 17 * s, wide: 16 * s, veins: 5 });
    p.petal(yellow, x, y, 1.66, { long: 17 * s, wide: 16 * s, veins: 5 });
    p.petal(yellow, x, y, Math.PI, { long: 18 * s, wide: 22 * s, dent: 0.3, veins: 7 });
    for (const a of [-1.62, 1.66, Math.PI]) p.petal(dark, x, y, a, { long: 9 * s, wide: 8 * s, veins: 0 });
    p.dots(yellow, 1, [[x, y, 1.8 * s]]);
  };
  face(-5, -70, 1.1);
  face(23, -44, 0.72);
};

const fern: Plant = (p, { green }) => {
  p.stem(green, 1.3, '0 2 2 -20 -1 -46 0 -74 4 -95');
  const spine = (t: number) => [Math.sin(t * 4) * 1.2 + t * t * t * 5, -t * 97] as const;
  for (let i = 0; i < 17; i++) {
    const t = 0.12 + (i / 17) * 0.86;
    const long = 31 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 0.78 + 0.24)), 0.9) * (1.06 - t * 0.34);
    const [x, y] = spine(t);
    for (const s of [-1, 1]) {
      const a = s * (1.32 - t * 0.35) + (p.random() - 0.5) * 0.1;
      const [ux, uy] = [Math.sin(a), -Math.cos(a)];
      const { ctx } = p;
      p.film(green, 0.82, () => {
        ctx.moveTo(x, y);
        const teeth = 7;
        for (let side = -1; side <= 1; side += 2) {
          for (let k = 0; k < teeth; k++) {
            const u = side < 0 ? k / teeth : 1 - k / teeth;
            const w = side * long * 0.15 * (1 - u * 0.86);
            const v = side < 0 ? u + 0.7 / teeth : u - 0.3 / teeth;
            ctx.lineTo(x + ux * long * u - uy * w * 0.55, y + uy * long * u + ux * w * 0.55);
            ctx.lineTo(x + ux * long * v - uy * w, y + uy * long * v + ux * w);
          }
          if (side < 0) ctx.lineTo(x + ux * long, y + uy * long);
        }
        ctx.closePath();
      });
    }
  }
};

const lavender: Plant = (p, { violet, green }) => {
  const spikes: [string, number, number, number][] = [['0 0 -8 -28 -15 -56', -15, -56, -0.22], ['1 0 2 -34 0 -66', 0, -66, 0.02], ['2 0 11 -26 18 -48', 18, -48, 0.3]];
  for (const [path, x, y, lean] of spikes) {
    p.stem(green, 1, path);
    for (let i = 0; i < 8; i++) {
      const t = i / 7;
      const [cx, cy] = [x + Math.sin(lean) * i * 4.4, y - Math.cos(lean) * i * 4.4];
      for (const s of [-1, 1, -0.4, 0.4]) p.petal(violet, cx, cy, lean + s * 0.95, { long: mix(8, 4.4, t), wide: mix(4.4, 2.8, t), veins: 0, dent: Math.abs(s) < 1 ? -1 : 0 });
    }
  }
  for (const [x, y, a] of [[-2, -10, -0.5], [2, -8, 0.6], [-4, -18, -0.7], [5, -14, 0.8]]) p.leaf(green, x, y, a, 21, 1.8, 0);
};

const bluebell: Plant = (p, { blue, green }) => {
  p.stem(green, 1.4, '0 0 -4 -30 -2 -60 10 -84 27 -86');
  p.leaf(green, -1, -2, -0.42, 60, 4, 0);
  p.leaf(green, 1, -2, 0.36, 50, 3.8, 0);
  const bells: [number, number, number][] = [[-3, -52, -1], [0, -64, 1], [3, -72, -1], [9, -82, 1], [17, -87, 1], [26, -86, 1]];
  bells.forEach(([x, y, s], i) => {
    const size = mix(1.08, 0.7, i / 5);
    const [bx, by] = [x + s * 7 * size, y + 4];
    p.stem(green, 0.7, `${x} ${y} ${x + s * 5 * size} ${y - 1} ${bx} ${by}`);
    for (const a of [-0.36, 0.36, 0]) p.petal(blue, bx, by, Math.PI - s * 0.2 + a, { long: 17 * size, wide: 7 * size, dent: -1, veins: 1 });
    for (const a of [-0.62, 0.62]) p.petal(blue, bx - s * 1.5 + Math.sin(a) * 9 * size, by + 13 * size, Math.PI * 0.5 * -Math.sign(a) - a * 0.6 + Math.PI, { long: 5 * size, wide: 3 * size, dent: -1, veins: 0 });
  });
};

const buttercup: Plant = (p, { yellow, green }) => {
  p.stem(green, 1.1, '0 0 2 -26 -3 -46 -6 -72');
  p.stem(green, 0.9, '0 -30 13 -46 22 -66');
  p.stem(green, 0.9, '-2 -44 -18 -54 -28 -56');
  for (const [x, y, a] of [[1, -14, -1.1], [0, -30, 1.1], [-3, -46, -0.5]]) for (const s of [-0.55, 0, 0.55]) p.leaf(green, x, y, a + s, 17, 3.2, 2);
  bloom(p, yellow, -6, -77, 5, { long: 14, wide: 15, dent: 0.1, veins: 5 });
  p.dots(green, 0.8, [[-6, -77, 2.6]]);
  bloom(p, yellow, 23, -71, 5, { long: 12, wide: 13, dent: 0.1, veins: 5 });
  p.dots(green, 0.8, [[23, -71, 2.2]]);
  for (const a of [-0.4, 0.4, 0]) p.petal(yellow, -29, -56, -1 + a, { long: 9, wide: 7 });
};

const oat: Plant = (p, { yellow, moss }) => {
  p.stem(moss, 1, '0 0 -2 -34 4 -66 16 -92');
  p.leaf(moss, -1, -18, -0.36, 46, 2.4, 0);
  p.leaf(moss, 0, -28, 0.7, 32, 2, 0);
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const [x, y] = [mix(1, 16, t * t), mix(-54, -92, t)];
    const s = i % 2 ? 1 : -1;
    const [ex, ey] = [x + s * mix(20, 7, t) + 3, y + mix(2, 1, t)];
    p.stem(moss, 0.55, `${x} ${y} ${x + s * mix(11, 4, t)} ${y - 6} ${ex} ${ey}`);
    for (const a of [-0.24, 0.24]) p.petal(yellow, ex, ey, Math.PI + a, { long: 13, wide: 4.4, dent: -1, veins: 1 });
    p.stem(moss, 0.4, `${ex} ${ey + 8} ${ex + s * 3} ${ey + 20}`);
  }
};

const clover: Plant = (p, { a, green }) => {
  p.stem(green, 1.2, '0 0 -3 -24 2 -48 -2 -68');
  p.stem(green, 1, '-1 -14 12 -30 20 -42');
  p.stem(green, 1, '-2 -24 -14 -34 -24 -36');
  const trefoil = (x: number, y: number, s: number, turn: number) => {
    for (const k of [-1.35, 0, 1.35]) {
      p.petal(green, x, y, turn + k, { long: 15 * s, wide: 14 * s, dent: 0.35, veins: 5 });
      p.petal('#ffffff', x, y, turn + k, { long: 9 * s, wide: 7 * s, veins: 0 });
    }
  };
  trefoil(21, -44, 1.05, 0.4);
  trefoil(-26, -37, 0.95, -0.7);
  trefoil(-1, -58, 0.62, 0);
  for (let ring = 3; ring > 0; ring--) for (let i = 0; i < ring * 6; i++) p.petal(a, -2, -73, ((i + ring * 0.4) / (ring * 6)) * TAU, { long: ring * 5.2, wide: 3.6, dent: -1, veins: 0 });
};

const lace: Plant = (p, { yellow, green, moss }) => {
  p.stem(green, 1.4, '0 0 3 -26 -2 -50');
  for (const [x, y, a] of [[2, -12, -1], [2, -24, 0.95]]) {
    for (let i = 0; i < 6; i++) p.leaf(green, x + Math.sin(a) * i * 4.6, y - Math.cos(a) * i * 4.6, a + (i % 2 ? 0.75 : -0.75), 11 - i, 2, 0);
    p.stem(green, 0.7, `${x} ${y} ${x + Math.sin(a) * 28} ${y - Math.cos(a) * 28}`);
  }
  for (let i = 0; i < 13; i++) {
    const a = -1.3 + (i / 12) * 2.6;
    const long = 30 + 9 * Math.cos(a * 0.9) + (p.random() - 0.5) * 3;
    const [x, y] = [-2 + Math.sin(a) * long, -50 - Math.cos(a) * long * 0.9];
    p.stem(green, 0.55, `-2 -50 ${-2 + Math.sin(a) * long * 0.5} ${-50 - Math.cos(a) * long * 0.58} ${x} ${y}`);
    p.dots(moss, 0.35, [[x, y, 5.6]]);
    p.dots(i % 3 ? yellow : moss, 0.8, Array.from({ length: 11 }, (_, k) => [x + Math.cos((k / 10) * TAU) * (k ? 4.4 : 0), y + Math.sin((k / 10) * TAU) * (k ? 4 : 0), 1.6] as [number, number, number]));
  }
};

const ginkgo: Plant = (p, { yellow, moss }) => {
  p.stem(moss, 1.8, '-2 0 3 -28 -3 -58 3 -90');
  const fans: [number, number, number, number][] = [[1, -20, 1.15, 1], [0, -34, -1.1, 1.05], [-2, -52, 1, 1.1], [-2, -60, -0.9, 0.95], [1, -78, 0.75, 0.9], [2, -88, -0.35, 0.95]];
  for (const [x, y, a, s] of fans) {
    const [ex, ey] = [x + Math.sin(a) * 11, y - Math.cos(a) * 11];
    p.stem(moss, 0.8, `${x} ${y} ${ex} ${ey}`);
    for (const k of [-0.45, 0.45]) p.petal(yellow, ex, ey, a + k, { long: 21 * s, wide: 18 * s, dent: 0.12, veins: 8 });
  }
};

const cornflower: Plant = (p, { blue, violet, green }) => {
  p.stem(green, 1.1, '0 0 -5 -26 1 -50 5 -68');
  p.stem(green, 0.9, '-4 -28 -14 -42 -17 -52');
  for (const [x, y, a, l] of [[-2, -10, -0.6, 30], [-3, -20, 0.6, 32], [0, -42, 0.8, 22], [-1, -36, -0.9, 16]]) p.leaf(green, x, y, a, l, 2.2, 0);
  const head = (x: number, y: number, s: number) => {
    const { ctx } = p;
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU + (p.random() - 0.5) * 0.2;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(a);
      const l = 20 * s * (0.9 + p.random() * 0.2);
      const trumpet = () => {
        ctx.moveTo(-0.6, -3 * s);
        ctx.lineTo(-5.4 * s, -l * 0.86);
        ctx.lineTo(-3 * s, -l * 0.8);
        ctx.lineTo(-2 * s, -l);
        ctx.lineTo(0, -l * 0.82);
        ctx.lineTo(2.4 * s, -l);
        ctx.lineTo(3 * s, -l * 0.8);
        ctx.lineTo(5.6 * s, -l * 0.84);
        ctx.lineTo(0.6, -3 * s);
        ctx.closePath();
      };
      p.film(blue, 0.78, trumpet);
      p.vein(blue, 0.35, 0.5, trumpet);
      ctx.restore();
    }
    for (let i = 0; i < 11; i++) p.petal(violet, x, y, (i / 11) * TAU, { long: 8 * s, wide: 2.4 * s, dent: -1, veins: 0 });
  };
  head(6, -76, 1.12);
  head(-18, -56, 0.62);
};

const honesty: Plant = (p, { violet, moss, yellow }) => {
  p.stem(moss, 1.3, '0 0 3 -30 -3 -62 1 -96');
  const pods: [number, number, number, number][] = [[1, -24, 1, 1], [0, -36, -1, 1.05], [-2, -52, 1, 1.05], [-3, -62, -1, 1], [-1, -78, 1, 0.85], [0, -88, -1, 0.72], [1, -96, 0.3, 0.6]];
  pods.forEach(([x, y, s, k], i) => {
    const [cx, cy] = [x + s * 16 * k, y - 8 * k];
    p.stem(moss, 0.7, `${x} ${y} ${x + s * 4 * k} ${y - 4 * k} ${cx - s * 9 * k} ${cy + 3 * k}`);
    const disc = (r: number) => () => {
      p.ctx.moveTo(cx + 12 * k * r, cy);
      p.ctx.ellipse(cx, cy, 12 * k * r, 14 * k * r, 0.2 * s, 0, TAU);
    };
    p.film(i % 3 === 0 ? violet : yellow, 0.4, disc(1));
    p.film(yellow, 0.2, disc(0.8));
    p.vein(moss, 0.7, 0.85, disc(1));
    p.dots(moss, 0.85, [[cx - 3 * k, cy - 4 * k, 2 * k], [cx + 3 * k, cy, 2 * k], [cx - 2 * k, cy + 5 * k, 2 * k]]);
  });
};

const forgetMeNot: Plant = (p, { blue, yellow, green }) => {
  p.stem(green, 1.2, '0 0 -3 -24 2 -46 -2 -64');
  p.stem(green, 0.9, '0 -34 14 -48 26 -70');
  p.stem(green, 0.9, '-1 -42 -16 -54 -27 -76');
  for (const [x, y, a] of [[-1, -10, -0.9], [-1, -20, 0.9], [1, -38, -1], [6, -40, 1.2]]) p.leaf(green, x, y, a, 23, 4.6);
  const spots: [number, number, number][] = [[-2, -70, 1.1], [10, -78, 0.9], [-12, -80, 1], [2, -86, 0.95], [26, -74, 1], [18, -64, 0.8], [33, -62, 0.7], [-28, -80, 1], [-22, -66, 0.8], [-36, -70, 0.7]];
  for (const [x, y, s] of spots) {
    bloom(p, blue, x, y, 5, { long: 7.6 * s, wide: 7.6 * s, veins: 0 });
    p.dots(yellow, 1, [[x, y, 1.7 * s]]);
  }
};

const PLANTS: Plant[] = [poppy, fern, cosmos, lavender, ginkgo, pansy, lace, bluebell, honesty, cornflower, oat, forgetMeNot, clover, buttercup];

interface Mount {
  plants: [x: number, y: number, scale: number, turn: number][];
  labels: [x: number, y: number, w: number][];
  /** Loose petals and seeds at the foot of the page */
  crumbs: [number, number];
}
/** Pages are 100 x 134 units around the origin. */
const MOUNTS: Mount[] = [
  { plants: [[-2, 52, 1.1, 0]], labels: [[14, 50, 30]], crumbs: [-26, 46] },
  { plants: [[-22, 48, 0.92, -0.08], [24, 40, 0.78, 0.1]], labels: [[-14, 52, 28]], crumbs: [28, 50] },
  { plants: [[6, 54, 1.04, 0.1], [-32, 14, 0.56, -0.16]], labels: [[-42, 48, 30]], crumbs: [-26, 34] },
  {
    plants: [[-30, 2, 0.52, -0.05], [2, 0, 0.54, 0.04], [33, 2, 0.52, 0.06], [-28, 58, 0.5, 0.06], [3, 58, 0.52, -0.05], [33, 58, 0.5, 0.04]],
    labels: [[-42, 5, 22], [-10, 5, 22], [22, 5, 22]],
    crumbs: [0, 200],
  },
  { plants: [[-8, 54, 1.08, -0.12], [33, 56, 0.6, 0.12]], labels: [[-42, -60, 30]], crumbs: [-34, 52] },
];

// scheme-mode: semantic — bg as the table, page tints of it, the palette as faded plant colours
export const pressedFlowerPages: PatternGenerator = {
  name: 'pressed-flower-pages',
  displayName: 'Pressed Flower Pages',
  description:
    'A herbarium of flat pressed poppies, ferns, pansies, lavender, ginkgo and wild grasses taped to old album pages, with see-through overlapping petals, thin bent stems, stains, faded edges, loose petals and empty labels.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plantSize = getParam(options, paramDefs, 'plantSize');
    const fading = getParam(options, paramDefs, 'fading');
    const tape = getParam(options, paramDefs, 'tape');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const colors = [...new Set(withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.25))];
    for (const t of [0.25, 0.5, 0.05]) if (colors.length < 3) colors.push(lerpColor(strongest, bg, t));
    const green = nearestHue(colors, 135);
    const straw = nearestHue(colors, 42);
    const [light, ink] = night ? [strongest, bg] : [bg, strongest];

    const table = lerpColor(bg, colors[Math.floor(whole() * colors.length)], night ? 0.2 : 0.55);
    ctx.fillStyle = table;
    ctx.fillRect(0, 0, width, height);

    // Pages shrink more slowly once they get small, so the plants stay readable.
    const size = PAGE * Math.hypot(Math.min(width, height) / granularity, 230) * 0.94;
    const px = size / 134;
    const [w, h] = [100, 134];
    const step = { x: 0.8, y: 1.04 };
    const visible = pictureTest(options, { unit: size });
    const [slideX, slideY, first, order] = [whole(), whole(), Math.floor(whole() * PLANTS.length), Math.floor(whole() * MOUNTS.length)];

    const drawPage = (x: number, y: number, count: number, random: Rand) => {
      const [turn, kind, tint, printed, ring, mirror, colourRoll] = Array.from({ length: 7 }, random);
      const own = forkRand(random);
      const opposite = kind > 0.8;
      const base = opposite ? lerpColor(strongest, bg, night ? 0.08 : 0.16) : night ? lerpColor(bg, light, 0.07) : lerpColor(bg, straw, 0.08 + tint * 0.1 + fading * 0.12);
      const paper = tint < 0.22 ? lerpColor(base, colors[Math.floor(colourRoll * colors.length)], 0.14) : base;
      const paperIsDark = contrastRatio(paper, '#ffffff') > contrastRatio(paper, '#000000');
      const pencil = paperIsDark ? light : ink;
      ctx.save();
      ctx.translate(x * size, y * size);
      ctx.rotate((turn - 0.5) * 0.14);
      ctx.scale(px, px);
      for (const [shift, alpha] of [[3.4, 0.09], [1.8, 0.13], [0.7, 0.14]]) {
        ctx.fillStyle = withAlpha('#000000', night ? alpha * 2.2 : alpha);
        ctx.fillRect(-w / 2 + shift * 0.6, -h / 2 + shift, w, h);
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(-w / 2, -h / 2, w, h);
      ctx.fillStyle = paper;
      ctx.fill();
      ctx.clip();

      // Age: browned rims, foxing and the ring of a cup
      const age = paperIsDark ? lerpColor(paper, light, 0.55) : lerpColor(straw, ink, 0.45);
      const worn = 0.3 + fading * 0.7;
      for (let i = 0; i < 6; i++) {
        ctx.strokeStyle = withAlpha(age, 0.05 * worn);
        ctx.lineWidth = (6 - i) * 3.4;
        ctx.strokeRect(-w / 2, -h / 2, w, h);
      }
      for (let i = 0; i < 16; i++) {
        const [fx, fy, fr] = [(own() - 0.5) * w, (own() - 0.5) * h, 0.4 + own() * own() * (i < 3 ? 13 : 2.4)];
        ctx.fillStyle = withAlpha(age, (i < 3 ? 0.06 : 0.17) * worn);
        ctx.beginPath();
        traceClosedPath(ctx, blobPoints(own, { x: fx, y: fy, rx: fr, irregularity: 0.1 }));
        ctx.fill();
      }
      if (ring < 0.5) {
        const [rx, ry] = [(ring * 2 - 0.5) * 70, (colourRoll - 0.5) * 100];
        for (const [r, a] of [[13, 0.2], [13.8, 0.12], [12.2, 0.1]]) {
          ctx.strokeStyle = withAlpha(age, a * worn);
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.arc(rx, ry, r, ring * 9, ring * 9 + 5.4);
          ctx.stroke();
        }
      }
      if (printed < 0.36 && px > 1.4) {
        // An old book page: rows of printed words
        ctx.fillStyle = withAlpha(pencil, paperIsDark ? 0.08 : 0.13);
        ctx.beginPath();
        for (let row = 0; row < 25; row++) {
          let at = -41;
          const end = row % 8 === 7 ? 4 : 41;
          while (at < end) {
            const long = Math.min(3 + own() * 9, end - at);
            if (row % 8 !== 0 || at > -36) ctx.rect(at, -56 + row * 4.7, long, 1.3);
            at += long + 1.6;
          }
        }
        ctx.fill();
      } else if (printed < 0.6) {
        ctx.strokeStyle = withAlpha(pencil, 0.13);
        ctx.lineWidth = Math.max(0.35, 0.7 / px);
        ctx.strokeRect(-w / 2 + 5, -h / 2 + 5, w - 10, h - 10);
        ctx.strokeRect(-w / 2 + 6.6, -h / 2 + 6.6, w - 13.2, h - 13.2);
      }

      ctx.restore();

      // ── The plants, which may hang over the edge a little
      const paperTone = contrastRatio(paper, '#000000');
      // Dark plants on a mid-dark page would sink into it
      const shown = colors.filter((color) => contrastRatio(color, paper) >= 1.35 && (!paperIsDark || contrastRatio(color, '#000000') > paperTone));
      while (shown.length < 3) shown.push(lerpColor(pencil, paper, [0.15, 0.45, 0.3][shown.length]));
      const from = Math.floor(own() * shown.length);
      const tones: Tones = {
        a: shown[from],
        b: shown[(from + 1) % shown.length],
        red: nearestHue(shown, 4),
        blue: nearestHue(shown, 215),
        violet: nearestHue(shown, 292),
        yellow: nearestHue(shown, 44),
        green: shown.includes(green) ? green : nearestHue(shown, 135),
        moss: lerpColor(nearestHue(shown, 90), nearestHue(shown, 44), 0.4),
        dark: pencil,
      };
      const press = new Press(ctx, own, px, paper, pencil, fading);
      const mount = MOUNTS[(((count + order) % MOUNTS.length) + MOUNTS.length) % MOUNTS.length];
      const side = mirror < 0.5 ? -1 : 1;
      const strips: { x: number; y: number; turn: number; long: number; color: string }[] = [];
      mount.plants.forEach(([bx, by, scale, lean], i) => {
        const plant = PLANTS[(((count * 5 + first + i * 3) % PLANTS.length) + PLANTS.length) % PLANTS.length];
        const s = Math.min(scale * plantSize, (by + 70) / 100);
        const root = Math.sign(bx) * Math.min(Math.abs(bx), Math.max(3, 51 - 34 * s)) * side;
        const tilt = lean * side + (own() - 0.5) * 0.08;
        press.at(root, by, s, tilt, (p) => plant(p, tones), own() < 0.5);
        const rolls = [own(), own(), own(), own(), own()];
        for (const [k, height] of [14, 42, 27].entries()) {
          if (rolls[k] > tape * 1.15 || (k > 0 && s < 0.7 && tape < 0.6 + rolls[4] * 0.4)) continue;
          strips.push({
            x: root + Math.sin(tilt) * height * s,
            y: by - Math.cos(tilt) * height * s,
            turn: tilt + (rolls[k] - 0.5) * 0.9,
            long: mix(13, 20, rolls[3]) * Math.sqrt(s),
            color: rolls[4] < tape * 0.55 ? lerpColor(light, shown[(i + k) % shown.length], 0.55) : lerpColor(light, straw, 0.2),
          });
        }
      });

      // Petals and seeds that have come loose
      const [cx, cy] = [mount.crumbs[0] * side, mount.crumbs[1]];
      for (let i = 0; i < 6; i++) {
        const [dx, dy, a, pick] = [own() * 26 - 13, own() * 12 - 6, own() * TAU, own()];
        if (pick < 0.6) press.petal(i % 2 ? tones.a : tones.red, cx + dx, cy + dy, a, { long: 8, wide: 6.4, dent: 0.2 });
        else press.dots(tones.dark, 0.6, [[cx + dx, cy + dy, 0.9], [cx + dx + 2.6, cy + dy + 1, 0.7]]);
      }

      for (const { x: tx, y: ty, turn: a, long, color } of strips) {
        const wide = 5.6 * mix(0.55, 1.3, tape);
        ctx.save();
        ctx.translate(tx, ty);
        ctx.rotate(a);
        ctx.fillStyle = withAlpha('#000000', 0.12);
        ctx.fillRect(-long / 2 + 0.4, -wide / 2 + 0.7, long, wide);
        ctx.fillStyle = withAlpha(color, 0.86);
        ctx.beginPath();
        ctx.moveTo(-long / 2, -wide / 2);
        ctx.lineTo(long / 2, -wide / 2);
        for (let i = 1; i < 4; i++) ctx.lineTo(long / 2 - (i % 2) * 0.9, -wide / 2 + (i * wide) / 4);
        ctx.lineTo(long / 2, wide / 2);
        ctx.lineTo(-long / 2, wide / 2);
        for (let i = 3; i > 0; i--) ctx.lineTo(-long / 2 + (i % 2) * 0.9, -wide / 2 + (i * wide) / 4);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = withAlpha('#ffffff', 0.16);
        ctx.fillRect(-long / 2 + 1, -wide / 2 + wide * 0.18, long - 2, wide * 0.16);
        ctx.restore();
      }

      for (const [lx, ly, lw] of mount.labels) {
        const long = lw;
        const tall = long * 0.4;
        const left = side > 0 ? lx : -lx - long;
        ctx.save();
        ctx.translate(left + long / 2, ly + tall / 2);
        ctx.rotate((own() - 0.5) * 0.08);
        ctx.fillStyle = withAlpha('#000000', 0.14);
        ctx.fillRect(-long / 2 + 0.6, -tall / 2 + 0.9, long, tall);
        ctx.fillStyle = opposite || night ? lerpColor(light, straw, 0.12) : lerpColor(light, '#ffffff', 0.55);
        ctx.fillRect(-long / 2, -tall / 2, long, tall);
        ctx.strokeStyle = nearestHue(colors, 8);
        ctx.lineWidth = Math.max(0.5, 0.8 / px);
        ctx.strokeRect(-long / 2 + 1.4, -tall / 2 + 1.4, long - 2.8, tall - 2.8);
        ctx.strokeStyle = withAlpha(ink === light ? strongest : ink, 0.4);
        ctx.lineWidth = Math.max(0.3, 0.6 / px);
        ctx.beginPath();
        for (const t of [0.46, 0.72]) {
          ctx.moveTo(-long * 0.4, -tall / 2 + tall * t);
          ctx.lineTo(long * 0.4, -tall / 2 + tall * t);
        }
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    const cols = Math.ceil(width / size / step.x / 2) + 2;
    const rows = Math.ceil(height / size / step.y / 2) + 2;
    for (let col = -cols; col <= cols; col++) {
      for (let row = -rows; row <= rows; row++) {
        const random = placeOf(col, row);
        const x = (col + slideX + (random() - 0.5) * 0.1) * step.x;
        const y = (row + slideY + (Math.abs(col) % 2) * 0.46 + (random() - 0.5) * 0.08) * step.y;
        if (visible(x, y, 0.66)) drawPage(x, y, col * 2 + row, random);
      }
    }
    ctx.restore();
  },
};
