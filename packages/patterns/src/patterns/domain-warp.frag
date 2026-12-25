// =============================================================================
//   domain-warp — GPU port of packages/patterns/src/patterns/domain-warp.ts
// =============================================================================
//
//   This file is the user-source half of the assembled fragment shader. The
//   shader loader (packages/sdk/src/glsl/assemble.ts) prepends the
//   standard lib chunks (precision, uniforms, hash, noise2d, fbm, palette)
//   so this file MUST NOT redeclare them — it just references the names.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_timeSec, u_seed, u_modActive, u_palette[24], v_uv, outColor
//
//   Pattern-specific uniforms below — bound JS-side by buildUniforms() in
//   domain-warp.ts. See lib/uniforms.glsl + UNIFORMS.md for the contract.
//
//   PARAM MODULATION UNIFICATION (pgen#2053 — THE TEMPLATE)
//
//     This shader was unified from the former animated twin `domain-warp-drift`.
//     The bespoke time math (`circularTimeOffset(timeSec, DURATION_SEC,
//     timeRadius)` injected into the first warp, plus the `u_timeRadius` /
//     internal `u_timeSec`-driven drift) has been DELETED. Motion now comes
//     entirely from two modulatable offset params — `noiseOffsetX` /
//     `noiseOffsetY` — which the host resolves PER FRAME via the param-
//     modulation engine and passes here as `u_noiseOffsetX` / `u_noiseOffsetY`.
//     The shader simply adds that (already-modulated) offset to the first warp's
//     sample coords. A default modulation preset (see domain-warp.ts
//     `defaultModulations`) drives those two offsets with a quadrature LFO-sine
//     pair, reproducing the old circular drift.
//
//   ALGORITHM RECAP
//
//     The CPU pattern is a classic two-stage domain-warp FBM:
//
//       warpX  = fbm(p + off)             * warpScale   // off = (noiseOffsetX, noiseOffsetY)
//       warpY  = fbm(p + off + (5.2,1.3)) * warpScale
//       warpX2 = fbm(p + (warpX,warpY) + (1.7,9.2)) * warpScale
//       warpY2 = fbm(p + (warpX,warpY) + (8.3,2.8)) * warpScale
//       val    = fbm(p + (warpX2,warpY2))
//
//     where `off` is fed only into the first warp; the cascade carries the
//     motion outward. `warpScale = warpStrength * noiseScale` — bundled JS-side
//     as a single uniform so the shader stays one multiply per FBM result.
//
//     `val` is in roughly [-1, 1]; we map to [0, 1] then bucket into the
//     8-color palette (bg + 7 fg) and emit the chosen colour straight.
//
//   PALETTE SMOOTHING (spec §7 — modulation-gated):
//
//     When `u_modActive == 0.0` (no active modulation) the shader uses the
//     EXACT hard-bucketed floor() path, byte-identical to the pre-epic static
//     render. When modulating, adjacent palette buckets are interpolated via
//     `mix(paletteRGB(i0), paletteRGB(i1), fract(f))` so a slowly-swept param
//     glides between colours instead of stair-stepping (Wave 3 measured 63
//     bucket-flips over the noiseScale range — above the recommend threshold).
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//
//     1. Noise function: simplexNoise2D on the GPU uses a hash22 gradient
//        instead of the CPU GRAD3 permutation table (see noise2d.glsl).
//        Same range, same scale, slightly different per-cell gradients.
//        Domain-warp amplifies this through five FBM calls — the resulting
//        field is *visually* the same warpy organic blob structure, but
//        the exact swirl positions drift somewhat compared with the CPU
//        sample. Within the issue spec ("visually matching", not "pixel-
//        equal").
//
//     2. Slider defaults: the CPU `generate()` runs `randomizeDefaults()`
//        before reading slider values, so a user who hasn't touched the
//        sliders gets seed-randomized values within each slider's range.
//        The GPU `buildUniforms()` cannot mirror that — the dispatcher
//        passes `rand: () => 0`, so calling `randomizeDefaults` would
//        always pick the *minimum* of every range (visibly worse than
//        defaults). GPU therefore reads the static default values via
//        `getParam`. When the dispatcher is upgraded to plumb a per-slug
//        seeded PRNG through, this can be revisited.
//
//     3. Palette ordering: CPU calls `shuffleArray(palette.slice(1), rand)`
//        then prepends bg → 8-color array indexed by `floor(val_norm * 7)`.
//        GPU skips the shuffle and uses palette indices in their declared
//        order: bg = paletteRGB(0), fg pool = paletteRGB(1..7). Same colour
//        count, same per-pixel distribution, just rotated.
//
//     4. Seed coupling: the dispatcher (use-gpu-canvas) currently derives
//        `u_seed` from `pattern.name` (not the user's slug), so for now
//        adding `u_seed` to the FBM sample point is a constant per-pattern
//        offset. The shader still mixes it in so the future-fix (slug-
//        plumbed dispatcher) automatically gives per-slug variability.
//
//     5. Performance vs CPU: the CPU pattern uses an adaptive `step` (block
//        fill at large canvas sizes) that quantizes output. The GPU runs
//        per-pixel always — this *improves* fidelity over the CPU at large
//        resolutions, which is the expected direction.
//
//   These deltas are within the issue spec ("visually matching", not
//   "pixel-equal") and are documented here so future readers don't try to
//   debug them as bugs.

