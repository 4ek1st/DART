(function(root) {
  'use strict';
  let worker, sequence = 0, profileSequence = 0, followSequence = 0, profile = null;
  const jobs = new Map(), groupedReplies = new Map(), savedInputs = new Map();
  const followOwners = new WeakMap(), followReplies = new Map(), followInputs = new Map();
  const groupingRevision = items => root.CatalogLogic?.groupingRevision?.(items) || 0;
  const profileRevision = items => root.CatalogLogic?.recommendationInputVersion?.(items) ?? groupingRevision(items);
  const cacheKey = value => typeof value === 'string' && value.length > 0 && value.length <= 80 ? value : '';
  function fields(item) {
    const result = [];
    for (const key of Object.keys(item || {})) {
      const value = item[key];
      result.push(key, value, Array.isArray(value) ? value.length : -1);
    }
    return result;
  }
  function unchanged(entry) {
    if (entry.inputRevision !== groupingRevision(entry.input) || entry.value.length !== entry.rows.length) return false;
    return entry.value.every((item, index) => {
      if (item !== entry.rows[index]) return false;
      const keys = Object.keys(item || {}), previous = entry.fields[index];
      if (keys.length * 3 !== previous.length) return false;
      for (let position = 0; position < keys.length; position++) {
        const key = keys[position], value = item[key], offset = position * 3;
        if (key !== previous[offset] || !Object.is(value, previous[offset + 1]) ||
            (Array.isArray(value) ? value.length : -1) !== previous[offset + 2]) return false;
      }
      return true;
    });
  }
  function remember(job, value, reusedPrefix) {
    const { cache, key, id, input, inputRevision, base, follow } = job;
    if (cache.get(key)?.id > id) return;
    const rows = [...(follow ? value.items : value)];
    let rowFields;
    if (!follow) {
      rowFields = new Array(rows.length);
      for (const [position, index] of reusedPrefix || []) rowFields[position] = base.fields[index];
      for (let index = 0; index < rows.length; index++) rowFields[index] ||= fields(rows[index]);
    }
    cache.delete(key);
    // Keep an independent order of the real UI rows. Following intentionally
    // preserves their locally learned metadata when the provider row matches.
    cache.set(key, follow ? { id, rows } : { id, input, inputRevision, value, rows, fields: rowFields });
    while (cache.size > 4) cache.delete(cache.keys().next().value);
  }
  function forget(job) {
    const current = job.key && job.cache.get(job.key);
    if (current && current.id <= job.id && (!job.base || current.id === job.base.id)) job.cache.delete(job.key);
    if (job.profileId !== undefined && profile?.id === job.profileId) profile = null;
    if (job.follow) followInputs.delete(job.key);
  }
  const followValues = follow => [follow, follow?.followedAt, follow?.seenAt, follow?.seenKeys];
  // Provider pages settle one author at a time. Send that author's new records
  // against the input which this worker already holds, not the whole feed.
  function followInput(key, id, groups) {
    const previous = followInputs.get(key);
    const known = new Map((previous?.groups || []).map((entry, index) => [entry.group, index]));
    const message = { key, id, ...(previous ? { base: previous.id } : {}), groups: groups.map(group => {
      const from = known.get(group), entry = previous?.groups[from];
      const values = followValues(group.follow);
      return { ...(entry ? { from } : {}), ...(entry?.follow.every((value, index) => value === values[index]) ? {} : { follow: group.follow }),
        patch: entry && root.CatalogLogic.listPatch(entry.items, group.items) || (group.items.length ? [{ items: group.items }] : []) };
    }) };
    return { message, sent: { id, groups: groups.map(group => ({ group, follow: followValues(group.follow), items: root.CatalogLogic.listSnapshot(group.items) })) } };
  }
  function hydrate(data, job) {
    const value = data.value, rows = job.follow ? value?.items : value;
    if (data.reusedPrefix !== undefined) {
      if (!job.key || !job.base || data.groupingCacheKey !== job.key || data.baseReplyId !== job.base.id ||
          !Array.isArray(rows) || !Array.isArray(data.reusedPrefix) || !job.follow && !unchanged(job.base))
        throw new Error('Catalog worker grouping base changed');
      const positions = new Set();
      for (const pair of data.reusedPrefix) {
        if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Invalid catalog worker grouping reference');
        const [position, index] = pair;
        if (!Number.isInteger(position) || !Number.isInteger(index) || position < 0 || position >= rows.length ||
            index < 0 || index >= job.base.rows.length || positions.has(position) || rows[position] !== null)
          throw new Error('Invalid catalog worker grouping reference');
        positions.add(position); rows[position] = job.base.rows[index];
      }
    }
    if (job.key) {
      if (!Array.isArray(rows) || job.follow && Object.prototype.toString.call(value.newKeys) !== '[object Set]')
        throw new Error('Invalid catalog worker grouping result');
      const keys = new Set();
      for (const item of rows) {
        if (!item || typeof item !== 'object' || typeof item.key !== 'string' || keys.has(item.key))
          throw new Error('Invalid catalog worker grouping result');
        keys.add(item.key);
      }
    }
    return value;
  }
  async function run(operation, args, fallback, options = {}) {
    if (typeof Worker !== 'function' || worker === false) return fallback();
    try {
      if (!worker) {
        worker = new Worker('/catalog-worker.js');
        const fail = () => {
          worker?.terminate(); worker = false; profile = null; groupedReplies.clear(); followReplies.clear(); followInputs.clear(); savedInputs.clear();
          for (const job of jobs.values()) job.reject(new Error('Catalog worker unavailable'));
          jobs.clear();
        };
        worker.addEventListener('message', ({ data }) => {
          const job = jobs.get(data.id);
          if (!job) return;
          if (data.part) { (job.parts ||= []).push(data); return; }
          jobs.delete(data.id);
          try {
            if (data.error) throw new Error(data.error);
            if (data.parts !== undefined) {
              if (job.parts?.length !== data.parts) throw new Error('Incomplete catalog worker result');
              data.value = job.parts.flatMap(entry => entry.part);
              if (data.groupingEvidence) data.groupingEvidence.rows = job.parts.flatMap(entry => entry.evidence);
            }
            const value = hydrate(data, job);
            const evidenceItems = Array.isArray(value) ? value : value?.items;
            if (data.groupingEvidence && Array.isArray(evidenceItems) && root.CatalogLogic?.restoreGroupingEvidence) {
              const reused = new Set((data.reusedPrefix || []).map(pair => pair[0]));
              // Following keeps locally learned metadata on unchanged rows.
              // Its payload contains evidence only for complete replacement rows.
              if (job.follow)
                root.CatalogLogic.restoreGroupingEvidence(evidenceItems.filter((_, index) => !reused.has(index)), data.groupingEvidence);
              else root.CatalogLogic.restoreGroupingEvidence(evidenceItems, data.groupingEvidence, reused);
            }
            if (job.key) remember(job, value, data.reusedPrefix);
            job.resolve(value);
          } catch (error) { forget(job); job.reject(error); }
        });
        worker.addEventListener('error', event => { event.preventDefault(); fail(); });
        worker.addEventListener('messageerror', fail);
      }
      const owner = operation === 'followFeed' && options.followOwner;
      if (owner && !followOwners.has(owner)) followOwners.set(owner, String(++followSequence));
      const follow = !!owner;
      const cache = follow ? followReplies : groupedReplies;
      const key = follow ? followOwners.get(owner) : operation === 'groupWorks' ? cacheKey(options.cacheKey) : '';
      for (let attempt = 0; attempt < 2; attempt++) {
        const id = ++sequence, candidate = key && cache.get(key);
        const base = !attempt && candidate &&
          (follow || candidate.input === options.previousInput && unchanged(candidate)) ? candidate : null;
        if (base) { cache.delete(key); cache.set(key, base); }
        const message = { id, operation, args, ...(key ? { groupingCacheKey: key } : {}),
          ...(base ? { baseReplyId: base.id } : {}) };
        let reusedProfile = false, input;
        // The bytes of a library are handed over once. Its grouping goes on
        // with what the worker read from them, unless the caller changed it.
        const saved = operation === 'savedEvidence' ? cacheKey(options.cacheKey) : '';
        if (saved) { message.savedKey = saved; savedInputs.set(saved, id); }
        else if (key && !follow) {
          if (!attempt && options.savedInput && savedInputs.has(key)) { message.savedInput = savedInputs.get(key); message.args = [null, ...args.slice(1)]; }
          savedInputs.delete(key);
        }
        if (follow && root.CatalogLogic?.listPatch && Array.isArray(args[0])) {
          if (attempt) followInputs.delete(key);
          input = followInput(key, id, args[0]);
          message.followInput = input.message; message.args = [null, ...args.slice(1)];
        }
        if (operation === 'workAnalysis' && Array.isArray(args[0])) {
          const items = args[0], revision = profileRevision(items);
          reusedProfile = !attempt && profile?.items === items && profile.length === items.length && profile.revision === revision;
          const profileId = reusedProfile ? profile.id : ++profileSequence;
          const patch = !attempt && !reusedProfile && root.CatalogLogic?.listPatch?.(profile?.rows, items);
          if (patch) { message.profilePatch = patch; message.baseProfileId = profile.id; }
          if (!reusedProfile) profile = { id: profileId, items, length: items.length, revision, rows: root.CatalogLogic?.listSnapshot?.(items) };
          message.profileId = profileId;
          if (reusedProfile || patch) message.args = [null, ...args.slice(1)];
          reusedProfile ||= !!patch;
        }
        let timer, job;
        try {
          return await new Promise((resolve, reject) => {
            job = { id, resolve, reject, cache, key, base, follow, input: follow ? null : args[0],
              inputRevision: follow ? 0 : groupingRevision(args[0]), profileId: message.profileId };
            jobs.set(id, job);
            timer = setTimeout(() => { jobs.delete(id); forget(job); reject(new Error('Catalog worker timeout')); }, 15000);
            worker.postMessage(message, options.transfer || []);
            if (input) {
              followInputs.delete(key); followInputs.set(key, input.sent);
              while (followInputs.size > 4) followInputs.delete(followInputs.keys().next().value);
            }
          });
        } catch (error) {
          if (job) forget(job);
          // A stale/evicted base or profile gets one complete worker retry.
          // No sparse result is ever accepted against a different snapshot.
          if (attempt || !worker || !(base || reusedProfile || input?.message.base !== undefined || message.savedInput !== undefined)) throw error;
        } finally { clearTimeout(timer); jobs.delete(id); }
      }
    } catch { return fallback(); }
  }
  root.DartCatalogJobs = { run };
  if (typeof module !== 'undefined') module.exports = root.DartCatalogJobs;
})(globalThis);
