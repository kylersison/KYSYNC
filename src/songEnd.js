// When the recording is over. All a shared tab gives us is sound, so the end of a song is a long
// enough silence. Songs have short breaks of their own, so only a long one counts, unless the song
// is as long as its service says: then a short one will do, before the next song starts.
// The game plays about 14 s behind the recording, so waiting here doesn't delay anything you hear.

const QUIET = 5;       // seconds of silence that end a song
const QUIET_DUE = 1.5; // …or this much, around where the song should end
const EARLY = 3;       // "around": from this many seconds before the looked-up length…
const LATE = 8;        // …to this many after it (an ad or a longer version pushes it further)

/** quiet: seconds of silence so far. seconds: recorded so far. expected: the song's length, or null. */
export function songOver(quiet, seconds, expected = null) {
  const soundEnded = seconds - quiet;
  const due = expected != null && soundEnded > expected - EARLY && soundEnded < expected + LATE;
  return quiet > (due ? QUIET_DUE : QUIET);
}

// ---------- the song starting over ----------

// A player on repeat starts the same song again with too little silence in between to end it. Two
// things give that away: anything new after a break at the song's full length, and the song's own
// opening being heard a second time.

export const SOUND = 0.001;  // peak that counts as sound (-60 dB)
const HOP = 0.01;            // seconds per loudness reading
const SMOOTH = 5;            // readings averaged, so a few ms between two playthroughs don't matter
const BREAK = 0.3;           // seconds of silence that count as a break
const MATCH = 4;             // seconds of the opening that have to be heard again
const SHORT = 1;             // …or this much, if the sound then stops
const NEAR = 2;              // from this many seconds before the looked-up length, a break is the end
const PART = 0.75;           // a repeat can't start before this much of the looked-up length…
const NO_LENGTH = 60;        // …or, with no length, before this many seconds
const AD_FROM = 5;           // a break this far in, up to…
const AD_TO = 90;            // …this far, is taken for an ad ending and the song beginning

/** Listens to a recording for the song starting over. All times are seconds from its start. */
export class ReplayWatch {
  constructor(rate) {
    this.size = Math.round(rate * HOP);
    this.sum = this.peak = this.filled = 0;
    this.recent = [];   // energy of the last few readings
    this.loudness = []; // dB, one per reading
    this.breaks = [];   // { from, to }: readings where the sound stopped and came back
    this.quiet = 0;     // silent readings in a row
    this.sounded = 0;   // readings up to the last sound
  }

  /**
   * Where a song this long began: after the last break early on, where an ad would end, else 0.
   * The recording starts with whatever the player played first.
   */
  begins(length) {
    const ad = this.breaks.findLast((b) => b.to * HOP >= AD_FROM && b.to * HOP <= Math.min(AD_TO, length / 2));
    return ad ? ad.to * HOP : 0;
  }

  /**
   * More of the recording (mono, in order). length: the song's, or null.
   * Returns where the song ended, once it has clearly started over, else null.
   */
  push(samples, length = null) {
    for (const x of samples) {
      this.sum += x * x;
      this.peak = Math.max(this.peak, Math.abs(x));
      if (++this.filled < this.size) continue;
      const end = this._read(length);
      if (end != null) return end;
    }
    return null;
  }

  /** The sound has stopped: was the last thing heard a short piece of the opening again? */
  atEnd(length = null) {
    const last = this.breaks.at(-1);
    if (!last) return null;
    const heard = this.sounded - last.to;
    if (heard < SHORT / HOP || heard >= MATCH / HOP || last.to * HOP < this._earliest(this._ends(length))) return null;
    return this._opening(last.to, heard) ? last.from * HOP : null;
  }

  /** Recording time a song this long should end, or null. */
  _ends(length) {
    return length == null ? null : this.begins(length) + length;
  }

  _earliest(expected) {
    return expected == null ? NO_LENGTH : expected * PART;
  }

  _read(songLength) {
    const expected = this._ends(songLength); // before this reading's break, if it is one, counts
    this.recent.push(this.sum / this.size);
    if (this.recent.length > SMOOTH) this.recent.shift();
    const loud = this.peak > SOUND;
    this.sum = this.peak = this.filled = 0;
    const i = this.loudness.push(10 * Math.log10(this.recent.reduce((a, b) => a + b) / this.recent.length + 1e-9)) - 1;
    if (!loud) { this.quiet++; return null; }

    const resumed = this.quiet >= BREAK / HOP ? { from: i - this.quiet, to: i } : null;
    if (resumed) this.breaks.push(resumed);
    this.quiet = 0;
    this.sounded = i + 1;
    const due = expected == null ? Infinity : expected - NEAR;
    if (resumed && resumed.from * HOP > due) return resumed.from * HOP;

    const length = MATCH / HOP, start = i - length + 1;
    if (start < length || start * HOP < this._earliest(expected)) return null;
    const after = this.breaks.find((b) => Math.abs(start - b.to) <= 3);
    // with no break before it, only past the length: songs do bring their openings back
    if (!after && start * HOP <= due) return null;
    return this._opening(start, length) ? (after ? after.from : start) * HOP : null;
  }

  /** Whether the `length` readings from `start` sound like the first `length`. */
  _opening(start, length) {
    const a = this.loudness, mean = (from) => {
      let sum = 0;
      for (let k = 0; k < length; k++) sum += a[from + k];
      return sum / length;
    };
    const first = mean(0), again = mean(start);
    let both = 0, one = 0, two = 0, apart = 0;
    for (let k = 0; k < length; k++) {
      const x = a[k] - first, y = a[start + k] - again;
      both += x * y;
      one += x * x;
      two += y * y;
      apart += Math.abs(a[start + k] - a[k]);
    }
    // a steady drone sounds like any other, so there has to be some rise and fall to go by
    return one > length && apart / length < 3 && both / Math.sqrt(one * two) > 0.9;
  }
}
