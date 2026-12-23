# KySync

A keyboard rhythm game in the browser. Paste a song link, and KySync makes the notes while the song plays: lanes on **D F J K** (and **L** on the top two difficulties) scrolling down a perspective highway (in the style of an existing rhythm game), with hold notes, lift notes and five difficulties.

## Run it

```bash
npm install
npm run dev      # open the printed localhost URL
npm test         # judging, charting and link tests (Node, no browser)
npm run build    # static build in dist/
```

## Playing a song

Paste a Spotify, YouTube or Apple Music song link in the menu and press **Play**. Needs Chrome or Edge on a computer, signed in to that service in the browser.

1. A small player window opens, empty for now.
2. Click **Connect**, pick the **KySync player** tab, then **Share with audio**. The song loads once it's shared, so none of it plays unheard. The next song in the same window skips this (YouTube asks every time).
3. Check **Song length** on KySync. It fills itself in for YouTube, Apple Music and (with the relay below) Spotify; if it's empty, type the time the player shows.
4. Press play in the player window, then click back on KySync. The game starts by itself about 14 seconds after the song does.

**Spotify song lengths.** Spotify doesn't let other web pages read a track's length, so a tiny relay does it (`relay/spotify-length.js`): it reads the length off the track's embed page and hands back only that number. `npm run dev` runs it for you. For the published site, deploy it once to Cloudflare (free account), from the project folder:

```bash
npx wrangler login
npx wrangler deploy --config relay/wrangler.toml
```

The address it prints goes in `DEPLOYED_RELAY` in `src/links.js` (change it there if you deploy your own). It isn't an official Spotify feature, so if their page changes, the box goes back to being typed by hand.

**Song starts partway?** The game always loads a link from the top (a time in a copied YouTube link is dropped). Spotify can still pick up where you were if you'd just been listening to that track: cancel, drag it back to 0:00, pause, and paste the link again.

**No sound with Spotify?** If the desktop app is open, Spotify may play there instead. Click the speaker icon in the player window and choose **This web browser**.

Browsers don't let a page read another site's audio, so KySync listens to the shared tab, mutes it, and plays it back late. The delay is what gives it time to make notes before you hear them (`src/live.js`, `src/liveChart.js`). The recording stays in memory and is dropped when you leave the song. The game plays the whole song, outro included, and then shows your results. A song is over after 5 seconds of silence, or 1.5 when it's already as long as YouTube, Apple or MusicBrainz says it is (`src/songEnd.js`). If the player starts the same song over, the game stops there: it listens for the opening coming round again, and near the song's length any new sound after a short break counts as the end. When the length is known, recording also stops right after it whatever is playing (a second after, for a typed length), which is what keeps the next song out. A break early in the recording is taken for an ad ending, and the length is counted from there. Ads get charted too, and a song that runs straight into the next one keeps going: pause → **End song and see results**.

These services restrict recording and Spotify's developer rules don't allow games, so treat this as a personal feature.

### How the notes are made

`src/analysis.js` has the steps, and `src/liveChart.js` runs them on the last 20 seconds every 2 seconds:

1. Short-time FFT → spectral flux: how much new sound appears every ~12 ms, and how much of it is bass.
2. Tempo from autocorrelation, then BPM and beat phase fine-tuned, weighted toward bass hits so the grid locks onto the downbeat. Each stretch of the song votes on the tempo, so one odd section doesn't change it.
3. Hits snapped to a 16th-note grid. How strong a hit is mixes overall loudness, the vocal and melody range, and sharpness, each compared with the few seconds around it, so a melody can stand out next to drums and a quiet verse still gets notes. A rhythm that repeats every bar or two gets a boost, so it's charted the same each time.
   Notes are then the set of hits worth the most together that keeps the minimum gap, on or off the beat (Easy stays on the beat). The very strongest downbeats become two-key chords.
