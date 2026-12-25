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
import { contrastingColor, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pizzaSize', label: 'Pizza Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'toppings', label: 'Toppings', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'eaten', label: 'Slices Taken', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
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
  dough: string;
  crust: string;
  brown: string;
  char: string;
  sauce: string;
  cheese: string;
  cream: string;
  oil: string;
  green: string;
  leaf: string;
  salami: string;
  pink: string;
  onion: string;
  olive: string;
  gold: string;
  mushroom: string;
  wood: string;
  plates: string[];
  brights: string[];
  skins: string[];
}

/** Everything a pizza is made of, rolled once so that a slice and the rest of it match */
interface Order {
  recipe: number;
  /** Second half of a half-and-half, or null */
  other: number | null;
  wobble: number[];
  spots: number[];
  slices: number;
  start: number;
}

const rim = ({ wobble: w }: Order) => (a: number) => 0.955 + 0.013 * Math.sin(a * 3 + w[0] * 9) + 0.014 * Math.sin(a * 5 + w[1] * 9) + 0.008 * Math.sin(a * 9 + w[2] * 9) + 0.006 * Math.sin(a * 16 + w[3] * 9);
const round = (radius: (a: number) => number, scale = 1, count = 90): Trace => (c) => {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU;
    const r = radius(a) * scale;
    if (i) c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    else c.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  c.closePath();
};
const wedge = (from: number, to: number, r = 1.1): Trace => (c) => {
  c.moveTo(0, 0);
  c.lineTo(Math.cos(from) * r, Math.sin(from) * r);
  c.arc(0, 0, r, from, to);
  c.closePath();
};

const leafPath = closed([0, -1], [0.62, -0.62, 0.6, 0.34, 0, 0.94], [-0.6, 0.34, -0.62, -0.62, 0, -1]);
const capPath = closed([-0.94, 0.12], [-0.96, -0.56, -0.5, -0.86, 0, -0.86], [0.5, -0.86, 0.96, -0.56, 0.94, 0.12], [0.86, 0.34, 0.56, 0.24, 0.28, 0.2], [0.22, 0.5, 0.36, 0.74, 0.3, 0.9], [0.1, 1.0, -0.1, 1.0, -0.3, 0.9], [-0.36, 0.74, -0.22, 0.5, -0.28, 0.2], [-0.56, 0.24, -0.86, 0.34, -0.94, 0.12]);
const rocketPath = closed([0, -1], [0.3, -0.9, 0.34, -0.6, 0.14, -0.46], [0.5, -0.5, 0.62, -0.22, 0.42, -0.1], [0.3, -0.04, 0.2, -0.06, 0.12, 0], [0.4, 0.02, 0.44, 0.28, 0.28, 0.34], [0.2, 0.38, 0.12, 0.32, 0.06, 0.4], [0.05, 1.0], [-0.05, 1.0], [-0.06, 0.4], [-0.12, 0.32, -0.2, 0.38, -0.28, 0.34], [-0.44, 0.28, -0.4, 0.02, -0.12, 0], [-0.2, -0.06, -0.3, -0.04, -0.42, -0.1], [-0.62, -0.22, -0.5, -0.5, -0.14, -0.46], [-0.34, -0.6, -0.3, -0.9, 0, -1]);

class Pizzaiolo {
  constructor(
    readonly ctx: Ctx,
    readonly c: Colors,
    readonly px: number,
    readonly amount: number,
  ) {}

  wide(width: number, pixels = 0.8) {
    return Math.max(width, this.px * pixels);
  }

  /** A soft patch: a circle pushed in and out */
  patch(x: number, y: number, r: number, seed: number, stretch = 0.12): Trace {
    return (p) => {
      for (let i = 0; i <= 26; i++) {
        const a = (i / 26) * TAU;
        const d = r * (1 + stretch * Math.sin(a * 2 + seed * 17) + stretch * 0.8 * Math.sin(a * 3 + seed * 31) + stretch * 0.4 * Math.sin(a * 5 + seed * 7));
        if (i) p.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
        else p.moveTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
      }
      p.closePath();
    };
  }

  basil(x: number, y: number, r: number, turn: number) {
    const { ctx, c } = this;
    at(ctx, x, y, turn, r, () => {
      ctx.save();
      ctx.translate(0.08, 0.1);
      fill(ctx, withAlpha(c.shadow, 0.28), leafPath);
      ctx.restore();
      fill(ctx, c.green, leafPath);
      fill(ctx, c.leaf, closed([0, -0.96], [-0.56, -0.6, -0.56, 0.3, 0, 0.88]));
      ctx.lineCap = 'round';
      stroke(ctx, c.pale(c.leaf, 0.45), 0.07, (p) => {
        p.moveTo(0, -0.7);
        p.lineTo(0, 1.14);
        for (const y2 of [-0.24, 0.16]) {
          p.moveTo(-0.34, y2 - 0.16);
          p.lineTo(0, y2 + 0.08);
          p.lineTo(0.34, y2 - 0.16);
        }
      });
    });
  }

  salami(x: number, y: number, r: number, seed: number) {
    const { ctx, c } = this;
    fill(ctx, withAlpha(c.shadow, 0.26), oval(x + r * 0.08, y + r * 0.12, r));
    fill(ctx, c.deep(c.salami, 0.34), oval(x, y, r));
    fill(ctx, c.salami, oval(x + r * 0.02, y + r * 0.03, r * 0.86));
    fill(ctx, withAlpha(c.deep(c.salami, 0.3), 0.6), closed([x - r * 0.72, y + r * 0.4], [x - r * 0.1, y + r * 0.9, x + r * 0.8, y + r * 0.6, x + r * 0.84, y - r * 0.2], [x + r * 0.5, y + r * 0.42, x - r * 0.1, y + r * 0.6, x - r * 0.72, y + r * 0.4]));
    if (r > this.px * 3.5) for (let i = 0; i < 6; i++) fill(ctx, c.pale(c.salami, 0.55), oval(x + Math.cos(i * 2.4 + seed * 9) * r * (0.22 + 0.1 * i), y + Math.sin(i * 2.4 + seed * 9) * r * (0.18 + 0.1 * i), r * 0.09, r * 0.07, i));
    stroke(ctx, c.pale(c.salami, 0.5), this.wide(r * 0.07, 0.5), (p) => p.arc(x, y, r * 0.78, 3.5, 4.7));
  }

  mushroom(x: number, y: number, r: number, turn: number) {
    const { ctx, c } = this;
    at(ctx, x, y, turn, r, () => {
      ctx.save();
      ctx.translate(0.07, 0.1);
      fill(ctx, withAlpha(c.shadow, 0.26), capPath);
      ctx.restore();
      fill(ctx, c.deep(c.mushroom, 0.36), capPath);
      ctx.save();
      ctx.scale(0.86, 0.86);
      fill(ctx, c.pale(c.mushroom, 0.4), capPath);
      ctx.restore();
      stroke(ctx, c.deep(c.mushroom, 0.4), 0.1, path([-0.6, 0.06], [-0.3, -0.14, 0.3, -0.14, 0.6, 0.06]));
    });
  }

