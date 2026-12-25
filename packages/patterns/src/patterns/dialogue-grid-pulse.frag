// =============================================================================
//   dialogue-grid-pulse — rounded dialogue boxes pulsing in a traveling wave
//   Fukidashi family, animated batch #6 (pgen#3232) — epic pgen#3226
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion.
//
//   NO TIME MATH — motion comes from the host-resolved u_pulsePhase uniform.
//   Each cell's pulse argument is offset by its lattice position, so a wave of
//   "swell" travels across the grid as u_pulsePhase advances. Default 0 ⇒ static
//   output matching the CPU generate() u_modActive==0.0 branch.
//
//   VISUAL:
//     A grid of outlined rounded dialogue boxes with OPEN (background) interiors.
//     Each box scales by 1 + amp*sin(pulseArg); pulseArg = u_pulsePhase +
//     dot(cellId, dir)*u_waveScale, so the swell ripples diagonally across cells.
//     The outline is the thin band where the rounded-box field crosses 0.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     pixel-for-pixel: same rounded-box distance, same wave offset, same hard
//     outline threshold (no smoothing).

// Cell size in pixels (= baseCell / granularity, folded host-side).
uniform float u_cell;
// Box half-extent as a fraction of the half-cell (pre-pulse).
uniform float u_boxSize;
// Corner radius in pixels (pre-pulse).
uniform float u_corner;
// Outline thickness in pixels.
uniform float u_stroke;
// Pulse amplitude (fraction of size swing).
uniform float u_amp;
// Spatial frequency of the traveling wave across the lattice.
uniform float u_waveScale;
// Host-resolved pulse phase in radians. Neutral = 0 → static. NO time math.
uniform float u_pulsePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 cellId = floor(fragCoord / u_cell);
  vec2 inCell = fragCoord - cellId * u_cell;

  float halfCell = u_cell * 0.5;

  // Traveling wave: this cell's pulse argument offset by its lattice position.
  float wavePos = dot(cellId, vec2(0.6, 0.4)) * u_waveScale;
  float pulseArg = u_pulsePhase + wavePos;
  float pulse = 1.0 + u_amp * sin(pulseArg);

  // Rounded-box signed distance, centered in the cell. b = half-extents.
  vec2 b = vec2(u_boxSize * halfCell * pulse);
  float corner = u_corner * pulse;
  vec2 p = inCell - vec2(halfCell, halfCell);
  vec2 q = abs(p) - (b - vec2(corner));
  float boxDist = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - corner;

  // Per-cell ink color from cell coords (seed-free for CPU↔GPU parity).
  float h = abs(cellId.x * 0.41 + cellId.y * 0.58);
  int idx = int(mod(floor(h * 7.0), 7.0)) + 1;
  idx = clamp(idx, 1, PALETTE_SIZE - 1);
  vec3 ink = paletteRGB(idx);
  vec3 bg = paletteRGB(0);

  // Distance from the outline (boxDist == 0 crossing), in pixels.
  float ringDist = abs(boxDist);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard outline threshold, must match CPU generate() exactly.
    rgb = (ringDist < u_stroke) ? ink : bg;
  } else {
    // Animated branch — soften the outline edge for a smoother pulse.
    float a = 1.0 - smoothstep(u_stroke * 0.5, u_stroke * 1.5, ringDist);
    rgb = mix(bg, ink, a);
  }

  outColor = vec4(rgb, 1.0);
}