uniform float u_noiseScale;     // CPU noiseScale (granularity slider; pgen#2096 dropped the former * zoom)
uniform float u_baseNoiseScale; // noiseScale slider defaultValue — anchors the granularity zoom about the canvas center (Granularity Root Point)
uniform float u_warpScale;      // warpStrength * noiseScale (pre-multiplied JS-side)
                                // — collapses CPU's `* warpStrength * noiseScale` factor.
uniform float u_octaves;        // FBM octave count; clamped to FBM_MAX_OCTAVES JS-side. Float because the runtime UniformMap binds every JS number via uniform1f — int uniforms set that way silently stay 0.
uniform float u_noiseOffsetX;   // First-warp X sample offset in noise space (already modulated host-side)
uniform float u_noiseOffsetY;   // First-warp Y sample offset in noise space (already modulated host-side)

// CPU mirror: 8-colour palette (bg + 7 fg), indexed by val_norm in [0, 1].
const int PALETTE_LEN = 8;

void main() {
  // Pixel-space coordinate. patternFragCoord() (lib/transform.glsl)
  // applies the inverse pattern-param transform so the layer's
  // translate/rotate/skew/crop warp the pattern coords the same way the
  // CPU `generate-on-canvas.ts` ctx-warp does. Identity-uniform value is
  // exactly `v_uv * u_resolution`. (Topic 3.5 / pgen#1227.)
  vec2 fragCoord = patternFragCoord();

  // CPU mirror — `nx = x * noiseScale` (granularity slider; pgen#2096 dropped zoom),
  // anchored about the canvas center (Granularity Root Point): recenter fragCoord
  // by c before the scale, then add back c * u_baseNoiseScale. The recenter term
  // is (noiseScale − u_baseNoiseScale)-shaped — it vanishes when noiseScale equals
  // its default, keeping the center fixed as granularity grows the field.
  vec2 c = u_resolution * 0.5;
  vec2 p = (fragCoord - c) * u_noiseScale + c * u_baseNoiseScale;

  // Seed offset — shifts the entire noise field so different `u_seed`
  // values produce visibly distinct warped patterns. The 1234.5/5678.9
  // constants are the same coupling factors used in marble-drift.frag —
  // they ensure adjacent seeds differ enough in noise space to separate.
  // See DELTA #4 for the future-fix when a slug-plumbed seed is wired through.
  vec2 seedOffset = vec2(u_seed * 1234.5, u_seed * 5678.9);
  p += seedOffset;

  // Noise-space offset — drives the first warp's sample point. Motion (when
  // any) comes from the host modulating u_noiseOffsetX/Y per frame; with the
  // default preset that pair traces a circle, reproducing the old drift. With
  // no modulation both are 0 (static — byte-identical to the old static pattern).
  vec2 off = vec2(u_noiseOffsetX, u_noiseOffsetY);

  // First warp layer — the offset is injected here. The two FBM calls are
  // de-correlated by the (5.2, 1.3) offset so warpX and warpY are visibly
  // independent (otherwise the field would shear along a diagonal). Mirrors the
  // CPU lines that multiply by `warpStrength * noiseScale` — we pre-multiplied
  // that into `u_warpScale`.
  int octaves = int(u_octaves);
  float warpX = fbm(p + off, octaves) * u_warpScale;
  float warpY = fbm(p + off + vec2(5.2, 1.3), octaves) * u_warpScale;
  vec2  warp1 = vec2(warpX, warpY);

  // Second warp layer (domain warp) — consumes warp1, no direct offset needed;
  // motion is inherited via the cascade. The (1.7, 9.2) and (8.3, 2.8) offsets
  // are CPU-mirrored constants that de-correlate the two output channels.
  float warpX2 = fbm(p + warp1 + vec2(1.7, 9.2), octaves) * u_warpScale;
  float warpY2 = fbm(p + warp1 + vec2(8.3, 2.8), octaves) * u_warpScale;
  vec2  warp2  = vec2(warpX2, warpY2);

  // Final value — sampled at the doubly-warped coordinate.
  float val = fbm(p + warp2, octaves);

  // Map [-1, 1] → [0, 1].
  float val_norm = clamp((val + 1.0) * 0.5, 0.0, 1.0);

  // Palette mapping (spec §7 modulation-gated smoothing). Static branch is
  // bit-identical to the pre-epic floor() bucketing; modulated branch glides
  // between adjacent buckets.
  if (u_modActive == 0.0) {
    // CPU mirror: `Math.floor(normalized * (parsedColors.length - 1))` then
    // clamp to `[0, parsedColors.length - 1]` — 8 buckets for an 8-colour
    // palette (val_norm == 1.0 yields idx 7). Reproduce exactly.
    int idx = int(floor(val_norm * float(PALETTE_LEN - 1)));
    idx = clamp(idx, 0, PALETTE_LEN - 1);
    // Emit the bucket colour straight in sRGB — same convention as
    // marble-drift.frag (matches CPU's hex-as-sRGB pixel writes). See
    // UNIFORMS.md "Color-space policy" for why we don't convert to linear:
    // we are not blending, just selecting one of 8 palette entries.
    outColor = vec4(paletteRGB(idx), 1.0);
  } else {
    float f  = val_norm * float(PALETTE_LEN - 1);
    int   i0 = clamp(int(floor(f)), 0, PALETTE_LEN - 1);
    int   i1 = clamp(i0 + 1, 0, PALETTE_LEN - 1);
    vec3  c  = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
    outColor = vec4(c, 1.0);
  }
}
