// ============================================================
// gesture-learn.js — 交互式手势学习引擎（零依赖，纯 JS）
// ------------------------------------------------------------
// 能力：
//   1. 从 MediaPipe 的 21 个关键点提取「旋转 / 尺度 / 平移不变」特征
//   2. k-NN 即时学习：每次「更正」立刻生效，无需训练
//   3. 轻量神经网络：点「训练」在浏览器内 SGD 训练，提升泛化
//   4. 实时 HUD：当前识别类别 + 置信度 + 各类别概率条
//   5. 记忆库：localStorage 持久化，支持导入 / 导出 / 清空
//   6. ML 接管：开启后用识别结果覆盖规则判定，驱动圣诞树
// ------------------------------------------------------------
// 依赖：仅 store.js（读取 gesture 状态写回预测结果）
// ============================================================

import { gesture, bus, clamp, dist } from "./store.js";

/* --------------------- 类别定义 --------------------- */
export const CLASSES = [
  { key: "none",  name: "无 / 其他", short: "无",   color: "#8b8b8b" },
  { key: "fist",  name: "握拳",       short: "拳",   color: "#a83345" },
  { key: "open",  name: "张开",       short: "张",   color: "#d9b370" },
  { key: "pinch", name: "捏合",       short: "捏",   color: "#7ec8a0" },
  { key: "point", name: "食指",       short: "指",   color: "#8fb8e8" },
  { key: "ok",    name: "OK",         short: "OK",   color: "#f0cf7a" },
];
const CLASS_KEYS = CLASSES.map(c => c.key);
const KEY_INDEX = Object.fromEntries(CLASS_KEYS.map((k, i) => [k, i]));

/* --------------------- 存储键 --------------------- */
const LS_DATA = "xmas_gesture_dataset_v1";
const LS_NN = "xmas_gesture_nn_v1";
const LS_CFG = "xmas_gesture_cfg_v1";
const FEAT_DIM = 52;

/* --------------------- 数学工具 --------------------- */
export function angleAt(a, b, c) {
  const v1x = a.x - b.x, v1y = a.y - b.y;
  const v2x = c.x - b.x, v2y = c.y - b.y;
  const m = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1e-6;
  return Math.acos(clamp((v1x * v2x + v1y * v2y) / m, -1, 1)) * 180 / Math.PI;
}

/* ============================================================
   一、特征提取：旋转 / 尺度 / 平移不变
   ============================================================ */
export function extractFeatures(lm) {
  if (!lm || lm.length < 21) return null;
  const wrist = lm[0];
  // 掌长基准：腕 → 中指根(9)，兜底用食指根(5)
  let palm = dist(wrist, lm[9]);
  if (palm < 1e-4) palm = dist(wrist, lm[5]);
  palm = Math.max(palm, 1e-4);

  // 归一化旋转：把「腕→中指根」旋到正上方 (0,-1)
  const dx = lm[9].x - wrist.x, dy = lm[9].y - wrist.y;
  const a = Math.atan2(dy, dx);
  const r = -Math.PI / 2 - a;
  const cos = Math.cos(r), sin = Math.sin(r);

  const f = new Array(FEAT_DIM);
  let p = 0;
  for (let i = 0; i < 21; i++) {
    const px = lm[i].x - wrist.x, py = lm[i].y - wrist.y;
    const X = px * cos - py * sin;
    const Y = px * sin + py * cos;
    f[p++] = X / palm;
    f[p++] = Y / palm;
  } // 42 维归一化坐标

  // 5 个关节弯曲角（旋转无关），归一化到 0..1
  const bends = [
    angleAt(lm[2], lm[3], lm[4]),   // 拇指 IP
    angleAt(lm[5], lm[6], lm[8]),   // 食指 PIP
    angleAt(lm[9], lm[10], lm[12]), // 中指 PIP
    angleAt(lm[13], lm[14], lm[16]),// 无名指 PIP
    angleAt(lm[17], lm[18], lm[20]),// 小指 PIP
  ];
  for (const deg of bends) f[p++] = deg / 180; // 5 维 → 47

  // 4 指指尖伸出比（指尖到腕 / 掌长）
  for (const tip of [8, 12, 16, 20]) f[p++] = dist(wrist, lm[tip]) / palm; // → 51

  // 捏合比（拇指尖 ↔ 食指尖 / 掌长）
  f[p++] = dist(lm[4], lm[8]) / palm; // → 52

  return f;
}

/* ============================================================
   二、记忆库（localStorage 持久化）
   ============================================================ */
const validSample = (s) => !!(s && Array.isArray(s.f) && s.f.length === FEAT_DIM && KEY_INDEX[s.label] !== undefined);

