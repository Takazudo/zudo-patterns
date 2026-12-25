import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tumbleCycles',
    label: 'Tumble Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'travelSkew',
    label: 'Travel Skew',
    min: 0,
    max: 2,
    step: 0.1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * cube-illusion-tumble — the classic isometric tumbling-blocks tessellation, but
 * the three face tones rotate through the palette over time so each cube appears
 * to spin/tumble in place. A diagonal travel offset staggers the rotation cell to
 * cell, so the tumble sweeps across the field like a Necker-cube wave. Distinct
 * from the static `cube-illusion` (fixed face tones) and from `impossible-cube-field`.
 *
 * Motion: a continuous phase advances the face-color rotation; phase completes
 * whole cycles over the 4s loop so t=0 ≡ t=4s (seamless). The per-cube diagonal
 * offset means t=0 and t=2 differ spatially (rotation front at different cells),
 * so the half-loop frames never coincide.
 */
// scheme-mode: semantic — three contrasting fgColors fill top/left/right faces, rotating over time
export const cubeIllusionTumble: PatternGenerator = {
  name: 'cube-illusion-tumble',
  displayName: 'Cube Illusion Tumble',
  description: 'An isometric tumbling-blocks tessellation whose three face tones rotate through the palette, the spin sweeping diagonally so the cubes seem to tumble in a wave',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const tumbleCycles = Math.round(getParam(options, paramDefs, 'tumbleCycles'));
    const travelSkew = getParam(options, paramDefs, 'travelSkew');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, tumbleCycles);

    const s = Math.max(8, Math.min(width, height) / (7 * granularity));
    const sw = s * Math.sqrt(3); // horizontal span of one cube
    const sh = s * 1.5;          // vertical span of one cube

    // Anchor the iso lattice about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, sw);
    const { oy } = centeredGridOrigin(width, height, sh);

    const cols = Math.ceil(width / sw) + 4;
    const rows = Math.ceil(height / sh) + 4;

    const palette = fgColors.length > 0 ? fgColors : [bg, bg, bg];
    const n = palette.length;
    // Smoothly rotate which palette index lands on each face: integer base + frac blend.
    const faceColor = (slot: number, rot: number): string => {
      const f = slot + rot;
      const lo = Math.floor(f);
      const frac = f - lo;
      return lerpColor(
        palette[((lo % n) + n) % n],
        palette[(((lo + 1) % n) + n) % n],
        frac,
      );
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const isEven = (row & 1) === 0;
        const cubeCx = col * sw + (isEven ? 0 : sw / 2) + ox;
        const cubeCy = row * sh + oy;
        if (cubeCx < -sw * 2 || cubeCx > width + sw * 2 || cubeCy < -sh * 2 || cubeCy > height + sh * 2) continue;

        // Diagonal travel: each cube's color rotation lags by its grid position.
        const rot = (phase + (col + row) * 0.5 * travelSkew) / (2 * Math.PI) * n;
        const topColor = faceColor(0, rot);
        const leftColor = faceColor(1, rot);
        const rightColor = faceColor(2, rot);

        const hw = sw / 2;
        const ty = cubeCy - s;
        const my = cubeCy;

        // Top face
        ctx.fillStyle = topColor;
        ctx.beginPath();
        ctx.moveTo(cubeCx, ty);
        ctx.lineTo(cubeCx + hw, ty + s / 2);
        ctx.lineTo(cubeCx, my);
        ctx.lineTo(cubeCx - hw, ty + s / 2);
        ctx.closePath();
        ctx.fill();

        // Left face
        ctx.fillStyle = leftColor;
        ctx.beginPath();
        ctx.moveTo(cubeCx - hw, ty + s / 2);
        ctx.lineTo(cubeCx, my);
        ctx.lineTo(cubeCx, my + s);
        ctx.lineTo(cubeCx - hw, my + s / 2);
        ctx.closePath();
        ctx.fill();

        // Right face
        ctx.fillStyle = rightColor;
        ctx.beginPath();
        ctx.moveTo(cubeCx + hw, ty + s / 2);
        ctx.lineTo(cubeCx, my);
        ctx.lineTo(cubeCx, my + s);
        ctx.lineTo(cubeCx + hw, my + s / 2);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
