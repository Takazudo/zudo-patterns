// =============================================================================
//   petal-fall — drifting petals descending with sway + rotation
//   GLSL Animated Patterns epic pgen#2522, sub pgen#2553
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord();
//   `hash` provides hash22(); `helpers2` provides rot2(); `palette` provides
//   paletteRGB() / PALETTE_SIZE.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates static byte-match vs smoothed petal edges)
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_fallPhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms,
//     so u_fallPhase already holds the per-frame value. Never reference
//     u_timeSec for motion.
//
//   CPU/GPU PARITY (structural, not pixel-for-pixel):
//     Like flow-particles, this is a hashed-scatter pattern — the CPU and GPU
//     paths use independent hash functions, so the static frame is structurally
//     equivalent (same cell grid, one petal per cell, same motion formula) but
//     not byte-identical. When u_modActive == 0.0 petals are drawn with a hard
//     edge (no AA) per §6 intent; when u_modActive == 1.0 the edge is
//     anti-aliased (smoothstep) for clean motion.
//
//   Pattern-specific uniforms — list MUST match buildUniforms() in petal-fall.ts.

// Number of petal columns across the canvas (granularity folded JS-side).
uniform float u_density;

// Petal radius as a fraction of cell size.
uniform float u_petalSize;

// Horizontal sway amplitude as a fraction of cell width.
uniform float u_sway;

// Already-modulated fall phase in cell-height units (resolveModulatedParams ran
// host-side). Neutral = 0 → static frame matching CPU generate(). NO time math.
uniform float u_fallPhase;

const float PF_TWO_PI = 6.28318530717958647692;

void main() {
  // Pixel-space coordinate after the layer's pattern transform.
  vec2 fragCoord = patternFragCoord();

  // Square cells keyed off column width; rows derived from aspect ratio so
  // petals stay round at any canvas size (guards the pgen#1467 empty-canvas class).
  float cols = max(1.0, u_density);
  float cellW = u_resolution.x / cols;
  vec2 cellSize = vec2(cellW, cellW);

  // Center the petal lattice so granularity scales symmetrically from the canvas
  // center. Formula mirrors centeredGridOrigin(): o = c - round(c/cell)*cell.
  // At granularity=1 cols==base_cols so cellW is unchanged and offset vanishes (identity-at-1).
  vec2 c_res = u_resolution * 0.5;
  vec2 latticeOrigin = c_res - round(c_res / cellSize) * cellSize;

  // Background: soft bg tinted toward the first fg color (mirrors CPU softBg).
  vec3 bg = mix(paletteRGB(0), paletteRGB(1), 0.1);
  vec3 rgb = bg;

  // A falling petal can originate in the cell directly above the current pixel
  // (it has scrolled partway down), so test this cell and the one above it.
  vec2 baseCell = floor((fragCoord - latticeOrigin) / cellSize);

  for (int dy = 0; dy <= 1; dy++) {
    vec2 cellId = vec2(baseCell.x, baseCell.y - float(dy));

    // Per-cell hash — two decorrelated floats in [0,1).
    vec2 h = hash22(cellId + vec2(u_seed * 311.7, u_seed * 127.1));

    // Vertical fall: hashed offset + phase, wrapped via fract → seamless loop.
    float fallFrac = fract(h.y + u_fallPhase);
    float petalY = cellId.y * cellSize.y + latticeOrigin.y + fallFrac * cellSize.y;

    // Horizontal: cell origin (centered) + jitter + sinusoidal sway tied to the fall.
    float swayPhase = h.x * PF_TWO_PI + u_fallPhase * PF_TWO_PI;
    float petalX = cellId.x * cellSize.x + latticeOrigin.x
                 + (0.5 + (h.x - 0.5) * 0.4) * cellSize.x
                 + sin(swayPhase) * u_sway * cellSize.x;

    vec2 petalCenter = vec2(petalX, petalY);

    // Per-petal tumbling rotation advances with the fall.
    float rot = h.x * PF_TWO_PI + u_fallPhase * PF_TWO_PI;

    // Rotated-ellipse SDF in pixel space. rot2() from helpers2; the ellipse has
    // rx = radius, ry = 0.6*radius (petal-like). We scale the y axis so a plain
    // length() distance works against a unit circle of radius `radius`.
    float radius = u_petalSize * cellSize.x;
    vec2 local = rot2(-rot) * (fragCoord - petalCenter);
    local.y /= 0.6;                       // squash → ellipse
    float dist = length(local);

    // Edge: hard floor for the static byte-match branch, AA for the animated one.
    float alpha;
    if (u_modActive == 0.0) {
      // Static branch — hard edge, structurally matches CPU generate().
      alpha = dist <= radius ? 1.0 : 0.0;
    } else {
      // Animated branch — anti-aliased edge for clean motion.
      float aa = max(1.0, cellSize.x * 0.02);
      alpha = 1.0 - smoothstep(radius - aa, radius + aa, dist);
    }

    // Per-petal palette color from the 7-color fg pool (idx 1..7).
    int colorIdx = int(h.x * 7.0) + 1;
    colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);
    vec3 petalRGB = paletteRGB(colorIdx);

    rgb = mix(rgb, petalRGB, alpha);
  }

  outColor = vec4(rgb, 1.0);
}
