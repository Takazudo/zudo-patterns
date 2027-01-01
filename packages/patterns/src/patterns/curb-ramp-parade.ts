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
  { type: 'slider', key: 'rampTilt', label: 'Ramp Tilt', min: 12, max: 30, step: 1, defaultValue: 20 },
  { type: 'slider', key: 'axleGap', label: 'Axle Gap', min: 24, max: 46, step: 1, defaultValue: 34 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const curbRampParade: PatternGenerator = {
  name: 'curb-ramp-parade',
  displayName: 'Curb Ramp Parade',
  description:
    'A procession of loaded handcarts rocks across triangular curb plates. Each pair of wheels samples both faces of a wedge, tipping its cargo at the crest.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const rampTilt = getParam(options, paramDefs, 'rampTilt');
    const axleGap = getParam(options, paramDefs, 'axleGap');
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
      Math.max(0.72 * getOversampleScale(options), (Math.min(width, height) * 0.48) / 100) / granularity,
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
    const poly = (c: string, ...p: number[]) => {
      ctx.beginPath();
      ctx.moveTo(p[0], p[1]);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
      ctx.closePath();
      fill(c);
    };

    // The two wheel contacts sample the same triangular curb independently.
    const pitch = 88,
      period = 100,
      shift = plan() * period;
    for (let j = Math.ceil((-Y - 48) / pitch); j * pitch < Y + 48; j++) {
      const from = shift + at(j)() * period;
      const direction = at(j, 1)() < 0.5 ? -1 : 1;
      for (let i = Math.ceil((-X - from - 74) / period); i * period + from < X + 74; i++) {
        const r = at(i, j),
          paint = pick(i + j),
          load = pick(2 * i - j);
        ctx.save();
        ctx.translate(i * period + from, j * pitch + 39);
        ctx.scale(direction, 1);
        const peak = 14 * r() - 7;
        const road = (x: number) =>
          x < peak ? (-rampTilt * (x + 50)) / (peak + 50) : (-rampTilt * (50 - x)) / (50 - peak);
        poly(paint, -50, 0, peak, -rampTilt, 50, 0);
        poly(lerpColor(paint, bg, 0.48), peak, 0, peak, -rampTilt, 50, 0);
        line(ink, 2, -50, 0, peak, -rampTilt, 50, 0, -50, 0);
        if (fine)
          for (let k = 1; k < 5; k++) {
            const x = peak + ((50 - peak) * k) / 5;
            line(bg, 1.5, x, road(x) + 1, x - 4, road(x - 4) * 0.44);
          }
        const pos = (r() - 0.5) * 27;
        const x1 = pos - axleGap / 2,
          x2 = pos + axleGap / 2;
        const y1 = road(x1) - 7,
          y2 = road(x2) - 7;
        const half = Math.hypot(x2 - x1, y2 - y1) * 0.5;
        ctx.translate(pos, (y1 + y2) / 2);
        ctx.rotate(Math.atan2(y2 - y1, x2 - x1));
        line(ink, 3.2, -23, -6, -35, -22, -43, -22);
        line(paint, 5, -37, -22, -44, -22);
        const type = Math.floor(r() * 3);
        if (type === 0) {
          for (let k = -1; k <= 1; k++) {
            rect(k * 13 - 6, -31, 12, 18, load, 2);
            rect(k * 13 - 3, -36, 6, 7, load, 1);
            rect(k * 13 - 4, -27, 8, 6, bg, 1);
          }
        } else if (type === 1) {
          for (let k = 0; k < 6; k++) {
            const x = k < 3 ? k * 13 - 13 : k < 5 ? k * 13 - 45.5 : 0,
              y = k < 3 ? -20 : k < 5 ? -29 : -38;
            dot(x, y, 7, ink);
            dot(x, y, 5.5, k % 2 ? load : bg);
          }
        } else {
          rect(-20, -34, 26, 22, load, 2);
          rect(-10, -34, 4, 21, bg);
          rect(8, -28, 13, 15, ink, 1);
          rect(11, -25, 7, 3, bg);
        }
        const deck = Math.max(23, half + 4);
        poly(ink, -deck - 3, -19, deck + 3, -19, deck, -1, -deck, -1);
        poly(paint, -deck, -16, deck, -16, deck - 2, -5, -deck + 2, -5);
        line(bg, 2, -deck + 4, -12, deck - 4, -12);
        for (const x of [-half, half]) {
          dot(x, 0, 7.5, ink);
          dot(x, 0, 4.4, bg);
          dot(x, 0, 2, paint);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
