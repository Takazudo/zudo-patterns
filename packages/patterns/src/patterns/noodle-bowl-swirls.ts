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
  { type: 'slider', key: 'bowlSize', label: 'Bowl Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'strands', label: 'Strands (few thick to many thin)', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'toppings', label: 'Toppings', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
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

interface Soup {
  broth: string;
  deep: string;
  oil: string;
}
interface Colors extends Palette {
  noodle: string;
  noodleEdge: string;
  noodleLight: string;
  soups: Soup[];
  gold: string;
  red: string;
  pink: string;
  green: string;
  leaf: string;
  nori: string;
  meat: string;
  brown: string;
  cream: string;
  glazes: string[];
}

type Topping = 'egg' | 'nori' | 'naruto' | 'chashu' | 'onion' | 'shrimp' | 'greens' | 'shiitake' | 'corn' | 'tofu' | 'chili' | 'bamboo' | 'lime';
const RECIPES: readonly (readonly Topping[])[] = [
  ['nori', 'egg', 'chashu', 'naruto', 'onion', 'bamboo'],
  ['shrimp', 'lime', 'egg', 'chili', 'greens', 'onion'],
  ['corn', 'egg', 'nori', 'onion', 'chashu', 'greens'],
  ['tofu', 'shiitake', 'greens', 'onion', 'chili', 'naruto'],
  ['nori', 'naruto', 'shiitake', 'onion', 'egg', 'tofu'],
  ['chashu', 'greens', 'egg', 'chili', 'onion', 'corn'],
  ['egg', 'shrimp', 'nori', 'naruto', 'onion', 'lime'],
];

const spiral = (turns: number, r: number, start: number): Trace => (c) => {
  const n = Math.round(turns * 22);
  for (let i = 0; i <= n; i++) {
    const a = start + (i / n) * turns * TAU;
    c.lineTo(Math.cos(a) * r * (i / n), Math.sin(a) * r * (i / n));
  }
};

class Cook {
  constructor(
    readonly ctx: Ctx,
    readonly c: Colors,
    readonly px: number,
  ) {}

  wide(width: number, pixels = 0.8) {
    return Math.max(width, this.px * pixels);
  }

  shade(trace: Trace, dx: number, dy: number, alpha = 0.26) {
    const { ctx, c } = this;
    ctx.save();
    ctx.translate(dx, dy);
    fill(ctx, withAlpha(c.shadow, alpha), trace);
    ctx.restore();
  }

  /**
   * Parallel strands along a line. It is laid piece by piece, so where the line meets itself the later
   * piece runs over the earlier one, with a dark gap at both sides.
   */
  bundle(line: readonly Dot[], width: number, count: number, gap: string, seed: number, pieces: number, frayed: number) {
    const { ctx, c, px } = this;
    const last = line.length - 1;
    const normals = line.map((_, i): Dot => {
      const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(last, i + 1)]];
      const n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [-(b[1] - a[1]) / n, (b[0] - a[0]) / n];
    });
    const s = width / count;
    const strand = (from: number, to: number, shift: number): Trace => (p) => {
      for (let k = 0; k < count; k++) {
        // Loose ends: no two strands stop at the same place.
        const [head, tail] = [Math.floor(frayed * (0.5 + 0.5 * Math.sin(k * 2.7 + seed * 40))), last - Math.floor(frayed * (0.5 + 0.5 * Math.sin(k * 4.1 + seed * 70)))];
        const [first, end] = [Math.max(from, head), Math.min(to, tail)];
        for (let i = first; i <= end; i++) {
          const off = (k - (count - 1) / 2) * s + shift + s * 0.2 * Math.sin(i * 0.21 + k * 2.1 + seed * 9);
          const [x, y] = [line[i][0] + normals[i][0] * off, line[i][1] + normals[i][1] * off];
          if (i === first) p.moveTo(x, y);
          else p.lineTo(x, y);
        }
      }
    };
    const middle = (from: number, to: number): Trace => (p) => {
      for (let i = from; i <= to; i++) p.lineTo(line[i][0], line[i][1]);
    };
    ctx.lineCap = 'butt';
    const size = last / pieces;
    for (let piece = 0; piece < pieces; piece++) {
      const from = Math.max(0, Math.floor(piece * size) - 1);
      const to = Math.min(last, Math.ceil((piece + 1) * size));
      const skip = piece ? 2 : 0;
      const [a, b] = [Math.max(from + skip, frayed * 0.6), Math.min(to, last - frayed * 0.6)];
      if (b - a > 1) stroke(ctx, gap, width + this.wide(0.045), middle(Math.round(a), Math.round(b)));
      stroke(ctx, c.noodleEdge, s * 1.12, strand(from, to, 0));
      stroke(ctx, c.noodle, Math.max(s * 0.72, px * 0.7), strand(from, to, 0));
      if (s > px * 3) stroke(ctx, c.noodleLight, s * 0.24, strand(from, to, -s * 0.13));
    }
    ctx.lineCap = 'round';
  }

  egg(r: number) {
    const { ctx, c } = this;
    const outline = closed([0, -1.12], [0.62, -1.08, 0.98, -0.3, 0.92, 0.24], [0.86, 0.72, 0.46, 0.98, 0, 0.98], [-0.46, 0.98, -0.86, 0.72, -0.92, 0.24], [-0.98, -0.3, -0.62, -1.08, 0, -1.12]);
    at(ctx, 0, 0, 0, r, () => {
      this.shade(outline, 0.1, 0.14);
      fill(ctx, lerpColor(c.cream, c.brown, 0.42), outline);
      ctx.save();
      ctx.scale(0.9, 0.91);
      fill(ctx, c.white, outline);
      ctx.restore();
      fill(ctx, c.deep(c.gold, 0.2), oval(0, 0.12, 0.56));
      fill(ctx, c.gold, oval(-0.02, 0.09, 0.51));
      fill(ctx, lerpColor(c.gold, c.red, 0.32), oval(0.05, 0.16, 0.3));
      fill(ctx, c.white, oval(-0.2, -0.1, 0.13, 0.08, -0.7));
    });
  }

  naruto(r: number, turn: number) {
    const { ctx, c } = this;
    const outline: Trace = (p) => {
      for (let i = 0; i < 72; i++) {
        const a = (i / 72) * TAU;
        const d = 0.94 + 0.07 * Math.cos(a * 12);
        p.lineTo(Math.cos(a) * d, Math.sin(a) * d);
      }
      p.closePath();
    };
    at(ctx, 0, 0, turn, r, () => {
      this.shade(outline, 0.1, 0.13);
      fill(ctx, c.deep(c.cream, 0.14), outline);
      ctx.save();
      ctx.scale(0.93, 0.93);
      fill(ctx, c.white, outline);
      ctx.restore();
      ctx.lineCap = 'round';
      stroke(ctx, c.pink, 0.17, spiral(1.9, 0.64, 0));
    });
  }

  chashu(r: number, seed: number) {
    const { ctx, c } = this;
    const outline: Trace = (p) => {
      for (let i = 0; i < 40; i++) {
        const a = (i / 40) * TAU;
        const d = 0.95 + 0.05 * Math.sin(a * 3 + seed * 9) + 0.03 * Math.sin(a * 5 + seed * 20);
        p.lineTo(Math.cos(a) * d, Math.sin(a) * d * 0.9);
      }
      p.closePath();
    };
    at(ctx, 0, 0, seed * TAU, r, () => {
      this.shade(outline, 0.09, 0.13);
      fill(ctx, c.deep(c.meat, 0.36), outline);
      ctx.save();
      ctx.scale(0.88, 0.88);
      fill(ctx, c.meat, outline);
      ctx.restore();
      ctx.lineCap = 'round';
      stroke(ctx, lerpColor(c.meat, c.cream, 0.72), 0.13, (p) => {
        for (let i = 0; i <= 40; i++) {
          const a = i * 0.26;
          const d = 0.16 + (i / 40) * 0.5;
          p.lineTo(Math.cos(a) * d, Math.sin(a) * d * 0.88);
        }
      });
      stroke(ctx, c.deep(c.meat, 0.16), 0.05, (p) => {
        p.moveTo(-0.6, 0.36);
        p.lineTo(-0.36, 0.2);
        p.moveTo(0.52, -0.46);
        p.lineTo(0.3, -0.3);
      });
    });
  }

  nori(r: number) {
    const { ctx, c } = this;
    const sheet = closed([-0.56, -1], [0, -1.05, 0.56, -1], [0.6, 0, 0.55, 1], [0, 0.95, -0.55, 1], [-0.6, 0, -0.56, -1]);
    at(ctx, 0, 0, 0, r, () => {
      this.shade(sheet, 0.07, 0.1);
      fill(ctx, c.nori, sheet);
      ctx.lineCap = 'round';
      stroke(ctx, c.pale(c.nori, 0.24), 0.035, (p) => {
        for (const [x, y] of [[-0.3, -0.7], [0.1, -0.5], [-0.1, -0.1], [0.3, 0.1], [-0.34, 0.3], [0.05, 0.6]]) {
          p.moveTo(x, y);
          p.lineTo(x + 0.14, y + 0.05);
        }
      });
      stroke(ctx, c.pale(c.nori, 0.4), 0.05, path([-0.5, -0.94], [-0.54, 0, -0.49, 0.9]));
    });
  }

  ring(x: number, y: number, r: number, color: string) {
    const { ctx, c, px } = this;
    if (r < px * 0.8) return;
    fill(ctx, withAlpha(c.shadow, 0.26), oval(x + r * 0.16, y + r * 0.22, r));
    fill(ctx, color, oval(x, y, r));
    fill(ctx, c.pale(color, 0.72), oval(x, y, r * 0.68));
    if (r > px * 2) fill(ctx, color, oval(x + r * 0.04, y + r * 0.04, r * 0.3));
  }

  shrimp(r: number) {
    const { ctx, c } = this;
    const body = closed([-0.78, 0.5], [-1.1, -0.2, -0.7, -0.94, 0, -0.94], [0.62, -0.94, 0.98, -0.44, 0.88, 0.1], [0.84, 0.4, 0.66, 0.56, 0.5, 0.6], [0.44, 0.4, 0.44, 0.2, 0.36, 0], [0.24, -0.34, -0.16, -0.34, -0.26, 0], [-0.34, 0.3, -0.5, 0.48, -0.78, 0.5]);
    at(ctx, 0, 0, 0, r, () => {
      this.shade(body, 0.08, 0.12);
      for (const turn of [0.35, -0.15]) at(ctx, 0.52, 0.56, turn, 1, () => {
        fill(ctx, c.deep(c.pink, 0.16), closed([-0.06, 0], [-0.26, 0.3, -0.2, 0.56, 0.02, 0.62], [0.2, 0.44, 0.18, 0.2, 0.08, 0]));
      });
      fill(ctx, c.pink, body);
      within(ctx, body, () => {
        ctx.lineCap = 'round';
        stroke(ctx, c.pale(c.pink, 0.66), 0.12, (p) => {
          for (const a of [3.0, 3.6, 4.2, 4.8, 5.5, 6.2]) {
            p.moveTo(Math.cos(a) * 0.28, Math.sin(a) * 0.28 + 0.02);
            p.lineTo(Math.cos(a) * 1.06, Math.sin(a) * 1.06);
          }
        });
        stroke(ctx, c.pale(c.pink, 0.3), 0.1, (p) => p.arc(0.02, 0.02, 0.86, 3.5, 4.9));
      });
    });
  }

  greens(r: number) {
    const { ctx, c } = this;
    const blade = closed([0, 0.1], [-0.8, 0, -0.98, -0.6, -0.5, -0.9], [-0.2, -1.12, 0.2, -1.12, 0.5, -0.9], [0.98, -0.6, 0.8, 0, 0, 0.1]);
    const stem = closed([-0.16, -0.5], [-0.34, 0.2, -0.4, 0.6, -0.24, 0.94], [0, 1.06, 0.24, 0.94], [0.4, 0.6, 0.34, 0.2, 0.16, -0.5]);
    at(ctx, 0, 0, 0, r, () => {
      this.shade(blade, 0.08, 0.12);
      this.shade(stem, 0.08, 0.12);
      fill(ctx, c.green, blade);
      fill(ctx, c.leaf, closed([-0.06, 0], [-0.62, -0.1, -0.76, -0.58, -0.42, -0.8], [-0.28, -0.5, -0.2, -0.3, -0.06, 0]));
      fill(ctx, c.pale(c.leaf, 0.72), stem);
      stroke(ctx, c.pale(c.leaf, 0.3), 0.06, (p) => {
        p.moveTo(-0.08, -0.3);
        p.quadraticCurveTo(-0.16, 0.4, -0.12, 0.86);
        p.moveTo(0.1, -0.1);
        p.quadraticCurveTo(0.14, 0.4, 0.12, 0.84);
        p.moveTo(0, -0.5);
        p.lineTo(0, -0.88);
        p.moveTo(0.06, -0.42);
        p.lineTo(0.42, -0.7);
      });
    });
  }

  shiitake(r: number, turn: number) {
    const { ctx, c } = this;
    at(ctx, 0, 0, turn, r, () => {
      this.shade(oval(0, 0, 0.94), 0.09, 0.13);
      fill(ctx, c.deep(c.brown, 0.24), oval(0, 0, 0.94));
      fill(ctx, c.brown, oval(-0.03, -0.04, 0.84));
      for (let i = 0; i < 3; i++) at(ctx, 0, 0, (i / 3) * Math.PI, 1, () => {
        fill(ctx, c.cream, closed([-0.64, 0], [0, -0.17, 0.64, 0], [0, 0.17, -0.64, 0]));
      });
    });
  }

  tofu(r: number, turn: number) {
    const { ctx, c } = this;
    at(ctx, 0, 0, turn, r, () => {
      this.shade(slab(-0.7, -0.7, 1.4, 1.4, 0.12), 0.1, 0.14);
      fill(ctx, c.deep(c.cream, 0.16), slab(-0.7, -0.7, 1.4, 1.4, 0.12));
      fill(ctx, c.white, slab(-0.7, -0.7, 1.24, 1.2, 0.12));
      fill(ctx, withAlpha(c.green, 0.8), oval(-0.2, -0.1, 0.12, 0.07, 0.6));
      fill(ctx, withAlpha(c.green, 0.8), oval(0.16, 0.16, 0.1, 0.06, -0.6));
    });
  }

  lime(r: number, turn: number) {
    const { ctx, c } = this;
    at(ctx, 0, 0, turn, r, () => {
      this.shade(oval(0, 0, 0.92), 0.09, 0.13);
      fill(ctx, c.green, oval(0, 0, 0.92));
      fill(ctx, c.white, oval(0, 0, 0.78));
      for (let i = 0; i < 8; i++) {
        const [a, b] = [(i / 8) * TAU + 0.08, ((i + 1) / 8) * TAU - 0.08];
        fill(ctx, c.pale(c.leaf, 0.3), closed([Math.cos((a + b) / 2) * 0.1, Math.sin((a + b) / 2) * 0.1], [Math.cos(a) * 0.66, Math.sin(a) * 0.66], [Math.cos((a + b) / 2) * 0.78, Math.sin((a + b) / 2) * 0.78, Math.cos(b) * 0.66, Math.sin(b) * 0.66]));
      }
    });
  }

  chili(x: number, y: number, r: number) {
    const { ctx, c, px } = this;
    if (r < px) return;
    fill(ctx, c.red, oval(x, y, r, r * 0.84));
    fill(ctx, c.pale(c.red, 0.75), oval(x, y, r * 0.6, r * 0.48));
    fill(ctx, c.gold, oval(x + r * 0.16, y, r * 0.16));
  }

  bamboo(r: number) {
    const { ctx, c } = this;
    for (let i = 0; i < 4; i++) {
      at(ctx, (i - 1.5) * r * 0.46, (i % 2) * r * 0.16, 0.12 * (i - 1.5), r, () => {
        this.shade(slab(-0.2, -0.86, 0.4, 1.7, 0.08), 0.06, 0.1);
        fill(ctx, lerpColor(c.gold, c.brown, 0.4), slab(-0.2, -0.86, 0.4, 1.7, 0.08));
        fill(ctx, lerpColor(c.gold, c.brown, 0.16), slab(-0.2, -0.86, 0.26, 1.66, 0.08));
        fill(ctx, lerpColor(c.gold, c.brown, 0.56), slab(-0.13, -0.7, 0.05, 1.3, 0.02));
      });
    }
  }

  corn(r: number, seed: number) {
    const { ctx, c } = this;
    for (let i = 0; i < 15; i++) {
      const [a, d] = [i * 2.4 + seed * 9, Math.sqrt((i + 0.3) / 15) * r];
      at(ctx, Math.cos(a) * d, Math.sin(a) * d, a, r * 0.21, () => {
        fill(ctx, c.deep(c.gold, 0.28), slab(-0.78, -0.78, 1.7, 1.75, 0.6));
        fill(ctx, i % 4 ? c.gold : c.pale(c.gold, 0.3), slab(-0.85, -0.85, 1.6, 1.6, 0.6));
      });
    }
  }

  /** Ornament between two radii, `kind` picks one of nine */
  ornament(kind: number, ink: string, second: string, r0: number, r1: number) {
    const { ctx } = this;
    const mid = (r0 + r1) / 2;
    const h = (r1 - r0) / 2;
    const around = (count: number, draw: (i: number) => void) => {
      for (let i = 0; i < count; i++) at(ctx, Math.cos((i / count) * TAU) * mid, Math.sin((i / count) * TAU) * mid, (i / count) * TAU + TAU / 4, h, () => draw(i));
    };
    ctx.lineCap = 'round';
    if (kind === 0) {
      // Thunder key: square spirals
      ctx.lineJoin = 'miter';
      ctx.lineCap = 'butt';
      around(26, (i) => i % 2 === 0 ? stroke(ctx, ink, 0.26, path([-1.3, 0.72], [-1.3, -0.72], [0.84, -0.72], [0.84, 0.66], [-0.5, 0.66], [-0.5, -0.08], [0.14, -0.08])) : undefined);
      ctx.lineJoin = 'round';
    } else if (kind === 1) around(30, (i) => fill(ctx, i % 2 ? ink : second, oval(0, 0, i % 2 ? 0.52 : 0.3)));
    else if (kind === 2) {
      // Waves
      around(22, () => {
        fill(ctx, ink, (p) => p.arc(0, 0.8, 1.34, Math.PI, TAU));
        fill(ctx, second, (p) => p.arc(0, 0.8, 0.82, Math.PI, TAU));
        fill(ctx, ink, (p) => p.arc(0, 0.8, 0.38, Math.PI, TAU));
      });
    } else if (kind === 3) around(28, (i) => fill(ctx, i % 2 ? ink : second, poly([[-1, 0.8], [1, 0.8], [0, -0.8]])));
    else if (kind === 4) around(14, (i) => {
      if (i % 2) for (let k = 0; k < 5; k++) fill(ctx, ink, oval(Math.cos((k / 5) * TAU) * 0.52, Math.sin((k / 5) * TAU) * 0.52, 0.36));
      if (i % 2) fill(ctx, second, oval(0, 0, 0.24));
      else for (const x of [-0.7, 0, 0.7]) fill(ctx, ink, oval(x, 0, 0.17));
    });
    else if (kind === 5) around(44, (i) => fill(ctx, i % 3 ? ink : second, slab(-0.3, -0.86, 0.6, 1.72, 0.28)));
    else if (kind === 6) around(20, () => {
      fill(ctx, ink, poly([[-1.1, 0], [0, -0.82], [1.1, 0], [0, 0.82]]));
      fill(ctx, second, poly([[-0.5, 0], [0, -0.38], [0.5, 0], [0, 0.38]]));
    });
    else if (kind === 7) around(26, (i) => at(ctx, 0, 0, i % 2 ? 0.7 : -0.7, 1, () => fill(ctx, i % 2 ? ink : second, closed([0, -0.95], [0.62, -0.3, 0.5, 0.5, 0, 0.95], [-0.5, 0.5, -0.62, -0.3, 0, -0.95]))));
    else around(48, (i) => stroke(ctx, i % 2 ? ink : second, 0.3, path([-0.5, 0.7], [0.5, -0.7])));
  }
}

