# 挤泡泡大作战 🫧

一款解压休闲微信小程序游戏——点击屏幕上漂浮的泡泡来挤破它们，在限定时间内清空所有泡泡即可过关！

## 游戏玩法

- **挤泡泡**：点击漂浮的泡泡将其挤破，获得分数
- **炸弹泡泡**：深色泡泡是炸弹，点错会扣 5 秒时间！
- **连击系统**：快速连续挤破泡泡触发连击，连击越高得分越多，并伴随音调递升的连击音效
- **闯关模式**：每关 30 秒限时，清空所有泡泡即可进入下一关
- **难度递增**：连续通关 5 关无失败后，泡泡移动速度逐渐加快
- **最高分记录**：24 小时内保留最高分

## 项目结构

```
bubble-pop-miniapp/
├── app.js                          # 小程序入口
├── app.json                        # 全局配置（自定义导航栏）
├── app.wxss                        # 全局样式
├── project.config.json             # 微信开发者工具项目配置
├── sitemap.json                    # 小程序索引配置
├── pages/
│   └── game/
│       ├── game.js                 # 游戏主逻辑（1014行）
│       ├── game.json               # 页面配置
│       ├── game.wxml               # 页面结构（Canvas）
│       └── game.wxss               # 页面样式
└── utils/
    ├── game-engine.js              # 游戏引擎（404行）
    │   ├── Particle               # 粒子特效（破裂/爆炸碎片）
    │   ├── ShockWave              # 冲击波扩散特效
    │   ├── Bubble                 # 泡泡实体（移动/摆动/渐变绘制）
    │   └── ConfettiSystem         # 胜利彩纸系统
    └── audio.js                    # 音效模块（742行）
        ├── Web Audio API           # 模拟器端实时合成
        ├── wx.InnerAudioContext    # 真机端预生成 WAV 播放
        └── 双轨自动适配            # 检测环境自动切换
```

## 技术要点

### Canvas 2D 渲染

- 使用微信小程序 Canvas 2D API（`type="2D"`），通过 `SelectorQuery` 获取节点
- 游戏主循环基于 `canvas.requestAnimationFrame()`
- 所有界面（开始画面/HUD/胜利/失败）均在 Canvas 上绘制，零 DOM 依赖
- 自适应设备 DPR（设备像素比），保证 Retina 屏清晰渲染
- 自定义导航栏（`navigationStyle: custom`），HUD 自动适配胶囊按钮位置

### 双轨音频系统

| 环境 | 方案 | 说明 |
|------|------|------|
| 模拟器 | Web Audio API | `AudioContext` 实时合成音效，即点即播 |
| 真机 | `wx.createInnerAudioContext()` | 启动时生成 PCM WAV 写入用户目录，播放时读取缓存 |

**音效清单**：

| 音效 | 风格 | 触发时机 |
|------|------|---------|
| Pop | 带通噪声 + softPop 脉冲 | 挤破泡泡 |
| Bomb | 低频锯齿波下行扫频 | 触碰炸弹 |
| Win | C-E-G-C 纯音上行 | 通关 |
| Combo | 正弦波频率滑升（连击越高频率越高） | 连击触发 |
| ComboWin | 快速上行六音音阶 | 连击状态下通关 |

**缓存策略**：通过 `SFX_VERSION` 版本号文件检测，参数变更后自动删除旧 WAV 并重新生成。

### 视觉特效

- **莫兰迪配色**：8 种柔和色调（雾蓝/灰紫/藕粉/豆绿/奶咖/驼米/暖杏/灰青）
- **泡泡径向渐变**：3 阶 `addColorStop`，自带高光偏移模拟 3D 质感
- **粒子爆炸**：挤破时向四周喷射彩色粒子，带阻尼衰减
- **冲击波**：破裂瞬间扩散的同心圆波纹
- **屏幕震动**：炸弹爆炸时全屏震动反馈
- **红色闪烁**：误触炸弹时屏幕边缘红色警告
- **胜利彩纸**：通关时从顶部落下的彩色纸屑

### 游戏机制

- **连击窗口**：0.8 秒内连续挤破触发连击，连击数 2~12 对应不同音效频率
- **炸弹机制**：每关随机出现深色炸弹泡泡，点击扣 5 秒
- **渐进难度**：连续通关 5 关无失败后，`speedMultiplier` 以 5% 速率递增
- **高分持久化**：`wx.setStorageSync` 存储，24 小时自动过期

## 快速开始

### 环境要求

- [微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html) 最新稳定版
- 微信小程序 AppID（在 `project.config.json` 中配置）

### 运行步骤

1. 克隆仓库
   ```bash
   git clone https://github.com/<your-username>/bubble-pop-miniapp.git
   ```

2. 用微信开发者工具打开项目目录

3. 编译运行，在模拟器中即可体验

4. 真机调试：点击「预览」生成二维码，微信扫码体验完整音效

### AppID 配置

项目自带 AppID 仅供参考，正式使用请替换为你自己的：

```json
// project.config.json
{
  "appid": "你的AppID"
}
```

## 声音开关

游戏内右上角喇叭图标可随时开关声音，偏好自动持久化到本地存储。

## 许可证

MIT License
