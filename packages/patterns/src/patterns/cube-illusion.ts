import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const COLOR_OFFSET_OPTIONS = Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) }));

const paramDefs: ParamDef[] = [
  {
    key: 'cubeSize',
    label: 'Cube Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 60,
    step: 1,
    defaultValue: 24,
  },
  {
    key: 'colorOffset',
    label: 'Face Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates which 3 consecutive fg colors map to top/left/right faces; seed-shuffled palette already varies by seed.
  },
];

/**
 * Cube Illusion — flat clean 3-tone isometric cube (tumbling-blocks) tessellation.
 * Three fg colors represent the top, left, and right faces of uniform cubes.
 * All cubes are identical — no per-cube color variation, no stacking, no shadow.
 * Distinct from `isometric` (which varies colors per cube) and `voxel-iso-blocks`
 * (which adds noise/height variation).
 */
// scheme-mode: semantic
export const cubeIllusion: PatternGenerator = {
  name: 'cube-illusion',
  displayName: 'Cube Illusion',
  description: 'Flat 3-tone isometric cube tessellation (tumbling-blocks) — clean geometric op-art',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const s = Math.max(4, Math.max(width, height) / getParam(options, paramDefs, 'cubeSize'));

    // Three fixed face colors (cycle through fg palette)
    const topColor   = fgColors[(colorOffset + 0) % fgColors.length];
    const leftColor  = fgColors[(colorOffset + 1) % fgColors.length];
    const rightColor = fgColors[(colorOffset + 2) % fgColors.length];

    // Isometric cube geometry:
    //   Each cube has a flat top rhombus and two side rhombuses.
    //   The three vertices of the cube top are derived from the center (cx, cy).
    //   step_x = s * sqrt(3), step_y = s * 1.5 — standard isometric spacing.
    //   We draw top-to-bottom so later rows paint over earlier rows' bottom edges.
    const sw = s * Math.sqrt(3);  // horizontal span of one cube
    const sh = s * 1.5;           // vertical span of one cube

    // Anchor the iso lattice about the canvas CENTER — see pattern-spec §"Granularity
    // Root Point". X-pitch (sw) ≠ Y-pitch (sh) → per-axis call. The per-row half-step X
    // interlace offset is preserved on top of the centered origin (never doubled), and the
    // top-to-bottom paint order is untouched. At cubeSize default the offsets vanish.
    const { ox } = centeredGridOrigin(width, height, sw);
    const { oy } = centeredGridOrigin(width, height, sh);

    const cols = Math.ceil(width / sw) + 4;
    const rows = Math.ceil(height / sh) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Hex-grid offset: every other row shifted right by half
        const isEven = (row & 1) === 0;
        const cx = col * sw + (isEven ? 0 : sw / 2) + ox;
        const cy = row * sh + oy;

        if (cx < -sw * 2 || cx > width + sw * 2 || cy < -sh * 2 || cy > height + sh * 2) continue;

        const hw = sw / 2;  // horizontal half-width
        // 6 vertices of cube (top tip, then clockwise):
        //   top: (cx, cy - s)
        //   topRight: (cx + hw, cy - s/2)
        //   right: (cx + hw, cy + s/2)
        //   bottom: (cx, cy + s)
        //   left: (cx - hw, cy + s/2)
        //   topLeft: (cx - hw, cy - s/2)

        const ty = cy - s;
        const my = cy;

        // Top face (lightest, facing up)
        ctx.fillStyle = topColor;
        ctx.beginPath();
        ctx.moveTo(cx, ty);
        ctx.lineTo(cx + hw, ty + s / 2);
        ctx.lineTo(cx, my);
        ctx.lineTo(cx - hw, ty + s / 2);
        ctx.closePath();
        ctx.fill();

        // Left face
        ctx.fillStyle = leftColor;
        ctx.beginPath();
        ctx.moveTo(cx - hw, ty + s / 2);
        ctx.lineTo(cx, my);
        ctx.lineTo(cx, my + s);
        ctx.lineTo(cx - hw, my + s / 2);
        ctx.closePath();
        ctx.fill();

        // Right face
        ctx.fillStyle = rightColor;
        ctx.beginPath();
        ctx.moveTo(cx + hw, ty + s / 2);
        ctx.lineTo(cx, my);
        ctx.lineTo(cx, my + s);
        ctx.lineTo(cx + hw, my + s / 2);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
