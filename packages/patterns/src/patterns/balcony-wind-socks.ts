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
  { type: 'slider', key: 'gustCurve', label: 'Gust Curve', min: 6, max: 20, step: 1, defaultValue: 13 },
  { type: 'slider', key: 'tubeTaper', label: 'Tube Taper', min: 30, max: 76, step: 1, defaultValue: 56 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const balconyWindSocks: PatternGenerator = {
  name: 'balcony-wind-socks',
  displayName: 'Balcony Wind Socks',
  description:
    'Windsocks tethered to balcony clotheslines thread behind and over the rails. Each floor catches its own crosswind in a row of undulating fabric tubes.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gustCurve = getParam(options, paramDefs, 'gustCurve');
    const tubeTaper = getParam(options, paramDefs, 'tubeTaper');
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
      Math.max(0.72 * getOversampleScale(options), (Math.min(width, height) * 0.45) / 100) / granularity,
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

    // Each floor has its own wind and handrail. Near and far sections swap at a post.
    const phase = plan() * Math.PI * 2;
    const floor = 72;
    for (let j = Math.ceil((-Y - 38) / floor); j * floor < Y + 38; j++) {
      const breeze = at(j),
        drift = breeze() * 94,
        dir = breeze() < 0.5 ? -1 : 1;
      ctx.save();
      ctx.translate(0, j * floor);
      rect(-X, -34, X * 2, 64, lerpColor(bg, ink, 0.08));
      rect(-X, 27, X * 2, 6, ink);
      rect(-X, 32, X * 2, 3, mid);
      for (let i = Math.ceil((-X - drift - 52) / 102); i * 102 + drift < X + 52; i++) {
        const r = at(i, j),
          tint = pick(j - i),
          trim = pick(i + j + 1);
        const start = phase + j * 1.5 + r() * 0.6;
        ctx.save();
        ctx.translate(i * 102 + drift, 0);
        ctx.scale(dir, 1);
        rect(-36, -31, 62, 52, mid, 2);
        rect(-33, -28, 56, 46, bg);
        rect(-6, -28, 3, 46, mid);
        const height = (x: number) => gustCurve * Math.sin(start + x * 0.083) * 0.84 - 3;
        const radius = (x: number) => 13 * (1 - (tubeTaper * x) / 7200);
        const tie = height(0);
        line(ink, 1.5, -51, -25, -43, -23, 51, -25);
        line(ink, 1.4, -43, -23, -33, tie - 12, -43, -23, -33, tie + 12);
        rect(-46, -28, 6, 10, trim, 1);
        // Sample the fabric along its two curved hems, with rings perpendicular to the row.
        const rings = r() < 0.5 ? 6 : 8;
        if (fine) {
          const pot = pick(i + 1);
          rect(13, 16, 10, 11, pot, 1);
          line(pot, 1.8, 17, 16, 12, 7, 19, 12, 23, 5, 20, 16);
        }
        function fabric(first: number, last: number) {
          for (let k = first; k < last; k++) {
            const x0 = (72 * k) / rings,
              x1 = (72 * (k + 1)) / rings;
            ctx.beginPath();
            for (let n = 0; n <= 8; n++) {
              const x = x0 + ((x1 - x0) * n) / 8;
              ctx.lineTo(x - 33, height(x) - radius(x));
            }
            for (let n = 8; n >= 0; n--) {
              const x = x0 + ((x1 - x0) * n) / 8;
              ctx.lineTo(x - 33, height(x) + radius(x));
            }
            ctx.closePath();
            fill(k % 2 ? bg : tint);
            stroke(ink, 1.25);
            if (fine) {
              ctx.beginPath();
              for (let n = 0; n <= 8; n++) {
                const x = x0 + ((x1 - x0) * n) / 8;
                ctx.lineTo(x - 33, height(x) + radius(x) * 0.65);
              }
              stroke(k % 2 ? faint : lerpColor(bg, tint, 0.52), 1.6);
            }
          }
        }
        fabric(rings / 2, rings);
        for (let k = -45; k < 50; k += 15) rect(k, 4, 2.4, 23, ink);
        rect(-51, 3, 102, 4, ink);
        rect(-51, 4, 102, 1, trim);
        fabric(0, rings / 2);
        ctx.beginPath();
        ctx.ellipse(-33, tie, 5.5, 13, 0, 0, Math.PI * 2);
        fill(ink);
        stroke(bg, 1.5);
        if (fine) {
          ctx.beginPath();
          ctx.ellipse(-34, tie, 2.5, 9, 0, 0, Math.PI * 2);
          fill(mid);
        }
        const tip = height(72);
        for (const d of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(39, tip + d * radius(72));
          ctx.quadraticCurveTo(45, tip + d * 8, 49, tip + d * 3);
          stroke(trim, 1.8);
        }
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
