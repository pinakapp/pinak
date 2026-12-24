// Aufruf nach npm run build: node --test dev/upload-test.mjs
// Für HTTP-/DB-Tests TEST_DATABASE_URL setzen (Postgres-Zugang mit CREATEDB).
// Es wird ausschließlich eine eigene temporäre Datenbank angelegt und danach gelöscht.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, stop as stopBuild } from 'esbuild';
import { Client } from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, readdir, rm, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const bundled = await build({ entryPoints: [join(root, 'server/upload-limits.ts')], bundle: true, format: 'esm', platform: 'node', write: false });
stopBuild();
const { readUploadLimits } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
test('Standardwerte, leere Werte und konfigurierbare Grenzen', () => {
  assert.deepEqual(readUploadLimits({}), { maxFileBytes: 25 * 1024 ** 2, maxPerCard: 100 });
  assert.deepEqual(readUploadLimits({ UPLOAD_MAX_FILE_MB: ' ', UPLOAD_MAX_PER_CARD: '' }), readUploadLimits({}));
  assert.deepEqual(readUploadLimits({ UPLOAD_MAX_FILE_MB: ' 0.5 ', UPLOAD_MAX_PER_CARD: '2' }), { maxFileBytes: 524288, maxPerCard: 2 });
  assert.deepEqual(readUploadLimits({ UPLOAD_MAX_FILE_MB: '50', UPLOAD_MAX_PER_CARD: '200' }), { maxFileBytes: 50 * 1024 ** 2, maxPerCard: 200 });
});
test('Ungültige Werte einschließlich DB-Größenlimit ablehnen', () => {
  for (const value of ['0', '-1', 'NaN', 'Infinity', 'abc', '0,5', '0.00000001', '2048', '1e300']) {
    assert.throws(() => readUploadLimits({ UPLOAD_MAX_FILE_MB: value }), /UPLOAD_MAX_FILE_MB/);
  }
  for (const value of ['0', '-1', '1.5', 'NaN', 'Infinity', 'abc', '9007199254740992']) {
    assert.throws(() => readUploadLimits({ UPLOAD_MAX_PER_CARD: value }), /UPLOAD_MAX_PER_CARD/);
  }
  assert.equal(readUploadLimits({ UPLOAD_MAX_FILE_MB: String(2147483647 / 1024 ** 2) }).maxFileBytes, 2147483647);
});

