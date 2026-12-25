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
import { contrastingColor, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tierSize', label: 'Size of the Cakes', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'piping', label: 'Piping (plain to lavish)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'slices', label: 'Slices Cut', min: 0.2, max: 1, step: 0.05, defaultValue: 0.5 },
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
const poly = (points: readonly Dot[]): Trace => (c) => {
  points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.closePath();
};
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
  icings: string[];
  accents: string[];
  sponge: string;
  brown: string;
  jam: string;
  red: string;
  gold: string;
  green: string;
  leaf: string;
  steel: string;
}

/** Colours of one cake */
interface Dress {
  icing: string;
  trim: string;
  accent: string;
}

const RATIO = 0.2;
const shellPath = closed([-0.92, 0], [-0.98, -0.74, -0.2, -0.82, 0.3, -0.42], [0.6, -0.18, 0.9, -0.08, 1.2, 0], [0.9, 0.08, 0.6, 0.18, 0.3, 0.42], [-0.2, 0.82, -0.98, 0.74, -0.92, 0]);
const kissPath = closed([-1, 0], [-1.22, -0.36, -0.94, -0.52, -0.74, -0.5], [-0.94, -0.8, -0.64, -0.96, -0.46, -0.94], [-0.56, -1.2, -0.2, -1.36, 0.14, -1.66], [0.1, -1.42, 0.34, -1.24, 0.42, -0.94], [0.66, -0.94, 0.92, -0.78, 0.74, -0.5], [0.96, -0.5, 1.22, -0.32, 1, 0], [0.6, 0.24, -0.6, 0.24, -1, 0]);
const leafPath = closed([0, 0], [0.24, -0.44, 0.82, -0.44, 1.1, 0], [0.82, 0.4, 0.24, 0.4, 0, 0]);
const heartPath = (s: number): Trace => closed([0, 0.88 * s], [-0.52 * s, 0.54 * s, -1.04 * s, 0.18 * s, -0.98 * s, -0.34 * s], [-0.92 * s, -0.84 * s, -0.26 * s, -0.88 * s, 0, -0.46 * s], [0.26 * s, -0.88 * s, 0.92 * s, -0.84 * s, 0.98 * s, -0.34 * s], [1.04 * s, 0.18 * s, 0.52 * s, 0.54 * s, 0, 0.88 * s]);

class Baker {
  constructor(
    readonly ctx: Ctx,
    readonly c: Colors,
    readonly px: number,
    /** 0.3 plain to 1 lavish */
    readonly lavish: number,
  ) {}

  wide(width: number, pixels = 0.8) {
    return Math.max(width, this.px * pixels);
  }

  shade(trace: Trace, dx: number, dy: number, alpha = 0.24) {
    const { ctx, c } = this;
    ctx.save();
    ctx.translate(dx, dy);
    fill(ctx, withAlpha(c.shadow, alpha), trace);
    ctx.restore();
  }

