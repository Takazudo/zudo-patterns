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
  { type: 'slider', key: 'waffleSize', label: 'Waffle Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'syrup', label: 'Syrup (spoonful to flood)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'toppings', label: 'Butter, Berries and Cream', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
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
  batter: string;
  toast: string;
  crumb: string;
  syrup: string;
  amber: string;
  butter: string;
  red: string;
  pink: string;
  blue: string;
  green: string;
  brown: string;
  plates: string[];
  cloth: string;
  /** Darker where it was baked longer */
  bake: (color: string, share: number) => string;
}

// ── Waffles, inside a circle of radius 1 ────────────────────────────────────

interface Iron {
  outline: Trace;
  /** Where the pockets end and the crisp edge starts */
  field: Trace;
  /** Distance between two pockets */
  pitch: number;
  /** Grids: centre and turn. A flower of hearts has one for each heart. */
  grids: readonly { x: number; y: number; turn: number; half: number; even: boolean; clip?: Trace }[];
  seams?: Trace;
}

const ringPath = (radius: (angle: number) => number, count = 120): Trace => (c) => {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU - TAU / 4;
    const r = radius(a);
    if (i) c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    else c.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  c.closePath();
};

/** Five hearts around the middle: two round shoulders each, and a deep gap between neighbours. */
const heartFlower = (scale: number) => (angle: number) => {
  const step = TAU / 5;
  const local = ((((angle + TAU / 4 + step / 2) % step) + step) % step) / (step / 2) - 1;
  const t = Math.min(1, Math.abs(local));
  const shoulder = Math.sqrt(Math.max(0, 1 - t ** 3.4));
  return (0.36 + 0.62 * shoulder - 0.14 * Math.exp(-((t / 0.2) ** 2))) * scale;
};
const singleHeart = (s: number): Trace => (c) => {
  c.moveTo(0, 0.88 * s);
  c.bezierCurveTo(-0.52 * s, 0.5 * s, -0.98 * s, 0.14 * s, -0.94 * s, -0.36 * s);
  c.bezierCurveTo(-0.88 * s, -0.84 * s, -0.24 * s, -0.88 * s, 0, -0.44 * s);
  c.bezierCurveTo(0.24 * s, -0.88 * s, 0.88 * s, -0.84 * s, 0.94 * s, -0.36 * s);
  c.bezierCurveTo(0.98 * s, 0.14 * s, 0.52 * s, 0.5 * s, 0, 0.88 * s);
  c.closePath();
};

const IRONS: readonly Iron[] = [
  { outline: slab(-0.8, -0.8, 1.6, 1.6, 0.13), field: slab(-0.75, -0.75, 1.5, 1.5, 0.07), pitch: 0.365, grids: [{ x: 0, y: 0, turn: 0, half: 2, even: true }] },
  { outline: ringPath(() => 0.97), field: ringPath(() => 0.88), pitch: 0.3, grids: [{ x: 0, y: 0, turn: 0, half: 3, even: false }] },
  {
    outline: ringPath(heartFlower(1.02)),
    field: ringPath(heartFlower(0.92)),
    pitch: 0.185,
    grids: Array.from({ length: 5 }, (_, i) => {
      const a = (i / 5) * TAU - TAU / 4;
      return { x: Math.cos(a) * 0.55, y: Math.sin(a) * 0.55, turn: a + TAU / 8, half: 3, even: false, clip: (c: Ctx) => {
        c.moveTo(Math.cos(a) * 0.1, Math.sin(a) * 0.1);
        c.lineTo(Math.cos(a - TAU / 10.6) * 1.3, Math.sin(a - TAU / 10.6) * 1.3);
        c.lineTo(Math.cos(a) * 1.7, Math.sin(a) * 1.7);
        c.lineTo(Math.cos(a + TAU / 10.6) * 1.3, Math.sin(a + TAU / 10.6) * 1.3);
        c.closePath();
      } };
    }),
    seams: (c) => {
      for (let i = 0; i < 5; i++) {
        const a = ((i + 0.5) / 5) * TAU - TAU / 4;
        c.moveTo(0, 0);
        c.lineTo(Math.cos(a) * 0.42, Math.sin(a) * 0.42);
      }
    },
  },
  { outline: slab(-0.93, -0.62, 1.86, 1.24, 0.11), field: slab(-0.89, -0.58, 1.78, 1.16, 0.06), pitch: 0.286, grids: [{ x: 0, y: 0, turn: 0, half: 3, even: true }] },
  { outline: singleHeart(1.02), field: singleHeart(0.92), pitch: 0.29, grids: [{ x: 0, y: -0.06, turn: TAU / 8, half: 4, even: false }] },
];

interface Order {
  iron: number;
  /** Where the syrup lands and how it runs off */
  pour: Dot;
  runs: { angle: number; far: number; wide: number; bend: number }[];
  amount: number;
  /** Which way the lobes of the pool lie */
  sway: number;
  bite: number;
  brown: number;
  rand: Rand;
}

/** Edge of the pool: round lobes, never a star */
const lobes = ({ amount, sway }: Order) => (angle: number) =>
  (0.27 + amount * 0.36) * (1 + 0.075 * Math.sin(angle * 3 + sway) + 0.055 * Math.sin(angle * 5 + sway * 2.3) + 0.03 * Math.sin(angle * 8 + sway * 4));

