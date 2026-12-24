package com.artcatalog.mobile;

/** Geometry of one media viewport, independent of Android drawing and input dispatch. */
final class ImageViewport {
    static final class State {final float minimum,scale,x,y;State(float minimum,float scale,float x,float y){this.minimum=minimum;this.scale=scale;this.x=x;this.y=y;}}
    static State fit(int width,int height,int mediaWidth,int mediaHeight){if(width<=0||height<=0||mediaWidth<=0||mediaHeight<=0)return null;float minimum=Math.min(width/(float)mediaWidth,height/(float)mediaHeight);return new State(minimum,minimum,(width-mediaWidth*minimum)/2,(height-mediaHeight*minimum)/2);}
    /** Six times the fitted size; a long strip needs more before its width fills the screen. */
    static float maximumZoom(int width,int height,int mediaWidth,int mediaHeight){State fitted=fit(width,height,mediaWidth,mediaHeight);return fitted==null?6:Math.max(6,1.5f*Math.max(width/(mediaWidth*fitted.minimum),height/(mediaHeight*fitted.minimum)));}
    /** A strip would spend the viewer's side limit on its height alone, so there it is limited by pixels and by a side every supported GPU can draw. */
    static int longestSide(int width,int height,int edge){int longest=Math.max(width,height),shortest=Math.max(1,Math.min(width,height));return edge<=2000||longest<=2.5*shortest?edge:(int)Math.max(edge,Math.min(4096,Math.sqrt(PIXELS*(longest/(double)shortest))));}
    static final int PIXELS=4200000;
    /** A part of the original file: pixel bounds and the power of two it is decoded with. */
    static final class Detail {final int left,top,right,bottom,sample;Detail(int left,int top,int right,int bottom,int sample){this.left=left;this.top=top;this.right=right;this.bottom=bottom;this.sample=sample;}}
    /** The visible part plus a margin for panning, or null when the shown bitmap is already as sharp. */
    static Detail detail(State state,int width,int height,int mediaWidth,int mediaHeight,int sourceWidth,int sourceHeight,int pixels){
        if(width<=0||height<=0||mediaWidth<=0||mediaHeight<=0||sourceWidth<=mediaWidth*1.1||state.scale<=state.minimum*1.05f)return null;
        double shownWidth=mediaWidth*(double)state.scale,shownHeight=mediaHeight*(double)state.scale,x=sourceWidth/shownWidth,y=sourceHeight/shownHeight,marginX=width*.15,marginY=height*.15;
        int left=(int)Math.max(0,(-state.x-marginX)*x),top=(int)Math.max(0,(-state.y-marginY)*y),right=(int)Math.min(sourceWidth,Math.ceil((width-state.x+marginX)*x)),bottom=(int)Math.min(sourceHeight,Math.ceil((height-state.y+marginY)*y));
        if(right-left<8||bottom-top<8)return null;
        int sample=1;while(x/(sample*2)>=1||(long)((right-left)/sample)*((bottom-top)/sample)>pixels)sample*=2;
        return sourceWidth/(double)sample<=mediaWidth*1.1?null:new Detail(left,top,right,bottom,sample);
    }
    static State upgrade(int oldWidth,int oldHeight,int oldMediaWidth,int oldMediaHeight,State previous,int width,int height,int mediaWidth,int mediaHeight){
        State fitted=fit(width,height,mediaWidth,mediaHeight);if(fitted==null)return null;
        if(previous==null||oldWidth<=0||oldHeight<=0||oldMediaWidth<=0||oldMediaHeight<=0||previous.minimum<=0||previous.scale<=0||!Float.isFinite(previous.minimum)||!Float.isFinite(previous.scale)||!Float.isFinite(previous.x)||!Float.isFinite(previous.y))return fitted;
        if(oldWidth==width&&oldHeight==height&&oldMediaWidth==mediaWidth&&oldMediaHeight==mediaHeight)return previous;
        float zoom=Math.max(1,Math.min(maximumZoom(width,height,mediaWidth,mediaHeight),previous.scale/previous.minimum));
        float focusX=Math.max(0,Math.min(1,(oldWidth/2f-previous.x)/(oldMediaWidth*previous.scale))),focusY=Math.max(0,Math.min(1,(oldHeight/2f-previous.y)/(oldMediaHeight*previous.scale)));
        float scale=fitted.minimum*zoom,scaledWidth=mediaWidth*scale,scaledHeight=mediaHeight*scale;
        float x=width/2f-focusX*scaledWidth,y=height/2f-focusY*scaledHeight;
        x=scaledWidth<=width?(width-scaledWidth)/2:Math.max(width-scaledWidth,Math.min(0,x));y=scaledHeight<=height?(height-scaledHeight)/2:Math.max(height-scaledHeight,Math.min(0,y));
        return new State(fitted.minimum,scale,x,y);
    }
}
