const express = require('express');
const {command, closeExpired} = require('./index.cjs');

const port = Number(process.env.PORT || 8787);
const origin = new URL(process.env.GAME_ORIGIN || 'https://grainsize.github.io').origin;
const projectorOrigins = new Set(['https://scikey-words.web.app', 'https://scikey-words.firebaseapp.com']);
const server = express();
server.disable('x-powered-by');

server.get('/healthz', (_request, response) => response.json({ok: true}));
server.use('/command', express.json({limit: '384kb'}), (request, response, next) => {
  if (request.headers.origin && request.headers.origin !== origin &&
      !(projectorOrigins.has(request.headers.origin) &&
        (request.method === 'OPTIONS' || request.body?.data?.action === 'projectorEntry'))) {
    response.sendStatus(403);
    return;
  }
  next();
}, command);

let sweeping = false;
const sweep = setInterval(async () => {
  if (sweeping) return;
  sweeping = true;
  try {
    await closeExpired.run();
  } catch (error) {
    console.error('Round cleanup failed:', error.code || error.name);
  } finally {
    sweeping = false;
  }
}, 60000);
sweep.unref();

server.listen(port, process.env.GAME_BIND_HOST || '0.0.0.0', () => console.log(`MATSCI game server listening on ${port}`));