/** Centre lines for the noodles, in a bowl whose soup has radius 0.76 */
function swirl(kind: number, own: Rand): Dot[] {
  const [a, b, c, d] = rolls(own, 4);
  const line: Dot[] = [];
  const start = a * TAU;
  if (kind === 0 || kind === 3) {
    // Loops around the bowl, as a spirograph draws them
    const loops = kind === 0 ? 5 + Math.floor(b * 2) : 3;
    const [big, small] = kind === 0 ? [0.33 + c * 0.04, 0.29] : [0.27, 0.36];
    for (let i = 0; i <= 220; i++) {
      const t = (i / 220) * TAU * 0.985;
      const [x, y] = [Math.cos(t) * big + Math.cos(-loops * t + d) * small, Math.sin(t) * big + Math.sin(-loops * t + d) * small];
      line.push([x * Math.cos(start) - y * Math.sin(start), x * Math.sin(start) + y * Math.cos(start)]);
    }
  } else if (kind === 1) {
    // Combed and folded over, run after run
    const [runs, pitch] = [5, 0.25];
    for (let run = 0; run < runs; run++) {
      const y = (run - (runs - 1) / 2) * pitch;
      const half = Math.sqrt(Math.max(0.05, 0.42 - y * y)) - 0.03;
      const dir = run % 2 ? -1 : 1;
      for (let i = 0; i <= 26; i++) {
        const t = i / 26;
        line.push([dir * mix(-half, half, t), y + Math.sin(t * Math.PI * 2 + c * 6) * 0.035 + (t - 0.5) * 0.05]);
      }
      if (run < runs - 1) for (let i = 1; i < 9; i++) {
        const turn = (i / 9) * Math.PI;
        line.push([dir * (half + Math.sin(turn) * pitch * 0.5), y + 0.025 + (1 - Math.cos(turn)) * pitch * 0.5 - 0.05 * (i / 9)]);
      }
    }
    return line.map(([x, y]): Dot => [x * Math.cos(start) - y * Math.sin(start), x * Math.sin(start) + y * Math.cos(start)]);
  } else {
    // A nest turned with the chopsticks: it winds inwards off centre
    for (let i = 0; i <= 200; i++) {
      const t = i / 200;
      const angle = start + t * TAU * 2.7;
      const r = 0.63 - t * 0.55 + 0.03 * Math.sin(angle * 3 + b * 9);
      line.push([Math.cos(angle) * r + t * 0.12 * Math.cos(c * TAU), Math.sin(angle) * r + t * 0.12 * Math.sin(c * TAU)]);
    }
  }
  return line;
}

