# OpusMC PHP P2P 信令服务器

**只需上传一个文件：[`signal.php`](signal.php)** → `https://si.mdy114514mdy.us.ci/signal.php`

它只做用户名房间匹配和 WebRTC 的 SDP/ICE 信令转发（HTTP 短轮询），**不运行游戏、不存世界存档、不中继方块/音效流量**。PHP 8.2 原生 json + 文件锁，无需数据库、Composer、WebSocket 端口或额外扩展。首次请求自动生成隐藏状态文件 `.p2p-state-*.php`（带 exit 前缀，不可直接从网页读取）；同目录不可写时落到系统临时目录。文件很小，在线几人的状态通常几 KB。

## 配置

默认已经写进 `signal.php` 顶部 `$CFG`，无需再传 `config.php`。默认 STUN：Cloudflare / Google / miwifi，`relayOnly=false`，玩家 45 秒无心跳视为离线，房主+3 访客，客户端轮询 350ms。

可选：如想以后加 TURN，在相同目录放 `config.php` 返回 `['ice_servers'=>[...], 'relay_only'=>false]` 覆盖默认值即可；没有该文件完全不影响。

## 游戏端

游戏仍在 GitHub Pages / 原静态站运行，只在 PHP 主机上跑本信令文件。客户端默认请求 `https://si.mdy114514mdy.us.ci/signal.php`。本地/其他地址调试时可用查询参数覆盖：

`…/OpusMC.v6.html?p2p=https%3A%2F%2Fhost%2Fsignal.php`

或 `localStorage.setItem('opusmc-p2p-server','https://…/signal.php')`。

流程：打开后输入用户名 → 房主进入一个世界 → 暂停菜单「开房间」→ 其他人在标题页「多人游戏 · P2P 大厅」看到在线房间直接加入，也可输入邀请码。PHP 只转发几轮信令，之后 MC 联机数据走浏览器到浏览器的 WebRTC DataChannel。

## 网络

默认没有 TURN 中继：同一局域网/多数家用 NAT 可以直连；双方都在对称 NAT 或严格公司防火墙后可能连不上，需要给 `$CFG['ice_servers']` 加 TURN 或换可直连的网络。PHP 主机只保存匹配状态，不转发游戏数据。
