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
  description: 'A pea pod springs apart in two curling valves. Fingerprinted peas nest at the hinge and in each rolled lip, with a stray seed bouncing out between them.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const podBow = getParam(options, paramDefs, 'podBow');
    const ridgeGap = getParam(options, paramDefs, 'ridgeGap');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.49, Math.min(width, height) / 345 / granularity);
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

    const pea = (x: number, y: number, radius: number, bean: () => number) => {
      const dye = paint(Math.floor(bean() * colors.length));
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((bean() - 0.5) * 2.4);
      oval(0, 0, radius + 1.5, radius + 2, 0, bg, ink);
      const bias = (bean() - 0.5) * radius * 0.71;
      const hand = bean() < 0.5 ? -1 : 1;
      // Widen fine ridges together on tiny peas without flattening the control.
      const gap = ridgeGap + Math.max(0, 1.46 / unit - 1.8);
      ctx.beginPath();
      for (let d = radius - 0.5; d > 0.9; d -= gap) {
        const center = bias * (1 - d / radius);
        const start = hand * d * 0.25;
        for (let q = 0; q <= 35; q++) {
          const a = start + q * 0.166;
          const rho = d * (1 + 0.07 * Math.sin(a * 3 + bias));
          const px = center + rho * Math.cos(a);
          const py = rho * 1.03 * Math.sin(a);
          if (q === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
      }
      stroke(lerpColor(dye, ink, 0.64), gap * 0.54);
      ctx.restore();
    };

    const angle = (scene() - 0.5) * 0.75;
    const visible = pictureTest(options, { unit, angle });
    const nx = Math.ceil((hx + Math.abs(Math.sin(angle)) * hy) / 154) + 1;
    const ny = Math.ceil((hy + Math.abs(Math.sin(angle)) * hx) / 158) + 1;
    const drift = scene() * 0.44 - 0.22;
    ctx.rotate(angle);
    for (let j = -ny; j <= ny; j++) {
      const offset = drift + j % 2 * 0.48 + (place(j)() - 0.5) * 0.16;
      for (let i = -nx; i <= nx; i++) {
        const r = place(i, j);
        const x = (i + offset) * 154;
        const y = j * 158 + (r() - 0.5) * 13;
        if (!visible(x, y, 93)) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((r() - 0.5) * 1.15 + (r() < 0.28 ? Math.PI : 0));
        if (r() < 0.5) ctx.scale(-1, 1);
        const shell = paint(Math.floor(r() * colors.length));
        const bow = podBow * (0.92 + r() * 0.14);
        const hinge = 42;
        const spring = 7 + 12 * r();
        // The seam opens from one calyx. Each half rolls back on its own seed pocket.
        ctx.beginPath();
        ctx.moveTo(0, hinge);
        ctx.bezierCurveTo(-6, 64, 27, 75, 24, 56);
        ctx.bezierCurveTo(23, 48, 13, 54, 18, 58);
        stroke(ink, 2.7);
        for (const side of [-1, 1]) {
          const valve = forkRand(r);
          const pocket = 14 + 0.59 * bow;
          const pocketY = side === 1 ? -10 - spring : -8 + valve() * 5;
          const tip = pocket + bow * 0.86;
          const coat = side === 1 ? shell : lerpColor(shell, bg, 0.28);
          ctx.save();
          ctx.scale(side, 1);
          ctx.beginPath();
          ctx.moveTo(0, hinge + 4);
          ctx.bezierCurveTo(23, 39, tip + 34, pocketY + 8, tip, pocketY - 24);
          if (side === 1) {
            // The pointed tip of the long valve still carries a strand of the seam.
            ctx.quadraticCurveTo(tip - 7, pocketY - 31, pocket - 10, pocketY - 46);
            ctx.quadraticCurveTo(pocket - 4, pocketY - 30, pocket - 8, pocketY - 15);
          } else {
            ctx.bezierCurveTo(tip - 12, pocketY - 39, pocket - 18, pocketY - 28, pocket - 12, pocketY - 10);
          }
          ctx.bezierCurveTo(pocket + 24, pocketY - 24, pocket + 13, pocketY + 13, pocket - 4, pocketY + 16);
          ctx.quadraticCurveTo(3, 9, 0, 16);
          ctx.closePath();
          fill(coat, ink, 2.4);
          ctx.beginPath();
          ctx.moveTo(5, 40);
          ctx.bezierCurveTo(26, 30, tip + 24, pocketY + 6, tip - 3, pocketY - 19);
          stroke(bg, 2.4);
          ctx.beginPath();
          ctx.moveTo(0, hinge + 4);
          ctx.quadraticCurveTo(21, hinge + 7, 26, hinge - 14);
          ctx.quadraticCurveTo(4, hinge - 11, 0, hinge + 4);
          fill(shell, ink, 1.7);
          if (unit > 0.6) oval(9, hinge - 2, 8, 0.9, -0.58, bg);
          if (unit > 0.64) {
            // Fine seams turn around the seed sockets and meet at the tip.
            ctx.beginPath();
            ctx.moveTo(14, 24);
            ctx.quadraticCurveTo(pocket + 19, pocketY + 8, pocket + 16, pocketY - 4);
            ctx.quadraticCurveTo(pocket + 15, pocketY - 15, pocket, pocketY - 20);
            stroke(lerpColor(coat, bg, 0.6), 1.6);
          }
          pea(pocket, pocketY, side === 1 ? 16 : 13.7, valve);
          ctx.restore();
        }
        pea(0, 20, 14.6, forkRand(r));
        if (r() < 0.73) {
          const lift = 41 + r() * 13;
          ctx.beginPath();
          ctx.moveTo(-4, -lift + 17);
          ctx.quadraticCurveTo(-1, -lift + 21, -1, -lift + 28);
          ctx.moveTo(-10, -lift + 16);
          ctx.lineTo(-8, -lift + 21);
          stroke(ink, 1.8);
          pea(-9, -lift, 9.5, forkRand(r));
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
