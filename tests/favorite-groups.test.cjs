const {test}=require('node:test'),assert=require('node:assert/strict');
const G=require('../wwwroot/favorite-groups.js');
const work=id=>({key:`danbooru:${id}`,source:'danbooru',id:String(id),memberKeys:[`danbooru:${id}`],title:`Work ${id}`});
test('manual groups collapse into a target-first card without changing artwork identities',()=>{
 const items=[work(1),work(2),work(3)],before=JSON.stringify(items);
 const rows=G.layout(items,[{id:'pack',keys:['danbooru:2','danbooru:1']}]);
 assert.equal(rows.length,2);assert.equal(rows[0].item,items[1]);assert.deepEqual(rows[0].items,[items[1],items[0]]);
 assert.equal(JSON.stringify(items),before);assert.equal(rows[1].item,items[2]);
});
test('filtered members never leak into a visible group, aliases and stale keys are deduplicated',()=>{
 const one=work(1);one.memberKeys.push('gelbooru:9');
 const rows=G.layout([one,work(3)],[{id:'pack',keys:['gelbooru:9','danbooru:2','danbooru:1']}]);
 assert.equal(rows.length,2);assert.deepEqual(rows[0].items,[one]);assert.equal(rows[0].groupId,'pack');
});
test('failed grouping preserves the collection and a stale load cannot undo a saved drop',async()=>{
 let finish,fail=false,calls=0;const messages=[];
 const c=G.create({request:(url,init)=>{calls++;if(!init)return new Promise(resolve=>finish=resolve);if(fail)throw Error('Disk');return Promise.resolve([{id:'pack',keys:['danbooru:2','danbooru:1']}]);},toast:x=>messages.push(x)});
 const loading=c.load();assert.equal(await c.merge('danbooru:1','danbooru:2'),true);finish([]);await loading;
 assert.equal(c.groups()[0].id,'pack');fail=true;assert.equal(await c.ungroup('pack'),false);
 assert.equal(c.groups()[0].id,'pack');assert.equal(messages.length,1);assert.equal(c.pending,false);
 assert.equal(await c.merge('danbooru:1','danbooru:1'),false);assert.equal(calls,3);
});
test('committed group changes notify open readers only after a successful response',async()=>{
 let commits=0,fail=false;const c=G.create({request:async()=>{if(fail)throw Error('Disk');return[];},committed:()=>commits++});
 await c.load();assert.equal(commits,1);await c.merge('a','b');assert.equal(commits,2);
 fail=true;await c.ungroup('pack');assert.equal(commits,2);
});

test('warm artwork layout reuses rows and cover indexes and refreshes learned member identities', async () => {
  let revision = 0;
  const c = G.create({
    request: async () => [{ id: 'pack', keys: ['gelbooru:9', 'danbooru:2'] }],
    groupingRevision: () => revision,
    filterMedia: (items, mode) => mode === 'videos' ? items.filter(item => item.video) : items
  });
  const items = [work(1), { ...work(2), video: true }, work(3)];
  await c.load();
  const first = c.view(items);
  assert.equal(first.byCover.get('danbooru:2').groupId, 'pack');
  assert.equal(c.view(items), first);
  const videos = c.view(items, 'videos');
  assert.deepEqual(videos.covers, [items[1]]);
  assert.equal(c.view(items, 'videos'), videos);

  items[0].memberKeys.push('gelbooru:9'); revision++;
  const learned = c.view(items);
  assert.notEqual(learned, first);
  assert.deepEqual(learned.byCover.get('danbooru:1').items, items.slice(0, 2));
  assert.deepEqual(c.view(items, 'videos').covers, [items[1]]);
  await c.load();
  assert.notEqual(c.view(items), learned);
});
