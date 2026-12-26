// Shows pages and turns them. The sheet being turned is a real curved surface:
// a mesh wrapped round a cylinder whose edge follows the finger.
//
// A scene is { half, w, h, spine, under: [left, right], over: [left, right], leaf, slide }
// where pages are canvases (or null for "no page there") and
// leaf is { front, back, gx, gy, fx, fy }: the grabbed point g on the paper's edge and where it is now, f.

const VERT = `
attribute vec2 a;
uniform vec2 view, org, size, n;
uniform float c, R, bend, lay;
varying vec2 uv, q;
void main() {
  uv = a;
  vec2 p = org + a * size;
  q = p;
  float z = 0.0;
  if (bend > 0.5) {
    float d = dot(n, p) - c;
    if (d > 0.0) {
      float ang = min(d / R, 3.14159265);
      if (d < 3.14159265 * R) { p += n * (R * sin(ang) - d); z = R * (1.0 - cos(ang)); }
      else { p += n * (3.14159265 * R - 2.0 * d); z = 2.0 * R; }
    }
  }
  vec2 mid = view * 0.5;
  p = mid + (p - mid) * (1.0 + z / 2600.0);
  gl_Position = vec4(p.x / view.x * 2.0 - 1.0, 1.0 - p.y / view.y * 2.0, lay - z / 1000.0, 1.0);
}`;

const FRAG = `
precision highp float;
uniform sampler2D front, back;
uniform vec2 n, box0, box1;
uniform float c, R, bend, lift, hasBack, shadeOn, alpha, dark;
uniform vec3 paper;
varying vec2 uv, q;
float boxDist(vec2 p) {
  vec2 m = (box0 + box1) * 0.5, e = (box1 - box0) * 0.5, d = abs(p - m) - e;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}
void main() {
  vec3 col;
  float shade = 1.0, d = dot(n, q) - c;
  float ang = bend > 0.5 ? clamp(d / R, 0.0, 3.14159265) : 0.0;
  if (bend > 0.5 && ang > 1.5708) {
    float t = (ang - 1.5708) / 1.5708;
    if (hasBack > 0.5) col = texture2D(back, vec2(1.0 - uv.x, uv.y)).rgb;
    else col = mix(paper, texture2D(front, uv).rgb, 0.10);
    shade = mix(0.70, 1.0, smoothstep(0.0, 0.85, t)) + 0.05 * sin(t * 3.14159) * lift;
  } else {
    col = texture2D(front, uv).rgb;
    if (bend > 0.5) shade = 1.0 + 0.035 * sin(2.0 * ang) - 0.26 * (1.0 - cos(ang));
  }
  if (shadeOn > 0.5 && ang < 1.5708) {
    float k;
    if (bend < 0.5 && d > 0.0) k = (0.42 + dark) * exp(-max(d - R, 0.0) / (R * 1.25 + 4.0));
    else {
      // Which part of the turned flap hangs over this spot, and how close is its edge?
      float over = ang > 0.0 ? R * (3.14159265 - ang) : 3.14159265 * R - d;
      vec2 r = q + n * (over - d) - vec2(0.0, R * 0.15);
      k = (0.30 + dark) * (1.0 - smoothstep(-R * 0.2, R * 0.9 + 5.0, boxDist(r))) * (1.0 - ang / 1.5708);
    }
    shade *= 1.0 - k * lift;
  }
  gl_FragColor = vec4(col * shade, 1.0) * alpha;
}`;

const NX = 120, NY = 120;