/** The pool and the runs that leave it, all one shape. */
function pool(order: Order, grow = 0): Trace {
  const { pour: [x, y], runs } = order;
  const edge = lobes(order);
  return (c) => {
    for (let i = 0; i <= 90; i++) {
      const a = (i / 90) * TAU;
      const r = edge(a) + grow;
      if (i) c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
      else c.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    c.closePath();
    for (const run of runs) {
      const { r, w, out, spot } = course(order, run, grow);
      const mid = mix(r, out, 0.5);
      c.moveTo(...spot(r * 0.8, -w * 3.2));
      c.bezierCurveTo(...spot(r * 0.98, -w * 1.7), ...spot(mix(r, out, 0.2), -w * 0.9), ...spot(mid, -w * 0.78));
      c.bezierCurveTo(...spot(mix(r, out, 0.8), -w * 0.7), ...spot(out - w * 0.4, -w * 1.5), ...spot(out + w * 0.9, -w * 1.5));
      c.bezierCurveTo(...spot(out + w * 2.8, -w * 1.5), ...spot(out + w * 2.8, w * 1.6), ...spot(out + w * 0.9, w * 1.6));
      c.bezierCurveTo(...spot(out - w * 0.4, w * 1.6), ...spot(mix(r, out, 0.8), w * 0.7), ...spot(mid, w * 0.78));
      c.bezierCurveTo(...spot(mix(r, out, 0.2), w * 0.9), ...spot(r * 0.98, w * 1.7), ...spot(r * 0.8, w * 3.2));
      c.closePath();
    }
  };
}

/** One run: it leaves the pool, bends a little and ends in a bead. */
function course(order: Order, { angle, far, wide, bend }: Order['runs'][number], grow = 0) {
  const [x, y] = order.pour;
  const r = lobes(order)(angle);
  const spot = (along: number, across: number): Dot => {
    const a = angle + bend * Math.max(0, along - r * 0.8) ** 1.4;
    return [x + Math.cos(a) * along - Math.sin(a) * across, y + Math.sin(a) * along + Math.cos(a) * across];
  };
  return { r, w: wide + grow, out: Math.max(far, r + wide * 2), spot };
}

class Kitchen {
  constructor(
    readonly ctx: Ctx,
    readonly c: Colors,
    readonly px: number,
  ) {}

  wide(width: number, pixels = 0.8) {
    return Math.max(width, this.px * pixels);
  }

  /** Pockets of one grid, each with four sloped walls and a floor; the light comes from the upper left. */
  pockets(cells: readonly { x: number; y: number }[], s: number, turn: number, base: string, wet: boolean) {
    const { ctx, c, px } = this;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const corners = (r: number): Dot[] => [[-r, -r], [r, -r], [r, r], [-r, r]].map(([dx, dy]) => [dx * cos - dy * sin, dx * sin + dy * cos]);
    const [out, floor] = [corners(s), corners(s * 0.62)];
    // One path for all pockets: a fill per pocket is what makes a full table slow.
    const everywhere = (tone: string, dots: readonly Dot[]) =>
      fill(ctx, tone, (p) => {
        for (const { x, y } of cells) {
          dots.forEach(([dx, dy], i) => (i ? p.lineTo(x + dx, y + dy) : p.moveTo(x + dx, y + dy)));
          p.closePath();
        }
      });
    if (s < px * 2.2) {
      everywhere(c.bake(base, 0.4), out);
      return;
    }
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      // Outward direction of this wall; a wall is lit when it faces the light across the pocket
      const lit = (((out[i][0] + out[j][0]) / 2) * 0.55 + ((out[i][1] + out[j][1]) / 2) * 0.83) / s;
      const tone = lit > 0 ? lerpColor(c.bake(base, 0.12), c.pale(base, wet ? 0.1 : 0.42), Math.min(1, lit)) : c.bake(base, 0.16 - lit * 0.5);
      everywhere(tone, [out[i], out[j], floor[j], floor[i]]);
    }
    everywhere(c.bake(base, 0.36), floor);
  }

  /** Level syrup in one pocket, with the kitchen window in it */
  filled(x: number, y: number, s: number, turn: number, full: number) {
    const { ctx, c, px } = this;
    const r = s * (0.72 + full * 0.22);
    at(ctx, x, y, turn, 1, () => {
      fill(ctx, c.deep(c.syrup, 0.3), slab(-r, -r, r * 2, r * 2, r * 0.3));
      fill(ctx, c.syrup, slab(-r * 0.86, -r * 0.8, r * 1.78, r * 1.72, r * 0.3));
    });
    if (s < px * 3) return;
    fill(ctx, c.amber, oval(x + s * 0.2, y + s * 0.3, s * 0.42, s * 0.3, 0.3));
    fill(ctx, c.pale(c.amber, 0.72), oval(x - s * 0.32, y - s * 0.34, s * 0.22, s * 0.11, -0.7));
  }

  waffle(order: Order) {
    const { ctx, c, px } = this;
    const iron = IRONS[order.iron];
    const base = lerpColor(c.batter, c.toast, 0.12 + order.brown * 0.32);
    const crust = lerpColor(base, c.toast, 0.6);
    const s = iron.pitch * 0.4;
    const cells: { x: number; y: number; turn: number; grid: number }[] = [];
    iron.grids.forEach((grid, index) => {
      const shift = grid.even ? 0.5 : 0;
      for (let row = -grid.half; row < grid.half + (grid.even ? 0 : 1); row++) {
        for (let col = -grid.half - 1; col < grid.half + 2; col++) {
          const [gx, gy] = [(col + shift) * iron.pitch, (row + shift) * iron.pitch];
          const [x, y] = [grid.x + gx * Math.cos(grid.turn) - gy * Math.sin(grid.turn), grid.y + gx * Math.sin(grid.turn) + gy * Math.cos(grid.turn)];
          if (Math.hypot(x, y) < 1.35) cells.push({ x, y, turn: grid.turn, grid: index });
        }
      }
    });
    const grids = (tone: string, wet: boolean) => {
      iron.grids.forEach((grid, index) => {
        const lay = () => this.pockets(cells.filter((cell) => cell.grid === index), s, grid.turn, tone, wet);
        if (grid.clip) within(ctx, grid.clip, lay);
        else lay();
      });
    };
    ctx.save();
    ctx.translate(0.045, 0.07);
    fill(ctx, withAlpha(c.shadow, 0.3), iron.outline);
    ctx.restore();
    ctx.save();
    ctx.translate(0.012, 0.035);
    fill(ctx, c.bake(crust, 0.6), iron.outline);
    ctx.restore();
    fill(ctx, crust, iron.outline);
    within(ctx, iron.outline, () => {
      ctx.save();
      ctx.scale(0.955, 0.955);
      fill(ctx, base, iron.outline);
      ctx.restore();
      // Baked darker towards one side
      const tan = ctx.createRadialGradient(-0.2, -0.25, 0.25, 0, 0, 1.15);
      tan.addColorStop(0, withAlpha(c.pale(base, 0.4), 0.55));
      tan.addColorStop(0.55, withAlpha(base, 0));
      tan.addColorStop(1, withAlpha(c.toast, 0.6));
      ctx.fillStyle = tan;
      ctx.fillRect(-1.2, -1.2, 2.4, 2.4);
    });
    within(ctx, iron.field, () => grids(base, false));
    if (iron.seams) {
      ctx.lineCap = 'round';
      stroke(ctx, c.bake(base, 0.4), this.wide(0.03), iron.seams);
    }
    stroke(ctx, withAlpha(c.pale(base, 0.75), 0.7), this.wide(0.014, 0.6), (p) => {
      ctx.save();
      ctx.translate(-0.006, -0.01);
      iron.field(p);
      ctx.restore();
    });

    // ── Syrup: some pockets level full, the big pool with its arms
    const [x, y] = order.pour;
    const spill = 0.27 + order.amount * 0.36;
    const seeds = rolls(order.rand, cells.length);
    within(ctx, iron.field, () => {
      cells.forEach((cell, i) => {
        const near = Math.hypot(cell.x - x, cell.y - y) - spill;
        if (near < 0.75 && seeds[i] < (0.06 + order.amount) * (1 - near * 1.1)) this.filled(cell.x, cell.y, s, cell.turn, seeds[i] * 3 % 1);
      });
    });
    ctx.save();
    ctx.translate(0.02, 0.035);
    fill(ctx, withAlpha(c.deep(c.syrup, 0.5), 0.3), pool(order));
    ctx.restore();
    // See-through: the grid below still shows, deepest where the pockets are
    fill(ctx, withAlpha(c.syrup, 0.78), pool(order));
    within(ctx, pool(order), () => {
      within(ctx, iron.field, () => {
        iron.grids.forEach((grid, index) => {
          const lay = () => {
            const under = cells.map((cell, i) => ({ ...cell, glint: seeds[i] < 0.6 })).filter((cell) => cell.grid === index && Math.hypot(cell.x - x, cell.y - y) < spill * 1.2 + 0.2);
            const everywhere = (tone: string, spots: readonly { x: number; y: number }[], trace: (x: number, y: number) => Trace) =>
              fill(ctx, tone, (p) => spots.forEach((spot) => trace(spot.x, spot.y)(p)));
            const [cos, sin] = [Math.cos(grid.turn) * s, Math.sin(grid.turn) * s];
            everywhere(withAlpha(c.deep(c.syrup, 0.4), 0.55), under, (cx, cy) => (p) => {
              // Rounded square: straight sides, one curve over each corner
              for (let i = 0; i < 4; i++) {
                const [a, b] = [[cos, sin], [-sin, cos], [-cos, -sin], [sin, -cos]][i];
                const q = (u: number, v: number): Dot => [cx + a * u - b * v, cy + b * u + a * v];
                if (i === 0) p.moveTo(...q(1, -0.66));
                p.lineTo(...q(1, 0.66));
                p.quadraticCurveTo(...q(1, 1), ...q(0.66, 1));
              }
              p.closePath();
            });
            if (s < px * 3) return;
            everywhere(withAlpha(c.amber, 0.5), under, (cx, cy) => oval(cx + s * 0.24, cy + s * 0.3, s * 0.56, s * 0.46, 0.4));
            everywhere(c.pale(c.amber, 0.68), under.filter((cell) => cell.glint), (cx, cy) => oval(cx - s * 0.4, cy - s * 0.42, s * 0.24, s * 0.11, -0.7));
          };
          if (grid.clip) within(ctx, grid.clip, lay);
          else lay();
        });
      });
    });
    stroke(ctx, withAlpha(c.deep(c.syrup, 0.3), 0.9), this.wide(0.012, 0.6), (p) => {
      for (let i = 0; i <= 90; i++) p.lineTo(x + Math.cos((i / 90) * TAU) * lobes(order)((i / 90) * TAU), y + Math.sin((i / 90) * TAU) * lobes(order)((i / 90) * TAU));
    });
    // Gleam along the edge that faces the light, and one on each bead
    ctx.lineCap = 'round';
    const edge = lobes(order);
    const along = (from: number, to: number, inset: number): Trace => (p) => {
      for (let i = 0; i <= 20; i++) {
        const a = mix(from, to, i / 20);
        p.lineTo(x + Math.cos(a) * (edge(a) - inset), y + Math.sin(a) * (edge(a) - inset));
      }
    };
    const start = 3.3 + order.sway * 0.05;
    stroke(ctx, c.pale(c.amber, 0.7), this.wide(0.034), along(start, start + 0.95, 0.06));
    stroke(ctx, c.pale(c.amber, 0.7), this.wide(0.034), along(start + 1.14, start + 1.26, 0.06));
    stroke(ctx, c.amber, this.wide(0.03), along(start + 3.0, start + 4.1, 0.05));
    for (const run of order.runs) {
      const { w, out, spot } = course(order, run);
      const [bx, by] = spot(out + w * 0.9, 0);
      fill(ctx, c.amber, oval(bx + w * 0.4, by + w * 0.46, w * 0.8, w * 0.6, 0.4));
      fill(ctx, c.white, oval(bx - w * 0.5, by - w * 0.56, w * 0.42, w * 0.22, -0.7));
    }
  }

  /** Teeth marks at a corner, with the pale crumb showing along the bite */
  bitten(order: Order, draw: () => void) {
    const angle = order.bite;
    const far = order.iron === 3 ? 0.92 : order.iron === 0 ? 1.0 : 0.95;
    const nips = (r: number): readonly (readonly [number, number, number])[] => [-1, 0, 1].map((k) => [Math.cos(angle) * far - Math.sin(angle) * k * 0.21 - Math.cos(angle) * (k ? 0 : 0.06), Math.sin(angle) * far + Math.cos(angle) * k * 0.21 - Math.sin(angle) * (k ? 0 : 0.06), r] as const);
    const cut = (r: number, inside: () => void) => {
      this.ctx.save();
      for (const [x, y, size] of nips(r)) {
        this.ctx.beginPath();
        this.ctx.rect(-4, -4, 8, 8);
        this.ctx.arc(x, y, size, 0, TAU);
        this.ctx.clip('evenodd');
      }
      inside();
      this.ctx.restore();
    };
    cut(0.17, () => {
      fill(this.ctx, this.c.deep(this.c.crumb, 0.24), IRONS[order.iron].outline);
      this.ctx.save();
      this.ctx.translate(-0.012, -0.018);
      fill(this.ctx, this.c.crumb, IRONS[order.iron].outline);
      this.ctx.restore();
    });
    cut(0.215, draw);
  }

  // ── On top ────────────────────────────────────────────────────────────────

  butter(x: number, y: number, r: number, turn: number) {
    const { ctx, c } = this;
    at(ctx, x, y, turn, r, () => {
      fill(ctx, withAlpha(c.pale(c.butter, 0.25), 0.85), closed([-1.3, 0.2], [-1.5, -0.8, -0.7, -1.3, 0.1, -1.2], [0.9, -1.3, 1.5, -0.6, 1.3, 0.1], [1.7, 0.9, 0.7, 1.5, 0.1, 1.25], [-0.7, 1.6, -1.4, 1.0, -1.3, 0.2]));
      fill(ctx, withAlpha(c.shadow, 0.24), slab(-0.7, -0.62, 1.6, 1.6, 0.2));
      fill(ctx, c.deep(c.butter, 0.2), slab(-0.8, -0.7, 1.6, 1.56, 0.2));
      fill(ctx, c.pale(c.butter, 0.5), slab(-0.8, -0.8, 1.6, 1.42, 0.2));
      fill(ctx, c.white, slab(-0.6, -0.62, 0.8, 0.22, 0.11));
    });
  }

  strawberry(x: number, y: number, r: number, turn: number, half: boolean) {
    const { ctx, c, px } = this;
    const shape: Trace = closed([0, 1], [-0.5, 0.78, -1.0, 0.0, -0.78, -0.5], [-0.6, -0.9, 0.6, -0.9, 0.78, -0.5], [1.0, 0.0, 0.5, 0.78, 0, 1]);
    at(ctx, x, y, turn, r, () => {
      ctx.save();
      ctx.translate(0.12, 0.16);
      fill(ctx, withAlpha(c.shadow, 0.28), shape);
      ctx.restore();
      fill(ctx, c.red, shape);
      if (half) {
        ctx.save();
        ctx.scale(0.8, 0.82);
        fill(ctx, c.pale(c.red, 0.42), shape);
        ctx.scale(0.72, 0.72);
        fill(ctx, c.pale(c.red, 0.74), shape);
        ctx.scale(0.42, 0.62);
        fill(ctx, c.pale(c.red, 0.3), shape);
        ctx.restore();
      } else {
        fill(ctx, c.pale(c.red, 0.16), closed([-0.62, -0.4], [-0.5, -0.7, 0.1, -0.72, 0.2, -0.6], [-0.1, -0.2, -0.2, 0.4, -0.1, 0.8], [-0.4, 0.5, -0.76, 0.0, -0.62, -0.4]));
        if (px / r < 0.12) for (const [sx, sy] of [[-0.42, -0.2], [0, -0.3], [0.42, -0.2], [-0.24, 0.14], [0.2, 0.14], [0, 0.52]]) fill(ctx, c.pale(c.butter, 0.4), oval(sx, sy, 0.055, 0.09));
      }
      ctx.fillStyle = c.green;
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TAU;
        const d = i % 2 ? 0.2 : 0.62;
        ctx.lineTo(Math.cos(a) * d, -0.68 + Math.sin(a) * d * 0.55);
      }
      ctx.fill();
    });
  }

  blueberry(x: number, y: number, r: number, turn: number) {
    const { ctx, c } = this;
    fill(ctx, withAlpha(c.shadow, 0.3), oval(x + r * 0.16, y + r * 0.24, r));
    fill(ctx, c.deep(c.blue, 0.3), oval(x, y, r));
    fill(ctx, c.pale(c.blue, 0.1), oval(x - r * 0.1, y - r * 0.12, r * 0.84));
    fill(ctx, withAlpha(c.white, 0.32), oval(x - r * 0.3, y - r * 0.34, r * 0.46, r * 0.34, -0.7));
    at(ctx, x + Math.cos(turn) * r * 0.24, y + Math.sin(turn) * r * 0.24, turn, r, () => {
      ctx.fillStyle = c.deep(c.blue, 0.62);
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TAU;
        const d = i % 2 ? 0.17 : 0.4;
        ctx.lineTo(Math.cos(a) * d, Math.sin(a) * d);
      }
      ctx.fill();
    });
  }

  raspberry(x: number, y: number, r: number, turn: number) {
    const { ctx, c } = this;
    const color = c.pink;
    at(ctx, x, y, turn, r, () => {
      fill(ctx, withAlpha(c.shadow, 0.3), oval(0.14, 0.2, 0.82, 0.94));
      fill(ctx, c.deep(color, 0.42), oval(0, 0, 0.8, 0.94));
      for (let row = 0; row < 5; row++) {
        const n = [2, 4, 4, 3, 2][row];
        for (let i = 0; i < n; i++) {
          const [bx, by] = [(i - (n - 1) / 2) * 0.42, -0.7 + row * 0.36];
          fill(ctx, color, oval(bx, by, 0.215));
          fill(ctx, c.pale(color, 0.6), oval(bx - 0.06, by - 0.07, 0.065));
        }
      }
    });
  }

  banana(x: number, y: number, r: number) {
    const { ctx, c } = this;
    const flesh = c.pale(c.butter, 0.62);
    fill(ctx, withAlpha(c.shadow, 0.26), oval(x + r * 0.12, y + r * 0.18, r));
    fill(ctx, c.butter, oval(x, y, r));
    fill(ctx, flesh, oval(x - r * 0.02, y - r * 0.04, r * 0.88));
    fill(ctx, c.pale(flesh, 0.5), oval(x, y, r * 0.44));
    for (let i = 0; i < 3; i++) for (const d of [0.2, 0.34]) fill(ctx, c.brown, oval(x + Math.cos((i / 3) * TAU + 0.5) * r * d, y + Math.sin((i / 3) * TAU + 0.5) * r * d, r * 0.045));
  }

  /** Piped cream from above: ridges that turn into the peak */
  cream(x: number, y: number, r: number, turn: number) {
    const { ctx, c } = this;
    at(ctx, x, y, turn, r, () => {
      const lobes = (d: number, twist: number): Trace => (p) => {
        for (let i = 0; i <= 72; i++) {
          const a = (i / 72) * TAU;
          const q = d * (0.9 + 0.11 * Math.abs(Math.sin(a * 4 + twist)));
          if (i) p.lineTo(Math.cos(a) * q, Math.sin(a) * q);
          else p.moveTo(Math.cos(a) * q, Math.sin(a) * q);
        }
        p.closePath();
      };
      const shade = lerpColor(c.white, c.single ? c.dark : lerpColor(c.pink, c.blue, 0.4), 0.17);
      ctx.save();
      ctx.translate(0.09, 0.14);
      fill(ctx, withAlpha(c.shadow, 0.28), lobes(1, 0));
      ctx.restore();
      for (const [d, twist] of [[1, 0], [0.72, 0.7], [0.45, 1.4], [0.2, 2.1]]) {
        fill(ctx, shade, lobes(d, twist));
        ctx.save();
        ctx.translate(-0.035, -0.05);
        fill(ctx, c.white, lobes(d * 0.9, twist));
        ctx.restore();
      }
    });
  }

  mint(x: number, y: number, r: number, turn: number) {
    const { ctx, c } = this;
    at(ctx, x, y, turn, r, () => {
      for (const side of [-0.5, 0.5]) {
        at(ctx, 0, 0, side, 1, () => {
          fill(ctx, side < 0 ? c.deep(c.green, 0.14) : c.green, closed([0, 0.1], [-0.62, -0.3, -0.4, -1.1, 0, -1.3], [0.4, -1.1, 0.62, -0.3, 0, 0.1]));
          ctx.lineCap = 'round';
          stroke(ctx, c.pale(c.green, 0.5), 0.06, (p) => {
            p.moveTo(0, 0);
            p.lineTo(0, -1.1);
            for (const v of [-0.4, -0.7]) {
              p.moveTo(-0.24, v - 0.14);
              p.lineTo(0, v);
              p.lineTo(0.24, v - 0.14);
            }
          });
        });
      }
    });
  }
}

