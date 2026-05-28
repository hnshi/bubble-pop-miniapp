/**
 * pages/game/game.js — 挤泡泡小游戏（小程序版）
 *
 * 架构说明：
 * - 使用 Page 对象，Canvas 2D 通过 SelectorQuery 获取
 * - 触摸事件通过 bindtouchstart 组件事件
 * - 游戏循环使用 canvas.requestAnimationFrame()
 * - 所有界面（开始/HUD/胜利/失败）均在 Canvas 上绘制
 */

'use strict';

const {
  rand, randInt, randChoice, TWO_PI, hsla,
  BUBBLE_COLORS,
  Particle, ShockWave, Bubble, ConfettiSystem
} = require('../../utils/game-engine');

const audio = require('../../utils/audio');

/* ═══════════════════════════════════════════
   常量
═══════════════════════════════════════════ */
const HUD_HEIGHT = 56;
const COMBO_WINDOW = 0.8;
const SPEED_ACCEL_THRESHOLD = 5;
const SPEED_ACCEL_RATE = 0.05;

Page({

  /* ═══════════════════════════════════════════
     状态
  ══════════════════════════════════════════ */
  _canvas: null,
  _ctx: null,
  _dpr: 1,
  _canvasW: 0,
  _canvasH: 0,

  _state: 'start',
  _level: 1,
  _bubbles: [],
  _particles: [],
  _shockWaves: [],
  _confetti: null,

  _totalBubbles: 0,
  _timeLimit: 30,
  _timeLeft: 30,
  _lastTime: 0,
  _animId: null,

  // 连击与积分
  _comboCount: 0,
  _comboTimer: 0,
  _score: 0,
  _maxCombo: 0,
  _highScore: 0,

  // 连续通关加速
  _consecutiveWins: 0,
  _speedMultiplier: 1,

  // 屏幕特效
  _shakeStart: 0,
  _shakeDuration: 450,
  _redFlashStart: 0,
  _redFlashDuration: 600,

  // 按钮区域
  _btnStart: null,
  _btnWin: null,
  _btnFail: null,
  _btnSound: null,
  _soundOn: true,

  // 安全区域（胶囊按钮下方）
  _safeTop: 0,

  /* ═══════════════════════════════════════════
     生命周期
  ══════════════════════════════════════════ */
  onLoad() {
    this._confetti = new ConfettiSystem();
    // 读取声音偏好
    try {
      const soundPref = wx.getStorageSync('bubbleSoundOn');
      if (soundPref === false || soundPref === 'false') {
        this._soundOn = false;
        audio.setMuted(true);
      }
    } catch(e) { /* 忽略 */ }
    // 读取历史最高分（24小时过期）
    try {
      const hsData = wx.getStorageSync('bubbleHighScore');
      if (hsData && typeof hsData === 'object' && hsData.score) {
        const now = Date.now();
        if (now - hsData.time < 24 * 60 * 60 * 1000) {
          this._highScore = hsData.score;
        } else {
          this._highScore = 0;
          wx.removeStorageSync('bubbleHighScore');
        }
      } else {
        this._highScore = 0;
      }
    } catch(e) { this._highScore = 0; }
  },

  onReady() {
    this._initCanvas();
    // 预初始化音频文件（后台生成+写入，用户点击开始时即可播放）
    audio.initAudio();
  },

  onUnload() {
    this._stopLoop();
  },

  /* ═══════════════════════════════════════════
     Canvas 初始化
  ══════════════════════════════════════════ */
  _initCanvas(retryCount) {
    retryCount = retryCount || 0;
    const that = this;
    wx.createSelectorQuery()
      .select('#gameCanvas')
      .fields({ node: true, size: true })
      .exec(function(res) {
        if (!res || !res[0] || !res[0].node) {
          console.warn('[game] Canvas 节点获取失败，重试 ' + (retryCount + 1));
          if (retryCount < 5) {
            setTimeout(function() { that._initCanvas(retryCount + 1); }, 200);
          } else {
            console.error('[game] Canvas 节点获取最终失败');
          }
          return;
        }
        const canvas = res[0].node;
        const ctx = canvas.getContext('2d');

        const sys = wx.getSystemInfoSync();
        const dpr = sys.pixelRatio;
        const w = sys.windowWidth;
        const h = sys.windowHeight;

        // 计算安全区域顶部（胶囊按钮下方）
        try {
          const menuBtn = wx.getMenuButtonBoundingClientRect();
          if (menuBtn && menuBtn.bottom) {
            that._safeTop = menuBtn.bottom + 8; // 胶囊底部 + 8px 间距
          }
        } catch(e) { /* 兜底：_safeTop 保持 0 */ }
        if (!that._safeTop) that._safeTop = (sys.statusBarHeight || 20) + 44;

        canvas.width = w * dpr;
        canvas.height = h * dpr;
        ctx.scale(dpr, dpr);

        that._canvas = canvas;
        that._ctx = ctx;
        that._dpr = dpr;
        that._canvasW = w;
        that._canvasH = h;

        // 绘制开始界面
        that._render();
      });
  },

  /* ═══════════════════════════════════════════
     触摸事件
  ══════════════════════════════════════════ */
  onTouchStart(e) {
    const touch = e.touches && e.touches[0];
    if (!touch) return;
    this._handleInput(touch.x, touch.y);
  },

  /* ═══════════════════════════════════════════
     辅助函数
  ══════════════════════════════════════════ */
  _getNormalAlive() {
    let count = 0;
    for (let i = 0; i < this._bubbles.length; i++) {
      if (this._bubbles[i].alive && !this._bubbles[i].isBomb) count++;
    }
    return count;
  },

  _hitButton(px, py, btn) {
    if (!btn) return false;
    const dx = px - btn.cx;
    const dy = py - btn.cy;
    return dx * dx + dy * dy <= btn.r * btn.r;
  },

  _drawRoundRect(c, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + r, y);
    c.lineTo(x + w - r, y);
    c.arcTo(x + w, y, x + w, y + r, r);
    c.lineTo(x + w, y + h - r);
    c.arcTo(x + w, y + h, x + w - r, y + h, r);
    c.lineTo(x + r, y + h);
    c.arcTo(x, y + h, x, y + h - r, r);
    c.lineTo(x, y + r);
    c.arcTo(x, y, x + r, y, r);
    c.closePath();
  },

  /* ═══════════════════════════════════════════
     游戏逻辑
  ══════════════════════════════════════════ */
  _initLevel() {
    const bubbleCount = randInt(10, 20);
    const bombCount = randInt(1, 4);

    // 连续通关加速系数
    this._speedMultiplier = this._consecutiveWins >= SPEED_ACCEL_THRESHOLD
      ? 1 + (this._consecutiveWins - SPEED_ACCEL_THRESHOLD + 1) * SPEED_ACCEL_RATE
      : 1;
    const speed = rand(0.5, 3) * this._speedMultiplier;

    this._timeLimit = randInt(17, 30);
    this._timeLeft = this._timeLimit;

    // 重置连击与积分
    this._comboCount = 0;
    this._comboTimer = 0;
    this._score = 0;
    this._maxCombo = 0;

    // 清空特效
    this._bubbles = [];
    this._particles = [];
    this._shockWaves = [];
    this._shakeStart = 0;
    this._redFlashStart = 0;

    const W = this._canvasW;
    const H = this._canvasH;

    // 颜色子集
    const colorCount = randInt(5, 8);
    const palette = [...BUBBLE_COLORS].sort(() => Math.random() - 0.5).slice(0, colorCount);

    // 生成泡泡
    const totalCount = bubbleCount + bombCount;
    for (let i = 0; i < totalCount; i++) {
      const isBomb = i < bombCount;
      const r = rand(30, 70);
      const x = rand(r + 5, W - r - 5);
      const y = rand(this._safeTop + HUD_HEIGHT + r + 5, H - r - 5);
      const angle = rand(0, TWO_PI);
      const spd = isBomb ? rand(0.5, speed * 0.8) : rand(speed * 0.4, speed);
      const vx = Math.cos(angle) * spd;
      const vy = Math.sin(angle) * spd;
      const baseColor = randChoice(palette);
      const hsl = isBomb
        ? { h: baseColor.h, s: Math.max(0, baseColor.s - 20), l: Math.max(0, baseColor.l - 22) }
        : { h: baseColor.h, s: baseColor.s, l: baseColor.l };
      const bombTimer = isBomb ? rand(6, 15) : 0;

      this._bubbles.push(new Bubble(x, y, r, hsl, vx, vy, isBomb, bombTimer));
    }

    // 打乱顺序
    for (let i = this._bubbles.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const temp = this._bubbles[i];
      this._bubbles[i] = this._bubbles[j];
      this._bubbles[j] = temp;
    }

    this._totalBubbles = bubbleCount;
  },

  _spawnPopParticles(x, y, hsl) {
    const count = randInt(8, 12);
    for (let i = 0; i < count; i++) {
      const angle = rand(0, TWO_PI);
      const spd = rand(2, 6);
      const color = hsla(hsl.h, hsl.s, hsl.l, 1);
      this._particles.push(new Particle(x, y, color,
        Math.cos(angle) * spd, Math.sin(angle) * spd,
        rand(3, 7), randInt(22, 35), false));
    }
  },

  _spawnBombParticles(x, y) {
    const count = randInt(20, 30);
    for (let i = 0; i < count; i++) {
      const angle = rand(0, TWO_PI);
      const spd = rand(4, 14);
      const rv = rand(180, 50);
      const gv = rand(30, 90);
      const color = 'rgb(' + Math.floor(rv) + ',' + Math.floor(gv) + ',10)';
      this._particles.push(new Particle(x, y, color,
        Math.cos(angle) * spd, Math.sin(angle) * spd,
        rand(4, 10), randInt(35, 55), true));
    }
    this._shockWaves.push(new ShockWave(x, y, this._canvasW, this._canvasH));
  },

  _triggerBombExplosion(bomb) {
    const that = this;
    bomb.alive = false;
    audio.playBombSound();
    this._spawnBombParticles(bomb.x, bomb.y);
    this._shakeStart = Date.now();
    this._redFlashStart = Date.now();
    setTimeout(function() { that._endGame('fail'); }, 500);
  },

  _handleTap(px, py) {
    if (this._state !== 'playing') return;

    for (let i = this._bubbles.length - 1; i >= 0; i--) {
      const b = this._bubbles[i];
      if (!b.alive) continue;
      if (b.hitTest(px, py)) {
        if (b.isBomb) {
          this._triggerBombExplosion(b);
        } else {
          b.alive = false;
          audio.playPopSound();
          this._spawnPopParticles(b.x, b.y, b.hsl);

          // 连击逻辑
          if (this._comboTimer > 0) {
            this._comboCount++;
          } else {
            this._comboCount = 1;
          }
          this._comboTimer = COMBO_WINDOW;
          if (this._comboCount > this._maxCombo) this._maxCombo = this._comboCount;

          // 积分
          const multiplier = Math.max(1, this._comboCount);
          this._score += 10 * multiplier;

          // 连击音效
          if (this._comboCount >= 2) {
            audio.playComboSound(this._comboCount);
          }

          // 胜利检测
          if (this._getNormalAlive() === 0) {
            const that = this;
            setTimeout(function() { that._endGame('win'); }, 200);
          }
        }
        break;
      }
    }
  },

  _endGame(result) {
    this._state = result;

    // 更新历史最高分
    if (this._score > this._highScore) {
      this._highScore = this._score;
      try { wx.setStorageSync('bubbleHighScore', { score: this._highScore, time: Date.now() }); } catch(e) {}
    }

    if (result === 'win') {
      if (this._maxCombo >= 4) {
        audio.playComboWinSound();
      } else {
        audio.playWinSound();
      }
      this._confetti.start(this._canvasW, this._canvasH);
    }
  },

  _startGame() {
    if (!this._canvas || !this._ctx) return; // Canvas 未就绪

    const that = this;
    // 确保音频文件初始化完成后再开始游戏
    const audioReady = audio.initAudio();
    if (audioReady && typeof audioReady.then === 'function') {
      audioReady.then(function() {
        that._doStartGame();
      });
    } else {
      that._doStartGame();
    }
  },

  _doStartGame() {
    this._state = 'playing';
    this._initLevel();
    this._stopLoop();
    this._lastTime = Date.now();
    this._loop();
  },

  _restart(fromWin) {
    if (fromWin) {
      this._level++;
      this._consecutiveWins++;
    } else {
      this._level = 1;
      this._consecutiveWins = 0;
    }
    this._confetti.stop();
    this._startGame();
  },

  /* ═══════════════════════════════════════════
     输入处理
  ══════════════════════════════════════════ */
  _handleInput(px, py) {
    // 声音开关优先处理（所有状态都可点击）
    if (this._btnSound && this._hitButton(px, py, this._btnSound)) {
      this._soundOn = !this._soundOn;
      audio.setMuted(!this._soundOn);
      try { wx.setStorageSync('bubbleSoundOn', this._soundOn); } catch(e) { /* 忽略 */ }
      return;
    }

    if (this._state === 'start') {
      if (this._hitButton(px, py, this._btnStart)) {
        audio.resumeAudioCtx(); // 恢复 Web Audio 上下文（模拟器需要）
        this._startGame();
      }
      return;
    }

    if (this._state === 'win') {
      if (this._hitButton(px, py, this._btnWin)) {
        this._restart(true);
      }
      return;
    }

    if (this._state === 'fail') {
      if (this._hitButton(px, py, this._btnFail)) {
        this._restart(false);
      }
      return;
    }

    if (this._state === 'playing') {
      this._handleTap(px, py);
    }
  },

  /* ═══════════════════════════════════════════
     游戏循环
  ══════════════════════════════════════════ */
  _loop() {
    const now = Date.now();
    const dt = Math.min((now - this._lastTime) / 1000, 0.1);
    this._lastTime = now;

    this._update(dt);
    this._render();

    const that = this;
    this._animId = this._canvas.requestAnimationFrame(function() {
      that._loop();
    });
  },

  _stopLoop() {
    if (this._animId) {
      this._canvas.cancelAnimationFrame(this._animId);
    }
    this._animId = null;
  },

  /* ═══════════════════════════════════════════
     更新
  ══════════════════════════════════════════ */
  _update(dt) {
    const W = this._canvasW;
    const H = this._canvasH;

    if (this._state === 'playing') {
      // 倒计时
      this._timeLeft -= dt;

      // 连击计时器
      if (this._comboTimer > 0) {
        this._comboTimer -= dt;
        if (this._comboTimer <= 0) {
          this._comboTimer = 0;
          this._comboCount = 0;
        }
      }

      // 时间耗尽
      if (this._timeLeft <= 0) {
        this._timeLeft = 0;
        const bomb = this._bubbles.find(function(b) { return b.alive && b.isBomb; });
        if (bomb) {
          this._triggerBombExplosion(bomb);
        } else {
          this._endGame('fail');
        }
        return;
      }

      // 更新泡泡
      for (let i = 0; i < this._bubbles.length; i++) {
        const b = this._bubbles[i];
        if (!b.alive) continue;
        b.update(dt, W, H, this._safeTop + HUD_HEIGHT);
      }
    }

    // 更新粒子（所有状态）
    for (let i = 0; i < this._particles.length; i++) {
      this._particles[i].update();
    }
    this._particles = this._particles.filter(function(p) { return !p.isDead; });

    // 更新冲击波
    for (let i = 0; i < this._shockWaves.length; i++) {
      this._shockWaves[i].update();
    }
    this._shockWaves = this._shockWaves.filter(function(s) { return !s.isDead; });

    // 撒花
    if (this._confetti) {
      this._confetti.update(W, H);
    }
  },

  /* ═══════════════════════════════════════════
     渲染
  ══════════════════════════════════════════ */
  _render() {
    const ctx = this._ctx;
    const dpr = this._dpr;
    const W = this._canvasW;
    const H = this._canvasH;

    if (!ctx) return;

    // 重置变换
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 震屏偏移
    let shakeX = 0;
    let shakeY = 0;
    if (this._shakeStart > 0) {
      const elapsed = Date.now() - this._shakeStart;
      if (elapsed < this._shakeDuration) {
        const progress = elapsed / this._shakeDuration;
        const intensity = (1 - progress) * 8;
        shakeX = Math.sin(elapsed * 0.05) * intensity;
        shakeY = Math.cos(elapsed * 0.07) * intensity * 0.75;
      } else {
        this._shakeStart = 0;
      }
    }

    ctx.save();
    if (shakeX !== 0 || shakeY !== 0) {
      ctx.translate(shakeX, shakeY);
    }

    // 背景
    this._drawBackground(W, H);

    if (this._state === 'start') {
      this._drawStartScreen(W, H);
      ctx.restore();
      return;
    }

    // 泡泡
    for (let i = 0; i < this._bubbles.length; i++) {
      this._bubbles[i].draw(ctx);
    }

    // 粒子
    for (let i = 0; i < this._particles.length; i++) {
      this._particles[i].draw(ctx);
    }

    // 冲击波
    for (let i = 0; i < this._shockWaves.length; i++) {
      this._shockWaves[i].draw(ctx);
    }

    // 撒花
    if (this._confetti) {
      this._confetti.draw(ctx);
    }

    // 红屏闪烁
    if (this._redFlashStart > 0) {
      const elapsed = Date.now() - this._redFlashStart;
      if (elapsed < this._redFlashDuration) {
        const progress = elapsed / this._redFlashDuration;
        let alpha;
        if (progress < 0.2) {
          alpha = progress / 0.2 * 0.55;
        } else if (progress < 0.5) {
          alpha = 0.55 - (progress - 0.2) / 0.3 * 0.25;
        } else if (progress < 0.8) {
          alpha = 0.3 + (progress - 0.5) / 0.3 * 0.25;
        } else {
          alpha = 0.55 * (1 - (progress - 0.8) / 0.2);
        }
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = '#c44';
        ctx.fillRect(-10, -10, W + 20, H + 20);
        ctx.restore();
      } else {
        this._redFlashStart = 0;
      }
    }

    // HUD
    this._drawHUD(W);

    // 胜利/失败界面
    if (this._state === 'win') {
      this._drawWinOverlay(W, H);
    } else if (this._state === 'fail') {
      this._drawFailOverlay(W, H);
    }

    // 声音开关（所有状态都显示，在最上层）
    this._drawSoundButton(W);

    ctx.restore();
  },

  /* ═══════════════════════════════════════════
     绘制子模块
  ══════════════════════════════════════════ */

  _drawBackground(W, H) {
    const ctx = this._ctx;
    const bg = ctx.createLinearGradient(0, 0, W * 0.3, H);
    bg.addColorStop(0, '#f8f4ef');
    bg.addColorStop(0.5, '#f2ece4');
    bg.addColorStop(1, '#ece5da');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // 柔和光斑
    ctx.save();
    ctx.globalAlpha = 0.035;
    for (let i = 0; i < 5; i++) {
      const lx = W * (i / 4 + 0.08);
      const ly = H * (0.3 + i * 0.1);
      const lr = Math.min(W, H) * 0.28;
      const lg = ctx.createRadialGradient(lx, ly, 0, lx, ly, lr);
      lg.addColorStop(0, 'rgba(210,195,170,1)');
      lg.addColorStop(1, 'rgba(210,195,170,0)');
      ctx.fillStyle = lg;
      ctx.fillRect(lx - lr, ly - lr, lr * 2, lr * 2);
    }
    ctx.restore();
  },

  _drawHUD(W) {
    const ctx = this._ctx;
    const top = this._safeTop;
    ctx.save();
    ctx.fillStyle = 'rgba(240,235,228,0.75)';
    ctx.fillRect(0, top, W, HUD_HEIGHT);
    ctx.strokeStyle = 'rgba(160,145,125,0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, top + HUD_HEIGHT);
    ctx.lineTo(W, top + HUD_HEIGHT);
    ctx.stroke();

    // 五/六个信息栏
    const items = [
      { label: '泡泡剩余', value: '' + this._getNormalAlive() },
      { label: '倒计时', value: '' + Math.ceil(this._timeLeft), isTimer: true },
      { label: '连击', value: this._comboCount >= 2 ? this._comboCount + 'x' : '\u2014' },
      { label: '积分', value: '' + this._score },
      { label: '关卡', value: '' + this._level },
    ];

    const soundBtnSpace = 48; // 右侧声音按钮预留宽度
    const itemAreaW = W - soundBtnSpace;
    const itemW = itemAreaW / items.length;
    const labelY = top + 16;
    const valueY = top + 38;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const cx = itemW * i + itemW / 2;

      ctx.font = '10px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = 'rgba(100,85,65,0.55)';
      ctx.fillText(item.label, cx, labelY);

      const fontSize = W < 360 ? 14 : 16;
      ctx.font = '800 ' + fontSize + 'px "PingFang SC", "Microsoft YaHei", sans-serif';

      if (item.isTimer) {
        ctx.fillStyle = Math.ceil(this._timeLeft) <= 8 ? '#b06050' : '#5a7a6a';
      } else if (item.isSpeed) {
        ctx.fillStyle = '#b08050';
      } else if (item.label === '连击' && this._comboCount >= 2) {
        ctx.fillStyle = this._comboCount >= 5 ? '#b06050' : '#7a5a3a';
      } else {
        ctx.fillStyle = '#3a3530';
      }
      ctx.fillText(item.value, cx, valueY);
    }

    ctx.restore();
  },

  _drawStartScreen(W, H) {
    const ctx = this._ctx;

    // 背景
    const bg = ctx.createLinearGradient(0, 0, W * 0.6, H);
    bg.addColorStop(0, '#f8f4ef');
    bg.addColorStop(0.5, '#ede6dc');
    bg.addColorStop(1, '#e8dfd3');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // 柔和光斑
    ctx.save();
    ctx.globalAlpha = 0.03;
    for (let i = 0; i < 5; i++) {
      const lx = W * (i / 4 + 0.08);
      const ly = H * (0.3 + i * 0.1);
      const lr = Math.min(W, H) * 0.28;
      const lg = ctx.createRadialGradient(lx, ly, 0, lx, ly, lr);
      lg.addColorStop(0, 'rgba(210,195,170,1)');
      lg.addColorStop(1, 'rgba(210,195,170,0)');
      ctx.fillStyle = lg;
      ctx.fillRect(lx - lr, ly - lr, lr * 2, lr * 2);
    }
    ctx.restore();

    // 标题
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const titleSize = W < 360 ? 36 : 48;
    ctx.font = '900 ' + titleSize + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#3a3530';
    ctx.fillText('挤泡泡', W / 2, H * 0.32);

    // 副标题
    const subSize = W < 360 ? 13 : 16;
    ctx.font = '400 ' + subSize + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(80,65,50,0.55)';
    ctx.fillText('消灭所有泡泡，避开炸弹！', W / 2, H * 0.32 + titleSize * 0.8 + 10);

    // 开始按钮
    const btnCX = W / 2;
    const btnCY = H * 0.55;
    const btnW2 = 180;
    const btnH2 = 56;
    const btnR = btnH2 / 2;

    this._drawRoundRect(ctx, btnCX - btnW2 / 2, btnCY - btnH2 / 2, btnW2, btnH2, btnR);
    const btnGrad = ctx.createLinearGradient(btnCX - btnW2 / 2, btnCY, btnCX + btnW2 / 2, btnCY);
    btnGrad.addColorStop(0, '#7a9aaa');
    btnGrad.addColorStop(1, '#5a7a8a');
    ctx.fillStyle = btnGrad;
    ctx.fill();

    // 按钮阴影
    ctx.save();
    ctx.shadowColor = 'rgba(90,120,135,0.35)';
    ctx.shadowBlur = 20;
    ctx.shadowOffsetY = 4;
    this._drawRoundRect(ctx, btnCX - btnW2 / 2, btnCY - btnH2 / 2, btnW2, btnH2, btnR);
    ctx.fillStyle = btnGrad;
    ctx.fill();
    ctx.restore();

    // 按钮文字
    ctx.font = '700 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('开始游戏', btnCX, btnCY);

    this._btnStart = { cx: btnCX, cy: btnCY, r: Math.max(btnW2 / 2, btnH2 / 2) };

    ctx.restore();
  },

  _drawWinOverlay(W, H) {
    const ctx = this._ctx;
    ctx.save();
    ctx.fillStyle = 'rgba(230,235,220,0.92)';
    ctx.fillRect(0, 0, W, H);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const titleSize = W < 360 ? 40 : 56;
    ctx.font = '900 ' + titleSize + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#6a7a50';
    ctx.fillText('太棒了！', W / 2, H * 0.3);

    const elapsed = Math.floor(this._timeLimit - this._timeLeft);
    const subSize = W < 360 ? 14 : 18;
    ctx.font = '400 ' + subSize + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(80,70,55,0.65)';
    ctx.fillText('用时 ' + elapsed + ' 秒！', W / 2, H * 0.3 + titleSize * 0.6 + 12);

    let scoreText = '得分 ' + this._score + ' 分';
    if (this._maxCombo >= 2) {
      scoreText += '  最高 ' + this._maxCombo + ' 连击';
    }
    ctx.font = '800 ' + (subSize + 2) + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#6a7a50';
    ctx.fillText(scoreText, W / 2, H * 0.3 + titleSize * 0.6 + 12 + subSize + 16);

    // 历史最高分
    if (this._highScore > 0) {
      const isNew = this._score >= this._highScore;
      ctx.font = '400 ' + subSize + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = isNew ? '#b8860b' : 'rgba(80,70,55,0.5)';
      ctx.fillText((isNew ? '🎉 ' : '') + '历史最高 ' + this._highScore + ' 分', W / 2, H * 0.3 + titleSize * 0.6 + 12 + (subSize + 16) * 2);
    }

    // 按钮
    const btnCX = W / 2;
    const btnCY = H * 0.6;
    const btnW2 = 180;
    const btnH2 = 56;
    const btnR = btnH2 / 2;

    this._drawRoundRect(ctx, btnCX - btnW2 / 2, btnCY - btnH2 / 2, btnW2, btnH2, btnR);
    const btnGrad = ctx.createLinearGradient(btnCX - btnW2 / 2, btnCY, btnCX + btnW2 / 2, btnCY);
    btnGrad.addColorStop(0, '#a8b87a');
    btnGrad.addColorStop(1, '#8a9a5a');
    ctx.fillStyle = btnGrad;
    ctx.fill();

    ctx.save();
    ctx.shadowColor = 'rgba(140,155,90,0.35)';
    ctx.shadowBlur = 20;
    ctx.shadowOffsetY = 4;
    this._drawRoundRect(ctx, btnCX - btnW2 / 2, btnCY - btnH2 / 2, btnW2, btnH2, btnR);
    ctx.fillStyle = btnGrad;
    ctx.fill();
    ctx.restore();

    ctx.font = '700 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('再来一局', btnCX, btnCY);

    this._btnWin = { cx: btnCX, cy: btnCY, r: Math.max(btnW2 / 2, btnH2 / 2) };

    ctx.restore();
  },

  _drawFailOverlay(W, H) {
    const ctx = this._ctx;
    ctx.save();
    ctx.fillStyle = 'rgba(235,218,218,0.92)';
    ctx.fillRect(0, 0, W, H);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const titleSize = W < 360 ? 40 : 56;
    ctx.font = '900 ' + titleSize + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#8a5555';
    ctx.fillText('爆炸了！', W / 2, H * 0.3);

    const subSize = W < 360 ? 14 : 18;
    ctx.font = '400 ' + subSize + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = 'rgba(80,55,55,0.6)';
    ctx.fillText('下次小心炸弹！', W / 2, H * 0.3 + titleSize * 0.6 + 12);

    // 本局得分
    ctx.font = '800 ' + (subSize + 2) + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#8a5555';
    ctx.fillText('得分 ' + this._score + ' 分', W / 2, H * 0.3 + titleSize * 0.6 + 12 + subSize + 16);

    // 历史最高分
    if (this._highScore > 0) {
      ctx.font = '400 ' + subSize + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = 'rgba(80,55,55,0.5)';
      ctx.fillText('历史最高 ' + this._highScore + ' 分', W / 2, H * 0.3 + titleSize * 0.6 + 12 + (subSize + 16) * 2);
    }

    // 按钮
    const btnCX = W / 2;
    const btnCY = H * 0.55;
    const btnW2 = 180;
    const btnH2 = 56;
    const btnR = btnH2 / 2;

    this._drawRoundRect(ctx, btnCX - btnW2 / 2, btnCY - btnH2 / 2, btnW2, btnH2, btnR);
    const btnGrad = ctx.createLinearGradient(btnCX - btnW2 / 2, btnCY, btnCX + btnW2 / 2, btnCY);
    btnGrad.addColorStop(0, '#b07a7a');
    btnGrad.addColorStop(1, '#8a5555');
    ctx.fillStyle = btnGrad;
    ctx.fill();

    ctx.save();
    ctx.shadowColor = 'rgba(140,85,85,0.35)';
    ctx.shadowBlur = 20;
    ctx.shadowOffsetY = 4;
    this._drawRoundRect(ctx, btnCX - btnW2 / 2, btnCY - btnH2 / 2, btnW2, btnH2, btnR);
    ctx.fillStyle = btnGrad;
    ctx.fill();
    ctx.restore();

    ctx.font = '700 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('不服再来', btnCX, btnCY);

    this._btnFail = { cx: btnCX, cy: btnCY, r: Math.max(btnW2 / 2, btnH2 / 2) };

    ctx.restore();
  },

  /**
   * 绘制声音开关按钮（右上角圆形喇叭图标）
   */
  _drawSoundButton(W) {
    const ctx = this._ctx;
    const r = 17;  // 按钮半径
    const top = this._safeTop;
    const cx = W - r - 8;
    const cy = top + HUD_HEIGHT / 2;  // HUD 栏垂直居中

    ctx.save();

    // 圆形背景——更实心、更明显
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TWO_PI);
    if (this._soundOn) {
      ctx.fillStyle = 'rgba(90,75,55,0.18)';
      ctx.strokeStyle = 'rgba(90,75,55,0.45)';
    } else {
      ctx.fillStyle = 'rgba(180,70,70,0.12)';
      ctx.strokeStyle = 'rgba(180,70,70,0.5)';
    }
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();

    // 喇叭图标 — 更大、线条更粗
    const s = 9;  // 图标缩放（原7）
    const ox = cx - 2;
    const oy = cy;

    const iconColor = this._soundOn ? 'rgba(70,55,35,0.85)' : 'rgba(180,60,60,0.8)';
    ctx.fillStyle = iconColor;
    ctx.strokeStyle = iconColor;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 喇叭主体：小矩形 + 梯形喇叭口
    ctx.beginPath();
    ctx.moveTo(ox - s * 0.45, oy - s * 0.2);
    ctx.lineTo(ox - s * 0.05, oy - s * 0.2);
    ctx.lineTo(ox + s * 0.4, oy - s * 0.5);
    ctx.lineTo(ox + s * 0.4, oy + s * 0.5);
    ctx.lineTo(ox - s * 0.05, oy + s * 0.2);
    ctx.lineTo(ox - s * 0.45, oy + s * 0.2);
    ctx.closePath();
    ctx.fill();

    if (this._soundOn) {
      // 有声：画声波弧线（3层，从小到大）
      ctx.beginPath();
      ctx.arc(ox + s * 0.4, oy, s * 0.3, -0.55, 0.55);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(ox + s * 0.4, oy, s * 0.55, -0.5, 0.5);
      ctx.stroke();
    } else {
      // 静音：画粗 X 斜线
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(ox + s * 0.1, oy - s * 0.5);
      ctx.lineTo(ox + s * 0.6, oy + s * 0.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ox + s * 0.6, oy - s * 0.5);
      ctx.lineTo(ox + s * 0.1, oy + s * 0.5);
      ctx.stroke();
    }

    // 记录按钮区域
    this._btnSound = { cx: cx, cy: cy, r: r };

    ctx.restore();
  }

});
