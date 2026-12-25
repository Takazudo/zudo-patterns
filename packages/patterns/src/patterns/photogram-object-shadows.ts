import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, tossLayout, type Rand, type TossItem } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'objectSize', label: 'Object Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'blur', label: 'Soft Edges', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'overlap', label: 'Overlap', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = (ctx: Ctx) => void;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const wrap = (n: number, length: number) => ((n % length) + length) % length;
const luminance = (color: string) => contrastRatio(color, '#000000');

// ── Colours ─────────────────────────────────────────────────────────────────

/** k black, w white, r red, o orange, y yellow, g green, e deep green, b blue, s sky, p pink, v violet, n brown. */
type Role = 'k' | 'w' | 'r' | 'o' | 'y' | 'g' | 'e' | 'b' | 's' | 'p' | 'v' | 'n';

/** Wished hue, and how deep the colour is when a palette has only tints to offer. */
const ROLES: readonly [Role, number, number][] = [
  ['r', 4, 0.6],
  ['y', 46, 0.18],
  ['g', 140, 0.5],
  ['b', 215, 0.74],
  ['o', 28, 0.36],
  ['p', 335, 0.28],
  ['v', 280, 0.62],
  ['s', 195, 0.22],
  ['e', 150, 0.8],
  ['n', 24, 0.76],
];

function far(a: string, b: string): number {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** Degrees between a colour and a hue; a grey is far from all of them. */
function hueGap(color: string, hue: number): number {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return s < 15 ? 180 : Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue));
}

/** The same hue at the lightness of a pastel, without going grey. */
function paler(color: string): string {
  const { h, s, l } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s, Math.max(l, 74)));
}

function dyes(all: readonly string[], light: string, dark: string): Record<Role, string> {
  // A blue black counts as black, not as the palette's blue.
  const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
  const strongest = Math.max(...all.map(chroma));
  const vivid = all.filter((color) => chroma(color) >= Math.max(28, strongest * 0.3));
  const pool = vivid.length > 0 ? vivid : all;
  const colors: Partial<Record<Role, string>> = { k: lerpColor(dark, light, 0.05), w: lerpColor(light, dark, 0.03) };
  let unused = pool;
  for (const [role, hue, depth] of ROLES) {
    const [any, own] = [nearestHue(pool, hue), nearestHue(unused, hue)];
    const near = hueGap(own, hue) < 45 ? own : any;
    const others = unused.filter((color) => color !== near);
    unused = others.length > 0 ? others : pool;
    let color = lerpColor(near, lerpColor(light, dark, depth), hueGap(near, hue) < 45 ? 0 : 0.65);
    // Orange may be mixed from red and yellow.
    if (role === 'o' && hueGap(own, hue) >= 45 && colors.r && colors.y) color = lerpColor(colors.r, colors.y, 0.5);
    if (role === 'n' || role === 'e') color = lerpColor(color, dark, 0.45);
    if (role === 's' || role === 'p') color = paler(color);
    const taken = Object.values(colors);
    for (let i = 0; i < 4 && taken.some((other) => far(other, color) < 42); i++) {
      color = lerpColor(color, depth < 0.5 ? light : dark, 0.22);
    }
    colors[role] = color;
  }
  return colors as Record<Role, string>;
}

// ── Light and shadow ────────────────────────────────────────────────────────

interface Print {
  ctx: Ctx;
  /** Paper that no light reached. */
  pale: string;
  /** Tint of leaves and glass. */
  tint: string;
  dark: string;
  blur: number;
  /** Screen pixels per unit of an object. */
  px: number;
  /** Where the light comes from, seen from the turned object. */
  lean: Dot;
}
interface Lay {
  /** How much light it holds back. */
  alpha?: number;
  /** Distance from the paper, 0 to 1. */
  lift?: number;
  tint?: boolean;
  /** Overlapping outlines are holes. */
  holes?: boolean;
}
/** Runs `draw` once for each step of the half shadow, from the widest to the narrowest. */
function halo({ ctx, blur, px, lean, pale, tint }: Print, lift: number, alpha: number, tinted: boolean, draw: (soft: number) => void) {
  const soft = 0.17 * lift * (0.12 + blur);
  if (soft * px < 0.7) return;
  const steps = Math.max(4, Math.min(10, Math.ceil((soft * px) / 2)));
  ctx.strokeStyle = withAlpha(tinted ? tint : pale, (alpha * 0.62) / steps);
  ctx.save();
  ctx.translate(lean[0] * soft * 0.7, lean[1] * soft * 0.7);
  for (let k = steps; k > 0; k--) draw((2 * soft * k) / steps);
  ctx.restore();
}
function area(print: Print, trace: Trace, { alpha = 0.88, lift = 0, tint = false, holes = false }: Lay = {}) {
  const { ctx } = print;
  ctx.lineJoin = 'round';
  halo(print, lift, alpha, tint, (soft) => {
    ctx.lineWidth = soft;
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  });
  ctx.fillStyle = withAlpha(tint ? print.tint : print.pale, alpha * (1 - 0.18 * lift));
  ctx.beginPath();
  trace(ctx);
  ctx.fill(holes ? 'evenodd' : 'nonzero');
}
function line(print: Print, wide: number, trace: Trace, { alpha = 0.88, lift = 0, tint = false }: Lay = {}) {
  const { ctx, px } = print;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  halo(print, lift, alpha, tint, (soft) => {
    ctx.lineWidth = wide + soft;
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  });
  ctx.strokeStyle = withAlpha(tint ? print.tint : print.pale, alpha * (1 - 0.2 * lift));
  ctx.lineWidth = Math.max(wide * (1 - 0.25 * lift), 0.9 / px);
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}
const ellipse =
  (x: number, y: number, rx: number, ry = rx): Trace =>
  (ctx) => {
    ctx.moveTo(x + rx, y);
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  };
const all =
  (...traces: Trace[]): Trace =>
  (ctx) =>
    traces.forEach((trace) => trace(ctx));
const polygon =
  (points: readonly Dot[]): Trace =>
  (ctx) => {
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  };
const smooth =
  (points: readonly Dot[]): Trace =>
  (ctx) => {
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length - 1; i++) {
      const [[x, y], [nx, ny]] = [points[i], points[i + 1]];
      const end: Dot = i === points.length - 2 ? [nx, ny] : [(x + nx) / 2, (y + ny) / 2];
      ctx.quadraticCurveTo(x, y, ...end);
    }
  };

