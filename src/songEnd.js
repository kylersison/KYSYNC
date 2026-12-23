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
