import { contrastRatio, darken, getParam, getStaticParamKeys, lerpColor, lighten, randomizeDefaults, type ParamDef, type PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'spreadAngle', label: 'Spread Angle', min: 90, max: 195, step: 5, defaultValue: 140 },
  { type: 'slider', key: 'chipCount', label: 'Chip Count', min: 3, max: 7, step: 1, defaultValue: 5 },
  granularityParam({ min: 0.8 }),
];

// scheme-mode: semantic
export const owlPelletMuseum: PatternGenerator = {
  name: 'owl-pellet-museum',
  displayName: 'Owl Pellet Museum',
  description: 'Small owls oversee a natural history display. Fine leader lines fan out from each felted pellet to a sorted arc of tiny bones, feathers and shell chips.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const spreadAngle = getParam(options, paramDefs, 'spreadAngle');
    const chipCount = getParam(options, paramDefs, 'chipCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Ease into a minimum silhouette size so the zoom still responds on small canvases.
    const pitch = Math.min(width, height) / (2.75 * granularity);
    const unit = Math.max(pitch, 0.78 * 72 + 0.22 * pitch) / 100;
    const visible = pictureTest(options, { unit });
    const hx = width / (2 * unit);
    const hy = height / (2 * unit);
    const place = forkPlaces(forkRand(rand));
    const tones = fgColors.map(c => contrastRatio(c, bg) >= 2.8 ? c :
      contrastRatio(darken(c, 0.28), bg) > contrastRatio(lighten(c, 0.72), bg) ? darken(c, 0.28) : lighten(c, 0.72));
    const ink = (i: number) => tones[wrapIndex(i, tones.length)];
    const detail = unit > 0.85;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    function oval(c: string, x: number, y: number, rx: number, ry = rx, angle = 0) {
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    }

    function path(c: string, weight: number, start: [number, number], ...segments: number[][]) {
      ctx.beginPath();
      ctx.moveTo(...start);
      for (const [x, y, u, v, a, b] of segments) {
        if (a !== undefined) ctx.bezierCurveTo(x, y, u, v, a, b);
        else if (u !== undefined) ctx.quadraticCurveTo(x, y, u, v);
        else ctx.lineTo(x, y);
      }
      if (weight) {
        ctx.strokeStyle = c;
        ctx.lineWidth = Math.max(0.82 / unit, weight);
        ctx.stroke();
      } else {
        ctx.fillStyle = c;
        ctx.fill();
      }
    }

    const step = 110;
    const rotation = (rand() - 0.5) * 0.45;
    for (let row = -Math.ceil(hy / step) - 1; row <= hy / step + 1; row++) {
      const offset = 45 * (place(row)() - 0.5);
      for (let col = -Math.ceil(hx / 115) - 1; col <= hx / 115 + 1; col++) {
        const x = col * 115 + offset;
        const y = row * step;
        if (!visible(x, y, 62)) continue;
        const r = place(col, row);
        const k = Math.floor(r() * tones.length);
        const pen = ink(k);
        const down = lerpColor(ink(k + 1), bg, 0.52);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rotation + (r() - 0.5) * 0.55);
        // Spread the labels like the leaves of a fan, with the pellet at the hinge.
        const count = Math.round(chipCount);
        for (let n = 0; n < count; n++) {
          ctx.save();
          ctx.rotate((n / (count - 1) - 0.5) * spreadAngle * Math.PI / 180);
          const reach = 41 + 4 * r();
          path(pen, 1.15, [0, 4], [0, reach - 10]);
          oval(pen, 0, reach - 10, 1.8);
          ctx.translate(0, reach);
          ctx.rotate((r() - 0.5) * 1.2);
          const chip = ink(n + k);
          switch (wrapIndex(n + k, 3)) {
            case 0:
              path(chip, 3.4, [-5, 0], [5, 0]);
              for (const s of [-1, 1]) {
                oval(chip, s * 5, -1.8, 2.5);
                oval(chip, s * 5, 1.8, 2.5);
              }
              break;
            case 1:
              path(chip, 0, [-7, 3], [-5, -6, 5, -5, 8, -2], [4, 0], [6, 1], [0, 4, -7, 3]);
              path(bg, 1.1, [-6, 2], [4, -2]);
              break;
            default:
              path(chip, 0, [-6, -2], [-4, -6], [7, -3], [4, 4], [-3, 5]);
              oval(bg, 1, 0, 1.8);
          }
          ctx.restore();
        }
        oval(bg, 0, 5, 13, 16, -0.3);
        oval(ink(k + 2), 0, 5, 11, 14, -0.3);
        for (let n = 0; n < 9; n++) {
          const u = (r() - 0.5) * 13;
          const v = 4 + (r() - 0.5) * 18;
          path(n % 2 ? down : bg, 1.3, [u - 2, v], [u, v + 4, u + 3, v + 1]);
        }
        // Tufted or round-headed curator perched above the specimen.
        oval(pen, 0, -28, 19, 15);
        // Ruler marks flank the sample without crossing the fan of lines.
        if (detail) for (let n = 0; n < 5; n++) {
          path(down, 1, [-43, -38 + n * 5], [n % 2 ? -40 : -36, -38 + n * 5]);
        }
        if (r() < 0.55) for (const s of [-1, 1]) {
          path(pen, 0, [s * 17, -26], [s * 21, -46], [s * 4, -38]);
        }
        for (const s of [-1, 1]) {
          oval(bg, s * 8, -29, 7.8, 9, s * 0.35);
          oval(pen, s * 7, -28, 4.6);
          if (detail) oval(bg, s * 7 - 1, -30, 1.5);
          path(down, 3, [s * 17, -25], [s * 23, -18, s * 18, -9]);
        }
        path(bg, 0, [-3, -22], [3, -22], [0, -16]);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
