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
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crateSize', label: 'Crate Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fruitMix', label: 'Kinds of Fruit', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'cloth', label: 'Checks of the Cloth (fine to broad)', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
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
  wood: string;
  woodDark: string;
  brown: string;
  kraft: string;
  gold: string;
  orange: string;
  red: string;
  pink: string;
  green: string;
  leaf: string;
  lime: string;
  plum: string;
  fig: string;
  blue: string;
  cream: string;
  papers: string[];
}

const leafPath = closed([0, 0], [0.3, -0.42, 0.9, -0.42, 1.1, 0], [0.8, 0.34, 0.3, 0.32, 0, 0]);
const pearPath = closed([0, -0.98], [0.3, -0.98, 0.36, -0.6, 0.42, -0.36], [0.5, -0.06, 0.8, 0.06, 0.78, 0.44], [0.76, 0.84, 0.4, 1, 0, 1], [-0.4, 1, -0.76, 0.84, -0.78, 0.44], [-0.8, 0.06, -0.5, -0.06, -0.42, -0.36], [-0.36, -0.6, -0.3, -0.98, 0, -0.98]);
const figPath = closed([0, -1.02], [0.14, -0.96, 0.14, -0.66, 0.34, -0.42], [0.72, -0.06, 0.92, 0.16, 0.84, 0.5], [0.72, 0.94, 0.34, 0.98, 0, 0.98], [-0.34, 0.98, -0.72, 0.94, -0.84, 0.5], [-0.92, 0.16, -0.72, -0.06, -0.34, -0.42], [-0.14, -0.66, -0.14, -0.96, 0, -1.02]);
const lemonPath = closed([-1.06, 0], [-0.96, -0.12, -0.86, -0.2, -0.78, -0.34], [-0.5, -0.8, 0.5, -0.8, 0.78, -0.34], [0.86, -0.2, 0.96, -0.12, 1.06, 0], [0.96, 0.12, 0.86, 0.2, 0.78, 0.34], [0.5, 0.8, -0.5, 0.8, -0.78, 0.34], [-0.86, 0.2, -0.96, 0.12, -1.06, 0]);
const applePath = closed([0, -0.7], [0.24, -0.92, 0.98, -0.86, 0.94, -0.06], [0.9, 0.6, 0.44, 0.96, 0, 0.82], [-0.44, 0.96, -0.9, 0.6, -0.94, -0.06], [-0.98, -0.86, -0.24, -0.92, 0, -0.7]);

type Fruit = (g: Grocer, roll: number, own: Rand) => void;

class Grocer {
  constructor(
    readonly ctx: Ctx,
    readonly c: Colors,
    readonly px: number,
  ) {}

  wide(width: number, pixels = 0.8) {
    return Math.max(width, this.px * pixels);
  }

  shade(trace: Trace, dx: number, dy: number, alpha = 0.3) {
    const { ctx, c } = this;
    ctx.save();
    ctx.translate(dx, dy);
    fill(ctx, withAlpha(c.shadow, alpha), trace);
    ctx.restore();
  }

  /** Skin with a dark side below right, a lighter cheek and the dull bloom that fresh fruit has */
  skin(shape: Trace, color: string, bloom = 0.16) {
    const { ctx, c } = this;
    this.shade(shape, 0.06, 0.13);
    // A dark rim parts pieces of one colour that lie on top of each other
    ctx.save();
    ctx.scale(1.055, 1.055);
    fill(ctx, withAlpha(c.shadow, 0.24), shape);
    ctx.restore();
    fill(ctx, c.deep(color, 0.3), shape);
    within(ctx, shape, () => {
      ctx.save();
      ctx.translate(-0.09, -0.11);
      fill(ctx, color, shape);
      ctx.restore();
      if (this.px < 0.14) fill(ctx, withAlpha(c.pale(color, 0.6), bloom * 2.4), oval(-0.28, -0.3, 0.52, 0.42, -0.6));
    });
  }

  gleam(x: number, y: number, r: number, turn = -0.7) {
    fill(this.ctx, withAlpha(this.c.white, 0.86), oval(x, y, r, r * 0.42, turn));
  }

  leaf(x: number, y: number, size: number, turn: number) {
    const { ctx, c, px } = this;
    at(ctx, x, y, turn, size, () => {
      this.shade(leafPath, 0.05, 0.12, 0.24);
      fill(ctx, c.green, leafPath);
      fill(ctx, c.leaf, closed([0, 0], [0.3, -0.42, 0.9, -0.42, 1.1, 0]));
      if (px / size < 0.12) stroke(ctx, c.pale(c.leaf, 0.5), 0.055, path([0, 0], [0.95, 0]));
    });
  }

  stem(x: number, y: number, dx: number, dy: number) {
    this.ctx.lineCap = 'round';
    stroke(this.ctx, this.c.brown, this.wide(0.11), path([x, y], [x + dx * 0.2, y + dy * 0.7, x + dx, y + dy]));
  }

  tissue(color: string, seed: number) {
    const { ctx, c } = this;
    const sheet = (grow: number, turn: number): Trace => (p) => {
      const n = 11;
      for (let i = 0; i < n; i++) {
        const [a, b] = [(i / n) * TAU + turn, ((i + 1) / n) * TAU + turn];
        const d = grow * (1.36 + 0.09 * Math.sin(i * 2.3 + seed * 20));
        if (!i) p.moveTo(Math.cos(a) * grow * 1.05, Math.sin(a) * grow * 1.05);
        p.lineTo(Math.cos(mix(a, b, 0.36)) * d, Math.sin(mix(a, b, 0.36)) * d);
        p.quadraticCurveTo(Math.cos(mix(a, b, 0.6)) * d * 0.94, Math.sin(mix(a, b, 0.6)) * d * 0.94, Math.cos(b) * grow * 1.05, Math.sin(b) * grow * 1.05);
      }
      p.closePath();
    };
    fill(ctx, c.deep(color, 0.22), sheet(1.02, seed + 0.16));
    fill(ctx, color, sheet(0.98, seed));
    if (this.px < 0.12) stroke(ctx, c.deep(color, 0.16), 0.045, (p) => {
      for (let i = 0; i < 11; i++) {
        const a = ((i + 0.4) / 11) * TAU + seed;
        p.moveTo(Math.cos(a) * 0.8, Math.sin(a) * 0.8);
        p.lineTo(Math.cos(a + 0.05) * 1.2, Math.sin(a + 0.05) * 1.2);
      }
    });
  }
}

