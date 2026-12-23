// The way into the game: paste a link → play. Walks through: open the player window, share its tab (first
// time only), press play there, come back. The game starts by itself once it's far enough ahead.

import { FIRST_CHART } from './liveChart.js';
import { LivePlayer, LiveSong } from './live.js';
import { lookupLength, lookupTitle, parseLink } from './links.js';

const STUCK = 12;                   // seconds without sound before offering to pick the tab again
const HEAD_START = FIRST_CHART + 2; // seconds of song recorded before the game starts
const $ = (sel) => document.querySelector(sel);

const stuckHint = (spotify) => `No sound yet. Press play in the player window. ${spotify
  ? 'If the Spotify app is playing it, click the speaker icon in the player window and choose "This web browser".'
  : "If it's already playing, the wrong tab was shared."}`;

export function initLinkPlay(game) {
  const player = new LivePlayer(game.engine);
  player.onModel = (ready) => game.setModel(ready);
  player.prepare();
  let live = null;   // the song being set up or played
  let error = '';
  let waitingSince = 0;

  const input = $('#link-input');
  const menuStatus = $('#link-status');

  $('#link-form').addEventListener('submit', (e) => {
    e.preventDefault();
    menuStatus.textContent = '';
    const link = parseLink(input.value);
    if (!link) {
      menuStatus.textContent = 'Paste a full song link, like https://open.spotify.com/track/…';
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      menuStatus.textContent = 'Playing from a link needs Chrome or Edge on a computer.';
      return;
    }
    input.blur();
    live?.close();
    if (!player.open(link.url)) {
      menuStatus.textContent = 'Your browser blocked the player window. Allow pop-ups for this page and try again.';
      return;
    }
    error = '';
    const mine = live = new LiveSong(player, link);
    lookupTitle(link).then((meta) => {
      Object.assign(mine.song.chart, meta);
      if (mine === live) render();
    });
    lookupLength(link).then((seconds) => { mine.lookedUp = seconds; });
    live.onProgress = () => { if (mine === live) update(); };
    live.onNotes = (part) => game.addNotes(mine.song, part);
    live.onError = (err) => { console.error(err); if (mine === live) { error = `Couldn't chart this song: ${err.message}`; render(); } };
    live.song.onLeave = () => { mine.close(); if (mine === live) live = null; };
    if (player.connected) listen(true);
    game.openLink();
    render();
  });

  $('#link-connect').addEventListener('click', async (e) => {
    const mine = live;
    e.currentTarget.disabled = true;
    try {
      await player.connect();
      if (mine !== live || !live) return;
      error = '';
      listen(false);
    } catch (err) {
      error = err.name === 'NotAllowedError' ? 'Sharing was cancelled. Click Connect to try again.' : err.message;
    } finally {
      e.target.disabled = false;
      render();
    }
  });

  $('#link-cancel').addEventListener('click', cancel);
  addEventListener('keydown', (e) => { if (e.code === 'Escape' && game.state === 'link') cancel(); });
  addEventListener('focus', update);

  player.onDisconnect = () => {
    if (!live) return;
    if (live.started) live.finish(true); // play what we have
    else { error = 'Sharing stopped. Click Connect to share the tab again.'; render(); }
  };

  function listen(needQuiet) {
    live.record(needQuiet);
    waitingSince = performance.now();
    setTimeout(render, STUCK * 1000 + 100);
  }

  function cancel() {
    live?.close();
    live = null;
    game.quitToMenu();
  }

  function update() {
    if (!live || game.state !== 'link') return;
    const enough = live.ready && (live.seconds >= HEAD_START || live.ended);
    if (live.ended && !live.ready) error = 'That was too short to make notes from. Is the song paused?';
    if (enough && document.hasFocus()) return game.start(live.song);
    render();
  }

  function render() {
    if (!live || game.state !== 'link') return;
    const { chart } = live.song;
    const connected = player.connected;
    $('#link-title').textContent = chart.title;
    $('#link-steps').dataset.step = !connected ? 'connect' : !live.started ? 'play' : 'wait';
    const stuck = connected && !live.started && performance.now() - waitingSince > STUCK * 1000;
    $('#link-connect').classList.toggle('hidden', connected && !stuck);
    $('#link-connect').textContent = stuck ? 'Pick the tab again' : 'Connect';
    $('#link-fill').style.width = `${Math.min(100, (live.seconds / HEAD_START) * 100)}%`;
    $('#link-message').textContent = error
      || (!connected ? (player.leftOpen ? 'This song opened in a new window. Close the old one, or it keeps playing.' : '') : !live.started ? (stuck ? stuckHint(live.service === 'Spotify') : 'Waiting for the song to start…')
        : live.seconds < HEAD_START ? `Making notes… starts in ${Math.ceil(HEAD_START - live.seconds)} s`
          : document.hasFocus() ? 'Almost ready…' : 'Ready! Click here to start.');
  }

  return player;
}
