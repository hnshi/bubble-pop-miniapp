/**
 * game-engine.js — 游戏引擎
 *
 * 包含：工具函数、泡泡颜色表、Particle、ShockWave、Bubble、ConfettiSystem 类
 * 所有类均不依赖 DOM，通过传入 Canvas context 进行绘制
 */

'use strict';

/* ═══════════════════════════════════════════
   工具函数
═══════════════════════════════════════════ */
const rand = (min, max) => Math.random() * (max - min) + min;
const randInt = (min, max) => Math.floor(rand(min, max + 1));
const randChoice = (arr) => arr[Math.floor(Math.random() * arr.length)];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const TWO_PI = Math.PI * 2;

/**
 * HSL 转 RGBA 字符串（微信真机 Canvas 2D 不支持 hsla() 传给 addColorStop）
 * @param {number} h - 色相 0~360
 * @param {number} s - 饱和度 0~100
 * @param {number} l - 亮度 0~100
 * @param {number} a - 透明度 0~1
 * @returns {string} rgba(r,g,b,a)
 */
function hsla(h, s, l, a) {
  h = ((h % 360) + 360) % 360;
  s = clamp(s, 0, 100) / 100;
  l = clamp(l, 0, 100) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h / 60) % 2 - 1));
  const m = l - c / 2;
  let r, g, b;
  if (h < 60)       { r = c; g = x; b = 0; }
  else if (h < 120) { r = x; g = c; b = 0; }
  else if (h < 180) { r = 0; g = c; b = x; }
  else if (h < 240) { r = 0; g = x; b = c; }
  else if (h < 300) { r = x; g = 0; b = c; }
  else              { r = c; g = 0; b = x; }
  r = Math.round((r + m) * 255);
  g = Math.round((g + m) * 255);
  b = Math.round((b + m) * 255);
  return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
}

/* ═══════════════════════════════════════════
   泡泡颜色表（5~8 种莫兰迪配色）
═══════════════════════════════════════════ */
const BUBBLE_COLORS = [
  { h: 200, s: 40, l: 52 },  // 雾蓝
  { h: 265, s: 35, l: 55 },  // 灰紫
  { h: 345, s: 35, l: 55 },  // 藕粉
  { h: 150, s: 30, l: 48 },  // 豆绿
  { h: 35,  s: 40, l: 52 },  // 奶咖
  { h: 55,  s: 35, l: 50 },  // 驼米
  { h: 15,  s: 38, l: 52 },  // 暖杏
  { h: 175, s: 32, l: 48 },  // 灰青
];

/**
 * 创建泡泡径向渐变
 * @param {CanvasRenderingContext2D} ctx - Canvas 2D 上下文
 * @param {number} cx - 圆心X
 * @param {number} cy - 圆心Y
 * @param {number} r - 半径
 * @param {object} hsl - { h, s, l }
 * @param {number} alpha - 透明度
 * @param {boolean} dark - 是否暗色（炸弹）
 * @returns {CanvasGradient}
 */
function makeBubbleGradient(ctx, cx, cy, r, hsl, alpha, dark) {
  const g = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.05, cx, cy, r);
  const { h, s, l } = hsl;
  const lmod = dark ? l - 18 : l;
  g.addColorStop(0,   hsla(h, s, lmod + 15, alpha * 0.75));
  g.addColorStop(0.5, hsla(h, s, lmod,      alpha * 0.55));
  g.addColorStop(1,   hsla(h, s, lmod - 10, alpha * 0.8));
  return g;
}

/* ═══════════════════════════════════════════
   粒子类
═══════════════════════════════════════════ */
class Particle {
  /**
   * @param {number} x
   * @param {number} y
   * @param {string} color - CSS颜色字符串
   * @param {number} vx
   * @param {number} vy
   * @param {number} r - 初始半径
   * @param {number} life - 最大寿命（帧）
   * @param {boolean} isBomb - 是否炸弹粒子（有重力）
   */
  constructor(x, y, color, vx, vy, r, life, isBomb) {
    this.x = x;
    this.y = y;
    this.color = color;
    this.vx = vx;
    this.vy = vy;
    this.r = r;
    this.maxLife = life;
    this.life = life;
    this.isBomb = isBomb || false;
    this.alpha = 1;
  }

