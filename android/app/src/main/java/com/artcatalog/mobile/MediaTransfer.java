package com.artcatalog.mobile;

import java.io.IOException;
import java.net.*;

/** Fetches a media file for showing and for saving. Every redirect must stay on an allowed host, and each host only sees its own site as Referer. */
final class MediaTransfer {
    private MediaTransfer(){}
    /** The answered connection; the caller reads and closes it. */
    static HttpURLConnection open(ImageLoader.Connections connections,String url) throws IOException {
        for(int redirects=0;redirects<4;redirects++){
            if(!CatalogLogic.isMediaUrl(url))throw new IOException("Unsupported image host");
            HttpURLConnection connection=connections.open(url);boolean ready=false;
            try{
                connection.setRequestProperty("Accept-Encoding","identity");connection.setRequestProperty("Referer",CatalogLogic.mediaReferer(url));
                int code=connection.getResponseCode();if(code==200){ready=true;return connection;}
                String location=code>=300&&code<400?connection.getHeaderField("Location"):null;if(location==null)throw new IOException("Image unavailable");
                url=new URL(new URL(url),location).toString();
            }finally{if(!ready)close(connection);}
        }
        throw new IOException("Too many redirects");
    }
    static void close(HttpURLConnection connection){connection.disconnect();CatalogClient.NetworkTask.detach(connection);}
}
