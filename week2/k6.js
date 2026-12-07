// Week 2 — Auto-Scaling under Load
// Fase: 1 replika → naikkan beban → scale manual/auto → lihat respons membaik
// Jalankan: k6 run week2/k6.js
// Pantau  : ./autoscale.sh (di terminal lain di Node1)

import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://192.168.56.102:8080';

export const options = {
    // Ramp dari 1 VU sampai 1000 VU, pertahankan, lalu turun
    stages: [
        { duration: '30s', target: 100  },
        { duration: '30s', target: 300  },
        { duration: '30s', target: 600  },
        { duration: '1m',  target: 1000 },  // puncak — autoscaler harus kick in
        { duration: '1m',  target: 1000 },  // pertahankan tekanan
        { duration: '30s', target: 0    },
    ],
    thresholds: {
        http_req_failed:   ['rate<0.05'],   // error < 5%
        http_req_duration: ['p(95)<3000'],  // 95% request < 3 detik
    },
};

const PATHS = [
    '/',
    '/api/health',
    '/api/catalog?limit=20',
    '/api/stream/status',
];

export default function () {
    const path = PATHS[(__VU + __ITER) % PATHS.length];
    const res = http.get(`${BASE_URL}${path}`, {
        tags:    { path },
        timeout: '10s',
    });

    check(res, {
        [`${path} HTTP 200`]: r => r.status === 200,
    });

    sleep(1);
}
