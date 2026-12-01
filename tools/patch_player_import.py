#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""导入原版存档时把玩家数据也读回来（位置 / 背包 / 血量 / 经验 / 效果）。

原版 26.x 的玩家数据在 players/data/<uuid>.dat，老的单机存档在根目录 player.dat；
anvil.js 建世界时一直是 player: null，所以导入完人就掉在出生点、背包空。

用法：python tools/patch_player_import.py [--check]
幂等：文件里已经有 __importPlayer 时直接退出。
"""
import io
import os
import shutil
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = os.path.join(ROOT, 'game', 'OpusMC.v6.html')
MARK = '__importPlayer'

ANCHOR = "  async function run(game, files, progress) {\n"

HELPER = """  // ---- 玩家数据（26.x: players/data/<uuid>.dat；老存档: player.dat）----
  // 原版坐标里 y 是世界坐标，本游戏是 0..HEIGHT（差一个 MIN_Y）
  async function __importPlayer(entries, D) {
    let path = null;
    const uuid = D && D.singleplayer_uuid;
    if (uuid && uuid.length === 4) {
      const h = [...uuid].map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
      const guess = 'players/data/' + h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20) + '.dat';
      if (entries.has(guess)) path = guess;
    }
    if (!path) {
      for (const p of entries.keys()) {
        if (/^players\\/data\\/[0-9a-fA-F-]{36}\\.dat$/.test(p)) {
          path = p;
          break;
        }
      }
    }
    if (!path && entries.has('player.dat')) path = 'player.dat';
    if (!path) return null;
    let P = null;
    try {
      P = await readNbt(entries, path);
    } catch (e) {
      return null;
    }
    P = P && (P.Data && P.Data.Pos ? P.Data : P);
    if (!P || !P.Pos) return null;
    const inv = new Array(41).fill(null);
    for (const it of P.Inventory || []) {
      let s = null;
      try {
        s = stackOf(it);
      } catch (e) {}
      if (s && it.Slot >= 0 && it.Slot < 41) inv[it.Slot] = s;
    }
    const eq = P.equipment || {};
    ['head', 'chest', 'legs', 'feet', 'offhand'].forEach((k, i) => {
      if (!eq[k]) return;
      let s = null;
      try {
        s = stackOf(eq[k]);
      } catch (e) {}
      if (s) inv[36 + i] = s;
    });
    const rot = P.Rotation || [0, 0];
    return {
      pos: [P.Pos[0], P.Pos[1] - MIN_Y, P.Pos[2]],
      yaw: Math.PI - (rot[0] || 0) * Math.PI / 180,
      pitch: -(rot[1] || 0) * Math.PI / 180,
      health: typeof P.Health === 'number' ? P.Health : 20,
      food: typeof P.foodLevel === 'number' ? P.foodLevel : 20,
      sat: typeof P.foodSaturationLevel === 'number' ? P.foodSaturationLevel : 5,
      xp: P.XpTotal | 0,
      inv,
      sel: P.SelectedItemSlot | 0,
      flying: false,
      effects: (P.active_effects || []).map(e => [String(e.id).replace(/^minecraft:/, ''), e.amplifier | 0, e.duration | 0, e.ambient ? 1 : 0]),
      absorption: typeof P.AbsorptionAmount === 'number' ? P.AbsorptionAmount : 0
    };
  }
"""

OLD_PLAYER = " || 1000,\n      player: null,\n"
NEW_PLAYER = " || 1000,\n      player: await __importPlayer(entries, D),\n"


def main():
    check = '--check' in sys.argv
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    html = io.open(TARGET, encoding='utf-8', newline='').read()
    crlf = '\r\n' in html
    fix = (lambda s: s.replace('\n', '\r\n')) if crlf else (lambda s: s)

    if MARK in html:
        print('已经打过玩家导入补丁，跳过')
        return 0

    anchor = fix(ANCHOR)
    old = fix(OLD_PLAYER)
    if html.count(anchor) != 1:
        print('锚点 run() 命中 %d 次' % html.count(anchor))
        return 2
    if html.count(old) != 1:
        print('锚点 player: null 命中 %d 次' % html.count(old))
        return 2

    html = html.replace(anchor, fix(HELPER) + anchor, 1)
    html = html.replace(old, fix(NEW_PLAYER), 1)

    if check:
        print('检查通过：+%d 字节（未写入）' % (len(html.encode('utf-8')) - os.path.getsize(TARGET)))
        return 0

    bak = os.path.join(os.path.dirname(ROOT), '_tmp', 'OpusMC.v6.%s.player.bak' % time.strftime('%Y%m%d-%H%M%S'))
    shutil.copy2(TARGET, bak)
    io.open(TARGET, 'w', encoding='utf-8', newline='').write(html)
    print('已写入 %s（备份 %s）' % (TARGET, bak))
    return 0


if __name__ == '__main__':
    sys.exit(main())
