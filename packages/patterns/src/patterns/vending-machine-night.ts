import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'machineSize', label: 'Machine Size', min: 0.75, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stock', label: 'Stock', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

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
const disc = (x: number, y: number, r: number): Trace => (ctx) => {
  if (r <= 0) return;
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};
const rect = (x: number, y: number, w: number, h: number, r = 0): Trace => (ctx) => ctx.roundRect(x, y, w, h, r);
const line = (points: readonly Dot[], close = false): Trace => (ctx) => {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  if (close) ctx.closePath();
};

interface Night {
  ctx: Ctx;
  sky: string;
  dusk: string;
  far: string;
  near: string;
  ground: string;
  shine: string;
  pale: string;
  dark: string;
  gold: string;
  hot: string;
  steel: string;
  coats: string[];
  /** Colours that show on a lit window. */
  goods: string[];
  glow: number;
  stock: number;
  edge: number;
  px: number;
}

// ── Goods: 1 wide, up to 1.3 high, standing on y = 0 ────────────────────────

type Goods = 'can' | 'bottle' | 'carton' | 'cone' | 'pop' | 'noodles' | 'umbrella' | 'ghost' | 'capsule' | 'rice' | 'stars' | 'fish' | 'planet';
const GOODS: Goods[] = ['can', 'ghost', 'cone', 'bottle', 'umbrella', 'noodles', 'capsule', 'pop', 'carton', 'fish', 'rice', 'stars', 'planet'];

function drawGoods(n: Night, kind: Goods, color: string, other: string, edge: number) {
  const { ctx, pale, dark, gold, hot } = n;
  const part = (tone: string, trace: Trace) => {
    fill(ctx, tone, trace);
    if (edge > 0) stroke(ctx, dark, edge, trace);
  };
  if (kind === 'can') {
    part(pale, rect(-0.27, -1.2, 0.54, 1.2, 0.08));
    part(color, rect(-0.34, -1.1, 0.68, 1.0, 0.09));
    fill(ctx, other, rect(-0.34 + edge / 2, -0.78, 0.68 - edge, 0.36));
    fill(ctx, pale, disc(0, -0.6, 0.13));
  } else if (kind === 'bottle') {
    part(other, rect(-0.14, -1.35, 0.28, 0.2, 0.04));
    part(color, (c) => {
      c.moveTo(-0.12, -1.16);
      c.lineTo(0.12, -1.16);
      c.bezierCurveTo(0.12, -0.92, 0.31, -0.92, 0.31, -0.7);
      c.lineTo(0.31, -0.06);
      c.quadraticCurveTo(0.31, 0, 0.24, 0);
      c.lineTo(-0.24, 0);
      c.quadraticCurveTo(-0.31, 0, -0.31, -0.06);
      c.lineTo(-0.31, -0.7);
      c.bezierCurveTo(-0.31, -0.92, -0.12, -0.92, -0.12, -1.16);
      c.closePath();
    });
    fill(ctx, pale, rect(-0.31 + edge / 2, -0.6, 0.62 - edge, 0.32));
    fill(ctx, other, disc(0, -0.44, 0.1));
  } else if (kind === 'carton') {
    part(color, line([[-0.34, 0], [-0.34, -0.85], [-0.16, -1.12], [0.16, -1.12], [0.34, -0.85], [0.34, 0]], true));
    part(pale, rect(-0.18, -1.27, 0.36, 0.17));
    fill(ctx, pale, disc(0, -0.42, 0.21));
    fill(ctx, other, disc(0, -0.42, 0.11));
  } else if (kind === 'cone') {
    part(gold, line([[-0.29, -0.66], [0.29, -0.66], [0, 0.0]], true));
    part(other, disc(0, -0.72, 0.33));
    part(color, disc(0, -1.03, 0.26));
    fill(ctx, hot, disc(0.02, -1.3, 0.09));
  } else if (kind === 'pop') {
    part(gold, rect(-0.08, -0.4, 0.16, 0.4, 0.05));
    part(color, rect(-0.31, -1.28, 0.62, 0.95, 0.29));
    fill(ctx, other, (c) => {
      c.moveTo(-0.31 + edge / 2, -0.95);
      c.arc(0, -0.98, Math.max(0, 0.31 - edge / 2), Math.PI, 0);
      c.lineTo(0.31 - edge / 2, -0.78);
      c.quadraticCurveTo(0.16, -0.62, 0, -0.78);
      c.quadraticCurveTo(-0.16, -0.94, -0.31 + edge / 2, -0.76);
      c.closePath();
    });
  } else if (kind === 'noodles') {
    stroke(ctx, dark, 0.13, line([[0.05, -0.75], [0.3, -1.32]]));
    stroke(ctx, hot, 0.07, line([[0.05, -0.75], [0.3, -1.32]]));
    part(gold, (c) => {
      c.moveTo(-0.35, -0.68);
      c.bezierCurveTo(-0.32, -1.02, -0.12, -0.92, -0.05, -1.0);
      c.bezierCurveTo(0.08, -1.1, 0.33, -0.95, 0.35, -0.68);
      c.closePath();
    });
    part(color, line([[-0.4, -0.72], [0.4, -0.72], [0.27, 0], [-0.27, 0]], true));
    fill(ctx, pale, line([[-0.36, -0.5], [0.36, -0.5], [0.32, -0.26], [-0.32, -0.26]], true));
  } else if (kind === 'umbrella') {
    stroke(ctx, dark, Math.max(0.09, edge * 1.3), (c) => {
      c.moveTo(0, -1.2);
      c.lineTo(0, -0.12);
      c.arc(0.12, -0.12, 0.12, Math.PI, 0.2, true);
    });
    part(color, (c) => {
      c.moveTo(-0.48, -0.66);
      c.bezierCurveTo(-0.42, -1.35, 0.42, -1.35, 0.48, -0.66);
      c.quadraticCurveTo(0.32, -0.82, 0.16, -0.66);
      c.quadraticCurveTo(0, -0.82, -0.16, -0.66);
      c.quadraticCurveTo(-0.32, -0.82, -0.48, -0.66);
      c.closePath();
    });
    fill(ctx, other, (c) => {
      c.moveTo(-0.16, -0.68);
      c.quadraticCurveTo(-0.12, -1.05, 0, -1.17);
      c.quadraticCurveTo(0.12, -1.05, 0.16, -0.68);
      c.quadraticCurveTo(0, -0.82, -0.16, -0.68);
      c.closePath();
    });
  } else if (kind === 'ghost') {
    part(color, (c) => {
      c.moveTo(-0.38, 0);
      c.lineTo(-0.38, -0.72);
      c.bezierCurveTo(-0.38, -1.3, 0.38, -1.3, 0.38, -0.72);
      c.lineTo(0.38, 0);
      c.quadraticCurveTo(0.25, -0.2, 0.127, 0);
      c.quadraticCurveTo(0, -0.2, -0.127, 0);
      c.quadraticCurveTo(-0.25, -0.2, -0.38, 0);
      c.closePath();
    });
    for (const s of [-1, 1]) fill(ctx, dark, (c) => c.ellipse(s * 0.14, -0.72, 0.075, 0.115, 0, 0, TAU));
    fill(ctx, dark, (c) => c.ellipse(0, -0.45, 0.07, 0.09, 0, 0, TAU));
  } else if (kind === 'capsule') {
    part(color, disc(0, -0.45, 0.42));
    fill(ctx, pale, (c) => {
      c.arc(0, -0.45, Math.max(0, 0.42 - edge / 2), Math.PI, 0);
      c.closePath();
    });
    fill(ctx, other, disc(0.02, -0.62, 0.14));
    if (edge > 0) stroke(ctx, dark, edge, line([[-0.42, -0.45], [0.42, -0.45]]));
  } else if (kind === 'rice') {
    part(pale, (c) => {
      c.moveTo(-0.14, -0.98);
      c.quadraticCurveTo(0, -1.14, 0.14, -0.98);
      c.lineTo(0.42, -0.24);
      c.quadraticCurveTo(0.44, -0.02, 0.26, 0);
      c.lineTo(-0.26, 0);
      c.quadraticCurveTo(-0.44, -0.02, -0.42, -0.24);
      c.closePath();
    });
    fill(ctx, dark, rect(-0.2, -0.42, 0.4, 0.42, 0.03));
    fill(ctx, color, disc(0, -0.62, 0.1));
  } else if (kind === 'stars') {
    part(lerpColor(color, pale, 0.35), rect(-0.36, -0.95, 0.72, 0.95, 0.16));
    part(other, rect(-0.25, -1.16, 0.5, 0.2, 0.05));
    for (const [x, y, r] of [[0, -0.45, 0.25]]) {
      fill(ctx, contrastRatio(gold, lerpColor(color, pale, 0.35)) > 1.4 ? gold : dark, line(Array.from({ length: 10 }, (_, i): Dot => [x + Math.sin((i / 10) * TAU) * r * (i % 2 ? 0.48 : 1), y - Math.cos((i / 10) * TAU) * r * (i % 2 ? 0.48 : 1)]), true));
    }
  } else if (kind === 'fish') {
    // A goldfish in a bag of water
    part(lerpColor(other, pale, 0.55), (c) => {
      c.moveTo(-0.08, -1.0);
      c.bezierCurveTo(-0.5, -0.8, -0.5, 0, 0, 0);
      c.bezierCurveTo(0.5, 0, 0.5, -0.8, 0.08, -1.0);
      c.closePath();
    });
    stroke(ctx, hot, Math.max(0.08, edge), line([[0, -1.0], [0.12, -1.3]]));
    fill(ctx, color, (c) => {
      c.ellipse(0.05, -0.42, 0.2, 0.13, 0, 0, TAU);
      c.moveTo(-0.1, -0.42);
      c.lineTo(-0.32, -0.58);
      c.lineTo(-0.27, -0.42);
      c.lineTo(-0.32, -0.26);
      c.closePath();
    });
    fill(ctx, dark, disc(0.15, -0.45, 0.035));
  } else {
    part(color, disc(0, -0.55, 0.32));
    stroke(ctx, dark, 0.14 + edge, (c) => c.ellipse(0, -0.55, 0.48, 0.13, -0.35, -0.35, Math.PI + 0.35));
    stroke(ctx, other, 0.12, (c) => c.ellipse(0, -0.55, 0.48, 0.13, -0.35, -0.35, Math.PI + 0.35));
  }
}

