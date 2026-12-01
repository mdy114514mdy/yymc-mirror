#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""第二个补丁：①把 tools/saveexport.js 同步进单文件游戏；②「编辑世界」加「导出·本站」；
③导入入口改成 SaveExport.importAny（自动分辨本站存档 / 原版存档）。

可重复运行：模块块每次覆盖，按钮与分发只补一次。
用法：python tools/patch_game2.py [--check]
"""
import io
import os
import re
import shutil
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = os.path.join(ROOT, 'game', 'OpusMC.v6.html')
MODULE = os.path.join(ROOT, 'tools', 'saveexport.js')

# 1) 按钮：149 那一格原来是禁用的「打开备份文件夹」
OLD_BTN = """      label: '打开备份文件夹',
      ...no
"""
NEW_BTN = """      label: this.busy ? '导出中…' : '导出·本站（.zip）',
      enabled: !this.busy,
      tip: ['原样打包数据库里的存档，不做任何转换', '导入后缺口由游戏自己实时生成，和原存档一致'],
      onClick: () => this.exportRawNow()
"""

# 2) 方法：挂在 exportNow 后面
ANCHOR_METHOD = """    } finally {
      this.busy = false;
      this.progress = 0;
      this.progressText = '';
      this.layout();
    }
  }
"""

NEW_METHOD = ANCHOR_METHOD + """  // 导出「本站存档」：数据库原样打包，导入时原封写回（不转换、不补块）
  async exportRawNow() {
    if (this.busy) return;
    const ui = this.game.ui;
    this.busy = true;
    this.progress = 0;
    this.progressText = '准备中…';
    this.layout();
    const t0 = performance.now();
    try {
      const res = await SaveExport.exportRaw(this.world, (f, t) => {
        this.progress = f;
        this.progressText = t;
      });
      const blob = SaveExport.save(SaveExport.zip(res.files), this.world.name + '-本站');
      ui.toast('已导出本站存档', (blob.size / 1048576).toFixed(1) + ' MB · ' + res.chunks + ' 区块 · ' + ((performance.now() - t0) / 1000).toFixed(1) + ' 秒');
    } catch (e) {
      ui.toast('导出失败', String(e && e.message || e).slice(0, 70));
    } finally {
      this.busy = false;
      this.progress = 0;
      this.progressText = '';
      this.layout();
    }
  }
"""

# 3) 导入分发
OLD_RUN = "    VanillaImport.run(game, files, (p, s) => {"
NEW_RUN = "    SaveExport.importAny(game, files, (p, s) => {"


def main():
    check = '--check' in sys.argv
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    html = io.open(TARGET, encoding='utf-8', newline='').read()
    module = io.open(MODULE, encoding='utf-8', newline='').read()
    crlf = '\r\n' in html
    fix = (lambda s: s.replace('\n', '\r\n')) if crlf else (lambda s: s)

    # --- 同步模块块 ---
    m = re.search(r'/\* ==== js/saveexport\.js ==== \*/', html)
    if not m:
        print('没找到 saveexport 模块块，先把 patch_game.py 跑一遍')
        return 2
    st = html.rindex('<script', 0, m.start())
    en = html.index('</script>', m.start())
    body = html[st + 8:en]
    want = '\r\n' + fix(module.rstrip()) + '\r\n' if crlf else '\n' + module.rstrip() + '\n'
    changed_module = body.strip() != want.strip()
    if changed_module:
        html = html[:st + 8] + want + html[en:]

    # --- 按钮 ---
    added_btn = False
    if fix(OLD_BTN) in html:
        html = html.replace(fix(OLD_BTN), fix(NEW_BTN), 1)
        added_btn = True

    # --- 方法 ---
    added_method = False
    if 'async exportRawNow()' not in html:
        n = html.count(fix(ANCHOR_METHOD))
        if n != 1:
            print('方法锚点命中 %d 次' % n)
            return 2
        html = html.replace(fix(ANCHOR_METHOD), fix(NEW_METHOD), 1)
        added_method = True

    # --- 导入分发 ---
    dispatch = False
    if fix(OLD_RUN) in html:
        html = html.replace(fix(OLD_RUN), fix(NEW_RUN), 1)
        dispatch = True

    print('模块更新: %s | 按钮: %s | 方法: %s | 分发: %s' % (changed_module, added_btn, added_method, dispatch))
    if not (changed_module or added_btn or added_method or dispatch):
        print('已是最新')
        return 0

    if check:
        print('（未写入）')
        return 0

    bak = os.path.join(os.path.dirname(ROOT), '_tmp', 'OpusMC.v6.%s.p2.bak' % time.strftime('%Y%m%d-%H%M%S'))
    shutil.copy2(TARGET, bak)
    io.open(TARGET, 'w', encoding='utf-8', newline='').write(html)
    print('已写入（备份 %s）' % bak)
    return 0


if __name__ == '__main__':
    sys.exit(main())
