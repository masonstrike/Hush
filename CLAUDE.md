# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

"Hush": a static, single-page soundscape mixer (rain, thunder, wind, fire, insects) built for tinnitus relief. It plays indefinitely in the browser and can export the current mix as a seamlessly looping WAV. Wind and insects are synthesised with the Web Audio API; rain, thunder, fire and waves use CC0 recordings in `audio/` (sources in `audio/SOURCES.txt`). Rain, waves, fire and thunder keep synthesised versions as a fallback if the files fail to load; the rain and waves ones also play live as a stand-in until the recording has downloaded. Wind stays synthesised on purpose: live control of harshness and gusts was an original requirement. No dependencies, no build step, no backend.

The site is aimed at people with tinnitus, and the owner judges every sound by ear. Two rounds of tuning synthesised fire and thunder from verbal descriptions failed ("sounds like a drum", "like mouth pops") before switching to recordings; for a sound that is hard to synthesise, prefer finding a CC0 recording over iterating on synthesis.

## Commands

There is nothing to build, lint or unit-test. ES modules do not load from `file://`, so serve the folder:

```
python -m http.server 8765 --bind 127.0.0.1
```

The browser caches the JS modules aggressively from this server; hard-refresh (Ctrl+F5) after every change or old and new modules get mixed.

Deployment: any static host. CloudPanel: create a Static HTML site and upload `index.html`, `manifest.webmanifest`, `sw.js`, `css/`, `js/`, `icons/` and `audio/` to its `htdocs/<domain>/` directory. GitHub Pages: deploy from the branch root. All asset paths are relative, so serving from a sub-path works.

Recording sources that worked: bigsoundbank.com (everything CC0, direct MP3 at `/UPLOAD/mp3/<id>.mp3`) and freesound.org (search with the CC0 licence filter; originals need a login but the HQ preview MP3s on `cdn.freesound.org` do not). File size is download time on a phone: rain and waves are about a minute at 112 kbps, fire 128 kbps, distant thunder 80 kbps mono (about 9.6 MB in total, down from 17.5). New recordings: trim, level and encode to MP3 with ffmpeg (installed at `C:\FFMPEG`), put them in `audio/`, list them in `js/samples.js` and `audio/SOURCES.txt`. Recordings can hide defects that become obvious once looped: the first fireplace recording had one metallic clang that the user heard "every so often" (once per 75 s loop). Before adding a recording, scan it for isolated events far above its median level (5 ms frames more than about 26 dB over the median, especially tonal ones) and cut them out with a short crossfade. Decoded recordings are large in memory (about 40 MB per 100 s of stereo), which matters on phones; this is why they load per layer on demand.

iOS: every browser there is WebKit, and Web Audio is muted by the ring/silent switch unless the page declares itself a media player. `Player._unmuteIos()` does that (`navigator.audioSession.type = 'playback'`, or a silent looping `<audio>` on older iOS) and must run inside the Play click. `Player.recover()` resumes the context when the page becomes visible again. iPhones also have no Fullscreen API for page elements, so the night screen (which requests full screen on `#night` everywhere else) can only cover the page there; `manifest.webmanifest` and the `apple-mobile-web-app-*` tags make the site open without browser bars when launched from the Home Screen, and the night screen's hint says so. None of this can be tested from this machine; ask the user to check on their iPhone.

Only use CC0/public-domain sources, and confirm the licence on each recording's own page. Credit is not legally required but the project credits every author anyway: when recordings are added or removed, update the credits in `README.md` (Freesound's format: title, author, link, licence), the footer in `index.html`, and `audio/SOURCES.txt`. BigSoundBank asks for the wording "Additional sounds: Joseph SARDIN - BigSoundBank.com" with a clickable link.

Sound cannot be judged from code. After changing synthesis, verify numerically in a browser (e.g. Playwright `browser_evaluate` with `await import('./js/engine.js')`): render a layer solo through an `OfflineAudioContext` and check RMS/peak, and for export changes check that the step from the last sample to the first is no larger than ordinary sample-to-sample steps. Then ask the user to listen.

## Architecture

