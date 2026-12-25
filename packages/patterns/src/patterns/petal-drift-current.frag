// =============================================================================
//   petal-drift-current — petals drifting on a current (animated)
//   GLSL Animated Patterns — nature-animal batch basic-170
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   transform provides patternFragCoord().
//
//   NO TIME MATH — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() — same lattice mapping, same per-row drift stagger, same
//   elliptical petal test, same row banding.

uniform float u_rows;        // petal rows
uniform float u_cols;        // petals per row * granularity
uniform float u_driftPhase;  // already-modulated drift offset; neutral 0
uniform float u_petalSize;   // petal radius (fraction of a cell)
uniform float u_squash;      // vertical squash factor

void main() {
  vec2 fragCoord = patternFragCoord();

  float gy = (fragCoord.y / u_resolution.y) * u_rows;
  float rowF = floor(gy);
  float fy = gy - rowF - 0.5;
  float rowDrift = u_driftPhase + rowF * 0.37;

  float gx = (fragCoord.x / u_resolution.x) * u_cols + rowDrift;
  float colF = floor(gx);
  float fx = gx - colF - 0.5;

  float syd = fy / u_squash;
  float d = sqrt(fx * fx + syd * syd);

  int bucket = int(mod(rowF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard petal test, must match CPU generate() exactly.
    rgb = (d <= u_petalSize) ? paletteRGB(bucket) : paletteRGB(0);
  } else {
    // Animated branch — soft petal edge for smoother drift.
    float edge = smoothstep(u_petalSize, u_petalSize - 0.03, d);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), edge);
  }

  outColor = vec4(rgb, 1.0);
}
