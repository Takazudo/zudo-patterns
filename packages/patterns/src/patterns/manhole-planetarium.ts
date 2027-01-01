import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slotCount', label: 'Slot Count', min: 3, max: 7, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'lidShift', label: 'Lid Shift', min: 12, max: 44, step: 1, defaultValue: 30 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const manholePlanetarium: PatternGenerator = {
  name: 'manhole-planetarium',
  displayName: 'Manhole Planetarium',
  description:
    'Round iron frames in the paving contain miniature night skies. Slide the slotted covers sideways to uncover more of the orbits crossing under their metal ribs.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slotCount = getParam(options, paramDefs, 'slotCount');
    const lidShift = getParam(options, paramDefs, 'lidShift');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand),
      at = forkPlaces(rand);
    const strongest = contrastingColor(bg, fgColors, 22);
    const ink = contrastRatio(bg, strongest) > 2.5 ? strongest : contrastingColor(bg, ['#111111', '#ffffff'], 4.5);
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 1.35);
    const pick = (i: number) => colors[wrapIndex(i, colors.length)] ?? ink;
    const faint = lerpColor(bg, ink, 0.18),
      mid = lerpColor(bg, ink, 0.48);
    // One hundred drawing units span a motif. Keep its silhouette on tiny canvases.
    const scale = Math.max(
      0.57,
      Math.max(0.72 * getOversampleScale(options), (Math.min(width, height) * 0.34) / 100) / granularity,
    );
    const X = width / (2 * scale),
      Y = height / (2 * scale);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(scale, scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const fine = scale > 1;
    const stroke = (c: string, w: number) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = Math.max(w, 0.72 / scale);
      ctx.stroke();
    };
    const fill = (c: string) => {
      ctx.fillStyle = c;
      ctx.fill();
    };
    const rect = (x: number, y: number, w: number, h: number, c: string, r = 0) => {
      ctx.fillStyle = c;
      if (!r) {
        ctx.fillRect(x, y, w, h);
        return;
      }
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fill();
    };
    const dot = (x: number, y: number, r: number, c: string) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      fill(c);
    };
    const line = (c: string, w: number, ...p: number[]) => {
      ctx.beginPath();
      ctx.moveTo(p[0], p[1]);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
      stroke(c, w);
    };

    const skew = plan() * 0.4 - 0.2;
    for (let j = Math.ceil((-Y - 53) / 94); j * 94 < Y + 53; j++) {
      const phase = (j % 2) * 51 + 38 * at(j)();
      const y = j * 94;
      line(faint, 2, -X, y + 47, X, y + 47);
      for (let i = Math.ceil((-X - phase - 55) / 102); i * 102 + phase < X + 55; i++) {
        const r = at(i, j),
          x = i * 102 + phase;
        line(faint, 2, x + 50, y - 47, x + 50, y + 47);
        const metal = pick(i + j),
          light = pick(i - j + 1);
        ctx.save();
        ctx.translate(x, y + 5 * r() - 2.5);
        ctx.rotate(skew);
        dot(0, 0, 43, ink);
        dot(0, 0, 40, lerpColor(bg, metal, 0.42));
        dot(0, 0, 35, ink);
        for (let n = 0; n < 8; n++) {
          const t = (n * Math.PI) / 4;
          dot(37.5 * Math.cos(t), 37.5 * Math.sin(t), 1.6, ink);
        }
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, 34, 0, Math.PI * 2);
        ctx.clip();
        const turn = r() * Math.PI;
        ctx.save();
        ctx.rotate(turn);
        const star = contrastingColor(ink, [light, bg], 3);
        for (let k = 0; k < 12; k++) dot(r() * 64 - 32, r() * 64 - 32, 0.55 + r(), bg);
        // Orbit ellipses run under the ribs without restarting at their edges.
        for (let n = 1; n <= 3; n++) {
          ctx.beginPath();
          ctx.ellipse(0, 0, 14 * n, 8 * n, 0, 0, Math.PI * 2);
          stroke(star, 1.15);
          const t = r() * Math.PI * 2;
          dot(Math.cos(t) * 14 * n, Math.sin(t) * 8 * n, 2 + n, star);
        }
        dot(0, 0, 7, star);
        dot(-1, -1, 4.5, bg);
        if (fine) {
          ctx.beginPath();
          ctx.ellipse(0, 0, 12, 3, -0.4, 0, Math.PI * 2);
          stroke(bg, 1.6);
        }
        ctx.restore();
        ctx.rotate(r() * Math.PI * 2);
        ctx.translate((r() < 0.5 ? 1 : -1) * lidShift, 0);
        ctx.beginPath();
        ctx.arc(0, 0, 34, 0, Math.PI * 2);
        ctx.clip();
        const step = 54 / slotCount;
        const plate = lerpColor(bg, metal, 0.23);
        rect(-36, -35, 72, 8, plate);
        rect(-36, 27, 72, 8, plate);
        for (let k = 0; k <= slotCount; k++) {
          const h = -27 + k * step;
          rect(-36, h - step * 0.2, 72, step * 0.4, plate);
          if (fine) rect(-36, h - step * 0.2, 72, 1, mid);
        }
        ctx.beginPath();
        ctx.arc(0, 0, 32, 0, Math.PI * 2);
        stroke(plate, 6);
        stroke(metal, 2);
        ctx.restore();
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