4. Lane by brightness: low sounds on the left, high sounds on the right. Easy, Medium and Hard have four lanes (D F J K), Pre-Expert and Expert have five.
5. Holds: a note becomes a hold when the sound keeps ringing after it (loudness stays up and nothing hits hard) for at least 1–2 beats, depending on difficulty. Weak notes picked inside that stretch are folded into the hold, and something strong hitting ends it. Holds end on an 8th and leave half a beat before the next note; at most 45% of notes become holds.

Last, some notes become **lifts** (`src/lifts.js`): notes that end in an arrow, which you press and then let go of right as the arrow reaches the line. Long ones are holds that end on a beat or an 8th (Medium and up). Short ones are the last two of a few notes on the same key made into one, so you press where the first was and let go where the second was (Hard and up). They're at least a bar apart. The trained model below doesn't place lifts, so its charts get them the same way.

It assumes a steady tempo, so studio-recorded pop, rock, EDM and J-pop work best; live recordings or songs with tempo changes will drift.

### Playing one instrument

**Instrument** in the menu picks what you play: Full song, Vocals, Lead, Bass or Drums. You always hear the whole song; the choice only changes which notes you play. Best scores are kept separately for each.

- **Expert** is the model's own notes. The easier levels keep the ones it's surest of, with the same minimum gaps as above. Easy has no chords, and Medium only has them on the first beat of a bar.
- **Easy, Medium and Hard** use D F J K. The model writes for five lanes, so its notes are moved onto four in a way that keeps the melody's ups and downs.
- **Pre-Expert** is for learning the L key: the same notes at the same pace as Hard, but on all five lanes, the way Expert has them.
- **Full song** follows one instrument at a time: the singer, else the lead, else bass or drums. It changes on bar lines, and when that instrument rests for a bar or more, another one fills in until it's back (`src/ml/arrange.js`).

These notes come from a trained model (next section). Without its files in `public/model/` the choice is hidden and the notes are made with the steps above. The same goes for any stretch of a song where the model fails or is still loading.

### How the model works

The model is a small neural network, trained from scratch for this game. It has about 390,000 numbers to learn (under 1 MB) and runs in your browser in plain JavaScript, so there's no AI service behind it and the song never leaves your computer.

It works on the same 20 seconds as the steps above and uses the beats they find. Then it has three parts (`src/ml/model.js`):

1. **Ear** turns the sound into a description of what's happening about every 20 ms: which pitches are playing, how loud, and what just started.
2. **Rhythm** looks at 12 spots in every beat, enough for 16th notes and triplets, and says how likely each instrument is to have a note there. It goes over the window twice. The second time it knows its own first guess, so a rhythm that repeats comes out the same.
3. **Hand** goes through the notes in order and picks the lanes and how long to hold. It sees the notes it already gave you, so a riff that comes back can keep its lanes.

**What it learned from.** First it saw only charts, from about 650 songs in an existing rhythm game, with some of the notes hidden for it to fill in. That taught it what a playable chart looks like. Then it got about 400 of those songs with 30 seconds of their music each, and learned which sounds get a note, with vocals counting the most. During training it also had to guess what the vocals, drums and bass were doing on their own, to help it tell instruments apart. In the game it only hears the full song. None of the music or charts are in this repo.

**How good it is.** Tested on 48 songs it had never heard, against their real Expert charts. 100 would mean every note is there within 50 ms and none are extra:

| | Without the model | With the model |
|---|---|---|
| Vocals | 52 | **75** |
| Lead | 59 | **67** |
| Bass | 55 | **84** |
| Drums | 69 | **85** |
| Full song (against the part it fits best) | 73 | 74 |

That table is from the first version of the model. Vocals have been retrained since, so that Expert has you tapping nearly every syllable. On 52 songs used to choose its settings (so this flatters it a little), Expert Vocals now has 85% of the real notes, up from 75%, and 75% of its notes are in the real chart, down from 84%: when in doubt, it now gives you the note. Lead, Bass and Drums are about as they were. Vocal notes are never closer than 75 ms.

