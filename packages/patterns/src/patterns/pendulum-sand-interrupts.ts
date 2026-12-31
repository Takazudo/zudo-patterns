import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'swingAngle', label: 'Swing Angle', min: 32, max: 63, step: 1, defaultValue: 50 },
  { type: 'slider', key: 'stoneRadius', label: 'Stone Radius', min: 6, max: 14, step: 1, defaultValue: 10 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const pendulumSandInterrupts: PatternGenerator = {
  name: 'pendulum-sand-interrupts',
  displayName: 'Pendulum Sand Interrupts',
  description:
    'Pendulums comb nested arcs into sand. Pebbles part each furrow into two shorter channels and a pointed bob hangs over the last grains of the interrupted swing.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const swingAngle = getParam(options, paramDefs, 'swingAngle');
    const stoneRadius = getParam(options, paramDefs, 'stoneRadius');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 2.1);
    if (!colors.length) colors.push(contrastingColor(bg, ['#000000', '#ffffff'], 4.5));
    const ink = contrastingColor(bg, colors, 6);
    const color = (i: number) => colors[wrapIndex(i, colors.length)];
    const place = forkPlaces(forkRand(rand));
    const unit = Math.max(0.32, Math.min(width, height) / 287 / granularity);
    const halfX = width / (2 * unit),
      halfY = height / (2 * unit);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const thin = Math.max(0.68 / unit, 0.7);
    const stroke = (c: string, w: number) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = Math.max(thin, w);
      ctx.stroke();
    };
    const fill = (c: string) => {
      ctx.fillStyle = c;
      ctx.fill();
    };
    const oval = (c: string, x: number, y: number, rx: number, ry = rx) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      fill(c);
    };
    const path = (...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    };

    const sweep = (swingAngle * Math.PI) / 180;
    const phase = rand() * 74;
    const stepY = 98;
    for (let row = -Math.ceil(halfY / stepY) - 1; row <= halfY / stepY + 1; row++) {
      const y = row * stepY;
      const shift = phase + place(row, 5)() * 68 - 71;
      if (Math.abs(y) > halfY + 64) continue;
      for (let col = -Math.ceil(halfX / 155) - 1; col <= halfX / 155 + 1; col++) {
        const x = col * 155 + shift;
        if (Math.abs(x) > halfX + 98) continue;
        const rng = place(row, col, 6);
        const sand = color(col + row),
          stone = color(row - col + 1);
        const rockAngle = (rng() - 0.5) * 0.68,
          rockDistance = 52 + rng() * 10;
        const radius = stoneRadius * (0.86 + rng() * 0.25);
        const bobAngle = rockAngle + (rockAngle < 0 ? 1 : -1) * sweep * 0.82;
        ctx.save();
        ctx.translate(x, y - 42);
        ctx.rotate((rng() - 0.5) * 0.29);
        // Resolve the obstacle in polar coordinates. Furrows on opposite
        // sides of its centre choose opposite banks and resume downstream.
        const depth = unit < 0.65 ? 6 : 8;
        for (let j = 0; j < depth; j++) {
          const distance = 32 + (49 * j) / (depth - 1);
          const span = sweep * (0.76 + (0.24 * j) / (depth - 1));
          ctx.beginPath();
          for (let k = 0; k <= 48; k++) {
            const a = ((2 * k) / 48 - 1) * span;
            const along = (a - rockAngle) * rockDistance;
            const across = distance - rockDistance;
            const flex = Math.max(0, 1 - (along / (radius * 2.35)) ** 2) ** 2;
            const d = distance + Math.sign(across) * Math.max(0, radius + 6 - Math.abs(across)) * flex;
            const px = Math.sin(a) * d,
              py = Math.cos(a) * d;
            if (k === 0 || Math.hypot(across, along) < radius * 0.71) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          stroke(lerpColor(bg, sand, 0.3), 4.2);
          stroke(sand, 1.9);
        }
        const rx = Math.sin(rockAngle) * rockDistance,
          ry = Math.cos(rockAngle) * rockDistance;
        oval(bg, rx, ry, radius + 1);
        oval(ink, rx, ry + 1, radius, radius * 0.86);
        ctx.beginPath();
        ctx.ellipse(rx, ry - 1, radius * 0.98, radius * 0.75, rockAngle * 2, 0, Math.PI * 2);
        fill(stone);
        oval(bg, rx - radius * 0.23, ry - radius * 0.37, radius * 0.35, radius * 0.15);
        const bx = 56 * Math.sin(bobAngle),
          by = 56 * Math.cos(bobAngle);
        path(0, 0, bx, by);
        stroke(bg, 5);
        stroke(ink, 3.3);
        oval(ink, 0, 0, 4);
        oval(bg, 0, 0, 1.5);
        oval(ink, bx, by, 8, 9);
        stroke(bg, 1.6);
        path(bx - 5, by + 4, bx, by + 15, bx + 5, by + 4);
        fill(ink);
        oval(bg, bx - 2, by - 3, 2);
        if (unit > 0.62)
          for (let j = 0; j < 24; j++) {
            const a = (rng() - 0.5) * 2.4,
              d = 83 + rng() * 9;
            oval(j % 3 ? sand : stone, Math.sin(a) * d, Math.cos(a) * d, 0.5 + rng());
          }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
