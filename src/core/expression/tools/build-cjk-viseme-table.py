#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build-cjk-viseme-table.py — 生成汉字 → viseme 紧凑表。

数据来源（MIT）：
  https://github.com/mozillazg/pinyin-data
  - kMandarin_8105.txt：通用规范汉字表》(2013) 8105 常用字的"最常用读音"（**推荐**）
  - kHanyuPinlu.txt：康熙字典拼音录（Unicode 序，覆盖更全但非常用字优先）
  - pinyin.txt：全量汉字多音字表（备用）

用法：
  # 1) 准备数据（禁用裸 curl api.github.com，用已登录的 gh CLI）
  mkdir -p /tmp/pinyinwork
  gh api repos/mozillazg/pinyin-data/contents/kMandarin_8105.txt \
     -H "Accept: application/vnd.github.raw" > /tmp/pinyinwork/kMandarin_8105.txt

  # 2) 生成
  python3 src/core/expression/tools/build-cjk-viseme-table.py \
     --han /tmp/pinyinwork/kMandarin_8105.txt \
     --out src/core/expression/cjk-visemes.js --count 8105

输出格式（供 src/core/expression/cjk-visemes.js 直接 import）：
  每个汉字 = 声母 viseme + 韵母 viseme，code = onset * 16 + rime，落在 0x2000..0x20E0。

许可证：脚本本仓库自有；数据 MIT © mozillazg/pinyin-data（见 provenance.js）。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

# ---- viseme 索引（与 src/core/expression/visemes.js 的 VISEMES 顺序一致，Oculus 15 口型） ----
VISEMES = ["sil", "PP", "FF", "TH", "DD", "kk", "CH", "SS", "nn", "RR", "aa", "E", "ih", "oh", "ou"]
VID = {v: i for i, v in enumerate(VISEMES)}

# 声母 → viseme
INITIAL_VISEME = {
    "b": "PP", "p": "PP", "m": "PP",
    "f": "FF",
    "d": "DD", "t": "DD",
    "n": "nn", "l": "nn",
    "g": "kk", "k": "kk", "h": "kk",
    "j": "CH", "q": "CH", "x": "CH",
    "zh": "RR", "ch": "RR", "sh": "RR", "r": "RR",
    "z": "SS", "c": "SS", "s": "SS",
}
INITIALS = sorted(INITIAL_VISEME, key=len, reverse=True)

# 韵母 → viseme（普通话 35 个韵母）
FINAL_VISEME = {
    "a": "aa", "o": "oh", "e": "E", "ê": "E", "er": "E",
    "ai": "E", "ei": "E", "ao": "oh", "ou": "ou",
    "an": "aa", "en": "E", "ang": "aa", "eng": "E",
    "i": "ih", "ia": "ih", "ie": "E", "iao": "oh", "iu": "ou", "iou": "ou",
    "ian": "E", "in": "ih", "iang": "ih", "ing": "ih", "iong": "oh",
    "u": "ou", "ua": "aa", "uo": "oh", "uai": "aa", "ui": "ih", "uei": "ih",
    "uan": "aa", "un": "ou", "uen": "E", "uang": "ih", "ueng": "ih",
    "ü": "ou", "üe": "E", "van": "E", "vn": "ou",
    "io": "E", "ei": "E", "n": "nn", "ng": "oh",
}

# 声母 + 韵母（零声母时 onset = sil）
TONE_MAP = {
    "ā": ("a", 1), "á": ("a", 2), "ǎ": ("a", 3), "à": ("a", 4),
    "ē": ("e", 1), "é": ("e", 2), "ě": ("e", 3), "è": ("e", 4),
    "ī": ("i", 1), "í": ("i", 2), "ǐ": ("i", 3), "ì": ("i", 4),
    "ō": ("o", 1), "ó": ("o", 2), "ǒ": ("o", 3), "ò": ("o", 4),
    "ū": ("u", 1), "ú": ("u", 2), "ǔ": ("u", 3), "ù": ("u", 4),
    "ǖ": ("ü", 1), "ǘ": ("ü", 2), "ǚ": ("ü", 3), "ǜ": ("ü", 4),
    "ń": ("n", 2), "ň": ("n", 3), "ǹ": ("n", 4),
    "ḿ": ("m", 2), "m̀": ("m", 4),
}

# ---- 解析 ----

def strip_tone(syllable: str) -> tuple[str, int]:
    """去掉声调符号，返回 (无调拼音, 声调号 0-4)。"""
    out = []
    tone = 0
    for ch in syllable:
        if ch in TONE_MAP:
            base, t = TONE_MAP[ch]
            out.append(base)
            tone = t
        else:
            out.append(ch)
    return "".join(out), tone