/** Short bundle that crosses the others */
function crossing(own: Rand): Dot[] {
  const [a, b, c, d] = rolls(own, 4);
  const line: Dot[] = [];
  const start = a * TAU;
  for (let i = 0; i <= 60; i++) {
    const t = i / 60;
    const angle = start + (t - 0.5) * (2.2 + b);
    const r = 0.44 + 0.22 * Math.cos(t * Math.PI * 3 + c * 3) * (0.5 + d * 0.5);
    line.push([Math.cos(angle) * r, Math.sin(angle) * r]);
  }
  return line;
}

// scheme-mode: semantic — bg table, noodles and broth in gold and brown tints, bowls with their ornaments and toppings from all fgColors
export const noodleBowlSwirls: PatternGenerator = {
  name: 'noodle-bowl-swirls',
  displayName: 'Noodle Bowls with Swirls',
  description:
    'Steaming ramen bowls from above, each with its own ornament on the rim. Long noodles loop, swirl and dive under one another in rich broth with egg, nori, spring onion, shrimp and spiral fish cake, and chopsticks lift a bundle.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bowlSize = getParam(options, paramDefs, 'bowlSize');
    const strands = getParam(options, paramDefs, 'strands');
    const toppings = getParam(options, paramDefs, 'toppings');
    const granularity = getParam(options, paramDefs, 'granularity');
    const [shift, tableRoll] = rolls(forkRand(rand), 2);

    const palette = readPalette(bg, fgColors);
    const { light, dark, role, deep, pale, single, night, white, shadow } = palette;
    const tone = (t: number) => lerpColor(light, dark, t);
    const gold = role(42, 0.3);
    const red = role(4, 0.62);
    const warm = lerpColor(red, gold, 0.42);
    const brown = single ? tone(0.7) : deep(warm, 0.46);
    const green = role(135, 0.76);
    const bright = [red, role(212, 0.86), green, role(300, 0.7)];
    const soup = (broth: string, oil: string): Soup => ({ broth, deep: deep(broth, 0.3), oil });
    const colors: Colors = {
      ...palette,
      gold,
      red,
      brown,
      noodle: single ? tone(0.1) : pale(gold, 0.46),
      noodleEdge: single ? tone(0.44) : lerpColor(gold, brown, 0.34),
      noodleLight: single ? tone(0.01) : pale(gold, 0.82),
      soups: single
        ? [soup(tone(0.72), tone(0.4)), soup(tone(0.5), tone(0.2)), soup(tone(0.86), tone(0.5))]
        : [
            soup(lerpColor(brown, warm, 0.32), pale(gold, 0.1)),
            soup(lerpColor(gold, warm, 0.62), pale(gold, 0.4)),
            soup(deep(red, 0.1), gold),
            soup(lerpColor(gold, brown, 0.32), pale(gold, 0.5)),
            soup(lerpColor(green, dark, 0.16), pale(gold, 0.3)),
          ],
      pink: single ? tone(0.5) : lerpColor(role(350, 0), red, 0.4),
      green: single ? tone(0.82) : deep(green, 0.1),
      leaf: single ? tone(0.6) : pale(green, night ? 0 : 0.14),
      nori: single ? tone(0.95) : lerpColor(lerpColor(green, dark, 0.7), shadow, 0.3),
      meat: single ? tone(0.46) : lerpColor(pale(lerpColor(red, warm, 0.6), 0.26), brown, 0.24),
      cream: single ? tone(0.03) : pale(gold, 0.78),
      glazes: [...bright, dark, white].map((color, i) => (night && i < 4 ? lerpColor(color, dark, 0.16) : color)),
    };
    const unit = Math.min(width, height) / granularity;
    const pixel = 1 / unit;

    // ── Table: a mat of thin rods, tied with thread
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const tint = lerpColor(bg, pick(bright, tableRoll), night ? 0.13 : 0.11);
    const rod = 0.05;
    if (rod > pixel * 3) {
      ctx.fillStyle = tint;
      for (let i = Math.floor(-reachY / rod - shift) - 1; (i + shift) * rod < reachY; i++) ctx.fillRect(-reachX, (i + shift) * rod, reachX * 2, rod * 0.5);
    }
    ctx.fillStyle = lerpColor(bg, pick(bright, tableRoll), 0.22);
    for (let i = Math.floor(-reachX / 0.42 - shift) - 1; (i + shift) * 0.42 < reachX; i++) for (const d of [0, 0.022]) ctx.fillRect((i + shift) * 0.42 + d, -reachY, Math.max(0.007, pixel * 0.8), reachY * 2);
    ctx.restore();
    ctx.lineJoin = 'round';

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.0,
      tiers: [
        { radius: 0.322, jitter: 0.06 },
        { radius: 0.128, jitter: 0.1 },
        { radius: 0.056, jitter: 0.16, fill: 0.7 },
        { radius: 0.024, jitter: 0.2, fill: 0.45 },
      ],
    });
    const dealAt = (x: number, y: number) => (((shift * 7 + ((x - width / 2) / unit) * 0.73 + ((y - height / 2) / unit) * 1.21) % 1) + 1) % 1;

    const dressing = (k: Cook, own: Rand, recipe: readonly Topping[], face: number) => {
      const spots = rolls(own, 90);
      const count = Math.max(2, Math.round(recipe.length * toppings));
      const step = 0.98;
      recipe.forEach((what, i) => {
        if (i >= count && what !== 'onion') return;
        const a = face + (i - (count - 1) / 2) * step * (count > 5 ? 0.98 : 1) + (spots[i] - 0.5) * 0.16;
        const [x, y] = [Math.cos(a), Math.sin(a)];
        const place = (d: number, turn: number, draw: () => void) => at(ctx, x * d, y * d, turn, 1, draw);
        if (what === 'nori') {
          for (const s of [0.13, -0.13]) at(ctx, x * 0.66 - y * s, y * 0.66 + x * s, a + TAU / 4 + s * 0.8, 1, () => k.nori(0.23));
        } else if (what === 'egg') {
          place(0.5, a - TAU / 4 + 0.2, () => k.egg(0.2));
          if (toppings > 0.5) at(ctx, Math.cos(a + 0.62) * 0.56, Math.sin(a + 0.62) * 0.56, a + 0.9, 1, () => k.egg(0.19));
        } else if (what === 'naruto') {
          place(0.55, 0, () => k.naruto(0.17, spots[i + 9] * TAU));
          if (toppings > 0.6) at(ctx, Math.cos(a + 0.5) * 0.34, Math.sin(a + 0.5) * 0.34, 0, 1, () => k.naruto(0.15, spots[i + 10] * TAU));
        } else if (what === 'chashu') {
          at(ctx, Math.cos(a - 0.32) * 0.56, Math.sin(a - 0.32) * 0.56, 0, 1, () => k.chashu(0.23, spots[i + 20]));
          place(0.46, 0, () => k.chashu(0.23, spots[i + 21]));
        } else if (what === 'shrimp') {
          place(0.55, a + 1.2, () => k.shrimp(0.2));
          at(ctx, Math.cos(a + 0.5) * 0.42, Math.sin(a + 0.5) * 0.42, a + 2.1, 1, () => k.shrimp(0.19));
        } else if (what === 'greens') {
          at(ctx, Math.cos(a - 0.2) * 0.54, Math.sin(a - 0.2) * 0.54, a + TAU / 4 + 0.3, 1, () => k.greens(0.23));
          place(0.52, a + TAU / 4 - 0.3, () => k.greens(0.24));
        } else if (what === 'shiitake') {
          place(0.55, 0, () => k.shiitake(0.16, spots[i + 30] * 3));
          at(ctx, Math.cos(a + 0.4) * 0.4, Math.sin(a + 0.4) * 0.4, 0, 1, () => k.shiitake(0.14, spots[i + 31] * 3));
        } else if (what === 'corn') place(0.5, 0, () => k.corn(0.18, spots[i + 40]));
        else if (what === 'bamboo') place(0.52, a + TAU / 4, () => k.bamboo(0.19));
        else if (what === 'lime') place(0.58, 0, () => k.lime(0.16, spots[i + 50] * 3));
        else if (what === 'tofu') for (let j = 0; j < 4; j++) at(ctx, x * (0.42 + (j % 2) * 0.2) - y * (j > 1 ? 0.12 : -0.12), y * (0.42 + (j % 2) * 0.2) + x * (j > 1 ? 0.12 : -0.12), 0, 1, () => k.tofu(0.1, spots[j + 55] * 2));
        else if (what === 'chili') for (let j = 0; j < 5; j++) k.chili(x * 0.5 + (spots[j + 60] - 0.5) * 0.4, y * 0.5 + (spots[j + 65] - 0.5) * 0.4, 0.05);
        else for (let j = 0; j < 5 + toppings * 9; j++) {
          const [b, d] = [face + (spots[j + 70] - 0.5) * 4.4, 0.16 + spots[(j * 3 + 11) % 90] * 0.46];
          k.ring(Math.cos(b) * d, Math.sin(b) * d, 0.034 + spots[j + 30] * 0.014, j % 3 ? colors.leaf : colors.green);
        }
      });
    };

    /** Pair of chopsticks along +x, tips at the origin */
    const stick = (k: Cook, color: string, band: string, spread: number, long: number) => {
      at(ctx, 0, 0, spread, 1, () => {
        const shape = closed([-0.02, -0.014], [long, -0.034], [long + 0.02, 0, long, 0.034], [-0.02, 0.014]);
        k.shade(shape, 0.03, 0.06, 0.24);
        fill(ctx, color, shape);
        fill(ctx, band, poly([[long * 0.8, -0.031], [long * 0.86, -0.0325], [long * 0.86, 0.0325], [long * 0.8, 0.031]]));
        fill(ctx, band, poly([[long * 0.9, -0.033], [long * 0.92, -0.0335], [long * 0.92, 0.0335], [long * 0.9, 0.033]]));
        stroke(ctx, pale(color, 0.45), k.wide(0.01, 0.5), path([0.05, -0.006], [long * 0.76, -0.016]));
      });
    };

    const bowl = (r: number, own: Rand, x: number, y: number, rotation: number) => {
      const deal = dealAt(x, y);
      const [glazeRoll, art, soupRoll, lay, face, lift, liftTurn, steam, seed] = rolls(own, 9);
      const [pathRand, crossRand, topRand, dropRand] = [forkRand(own), forkRand(own), forkRand(own), forkRand(own)];
      const size = r * bowlSize;
      const k = new Cook(ctx, colors, 1 / size);
      ctx.scale(size, size);
      const glaze = pick(colors.glazes, (deal * 0.8 + glazeRoll * 0.2) % 1);
      const inner = contrastingColor(glaze, [white, colors.cream, dark], 1.8);
      const ink = contrastingColor(inner, [glaze, red, dark], 1.7);
      const second = contrastingColor(inner, [contrastingColor(ink, [red, gold, dark], 1.3), ink], 1.5);
      const broth = pick(colors.soups, (soupRoll * 0.4 + deal * 3.7) % 1);
      fill(ctx, withAlpha(shadow, night ? 0.5 : 0.22), oval(0.06, 0.1, 1.0));
      fill(ctx, deep(glaze, 0.22), oval(0.008, 0.02, 1));
      fill(ctx, glaze, oval(0, 0, 0.995));
      fill(ctx, inner, oval(0, 0, 0.955));
      k.ornament(Math.floor(((deal * 5.3 + art * 0.3) % 1) * 9), ink, second, 0.825, 0.935);
      fill(ctx, deep(inner, 0.2), oval(0, 0, 0.8));
      fill(ctx, broth.deep, oval(0, 0, 0.785));
      fill(ctx, broth.broth, oval(0.012, 0.022, 0.755));
      // Drops of oil on the soup
      const drops = rolls(dropRand, 90);
      const oilDrop = (i: number, low: number, high: number) => {
        const [a, d, s] = [drops[i] * TAU, low + drops[i + 30] * (high - low), 0.012 + drops[i + 60] ** 2 * 0.03];
        if (s < k.px) return;
        fill(ctx, withAlpha(broth.oil, 0.85), oval(Math.cos(a) * d, Math.sin(a) * d, s));
        fill(ctx, broth.broth, oval(Math.cos(a) * d + s * 0.08, Math.sin(a) * d + s * 0.12, s * 0.66));
        if (s > k.px * 3) fill(ctx, white, oval(Math.cos(a) * d - s * 0.4, Math.sin(a) * d - s * 0.42, s * 0.22));
      };
      const kind = Math.floor(((deal * 2.6 + lay * 0.4) % 1) * 4);
      const count = Math.max(2, Math.round(5.2 * strands ** 1.5));
      const broad = kind === 1 ? 0.215 : kind === 2 ? 0.19 : 0.165;
      within(ctx, oval(0, 0, 0.77), () => {
        k.bundle(swirl(kind, pathRand), broad, count, broth.deep, seed, size > 60 ? 22 : 12, 9);
        k.bundle(crossing(crossRand), broad * 0.84, Math.max(2, count - 1), broth.deep, seed + 0.4, size > 60 ? 7 : 4, 13);
      });
      for (let i = 0; i < 26; i++) oilDrop(i, 0.68, 0.75);
      for (let i = 26; i < 30; i++) oilDrop(i, 0.05, 0.6);
      const side = face * TAU;
      dressing(k, topRand, RECIPES[Math.floor(((deal * 3.1 + lay * 0.2) % 1) * RECIPES.length)], side);

      if (lift < 0.42) {
        // One stick below the bundle, one above; the strands arch over the lower one and dive back into the soup.
        const turn = side + Math.PI + (liftTurn - 0.5) * 0.9;
        const [cx, cy] = [Math.cos(turn) * 0.24, Math.sin(turn) * 0.24];
        const lacquer = contrastingColor(inner, [pick([red, dark, brown, role(212, 0.86)], liftTurn), dark], 1.8);
        const band = contrastingColor(lacquer, [gold, white, dark], 1.6);
        const lifted: Dot[] = [];
        for (let i = 0; i <= 40; i++) {
          const t = i / 20 - 1;
          lifted.push([0.08 + 0.18 * (1 - t * t) + 0.03 * Math.sin(t * 5 + seed * 9), t * 0.5]);
        }
        at(ctx, cx, cy, turn, 1, () => {
          stick(k, lacquer, band, 0.1, 1.34);
          ctx.save();
          ctx.translate(0.05, 0.05);
          stroke(ctx, withAlpha(shadow, 0.3), broad * 1.25, (p) => lifted.forEach(([lx, ly]) => p.lineTo(lx, ly)));
          ctx.restore();
          k.bundle(lifted, broad * 1.2, count + 1, withAlpha(broth.deep, 0.6), seed + 0.7, 1, 9);
          stick(k, lacquer, band, -0.06, 1.36);
        });
      }
      if (steam < 0.5) {
        const wisp = (sx: number, sy: number, s: number, flip: number) => at(ctx, sx, sy, 0, s, () => {
          const curl = closed([0, 0.6], [-0.34 * flip, 0.3, 0.3 * flip, 0.02, 0, -0.28], [-0.16 * flip, -0.5, 0.02, -0.74, 0.16 * flip, -0.62], [0.06 * flip, -0.62, -0.02, -0.46, 0.12 * flip, -0.26], [0.42 * flip, 0.06, -0.2 * flip, 0.34, 0, 0.6]);
          fill(ctx, withAlpha(white, night ? 0.42 : 0.6), curl);
        });
        wisp(-0.16, -0.36, 0.62, 1);
        wisp(0.14, -0.5, 0.74, -1);
        wisp(0.4, -0.3, 0.52, 1);
      }
      void rotation;
    };

    /** Glaze for the small dishes, which have no pale rim to stand out with */
    const ware = (roll: number) => contrastingColor(bg, [pick(colors.glazes, roll), white, brown, dark], 1.3);
    const small: ((k: Cook, own: Rand) => void)[] = [
      // Dumplings on a plate
      (k, own) => {
        const [tintRoll, turn, art] = rolls(own, 3);
        const glaze = ware(tintRoll);
        fill(ctx, withAlpha(shadow, night ? 0.5 : 0.22), oval(0.07, 0.11, 1));
        fill(ctx, deep(glaze, 0.2), oval(0.01, 0.03, 1));
        fill(ctx, glaze, oval(0, 0, 1));
        k.ornament(Math.floor(art * 9), contrastingColor(glaze, [white, gold, dark], 1.7), contrastingColor(glaze, [gold, white, dark], 1.4), 0.78, 0.96);
        fill(ctx, pale(glaze, 0.14), oval(0, 0, 0.72));
        ctx.rotate(turn * TAU);
        for (let i = 0; i < 3; i++) at(ctx, (i - 1) * 0.4, (i % 2) * 0.06, 0.1 * (i - 1), 0.44, () => {
          const skin = closed([-0.42, -0.9], [0.5, -0.8, 0.62, 0.7, -0.3, 0.94], [-0.56, 0.9, -0.42, 0.4, -0.46, 0], [-0.5, -0.4, -0.62, -0.84, -0.42, -0.9]);
          k.shade(skin, 0.1, 0.14);
          fill(ctx, lerpColor(colors.noodle, white, 0.4), skin);
          fill(ctx, withAlpha(colors.noodleEdge, 0.8), closed([0.1, -0.56], [0.4, -0.3, 0.4, 0.34, 0.06, 0.62], [0.16, 0.2, 0.16, -0.2, 0.1, -0.56]));
          ctx.lineCap = 'round';
          stroke(ctx, colors.noodleEdge, 0.08, (p) => {
            for (const v of [-0.6, -0.24, 0.12, 0.48]) {
              p.moveTo(-0.44, v);
              p.lineTo(-0.16, v + 0.1);
            }
          });
        });
      },
      // Tea
      (k, own) => {
        const [tintRoll, art] = rolls(own, 2);
        const glaze = ware(tintRoll);
        fill(ctx, withAlpha(shadow, night ? 0.5 : 0.22), oval(0.08, 0.13, 0.78));
        fill(ctx, glaze, oval(0, 0, 0.78));
        fill(ctx, pale(glaze, 0.4), oval(0, 0, 0.68));
        fill(ctx, deep(colors.leaf, 0.24), oval(0, 0, 0.6));
        fill(ctx, colors.leaf, oval(0.03, 0.05, 0.54));
        stroke(ctx, withAlpha(white, 0.75), k.wide(0.05), (p) => p.arc(0, 0, 0.44, 3.4, 4.6));
        if (art < 0.5) stroke(ctx, colors.green, 0.07, path([0.02, 0.1], [0.1, 0.02], [0.26, 0.1]));
      },
      // Spoon in its rest
      (k, own) => {
        const [tintRoll, turn] = rolls(own, 2);
        const glaze = ware(tintRoll);
        ctx.rotate(turn * TAU);
        const shape = closed([-1, 0], [-1, -0.5, -0.66, -0.56, -0.3, -0.44], [-0.06, -0.34, 0.1, -0.16, 0.4, -0.16], [1.06, -0.2], [1.16, 0, 1.06, 0.2], [0.4, 0.16], [0.1, 0.16, -0.06, 0.34, -0.3, 0.44], [-0.66, 0.56, -1, 0.5, -1, 0]);
        k.shade(shape, 0.07, 0.12, night ? 0.5 : 0.22);
        fill(ctx, glaze, shape);
        fill(ctx, deep(glaze, 0.2), closed([-0.88, 0], [-0.88, -0.38, -0.6, -0.42, -0.34, -0.32], [-0.14, -0.22, 0.06, -0.06, 0.4, -0.05], [0.4, 0.05], [0.06, 0.06, -0.14, 0.22, -0.34, 0.32], [-0.6, 0.42, -0.88, 0.38, -0.88, 0]));
        const soupIn = pick(colors.soups, tintRoll);
        fill(ctx, soupIn.broth, oval(-0.5, 0, 0.32, 0.27));
        k.ring(-0.56, -0.05, 0.1, colors.leaf);
        k.ring(-0.38, 0.09, 0.08, colors.green);
        fill(ctx, contrastingColor(glaze, [white, gold, dark], 1.6), oval(0.9, 0, 0.05));
      },
      // Chopsticks on a rest
      (k, own) => {
        const [tintRoll, turn] = rolls(own, 2);
        const lacquer = contrastingColor(bg, [pick(bright, tintRoll), light, dark], 1.8);
        ctx.rotate(turn * TAU);
        const rest = pick(colors.glazes, (tintRoll + 0.4) % 1);
        k.shade(slab(-0.74, -0.36, 0.26, 0.72, 0.1), 0.06, 0.1, 0.24);
        fill(ctx, rest, slab(-0.74, -0.36, 0.26, 0.72, 0.1));
        fill(ctx, pale(rest, 0.4), slab(-0.7, -0.3, 0.07, 0.6, 0.04));
        const band = contrastingColor(lacquer, [gold, white, dark], 1.6);
        for (const y of [-0.13, 0.13]) at(ctx, -1.08, y, y * 0.12, 1.55, () => stick(k, lacquer, band, 0, 1.36));
      },
      // Dish of chili oil or sauce
      (k, own) => {
        const [tintRoll, sauce] = rolls(own, 2);
        const glaze = ware(tintRoll);
        const liquid = sauce < 0.5 ? brown : red;
        fill(ctx, withAlpha(shadow, night ? 0.5 : 0.22), oval(0.07, 0.11, 0.66));
        fill(ctx, glaze, oval(0, 0, 0.66));
        stroke(ctx, contrastingColor(glaze, [white, gold, dark], 1.6), k.wide(0.04), oval(0, 0, 0.58));
        fill(ctx, deep(liquid, 0.28), oval(0, 0, 0.5));
        fill(ctx, liquid, oval(0.03, 0.04, 0.45));
        for (const [ox, oy, s] of [[-0.16, 0.12, 0.09], [0.14, -0.1, 0.07], [0.18, 0.2, 0.05]]) stroke(ctx, pale(gold, 0.3), k.wide(0.025), oval(ox, oy, s));
        stroke(ctx, white, k.wide(0.045), (p) => p.arc(0, 0, 0.36, 3.5, 4.4));
      },
      // Rice ball with nori
      (k, own) => {
        const [turn] = rolls(own, 1);
        ctx.rotate((turn - 0.5) * 1.6);
        const rice = closed([0, -0.84], [0.3, -0.84, 0.86, 0.2, 0.82, 0.46], [0.78, 0.76, -0.78, 0.76, -0.82, 0.46], [-0.86, 0.2, -0.3, -0.84, 0, -0.84]);
        k.shade(rice, 0.08, 0.13, night ? 0.5 : 0.22);
        fill(ctx, deep(colors.cream, 0.14), rice);
        ctx.save();
        ctx.scale(0.93, 0.93);
        fill(ctx, white, rice);
        ctx.restore();
        fill(ctx, colors.nori, slab(-0.34, 0.06, 0.68, 0.64, 0.05));
        for (const [ox, oy] of [[-0.1, -0.4], [0.16, -0.24], [-0.24, -0.1], [0.44, 0.2], [-0.52, 0.3], [0.04, -0.6]]) fill(ctx, deep(colors.cream, 0.16), oval(ox, oy, 0.07, 0.035, ox * 9));
      },
    ];

    for (const { x, y, r, rotation, tier, rand: own } of [...items].reverse()) {
      ctx.save();
      ctx.translate(x, y);
      if (tier === 0) bowl(r, own, x, y, rotation);
      else if (tier === 1) {
        const [what] = rolls(own, 1);
        const size = r * 0.92;
        ctx.scale(size, size);
        pick(small, what)(new Cook(ctx, colors, 1 / size), own);
      } else if (tier === 2) {
        const [what] = rolls(own, 1);
        const k = new Cook(ctx, colors, 1);
        if (r > 3.5) {
          if (what < 0.24) k.naruto(r * 0.66, rotation);
          else if (what < 0.52) for (const [dx, dy, s] of [[-0.36, -0.2, 0.34], [0.34, -0.3, 0.28], [0.06, 0.4, 0.36]]) k.ring(dx * r, dy * r, r * s, s > 0.3 ? colors.leaf : colors.green);
          else if (what < 0.68) k.lime(r * 0.62, rotation);
          else if (what < 0.84) {
            ctx.rotate(rotation);
            k.shade(closed([-r * 0.8, r * 0.1], [-r * 0.2, -r * 0.5, r * 0.5, -r * 0.2, r * 0.9, r * 0.2], [r * 0.3, r * 0.3, -r * 0.4, r * 0.4, -r * 0.8, r * 0.1]), r * 0.08, r * 0.12);
            fill(ctx, colors.red, closed([-r * 0.8, r * 0.1], [-r * 0.2, -r * 0.5, r * 0.5, -r * 0.2, r * 0.9, r * 0.2], [r * 0.3, r * 0.3, -r * 0.4, r * 0.4, -r * 0.8, r * 0.1]));
            stroke(ctx, white, r * 0.07, path([-r * 0.4, -r * 0.04], [-r * 0.1, -r * 0.2, r * 0.2, -r * 0.1]));
            stroke(ctx, colors.green, r * 0.14, path([-r * 0.74, r * 0.08], [-r * 0.9, r * 0.02, -r * 0.96, -r * 0.16]));
          } else k.shiitake(r * 0.6, rotation);
        }
      } else if (r > 2) {
        const [what] = rolls(own, 1);
        const k = new Cook(ctx, colors, 1);
        if (what < 0.4) k.ring(0, 0, r * 0.42, colors.leaf);
        else if (what < 0.6) k.chili(0, 0, r * 0.44);
        else {
          // Sesame
          fill(ctx, contrastingColor(bg, [colors.noodleEdge, light, dark], 1.4), closed([Math.cos(rotation) * r * 0.5, Math.sin(rotation) * r * 0.5], [Math.cos(rotation + 1.6) * r * 0.4, Math.sin(rotation + 1.6) * r * 0.4, Math.cos(rotation + 3.14) * r * 0.4, Math.sin(rotation + 3.14) * r * 0.4], [Math.cos(rotation - 1.6) * r * 0.4, Math.sin(rotation - 1.6) * r * 0.4, Math.cos(rotation) * r * 0.5, Math.sin(rotation) * r * 0.5]));
        }
      }
      ctx.restore();
    }
  },
};
