// =============================================================================
//   spirograph-trace-on — hypotrochoid radial banding, traced on (animated)
//   Curves & Spirographs, batch basic-164 (epic pgen#2957, sub pgen#2975)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. patternFragCoord() gives pixel-space
//   coords after the layer's pattern-param transform.
//
//   NO TIME MATH — motion comes from host-resolved u_tracePhase. u_timeSec is
//   available but MUST NOT be used for motion.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same polar mapping, same hard floor() bucketing.

uniform float u_tracePhase;
uniform float u_lobes;
uniform float u_depth;
uniform float u_bandScale;

const float ST_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = sqrt(p.x * p.x + p.y * p.y);
  float angle = atan(p.y, p.x);

  // Hypotrochoid radius profile at the traced angle.
  float rho = 0.32 + u_depth * cos(u_lobes * (angle + u_tracePhase));
  float gap = rm - rho;
  float band = gap * u_bandScale;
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
