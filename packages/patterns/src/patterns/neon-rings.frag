// =============================================================================
//   neon-rings — crisp glowing concentric rings expanding outward (pgen#2540)
//   GLSL Animated Patterns epic pgen#2522
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette) — DO NOT redeclare.
//   The `transform` chunk provides patternFragCoord() used in void main() below.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//   u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_radiusPhase uniform.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_radiusPhase already holds the per-frame value.
//     fract(radius - radiusPhase) yields a seamless outward-expanding loop.
//     Never reference u_timeSec for motion.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must
//     match the CPU generate() output pixel-for-pixel. Both paths use the
//     same hard floor() ring index and the same crisp band falloff —
//     no palette mix() in the static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   neon-rings.ts). Uniform list MUST match the return value of buildUniforms().

// Spacing between successive rings, in pixels (= ringSpacing / granularity).
uniform float u_ringSpacing;

// Glow thickness — fraction of a ring period that lights up (0..1).
uniform float u_glowWidth;

// Already-modulated radial phase (resolveModulatedParams ran host-side).
// Subtracted from the normalized radius so increasing phase pushes rings
// outward. Neutral = 0 → static output matching CPU generate() at
// radiusPhase=0. The shader contains NO time math.
uniform float u_radiusPhase;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform (translate/rotate/
  // skew/crop). Use this rather than v_uv * u_resolution.
  vec2 fragCoord = patternFragCoord();

  // Radial distance from canvas center, expressed in ring periods.
  vec2 center = u_resolution * 0.5;
  float dist = length(fragCoord - center);
  // Subtracting u_radiusPhase makes increasing phase push rings outward.
  float r = dist / u_ringSpacing - u_radiusPhase;

  // Hard-bucket the ring index with floor() — mirrors CPU generate() so the
  // u_modActive==0.0 branch is byte-identical.
  float ringIndex = floor(r);

  // Crisp neon band: glow lives near the ring boundary (fract near 0/1).
  float f = r - ringIndex;            // fract(r) in [0,1)
  float edge = min(f, 1.0 - f);       // 0 at the band line, 0.5 at midpoint
  float hw = u_glowWidth * 0.5;
  // smoothstep: 1 at band center, 0 beyond the glow half-width.
  float intensity = 1.0 - smoothstep(0.0, hw, edge);

  // Cyclic palette wrap through the 7 fg colors (indices 1..7).
  float fgCount = float(PALETTE_SIZE - 1);
  vec3 bg = paletteRGB(0);

  vec3 fg;
  if (u_modActive == 0.0) {
    // Static branch — hard ring index, must match CPU generate() exactly.
    int bucket = int(mod(ringIndex, fgCount));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 2);
    fg = paletteRGB(bucket + 1);
  } else {
    // Animated branch — smooth color cross-fade between adjacent ring colors
    // for a richer glow while expanding. Position within the period drives the
    // blend (band center favors the current ring color).
    int i0 = int(mod(ringIndex, fgCount));
    int i1 = int(mod(ringIndex + 1.0, fgCount));
    i0 = clamp(i0, 0, PALETTE_SIZE - 2);
    i1 = clamp(i1, 0, PALETTE_SIZE - 2);
    fg = mix(paletteRGB(i0 + 1), paletteRGB(i1 + 1), f);
  }

  // Composite the glowing band over the dark field.
  vec3 rgb = mix(bg, fg, intensity);
  outColor = vec4(rgb, 1.0);
}
