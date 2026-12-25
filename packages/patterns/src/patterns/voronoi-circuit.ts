import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 8,
    max: 48,
    step: 2,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'traceWidth',
    label: 'Trace Width',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
];

// scheme-mode: minimal-2
export const voronoiCircuit: PatternGenerator = {
  name: 'voronoi-circuit',
  displayName: 'Voronoi Circuit Cells',
  description: 'A cyberpunk circuit grown over Voronoi cells, traces running along cell borders to glowing junction pads where the irregular tessellation routes its signals.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellCount = Math.round(getParam(options, paramDefs, 'cellCount'));
    const traceWidth = getParam(options, paramDefs, 'traceWidth') * granularity;
    const traceColor = fgColors[0];
    const padColor = fgColors[1 % fgColors.length];

    // Generate Voronoi sites
    const sites: { x: number; y: number }[] = [];
    // Consume rand for all sites unconditionally
    for (let i = 0; i < cellCount; i++) {
      sites.push({
        x: rand() * width,
        y: rand() * height,
      });
    }

    // Sample grid to build approximate Voronoi edges
    const sampleStep = Math.max(3, Math.min(width, height) / 40);
    const edgeSet = new Set<string>();
    const junctions: { x: number; y: number }[] = [];

    for (let py = 0; py < height; py += sampleStep) {
      for (let px = 0; px < width; px += sampleStep) {
        // Find two nearest sites
        let d1 = Infinity, d2 = Infinity;
        let i1 = 0, i2 = 1;
        for (let i = 0; i < sites.length; i++) {
          const d = Math.hypot(sites[i].x - px, sites[i].y - py);
          if (d < d1) { d2 = d1; i2 = i1; d1 = d; i1 = i; }
          else if (d < d2) { d2 = d; i2 = i; }
        }
        // If near an edge (two closest sites are close in distance)
        if (d2 - d1 < sampleStep * 1.5) {
          const key = i1 < i2 ? `${i1}-${i2}` : `${i2}-${i1}`;
          if (!edgeSet.has(key)) {
            edgeSet.add(key);
            junctions.push({ x: px, y: py });
          }
        }
      }
    }

    // Draw trace lines between nearby junctions
    ctx.strokeStyle = traceColor;
    ctx.lineWidth = traceWidth;
    ctx.lineCap = 'square';

    const juncList = junctions.slice(0, Math.min(junctions.length, 200));
    for (let i = 0; i < juncList.length; i++) {
      const ja = juncList[i];
      // Connect to nearest junction with Manhattan routing
      let minD = Infinity;
      let minJ = -1;
      for (let j = i + 1; j < juncList.length; j++) {
        const d = Math.hypot(juncList[j].x - ja.x, juncList[j].y - ja.y);
        if (d < minD && d < sampleStep * 6) { minD = d; minJ = j; }
      }
      if (minJ >= 0) {
        const jb = juncList[minJ];
        ctx.beginPath();
        ctx.moveTo(ja.x, ja.y);
        // 90-degree jog
        ctx.lineTo(jb.x, ja.y);
        ctx.lineTo(jb.x, jb.y);
        ctx.stroke();
      }
    }

    // Draw pad dots at junctions
    const padR = Math.max(2, traceWidth * 1.5);
    ctx.fillStyle = padColor;
    for (const j of juncList) {
      ctx.beginPath();
      ctx.arc(j.x, j.y, padR, 0, Math.PI * 2);
      ctx.fill();
    }

    // Guarantee at least some visible content at 64x64
    if (juncList.length === 0) {
      ctx.strokeStyle = traceColor;
      ctx.lineWidth = traceWidth;
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.moveTo(width / 2, 0);
      ctx.lineTo(width / 2, height);
      ctx.stroke();
      ctx.fillStyle = padColor;
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, padR * 2, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
