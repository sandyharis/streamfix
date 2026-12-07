// Week 4 — Partial Failure Simulation
// Skenario: backend dimatikan saat load test berjalan
// Frontend/Nginx tetap hidup → katalog tetap tampil
// /api/playback mengembalikan warning (graceful degradation)
//
// Jalankan: k6 run week4/k6.js
// Lalu di terminal lain matikan backend:
//   docker service scale streamfix_stack_backend=0

import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://192.168.56.102:8080';

export const options = {
    stages: [
        { duration: '30s', target: 300 },
        { duration: '3m',  target: 500 }, // matikan backend di sini
        { duration: '30s', target: 0   },
    ],
    thresholds: {
        // Halaman utama harus tetap 200 meski backend mati
        'http_req_failed{path:homepage}': ['rate<0.01'],
    },
};

export default function () {
    // 1. Homepage — harus tetap 200 (Nginx serve static)
    const home = http.get(`${BASE_URL}/`, {
        tags:    { path: 'homepage' },
        timeout: '10s',
    });
    check(home, {
        'homepage HTTP 200 (frontend hidup)': r => r.status === 200,
    });

    // 2. API health — boleh gagal saat backend mati
    const health = http.get(`${BASE_URL}/api/health`, {
        tags:    { path: 'api_health' },
        timeout: '5s',
    });
    check(health, {
        'api/health 200 atau 502/503 (graceful)': r =>
            r.status === 200 || r.status === 502 || r.status === 503,
    });

    // 3. Playback status — harus dapat warning JSON, bukan crash
    const stream = http.get(`${BASE_URL}/api/stream/status`, {
        tags:    { path: 'stream_status' },
        timeout: '5s',
    });
    check(stream, {
        'stream/status ada respons (200/503)': r =>
            r.status === 200 || r.status === 503,
    });

    sleep(1);
}
