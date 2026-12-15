// Checks a deployed relay from outside, with no key: node test/live-check.js https://<address> [build]
// Exit 0 only when every door behaves as it should.
const base = String(process.argv[2] || '').replace(/\/+$/, '');
const build = process.argv[3] || '';
if (!/^https?:\/\//.test(base)) { console.log('usage: node test/live-check.js https://<address> [build]'); process.exit(2); }
let fail = 0;
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' :: ' + got)); if (!ok) fail++; };
const run = async () => {
  let r = await fetch(base + '/health'); let t = await r.text();
  check('health answers ok' + (build ? ' ' + build : ''), r.status === 200 && (build ? t === 'ok ' + build : /^ok /.test(t)), r.status + ' ' + t.slice(0, 60));
  r = await fetch(base + '/'); t = await r.text();
  check('status page shell is served', r.status === 200 && t.includes('Waypoint relay') && t.includes('Relay key'), r.status);
  r = await fetch(base + '/status');
  check('status is locked without a key (401 or 503)', r.status === 401 || r.status === 503, r.status);
  r = await fetch(base + '/status', { headers: { authorization: 'Bearer not-the-key-not-the-key' } });
  check('status refuses a wrong key (401 or 503)', r.status === 401 || r.status === 503, r.status);
  r = await fetch(base + '/phone/changes?since=0');
  check('phone API is locked without a key', r.status === 401 || r.status === 503, r.status);
  r = await fetch(base + '/notion/' + '0'.repeat(40), { method: 'POST', body: '{"verification_token":"x"}' });
  check('a guessed webhook address is refused (404)', r.status === 404, r.status);
};
run().then(() => { console.log('live-check: ' + (fail ? fail + ' failed' : 'all passed')); process.exit(fail ? 1 : 0); }).catch((e) => { console.log('live-check: could not reach ' + base + ' :: ' + (e && e.message)); process.exit(1); });
