const express = require('express');
const {command, closeExpired} = require('./index.cjs');

const port = Number(process.env.PORT || 8787);
const origin = new URL(process.env.GAME_ORIGIN || 'https://grainsize.github.io').origin;
const server = express();
server.disable('x-powered-by');

server.get('/healthz', (_request, response) => response.json({ok: true}));
server.use('/command', (request, response, next) => {
  if (request.headers.origin && request.headers.origin !== origin) {
    response.sendStatus(403);
    return;
  }
  next();
}, express.json({limit: '384kb'}), command);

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