// ── A machine: base on y = 0 ────────────────────────────────────────────────

interface Machine {
  wide: number;
  high: number;
  body: string;
  trim: string;
  goods: Goods;
  /** Form of the top. */
  top: 'plain' | 'arch' | 'awning' | 'ears';
}

const outlineOf = ({ wide, high, top }: Machine, grow = 0): Trace => (ctx) => {
  const [x, y] = [wide / 2 + grow, high + grow];
  ctx.moveTo(-x, grow * 0.4);
  if (top === 'arch') {
    ctx.lineTo(-x, -y + 0.05);
    ctx.bezierCurveTo(-x * 0.86, -y - 0.055, x * 0.86, -y - 0.055, x, -y + 0.05);
  } else {
    ctx.lineTo(-x, -y + 0.02);
    ctx.quadraticCurveTo(-x, -y, -x + 0.02, -y);
    if (top === 'ears') {
      ctx.lineTo(-x + 0.025, -y - 0.075);
      ctx.lineTo(-x + 0.105, -y);
      ctx.lineTo(x - 0.105, -y);
      ctx.lineTo(x - 0.025, -y - 0.075);
      ctx.lineTo(x - 0.02, -y);
    } else ctx.lineTo(x - 0.02, -y);
    ctx.quadraticCurveTo(x, -y, x, -y + 0.02);
  }
  ctx.lineTo(x, grow * 0.4);
  ctx.closePath();
};

function drawHalo({ ctx, pale, glow }: Night, machine: Machine) {
  for (let i = 4; i >= 1; i--) fill(ctx, withAlpha(lerpColor(machine.body, pale, 0.55), 0.03 + glow * 0.09), outlineOf({ ...machine, top: machine.top === 'ears' ? 'plain' : machine.top }, i * (0.012 + glow * 0.024)));
}

/** Light on the wet ground: a pale pool and the machine upside down in broken bands. */
function drawReflection({ ctx, pale, ground, glow, px }: Night, { wide, body }: Machine, deep: number, roll: number) {
  fill(ctx, withAlpha(lerpColor(pale, body, 0.3), 0.1 + glow * 0.26), line([[-wide / 2, 0], [wide / 2, 0], [wide / 2 + deep * 0.5, deep], [-wide / 2 - deep * 0.5, deep]], true));
  const bands = Math.max(3, Math.min(6, Math.floor(deep / Math.max(0.022, px * 3))));
  for (let i = 0; i < bands; i++) {
    const y = (i + 0.35) * (deep / bands);
    const w = wide * mix(0.92, 0.5, i / bands) * (0.85 + 0.15 * Math.sin(roll * 9 + i * 2.4));
    const lean = Math.sin(roll * 20 + i * 1.9) * 0.018;
    fill(ctx, withAlpha(i % 2 ? pale : lerpColor(body, ground, 0.1), (0.2 + glow * 0.55) * mix(1, 0.4, i / bands)), rect(-w / 2 + lean, y, w, (deep / bands) * 0.42, (deep / bands) * 0.21));
  }
}

