import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createNoise2D,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkRand, nearestHue, tossLayout, withoutColor, type Rand, type TossItem } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bubbleSize', label: 'Bubble Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sizeMix', label: 'Size Mix (large to tiny)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'shimmer', label: 'Shimmer', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** A wall between two bubbles, from `a` to `b`, bulging by `(bx, by)` in its middle. */
interface Wall {
  a: Dot;
  b: Dot;
  bulge: Dot;
}

interface Bubble {
  x: number;
  y: number;
  /** The circle that always fits inside. */
  r: number;
  /** Where the film ends when no other bubble is in the way. */
  reach: number;
  walls: Wall[];
  rand: Rand;
}

/**
 * Real foam is close to a power diagram: every two touching bubbles share one
 * flat wall, and walls meet in threes. Free sides stay round.
 */
function buildFoam(items: readonly TossItem[], spread: number): Bubble[] {
  const reachOf = (r: number) => Math.hypot(r, spread);
  const cell = 2 * reachOf(Math.max(1, ...items.map((item) => item.r)));
  const buckets = new Map<string, TossItem[]>();
  for (const item of items) {
    const key = `${Math.floor(item.x / cell)},${Math.floor(item.y / cell)}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(item);
    else buckets.set(key, [item]);
  }
  return items.map((item) => {
    const reach = reachOf(item.r);
    // Corners in order, each with the neighbour whose wall starts there.
    let outline: { p: Dot; other: TossItem | null }[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({
      p: [x * reach * 1.5, y * reach * 1.5] as Dot,
      other: null,
    }));
    const [bx, by] = [Math.floor(item.x / cell), Math.floor(item.y / cell)];
    for (let gy = by - 1; gy <= by + 1; gy++) {
      for (let gx = bx - 1; gx <= bx + 1; gx++) {
        for (const other of buckets.get(`${gx},${gy}`) ?? []) {
          if (other === item) continue;
          const [dx, dy] = [other.x - item.x, other.y - item.y];
          const far = Math.hypot(dx, dy);
          if (far >= reach + reachOf(other.r)) continue;
          const limit = (far * far + item.r ** 2 - other.r ** 2) / 2;
          const side = ([x, y]: Dot) => x * dx + y * dy - limit;
          const next: typeof outline = [];
          for (let i = 0; i < outline.length; i++) {
            const from = outline[i];
            const to = outline[(i + 1) % outline.length];
            const [s, e] = [side(from.p), side(to.p)];
            if (s <= 0) next.push(from);
            if (s <= 0 !== e <= 0) {
              const t = s / (s - e);
              next.push({ p: [mix(from.p[0], to.p[0], t), mix(from.p[1], to.p[1], t)], other: s <= 0 ? other : from.other });
            }
          }
          outline = next;
        }
      }
    }
    const walls: Wall[] = [];
    outline.forEach(({ p, other }, i) => {
      if (!other) return;
      const q = outline[(i + 1) % outline.length].p;
      const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
      const length = Math.hypot(dx, dy);
      if (length < 1e-6) return;
      const [ux, uy] = [dx / length, dy / length];
      const along = -(p[0] * ux + p[1] * uy);
      const away = Math.hypot(p[0] + ux * along, p[1] + uy * along);
      if (away >= reach) return;
      const half = Math.sqrt(reach * reach - away * away);
      const [from, to] = [Math.max(0, along - half), Math.min(length, along + half)];
      if (to - from < 1e-3) return;
      // The smaller bubble has the higher pressure, so its walls bulge outwards.
      const push = ((other.r - item.r) / (other.r + item.r)) * 0.2 * (to - from);
      const gap = Math.hypot(other.x - item.x, other.y - item.y);
      walls.push({
        a: [item.x + p[0] + ux * from, item.y + p[1] + uy * from],
        b: [item.x + p[0] + ux * to, item.y + p[1] + uy * to],
        bulge: [((other.x - item.x) / gap) * push, ((other.y - item.y) / gap) * push],
      });
    });
    return { x: item.x, y: item.y, r: item.r, reach, walls, rand: item.rand };
  });
}

function traceBubble(ctx: Ctx, { x, y, reach, walls }: Bubble) {
  if (walls.length === 0) {
    ctx.moveTo(x + reach, y);
    ctx.arc(x, y, reach, 0, TAU);
    return;
  }
  const angle = ([px, py]: Dot) => Math.atan2(py - y, px - x);
  walls.forEach(({ a, b, bulge }, i) => {
    if (i === 0) ctx.moveTo(...a);
    else ctx.lineTo(...a);
    ctx.quadraticCurveTo((a[0] + b[0]) / 2 + bulge[0] * 2, (a[1] + b[1]) / 2 + bulge[1] * 2, ...b);
    const next = walls[(i + 1) % walls.length].a;
    if (walls.length === 1 || Math.hypot(next[0] - b[0], next[1] - b[1]) > reach * 0.02) ctx.arc(x, y, reach, angle(b), angle(next));
  });
  ctx.closePath();
}

/** Swirling bands of a soap film, in a circle of radius 1. */
function paintFilm(ctx: Ctx, tones: readonly string[], radius: number, rand: Rand, swirl: number) {
  const [turn, shift, phase, bend, vx, vy, spin, wx, wy, twist] = rolls(rand, 10);
  const count = Math.max(3, Math.min(24, Math.round(radius / 4.5)));
  const steps = Math.max(5, Math.min(44, Math.round(radius / 2.4)));
  const eddies = [
    { x: mix(-0.4, 0.4, vx), y: mix(-0.4, 0.4, vy), power: (spin < 0.5 ? -1 : 1) * mix(1.7, 2.9, Math.abs(spin * 2 - 1)) * swirl, size: 0.5 },
    { x: mix(-0.65, 0.65, wx), y: mix(-0.65, 0.65, wy), power: (twist < 0.5 ? -1 : 1) * 1.5 * swirl, size: 0.3 },
  ];
  const lean = (turn - 0.5) * 1.5;
  const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
  const curve = (v: number): Dot[] =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const u = -1.35 + (2.7 * i) / steps;
      let [x, y] = [u, v + mix(0.08, 0.2, bend) * Math.sin(u * 2.4 + phase * TAU) + 0.05 * Math.sin(u * 6 + v * 3 + shift * TAU)];
      for (const eddy of eddies) {
        const [dx, dy] = [x - eddy.x, y - eddy.y];
        const a = eddy.power * Math.exp(-(dx * dx + dy * dy) / (eddy.size * eddy.size));
        [x, y] = [eddy.x + dx * Math.cos(a) - dy * Math.sin(a), eddy.y + dx * Math.sin(a) + dy * Math.cos(a)];
      }
      return [x * cos - y * sin, x * sin + y * cos];
    });
  // The film drains, so its bands are thin at the top and wide at the bottom.
  const level = (k: number) => -1.35 + 2.7 * (k / count) ** 1.25;
  const period = tones.length;
  const start = Math.floor(shift * period);
  let upper = curve(level(0));
  for (let k = 0; k < count; k++) {
    const lower = curve(level(k + 1));
    const under = curve(level(Math.min(count, k + 1.4)));
    ctx.fillStyle = tones[(start + k) % period];
    ctx.beginPath();
    for (const [x, y] of upper) ctx.lineTo(x, y);
    for (let i = under.length - 1; i >= 0; i--) ctx.lineTo(...under[i]);
    ctx.fill();
    upper = lower;
  }
}

/** The same window mirrors itself in every bubble: a bent frame with four panes. */
function traceWindow(ctx: Ctx, x: number, y: number, r: number) {
  for (const [from, to] of [[-2.78, -2.42], [-2.35, -1.99]]) {
    for (const [near, far] of [[0.47, 0.63], [0.67, 0.86]]) {
      ctx.moveTo(x + Math.cos(from) * r * near, y + Math.sin(from) * r * near);
      ctx.arc(x, y, r * near, from, to);
      ctx.arc(x, y, r * far, to, from, true);
      ctx.closePath();
    }
  }
}

// scheme-mode: ramp — the film runs through all foregrounds in the order of their hues, the paper fills the gaps
export const soapFoamRainbows: PatternGenerator = {
  name: 'soap-foam-rainbows',
  displayName: 'Soap Foam Rainbows',
  description:
    'Close-up soap foam: large and tiny bubbles press against one another with shared flat walls that meet in threes, rainbow films swirl across them and a window is mirrored in each. Shiny, playful, iridescent, bath.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bubbleSize = getParam(options, paramDefs, 'bubbleSize');
    const sizeMix = getParam(options, paramDefs, 'sizeMix');
    const shimmer = getParam(options, paramDefs, 'shimmer');
    const { width, height } = options;
    // The big bubbles stay large enough to be drawn, or a small picture would lose them all.
    const granularity = Math.min(getParam(options, paramDefs, 'granularity'), Math.min(width, height) / 31);
    const unit = Math.min(width, height) / granularity;
    const [layoutRand, freeRand, fieldRand] = [forkRand(rand), forkRand(rand), forkRand(rand)];

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0, 0.25, 0.5].map((t) => lerpColor(ink, pale, t));
    const dark = contrastRatio(bg, '#000000') < contrastRatio(bg, '#ffffff');
    const blue = nearestHue(colors, 205);
    const backdrop = lerpColor(dark ? ink : pale, blue, dark ? 0.2 : 0.16);
    const hueOf = (color: string) => {
      const { h, s, l } = rgbToHsl(...hexToRgb(color));
      return s < 12 ? l * 0.01 : 1 + h;
    };
    const ordered = [...new Set(colors)].sort((p, q) => hueOf(p) - hueOf(q));
    const film = (color: string, t: number) => lerpColor(backdrop, lerpColor(color, pale, t), mix(0.45, 1, shimmer));
    // Pure colours take turns with paler steps between them.
    const tones = ordered.flatMap((color, i) => {
      const next = ordered[(i + 1) % ordered.length];
      return [film(color, 0.06), film(lerpColor(color, next, 0.5), 0.34), ...(ordered.length < 4 ? [film(color, 0.62)] : [])];
    });
    const filmLight = dark ? lerpColor(blue, pale, 0.72) : lerpColor(blue, pale, 0.86);
    const filmDark = dark ? lerpColor(ink, blue, 0.3) : lerpColor(ink, blue, 0.38);

    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, width, height);

    // ── Foam and the open water between its clusters ──
    const noise = createNoise2D(fieldRand);
    const open = (x: number, y: number) => {
      const [px, py] = [(x - width / 2) / unit, (y - height / 2) / unit];
      return noise(px * 1.15 + 3.1, py * 1.15) + 0.35 * noise(px * 2.6, py * 2.6 + 9);
    };
    const gap = 0.4;
    const shared = { width, height, granularity };
    // Bubbles of a few pixels cannot be told apart; their neighbours spread out and close the gaps.
    const legible = ({ radius }: { radius: number }) => radius * unit > 5.5;
    const tiers = [
      { radius: 0.185 * bubbleSize, jitter: 0.2, fill: mix(0.95, 0.5, sizeMix) },
      { radius: 0.115 * bubbleSize, jitter: 0.2, fill: 0.9 },
      { radius: 0.064 * bubbleSize, jitter: 0.25, fill: mix(0.65, 1, sizeMix) },
      { radius: 0.034 * bubbleSize, jitter: 0.3, fill: mix(0.35, 1, sizeMix) },
      { radius: 0.017 * bubbleSize, jitter: 0.3, fill: mix(0, 1, sizeMix) },
    ].filter(legible);
    const spread = tiers.length > 4 ? 0.085 : tiers.length > 3 ? 0.1 : 0.135;
    const foam = buildFoam(
      tossLayout(layoutRand, { ...shared, gap: 0.002, tiers, accept: (x, y) => open(x, y) < gap }).filter((item) => item.r > 4.5),
      spread * bubbleSize * unit,
    );
    const loose = tossLayout(freeRand, {
      ...shared,
      gap: 0.03,
      tiers: [
        { radius: 0.05 * bubbleSize, jitter: 0.3, fill: 0.7 },
        { radius: 0.02 * bubbleSize, jitter: 0.4, fill: 0.8 },
        { radius: 0.009 * bubbleSize, jitter: 0.4, fill: 0.7 },
      ],
      accept: (x, y, r) => open(x, y) > gap - 0.12 && foam.every((bubble) => Math.hypot(bubble.x - x, bubble.y - y) > bubble.reach + r * 1.25),
    }).filter((item) => item.r > 1.2);
    const bubbles: Bubble[] = [...foam, ...loose.map(({ x, y, r, rand: own }) => ({ x, y, r, reach: r, walls: [], rand: own }))];

    const swirl = mix(0.55, 1.1, shimmer);
    for (const bubble of bubbles) {
      const { x, y, reach } = bubble;
      const own = forkRand(bubble.rand);
      ctx.save();
      ctx.beginPath();
      traceBubble(ctx, bubble);
      ctx.clip();
      ctx.translate(x, y);
      ctx.scale(reach, reach);
      paintFilm(ctx, tones, reach, own, swirl);
      // One looks through the middle of a bubble, and along the film at its rim.
      const glass = ctx.createRadialGradient(0.08, 0.1, 0, 0, 0, 1);
      glass.addColorStop(0, withAlpha(backdrop, mix(0.65, 0.3, shimmer)));
      glass.addColorStop(0.55, withAlpha(backdrop, mix(0.4, 0.12, shimmer)));
      glass.addColorStop(0.86, withAlpha(backdrop, 0));
      glass.addColorStop(1, withAlpha(filmDark, 0.25));
      ctx.fillStyle = glass;
      ctx.fillRect(-1.1, -1.1, 2.2, 2.2);
      ctx.restore();
    }

    // ── Walls ──
    ctx.lineJoin = 'round';
    for (const [color, share] of [[filmDark, 1], [filmLight, 0.5]] as const) {
      ctx.strokeStyle = color;
      for (const bubble of bubbles) {
        ctx.lineWidth = Math.max(0.7, Math.min(unit * 0.0135, bubble.r * 0.16)) * share;
        ctx.beginPath();
        traceBubble(ctx, bubble);
        ctx.stroke();
      }
    }

    // ── Reflections ──
    ctx.fillStyle = withAlpha(lerpColor(pale, '#ffffff', 0.4), 0.92);
    ctx.beginPath();
    for (const { x, y, r } of bubbles) {
      if (r > 5) traceWindow(ctx, x, y, r);
      else {
        ctx.moveTo(x, y - r * 0.4);
        ctx.arc(x - r * 0.4, y - r * 0.4, r * 0.24, 0, TAU);
      }
    }
    ctx.fill();
    ctx.strokeStyle = withAlpha(pale, 0.7);
    ctx.lineCap = 'round';
    for (const { x, y, r } of bubbles) {
      if (r < 9) continue;
      ctx.lineWidth = r * 0.055;
      ctx.beginPath();
      ctx.arc(x, y, r * 0.84, 0.42, 1.02);
      ctx.stroke();
    }
  },
};
