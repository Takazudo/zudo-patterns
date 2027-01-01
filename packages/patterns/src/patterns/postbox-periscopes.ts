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
  { type: 'slider', key: 'tubeHeight', label: 'Tube Height', min: 22, max: 42, step: 1, defaultValue: 31 },
  { type: 'slider', key: 'windowTilt', label: 'Window Tilt', min: -32, max: 32, step: 1, defaultValue: 12 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const postboxPeriscopes: PatternGenerator = {
  name: 'postbox-periscopes',
  displayName: 'Postbox Periscopes',
  description:
    'Pillar boxes scan the rooftops through elbowed periscopes. A tilted mirror catches a different destination above each letter slot while envelopes tumble past the pedestals.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tubeHeight = getParam(options, paramDefs, 'tubeHeight');
    const windowTilt = getParam(options, paramDefs, 'windowTilt');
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
      Math.max(0.72 * getOversampleScale(options), (Math.min(width, height) * 0.35) / 100) / granularity,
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

    const drift = plan() * 22;
    for (let row = Math.floor(-Y / 110) - 1; row * 110 < Y + 70; row++) {
      const shift = drift + at(row)() * 60;
      for (let col = Math.ceil((-X - shift - 54) / 95); col * 95 + shift < X + 54; col++) {
        const r = at(col, row),
          x = col * 95 + shift,
          y = row * 110 + 7 * r();
        if (y - 73 > Y || y + 45 < -Y) continue;
        const paint = pick(col + row),
          sky = pick(col - row + 2);
        const top = -15 - tubeHeight + r() * 9;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((r() - 0.5) * 0.17);
        ctx.scale(r() < 0.5 ? 1 : -1, 1);
        // Telescoping stem and the elbow behind the moving glass.
        line(ink, 15, -7, -10, -7, top, 13, top);
        line(bg, 8, -7, -10, -7, top, 13, top);
        line(mid, 3, -9, -10, -9, top, 11, top);
        rect(-16, top + 9, 18, 5, ink, 1);
        ctx.save();
        ctx.translate(22, top);
        ctx.rotate((windowTilt * Math.PI) / 180);
        rect(-19, -13, 38, 26, ink, 6);
        rect(-16, -10, 32, 20, bg, 4);
        ctx.clip();
        dot(9, -5, 4.5, sky);
        poly(mid, -18, 6, -6, -5, 13, 9, -18, 13);
        const roof = r() < 0.6;
        if (roof) {
          rect(-6, 0, 13, 10, sky);
          poly(ink, -9, 0, 0, -8, 10, 0);
          rect(-2, 4, 4, 6, bg);
        } else {
          rect(-1, 1, 2, 9, ink);
          dot(0, 0, 7, sky);
        }
        line(bg, 2, -14, 4, -7, -9);
        ctx.restore();
        // Rounded cap, brass flap and a letter sticking halfway out.
        rect(-10, 27, 20, 15, ink);
        rect(-24, 39, 48, 6, ink, 3);
        rect(-24, -14, 48, 49, ink, 7);
        rect(-21, -13, 42, 45, paint, 5);
        rect(-27, -20, 54, 12, ink, 6);
        rect(-24, -18, 48, 6, paint, 3);
        line(bg, 2, -20, -9, 20, -9);
        rect(-17, -4, 34, 9, ink, 3);
        line(bg, 2, -14, 0, 14, 0);
        ctx.save();
        ctx.translate(-1, 2);
        ctx.rotate((r() - 0.5) * 0.45);
        rect(-13, 0, 26, 17, bg, 1);
        line(ink, 1.7, -13, 1, 0, 11, 13, 1);
        ctx.restore();
        dot(0, 26, 2.3, bg);
        if (r() < 0.35) {
          line(ink, 3, 21, 20, 28, 13, 28, 0);
          rect(25, -6, 6, 10, paint, 2);
        }
        if (fine) line(bg, 1.5, -17, 8, -17, 26);
        // Letters in flight in the negative space between pillars.
        ctx.translate(36, 14 - r() * 18);
        ctx.rotate(r() - 0.5);
        rect(-9, -6, 18, 12, ink, 2);
        rect(-7, -4, 14, 8, bg);
        line(ink, 1.5, -7, -4, 0, 1, 7, -4);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
