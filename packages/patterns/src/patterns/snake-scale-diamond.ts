import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'bandScale',
    label: 'Color Band Scale',
    type: 'slider',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 2,
  },
  {
    key: 'keel',
    label: 'Keel Highlight',
    type: 'slider',
    min: 0,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.4,
  },
  {
    key: 'aspect',
    label: 'Scale Aspect',
    type: 'slider',
    min: 0.5,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.85,
  },
  colorOffsetParam(),
];

/**
 * Snake Scale Diamond — overlapping diamond scales in an offset lattice, but
 * unlike a flat tessellation the scale COLORS follow a large-scale noise field
 * so the snake reads as having a banded/blotched python pattern rolling across
 * the keeled diamond scales.
 */
// scheme-mode: semantic — bg + noise-banded diamond scales from fg pool
export const snakeScaleDiamond: PatternGenerator = {
  name: 'snake-scale-diamond',
  displayName: 'Snake Scale Diamond',
  description: 'Keeled diamond scales tinted by a rolling python color band',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandScale = getParam(options, paramDefs, 'bandScale');
    const keel = getParam(options, paramDefs, 'keel');
    const aspect = getParam(options, paramDefs, 'aspect');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const noise = createNoise2D(rand);
    const phase = rand() * 1000;

    const sizeBase = (Math.min(width, height) / 16) / granularity;
    const halfW = Math.max(3, sizeBase);
    const halfH = Math.max(3, sizeBase * aspect);
    const colStep = halfW;
    const rowStep = halfH;
    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / rowStep) + 4;
    const bandFreq = (bandScale * granularity) / Math.max(width, height);

    const { ox } = centeredGridOrigin(width, height, colStep * 2);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    for (let r = -2; r < rows; r++) {
      const offset = ((r % 2) + 2) % 2 === 0 ? 0 : colStep;
      for (let c = -2; c < cols; c++) {
        const tintJit = rand();
        const cx = c * colStep * 2 + offset + ox;
        const cy = r * rowStep + oy;
        if (cx < -halfW || cx > width + halfW || cy < -halfH || cy > height + halfH) continue;

        const n = noise((cx + phase) * bandFreq * 4, cy * bandFreq * 4) * 0.5 + 0.5;
        const idx = Math.floor((n * fgColors.length + colorOffset + tintJit * 0.5)) % fgColors.length;
        const color = fgColors[idx];

        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(cx, cy - halfH);
        ctx.lineTo(cx + halfW, cy);
        ctx.lineTo(cx, cy + halfH);
        ctx.lineTo(cx - halfW, cy);
        ctx.closePath();
        ctx.fill();

        // Keeled highlight ridge down the center of each scale.
        ctx.strokeStyle = lighten(color, keel);
        ctx.lineWidth = Math.max(0.5, halfW * 0.12);
        ctx.beginPath();
        ctx.moveTo(cx, cy - halfH);
        ctx.lineTo(cx, cy + halfH);
        ctx.stroke();

        ctx.strokeStyle = darken(color, 0.4);
        ctx.lineWidth = Math.max(0.3, halfW * 0.06);
        ctx.beginPath();
        ctx.moveTo(cx, cy - halfH);
        ctx.lineTo(cx + halfW, cy);
        ctx.lineTo(cx, cy + halfH);
        ctx.lineTo(cx - halfW, cy);
        ctx.closePath();
        ctx.stroke();
      }
    }
  },
};
