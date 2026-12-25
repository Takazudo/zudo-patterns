import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkPlaces, forkRand, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandHeight', label: 'Band Height', min: 0.75, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'story', label: 'Story (short to full)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'borders', label: 'Borders', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mod = (value: number, by: number) => ((value % by) + by) % by;
const lightness = (color: string) => contrastRatio(color, '#000000');
const polar = (r: number, angle: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r];
const range = <T,>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));

// ── Lines and shapes as lists of points ─────────────────────────────────────

/** A smooth line through all points */
function curve(points: readonly Dot[], closed = false, steps = 5): Dot[] {
  const n = points.length;
  const at = (i: number) => (closed ? points[mod(i, n)] : points[Math.max(0, Math.min(n - 1, i))]);
  const line: Dot[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const axis = (k0: 0 | 1) => 0.5 * (2 * b[k0] + (c[k0] - a[k0]) * t + (2 * a[k0] - 5 * b[k0] + 4 * c[k0] - d[k0]) * t * t + (3 * b[k0] - a[k0] - 3 * c[k0] + d[k0]) * t ** 3);
      line.push([axis(0), axis(1)]);
    }
  }
  if (!closed) line.push(points[n - 1]);
  return line;
}
const blob = (...points: readonly Dot[]) => curve(points, true, 4);
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Dot[] => range(16, (i) => {
  const [dx, dy] = [Math.cos((i / 16) * TAU) * rx, Math.sin((i / 16) * TAU) * ry];
  return [x + dx * Math.cos(turn) - dy * Math.sin(turn), y + dx * Math.sin(turn) + dy * Math.cos(turn)];
});
/** A limb: a line with a width at each of its points */
function limb(points: readonly Dot[], widths: readonly number[], steps = 4): Dot[] {
  const line = points.length > 2 ? curve(points, false, steps) : [...points];
  const [left, right]: [Dot[], Dot[]] = [[], []];
  line.forEach((point, i) => {
    const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const t = (i / (line.length - 1)) * (widths.length - 1);
    const k = Math.min(widths.length - 2, Math.floor(t));
    const half = mix(widths[k], widths[k + 1], t - k) / 2;
    const [nx, ny] = [(-(b[1] - a[1]) / long) * half, ((b[0] - a[0]) / long) * half];
    left.push([point[0] + nx, point[1] + ny]);
    right.push([point[0] - nx, point[1] - ny]);
  });
  return [...left, ...right.reverse()];
}
const box = (x: number, y: number, w: number, h: number): Dot[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

// ── Needle and thread ───────────────────────────────────────────────────────

interface Look {
  linen: string;
  /** Outlines, the strongest colour on the linen */
  dark: string;
  /** Faces and hands, left bare */
  bare: string;
  /** Wool for the fills, never empty */
  wools: string[];
  /** Eyes and mouths */
  mark: string;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const single = new Set(fgColors).size === 1;
  const dark = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
  const others = withoutColor(fgColors, dark);
  const clear = others.filter((color) => contrastRatio(color, bg) >= 1.35);
  // A pale palette keeps its faint colours, the outlines carry them.
  const strong = clear.length >= 3 ? clear : others.filter((color) => contrastRatio(color, bg) >= 1.1);
  const wools = single || strong.length === 0 ? [0.42, 0.62, 0.22].map((by) => lerpColor(dark, bg, by)) : strong;
  // Two wools at least three deep keep horses, legs and shields apart.
  const more = wools.length < 4 ? wools.map((color) => lerpColor(color, dark, 0.38)) : [];
  return {
    linen: bg,
    dark,
    mark: night ? bg : dark,
    bare: night ? lerpColor(bg, dark, 0.86) : lerpColor(bg, lightness(bg) > lightness(dark) ? '#ffffff' : bg, 0.45),
    wools: [...wools, ...more],
    night,
  };
}

/** Sews onto the cloth in pixels, so that every thread has the same thickness */
class Needle {
  private count = 0;
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Thickness of a thread in pixels */
    readonly thread: number,
    readonly x = 0,
    readonly y = 0,
    readonly size = 1,
    readonly flip = 1,
    readonly turn = 0,
    /** Shared rotation of the wools, so that each figure has its own */
    readonly dye = 0,
  ) {}
  at(x: number, y: number, size: number, flip = 1, turn = 0, dye = this.dye): Needle {
    const [px, py] = this.map([x, y]);
    return new Needle(this.ctx, this.look, this.thread, px, py, this.size * size, this.flip * flip, this.turn * 1 + turn * this.flip, dye);
  }
  map([x, y]: Dot): Dot {
    const [sx, sy] = [x * this.size * this.flip, y * this.size];
    return [this.x + sx * Math.cos(this.turn) - sy * Math.sin(this.turn), this.y + sx * Math.sin(this.turn) + sy * Math.cos(this.turn)];
  }
  wool(i: number) {
    return this.look.wools[mod(this.dye + i, this.look.wools.length)];
  }

  /** Laid threads side by side along `angle`, held down by a few threads across */
  lay(points: readonly Dot[], color: string, angle = 0) {
    const { ctx, look, thread } = this;
    const shape = points.map((point) => this.map(point));
    ctx.beginPath();
    for (const point of shape) ctx.lineTo(...point);
    ctx.closePath();
    ctx.fillStyle = lerpColor(color, look.night ? look.linen : look.dark, 0.3);
    ctx.fill();
    const real = this.flip * angle + this.turn;
    const seed = this.count++;
    const sew = (direction: number, gap: number, tones: readonly string[], width: number) => {
      const [cos, sin] = [Math.cos(direction), Math.sin(direction)];
      const turned = shape.map(([x, y]): Dot => [x * cos + y * sin, y * cos - x * sin]);
      let [low, high] = [Infinity, -Infinity];
      for (const [, v] of turned) {
        low = Math.min(low, v);
        high = Math.max(high, v);
      }
      const lines: number[][] = tones.map(() => []);
      for (let k = Math.floor(low / gap); k <= Math.ceil(high / gap); k++) {
        const v = (k + 0.5) * gap;
        const cuts: number[] = [];
        for (let i = 0; i < turned.length; i++) {
          const [a, b] = [turned[i], turned[(i + 1) % turned.length]];
          if (a[1] <= v !== b[1] <= v) cuts.push(a[0] + ((v - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        }
        cuts.sort((a, b) => a - b);
        const tone = lines[mod(k * 7 + ((k * k) >> 2) + seed, tones.length)];
        for (let i = 0; i + 1 < cuts.length; i += 2) {
          if (cuts[i + 1] - cuts[i] < thread * 0.5) continue;
          tone.push(cuts[i] * cos - v * sin, cuts[i] * sin + v * cos, cuts[i + 1] * cos - v * sin, cuts[i + 1] * sin + v * cos);
        }
      }
      ctx.lineCap = 'round';
      ctx.lineWidth = width;
      lines.forEach((list, i) => {
        ctx.strokeStyle = tones[i];
        ctx.beginPath();
        for (let k = 0; k < list.length; k += 4) {
          ctx.moveTo(list[k], list[k + 1]);
          ctx.lineTo(list[k + 2], list[k + 3]);
        }
        ctx.stroke();
      });
    };
    const light = look.night ? look.dark : look.linen;
    sew(real, thread, [color, lerpColor(color, light, 0.14), lerpColor(color, look.night ? look.linen : look.dark, 0.1)], thread * 0.8);
    sew(real + Math.PI / 2, thread * 5.5, [lerpColor(color, light, 0.42)], thread * 0.42);
  }

  /** Stem stitch: a rope of short slanting stitches along a line */
  stem(points: readonly Dot[], color = this.look.dark, width = 1, closed = false) {
    const { ctx, look, thread } = this;
    const line = points.map((point) => this.map(point));
    if (closed) line.push(line[0]);
    const thick = thread * width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.lineWidth = thick;
    ctx.beginPath();
    for (const point of line) ctx.lineTo(...point);
    ctx.stroke();
    if (thick < 1.7) return;
    ctx.strokeStyle = lerpColor(color, look.linen, 0.5);
    ctx.lineWidth = Math.max(0.6, thick * 0.24);
    ctx.lineCap = 'butt';
    ctx.beginPath();
    const step = thick * 1.7;
    let left = step / 2;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (long === 0) continue;
      const [dx, dy] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
      for (; left < long; left += step) {
        const [x, y] = [a[0] + dx * left, a[1] + dy * left];
        ctx.moveTo(x - dx * thick * 0.55 - dy * thick * 0.42, y - dy * thick * 0.55 + dx * thick * 0.42);
        ctx.lineTo(x + dx * thick * 0.55 + dy * thick * 0.42, y + dy * thick * 0.55 - dx * thick * 0.42);
      }
      left -= long;
    }
    ctx.stroke();
  }

  /** Laid fill with an outline */
  sew(points: readonly Dot[], color: string, angle = 0, width = 1) {
    this.lay(points, color, angle);
    this.stem(points, this.look.dark, width, true);
  }
  /** Bare linen inside an outline */
  open(points: readonly Dot[], width = 0.8) {
    this.ctx.beginPath();
    for (const point of points) this.ctx.lineTo(...this.map(point));
    this.ctx.closePath();
    this.ctx.fillStyle = this.look.bare;
    this.ctx.fill();
    this.stem(points, this.look.dark, width, true);
  }
  /** A small knot */
  knot(x: number, y: number, r: number, color = this.look.dark) {
    const [px, py] = this.map([x, y]);
    this.ctx.beginPath();
    this.ctx.arc(px, py, Math.max(r * this.size, this.thread * 0.36), 0, TAU);
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
}

// ── Figures. Feet at (0, 0), looking to the right. ──────────────────────────

interface Person {
  tunic?: number;
  hose?: number;
  /** Where hands and feet are; a person is 1 tall */
  hands?: readonly [Dot, Dot];
  feet?: readonly [Dot, Dot];
  head?: 'hair' | 'helmet' | 'hood' | 'crown' | 'long';
  cloak?: number;
  long?: boolean;
  /** Only down to the belt, for people in ships and behind tables */
  half?: boolean;
  lean?: number;
}

function person(n: Needle, x: number, y: number, size: number, who: Person, flip = 1) {
  const p = n.at(x, y, size, flip);
  const { tunic = 0, hose = 1, hands = [[0.34, -0.62], [0.2, -0.5]], feet = [[0.13, 0], [-0.13, 0]], head = 'hair', cloak, long, half, lean = 0 } = who;
  const [nx, ny]: Dot = [lean * 0.5, -0.79];
  const hip: Dot = [0, -0.42];
  const arm = (hand: Dot, far: boolean) => {
    const shoulder: Dot = [nx + (far ? 0.05 : -0.02), ny + 0.06];
    const [dx, dy] = [hand[0] - shoulder[0], hand[1] - shoulder[1]];
    const bend = 0.1 * Math.sign(dx || 1);
    const elbow: Dot = [shoulder[0] + dx * 0.5 - dy * bend * 0.6, shoulder[1] + dy * 0.5 + Math.abs(dx) * 0.22 + 0.03];
    p.sew(limb([shoulder, elbow, hand], [0.105, 0.085, 0.06]), p.wool(far ? tunic + 2 : tunic), Math.atan2(dy, dx), 0.8);
    p.open(oval(hand[0] + dx * 0.05, hand[1] + dy * 0.05, 0.036), 0.6);
  };
  if (cloak !== undefined) p.sew(blob([nx + 0.02, ny + 0.0], [nx - 0.1, ny + 0.05], [-0.25, -0.35], [-0.2, -0.16], [-0.04, -0.24], [0.06, -0.6]), p.wool(cloak), 1.3);
  arm(hands[1], true);
  if (!half) {
    feet.forEach(([fx, fy], i) => {
      const knee: Dot = [mix(hip[0], fx, 0.55) + 0.05, mix(hip[1], fy, 0.52)];
      if (!long) {
        p.sew(limb([[hip[0] + (i ? -0.03 : 0.03), hip[1]], knee, [fx, fy - 0.03]], [0.12, 0.085, 0.055]), p.wool(i ? hose + 1 : hose), Math.PI / 2, 0.8);
      }
      p.sew(blob([fx - 0.035, fy - 0.045], [fx + 0.05, fy - 0.045], [fx + 0.115, fy - 0.005], [fx + 0.03, fy + 0.006], [fx - 0.04, fy]), p.look.dark, 0, 0.5);
    });
  }
  const skirt = half ? -0.42 : long ? -0.03 : -0.27;
  p.sew(
    [[nx - 0.085, ny + 0.0], [nx + 0.075, ny + 0.0], ...curve([[nx + 0.1, ny + 0.1], [0.085, -0.5], [long ? 0.2 : 0.17, skirt]], false, 3), [0.0, skirt + 0.02], [long ? -0.2 : -0.17, skirt], ...curve([[-0.09, -0.5], [nx - 0.11, ny + 0.1]], false, 3)],
    p.wool(tunic),
    Math.PI / 2,
  );
  p.stem([[-0.095, -0.48], [0.0, -0.465], [0.095, -0.48]], p.wool(tunic + 3), 1);
  arm(hands[0], false);
  // Head in profile, its skin is the linen
  const h = p.at(nx + 0.03, ny - 0.02, 1, 1, lean * 0.4);
  h.open(blob([-0.05, 0.02], [-0.08, -0.08], [-0.04, -0.165], [0.05, -0.165], [0.075, -0.115], [0.108, -0.075], [0.075, -0.055], [0.07, -0.015], [0.03, 0.012]), 0.7);
  h.knot(0.042, -0.1, 0.011, h.look.mark);
  h.stem([[0.05, -0.032], [0.076, -0.036]], h.look.mark, 0.45);
  if (head === 'helmet') {
    h.sew([[-0.095, -0.095], [-0.05, -0.175], [0.02, -0.26], [0.07, -0.17], [0.095, -0.115]], h.wool(tunic + 1), 1.2, 0.8);
    h.stem([[0.088, -0.12], [0.098, -0.06]], h.look.dark, 0.9);
  } else if (head === 'hood') {
    h.sew(blob([-0.1, 0.03], [-0.12, -0.1], [-0.05, -0.2], [0.05, -0.19], [0.06, -0.14], [0.0, -0.12], [-0.01, -0.02], [0.03, 0.04]), h.wool(tunic + 2), 1.1, 0.8);
  } else {
    if (head === 'long') h.sew(blob([0.055, -0.17], [-0.05, -0.2], [-0.12, -0.1], [-0.13, 0.1], [-0.06, 0.12], [-0.03, -0.02], [-0.01, -0.12]), h.wool(tunic + 2), 1.3, 0.8);
    else h.sew(blob([0.07, -0.15], [0.0, -0.205], [-0.085, -0.16], [-0.1, -0.06], [-0.06, -0.01], [-0.03, -0.08], [0.0, -0.13]), h.wool(tunic + 1), 0.8, 0.8);
    if (head === 'crown') h.sew([[-0.075, -0.165], [-0.09, -0.26], [-0.04, -0.21], [0.0, -0.275], [0.035, -0.21], [0.085, -0.255], [0.07, -0.155]], h.wool(tunic + 3), 0, 0.7);
  }
}

function horse(n: Needle, x: number, y: number, size: number, coat: number, stride: number, saddle?: number) {
  const p = n.at(x, y, size);
  const s = stride;
  const leg = (points: readonly Dot[], color: string) => {
    p.sew(limb(points, [0.17, 0.085, 0.055, 0.05]), color, Math.PI / 2, 0.9);
    const [fx, fy] = points[points.length - 1];
    p.sew([[fx - 0.035, fy - 0.035], [fx + 0.03, fy - 0.035], [fx + 0.06, fy + 0.02], [fx - 0.045, fy + 0.02]], p.look.dark, 0, 0.5);
  };
  const [body, other] = [p.wool(coat), p.wool(coat + 2)];
  leg([[0.26, -0.44], [0.42, -0.3 - 0.06 * s], [0.46 + 0.1 * s, -0.18 - 0.1 * s], [0.38 + 0.1 * s, -0.03 - 0.1 * s]], other);
  leg([[-0.34, -0.46], [-0.24, -0.28], [-0.3 + 0.1 * s, -0.17], [-0.2 + 0.1 * s, -0.02]], other);
  p.sew(limb([[-0.46, -0.6], [-0.62, -0.58], [-0.68, -0.38], [-0.62, -0.16]], [0.07, 0.1, 0.12, 0.03]), p.wool(coat + 1), 1.4, 0.9);
  p.sew(
    blob([-0.47, -0.58], [-0.3, -0.655], [-0.08, -0.6], [0.12, -0.63], [0.26, -0.8], [0.4, -0.99], [0.5, -0.985], [0.6, -0.82], [0.66, -0.72], [0.6, -0.67], [0.5, -0.75], [0.44, -0.72], [0.4, -0.52], [0.28, -0.37], [0.0, -0.335], [-0.26, -0.37], [-0.42, -0.37], [-0.5, -0.46]),
    body,
    0.1,
    1.1,
  );
  p.sew([[0.39, -0.97], [0.4, -1.07], [0.46, -0.99]], body, 1.2, 0.7);
  for (let i = 0; i < 5; i++) {
    const [mx, my] = [mix(0.37, 0.12, i / 4), mix(-0.98, -0.66, i / 4)];
    p.sew(limb([[mx, my], [mx - 0.07, my - 0.01], [mx - 0.09, my + 0.06]], [0.05, 0.05, 0.015]), p.wool(coat + 1), 1, 0.7);
  }
  leg([[0.27, -0.44], [0.3 - 0.06 * s, -0.27], [0.24 - 0.12 * s, -0.16], [0.22 - 0.16 * s, 0]], body);
  leg([[-0.36, -0.46], [-0.4, -0.28], [-0.48 - 0.06 * s, -0.18], [-0.44 - 0.1 * s, 0]], body);
  p.knot(0.49, -0.88, 0.014);
  p.stem([[0.56, -0.7], [0.62, -0.73]], p.look.dark, 0.5);
  if (saddle !== undefined) {
    p.sew(blob([-0.16, -0.63], [0.1, -0.64], [0.12, -0.45], [-0.02, -0.4], [-0.17, -0.45]), p.wool(saddle), Math.PI / 2, 0.9);
    p.stem(curve([[0.55, -0.76], [0.36, -0.62], [0.06, -0.76]]), p.wool(saddle + 1), 0.8);
    p.stem([[0.58, -0.86], [0.52, -0.75]], p.wool(saddle + 1), 0.8);
  }
}

function dog(n: Needle, x: number, y: number, size: number, coat: number, pose: 'run' | 'sit' | 'swim', flip = 1) {
  const p = n.at(x, y, size, flip);
  const c = p.wool(coat);
  if (pose === 'sit') {
    p.sew(limb([[-0.2, -0.04], [-0.42, -0.08], [-0.48, -0.3]], [0.08, 0.06, 0.03]), c, 0.5, 0.8);
    p.sew(blob([-0.28, -0.02], [-0.3, -0.24], [-0.05, -0.55], [0.12, -0.6], [0.18, -0.4], [0.16, -0.02], [0.06, 0.0]), c, 1.2, 0.9);
  } else {
    p.sew(limb([[-0.36, -0.4], [-0.52, -0.5], [-0.56, -0.72]], [0.08, 0.06, 0.025]), c, 1, 0.8);
    if (pose === 'run') {
      for (const [hip, foot] of [[0.2, 0.42], [0.16, 0.28], [-0.26, -0.46], [-0.22, -0.3]] as const) {
        p.sew(limb([[hip, -0.34], [mix(hip, foot, 0.4), -0.18], [foot, 0]], [0.12, 0.07, 0.05]), c, 1.4, 0.8);
      }
    }
    p.sew(blob([-0.4, -0.36], [-0.3, -0.48], [0.0, -0.44], [0.24, -0.5], [0.3, -0.34], [0.12, -0.24], [-0.16, -0.27], [-0.34, -0.24]), c, 0, 0.9);
  }
  const [hx, hy] = pose === 'sit' ? [0.12, -0.66] : [0.34, -0.6];
  p.sew(blob([hx - 0.13, hy + 0.06], [hx - 0.1, hy - 0.11], [hx + 0.05, hy - 0.12], [hx + 0.28, hy], [hx + 0.27, hy + 0.06], [hx + 0.06, hy + 0.1]), c, 0.2, 0.8);
  p.sew(blob([hx - 0.12, hy - 0.08], [hx - 0.02, hy - 0.08], [hx - 0.06, hy + 0.13], [hx - 0.17, hy + 0.1]), p.wool(coat + 1), 1.3, 0.7);
  p.knot(hx + 0.06, hy - 0.03, 0.018);
  p.knot(hx + 0.27, hy + 0.0, 0.03);
  p.stem([[hx - 0.1, hy + 0.12], [hx + 0.02, hy + 0.13]], p.wool(coat + 2), 1.1);
}

function tree(n: Needle, x: number, y: number, size: number, dye: number) {
  const p = n.at(x, y, size);
  const [bark, leaf, other] = [p.wool(dye), p.wool(dye + 1), p.wool(dye + 2)];
  // Two stems that cross, with tongues of leaves
  p.sew(limb([[-0.02, 0], [0.09, -0.3], [-0.12, -0.56], [0.1, -0.8], [0.26, -0.95]], [0.14, 0.085, 0.07, 0.05, 0.02]), bark, 1.5, 0.9);
  p.sew(limb([[0.05, 0], [-0.1, -0.3], [0.13, -0.56], [-0.08, -0.8], [-0.28, -0.92]], [0.12, 0.08, 0.065, 0.05, 0.02]), other, 1.5, 0.9);
  const tuft = (tx: number, ty: number, angle: number, r: number) => {
    const q = p.at(tx, ty, r, 1, angle);
    for (const [lean, color] of [[-0.9, other], [0.9, other], [0, leaf]] as const) {
      const [dx, dy] = polar(1, lean);
      q.sew(blob([0, 0], [dx * 0.45 - dy * 0.24, dy * 0.45 + dx * 0.24], [dx, dy], [dx * 0.45 + dy * 0.24, dy * 0.45 - dx * 0.24]), color, lean, 0.8);
    }
  };
  p.stem(curve([[0.1, -0.44], [0.26, -0.5], [0.33, -0.58]]), bark, 1.4);
  p.stem(curve([[-0.1, -0.44], [-0.26, -0.48], [-0.34, -0.56]]), other, 1.4);
  for (const [tx, ty, angle, r] of [[0.33, -0.56, -0.9, 0.22], [-0.34, -0.55, -2.3, 0.22], [0.24, -0.92, -0.8, 0.23], [-0.26, -0.9, -2.3, 0.23], [0.0, -0.84, -1.57, 0.24]]) tuft(tx, ty, angle, r);
}

function dragonHead(n: Needle, x: number, y: number, size: number, dye: number, flip = 1, turn = 0) {
  const p = n.at(x, y, size, flip, turn);
  p.sew(blob([-0.3, 0.1], [-0.34, -0.28], [0.0, -0.5], [0.4, -0.42], [0.85, -0.3], [0.98, -0.42], [1.02, -0.22], [0.6, -0.08], [0.95, 0.12], [0.8, 0.22], [0.35, 0.14], [0.05, 0.3]), p.wool(dye), 0.1);
  p.sew(blob([-0.1, -0.4], [-0.4, -0.62], [-0.52, -0.85], [-0.2, -0.72], [0.08, -0.48]), p.wool(dye + 1), 0.8, 0.8);
  p.stem(curve([[0.62, 0.02], [0.95, -0.04], [1.15, 0.08], [1.3, -0.04]]), p.wool(dye + 2), 1.2);
  p.open(oval(0.2, -0.24, 0.1), 0.6);
  p.knot(0.22, -0.24, 0.045, p.look.mark);
}

function ship(n: Needle, x: number, y: number, size: number, dye: number, random: Rand) {
  const p = n.at(x, y, size);
  const stern = random() < 0.5;
  const top = (t: number): Dot => [t, -(0.2 + 0.36 * t ** 4)];
  const keel = (t: number): Dot => [t * 0.97, 0.02 - 0.52 * t ** 4 * (0.6 + 0.4 * Math.abs(t))];
  // Mast, ropes, sail
  p.sew(limb([[0.0, -0.18], [0.0, -1.36]], [0.05, 0.035]), p.wool(dye + 1), Math.PI / 2, 0.8);
  for (const [tx, ty] of [[-0.88, -0.5], [0.88, -0.5]]) p.stem([[0, -1.32], [tx, ty]], p.look.dark, 0.6);
  const edge = (t: number): [Dot, Dot] => [[mix(-0.44, 0.44, t), -1.24 - 0.02 * Math.sin(t * Math.PI)], [mix(-0.52, 0.7, t) + 0.0, -0.5 - 0.1 * Math.sin(t * Math.PI)]];
  const strips = 6;
  range(strips, (i) => {
    const side = (t: number): Dot[] => {
      const [a, b] = edge(t);
      return range(7, (k) => {
        const u = k / 6;
        return [mix(a[0], b[0], u) + 0.17 * Math.sin(u * Math.PI), mix(a[1], b[1], u)];
      });
    };
    p.sew([...side(i / strips), ...side((i + 1) / strips).reverse()], p.wool(dye + (i % 2 ? 2 : 0) + (i === 2 ? 3 : 0)), Math.PI / 2, 0.8);
  });
  p.sew(limb([[-0.5, -1.25], [0.5, -1.27]], [0.04, 0.04]), p.wool(dye + 1), 0, 0.7);
  p.sew([[0.0, -1.36], [-0.02, -1.5], [-0.32, -1.45], [-0.2, -1.42], [-0.33, -1.37]], p.wool(dye + 3), 0, 0.7);
  // Crew
  for (const [i, cx] of [-0.62, -0.28, 0.22, 0.58].entries()) {
    person(p, cx, 0.2, 0.62, { half: true, tunic: dye + i + 1, head: (['helmet', 'hood', 'hair', 'helmet'] as const)[i], hands: i === 3 ? [[0.5, -0.98], [0.2, -0.5]] : [[0.3, -0.6], [0.24, -0.52]] });
  }
  // Planks, each its own wool
  const planks = 4;
  range(planks, (i) => {
    const row = (k: number) => range(21, (j): Dot => {
      const t = j / 10 - 1;
      const [a, b] = [top(t), keel(t)];
      return [mix(a[0], b[0], k), mix(a[1], b[1], k)];
    });
    p.sew([...row(i / planks), ...row((i + 1) / planks).reverse()], p.wool(dye + [0, 2, 1, 3][i]), 0, 0.9);
  });
  for (const t of range(5, (i) => -0.56 + i * 0.28)) {
    const [sx, sy] = top(t);
    p.sew(oval(sx, sy + 0.03, 0.095), p.wool(dye + Math.round(t * 10 + 8)), 0.7, 0.9);
    p.stem([[sx - 0.06, sy + 0.03], [sx + 0.06, sy + 0.03]], p.look.linen, 0.8);
    p.stem([[sx, sy - 0.03], [sx, sy + 0.09]], p.look.linen, 0.8);
    p.knot(sx, sy + 0.03, 0.025);
  }
  p.sew(limb([[0.93, -0.48], [1.08, -0.68], [1.06, -0.86], [1.12, -0.98]], [0.1, 0.09, 0.08, 0.09]), p.wool(dye), 1.3, 0.9);
  dragonHead(p, 1.12, -1.02, 0.22, dye);
  const tail = limb([[-0.93, -0.48], [-1.08, -0.68], [-1.05, -0.9], [-0.9, -0.94], [-0.87, -0.82], [-0.95, -0.8]], [0.1, 0.085, 0.07, 0.055, 0.04, 0.02]);
  p.sew(tail, p.wool(dye), 1.3, 0.9);
  if (stern) p.sew(limb([[-0.66, -0.36], [-0.82, 0.12]], [0.03, 0.08]), p.wool(dye + 3), 1.4, 0.7);
}

function serpent(n: Needle, x: number, y: number, size: number, dye: number) {
  const p = n.at(x, y, size);
  const scales = (cx: number, r: number, thick: number) => {
    const parts = 7;
    range(parts, (i) => {
      const at = (k: number, rr: number): Dot => {
        const angle = Math.PI + (k / parts) * Math.PI;
        return [cx + Math.cos(angle) * rr, 0.08 + Math.sin(angle) * rr * 1.18];
      };
      p.sew([at(i, r), at(i + 0.5, r), at(i + 1, r), at(i + 1, r - thick), at(i + 0.5, r - thick), at(i, r - thick)], p.wool(dye + (i % 2 ? 2 : 0)), Math.PI * (1.5 + (i + 0.5) / parts), 0.8);
    });
    range(5, (i) => {
      const angle = Math.PI + ((i + 1) / 6) * Math.PI;
      const [ax, ay] = [cx + Math.cos(angle) * r, 0.08 + Math.sin(angle) * r * 1.18];
      p.sew([[ax - 0.045, ay + 0.015], [ax + Math.cos(angle) * 0.1, ay + Math.sin(angle) * 0.12], [ax + 0.045, ay + 0.015]], p.wool(dye + 1), 1.2, 0.7);
    });
  };
  p.sew(limb([[-0.98, 0.1], [-1.06, -0.24], [-0.92, -0.5], [-1.0, -0.66]], [0.15, 0.12, 0.07, 0.04]), p.wool(dye), 1.4, 0.9);
  p.sew(blob([-1.0, -0.62], [-1.2, -0.72], [-1.18, -0.9], [-1.0, -0.76], [-0.84, -0.9], [-0.8, -0.74]), p.wool(dye + 1), 1.2, 0.8);
  scales(-0.55, 0.3, 0.17);
  scales(0.15, 0.36, 0.2);
  p.sew(limb([[0.72, 0.1], [0.6, -0.3], [0.78, -0.62], [0.96, -0.72]], [0.24, 0.22, 0.18, 0.17]), p.wool(dye), 1.4);
  for (const [ax, ay] of [[0.57, -0.1], [0.53, -0.28], [0.58, -0.46], [0.7, -0.62]]) p.sew([[ax, ay + 0.07], [ax - 0.12, ay - 0.02], [ax + 0.02, ay - 0.07]], p.wool(dye + 1), 0.2, 0.7);
  dragonHead(p, 0.98, -0.72, 0.42, dye);
}

const waves = (n: Needle, from: number, to: number, dye: number) => {
  range(3, (row) => {
    const y = 0.0 + row * 0.055;
    const count = Math.max(4, Math.round((to - from) * 14));
    n.stem(range(count + 1, (i): Dot => [mix(from, to, i / count), y + (i % 2 ? 0.016 : -0.016)]).flatMap((point, i, all) => (i === 0 ? [point] : [[(all[i - 1][0] + point[0]) / 2, (all[i - 1][1] + point[1]) / 2] as Dot, point])), n.wool(dye + row), 1.2);
  });
};
const ground = (n: Needle, from: number, to: number, dye: number) => {
  const count = Math.max(4, Math.round((to - from) * 16));
  const line = range(count + 1, (i): Dot => {
    const x = mix(from, to, i / count);
    return [x, 0.02 + 0.014 * Math.sin(x * 7 + dye) + 0.008 * Math.sin(x * 13)];
  });
  n.stem(line, n.wool(dye), 1.4);
  n.stem(line.map(([x, y]): Dot => [x, y + 0.05 + 0.012 * Math.sin(x * 9)]), n.wool(dye + 1), 1.1);
  range(Math.round((to - from) * 2.2), (i) => {
    const x = from + 0.2 + i / 2.2;
    for (const lean of [-0.035, 0, 0.035]) n.stem([[x, 0.02], [x + lean, -0.07 + Math.abs(lean)]], n.wool(dye + 2), 0.8);
  });
};

// ── Scenes, in the order of the story. The band is 1 high. ──────────────────

/** Tall things stay below the border */
const SCALE = 0.9;

interface Scene {
  wide: number;
  sea?: boolean;
  draw: (n: Needle, dye: number, random: Rand, hound: number) => void;
}

const SCENES: readonly Scene[] = [
  // The ruler sends them out from the hall
  {
    wide: 1.5,
    draw: (n, dye) => {
      for (const x of [-0.6, 0.18]) n.sew(limb([[x, 0], [x, -0.62]], [0.075, 0.065]), n.wool(dye + 1), Math.PI / 2);
      const roof: Dot[] = [[-0.74, -0.62], [-0.58, -0.8], [-0.21, -0.93], [0.16, -0.8], [0.32, -0.62]];
      n.sew(roof, n.wool(dye), 0.0);
      range(3, (row) => range(7 - row, (i) => {
        const x = -0.21 + (i - (6 - row) / 2) * 0.125;
        n.stem(curve([[x - 0.05, -0.68 - row * 0.07], [x, -0.64 - row * 0.07], [x + 0.05, -0.68 - row * 0.07]], false, 3), n.look.linen, 0.8);
      }));
      n.sew(oval(-0.21, -0.96, 0.035), n.wool(dye + 2), 0, 0.8);
      n.sew([[-0.5, 0], [-0.5, -0.42], [-0.42, -0.42], [-0.4, -0.2], [-0.12, -0.2], [-0.12, 0]], n.wool(dye + 3), 0);
      person(n, -0.27, 0.06, 0.62, { long: true, tunic: dye + 2, cloak: dye, head: 'crown', hands: [[0.42, -0.78], [0.2, -0.5]], feet: [[0.22, -0.1], [0.12, -0.1]] });
      person(n, 0.44, 0, 0.6, { tunic: dye + 1, hose: dye + 3, hands: [[0.34, -0.66], [0.28, -0.56]], cloak: dye + 2 }, -1);
      person(n, 0.62, 0, 0.6, { tunic: dye + 3, hose: dye, head: 'helmet', hands: [[0.24, -0.6], [-0.2, -0.56]] }, -1);
      n.stem([[0.74, 0], [0.74, -0.8]], n.wool(dye), 1.4);
      n.sew([[0.71, -0.78], [0.74, -0.92], [0.77, -0.78]], n.wool(dye + 2), 1.5, 0.7);
    },
  },
  // Trees are felled
  {
    wide: 1.25,
    draw: (n, dye) => {
      tree(n, -0.34, 0, 0.82, dye);
      person(n, 0.12, 0, 0.62, { tunic: dye + 1, hose: dye + 2, hands: [[0.28, -0.84], [0.2, -0.74]], feet: [[0.22, 0], [-0.18, 0]], lean: 0.12 }, -1);
      n.stem([[0.02, -0.4], [-0.16, -0.64]], n.wool(dye + 3), 1.5);
      n.sew([[-0.14, -0.7], [-0.25, -0.62], [-0.2, -0.53], [-0.1, -0.6]], n.look.dark, 0.6, 0.7);
      n.sew(limb([[0.2, -0.03], [0.58, -0.05]], [0.07, 0.06]), n.wool(dye), 0);
      n.sew(oval(0.58, -0.05, 0.025, 0.035), n.look.linen, 0, 0.7);
      person(n, 0.46, -0.02, 0.6, { tunic: dye + 3, hose: dye, head: 'hood', hands: [[0.26, -0.36], [0.2, -0.36]], lean: 0.1 });
    },
  },
  // A ship is built
  {
    wide: 1.7,
    draw: (n, dye) => {
      for (const x of [-0.36, 0.0, 0.36]) n.sew([[x - 0.03, 0], [x - 0.015, -0.17], [x + 0.015, -0.17], [x + 0.03, 0]], n.wool(dye + 3), 1.5, 0.8);
      const p = n.at(0, -0.13, 0.64);
      person(n, 0.02, -0.1, 0.56, { half: true, tunic: dye + 3, head: 'hood', hands: [[0.34, -0.5], [0.26, -0.46]], lean: 0.14 });
      range(3, (i) => {
        const row = (k: number) => range(21, (j): Dot => {
          const t = j / 10 - 1;
          return [t * mix(1, 0.95, k), mix(-(0.24 + 0.4 * t ** 4), 0.02 - 0.54 * t ** 4, k)];
        });
        p.sew([...row(i / 3), ...row((i + 1) / 3).reverse()], p.wool(dye + i), 0, 0.9);
      });
      range(7, (i) => p.stem([[-0.6 + i * 0.2, -0.22], [-0.6 + i * 0.2, -0.38 - (i % 2) * 0.05]], p.wool(dye + 3), 1.5));
      person(n, -0.66, 0, 0.62, { tunic: dye + 1, hose: dye, hands: [[0.38, -0.66], [0.3, -0.52]], lean: 0.1 });
      n.stem([[-0.44, -0.4], [-0.38, -0.58]], n.wool(dye + 3), 1.5);
      n.sew([[-0.44, -0.62], [-0.3, -0.58], [-0.32, -0.52], [-0.46, -0.56]], n.look.dark, 0.3, 0.6);
      person(n, 0.7, 0, 0.62, { tunic: dye + 2, hose: dye + 1, hands: [[0.36, -0.52], [0.3, -0.44]] }, -1);
      n.sew([[0.36, -0.36], [0.5, -0.42], [0.53, -0.35], [0.4, -0.29]], n.wool(dye + 3), 0.4, 0.8);
    },
  },
  // The comet
  {
    wide: 1.35,
    draw: (n, dye, random, hound) => {
      const p = n.at(0.22, -0.8, 0.13);
      const tail = random() < 0.5 ? 1 : -1;
      range(5, (i) => p.sew(limb([[-0.4, (i - 2) * 0.3], [-1.6, (i - 2) * 0.42 + 0.2 * tail], [-2.8, (i - 2) * 0.5 - 0.2 * tail], [-4.2 + Math.abs(i - 2) * 0.6, (i - 2) * 0.62]], [0.3, 0.34, 0.26, 0.04]), p.wool(dye + (i % 2 ? 2 : 0)), 0.1, 0.8));
      p.sew(range(16, (i) => polar(i % 2 ? 0.55 : 1.15, (i / 16) * TAU)), p.wool(dye + 1), 0.6);
      p.open(oval(0, 0, 0.34), 0.7);
      p.knot(0, 0, 0.12, p.look.mark);
      person(n, -0.42, 0, 0.6, { tunic: dye + 1, hose: dye + 3, hands: [[0.3, -1.02], [0.24, -0.62]], lean: -0.08 });
      person(n, -0.12, 0, 0.62, { tunic: dye + 2, hose: dye, head: 'hood', hands: [[0.24, -1.05], [0.3, -0.9]], lean: -0.08 });
      person(n, 0.2, 0, 0.58, { tunic: dye, hose: dye + 2, head: 'long', long: true, hands: [[0.16, -1.02], [-0.18, -0.7]] });
      dog(n, 0.5, 0, 0.36, hound, 'sit', -1);
    },
  },
  // Out to sea
  {
    wide: 1.9,
    sea: true,
    draw: (n, dye, random) => {
      ship(n, -0.02, 0.06, 0.62, dye, random);
      gull(n, 0.66, -0.78, 0.15, dye);
      gull(n, -0.68, -0.8, 0.13, dye + 1);
    },
  },
  // The sea serpent
  {
    wide: 1.95,
    sea: true,
    draw: (n, dye) => {
      serpent(n, -0.08, 0, 0.74, dye);
      fish(n, -0.3, -0.78, 0.2, dye + 1);
      gull(n, 0.18, -0.8, 0.15, dye + 2);
    },
  },
  // The dog is lost on a rock
  {
    wide: 1.1,
    sea: true,
    draw: (n, dye, _random, hound) => {
      n.sew(blob([-0.44, 0.06], [-0.36, -0.16], [-0.12, -0.3], [0.16, -0.3], [0.32, -0.12], [0.44, 0.06]), n.wool(dye), 0.3);
      n.stem(curve([[-0.2, -0.02], [-0.06, -0.16], [0.08, -0.04]]), n.look.linen, 0.9);
      dog(n, 0.02, -0.28, 0.52, hound, 'sit');
      for (const r of [0.05, 0.11, 0.17]) n.stem(range(5, (i): Dot => [0.25 + Math.cos(-0.75 + i * 0.22) * r, -0.64 + Math.sin(-0.75 + i * 0.22) * r]), n.wool(dye + 2), 1.1);
      fish(n, -0.4, -0.58, 0.18, dye + 2);
      gull(n, -0.18, -0.84, 0.15, dye + 3);
    },
  },
  // Riders on land
  {
    wide: 1.85,
    draw: (n, dye) => {
      for (const [x, k, s] of [[-0.46, 0, 0.5], [0.44, 2, 1]]) {
        horse(n, x, 0, 0.66, dye + k, s, dye + k + 1);
        person(n, x - 0.03, -0.16, 0.56, { tunic: dye + k + 3, hose: dye + k + 1, head: k ? 'helmet' : 'hood', hands: [[0.34, -0.54], [0.24, -0.88]], feet: [[0.2, -0.06], [0.1, -0.1]], cloak: dye + k + 2 });
      }
      n.stem([[0.55, -0.4], [0.55, -0.93]], n.wool(dye + 1), 1.3);
      n.sew([[0.55, -0.94], [0.55, -0.77], [0.3, -0.8], [0.4, -0.85], [0.28, -0.91]], n.wool(dye + 3), 0.1, 0.8);
    },
  },
  // They look for the dog
  {
    wide: 1.3,
    draw: (n, dye) => {
      tree(n, 0.38, 0, 0.84, dye + 1);
      person(n, -0.32, 0, 0.62, { tunic: dye, hose: dye + 2, hands: [[0.14, -0.88], [-0.22, -0.5]], cloak: dye + 1, feet: [[0.18, 0], [-0.14, 0]] });
      person(n, 0.04, 0, 0.6, { tunic: dye + 3, hose: dye + 1, head: 'long', long: true, hands: [[0.38, -0.78], [0.24, -0.5]] });
      for (const [i, x] of [-0.56, -0.48, -0.4].entries()) n.knot(x, 0.03 + (i % 2) * 0.03, 0.012);
    },
  },
  // A tower is built
  {
    wide: 1.6,
    draw: (n, dye) => {
      range(3, (i) => {
        const [r, y] = [0.62 - i * 0.1, -i * 0.075];
        n.sew([[-r, 0.03 + y], ...curve([[-r, y], [-r * 0.6, y - 0.1], [0, y - 0.13], [r * 0.6, y - 0.1], [r, y]], false, 3), [r, 0.03 + y]], n.wool(dye + i), 0, 0.9);
      });
      const wall: Dot[] = [[-0.24, -0.26], [-0.21, -0.72], ...range(5, (i): Dot[] => [[-0.28 + i * 0.12, -0.72], [-0.28 + i * 0.12, -0.84], [-0.21 + i * 0.12, -0.84], [-0.21 + i * 0.12, -0.72]]).flat(), [0.21, -0.72], [0.24, -0.26]];
      person(n, 0.0, -0.53, 0.4, { half: true, tunic: dye + 1, head: 'hood', hands: [[0.4, -0.7], [0.3, -0.6]] });
      n.sew(wall, n.wool(dye + 3), 0);
      range(4, (row) => range(3, (i) => n.stem([[-0.17 + i * 0.13 + (row % 2) * 0.05, -0.34 - row * 0.1], [-0.09 + i * 0.13 + (row % 2) * 0.05, -0.34 - row * 0.1]], n.look.linen, 0.9)));
      n.open([[-0.06, -0.27], [-0.06, -0.42], [0, -0.48], [0.06, -0.42], [0.06, -0.27]], 0.8);
      for (const x of [0.33, 0.44]) n.stem([[x + 0.12, 0], [x - 0.09, -0.74]], n.wool(dye + 1), 1.2);
      range(6, (i) => n.stem([[0.43 - i * 0.034, -0.08 - i * 0.12], [0.53 - i * 0.034, -0.08 - i * 0.12]], n.wool(dye + 1), 1));
      person(n, 0.4, -0.2, 0.52, { tunic: dye, hose: dye + 2, hands: [[0.26, -0.86], [0.3, -0.64]], feet: [[0.1, 0], [-0.08, 0.14]] }, -1);
      person(n, -0.66, 0, 0.6, { tunic: dye + 2, hose: dye + 1, hands: [[0.36, -0.54], [0.32, -0.48]], lean: 0.1 });
      n.sew(box(-0.46, -0.4, 0.14, 0.11), n.wool(dye + 1), 0.2, 0.8);
    },
  },
  // The feast
  {
    wide: 1.9,
    draw: (n, dye, _random, hound) => {
      const guests: readonly (readonly [number, Person])[] = [
        [-0.66, { tunic: dye + 1, head: 'hood', hands: [[0.3, -0.62], [0.24, -0.5]] }],
        [-0.36, { tunic: dye + 2, head: 'long', hands: [[0.28, -0.8], [0.2, -0.5]] }],
        [-0.02, { tunic: dye, cloak: dye + 3, head: 'crown', hands: [[0.32, -0.78], [-0.24, -0.56]] }],
        [0.34, { tunic: dye + 3, head: 'hair', hands: [[0.28, -0.58], [0.2, -0.5]] }],
      ];
      for (const [x, who] of guests) person(n, x, 0.0, 0.7, { ...who, half: true });
      n.stem(curve([[-0.18, -0.6], [-0.1, -0.66], [-0.06, -0.76]]), n.wool(dye + 3), 2);
      n.sew(limb([[0.2, -0.56], [0.3, -0.62], [0.34, -0.74]], [0.03, 0.05, 0.08]), n.wool(dye + 1), 1, 0.7);
      n.sew([[-0.86, -0.4], [0.68, -0.4], [0.7, -0.33], [-0.88, -0.33]], n.wool(dye + 1), 0);
      const cloth: Dot[] = [[-0.82, -0.33], [0.64, -0.33], ...range(9, (i): Dot => [0.64 - i * 0.1825, i % 2 ? -0.13 : -0.19])];
      n.sew(cloth, n.wool(dye + 2), Math.PI / 2);
      n.stem([[-0.8, -0.28], [0.62, -0.28]], n.look.linen, 1);
      for (const x of [-0.72, 0.54]) n.sew(limb([[x, -0.16], [x, 0]], [0.06, 0.05]), n.wool(dye + 1), 1.5, 0.8);
      const bowl = (x: number, wool: number) => n.sew([[x - 0.09, -0.48], [x + 0.09, -0.48], [x + 0.05, -0.4], [x - 0.05, -0.4]], n.wool(wool), 0, 0.8);
      bowl(-0.52, dye + 3);
      bowl(0.46, dye);
      for (const x of [-0.56, -0.48, 0.42, 0.5]) n.sew(oval(x, -0.5, 0.034), n.wool(dye + 1), 0.4, 0.7);
      fish(n, -0.16, -0.44, 0.17, dye + 1);
      n.sew(blob([0.06, -0.41], [0.08, -0.5], [0.18, -0.53], [0.27, -0.49], [0.28, -0.41]), n.wool(dye + 3), 0.3, 0.8);
      n.stem([[0.27, -0.46], [0.34, -0.51]], n.look.dark, 1.2);
      person(n, 0.86, 0, 0.6, { tunic: dye + 1, hose: dye + 2, hands: [[0.38, -0.68], [0.34, -0.6]] }, -1);
      n.sew([[0.56, -0.47], [0.7, -0.47], [0.66, -0.4], [0.6, -0.4]], n.wool(dye + 3), 0, 0.7);
      dog(n, -0.12, 0, 0.27, hound, 'run');
    },
  },
  // The dog is found
  {
    wide: 1.4,
    draw: (n, dye, _random, hound) => {
      dog(n, -0.12, -0.12, 0.56, hound, 'run');
      person(n, 0.42, 0, 0.62, { tunic: dye, hose: dye + 2, hands: [[0.46, -0.66], [0.4, -0.8]], feet: [[0.2, 0], [-0.12, 0]], cloak: dye + 3 }, -1);
      person(n, -0.56, 0, 0.56, { tunic: dye + 2, hose: dye + 3, head: 'long', long: true, hands: [[0.2, -1.08], [-0.24, -1.04]] });
      const p = n.at(-0.02, -0.76, 0.13);
      p.sew(blob([0, 0.75], [-0.75, 0.0], [-0.72, -0.5], [-0.3, -0.62], [0, -0.28], [0.3, -0.62], [0.72, -0.5], [0.75, 0.0]), p.wool(dye + 3), 0.8, 0.9);
    },
  },
];

function gull(n: Needle, x: number, y: number, size: number, dye: number) {
  const p = n.at(x, y, size);
  p.sew(blob([-0.6, 0.1], [0.0, -0.1], [0.5, -0.16], [0.86, 0.0], [0.5, 0.14], [0.0, 0.24]), p.wool(dye), 0.1, 0.8);
  p.sew(blob([0.2, -0.06], [0.0, -0.6], [-0.5, -1.0], [-0.42, -0.5], [-0.24, 0.0]), p.wool(dye + 1), 1.1, 0.8);
  p.sew([[-0.56, 0.02], [-1.0, -0.06], [-0.94, 0.26], [-0.56, 0.2]], p.wool(dye + 1), 0, 0.7);
  p.knot(0.6, -0.04, 0.05);
}
function fish(n: Needle, x: number, y: number, size: number, dye: number) {
  const p = n.at(x, y, size);
  p.sew(blob([-0.6, 0.0], [-0.1, -0.3], [0.5, -0.26], [0.9, 0.0], [0.5, 0.26], [-0.1, 0.28]), p.wool(dye), 0, 0.9);
  p.sew([[-0.56, 0.0], [-1.0, -0.36], [-0.86, 0.0], [-1.0, 0.36]], p.wool(dye + 1), 0.4, 0.8);
  p.stem(curve([[0.4, -0.22], [0.28, 0.0], [0.4, 0.22]], false, 3), p.look.linen, 0.8);
  p.knot(0.62, -0.06, 0.055);
}

// ── Borders ─────────────────────────────────────────────────────────────────

/** Beasts about 1 high and 1.6 wide */
const BEASTS: readonly ((n: Needle, dye: number) => void)[] = [
  // Lion with its tail over its back
  (n, dye) => {
    for (const [hip, foot] of [[0.3, 0.44], [0.18, 0.22], [-0.34, -0.46], [-0.24, -0.2]]) n.sew(limb([[hip, 0.05], [foot, 0.42]], [0.17, 0.09]), n.wool(dye), 1.4, 0.8);
    n.sew(blob([-0.5, -0.04], [-0.3, -0.2], [0.2, -0.14], [0.36, 0.0], [0.24, 0.18], [-0.2, 0.12], [-0.42, 0.2]), n.wool(dye), 0, 0.9);
    n.stem(curve([[-0.48, 0.0], [-0.72, -0.16], [-0.5, -0.4], [-0.24, -0.36]]), n.wool(dye), 1.6);
    n.sew(blob([-0.3, -0.42], [-0.16, -0.5], [-0.04, -0.36], [-0.18, -0.28]), n.wool(dye + 1), 0.4, 0.7);
    n.sew(oval(0.38, -0.2, 0.25, 0.27), n.wool(dye + 1), 1.1, 0.9);
    n.sew(blob([0.3, -0.24], [0.42, -0.36], [0.62, -0.22], [0.6, -0.08], [0.4, -0.06]), n.wool(dye), 0.1, 0.8);
    n.knot(0.47, -0.23, 0.035);
  },
  // Bird that looks back
  (n, dye) => {
    for (const x of [-0.04, 0.14]) n.stem([[x, 0.2], [x + 0.04, 0.44]], n.look.dark, 1);
    n.sew([[-0.26, -0.04], [-0.78, -0.12], [-0.72, 0.06], [-0.8, 0.2], [-0.24, 0.16]], n.wool(dye + 1), 0, 0.8);
    n.sew(blob([-0.36, 0.0], [-0.06, -0.2], [0.26, -0.14], [0.36, 0.06], [0.14, 0.26], [-0.18, 0.2]), n.wool(dye), 0, 0.9);
    n.sew(limb([[0.24, 0.0], [0.4, -0.24], [0.2, -0.42]], [0.24, 0.15, 0.12]), n.wool(dye), 1.2, 0.8);
    n.sew([[0.2, -0.5], [-0.08, -0.4], [0.18, -0.33]], n.wool(dye + 2), 0, 0.7);
    n.sew(blob([-0.2, 0.0], [0.08, -0.08], [0.2, 0.06], [-0.04, 0.16]), n.wool(dye + 2), 0.2, 0.8);
    n.knot(0.22, -0.42, 0.032);
  },
  // Winged dragon with a knotted tail
  (n, dye) => {
    n.stem(curve([[-0.1, 0.24], [-0.42, 0.34], [-0.62, 0.08], [-0.4, -0.06], [-0.34, 0.2], [-0.6, 0.38], [-0.78, 0.24]]), n.wool(dye), 2);
    n.sew(blob([-0.2, 0.3], [-0.06, 0.02], [0.2, -0.1], [0.3, 0.08], [0.14, 0.34]), n.wool(dye), 0.8, 0.9);
    n.sew(limb([[0.18, 0.02], [0.32, -0.22], [0.42, -0.3]], [0.22, 0.16, 0.16]), n.wool(dye), 1.2, 0.8);
    n.sew(blob([0.06, 0.02], [-0.18, -0.2], [-0.32, -0.5], [0.0, -0.4], [0.2, -0.14]), n.wool(dye + 1), 0.9, 0.8);
    dragonHead(n, 0.42, -0.3, 0.26, dye);
    n.stem([[0.12, 0.3], [0.2, 0.44], [0.32, 0.44]], n.look.dark, 1.2);
  },
  // Hare
  (n, dye) => {
    n.sew(blob([-0.5, 0.0], [-0.24, -0.24], [0.12, -0.12], [0.34, 0.0], [0.1, 0.18], [-0.4, 0.22]), n.wool(dye), 0, 0.9);
    n.sew(limb([[-0.38, 0.1], [-0.56, 0.24], [-0.74, 0.42]], [0.2, 0.12, 0.06]), n.wool(dye), 0.6, 0.8);
    n.sew(limb([[0.24, 0.06], [0.44, 0.22], [0.66, 0.36]], [0.14, 0.08, 0.05]), n.wool(dye), 0.6, 0.8);
    n.sew(limb([[0.38, -0.2], [0.14, -0.38], [-0.12, -0.42]], [0.07, 0.1, 0.03]), n.wool(dye + 1), 0.4, 0.8);
    n.sew(blob([0.24, -0.08], [0.34, -0.24], [0.52, -0.2], [0.62, -0.06], [0.42, 0.04]), n.wool(dye), 0.2, 0.8);
    n.sew(oval(-0.56, -0.02, 0.08), n.look.linen, 0, 0.7);
    n.knot(0.46, -0.13, 0.032);
  },
  // Two fish, head to tail
  (n, dye) => {
    fish(n, 0.02, -0.18, 0.5, dye);
    const p = n.at(-0.02, 0.22, 0.5, -1);
    fish(p, 0, 0, 1, dye + 2);
  },
];

const sprig = (n: Needle, dye: number) => {
  n.stem(curve([[0, 0.44], [0.08, 0.1], [0, -0.3]]), n.wool(dye), 1.4);
  for (const [x, y, angle] of [[0.05, 0.16, -0.5], [0.04, 0.12, -2.6], [0.03, -0.1, -0.7], [0.02, -0.14, -2.4], [0, -0.26, -1.57]]) {
    const p = n.at(x, y, 0.3, 1, angle);
    p.sew(blob([0, 0], [0.4, 0.24], [0.95, 0], [0.4, -0.24]), p.wool(dye + 1), 0, 0.7);
  }
};

// scheme-mode: semantic — bg is the linen, the strongest foreground sews all outlines, the others are wool
export const embroideredSagaCloth: PatternGenerator = {
  name: 'embroidered-saga-cloth',
  displayName: 'Embroidered Saga Cloth',
  description:
    'A long linen cloth tells a journey in wool stitches: a hall, felled trees, a dragon ship, a comet, a sea serpent, riders, a tower, a feast and a lost dog, between borders full of beasts. Norman and Viking embroidery, tapestry, medieval.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bandHeight = getParam(options, paramDefs, 'bandHeight');
    const story = getParam(options, paramDefs, 'story');
    const borders = getParam(options, paramDefs, 'borders');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const look = lookOf(bg, fgColors);
    const { width, height } = enterVisibleFrame(ctx, options);

    const wanted = (Math.min(width, height) * 0.44 * bandHeight) / granularity ** 0.8;
    const rows = Math.max(1, Math.round(height / wanted));
    const strip = height / rows;
    // Only whole bands fit, so the borders give way to the story or take its room.
    const edge = strip * Math.min(0.26, Math.max(0.05, mix(0.07, 0.17, borders) + (1 - wanted / strip) * 0.16));
    const main = strip - edge * 2;
    const thread = Math.max(1.5, Math.min(4.6, main * 0.0155));

    // ── Linen: warp and weft
    const weave = Math.max(2.4, thread * 0.95);
    ctx.lineCap = 'butt';
    for (const [tone, width2, offset] of [[withAlpha(look.dark, 0.09), weave * 0.34, 0], [withAlpha(look.night ? look.dark : '#ffffff', look.night ? 0.05 : 0.35), weave * 0.3, 0.5]] as const) {
      ctx.strokeStyle = tone;
      ctx.lineWidth = width2;
      ctx.beginPath();
      for (let x = offset * weave; x < width; x += weave) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      }
      for (let y = offset * weave; y < height; y += weave) {
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();
    }

    const root = new Needle(ctx, look, thread);
    const start = Math.floor(whole() * SCENES.length);
    const dyes = Math.floor(whole() * 12);
    const skips = Array.from({ length: SCENES.length }, () => whole());
    const beastShift = Math.floor(whole() * BEASTS.length);
    let next = start;
    let chapter = 0;
    let starts: number[] = [];
    const long = width / main;

    for (let row = 0; row < rows; row++) {
      const y0 = row * strip;
      // ── The scenes that fit this band, in the order of the story
      const chosen: { scene: Scene; index: number }[] = [];
      let used = 0;
      for (let tries = 0; tries < SCENES.length * 4; tries++) {
        const index = mod(next, SCENES.length);
        const scene = SCENES[index];
        // A short story leaves scenes out, the same ones in every band.
        if (skips[index] > 0.25 + 0.75 * story && chosen.length > 0) {
          next++;
          continue;
        }
        // When the whole story fits one band, the next one begins somewhere else.
        if (chosen.length === 0) {
          if (starts.includes(index) && tries < SCENES.length) {
            next += 5;
            continue;
          }
          starts = [index, ...starts].slice(0, 3);
        }
        if (used + scene.wide * SCALE * 0.86 > long && chosen.length > 0) break;
        chosen.push({ scene, index });
        used += scene.wide * SCALE;
        next++;
      }
      const stretch = Math.min(1.3, long / used);
      const gap = Math.max(0, long - used * stretch) / chosen.length;
      const size = SCALE * Math.min(1, stretch);
      let x = 0;
      const foot = y0 + edge + main * 0.885;
      const placed = chosen.map(({ scene, index }, i) => {
        const wide = scene.wide * SCALE * stretch + gap;
        const spot = { scene, from: x, wide, dye: dyes + index + i + chapter, random: place(1, row, i) };
        x += wide;
        return spot;
      });
      chapter += chosen.length;
      const strand = root.at(0, foot, main);
      for (const { scene, from, wide, dye, random } of placed) {
        if (scene.sea) waves(strand, from, from + wide, dyes);
        else ground(strand, from, from + wide, dyes + 1);
        scene.draw(root.at((from + wide / 2) * main, foot, main * size, 1, 0, 0), dye, random, dyes + 2);
        const spare = wide - scene.wide * SCALE;
        if (spare > 0.34 && main > 60) {
          if (scene.sea) gull(strand, from + 0.12 + spare * 0.1, -0.5, 0.12, dye + 2);
          else tree(strand, from + spare * 0.12 + 0.06, 0, Math.min(0.5, spare * 0.7), dye + 2);
        }
        if (scene.sea) {
          strand.stem(range(Math.round(wide * 14) + 1, (i): Dot => [from + (i / Math.round(wide * 14)) * wide, 0.035 + (i % 2 ? 0.018 : -0.018)]), strand.wool(dyes + 1), 1.3);
        }
      }

      // ── Borders
      for (const top of [true, false]) {
        const yMid = top ? y0 + edge / 2 : y0 + strip - edge / 2;
        const line = top ? y0 + edge : y0 + strip - edge;
        root.stem([[-9, line], [width + 9, line]], look.dark, 1.2);
        root.stem([[-9, line + (top ? -1 : 1) * thread * 1.6], [width + 9, line + (top ? -1 : 1) * thread * 1.6]], look.wools[mod(dyes + 1, look.wools.length)], 0.9);
        const tall = edge * 0.8;
        const cell = tall * 1.55;
        const count = Math.max(2, Math.round(width / cell / 2) * 2);
        const wide = width / count;
        for (let i = 0; i < count; i++) {
          const random = place(2, row * 2 + (top ? 0 : 1), i);
          const [roll, dye] = [random(), Math.floor(random() * 12)];
          const flip = i % 2 ? -1 : 1;
          const n = root.at((i + 0.5) * wide, yMid + (top ? -1 : 1) * thread * 0.4, tall * 0.86, flip, 0, 0);
          if (tall < 13) {
            n.sew(oval(0, 0, 0.42, 0.3), n.wool(dye), 0, 0.8);
          } else if (mod(i >> 1, 3) === 2 || roll > 0.35 + borders) {
            for (const sx of [-0.4, 0.4]) sprig(n.at(sx, 0, 1), dye);
          } else {
            // Beasts come in pairs that face each other.
            BEASTS[mod((i >> 1) + beastShift + row * 2 + (top ? 0 : 3), BEASTS.length)](n, dyes + (i >> 1));
          }
          const slope = (i % 2 ? 1 : -1) * tall * 0.2;
          root.stem([[(i + 1) * wide - slope, yMid - tall * 0.5], [(i + 1) * wide + slope, yMid + tall * 0.5]], look.wools[mod(dyes + i, look.wools.length)], 1.4);
        }
      }
    }
    ctx.restore();
  },
};
