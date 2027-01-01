## Faster start

**Faster**
- The window opens right away. Before, DART read the complete library of likes and bookmarks first, which took about two seconds with several thousand works.
- Tabs and the page appear at once, and the art sites are asked while the library is still being read. With a library of 8,500 likes the tabs appeared about 4 seconds sooner in our measurements, and the first works about 3 seconds sooner.
- Reading the library uses several processor cores, and filters judge each tag once instead of once per work.

**Good to know**
- Likes, Bookmarks and Recommendations show a placeholder for a few seconds if one of them is the first tab after the start. Other tabs can be used meanwhile.
- A like given in the first seconds joins your likes at once.
- If the library file and its backup are damaged, DART still explains it, changes nothing and closes.
