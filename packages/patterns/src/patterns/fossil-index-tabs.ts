import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tabReach', label: 'Tab Reach', min: 0.18, max: 0.49, step: 0.01, defaultValue: 0.33 },
  { type: 'slider', key: 'coilCount', label: 'Coil Count', min: 1.3, max: 3.1, step: 0.1, defaultValue: 2.1 },
  granularityParam({ min: 0.8 }),
];

type Dot = [number, number];

// scheme-mode: semantic
export const fossilIndexTabs: PatternGenerator = {
  name: 'fossil-index-tabs',
  displayName: 'Fossil Index Tabs',
  description: 'Torn layers of shale hold sliding specimen cards. Half-exposed ammonites alternate with fan-ribbed bivalves and segmented trilobites along the edges of punched tabs.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tabReach = getParam(options, paramDefs, 'tabReach');
    const coilCount = getParam(options, paramDefs, 'coilCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(31, Math.min(width, height) / 2.9 / granularity);
    const hx = width / (2 * unit);
    const hy = height / (2 * unit);
    const place = forkPlaces(forkRand(rand));
    const color = (index: number) => fgColors[wrapIndex(index, fgColors.length)];
    const ink = darken(color(0), 0.27);
    const chalk = lighten(bg, 0.86);
    const edge = contrastRatio(ink, bg) > contrastRatio(chalk, bg) ? ink : chalk;
    const hair = 0.75 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    function poly(fill: string, points: Dot[], rim?: string, weight = 0.013) {
      ctx.beginPath();
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      if (rim) {
        ctx.lineWidth = Math.max(hair, weight);
        ctx.strokeStyle = rim;
        ctx.stroke();
      }
    }

    function line(stroke: string, weight: number, ...points: Dot[]) {
      ctx.beginPath();
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Math.max(hair, weight);
      ctx.stroke();
    }

    function disc(fill: string, x: number, y: number, rx: number, ry = rx, rotation = 0) {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, rotation, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
    }

    // A torn sheet gets at most eight samples along each straight edge.
    function paperEdge(r: () => number, corners: { x: number; y: number }[], roughness: number): Dot[] {
      const count = unit < 54 ? 2 : 8;
      const jitter = forkRand(r);
      return corners.flatMap((a, index) => {
        const b = corners[(index + 1) % corners.length];
        return Array.from({ length: count }, (_, k): Dot => [
          a.x + (b.x - a.x) * k / count + (k ? (jitter() - 0.5) * roughness : 0),
          a.y + (b.y - a.y) * k / count + (k ? (jitter() - 0.5) * roughness : 0),
        ]);
      });
    }

    const sx = 1.23;
    const phase = place(6)() - 0.5;
    for (let row = Math.floor(-hy - phase - 0.61); row <= hy - phase + 0.61; row++) {
      const y = row + phase;
      const start = place(row)() * sx;
      for (let col = Math.floor((-hx - start - 0.83) / sx); col * sx + start <= hx + 0.83; col++) {
        const x = col * sx + start;
        if (Math.abs(x) > hx + 0.83 || Math.abs(y) > hy + 0.65) continue;
        const r = place(row, col);
        const rock = color(row + col);
        const paper = lerpColor(chalk, color(col - row), 0.22);
        const shell = lerpColor(ink, color(col + 2), 0.32);
        const reach = tabReach * 0.82 + (r() - 0.5) * 0.044;
        ctx.save();
        ctx.translate(x, y);
        // Horizontal beds continue behind each pulled card.
        for (let band = 0; band < 5; band++) {
          const top = band * 0.2 - 0.5;
          const torn: Dot[] = Array.from({ length: 12 }, (_, k) =>
            [-0.63 + k * 0.115, top + r() * 0.062]);
          poly(lerpColor(rock, band % 2 ? ink : chalk, 0.27 + r() * 0.32),
            [...torn, [0.635, top + 0.27], [-0.63, top + 0.27]]);
        }
        ctx.rotate((r() - 0.5) * 0.17);
        const end = reach - 0.075;
        const shape = paperEdge(r, [
          { x: -0.59, y: -0.32 }, { x: end - 0.07, y: -0.32 }, { x: end, y: -0.24 },
          { x: end, y: 0.25 }, { x: end - 0.08, y: 0.33 }, { x: -0.59, y: 0.33 },
        ], 0.009);
        poly(ink, shape.map(([u, v]) => [u + 0.03, v + 0.049]));
        poly(paper, shape, ink);
        disc(ink, end - 0.37, -0.19, 0.056);
        disc(rock, end - 0.37, -0.19, 0.031);
        const flap = paperEdge(r, [
          { x: -0.61, y: -0.39 }, { x: -0.37, y: -0.44 },
          { x: -0.29, y: 0.12 }, { x: -0.36, y: 0.45 }, { x: -0.62, y: 0.44 },
        ], 0.034);
        poly(lerpColor(rock, ink, 0.42), flap, ink);
        ctx.translate(end, 0);
        // Keep a spiral on every other tab, with the sequence starting
        // at a different point in each bed. All fossils cross the edge.
        const offset = Math.floor(place(row, 16, 3)() * 4);
        const kind = wrapIndex(col + offset, 4);
        const size = 0.211 + r() * 0.052;
        if (kind === 1) {
          // A bivalve has a narrow hinge and a scalloped growing edge.
          const ribs = unit > 60 ? 9 : 6;
          const fan = (t: number, reach: number): Dot => {
            const angle = (t - 0.5) * 1.71;
            return [size * reach * Math.sin(angle) * 0.74, size * (0.86 - reach * Math.cos(angle))];
          };
          const lip = Array.from({ length: ribs * 2 + 1 }, (_, k) => fan(k / (2 * ribs), k % 2 ? 1.84 : 1.71));
          poly(shell, [[-size * 0.4, size * 0.9], ...lip, [size * 0.4, size * 0.9]], ink, 0.03);
          for (let n = 0; n < ribs; n++) {
            const t = (n + 0.5) / ribs;
            poly(n % 2 ? paper : chalk, [fan(t, 0.19), fan(t - 0.31 / ribs, 1.56),
              fan(t, 1.73), fan(t + 0.31 / ribs, 1.56)]);
          }
          line(ink, 0.024, [-size * 0.49, size * 0.82], [size * 0.49, size * 0.82]);
          ctx.restore();
          continue;
        }
        if (kind === 3) {
          // A trilobite's broad head plate caps a tapered rib cage.
          const segments = unit > 54 ? 7 : 4;
          disc(ink, 0, 0.04, size * 0.65, size * 0.99);
          for (let k = segments; k >= 0; k--) {
            const t = k / segments;
            const y = size * (1.12 * t - 0.27);
            const w = size * (0.75 - 0.34 * t * t);
            const rib: Dot[] = [[-w, y + 0.045], [-w * 0.76, y], [0, y - 0.02], [w * 0.76, y], [w, y + 0.045]];
            line(ink, 0.052, ...rib);
            line(paper, 0.019, ...rib);
          }
          disc(shell, 0, 0.04, size * 0.245, size * 0.78);
          disc(ink, 0, -size * 0.58, size * 0.83, size * 0.55);
          disc(lerpColor(shell, paper, 0.61), 0, -size * 0.59, size * 0.73, size * 0.45);
          disc(shell, 0, -size * 0.56, size * 0.25, size * 0.39);
          for (const side of [-1, 1]) {
            poly(ink, [[side * size * 0.81, -size * 0.69], [side * size * 0.92, -size * 0.04],
              [side * size * 0.52, -size * 0.24]]);
          }
          if (unit > 62) {
            for (let k = 0; k < 5; k++) {
              const y = size * (0.23 * k - 0.26);
              line(paper, 0.009, [-0.038, y], [0, y - 0.01], [0.038, y]);
            }
          }
          ctx.restore();
          continue;
        }
        disc(ink, 0.018, 0.027, size + 0.013);
        disc(shell, 0, 0, size);
        const spin = r() * Math.PI * 2;
        const at = (t: number, radius: number): Dot => {
          const angle = spin + Math.PI * 2 * coilCount * t;
          return [size * radius * Math.cos(angle), size * radius * Math.sin(angle)];
        };
        if (unit > 62) {
          for (let n = 0; n < 20; n++) {
            const t = 1 - n / (20 * coilCount);
            line(lerpColor(shell, paper, 0.55), 0.012, at(t, t * 0.78), at(t + 0.014, 0.91), at(t, 1.02));
          }
        }
        const steps = unit < 54 ? 40 : 96;
        const coil = Array.from({ length: steps + 1 }, (_, n) => at(n / steps, 0.042 + 0.82 * n / steps));
        line(ink, 0.047, ...coil);
        line(chalk, 0.024, ...coil);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
