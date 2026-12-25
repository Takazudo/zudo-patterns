import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findTwoNearestSeeds, type TwoNearestResult } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'paneCount', label: 'Pane Count', min: 8, max: 80, step: 1, defaultValue: 30 },
  { type: 'slider', key: 'seamWidth', label: 'Seam Width', min: 0.5, max: 4, step: 0.5, defaultValue: 1.5 },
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
export const tiffanyShade: PatternGenerator = {
  name: 'tiffany-shade',
  displayName: 'Tiffany Lampshade',
  description:
    "A Tiffany lampshade's copper-foiled glass, organic petal and dragonfly-wing panes graded in tone and bound by fine seams into a flowing leaded floral scene.",
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const paneCount = getParam(options, paramDefs, 'paneCount');
    const seamWidth = getParam(options, paramDefs, 'seamWidth');

    const numSeeds = Math.max(8, Math.round(paneCount * granularity * granularity));
    const seedXs = new Float64Array(numSeeds);
    const seedYs = new Float64Array(numSeeds);
    // Tiffany panes cluster toward center — use polar distribution for organic look
    const cx = width / 2;
    const cy = height / 2;
    for (let i = 0; i < numSeeds; i++) {
      const angle = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * Math.min(width, height) * 0.6;
      seedXs[i] = cx + Math.cos(angle) * r;
      seedYs[i] = cy + Math.sin(angle) * r;
    }

    const seamThreshold = seamWidth / granularity;
    // Copper/warm seam color
    const seamColor = darken(bg, 0.4);
    const [seamR, seamG, seamB] = hexToRgb(seamColor);
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const fgRgb = fgColors.map((c) => hexToRgb(c));

    const seedGrid = buildSeedGrid(seedXs, seedYs, width, height);
    const nearest: TwoNearestResult = { index: -1, dist1Sq: Infinity, dist2Sq: Infinity };

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        findTwoNearestSeeds(seedGrid, x, y, nearest);
        const d1 = Math.sqrt(nearest.dist1Sq);
        const d2 = Math.sqrt(nearest.dist2Sq);
        const pi = (y * width + x) * 4;

        if (d2 - d1 < seamThreshold) {
          data[pi] = seamR;
          data[pi + 1] = seamG;
          data[pi + 2] = seamB;
        } else {
          // Tonal grading: vary lightness by distance from center for lampshade glow
          const distFromCenter = Math.hypot(x - cx, y - cy) / (Math.min(width, height) * 0.5);
          const baseColor = fgRgb[nearest.index % fgRgb.length];
          // Lighter near center (light source), darker at edges
          const tone = Math.max(0, Math.min(1, 1 - distFromCenter * 0.4));
          const r = Math.round(baseColor[0] + (255 - baseColor[0]) * tone * 0.25);
          const g = Math.round(baseColor[1] + (255 - baseColor[1]) * tone * 0.25);
          const b = Math.round(baseColor[2] + (255 - baseColor[2]) * tone * 0.25);
          data[pi] = r;
          data[pi + 1] = g;
          data[pi + 2] = b;
        }
        data[pi + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);

    // Draw floral petal motifs at center using canvas paths
    const petalR = Math.min(width, height) * 0.08 / granularity;
    const numPetals = 6;
    ctx.save();
    ctx.strokeStyle = seamColor;
    ctx.lineWidth = Math.max(0.5, seamWidth * 0.7 / granularity);
    for (let p = 0; p < numPetals; p++) {
      const angle = (p / numPetals) * Math.PI * 2;
      const px = cx + Math.cos(angle) * petalR * 1.5;
      const py = cy + Math.sin(angle) * petalR * 1.5;
      ctx.beginPath();
      ctx.ellipse(px, py, petalR, petalR * 0.6, angle, 0, Math.PI * 2);
      ctx.strokeStyle = lighten(seamColor, 0.2);
      ctx.stroke();
    }
    ctx.restore();
  },
};
