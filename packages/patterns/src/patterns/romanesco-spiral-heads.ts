import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'headSize', label: 'Head Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'budDepth', label: 'Bud Depth', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'leaves', label: 'Leaves', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
/** Direction of the light on the picture: from the upper left. */
const LIGHT = { x: -0.62, y: -0.78 };
const TONES = 9;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

interface Tier {
  /** Each bud on the spiral is this much closer to the tip than the one before. */
  shrink: number;
  /** Bud radius as a share of its distance from the tip. */
  size: number;
}

const TIERS: readonly Tier[] = [
  { shrink: 0.945, size: 0.35 },
  { shrink: 0.89, size: 0.52 },
  { shrink: 0.8, size: 0.66 },
];
/** The spiral starts this far down the cone, so the outermost buds hang over the rim. */
const START = 2.3;

/** Distance from the tip as seen from above: the lower part of a cone turns steep and is foreshortened. */
const seen = (u: number) => (u < 0.5 ? u : 0.5 + 0.5 * (1 - Math.exp((0.5 - u) / 0.5)));

/** Dark to light tones of one vegetable. */
function toneRamp(base: string, ink: string, pale: string): string[] {
  return Array.from({ length: TONES }, (_, i) => {
    const t = i / (TONES - 1);
    return t < 0.5 ? lerpColor(lerpColor(base, ink, 0.72), base, t * 2) : lerpColor(base, lerpColor(base, pale, 0.78), t * 2 - 1);
  });
}