// 连续采集时每 90ms 就会 add 一条样本，若每条都同步 JSON.stringify + 写 localStorage 会卡主线程；
// 改为防抖写入，清空/导入时立即落盘，页面关闭前兜底刷写一次。
let saveTimer = 0;
function flushWrite() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
  try { localStorage.setItem(LS_DATA, JSON.stringify(dataset.samples)); }
  catch (e) { console.warn("[learn] 记忆库保存失败", e); }
}
if (typeof window !== "undefined") window.addEventListener("pagehide", () => { if (saveTimer) flushWrite(); });

export const dataset = {
  samples: [],

  load() {
    try {
      const raw = localStorage.getItem(LS_DATA);
      const parsed = raw ? JSON.parse(raw) : [];
      this.samples = Array.isArray(parsed) ? parsed.filter(validSample) : [];
    } catch (e) { this.samples = []; }
    return this.samples;
  },
  save(immediate = false) {
    if (immediate) { flushWrite(); return; }
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(flushWrite, 400);
  },
  add(features, label) {
    if (!features || KEY_INDEX[label] === undefined) return false;
    this.samples.push({ f: Array.from(features), label, t: Date.now() });
    this.save();
    return true;
  },
  clear() { this.samples = []; this.save(true); },
  counts() {
    const c = zeroScores();
    for (const s of this.samples) c[s.label]++;
    return c;
  },
  get size() { return this.samples.length; },
  toJSON() {
    return JSON.stringify({ version: 1, featureDim: FEAT_DIM, classes: CLASS_KEYS, samples: this.samples }, null, 2);
  },
  importJSON(text) {
    try {
      const obj = JSON.parse(text);
      const arr = Array.isArray(obj) ? obj : obj.samples;
      if (!Array.isArray(arr)) throw new Error("格式不对");
      let n = 0;
      for (const s of arr) {
        if (validSample(s)) {
          this.samples.push({ f: s.f, label: s.label, t: s.t || Date.now() }); n++;
        }
      }
      this.save(true);
      return n;
    } catch (e) { throw new Error("导入失败：" + e.message); }
  },
};

/* ============================================================
   三、k-NN 即时学习分类器（距离加权投票）
   ============================================================ */
function zeroScores() {
  const s = {};
  for (const k of CLASS_KEYS) s[k] = 0;
  return s;
}

/** 由各类别得分汇总出统一预测结构（k-NN 与神经网络共用，保证置信度/间隔口径一致） */
function summarizeScores(scores) {
  let best = CLASS_KEYS[0], bestScore = 0, second = 0;
  for (const k of CLASS_KEYS) {
    const v = scores[k];
    if (v > bestScore) { second = bestScore; bestScore = v; best = k; }
    else if (v > second) second = v;
  }
  return { label: best, confidence: bestScore, margin: bestScore - second, scores };
}

// k-NN 热路径：复用定长缓冲区，只维护距离最小的 k 个样本（插入排序），
// 不创建中间对象、不做整体排序——每帧调用也不会产生 GC 压力。
const KNN_K = 7;
const knnDist = new Float64Array(KNN_K);
const knnIdx = new Int32Array(KNN_K);

function predictKNN(features, k = KNN_K) {
  const S = dataset.samples;
  if (!S.length || !features) return null;
  const kk = Math.min(k, KNN_K, S.length);
  const n = features.length;
  let filled = 0;
  for (let i = 0; i < S.length; i++) {
    const f = S[i].f;
    let s = 0;
    for (let j = 0; j < n; j++) { const d = features[j] - f[j]; s += d * d; }
    if (filled === kk && s >= knnDist[kk - 1]) continue;
    let pos = filled < kk ? filled : kk - 1;
    while (pos > 0 && knnDist[pos - 1] > s) {
      knnDist[pos] = knnDist[pos - 1];
      knnIdx[pos] = knnIdx[pos - 1];
      pos--;
    }
    knnDist[pos] = s;
    knnIdx[pos] = i;
    if (filled < kk) filled++;
  }

  const scores = zeroScores();
  let total = 0;
  for (let t = 0; t < filled; t++) {
    const w = 1 / Math.pow(Math.sqrt(knnDist[t]) + 0.12, 2); // 距离越近权重越大
    scores[S[knnIdx[t]].label] += w;
    total += w;
  }
  for (const key of CLASS_KEYS) scores[key] /= (total || 1);
  return summarizeScores(scores);
}

/* ============================================================
   四、轻量神经网络（浏览器内 SGD 训练，可选增强）
   结构：FEAT_DIM → 24 → 12 → 类别数，ReLU + Softmax
   ============================================================ */
