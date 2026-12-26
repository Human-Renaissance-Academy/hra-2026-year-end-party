/*
 * 여러 명 배경 지우기 (Web Worker, 기기 안에서만 실행)
 * 1) 얼굴을 찾아 사람 수와 위치를 안다        (YuNet)
 * 2) 사진 전체와 사람마다 확대한 조각에서 사람을 찾는다 (PP-HumanSeg)
 * 3) 머리카락 같은 가장자리를 다듬는다        (MODNet, 사진에만)
 */
importScripts('vendor/ort/ort.wasm.min.js');
ort.env.wasm.wasmPaths = new URL('vendor/ort/', location.href).href;
ort.env.wasm.numThreads = 1;
const load = (n) => ort.InferenceSession.create(new URL(`vendor/models/${n}.onnx`, location.href).href, { executionProviders: ['wasm'] });
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (v, a, b) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
let people, face, matte;

// 사진 일부를 w×h로 줄여 모델 입력을 만든다 (2×2 평균)
function input(img, [x0, y0, x1, y1], w, h, norm, bgr) {
  const out = new Float32Array(3 * w * h), n = w * h, sx = (x1 - x0) / w, sy = (y1 - y0) / h, d = img.data, W = img.width, H = img.height;
  const pick = (x, y, c) => {
    const X = clamp(x, 0, W - 1), Y = clamp(y, 0, H - 1), a = X | 0, b = Y | 0, fx = X - a, fy = Y - b, i = (b * W + a) * 4 + c, r = a < W - 1 ? 4 : 0, u = b < H - 1 ? W * 4 : 0;
    return (d[i] * (1 - fx) + d[i + r] * fx) * (1 - fy) + (d[i + u] * (1 - fx) + d[i + u + r] * fx) * fy;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let v = 0;
    for (const j of [.25, .75]) for (const i of [.25, .75]) v += pick(x0 + (x + i) * sx - .5, y0 + (y + j) * sy - .5, c);
    out[(bgr ? 2 - c : c) * n + y * w + x] = norm ? v / 4 / 127.5 - 1 : v / 4;
  }
  return new ort.Tensor('float32', out, [1, 3, h, w]);
}
const run = async (s, t) => s.run({ [s.inputNames[0]]: t });
// 작은 결과를 좌표로 읽는다
const reader = (m, w, h) => (u, v) => {
  const x = clamp(u * w - .5, 0, w - 1), y = clamp(v * h - .5, 0, h - 1), a = x | 0, b = y | 0, c = Math.min(a + 1, w - 1), e = Math.min(b + 1, h - 1), fx = x - a, fy = y - b;
  return (m[b * w + a] * (1 - fx) + m[b * w + c] * fx) * (1 - fy) + (m[e * w + a] * (1 - fx) + m[e * w + c] * fx) * fy;
};
async function segment(img, box) {
  const o = Object.values(await run(people, input(img, box, 192, 192, true)))[0].data;
  return o.subarray(192 * 192);
}
async function faces(img, min = .7) {
  const S = 640, k = S / Math.max(img.width, img.height), r = await run(face, input(img, [0, 0, S / k, S / k], S, S, false, true)), found = [];
  for (const s of [8, 16, 32]) {
    const cls = r[`cls_${s}`].data, obj = r[`obj_${s}`].data, b = r[`bbox_${s}`].data, n = S / s;
    for (let i = 0; i < cls.length; i++) {
      const p = Math.sqrt(clamp(cls[i], 0, 1) * clamp(obj[i], 0, 1)); if (p < min) continue;
      const w = Math.exp(b[i * 4 + 2]) * s, h = Math.exp(b[i * 4 + 3]) * s, x = (i % n + b[i * 4]) * s - w / 2, y = ((i / n | 0) + b[i * 4 + 1]) * s - h / 2;
      if (x + w / 2 < img.width * k && y + h / 2 < img.height * k) found.push({ p, x: x / k, y: y / k, w: w / k, h: h / k });
    }
  }
  const keep = [];
  for (const f of found.sort((a, b) => b.p - a.p)) {
    if (keep.every((q) => { const i = Math.max(0, Math.min(f.x + f.w, q.x + q.w) - Math.max(f.x, q.x)) * Math.max(0, Math.min(f.y + f.h, q.y + q.h) - Math.max(f.y, q.y)); return i / (f.w * f.h + q.w * q.h - i) < .3; })) keep.push(f);
  }
  // 멀리 지나가는 사람은 빼고, 큰 얼굴부터 열두 명까지
  const big = Math.max(0, ...keep.map((f) => f.h));
  return keep.filter((f) => f.h > big * .35).sort((a, b) => b.h - a.h).slice(0, 12);
}
// 정사각 창의 최솟값·최댓값 (가로 뒤 세로)
function spread(src, W, H, r, max) {
  const f = max ? Math.max : Math.min, go = (s, line, len, step, jump) => {
    const o = new Float32Array(s.length);
    for (let l = 0; l < line; l++) for (let i = 0; i < len; i++) { let v = s[l * jump + i * step]; for (let j = Math.max(0, i - r), e = Math.min(len - 1, i + r); j <= e; j++) v = f(v, s[l * jump + j * step]); o[l * jump + i * step] = v; }
    return o;
  };
  return go(go(src, H, W, 1, W), W, H, W, 1);
}
function blur(src, W, H, r) {
  const go = (s, line, len, step, jump) => {
    const o = new Float32Array(s.length);
    for (let l = 0; l < line; l++) { let sum = 0, n = 0; for (let i = 0; i < Math.min(r, len); i++) { sum += s[l * jump + i * step]; n++; }
      for (let i = 0; i < len; i++) { if (i + r < len) { sum += s[l * jump + (i + r) * step]; n++; } if (i - r - 1 >= 0) { sum -= s[l * jump + (i - r - 1) * step]; n--; } o[l * jump + i * step] = sum / n; } }
    return o;
  };
  return go(go(src, H, W, 1, W), W, H, W, 1);
}
// 얼굴이 없는 작은 얼룩(가방, 액자, 의자)은 지운다
function clean(S, W, H, F) {
  const label = new Int32Array(W * H), size = [0], stack = new Int32Array(W * H); let n = 0;
  for (let p = 0; p < S.length; p++) {
    if (label[p] || S[p] <= .4) continue; n++; let top = 0, c = 0; stack[top++] = p; label[p] = n;
    while (top) { const q = stack[--top], x = q % W; c++; for (const t of [x ? q - 1 : -1, x < W - 1 ? q + 1 : -1, q - W, q + W]) if (t >= 0 && t < S.length && !label[t] && S[t] > .4) { label[t] = n; stack[top++] = t; } }
    size.push(c);
  }
  const big = Math.max(...size), has = new Set();
  for (const f of F) for (let y = .2; y < 1; y += .2) for (let x = .2; x < 1; x += .2) { const l = label[clamp((f.y + f.h * y) | 0, 0, H - 1) * W + clamp((f.x + f.w * x) | 0, 0, W - 1)]; if (l) has.add(l); }
  const bad = new Float32Array(S.length); let any = false;
  for (let p = 0; p < S.length; p++) { const l = label[p]; if (l && size[l] < big * .12 && !has.has(l)) { bad[p] = 1; any = true; } }
  if (any) { const wide = spread(bad, W, H, 4, true); for (let p = 0; p < S.length; p++) if (wide[p]) S[p] = 0; }
}
async function photo(img) {
  const { width: W, height: H } = img, N = W * H, all = [0, 0, W, H], F = await faces(img);
  const S = new Float32Array(N), T = new Float32Array(N).fill(1), whole = reader(await segment(img, all), 192, 192);
  for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) S[p] = whole((x + .5) / W, (y + .5) / H);
  for (const f of F) { // 사람마다 확대해서 다시 본다
    const s = Math.max(f.w, f.h), cx = f.x + f.w / 2, b = [Math.max(0, cx - s * 2.6) | 0, Math.max(0, f.y - s * 1.2) | 0, Math.min(W, cx + s * 2.6) | 0, Math.min(H, f.y + s * 4.6) | 0], w = b[2] - b[0], h = b[3] - b[1];
    if (w < 16 || h < 16) continue;
    const at = reader(await segment(img, b), 192, 192);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const ex = Math.min(b[0] ? x + 1 : 1e9, b[2] < W ? w - x : 1e9) / (.18 * w), ey = Math.min(b[1] ? y + 1 : 1e9, b[3] < H ? h - y : 1e9) / (.18 * h), g = 3 * clamp(Math.min(ex, ey), 0, 1), p = (y + b[1]) * W + x + b[0];
      S[p] += g * at((x + .5) / w, (y + .5) / h); T[p] += g;
    }
  }
  for (let p = 0; p < N; p++) S[p] /= T[p];
  clean(S, W, H, F);
  const A = new Uint8ClampedArray(N); let area = 0;
  if (matte) {
    const k = 512 / Math.min(W, H), w = Math.round(W * k / 32) * 32, h = Math.round(H * k / 32) * 32, m = Object.values(await run(matte, input(img, all, w, h, true)))[0].data, at = reader(m, w, h);
    const M = new Float32Array(N), B = new Float32Array(N), r = Math.max(3, Math.min(W, H) * .018 | 0);
    for (let y = 0, p = 0; y < H; y++) for (let x = 0; x < W; x++, p++) { M[p] = clamp(at((x + .5) / W, (y + .5) / H), 0, 1); B[p] = S[p] > .5 ? 1 : 0; }
    const core = spread(B, W, H, r, false), near = spread(B, W, H, r, true), mc = new Float32Array(N);
    for (let p = 0; p < N; p++) { if (S[p] > .12 && M[p] > .5) near[p] = 1; mc[p] = M[p] * core[p]; }
    const num = blur(mc, W, H, r * 3), den = blur(core, W, H, r * 3), cs = blur(core, W, H, r >> 1), ns = blur(near, W, H, r >> 1);
    // 어두운 머리카락이 배경에 묻히지 않게 머리 둘레는 사람 모델도 함께 믿는다
    const head = new Float32Array(N);
    for (const f of F) for (let y = Math.max(0, f.y - f.h * .7 | 0); y < Math.min(H, f.y + f.h); y++) for (let x = Math.max(0, f.x - f.w * .4 | 0); x < Math.min(W, f.x + f.w * 1.4); x++) head[y * W + x] = 1;
    for (let p = 0; p < N; p++) {
      const t = den[p] > .01 ? smooth(num[p] / den[p], .6, .9) : 0, soft = smooth(S[p], .3, .7); let band = t * M[p] + (1 - t) * soft;
      if (head[p]) band = Math.max(band, smooth(S[p], .55, .85));
      A[p] = 255 * clamp(Math.max(band * ns[p], cs[p] * core[p]), 0, 1);
    }
  } else for (let p = 0; p < N; p++) A[p] = 255 * smooth(S[p], .3, .7);
  for (let p = 0; p < N; p++) if (A[p] > 127) area++;
  return { alpha: A, people: F.length, none: area < N * .004 };
}
// 미리보기: 앞 화면과 섞어 깜박임을 줄인다
let before = null, crowd = 0, tick = 0;
async function preview(img) {
  const m = await segment(img, [0, 0, img.width, img.height]), A = new Uint8ClampedArray(192 * 192);
  if (tick++ % 12 === 0) crowd = (await faces(img)).length;
  if (!before) before = Float32Array.from(m);
  for (let i = 0; i < A.length; i++) { const d = Math.abs(m[i] - before[i]); before[i] += (m[i] - before[i]) * (d > .5 ? .85 : .5); A[i] = 255 * smooth(before[i], .3, .7); }
  return { alpha: A, people: crowd };
}
onmessage = async ({ data: { id, kind, img } }) => {
  try {
    let out = {};
    if (kind === 'open' || kind === 'openPhoto') {
      [people, face] = await Promise.all([load('people'), load('face')]);
      if (kind === 'openPhoto') matte = await load('matte').catch((e) => { console.warn('matte', e); return null; });
    } else out = await (kind === 'photo' ? photo(img) : preview(img));
    postMessage({ id, ...out }, out.alpha ? [out.alpha.buffer] : []);
  } catch (e) { postMessage({ id, error: String(e?.message || e) }); }
};
