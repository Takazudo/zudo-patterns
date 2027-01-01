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
  { type: 'slider', key: 'echoDepth', label: 'Echo Depth', min: 2, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'tailBend', label: 'Tail Bend', min: -23, max: 23, step: 1, defaultValue: 9 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const platformEchoBooths: PatternGenerator = {
  name: 'platform-echo-booths',
  displayName: 'Platform Echo Booths',
  description:
    'Empty speech bubbles swell out of platform shelters. Nested contours narrow to a curved tail that continues along the edge of an empty slatted bench.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const echoDepth = getParam(options, paramDefs, 'echoDepth');
    const tailBend = getParam(options, paramDefs, 'tailBend');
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
      Math.max(0.72 * getOversampleScale(options), (Math.min(width, height) * 0.4) / 100) / granularity,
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
    const line = (c: string, w: number, ...p: number[]) => {
      ctx.beginPath();
      ctx.moveTo(p[0], p[1]);
      for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
      stroke(c, w);
    };

    // Shelters face the tracks. The lower contour of each voice turns into a seat.
    const stagger = plan() * 100;
    for (let row = Math.ceil((-Y - 48) / 94); row * 94 < Y + 48; row++) {
      ctx.save();
      ctx.translate(0, row * 94);
      rect(-X, 29, X * 2, 16, mid);
      rect(-X, 35, X * 2, 9, ink);
      const offset = stagger + at(row)() * 99;
      for (let i = Math.ceil((-X - offset - 52) / 100); i * 100 + offset < X + 52; i++) {
        const r = at(i, row),
          a = pick(i + row),
          b = pick(i - row + 1);
        ctx.save();
        ctx.translate(i * 100 + offset, 0);
        ctx.scale(r() < 0.5 ? -1 : 1, 1);
        for (let k = -45; k < 50; k += 10) rect(k, 31, 6, 2, bg);
        line(bg, 1.5, -50, 40, 50, 40);
        rect(-41, -31, 66, 60, faint);
        rect(-41, -33, 5, 63, ink);
        rect(22, -33, 5, 63, ink);
        rect(-46, -37, 78, 8, a, 3);
        rect(-44, -31, 75, 3, ink);
        for (const k of [-24, 10]) rect(k, 18, 4, 12, ink);
        rect(-30, 11, 49, 5, a, 2);
        rect(-31, 18, 52, 4, ink, 2);
        if (fine) rect(-31, 17, 52, 1, b);
        const center = 4 + r() * 8,
          wide = r() * 7 + 30;
        const bend = tailBend + 6 * r() - 3;
        // A single open path follows the tail onto the bench. The nested echoes are empty.
        for (let k = 0; k < echoDepth; k++) {
          const h = 20 - k * 3.15,
            w = wide - k * 4.3;
          const y = -15;
          ctx.beginPath();
          ctx.moveTo(-27, 20);
          ctx.lineTo(-9 + k * 2, 20);
          ctx.quadraticCurveTo(bend - k * 2, 14, center - 10, y + h - 1);
          ctx.bezierCurveTo(center - w - 10, y + h - 2, center - w - 8, y - h, center, y - h);
          ctx.bezierCurveTo(center + w + 12, y - h, center + w + 12, y + h, center + 5, y + h);
          ctx.quadraticCurveTo(bend + 9, 18, -9 + k * 2, 20);
          fill(bg);
          stroke(k === 0 ? ink : k % 2 ? a : b, k ? 1.65 : 3.1);
        }
        if (r() < 0.55) {
          rect(26, 16, 13, 13, a, 2);
          line(ink, 1.4, 30, 16, 30, 13, 35, 13, 35, 16);
          rect(31, 16, 2, 13, bg);
        } else {
          rect(30, 18, 9, 11, b, 2);
          rect(29, 16, 11, 3, ink, 1);
          line(bg, 1.5, 32, 22, 37, 22);
        }
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
