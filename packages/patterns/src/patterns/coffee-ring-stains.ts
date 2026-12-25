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
import { blobPoints, forkRand, tossLayout, traceClosedPath, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const DEFAULT_STRENGTH = 0.65;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ringSize', label: 'Ring Size', min: 0.8, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stainStrength', label: 'Stain Strength', min: 0.35, max: 1, step: 0.05, defaultValue: DEFAULT_STRENGTH },
  { type: 'slider', key: 'drips', label: 'Drips and Splashes', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Around = (angle: number) => number;

const bodyAlpha = (strength: number) => 0.52 * strength;
const rimAlpha = (strength: number) => Math.min(1, 0.95 * strength + 0.1);

/** Smooth noise around a circle, about -1 to 1, with no seam. */
function ringNoise(rand: Rand, from: number, to: number): Around {
  const random = forkRand(rand);
  const waves = Array.from({ length: to - from + 1 }, (_, i) => ({
    turns: from + i,
    phase: random() * TAU,
    strength: 0.6 + random() * 0.8,
  }));
  const total = waves.reduce((sum, wave) => sum + wave.strength, 0) * 0.62;
  return (angle) => waves.reduce((sum, wave) => sum + Math.sin(angle * wave.turns + wave.phase) * wave.strength, 0) / total;
}

/** Fill the band between two outlines that run around the origin. */
function fillBand(ctx: Ctx, outer: Around, inner: Around, steps: number): void {
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * TAU;
    const r = outer(angle);
    if (i === 0) ctx.moveTo(Math.cos(angle) * r, Math.sin(angle) * r);
    else ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
  }
  ctx.closePath();
  for (let i = steps; i >= 0; i--) {
    const angle = (i / steps) * TAU;
    const r = inner(angle);
    if (i === steps) ctx.moveTo(Math.cos(angle) * r, Math.sin(angle) * r);
    else ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * The mark of one wet cup. Coffee dries darkest at its edges, so the band is
 * pale in the middle, with a dark line where the liquid stopped. `thickness`
 * above 1 widens the band and its lines, for rings too small to show them.
 */
function drawRing(ctx: Ctx, rand: Rand, color: string, strength: number, radius: number, thickness: number): void {
  const random = forkRand(rand);
  const shape = ringNoise(rand, 2, 4);
  const wet = ringNoise(rand, 1, 4);
  const ragged = ringNoise(rand, 7, 17);
  const fine = ringNoise(rand, 19, 31);
  const pool = random() * TAU;
  const poolSize = 0.05 + random() * 0.09;
  const gapAt = pool + Math.PI * (0.7 + random() * 0.6);
  const gapWidth = random() * 1.05 - 0.1;
  const washed = random() < 0.45;
  const bump = (angle: number, center: number, width: number) => {
    const d = Math.atan2(Math.sin(angle - center), Math.cos(angle - center)) / width;
    return Math.exp(-d * d);
  };
  /** How much liquid sat here: 0 leaves the paper bare. */
  const wetness = (angle: number) => {
    const gap = gapWidth > 0 ? 1 - Math.min(1, 1.35 * bump(angle, gapAt, gapWidth)) : 1;
    return Math.max(0, Math.min(1, (0.62 + wet(angle) * 0.5 + bump(angle, pool, 0.6) * 0.5) * gap));
  };
  const middle = (angle: number) => 1 + shape(angle) * 0.012;
  const half = (angle: number) => {
    const w = wetness(angle);
    return w <= 0.06 ? 0 : (0.016 + 0.06 * w) * thickness;
  };
  const outer: Around = (angle) =>
    middle(angle) + half(angle) * (1 + ragged(angle) * 0.22 + fine(angle) * 0.08) + bump(angle, pool, 0.55) * poolSize * 0.45;
  const inner: Around = (angle) =>
    middle(angle) - half(angle) * (1 + ragged(angle + 2) * 0.35 + fine(angle + 1) * 0.1) - bump(angle, pool + 0.15, 0.42) * poolSize * 0.7;
  // Small rings need fewer points, which keeps a high granularity fast.
  const steps = Math.round(Math.max(64, Math.min(220, 40 + radius * 1.5)));

  if (washed) {
    // A thin film that ran under the cup from the wettest side.
    ctx.fillStyle = withAlpha(color, 0.17 * strength);
    fillBand(ctx, inner, (angle) => 0.93 - 0.75 * bump(angle, pool, 1.15) + 0.03 * ragged(angle), steps);
  }
  ctx.fillStyle = withAlpha(color, bodyAlpha(strength));
  fillBand(ctx, outer, inner, steps);

  const edge = (angle: number) =>
    half(angle) > 0 ? (0.004 + 0.018 * wetness(angle) * (1 + 0.5 * ragged(angle))) * thickness : 0;
  ctx.fillStyle = withAlpha(color, rimAlpha(strength));
  fillBand(ctx, outer, (angle) => outer(angle) - edge(angle) * 1.25, steps);
  fillBand(ctx, (angle) => inner(angle) + edge(angle + 0.7) * 0.8, inner, steps);
  // Second drying line inside the band.
  ctx.fillStyle = withAlpha(color, 0.4 * strength);
  fillBand(
    ctx,
    (angle) => middle(angle) + half(angle) * 0.3 * ragged(angle) + edge(angle) * 0.7,
    (angle) => middle(angle) + half(angle) * 0.3 * ragged(angle),
    steps,
  );
}

/** Dried drop: pale inside with a dark rim. A `tail` above 0 makes it a splash that points along +x. */
function drawDrop(ctx: Ctx, rand: Rand, color: string, r: number, strength: number, tail: number): void {
  const random = forkRand(rand);
  const points = blobPoints(rand, { x: 0, y: 0, rx: r, ry: r * (0.86 + random() * 0.14), points: 8, irregularity: 0.07 });
  const tip = r * (1.6 + tail * 2.4);
  const bend = (random() - 0.5) * r * 0.8;
  ctx.beginPath();
  if (tail > 0) {
    ctx.moveTo(tip, bend);
    ctx.bezierCurveTo(tip * 0.55, bend * 0.4 - r * 0.12, r * 0.7, -r * 0.75, -r * 0.1, -r * 0.8);
    ctx.bezierCurveTo(-r * 1.15, -r * 0.75, -r * 1.1, r * 0.8, -r * 0.05, r * 0.82);
    ctx.bezierCurveTo(r * 0.75, r * 0.7, tip * 0.55, bend * 0.4 + r * 0.12, tip, bend);
    ctx.closePath();
  } else {
    traceClosedPath(ctx, points);
  }
  ctx.fillStyle = withAlpha(color, bodyAlpha(strength));
  ctx.fill();
  ctx.strokeStyle = withAlpha(color, rimAlpha(strength));
  ctx.lineWidth = r * 0.14;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

/** The colour whose hue lies closest to coffee. */
function brownest(colors: readonly string[]): string {
  const distance = (color: string) => {
    const rgb = hexToRgb(color);
    const { h } = rgbToHsl(...rgb);
    // HSL calls a pale cream saturated, so measure greyness by the channel spread.
    const grey = Math.max(...rgb) - Math.min(...rgb) < 48;
    return Math.abs(((h - 28 + 540) % 360) - 180) + (grey ? 180 : 0);
  };
  return colors.reduce((best, color) => (distance(color) < distance(best) ? color : best));
}

/** The weakest stain whose band and rim still show in this colour on this paper. */
function faintestStrength(color: string, bg: string): number {
  // A mid-tone colour only gets near 2.4 when almost opaque, so ask less of it.
  const rimTarget = Math.min(2.4, contrastRatio(color, bg) ** 0.55);
  for (let strength = 0.2; strength < DEFAULT_STRENGTH; strength += 0.05) {
    const rim = contrastRatio(lerpColor(bg, color, rimAlpha(strength)), bg);
    const body = contrastRatio(lerpColor(bg, color, bodyAlpha(strength)), bg);
    if (rim >= rimTarget && body >= 1.3) return strength;
  }
  return DEFAULT_STRENGTH - 0.05;
}

// scheme-mode: semantic — bg + all fgColors from palette
export const coffeeRingStains: PatternGenerator = {
  name: 'coffee-ring-stains',
  displayName: 'Coffee Ring Stains',
  description:
    'Overlapping coffee cup rings with uneven, darker dried edges, broken arcs, pooled spots, drops and splashes on paper. Cafe, desk, tea stain, grunge texture.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const ringSize = getParam(options, paramDefs, 'ringSize');
    const stainStrength = getParam(options, paramDefs, 'stainStrength');
    const drips = getParam(options, paramDefs, 'drips');
    const granularity = getParam(options, paramDefs, 'granularity');

    // One brew does most of the staining: usually the brownest colour that shows well.
    const strong = fgColors.filter((color) => contrastRatio(color, bg) >= 3);
    const brews = strong.length > 0 ? strong : fgColors;
    const scene = forkRand(rand);
    const anyBrew = brews[Math.floor(scene() * brews.length)];
    const main = scene() < 0.6 ? brownest(brews) : anyBrew;
    const others = brews.filter((color) => color !== main);
    const pickOther = () => {
      const at = scene();
      return others[Math.floor(at * others.length)] ?? main;
    };
    const second = pickOther();
    const third = pickOther();

    // The low half of the control runs from "just visible" up to the default.
    const strengths = new Map(
      [main, second, third].map((color) => {
        const faintest = faintestStrength(color, bg);
        const t = (stainStrength - 0.2) / (DEFAULT_STRENGTH - 0.2);
        return [color, t < 1 ? faintest + (DEFAULT_STRENGTH - faintest) * t : stainStrength];
      }),
    );
    const shortSide = Math.min(width, height);

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.0,
      tiers: [
        { radius: 0.2, jitter: 0.22, fill: 0.85 },
        { radius: 0.11, jitter: 0.25, fill: 0.55 },
        { radius: 0.03, jitter: 0.5, fill: 0.3 },
        { radius: 0.009, jitter: 0.6, fill: 0.22 },
      ],
    });
    for (const item of items) {
      const random = item.rand;
      const brew = random();
      const color = brew < 0.72 ? main : brew < 0.87 ? second : third;
      const strength = strengths.get(color) ?? stainStrength;
      const amount = random();
      const lift = random() * TAU;
      const slide = random();
      const again = random();
      const ringRand = forkRand(random);
      const splashRand = forkRand(random);
      ctx.save();
      ctx.translate(item.x, item.y);

      if (item.tier >= 2) {
        if (amount < drips * 1.1) {
          const r = item.r * (0.45 + 0.6 * drips);
          ctx.rotate(item.rotation);
          drawDrop(ctx, splashRand, color, r, strength, item.tier === 2 && again < 0.35 ? 0.2 + slide : 0);
        }
        ctx.restore();
        continue;
      }

      const r = item.r * (item.tier === 0 ? 1.12 : 1.02) * ringSize;
      // Fine lines fade on small rings, so those get a wider band and a stronger stain.
      const small = Math.max(0, Math.min(1, (0.08 - r / shortSide) / 0.05));
      const ringStrength = strength + Math.max(0, 0.95 - strength) * 0.7 * small;
      const stamp = (dx: number, dy: number, share: number) => {
        ctx.save();
        ctx.translate(dx, dy);
        ctx.scale(r, r);
        drawRing(ctx, ringRand, color, ringStrength * share, r, 1 + 0.9 * small);
        ctx.restore();
      };
      // The same cup set down again a little further on, each time with less coffee under it.
      if (again < 0.55) stamp(Math.cos(lift) * r * (0.3 + slide * 0.7), Math.sin(lift) * r * (0.3 + slide * 0.7), 0.62 + 0.13 * small);
      stamp(0, 0, 1);

      // Splashes thrown out from the rim.
      const splash = forkRand(splashRand);
      for (let i = 0; i < 9; i++) {
        const angle = lift + (splash() - 0.5) * 1.1;
        const distance = r * (1.12 + splash() * 0.5);
        const size = r * (0.012 + splash() ** 3 * 0.06);
        const shown = splash() < drips * 1.2;
        if (!shown) continue;
        ctx.save();
        ctx.translate(Math.cos(angle) * distance, Math.sin(angle) * distance);
        ctx.rotate(angle);
        drawDrop(ctx, splash, color, size, strength, i % 3 === 0 ? 0.6 : 0);
        ctx.restore();
      }
      ctx.restore();
    }
  },
};
