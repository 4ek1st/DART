## Reliability and large libraries

**Fixed**
- A Rule34 or Danbooru error no longer blocks that source until DART is restarted.
- DART starts when Windows cannot read the saved source keys, and asks for them again.
- Videos no longer stay black after paging through several works. A page with several videos plays only those on screen, and a failed video has a Retry button.
- A click on a card right after scrolling opens the work.
- Recommendations load when they are opened right after a like. An interrupted search continues after Back.
- Works with DeviantArt links are kept in history. Artists with `+ ! ' & / @` in their tag can be followed.
- Pinned tabs stay when you go back. Long lists keep their place after a resize and a restart. Unsaved text in Settings is kept.

**Faster with thousands of saved works**
- Opening a liked work, going back, scrolling Favorites, liking, similar works and the Other tag panel do much less work.
- Thumbnails are kept between restarts and load sooner while sources are slow. Browsing uses less memory.

**Your data**
- A power cut no longer puts the library and its backup at risk together.
- One window per profile: starting DART again shows the open window.
- The window can be closed when its state cannot be saved. DART asks first.
- Profile export leaves out what the format cannot hold and says what and why. Followed or hidden artists with the characters above are left out, because the current Android app cannot read them.