  /** Star nozzle seen from above: ridges turn out of the middle, with a soft peak on top */
  rosette(x: number, y: number, r: number, color: string, turn = 0) {
    const { ctx, c } = this;
    const small = r < this.px * 5;
    at(ctx, x, y, turn, r, () => {
      const n = small ? 7 : 9;
      const lobes: Trace = (p) => {
        for (let i = 0; i <= n * 6; i++) {
          const a = (i / (n * 6)) * TAU;
          const d = 0.93 + 0.08 * Math.cos(a * n);
          p.lineTo(Math.cos(a) * d, Math.sin(a) * d);
        }
        p.closePath();
      };
      if (!small) this.shade(lobes, 0.06, 0.12);
      fill(ctx, c.deep(color, 0.26), lobes);
      const spot = (a: number, d: number) => [Math.cos(a) * d, Math.sin(a) * d] as const;
      fill(ctx, color, (p) => {
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU - 0.95;
          p.moveTo(0, 0);
          p.bezierCurveTo(...spot(a + 0.1, 0.4), ...spot(a + 0.6, 0.78), ...spot(a + 0.82, 0.94));
          p.quadraticCurveTo(...spot(a + 1.05, 1.02), ...spot(a + 1.32, 0.88));
          p.bezierCurveTo(...spot(a + 1.1, 0.7), ...spot(a + 0.6, 0.36), 0, 0);
          p.closePath();
        }
      });
      if (small) return;
      ctx.lineCap = 'round';
      stroke(ctx, c.pale(color, 0.62), 0.055, (p) => {
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU - 0.95;
          p.moveTo(...spot(a + 0.5, 0.46));
          p.quadraticCurveTo(...spot(a + 0.72, 0.7), ...spot(a + 0.96, 0.86));
        }
      });
      fill(ctx, c.deep(color, 0.24), oval(0.03, 0.04, 0.27));
      fill(ctx, color, closed([-0.23, 0.02], [-0.24, -0.22, 0.06, -0.3, 0.2, -0.12], [0.3, 0.08, 0.1, 0.26, -0.06, 0.22], [-0.16, 0.2, -0.23, 0.12, -0.23, 0.02]));
      fill(ctx, c.pale(color, 0.75), oval(-0.07, -0.08, 0.09, 0.06, -0.6));
    });
  }

  shell(x: number, y: number, s: number, turn: number, color: string, squeeze = 1) {
    const { ctx, c, px } = this;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(squeeze, 1);
    ctx.rotate(turn);
    ctx.scale(s, s);
    fill(ctx, c.deep(color, 0.3), shellPath);
    ctx.save();
    ctx.translate(-0.03, -0.07);
    ctx.scale(0.93, 0.88);
    fill(ctx, color, shellPath);
    ctx.restore();
    if (s > px * 5) {
      ctx.lineCap = 'round';
      stroke(ctx, c.deep(color, 0.22), 0.085, (p) => {
        for (const d of [-0.42, 0, 0.42]) {
          p.moveTo(-0.66, d * 0.9);
          p.quadraticCurveTo(0, d * 1.24, 0.72, d * 0.2);
        }
      });
      stroke(ctx, c.pale(color, 0.66), 0.075, path([-0.62, -0.3], [-0.2, -0.5, 0.2, -0.34]));
    }
    ctx.restore();
  }

  /** Star nozzle seen from the side: three turns and a curled tip */
  kiss(x: number, y: number, s: number, color: string) {
    const { ctx, c, px } = this;
    at(ctx, x, y, 0, s, () => {
      fill(ctx, c.deep(color, 0.24), kissPath);
      within(ctx, kissPath, () => {
        ctx.save();
        ctx.translate(-0.12, -0.08);
        fill(ctx, color, kissPath);
        ctx.restore();
        if (s < px * 4) return;
        ctx.lineCap = 'round';
        stroke(ctx, c.deep(color, 0.24), 0.075, (p) => {
          for (const [y0, w] of [[0.16, 1.06], [-0.36, 0.82], [-0.8, 0.52]]) {
            p.moveTo(-w, y0 - 0.12);
            p.quadraticCurveTo(0, y0 + 0.14, w, y0 - 0.26);
            for (let i = -2; i <= 2; i++) {
              p.moveTo(i * w * 0.38 - 0.1, y0 + 0.02 - Math.abs(i) * 0.05);
              p.quadraticCurveTo(i * w * 0.34 + 0.08, y0 - 0.2, i * w * 0.24 + 0.18, y0 - 0.42);
            }
          }
        });
        stroke(ctx, c.pale(color, 0.7), 0.09, (p) => {
          p.moveTo(-0.82, -0.2);
          p.quadraticCurveTo(-0.76, -0.32, -0.6, -0.34);
          p.moveTo(-0.58, -0.68);
          p.quadraticCurveTo(-0.52, -0.78, -0.4, -0.78);
        });
      });
    });
  }

  rose(x: number, y: number, r: number, color: string, turn: number, leaves = true) {
    const { ctx, c } = this;
    at(ctx, x, y, turn, r, () => {
      if (leaves) for (const a of [0.4, 2.7]) at(ctx, Math.cos(a) * 0.6, Math.sin(a) * 0.6, a, 0.82, () => {
        fill(ctx, c.green, leafPath);
        fill(ctx, c.leaf, closed([0, 0], [0.24, -0.44, 0.82, -0.44, 1.1, 0]));
      });
      const petals = (count: number, d: number, size: number, start: number, tint: string, rim: string) => {
        for (let i = 0; i < count; i++) {
          const a = start + (i / count) * TAU;
          fill(ctx, rim, oval(Math.cos(a) * d, Math.sin(a) * d, size, size * 0.9, a));
          fill(ctx, tint, oval(Math.cos(a) * d * 1.08, Math.sin(a) * d * 1.08, size * 0.86, size * 0.8, a));
        }
      };
      petals(5, 0.52, 0.5, 0, color, c.deep(color, 0.24));
      petals(4, 0.28, 0.4, 0.5, c.pale(color, 0.16), c.deep(color, 0.26));
      fill(ctx, c.deep(color, 0.26), oval(0, 0, 0.32));
      fill(ctx, c.pale(color, 0.1), oval(-0.02, -0.03, 0.27));
      ctx.lineCap = 'round';
      if (r > this.px * 5) stroke(ctx, c.deep(color, 0.36), 0.07, path([-0.12, 0.08], [-0.2, -0.16, 0.14, -0.2, 0.14, 0.02], [0.12, 0.16, -0.04, 0.14, -0.02, 0.02]));
    });
  }

  pearl(x: number, y: number, r: number, color: string) {
    const { ctx, c, px } = this;
    fill(ctx, c.deep(color, 0.26), oval(x, y, Math.max(r, px * 0.7)));
    if (r < px * 1.4) return;
    fill(ctx, color, oval(x - r * 0.08, y - r * 0.1, r * 0.84));
    fill(ctx, c.white, oval(x - r * 0.3, y - r * 0.34, r * 0.26));
  }

  cherry(x: number, y: number, r: number) {
    const { ctx, c } = this;
    fill(ctx, c.deep(c.red, 0.3), oval(x, y, r));
    fill(ctx, c.red, oval(x - r * 0.08, y - r * 0.08, r * 0.86));
    fill(ctx, c.white, oval(x - r * 0.36, y - r * 0.36, r * 0.22, r * 0.14, -0.7));
    ctx.lineCap = 'round';
    stroke(ctx, c.brown, this.wide(r * 0.16), path([x, y - r * 0.7], [x + r * 0.1, y - r * 1.6, x + r * 0.8, y - r * 2]));
  }

  /** Rope of small shells along a hanging curve, thicker in its middle */
  garland(a: Dot, b: Dot, sag: number, size: number, color: string) {
    const { ctx, c } = this;
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(5, Math.round((long + sag * 0.9) / (size * 0.95)));
    const spot = (t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) + sag * 4 * t * (1 - t)];
    if (size < this.px * 1.5) {
      stroke(ctx, c.deep(color, 0.1), Math.max(size, this.px), (p) => {
        for (let i = 0; i <= 12; i++) p.lineTo(...spot(i / 12));
      });
      return;
    }
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const [x, y] = spot(t);
      const turn = Math.atan2(sag * 4 * (1 - 2 * t) + b[1] - a[1], b[0] - a[0]);
      const s = size * (0.62 + 0.5 * Math.sin(t * Math.PI));
      fill(ctx, c.deep(color, 0.28), oval(x + s * 0.06, y + s * 0.14, s * 0.62, s, turn + 0.5));
      fill(ctx, color, oval(x, y, s * 0.52, s * 0.92, turn + 0.5));
      fill(ctx, c.pale(color, 0.6), oval(x - s * 0.12, y - s * 0.3, s * 0.14, s * 0.4, turn + 0.5));
    }
  }

  bow(x: number, y: number, s: number, color: string) {
    const { ctx, c } = this;
    at(ctx, x, y, 0, s, () => {
      for (const dir of [-1, 1]) {
        fill(ctx, c.deep(color, 0.26), closed([0, 0], [dir * 0.2, 0.5, dir * 0.4, 0.9, dir * 0.72, 1.16], [dir * 0.46, 1.1], [dir * 0.34, 1.26], [dir * 0.1, 0.8, 0, 0.4, 0, 0]));
        fill(ctx, color, closed([0, 0], [dir * 0.3, -0.66, dir * 1.1, -0.72, dir * 1.02, -0.06], [dir * 0.98, 0.5, dir * 0.4, 0.4, 0, 0]));
        fill(ctx, c.deep(color, 0.24), closed([dir * 0.2, -0.04], [dir * 0.5, -0.36, dir * 0.86, -0.36, dir * 0.8, -0.04], [dir * 0.74, 0.22, dir * 0.4, 0.16, dir * 0.2, -0.04]));
      }
      fill(ctx, c.pale(color, 0.2), oval(0, 0, 0.19, 0.22));
    });
  }

  // ── Cakes from the side ───────────────────────────────────────────────────

  /** Wall of one tier, `w` half its width, from `top` to `foot` */
  tier(w: number, top: number, foot: number, icing: string) {
    const { ctx, c } = this;
    const ry = w * RATIO;
    const wall: Trace = (p) => {
      p.moveTo(-w, top);
      p.lineTo(-w, foot);
      p.ellipse(0, foot, w, ry, 0, Math.PI, 0, true);
      p.lineTo(w, top);
      p.ellipse(0, top, w, ry, 0, 0, Math.PI, true);
      p.closePath();
    };
    fill(ctx, icing, wall);
    within(ctx, wall, () => {
      fill(ctx, c.deep(icing, 0.12), poly([[w * 0.5, top - ry], [w * 1.1, top - ry], [w * 1.1, foot + ry], [w * 0.5, foot + ry]]));
      fill(ctx, c.deep(icing, 0.22), poly([[w * 0.82, top - ry], [w * 1.1, top - ry], [w * 1.1, foot + ry], [w * 0.82, foot + ry]]));
      fill(ctx, c.pale(icing, 0.55), slab(-w * 0.8, top - ry, w * 0.13, foot - top + ry * 2, 0));
    });
    fill(ctx, c.pale(icing, 0.42), oval(0, top, w, ry));
  }

  /** Runs `draw` at places around the front of a tier: x, y and how much it is squeezed by the bend */
  round(w: number, y: number, count: number, draw: (x: number, y: number, squeeze: number, i: number) => void, edge = 1.42) {
    for (let i = count - 1; i >= 0; i--) {
      const a = count === 1 ? 0 : mix(-edge, edge, i / (count - 1));
      draw(Math.sin(a) * w, y + Math.cos(a) * w * RATIO, Math.max(0.35, Math.cos(a)), i);
    }
  }

  shells(w: number, y: number, size: number, color: string) {
    const s = size * (0.62 + 0.48 * this.lavish);
    const count = Math.max(5, Math.round((w * 2.5) / (s * 1.35)));
    this.round(w, y, count, (x, py, squeeze) => this.shell(x, py, s, 0, color, 0.5 + squeeze * 0.5));
  }

  pearls(w: number, y: number, r: number, color: string) {
    this.round(w, y, Math.max(6, Math.round((w * 2.7) / (r * 2.1))), (x, py) => this.pearl(x, py, r, color));
  }

  swags(w: number, y: number, count: number, sag: number, size: number, color: string, knot: (x: number, y: number) => void) {
    const joint = (i: number): Dot => {
      const a = mix(-1.45, 1.45, i / count);
      return [Math.sin(a) * w, y + Math.cos(a) * w * RATIO];
    };
    for (let i = 0; i < count; i++) this.garland(joint(i), joint(i + 1), sag, size, color);
    for (let i = 0; i <= count; i++) knot(...joint(i));
  }

  ruffles(w: number, top: number, foot: number, rows: number, colors: readonly [string, string]) {
    const { ctx, c, px } = this;
    const step = (foot - top) / rows;
    for (let row = rows - 1; row >= 0; row--) {
      const tint = lerpColor(colors[0], colors[1], row / Math.max(1, rows - 1));
      const y = top + row * step;
      const n = 16;
      const wave = (extra: number): Trace => (p) => {
        p.moveTo(-w * 1.02, y - 0.004);
        for (let i = 0; i <= n; i++) {
          const [a, b] = [mix(-1.55, 1.55, i / n), mix(-1.55, 1.55, (i + 1) / n)];
          const low = y + step * 1.22 + extra;
          const spot = (t: number, d: number): Dot => [Math.sin(t) * w * 1.04, low + Math.cos(t) * w * RATIO + d];
          if (i === 0) p.lineTo(...spot(a, 0));
          if (i < n) p.quadraticCurveTo(...spot((a + b) / 2, i % 2 ? -step * 0.5 : step * 0.36), ...spot(b, 0));
        }
        p.lineTo(w * 1.02, y - 0.004);
        p.ellipse(0, y, w * 1.02, w * RATIO, 0, 0, Math.PI);
        p.closePath();
      };
      fill(ctx, withAlpha(c.shadow, 0.24), wave(step * 0.16));
      fill(ctx, tint, wave(0));
      if (step > px * 5) stroke(ctx, c.deep(tint, 0.22), this.wide(0.012, 0.6), (p) => {
        for (let i = 1; i < n; i++) {
          const a = mix(-1.55, 1.55, i / n);
          p.moveTo(Math.sin(a) * w, y + step * 0.3 + Math.cos(a) * w * RATIO);
          p.quadraticCurveTo(Math.sin(a) * w * 1.03 + (i % 2 ? 0.012 : -0.012), y + step * 0.8 + Math.cos(a) * w * RATIO, Math.sin(a) * w * 1.03, y + step * 1.16 + Math.cos(a) * w * RATIO);
        }
      });
    }
  }

  /** Glaze that runs over the rim */
  drip(w: number, top: number, long: number, color: string, seed: number) {
    const { ctx, c } = this;
    const n = 11;
    const edge: Trace = (p) => {
      p.moveTo(-w * 1.01, top);
      for (let i = 0; i < n; i++) {
        const [a, b] = [mix(-1.52, 1.52, i / n), mix(-1.52, 1.52, (i + 1) / n)];
        const len = i % 2 ? long * 0.22 : long * (0.62 + 0.42 * Math.sin(i * 5 + seed * 30));
        const spot = (t: number, d: number): Dot => [Math.sin(t) * w * 1.01, top + Math.cos(t) * w * RATIO + d];
        p.lineTo(...spot(a, long * 0.24));
        p.bezierCurveTo(...spot(a, len * 1.3), ...spot(b, len * 1.3), ...spot(b, long * 0.24));
      }
      p.lineTo(w * 1.01, top);
      p.ellipse(0, top, w * 1.01, w * RATIO * 1.01, 0, 0, Math.PI, true);
      p.closePath();
    };
    this.shade(edge, 0.008, 0.022);
    fill(ctx, color, edge);
    fill(ctx, c.pale(color, 0.14), oval(0, top, w * 0.95, w * RATIO * 0.92));
    ctx.lineCap = 'round';
    stroke(ctx, c.pale(color, 0.62), this.wide(0.014), (p) => {
      for (let i = 0; i < n; i += 2) {
        const a = mix(-1.52, 1.52, (i + 0.32) / n);
        p.moveTo(Math.sin(a) * w, top + Math.cos(a) * w * RATIO + long * 0.16);
        p.lineTo(Math.sin(a) * w, top + Math.cos(a) * w * RATIO + long * 0.42);
      }
    });
  }

  stand(w: number, y: number, color: string) {
    const { ctx, c } = this;
    fill(ctx, withAlpha(c.shadow, c.night ? 0.45 : 0.2), oval(0.03, y + 0.32, w * 0.62, 0.05));
    fill(ctx, c.deep(color, 0.2), closed([-0.09, y + 0.04], [-0.05, y + 0.16, -0.08, y + 0.22, -w * 0.46, y + 0.28], [-w * 0.46, y + 0.33, w * 0.46, y + 0.33, w * 0.46, y + 0.28], [0.08, y + 0.22, 0.05, y + 0.16, 0.09, y + 0.04]));
    fill(ctx, color, closed([-0.08, y + 0.04], [-0.05, y + 0.16, -0.08, y + 0.2, -w * 0.42, y + 0.27], [-w * 0.2, y + 0.3, 0, y + 0.3], [-0.04, y + 0.2, -0.02, y + 0.16, 0, y + 0.04]));
    // Lace hanging from the plate
    const n = 13;
    fill(ctx, c.deep(color, 0.14), (p) => {
      p.moveTo(-w, y);
      for (let i = 0; i < n; i++) {
        const [a, b] = [mix(-Math.PI / 2, Math.PI / 2, i / n), mix(-Math.PI / 2, Math.PI / 2, (i + 1) / n)];
        const m = (a + b) / 2;
        p.quadraticCurveTo(Math.sin(m) * w * 1.02, y + Math.cos(m) * w * 0.17 + 0.1, Math.sin(b) * w, y + Math.cos(b) * w * 0.17 + 0.026);
      }
      p.closePath();
    });
    fill(ctx, color, oval(0, y, w, w * 0.17));
    fill(ctx, c.pale(color, 0.35), oval(0, y - 0.006, w * 0.94, w * 0.145));
  }

  /** Layers of sponge, cream and jam between two upright edges */
  layers(a: Dot, b: Dot, h: number, dress: Dress, dim: number) {
    const { ctx, c } = this;
    const band = (from: number, to: number, color: string) => fill(ctx, c.deep(color, dim), poly([[a[0], a[1] + h * from], [b[0], b[1] + h * from], [b[0], b[1] + h * to], [a[0], a[1] + h * to]]));
    band(0, 1, c.sponge);
    band(0, 0.08, dress.icing);
    for (const y of [0.32, 0.62]) {
      band(y, y + 0.06, c.jam);
      band(y + 0.05, y + 0.13, c.white);
    }
    if (h > this.px * 40) for (let i = 0; i < 14; i++) {
      const [t, s] = [((i * 0.37) % 1) * 0.88 + 0.06, [0.18, 0.52, 0.86][i % 3] + (i % 2 ? 0.04 : -0.04)];
      fill(ctx, c.deep(c.sponge, 0.2 + dim), oval(mix(a[0], b[0], t), mix(a[1], b[1], t) + h * s, 0.008, 0.006));
    }
  }

  /** Takes a wedge out of the front of a tier and shows its layers */
  cut(w: number, top: number, foot: number, dress: Dress, plate: string) {
    const { ctx, c } = this;
    const [a1, a2] = [-0.5, 0.42];
    const edge = (a: number, y: number): Dot => [Math.sin(a) * w * 1.03, y + Math.cos(a) * w * RATIO * 1.06];
    const [left, right] = [edge(a1, top), edge(a2, top)];
    const middle: Dot = [w * 0.05, top - 0.004];
    const h = foot - top;
    fill(ctx, plate, (p) => {
      p.moveTo(...middle);
      p.lineTo(...left);
      p.lineTo(left[0], left[1] + h + 0.004);
      p.ellipse(0, foot, w * 1.03, w * RATIO * 1.12, 0, Math.PI / 2 - a1, Math.PI / 2 - a2, true);
      p.lineTo(...right);
      p.closePath();
    });
    fill(ctx, withAlpha(c.shadow, 0.24), poly([[middle[0], middle[1] + h], [left[0], left[1] + h], [w * 0.1, foot + w * RATIO * 1.02], [right[0], right[1] + h]]));
    this.layers(left, middle, h, dress, 0.14);
    this.layers(middle, right, h, dress, 0);
  }
}

