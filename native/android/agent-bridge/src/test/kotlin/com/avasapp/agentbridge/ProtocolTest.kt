package com.avasapp.agentbridge

import com.avasapp.agentbridge.internal.Message
import com.avasapp.agentbridge.internal.parseAppMessage
import com.avasapp.agentbridge.internal.parseDaemonMessage
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class ProtocolTest {
    private val fixtures = File(System.getProperty("agentBridge.fixtures")!!)
    private fun read(file: File) = Json.parseToJsonElement(file.readText()).jsonObject

    private fun parser(from: String): (String) -> Message? =
        if (from == "app") ::parseAppMessage else ::parseDaemonMessage

    @Test
    fun `every golden message round-trips and every invalid one is rejected`() {
        val files = fixtures.listFiles { f -> f.extension == "json" && f.name != "frames.json" }!!
        assertEquals(8, files.size)
        for (file in files) {
            val fixture = read(file)
            val parse = parser(fixture.getValue("from").jsonPrimitive.content)
            for (case in fixture.getValue("valid").jsonArray.map { it.jsonObject }) {
                val message = case.getValue("message")
                assertEquals("${file.name}: ${case["name"]}", message, parse(message.toString())?.toJson())
            }
            for (case in fixture.getValue("invalid").jsonArray.map { it.jsonObject }) {
                assertThrows("${file.name}: ${case["name"]}", IllegalArgumentException::class.java) {
                    parse(case.getValue("message").toString())
                }
            }
        }
    }

    @Test
    fun `raw frames`() {
        val frames = read(File(fixtures, "frames.json"))
        for (parse in listOf(parser("app"), parser("daemon"))) {
            for (frame in frames.getValue("invalid").jsonArray.map { it.jsonPrimitive.content }) {
                assertThrows(frame, IllegalArgumentException::class.java) { parse(frame) }
            }
            for (frame in frames.getValue("unknown").jsonArray.map { it.jsonPrimitive.content }) {
                assertNull(frame, parse(frame))
            }
        }
    }
}
