package com.avasapp.agentbridge.example

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.TextView

class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        findViewById<Button>(R.id.increment).setOnClickListener { Counter.value += 1 }

        val email = findViewById<EditText>(R.id.email)
        fun submit() {
            findViewById<TextView>(R.id.result).text =
                "Sent ${findViewById<EditText>(R.id.name).text} <${email.text}>"
        }
        findViewById<Button>(R.id.submit).setOnClickListener { submit() }
        email.setOnEditorActionListener { _, action, _ ->
            if (action == EditorInfo.IME_ACTION_SEND) submit()
            false
        }
        findViewById<Button>(R.id.open_list).setOnClickListener { startActivity(Intent(this, ListActivity::class.java)) }
        findViewById<Button>(R.id.open_compose).setOnClickListener { startActivity(Intent(this, ComposeActivity::class.java)) }
    }

    override fun onResume() {
        super.onResume()
        val count = findViewById<TextView>(R.id.count)
        Counter.onChange = { count.text = "Count: ${Counter.value}" }
        Counter.onChange?.invoke()
    }

    override fun onPause() {
        Counter.onChange = null
        super.onPause()
    }
}
