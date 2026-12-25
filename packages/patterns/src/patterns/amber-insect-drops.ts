import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dropSize', label: 'Drop Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'clarity', label: 'Clarity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'finds', label: 'Finds (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const spoke = (angle: number, r: number): [number, number] => [Math.cos(angle) * r, Math.sin(angle) * r];

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[clamp(i, 0, n - 1)]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws shapes in local units and knows how large a pixel is there, so no line gets thinner than that. */
class Pen {
  readonly ctx: Ctx;
  readonly fine: number;
  readonly edge: string;
  readonly rim: number;
  constructor(ctx: Ctx, fine: number, edge: string, rim: number) {
    this.ctx = ctx;
    this.fine = fine;
    this.edge = edge;
    this.rim = Math.max(rim, fine * 0.7);
  }
  fill(points: readonly Pt[], color: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.fill();
  }
  line(points: readonly Pt[], color: string, wide: number, closed = false) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    trace(this.ctx, points, closed);
    this.ctx.stroke();
  }
  /** A filled shape with an outline around it. */
  form(points: readonly Pt[], color: string, edge = this.edge) {
    this.line(points, edge, this.rim * 2, true);
    this.fill(points, color);
  }
  tube(points: readonly Pt[], color: string, wide: number, edge = this.edge) {
    this.line(points, edge, wide + this.rim * 2);
    this.line(points, color, wide);
  }
  oval(x: number, y: number, rx: number, ry: number, turn: number, color: string, edge?: string) {
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, Math.max(rx, this.fine * 0.5), Math.max(ry, this.fine * 0.5), turn, 0, TAU);
    if (edge) {
      this.ctx.strokeStyle = edge;
      this.ctx.lineWidth = this.rim * 2;
      this.ctx.stroke();
    }
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  disc(x: number, y: number, r: number, color: string, edge?: string) {
    this.oval(x, y, r, r, 0, color, edge);
  }
  ring(x: number, y: number, r: number, color: string, wide: number, from = 0, to = TAU) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    this.ctx.arc(x, y, r, from, to);
    this.ctx.stroke();
  }
  /** Draw in a moved, scaled and turned frame. */
  in(x: number, y: number, sx: number, sy: number, turn: number, draw: (pen: Pen) => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    if (turn) this.ctx.rotate(turn);
    this.ctx.scale(sx, sy);
    draw(new Pen(this.ctx, this.fine / Math.abs(sy), this.edge, this.rim / Math.abs(sy)));
    this.ctx.restore();
  }
  clip(points: readonly Pt[], draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
}

interface Tones {
  night: boolean;
  pale: string;
  ink: string;
  /** Colours with a hue of their own, or tints when the palette has a single one. */
  strong: string[];
  /** The palette colour nearest to a hue. `tint` is used instead when there is only one colour. */
  hue: (degrees: number, tint: number, without?: readonly string[]) => string;
}

function readTones(bg: string, fgColors: readonly string[]): Tones {
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
  let [pale, ink] = [tones[0], tones[tones.length - 1]];
  if (contrastRatio(pale, ink) < 4) {
    if (night) pale = lerpColor(pale, '#ffffff', 0.8);
    else ink = lerpColor(ink, '#000000', 0.8);
  }
  const middle = [...new Set(fgColors)].filter((color) => contrastRatio(color, pale) >= 1.2 && contrastRatio(color, ink) >= 1.2);
  const single = middle.length < 2;
  const base = lerpColor(middle[0] ?? ink, ink, 0.3);
  return {
    night,
    pale,
    ink,
    strong: single ? [0, 0.42, 0.66, 0.2, 0.54].map((t) => lerpColor(base, pale, t)) : middle,
    hue: (degrees, tint, without = []) => {
      if (single) return lerpColor(base, pale, tint);
      return nearestHue(without.reduce<string[]>((list, color) => withoutColor(list, color), middle), degrees);
    },
  };
}

/** The colours inside one piece of amber. Everything in it takes on some of the resin. */
interface Tone {
  dark: string;
  mid: string;
  light: string;
  leafy: string;
  sheen: string;
  bloom: string;
}

/** A body along a path: `wide` gives its thickness at every point. */
function taper(path: readonly Pt[], wide: readonly number[]): Pt[] {
  const side = (k: number) => path.map(([x, y], i): Pt => {
    const [a, b] = [path[Math.max(0, i - 1)], path[Math.min(path.length - 1, i + 1)]];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [x - (k * wide[i] * (b[1] - a[1])) / d / 2, y + (k * wide[i] * (b[0] - a[0])) / d / 2];
  });
  return [...side(1), ...side(-1).reverse()];
}
const both = (draw: (k: number) => void) => [-1, 1].forEach(draw);

// ── Finds: about one unit in radius ──

type Find = (p: Pen, c: Tone) => void;

function leafShape(p: Pen, x: number, y: number, a: number, long: number, wide: number, color: string, vein: string) {
  p.in(x, y, 1, 1, a, (q) => {
    q.fill([[0, 0, 1], [long * 0.32, -wide / 2], [long * 0.7, -wide * 0.36], [long, 0, 1], [long * 0.7, wide * 0.36], [long * 0.32, wide / 2]], color);
    q.line([[0, 0], [long * 0.94, 0]], vein, 0.03);
    if (q.fine > 0.05) return;
    for (const t of [0.2, 0.4, 0.6]) both((k) => q.line([[t * long, 0], [(t + 0.16) * long, k * wide * 0.3]], vein, 0.018));
  });
}

