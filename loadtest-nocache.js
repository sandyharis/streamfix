import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '10s', target: 200 },  // Ramp-up ke 200 VU
    { duration: '20s', target: 1000 }, // Lonjakan maksimal 1000 VU
    { duration: '10s', target: 0 },    // Ramp-down
  ],
};

export default function () {
  // Arahkan ke endpoint backend (Pastikan backend diset bypass cache jika ada parameternya)
  const res = http.get('http://localhost:3001/api/stream/data?id=1');
  
  check(res, {
    'status is 200': (r) => r.status === 200,
  });
  
  sleep(0.1);
}
