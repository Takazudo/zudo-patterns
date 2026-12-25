import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // ringSpacing: B-type granularity control; granularity:true marks the oversample key. Smaller spacing = more, tighter rings.
  { type: 'slider', key: 'ringSpacing', label: 'Ring Spacing (Granularity)', min: 4, max: 40, step: 1, defaultValue: 14, granularity: true },
  // maxOffset: channel offset (px) reached at the OUTERMOST ring. Grows outward. (pgen#2904)
  { type: 'slider', key: 'maxOffset', label: 'Outer Channel Offset', min: 1, max: 20, step: 0.5, defaultValue: 10 },
  // ringWidth: stroke width of the crisp ring on top.
  { type: 'slider', key: 'ringWidth', label: 'Ring Width', min: 1, max: 6, step: 0.5, defaultValue: 2, advanced: true },
  // ghostAlpha: opacity of the two offset color copies.
  { type: 'slider', key: 'ghostAlpha', label: 'Ghost Alpha', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7, advanced: true },
];

/**
 * Stereo Rings — concentric rings about a focal center whose chromatic channel
 * offset GROWS outward: inner rings sit flat (tiny offset), outer rings get a
 * widening red/cyan split so the field appears to bulge toward the viewer at the
 * rim. Each ring is printed as two horizontally-offset color copies (blended via
 * withAlpha) drawn first, then the crisp ring on top — depth reads as the
 * widening offset.
 */
// scheme-mode: semantic — bg + two ghost ring colors + crisp ring from fg pool
export const stereoRings: PatternGenerator = {
  name: 'stereo-rings',
  displayName: 'Stereo Rings',
  description: 'Concentric rings whose red/cyan channel offset grows outward for a popping bulge',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const ringSpacing = Math.max(2, Math.round(getParam(options, paramDefs, 'ringSpacing')));
    const maxOffset = getParam(options, paramDefs, 'maxOffset');
    const ringWidth = getParam(options, paramDefs, 'ringWidth');
    const ghostAlpha = getParam(options, paramDefs, 'ghostAlpha');

    // Focal center jittered per seed (always consume rand()).
    const jx = (rand() - 0.5) * 0.3;
    const jy = (rand() - 0.5) * 0.3;
    const cx = width * (0.5 + jx);
    const cy = height * (0.5 + jy);

    const spacing = Math.max(width, height) / ringSpacing;
    // Max radius covers the farthest corner from the (jittered) center.
    const maxR = Math.max(
      Math.hypot(cx, cy),
      Math.hypot(width - cx, cy),
      Math.hypot(cx, height - cy),
      Math.hypot(width - cx, height - cy),
    ) + spacing;
    const ringCount = Math.ceil(maxR / spacing) + 4;

    const ghostA = fgColors[0 % fgColors.length];
    const ghostB = fgColors[1 % fgColors.length];

    for (let i = 1; i < ringCount; i++) {
      const radius = i * spacing;
      // Offset grows with the normalized radius — outer rings split wider.
      const off = (radius / maxR) * maxOffset;
      // Crisp color cycles through the fg pool per ring.
      const crisp = fgColors[(i + 2) % fgColors.length];

      // Ghost copies offset horizontally in opposite directions (red/cyan split).
      strokeRing(ctx, cx - off, cy, radius, ringWidth, withAlpha(ghostA, ghostAlpha));
      strokeRing(ctx, cx + off, cy, radius, ringWidth, withAlpha(ghostB, ghostAlpha));
      strokeRing(ctx, cx, cy, radius, ringWidth, crisp);
    }
  },
};

function strokeRing(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, w: number, color: string): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
}
