#!/usr/bin/env node
// Renders wagons-to-cars.html to an MP4 (1920x1080) with sound.
//
// Setup (once):   npm i puppeteer      (ffmpeg must be on your PATH)
// Run:            node render.mjs                         -> wagons-to-cars.mp4 at 60 fps
//                 node render.mjs --stills 6              -> 6 PNG stills in ./stills (quick look, no video)
//                 node render.mjs --fps 30 --samples 6    -> faster, lower quality
//
// Options:
//   --html <file>      page to render                    (default wagons-to-cars.html next to this script)
//   --out <file>       output video                      (default wagons-to-cars.mp4)
//   --fps <n>          frames per second                 (default 60)
//   --samples <n>      sub-renders per frame (blur/DOF)  (default 10)
//   --crf <n>          x264 quality, lower = better      (default 16)
//   --format png|jpeg  frame transfer format             (default png, lossless; jpeg is faster)
//   --start <s> --end <s>   render only a time range     (default whole piece)
//   --stills <n>       save n evenly spaced stills and exit
//   --no-audio         skip the soundtrack
//   --lufs <n>         loudness target                   (default -15)
//   --angle <name>     ANGLE backend: metal | d3d11 | gl | vulkan (GPU choice, see notes)
//   --headful          show the browser window
//
// GPU notes: Chrome must get a real GPU or 1080p frames with shadows will take forever. The script prints the
// WebGL renderer it got and warns on SwiftShader (software). If that happens, try --angle metal (macOS),
// --angle d3d11 (Windows) or --angle gl / vulkan (Linux), or run with --headful.

import puppeteer from 'puppeteer';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2), opt = {};
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) { opt.html ??= argv[i]; continue; }
  const k = argv[i].slice(2), nxt = argv[i + 1];
  if (['no-audio', 'headful'].includes(k)) opt[k] = true; else { opt[k] = nxt; i++; }
}
const cfg = {
  html: resolve(opt.html || join(here, 'wagons-to-cars.html')), out: resolve(opt.out || 'wagons-to-cars.mp4'),
  fps: +(opt.fps || 60), samples: +(opt.samples || 10), crf: +(opt.crf || 16), format: opt.format === 'jpeg' ? 'jpeg' : 'png',
  lufs: +(opt.lufs || -15), stills: opt.stills ? +opt.stills : 0, audio: !opt['no-audio'], angle: opt.angle, headful: !!opt.headful,
};
const W = 1920, H = 1080;

const run = (cmd, args) => new Promise((res, rej) => { const p = spawn(cmd, args, { stdio: 'ignore' }); p.on('error', rej); p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`${cmd} exited ${c}`)))); });
if (!cfg.stills) await run('ffmpeg', ['-version']).catch(() => { console.error('ffmpeg not found on PATH.'); process.exit(1); });

// the page keeps its full-quality sample count in a constant; patch a temp copy so --samples works
const tmpHtml = join(dirname(cfg.html), `.render-${process.pid}.html`);
const src = readFileSync(cfg.html, 'utf8');
if (!/FULL = \d+/.test(src)) console.warn('Could not find the FULL sample constant; using the page default.');
writeFileSync(tmpHtml, src.replace(/FULL = \d+/, `FULL = ${cfg.samples}`));
const cleanup = () => { try { unlinkSync(tmpHtml); } catch {} };
process.on('exit', cleanup); process.on('SIGINT', () => { cleanup(); process.exit(130); });

const args = ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--enable-gpu-rasterization', '--use-gl=angle',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--autoplay-policy=no-user-gesture-required', `--window-size=${W},${H}`];
if (cfg.angle) args.push(`--use-angle=${cfg.angle}`);
const browser = await puppeteer.launch({ headless: !cfg.headful, args, protocolTimeout: 600000, defaultViewport: { width: W, height: H, deviceScaleFactor: 1 } });
const page = await browser.newPage();
page.on('pageerror', (e) => console.error('[page error]', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text()); });
await page.goto(pathToFileURL(tmpHtml).href, { waitUntil: 'load' });
await page.waitForFunction(() => typeof window.seek === 'function' && window.DURATION > 0, { timeout: 120000 });

const gpu = await page.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'); const e = g && g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown'; });
console.log('WebGL renderer:', gpu);
if (/swiftshader|llvmpipe|software/i.test(gpu)) console.warn('WARNING: software rendering detected. This will be very slow; see the GPU notes at the top of this file.');

