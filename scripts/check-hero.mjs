// Guards the opening film against the first-visit lag: run `node scripts/check-hero.mjs` from the repo root.
//
// 1. Static checks on the files in the repo: the two hero films named in index.html exist, are fragmented MP4
//    (so they can stream), put a first frame within the first megabyte, and match the byte counts the page expects.
// 2. A browser check: loads the page on a throttled 20 Mbps connection and requires the first frame on screen
//    within FIRST_FRAME_BUDGET ms, the scrub responding to a scroll, the whole film arriving, and no failure mode.
//    Also flicks to 80% the moment the sprite sheet is in and requires the scrub to answer at once.
//    Runs once at desktop size and once as a phone (which must get the smaller phone film).
//    Set HERO_URL=https://ryuproductions.co/ to run the browser check against the live site instead of the repo.
//
// Exit code 1 and a plain message on any failure, so CI goes red and GitHub sends a notification.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';

const FIRST_FRAME_BUDGET = 2500;   // ms, on a throttled 20 Mbps line
const INSTANT_BUDGET = 400;        // ms after a flick for the scrub to be showing the right part of the film
const SCRUB_BUDGET = 1500;         // ms after a scroll for the film to have moved
const FULL_LOAD_BUDGET = 60000;    // ms for the whole film on that line
const THROTTLE_MBPS = 20;

const root = process.cwd();
const failures = [];
const fail = m => { failures.push(m); console.error('FAIL ' + m); };
const ok = m => console.log('ok   ' + m);

// ---------- 1. static ----------
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const films = [...html.matchAll(/(\w+):\s*\{ url: '([^']+)',\s*bytes: (\d+)/g)].map(m => [m[2], +m[3], m[1]]);
if (films.length < 3) fail('index.html no longer declares the FILMS table the way this check expects');
if (!/MSClass\.isTypeSupported\(VIDEO_MIME\)/.test(html)) fail('index.html no longer streams the hero through MediaSource');
if (!/FIRST_FRAME_LIMIT/.test(html)) fail('index.html lost the first-frame safeguard');
if (!/window\.__heroEarly/.test(html)) fail('index.html lost the early kick-off script in <head>');
{
  const fp = path.join(root, 'assets/hero-frames-phone.bin');
  const want = html.match(/FRAMES_BYTES = (\d+)/);
  if (!fs.existsSync(fp)) fail('phone frame pack missing: assets/hero-frames-phone.bin');
  else {
    const b = fs.readFileSync(fp);
    const size = b.length, hl = b.readUInt32LE(4);
    let hdr = null; try { hdr = JSON.parse(b.subarray(8, 8 + hl).toString('utf8')); } catch (e) {}
    if (b.subarray(0, 4).toString('latin1') !== 'RYUF' || !hdr) fail('phone frame pack is not in the RYUF format; re-run scripts/pack-frames.py');
    else if (!want || +want[1] !== size) fail(`phone frame pack is ${size} bytes but index.html expects ${want && want[1]}: update FRAMES_BYTES`);
    else if (hdr.n < 400 || hdr.fps < 8) fail(`phone frame pack is too coarse: ${hdr.n} frames at ${hdr.fps} fps`);
    else ok(`phone frame pack: ${hdr.n} frames at ${hdr.fps} fps, ${hdr.w}x${hdr.h}, ${size} bytes`);
  }
}
for (const sp of ['assets/hero-sprite-phone.jpg', 'assets/hero-sprite-desk.jpg']) {
  if (!fs.existsSync(path.join(root, sp))) fail(`sprite sheet missing: ${sp}`);
  else if (fs.statSync(path.join(root, sp)).size > 900_000) fail(`sprite sheet ${sp} is over 900 KB; it must arrive before the film`);
  else ok(`sprite sheet ${sp}: ${fs.statSync(path.join(root, sp)).size} bytes`);
}

function boxes(buf) {
  const out = []; let i = 0;
  while (i + 8 <= buf.length) {
    let n = buf.readUInt32BE(i); const t = buf.toString('latin1', i + 4, i + 8);
    if (n === 1) n = Number(buf.readBigUInt64BE(i + 8));
    if (n < 8) break;
    out.push({ t, n }); i += n;
  }
  return out;
}
if (films.length) {
  films.forEach(([rel, expect, label]) => {
    const f = path.join(root, rel);
    if (!fs.existsSync(f)) return fail(`${label} film missing: ${rel}`);
    const size = fs.statSync(f).size;
    if (size !== expect) fail(`${label} film is ${size} bytes but index.html expects ${expect}: update VIDEO_BYTES`);
    const b = boxes(fs.readFileSync(f));
    const types = b.map(x => x.t);
    if (!(types[0] === 'ftyp' && types[1] === 'moov' && types[2] === 'moof')) return fail(`${label} film is not fragmented MP4 (boxes: ${types.slice(0, 4).join(',')}); re-run ffmpeg with -movflags frag_keyframe+empty_moov+default_base_moof`);
    const firstFrag = b.slice(0, 4).reduce((a, x) => a + x.n, 0);
    if (firstFrag > 1_000_000) fail(`${label} film: first fragment ends at ${firstFrag} bytes; the first frame would take too long to show`);
    const moofs = types.filter(t => t === 'moof').length;
    if (moofs < 20) fail(`${label} film has only ${moofs} fragments; scrubbing would be coarse`);
    ok(`${label} film ${rel}: fragmented, first frame within ${firstFrag} bytes, ${moofs} fragments, ${size} bytes`);
  });
}

// ---------- 2. browser ----------
async function serveRepo() {
  const types = { '.html': 'text/html', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.otf': 'font/otf', '.js': 'text/javascript', '.css': 'text/css' };
  const srv = http.createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/$/, '/index.html'));
    if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream', 'Content-Length': fs.statSync(p).size });
    fs.createReadStream(p).pipe(res);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, url: `http://127.0.0.1:${srv.address().port}/` };
}