function randW(rows, cols) {
  const m = new Array(rows);
  for (let i = 0; i < rows; i++) {
    m[i] = new Array(cols);
    for (let j = 0; j < cols; j++) m[i][j] = (Math.random() * 2 - 1) * Math.sqrt(2 / rows);
  }
  return m;
}
function zeros(rows, cols) { return Array.from({ length: rows }, () => new Array(cols).fill(0)); }

let nn = null;

const NN_H1 = 24, NN_H2 = 12;
function freshNN() {
  const H1 = NN_H1, H2 = NN_H2, C = CLASS_KEYS.length;
  return {
    W1: randW(FEAT_DIM, H1), b1: new Array(H1).fill(0),
    W2: randW(H1, H2),     b2: new Array(H2).fill(0),
    W3: randW(H2, C),      b3: new Array(C).fill(0),
  };
}
// 前向传播复用同一组中间缓冲：调用方在下次 nnForward 之前消费完返回值即可
// （trainNN 中每个样本前向→反传后才进入下一样本；predictNN 同理）
const nnH1 = new Float64Array(NN_H1);
const nnH2 = new Float64Array(NN_H2);
let nnLogits = new Float64Array(CLASS_KEYS.length);
let nnProbs = new Float64Array(CLASS_KEYS.length);

function nnForward(net, x) {
  const { W1, b1, W2, b2, W3, b3 } = net;
  for (let j = 0; j < b1.length; j++) {
    let s = b1[j];
    for (let i = 0; i < x.length; i++) s += x[i] * W1[i][j];
    nnH1[j] = s > 0 ? s : 0;
  }
  for (let j = 0; j < b2.length; j++) {
    let s = b2[j];
    for (let i = 0; i < b1.length; i++) s += nnH1[i] * W2[i][j];
    nnH2[j] = s > 0 ? s : 0;
  }
  const C = b3.length;
  if (nnLogits.length !== C) { nnLogits = new Float64Array(C); nnProbs = new Float64Array(C); }
  let mx = -Infinity;
  for (let j = 0; j < C; j++) {
    let s = b3[j];
    for (let i = 0; i < b2.length; i++) s += nnH2[i] * W3[i][j];
    nnLogits[j] = s;
    if (s > mx) mx = s;
  }
  let sum = 0;
  for (let j = 0; j < C; j++) { const e = Math.exp(nnLogits[j] - mx); nnProbs[j] = e; sum += e; }
  sum = sum || 1;
  for (let j = 0; j < C; j++) nnProbs[j] /= sum;
  return { h1: nnH1, h2: nnH2, probs: nnProbs };
}

/** 训练神经网络，返回 promise（分批让出主线程，不卡 UI） */
export async function trainNN(onProgress) {
  if (dataset.size < 8) throw new Error("样本太少，先采一点再训练（至少 8 条）");
  const counts = dataset.counts();
  const present = CLASS_KEYS.filter(k => counts[k] > 0);
  if (present.length < 2) throw new Error("至少需要两个类别的样本才能训练");

  nn = nn || freshNN();
  const net = nn;
  const lr = 0.08, epochs = 90;
  const data = dataset.samples.map(s => ({ x: s.f, y: KEY_INDEX[s.label] }));

  for (let ep = 0; ep < epochs; ep++) {
    // 打乱
    for (let i = data.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [data[i], data[j]] = [data[j], data[i]];
    }
    let loss = 0;
    for (const { x, y } of data) {
      const { h1, h2, probs } = nnForward(net, x);
      loss += -Math.log(Math.max(probs[y], 1e-9));
      // 输出层梯度（softmax + cross entropy）
      const d3 = probs.map((v, i) => v - (i === y ? 1 : 0));
      // W3 / b3
      for (let j = 0; j < net.b3.length; j++) {
        net.b3[j] -= lr * d3[j];
        for (let i = 0; i < h2.length; i++) net.W3[i][j] -= lr * h2[i] * d3[j];
      }
      // 隐藏层 2 梯度
      const d2 = new Array(net.b2.length).fill(0);
      for (let i = 0; i < h2.length; i++) {
        let s = 0;
        for (let j = 0; j < net.b3.length; j++) s += net.W3[i][j] * d3[j];
        d2[i] = s * (h2[i] > 0 ? 1 : 0);
      }
      for (let j = 0; j < net.b2.length; j++) {
        net.b2[j] -= lr * d2[j];
        for (let i = 0; i < h1.length; i++) net.W2[i][j] -= lr * h1[i] * d2[j];
      }
      // 隐藏层 1 梯度
      const d1 = new Array(net.b1.length).fill(0);
      for (let i = 0; i < h1.length; i++) {
        let s = 0;
        for (let j = 0; j < net.b2.length; j++) s += net.W2[i][j] * d2[j];
        d1[i] = s * (h1[i] > 0 ? 1 : 0);
      }
      for (let j = 0; j < net.b1.length; j++) {
        net.b1[j] -= lr * d1[j];
        for (let i = 0; i < x.length; i++) net.W1[i][j] -= lr * x[i] * d1[j];
      }
    }
    if (onProgress && (ep % 6 === 0 || ep === epochs - 1)) {
      onProgress((ep + 1) / epochs, loss / data.length);
      await new Promise(res => setTimeout(res, 0)); // 让出主线程
    }
  }
  saveNN();
  return { epochs, samples: data.length };
}