**What it's not good at.** Lanes look natural but mostly don't follow the melody. Lead is the least reliable instrument. When the beat finder misreads a song's beat, the model's notes are off too.

## Themes

Menu → **Theme** (top right). Pick a preset (**Washi**, the dimmer **Lamplight**, dark **Sumi**, **Yoru** and **Matcha**, or **High contrast**), then change any color: background, highway, keys and panels, text, accent, missed notes, each lane, and the Great / Good / Miss colors. **Brightness** dims the whole screen and **Paper texture** turns the grain down or off, both easy on the eyes for long sessions. **Mountains** are sumi-e ink ridges drifting slowly along the bottom of the screen (on by default; turn them off or fade them, and the choice sticks across themes). The game keeps playing preview notes behind the panel so you can see changes live; hold your lane keys to see pressed keys.

Edits are saved automatically. **Save this theme** adds it to your list, **Copy code** / **Import code** share a theme as text. Presets live in `src/themes.js`.

## Pausing

`Esc` pauses. Resuming rewinds 3 seconds and counts 3-2-1 while the song plays back up to where you stopped, so you can catch the beat before notes count again. Keys do nothing until the count hits zero. Change the length with `RESUME_COUNTDOWN` in `src/constants.js`.

## Controls

| Key | |
| --- | --- |
| `D` `F` `J` `K` `L` | Lanes 1–5 (`L` only on Pre-Expert and Expert): press for a note, keep holding for a long one, and if it ends in an arrow, let go as the arrow reaches the line |
| `Esc` | Pause / resume (3-2-1 countdown) |
| `R` | Restart |
| `Enter` | Play (menu), retry (results) |

**Calibrate before judging the feel.** Every setup (speakers, Bluetooth headphones, keyboard) has different latency. The calibration screen plays clicks; tap Space on each one and the game saves your offset. The results screen also tells you if you're consistently early or late.

## How timing works

- The song clock comes from the `AudioContext`, not from frames or `setTimeout`. `AudioEngine.now()` uses `getOutputTimestamp()` so "now" is the sample you're actually hearing.
- Key presses are judged at `event.timeStamp` (when the key went down), converted onto the audio clock, minus your calibration offset.
- Hit windows: Perfect ±40 ms, Great ±80 ms, Good ±120 ms. Only the right key at the right time scores.
- A wrong key, or the right key twice, within 120 ms of a note turns that note into a miss (both notes of a chord), even if you also hit it. That breaks the combo and takes its points back, so pressing everything gets you nothing. With no note that close you can press whatever you like, and a press that comes just too late for a note you missed doesn't cost the next one.
- Combo raises the multiplier every 10 notes, up to ×4. Holds add points per second while held; releasing early stops sustain points but keeps your combo.
- A lift is judged twice: when you press the note, and when the key comes up at its arrow (`event.timeStamp` of the release), with the same windows and points. In between it scores like a hold. If you let go too soon the tail stops giving points, but press again in time and you can still hit the arrow.

## Reading the screen

- **Timeline:** along the top, with the time played on the left and the song's length on the right. Solid blocks are where you play, and empty stretches are gaps of 2 seconds or more. Notes are made while the song plays, so the first time through it only fills in about 10 seconds ahead; the thin line after that is what isn't charted yet. Retry shows everything charted so far. Once you finish a song, the next time you paste its link the whole timeline is there from the start, for every instrument and difficulty.
  The length comes from YouTube, Apple, or (for Spotify) the relay, with MusicBrainz as a backup. If they don't know the song it shows `–:––` until the end of the song has been recorded.
  The game remembers the length and the notes' places (not the sound) of your last 200 finished songs, in your browser only (`src/memory.js`).
- **Top left:** score (counts up), accuracy with your live grade, and the streak bar: 10 pips toward the next multiplier, all lit in vermilion once you're at ×4.
- **Judgement tally:** Perfect / Great / Good / Miss counts, each flashing as it goes up. Left of the highway.
- **Timing meter:** where your last 24 hits landed inside the hit windows (green perfect, blue great, gold good). Right of the highway, early on top. The triangle is your average; if it sits off center, nudge the audio offset.