  olive(x: number, y: number, r: number, hole: string) {
    const { ctx, c } = this;
    fill(ctx, withAlpha(c.shadow, 0.26), oval(x + r * 0.12, y + r * 0.16, r));
    fill(ctx, c.olive, oval(x, y, r));
    fill(ctx, hole, oval(x + r * 0.05, y + r * 0.05, r * 0.42));
    stroke(ctx, c.pale(c.olive, 0.5), this.wide(r * 0.14, 0.5), (p) => p.arc(x, y, r * 0.72, 3.4, 4.6));
  }

  tomato(x: number, y: number, r: number, turn: number) {
    const { ctx, c } = this;
    at(ctx, x, y, turn, r, () => {
      fill(ctx, withAlpha(c.shadow, 0.26), oval(0.1, 0.14, 1));
      fill(ctx, c.deep(c.sauce, 0.12), oval(0, 0, 1));
      fill(ctx, c.pale(c.sauce, 0.34), oval(0, 0, 0.82));
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU;
        fill(ctx, c.sauce, oval(Math.cos(a) * 0.42, Math.sin(a) * 0.42, 0.34, 0.24, a + TAU / 4));
        fill(ctx, c.cream, oval(Math.cos(a) * 0.44, Math.sin(a) * 0.44, 0.09, 0.06, a));
      }
    });
  }

  pepper(x: number, y: number, r: number, turn: number, color: string) {
    const { ctx, c } = this;
    at(ctx, x, y, turn, r, () => {
      ctx.lineCap = 'round';
      const bow = path([-0.8, 0.3], [-0.5, -0.5, 0.5, -0.5, 0.8, 0.3]);
      ctx.save();
      ctx.translate(0.06, 0.12);
      stroke(ctx, withAlpha(c.shadow, 0.26), 0.36, bow);
      ctx.restore();
      stroke(ctx, c.deep(color, 0.2), 0.36, bow);
      stroke(ctx, color, 0.22, bow);
      stroke(ctx, c.pale(color, 0.6), 0.07, path([-0.6, -0.02], [-0.3, -0.42, 0.1, -0.4, 0.36, -0.28]));
    });
  }

  onion(x: number, y: number, r: number, turn: number) {
    const { ctx, c } = this;
    at(ctx, x, y, turn, r, () => {
      stroke(ctx, c.onion, 0.16, oval(0, 0, 0.9, 0.72));
      stroke(ctx, c.pale(c.onion, 0.7), 0.13, oval(0, 0, 0.76, 0.58));
      stroke(ctx, c.onion, 0.08, oval(0.04, 0.02, 0.46, 0.34));
    });
  }

  rocket(x: number, y: number, r: number, turn: number, light: boolean) {
    const { ctx, c } = this;
    at(ctx, x, y, turn, r, () => {
      ctx.save();
      ctx.translate(0.06, 0.08);
      fill(ctx, withAlpha(c.shadow, 0.26), rocketPath);
      ctx.restore();
      fill(ctx, light ? c.leaf : c.green, rocketPath);
      stroke(ctx, c.pale(c.leaf, 0.5), 0.06, path([0, -0.7], [0, 0.96]));
    });
  }

  ham(x: number, y: number, r: number, turn: number) {
    const { ctx, c } = this;
    // A thin slice dropped in folds, wider than long
    const outline = closed([-1, 0.1], [-0.94, -0.4, -0.6, -0.5, -0.4, -0.28], [-0.24, -0.6, 0.1, -0.6, 0.2, -0.3], [0.4, -0.56, 0.86, -0.46, 0.96, -0.06], [1.02, 0.3, 0.7, 0.46, 0.46, 0.3], [0.3, 0.56, -0.06, 0.56, -0.18, 0.3], [-0.42, 0.52, -0.94, 0.5, -1, 0.1]);
    at(ctx, x, y, turn, r, () => {
      ctx.save();
      ctx.translate(0.06, 0.11);
      fill(ctx, withAlpha(c.shadow, 0.26), outline);
      ctx.restore();
      fill(ctx, c.pale(c.pink, 0.5), outline);
      ctx.save();
      ctx.scale(0.9, 0.82);
      fill(ctx, c.pink, outline);
      ctx.restore();
      ctx.lineCap = 'round';
      stroke(ctx, c.deep(c.pink, 0.22), 0.07, (p) => {
        p.moveTo(-0.4, -0.2);
        p.quadraticCurveTo(-0.5, 0.06, -0.2, 0.22);
        p.moveTo(0.2, -0.22);
        p.quadraticCurveTo(0.06, 0.06, 0.44, 0.22);
      });
    });
  }

  shaving(x: number, y: number, r: number, turn: number) {
    const { ctx, c } = this;
    at(ctx, x, y, turn, r, () => {
      fill(ctx, withAlpha(c.shadow, 0.24), closed([-0.74, -0.1], [0, -0.26, 0.9, 0.02], [0.8, 0.4], [0, 0.2, -0.76, 0.3]));
      fill(ctx, c.cream, closed([-0.8, -0.2], [0, -0.36, 0.84, -0.08], [0.74, 0.3], [0, 0.1, -0.82, 0.2]));
      stroke(ctx, c.deep(c.cheese, 0.12), 0.06, path([-0.6, 0.02], [0, -0.1, 0.6, 0.12]));
    });
  }

  egg(x: number, y: number, r: number, seed: number) {
    const { ctx, c } = this;
    fill(ctx, withAlpha(c.shadow, 0.24), this.patch(x + r * 0.05, y + r * 0.08, r, seed, 0.09));
    fill(ctx, c.white, this.patch(x, y, r, seed, 0.09));
    fill(ctx, c.deep(c.gold, 0.2), oval(x + r * 0.05, y + r * 0.03, r * 0.44));
    fill(ctx, c.gold, oval(x + r * 0.04, y, r * 0.42));
    fill(ctx, c.white, oval(x - r * 0.1, y - r * 0.16, r * 0.12, r * 0.07, -0.6));
  }

  /** Sunflower order with a little disorder: even cover, no rows */
  places(order: Order, count: number, far: number, shift = 0): { x: number; y: number; s: number; t: number }[] {
    const n = Math.max(1, Math.round(count * this.amount));
    return Array.from({ length: n }, (_, i) => {
      const [u, v, s, t] = [0, 1, 2, 3].map((k) => order.spots[(i * 4 + k + shift * 13) % order.spots.length]);
      const a = i * 2.39996 + shift * 2 + (u - 0.5) * 0.5;
      const d = Math.sqrt((i + 0.35 + v * 0.3) / n) * far;
      return { x: Math.cos(a) * d, y: Math.sin(a) * d, s, t };
    });
  }

  cheeseLayer(order: Order, cover: number) {
    const { ctx, c } = this;
    const blobs = Array.from({ length: 15 }, (_, i) => {
      const [u, v] = [order.spots[i * 2 + 5], order.spots[i * 2 + 6]];
      const a = i * 2.39996 + u;
      const d = Math.sqrt((i + 0.4) / 15) * 0.63;
      return this.patch(Math.cos(a) * d, Math.sin(a) * d, (0.15 + v * 0.1) * cover, u, 0.14);
    });
    const all: Trace = (p) => blobs.forEach((blob) => blob(p));
    ctx.save();
    ctx.scale(1.03, 1.03);
    fill(ctx, c.oil, all);
    ctx.restore();
    fill(ctx, c.cheese, all);
    for (let i = 0; i < 9; i++) {
      const [u, v, w] = [order.spots[i * 3 + 40], order.spots[i * 3 + 41], order.spots[i * 3 + 42]];
      const [a, d] = [i * 2.39996 + 1, Math.sqrt((i + 0.5) / 9) * 0.6];
      const [x, y] = [Math.cos(a) * d + (u - 0.5) * 0.1, Math.sin(a) * d + (v - 0.5) * 0.1];
      if (i % 3 === 0) {
        fill(ctx, withAlpha(c.crust, 0.75), this.patch(x, y, 0.05 + w * 0.03, u, 0.2));
        fill(ctx, withAlpha(c.brown, 0.6), this.patch(x, y, 0.022 + w * 0.014, v, 0.2));
      } else fill(ctx, c.cream, this.patch(x, y, 0.05 + w * 0.035, v, 0.18));
    }
  }

  topped(order: Order, recipe: number) {
    const { c } = this;
    const flour = { x: 0, y: 0 };
    void flour;
    switch (recipe) {
      case 0: // Margherita
        for (const { x, y, s } of this.places(order, 9, 0.6)) {
          fill(this.ctx, c.oil, this.patch(x + 0.008, y + 0.012, 0.128 + s * 0.05, s, 0.13));
          fill(this.ctx, c.cream, this.patch(x, y, 0.118 + s * 0.05, s, 0.13));
          fill(this.ctx, c.white, this.patch(x - 0.03, y - 0.03, 0.05 + s * 0.03, s, 0.13));
        }
        for (const { x, y, s, t } of this.places(order, 8, 0.6, 1)) this.basil(x, y, 0.115 + s * 0.035, t * TAU);
        break;
      case 1: // Salami
        for (const { x, y, s } of this.places(order, 15, 0.65)) this.salami(x, y, 0.112 + s * 0.016, s);
        for (const { x, y, t } of this.places(order, 7, 0.62, 2)) this.basil(x, y, 0.055, t * TAU);
        break;
      case 2: // Mushrooms and olives
        for (const { x, y, s, t } of this.places(order, 13, 0.64)) this.mushroom(x, y, 0.118 + s * 0.02, t * TAU);
        for (const { x, y } of this.places(order, 13, 0.68, 1)) this.olive(x, y, 0.05, c.cheese);
        break;
      case 3: // Garden: peppers, tomatoes, onion
        for (const { x, y, s, t } of this.places(order, 7, 0.6, 3)) this.onion(x, y, 0.13 + s * 0.03, t * TAU);
        this.places(order, 12, 0.66).forEach(({ x, y, t }, i) => this.pepper(x, y, 0.12, t * TAU, [c.green, c.gold, c.sauce][i % 3]));
        for (const { x, y, t } of this.places(order, 9, 0.62, 1)) this.tomato(x, y, 0.078, t * TAU);
        for (const { x, y } of this.places(order, 8, 0.66, 2)) this.olive(x, y, 0.042, c.cheese);
        break;
      case 4: // Ham, rocket and shavings
        for (const { x, y, s, t } of this.places(order, 7, 0.56)) this.ham(x, y, 0.19 + s * 0.03, t * TAU);
        this.places(order, 17, 0.64, 1).forEach(({ x, y, s, t }, i) => this.rocket(x, y, 0.135 + s * 0.04, t * TAU, i % 2 === 0));
        for (const { x, y, t } of this.places(order, 9, 0.6, 2)) this.shaving(x, y, 0.075, t * TAU);
        break;
      case 5: // Spinach and egg
        this.places(order, 16, 0.66).forEach(({ x, y, s, t }, i) => this.basil(x, y, 0.09 + s * 0.05, t * TAU + i));
        for (const { x, y, s } of this.places(order, 3.4, 0.4, 1)) this.egg(x, y, 0.21, s);
        for (const { x, y, t } of this.places(order, 6, 0.62, 2)) this.shaving(x, y, 0.06, t * TAU);
        break;
      default: // Pesto with tomatoes and mozzarella
        for (const { x, y, s } of this.places(order, 8, 0.62)) {
          fill(this.ctx, withAlpha(c.shadow, 0.26), oval(x + 0.012, y + 0.016, 0.1));
          fill(this.ctx, c.cream, this.patch(x, y, 0.1, s, 0.05));
          fill(this.ctx, c.white, oval(x - 0.03, y - 0.03, 0.04, 0.026, -0.6));
        }
        for (const { x, y, s, t } of this.places(order, 13, 0.66, 1)) this.tomato(x, y, 0.075 + s * 0.015, t * TAU);
    }
  }

  /** A whole pizza of radius about 0.95 */
  pizza(order: Order) {
    const { ctx, c, px } = this;
    const edge = rim(order);
    fill(ctx, c.deep(c.crust, 0.22), round(edge));
    ctx.save();
    ctx.translate(-0.012, -0.018);
    fill(ctx, c.crust, round(edge, 0.975));
    ctx.restore();
    // Puffed crust: pale swellings, then the blisters the oven left
    const puffs = 17;
    for (let i = 0; i < puffs; i++) {
      const [u, v] = [order.spots[i], order.spots[i + 20]];
      const a = ((i + (u - 0.5) * 0.7) / puffs) * TAU;
      const r = edge(a) * 0.885;
      fill(ctx, c.dough, oval(Math.cos(a) * r - 0.008, Math.sin(a) * r - 0.01, 0.034 + v * 0.02, 0.07 + u * 0.075, a));
    }
    for (let i = 0; i < 15; i++) {
      const [u, v, w] = [order.spots[i + 30], order.spots[i + 47], order.spots[i + 11]];
      const a = ((i + u * 0.9) / 15) * TAU;
      const r = edge(a) * (0.84 + v * 0.1);
      const size = 0.018 + w * 0.03;
      if (size < px * 0.7) continue;
      fill(ctx, withAlpha(c.brown, 0.75), oval(Math.cos(a) * r, Math.sin(a) * r, size, size * 1.7, a + (u - 0.5)));
      fill(ctx, c.char, oval(Math.cos(a) * r - 0.004, Math.sin(a) * r - 0.004, size * 0.6, size * 1.15, a + (u - 0.5)));
    }
    const half = (recipe: number) => {
      const base = recipe === 4 ? c.cream : recipe === 6 ? c.leaf : c.sauce;
      fill(ctx, c.deep(c.crust, 0.34), round((a) => 0.8 * edge(a) + 0.012 * Math.sin(a * 7 + order.wobble[2] * 5)));
      fill(ctx, c.deep(base, 0.16), round((a) => 0.785 * edge(a) + 0.014 * Math.sin(a * 7 + order.wobble[2] * 5)));
      fill(ctx, base, round((a) => 0.755 * edge(a) + 0.014 * Math.sin(a * 6 + order.wobble[1] * 5)));
      if (recipe !== 0) this.cheeseLayer(order, recipe === 6 ? 0.62 : 1.06);
      this.topped(order, recipe);
    };
    half(order.recipe);
    if (order.other !== null) {
      const other = order.other;
      within(ctx, wedge(order.start, order.start + Math.PI), () => half(other));
    }
  }

  /** Strings of cheese between the pizza and a slice that leaves it by (dx, dy) */
  threads(order: Order, from: number, to: number, dx: number, dy: number, both: boolean) {
    const { ctx, c } = this;
    // Thick where it leaves the cheese, thread-thin in the middle
    const string = (a: Dot, b: Dot, thick: number, sag: number) => {
      const n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const [ux, uy] = [-(b[1] - a[1]) / n, (b[0] - a[0]) / n];
      const thin = Math.max(thick * 0.22, this.px * 0.5);
      const mid: Dot = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + sag];
      const side = (p: Dot, w: number, dir: number) => [p[0] + ux * w * dir, p[1] + uy * w * dir] as const;
      const shape: Trace = (p) => {
        p.moveTo(...side(a, thick, 1));
        p.bezierCurveTo(...side([mix(a[0], mid[0], 0.36), mix(a[1], mid[1], 0.5)], thin * 0.8, 1), ...side(mid, thin, 1), ...side(mid, thin, 1));
        p.bezierCurveTo(...side(mid, thin, 1), ...side([mix(b[0], mid[0], 0.36), mix(b[1], mid[1], 0.5)], thin * 0.8, 1), ...side(b, thick, 1));
        p.arc(b[0], b[1], thick, Math.atan2(uy, ux), Math.atan2(uy, ux) - Math.PI, true);
        p.bezierCurveTo(...side([mix(b[0], mid[0], 0.36), mix(b[1], mid[1], 0.5)], thin * 0.8, -1), ...side(mid, thin, -1), ...side(mid, thin, -1));
        p.bezierCurveTo(...side(mid, thin, -1), ...side([mix(a[0], mid[0], 0.36), mix(a[1], mid[1], 0.5)], thin * 0.8, -1), ...side(a, thick, -1));
        p.arc(a[0], a[1], thick, Math.atan2(-uy, -ux), Math.atan2(-uy, -ux) - Math.PI, true);
      };
      ctx.save();
      ctx.translate(0.014, 0.034);
      fill(ctx, withAlpha(c.shadow, 0.2), shape);
      ctx.restore();
      fill(ctx, c.cheese, shape);
      ctx.save();
      ctx.beginPath();
      shape(ctx);
      ctx.clip();
      ctx.translate(-0.005, -0.009);
      fill(ctx, c.cream, shape);
      ctx.restore();
    };
    // Strings hang where the slice still has a neighbour: along the near cut, along the far one only when it is there.
    for (let i = 0; i < 9; i++) {
      const [u, v] = [order.spots[i + 60], order.spots[i + 70]];
      const side = i % 3;
      if (side === 1 && !both) continue;
      const d = side === 2 ? 0.02 + u * 0.05 : 0.1 + Math.floor(i / 3) * 0.23 + v * 0.1;
      const out = side === 2 ? (from + to) / 2 + Math.PI + (v - 0.5) * 2 : side === 0 ? from - 0.05 / (d + 0.1) : to + 0.05 / (d + 0.1);
      const into = side === 2 ? (from + to) / 2 : side === 0 ? from + 0.03 / (d + 0.1) : to - 0.03 / (d + 0.1);
      const gather = d + (0.34 - d) * 0.3 * u + 0.06;
      string([Math.cos(out) * d, Math.sin(out) * d], [dx + Math.cos(into) * gather, dy + Math.sin(into) * gather], 0.024 + v * 0.018, 0.02 + u * 0.06);
    }
  }
}