const duration = await page.evaluate(() => window.DURATION);
const t0 = +(opt.start || 0), t1 = Math.min(duration, +(opt.end || duration));
const mime = cfg.format === 'jpeg' ? 'image/jpeg' : 'image/png';
const grab = (t) => page.evaluate((t, mime) => { window.seek(t); return document.getElementById('c').toDataURL(mime, .95).split(',')[1]; }, t, mime);

if (cfg.stills) {
  mkdirSync('stills', { recursive: true });
  for (let i = 0; i < cfg.stills; i++) {
    const t = Math.min(duration - 0.02, t0 + ((t1 - t0) * (i + .5)) / cfg.stills);
    writeFileSync(`stills/still_${String(i + 1).padStart(2, '0')}_${t.toFixed(1)}s.${cfg.format === 'jpeg' ? 'jpg' : 'png'}`, Buffer.from(await grab(t), 'base64'));
    console.log(`still ${i + 1}/${cfg.stills} at ${t.toFixed(1)} s`);
  }
  await browser.close(); console.log('Stills saved in ./stills'); process.exit(0);
}

// soundtrack, rendered offline by the page's own SOUND kit
let wavPath = null;
if (cfg.audio) {
  console.log('Rendering audio...');
  const b64 = await page.evaluate(async (dur) => {
    const b = await window.SOUND.renderOffline((k) => window.STYLE_SOUND(k), dur, 48000, { voiceover: false });
    const L = b.getChannelData(0), R = b.getChannelData(1), n = L.length, v = new DataView(new ArrayBuffer(44 + n * 4));
    const ws = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    ws(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); ws(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, 48000, true); v.setUint32(28, 192000, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); ws(36, 'data'); v.setUint32(40, n * 4, true);
    for (let i = 0; i < n; i++) { v.setInt16(44 + i * 4, Math.max(-1, Math.min(1, L[i])) * 32767, true); v.setInt16(46 + i * 4, Math.max(-1, Math.min(1, R[i])) * 32767, true); }
    let s = ''; const u = new Uint8Array(v.buffer); for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s);
  }, duration).catch((e) => { console.warn('Audio render failed, continuing without sound:', e.message); return null; });
  if (b64) { wavPath = join(tmpdir(), `wagons-${process.pid}.wav`); writeFileSync(wavPath, Buffer.from(b64, 'base64')); }
}

// frames -> ffmpeg
const total = Math.round((t1 - t0) * cfg.fps);
const ff = ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(cfg.fps), '-c:v', cfg.format === 'jpeg' ? 'mjpeg' : 'png', '-i', '-'];
if (wavPath) ff.push('-ss', String(t0), '-i', wavPath);
ff.push('-c:v', 'libx264', '-preset', 'slow', '-crf', String(cfg.crf), '-pix_fmt', 'yuv420p', '-r', String(cfg.fps), '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709');
if (wavPath) ff.push('-af', `loudnorm=I=${cfg.lufs}:TP=-1.5:LRA=11`, '-c:a', 'aac', '-b:a', '192k', '-t', String(t1 - t0));
ff.push('-movflags', '+faststart', cfg.out);
const enc = spawn('ffmpeg', ff, { stdio: ['pipe', 'inherit', 'inherit'] });
const done = new Promise((res, rej) => { enc.on('exit', (c) => (c === 0 ? res() : rej(new Error('ffmpeg exited ' + c)))); enc.on('error', rej); });
enc.stdin.on('error', () => {});

console.log(`Rendering ${total} frames at ${cfg.fps} fps, ${cfg.samples} samples/frame -> ${cfg.out}`);
const start = Date.now();
for (let i = 0; i < total; i++) {
  const buf = Buffer.from(await grab(t0 + i / cfg.fps), 'base64');
  if (!enc.stdin.write(buf)) await new Promise((r) => enc.stdin.once('drain', r));
  if (i % 30 === 29 || i === total - 1) {
    const el = (Date.now() - start) / 1000, fps = (i + 1) / el, eta = (total - i - 1) / fps;
    process.stdout.write(`\rframe ${i + 1}/${total}  ${fps.toFixed(2)} fps  ETA ${Math.floor(eta / 60)}m${String(Math.round(eta % 60)).padStart(2, '0')}s   `);
  }
}
enc.stdin.end(); await done; await browser.close();
if (wavPath) try { unlinkSync(wavPath); } catch {}
console.log(`\nDone: ${cfg.out}`);
