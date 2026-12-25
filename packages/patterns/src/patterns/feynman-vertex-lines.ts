import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellDivisions', label: 'Diagram Divisions', min: 2, max: 8, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'wiggles', label: 'Boson Wiggles', min: 3, max: 12, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'amplitude', label: 'Wiggle Amplitude', min: 0.04, max: 0.18, step: 0.01, defaultValue: 0.1 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.75, max: 4, step: 0.25, defaultValue: 1.5 },
  granularityParam(),
];

/**
 * Feynman Vertex Lines — particle-interaction motifs of straight and wavy propagators.
 *
 * Each cell holds a vertex: fermion lines drawn straight with arrowheads and a
 * wavy/photon propagator (sine wiggle) radiating from the interaction point.
 */
// scheme-mode: semantic — bg + propagator lines from fg pool
export const feynmanVertexLines: PatternGenerator = {
  name: 'feynman-vertex-lines',
  displayName: 'Feynman Vertex Lines',
  description: 'Feynman-diagram vertices with straight and wavy propagators',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const wiggles = getParam(options, paramDefs, 'wiggles');
    const amplitudeFrac = getParam(options, paramDefs, 'amplitude');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / cellDivisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const amp = cell * amplitudeFrac;

    ctx.lineCap = 'round';
    ctx.lineWidth = lineWidth;

    const wavyLine = (x0: number, y0: number, x1: number, y1: number) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const steps = 40;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const w = Math.sin(t * Math.PI * wiggles) * amp;
        ctx.lineTo(x0 + dx * t + nx * w, y0 + dy * t + ny * w);
      }
      ctx.stroke();
    };

    const arrow = (x: number, y: number, angle: number, size: number) => {
      const ha = Math.PI * 0.82;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(angle + ha) * size, y + Math.sin(angle + ha) * size);
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(angle - ha) * size, y + Math.sin(angle - ha) * size);
      ctx.stroke();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const rot = rand() * Math.PI * 2;
        const colorRot = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const r = cell * 0.42;
        // two fermion legs (straight, with arrows) + one boson (wavy)
        const fermColor = fgColors[colorRot % fgColors.length];
        const bosonColor = fgColors[(colorRot + 1) % fgColors.length];

        for (let k = 0; k < 2; k++) {
          const a = rot + (k === 0 ? 0.8 : -0.8);
          const ex = cx + Math.cos(a) * r;
          const ey = cy + Math.sin(a) * r;
          ctx.strokeStyle = withAlpha(fermColor, 0.9);
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(ex, ey);
          ctx.stroke();
          arrow(cx + Math.cos(a) * r * 0.55, cy + Math.sin(a) * r * 0.55, a, cell * 0.1);
        }

        const ba = rot + Math.PI;
        const bx = cx + Math.cos(ba) * r;
        const by = cy + Math.sin(ba) * r;
        ctx.strokeStyle = withAlpha(bosonColor, 0.9);
        wavyLine(cx, cy, bx, by);

        // vertex dot
        ctx.fillStyle = fermColor;
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.06, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
