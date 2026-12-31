import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, blobPoints, traceClosedPath } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'neckWidth', label: 'Neck Width', min: 0.06, max: 0.24, step: 0.01, defaultValue: 0.14 },
  { type: 'slider', key: 'poreSpread', label: 'Pore Spread', min: 0.65, max: 1.15, step: 0.01, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

type Dot = [number, number];

// scheme-mode: semantic
export const pumiceAirPorts: PatternGenerator = {
  name: 'pumice-air-ports',
  displayName: 'Pumice Air Ports',
  description: 'A section through pumice where pinched air channels open between adjacent vesicles and tiny blind pits pepper the intervening walls.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const neckWidth = getParam(options, paramDefs, 'neckWidth');
    const poreSpread = getParam(options, paramDefs, 'poreSpread');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(25, Math.min(width, height) / 3.4 / granularity);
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

    const phase = place(7)() - 0.5;
    const site = (i: number, j: number) => {
      const r = place(i, j);
      const x = i + (j % 2 === 0 ? -0.25 : 0.25) + (r() - 0.5) * 0.29;
      const y = j * 0.86 + phase + (r() - 0.5) * 0.27;
      const radius = (0.27 + r() * 0.13) * poreSpread;
      return { x, y, radius, r };
    };
    const throat = lerpColor(bg, edge, 0.95);
    const holes = [];
    const cols = Math.ceil(hx + 1.5);
    const rows = Math.ceil((hy + 1.6) / 0.86);
    for (let j = -rows; j <= rows; j++) {
      for (let i = -cols; i <= cols; i++) {
        const a = site(i, j);
        const { r, x, y, radius } = a;
        if (Math.abs(x) > hx + 1.4 || Math.abs(y) > hy + 1.4) continue;
        const join = forkRand(r);
        const mineral = lerpColor(color(i + j), edge, 0.45);
        const path = blobPoints(r, { x, y, rx: radius, ry: radius * (0.7 + r() * 0.36), irregularity: 0.16 });
        holes.push({ ...a, mineral, path });
        ctx.beginPath();
        traceClosedPath(ctx, path);
        ctx.strokeStyle = lerpColor(bg, mineral, 0.48);
        ctx.lineWidth = Math.max(hair, 0.095);
        ctx.stroke();
        for (let n = 0; n < (unit > 44 ? 9 : 2); n++) {
          const dx = x + r() - 0.5;
          const dy = y + r() - 0.5;
          const size = 0.013 + 0.058 * r() ** 2;
          disc(mineral, dx, dy, size, size * 0.76, r() * 3);
          if (size > 0.04) disc(bg, dx + size * 0.23, dy + size * 0.14, size * 0.54);
        }

        // Only the three forward neighbours can share a channel.
        const neighbors = [site(i + 1, j), site(i, j + 1), site(i + (j % 2 ? 1 : -1), j + 1)];
        const clearance = (b: typeof a) => Math.hypot(x - b.x, y - b.y) - radius - b.radius;
        neighbors.sort((u, v) => clearance(u) - clearance(v));
        for (const b of neighbors) {
          if (b !== neighbors[0] && (clearance(b) > 0.48 || join() < 0.59)) continue;
          const waist: Dot = [(x + b.x) / 2, (y + b.y) / 2 + join() * 0.12 - 0.06];
          line(mineral, neckWidth + 0.066, [x, y], waist, [b.x, b.y]);
          line(throat, neckWidth, [x, y], waist, [b.x, b.y]);
        }
      }
    }
    for (const { x, y, radius, path, mineral } of holes) {
      if (Math.abs(x) > hx + 0.6 || Math.abs(y) > hy + 0.6) continue;
      ctx.beginPath();
      traceClosedPath(ctx, path);
      ctx.fillStyle = throat;
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.translate(radius * 0.19, radius * 0.23);
      ctx.beginPath();
      traceClosedPath(ctx, path);
      ctx.fillStyle = lerpColor(throat, mineral, 0.5);
      ctx.fill();
      ctx.restore();
      if (unit > 44) disc(lerpColor(bg, throat, 0.5), x + radius * 0.27, y + radius * 0.46, radius * 0.29, radius * 0.055, -0.35);
    }
    ctx.restore();
  },
};
