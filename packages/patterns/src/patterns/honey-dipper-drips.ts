import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dripWidth', label: 'Width of the Honey Stream', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'folds', label: 'Folds where it Lands', min: 0.25, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'bees', label: 'Happy Bees', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (c: Ctx) => void;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function fill(ctx: Ctx, color: string, trace: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
}
function stroke(ctx: Ctx, color: string, width: number, trace: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (c) => {
  c.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};
const slab = (x: number, y: number, w: number, h: number, r: number): Trace => (c) => c.roundRect(x, y, w, h, r);
/** Segments with 2, 4 or 6 numbers: a line, a quadratic or a cubic curve. */
const path = (start: Dot, ...segments: readonly (readonly number[])[]): Trace => (c) => {
  c.moveTo(...start);
  for (const s of segments) {
    if (s.length === 6) c.bezierCurveTo(s[0], s[1], s[2], s[3], s[4], s[5]);
    else if (s.length === 4) c.quadraticCurveTo(s[0], s[1], s[2], s[3]);
    else c.lineTo(s[0], s[1]);
  }
};
const closed = (...args: Parameters<typeof path>): Trace => (c) => {
  path(...args)(c);
  c.closePath();
};
function at(ctx: Ctx, x: number, y: number, turn: number, size: number, draw: () => void, flip = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size * flip, size);
  draw();
  ctx.restore();
}
function within(ctx: Ctx, trace: Trace, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.clip();
  draw();
  ctx.restore();
}

// ── Colour ──────────────────────────────────────────────────────────────────

/** Lightest, darkest and the hues between. With one hue or none, `role` answers with a tone instead. */
function readPalette(bg: string, fgColors: readonly string[]) {
  const all = [bg, ...fgColors];
  const depth = (color: string) => contrastRatio(color, '#000000');
  const dark = all.reduce((best, color) => (depth(color) < depth(best) ? color : best));
  const light = all.reduce((best, color) => (depth(color) > depth(best) ? color : best));
  const hues = withoutColor(withoutColor(all, dark), light);
  const strong = hues.map((color) => hexToRgb(color)).filter((rgb) => Math.max(...rgb) - Math.min(...rgb) >= 40).map((rgb) => rgbToHsl(...rgb).h);
  const single = strong.length === 0 || strong.every((h) => Math.abs(((h - strong[0] + 540) % 360) - 180) < 28);
  const night = depth(bg) < 4.5;
  /** Colour nearest to a hue, or the tone from 0 (lightest) to 1 (darkest) */
  const role = (hue: number, tone: number) => (single ? lerpColor(light, dark, night ? tone * 0.86 : tone) : nearestHue(hues, hue));
  const pit = lerpColor(dark, '#000000', 0.25);
  /** Shade of a colour. Black keeps a hue rich; a single hue goes to its own dark end. */
  const deep = (color: string, share: number) => (single ? lerpColor(color, pit, Math.min(1, share * 1.15)) : lerpColor(color, '#000000', share));
  const white = lerpColor(light, '#ffffff', 0.45);
  const pale = (color: string, share: number) => lerpColor(color, white, share);
  return { dark, light, hues, single, night, role, deep, pale, white, shadow: lerpColor(dark, '#000000', 0.5) };
}
type Palette = ReturnType<typeof readPalette>;

interface Colors extends Palette {
  /** Honey from light to deep */
  honey: readonly [string, string, string, string, string];
  wood: string;
  brown: string;
  crumb: string;
  wax: string;
  stripe: string;
  bee: string;
  wing: string;
  green: string;
  red: string;
  glazes: string[];
  petals: string[];
}

/** Dipper head from its tip upwards: half width of each wooden ring */
const RINGS = [0.026, 0.047, 0.059, 0.064, 0.061, 0.052, 0.036];
const hexagon = (x: number, y: number, r: number): Trace => (c) => {
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + TAU / 12;
    if (i) c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    else c.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
  }
  c.closePath();
};

interface Landing {
  /** Where the stream meets the honey, measured from the foot of the thing */
  y: number;
  /** Radius of the coil */
  r: number;
  back: () => void;
  front: () => void;
}

class Beekeeper {
  constructor(
    readonly ctx: Ctx,
    readonly c: Colors,
    readonly px: number,
  ) {}

  wide(width: number, pixels = 0.8) {
    return Math.max(width, this.px * pixels);
  }

  bubble(x: number, y: number, r: number) {
    const { ctx, c, px } = this;
    if (r < px * 0.9) return;
    fill(ctx, withAlpha(c.honey[0], 0.42), oval(x, y, r));
    if (r < px * 2) return;
    stroke(ctx, withAlpha(c.honey[0], 0.95), this.wide(r * 0.2, 0.5), (p) => p.arc(x, y, r * 0.86, 0.3, 2.2));
    fill(ctx, c.white, oval(x - r * 0.34, y - r * 0.38, r * 0.24, r * 0.16, -0.7));
  }

  /** A run down an outside wall, with a bead at its end */
  run(x: number, y: number, len: number, w: number) {
    const { ctx, c, px } = this;
    const shape = closed([x - w * 1.9, y], [x - w * 0.8, y + w * 0.4, x - w * 0.8, y + len * 0.4, x - w * 0.8, y + len - w * 1.6], [x - w * 1.9, y + len + w * 0.9, x + w * 1.9, y + len + w * 0.9, x + w * 0.8, y + len - w * 1.6], [x + w * 0.8, y + len * 0.4, x + w * 0.8, y + w * 0.4, x + w * 1.9, y]);
    fill(ctx, c.honey[3], shape);
    if (w < px * 1.2) return;
    fill(ctx, c.honey[1], closed([x + w * 0.1, y + len + w * 0.36], [x + w * 1.1, y + len + w * 0.2, x + w * 0.9, y + len - w * 0.8, x + w * 0.5, y + len - w * 1.3], [x + w * 0.5, y + len - w * 0.4, x + w * 0.3, y + len - w * 0.1, x + w * 0.1, y + len + w * 0.36]));
    fill(ctx, c.white, oval(x - w * 0.42, y + len - w * 0.7, w * 0.17, w * 0.42, 0.1));
  }

