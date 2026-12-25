<?php
// OpusMC PHP 8.2 signaling rendezvous (HTTP short-poll, file storage, no extensions beyond json).
// 单文件即可上传：只需把 signal.php 放到 si.mdy114514mdy.us.ci/signal.php，状态文件会自动创建。
declare(strict_types=1);
$CFG = [
    'ice_servers' => [['urls' => ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun.miwifi.com:3478']]],
    'relay_only' => false, 'user_ttl' => 90, 'max_guests' => 3, 'poll_ms' => 350,
];
if (is_file(__DIR__ . '/config.php')) $CFG = array_replace($CFG, require __DIR__ . '/config.php');
$CFG['user_ttl'] = max(90.0, (float)($CFG['user_ttl'] ?? 90)); // 抖动/CGNAT 轮询可能连超时好几次，离线判定别太短
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') { http_response_code(204); exit; }
function out(array $x, int $code = 200): never { http_response_code($code); echo json_encode($x, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES); exit; }
function fail(string $msg, int $code = 400): never { out(['ok' => false, 'error' => $msg], $code); }
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') fail('POST only', 405);
$raw = file_get_contents('php://input');
if ($raw === false || strlen($raw) > 262144) fail('request too large', 413);
$req = json_decode($raw, true);
if (!is_array($req)) fail('bad JSON');
// 状态存成带 exit 前缀的隐藏 PHP 文件，即使被直接访问也不会泄露；同目录不可写时退到系统临时目录。
$pfx = "<?php exit; ?>\n";
$stateFile = __DIR__ . '/.p2p-state-' . substr(hash('sha256', __DIR__), 0, 12) . '.php';
$fp = @fopen($stateFile, 'c+');
if (!$fp) { $stateFile = rtrim(sys_get_temp_dir(), '/\\') . DIRECTORY_SEPARATOR . 'opusmc-p2p-' . substr(hash('sha256', __DIR__), 0, 12) . '.php'; $fp = @fopen($stateFile, 'c+'); }
if (!$fp || !flock($fp, LOCK_EX)) fail('state lock failed', 500);
$rawState = stream_get_contents($fp);
if (str_starts_with((string)$rawState, $pfx)) $rawState = substr($rawState, strlen($pfx));
$st = json_decode((string)$rawState, true) ?: [];
$st += ['users' => [], 'rooms' => [], 'mail' => [], 'mseq' => []];
$now = microtime(true);
$ttl = (float)$CFG['user_ttl'];
$maxGuests = (int)$CFG['max_guests'];
$ice = ['iceServers' => $CFG['ice_servers'], 'relayOnly' => (bool)$CFG['relay_only']];
$rand = fn(int $n) => bin2hex(random_bytes($n));

function pushMail(array &$st, string $uid, array $msg): void {
    if (!isset($st['mail'][$uid])) $st['mail'][$uid] = [];
    $seq = (int)($st['mseq'][$uid] ?? 0) + 1;
    $st['mseq'][$uid] = $seq;
    $msg['seq'] = $seq;
    $st['mail'][$uid][] = $msg;
    if (count($st['mail'][$uid]) > 512) $st['mail'][$uid] = array_values(array_slice($st['mail'][$uid], -512));
}
function persist($fp, string $pfx, array $st): void {
    ftruncate($fp, 0); rewind($fp); fwrite($fp, $pfx . json_encode($st, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)); fflush($fp); flock($fp, LOCK_UN); fclose($fp);
}
function leaveUser(array &$st, string $uid, bool $notify = true): void {
    if (!isset($st['users'][$uid])) return;
    $u = $st['users'][$uid];
    $room = $u['room'] ?? null;
    if ($room !== null && isset($st['rooms'][$room])) {
        $r = &$st['rooms'][$room];
        if ($r['host'] === $uid) {
            foreach (array_keys($r['peers']) as $pid) {
                $gid = $r['peers'][$pid]['uid'];
                if (isset($st['users'][$gid])) { $st['users'][$gid]['room'] = null; $st['users'][$gid]['peer'] = null; }
                if ($notify) pushMail($st, $gid, ['t' => 'closed']);
            }
            unset($st['rooms'][$room]);
        } elseif (isset($u['peer'], $r['peers'][$u['peer']])) {
            $pid = $u['peer']; unset($r['peers'][$pid]);
            if ($notify && isset($st['users'][$r['host']])) pushMail($st, $r['host'], ['t' => 'gone', 'id' => $pid]);
        }
        unset($r);
    }
    unset($st['mail'][$uid], $st['mseq'][$uid], $st['users'][$uid]);
}
// expire silent users / rooms before every action
foreach ($st['users'] as $uid => $u) if ($now - (float)$u['last'] > $ttl) leaveUser($st, $uid);

$a = $req['a'] ?? '';
if ($a === 'hello') {
    $name = trim((string)($req['name'] ?? ''));
    $cid = (string)($req['cid'] ?? '');
    if (!preg_match('/^[\p{L}\p{N}_-]{1,16}$/u', $name)) fail('用户名需为 1–16 位中文、字母、数字、下划线或连字符');
    if (!preg_match('/^[a-f0-9]{16,64}$/', $cid)) fail('bad client id');
    foreach ($st['users'] as $uid => $u) if ($u['cid'] === $cid) leaveUser($st, $uid, true);
    foreach ($st['users'] as $uid => $u) if (mb_strtolower($u['name']) === mb_strtolower($name)) fail('用户名已被占用，请换一个');
    $uid = 'u' . $rand(8); $token = $rand(16);
    $st['users'][$uid] = ['id' => $uid, 'name' => $name, 'cid' => $cid, 'token' => $token, 'last' => $now, 'room' => null, 'peer' => null, 'created' => $now];
    persist($fp, $pfx, $st);
    out(['ok' => true, 'sid' => $uid, 'auth' => $token, 'name' => $name, 'ice' => $ice, 'poll_ms' => (int)$CFG['poll_ms']]);
}
if ($a === 'lobby') {
    $rooms = [];
    foreach ($st['rooms'] as $code => $r) $rooms[] = ['code' => $code, 'host' => $r['hostName'], 'guests' => count($r['peers']), 'max' => $maxGuests, 'created' => (int)($r['created'] * 1000)];
    usort($rooms, fn($x, $y) => $y['created'] <=> $x['created']);
    persist($fp, $pfx, $st);
    out(['ok' => true, 'rooms' => $rooms, 'online' => count($st['users'])]);
}
if (!in_array($a, ['poll', 'send'], true)) fail('unknown action');
$sid = (string)($req['sid'] ?? ''); $auth = (string)($req['auth'] ?? '');
if (!isset($st['users'][$sid]) || !hash_equals($st['users'][$sid]['token'], $auth)) fail('会话已失效，请重新连接', 401);
$st['users'][$sid]['last'] = $now;
if ($a === 'poll') {
    if (array_key_exists('ack', $req)) {
        // 新协议：消息在客户端确认前一直保留。poll 响应在丢包/超时后重试仍能拿到同一批消息（按 seq 去重）。
        $ack = max(0, (int)$req['ack']);
        if ($ack > 0 && !empty($st['mail'][$sid])) {
            $st['mail'][$sid] = array_values(array_filter($st['mail'][$sid], fn($m) => (int)($m['seq'] ?? 0) > $ack));
        }
        $msgs = $st['mail'][$sid] ?? [];
        $reply = ['ok' => true, 'msgs' => $msgs, 'ack' => $ack, 'last_seq' => (int)($st['mseq'][$sid] ?? 0)];
    } else {
        // 旧缓存页面没有 ack 字段：保持旧的取后即清空行为，避免旧客户端反复收到重复消息。
        $msgs = $st['mail'][$sid] ?? []; $st['mail'][$sid] = [];
        $reply = ['ok' => true, 'msgs' => $msgs];
    }
} else {
    $msgs = is_array($req['msgs'] ?? null) ? array_slice($req['msgs'], 0, 64) : [];
    if (strlen(json_encode($msgs)) > 200000) fail('message batch too large', 413);
    $bye = false;
    foreach ($msgs as $m) {
        if ($bye) break;
        if (!is_array($m)) continue;
        $t = $m['t'] ?? '';
        if ($t === 'host') {
            $code = strtoupper((string)($m['code'] ?? ''));
            if (!preg_match('/^[A-Z0-9]{4,12}$/', $code)) { pushMail($st, $sid, ['t' => 'error', 'reason' => '邀请码需为 4–12 位字母或数字']); continue; }
            if (isset($st['rooms'][$code])) { pushMail($st, $sid, ['t' => 'error', 'reason' => '邀请码已被占用，请换一个']); continue; }
            if ($st['users'][$sid]['room'] !== null) leaveUserRoom($st, $sid);
            $st['rooms'][$code] = ['code' => $code, 'host' => $sid, 'hostName' => $st['users'][$sid]['name'], 'created' => $now, 'peers' => []];
            $st['users'][$sid]['room'] = $code;
            pushMail($st, $sid, ['t' => 'hosted', 'code' => $code, 'ice' => $ice, 'max' => $maxGuests]);
        } elseif ($t === 'join') {
            $code = strtoupper((string)($m['code'] ?? ''));
            if (!isset($st['rooms'][$code])) { pushMail($st, $sid, ['t' => 'error', 'reason' => '房间不存在或房主已离线']); continue; }
            $r = &$st['rooms'][$code];
            if ($r['host'] === $sid) { pushMail($st, $sid, ['t' => 'error', 'reason' => '不能加入自己开的房间']); unset($r); continue; }
            if (count($r['peers']) >= $maxGuests) { pushMail($st, $sid, ['t' => 'error', 'reason' => '房间已满']); unset($r); continue; }
            if ($st['users'][$sid]['room'] !== null) { unset($r); leaveUserRoom($st, $sid); $r = &$st['rooms'][$code]; }
            $pid = 'p' . $rand(6);
            $name = $st['users'][$sid]['name'];
            $r['peers'][$pid] = ['uid' => $sid, 'name' => $name, 'joined' => $now];
            $st['users'][$sid]['room'] = $code; $st['users'][$sid]['peer'] = $pid;
            pushMail($st, $r['host'], ['t' => 'peer', 'id' => $pid, 'name' => $name]);
            pushMail($st, $sid, ['t' => 'joined', 'host' => $r['hostName'], 'ice' => $ice]);
            unset($r);
        } elseif ($t === 'signal') {
            $u = $st['users'][$sid]; $room = $u['room'];
            if ($room === null || !isset($st['rooms'][$room])) continue;
            $r = $st['rooms'][$room]; $data = $m['data'] ?? null;
            if (!is_array($data)) continue;
            if ($r['host'] === $sid) {
                $to = (string)($m['to'] ?? '');
                if (isset($r['peers'][$to])) pushMail($st, $r['peers'][$to]['uid'], ['t' => 'signal', 'from' => $to, 'data' => $data]);
            } elseif (isset($u['peer'], $r['peers'][$u['peer']])) {
                pushMail($st, $r['host'], ['t' => 'signal', 'from' => $u['peer'], 'data' => $data]);
            }
        } elseif ($t === 'leave') {
            $u = $st['users'][$sid]; $room = $u['room']; $to = (string)($m['id'] ?? '');
            if ($room !== null && isset($st['rooms'][$room]) && $st['rooms'][$room]['host'] === $sid && isset($st['rooms'][$room]['peers'][$to])) {
                $gid = $st['rooms'][$room]['peers'][$to]['uid'];
                unset($st['rooms'][$room]['peers'][$to]);
                if (isset($st['users'][$gid])) { $st['users'][$gid]['room'] = null; $st['users'][$gid]['peer'] = null; pushMail($st, $gid, ['t' => 'closed']); }
            }
        } elseif ($t === 'bye') {
            leaveUser($st, $sid);
            $bye = true; // sid removed; stop processing this batch
        }
    }
    $reply = ['ok' => true];
}
persist($fp, $pfx, $st);
out($reply);

// remove only this connection's room membership (used when switching host/join)
function leaveUserRoom(array &$st, string $uid): void {
    if (!isset($st['users'][$uid])) return;
    $u = $st['users'][$uid]; $room = $u['room'] ?? null; $peer = $u['peer'] ?? null;
    if ($room !== null && isset($st['rooms'][$room])) {
        if ($st['rooms'][$room]['host'] === $uid) leaveUser($st, $uid, false);
        elseif ($peer !== null && isset($st['rooms'][$room]['peers'][$peer])) { unset($st['rooms'][$room]['peers'][$peer]); pushMail($st, $st['rooms'][$room]['host'], ['t' => 'gone', 'id' => $peer]); $st['users'][$uid]['room'] = null; $st['users'][$uid]['peer'] = null; }
    }
}
