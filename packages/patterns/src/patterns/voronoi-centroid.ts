import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'siteCount',
    label: 'Site Count',
    min: 6,
    max: 80,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'relaxIterations',
    label: 'Lloyd Relaxation Steps',
    min: 0,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Site Dot Size',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'edgeWidth',
    label: 'Edge Width',
    min: 0.3,
    max: 3,
    step: 0.1,
    defaultValue: 0.8,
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

/**
 * Voronoi Centroid Map — Lloyd-relaxed Voronoi with site dots and Delaunay edges.
 * The centroidal tessellation gives the even-spacing data-viz look.
 */
// scheme-mode: indexed
export const voronoiCentroid: PatternGenerator = {
  name: 'voronoi-centroid',
  displayName: 'Voronoi Centroid Map',
  description: 'A relaxed Voronoi diagram with each cell marked by its site dot and connected to neighbours, the spacing-evened data-viz look of a centroidal tessellation.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const siteCount = Math.max(3, Math.floor(getParam(options, paramDefs, 'siteCount') * granularity * granularity));
    const relaxIter = Math.floor(getParam(options, paramDefs, 'relaxIterations'));
    const dotSize = getParam(options, paramDefs, 'dotSize') / granularity;
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');

    // Initial random sites
    const sites: { x: number; y: number }[] = [];
    for (let i = 0; i < siteCount; i++) {
      sites.push({ x: rand() * width, y: rand() * height });
    }

    // Lloyd's relaxation: move each site to centroid of its Voronoi cell
    // We approximate by sampling a grid and computing nearest site
    for (let iter = 0; iter < relaxIter; iter++) {
      const sums: { sx: number; sy: number; count: number }[] = sites.map(() => ({ sx: 0, sy: 0, count: 0 }));
      // Bound iterations to width*height for spec compliance
      const maxSamples = Math.min(width * height, 80 * 80);
      const step = Math.max(1, Math.floor(Math.sqrt(width * height / maxSamples)));
      for (let py = 0; py < height; py += step) {
        for (let px = 0; px < width; px += step) {
          let nearest = 0;
          let nearDist = Infinity;
          for (let k = 0; k < sites.length; k++) {
            const dx = px - sites[k].x;
            const dy = py - sites[k].y;
            const d = dx * dx + dy * dy;
            if (d < nearDist) { nearDist = d; nearest = k; }
          }
          sums[nearest].sx += px;
          sums[nearest].sy += py;
          sums[nearest].count++;
        }
      }
      for (let k = 0; k < sites.length; k++) {
        if (sums[k].count > 0) {
          sites[k].x = sums[k].sx / sums[k].count;
          sites[k].y = sums[k].sy / sums[k].count;
        }
      }
    }

    // Color cells by pixel nearest-neighbor
    const parsedFg = fgColors.map((c) => hexToRgb(c));
    const [bgR, bgG, bgB] = hexToRgb(bg);
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        let nearest = 0;
        let nearDist = Infinity;
        for (let k = 0; k < sites.length; k++) {
          const dx = px - sites[k].x;
          const dy = py - sites[k].y;
          const d = dx * dx + dy * dy;
          if (d < nearDist) { nearDist = d; nearest = k; }
        }
        const [r, g, b] = parsedFg[nearest % parsedFg.length];
        const idx = (py * width + px) * 4;
        data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);

    // Draw Delaunay-style edges between nearby sites
    const edgeColor = darken(bg, 0.4);
    ctx.strokeStyle = edgeColor;
    ctx.lineWidth = edgeWidth;
    const connectDist = (width + height) / Math.max(1, Math.sqrt(siteCount)) * 1.5;
    for (let i = 0; i < sites.length; i++) {
      for (let j = i + 1; j < sites.length; j++) {
        const dx = sites[j].x - sites[i].x;
        const dy = sites[j].y - sites[i].y;
        if (dx * dx + dy * dy < connectDist * connectDist) {
          ctx.beginPath();
          ctx.moveTo(sites[i].x, sites[i].y);
          ctx.lineTo(sites[j].x, sites[j].y);
          ctx.stroke();
        }
      }
    }

    // Draw site dots
    for (let k = 0; k < sites.length; k++) {
      ctx.fillStyle = darken(bg, 0.6);
      ctx.beginPath();
      ctx.arc(sites[k].x, sites[k].y, dotSize, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
