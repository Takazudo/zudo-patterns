import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

// Modulatable Params audit (pgen#2190, flow-a):
//   - seedCount  → 'structural' (int step; key contains 'count', heuristic-correct)
//   - crackWidth → 'smooth'     (float step)
//   - jitter     → 'smooth'     (float step)
//   - granularity → NOT modulatable (see note)
const paramDefs: ParamDef[] = [
  { key: 'seedCount', label: 'Cell Count', type: 'slider', min: 10, max: 120, step: 1, defaultValue: 45 },
  { key: 'crackWidth', label: 'Crack Width', type: 'slider', min: 1, max: 8, step: 0.5, defaultValue: 3 },
  { key: 'jitter', label: 'Seed Jitter', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  // Pattern Granularity Refactor (pgen#2113, B-lin): former global zoom, now per-pattern.
  // default 1 = zoom=1 identity (numSeeds = seedCount*g², crackThreshold = crackWidth/g).
  // Not seed-randomized (granularity: true). pgen#2190 flow-a: deliberately NOT
  // modulatable — granularity modulation forces full CPU regen per frame (no
  // GPU fast-path); pattern does not opt in.
  granularityParam(),
  // Crack darkness — hardcoded-const: darken(bg, 0.55). Exposed as a slider.
  { key: 'crackDarkness', label: 'Crack Darkness', type: 'slider', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.55, advanced: true },
  // Plate shading depth — hardcoded-const: tiles lerp toward darken(base, 0.7) by rand*0.6.
  // Exposed as shadingDepth (0 = flat, 1 = max shade variation).
  { key: 'shadingDepth', label: 'Shading Depth', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
];

/**
 * Cracked Earth — Voronoi over jittered seeds rendered per-pixel, with each
 * cell shrunk toward its centroid so the inter-cell gaps read as dark mud
 * cracks. Larger cells receive a faint secondary subdivision crack.
 */
// scheme-mode: semantic — earth tiles from fg pool over bg; cracks are darkened bg
export const crackedEarth: PatternGenerator = {
  name: 'cracked-earth',
  displayName: 'Cracked Earth',
  description: 'A parched mud flat baked into chunky plates pulled apart by deep dark fissures, like the cracked floor of a dried-up lakebed in a drought',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const seedCount = getParam(options, paramDefs, 'seedCount');
    const crackWidth = getParam(options, paramDefs, 'crackWidth');
    const jitter = getParam(options, paramDefs, 'jitter');
    // Pattern Granularity Refactor (pgen#2113): per-pattern granularity (was options.zoom).
    const granularity = getParam(options, paramDefs, 'granularity');
    // Crack darkness and plate shading depth — now exposed as sliders.
    const crackDarkness = getParam(options, paramDefs, 'crackDarkness');
    const shadingDepth = getParam(options, paramDefs, 'shadingDepth');

    // Seed count scales with granularity; capped so large renders stay bounded.
    const numSeeds = Math.max(8, Math.min(400, Math.floor(seedCount * granularity * granularity)));

    // Jittered grid seeds give more even cell sizes than pure random.
    const cols = Math.max(2, Math.round(Math.sqrt((numSeeds * width) / height)));
    const rows = Math.max(2, Math.round(numSeeds / cols));
    const cellW = width / cols;
    const cellH = height / rows;

    const seeds: { x: number; y: number; color: string }[] = [];
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const jx = (rand() - 0.5) * cellW * jitter;
        const jy = (rand() - 0.5) * cellH * jitter;
        const colorIdx = Math.floor(rand() * fgColors.length);
        const base = fgColors[colorIdx % fgColors.length];
        // Vary tile brightness — lerp toward a dark version by rand() * shadingDepth.
        const shade = lerpColor(base, darken(base, 0.7), rand() * shadingDepth);
        seeds.push({
          x: (gx + 0.5) * cellW + jx,
          y: (gy + 0.5) * cellH + jy,
          color: shade,
        });
      }
    }

    const crackColor = darken(bg, crackDarkness);
    const [cr, cg, cb] = hexToRgb(crackColor);
    const seedRgb = seeds.map((s) => hexToRgb(s.color));

    // Crack threshold (cell shrink) scales inversely with granularity so cracks
    // keep a roughly constant on-screen width.
    const crackThreshold = crackWidth / granularity;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let minDist = Infinity;
        let secondMinDist = Infinity;
        let closestIdx = 0;
        for (let i = 0; i < seeds.length; i++) {
          const dx = x - seeds[i].x;
          const dy = y - seeds[i].y;
          const dist = dx * dx + dy * dy;
          if (dist < minDist) {
            secondMinDist = minDist;
            minDist = dist;
            closestIdx = i;
          } else if (dist < secondMinDist) {
            secondMinDist = dist;
          }
        }

        const idx = (y * width + x) * 4;
        const borderDist = Math.sqrt(secondMinDist) - Math.sqrt(minDist);

        if (borderDist < crackThreshold) {
          // Crack gap between shrunk cells. Fade to crack color near the edge.
          const t = Math.max(0, borderDist / crackThreshold);
          const [r, g, b] = seedRgb[closestIdx];
          data[idx] = cr + (r - cr) * t;
          data[idx + 1] = cg + (g - cg) * t;
          data[idx + 2] = cb + (b - cb) * t;
          data[idx + 3] = 255;
        } else {
          const [r, g, b] = seedRgb[closestIdx];
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = 255;
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
