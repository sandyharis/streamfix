import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://192.168.56.102:8082';

export const options = {
    discardResponseBodies: true,
    scenarios: {
        download_once: {
            executor: 'shared-iterations',
            vus: 1000,
            iterations: 1000,
            maxDuration: '15m',
        },
    },
};

export default function () {
    const response = http.get(`${BASE_URL}/test-5mb.bin`, {
        responseType: 'none',
    });

    check(response, {
        'file download returned HTTP 200': (result) => result.status === 200,
    });
}