const ant: Find = (p, c) => {
  leafShape(p, 0.34, -0.16, -1.05, 0.95, 0.56, c.leafy, c.dark);
  for (const [x, dx] of [[-0.06, -0.3], [0.04, 0.02], [0.13, 0.3]]) both((k) => p.line([[x, 0.02], [x + dx * 0.5, k * 0.26], [x + dx, k * 0.34 + 0.02], [x + dx * 1.25, k * 0.56 + 0.04]], c.dark, 0.05));
  p.oval(-0.44, 0.06, 0.3, 0.21, 0.1, c.dark);
  for (const x of [-0.56, -0.42]) p.line([[x, -0.1], [x - 0.04, 0.06], [x, 0.23]], c.mid, 0.035);
  p.oval(-0.12, 0.03, 0.07, 0.06, 0, c.dark);
  p.oval(0.06, 0, 0.16, 0.1, 0, c.dark);
  p.oval(0.34, -0.04, 0.16, 0.14, 0, c.dark);
  both((k) => p.line([[0.42, -0.06], [0.58, -0.04 + k * 0.16], [0.76, 0.02 + k * 0.14]], c.dark, 0.034));
  p.oval(-0.5, -0.03, 0.12, 0.05, -0.2, c.light);
  p.disc(0.39, -0.08, 0.035, c.light);
};
const fern: Find = (p, c) => {
  const stem: Pt[] = [[-0.95, 0.34], [-0.45, 0.16], [0.1, 0.04], [0.52, -0.12], [0.78, -0.4], [0.62, -0.6], [0.46, -0.46], [0.56, -0.36]];
  for (let i = 0; i < 11; i++) {
    const t = i / 10;
    const [x, y] = [mix(-0.78, 0.66, t), 0.29 - 0.46 * t * t - 0.06 * t];
    const long = 0.5 * (1 - t * 0.72);
    both((k) => leafShape(p, x, y, k * 1.12 - 0.3 - t * 0.3, long, long * 0.34, i % 2 ? c.leafy : lerpColor(c.leafy, c.dark, 0.25), c.dark));
  }
  p.line(stem, c.dark, 0.05);
};
const feather: Find = (p, c) => {
  const vane: Pt[] = [[-0.5, 0.22, 1], [-0.24, -0.16], [0.3, -0.36], [0.94, -0.42, 1], [0.7, -0.02], [0.2, 0.24], [-0.26, 0.36]];
  p.fill(vane, c.mid);
  p.clip(vane, () => {
    for (let i = 0; i < 5; i++) p.line([[-0.3 + i * 0.28, 0.5], [-0.1 + i * 0.28, 0], [0.24 + i * 0.28, -0.5]], i % 2 ? c.sheen : c.light, 0.1);
    if (p.fine < 0.05) for (let i = 0; i < 13; i++) {
      const [x, y] = [-0.44 + i * 0.105, 0.2 - i * 0.047];
      p.line([[x, y], [x + 0.24, y - 0.3]], c.dark, 0.014);
      p.line([[x, y], [x + 0.26, y + 0.2]], c.dark, 0.014);
    }
  });
  p.fill([[0.16, 0.27, 1], [0.24, 0.02, 1], [0.32, 0.2, 1]], c.light);
  for (const [x, y] of [[-0.62, 0.02], [-0.56, 0.46], [-0.74, 0.1], [-0.7, 0.44]]) p.line([[-0.5, 0.24], [(x - 0.5) / 2, (y + 0.2) / 2 + 0.04], [x, y]], c.light, 0.02);
  p.line([[-0.95, 0.4], [-0.5, 0.23], [0.2, -0.1], [0.9, -0.4]], c.dark, 0.04);
};
const lizard: Find = (p, c) => {
  const path: Pt[] = [[0.82, -0.26], [0.62, -0.2], [0.44, -0.08], [0.14, 0.06], [-0.18, 0.02], [-0.42, -0.14], [-0.66, -0.22], [-0.86, -0.04], [-0.78, 0.22], [-0.54, 0.26], [-0.5, 0.12]];
  for (const [x, y, dx, dy, tx, ty] of [[0.36, -0.06, 0.1, -0.3, 0.32, -0.46], [0.34, 0.06, 0.18, 0.22, 0.4, 0.34], [-0.14, -0.04, -0.06, -0.3, 0.14, -0.46], [-0.12, 0.12, -0.1, 0.26, 0.1, 0.46]]) {
    p.line([[x, y], [x + dx, y + dy], [x + tx, y + ty]], c.dark, 0.085);
    for (const a of [-0.8, -0.2, 0.4, 1]) p.line([[x + tx, y + ty], [x + tx + Math.cos(a + (dy < 0 ? -0.7 : 0.4)) * 0.11, y + ty + Math.sin(a + (dy < 0 ? -0.7 : 0.4)) * 0.11]], c.dark, 0.032);
  }
  const body = taper(path, [0.08, 0.24, 0.17, 0.27, 0.27, 0.17, 0.11, 0.08, 0.06, 0.04, 0.02]);
  p.fill(body, c.dark);
  p.clip(body, () => p.line(path.slice(1, 8), c.leafy, 0.1));
  if (p.fine < 0.05) for (let i = 0; i < 6; i++) p.disc(mix(0.42, -0.4, i / 5), [-0.06, 0.02, 0.05, 0.05, 0, -0.12][i], 0.026, c.dark);
  p.disc(0.7, -0.28, 0.042, c.light);
  p.disc(0.71, -0.28, 0.022, c.dark);
};
const spider: Find = (p, c) => {
  p.line([[-0.3, 0], [-0.8, -0.12], [-1.2, -0.5]], c.light, 0.016);
  for (const [i, a] of [[0, 0.35], [1, 0.95], [2, 1.75], [3, 2.4]]) both((k) => {
    const [x, y] = spoke(k * a, 0.5);
    const [u, v] = spoke(k * (a + (i < 2 ? -0.16 : 0.16)), 0.88);
    p.line([[0.16, 0], [0.16 + x * 0.8, y * 1.05], [0.12 + u, v * 0.9]], c.dark, 0.05);
  });
  p.oval(-0.28, 0, 0.34, 0.27, 0, c.dark);
  p.fill([[-0.56, 0, 1], [-0.42, -0.1], [-0.3, 0], [-0.16, -0.1], [-0.04, 0, 1], [-0.16, 0.1], [-0.3, 0], [-0.42, 0.1]], c.light);
  p.oval(0.2, 0, 0.2, 0.16, 0, c.dark);
  both((k) => {
    p.disc(0.33, k * 0.055, 0.032, c.light);
    p.line([[0.36, k * 0.06], [0.5, k * 0.1], [0.56, k * 0.03]], c.dark, 0.04);
  });
};
const gnat: Find = (p, c) => {
  both((k) => {
    p.fill([[0.08, k * 0.04, 1], [-0.18, k * 0.4], [-0.62, k * 0.62], [-0.66, k * 0.42], [-0.3, k * 0.12]], withAlpha(c.light, 0.8));
    p.line([[0.06, k * 0.06], [-0.24, k * 0.34], [-0.62, k * 0.54]], c.mid, 0.022);
    for (const [x, tx] of [[0.18, 0.62], [0.08, 0.06], [0, -0.5]]) p.line([[x, k * 0.05], [mix(x, tx, 0.5), k * 0.46], [tx, k * 0.6], [tx + 0.08, k * 0.86]], c.dark, 0.028);
    p.line([[0.34, k * 0.04], [0.56, k * 0.16], [0.72, k * 0.14]], c.dark, 0.026);
    if (p.fine < 0.05) for (const t of [0.44, 0.54, 0.64]) p.line([[t, k * 0.1], [t + 0.04, k * 0.28]], c.dark, 0.014);
  });
  p.fill(taper([[0.12, 0], [-0.2, 0.02], [-0.5, 0.06], [-0.8, 0.04]], [0.17, 0.13, 0.12, 0.04]), c.dark);
  for (const x of [-0.18, -0.36, -0.54]) p.line([[x, -0.06], [x - 0.02, 0.1]], c.light, 0.03);
  p.oval(0.12, 0, 0.17, 0.13, 0, c.dark);
  p.disc(0.32, 0, 0.09, c.dark);
  p.disc(0.35, -0.03, 0.035, c.light);
};
const beetle: Find = (p, c) => {
  for (const [x, tx] of [[0.24, 0.6], [0, -0.04], [-0.22, -0.62]]) both((k) => p.line([[x, k * 0.24], [mix(x, tx, 0.5), k * 0.58], [tx, k * 0.62], [tx + (tx > 0 ? 0.14 : -0.12), k * 0.76]], c.dark, 0.07));
  both((k) => p.line([[0.64, k * 0.08], [0.8, k * 0.3], [0.98, k * 0.36]], c.dark, 0.045));
  const shell: Pt[] = [[0.24, -0.32], [-0.2, -0.42], [-0.6, -0.27], [-0.78, 0], [-0.6, 0.27], [-0.2, 0.42], [0.24, 0.32]];
  p.fill(shell, c.sheen);
  p.line(shell, c.dark, 0.05, true);
  p.line([[0.24, 0], [-0.76, 0]], c.dark, 0.04);
  both((k) => {
    for (const v of [0.12, 0.24]) p.line([[0.16, k * v], [-0.2, k * v * 1.2], [-0.56, k * v * 0.7]], c.dark, 0.02);
  });
  p.oval(-0.1, -0.24, 0.24, 0.05, 0.1, c.light);
  p.fill([[0.26, -0.3], [0.48, -0.24], [0.54, 0], [0.48, 0.24], [0.26, 0.3]], lerpColor(c.sheen, c.dark, 0.5));
  p.disc(0.6, 0, 0.13, c.dark);
};
const blossom: Find = (p, c) => {
  p.line([[-0.98, 0.5], [-0.5, 0.36], [-0.04, 0.02]], c.leafy, 0.06);
  leafShape(p, -0.52, 0.36, 1.5, 0.44, 0.24, c.leafy, c.dark);
  for (let i = 0; i < 5; i++) p.in(0.14, -0.06, 1, 1, (i / 5) * TAU + 0.3, (q) => {
    q.fill([[0.06, 0, 1], [0.32, -0.24], [0.62, -0.2], [0.68, 0], [0.62, 0.2], [0.32, 0.24]], c.bloom);
    q.line([[0.06, 0, 1], [0.32, -0.24], [0.62, -0.2], [0.68, 0], [0.62, 0.2], [0.32, 0.24]], c.dark, 0.022, true);
    q.line([[0.16, 0], [0.5, 0]], c.mid, 0.03);
  });
  for (let i = 0; i < 7; i++) {
    const [x, y] = spoke((i / 7) * TAU, 0.24);
    p.line([[0.14, -0.06], [0.14 + x, -0.06 + y]], c.dark, 0.022);
    p.disc(0.14 + x, -0.06 + y, 0.036, c.light);
  }
};
const bee: Find = (p, c) => {
  both((k) => {
    p.fill([[0.14, k * 0.1, 1], [0.12, k * 0.62], [-0.14, k * 0.96], [-0.36, k * 0.86], [-0.2, k * 0.36]], withAlpha(c.light, 0.85));
    p.fill([[0, k * 0.12, 1], [-0.24, k * 0.44], [-0.56, k * 0.62], [-0.6, k * 0.42], [-0.28, k * 0.18]], withAlpha(c.light, 0.65));
    p.line([[0.14, k * 0.12], [-0.02, k * 0.52], [-0.24, k * 0.86]], c.mid, 0.024);
    p.line([[0.12, k * 0.12], [0.1, k * 0.4], [-0.08, k * 0.62]], c.mid, 0.018);
    p.line([[0.5, k * 0.06], [0.64, k * 0.18], [0.8, k * 0.16]], c.dark, 0.036);
    p.line([[0.2, k * 0.18], [0.42, k * 0.36], [0.56, k * 0.34]], c.dark, 0.045);
  });
  const belly: Pt[] = [[0.02, -0.17], [-0.32, -0.25], [-0.66, -0.13], [-0.84, 0, 1], [-0.66, 0.13], [-0.32, 0.25], [0.02, 0.17]];
  p.fill(belly, c.light);
  p.clip(belly, () => {
    for (const x of [-0.08, -0.3, -0.52, -0.74]) p.line([[x, -0.3], [x - 0.05, 0], [x, 0.3]], c.dark, 0.11);
  });
  p.line(belly, c.dark, 0.03, true);
  p.disc(0.18, 0, 0.22, c.mid);
  for (let i = 0; i < 12; i++) p.line([[0.18 + spoke((i / 12) * TAU, 0.14)[0], spoke((i / 12) * TAU, 0.14)[1]], [0.18 + spoke((i / 12) * TAU, 0.25)[0], spoke((i / 12) * TAU, 0.25)[1]]], c.dark, 0.026);
  p.oval(0.46, 0, 0.12, 0.15, 0, c.dark);
  both((k) => p.oval(0.5, k * 0.1, 0.045, 0.06, 0, c.light));
};
const snail: Find = (p, c) => {
  p.fill([[-0.9, 0.42, 1], [-0.5, 0.2], [0.2, 0.18], [0.5, -0.06], [0.76, -0.12], [0.86, 0.08], [0.66, 0.36], [0.3, 0.46], [-0.4, 0.48]], c.mid);
  p.line([[-0.86, 0.43], [-0.4, 0.47], [0.3, 0.45], [0.66, 0.35]], c.dark, 0.04);
  for (const [x, y] of [[0.8, -0.44], [0.98, -0.32]]) {
    p.line([[0.74, -0.06], [x - 0.02, y + 0.1], [x, y]], c.dark, 0.045);
    p.disc(x, y, 0.045, c.dark);
  }
  p.disc(-0.12, -0.12, 0.46, c.sheen);
  p.ring(-0.12, -0.12, 0.46, c.dark, 0.045);
  p.line(Array.from({ length: 15 }, (_, i): Pt => {
    const [x, y] = spoke(1.2 + i * 0.86, 0.45 * (1 - i / 15.5));
    return [-0.12 + x, -0.12 + y];
  }), c.dark, 0.05);
  p.oval(-0.3, -0.36, 0.13, 0.06, -0.7, c.light);
};
const dragonfly: Find = (p, c) => {
  both((k) => {
    for (const [x, a, long] of [[0.3, 1.34, 0.92], [0.16, 1.84, 0.86]]) p.in(x, k * 0.05, 1, 1, k * a, (q) => {
      const wing: Pt[] = [[0, 0, 1], [long * 0.5, -0.11], [long * 0.92, -0.1], [long, 0.02], [long * 0.8, 0.13], [long * 0.3, 0.09]];
      q.fill(wing, withAlpha(c.light, 0.78));
      q.line(wing, c.dark, 0.02, true);
      q.line([[0, 0], [long * 0.94, 0]], c.mid, 0.018);
      if (q.fine < 0.05) for (const t of [0.3, 0.45, 0.6, 0.75]) q.line([[long * t, -0.1], [long * t + 0.03, 0.11]], c.mid, 0.012);
      q.oval(long * 0.88, -0.07, 0.05, 0.022, 0, c.dark);
    });
  });
  p.fill(taper([[0.1, 0], [-0.3, 0.02], [-0.7, 0.05], [-1.0, 0.02]], [0.12, 0.1, 0.11, 0.07]), c.sheen);
  for (let i = 0; i < 6; i++) p.line([[-0.06 - i * 0.16, -0.05], [-0.06 - i * 0.16, 0.09]], c.dark, 0.03);
  p.oval(0.24, 0, 0.19, 0.13, 0, c.dark);
  p.oval(0.22, -0.03, 0.1, 0.04, 0, c.sheen);
  both((k) => p.disc(0.47, k * 0.09, 0.1, c.dark));
  both((k) => p.disc(0.49, k * 0.1, 0.045, c.light));
};
const seeds: Find = (p, c) => {
  for (const [x, y, a, s] of [[-0.3, 0.2, -0.5, 1], [0.36, 0.34, -1, 0.85], [0.1, -0.2, 0.1, 0.9]]) p.in(x, y, s, s, a, (q) => {
    q.line([[0, 0], [0.5, 0]], c.dark, 0.028);
    q.fill(taper([[-0.3, 0], [-0.16, 0], [0, 0]], [0.02, 0.12, 0.04]), c.dark);
    for (let i = -5; i <= 5; i++) {
      const [dx, dy] = spoke(i * 0.23, 0.36);
      q.line([[0.5, 0], [0.5 + dx, dy]], c.light, 0.022);
      q.disc(0.5 + dx, dy, 0.022, c.light);
    }
  });
};
const mushrooms: Find = (p, c) => {
  for (const [x, y, s, a] of [[0.3, 0.12, 0.7, 0.3], [-0.24, 0, 1, -0.12]]) p.in(x, y, s, s, a, (q) => {
    q.fill([[-0.1, -0.1, 1], [0.1, -0.1, 1], [0.12, 0.4], [0.2, 0.66], [-0.16, 0.66], [-0.1, 0.4]], c.light);
    q.line([[0.05, -0.05], [0.06, 0.58]], c.mid, 0.05);
    const cap: Pt[] = [[-0.5, -0.06, 1], [-0.42, -0.4], [0, -0.66], [0.42, -0.4], [0.5, -0.06, 1], [0, 0.04]];
    q.fill(cap, c.bloom);
    q.line(cap, c.dark, 0.035, true);
    for (const u of [-0.3, -0.15, 0, 0.15, 0.3]) q.line([[u * 1.3, -0.04], [u * 0.5, -0.2]], c.dark, 0.02);
    for (const [u, v, w] of [[-0.2, -0.36, 0.07], [0.08, -0.48, 0.08], [0.26, -0.28, 0.055]]) q.oval(u, v, w, w * 0.7, 0, c.light);
  });
};
const cricket: Find = (p, c) => {
  p.line([[-0.1, 0.08], [-0.44, -0.5], [-0.66, 0.44], [-0.84, 0.46]], c.dark, 0.05);
  p.fill(taper([[-0.06, 0.1], [-0.26, -0.2], [-0.44, -0.5]], [0.2, 0.17, 0.05]), c.mid);
  p.fill(taper([[0.52, -0.02], [0.2, 0], [-0.3, 0.08], [-0.86, 0.14]], [0.26, 0.3, 0.24, 0.04]), c.leafy);
  p.line([[0.34, -0.1], [-0.2, -0.02], [-0.82, 0.12]], c.dark, 0.035);
  for (const x of [0.4, 0.22]) p.line([[x, 0.1], [x + 0.1, 0.3], [x + 0.02, 0.5], [x + 0.12, 0.52]], c.dark, 0.045);
  p.oval(0.56, 0, 0.16, 0.18, 0, c.dark);
  p.disc(0.62, -0.05, 0.05, c.light);
  p.line([[0.62, -0.14], [0.5, -0.5], [0.0, -0.76], [-0.5, -0.8]], c.dark, 0.024);
  p.line([[0.66, -0.12], [0.74, -0.44], [0.6, -0.78]], c.dark, 0.024);
};
const skeleton: Find = (p, c) => {
  const leaf: Pt[] = [[-0.8, 0.1, 1], [-0.4, -0.38], [0.2, -0.46], [0.92, -0.14, 1], [0.4, 0.36], [-0.3, 0.42]];
  p.fill(leaf, withAlpha(c.leafy, 0.75));
  p.clip(leaf, () => {
    if (p.fine < 0.06) for (let i = -9; i < 10; i++) {
      p.line([[i * 0.12 - 0.3, -0.6], [i * 0.12 + 0.3, 0.6]], withAlpha(c.dark, 0.5), 0.012);
      p.line([[i * 0.12 + 0.3, -0.6], [i * 0.12 - 0.3, 0.6]], withAlpha(c.dark, 0.5), 0.012);
    }
    for (let i = 0; i < 6; i++) both((k) => p.line([[-0.6 + i * 0.24, 0.06 - i * 0.034], [-0.36 + i * 0.24, k * 0.5]], c.dark, 0.03));
  });
  p.line(leaf, c.dark, 0.03, true);
  p.line([[-1.0, 0.16], [-0.4, 0.06], [0.9, -0.14]], c.dark, 0.05);
};

