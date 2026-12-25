// =============================================================================
//   retro-grid-drive — retro perspective floor grid driving toward the viewer
//   3D & Dimensional family, batch basic-174 (animated)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. `transform` provides patternFragCoord().
//
//   Standard uniforms (lib/uniforms.glsl): u_resolution, u_seed, u_palette[24],
//   v_uv, outColor, u_modActive. u_timeSec is available but MUST NOT be used.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_drivePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel: same perspective mapping, same hard floor()
//   bucket, same distance fade.

uniform float u_drivePhase;  // host-resolved phase, neutral = 0
uniform float u_laneCount;   // lateral grid lines * granularity
uniform float u_depthFactor; // depth band density
uniform float u_horizon;     // horizon height fraction

const float RGD_HORIZON_FLOOR = 0.0025;

void main() {
  vec2 fragCoord = patternFragCoord();

  float ny = fragCoord.y / u_resolution.y;
  float below = ny - u_horizon;

  int bucket;
  float dark;
  float band;

  if (below <= 0.0) {
    // Sky above the horizon: flat background band.
    bucket = 0;
    dark = 1.0;
    band = 0.0;
  } else {
    float dist = max(below, RGD_HORIZON_FLOOR);
    float depth = u_depthFactor / dist + u_drivePhase;

    float nx = (fragCoord.x / u_resolution.x - 0.5) / dist;
    float lateral = floor(nx * u_laneCount);

    band = floor(depth) + lateral;
    float bucketF = floor(band);
    bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = ((bucket % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

    dark = min(1.0, dist * 3.0);
  }

  vec3 rgb;
  if (u_modActive == 0.0 || below <= 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int b = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(b);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    float bucketF = floor(band);
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb * dark, 1.0);
}
