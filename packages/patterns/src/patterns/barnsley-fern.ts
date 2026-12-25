import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pointCount',
    label: 'Point Count',
    min: 200,
    max: 8000,
    step: 100,
    defaultValue: 3000,
  },
  {
    type: 'slider',
    key: 'pointSize',
    label: 'Point Size',
    min: 0.5,
    max: 3,
    step: 0.1,
    defaultValue: 1,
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

// scheme-mode: semantic
export const barnsleyFern: PatternGenerator = {
  name: 'barnsley-fern',
  displayName: 'Barnsley Fern Field',
  description: 'The iconic iterated-function fern plotted as a cloud of points, self-similar fronds curling from a central stipe with each leaflet a shrunken copy of the whole.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rawCount = getParam(options, paramDefs, 'pointCount');
    const pointSize = getParam(options, paramDefs, 'pointSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Scale point count by granularity
    const pointCount = Math.max(200, Math.floor(rawCount * granularity * granularity));
    const bounded = Math.min(pointCount, width * height);

    // Barnsley IFS affine maps: [a, b, c, d, e, f, probability]
    // Classic Barnsley Fern parameters
    const transforms: [number, number, number, number, number, number, number][] = [
      [0,    0,    0,    0.16, 0,   0,    0.01],
      [0.85, 0.04, -0.04, 0.85, 0,   1.6,  0.85],
      [0.2,  -0.26, 0.23, 0.22, 0,   1.6,  0.07],
      [-0.15, 0.28, 0.26, 0.24, 0,   0.44, 0.07],
    ];

    // Pre-compute cumulative probabilities
    const cumProb = [0.01, 0.86, 0.93, 1.0];

    // IFS coordinate range for Barnsley fern: x in [-2.1820, 2.6558], y in [0, 9.9983]
    const fernMinX = -2.2;
    const fernMaxX = 2.7;
    const fernMinY = 0;
    const fernMaxY = 10;

    const scaleX = width / ((fernMaxX - fernMinX) * granularity);
    const scaleY = height / ((fernMaxY - fernMinY) * granularity);
    const scale = Math.min(scaleX, scaleY);
    const offX = width / 2 - ((fernMinX + fernMaxX) / 2) * scale;
    const offY = height - fernMinY * scale;

    // Assign a color per segment (four transforms)
    const color0 = fgColors[0 % fgColors.length];
    const color1 = fgColors[1 % fgColors.length];
    const color2 = fgColors[2 % fgColors.length];
    const color3 = fgColors[3 % fgColors.length];
    const colorMap = [color0, color1, color2, color3];

    let x = 0;
    let y = 0;
    // warm-up iterations
    for (let i = 0; i < 20; i++) {
      const r = rand();
      let ti = 0;
      if (r < cumProb[0]) ti = 0;
      else if (r < cumProb[1]) ti = 1;
      else if (r < cumProb[2]) ti = 2;
      else ti = 3;
      const [a, b, c, d, e, f] = transforms[ti];
      const nx = a * x + b * y + e;
      const ny = c * x + d * y + f;
      x = nx;
      y = ny;
    }

    ctx.lineWidth = 0;
    for (let i = 0; i < bounded; i++) {
      const r = rand();
      let ti = 0;
      if (r < cumProb[0]) ti = 0;
      else if (r < cumProb[1]) ti = 1;
      else if (r < cumProb[2]) ti = 2;
      else ti = 3;
      const [a, b, c, d, e, f] = transforms[ti];
      const nx = a * x + b * y + e;
      const ny = c * x + d * y + f;
      x = nx;
      y = ny;

      const px = x * scale + offX;
      const py = offY - y * scale;

      if (px >= 0 && px < width && py >= 0 && py < height) {
        ctx.fillStyle = colorMap[ti];
        ctx.fillRect(px - pointSize / 2, py - pointSize / 2, pointSize, pointSize);
      }
    }
  },
};
