// =============================================================================
//   depth-tunnel-ribbed — pseudo-3D ribbed pipe tunnel (animated)
//   3D & Dimensional family, batch basic-174
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. `transform` provides patternFragCoord().
//
//   Standard uniforms (lib/uniforms.glsl): u_resolution, u_seed, u_palette[24],
//   v_uv, outColor, u_modActive. u_timeSec is available but MUST NOT be used.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_depthScroll.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel: same polar mapping, same hard floor() bucket,
//   same rib + wall darkening.

uniform float u_depthK;      // depthFactor * granularity
uniform float u_depthScroll; // host-resolved phase, neutral = 0
uniform float u_ribFreq;     // rib corrugation frequency
uniform float u_ribDepth;    // rib darkening strength
uniform float u_wallDarken;  // radial wall darkening rate

const float DTR_TWO_PI = 6.28318530717958647692;
const float DTR_RADIUS_FLOOR = 0.0025;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = max(length(p), DTR_RADIUS_FLOOR);
  float angle = atan(p.y, p.x);

  float depth = u_depthK / rm + u_depthScroll;
  float ang01 = angle / DTR_TWO_PI + 0.5;

  float band = depth + floor(ang01 * 4.0);
  float bucketF = floor(band);

  float rib = 0.5 + 0.5 * cos(depth * u_ribFreq * DTR_TWO_PI);
  float ribDark = 1.0 - u_ribDepth * rib;
  float wallDark = 1.0 / (1.0 + rm * u_wallDarken);
  float dark = ribDark * wallDark;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb * dark, 1.0);
}