function drawMachine(n: Night, machine: Machine, rand: Rand) {
  const { ctx, pale, dark, gold, hot, steel, goods, glow, stock, edge, px } = n;
  const { wide, high, body, trim, goods: kind, top } = machine;
  const roll = rolls(rand, 10);
  const outline = outlineOf(machine);
  for (const s of [-1, 1]) fill(ctx, dark, rect(s * (wide / 2 - 0.045) - 0.022, -0.004, 0.044, 0.02));
  fill(ctx, body, outline);
  ctx.save();
  ctx.beginPath();
  outline(ctx);
  ctx.clip();
  ctx.fillStyle = lerpColor(body, dark, 0.28);
  ctx.fillRect(wide / 2 - 0.018, -high - 0.1, 0.03, high + 0.1);
  ctx.fillStyle = lerpColor(body, pale, 0.35);
  ctx.fillRect(-wide / 2, -high - 0.1, 0.011, high + 0.1);
  // Band around the foot
  ctx.fillStyle = trim;
  ctx.fillRect(-wide / 2, -0.05, wide, 0.026);
  ctx.restore();
  if (top === 'ears') for (const s of [-1, 1]) fill(ctx, hot === body ? pale : hot, line([[s * (wide / 2 - 0.037), -high - 0.045], [s * (wide / 2 - 0.037), -high - 0.006], [s * (wide / 2 - 0.078), -high - 0.006]], true));
  stroke(ctx, dark, edge, outline);

  const lit = lerpColor(lerpColor(pale, gold, 0.14), dark, (1 - glow) * 0.16);
  // Sign with the goods on it
  const signHigh = 0.088;
  const signTop = -high + (top === 'arch' ? 0.012 : 0.02);
  const sign = rect(-wide / 2 + 0.026, signTop, wide - 0.056, signHigh, 0.014);
  fill(ctx, lerpColor(lit, trim, 0.16), sign);
  stroke(ctx, dark, edge * 0.8, sign);
  const icon = 0.052;
  const icons = Math.max(1, Math.min(3, Math.floor((wide - 0.08) / 0.1)));
  for (let i = 0; i < icons; i++) {
    ctx.save();
    ctx.translate((i - (icons - 1) / 2) * 0.1, signTop + signHigh - 0.009);
    ctx.scale(icon, icon);
    drawGoods(n, kind, goods[wrapIndex(i + Math.floor(roll[0] * 9), goods.length)], goods[wrapIndex(i + 2 + Math.floor(roll[0] * 9), goods.length)], Math.max(0.055, (px * 0.7) / icon));
    ctx.restore();
  }

  // Window with shelves
  const panel = 0.074;
  const [left, right] = [-wide / 2 + 0.026, wide / 2 - 0.026 - panel];
  const [above, below] = [signTop + signHigh + 0.02, -0.205];
  const box = rect(left, above, right - left, below - above, 0.01);
  fill(ctx, lit, box);
  const shelves = Math.max(2, Math.floor((below - above) / 0.092));
  const deep = (below - above) / shelves;
  const across = Math.max(2, Math.floor((right - left) / 0.054));
  const step = (right - left) / across;
  const size = Math.min(step * 0.86, (deep - 0.024) / 1.3);
  const simple = size < px * 6;
  for (let row = 0; row < shelves; row++) {
    const y = above + (row + 1) * deep - 0.018;
    for (let col = 0; col < across; col++) {
      const own = rolls(rand, 3);
      const x = left + (col + 0.5) * step;
      const there = own[0] < stock || col === wrapIndex(row * 2 + Math.floor(roll[6] * 7), across);
      const color = goods[wrapIndex(Math.floor((col + row * 2 + roll[1] * 5) / 2), goods.length)];
      if (there) {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(size, size);
        if (simple) {
          fill(ctx, color, kind === 'ghost' || kind === 'capsule' ? disc(0, -0.55, 0.46) : rect(-0.36, -1.15, 0.72, 1.15, 0.2));
        } else drawGoods(n, kind, color, goods[wrapIndex(goods.indexOf(color) + 1 + (row % 2), goods.length)], Math.max(0.055, (px * 0.6) / size));
        ctx.restore();
      } else if (!simple) stroke(ctx, lerpColor(lit, dark, 0.28), Math.max(0.0035, px * 0.6), line([[x - size * 0.25, y - size * 0.6], [x + size * 0.25, y - size * 0.6]]));
    }
    ctx.fillStyle = lerpColor(body, dark, 0.45);
    ctx.fillRect(left, y, right - left, 0.018);
    for (let col = 0; col < across; col++) fill(ctx, (col * 5 + row * 3 + Math.floor(roll[2] * 7)) % 6 === 0 ? hot : lerpColor(gold, pale, 0.45), rect(left + (col + 0.5) * step - 0.011, y + 0.0045, 0.022, 0.009, 0.0045));
  }
  // Sheen on the glass
  fill(ctx, withAlpha(pale, 0.35), line([[left + 0.012, below - 0.02], [left + 0.012, above + 0.12], [left + 0.075, above + 0.008], [left + 0.098, above + 0.008]], true));
  stroke(ctx, dark, edge, box);

  // Slots at the side
  const mid = right + panel / 2 + 0.006;
  const slot = rect(mid - 0.026, above + 0.01, 0.052, 0.046, 0.006);
  fill(ctx, dark, slot);
  fill(ctx, lerpColor(gold, pale, 0.3), rect(mid - 0.017, above + 0.02, 0.034, 0.008, 0.003));
  fill(ctx, hot === body ? gold : hot, disc(mid, above + 0.043, 0.006));
  fill(ctx, steel, rect(mid - 0.024, above + 0.072, 0.048, 0.07, 0.006));
  if (px < 0.0035) {
    for (let i = 0; i < 9; i++) fill(ctx, i === Math.floor(roll[3] * 9) ? gold : dark, disc(mid - 0.013 + (i % 3) * 0.013, above + 0.087 + Math.floor(i / 3) * 0.018, 0.0042));
  }
  fill(ctx, pale, rect(mid - 0.02, above + 0.16, 0.04, 0.028, 0.004));
  fill(ctx, dark, rect(mid - 0.003, above + 0.165, 0.006, 0.018, 0.002));
  fill(ctx, steel, disc(mid, below - 0.022, 0.017));
  fill(ctx, dark, disc(mid, below - 0.022, 0.0095));

  // Flap with something behind it
  const flapWide = (right - left) * 0.86;
  const flapLeft = (left + right) / 2 - flapWide / 2;
  const flap = rect(flapLeft, -0.168, flapWide, 0.092, 0.012);
  fill(ctx, lerpColor(dark, steel, 0.42), flap);
  if (roll[4] < 0.6 && !simple) {
    ctx.save();
    ctx.translate(flapLeft + flapWide * mix(0.3, 0.7, roll[5]), -0.081);
    ctx.rotate(kind === 'can' || kind === 'bottle' ? Math.PI / 2 - 0.1 : 0.12);
    ctx.scale(0.05, 0.05);
    drawGoods(n, kind, goods[0], goods[1 % goods.length], 0.06);
    ctx.restore();
  }
  fill(ctx, withAlpha(steel, 0.6), rect(flapLeft + 0.006, -0.162, flapWide - 0.012, 0.034, 0.007));
  fill(ctx, lerpColor(steel, pale, 0.6), rect(flapLeft + flapWide * 0.32, -0.136, flapWide * 0.36, 0.009, 0.004));
  stroke(ctx, lerpColor(body, dark, 0.55), edge, flap);

  if (top === 'awning') {
    const [x, y] = [wide / 2 + 0.028, -high + 0.012];
    const folds = Math.max(4, Math.round(wide / 0.062));
    for (let i = 0; i < folds; i++) {
      const [a, b] = [mix(-x, x, i / folds), mix(-x, x, (i + 1) / folds)];
      const [p, q] = [mix(-x + 0.03, x - 0.03, i / folds), mix(-x + 0.03, x - 0.03, (i + 1) / folds)];
      fill(ctx, i % 2 ? pale : trim, (c) => {
        c.moveTo(p, y - 0.06);
        c.lineTo(q, y - 0.06);
        c.lineTo(b, y + 0.012);
        c.arc((a + b) / 2, y + 0.012, (b - a) / 2, 0, Math.PI);
        c.closePath();
      });
    }
    stroke(ctx, dark, edge, (c) => {
      c.moveTo(-x + 0.03, y - 0.06);
      c.lineTo(x - 0.03, y - 0.06);
      c.lineTo(x, y + 0.012);
      for (let i = folds; i > 0; i--) {
        const [a, b] = [mix(-x, x, (i - 1) / folds), mix(-x, x, i / folds)];
        c.arc((a + b) / 2, y + 0.012, (b - a) / 2, 0, Math.PI);
      }
      c.closePath();
    });
  }
}

