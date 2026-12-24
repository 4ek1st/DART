package com.artcatalog.mobile;

import org.json.*;
import org.junit.Test;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.Assert.*;

/** What a visit to Following already knows is collected beside the interface, without a private copy of the whole viewing history. */
public class FollowingSnapshotCostTest {
    private StoreFixture fixture(int viewed,int follows) throws Exception {
        StoreFixture fixture=new StoreFixture();@SuppressWarnings("unchecked") Set<String> marks=(Set<String>)fixture.get("viewedIdentities");for(int i=0;i<viewed;i++)marks.add("key:danbooru:"+i);
        @SuppressWarnings("unchecked") Map<String,JSONObject> authors=(Map<String,JSONObject>)fixture.get("follows");
        for(int i=0;i<follows;i++){JSONArray seen=new JSONArray();for(int j=0;j<40;j++)seen.put("danbooru:"+(1000000+i*100+j));String tag="artist_"+i;authors.put("artist:"+tag,new JSONObject().put("key","artist:"+tag).put("tag",tag).put("source","").put("followedAt","2026-01-01T00:00:00Z").put("seen",seen).put("seenKeys",new JSONObject().put("general",new JSONArray().put("gelbooru:"+i))).put("seenAtSources",new JSONObject().put("general",new JSONObject().put("danbooru","2026-02-0"+(1+i%9)+"T00:00:00Z"))));}
        return fixture;
    }
    @Test public void repeatedVisitsShareOneSetOfKnownWorks() throws Exception {
        StoreFixture fixture=fixture(50000,30);Set<?> first=null;for(FollowingOrder.NewSnapshot snapshot:fixture.store.followingSnapshots("general",1000).values()){if(first==null)first=snapshot.known;assertTrue("Every author shares one set",first==snapshot.known);}
        Set<?> shared=first;long bytes=ContentFilterTest.allocated(()->assertTrue("Unchanged history is not copied again",shared==fixture.store.followingSnapshots("general",2000).get("artist:artist_3").known));
        assertTrue("A second visit allocated "+bytes/1024+" KB",bytes<1024*1024);
        fixture.store.visit(StoreFixture.post(60000));Set<String> next=fixture.store.followingSnapshots("general",3000).get("artist:artist_3").known;assertTrue(next.contains("key:danbooru:60000"));assertFalse("The earlier visit keeps what it knew",first.contains("key:danbooru:60000"));
    }
    @Test public void aSnapshotKeepsTheStateOfItsVisit() throws Exception {
        StoreFixture fixture=fixture(5,2);FollowingOrder.NewSnapshot visit=fixture.store.followingSnapshots("general",1234567).get("artist:artist_1");assertEquals(1234567,visit.startedAt);assertEquals(41,visit.seen.size());assertTrue(visit.seen.contains("gelbooru:1"));assertEquals(Long.valueOf(java.time.Instant.parse("2026-02-02T00:00:00Z").toEpochMilli()),visit.cutoffs.get("danbooru"));
        Post work=StoreFixture.post(77);work.artistTag="artist_1";work.artistTags=List.of("artist_1");fixture.store.markSeen(work);assertFalse(visit.seen.contains("danbooru:77"));assertTrue(fixture.store.followingSnapshots("general",2).get("artist:artist_1").seen.contains("danbooru:77"));
    }
    @Test public void theInterfaceCanUseTheStoreWhileALongSnapshotIsBuilt() throws Exception {
        StoreFixture fixture=fixture(10,1);CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);
        // The configured-source check belongs to the calculation, not to the short copy under the lock.
        fixture.set("prefs",java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),new Class<?>[]{android.content.SharedPreferences.class},(proxy,method,args)->{if(args!=null&&"source".equals(args[0])){entered.countDown();release.await(5,TimeUnit.SECONDS);}return args[1];}));
        ExecutorService threads=Executors.newFixedThreadPool(2);
        try{Future<?> snapshot=threads.submit(()->fixture.store.followingSnapshots("general",1));assertTrue(entered.await(2,TimeUnit.SECONDS));Future<Boolean> card=threads.submit(()->fixture.store.liked(StoreFixture.post(1)));
            try{assertFalse(card.get(1,TimeUnit.SECONDS));}catch(TimeoutException blocked){fail("Drawing a card waits for the snapshot");}release.countDown();snapshot.get(2,TimeUnit.SECONDS);
        }finally{release.countDown();threads.shutdownNow();}
    }
}
