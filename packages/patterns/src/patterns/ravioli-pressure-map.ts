import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  type ParamDef,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
import { forkPlaces, forkRand, pictureTest } from '@takazudo/zudo-patterns-sdk/illustration';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'puffHeight', label: 'Puff Height', min: 0.38, max: 0.8, step: 0.02, defaultValue: 0.62 },
  { type: 'slider', key: 'crimpCount', label: 'Crimp Count', min: 3, max: 10, step: 1, defaultValue: 7 },
  granularityParam({ min: 0.8 }),
];
interface Point {
  x: number;
  y: number;
}

// scheme-mode: semantic
export const ravioliPressureMap: PatternGenerator = {
  name: 'ravioli-pressure-map',
  displayName: 'Ravioli Pressure Map',
  description:
    'Pillows of ravioli push their neighbours into uneven cells. Paired fork marks run along the shared seams around each bulging filling.',
  paramDefs,
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const puffHeight = getParam(options, paramDefs, 'puffHeight');
    const crimpCount = getParam(options, paramDefs, 'crimpCount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const strongest = fgColors.reduce((a, b) => (contrastRatio(bg, a) > contrastRatio(bg, b) ? a : b));
    const ink =
      contrastRatio(bg, strongest) >= 3
        ? strongest
        : contrastRatio(bg, darken(bg, 0)) > 4
          ? darken(bg, 0.16)
          : lighten(bg, 0.9);
    const colors = fgColors.map((c) => (contrastRatio(bg, c) > 1.65 ? c : lerpColor(c, ink, 0.68)));
    const pick = (n: number) => colors[wrapIndex(n, colors.length)];
    const place = forkPlaces(forkRand(rand));
    ctx.save();
    ctx.translate(width / 2, height / 2);

    const unit = Math.max(38, (Math.min(width, height) * 0.3) / granularity);
    const visible = pictureTest(options, { unit });
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const cols = Math.ceil(width / (2 * unit)) + 1,
      rows = Math.ceil(height / (2 * unit)) + 1;
    const sites = new Map<string, Point>();
    function site(i: number, j: number) {
      const id = i + ',' + j;
      let p = sites.get(id);
      if (!p) {
        const r = place(i, j);
        p = { x: i + 0.47 * (r() - 0.5), y: j + 0.47 * (r() - 0.5) };
        sites.set(id, p);
      }
      return p;
    }
    const trace = (points: Point[]) => {
      ctx.beginPath();
      for (const p of points) ctx.lineTo(p.x, p.y);
      ctx.closePath();
    };
    const stroke = (color: string, w: number) => {
      ctx.lineWidth = Math.max(0.7 / unit, w);
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    for (let j = -rows; j <= rows; j++) {
      for (let i = -cols; i <= cols; i++) {
        const s = site(i, j);
        if (!visible(s.x, s.y, 1.1)) continue;
        // Clip a local square against perpendicular bisectors. With offsets
        // below a quarter cell, no site outside the 5 by 5 stencil can win.
        let cell = [
          { x: -2, y: -2 },
          { x: 2, y: -2 },
          { x: 2, y: 2 },
          { x: -2, y: 2 },
        ];
        for (let v = j - 2; v <= j + 2; v++)
          for (let u = i - 2; u <= i + 2; u++) {
            if (u === i && v === j) continue;
            const other = site(u, v);
            const dx = other.x - s.x,
              dy = other.y - s.y;
            const side = (p: Point) => dx * p.x + dy * p.y - (dx * dx + dy * dy) * 0.5;
            const clipped: Point[] = [];
            for (let k = 0; k < cell.length; k++) {
              const a = cell[k],
                b = cell[(k + 1) % cell.length];
              const h = side(a),
                t = side(b);
              if (h <= 0) clipped.push(a);
              if (h <= 0 !== t <= 0)
                clipped.push({ x: a.x + ((b.x - a.x) * h) / (h - t), y: a.y + ((b.y - a.y) * h) / (h - t) });
            }
            cell = clipped;
          }
        ctx.save();
        ctx.translate(s.x, s.y);
        const filling = pick(i - 2 * j),
          pasta = lerpColor(bg, filling, 0.28);
        trace(cell);
        ctx.fillStyle = pasta;
        ctx.fill();
        stroke(ink, 0.025);
        // Only actual shared edges receive fork impressions. Both neighbours
        // see the same length and start half a pitch in from a corner.
        ctx.beginPath();
        for (let k = 0; k < cell.length; k++) {
          const a = cell[k],
            b = cell[(k + 1) % cell.length];
          const dx = b.x - a.x,
            dy = b.y - a.y,
            d = Math.hypot(dx, dy);
          const teeth = Math.round(crimpCount * d);
          if (d < 0.11) continue;
          for (let n = 0; n < teeth; n++) {
            const x = a.x + (dx * (n + 0.5)) / teeth,
              y = a.y + (dy * (n + 0.5)) / teeth;
            ctx.moveTo(x, y);
            ctx.lineTo(x - (0.079 * dy) / d, y + (0.079 * dx) / d);
          }
        }
        stroke(ink, 0.024);
        const rng = place(i, j, 1);
        const pillow = cell.map((p) => ({ x: p.x * puffHeight, y: p.y * puffHeight }));
        function dome() {
          const end = pillow[pillow.length - 1];
          ctx.beginPath();
          ctx.moveTo((end.x + pillow[0].x) / 2, (end.y + pillow[0].y) / 2);
          pillow.forEach((p, n) => {
            const next = pillow[(n + 1) % pillow.length];
            ctx.quadraticCurveTo(p.x, p.y, (p.x + next.x) / 2, (p.y + next.y) / 2);
          });
          ctx.closePath();
        }
        ctx.save();
        ctx.translate(0.018, puffHeight * 0.074);
        dome();
        ctx.fillStyle = ink;
        ctx.fill();
        ctx.restore();
        dome();
        ctx.fillStyle = filling;
        ctx.fill();
        stroke(ink, 0.016);
        ctx.scale(puffHeight, puffHeight);
        ctx.beginPath();
        ctx.ellipse(-0.042, -0.05, 0.24, 0.218, -0.32, 3.28, 4.95);
        stroke(bg, 0.045);
        ctx.beginPath();
        ctx.arc(0.12, 0.1, 0.18, 0.22, 1.58);
        stroke(lerpColor(filling, bg, 0.41), 0.051);
        if (unit > 55) {
          ctx.fillStyle = bg;
          for (let k = 0; k < 3 + rng() * 3; k++) {
            ctx.beginPath();
            ctx.ellipse(rng() * 0.28 - 0.14, rng() * 0.22 - 0.11, 0.03, 0.011, rng() * Math.PI, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