// ── Things and visitors on the pavement ─────────────────────────────────────

function drawCat(n: Night, color: string, asleep: boolean) {
  const { ctx, dark, gold, pale, edge, px } = n;
  const w = Math.max(edge, px);
  const part = (tone: string, trace: Trace) => {
    fill(ctx, tone, trace);
    stroke(ctx, dark, w, trace);
  };
  if (asleep) {
    part(color, (c) => {
      c.moveTo(-0.085, 0);
      c.bezierCurveTo(-0.1, -0.085, 0.07, -0.1, 0.085, -0.02);
      c.quadraticCurveTo(0.09, 0, 0.07, 0);
      c.closePath();
    });
    part(color, (c) => {
      c.moveTo(-0.115, -0.018);
      c.lineTo(-0.115, -0.062);
      c.lineTo(-0.092, -0.048);
      c.lineTo(-0.068, -0.048);
      c.lineTo(-0.045, -0.062);
      c.lineTo(-0.045, -0.018);
      c.quadraticCurveTo(-0.05, 0.004, -0.08, 0.004);
      c.quadraticCurveTo(-0.11, 0.004, -0.115, -0.018);
      c.closePath();
    });
    for (const x of [-0.094, -0.066]) stroke(ctx, dark, w * 0.9, (c) => c.arc(x, -0.026, 0.007, 0.3, Math.PI - 0.3));
    stroke(ctx, dark, 0.02 + w, (c) => {
      c.moveTo(0.075, -0.012);
      c.quadraticCurveTo(0.12, 0.0, 0.1, -0.045);
    });
    stroke(ctx, color, 0.02, (c) => {
      c.moveTo(0.075, -0.012);
      c.quadraticCurveTo(0.12, 0.0, 0.1, -0.045);
    });
    return;
  }
  const tail: Trace = (c) => {
    c.moveTo(0.035, -0.012);
    c.bezierCurveTo(0.1, -0.005, 0.1, -0.075, 0.068, -0.085);
  };
  stroke(ctx, dark, 0.017 + w * 1.6, tail);
  stroke(ctx, color, 0.017, tail);
  part(color, (c) => {
    c.moveTo(-0.045, 0);
    c.bezierCurveTo(-0.06, -0.05, -0.035, -0.1, 0, -0.105);
    c.bezierCurveTo(0.035, -0.1, 0.06, -0.05, 0.045, 0);
    c.closePath();
  });
  fill(ctx, pale, (c) => c.ellipse(0, -0.05, 0.016, 0.026, 0, 0, TAU));
  part(color, (c) => {
    c.moveTo(-0.042, -0.115);
    c.lineTo(-0.042, -0.17);
    c.lineTo(-0.017, -0.15);
    c.lineTo(0.017, -0.15);
    c.lineTo(0.042, -0.17);
    c.lineTo(0.042, -0.115);
    c.bezierCurveTo(0.036, -0.078, -0.036, -0.078, -0.042, -0.115);
    c.closePath();
  });
  for (const s of [-1, 1]) {
    fill(ctx, contrastRatio(gold, color) > 1.5 ? gold : pale, disc(s * 0.018, -0.12, 0.0098));
    fill(ctx, dark, (c) => c.ellipse(s * 0.018, -0.12, 0.0032, 0.0085, 0, 0, TAU));
  }
}

