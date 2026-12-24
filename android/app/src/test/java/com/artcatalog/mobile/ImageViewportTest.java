package com.artcatalog.mobile;

import org.junit.Test;
import static org.junit.Assert.*;

public class ImageViewportTest {
    @Test public void fullQualityUpgradeKeepsRelativeZoomAndNormalizedSubjectCenter(){
        ImageViewport.State preview=new ImageViewport.State(4,8,-400,0);
        ImageViewport.State full=ImageViewport.upgrade(400,800,100,200,preview,400,800,1000,2000);
        assertEquals(2,full.scale/full.minimum,.0001);assertEquals(.75,(200-full.x)/(1000*full.scale),.0001);assertEquals(.25,(400-full.y)/(2000*full.scale),.0001);
    }
    @Test public void foldingViewportKeepsRelativeZoomAndFocusWithinPanLimits(){
        ImageViewport.State before=new ImageViewport.State(.4f,1.2f,-520,-560);
        ImageViewport.State after=ImageViewport.upgrade(400,800,1000,2000,before,800,800,1000,2000);
        assertEquals(3,after.scale/after.minimum,.0001);assertEquals(.6,(400-after.x)/(1000*after.scale),.0001);assertEquals(.4,(400-after.y)/(2000*after.scale),.0001);
    }
    @Test public void repeatedSameGeometryCallbackDoesNotMoveOrResetUserTransform(){
        ImageViewport.State before=new ImageViewport.State(.4f,1.2f,-520,-560);
        assertSame(before,ImageViewport.upgrade(400,800,1000,2000,before,400,800,1000,2000));
    }
    @Test public void explicitNewArtworkFitResetsZoomAndCentersTheNewImage(){
        ImageViewport.State fitted=ImageViewport.fit(400,800,1000,1000);assertEquals(1,fitted.scale/fitted.minimum,0);assertEquals(0,fitted.x,0);assertEquals(200,fitted.y,0);
    }
    @Test public void tallStripsMayBeZoomedToAReadableWidthAndOrdinaryImagesKeepTheirLimit(){
        assertEquals(6,ImageViewport.maximumZoom(1080,2400,1500,2000),0);assertEquals(6,ImageViewport.maximumZoom(1080,2400,3000,1700),0);assertEquals(6,ImageViewport.maximumZoom(0,0,0,0),0);
        ImageViewport.State fitted=ImageViewport.fit(1080,2400,147,4096);float most=ImageViewport.maximumZoom(1080,2400,147,4096);assertEquals("Wider than the screen",1620,147*fitted.minimum*most,1);
        ImageViewport.State zoomed=ImageViewport.upgrade(1080,2400,72,2000,new ImageViewport.State(1.2f,1.2f*15,-300,-20000),1080,2400,147,4096);assertEquals("A sharper copy keeps a zoom beyond six",15,zoomed.scale/zoomed.minimum,.01);
    }
    private static void covers(ImageViewport.Detail detail,double left,double top,double right,double bottom){assertTrue(detail.left<=left&&detail.top<=top&&detail.right>=right&&detail.bottom>=bottom);}
    @Test public void detailCoversTheVisiblePartAtScreenResolutionWithinItsBudget(){
        // 800x8000 decoded to 400x4000, shown four times larger than fitted, panned to the middle.
        ImageViewport.State fitted=ImageViewport.fit(1080,2400,400,4000);ImageViewport.State state=new ImageViewport.State(fitted.minimum,fitted.minimum*4,-0,-3600);ImageViewport.Detail detail=ImageViewport.detail(state,1080,2400,400,4000,800,8000,4200000);
        assertEquals(1,detail.sample);covers(detail,0,3000,800,5000);assertTrue("Only a margin around the screen",detail.bottom-detail.top<3000);assertTrue(detail.left>=0&&detail.right<=800);
        ImageViewport.Detail bounded=ImageViewport.detail(new ImageViewport.State(.1f,.2f,-500,-500),2000,2000,8000,8000,16000,16000,1000000);if(bounded!=null)assertTrue((long)(bounded.right-bounded.left)*(bounded.bottom-bounded.top)/bounded.sample/bounded.sample<=1000000);
    }
    @Test public void detailIsSkippedWhenTheShownBitmapIsAlreadyAsSharp(){
        ImageViewport.State fitted=ImageViewport.fit(1080,2400,1000,2000);assertNull("Not zoomed",ImageViewport.detail(fitted,1080,2400,1000,2000,4000,8000,4200000));
        ImageViewport.State zoomed=new ImageViewport.State(fitted.minimum,fitted.minimum*3,-500,-500);assertNull("The original has no more pixels",ImageViewport.detail(zoomed,1080,2400,1000,2000,1000,2000,4200000));assertNotNull(ImageViewport.detail(zoomed,1080,2400,1000,2000,4000,8000,4200000));
        assertNull(ImageViewport.detail(zoomed,1080,2400,1000,2000,0,0,4200000));
    }
    @Test public void elongatedImagesAreLimitedByPixelsInTheViewerOnly(){
        assertEquals(4096,ImageViewport.longestSide(800,8000,2400));assertEquals(4096,ImageViewport.longestSide(20000,720,2400));assertEquals("Ordinary images keep the limit",2400,ImageViewport.longestSide(3000,4000,2400));assertEquals(2400,ImageViewport.longestSide(1000,2400,2400));
        assertEquals("The artwork page shows a strip at screen height",2000,ImageViewport.longestSide(800,8000,2000));assertEquals(720,ImageViewport.longestSide(800,8000,720));assertTrue(ImageViewport.longestSide(1000,3000,2400)>=3000);
    }
    @Test public void placeholdersAndInvalidPreviousGeometryNeverCreateNegativeOrInfiniteScale(){
        assertNull(ImageViewport.fit(400,800,-1,-1));ImageViewport.State result=ImageViewport.upgrade(0,0,0,0,null,400,800,1000,2000);assertEquals(1,result.scale/result.minimum,0);assertTrue(Float.isFinite(result.scale));
    }
}