interface Kind {
  draw: Fruit;
  /** Pieces next to each other and behind each other */
  cols: number;
  rows: number;
  /** Radius in a full crate; neighbours touch and overlap a little */
  size: number;
  tone: (c: Colors) => string;
  /** Tissue paper under each piece */
  wrapped?: boolean;
  /** Every second piece lies the other way round */
  turned?: boolean;
}

const KINDS: readonly Kind[] = [
  {
    // Red apples in tissue
    cols: 4, rows: 3, size: 0.061, wrapped: true, tone: (c) => c.red,
    draw: (g, roll) => {
      const { ctx, c } = g;
      g.skin(applePath, c.red);
      if (g.px < 0.1) {
        ctx.lineCap = 'round';
        stroke(ctx, withAlpha(c.gold, 0.75), 0.06, (p) => {
          for (const [x, y, l] of [[-0.42, 0.1, 0.32], [-0.14, 0.3, 0.3], [0.2, 0.2, 0.34], [0.46, -0.06, 0.26]]) {
            p.moveTo(x, y);
            p.quadraticCurveTo(x * 1.12, y + l * 0.5, x * 0.9, y + l);
          }
        });
      }
      fill(ctx, c.deep(c.red, 0.42), oval(0, -0.56, 0.26, 0.1));
      g.stem(0, -0.54, 0.12, -0.42);
      if (roll < 0.5) g.leaf(0.06, -0.66, 0.52, -0.5);
      g.gleam(-0.42, -0.32, 0.17);
    },
  },
  {
    // Lemons with leaves
    cols: 4, rows: 3, size: 0.068, tone: (c) => c.gold,
    draw: (g, roll) => {
      const { ctx, c } = g;
      if (roll < 0.6) {
        g.leaf(-0.8, -0.1, 0.72, -2.2 + roll);
        g.leaf(-0.78, 0.06, 0.6, 2.3 + roll);
      }
      g.skin(lemonPath, c.gold, 0.2);
      if (g.px < 0.09) for (const [x, y] of [[0.1, 0.3], [0.36, 0.1], [0.3, 0.4], [-0.1, 0.44], [0.52, 0.24], [-0.36, 0.32]]) fill(ctx, c.deep(c.gold, 0.2), oval(x, y, 0.035));
      g.gleam(-0.32, -0.34, 0.2, -0.3);
    },
  },
  {
    // Figs, some of them open
    cols: 5, rows: 3, size: 0.066, tone: (c) => c.fig,
    draw: (g, roll) => {
      const { ctx, c } = g;
      g.skin(figPath, c.fig, 0.14);
      if (roll < 0.24) {
        ctx.save();
        ctx.scale(0.84, 0.86);
        ctx.translate(0, 0.08);
        fill(ctx, c.cream, figPath);
        ctx.restore();
        fill(ctx, c.deep(c.pink, 0.1), oval(0, 0.32, 0.48, 0.5));
        fill(ctx, c.pink, oval(0, 0.32, 0.34, 0.36));
        for (let i = 0; i < 12; i++) fill(ctx, c.cream, oval(Math.cos(i * 0.524) * 0.32, 0.32 + Math.sin(i * 0.524) * 0.35, 0.04));
        return;
      }
      ctx.lineCap = 'round';
      if (g.px < 0.11) stroke(ctx, c.pale(c.fig, 0.4), 0.045, (p) => {
        for (const x of [-0.5, -0.18, 0.18, 0.5]) {
          p.moveTo(x * 0.24, -0.6);
          p.bezierCurveTo(x * 0.9, -0.2, x * 1.4, 0.3, x * 0.8, 0.8);
        }
      });
      g.gleam(-0.44, 0.06, 0.16, -1.1);
      fill(ctx, c.leaf, oval(0, -0.94, 0.11, 0.09));
    },
  },
  {
    // Plums with bloom
    cols: 5, rows: 4, size: 0.06, tone: (c) => c.plum,
    draw: (g) => {
      const { ctx, c } = g;
      g.skin(oval(0, 0, 0.86, 0.96), c.plum, 0.18);
      stroke(ctx, c.deep(c.plum, 0.36), g.wide(0.05), path([0.04, -0.9], [0.46, -0.3, 0.42, 0.4, 0.1, 0.92]));
      g.stem(0.02, -0.82, -0.06, -0.34);
      g.gleam(-0.4, -0.28, 0.17, -0.9);
    },
  },
  {
    // Net melons
    cols: 3, rows: 2, size: 0.092, tone: (c) => c.lime,
    draw: (g) => {
      const { ctx, c } = g;
      g.skin(oval(0, 0, 0.98, 0.94), c.lime);
      within(ctx, oval(0, 0, 0.98, 0.94), () => {
        // Ribs run from stem to foot, corky net between them
        const net = c.pale(c.lime, 0.62);
        stroke(ctx, net, g.wide(0.032), (p) => {
          for (let i = 0; i < 34; i++) {
            const [x, y] = [Math.cos(i * 2.4) * Math.sqrt(i / 34) * 0.95, Math.sin(i * 2.4) * Math.sqrt(i / 34) * 0.9];
            p.moveTo(x - 0.12, y - 0.03);
            p.quadraticCurveTo(x, y + 0.06 * Math.cos(i), x + 0.12, y - 0.05 * Math.sin(i));
            p.moveTo(x + 0.02, y - 0.12);
            p.quadraticCurveTo(x + 0.05 * Math.sin(i), y, x - 0.03, y + 0.12);
          }
        });
        stroke(ctx, c.deep(c.lime, 0.3), g.wide(0.06), (p) => {
          for (const k of [-0.78, -0.4, 0, 0.4, 0.78]) {
            p.moveTo(k * 0.16, -0.82);
            p.bezierCurveTo(k * 1.16, -0.6, k * 1.4, 0.5, k * 0.3, 0.98);
          }
        });
      });
      ctx.lineCap = 'round';
      stroke(ctx, c.deep(c.green, 0.1), g.wide(0.12), (p) => {
        p.moveTo(-0.24, -1.02);
        p.quadraticCurveTo(0, -1.12, 0.24, -1.0);
        p.moveTo(0, -1.04);
        p.lineTo(0, -0.8);
      });
      g.gleam(-0.46, -0.46, 0.17);
    },
  },
  {
    // Cherries in pairs
    cols: 5, rows: 4, size: 0.067, tone: (c) => c.deep(c.red, 0.22),
    draw: (g, roll) => {
      const { ctx, c } = g;
      const cherry = lerpColor(c.red, c.fig, 0.24);
      ctx.lineCap = 'round';
      for (const [x, y] of [[-0.4, 0.22], [0.4, 0.34]] as const) at(ctx, x, y, 0, 0.52, () => {
        g.skin(oval(0, 0, 0.98, 0.92), cherry);
        fill(ctx, c.deep(cherry, 0.4), oval(0.04, -0.52, 0.28, 0.12));
        g.gleam(-0.4, -0.3, 0.2);
      });
      stroke(ctx, c.leaf, g.wide(0.075), (p) => {
        p.moveTo(-0.38, -0.04);
        p.quadraticCurveTo(-0.3, -0.6, 0.1, -0.94);
        p.quadraticCurveTo(0.36, -0.5, 0.42, 0.08);
      });
      if (roll < 0.35) g.leaf(0.1, -0.92, 0.5, 0.2);
    },
  },
  {
    // Oranges, each with a star at the top
    cols: 4, rows: 3, size: 0.07, tone: (c) => c.orange,
    draw: (g, roll) => {
      const { ctx, c } = g;
      g.skin(oval(0, 0, 0.95), c.orange);
      if (g.px < 0.09) for (let i = 0; i < 14; i++) fill(ctx, c.deep(c.orange, 0.16), oval(Math.cos(i * 2.4) * Math.sqrt(i / 14) * 0.8, Math.sin(i * 2.4) * Math.sqrt(i / 14) * 0.8, 0.034));
      fill(ctx, c.green, (p) => {
        for (let i = 0; i < 10; i++) p.lineTo(0.08 + Math.cos((i / 10) * TAU) * (i % 2 ? 0.07 : 0.2), -0.12 + Math.sin((i / 10) * TAU) * (i % 2 ? 0.07 : 0.2));
        p.closePath();
      });
      if (roll < 0.4) g.leaf(0.08, -0.14, 0.76, roll * 9 - 1);
      g.gleam(-0.46, -0.4, 0.19);
    },
  },
  {
    // Pears, heads up and down in turn
    cols: 5, rows: 2, size: 0.09, turned: true, tone: (c) => c.leaf,
    draw: (g, roll) => {
      const { ctx, c } = g;
      const pear = lerpColor(c.lime, c.gold, 0.12 + 0.6 * ((roll * 5) % 1));
      g.skin(pearPath, pear, 0.2);
      if (roll < 0.6) fill(ctx, withAlpha(c.red, 0.36), oval(0.3, 0.4, 0.3, 0.4, -0.2));
      if (g.px < 0.08) for (const [x, y] of [[-0.2, 0.6], [0.06, 0.4], [-0.36, 0.3], [0.1, -0.2], [0.34, 0.66], [-0.06, 0.06]]) fill(ctx, c.deep(pear, 0.26), oval(x, y, 0.034));
      g.stem(0, -0.94, 0.12, -0.32);
      g.gleam(-0.4, 0.24, 0.2, -1.2);
    },
  },
  {
    // Peaches in tissue
    cols: 4, rows: 3, size: 0.061, wrapped: true, tone: (c) => c.pink,
    draw: (g) => {
      const { ctx, c } = g;
      const peach = lerpColor(c.gold, c.pink, 0.5);
      g.skin(oval(0, 0, 0.94, 0.92), peach, 0.2);
      within(ctx, oval(0, 0, 0.94, 0.92), () => {
        fill(ctx, withAlpha(c.red, 0.44), closed([0.05, -0.95], [0.5, -0.4, 0.4, 0.4, 0.05, 0.95], [1.2, 0.9], [1.2, -0.9]));
      });
      stroke(ctx, c.deep(peach, 0.3), g.wide(0.055), path([0.02, -0.72], [0.36, -0.3, 0.34, 0.36, 0.02, 0.84]));
      fill(ctx, c.deep(peach, 0.45), oval(0.0, -0.66, 0.16, 0.08));
      g.gleam(-0.44, -0.34, 0.18);
    },
  },
  {
    // Pomegranates, one of them broken open
    cols: 4, rows: 3, size: 0.07, tone: (c) => c.red,
    draw: (g, roll) => {
      const { ctx, c } = g;
      const rind = lerpColor(c.red, c.pink, 0.36);
      const crown: Trace = (p) => {
        for (let i = 0; i < 12; i++) p.lineTo(0.1 + Math.cos((i / 12) * TAU) * (i % 2 ? 0.16 : 0.34), -0.16 + Math.sin((i / 12) * TAU) * (i % 2 ? 0.16 : 0.34));
        p.closePath();
      };
      g.skin(oval(0, 0, 0.98, 0.94), rind);
      if (roll < 0.26) {
        fill(ctx, c.cream, oval(0.02, 0.02, 0.8, 0.76));
        for (let i = 0; i < 24; i++) {
          const [a, d] = [i * 2.4, Math.sqrt((i + 0.5) / 24) * 0.66];
          fill(ctx, i % 3 ? c.deep(c.red, 0.16) : c.red, oval(0.02 + Math.cos(a) * d, 0.02 + Math.sin(a) * d, 0.12, 0.085, a));
        }
        return;
      }
      fill(ctx, c.deep(rind, 0.3), crown);
      fill(ctx, c.deep(rind, 0.55), oval(0.1, -0.16, 0.13));
      g.gleam(-0.5, -0.38, 0.18);
    },
  },
  {
    // Pineapples side by side
    cols: 4, rows: 1, size: 0.1, tone: (c) => c.gold,
    draw: (g) => {
      const { ctx, c } = g;
      const crown: Trace = (p) => {
        for (const [x, y, w] of [[-0.62, -0.92, 0.16], [0.62, -0.92, 0.16], [-0.4, -1.24, 0.17], [0.4, -1.24, 0.17], [-0.16, -1.46, 0.16], [0.18, -1.44, 0.16], [0, -1.6, 0.17]]) {
          p.moveTo(-w, -0.42);
          p.quadraticCurveTo(x * 0.5 - w, y * 0.6, x, y);
          p.quadraticCurveTo(x * 0.5 + w, y * 0.6, w, -0.42);
          p.closePath();
        }
      };
      const body: Trace = oval(0, 0.5, 0.72, 1.0);
      g.shade(crown, 0.06, 0.12);
      fill(ctx, c.green, crown);
      fill(ctx, c.leaf, closed([-0.12, -0.42], [-0.16, -0.9, -0.1, -1.2, -0.05, -1.34], [0.04, -1.1, 0.04, -0.7, 0.08, -0.42]));
      g.skin(body, c.gold, 0.1);
      within(ctx, body, () => {
        stroke(ctx, c.deep(c.orange, 0.26), g.wide(0.05), (p) => {
          for (let i = -6; i <= 6; i++) for (const dir of [-1, 1]) {
            p.moveTo(i * 0.32 - dir * 1.2, -0.7);
            p.quadraticCurveTo(i * 0.32 + dir * 0.1, 0.36, i * 0.32 + dir * 1.2, 1.7);
          }
        });
      });
      g.gleam(-0.36, 0.1, 0.16, -1.2);
    },
  },
  {
    // Grapes, bunch after bunch
    cols: 4, rows: 2, size: 0.082, tone: (c) => c.plum,
    draw: (g, roll) => {
      const { ctx, c } = g;
      const grape = roll < 0.5 ? c.plum : lerpColor(c.plum, c.fig, 0.5);
      const spots: Dot[] = [];
      [5, 4, 5, 4, 3, 2, 1].forEach((count, row) => {
        for (let i = 0; i < count; i++) spots.push([(i - (count - 1) / 2) * 0.36 + (row % 2) * 0.04, -0.56 + row * 0.27]);
      });
      g.stem(0, -0.6, 0.04, -0.44);
      g.leaf(0.04, -0.78, 0.6, -0.2);
      for (const [x, y] of spots) fill(ctx, withAlpha(c.shadow, 0.3), oval(x + 0.05, y + 0.09, 0.21));
      spots.forEach(([x, y], i) => {
        fill(ctx, c.deep(grape, 0.3), oval(x, y, 0.21));
        fill(ctx, i % 3 ? grape : c.pale(grape, 0.14), oval(x - 0.02, y - 0.03, 0.175));
        if (g.px < 0.1) fill(ctx, withAlpha(c.white, 0.8), oval(x - 0.08, y - 0.09, 0.05, 0.032, -0.7));
      });
    },
  },
  {
    // Kiwis, with cut ones in between
    cols: 5, rows: 3, size: 0.062, tone: (c) => c.brown,
    draw: (g, roll) => {
      const { ctx, c } = g;
      const shape = oval(0, 0, 0.84, 0.96);
      if (roll < 0.36) {
        g.skin(shape, c.brown);
        fill(ctx, c.lime, oval(0, 0, 0.74, 0.86));
        fill(ctx, c.pale(c.lime, 0.24), oval(0, 0, 0.6, 0.7));
        for (let i = 0; i < 14; i++) fill(ctx, c.dark, oval(Math.cos((i / 14) * TAU) * 0.36, Math.sin((i / 14) * TAU) * 0.44, 0.075, 0.04, (i / 14) * TAU));
        fill(ctx, c.cream, oval(0, 0, 0.18, 0.26));
        return;
      }
      g.skin(shape, lerpColor(c.brown, c.gold, 0.16), 0.12);
      ctx.lineCap = 'round';
      if (g.px < 0.1) stroke(ctx, c.deep(c.brown, 0.24), 0.04, (p) => {
        for (const [x, y] of [[-0.3, -0.3], [0.1, -0.5], [0.3, 0], [-0.1, 0.1], [0.2, 0.44], [-0.4, 0.3], [-0.12, 0.62]]) {
          p.moveTo(x, y);
          p.lineTo(x + 0.05, y + 0.13);
        }
      });
      fill(ctx, c.deep(c.brown, 0.42), oval(0, -0.84, 0.12, 0.06));
    },
  },
  {
    // Strawberries
    cols: 6, rows: 4, size: 0.053, tone: (c) => c.red,
    draw: (g) => {
      const { ctx, c } = g;
      const berry = closed([0, -0.62], [0.6, -0.86, 1.02, -0.5, 0.82, 0.02], [0.66, 0.5, 0.3, 0.96, 0, 0.98], [-0.3, 0.96, -0.66, 0.5, -0.82, 0.02], [-1.02, -0.5, -0.6, -0.86, 0, -0.62]);
      g.skin(berry, c.red);
      if (g.px < 0.12) for (const [x, y] of [[-0.4, -0.18], [0, -0.14], [0.42, -0.16], [-0.24, 0.2], [0.2, 0.22], [0, 0.56], [0.5, 0.18], [-0.54, 0.14]]) fill(ctx, c.gold, oval(x, y, 0.045, 0.075));
      fill(ctx, c.leaf, (p) => {
        for (let i = 0; i < 5; i++) {
          const a = Math.PI * (0.08 + i * 0.21);
          p.moveTo(0, -0.74);
          p.quadraticCurveTo(Math.cos(a - 0.3) * 0.4, -0.66 + Math.sin(a - 0.3) * 0.2, Math.cos(a) * 0.66, -0.66 + Math.sin(a) * 0.34);
          p.quadraticCurveTo(Math.cos(a + 0.3) * 0.36, -0.7 + Math.sin(a + 0.3) * 0.16, 0, -0.74);
        }
      });
      g.stem(0, -0.7, 0.05, -0.26);
    },
  },
];

