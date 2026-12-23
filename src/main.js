import './style.css';
import './results.css';
import { Game } from './game.js';
import { themes, applyTheme } from './themes.js';
import { initThemePanel } from './themePanel.js';
import { initLinkPlay } from './linkPlay.js';

// Colors first, so the canvas paper and the menus start out in your theme.
applyTheme(themes.current);

const game = new Game(document.querySelector('#game'));

// Theme changes: repaint the canvas paper (the menus follow through CSS variables).
themes.onChange(() => game.renderer.resize());
initThemePanel(game);
initLinkPlay(game);

// Handy for debugging in the browser console: kysync.judge, kysync.settings, ...
if (import.meta.env.DEV) window.kysync = game;