/** Path data with absolute M, L, Q, C and Z. */
function pathOf(data: string): Trace {
  const steps = [...data.matchAll(/([MLQCZ])([^MLQCZ]*)/g)].map(([, name, rest]) => ({ name, at: (rest.match(/-?[\d.]+/g) ?? []).map(Number) }));
  return (ctx) => {
    for (const { name, at } of steps) {
      if (name === 'M') ctx.moveTo(at[0], at[1]);
      else if (name === 'L') ctx.lineTo(at[0], at[1]);
      else if (name === 'Q') ctx.quadraticCurveTo(at[0], at[1], at[2], at[3]);
      else if (name === 'C') ctx.bezierCurveTo(at[0], at[1], at[2], at[3], at[4], at[5]);
      else ctx.closePath();
    }
  };
}

// ── Objects inside a circle of radius 1 ─────────────────────────────────────

type Thing = (print: Print, rand: Rand) => void;

const key: Thing = (print) => {
  line(print, 0.13, all(ellipse(-0.17, -0.62, 0.17), ellipse(0.17, -0.62, 0.17), ellipse(0, -0.84, 0.15)), { lift: 0.6 });
  line(print, 0.12, pathOf('M0 -0.44 L0 0.92'));
  line(print, 0.2, pathOf('M0 -0.38 L0 -0.3'));
  area(print, polygon([[0.03, 0.56], [0.36, 0.56], [0.36, 0.66], [0.26, 0.66], [0.26, 0.72], [0.36, 0.72], [0.36, 0.86], [0.03, 0.86]]));
};
const scissors: Thing = (print, rand) => {
  const open = mix(0.12, 0.26, rand());
  const { ctx, lean } = print;
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.rotate(side * open);
    ctx.scale(side, 1);
    const turned: Print = { ...print, lean: [lean[0] * side, lean[1]] };
    area(turned, pathOf('M-0.1 0.1 L-0.07 -0.9 Q-0.02 -1 0.02 -0.92 L0.1 0.08 L0.04 0.24 L-0.08 0.22 Z'), { alpha: 0.82 });
    line(turned, 0.11, pathOf('M0 0.16 C-0.04 0.3 -0.12 0.34 -0.13 0.44'), { lift: 0.55 });
    line(turned, 0.11, ellipse(-0.18, 0.68, 0.19, 0.25), { lift: 0.85 });
    ctx.restore();
  }
  ctx.fillStyle = withAlpha(print.dark, 0.75);
  ctx.beginPath();
  ctx.arc(0, 0.04, 0.045, 0, TAU);
  ctx.fill();
};
const feather: Thing = (print, rand) => {
  const bend = mix(-0.16, 0.16, rand());
  const spine = (t: number): Dot => [bend * Math.sin(t * Math.PI) * 1.4, mix(1, -0.98, t)];
  const breadth = (t: number) => 0.31 * Math.sin(Math.min(1, Math.max(0, (t - 0.2) / 0.8)) ** 0.75 * Math.PI) ** 0.7;
  const splits = [0.42 + rand() * 0.1, 0.68 + rand() * 0.1];
  const vane = (side: number): Dot[] => {
    const points: Dot[] = [spine(0.2)];
    for (let i = 0; i <= 32; i++) {
      const t = 0.2 + (i / 32) * 0.8;
      const [x, y] = spine(t);
      const cut = splits.some((at) => Math.abs(t - at) < 0.02) && side > 0 ? 0.45 : 1;
      points.push([x + side * breadth(t) * cut, y - 0.11 * breadth(t) * 3 * (1 - t)]);
    }
    points.push(spine(1));
    for (let i = 8; i > 1; i--) points.push(spine(0.2 + (i / 8) * 0.8));
    return points;
  };
  area(print, all(polygon(vane(-1)), polygon(vane(1))), { alpha: 0.42, lift: 0.7 });
  const barbs: Trace = (ctx) => {
    for (let i = 0; i < 46; i++) {
      const t = 0.21 + (i / 46) * 0.76;
      const [x, y] = spine(t);
      for (const side of [-1, 1]) {
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + side * breadth(t) * 0.6, y - 0.05, x + side * breadth(t) * 0.97, y - 0.13);
      }
    }
  };
  line(print, 0.008, barbs, { alpha: 0.42 });
  line(print, 0.012, (ctx) => {
    for (let i = 0; i < 14; i++) {
      const [x, y] = spine(0.1 + i * 0.008);
      const side = i % 2 ? 1 : -1;
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + side * 0.12, y + 0.02, x + side * (0.14 + (i % 5) * 0.022), y - 0.08 + (i % 3) * 0.05);
    }
  }, { alpha: 0.5, lift: 0.5 });
  line(print, 0.034, smooth([0, 0.2, 0.4, 0.6, 0.8, 1].map(spine)));
};
const spectacles: Thing = (print) => {
  for (const x of [-0.5, 0.5]) {
    area(print, ellipse(x, 0.08, 0.37, 0.33), { alpha: 0.2, tint: true });
    area(print, ellipse(x + 0.05, 0.12, 0.17, 0.13), { alpha: 0.24, lift: 1 });
  }
  line(print, 0.05, pathOf('M-0.86 -0.02 C-0.98 -0.3 -0.3 -0.44 0.5 -0.36 C0.7 -0.34 0.8 -0.34 0.84 -0.28'), { alpha: 0.6, lift: 0.8 });
  line(print, 0.05, pathOf('M0.86 -0.02 C0.98 -0.26 0.3 -0.32 -0.5 -0.25 C-0.7 -0.24 -0.8 -0.2 -0.84 -0.14'), { alpha: 0.6, lift: 0.6 });
  line(print, 0.075, all(ellipse(-0.5, 0.08, 0.38, 0.34), ellipse(0.5, 0.08, 0.38, 0.34)), { lift: 0.25 });
  line(print, 0.075, pathOf('M-0.13 0 Q0 -0.1 0.13 0'), { lift: 0.5 });
};
const comb: Thing = (print) => {
  area(print, pathOf('M-0.95 -0.3 C-0.6 -0.42 0.6 -0.42 0.95 -0.3 L0.95 -0.08 L-0.95 -0.08 Z'), { lift: 0.3 });
  const teeth: Trace = (ctx) => {
    for (let i = 0; i < 24; i++) {
      const x = -0.93 + i * 0.0775;
      const w = i < 14 ? 0.03 : 0.045;
      if (i >= 14 && i % 2) continue;
      ctx.moveTo(x, -0.1);
      ctx.lineTo(x + w, -0.1);
      ctx.lineTo(x + w * 0.75, 0.36);
      ctx.lineTo(x + w * 0.25, 0.36);
      ctx.closePath();
    }
  };
  area(print, teeth);
};
const fern: Thing = (print, rand) => {
  const bend = mix(-0.3, 0.3, rand());
  const spine = (t: number): Dot => [bend * t * t, mix(1, -0.95, t)];
  const leaflets =
    (from: number, to: number): Trace =>
    (ctx) => {
      for (let i = 0; i < 19; i++) {
        const t = 0.16 + (i / 19) * 0.84;
        if (t < from || t >= to) continue;
        const [x, y] = spine(t);
        const long = 0.5 * Math.sin((0.2 + 0.8 * (1 - t)) * Math.PI) ** 0.8 * (1.05 - 0.3 * t) + 0.02;
        for (const side of [-1, 1]) {
          const [ex, ey] = [side * long, -long * 0.42];
          const [nx, ny] = [long * 0.1 * side, long * 0.2];
          ctx.moveTo(x, y + 0.02);
          // Toothed edge
          for (let k = 1; k <= 5; k++) {
            const u = k / 5;
            ctx.lineTo(x + ex * (u - 0.14) + nx * (1 - u) * 1.5, y + ey * (u - 0.14) + ny * (1 - u) * 1.3 + 0.012);
            ctx.lineTo(x + ex * u, y + ey * u + ny * (1 - u) * 0.55);
          }
          for (let k = 4; k >= 0; k--) {
            const u = k / 5;
            ctx.lineTo(x + ex * (u + 0.06) - nx * (1 - u), y + ey * (u + 0.06) - ny * (1 - u) * 1.1);
            ctx.lineTo(x + ex * u, y + ey * u - ny * (1 - u) * 0.4);
          }
          ctx.closePath();
        }
      }
    };
  area(print, leaflets(0, 0.55), { alpha: 0.66, tint: true });
  area(print, leaflets(0.55, 1), { alpha: 0.62, lift: 0.55, tint: true });
  line(print, 0.026, smooth([0, 0.25, 0.5, 0.75, 1].map(spine)), { alpha: 0.7 });
};
const lace: Thing = (print) => {
  const around =
    (count: number, r: number, trace: (ctx: Ctx, angle: number) => void): Trace =>
    (ctx) => {
      for (let i = 0; i < count; i++) trace(ctx, (i / count) * TAU + r);
    };
  const at = (angle: number, r: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r];
  area(print, all(...[0.98, 0.5].map((r) => ellipse(0, 0, r))), { alpha: 0.16 });
  line(print, 0.03, all(ellipse(0, 0, 0.12), ellipse(0, 0, 0.5), ellipse(0, 0, 0.55), ellipse(0, 0, 0.76), ellipse(0, 0, 0.8)));
  line(print, 0.026, around(10, 0, (ctx, angle) => {
    const [l, r, tip] = [at(angle - 0.26, 0.33), at(angle + 0.26, 0.33), at(angle, 0.49)];
    ctx.moveTo(...at(angle, 0.12));
    ctx.quadraticCurveTo(...l, ...tip);
    ctx.quadraticCurveTo(...r, ...at(angle, 0.12));
  }));
  area(print, around(10, 0, (ctx, angle) => ellipse(...at(angle, 0.32), 0.035)(ctx)));
  line(print, 0.016, around(36, 0, (ctx, angle) => {
    ctx.moveTo(...at(angle, 0.55));
    ctx.lineTo(...at(angle + 0.17, 0.76));
    ctx.moveTo(...at(angle, 0.55));
    ctx.lineTo(...at(angle - 0.17, 0.76));
  }));
  line(print, 0.03, around(20, 0, (ctx, angle) => {
    const [a, b] = [at(angle - 0.157, 0.8), at(angle + 0.157, 0.8)];
    ctx.moveTo(...a);
    ctx.bezierCurveTo(...at(angle - 0.2, 1.03), ...at(angle + 0.2, 1.03), ...b);
  }));
  area(print, around(20, 0, (ctx, angle) => ellipse(...at(angle, 0.88), 0.038)(ctx)));
};
const bulb: Thing = (print) => {
  const glass = pathOf('M-0.24 0.42 C-0.26 0.2 -0.62 0.06 -0.62 -0.36 C-0.62 -0.74 -0.34 -0.98 0 -0.98 C0.34 -0.98 0.62 -0.74 0.62 -0.36 C0.62 0.06 0.26 0.2 0.24 0.42 Z');
  area(print, glass, { alpha: 0.24, lift: 0.5, tint: true });
  line(print, 0.045, glass, { alpha: 0.66, lift: 0.15 });
  area(print, pathOf('M-0.48 -0.3 C-0.5 -0.64 -0.28 -0.84 -0.02 -0.86 C-0.28 -0.74 -0.38 -0.56 -0.36 -0.28 C-0.36 -0.12 -0.46 -0.12 -0.48 -0.3 Z'), { alpha: 0.5, lift: 0.5 });
  line(print, 0.025, pathOf('M-0.07 0.4 L-0.07 0.1 L-0.22 -0.26 M0.07 0.4 L0.07 0.1 L0.22 -0.26 M-0.09 0.1 L0.09 0.1'));
  line(print, 0.02, pathOf('M-0.22 -0.26 L-0.17 -0.36 L-0.11 -0.26 L-0.055 -0.36 L0 -0.26 L0.055 -0.36 L0.11 -0.26 L0.17 -0.36 L0.22 -0.26'));
  area(print, pathOf('M-0.24 0.42 L0.24 0.42 L0.24 0.8 L0.12 0.92 L-0.12 0.92 L-0.24 0.8 Z'), { alpha: 0.72 });
  line(print, 0.06, pathOf('M-0.26 0.5 L0.26 0.46 M-0.26 0.62 L0.26 0.58 M-0.26 0.74 L0.26 0.7'), { alpha: 0.7 });
};
const tumbler: Thing = (print) => {
  const wall = pathOf('M-0.5 -0.86 L-0.34 0.84 L0.34 0.84 L0.5 -0.86 Z');
  area(print, pathOf('M0.3 -0.6 C0.9 -0.5 1 0.2 0.66 0.9 C0.6 0.4 0.5 0 0.3 -0.6 Z'), { alpha: 0.16, lift: 1, tint: true });
  area(print, wall, { alpha: 0.22, lift: 0.4, tint: true });
  line(print, 0.04, wall, { alpha: 0.62 });
  area(print, pathOf('M-0.36 0.56 L-0.34 0.84 L0.34 0.84 L0.36 0.56 Q0 0.68 -0.36 0.56 Z'), { alpha: 0.6 });
  line(print, 0.04, ellipse(0, -0.86, 0.5, 0.11), { lift: 0.5 });
  line(print, 0.05, pathOf('M-0.33 -0.6 L-0.24 0.46 M-0.13 -0.56 L-0.09 0.5 M0.07 -0.56 L0.06 0.5 M0.27 -0.6 L0.21 0.46'), { alpha: 0.4, lift: 0.35 });
};
const spoon: Thing = (print) => {
  area(print, pathOf('M0 -0.98 C0.3 -0.98 0.34 -0.6 0.24 -0.38 C0.16 -0.22 0.07 -0.2 0.05 -0.08 L0.045 0.4 C0.05 0.6 0.13 0.76 0.12 0.9 C0.1 1 -0.1 1 -0.12 0.9 C-0.13 0.76 -0.05 0.6 -0.045 0.4 L-0.05 -0.08 C-0.07 -0.2 -0.16 -0.22 -0.24 -0.38 C-0.34 -0.6 -0.3 -0.98 0 -0.98 Z'), { lift: 0.35, alpha: 0.72 });
  area(print, ellipse(0.02, -0.62, 0.14, 0.24), { alpha: 0.4, lift: 0.8 });
};
const fork: Thing = (print) => {
  const tines: Trace = (ctx) => {
    for (const x of [-0.19, -0.065, 0.06, 0.185]) {
      ctx.moveTo(x - 0.035, -0.4);
      ctx.lineTo(x - 0.018, -0.98);
      ctx.lineTo(x + 0.018, -0.98);
      ctx.lineTo(x + 0.035, -0.4);
      ctx.closePath();
    }
  };
  area(print, tines, { lift: 0.5 });
  area(print, pathOf('M-0.23 -0.42 L0.23 -0.42 C0.23 -0.2 0.06 -0.2 0.05 -0.02 L0.045 0.4 C0.05 0.6 0.13 0.76 0.12 0.9 C0.1 1 -0.1 1 -0.12 0.9 C-0.13 0.76 -0.05 0.6 -0.045 0.4 L-0.05 -0.02 C-0.06 -0.2 -0.23 -0.2 -0.23 -0.42 Z'));
};
const leaf: Thing = (print, rand) => {
  const bend = mix(-0.12, 0.12, rand());
  const half = (t: number) => 0.5 * Math.sin(t ** 0.8 * Math.PI) ** 0.85;
  const spine = (t: number): Dot => [bend * Math.sin(t * Math.PI), mix(0.62, -0.96, t)];
  const edge: Dot[] = [];
  for (let i = 0; i <= 20; i++) edge.push([spine(i / 20)[0] + half(i / 20), spine(i / 20)[1]]);
  for (let i = 19; i > 0; i--) edge.push([spine(i / 20)[0] - half(i / 20), spine(i / 20)[1]]);
  area(print, polygon(edge), { alpha: 0.4, lift: 0.35, tint: true });
  line(print, 0.02, (ctx) => {
    for (let i = 1; i < 10; i++) {
      const t = i / 10.5;
      const [x, y] = spine(t);
      for (const side of [-1, 1]) {
        const to = Math.min(1, t + 0.16);
        const [ex, ey] = [spine(to)[0] + side * half(to) * 0.95, spine(to)[1]];
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(mix(x, ex, 0.5), mix(y, ey, 0.35), ex, ey);
      }
    }
  }, { alpha: 0.66 });
  line(print, 0.009, (ctx) => {
    for (let i = 0; i < 26; i++) {
      const t = 0.08 + (i / 26) * 0.84;
      const [x, y] = spine(t);
      const w = half(t) * 0.9;
      ctx.moveTo(x - w, y - 0.05);
      ctx.lineTo(x - w * 0.5, y + 0.02);
      ctx.lineTo(x, y - 0.02);
      ctx.lineTo(x + w * 0.5, y + 0.02);
      ctx.lineTo(x + w, y - 0.05);
    }
  }, { alpha: 0.4 });
  line(print, 0.036, all(smooth([0, 0.33, 0.66, 1].map(spine)), pathOf('M0 0.6 Q0.02 0.8 0.08 0.98')), { alpha: 0.8 });
};
const tangle: Thing = (print, rand) => {
  const points = Array.from({ length: 17 }, (_, i): Dot => {
    const [a, b] = rolls(rand, 2);
    const angle = i * 2.2 + a * 1.1;
    const r = mix(0.35, 0.95, b);
    return [Math.cos(angle) * r, Math.sin(angle) * r];
  });
  line(print, 0.045, smooth(points.slice(0, 8)), { alpha: 0.7, lift: 0.75 });
  line(print, 0.045, smooth(points.slice(5, 13)), { alpha: 0.78, lift: 0.3 });
  line(print, 0.045, smooth(points.slice(10)), { alpha: 0.84 });
};
const safetyPin: Thing = (print) => {
  line(print, 0.075, pathOf('M-0.16 -0.7 L-0.16 0.62 C-0.16 0.98 0.24 0.98 0.24 0.66 C0.24 0.42 -0.06 0.44 -0.02 0.7 L0.2 -0.58'));
  area(print, pathOf('M-0.26 -0.66 C-0.3 -1.04 0.32 -1.04 0.28 -0.62 L0.24 -0.52 L-0.24 -0.52 Z'), { lift: 0.4 });
};
const CLIP = pathOf('M0.2 -0.5 L0.2 0.5 C0.2 0.86 -0.24 0.86 -0.24 0.5 L-0.24 -0.62 C-0.24 -0.94 0.1 -0.94 0.1 -0.62 L0.1 0.42 C0.1 0.62 -0.12 0.62 -0.12 0.42 L-0.12 -0.42');
const clips =
  (count: number): Thing =>
  (print, rand) => {
    const { ctx } = print;
    for (let i = 0; i < count; i++) {
      const [a, b, c] = rolls(rand, 3);
      const size = count === 1 ? 1 : 0.62;
      ctx.save();
      if (count > 1) ctx.translate(Math.cos((i / count) * TAU + a) * 0.45, Math.sin((i / count) * TAU + a) * 0.45);
      ctx.rotate(count > 1 ? b * TAU : 0);
      ctx.scale(size, size);
      line({ ...print, px: print.px * size }, 0.08, CLIP, { lift: c * 0.5 });
      ctx.restore();
    }
  };
