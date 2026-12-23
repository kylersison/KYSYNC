// Charts a live song off the main thread.
//   In:  { rate } once, then { samples }…, then { finish: seconds }
//   Out: { type: 'chart', chart }…, then { type: 'finished', chart }
import { LiveCharter } from './liveChart.js';

let charter = null;

self.onmessage = ({ data }) => {
  try {
    if (data.rate) charter = new LiveCharter(data.rate);
    else if (data.samples) {
      const chart = charter.push(data.samples);
      if (chart) self.postMessage({ type: 'chart', chart });
    } else if (data.finish != null) self.postMessage({ type: 'finished', chart: charter.finish(data.finish) });
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message });
  }
};