function predictNN(features) {
  if (!nn || !features) return null;
  const { probs } = nnForward(nn, features);
  const scores = zeroScores();
  for (let i = 0; i < CLASS_KEYS.length; i++) scores[CLASS_KEYS[i]] = probs[i];
  return summarizeScores(scores);
}
function saveNN() { try { localStorage.setItem(LS_NN, JSON.stringify(nn)); } catch (e) {} }
function loadNN() {
  try {
    const r = localStorage.getItem(LS_NN);
    const net = r ? JSON.parse(r) : null;
    // 类别数变更后（如移除类别）旧模型输出维度不匹配，丢弃避免推理越界
    nn = (net && Array.isArray(net.b3) && net.b3.length === CLASS_KEYS.length) ? net : null;
  } catch (e) { nn = null; }
}

/* ============================================================
   五、配置 + 统一预测入口
   ============================================================ */
export const config = { engine: "knn", takeover: false, captureLabel: "point", continuous: false, showPanel: true, previewMode: false, sensitivity: 1 };
const SENS_MIN = 0.6, SENS_MAX = 1.6;
function loadCfg() {
  try { Object.assign(config, JSON.parse(localStorage.getItem(LS_CFG) || "{}")); } catch (e) {}
  const s = Number(config.sensitivity);
  config.sensitivity = Number.isFinite(s) ? Math.min(SENS_MAX, Math.max(SENS_MIN, s)) : 1;
}
function saveCfg() { try { localStorage.setItem(LS_CFG, JSON.stringify(config)); } catch (e) {} }

let lastPrediction = null;
let lastFeatures = null;
let mlOkPrev = false;      // ML 侧 OK 边沿检测（接管模式下触发文案）

// —— 切换手势时的「接管保持」：低置信度过渡帧不立刻退回规则层 ——
let takeoverHold = "";     // 最近一次稳定接管的类别
let takeoverHoldAt = 0;    // 该类别最近一次被确认的时间
const TAKEOVER_CONF = 0.42;    // 接管置信度门槛（原来 0.55 太高，切换瞬间必然掉下去）
const TAKEOVER_HOLD_MS = 260; // 过渡帧保持时长：这段时间内即使置信度低也沿用上次类别

/** 主入口：喂当前主导手关键点，得到预测并写入 gesture，返回预测 */
export function recognize(landmarks) {
  lastFeatures = extractFeatures(landmarks);
  if (!lastFeatures) {
    lastPrediction = null;
    mlOkPrev = false;
    return null;
  }
  // 只有「ML 接管」开启或训练面板可见时，预测结果才会被消费；
  // 否则跳过分类器（k-NN 样本多时这是每帧最贵的一步）。
  const needPred = config.takeover || !!(ui && !ui.wrap.classList.contains("is-hidden"));
  if (!needPred) { lastPrediction = null; return null; }
  const pred = config.engine === "nn" && nn ? predictNN(lastFeatures) : predictKNN(lastFeatures);
  lastPrediction = pred;
  return pred;
}

/** 一键重置所有识别状态：切手势卡住时不必把手移出框外，按 R 立即清干净 */
export function resetRecognition() {
  lastPrediction = null;
  lastFeatures = null;
  mlOkPrev = false;
  takeoverHold = "";
  takeoverHoldAt = 0;
}

const className = (key) => CLASSES.find(c => c.key === key)?.name || key;

/** 把当前帧存入指定类别（更正 / 采集） */
export function capture(label) {
  const f = lastFeatures;
  if (!f) return { ok: false, msg: "画面里还没有手" };
  const ok = dataset.add(f, label);
  return ok ? { ok: true, msg: `已记住「${className(label)}」· 共 ${dataset.size} 条` } : { ok: false, msg: "保存失败" };
}

