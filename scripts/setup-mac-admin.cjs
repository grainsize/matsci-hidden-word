const {execFileSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const fs = require('node:fs');
const project = 'scikey-words';
const uid = process.env.MATSCI_ADMIN_UID;
const code = process.env.MATSCI_ADMIN_CODE;

async function setup() {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid || '')) throw Error('기존 교수자 UID가 필요합니다.');
  if (!/^\d{5}$/.test(code || '')) throw Error('코드는 숫자 5자리여야 합니다.');
  const token = execFileSync('gcloud', ['auth', 'application-default', 'print-access-token'], {encoding: 'utf8'}).trim();
  async function call(action, data) {
    const response = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts:${action}`, {
      method: 'POST',
      headers: {Authorization: `Bearer ${token}`, 'x-goog-user-project': project, 'Content-Type': 'application/json'},
      body: JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error?.message || 'Firebase 계정 설정 실패');
    return result;
  }
  const {users} = await call('lookup', {localId: [uid]});
  const account = users?.find(user => user.localId === uid);
  if (!account?.email || JSON.parse(account.customAttributes || '{}').admin !== true)
    throw Error('등록된 교수자 계정의 권한을 확인할 수 없습니다.');
  const password = randomBytes(32).toString('base64url');
  fs.mkdirSync('.firebase', {recursive: true, mode: 0o700});
  await call('update', {localId: uid, password});
  fs.writeFileSync('.firebase/mac-admin.json', JSON.stringify({code, email: account.email, password}), {mode: 0o600, flag: 'wx'});
}

setup().catch(error => { console.error(error.message); process.exitCode = 1; });