**Flashes** (light and glow, medium strength; menu → Hit flashes on/off, off by default if your OS asks for reduced motion): warm light across the play area and a glowing message on every 50 combo and each multiplier up (vermilion at ×4); the lane lights up on every 10 perfects in a row or a hold kept to the end. Only one message shows at a time. Light is drawn additively under the keys and notes so they stay sharp.

## Grades and levels

Accuracy counts each note by timing (perfect 1, great 0.7, good 0.4, miss 0) plus half a note for each hold tail, scaled by how much of the hold you kept.

The grade is about mistakes, for the length of the chart (`src/grading.js`). A mistake is a missed note, or a hold you let go of before three quarters of it:

| Grade | Needs |
|---|---|
| SS | flawless: every note perfect, every hold held to the end |
| S | no mistakes, some notes early or late (at least half perfect) |
| A | a few mistakes: up to 3% of the notes (6 in 200) |
| B | a handful: up to 7% (14 in 200) |
| C | up to 15% (30 in 200) |
| D | more than that |

One mistake never costs more than the S, however short the chart.

Results also show **Full combo** or **All perfect**, and how you did: notes hit, holds kept, early and late presses, average timing and how much it varied. Each grade has its own end screen (`src/results.css`): gold leaf on black for SS, cherry petals at sunrise for S, a bamboo grove for A, the sea for B, autumn leaves for C and rain for D.

Every chart gets a **level from 1 to 10** (`src/rating.js`), shown with your results. It's notes per second, weighted toward the busiest stretches, times a rhythm-complexity factor: how many notes are off the beat (8ths, 16ths, odd spots), how varied the gaps between notes are, lane jumps, chords, and taps while holding another lane.

All of these numbers live in `src/constants.js`.

## Project structure

```
src/
  constants.js    keys, colors, hit windows, scoring
  audio.js        AudioEngine: game clock, when the song plays, pause
  judge.js        hit detection, holds and lifts, scoring, combo (pure logic, unit tested)
  grading.js      accuracy, grade letters, full combo / all perfect
  results.js      the end screen: a look for each grade (results.css), and the stats
  rating.js       chart level 1–10 from note density and rhythm complexity
  hud.js          score, streak bar, judgement tally, timing meter
  timeline.js     song timeline: time, length, where you play and where you rest
  memory.js       remembers finished songs, for the timeline
  flashes.js      milestone light flashes
  analysis.js     beat finding and note picking (FFT, tempo, onsets)
  linkPlay.js     paste a link: the steps from link to playing
  links.js        reads song links and looks up titles and lengths
  live.js         player window, tab sharing, and recording a live song
  songEnd.js      how much silence means the song is over
  live.worklet.js records the shared tab and plays it back late
  liveChart.js    charts a song while it's still coming in (live.worker.js runs it)
  lifts.js        picks which notes end in an arrow, where you let go
  ml/             the trained model: features.js and model.js run it, arrange.js turns its
                  answer into charts for every instrument and level
  theme.js        live colors (THEME etc.), paper texture, keycap drawing
  themes.js       theme presets, saved themes, applying a theme to canvas + CSS
  themePanel.js   the Theme screen (presets, color pickers, brightness, texture)
  renderer.js     the highway canvas
  calibration.js  latency calibration
  game.js         state machine, input, menu/results UI
  main.js         bootstrap
public/model/         the trained model's weights and settings
tests/                node --test
```

## Roadmap

- [x] Highway, input, hit detection, holds, scoring
- [x] Latency calibration, results screen, best scores
- [x] Play any song from a link, charted live
- [x] 3-2-1 countdown after unpausing
- [x] Hit registration on the sides, streak bar, better grades, chart levels, more holds, milestone flashes
- [x] Lift notes, wider hold tails
