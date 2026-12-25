# OpusMC PHP P2P 信令服务器

**只需上传一个文件：[`signal.php`](signal.php)** → `https://si.mdy114514mdy.us.ci/signal.php`

当前该域名走 Cloudflare 代理（源站 `186.241.68.14:443` 在大陆直连会被掐断，套 Cloudflare 后可直连）。以后换主机时部署同一个 `signal.php`，然后只改仓库根目录的 [`serverip.txt`](../serverip.txt) 第一行有效地址并推送即可。

它只做用户名房间匹配和 WebRTC 的 SDP/ICE 信令转发（HTTP 短轮询），**不运行游戏、不存世界存档、不中继方块/音效流量**。PHP 8.2 原生 json + 文件锁，无需数据库、Composer、WebSocket 端口或额外扩展。首次请求自动生成隐藏状态文件 `.p2p-state-*.php`（带 exit 前缀，不可直接从网页读取）；同目录不可写时落到系统临时目录。文件很小，在线几人的状态通常几 KB。

## 配置

默认已经写进 `signal.php` 顶部 `$CFG`，无需再传 `config.php`。默认 STUN：Cloudflare / Google / miwifi，`relayOnly=false`，玩家 90 秒无心跳视为离线，房主+3 访客，客户端轮询 350ms。

可选：如想以后加 TURN，在相同目录放 `config.php` 返回 `['ice_servers'=>[...], 'relay_only'=>false]` 覆盖默认值即可；没有该文件完全不影响。

## 游戏端

游戏仍在 GitHub Pages / 原静态站运行，只在 PHP 主机上跑本信令文件。**每次启动/刷新页面**，客户端都会带时间戳重新拉取（`cache: no-store`）指针：

`https://mdy114514mdy.us.ci/yymc-mirror/serverip.txt`

文件是纯文本：忽略空行和 `#` 注释，取第一个有效行作为信令 URL；支持完整 `https://主机/路径/signal.php`，只写 `https://主机` 或 `主机` 会自动补 `https://` 与 `/signal.php`。一次页面会话只拉一次指针（读取超时 15 秒），后续 `hello/lobby/poll/send` 复用解析结果；读取失败时回退到上一次成功地址（`localStorage 'opusmc-p2p-last'`），再回退到内置默认地址，登录页底部会显示当前信令地址与来源/错误。换信令地址时只改 `serverip.txt`，不需要重新打包游戏或 EXE；GitHub Pages 提交后通常约 1 分钟生效。

显式调试覆盖（优先于 `serverip.txt`，仅用于本地测试）：查询参数 `?p2p=…`、`window.OPUSMC_P2P_SERVER`，或 `localStorage.setItem('opusmc-p2p-server','https://…/signal.php')`。例如：

`…/OpusMC.v6.html?p2p=https%3A%2F%2Fhost%2Fsignal.php`

Cloudflare 免费节点在大陆直连时新建连接偶发超时/丢包，所以客户端对 `hello/lobby` 遇到网络错误、超时（单次 6 秒）或 429/5xx 时最多尝试 6 次，`poll` 最多 3 次；`send` 单次最多等 9 秒且不自动重发，避免重复信令。连接建立后会复用同一条 HTTP/2 连接，实测连续轮询多为 0.25–1.05 秒/次。

**可靠投递（2026-12-25）**：`poll` 不再取后即清空。服务端给每条邮件递增 `seq`；新客户端 poll 带 `ack=已处理的最大 seq`，服务端只删除 `seq<=ack` 的消息，响应带 `msgs`/`ack`/`last_seq`。若轮询响应在丢包线路上超时丢失，客户端用同一个 `ack` 重试仍能拿到原消息，并按 `seq` 去重，不会丢 `peer/joined/signal` 导致 30 秒“连接超时：房主的网络可能不通”。旧缓存页面不传 `ack` 时仍按旧的取后清空处理。客户端把房主等待应答和访客等待握手都放宽到 60 秒。

流程：打开后输入用户名 → 房主进入一个世界 → 暂停菜单「开房间」→ 其他人在标题页「多人游戏 · P2P 大厅」看到在线房间直接加入，也可输入邀请码。PHP 只转发几轮信令，之后 MC 联机数据走浏览器到浏览器的 WebRTC DataChannel。

## 网络

默认没有 TURN 中继：同一局域网/多数家用 NAT 可以直连；双方都在对称 NAT 或严格公司防火墙后可能连不上，需要给 `$CFG['ice_servers']` 加 TURN 或换可直连的网络。PHP 主机只保存匹配状态，不转发游戏数据。
