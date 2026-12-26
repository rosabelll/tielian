'use strict';

const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
if (process.env.FAKE_YTDLP_LOG) {
  fs.appendFileSync(process.env.FAKE_YTDLP_LOG, `${JSON.stringify(args)}\n`, 'utf8');
}
const url = args[args.length - 1] || '';
let infoText = '';
const infoIdx = args.indexOf('--load-info-json');
if (infoIdx >= 0) {
  try { infoText = fs.readFileSync(args[infoIdx + 1], 'utf8'); } catch { /* ignore */ }
}
const haystack = url + ' ' + infoText;

if (args.includes('--dump-single-json')) {
  process.stdout.write(JSON.stringify({
    title: '测试视频：公开内容',
    uploader: '测试UP主',
    duration: 86.285,
    thumbnail: 'https://example.com/thumb.jpg',
    id: 'BV1test',
    extractor_key: 'BiliBili',
  }));
  process.exit(0);
}

const pIndex = args.indexOf('-P');
const outDir = pIndex >= 0 ? args[pIndex + 1] : process.cwd();
fs.mkdirSync(outDir, { recursive: true });
const stateDir = process.env.FAKE_STATE_DIR || outDir;
fs.mkdirSync(stateDir, { recursive: true });

if (haystack.includes('BVfail')) {
  process.stderr.write('ERROR: [BiliBili] Video unavailable\n');
  process.exit(1);
}

const mockFile = path.join(outDir, '测试视频 [BV1test].mp4');

if (haystack.includes('BVpause')) {
  const marker = path.join(stateDir, 'pause-once.marker');
  if (!fs.existsSync(marker)) {
    fs.writeFileSync(marker, '1');
    let percent = 0;
    process.stdout.write('WB_START|需要暂停的测试视频\n');
    const timer = setInterval(() => {
      percent += 5;
      process.stdout.write(`WB_PROGRESS| ${percent}.0%| 1.20MiB/s|00:35|${percent * 1000}|100000\n`);
      if (percent >= 100) clearInterval(timer);
    }, 45);
    setTimeout(() => {
      fs.writeFileSync(mockFile, 'mock-video-file');
      process.stdout.write(`WB_FILE|${mockFile}\n`);
      process.exit(0);
    }, 900);
    return;
  }
}

fs.writeFileSync(mockFile, 'mock-video-file');
process.stdout.write('WB_START|测试视频：公开内容\n');
const points = [12.5, 48, 100];
let index = 0;
const timer = setInterval(() => {
  const percent = points[index];
  process.stdout.write(`WB_PROGRESS| ${percent.toFixed(1)}%| 2.50MiB/s|00:12|${Math.round(percent * 1000)}|100000\n`);
  if (percent >= 100) {
    clearInterval(timer);
    process.stdout.write('[Merger] Merging formats into file\n');
    process.stdout.write(`WB_FILE|${mockFile}\n`);
    process.exit(0);
  }
  index += 1;
}, 35);
