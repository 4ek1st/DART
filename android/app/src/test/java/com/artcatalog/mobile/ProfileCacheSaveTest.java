package com.artcatalog.mobile;

import org.junit.*;
import org.junit.rules.TemporaryFolder;
import java.io.*;
import java.util.*;
import static org.junit.Assert.*;

/** Loaded pages only change a small cache; they may not rewrite the whole profile every second. */
public class ProfileCacheSaveTest {
    @Rule public final TemporaryFolder folder=new TemporaryFolder();
    private StoreFixture store() throws Exception {return new StoreFixture().connect(new File(folder.getRoot(),"catalog.json"));}
    @Test public void aBurstOfLoadedPagesWaitsForOneLateSave() throws Exception {
        StoreFixture fixture=store();for(int i=0;i<20;i++)fixture.store.remember(List.of(StoreFixture.post(i)));fixture.store.markSuggested(List.of(StoreFixture.post(3)));fixture.store.refreshCachedPost(StoreFixture.post(4));
        assertEquals("One save for the whole burst",1,fixture.writes.saves.size());assertTrue("Scrolling rewrites the profile after "+fixture.writes.last().delay+" ms",fixture.writes.last().delay>=20000);
        assertEquals(-1,fixture.writes.run());assertTrue(fixture.disk.text().contains("danbooru:19"));
    }
    @Test public void aLikeOrBookmarkKeepsItsShortDelayAndBringsAWaitingSaveForward() throws Exception {
        StoreFixture fixture=store();fixture.store.remember(List.of(StoreFixture.post(1)));StoreFixture.Writes.Save late=fixture.writes.last();
        fixture.store.like(StoreFixture.post(2));assertTrue(late.isCancelled());assertEquals(200,fixture.writes.last().delay);fixture.store.toggle(StoreFixture.post(3));fixture.store.remember(List.of(StoreFixture.post(5)));assertEquals(2,fixture.writes.saves.size());
        assertEquals(-1,fixture.writes.run());assertEquals(1,fixture.disk.attempts);assertTrue(fixture.disk.text().contains("danbooru:2"));
        fixture.store.remember(List.of(StoreFixture.post(6)));assertTrue("After that save only the cache changed again",fixture.writes.last().delay>=20000);
    }
    @Test public void leavingTheAppSavesTheCacheAtOnce() throws Exception {
        StoreFixture fixture=store();fixture.store.remember(List.of(StoreFixture.post(1)));fixture.store.flushPending();assertEquals(0,fixture.writes.last().delay);assertEquals(-1,fixture.writes.run());assertTrue(fixture.disk.text().contains("danbooru:1"));
    }
    @Test public void aSaveQueuedBeforeAnImportDoesNotDelayTheNextLike() throws Exception {
        StoreFixture fixture=store();fixture.store.remember(List.of(StoreFixture.post(1)));fixture.set("dirty",false); // An import wrote everything meanwhile.
        fixture.store.like(StoreFixture.post(2));assertEquals(200,fixture.writes.last().delay);assertEquals(-1,fixture.writes.run());assertTrue(fixture.disk.text().contains("danbooru:2"));
    }
    @Test public void aFailedSaveOfALikeStaysUrgent() throws Exception {
        StoreFixture fixture=store();fixture.disk.failure=new IOException("full");fixture.store.like(StoreFixture.post(1));assertTrue(fixture.writes.run()<=5000);
        int queued=fixture.writes.saves.size();fixture.store.remember(List.of(StoreFixture.post(2)));fixture.store.like(StoreFixture.post(3));assertEquals(queued,fixture.writes.saves.size());
    }
}
