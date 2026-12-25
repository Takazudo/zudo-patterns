// =============================================================================
//   orb-grid-bob — grid of analytically-shaded spheres bobbing on a sine wave
//   GLSL Animated Patterns epic pgen#2637, batch 38 (orbs), sub pgen#2647
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_bobPhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_bobPhase already holds the per-frame value.
//
//   ANALYTIC SPHERE SHADING (no raymarch): inside a cell's circle of radius R,
//   reconstruct z of a unit hemisphere z = sqrt(1 - r^2), build normal
//   N = (x, y, z), apply Lambert + specular against a fixed light → a shaded
//   3D ball. Outside the circle = background (palette 0).
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both
//     paths use the identical bob/shade math; the static branch hard-quantizes
//     the lit color to a palette bucket. The animated branch may mix() between
//     adjacent buckets for smoother shading.

// Cell size in pixels after granularity fold (= BASE_CELL / granularity).
uniform float u_cell;

// Sphere radius as a fraction of the cell half-extent (0..1).
uniform float u_radius;

// Already-modulated bob phase in radians (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at bobPhase=0.
uniform float u_bobPhase;

// Structural sliders (seedRandomize:false, not modulatable). Threaded identically
// to generate(): per-column bob frequency and vertical bob amplitude. Defaults
// (0.9 / 0.18) reproduce the old constants.
uniform float u_bobColumnFreq;
uniform float u_bobAmp;

// Fixed light direction (normalized), shared with the CPU path.
const vec3 OGB_LIGHT = vec3(0.5773502691896258, 0.5773502691896258, 0.5773502691896258);

// Lambert + specular brightness for a hemisphere point at (lx, ly) inside the
// unit disc. Returns a scalar in roughly [0, 1+]. Mirrors the CPU shadeSphere().
float ogbShade(vec2 p) {
  float r2 = dot(p, p);
  if (r2 > 1.0) return -1.0; // outside the ball
  float z = sqrt(max(0.0, 1.0 - r2));
  vec3 nrm = vec3(p, z);
  float diff = max(0.0, dot(nrm, OGB_LIGHT));
  vec3 viewDir = vec3(0.0, 0.0, 1.0);
  vec3 h = normalize(OGB_LIGHT + viewDir);
  float spec = pow(max(0.0, dot(nrm, h)), 32.0);
  return 0.15 + 0.85 * diff + 0.6 * spec; // ambient + diffuse + specular
}

void main() {
  vec2 fragCoord = patternFragCoord();

  // Cell-local coordinates. Each cell hosts one sphere centered in the cell.
  vec2 cellIdx = floor(fragCoord / u_cell);
  vec2 local = (fragCoord - cellIdx * u_cell) / u_cell; // 0..1 within cell

  // Per-column bob: spheres rise/fall on a sine of their column index + phase.
  float bob = sin(cellIdx.x * u_bobColumnFreq + u_bobPhase);
  // Bob shifts the sphere vertically within its cell and scales radius/brightness.
  float yShift = bob * u_bobAmp;
  float radius = u_radius * (0.85 + 0.15 * (0.5 + 0.5 * bob));
  float bright = 0.8 + 0.2 * (0.5 + 0.5 * bob);

  // Position relative to cell center, mapped to unit-disc space by radius.
  vec2 rel = (local - vec2(0.5, 0.5 + yShift)) / radius;

  float lit = ogbShade(rel);

  vec3 rgb;
  if (lit < 0.0) {
    // Background outside the ball.
    rgb = paletteRGB(0);
  } else {
    float v = clamp(lit * bright, 0.0, 1.0);
    // Map brightness across foreground palette 1..7 (7 buckets).
    float f = v * 7.0;
    float bucketF = floor(f);
    if (u_modActive == 0.0) {
      // Static branch — hard bucket, must match CPU generate() exactly.
      int bucket = 1 + int(clamp(bucketF, 0.0, 6.0));
      rgb = paletteRGB(bucket);
    } else {
      // Animated branch — smooth shading via mix between adjacent buckets.
      int i0 = 1 + int(clamp(bucketF, 0.0, 6.0));
      int i1 = 1 + int(clamp(bucketF + 1.0, 0.0, 6.0));
      rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
    }
  }

  outColor = vec4(rgb, 1.0);
}
