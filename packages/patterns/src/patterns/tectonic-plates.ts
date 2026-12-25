import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'plateCount',
    label: 'Plate Count',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

// scheme-mode: indexed
export const tectonicPlates: PatternGenerator = {
  name: 'tectonic-plates',
  displayName: 'Plate Tectonic Cells',
  description:
    'A globe broken into tectonic plates, large irregular crustal regions meeting along jagged ridge-and-trench boundaries like a schematic geology world map.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const plateCount = Math.max(4, Math.round(getParam(options, paramDefs, 'plateCount') * granularity));

    // Generate seed points for Voronoi
    const seeds: { x: number; y: number; color: [number, number, number] }[] = [];
    for (let i = 0; i < plateCount; i++) {
      seeds.push({
        x: rand() * width,
        y: rand() * height,
        color: hexToRgb(fgColors[i % fgColors.length]),
      });
    }

    // Jagged boundary: perturb pixel assignment using rand-based displacement
    // Pre-generate perturbation grid to keep PRNG stable
    const perturbScale = Math.max(4, Math.min(width, height) / 16);
    // For each seed also store a per-plate noise offset for jagged edges
    const plateOffX: number[] = [];
    const plateOffY: number[] = [];
    for (let i = 0; i < plateCount; i++) {
      plateOffX.push((rand() - 0.5) * perturbScale * 2);
      plateOffY.push((rand() - 0.5) * perturbScale * 2);
    }

    // Fill canvas pixel by pixel with nearest seed (Voronoi)
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const bgRgb = hexToRgb(bg);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let minDist = Infinity;
        let nearest = 0;
        let secondDist = Infinity;

        for (let i = 0; i < plateCount; i++) {
          // Jagged: use simple integer-based perturbation of sample point
          const px = x + ((x * 17 + y * 31 + i * 7) % 7 - 3) * perturbScale * 0.05;
          const py = y + ((y * 13 + x * 29 + i * 11) % 7 - 3) * perturbScale * 0.05;
          const dx = px - seeds[i].x;
          const dy = py - seeds[i].y;
          const dist = dx * dx + dy * dy;
          if (dist < minDist) {
            secondDist = minDist;
            minDist = dist;
            nearest = i;
          } else if (dist < secondDist) {
            secondDist = dist;
          }
        }

        const idx = (y * width + x) * 4;

        // Draw boundary lines (jagged ridge/trench) where two plates are close
        const borderThreshold = perturbScale * perturbScale * 0.4;
        if (secondDist - minDist < borderThreshold) {
          data[idx] = bgRgb[0];
          data[idx + 1] = bgRgb[1];
          data[idx + 2] = bgRgb[2];
        } else {
          const [r, g, b] = seeds[nearest].color;
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
