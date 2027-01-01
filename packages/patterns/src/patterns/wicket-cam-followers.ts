import {
  contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten,
  randomizeDefaults, type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'eccentricity', label: 'Eccentricity', min: 4, max: 16, step: 1, defaultValue: 11 },
  { type: 'slider', key: 'armLength', label: 'Arm Length', min: 20, max: 42, step: 1, defaultValue: 30 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const wicketCamFollowers: PatternGenerator = {
  name: 'wicket-cam-followers',
  displayName: 'Wicket Cam Followers',
  description: 'An off-centre cam drives a roller in a horizontal slide. Its connecting arm pushes a little braced picket gate out from between the posts.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const eccentricity = getParam(options, paramDefs, 'eccentricity');
    const armLength = getParam(options, paramDefs, 'armLength');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.64, Math.min(width, height) / 300 / granularity);
    const halfW = width / (2 * unit);
    const halfH = height / (2 * unit);
    const place = forkPlaces(rand);
    const layout = forkRand(rand);
    const dark = darken(bg, 0);
    const fallBack = contrastRatio(bg, dark) >= 4.5 ? dark : lighten(bg, 1);
    const ink = fgColors.reduce((best, c) => contrastRatio(bg, c) > contrastRatio(bg, best) ? c : best, bg);
    const edge = contrastRatio(bg, ink) >= 3 ? ink : fallBack;
    const paints = fgColors.map(c => contrastRatio(bg, c) < 1.65 ? lerpColor(c, edge, 0.54) : c);
    const paint = (index: number) => paints[wrapIndex(index, paints.length)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const line = (color: string, weight: number, ...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
      stroke(color, weight);
    };
    const poly = (color: string, ...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    const box = (color: string, x: number, y: number, w: number, h: number, r = 0) => {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fillStyle = color;
      ctx.fill();
    };
    const disc = (color: string, x: number, y: number, rx: number, ry = rx) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };
    const stroke = (color: string, weight: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.9 / unit, weight);
      ctx.stroke();
    };

    const cols = Math.ceil(halfW / 168) + 1;
    const phase = layout() * Math.PI * 2;
    const shift = layout() * 84;
    const rows = Math.ceil(halfH / 82) + 1;
    for (let row = -rows; row <= rows; row++) {
      const y = row * 82;
      if (Math.abs(y) > halfH + 42) continue;
      const origin = place(row)() * 68 - shift;
      line(lerpColor(bg, edge, 0.38), 3, -halfW, y + 35, halfW, y + 35);
      for (let col = -cols; col <= cols; col++) {
        const x = origin + col * 168;
        if (Math.abs(x) > halfW + 88) continue;
        const r = place(col, row);
        const a = phase + col * 1.6 + row + r() * 2;
        const cam = paint(row + col);
        const wood = paint(row + col + 1);
        const cx = -43 + eccentricity * Math.cos(a);
        const cy = eccentricity * Math.sin(a);
        // Tangency at distance 28 between the 22-unit cam and 6-unit roller.
        const roller = cx + Math.sqrt(28 * 28 - cy * cy);
        const hinge = roller + armLength;
        const span = Math.min(49, 77 - hinge);
        ctx.save();
        ctx.translate(x, y);
        if (place(row, 8)() < 0.5) ctx.scale(-1, 1);
        disc(lerpColor(bg, cam, 0.22), -43, 0, 22 + eccentricity);
        disc(cam, cx, cy, 22);
        ctx.beginPath();
        ctx.arc(cx, cy, 17, a - 1.15, a + 1.15);
        stroke(bg, 2.5);
        disc(bg, cx + 8 * Math.cos(a + 0.67), cy + 8 * Math.sin(a + 0.67), 4);
        disc(edge, -43, 0, 7);
        disc(bg, -43, 0, 3);
        // Sliding gate with a diagonal brace and finials cut two ways.
        const n = r() < 0.5 ? 4 : 5;
        const arch = r() < 0.5 ? 1 : -1;
        const pitch = span / n;
        line(edge, 5, hinge, 20, hinge + span, 20);
        line(edge, 5, hinge, -12, hinge + span, -12);
        line(wood, 4, hinge, 20, hinge + span, -12);
        for (let p = 0; p < n; p++) {
          const left = hinge + p * pitch;
          const right = left + pitch * 0.75;
          const tip = -23 - arch * Math.sin(Math.PI * (p + 0.5) / n) * 8;
          poly(wood, left, 26, left, tip + 6, (left + right) / 2, tip, right, tip + 6, right, 26);
          if (unit > 0.9) disc(bg, (left + right) / 2, -12, 1.3);
        }
        box(edge, hinge + span, -26, 7, 60, 2);
        disc(wood, hinge + span + 3.5, -28, 5);
        line(bg, 9, roller, 0, hinge, 0);
        line(edge, 5, roller, 0, hinge, 0);
        box(cam, roller + armLength / 2 - 3, -9, 6, 18, 2);
        for (const pin of [roller, hinge]) {
          disc(edge, pin, 0, 6);
          disc(bg, pin, 0, 3);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
