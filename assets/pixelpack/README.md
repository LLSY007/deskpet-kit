# RPG Pixel Pack（素材子集）

本目录是从 [JaiGod/rpg-pixel-pack](https://github.com/JaiGod/rpg-pixel-pack) 抽取的
**角色分层素材**子集，供 `src/core/portrait.js` 拼装 32×32 星露谷风格小人使用。

## 出处

- 仓库：https://github.com/JaiGod/rpg-pixel-pack
- 作者：Jaineil Rana (JaKing)
- 许可证（双许可，见仓库 LICENSE）：
  - **美术素材 —— CC0 1.0 Universal**（公共领域，商用免授权免署名）
  - **源代码 —— MIT License**

## 本目录包含（保持源仓库相对结构）

```
characters/
  characters.json                    角色分层元数据（frame_size / layer_order / palette_swap / layers / presets）
  layers/male/{accessory,body,cape,hair,hair_back,head,legs,offhand,torso,weapon}/
  layers/female/{...同上 10 个子目录...}/
assets/
  palette/
    ramps.json                       86 组 4 阶色板（skin_* 6 / hair_* 8 / cloth_* 16 / 其余材质与场景色）
    swap_keys.json                   primary 与 secondary 各 4 个可替换关键色
```

素材为 CC0 1.0：可自由复制、修改、分发，含商用，无需授权或署名。
