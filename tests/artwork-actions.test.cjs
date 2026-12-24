const {test}=require('node:test'), assert=require('node:assert/strict');
const A=require('../wwwroot/artwork-actions.js');
const Logic=require('../wwwroot/catalog-logic.js');
const work=(id,extra={})=>({key:`danbooru:${id}`,source:'danbooru',id:String(id),title:'Forest',rating:'g',
 thumbnail:'https://cdn.donmai.us/preview.jpg',images:[`https://cdn.donmai.us/${id}.jpg`],...extra});
test('hidden identity uses strong mirrors without weak parent collisions',()=>{
 const h=A.create({tokens:Logic.workHistoryTokens});h.restore([work(1,{contentHash:'a'.repeat(32),groupKey:'danbooru:parent:1'})]);
 assert.equal(h.isHidden(work(2,{contentHash:'a'.repeat(32)})),true);
 assert.equal(h.isHidden(work(3,{groupKey:'danbooru:parent:1'})),false);
});
test('failed hide rolls back its work and retains independent hides',async()=>{
 let reject;const h=A.create({request:()=>new Promise((yes,no)=>{reject=no;}),tokens:Logic.workHistoryTokens});
 h.restore([work(9)]);const p=h.setHidden(work(1),true);assert.equal(h.isHidden(work(1)),true);
 await Promise.resolve();reject(Error('disk'));await p;assert.equal(h.isHidden(work(1)),false);assert.equal(h.isHidden(work(9)),true);
});
test('stale refresh cannot erase a confirmed hide',async()=>{
 let finish;const h=A.create({tokens:Logic.workHistoryTokens,request:async(url,options)=>options?[work(1)]:new Promise(resolve=>{finish=resolve;})});
 const loading=h.load();await h.setHidden(work(1),true);finish([]);await loading;assert.equal(h.isHidden(work(1)),true);
});
test('media target prefers clicked gallery image and validates supported hosts',()=>{
 assert.equal(A.media(work(1),'https://cdn.donmai.us/second.png'),'https://cdn.donmai.us/second.png');
 assert.equal(A.media(work(1),'javascript:alert(1)'),'https://cdn.donmai.us/1.jpg');
 assert.equal(A.media(work(1,{images:['https://evil.test/a.jpg'],thumbnail:'https://evil.test/a.jpg'})),null);
});
test('download uses the full selected media and a stable safe filename',async()=>{
 const calls=[]; const h=A.create({download:(url,name)=>calls.push([url,name])});
 await h.run('download',{item:work(1),mediaUrl:'https://cdn.donmai.us/second.png'});
 assert.equal(calls[0][0],'/api/image?url=https%3A%2F%2Fcdn.donmai.us%2Fsecond.png');assert.match(calls[0][1],/danbooru-1\.png$/);
});
test('copy image starts clipboard write before delayed image conversion completes',async()=>{
 let finish, value; const calls=[];
 const h=A.create({png:()=>new Promise(resolve=>{finish=resolve;}),copyImage:promise=>{calls.push('write');value=promise;return Promise.resolve();}});
 const p=h.run('copy-image',{item:work(1)});assert.deepEqual(calls,['write']);
 finish(new Blob(['png'],{type:'image/png'}));await p;assert.equal((await value).type,'image/png');
});
test('copy link/tag/author use their exact intended value',async()=>{
 const texts=[];const h=A.create({copyText:text=>texts.push(text)});
 await h.run('copy-link',{item:work(1)});await h.run('copy-value',{kind:'tag',tag:'blue_archive'});
 await h.run('copy-value',{kind:'author',author:{name:'Test Artist',artistId:'test_artist'}});
 assert.deepEqual(texts,['https://danbooru.donmai.us/posts/1','blue_archive','test_artist']);
});
// The server answers with the change of its own list, as LocalStore.SetHiddenArtwork does.
function hiddenServer(list){
 const copy=value=>JSON.parse(JSON.stringify(value)),state={list:copy(list),reads:0};
 const same=(a,b)=>{const values=new Set(Logic.workHistoryTokens(a));return Logic.workHistoryTokens(b).some(token=>values.has(token));};
 state.request=async(url,options)=>{
  if(!options){state.reads++;return copy(state.list);}
  const {item,hidden}=JSON.parse(options.body),found=state.list.filter(saved=>same(saved,item));
  const added=hidden&&!found.length?item:null,removed=hidden?[]:found.map(saved=>saved.key);
  state.list=[...(added?[added]:[]),...state.list.filter(saved=>!removed.includes(saved.key))];
  return copy({saved:hidden,added,removed,count:state.list.length});
 };
 return state;
}
test('a short reply keeps the hidden list exact through mirrors, restoring and quick changes',async()=>{
 const hash='a'.repeat(32),server=hiddenServer([work(1,{contentHash:hash}),work(2,{contentHash:hash}),work(3)]);
 const h=A.create({request:server.request,tokens:Logic.workHistoryTokens});await h.load();
 await Promise.all([h.setHidden(work(4),true),h.setHidden(work(5),true),h.setHidden(work(3),false)]);
 assert.deepEqual(h.items().map(item=>item.key),server.list.map(item=>item.key));
 assert.equal(h.isHidden(work(3)),false);assert.equal(h.isHidden(work(4)),true);
 // One confirmed copy restores every entry of the same file.
 await h.setHidden(work(9,{contentHash:hash}),false);
 assert.deepEqual(h.items().map(item=>item.key),['danbooru:5','danbooru:4']);
 for(const id of [1,2,9])assert.equal(h.isHidden(work(id,{contentHash:hash})),false);
 assert.equal(server.reads,1,'the list is not read again for its own changes');
});
test('hiding one work does not read every hidden work again',async()=>{
 const server=hiddenServer([]);let read=0;
 const h=A.create({request:async(url,options)=>options?{saved:true,added:JSON.parse(options.body).item,removed:[],count:++server.count}:server.list,
  tokens:item=>{read++;return Logic.workHistoryTokens(item);}});
 server.list=Array.from({length:4000},(_,id)=>work(id+1));server.count=4000;await h.load();
 const before=h.items();read=0;await h.setHidden(work(9001),true);
 assert(read<10,`one change read ${read} works`);
 assert.notEqual(h.items(),before,'views compare the list itself');assert.equal(h.items().length,4001);
 assert.equal(h.isHidden(work(9001)),true);assert.equal(h.isHidden(work(4000)),true);
});
test('a total that differs reloads the hidden list instead of trusting a stale copy',async()=>{
 const server=hiddenServer([work(1)]),h=A.create({request:server.request,tokens:Logic.workHistoryTokens});
 await h.load();server.list=[work(7),work(1)]; // Changed by an import.
 await h.setHidden(work(2),true);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(server.reads,2);assert.deepEqual(h.items().map(item=>item.key),['danbooru:2','danbooru:7','danbooru:1']);
 assert.equal(await A.create({request:async()=>({}),toast(){}}).setHidden(work(1),true),false,'an unknown reply is a failure');
});