  /** The head tip lies at the origin, the handle points up. */
  dipper(paint: string, w: number) {
    const { ctx, c, px } = this;
    const top = -0.02 - RINGS.length * 0.027;
    const light = c.pale(c.wood, 0.3);
    fill(ctx, c.wood, closed([-0.015, top + 0.03], [-0.013, -0.37], [-0.024, -0.4, -0.024, -0.44, 0, -0.45], [0.024, -0.44, 0.024, -0.4, 0.013, -0.37], [0.015, top + 0.03]));
    fill(ctx, light, slab(-0.01, -0.37, 0.007, 0.16, 0.003));
    fill(ctx, paint, slab(-0.0155, -0.36, 0.031, 0.03, 0.006));
    fill(ctx, paint, slab(-0.015, -0.32, 0.03, 0.012, 0.004));
    fill(ctx, c.deep(c.wood, 0.4), slab(-0.026, top + 0.012, 0.052, -top - 0.03, 0.01));
    RINGS.forEach((half, i) => {
      const y = -0.022 - i * 0.027;
      fill(ctx, c.deep(c.wood, 0.16), slab(-half, y - 0.009, half * 2, 0.0195, 0.0095));
      fill(ctx, c.wood, slab(-half, y - 0.0095, half * 2, 0.0145, 0.007));
      fill(ctx, light, slab(-half * 0.8, y - 0.0065, half * 0.9, 0.0042, 0.002));
    });
    // Coat of honey: over the lower rings, sagging between them
    const coat: Trace = (p) => {
      p.moveTo(-0.066, -0.115);
      for (let i = 3; i >= 0; i--) {
        const y = -0.022 - i * 0.027;
        p.quadraticCurveTo(-RINGS[i] - 0.011, y - 0.006, -RINGS[i] - 0.004, y + 0.013);
      }
      p.quadraticCurveTo(-w * 1.1, 0.008, 0, 0.016);
      p.quadraticCurveTo(w * 1.1, 0.008, RINGS[0] + 0.004, -0.009);
      for (let i = 1; i <= 4; i++) {
        const y = -0.022 - i * 0.027;
        p.quadraticCurveTo(RINGS[i] + 0.011, y + 0.008, RINGS[i] + 0.004, y - 0.013);
      }
      p.bezierCurveTo(0.05, -0.16, 0.042, -0.108, 0.02, -0.112);
      p.bezierCurveTo(0.006, -0.118, 0.008, -0.142, -0.012, -0.142);
      p.bezierCurveTo(-0.034, -0.142, -0.026, -0.104, -0.044, -0.104);
      p.bezierCurveTo(-0.056, -0.104, -0.056, -0.13, -0.066, -0.115);
      p.closePath();
    };
    fill(ctx, withAlpha(c.honey[3], 0.8), coat);
    within(ctx, coat, () => {
      for (let i = 0; i < 4; i++) fill(ctx, withAlpha(c.honey[1], 0.55), slab(-RINGS[i] * 0.86, -0.0285 - i * 0.027, RINGS[i] * 1.72, 0.008, 0.004));
      stroke(ctx, c.honey[0], this.wide(0.007, 0.5), coat);
    });
    if (px < 0.012) {
      ctx.lineCap = 'round';
      stroke(ctx, c.white, 0.008, path([-0.045, -0.092], [-0.05, -0.07, -0.042, -0.05]));
    }
  }

  /** Falls from (0, 0) to (0, len): broad at first, then thinner, swaying just before it lands. */
  stream(len: number, w: number, sway: number) {
    const { ctx, c, px } = this;
    const n = 54;
    const mid = (t: number) => Math.sin(t * t * 9 + sway * 6) * 0.004 + Math.max(0, t - 0.72) ** 2 * Math.sin(t * 46 + sway * 9) * 0.22;
    // The top is a round drop that swells out of the dipper.
    const half = (t: number) => Math.max(px * 0.8, w * (0.26 + 0.98 * (1 - t) ** 4.2) * (1 + 0.1 * Math.sin(t * 13 + sway * 7) * (1 - t))) * Math.sqrt(Math.max(0, 1 - Math.max(0, 1 - t / 0.075) ** 2));
    const shape = (share: number, shift = 0): Trace => (p) => {
      for (let i = 0; i <= n; i++) p.lineTo(mid(i / n) + (shift - share) * half(i / n), (i / n) * len);
      for (let i = n; i >= 0; i--) p.lineTo(mid(i / n) + (shift + share) * half(i / n), (i / n) * len);
      p.closePath();
    };
    fill(ctx, c.honey[1], shape(1));
    fill(ctx, c.honey[0], shape(0.8, -0.06));
    fill(ctx, c.honey[2], shape(0.66));
    fill(ctx, c.honey[3], shape(0.4, 0.1));
    if (w * 0.3 > px) fill(ctx, c.white, (p) => {
      for (let i = 4; i <= n * 0.62; i++) p.lineTo(mid(i / n) - half(i / n) * 0.52, (i / n) * len);
      for (let i = Math.floor(n * 0.62); i >= 4; i--) p.lineTo(mid(i / n) - half(i / n) * (0.52 - 0.17 * Math.sin((i / n / 0.62) * Math.PI)), (i / n) * len);
      p.closePath();
    });
    this.bubble(half(0.1) * 0.2, len * 0.1, w * 0.24);
    this.bubble(mid(0.25) + half(0.25) * 0.1, len * 0.23, w * 0.15);
  }

