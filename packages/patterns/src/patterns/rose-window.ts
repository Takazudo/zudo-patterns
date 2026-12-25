import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ringCount', label: 'Ring Count', min: 2, max: 8, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
];

// scheme-mode: indexed
export const roseWindow: PatternGenerator = {
  name: 'rose-window',
  displayName: 'Rose Window Tracery',
  description: 'A Gothic rose window radiating petalled tracery, concentric rings of lobed lights and foils spoking out from a central oculus in coloured glass.',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const ringCount = getParam(options, paramDefs, 'ringCount');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.min(width, height) / 2 * 0.95;
    const lineW = Math.max(1, 2 / granularity);
    const traceColor = darken(bg, 0.7);

    // Use rand() unconditionally to consume expected PRNG draws
    const rotOffset = rand() * Math.PI * 2;

    const numRings = Math.max(2, Math.round(ringCount * granularity));

    // Draw background circle
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
    ctx.fillStyle = fgColors[0];
    ctx.fill();
    ctx.restore();

    // Draw concentric rings of petals
    for (let ring = 0; ring < numRings; ring++) {
      const outerR = maxR * (ring + 1) / (numRings + 1);
      const innerR = ring === 0 ? 0 : maxR * ring / (numRings + 1);
      // Number of petals increases per ring: 6 for ring 0, 12 for ring 1, etc.
      const petalCount = ring === 0 ? 6 : (ring + 1) * 6;
      const angleStep = (Math.PI * 2) / petalCount;
      const midR = (outerR + innerR) / 2;

      for (let p = 0; p < petalCount; p++) {
        const angle = p * angleStep + rotOffset + (ring * Math.PI / petalCount);
        const color = fgColors[(ring * petalCount + p) % fgColors.length];

        ctx.save();
        ctx.beginPath();
        // Draw petal as an arc segment
        ctx.moveTo(cx + Math.cos(angle - angleStep * 0.45) * (innerR + 1),
                   cy + Math.sin(angle - angleStep * 0.45) * (innerR + 1));
        ctx.arc(cx, cy, outerR - lineW, angle - angleStep * 0.45, angle + angleStep * 0.45);
        ctx.arc(cx, cy, innerR + lineW, angle + angleStep * 0.45, angle - angleStep * 0.45, true);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = traceColor;
        ctx.lineWidth = lineW;
        ctx.stroke();
        ctx.restore();

        // Draw lobed petal tip (trefoil-like bump)
        const tipX = cx + Math.cos(angle) * outerR * 0.85;
        const tipY = cy + Math.sin(angle) * outerR * 0.85;
        const blobR = outerR * 0.12 / (ring + 1);
        ctx.save();
        ctx.beginPath();
        ctx.arc(tipX, tipY, blobR, 0, Math.PI * 2);
        ctx.fillStyle = lighten(color, 0.15);
        ctx.fill();
        ctx.strokeStyle = traceColor;
        ctx.lineWidth = lineW * 0.7;
        ctx.stroke();
        ctx.restore();
      }

      // Draw ring border
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
      ctx.strokeStyle = traceColor;
      ctx.lineWidth = lineW;
      ctx.stroke();
      ctx.restore();
    }

    // Draw radial spokes
    const spokeCount = 12;
    const spokeAngleStep = (Math.PI * 2) / spokeCount;
    ctx.save();
    ctx.strokeStyle = traceColor;
    ctx.lineWidth = lineW;
    for (let s = 0; s < spokeCount; s++) {
      const angle = s * spokeAngleStep + rotOffset;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(angle) * maxR, cy + Math.sin(angle) * maxR);
      ctx.stroke();
    }
    ctx.restore();

    // Draw central oculus
    const oculusR = maxR / (numRings + 1) * 0.7;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, oculusR, 0, Math.PI * 2);
    ctx.fillStyle = fgColors[fgColors.length - 1];
    ctx.fill();
    ctx.strokeStyle = traceColor;
    ctx.lineWidth = lineW * 1.5;
    ctx.stroke();
    ctx.restore();

    // Outer border ring
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
    ctx.strokeStyle = traceColor;
    ctx.lineWidth = lineW * 2;
    ctx.stroke();
    ctx.restore();
  },
};
