// =============================================================================
//   metaballs — merging distance-field blobs
//   GLSL Animated Patterns epic pgen#2522, sub pgen#2534
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord(); the
//   `helpers2` chunk provides smin(); `hash` provides hash22().
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//   u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_orbitPhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_orbitPhase already holds the per-frame value.
//     At u_orbitPhase=0 (neutral) every center sits at its initial hash angle,
//     so the output matches CPU generate() at orbitPhase=0.
//
//   VISUAL:
//     N metaball centers scattered via hash22, each orbiting its anchor by an
//     angle advanced by u_orbitPhase. The scalar field is the sum of inverse-
//     distance falloffs from every center, merged with smin() so neighbouring
//     blobs bulge into one another. A smoothstep threshold carves bold filled
//     blobs in palette colours over the background.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the field threshold uses a hard step() so the
//     GPU output matches the CPU generate() (which uses a hard >= compare).
//     When u_modActive == 1.0 the threshold is a smoothstep for anti-aliased,
//     smoothly-merging edges during animation.

// Number of metaball centers (count after granularity fold). Each center is a
// moving blob. More centers → busier field that merges into larger masses.
uniform float u_count;

// Falloff radius per center in pixels (after granularity fold). Larger →
// fatter blobs that merge sooner.
uniform float u_radius;

// smin blend width in field units — controls how softly neighbouring blobs
// fuse. Larger → mushier merges.
uniform float u_blend;

// Already-modulated global orbit phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → centers at their initial hash angle. NO time math.
uniform float u_orbitPhase;

const float MB_PI = 3.14159265358979323846;
const int MB_MAX_COUNT = 24;

// Anchor + per-center data derived from hash22, identical to CPU generate().
// Returns the current center position in pixels for center index i.
vec2 metaballCenter(int i, vec2 res) {
  float fi = float(i);
  // Two decorrelated hash draws: one for the anchor, one for orbit params.
  vec2 ha = hash22(vec2(fi * 1.37 + u_seed * 71.3, fi * 2.11 + u_seed * 113.7));
  vec2 hb = hash22(vec2(fi * 3.53 + u_seed * 17.9, fi * 0.91 + u_seed * 251.1));

  // Anchor inset from the edges so blobs stay mostly on-canvas.
  vec2 anchor = (vec2(0.1) + ha * 0.8) * res;

  // Orbit: integer-ish cycle count keeps the loop seamless; the initial angle
  // is hb.x so u_orbitPhase=0 reproduces the static layout.
  float cycles = floor(hb.y * 3.0) + 1.0;
  float angle = u_orbitPhase * cycles + hb.x * 2.0 * MB_PI;

  // Orbit radius scaled to the smaller canvas dimension so it reads at any size.
  float orbit = (0.06 + hb.x * 0.10) * min(res.x, res.y);

  return anchor + vec2(cos(angle), sin(angle)) * orbit;
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();
  vec2 res = u_resolution;

  int count = int(u_count);
  count = clamp(count, 1, MB_MAX_COUNT);

  // Accumulate an additive inverse-distance field AND track a smin-merged
  // distance field so blobs visibly fuse. The additive field drives the
  // threshold; the nearest center drives the blob colour.
  float field = 0.0;       // sum of inverse-distance falloffs
  float mergedDist = 1.0e9; // smin of all distances (for soft merge shaping)
  float nearest = 1.0e9;    // hard nearest distance (for colour pick)
  int nearestIdx = 0;

  for (int i = 0; i < MB_MAX_COUNT; i++) {
    if (i >= count) break;
    vec2 c = metaballCenter(i, res);
    float d = length(fragCoord - c);

    // Inverse-square-ish falloff normalised by radius: 1 at centre, →0 far off.
    float r = u_radius;
    float contrib = (r * r) / (d * d + r * r * 0.15);
    field += contrib;

    // smin folds the raw distances together so close centers share one soft
    // basin — this is what makes adjacent blobs bulge into each other.
    mergedDist = smin(mergedDist, d, u_blend);

    if (d < nearest) {
      nearest = d;
      nearestIdx = i;
    }
  }

  // Shape the threshold input using both the additive field and the merged
  // distance: the merged distance pulls the edge outward where centers cluster.
  float mergeBoost = u_radius / (mergedDist + u_radius);
  float value = field + mergeBoost; // higher inside / between close blobs

  // Threshold: value >= 1.0 is "inside a blob". Static uses a hard step so the
  // GPU matches the CPU hard >= compare; animated uses smoothstep for AA edges.
  float mask;
  if (u_modActive == 0.0) {
    mask = step(1.0, value);
  } else {
    mask = smoothstep(1.0 - 0.25, 1.0 + 0.25, value);
  }

  // Blob colour: pick a foreground palette slot from the nearest center's hash.
  float ch = hash22(vec2(float(nearestIdx) * 5.21 + u_seed * 33.0,
                         float(nearestIdx) * 9.73 + u_seed * 77.0)).x;
  int colorIdx = int(ch * float(PALETTE_SIZE - 1)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(colorIdx);
  outColor = vec4(mix(bg, fg, mask), 1.0);
}
