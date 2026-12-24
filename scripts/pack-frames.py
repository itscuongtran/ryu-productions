#!/usr/bin/env python3
"""Pack the phone frame sequence of the opening film into one streamable file.

    python3 scripts/pack-frames.py            # rebuilds assets/hero-frames-phone.bin from the film

Phones scrub the film as still frames drawn on a canvas (no video decoder, so the scrub tracks the finger
exactly). The frames are WebP at 10 fps, 720x450, cut to the 1.6:1 band the phone shows, and packed in an
interleaved order (every 8th frame first, then the frames between, and so on) so that the film is scrubbable
from end to end after the first eighth of the file has arrived and gets smoother as the rest comes in.

File layout: 'RYUF' + uint32 LE header length + JSON header + frame bytes in pack order.
Header: {fps, n, w, h, type, order: [frame index per pack position], sizes: [bytes per pack position]}.
"""
import json, os, shutil, struct, subprocess, sys, tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'assets', 'hero-scrub-frag.mp4')
OUT = os.path.join(ROOT, 'assets', 'hero-frames-phone.bin')
FPS, W, H = 10, 720, 450
CROP = '1306:816:307:0'          # the centre band of the 1920x816 frame, 1.6:1
QUALITY = 66

tmp = tempfile.mkdtemp()
try:
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', SRC, '-vf', f'fps={FPS},crop={CROP},scale={W}:{H}',
                    '-c:v', 'libwebp', '-quality', str(QUALITY), '-compression_level', '5',
                    os.path.join(tmp, 'f%05d.webp')], check=True)
    files = sorted(f for f in os.listdir(tmp) if f.endswith('.webp'))
    n = len(files)
    order = []
    for r in (0, 4, 2, 6, 1, 5, 3, 7):          # coarse first, then finer passes
        order += [i for i in range(n) if i % 8 == r]
    data = [open(os.path.join(tmp, files[i]), 'rb').read() for i in order]
    header = json.dumps({'fps': FPS, 'n': n, 'w': W, 'h': H, 'type': 'image/webp',
                         'order': order, 'sizes': [len(d) for d in data]}, separators=(',', ':')).encode()
    with open(OUT, 'wb') as f:
        f.write(b'RYUF'); f.write(struct.pack('<I', len(header))); f.write(header)
        for d in data: f.write(d)
    print(f'{n} frames at {FPS} fps, {W}x{H}: {os.path.getsize(OUT)} bytes -> {os.path.relpath(OUT, ROOT)}')
finally:
    shutil.rmtree(tmp)
