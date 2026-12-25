import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { darken, getParam, getStaticParamKeys, hexToRgb, lerpColor, lighten, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, reliefShadow, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;

/**
 * drawSubstrate runs once for the ground and three more times per bead (real image +
 * two dispersion fringes), each inside a clip. 400 beads x 3 = 1200 substrate passes,
 * so the substrate stays cheap and every pass is culled to the region it can reach.
 */
const MAX_LENSLETS = 400;

const paramDefs: ParamDef[] = [
  // Every slider is seed-randomized across its FULL range (pgen#3468), so these bounds — not
  // the defaults — decide what the pattern looks like. Beads are capped low on purpose:
  // the deliverable is a per-bead comparison of inverted print against upright print, and
  // below roughly 18px of radius there is not enough print inside a bead to compare.
  { type: 'slider', key: 'lensAcross', label: 'Beads Across', min: 3, max: 7, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'beadFill', label: 'Bead Fill', min: 0.5, max: 0.95, step: 0.01, defaultValue: 0.78 },
  // Past the focal length a thin lens forms a REAL image: inverted and magnified.
  // Below 1 there would be no magnification to see and the inversion would read as a
  // plain rotation, so the useful band is the one real bead optics actually lands in.
  { type: 'slider', key: 'magnification', label: 'Magnification', min: 1.3, max: 2.2, step: 0.05, defaultValue: 1.7 },
  {
    type: 'select',
    key: 'substrate',
    label: 'Printed Substrate',
    options: [
      { value: 0, label: 'Graded Stripes' },
      { value: 1, label: 'Ticked Check' },
      { value: 2, label: 'Ruled Ticks' },
    ],
    defaultValue: 0,
  },
  {
    type: 'select',
    key: 'lattice',
    label: 'Bead Lattice',
    options: [
      { value: 0, label: 'Square' },
      { value: 1, label: 'Hex' },
    ],
    defaultValue: 1,
  },
  // Pitch is a fraction of bead radius, so the count of print periods visible inside a
  // bead stays constant as beads resize. Above ~0.4 a bead holds barely one period and
  // there is nothing to see the inversion in.
  { type: 'slider', key: 'substratePitch', label: 'Print Pitch', min: 0.14, max: 0.4, step: 0.01, defaultValue: 0.26 },
  { type: 'slider', key: 'substrateAngle', label: 'Print Angle', min: 0, max: 180, step: 1, defaultValue: 32 },
  { type: 'slider', key: 'lightAngle', label: 'Light Angle', min: 0, max: 360, step: 1, defaultValue: 305 },
  { type: 'slider', key: 'lensJitter', label: 'Bead Jitter', min: 0, max: 0.25, step: 0.01, defaultValue: 0.05 },
  { type: 'slider', key: 'radiusVary', label: 'Bead Size Variation', min: 0, max: 0.3, step: 0.01, defaultValue: 0.08 },
  { type: 'slider', key: 'fringeStrength', label: 'Dispersion Fringe', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'rimStrength', label: 'Fresnel Rim', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'glintStrength', label: 'Specular Glint', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'shadowStrength', label: 'Contact Shadow', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  // Narrower than the canonical 0.2–5, for the same reason the bead count is: granularity
  // is itself seed-randomized (pgen#3474) and divides the bead pitch, so the canonical range
  // would hand many seeds a field of 6px beads with no readable image inside. 0.6–1.8
  // still swings bead size 3x.
  granularityParam({ min: 0.6, max: 1.8 }),
];

interface SubstrateConfig {
  kind: number;
  pitch: number;
  angle: number;
  ground: string;
  ink: string;
  accent: string;
  /** ink -> ground, precomputed: the ramp is redrawn ~1200x, hex parsing per band is not free. */
  rampColors: string[];
}

/**
 * Paint the printed substrate over the circular region `(rcx, rcy, rr)` given in
 * substrate space.
 *
 * Pure — consumes no rand() — so the ground pass and every in-lens pass paint the
 * identical page. That is the whole contract: the beads must show the SAME print the
 * ground shows, or the inside/outside comparison means nothing.
 *
 * Every variant is deliberately ASYMMETRIC under a 180 degree rotation. A plain
 * periodic stripe field is not: rotating it half a turn yields the same field merely
 * translated, so the real-image inversion would be invisible and only the magnification
 * would read. The sawtooth ramp / corner tick / one-sided ticks are what make the
 * inversion legible.
 *
 * `tint` non-null selects the ink-only pass used for the dispersion fringes: no ground
 * fill, and each inked shape drawn exactly once in `tint` so the caller's globalAlpha
 * does not compound.
 */
function drawSubstrate(
  ctx: CanvasRenderingContext2D,
  cfg: SubstrateConfig,
  rcx: number,
  rcy: number,
  rr: number,
  tint: string | null,
): void {
  ctx.save();
  ctx.rotate(cfg.angle);

  // The region is a CIRCLE, and circles are rotation-invariant, so it stays a circle in
  // the rotated frame — only its centre moves, by R(-angle).
  const cos = Math.cos(cfg.angle);
  const sin = Math.sin(cfg.angle);
  const qx = rcx * cos + rcy * sin;
  const qy = -rcx * sin + rcy * cos;
  const x0 = qx - rr;
  const x1 = qx + rr;
  const y0 = qy - rr;
  const y1 = qy + rr;
  const w = x1 - x0;
  const h = y1 - y0;

  if (tint === null) {
    ctx.fillStyle = cfg.ground;
    ctx.fillRect(x0, y0, w, h);
  }

  const p = cfg.pitch;
  const kx0 = Math.floor(x0 / p) - 1;
  const kx1 = Math.ceil(x1 / p) + 1;
  const ky0 = Math.floor(y0 / p) - 1;
  const ky1 = Math.ceil(y1 / p) + 1;

  if (cfg.kind === 0) {
    // Graded stripes: a solid bar with a hard edge, a tail fading to paper, then a gap —
    // a comet that points one way. Half a turn points it the other way.
    const solid = p * 0.25;
    const tail = p * 0.35;
    const bands = cfg.rampColors.length;
    const dx = tail / bands;
    for (let k = kx0; k <= kx1; k++) {
      const bx = k * p;
      if (tint !== null) {
        ctx.fillStyle = tint;
        ctx.fillRect(bx, y0, solid + tail, h);
        continue;
      }
      ctx.fillStyle = cfg.ink;
      ctx.fillRect(bx, y0, solid + 0.6, h);
      for (let j = 0; j < bands; j++) {
        ctx.fillStyle = cfg.rampColors[j];
        // +0.6 overlap: adjacent bands must not leave an anti-aliased seam.
        ctx.fillRect(bx + solid + j * dx, y0, dx + 0.6, h);
      }
    }
  } else if (cfg.kind === 1) {
    // Ticked check: every inked square carries a tick in ONE corner. Half a turn moves
    // it to the opposite corner.
    for (let gy = ky0; gy <= ky1; gy++) {
      for (let gx = kx0; gx <= kx1; gx++) {
        if (((gx + gy) & 1) !== 0) continue;
        const cx = gx * p;
        const cy = gy * p;
        ctx.fillStyle = tint ?? cfg.ink;
        ctx.fillRect(cx, cy, p + 0.6, p + 0.6);
        if (tint === null) {
          ctx.fillStyle = cfg.accent;
          ctx.beginPath();
          ctx.moveTo(cx + p, cy + p * 0.42);
          ctx.lineTo(cx + p, cy + p);
          ctx.lineTo(cx + p * 0.42, cy + p);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  } else {
    // Ruled ticks: ticks hang BELOW each rule only. Half a turn hangs them above.
    const lw = Math.max(0.6, p * 0.1);
    ctx.fillStyle = tint ?? cfg.accent;
    for (let gx = kx0; gx <= kx1; gx++) {
      ctx.fillRect(gx * p - lw * 0.3, y0, lw * 0.6, h);
    }
    ctx.fillStyle = tint ?? cfg.ink;
    for (let gy = ky0; gy <= ky1; gy++) {
      ctx.fillRect(x0, gy * p - lw / 2, w, lw);
      for (let gx = kx0; gx <= kx1; gx++) {
        // Offset half a pitch so the ticks sit between the verticals rather than
        // hiding inside them.
        ctx.fillRect((gx + 0.5) * p - lw / 2, gy * p, lw, p * 0.34);
      }
    }
  }

  ctx.restore();
}

function luma(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Lenslet Inversion Array — a grid of glass beads resting on a printed page.
 *
 * Each bead sits beyond its focal length, so it forms a REAL image: the print seen
 * through the glass runs BACKWARDS and magnified against the print running between the
 * beads. Every bead carries a Fresnel rim on its far side, a specular glint toward the
 * light, a thin chromatic dispersion fringe, and a contact shadow.
 *
 * The signature is checkable rather than decorative: the texture inside a bead is
 * inverted relative to the texture outside it. Every substrate is therefore chiral —
 * a symmetric print would hide the inversion entirely (see drawSubstrate).
 */
// scheme-mode: semantic — bg is the paper; print, optics and glints from the fg pool
export const lensletInversionArray: PatternGenerator = {
  name: 'lenslet-inversion-array',
  displayName: 'Lenslet Inversion Array',
  description:
    'Glass beads on a printed page, each forming a real image so the print inside every bead runs backwards and magnified against the print between them',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const lensAcross = Math.round(getParam(options, paramDefs, 'lensAcross'));
    const beadFill = getParam(options, paramDefs, 'beadFill');
    const magnification = getParam(options, paramDefs, 'magnification');
    const substrateKind = Math.round(getParam(options, paramDefs, 'substrate'));
    const lattice = Math.round(getParam(options, paramDefs, 'lattice'));
    const pitchRatio = getParam(options, paramDefs, 'substratePitch');
    const substrateAngle = (getParam(options, paramDefs, 'substrateAngle') * Math.PI) / 180;
    const lightAngle = (getParam(options, paramDefs, 'lightAngle') * Math.PI) / 180;
    const lensJitter = getParam(options, paramDefs, 'lensJitter');
    const radiusVary = getParam(options, paramDefs, 'radiusVary');
    const fringeStrength = getParam(options, paramDefs, 'fringeStrength');
    const rimStrength = getParam(options, paramDefs, 'rimStrength');
    const glintStrength = getParam(options, paramDefs, 'glintStrength');
    const shadowStrength = getParam(options, paramDefs, 'shadowStrength');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Ink is picked for LUMINANCE CONTRAST against the paper, not darkness — on a dark
    // scheme the print has to be the light one or the page reads blank.
    const byContrast = [...fgColors].sort(
      (a, b) => Math.abs(luma(b) - luma(bg)) - Math.abs(luma(a) - luma(bg)),
    );
    const ink = byContrast[0];
    // A two-colour scheme leaves exactly ONE foreground (palettes are variable-length —
    // see two-color-render.test.ts), so byContrast[1] would BE ink: the check's corner
    // tick would be painted on an ink square in ink, vanishing, and the substrate would
    // collapse to a 180-degree-symmetric checkerboard that hides the inversion entirely.
    // Half-way to the paper is distinct from both the ink it sits on and the paper.
    const accent = byContrast.length > 1 ? byContrast[1] : lerpColor(ink, bg, 0.45);
    const byLuma = [...fgColors].sort((a, b) => luma(a) - luma(b));
    // A specular highlight takes the colour of the light source, not the object.
    const glintColor = lighten(byLuma[byLuma.length - 1], 0.7);
    // Every real bead also shows a DARK refraction ring where rays bend hardest at the
    // edge — and on light paper that ring, not the bright Fresnel arc, is what actually
    // circumscribes the bead. Picked against the paper so a bead reads on any scheme:
    // near-white specular on near-white paper is invisible.
    const paperIsLight = luma(bg) > 128;
    const edgeColor = paperIsLight
      ? darken(byLuma[0], 0.25)
      : lighten(byLuma[byLuma.length - 1], 0.5);
    // Warmest and coolest available, by red-minus-blue — the two ends of the dispersion.
    const byWarmth = [...fgColors].sort((a, b) => {
      const [ar, , ab] = hexToRgb(a);
      const [br, , bb] = hexToRgb(b);
      return br - bb - (ar - ab);
    });
    const warmTint = byWarmth[0];
    const coolTint = byWarmth[byWarmth.length - 1];
    // reliefShadow guarantees a visible delta from bg even on a near-black scheme, where
    // there is no headroom left to simply darken.
    const shadowColor = reliefShadow(bg, 0.4);

    const minDim = Math.min(width, height);
    const rowFactor = lattice === 1 ? Math.sqrt(3) / 2 : 1;
    // Granularity divides the bead pitch, so higher means more and smaller beads —
    // matching every other tiling pattern in the library.
    let spacing = Math.max(6, minDim / lensAcross / granularity);
    for (;;) {
      const c = Math.ceil(width / spacing) + 3;
      const r = Math.ceil(height / (spacing * rowFactor)) + 3;
      if (c * r <= MAX_LENSLETS) break;
      spacing *= 1.08;
    }
    const rowStep = spacing * rowFactor;
    const baseR = (spacing * beadFill) / 2;

    const cfg: SubstrateConfig = {
      kind: substrateKind,
      pitch: Math.max(2, baseR * pitchRatio),
      angle: substrateAngle,
      ground: bg,
      ink,
      accent,
      rampColors: Array.from({ length: 6 }, (_, j) => lerpColor(ink, bg, (j + 1) / 6)),
    };

    const halfDiag = Math.hypot(width, height) / 2;
    drawSubstrate(ctx, cfg, width / 2, height / 2, halfDiag, null);

    const lx = Math.cos(lightAngle);
    const ly = Math.sin(lightAngle);

    // Centre-rooted on each axis independently — a hex lattice has different x and y
    // pitches, so the helper is asked for ox at the column pitch and oy at the row pitch.
    const { ox } = centeredGridOrigin(width, height, spacing);
    const { oy } = centeredGridOrigin(width, height, rowStep);
    const cols = Math.ceil(width / spacing) + 3;
    const rows = Math.ceil(height / rowStep) + 3;

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const jitterX = rand();
        const jitterY = rand();
        const radiusPick = rand();

        const stagger = lattice === 1 && (((row % 2) + 2) % 2) === 1 ? spacing * 0.5 : 0;
        const cx = (col + 0.5) * spacing + stagger + ox + (jitterX * 2 - 1) * lensJitter * spacing;
        const cy = (row + 0.5) * rowStep + oy + (jitterY * 2 - 1) * lensJitter * rowStep;
        const r = baseR * (1 + (radiusPick * 2 - 1) * radiusVary);
        if (r < 0.5) continue;
        if (cx < -r || cx > width + r || cy < -r || cy > height + r) continue;

        // Contact shadow first — it belongs under the bead, cast away from the light.
        if (shadowStrength > 0) {
          ctx.save();
          ctx.globalAlpha = 0.45 * shadowStrength;
          ctx.fillStyle = shadowColor;
          ctx.beginPath();
          // Slightly smaller than the bead and offset well clear of it, so it emerges as
          // a crescent on the far side instead of haloing the bead on every side.
          ctx.ellipse(cx - lx * r * 0.3, cy - ly * r * 0.3, r * 0.98, r * 0.88, lightAngle, 0, TAU);
          ctx.fill();
          ctx.restore();
        }

        // The real image.
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, TAU);
        ctx.clip();
        ctx.save();
        ctx.translate(cx, cy);
        // THE inversion: a negative uniform scale about the bead centre IS a half turn
        // plus magnification — precisely what a thin lens past its focal length does.
        ctx.scale(-magnification, -magnification);
        ctx.translate(-cx, -cy);
        // Only substrate within r/mag of the centre can land inside the bead: the
        // transform sends p to c - mag*(p - c), so |d - c| <= r iff |p - c| <= r/mag.
        drawSubstrate(ctx, cfg, cx, cy, r / magnification + cfg.pitch, null);
        ctx.restore();
        // Glass is not free — a few percent of the light never makes it through. Knocking
        // the interior back also gives the rim and glint something to read against on a
        // light scheme.
        ctx.globalAlpha = 0.14;
        ctx.fillStyle = shadowColor;
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
        ctx.restore();

        // Dispersion: the same print at very slightly different magnifications, warm and
        // cool, confined to a thin annulus at the rim where a real bead disperses most.
        if (fringeStrength > 0) {
          const rIn = r * 0.82;
          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, TAU, false);
          ctx.moveTo(cx + rIn, cy);
          ctx.arc(cx, cy, rIn, 0, TAU, true);
          ctx.clip();
          ctx.globalAlpha = 0.4 * fringeStrength;
          for (const [magScale, tint] of [
            [1.02, warmTint],
            [0.98, coolTint],
          ] as const) {
            const m = magnification * magScale;
            ctx.save();
            ctx.translate(cx, cy);
            ctx.scale(-m, -m);
            ctx.translate(-cx, -cy);
            drawSubstrate(ctx, cfg, cx, cy, r / m + cfg.pitch, tint);
            ctx.restore();
          }
          ctx.restore();
        }

        // The refraction edge — a full ring, always contrasting with the paper, so the
        // bead is circumscribed whatever the scheme and whatever the print behind it.
        ctx.save();
        ctx.strokeStyle = edgeColor;
        ctx.globalAlpha = 0.8;
        ctx.lineWidth = Math.max(0.5, r * 0.055);
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.972, 0, TAU);
        ctx.stroke();
        ctx.restore();

        // Fresnel rim: reflectance runs to 1 at grazing incidence, so the glass flares
        // where it turns away from the light. It takes the refraction edge's contrast
        // polarity rather than being unconditionally bright — on light paper a bright rim
        // on a bright ground is simply invisible, and a real bead's far edge reads dark
        // there anyway.
        if (rimStrength > 0) {
          const far = lightAngle + Math.PI;
          ctx.save();
          ctx.strokeStyle = edgeColor;
          ctx.globalAlpha = 0.85 * rimStrength;
          ctx.lineWidth = Math.max(0.5, r * 0.09);
          ctx.beginPath();
          ctx.arc(cx, cy, r * 0.95, far - 1.22, far + 1.22);
          ctx.stroke();
          // A thinner, fainter arc inside it tapers the rim rather than ending it flat.
          ctx.globalAlpha = 0.5 * rimStrength;
          ctx.lineWidth = Math.max(0.3, r * 0.04);
          ctx.beginPath();
          ctx.arc(cx, cy, r * 0.86, far - 0.85, far + 0.85);
          ctx.stroke();
          ctx.restore();
        }

        // Specular glint toward the light, plus the faint bounce opposite it.
        if (glintStrength > 0) {
          ctx.save();
          ctx.fillStyle = glintColor;
          ctx.globalAlpha = 0.9 * glintStrength;
          ctx.beginPath();
          ctx.ellipse(cx + lx * r * 0.45, cy + ly * r * 0.45, r * 0.2, r * 0.13, lightAngle, 0, TAU);
          ctx.fill();
          ctx.globalAlpha = 0.35 * glintStrength;
          ctx.beginPath();
          ctx.ellipse(cx - lx * r * 0.5, cy - ly * r * 0.5, r * 0.1, r * 0.07, lightAngle, 0, TAU);
          ctx.fill();
          ctx.restore();
        }
      }
    }
  },
};
