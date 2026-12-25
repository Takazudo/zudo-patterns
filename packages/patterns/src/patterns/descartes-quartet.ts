import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'levels',
    label: 'Levels',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'tiles',
    label: 'Tiles',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Descartes quartet. Apply Descartes' circle theorem to grow mutually-tangent
 * quadruples a few levels. Starting with 3 mutually-tangent circles, the
 * theorem gives the 4th tangent circle. Shallow growth (not full gasket).
 * Colored by generation level.
 */
// scheme-mode: semantic
export const descartesCuartet: PatternGenerator = {
  name: 'descartes-quartet',
  displayName: 'Descartes Quartet',
  description: 'Mutually tangent circle quadruples grown by the Descartes circle theorem, each new disc nestling into the curvilinear triangle between three kissing parents.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const maxLevels = Math.max(1, Math.round(getParam(options, paramDefs, 'levels')));
    const numTiles = Math.max(1, Math.round(getParam(options, paramDefs, 'tiles')));

    // Consume rand unconditionally
    const jitter = rand() * 0.05;

    const colorFor = (gen: number): string => fgColors[gen % fgColors.length];

    interface Circle { cx: number; cy: number; r: number; }

    const drawCircle = (c: Circle, gen: number): void => {
      if (c.r < 0.5) return;
      ctx.beginPath();
      ctx.arc(c.cx, c.cy, c.r, 0, Math.PI * 2);
      ctx.fillStyle = colorFor(gen);
      ctx.fill();
    };

    // Descartes' theorem: given curvatures k1,k2,k3, the 4th is:
    // k4 = k1+k2+k3 + 2*sqrt(k1*k2 + k2*k3 + k3*k1)
    // Center: k4*z4 = k1*z1 + k2*z2 + k3*z3 + 2*sqrt(k1*k2*z1*z2 + k2*k3*z2*z3 + k3*k1*z3*z1)
    // We use a simplified placement: the 4th circle tangent to the 3 sits in
    // the gap between them. For 3 equal circles of radius r arranged in a triangle,
    // the inner tangent circle has r4 = r * (2*sqrt(3) - 3) / 3 ≈ 0.155 * r

    const cellW = width / numTiles;
    const cellH = height / numTiles;

    for (let ty = 0; ty < numTiles; ty++) {
      for (let tx = 0; tx < numTiles; tx++) {
        const ox = tx * cellW + cellW / 2;
        const oy = ty * cellH + cellH / 2;
        const R = Math.min(cellW, cellH) * 0.3 * granularity * (1 + jitter);

        // Three mutually-tangent equal circles arranged in an equilateral triangle
        // Each has radius R, centers at distance 2R/sqrt(3) * ... 
        // For 3 equal circles of radius R arranged in equilateral triangle:
        // centers at distance 2R/sqrt(3) from centroid is wrong. 
        // Actually: if 3 equal circles of radius R are mutually tangent, centers form 
        // equilateral triangle with side 2R, centroid at distance 2R/sqrt(3).
        const dist = 2 * R / Math.sqrt(3);

        const c0: Circle = { cx: ox + Math.cos(Math.PI / 6) * dist, cy: oy - Math.sin(Math.PI / 6) * dist, r: R };
        const c1: Circle = { cx: ox - dist, cy: oy, r: R };
        const c2: Circle = { cx: ox + Math.cos(Math.PI / 6) * dist, cy: oy + Math.sin(Math.PI / 6) * dist, r: R };

        // Wait, let's use a cleaner arrangement:
        // centers at angles 90, 210, 330 degrees at distance dist from ox,oy
        const angles = [Math.PI / 2, Math.PI / 2 + (2 * Math.PI / 3), Math.PI / 2 + (4 * Math.PI / 3)];
        const cc0: Circle = { cx: ox + Math.cos(angles[0]) * dist, cy: oy + Math.sin(angles[0]) * dist, r: R };
        const cc1: Circle = { cx: ox + Math.cos(angles[1]) * dist, cy: oy + Math.sin(angles[1]) * dist, r: R };
        const cc2: Circle = { cx: ox + Math.cos(angles[2]) * dist, cy: oy + Math.sin(angles[2]) * dist, r: R };

        drawCircle(cc0, 0);
        drawCircle(cc1, 0);
        drawCircle(cc2, 0);

        // The inner tangent circle (level 1) for 3 equal circles of radius R:
        // k4 = k1+k2+k3 + 2*sqrt(k1*k2+k2*k3+k3*k1)
        // k1=k2=k3 = 1/R => k4 = 3/R + 2*sqrt(3)/R = (3+2sqrt(3))/R
        // r4 = R/(3+2sqrt(3))
        const k = 1 / R;
        const k4inner = 3 * k + 2 * Math.sqrt(3) * k;
        const r4inner = 1 / k4inner;
        const innerCircle: Circle = { cx: ox, cy: oy, r: r4inner };
        if (maxLevels >= 1) drawCircle(innerCircle, 1);

        // Outer tangent circle (enclosing all 3):
        // k4outer = 3*k - 2*sqrt(3)*k = (3-2sqrt(3))*k < 0 (bounding)
        // |r4outer| = R/(2sqrt(3)-3)
        const k4outer = (3 - 2 * Math.sqrt(3)) * k;
        const r4outer = Math.abs(1 / k4outer);
        if (maxLevels >= 1) {
          ctx.beginPath();
          ctx.arc(ox, oy, r4outer, 0, Math.PI * 2);
          ctx.strokeStyle = fgColors[2 % fgColors.length];
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        // Level 2: Fill the three curvilinear triangles between each pair + inner
        if (maxLevels >= 2) {
          // Each curvilinear triangle between cc_i, cc_j, innerCircle
          const pairs: [Circle, Circle, Circle][] = [
            [cc0, cc1, innerCircle],
            [cc1, cc2, innerCircle],
            [cc2, cc0, innerCircle],
          ];
          for (const [a, b, c] of pairs) {
            // Curvatures
            const ka = 1 / a.r;
            const kb = 1 / b.r;
            const kc = 1 / c.r;
            const sum = ka + kb + kc;
            const disc = ka * kb + kb * kc + kc * ka;
            if (disc < 0) continue;
            const k4 = sum + 2 * Math.sqrt(Math.max(0, disc));
            if (k4 <= 0) continue;
            const r4 = 1 / k4;
            if (r4 < 0.5) continue;
            // Center is at centroid of the 3 circles' centers (approximate)
            const px = (a.cx * ka + b.cx * kb + c.cx * kc) / sum;
            const py = (a.cy * ka + b.cy * kb + c.cy * kc) / sum;
            const newC: Circle = { cx: px, cy: py, r: r4 };
            drawCircle(newC, 2);
          }
        }
      }
    }
  },
};
