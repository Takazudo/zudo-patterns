import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'rings',
    label: 'Eye Rings',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'plume',
    label: 'Plume Stretch',
    type: 'slider',
    min: 1,
    max: 1.8,
    step: 0.05,
    defaultValue: 1.3,
  },
  {
    key: 'quillLength',
    label: 'Quill Length',
    type: 'slider',
    min: 0.1,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.5,
  },
  colorOffsetParam(),
];

/**
 * Peacock Eye — a grid of peacock-feather eye ocelli. Each ocellus is a stack
 * of concentric stretched ellipses (the iridescent rings) sitting at the top of
 * a short quill, arranged in an offset grid like a fanned tail.
 */
// scheme-mode: semantic — bg + concentric ocellus rings from fg pool
export const peacockEye: PatternGenerator = {
  name: 'peacock-eye',
  displayName: 'Peacock Eye',
  description: 'Grid of peacock feather eye ocelli with concentric rings',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const plume = getParam(options, paramDefs, 'plume');
    const quillLength = getParam(options, paramDefs, 'quillLength');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 4) * granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const radius = cell * 0.42;

    // Center the ocellus lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let r = -2; r < rows; r++) {
      const offsetX = r % 2 === 0 ? 0 : cell / 2;
      for (let c = -2; c < cols; c++) {
        // Consume rand() unconditionally for PRNG stability.
        const colorStartRaw = Math.floor(rand() * fgColors.length);
        const colorStart = (colorStartRaw + colorOffset) % fgColors.length;
        const tilt = (rand() - 0.5) * 0.2;

        const cx = c * cell + cell / 2 + offsetX + ox;
        const cy = r * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Quill running down from the eye.
        ctx.strokeStyle = darken(fgColors[colorStart % fgColors.length], 0.3);
        ctx.lineWidth = Math.max(0.6, radius * 0.06);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + tilt * radius, cy + cell * quillLength);
        ctx.stroke();

        // Concentric stretched-ellipse rings, outer to inner.
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(tilt);
        for (let i = 0; i < rings; i++) {
          const t = 1 - i / rings;
          const rx = radius * t;
          const ry = radius * plume * t;
          const ringColor = i === rings - 1
            ? darken(fgColors[colorStart % fgColors.length], 0.5)
            : (i % 2 === 0
              ? fgColors[(colorStart + i) % fgColors.length]
              : lighten(fgColors[(colorStart + i) % fgColors.length], 0.25));
          ctx.fillStyle = ringColor;
          ctx.beginPath();
          ctx.ellipse(0, 0, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }
  },
};