/* ============================================================
   六、ML 接管：用预测覆盖规则判定（只覆盖离散姿态，旋转/缩放仍用规则）
   ============================================================ */
export function applyTakeover() {
  // 未接管：不写任何手势状态，且清掉保持与边沿，退出后干净重来
  // 注意：纯预览模式只收起面板，不暂停接管——否则树会退回规则判定，「效果」就不对了
  if (!config.takeover) {
    takeoverHold = "";
    mlOkPrev = false;
    return;
  }
  if (!lastPrediction) { mlOkPrev = false; return; }

  const t = performance.now();
  const conf = lastPrediction.confidence;
  let L;

  if (conf >= TAKEOVER_CONF) {
    // 置信度够：确认为当前类别，刷新保持时间戳
    L = lastPrediction.label;
    takeoverHold = L;
    takeoverHoldAt = t;
  } else if (takeoverHold && t - takeoverHoldAt < TAKEOVER_HOLD_MS) {
    // 过渡帧（换手势途中置信度短暂掉下去）：沿用上次类别，避免闪回规则层造成卡顿
    L = takeoverHold;
  } else {
    // 长时间低置信度：交还规则层
    takeoverHold = "";
    mlOkPrev = false;
    return;
  }

  gesture.pinch = L === "pinch";
  gesture.point = L === "point";
  gesture.ok = L === "ok";
  // 握拳 / 张开 → 覆盖 openness，驱动聚合 / 散开
  if (L === "fist") gesture.openness = 0.12;
  else if (L === "open") gesture.openness = 0.92;
  gesture.mode = gesture.ok ? "ok" : gesture.victory ? "victory" : gesture.point ? "point"
    : gesture.pinch ? "pinch" : L === "fist" ? "fist" : L === "open" ? "open" : gesture.mode;
  // ML 识别到 OK 的上升沿 → 递增 okPulse，复用现有文案触发链
  const mlOkNow = L === "ok";
  if (mlOkNow && !mlOkPrev) gesture.okPulse++;
  mlOkPrev = mlOkNow;
}

/* ============================================================
   七、UI：训练面板 + 实时 HUD（动态注入，零侵入现有 DOM）
   ============================================================ */
let ui = null;

/** 同步「纯预览」按钮的显示（模块级，供 P 键 / 顶栏 / 内部切换共用） */
function syncPreviewBtn() {
  if (!ui || !ui.preview) return;
  const on = !!config.previewMode;
  ui.preview.textContent = on ? "◉ 退出观赏" : "◉ 净屏观赏";
  ui.preview.classList.toggle("is-on", on);
}

