package com.artcatalog.mobile;

import org.junit.*;
import org.junit.rules.TemporaryFolder;
import java.io.*;
import java.nio.file.Files;
import java.util.*;
import static org.junit.Assert.*;

/** Copies made before an import: a few recent ones stay, other files are never touched. */
public class ProfileBackupsTest {
    @Rule public final TemporaryFolder folder=new TemporaryFolder();
    private Set<String> names(){return new TreeSet<>(Arrays.asList(folder.getRoot().list()));}
    private void file(String name) throws IOException {Files.write(new File(folder.getRoot(),name).toPath(),new byte[]{'{','}'});}
    @Test public void theThreeNewestCopiesStay() throws Exception {
        for(String name:List.of("catalog-before-import-1700000000000.json","catalog-before-import-1800000000000.json","catalog-before-import-1900000000000.json","catalog-before-import-1750000000000.json","catalog-before-import-999.json","catalog.json","catalog.json.new","catalog-import-staged.json","catalog-before-import-copy.json","catalog-before-import-1.json.txt","my-catalog-before-import-1.json"))file(name);
        Store.pruneBackups(folder.getRoot());
        assertEquals(new TreeSet<>(List.of("catalog-before-import-1750000000000.json","catalog-before-import-1800000000000.json","catalog-before-import-1900000000000.json","catalog.json","catalog.json.new","catalog-import-staged.json","catalog-before-import-copy.json","catalog-before-import-1.json.txt","my-catalog-before-import-1.json")),names());
        Store.pruneBackups(folder.getRoot());assertEquals(9,names().size());
    }
    @Test public void aMissingDirectoryIsHarmless(){Store.pruneBackups(new File(folder.getRoot(),"absent"));}
}
