import json, os, sys, time

args = sys.argv[1:]
url = args[-1] if args else ''
info_text = ''
if '--load-info-json' in args:
    try:
        idx = args.index('--load-info-json')
        info_text = open(args[idx + 1], encoding='utf-8').read()
    except Exception:
        info_text = ''
haystack = url + ' ' + info_text

if '--dump-single-json' in args:
    sys.stdout.write(json.dumps({
        'title': '测试视频：公开内容',
        'uploader': '测试UP主',
        'duration': 86.285,
        'thumbnail': 'https://example.com/thumb.jpg',
        'id': 'BV1test',
        'extractor_key': 'BiliBili',
    }, ensure_ascii=False))
    sys.stdout.flush()
    sys.exit(0)

out_dir = None
if '-P' in args:
    out_dir = args[args.index('-P') + 1]
out_dir = out_dir or os.getcwd()
os.makedirs(out_dir, exist_ok=True)
state_dir = os.environ.get('FAKE_STATE_DIR') or out_dir
os.makedirs(state_dir, exist_ok=True)

if 'BVfail' in haystack:
    sys.stderr.write('ERROR: [BiliBili] Video unavailable\n')
    sys.stderr.flush()
    sys.exit(1)

mock_file = os.path.join(out_dir, '测试视频 [BV1test].mp4')
with open(mock_file, 'w', encoding='utf-8') as f:
    f.write('mock-video-file')

sys.stdout.write('WB_START|测试视频：公开内容\n')
sys.stdout.flush()
for pct in (12.5, 48, 100):
    sys.stdout.write(f'WB_PROGRESS| {pct:.1f}%| 2.50MiB/s|00:12|{round(pct * 1000)}|100000\n')
    sys.stdout.flush()
    time.sleep(0.04)
sys.stdout.write('[Merger] Merging formats into file\n')
sys.stdout.write(f'WB_FILE|{mock_file}\n')
sys.stdout.flush()
sys.exit(0)