export class PageStage {
  constructor(canvas) {
    this.canvas = canvas;
    this.desk = [0, 0, 0]; this.paper = [1, 1, 1]; this.dark = 0;
    this.gl = canvas.getContext('webgl', { antialias: true, alpha: false, depth: true, powerPreference: 'low-power' });
    if (!this.gl) { this.flat = canvas.getContext('2d'); return; }
    this.setup();
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.setup(); this.onrestore?.(); });
  }

  get canCurl() { return !!this.gl; }

  setup() {
    const gl = this.gl;
    this.tex = new Map();
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(prog, s);
    }
    gl.linkProgram(prog); gl.useProgram(prog);
    this.u = {};
    const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) ?? 0;
    for (let i = 0; i < count; i++) { const { name } = gl.getActiveUniform(prog, i); this.u[name] = gl.getUniformLocation(prog, name); }

    const verts = [], idx = [];
    for (let y = 0; y <= NY; y++) for (let x = 0; x <= NX; x++) verts.push(x / NX, y / NY);
    for (let y = 0; y < NY; y++) for (let x = 0; x < NX; x++) {
      const i = y * (NX + 1) + x;
      idx.push(i, i + 1, i + NX + 1, i + 1, i + NX + 2, i + NX + 1);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    this.count = idx.length;
    const a = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1i(this.u.front, 0); gl.uniform1i(this.u.back, 1);
  }

  resize(w, h, dpr) {
    this.w = w; this.h = h;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
  }

  // Textures are kept per page canvas; page.stamp changes when the page is redrawn.
  bind(unit, page) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    let t = this.tex.get(page);
    if (!t) {
      t = { id: gl.createTexture() };
      this.tex.set(page, t);
      gl.bindTexture(gl.TEXTURE_2D, t.id);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    } else gl.bindTexture(gl.TEXTURE_2D, t.id);
    if (t.stamp !== page.stamp) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, page);
      t.stamp = page.stamp;
    }
  }

  warm(page) { if (this.gl && !this.lost && page) this.bind(0, page); }

  forget(page) {
    const t = this.tex?.get(page);
    if (t) { this.gl.deleteTexture(t.id); this.tex.delete(page); }
  }

  draw(scene) {
    if (this.lost) return;
    if (!this.gl) return this.drawFlat(scene);
    const { gl, u } = this;
    const { half, spine, h, leaf, slide } = scene;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(...this.desk, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform2f(u.view, this.w, this.h);
    gl.uniform3f(u.paper, ...this.paper);
    gl.uniform1f(u.dark, this.dark);

    const curl = leaf && curlOf(leaf, spine, half, h);
    if (curl) {
      gl.uniform2f(u.n, curl.nx, curl.ny); gl.uniform1f(u.c, curl.c); gl.uniform1f(u.R, curl.R);
      gl.uniform1f(u.lift, curl.lift);
      gl.uniform2f(u.box0, spine, 0); gl.uniform2f(u.box1, spine + half, h);
    } else { gl.uniform2f(u.n, 1, 0); gl.uniform1f(u.c, 0); gl.uniform1f(u.R, 1); gl.uniform1f(u.lift, 0); }
    gl.uniform1f(u.shadeOn, curl ? 1 : 0);

    const page = (canvas, x, lay, bend, alpha = 1) => {
      this.bind(0, canvas);
      gl.uniform2f(u.org, x, 0); gl.uniform2f(u.size, half, h);
      gl.uniform1f(u.lay, lay); gl.uniform1f(u.bend, bend); gl.uniform1f(u.alpha, alpha);
      gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0);
    };
    const pair = ([l, r], dx, lay, alpha) => {
      if (l) page(l, spine - half + dx, lay, 0, alpha);
      if (r) page(r, spine + dx, lay, 0, alpha);
    };
    if (slide) {
      pair(scene.under, slide.under, 0.9);
      pair(scene.over, slide.over, 0.5);
      return;
    }
    pair(scene.under, 0, 0.9);
    if (curl) {
      if (leaf.back) this.bind(1, leaf.back);
      gl.uniform1f(u.hasBack, leaf.back ? 1 : 0);
      page(leaf.front, spine, 0.5, 1);
    }
  }

  drawFlat({ under, over, half, spine, h, slide }) {
    const g = this.flat, k = this.canvas.width / this.w;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.fillStyle = `rgb(${this.desk.map(v => v * 255)})`; g.fillRect(0, 0, this.w, this.h);
    const pair = ([l, r], dx) => { if (l) g.drawImage(l, spine - half + dx, 0, half, h); if (r) g.drawImage(r, spine + dx, 0, half, h); };
    pair(under, slide?.under ?? 0);
    if (slide) pair(over, slide.over);
  }
}

const step = t => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };

// Turn "this point of the edge is now under the finger" into a fold line and a curl radius.
export function curlOf({ gx, gy, fx, fy }, spine, w, h) {
  let dx = Math.max(0.01, gx - fx), dy = gy - fy;
  dy = Math.max(-dx * 0.55, Math.min(dx * 0.55, dy));
  const dist = Math.hypot(dx, dy), nx = dx / dist, ny = dy / dist;
  const near = step(dist / (w * 0.45)), far = step((2 * w - dx) / (w * 0.7));
  const lift = Math.min(near, far);
  const R = Math.max(0.4, w * 0.1 * lift);
  let c = nx * gx + ny * gy - (dist + Math.PI * R) / 2;
  if (R < 1) c = nx * gx + ny * gy - dist / 2;
  // The sheet is bound at the spine, so the fold may never pass it.
  c = Math.max(c, nx * spine + Math.max(0, ny * h));
  return { nx, ny, c, R, lift: Math.min(1, lift * 1.6) };
}
