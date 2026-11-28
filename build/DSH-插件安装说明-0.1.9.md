# DeskPet 0.1.9 · DSH 插件安装说明

这个包里是 DSH 插件形态的桌宠。它不包含独立桌面 App；独立 App 请用同目录的
`DeskPet-0.1.9.dmg`。

## 包里有什么

```
DeskPet-DSH-Plugin-0.1.9/
├── 安装说明.md          ← 本文件
└── dsh-deskpet/         ← 要安装的插件目录
    ├── package.json
    ├── cordis.patch.yml
    ├── index.js         ← 宿主装配
    ├── client.js        ← 工作台与桌宠界面
    ├── src/core/        ← 零依赖内核
    ├── assets/          ← 可动立绘、像素素材（许可见 THIRD-PARTY-NOTICES.md）
    └── locale/
```

插件包**不含** API Key、DSH 配置、会话记录或任何本机用户数据。

## 安装

### 方式一：DSH 插件面板（推荐）

1. 解压 `DeskPet-DSH-Plugin-0.1.9.zip`。
2. 打开 DSH 的 **Plugins** 面板，点 **Add plugin**。
3. 选择解压出来的 `dsh-deskpet` 目录（不是外层 `DeskPet-DSH-Plugin-0.1.9`）。
4. 安装完成后，在 Plugins 列表里确认 `dsh-deskpet` 已启用。
5. 打开一个新会话，桌宠和新版工作台才会挂载。

### 方式二：命令行

```bash
dsh plugin --profile <你的 profile> add /绝对路径/DeskPet-DSH-Plugin-0.1.9/dsh-deskpet
```

也可以直接装 npm 包：

```bash
dsh plugin --profile <你的 profile> add ./dsh-deskpet-0.1.9.tgz
```

## 第一次用

- 插件默认**不注入人格、不暴露桌宠工具、不旁观普通 DSH 对话**。需要这些能力时，
  在插件设置里逐项打开；默认状态不会影响你平时用的助手。
- 桌宠对话在桌宠自己的输入框里进行。设置 →「模型与语音」可以配置模型；
  工作台五页为「概览 / 形象 / 记忆 / 档案 / 设置」。
- 数据保存在 DSH 当前 profile 的插件存储里，不会写到独立版的 `~/.deskpet`。
- 语音输入在 DSH 插件里走浏览器自身的 `SpeechRecognition`（Chromium 系浏览器），
  是否可用取决于你的浏览器与麦克风授权；它与独立版的原生离线听写是两条路径。

## 卸载

在 Plugins 面板移除 `dsh-deskpet`；命令行可用 `dsh plugin --help` 查看当前版本支持的
移除子命令。移除后插件数据是否保留取决于 DSH 的插件数据策略；重要记忆请先在设置里导出备份。

## 版本与许可

- 插件版本：0.1.9
- 项目代码：MIT
- 第三方素材与代码：见 `dsh-deskpet/THIRD-PARTY-NOTICES.md`
- 本包没有 Apple 公证，也不需要（它不是独立 App）。