const FINDS: Find[] = [ant, fern, dragonfly, lizard, blossom, beetle, feather, spider, bee, snail, seeds, gnat, mushrooms, cricket, skeleton];
/** Small drops hold small, plain things. */
const SMALL = [11, 5, 4, 0, 14, 7, 8];

/** Outlines of polished pieces: a tear, pebbles, a bean and a rounded triangle. */
const SHAPES: Pt[][] = [
  [[1.08, 0], [0.74, 0.32], [0.3, 0.64], [-0.26, 0.76], [-0.76, 0.56], [-0.98, 0], [-0.76, -0.56], [-0.26, -0.76], [0.3, -0.64], [0.74, -0.32]],
  [[1, 0.04], [0.82, 0.5], [0.34, 0.76], [-0.3, 0.8], [-0.82, 0.52], [-1, -0.04], [-0.8, -0.56], [-0.28, -0.8], [0.36, -0.76], [0.86, -0.46]],
  [[1, 0.14], [0.74, 0.64], [0.2, 0.72], [-0.3, 0.66], [-0.82, 0.62], [-1.02, 0.1], [-0.82, -0.5], [-0.24, -0.78], [0.4, -0.76], [0.88, -0.42]],
  [[0.94, 0.4], [0.5, 0.74], [-0.2, 0.74], [-0.84, 0.6], [-0.98, 0.18], [-0.68, -0.36], [-0.22, -0.8], [0.24, -0.82], [0.66, -0.4], [0.96, 0.02]],
];

