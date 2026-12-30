package app.notes.mobile

import org.junit.Assert.assertEquals
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

class ManifestTest {
    private fun parse(path: String): Element =
        DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File(path)).documentElement

    /** The sync token and etags must not leave the device through backup or device transfer. */
    @Test
    fun appDataIsExcludedFromBackupAndTransfer() {
        val app = parse("src/main/AndroidManifest.xml").getElementsByTagName("application").item(0) as Element
        assertEquals("false", app.getAttribute("android:allowBackup"))
        assertEquals("@xml/data_extraction_rules", app.getAttribute("android:dataExtractionRules"))

        val rules = parse("src/main/res/xml/data_extraction_rules.xml")
        for (section in listOf("cloud-backup", "device-transfer")) {
            val excludes = (rules.getElementsByTagName(section).item(0) as Element)
                .getElementsByTagName("exclude")
            val domains = (0 until excludes.length)
                .map { excludes.item(it) as Element }
                .filter { it.getAttribute("path") == "." }
                .map { it.getAttribute("domain") }
            assertEquals(setOf("root", "file", "database", "sharedpref", "external"), domains.toSet())
        }
    }

    /** The template of Capacitor shares the whole storage, which this app does not need. */
    @Test
    fun sharesNoFilesWithOtherApps() {
        assertEquals(0, parse("src/main/AndroidManifest.xml").getElementsByTagName("provider").length)
    }

    @Test
    fun otherAppsCanOpenMarkdownFiles() {
        val filters = parse("src/main/AndroidManifest.xml").getElementsByTagName("intent-filter")
        val data = (0 until filters.length).map { filters.item(it) as Element }
            .filter {
                val action = it.getElementsByTagName("action").item(0) as Element
                action.getAttribute("android:name") == "android.intent.action.VIEW"
            }
            .flatMap { view ->
                val elements = view.getElementsByTagName("data")
                (0 until elements.length).map { elements.item(it) as Element }
            }
        val types = data.map { it.getAttribute("android:mimeType") }.filter { it.isNotEmpty() }
        assertEquals(listOf("text/markdown", "text/x-markdown", "*/*"), types)
        // Without a known type only by name: the app must not offer itself for every file.
        val anyType = data.single { it.getAttribute("android:mimeType") == "*/*" }
        assertEquals(".*\\\\.md", anyType.getAttribute("android:pathPattern"))
    }
}
