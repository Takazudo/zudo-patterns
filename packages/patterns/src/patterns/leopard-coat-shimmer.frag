// =============================================================================
//   leopard-coat-shimmer — a leopard coat whose rosettes shimmer (animated)
//   GLSL Animated Patterns — nature-animal batch basic-170
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   transform provides patternFragCoord().
//
//   NO TIME MATH — motion comes from host-resolved u_shimmerPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() — same lattice, same broken-ring rosette test, same per-cell
//   hash + shimmer band rotation.

uniform float u_cells;         // rosettes across short edge * granularity
uniform float u_shimmerPhase;  // already-modulated shimmer offset (radians); neutral 0
uniform float u_rosette;       // rosette outer radius (fraction of a cell)
uniform float u_ringWidth;     // ring thickness (fraction of a cell)
uniform float u_arcBreaks;     // arc breaks per rosette

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  // Shimmer rotates the band selection across the palette (mirrors CPU floor()).
  float shimmerShift = floor((0.5 + 0.5 * sin(u_shimmerPhase)) * float(PALETTE_SIZE));

  float gx = (fragCoord.x / shortEdge) * u_cells;
  float gy = (fragCoord.y / shortEdge) * u_cells;
  float cellX = floor(gx);
  float cellY = floor(gy);
  float fx = gx - cellX - 0.5;
  float fy = gy - cellY - 0.5;

  float d = sqrt(fx * fx + fy * fy);
  float angle = atan(fy, fx);
  float arc = cos(angle * u_arcBreaks);
  float ringDist = abs(d - u_rosette);
  bool inRing = (ringDist <= u_ringWidth) && (arc > -0.2);

  // Per-cell hash — mirrors CPU (cellX*7 + cellY*5) % PALETTE_SIZE.
  float cellHash = mod(cellX * 7.0 + cellY * 5.0, float(PALETTE_SIZE));
  float bucketF = cellHash + shimmerShift;
  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard ring test, must match CPU generate() exactly.
    rgb = inRing ? paletteRGB(bucket) : paletteRGB(0);
  } else {
    // Animated branch — soft ring edge for a smoother shimmer.
    float edge = smoothstep(u_ringWidth, u_ringWidth - 0.02, ringDist)
               * smoothstep(-0.2, 0.0, arc);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), edge);
  }

  outColor = vec4(rgb, 1.0);
}
