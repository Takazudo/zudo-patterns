import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 4, max: 18, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'traceWidth', label: 'Trace Width', min: 1, max: 6, step: 0.5, defaultValue: 2 },
  { type: 'slider', key: 'junctionRadius', label: 'Junction Radius', min: 0.04, max: 0.16, step: 0.01, defaultValue: 0.08 },
  { type: 'slider', key: 'componentChance', label: 'Component Density', min: 0, max: 1, step: 0.05, defaultValue: 0.45, advanced: true },
  granularityParam(),
];

/**
 * Schematic Circuit Graph — an orthogonal schematic of traces, junctions and parts.
 *
 * Manhattan-routed traces connect grid nodes; some segments carry a resistor-zigzag
 * or capacitor-gap glyph; node intersections are dotted as solder junctions.
 */
// scheme-mode: semantic — bg + traces/junctions from fg pool
export const schematicCircuitGraph: PatternGenerator = {
  name: 'schematic-circuit-graph',
  displayName: 'Schematic Circuit Graph',
  description: 'Orthogonal schematic traces with components and solder junctions',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const traceWidth = getParam(options, paramDefs, 'traceWidth');
    const junctionRadiusFrac = getParam(options, paramDefs, 'junctionRadius');
    const componentChance = getParam(options, paramDefs, 'componentChance');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const jr = cell * junctionRadiusFrac;

    ctx.lineWidth = traceWidth;
    ctx.lineCap = 'square';
    const traceColor = fgColors[0];

    const drawSegment = (x0: number, y0: number, x1: number, y1: number, kind: number, color: string) => {
      ctx.strokeStyle = withAlpha(color, 0.9);
      if (kind === 0) {
        // plain wire
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
        return;
      }
      const horiz = y0 === y1;
      const len = horiz ? x1 - x0 : y1 - y0;
      const a = 0.35;
      const b = 0.65;
      if (kind === 1) {
        // resistor: zigzag in the middle third
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(x0, y0);
          ctx.lineTo(x0 + len * a, y0);
          const segs = 4;
          for (let i = 0; i <= segs; i++) {
            const t = a + ((b - a) * i) / segs;
            const off = i % 2 === 0 ? -cell * 0.12 : cell * 0.12;
            ctx.lineTo(x0 + len * t, y0 + off);
          }
          ctx.lineTo(x0 + len * b, y0);
          ctx.lineTo(x1, y1);
        } else {
          ctx.moveTo(x0, y0);
          ctx.lineTo(x0, y0 + len * a);
          const segs = 4;
          for (let i = 0; i <= segs; i++) {
            const t = a + ((b - a) * i) / segs;
            const off = i % 2 === 0 ? -cell * 0.12 : cell * 0.12;
            ctx.lineTo(x0 + off, y0 + len * t);
          }
          ctx.lineTo(x0, y0 + len * b);
          ctx.lineTo(x1, y1);
        }
        ctx.stroke();
        return;
      }
      // kind 2 capacitor: wire with a gap and two plates
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x0 + len * 0.45, y0);
        ctx.moveTo(x0 + len * 0.55, y0);
        ctx.lineTo(x1, y1);
        ctx.moveTo(x0 + len * 0.45, y0 - cell * 0.18);
        ctx.lineTo(x0 + len * 0.45, y0 + cell * 0.18);
        ctx.moveTo(x0 + len * 0.55, y0 - cell * 0.18);
        ctx.lineTo(x0 + len * 0.55, y0 + cell * 0.18);
      } else {
        ctx.moveTo(x0, y0);
        ctx.lineTo(x0, y0 + len * 0.45);
        ctx.moveTo(x0, y0 + len * 0.55);
        ctx.lineTo(x1, y1);
        ctx.moveTo(x0 - cell * 0.18, y0 + len * 0.45);
        ctx.lineTo(x0 + cell * 0.18, y0 + len * 0.45);
        ctx.moveTo(x0 - cell * 0.18, y0 + len * 0.55);
        ctx.lineTo(x0 + cell * 0.18, y0 + len * 0.55);
      }
      ctx.stroke();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;
        // unconditional draws to keep sequence stable
        const rRight = rand();
        const rDown = rand();
        const kRight = Math.floor(rand() * 3);
        const kDown = Math.floor(rand() * 3);
        const cRight = Math.floor(rand() * fgColors.length);
        const cDown = Math.floor(rand() * fgColors.length);

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        if (rRight < 0.85) {
          const kind = rRight < componentChance ? kRight : 0;
          drawSegment(cx, cy, cx + cell, cy, kind, fgColors[cRight % fgColors.length]);
        }
        if (rDown < 0.85) {
          const kind = rDown < componentChance ? kDown : 0;
          drawSegment(cx, cy, cx, cy + cell, kind, fgColors[cDown % fgColors.length]);
        }
      }
    }

    // junctions on top
    ctx.fillStyle = traceColor;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, jr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
