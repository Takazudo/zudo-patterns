// =============================================================================
//   coral-polyp-breathe — a reef of coral polyps gently breathing (animated)
//   GLSL Animated Patterns — nature-animal batch basic-170
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   transform provides patternFragCoord().
//
//   NO TIME MATH — motion comes from host-resolved u_breathePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() — same cell lattice, same breathing ring index, same per-cell
//   hash offset, same hard ring bucketing.

uniform float u_cells;         // cells across short edge * granularity
uniform float u_breathePhase;  // already-modulated breathe offset (radians); neutral 0
uniform float u_rings;         // concentric rings per polyp
uniform float u_breatheAmp;    // ring-spacing dilation amplitude

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float breathe = 1.0 + u_breatheAmp * sin(u_breathePhase);

  float gx = (fragCoord.x / shortEdge) * u_cells;
  float gy = (fragCoord.y / shortEdge) * u_cells;
  float cellX = floor(gx);
  float cellY = floor(gy);
  float fx = gx - cellX - 0.5;
  float fy = gy - cellY - 0.5;

  float d = sqrt(fx * fx + fy * fy);
  float ringF = floor((d / (0.5 * breathe)) * u_rings);
  // Per-cell hash offset — mirrors CPU (cellX*7 + cellY*13) % PALETTE_SIZE.
  float cellHash = mod(cellX * 7.0 + cellY * 13.0, float(PALETTE_SIZE));

  float bucketF = ringF + cellHash;
  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard ring bucket, must match CPU generate() exactly.
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft mix between adjacent rings for smoother breathing.
    float ringFrac = fract((d / (0.5 * breathe)) * u_rings);
    int next = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    next = clamp(next, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(bucket), paletteRGB(next), ringFrac);
  }

  outColor = vec4(rgb, 1.0);
}