const spring: Thing = (print) => {
  const coils: Trace = (ctx) => {
    for (let i = 0; i < 11; i++) ellipse(0, -0.76 + i * 0.152, 0.3, 0.13)(ctx);
  };
  line(print, 0.05, coils, { alpha: 0.62, lift: 0.35 });
  line(print, 0.05, pathOf('M-0.3 -0.76 C-0.3 -0.98 0 -0.98 0.02 -0.9 M0.3 0.76 C0.3 0.98 0 0.98 -0.02 0.9'));
};
function wheel(x: number, y: number, r: number, teeth: number, turn: number): Trace {
  return (ctx) => {
    for (let i = 0; i < teeth * 4; i++) {
      const angle = turn + ((i + 0.5) / (teeth * 4)) * TAU;
      const reach = i % 4 < 2 ? r : r * 0.8;
      ctx[i ? 'lineTo' : 'moveTo'](x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
    }
    ctx.closePath();
    for (let i = 0; i < 5; i++) ellipse(x + Math.cos((i / 5) * TAU + turn) * r * 0.46, y + Math.sin((i / 5) * TAU + turn) * r * 0.46, r * 0.17)(ctx);
    ellipse(x, y, r * 0.12)(ctx);
  };
}
const wheels: Thing = (print, rand) => {
  const turn = rand();
  area(print, wheel(-0.32, 0.26, 0.64, 14, turn), { holes: true });
  area(print, wheel(0.46, -0.42, 0.44, 10, turn + 0.2), { holes: true, lift: 0.7, alpha: 0.74 });
  area(print, wheel(0.6, 0.54, 0.26, 8, turn), { holes: true, lift: 0.25 });
};
const film: Thing = (print) => {
  const holes: Trace = (ctx) => {
    ctx.rect(-0.34, -0.98, 0.68, 1.96);
    for (let i = 0; i < 13; i++) for (const x of [-0.31, 0.24]) ctx.roundRect(x, -0.93 + i * 0.147, 0.07, 0.08, 0.02);
    for (let i = 0; i < 4; i++) ctx.rect(-0.2, -0.93 + i * 0.475, 0.4, 0.43);
  };
  area(print, holes, { alpha: 0.72, holes: true, lift: 0.2 });
  for (let i = 0; i < 4; i++) {
    const y = -0.93 + i * 0.475;
    area(print, (ctx) => ctx.rect(-0.2, y, 0.4, 0.43), { alpha: 0.2, tint: true });
    // A little landscape in each frame
    area(print, all(ellipse(0.06 + i * 0.02, y + 0.12, 0.05), polygon([[-0.2, y + 0.43], [-0.2, y + 0.3], [-0.08 + i * 0.03, y + 0.17], [0.04, y + 0.31], [0.12, y + 0.24], [0.2, y + 0.33], [0.2, y + 0.43]])), { alpha: 0.44 });
  }
};
const chain: Thing = (print, rand) => {
  const bend = mix(0.2, 0.45, rand());
  const path = (t: number): Dot => [Math.sin(t * Math.PI * 1.5) * bend, mix(-0.92, 0.92, t)];
  for (const odd of [0, 1]) {
    line(print, 0.05, (ctx) => {
      for (let i = odd; i < 13; i += 2) {
        const [[x, y], [nx, ny]] = [path(i / 12), path((i + 0.2) / 12)];
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.atan2(ny - y, nx - x));
        if (odd) ellipse(0, 0, 0.12, 0.022)(ctx);
        else ellipse(0, 0, 0.115, 0.075)(ctx);
        ctx.restore();
      }
    }, { alpha: 0.78, lift: odd ? 0.4 : 0.1 });
  }
};
const buttonShape =
  (x: number, y: number, r: number, turn: number, holes: number): Trace =>
  (ctx) => {
    ellipse(x, y, r)(ctx);
    for (let i = 0; i < holes; i++) {
      const angle = turn + (i / holes) * TAU;
      ellipse(x + Math.cos(angle) * r * 0.3, y + Math.sin(angle) * r * 0.3, r * 0.13)(ctx);
    }
  };
