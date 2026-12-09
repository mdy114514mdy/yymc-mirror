# YYMC 网页版 · 静态镜像

Minecraft Java 26.2 内容的网页版（OpusMC，作者 B 站 UP「土豆味小哲」）的静态镜像。

打开首页即玩：横屏壳 → 游戏本体（约 60 MB，首次加载慢一点，之后走缓存）。

## 内容

| 路径 | 说明 |
|---|---|
| `index.html` | 横屏壳（竖屏旋转提示、强制横屏、全屏工具条） |
| `game/OpusMC.v2.html` | 游戏本体，62,735,848 B，区块 worker 与音效事件表都内联 |
| `game/OpusMC.v6.html` | 当前线上用的本体（51.9 MB），已打进 `js/saveexport.js`（存档导出） |
| `tools/saveexport.js` | 存档导出的模块源码（导出成原版 26.2 存档 .zip） |
| `tools/patch_game.py` | 把上面那份模块注入单文件版游戏，并给「编辑世界」加上导出按钮（幂等，可重跑） |
| `game/sounds/sfx/**/*.m4a` | 原版音效 4849 个（AAC 96k），按游戏事件名铺平 |
| `favicon.svg` / `favicon.ico` | 图标 |

## 存档导出

网页版的存档存在 IndexedDB（`mc-js-clone`）里，以前没有任何办法拿出来——「编辑世界」里的「打开世界文件夹 / 进行备份」在网页上是禁用的。

现在：**主菜单 → 世界列表 → 编辑世界 → 「导出存档（.zip）」**，几秒后浏览器直接下载一个原版世界包：

```
<世界名>.zip
├── level.dat                                    ← 种子、出生点、时间、游戏模式、三维度生成器
├── player.dat                                   ← 位置、背包、生命、饥饿、经验、药水效果
├── data/minecraft/world_gen_settings.dat        ← 26.x 的种子与三维度生成器（缺了原版直接开不了世界）
├── players/data/<uuid>.dat                      ← 26.x 的玩家数据位置（UUID 与 level.dat 的 singleplayer_uuid 一致）
└── dimensions/minecraft/<overworld|the_nether|the_end>/
    ├── region/r.X.Z.mca                         ← 方块+生物群系+方块实体（箱子/熔炉/告示牌…）
    ├── entities/r.X.Z.mca                       ← 生物、船、矿车、展示框、盔甲架
    └── data/minecraft/world_gen_settings.dat    ← 同一份再放一次（本游戏的导入从这里读）
```

拿到之后两条路都通：

- **回灌本游戏**：主菜单 →「导入原版存档（.zip）」直接选它。**位置、背包、血量、饥饿、经验、药水效果都会恢复**（2026-12-01 补的 `tools/patch_player_import.py`：读 `players/data/<uuid>.dat` 或根目录 `player.dat`，`player: null` 那行改成真的读）；区块逐格一致（见下）
- **进电脑版**：解压进 `.minecraft/saves/`，26.2 客户端/服务端都能直接打开（已用 26.2 官方服务端实测，见下）

### 两种导出，按用途选

| 按钮 | 产物 | 给谁 | 代价 |
|---|---|---|---|
| **导出存档（.zip）** | 原版 26.2 世界（region / level.dat / 玩家） | 电脑版、原版服务端、本游戏的「导入原版存档」 | 未保存的区块不带，导入后由引擎现生成（会有拼接感） |
| **导出·本站（.zip）** | 数据库原样备份（`yymc-world.json` + `chunks/<dim>/<x>_<z>.bin`） | **只给这个网站**：导入后原封写回，缺口由游戏自己的生成器实时补，行为和原存档完全一致 | 原版 MC 读不了 |

两者都用同一个「导入原版存档」入口：文件里有 `yymc-world.json` 就走原样恢复，没有就走原版转换。

实现分三块，都在 `tools/saveexport.js`：

1. **重建 `VSTATES`**：区块 → 原版方块状态的转换（`export.js` 的 `RoomExport`）依赖 `vstates_data.js`，而镜像里没这个文件（见上一节）。这里用游戏自己的正向映射 `vanillaState(BLOCKS[id], meta)` 现场扫一遍所有方块 × 16 个 meta 重建它，约 0.3 s。**顺带把「用存档开房间」那个「方块数据加载失败」也修好了。**
2. **补原版世界文件**：`RoomExport` 只产出房间服务要的 `world.json`。原版 26.x 要 `level.dat`（`Version` / `spawn.pos` / `difficulty_settings` / `singleplayer_uuid` 那套新结构）+ `data/minecraft/world_gen_settings.dat`（世界生成设置在 26.x 已经搬出 level.dat）+ `players/data/<uuid>.dat`。
3. **打包 zip**：区段文件本身已是 zlib，用 store 方式（不压缩）拼 zip，几十毫秒。

