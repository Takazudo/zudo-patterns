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
  { type: 'slider', key: 'doorGap', label: 'Door Gap', min: 31, max: 68, step: 1, defaultValue: 52 },
  { type: 'slider', key: 'archRise', label: 'Arch Rise', min: 13, max: 34, step: 1, defaultValue: 24 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const liftDoorAqueduct: PatternGenerator = {
  name: 'lift-door-aqueduct',
  displayName: 'Lift Door Aqueduct',
  description:
    'Recessed lift doors part to reveal a ribbon of water carried over stone arches. Sliding metal leaves hide successive piers along the same aqueduct.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const doorGap = getParam(options, paramDefs, 'doorGap');
    const archRise = getParam(options, paramDefs, 'archRise');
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
      Math.max(0.72 * getOversampleScale(options), (Math.min(width, height) * 0.37) / 100) / granularity,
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

    // The masonry is laid out once in world coordinates behind a row of sliding doors.
    const phase = plan() * 82;
    for (let row = Math.ceil((-Y - 56) / 108); row * 108 < Y + 56; row++) {
      const y = row * 108,
        random = at(row);
      const span = 36 + random() * 21,
        start = random() * span;
      const stone = pick(row),
        water = pick(row + 1);
      const sill = 30,
        apex = sill - archRise - 5;
      ctx.save();
      ctx.translate(0, y);
      rect(-X, -37, X * 2, 74, lerpColor(bg, water, 0.21));
      rect(-X, apex - 13, X * 2, 50 - apex, stone);
      rect(-X, apex - 10, X * 2, 6, lerpColor(water, bg, 0.3));
      line(bg, 1.6, -X, apex - 7, X, apex - 7);
      line(ink, 3, -X, apex - 2, X, apex - 2);
      for (let n = Math.floor((-X - start) / span); n * span + start < X; n++) {
        const x = n * span + start + span / 2,
          w = span * 0.39;
        ctx.beginPath();
        ctx.moveTo(x - w, sill + 5);
        ctx.lineTo(x - w, sill);
        ctx.bezierCurveTo(x - w, apex, x + w, apex, x + w, sill);
        ctx.lineTo(x + w, sill + 5);
        fill(ink);
        stroke(ink, 2);
        ctx.beginPath();
        ctx.moveTo(x - w + 6, sill + 5);
        ctx.lineTo(x - w + 6, sill);
        ctx.bezierCurveTo(x - w + 6, apex + 4, x + w, apex + 4, x + w, sill);
        ctx.lineTo(x + w, sill + 5);
        fill(bg);
        if (fine) for (const d of [-1, 1]) line(ink, 1, x + d * 5, apex + 1, x + d * 3, apex + archRise * 0.27);
        if (at(row, n, 1)() < 0.55) {
          const boat = at(row, n)();
          poly(ink, x - 8, apex - 10, x + 9, apex - 10, x + 5, apex - 6, x - 5, apex - 6);
          poly(stone, x - 5, apex - 12, x + 2, apex - 20 - boat * 6, x + 2, apex - 12);
        }
      }
      const offset = phase + at(row, 2, 1)() * 47;
      for (let i = Math.ceil((-X - offset - 50) / 100); i * 100 + offset < X + 50; i++) {
        const r = at(i, row),
          panel = pick(row - i + 1),
          gap = doorGap * 0.5 + (r() - 0.5) * 8;
        ctx.save();
        ctx.translate(i * 100 + offset, 0);
        rect(-50, -54, 100, 19, ink);
        rect(-50, 35, 100, 19, ink);
        rect(-18, -49, 36, 10, bg, 4);
        for (let k = -2; k <= 2; k++) line(mid, 1.2, k * 8, -34, k * 8, -30);
        const up = r() < 0.5 ? 1 : -1;
        for (const sign of [-1, 1]) {
          ctx.save();
          ctx.scale(sign, 1);
          rect(gap, -35, 50 - gap, 70, ink);
          rect(gap + 3, -35, 44 - gap, 70, lerpColor(bg, panel, 0.38));
          poly(mid, gap + 3, -35, 44, -35, 44, -17, gap + 3, 4);
          rect(gap + 4, -35, 2, 70, bg);
          rect(38, -33, 2, 66, mid);
          rect(42, -39, 7, 78, mid);
          poly(bg, gap + 1, 35, 42, 35, 48, 43, gap + 6, 43);
          line(mid, 1, gap + 7, 39, 44, 39);
          poly(sign === up ? panel : mid, 3, -44 + 3 * sign, 9, -44 - 3 * sign, 15, -44 + 3 * sign);
          ctx.restore();
        }
        rect(-50, -14, 9, 23, ink, 2);
        dot(-45, -8, 2.6, bg);
        dot(-45, 1, 2.6, panel);
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
