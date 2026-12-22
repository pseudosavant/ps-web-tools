"""Independent reference in linear light. Pictures remain in private storage."""
import argparse
import os
from pathlib import Path
import cv2
import numpy as np

# Compare both endpoints requested for performance against the same original.
STRENGTH = {'low': .15, 'very-high': 1.}
CASES = ('camera-6-00', 'camera-12-03', 'camera-13-05', 'camera-14-07',
         'v51-04', 'v59-04', 'v64-07', 'v69-11', 'v75-04', 'v76-09', 'v83-12', 'v86-20')


def target(image, label, strength):
    # Blur premultiplied background and coverage at full resolution. Unlike
    # the renderer this has no tap pairing, matte estimation, quantized
    # intermediates, foreground radius contraction or fourfold downsampling.
    h, w = label.shape
    assert image.shape == (h, w, 3)
    table = np.arange(256, dtype=np.float32) / 255
    linear = np.where(table <= .04045, table / 12.92, ((table+.055)/1.055)**2.4)[image]
    alpha = label.astype(np.float32)[:, :, None] / 255
    coverage = (1-alpha)**2
    field = np.concatenate((linear*coverage, coverage), axis=2)
    sigma = min(w,h)*strength/24
    kernel = 2*int(np.ceil(3.5*sigma))+1
    field = cv2.GaussianBlur(field, (kernel,kernel), sigma, borderType=cv2.BORDER_REPLICATE)
    denominator = field[:, :, 3:]
    background = np.divide(field[:, :, :3], denominator, out=linear.copy(), where=denominator>1.e-6)
    blended = np.clip(linear*alpha + (1-alpha)*background, 0, 1)
    encoded = np.where(blended <= .0031308, blended*12.92, 1.055*blended**(1/2.4)-.055)
    return np.rint(255*encoded).astype(np.uint8)


def check():
    rng = np.random.default_rng(18)
    rgb = rng.integers(0, 256, (72,128,3), dtype=np.uint8)
    solid = np.full(rgb.shape, [235,122,24], np.uint8)
    for amount in STRENGTH.values():
        for a in (0, 90, 255):
            mask = np.full(rgb.shape[:2],a,np.uint8)
            assert np.array_equal(target(solid,mask,amount),solid)
            if a==255:
                assert np.array_equal(target(rgb,mask,amount),rgb)
        mask[:,64:] = 0
        rgb[:,64:] = solid[:,64:]
        # Opaque color on the left must never spread into the right half.
        assert np.array_equal(target(rgb,mask,amount),rgb)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--check', action='store_true')
    args=parser.parse_args()
    cv2.setNumThreads(2)
    check()
    if args.check:
        return
    lab = Path(os.environ['LAB'])
    dest = lab/'optics'
    dest.mkdir(exist_ok=True)
    for item in CASES:
        src = Path(os.environ['R15'])/'data/hd' if item.startswith('camera') else Path(os.environ['R17'])/'direction'
        bgr = cv2.imread(str(src/(item+'.png')), cv2.IMREAD_COLOR)
        mask = cv2.imread(str(src/(item+'-alpha.png')), cv2.IMREAD_GRAYSCALE)
        assert bgr.shape==(1080,1920,3) and mask.shape==(1080,1920)
        cv2.cvtColor(bgr, cv2.COLOR_BGR2YUV_I420).tofile(dest/(item+'.i420'))
        for level,amount in STRENGTH.items():
            path = dest/(item+'-'+level+'.png')
            assert cv2.imwrite(str(path),target(bgr,mask,amount),[cv2.IMWRITE_PNG_COMPRESSION,1])
        print('Verified',item,flush=True)


if __name__=='__main__':
    main()
