import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fringeFan', label: 'Fringe fan', min: 24, max: 64, step: 1, defaultValue: 45 },
  { type: 'slider', key: 'flightGap', label: 'Flight gap', min: 10, max: 36, step: 1, defaultValue: 22 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const selvedgeFlightSchool: PatternGenerator = {
  name: 'selvedge-flight-school',
  displayName: 'Selvedge Flight School',
  description:
    'Woven stripes end in loose fans of fringe. Feather by feather the strands join into a wing, until a bird clears the selvedge with a trail of loose yarn.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fringeFan = getParam(options, paramDefs, 'fringeFan');
    const flightGap = getParam(options, paramDefs, 'flightGap');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(0.29, (Math.min(width, height) * 0.0031) / granularity);
    const hx = width / (2 * unit),
      hy = height / (2 * unit);
    const scene = forkRand(rand),
      at = forkPlaces(rand);
    const strongest = fgColors.reduce((a, b) => (contrastRatio(bg, a) > contrastRatio(bg, b) ? a : b));
    const ink =
      contrastRatio(bg, strongest) >= 3 ? strongest : contrastRatio(bg, '#000000') > 4.5 ? '#000000' : '#ffffff';
    const dyes = fgColors.map((c) => (contrastRatio(c, bg) < 1.6 ? lerpColor(c, ink, 0.55) : c));
    const dye = (n: number) => dyes[wrapIndex(n, dyes.length)];
    const fine = unit >= 0.65;
    const stroke = (color: string, w: number) => {
      ctx.lineWidth = Math.max(w, 0.8 / unit);
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    const disc = (x: number, y: number, r: number, color: string) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
    };
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const phase = scene() * 85,
      stride = 165 + flightGap;
    const spread = fringeFan * 0.68;
    for (let j = Math.floor((-hy - phase - 65) / 92); j * 92 + phase < hy + 65; j++) {
      const y = j * 92 + phase,
        row = at(j),
        shift = row() * stride;
      if (y + 65 < -hy) continue;
      const side = row() > 0.42 ? 1 : -1,
        stage = Math.floor(row() * 3);
      ctx.save();
      ctx.translate(0, y);
      ctx.scale(side, 1);
      for (let i = Math.floor((-hx - shift - 130) / stride); i * stride + shift < hx + 80; i++) {
        const x = i * stride + shift;
        if (x + 134 < -hx) continue;
        const change = wrapIndex(i + stage, 3),
          bird = at(i, j);
        const weave = dye(j),
          wing = dye(i + j + 1),
          short = change === 0 ? 0 : change === 1 ? 1 : 2;
        ctx.save();
        ctx.translate(x, 0);
        ctx.fillStyle = weave;
        ctx.fillRect(-65, -14, 67, 28);
        for (const k of [-1, 1]) {
          ctx.fillStyle = ink;
          ctx.fillRect(-65, k * 20 - 2, 66, 4);
          ctx.fillStyle = bg;
          ctx.fillRect(-65, k * 10 - 1, 66, 2);
        }
        ctx.beginPath();
        ctx.moveTo(-5, -22);
        ctx.lineTo(-5, 22);
        stroke(ink, 7);
        if (fine) {
          ctx.beginPath();
          for (let k = -55; k < -5; k += 7) {
            ctx.moveTo(k, -8);
            ctx.lineTo(k + 3, 8);
          }
          stroke(bg, 1.7);
        }
        const lift = (bird() - 0.5) * 15;
        // Loom bands split into individual warp threads, then gather at the tail.
        for (let k = -3; k <= 3; k++) {
          const endY = change === 0 ? k * spread * 0.29 : lift + k * (5 - short);
          const len = change === 0 ? 48 - 3 * Math.abs(k) : 39;
          ctx.beginPath();
          ctx.moveTo(0, 6 * k);
          ctx.bezierCurveTo(18, 6 * k, 22, k * spread * 0.32, len, endY);
          stroke(k % 2 ? weave : ink, 3.1);
          if (change === 0) disc(len, endY, 2.6, wing);
        }
        const dx = change === 0 ? 74 : change === 1 ? 61 : 63 + flightGap;
        ctx.translate(dx, lift);
        ctx.rotate((bird() - 0.6) * 0.4);
        const length = change === 0 ? 0.62 : 1;
        ctx.scale(length, length);
        const arc = 14 + spread * 0.66;
        // Separated primary feathers broaden into a continuous leading edge.
        for (const dir of [-1, 1]) {
          ctx.save();
          ctx.scale(1, dir);
          for (let f = 0; f < 4; f++) {
            const tip = 10 - f * 10,
              high = arc - f * (spread * 0.11 + 1);
            ctx.beginPath();
            ctx.moveTo(-12, -1);
            ctx.quadraticCurveTo(tip - 9, high * 0.75, tip, high);
            ctx.quadraticCurveTo(tip + 2, high * 0.68, 12 - f * 3, 3);
            ctx.closePath();
            ctx.fillStyle = f === 0 ? ink : wing;
            ctx.fill();
            stroke(bg, 1.1);
          }
          ctx.restore();
        }
        ctx.beginPath();
        ctx.moveTo(-29, -11);
        ctx.lineTo(-8, -6);
        ctx.quadraticCurveTo(11, -13, 20, -5);
        ctx.lineTo(31, -1);
        ctx.lineTo(21, 1);
        ctx.quadraticCurveTo(10, 13, -9, 6);
        ctx.lineTo(-29, 11);
        ctx.lineTo(-22, 0);
        ctx.closePath();
        ctx.fillStyle = ink;
        ctx.fill();
        stroke(bg, 1.8);
        disc(15, -2, 2, bg);
        if (fine) {
          ctx.beginPath();
          ctx.moveTo(-13, 0);
          ctx.lineTo(4, 0);
          stroke(bg, 1.5);
        }
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