interface Head {
  ctx: Ctx;
  ramp: readonly string[];
  depth: number;
  turn: 1 | -1;
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

/**
 * A cone from above, covered in smaller cones that wind up to its tip. It leans
 * by (leanX, leanY) of its radius. `lit` is the light that reaches the whole cone.
 */
function drawCone(head: Head, level: number, x: number, y: number, r: number, leanX: number, leanY: number, lit: number, spin: number) {
  const { ctx, ramp, depth, turn } = head;
  const tone = (value: number) => ramp[Math.round(clamp01(value) * (TONES - 1))];
  const { shrink, size } = TIERS[level];
  const last = level === TIERS.length - 1;
  const body = r * (1 - size * 0.62);
  // The spaces between the buds are deep.
  disc(ctx, tone(level === 2 ? lit - 0.24 : 0.02), x - LIGHT.x * r * 0.04, y - LIGHT.y * r * 0.04, r * [0.92, 1.06, 1][level]);
  const smallest = [2.2, 1.7, 1.1][level];
  let u = START;
  for (let i = 0; u * size * body > smallest; i++, u *= shrink) {
    const rho = seen(u);
    const angle = spin + i * GOLDEN * turn;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const px = x + leanX * r * (1 - rho) + cos * body * rho;
    const py = y + leanY * r * (1 - rho) + sin * body * rho;
    const pr = size * rho * body;
    const facing = cos * LIGHT.x + sin * LIGHT.y;
    // Every cone gets lighter towards its tip.
    const rise = (0.62 - rho) * [0.1, mix(0.1, 0.85, depth), 0.2][level];
    const next = lit + facing * [0.14, 0.15, 0.09][level] * mix(0.35, 1.35, depth) + rise + (level === 0 ? (i % 2) * 0.1 - 0.05 : 0);
    if (!last && pr > [5, 11][level]) {
      const lean = [mix(0.0, 1.05, depth), mix(0.0, 0.7, depth)][level] * rho;
      drawCone(head, level + 1, px, py, pr, cos * lean, sin * lean, next, angle + 1.7);
    } else {
      disc(ctx, tone(next - 0.24), px, py, pr);
      disc(ctx, tone(next), px + LIGHT.x * 0.13 * pr, py + LIGHT.y * 0.13 * pr, pr * 0.84);
      if (pr > 3) disc(ctx, tone(next + 0.13), px + (LIGHT.x * 0.3 + cos * 0.12) * pr, py + (LIGHT.y * 0.3 + sin * 0.12) * pr, pr * 0.42);
    }
  }
  // The tip itself.
  disc(ctx, tone(lit + [0.2, 0.42, 0.24][level]), x + leanX * r, y + leanY * r, Math.max(u * size * body, r * [0.02, 0.09, 0.06][level]));
}

interface LeafTone {
  body: string;
  light: string;
  vein: string;
  rib: string;
  edge: string;
}

/** A cabbage leaf that grows along +x from the origin, 1 long, with a crinkled rim. `line` is the thinnest line. */
function drawLeaf(ctx: Ctx, tone: LeafTone, shadow: string, wide: number, bend: number, lit: 1 | -1, rand: Rand, line: number) {
  const [phase, crinkle, notch, rough] = rolls(rand, 4);
  const spine = (t: number): Dot => [t - Math.abs(bend) * 0.3 * t * t, bend * t * t];
  const half = (t: number, side: number) => {
    const round = Math.sqrt(clamp01(1 - ((t - 0.6) / 0.4) ** 2));
    const base = t < 0.6 ? mix(0.2, 1, Math.sin((t / 0.6) * Math.PI * 0.5) ** 1.3) : round;
    const ruffle = Math.sin(t * 17 + phase * TAU + side * 1.7) * 0.07 + Math.sin(t * 31 + crinkle * TAU - side * 2) * 0.045 * (0.5 + rough);
    return wide * Math.max(0.01, base * (1 + (notch - 0.5) * 0.16 * side) + ruffle * Math.min(1, t * 2.5) * Math.min(1, base * 1.6));
  };
  // Small leaves need less detail: `line` is about one pixel.
  const length = 0.9 / line;
  const steps = Math.round(Math.max(12, Math.min(40, length / 3)));
  const rim = (side: number) =>
    Array.from({ length: steps + 1 }, (_, i): Dot => {
      const t = i / steps;
      const [sx, sy] = spine(t);
      return [sx, sy + side * half(t, side)];
    });
  const trace = (points: readonly Dot[], begin: boolean) => {
    points.forEach(([x, y], i) => {
      if (i === 0 && begin) ctx.moveTo(x, y);
      else if (i === 0) ctx.lineTo(x, y);
      else {
        const [bx, by] = points[i - 1];
        ctx.quadraticCurveTo(bx, by, (bx + x) / 2, (by + y) / 2);
      }
    });
    ctx.lineTo(...points[points.length - 1]);
  };
  const [upper, lower] = [rim(-1), rim(1)];
  const middle = Array.from({ length: steps + 1 }, (_, i) => spine(i / steps));
  const outline = () => {
    ctx.beginPath();
    trace(upper, true);
    trace([...lower].reverse(), false);
    ctx.closePath();
  };
  outline();
  ctx.strokeStyle = shadow;
  ctx.lineWidth = Math.max(line * 2, 0.05);
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fillStyle = tone.body;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = tone.light;
  ctx.beginPath();
  trace(lit < 0 ? upper : lower, true);
  trace([...middle].reverse(), false);
  ctx.closePath();
  ctx.fill();
  const ribs = length > 55 ? 5 : 3;
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    for (let i = 0; i < ribs; i++) {
      const from = 0.16 + (i / ribs) * 0.66;
      const [x, y] = spine(from);
      const reach = 0.24 - 0.1 * (i / ribs);
      const out = wide * 1.08 * side;
      // A soft fold beside every rib.
      if (length > 55) {
        ctx.fillStyle = side === lit ? tone.body : tone.light;
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + reach * 0.62, y + out * 0.28, x + reach, y + out);
        ctx.lineTo(x + reach + 0.06, y + out);
        ctx.quadraticCurveTo(x + reach * 0.62 + 0.05, y + out * 0.26, x, y);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = tone.vein;
      ctx.lineWidth = Math.max(line, 0.014);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + reach * 0.62, y + out * 0.28, x + reach, y + out);
      ctx.stroke();
    }
  }
  ctx.restore();
  ctx.strokeStyle = tone.edge;
  ctx.lineWidth = Math.max(line * 0.9, 0.01);
  outline();
  ctx.stroke();
  const [tipX, tipY] = spine(0.94);
  const [bowX, bowY] = [tipX * 0.55, tipY * 0.12];
  ctx.fillStyle = tone.rib;
  ctx.beginPath();
  ctx.moveTo(0, -0.05);
  ctx.quadraticCurveTo(bowX, bowY - 0.03, tipX, tipY);
  ctx.quadraticCurveTo(bowX, bowY + 0.03, 0, 0.05);
  ctx.closePath();
  ctx.fill();
}

