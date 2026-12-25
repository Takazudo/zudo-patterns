// =============================================================================
//   butterfly-wing-flutter — a field of butterflies flapping (animated)
//   GLSL Animated Patterns — nature-animal batch basic-170
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   transform provides patternFragCoord().
//
//   NO TIME MATH — motion comes from host-resolved u_flutterPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() — same lattice, same per-cell flap stagger, same mirrored
//   wing-spread, same rose-curve wing test, same band+hash bucketing.

uniform float u_cells;         // butterflies across short edge * granularity
uniform float u_flutterPhase;  // already-modulated flap offset (radians); neutral 0
uniform float u_wingReach;     // wing reach (fraction of a cell)
uniform float u_flapAmp;       // flap amplitude
uniform float u_scaleBands;    // wing-scale ring band density

const float BWF_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float gx = (fragCoord.x / shortEdge) * u_cells;
  float gy = (fragCoord.y / shortEdge) * u_cells;
  float cellX = floor(gx);
  float cellY = floor(gy);
  float fx = gx - cellX - 0.5;
  float fy = gy - cellY - 0.5;

  float stagger = (cellX * 0.4 + cellY * 0.6) * BWF_TWO_PI;
  float spread = 1.0 - u_flapAmp * (0.5 + 0.5 * sin(u_flutterPhase + stagger));
  float wx = abs(fx) / max(spread, 0.0001);
  float wy = fy;

  float r = sqrt(wx * wx + wy * wy);
  float angle = atan(wy, wx);
  float lobe = abs(cos(angle));
  float reach = u_wingReach * (0.5 + 0.5 * lobe);

  float band = floor((r / max(reach, 0.0001)) * u_scaleBands);
  // Per-cell hash — mirrors CPU (cellX*3 + cellY*9) % PALETTE_SIZE.
  float cellHash = mod(cellX * 3.0 + cellY * 9.0, float(PALETTE_SIZE));
  float bucketF = band + cellHash;
  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  bool inside = (r <= reach) && (reach > 0.0001);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard wing test, must match CPU generate() exactly.
    rgb = inside ? paletteRGB(bucket) : paletteRGB(0);
  } else {
    // Animated branch — soft wing edge for smoother flutter.
    float edge = smoothstep(reach + 0.02, reach - 0.02, r);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), edge);
  }

  outColor = vec4(rgb, 1.0);
}