// scheme-mode: semantic — bg table, dough and cheese in gold tints, sauce red, herbs green, boards, plates and sleeves from all fgColors
export const pizzaTableOverhead: PatternGenerator = {
  name: 'pizza-table-overhead',
  displayName: 'Pizza Table from Above',
  description:
    'Wood-fired pizzas from above on boards and trays: blistered crusts, melted cheese, basil, salami, mushrooms, olives, egg and rocket, while hands pull slices away on long cheese threads. Glasses, plates and flour fill the table.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pizzaSize = getParam(options, paramDefs, 'pizzaSize');
    const toppings = getParam(options, paramDefs, 'toppings');
    const eaten = getParam(options, paramDefs, 'eaten');
    const granularity = getParam(options, paramDefs, 'granularity');
    const [shift, tableRoll] = rolls(forkRand(rand), 2);

    const palette = readPalette(bg, fgColors);
    const { light, dark, role, deep, pale, single, night, white, shadow } = palette;
    const tone = (t: number) => lerpColor(light, dark, t);
    const gold = role(42, 0.24);
    const red = role(4, 0.62);
    const warm = lerpColor(red, gold, 0.42);
    const brown = single ? tone(0.74) : deep(warm, 0.46);
    const green = role(135, 0.8);
    const brights = [red, role(212, 0.86), green, role(300, 0.7), gold];
    const colors: Colors = {
      ...palette,
      gold,
      brown,
      dough: single ? tone(0.16) : pale(lerpColor(gold, warm, 0.18), 0.42),
      crust: single ? tone(0.34) : lerpColor(gold, warm, 0.3),
      char: single ? tone(0.96) : deep(warm, 0.76),
      sauce: single ? tone(0.6) : deep(red, 0.06),
      cheese: single ? tone(0.14) : pale(gold, 0.36),
      cream: single ? tone(0.03) : pale(gold, 0.78),
      oil: single ? tone(0.42) : lerpColor(gold, warm, 0.5),
      green: single ? tone(0.86) : deep(green, 0.16),
      leaf: single ? tone(0.72) : pale(green, night ? 0 : 0.12),
      salami: single ? tone(0.7) : deep(lerpColor(red, role(350, 0), 0.25), 0.16),
      pink: single ? tone(0.42) : pale(lerpColor(role(350, 0), red, 0.4), 0.28),
      onion: role(300, 0.52),
      olive: single ? tone(0.97) : lerpColor(dark, shadow, 0.4),
      mushroom: single ? tone(0.22) : lerpColor(pale(gold, 0.6), brown, 0.3),
      wood: single ? tone(0.5) : lerpColor(brown, pale(gold, 0.2), 0.26),
      brights,
      plates: [...brights, white].map((color) => (night ? lerpColor(color, dark, 0.3) : color)),
      skins: hasWarmth(fgColors) ? ['#f0c39c', '#d99a6c', '#a9683f', '#7a4527'] : [pale(light, 0.1), tone(0.35), tone(0.6)],
    };
    const unit = Math.min(width, height) / granularity;
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];
    const pixel = 1 / unit;

    // ── Table: planks with a little grain
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const table = lerpColor(bg, pick(brights, tableRoll), night ? 0.12 : 0.1);
    const plank = 0.31;
    ctx.fillStyle = table;
    for (let i = Math.floor(-reachY / plank - shift) - 1; (i + shift) * plank < reachY; i++) {
      const y = (i + shift) * plank;
      if (i % 2) ctx.fillRect(-reachX, y, reachX * 2, plank);
      ctx.fillRect(-reachX, y, reachX * 2, Math.max(0.007, pixel * 0.7));
    }
    ctx.strokeStyle = lerpColor(table, night ? light : dark, 0.05);
    ctx.lineWidth = Math.max(0.004, pixel * 0.6);
    ctx.beginPath();
    for (let i = Math.floor(-reachY / plank - shift) - 1; (i + shift) * plank < reachY; i++) {
      for (const k of [0.3, 0.55, 0.78]) {
        const from = Math.floor(-reachX / 0.12) - 1;
        for (let j = from; j * 0.12 < reachX + 0.12; j++) {
          const y = (i + shift + k) * plank + Math.sin(j * 0.55 + i * 2.1 + k * 9) * 0.014;
          if (j === from) ctx.moveTo(j * 0.12, y);
          else ctx.lineTo(j * 0.12, y);
        }
      }
    }
    ctx.stroke();
    ctx.restore();
    ctx.lineJoin = 'round';

    // Whether somebody pulls at a pizza, and from which side, follows from where it lies, so that the small
    // things can keep clear of the arm before anything is drawn.
    interface Pie {
      x: number;
      y: number;
      r: number;
      face: number;
      pulled: boolean;
    }
    const ARM = 2.32;
    const pies: Pie[] = [];
    let seated = false;
    const seat = () => {
      if (seated) return;
      seated = true;
      const margin = unit * 1.6;
      for (const pie of pies) {
        if (pie.x < -margin || pie.y < -margin || pie.x > width + margin || pie.y > height + margin) continue;
        const others = pies.filter((other) => other !== pie && Math.abs(other.x - pie.x) < unit * 1.6 && Math.abs(other.y - pie.y) < unit * 1.6);
        const chance = (((shift * 5 + ((pie.x - width / 2) / unit) * 1.13 + ((pie.y - height / 2) / unit) * 0.67) % 1) + 1) % 1;
        let best = -Infinity;
        for (let i = 0; i < 24; i++) {
          const face = ((i + chance) / 24) * TAU;
          let room = 0.12 * Math.sin(i * 2.4 + chance * 30) * unit;
          for (const share of [1.7, ARM]) {
            const [ex, ey] = [pie.x + Math.cos(face) * pie.r * share, pie.y + Math.sin(face) * pie.r * share];
            let near = unit;
            for (const other of others) near = Math.min(near, Math.hypot(other.x - ex, other.y - ey) - other.r);
            room += near;
          }
          if (room > best) {
            best = room;
            pie.face = face;
          }
        }
        pie.pulled = ((chance * 7.3) % 1) < 0.12 + eaten * 0.66;
      }
    };
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: -0.02,
      accept: (x, y, r) => {
        if (r > unit * 0.3) {
          pies.push({ x, y, r, face: 0, pulled: false });
          return true;
        }
        seat();
        return !pies.some((pie) => {
          if (!pie.pulled || Math.abs(pie.x - x) > unit || Math.abs(pie.y - y) > unit) return false;
          const along = Math.max(pie.r * 0.6, Math.min(pie.r * ARM, (x - pie.x) * Math.cos(pie.face) + (y - pie.y) * Math.sin(pie.face)));
          return Math.hypot(pie.x + Math.cos(pie.face) * along - x, pie.y + Math.sin(pie.face) * along - y) < r * 0.9 + pie.r * 0.22;
        });
      },
      tiers: [
        { radius: 0.36, jitter: 0.06 },
        { radius: 0.138, jitter: 0.1 },
        { radius: 0.064, jitter: 0.16, fill: 0.6 },
        { radius: 0.028, jitter: 0.2, fill: 0.3 },
      ],
    });

    const makeOrder = (own: Rand, recipe: number, slices: number): Order => {
      const [halves, second, start] = rolls(own, 3);
      const other = (recipe + 1 + Math.floor(second * 5)) % 7;
      return { recipe, other: halves < 0.18 ? other : null, wobble: rolls(own, 4), spots: rolls(own, 96), slices, start: start * TAU };
    };

    const board = (k: Pizzaiolo, kind: number, color: string, turn: number) => {
      const wood = lerpColor(colors.wood, color, 0.08);
      ctx.save();
      ctx.rotate(turn);
      if (kind < 0.62) {
        const square = kind > 0.4;
        const shape: Trace = square
          ? (p) => {
              p.roundRect(-0.99, -0.99, 1.98, 1.98, 0.2);
              p.roundRect(0.8, -0.19, 0.68, 0.38, 0.14);
            }
          : (p) => {
              p.moveTo(1.03, 0);
              p.arc(0, 0, 1.03, 0, TAU);
              p.roundRect(0.8, -0.18, 0.66, 0.36, 0.14);
            };
        const lean: Dot = [Math.cos(-turn) * 0.05 - Math.sin(-turn) * 0.08, Math.sin(-turn) * 0.05 + Math.cos(-turn) * 0.08];
        ctx.save();
        ctx.translate(lean[0], lean[1]);
        fill(ctx, withAlpha(shadow, night ? 0.5 : 0.24), shape);
        ctx.restore();
        ctx.save();
        ctx.translate(lean[0] * 0.36, lean[1] * 0.36);
        fill(ctx, deep(wood, 0.34), shape);
        ctx.restore();
        fill(ctx, wood, shape);
        within(ctx, shape, () => {
          stroke(ctx, deep(wood, 0.13), k.wide(0.014), (p) => {
            for (let i = -7; i <= 7; i++) {
              p.moveTo(-1.1, i * 0.14 + 0.03);
              p.bezierCurveTo(-0.4, i * 0.14 - 0.05, 0.3, i * 0.14 + 0.07, 1.6, i * 0.14);
            }
          });
        });
        fill(ctx, deep(wood, 0.55), oval(1.31, 0, 0.055));
      } else if (kind < 0.84) {
        // Tin tray with a beaded rim
        const tin = lerpColor(white, dark, night ? 0.3 : 0.2);
        ctx.rotate(-turn);
        fill(ctx, withAlpha(shadow, night ? 0.5 : 0.24), oval(0.05, 0.08, 1.05));
        fill(ctx, deep(tin, 0.3), oval(0.01, 0.02, 1.05));
        fill(ctx, tin, oval(0, 0, 1.05));
        fill(ctx, deep(tin, 0.16), oval(0, 0, 0.97));
        for (let i = 0; i < 44; i++) fill(ctx, white, oval(Math.cos((i / 44) * TAU) * 1.01, Math.sin((i / 44) * TAU) * 1.01, 0.018));
      } else {
        // Checked paper
        const paper = slab(-1.0, -1.0, 2, 2, 0.02);
        ctx.save();
        ctx.translate(0.03, 0.05);
        fill(ctx, withAlpha(shadow, night ? 0.5 : 0.22), paper);
        ctx.restore();
        fill(ctx, white, paper);
        const check = contrastingColor(white, [color, red, dark], 1.6);
        ctx.fillStyle = withAlpha(check, 0.5);
        for (let i = 0; i < 6; i++) {
          ctx.fillRect(-1 + i * 0.342, -1, 0.17, 2);
          ctx.fillRect(-1, -1 + i * 0.342, 2, 0.17);
        }
      }
      ctx.restore();
    };

    /** Fingers go under the slice, the thumb over it. Points along +x away from the pizza, crust at x = 0. */
    const hand = (own: Rand) => {
      const [skinRoll, sleeveRoll, trim] = rolls(own, 3);
      const skin = pick(colors.skins, skinRoll);
      const sleeve = contrastingColor(skin, [pick(brights, sleeveRoll), white, dark], 1.7);
      const cuff = contrastingColor(skin, [contrastingColor(sleeve, [white, gold, dark], 1.4), sleeve], 1.35);
      const crease = deep(skin, 0.22);
      const arm: Trace = closed([0.62, -0.2], [1.12, -0.27], [1.18, -0.27, 1.19, -0.2], [1.21, 0, 1.19, 0.2], [1.18, 0.27, 1.12, 0.27], [0.62, 0.2]);
      const palm = closed([-0.16, -0.2], [0.0, -0.3, 0.3, -0.27, 0.66, -0.15], [0.66, 0.15], [0.4, 0.27, 0.06, 0.3, -0.16, 0.2], [-0.24, 0.1, -0.24, -0.1, -0.16, -0.2]);
      return {
        under: () => {
          ctx.save();
          ctx.translate(0.03, 0.07);
          fill(ctx, withAlpha(shadow, 0.24), arm);
          fill(ctx, withAlpha(shadow, 0.24), palm);
          ctx.restore();
          fill(ctx, sleeve, arm);
          if (trim < 0.5) within(ctx, arm, () => fill(ctx, contrastingColor(sleeve, [white, gold, dark], 1.4), (p) => [0.8, 0.94, 1.08].forEach((x) => p.rect(x, -0.4, 0.055, 0.8))));
          fill(ctx, skin, palm);
          ctx.lineCap = 'round';
          stroke(ctx, crease, 0.02, (p) => {
            for (const y of [-0.1, 0.02, 0.13]) {
              p.moveTo(-0.12, y);
              p.lineTo(0.14, y * 0.94);
            }
          });
          fill(ctx, cuff, slab(0.56, -0.23, 0.15, 0.46, 0.05));
        },
        over: () => {
          const thumb = closed([0.4, 0.16], [0.24, 0.3, 0.02, 0.26, -0.14, 0.14], [-0.24, 0.07, -0.22, -0.04, -0.12, -0.03], [0.02, 0.0, 0.1, 0.08, 0.26, 0.04]);
          ctx.save();
          ctx.translate(0.012, 0.035);
          fill(ctx, withAlpha(shadow, 0.3), thumb);
          ctx.restore();
          fill(ctx, skin, thumb);
          stroke(ctx, crease, 0.018, path([0.4, 0.16], [0.24, 0.3, 0.02, 0.26, -0.14, 0.14]));
          fill(ctx, lerpColor(skin, white, 0.55), oval(-0.145, 0.045, 0.05, 0.036, 0.5));
        },
      };
    };

    const serve = (r: number, own: Rand, x: number, y: number) => {
      const deal = (((shift * 7 + ((x - width / 2) / unit) * 0.71 + ((y - height / 2) / unit) * 1.27) % 1) + 1) % 1;
      const [recipeRoll, kind, colorRoll, lean, away, reach, how] = rolls(own, 7);
      const { face, pulled } = pies.find((pie) => pie.x === x && pie.y === y) ?? { face: how * TAU, pulled: false };
      const order = makeOrder(own, Math.floor((deal + recipeRoll * 0.12) * 7) % 7, how < 0.5 ? 6 : 8);
      const handRand = forkRand(own);
      const crumbs = rolls(own, 24);
      const size = r * 0.93 * pizzaSize;
      const k = new Pizzaiolo(ctx, colors, 1 / size, toppings * 1.6 - 0.18);
      const step = TAU / order.slices;
      const gone = Math.min(order.slices - 3, Math.floor((away * 0.75 + eaten * 0.55) * (order.slices * 0.42)));
      ctx.scale(size, size);
      board(k, kind, pick(brights, colorRoll), Math.floor(lean * 4) * (TAU / 4) + (lean * 4 % 1 - 0.5) * 0.9 + 0.4);
      const [from, to] = [face - step / 2, face + step / 2];
      const missing = gone * step;
      // Kept part: from the far side of the gap round to the pulled slice
      const kept: Trace = pulled ? wedge(to + missing, from + TAU) : gone > 0 ? wedge(to + missing, to + TAU) : oval(0, 0, 1.1);
      ctx.save();
      within(ctx, (p) => {
        ctx.save();
        ctx.translate(0.025, 0.045);
        kept(p);
        ctx.restore();
      }, () => {
        ctx.translate(0.025, 0.045);
        fill(ctx, withAlpha(shadow, 0.34), round(rim(order), 1.01));
      });
      ctx.restore();
      if (gone > 0) for (let i = 0; i < 12; i++) {
        const [a, d] = [to + crumbs[i] * missing, 0.25 + crumbs[i + 12] * 0.6];
        fill(ctx, i % 3 ? colors.crust : colors.char, oval(Math.cos(a) * d, Math.sin(a) * d, 0.012 + crumbs[i] * 0.012, 0.012, i));
      }
      const cutLine = (a: number) => {
        ctx.lineCap = 'butt';
        stroke(ctx, colors.dough, k.wide(0.026), path([0, 0], [Math.cos(a) * 0.93, Math.sin(a) * 0.93]));
      };
      within(ctx, kept, () => {
        k.pizza(order);
        if (pulled || gone > 0) {
          stroke(ctx, withAlpha(deep(colors.crust, 0.4), 0.55), k.wide(0.012, 0.6), (p) => {
            for (let i = 0; i < order.slices; i++) {
              p.moveTo(0, 0);
              p.lineTo(Math.cos(to + i * step) * 0.94, Math.sin(to + i * step) * 0.94);
            }
          });
          cutLine(to + missing);
          cutLine(pulled ? from : to);
        }
      });
      if (!pulled) return null;
      // Lifted slices and arms come after all boards, since they cross the table.
      return () => {
        ctx.scale(size, size);
        const far = 0.3 + reach * 0.2;
        const [dx, dy] = [Math.cos(face) * far, Math.sin(face) * far];
        const fingers = hand(handRand);
        const grip = (draw: () => void) => at(ctx, dx + Math.cos(face) * 0.93, dy + Math.sin(face) * 0.93, face, 0.86, draw);
        grip(fingers.under);
        ctx.save();
        ctx.translate(dx + 0.04, dy + 0.08);
        within(ctx, wedge(from, to), () => fill(ctx, withAlpha(shadow, 0.3), round(rim(order))));
        ctx.restore();
        ctx.save();
        ctx.translate(dx, dy);
        within(ctx, wedge(from, to), () => {
          k.pizza(order);
          cutLine(from);
          cutLine(to);
        });
        ctx.restore();
        k.threads(order, from, to, dx, dy, gone === 0);
        grip(fingers.over);
      };
    };

    const small: ((k: Pizzaiolo, own: Rand, r: number) => void)[] = [
      // A slice on a plate
      (k, own, r) => {
        const [tint, turn, recipe, rimRoll] = rolls(own, 4);
        const plate = pick(colors.plates, tint);
        fill(ctx, withAlpha(shadow, night ? 0.5 : 0.22), oval(0.06, 0.1, 1));
        fill(ctx, deep(plate, 0.24), oval(0.01, 0.03, 1));
        fill(ctx, plate, oval(0, 0, 1));
        const ink = contrastingColor(plate, [white, gold, red, dark], 1.6);
        if (rimRoll < 0.5) stroke(ctx, ink, k.wide(0.045), oval(0, 0, 0.9));
        else for (let i = 0; i < 20; i++) fill(ctx, ink, oval(Math.cos((i / 20) * TAU) * 0.9, Math.sin((i / 20) * TAU) * 0.9, 0.04));
        fill(ctx, pale(plate, 0.18), oval(0, 0, 0.76));
        const order = makeOrder(own, Math.floor(recipe * 7), 8);
        const size = ((0.36 * 0.93 * unit) / r) * Math.min(1.02, pizzaSize) * 0.92;
        at(ctx, 0, 0, turn * TAU, size, () => {
          const inner = new Pizzaiolo(ctx, colors, 1 / size / r, k.amount);
          const [from, to] = [-TAU / 16, TAU / 16];
          ctx.translate(-0.56, 0);
          ctx.save();
          ctx.translate(0.02, 0.04);
          within(ctx, wedge(from, to), () => fill(ctx, withAlpha(shadow, 0.3), round(rim(order))));
          ctx.restore();
          within(ctx, wedge(from, to), () => {
            inner.pizza({ ...order, other: null });
            for (const a of [from, to]) stroke(ctx, colors.dough, 0.024, path([0, 0], [Math.cos(a) * 0.93, Math.sin(a) * 0.93]));
          });
        });
      },
      // Lemonade with ice, seen into the glass
      (k, own) => {
        const [drink, turn, lemon] = rolls(own, 3);
        const juice = pick([gold, red, colors.pink, role(212, 0.5), colors.leaf], drink);
        fill(ctx, withAlpha(shadow, night ? 0.45 : 0.2), oval(0.1, 0.16, 0.8));
        fill(ctx, lerpColor(juice, white, 0.75), oval(0, 0, 0.8));
        fill(ctx, juice, oval(0, 0, 0.7));
        fill(ctx, deep(juice, 0.12), oval(0.05, 0.07, 0.6));
        fill(ctx, juice, oval(-0.02, 0, 0.58));
        for (const [ix, iy, t] of [[-0.24, 0.14, 0.4], [0.14, 0.26, 1.1]] as const) at(ctx, ix, iy, t + turn, 1, () => {
          fill(ctx, withAlpha(white, 0.55), slab(-0.17, -0.17, 0.34, 0.34, 0.06));
          fill(ctx, withAlpha(white, 0.7), slab(-0.17, -0.17, 0.2, 0.08, 0.04));
        });
        const peel = contrastingColor(juice, [gold, colors.leaf, red], 1.25);
        at(ctx, 0.3, -0.32, turn * TAU, 0.4, () => {
          fill(ctx, peel, oval(0, 0, 1));
          fill(ctx, white, oval(0, 0, 0.84));
          for (let i = 0; i < 8; i++) fill(ctx, pale(peel, 0.32), wedge((i / 8) * TAU + 0.07, ((i + 1) / 8) * TAU - 0.07, 0.74));
        });
        if (lemon < 0.6) stroke(ctx, contrastingColor(juice, [white, red, dark], 1.5), 0.13, path([-0.3, -0.2], [-0.95, -0.72]));
        stroke(ctx, white, k.wide(0.07), (p) => p.arc(0, 0, 0.75, 3.2, 4.2));
      },
      // Bowl of olives
      (k, own) => {
        const [tint] = rolls(own, 1);
        const spots = rolls(own, 24);
        const glaze = pick(colors.plates, tint);
        fill(ctx, withAlpha(shadow, night ? 0.45 : 0.22), oval(0.08, 0.13, 0.84));
        fill(ctx, deep(glaze, 0.2), oval(0.01, 0.03, 0.84));
        fill(ctx, glaze, oval(0, 0, 0.84));
        fill(ctx, deep(glaze, 0.42), oval(0, 0, 0.7));
        for (let i = 0; i < 10; i++) {
          const [a, d] = [i * 2.4 + spots[i], Math.sqrt((i + 0.4) / 10) * 0.52];
          const [x, y] = [Math.cos(a) * d, Math.sin(a) * d];
          const olive = spots[i + 11] < 0.5 ? colors.olive : lerpColor(colors.leaf, gold, 0.24);
          fill(ctx, deep(olive, 0.3), oval(x + 0.02, y + 0.03, 0.19, 0.15, spots[i] * TAU));
          fill(ctx, olive, oval(x, y, 0.18, 0.14, spots[i] * TAU));
          fill(ctx, pale(olive, 0.6), oval(x - 0.05, y - 0.05, 0.05, 0.03, spots[i] * TAU));
          if (i % 3 === 0) fill(ctx, red, oval(x + 0.1, y + 0.02, 0.04));
        }
        void k;
      },
      // Pizza wheel
      (k, own) => {
        const [tint, turn] = rolls(own, 2);
        const grip = pick(brights, tint);
        const steel = lerpColor(white, dark, 0.2);
        ctx.rotate(turn * TAU);
        for (const [shade, d] of [[withAlpha(shadow, night ? 0.45 : 0.22), 0.1], [null, 0]] as const) {
          ctx.save();
          const [sx, sy] = [d * Math.cos(-turn * TAU) - d * Math.sin(-turn * TAU), d * Math.sin(-turn * TAU) + d * Math.cos(-turn * TAU)];
          ctx.translate(sx, sy);
          fill(ctx, shade ?? deep(grip, 0.1), slab(0.16, -0.15, 1.0, 0.3, 0.14));
          if (!shade) fill(ctx, pale(grip, 0.3), slab(0.24, -0.1, 0.84, 0.09, 0.045));
          fill(ctx, shade ?? steel, slab(-0.12, -0.09, 0.36, 0.18, 0.05));
          fill(ctx, shade ?? steel, oval(-0.5, 0, 0.56));
          ctx.restore();
        }
        fill(ctx, deep(steel, 0.12), closed([-0.98, 0.2], [-0.7, 0.7, -0.2, 0.6, 0.02, 0.14], [-0.3, 0.36, -0.7, 0.42, -0.98, 0.2]));
        stroke(ctx, white, k.wide(0.05), (p) => p.arc(-0.5, 0, 0.44, 3.4, 4.9));
        fill(ctx, deep(steel, 0.4), oval(-0.5, 0, 0.11));
        stroke(ctx, colors.sauce, 0.06, (p) => p.arc(-0.5, 0, 0.53, 1.3, 2.6));
      },
      // Ball of dough on flour
      (_, own) => {
        const spots = rolls(own, 40);
        for (let i = 0; i < 20; i++) {
          const a = spots[i] * TAU;
          const d = 0.5 + spots[i + 20] * 0.5;
          fill(ctx, withAlpha(white, night ? 0.6 : 0.95), oval(Math.cos(a) * d, Math.sin(a) * d, 0.05 + spots[i] * 0.05, 0.04, a));
        }
        fill(ctx, withAlpha(white, night ? 0.5 : 0.9), oval(0.02, 0.05, 0.76, 0.7));
        fill(ctx, withAlpha(shadow, 0.22), oval(0.07, 0.12, 0.62, 0.58));
        fill(ctx, deep(colors.dough, 0.08), oval(0, 0, 0.62, 0.59));
        fill(ctx, pale(colors.dough, 0.36), oval(-0.07, -0.08, 0.48, 0.44));
        ctx.lineCap = 'round';
        stroke(ctx, deep(colors.dough, 0.2), 0.045, (p) => {
          p.moveTo(-0.16, 0.04);
          p.quadraticCurveTo(0.02, -0.12, 0.2, 0.0);
          p.moveTo(-0.02, -0.06);
          p.quadraticCurveTo(0.04, 0.1, 0.0, 0.2);
        });
      },
      // Tomatoes on the vine
      (k, own) => {
        const [turn] = rolls(own, 1);
        ctx.rotate((turn - 0.5) * 2);
        const fruit: Dot[] = [[-0.5, -0.24], [0.02, -0.4], [0.5, -0.16], [-0.2, 0.26], [0.32, 0.34]];
        for (const [x, y] of fruit) fill(ctx, withAlpha(shadow, night ? 0.45 : 0.2), oval(x + 0.08, y + 0.12, 0.31));
        for (const [x, y] of fruit) {
          fill(ctx, deep(colors.sauce, 0.16), oval(x, y, 0.31));
          fill(ctx, colors.sauce, oval(x - 0.03, y - 0.03, 0.26));
          fill(ctx, white, oval(x - 0.13, y - 0.13, 0.06, 0.035, -0.7));
        }
        ctx.lineCap = 'round';
        stroke(ctx, colors.green, k.wide(0.06), (p) => {
          p.moveTo(-0.86, 0.12);
          p.quadraticCurveTo(-0.1, -0.12, 0.86, 0.12);
          for (const [x, y] of fruit) {
            p.moveTo(x * 0.9, 0.0);
            p.lineTo(x, y);
          }
        });
        for (const [x, y] of fruit) for (let i = 0; i < 5; i++) stroke(ctx, colors.green, 0.05, path([x, y], [x + Math.cos(i * 1.256) * 0.14, y + Math.sin(i * 1.256) * 0.14]));
      },
    ];

    const draw = (item: (typeof items)[number], work: () => void) => {
      ctx.save();
      ctx.translate(item.x, item.y);
      work();
      ctx.restore();
    };
    for (const item of [...items].reverse()) {
      const { r, rotation, tier, rand: own } = item;
      if (tier === 0) continue;
      draw(item, () => {
        if (tier === 1) {
          const [what] = rolls(own, 1);
          const size = r * 0.92;
          ctx.scale(size, size);
          pick([small[0], small[0], small[1], small[1], small[2], small[3], small[4], small[5]], what)(new Pizzaiolo(ctx, colors, 1 / size, toppings * 1.6 - 0.18), own, size);
          return;
        }
        const k = new Pizzaiolo(ctx, colors, 1, 1);
        const [what, seed] = rolls(own, 2);
        if (tier === 2) {
          if (r < 3.5) return;
          if (what < 0.34) {
            k.basil(-r * 0.16, r * 0.06, r * 0.66, rotation);
            if (seed < 0.5) k.basil(r * 0.3, r * 0.2, r * 0.48, rotation + 1.1);
          } else if (what < 0.54) k.mushroom(0, 0, r * 0.6, rotation);
          else if (what < 0.72) k.tomato(0, 0, r * 0.5, rotation);
          else if (what < 0.86) {
            k.olive(-r * 0.24, -r * 0.1, r * 0.33, deep(colors.olive, -0.2));
            k.olive(r * 0.3, r * 0.2, r * 0.3, table);
          } else k.shaving(0, 0, r * 0.62, rotation);
        } else if (r > 2) {
          if (what < 0.6) {
            // Flour
            const dust = rolls(own, 9);
            for (let i = 0; i < 4; i++) fill(ctx, night ? withAlpha(white, 0.55) : white, oval((dust[i] - 0.5) * r * 1.6, (dust[i + 4] - 0.5) * r * 1.6, r * (0.1 + dust[i] * 0.16), r * 0.12, i));
          } else fill(ctx, what < 0.8 ? colors.crust : colors.leaf, oval(0, 0, r * 0.32, r * 0.18, rotation));
        }
      });
    }
    seat();
    const lifts: (() => void)[] = [];
    for (const item of items) {
      if (item.tier > 0) continue;
      draw(item, () => {
        const lift = serve(item.r, item.rand, item.x, item.y);
        if (lift) lifts.push(() => draw(item, lift));
      });
    }
    lifts.forEach((lift) => lift());
  },
};
