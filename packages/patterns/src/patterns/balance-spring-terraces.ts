import {
  contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten,
  randomizeDefaults, type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'deflection', label: 'Deflection', min: 9, max: 32, step: 1, defaultValue: 22 },
  { type: 'slider', key: 'leafCount', label: 'Leaf Count', min: 3, max: 7, step: 1, defaultValue: 5 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const balanceSpringTerraces: PatternGenerator = {
  name: 'balance-spring-terraces',
  displayName: 'Balance Spring Terraces',
  description: 'Stepped piers carry laminated springs of successively shorter leaves. Each stack flexes under a travelling roller, with a clamp around the deepest part of the bow.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const deflection = getParam(options, paramDefs, 'deflection');
    const leafCount = getParam(options, paramDefs, 'leafCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.61, Math.min(width, height) / 322 / granularity);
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

    const rows = Math.ceil(halfH / 104) + 2;
    const cols = Math.ceil(halfW / 178) + 2;
    const shift = layout() * 90;
    const direction = layout() > 0.5 ? 1 : -1;
    for (let row = -rows; row <= rows; row++) {
      const y = row * 104 - 19;
      if (y > halfH + 38 || y < -halfH - 82) continue;
      const phase = (place(row)() - 0.5) * 160 - shift;
      const pier = (col: number) => y + direction * (wrapIndex(col + row, 3) - 1) * 9;
      for (let col = -cols; col <= cols; col++) {
        const x = col * 178 + phase;
        if (x + 183 < -halfW || x - 6 > halfW) continue;
        const r = place(col, row);
        const count = Math.round(leafCount);
        const p = 0.32 + 0.36 * r();
        const drop = deflection * (0.72 + 0.38 * r());
        const top = pier(col);
        const rise = pier(col + 1) - top;
        const roller = paint(row + col);
        const weight = 9 + r() * 6;
        const pitch = 31 / count;
        const heightAt = (t: number) => top + t * rise + 4 * t * (1 - t) * drop;
        const center = x + p * 178;
        const sag = heightAt(p);
        box(lerpColor(bg, edge, 0.4), x - 4, top - 6, 8, 59, 3);
        box(edge, x - 9, top + 50, 18, 5, 2);
        // A sub-interval of a quadratic has the same tangent as the full leaf.
        for (let k = count - 1; k >= 0; k--) {
          const left = p * 0.76 * k / (count - 1);
          const right = 1 - (1 - p) * 0.76 * k / (count - 1);
          const y0 = heightAt(left) + k * pitch;
          const y1 = heightAt(right) + k * pitch;
          const slope = rise + 4 * (1 - 2 * left) * drop;
          const color = k % 3 === 0 ? edge : paint(k + row);
          ctx.beginPath();
          ctx.moveTo(x + left * 178, y0);
          ctx.quadraticCurveTo(x + (left + right) * 89, y0 + slope * (right - left) / 2,
            x + right * 178, y1);
          stroke(color, pitch * 0.72);
        }
        disc(edge, x, top, 8);
        disc(bg, x, top, 4);
        const brace = 31 - pitch;
        for (const side of [-1, 1]) {
          const clipY = heightAt(p + side * 0.061);
          line(bg, 6, center + side * 11, clipY - 4, center + side * 11, clipY + brace + 4);
          line(roller, 3.5, center + side * 11, clipY - 4, center + side * 11, clipY + brace + 4);
        }
        line(edge, 4, center - 14, sag + brace + 4, center + 14, sag + brace + 4);
        const hub = sag - weight - pitch / 2;
        disc(roller, center, hub, weight);
        disc(bg, center, hub, weight * 0.55);
        disc(edge, center, hub, weight * 0.27);
        if (unit > 0.9) {
          const sign = r() > 0.5 ? -1 : 1;
          for (let k = 0; k < 2; k++) {
            line(roller, 2, center + sign * 19, hub - k * 5, center + sign * (38 - k * 8), hub - k * 5);
          }
        }
      }
    }
    ctx.restore();
  },
};
