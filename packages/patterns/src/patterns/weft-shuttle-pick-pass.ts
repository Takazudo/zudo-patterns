import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'picksPerLoop',
    label: 'Picks Per Loop',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'passCycles',
    label: 'Pass Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * weft-shuttle-pick-pass — a loom shuttle flying back and forth across the warp,
 * laying one weft pick per traverse. The shuttle's horizontal position tracks a
 * boustrophedon path (left→right on one pick, right→left on the next); the cell it
 * is currently over glows as the just-thrown weft, and a short comet trail of
 * recently-laid weft fades behind it down the current row.
 *
 * Motion: the shuttle completes an integer number of full down-the-cloth passes
 * over the 4s loop, so its position and trail return to the start at t=4s
 * (seamless). The weave grid is static; rand only shuffles the palette. The pass
 * is time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — warp-up vs weft-up cells take two fgColors; the travelling shuttle + trail lerp toward bg
export const weftShuttlePickPass: PatternGenerator = {
  name: 'weft-shuttle-pick-pass',
  displayName: 'Weft Shuttle Pick Pass',
  description: 'A loom shuttle flying back and forth across the warp laying one weft pick per traverse, the cell under it glowing with a fading comet trail of freshly-thrown weft behind',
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
    const picksPerLoop = Math.round(getParam(options, paramDefs, 'picksPerLoop'));
    const passCycles = Math.round(getParam(options, paramDefs, 'passCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const warp = palette[0];
    const weft = palette[1 % palette.length];

    // Granularity scales the weave grid density.
    const cols = Math.max(8, Math.round(20 * granularity));
    const cw = width / cols;
    const rows = Math.max(picksPerLoop, Math.round(20 * granularity));
    const ch = height / rows;

    const phase = loopPhase(options.timeSec, 4, passCycles);
    // Continuous progress 0..picksPerLoop over the loop — one pick per integer step.
    const prog = (phase / (2 * Math.PI)) * picksPerLoop;
    const pickIdx = Math.floor(prog);
    const pickFrac = prog - pickIdx;
    // Which row is the shuttle on, mapped across the cloth and wrapped.
    const activeRow = (pickIdx % rows);
    // Boustrophedon: even picks go left→right, odd picks right→left.
    const leftToRight = pickIdx % 2 === 0;
    const shuttleU = leftToRight ? pickFrac : 1 - pickFrac;
    const shuttleX = shuttleU * width;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols + 1; c++) {
        // Plain weave over/under base.
        const warpUp = (r + c) % 2 === 0;
        let col1 = warpUp ? warp : weft;
        if (r === activeRow) {
          const cellCenter = (c + 0.5) * cw;
          // Comet trail: behind the shuttle along its travel direction.
          const behind = leftToRight ? shuttleX - cellCenter : cellCenter - shuttleX;
          if (behind >= 0) {
            const trail = Math.max(0, 1 - behind / (width * 0.4));
            col1 = lerpColor(col1, bg, 0.7 * trail * trail);
          }
          // Bright head right at the shuttle position.
          const head = Math.max(0, 1 - Math.abs(cellCenter - shuttleX) / (cw * 1.5));
          if (head > 0) col1 = lerpColor(col1, bg, 0.85 * head);
        }
        ctx.fillStyle = col1;
        ctx.fillRect(c * cw, r * ch, cw + 0.5, ch + 0.5);
      }
    }
  },
};
