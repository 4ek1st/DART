package com.artcatalog.mobile;

import org.junit.Test;
import java.util.*;
import static org.junit.Assert.*;

/** One artist's uploads without links or characters are all compared with each other; their tags are prepared once. */
public class WorkGroupingCostTest {
    private static final class ObservedTags extends ArrayList<String> {int reads;@Override public Iterator<String> iterator(){reads++;return super.iterator();}@Override public Object[] toArray(){reads++;return super.toArray();}}
    private List<Post> profile(int count,Random random){List<Post> works=new ArrayList<>();for(int i=0;i<count;i++){Post p=new Post();p.source="danbooru";p.id=String.valueOf(1000+i*50);p.rating="g";p.artistTag="neutral_artist";p.uploaderId="uploader";p.published=java.time.Instant.ofEpochSecond(1700000000L+i*5000L).toString();
        ObservedTags tags=new ObservedTags();Set<String> chosen=new LinkedHashSet<>();while(chosen.size()<20)chosen.add("tag_"+random.nextInt(400));tags.addAll(chosen);tags.reads=0;p.tags=tags;works.add(p);}return works;}
    @Test public void aLongProfileReadsEachTagListAConstantNumberOfTimes(){
        List<Post> works=profile(160,new Random(7));assertEquals(160,WorkGrouping.group(List.of(),works).size());
        int most=0;for(Post p:works)most=Math.max(most,((ObservedTags)p.tags).reads);assertTrue("One work's tags were read "+most+" times for a profile of 160",most<=8);
    }
    private static boolean reference(Collection<String> a,Collection<String> b,int minimum,double ratio){Set<String> first=new HashSet<>(a),second=new HashSet<>(b);int common=0;for(String tag:first)if(second.contains(tag))common++;return common>=minimum&&common/(double)(first.size()+second.size()-common)>=ratio;}
    @Test public void preparedSetsDecideExactlyLikeFreshOnes() throws Exception {
        java.lang.reflect.Method overlap;try{overlap=WorkGrouping.class.getDeclaredMethod("overlap",Set.class,Set.class,int.class,double.class);}catch(NoSuchMethodException missing){throw new AssertionError("Prepared sets are not compared directly",missing);}overlap.setAccessible(true);
        Random random=new Random(11);int matches=0;for(int i=0;i<20000;i++){int size=random.nextInt(50),pool=size+1+random.nextInt(12);Set<String> a=new HashSet<>(),b=new HashSet<>();for(int j=0;j<size;j++){a.add("t"+random.nextInt(pool));b.add("t"+random.nextInt(pool));}if(random.nextBoolean())for(String tag:a)if(random.nextInt(10)>0)b.add(tag);
            int minimum=random.nextBoolean()?12:3;double ratio=new double[]{.78,.65,.58,.9}[random.nextInt(4)];boolean expected=reference(a,b,minimum,ratio);if(expected)matches++;assertEquals(expected,overlap.invoke(null,a,b,minimum,ratio));}
        assertTrue("The sample covers both answers",matches>1000&&matches<19000);
    }
}
