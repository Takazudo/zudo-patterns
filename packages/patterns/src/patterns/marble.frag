// =============================================================================
//   marble — GPU port of packages/patterns/src/patterns/marble.ts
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
//   marble.ts. See lib/uniforms.glsl + UNIFORMS.md for the contract.
//
//   PARAM MODULATION UNIFICATION (pgen#2054 batch 1)
//
//     This shader was unified from the former animated twin `marble-drift`.
//     The bespoke time math (`circularTimeOffset(timeSec, DURATION_SEC,
//     timeRadius)` injected into the turbulence sample, plus `u_timeRadius` /
//     internal `u_timeSec`-driven drift) has been DELETED. Motion now comes
//     entirely from two modulatable offset params — `turbOffsetX` /
//     `turbOffsetY` — which the host resolves PER FRAME and passes here as
//     `u_turbOffsetX` / `u_turbOffsetY`. The shader simply adds that
//     (already-modulated) offset to the turbulence sample coords. A default
//     modulation preset (see marble.ts `defaultModulations`) drives those two
//     offsets with a quadrature LFO-sine pair, reproducing the old circular drift.
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//
//     1. Vein direction: CPU consumes one rand() (after randomizeDefaults
//        advances it 3 times for the slider params) to pick `angle = rand()*PI`.
//        The GPU side derives `u_veinDir` JS-side from a deterministic hash of
//        the pattern name. The GPU vein direction therefore differs from the CPU
//        one for the same seed — but is itself fully deterministic.
//
//     2. Foreground colour selection: CPU calls
//        `shuffleArray(palette.slice(1), rand)` then indexes by colorIdx.
//        The GPU side skips the shuffle and maps colorIdx directly to
//        palette[1..7]. Same colour count, same per-pixel distribution.
//
//     3. Noise function: simplexNoise2D on the GPU uses a hash22 gradient
//        instead of the CPU GRAD3 permutation table. Same range, same scale.
//
//     4. Slider defaults: the CPU `generate()` runs `randomizeDefaults()`
//        before reading slider values. The GPU `buildUniforms()` cannot mirror
//        that — the dispatcher passes `rand: () => 0`. GPU reads the static
//        default values via `getParam`.
//
//   These deltas are within the issue spec ("visually matching", not
//   "pixel-equal") and are documented here so future readers don't try to
//   debug them as bugs.

uniform vec2  u_veinDir;        // JS-derived direction unit vector (cos a, sin a)
uniform float u_noiseScale;     // CPU noiseScale slider (granularity control, pgen#2097)
uniform float u_baseNoiseScale; // noiseScale slider defaultValue — anchors the granularity zoom about the canvas center (Granularity Root Point)
uniform float u_veinFrequency;  // CPU veinFrequency slider (former * zoom dropped, pgen#2097)
uniform float u_turbAmp;        // CPU turbulenceAmplitude (no zoom)
uniform float u_turbOffsetX;    // Turbulence X offset in noise space (already modulated host-side)
uniform float u_turbOffsetY;    // Turbulence Y offset in noise space (already modulated host-side)
uniform float u_veinGamma;      // Vein contrast gamma exponent (pgen#2459)
uniform float u_turb2Weight;    // Second turbulence layer weight fraction (pgen#2459)

// CPU mirror: 7 foreground colours (palette indices 1..7).
const int FG_COUNT = 7;

void main() {
  // Pixel-space coordinate. patternFragCoord() (lib/transform.glsl)
  // applies the inverse pattern-param transform. Identity-uniform value is
  // exactly `v_uv * u_resolution`. (Topic 3.5 / pgen#1227.)
  vec2 fragCoord = patternFragCoord();

  // CPU mirror — `nx = x * noiseScale`, anchored about the canvas center
  // (Granularity Root Point): recenter fragCoord by c before the scale, then add
  // back c * u_baseNoiseScale. The recenter term is (noiseScale −
  // u_baseNoiseScale)-shaped — it vanishes when noiseScale equals its default,
  // keeping the center fixed as granularity grows the field. The former `* zoom`
  // global factor was dropped (pgen#2097); noiseScale itself is the granularity slider.
  vec2 c = u_resolution * 0.5;
  vec2 n = (fragCoord - c) * u_noiseScale + c * u_baseNoiseScale;

  // Seed offset — shifts the entire noise field so different `u_seed`
  // values produce visibly distinct turbulence patterns.
  vec2 seedOffset = vec2(u_seed * 1234.5, u_seed * 5678.9);
  n += seedOffset;

  // Turbulence offset — drives the turbulence sample point. Motion (when
  // any) comes from the host modulating u_turbOffsetX/Y per frame; with the
  // default preset that pair traces a circle, reproducing the old drift. With
  // no modulation both are 0 (static — byte-identical to the old static pattern).
  vec2 tOff = vec2(u_turbOffsetX, u_turbOffsetY);

  // Two turbulence layers, each sampled with the offset.
  // Octaves match the CPU pattern: 6 for turb1, 4 for turb2.
  float turb1 = fbm(n + tOff, 6);
  float turb2 = fbm(n + vec2(3.7, 7.1) + tOff, 4);

  // Project position along the vein direction (base-seeded, stable across
  // the animation). u_veinFrequency is the raw slider (no zoom factor, pgen#2097).
  float projected = dot(fragCoord, u_veinDir) * u_veinFrequency;

  // Classic marble formula with combined turbulence.
  float veinValue = sin(projected + turb1 * u_turbAmp + turb2 * u_turbAmp * u_turb2Weight);

  // Map sin value [-1, 1] to a [0, 1] blend factor.
  float normalized = (veinValue + 1.0) * 0.5;
  float veinIntensity = pow(normalized, u_veinGamma);

  // Foreground colour selection — see DELTA #2 in the file header.
  int colorIdx = int(abs(turb2) * float(FG_COUNT)) % FG_COUNT;
  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(colorIdx + 1);

  // Blend bg → fg by veinIntensity.
  vec3 rgb = mix(bg, fg, veinIntensity);

  outColor = vec4(rgb, 1.0);
}
