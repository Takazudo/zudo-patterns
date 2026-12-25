import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Balloon body radius as a fraction of cell size (drives footprint).
  { type: 'slider', key: 'bodyScale', label: 'Balloon Size', min: 40, max: 130, step: 1, defaultValue: 78 },
  // Number of big spikes around each burst balloon.
  { type: 'slider', key: 'spikes', label: 'Spike Count', min: 7, max: 18, step: 1, defaultValue: 11 },
  // How far the spike tips jut out past the body, as a fraction of body radius.
  { type: 'slider', key: 'spikeLength', label: 'Spike Length', min: 0.3, max: 1.1, step: 0.02, defaultValue: 0.6 },
  // Outline stroke width in px (interior kept open).
  { type: 'slider', key: 'lineWidth', label: 'Outline Width', min: 1, max: 6, step: 0.5, defaultValue: 2.5 },
  colorOffsetParam(),
  granularityParam({ label: 'Balloon Density' }),
];

/**
 * Shout Burst Balloon — big jagged-spike "scream" balloons scattered across the
 * canvas. Each balloon is a star-burst outline (alternating outer spike tips and
 * inner notches) with an OPEN interior so a photo and text read through it. The
 * emotion lives entirely in the spiky silhouette.
 */
// scheme-mode: semantic — bg base, fg-colored burst outlines
export const shoutBurstBalloon: PatternGenerator = {
  name: 'shout-burst-balloon',
  displayName: 'Shout Burst Balloon',
  description: 'Big jagged-spike scream balloons with open interiors for photo + text',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bodyScale = getParam(options, paramDefs, 'bodyScale');
    const spikes = Math.round(getParam(options, paramDefs, 'spikes'));
    const spikeLength = getParam(options, paramDefs, 'spikeLength');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));

    // Granularity divides the cell so higher = smaller, denser balloons.
    const cell = Math.max(18, bodyScale / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Stagger odd rows for an organic scatter.
        const jitterX = (rand() - 0.5) * cell * 0.4;
        const jitterY = (rand() - 0.5) * cell * 0.4;
        const phase = rand() * Math.PI * 2;
        const colorIdx = Math.floor(rand() * fgColors.length);

        const cx = col * cell + cell / 2 + (row % 2 ? cell / 2 : 0) + jitterX;
        const cy = row * cell + cell / 2 + jitterY;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const inner = cell * 0.28;
        const outer = inner * (1 + spikeLength);

        ctx.strokeStyle = fgColors[(colorIdx + colorOffset) % fgColors.length];
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        const steps = spikes * 2;
        for (let i = 0; i < steps; i++) {
          const r = i % 2 === 0 ? outer : inner;
          const a = phase + (i / steps) * Math.PI * 2;
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
  },
};