// scheme-mode: semantic — bg table paper, icings as pale tints of all fgColors, sponge gold, cherries red, stands and bags strong
export const cakePipingRosettes: PatternGenerator = {
  name: 'cake-piping-rosettes',
  displayName: 'Cakes with Piped Rosettes',
  description:
    'Decorated cakes from the side and from above: tall tiers with garlands, ruffles, pearls and buttercream roses, heart cakes with shell borders, twisted rosettes, cut slices that show their layers and a piping bag at work. Vintage bakery.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tierSize = getParam(options, paramDefs, 'tierSize');
    const piping = getParam(options, paramDefs, 'piping');
    const slices = getParam(options, paramDefs, 'slices');
    const granularity = getParam(options, paramDefs, 'granularity');
    const [shift, paperRoll] = rolls(forkRand(rand), 2);

    const palette = readPalette(bg, fgColors);
    const { light, dark, role, deep, pale, single, night, white, shadow } = palette;
    const tone = (t: number) => lerpColor(light, dark, t);
    const gold = role(42, 0.3);
    const red = role(4, 0.7);
    const warm = lerpColor(red, gold, 0.42);
    const brown = single ? tone(0.78) : deep(warm, 0.5);
    const green = role(135, 0.76);
    const rose = single ? tone(0.34) : lerpColor(role(350, 0), red, 0.12);
    const [blue, violet] = [role(212, 0.86), role(300, 0.6)];
    const colors: Colors = {
      ...palette,
      icings: single
        ? [tone(0.05), tone(0.22), tone(0.42), tone(0.7), tone(0.12)]
        : [pale(rose, 0.46), pale(gold, 0.66), pale(green, 0.58), pale(blue, 0.6), pale(violet, 0.56), brown, pale(rose, 0.16)],
      accents: single ? [tone(0.6), tone(0.8), tone(0.4)] : [red, blue, green, violet, gold],
      sponge: single ? tone(0.2) : pale(gold, 0.34),
      brown,
      jam: single ? tone(0.62) : red,
      red,
      gold,
      green: single ? tone(0.8) : deep(green, 0.1),
      leaf: single ? tone(0.62) : pale(green, night ? 0 : 0.16),
      steel: lerpColor(white, dark, 0.26),
    };
    const unit = Math.min(width, height) / granularity;
    const pixel = 1 / unit;

    // ── Table paper: rows of thin scallops
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const hue = pick(single ? [contrastingColor(bg, [dark, light], 1.6)] : [red, blue, green, violet], paperRoll);
    const wave = 0.15;
    if (wave > pixel * 5) {
      ctx.strokeStyle = lerpColor(bg, hue, night ? 0.24 : 0.17);
      ctx.lineWidth = Math.max(0.006, pixel * 0.7);
      ctx.beginPath();
      for (let row = Math.floor(-reachY / (wave * 0.5) - shift) - 2; (row + shift) * wave * 0.5 < reachY + wave; row++) {
        for (let col = Math.floor(-reachX / wave - shift) - 2; (col + shift) * wave < reachX + wave; col++) {
          const [x, y] = [(col + shift + (row & 1) * 0.5) * wave, (row + shift) * wave * 0.5];
          for (const r of [0.5, 0.3]) {
            ctx.moveTo(x + wave * r, y);
            ctx.arc(x, y, wave * r, 0, Math.PI);
          }
        }
      }
      ctx.stroke();
    }
    ctx.restore();
    ctx.lineJoin = 'round';

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: -0.006,
      tiers: [
        { radius: 0.325, jitter: 0.06 },
        { radius: 0.13, jitter: 0.1 },
        { radius: 0.055, jitter: 0.16, fill: 0.8 },
        { radius: 0.022, jitter: 0.25, fill: 0.5 },
      ],
    });

    const dressOf = (roll: number, second: number): Dress => {
      const icing = pick(colors.icings, roll);
      const trim = contrastingColor(icing, [pick([white, ...colors.icings], second), white, pick(colors.accents, second)], 1.22);
      const accent = contrastingColor(icing, [contrastingColor(trim, [pick(colors.accents, (second + roll) % 1), red], 1.3), red, dark], 1.5);
      return { icing, trim, accent };
    };
    /** A stand that parts from the cake and from the table alike */
    const standFor = (icing: string, roll: number) => {
      const wanted = pick(colors.accents, roll);
      const parts = (color: string) => Math.min(contrastRatio(color, bg), contrastRatio(color, icing)) >= 1.28;
      return [wanted, ...colors.accents, tone(0.5), white, dark].find(parts) ?? contrastingColor(bg, [wanted, white, dark], 1.3);
    };
    const rich = (n: number, low: number) => Math.max(low, Math.round(n * (piping * 1.3 - 0.19)));

    /** Eight cakes from the side, foot of the stand at y = 0.94 */
    const upright = (k: Baker, design: number, dress: Dress, own: Rand, isCut: boolean) => {
      const { icing, trim, accent } = dress;
      const [a, b, d] = rolls(own, 3);
      const plate = standFor(icing, d);
      const base = 0.62;
      const big = 0.4 + piping * 0.6;
      k.stand(design === 0 || design === 5 ? 0.76 : 0.72, base, plate);
      const cherries = (w: number, y: number, n: number, s: number) => {
        for (const back of [true, false]) for (let i = 0; i < n; i++) {
          const angle = back ? Math.PI + ((i + 0.5) / n) * Math.PI : ((i + 0.5) / n) * Math.PI;
          const [x, py] = [Math.cos(angle) * w * 0.74, y + Math.sin(angle) * w * RATIO * 0.7];
          k.kiss(x, py, s, trim);
          if (!back || n < 5) k.cherry(x + s * 0.1, py - s * 1.56, s * 0.42);
        }
      };
      const posy = (y: number, s: number) => {
        for (const [x, dy, r, i] of [[-0.95, 0.12, 0.72, 0], [0.95, 0.1, 0.72, 1], [0, 0, 1, 2]] as const) k.rose(x * s, y + dy * s - s * 0.5, r * s, i === 2 ? accent : contrastingColor(icing, [pale(accent, 0.45), white], 1.15), a * 5 + i * 2);
      };
      if (design === 0) {
        // Three tiers with garlands and pearls
        const tiers = [[0.6, 0.2, base], [0.44, -0.2, 0.2], [0.28, -0.56, -0.2]] as const;
        tiers.forEach(([w, top, foot], i) => {
          k.tier(w, top, foot, icing);
          k.swags(w, top + 0.05, 5 - i, 0.075, 0.03 * big + 0.008, trim, (x, y) => (piping > 0.55 ? k.rosette(x, y, 0.042, accent, x * 9) : k.pearl(x, y, 0.022, accent)));
          k.pearls(w, top + 0.004, 0.02, trim);
          k.shells(w, foot - 0.012, 0.042, trim);
        });
        posy(-0.58, 0.15);
      } else if (design === 1) {
        // Ruffled skirt under a smooth tier with a trail of roses
        k.tier(0.58, 0.1, base, icing);
        k.ruffles(0.58, 0.1, base - 0.1, rich(6, 3), [contrastingColor(icing, [pale(accent, 0.5), white], 1.1), icing]);
        fill(ctx, pale(icing, 0.42), oval(0, 0.1, 0.58, 0.116));
        k.tier(0.38, -0.38, 0.1, icing);
        k.shells(0.38, 0.088, 0.04, trim);
        k.pearls(0.38, -0.376, 0.018, trim);
        const n = rich(9, 4);
        for (let i = 0; i < n; i++) {
          const t = i / (n - 1);
          k.rose(mix(-0.12, 0.42, t) + Math.sin(i * 2.1) * 0.05, mix(-0.44, 0.38, t), 0.075 + 0.03 * Math.sin(i * 1.7 + b * 6), i % 2 ? accent : contrastingColor(icing, [pale(accent, 0.4), white], 1.15), i * 1.3);
        }
        k.kiss(-0.2, -0.36, 0.06, trim);
        k.kiss(0.22, -0.36, 0.06, trim);
      } else if (design === 2) {
        // Tall cake with glaze that drips, rosettes and sprinkles
        const w = 0.46;
        k.tier(w, -0.24, base, icing);
        const n = rich(36, 10);
        const spots = rolls(own, 72);
        if (k.px < 0.03) for (let i = 0; i < n; i++) {
          const roll = spots[(i + 36) % spots.length];
          at(ctx, (spots[i] - 0.5) * w * 1.86, 0.62 - roll ** 1.6 * 0.5, spots[i] * 9, 1, () => fill(ctx, pick([accent, trim, gold, colors.leaf], roll), slab(-0.02, -0.007, 0.04, 0.014, 0.007)));
        }
        if (isCut) k.cut(w, -0.24, base, dress, pale(plate, 0.35));
        k.drip(w, -0.24, 0.24, contrastingColor(icing, [brown, accent], 1.5), a);
        if (isCut) k.cut(w, -0.24, base, dress, pale(plate, 0.35));
        cherries(w, -0.26, rich(4, 2), 0.1);
        k.shells(w, base - 0.012, 0.045, trim);
      } else if (design === 3) {
        // Covered with rosettes
        for (const [w, top, foot] of [[0.56, 0.14, base], [0.36, -0.3, 0.14]] as const) {
          k.tier(w, top, foot, deep(icing, 0.08));
          const s = 0.068 + (1 - piping) * 0.02;
          const rows = Math.round((foot - top) / (s * 1.72));
          for (let row = 0; row < Math.min(rows, rows * (0.2 + piping)); row++) {
            const tint = lerpColor(icing, contrastingColor(icing, [pale(accent, 0.3), white], 1.1), row / Math.max(1, rows - 1));
            k.round(w, foot - s * 0.86 - (row * (foot - top - s * 0.7)) / rows, Math.round((w * 2.76) / (s * 1.86)) + (row % 2), (x, y, squeeze, i) => {
              ctx.save();
              ctx.translate(x, y);
              ctx.scale(0.42 + squeeze * 0.58, 1);
              k.rosette(0, 0, s, tint, i * 0.8 + row);
              ctx.restore();
            }, 1.36);
          }
        }
        cherries(0.32, -0.32, 3, 0.088);
      } else if (design === 4) {
        // Upright ridges between shell borders
        for (const [w, top, foot] of [[0.56, 0.12, base], [0.37, -0.34, 0.12]] as const) {
          k.tier(w, top, foot, icing);
          k.round(w, 0, rich(17, 9), (x, y, squeeze, i) => {
            const tint = i % 2 ? trim : icing;
            fill(ctx, deep(tint, 0.18), slab(x - 0.022 * squeeze, y + top, 0.05 * squeeze, foot - top, 0.02 * squeeze));
            fill(ctx, tint, slab(x - 0.024 * squeeze, y + top, 0.036 * squeeze, foot - top, 0.016 * squeeze));
          }, 1.38);
          k.shells(w, foot - 0.014, 0.05, trim);
          k.shells(w, top + 0.004, 0.044, contrastingColor(icing, [accent, trim], 1.2));
        }
        k.bow(0, 0.04, 0.17, accent);
        cherries(0.34, -0.36, 3, 0.09);
      } else if (design === 5) {
        // Double garlands and bows, the old school of piping
        for (const [w, top, foot] of [[0.6, 0.06, base], [0.4, -0.42, 0.06]] as const) {
          k.tier(w, top, foot, icing);
          const n = w > 0.5 ? 4 : 3;
          if (piping > 0.45) k.swags(w, top + 0.11, n, 0.12, 0.026, contrastingColor(icing, [pale(accent, 0.4), white], 1.12), () => undefined);
          k.swags(w, top + 0.06, n, 0.09, 0.034, trim, (x, y) => k.bow(x, y, 0.062, accent));
          k.shells(w, top + 0.002, 0.046, trim);
          k.shells(w, foot - 0.014, 0.054, contrastingColor(icing, [accent, trim], 1.2));
        }
        cherries(0.38, -0.44, rich(4, 2), 0.082);
      } else if (design === 6) {
        // Bare layers with cream piped in between and fruit on top
        const w = 0.55;
        const rows = 3;
        const h = 0.78 / rows;
        for (let i = rows - 1; i >= 0; i--) {
          const top = base - 0.78 + i * h;
          k.tier(w, top + 0.06, top + h, colors.sponge);
          k.round(w * 0.98, top + 0.05, rich(13, 8), (x, y, squeeze) => k.shell(x, y, 0.056, 0, white, 0.6 + squeeze * 0.4), 1.42);
          fill(ctx, white, oval(0, top + 0.03, w * 0.97, w * RATIO * 0.94));
        }
        if (isCut) k.cut(w, base - 0.78 + 0.02, base, { ...dress, icing: white }, pale(plate, 0.35));
        const spots = rolls(own, 16);
        for (let i = 0; i < 9; i++) {
          const [angle, far] = [i * 2.4, Math.sqrt(i / 9) * 0.42];
          const [x, y] = [Math.cos(angle) * far, base - 0.81 + Math.sin(angle) * far * 0.26];
          if (spots[i] < 0.6) at(ctx, x, y - 0.03, (spots[i + 4] - 0.5) * 0.9, 0.082, () => {
            fill(ctx, deep(red, 0.24), closed([0, -0.95], [0.8, 0.2, 0.96, 0.9, 0, 0.9], [-0.96, 0.9, -0.8, 0.2, 0, -0.95]));
            fill(ctx, red, closed([-0.05, -0.86], [0.6, 0.2, 0.7, 0.78, -0.06, 0.78], [-0.9, 0.78, -0.76, 0.2, -0.05, -0.86]));
            for (const [sx, sy] of [[-0.3, 0.3], [0.14, 0.1], [0.2, 0.52], [-0.1, -0.24]]) fill(ctx, gold, oval(sx, sy, 0.07, 0.11));
          });
          else k.pearl(x, y - 0.014, 0.05, blue);
        }
        for (const x of [-0.3, 0.06, 0.34]) k.kiss(x, base - 0.76, 0.07, trim);
      } else {
        // Quilted icing with pearls and a large bow
        const [w, top] = [0.5, -0.12];
        for (const [half, up, low] of [[w, top, base], [0.32, -0.46, top]] as const) {
          k.tier(half, up, low, icing);
          const wall: Trace = (p) => {
            p.moveTo(-half, up);
            p.lineTo(-half, low);
            p.ellipse(0, low, half, half * RATIO, 0, Math.PI, 0, true);
            p.lineTo(half, up);
            p.ellipse(0, up, half, half * RATIO, 0, 0, Math.PI);
            p.closePath();
          };
          within(ctx, wall, () => {
            const cell = 0.15;
            stroke(ctx, deep(icing, 0.18), k.wide(0.012), (p) => {
              for (let i = -9; i <= 9; i++) for (const dir of [-1, 1]) {
                p.moveTo(i * cell - dir * 0.7, up - 0.1);
                p.lineTo(i * cell + dir * 0.7, up - 0.1 + 1.4);
              }
            });
            if (piping > 0.4) for (let i = -6; i <= 6; i++) for (let j = 0; j < 12; j++) k.pearl(i * cell + (j % 2 ? cell / 2 : 0) + 0.05, up - 0.1 + j * cell, 0.014, trim);
          });
          k.pearls(half, up + 0.002, 0.024, trim);
          k.pearls(half, low - 0.016, 0.03, trim);
        }
        k.bow(0, top + 0.12, 0.26, accent);
        k.rosette(0, -0.5, 0.1, trim, a);
        for (const x of [-0.17, 0.17]) k.rosette(x, -0.47, 0.08, trim, b + x);
        k.cherry(0.01, -0.58, 0.05);
      }
    };

    /** Cakes from above */
    const above = (k: Baker, design: number, dress: Dress, own: Rand, isCut: boolean) => {
      const { icing, trim, accent } = dress;
      const [a, b, d] = rolls(own, 3);
      const plate = standFor(icing, d);
      // Doily
      const lace: Trace = (p) => {
        for (let i = 0; i < 22; i++) {
          const [s, e] = [(i / 22) * TAU, ((i + 1) / 22) * TAU];
          if (!i) p.moveTo(0.92, 0);
          p.quadraticCurveTo(Math.cos((s + e) / 2) * 1.08, Math.sin((s + e) / 2) * 1.08, Math.cos(e) * 0.92, Math.sin(e) * 0.92);
        }
        p.closePath();
      };
      k.shade(lace, 0.04, 0.07, night ? 0.45 : 0.2);
      fill(ctx, plate, lace);
      const hole = contrastingColor(plate, [deep(plate, 0.24), pale(plate, 0.5)], 1.2);
      for (let i = 0; i < 22; i++) fill(ctx, hole, oval(Math.cos(((i + 0.5) / 22) * TAU) * 0.925, Math.sin(((i + 0.5) / 22) * TAU) * 0.925, 0.026));
      if (design === 0) {
        // Heart with a shell border
        k.shade(heartPath(0.84), 0.03, 0.09, 0.34);
        ctx.save();
        ctx.translate(0, 0.045);
        fill(ctx, deep(icing, 0.24), heartPath(0.82));
        ctx.restore();
        fill(ctx, icing, heartPath(0.82));
        fill(ctx, pale(icing, 0.24), heartPath(0.62));
        const rim: Dot[] = [];
        const half: readonly (readonly [Dot, Dot, Dot, Dot])[] = [
          [[0, 0.88], [-0.52, 0.54], [-1.04, 0.18], [-0.98, -0.34]],
          [[-0.98, -0.34], [-0.92, -0.84], [-0.26, -0.88], [0, -0.46]],
        ];
        for (const [p0, p1, p2, p3] of half) for (let i = 0; i < 24; i++) {
          const t = i / 24;
          const m = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
          rim.push([p0[0] * m[0] + p1[0] * m[1] + p2[0] * m[2] + p3[0] * m[3], p0[1] * m[0] + p1[1] * m[1] + p2[1] * m[2] + p3[1] * m[3]]);
        }
        const outline = [...rim, ...rim.map(([x, y]): Dot => [-x, y]).reverse()];
        const along = (scale: number, step: number, draw: (x: number, y: number, turn: number, i: number) => void) => {
          let walked = step;
          let count = 0;
          for (let i = 0; i < outline.length; i++) {
            const [p, q] = [outline[i], outline[(i + 1) % outline.length]];
            const len = Math.hypot(q[0] - p[0], q[1] - p[1]) * scale;
            walked += len;
            if (walked >= step) {
              walked -= step;
              draw(p[0] * scale, p[1] * scale, Math.atan2(q[1] - p[1], q[0] - p[0]), count++);
            }
          }
        };
        along(0.83, 0.108, (x, y, turn) => k.shell(x, y, 0.078, turn, trim));
        if (piping > 0.5) along(0.6, 0.075, (x, y) => k.pearl(x, y, 0.022, accent));
        const n = rich(6, 2);
        for (let i = 0; i < n; i++) {
          const angle = (i / n) * TAU + 0.6;
          k.rosette(Math.cos(angle) * 0.29, -0.08 + Math.sin(angle) * 0.24, 0.115, i % 2 ? accent : trim, angle);
        }
        k.rose(0, -0.08, 0.17, accent, a * 6);
        k.cherry(-0.49, -0.42, 0.055);
        k.cherry(0.49, -0.42, 0.055);
        return;
      }
      // Round cakes, a wedge may be missing
      const [from, to] = [0.5 + b * 1.2, 1.28 + b * 1.2];
      const whole: Trace = isCut
        ? (p) => {
            p.moveTo(0, 0);
            p.arc(0, 0, 0.9, to, from + TAU);
            p.closePath();
          }
        : oval(0, 0, 0.9);
      const r = 0.76;
      ctx.save();
      ctx.translate(0.03, 0.08);
      within(ctx, whole, () => fill(ctx, withAlpha(shadow, 0.34), oval(0, 0, r)));
      ctx.restore();
      if (isCut) {
        // The cut goes down to the plate: a strip of layers under the far edge
        for (const angle of [from, to]) {
          const [x, y] = [Math.cos(angle) * r, Math.sin(angle) * r];
          k.layers([0, 0], [x, y], 0.13, dress, angle === from ? 0 : 0.12);
        }
      }
      within(ctx, whole, () => {
        fill(ctx, deep(icing, 0.24), oval(0, 0.04, r));
        fill(ctx, icing, oval(0, 0, r));
        if (design === 1) {
          // Rings of rosettes
          const outer = 14;
          for (let i = 0; i < outer; i++) k.rosette(Math.cos((i / outer) * TAU) * 0.64, Math.sin((i / outer) * TAU) * 0.64, 0.14, i % 2 ? trim : contrastingColor(icing, [pale(accent, 0.3), white], 1.1), i * 1.7);
          fill(ctx, pale(icing, 0.3), oval(0, 0, 0.47));
          const n = rich(9, 3);
          if (piping > 0.45) for (let i = 0; i < 26; i++) k.pearl(Math.cos((i / 26) * TAU) * 0.45, Math.sin((i / 26) * TAU) * 0.45, 0.022, accent);
          for (let i = 0; i < n; i++) k.rosette(Math.cos((i / n) * TAU + 0.3) * 0.28, Math.sin((i / n) * TAU + 0.3) * 0.28, 0.1, accent, i * 1.3);
          k.rosette(0, 0, 0.15, trim, a * 5);
          k.cherry(0, -0.01, 0.07);
        } else if (design === 2) {
          // One flower of piped petals, ring in ring
          const rings = rich(6, 4);
          for (let ring = 0; ring < rings; ring++) {
            const far = r * (0.93 - ring / rings * 0.9);
            const count = Math.max(4, Math.round(far * 21));
            const size = (r / rings) * 0.92;
            const tint = lerpColor(icing, accent, (ring / rings) * 0.75);
            for (let i = 0; i < count; i++) {
              const angle = (i / count) * TAU + ring * 0.3;
              at(ctx, Math.cos(angle) * (far - size * 0.4), Math.sin(angle) * (far - size * 0.4), angle, size, () => {
                fill(ctx, deep(tint, 0.26), oval(0, 0.05, 0.98, 0.72));
                fill(ctx, tint, oval(0.06, -0.03, 0.86, 0.6));
                fill(ctx, pale(tint, 0.42), oval(0.42, -0.12, 0.3, 0.3));
              });
            }
          }
          for (let i = 0; i < 7; i++) k.pearl(Math.cos(i * 2.4) * Math.sqrt(i / 7) * 0.09, Math.sin(i * 2.4) * Math.sqrt(i / 7) * 0.09, 0.03, gold);
        } else {
          // Wreath of roses inside a shell border
          const n = 22;
          for (let i = 0; i < n; i++) k.shell(Math.cos((i / n) * TAU) * 0.69, Math.sin((i / n) * TAU) * 0.69, 0.098, (i / n) * TAU + TAU / 4, trim);
          fill(ctx, pale(icing, 0.3), oval(0, 0, 0.36));
          const count = rich(9, 5);
          for (let i = 0; i < count; i++) k.rose(Math.cos((i / count) * TAU) * 0.44, Math.sin((i / count) * TAU) * 0.44, i % 2 ? 0.1 : 0.14, i % 2 ? contrastingColor(icing, [pale(accent, 0.4), white], 1.15) : accent, i * 1.9);
          for (let i = 0; i < 5; i++) k.rosette(Math.cos(i * 1.257) * 0.13, Math.sin(i * 1.257) * 0.13, 0.075, trim, i);
        }
      });
      if (isCut) {
        stroke(ctx, deep(icing, 0.3), k.wide(0.012), (p) => {
          p.moveTo(Math.cos(from) * r, Math.sin(from) * r);
          p.lineTo(0, 0);
          p.lineTo(Math.cos(to) * r, Math.sin(to) * r);
        });
        fill(ctx, colors.sponge, oval(Math.cos((from + to) / 2) * 0.5, Math.sin((from + to) / 2) * 0.5, 0.02));
        fill(ctx, colors.sponge, oval(Math.cos((from + to) / 2 + 0.2) * 0.62, Math.sin((from + to) / 2 + 0.2) * 0.62, 0.014));
      }
    };

    /** The bag presses rosettes onto a tray */
    const atWork = (k: Baker, dress: Dress, own: Rand) => {
      const { trim, accent } = dress;
      const [a, flip] = rolls(own, 2);
      const tray = contrastingColor(bg, [lerpColor(white, dark, 0.16), pick(colors.accents, a), dark], 1.25);
      ctx.scale(flip < 0.5 ? 1 : -1, 1);
      ctx.rotate(-0.12);
      k.shade(slab(-0.86, -0.42, 1.6, 1.24, 0.1), 0.04, 0.07, night ? 0.45 : 0.2);
      fill(ctx, deep(tray, 0.2), slab(-0.86, -0.4, 1.6, 1.24, 0.1));
      fill(ctx, tray, slab(-0.86, -0.42, 1.6, 1.22, 0.1));
      const sheet = contrastingColor(tray, [white, pale(gold, 0.6), deep(tray, 0.3)], 1.15);
      fill(ctx, sheet, slab(-0.78, -0.35, 1.44, 1.08, 0.05));
      const cream = contrastingColor(sheet, [dress.icing, pale(accent, 0.3), accent], 1.3);
      const other = contrastingColor(sheet, [trim, accent], 1.3);
      let last: Dot = [0, 0];
      for (let i = 0; i < 9; i++) {
        const [x, y] = [-0.54 + (i % 4) * 0.33, 0.5 - Math.floor(i / 4) * 0.34];
        k.rosette(x, y, i === 8 ? 0.11 : 0.15, Math.floor(i / 4) % 2 ? other : cream, i * 0.9);
        last = [x, y];
      }
      const bag = contrastingColor(sheet, [accent, pick(colors.accents, a), dark], 1.6);
      at(ctx, last[0], last[1] - 0.02, -0.62, 1, () => {
        const cone = closed([-0.085, -0.16], [-0.18, -0.4, -0.34, -0.62, -0.31, -0.84], [-0.29, -1.0, -0.12, -1.02, -0.07, -1.05], [0.07, -1.05], [0.12, -1.02, 0.29, -1.0, 0.31, -0.84], [0.34, -0.62, 0.18, -0.4, 0.085, -0.16]);
        k.shade(cone, 0.07, 0.1, 0.24);
        // Nozzle with its star teeth
        fill(ctx, deep(colors.steel, 0.2), closed([-0.032, 0.0], [-0.016, -0.03], [0, 0], [0.016, -0.03], [0.032, 0], [0.09, -0.2], [-0.09, -0.2]));
        fill(ctx, colors.steel, closed([-0.03, -0.01], [-0.004, -0.02], [0.0, -0.2], [-0.085, -0.2]));
        fill(ctx, deep(bag, 0.22), cone);
        within(ctx, cone, () => {
          ctx.save();
          ctx.translate(-0.06, -0.02);
          fill(ctx, bag, cone);
          ctx.restore();
          const ink = contrastingColor(bag, [white, gold, dark], 1.6);
          for (let i = 0; i < 12; i++) fill(ctx, ink, oval(-0.24 + (i % 3) * 0.2 + (Math.floor(i / 3) % 2) * 0.1, -0.32 - Math.floor(i / 3) * 0.19, 0.024));
          ctx.lineCap = 'round';
          stroke(ctx, pale(bag, 0.5), k.wide(0.024), path([-0.13, -0.34], [-0.22, -0.54, -0.25, -0.72, -0.23, -0.84]));
        });
        // Twisted end
        fill(ctx, bag, closed([-0.07, -1.03], [-0.16, -1.12, -0.24, -1.2, -0.22, -1.3], [0, -1.24, 0.22, -1.32], [0.22, -1.2, 0.14, -1.12, 0.07, -1.03]));
        stroke(ctx, deep(bag, 0.3), k.wide(0.018), (p) => {
          for (const x of [-0.1, 0, 0.1]) {
            p.moveTo(x * 0.3, -1.05);
            p.lineTo(x, -1.24);
          }
        });
        fill(ctx, contrastingColor(bag, [gold, white, dark], 1.4), slab(-0.09, -1.07, 0.18, 0.045, 0.02));
      });
    };

    const small: ((k: Baker, dress: Dress, own: Rand) => void)[] = [
      // Slice on a plate
      (k, dress, own) => {
        const { icing, trim, accent } = dress;
        const [tint, flip] = rolls(own, 2);
        const plate = contrastingColor(bg, [pick(colors.accents, tint), white, dark], 1.3);
        ctx.scale(flip < 0.5 ? 1 : -1, 1);
        k.shade(oval(0, 0.52, 1, 0.36), 0.04, 0.09, night ? 0.45 : 0.2);
        fill(ctx, deep(plate, 0.22), oval(0, 0.53, 1, 0.36));
        fill(ctx, plate, oval(0, 0.48, 1, 0.35));
        fill(ctx, pale(plate, 0.35), oval(0, 0.47, 0.78, 0.25));
        const [tip, near, far]: Dot[] = [[-0.74, -0.16], [0.66, -0.06], [0.42, -0.4]];
        const h = 0.6;
        fill(ctx, withAlpha(shadow, 0.28), poly([[tip[0], tip[1] + h], [near[0], near[1] + h], [near[0] + 0.16, near[1] + h + 0.02], [0, 0.62]]));
        k.layers(tip, near, h, dress, 0);
        fill(ctx, deep(icing, 0.12), closed([...near], [near[0] + 0.08, -0.2, far[0] + 0.1, -0.36, ...far], [far[0] + 0.02, far[1] + h], [near[0], near[1] + h]));
        fill(ctx, pale(icing, 0.2), closed([...tip], [...near], [near[0] + 0.08, -0.22, far[0] + 0.12, -0.36, ...far]));
        k.kiss(0.42, -0.2, 0.22, trim);
        if (tint < 0.6) k.cherry(0.45, -0.56, 0.12);
        else k.rose(0.44, -0.5, 0.17, accent, tint * 9);
        for (let i = 0; i < 3; i++) k.pearl(-0.4 + i * 0.2, -0.17 - i * 0.04, 0.045, accent);
      },
      // Cupcake
      (k, dress, own) => {
        const { trim, accent } = dress;
        const [tint, art] = rolls(own, 2);
        const paper = contrastingColor(bg, [pick(colors.accents, tint), white, dark], 1.3);
        const cream = contrastingColor(bg, [dress.icing, trim], 1.12);
        fill(ctx, withAlpha(shadow, night ? 0.45 : 0.2), oval(0.06, 0.86, 0.6, 0.12));
        const cup = closed([-0.7, 0.12], [0.7, 0.12], [0.5, 0.86], [0, 0.96, -0.5, 0.86]);
        fill(ctx, paper, cup);
        within(ctx, cup, () => fill(ctx, deep(paper, 0.22), (p) => {
          for (let i = -4; i <= 4; i++) {
            p.moveTo(i * 0.17, 0.1);
            p.lineTo(i * 0.17 + 0.08, 0.1);
            p.lineTo(i * 0.125 + 0.05, 1);
            p.lineTo(i * 0.125, 1);
            p.closePath();
          }
        }));
        k.kiss(0, 0.16, 0.74, cream);
        for (let i = 0; i < 8; i++) fill(ctx, pick([accent, gold, colors.leaf], (i * 0.37) % 1), oval(-0.5 + (i % 4) * 0.3, -0.02 - Math.floor(i / 4) * 0.38, 0.055, 0.025, i));
        if (art < 0.5) k.cherry(0.02, -0.9, 0.16);
        else k.rose(0.04, -0.84, 0.24, accent, art * 9);
      },
      // Large rosette
      (k, dress) => {
        k.rosette(0, 0, 0.86, contrastingColor(bg, [dress.icing, dress.trim, dress.accent], 1.2));
        k.pearl(0, 0, 0.13, dress.accent);
      },
      // Buttercream rose
      (k, dress, own) => k.rose(0, 0, 0.78, contrastingColor(bg, [dress.accent, dress.icing], 1.3), own() * TAU),
      // Macarons
      (k, dress, own) => {
        const [turn] = rolls(own, 1);
        for (const [x, y, t, i] of [[-0.34, 0.24, -0.2, 0], [0.34, -0.12, 0.3, 1]] as const) at(ctx, x, y, t + turn * 0.4, 0.58, () => {
          const shellColor = contrastingColor(bg, [i ? dress.icing : dress.accent, dress.accent, dress.trim, white], 1.4);
          k.shade(slab(-0.95, -0.66, 1.9, 1.32, 0.5), 0.08, 0.14, night ? 0.45 : 0.2);
          fill(ctx, deep(shellColor, 0.2), closed([-0.95, 0.2], [0.95, 0.2], [0.92, 0.72, 0.5, 0.72, 0, 0.72], [-0.5, 0.72, -0.92, 0.72, -0.95, 0.2]));
          fill(ctx, shellColor, closed([-0.95, -0.14], [-0.92, -0.7, -0.5, -0.72, 0, -0.72], [0.5, -0.72, 0.92, -0.7, 0.95, -0.14]));
          fill(ctx, contrastingColor(shellColor, [white, colors.sponge, dark], 1.2), slab(-0.86, -0.13, 1.72, 0.32, 0.12));
          for (let j = 0; j < 9; j++) {
            fill(ctx, deep(shellColor, 0.08), oval(-0.84 + j * 0.21, -0.15, 0.12, 0.07));
            fill(ctx, deep(shellColor, 0.26), oval(-0.84 + j * 0.21, 0.2, 0.12, 0.07));
          }
          fill(ctx, withAlpha(white, 0.65), oval(-0.36, -0.5, 0.26, 0.08, -0.1));
        });
      },
    ];

    for (const { x, y, r, rotation, tier, rand: own } of [...items].reverse()) {
      const [what, icingRoll, trimRoll, second] = rolls(own, 4);
      const inner = forkRand(own);
      ctx.save();
      ctx.translate(x, y);
      if (tier === 0) {
        const size = r * tierSize;
        // The place deals the design, so neighbours differ
        const deal = (((shift * 7 + ((x - width / 2) / unit) * 0.71 + ((y - height / 2) / unit) * 1.23) % 1) + 1) % 1;
        const dress = dressOf((deal * 4.3 + icingRoll * 0.2) % 1, trimRoll);
        const k = new Baker(ctx, colors, 1 / size, piping);
        ctx.scale(size, size);
        const slot = Math.floor(((deal + what * 0.12) % 1) * 13);
        const isCut = second < 0.1 + slices * 0.8;
        if (slot === 12) atWork(k, dress, inner);
        else if (slot % 3 === 2) at(ctx, 0, 0, (rotation - Math.PI) * 0.12, 0.96, () => above(k, Math.floor(slot / 3), dress, inner, isCut));
        else upright(k, [0, 4, 0, 2, 5, 0, 1, 3, 0, 6, 7][slot] ?? 5, dress, inner, isCut);
      } else if (tier === 1) {
        const size = r * 0.94;
        ctx.scale(size, size);
        const k = new Baker(ctx, colors, 1 / size, piping);
        const dress = dressOf(icingRoll, trimRoll);
        if (what < 0.12 + slices * 0.44) small[0](k, dress, inner);
        else pick(small.slice(1), second)(k, dress, inner);
      } else if (tier === 2) {
        const k = new Baker(ctx, colors, 1, piping);
        const accent = contrastingColor(bg, [pick(colors.accents, trimRoll), light, dark], 1.3);
        const cream = contrastingColor(bg, [pick(colors.icings, icingRoll), accent], 1.2);
        if (r > 3) {
          if (what < 0.12 + piping * 0.48) k.rosette(0, 0, r * 0.78, cream, rotation);
          else if (what < 0.28 + piping * 0.5) k.rose(0, 0, r * 0.7, accent, rotation);
          else if (what < 0.84) k.cherry(-r * 0.1, r * 0.3, r * 0.42);
          else for (const [dx, dy, s] of [[-0.42, 0.06, 0.3], [0.28, -0.3, 0.26], [0.34, 0.42, 0.22]]) k.pearl(dx * r, dy * r, r * s, second < 0.5 ? cream : accent);
        }
      } else if (r > 2) {
        const color = contrastingColor(bg, [pick(colors.accents, trimRoll), light, dark], 1.3);
        if (what < 0.35) new Baker(ctx, colors, 1, piping).pearl(0, 0, r * 0.5, color);
        else at(ctx, 0, 0, rotation, 1, () => fill(ctx, color, slab(-r * 0.7, -r * 0.18, r * 1.4, r * 0.36, r * 0.18)));
      }
      ctx.restore();
    }
  },
};
