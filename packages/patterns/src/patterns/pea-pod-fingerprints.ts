import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'podBow', label: 'Pod Bow', min: 10, max: 32, step: 1, defaultValue: 23 },
  { type: 'slider', key: 'ridgeGap', label: 'Ridge Gap', min: 1.8, max: 3.6, step: 0.1, defaultValue: 2.5 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const peaPodFingerprints: PatternGenerator = {
  name: 'pea-pod-fingerprints',
  displayName: 'Pea Pod Fingerprints',
  description: 'In bowed open pods every pea has its own fingerprint, broken ridges circling off-centre whorls inside the rounded seeds.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const podBow = getParam(options, paramDefs, 'podBow');
    const ridgeGap = getParam(options, paramDefs, 'ridgeGap');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.58, Math.min(width, height) / 260 / granularity);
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

    const angle = (scene() < 0.5 ? -1 : 1) * (0.19 + scene() * 0.45);
    const visible = pictureTest(options, { unit, angle });
    const nx = Math.ceil((hx + Math.abs(Math.sin(angle)) * hy) / 178) + 1;
    const ny = Math.ceil((hy + Math.abs(Math.sin(angle)) * hx) / 87) + 1;
    ctx.rotate(angle);
    for (let j = -ny; j <= ny; j++) {
      const offset = place(j)() - 0.5;
      for (let i = -nx; i <= nx; i++) {
        const r = place(i, j);
        const x = (i + offset) * 178;
        const y = j * 87 + (r() - 0.5) * 11;
        if (!visible(x, y, 103)) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((r() - 0.5) * 0.23);
        ctx.scale(r() < 0.5 ? -1 : 1, j % 2 ? 1 : -1);
        const shell = paint(Math.floor(r() * colors.length));
        const bow = podBow * (0.84 + r() * 0.24);
        const rim = -bow * 0.5;
        const n = 4 + Math.floor(2 * r());
        ctx.beginPath();
        ctx.moveTo(-70, rim);
        ctx.bezierCurveTo(-39, rim + 1.4 * bow - 26, 30, rim + 1.4 * bow - 33, 81, rim - 10);
        ctx.bezierCurveTo(43, rim + 1.4 * bow + 34, -56, rim + 1.4 * bow + 38, -70, rim);
        fill(shell, ink, 1.9);
        ctx.beginPath();
        ctx.moveTo(-66, rim);
        ctx.quadraticCurveTo(0, rim + 2 * bow + 40, 72, rim - 3);
        stroke(bg, 2.2);
        // A small tendril at the calyx curls against the arc of the valves.
        ctx.beginPath();
        ctx.moveTo(-64, rim + 2);
        ctx.bezierCurveTo(-93, rim - 17, -63, rim - 29, -65, rim - 17);
        ctx.quadraticCurveTo(-68, rim - 11, -72, rim - 16);
        stroke(ink, 2.7);
        oval(-64, rim + 7, 14, 5, 0.85, shell, ink);
        oval(-61, rim - 5, 11, 4, -0.5, shell, ink);
        for (let p = 0; p < n; p++) {
          const bean = forkRand(r);
          const u = 2 * (p + 0.5) / n - 1;
          const radius = 57 / n * (1.06 - 0.17 * u * u);
          const dye = paint(Math.floor(bean() * colors.length));
          ctx.save();
          ctx.translate(59 * u, rim + bow * (1 - 0.76 * u * u) - 3);
          ctx.rotate((bean() - 0.5) * 2.4);
          oval(0, 0, radius + 1.2, radius + 2, 0, bg, ink);
          const bias = (bean() - 0.5) * radius * 0.63;
          const hand = bean() < 0.5 ? -1 : 1;
          const gap = Math.max(ridgeGap, 1.65 / unit);
          ctx.beginPath();
          for (let d = radius - 0.5; d > 0.9; d -= gap) {
            const center = bias * (1 - d / radius);
            const start = hand * d * 0.25;
            ctx.moveTo(center + d * Math.cos(start), d * Math.sin(start));
            for (let q = 1; q <= 35; q++) {
              const a = start + q * 0.166;
              const rho = d * (1 + 0.07 * Math.sin(a * 3 + bias));
              ctx.lineTo(center + rho * Math.cos(a), rho * 1.03 * Math.sin(a));
            }
          }
          stroke(lerpColor(dye, ink, 0.64), gap * 0.56);
          ctx.restore();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