// scheme-mode: semantic — bg table cloth, waffles in gold tints, syrup in the darkest warm tone, berries and plates in all fgColors
export const waffleSyrupPools: PatternGenerator = {
  name: 'waffle-syrup-pools',
  displayName: 'Waffles and Syrup Pools',
  description:
    'Golden waffles from above, square, round, heart and flower shaped, with deep pockets full of glossy maple syrup that runs over the edge, melting butter, strawberries, blueberries, cream and sugar dust. A sweet brunch table.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const waffleSize = getParam(options, paramDefs, 'waffleSize');
    const syrup = getParam(options, paramDefs, 'syrup');
    const toppings = getParam(options, paramDefs, 'toppings');
    const granularity = getParam(options, paramDefs, 'granularity');
    const [shift, clothRoll] = rolls(forkRand(rand), 2);

    const palette = readPalette(bg, fgColors);
    const { light, dark, role, deep, pale, single, night, white, shadow } = palette;
    const gold = role(42, 0.2);
    const red = role(4, 0.6);
    const brown = single ? lerpColor(light, dark, 0.72) : deep(lerpColor(red, gold, 0.42), 0.5);
    const cool = [role(212, 0.86), role(140, 0.66), role(300, 0.76), role(350, 0.5)];
    const colors: Colors = {
      ...palette,
      batter: single ? lerpColor(light, dark, 0.12) : pale(gold, 0.26),
      toast: single ? lerpColor(light, dark, 0.46) : lerpColor(gold, brown, 0.5),
      crumb: pale(gold, 0.66),
      syrup: single ? lerpColor(light, dark, 0.86) : deep(lerpColor(red, gold, 0.42), 0.24),
      amber: single ? lerpColor(light, dark, 0.55) : lerpColor(red, gold, 0.6),
      butter: single ? lerpColor(light, dark, 0.08) : pale(gold, 0.35),
      red,
      pink: single ? lerpColor(light, dark, 0.5) : lerpColor(role(350, 0), red, 0.45),
      blue: single ? lerpColor(light, dark, 0.8) : lerpColor(role(225, 0), dark, night ? 0.1 : 0.05),
      green: role(140, 0.42),
      brown,
      plates: cool.map((color) => (night ? lerpColor(color, dark, 0.42) : color)),
      bake: (color, share) => (single ? deep(color, share * 0.8) : lerpColor(color, deep(brown, 0.12), share)),
      cloth: lerpColor(bg, pick(cool, clothRoll), night ? 0.13 : 0.12),
    };

    const unit = Math.min(width, height) / granularity;
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];

    // ── Table cloth: broad woven stripes
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.fillStyle = colors.cloth;
    const step = 0.34;
    for (let i = Math.floor(-reachX / step - shift) - 1; (i + shift) * step < reachX; i++) {
      ctx.fillRect((i + shift) * step, -reachY, step * 0.42, reachY * 2);
      ctx.fillRect((i + shift + 0.49) * step, -reachY, step * 0.05, reachY * 2);
      ctx.fillRect((i + shift + 0.88) * step, -reachY, step * 0.05, reachY * 2);
    }
    ctx.restore();

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: -0.022,
      tiers: [
        { radius: 0.335, jitter: 0.07 },
        { radius: 0.13, jitter: 0.1 },
        { radius: 0.066, jitter: 0.16, fill: 0.55 },
        { radius: 0.03, jitter: 0.2, fill: 0.2 },
      ],
    });
    ctx.lineJoin = 'round';

    const plate = (k: Kitchen, tone: string, kind: number) => {
      const c = colors;
      fill(ctx, withAlpha(shadow, night ? 0.5 : 0.2), oval(0.05, 0.09, 1));
      fill(ctx, deep(tone, 0.24), oval(0.01, 0.025, 1));
      fill(ctx, tone, oval(0, 0, 1));
      const ink = contrastingColor(tone, [white, gold, dark], 1.7);
      if (kind < 0.34) for (let i = 0; i < 36; i++) fill(ctx, ink, oval(Math.cos((i / 36) * TAU) * 0.91, Math.sin((i / 36) * TAU) * 0.91, 0.026));
      else if (kind < 0.67) {
        stroke(ctx, ink, k.wide(0.028), oval(0, 0, 0.94));
        stroke(ctx, ink, k.wide(0.012), oval(0, 0, 0.885));
      } else stroke(ctx, ink, k.wide(0.022), (p) => {
        for (let i = 0; i <= 120; i++) {
          const a = (i / 120) * TAU;
          const d = 0.905 + 0.03 * Math.sin(a * 20);
          p.lineTo(Math.cos(a) * d, Math.sin(a) * d);
        }
      });
      fill(ctx, deep(tone, 0.16), oval(0, 0, 0.8));
      fill(ctx, c.pale(tone, 0.1), oval(0.01, 0.02, 0.785));
    };

    const order = (own: Rand, iron: number, mirror: number): Order => {
      const [px, py, a, b, c1, d, e, f, bite, tan] = rolls(own, 10);
      const start = a * TAU;
      const amount = (syrup - 0.3) * 1.36 + 0.25 * f * syrup;
      const runs = Array.from({ length: syrup > 0.75 ? 4 : syrup > 0.45 ? 3 : 2 }, (_, i) => {
        const angle = start + i * 1.9 + ([b, c1, d, e][i] - 0.5) * 0.9;
        return { angle, far: (0.62 + [e, b, c1, d][i] * 0.4) * Math.min(1, 0.45 + syrup * 0.8), wide: 0.028 + [d, e, b, c1][i] * 0.026 + syrup * 0.012, bend: ([c1, d, e, b][i] - 0.5) * 2.4 };
      });
      return { iron, pour: [(px - 0.5) * 0.36, (py - 0.5) * 0.36], runs, amount, sway: d * 9, bite: mirror + (bite - 0.5) * 0.5, brown: tan, rand: forkRand(own) };
    };

    const topped = (k: Kitchen, own: Rand, menu: Order, count: number) => {
      const [style, turn, x, y] = rolls(own, 4);
      const many = Math.max(1, Math.round(count * toppings));
      const [cx, cy] = [menu.pour[0] + (x - 0.5) * 0.2, menu.pour[1] + (y - 0.5) * 0.2];
      const around = (i: number, n: number, far: number): Dot => [cx + Math.cos(turn * TAU + (i / n) * TAU) * far, cy + Math.sin(turn * TAU + (i / n) * TAU) * far];
      const spots = rolls(own, 40);
      if (style < 0.28) {
        for (let i = 0; i < many + 1; i++) {
          const [bx, by] = around(i, many + 1, 0.24 + spots[i] * 0.17);
          if (i % 3 === 2) k.strawberry(bx, by, 0.13, spots[i + 9] * TAU, true);
          else k.blueberry(bx, by, 0.074 + spots[i + 5] * 0.014, spots[i + 9] * TAU);
        }
        k.butter(cx, cy, 0.135 + toppings * 0.03, turn * 2);
      } else if (style < 0.55) {
        for (let i = 0; i < many; i++) {
          const [bx, by] = around(i, many, 0.33 + spots[i] * 0.06);
          k.strawberry(bx, by, 0.14 + spots[i + 5] * 0.025, turn * TAU + (i / many) * TAU + TAU / 4 + (spots[i + 9] - 0.5), spots[i + 12] < 0.6);
        }
        k.cream(cx, cy, 0.2 + toppings * 0.07, turn * 3);
        k.mint(cx + 0.03, cy + 0.05, 0.1, spots[20] * TAU);
      } else if (style < 0.78) {
        const n = Math.max(3, many);
        const flip = turn < 0.5 ? 1 : -1;
        for (let i = 0; i < n; i++) {
          const t = i / Math.max(1, n - 1) - 0.5;
          k.banana(cx + t * 0.9 * flip, cy + t * 0.42 + Math.sin(t * 5) * 0.08, 0.125);
        }
        for (let i = 0; i < Math.round(many * 0.7); i++) k.blueberry(cx + (spots[i] - 0.5) * 0.9, cy + (spots[i + 9] - 0.5) * 0.9, 0.07, spots[i + 14] * TAU);
        k.butter(cx - 0.05 * flip, cy - 0.24, 0.12, turn);
      } else {
        for (let i = 0; i < many + 2; i++) {
          const [bx, by] = around(i, many + 2, i < 2 ? 0.1 : 0.3 + spots[i] * 0.13);
          if (i % 2) k.raspberry(bx, by, 0.105, spots[i + 9] * TAU);
          else k.blueberry(bx, by, 0.076, spots[i + 9] * TAU);
        }
        k.mint(cx + 0.05, cy + 0.02, 0.13, spots[20] * TAU);
      }
    };
    const sugar = (own: Rand, r: number, count: number) => {
      const spots = rolls(own, count * 3);
      for (let i = 0; i < count; i++) {
        const [a, d] = [spots[i * 3] * TAU, Math.sqrt(spots[i * 3 + 1]) * r];
        fill(ctx, withAlpha(white, 0.8), oval(Math.cos(a) * d, Math.sin(a) * d, 0.006 + spots[i * 3 + 2] ** 3 * 0.016));
      }
    };

    const small: ((k: Kitchen, own: Rand) => void)[] = [
      // Syrup jug, seen from above
      (_, own) => {
        const [tone, turn] = rolls(own, 2);
        const glaze = pick(colors.plates, tone);
        ctx.rotate(turn * TAU);
        fill(ctx, withAlpha(shadow, 0.24), oval(0.1, 0.16, 0.8, 0.76));
        stroke(ctx, deep(glaze, 0.2), 0.17, path([0.5, -0.24], [1.12, -0.3, 1.12, 0.3, 0.5, 0.24]));
        fill(ctx, glaze, closed([-1.0, 0], [-0.8, -0.18, -0.7, -0.36], [-0.5, -0.78, 0.72, -0.86, 0.74, 0], [0.72, 0.86, -0.5, 0.78, -0.7, 0.36], [-0.8, 0.18, -1.0, 0]));
        fill(ctx, pale(glaze, 0.4), closed([-0.9, 0], [-0.72, -0.12, -0.62, -0.32], [-0.44, -0.66, 0.62, -0.74, 0.64, 0], [0.62, 0.74, -0.44, 0.66, -0.62, 0.32], [-0.72, 0.12, -0.9, 0]));
        fill(ctx, deep(colors.syrup, 0.2), oval(0.02, 0, 0.56, 0.54));
        fill(ctx, colors.syrup, oval(0.04, 0.03, 0.51, 0.49));
        fill(ctx, colors.amber, oval(0.14, 0.16, 0.24, 0.15, 0.4));
        fill(ctx, white, oval(-0.2, -0.24, 0.13, 0.065, -0.7));
      },
      // Coffee
      (k, own) => {
        const [tone, turn, art] = rolls(own, 3);
        const glaze = pick(colors.plates, tone);
        ctx.rotate(turn * TAU);
        fill(ctx, withAlpha(shadow, 0.24), oval(0.07, 0.11, 1));
        fill(ctx, white, oval(0, 0, 0.98));
        stroke(ctx, glaze, k.wide(0.07), oval(0, 0, 0.86));
        fill(ctx, deep(white, 0.1), oval(0.04, 0.05, 0.68));
        stroke(ctx, glaze, 0.15, path([0.42, -0.16], [0.9, -0.26, 0.9, 0.26, 0.42, 0.16]));
        fill(ctx, glaze, oval(0, 0, 0.6));
        fill(ctx, brown, oval(0, 0, 0.5));
        fill(ctx, lerpColor(brown, gold, 0.34), oval(0, 0, 0.44));
        const milk = pale(gold, 0.72);
        if (art < 0.5) at(ctx, 0, 0.02, 0, 0.3, () => fill(ctx, milk, singleHeart(1)));
        else for (let i = 0; i < 3; i++) stroke(ctx, milk, 0.06, (p) => p.arc(0, 0.26, 0.14 + i * 0.13, Math.PI * 1.14, Math.PI * 1.86));
      },
      // Bowl of berries
      (k, own) => {
        const [tone] = rolls(own, 1);
        const spots = rolls(own, 30);
        const glaze = pick(colors.plates, tone);
        fill(ctx, withAlpha(shadow, 0.24), oval(0.08, 0.13, 0.94));
        fill(ctx, glaze, oval(0, 0, 0.94));
        fill(ctx, pale(glaze, 0.45), oval(0, 0, 0.84));
        fill(ctx, deep(glaze, 0.4), oval(0, 0, 0.78));
        for (let i = 0; i < 9; i++) {
          const [a, d] = [i * 2.4, Math.sqrt((i + 0.4) / 9) * 0.56];
          const [x, y] = [Math.cos(a) * d, Math.sin(a) * d];
          if (spots[i] < 0.42) k.blueberry(x, y, 0.23, spots[i + 9] * TAU);
          else if (spots[i] < 0.72) k.raspberry(x, y, 0.27, spots[i + 9] * TAU);
          else k.strawberry(x, y, 0.32, spots[i + 9] * TAU, false);
        }
      },
      // Fork on a folded napkin
      (_, own) => {
        const [tone, turn] = rolls(own, 2);
        const cloth = pick(colors.plates, tone);
        ctx.rotate((turn - 0.5) * 2.4);
        fill(ctx, withAlpha(shadow, 0.22), slab(-0.5, -0.9, 1.1, 2.0, 0.06));
        fill(ctx, cloth, slab(-0.56, -1, 1.1, 2.0, 0.06));
        fill(ctx, deep(cloth, 0.16), slab(0.2, -1, 0.34, 2.0, 0.06));
        const trim = contrastingColor(cloth, [white, dark], 1.7);
        for (const y of [-0.86, 0.8]) fill(ctx, trim, (p) => p.rect(-0.56, y, 1.1, 0.055));
        const steel = contrastingColor(cloth, [pale(light, 0.2), dark], 1.6);
        ctx.lineCap = 'round';
        for (const [color, d] of [[withAlpha(shadow, 0.3), 0.06], [steel, 0]] as const) {
          stroke(ctx, color, 0.13, path([-0.12 + d, 0.92 + d], [-0.12 + d, -0.14 + d]));
          fill(ctx, color, closed([-0.36 + d, -0.5 + d], [-0.4 + d, -0.1 + d, -0.12 + d, 0.02 + d], [0.16 + d, -0.1 + d, 0.12 + d, -0.5 + d]));
          for (const x of [-0.32, -0.12, 0.08]) stroke(ctx, color, 0.08, path([x + d, -0.45 + d], [x + d, -0.86 + d]));
        }
      },
      // Pat of butter in its dish
      (_, own) => {
        const [tone, turn] = rolls(own, 2);
        const glaze = pick(colors.plates, tone);
        ctx.rotate((turn - 0.5) * 1.6);
        fill(ctx, withAlpha(shadow, 0.24), slab(-0.92, -0.58, 2.0, 1.4, 0.3));
        fill(ctx, glaze, slab(-1, -0.7, 2.0, 1.4, 0.3));
        fill(ctx, pale(glaze, 0.35), slab(-0.88, -0.58, 1.76, 1.16, 0.2));
        fill(ctx, deep(colors.butter, 0.24), slab(-0.62, -0.26, 1.24, 0.62, 0.06));
        fill(ctx, pale(colors.butter, 0.4), slab(-0.62, -0.36, 1.24, 0.52, 0.06));
        fill(ctx, colors.butter, slab(0.24, -0.36, 0.05, 0.7, 0.02));
        fill(ctx, white, slab(-0.5, -0.27, 0.5, 0.09, 0.045));
      },
    ];

    for (const { x, y, r, rotation, tier, rand: own } of items) {
      ctx.save();
      ctx.translate(x, y);
      if (tier === 0) {
        const size = r * waffleSize;
        // The place deals the shape, so neighbours differ
        const deal = (((shift * 7 + ((x - width / 2) / unit) * 0.83 + ((y - height / 2) / unit) * 1.31) % 1) + 1) % 1;
        const [ironRoll, tone, rim, plated, pair, bite, lean] = rolls(own, 7);
        const iron = [0, 2, 1, 4, 0, 3, 2, 1, 0, 4][Math.floor((deal + ironRoll * 0.1) * 10) % 10];
        ctx.scale(size, size);
        const k = new Kitchen(ctx, colors, 1 / size);
        const onPlate = plated < 0.62;
        if (onPlate) plate(k, pick(colors.plates, tone), rim);
        const turn = (lean - 0.5) * 1.1;
        const under = pair < 0.45 && onPlate === false;
        if (under || (onPlate && pair < 0.3)) {
          const shift2 = rotation;
          at(ctx, Math.cos(shift2) * 0.24, Math.sin(shift2) * 0.24, turn + 0.5, onPlate ? 0.74 : 0.86, () => new Kitchen(ctx, colors, 1 / size / 0.8).waffle({ ...order(own, [0, 1, 0, 3, 1][iron], 0), runs: [], amount: -0.6 }));
        }
        const fit = onPlate ? (iron === 0 ? 0.9 : 0.86) : 1.04;
        at(ctx, 0, 0, turn, fit, () => {
          const inner = new Kitchen(ctx, colors, 1 / size / fit);
          const menu = order(own, iron, rotation);
          const draw = () => {
            inner.waffle(menu);
          };
          if (bite < 0.36) inner.bitten({ ...menu, bite: iron === 0 ? TAU / 8 + Math.floor(bite * 11) * (TAU / 4) : menu.bite }, draw);
          else draw();
          topped(inner, forkRand(own), menu, 5);
          if (r > 60) sugar(forkRand(own), 0.72, Math.round(26 + toppings * 60));
        });
      } else if (tier === 1) {
        const [what] = rolls(own, 1);
        const size = r * 0.9;
        ctx.scale(size, size);
        pick(small, what)(new Kitchen(ctx, colors, 1 / size), own);
      } else if (tier === 2) {
        const [what, half] = rolls(own, 2);
        const k = new Kitchen(ctx, colors, 1);
        if (r > 3.5) {
          if (what < 0.36) k.strawberry(0, 0, r * 0.62, rotation, half < 0.5);
          else if (what < 0.62) for (const [dx, dy] of [[-0.3, -0.16], [0.28, -0.26], [0.04, 0.3]]) k.blueberry(dx * r, dy * r, r * 0.29, rotation + dx * 4);
          else if (what < 0.8) k.raspberry(0, 0, r * 0.5, rotation);
          else if (what < 0.9) k.banana(0, 0, r * 0.52);
          else k.mint(0, r * 0.4, r * 0.7, rotation);
        }
      } else if (r > 2.5) {
        // Crumbs and drops of syrup
        const [what] = rolls(own, 1);
        const k = new Kitchen(ctx, colors, 1);
        if (what < 0.35) k.blueberry(0, 0, r * 0.42, rotation);
        else if (what < 0.7) {
          fill(ctx, colors.syrup, oval(0, 0, r * 0.4, r * 0.34, rotation));
          fill(ctx, colors.amber, oval(r * 0.08, r * 0.09, r * 0.2, r * 0.13, rotation));
          fill(ctx, white, oval(-r * 0.13, -r * 0.13, r * 0.08, r * 0.05, -0.7));
        } else {
          ctx.rotate(rotation);
          fill(ctx, colors.toast, slab(-r * 0.3, -r * 0.2, r * 0.6, r * 0.44, r * 0.1));
          fill(ctx, colors.batter, slab(-r * 0.3, -r * 0.24, r * 0.56, r * 0.36, r * 0.1));
        }
      }
      ctx.restore();
    }
  },
};
