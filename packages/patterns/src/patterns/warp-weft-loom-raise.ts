import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'threadCount',
    label: 'Thread Count',
    min: 10,
    max: 30,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'raiseCycles',
    label: 'Raise Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * warp-weft-loom-raise — the cloth being built on a loom: the vertical warp
 * threads stand taut, and the horizontal weft fills in row by row as the beater
 * packs each new pick into place. A weaving front rises up the warp — below it the
 * plain-weave over/under interlacing is complete, at the front the freshly-laid
 * weft pick glows, and above it only the bare warp shows.
 *
 * Motion: the weaving front's vertical position advances an integer number of full
 * passes over the 4s loop, so the build-up wraps seamlessly (t=0 ≡ t=4s). The warp
 * grid is static; rand only shuffles the palette. The raise is time-driven, never
 * PRNG-driven.
 */
// scheme-mode: indexed — warp threads vs weft picks take two fgColors; the rising weaving front lerps toward bg
export const warpWeftLoomRaise: PatternGenerator = {
  name: 'warp-weft-loom-raise',
  displayName: 'Warp Weft Loom Raise',
  description: 'Cloth being built on a loom, the taut vertical warp filling in with horizontal weft row by row as a weaving front rises and the freshly-laid pick glows at the edge',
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
    const threadCount = Math.round(getParam(options, paramDefs, 'threadCount'));
    const raiseCycles = Math.round(getParam(options, paramDefs, 'raiseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const warp = palette[0];
    const weft = palette[1 % palette.length];

    // Granularity scales the thread grid density.
    const cols = Math.max(8, Math.round(threadCount * granularity));
    const cw = width / cols;
    const rows = Math.max(8, Math.round(threadCount * granularity));
    const ch = height / rows;

    const phase = loopPhase(options.timeSec, 4, raiseCycles);
    // Weaving front rises from the bottom (high row) toward the top (low row).
    const front = (1 - (phase / (2 * Math.PI)) % 1) * (rows + 2);

    for (let r = 0; r < rows + 2; r++) {
      for (let c = 0; c < cols + 2; c++) {
        // Plain weave: warp is "up" on alternating cells like a checkerboard.
        const warpUp = (r + c) % 2 === 0;
        const woven = r >= front;
        let c1: string;
        if (woven) {
          c1 = warpUp ? warp : weft;
        } else {
          // Above the front: only the bare standing warp, weft not yet packed in.
          c1 = warpUp ? warp : lerpColor(warp, bg, 0.8);
        }
        // Freshly-laid pick at the weaving front glows.
        const active = Math.max(0, 1 - Math.abs(r - front) / 1.3);
        const out = active > 0 ? lerpColor(c1, bg, 0.6 * active) : c1;
        ctx.fillStyle = out;
        ctx.fillRect(c * cw, r * ch, cw + 0.5, ch + 0.5);
      }
    }
  },
};