// scheme-mode: semantic — the greenest foreground paints most heads and the leaves, other foregrounds the rest
export const romanescoSpiralHeads: PatternGenerator = {
  name: 'romanesco-spiral-heads',
  displayName: 'Romanesco Spiral Heads',
  description:
    'Romanesco cauliflower from above: pointed cones built of smaller cones wind up in golden spirals, nested between big crinkled leaves with pale ribs. Fractal vegetable, garden, Fibonacci, broccoli.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const headSize = getParam(options, paramDefs, 'headSize');
    const budDepth = getParam(options, paramDefs, 'budDepth');
    const leaves = getParam(options, paramDefs, 'leaves');
    // The big heads stay large enough to be drawn, or a small picture would end up empty.
    const granularity = Math.min(getParam(options, paramDefs, 'granularity'), (Math.min(width, height) * 0.3) / 11);

    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.35, 0.5, 0.65].map((t) => lerpColor(ink, pale, t));
    const green = nearestHue(colors, 105);
    const others = withoutColor(colors, green);
    const blue = nearestHue(colors, 190);
    const herb = lerpColor(green, blue, 0.35);
    const shadow = lerpColor(herb, ink, 0.8);
    const leafTones: LeafTone[] = [0, 0.13, 0.26].map((t) => ({
      body: lerpColor(herb, ink, 0.5 - t),
      light: lerpColor(herb, ink, 0.32 - t),
      vein: lerpColor(lerpColor(herb, ink, 0.25 - t), pale, 0.28),
      rib: lerpColor(herb, pale, 0.62),
      edge: lerpColor(lerpColor(herb, ink, 0.2 - t * 0.6), pale, 0.25),
    }));

    const plants = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.3, jitter: 0.12 },
        { radius: 0.18, jitter: 0.15 },
        { radius: 0.085, jitter: 0.2 },
      ],
    })
      .filter((item) => item.r > 9)
      .map((item) => ({ item, own: rolls(item.rand, 6), rand: forkRand(item.rand) }));

    // All the leaves lie below all the heads, and small plants lie below large ones.
    for (const tier of [2, 1, 0]) {
      for (const { item, rand: leafRand } of plants) {
        if (item.tier !== tier) continue;
        const count = Math.round(mix(0.5, 1, leaves) * [10, 8, 5][tier]);
        const r = item.r * headSize;
        // Every other leaf is long and lies underneath.
        for (const inner of [0, 1]) {
          for (let k = inner; k < count; k += 2) {
            const [turn, long, wide, bend, kind] = rolls(leafRand, 5);
            const angle = item.rotation + ((k + (turn - 0.5) * 0.5) / count) * TAU;
            const length = r * (inner ? mix(1.15, 1.35, long) : mix(1.4, 1.7, long)) * mix(0.88, 1.06, leaves);
            const lit = Math.cos(angle) * LIGHT.y - Math.sin(angle) * LIGHT.x > 0 ? 1 : -1;
            ctx.save();
            ctx.translate(item.x + Math.cos(angle) * r * 0.2, item.y + Math.sin(angle) * r * 0.2);
            ctx.rotate(angle);
            ctx.scale(length, length);
            drawLeaf(ctx, leafTones[Math.floor(kind * 2) + inner], shadow, mix(0.3, 0.4, wide), (bend - 0.5) * 0.4, lit, forkRand(leafRand), 0.9 / length);
            ctx.restore();
          }
        }
      }
    }

    for (const { item, own } of plants) {
      const [hue, tint, leanTo, lean, spin, hand] = own;
      const base = hue < 0.66 ? green : others[Math.floor(((hue - 0.66) / 0.34) * others.length)];
      const ramp = toneRamp(lerpColor(base, pale, 0.16 + tint * 0.2), ink, pale);
      const r = item.r * headSize * 0.92;
      const amount = mix(0.05, 0.24, lean);
      disc(ctx, shadow, item.x - LIGHT.x * r * 0.05, item.y - LIGHT.y * r * 0.05, r);
      drawCone(
        { ctx, ramp, depth: budDepth, turn: hand < 0.5 ? 1 : -1 },
        0,
        item.x,
        item.y,
        r,
        Math.cos(leanTo * TAU) * amount,
        Math.sin(leanTo * TAU) * amount,
        0.52,
        spin * TAU,
      );
    }
  },
};