export function initTrainer() {
  if (ui) return ui;
  dataset.load(); loadNN(); loadCfg();

  const wrap = document.createElement("div");
  wrap.className = "trainer";
  wrap.id = "trainer-panel";
  wrap.innerHTML = `
    <div class="trainer__head">
      <div class="trainer__title"><span class="trainer__dot"></span>手势训练师 <small>GESTURE LAB</small></div>
      <div class="trainer__head-actions">
        <button class="trainer__mini" id="trainer-toggle" title="收起/展开">−</button>
        <button class="trainer__mini" id="trainer-close" title="关闭">×</button>
      </div>
    </div>
    <div class="trainer__body">
      <div class="trainer__live">
        <div class="trainer__live-top">
          <span class="trainer__live-label">实时识别</span>
          <span class="trainer__engine" id="trainer-engine-label">k-NN</span>
        </div>
        <div class="trainer__pred">
          <span class="trainer__pred-name" id="trainer-pred-name">等待手势</span>
          <span class="trainer__pred-conf" id="trainer-pred-conf">—</span>
        </div>
        <div class="trainer__bars" id="trainer-bars"></div>
      </div>

      <div class="trainer__section-title">
        <span>记忆库 <b id="trainer-total">0</b> 条</span>
        <span class="trainer__hint">识别错了？点正确类别即更正入库</span>
      </div>
      <div class="trainer__classes" id="trainer-classes"></div>

      <div class="trainer__tools">
        <button class="trainer__btn trainer__btn--primary" id="trainer-continuous">连续采集 <b>关</b></button>
        <button class="trainer__btn" id="trainer-train">训练模型</button>
      </div>
      <div class="trainer__tools">
        <label class="trainer__switch"><input type="checkbox" id="trainer-takeover"><span></span>ML 接管圣诞树</label>
        <select class="trainer__select" id="trainer-engine">
          <option value="knn">k-NN 即时</option>
          <option value="nn">神经网络</option>
        </select>
      </div>
      <div class="trainer__sens">
        <div class="trainer__sens-head">
          <span>手势灵敏度</span>
          <b id="trainer-sens-val">标准 · 100%</b>
        </div>
        <input type="range" class="trainer__range" id="trainer-sens" min="60" max="160" step="5" value="100" aria-label="手势灵敏度">
        <div class="trainer__sens-hint">手小或离镜头远 → 往右调；容易误触 → 往左调</div>
      </div>
      <div class="trainer__tools">
        <button class="trainer__btn trainer__btn--ghost" id="trainer-export">导出</button>
        <button class="trainer__btn trainer__btn--ghost" id="trainer-import">导入</button>
        <button class="trainer__btn trainer__btn--ghost trainer__btn--danger" id="trainer-clear">清空</button>
      </div>
      <div class="trainer__tools">
        <button class="trainer__btn" id="trainer-reset" title="快捷键 R">↺ 重置识别</button>
        <button class="trainer__btn" id="trainer-preview" title="快捷键 P">◉ 纯预览</button>
      </div>
      <div class="trainer__status" id="trainer-status">按数字键 1–6 快速采集当前姿势</div>
      <input type="file" id="trainer-file" accept="application/json,.json" hidden>
    </div>`;
  (document.getElementById("experience") || document.body).appendChild(wrap);

  ui = {
    wrap,
    body: wrap.querySelector(".trainer__body"),
    toggle: wrap.querySelector("#trainer-toggle"),
    close: wrap.querySelector("#trainer-close"),
    predName: wrap.querySelector("#trainer-pred-name"),
    predConf: wrap.querySelector("#trainer-pred-conf"),
    bars: wrap.querySelector("#trainer-bars"),
    classes: wrap.querySelector("#trainer-classes"),
    total: wrap.querySelector("#trainer-total"),
    engineLabel: wrap.querySelector("#trainer-engine-label"),
    engine: wrap.querySelector("#trainer-engine"),
    continuous: wrap.querySelector("#trainer-continuous"),
    train: wrap.querySelector("#trainer-train"),
    takeover: wrap.querySelector("#trainer-takeover"),
    export: wrap.querySelector("#trainer-export"),
    import: wrap.querySelector("#trainer-import"),
    clear: wrap.querySelector("#trainer-clear"),
    reset: wrap.querySelector("#trainer-reset"),
    preview: wrap.querySelector("#trainer-preview"),
    sens: wrap.querySelector("#trainer-sens"),
    sensVal: wrap.querySelector("#trainer-sens-val"),
    file: wrap.querySelector("#trainer-file"),
    status: wrap.querySelector("#trainer-status"),
    barEls: {},
    classEls: {},
  };

  // 概率条
  for (const c of CLASSES) {
    const row = document.createElement("div");
    row.className = "trainer__bar-row";
    row.innerHTML = `<span class="trainer__bar-name">${c.short}</span>
      <span class="trainer__bar-track"><i style="background:${c.color}"></i></span>
      <span class="trainer__bar-val">0</span>`;
    ui.bars.appendChild(row);
    ui.barEls[c.key] = { fill: row.querySelector("i"), val: row.querySelector(".trainer__bar-val") };
  }
  // 类别按钮
  CLASSES.forEach((c, i) => {
    const b = document.createElement("button");
    b.className = "trainer__class";
    b.style.setProperty("--c", c.color);
    b.innerHTML = `<span class="trainer__class-key">${i + 1}</span>
      <span class="trainer__class-name">${c.name}</span>
      <span class="trainer__class-count" id="tc-${c.key}">0</span>`;
    b.addEventListener("click", () => doCapture(c.key));
    ui.classes.appendChild(b);
    ui.classEls[c.key] = b;
  });

  // 事件
  ui.toggle.addEventListener("click", () => wrap.classList.toggle("is-min"));
  ui.close.addEventListener("click", () => { config.showPanel = false; saveCfg(); wrap.classList.add("is-hidden"); });
  ui.engine.value = config.engine;
  ui.engineLabel.textContent = config.engine === "nn" ? "神经网络" : "k-NN";
  ui.engine.addEventListener("change", () => {
    if (ui.engine.value === "nn" && !nn) { ui.engine.value = "knn"; setStatus("神经网络还没训练，点「训练模型」"); return; }
    config.engine = ui.engine.value; saveCfg();
    ui.engineLabel.textContent = config.engine === "nn" ? "神经网络" : "k-NN";
    setStatus("引擎切换为 " + ui.engineLabel.textContent);
  });
  ui.takeover.checked = !!config.takeover;
  ui.takeover.addEventListener("change", () => {
    config.takeover = ui.takeover.checked; saveCfg();
    setStatus(config.takeover ? "ML 已接管：手势由识别结果驱动" : "ML 接管已关闭：回到规则判定");
  });
  // 初始化时同步「连续采集」按钮显示（刷新后 config 可能残留为 true）
  ui.continuous.querySelector("b").textContent = config.continuous ? "开" : "关";
  ui.continuous.classList.toggle("is-on", config.continuous);
  ui.continuous.addEventListener("click", () => {
    config.continuous = !config.continuous;
    ui.continuous.querySelector("b").textContent = config.continuous ? "开" : "关";
    ui.continuous.classList.toggle("is-on", config.continuous);
    setStatus(config.continuous ? `连续采集中 → 当前类别「${CLASSES.find(c => c.key === config.captureLabel)?.name}」` : "连续采集已停止");
  });
  ui.train.addEventListener("click", async () => {
    ui.train.disabled = true; ui.train.textContent = "训练中…";
    try {
      const r = await trainNN((p, loss) => setStatus(`训练中 ${Math.round(p * 100)}% · loss ${loss.toFixed(3)}`));
      config.engine = "nn"; ui.engine.value = "nn"; ui.engineLabel.textContent = "神经网络"; saveCfg();
      setStatus(`训练完成：${r.samples} 条 / ${r.epochs} 轮，已切到神经网络`);
    } catch (e) { setStatus(e.message); }
    ui.train.disabled = false; ui.train.textContent = "训练模型";
  });
  ui.export.addEventListener("click", () => {
    const blob = new Blob([dataset.toJSON()], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `gesture-memory-${new Date().toISOString().slice(0, 10)}.json`;
    a.click(); URL.revokeObjectURL(a.href);
    setStatus(`已导出 ${dataset.size} 条样本`);
  });
  ui.import.addEventListener("click", () => ui.file.click());
  ui.file.addEventListener("change", async () => {
    const f = ui.file.files[0]; if (!f) return;
    try {
      const n = dataset.importJSON(await f.text());
      refreshCounts(); setStatus(`已导入 ${n} 条样本`);
    } catch (e) { setStatus(e.message); }
    ui.file.value = "";
  });
  ui.clear.addEventListener("click", () => {
    if (!confirm("确定清空全部手势记忆？此操作不可撤销。")) return;
    dataset.clear(); nn = null; try { localStorage.removeItem(LS_NN); } catch (e) {}
    refreshCounts(); setStatus("记忆库已清空");
  });
  ui.reset.addEventListener("click", () => {
    resetRecognition();
    bus.emit("ui:reset-gesture");   // 通知 app.js 清规则层迟滞状态
    setStatus("已重置识别状态，请重新摆手势");
  });
  ui.preview.addEventListener("click", () => {
    const on = togglePreviewMode();   // setPreviewMode 内部已同步按钮文字/状态
    setStatus(on ? "净屏观赏：所有提示已隐藏，树仍随手而动" : "已退出净屏观赏");
  });
  // 手势灵敏度滑块：实时写入 config.sensitivity（app.js 每帧读取，无需重载模型）
  const sensTag = (pct) => pct <= 85 ? "很稳" : pct <= 95 ? "偏稳" : pct <= 105 ? "标准" : pct <= 125 ? "灵敏" : "很灵敏";
  const syncSens = () => {
    const pct = Math.round(config.sensitivity * 100);
    ui.sens.value = String(pct);
    ui.sensVal.textContent = `${sensTag(pct)} · ${pct}%`;
  };
  ui.sens.addEventListener("input", () => {
    const pct = Number(ui.sens.value) || 100;
    config.sensitivity = Math.min(SENS_MAX, Math.max(SENS_MIN, pct / 100));
    saveCfg();
    syncSens();
  });
  syncSens();

  // 数字键 1-6 采集；按住 Shift+数字切换连续采集类别
  window.addEventListener("keydown", (e) => {
    if (e.target && /input|textarea|select/i.test(e.target.tagName)) return;
    if (config.previewMode) return;  // 纯预览模式：不抢数字键，避免误采集
    const n = parseInt(e.key, 10);
    if (n >= 1 && n <= CLASSES.length) {
      config.captureLabel = CLASSES[n - 1].key;
      doCapture(config.captureLabel);
      e.preventDefault();
    }
  });

  refreshCounts();
  syncPreviewBtn();
  syncCinemaBtn();
  const exp = document.getElementById("experience");
  if (exp) exp.classList.toggle("is-cinema", !!config.previewMode);
  if (config.showPanel === false || config.previewMode) wrap.classList.add("is-hidden");
  return ui;
}

function doCapture(label) {
  config.captureLabel = label;
  const r = capture(label);
  setStatus(r.msg);
  if (r.ok) refreshCounts();
}

function setStatus(text) { if (ui) ui.status.textContent = text; }
function refreshCounts() {
  if (!ui) return;
  const c = dataset.counts();
  ui.total.textContent = dataset.size;
  for (const k of CLASS_KEYS) {
    const el = ui.classEls[k];
    if (!el) continue;
    el.querySelector(".trainer__class-count").textContent = c[k];
    el.classList.toggle("is-active", config.captureLabel === k);
  }
}

let lastHudAt = 0;
let lastCaptureAt = 0;
/** 每帧调用：更新实时 HUD + 连续采集（HUD 跟随摄像头帧率实时刷新） */
export function updateTrainer(nowT) {
  if (!ui || ui.wrap.classList.contains("is-hidden")) return;
  // 连续采集：独立节流，与 HUD 刷新解耦
  if (config.continuous && lastFeatures && nowT - lastCaptureAt > 90) {
    lastCaptureAt = nowT;
    dataset.add(lastFeatures, config.captureLabel);
    refreshCounts();
  }
  // HUD 只做极轻节流（跟随视频帧，几乎无感）
  if (nowT - lastHudAt < 16) return;
  lastHudAt = nowT;

  const pred = lastPrediction;
  if (!pred) {
    ui.predName.textContent = gesture.handPresent ? "识别中…" : "等待手势";
    ui.predConf.textContent = "—";
    for (const k of CLASS_KEYS) { ui.barEls[k].fill.style.width = "0%"; ui.barEls[k].val.textContent = "0"; }
    return;
  }
  const c = CLASSES.find(x => x.key === pred.label);
  ui.predName.textContent = c ? c.name : pred.label;
  ui.predName.style.color = c ? c.color : "";
  ui.predConf.textContent = Math.round(pred.confidence * 100) + "%";
  for (const k of CLASS_KEYS) {
    const v = pred.scores[k] || 0;
    ui.barEls[k].fill.style.width = (v * 100).toFixed(0) + "%";
    ui.barEls[k].val.textContent = Math.round(v * 100);
  }
  // 低置信度时给出引导（不覆盖用户刚点的采集提示，1.2s 后再说）
  if (!config.continuous && pred.confidence < 0.62 && nowT - lastStatusAt > 1200) {
    setStatus("拿不准？摆好姿势按对应数字键 1–6 教它一次");
    lastStatusAt = nowT;
  }
}
let lastStatusAt = 0;

/** 显示面板（供 app.js 暴露一个入口按钮调用） */
export function showTrainer() {
  initTrainer();
  if (!ui) return;
  config.showPanel = true; saveCfg();
  // 从预览模式回来时自动恢复接管（若之前开启过）
  if (config.previewMode) setPreviewMode(false);
  ui.wrap.classList.remove("is-hidden");
  setStatus("已打开训练面板");
}

/**
 * 净屏观赏模式：一键隐藏所有手势提示、教学图标与控件，只留下树、照片、文案。
 *  - 训练面板自动收起（识别 HUD 不再刷屏、数字键采集也停用）
 *  - 规则/ML 接管照常生效——树仍由手势驱动，这才是要观赏的「效果」
 *  - 顶栏、手势胶囊、底部手势说明、摄像头小窗、Toast 等全部隐藏
 *  - 右上角留一个很淡的「退出观赏」按钮，任何人都能点它返回
 * 顶栏「净屏观赏」按钮 / 面板按钮 / P 键 / Esc 均可切换。
 */
export function setPreviewMode(on) {
  initTrainer();
  config.previewMode = !!on;
  saveCfg();
  resetRecognition();
  const exp = document.getElementById("experience");
  if (exp) exp.classList.toggle("is-cinema", config.previewMode);
  if (config.previewMode && ui) ui.wrap.classList.add("is-hidden");
  if (!config.previewMode && ui && config.showPanel) ui.wrap.classList.remove("is-hidden");
  syncPreviewBtn();
  syncCinemaBtn();
  return config.previewMode;
}

/** 同步顶栏「净屏观赏」按钮的文字与选中态 */
function syncCinemaBtn() {
  const btn = document.getElementById("cinema-btn");
  if (!btn) return;
  const label = btn.querySelector("span");
  const on = !!config.previewMode;
  if (label) label.textContent = on ? "退出观赏" : "净屏观赏";
  btn.classList.toggle("is-on", on);
  btn.setAttribute("aria-pressed", String(on));
}
export function togglePreviewMode() { return setPreviewMode(!config.previewMode); }
