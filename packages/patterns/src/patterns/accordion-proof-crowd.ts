import {
  contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults,
  type ParamDef, type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'foldPitch', label: 'Fold pitch', min: 62, max: 113, step: 1, defaultValue: 88 },
  { type: 'slider', key: 'crowdGap', label: 'Crowd gap', min: 15, max: 33, step: 1, defaultValue: 24 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const accordionProofCrowd: PatternGenerator = {
  name: 'accordion-proof-crowd',
  displayName: 'Accordion Proof Crowd',
  description: 'A queue is printed on just one face of a zigzag proof strip. Each mountain fold squeezes the walkers, coats and satchels into perspective beside a blank return panel.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const foldPitch = getParam(options, paramDefs, 'foldPitch');
    const crowdGap = getParam(options, paramDefs, 'crowdGap');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.max(64, Math.min(width, height) * 0.4 / granularity);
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

    const phase = layout() * 92;
    const pen = Math.max(1.3, 67 / unit);
    const oval = (x: number, y: number, w: number, h: number, fill: string) => {
      ctx.beginPath();
      ctx.ellipse(x, y, w, h, 0, 0, 2 * Math.PI);
      ctx.fillStyle = fill;
      ctx.fill();
    };
    const stripe = (x: number, y: number, x2: number, y2: number, w: number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    for (let j = Math.floor((-halfH - phase - 60) / 100); j * 100 + phase < halfH + 50; j++) {
      const shift = place(j)() * foldPitch;
      const facing = place(j, 13)() < 0.5 ? 1 : -1;
      for (let i = Math.floor((-halfW - shift) / foldPitch); i * foldPitch + shift < halfW; i++) {
        const r = place(i, j, 1);
        const front = foldPitch * (0.54 + r() * 0.23);
        const rise = 13 + r() * 10;
        const accent = paint(j);
        const stock = lerpColor(bg, accent, 0.13);
        ctx.save();
        ctx.translate(i * foldPitch + shift, j * 100 + phase);
        ctx.beginPath();
        ctx.moveTo(0, -31);
        ctx.lineTo(front, -31 - rise);
        ctx.lineTo(foldPitch, -31);
        ctx.lineTo(foldPitch, 42);
        ctx.lineTo(front, 42 - rise);
        ctx.lineTo(0, 42);
        ctx.closePath();
        ctx.fillStyle = lerpColor(accent, ink, 0.36);
        ctx.fill();
        ctx.lineWidth = pen;
        ctx.strokeStyle = ink;
        ctx.stroke();
        for (let n = 0; n < 3; n++) {
          stripe(front + 3, 31 - rise + n * 3, foldPitch - 2, 31 + n * 3, pen, bg);
        }
        // The printed side is a 64-unit wide flat proof, projected in one piece.
        ctx.transform(front / 64, -rise / 64, 0, 1, 0, 0);
        ctx.fillStyle = stock;
        ctx.fillRect(0, -31, 64, 73);
        stripe(0, -30, 64, -30, pen, ink);
        stripe(0, 41, 64, 41, pen, ink);
        stripe(0, 33, 64, 33, pen, accent);
        stripe(64, -31, 64, 41, pen, ink);
        if (facing < 0) {
          ctx.translate(64, 0);
          ctx.scale(-1, 1);
        }
        const n = Math.floor(43 / crowdGap) + 1;
        for (let k = 0; k < n; k++) {
          const walk = place(i, j, k, 2);
          const gait = 2 + walk() * 4;
          const height = 0.7 + walk() * 0.34;
          const coat = lerpColor(paint(i + j + k), ink, 0.25);
          const hat = Math.floor(walk() * 3);
          ctx.save();
          ctx.translate(32 + (k - (n - 1) / 2) * crowdGap, 30);
          ctx.scale(1, height);
          for (const s of [-1, 1]) {
            stripe(0, -17, s * gait, -2, 3.5, ink);
            stripe(s * gait, -2, s * gait + 3, -2, 3.5, ink);
          }
          ctx.beginPath();
          ctx.moveTo(-7, -14);
          ctx.quadraticCurveTo(-6, -47, 4, -35);
          ctx.lineTo(7, -14);
          ctx.closePath();
          ctx.fillStyle = coat;
          ctx.fill();
          ctx.lineWidth = pen;
          ctx.strokeStyle = ink;
          ctx.stroke();
          oval(1, -42, 5.8, 6.6, bg);
          ctx.stroke();
          oval(4, -42, 0.9, 1.1, ink);
          if (hat === 0) {
            oval(-4, -47, 4, 4, ink);
            oval(-2, -45, 5, 3, ink);
          } else {
            oval(0, -47, 6.4, hat === 1 ? 4 : 2.8, ink);
            stripe(-6, -45, 8, -45, 2.4, ink);
          }
          stripe(-4, -35, 4, -35, 2.7, bg);
          stripe(-1, -31, -6, -20, 4, ink);
          if (hat !== 1) {
            stripe(4, -33, -4, -21, pen, bg);
            ctx.fillStyle = bg;
            ctx.fillRect(-9, -24, 8, 7);
            ctx.strokeStyle = ink;
            ctx.lineWidth = pen;
            ctx.strokeRect(-9, -24, 8, 7);
          }
          ctx.restore();
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
