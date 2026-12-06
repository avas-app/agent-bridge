package com.avasapp.agentbridge.example

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp

class ComposeActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { Screen() }
    }
}

@androidx.compose.runtime.Composable
private fun Screen() {
    var count by remember { mutableIntStateOf(Counter.value) }
    DisposableEffect(Unit) {
        Counter.onChange = { count = Counter.value }
        onDispose { Counter.onChange = null }
    }
    var name by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var result by remember { mutableStateOf("") }
    var dragX by remember { mutableIntStateOf(0) }
    fun submit() {
        result = "Sent $name <$email>"
    }

    Column(Modifier.safeDrawingPadding().padding(16.dp)) {
        BasicText("Count: $count", Modifier.testTag("count"))
        BasicText("Add one", Modifier.testTag("increment").clickable { Counter.value += 1 }.padding(8.dp))
        BasicTextField(name, { name = it }, Modifier.testTag("name").border(1.dp, Color.Gray).padding(8.dp), singleLine = true)
        BasicTextField(
            email,
            { email = it },
            Modifier.testTag("email").border(1.dp, Color.Gray).padding(8.dp),
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
            keyboardActions = KeyboardActions(onSend = { submit() }),
        )
        BasicText("Submit", Modifier.testTag("submit").clickable { submit() }.padding(8.dp))
        BasicText(result, Modifier.testTag("result"))
        LazyColumn(Modifier.testTag("rows").height(160.dp)) {
            items((0 until 100).toList()) { BasicText("Row $it", Modifier.padding(8.dp)) }
        }
        Box(Modifier.height(120.dp)) {
            Box(
                Modifier.offset { IntOffset(dragX, 0) }
                    .testTag("box")
                    .size(64.dp)
                    .background(Color(0xFF3366CC))
                    .draggable(rememberDraggableState { dragX += it.toInt() }, Orientation.Horizontal),
            )
        }
    }
}
