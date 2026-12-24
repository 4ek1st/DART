const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const project = path.resolve(__dirname, '..');
const executable = path.join(project, 'bin', 'Debug', 'net8.0-windows', 'DART.exe');

async function start(dataDirectory) {
  const child = spawn(executable, ['--server-only', '--data-dir', dataDirectory], {
    cwd: project, windowsHide: true, env: { ...process.env, DOTNET_ROLL_FORWARD: 'Major' }
  });
  let output = '';
  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`server startup: ${output}`)), 15000);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`exit ${code}: ${output}`)); });
    child.stdout.on('data', chunk => {
      output += chunk.toString();
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) { clearTimeout(timeout); resolve(match[0]); }
    });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
  });
  return { child, origin };
}

async function stop(server) {
  if (!server || server.child.exitCode !== null) return;
  const exited = new Promise(resolve => server.child.once('exit', resolve));
  server.child.kill();
  await exited;
}

function send(origin, route, { host, method = 'GET', body } = {}) {
  const address = new URL(origin);
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port: address.port, path: route, method, headers: {
      Host: host, Origin: `http://${host}`, ...(body ? { 'Content-Type': 'application/json' } : {}) } }, response => {
      response.resume(); response.once('end', () => resolve(response.statusCode));
    });
    request.once('error', reject); request.end(body);
  });
}

test('the local server answers only under its own address, never under a foreign host name', async () => {
  const build = spawnSync('dotnet', ['build', 'ArtCatalog.csproj', '-c', 'Debug', '-v:q'],
    { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'DART-local-server-'));
  let server;
  try {
    server = await start(directory);
    const { port } = new URL(server.origin), foreign = `rebound.example:${port}`, own = `127.0.0.1:${port}`;
    const favorite = JSON.stringify({ tag: 'neutral_study', favorite: true });
    for (const route of ['/', '/api/settings', '/api/profile-transfer/export', '/api/bookmarks', '/api/client-state']) {
      assert.equal(await send(server.origin, route, { host: foreign }), 400, route);
      assert.equal(await send(server.origin, route, { host: own }), 200, route);
    }
    assert.equal(await send(server.origin, '/api/favorite-tags', { host: foreign, method: 'POST', body: favorite }), 400);
    assert.deepEqual(await (await fetch(server.origin + '/api/favorite-tags')).json(), []);
    assert.equal(await send(server.origin, '/api/favorite-tags', { host: own, method: 'POST', body: favorite }), 200);
  } finally {
    await stop(server);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a profile above the shared 20 MB file limit is refused with that reason and stays untouched', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'DART-local-server-'));
  const library = path.join(directory, 'saved-works-v1.json');
  const tags = Array.from({ length: 1000 }, (_, index) => String(index).padEnd(200, 'n'));
  fs.writeFileSync(library, JSON.stringify({ schemaVersion: 1, bookmarks: [], likes: Array.from({ length: 110 }, (_, index) => ({
    key: `danbooru:${index + 1}`, source: 'danbooru', id: String(index + 1), title: 'Neutral study', tags,
    thumbnail: 'https://cdn.donmai.us/preview/study.jpg', images: ['https://cdn.donmai.us/study.jpg'] })) }));
  const before = fs.readFileSync(library);
  let server;
  try {
    server = await start(directory);
    const refused = await fetch(server.origin + '/api/profile-transfer/export');
    assert.equal(refused.status, 413);
    assert.equal((await refused.json()).detail, 'Profile file exceeds 20 MB.');
    assert.deepEqual(fs.readFileSync(library), before);
  } finally {
    await stop(server);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('content settings stay editable after a phone profile brought more than 100 excluded tags', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'DART-local-server-'));
  let server;
  try {
    server = await start(directory);
    const post = (route, value) => fetch(server.origin + route, { method: 'POST',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    const preferences = async () => (await fetch(server.origin + '/api/content-preferences')).json();
    const tags = (prefix, count) => Array.from({ length: count }, (_, index) => `${prefix}_${index}`);
    assert.equal((await post('/api/content-preferences', { ...await preferences(), excludedTags: tags('local', 60) })).status, 200);
    assert.equal((await post('/api/profile-transfer/import?applySettings=true', { format: 'dart-profile', version: 1,
      preferences: { excludedTags: tags('phone', 60) } })).status, 200);
    const merged = await preferences();
    assert.equal(merged.excludedTags.length, 120);
    const changed = await post('/api/content-preferences', { ...merged, hideViewedAndSaved: !merged.hideViewedAndSaved });
    assert.equal(changed.status, 200);
    assert.deepEqual(await preferences(), { ...merged, hideViewedAndSaved: !merged.hideViewedAndSaved });
    // The largest list an import can leave behind, in the longest accepted tags.
    const largest = Array.from({ length: 1000 }, (_, index) => String(index).padEnd(100, 'я'));
    assert.equal((await post('/api/content-preferences', { ...merged, excludedTags: largest })).status, 200);
    assert.equal((await post('/api/content-preferences', { ...merged, excludedTags: [...largest, 'one_more'] })).status, 400);
    assert.equal((await preferences()).excludedTags.length, 1000);
    const refused = await post('/api/profile-transfer/import?applySettings=true', { format: 'dart-profile', version: 1,
      preferences: { excludedTags: ['phone_1'] } });
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).detail, 'Too many merged content filters. Nothing was imported.');
  } finally {
    await stop(server);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
