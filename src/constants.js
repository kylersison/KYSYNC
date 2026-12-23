// Shared game constants. Tweak feel here.

export const LANE_COUNT = 5;

// event.code values, so the layout works on any keyboard language (JIS, US, etc.)
export const LANE_KEYS = ['KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'];
export const LANE_LABELS = ['D', 'F', 'J', 'K', 'L'];
export { LANE_COLORS } from './theme.js';

// Hit windows in seconds (± from the note's time).
export const WINDOWS = {
  perfect: 0.040,
  great: 0.080,
  good: 0.120,
};

export const POINTS = { perfect: 100, great: 70, good: 40 };
export const ACCURACY_WEIGHT = { perfect: 1, great: 0.7, good: 0.4, miss: 0 };

export const SUSTAIN_POINTS_PER_SEC = 60;
// Releasing a hold this close to its end still counts as a full hold.
export const HOLD_RELEASE_GRACE = 0.10;

export const COMBO_PER_MULT = 10;
export const MAX_MULT = 4;

export const DIFFICULTY_ORDER = ['easy', 'medium', 'hard', 'pre-expert', 'expert'];

/** Lanes a difficulty uses, from the left: D F J K, and L from Pre-Expert on. */
export const lanesFor = (difficulty) => (difficulty === 'pre-expert' || difficulty === 'expert' ? LANE_COUNT : 4);

// What you can play. Single instruments need the trained model (src/ml/).
export const INSTRUMENTS = { full: 'Full song', vocals: 'Vocals', lead: 'Lead', bass: 'Bass', drums: 'Drums' };

/** The part of a chart to play: `difficulties` is the full song, `parts` the instruments, if any. */
export const chartFor = (chart, instrument) => chart.parts?.[instrument] ?? chart.difficulties;

// Seconds of silence before the song starts, so the first notes can scroll in.
export const LEAD_IN = 2.0;

// After unpausing, the song rewinds this many seconds and counts 3-2-1 while it plays
// back up to where you paused. Input is ignored until the count reaches zero.
export const RESUME_COUNTDOWN = 3;