function drawBench(n: Night, wood: string) {
  const { ctx, dark, steel, edge } = n;
  const plank = (y: number, high: number) => {
    fill(ctx, wood, rect(-0.2, y, 0.4, high, 0.007));
    stroke(ctx, dark, edge, rect(-0.2, y, 0.4, high, 0.007));
  };
  for (const s of [-1, 1]) {
    stroke(ctx, dark, 0.02 + edge, line([[s * 0.155, 0], [s * 0.155, -0.2]]));
    stroke(ctx, steel, 0.016, line([[s * 0.155, -0.002], [s * 0.155, -0.2]]));
  }
  plank(-0.218, 0.036);
  plank(-0.17, 0.036);
  plank(-0.102, 0.03);
}

function drawBin(n: Night, color: string, trim: string) {
  const { ctx, dark, pale, edge, goods } = n;
  const box = rect(-0.085, -0.225, 0.17, 0.225, 0.014);
  fill(ctx, color, box);
  stroke(ctx, dark, edge, box);
  fill(ctx, lerpColor(color, dark, 0.3), rect(0.055, -0.21, 0.026, 0.205));
  const lid = rect(-0.096, -0.256, 0.192, 0.042, 0.016);
  fill(ctx, trim, lid);
  stroke(ctx, dark, edge, lid);
  for (const s of [-1, 1]) {
    fill(ctx, pale, disc(s * 0.038, -0.155, 0.028));
    fill(ctx, dark, disc(s * 0.038, -0.155, 0.02));
  }
  fill(ctx, pale, rect(-0.05, -0.088, 0.1, 0.042, 0.006));
  ctx.save();
  ctx.translate(0.045, -0.256);
  ctx.scale(0.045, 0.045);
  drawGoods(n, 'can', goods[0], goods[1 % goods.length], 0.09);
  ctx.restore();
  ctx.save();
  ctx.translate(0.142, -0.02);
  ctx.rotate(-Math.PI / 2);
  ctx.scale(0.045, 0.045);
  drawGoods(n, 'bottle', goods[1 % goods.length], goods[0], 0.09);
  ctx.restore();
}

function drawBicycle(n: Night, color: string) {
  const { ctx, dark, steel, pale, gold, px } = n;
  const [a, b]: Dot[] = [[-0.12, -0.085], [0.13, -0.085]];
  const w = Math.max(0.011, px * 1.2);
  for (const [x, y] of [a, b]) {
    stroke(ctx, dark, w * 2, disc(x, y, 0.078));
    stroke(ctx, steel, w * 0.7, disc(x, y, 0.077));
    if (px < 0.0035) stroke(ctx, lerpColor(steel, dark, 0.3), Math.max(0.0022, px * 0.7), (c) => {
      for (let i = 0; i < 6; i++) {
        const t = (i / 6) * Math.PI;
        c.moveTo(x - Math.cos(t) * 0.075, y - Math.sin(t) * 0.075);
        c.lineTo(x + Math.cos(t) * 0.075, y + Math.sin(t) * 0.075);
      }
    });
  }
  const seat: Dot = [-0.045, -0.2];
  const crank: Dot = [0, -0.085];
  const head: Dot = [0.095, -0.205];
  const frame = all(line([a, crank, seat, a]), line([crank, head]), line([[mix(seat[0], crank[0], 0.25), mix(seat[1], crank[1], 0.25)], [head[0] - 0.003, head[1] + 0.02]]), line([b, [0.088, -0.24]]), line([seat, [-0.056, -0.225]]));
  stroke(ctx, dark, w * 2.3, frame);
  stroke(ctx, color, w * 1.25, frame);
  stroke(ctx, dark, w * 1.5, (c) => {
    c.moveTo(0.088, -0.24);
    c.quadraticCurveTo(0.11, -0.26, 0.065, -0.262);
  });
  fill(ctx, dark, rect(-0.092, -0.24, 0.066, 0.02, 0.01));
  const basket = line([[0.108, -0.24], [0.196, -0.24], [0.182, -0.165], [0.12, -0.165]], true);
  fill(ctx, gold, basket);
  stroke(ctx, dark, w, basket);
  fill(ctx, dark, disc(crank[0], crank[1], 0.019));
  fill(ctx, pale, disc(0.104, -0.145, 0.013));
}
const all = (...traces: Trace[]): Trace => (ctx) => traces.forEach((trace) => trace(ctx));

function drawCrates(n: Night, color: string, trim: string) {
  const { ctx, dark, goods, edge } = n;
  for (const [x, y, tone, count] of [[-0.02, 0, color, 4], [0.012, -0.115, trim, 3]] as const) {
    for (let i = 0; i < 4; i++) {
      if (i >= count) continue;
      ctx.save();
      ctx.translate(x - 0.069 + i * 0.046, y - 0.055);
      ctx.scale(0.045, 0.062);
      drawGoods(n, 'bottle', goods[wrapIndex(i + count, goods.length)], goods[wrapIndex(i + 1 + count, goods.length)], 0.09);
      ctx.restore();
    }
    const crate = rect(x - 0.1, y - 0.085, 0.2, 0.085, 0.008);
    fill(ctx, tone, crate);
    stroke(ctx, dark, edge, crate);
    fill(ctx, dark, rect(x - 0.03, y - 0.066, 0.06, 0.018, 0.009));
    fill(ctx, lerpColor(tone, dark, 0.35), rect(x - 0.1 + edge / 2, y - 0.03, 0.2 - edge, 0.01));
  }
}

function drawLamp(n: Night, high: number) {
  const { ctx, dark, steel, pale, gold, glow, edge } = n;
  fill(ctx, withAlpha(lerpColor(gold, pale, 0.5), 0.08 + glow * 0.17), line([[-0.035, -high + 0.03], [0.035, -high + 0.03], [0.19, 0.02], [-0.19, 0.02]], true));
  fill(ctx, withAlpha(lerpColor(gold, pale, 0.5), 0.12 + glow * 0.25), (c) => c.ellipse(0, 0.02, 0.19, 0.035, 0, 0, TAU));
  stroke(ctx, dark, 0.022 + edge, line([[0.09, 0], [0.09, -high + 0.02]]));
  stroke(ctx, steel, 0.018, line([[0.09, 0], [0.09, -high + 0.02]]));
  stroke(ctx, dark, 0.016 + edge, (c) => {
    c.moveTo(0.09, -high + 0.05);
    c.quadraticCurveTo(0.09, -high - 0.03, 0, -high - 0.02);
  });
  const shade: Trace = (c) => {
    c.moveTo(-0.055, -high + 0.02);
    c.quadraticCurveTo(-0.04, -high - 0.04, 0, -high - 0.04);
    c.quadraticCurveTo(0.04, -high - 0.04, 0.055, -high + 0.02);
    c.closePath();
  };
  fill(ctx, steel, shade);
  stroke(ctx, dark, edge, shade);
  fill(ctx, lerpColor(gold, pale, 0.6), (c) => c.ellipse(0, -high + 0.022, 0.04, 0.016, 0, 0, TAU));
}