async function browserCheck(phone) {
  let local = null;
  const url = process.env.HERO_URL || (local = await serveRepo()).url;
  const browser = await chromium.launch({ channel: process.env.HERO_CHANNEL || 'chrome' }).catch(() => chromium.launch());
  try {
    const label = phone ? 'phone' : 'desktop';
    const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' } : { viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: THROTTLE_MBPS * 1024 * 1024 / 8, uploadThroughput: 1e6 });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error' && !/fonts\.g|ERR_TUNNEL|net::ERR/.test(m.text())) errors.push(m.text()); });

    const t0 = Date.now();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const stageState = () => page.evaluate(() => {
      const c = document.getElementById('stage').classList, v = document.getElementById('hero'), b = v.buffered;
      const h = window.__heroHealth;
      return { ready: c.contains('video-ready'), loaded: c.contains('video-loaded'), failed: c.contains('video-failed'), t: h && h.displayed === 'frame' ? +h.displayedTime : v.currentTime, buf: b.length ? b.end(b.length - 1) : 0, health: h };
    });
    const scrubOn = await page.evaluate(() => !document.querySelector('.stage') || getComputedStyle(document.querySelector('.stage')).display !== 'none');
    if (!scrubOn) { fail(`the scrolling header is not active on ${label}`); return; }

    // The instant layer: flick to 80% as soon as the sprite is in; the film cannot have buffered that far yet.
    await page.waitForFunction(() => document.getElementById('stage').classList.contains('sprite-ready'), null, { timeout: FIRST_FRAME_BUDGET + 4000 }).catch(() => {});
    const spriteAt = Date.now() - t0;
    const range0 = await page.evaluate(() => document.querySelector('.hero').offsetHeight - innerHeight);
    await page.evaluate(y => scrollTo(0, y), Math.round(range0 * 0.8));
    await page.waitForTimeout(INSTANT_BUDGET);
    const flick = await page.evaluate(() => ({ shows: window.__heroHealth.displayed, time: +window.__heroHealth.displayedTime, sprite: document.getElementById('stage').classList.contains('sprite-ready') }));
    if (!flick.sprite) fail(`${label}: sprite sheet not ready after ${spriteAt} ms`);
    else if (!(flick.time >= 40)) fail(`${label}: flick to 80% not answered within ${INSTANT_BUDGET} ms (showing ${flick.shows} at ${flick.time}s)`);
    else ok(`${label}: sprite ready after ${spriteAt} ms; a flick to 80% shows the film at ${flick.time}s within ${INSTANT_BUDGET} ms`);
    await page.evaluate(() => scrollTo(0, 0));

    await page.waitForFunction(() => { const c = document.getElementById('stage').classList; return c.contains('video-ready') || c.contains('video-failed'); }, null, { timeout: FIRST_FRAME_BUDGET + 4000 }).catch(() => {});
    let st = await stageState();
    const first = (st.health && (st.health.videoMs || st.health.framesMs)) || (Date.now() - t0);   // measured by the page from its own start
    if (st.failed) fail(`${label}: film failed: ${st.health && st.health.outcome}`);
    else if (!st.ready) fail(`${label}: first film frame not ready after ${first} ms (budget ${FIRST_FRAME_BUDGET})`);
    else if (first > FIRST_FRAME_BUDGET) fail(`${label}: first film frame took ${first} ms (budget ${FIRST_FRAME_BUDGET}) at ${THROTTLE_MBPS} Mbps`);
    else ok(`${label}: first ${st.health && st.health.mode === 'frames' ? 'frame' : 'film frame'} on screen after ${first} ms at ${THROTTLE_MBPS} Mbps (${st.health && st.health.mode})`);

    const range = await page.evaluate(() => document.querySelector('.hero').offsetHeight - innerHeight);
    await page.evaluate(y => scrollTo(0, y), Math.round(range * 0.3));
    await page.waitForTimeout(SCRUB_BUDGET);
    st = await stageState();
    if (st.t > 0.5) ok(`${label}: scrub responds, film at ${st.t.toFixed(2)} s after a scroll to 30% (showing ${st.health && st.health.displayed})`);
    else fail(`scrub did not respond: film still at ${st.t.toFixed(2)} s ${SCRUB_BUDGET} ms after a scroll (buffered ${st.buf.toFixed(2)} s)`);

    await page.waitForFunction(() => { const c = document.getElementById('stage').classList; return c.contains('video-loaded') || c.contains('video-failed'); }, null, { timeout: FULL_LOAD_BUDGET }).catch(() => {});
    st = await stageState();
    if (st.loaded && !st.failed && st.health && st.health.outcome === 'ok') ok(`${label}: whole film arrived after ${Date.now() - t0} ms (${st.health.mode}, ${st.health.bytes} bytes)`);
    else fail(`film did not fully arrive within ${FULL_LOAD_BUDGET} ms (outcome ${st.health && st.health.outcome}, buffered ${st.buf.toFixed(2)} s)`);
    if (errors.length) fail('page errors: ' + errors.slice(0, 3).join(' | '));
  } finally {
    await browser.close();
    if (local) local.srv.close();
  }
}

if (process.argv.includes('--static')) {
  // files only
} else {
  await browserCheck(false).catch(e => fail('desktop browser check could not run: ' + (e && e.message || e)));
  await browserCheck(true).catch(e => fail('phone browser check could not run: ' + (e && e.message || e)));
}

if (failures.length) { console.error(`\n${failures.length} problem(s) with the opening film.`); process.exit(1); }
console.log('\nHero is healthy.');
