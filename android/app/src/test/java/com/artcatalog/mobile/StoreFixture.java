package com.artcatalog.mobile;

import android.content.SharedPreferences;
import java.io.*;
import java.lang.reflect.*;
import java.util.*;
import java.util.concurrent.*;

/** A real Store over in-memory state; preferences are a plain map and nothing is written unless a test connects a file. */
final class StoreFixture {
    final Map<String,Object> prefs=new HashMap<>();final Store store;
    StoreFixture() throws Exception {
        Class<?> unsafeType=Class.forName("sun.misc.Unsafe");Field singleton=unsafeType.getDeclaredField("theUnsafe");singleton.setAccessible(true);
        store=(Store)unsafeType.getMethod("allocateInstance",Class.class).invoke(singleton.get(null),Store.class);
        set("warning","Isolated test: disk writes disabled");
        for(String name:List.of("bookmarks","likes","history","catalogue","openWorks","follows","recommendationTags"))set(name,new LinkedHashMap<>());
        for(String name:List.of("hiddenAuthors","viewedIdentities","recentSuggestions","favoriteTags","pinned"))set(name,new LinkedHashSet<String>());
        set("searches",new ArrayList<String>());set("exposureGroups",new ArrayList<List<String>>());set("previewKey","");set("tastePreparation",new Object());set("knownTokens",Set.of());set("knownTokensRevision",Long.MIN_VALUE);
        for(String name:List.of("bookmark","liked")){Store.SavedIdentityIndex index=new Store.SavedIdentityIndex();set(name+"Index",index);set(name+"Tokens",index.tokens());}
        SharedPreferences.Editor[] editor={null};editor[0]=(SharedPreferences.Editor)Proxy.newProxyInstance(StoreFixture.class.getClassLoader(),new Class<?>[]{SharedPreferences.Editor.class},(proxy,method,args)->{
            if(method.getName().startsWith("put"))prefs.put((String)args[0],args[1]);else if(method.getName().equals("remove"))prefs.remove((String)args[0]);else if(method.getName().equals("commit"))return true;else if(method.getName().equals("apply"))return null;return editor[0];});
        set("prefs",Proxy.newProxyInstance(StoreFixture.class.getClassLoader(),new Class<?>[]{SharedPreferences.class},(proxy,method,args)->{
            if(method.getName().equals("getAll"))return new HashMap<>(prefs);if(method.getName().equals("edit"))return editor[0];if(method.getName().startsWith("get"))return prefs.getOrDefault((String)args[0],args[1]);return null;}));
    }
    void set(String name,Object value) throws Exception {Field field=Store.class.getDeclaredField(name);field.setAccessible(true);field.set(store,value);}
    Object get(String name) throws Exception {Field field=Store.class.getDeclaredField(name);field.setAccessible(true);return field.get(store);}
    /** Scheduled saves wait here until a test runs them. */
    static final class Writes extends AbstractExecutorService implements ScheduledExecutorService {
        static final class Save extends FutureTask<Void> implements ScheduledFuture<Void> {final long delay;Save(Runnable job,long delay){super(job,null);this.delay=delay;}public long getDelay(TimeUnit unit){return unit.convert(delay,TimeUnit.MILLISECONDS);}public int compareTo(Delayed other){return 0;}}
        final List<Save> saves=new ArrayList<>();
        Save last(){return saves.get(saves.size()-1);}
        long run() throws Exception {Save save=last();save.run();save.get();return last()==save?-1:last().delay;}
        public ScheduledFuture<?> schedule(Runnable job,long delay,TimeUnit unit){Save save=new Save(job,unit.toMillis(delay));saves.add(save);return save;}
        public void execute(Runnable job){job.run();}public <V> ScheduledFuture<V> schedule(Callable<V> job,long delay,TimeUnit unit){throw new UnsupportedOperationException();}
        public ScheduledFuture<?> scheduleAtFixedRate(Runnable job,long initial,long interval,TimeUnit unit){throw new UnsupportedOperationException();}public ScheduledFuture<?> scheduleWithFixedDelay(Runnable job,long initial,long interval,TimeUnit unit){throw new UnsupportedOperationException();}
        public void shutdown(){}public List<Runnable> shutdownNow(){return List.of();}public boolean isShutdown(){return false;}public boolean isTerminated(){return false;}public boolean awaitTermination(long time,TimeUnit unit){return false;}
    }
    /** The profile file; a test may make storage fail. */
    static final class Disk extends android.util.AtomicFile {
        final File target;Throwable failure;int attempts,saved;
        Disk(File target){super(target);this.target=target;}
        @Override public File getBaseFile(){return target;}
        @Override public FileOutputStream startWrite() throws IOException {attempts++;if(failure instanceof IOException)throw (IOException)failure;if(failure instanceof Error)throw (Error)failure;if(failure instanceof RuntimeException)throw (RuntimeException)failure;return new FileOutputStream(target);}
        @Override public void finishWrite(FileOutputStream stream){try{stream.close();saved++;}catch(IOException error){throw new AssertionError(error);}}
        @Override public void failWrite(FileOutputStream stream){try{stream.close();}catch(IOException ignored){}}
        String text() throws IOException {return new String(java.nio.file.Files.readAllBytes(target.toPath()),java.nio.charset.StandardCharsets.UTF_8);}
    }
    Writes writes;Disk disk;
    StoreFixture connect(File target) throws Exception {writes=new Writes();disk=new Disk(target);set("writes",writes);set("file",disk);set("warning","");return this;}
    static Post post(int id,String... tags){Post p=new Post();p.source="danbooru";p.id=String.valueOf(id);p.title="Work "+id;p.rating="g";p.tags=new ArrayList<>(List.of(tags));return p;}
}
