// dictate.swift —— 桌宠独立版的 macOS 原生听写子进程。
//
// 为什么是子进程而不是在主进程里跑：
//   - Electron 主进程是 JS，直接调 SFSpeechRecognizer 需要原生绑定（额外依赖+体积）
//   - 独立 swift 二进制可以被 Electron spawn，用 stdin/stdout 走简单的行协议
//
// 协议（stdin 行命令 / stdout 行 JSON，每行一条）：
//   stdin  "STOP\n"    → 结束本轮录音，等 FINAL 后输出 final 并退出
//   stdout {"type":"status","state":"authorizing|listening|stopping|error","detail":...}
//   stdout {"type":"partial","text":"..."}     实时部分结果（shouldReportPartialResults）
//   stdout {"type":"final","text":"..."}        最终整句（可能为空）
//
// 交互正好对上「点一下开始 + 中途停顿继续说 + 再点一下结束」：
//   开始 = spawn 本进程 → 一直录、一直吐 partial
//   停顿 = 什么都不发，引擎自己断句，recognitionTask 持续收
//   结束 = 写 "STOP\n" → endAudio → 收 FINAL → 输出 final → 退出
//
// 依赖：macOS Speech（SFSpeechRecognizer，on-device 普通话）+ AVFoundation 录音。
// 目标机 Info.plist 必须带 NSSpeechRecognitionUsageDescription（授权框），
// 否则 requestAuthorization 直接不授权、表现为「点录音必 not-allowed」。

import AppKit
import Speech
import AVFoundation
import Foundation

// stdout 必须行缓冲 flush，否则管道另一端读不到半行。
func emit(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj),
       let s = String(data: data, encoding: .utf8) {
        print(s)
        fflush(stdout)
    }
}

func status(_ state: String, _ detail: String = "") {
    emit(["type": "status", "state": state, "detail": detail])
}

var finalText = ""
var ended = false

func finish(_ text: String) {
    if ended { return }
    ended = true
    finalText = text
    emit(["type": "final", "text": text])
    // 输出 final 后立即退出，主进程靠 exit 感知「这轮转写收完了」。
    exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")) else {
    status("error", "设备不支持中文语音识别（SFSpeechRecognizer zh-CN 创建失败）")
    exit(2)
}
emit(["type": "status", "state": "init", "detail": "onDevice=\(recognizer.supportsOnDeviceRecognition)"])

status("authorizing")
SFSpeechRecognizer.requestAuthorization { auth in
    if auth != .authorized {
        status("error", "语音识别授权未通过：\(auth.rawValue)（0未定/1拒绝/2受限/3已授权）")
        exit(3)
    }

    // 麦克风授权（AVAudioEngine 首次 start 时系统会自行弹麦克风授权框）
    let engine = AVAudioEngine()
    let req = SFSpeechAudioBufferRecognitionRequest()
    req.shouldReportPartialResults = true
    req.requiresOnDeviceRecognition = true

    let input = engine.inputNode
    let fmt = input.outputFormat(forBus: 0)
    input.installTap(onBus: 0, bufferSize: 1024, format: fmt) { buffer, _ in
        req.append(buffer)
    }

    _ = recognizer.recognitionTask(with: req) { result, error in
        if let r = result {
            let t = r.bestTranscription.formattedString
            if !t.isEmpty { emit(["type": "partial", "text": t]) }
            if r.isFinal { finish(t) }
        }
        if let e = error {
            // kAFAssistantErrorDomain 常见码 216=网络/服务不可用，但我们是 on-device；
            // 真出错时把 localDesc 报出去，主进程据此显示而非静默。
            status("error", e.localizedDescription)
            finish(finalText)
        }
    }

    do {
        engine.prepare()
        try engine.start()
        status("listening")
    } catch {
        status("error", "麦克风启动失败：\(error.localizedDescription)")
        exit(6)
    }

    // stdin 监听：收到 "STOP\n" 就结束录音。readabilityHandler 在主 run loop 上触发，
    // 与 app.run() 的事件循环共存。
    FileHandle.standardInput.readabilityHandler = { handle in
        let data = handle.availableData
        if data.isEmpty { return } // EOF：麦克风被外部关掉之类
        if let line = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
           line == "STOP" {
            status("stopping")
            req.endAudio()   // 触发 FINAL → finish() 输出 final 并退出
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            FileHandle.standardInput.readabilityHandler = nil
        }
    }
}
app.run()