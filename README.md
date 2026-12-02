# Hush

A soundscape mixer for the browser: rain, thunder, wind, fire, waves and insects, mixed to taste, played for as long as you like, and downloadable as a seamless loop.

Built for people with tinnitus, and for anyone who sleeps or concentrates better with these sounds. It is free to use.

**Live site:** https://masonstrike.github.io/Hush/

## What it does

- **Six layers**, each with its own switch, volume and character controls:
  - Rain: drizzle to downpour
  - Thunder: how often it strikes, and how far away
  - Wind: breeze to howling, slow swells to restless gusts
  - Fire: how much it crackles
  - Waves: gentle lapping to heavy surf
  - Insects: one cricket to a full chorus, lower or higher pitch
- **Presets** such as Close storm, Fire on the beach and Rain on a summer night as starting points.
- **Wind that moves the rain.** With both on, each gust drives the rain harder and brighter, and it eases off as the gust passes. The stronger and harsher the wind, the bigger the effect.
- **Night screen** for sleeping: the screen goes black and full screen, glows and flickers with the fire, and flashes with thunder. It is off unless you turn it on, and the flashes are dimmed if your device is set to reduce motion. iPhones do not let a web page go full screen from the browser: add the site to your Home Screen (Share, then Add to Home Screen) and open it from there to lose the browser bars.
- **Plays indefinitely.** Nothing is a short loop on repeat; timing and variation are generated as it goes.
- **Tone control** to soften the whole mix if the high end is too sharp.
- **Sleep timer** that fades out, and settings remembered between visits.
- **Seamless loop download.** Renders the current mix as a 1, 2, 5 or 10 minute WAV whose end flows straight back into its start, for use in any player set to repeat.

Everything runs in your browser. There is no account, no tracking and no server-side code.

## Running it yourself

The site is plain HTML, CSS and JavaScript with no build step. It needs to be served over HTTP (opening `index.html` directly from disk will not work):

```
python -m http.server 8765 --bind 127.0.0.1
```

Then open http://127.0.0.1:8765/.

To host it, upload `index.html`, `manifest.webmanifest`, `sw.js`, `css/`, `js/`, `icons/` and `audio/` to any static web host.

## How the sounds are made

Rain, thunder, fire and waves are real recordings, because synthesis could not make them convincing. Wind and insects are synthesised in the browser with the Web Audio API, which is what lets you shape the gusts and the cricket pitch. Playback starts at once: the recordings for the layers you have on download as it plays, and rain and waves use a simple synthesised stand-in for the moment before theirs arrive. The rest are then fetched in the background, and everything is kept on your device, so later visits need no download and the site works offline.

The loop download is rendered slightly longer than the loop itself; whatever is still ringing past the end (a thunder roll, a cricket mid-song) is folded back onto the beginning, and the continuous sounds are crossfaded across the join. It is saved as WAV because MP3 and similar formats add a sliver of silence that would be heard as a gap on every repeat.

## Sound credits

Every recording used here was released by its author into the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Credit is not required, but these people made the site possible and deserve it.

**Additional sounds: Joseph SARDIN - [BigSoundBank.com](https://BigSoundBank.com)**
Both fireplace recordings, both wave recordings and the eleven mid-to-distant thunderclaps.

**Rain and close thunder strikes, from [Freesound](https://freesound.org):**

| Recording | Author |
| --- | --- |
| [Soft Rain in Forest Raindrops fall on leaves](https://freesound.org/people/Borgory/sounds/678435/) | Borgory |
| [heavey rain.wav](https://freesound.org/people/Walter_Odington/sounds/26220/) | Walter_Odington |
| [th_loud.wav](https://freesound.org/people/Pingel/sounds/2689/) | Pingel |
| [thunder sharp dry crack 2](https://freesound.org/people/cognito%20perceptu/sounds/721072/) | cognito perceptu |
| [Thunder Clap And Rumble #7](https://freesound.org/people/Kinoton/sounds/760214/) | Kinoton |
| [Thunderclap](https://freesound.org/people/Fission9/sounds/534023/) | Fission9 |
| [Closeup Thunder Strike 01](https://freesound.org/people/loganzsound/sounds/840628/) | loganzsound |
| [Thunder 1](https://freesound.org/people/Yoyodaman234/sounds/253953/) | Yoyodaman234 |
| [Thunder big crack explosive close](https://freesound.org/people/TRP/sounds/574412/) | TRP |

All recordings were trimmed, levelled and re-encoded for the site. The exact file-by-file list is in [`audio/SOURCES.txt`](audio/SOURCES.txt).

If these sounds help you too, consider [donating to BigSoundBank](https://bigsoundbank.com/donation.html) or [to Freesound](https://freesound.org/donations/donate/), which is how both stay free.
