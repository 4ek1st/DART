package com.artcatalog.mobile;

import android.content.*;
import android.util.*;
import android.util.Base64;
import android.security.keystore.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.*;
import java.util.concurrent.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.*;

final class Store implements SankakuApi.Session {
    private static Store instance;
    static synchronized Store get(Context context){if(instance==null)instance=new Store(context.getApplicationContext());return instance;}
    private final Context context;
    final SharedPreferences prefs;
    private final AtomicFile file;
    private final ScheduledExecutorService writes=Executors.newSingleThreadScheduledExecutor(r->new Thread(()->{android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);r.run();},"ArtCatalog-profile"));
    private LinkedHashMap<String,Post> bookmarks=new LinkedHashMap<>();
    private LinkedHashMap<String,Post> likes=new LinkedHashMap<>();
    private SavedIdentityIndex bookmarkIndex=new SavedIdentityIndex(),likedIndex=new SavedIdentityIndex();
    private Set<String> bookmarkTokens=bookmarkIndex.tokens(),likedTokens=likedIndex.tokens();
    private long likedMetadataRevision,cachedTasteRevision=Long.MIN_VALUE;
    private Curation.Taste cachedTaste;
    private final Object tastePreparation=new Object();
    private LinkedHashMap<String,Post> history=new LinkedHashMap<>();
    private LinkedHashMap<String,JSONObject> follows=new LinkedHashMap<>();
    private final ArrayList<String> searches=new ArrayList<>();
    private final LinkedHashMap<String,Post> catalogue=new LinkedHashMap<>();
    private final LinkedHashMap<String,Post> openWorks=new LinkedHashMap<>();private final Set<String> pinned=new LinkedHashSet<>();private String previewKey="";
    private Set<String> viewedIdentities=new LinkedHashSet<>();
    private Set<String> knownTokens=Set.of();private long knownTokensRevision=Long.MIN_VALUE;
    private LinkedHashMap<String,String> recommendationTags=new LinkedHashMap<>();
    private final LinkedHashSet<String> recentSuggestions=new LinkedHashSet<>();
    private List<List<String>> exposureGroups=new ArrayList<>();
    private LinkedHashSet<String> favoriteTags=new LinkedHashSet<>();
    private LinkedHashSet<String> hiddenAuthors=new LinkedHashSet<>();
    private int recommendationSeed;
    String warning="";
    private boolean loaded,dirty,writing,snapshotWriting,flushNextImmediately;private long visibilityRevision,profileRevision,writeTicket;
    private ScheduledFuture<?> pendingWrite;
    synchronized long visibilityRevision(){return visibilityRevision;}

    Store(Context context) {
        this.context=context; prefs=context.getSharedPreferences("settings",Context.MODE_PRIVATE);
        file=new AtomicFile(new File(context.getFilesDir(),"catalog.json"));
    }
    synchronized void load(){
        if(loaded)return;loaded=true;
        try{
            JSONObject o=new JSONObject(new String(file.readFully(),StandardCharsets.UTF_8));
            readPosts(o.optJSONArray("bookmarks"),bookmarks);readPosts(o.optJSONArray("history"),history);
            if(o.has("likes"))readPosts(o.optJSONArray("likes"),likes);
            else{
                // Before Liked existed the bookmark heart expressed both intents. Preserve
                // every bookmark, and seed interests once without erasing the collection.
                likes.putAll(bookmarks);
                dirty=true;
            }
            readPosts(o.optJSONArray("catalogueCache"),catalogue);
            readPosts(o.optJSONArray("openWorks"),openWorks);JSONArray pinnedKeys=o.optJSONArray("pinnedWorks");if(pinnedKeys!=null)for(int i=0;i<pinnedKeys.length();i++)if(openWorks.containsKey(pinnedKeys.optString(i)))pinned.add(pinnedKeys.optString(i));previewKey=o.optString("previewKey");
            JSONArray viewed=o.optJSONArray("viewedIdentities");if(viewed!=null)for(int i=0;i<viewed.length();i++)viewedIdentities.add(viewed.optString(i));for(Post p:history.values())viewedIdentities.addAll(WorkGrouping.viewedTokens(p));
            JSONObject choices=o.optJSONObject("recommendationTags");if(choices!=null)for(Iterator<String> tags=choices.keys();tags.hasNext();){String tag=tags.next();
                String mode=choices.optString(tag);if(Set.of("priority","disabled").contains(mode)&&recommendationTags.size()<1000)recommendationTags.put(Recommendations.normal(tag),mode);
            }
            JSONArray suggestions=o.optJSONArray("recentSuggestions");if(suggestions!=null)for(int i=0;i<suggestions.length()&&i<400;i++)recentSuggestions.add(suggestions.optString(i));
            readExposure(o);JSONArray favorites=o.optJSONArray("favoriteTags");if(favorites!=null)for(int i=0;i<Math.min(ProfileTransfer.FAVORITE_TAGS,favorites.length());i++)favoriteTags.add(favorites.optString(i));
            readHiddenAuthors(o.optJSONArray("hiddenAuthors"));
            recommendationSeed=Math.max(0,o.optInt("recommendationSeed"));
            JSONArray f=o.optJSONArray("follows");
            if(f!=null)for(int i=0;i<f.length();i++){
                JSONObject entry=f.optJSONObject(i);if(entry!=null)follows.put(entry.optString("key"),entry);
            }
            JSONArray q=o.optJSONArray("searches");
            if(q!=null)for(int i=0;i<Math.min(q.length(),20);i++)searches.add(q.optString(i));
        }catch(FileNotFoundException ignored){}
        catch(Exception e){warning="Не удалось прочитать профиль. Сохраните резервную копию через настройки.";}
        rebuildSavedTokens();likedMetadataChanged();
        if(dirty&&warning.isBlank())persist();
    }
    private void readPosts(JSONArray array,LinkedHashMap<String,Post> target){
        if(array==null)return;
        for(int i=0;i<Math.min(array.length(),100000);i++){
            JSONObject obj=array.optJSONObject(i);if(obj==null)continue;
            Post p=Post.fromJson(obj);
            if(CatalogLogic.validId(p.source,p.id))target.put(p.key(),p);
        }
    }
    /** Snapshots are needed because detail enrichment mutates Post objects in place. */
    static final class SavedIdentityIndex {
        private final Map<String,Set<String>> records=new HashMap<>();
        private final Map<String,Integer> owners=new HashMap<>();
        private final java.util.function.Function<Post,Set<String>> resolver;
        SavedIdentityIndex(){this(WorkGrouping::viewedTokens);}
        SavedIdentityIndex(java.util.function.Function<Post,Set<String>> resolver){this.resolver=resolver;}
        Set<String> tokens(){return Collections.unmodifiableSet(owners.keySet());}
        boolean put(Post post){
            Set<String> next=new HashSet<>(resolver.apply(post)),previous=records.get(post.key());
            if(next.equals(previous))return false;
            remove(post.key());records.put(post.key(),next);for(String token:next)owners.merge(token,1,Integer::sum);return true;
        }
        void remove(String key){Set<String> previous=records.remove(key);if(previous!=null)for(String token:previous){int count=owners.get(token);if(count==1)owners.remove(token);else owners.put(token,count-1);}}
        List<String> matchingKeys(Set<String> tokens){List<String> keys=new ArrayList<>();for(Map.Entry<String,Set<String>> entry:records.entrySet())if(!Collections.disjoint(tokens,entry.getValue()))keys.add(entry.getKey());return keys;}
        void reset(Collection<Post> posts){records.clear();owners.clear();for(Post post:posts)put(post);}
    }
    private void rebuildSavedTokens(){bookmarkIndex.reset(bookmarks.values());likedIndex.reset(likes.values());}
    synchronized List<Post> bookmarks(){List<Post> list=new ArrayList<>(bookmarks.values());Collections.reverse(list);return list;}
    private long bookmarksRevision;
    /** Equal markers mean that the Bookmarks list would be filled with the same works again. */
    synchronized Object bookmarksMarker(String rating){return List.of(bookmarksRevision,prefs.getString("aiMode","all"),prefs.getString("excludedTags",""),prefs.getBoolean("hideFurry",false),rating);}
    synchronized List<Post> likes(){List<Post> list=new ArrayList<>(likes.values());Collections.reverse(list);return list;}
    synchronized long likedMetadataRevision(){return likedMetadataRevision;}
    private void likedMetadataChanged(){likedMetadataRevision++;cachedTaste=null;cachedTasteRevision=Long.MIN_VALUE;}
    /** Called by background ranking. Only the immutable weights/count are retained across visits. */
    Curation.Taste curationTaste(){
        synchronized(tastePreparation){
            while(true){
                List<Post> snapshot;long revision;
                synchronized(this){
                    if(cachedTaste!=null&&cachedTasteRevision==likedMetadataRevision)return cachedTaste;
                    revision=likedMetadataRevision;snapshot=new ArrayList<>(likes.values());Collections.reverse(snapshot);
                }
                if(Thread.currentThread().isInterrupted())throw new CancellationException();
                Curation.Taste prepared=Curation.prepare(snapshot);
                synchronized(this){if(likedMetadataRevision==revision){cachedTaste=prepared;cachedTasteRevision=revision;return prepared;}}
            }
        }
    }
    synchronized Map<String,String> recommendationTags(){return new LinkedHashMap<>(recommendationTags);}
    synchronized String recommendationTagMode(String tag){return recommendationTags.getOrDefault(Recommendations.normal(tag),"normal");}
    synchronized void setRecommendationTagMode(String tag,String mode){
        String normalized=Recommendations.normal(tag);if(normalized.isBlank()||normalized.length()>100)return;
        if(mode.equals("normal"))recommendationTags.remove(normalized);
        else if(Set.of("priority","disabled").contains(mode)&&(recommendationTags.containsKey(normalized)||recommendationTags.size()<1000))recommendationTags.put(normalized,mode);
        visibilityRevision++;persist();
    }
    synchronized int recommendationSeed(){return recommendationSeed;}
    synchronized int rotateRecommendations(){recommendationSeed++;persist();return recommendationSeed;}
    synchronized Set<String> recentSuggestions(){Set<String> keys=new LinkedHashSet<>(recentSuggestions);for(String key:ExposureHistory.keys(exposureGroups)){keys.add(key);keys.add("key:"+key);}return keys;}
    private void readExposure(JSONObject root){
        List<List<String>> groups=new ArrayList<>();JSONArray stored=root.optJSONArray("recommendationExposureGroups");
        if(stored!=null)for(int i=0;i<stored.length();i++){JSONArray group=stored.optJSONArray(i);if(group==null)continue;List<String> keys=new ArrayList<>();for(int j=0;j<group.length();j++)keys.add(group.optString(j));groups=ExposureHistory.append(groups,keys);}
        else for(String token:recentSuggestions){String key=token.replaceFirst("^key:","");if(ExposureHistory.valid(key))groups=ExposureHistory.append(groups,List.of(key));}
        exposureGroups=groups;
    }
    synchronized List<String> favoriteTags(){return new ArrayList<>(favoriteTags);}
    synchronized boolean favoriteTag(String tag){return favoriteTags.contains(CatalogLogic.normalizeTag(tag));}
    /** False means the list is full and the tag was not added. */
    synchronized boolean toggleFavoriteTag(String tag){String key=CatalogLogic.normalizeTag(tag);if(key.isBlank()||key.length()>100)return true;if(!favoriteTags.remove(key)){if(favoriteTags.size()>=ProfileTransfer.FAVORITE_TAGS)return false;favoriteTags.add(key);}persist();return true;}
    Map<String,Boolean> curation(){Map<String,Boolean> result=new LinkedHashMap<>();for(String key:List.of("enabled","popularity","personal","freshness","resolution"))result.put(key,prefs.getBoolean("curation."+key,!key.equals("enabled")));return result;}
    private static String authorKey(String source,String id){
        String normalized=CatalogLogic.normalizeTag(id);if(normalized.isBlank()||normalized.length()>100)return "";
        return (source.equals("artist")||Arrays.asList(CatalogClient.SOURCES).contains(source))?source+":"+normalized:"";
    }
    private static Set<String> authorKeys(Post post){Set<String> keys=new HashSet<>();
        for(String tag:post.artistTags){String key=authorKey("artist",tag);if(!key.isBlank())keys.add(key);}
        if(!post.artistTag.isBlank())keys.add(authorKey("artist",post.artistTag));
        if(!post.uploaderId.isBlank())keys.add(authorKey(post.source,post.uploaderId));
        for(String uploader:post.uploaderKeys){int separator=uploader.indexOf(':');if(separator>0){String key=authorKey(uploader.substring(0,separator),uploader.substring(separator+1));if(!key.isBlank())keys.add(key);}}
        return keys;
    }
    private void readHiddenAuthors(JSONArray values){if(values==null)return;for(int i=0;i<Math.min(ProfileTransfer.HIDDEN_AUTHORS,values.length());i++){
        String source="",id="";Object item=values.opt(i);
        if(item instanceof JSONObject){JSONObject author=(JSONObject)item;source=author.optString("source");id=author.optString("artistId");}
        else if(item instanceof String){String key=(String)item;int separator=key.indexOf(':');if(separator>0){source=key.substring(0,separator);id=key.substring(separator+1);}}
        String key=authorKey(source,id);if(!key.isBlank())hiddenAuthors.add(key);
    }}
    synchronized List<String> hiddenAuthors(){return new ArrayList<>(hiddenAuthors);}
    synchronized boolean hiddenAuthor(String source,String id){return hiddenAuthors.contains(authorKey(source,id));}
    /** False means the list is full and the author stays visible. */
    synchronized boolean setHiddenAuthor(String source,String id,boolean hidden){String key=authorKey(source,id);if(key.isBlank())return true;
        if(!hidden)hiddenAuthors.remove(key);else if(!hiddenAuthors.contains(key)){if(hiddenAuthors.size()>=ProfileTransfer.HIDDEN_AUTHORS)return false;hiddenAuthors.add(key);}
        bookmarksRevision++;visibilityRevision++;persist();return true;
    }
    private boolean hiddenAuthor(Post post,Set<String> hidden){return !hidden.isEmpty()&&!Collections.disjoint(hidden,authorKeys(post));}
    private static final class FilterSettings {final String ai,excluded;final boolean furry;final CatalogLogic.ContentFilter filter;FilterSettings(String ai,String excluded,boolean furry){this.ai=ai;this.excluded=excluded;this.furry=furry;filter=new CatalogLogic.ContentFilter(ai,CatalogLogic.excludedTags(excluded),furry);}}
    private volatile FilterSettings filterSettings;
    /** Shared by every list; the first read after a settings change starts with an empty memory. */
    private CatalogLogic.ContentFilter contentFilter(){
        String ai=prefs.getString("aiMode","all"),excluded=prefs.getString("excludedTags","");boolean furry=prefs.getBoolean("hideFurry",false);FilterSettings current=filterSettings;
        if(current==null||!current.ai.equals(ai)||!current.excluded.equals(excluded)||current.furry!=furry)filterSettings=current=new FilterSettings(ai,excluded,furry);return current.filter;
    }
    synchronized void markSuggested(List<Post> posts){
        List<List<String>> before=exposureGroups;
        for(Post post:posts){List<String> keys=new ArrayList<>(post.memberKeys);keys.add(0,post.key());exposureGroups=ExposureHistory.append(exposureGroups,keys);}
        if(!before.equals(exposureGroups))persistCache();
    }
    synchronized List<Post> history(){List<Post> list=new ArrayList<>(history.values());Collections.reverse(list);return list;}
    synchronized List<Post> catalogue(){List<Post> list=new ArrayList<>(catalogue.values());Collections.reverse(list);return list;}
    synchronized void remember(List<Post> posts){if(posts.isEmpty())return;for(Post p:posts){catalogue.remove(p.key());catalogue.put(p.key(),p);}while(catalogue.size()>200)catalogue.remove(catalogue.keySet().iterator().next());persistCache();}
    synchronized void refreshCachedPost(Post post){
        boolean identitiesChanged=false;
        if(bookmarks.containsKey(post.key())){identitiesChanged|=bookmarkIndex.put(post);bookmarksRevision++;}
        if(likes.containsKey(post.key())){identitiesChanged|=likedIndex.put(post);likedMetadataChanged();}
        for(Map<String,Post> collection:List.of(bookmarks,likes,history,catalogue,openWorks))if(collection.containsKey(post.key()))collection.put(post.key(),post);
        if(identitiesChanged)visibilityRevision++;
        remember(List.of(post));
    }
    synchronized void openWork(Post p){if(openWorks.containsKey(p.key()))return;if(prefs.getString("artworkTabs","preview").equals("preview")){if(!previewKey.isBlank()&&!pinned.contains(previewKey))openWorks.remove(previewKey);previewKey=p.key();}openWorks.put(p.key(),p);while(openWorks.size()>40){String remove=null;for(String key:openWorks.keySet())if(!pinned.contains(key)&&!key.equals(p.key())){remove=key;break;}if(remove==null)break;openWorks.remove(remove);}persist();}
    synchronized List<Post> openWorks(){return new ArrayList<>(openWorks.values());}
    synchronized boolean pinned(Post p){return pinned.contains(p.key());}
    synchronized void pin(Post p){if(!pinned.remove(p.key()))pinned.add(p.key());persist();}
    synchronized void closeWork(Post p){if(!pinned.contains(p.key())){openWorks.remove(p.key());if(previewKey.equals(p.key()))previewKey="";persist();}}
    boolean isHidden(Post post){Set<String> hidden;synchronized(this){hidden=new HashSet<>(hiddenAuthors);}return hiddenAuthor(post,hidden)||contentFilter().hides(post);}
    List<Post> visible(List<Post> posts,boolean hideKnown){return visible(posts,hideKnown,false);}
    List<Post> visible(List<Post> posts,boolean hideKnown,boolean hideFollowed){List<Post> filtered=new ArrayList<>();CatalogLogic.ContentFilter filter=contentFilter();Set<String> hidden,followed;synchronized(this){hidden=new HashSet<>(hiddenAuthors);followed=new HashSet<>();for(JSONObject follow:follows.values()){String source=follow.optString("source");followed.add(authorKey(source.isBlank()?"artist":source,follow.optString("tag").replaceFirst("^user:","")));if(source.isBlank()&&!follow.optString("gelbooruTag").isBlank())followed.add(authorKey("artist",follow.optString("gelbooruTag")));}}for(Post p:posts)if(!hiddenAuthor(p,hidden)&&!filter.hides(p)&&!(hideFollowed&&prefs.getBoolean("hideFollowedArtists",false)&&!Collections.disjoint(followed,authorKeys(p))))filtered.add(p);if(hideKnown&&prefs.getBoolean("hideViewedAndSaved",false)){Set<String> known=knownTokensSnapshot();filtered.removeIf(p->!Collections.disjoint(known,WorkGrouping.viewedTokens(p)));}return filtered;}
    /** Only references are copied under the lock. Hashing a long viewing history there would stop every card that asks for its state. */
    private Set<String> knownTokensSnapshot(){
        Object[][] parts;long revision;synchronized(this){if(knownTokensRevision==visibilityRevision)return knownTokens;revision=visibilityRevision;parts=new Object[][]{viewedIdentities.toArray(),bookmarkTokens.toArray(),likedTokens.toArray()};}
        int size=0;for(Object[] part:parts)size+=part.length;Set<String> next=new HashSet<>(size*4/3+16);for(Object[] part:parts)for(Object token:part)next.add((String)token);Set<String> frozen=Collections.unmodifiableSet(next);
        synchronized(this){if(knownTokensRevision!=revision&&visibilityRevision==revision){knownTokens=frozen;knownTokensRevision=revision;}else if(knownTokensRevision==visibilityRevision)return knownTokens;}return frozen;
    }
    synchronized List<Post> excludeLiked(List<Post> posts){List<Post> visible=new ArrayList<>(posts.size());for(Post p:posts)if(Collections.disjoint(likedTokens,WorkGrouping.viewedTokens(p)))visible.add(p);return visible;}
    synchronized boolean saved(Post p){return !Collections.disjoint(bookmarkTokens,WorkGrouping.viewedTokens(p));}
    synchronized boolean liked(Post p){return !Collections.disjoint(likedTokens,WorkGrouping.viewedTokens(p));}
    synchronized boolean toggleLike(Post p){
        boolean add=!liked(p);
        if(add){likes.put(p.key(),p);likedIndex.put(p);}else{Set<String> tokens=WorkGrouping.viewedTokens(p);for(String key:likedIndex.matchingKeys(tokens)){likes.remove(key);likedIndex.remove(key);}}
        likedMetadataChanged();visibilityRevision++;persist();return add;
    }
    synchronized boolean like(Post p){if(liked(p))return false;likes.put(p.key(),p);likedIndex.put(p);likedMetadataChanged();visibilityRevision++;persist();return true;}
    synchronized boolean toggle(Post p){
        boolean add=!saved(p);
        if(add){bookmarks.put(p.key(),p);bookmarkIndex.put(p);}else{Set<String> tokens=WorkGrouping.viewedTokens(p);for(String key:bookmarkIndex.matchingKeys(tokens)){bookmarks.remove(key);bookmarkIndex.remove(key);}}
        bookmarksRevision++;visibilityRevision++;persist();return add;
    }
    synchronized void visit(Post p){if(viewedIdentities.addAll(WorkGrouping.viewedTokens(p)))visibilityRevision++;history.remove(p.key());history.put(p.key(),p);while(history.size()>200)history.remove(history.keySet().iterator().next());persist();}
    synchronized List<String> searches(){return new ArrayList<>(searches);}
    synchronized void search(String q){if(q.isBlank())return;searches.remove(q);searches.add(0,q);while(searches.size()>20)searches.remove(searches.size()-1);persist();}
    synchronized List<JSONObject> follows(){return new ArrayList<>(follows.values());}
    synchronized boolean following(String tag){return follows.containsKey("artist:"+tag);}
    synchronized boolean followingUploader(String source,String id){return follows.containsKey(source+":"+CatalogLogic.normalizeTag(id));}
    synchronized void toggleFollow(String tag){
        String key="artist:"+tag;
        if(follows.remove(key)==null){
            JSONObject entry=new JSONObject();
            try{entry.put("key",key).put("tag",tag).put("name",tag.replace('_',' ')).put("followedAt",java.time.Instant.now().toString()).put("initialized",false).put("seen",new JSONArray());}catch(JSONException ignored){}
            follows.put(key,entry);
        }
        persist();
    }
    synchronized void toggleFollowUploader(String source,String id,String displayName){
        String normalized=CatalogLogic.normalizeTag(id),key=source+":"+normalized;
        if(normalized.isBlank()||normalized.length()>100||!Arrays.asList(CatalogClient.SOURCES).contains(source))return;
        if(follows.remove(key)==null){JSONObject entry=new JSONObject();try{
            entry.put("key",key).put("tag","user:"+id.replace(' ','_')).put("source",source)
                .put("name",displayName.isBlank()?id:displayName).put("followedAt",java.time.Instant.now().toString()).put("initialized",false).put("seen",new JSONArray());
        }catch(JSONException ignored){}follows.put(key,entry);}
        persist();
    }
    synchronized void removeFollow(String key){if(follows.remove(key)!=null)persist();}
    /** For a background thread; startedAt is the moment the user opened Following. */
    Map<String,FollowingOrder.NewSnapshot> followingSnapshots(String rating,long startedAt){
        Set<String> known=knownTokensSnapshot();List<JSONObject> authors=new ArrayList<>();synchronized(this){for(JSONObject follow:follows.values())authors.add(FollowingOrder.captured(follow,rating));}
        Set<String> configured=new LinkedHashSet<>(),selected=new LinkedHashSet<>();String filter=prefs.getString("source","all");for(String source:CatalogClient.SOURCES)if(configured(source)){configured.add(source);if(filter.equals("all")||filter.equals(source))selected.add(source);}
        if(selected.isEmpty()&&!filter.equals("all")&&Arrays.asList(CatalogClient.SOURCES).contains(filter))selected.add(filter);
        // A filtered visit advances that provider only. Its portable all-provider timestamp
        // must not make an unselected or failed provider's unseen works look old later.
        return FollowingOrder.snapshotsKnowing(authors,rating,startedAt,follow->{String scope=follow.optString("source");return scope.isBlank()?selected:Set.of(scope);},follow->{String scope=follow.optString("source");return scope.isBlank()?configured:Set.of(scope);},known);
    }
    synchronized void recordFollowingSuccess(FollowingOrder.NewSnapshot snapshot,String source,List<Post> posts){
        JSONObject follow=follows.get(snapshot.key);if(follow!=null&&FollowingOrder.recordSuccess(follow,snapshot,source,posts))persistCache();
    }
    synchronized boolean knownForFollowing(Post post){Set<String> identities=FollowingOrder.knownTokens(post);return !Collections.disjoint(identities,viewedIdentities)||!Collections.disjoint(identities,likedTokens)||!Collections.disjoint(identities,bookmarkTokens);}
    synchronized Set<String> unread(List<Post> posts,String tag,String source){
        JSONObject follow=follows.get(source.isBlank()?"artist:"+tag:source+":"+CatalogLogic.normalizeTag(tag.replaceFirst("^user:","")));if(follow==null)return Set.of();
        FollowingOrder.NewSnapshot snapshot=followingSnapshots(prefs.getString("rating","general"),System.currentTimeMillis()).get(FollowingOrder.followKey(follow));if(snapshot==null)return Set.of();
        Set<String> unread=FollowingOrder.unread(posts,snapshot),successful=new LinkedHashSet<>();for(Post post:posts)if(source.isBlank()||source.equals(post.source))successful.add(post.source);
        boolean changed=false;for(String provider:successful)changed|=FollowingOrder.recordSuccess(follow,snapshot,provider,posts);if(changed)persist();return unread;
    }
    synchronized void markSeen(Post p){
        Set<String> authors=authorKeys(p),works=new LinkedHashSet<>(p.memberKeys);works.add(p.key());
        boolean changed=false;
        for(JSONObject f:follows.values())if(authors.contains(authorKey(f.optString("source").isBlank()?"artist":f.optString("source"),f.optString("tag").replaceFirst("^user:","")))||f.optString("source").isBlank()&&!f.optString("gelbooruTag").isBlank()&&authors.contains(authorKey("artist",f.optString("gelbooruTag")))){
            JSONArray seen=f.optJSONArray("seen");if(seen==null)seen=new JSONArray();
            Set<String> existing=new HashSet<>();for(int i=0;i<seen.length();i++)existing.add(seen.optString(i));
            boolean updated=false;for(String key:works)if(existing.add(key)){seen.put(key);updated=true;}
            if(seen.length()>4000){JSONArray recent=new JSONArray();for(int i=seen.length()-3000;i<seen.length();i++)recent.put(seen.optString(i));seen=recent;updated=true;}
            if(updated)try{f.put("seen",seen);changed=true;}catch(JSONException ignored){}
        }
        if(changed)persist();
    }
    JSONObject export(){
        List<Post> saved,liked,recent;List<JSONObject> authors=new ArrayList<>();List<String> queries,viewed,hidden,favorites;Map<String,String> choices;List<List<String>> exposures=new ArrayList<>();Set<String> suggestions;int seed;
        synchronized(this){saved=new ArrayList<>(bookmarks.values());liked=new ArrayList<>(likes.values());recent=new ArrayList<>(history.values());queries=new ArrayList<>(searches);
            for(JSONObject f:follows.values())try{authors.add(ProfileTransfer.copy(f));}catch(JSONException ignored){}
            viewed=new ArrayList<>(viewedIdentities);hidden=new ArrayList<>(hiddenAuthors);favorites=new ArrayList<>(favoriteTags);choices=new LinkedHashMap<>(recommendationTags);suggestions=new LinkedHashSet<>(recentSuggestions);seed=recommendationSeed;for(List<String> group:exposureGroups)exposures.add(new ArrayList<>(group));
        }
        try{return new JSONObject().put("format","artcatalog-mobile").put("version",2).put("bookmarks",array(saved)).put("likes",array(liked))
            .put("history",array(recent)).put("follows",new JSONArray(authors)).put("searches",new JSONArray(queries))
            .put("preferences",new JSONObject().put("aiMode",prefs.getString("aiMode","all")).put("excludedTags",prefs.getString("excludedTags","")).put("hideFurry",prefs.getBoolean("hideFurry",false)).put("hideViewedAndSaved",prefs.getBoolean("hideViewedAndSaved",false)).put("hideFollowedArtists",prefs.getBoolean("hideFollowedArtists",false)).put("curation",new JSONObject(curation())).put("attributionPriority",prefs.getString("attributionPriority","creator")).put("artworkTabs",prefs.getString("artworkTabs","preview")).put("themePreference",prefs.getString("themePreference","dark")).put("secureCapture",prefs.getBoolean("secureCapture",false)))
            .put("viewedIdentities",new JSONArray(viewed)).put("recommendationTags",new JSONObject(choices)).put("recentSuggestions",new JSONArray(suggestions)).put("recommendationExposureGroups",new JSONArray(exposures)).put("favoriteTags",new JSONArray(favorites)).put("recommendationSeed",seed).put("hiddenAuthors",new JSONArray(hidden));
        }catch(JSONException e){throw new IllegalStateException(e);}
    }
    private JSONArray array(Collection<Post> posts){JSONArray a=new JSONArray();for(Post p:posts)a.put(p.toJson());return a;}
    int importJson(String json) throws Exception {return importProfile(ProfileTransfer.parse(json),false).added.optInt("bookmarks");}
    ProfileTransfer.Merge importProfile(JSONObject document,boolean applySettings) throws Exception {
        // One serialized disk writer, expensive preparation outside the UI-facing store lock.
        try{return writes.submit(()->{
            for(int attempt=0;attempt<8;attempt++){
                long expected;List<Post> cached,opened;Set<String> pinnedKeys;String preview;
                synchronized(this){expected=profileRevision;cached=new ArrayList<>(catalogue.values());opened=new ArrayList<>(openWorks.values());pinnedKeys=new LinkedHashSet<>(pinned);preview=previewKey;}
                JSONObject current=export();synchronized(this){if(profileRevision!=expected)continue;}
                ProfileTransfer.Merge merged=ProfileTransfer.merge(current,document,applySettings);
                if(!merged.changed){synchronized(this){if(profileRevision==expected)return merged;else continue;}}
                PreparedImport prepared=new PreparedImport(merged.mobile);
                // The merged document is private and already validated. A shallow envelope
                // adds device-local caches without another full JSON tree/string allocation.
                JSONObject disk=new JSONObject();Iterator<String> fields=merged.mobile.keys();while(fields.hasNext()){String key=fields.next();disk.put(key,merged.mobile.get(key));}
                disk.put("catalogueCache",array(cached)).put("openWorks",array(opened)).put("pinnedWorks",new JSONArray(pinnedKeys)).put("previewKey",preview);
                File staging=new File(context.getFilesDir(),"catalog-import-staged.json");
                try(FileOutputStream stream=new FileOutputStream(staging)){ProfileTransfer.writeJson(disk,stream);stream.getFD().sync();}
                synchronized(this){if(profileRevision!=expected){staging.delete();continue;}}
                File original=file.getBaseFile(),backup=null;
                if(original.exists()){
                    backup=new File(context.getFilesDir(),"catalog-before-import-"+System.currentTimeMillis()+".json");
                    try(InputStream in=new FileInputStream(original);FileOutputStream out=new FileOutputStream(backup)){byte[] bytes=new byte[8192];int count;while((count=in.read(bytes))!=-1)out.write(bytes,0,count);out.getFD().sync();}
                }
                synchronized(this){
                    // The profile moved on meanwhile: nothing was imported, so this copy is no backup of anything.
                    if(profileRevision!=expected){staging.delete();if(backup!=null)backup.delete();continue;}
                    Map<String,?> before=prefs.getAll();Set<String> changed=new LinkedHashSet<>();
                    try{
                        if(applySettings){JSONObject imported=merged.mobile.optJSONObject("preferences");SharedPreferences.Editor edit=prefs.edit();
                            if(imported!=null){for(String field:List.of("aiMode","excludedTags","attributionPriority"))if(imported.has(field)){edit.putString(field,imported.optString(field));changed.add(field);}
                                for(String field:List.of("hideFurry","hideViewedAndSaved","hideFollowedArtists"))if(imported.has(field)){edit.putBoolean(field,imported.optBoolean(field));changed.add(field);}
                                JSONObject curation=imported.optJSONObject("curation");if(curation!=null)for(String field:List.of("enabled","popularity","personal","freshness","resolution"))if(curation.has(field)){String key="curation."+field;edit.putBoolean(key,curation.optBoolean(field));changed.add(key);}}
                            if(!edit.commit())throw new IOException("Не удалось сохранить настройки. Профиль не изменён.");
                        }
                        java.nio.file.Files.move(staging.toPath(),original.toPath(),java.nio.file.StandardCopyOption.ATOMIC_MOVE,java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                    }catch(Exception error){SharedPreferences.Editor restore=prefs.edit();for(String key:changed){Object value=before.get(key);if(value instanceof Boolean)restore.putBoolean(key,(Boolean)value);else if(value instanceof String)restore.putString(key,(String)value);else restore.remove(key);}restore.commit();staging.delete();throw error;}
                    bookmarks=prepared.bookmarks;likes=prepared.likes;history=prepared.history;follows=prepared.follows;viewedIdentities=prepared.viewed;
                    bookmarkIndex=prepared.bookmarkIndex;likedIndex=prepared.likedIndex;bookmarkTokens=bookmarkIndex.tokens();likedTokens=likedIndex.tokens();recommendationTags=prepared.choices;favoriteTags=prepared.favorites;hiddenAuthors=prepared.hidden;exposureGroups=prepared.exposures;
                    if(document.optJSONArray("likes")!=null&&document.optJSONArray("likes").length()>0)likedMetadataChanged();
                    bookmarksRevision++;visibilityRevision++;profileRevision++;warning="";dirty=urgent=false;writeFailures=0;saveFailure=false;
                }
                pruneBackups(context.getFilesDir());return merged;
            }
            throw new IOException("Профиль обновлялся во время импорта. Данные сохранены; повторите импорт.");
        }).get();}catch(ExecutionException error){Throwable cause=error.getCause();if(cause instanceof Exception)throw (Exception)cause;throw new IOException("Не удалось объединить профиль",cause);}
    }
    private static final java.util.regex.Pattern BACKUP=java.util.regex.Pattern.compile("catalog-before-import-([0-9]{1,18})\\.json");
    /** Called once the imported profile is safely in place. */
    static void pruneBackups(File directory){
        TreeMap<Long,File> copies=new TreeMap<>(Comparator.reverseOrder());File[] files=directory.listFiles();if(files==null)return;for(File candidate:files){java.util.regex.Matcher name=BACKUP.matcher(candidate.getName());if(name.matches())copies.put(Long.parseLong(name.group(1)),candidate);}
        int kept=0;for(File copy:copies.values())if(++kept>3&&!copy.delete())Log.w("ArtCatalog","Old profile copy could not be deleted: "+copy.getName());
    }
    private final class PreparedImport {
        final LinkedHashMap<String,Post> bookmarks=new LinkedHashMap<>(),likes=new LinkedHashMap<>(),history=new LinkedHashMap<>();final LinkedHashMap<String,JSONObject> follows=new LinkedHashMap<>();
        final Set<String> viewed=new LinkedHashSet<>();final SavedIdentityIndex bookmarkIndex=new SavedIdentityIndex(),likedIndex=new SavedIdentityIndex();final LinkedHashMap<String,String> choices=new LinkedHashMap<>();final LinkedHashSet<String> favorites=new LinkedHashSet<>(),hidden=new LinkedHashSet<>();List<List<String>> exposures=new ArrayList<>();
        PreparedImport(JSONObject root){
            readPosts(root.optJSONArray("bookmarks"),bookmarks);readPosts(root.optJSONArray("likes"),likes);readPosts(root.optJSONArray("history"),history);
            JSONArray values=root.optJSONArray("viewedIdentities");if(values!=null)for(int i=0;i<values.length();i++)viewed.add(values.optString(i));for(Post post:history.values())viewed.addAll(WorkGrouping.viewedTokens(post));while(history.size()>ProfileTransfer.HISTORY)history.remove(history.keySet().iterator().next());
            bookmarkIndex.reset(bookmarks.values());likedIndex.reset(likes.values());
            JSONArray authors=root.optJSONArray("follows");if(authors!=null)for(int i=0;i<authors.length();i++){JSONObject f=authors.optJSONObject(i);if(f!=null)follows.put(f.optString("key"),f);}
            JSONObject tags=root.optJSONObject("recommendationTags");if(tags!=null)for(Iterator<String> keys=tags.keys();keys.hasNext();){String key=keys.next();choices.put(key,tags.optString(key));}
            JSONArray starred=root.optJSONArray("favoriteTags");if(starred!=null)for(int i=0;i<starred.length();i++)favorites.add(starred.optString(i));
            JSONArray concealed=root.optJSONArray("hiddenAuthors");if(concealed!=null)for(int i=0;i<concealed.length();i++){String key=concealed.optString(i);int at=key.indexOf(':');if(at>0){String normalized=authorKey(key.substring(0,at),key.substring(at+1));if(!normalized.isBlank())hidden.add(normalized);}}
            JSONArray groups=root.optJSONArray("recommendationExposureGroups");if(groups!=null)for(int i=0;i<groups.length();i++){JSONArray group=groups.optJSONArray(i);if(group==null)continue;List<String> keys=new ArrayList<>();for(int j=0;j<group.length();j++)keys.add(group.optString(j));exposures=ExposureHistory.append(exposures,keys);}
        }
    }
    private static final long SAVE_DELAY=200,CACHE_DELAY=30000;private boolean urgent;
    private synchronized void persist(){
        profileRevision++;
        // A damaged profile is preserved until the user explicitly imports a replacement.
        if(!warning.isBlank())return;
        // Opening a work mutates tabs, history and follow-seen state together. Prepare
        // one large snapshot after that short burst, rather than competing with rendering.
        // A save that is already queued without being urgent belongs to the cache or was overtaken by an import.
        boolean early=!urgent&&writing&&!snapshotWriting&&writeFailures==0;dirty=urgent=true;
        if(early){if(pendingWrite!=null)pendingWrite.cancel(false);scheduleProfileWrite(SAVE_DELAY);}else if(!writing){writing=true;scheduleProfileWrite(SAVE_DELAY);}
    }
    /** Loaded pages, shown recommendations and refreshed metadata can be fetched again. They wait for the next real change, a long pause or leaving the app instead of rewriting the profile for every answer. */
    private synchronized void persistCache(){
        profileRevision++;if(!warning.isBlank())return;
        dirty=true;if(writing)return;writing=true;scheduleProfileWrite(CACHE_DELAY);
    }
    private void scheduleProfileWrite(long delay){long ticket=++writeTicket;pendingWrite=writes.schedule(()->flushProfileWrite(ticket),delay,TimeUnit.MILLISECONDS);}
    /** Bring a pending save forward on backgrounding without blocking Android's UI thread. */
    synchronized void flushPending(){
        if(!warning.isBlank()||!dirty)return;
        if(snapshotWriting){flushNextImmediately=true;return;}
        if(pendingWrite!=null&&pendingWrite.getDelay(TimeUnit.MILLISECONDS)<=0)return;
        if(pendingWrite!=null)pendingWrite.cancel(false);
        writing=true;scheduleProfileWrite(0);
    }
    private int writeFailures;private boolean saveFailure;private Runnable saveFailureListener;
    /** Called on the writer thread when saving starts to fail; the screen that can show it asks takeSaveFailure(). */
    synchronized void onSaveFailure(Runnable listener){saveFailureListener=listener;}
    synchronized boolean takeSaveFailure(){boolean unseen=saveFailure;saveFailure=false;return unseen;}
    private static long retryDelay(int failures){return Math.min(300000,2000L<<Math.min(failures-1,16));}
    private void flushProfileWrite(long ticket){
        boolean wasUrgent;synchronized(this){if(ticket!=writeTicket)return;pendingWrite=null;if(!dirty){writing=false;return;}wasUrgent=urgent;dirty=urgent=false;snapshotWriting=true;}
        Throwable failure=null;
        try{
            JSONObject snapshotObject=export();List<Post> cached,opened;Set<String> pinnedKeys;String preview;
            synchronized(this){cached=new ArrayList<>(catalogue.values());opened=new ArrayList<>(openWorks.values());pinnedKeys=new LinkedHashSet<>(pinned);preview=previewKey;}
            try{snapshotObject.put("catalogueCache",array(cached)).put("openWorks",array(opened)).put("pinnedWorks",new JSONArray(pinnedKeys)).put("previewKey",preview);}catch(JSONException ignored){}FileOutputStream stream=null;
            try{stream=file.startWrite();ProfileTransfer.writeJson(snapshotObject,stream);file.finishWrite(stream);}
            catch(Throwable e){if(stream!=null)file.failWrite(stream);throw e;}
        }catch(Throwable e){failure=e;Log.e("ArtCatalog","Profile write failed",e);}
        finally{
            Runnable notice=null;synchronized(this){
                // Nothing reached the disk: the profile is unsaved again, and full storage is not asked every 200 ms.
                snapshotWriting=false;if(failure==null){writeFailures=0;saveFailure=false;}else{dirty=true;urgent|=wasUrgent;if(++writeFailures==1){saveFailure=true;notice=saveFailureListener;}}
                if(dirty){long delay=failure!=null?retryDelay(writeFailures):flushNextImmediately?0:urgent?SAVE_DELAY:CACHE_DELAY;flushNextImmediately=false;scheduleProfileWrite(delay);}else{writing=false;flushNextImmediately=false;}
            }if(notice!=null)notice.run();
        }
    }
    String credential(String source,String key) throws Exception {
        String encoded=prefs.getString(source+"."+key,"");if(encoded.isBlank())return "";
        byte[] bytes=Base64.decode(encoded,Base64.NO_WRAP);
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,secretKey(),new GCMParameterSpec(128,Arrays.copyOfRange(bytes,0,12)));
        return new String(cipher.doFinal(Arrays.copyOfRange(bytes,12,bytes.length)),StandardCharsets.UTF_8);
    }
    void credentials(String source,String id,String apiKey) throws Exception {
        prefs.edit().putString(source+".user",encrypt(id)).putString(source+".key",encrypt(apiKey)).commit();
    }
    boolean configured(String source){return source.equals("danbooru")||source.equals("sankaku")||(!prefs.getString(source+".user","").isBlank()&&!prefs.getString(source+".key","").isBlank());}
    boolean sankakuAuthenticated(){return !prefs.getString("sankaku.access","").isBlank();}
    @Override public synchronized String accessToken() throws Exception {return credential("sankaku","access");}
    @Override public synchronized String refreshToken() throws Exception {return credential("sankaku","refresh");}
    @Override public String loginName(){return prefs.getString("sankaku.login","");}
    @Override public synchronized void saveSession(String access,String refresh,String login) throws Exception {
        String encryptedAccess=encrypt(access),encryptedRefresh=encrypt(refresh);
        if(!prefs.edit().putString("sankaku.access",encryptedAccess).putString("sankaku.refresh",encryptedRefresh).putString("sankaku.login",login).commit())throw new IOException("Не удалось сохранить вход Sankaku.");
    }
    @Override public synchronized void clearSession(){prefs.edit().remove("sankaku.access").remove("sankaku.refresh").remove("sankaku.login").commit();}
    private String encrypt(String plain) throws Exception {
        if(plain.isBlank())return "";
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.ENCRYPT_MODE,secretKey());
        byte[] value=cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8)),iv=cipher.getIV();
        byte[] all=new byte[iv.length+value.length];System.arraycopy(iv,0,all,0,iv.length);System.arraycopy(value,0,all,iv.length,value.length);
        return Base64.encodeToString(all,Base64.NO_WRAP);
    }
    private synchronized javax.crypto.SecretKey secretKey() throws Exception {
        KeyStore ks=KeyStore.getInstance("AndroidKeyStore");ks.load(null);
        String alias="artcatalog.api";
        if(!ks.containsAlias(alias)){
            KeyGenerator gen=KeyGenerator.getInstance("AES","AndroidKeyStore");
            gen.init(new KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());gen.generateKey();
        }
        return (javax.crypto.SecretKey)ks.getKey(alias,null);
    }
}
