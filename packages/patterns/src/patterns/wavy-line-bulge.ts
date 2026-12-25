import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineSpacing',
    label: 'Line Spacing',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'tiltStrength',
    label: 'Tilt Strength',
    min: 0.1,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.6,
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

// scheme-mode: minimal-2
export const wavyLineBulge: PatternGenerator = {
  name: 'wavy-line-bulge',
  displayName: 'Wavy Line Bulge',
  description: 'Straight parallel rules that appear to swell into a sphere because alternating short dashes lean toward an unseen bulge, a Pinna-style illusory volume.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineSpacing = Math.max(4, getParam(options, paramDefs, 'lineSpacing') / granularity);
    const tiltStrength = getParam(options, paramDefs, 'tiltStrength');

    const fg = fgColors[0];
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.sqrt(cx * cx + cy * cy);

    const lineWidth = Math.max(1, lineSpacing * 0.35);
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = fg;
    ctx.lineCap = 'butt';

    // Draw horizontal lines with per-segment tilt following radial bulge gradient
    const numLines = Math.ceil(height / lineSpacing) + 4;
    const segmentLen = Math.max(4, lineSpacing * 0.8);

    for (let row = -2; row < numLines; row++) {
      const y = row * lineSpacing;
      if (y < -lineSpacing || y > height + lineSpacing) continue;

      const numSegs = Math.ceil(width / segmentLen) + 4;
      for (let s = -2; s < numSegs; s++) {
        const sx = s * segmentLen;
        const smx = sx + segmentLen * 0.5;
        const smy = y;

        // Radial distance to canvas center
        const dx = smx - cx;
        const dy = smy - cy;
        const r = Math.sqrt(dx * dx + dy * dy);
        const rNorm = r / maxR;

        // Tilt angle: lean toward the center radially scaled
        const tilt = tiltStrength * rNorm * Math.atan2(dy, dx) * 0.3;

        const x1 = sx;
        const y1 = y + Math.sin(tilt) * segmentLen * 0.5;
        const x2 = sx + segmentLen;
        const y2 = y - Math.sin(tilt) * segmentLen * 0.5;

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    }
  },
};
