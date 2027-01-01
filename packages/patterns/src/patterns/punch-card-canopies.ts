import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'slatTilt', label: 'Slat tilt', min: 10, max: 32, step: 1, defaultValue: 21 },
  { type: 'slider', key: 'holeSpan', label: 'Hole span', min: 5, max: 13, step: 1, defaultValue: 9 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const punchCardCanopies: PatternGenerator = {
  name: 'punch-card-canopies',
  displayName: 'Punch Card Canopies',
  description: 'Punched cards fold into ridges, wings and long sawtooth canopies. Beams trace each hole down to sprouting kernels, blades and pairs of leaves in communal trays or twin pots.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const slatTilt = getParam(options, paramDefs, 'slatTilt');
    const holeSpan = getParam(options, paramDefs, 'holeSpan');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(50, Math.min(width, height) * 0.35 / granularity);
    const halfW = width * 50 / unit, halfH = height * 50 / unit;
    const pigment = contrastingColor(bg, fgColors, 20);
    const ink = contrastRatio(bg, pigment) < 2.5 ? contrastingColor(bg, ['#000000', '#ffffff'], 20) : pigment;
    const paint = (i: number) => {
      const color = fgColors[wrapIndex(i, fgColors.length)];
      return contrastRatio(bg, color) < 1.45 ? lerpColor(color, ink, 0.52) : color;
    };
    const layout = forkRand(rand), place = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit / 100, unit / 100);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const phase = layout() * 104, sun = layout() * 12 - 6;
    const weight = Math.max(1.45, 70 / unit);
    ctx.strokeStyle = ink;
    const slab = (color: string, ...p: number[]) => {
      ctx.beginPath();
      for (let k = 0; k < p.length; k += 2) ctx.lineTo(p[k], p[k + 1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = weight;
      ctx.stroke();
    };
    const strut = (x: number, y: number, endX: number, endY: number) => {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(endX, endY);
      ctx.lineWidth = weight * 1.9;
      ctx.stroke();
    };
    const oval = (x: number, y: number, rx: number, ry: number, color: string, turn = 0) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, turn, 0, Math.PI * 2);
      ctx.fill();
    };

    // The same planting station can hold an unsplit kernel, a pair of
    // cotyledons, a fan of blades or two tiers of true leaves.
    const sprout = (x: number, kind: number, height: number, leaf: string) => {
      if (kind === 0) {
        oval(x, 22, 5, 3.6, ink, -0.55);
        oval(x - 1, 21, 3.4, 1.7, bg, -0.55);
        return;
      }
      const tip = 24 - height;
      ctx.lineWidth = weight;
      if (kind === 2) {
        for (const side of [-1, 1, 0]) {
          const y = tip - (side === 0 ? 8 : 0);
          ctx.beginPath();
          ctx.moveTo(x, 25);
          ctx.quadraticCurveTo(x + side * 3 - 5, y + 6, x + side * 10, y);
          ctx.quadraticCurveTo(x + side * 6 + 3, y + 5, x, 25);
          ctx.fillStyle = leaf;
          ctx.fill();
          ctx.stroke();
        }
        return;
      }
      ctx.beginPath();
      ctx.moveTo(x, 25);
      ctx.quadraticCurveTo(x - 2, tip + 7, x, tip);
      ctx.stroke();
      for (let tier = 0; tier < (kind === 3 ? 2 : 1); tier++) {
        for (const sign of [-1, 1]) {
          const y = tip + tier * 10;
          const reach = kind === 1 ? 10 : 8;
          ctx.beginPath();
          ctx.moveTo(x, y + 3);
          ctx.quadraticCurveTo(x + sign * reach, y + 4, x + sign * reach, y - 6);
          ctx.quadraticCurveTo(x + sign, y - 6, x, y + 3);
          ctx.fillStyle = tier ? lerpColor(leaf, bg, 0.4) : leaf;
          ctx.fill();
          ctx.stroke();
        }
      }
    };

    // Each adjacent pair of bays can share a sawtooth roof, or house
    // two different folds. Roof sections carry their own punch positions.
    type Fold = 'ridge' | 'wings' | 'lean' | 'saw';
    const nursery = (i: number, j: number, fold: Fold) => {
      const r = place(i, j, 1);
      const hue = Math.floor(r() * fgColors.length);
      const card = paint(hue);
      const shade = lerpColor(card, bg, 0.4);
      const eave = -8 - r() * 4;
      const lift = slatTilt * (0.65 + r() * 0.18);
      const slots: { x: number; y: number; patch: number }[] = [];
      const bed = (x: number, w: number, taper: number) => {
        slab(shade, x - w, 27, x + w, 27, x + w - taper, 44, x - w + taper, 44);
        slab(ink, x - w - 3, 20, x + w - 3, 20, x + w + 2, 30, x - w + 2, 30);
      };
      const panel = (x: number, y: number, end: number, to: number, color: string, count: number) => {
        const depth = 16 + slatTilt * 0.16;
        slab(color, x - 4, y - depth, end - 4, to - depth, end + 4, to, x + 4, y);
        // Feed perforations follow the high edge of each fold.
        ctx.fillStyle = bg;
        for (let h = 5; h < end - x - 4; h += 8) {
          ctx.fillRect(x + h - 3, y + (to - y) * h / (end - x) - depth + 2, 3.4, 2.2);
        }
        for (let k = 0; k < count; k++) {
          const t = (k + 0.5) / count;
          const a = x + (end - x) * t;
          slots.push({ x: a, y: y + (to - y) * t - depth * 0.4, patch: a + sun });
        }
      };
      if (fold === 'saw') {
        bed(0, 101, 7);
        for (const x of [-94, 0, 94]) {
          strut(x, 24, x, eave - 8);
          strut(x, 6, x + (x > 0 ? -15 : 15), eave - 6);
        }
        for (let x = -105; x < 105; x += 70) {
          panel(x, eave, x + 47, eave - lift, card, 2);
          panel(x + 47, eave - lift, x + 70, eave, shade, 1);
        }
      } else if (fold === 'wings') {
        strut(0, 39, 0, eave);
        for (const side of [-1, 1]) {
          strut(0, 13, side * 27, eave - lift / 2);
          strut(0, 37, side * 22, 37);
          bed(side * 26, 21, 7);
        }
        panel(-50, eave - lift, 0, eave, shade, 1);
        panel(0, eave, 50, eave - lift, card, 1);
      } else if (fold === 'lean') {
        strut(-39, 23, -39, eave - lift);
        strut(-39, 12, 9, eave - lift * 0.36);
        bed(0, 43, 13);
        panel(-48, eave - lift, 48, eave, card, 3);
      } else {
        strut(-43, 23, -33, eave - 5);
        strut(43, 23, 33, eave - 5);
        bed(0, 47, 4);
        panel(-49, eave, 0, eave - lift, card, 2);
        panel(0, eave - lift, 49, eave, shade, 2);
      }

      // Each pool on the soil is the projection of a hole. Paint all the
      // light first so it cannot wash out a neighbouring plant.
      const d = holeSpan / 2;
      for (const { x, y, patch } of slots) {
        oval(x, y, d, 3.5, bg);
        ctx.fillStyle = lerpColor(card, bg, 0.5);
        ctx.globalAlpha = 0.54;
        ctx.beginPath();
        ctx.moveTo(x - d, y);
        ctx.lineTo(x + d, y);
        ctx.lineTo(patch + d, 26);
        ctx.lineTo(patch - d, 26);
        ctx.fill();
        ctx.globalAlpha = 1;
        oval(patch, 26, d + 1, 2.8, bg);
      }
      const first = Math.floor(r() * 3);
      const bare = slots.length > 2 ? Math.floor(r() * slots.length) : -1;
      for (const [k, { patch }] of slots.entries()) {
        const kind = k === bare ? 0 : 1 + (k + first) % 3;
        sprout(patch, kind, (kind === 3 ? 21 : 12) + r() * 6, paint(hue + k + 1));
      }
    };

    const folds: Fold[] = ['ridge', 'wings', 'lean'];
    const offset = Math.floor(layout() * 4);
    for (let j = Math.ceil((-halfH - phase - 47) / 108); j * 108 + phase < halfH + 62; j++) {
      const slide = place(j)() * 232;
      for (let p = Math.ceil((-halfW - slide - 114) / 232); p * 232 + slide < halfW + 114; p++) {
        const x = p * 232 + slide;
        const pick = place(p, j, 2);
        const joined = wrapIndex(p + j + offset, 4) === 0;
        const first = Math.floor(pick() * folds.length);
        const second = (first + 1 + Math.floor(pick() * 2)) % folds.length;
        for (let b = 0; b < (joined ? 1 : 2); b++) {
          const center = joined ? x : x + (b ? 58 : -58);
          const mirrored = pick() < 0.5;
          if (!joined && Math.abs(center) > halfW + 56) continue;
          ctx.save();
          ctx.translate(center, j * 108 + phase);
          if (mirrored) ctx.scale(-1, 1);
          nursery(p * 2 + b, j, joined ? 'saw' : folds[b ? second : first]);
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
