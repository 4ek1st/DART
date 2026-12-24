const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const project = path.resolve(__dirname, '..');
const executable = path.join(project, 'bin', 'Debug', 'net8.0-windows', 'DART.exe');

async function startServer(dataDirectory, extraArgs = []) {
  const child = spawn(executable, ['--server-only', ...extraArgs], {
    cwd: project, env: { ...process.env, ARTCATALOG_TEST_DATA_DIR: dataDirectory,
      DOTNET_ROLL_FORWARD: 'Major' },
    windowsHide: true
  });
  let output = '';
  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('server did not start: ' + output)), 15000);
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('exit', code => { clearTimeout(timeout); reject(new Error(`server exited ${code}: ${output}`)); });
    child.stdout.on('data', chunk => {
      output += chunk.toString();
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) { clearTimeout(timeout); resolve(match[0]); }
    });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
  }).catch(error => { child.kill(); throw error; });
  return { child, origin };
}

async function stopServer(server) {
  if (!server || server.child.exitCode !== null) return;
  const exited = new Promise(resolve => server.child.once('exit', resolve));
  server.child.kill();
  await exited;
}

test('like and bookmark endpoints persist independently and require same-origin writes', async () => {
  const build = spawnSync('dotnet', ['build', 'ArtCatalog.csproj', '-c', 'Debug', '-v:q'],
    { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const directory = fs.mkdtempSync(path.join(project, 'test-data-saved-'));
  let server;
  const item = { key: 'danbooru:123', id: '123', source: 'danbooru', title: 'Fixture',
    thumbnail: 'https://cdn.donmai.us/preview/fixture.jpg', images: ['https://cdn.donmai.us/original/fixture.png'],
    imageRecords: [{ url: 'https://cdn.donmai.us/original/fixture.png', hash: 'a'.repeat(32) }] };
  try {
    server = await startServer(directory);
    const get = async name => (await fetch(server.origin + '/api/' + name)).json();
    const post = (name, value = item, origin = server.origin) => fetch(server.origin + '/api/' + name,
      { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    assert.equal((await post('likes', item, 'https://elsewhere.test')).status, 403);
    assert.equal((await post('likes', { ...item, source: 'retired' })).status, 400);
    assert.equal((await (await post('likes')).json()).saved, true);
    assert.deepEqual(await get('bookmarks'), []);
    assert.equal((await (await post('bookmarks')).json()).saved, true);
    assert.equal((await (await post('likes')).json()).saved, false);
    assert.equal((await get('bookmarks')).length, 1);
    assert.deepEqual(await get('likes'), []);
    assert.equal((await (await post('likes')).json()).saved, true);
    assert.equal((await (await post('bookmarks')).json()).saved, false);
    await stopServer(server);
    server = await startServer(directory);
    assert.deepEqual((await get('likes')).map(entry => entry.key), [item.key]);
    assert.deepEqual((await get('likes'))[0].imageRecords, item.imageRecords);
    assert.deepEqual(await get('bookmarks'), []);
  } finally {
    await stopServer(server);
    const resolved = fs.realpathSync(directory);
    assert.ok(resolved.startsWith(project + path.sep));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

test('an explicit profile directory wins over an inherited test profile', async () => {
  const first = fs.mkdtempSync(path.join(project, 'test-data-explicit-'));
  const inherited = fs.mkdtempSync(path.join(project, 'test-data-inherited-'));
  fs.writeFileSync(path.join(first, 'client-state-v4.json'), JSON.stringify({ marker: 'personal-profile' }));
  fs.writeFileSync(path.join(inherited, 'client-state-v4.json'), JSON.stringify({ marker: 'empty-test-profile' }));
  const supported = { source: 'danbooru', key: 'danbooru:1', title: 'Saved work', futureField: true };
  fs.writeFileSync(path.join(first, 'bookmarks-v4.json'), JSON.stringify([
    supported, { source: 'retired', key: 'retired:2' }]));
  fs.writeFileSync(path.join(first, 'follows.json'), JSON.stringify([
    { source: 'rule34', key: 'rule34::123', artistId: '123', name: 'Uploader', seenKeys: { all: ['rule34:1'] } },
    { source: 'retired', key: 'retired:creator', artistId: '123' }]));
  let server;
  try {
    const build = spawnSync('dotnet', ['build', 'ArtCatalog.csproj', '-c', 'Debug', '-v:q'],
      { cwd: project, encoding: 'utf8', windowsHide: true });
    assert.equal(build.status, 0, build.stdout + build.stderr);
    server = await startServer(inherited, ['--data-dir', first]);
    const response = await fetch(server.origin + '/api/client-state');
    assert.equal((await response.json()).marker, 'personal-profile');
    const likes = await (await fetch(server.origin + '/api/likes')).json();
    assert.deepEqual(likes.map(item => item.key), ['danbooru:1']);
    assert.deepEqual(await (await fetch(server.origin + '/api/bookmarks')).json(), []);
    const follows = await (await fetch(server.origin + '/api/follows')).json();
    assert.deepEqual(follows.map(follow => follow.key), ['rule34::123']);
    assert.deepEqual(follows[0].seenKeys.all, ['rule34:1']);
    assert.equal((await fetch(server.origin + '/api/search?sources=retired')).status, 400);
    assert.equal((await fetch(server.origin + '/api/detail?source=retired&id=1')).status, 400);
    assert.equal((await fetch(server.origin + '/api/profile?source=retired&artist=123')).status, 400);
    const state = { session: { activeIndex: 1, tabs: [
      { kind: 'detail', item: { source: 'retired', key: 'retired:2' } },
      { kind: 'detail', item: supported, scrollTop: 123 }] }, recent: [supported, { source: 'retired' }] };
    const savedState = await fetch(server.origin + '/api/client-state', { method: 'POST',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
    assert.equal(savedState.status, 200);
    const cleanedState = await (await fetch(server.origin + '/api/client-state')).json();
    assert.equal(cleanedState.session.tabs.length, 1);
    assert.equal(cleanedState.session.activeIndex, 0);
    assert.deepEqual(cleanedState.recent, [supported]);
    assert.deepEqual(cleanedState.session.tabs[0].item, supported);
    assert.equal(cleanedState.session.tabs[0].scrollTop, 123);
    const pairs = [['https://cdn.donmai.us/a.png', 'https://img4.gelbooru.com/a.png']];
    const saveClient = body => fetch(server.origin + '/api/client-state', { method: 'POST',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await saveClient({ ...cleanedState, mediaDuplicatePairs: pairs })).status, 200);
    assert.equal((await saveClient(cleanedState)).status, 200);
    assert.deepEqual((await (await fetch(server.origin + '/api/client-state')).json()).mediaDuplicatePairs, pairs,
      'a session save from an older window must retain verified duplicate evidence');
    const nextPairs = [['https://cdn.donmai.us/b.png', 'https://s.sankakucomplex.com/b.png']];
    assert.equal((await saveClient({ ...cleanedState, mediaDuplicatePairs: [...nextPairs, ['invalid', 'bad']] })).status, 200);
    assert.deepEqual((await (await fetch(server.origin + '/api/client-state')).json()).mediaDuplicatePairs, [...pairs, ...nextPairs]);
    await stopServer(server);
    server = await startServer(first);
    assert.deepEqual((await (await fetch(server.origin + '/api/client-state')).json()).mediaDuplicatePairs, [...pairs, ...nextPairs]);
  } finally {
    await stopServer(server);
    for (const directory of [first, inherited]) {
      const resolved = fs.realpathSync(directory);
      assert.ok(resolved.startsWith(project + path.sep));
      fs.rmSync(resolved, { recursive: true, force: true });
    }
  }
});

test('following an artist persists and viewing a rating records only shown works', async () => {
  const build = spawnSync('dotnet', ['build', 'ArtCatalog.csproj', '-c', 'Debug', '-v:q'],
    { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const dataDirectory = fs.mkdtempSync(path.join(project, 'test-data-'));
  let server;
  try {
    server = await startServer(dataDirectory);
    const getFollows = async () => {
      const response = await fetch(server.origin + '/api/follows');
      assert.equal(response.status, 200);
      return response.json();
    };
    const post = (url, body) => fetch(server.origin + url, {
      method: 'POST', headers: { Origin: server.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    assert.deepEqual(await getFollows(), []);
    assert.equal((await post('/api/follows', {
      source: 'invalid', artistId: 'artist', name: 'Artist'
    })).status, 400);
    assert.equal((await post('/api/follows', {
      source: 'danbooru', artistId: 'artist', name: '   '
    })).status, 400);
    const follow = { source: 'danbooru', artistId: 'some_artist', name: 'Some Artist' };
    assert.equal((await post('/api/follows', follow)).status, 200);
    const saved = await getFollows();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].key, 'danbooru::some_artist');
    assert.equal(saved[0].seenAt.general, saved[0].followedAt);
    assert.equal((await post('/api/follows/gelbooru-tag', {
      key: saved[0].key, tag: 'another_artist_(circle)'
    })).status, 200);
    assert.equal((await getFollows())[0].gelbooruTag, 'another_artist_(circle)');
    assert.equal((await post('/api/follows/gelbooru-tag', {
      key: saved[0].key, tag: 'user:someone_else'
    })).status, 400);
    assert.equal((await post('/api/follows/gelbooru-tag', {
      key: 'danbooru::missing', tag: 'valid_tag'
    })).status, 404);
    assert.equal((await getFollows()).length, 1);
    assert.equal((await post('/api/follows/seen', {
      keys: [saved[0].key], rating: 'general',
      workKeys: { [saved[0].key]: ['danbooru:123'] }
    })).status, 200);
    const viewed = (await getFollows())[0];
    assert.equal(viewed.seenAt.general, saved[0].seenAt.general);
    assert.equal(viewed.seenAt.explicit, saved[0].seenAt.explicit);
    assert.deepEqual(viewed.seenKeys.general, ['danbooru:123']);
    assert.equal(viewed.seenKeys.explicit, undefined);
    await stopServer(server);
    server = await startServer(dataDirectory);
    assert.deepEqual((await getFollows())[0].seenKeys.general, ['danbooru:123']);
    assert.equal((await getFollows())[0].gelbooruTag, 'another_artist_(circle)');
    fs.writeFileSync(path.join(dataDirectory, 'follows.json'), '{ damaged');
    fs.writeFileSync(path.join(dataDirectory, 'follows.json.bak'), '{ damaged');
    assert.deepEqual(await getFollows(), []);
    assert.ok(fs.readdirSync(dataDirectory).some(name => name.startsWith('follows.json.corrupt-')));
    assert.equal((await post('/api/follows', follow)).status, 200);
    assert.equal((await getFollows()).length, 1);
  } finally {
    await stopServer(server);
    const resolved = fs.realpathSync(dataDirectory);
    assert.ok(resolved.startsWith(project + path.sep));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

test('artists whose catalog tag contains punctuation can be followed; an export names what the phone app cannot read', async () => {
  const directory = fs.mkdtempSync(path.join(project, 'test-data-punctuation-'));
  let server;
  try {
    server = await startServer(directory);
    const follow = artistId => fetch(server.origin + '/api/follows', { method: 'POST',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'danbooru', artistId, name: 'Neutral Artist' }) });
    const names = ['neutral+co', 'neutral!', "o'neutral", 'neutral&co', 'neutral/co', 'neutral@co'];
    for (const name of names) assert.equal((await follow(name)).status, 200, name);
    // These characters change the meaning of a catalog query.
    for (const name of ['user:someone_else', 'neutral*', '~neutral', 'neutral\tco'])
      assert.equal((await follow(name)).status, 400, name);
    const saved = await (await fetch(server.origin + '/api/follows')).json();
    assert.deepEqual(saved.map(entry => entry.artistId).sort(), [...names].sort());
    const exported = await fetch(server.origin + '/api/profile-transfer/export');
    assert.equal(exported.status, 200);
    // Android up to 0.1.16 refuses the whole file over one of these names.
    assert.deepEqual((await exported.json()).follows, []);
    assert.deepEqual(JSON.parse(exported.headers.get('X-DART-Export-Skipped')), { unreadable: { follows: names.length }, overLimit: {} });
    assert.equal((await follow('neutral_artist')).status, 200);
    const plain = await (await fetch(server.origin + '/api/profile-transfer/export')).json();
    assert.deepEqual(plain.follows.map(entry => entry.artistId), ['neutral_artist']);
  } finally {
    await stopServer(server);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('following preview cache survives a restart without changing follows or other ratings', async () => {
  const build = spawnSync('dotnet', ['build', 'ArtCatalog.csproj', '-c', 'Debug', '-v:q'],
    { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const dataDirectory = fs.mkdtempSync(path.join(project, 'test-data-follow-cache-'));
  let server;
  try {
    server = await startServer(dataDirectory);
    const post = (rating, groups, origin = server.origin) => fetch(server.origin +
      `/api/follows/cache?rating=${rating}`, { method: 'POST', headers: {
        Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ groups }) });
    const follow = { source: 'danbooru', artistId: 'cache_artist', name: 'Cache Artist' };
    assert.equal((await fetch(server.origin + '/api/follows', { method: 'POST', headers: {
      Origin: server.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(follow) })).status, 200);
    const saved = (await (await fetch(server.origin + '/api/follows')).json())[0];
    const work = { key: 'danbooru:7', id: '7', source: 'danbooru', title: 'Preview',
      thumbnail: 'https://cdn.donmai.us/preview/7.jpg' };
    const groups = [{ key: saved.key, items: [work, { ...work, source: 'retired' }] }];
    assert.equal((await post('general', groups, 'https://elsewhere.test')).status, 403);
    assert.equal((await post('unknown', groups)).status, 400);
    assert.equal((await post('general', groups)).status, 200);
    const get = rating => fetch(server.origin + `/api/follows/cache?rating=${rating}`)
      .then(response => response.json());
    assert.deepEqual((await get('general')).groups[0].items.map(item => item.key), [work.key]);
    assert.deepEqual((await get('explicit')).groups, []);
    await stopServer(server);
    server = await startServer(dataDirectory);
    assert.deepEqual((await get('general')).groups[0].items.map(item => item.key), [work.key]);
    assert.equal((await (await fetch(server.origin + '/api/follows')).json()).length, 1);
  } finally {
    await stopServer(server);
    const resolved = fs.realpathSync(dataDirectory);
    assert.ok(resolved.startsWith(project + path.sep));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

test('content preferences save separately from API credentials and survive a restart', async () => {
  const curation = { enabled: false, popularity: true, personal: true, freshness: true, resolution: true };
  const build = spawnSync('dotnet', ['build', 'ArtCatalog.csproj', '-c', 'Debug', '-v:q'],
    { cwd: project, encoding: 'utf8', windowsHide: true });
  assert.equal(build.status, 0, build.stdout + build.stderr);
  const dataDirectory = fs.mkdtempSync(path.join(project, 'test-data-'));
  let server;
  try {
    server = await startServer(dataDirectory);
    const get = async () => {
      const response = await fetch(server.origin + '/api/content-preferences');
      assert.equal(response.status, 200);
      return response.json();
    };
    const post = (body, origin = server.origin) => fetch(server.origin + '/api/content-preferences', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    assert.deepEqual(await get(), { language: 'en', aiMode: 'all', hideFurry: false, excludedTags: [], hiddenAuthors: [],
      attributionPriority: 'creator', hideViewedAndSaved: false, hideFollowedArtists: false, curation });
    assert.equal((await post({ aiMode: 'generated-and-assisted',
      excludedTags: ['latex', 'ai_art'] }, 'https://other.example')).status, 403);
    assert.equal((await post({ aiMode: 'invalid', excludedTags: [] })).status, 400);
    assert.equal((await post({ aiMode: 'all', hideFurry: 'false', excludedTags: [] })).status, 400);
    assert.equal((await post({ aiMode: 'all', hideFollowedArtists: 'false', excludedTags: [] })).status, 400);
    assert.equal((await post({ aiMode: 'generated', excludedTags: ['a'.repeat(101)] })).status, 400);
    assert.deepEqual(await get(), { language: 'en', aiMode: 'all', hideFurry: false, excludedTags: [], hiddenAuthors: [],
      attributionPriority: 'creator', hideViewedAndSaved: false, hideFollowedArtists: false, curation });
    assert.equal((await post({ aiMode: 'generated-and-assisted',
      excludedTags: ['latex', 'ai_art'] })).status, 200);
    assert.deepEqual(await get(), { language: 'en', aiMode: 'generated-and-assisted', hideFurry: false, hiddenAuthors: [],
      excludedTags: ['latex', 'ai_art'], attributionPriority: 'creator',
      hideViewedAndSaved: false, hideFollowedArtists: false, curation });
    assert.ok(fs.existsSync(path.join(dataDirectory, 'content-preferences.json')));
    assert.equal(fs.existsSync(path.join(dataDirectory, 'settings.bin')), false);
    await stopServer(server);
    server = await startServer(dataDirectory);
    assert.deepEqual(await get(), { language: 'en', aiMode: 'generated-and-assisted', hideFurry: false, hiddenAuthors: [],
      excludedTags: ['latex', 'ai_art'], attributionPriority: 'creator',
      hideViewedAndSaved: false, hideFollowedArtists: false, curation });
    const beforeFollowedHidden = await get();
    assert.equal((await post({ ...beforeFollowedHidden, hideFollowedArtists: true })).status, 200);
    await stopServer(server);
    server = await startServer(dataDirectory);
    assert.deepEqual(await get(), { ...beforeFollowedHidden, hideFollowedArtists: true });
    const { hideFollowedArtists, ...legacyWithoutFollowedPreference } = await get();
    assert.equal((await post(legacyWithoutFollowedPreference)).status, 200);
    assert.equal((await get()).hideFollowedArtists, true,
      'an older preferences form must preserve followed-artist hiding');
    assert.equal((await post({ ...beforeFollowedHidden, hideFollowedArtists: false })).status, 200);
    assert.deepEqual(await get(), beforeFollowedHidden);
    assert.equal((await post({ aiMode: 'generated-and-assisted',
      excludedTags: ['latex', 'ai_art'], attributionPriority: 'creator',
      hideViewedAndSaved: true, hideFurry: true })).status, 200);
    assert.equal((await get()).hideViewedAndSaved, true);
    assert.equal((await get()).hideFurry, true);
    const curate = (body, origin = server.origin) => fetch(server.origin + '/api/curation-preferences', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal((await curate({ enabled: true }, 'https://other.example')).status, 403);
    assert.equal((await curate({ enabled: 'true' })).status, 400);
    assert.equal((await curate({})).status, 400);
    const beforeCuration = await get();
    assert.equal((await curate({ enabled: true, resolution: false })).status, 200);
    assert.deepEqual(await get(), { ...beforeCuration, curation: { ...curation, enabled: true, resolution: false } });
    await stopServer(server);
    server = await startServer(dataDirectory);
    assert.deepEqual(await get(), { ...beforeCuration, curation: { ...curation, enabled: true, resolution: false } });
    for (const language of ['de', 'ru', 'en']) {
      const previous = await get();
      assert.equal((await post({ ...previous, language })).status, 200);
      assert.deepEqual(await get(), { ...previous, language });
      await stopServer(server);
      server = await startServer(dataDirectory);
      assert.deepEqual(await get(), { ...previous, language });
    }
    const savedPreferences = await get();
    const { hideFurry, ...olderPreferences } = savedPreferences;
    assert.equal((await post(olderPreferences)).status, 200);
    assert.deepEqual(await get(), savedPreferences,
      'an older preferences form must not turn off the furry filter');
    const hiddenPost = (body, origin = server.origin) => fetch(server.origin + '/api/hidden-authors', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const artist = { source: 'artist', artistId: 'Sample Artist', name: 'Sample artist' };
    const uploader = { source: 'sankaku', artistId: '42', name: 'Uploader' };
    assert.equal((await hiddenPost({ author: artist, hidden: true }, 'https://other.example')).status, 403);
    for (const body of [null, {}, { author: artist }, { author: { ...artist, source: 'retired' }, hidden: true },
      { author: { ...artist, artistId: ' ' }, hidden: true },
      { author: { ...artist, artistId: 'a'.repeat(101) }, hidden: true },
      { author: { ...artist, name: '\u0000' }, hidden: true }])
      assert.equal((await hiddenPost(body)).status, 400);
    const hiddenResponses = await Promise.all([artist, uploader].map(author => hiddenPost({ author, hidden: true })));
    assert(hiddenResponses.every(response => response.status === 200));
    assert.equal((await hiddenPost({ author: { ...artist, artistId: 'SAMPLE_ARTIST' }, hidden: true })).status, 200);
    const hidden = (await get()).hiddenAuthors.sort((a, b) => a.source.localeCompare(b.source));
    assert.deepEqual(hidden, [{ ...artist, artistId: 'sample_artist' }, uploader]);
    assert.equal((await post({ ...savedPreferences, language: 'de' })).status, 200);
    assert.deepEqual((await get()).hiddenAuthors.sort((a, b) => a.source.localeCompare(b.source)), hidden,
      'an older preferences form must not reset the hidden author list');
    await stopServer(server);
    server = await startServer(dataDirectory);
    assert.deepEqual((await get()).hiddenAuthors.sort((a, b) => a.source.localeCompare(b.source)), hidden);
    assert.equal((await hiddenPost({ author: artist, hidden: false })).status, 200);
    assert.deepEqual(await get(), { ...savedPreferences, language: 'de', hiddenAuthors: [uploader] });
    assert.equal((await hiddenPost({ author: uploader, hidden: false })).status, 200);
    assert.deepEqual((await get()).hiddenAuthors, []);
    const viewedUrl = server.origin + '/api/viewed-identities';
    const saveViewed = (origin, tokens) => fetch(viewedUrl, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(tokens)
    });
    assert.equal((await saveViewed('https://other.example', ['key:danbooru:12'])).status, 403);
    assert.equal((await saveViewed(server.origin, ['original:unrecognized'])).status, 400);
    const savedViewed = await saveViewed(server.origin, ['key:danbooru:12',
      'hash:' + 'a'.repeat(32), 'original:x-status:123456789',
      'original:discord-attachment:1333763634647531541:1550829244970704996',
      'original:deviantart-art:900001']);
    assert.equal(savedViewed.status, 200);
    assert.deepEqual(await savedViewed.json(), { saved: 5 });
    await stopServer(server);
    server = await startServer(dataDirectory);
    assert.equal((await get()).hideViewedAndSaved, true);
    assert.equal((await get()).hideFurry, true);
    const beforeFurryDisabled = await get();
    assert.equal((await post({ ...beforeFurryDisabled, hideFurry: false })).status, 200);
    await stopServer(server);
    server = await startServer(dataDirectory);
    assert.deepEqual(await get(), { ...beforeFurryDisabled, hideFurry: false });
    const viewedResponse = await fetch(server.origin + '/api/viewed-identities');
    assert.equal(viewedResponse.status, 200);
    assert.deepEqual(await viewedResponse.json(), ['key:danbooru:12',
      'hash:' + 'a'.repeat(32), 'original:x-status:123456789',
      'original:discord-attachment:1333763634647531541:1550829244970704996',
      'original:deviantart-art:900001']);
    const readFavorites = async () => {
      const response = await fetch(server.origin + '/api/favorite-tags');
      assert.equal(response.status, 200);
      return response.json();
    };
    const setFavorite = (tag, favorite, origin = server.origin) =>
      fetch(server.origin + '/api/favorite-tags', { method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag, favorite }) });
    assert.deepEqual(await readFavorites(), []);
    assert.equal((await setFavorite('sexual_coaching', true, 'https://other.example')).status, 403);
    assert.equal((await setFavorite('sexual coaching', true)).status, 400);
    assert.equal((await setFavorite('sexual_coaching', true)).status, 200);
    assert.deepEqual(await readFavorites(), ['sexual_coaching']);
    await stopServer(server);
    server = await startServer(dataDirectory);
    assert.deepEqual(await readFavorites(), ['sexual_coaching']);
    assert.equal((await setFavorite('sexual_coaching', false)).status, 200);
    assert.deepEqual(await readFavorites(), []);
  } finally {
    await stopServer(server);
    const resolved = fs.realpathSync(dataDirectory);
    assert.ok(resolved.startsWith(project + path.sep));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

test('client state accepts full metadata sessions through 16 MiB and preserves them after rejected writes', async () => {
  // The publisher runs the build tests above before this capacity regression.
  const logic = require('../wwwroot/catalog-logic.js');
  const http = require('node:http');
  const crypto = require('node:crypto');
  const limit = 16 * 1024 * 1024;
  const dataDirectory = fs.mkdtempSync(path.join(project, 'test-data-client-capacity-'));
  let server;
  const tabs = Array.from({ length: 9 }, (_, tab) => {
    const hash = (tab + 1).toString(16).padStart(32, '0');
    const members = Array.from({ length: 40 }, (_, index) => {
      const id = String(10000 + tab * 100 + index);
      const url = `https://cdn.donmai.us/original/${hash}.png`;
      return { source: 'danbooru', key: 'danbooru:' + id, id, title: 'Synthetic artwork ' + id,
        creatorTag: 'capacity_fixture_artist', creatorName: 'Capacity fixture', rating: 'g',
        thumbnail: `https://cdn.donmai.us/preview/${hash}.jpg`, images: [url],
        imageRecords: [{ url, hash }], contentHash: hash,
        tags: Array.from({ length: 90 }, (_, tag) => `synthetic_metadata_tag_${String(tag).padStart(4, '0')}_detail`),
        published: '2026-01-01T00:00:00Z' };
    });
    const grouped = logic.groupWorks(members);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].groupMembers.length, 40);
    return { kind: 'detail', title: 'Capacity group ' + tab, item: grouped[0],
      selectedSources: ['danbooru', 'gelbooru', 'rule34', 'sankaku'], rating: 'general',
      sort: 'recent', feed: 'illustrations', pinned: true, preview: false, scrollTop: 123 };
  });
  const state = { marker: 'full-metadata-capacity', session: { tabs, activeIndex: 8, savedWorksVersion: 1 }, recent: [] };
  const metadataBody = JSON.stringify(state);
  const expectedSession = JSON.parse(metadataBody).session;
  assert.ok(Buffer.byteLength(metadataBody) > 1_200_000 && Buffer.byteLength(metadataBody) < 2_000_000);
  try {
    server = await startServer(dataDirectory);
    const read = async () => {
      const response = await fetch(server.origin + '/api/client-state');
      assert.equal(response.status, 200);
      return response.text();
    };
    const post = (body, origin = server.origin) => fetch(server.origin + '/api/client-state', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body
    });
    const postChunked = body => new Promise((resolve, reject) => {
      const request = http.request(server.origin + '/api/client-state', { method: 'POST', headers: {
        Origin: server.origin, 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked'
      } }, response => { response.resume(); response.once('end', () => resolve(response.statusCode)); });
      request.once('error', reject);
      request.setTimeout(15000, () => request.destroy(new Error('Chunked client-state request timed out')));
      request.end(body);
    });
    assert.equal((await post(metadataBody)).status, 200, 'Full group metadata must not make an ordinary session unsavable');
    const restored = JSON.parse(await read());
    assert.deepEqual(restored.session, expectedSession, 'Keep every group member, tag, image record and tab position');

    const atLimit = { ...state, capacityPadding: '' };
    atLimit.capacityPadding = 'x'.repeat(limit - Buffer.byteLength(JSON.stringify(atLimit)));
    const boundaryBody = JSON.stringify(atLimit);
    assert.equal(Buffer.byteLength(boundaryBody), limit);
    assert.equal((await post(boundaryBody)).status, 200, 'The complete 16 MiB boundary remains supported');
    const boundaryState = JSON.parse(await read());
    assert.equal(boundaryState.capacityPadding.length, atLimit.capacityPadding.length, 'Do not silently truncate compatible fields');
    assert.deepEqual(boundaryState.session, expectedSession);
    const digest = text => crypto.createHash('sha256').update(text).digest('hex');
    const savedDigest = digest(await read());
    assert.equal((await post('{}', 'https://elsewhere.test')).status, 403);
    for (const invalid of ['{"session":', '[]', 'null']) {
      assert.equal((await post(invalid)).status, 400);
      assert.equal(digest(await read()), savedDigest, 'Malformed input must retain the prior complete state');
    }
    const oversized = JSON.stringify({ marker: 'must-not-replace-state', unicode: 'é'.repeat(limit / 2) });
    assert.ok(oversized.length < limit && Buffer.byteLength(oversized) > limit,
      'Exercise the byte limit independently of UTF-16 string length');
    assert.equal((await post(oversized)).status, 413);
    assert.equal(await postChunked(oversized), 413, 'Enforce the byte limit when Content-Length is absent');
    assert.equal(digest(await read()), savedDigest, 'Oversized requests must retain the prior complete state');
    await stopServer(server);
    server = await startServer(dataDirectory);
    assert.equal(digest(await read()), savedDigest, 'The full state must also survive a native server restart');
  } finally {
    await stopServer(server);
    const resolved = fs.realpathSync(dataDirectory);
    assert.ok(resolved.startsWith(project + path.sep));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

test('Q/NSFW cache partitions and viewer choices survive a native profile restart', async () => {
  const directory = fs.mkdtempSync(path.join(project, 'test-data-rating-options-'));
  let server;
  try {
    server = await startServer(directory);
    const post = (route, body) => fetch(server.origin + route, { method: 'POST',
      headers: { Origin: server.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    for (const rating of ['explicit', 'questionable', 'explicit-only']) {
      assert.equal((await post(`/api/follows/cache?rating=${rating}`, { groups: [] })).status, 200);
      const cached = await fetch(server.origin + `/api/follows/cache?rating=${rating}`);
      assert.equal(cached.status, 200);
      assert.ok((await cached.json()).savedAt);
    }
    const none = await fetch(server.origin + '/api/search?rating=none&sources=danbooru,gelbooru,rule34,sankaku');
    assert.equal(none.status, 200);
    assert.deepEqual((await none.json()).hasMoreSources, []);
    const viewerPreferences = { nsfwRatings: { q: false, e: true }, videoSound: true };
    assert.equal((await post('/api/client-state', { session: { savedWorksVersion: 1,
      tabs: [{ kind: 'search', rating: 'explicit' }], activeIndex: 0, viewerPreferences } })).status, 200);
    await stopServer(server); server = await startServer(directory);
    const state = await (await fetch(server.origin + '/api/client-state')).json();
    assert.deepEqual(state.session.viewerPreferences, viewerPreferences);
    for (const rating of ['explicit', 'questionable', 'explicit-only'])
      assert.ok((await (await fetch(server.origin + `/api/follows/cache?rating=${rating}`)).json()).savedAt);
  } finally {
    await stopServer(server);
    const resolved = fs.realpathSync(directory);
    assert.ok(resolved.startsWith(project + path.sep) && path.basename(resolved).startsWith('test-data-rating-options-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});
