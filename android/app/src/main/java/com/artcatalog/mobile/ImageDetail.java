package com.artcatalog.mobile;

import android.graphics.*;
import android.view.View;
import java.io.File;
import java.util.concurrent.*;
import java.util.function.Function;

/** Original pixels of the visible part of a zoomed image, drawn over its reduced bitmap. Holds one bounded region; without it the reduced bitmap simply stays. */
final class ImageDetail {
    private static final ExecutorService WORK=Executors.newSingleThreadExecutor(r->{Thread thread=new Thread(()->{android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND);r.run();},"DART-detail");thread.setDaemon(true);return thread;});
    private static final class Source {String url="";BitmapRegionDecoder decoder;boolean unreadable;}
    private static final class Region {final Bitmap bitmap;final float left,top,right,bottom,scale;Region(Bitmap bitmap,ImageViewport.Detail part,int width,int height,float scale){this.bitmap=bitmap;this.scale=scale;left=part.left/(float)width;top=part.top/(float)height;right=part.right/(float)width;bottom=part.bottom/(float)height;}
        /** Small pans within the margin and slight zooms need no new read. */
        boolean serves(ImageViewport.State state,int width,int height,float shownWidth,float shownHeight){return Math.abs(state.scale/scale-1)<.2f&&Math.max(0,-state.x)>=left*shownWidth-1&&Math.max(0,-state.y)>=top*shownHeight-1&&Math.min(shownWidth,width-state.x)<=right*shownWidth+1&&Math.min(shownHeight,height-state.y)<=bottom*shownHeight+1;}
    }
    private final View view;private final Function<String,File> originals;private final Source source=new Source();private final Paint paint=new Paint(Paint.FILTER_BITMAP_FLAG);private final RectF target=new RectF();
    private Region region;private Runnable pending;private volatile int generation;
    ImageDetail(View view,Function<String,File> originals){this.view=view;this.originals=originals;}
    /** Called for every zoom and pan step; the file is read only after the gesture rests. */
    void request(String url,ImageViewport.State state,int width,int height,int mediaWidth,int mediaHeight){
        int request=++generation;if(pending!=null)view.removeCallbacks(pending);pending=null;
        if(url.isBlank()||mediaWidth<=0||state.scale<=state.minimum*1.05f){replace(null);return;}
        if(region!=null&&region.serves(state,width,height,mediaWidth*state.scale,mediaHeight*state.scale))return;
        pending=()->{pending=null;WORK.execute(()->load(request,url,state,width,height,mediaWidth,mediaHeight));};view.postDelayed(pending,90);
    }
    private void load(int request,String url,ImageViewport.State state,int width,int height,int mediaWidth,int mediaHeight){
        if(request!=generation)return;
        try{
            if(!source.url.equals(url)){release();File file=originals.apply(url);if(file==null)return;source.url=url;source.unreadable=true;source.decoder=BitmapRegionDecoder.newInstance(file.getPath(),false);source.unreadable=source.decoder==null;}
            if(source.unreadable)return;int fullWidth=source.decoder.getWidth(),fullHeight=source.decoder.getHeight();
            ImageViewport.Detail part=ImageViewport.detail(state,width,height,mediaWidth,mediaHeight,fullWidth,fullHeight,ImageViewport.PIXELS);if(part==null)return;
            BitmapFactory.Options options=new BitmapFactory.Options();options.inSampleSize=part.sample;Bitmap bitmap=source.decoder.decodeRegion(new Rect(part.left,part.top,part.right,part.bottom),options);if(bitmap==null)return;
            Region loaded=new Region(bitmap,part,fullWidth,fullHeight,state.scale);if(request!=generation||!view.post(()->{if(request==generation)replace(loaded);else bitmap.recycle();}))bitmap.recycle();
        }catch(java.io.IOException|RuntimeException|OutOfMemoryError unsupported){android.util.Log.w("ArtCatalog","Image detail unavailable: "+unsupported.getClass().getSimpleName());}
    }
    private void release(){if(source.decoder!=null)source.decoder.recycle();source.decoder=null;source.url="";source.unreadable=false;}
    private void replace(Region next){Region previous=region;if(previous==next)return;region=next;view.invalidate();if(previous!=null)view.postDelayed(previous.bitmap::recycle,100);}
    /** Another image takes the place of this one. */
    void clear(){generation++;if(pending!=null)view.removeCallbacks(pending);pending=null;replace(null);}
    void close(){clear();WORK.execute(()->{if(view.isAttachedToWindow())return;release();});}
    void draw(Canvas canvas,float x,float y,float width,float height){
        if(region==null||region.bitmap.isRecycled())return;target.set(x+region.left*width,y+region.top*height,x+region.right*width,y+region.bottom*height);canvas.drawBitmap(region.bitmap,null,target,paint);
    }
}
