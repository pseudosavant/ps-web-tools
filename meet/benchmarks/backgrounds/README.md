# Room to Meet backgrounds

These are the original 1672 × 941 PNGs from the built-in OpenAI image generator. The app serves the WebP files in [backgrounds](../../backgrounds/). Keep these PNGs as masters for future encodes. They are separate from the app and its service worker cache.

| Scene | Original | 1600 × 900 WebP | 192 × 108 preview |
| --- | --- | ---: | ---: |
| Tech studio | [studio.png](studio.png) | [40,164 bytes](../../backgrounds/studio.webp) | [2,148 bytes](../../backgrounds/studio-small.webp) |
| Warm office | [office.png](office.png) | [75,424 bytes](../../backgrounds/office.webp) | [2,260 bytes](../../backgrounds/office-small.webp) |
| Reading room | [library.png](library.png) | [61,910 bytes](../../backgrounds/library.webp) | [1,886 bytes](../../backgrounds/library-small.webp) |
| Garden | [garden.png](garden.png) | [130,508 bytes](../../backgrounds/garden.webp) | [4,628 bytes](../../backgrounds/garden-small.webp) |

The four previews total 10,922 bytes. Only the selected scene needs its full WebP. The gradient needs no file. A personal image stays in the browser.

## Encoding

The comparison covered 1600 pixels wide at quality 55, 65 and 76, 1440 at 65 and 1280 at 72. Full WebPs use quality 65 at 1600 pixels. This preserves the original detail well in the foliage, curtains and books. It saves about 16% compared with quality 76 at that size. Luma SSIM at 1600 × 900 ranges from 0.968 to 0.981 against the scaled PNGs. These comparisons measure compression before video encoding.

Rebuild either size from its PNG with FFmpeg and libwebp. Run in this directory, substituting the name of the scene. Write to a fresh path when testing new settings.

```sh
ffmpeg -i studio.png -vf scale=1600:900:flags=lanczos -frames:v 1 -c:v libwebp -quality 65 -compression_level 6 ../../backgrounds/studio.webp
ffmpeg -i studio.png -vf scale=192:108:flags=lanczos -frames:v 1 -c:v libwebp -quality 60 -compression_level 6 ../../backgrounds/studio-small.webp
```

## Generation prompts

Each prompt used this shared opening followed by the scene paragraph below.

A single photorealistic, wide 16:9 video-call background photograph. Landscape edge-to-edge. The camera looks straight ahead from a seated person's webcam at eye level, natural 35mm perspective, vertical lines straight, human scale. The person will be composited over the center later. Leave the central 40 percent visually calm with a medium-light midtone and no strong lines or objects near head height. Place interesting details on the outer thirds. Natural soft window light, believable lens rendering with subtle depth of field, quiet and inviting. Empty scene, no people, faces, readable words, logos, signage, watermarks, foreground desk, foreground chair, borders or graphics.

### Tech studio

A contemporary technology studio office with a cool slate-blue wall at center, a softly glowing blue strip under a slim oak shelf and a minimalist workstation with a dark ultrawide monitor at the far left edge in the background. Black framed glass office partition and broad green plant at far right. Gentle late afternoon light, sophisticated and restrained.

### Warm office

A warm sunny Scandinavian home office. Cream plaster center wall, soft diagonal shadows from a window at far left, pale oak sideboard, small ceramic vessels, linen curtains, and a delicate indoor olive tree at right. Tactile natural materials, honey and apricot light, cozy and airy.

### Reading room

A handsome cozy reading den in early evening. Floor to ceiling rich walnut bookshelves full of muted vintage books along the outer edges, warm shaded brass reading lamp glowing on the left, small part of a cognac leather armchair at the bottom right. An unadorned desaturated sage wall in the middle distance. Beautiful warm ambience, well exposed shadows.

### Garden

From a shaded outdoor patio looking onto a tranquil Pacific Northwest garden in spring. A few leafy branches along the left, a wooden pergola post at the far right, soft green lawn and a gentle out-of-focus wooded hillside behind the center, a few white flowering shrubs and terracotta planters in the corners. Dappled morning sunshine, understated soft greens, restful open air.
