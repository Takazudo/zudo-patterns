import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 0.3,
    max: 2.5,
    step: 0.05,
    defaultValue: 1,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales arc radius.
  granularityParam(),
  {
    key: 'thickness',
    label: 'Arc Thickness',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
    advanced: true,
  },
  // [hardcoded-const] Half-arc probability was fixed at 0.5. Controls proportion of half vs quarter arcs.
  {
    key: 'halfRatio',
    label: 'Half Arc Ratio',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — rotates which fg colors stroke the arcs.
  colorOffsetParam(),
];

/**
 * abstract-arcs — overlapping bold quarter and half arcs scattered across the
 * canvas. Thick stroked arcs in foreground colors layer over one another for a
 * dynamic Bauhaus-ish composition.
 */
// scheme-mode: semantic — bg + bold overlapping arcs from fg pool
export const abstractArcs: PatternGenerator = {
  name: 'abstract-arcs',
  displayName: 'Abstract Arcs',
  description: 'Overlapping bold quarter and half arcs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const density = getParam(options, paramDefs, 'density');
    const thickness = getParam(options, paramDefs, 'thickness');
    const halfRatio = getParam(options, paramDefs, 'halfRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const baseR = Math.min(width, height) * 0.22 * granularity;
    const count = Math.min(
      Math.floor(((width * height) / (baseR * baseR * 3)) * density),
      Math.floor((width * height) / 64),
    );

    ctx.lineCap = 'butt';

    for (let i = 0; i < Math.max(count, 4); i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const r = baseR * (0.5 + rand());
      const startQuad = Math.floor(rand() * 4);
      const half = rand() < halfRatio; // half arc vs quarter arc
      const colorIdx = Math.floor(rand() * fgColors.length);

      if (cx < -r - baseR || cx > width + r + baseR || cy < -r - baseR || cy > height + r + baseR) continue;

      const start = (startQuad * Math.PI) / 2;
      const end = start + (half ? Math.PI : Math.PI / 2);

      ctx.strokeStyle = fgColors[wrapIndex(colorIdx + colorOffset, fgColors.length)];
      ctx.lineWidth = Math.max(1, r * thickness);
      ctx.beginPath();
      ctx.arc(cx, cy, r, start, end);
      ctx.stroke();
    }
  },
};