/** Someone seen from behind, in front of a lit window. */
function drawVisitor(n: Night, who: number, color: string, trim: string) {
  const { ctx, dark, pale, gold, edge, px } = n;
  const w = Math.max(edge, px);
  const part = (tone: string, trace: Trace) => {
    fill(ctx, tone, trace);
    stroke(ctx, dark, w, trace);
  };
  if (who < 0.42) {
    // A child in a raincoat who reaches for a button
    for (const s of [-1, 1]) part(trim, rect(s * 0.028 - 0.021, -0.062, 0.042, 0.062, 0.012));
    stroke(ctx, dark, 0.034 + w * 1.6, line([[0.045, -0.165], [0.105, -0.225]]));
    stroke(ctx, color, 0.034, line([[0.045, -0.165], [0.105, -0.225]]));
    fill(ctx, dark, disc(0.115, -0.235, 0.014));
    part(color, (c) => {
      c.moveTo(-0.082, -0.05);
      c.quadraticCurveTo(-0.075, -0.17, -0.036, -0.2);
      c.lineTo(0.036, -0.2);
      c.quadraticCurveTo(0.075, -0.17, 0.082, -0.05);
      c.closePath();
    });
    part(trim, rect(-0.042, -0.168, 0.084, 0.085, 0.018));
    fill(ctx, pale, rect(-0.022, -0.128, 0.044, 0.026, 0.005));
    part(color, (c) => {
      c.moveTo(-0.062, -0.2);
      c.bezierCurveTo(-0.075, -0.29, -0.02, -0.3, 0.004, -0.325);
      c.bezierCurveTo(0.022, -0.29, 0.075, -0.29, 0.062, -0.2);
      c.quadraticCurveTo(0, -0.172, -0.062, -0.2);
      c.closePath();
    });
  } else if (who < 0.75) {
    // A tall person in a long coat and a hat
    for (const s of [-1, 1]) part(dark, rect(s * 0.026 - 0.018, -0.12, 0.036, 0.12, 0.008));
    part(trim, rect(0.066, -0.17, 0.088, 0.066, 0.008));
    stroke(ctx, dark, w * 1.2, (c) => c.arc(0.11, -0.17, 0.018, Math.PI, 0));
    part(color, (c) => {
      c.moveTo(-0.076, -0.085);
      c.lineTo(-0.066, -0.29);
      c.quadraticCurveTo(-0.055, -0.325, 0, -0.33);
      c.quadraticCurveTo(0.055, -0.325, 0.066, -0.29);
      c.lineTo(0.076, -0.085);
      c.closePath();
    });
    stroke(ctx, dark, w, line([[0, -0.085], [0, -0.17]]));
    stroke(ctx, dark, 0.012, line([[-0.068, -0.2], [0.068, -0.2]]));
    part(dark, disc(0, -0.358, 0.037));
    part(trim, (c) => {
      c.moveTo(-0.068, -0.37);
      c.quadraticCurveTo(-0.036, -0.375, -0.036, -0.4);
      c.quadraticCurveTo(-0.032, -0.432, 0, -0.426);
      c.quadraticCurveTo(0.032, -0.432, 0.036, -0.4);
      c.quadraticCurveTo(0.036, -0.375, 0.068, -0.37);
      c.quadraticCurveTo(0, -0.35, -0.068, -0.37);
      c.closePath();
    });
  } else {
    // A ghost with a coin
    fill(ctx, withAlpha(pale, 0.22), (c) => c.ellipse(0, 0.0, 0.07, 0.014, 0, 0, TAU));
    part(pale, (c) => {
      c.moveTo(-0.07, -0.045);
      c.bezierCurveTo(-0.09, -0.15, -0.075, -0.26, 0, -0.26);
      c.bezierCurveTo(0.075, -0.26, 0.09, -0.15, 0.07, -0.045);
      c.quadraticCurveTo(0.05, -0.085, 0.024, -0.045);
      c.quadraticCurveTo(0, -0.085, -0.024, -0.045);
      c.quadraticCurveTo(-0.05, -0.085, -0.07, -0.045);
      c.closePath();
    });
    for (const s of [-1, 1]) {
      fill(ctx, dark, (c) => c.ellipse(s * 0.024, -0.185, 0.0095, 0.015, 0, 0, TAU));
      fill(ctx, withAlpha(n.hot, 0.6), disc(s * 0.045, -0.155, 0.011));
    }
    fill(ctx, dark, (c) => c.ellipse(0, -0.148, 0.01, 0.013, 0, 0, TAU));
    part(gold, disc(0.1, -0.155, 0.019));
  }
}

// ── The street: one row is 1 high, its middle on y = 0 ──────────────────────

const FLOOR = 0.285;
const CELL = 1.06;

type Slot = { kind: 'machine'; wide: number } | { kind: 'thing'; wide: number };
const M = (wide: number): Slot => ({ kind: 'machine', wide });
const T = (wide: number): Slot => ({ kind: 'thing', wide });
const CELLS: Slot[][] = [
  [M(0.36), M(0.3), T(0.28)],
  [M(0.42), T(0.24), M(0.28)],
  [T(0.26), M(0.32), M(0.36)],
  [M(0.3), M(0.3), M(0.34)],
  [M(0.42), T(0.5)],
];

