# Fireplace

[Open Fireplace](https://pseudosavant.github.io/ps-web-tools/fireplace/) from [ps-web-tools](https://pseudosavant.github.io/ps-web-tools/). It requires WebGL 2 and runs from static files with no build or third-party service.

You can add Fireplace to your home screen. The app opens with your last saved settings. For a specific setup, save the link from **Copy link**. Fireplace needs a connection to load and uses no service worker.

Move the pointer, tap, or press A on a connected gamepad to show the controls. Choose Full screen to fill the display. The button and its shortcuts appear only if the browser allows full screen for the page. Otherwise use the browser’s own viewing controls. Sound begins with the first interaction allowed by the browser. The controls fade when idle. Press **?** for shortcuts.

| Action | Keyboard | Standard gamepad |
| --- | --- | --- |
| Full screen | F | View |
| Settings | , | Menu |
| Navigate | Arrows | D-pad or left stick |
| Activate | Enter | A |
| Back | Escape | B |
| Add wood | L | X |
| Stoke | S | Y |
| Pause | Space | Select Pause |
| Sound | M | Select the speaker |
| Performance overlay | D | Settings, Graphics |

Choose **Evergreen** in **Settings → View → Scene** for an outdoor fire. [Campsite](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&scene=evergreen) shows the clearing and both chairs. [Fireside](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&scene=evergreen&zoom=136) brings the stone ring closer. [Fire](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&scene=evergreen&zoom=205&frameY=30) frames the burning logs. In **Sound**, the quiet Room option becomes **Forest**. Listen for a stream, crickets and an occasional distant owl. Wind, Rain and Storm are still available.

**Endless** adds a fresh log when a piece burns away. **Realistic** consumes the available wood. More air and higher intensity burn it faster. **Wind down** stretches the burn to fit a chosen duration, including the final glow. The sleep timer fades the screen and audio independently. Tap or press a key to wake.

When you add wood or Endless replenishes the fire, each log comes from the viewer’s side. Its arc, spin and rebound vary with the throw and the pile. When you request several logs, each lands before the next enters. [Try a toss at Hearth zoom](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&zoom=162) with **L** or **X** on a controller.

Added wood varies in thickness and length. A log starts using its fuel when it lands. A thicker log takes longer to dry and lasts longer at the same draft. Endless spaces out automatic replacements to keep the fire going. Switching to Blocks preserves the fuel clock and fits the wood to the size of the round bricks.

In **Settings → Fire**, move **Smoke** from **Clean** to **Smoky** to change how much light the wisps catch and how long they linger. A new fire uses Endless at 1× with 40% intensity, 5% airflow and 50% smoke. Lowering airflow below 5% closes the damper further, slowing the rise of the flames and the burn. Smoke gradually leaves a faint film on the firebox and under the arch. Clean stops further buildup. Restart the fire or change scenes to start with clean surfaces. [Compare a clean fire](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&zoom=162&smoke=0) with [a smoky fire](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&zoom=162&smoke=90).

Switch **Burn speed** from **1×** to **10×** to watch the wood deteriorate faster. A five-minute Wind down takes 30 seconds at 10×. Flames, falling logs, sound and the sleep timer keep their usual pace. [Try a fast burn](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&mode=realistic&speed=10).

When the last sparks die, the renderer leaves the cold hearth on screen and releases the screen wake lock. Room or weather sounds can continue. Add wood, start a new fire with **R** or switch to Endless to relight it.

Use **Heat distortion** just below **Smoke** to change how strongly rising hot air bends the view over the coals and behind the flames. The controls are independent. [Compare a clear view](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&zoom=162&distortion=0) with [full heat distortion](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&zoom=162&distortion=100). A new fire starts at 10%. Hot coals below the grate show a gentler shimmer than the flames above.

## Framing and bookmarks

Start with the full mantel. In **Settings → View**, choose **Hearth** to move closer or **Fire** to fill the picture with the firebox. Pinch, scroll or use **+** and **−** to zoom from 100% to 450%. Drag the fire to position it. For a controller, open **Settings → View** and use the D-pad to adjust the framing sliders. Each slider appears when there is room to move in that direction. **Reset framing** returns to the original view and keeps the other settings.

In **Settings → View → Look**, use left and right to move through the seven styles. Natural keeps the original firelight. Cinema softens highlights and cools the shadows. Vivid adds contrast and a hint of blue near the roots of the flames. [Ink](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&look=ink) uses hatching on warm paper. [Cel](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&look=cel) uses the hues of Natural with four brightness bands and dark outlines. [Noir](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&look=noir) keeps the entire scene in black and white. The hearth, smoke and sparks stay darker so the brightest whites belong to the flames. [Flame Noir](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&look=flame-noir) keeps the flames in color against a monochrome hearth.

Open the [plain address](https://pseudosavant.github.io/ps-web-tools/fireplace/) to return to the last setup used in that browser, including a setup opened from a link. A short URL such as [Stone](https://pseudosavant.github.io/ps-web-tools/fireplace/?scene=stone) changes only the options you supply. The browser needs permission to store local data to remember settings. The sleep timer stays off on plain visits.

Bookmark the address bar at any time or use **Copy link** to send the same configuration to a TV. The URL updates as you adjust the controls. A bookmark restores the settings independently of device preferences and starts a fresh fire. A saved timer restarts with its full duration. Full screen and playback position are temporary.

Try [a close-up stone hearth on a rainy night](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&scene=stone&zoom=195&frameY=34&ambience=rain). The `preset=1` parameter supplies a baseline, so only changes need to appear in the URL. Opening the plain address uses your last local settings without a sleep timer. The same framing values work on different displays. The visible area depends on the aspect ratio.

In **Settings → View**, turn on **Mouse visits** for an occasional visitor. [Watch a crossing](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&mouse=true). The first visit starts after five seconds of playback, then the mouse returns every five to ten minutes while the fire burns. Some mice hurry past. Others stop to sniff or look your way before scurrying off. Visits wait until enough floor is visible. Choose **Mantel** if the hearth fills the screen. Accelerating the burn leaves the mouse at normal speed.

## Graphics

On every preset the WebGL 2 renderer transports heat, wood gas, soot and smoke through a three-dimensional grid. Fresh gas starts cooler than the flame. Its concentration helps estimate where it mixes with air. The reaction releases heat and produces soot, which gradually burns away as the fuel runs out. Balanced and Quality compensate for detail lost when gas moves between grid cells. They also use differences in fuel concentration to form brighter folds around the sides of a rising jet. On all three presets, fine curls of flame can move between depth layers. Wisps of smoke drift with the air at the depth where the smoke collects. On Balanced and Quality, the near and far ends of each flame fold sample different parts of the rising currents. The fine smoke also varies along that path.

Each viewing ray starts at the front of the fire and stops at the first solid surface. Each fold in the flame can obscure a brighter one behind it. The amount of soot affects how much light passes through. Its temperature controls the color of the light it emits. As the gas cools, thin wisps of smoke catch light from the flames and dim the brickwork behind them. The smoke brightens where the moving fire lights it from behind. Heat shimmer fades over wood and iron as the air in front of them clears. A faint blue component follows fresh gas near the reaction zone. These are visual approximations. The model does not calculate oxygen transport or physical temperatures.

Each log tracks heat, charring and ash around its surface. On a fresh log the hot faces release gas first. Wisps rise from the cooler patches as the wood heats up. In turn the moving gas heats the wood, deepens scorch marks and lifts ash. A hot crack releases gas just before the core breaks open. Both pieces settle independently. As the last charcoal burns away, each fragment shortens from both ends and can slip between the bars. The airflow, shadows and sparks follow those moving surfaces. Smoke softens the sparks behind it. Falling ash catches more light as it passes close to a flame.

The coals respond to the flames directly above them and farther back in the firebox. Each hot patch casts light onto the grate, the lower faces of the logs and the hearthstone. It fades slowly as the core cools. After the last flame dies down, a draft can still brighten hot patches under thin ash. Ash gathers on the surface until a burst of air or a falling log exposes fresh embers. A landing lifts loose ash from the patches it disturbs. Stoking the fire or splitting a log shakes flakes from dusty wood. Over time the hottest pieces settle into the ash and reveal glowing seams. A hot chip falling through the grate clears a small spot in the ash. The exposed glow can linger after the chip goes dark. [Watch the bed below the grate](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&zoom=227&frameY=21).

The front-facing room uses a mesh for the firebox, projecting mantel, supports, hearth and floor. Original generated still textures supply surface detail. The lining and the surround each have a separate height and normal map. WebGL builds them in strips to keep the temporary texture small. The room color maps are 1672 × 941. WebGL combines them with a separate fired-clay texture, finer sand in the mortar, wood fibers and the directional grain of brushed metal. These details affect the surface color, height and direction of reflected light. Balanced and Quality share maps up to 2758 × 1552 per surface. Quality adds shallow parallax and shadows cast by raised edges. When a close view spreads each source pixel over several screen pixels, a finer layer of mineral grain catches firelight across the brick and stone surrounds. The renderer tracks the changing position and energy of three regions of the fire to light the room and cast moving shadows. Flames, sparks, heat haze and sound are synthesized during playback.

Evergreen loads its models and textures when you visit the campsite. Generated textures supply the distant landscape, soil and fir bark. The fire lights the ridges of the stone ring, the bark on the stacked logs and the growth rings in the exposed wood. Balanced and Quality add parallax and small shadows in the surface grain. Quality also checks for deeper shadows inside the bark.

Each throw searches for a low resting place with support on both sides of the log's center. The log tips onto those supports as it lands. Outdoors the upper simulation cells spread out to give tall flames 64% more headroom. The spacing stays the same around the coals. A crosswind carries smoke up into the clearing.

The [night sky](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&scene=evergreen&zoom=205&frameX=72&frameY=99) looks north-northwest from a fixed campsite in the Cascades at 47° N, 121° W. The scene stays dark at all hours. Clouds drift across the stars. The sky follows the device clock using [US Naval Observatory sidereal time](https://aa.usno.navy.mil/faq/GAST), independent of the burn speed. The local star list uses J2000 positions, visual magnitudes and spectral classes from the [Yale Bright Star Catalogue, fifth edition](https://github.com/aduboisforge/Bright-Star-Catalog-JSON). It includes 3,426 stars north of 15° declination. The sky uses no device location or live data service.

The default mix uses 20% fire volume and 5% ambience. In **Sound → Speaker mix**, choose **Auto**, **Stereo** or **5.1**. Auto uses six channels when the browser advertises and accepts them. You can switch during a storm without restarting the rain. If the browser refuses 5.1, the mixer uses stereo and shows a message. The browser mix describes Web Audio output. Your console, TV or receiver can still change the routing.

With 5.1 enabled, the hearth stays in front. Independent rain and wind fill the surrounds. Thunder rolls from front to back with an extra low rumble in the subwoofer channel. [Try a storm](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&ambience=storm&ambientVolume=65&zoom=162&output=surround).

| Preset | Fine tracers | Gas volume | Airflow |
| --- | --- | --- | --- |
| Performance | 384 × 240 | 96 × 64 × 16 | 48 × 30 × 8 with two pressure iterations |
| Balanced | 576 × 360 | 160 × 112 × 24 | 64 × 40 × 12 with four pressure iterations |
| Quality | 832 × 520 | 208 × 144 × 32 | 96 × 60 × 20 with six weighted pressure iterations |

The velocity grid models buoyancy and air moving around the wood. Pressure redirects the draft and vorticity confinement helps preserve small curls. Three finer tracers start where fresh wood gas enters the volume at different depths. Each follows the projected flow at the local center of heat. Stronger vortices add smaller folds. The same pass marks empty space the renderer can skip. Each ray samples up to 18, 27 or 36 points depending on the preset.

Quality adjusts the number of rays to the size of the fire on screen. The lighting pass ranges from 640 × 400 to 1248 × 780 before cropping. Zooming in or raising the resolution adds more rays while keeping the same 32 gas layers and up to 36 samples per ray.

The [default setup](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1) uses Balanced, Auto anti-aliasing and adaptive resolution up to 100%. The performance overlay starts off. Changing quality transfers the live flame and gas to the new grids.

If the browser loses WebGL, the page waits for it to restore the context before rebuilding the fire. The first recovery uses smaller room maps and disables MSAA. A second recovery also limits rendering to Performance and 1280 pixels on the long side. **Settings → Graphics** explains any active limits. Reload to retry your saved settings.

The resolution slider controls pixel count independently of the preset. On a 3840 × 2160 browser surface, 25% gives 1920 × 1080 and 100% gives 3840 × 2160. Adaptive resolution treats the slider as a ceiling. It steps down under load and tries larger sizes after a steady period. One long pause in an otherwise smooth second still appears in the frame rate but leaves resolution and Auto smoothing alone.

**Settings → Graphics → Anti-aliasing** smooths the outlines of the wood, grate and surround. Auto prioritizes resolution. It skips smoothing in Performance mode and above 2.3 million pixels. At smaller sizes it tries up to 4× MSAA or uses FXAA when MSAA is unavailable. After two slow seconds below 56 fps, Auto turns smoothing off and checks performance again at the same size. Only then can adaptive resolution cut the pixel count.

The label beneath the buttons shows the active method. Auto can turn smoothing off even at a fixed resolution. It stays off until you reload or change a graphics setting such as quality. Choosing FXAA, MSAA or Off directly overrides Auto. Bookmarks remember your selection.

The performance overlay reports the actual drawing buffer, frame rate, p95 frame time, active anti-aliasing method and build version. In each one-second sample, 95% of frame intervals were at or below the displayed time. About 16.7 ms per frame corresponds to 60 FPS. Try **Balanced** with adaptive resolution first. For a fixed size, turn adaptive resolution off. The console browser determines the maximum available surface and whether it exposes direct gamepad input, audio and full screen.

For Xbox Edge, start at 100% with Balanced. The browser may supply a 1920 × 1080 surface even on a 4K TV. In that case, 25% gives 960 × 540. Check the dimensions under the slider before reducing the pixel count. The page uses WebGL 2 for rendering. It never requests a WebGPU adapter.

## Toy bricks

Choose **Settings → View → Blocks** and pick a surround. [Lodge](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&scene=toy&design=lodge) has warm brickwork and timber brackets. [Art Deco](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&scene=toy&design=deco) has dark teal tiles, gold chevrons and a rising sun. [Château](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&scene=toy&design=chateau) has fluted columns and a green mosaic. Try the Mantel framing to see the whole build. Switching surrounds keeps the same fire burning.

Each mantel uses a 30-stud span. The [parts guide](PARTS.md) lists the catalog shapes and colors. Tests check the fit of the bricks, the supports and the attachment points for the trim. These are visual models. They have not been assembled in physical bricks.

The firebox, grate, logs and coals are built from individual pieces. Translucent round studs brighten with the flames and reflect in the glossy floor. The logs on the fire and the shorter spares use the same diameter of round brick. The same volumetric flames flow around them as in the other scenes. Heat darkens the round bricks and lights their rims. A joint glows more brightly just before the log breaks. Each half settles against the remaining wood or the grate. The joints open earlier than natural timber splits. [Watch a 10× burn](https://pseudosavant.github.io/ps-web-tools/fireplace/?preset=1&scene=toy&zoom=190&speed=10). You can add logs, stoke the fire and bookmark this scene just like the other fireplaces.

## Local checks

Serve this folder over HTTP, for example with `python -m http.server 8080 --bind 127.0.0.1` from here. Open [localhost](http://127.0.0.1:8080/). Run `node --test tests/*.test.mjs` with a current Node release to exercise the simulation.
