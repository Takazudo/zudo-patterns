// =============================================================================
//   wire-solid-tumble — rotating wireframe solid as tumbling angular wedges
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_tumblePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel: same polar mapping, same hard floor() bucket,
//   same wedge/ring edge darkening.

uniform float u_tumblePhase; // host-resolved phase, neutral = 0
uniform float u_facets;      // angular wedge count
uniform float u_rings;       // ring count * granularity
uniform float u_edgeDarken;  // wireframe edge darkening

const float WST_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float radius = length(p);
  float angle = atan(p.y, p.x);

  float ang01 = angle / WST_TWO_PI + 0.5;
  float wedgeF = ang01 * u_facets + u_tumblePhase;
  float wedge = floor(wedgeF);

  float ringF = radius * u_rings;
  float ring = floor(ringF);

  float band = wedge + ring;
  float bucketF = floor(band);

  float wEdge = abs(wedgeF - wedge - 0.5) * 2.0;
  float rEdge = abs(ringF - ring - 0.5) * 2.0;
  float edgeNear = max(wEdge, rEdge);
  float wire = edgeNear > 0.8 ? u_edgeDarken : 0.0;
  float dark = 1.0 - wire;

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
