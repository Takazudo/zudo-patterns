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
    label: 'Plume Length',
    type: 'slider',
    min: 0,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    key: 'eyeAspect',
    label: 'Eye Aspect',
    type: 'slider',
    min: 0.6,
    max: 1.4,
    step: 0.05,
    defaultValue: 1.1,
  },
  colorOffsetParam(),
];

/**
 * Peacock Feather Eyes — a field of peacock-tail ocelli (the iridescent "eyes"):
 * concentric teardrop rings around a dark pupil, each on a thin barbed plume.
 * Drawn back-to-front (plume, then nested rings) on an offset lattice so the
 * eyes overlap like a fanned tail.
 */
// scheme-mode: semantic — bg + concentric eye rings from fg pool
export const peacockFeatherEyes: PatternGenerator = {
  name: 'peacock-feather-eyes',
  displayName: 'Peacock Feather Eyes',
  description: 'Field of peacock ocelli — nested teardrop rings on barbed plumes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rings = Math.round(getParam(options, paramDefs, 'rings'));
    const plume = getParam(options, paramDefs, 'plume');
    const eyeAspect = getParam(options, paramDefs, 'eyeAspect');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 5) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const eyeR = cell * 0.42;

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let r = -2; r < rows; r++) {
      const xOff = ((r % 2) + 2) % 2 === 0 ? 0 : cell / 2;
      for (let c = -2; c < cols; c++) {
        const cIdx = Math.floor(rand() * fgColors.length);
        const cx = c * cell + cell / 2 + xOff + ox;
        const cy = r * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Barbed plume stem rising into the eye (drawn first, behind).
        if (plume > 0) {
          ctx.strokeStyle = darken(fgColors[(cIdx + 1) % fgColors.length], 0.2);
          ctx.lineWidth = Math.max(0.6, eyeR * 0.08);
          ctx.beginPath();
          ctx.moveTo(cx, cy + eyeR);
          ctx.lineTo(cx, cy + eyeR + cell * plume);
          ctx.stroke();
        }

        // Nested teardrop rings, outer to inner.
        for (let k = 0; k < rings; k++) {
          const t = 1 - k / rings;
          const color = fgColors[(cIdx + k + colorOffset) % fgColors.length];
          ctx.fillStyle = k % 2 === 0 ? color : lighten(color, 0.25);
          ctx.beginPath();
          ctx.ellipse(cx, cy, eyeR * t, eyeR * t * eyeAspect, 0, 0, Math.PI * 2);
          ctx.fill();
        }

        // Dark pupil.
        ctx.fillStyle = darken(fgColors[(cIdx + colorOffset) % fgColors.length], 0.55);
        ctx.beginPath();
        ctx.ellipse(cx, cy, eyeR * 0.18, eyeR * 0.18 * eyeAspect, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
