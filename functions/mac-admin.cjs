const express = require('express');
const {timingSafeEqual} = require('node:crypto');
const {homedir} = require('node:os');
const {join} = require('node:path');
const {readFileSync} = require('node:fs');

const address = '127.0.0.1:8788';
const origin = 'http://' + address;
const credentials = JSON.parse(readFileSync(join(__dirname, '../.firebase/mac-admin.json'), 'utf8'));
const app = express();
let failed = 0;
let blockedUntil = 0;

app.use((req, res, next) => {
  if (req.headers.host !== address || (req.headers.origin && req.headers.origin !== origin))
    return res.sendStatus(403);
  next();
});
app.post('/mac-admin-login', express.json({limit: '1kb'}), (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.headers.origin !== origin) return res.sendStatus(403);
  if (Date.now() < blockedUntil) return res.status(429).json({error: '잠시 후 다시 시도해 주세요.'});
  const code = req.body?.code;
  if (typeof code !== 'string' || !/^\d{5}$/.test(code) ||
      !timingSafeEqual(Buffer.from(code), Buffer.from(credentials.code))) {
    if (++failed >= 5) {
      failed = 0;
      blockedUntil = Date.now() + 60000;
    }
    return res.status(403).json({error: '교수자 코드가 맞지 않습니다.'});
  }
  failed = 0;
  res.json({email: credentials.email, password: credentials.password});
});
process.env.MATSCI_MAC_DOWNLOADS_ROSTER = join(homedir(), 'Downloads', 'materials_teams.json');
app.use('/command', express.json({limit: '384kb'}), require('./index.cjs').command);
app.use(express.static(join(__dirname, '../dist')));
app.listen(8788, '127.0.0.1', () => console.log(origin + '/#/display'));
