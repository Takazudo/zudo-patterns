import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Band Count',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'resolution',
    label: 'Curve Resolution',
    min: 20,
    max: 200,
    step: 10,
    defaultValue: 80,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Streamgraph Bands — stacked flowing data bands swelling and pinching around
 * a wandering centre baseline, the organic ThemeRiver ribbons of a streamgraph
 * time-series chart.
 */
// scheme-mode: indexed
export const streamgraph: PatternGenerator = {
  name: 'streamgraph',
  displayName: 'Streamgraph Bands',
  description: 'Stacked flowing data bands swelling and pinching around a wandering centre baseline, the organic ThemeRiver ribbons of a streamgraph time-series chart.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const noise = createNoise2D(rand);
    // Consume rand unconditionally for noise offsets per band
    const bandOffsets: number[] = [];
    for (let b = 0; b < 8; b++) {
      bandOffsets.push(rand() * 400);
    }
    const baselineOff = rand() * 300;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandCount = Math.max(2, Math.floor(getParam(options, paramDefs, 'bandCount')));
    const resolution = Math.floor(getParam(options, paramDefs, 'resolution'));
    // Granularity folds into the noise frequency (was 0.008 * granularity applied
    // at a pixel x of t*width). Route the sample x through centeredCoord so the
    // frequency zoom anchors at the horizontal canvas center instead of x=0.
    // baseScale = 0.008 * minDim so (px/minDim)*baseScale === px*0.008 at g=1.
    // Noise here is 1-D over x only (the band profiles run across x), so we use
    // centeredCoord's wx and ignore wy by design — y is passed as 0.
    const minDim = Math.min(width, height);
    const baseNoiseScale = 0.008 * minDim;

    // Compute band thicknesses and cumulative stack
    // Each band has a smooth noise-driven thickness profile across x
    const maxBandH = height / (bandCount * 0.8);

    // Wandering baseline
    const baseline: number[] = [];
    for (let i = 0; i <= resolution; i++) {
      const t = i / resolution;
      const { wx } = centeredCoord(t * width, 0, width, height, minDim, baseNoiseScale, granularity);
      const n = noise(wx + baselineOff, 0);
      baseline.push(height / 2 + n * height * 0.15);
    }

    // For each band, compute top and bottom curves
    const bandProfiles: { thickness: number[] }[] = [];
    for (let b = 0; b < bandCount; b++) {
      const thickness: number[] = [];
      for (let i = 0; i <= resolution; i++) {
        const t = i / resolution;
        const { wx } = centeredCoord(t * width, 0, width, height, minDim, baseNoiseScale, granularity);
        const n = noise(wx + bandOffsets[b % bandOffsets.length], b * 1.7);
        // thickness in [0.05, 1] normalized
        const thick = (n + 1) * 0.5 * maxBandH * 0.8 + maxBandH * 0.2;
        thickness.push(thick);
      }
      bandProfiles.push({ thickness });
    }

    // Stack bands using silhouette layout: center stack around baseline
    // Compute total thickness at each x
    const totalThickness: number[] = new Array(resolution + 1).fill(0);
    for (let b = 0; b < bandCount; b++) {
      for (let i = 0; i <= resolution; i++) {
        totalThickness[i] += bandProfiles[b].thickness[i];
      }
    }

    // Draw bands from bottom stack up
    let cumulativeTop: number[] = baseline.map((b, i) => b - totalThickness[i] / 2);

    for (let b = 0; b < bandCount; b++) {
      const colorIdx = b % fgColors.length;
      ctx.fillStyle = withAlpha(fgColors[colorIdx], 0.85);

      const bottomCurve = cumulativeTop.slice();
      const topCurve: number[] = [];
      for (let i = 0; i <= resolution; i++) {
        topCurve.push(cumulativeTop[i] + bandProfiles[b].thickness[i]);
      }

      // Draw filled band as a closed path
      ctx.beginPath();
      for (let i = 0; i <= resolution; i++) {
        const x = (i / resolution) * width;
        if (i === 0) ctx.moveTo(x, bottomCurve[i]);
        else ctx.lineTo(x, bottomCurve[i]);
      }
      for (let i = resolution; i >= 0; i--) {
        const x = (i / resolution) * width;
        ctx.lineTo(x, topCurve[i]);
      }
      ctx.closePath();
      ctx.fill();

      // Advance cumulative position
      cumulativeTop = topCurve.slice();
    }
  },
};
