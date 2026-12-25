// =============================================================================
//   circuit-current-flow — orthogonal circuit traces with flowing current
//   Batch 196 — circuits-networks (epic pgen#2960, Wave 6)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. patternFragCoord() gives pixel-space
//   coords after the layer transform.
//
//   NO TIME MATH — motion comes from host-resolved u_flowPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same cell math, same hard floor() bucketing).
//
//   Uniform list MUST match buildUniforms() return order in the .ts.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion — this shader contains no time math.

uniform float u_cell;        // cell size px = BASE_CELL / granularity
uniform float u_flowPhase;   // host-resolved current scroll (neutral 0)
uniform float u_traceWidth;  // trace half-width as a fraction of the cell
uniform float u_flowBands;   // current bands per cell

void main() {
  vec2 fragCoord = patternFragCoord();

  float gx = fragCoord.x / u_cell;
  float gy = fragCoord.y / u_cell;
  float fx = gx - floor(gx);
  float fy = gy - floor(gy);

  float dh = min(fy, 1.0 - fy); // distance to horizontal trace
  float dv = min(fx, 1.0 - fx); // distance to vertical trace

  bool onH = dh < u_traceWidth;
  bool onV = dv < u_traceWidth;

  vec3 rgb = paletteRGB(0); // background

  if (onH || onV) {
    float along = (dv <= dh) ? gy : gx;
    float band = along * u_flowBands - u_flowPhase;
    float bucketF = floor(band);

    if (u_modActive == 0.0) {
      // Static branch — hard bucket, must match CPU generate() exactly.
      int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
      bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
      int ci = int(mod(float(bucket), 7.0)) + 1;
      rgb = paletteRGB(ci);
    } else {
      // Animated branch — smooth mix between adjacent current bands.
      int b0 = int(mod(bucketF, float(PALETTE_SIZE)));
      int b1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
      int c0 = int(mod(float(b0), 7.0)) + 1;
      int c1 = int(mod(float(b1), 7.0)) + 1;
      rgb = mix(paletteRGB(c0), paletteRGB(c1), fract(band));
    }
  }

  outColor = vec4(rgb, 1.0);
}
