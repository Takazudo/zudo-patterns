import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hexSize', label: 'Hex Size', min: 14, max: 60, step: 1, defaultValue: 28 },
  { type: 'slider', key: 'traceRatio', label: 'Trace Coverage', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'traceWidth', label: 'Trace Width', min: 0.05, max: 0.3, step: 0.01, defaultValue: 0.12 },
  { type: 'slider', key: 'nodeSize', label: 'Node Size', min: 0.06, max: 0.3, step: 0.01, defaultValue: 0.16 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Hex circuit — circuit traces routed along the edges of a hexagonal lattice,
 * with node dots at vertices. Each hex draws a seeded subset of its six edges
 * as copper traces. Granularity sizes the hex radius.
 */
// scheme-mode: semantic — bg as board; traces + nodes from fg copper pool
export const hexCircuit: PatternGenerator = {
  name: 'hex-circuit',
  displayName: 'Hex Circuit',
  description: 'Hexagonal-routed circuit traces with node dots',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const hexSize = Math.max(8, getParam(options, paramDefs, 'hexSize'));
    const traceRatio = getParam(options, paramDefs, 'traceRatio');
    const traceWidth = getParam(options, paramDefs, 'traceWidth');
    const nodeSize = getParam(options, paramDefs, 'nodeSize');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const r = hexSize / granularity;
    const hexW = Math.sqrt(3) * r;
    const hexH = 2 * r;
    const vSpacing = hexH * 0.75;

    // Anchor the hex lattice about the canvas CENTER — see pattern-spec §"Granularity
    // Root Point". X-pitch (hexW) ≠ Y-pitch (vSpacing) → per-axis call. The per-row
    // half-cell X offset is preserved on top of the centered origin (never doubled). At
    // granularity=1 the offsets vanish.
    const { ox } = centeredGridOrigin(width, height, hexW);
    const { oy } = centeredGridOrigin(width, height, vSpacing);

    const cols = Math.ceil(width / hexW) + 4;
    const rows = Math.ceil(height / vSpacing) + 4;

    const copper = fgColors[colorOffset % fgColors.length];
    const nodeColor = fgColors[(colorOffset + 1) % fgColors.length];
    const traceW = Math.max(0.8, r * traceWidth);
    const nodeR = Math.max(1, r * nodeSize);

    // Precompute the 6 vertex offsets (pointy-top hexagon).
    const verts: [number, number][] = [];
    for (let i = 0; i < 6; i++) {
      const ang = (Math.PI / 180) * (60 * i - 90);
      verts.push([r * Math.cos(ang), r * Math.sin(ang)]);
    }

    ctx.lineCap = 'round';
    ctx.lineWidth = traceW;
    ctx.strokeStyle = copper;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * hexW + ((row & 1) ? hexW / 2 : 0) + ox;
        const cy = row * vSpacing + oy;
        const onCanvas = cx >= -hexW && cx <= width + hexW && cy >= -hexH && cy <= height + hexH;

        // Decide each of the 6 edges with seeded draws (unconditional).
        const edgeOn: boolean[] = [];
        for (let e = 0; e < 6; e++) edgeOn.push(rand() < traceRatio);
        if (!onCanvas) continue;

        for (let e = 0; e < 6; e++) {
          if (!edgeOn[e]) continue;
          const a = verts[e];
          const b = verts[(e + 1) % 6];
          ctx.beginPath();
          ctx.moveTo(cx + a[0], cy + a[1]);
          ctx.lineTo(cx + b[0], cy + b[1]);
          ctx.stroke();
        }
        // Node dot at center.
        ctx.fillStyle = lighten(nodeColor, 0.1);
        ctx.beginPath();
        ctx.arc(cx, cy, nodeR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
