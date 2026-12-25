import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Shell Size (Granularity)' }),
  colorOffsetParam(),
  {
    // Number of radial ridges fanning across each clamshell.
    key: 'ridgeCount',
    label: 'Shell Ridges',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 9,
    advanced: true,
  },
  {
    // Vertical tier pitch as a fraction of shell radius (stacking tightness).
    key: 'tierPitch',
    label: 'Tier Pitch',
    type: 'slider',
    min: 0.5,
    max: 1.3,
    step: 0.05,
    defaultValue: 0.78,
    advanced: true,
  },
];

const BASE_RADIUS = 30;

/**
 * Clamshell Tier Stack — rows of ribbed clamshell (fan) caps stacked in
 * overlapping tiers. Each shell is a solid half-disc with radial ridge lines
 * fanning from its hinge, the hallmark of a scallop/clam shell.
 */
// scheme-mode: semantic — bg from palette[0]; shells + ridges from fg pool
export const clamshellTierStack: PatternGenerator = {
  name: 'clamshell-tier-stack',
  displayName: 'Clamshell Tier Stack',
  description: 'Overlapping tiers of ribbed clamshell fan caps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const radius = Math.max(7, BASE_RADIUS * granularity);
    const ridgeCount = Math.max(4, Math.round(getParam(options, paramDefs, 'ridgeCount')));
    const tierPitch = getParam(options, paramDefs, 'tierPitch');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rowStep = radius * tierPitch;
    const colStep = radius * 2;

    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    const rows = Math.ceil(height / rowStep) + 4;
    const cols = Math.ceil(width / colStep) + 4;

    for (let row = -2; row < rows; row++) {
      const cy = row * rowStep + oy;
      const xShift = (row & 1) ? radius : 0;
      // rand() consumed once per row unconditionally.
      const ridgeShade = rand();

      for (let col = -2; col < cols; col++) {
        const cx = col * colStep + ox + xShift;
        if (cx + radius < 0 || cx - radius > width) continue;

        const shellColor = fgColors[wrapIndex(row + col + colorOffset, fgColors.length)];
        ctx.fillStyle = shellColor;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, Math.PI, 2 * Math.PI);
        ctx.closePath();
        ctx.fill();

        // Radial ridge lines fanning up from the hinge at (cx, cy).
        const ridgeColor = fgColors[wrapIndex(row + col + colorOffset + 1 + Math.floor(ridgeShade * 2), fgColors.length)];
        ctx.strokeStyle = ridgeColor;
        ctx.lineWidth = Math.max(1, radius * 0.05);
        for (let r = 1; r < ridgeCount; r++) {
          const ang = Math.PI + (Math.PI * r) / ridgeCount;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(ang) * radius, cy + Math.sin(ang) * radius);
          ctx.stroke();
        }
      }
    }
  },
};
