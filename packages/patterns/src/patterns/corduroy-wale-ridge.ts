import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'waleCount',
    label: 'Wale Count',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    // Width of the raised cord relative to the wale pitch (rest is the channel).
    type: 'slider',
    key: 'cordRatio',
    label: 'Cord Ratio',
    min: 0.4,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.7,
  },
  {
    // Strength of the rounded shading across each cord (the velvet sheen).
    type: 'slider',
    key: 'sheenDepth',
    label: 'Sheen Depth',
    min: 0,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.4,
  },
  granularityParam(),
];

/**
 * Corduroy — vertical raised cords (wales) separated by sunken channels, each
 * cord shaded with a rounded highlight-to-shadow band so it reads as a soft
 * velvet ridge. The channels between cords are a darker recess.
 */
// scheme-mode: semantic — bg + vertical shaded corduroy wales from fg pool
export const corduroyWaleRidge: PatternGenerator = {
  name: 'corduroy-wale-ridge',
  displayName: 'Corduroy Wale Ridge',
  description: 'Vertical raised corduroy cords with rounded velvet sheen and channels',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const waleCount = Math.max(2, Math.round(getParam(options, paramDefs, 'waleCount')));
    const cordRatio = getParam(options, paramDefs, 'cordRatio');
    const sheenDepth = getParam(options, paramDefs, 'sheenDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pitch = (width / waleCount) / granularity;
    const cordW = pitch * cordRatio;

    const cordColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const channelColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / pitch) + 4;
    const { ox } = centeredGridOrigin(width, height, pitch);

    // The number of vertical sub-bands used to render the rounded sheen.
    const bands = 8;

    for (let c = -2; c < cols; c++) {
      const x = c * pitch + ox;
      if (x < -pitch || x > width + pitch) continue;

      // Sunken channel fills the cell first.
      ctx.fillStyle = channelColor;
      ctx.fillRect(x, 0, pitch, height);

      // Raised cord centered in the pitch.
      const cx = x + (pitch - cordW) / 2;
      ctx.fillStyle = cordColor;
      ctx.fillRect(cx, 0, cordW, height);

      // Rounded sheen: brighten the center, darken the edges of the cord.
      if (sheenDepth > 0) {
        const bandW = cordW / bands;
        for (let b = 0; b < bands; b++) {
          // -1..1 across the cord; 0 at center.
          const t = (b + 0.5) / bands * 2 - 1;
          const shade = Math.abs(t); // 0 center → 1 edge
          // Bright highlight near center, dark recess near edges.
          ctx.globalAlpha = sheenDepth * shade;
          ctx.fillStyle = '#000000';
          ctx.fillRect(cx + b * bandW, 0, bandW + 1, height);
          ctx.globalAlpha = sheenDepth * (1 - shade) * 0.6;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(cx + b * bandW, 0, bandW + 1, height);
        }
        ctx.globalAlpha = 1;
      }
    }
  },
};
