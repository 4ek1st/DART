package com.artcatalog.mobile;

import org.junit.Test;
import java.util.*;
import static org.junit.Assert.*;

/** Hiding AI works decides per tag for a complete saved library, so it must stay cheap and follow every settings change. */
public class ContentFilterTest {
    private static Post post(String... tags){Post p=new Post();p.source="danbooru";p.id="1";p.tags=new ArrayList<>(List.of(tags));return p;}
    static long allocated(Runnable work) throws Exception {
        Object bean=Class.forName("java.lang.management.ManagementFactory").getMethod("getThreadMXBean").invoke(null);
        java.lang.reflect.Method bytes=Class.forName("com.sun.management.ThreadMXBean").getMethod("getThreadAllocatedBytes",long.class);
        long id=Thread.currentThread().getId(),before=(Long)bytes.invoke(bean,id);work.run();return (Long)bytes.invoke(bean,id)-before;
    }
    @Test public void aMarkerCoversTheWholeTagOrItsFirstWords(){
        for(String tag:List.of("ai-generated","AI_generated_background","stable_diffusion","novelai","midjourney_v6","made_with_ai"))assertTrue(tag,CatalogLogic.hidden(post("sky",tag),"generated",List.of()));
        for(String tag:List.of("ai_generatedish","novelaix","ai","ai_assisted","not_ai_generated","midjourneys"))assertFalse(tag,CatalogLogic.hidden(post("sky",tag),"generated",List.of()));
        assertTrue(CatalogLogic.hidden(post("ai_assisted_lineart"),"generated-and-assisted",List.of()));
    }
    @Test public void filteringALibraryDoesNotBuildAStringForEveryMarkerAndTag() throws Exception {
        List<Post> library=new ArrayList<>();for(int i=0;i<1000;i++){Post p=post();for(int j=0;j<46;j++)p.tags.add("sample tag "+(i*7+j)%4000);library.add(p);}
        Runnable pass=()->{for(Post p:library)assertFalse(CatalogLogic.hidden(p,"generated-and-assisted",List.of("excluded tag")));};pass.run();
        long bytes=allocated(pass);assertTrue("A repeated pass over 1000 works allocated "+bytes/1024+" KB",bytes<8L*1024*1024);
    }
    @Test public void rememberedDecisionsFollowSettingsAndTags() throws Exception {
        StoreFixture fixture=new StoreFixture();Post plain=StoreFixture.post(1,"sky"),generated=StoreFixture.post(2,"sky","ai-generated"),assisted=StoreFixture.post(3,"ai_assisted"),animal=StoreFixture.post(4,"anthro");
        List<Post> all=List.of(plain,generated,assisted,animal);assertEquals(all,fixture.store.visible(all,false));
        fixture.prefs.put("aiMode","generated");assertEquals(List.of(plain,assisted,animal),fixture.store.visible(all,false));
        fixture.prefs.put("aiMode","generated-and-assisted");assertEquals(List.of(plain,animal),fixture.store.visible(all,false));
        fixture.prefs.put("hideFurry",true);assertEquals(List.of(plain),fixture.store.visible(all,false));
        fixture.prefs.put("excludedTags","SKY");assertEquals(List.of(),fixture.store.visible(all,false));assertTrue(fixture.store.isHidden(plain));
        fixture.prefs.clear();assertEquals(all,fixture.store.visible(all,false));assertFalse(fixture.store.isHidden(plain));
        fixture.prefs.put("aiMode","generated");assertFalse(fixture.store.isHidden(plain));plain.tags.add("stable_diffusion");assertTrue("New tags are judged at once",fixture.store.isHidden(plain));plain.tags=new ArrayList<>(List.of("sky"));assertFalse(fixture.store.isHidden(plain));
    }
    @Test public void aStoreFiltersARepeatedLibraryWithoutWorkPerTag() throws Exception {
        StoreFixture fixture=new StoreFixture();fixture.prefs.put("aiMode","generated-and-assisted");fixture.prefs.put("excludedTags","excluded tag");
        List<Post> library=new ArrayList<>();for(int i=0;i<1000;i++){Post p=StoreFixture.post(i);for(int j=0;j<46;j++)p.tags.add("sample-tag "+(i*7+j)%30000);library.add(p);}
        assertEquals(1000,fixture.store.visible(library,false).size());int[] shown={0};long bytes=allocated(()->shown[0]=fixture.store.visible(library,false).size());
        assertEquals(1000,shown[0]);assertTrue("Opening the same library again allocated "+bytes/1024+" KB",bytes<1024*1024);
    }
}
