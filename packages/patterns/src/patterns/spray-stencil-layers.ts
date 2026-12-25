import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkRand, type Rand, tossLayout, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stencilSize', label: 'Stencil Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'overspray', label: 'Overspray', min: 0.3, max: 1.5, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'drips', label: 'Paint Runs', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** Adds the cut-out openings of a stencil to the current path, inside a circle of radius 1. */
type Stencil = (ctx: Ctx) => void;

const polygon = (ctx: Ctx, points: readonly (readonly [number, number])[]) => {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
};

/** A slim petal from its base to its tip. */
const petal = (ctx: Ctx, x0: number, y0: number, angle: number, length: number, half: number) => {
  const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
  const at = (t: number, side: number) => [x0 + dx * length * t - dy * side * half, y0 + dy * length * t + dx * side * half] as const;
  ctx.moveTo(x0, y0);
  ctx.bezierCurveTo(...at(0.25, 1.1), ...at(0.72, 1.2), ...at(1, 0));
  ctx.bezierCurveTo(...at(0.72, -1.2), ...at(0.25, -1.1), x0, y0);
  ctx.closePath();
};

/** Two leaf halves split by the midrib, each cut into panels by bridges along the veins. */
const leaf: Stencil = (ctx) => {
  const rim = (t: number) => 0.52 * Math.sin(Math.PI * t ** 0.82) ** 0.9;
  const y = (t: number) => 0.8 - t * 1.78;
  const panels = 5;
  const slant = 0.17;
  for (const side of [-1, 1]) {
    for (let i = 0; i < panels; i++) {
      const from = 0.02 + (i / panels) * 0.86;
      const to = i === panels - 1 ? 0.96 : 0.02 + ((i + 1) / panels) * 0.86 - 0.032;
      const [low, high] = [i === 0 ? 0.02 : from + slant, i === panels - 1 ? 1 : to + slant];
      ctx.moveTo(side * 0.03, y(from));
      ctx.lineTo(side * 0.03, y(to));
      for (let k = 0; k <= 7; k++) {
        const t = high + ((low - high) * k) / 7;
        ctx.lineTo(side * (0.03 * (1 - t ** 5) + rim(t)), y(t));
      }
      ctx.closePath();
    }
  }
  polygon(ctx, [[-0.035, 0.82], [0.035, 0.82], [0.06, 1], [-0.02, 1]]);
};

/** A fern-like branch of separate leaflets. */
const branch: Stencil = (ctx) => {
  for (let i = 0; i < 6; i++) {
    const y = 0.7 - i * 0.27;
    const length = 0.62 - i * 0.055;
    for (const side of [-1, 1]) {
      const [x0, y0] = [side * 0.07, y];
      const [x1, y1] = [side * (0.07 + length * 0.86), y - length * 0.62];
      const [nx, ny] = [(y1 - y0) * 0.24, -(x1 - x0) * 0.24];
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo((x0 + x1) / 2 + nx, (y0 + y1) / 2 + ny, x1, y1);
      ctx.quadraticCurveTo((x0 + x1) / 2 - nx, (y0 + y1) / 2 - ny, x0, y0);
      ctx.closePath();
    }
  }
  polygon(ctx, [[-0.03, 1], [0.03, 1], [0.018, -0.72], [-0.018, -0.72]]);
  ctx.moveTo(0, -0.74);
  ctx.quadraticCurveTo(0.16, -0.86, 0, -1.02);
  ctx.quadraticCurveTo(-0.16, -0.86, 0, -0.74);
  ctx.closePath();
};

/** A dove in flight: body, tail and feathered wings as separate openings. */
const bird: Stencil = (ctx) => {
  // Body and head
  ctx.moveTo(0.97, -0.13);
  ctx.lineTo(0.78, -0.22);
  ctx.bezierCurveTo(0.7, -0.4, 0.46, -0.38, 0.38, -0.2);
  ctx.bezierCurveTo(0.2, -0.02, -0.1, 0.0, -0.42, 0.14);
  ctx.bezierCurveTo(-0.2, 0.42, 0.3, 0.42, 0.56, 0.16);
  ctx.bezierCurveTo(0.7, 0.04, 0.78, -0.02, 0.78, -0.08);
  ctx.closePath();
  // Eye, wound the other way so it stays covered
  ctx.moveTo(0.66, -0.17);
  ctx.arc(0.62, -0.17, 0.045, 0, TAU);
  ctx.closePath();
  // A raised wing fanned out from the shoulder, and the tail
  for (let i = 0; i < 5; i++) petal(ctx, 0.27 - i * 0.12, -0.2 + i * 0.05, -1.28 - i * 0.3, 0.86 - i * 0.075, 0.105);
  for (let i = 0; i < 3; i++) petal(ctx, -0.48 + i * 0.02, 0.14 + i * 0.075, Math.PI + 0.14 - i * 0.24, 0.52, 0.06);
};

