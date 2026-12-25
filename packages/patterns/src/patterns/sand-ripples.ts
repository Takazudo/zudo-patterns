import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm, darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

// Modulation audit (pgen#2185/pgen#2190): all sliders are modulatable (expose-all).
// Profiles resolve via getModulationProfile heuristic — crestCount → structural
// ("count" needle + int step), flowScale/waviness → smooth, granularity → granularity.
const paramDefs: ParamDef[] = [
  { key: 'crestCount', label: 'Crest Count', type: 'slider', min: 10, max: 80, step: 1, defaultValue: 36 },
  { key: 'flowScale', label: 'Flow Scale', type: 'slider', min: 0.002, max: 0.015, step: 0.001, defaultValue: 0.006 },
  { key: 'waviness', label: 'Waviness', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  // Pattern Granularity Refactor (pgen#2113, B-lin): former global zoom, now per-pattern.
  // default 1 = zoom=1 identity (flowScale*g and numCrests = crestCount*g).
  // Not seed-randomized (granularity: true). Modulatable per pgen#2185 carve-out
  // (profile 'granularity'): EXPENSIVE full-CPU regen per frame; use sparingly.
  granularityParam(),
  // Exposed hidden params (pgen#2461): hardcoded-consts turned into sliders.
  // seedRandomize: false so defaults keep the current look unchanged.
  { key: 'ridgeWidth', label: 'Ridge Width', type: 'slider', min: 0.1, max: 0.6, step: 0.01, defaultValue: 0.32, advanced: true },
  { key: 'forkChance', label: 'Fork Chance', type: 'slider', min: 0, max: 0.8, step: 0.05, defaultValue: 0.25, advanced: true },
  { key: 'sandLighten', label: 'Sand Lighten', type: 'slider', min: 0, max: 0.4, step: 0.01, defaultValue: 0.12, advanced: true },
];

/**
 * Sand Ripples — parallel sine crest lines advected along an fbm-driven flow
 * field, each crest rendered with a light-direction shadow band so the dunes
 * read as raised ridges. Crests occasionally bifurcate into two.
 */
// scheme-mode: semantic — sand ground from bg; crests + shadows from fg pool
export const sandRipples: PatternGenerator = {
  name: 'sand-ripples',
  displayName: 'Sand Ripples',
  description:
    'Wavy crests of wind-blown sand with soft shadows along each ridge, like rippled dunes lit from one side',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Pattern Granularity Refactor (pgen#2113): per-pattern granularity (was options.zoom).
    const granularity = getParam(options, paramDefs, 'granularity');
    const crestCount = getParam(options, paramDefs, 'crestCount');
    const flowScaleBase = getParam(options, paramDefs, 'flowScale');
    const waviness = getParam(options, paramDefs, 'waviness');

    // Flow-field sample coord re-rooted about the canvas center via centeredCoord
    // so the dune field zooms from the center, not the top-left corner. The
    // pixel-space frequency is expressed as a per-minDim baseScale
    // (flowScaleBase * minDim) for the helper. At granularity === 1 we run the
    // ORIGINAL x*flowScale expression verbatim so the default render stays
    // byte-identical (centeredCoord's float32 fround path drifts ~1e-7 off the
    // float64 sample; this pattern has no GPU twin so float32 parity is moot).
    const granularity1 = granularity === 1;
    const flowScale = flowScaleBase * granularity;
    const minDim = Math.min(width, height);
    const flowBaseScale = flowScaleBase * minDim;

    // Warm sand ground beneath the crests.
    const sandLighten = getParam(options, paramDefs, 'sandLighten');
    const sand = lighten(bg, sandLighten);
    ctx.fillStyle = sand;
    ctx.fillRect(0, 0, width, height);

    const crestColor = fgColors[0];
    const shadowColor = darken(fgColors[1 % fgColors.length], 0.5);
    const highlightColor = lighten(crestColor, 0.4);

    const numCrests = Math.max(8, Math.round(crestCount * granularity));
    const spacing = height / numCrests;
    const stepLen = Math.max(2, Math.min(width, height) / 200);
    const steps = Math.ceil((width * 1.6) / stepLen);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Each crest is a polyline traced left→right; its baseline y is perturbed by
    // fbm so neighboring crests stay roughly parallel but wander like dunes.
    const drawCrest = (baseY: number, gen: number): void => {
      if (gen > 1) return; // cap bifurcation depth (bounded recursion)
      let x = -stepLen * 2;
      let y = baseY;
      const pts: { x: number; y: number }[] = [];
      for (let s = 0; s < steps; s++) {
        let sx: number, sy: number;
        if (granularity1) {
          sx = x * flowScale;
          sy = y * flowScale;
        } else {
          const { wx, wy } = centeredCoord(x, y, width, height, minDim, flowBaseScale, granularity);
          sx = wx;
          sy = wy;
        }
        const f = fbm(noise, sx, sy, 3);
        // Flow angle biased toward horizontal so crests run across the canvas.
        const angle = f * Math.PI * waviness;
        x += Math.cos(angle) * stepLen + stepLen * 0.6;
        y += Math.sin(angle) * stepLen + (f * spacing * 0.25 * waviness);
        pts.push({ x, y });
        if (x > width + stepLen * 2) break;
      }
      if (pts.length < 2) return;

      // Light from top-left: shadow offset down-right, highlight up-left.
      const drawOffset = (dy: number, color: string, w: number, alpha: number) => {
        ctx.strokeStyle = withAlpha(color, alpha);
        ctx.lineWidth = w;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y + dy);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y + dy);
        ctx.stroke();
      };

      const ridgeWidth = getParam(options, paramDefs, 'ridgeWidth');
      const crestW = Math.max(1, spacing * ridgeWidth);
      drawOffset(crestW * 0.55, shadowColor, crestW * 0.9, 0.55); // shadow band
      drawOffset(0, crestColor, crestW, 0.9); // crest body
      drawOffset(-crestW * 0.45, highlightColor, crestW * 0.45, 0.7); // lit edge
    };

    const forkChance = getParam(options, paramDefs, 'forkChance');
    for (let i = 0; i < numCrests; i++) {
      const baseY = (i + 0.5) * spacing + (rand() - 0.5) * spacing * 0.4;
      drawCrest(baseY, 0);
      // Occasional bifurcation: spawn a sibling crest nearby (draw rand first).
      const fork = rand();
      const forkOffset = (rand() - 0.5) * spacing;
      if (fork < forkChance) {
        drawCrest(baseY + spacing * 0.5 + forkOffset * 0.3, 1);
      }
    }
  },
};
