import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'rowCount',
    label: 'Row Count',
    type: 'slider',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'waviness',
    label: 'Waviness',
    type: 'slider',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.45,
  },
  {
    key: 'strokeWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.02,
    max: 0.14,
    step: 0.01,
    defaultValue: 0.06,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Mehndi scroll — henna-style scrolling vines. Horizontal rows of sinuous
 * vines with alternating leaves and curling paisley buds budding off each
 * crest, drawn as fine strokes for the henna line-art feel.
 */
// scheme-mode: semantic — bg + vine/leaf/bud colors from fg pool
export const mehndiScroll: PatternGenerator = {
  name: 'mehndi-scroll',
  displayName: 'Mehndi Scroll',
  description: 'Henna-style scrolling paisley and leaf vines in rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowCount = Math.max(1, Math.round(getParam(options, paramDefs, 'rowCount')));
    const waviness = getParam(options, paramDefs, 'waviness');
    const strokeWidthRatio = getParam(options, paramDefs, 'strokeWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const rowH = height / rowCount / granularity;
    const rows = Math.ceil(height / rowH) + 4;
    const step = Math.max(6, rowH * 0.28);
    const amp = rowH * waviness * 0.5;

    // Anchor row grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowH);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      const baseY = row * rowH + oy + rowH / 2;
      if (baseY < -rowH || baseY > height + rowH) {
        // still consume one rand to keep PRNG stable across offscreen rows
        rand();
        continue;
      }

      const ci = Math.floor(rand() * fgColors.length);
      const vine = fgColors[(ci + colorOffset) % fgColors.length];
      const leaf = fgColors[(ci + colorOffset + 2) % fgColors.length];
      const bud = fgColors[(ci + colorOffset + 4) % fgColors.length];
      const dir = row % 2 === 0 ? 1 : -1;

      // Main vine as a sine wave.
      ctx.strokeStyle = vine;
      ctx.lineWidth = Math.max(1, rowH * strokeWidthRatio);
      ctx.beginPath();
      for (let x = -step; x <= width + step; x += step) {
        const y = baseY + Math.sin((x / rowH) * Math.PI * 1.2) * amp * dir;
        if (x <= -step) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Leaves and curling buds at each crest.
      let idx = 0;
      for (let x = 0; x <= width + step; x += step) {
        const phase = (x / rowH) * Math.PI * 1.2;
        const y = baseY + Math.sin(phase) * amp * dir;
        const nrmAng = phase + Math.PI / 2;
        const ox = Math.cos(nrmAng) * amp * 0.8 * dir;
        const oy = Math.sin(nrmAng) * amp * 0.8 * dir;

        if (idx % 2 === 0) {
          // teardrop leaf
          ctx.fillStyle = withAlpha(leaf, 0.85);
          ctx.beginPath();
          ctx.ellipse(x + ox, y + oy, rowH * 0.16, rowH * 0.09, nrmAng, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // curling bud (small spiral arc)
          ctx.strokeStyle = bud;
          ctx.lineWidth = Math.max(1, rowH * strokeWidthRatio * 0.75);
          ctx.beginPath();
          ctx.arc(x - ox, y - oy, rowH * 0.12, 0, Math.PI * 1.4, false);
          ctx.stroke();
        }
        idx++;
      }
    }
  },
};
