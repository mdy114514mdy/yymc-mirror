#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 tools/saveexport.js 注入单文件版游戏，并给「编辑世界」界面加一个导出按钮。

用法:
    python tools/patch_game.py                 # 打补丁（原地，先备份到 _tmp）
    python tools/patch_game.py --check         # 只检查，不写

幂等：文件里已经有 js/saveexport.js 时直接退出，不会重复插入。
"""
import io
import os
import shutil
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = os.path.join(ROOT, 'game', 'OpusMC.v6.html')
MODULE = os.path.join(ROOT, 'tools', 'saveexport.js')

MARK = '/* ==== js/saveexport.js ==== */'

# ---- 1. 「编辑世界」里的「进行备份」（网页版是禁用的）换成真的导出 ----
OLD_BTN = """      label: '进行备份',
      ...no
"""
NEW_BTN = """      label: this.busy ? '导出中…' : '导出存档（.zip）',
      enabled: !this.busy,
      tip: ['把这个世界打包成原版 26.2 存档 .zip', '电脑版可以直接打开；也能用「导入原版存档」回灌'],
      onClick: () => this.exportNow()
"""

# ---- 2. exportNow + 进度条 ----
OLD_SAVE = """  async save() {
    this.world.name = this.name.trim() || this.world.name;
    await DB.putWorld(this.world);
    this.back();
  }
"""
NEW_SAVE = """  async save() {
    this.world.name = this.name.trim() || this.world.name;
    await DB.putWorld(this.world);
    this.back();
  }
  // 导出成原版 26.2 存档 .zip（js/saveexport.js）：转换在后台按 40 ms 让出一次，界面照常刷新
  async exportNow() {
    if (this.busy) return;
    const ui = this.game.ui;
    this.busy = true;
    this.progress = 0;
    this.progressText = '准备中…';
    this.layout();
    const t0 = performance.now();
    try {
      const res = await SaveExport.build(this.world, (f, t) => {
        this.progress = f;
        this.progressText = t;
      });
      this.progressText = '打包中…';
      const blob = SaveExport.save(SaveExport.zip(res.files), this.world.name);
      const mb = blob.size / 1048576,
        secs = (performance.now() - t0) / 1000;
      ui.toast('导出完成', mb.toFixed(1) + ' MB · ' + res.stats.chunks + ' 区块 · ' + secs.toFixed(1) + ' 秒');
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

# ---- 3. 进度画在「世界名称」下面 ----
OLD_DRAW = """  drawExtra(ui) {
    Font.draw(ui.ctx, '世界名称', this.field.x, 40, '#A0A0A0');
    ui.nine('text_field_hl', this.field.x, this.field.y, this.field.w, this.field.h, 1);
  }
"""
NEW_DRAW = """  drawExtra(ui) {
    Font.draw(ui.ctx, '世界名称', this.field.x, 40, '#A0A0A0');
    ui.nine('text_field_hl', this.field.x, this.field.y, this.field.w, this.field.h, 1);
    if (this.busy) {
      const x = this.field.x,
        y = this.field.y + 40,
        w = this.field.w;
      Font.draw(ui.ctx, this.progressText || '导出中…', x, y - 11, '#93A08D');
      ui.ctx.fillStyle = '#1a201b';
      ui.ctx.fillRect(x, y, w, 5);
      ui.ctx.fillStyle = '#5b8c3a';
      ui.ctx.fillRect(x, y, Math.round(w * Math.max(0, Math.min(1, this.progress || 0))), 5);
    }
  }
"""


def main():
    check = '--check' in sys.argv
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    # newline='' : 原文件是 CRLF，按文本模式读会把每个 \r 吃掉（50 MB 的文件里有一百多万个）
    html = io.open(TARGET, encoding='utf-8', newline='').read()
    module = io.open(MODULE, encoding='utf-8', newline='').read()
    crlf = '\r\n' in html
    fix = (lambda s: s.replace('\n', '\r\n')) if crlf else (lambda s: s)

    if MARK in html:
        print('已打过补丁，跳过：%s' % TARGET)
        return 0

    OLD_BTN_N, NEW_BTN_N = fix(OLD_BTN), fix(NEW_BTN)
    OLD_SAVE_N, NEW_SAVE_N = fix(OLD_SAVE), fix(NEW_SAVE)
    OLD_DRAW_N, NEW_DRAW_N = fix(OLD_DRAW), fix(NEW_DRAW)

    for name, s in (('按钮', OLD_BTN_N), ('save()', OLD_SAVE_N), ('drawExtra', OLD_DRAW_N)):
        n = html.count(s)
        if n != 1:
            print('锚点「%s」命中 %d 次（应为 1），中止' % (name, n))
            return 2

    # 模块插在 screens.js 之前（RoomExport / NBT / DB 那时都定义好了，调用时才取）
    m = html.index('/* ==== js/screens.js ==== */')
    at = html.rindex('<script', 0, m)
    block = fix('<script>\n' + module.rstrip() + '\n</script>\n')
    html = html[:at] + block + html[at:]

    html = html.replace(OLD_BTN_N, NEW_BTN_N, 1)
    html = html.replace(OLD_SAVE_N, NEW_SAVE_N, 1)
    html = html.replace(OLD_DRAW_N, NEW_DRAW_N, 1)

    if check:
        print('检查通过：+%d 字节（未写入）' % (len(html.encode('utf-8')) - os.path.getsize(TARGET)))
        return 0

    backup_dir = os.path.join(os.path.dirname(ROOT), '_tmp')
    os.makedirs(backup_dir, exist_ok=True)
    bak = os.path.join(backup_dir, 'OpusMC.v6.%s.html.bak' % time.strftime('%Y%m%d-%H%M%S'))
    shutil.copy2(TARGET, bak)
    io.open(TARGET, 'w', encoding='utf-8', newline='').write(html)
    print('已写入 %s' % TARGET)
    print('备份 %s' % bak)
    print('大小 %d -> %d 字节' % (os.path.getsize(bak), os.path.getsize(TARGET)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
