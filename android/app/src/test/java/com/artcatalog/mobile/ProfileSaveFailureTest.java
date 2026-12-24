package com.artcatalog.mobile;

import org.junit.*;
import org.junit.rules.TemporaryFolder;
import java.io.*;
import java.util.*;
import static org.junit.Assert.*;

/** Full storage: nothing may be forgotten, retries slow down, and the user hears about it once. */
public class ProfileSaveFailureTest {
    @Rule public final TemporaryFolder folder=new TemporaryFolder();
    private StoreFixture store() throws Exception {return new StoreFixture().connect(new File(folder.getRoot(),"catalog.json"));}
    @Test public void aFailedSaveIsRetriedWithAGrowingDelayAndLosesNothing() throws Exception {
        StoreFixture fixture=store();fixture.disk.failure=new IOException("No space left on device");fixture.store.like(StoreFixture.post(1));List<Long> delays=new ArrayList<>();
        for(int i=0;i<12;i++){long delay=fixture.writes.run();assertTrue("Attempt "+i+" was not followed by another one",delay>=0);delays.add(delay);}
        assertTrue("First retry comes soon: "+delays,delays.get(0)>=1000&&delays.get(0)<=5000);for(int i=1;i<delays.size();i++)assertTrue(""+delays,delays.get(i)>=delays.get(i-1));assertTrue(""+delays,delays.get(3)>=delays.get(0)*4);assertTrue("It never gives up: "+delays,delays.get(11)<=300000);
        int queued=fixture.writes.saves.size();fixture.store.like(StoreFixture.post(2));assertEquals("A new change does not hammer full storage",queued,fixture.writes.saves.size());
        fixture.disk.failure=null;assertEquals(-1,fixture.writes.run());assertTrue(fixture.disk.text().contains("danbooru:1"));assertTrue(fixture.disk.text().contains("danbooru:2"));
        fixture.store.like(StoreFixture.post(3));assertEquals("Normal saving is back",200,fixture.writes.last().delay);
    }
    @Test public void leavingTheAppTriesAgainAtOnce() throws Exception {
        StoreFixture fixture=store();fixture.disk.failure=new IOException("No space left on device");fixture.store.like(StoreFixture.post(1));fixture.writes.run();fixture.disk.failure=null;
        fixture.store.flushPending();assertEquals(0,fixture.writes.last().delay);assertEquals(-1,fixture.writes.run());assertTrue(fixture.disk.text().contains("danbooru:1"));
    }
    @Test public void unexpectedErrorsAreHandledLikeFullStorage() throws Exception {
        for(Throwable failure:List.of(new IllegalStateException("unexpected"),new OutOfMemoryError("test"))){StoreFixture fixture=store();fixture.disk.failure=failure;fixture.store.like(StoreFixture.post(1));assertTrue(""+failure,fixture.writes.run()>=1000);fixture.disk.failure=null;assertEquals(-1,fixture.writes.run());assertEquals(1,fixture.disk.saved);}
    }
    @Test public void theUserIsToldOncePerProblem() throws Exception {
        StoreFixture fixture=store();int[] told={0};fixture.store.onSaveFailure(()->told[0]++);assertFalse(fixture.store.takeSaveFailure());
        fixture.disk.failure=new IOException("No space left on device");fixture.store.like(StoreFixture.post(1));for(int i=0;i<4;i++)fixture.writes.run();
        assertEquals(1,told[0]);assertTrue(fixture.store.takeSaveFailure());assertFalse("One notice, not one per retry",fixture.store.takeSaveFailure());
        fixture.disk.failure=null;fixture.writes.run();assertFalse(fixture.store.takeSaveFailure());
        fixture.disk.failure=new IOException("again");fixture.store.like(StoreFixture.post(2));fixture.writes.run();assertEquals(2,told[0]);fixture.disk.failure=null;fixture.writes.run();assertFalse("A problem solved meanwhile needs no notice",fixture.store.takeSaveFailure());
    }
}
