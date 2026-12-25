import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

/**
 * The Kelvin half-angle. In deep water the group velocity is half the phase
 * velocity, which fixes the wake's opening angle at asin(1/3) ~= 19.47deg —
 * independent of hull speed. This constant and the r = d/3 radius rule below are
 * the same fact stated twice; changing one without the other breaks the tangency
 * that produces the wedge.
 */
const KELVIN_HALF_ANGLE = Math.asin(1 / 3);

/** Workload cap — crests stroked per wake. */
const MAX_CRESTS = 60;

/** Workload cap — wake sources per canvas. */
const MAX_SOURCES = 6;

const paramDefs: ParamDef[] = [
  {
    // A fleet, never a lone hull: a single wake leaves most of the canvas empty
    // and reads as one diagram rather than a field.
    key: 'sourceCount',
    label: 'Wake Count',
    type: 'slider',
    min: 3,
    max: MAX_SOURCES,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'wavelength',
    label: 'Crest Wavelength',
    type: 'slider',
    min: 0.05,
    max: 0.12,
    step: 0.002,
    defaultValue: 0.075,
  },
  {
    key: 'headingSpread',
    label: 'Heading Spread',
    type: 'slider',
    min: 0,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.18,
  },
  {
    key: 'wakeLength',
    label: 'Wake Length',
    type: 'slider',
    min: 0.6,
    max: 2.4,
    step: 0.05,
    defaultValue: 1.5,
  },
  {
    key: 'crestWeight',
    label: 'Crest Weight',
    type: 'slider',
    min: 0.1,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    key: 'crestFade',
    label: 'Crest Fade',
    type: 'slider',
    min: 0,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    // Scaled by the wavelength, so this is a fraction of a crest spacing. The
    // wake's edge really is a caustic and reads brighter, but much past ~0.18 it
    // stops being a cusp line and becomes a cartoon outline around the wedge.
    key: 'rimWeight',
    label: 'Cusp Line Weight',
    type: 'slider',
    min: 0,
    max: 0.18,
    step: 0.005,
    defaultValue: 0.09,
  },
  {
    // Crests per palette step. 1 gives the raw fg[(k + source) % n] cycle — one
    // hue per crest, which reads as a rainbow barcode rather than water; higher
    // values group crests into broad tonal bands across the wake.
    key: 'colorCycle',
    label: 'Crests per Colour',
    type: 'slider',
    min: 1,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  // Granularity divides the crest wavelength: higher granularity = shorter, more
  // tightly packed crests per wake. Crest count rescales with it so the wake
  // keeps its length (up to the MAX_CRESTS cap). The sources themselves do not
  // move, so there is no top-left zoom to re-root.
  granularityParam({ label: 'Crest Granularity' }),
];

/**
 * Kelvin Wake Wedges — the V a boat drags behind it.
 *
 * Each source trails a hard-edged wedge packed with curved transverse crests
 * that bunch and cusp along the rim into herringbone feathering, with nothing
 * outside the wedge at all. A scattered fleet of wakes overlaps into a field.
 *
 * The geometry does the work. When the hull emitted crest k it sat at
 * Q_k = P - (k*lambda)*u, and that crest has since expanded to radius
 * r_k = (k*lambda)/3 — one third of the distance travelled, because in deep
 * water the group velocity is half the phase velocity. Since r_k/|P - Q_k| = 1/3
 * for EVERY k, every crest circle is internally tangent to the same pair of rays
 * at +/-asin(1/3) from the heading. So the wedge is not drawn around the crests:
 * it is the envelope the crests themselves generate, the rim cusps are the
 * tangency points piling up, and the feathering falls out for free.
 *
 * This is the envelope, not the source field — which is what separates it from
 * doppler-ripples: there the complete circles are stroked and fill the frame,
 * here the r = d/3 tangency locks them into a triangular silhouette with
 * literally nothing outside it.
 */
// scheme-mode: semantic — open water from bg, crests cycled through the fg pool
export const kelvinWakeWedges: PatternGenerator = {
  name: 'kelvin-wake-wedges',
  displayName: 'Kelvin Wake Wedges',
  description:
    'A fleet of boat wakes: every crest circle expands to exactly one third of the distance the hull has run, locking them all tangent to one 39-degree V — hard-edged wedges of transverse arcs cusping into herringbone rims over open water.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);

    const sourceCount = Math.max(1, Math.round(getParam(options, paramDefs, 'sourceCount')));
    const wavelengthFrac = getParam(options, paramDefs, 'wavelength');
    const headingSpread = getParam(options, paramDefs, 'headingSpread');
    const wakeLength = getParam(options, paramDefs, 'wakeLength');
    const crestWeight = getParam(options, paramDefs, 'crestWeight');
    const crestFade = getParam(options, paramDefs, 'crestFade');
    const rimWeight = getParam(options, paramDefs, 'rimWeight');
    const colorCycle = Math.max(1, Math.round(getParam(options, paramDefs, 'colorCycle')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const diag = Math.hypot(width, height);
    const canvasScale = Math.max(width, height);
    // Granularity shortens the crest wavelength: finer, more crowded crests.
    const lambda = Math.max(2, (wavelengthFrac * canvasScale) / granularity);

    // Shared fleet heading, each hull deviating within the spread.
    const heading0 = rand() * Math.PI * 2;
    const paletteRot = Math.floor(rand() * fgColors.length);

    // Hulls are laid out in the FLEET'S OWN frame, not on a canvas-aligned grid.
    // A wake trails backward from its hull, so hulls scattered over the raw
    // canvas send most of their wake straight off-frame and leave the picture
    // empty. Spreading them across the beam (perpendicular to the heading) and
    // biasing them downstream along it parks each apex on-canvas with its wedge
    // sweeping back through the frame.
    const cxw = width / 2;
    const cyw = height / 2;
    const u0x = Math.cos(heading0);
    const u0y = Math.sin(heading0);

    // Distance from canvas centre to the edge along a direction.
    const edgeDist = (dx: number, dy: number): number =>
      Math.min(
        Math.abs(dx) > 1e-9 ? width / 2 / Math.abs(dx) : Infinity,
        Math.abs(dy) > 1e-9 ? height / 2 / Math.abs(dy) : Infinity,
      );
    // Beam half-width. Kept strictly inside the canvas so the along-axis below
    // always has a non-empty span to clip against.
    const crossSpan = edgeDist(-u0y, u0x) * 0.86;
    const margin = Math.min(width, height) * 0.04;

    type Source = { x: number; y: number; phi: number; along: number };
    const sources: Source[] = [];
    for (let i = 0; i < sourceCount; i++) {
      const jCross = rand();
      const jAlong = rand();
      const dev = rand();
      const phi = heading0 + (dev * 2 - 1) * headingSpread;
      // Even spread across the beam, jittered so the fleet never looks ranked.
      const crossT = (i + 0.5) / sourceCount - 0.5;
      const cross = Math.max(
        -crossSpan,
        Math.min(crossSpan, (crossT * 1.7 + (jCross - 0.5) * 0.3) * crossSpan * 1.16),
      );

      // Slab-clip the hull's along-axis against the canvas to get the span that
      // is genuinely inside. The along and cross extents are INDEPENDENT
      // centre-to-edge maxima, so at an oblique heading a large fraction of both
      // walks out of the rectangle diagonally — clipping the actual line is what
      // makes the on-canvas guarantee true rather than merely intended.
      const bx = cxw - cross * u0y;
      const by = cyw + cross * u0x;
      let tLo = -Infinity;
      let tHi = Infinity;
      if (Math.abs(u0x) > 1e-9) {
        const t1 = (margin - bx) / u0x;
        const t2 = (width - margin - bx) / u0x;
        tLo = Math.max(tLo, Math.min(t1, t2));
        tHi = Math.min(tHi, Math.max(t1, t2));
      }
      if (Math.abs(u0y) > 1e-9) {
        const t1 = (margin - by) / u0y;
        const t2 = (height - margin - by) / u0y;
        tLo = Math.max(tLo, Math.min(t1, t2));
        tHi = Math.min(tHi, Math.max(t1, t2));
      }
      // Downstream bias: water ahead of a hull is undisturbed, so parking the
      // fleet forward drops most of that empty band off-frame.
      const along = tLo <= tHi ? tLo + (0.55 + 0.4 * jAlong) * (tHi - tLo) : 0;
      const x = bx + along * u0x;
      const y = by + along * u0y;
      // Position along the fleet heading — the painter's-algorithm key.
      sources.push({ x, y, phi, along: x * Math.cos(phi) + y * Math.sin(phi) });
    }

    // Back-to-front along the heading, so a leading hull's wake layers over the
    // hulls trailing it.
    sources.sort((a, b) => a.along - b.along);

    // Crest count follows the wake length, capped. Note the cap is what bounds
    // the workload: at high granularity lambda shrinks and the wake shortens
    // rather than the stroke count growing.
    const crests = Math.min(MAX_CRESTS, Math.max(4, Math.ceil((wakeLength * diag) / lambda)));
    const rimReach = diag * 1.5;

    const cosHalf = Math.cos(KELVIN_HALF_ANGLE);
    const sinHalf = Math.sin(KELVIN_HALF_ANGLE);

    for (let s = 0; s < sources.length; s++) {
      const src = sources[s];
      const ux = Math.cos(src.phi);
      const uy = Math.sin(src.phi);

      // The two rim rays: the heading rotated by +/-19.47deg, run BACKWARD from
      // the hull. Every crest circle below is tangent to both.
      const lx = src.x - rimReach * (ux * cosHalf - uy * sinHalf);
      const ly = src.y - rimReach * (ux * sinHalf + uy * cosHalf);
      const rx = src.x - rimReach * (ux * cosHalf + uy * sinHalf);
      const ry = src.y - rimReach * (-ux * sinHalf + uy * cosHalf);

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(src.x, src.y);
      ctx.lineTo(lx, ly);
      ctx.lineTo(rx, ry);
      ctx.closePath();
      ctx.clip();

      ctx.lineCap = 'round';
      for (let k = 1; k <= crests; k++) {
        const travelled = k * lambda;
        // Where the hull sat when it emitted this crest...
        const qx = src.x - travelled * ux;
        const qy = src.y - travelled * uy;
        // ...and how far that crest has since spread. The 1/3 is the tangency.
        const r = travelled / 3;

        // Skip crests whose ring cannot touch the canvas.
        const nearest = Math.hypot(qx - width / 2, qy - height / 2) - r;
        if (nearest > diag) continue;

        const t = k / crests;
        const band = Math.floor(k / colorCycle) + s + paletteRot;
        ctx.strokeStyle = fgColors[band % fgColors.length];
        ctx.lineWidth = Math.max(0.8, lambda * crestWeight * (1 - t * 0.5));
        ctx.globalAlpha = Math.min(1, 1 - crestFade * t);
        ctx.beginPath();
        ctx.arc(qx, qy, r, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();

      // The cusp line — where all those tangencies pile up.
      if (rimWeight > 0) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = fgColors[paletteRot % fgColors.length];
        ctx.lineWidth = Math.max(0.8, lambda * rimWeight);
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.lineTo(src.x, src.y);
        ctx.lineTo(rx, ry);
        ctx.stroke();
      }
    }

    ctx.globalAlpha = 1;
  },
};
