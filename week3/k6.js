// Week 3 — Resource Limit · Docker resource isolation
// Membuktikan CPU container mentok sesuai limit yang disetel (0.5 CPU / 256 MiB)
// Jalankan: k6 run week3/k6.js
// Pantau  : docker stats --no-stream (di terminal lain)

import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://192.168.56.102:8080';

export const options = {
    // Brutal ramp ke 1000 VU untuk memaksa CPU mentok di limit
    stages: [
        { duration: '15s', target: 500  },
        { duration: '15s', target: 1000 },
        { duration: '2m',  target: 1000 }, // pertahankan — cek docker stats
        { duration: '15s', target: 0    },
    ],
    thresholds: {
        http_req_failed: ['rate<0.10'],
    },
};

export default function () {
    const res = http.get(`${BASE_URL}/api/catalog?limit=50`, {
        timeout: '15s',
    });

    check(res, {
        'catalog HTTP 200': r => r.status === 200,
    });

    sleep(0.5);
}