- `js/engine.js` — `Soundscape` builds the whole audio graph for any `BaseAudioContext`; it is used unchanged for live playback and for export. `Player` wraps it for live use (AudioContext, fade in/out, limiter, 400 ms scheduling tick).
- `js/samples.js` — manifest and loader for the recordings, grouped by layer (`SAMPLE_LAYERS`) and loaded on demand: a group is fetched and decoded the first time its layer is switched on, then shared by live playback and export. Looping recordings are made seamless at load. A group that fails resolves to `null`. Live, `Soundscape` does not build a recording layer until its group has resolved; `Player._ensure()` loads it and `Soundscape.attach()` builds it. So in `this.samples`, a missing key means "not loaded yet" and `null` means "failed, use the fallback". Playback never waits for a download: `Player.play()` builds the `Soundscape` with no recordings and loads what is switched on. Rain and waves (`STANDIN` in `engine.js`) are built at once in their synthesised form; `attach()` fades the recording in over that and retires it (stops its sources, unlinks it from the wind). Thunder and fire are silent until loaded. Afterwards `prefetchSamples()` downloads the remaining files without decoding them.
- `sw.js` — service worker. Recordings are cache-first (stored on first use, kept for good); everything else is network-first with the cache as the offline copy, so deploys show up at once. Replacing a recording under the same file name requires bumping `VERSION` in `sw.js`, or devices keep the old one. It is not registered on localhost/127.0.0.1 unless the address has `?sw`; after testing with that, unregister it and clear its caches or it will serve stale recordings.
- `js/export.js` — `renderLoop()` (offline render + loop fold + levelling) and `encodeWav()`.
- `js/app.js` — UI only. Also holds the presets (`PRESETS`: a preset lists only the layers it uses, all others are switched off) and the opt-in night screen (`night`: black full-screen layer that flickers with the fire and flashes on `onStrike`; keep flashes to at most two per strike). Holds `state` (same shape as `DEFAULT_SETTINGS`, persisted to `localStorage`), generates the layer cards from the `LAYERS` table, and passes `state` to `Player.update()`.

Each layer in `Soundscape` follows the same pattern: `_buildX()` creates nodes once, `_applyX()` maps the 0..1 settings onto node params, `_schedX(until)` schedules random automation (gusts, flicker, cricket bouts, strikes) up to a time horizon. Live, `tick()` calls the schedulers with a short lookahead; offline, `scheduleAll()` schedules the whole render at once. To add a setting: add it to `DEFAULT_SETTINGS`, the `LAYERS` table in `app.js`, and the layer's `_applyX()`.

### Invariants that are easy to break

- **Two buses.** `bedBus` carries continuous textures; `eventBus` carries discrete sounds with tails (thunder, individual crickets). Export crossfades the bed across the loop point and wraps event tails around it. A new sound must go to the right bus: an event on the bed bus gets faded at the loop point, a continuous texture on the event bus gets doubled for the tail's duration.
- **Export must stay linear after the buses.** The loop is made by adding the render's tail (`TAIL` seconds past the loop length) back onto its start. That is only exact because everything downstream of the buses is linear and time-invariant. Never add a compressor, limiter or waveshaper downstream of the buses in the offline graph (the live limiter lives in `Player`, outside `Soundscape`). The levelling in `renderLoop()` is safe only because it runs after the fold and treats each sample independently.
- **Nothing may outlast `TAIL`** (36 s in `export.js`). Thunder recordings are capped at 30 s and get a 4.5 s reverb; offline cricket bouts are clamped in `_schedInsectsLoop()`. A longer thunder file means raising `TAIL`.
- **Offline events must respect the wrap.** `_schedThunderLoop()` and `_schedInsectsLoop()` are separate from the live schedulers because they have to keep spacing sensible across the loop point.
- **User params vs. automated params.** `_set()` uses `setTargetAtTime` on user-controlled params. Params driven by scheduled automation (gust/flicker `ConstantSource` offsets, cricket gates, strike envelopes) sit on separate nodes and must never be written by `_applyX()`, or the two will fight.
- **Wind drives the rain.** `_linkWindRain()` feeds the wind's `gust`/`flut` signals into the rain's `blow` gain, high shelf and heavy-recording gain; both builders call it because either layer can be built first. The depths (`gustToBlow` etc.) belong to the rain and are set in `_applyRain()` from the wind's volume and harshness, zero when wind is off. Measured on the rain alone: 1 s RMS swing about 4 dB with no wind, 7 dB at default wind, 13 dB at full wind.
- **Looped buffers must be seamless themselves.** `loopedNoise()` crossfades its tail into its head and `popsBuffer()` writes modulo its length. Buffer lengths are intentionally odd values so a loop export never aligns a buffer with itself across the crossfade.
- **Levels.** The `TRIM` table and the gains in `_applyX()` were balanced by measurement (layer at volume 1 ≈ 0.03–0.2 RMS; recorded fire has sample-long crackle peaks above 1.0; recorded thunder at volume 1 peaks around 2.1 overhead, 0.9 mid-distance, 0.3 far; overhead is deliberately above full scale and the live limiter in `Player` only catches what would clip, because a lower threshold squashed the strikes). Re-measure after changing a layer's synthesis.

Exports are a fresh random take of the current settings, not a recording of what was just heard, and are always 44.1 kHz 16-bit WAV: lossy formats pad the file and would put a gap in the loop.
