// preload.js —— 在渲染进程与主进程之间架一座最小桥。
//
// 通过 contextBridge 暴露窗口操作和本机 HTTP 代理：
//   - baseUrl：本地桌宠服务的地址（主进程决定，渲染层不猜端口）
//   - fetch(url, init)：把 HTTP 请求交给主进程发（Node 侧，无 CORS），
//     这样 file:// 渲染页跨域取本地服务不会被浏览器 CORS 拦下。
//   - moveBy(dx, dy)：把整个透明窗拖到新位置（渲染层算出位移后请主进程搬窗）
//   - setWorkshopOpen(open)：在桌宠窗口和设置面板尺寸之间切换。
//   - hideToTray()：把窗口收起（进程还活着，菜单栏图标能叫醒它）
//   - quitApp()：真正退出桌宠（走 app.quit()，和托盘「退出」同一条路）
//
// 保持 contextIsolation:true，渲染层没有 Node 能力，安全边界不破。

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('__DESKPET__', {
  baseUrl: ipcRenderer.invoke('deskpet:baseUrl'),
  // 拖拽移动：渲染层只报相对位移，主进程负责读当前位置并累加，
  // 避免渲染层拿到被篡改的窗口坐标。
  moveBy: (dx, dy) => ipcRenderer.send('deskpet:moveBy', { dx, dy }),
  setWorkshopOpen: (open) => ipcRenderer.invoke('deskpet:workshop', open),
  onOpenSettings: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('deskpet:open-settings', listener)
    return () => ipcRenderer.removeListener('deskpet:open-settings', listener)
  },
  // 原生听写（macOS SFSpeechRecognizer on-device 子进程）：
  //   dictationStart = 主进程 spawn dictate 子进程开始录音，返回 Promise<{ok,error?}>
  //   dictationStop  = 写 STOP 让子进程 endAudio，等 final 后自动退出
  //   dictationCancel= 立刻杀掉子进程（用户关窗/连点）
  //   onDictationEvent = 订阅子进程回传的行 JSON（status/partial/final/exit），返回解绑函数
  dictationStart: () => ipcRenderer.invoke('deskpet:dictation:start'),
  dictationStop: () => ipcRenderer.send('deskpet:dictation:stop'),
  dictationCancel: () => ipcRenderer.send('deskpet:dictation:cancel'),
  onDictationEvent: (callback) => {
    const listener = (_event, msg) => callback(msg)
    ipcRenderer.on('deskpet:dictation:event', listener)
    return () => ipcRenderer.removeListener('deskpet:dictation:event', listener)
  },
  // 所有 /deskpet/* 请求走这里。init 只允许 method/headers/body（都可序列化）。
  fetch: (url, init) => ipcRenderer.invoke('deskpet:fetch', url, init),
  // 收起 / 退出：窗口 frame:false 没有关闭按钮，LSUIElement 没有 Dock 图标，
  // 所以"关掉桌宠"这件事必须由用户自己点得到 —— 这两条就是那条路。
  //   hideToTray = 藏起来（不杀进程，菜单栏图标或再点一次 app 图标能叫醒）
  //   quitApp   = 彻底退出
  hideToTray: () => ipcRenderer.invoke('deskpet:hide'),
  quitApp: () => ipcRenderer.invoke('deskpet:quit'),
  // 自主漫游：渲染层可选的控制入口（开关 / 散散步 / 读状态），返回 Promise。
  //   status  -> {running, paused, pauseReason, state, facing, position}
  //   pause / resume / wander / stop -> boolean
  // 漫游本身由主进程的适配器驱动，这里只是编排桥，不碰 DOM/坐标。
  roamControl: (action) => ipcRenderer.invoke('deskpet:roam-control', action),
  // 主进程在漫游状态/朝向变化时推来的建议动作名，渲染层可据此切帧。
  // 返回解绑函数，和 onOpenSettings / onDictationEvent 同款范式。
  onRoamMove: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('deskpet:roam-anim', listener)
    return () => ipcRenderer.removeListener('deskpet:roam-anim', listener)
  },
})
