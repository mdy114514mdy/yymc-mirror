<?php
// OpusMC PHP-only P2P matchmaking. No game assets live here; only tiny JSON state/signaling.
return [
    // STUN only: the signaling host never relays gameplay traffic. Add a TURN entry here if direct P2P fails on a strict NAT.
    'ice_servers' => [
        ['urls' => ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun.miwifi.com:3478']],
    ],
    'relay_only' => false,
    'user_ttl' => 90,       // seconds without a poll before a player/room is treated as offline
    'max_guests' => 3,      // host + 3 guests = existing P2P_MAX 4
    'poll_ms' => 350,       // client polling interval
];