  /** The stream laid in loops on top of each other, widest below */
  coil(r: number, count: number, thick: number, seed: number) {
    const { ctx, c } = this;
    const step = thick * 0.74;
    ctx.lineCap = 'round';
    for (let i = 0; i < count; i++) {
      const t = i / count;
      const rx = r * (1 - t * 0.78);
      const ry = rx * 0.32;
      const x = (i % 2 ? 1 : -1) * r * 0.09 * (1 - t) + Math.sin(seed * 9 + i) * r * 0.05;
      const y = -i * step - ry * 0.3;
      const wire = thick * (1 - t * 0.34);
      const tone = i % 2 ? c.honey[2] : lerpColor(c.honey[2], c.honey[3], 0.4);
      stroke(ctx, c.honey[4], this.wide(wire * 1.14), oval(x, y + wire * 0.13, rx, ry));
      stroke(ctx, tone, this.wide(wire), oval(x, y, rx, ry));
      fill(ctx, c.honey[3], oval(x, y, Math.max(0.001, rx - wire * 0.4), Math.max(0.001, ry - wire * 0.3)));
      stroke(ctx, c.honey[1], this.wide(wire * 0.3, 0.6), (p) => p.ellipse(x, y + wire * 0.16, rx, ry, 0, 0.25, 1.5));
      stroke(ctx, c.honey[0], this.wide(wire * 0.26, 0.6), (p) => p.ellipse(x, y - wire * 0.1, rx, ry, 0, 1.75, 2.8));
      if (wire > this.px * 5) stroke(ctx, c.white, wire * 0.15, (p) => p.ellipse(x, y - wire * 0.12, rx, ry, 0, 2.05, 2.45));
    }
    return count * step;
  }

