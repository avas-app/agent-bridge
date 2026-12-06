package com.avasapp.agentbridge.example

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Request
import okhttp3.Response
import java.io.IOException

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
        findViewById<Button>(R.id.fetch).setOnClickListener {
            val fetched = findViewById<TextView>(R.id.fetched)
            fetched.text = "Fetching"
            Api.client.newCall(Request.Builder().url(Api.TODO).build()).enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    runOnUiThread { fetched.text = "Failed: ${e.message}" }
                }

                override fun onResponse(call: Call, response: Response) {
                    val body = response.use { "${it.code} ${it.body?.string()?.take(80)}" }
                    runOnUiThread { fetched.text = body }
                }
            })
        }
        findViewById<Button>(R.id.open_pager).setOnClickListener { startActivity(Intent(this, PagerActivity::class.java)) }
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
