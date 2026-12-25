import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { darken, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { buildSeedGrid, findNearestSeed } from '@takazudo/zudo-patterns-sdk/seed-grid';

const paramDefs: ParamDef[] = [
  {
    // pgen#2190 flow-a: key contains 'count' → pgen#2187 heuristic resolves 'structural'
    // (re-seeds the Voronoi cell layout); no explicit profile needed.
    key: 'seedCount',
    label: 'Seed Count',
    type: 'slider',
    min: 5,
    max: 100,
    step: 1,
    defaultValue: 30,
  },
  {
    key: 'lightAngle',
    label: 'Light Angle',
    type: 'slider',
    min: 0,
    max: 360,
    step: 5,
    defaultValue: 233,
  },
  {
    key: 'edgeDarkening',
    label: 'Edge Darkening',
    type: 'slider',
    min: 0.05,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.15,
  },
  // Pattern Granularity Refactor (pgen#2099): former global zoom, now per-pattern.
  // default 1 = zoom=1 identity (numSeeds * g^2 at g=1, lineWidth 1/g, step 8/g).
  // Not seed-randomized (granularity: true). pgen#2190 flow-a: deliberately NOT
  // modulatable — granularity modulation forces full CPU regen per frame (no
  // GPU fast-path); pattern does not opt in.
  granularityParam(),
  // Highlight strength — hardcoded-const: 0.25 * lightIntensity. Exposed as a slider.
  { key: 'highlightStrength', label: 'Highlight Strength', type: 'slider', min: 0, max: 0.6, step: 0.05, defaultValue: 0.25, advanced: true },
  // Facet lines per cell — hardcoded-const: ~8 via facetStep = edgePoints.length/8.
  // Controls the sampling density of inner facet lines from edge midpoints to centroid.
  { key: 'facetLines', label: 'Facet Lines', type: 'slider', min: 3, max: 20, step: 1, defaultValue: 8, advanced: true },
  // Facet line alpha — hardcoded-const: 0.4.
  { key: 'facetAlpha', label: 'Facet Line Alpha', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.4, advanced: true },
  // Border alpha — hardcoded-const: 0.6.
  { key: 'borderAlpha', label: 'Border Alpha', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
];

/**
 * Crystal / gem facet pattern — Voronoi cells with inner facet lines
 * from edge midpoints to cell centroid, plus shading for gem-like faceted look.
 */
// scheme-mode: semantic — bg + crystalline cell colors from fg pool
export const crystal: PatternGenerator = {
  name: 'crystal',
  displayName: 'Crystal',
  description: 'A surface broken into sharp angular facets, each shaded like a cut gemstone with bright edges and inner gradients — a glittering crystalline or low-poly look',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    // Pattern Granularity Refactor (pgen#2099): per-pattern granularity (was options.zoom).
    const granularity = getParam(options, paramDefs, 'granularity');

    // Generate seed points
    const seedCount = getParam(options, paramDefs, 'seedCount');
    const numSeeds = Math.max(8, Math.floor(seedCount * granularity * granularity));

    interface Seed {
      x: number;
      y: number;
      color: string;
      rgb: [number, number, number];
    }

    const seeds: Seed[] = [];
    for (let i = 0; i < numSeeds; i++) {
      const color = fgColors[i % fgColors.length];
      seeds.push({
        x: rand() * width,
        y: rand() * height,
        color,
        rgb: hexToRgb(color),
      });
    }

    // For each seed, collect its Voronoi cell boundary vertices
    // We'll use a scanline approach to find cell pixels, then draw facets with Canvas paths

    // Step 1: Assign each pixel to its nearest seed (build cell map)
    // pgen#2366: grid-bucket spatial index replaces the O(W×H×N) brute-force
    // scan. findNearestSeed is EXACT (incl. index tie-breaks), so the
    // cellMap — and every pixel derived from it — is identical; locked by
    // voronoi-crystal-grid-parity.
    const seedXs = new Float64Array(numSeeds);
    const seedYs = new Float64Array(numSeeds);
    for (let i = 0; i < numSeeds; i++) {
      seedXs[i] = seeds[i].x;
      seedYs[i] = seeds[i].y;
    }
    const seedGrid = buildSeedGrid(seedXs, seedYs, width, height);

    const cellMap = new Int32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        cellMap[y * width + x] = findNearestSeed(seedGrid, x, y);
      }
    }

    // Step 2: Find boundary edges between cells
    // For each cell, collect boundary midpoints and compute centroid
    const cellBounds: Map<
      number,
      { minX: number; minY: number; maxX: number; maxY: number; count: number; sumX: number; sumY: number }
    > = new Map();

    for (let i = 0; i < numSeeds; i++) {
      cellBounds.set(i, {
        minX: width,
        minY: height,
        maxX: 0,
        maxY: 0,
        count: 0,
        sumX: 0,
        sumY: 0,
      });
    }

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = cellMap[y * width + x];
        const bounds = cellBounds.get(idx)!;
        bounds.sumX += x;
        bounds.sumY += y;
        bounds.count++;
        if (x < bounds.minX) bounds.minX = x;
        if (x > bounds.maxX) bounds.maxX = x;
        if (y < bounds.minY) bounds.minY = y;
        if (y > bounds.maxY) bounds.maxY = y;
      }
    }

    // Step 3: Precompute per-cell centroid and maxDist
    const cellCentroidX = new Float64Array(numSeeds);
    const cellCentroidY = new Float64Array(numSeeds);
    const cellMaxDist = new Float64Array(numSeeds);

    for (let i = 0; i < numSeeds; i++) {
      const bounds = cellBounds.get(i)!;
      if (bounds.count > 0) {
        cellCentroidX[i] = bounds.sumX / bounds.count;
        cellCentroidY[i] = bounds.sumY / bounds.count;
        cellMaxDist[i] = Math.max(
          bounds.maxX - bounds.minX,
          bounds.maxY - bounds.minY,
        ) / 2 || 1;
      }
    }

    // Step 4: For each cell, fill with faceted shading
    // Light direction from angle parameter
    const lightAngle = getParam(options, paramDefs, 'lightAngle');
    const lightRad = (lightAngle * Math.PI) / 180;
    // cos/sin already produce a unit vector — no need to normalize
    const lnX = Math.cos(lightRad);
    const lnY = Math.sin(lightRad);

    const edgeDarkenAmount = getParam(options, paramDefs, 'edgeDarkening');
    const highlightStrength = getParam(options, paramDefs, 'highlightStrength');
    const facetLinesCount = Math.max(1, Math.round(getParam(options, paramDefs, 'facetLines')));
    const facetAlpha = getParam(options, paramDefs, 'facetAlpha');
    const borderAlpha = getParam(options, paramDefs, 'borderAlpha');

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cellIdx = cellMap[y * width + x];
        const seed = seeds[cellIdx];
        const centroidX = cellCentroidX[cellIdx];
        const centroidY = cellCentroidY[cellIdx];

        // Vector from centroid to pixel
        const dx = x - centroidX;
        const dy = y - centroidY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const maxDist = cellMaxDist[cellIdx];

        // Normalize distance from centroid (0=center, 1=edge)
        const t = Math.min(1, dist / (maxDist || 1));

        // Facet normal approximation — direction from centroid
        const nx = dist > 0 ? dx / dist : 0;
        const ny = dist > 0 ? dy / dist : 0;

        // Light intensity based on facet angle
        const lightIntensity = Math.max(0, nx * lnX + ny * lnY);

        // Apply shading: center brighter, edges darker, plus light direction
        // Inline RGB math to avoid per-pixel hex parse/format
        const edgeDarken = edgeDarkenAmount * t;
        const lightBoost = highlightStrength * lightIntensity * (1 - t * 0.5);
        const netBoost = lightBoost - edgeDarken;
        const [sr, sg, sb] = seed.rgb;

        let r: number, g: number, b: number;
        if (netBoost >= 0) {
          // lighten
          r = sr + (255 - sr) * netBoost;
          g = sg + (255 - sg) * netBoost;
          b = sb + (255 - sb) * netBoost;
        } else {
          // darken: factor = 1 + netBoost (netBoost is negative)
          const f = 1 + netBoost;
          r = sr * f;
          g = sg * f;
          b = sb * f;
        }
        const pixIdx = (y * width + x) * 4;
        data[pixIdx] = Math.max(0, Math.min(255, r));
        data[pixIdx + 1] = Math.max(0, Math.min(255, g));
        data[pixIdx + 2] = Math.max(0, Math.min(255, b));
        data[pixIdx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);

    // Step 4: Draw cell borders and facet lines
    ctx.lineWidth = Math.max(0.5, 1 / granularity);

    for (let i = 0; i < numSeeds; i++) {
      const seed = seeds[i];
      const bounds = cellBounds.get(i)!;
      if (bounds.count === 0) continue;

      const centroidX = bounds.sumX / bounds.count;
      const centroidY = bounds.sumY / bounds.count;
      const borderColor = darken(seed.color, 0.5);

      // Find boundary pixels and draw facet lines from edge midpoints to centroid
      // Sample boundary points at intervals
      const edgePoints: { x: number; y: number }[] = [];
      const step = Math.max(3, Math.floor(8 / granularity));

      for (let y = bounds.minY; y <= bounds.maxY; y += step) {
        for (let x = bounds.minX; x <= bounds.maxX; x += step) {
          if (x < 0 || x >= width || y < 0 || y >= height) continue;
          if (cellMap[y * width + x] !== i) continue;

          // Check if this is a boundary pixel
          let isBorder = false;
          for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const nx = x + ox;
            const ny = y + oy;
            if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
              isBorder = true;
              break;
            }
            if (cellMap[ny * width + nx] !== i) {
              isBorder = true;
              break;
            }
          }
          if (isBorder) {
            edgePoints.push({ x, y });
          }
        }
      }

      // Draw facet lines from sampled edge midpoints to centroid
      ctx.strokeStyle = borderColor;
      ctx.globalAlpha = facetAlpha;
      const facetStep = Math.max(1, Math.floor(edgePoints.length / facetLinesCount));
      for (let j = 0; j < edgePoints.length; j += facetStep) {
        ctx.beginPath();
        ctx.moveTo(centroidX, centroidY);
        ctx.lineTo(edgePoints[j].x, edgePoints[j].y);
        ctx.stroke();
      }

      // Draw cell borders
      ctx.strokeStyle = borderColor;
      ctx.globalAlpha = borderAlpha;
      for (const pt of edgePoints) {
        ctx.fillStyle = borderColor;
        ctx.fillRect(pt.x, pt.y, 1, 1);
      }
    }

    ctx.globalAlpha = 1;
  },
};
