package com.artcatalog.mobile;

import org.json.*;
import org.junit.Test;
import java.util.*;
import static org.junit.Assert.*;

/** Export is the only backup: one unusual record may never block it, and nothing may go missing unnoticed. */
public class ProfileExportOmissionsTest {
    private JSONObject local() throws Exception {return new JSONObject("{likes:[],bookmarks:[],history:[],follows:[],viewedIdentities:[],favoriteTags:[],recommendationTags:{},preferences:{},hiddenAuthors:[]} ");}
    private JSONObject post(int id,String title) throws Exception {return new JSONObject().put("source","danbooru").put("id",String.valueOf(id)).put("title",title).put("tags",new JSONArray()).put("images",new JSONArray());}
    private JSONObject artist(String tag) throws Exception {return new JSONObject().put("key","artist:"+tag).put("tag",tag).put("source","").put("name",tag.replace('_',' '));}
    private JSONObject export(JSONObject mobile,ProfileTransfer.Omissions left) throws Exception {return ProfileTransfer.parse(ProfileTransfer.export(mobile,left).toString());}
    @Test public void unusualAuthorsAreLeftOutAndNamed() throws Exception {
        JSONObject phone=local();for(String tag:List.of("plain_artist","artist:name","100%","gin'ichi"))phone.getJSONArray("follows").put(artist(tag));phone.getJSONArray("follows").put(new JSONObject("{key:'gelbooru:a*b',tag:'user:a*b',source:'gelbooru',name:'a*b'}"));
        phone.put("hiddenAuthors",new JSONArray().put("artist:good one").put("artist:bad:one").put("rule34:x~y"));ProfileTransfer.Omissions left=new ProfileTransfer.Omissions();JSONObject file=export(phone,left);
        assertEquals(2,file.getJSONArray("follows").length());assertEquals("gin'ichi",file.getJSONArray("follows").getJSONObject(1).getString("artistId"));assertEquals(1,file.getJSONObject("preferences").getJSONArray("hiddenAuthors").length());
        assertEquals(Set.of("artist:name","100%","a*b"),left.names("follows"));assertEquals(Set.of("bad:one","x~y"),left.names("hiddenAuthors"));assertFalse(left.isEmpty());
    }
    @Test public void aCrowdPictureKeepsAShortenedTitleInEveryList() throws Exception {
        String title="character name, ".repeat(66)+"\uD83C\uDFA8".repeat(40);assertTrue(title.length()>999);JSONObject phone=local();phone.getJSONArray("likes").put(post(1,title)).put(post(2,"Short"));
        phone.getJSONArray("bookmarks").put(post(3,title).put("memberKeys",new JSONArray().put("danbooru:3").put("danbooru:4")).put("groupingVersion",2).put("groupMembers",new JSONArray().put(post(3,title)).put(post(4,"x".repeat(1500)))));phone.getJSONArray("history").put(post(1,title));
        ProfileTransfer.Omissions left=new ProfileTransfer.Omissions();JSONObject file=export(phone,left);String cut=file.getJSONArray("likes").getJSONObject(0).getString("title");
        assertTrue(cut.length()<=999&&cut.length()>=990);assertTrue(title.startsWith(cut.substring(0,cut.length()-1)));assertTrue(cut.endsWith("\u2026"));assertFalse("No half of a character pair remains",Character.isHighSurrogate(cut.charAt(cut.length()-2)));
        assertEquals("Short",file.getJSONArray("likes").getJSONObject(1).getString("title"));assertEquals(1,file.getJSONArray("bookmarks").length());assertEquals(2,file.getJSONArray("bookmarks").getJSONObject(0).getJSONArray("groupMembers").length());assertEquals(1,file.getJSONArray("history").length());
        assertEquals("Each work counts once",Set.of("danbooru:1","danbooru:3"),left.names("titles"));
    }
    @Test public void aWorkTheFormatCannotHoldIsNamedInsteadOfBlockingTheRest() throws Exception {
        JSONObject phone=local();phone.getJSONArray("bookmarks").put(post(1,"Good")).put(post(2,"Odd").put("relatedQuery","q".repeat(300))).put(post(3,"Good too"));phone.getJSONObject("recommendationTags").put("sky","priority");
        ProfileTransfer.Omissions left=new ProfileTransfer.Omissions();JSONObject file=export(phone,left);assertEquals(2,file.getJSONArray("bookmarks").length());assertEquals(Set.of("danbooru:2"),left.names("bookmarks"));assertEquals("priority",file.getJSONObject("recommendationTags").getString("sky"));
        assertTrue(left.names("likes").isEmpty());
    }
    @Test public void longListsAreCutToTheFormatAndCounted() throws Exception {
        JSONObject phone=local();for(int i=0;i<2003;i++)phone.getJSONArray("follows").put(artist("artist_"+i));for(int i=0;i<104;i++)phone.getJSONArray("favoriteTags").put("tag "+i);for(int i=0;i<505;i++)phone.getJSONArray("hiddenAuthors").put("artist:hidden "+i);
        ProfileTransfer.Omissions left=new ProfileTransfer.Omissions();JSONObject file=export(phone,left);assertEquals(2000,file.getJSONArray("follows").length());assertEquals(3,left.names("follows").size());assertEquals(100,file.getJSONArray("favoriteTags").length());assertEquals(4,left.names("favoriteTags").size());assertEquals(500,file.getJSONObject("preferences").getJSONArray("hiddenAuthors").length());assertEquals(5,left.names("hiddenAuthors").size());
    }
    @Test public void anOrdinaryProfileReportsNothing() throws Exception {
        JSONObject phone=local();phone.getJSONArray("likes").put(post(1,"One"));phone.getJSONArray("follows").put(artist("plain_artist"));phone.getJSONArray("hiddenAuthors").put("artist:someone");phone.getJSONArray("favoriteTags").put("sky");
        ProfileTransfer.Omissions left=new ProfileTransfer.Omissions();export(phone,left);assertTrue(left.isEmpty());
    }
    @Test public void anImportedFileIsStillCheckedStrictly() throws Exception {
        JSONObject phone=local().put("format","artcatalog-mobile").put("version",2);phone.getJSONArray("follows").put(artist("artist:name"));
        try{ProfileTransfer.parse(phone.toString());fail("An import must not drop records without a word");}catch(IllegalArgumentException expected){}
    }
}
