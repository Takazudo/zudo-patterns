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
    const rimWidth = 0.095;
    const holes = [];
    type Pore = { x: number; y: number; radius: number; path: ReturnType<typeof blobPoints> };
    // The curved paths pass through all the anchors. A pair closer than
    // one stroke width is a witness that the two mineral rims touch.
    function openPort(a: Pore, b: Pore, mineral: string) {
      const gap = Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius;
      if (gap < 0 || gap > rimWidth) return;
      let best = rimWidth * rimWidth;
      let start: Dot | undefined;
      let end: Dot | undefined;
      for (const p of a.path) {
        if (Math.abs(p.x - b.x) > b.radius * 1.15 + rimWidth ||
            Math.abs(p.y - b.y) > b.radius * 1.15 + rimWidth) continue;
        for (const q of b.path) {
          const d2 = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
          if (d2 >= best) continue;
          best = d2;
          start = [p.x, p.y];
          end = [q.x, q.y];
        }
      }
      if (!start || !end) return;
      const width = Math.min(neckWidth, 1.48 * Math.min(a.radius, b.radius));
      line(mineral, width + 0.066, start, end);
      line(throat, width, start, end);
    }
    const cols = Math.ceil(hx + 1.5);
    const rows = Math.ceil((hy + 1.6) / 0.86);
    let previous = new Map<number, Pore>();
    for (let j = -rows; j <= rows; j++) {
      const current = new Map<number, Pore>();
      for (let i = -cols; i <= cols; i++) {
        const a = site(i, j);
        const { r, x, y, radius } = a;
        if (Math.abs(x) > hx + 1.4 || Math.abs(y) > hy + 1.4) continue;
        const join = forkRand(r);
        const mineral = lerpColor(color(i + j), edge, 0.45);
        const path = blobPoints(r, { x, y, rx: radius, ry: radius * (0.9 + r() * 0.13), irregularity: 0.1, points: 15 });
        const pore = { x, y, radius, mineral, path };
        holes.push(pore);
        current.set(i, pore);
        ctx.beginPath();
        traceClosedPath(ctx, path);
        ctx.strokeStyle = lerpColor(bg, mineral, 0.48);
        ctx.lineWidth = Math.max(hair, rimWidth);
        ctx.stroke();
        for (let n = 0; n < (unit > 44 ? 9 : 2); n++) {
          const dx = x + r() - 0.5;
          const dy = y + r() - 0.5;
          const size = 0.013 + 0.058 * r() ** 2;
          disc(mineral, dx, dy, size, size * 0.76, r() * 3);
          if (size > 0.04) disc(bg, dx + size * 0.23, dy + size * 0.14, size * 0.54);
        }

        // Paired vesicles form in the space between the large ones.
        // Some stay isolated. Only touching mineral rims admit a neck.
        const angle = Math.PI / 6 + Math.floor(join() * 6) * Math.PI / 3 + 0.36 * (join() - 0.5);
        const small = (0.12 + join() * 0.073) * poreSpread;
        const spacing = radius + small + 0.015 + 0.18 * join() ** 2;
        const sx = x + spacing * Math.cos(angle);
        const sy = y + spacing * Math.sin(angle);
        const satellitePath = blobPoints(join, { x: sx, y: sy, rx: small, irregularity: 0.09, points: 12 });
        const satellite = { x: sx, y: sy, radius: small, mineral, path: satellitePath };
        holes.push(satellite);
        ctx.beginPath();
        traceClosedPath(ctx, satellitePath);
        ctx.stroke();

        openPort(pore, satellite, mineral);
        // Each pair of large pores is considered once on the staggered grid.
        for (const other of [current.get(i - 1), previous.get(i), previous.get(i + (j % 2 ? 1 : -1))]) {
          if (other) openPort(pore, other, mineral);
        }
      }
      previous = current;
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
