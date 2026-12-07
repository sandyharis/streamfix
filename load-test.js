import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  vus: 1000,
  duration: '60s',
};

export default function () {
  const res = http.get('http://192.168.56.102:8080');
  check(res, {
    'status is 200': (r) => r.status === 200,
  });
  sleep(1);
}
