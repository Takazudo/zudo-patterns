import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'phaseShift', label: 'Phase Shift', min: -0.8, max: 0.8, step: 0.05, defaultValue: 0.35 },
  { type: 'slider', key: 'slitWidth', label: 'Slit Width', min: 0.36, max: 0.84, step: 0.02, defaultValue: 0.62 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const parallaxLanternSlits: PatternGenerator = {
  name: 'parallax-lantern-slits',
  displayName: 'Parallax Lantern Slits',
  description:
    'Hanging lanterns with bowed paper sides carry two ranks of slats. Front bars interrupt the light while sliding rear bars swap bright and shadowed wedges from side to side.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const phaseShift = getParam(options, paramDefs, 'phaseShift');
    const slitWidth = getParam(options, paramDefs, 'slitWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = fgColors.filter((c) => contrastRatio(c, bg) > 2.1);
    if (!colors.length) colors.push(contrastingColor(bg, ['#000000', '#ffffff'], 4.5));
    const ink = contrastingColor(bg, colors, 6);
    const color = (i: number) => colors[wrapIndex(i, colors.length)];
    const place = forkPlaces(forkRand(rand));
    const unit = Math.max(0.32, Math.min(width, height) / 310 / granularity);
    const halfX = width / (2 * unit),
      halfY = height / (2 * unit);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const thin = Math.max(0.68 / unit, 0.7);
    const stroke = (c: string, w: number) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = Math.max(thin, w);
      ctx.stroke();
    };
    const fill = (c: string) => {
      ctx.fillStyle = c;
      ctx.fill();
    };
    const oval = (c: string, x: number, y: number, rx: number, ry = rx) => {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      fill(c);
    };
    const path = (...points: number[]) => {
      ctx.beginPath();
      ctx.moveTo(points[0], points[1]);
      for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    };

    const start = rand() * 70;
    for (let col = -Math.ceil(halfX / 84) - 1; col <= halfX / 84 + 1; col++) {
      const x = 84 * col + start - 35;
      if (Math.abs(x) > halfX + 42) continue;
      const drop = place(col, 0)() * 104;
      path(x, -halfY, x, halfY);
      stroke(ink, 1);
      for (let row = -Math.ceil(halfY / 112) - 1; row <= halfY / 112 + 1; row++) {
        const y = row * 112 + drop - 50;
        if (Math.abs(y) > halfY + 65) continue;
        const rng = place(col, row, 9);
        const frame = color(row - col),
          fire = color(col + row + 1);
        const h = 29 + rng() * 7;
        const span = rng() < 0.5 ? 34 : 29;
        const direction = rng() < 0.5 ? 1 : -1;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(direction * rng() * 0.13);
        ctx.beginPath();
        ctx.moveTo(-18, -h);
        ctx.bezierCurveTo(-span - 6, -h * 0.53, -span - 6, h * 0.53, -18, h);
        ctx.lineTo(18, h);
        ctx.bezierCurveTo(span + 6, h * 0.53, span + 6, -h * 0.53, 18, -h);
        ctx.closePath();
        fill(lerpColor(bg, fire, 0.38));
        stroke(ink, 3);
        ctx.save();
        ctx.clip();
        oval(bg, 0, 0, span * 0.77, h * 0.8);
        // Oblique rear screen reverses its lean at the waist.
        const pitch = unit < 0.65 ? 14 : 10;
        for (let j = -4; j <= 4; j++) {
          const bar = (j + phaseShift) * pitch;
          const bend = direction * (5 + phaseShift * 6);
          path(bar - bend, -h, bar + bend, 0, bar - bend, h);
          stroke(fire, pitch * 0.52);
        }
        for (let j = -3; j <= 3; j++) {
          const bar = j * pitch;
          ctx.fillStyle = ink;
          ctx.fillRect(bar - (pitch * (1 - slitWidth)) / 2, -h, pitch * (1 - slitWidth), h * 2);
        }
        ctx.restore();
        for (const side of [-1, 1]) {
          ctx.fillStyle = frame;
          ctx.fillRect(-21, side * h - 3, 42, 6);
          ctx.fillStyle = ink;
          ctx.fillRect(-15, side * (h + 5) - 2, 30, 4);
        }
        oval(ink, 0, h + 10, 3);
        path(0, h + 12, -5, h + 21, 5, h + 21);
        fill(fire);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
