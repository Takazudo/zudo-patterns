// =============================================================================
//   STANDARD PATTERN-PARAM TRANSFORM for GPU pattern fragment shaders
// =============================================================================
//
//   This lib chunk declares the `u_param*` uniforms and the
//   `patternFragCoord()` helper that mirror the canvas-context warp the CPU
//   path applies in `generate-on-canvas.ts` around `pattern.generate(ctx)`.
//
//   Topic 3.5 of the GPU Animated Patterns Composer epic (pgen#1227): GPU
//   patterns must paint identical pixels to their CPU twins for the same
//   `(zoom, translate, rotate, skew, useTranslate, crop)` inputs. CPU does
//   it by warping `ctx`; GPU does it by inverse-transforming `gl_FragCoord`
//   so the pattern body samples the right pre-transform coord per-fragment.
//
//   USAGE (in a pattern .frag):
//
//       void main() {
//         vec2 fragCoord = patternFragCoord();   // <-- replaces v_uv * u_resolution
//         // ... rest of the pattern in fragCoord coordinates.
//       }
//
//   The helper returns a coordinate in the SAME 0..u_resolution pixel space
//   the previous direct expression produced — no other change is needed
//   inside the pattern body. For an identity transform, patternFragCoord()
//   is exactly `v_uv * u_resolution`.
//
//   Math contract (must match `pattern-param-transform.ts` in @takazudo/
//   pattern-gen-core)
//   ----------------------------------------------------------------------
//   CPU forward matrix (no useTranslate branch):
//
//     M = T(c) · R · K · T(-c) · T(tx, ty)
//
//   so the GPU shader recovers the pattern coord with M⁻¹ applied to the
//   crop-remapped screen coord. `useTranslate=true` collapses to the same
//   inverse matrix for analytic shaders (no clipping) — see the JS-side
//   header comment for the rationale.
//
//   Crop / cover
//   ------------
//   `u_paramCrop = (x, y, w, h)` is the normalized 0..1 sub-region of the
//   *full* pattern that fills the canvas. The helper applies the crop
//   FIRST (mapping canvas v_uv into the full-pattern uv), then the
//   inverse param transform. This matches the CPU pipeline order: the
//   composer renders the full pattern, then the crop step extracts the
//   sub-region into the layer rect.
//
//   Identity uniform values (so binding the helper is harmless to a
//   shader that doesn't yet care): u_paramTranslate=(0,0), u_paramRotate=
//   (1,0,-0,1) [identity matrix packed], u_paramSkew=(0,0), u_paramCrop=
//   (0,0,1,1), u_paramCenter=(W/2, H/2). With those values
//   patternFragCoord() == v_uv * u_resolution.
// =============================================================================

uniform vec2  u_paramTranslate;     // (translateX*W, translateY*H) in pixels
uniform vec4  u_paramRotate;        // packed mat2 column-major: [cos, sin, -sin, cos]
uniform vec2  u_paramSkew;          // (tan(skewX), tan(skewY))
uniform float u_paramUseTranslate;  // 0.0 or 1.0; consumed by patterns that need the flag
uniform vec2  u_paramCenter;        // (W/2, H/2) — pivot for rotate/skew
uniform vec4  u_paramCrop;          // (cropX, cropY, cropW, cropH) all 0..1

/**
 * Inverse pattern-param transform — recovers the pattern-space pixel coord
 * the CPU `pattern.generate(ctx)` would have seen at this fragment.
 *
 * For shaders that have not yet been ported, the previous body
 *
 *     vec2 fragCoord = v_uv * u_resolution;
 *
 * is exactly equivalent to
 *
 *     vec2 fragCoord = patternFragCoord();
 *
 * when all `u_param*` uniforms are at their identity values.
 */
vec2 patternFragCoord() {
  // Origin alignment (pgen#2221): the fullscreen-quad emits v_uv with a
  // BOTTOM-LEFT origin (v_uv.y = 0 at the framebuffer bottom; see
  // fullscreen-quad.ts `v_uv = (a_position + 1) / 2`). But u_paramCrop.y,
  // u_paramCenter, and the JS-built focal points (e.g. concentration-lines
  // u_center.y = cy) are all authored in TOP-LEFT pixel space to match the
  // CPU/node-canvas `pattern.generate(ctx)` convention. Combining the two
  // frames directly inverted every GPU pattern vertically vs the canonical
  // CPU render (uncropped + cropped alike). Flip v_uv.y to top-left origin
  // here so the whole V-stage (crop remap → recenter → rotate/skew →
  // translate) operates in the same top-origin space the CPU path uses.
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
  // Step 1 — crop remap. Canvas uv (0..1, top-origin) → full-pattern uv via
  // the crop rect (x, y, w, h). When crop = (0, 0, 1, 1) this is the identity.
  vec2 fullUv = u_paramCrop.xy + uv * u_paramCrop.zw;
  vec2 px = fullUv * u_resolution;

  // Step 2 — recenter so rotate / skew pivot around (W/2, H/2).
  vec2 c = px - u_paramCenter;

  // Step 3 — inverse rotate. R⁻¹ = R^T = [[cos, sin], [-sin, cos]].
  // u_paramRotate = (cos, sin, -sin, cos) is the FORWARD matrix; we
  // transpose by swapping the off-diagonal entries.
  float cosA = u_paramRotate.x;
  float sinA = u_paramRotate.y;
  vec2 rotated = vec2(
    cosA * c.x + sinA * c.y,
    -sinA * c.x + cosA * c.y
  );

  // Step 4 — inverse skew.
  //   K   = [[1,    tanX], [tanY,    1]]
  //   K⁻¹ = (1 / (1 - tanX*tanY)) * [[1, -tanX], [-tanY, 1]]
  float tanX = u_paramSkew.x;
  float tanY = u_paramSkew.y;
  float det = 1.0 - tanX * tanY;
  // Avoid div-by-zero when det == 0 (degenerate skew, |skewX|+|skewY| == 90°).
  // Composer UI clamps skew to ±45° so we never hit this in practice; the
  // guard keeps a runaway upstream from NaN-painting the canvas.
  float safeDet = abs(det) < 1e-6 ? 1.0 : det;
  vec2 unskewed = vec2(
    rotated.x - tanX * rotated.y,
    -tanY * rotated.x + rotated.y
  ) / safeDet;

  // Step 5 — un-recenter, then undo the inner translate.
  return unskewed + u_paramCenter - u_paramTranslate;
}
