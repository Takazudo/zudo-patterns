import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createRandom, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, enterVisibleFrame, forkRand, traceClosedPath, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'quietArea',
    label: 'Quiet Area',
    type: 'select',
    options: [
      { value: 0, label: 'Centre' },
      { value: 1, label: 'Top left' },
      { value: 2, label: 'Top right' },
      { value: 3, label: 'Bottom left' },
      { value: 4, label: 'Bottom right' },
    ],
    defaultValue: 1,
  },
  { key: 'reach', label: 'Reach', type: 'slider', min: 0.6, max: 1.4, step: 0.05, defaultValue: 1 },
  { key: 'layers', label: 'Layers', type: 'slider', min: 2, max: 6, step: 1, defaultValue: 4 },
  granularityParam({ min: 0.6 }),
];

type Ctx = CanvasRenderingContext2D;
const QUARTER = Math.PI / 2;

interface Bloom {
  /** Corner of the canvas, 0 or 1 on each axis. */
  cx: number;
  cy: number;
  /** How far the outer layer runs along the two edges, in pixels. */
  rx: number;
  ry: number;
}

/** A radius that swells and dips along the quarter turn, about 1 on average. */
function makeEdge(random: Rand, lobes: number): (t: number) => number {
  const waves = [
    { f: lobes * 2, a: 0.17, p: random() * Math.PI * 2 },
    { f: lobes * 3.4, a: 0.09, p: random() * Math.PI * 2 },
    { f: lobes * 5.3, a: 0.035, p: random() * Math.PI * 2 },
  ];
  const damp = 1 / Math.sqrt(Math.max(1, lobes));
  return (t) => 1 + damp * waves.reduce((sum, w) => sum + w.a * Math.sin(w.f * t * QUARTER + w.p), 0);
}

// scheme-mode: semantic — layers step through shuffled foregrounds, or alternate with the background
export const cornerBlobBloom: PatternGenerator = {
  name: 'corner-blob-bloom',
  displayName: 'Corner Blob Bloom',
  description:
    'Large organic paper-cut shapes in stacked layers that grow out of opposite corners and leave a calm open area for a title, heading or cover text',
  paramDefs,
  generate(ctx: Ctx, options: PatternOptions) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = enterVisibleFrame(ctx, options);
    const quietArea = getParam(options, paramDefs, 'quietArea');
    const reach = getParam(options, paramDefs, 'reach');
    const layers = Math.round(getParam(options, paramDefs, 'layers'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const random = forkRand(rand);
    const minSide = Math.min(width, height);
    const flip = random() < 0.5;
    const big = 1 + random() * 0.14;
    const small = 0.72 + random() * 0.18;
    const [first, second] = random() < 0.5 ? [big, small] : [small, big];
    const extra = random() < 0.55;
    const extraSize = 0.75 + random() * 0.4;

    const blooms: Bloom[] = [];
    if (quietArea === 0) {
      const rx = width * 0.36;
      const ry = height * 0.56;
      blooms.push({ cx: flip ? 1 : 0, cy: 0, rx: rx * first, ry: ry * first });
      blooms.push({ cx: flip ? 0 : 1, cy: 1, rx: rx * second, ry: ry * second });
    } else {
      // The two neighbours of the quiet corner bloom, and lean along their edges away from it.
      const qx = quietArea === 2 || quietArea === 4 ? 1 : 0;
      const qy = quietArea >= 3 ? 1 : 0;
      blooms.push({ cx: 1 - qx, cy: qy, rx: width * 0.32 * first, ry: height * 0.62 * first });
      blooms.push({ cx: qx, cy: 1 - qy, rx: width * 0.42 * second, ry: height * 0.44 * second });
      if (extra) {
        blooms.push({ cx: 1 - qx, cy: 1 - qy, rx: width * 0.16 * extraSize, ry: height * 0.22 * extraSize });
      }
    }

    const colorAt = (i: number) => {
      if (fgColors.length > 1) return fgColors[i % fgColors.length];
      return i % 2 === 0 ? fgColors[0] : bg;
    };
    const line = minSide * 0.007;
    let colorIndex = 0;
    for (const { cx, cy, rx, ry } of blooms) {
      const own = createRandom(Math.floor(random() * 4294967296));
      const edge = makeEdge(own, 1.1 * granularity);
      const at = (t: number, scale: number, wobble: (t: number) => number): Point => ({
        x: cx * width + (cx ? -1 : 1) * Math.cos(t * QUARTER) * rx * reach * scale * wobble(t),
        y: cy * height + (cy ? -1 : 1) * Math.sin(t * QUARTER) * ry * reach * scale * wobble(t),
      });
      const steps = Math.min(240, Math.ceil(72 * Math.max(1, granularity)));
      const outline = (scale: number, wobble: (t: number) => number) =>
        Array.from({ length: steps + 1 }, (_, i) => at(-0.15 + (i / steps) * 1.3, scale, wobble));

      // A loose pen line just outside the outer layer.
      ctx.strokeStyle = colorAt(colorIndex + 1) === bg ? fgColors[0] : colorAt(colorIndex + 1);
      ctx.lineWidth = line;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const loose = makeEdge(own, 1.1 * granularity);
      ctx.beginPath();
      outline(1.09, (t) => edge(t) * 0.85 + loose(t) * 0.15).forEach((p, i) =>
        i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y),
      );
      ctx.stroke();

      for (let layer = 0; layer < 6; layer++) {
        const variation = makeEdge(own, 1.1 * granularity);
        const squeeze = (own() - 0.5) * 0.12;
        if (layer >= layers) continue;
        const scale = 1 - (layer / layers) * (0.86 + squeeze);
        // Inner layers drift away from the outer shape, so the bands swell and thin out.
        const drift = Math.min(0.75, 0.2 + layer * 0.18);
        const points = outline(scale, (t) => edge(t) * (1 - drift) + variation(t) * drift);
        // Close the shape outside the canvas.
        const far = Math.hypot(width, height);
        points.push({ x: cx * width + (cx ? 1 : -1) * far, y: cy * height + (cy ? 1 : -1) * far });
        ctx.fillStyle = colorAt(colorIndex + layer);
        ctx.beginPath();
        points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.closePath();
        ctx.fill();
      }

      // Pebbles that have come loose from the bloom.
      const pebbles = Math.max(1, Math.min(24, Math.round(2.4 * granularity)));
      for (let i = 0; i < pebbles; i++) {
        const t = (i + 0.25 + own() * 0.5) / pebbles;
        const r = (minSide * (0.014 + own() * 0.022)) / Math.sqrt(granularity);
        const out = own() * 0.05;
        const p = at(t, 1.18 + out + (r * 1.5) / Math.min(rx, ry), edge);
        ctx.fillStyle = colorAt(colorIndex + i * 2 + 2) === bg ? fgColors[0] : colorAt(colorIndex + i * 2 + 2);
        ctx.beginPath();
        traceClosedPath(ctx, blobPoints(own, { x: p.x, y: p.y, rx: r * 1.2, ry: r, points: 7, irregularity: 0.16 }));
        ctx.fill();
      }
      colorIndex += 2;
    }
    ctx.restore();
  },
};
