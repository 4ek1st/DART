package com.artcatalog.mobile;

import org.junit.Test;
import java.util.*;
import static org.junit.Assert.*;

/** Bookmarks and Liked hold thousands of works: an unchanged list is not filled again, and a changed one is not analysed address by address. */
public class SavedListCostTest {
    private static Post saved(int id){Post p=StoreFixture.post(id,"sky");p.preview="https://cdn.donmai.us/720x720/"+id+".webp";p.smallPreview="https://cdn.donmai.us/180x180/"+id+".jpg";p.image="https://cdn.donmai.us/sample/"+id+".jpg";p.original="https://cdn.donmai.us/original/"+id+".jpg";return p;}
    @Test public void theMarkerChangesWithEverythingTheListShows() throws Exception {
        StoreFixture fixture=new StoreFixture();Store store=fixture.store;store.toggle(saved(1));Object marker=store.bookmarksMarker("general");assertEquals(marker,store.bookmarksMarker("general"));
        store.visit(saved(9));store.like(saved(8));store.remember(List.of(saved(7)));store.refreshCachedPost(saved(7));assertEquals("Viewing and liking other works does not touch the list",marker,store.bookmarksMarker("general"));
        List<Runnable> changes=List.of(()->store.toggle(saved(2)),()->store.toggle(saved(2)),()->store.refreshCachedPost(saved(1)),()->store.setHiddenAuthor("artist","someone",true),()->fixture.prefs.put("aiMode","generated"),()->fixture.prefs.put("excludedTags","sky"),()->fixture.prefs.put("hideFurry",true));
        for(int i=0;i<changes.size();i++){changes.get(i).run();Object next=store.bookmarksMarker("general");assertNotEquals("Change "+i,marker,next);marker=next;}assertNotEquals(marker,store.bookmarksMarker("all"));
    }
    @Test public void aRenewedAddressIsCheckedAgain(){
        Post p=saved(1);assertTrue(p.previewUsable());assertFalse(p.isVideo());p.preview="http://cdn.donmai.us/720x720/1.webp";assertFalse(p.previewUsable());p.preview="https://v.sankakucomplex.com/preview/1.jpg?e=1&m=new";assertTrue(p.previewUsable());p.preview="";assertFalse(p.previewUsable());
        for(String video:List.of("https://cdn.donmai.us/original/a.mp4","https://cdn.donmai.us/original/a.WEBM?e=1&m=2","x.m4v")){p.image=video;assertTrue(video,p.isVideo());}
        for(String still:List.of("https://cdn.donmai.us/original/mp4.jpg","https://cdn.donmai.us/original/a.mp4.jpg","https://cdn.donmai.us/original/a.mp4x","","https://cdn.donmai.us/a.jpg?name=b.mp4x")){p.image=still;assertFalse(still,p.isVideo());}
    }
    @Test public void refreshingAKnownListDoesNotParseItsAddresses() throws Exception {
        List<Post> posts=new ArrayList<>();for(int i=0;i<2000;i++)posts.add(saved(i));FeedPresentation presentation=new FeedPresentation();java.util.function.Function<Post,String> preview=p->p.isVideo()||p.previewUsable()?p.preview:"";
        presentation.update(posts,preview,url->false);long bytes=ContentFilterTest.allocated(()->presentation.update(posts,preview,url->false));assertEquals(posts.get(5).preview,presentation.preview(posts.get(5)));
        assertTrue("Refreshing 2000 cards allocated "+bytes/1024+" KB",bytes<2000*1500);
    }
    @Test public void aShiftedListIsRefreshedPlainlyAndASmallChangeStaysPrecise(){
        List<Integer> before=new ArrayList<>();for(int i=0;i<1500;i++)before.add(i);List<Integer> shifted=new ArrayList<>();for(int i=0;i<1500;i++)shifted.add(i+5000);
        assertEquals(1500,FeedViewport.changedSpan(1500,1500,(a,b)->before.get(a).equals(shifted.get(b))));List<Integer> inserted=new ArrayList<>(before);inserted.add(700,-1);assertEquals(1,FeedViewport.changedSpan(1500,1501,(a,b)->before.get(a).equals(inserted.get(b))));
        assertEquals(0,FeedViewport.changedSpan(1500,1500,(a,b)->before.get(a).equals(before.get(b))));assertEquals(1500,FeedViewport.changedSpan(1500,0,(a,b)->true));assertEquals("Equal neighbours are not counted twice",1,FeedViewport.changedSpan(3,2,(a,b)->true));
    }
}
