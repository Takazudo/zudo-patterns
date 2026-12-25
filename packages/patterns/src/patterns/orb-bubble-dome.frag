// =============================================================================
//   orb-bubble-dome — translucent soap-bubble domes with iridescent rim
//   GLSL Animated Patterns epic pgen#2637, batch 38 (orbs), sub pgen#2647
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) are
//   prepended by the loader — DO NOT redeclare. transform → patternFragCoord().
//
//   Standard uniforms consumed: u_resolution, u_seed, u_palette[24], v_uv,
//     outColor, u_modActive. u_timeSec available but MUST NOT drive motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_shimmerPhase.
//
//   ANALYTIC DOME SHADING (no raymarch): inside a cell's circle, reconstruct
//   z = sqrt(1 - r^2) and N = (x, y, z). A translucent dome = a dim Lambert
//   interior PLUS an iridescent rim that brightens toward the edge via a
//   fresnel-ish term (1 - z)^p — strongest where the dome grazes the viewer
//   (large r). The shimmerPhase cycles which palette band the rim lands in,
//   making the iridescence shift like a real soap film.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU matches CPU generate();
//   the static branch hard-quantizes, the animated branch may mix().

// Cell size in pixels after granularity fold (= BASE_CELL / granularity).
uniform float u_cell;

// Dome radius as a fraction of the cell half-extent (0..1).
uniform float u_radius;

// Already-modulated shimmer phase in radians (resolveModulatedParams host-side).
// Neutral = 0 → static output matching CPU generate() at shimmerPhase=0.
uniform float u_shimmerPhase;

// Structural sliders (seedRandomize:false, not modulatable). Threaded identically
// to generate(): fresnel rim falloff exponent and iridescence band frequency.
// Defaults (3.0 / 6.0) reproduce the old constants.
uniform float u_fresnelPower;
uniform float u_iridFreq;

// Fixed light direction (normalized), shared with the CPU path.
const vec3 OBD_LIGHT = vec3(0.5773502691896258, 0.5773502691896258, 0.5773502691896258);

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 cellIdx = floor(fragCoord / u_cell);
  vec2 local = (fragCoord - cellIdx * u_cell) / u_cell; // 0..1
  vec2 rel = (local - 0.5) / (u_radius * 0.5);

  float r2 = dot(rel, rel);

  vec3 rgb;
  if (r2 > 1.0) {
    rgb = paletteRGB(0);
  } else {
    float z = sqrt(max(0.0, 1.0 - r2));
    vec3 nrm = vec3(rel, z);
    float diff = max(0.0, dot(nrm, OBD_LIGHT));
    // Fresnel-ish rim: grazing angle (small z) brightens. Iridescent at edge.
    float fres = pow(1.0 - z, u_fresnelPower);
    // Translucent interior is dim diffuse; rim adds the iridescence band index.
    float interior = 0.2 + 0.35 * diff;
    // Iridescent palette band cycles with shimmerPhase at the rim.
    float irid = 0.5 + 0.5 * sin(fres * u_iridFreq + u_shimmerPhase);
    // Blend: interior in the center, iridescent rim where fres is large.
    float v = mix(interior, irid, clamp(fres, 0.0, 1.0));
    v = clamp(v, 0.0, 1.0);

    float f = v * 7.0;
    float bucketF = floor(f);
    if (u_modActive == 0.0) {
      int bucket = 1 + int(clamp(bucketF, 0.0, 6.0));
      rgb = paletteRGB(bucket);
    } else {
      int i0 = 1 + int(clamp(bucketF, 0.0, 6.0));
      int i1 = 1 + int(clamp(bucketF + 1.0, 0.0, 6.0));
      rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
    }
  }

  outColor = vec4(rgb, 1.0);
}
