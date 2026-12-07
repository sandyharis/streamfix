import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:8082';
const VUS = __ENV.VUS ? Number(__ENV.VUS) : 1000;
const ITERATIONS = __ENV.ITERATIONS ? Number(__ENV.ITERATIONS) : 1000;

export const options = {
    discardResponseBodies: true,
    scenarios: {
        download_once: {
            executor: 'shared-iterations',
            vus: VUS,
            iterations: ITERATIONS,
            maxDuration: '30m',
        },
    },
};

export default function () {
    const response = http.get(`${BASE_URL}/aku-ada-untukmu.mp4`);

    check(response, {
        'file download returned HTTP 200': (result) => result.status === 200,
    });
}
