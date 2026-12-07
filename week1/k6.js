// Week 1 — Node Failure / Disaster Recovery
// Jalankan: k6 run week1/k6.js
// Saat VU sudah 500 dan bertahan, matikan Node2 dari konsol VM/lab.
// Swarm harus mendeteksi failure dan reschedule replika ke node yang sehat.

import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://192.168.56.102:8080';

// Hit tiga endpoint: homepage, health check, dan katalog
const PATHS = ['/', '/api/health', '/api/catalog?limit=20'];

export const options = {
    stages: [
        { duration: '30s', target: 100 },   // ramp up
        { duration: '30s', target: 250 },
        { duration: '30s', target: 500 },
        { duration: '2m',  target: 500 },   // ← matikan Node2 di sini
        { duration: '30s', target: 0   },   // ramp down
    ],
    thresholds: {
        // Toleransi lebih longgar karena ada failover ~30 detik
        http_req_failed:   ['rate<0.10'],
        http_req_duration: ['p(95)<5000'],
    },
};

export default function () {
    const path = PATHS[(__VU + __ITER) % PATHS.length];
    const res = http.get(`${BASE_URL}${path}`, {
        tags:    { path },
        timeout: '10s',
    });

    check(res, {
        [`${path} HTTP 200`]: r => r.status === 200,
    });

    sleep(2);
}
