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
  { type: 'slider', key: 'axleSpan', label: 'Axle Span', min: 39, max: 54, step: 1, defaultValue: 47 },
  { type: 'slider', key: 'curlDepth', label: 'Curl Depth', min: 6, max: 17, step: 1, defaultValue: 12 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const bicycleSpokeAnamorphs: PatternGenerator = {
  name: 'bicycle-spoke-anamorphs',
  displayName: 'Bicycle Spoke Anamorphs',
  description:
    'A continuous hound stretches between two spoked bicycle wheels. Its nose leads the front hub and its tail curls around the luggage rack as the axles draw apart.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const axleSpan = getParam(options, paramDefs, 'axleSpan');
    const curlDepth = getParam(options, paramDefs, 'curlDepth');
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
      Math.max(0.72 * getOversampleScale(options), (Math.min(width, height) * 0.53) / 100) / granularity,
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

    // Paired hubs are the anchors of a single elastic contour.
    const gap = 106,
      pitch = 53,
      phase = plan() * gap;
    for (let row = Math.ceil((-Y - 32) / pitch); row * pitch < Y + 35; row++) {
      const lead = phase + at(row)() * gap;
      for (let i = Math.ceil((-X - lead - 55) / gap); i * gap + lead < X + 55; i++) {
        const r = at(i, row),
          a = axleSpan / 2,
          frame = pick(i - row);
        ctx.save();
        ctx.translate(i * gap + lead, row * pitch + 6);
        ctx.scale(r() < 0.5 ? -1 : 1, 1);
        const level = r() * 6;
        ctx.rotate((r() - 0.5) * 0.12);
        line(mid, 1.5, -a - 17, 19, a + 16, 19);
        for (const x of [-a, a]) {
          dot(x, 0, 18.5, ink);
          dot(x, 0, 16, lerpColor(bg, frame, 0.12));
          const count = fine ? 12 : 6;
          for (let k = 0; k < count; k++) {
            const t = ((k + r() * 0.07) * Math.PI * 2) / count;
            line(mid, 1, x, 0, x + 16 * Math.cos(t), 16 * Math.sin(t));
          }
          dot(x, 0, 3, frame);
        }
        const rim = lerpColor(frame, bg, 0.22);
        line(rim, 2.4, -a, 0, -7, -19, 1, 0, -a, 0, -7, -19, a - 6, -19, 1, 0);
        line(rim, 2.7, a, 0, a - 8, -25, a - 2, -25, a - 1, -21);
        line(ink, 3, -12, -20, -4, -20);
        line(ink, 2, -a - 16, -19, -a + 5, -19);
        if (fine) {
          dot(0, 0, 4, rim);
          line(mid, 1, 0, 0, 3, 5, 6, 5);
        }
        // The nose, folded ear, long back, rack loop and paws share one outline.
        ctx.beginPath();
        ctx.moveTo(a + 18, -6);
        ctx.quadraticCurveTo(a + 10, -5, a + 9, -11);
        ctx.bezierCurveTo(a + 4, -18, a - 9, -13, a - 8, -4);
        ctx.bezierCurveTo(a - 8, 4, a + 3, 1, a - 1, -10);
        ctx.quadraticCurveTo(a - 5, -14, a - 11, -5);
        ctx.bezierCurveTo(a - 15, -2, -a + 8, -8 + level, -a, -6);
        const c = curlDepth;
        ctx.bezierCurveTo(-a - c, -8, -a - c - 3, -19 - c * 0.6, -a - 5, -19 - c * 0.45);
        ctx.bezierCurveTo(-a + 6, -20 - c * 0.5, -a + 2, -12, -a - 5, -16);
        ctx.quadraticCurveTo(-a - 9, -18, -a - 5, -20);
        ctx.bezierCurveTo(-a - 12, -18, -a - 3, -11, -a, -6);
        const paw = r() * 9 - 2;
        ctx.lineTo(-a - 4, 9);
        ctx.quadraticCurveTo(-a - 7, 15, -a + 2, 13);
        ctx.lineTo(-a + 7, 5);
        ctx.quadraticCurveTo(0, 9 - level, a - 9, 5);
        ctx.lineTo(a - 4 + paw, 13);
        ctx.quadraticCurveTo(a + 8, 16, a + 2, 5);
        ctx.quadraticCurveTo(a, 2, a + 9, 1);
        ctx.quadraticCurveTo(a + 18, 2, a + 18, -6);
        fill(bg);
        stroke(bg, 5);
        stroke(ink, 2.3);
        if (r() < 0.65) {
          dot(-a + 10, -2, 3.1, frame);
          dot(-a + 15, -1, 1.6, frame);
        }
        dot(a + 17, -6, 2.7, ink);
        dot(a + 6, -9, 1.5, ink);
        line(frame, 2.6, a - 11, -4, a - 8, 4);
        if (r() < 0.5) line(frame, 2, a + 11, 2, a + 12, 5, a + 14, 3);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
