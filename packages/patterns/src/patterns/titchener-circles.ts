import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Base size of one Ebbinghaus cluster (center-to-center spacing) in px.
    // Granularity divides this so higher granularity = larger, fewer clusters.
    key: 'cellSize',
    label: 'Cluster Size',
    type: 'slider',
    min: 70,
    max: 220,
    step: 5,
    defaultValue: 120,
  },
  {
    // Number of surrounding "flanker" circles ringing each central target.
    key: 'flankerCount',
    label: 'Flanker Count',
    type: 'slider',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    // Radius of the central target circle as a fraction of the cluster half-cell.
    // The target is IDENTICAL in every cluster — the surround size is what shifts.
    key: 'targetRatio',
    label: 'Target Size',
    type: 'slider',
    min: 0.1,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
];

/**
 * Ebbinghaus / Titchener-circles illusion. A checkerboard of clusters, each with
 * one IDENTICAL central target circle. Clusters alternate between being ringed by
 * LARGE flankers (which make the target look small) and SMALL flankers (which make
 * the same target look large). Because every target is drawn at the same radius,
 * the apparent size difference is purely a size-contrast illusion of the surround.
 */
// scheme-mode: semantic — bg + target/flanker colors from fg pool
export const titchenerCircles: PatternGenerator = {
  name: 'titchener-circles',
  displayName: 'Titchener Circles',
  description:
    'Ebbinghaus illusion grid: identical central circles ringed alternately by large or small flankers, so the same target appears to swell or shrink with its surround.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const flankerCount = Math.max(3, Math.round(getParam(options, paramDefs, 'flankerCount')));
    const targetRatio = getParam(options, paramDefs, 'targetRatio');
    const cell = Math.max(20, getParam(options, paramDefs, 'cellSize') / granularity);

    const targetColor = fgColors[0 % fgColors.length];
    const flankerLarge = fgColors[1 % fgColors.length];
    const flankerSmall = fgColors[2 % fgColors.length];

    const half = cell / 2;
    // Identical target radius everywhere — the illusion lives in the surround.
    const targetR = Math.max(1.5, half * targetRatio);
    const largeFlankR = half * 0.42;
    const smallFlankR = half * 0.13;
    // Place flankers so they hug the target without overlapping it.
    const largeRing = targetR + largeFlankR + half * 0.14;
    const smallRing = targetR + smallFlankR + half * 0.1;

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + half;
        const cy = row * cell + oy + half;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const largeSurround = (row + col) % 2 === 0;
        const flankR = largeSurround ? largeFlankR : smallFlankR;
        const ring = largeSurround ? largeRing : smallRing;
        ctx.fillStyle = largeSurround ? flankerLarge : flankerSmall;

        // Consume a rand() draw unconditionally for a stable per-cluster phase jitter.
        const phase = rand() * Math.PI * 2;
        for (let k = 0; k < flankerCount; k++) {
          const a = phase + (k / flankerCount) * Math.PI * 2;
          const fx = cx + Math.cos(a) * ring;
          const fy = cy + Math.sin(a) * ring;
          ctx.beginPath();
          ctx.arc(fx, fy, flankR, 0, Math.PI * 2);
          ctx.fill();
        }

        // Central identical target last, so it sits on top.
        ctx.fillStyle = targetColor;
        ctx.beginPath();
        ctx.arc(cx, cy, targetR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
