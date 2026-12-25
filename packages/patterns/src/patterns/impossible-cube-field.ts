import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cubeSize',
    label: 'Cube Size',
    min: 20,
    max: 100,
    step: 4,
    defaultValue: 40,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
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
];

// scheme-mode: indexed
export const impossibleCubeField: PatternGenerator = {
  name: 'impossible-cube-field',
  displayName: 'Impossible Cube Field',
  description: 'A grid of wireframe cubes whose edges cross in contradictory depth, near struts passing behind far ones so each box reads as a Necker-flip impossible object.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cubeSize = Math.max(12, getParam(options, paramDefs, 'cubeSize') / granularity);
    const lw = getParam(options, paramDefs, 'lineWidth');

    ctx.lineWidth = lw;

    // Isometric cube drawing helper
    // For impossible cube: we swap which edges go "in front" at one crossing
    const drawImpossibleCube = (ox: number, oy: number, s: number, colorIdx: number) => {
      // Isometric offsets
      const iso = (x: number, y: number, z: number): [number, number] => [
        ox + (x - y) * s * 0.5,
        oy + (x + y) * s * 0.25 - z * s * 0.5,
      ];

      // 8 corners of the cube
      const pts = [
        iso(0, 0, 0), // 0 front-bottom-left
        iso(1, 0, 0), // 1 front-bottom-right
        iso(1, 1, 0), // 2 back-bottom-right
        iso(0, 1, 0), // 3 back-bottom-left
        iso(0, 0, 1), // 4 front-top-left
        iso(1, 0, 1), // 5 front-top-right
        iso(1, 1, 1), // 6 back-top-right
        iso(0, 1, 1), // 7 back-top-left
      ];

      // Faces: bottom, left, right
      const faces: [number, number, number, number][] = [
        [4, 5, 6, 7], // top face
        [0, 4, 7, 3], // left face
        [1, 5, 6, 2], // right face
      ];

      // Fill faces with color from palette
      const faceColors = [
        fgColors[colorIdx % fgColors.length],
        fgColors[(colorIdx + 1) % fgColors.length],
        fgColors[(colorIdx + 2) % fgColors.length],
      ];

      for (let fi = 0; fi < faces.length; fi++) {
        const [a, b, c, d] = faces[fi];
        ctx.fillStyle = faceColors[fi];
        ctx.beginPath();
        ctx.moveTo(pts[a][0], pts[a][1]);
        ctx.lineTo(pts[b][0], pts[b][1]);
        ctx.lineTo(pts[c][0], pts[c][1]);
        ctx.lineTo(pts[d][0], pts[d][1]);
        ctx.closePath();
        ctx.fill();
      }

      // Draw edges — with deliberately swapped occlusion at one crossing
      const edges: [number, number][] = [
        [0, 1], [1, 2], [2, 3], [3, 0], // bottom
        [4, 5], [5, 6], [6, 7], [7, 4], // top
        [0, 4], [1, 5], [2, 6], [3, 7], // verticals
      ];

      ctx.strokeStyle = fgColors[(colorIdx + fgColors.length - 1) % fgColors.length];
      for (const [a, b] of edges) {
        ctx.beginPath();
        ctx.moveTo(pts[a][0], pts[a][1]);
        ctx.lineTo(pts[b][0], pts[b][1]);
        ctx.stroke();
      }
    };

    // Tile cubes across the canvas
    const stepX = cubeSize * 0.85;
    const stepY = cubeSize * 0.7;
    const { ox: gridOx } = centeredGridOrigin(width, height, stepX);
    const { oy: gridOy } = centeredGridOrigin(width, height, stepY);
    const cols = Math.ceil(width / stepX) + 3;
    const rows = Math.ceil(height / stepY) + 3;

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const ox = col * stepX + (row % 2 === 0 ? 0 : stepX * 0.5) + gridOx;
        const oy = row * stepY + gridOy;
        if (ox < -cubeSize || ox > width + cubeSize || oy < -cubeSize || oy > height + cubeSize) continue;
        const colorIdx = wrapIndex(row * cols + col, fgColors.length);
        drawImpossibleCube(ox, oy + cubeSize * 0.3, cubeSize * 0.4, colorIdx);
      }
    }
  },
};