  /** Pool with a lobed edge */
  pool(x: number, y: number, rx: number, ry: number, seed: number) {
    const { ctx, c } = this;
    const edge = (grow: number, drop: number): Trace => (p) => {
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * TAU;
        const d = 1 + 0.07 * Math.sin(a * 3 + seed * 20) + 0.05 * Math.sin(a * 5 + seed * 50);
        const [px, py] = [x + Math.cos(a) * rx * d * grow, y + Math.sin(a) * ry * d * grow + drop];
        if (i) p.lineTo(px, py);
        else p.moveTo(px, py);
      }
      p.closePath();
    };
    fill(ctx, c.honey[4], edge(1, ry * 0.18));
    fill(ctx, c.honey[1], edge(1, 0));
    fill(ctx, c.honey[2], edge(0.93, ry * 0.03));
    fill(ctx, c.honey[3], edge(0.66, ry * 0.1));
    ctx.lineCap = 'round';
    stroke(ctx, c.white, this.wide(rx * 0.05, 0.6), (p) => p.ellipse(x, y, rx * 0.78, ry * 0.76, 0, 3.5, 4.2));
  }

  bee(size: number, own: Rand, flip: number, holds: 'nothing' | 'pail' | 'flower') {
    const { ctx, c, px } = this;
    const [wave, cheek, prop] = rolls(own, 3);
    at(ctx, 0, 0, (wave - 0.5) * 0.4, size, () => {
      const k = px / size;
      // Wings behind, body, then the near wing
      for (const [x, turn, s] of [[0.02, -0.5, 1], [0.26, 0.16, 0.84]] as const) {
        at(ctx, x, -0.42, turn, s, () => {
          fill(ctx, withAlpha(c.wing, 0.9), closed([0, 0.06], [-0.46, -0.24, -0.4, -0.94, 0, -0.96], [0.4, -0.94, 0.34, -0.24, 0, 0.06]));
          if (k < 0.12) stroke(ctx, withAlpha(c.stripe, 0.35), Math.max(0.035, k * 0.5), path([0, -0.06], [-0.06, -0.4, -0.04, -0.6, 0.02, -0.74]));
        });
      }
      const body = oval(0.1, 0, 0.78, 0.53);
      ctx.lineCap = 'round';
      fill(ctx, c.stripe, closed([0.8, -0.12], [1.12, 0.02], [0.8, 0.16]));
      fill(ctx, c.bee, body);
      within(ctx, body, () => {
        for (const x of [0.12, 0.5]) fill(ctx, c.stripe, closed([x, -0.7], [x + 0.13, 0, x, 0.7], [x + 0.2, 0.7], [x + 0.35, 0, x + 0.2, -0.7]));
        fill(ctx, withAlpha(c.white, 0.55), oval(-0.05, -0.34, 0.3, 0.1, -0.1));
      });
      fill(ctx, c.bee, oval(-0.56, -0.06, 0.4));
      stroke(ctx, c.stripe, Math.max(0.06, k * 0.6), (p) => {
        p.moveTo(-0.68, -0.42);
        p.quadraticCurveTo(-0.74, -0.7, -0.94, -0.72);
        p.moveTo(-0.46, -0.44);
        p.quadraticCurveTo(-0.42, -0.72, -0.6, -0.82);
      });
      fill(ctx, c.stripe, (p) => {
        for (const [x, y] of [[-0.95, -0.72], [-0.62, -0.83]]) {
          p.moveTo(x + 0.075, y);
          p.arc(x, y, 0.075, 0, TAU);
        }
        for (const x of [-0.74, -0.46]) {
          p.moveTo(x + 0.062, -0.1);
          p.ellipse(x, -0.1, 0.062, 0.085, 0, 0, TAU);
        }
      });
      if (k < 0.14) {
        fill(ctx, withAlpha(c.red, 0.5), oval(-0.84, 0.06, 0.075, 0.05));
        fill(ctx, withAlpha(c.red, 0.5), oval(-0.36, 0.06, 0.075, 0.05));
        fill(ctx, c.white, oval(-0.72, -0.13, 0.024));
        fill(ctx, c.white, oval(-0.44, -0.13, 0.024));
        stroke(ctx, c.stripe, 0.05, (p) => p.arc(-0.6, 0.02, 0.11, 0.3, Math.PI - 0.3));
      }
      stroke(ctx, c.stripe, Math.max(0.055, k * 0.6), (p) => {
        p.moveTo(-0.1, 0.46);
        p.lineTo(-0.16, 0.66);
        p.moveTo(0.22, 0.5);
        p.lineTo(0.18, 0.7);
      });
      if (holds === 'pail') {
        const tin = pick(c.glazes, prop);
        stroke(ctx, c.stripe, 0.045, path([-0.42, 0.98], [-0.42, 0.5, 0.1, 0.5, 0.1, 0.98]));
        fill(ctx, tin, closed([-0.48, 0.96], [0.16, 0.96], [0.08, 1.46], [-0.4, 1.46]));
        fill(ctx, c.honey[2], oval(-0.16, 0.96, 0.32, 0.1));
        fill(ctx, c.honey[3], closed([-0.3, 1.0], [-0.3, 1.2], [-0.27, 1.27, -0.2, 1.27, -0.18, 1.2], [-0.18, 1.02]));
        fill(ctx, c.honey[0], oval(-0.22, 0.94, 0.12, 0.03));
      } else if (holds === 'flower') {
        stroke(ctx, c.green, 0.055, path([-0.16, 0.64], [-0.5, 0.9, -0.66, 1.2]));
        this.blossom(-0.68, 1.24, 0.24, pick(c.petals, prop), cheek);
      }
    }, flip);
  }

  blossom(x: number, y: number, r: number, color: string, seed: number) {
    const { ctx, c } = this;
    const n = seed < 0.5 ? 6 : 9;
    fill(ctx, color, (p) => {
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU + seed * 5;
        const [px, py] = [x + Math.cos(a) * r * 0.6, y + Math.sin(a) * r * 0.6];
        p.moveTo(px + Math.cos(a) * r * 0.42, py + Math.sin(a) * r * 0.42);
        p.ellipse(px, py, r * 0.42, n === 6 ? r * 0.32 : r * 0.2, a, 0, TAU);
      }
    });
    fill(ctx, contrastingColor(color, [c.honey[2], c.brown], 1.35), oval(x, y, r * 0.3));
    fill(ctx, withAlpha(c.white, 0.6), oval(x - r * 0.08, y - r * 0.1, r * 0.11, r * 0.07));
  }

  sprig(size: number, color: string, turn: number) {
    const { ctx, c } = this;
    at(ctx, 0, 0, turn, size, () => {
      ctx.lineCap = 'round';
      stroke(ctx, c.green, 0.075, path([0.04, 1], [-0.1, 0.4, 0.08, 0, 0, -0.7]));
      for (const dir of [-1, 1]) fill(ctx, c.green, closed([0, 0.62], [dir * 0.16, 0.24, dir * 0.42, 0.16, dir * 0.5, 0.2], [dir * 0.46, 0.44, dir * 0.24, 0.62, 0, 0.62]));
      for (let i = 0; i < 5; i++) {
        const y = 0.12 - i * 0.24;
        const w = 0.2 - i * 0.018;
        for (const dir of [-1, 1]) fill(ctx, i % 2 ? color : c.pale(color, 0.22), oval(dir * w * 0.8, y, w * 0.74, w * 0.52, dir * -0.6));
        fill(ctx, i % 2 ? c.pale(color, 0.22) : color, oval(0, y - 0.09, w * 0.5, w * 0.62));
      }
    });
  }

  /** Piece of comb, seen from the front, with cells open, full or closed with wax */
  comb(shape: Trace, box: readonly [number, number, number, number], cell: number, own: Rand) {
    const { ctx, c, px } = this;
    const [x0, y0, x1, y1] = box;
    ctx.save();
    ctx.translate(0.007, 0.013);
    fill(ctx, c.honey[4], shape);
    ctx.restore();
    fill(ctx, c.wax, shape);
    const full = rolls(own, 60);
    if (cell > px * 3) within(ctx, shape, () => {
      const [w, h] = [cell * Math.sqrt(3), cell * 1.5];
      let i = 0;
      for (let row = 0; y0 + row * h < y1 + h; row++) {
        for (let col = 0; x0 + (col + (row & 1) * 0.5) * w < x1 + w; col++) {
          const [x, y] = [x0 + (col + (row & 1) * 0.5) * w, y0 + row * h];
          const roll = full[i++ % full.length];
          const inner = cell * 0.82;
          if (roll < 0.62) {
            fill(ctx, c.honey[4], hexagon(x, y, inner));
            fill(ctx, c.honey[3], hexagon(x + inner * 0.04, y + inner * 0.08, inner * 0.88));
            fill(ctx, c.honey[2], closed([x - inner * 0.5, y + inner * 0.42], [x, y + inner * 0.1, x + inner * 0.6, y + inner * 0.3], [x, y + inner * 0.92]));
            fill(ctx, c.honey[0], oval(x - inner * 0.28, y - inner * 0.34, inner * 0.2, inner * 0.12, -0.6));
          } else if (roll < 0.82) {
            fill(ctx, c.honey[1], hexagon(x, y, inner));
            fill(ctx, c.honey[0], oval(x - inner * 0.1, y - inner * 0.12, inner * 0.46, inner * 0.4));
          } else {
            fill(ctx, c.deep(c.honey[4], 0.3), hexagon(x, y, inner));
            fill(ctx, c.honey[4], hexagon(x + inner * 0.08, y + inner * 0.14, inner * 0.8));
          }
        }
      }
    });
    else within(ctx, shape, () => fill(ctx, c.honey[2], (p) => p.rect(x0, y0 + (y1 - y0) * 0.3, x1 - x0, y1 - y0)));
  }

  /** What stands below: foot at (0, 0) */
  landing(kind: number, own: Rand): Landing {
    const { ctx, c, px } = this;
    const [a, b, d, e] = rolls(own, 4);
    const spots = rolls(own, 40);
    const glaze = pick(c.glazes, a);
    const trim = contrastingColor(glaze, [c.white, c.honey[1], c.dark], 1.5);
    const shade = (w: number) => fill(ctx, withAlpha(c.shadow, c.night ? 0.45 : 0.18), oval(0.016, 0.004, w, w * 0.16));
    if (kind === 0) {
      // Glass jar
      const [w, h] = [0.128, 0.275];
      const body: Trace = closed([-w * 0.78, -h], [-w * 0.78, -h * 0.94, -w, -h * 0.94, -w, -h * 0.8], [-w, -0.03], [-w, 0, -w * 0.86, 0.006, -w * 0.7, 0.008], [w * 0.7, 0.008], [w * 0.86, 0.006, w, 0, w, -0.03], [w, -h * 0.8], [w, -h * 0.94, w * 0.78, -h * 0.94, w * 0.78, -h]);
      const level = -h * 0.76;
      return {
        y: level,
        r: 0.06,
        back: () => {
          shade(w * 1.2);
          fill(ctx, withAlpha(c.wing, c.night ? 0.24 : 0.6), body);
          stroke(ctx, withAlpha(c.white, 0.8), this.wide(0.009), oval(0, -h, w * 0.78, 0.024));
          within(ctx, body, () => {
            const g = ctx.createLinearGradient(0, level, 0, 0);
            g.addColorStop(0, c.honey[1]);
            g.addColorStop(0.35, c.honey[2]);
            g.addColorStop(1, c.honey[3]);
            ctx.fillStyle = g;
            ctx.fillRect(-w, level, w * 2, -level + 0.02);
            // The ribbon sinks on in folds before it melts away
            ctx.lineCap = 'round';
            stroke(ctx, withAlpha(c.honey[0], 0.75), this.wide(0.013), (p) => {
              p.moveTo(0, level);
              for (let i = 0; i < 5; i++) {
                const y = level + 0.016 + i * 0.019;
                const s = (i % 2 ? 1 : -1) * (0.066 - i * 0.008);
                p.bezierCurveTo(s * 1.1, y - 0.006, s * 1.1, y + 0.016, 0, y + 0.012);
              }
            });
            for (let i = 0; i < 9; i++) this.bubble((spots[i] - 0.5) * w * 1.7, level + 0.05 + spots[i + 10] * -level * 0.72, 0.005 + spots[i + 20] ** 2 * 0.013);
          });
          fill(ctx, c.honey[0], oval(0, level, w * 0.97, 0.03));
          fill(ctx, c.honey[2], oval(0, level + 0.003, w * 0.87, 0.024));
        },
        front: () => {
          // Label with a hexagon and a bee's flight, no words
          fill(ctx, c.white, slab(-w * 0.6, -h * 0.47, w * 1.2, h * 0.3, 0.012));
          stroke(ctx, glaze, this.wide(0.005, 0.6), slab(-w * 0.52, -h * 0.44, w * 1.04, h * 0.24, 0.008));
          fill(ctx, c.honey[2], hexagon(0, -h * 0.32, 0.026));
          fill(ctx, c.honey[4], hexagon(0, -h * 0.32, 0.013));
          stroke(ctx, withAlpha(c.white, 0.85), this.wide(0.01), path([-w * 0.84, -h * 0.78], [-w * 0.84, -h * 0.5]));
          stroke(ctx, withAlpha(c.white, 0.7), this.wide(0.008), path([w * 0.86, -h * 0.3], [w * 0.86, -h * 0.1]));
          stroke(ctx, withAlpha(c.wing, 0.9), this.wide(0.008), (p) => p.ellipse(0, -h, w * 0.78, 0.024, 0, 0.1, Math.PI - 0.1));
          stroke(ctx, glaze, this.wide(0.011), (p) => {
            p.moveTo(-w * 0.86, -h * 0.9);
            p.quadraticCurveTo(0, -h * 0.82, w * 0.86, -h * 0.9);
          });
          if (b < 0.7) this.run(-w * 0.44 + d * w * 0.9, -h + 0.018, 0.06 + e * 0.06, 0.0085);
        },
      };
    }
    if (kind === 1) {
      // Honey pot, brimming
      const [w, h] = [0.135, 0.235];
      const body: Trace = closed([-w * 0.7, -h], [-w * 1.24, -h * 0.72, -w * 1.2, -h * 0.12, -w * 0.62, 0], [w * 0.62, 0], [w * 1.2, -h * 0.12, w * 1.24, -h * 0.72, w * 0.7, -h]);
      return {
        y: -h - 0.004,
        r: 0.062,
        back: () => {
          shade(w * 1.24);
          fill(ctx, c.deep(glaze, 0.16), body);
          within(ctx, body, () => {
            ctx.save();
            ctx.translate(-0.016, -0.004);
            fill(ctx, glaze, body);
            ctx.restore();
            const row = -h * 0.46;
            for (let i = -3; i <= 3; i++) fill(ctx, trim, hexagon(i * 0.052, row + (Math.abs(i) > 1 ? -0.006 : 0), 0.019));
            stroke(ctx, trim, this.wide(0.006), (p) => {
              for (const y of [row - 0.04, row + 0.04]) {
                p.moveTo(-w * 1.2, y - 0.012);
                p.quadraticCurveTo(0, y + 0.014, w * 1.2, y - 0.012);
              }
            });
            fill(ctx, withAlpha(c.white, 0.45), oval(-w * 0.72, -h * 0.6, 0.012, 0.045, 0.24));
          });
          fill(ctx, c.deep(glaze, 0.3), oval(0, -h + 0.008, w * 0.82, 0.034));
          fill(ctx, glaze, oval(0, -h, w * 0.82, 0.032));
          this.pool(0, -h - 0.002, w * 0.71, 0.025, a);
        },
        front: () => {
          this.run(-w * 0.5, -h + 0.014, 0.075 + b * 0.05, 0.011);
          this.run(w * 0.34, -h + 0.02, 0.05 + d * 0.06, 0.009);
          if (e < 0.5) this.run(-w * 0.12, -h + 0.024, 0.036 + e * 0.05, 0.008);
        },
      };
    }
    if (kind === 2) {
      // Slice of bread, lying down
      const [w, h] = [0.175, 0.052];
      const loaf = (grow: number, y: number): Trace => {
        const [sx, sy] = [w * grow, w * 0.4 * grow];
        return closed([-sx * 0.72, y + sy], [-sx * 0.9, y + sy * 0.96, -sx * 0.86, y + sy * 0.3, -sx * 0.94, y - sy * 0.1], [-sx * 1.12, y - sy * 0.86, -sx * 0.6, y - sy * 1.1, 0, y - sy], [sx * 0.6, y - sy * 1.1, sx * 1.12, y - sy * 0.86, sx * 0.94, y - sy * 0.1], [sx * 0.86, y + sy * 0.3, sx * 0.9, y + sy * 0.96, sx * 0.72, y + sy]);
      };
      const top = -h - w * 0.4 + 0.02;
      return {
        y: top + 0.008,
        r: 0.07,
        back: () => {
          shade(w * 1.14);
          for (let i = 6; i >= 0; i--) fill(ctx, c.deep(lerpColor(c.crumb, c.brown, 0.62), i > 5 ? 0.2 : 0), loaf(1, top + (h * i) / 6));
          fill(ctx, lerpColor(c.crumb, c.brown, 0.4), loaf(1, top));
          fill(ctx, c.crumb, loaf(0.92, top));
          for (let i = 0; i < 14; i++) if (px < 0.006) fill(ctx, lerpColor(c.crumb, c.brown, 0.3), oval((spots[i] - 0.5) * w * 1.5, top + (spots[i + 14] - 0.5) * w * 0.6, 0.005 + spots[i + 4] * 0.004, 0.003));
          this.pool(0, top + 0.008, w * 0.66, w * 0.27, b);
        },
        front: () => {
          this.run(w * 0.36, top + w * 0.27, 0.05 + b * 0.03, 0.011);
          this.run(-w * 0.18, top + w * 0.3, 0.036 + d * 0.03, 0.01);
        },
      };
    }
    if (kind === 3) {
      // Chunk of comb on a little plate
      const chunk = closed([-0.12, -0.03], [-0.15, -0.11], [-0.11, -0.2], [-0.04, -0.218], [0.05, -0.205], [0.12, -0.215], [0.148, -0.12], [0.118, -0.028], [0.0, -0.018]);
      return {
        y: -0.205,
        r: 0.055,
        back: () => {
          shade(0.2);
          fill(ctx, c.deep(glaze, 0.22), oval(0, -0.012, 0.19, 0.036));
          fill(ctx, glaze, oval(0, -0.018, 0.19, 0.034));
          fill(ctx, c.pale(glaze, 0.25), oval(0, -0.018, 0.15, 0.024));
          this.pool(0.01, -0.02, 0.145, 0.02, d);
          this.comb(chunk, [-0.16, -0.2, 0.15, -0.02], 0.026, own);
          this.pool(0, -0.208, 0.09, 0.02, b);
        },
        front: () => {
          this.run(-0.052, -0.198, 0.1 + b * 0.05, 0.011);
          this.run(0.066, -0.2, 0.06 + d * 0.08, 0.009);
          this.run(0.01, -0.192, 0.04 + e * 0.04, 0.008);
        },
      };
    }
    // Bowl of cream with berries
    const [w, h] = [0.15, 0.12];
    const body: Trace = closed([-w, -h], [-w * 0.98, -h * 0.2, -w * 0.5, -0.006, -w * 0.36, 0], [w * 0.36, 0], [w * 0.5, -0.006, w * 0.98, -h * 0.2, w, -h]);
    return {
      y: -h - 0.004,
      r: 0.06,
      back: () => {
        shade(w);
        fill(ctx, c.deep(glaze, 0.16), body);
        within(ctx, body, () => {
          ctx.save();
          ctx.translate(-0.018, -0.006);
          fill(ctx, glaze, body);
          ctx.restore();
          if (e < 0.5) for (let i = -4; i <= 4; i++) fill(ctx, trim, oval(i * 0.036, -h * 0.5 + Math.abs(i) * -0.004, 0.009));
          else stroke(ctx, trim, this.wide(0.008), (p) => {
            for (let i = -8; i <= 8; i++) p.lineTo(i * 0.02, -h * 0.52 + (i % 2 ? 0.014 : -0.014) - i * i * 0.0006);
          });
        });
        fill(ctx, c.deep(glaze, 0.3), oval(0, -h, w, 0.046));
        fill(ctx, c.white, oval(0, -h + 0.002, w * 0.92, 0.04));
        for (let i = 0; i < 7; i++) {
          const angle = 3.3 + i * 0.42 + spots[i] * 0.2;
          const [x, y] = [Math.cos(angle) * w * 0.68, -h + Math.sin(angle) * 0.026];
          const berry = contrastingColor(c.white, [i % 3 === 0 ? c.red : c.petals[1 % c.petals.length], c.dark], 1.7);
          fill(ctx, c.deep(berry, 0.2), oval(x, y, 0.019));
          fill(ctx, berry, oval(x - 0.002, y - 0.003, 0.016));
          fill(ctx, c.white, oval(x - 0.007, y - 0.008, 0.004));
        }
        this.pool(0, -h + 0.006, w * 0.56, 0.024, b);
      },
      front: () => this.run((b < 0.5 ? -1 : 1) * w * 0.4, -h + 0.034, 0.03 + d * 0.04, 0.009),
    };
  }
}

