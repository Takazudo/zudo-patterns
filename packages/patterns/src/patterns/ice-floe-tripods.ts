import { darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crackWidth', label: 'Crack Width', min: 0.025, max: 0.16, step: 0.005, defaultValue: 0.07 },
  { type: 'slider', key: 'legReach', label: 'Leg Reach', min: 0.13, max: 0.35, step: 0.01, defaultValue: 0.25 },
  granularityParam({ min: 0.8 }),
];

type Dot = [number, number];

// scheme-mode: semantic
export const iceFloeTripods: PatternGenerator = {
  name: 'ice-floe-tripods',
  displayName: 'Ice Floe Tripods',
  description: 'A survey of drifting ice with tripod stations and triangulation lines that break off at the jagged channels between floes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const crackWidth = getParam(options, paramDefs, 'crackWidth');
    const legReach = getParam(options, paramDefs, 'legReach');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(31, Math.min(width, height) / 3.1 / granularity);
    const hx = width / (2 * unit);
    const hy = height / (2 * unit);
    const place = forkPlaces(forkRand(rand));
    const color = (index: number) => fgColors[wrapIndex(index, fgColors.length)];
    const ink = darken(color(0), 0.27);
    const chalk = lighten(bg, 0.86);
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

    // Adjacent floes share the same fractured coastline before the
    // shrink. Survey lines are clipped at both banks of every lead.
    const ox = place(2)() - 0.5;
    const oy = place(5)() - 0.5;
    function node(i: number, j: number, spread: number): Dot {
      const r = place(i, j);
      return [i + ox + (r() - 0.5) * spread, j + oy + (r() - 0.5) * spread];
    }
    const station = (i: number, j: number): Dot => {
      const [x, y] = node(i, j, 0.23);
      return [x + 0.5, y + 0.5];
    };
    const sea = lerpColor(bg, ink, 0.71);
    ctx.fillStyle = sea;
    ctx.fillRect(-hx, -hy, 2 * hx, 2 * hy);
    for (let j = Math.floor(-hy - oy - 0.4); j <= hy - oy + 0.4; j++) {
      for (let i = Math.floor(-hx - ox - 0.4); i <= hx - ox + 0.4; i++) {
        const [x, y] = station(i, j);
        if (Math.abs(x) > hx + 0.94 || Math.abs(y) > hy + 0.94) continue;
        const r = place(i, j, 1);
        const tint = color(i + j);
        const coast: Dot[] = [];
        for (const [a, b, c, d] of [[i, j, i + 1, j], [i + 1, j, i + 1, j + 1],
          [i + 1, j + 1, i, j + 1], [i, j + 1, i, j]]) {
          const [u, v] = node(a, b, 0.4);
          const [s, t] = node(c, d, 0.4);
          const notch = place(a + c, b + d, 34);
          coast.push([u, v], [(u + s) / 2 + (notch() - 0.5) * 0.23, (v + t) / 2 + (notch() - 0.5) * 0.23]);
        }
        const ice = coast.map(([u, v]): Dot => [u + (x - u) * crackWidth, v + (y - v) * crackWidth]);
        poly(lerpColor(tint, chalk, 0.53 + r() * 0.38), ice);
        ctx.save();
        ctx.clip();
        line(chalk, 0.055, ...ice.slice(0, 4));
        poly(lerpColor(tint, ink, 0.21), [...ice.slice(4), [x + 0.08, y + 0.29]]);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]]) {
          const target = station(i + dx, j + dy);
          line(lerpColor(ink, tint, 0.29), 0.012, [x, y], target);
        }
        if (unit > 42) {
          line(sea, 0.01, ice[1], [x + 0.13, y - 0.27], [x + 0.09, y - 0.23]);
          for (let k = 0; k < 5; k++) disc(chalk, x - r() * 0.37, y - r() * 0.35, 0.034, 0.012, -0.6);
        }
        const feet: Dot[] = [];
        const turn = r() * 1.3 - 0.65;
        for (let n = 0; n < 3; n++) {
          const angle = turn + n * Math.PI * 2 / 3 - Math.PI / 2;
          feet.push([x + legReach * Math.cos(angle), y + legReach * Math.sin(angle)]);
        }
        poly(lerpColor(tint, chalk, 0.35), feet, ink, 0.02);
        for (const p of feet) {
          line(ink, 0.044, [x, y], p);
          disc(ink, ...p, Math.min(0.039, legReach * 0.2));
          disc(chalk, ...p, Math.min(0.018, legReach * 0.09));
        }
        const hub = Math.min(0.098, legReach * 0.4);
        disc(ink, x, y, hub);
        disc(chalk, x, y, hub * 0.64);
        disc(ink, x, y, hub * 0.35);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
