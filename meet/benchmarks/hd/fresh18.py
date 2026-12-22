"""Create a private frame-numbered copy of a 1080p30 4:2:0 Y4M loop."""
from argparse import ArgumentParser
from pathlib import Path

WIDTH, HEIGHT = 1920, 1080
BAND = 72
FRAME_BYTES = WIDTH * HEIGHT * 3 // 2
TAG = b'FRAME\n'


def cells(frame):
    """Nine Gray bits, four parity bits and fixed black/white end cells."""
    if not 0 <= frame < 512:
        raise ValueError('Frame ID outside the nine-bit range')
    words = [0] * 14 + [1]
    gray = frame ^ (frame >> 1)
    parity = 0
    for i, pos in enumerate((3, 5, 6, 7, 9, 10, 11, 12, 13)):
        words[pos] = (gray >> i) & 1
        if words[pos]:
            parity ^= pos
    for pos in (1, 2, 4, 8):
        words[pos] = int(bool(parity & pos))
    return words


def mark(data, frame):
    """Change the upper band only. Chroma planes use half width and height."""
    if len(data) != FRAME_BYTES:
        raise ValueError('Truncated frame')
    line = b''.join(bytes([235 if bit else 16]) * (WIDTH // 15) for bit in cells(frame))
    data[:WIDTH*BAND] = line * BAND
    neutral = bytes([128]) * (WIDTH * BAND // 4)
    for offset in (WIDTH * HEIGHT, WIDTH * HEIGHT * 5 // 4):
        data[offset:offset+len(neutral)] = neutral


def convert(source, target):
    if source.suffix != '.y4m' or target.suffix != '.y4m':
        raise ValueError('Expected two .y4m paths')
    with source.open('rb') as src:
        header = src.readline(1024)
        required = {b'YUV4MPEG2', b'W1920', b'H1080', b'F30:1', b'Ip'}
        chroma = {b'C420jpeg', b'C420mpeg2', b'C420paldv', b'C420'}
        if not required.issubset(header.split()) or not chroma.intersection(header.split()):
            raise ValueError('Use a progressive 1920x1080 30 fps planar 8-bit 4:2:0 Y4M file')
        count, remainder = divmod(source.stat().st_size - len(header), len(TAG) + FRAME_BYTES)
        if remainder or not 60 <= count <= 512:
            raise ValueError('Use 60 to 512 frames without per-frame parameters')
        # Validate frame tags before allocating a second large file.
        for _ in range(count):
            if src.read(len(TAG)) != TAG:
                raise ValueError('Unexpected Y4M frame header')
            src.seek(FRAME_BYTES, 1)
        src.seek(len(header))
        data = bytearray(FRAME_BYTES)
        with target.open('xb') as dst:
            dst.write(header)
            for frame in range(count):
                if src.read(len(TAG)) != TAG or src.readinto(data) != FRAME_BYTES:
                    raise ValueError('Input changed during conversion')
                mark(data, frame)
                dst.write(TAG)
                dst.write(data)
    print(f'Marked {count} frames at 30 fps')


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('target', type=Path)
    args = parser.parse_args()
    convert(args.source, args.target)
