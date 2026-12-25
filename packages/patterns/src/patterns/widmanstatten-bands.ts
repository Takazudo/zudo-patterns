import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  randomizeDefaults,
  getStaticParamKeys,
  darken,
  lighten,
  lerpColor,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Crystallographic orientations: 3 = coarse octahedrite, 4 = fine basketwork.
  {
    type: 'slider',
    key: 'orientations',
    label: 'Orientations',
    min: 3,
    max: 4,
    step: 1,
    defaultValue: 3,
  },
  // Base plate width as a fraction of min(W,H) (jittered log-ish per band so a
  // few plates are fat and many are thin).
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 0.02,
    max: 0.09,
    step: 0.005,
    defaultValue: 0.045,
  },
  // Gap between successive plates in a family, relative to band width.
  {
    type: 'slider',
    key: 'bandGap',
    label: 'Band Gap',
    min: 0.4,
    max: 1.6,
    step: 0.05,
    defaultValue: 0.85,
  },
  // Thickness of the bright taenite rim as a fraction of the plate width.
  {
    type: 'slider',
    key: 'rimThickness',
    label: 'Rim Thickness',
    min: 0.06,
    max: 0.24,
    step: 0.01,
    defaultValue: 0.14,
  },
  // Density of the dark plessite micro-crosshatch showing in the interstices.
  {
    type: 'slider',
    key: 'plessiteDensity',
    label: 'Plessite Density',
    min: 0.3,
    max: 1.5,
    step: 0.1,
    defaultValue: 0.9,
  },
  // Narrower than the canonical 0.2–5 zoom range: past this band the plates
  // either fill the frame as one slab or shrink to a sub-pixel pinstripe where
  // the bright taenite rims can no longer read.
  granularityParam({ min: 0.5, max: 2.3 }),
];

/**
 * Widmanstätten Bands (static) — the etched cut face of an octahedrite iron
 * meteorite.
 *
 * Long straight kamacite plates run in three or four crystallographic
 * orientations and freely SUPERIMPOSE across the whole field into an
 * interlocking basketwork; later families occlude earlier ones in paint order,
 * which is what reads as etched relief. Every plate is rimmed with bright
 * taenite; the triangular interstices expose a fine dark plessite crosshatch
 * laid down first. The kamacite/taenite/plessite tones are synthesised as a
 * guaranteed dark→mid→light ramp from the palette, so the bright rims — the
 * signature — never collapse even on a two-colour scheme.
 */
// scheme-mode: semantic — kamacite plates + taenite rims tone-mapped from fg pool
export const widmanstattenBands: PatternGenerator = {
  name: 'widmanstatten-bands',
  displayName: 'Widmanstätten Bands',
  description:
    'Etched iron-meteorite basketwork of bright-rimmed kamacite plates crossing in three or four orientations over dark plessite',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);

    const orientations = Math.round(getParam(options, paramDefs, 'orientations'));
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const bandGap = getParam(options, paramDefs, 'bandGap');
    const rimThickness = getParam(options, paramDefs, 'rimThickness');
    const plessiteDensity = getParam(options, paramDefs, 'plessiteDensity');
    const granularity = getParam(options, paramDefs, 'granularity');

    const S = Math.min(width, height);
    const cx = width / 2;
    const cy = height / 2;
    const diag = Math.hypot(width, height);
    const L = diag; // half-length of each "infinite" strip

    // Metal tone ramp — always ordered dark(plessite) < mid(kamacite) < light
    // (taenite) regardless of the palette, so the rim-vs-plate contrast that
    // defines the etch survives even a 2-colour scheme where fg hues run out.
    const metalBase = fgColors[0];
    const darkAnchor = darken(metalBase, 0.3);
    const lightAnchor = lighten(metalBase, 0.7);
    const taenite = lightAnchor;
    const plessiteTone = darkAnchor;

    // ── Plessite ground: fine dark micro-crosshatch at ±45°, survives only in
    //    gaps the plates don't later cover. ───────────────────────────────────
    const hatchGap = Math.max(2.5, (S / 130) / plessiteDensity);
    ctx.save();
    ctx.strokeStyle = withAlpha(plessiteTone, 0.55);
    ctx.lineWidth = Math.max(0.6, S * 0.0016);
    ctx.beginPath();
    for (let d = -diag; d < diag * 2; d += hatchGap) {
      // +45° family
      ctx.moveTo(d, 0);
      ctx.lineTo(d + height, height);
      // −45° family
      ctx.moveTo(d, 0);
      ctx.lineTo(d - height, height);
    }
    ctx.stroke();
    ctx.restore();

    // ── Kamacite plate families (painted in sequence so later plates truncate
    //    earlier ones — the etched-relief read). ───────────────────────────────
    const baseAngle = rand() * Math.PI;
    const angleStep = orientations >= 4 ? Math.PI / 4 : Math.PI / 3;

    const wBase = (S * bandWidth) / granularity;
    const BAND_BUDGET = 400;
    let bands = 0;

    for (let f = 0; f < orientations && bands < BAND_BUDGET; f++) {
      const angle = baseAngle + f * angleStep;
      // Hue of this family's kamacite, tone-mapped to a mid value of the ramp.
      const famHue = fgColors[f % fgColors.length];

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);

      // March u across the rotated diagonal extent, laying jittered plates.
      let u = -L;
      while (u < L && bands < BAND_BUDGET) {
        // Log-ish width: cubic bias so a few plates are fat, most are thin.
        const w = wBase * (0.4 + Math.pow(rand(), 3) * 2.6);
        const gap = wBase * bandGap * (0.5 + rand() * 1.0);
        // Per-band kamacite tone: mid of the ramp, nudged by this family's hue
        // and a small per-band lightness jitter.
        const kamacite = lerpColor(
          lerpColor(darkAnchor, lightAnchor, 0.42 + (rand() - 0.5) * 0.12),
          famHue,
          0.28,
        );
        const rim = Math.max(0.6, w * rimThickness);

        ctx.fillStyle = kamacite;
        ctx.fillRect(-L, u, 2 * L, w);
        // Bright taenite rims along both edges of the plate.
        ctx.fillStyle = taenite;
        ctx.fillRect(-L, u, 2 * L, rim);
        ctx.fillRect(-L, u + w - rim, 2 * L, rim);

        u += w + gap;
        bands++;
      }
      ctx.restore();
    }

    // ── Directional sheen so the cut face reads as polished metal ────────────
    const sheen = ctx.createLinearGradient(0, 0, width, height);
    sheen.addColorStop(0, withAlpha(lightAnchor, 0.16));
    sheen.addColorStop(0.5, withAlpha(lightAnchor, 0));
    sheen.addColorStop(1, withAlpha(darkAnchor, 0.16));
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, width, height);
  },
};