const buttons: Thing = (print, rand) => {
  const turn = rand() * 2;
  area(print, buttonShape(-0.4, -0.34, 0.5, turn, 4), { holes: true, alpha: 0.7, lift: 0.15 });
  line(print, 0.05, ellipse(-0.4, -0.34, 0.4), { alpha: 0.6 });
  area(print, buttonShape(0.5, -0.1, 0.34, turn, 2), { holes: true });
  area(print, buttonShape(-0.06, 0.56, 0.38, turn, 4), { holes: true, alpha: 0.5, lift: 0.4, tint: true });
  line(print, 0.05, ellipse(-0.06, 0.56, 0.3), { alpha: 0.5 });
};
const oneButton: Thing = (print, rand) => {
  area(print, buttonShape(0, 0, 0.8, rand() * 2, 4), { holes: true, alpha: 0.74, lift: 0.2 });
  line(print, 0.07, ellipse(0, 0, 0.62), { alpha: 0.6 });
};
const seedHead: Thing = (print, rand) => {
  const turn = rand();
  const rays =
    (inner: number, outer: number, tuft: number, odd: number): Trace =>
    (ctx) => {
      for (let i = odd; i < 44; i += 2) {
        const angle = (i / 44) * TAU + turn;
        const [c, s] = [Math.cos(angle), Math.sin(angle)];
        ctx.moveTo(c * inner, s * inner - 0.3);
        ctx.lineTo(c * outer, s * outer - 0.3);
        for (let k = -2; k <= 2; k++) {
          ctx.moveTo(c * outer, s * outer - 0.3);
          ctx.lineTo(Math.cos(angle + k * 0.09) * (outer + tuft * (1 - Math.abs(k) * 0.12)), Math.sin(angle + k * 0.09) * (outer + tuft * (1 - Math.abs(k) * 0.12)) - 0.3);
        }
      }
    };
  area(print, ellipse(0, -0.3, 0.6), { alpha: 0.14, lift: 1 });
  line(print, 0.012, rays(0.1, 0.34, 0.16, 0), { alpha: 0.5, lift: 0.7 });
  line(print, 0.013, rays(0.1, 0.48, 0.2, 1), { alpha: 0.74 });
  area(print, ellipse(0, -0.3, 0.12, 0.11));
  line(print, 0.045, pathOf('M0 -0.2 C0.04 0.3 -0.08 0.6 0.04 0.98'), { alpha: 0.76, lift: 0.2 });
};
const whisk: Thing = (print) => {
  const wire = (w: number): Trace => pathOf(`M-0.05 0.24 C${-w} 0 ${-w * 1.25} -0.5 ${-w * 0.8} -0.76 C${-w * 0.5} -1.02 ${w * 0.5} -1.02 ${w * 0.8} -0.76 C${w * 1.25} -0.5 ${w} 0 0.05 0.24`);
  line(print, 0.026, all(wire(0.42), wire(0.12)), { alpha: 0.82 });
  line(print, 0.026, all(wire(0.31), wire(0.21)), { alpha: 0.7, lift: 0.75 });
  area(print, pathOf('M-0.07 0.2 L0.07 0.2 L0.09 0.9 C0.08 1 -0.08 1 -0.09 0.9 Z'), { lift: 0.15 });
  line(print, 0.05, pathOf('M-0.09 0.3 L0.09 0.3 M-0.095 0.4 L0.095 0.4'), { alpha: 0.6 });
};
const magnifier: Thing = (print) => {
  area(print, ellipse(0, -0.36, 0.5), { alpha: 0.2, tint: true });
  area(print, ellipse(0.04, -0.32, 0.26), { alpha: 0.24, lift: 1 });
  area(print, ellipse(0.05, -0.31, 0.12), { alpha: 0.6, lift: 0.8 });
  line(print, 0.1, ellipse(0, -0.36, 0.52), { lift: 0.5 });
  area(print, pathOf('M-0.05 0.18 L0.05 0.18 L0.1 0.9 C0.09 1.02 -0.09 1.02 -0.1 0.9 Z'), { lift: 0.1 });
};
const hexagon = (x: number, y: number, r: number, turn = 0) => polygon(Array.from({ length: 6 }, (_, i): Dot => [x + Math.cos((i / 6) * TAU + turn) * r, y + Math.sin((i / 6) * TAU + turn) * r]));
const bolt: Thing = (print) => {
  area(print, polygon([[-0.4, -0.96], [0.16, -0.96], [0.2, -0.74], [-0.44, -0.74]]));
  area(print, (ctx) => {
    const thread: Dot[] = [[-0.25, -0.74], [-0.25, -0.34]];
    for (let i = 0; i < 12; i++) thread.push([-0.29, -0.3 + i * 0.1], [-0.21, -0.25 + i * 0.1]);
    thread.push([-0.17, 0.94], [-0.07, 0.94]);
    for (let i = 11; i >= 0; i--) thread.push([-0.03, -0.2 + i * 0.1], [0.05, -0.25 + i * 0.1]);
    thread.push([0.01, -0.34], [0.01, -0.74]);
    polygon(thread)(ctx);
  }, { alpha: 0.62 });
  line(print, 0.035, (ctx) => {
    for (let i = 0; i < 12; i++) {
      ctx.moveTo(-0.28, -0.29 + i * 0.1);
      ctx.lineTo(0.04, -0.25 + i * 0.1);
    }
  }, { alpha: 0.7 });
  area(print, all(hexagon(0.52, 0.36, 0.34, 0.3), ellipse(0.52, 0.36, 0.18)), { holes: true, lift: 0.3 });
};
const nut: Thing = (print, rand) => area(print, all(hexagon(0, 0, 0.85, rand()), ellipse(0, 0, 0.44)), { holes: true });
const setSquare: Thing = (print) => {
  const shape = all(polygon([[-0.72, 0.62], [0.82, 0.62], [-0.72, -0.96]]), polygon([[-0.44, 0.34], [-0.44, -0.3], [0.2, 0.34]]));
  area(print, shape, { alpha: 0.34, holes: true, tint: true });
  line(print, 0.03, shape, { alpha: 0.5, lift: 0.25 });
  line(print, 0.014, (ctx) => {
    for (let i = 0; i < 26; i++) {
      const x = -0.66 + i * 0.054;
      ctx.moveTo(x, 0.61);
      ctx.lineTo(x, i % 5 ? 0.55 : 0.49);
    }
  });
};
const necklace: Thing = (print, rand) => {
  const squash = mix(0.68, 0.86, rand());
  const beads = Array.from({ length: 26 }, (_, i): [number, number, number] => {
    const angle = (i / 26) * TAU;
    return [Math.cos(angle) * 0.82 + Math.sin(angle * 3) * 0.05, Math.sin(angle) * 0.82 * squash, 0.052 + 0.045 * Math.max(0, Math.sin(angle)) ** 2];
  });
  line(print, 0.014, polygon(beads.map(([x, y]): Dot => [x, y])), { alpha: 0.7 });
  area(print, all(...beads.map(([x, y, r]) => ellipse(x, y, r * 1.15))), { alpha: 0.52, lift: 0.4, tint: true });
  area(print, all(...beads.map(([x, y, r]) => ellipse(x + r * 0.15, y + r * 0.15, r * 0.5))), { alpha: 0.75 });
};
const wheat: Thing = (print, rand) => {
  const { ctx } = print;
  const [a, b] = rolls(rand, 2);
  for (const [turn, size, lift] of [[-0.3 - a * 0.12, 0.9, 0.6], [0.26 + b * 0.14, 0.94, 0.25], [0, 1.04, 0]]) {
    ctx.save();
    ctx.translate(0, 0.98);
    ctx.rotate(turn);
    ctx.scale(size, size);
    line(print, 0.026, pathOf('M0 0 Q0.05 -0.6 0 -1.5'), { lift, alpha: 0.8 });
    line(print, 0.026, pathOf('M0.02 -0.3 C0.1 -0.62 0.26 -0.6 0.3 -0.42'), { lift, alpha: 0.6 });
    const grains =
      (side: number): Trace =>
      (c) => {
        for (let i = 0; i < 8; i++) {
          c.save();
          c.translate(side * 0.058, -0.86 - i * 0.094 - (side > 0 ? 0.045 : 0));
          c.rotate(side * 0.36);
          c.scale(1 - i * 0.045, 1);
          pathOf('M0 0.075 C-0.075 0.04 -0.06 -0.06 0 -0.105 C0.06 -0.06 0.075 0.04 0 0.075 Z')(c);
          c.restore();
        }
      };
    for (const side of [-1, 1]) area(print, grains(side), { lift, alpha: 0.7, tint: true });
    area(print, ellipse(0, -1.62, 0.045, 0.095), { lift, alpha: 0.7, tint: true });
    line(print, 0.01, (c) => {
      for (let i = 0; i < 8; i++) for (const side of [-1, 1]) {
        c.moveTo(side * 0.09, -0.95 - i * 0.094);
        c.quadraticCurveTo(side * 0.17, -1.12 - i * 0.094, side * 0.2, -1.32 - i * 0.075);
      }
    }, { lift, alpha: 0.5 });
    ctx.restore();
  }
};
const ginkgo: Thing = (print) => {
  area(print, pathOf('M0 0.34 C-0.3 0.2 -0.72 0.12 -0.96 -0.12 C-0.94 -0.5 -0.5 -0.84 -0.08 -0.82 L0 -0.34 L0.08 -0.82 C0.5 -0.84 0.94 -0.5 0.96 -0.12 C0.72 0.12 0.3 0.2 0 0.34 Z'), { alpha: 0.5, lift: 0.4, tint: true });
  line(print, 0.013, (ctx) => {
    for (let i = 0; i < 25; i++) {
      const angle = -Math.PI * 0.93 + (i / 24) * Math.PI * 0.86;
      if (Math.abs(angle + Math.PI / 2) < 0.09) continue;
      ctx.moveTo(Math.cos(angle) * 0.1, 0.3 + Math.sin(angle) * 0.1);
      ctx.lineTo(Math.cos(angle) * 0.95, 0.24 + Math.sin(angle) * 1.0);
    }
  }, { alpha: 0.46 });
  line(print, 0.05, pathOf('M0 0.32 C0.02 0.6 0.1 0.8 0.24 0.96'), { alpha: 0.8 });
};
const peg: Thing = (print) => {
  area(print, pathOf('M-0.24 -0.94 L-0.06 -0.94 L-0.04 -0.1 L-0.1 0.1 L-0.12 0.94 L-0.3 0.94 L-0.26 0 Z'), { alpha: 0.8 });
  area(print, pathOf('M0.24 -0.94 L0.06 -0.94 L0.04 -0.1 L0.1 0.1 L0.12 0.94 L0.3 0.94 L0.26 0 Z'), { alpha: 0.8, lift: 0.3 });
  line(print, 0.045, all(ellipse(0, 0.02, 0.1), ellipse(0, 0.02, 0.17)), { lift: 0.2 });
  line(print, 0.04, pathOf('M-0.3 0.16 L-0.16 0.06 M0.3 0.16 L0.16 0.06 M-0.28 -0.12 L0.28 -0.12'));
};
const strainer: Thing = (print) => {
  const { ctx } = print;
  area(print, ellipse(0, -0.34, 0.54), { alpha: 0.16, lift: 0.8 });
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, -0.34, 0.54, 0, TAU);
  ctx.clip();
  line(print, 0.013, (c) => {
    for (let i = -12; i <= 12; i++) {
      c.moveTo(i * 0.045, -0.9);
      c.quadraticCurveTo(i * 0.06, -0.34, i * 0.045, 0.22);
      c.moveTo(-0.56, -0.34 + i * 0.045);
      c.quadraticCurveTo(0, -0.34 + i * 0.06, 0.56, -0.34 + i * 0.045);
    }
  }, { alpha: 0.6 });
  ctx.restore();
  line(print, 0.07, ellipse(0, -0.34, 0.56), { lift: 0.35 });
  line(print, 0.05, pathOf('M-0.06 0.22 L-0.03 0.7 M0.06 0.22 L0.03 0.7'), { lift: 0.3 });
  area(print, pathOf('M-0.08 0.62 L0.08 0.62 L0.09 0.92 C0.06 1 -0.06 1 -0.09 0.92 Z'));
};
const stars: Thing = (print, rand) => {
  const turn = rand();
  area(print, (ctx) => {
    for (let i = 0; i < 8; i++) {
      ctx.save();
      ctx.rotate((i / 8) * TAU + turn);
      pathOf('M0 -0.1 C-0.22 -0.36 -0.16 -0.7 0 -0.94 C0.16 -0.7 0.22 -0.36 0 -0.1 Z')(ctx);
      ctx.restore();
    }
  }, { alpha: 0.72, lift: 0.3 });
  area(print, ellipse(0, 0, 0.16));
};
const rings: Thing = (print) => {
  line(print, 0.12, ellipse(-0.25, 0.1, 0.55), { alpha: 0.7 });
  line(print, 0.09, ellipse(0.4, -0.2, 0.44, 0.42), { alpha: 0.7, lift: 0.5 });
};