// scheme-mode: semantic — the darkest colour as the night, the others as machines and goods, the lightest as light
export const vendingMachineNight: PatternGenerator = {
  name: 'vending-machine-night',
  displayName: 'Vending Machine Night',
  description:
    'A quiet Japanese street at night lit by vending machines full of cans, bottles, ice cream, noodles, umbrellas, goldfish and tiny ghosts. Light on wet ground, a cat, a bench, a bicycle, a bin, wires and the moon. City, manga, neon.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const machineSize = getParam(options, paramDefs, 'machineSize');
    const stock = getParam(options, paramDefs, 'stock');
    const glowLevel = getParam(options, paramDefs, 'glow');
    const granularity = getParam(options, paramDefs, 'granularity');

    const scene = rolls(rand, 5);
    const place = forkPlaces(rand);

    // ── Colours: a night in every palette ──
    const light = (color: string) => contrastRatio(color, '#000000');
    const seen = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = seen.length > 0 ? seen : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const sorted = [bg, ...pool].sort((p, q) => light(p) - light(q));
    const pale = lerpColor(sorted[sorted.length - 1], '#ffffff', 0.4);
    const rich = pool.length > 2;
    const only = pool[0];
    const strong = pool.filter((color) => {
      const channels = hexToRgb(color);
      return Math.max(...channels) - Math.min(...channels) >= 60;
    });
    const blue = rich ? nearestHue(strong.length > 0 ? strong : pool, 230) : only;
    let sky = lerpColor(sorted[0], blue, 0.4);
    for (let i = 0; i < 12 && contrastRatio(sky, pale) < 10; i++) sky = lerpColor(sky, '#000000', 0.16);
    const dark = lerpColor(sky, '#000000', 0.55);
    const bright = pool.filter((color) => contrastRatio(color, sky) >= 1.7);
    const coats = rich && bright.length > 1 ? bright : [lerpColor(only, pale, 0.18), lerpColor(only, pale, 0.42), lerpColor(only, pale, 0.66)].map((color) => (contrastRatio(color, sky) < 1.7 ? lerpColor(color, pale, 0.35) : color));
    const gold = rich ? nearestHue(coats, 45) : coats[2];
    const hot = rich ? nearestHue(withoutColor(coats, gold), 2) : coats[0];
    const lamp = lerpColor(pale, gold, 0.14);
    const clear = [...pool, ...coats].filter((color, i, list) => list.indexOf(color) === i && contrastRatio(color, lamp) >= 1.45);
    const goods = clear.length > 1 ? clear : [lerpColor(only, dark, 0.2), lerpColor(only, dark, 0.5)];

    const unit = Math.min(width, height) / granularity;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const px = 1 / unit;
    const haze = lerpColor(blue, pale, contrastRatio(blue, pale) > 3 ? 0.4 : 0.1);
    const night: Night = {
      ctx,
      sky,
      dusk: lerpColor(sky, haze, mix(0.2, 0.32, scene[0])),
      far: lerpColor(sky, haze, 0.24),
      near: lerpColor(sky, haze, 0.11),
      ground: lerpColor(sky, haze, 0.34),
      shine: lerpColor(sky, haze, 0.6),
      pale,
      dark,
      gold,
      hot,
      steel: lerpColor(pale, sky, 0.42),
      coats,
      goods,
      glow: glowLevel,
      stock,
      edge: Math.max(0.0055, px * 0.95),
      px,
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const cell = CELL * mix(1, machineSize, 0.85);
    for (let row = Math.floor(-halfH - 0.5); row <= Math.ceil(halfH + 0.5); row++) {
      if (Math.abs(row) > halfH + 0.52) continue;
      const own = rolls(place(1, row), 6);
      const cellOf = (c: number) => {
        const roll = rolls(place(5, row, c), 24);
        const slots = CELLS[wrapIndex(c * 2 + Math.floor(own[2] * 5) + (roll[0] < 0.35 ? 1 : 0), CELLS.length)];
        const wides = slots.map(({ kind, wide }) => wide * (kind === 'machine' ? machineSize : 1));
        const gap = (cell - wides.reduce((sum, wide) => sum + wide, 0)) / slots.length;
        const middles = wides.map((wide, i) => wides.slice(0, i).reduce((sum, w) => sum + w + gap, gap / 2) + wide / 2);
        return { roll, slots, wides, middles };
      };
      // Some machine always stands near the middle of the picture.
      const { slots: firstSlots, middles: firstMiddles } = cellOf(0);
      const shift = (own[0] - 0.5) * 0.3 - pick(firstMiddles.filter((_, i) => firstSlots[i].kind === 'machine'), own[4]);
      const [x0, x1] = [-halfW - 0.02, halfW + 0.02];
      ctx.save();
      ctx.translate(0, row);
      ctx.beginPath();
      ctx.rect(x0, -0.5 - px, x1 - x0, 1 + px * 2);
      ctx.clip();
      const bar = (y: number, high: number, color: string) => {
        ctx.fillStyle = color;
        ctx.fillRect(x0, y, x1 - x0, high);
      };

      // ── Sky in flat bands, with stars and a moon ──
      bar(-0.52, 1.04, sky);
      [0.3, 0.6, 1].forEach((t, i) => bar(-0.3 + i * 0.13, 0.6, lerpColor(sky, night.dusk, t)));
      const first = Math.floor((x0 - shift) / cell) - 1;
      const last = Math.ceil((x1 - shift) / cell) + 1;
      for (let c = first; c <= last; c++) {
        const roll = rolls(place(2, row, c), 20);
        const x = shift + c * cell;
        for (let i = 0; i < 8; i++) {
          const [u, v] = [(roll[i] + i * 0.31) % 1, roll[i + 8]];
          fill(ctx, i % 3 ? lerpColor(sky, pale, 0.65) : gold, disc(x + u * cell, -0.49 + v * 0.26, Math.max(0.0032 + (i % 3) * 0.0012, px * 0.6)));
        }
        if (wrapIndex(c + Math.floor(own[1] * 2), 2) === 0) {
          const [mx, my, r] = [x + roll[16] * cell, -0.385 + roll[17] * 0.05, 0.062];
          for (let i = 3; i >= 1; i--) fill(ctx, withAlpha(lamp, 0.05 + glowLevel * 0.05), disc(mx, my, r + i * 0.022));
          fill(ctx, lamp, disc(mx, my, r));
          for (const [u, v, s] of [[-0.35, -0.2, 0.2], [0.3, 0.25, 0.26], [0.1, -0.5, 0.13]]) fill(ctx, lerpColor(lamp, sky, 0.14), disc(mx + u * r, my + v * r, s * r));
        }
      }

      // ── Houses, poles and wires ──
      for (let c = first; c <= last; c++) {
        const roll = rolls(place(3, row, c), 26);
        const x = shift + c * cell;
        for (const [layer, count] of [[0, 3], [1, 2]] as const) {
          for (let i = 0; i < count; i++) {
            const n = layer * 8 + i * 4;
            const wide = (cell / count) * mix(0.72, 1.08, roll[n]);
            const high = layer ? mix(0.34, 0.5, roll[n + 1]) : mix(0.5, 0.7, roll[n + 1]);
            const left = x + ((i + (layer ? 0.45 : 0.1)) * cell) / count;
            const top = FLOOR - high;
            const wall = layer ? night.near : night.far;
            fill(ctx, wall, roll[n + 2] < 0.5
              ? line([[left, FLOOR], [left, top + 0.04], [left - 0.02, top + 0.04], [left + wide / 2, top - 0.05], [left + wide + 0.02, top + 0.04], [left + wide, top + 0.04], [left + wide, FLOOR]], true)
              : line([[left, FLOOR], [left, top], [left + wide * 0.6, top], [left + wide * 0.6, top - 0.035], [left + wide * 0.85, top - 0.035], [left + wide * 0.85, top], [left + wide, top], [left + wide, FLOOR]], true));
            const [cols, rows] = [Math.max(1, Math.floor(wide / 0.085)), Math.floor((high - 0.06) / 0.085)];
            for (let a = 0; a < cols; a++) {
              for (let b = 0; b < rows; b++) {
                const lit = ((a * 7 + b * 5 + Math.floor(roll[n + 3] * 11)) % 11) < 2;
                fill(ctx, lit ? lerpColor(gold, sky, 0.35) : lerpColor(wall, pale, 0.06), rect(left + (a + 0.5) * (wide / cols) - 0.018, top + 0.055 + b * 0.085, 0.036, 0.044));
              }
            }
          }
        }
        // Pole with wires to the next one
        const poleAt = (n: number) => shift + n * cell + (rolls(place(4, row, n), 1)[0] * 0.3 + 0.35) * cell;
        const [here, there] = [poleAt(c), poleAt(c + 1)];
        const wood = lerpColor(sky, pale, 0.3);
        ctx.lineCap = 'butt';
        for (const [y, dip] of [[-0.44, 0.07], [-0.425, 0.095], [-0.375, 0.06]]) {
          stroke(ctx, wood, Math.max(0.0042, px * 0.8), (k) => {
            k.moveTo(here, y);
            k.quadraticCurveTo((here + there) / 2, y + dip * 2, there, y);
          });
        }
        ctx.fillStyle = wood;
        ctx.fillRect(here - 0.011, -0.485, 0.022, FLOOR + 0.485);
        ctx.fillRect(here - 0.075, -0.447, 0.15, 0.013);
        ctx.fillRect(here - 0.055, -0.38, 0.11, 0.011);
        fill(ctx, lerpColor(sky, pale, 0.4), rect(here + 0.014, -0.345, 0.045, 0.075, 0.01));
        ctx.lineCap = 'round';
      }

      // ── Wet ground ──
      bar(FLOOR, 0.23, night.ground);
      bar(FLOOR, 0.012, night.shine);
      bar(0.462, 0.012, night.shine);
      bar(0.474, 0.05, dark);

      // ── Machines, things and visitors ──
      const drawings: { x: number; wide: number; draw: () => void; halo?: () => void }[] = [];
      const front: (() => void)[] = [];
      for (let c = first; c <= last; c++) {
        const { roll, slots, wides, middles } = cellOf(c);
        slots.forEach((slot, i) => {
          const wide = wides[i];
          const middle = shift + c * cell + middles[i];
          if (Math.abs(middle) > halfW + 0.4) return;
          const key = c * 3 + i + row * 5 + Math.floor(scene[1] * 40);
          const r = roll.slice(1 + i * 7, 8 + i * 7);
          const body = coats[wrapIndex(key, coats.length)];
          const trim = pick(withoutColor(coats, body), r[0]);
          if (slot.kind === 'machine') {
            const machine: Machine = {
              wide: slot.wide,
              high: mix(0.56, 0.63, r[1]) + (slot.wide > 0.4 ? 0.015 : 0),
              body,
              trim,
              goods: GOODS[wrapIndex(key * 5 + (r[2] < 0.3 ? 1 : 0), GOODS.length)],
              top: r[3] < 0.42 ? 'plain' : r[3] < 0.62 ? 'arch' : r[3] < 0.82 ? 'awning' : 'ears',
            };
            const zoomed = (draw: () => void) => () => {
              ctx.save();
              ctx.translate(middle, FLOOR + 0.014);
              ctx.scale(machineSize, machineSize);
              draw();
              ctx.restore();
            };
            const kit = { ...night, px: px / machineSize, edge: night.edge / machineSize };
            drawings.push({
              x: middle,
              wide,
              halo: zoomed(() => {
                drawHalo(kit, machine);
                drawReflection(kit, machine, 0.165 / machineSize, r[4]);
              }),
              draw: zoomed(() => {
                drawMachine(kit, machine, place(6, row, c, i));
                if (r[5] < 0.22 && machine.top === 'plain') {
                  ctx.translate(machine.wide * 0.18, -machine.high);
                  drawCat(kit, coats[wrapIndex(key + 2, coats.length)], true);
                }
              }),
            });
            if (r[5] > 0.55) {
              front.push(() => {
                ctx.save();
                ctx.translate(middle + (r[4] - 0.5) * wide * 0.7, FLOOR + 0.1);
                fill(ctx, withAlpha(dark, 0.4), (k) => k.ellipse(0, 0.002, 0.085, 0.014, 0, 0, TAU));
                if (r[6] < 0.3) drawCat(night, coats[wrapIndex(key + 1, coats.length)], false);
                else drawVisitor(night, (r[6] - 0.3) / 0.7, coats[wrapIndex(key + 1, coats.length)], coats[wrapIndex(key + 2, coats.length)]);
                ctx.restore();
              });
            }
          } else {
            const at = (draw: () => void) => () => {
              ctx.save();
              ctx.translate(middle, FLOOR + 0.05);
              fill(ctx, withAlpha(dark, 0.35), (k) => k.ellipse(0, 0.004, slot.wide * 0.46, 0.014, 0, 0, TAU));
              draw();
              ctx.restore();
            };
            const bench = slot.wide > 0.4;
            drawings.push({
              x: middle,
              wide,
              draw: at(() => {
                if (bench) {
                  drawBench(night, body);
                  ctx.translate((r[1] - 0.5) * 0.14, -0.102);
                  drawCat(night, trim, r[2] < 0.6);
                } else {
                  const things = [() => drawBicycle(night, body), () => drawBin(night, body, trim), () => drawLamp(night, 0.6), () => drawCrates(night, body, trim)];
                  things[wrapIndex(c + Math.floor(own[3] * 4), things.length)]();
                }
              }),
            });
          }
        });
      }
      for (const { halo } of drawings) halo?.();
      for (const { draw } of drawings) draw();
      for (const draw of front) draw();
      ctx.restore();
    }
    ctx.restore();
  },
};