### 实测（2026-12-01）

| 项 | 数值 |
|---|---|
| 造的测试世界 | 2×2 区块，石头平台 + 楼梯 + 烧着的熔炉，种子 12345 |
| 导出耗时 | 8.2 s（4 区块；主要是区块生成 worker 冷启动，方块多时会摊薄） |
| 产物 | `r.0.0.mca` 24,576 B（6 段，4096 对齐）+ `level.dat` + `world_gen_settings.dat` ×2 + `players/data/<uuid>.dat` |
| zip | 26,938 B，`zipfile.testzip()` 通过，CRC 全对 |
| 调色板 | `minecraft:air / stone / oak_stairs / furnace` —— 烧着的熔炉正确折叠成 `furnace[lit=true]`，没有伪名漏进去 |
| 回灌 | `VanillaImport.run()` 读回 4 区块、种子 12345、出生点 [8,72,8]；**逐格比对 blockDiff = 0** |
| **原版 26.2 服务端** | 解压后直接 `java -jar server.jar nogui` → `Preparing level "world3"` → `Done (0.526s)`，零报错；region 文件 md5 前后一致（是读出来的，不是重新生成的） |
| Paper 26.2（build 135） | 同一份包同样通过；缺 `world_gen_settings.dat` 的旧包在两边报的都是 `Overworld settings missing` |

### 边界（别当成 bug）

- 只支持 **gen 2（新版地形）且非超平坦**的存档；老地形和超平坦会直接提示，不会导出半个包
- 未保存的区块不在包里——导入端会用同一个种子自己生成，地形是接得上的
- 光照不写（`isLightOn: 0`），进游戏后重新算；`Heightmaps` 也不写，原版会自己补
- 单包上限 100 MB（`RoomExport.MAX_BYTES`），超过会提示「存档太大」


## 与本地完整版的差别

- **没有 v1**（50 MB 那份区块 worker 缺失、会卡），只保留 v2
- **没有 ogg 兜底**：只放 m4a，Safari / Chrome / Edge / Firefox 都能播
- **没有 `/rooms` 反代**：纯静态托管，房间/联机接口（`xz.honghemc.cn:8443`）需要服务端转发并补 `Origin: https://www.bilibili.com`，GitHub Pages 做不到，所以联机功能在线上是 403
- 仍缺 3 个作者自制文件（`emoji.webp`、`jing.webp`、`skins_data.js`），表现为：彩色 emoji 退回系统字体、鲸鲸伙伴无贴图、预设皮肤空
- `vstates_data.js` 也缺，但已由 `js/saveexport.js` 在运行时重建（导出存档、用存档开房间都不再报「方块数据加载失败」）

## 本地跑

纯静态，任何静态服务器都行：

```bash
python -m http.server 8099
# 或 npx serve .
```

**别用 file:// 双击**：游戏里有 `new Worker(blob:)`，origin 为 null 时 worker 全废。

## 版权

游戏内容版权归原作者「土豆味小哲」；Minecraft 素材归 Mojang / Microsoft。这里只是把公开可访问的页面抓下来做技术存档。

## 拿不到 WebGL2 时（2026-12-09 加的降级）

启动时的上下文创建改成**四级参数回退**：`high-performance → default → conservative → 浏览器默认`，某一级被驱动拒绝就试下一级（有些虚拟机和老驱动会因为 `powerPreference` 或 `antialias` 直接返回 null）。

四级全失败才报错，而且不再是一句「启动失败」，而是一块诊断面板：

- 四组参数各自的结果（带浏览器抛的原话）
- WebGL1 是否可用、它的 `GL_RENDERER`（能看出是真显卡还是 SwiftShader）
- 按顺序的处理步骤（装驱动 / 开硬件加速 / `--ignore-gpu-blocklist --use-angle=d3d11` / 换 Supermicro-类内核 / 换系统）
- **复制报告** 按钮，方便把整段贴出来定位

实测：伪造第一组参数失败 → 自动落到 `default` 并进到标题画面；四组全伪造失败 → 面板出现，报告里四行都是「失败」，WebGL1 那行带出真实渲染器字符串。

补丁：`python tools/patch_gl2_fallback.py`（幂等）。