const LARGE: readonly Thing[] = [scissors, fern, spectacles, bulb, feather, lace, comb, leaf, magnifier, film, whisk, seedHead, tumbler, wheels, strainer, wheat, setSquare, tangle, necklace, key];
const MEDIUM: readonly Thing[] = [key, spring, ginkgo, fork, safetyPin, chain, leaf, spoon, peg, bulb, bolt, clips(4), feather, buttons, fern];
const SMALL: readonly Thing[] = [oneButton, clips(1), nut, stars, rings, safetyPin, ginkgo, key];

const ROW = 0.66;
const SEAM = 0.024;
const MARGIN = 0.013;

// scheme-mode: semantic — bg for the table, dark shades of the foreground colours for the paper, the lightest colour for the shadows
export const photogramObjectShadows: PatternGenerator = {
  name: 'photogram-object-shadows',
  displayName: 'Photogram Object Shadows',
  description:
    'Photograms: pale shadows of keys, scissors, feathers, glasses, lace, a comb, a light bulb and ferns laid on photo paper, sharp where they touch, soft where they lift, half clear where light gets through. Darkroom, cyanotype, camera-less.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const objectSize = getParam(options, paramDefs, 'objectSize');
    const blur = getParam(options, paramDefs, 'blur');
    const overlap = getParam(options, paramDefs, 'overlap');
    const granularity = getParam(options, paramDefs, 'granularity');

    const colors = [bg, ...fgColors];
    const light = colors.reduce((best, color) => (luminance(color) > luminance(best) ? color : best));
    const deepest = colors.reduce((best, color) => (luminance(color) < luminance(best) ? color : best));
    const dark = contrastRatio(light, deepest) < 4 ? lerpColor(deepest, '#000000', 0.68) : deepest;
    const night = contrastRatio(bg, light) > contrastRatio(bg, dark);
    const dye = dyes(colors, light, dark);
    const shade = lerpColor(dark, '#000000', night ? 0.6 : 0);
    /** Exposed paper: the colour, as dark as the shadows need it. */
    const exposed = (color: string) => {
      let tone = lerpColor(color, dark, 0.3);
      for (let k = 0; k < 5 && contrastRatio(tone, light) < 5.4; k++) tone = lerpColor(tone, dark, 0.3);
      return tone;
    };
    const papers = (['b', 'v', 'e', 'k', 'r', 'g', 'n'] as Role[]).map((role) => exposed(dye[role]));
    const tints = (['s', 'y', 'g', 'p', 'o', 'v'] as Role[]).map((role) => lerpColor(dye[role], light, 0.42));
    const plain = Math.min(width, height) / granularity;
    // Tiny objects get a little larger, and fewer, so they stay readable.
    const unit = plain * Math.max(1, Math.min(1.45, (230 / plain) ** 0.6));
    const places = forkPlaces(rand);
    const [startX, startY, startPaper, startThing, sun] = rolls(places(0), 5);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    // Table
    ctx.strokeStyle = lerpColor(bg, night ? light : dark, 0.08);
    ctx.lineWidth = Math.max(0.003, 0.7 / unit);
    ctx.beginPath();
    for (let i = Math.floor(-halfY / 0.05); i <= halfY / 0.05; i++) {
      ctx.moveTo(-halfX, i * 0.05);
      ctx.lineTo(halfX, i * 0.05);
    }
    ctx.stroke();

    // Sheets that were lit together, so that the objects run on from one to the next
    interface Sheet {
      x: number;
      y: number;
      w: number;
      h: number;
      tone: string;
      strips: boolean;
      glow: number;
    }
    const sheets: Sheet[] = [];
    const rows = Math.ceil(halfY / ROW) + 1;
    for (let row = -rows; row <= rows; row++) {
      const y = (row - 0.5 + (startY - 0.5) * 0.5) * ROW;
      if (y > halfY || y + ROW < -halfY) continue;
      const add = (x: number, w: number, slot: number) => {
        if (x > halfX || x + w < -halfX) return;
        const [split, at, strips, glow] = rolls(places(2, row, slot), 4);
        const tone = (step: number) => papers[wrap(slot * 2 + row * 3 + step + Math.floor(startPaper * papers.length), papers.length)];
        if (split < 0.34) {
          const first = ROW * mix(0.42, 0.58, at);
          sheets.push({ x, y, w, h: first, tone: tone(0), strips: strips < 0.18, glow }, { x, y: y + first, w, h: ROW - first, tone: tone(3), strips: false, glow });
        } else sheets.push({ x, y, w, h: ROW, tone: tone(0), strips: strips < 0.18, glow });
      };
      const breadth = (slot: number) => mix(0.46, 0.8, places(1, row, slot)());
      const start = (startX - 0.5 + (row & 1) * 0.5) * 0.6;
      for (const side of [-1, 1]) {
        let x = start;
        for (let i = side > 0 ? 0 : 1; i < 3000 && Math.abs(x) < halfX + 0.9; i++) {
          const w = breadth(side * i);
          add(side > 0 ? x : x - w, w, side * i);
          x += side * w;
        }
      }
    }
    const inner = SEAM / 2 + MARGIN;
    for (const { x, y, w, h, tone, strips, glow } of sheets) {
      ctx.fillStyle = withAlpha(shade, 0.3);
      ctx.fillRect(x + SEAM / 2 + 0.006, y + SEAM / 2 + 0.009, w - SEAM, h - SEAM);
      ctx.fillStyle = light;
      ctx.fillRect(x + SEAM / 2, y + SEAM / 2, w - SEAM, h - SEAM);
      ctx.fillStyle = tone;
      ctx.fillRect(x + inner, y + inner, w - inner * 2, h - inner * 2);
      const burn = ctx.createRadialGradient(x + w * mix(0.3, 0.7, glow), y + h * 0.45, 0, x + w * 0.5, y + h * 0.5, Math.hypot(w, h) * 0.55);
      burn.addColorStop(0, withAlpha(shade, 0.32));
      burn.addColorStop(1, withAlpha(light, 0.1));
      ctx.fillStyle = burn;
      ctx.fillRect(x + inner, y + inner, w - inner * 2, h - inner * 2);
      if (strips) {
        // Test sheet: every strip got a little less light
        for (let k = 1; k < 5; k++) {
          ctx.fillStyle = withAlpha(light, 0.075);
          const from = x + inner + ((w - inner * 2) * k) / 5;
          ctx.fillRect(from, y + inner, x + w - inner - from, h - inner * 2);
        }
      }
    }
    ctx.beginPath();
    for (const { x, y, w, h } of sheets) ctx.rect(x + inner, y + inner, w - inner * 2, h - inner * 2);
    ctx.clip();

    const angle = sun * TAU;
    const toss = (tiers: { radius: number; jitter: number; fill?: number }[]) => tossLayout(forkRand(rand), { width, height, granularity: Math.min(width, height) / unit, gap: 0.004, tiers });
    const under = toss([{ radius: 0.2, jitter: 0.12 }, { radius: 0.115, jitter: 0.15 }, { radius: 0.056, jitter: 0.2 }]);
    const over = toss([{ radius: 0.17, jitter: 0.15 }, { radius: 0.09, jitter: 0.2 }]);
    const slot = (x: number, y: number, size: number) => Math.round((x - width / 2) / unit / size) * 7 + Math.round((y - height / 2) / unit / size) * 11;
    const lay = (item: TossItem, list: readonly Thing[], cell: number, extra: number) => {
      const [grow, tint] = rolls(item.rand, 2);
      const size = (item.r / unit) * objectSize * mix(1.02, 1.14, grow) * extra;
      const thing = list[wrap(slot(item.x, item.y, cell) + Math.floor(startThing * list.length), list.length)];
      ctx.save();
      ctx.translate((item.x - width / 2) / unit, (item.y - height / 2) / unit);
      ctx.rotate(item.rotation);
      ctx.scale(size, size);
      const lean: Dot = [Math.cos(angle - item.rotation), Math.sin(angle - item.rotation)];
      thing({ ctx, pale: light, tint: pick(tints, tint), dark, blur, px: size * unit, lean }, item.rand);
      ctx.restore();
    };
    for (const item of [...under].reverse()) lay(item, [LARGE, MEDIUM, SMALL][item.tier], [0.41, 0.25, 0.12][item.tier], 1);
    for (const item of [...over].reverse()) {
      const keep = item.rand();
      if (keep < overlap) lay(item, item.tier ? SMALL : [...MEDIUM, ...LARGE], item.tier ? 0.19 : 0.35, 1.05);
    }
    // Dust on the paper
    ctx.fillStyle = withAlpha(light, 0.55);
    ctx.beginPath();
    const cell = 0.09;
    for (let i = Math.floor(-halfX / cell); i <= halfX / cell; i++) {
      for (let k = Math.floor(-halfY / cell); k <= halfY / cell; k++) {
        const [keep, x, y, r] = rolls(places(3, i, k), 4);
        if (keep > 0.4) continue;
        const size = Math.max(mix(0.0012, 0.0036, r * r), 0.45 / unit);
        ctx.moveTo((i + x) * cell + size, (k + y) * cell);
        ctx.arc((i + x) * cell, (k + y) * cell, size, 0, TAU);
      }
    }
    ctx.fill();
    ctx.restore();
  },
};
