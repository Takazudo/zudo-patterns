import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridResolution',
    label: 'Grid Resolution',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'stretchFactor',
    label: 'Stretch Factor',
    min: 1,
    max: 5,
    step: 0.1,
    defaultValue: 2.5,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// scheme-mode: indexed
export const anamorphicStretch: PatternGenerator = {
  name: 'anamorphic-stretch',
  displayName: 'Anamorphic Stretch Grid',
  description: 'A radially stretched grid that would only square up when viewed from one sharp oblique angle, smeared into a funnel of elongating cells toward the rim.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridRes = Math.max(3, Math.round(getParam(options, paramDefs, 'gridResolution') * granularity));
    const stretchFactor = getParam(options, paramDefs, 'stretchFactor');

    const cx = width / 2;
    const cy = height / 2;

    // Map a regular grid through log-polar anamorphic projection
    // Each cell stretches outward: cells near rim are much elongated
    for (let row = 0; row < gridRes; row++) {
      for (let col = 0; col < gridRes; col++) {
        // Normalized grid coords [-1, 1]
        const u = (col / gridRes) * 2 - 1 + 1 / gridRes;
        const v = (row / gridRes) * 2 - 1 + 1 / gridRes;

        const r = Math.sqrt(u * u + v * v);
        const angle = Math.atan2(v, u);

        // Log-polar stretch: cells near edge get compressed in radial direction
        const stretchedR = Math.pow(r, 1 / stretchFactor);
        const mappedR = stretchedR;

        // Four corners of this cell in anamorphic space
        const u0 = (col / gridRes) * 2 - 1;
        const v0 = (row / gridRes) * 2 - 1;
        const u1 = ((col + 1) / gridRes) * 2 - 1;
        const v1 = ((row + 1) / gridRes) * 2 - 1;

        // Anamorphic map function
        const anamorphMap = (pu: number, pv: number): [number, number] => {
          const pr = Math.sqrt(pu * pu + pv * pv);
          const pa = Math.atan2(pv, pu);
          if (pr === 0) return [cx, cy];
          const sr = Math.pow(pr, 1 / stretchFactor);
          const halfW = width * 0.5;
          const halfH = height * 0.5;
          return [
            cx + Math.cos(pa) * sr * halfW,
            cy + Math.sin(pa) * sr * halfH,
          ];
        };

        const [x00, y00] = anamorphMap(u0, v0);
        const [x10, y10] = anamorphMap(u1, v0);
        const [x11, y11] = anamorphMap(u1, v1);
        const [x01, y01] = anamorphMap(u0, v1);

        // Color by ring index (distance from center)
        const ringIdx = Math.floor(mappedR * fgColors.length);
        const colorIdx = (row + col + ringIdx) % fgColors.length;
        ctx.fillStyle = fgColors[colorIdx];

        ctx.beginPath();
        ctx.moveTo(x00, y00);
        ctx.lineTo(x10, y10);
        ctx.lineTo(x11, y11);
        ctx.lineTo(x01, y01);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
