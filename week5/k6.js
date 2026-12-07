// Week 5 — Caching Redis · A/B Test
// Tahap 1: bypass cache  → query langsung ke database → CPU DB tinggi
// Tahap 2: via cache     → Redis HIT → CPU DB hampir 0%
//
// Endpoint /api/stream/data?id=N menggunakan Redis (TTL 60s)
// Jalankan Tahap 1: k6 run -e STAGE=nocache week5/k6.js
// Jalankan Tahap 2: k6 run -e STAGE=cache   week5/k6.js

import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://192.168.56.102:8080';
const STAGE    = __ENV.STAGE    || 'cache';

export const options = {
    stages: [
        { duration: '10s', target: 200  },
        { duration: '20s', target: 1000 },
        { duration: '30s', target: 1000 },
        { duration: '10s', target: 0    },
    ],
    thresholds: {
        http_req_failed:   ['rate<0.05'],
        http_req_duration: ['p(95)<5000'],
    },
};

// IDs 1–6 cover all three SHA-256-based shards.
const VIDEO_IDS = [1, 2, 3, 4, 5, 6];

export default function () {
    const id = VIDEO_IDS[__ITER % VIDEO_IDS.length];
    const url = `${BASE_URL}/api/stream/data?id=${id}`;

    const res = http.get(url, { timeout: '15s' });

    check(res, {
        'stream/data HTTP 200': r => r.status === 200,
        'ada field source':     r => {
            try {
                const body = JSON.parse(r.body);
                return body.source === 'cache' || body.source === 'database';
            } catch {
                return false;
            }
        },
        [`source=${STAGE === 'cache' ? 'cache' : 'database'}`]: r => {
            try {
                const body = JSON.parse(r.body);
                return STAGE === 'cache'
                    ? body.source === 'cache'
                    : body.source === 'database';
            } catch {
                return false;
            }
        },
    });

    sleep(0.1);
}
