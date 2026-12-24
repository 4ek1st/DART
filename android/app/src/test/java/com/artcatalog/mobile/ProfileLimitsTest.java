package com.artcatalog.mobile;

import org.json.*;
import org.junit.Test;
import java.util.*;
import static org.junit.Assert.*;

/** Import, the running store, the saved file and export agree on every limit, and a surplus is always reported. */
public class ProfileLimitsTest {
    private JSONObject local() throws Exception {return new JSONObject("{likes:[],bookmarks:[],history:[],follows:[],viewedIdentities:[],favoriteTags:[],recommendationTags:{},preferences:{},hiddenAuthors:[]} ");}
    private JSONObject incoming(int tags,int authors) throws Exception {JSONObject file=new JSONObject("{format:'dart-profile',version:1,likes:[],bookmarks:[],history:[],follows:[],viewedIdentities:[],favoriteTags:[],recommendationTags:{},preferences:{hiddenAuthors:[]}} ");
        for(int i=0;i<tags;i++)file.getJSONArray("favoriteTags").put("arriving "+i);for(int i=0;i<authors;i++)file.getJSONObject("preferences").getJSONArray("hiddenAuthors").put(new JSONObject().put("source","artist").put("artistId","arriving "+i));return ProfileTransfer.parse(file.toString());}
    @Test public void importStopsAtTheLimitKeepsOwnEntriesAndCountsTheRest() throws Exception {
        JSONObject phone=local();for(int i=0;i<60;i++)phone.getJSONArray("favoriteTags").put("own "+i);for(int i=0;i<300;i++)phone.getJSONArray("hiddenAuthors").put("artist:own "+i);
        ProfileTransfer.Merge merged=ProfileTransfer.merge(phone,incoming(60,300),true);JSONArray tags=merged.mobile.getJSONArray("favoriteTags"),authors=merged.mobile.getJSONArray("hiddenAuthors");
        assertEquals(100,tags.length());assertEquals("own 59",tags.getString(59));assertEquals("arriving 39",tags.getString(99));assertEquals(40,merged.added.getInt("favoriteTags"));assertEquals(20,merged.omitted.getInt("favoriteTags"));
        assertEquals(500,authors.length());assertEquals("artist:own 299",authors.getString(299));assertEquals(100,merged.omitted.getInt("hiddenAuthors"));
        ProfileTransfer.Merge repeated=ProfileTransfer.merge(merged.mobile,incoming(60,300),true);assertFalse(repeated.changed);assertEquals("A repeated import still says what is missing",20,repeated.omitted.getInt("favoriteTags"));
        assertEquals(0,ProfileTransfer.merge(local(),incoming(60,300),true).omitted.length());
    }
    @Test public void aRestartReadsEveryImportedHiddenAuthor() throws Exception {
        StoreFixture fixture=new StoreFixture();JSONArray saved=new JSONArray();for(int i=0;i<500;i++)saved.put("artist:author "+i);
        java.lang.reflect.Method read=Store.class.getDeclaredMethod("readHiddenAuthors",JSONArray.class);read.setAccessible(true);read.invoke(fixture.store,saved);assertEquals(500,fixture.store.hiddenAuthors().size());
        assertFalse("The next one is refused aloud",fixture.store.setHiddenAuthor("artist","one more",true));assertEquals(500,fixture.store.hiddenAuthors().size());
        assertTrue("An author hidden already is no surplus",fixture.store.setHiddenAuthor("artist","author 1",true));assertTrue(fixture.store.setHiddenAuthor("artist","author 1",false));assertTrue(fixture.store.setHiddenAuthor("artist","one more",true));assertTrue(fixture.store.hiddenAuthor("artist","one more"));
    }
    @Test public void aFullFavoriteTagListIsRefusedAloud() throws Exception {
        StoreFixture fixture=new StoreFixture();for(int i=0;i<100;i++)assertTrue(fixture.store.toggleFavoriteTag("tag "+i));assertFalse(fixture.store.toggleFavoriteTag("one more"));assertEquals(100,fixture.store.favoriteTags().size());
        assertTrue("Removing always works",fixture.store.toggleFavoriteTag("tag 5"));assertTrue(fixture.store.toggleFavoriteTag("one more"));
    }
    @Test(timeout=20000) public void aVeryLongViewingHistoryStaysExportable() throws Exception {
        JSONObject phone=local();for(int i=0;i<200025;i++)phone.getJSONArray("viewedIdentities").put("key:danbooru:"+i);ProfileTransfer.Omissions left=new ProfileTransfer.Omissions();
        JSONArray viewed=ProfileTransfer.parse(ProfileTransfer.export(phone,left).toString()).getJSONArray("viewedIdentities");assertEquals(200000,viewed.length());assertEquals("The oldest marks give way","key:danbooru:25",viewed.getString(0));assertEquals("key:danbooru:200024",viewed.getString(199999));
        assertEquals(25,left.names("viewedIdentities").size());assertEquals("Nothing is removed from the phone",200025,phone.getJSONArray("viewedIdentities").length());
    }
}
