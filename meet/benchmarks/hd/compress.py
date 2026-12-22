"""Fit low-rank approximations to the last 32-channel spatial convolution.

Only the prior training split is used. No output labels or evaluation frames
are needed for this stage. Run teach.mjs first to obtain Small activations.
"""
import json
import os
from pathlib import Path
import numpy as np


def save(x):
    bits = x.astype('<f2').view('<u2').flatten()
    assert np.all(np.isfinite(bits.view('<f2')))
    return bits.tolist()


def fit(gram, kernel, count):
    # Minimize preactivation error under E[x x^T] instead of optimizing
    # filter similarity. Use a small diagonal ridge for dormant channels.
    d, q = np.linalg.eigh(gram)
    root = (q * np.sqrt(np.maximum(d, 0) + d.max()*1.e-5)) @ q.T
    a, s, b = np.linalg.svd(root @ kernel, full_matrices=False)
    proj = np.linalg.solve(root, a[:, :count]) * np.sqrt(s[:count])
    conv = b[:count] * np.sqrt(s[:count, None])
    # Normalize ranges for FP16 storage and intermediate activations.
    scale = np.sqrt(np.linalg.norm(conv, axis=1) / np.linalg.norm(proj, axis=0))
    return proj * scale, conv / scale[:, None]


def refine(cov, kernel, proj):
    # Fit the actual response of 3 by 3 patches. Cross-pixel correlations
    # matter after bilinear interpolation. Both factors are linear when
    # the other is fixed, so the least squares subproblems are small.
    rank = proj.shape[1]
    gram = cov.reshape(9, 32, 9, 32)
    target = gram.reshape(288, 288) @ kernel.reshape(32, 9, 2).transpose(1,0,2).reshape(288,2)
    def solve(a, b):
        return np.linalg.solve(a+np.eye(len(a))*(np.trace(a)/len(a))*1e-7,b)
    for _ in range(12):
        lhs = np.einsum('ijmn,jk,nl->ikml',gram,proj,proj,optimize=True)
        rhs = np.einsum('ijx,jk->ikx',target.reshape(9,32,2),proj)
        weights = solve(lhs.reshape(9*rank,9*rank),rhs.reshape(9*rank,2)).reshape(9,rank,2)
        lhs = np.einsum('ijmn,ikx,mlx->jknl',gram,weights,weights,optimize=True)
        rhs = np.einsum('ijx,ikx->jk',target.reshape(9,32,2),weights)
        proj = solve(lhs.reshape(32*rank,32*rank),rhs.flatten()).reshape(32,rank)
        proj, upper = np.linalg.qr(proj)
        conv = upper @ weights.transpose(1,0,2).reshape(rank,18)
    return proj, conv


def patches(data, shape, rng):
    h,w = shape
    # Sample 256 positions with the same half-pixel grid and zero padded
    # convolution used in the shader. Include boundaries of the input.
    y = rng.integers(0,h*2,256)[:,None] + np.repeat([-1,0,1],3)
    x = rng.integers(0,w*2,256)[:,None] + np.tile([-1,0,1],3)
    features = data.reshape(h,w,32)
    valid = (y>=0)&(y<2*h)&(x>=0)&(x<2*w)
    def resize(a,b):
        return features[np.clip(a,0,h-1),np.clip(b,0,w-1)].astype('f')
    u,v = (x-1)//2,(y-1)//2
    a,b = (.75-.5*(x%2))[...,None], (.75-.5*(y%2))[...,None]
    values = (resize(v,u)*(1-a)+resize(v,u+1)*a)*(1-b)
    values += (resize(v+1,u)*(1-a)+resize(v+1,u+1)*a)*b
    return (values*valid[...,None]).reshape(256,-1)


def main():
    root = Path(os.environ['DISTILL_ROOT'])
    directory = Path(os.environ['LAB'])
    directory.mkdir(parents=True, exist_ok=True)
    settings = json.loads((root/'initial.json').read_text())['expandFeat']
    weights = np.array(settings['weights'], dtype='<u2').view('<f2').astype('d')
    weights = weights.reshape(9, 32, 2).transpose(1, 0, 2).reshape(32, 18)
    gram = np.zeros((32, 32))
    cov = np.zeros((288,288))
    rng = np.random.default_rng(4271)
    rows = json.loads((root/'training'/'manifest.json').read_text())
    for row in rows:
        i = row['sourceRow']
        assert 500 <= i < 660
        data = np.fromfile(root/'training'/'features'/f'{i}.bin', dtype='<f2', count=640*384*2)
        x = data.reshape(-1, 32).astype('f')
        gram += (x.T @ x) / (160*len(x))
        sample = patches(x, (160,96) if row['width']<row['height'] else (96,160),rng)
        cov += sample.T @ sample / (160*len(sample))
    def error(matrix):
        v = matrix.reshape(32,9,2).transpose(1,0,2).reshape(288,2)
        return np.trace(v.T @ cov @ v)
    for n in (4, 8, 12):
        for name, matrix in [('svd', np.eye(32)), ('fitted', gram), ('patch',gram)]:
            projection, compressed = fit(matrix, weights, n)
            if name == 'patch':
                projection, compressed = refine(cov, weights, projection)
            delta = weights-projection@compressed
            fraction = np.trace(delta.T @ gram @ delta)/np.trace(weights.T @ gram @ weights)
            # Packed as 4x4 column-major matrices, one row per output group.
            packed = dict(
                rank=n,
                projection=dict(weights=save(projection.reshape(32,n//4,4).transpose(1,0,2)), bias=[0]*n),
                expandFeat=dict(weights=save(compressed.reshape(n,9,2).transpose(1,0,2)),
                                bias=settings['bias']))
            print(name, n, 'normalized per-tap residual energy', round(float(fraction), 7),
                  'patch residual energy', round(float(error(delta)/error(weights)),8))
            (directory/f'{name}{n}.json').write_text(json.dumps(packed, separators=(',', ':')))


if __name__ == '__main__':
    main()
