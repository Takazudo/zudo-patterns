import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slitAngle', label: 'Slit Angle', min: 12, max: 38, step: 1, defaultValue: 24 },
  { type: 'slider', key: 'plumeSpan', label: 'Plume Span', min: 15, max: 34, step: 1, defaultValue: 25 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const milkweedSignalFlares: PatternGenerator = {
  name: 'milkweed-signal-flares',
  displayName: 'Milkweed Signal Flares',
  description: 'Split milkweed husks launch glowing parachutes of silk. Shafts of light shine through distant pods in the wake of each seed.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slitAngle = getParam(options, paramDefs, 'slitAngle');
    const plumeSpan = getParam(options, paramDefs, 'plumeSpan');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.43, Math.min(width, height) / 378 / granularity);
    const hx = width / (2 * unit);
    const hy = height / (2 * unit);
    const place = forkPlaces(rand);
    const scene = forkRand(rand);
    const best = contrastingColor(bg, fgColors, Infinity);
    const ink = contrastRatio(bg, best) >= 2.5 ? best : contrastingColor(bg, ['#000000', '#ffffff'], Infinity);
    const colors = fgColors.map(c => contrastRatio(c, bg) < 1.55 ? lerpColor(c, ink, 0.56) : c);
    const paint = (i: number) => colors[wrapIndex(i, colors.length)];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const stroke = (color: string, weight: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(weight, 0.76 / unit);
      ctx.stroke();
    };
    const fill = (color: string, rim?: string, weight = 1) => {
      ctx.fillStyle = color;
      ctx.fill();
      if (rim) stroke(rim, weight);
    };
    const oval = (x: number, y: number, rx: number, ry: number, turn: number, color: string, rim?: string) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, turn, 0, 2 * Math.PI);
      fill(color, rim);
    };

    const blaze = scene() < 0.5 ? 1 : -1;
    const draft = (scene() - 0.5) * 0.86;
    const nx = Math.ceil(hx / 143) + 2;
    const ny = Math.ceil(hy / 178) + 2;
    const split = slitAngle * Math.PI / 180;
    const light = contrastingColor('#000000', [bg, ...fgColors, ink], Infinity);
    const deep = contrastingColor(light, [bg, ...fgColors, ink], Infinity);
    const night = lerpColor(bg, deep, 0.85);
    ctx.fillStyle = night;
    ctx.fillRect(-hx, -hy, 2 * hx, 2 * hy);
    const husk = (color: string, distance: number) => {
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.rotate(side * split * distance);
        ctx.scale(side, 1);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.bezierCurveTo(-8, -19, -8, -39, 0, -59);
        ctx.bezierCurveTo(28, -40, 16, -11, 0, 0);
        fill(lerpColor(color, deep, 0.3), color, 2);
        ctx.beginPath();
        ctx.moveTo(0, -3);
        ctx.quadraticCurveTo(9, -34, 0, -56);
        stroke(light, 2);
        for (let h = 0; h < 5; h++) oval(-1, -12 - h * 7, 2.9, 4, -0.4, light);
        ctx.restore();
      }
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(-10, 8, -6, 20);
      stroke(color, 3);
    };
    // Print the distant layer first so the streaks can shine across it.
    for (const far of [true, false]) {
      for (let j = -ny; j <= ny; j++) {
        const shift = place(j)() - 0.5;
        for (let i = -nx; i <= nx; i++) {
          const r = place(i, j);
          const x = (i + shift) * 143 + (r() - 0.5) * 24 + (far ? 52 * blaze : 0);
          const y = j * 178 + 61 + (r() - 0.5) * 30 - (far ? 93 : 0);
          const reach = far ? 56 : 190;
          if (Math.abs(x) > hx + reach || Math.abs(y) > hy + reach) continue;
          const hue = paint(Math.floor(r() * colors.length));
          const glow = lerpColor(hue, light, 0.42);
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(draft + (r() - 0.5) * 0.55);
          if (far) {
            ctx.globalAlpha = 0.34;
            ctx.scale(0.66, 0.66);
            ctx.rotate(blaze * 0.68);
            husk(hue, 0.71);
          } else {
            husk(glow, 1);
            const n = r() > 0.5 ? 3 : 4;
            for (let p = 0; p < n; p++) {
              const wisp = forkRand(r);
              const angle = (p / (n - 1) - 0.5) * (0.58 + split) + blaze * 0.15;
              const d = 67 + 39 * wisp() + (p === 1 ? 19 : 0);
              const span = plumeSpan * (0.68 + wisp() * 0.39);
              ctx.save();
              ctx.rotate(angle);
              ctx.beginPath();
              ctx.moveTo(0, -17);
              ctx.quadraticCurveTo(5, -d * 0.7, 0, -d);
              stroke(withAlpha(glow, 0.25), 6);
              stroke(glow, 1.45);
              ctx.translate(0, -d);
              const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, span * 1.64);
              halo.addColorStop(0, light);
              halo.addColorStop(0.32, withAlpha(glow, 0.51));
              halo.addColorStop(1, withAlpha(glow, 0));
              ctx.fillStyle = halo;
              ctx.fillRect(-span * 2, -span * 2, span * 4, span * 4);
              ctx.beginPath();
              for (let k = -6; k <= 6; k++) {
                const t = k / 6;
                const top = -span * (1 - t * t * 0.53);
                ctx.moveTo(0, 0);
                ctx.quadraticCurveTo(t * span * 0.44, top * 1.16, t * span, top);
              }
              stroke(light, 1.35);
              oval(0, 5, 3.7, 7, 0.23, deep, light);
              oval(0, -1, 2.8, 2.8, 0, light);
              ctx.restore();
            }
          }
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
