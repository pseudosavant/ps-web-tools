"""Differentiable approximation of the beta 17 WebGPU encoder and HD decoder."""
import torch
import torch.nn.functional as F

from deep import up


def straight(x, values):
    # Keep the exact forward values while sending gradients through rounding.
    return values + (x - x.detach()) if x.requires_grad else values


def half(x):
    return straight(x, x.detach().half().float())


def byte6(x):
    x = F.relu6(x)
    return straight(x, (x.detach()*42.5).round()/42.5)


def signed(x, peak):
    x = x.clamp(-peak, peak)
    return straight(x, (x.detach()*(127/peak)).round()*(peak/127))


def dynamic(x):
    src = x.detach()
    step = src.abs().amax(dim=1, keepdim=True).clamp_min(1.e-5)/127
    return straight(x, (src/step).round()*step)


def weight(x):
    # WebGPU prepares per-row signed bytes from FP16 weights on the host.
    # JavaScript rounds exact half ties toward positive infinity.
    src = x.detach().half().float()
    step = src.abs().amax(dim=(1,2,3),keepdim=True).clamp_min(1.e-9)/127
    return straight(x, (src/step+.5).floor()*step)


def conv(op, x, split=None):
    if op.stride[0] == 2:
        r = op.kernel_size[0]//2
        x = F.pad(x, (r-1,r,r-1,r))
    w = op.weight
    quantized = weight(w) if split is None else torch.cat([weight(w[:,:split]),weight(w[:,split:])],1)
    return F.conv2d(x, quantized, half(op.bias), op.stride, op.padding, groups=op.groups)


def encode(net, rgb):
    rgba = torch.cat([rgb,torch.ones_like(rgb[:,:1])],1)
    a = net.adapter(net.down(rgba).relu())
    x = half(torch.cat([a[:,:3],torch.zeros_like(a[:,:1])],1))
    x = half(F.relu6(net.stem(F.pad(x,(0,1,0,1)))))
    x = half(conv(net.pw,byte6(half(net.dw(x)))))
    result = []
    for i,stage in enumerate(net.blocks):
        for j,(expand,dw,proj) in enumerate(stage):
            v = byte6(half(conv(expand,dynamic(x))))
            v = half(conv(proj,byte6(conv(dw,v))))
            x = half(v+x) if j else v
        if i != 2:
            result.append(x)
    return result


def infer(net, decoder, rgb, packed):
    """Keep the decoder frozen in all fits, including the packed ablation."""
    if not packed:
        return decoder(*net(rgb),rgb)[:,0]
    rgb = half(rgb)
    high, mid, low = encode(net,rgb)
    x = F.relu6(half(conv(decoder.bot,dynamic(low))))
    for skip,peak,a,b in ((mid,36,decoder.a,decoder.b),(high,42,decoder.c,decoder.d)):
        n = x.shape[1]
        x = torch.cat([byte6(half(up(x))),signed(skip,peak)],1)
        x = byte6(half(conv(a,x,n)))
        x = F.relu6(half(conv(b,x)))
    x = F.relu6(half(decoder.end(half(up(x)))))
    x = half(conv(decoder.head.expand,byte6(half(up(x)))).relu())
    return decoder.head.combine(torch.cat([half(up(x)),rgb],1))[:,0]
