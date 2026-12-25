import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'pitch',
    label: 'Dot Pitch',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'detune',
    label: 'Grid Detune',
    min: 0.02,
    max: 0.25,
    step: 0.005,
    defaultValue: 0.08,
  },
  {
    type: 'slider',
    key: 'twist',
    label: 'Grid Twist',
    min: 0,
    max: 12,
    step: 0.5,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'dotScale',
    label: 'Dot Size',
    min: 0.15,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.32,
  },
];

/**
 * Moiré Dot Interference — two overlaid square dot grids drawn at slightly
 * different pitches and a small relative rotation. Where the two grids beat
 * against each other they form sweeping moiré interference fringes — a rolling
 * rhythm of dense and sparse dot bands unlike any single regular polka grid.
 * Granularity divides the pitch (tiling: smaller pitch = more, finer dots).
 */
// scheme-mode: semantic — bg + two grid colors from fg pool
export const moireDotInterference: PatternGenerator = {
  name: 'moire-dot-interference',
  displayName: 'Moiré Dot Interference',
  description:
    'Two overlaid dot grids at slightly different pitches and rotation beat into rolling moiré fringes of dense and sparse dot bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pitch = getParam(options, paramDefs, 'pitch');
    const detune = getParam(options, paramDefs, 'detune');
    const twistDeg = getParam(options, paramDefs, 'twist');
    const dotScale = getParam(options, paramDefs, 'dotScale');

    // Two grids consume colors from the shuffled pool; pick unconditionally.
    const c0 = Math.floor(rand() * fgColors.length);
    const c1 = Math.floor(rand() * fgColors.length);

    const cx = width / 2;
    const cy = height / 2;

    // Tiling granularity: divide pitch so higher granularity = finer grids.
    const basePitch = pitch / granularity;

    const drawGrid = (cellPitch: number, twist: number, color: string) => {
      const dotR = cellPitch * dotScale;
      // Diagonal of the canvas bounds the rotated grid extent.
      const reach = Math.ceil(Math.hypot(width, height) / cellPitch) + 4;
      const cos = Math.cos(twist);
      const sin = Math.sin(twist);
      ctx.fillStyle = color;
      for (let row = -reach; row <= reach; row++) {
        for (let col = -reach; col <= reach; col++) {
          const lx = col * cellPitch;
          const ly = row * cellPitch;
          // Rotate the lattice point about the canvas center.
          const x = cx + lx * cos - ly * sin;
          const y = cy + lx * sin + ly * cos;
          if (x < -dotR || x > width + dotR || y < -dotR || y > height + dotR) {
            continue;
          }
          ctx.beginPath();
          ctx.arc(x, y, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    const twistRad = (twistDeg * Math.PI) / 180;
    // Grid A: base pitch, no twist. Grid B: detuned pitch + small rotation.
    drawGrid(basePitch, 0, fgColors[c0 % fgColors.length]);
    drawGrid(basePitch * (1 + detune), twistRad, fgColors[c1 % fgColors.length]);
  },
};