/** An arrow with a flighted tail; bridges hold the shaft. */
const arrow: Stencil = (ctx) => {
  polygon(ctx, [[0.96, 0], [0.24, -0.62], [0.36, -0.045], [0.6, -0.045], [0.6, 0.045], [0.36, 0.045], [0.24, 0.62]]);
  polygon(ctx, [[0.3, -0.13], [-0.3, -0.13], [-0.3, 0.13], [0.3, 0.13]]);
  for (const x of [-0.42, -0.66, -0.9]) {
    for (const side of [-1, 1]) polygon(ctx, [[x + 0.06, side * 0.03], [x - 0.12, side * 0.34], [x + 0.04, side * 0.34], [x + 0.2, side * 0.03]]);
  }
};

/** Five separate kites, the classic way to keep a star from falling out of its card. */
const star: Stencil = (ctx) => {
  for (let i = 0; i < 5; i++) {
    const at = (r: number, offset: number): readonly [number, number] => {
      const angle = -Math.PI / 2 + ((i + offset) / 5) * TAU;
      return [Math.cos(angle) * r, Math.sin(angle) * r];
    };
    polygon(ctx, [at(1, 0), at(0.42, 0.44), at(0.07, 0), at(0.42, -0.44)]);
  }
};

const smallStar: Stencil = (ctx) => {
  polygon(
    ctx,
    Array.from({ length: 10 }, (_, i) => {
      const angle = -Math.PI / 2 + (i / 10) * TAU;
      const r = i % 2 ? 0.42 : 0.95;
      return [Math.cos(angle) * r, Math.sin(angle) * r] as const;
    }),
  );
};

const chevron: Stencil = (ctx) => {
  for (const x of [-0.6, 0.1]) polygon(ctx, [[x, -0.7], [x + 0.3, -0.7], [x + 0.8, 0], [x + 0.3, 0.7], [x, 0.7], [x + 0.5, 0]]);
};

const HEROES = [leaf, bird, branch, star, bird, leaf];
const SUPPORT = [star, arrow, leaf, bird, branch, arrow];
const FILLER = [smallStar, chevron, smallStar];

/** Loose droplets around the middle of a spray, thinning out with distance. */
function speckle(ctx: Ctx, random: Rand, count: number, inner: number, outer: number, pixel: number): void {
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const [turn, far, size] = [random() * TAU, random(), random()];
    const reach = inner + (outer - inner) * far ** 1.7;
    const r = Math.max(pixel * 0.42, (0.0035 + size ** 5 * 0.02) * (1.15 - far * 0.5));
    const [x, y] = [Math.cos(turn) * reach, Math.sin(turn) * reach];
    if (r < pixel) ctx.rect(x - r, y - r, r * 2, r * 2);
    else {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
  }
  ctx.fill();
}

