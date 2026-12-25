import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // subdivisions: integer step + 'divisions' needle → heuristic 'structural'.
  { type: 'slider', key: 'subdivisions', label: 'Subdivisions', min: 2, max: 8, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.3, max: 3, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'edgeDarkness', label: 'Edge Darkness', min: 0.3, max: 1.0, step: 0.05, defaultValue: 0.7 },
  // Pattern Granularity Refactor (pgen#2095/B4 B-geo): replaces global zoom on radius; label "Scale" per B-geo convention.
  // EXCLUDED from the modulatable expose-all: the granularity×modulatable parity
  // invariant forbids both flags on one slider. Per-pattern opt-in granularity
  // modulation (pgen#2188) is a separate, deliberate choice — not part of this audit.
  granularityParam({ label: 'Scale' }),
  // [rng-scalar] Per-render brightness variation amplitude (0.02 + rand() * 0.12) (pgen#2460).
  { type: 'slider', key: 'brightnessVariation', label: 'Brightness Variation', min: 0.02, max: 0.14, step: 0.01, defaultValue: 0.08, advanced: true },
  // [rng-choice] Palette rotation offset selecting the 4 kite/dart colors (pgen#2460).
  colorOffsetParam(),
  // [hardcoded-const] Initial decagon radius factor (max(w,h) * radiusFactor / granularity) (pgen#2460).
  { type: 'slider', key: 'radiusFactor', label: 'Radius Factor', min: 0.4, max: 1.2, step: 0.05, defaultValue: 0.7, advanced: true },
];

/**
 * Penrose P3 tiling — Kites and darts created via recursive subdivision
 * of a decagon of triangles. Produces an aperiodic tiling with 5-fold symmetry.
 */
// scheme-mode: semantic — bg + Penrose tile colors from fg pool
export const penrose: PatternGenerator = {
  name: 'penrose',
  displayName: 'Penrose',
  description: 'Kite- and dart-shaped tiles fitted edge to edge into a never-repeating Penrose mosaic with fivefold star symmetry',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Golden ratio
    const phi = (1 + Math.sqrt(5)) / 2;

    // Seed-based palette rotation for color diversity (pgen#2460: exposed as colorOffset select).
    const paletteOffset = getParam(options, paramDefs, 'colorOffset');
    const rotated = (i: number) => fgColors[(i + paletteOffset) % fgColors.length];

    // Seed-based brightness variation range (pgen#2460: exposed as slider, seedRandomize:true).
    const brightnessVariation = getParam(options, paramDefs, 'brightnessVariation');

    // Pick colors for kites and darts (with seed-based rotation)
    const kiteColor1 = rotated(0);
    const kiteColor2 = rotated(1);
    const dartColor1 = rotated(2);
    const dartColor2 = rotated(3);

    // Triangle types for Robinson decomposition
    // Type 0 = "thin" (dart half), Type 1 = "thick" (kite half)
    interface Triangle {
      type: number;
      a: [number, number];
      b: [number, number];
      c: [number, number];
    }

    // Start with a decagon of triangles centered on canvas
    const centerX = width / 2;
    const centerY = height / 2;
    const granularity = getParam(options, paramDefs, 'granularity');
    const radiusFactor = getParam(options, paramDefs, 'radiusFactor');
    const radius = (Math.max(width, height) * radiusFactor) / granularity;

    let triangles: Triangle[] = [];

    // Create initial decagon of "thick" triangles
    for (let i = 0; i < 10; i++) {
      const angle1 = (2 * Math.PI * i) / 10 - Math.PI / 2;
      const angle2 = (2 * Math.PI * (i + 1)) / 10 - Math.PI / 2;

      const b: [number, number] = [
        centerX + radius * Math.cos(angle1),
        centerY + radius * Math.sin(angle1),
      ];
      const c: [number, number] = [
        centerX + radius * Math.cos(angle2),
        centerY + radius * Math.sin(angle2),
      ];

      if (i % 2 === 0) {
        triangles.push({ type: 1, a: [centerX, centerY], b, c });
      } else {
        triangles.push({ type: 1, a: [centerX, centerY], b: c, c: b });
      }
    }

    // Subdivide for detail
    const subdivisions = getParam(options, paramDefs, 'subdivisions');
    for (let s = 0; s < subdivisions; s++) {
      const newTriangles: Triangle[] = [];

      for (const tri of triangles) {
        const { type, a, b, c } = tri;

        if (type === 1) {
          // Subdivide thick triangle (kite half)
          const p: [number, number] = [
            a[0] + (b[0] - a[0]) / phi,
            a[1] + (b[1] - a[1]) / phi,
          ];
          newTriangles.push({ type: 1, a: c, b: p, c: a });
          newTriangles.push({ type: 0, a: p, b: c, c: b });
        } else {
          // Subdivide thin triangle (dart half)
          const q: [number, number] = [
            b[0] + (a[0] - b[0]) / phi,
            b[1] + (a[1] - b[1]) / phi,
          ];
          newTriangles.push({ type: 0, a: q, b: a, c: c });
          const r: [number, number] = [
            b[0] + (c[0] - b[0]) / phi,
            b[1] + (c[1] - b[1]) / phi,
          ];
          newTriangles.push({ type: 1, a: r, b: q, c: c });
          newTriangles.push({ type: 0, a: r, b: b, c: q });
        }
      }

      triangles = newTriangles;
    }

    // Pre-fetch constant params before loop
    const edgeDarkness = getParam(options, paramDefs, 'edgeDarkness');
    const penroseLineWidth = getParam(options, paramDefs, 'lineWidth');

    // Draw all triangles
    for (const tri of triangles) {
      const { type, a, b, c } = tri;

      // Color based on type (consume rand() for ALL triangles for determinism across zoom/size)
      let fillColor: string;
      if (type === 1) {
        // Kite half — interpolate between two kite colors based on position
        const t = ((a[0] + b[0] + c[0]) / 3 / width + (a[1] + b[1] + c[1]) / 3 / height) / 2;
        fillColor = lerpColor(kiteColor1, kiteColor2, Math.max(0, Math.min(1, t)));
      } else {
        // Dart half
        const t = ((a[0] + b[0] + c[0]) / 3 / width + (a[1] + b[1] + c[1]) / 3 / height) / 2;
        fillColor = lerpColor(dartColor1, dartColor2, Math.max(0, Math.min(1, t)));
      }

      // Add slight random variation (call rand() before the visibility cull for determinism)
      const variation = rand() * brightnessVariation;
      fillColor = rand() < 0.5 ? darken(fillColor, 1 - variation) : lighten(fillColor, variation);

      // Skip triangles fully outside canvas
      const minX = Math.min(a[0], b[0], c[0]);
      const maxX = Math.max(a[0], b[0], c[0]);
      const minY = Math.min(a[1], b[1], c[1]);
      const maxY = Math.max(a[1], b[1], c[1]);
      if (maxX < 0 || minX > width || maxY < 0 || minY > height) continue;

      ctx.fillStyle = fillColor;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.lineTo(c[0], c[1]);
      ctx.closePath();
      ctx.fill();

      // Thin edge lines
      ctx.strokeStyle = darken(fillColor, edgeDarkness);
      ctx.lineWidth = penroseLineWidth;
      ctx.stroke();
    }
  },
};
