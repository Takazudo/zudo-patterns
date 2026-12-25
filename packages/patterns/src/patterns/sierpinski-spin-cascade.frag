// =============================================================================
//   sierpinski-spin-cascade — rotating Sierpinski depth field (animated)
//   Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162
// =============================================================================
//
//   NO TIME MATH — motion comes from host-resolved u_spinPhase (rotation angle).
//   When u_modActive == 0.0 the GPU output byte-matches CPU generate(): same
//   triangular subdivision depth, same hard floor() bucketing.

uniform float u_spinPhase;     // host-resolved rotation angle (neutral 0)
uniform float u_triScale;      // base spatial scale = triBase * granularity
uniform float u_levels;        // subdivision levels accumulated
uniform float u_depthGain;     // band-density gain per level

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Rotate by host-resolved spin angle (no time math).
  float cs = cos(u_spinPhase);
  float sn = sin(u_spinPhase);
  vec2 r = vec2(p.x * cs - p.y * sn, p.x * sn + p.y * cs);
  r = r * u_triScale + vec2(0.5, 0.5);

  // Sierpinski gasket depth: repeatedly fold into the lower-left sub-triangle.
  int levels = int(u_levels);
  vec2 q = r;
  float depth = 0.0;
  for (int i = 0; i < 12; i++) {
    if (i >= levels) break;
    q = fract(q);
    // Inside the central (removed) sub-triangle when x+y > 1.
    float inHole = step(1.0, q.x + q.y);
    depth += inHole;
    q = q * 2.0;
  }

  float band = depth * u_depthGain + length(r) * 0.5;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
