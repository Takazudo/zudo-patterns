import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cloudSize', label: 'Cloud Size', min: 10, max: 40, step: 1, defaultValue: 25 },
  { type: 'slider', key: 'puffiness', label: 'Puffiness', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'layers', label: 'Layers', min: 1, max: 5, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Clouds are wide, so they are tossed in a space stretched this much upwards. */
const STRETCH = 1.55;
const MAX_LAYERS = 5;

interface Point {
  x: number;
  y: number;
}

/**
 * The places where one puff meets the next, from the left end of the flat base
 * over the top to the right end. `half` is half the width, `tall` the height.
 */
function cloudJoints(half: number, tall: number, rand: Rand): Point[] {
  const rolls = Array.from({ length: 10 }, rand);
  const count = 5 + Math.floor(rolls[0] * 3);
  const crown = (rolls[1] - 0.5) * 0.5;
  // Middle puffs are wider than the ones at the ends.
  const weights = Array.from({ length: count }, (_, i) => (0.6 + 0.55 * Math.sin(((i + 0.5) / count) * Math.PI)) * (0.72 + rolls[2 + i] * 0.56));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let turned = 0;
  return [0, ...weights].map((weight) => {
    turned += weight / total;
    const angle = Math.PI * (1 - turned);
    const rise = Math.max(0, Math.sin(angle));
    return { x: (Math.cos(angle) + crown * rise * rise * 0.6) * half, y: -tall * rise ** 0.8 };
  });
}

/** Trace round puffs over the joints and one flat edge below. `bulge` 0.5 makes half circles. */
function traceCloud(ctx: CanvasRenderingContext2D, joints: readonly Point[], bulge: number) {
  ctx.beginPath();
  ctx.moveTo(joints[0].x, joints[0].y);
  for (let i = 1; i < joints.length; i++) {
    const [from, to] = [joints[i - 1], joints[i]];
    const chord = Math.hypot(to.x - from.x, to.y - from.y);
    const high = chord * bulge;
    const radius = (chord * chord) / 8 / high + high / 2;
    // The arc's centre lies on the inner side, `radius - high` from the chord.
    const cx = (from.x + to.x) / 2 - ((to.y - from.y) / chord) * (radius - high);
    const cy = (from.y + to.y) / 2 + ((to.x - from.x) / chord) * (radius - high);
    ctx.arc(cx, cy, radius, Math.atan2(from.y - cy, from.x - cx), Math.atan2(to.y - cy, to.x - cx));
  }
  ctx.closePath();
}

// scheme-mode: semantic — bg sky and contour lines, foreground colours for the cloud layers
export const puffyCloudStack: PatternGenerator = {
  name: 'puffy-cloud-stack',
  displayName: 'Puffy Cloud Stack',
  description:
    'Big flat clouds stacked in layers, each with a scalloped top, a flat base and a thin inner contour, drifting among small puffs, sun discs and wind lines. A calm graphic sky illustration.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cloudSize = getParam(options, paramDefs, 'cloudSize') / 100;
    const puffiness = getParam(options, paramDefs, 'puffiness');
    const layers = getParam(options, paramDefs, 'layers');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const unit = Math.min(width, height) / granularity;
    const bulge = 0.12 + puffiness * 0.42;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const items = tossLayout(rand, {
      width,
      height: height * STRETCH,
      granularity: Math.min(width, height * STRETCH) / unit,
      gap: cloudSize * 0.08,
      tiers: [
        { radius: cloudSize, jitter: 0.12, fill: 0.85 },
        { radius: cloudSize * 0.46, jitter: 0.18, fill: 0.85 },
        { radius: cloudSize * 0.17, jitter: 0.25, fill: 0.4 },
      ],
    });
    items.sort((a, b) => a.y - b.y);

    for (const item of items) {
      const x = item.x;
      const y = item.y / STRETCH;
      const r = item.r;
      const kind = item.rand();
      const line = r * (item.tier === 0 ? 0.026 : item.tier === 1 ? 0.036 : 0.07);
      const colorAt = Math.floor(item.rand() * pool.length);

      if (item.tier === 2 && kind < 0.62) {
        const color = pool[colorAt];
        if (kind < 0.18) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(x, y, r * 0.5, 0, TAU);
          ctx.fill();
        } else {
          // Wind lines
          ctx.strokeStyle = color;
          ctx.lineWidth = line * 2;
          ctx.beginPath();
          ctx.moveTo(x - r, y - r * 0.18);
          ctx.lineTo(x + r * 0.45, y - r * 0.18);
          ctx.moveTo(x - r * 0.4, y + r * 0.18);
          ctx.lineTo(x + r, y + r * 0.18);
          ctx.stroke();
        }
        continue;
      }

      const count = item.tier === 0 ? layers : item.tier === 1 ? Math.ceil(layers / 2) : 1;
      const base = y + r * 0.34;
      const clouds = Array.from({ length: MAX_LAYERS }, (_, layer) => {
        const shift = (item.rand() - 0.5) * 0.5;
        const half = r * (0.93 - layer * 0.1);
        return { shift: shift * layer * 0.35 * r, joints: cloudJoints(half * 0.88, r * 0.42, item.rand) };
      });
      // The back layer is the highest and is painted first.
      const lift = Math.min(0.24, 0.56 / Math.max(1, count - 1)) * r;
      for (let layer = count - 1; layer >= 0; layer--) {
        const { shift, joints } = clouds[layer];
        const color = pool.length > 1 ? pool[(colorAt + layer) % pool.length] : lerpColor(bg, pool[0], 1 - layer * 0.26);
        ctx.save();
        ctx.translate(x + shift, base - layer * lift + (count - 1) * lift * 0.2);
        traceCloud(ctx, joints, bulge);
        ctx.strokeStyle = bg;
        ctx.lineWidth = line * 2.4;
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fill();
        // Two strokes inside the shape leave a thin contour that follows every puff.
        ctx.clip();
        ctx.strokeStyle = contrastingColor(color, [bg, ...pool], 1.6);
        ctx.lineWidth = line * 7;
        ctx.stroke();
        ctx.strokeStyle = color;
        ctx.lineWidth = line * 5;
        ctx.stroke();
        ctx.restore();
      }
    }
  },
};