const turned = (points: readonly Pt[], a: number): Pt[] => points.map(([x, y, s]): Pt => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), s]);

// scheme-mode: semantic — cloth from the darkest colour, amber from the warm ones, finds tinted by the resin around them
export const amberInsectDrops: PatternGenerator = {
  name: 'amber-insect-drops',
  displayName: 'Amber Insect Drops',
  description:
    'Polished drops of glowing amber on dark cloth, each with something caught inside: an ant with its leaf, a fern tip, a dragonfly, a tiny lizard, a feather, bubbles and flow lines. With a magnifying lens and tweezers. Fossil, museum, honey, prehistoric treasure.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dropSize = getParam(options, paramDefs, 'dropSize');
    const clarity = getParam(options, paramDefs, 'clarity');
    const finds = getParam(options, paramDefs, 'finds');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const layoutRand = forkRand(rand);
    const unit = Math.min(width, height) / granularity;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [findRoll, toneRoll] = rolls(place(0), 2);

    // ── Colours ──
    const { night, pale, ink, strong, hue } = readTones(bg, fgColors);
    const white = lerpColor(pale, '#ffffff', 0.5);
    const cool = hue(250, 0.1);
    const cloth = night ? lerpColor(bg, cool, 0.1) : lerpColor(ink, cool, 0.22);
    const honey = hue(43, 0.55);
    const red = hue(12, 0.25, [honey]);
    const rare = [0, 0.5].map((t) => strong[Math.floor(((toneRoll + t) % 1) * strong.length)]);
    const resins = [honey, honey, lerpColor(honey, red, 0.36), lerpColor(honey, white, 0.24), honey, lerpColor(honey, red, 0.62), lerpColor(lerpColor(honey, red, 0.3), ink, 0.24), honey, ...rare].map((color) => {
      let resin = color;
      for (let i = 0; i < 6 && contrastRatio(resin, cloth) < 2.6; i++) resin = lerpColor(resin, white, 0.16);
      return resin;
    });
    const green = hue(120, 0.3, [honey]);
    const sheen = hue(200, 0.15, [honey]);
    const bloom = hue(345, 0.6, [honey]);

    ctx.save();
    ctx.fillStyle = cloth;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, 1 / unit, lerpColor(ink, cloth, 0.1), 0.0013);

    // ── Cloth: a weave and a few soft folds ──
    const thread = lerpColor(cloth, white, 0.07);
    const weave = 0.017;
    if (weave > pen.fine * 5) {
      const span = halfX + halfY;
      for (let i = Math.floor(-span / weave); i * weave < span; i++) pen.line([[i * weave - halfY, halfY], [i * weave + halfY, -halfY]], thread, 0.0026);
    }
    for (let row = Math.floor(-halfY / 0.42) - 1; row * 0.42 < halfY + 0.42; row++) {
      for (let col = Math.floor(-halfX / 0.8) - 1; col * 0.8 < halfX + 0.8; col++) {
        const r = rolls(place(1, col, row), 6);
        const fold = [0, 1, 2, 3].map((i): Pt => [(col + r[0]) * 0.8 + i * 0.24, (row + r[1]) * 0.42 + (r[2 + i] - 0.5) * 0.24]);
        for (const size of [0.15, 0.1, 0.05]) {
          pen.line(fold.map(([x, y]): Pt => [x, y + 0.06]), withAlpha(ink, 0.1), size);
          pen.line(fold, withAlpha(white, 0.022), size);
        }
      }
    }

    const toneOf = (resin: string): Tone => {
      const dark = lerpColor(ink, resin, 0.14);
      return {
        dark,
        mid: lerpColor(resin, dark, 0.52),
        light: lerpColor(resin, white, 0.72),
        leafy: lerpColor(lerpColor(green, resin, 0.24), dark, 0.3),
        sheen: lerpColor(sheen, resin, 0.2),
        bloom: lerpColor(lerpColor(bloom, white, 0.3), resin, 0.2),
      };
    };

    /** One polished piece, a unit in radius. */
    const drawDrop = (p: Pen, r: readonly number[], resin: string, find: number, rich: boolean) => {
      const c = p.ctx;
      const lean = r[0] * TAU;
      const outline = turned(SHAPES[Math.floor(r[1] * SHAPES.length)].map(([x, y], i): Pt => [x * (0.96 + 0.08 * r[(i + 2) % r.length]), y * (0.94 + 0.12 * r[(i + 5) % r.length])]), lean);
      const deep = lerpColor(lerpColor(resin, ink, 0.5), hue(12, 0.2), 0.2);
      const bright = lerpColor(resin, white, 0.42);
      const moved = (dx: number, dy: number, k: number) => outline.map(([x, y]): Pt => [x * k + dx, y * k + dy]);
      // The shadow lets warm light through its middle
      const shadow = moved(0.2, 0.25, 1.0);
      p.fill(shadow, withAlpha(ink, 0.5));
      p.clip(shadow, () => {
        const core = c.createRadialGradient(0.56, 0.62, 0.05, 0.56, 0.62, 0.72);
        core.addColorStop(0, withAlpha(bright, 0.9));
        core.addColorStop(0.4, withAlpha(resin, 0.55));
        core.addColorStop(1, withAlpha(resin, 0));
        c.fillStyle = core;
        c.fillRect(-0.4, -0.4, 1.9, 1.9);
      });
      p.line(outline, p.edge, p.rim * 2, true);
      p.clip(outline, () => {
        const body = c.createLinearGradient(-0.72, -0.72, 0.72, 0.72);
        body.addColorStop(0, deep);
        body.addColorStop(0.34, lerpColor(resin, deep, 0.42));
        body.addColorStop(0.62, resin);
        body.addColorStop(0.9, bright);
        body.addColorStop(1, lerpColor(resin, bright, 0.4));
        c.fillStyle = body;
        c.fillRect(-1.3, -1.3, 2.6, 2.6);
        const patch = c.createRadialGradient(0.42, 0.46, 0.04, 0.42, 0.46, 0.66);
        patch.addColorStop(0, withAlpha(lerpColor(bright, '#ffffff', 0.55), 0.95));
        patch.addColorStop(0.45, withAlpha(bright, 0.6));
        patch.addColorStop(1, withAlpha(bright, 0));
        c.fillStyle = patch;
        c.fillRect(-1.3, -1.3, 2.6, 2.6);
        // Flow lines swing around whatever is caught in the middle
        p.in(0, 0, 1, 1, lean, (q) => {
          if (rich) for (let i = -4; i <= 4; i++) {
            if (i === 0) continue;
            const y0 = i * 0.17;
            const swell = Math.sign(i) * 0.34 * (1 - Math.abs(i) / 6);
            const line = [-1.1, -0.7, -0.35, 0, 0.35, 0.7, 1.1].map((x, k): Pt => [x, y0 * 0.72 + swell * Math.exp(-x * x * 2.4) + (r[(k + i + 9) % r.length] - 0.5) * 0.07]);
            q.line(line, i % 2 ? withAlpha(bright, 0.42) : withAlpha(deep, 0.3), i % 2 ? 0.035 : 0.05);
          }
          // Clouds in stones that never cleared
          const milk = clamp(1.2 - clarity - 0.3 * r[10]);
          if (milk > 0.02) for (let i = 0; i < 9; i++) q.oval((r[i + 3] - 0.5) * 1.6, (r[i + 9] - 0.5) * 1.2, 0.56, 0.2, (r[i] - 0.5) * 1.2, withAlpha(lerpColor(bright, white, 0.4), 0.62 * milk));
          if (find >= 0) {
            const flip = r[12] < 0.5 ? 1 : -1;
            const s = 0.68;
            if (rich) q.in(0.035, 0.05, s, s * flip, (r[13] - 0.5) * 0.5, (f) => {
              f.ctx.globalAlpha = 0.3;
              FINDS[find](f, { dark: deep, mid: deep, light: deep, leafy: deep, sheen: deep, bloom: deep });
            });
            q.in(0, 0, s, s * flip, (r[13] - 0.5) * 0.5, (f) => FINDS[find](f, toneOf(resin)));
          }
          // Cracks shaped like little suns
          if (rich && r[14] < 0.45) {
            const [x, y] = [r[15] < 0.5 ? -0.58 : 0.58, (r[16] - 0.5) * 0.5];
            q.in(x, y, 0.24, 0.15, r[17] * 2, (f) => {
              f.disc(0, 0, 1, withAlpha(bright, 0.4));
              for (let k = 0; k < 9; k++) f.line([spoke((k / 9) * TAU, 0.2), spoke((k / 9) * TAU, 0.94)], withAlpha(white, 0.6), 0.06);
            });
          }
        });
        // Bubbles
        const count = rich ? 9 : 4;
        for (let i = 0; i < count; i++) {
          const [x, y] = spoke(r[(i + 4) % r.length] * TAU, 0.42 + 0.44 * r[(i + 11) % r.length]);
          const s = mix(0.022, 0.07, r[(i + 7) % r.length] ** 2);
          p.disc(x, y, s, withAlpha(lerpColor(resin, white, 0.3), 0.7), withAlpha(deep, 0.8));
          p.disc(x - s * 0.3, y - s * 0.3, s * 0.36, white);
        }
        const veil = mix(0.36, 0.02, clarity);
        p.fill(outline, withAlpha(resin, veil));
        // A dark near edge and a bright far one
        const rim = c.createLinearGradient(-0.7, -0.7, 0.7, 0.7);
        rim.addColorStop(0, withAlpha(deep, 0.9));
        rim.addColorStop(0.42, withAlpha(deep, 0.25));
        rim.addColorStop(0.6, withAlpha(bright, 0));
        rim.addColorStop(1, withAlpha(lerpColor(bright, '#ffffff', 0.5), 0.95));
        c.strokeStyle = rim;
        c.lineWidth = 0.15;
        c.beginPath();
        trace(c, moved(0, 0, 0.97));
        c.stroke();
      });
      // The window reflected in the polish
      p.oval(-0.38, -0.44, 0.27, 0.1, -0.76, withAlpha('#ffffff', 0.86));
      p.oval(-0.62, -0.14, 0.075, 0.045, -1.15, withAlpha('#ffffff', 0.75));
    };

    const drawLens = (p: Pen, r: readonly number[], resin: string, find: number) => {
      const brass = lerpColor(honey, ink, 0.12);
      const shine = lerpColor(brass, white, 0.6);
      const turn = 0.5 + r[0] * 0.9;
      p.in(0.14, 0.18, 1, 1, turn, (q) => {
        q.disc(-0.32, 0, 0.74, withAlpha(ink, 0.45));
        q.line([[0.4, 0], [1.3, 0]], withAlpha(ink, 0.45), 0.2);
      });
      p.in(0, 0, 1, 1, turn, (q) => {
        q.tube([[0.4, 0], [0.62, 0]], brass, 0.11);
        q.tube([[0.66, 0], [1.28, 0]], lerpColor(hue(15, 0.2), ink, 0.4), 0.17);
        q.line([[0.68, -0.04], [1.24, -0.04]], withAlpha(white, 0.5), 0.03);
        for (const x of [0.62, 1.3]) q.line([[x, -0.08], [x, 0.08]], shine, 0.05);
      });
      const [x, y] = spoke(turn, -0.32);
      const glass = Array.from({ length: 16 }, (_, i): Pt => [x + Math.cos((i / 16) * TAU) * 0.68, y + Math.sin((i / 16) * TAU) * 0.68]);
      p.disc(x, y, 0.7, lerpColor(cloth, white, 0.14), p.edge);
      p.clip(glass, () => {
        p.in(x + 0.1, y + 0.1, 0.86, 0.86, 0, (q) => drawDrop(q, r, resin, find, true));
      });
      p.ring(x, y, 0.7, p.edge, 0.12 + p.rim * 2);
      p.ring(x, y, 0.7, brass, 0.12);
      p.ring(x, y, 0.72, shine, 0.035, 3.3, 5);
      p.ring(x, y, 0.55, withAlpha('#ffffff', 0.75), 0.07, 3.5, 4.4);
    };

    const drawTweezers = (p: Pen, r: readonly number[], resin: string) => {
      const steel = lerpColor(lerpColor(pale, ink, 0.32), cool, 0.14);
      const arm = (k: number): Pt[] => [[-1.12, k * 0.02, 1], [-0.9, k * 0.1], [-0.2, k * 0.24], [0.4, k * 0.2], [0.86, k * 0.09, 1], [0.86, k * 0.05, 1], [0.4, k * 0.1], [-0.2, k * 0.12], [-0.9, k * 0.0, 1]];
      const lean = r[0] * TAU;
      p.in(0.1, 0.14, 1, 1, lean, (q) => both((k) => q.fill(arm(k), withAlpha(ink, 0.45))));
      p.in(0, 0, 1, 1, lean, (q) => {
        both((k) => {
          q.form(arm(k), k < 0 ? steel : lerpColor(steel, ink, 0.22));
          q.line([[-0.86, k * 0.08], [-0.2, k * 0.19], [0.36, k * 0.16]], white, 0.03);
          for (const x of [-0.34, -0.24, -0.14, -0.04]) q.line([[x, k * 0.14], [x, k * 0.22]], ink, 0.024);
        });
        q.form([[-1.18, -0.07], [-0.86, -0.1, 1], [-0.86, 0.1, 1], [-1.18, 0.07]], steel);
      });
      const [x, y] = spoke(lean, 0.98);
      p.in(x, y, 0.27, 0.27, 0, (q) => drawDrop(q, r.slice(1), resin, -1, false));
    };

    // ── The table full of drops ──
    const items = tossLayout(layoutRand, {
      width,
      height,
      granularity,
      gap: 0.022,
      tiers: [
        { radius: 0.158 * dropSize, fill: 1, jitter: 0.12 },
        { radius: 0.088 * dropSize, fill: 1, jitter: 0.16 },
        { radius: 0.056 * dropSize, fill: 1, jitter: 0.12 },
        { radius: 0.033 * dropSize, fill: 1, jitter: 0.25 },
        { radius: 0.013, fill: 0.7, jitter: 0.3 },
      ],
    });
    items.sort((a, b) => b.tier - a.tier || a.y - b.y || a.x - b.x);
    for (const item of items) {
      const [x, y, size] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit, item.r / unit];
      const r = rolls(item.rand, 26);
      const resin = resins[Math.floor(((r[20] + toneRoll) % 1) * resins.length)];
      const rich = size > pen.fine * 26;
      const caught = r[21] < 0.25 + finds * 0.78;
      const find = caught ? Math.floor(((r[22] + findRoll) % 1) * FINDS.length) : -1;
      if (size < pen.fine * 9) {
        pen.disc(x + size * 0.3, y + size * 0.36, size * 0.8, withAlpha(ink, 0.45));
        pen.oval(x, y, size * 0.92, size * 0.78, r[0] * 3, lerpColor(resin, ink, 0.2));
        pen.disc(x + size * 0.2, y + size * 0.2, size * 0.52, lerpColor(resin, white, 0.36));
        pen.disc(x - size * 0.34, y - size * 0.36, size * 0.18, white);
      } else if (item.tier === 0) {
        if (r[23] < 0.09) pen.in(x, y, size * 0.92, size * 0.92, 0, (p) => drawLens(p, r, resin, Math.max(find, 0)));
        else if (r[23] < 0.17) pen.in(x, y, size, size, 0, (p) => drawTweezers(p, r, resin));
        else pen.in(x, y, size * 0.98, size * 0.98, 0, (p) => drawDrop(p, r, resin, find, rich));
      } else if (item.tier === 1) pen.in(x, y, size * 0.96, size * 0.96, 0, (p) => drawDrop(p, r, resin, r[21] < finds * 0.7 ? SMALL[Math.floor(r[22] * SMALL.length)] : -1, rich));
      else pen.in(x, y, size * 0.94, size * 0.94, 0, (p) => drawDrop(p, r, resin, item.tier === 2 && r[21] < finds * 0.3 ? 11 : -1, false));
    }
    ctx.restore();
  },
};
