// Charts a live song off the main thread.
//   In:  { rate } once, then { samples }…, then { finish: seconds }
//   Out: { type: 'model', ready } once it's loaded or known to be missing,
//        { type: 'chart', chart }…, then { type: 'finished', chart }
import { LiveCharter } from './liveChart.js';

let charter = null;
let model = { analyse: () => null }; // no answer while it loads: the first notes don't wait for it

// The trained model is private, so the public page has no file at this address. The glob is an
// import that may find nothing, for a checkout without the code that runs it.
async function load() {
  try {
    const code = await import.meta.glob('./ml/model.js')['./ml/model.js']?.();
    return await code?.loadModel(`${import.meta.env.BASE_URL}model/model.json`) ?? null;
  } catch (err) {
    console.warn('No chart model:', err);
    return null;
  }
}

load().then((loaded) => {
  model = loaded;
  if (charter) charter.model = model;
  self.postMessage({ type: 'model', ready: !!model });
});

self.onmessage = ({ data }) => {
  try {
    if (data.rate) charter = new LiveCharter(data.rate, model);
    else if (data.samples) {
      const chart = charter.push(data.samples);
      if (chart) self.postMessage({ type: 'chart', chart });
    } else if (data.finish != null) self.postMessage({ type: 'finished', chart: charter.finish(data.finish) });
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message });
  }
};
