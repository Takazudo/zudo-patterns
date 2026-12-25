import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createNoise2D, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, paintBlend, tossLayout } from '@takazudo/zudo-patterns-sdk/illustration';
import type { Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
type Noise = (x: number, y: number) => number;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'swipeWidth', label: 'Swipe Width', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'overlap', label: 'Overlap', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'streak', label: 'Streaks', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  granularityParam({ min: 0.7 }),
];

interface Pass {
  x: number;
  y: number;
  angle: number;
  half: number;
  width: number;
  /** Where the pass reads the shared noise. */
  offset: number;
}

/** One pull of a chisel-tip marker: straight sides, square ends, a few dry slits near the finish. */
function swipe(ctx: CanvasRenderingContext2D, noise: Noise, rand: Rand, pass: Pass, streak: number): void {
  const { x, y, angle, half, width, offset } = pass;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const bow = (rand() - 0.5) * width * 0.35;
  const skew = [(rand() - 0.5) * width * 0.35, (rand() - 0.5) * width * 0.35];
  const at = (along: number, aside: number) => {
    const t = along / half;
    const side = aside + bow * (1 - t * t) + noise(along / (width * 2.4) + offset, offset) * width * 0.05;
    return [x + cos * along - sin * side, y + sin * along + cos * side] as const;
  };
  const steps = 28;
  const edge = (way: number, i: number) => {
    const t = (i / steps) * 2 - 1;
    const slant = (t < 0 ? skew[0] : skew[1]) * way * Math.abs(t) ** 6;
    const rough = noise(i * 0.7 + offset, way * 9 + offset) * width * 0.014;
    return at(t * half + slant, way * width * 0.5 + rough);
  };
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const p = edge(-1, i);
    if (i === 0) ctx.moveTo(...p);
    else ctx.lineTo(...p);
  }
  for (let i = steps; i >= 0; i--) ctx.lineTo(...edge(1, i));
  ctx.closePath();
  // Slits run against the outline's winding, so they stay unpainted.
  for (let i = 0; i < 9; i++) {
    const side = (rand() - 0.5) * 0.86;
    const length = 0.15 + rand() ** 2 * 1.1;
    const thin = 0.006 + rand() * 0.016;
    const end = 1 - rand() * rand() * 0.5;
    const shown = streak * 1.6 - i / 9;
    if (shown <= 0) continue;
    const from = Math.max(-0.9, end - length * (0.5 + streak)) * half;
    const to = Math.min(end, 0.985) * half;
    const thick = width * thin * Math.min(1, 0.4 + shown) * (0.7 + streak);
    ctx.moveTo(...at(from, side * width));
    ctx.lineTo(...at(from + (to - from) * 0.5, side * width + thick));
    ctx.lineTo(...at(to, side * width + thick * 0.8));
    ctx.lineTo(...at(to, side * width - thick * 0.8));
    ctx.lineTo(...at(from + (to - from) * 0.5, side * width - thick));
    ctx.closePath();
  }
  ctx.fill();
}

// scheme-mode: semantic — bg + all visible fgColors from palette, mixed where swipes cross
export const markerSwipeOverlaps: PatternGenerator = {
  name: 'marker-swipe-overlaps',
  displayName: 'Marker Swipe Overlaps',
  description:
    'Broad felt-tip marker and highlighter swipes with square ends: side-by-side passes with a deeper seam, dry streaks at the finish, and stronger colour wherever two swipes cross.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const swipeWidth = getParam(options, paramDefs, 'swipeWidth');
    const overlap = getParam(options, paramDefs, 'overlap');
    const streak = getParam(options, paramDefs, 'streak');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(forkRand(rand));
    const visible = fgColors.filter((color) => contrastRatio(bg, color) >= 1.5);
    const colors = visible.length > 0 ? visible : [contrastingColor(bg, fgColors)];

    const unit = Math.min(width, height) / granularity;
    const mood = forkRand(rand);
    const lean = (mood() - 0.5) * 0.9;
    const middle = {
      x: width / 2 + (mood() - 0.5) * unit * 0.2,
      y: height / 2 + (mood() - 0.5) * unit * 0.06,
      r: unit * 0.36,
      rotation: 0,
      tier: 0,
      rand: mood,
    };
    const layers = [0, 1].map((layer) =>
      tossLayout(rand, {
        width,
        height,
        granularity,
        gap: 0.02,
        accept: layer === 0 ? (x, y, r) => Math.hypot(x - middle.x, y - middle.y) > r + middle.r : undefined,
        tiers:
          layer === 0
            ? [
                { radius: 0.3, jitter: 0.12 },
                { radius: 0.15, jitter: 0.2, fill: 0.7 },
                { radius: 0.05, jitter: 0.3, fill: 0.4 },
              ]
            : [
                { radius: 0.27, jitter: 0.2, fill: 0.15 + overlap * 0.75 },
                { radius: 0.14, jitter: 0.2, fill: overlap * 0.5 },
              ],
      }),
    );
    layers[0].unshift(middle);

    ctx.save();
    // Marker ink is see-through: a second layer deepens the first. On dark paper it glows instead.
    ctx.globalAlpha = 0.86;
    layers.forEach((items, layer) => {
      for (const { x, y, r, tier, rotation, rand: own } of items) {
        const color = colors[Math.floor(own() * colors.length)];
        ctx.fillStyle = color;
        ctx.globalCompositeOperation = paintBlend(color, bg);
        const turn = (rotation / TAU - 0.5) * 0.5;
        const angle = lean + turn + (layer === 1 ? 1.15 + own() * 0.7 : 0) + (own() < 0.5 ? Math.PI : 0);
        const passes = tier === 0 ? 2 + Math.floor(own() * 2) : tier === 1 ? 1 + Math.floor(own() * 2) : 1;
        const tip = r * (tier === 0 ? 0.4 : tier === 1 ? 0.52 : 0.75) * swipeWidth;
        const pitch = tip * (1 - 0.04 - overlap * 0.24);
        for (let i = 0; i < passes; i++) {
          const aside = (i - (passes - 1) / 2) * pitch;
          const along = (own() - 0.5) * r * 0.3;
          swipe(
            ctx,
            noise,
            own,
            {
              x: x - Math.sin(angle) * aside + Math.cos(angle) * along,
              y: y + Math.cos(angle) * aside + Math.sin(angle) * along,
              // A hand goes back and forth, so every other pass runs the other way.
              angle: angle + (i % 2) * Math.PI + (own() - 0.5) * 0.09,
              half: r * (0.88 + own() * 0.24) * (tier === 0 ? 1.12 : 1),
              width: tip,
              offset: own() * 200,
            },
            streak,
          );
        }
      }
    });
    ctx.restore();
  },
};