/** A soft cloud of paint, uneven like a real can. */
function cloud(ctx: Ctx, random: Rand, color: string, reach: number, strength: number, pixel: number): void {
  for (let i = 0; i < 4; i++) {
    const [turn, off, size] = [random() * TAU, random(), random()];
    const [x, y] = i === 0 ? [0, 0] : [Math.cos(turn) * off * reach * 0.42, Math.sin(turn) * off * reach * 0.42];
    const r = reach * (i === 0 ? 1 : 0.5 + size * 0.28);
    const paint = ctx.createRadialGradient(x, y, 0, x, y, r);
    paint.addColorStop(0, withAlpha(color, 0.85 * strength));
    paint.addColorStop(0.45, withAlpha(color, 0.62 * strength));
    paint.addColorStop(0.75, withAlpha(color, 0.2 * strength));
    paint.addColorStop(1, withAlpha(color, 0));
    ctx.fillStyle = paint;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  ctx.fillStyle = color;
  const count = Math.round(Math.min(1500, 14 / pixel));
  speckle(ctx, random, count, reach * 0.35, reach * 1.32, pixel);
}

/** Paint that went on too thick and ran. */
function runs(ctx: Ctx, random: Rand, color: string, amount: number, reach: number, y0: number, up: number): void {
  ctx.fillStyle = color;
  for (let i = 0; i < 4; i++) {
    const [place, long, thick, chance] = [random(), random(), random(), random()];
    if (chance >= amount) continue;
    const x = (place - 0.5) * reach * 1.2;
    const w = 0.014 + thick * 0.014;
    const length = 0.4 + long * 0.75;
    ctx.save();
    ctx.rotate(up);
    ctx.beginPath();
    ctx.moveTo(x, y0 - 0.1);
    ctx.quadraticCurveTo(x - w, y0 + 0.05, x - w * 0.8, y0 + length * 0.6);
    ctx.lineTo(x - w * 1.25, y0 + length);
    ctx.arc(x, y0 + length, w * 1.25, Math.PI, 0, true);
    ctx.lineTo(x + w * 0.8, y0 + length * 0.6);
    ctx.quadraticCurveTo(x + w, y0 + 0.05, x, y0 - 0.1);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

// scheme-mode: semantic — bg wall, foreground spray colours in layers
export const sprayStencilLayers: PatternGenerator = {
  name: 'spray-stencil-layers',
  displayName: 'Spray Stencil Layers',
  description:
    'Street-art stencils of leaves, birds, arrows and stars in layered spray paint: crisp cut edges with bridges, fuzzy overspray clouds, speckles and a few paint runs on a wall.',
  paramDefs,

  generate(ctx: Ctx, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stencilSize = getParam(options, paramDefs, 'stencilSize');
    const overspray = getParam(options, paramDefs, 'overspray');
    const drips = getParam(options, paramDefs, 'drips');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);

    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = visible.length > 0 ? visible : [fgColors[0]];
    const order = Math.floor(setting() * HEROES.length);
    const layers = [
      { tiers: [{ radius: 0.24 * stencilSize, jitter: 0.12, fill: 0.95 }], set: HEROES, masked: 1, gap: 0.06 },
      { tiers: [{ radius: 0.15 * stencilSize, jitter: 0.2, fill: 0.62 }, { radius: 0.05 * stencilSize, jitter: 0.3, fill: 0.4 }], set: SUPPORT, masked: 0.12, gap: 0.03 },
    ];
    for (const { tiers, set, masked, gap } of layers) {
      const items = tossLayout(rand, { width, height, granularity, gap, tiers });
      for (const { x, y, r, rotation, tier, rand: random } of items) {
        const [pick, hue, look, flip, fade, blend] = Array.from({ length: 6 }, random);
        const color = pool[Math.floor(hue * pool.length)];
        const stencil = tier === 1 ? FILLER[Math.floor(pick * FILLER.length)] : set[(Math.floor(pick * set.length) + order) % set.length];
        const turn = stencil === bird ? (rotation / TAU - 0.5) * 0.9 : stencil === star ? rotation : (rotation / TAU - 0.5) * 2.4;
        const pixel = 1 / r;
        const [mist, dust, run, tint] = Array.from({ length: 4 }, () => forkRand(random));
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(turn);
        ctx.scale(flip < 0.5 ? -r : r, r);
        const up = flip < 0.5 ? turn : -turn;

        if (look < masked) {
          // Sprayed over a mask: a fuzzy cloud with a sharp empty shape in it.
          const reach = 0.86 + 0.48 * overspray;
          ctx.save();
          ctx.beginPath();
          ctx.rect(-3, -3, 6, 6);
          stencil(ctx);
          ctx.clip('evenodd');
          cloud(ctx, mist, color, reach, 1, pixel);
          runs(ctx, run, color, drips, reach * 0.8, 0.4, up);
          ctx.restore();
        } else {
          // Sprayed through the opening: full colour inside, only stray mist outside.
          ctx.save();
          ctx.fillStyle = withAlpha(color, 0.5);
          speckle(ctx, dust, Math.round(Math.min(420, 4 / pixel) * overspray), 0.55, 1 + 0.45 * overspray, pixel);
          ctx.restore();
          runs(ctx, run, color, tier === 1 ? 0 : drips * 0.7, 0.4, 0, up);
          ctx.beginPath();
          stencil(ctx);
          ctx.fillStyle = bg;
          ctx.fill();
          ctx.save();
          ctx.clip();
          ctx.fillStyle = withAlpha(color, 0.78);
          ctx.fillRect(-1.2, -1.2, 2.4, 2.4);
          cloud(ctx, mist, color, 1.05, 0.9, pixel);
          // A second can fades in from one end.
          const others = withoutColor(pool, color);
          const second = others.length > 1 || others[0] !== color ? others[Math.floor(blend * others.length)] : lerpColor(color, bg, 0.45);
          if (fade < 0.55 && tier === 0) {
            ctx.translate(fade < 0.28 ? -0.75 : 0.35, 0.62);
            cloud(ctx, tint, second, 0.95, 0.95, pixel);
          }
          ctx.restore();
        }
        ctx.restore();
      }
    }
  },
};
