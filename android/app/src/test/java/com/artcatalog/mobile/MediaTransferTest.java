package com.artcatalog.mobile;

import org.junit.Test;
import java.io.*;
import java.net.*;
import java.util.*;
import static org.junit.Assert.*;

/** Saving an original uses the transfer that shows it: same redirects, same Referer, same allowed hosts. */
public class MediaTransferTest {
    private static final String ORIGINAL="https://cdn.donmai.us/original/01/23/neutral.jpg";
    private final Map<String,String> answers=new LinkedHashMap<>();private final List<Fake> opened=new ArrayList<>();
    private final class Fake extends HttpURLConnection {
        final Map<String,String> headers=new HashMap<>();boolean closed;final String answer;
        Fake(String url) throws IOException {super(new URL(url));answer=answers.getOrDefault(url,"404");opened.add(this);}
        @Override public void setRequestProperty(String name,String value){headers.put(name,value);}@Override public int getResponseCode(){return answer.startsWith(">")?302:Integer.parseInt(answer);}
        @Override public String getHeaderField(String name){return name.equalsIgnoreCase("Location")&&answer.startsWith(">")&&answer.length()>1?answer.substring(1):null;}
        @Override public void disconnect(){closed=true;}@Override public boolean usingProxy(){return false;}@Override public void connect(){}
    }
    private void refused(String url){int before=opened.size();try{MediaTransfer.open(Fake::new,url);fail("Accepted "+url);}catch(IOException expected){}for(Fake connection:opened.subList(before,opened.size()))assertTrue("A failed attempt stays open",connection.closed);}
    @Test public void aRedirectWithinTheAllowedHostsIsFollowedWithEachHostsOwnReferer() throws Exception {
        answers.put(ORIGINAL,">/moved/neutral.jpg");answers.put("https://cdn.donmai.us/moved/neutral.jpg",">https://img3.gelbooru.com/images/neutral.jpg");answers.put("https://img3.gelbooru.com/images/neutral.jpg","200");
        HttpURLConnection result=MediaTransfer.open(Fake::new,ORIGINAL);assertEquals("https://img3.gelbooru.com/images/neutral.jpg",result.getURL().toString());assertEquals(3,opened.size());
        assertEquals("https://danbooru.donmai.us/",opened.get(0).headers.get("Referer"));assertEquals("https://danbooru.donmai.us/",opened.get(1).headers.get("Referer"));assertEquals("Another site never learns where the request came from","https://gelbooru.com/",opened.get(2).headers.get("Referer"));
        assertTrue(opened.get(0).closed);assertTrue(opened.get(1).closed);assertFalse(opened.get(2).closed);for(Fake connection:opened)assertEquals(Set.of("Referer","Accept-Encoding"),connection.headers.keySet());
    }
    @Test public void otherHostsAreNeverContacted(){
        for(String target:List.of("https://example.org/neutral.jpg","http://cdn.donmai.us/neutral.jpg","https://cdn.donmai.us.example.org/neutral.jpg","https://user:secret@cdn.donmai.us/neutral.jpg","//127.0.0.1/neutral.jpg")){answers.put(ORIGINAL,">"+target);opened.clear();refused(ORIGINAL);assertEquals(target,1,opened.size());}
        opened.clear();refused("https://example.org/neutral.jpg");assertEquals(0,opened.size());
    }
    @Test public void endlessAndBrokenRedirectsEnd(){
        answers.put(ORIGINAL,">"+ORIGINAL);refused(ORIGINAL);assertEquals(4,opened.size());answers.put(ORIGINAL,">");opened.clear();refused(ORIGINAL);assertEquals(1,opened.size());
        for(String status:List.of("403","404","500","206")){answers.put(ORIGINAL,status);refused(ORIGINAL);}
    }
}
