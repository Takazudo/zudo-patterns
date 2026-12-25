import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // B-type granularity: scales the step size (higher = bigger / fewer steps).
  { type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true },
  // Steps along one stair flight before it wraps (the impossible loop length).
  { type: 'slider', key: 'stepsPerFlight', label: 'Steps Per Flight', min: 4, max: 16, step: 1, defaultValue: 8 },
  // Vertical rise of each riser as a fraction of tread depth — the ascent cue.
  { type: 'slider', key: 'riserRatio', label: 'Riser Ratio', min: 0.3, max: 1.4, step: 0.05, defaultValue: 0.7 },
  // How much each riser face darkens vs. its tread top — depth shading.
  { type: 'slider', key: 'faceDarken', label: 'Riser Darken', min: 0.1, max: 0.7, step: 0.05, defaultValue: 0.4 },
  // Brightness lift of each tread top — the lit upward surface.
  { type: 'slider', key: 'treadLighten', label: 'Tread Lighten', min: 0, max: 0.5, step: 0.05, defaultValue: 0.2 },
];

/**
 * Impossible Steps — a flat Penrose-staircase tiling. Diagonal flights of
 * stepped treads + risers march up-and-to-the-right; each flight's steps rise
 * by a constant amount, then the row above is shifted by exactly one step so
 * the treads connect into a continuous, never-ending ascending/descending loop
 * (the Penrose paradox read as a 2.5D parallelogram-stair lattice). Each step is
 * a lit tread-top plus a darker riser face. Deliberately NOT a cube/voxel field
 * — it is a flat stepped staircase surface, distinct from `impossible-cube-field`.
 */
// scheme-mode: semantic — bg + per-flight stair color (tread lit, riser darkened)
export const impossibleSteps: PatternGenerator = {
  name: 'impossible-steps',
  displayName: 'Impossible Steps',
  description: 'A flat Penrose staircase: stepped treads and risers looping into a never-ending ascending stair, shaded for depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const stepsPerFlight = Math.max(4, Math.round(getParam(options, paramDefs, 'stepsPerFlight')));
    const riserRatio = getParam(options, paramDefs, 'riserRatio');
    const faceDarken = getParam(options, paramDefs, 'faceDarken');
    const treadLighten = getParam(options, paramDefs, 'treadLighten');

    // tread depth (horizontal run of one step) driven by granularity.
    const tread = (Math.max(width, height) / (stepsPerFlight * 2.2)) / granularity;
    const riser = tread * riserRatio;
    // One step advances +tread in x and −riser in y (rising to the right).
    // The flight as a whole also drifts down by tread per step to keep the
    // parallelogram stair-band marching across the canvas.
    const bandDrop = tread; // vertical pitch between stacked flights

    const colorBase = Math.floor(rand() * fgColors.length);

    // Vertical bands of staircase flights. Each band is one diagonal flight.
    const bandPitch = bandDrop + riser; // how far down successive flights repeat
    const bands = Math.ceil((height + width) / bandPitch) + 6;
    // Steps needed to cross the full width plus margin.
    const stepsAcross = Math.ceil(width / tread) + stepsPerFlight + 6;

    // Anchor the lattice phase about the canvas center.
    const { ox } = centeredGridOrigin(width, height, tread);
    const { oy } = centeredGridOrigin(width, height, bandPitch);

    for (let b = -3; b < bands; b++) {
      // Each band offsets one step (the Penrose shift) so treads chain across flights.
      const flightColor = fgColors[wrapIndex(colorBase + b, fgColors.length)];
      const treadColor = lighten(flightColor, treadLighten);
      const riserColor = darken(flightColor, faceDarken);

      const baseY = b * bandPitch + oy;
      const baseX = -stepsPerFlight * tread + ox;

      for (let s = -3; s < stepsAcross; s++) {
        // Step s within the marching flight.
        const x = baseX + s * tread;
        // Within each flight the steps descend by `riser` per tread; after
        // `stepsPerFlight` steps the flight resets up by the full flight rise,
        // so the treads chain across flights into a never-ending Penrose loop.
        const phase = ((s % stepsPerFlight) + stepsPerFlight) % stepsPerFlight;
        const y = baseY + phase * riser;

        if (x < -tread * 2 || x > width + tread * 2) continue;
        if (y < -height - tread * 2 || y > height * 2 + tread * 2) continue;

        // Riser face (vertical front of the step) — darker.
        ctx.fillStyle = riserColor;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + tread, y);
        ctx.lineTo(x + tread, y + riser + bandDrop);
        ctx.lineTo(x, y + riser + bandDrop);
        ctx.closePath();
        ctx.fill();

        // Tread top (the walkable surface, drawn as a slanted parallelogram) — lit.
        ctx.fillStyle = treadColor;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + tread, y);
        ctx.lineTo(x + tread + tread * 0.5, y - riser);
        ctx.lineTo(x + tread * 0.5, y - riser);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
