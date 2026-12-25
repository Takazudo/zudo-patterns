// =============================================================================
//   labyrinth — evolving maze corridors (GLSL Animated Patterns epic pgen#2522, pgen#2535)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette) plus the
//   helpers2 chunk (rot2, valueNoise, ...) — DO NOT redeclare any of them.
//   The `transform` chunk provides patternFragCoord() for pixel-space coords.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_evolvePhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_evolvePhase already holds the per-frame value. The
//     phase rotates a hidden third noise axis (encoded as a 2D domain offset)
//     so the warped field — and therefore the corridors — slowly rearranges.
//
//   VISUAL:
//     A slowly-evolving domain-warped fbm field. We take a single thresholded
//     band of that field, abs(field - level) < width, so the iso-contour reads
//     as connected winding walls/paths — a labyrinth. Two-tone (bg vs wall),
//     with a palette accent picked per-region so walls carry color variety.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output uses the same hard threshold as
//     the CPU generate() static frame (no smoothing) — byte-match intent per
//     §6 of the authoring guide. When u_modActive == 1.0 the wall edge is
//     anti-aliased with smoothstep for a cleaner animated look.

// Spatial frequency of the maze field (cells across the field) after the
// granularity fold (= u_baseScale * granularity). Higher → finer corridors.
uniform float u_scale;

// Pre-granularity baseline scale (= the 'scale' param before * granularity).
// Required for the Granularity Root Point GPU idiom: the canvas-center pixel
// maps to the same maze lattice point at every granularity value. Uploaded by
// buildUniforms alongside u_scale.
uniform float u_baseCellScale;

// Iso-band half-width: walls are where abs(field - u_level) < u_wallWidth.
uniform float u_wallWidth;

// Iso level the band is centred on (which contour becomes the corridors).
uniform float u_level;

// Domain-warp strength (how much the field is twisted before thresholding).
uniform float u_warp;

// Already-modulated evolution phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static corridors matching CPU generate() at evolvePhase=0.
// The shader contains NO time math; this is the per-frame value.
uniform float u_evolvePhase;

const float LB_TWO_PI = 6.28318530717958647692;

// Warped maze field. `off` is the slowly-evolving domain offset injected by
// u_evolvePhase so the corridors rearrange over the loop. Mirrors the CPU
// labyrinthField() in labyrinth.ts (same warp + fbm structure).
float labyrinthField(vec2 p, vec2 off, float warp) {
  // Domain warp: perturb the sample point by a low-frequency fbm gradient.
  vec2 q = vec2(
    fbm(p + off + vec2(0.0, 0.0), 4.0),
    fbm(p + off + vec2(5.2, 1.3), 4.0)
  );
  return fbm(p + warp * q + off, 5.0);
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  // Normalise by the short edge so the maze keeps a consistent cell size at
  // any aspect ratio (guards the pgen#1467 empty-canvas-at-some-ratio class).
  // Granularity Root Point: anchor the scale about the canvas center so that
  // granularity changes zoom about the center, not the top-left corner.
  // Mirrors CPU centeredCoord() in labyrinth.ts: p = (uv-c)*u_scale + c*u_baseCellScale.
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;
  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 p = (uv - c) * u_scale + c * u_baseCellScale;

  // Evolving domain offset: walk a circle in domain space so the loop is
  // seamless (u_evolvePhase sweeps one full 2π turn over the loop period).
  // Seed-shifted so different slugs evolve along different paths.
  vec2 off = vec2(cos(u_evolvePhase), sin(u_evolvePhase)) * 1.5
             + vec2(u_seed * 13.0, u_seed * 7.0);

  float field = labyrinthField(p, off, u_warp);

  // Distance to the chosen iso-contour. Inside the band → wall/corridor.
  float band = abs(field - u_level);

  // Region hash drives a palette accent so walls are not monochrome. Sample a
  // coarse cell of the same evolving field so the colour drifts with motion.
  float region = fbm(p * 0.5 + off, 3.0);
  int accent = int(mod(floor((region * 0.5 + 0.5) * 7.0), 7.0)) + 1; // fg 1..7
  accent = clamp(accent, 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);
  vec3 wall = paletteRGB(accent);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard threshold, matches CPU generate() exactly.
    rgb = (band < u_wallWidth) ? wall : bg;
  } else {
    // Animated branch — anti-aliased iso-band edge for a cleaner moving maze.
    float aa = fwidth(field) + 1.0e-4;
    float wallMask = 1.0 - smoothstep(u_wallWidth, u_wallWidth + aa, band);
    rgb = mix(bg, wall, wallMask);
  }

  outColor = vec4(rgb, 1.0);
}
