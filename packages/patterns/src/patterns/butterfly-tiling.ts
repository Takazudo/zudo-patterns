import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'wingSpread',
    label: 'Wing Spread',
    type: 'slider',
    min: 0.5,
    max: 1.0,
    step: 0.02,
    defaultValue: 0.8,
  },
  {
    key: 'spot',
    label: 'Spot Size',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.22,
  },
  {
    key: 'bodyWidth',
    label: 'Body Width',
    type: 'slider',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.1,
  },
  colorOffsetParam(),
];

/**
 * Butterfly Tiling — a tessellation of stylised butterfly motifs. Each tile
 * holds a body flanked by four rounded wings (two fore, two hind), with an eye
 * spot on each forewing. Alternating columns mirror so the motifs interlock.
 */
// scheme-mode: semantic — bg + butterfly wings from fg pool
export const butterflyTiling: PatternGenerator = {
  name: 'butterfly-tiling',
  displayName: 'Butterfly Tiling',
  description: 'Stylised butterflies, each wing marked with an eye spot, fitted together edge to edge so they tile the surface with no gaps.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const wingSpread = getParam(options, paramDefs, 'wingSpread');
    const spot = getParam(options, paramDefs, 'spot');
    const bodyWidth = getParam(options, paramDefs, 'bodyWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 4) * granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const w = cell * wingSpread * 0.5; // wing reach

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        // Consume rand() unconditionally for PRNG stability.
        const colorStartRaw = Math.floor(rand() * fgColors.length);
        const colorStart = (colorStartRaw + colorOffset) % fgColors.length;
        const tilt = (rand() - 0.5) * 0.25;

        const cx = c * cell + cell / 2 + ox;
        const cy = r * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const wingColor = fgColors[colorStart % fgColors.length];
        const hindColor = fgColors[(colorStart + 1) % fgColors.length];

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(tilt);

        // Four wings as ellipses.
        for (const sx of [-1, 1]) {
          // Forewing (upper)
          ctx.fillStyle = wingColor;
          ctx.beginPath();
          ctx.ellipse(sx * w * 0.5, -w * 0.4, w * 0.55, w * 0.45, sx * 0.5, 0, Math.PI * 2);
          ctx.fill();
          // Hindwing (lower)
          ctx.fillStyle = hindColor;
          ctx.beginPath();
          ctx.ellipse(sx * w * 0.45, w * 0.4, w * 0.45, w * 0.4, sx * -0.4, 0, Math.PI * 2);
          ctx.fill();
          // Eye spot on forewing.
          if (spot > 0) {
            ctx.fillStyle = darken(wingColor, 0.45);
            ctx.beginPath();
            ctx.arc(sx * w * 0.6, -w * 0.45, w * spot, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = lighten(wingColor, 0.4);
            ctx.beginPath();
            ctx.arc(sx * w * 0.6, -w * 0.45, w * spot * 0.4, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Body.
        ctx.fillStyle = darken(wingColor, 0.5);
        ctx.beginPath();
        ctx.ellipse(0, 0, w * bodyWidth, w * 0.55, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
      }
    }
  },
};
