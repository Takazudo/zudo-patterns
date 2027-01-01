import {
  contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten,
  randomizeDefaults, type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tankRise', label: 'Tank Rise', min: 24, max: 43, step: 1, defaultValue: 36 },
  { type: 'slider', key: 'bendRadius', label: 'Bend Radius', min: 2, max: 15, step: 1, defaultValue: 9 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const thermosiphonAttics: PatternGenerator = {
  name: 'thermosiphon-attics',
  displayName: 'Thermosiphon Attics',
  description: 'Stepped lofts, glazed roof monitors and sloping sheds expose hot and cold risers. Chevrons chase each other round the closed loop between a finned heater and a little header tank.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tankRise = getParam(options, paramDefs, 'tankRise');
    const bendRadius = getParam(options, paramDefs, 'bendRadius');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.57, Math.min(width, height) / 320 / granularity);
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

    const shift = (layout() - 0.5) * 80;
    const skyline = Math.floor((layout() + layout()) * 1.5);
    const pitch = [126, 160, 136][skyline];
    const rise = [113, 104, 108][skyline];
    const rows = Math.ceil((halfH + 95) / rise);
    const cols = Math.ceil(halfW / pitch) + 2;
    for (let j = -rows; j <= rows; j++) {
      const offset = shift + (skyline === 0 ? 0 : (place(j)() - 0.5) * pitch);
      for (let i = -cols; i <= cols; i++) {
        const x = i * pitch + offset;
        // Stack the terraced bays directly above one another. The long sheds
        // alternate wide boiler rooms and narrow expansion-tank bays.
        const step = skyline === 0 ? (wrapIndex(i, 3) - 1) * 29 : 0;
        const y = j * rise + step;
        if (Math.abs(x) > halfW + 100 || Math.abs(y) > halfH + 61) continue;
        const r = place(i, j);
        const wide = skyline === 1 && wrapIndex(i + j, 2) === 0;
        const shape = r() < 0.68 ? skyline : wrapIndex(skyline + (r() < 0.5 ? 1 : 2), 3);
        const hot = paint(i + 2 * j);
        const cold = paint(i + 2 * j + 1);
        const peak = -46 - r() * 6;
        const top = 21 - tankRise + (r() - 0.5) * 5;
        const span = wide ? 62 : 36 + r() * 5;
        const mid = (top + 26) / 2;
        const wall = wide ? 90 : skyline === 1 ? 64 : pitch / 2 - 5;
        const tank = shape === 1 ? -span * 0.45 : shape === 2 ? span * 0.36 : 0;
        const heater = shape === 1 ? span * 0.32 : shape === 2 ? -span * 0.33 : 0;
        ctx.save();
        ctx.translate(x, y);
        if (r() < 0.5) ctx.scale(-1, 1);
        const roof = shape === 0 ? [-wall, -10, -27, peak + 10, 0, peak, 27, peak + 10, wall, -10]
          : shape === 1 ? [-wall, peak, wall, -16]
          : [-wall, -13, -23, -31, -23, peak, 27, peak, 27, -31, wall, -13];
        poly(lerpColor(bg, cold, 0.15), -wall, 40, ...roof, wall, 40);
        line(edge, 4, -wall, 40, ...roof, wall, 40);
        line(hot, 6, ...roof);
        line(edge, 5, -wall - 3, 41, wall + 3, 41);
        if (shape === 1) {
          poly(cold, -wall + 4, peak + 6, -wall + 4, -21, -wall + 14, -21, -wall + 14, peak + 10);
        } else if (shape === 2) {
          for (const vent of [-16, -6, 4, 14]) box(cold, vent, peak + 6, 6, 8, 1);
        } else {
          box(edge, -8, peak - 4, 16, 6, 2);
        }

        // The return line on a shed drops one level below the high tank.
        const drop = shape === 1 ? 10 : 0;
        const inset = shape === 0 ? span * 0.5 : 0;
        const neck = span - inset;
        const bend = Math.min(bendRadius, (26 - top - drop) / (inset ? 3 : 2));
        ctx.beginPath();
        ctx.moveTo(-neck + bend, top);
        ctx.lineTo(0, top);
        if (drop) ctx.bezierCurveTo(8, top, 6, top + drop, 15, top + drop);
        ctx.arcTo(neck, top + drop, span, 26, bend);
        ctx.arcTo(span, 26, -span, 26, bend);
        ctx.arcTo(-span, 26, -neck, top, bend);
        ctx.arcTo(-neck, top, 0, top, bend);
        ctx.closePath();
        stroke(edge, 8);
        stroke(bg, 4);
        for (const side of [-1, 1]) {
          const px = side * (span - inset / 2);
          ctx.save();
          ctx.translate(px, mid + (side > 0 ? drop / 2 : 0));
          ctx.rotate(-side * Math.atan2(inset, 26 - top));
          line(side < 0 ? hot : cold, 2, 0, -4, 0, 4);
          poly(edge, -8, -side * 6, 0, side * 5, 8, -side * 6,
            8, 0, 0, side * 11, -8, 0);
          ctx.restore();
        }
        ctx.translate(tank, 0);
        box(edge, -17, top - 9, 34, 18, 8);
        box(bg, -14, top - 6, 28, 12, 6);
        box(cold, -12, top - 2 + r() * 3, 24, 5, 2);
        line(edge, 3, -4, top - 10, -4, top - 13, 3, top - 13);
        ctx.translate(heater - tank, 0);
        const fins = wide ? 4 : heater !== 0 || r() > 0.5 ? 2 : 3;
        for (let f = -fins; f <= fins; f++) {
          box(bg, f * 6 - 3.5, 15, 7, 22, 3);
          box(hot, f * 6 - 2.5, 16, 5, 20, 2);
        }
        // Heat rising off the lower bank.
        if (unit > 0.8 && top + drop < -3) for (const f of [-7, 0, 7]) {
          ctx.beginPath();
          ctx.moveTo(f, 12);
          ctx.bezierCurveTo(f + 5, 9, f - 4, 7, f, 4);
          stroke(hot, 1.7);
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