  update() {
    this.x += this.vx;
    this.y += this.vy;
    if (this.isBomb) {
      this.vy += 0.18; // 重力
    }
    this.vx *= 0.97;
    this.vy *= 0.97;
    this.life--;
    this.alpha = this.life / this.maxLife;
    this.r *= 0.97;
  }

  /**
   * @param {CanvasRenderingContext2D} c
   */
  draw(c) {
    if (this.life <= 0 || this.alpha <= 0) return;
    c.save();
    c.globalAlpha = this.alpha;
    c.fillStyle = this.color;
    c.beginPath();
    c.arc(this.x, this.y, Math.max(0.5, this.r), 0, TWO_PI);
    c.fill();
    c.restore();
  }

  get isDead() {
    return this.life <= 0;
  }
}

/* ═══════════════════════════════════════════
   冲击波类
═══════════════════════════════════════════ */
class ShockWave {
  /**
   * @param {number} x
   * @param {number} y
   * @param {number} canvasW - 画布宽度（用于计算最大半径）
   * @param {number} canvasH - 画布高度
   */
  constructor(x, y, canvasW, canvasH) {
    this.x = x;
    this.y = y;
    this.r = 10;
    this.maxR = Math.max(canvasW, canvasH) * 0.45;
    this.alpha = 0.9;
    this.life = 40;
    this.maxLife = 40;
  }

  update() {
    this.r += this.maxR / this.maxLife * 1.5;
    this.life--;
    this.alpha = (this.life / this.maxLife) * 0.7;
  }

  /**
   * @param {CanvasRenderingContext2D} c
   */
  draw(c) {
    if (this.life <= 0) return;
    c.save();
    c.globalAlpha = this.alpha;
    c.strokeStyle = 'rgba(255,160,50,1)';
    c.lineWidth = 3;
    c.beginPath();
    c.arc(this.x, this.y, this.r, 0, TWO_PI);
    c.stroke();
    c.restore();
  }

  get isDead() {
    return this.life <= 0;
  }
}

/* ═══════════════════════════════════════════
   泡泡类
═══════════════════════════════════════════ */
class Bubble {
  /**
   * @param {number} x
   * @param {number} y
   * @param {number} r
   * @param {object} hsl - { h, s, l }
   * @param {number} vx
   * @param {number} vy
   * @param {boolean} isBomb
   * @param {number} bombTimer - 炸弹倒计时（秒，本版本未使用自动爆炸）
   */
  constructor(x, y, r, hsl, vx, vy, isBomb, bombTimer) {
    this.x = x;
    this.y = y;
    this.r = r;
    this.hsl = hsl;
    this.vx = vx;
    this.vy = vy;
    this.isBomb = isBomb;
    this.bombTimer = bombTimer;
    this.alive = true;
    // 动画
    this.phase = rand(0, TWO_PI);
    this.wobble = 0;
    this.popAnim = 0;
  }

  /**
   * @param {number} dt - 时间步长（未使用，保留接口）
   * @param {number} W - 画布宽
   * @param {number} H - 画布高
   * @param {number} hudHeight - HUD 区域高度
   */
  update(dt, W, H, hudHeight) {
    if (!this.alive) return;
    this.x += this.vx;
    this.y += this.vy;
    // 边缘弹开
    if (this.x - this.r < 0) {
      this.x = this.r;
      this.vx = Math.abs(this.vx);
    }
    if (this.x + this.r > W) {
      this.x = W - this.r;
      this.vx = -Math.abs(this.vx);
    }
    if (this.y - this.r < hudHeight) {
      this.y = hudHeight + this.r;
      this.vy = Math.abs(this.vy);
    }
    if (this.y + this.r > H) {
      this.y = H - this.r;
      this.vy = -Math.abs(this.vy);
    }
    // 轻微摇晃
    this.phase += 0.04;
    this.wobble = Math.sin(this.phase) * 1.5;
  }

