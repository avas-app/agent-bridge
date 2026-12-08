package com.avasapp.agentbridge.example

import com.avasapp.agentbridge.AgentBridge
import okhttp3.OkHttpClient

object Api {
    const val TODO = "https://jsonplaceholder.typicode.com/todos/1"

    val client: OkHttpClient = OkHttpClient.Builder().addInterceptor(AgentBridge.okHttpInterceptor()).build()
}
