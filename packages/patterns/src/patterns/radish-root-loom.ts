import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'warpBend', label: 'Warp Bend', min: 2, max: 10, step: 0.5, defaultValue: 6 },
  { type: 'slider', key: 'rootCount', label: 'Root Count', min: 3, max: 7, step: 1, defaultValue: 5 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const radishRootLoom: PatternGenerator = {
  name: 'radish-root-loom',
  displayName: 'Radish Root Loom',
  description: 'Long white daikon taper into a warp of forked roots that takes turns passing above and below coloured seams of soil.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const warpBend = getParam(options, paramDefs, 'warpBend');
    const rootCount = getParam(options, paramDefs, 'rootCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.52, Math.min(width, height) / 351 / granularity);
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

    const rows = Math.ceil(hy / 171) + 1;
    const cols = Math.ceil(hx / 94) + 1;
    const season = scene() * 3;
    const offset = scene() * 28;
    const pale = contrastingColor('#000000', [ink, bg, ...fgColors], Infinity);
    const contour = contrastingColor(pale, [bg, ink], Infinity);
    const count = Math.round(rootCount);
    for (let j = -rows; j <= rows; j++) {
      const y = j * 171 + offset;
      if (Math.abs(y) > hy + 101) continue;
      const soil = paint(j);
      const weft = Array.from({ length: 6 }, (_, h) =>
        lerpColor(paint(h - j), ink, h % 2 ? 0.34 : 0.69));
      ctx.fillStyle = lerpColor(soil, bg, 0.26);
      ctx.fillRect(-hx, y - 17, hx * 2, 109);
      for (let h = 0; h < 6; h++) {
        ctx.fillStyle = weft[h];
        ctx.fillRect(-hx, y + 12 + h * 13, hx * 2, 8);
      }
      const shift = place(j)() - 0.5;
      for (let i = -cols; i <= cols; i++) {
        const x = (i + shift) * 94;
        if (Math.abs(x) > hx + 57) continue;
        const r = place(i, j);
        ctx.save();
        ctx.translate(x, y);
        const leaves = 4 + Math.floor(r() * 3);
        const lean = (r() - 0.5) * 0.6;
        const turnip = r() > 0.56;
        const root = lerpColor(pale, bg, 0.14);
        const a = turnip ? 24 : 18;
        const b = turnip ? -29 : -38;
        const top = b - 12;
        for (let p = 0; p < leaves; p++) {
          const leaf = forkRand(r);
          ctx.save();
          ctx.translate(0, top);
          ctx.rotate((p / (leaves - 1) - 0.5) * 2.44 + lean);
          const d = 22 + leaf() * 17;
          const green = paint(Math.floor(leaf() * colors.length));
          ctx.beginPath();
          ctx.moveTo(0, 3);
          ctx.bezierCurveTo(-2, -9, -16, -10, -8, -d * 0.64);
          ctx.bezierCurveTo(-14, -d - 6, 13, -d - 6, 8, -d * 0.62);
          ctx.quadraticCurveTo(12, -14, 0, 3);
          fill(green, ink, 1.3);
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(0, -d * 0.74);
          stroke(bg, 1.4);
          ctx.restore();
        }
        const phase = season + r() * Math.PI * 2;
        const thick = 23 / count;
        // Lay the warp over the seams, then restore every other underpass.
        for (let p = 0; p < count; p++) {
          const t = p / (count - 1) - 0.5;
          const at = (v: number) => t * (13 + 37 * Math.min(1, v / 26))
            + warpBend * Math.sin(phase + v * 0.067) + 5 * lean;
          ctx.beginPath();
          ctx.moveTo(t * 11, -14);
          for (let v = 0; v <= 84; v += 2) ctx.lineTo(at(v), v);
          stroke(contour, thick + 2.4);
          stroke(root, thick);
          for (let h = 0; h < 6; h++) {
            if ((p + h + i + j) % 2 === 0) continue;
            const center = at(16 + 13 * h);
            ctx.fillStyle = weft[h];
            ctx.fillRect(center - 0.5 * thick - 3, 12 + h * 13, thick + 6, 8);
          }
        }
        ctx.beginPath();
        ctx.moveTo(0, top);
        ctx.bezierCurveTo(-a * 1.5, top - 8, -a, -16, -8, 0);
        ctx.quadraticCurveTo(0, 6, 9, 0);
        ctx.bezierCurveTo(a, -16, a * 1.5, top - 9, 0, top);
        fill(root, contour, 2.3);
        for (let k = 0; k < 4; k++) {
          const side = k % 2 ? 1 : -1;
          oval(side * a * 0.45, top + 9 + k * 7, 4.4 - 0.45 * k, 0.94, -0.14, contour);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
