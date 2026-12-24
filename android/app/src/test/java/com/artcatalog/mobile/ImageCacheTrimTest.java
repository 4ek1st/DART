package com.artcatalog.mobile;

import org.junit.Test;
import java.io.*;
import java.lang.reflect.*;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.Assert.*;

/** Cleaning the image cache runs on an image worker; it may never hold up a card that asks for a picture. */
public class ImageCacheTrimTest {
    private static final class Cached extends File {
        final long bytes,modified;int reads;boolean deleted;
        Cached(int number,long bytes,long modified){super("cached-"+number);this.bytes=bytes;this.modified=modified;}
        @Override public long length(){reads++;return bytes;}@Override public long lastModified(){reads++;return modified;}@Override public boolean delete(){deleted=true;return true;}
    }
    private void set(Object target,String name,Object value) throws Exception {Field field=ImageLoader.class.getDeclaredField(name);field.setAccessible(true);field.set(target,value);}
    private ImageLoader loader(File directory) throws Exception {
        Class<?> unsafeType=Class.forName("sun.misc.Unsafe");Field singleton=unsafeType.getDeclaredField("theUnsafe");singleton.setAccessible(true);
        ImageLoader loader=(ImageLoader)unsafeType.getMethod("allocateInstance",Class.class).invoke(singleton.get(null),ImageLoader.class);
        set(loader,"directory",directory);try{set(loader,"trimLock",new Object());}catch(NoSuchFieldException shared){}return loader;
    }
    private void trim(ImageLoader loader){try{Method method=ImageLoader.class.getDeclaredMethod("trimDisk");method.setAccessible(true);method.invoke(loader);}catch(ReflectiveOperationException error){throw new AssertionError(error);}}
    @Test public void anImageRequestDoesNotWaitForTheCleanup() throws Exception {
        CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);
        ImageLoader loader=loader(new File("cache"){@Override public File[] listFiles(FilenameFilter filter){entered.countDown();try{release.await(5,TimeUnit.SECONDS);}catch(InterruptedException stopped){Thread.currentThread().interrupt();}return new File[0];}});
        ExecutorService threads=Executors.newFixedThreadPool(2);
        try{Future<?> cleanup=threads.submit(()->trim(loader));assertTrue(entered.await(2,TimeUnit.SECONDS));
            // enqueue() on the main thread needs exactly this lock.
            Future<?> request=threads.submit(()->{synchronized(loader){return true;}});
            try{request.get(1,TimeUnit.SECONDS);}catch(TimeoutException blocked){fail("The cleanup holds the lock of every image request");}
            assertFalse(cleanup.isDone());release.countDown();cleanup.get(2,TimeUnit.SECONDS);
        }finally{release.countDown();threads.shutdownNow();}
    }
    @Test public void theOldestFilesGoFirstAndEachFileIsInspectedOnce() throws Exception {
        List<Cached> files=new ArrayList<>();for(int i=0;i<200;i++)files.add(new Cached(i,1024*1024,(i*37)%200));
        ImageLoader loader=loader(new File("cache"){@Override public File[] listFiles(FilenameFilter filter){return files.toArray(new File[0]);}});trim(loader);
        for(Cached file:files){assertEquals("Newest 130 MB stay, file age "+file.modified,file.modified<70,file.deleted);assertTrue("One size and one date per file, not one per comparison: "+file.reads,file.reads<=2);}
        for(Cached file:files)file.deleted=false;trim(loader);assertTrue("At most one cleanup a minute",files.stream().noneMatch(file->file.deleted));
    }
}
