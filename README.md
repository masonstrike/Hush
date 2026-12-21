# Hush

A soundscape mixer for the browser: rain, thunder, wind, fire, waves and insects, mixed to taste, played for as long as you like, and downloadable as a seamless loop.

Built for people with tinnitus, and for anyone who sleeps or concentrates better with these sounds. It is free to use.

**Live site:** https://masonstrike.github.io/Hush/

## What it does

- **Ten layers**, each with its own switch, volume and character controls:
  - Rain: drizzle to downpour, heard out in the open, under a roof or inside a tent
  - Thunder: how often it strikes, how far away, and whether the storm rolls in and out with quiet spells between
  - Wind: breeze to howling, slow swells to restless gusts
  - Fire: glowing embers to snapping logs, as a fireplace or a campfire
  - Waves: gentle lapping to heavy surf
  - Insects: one cricket to a full chorus, lower or higher pitch
  - Stream: trickling brook to rushing river
  - Frogs: at the water's edge or across the pond
  - Owls and a passing train: how often they are heard, and how far away
- **Sounds that react to each other**, as they would outdoors:
  - Wind gusts drive the rain harder and fan the fire.
  - A close thunder strike silences the insects, frogs and owls for a while, and the rain surges after it.
  - With thunder set to come and go, the rain and wind build as each storm arrives and ease when it has passed.
  - Insects and owls quieten in rain and wind; frogs get livelier in light rain.
  - Under a roof or in a tent, everything else outdoors sounds duller, as heard through it.
  - Lightning comes before its thunder: the further the strike, the longer the wait after the flash.
- **Presets** such as Close storm, Fire on the beach and Pond at night as starting points.
- **Your own mixes.** Save the current mix under a name and come back to it, or copy a link that opens it on another device. Mixes are stored in your browser only.
- **Tinnitus focus.** Boosts or softens the whole mix around one pitch. A test tone helps you match the pitch to your own tinnitus; boosting that range lets the sounds cover it at a lower overall volume. It is a comfort setting, not a treatment.
- **Lock-screen controls.** Play and pause from the phone's lock screen, notification or headphone buttons.
- **Wake-up.** Set a time and the sound fades back in over a few minutes. This needs the page to stay open and awake (the night screen does that) and sound to have been played earlier in the visit.
- **Night screen** for sleeping: the screen goes black and full screen, glows and flickers with the fire, and flashes with thunder. It is off unless you turn it on, and the flashes are dimmed if your device is set to reduce motion. iPhones do not let a web page go full screen from the browser: add the site to your Home Screen (Share, then Add to Home Screen) and open it from there to lose the browser bars.
- **Plays indefinitely.** Nothing is a short loop on repeat; timing and variation are generated as it goes.
- **Tone control** to soften the whole mix if the high end is too sharp.
- **Sleep timer** that fades out. Its length is remembered, and it starts again each time you press Play. Settings are remembered between visits.
- **Seamless loop download.** Renders the current mix as a 1, 2, 5 or 10 minute WAV whose end flows straight back into its start, for use in any player set to repeat.

Everything runs in your browser. There is no account, no tracking and no server-side code.

### Walk around a scene

`scene.html` is a second way in: a small map seen from above, with a cabin and its hearth, a campfire and tent, a stream, a pond, a meadow, woods, a railway and the sea. Tap or drag to move, and you hear what is around you. Nearer things are louder, things to your left and right sound that way (headphones help), stepping into the cabin or the tent puts the rain on the roof and muffles what is outside, and the woods take some of the wind. Rain, wind and thunder have their own sliders and are the same everywhere.

You can also draw a route: press "Draw a route" and trace a path on the map. While the sound plays you are carried along it, either round and round (2 to 20 minutes a lap) or once from start to end over anything from 15 minutes to 8 hours, after which the sound fades out.

## Running it yourself

The site is plain HTML, CSS and JavaScript with no build step. It needs to be served over HTTP (opening `index.html` directly from disk will not work):

```
python -m http.server 8765 --bind 127.0.0.1
```

Then open http://127.0.0.1:8765/.

To host it, upload `index.html`, `manifest.webmanifest`, `sw.js`, `css/`, `js/`, `icons/` and `audio/` to any static web host.

## How the sounds are made

Everything except the wind is a real recording, because synthesis could not make those sounds convincing. Wind is synthesised in the browser with the Web Audio API, which is what lets you shape its harshness and gusts. Playback starts at once: the recordings for the layers you have on download as it plays, and rain and waves use a simple synthesised stand-in for the moment before theirs arrive. The rest are then fetched in the background, and everything is kept on your device, so later visits need no download and the site works offline.

The loop download is rendered slightly longer than the loop itself; whatever is still ringing past the end (a thunder roll, a cricket mid-song) is folded back onto the beginning, and the continuous sounds are crossfaded across the join. It is saved as WAV because MP3 and similar formats add a sliver of silence that would be heard as a gap on every repeat.

## Sound credits

Every recording used here was released by its author into the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Credit is not required, but these people made the site possible and deserve it.

**Additional sounds: Joseph SARDIN - [BigSoundBank.com](https://BigSoundBank.com)**
All four fire recordings, both wave recordings and the eleven mid-to-distant thunderclaps.

**Everything else, from [Freesound](https://freesound.org):**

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
| [Light rain on roof](https://freesound.org/people/xkeril/sounds/669484/) | xkeril |
| [fran_freesound_downpour_metal_roof.wav](https://freesound.org/people/Fran%20Freesound/sounds/634529/) | Fran Freesound |
| [Rain on tent](https://freesound.org/people/Breviceps/sounds/484723/) | Breviceps |
| [heavy rain on a small tent hq](https://freesound.org/people/Petrosilia/sounds/592996/) | Petrosilia |
| [200620 Brook, Stream, flowing water, close, gentle](https://freesound.org/people/TRP/sounds/567730/) | TRP |
| [river rushing rapids close smooth liquidy detail.flac](https://freesound.org/people/kyles/sounds/454154/) | kyles |
| [Wisconsin Frogs MP3.mp3](https://freesound.org/people/Danjocross/sounds/579254/) | Danjocross |
| [200906 Cricket, single close loud](https://freesound.org/people/TRP/sounds/568820/) | TRP |
| [180903 Night late insects thick chorus field clean 3am](https://freesound.org/people/TRP/sounds/571207/) | TRP |
| [Tawny Owl in Molkom, Sweden - Cleaned](https://freesound.org/people/sound368/sounds/864872/) | sound368 |
| [Owl Hooting.mp3](https://freesound.org/people/howebzar/sounds/415153/) | howebzar |
| [Moving Train](https://freesound.org/people/skradz/sounds/274547/) | skradz |

All recordings were trimmed, levelled and re-encoded for the site. The exact file-by-file list is in [`audio/SOURCES.txt`](audio/SOURCES.txt).

If these sounds help you too, consider [donating to BigSoundBank](https://bigsoundbank.com/donation.html) or [to Freesound](https://freesound.org/donations/donate/), which is how both stay free.