  /**
   * @param {CanvasRenderingContext2D} c
   */
  draw(c) {
    if (!this.alive) return;
    const { x, y, r, hsl, isBomb } = this;
    c.save();

    // 泡泡主体
    const grad = makeBubbleGradient(c, x + this.wobble, y + this.wobble, r, hsl, 0.78, isBomb);
    c.beginPath();
    c.arc(x, y, r, 0, TWO_PI);
    c.fillStyle = grad;
    c.fill();

    // 泡泡高光
    c.beginPath();
    c.arc(x - r * 0.28, y - r * 0.28, r * 0.3, 0, TWO_PI);
    c.fillStyle = 'rgba(255,252,248,0.45)';
    c.fill();

    // 边缘描边
    c.beginPath();
    c.arc(x, y, r, 0, TWO_PI);
    const borderColor = isBomb
      ? hsla(hsl.h, hsl.s, hsl.l - 15, 0.5)
      : hsla(hsl.h, hsl.s, hsl.l + 12, 0.35);
    c.strokeStyle = borderColor;
    c.lineWidth = 2;
    c.stroke();

    if (isBomb) {
      // 炸弹标识 — 画一个暗色圆形中心 + X标记（不依赖 emoji）
      const iconR = r * 0.35;
      // 暗色中心圆
      c.beginPath();
      c.arc(x, y, iconR, 0, TWO_PI);
      c.fillStyle = 'rgba(80,40,30,0.7)';
      c.fill();
      // X标记
      c.strokeStyle = 'rgba(255,220,200,0.9)';
      c.lineWidth = Math.max(2, r * 0.08);
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(x - iconR * 0.55, y - iconR * 0.55);
      c.lineTo(x + iconR * 0.55, y + iconR * 0.55);
      c.moveTo(x + iconR * 0.55, y - iconR * 0.55);
      c.lineTo(x - iconR * 0.55, y + iconR * 0.55);
      c.stroke();
    }

    c.restore();
  }

  /**
   * 是否点击到
   * @param {number} px
   * @param {number} py
   * @returns {boolean}
   */
  hitTest(px, py) {
    const dx = px - this.x;
    const dy = py - this.y;
    return dx * dx + dy * dy <= this.r * this.r;
  }
}

/* ═══════════════════════════════════════════
   撒花系统
═══════════════════════════════════════════ */
class ConfettiSystem {
  constructor() {
    this.pieces = [];
    this.active = false;
  }

  /**
   * @param {number} W - 画布宽
   * @param {number} H - 画布高
   */
  start(W, H) {
    this.active = true;
    this.pieces = [];
    for (let i = 0; i < 120; i++) {
      this.pieces.push({
        x: rand(0, W),
        y: rand(-80, -10),
        vx: rand(-2, 2),
        vy: rand(2, 6),
        rot: rand(0, TWO_PI),
        rotV: rand(-0.15, 0.15),
        w: rand(8, 18),
        h: rand(5, 12),
        color: hsla(randInt(0, 360), 40, 55, 1),
        alpha: 1,
      });
    }
  }

  stop() {
    this.active = false;
    this.pieces = [];
  }

  /**
   * @param {number} canvasW
   * @param {number} canvasH
   */
  update(canvasW, canvasH) {
    if (!this.active) return;
    this.pieces.forEach((p) => {
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.rotV;
      if (p.y > canvasH + 20) {
        p.y = rand(-80, -10);
        p.x = rand(0, canvasW);
        p.vy = rand(2, 6);
      }
    });
  }

  /**
   * @param {CanvasRenderingContext2D} c
   */
  draw(c) {
    if (!this.active) return;
    this.pieces.forEach((p) => {
      c.save();
      c.translate(p.x, p.y);
      c.rotate(p.rot);
      c.fillStyle = p.color;
      c.globalAlpha = p.alpha;
      c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      c.restore();
    });
  }
}

/* ═══════════════════════════════════════════
   导出
═══════════════════════════════════════════ */
module.exports = {
  rand,
  randInt,
  randChoice,
  clamp,
  TWO_PI,
  hsla,
  BUBBLE_COLORS,
  makeBubbleGradient,
  Particle,
  ShockWave,
  Bubble,
  ConfettiSystem
};
