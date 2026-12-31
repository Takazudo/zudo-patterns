import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fanSpan', label: 'Fan Span', min: 90, max: 146, step: 1, defaultValue: 121 },
  { type: 'slider', key: 'forkReach', label: 'Fork Reach', min: 12, max: 34, step: 1, defaultValue: 24 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const ginkgoFrostEddies: PatternGenerator = {
  name: 'ginkgo-frost-eddies',
  displayName: 'Ginkgo Frost Eddies',
  description: 'A current of split ginkgo fans, their veins breaking through scalloped leaf rims into curling dendrites of ice.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fanSpan = getParam(options, paramDefs, 'fanSpan');
    const forkReach = getParam(options, paramDefs, 'forkReach');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.48, Math.min(width, height) / 287 / granularity);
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

    const spin = scene() * 1.3 - 0.65;
    const ripple = 0.42 + scene() * 0.66;
    const visible = pictureTest(options, { unit, angle: spin });
    const boundX = hx * Math.cos(spin) + hy * Math.abs(Math.sin(spin));
    const boundY = hy * Math.cos(spin) + hx * Math.abs(Math.sin(spin));
    ctx.rotate(spin);
    const half = fanSpan * Math.PI / 360;
    const stride = 42 + 95 * Math.sin(half);
    const nx = Math.ceil(boundX / stride) + 1;
    const ny = Math.ceil(boundY / 102) + 1;
    for (let j = -ny; j <= ny; j++) {
      for (let i = -nx; i <= nx; i++) {
        const r = place(i, j);
        const wave = Math.sin(i * ripple + j * 1.4);
        const x = (i + j % 2 * 0.48 + (r() - 0.5) * 0.18) * stride;
        const y = j * 102 + wave * 14 + (r() - 0.5) * 17;
        if (!visible(x, y, 96)) continue;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(0.6 * wave + (r() - 0.5) * 0.94 + (r() < 0.3 ? Math.PI : 0));
        ctx.translate(0, 26);
        const radius = 48 + 10 * r();
        const leaf = paint(Math.floor(r() * colors.length));
        const depth = 0.26 + r() * 0.24;
        const ridges = r() < 0.5 ? 7 : 9;
        const edge = (t: number) => radius * (1 - depth * Math.exp(-t * t * 330)
          + 0.034 * Math.cos(t * Math.PI * ridges) - 0.14 * t ** 6);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(2, 15, -11, 27);
        stroke(ink, 2.4);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        for (let k = -44; k <= 44; k++) {
          const t = k / 44;
          const angle = t * half;
          ctx.lineTo(edge(t) * Math.sin(angle), -edge(t) * Math.cos(angle));
        }
        ctx.quadraticCurveTo(14, 0, 0, 0);
        fill(leaf, ink, 1.4);
        const ice = lerpColor(ink, paint(i + j), 0.43);
        for (let k = -4; k <= 4; k++) {
          const t = k / 4.6;
          const length = edge(t);
          ctx.save();
          ctx.rotate(t * half);
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.quadraticCurveTo(-3 * t, -length * 0.43, 0, -length);
          if (unit > 0.65) {
            ctx.moveTo(-t, -length * 0.58);
            ctx.lineTo(4, -length + 2);
          }
          stroke(bg, 1.45);
          ctx.translate(0, -length);
          const reach = forkReach * (k % 2 ? 0.55 : 1);
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.quadraticCurveTo(1, -reach * 0.6, 0, -reach);
          for (let h = 1; h <= 3; h++) {
            const b = reach * h / 5;
            for (const s of [-1, 1]) {
              ctx.moveTo(0, -b);
              ctx.lineTo(s * (6 - h), -b - 5);
            }
          }
          stroke(ice, 1.65);
          if (k === 0 || Math.abs(k) === 4) {
            const sign = k < 0 ? -1 : 1;
            ctx.translate(0, -reach);
            ctx.scale(sign, 1);
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.bezierCurveTo(-2, -16, 22, -14, 16, -2);
            ctx.bezierCurveTo(11, 6, 3, -3, 10, -5);
            stroke(ice, 2.2);
            oval(11, -5, 1.8, 1.8, 0, ink);
          }
          ctx.restore();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
