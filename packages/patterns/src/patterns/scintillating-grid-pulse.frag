// =============================================================================
//   scintillating-grid-pulse — Hermann/scintillating grid with pulsing intersection disks
//   Batch 281 — optical-illusions +5 (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_pulsePhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same disk radius, same hard region bucketing).
//
//   Scintillating grid: dark cells, light bars between them, bright disks at the
//   bar intersections. The disks pulse in radius → flickering illusory dots.

// Cell pitch in pixels = baseCell / granularity (folded host-side).
uniform float u_cell;
// Bar (grid-line) half-thickness as a fraction of the cell pitch.
uniform float u_bar;
// Host-resolved disk radius (fraction of cell pitch). Neutral = 0 → no disks (static). NO time math.
uniform float u_pulsePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 g = fract(fragCoord / u_cell);             // 0..1 within the cell

  // A pixel sits on a light BAR if it is near either grid node line.
  vec2 dNode = min(g, 1.0 - g);                   // distance to nearest grid node
  bool onBar = dNode.x < u_bar || dNode.y < u_bar;

  // Distance (in cell units) to the nearest intersection node.
  float nodeDist = length(dNode);
  // Disk radius pulses with the phase; abs() keeps it non-negative so a sine
  // LFO swinging through 0 makes the disks grow-shrink-grow (radius 0 = static).
  float radius = abs(u_pulsePhase);
  bool onDisk = nodeDist < radius;

  // Region → discrete palette bucket. Cell interior = 1, bar = 2, disk = 4.
  float region = onDisk ? 4.0 : (onBar ? 2.0 : 1.0);
  float bucketF = floor(region);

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
    // Soften the disk edge slightly while animating; bars/cells stay crisp.
    float t = onDisk ? smoothstep(radius, radius * 0.6, nodeDist) : 0.0;
    rgb = mix(paletteRGB(i0), paletteRGB(i1), t);
  }

  outColor = vec4(rgb, 1.0);
}