// scheme-mode: semantic — bg and one more hue make the checked cloth, fruit by its natural hue, papers and labels from all fgColors
export const fruitCrateMarket: PatternGenerator = {
  name: 'fruit-crate-market',
  displayName: 'Fruit Crate Market',
  description:
    'Market crates packed row by row with apples in tissue paper, lemons with leaves, figs, plums, melons, cherries, pears and grapes on a checked cloth, with one piece always out of line, paper bags to fill and a cat asleep among them.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const crateSize = getParam(options, paramDefs, 'crateSize');
    const fruitMix = getParam(options, paramDefs, 'fruitMix');
    const cloth = getParam(options, paramDefs, 'cloth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const [slideX, slideY, deal, tilt, clothRoll] = rolls(forkRand(rand), 5);
    const place = forkPlaces(rand);

    const palette = readPalette(bg, fgColors);
    const { light, dark, role, deep, pale, single, night, white, shadow } = palette;
    const tone = (t: number) => lerpColor(light, dark, t);
    const gold = role(44, 0.16);
    const red = role(4, 0.66);
    const warm = lerpColor(red, gold, 0.42);
    const brown = single ? tone(0.72) : deep(warm, 0.46);
    const green = role(130, 0.78);
    const violet = role(292, 0.8);
    const blue = role(216, 0.86);
    const papers = single ? [tone(0.14), tone(0.44), tone(0.66)] : [white, pale(role(350, 0), 0.42), pale(blue, 0.5), pale(gold, 0.5), pale(green, 0.5)];
    const colors: Colors = {
      ...palette,
      gold,
      red,
      brown,
      wood: single ? tone(0.26) : lerpColor(pale(gold, 0.36), brown, 0.24),
      woodDark: single ? tone(0.5) : lerpColor(pale(gold, 0.2), brown, 0.6),
      kraft: single ? tone(0.3) : lerpColor(pale(gold, 0.3), brown, 0.36),
      orange: single ? tone(0.42) : lerpColor(gold, warm, 0.78),
      pink: single ? tone(0.3) : lerpColor(role(350, 0), red, 0.2),
      green: single ? tone(0.84) : deep(green, 0.14),
      leaf: single ? tone(0.66) : pale(green, night ? 0 : 0.12),
      lime: single ? tone(0.36) : pale(lerpColor(green, gold, 0.5), 0.14),
      plum: single ? tone(0.8) : lerpColor(violet, blue, 0.46),
      fig: single ? tone(0.92) : lerpColor(violet, dark, night ? 0.24 : 0.36),
      blue,
      cream: single ? tone(0.04) : pale(gold, 0.76),
      papers,
    };
    const unit = Math.min(width, height) / granularity;
    const angle = (tilt - 0.5) * 0.16;
    const inPicture = pictureTest({ width, height }, { unit, angle });
    const pixel = 1 / unit;
    const [cos, sin] = [Math.cos(angle), Math.abs(Math.sin(angle))];
    const [reachX, reachY] = [((width * cos + height * sin) / 2) * pixel, ((height * cos + width * sin) / 2) * pixel];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.rotate(angle);
    ctx.lineJoin = 'round';

    // ── Checked cloth. It lies in soft folds, so the checks bend, most of all along the hems.
    const hue = pick(single ? [contrastingColor(bg, [dark, light], 1.6)] : [red, blue, green, violet], clothRoll);
    const check = 0.075 * cloth;
    const hem = 1.31;
    const bend = (x: number, y: number): Dot => {
      const fold = (y + slideY) / hem - Math.floor((y + slideY) / hem);
      const edge = Math.exp(-(((fold - 0.5) * 7) ** 2));
      return [x + 0.02 * Math.sin(y * 4.1 + slideX * 9) + edge * 0.05 * Math.sin(x * 7 + slideX * 5), y + 0.022 * Math.sin(x * 3.3 + slideY * 9) + edge * 0.045 * Math.sin(x * 9.5 + slideY * 4)];
    };
    const band = night ? 0.2 : 0.24;
    if (check > pixel * 1.5) {
      ctx.fillStyle = withAlpha(hue, band);
      const step = Math.max(0.05, pixel * 6);
      for (const across of [false, true]) {
        const [far, long] = across ? [reachY, reachX] : [reachX, reachY];
        ctx.beginPath();
        for (let i = Math.floor(-(far + 0.1) / check / 2); i * check * 2 < far + 0.1; i++) {
          const [a, b] = [i * check * 2, i * check * 2 + check];
          const n = Math.ceil((long * 2 + 0.2) / step);
          for (let j = 0; j <= n; j++) {
            const t = -long - 0.1 + j * step;
            const [x, y] = across ? bend(t, a) : bend(a, t);
            if (j) ctx.lineTo(x, y);
            else ctx.moveTo(x, y);
          }
          for (let j = n; j >= 0; j--) {
            const t = -long - 0.1 + j * step;
            ctx.lineTo(...(across ? bend(t, b) : bend(b, t)));
          }
          ctx.closePath();
        }
        ctx.fill();
      }
    }

    const kinds = Math.max(4, Math.round(KINDS.length * fruitMix));
    const outline = Math.max(0.0035, pixel * 0.5);

    /** Board with rounded ends, grain and two nails */
    const board = (x: number, y: number, w: number, h: number, color: string) => {
      fill(ctx, deep(color, 0.3), slab(x, y + 0.004, w, h, 0.006));
      fill(ctx, color, slab(x, y, w, h - 0.003, 0.006));
      if (h > pixel * 7) {
        ctx.lineCap = 'round';
        stroke(ctx, deep(color, 0.14), outline, (p) => {
          for (const k of [0.32, 0.66]) {
            p.moveTo(x + w * 0.06, y + h * k);
            p.bezierCurveTo(x + w * 0.3, y + h * (k - 0.12), x + w * 0.6, y + h * (k + 0.14), x + w * 0.94, y + h * k);
          }
        });
        for (const k of [0.028, 0.972]) fill(ctx, deep(color, 0.5), oval(x + w * k, y + h * 0.45, Math.min(0.005, h * 0.16)));
      }
    };

    const FRONT = 0.098;
    /** Crate seen from above and a little from the front. `w` and `h` are the opening. */
    const crate = (w: number, h: number, lining: string, content: () => void, label: (() => void) | null, over?: () => void) => {
      const rail = 0.026;
      const [x, y] = [-w / 2 - rail, -h / 2 - rail];
      ctx.save();
      ctx.translate(0.022, 0.034);
      fill(ctx, withAlpha(shadow, night ? 0.5 : 0.26), slab(x, y, w + rail * 2, h + rail * 2 + FRONT, 0.02));
      ctx.restore();
      fill(ctx, deep(colors.woodDark, 0.5), slab(x + 0.004, y + 0.004, w + rail * 2 - 0.008, h + rail * 2 + FRONT - 0.01, 0.01));
      fill(ctx, deep(lining, 0.42), slab(-w / 2, -h / 2, w, h, 0.012));
      fill(ctx, deep(lining, 0.1), slab(-w / 2 + 0.006, -h / 2 + 0.014, w - 0.012, h - 0.012, 0.012));
      content();
      // Rails around the opening, then the slats of the front
      board(x, y, w + rail * 2, rail, colors.wood);
      fill(ctx, deep(colors.wood, 0.12), slab(x, y + rail * 0.7, rail, h + rail * 0.8, 0.006));
      fill(ctx, deep(colors.wood, 0.2), slab(w / 2, y + rail * 0.7, rail, h + rail * 0.8, 0.006));
      const front = h / 2;
      board(x, front, w + rail * 2, FRONT * 0.46, colors.wood);
      board(x, front + FRONT * 0.54, w + rail * 2, FRONT * 0.44, lerpColor(colors.wood, colors.woodDark, 0.18));
      for (const px2 of [x + 0.004, w / 2 - 0.006]) fill(ctx, lerpColor(colors.wood, colors.woodDark, 0.5), slab(px2, front + 0.004, rail, FRONT + 0.006, 0.005));
      if (label) at(ctx, 0, front + FRONT * 0.5, 0, 1, label);
      over?.();
    };

    const goods = (kind: Kind, w: number, h: number, own: Rand) => {
      const { cols, rows } = kind;
      const [cw, ch] = [w / cols, h / rows];
      const spots = rolls(own, 90);
      const odd = Math.floor(spots[88] * cols * rows);
      const tall = kind.rows === 1;
      const r = kind.size;
      const paper = pick(colors.papers, spots[89]);
      const piece = (i: number, x: number, y: number, turn: number, grow: number) => {
        at(ctx, x, y, 0, r * grow, () => {
          const g = new Grocer(ctx, colors, pixel / r / grow);
          if (kind.wrapped) g.tissue(contrastingColor(kind.tone(colors), [paper, white, dark], 1.4), spots[(i + 40) % 90]);
          ctx.rotate(turn);
          kind.draw(g, spots[(i * 7 + 3) % 88], own);
        });
      };
      const at2 = (i: number): Dot => {
        const [col, row] = [i % cols, Math.floor(i / cols)];
        const shift = rows > 2 ? (row % 2 ? 0.2 : -0.2) : 0;
        return [(col - (cols - 1) / 2 + shift) * cw * (rows > 2 ? 0.96 : 1), (row - (rows - 1) / 2) * ch + (tall ? 0.006 : 0.008)];
      };
      within(ctx, (p) => p.rect(-w / 2 - 0.01, -h / 2 - (tall ? 0.01 : 0.03), w + 0.02, h + 0.04), () => {
        for (let i = 0; i < cols * rows; i++) {
          if (i === odd) continue;
          const [x, y] = at2(i);
          piece(i, x, y, (kind.turned && i % 2 ? Math.PI : 0) + (spots[i] - 0.5) * (tall ? 0.12 : 0.3), 1);
        }
        // One piece never keeps to its row.
        const [x, y] = at2(odd);
        if (tall) piece(odd, x, y + ch * 0.08, 0.3, 1);
        else piece(odd, x + (spots[86] - 0.5) * cw * 0.7, y - ch * 0.2, 0.7 + spots[87] * 1.2, 1.06);
      });
    };

    const labelled = (kind: Kind, own: Rand) => () => {
      const [shape, tint] = rolls(own, 2);
      const paper = contrastingColor(colors.wood, [pick([white, red, blue, green, violet], tint), white, dark], 1.4);
      const ink = contrastingColor(paper, [white, gold, dark], 1.6);
      const [lw, lh] = [0.066, FRONT * 0.42];
      const outer = shape < 0.4 ? oval(0, 0, lw, lh) : shape < 0.7 ? slab(-lw, -lh * 0.94, lw * 2, lh * 1.88, 0.012) : poly([[-lw * 1.1, 0], [-lw * 0.6, -lh], [lw * 0.6, -lh], [lw * 1.1, 0], [lw * 0.6, lh], [-lw * 0.6, lh]]);
      fill(ctx, paper, outer);
      ctx.save();
      ctx.scale(0.84, 0.8);
      stroke(ctx, ink, Math.max(0.0035, pixel * 0.6), outer);
      ctx.restore();
      const s = 0.024;
      if (s > pixel * 3) at(ctx, 0, kind.rows === 1 ? 0.006 : 0.002, 0, kind.rows === 1 ? s * 0.68 : s, () => {
        fill(ctx, white, oval(0, 0, 1.22));
        kind.draw(new Grocer(ctx, colors, pixel / s), 0.7, own);
      });
    };

    /** Cat rolled up in an empty crate, or one that looks over the rim */
    const cat = (own: Rand, w: number, h: number) => {
      const [coat, pose, mark] = rolls(own, 3);
      const fur = single ? pick([tone(0.12), tone(0.6)], coat) : pick([colors.orange, white, lerpColor(dark, light, night ? 0.4 : 0.16), lerpColor(brown, light, 0.45)], coat);
      const stripe = contrastingColor(fur, [deep(fur, 0.34), pale(fur, 0.4)], 1.25);
      const pale2 = pale(fur, 0.62);
      const line = contrastingColor(fur, [dark, light], 2.4);
      const face = (awake: boolean) => {
        // Rim in the shade, so that the head stands off from the body
        fill(ctx, deep(fur, 0.24), (p) => {
          oval(0.02, 0.03, 0.99, 0.85)(p);
          for (const dir of [-1, 1]) closed([dir * 0.12, -0.7], [dir * 0.66, -1.28, dir * 0.86, -1.22, dir * 0.9, -1.06], [dir * 0.98, -0.7, dir * 0.96, -0.4, dir * 0.9, -0.2])(p);
        });
        for (const dir of [-1, 1]) {
          fill(ctx, fur, closed([dir * 0.2, -0.62], [dir * 0.66, -1.16, dir * 0.8, -1.1, dir * 0.82, -1.0], [dir * 0.9, -0.7, dir * 0.88, -0.4, dir * 0.84, -0.2]));
          fill(ctx, colors.pink, closed([dir * 0.42, -0.66], [dir * 0.7, -0.98], [dir * 0.76, -0.5]));
        }
        fill(ctx, fur, oval(0, 0, 0.92, 0.78));
        fill(ctx, stripe, (p) => {
          for (const x of [-0.24, 0, 0.24]) {
            p.moveTo(x - 0.07, -0.74);
            p.quadraticCurveTo(x, -0.2 - Math.abs(x), x + 0.07, -0.74);
          }
          for (const dir of [-1, 1]) for (const y of [-0.02, 0.2]) {
            p.moveTo(dir * 0.92, y - 0.05);
            p.quadraticCurveTo(dir * 0.6, y, dir * 0.9, y + 0.09);
          }
        });
        fill(ctx, pale2, (p) => {
          p.moveTo(0.3, 0.32);
          p.ellipse(0, 0.32, 0.36, 0.28, 0, 0, TAU);
        });
        ctx.lineCap = 'round';
        if (awake) for (const dir of [-1, 1]) {
          fill(ctx, contrastingColor(fur, [gold, colors.leaf, white], 1.3), oval(dir * 0.38, -0.02, 0.18, 0.2));
          fill(ctx, dark, oval(dir * 0.36, -0.02, 0.07, 0.17));
          fill(ctx, white, oval(dir * 0.36 - 0.05, -0.1, 0.045));
        }
        else stroke(ctx, line, 0.07, (p) => {
          for (const dir of [-1, 1]) {
            p.moveTo(dir * 0.54, 0.0);
            p.quadraticCurveTo(dir * 0.38, 0.16, dir * 0.22, 0.02);
          }
        });
        fill(ctx, colors.pink, closed([-0.1, 0.18], [0.1, 0.18], [0, 0.29]));
        stroke(ctx, line, 0.045, (p) => {
          p.moveTo(0, 0.28);
          p.quadraticCurveTo(-0.04, 0.42, -0.17, 0.38);
          p.moveTo(0, 0.28);
          p.quadraticCurveTo(0.04, 0.42, 0.17, 0.38);
          for (const dir of [-1, 1]) for (const y of [0.22, 0.34]) {
            p.moveTo(dir * 0.42, y);
            p.lineTo(dir * 1.16, y - 0.08 + (y - 0.22) * 1.4);
          }
        });
      };
      if (pose < 0.6) {
        return {
          inside: () => at(ctx, 0, 0.01, 0, Math.min(w / 2.3, h / 1.9), () => {
            fill(ctx, withAlpha(shadow, 0.3), oval(0.05, 0.08, 1.06, 0.86));
            fill(ctx, fur, oval(0, 0, 1.04, 0.84));
            // Back and haunch
            ctx.lineCap = 'round';
            within(ctx, oval(0, 0, 1.04, 0.84), () => {
              fill(ctx, stripe, (p) => {
                for (let i = 0; i < 7; i++) {
                  const a = -2.5 + i * 0.42;
                  p.moveTo(Math.cos(a - 0.07) * 1.1, Math.sin(a - 0.07) * 0.9);
                  p.quadraticCurveTo(Math.cos(a + 0.12) * 0.72, Math.sin(a + 0.12) * 0.58, Math.cos(a + 0.16) * 0.5, Math.sin(a + 0.16) * 0.4);
                  p.quadraticCurveTo(Math.cos(a + 0.2) * 0.76, Math.sin(a + 0.2) * 0.62, Math.cos(a + 0.1) * 1.1, Math.sin(a + 0.1) * 0.9);
                }
              });
              stroke(ctx, deep(fur, 0.2), 0.05, path([0.92, 0.1], [0.5, -0.16, 0.24, 0.1, 0.36, 0.46]));
            });
            // Tail around the front, then the head on it
            stroke(ctx, deep(fur, 0.22), 0.3, path([0.86, 0.2], [0.7, 0.76, 0.1, 0.86, -0.3, 0.68]));
            stroke(ctx, fur, 0.25, path([0.86, 0.18], [0.7, 0.73, 0.1, 0.83, -0.3, 0.65]));
            stroke(ctx, mark < 0.5 ? white : stripe, 0.25, path([-0.1, 0.735], [-0.2, 0.71, -0.26, 0.69, -0.3, 0.65]));
            at(ctx, -0.42, 0.22, -0.16, 0.5, () => {
              fill(ctx, withAlpha(shadow, 0.24), oval(0.06, 0.1, 0.92, 0.78));
              face(false);
            });
          }),
          outside: undefined,
        };
      }
      return {
        inside: () => {
          const s = Math.min(w / 3.2, h / 2.2);
          fill(ctx, fur, oval(0.0, h * 0.3, w * 0.26, h * 0.42));
          at(ctx, 0, h * 0.02, (mark - 0.5) * 0.3, s, () => face(true));
        },
        outside: () => {
          for (const dir of [-1, 1]) {
            const [px2, py] = [dir * w * 0.2, h / 2 + 0.006];
            fill(ctx, deep(fur, 0.24), oval(px2 + 0.003, py + 0.006, 0.034, 0.028));
            fill(ctx, mark < 0.5 ? white : fur, oval(px2, py, 0.034, 0.026));
            ctx.lineCap = 'round';
            stroke(ctx, line, Math.max(0.0035, pixel * 0.6), (p) => {
              for (const d of [-0.011, 0.011]) {
                p.moveTo(px2 + d, py + 0.022);
                p.lineTo(px2 + d, py + 0.008);
              }
            });
          }
        },
      };
    };

    /** Paper bag with fruit looking out */
    const bag = (kind: Kind, own: Rand, w: number, h: number) => {
      const [stamp, tint] = rolls(own, 2);
      const spots = rolls(own, 12);
      const paper = tint < 0.55 ? colors.kraft : contrastingColor(bg, [pick(papers, tint), colors.kraft], 1.15);
      const top = -h / 2;
      const side = w * 0.22;
      const mouth = (y: number, amp: number): Trace => (p) => {
        const n = 12;
        for (let i = 0; i <= n; i++) p.lineTo(-w / 2 + (i / n) * w, y + (i % 2 ? amp : -amp));
      };
      ctx.save();
      ctx.translate(0.02, 0.03);
      fill(ctx, withAlpha(shadow, night ? 0.5 : 0.24), slab(-w / 2, top, w, h, 0.01));
      ctx.restore();
      fill(ctx, deep(paper, 0.42), (p) => {
        mouth(top - 0.02, 0.008)(p);
        p.lineTo(w / 2, top + 0.06);
        p.lineTo(-w / 2, top + 0.06);
        p.closePath();
      });
      const r = w * (kind.rows === 1 ? 0.19 : 0.23);
      for (const [i, x, y] of [[0, -0.26, -0.2], [1, 0.27, -0.24], [2, 0.0, -0.5], [3, 0.02, 0.05]] as const) at(ctx, x * w, top + y * w * 0.6 + (kind.rows === 1 ? -0.02 : 0), (spots[i] - 0.5) * 1.1, r, () => kind.draw(new Grocer(ctx, colors, pixel / r), spots[i + 4], own));
      const body: Trace = (p) => {
        mouth(top + 0.03, 0.009)(p);
        p.lineTo(w / 2 - 0.004, h / 2);
        p.lineTo(-w / 2 + 0.004, h / 2);
        p.closePath();
      };
      fill(ctx, paper, body);
      within(ctx, body, () => {
        fill(ctx, deep(paper, 0.16), poly([[w / 2 - side, top], [w / 2, top], [w / 2, h / 2], [w / 2 - side, h / 2]]));
        fill(ctx, deep(paper, 0.28), poly([[w / 2 - side * 0.5, top], [w / 2, top], [w / 2, h / 2], [w / 2 - side * 0.9, h / 2]]));
        ctx.lineCap = 'round';
        stroke(ctx, deep(paper, 0.16), outline, (p) => {
          p.moveTo(-w * 0.44, top + 0.09);
          p.lineTo(-w * 0.2, top + 0.13);
          p.moveTo(-w * 0.4, h / 2 - 0.05);
          p.lineTo(-w * 0.05, h / 2 - 0.03);
        });
        fill(ctx, pale(paper, 0.4), poly([[-w / 2, top], [-w / 2 + 0.01, top], [-w / 2 + 0.012, h / 2], [-w / 2, h / 2]]));
      });
      const ink = contrastingColor(paper, [pick([red, blue, green, violet], stamp), dark], 1.5);
      stroke(ctx, ink, Math.max(0.005, pixel * 0.7), oval(-side / 2, h * 0.12, w * 0.22));
      at(ctx, -side / 2, h * 0.12 + (kind.rows === 1 ? 0.006 : 0), 0, w * (kind.rows === 1 ? 0.085 : 0.13), () => kind.draw(new Grocer(ctx, colors, pixel / w / 0.13), 0.7, own));
    };

    // ── Crates laid like bricks
    const [stepX, stepY] = [0.66, 0.585];
    const things: { x: number; y: number; w: number; h: number; draw: () => void }[] = [];
    const span = [Math.ceil(reachX / stepX) + 2, Math.ceil(reachY / stepY) + 2];
    for (let row = -span[1]; row <= span[1]; row++) {
      for (let col = -span[0]; col <= span[0]; col++) {
        const x = (col + (row & 1) * 0.5 + slideX) * stepX;
        const y = (row + slideY) * stepY;
        if (!inPicture(x, y, 0.52)) continue;
        const own = place(2, col, row);
        const [jx, jy, turn, second] = rolls(own, 4);
        // Neighbours in every direction differ
        const which = (offset: number) => KINDS[(((col * 5 + row * 3 + offset + Math.floor(deal * 60)) % kinds) + kinds) % kinds];
        const turnOf = (((col * 2 + row * 3 + Math.floor(deal * 7)) % 7) + 7) % 7;
        const lean = (turn - 0.5) * 0.09;
        const [px2, py] = [x + (jx - 0.5) * 0.03, y + (jy - 0.5) * 0.03];
        const add = (dx: number, dy: number, w: number, h: number, draw: (own: Rand) => void, slant = lean, reachDown = 0.05) => {
          const inner = forkRand(own);
          const [cx, cy] = [px2 + dx * crateSize, py + dy * crateSize];
          things.push({ x: cx, y: cy + reachDown * crateSize, w: w * crateSize, h: h * crateSize, draw: () => at(ctx, cx, cy, slant, crateSize, () => draw(inner)) });
        };
        const lining = (kind: Kind, roll: number) => contrastingColor(kind.tone(colors), [pick(colors.papers, roll), white, dark], 1.7);
        if (turnOf === 1) {
          // Two bags, one of them small
          add(-0.13, 0.02, 0.28, 0.42, (r) => bag(which(0), r, 0.25, 0.32), -0.05 + lean, -0.02);
          add(0.17, 0.05, 0.24, 0.32, (r) => bag(which(2), r, 0.21, 0.24), 0.09 + lean, -0.02);
        } else if (turnOf === 4) {
          // Two punnets side by side
          for (const side of [-1, 1]) {
            const kind = which(side + 1);
            add(side * 0.152, -0.02, 0.3, 0.5, (r) => crate(0.225, 0.33, lining(kind, second), () => goods({ ...kind, cols: Math.max(2, Math.round(kind.cols * 0.44)) }, 0.225, 0.33, r), labelled(kind, r)), lean * side);
          }
        } else if (turnOf === 6 && second < 0.75) {
          add(0, -0.02, 0.6, 0.5, (r) => {
            const pet = cat(r, 0.5, 0.33);
            crate(0.5, 0.33, contrastingColor(bg, [pick(colors.papers, second), white, brown], 1.1), pet.inside, null, pet.outside);
          });
        } else {
          const kind = which(0);
          add(0, -0.02, 0.6, 0.5, (r) => crate(0.52, 0.34, lining(kind, second), () => goods(kind, 0.52, 0.34, r), labelled(kind, r)));
        }
      }
    }

    // ── Loose fruit and leaves on the cloth between them
    const field = { width: width * cos + height * sin, height: height * cos + width * sin };
    const loose = tossLayout(rand, {
      ...field,
      granularity: Math.min(field.width, field.height) / unit,
      gap: 0.01,
      tiers: [
        { radius: 0.05, jitter: 0.12 },
        { radius: 0.024, jitter: 0.2, fill: 0.7 },
      ],
      accept: (ix, iy, ir) => {
        const [x, y, r] = [(ix - field.width / 2) / unit, (iy - field.height / 2) / unit, ir / unit];
        if (!inPicture(x, y, r * 1.5)) return false;
        return !things.some((thing) => Math.abs(x - thing.x) < thing.w / 2 + r * 0.8 && Math.abs(y - thing.y) < thing.h / 2 + r * 0.8);
      },
    });
    for (const item of loose) {
      const [x, y, r] = [(item.x - field.width / 2) / unit, (item.y - field.height / 2) / unit, item.r / unit];
      if (r < pixel * 2) continue;
      const [what, roll] = rolls(item.rand, 2);
      at(ctx, x, y, item.rotation, r, () => {
        const g = new Grocer(ctx, colors, pixel / r);
        if (item.tier === 0) {
          const kind = KINDS[Math.floor(what * kinds)];
          if (kind.rows === 1) ctx.scale(0.8, 0.8);
          kind.draw(g, roll, item.rand);
        } else if (what < 0.7) g.leaf(-0.7, 0, 1.3, 0);
        else {
          fill(ctx, withAlpha(shadow, 0.24), oval(0.1, 0.16, 0.6));
          fill(ctx, colors.plum, oval(0, 0, 0.6));
          g.gleam(-0.2, -0.22, 0.14);
        }
      });
    }
    things.forEach((thing) => thing.draw());
    ctx.restore();
  },
};
