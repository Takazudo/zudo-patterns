// =============================================================================
//   petal-bloom-unfurl — a flower blooming open, petal by petal (animated)
//   GLSL Animated Patterns — nature-animal batch basic-170
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   transform provides patternFragCoord().
//
//   NO TIME MATH — motion comes from host-resolved u_bloomPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() — same polar mapping, same rose-curve threshold, same hard
//   petal/ring bucketing.

uniform float u_bloomPhase;   // already-modulated bloom offset (radians); neutral 0
uniform float u_petalCount;   // rose-curve lobe count
uniform float u_petalShape;   // overall reach (fraction of short edge)
uniform float u_ringDensity;  // concentric ring band density * granularity

const float PBU_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float r = length(p);
  float angle = atan(p.y, p.x);

  float bloom = 0.775 + 0.225 * sin(u_bloomPhase);
  float lobe = abs(cos((u_petalCount * angle) / 2.0));
  float reach = u_petalShape * lobe * bloom;

  float petalIdx = floor((angle / PBU_TWO_PI + 0.5) * u_petalCount);
  float ring = floor((r / max(reach, 0.0001)) * u_ringDensity);
  float bucketF = petalIdx + ring;
  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  bool inside = (r <= reach) && (reach > 0.0001);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard petal test, must match CPU generate() exactly.
    rgb = inside ? paletteRGB(bucket) : paletteRGB(0);
  } else {
    // Animated branch — soft petal edge for smoother unfurl.
    float edge = smoothstep(reach + 0.01, reach - 0.01, r);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), edge);
  }

  outColor = vec4(rgb, 1.0);
}
