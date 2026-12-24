// ============================================================
// store.js — 单一数据源 + 极简事件总线 + 共享数学工具
// 负责解耦「手势/UI 层(app.js)」与「3D 场景层(main.js)」
// ============================================================

/* --------------------- 共享数学工具（多个模块复用，避免各写一份） --------------------- */
export const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** 手势状态：由 app.js 每帧写入，main.js 每帧读取 */
export const gesture = {
  handPresent: false,   // 是否检测到手
  handCount: 0,         // 0 / 1 / 2
  openness: 0,          // 0=握拳 … 1=完全张开（取所有手的平均）
  scale: 1,             // 由双手间距 / 张合度推导的整体缩放
  spin: 0,              // 手掌旋转的瞬时角速度（仅调试/HUD 用）
  spinTotal: 0,         // 手掌旋转累计角度（rad），直接映射为树的目标旋转量
  spinActive: false,    // 当前是否正在旋掌
  pinch: false,         // 拇指+食指捏合（保持散开）
  point: false,         // 仅食指伸出（指尖牵引星光）
  palmPath: [],         // 主手掌运动路径 [{x,y,t}]（已镜像），用于拖尾
  // OK 手势：所有粒子拼成名字
  ok: false,            // 是否识别到 OK 手势
  okPulse: 0,           // 每次新触发 OK 递增，供名字成形做一次性触发展示
  nameActive: false,    // 名字成形正在展示（含手势收回后的展示期），粒子据此聚成文字
  wishActive: false,    // 旧文案展示状态（保留字段，粒子隐去用）
  // 比 V（✌️）→ 切换圣诞树配色主题
  victory: false,       // 是否识别到比 V 手势
  victoryPulse: 0,      // 每次新触发比 V 递增，main.js 据此切换下一套配色
  paletteName: "",      // 当前配色主题名（HUD/调试用）
  mode: "idle",         // idle | fist | open | pinch | point | spin | ok | victory
};

/** 照片数据：每张 {id, src, caption, ...运行态由 main.js 填充} */
export const photos = [];
let _photoId = 0;
export function nextPhotoId() { return ++_photoId; }

/** 极简事件总线 */
const _listeners = new Map();
export const bus = {
  on(name, fn) {
    if (!_listeners.has(name)) _listeners.set(name, new Set());
    _listeners.get(name).add(fn);
    return () => bus.off(name, fn);
  },
  off(name, fn) { _listeners.get(name)?.delete(fn); },
  emit(name, payload) {
    const set = _listeners.get(name);
    if (set) for (const fn of set) {
      try { fn(payload); } catch (e) { console.error(`[bus] ${name}`, e); }
    }
  },
};
