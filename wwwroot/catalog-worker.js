importScripts('/visual-layout.js', '/catalog-logic.js');
try {
  importScripts('/visual-search.js', '/visual-search-loader.js');
} catch { /* Optional Rust assets must not disable catalog processing. */ }

let recommendationProfile = null;
const groupedReplies = new Map(), followReplies = new Map(), followInputs = new Map();
function patchedProfile(data) {
  if (recommendationProfile?.id !== data.baseProfileId) throw new Error('Recommendation profile is unavailable');
  const previous = recommendationProfile.liked, liked = CatalogLogic.applyListPatch(previous, data.profilePatch);
  // Carry the complete grouping over too; a like changes only its own part.
  const grouped = CatalogLogic.regroupChangedWorks(previous, liked);
  if (grouped) CatalogLogic.cacheGroupedWorks(liked, grouped);
  return liked;
}
function patchedFollowGroups({ key, id, base, groups }) {
  const previous = followInputs.get(key);
  if (base !== undefined && previous?.id !== base) throw new Error('Following input is unavailable');
  const next = groups.map(({ from, follow, patch }) => {
    const known = from === undefined ? null : previous.groups[from];
    return { follow: follow || known.follow, items: CatalogLogic.applyListPatch(known?.items || [], patch) };
  });
  followInputs.delete(key);
  followInputs.set(key, { id, groups: next });
  while (followInputs.size > 4) followInputs.delete(followInputs.keys().next().value);
  // Grouping may not learn into the retained input.
  return next.map(group => ({ ...group, items: [...group.items] }));
}
const groupingCacheKey = data => (data.operation === 'groupWorks' || data.operation === 'followFeed') && typeof data.groupingCacheKey === 'string' &&
  data.groupingCacheKey.length > 0 && data.groupingCacheKey.length <= 80 ? data.groupingCacheKey : '';
function sameRecommendationData(first, second) {
  if (Object.is(first, second)) return true;
  if (!first || !second || typeof first !== 'object' || typeof second !== 'object') return false;
  const array = Array.isArray(first);
  if (array !== Array.isArray(second) || array && first.length !== second.length) return false;
  if (!array && (Object.prototype.toString.call(first) !== '[object Object]' ||
      Object.prototype.toString.call(second) !== '[object Object]')) return false;
  const keys = Object.keys(first);
  return keys.length === Object.keys(second).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(second, key) && sameRecommendationData(first[key], second[key]));
}
self.addEventListener('message', ({ data }) => {
  const groupingKey = groupingCacheKey(data);
  const following = data.operation === 'followFeed';
  const cache = following ? followReplies : groupedReplies;
  try {
    let args = data.args;
    if (data.profileId !== undefined) {
      if (data.profilePatch) recommendationProfile = { id: data.profileId, liked: patchedProfile(data) };
      else if (Array.isArray(args[0])) recommendationProfile = { id: data.profileId, liked: args[0] };
      if (!recommendationProfile || recommendationProfile.id !== data.profileId)
        throw new Error('Recommendation profile is unavailable');
      args = [recommendationProfile.liked, ...args.slice(1)];
    }
    if (data.followInput) args = [patchedFollowGroups(data.followInput), ...args.slice(1)];
    const mergesRecommendations = !['followFeed', 'groupWorks', 'workAnalysis'].includes(data.operation);
    const groupingBase = groupingKey && cache.get(groupingKey);
    const matchedBase = groupingBase && groupingBase.id === data.baseReplyId ? groupingBase : null;
    // Recommendation merges use their existing sent prefix. Saved grouping
    // uses only an exact acknowledged prior reply; no full library prefix is
    // sent a second time merely to return its unchanged records.
    const prefix = matchedBase ? matchedBase.items : mergesRecommendations && Array.isArray(args[1]) ? structuredClone(args[1]) : [];
    let value;
    if (following) value = CatalogLogic.groupFollowFeed(...args);
    else if (data.operation === 'groupWorks') value = CatalogLogic.groupWorks(...args);
    else if (data.operation === 'workAnalysis') {
      const [liked, preferences = {}, background = [], options = {}] = args;
      value = { tags: CatalogLogic.recommendationTags(liked, 6),
        tagGroups: CatalogLogic.recommendationTagGroups(liked, 2, preferences),
        queryGroups: CatalogLogic.recommendationQueryGroups(liked, preferences, background, options) };
    }
    else value = CatalogLogic.mergeRecommendations(...args);
    const complete = following ? value.items : Array.isArray(value) ? value : null;
    const reusedPrefix = [];
    let rows = complete;
    if (complete && prefix.length) {
      const byKey = new Map(prefix.map((item, index) => [item.key, index]));
      // Creator evidence can rebuild an entire connected prefix even when its
      // records did not change. Compare all plain data here in the worker, then
      // refer to unchanged input records so their UI metadata caches stay warm.
      // Any learned field, alias or media keeps its complete replacement record.
      rows = complete.map((item, position) => {
        const index = byKey.get(item.key);
        if (index === undefined || !sameRecommendationData(item, prefix[index])) return item;
        reusedPrefix.push([position, index]);
        return null;
      });
    }
    if (groupingKey && complete) {
      cache.delete(groupingKey);
      cache.set(groupingKey, { id: data.id, items: complete });
      while (cache.size > 4) cache.delete(cache.keys().next().value);
    }
    let groupingEvidence;
    const evidenceItems = following && reusedPrefix.length ? rows.filter(Boolean) : complete;
    if (evidenceItems?.length) try {
      groupingEvidence = CatalogLogic.groupingEvidenceSnapshot(evidenceItems);
    } catch { /* Optional warm metadata must not disable the complete result. */ }
    if (following) value = { items: rows, newKeys: value.newKeys };
    else if (complete) value = rows;
    self.postMessage({ id: data.id, value, ...(reusedPrefix.length ? { reusedPrefix } : {}),
      ...(groupingEvidence ? { groupingEvidence } : {}),
      ...(groupingKey ? { groupingCacheKey: groupingKey } : {}),
      ...(matchedBase && reusedPrefix.length ? { baseReplyId: matchedBase.id } : {}) });
  } catch (error) {
    if (groupingKey) cache.delete(groupingKey);
    if (data.followInput) followInputs.delete(data.followInput.key);
    if (data.operation === 'workAnalysis' && data.profileId !== undefined && recommendationProfile?.id === data.profileId)
      recommendationProfile = null;
    self.postMessage({ id: data.id, error: error.message || String(error) });
  }
});
