package com.avasapp.agentbridge.example

import android.app.Activity
import android.os.Bundle
import android.view.ViewGroup
import android.widget.TextView
import android.widget.Toast
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView

class ListActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(
            RecyclerView(this).apply {
                fitsSystemWindows = true
                layoutManager = LinearLayoutManager(context)
                adapter = Rows()
            },
        )
    }
}

private class Rows : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
    override fun getItemCount() = 200

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): RecyclerView.ViewHolder {
        val row = TextView(parent.context).apply {
            layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            textSize = 18f
            setPadding(48, 48, 48, 48)
        }
        return object : RecyclerView.ViewHolder(row) {}
    }

    override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
        val row = holder.itemView as TextView
        row.text = "Item $position"
        row.setOnClickListener { Toast.makeText(row.context, "Item $position", Toast.LENGTH_SHORT).show() }
    }
}