// scheme-mode: semantic — bg air behind a comb pattern, honey as tints and shades of the gold hue, pots and blossoms from all fgColors
export const honeyDipperDrips: PatternGenerator = {
  name: 'honey-dipper-drips',
  displayName: 'Honey Dippers and Golden Drips',
  description:
    'Thick golden honey runs from wooden dippers, thins out and folds into coils in glass jars and pots, on bread, comb and cream. Light glows through the ribbons and bubbles while happy bees loop between blossoms and honeycomb.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dripWidth = getParam(options, paramDefs, 'dripWidth');
    const folds = getParam(options, paramDefs, 'folds');
    const bees = getParam(options, paramDefs, 'bees');
    const granularity = getParam(options, paramDefs, 'granularity');
    const [slideX, slideY, deal] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);

    const palette = readPalette(bg, fgColors);
    const { light, dark, role, deep, pale, single, night, white } = palette;
    const tone = (t: number) => lerpColor(light, dark, t);
    const gold = role(42, 0.3);
    const red = role(4, 0.5);
    const warm = lerpColor(red, gold, 0.42);
    const brown = single ? tone(0.72) : deep(warm, 0.46);
    const bright = [role(212, 0.84), role(4, 0.6), role(140, 0.72), role(300, 0.66)];
    const colors: Colors = {
      ...palette,
      honey: single
        ? [tone(0.05), tone(0.2), tone(0.36), tone(0.52), tone(0.78)]
        : [pale(gold, 0.7), pale(gold, 0.26), lerpColor(gold, warm, 0.12), lerpColor(gold, warm, 0.52), deep(warm, 0.26)],
      brown,
      wood: single ? tone(0.58) : lerpColor(brown, pale(gold, 0.2), 0.34),
      crumb: single ? tone(0.08) : pale(gold, 0.68),
      wax: single ? tone(0.14) : pale(gold, 0.42),
      stripe: single ? tone(0.97) : lerpColor(dark, brown, 0.12),
      bee: single ? tone(0.12) : lerpColor(gold, white, 0.12),
      wing: lerpColor(white, bright[0], single ? 0.1 : 0.16),
      green: role(140, 0.66),
      red,
      glazes: night ? bright.map((color) => lerpColor(color, dark, 0.18)) : bright,
      petals: single ? [tone(0.5), tone(0.75), tone(0.3)] : [role(350, 0), role(212, 0), role(300, 0), white, red].filter((color) => Math.abs(contrastRatio(color, bg) - 1) > 0.25).concat(bright[1]),
    };

    const unit = Math.min(width, height) / granularity;
    const pixel = 1 / unit;
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    const keeper = new Beekeeper(ctx, colors, pixel);
    const { honey } = colors;

    // ── Air: a wall of comb far behind, some cells full of light
    const cell = 0.082;
    const [cw, ch] = [cell * Math.sqrt(3), cell * 1.5];
    const wall = lerpColor(bg, honey[2], night ? 0.13 : 0.2);
    const lit = [lerpColor(bg, honey[1], night ? 0.24 : 0.4), lerpColor(bg, honey[2], night ? 0.18 : 0.3)];
    const cells = (color: string, inner: number, wanted: (roll: number) => boolean) => {
      if (cell < pixel * 3.5) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let row = Math.floor((-reachY - cell) / ch - slideY); (row + slideY) * ch < reachY + cell; row++) {
        for (let col = Math.floor((-reachX - cw) / cw - slideX) - 1; (col + slideX) * cw < reachX + cw; col++) {
          if (wanted(place(1, col, row)())) hexagon((col + slideX + (row & 1) * 0.5) * cw, (row + slideY) * ch, inner)(ctx);
        }
      }
      ctx.fill();
    };
    cells(wall, cell * 0.93, () => true);
    cells(bg, cell * 0.84, (roll) => roll > 0.24);
    cells(lit[0], cell * 0.84, (roll) => roll < 0.1);
    cells(lit[1], cell * 0.84, (roll) => roll >= 0.1 && roll < 0.2);

    // ── Scenes in columns, each second column half a step lower
    const [stepX, stepY] = [0.52, 1.1];
    interface Scene {
      x: number;
      y: number;
      len: number;
      own: Rand;
      kind: number;
      lean: number;
    }
    const scenes: Scene[] = [];
    for (let col = Math.floor(-reachX / stepX - slideX) - 1; (col + slideX - 1) * stepX < reachX; col++) {
      for (let row = Math.floor(-reachY / stepY - slideY) - 2; (row + slideY - 2) * stepY < reachY; row++) {
        const own = place(2, col, row);
        const [jx, jy, stretch, lean] = rolls(own, 4);
        const kind = (((col * 2 + row * 3 + Math.floor(deal * 5)) % 5) + 5) % 5;
        scenes.push({
          x: (col + slideX) * stepX + (jx - 0.5) * 0.06,
          y: (row + slideY + (col & 1) * 0.5) * stepY + (jy - 0.5) * 0.1,
          len: 0.27 + stretch * 0.1,
          own,
          kind,
          lean: ((col + row) & 1 ? 1 : -1) * (0.3 + lean * 0.5),
        });
      }
    }
    const visible = scenes.filter(({ x, y }) => Math.abs(x) < reachX + 0.45 && y > -reachY - 0.75 && y < reachY + 0.75);
    // Light behind every stream
    for (const { x, y } of visible) {
      const g = ctx.createRadialGradient(x, y - 0.02, 0.02, x, y - 0.02, 0.36);
      g.addColorStop(0, withAlpha(night ? honey[1] : lerpColor(honey[1], white, 0.3), night ? 0.5 : 0.85));
      g.addColorStop(0.5, withAlpha(night ? honey[2] : honey[1], night ? 0.2 : 0.3));
      g.addColorStop(1, withAlpha(honey[1], 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(x, y - 0.02, 0.36, 0.36, 0, 0, TAU);
      ctx.fill();
    }

    // ── Bees, blossoms and comb in the gaps
    /** Scene parts as boxes: the dipper with its lean, the stream, the thing below */
    const taken = (x: number, y: number, r: number) =>
      scenes.some((s) => {
        const [dx, dy] = [x - s.x, y - s.y];
        if (Math.abs(dx) > 0.6 || Math.abs(dy) > 1) return false;
        if (Math.abs(dx) < 0.2 + r && dy > 0.1 - r && dy < 0.42 + r) return true;
        if (Math.abs(dx) < 0.045 + r && dy > -0.2 - r && dy < 0.2 + r) return true;
        const [ux, uy] = [Math.sin(s.lean), -Math.cos(s.lean)];
        const along = Math.max(0, Math.min(0.5, dx * ux + (dy + s.len - 0.12) * uy));
        return Math.hypot(dx - ux * along, dy + s.len - 0.12 - uy * along) < r + (along < 0.22 ? 0.07 : 0.03);
      });
    const loose = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.008,
      tiers: [
        { radius: 0.092, jitter: 0.1 },
        { radius: 0.05, jitter: 0.16, fill: 0.8 },
        { radius: 0.022, jitter: 0.25, fill: 0.6 },
      ],
      accept: (x, y, r) => !taken((x - width / 2) / unit, (y - height / 2) / unit, r / unit),
    });
    for (const item of loose) {
      const [x, y, r] = [(item.x - width / 2) / unit, (item.y - height / 2) / unit, item.r / unit];
      const own = item.rand;
      const [what, tint, seed, flip] = rolls(own, 4);
      const beeRand = forkRand(own);
      if (r < pixel * 1.6) continue;
      ctx.save();
      ctx.translate(x, y);
      if (item.tier === 0) {
        if (what < bees * 0.8) {
          const dir = flip < 0.5 ? 1 : -1;
          // Looping flight behind the bee
          ctx.setLineDash([Math.max(0.009, pixel * 1.6), Math.max(0.012, pixel * 2)]);
          ctx.lineCap = 'butt';
          stroke(ctx, withAlpha(colors.stripe === bg ? light : night ? honey[1] : colors.stripe, 0.55), Math.max(0.0045, pixel * 0.7), path([dir * 0.04, 0.01], [dir * 0.1, 0.06, dir * 0.13, -0.02, dir * 0.09, -0.03], [dir * 0.05, -0.03, dir * 0.07, 0.07, dir * 0.15, 0.05]));
          ctx.setLineDash([]);
          ctx.translate(-dir * 0.01, 0);
          keeper.bee(r * 0.6, beeRand, dir, seed < 0.3 ? 'pail' : seed < 0.5 ? 'flower' : 'nothing');
        } else if (what < mix(bees * 0.8, 1, 0.5)) {
          // Broken comb with a drop
          ctx.rotate((seed - 0.5) * 0.9);
          const s = r * 0.94;
          const shape = closed([-s, -s * 0.2], [-s * 0.6, -s * 0.86], [s * 0.1, -s * 0.72], [s * 0.8, -s * 0.9], [s, -s * 0.1], [s * 0.66, s * 0.6], [-s * 0.1, s * 0.46], [-s * 0.74, s * 0.7]);
          keeper.comb(shape, [-s, -s * 0.8, s, s * 0.7], s * 0.29, beeRand);
          keeper.run(-s * 0.1, s * 0.4, s * 0.46, s * 0.09);
        } else {
          for (const [dx, dy, s, i] of [[-0.42, 0.1, 0.56, 0], [0.4, -0.3, 0.5, 1], [0.32, 0.5, 0.42, 2]]) {
            fill(ctx, colors.green, oval(r * (dx * 0.4), r * (dy * 0.4 + 0.1), r * 0.4, r * 0.15, i * 1.4 + seed));
            keeper.blossom(r * dx, r * dy, r * s, pick(colors.petals, (tint + i * 0.37) % 1), (seed + i * 0.31) % 1);
          }
        }
      } else if (item.tier === 1) {
        if (what < bees * 0.36) keeper.bee(r * 0.66, beeRand, flip < 0.5 ? 1 : -1, 'nothing');
        else if (what < 0.62) keeper.blossom(0, 0, r * 0.85, pick(colors.petals, tint), seed);
        else if (what < 0.86) keeper.sprig(r * 0.95, pick(colors.petals, tint), (seed - 0.5) * 1.6);
        else {
          fill(ctx, honey[4], oval(r * 0.06, r * 0.1, r * 0.62));
          fill(ctx, honey[2], oval(0, 0, r * 0.62));
          fill(ctx, honey[3], oval(r * 0.08, r * 0.08, r * 0.4));
          keeper.bubble(-r * 0.05, -r * 0.05, r * 0.24);
          fill(ctx, white, oval(-r * 0.28, -r * 0.3, r * 0.13, r * 0.07, -0.7));
        }
      } else if (what < 0.6) {
        fill(ctx, honey[3], closed([0, -r], [r * 0.2, -r * 0.4, r * 0.6, 0, r * 0.6, r * 0.34], [r * 0.6, r * 1.02, -r * 0.6, r * 1.02, -r * 0.6, r * 0.34], [-r * 0.6, 0, -r * 0.2, -r * 0.4, 0, -r]));
        fill(ctx, honey[1], oval(r * 0.12, r * 0.46, r * 0.28, r * 0.2));
        fill(ctx, white, oval(-r * 0.24, r * 0.14, r * 0.09, r * 0.17));
      } else fill(ctx, pick(colors.petals, tint), oval(0, 0, r * 0.75, r * 0.4, item.rotation));
      ctx.restore();
    }

    // ── The scenes: dipper, stream, coil and what catches them
    for (const { x, y, len, own, kind, lean } of visible) {
      const [paint, sway, tall] = rolls(own, 3);
      const catcher = keeper.landing(kind, forkRand(own));
      const w = 0.034 * dripWidth;
      const foot = y + 0.4;
      const thick = 0.0185 * Math.sqrt(dripWidth) * 1.1;
      const loops = Math.max(1, Math.round(folds * (7.6 + tall * 3.6) - 0.6));
      const radius = catcher.r * (0.62 + 0.5 * folds) * (0.92 + dripWidth * 0.08);
      ctx.save();
      ctx.translate(x, foot);
      // Little wooden shelf, so that nothing hangs in the air
      const board = 0.2;
      ctx.save();
      ctx.translate(0.006, 0.02);
      fill(ctx, withAlpha(palette.shadow, night ? 0.4 : 0.16), slab(-board, -0.004, board * 2, 0.03, 0.012));
      ctx.restore();
      fill(ctx, deep(colors.wood, 0.22), slab(-board, -0.006, board * 2, 0.029, 0.01));
      fill(ctx, colors.wood, slab(-board, -0.012, board * 2, 0.02, 0.009));
      ctx.translate(0, -0.006);
      catcher.back();
      ctx.save();
      ctx.translate(0, catcher.y);
      const rise = keeper.coil(radius, loops, thick, sway);
      ctx.restore();
      const from = -(0.4 + len - 0.06);
      const until = catcher.y - rise + thick * 0.4;
      at(ctx, 0, from, lean, 1, () => keeper.dipper(pick(colors.glazes, paint), w));
      ctx.save();
      ctx.translate(0, from - 0.026);
      keeper.stream(until - from + 0.026, w, sway);
      ctx.restore();
      catcher.front();
      ctx.restore();
    }
    ctx.restore();
  },
};
