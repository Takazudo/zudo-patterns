// =============================================================================
//   wave-interference — unified GPU pattern (formerly wave-interference-drift)
//   Param Modulation epic pgen#2056, Batch 3
// =============================================================================
//
//   This file is the user-source half of the assembled fragment shader. The
//   shader loader (packages/sdk/src/glsl/assemble.ts) prepends the
//   standard lib chunks (precision, uniforms, hash, noise2d, fbm, palette)
//   so this file MUST NOT redeclare them — it just references the names.
//
//   Standard inputs consumed (from the assembled library):
//     u_resolution, u_palette[24], patternFragCoord(), outColor
//
//   Pattern-specific uniforms below — bound JS-side by buildUniforms() in
//   wave-interference.ts. See lib/uniforms.glsl + UNIFORMS.md for the contract.
//
//   UNIFICATION NOTE: this shader replaces the former wave-interference-drift.frag.
//   The internal time math (`globalPhase = 2π·u_timeSec/DURATION_SEC`) is REMOVED.
//   The host (use-gpu-canvas) runs resolveModulatedParams before calling
//   buildUniforms, so `u_wavePhase` already holds the per-frame resolved value.
//   The shader contains NO time math.
//
//   CPU/GPU PARITY:
//
//   buildUniforms resolves the same canonical source table consumed by the
//   Canvas fallback and uploads its normalized positions, frequencies, phases,
//   amplitudes, and total-amplitude normalizer. No shader-local source hashing
//   remains, so both lanes render the same major wave fronts and palette bands.

// Maximum source count supported by this shader.
// Must be >= the max value of the `sourceCount` slider param (12).
const int MAX_SOURCES = 12;

// Passed from buildUniforms():
// u_sourceCount is bound as a float via gl.uniform1f (the runtime's scalar
// branch) because the UniformMap contract maps `number` → uniform1f. The
// shader converts to int on first use. Range is always an integer 2..12.
uniform float u_sourceCount;   // effective source count (2..12), passed as float
// Already-modulated wave phase offset (resolveModulatedParams ran host-side).
// Neutral value 0 = the static canonical source field.
uniform float u_wavePhase;
// xy = normalized source position, z = final frequency, w = static phase.
uniform vec4 u_sources[MAX_SOURCES];
uniform float u_amplitudes[MAX_SOURCES];
uniform float u_totalAmplitude;

void main() {
  // Pixel-space coordinate. patternFragCoord() (lib/transform.glsl)
  // applies the inverse pattern-param transform — translate/rotate/skew/
  // crop come from the layer's PatternLayerData (Topic 3.5 / pgen#1227).
  // Identity-uniform value is exactly `v_uv * u_resolution`.
  vec2 fragCoord = patternFragCoord();

  // Convert u_sourceCount (bound as float) to int for the loop comparison.
  int activeCount = int(u_sourceCount);

  // Accumulate wave contributions from all sources.
  float sum = 0.0;

  for (int i = 0; i < MAX_SOURCES; i++) {
    // Skip sources beyond the active count. GLSL loop bounds must be
    // a compile-time constant, so we use a conditional break instead.
    if (i >= activeCount) break;

    vec4 source = u_sources[i];
    vec2 sourcePosition = source.xy * u_resolution;
    float amplitude = u_amplitudes[i];

    float dx = fragCoord.x - sourcePosition.x;
    float dy = fragCoord.y - sourcePosition.y;
    float dist = sqrt(dx * dx + dy * dy);

    // Mirrors CPU: sum += amplitude * sin(dist*frequency + phase - wavePhase)
    // wavePhase is the already-modulated global phase offset (host-resolved).
    // At wavePhase=0 this is the static canonical source field.
    sum += amplitude * sin(dist * source.z + source.w - u_wavePhase);
  }

  // Normalize to [0, 1] — mirrors: (sum / totalAmplitude + 1) / 2.
  float normalized = u_totalAmplitude > 0.0
      ? (sum / u_totalAmplitude + 1.0) * 0.5
      : 0.5;

  // Map to the same discrete 8-color bucket used by Canvas. Keeping this hard
  // floor during modulation preserves short-palette structural bands instead
  // of introducing GPU-only interpolated colors.
  float f = normalized * float(PALETTE_SIZE - 1);
  int colorIdx = clamp(int(floor(f)), 0, PALETTE_SIZE - 1);
  vec3 rgb = paletteRGB(colorIdx);
  outColor = vec4(rgb, 1.0);
}
