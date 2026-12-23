import { defineConfig } from 'vite';
import relay from './relay/spotify-length.js';

// The dev server does the Spotify length relay's job itself, so nothing has to be deployed to test.
const spotifyLength = {
  name: 'spotify-length',
  configureServer(server) {
    server.middlewares.use('/spotify-length', async (req, res) => {
      const answer = await relay.fetch(new Request(new URL(req.originalUrl, 'http://localhost')));
      res.statusCode = answer.status;
      answer.headers.forEach((value, name) => res.setHeader(name, value));
      res.end(await answer.text());
    });
  },
};

// GitHub Pages serves the game at https://kylersison.github.io/KYSYNC/,
// so built asset paths need that prefix (`npm run preview` uses it too).
// The dev server (`npm run dev`) still runs at the root.
export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? '/KYSYNC/' : '/',
  worker: { format: 'es' },
  plugins: [spotifyLength],
}));