test('Echte Upload-Routen: Sitzung, Schlüssel, Grenzen, Parallelität und Bereinigung', { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 }, async t => {
  const admin = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await admin.connect();
  const dbName = 'upload_test_' + randomUUID().replaceAll('-', '');
  const dbUrl = new URL(process.env.TEST_DATABASE_URL); dbUrl.pathname = '/' + dbName;
  const dir = await mkdtemp(join(tmpdir(), 'pinak-upload-test-'));
  let db, child, base;
  const sha = s => createHash('sha256').update(s).digest('hex');
  const session = randomUUID(), key = 'pk_' + 'x'.repeat(43);
  const auths = [{ cookie: 'pinak_sid=' + session, 'x-requested-with': 'pinak' }, { authorization: 'Bearer ' + key }];
  async function stop() {
    if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; }
    child = null;
  }
  async function start(file, count) {
    await stop();
    const portServer = createServer(); portServer.listen(0, '127.0.0.1'); await once(portServer, 'listening');
    const port = portServer.address().port; await new Promise(r => portServer.close(r));
    const log = await open(join(dir, 'server.log'), 'a');
    child = spawn(process.execPath, ['dist/server.js'], { cwd: root, stdio: ['ignore', log.fd, log.fd], env: {
      ...process.env, DATABASE_URL: String(dbUrl), BASE_URL: 'http://localhost:' + port, PORT: String(port),
      OIDC_ISSUER: 'https://localhost', OIDC_CLIENT_ID: 'test', OIDC_CLIENT_SECRET: 'test',
      SESSION_SECRET: 'upload-tests-only-not-a-real-secret', UPLOAD_DIR: dir,
      UPLOAD_MAX_FILE_MB: file ?? '', UPLOAD_MAX_PER_CARD: count ?? '', UPLOAD_MIN_FREE_MB: '0', UPLOAD_QUOTA_GB: '0',
      REVALIDATE_MINUTES: '720', TRUST_PROXY: 'false', RATE_LIMIT: '5000'
    } });
    await log.close(); base = 'http://127.0.0.1:' + port;
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error('Testserver beendet; Protokoll: ' + join(dir, 'server.log'));
      if (await fetch(base + '/healthz').then(r => r.ok).catch(() => false)) return;
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error('Testserver startet nicht');
  }
  const upload = async (card, bytes, auth) => {
    const form = new FormData(); form.append('file', new Blob([Buffer.alloc(bytes)]), 'test.bin');
    const r = await fetch(base + '/api/cards/' + card + '/attachments', { method: 'POST', headers: auth, body: form });
    return { status: r.status, body: await r.json() };
  };
  try {
    await admin.query(`CREATE DATABASE "${dbName}"`);
    await start('1', '2');
    db = new Client({ connectionString: String(dbUrl) }); await db.connect();
    const user = (await db.query("INSERT INTO users(sub,name,group_checked_at,group_ok_until) VALUES('upload-test','Upload-Test',now(),now()+interval '1 day') RETURNING id")).rows[0].id;
    await db.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')", [sha(session), user]);
    const project = (await db.query("INSERT INTO projects(name) VALUES('Test') RETURNING id")).rows[0].id;
    const board = (await db.query("INSERT INTO boards(name,project_id) VALUES('Test',$1) RETURNING id", [project])).rows[0].id;
    await db.query("INSERT INTO members(board_id,user_id,role) VALUES($1,$2,'editor')", [board, user]);
    await db.query("INSERT INTO api_keys(user_id,name,key_hash,prefix,project_id,can_delete,expires_at) VALUES($1,'Test',$2,'pk_x',$3,true,now()+interval '1 day')", [user, sha(key), project]);
    const list = (await db.query("INSERT INTO lists(board_id,name,pos) VALUES($1,'Test',0) RETURNING id", [board])).rows[0].id;
    const card = async () => (await db.query("INSERT INTO cards(list_id,title,pos) VALUES($1,'Test',0) RETURNING id", [list])).rows[0].id;
    await t.test('Sitzung liefert Limits; Schlüssel sieht weiterhin nur id und name', async () => {
      const me = await fetch(base + '/api/me', { headers: auths[0] }).then(r => r.json());
      assert.deepEqual(me.uploadLimits, { maxFileBytes: 1024 ** 2, maxPerCard: 2 });
      assert.deepEqual(Object.keys(await fetch(base + '/api/me', { headers: auths[1] }).then(r => r.json())).sort(), ['id', 'name']);
    });
    for (const [i, auth] of auths.entries()) await t.test(i ? 'Upload mit API-Schlüssel' : 'Upload mit Sitzung', async () => {
      const id = await card();
      const tooBig = await upload(id, 1024 ** 2 + 1, auth);
      assert.equal(tooBig.status, 413); assert.deepEqual([tooBig.body.code, tooBig.body.mb], ['file-too-large', 1]);
      assert.equal((await upload(id, 1024 ** 2, auth)).status, 200);
      assert.equal((await upload(id, 1, auth)).status, 200);
      const third = await upload(id, 1, auth);
      assert.equal(third.status, 400); assert.deepEqual([third.body.code, third.body.max], ['max-attachments', 2]);
    });
    await t.test('Zwei gleichzeitige Uploads auf den letzten Platz', async () => {
      const id = await card(); assert.equal((await upload(id, 1, auths[0])).status, 200);
      const results = await Promise.all(auths.map(auth => upload(id, 1024, auth)));
      assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
      assert.equal((await db.query('SELECT count(*)::int n FROM attachments WHERE card_id=$1', [id])).rows[0].n, 2);
      const files = (await readdir(dir)).filter(n => /^[a-f0-9-]{36}$/.test(n));
      assert.equal(files.length, (await db.query('SELECT count(*)::int n FROM attachments')).rows[0].n);
    });
    await t.test('Erhöhte Grenzen erlauben mehr als 25 MB und 100 Anhänge', async () => {
      await start('26', '101');
      const id = await card();
      // Bereits vorhandene Metadaten simulieren 100 Anhänge, ohne 100 Requests ins Rate-Limit zu schicken.
      await db.query("INSERT INTO attachments(id,card_id,name,mime,size,path) SELECT gen_random_uuid(),$1,'test','text/plain',0,$2 FROM generate_series(1,100)", [id, join(dir, 'fixture')]);
      assert.equal((await upload(id, 26 * 1024 ** 2, auths[1])).status, 200);
      assert.equal((await upload(id, 1, auths[0])).status, 400);
    });
    await t.test('Ungültige Upload-Konfiguration beendet den Server beim Start', () => {
      for (const [name, value] of [['UPLOAD_MAX_FILE_MB', '0'], ['UPLOAD_MAX_PER_CARD', '1.5']]) {
        const result = spawnSync(process.execPath, ['dist/server.js'], { cwd: root, encoding: 'utf8', timeout: 5000, env: {
          ...process.env, BASE_URL: 'http://localhost', OIDC_ISSUER: 'https://localhost',
          SESSION_SECRET: 'upload-tests-only-not-a-real-secret', UPLOAD_MAX_FILE_MB: '25', UPLOAD_MAX_PER_CARD: '100', [name]: value
        } });
        assert.equal(result.status, 1);
        assert.match(result.stderr, new RegExp('Konfigurationsfehler: ' + name));
      }
    });
    await t.test('Ohne neue ENV-Werte bleiben 25 MB und 100 Anhänge erhalten', async () => {
      await start();
      const me = await fetch(base + '/api/me', { headers: auths[0] }).then(r => r.json());
      assert.deepEqual(me.uploadLimits, { maxFileBytes: 25 * 1024 ** 2, maxPerCard: 100 });
    });
  } finally {
    await stop(); if (db) await db.end();
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`); await admin.end();
    await rm(dir, { recursive: true, force: true });
  }
});