def split_syllable(syllable: str) -> tuple[str, str]:
    """拆出 (声母, 韵母)。"""
    s, _ = strip_tone(syllable)
    s = s.replace("ü", "v")  # 统一用 v 表示 ü，避免编码歧义
    for ini in INITIALS:
        if s.startswith(ini) and len(s) > len(ini):
            return ini, s[len(ini):]
    return "", s


def viseme_for_final(fin: str) -> str:
    fin = fin.replace("v", "ü")
    if fin in FINAL_VISEME:
        return FINAL_VISEME[fin]
    # 兜底：按主元音取
    for v in ("a", "o", "e", "i", "u", "ü"):
        if v in fin:
            return {"a": "aa", "o": "oh", "e": "E", "i": "ih", "u": "ou", "ü": "ou"}[v]
    return "E"


ARROW_RE = re.compile(r"->\s*([a-zA-Zǖǘǚǜüāáǎàēéěèīíǐìōóǒòūúǔùńňǹḿ̀]+)")


def parse_han(path: Path):
    """解析 pinyin-data 的汉字表 -> [(codepoint, char, pinyin)]，保持文件顺序。

    支持两种文件：
      - kHanyuPinlu.txt    （康熙字典拼音录，Unicode 序）
      - kMandarin_8105.txt （《通用规范汉字表》8105 常用字，"最常用读音"）
    行格式： "U+XXXX: pīnyīn[,pīnyīn]  # 字 [?-> 拼音]"
    """
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        head, sep, tail = line.partition("#")
        if not sep:
            continue
        head = head.strip()
        if ":" not in head:
            continue
        cp_txt, _, py = head.partition(":")
        cp_txt = cp_txt.strip()
        try:
            cp = int(cp_txt[2:], 16) if cp_txt.upper().startswith("U+") else int(cp_txt)
        except ValueError:
            continue
        if cp > 0xFFFF:  # 只收 BMP（扩展 B 区罕用字跳过）
            continue
        tail = tail.strip()
        if not tail:
            continue
        char = tail[0]
        # "?-> 拼音" 表示标注者给出的更正读音，优先采用
        m = ARROW_RE.search(tail)
        if m:
            py = m.group(1)
        py = py.strip().split(",")[0].strip()
        if not py:
            continue
        out.append((cp, char, py))
    return out


def build(entries, count: int):
    chars = []
    codes = []
    skipped = []
    for cp, char, py in entries[:count]:
        ini, fin = split_syllable(py)
        onset = VID[INITIAL_VISEME.get(ini, "sil")]
        rime = VID[viseme_for_final(fin)]
        code = onset * 16 + rime
        if code > 0x0E0:
            skipped.append((char, py, code))
            continue
        chars.append(char)
        codes.append(code)
    return chars, codes, skipped


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--han", default="/tmp/pinyinwork/kMandarin_8105.txt")
    ap.add_argument("--out", default="src/core/expression/cjk-visemes.js")
    ap.add_argument("--count", type=int, default=8105)
    args = ap.parse_args()

    entries = parse_han(Path(args.han))
    if not entries:
        print("no entries parsed from", args.han, file=sys.stderr)
        return 1
    chars, codes, skipped = build(entries, args.count)
    if skipped:
        print("skipped %d overflow entries, e.g. %r" % (len(skipped), skipped[:5]), file=sys.stderr)

    keys = "".join(chars)
    code_chars = "".join(chr(0x2000 + c) for c in codes)

    js = f"""// AUTO-GENERATED by src/core/expression/tools/build-cjk-viseme-table.py — 请勿手改。
// 数据源：https://github.com/mozillazg/pinyin-data (MIT) — kHanyuPinlu.txt（字频降序）
// 生成参数：--count {args.count}
//
// 编码：每个汉字 = 声母 viseme + 韵母 viseme。code = onset * 16 + rime，
// 字符值 = 0x2000 + code，故取值域 0x2000..0x20E0。
// VISEME 顺序见 src/core/expression/visemes.js 的 VISEMES（Oculus 15 口型）。

/** 常用汉字（按字频降序，共 {len(chars)} 个）。 */
export const CJK_KEYS = {json.dumps(keys, ensure_ascii=False)}

/** 与 CJK_KEYS 一一对应的编码字符（0x2000 + onset*16 + rime）。 */
export const CJK_CODES = {json.dumps(code_chars, ensure_ascii=False)}
"""

    Path(args.out).write_text(js, encoding="utf-8")
    print("wrote %s: %d han, %d bytes" % (args.out, len(chars), len(js.encode("utf-8"))))
    return 0


if __name__ == "__main__":
    sys.exit(main())
