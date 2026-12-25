import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { PATTERN_SHADER_INCLUDES, assembleShader, libModules } from '@takazudo/zudo-patterns-sdk/glsl';
import { ShaderError, describeShaderError, uniformsFor, type UniformValue } from './gpu-inputs.ts';
import type { Recipe } from './recipe.ts';

// One triangle that covers the whole picture.
const VERTEX_SHADER = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 corner = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  v_uv = (corner + 1.0) * 0.5;
  gl_Position = vec4(corner, 0.0, 1.0);
}
`;

/** Draws the GPU version of patterns. Lives in the render worker. */
export class GpuRenderer {
  private readonly canvas = new OffscreenCanvas(1, 1);
  private readonly gl: WebGL2RenderingContext;
  private readonly programs = new Map<string, WebGLProgram>();

  constructor() {
    const gl = this.canvas.getContext('webgl2', { premultipliedAlpha: false, antialias: false });
    if (!gl) throw new Error('This browser has no WebGL 2 in workers, so it cannot show the GPU version.');
    this.gl = gl;
  }

  async render(
    pattern: PatternGenerator,
    recipe: Recipe,
    params: Record<string, number>,
  ): Promise<{ bitmap: ImageBitmap; renderMs: number }> {
    if (!pattern.gpu) throw new Error(`"${pattern.name}" has no GPU version.`);
    const { gl, canvas } = this;
    let program = this.programs.get(pattern.name);
    if (!program) {
      program = this.link(await pattern.gpu.loadFragSource());
      this.programs.set(pattern.name, program);
    }
    canvas.width = recipe.width;
    canvas.height = recipe.height;
    const started = performance.now();
    gl.viewport(0, 0, recipe.width, recipe.height);
    gl.useProgram(program);
    for (const [name, value] of Object.entries(uniformsFor(pattern, recipe, params))) this.setUniform(program, name, value);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.finish();
    const renderMs = performance.now() - started;
    return { bitmap: canvas.transferToImageBitmap(), renderMs };
  }

  private link(userSource: string): WebGLProgram {
    const { gl } = this;
    const program = gl.createProgram();
    this.attach(program, gl.VERTEX_SHADER, VERTEX_SHADER);
    this.attach(
      program,
      gl.FRAGMENT_SHADER,
      assembleShader({ userSource, includes: PATTERN_SHADER_INCLUDES, libModules }),
    );
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new ShaderError(`The shader does not link.\n${gl.getProgramInfoLog(program) ?? ''}`);
    return program;
  }

  private attach(program: WebGLProgram, type: GLenum, source: string): void {
    const { gl } = this;
    const shader = gl.createShader(type);
    if (!shader) throw new Error('The browser lost its graphics context. Reload the page.');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new ShaderError(describeShaderError(gl.getShaderInfoLog(shader) ?? '', source));
    gl.attachShader(program, shader);
  }

  private setUniform(program: WebGLProgram, name: string, value: UniformValue): void {
    const { gl } = this;
    // Null when the shader does not use it.
    const location = gl.getUniformLocation(program, name);
    if (location === null) return;
    if (typeof value === 'number') return gl.uniform1f(location, value);
    const [x, y, z, w] = value;
    if (value.length === 2) return gl.uniform2f(location, x, y);
    if (value.length === 3) return gl.uniform3f(location, x, y, z);
    if (value.length === 4) return gl.uniform4f(location, x, y, z, w);
    throw new Error(`Uniform ${name} has ${value.length} numbers. A pattern may pass 1 to 4.`);
  }
}
