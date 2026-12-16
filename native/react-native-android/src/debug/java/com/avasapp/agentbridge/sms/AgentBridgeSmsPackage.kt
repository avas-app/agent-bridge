package com.avasapp.agentbridge.sms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.google.android.gms.auth.api.phone.SmsRetriever
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Status

private const val NAME = "AgentBridgeSms"
private const val TAG = "AgentBridgeSms"

class AgentBridgeSmsPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == NAME) AgentBridgeSmsModule(reactContext) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(NAME to ReactModuleInfo(NAME, AgentBridgeSmsModule::class.java.name, false, false, false, false))
  }
}

class AgentBridgeSmsModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  override fun getName() = NAME

  @ReactMethod
  fun deliver(message: String, receiver: String?, promise: Promise) {
    // Receivers expect onReceive on the main thread.
    Handler(Looper.getMainLooper()).post {
      try {
        val app = reactApplicationContext.applicationContext
        val delivery = deliverSms(app, message, receiver, registeredReceivers(app))
        promise.resolve(
          Arguments.createMap().apply {
            putArray("delivered", Arguments.fromList(delivery.delivered))
            putArray("registered", Arguments.fromList(delivery.registered))
            putArray(
              "failed",
              Arguments.createArray().apply {
                delivery.failed.forEach { failure ->
                  pushMap(
                    Arguments.createMap().apply {
                      putString("receiver", failure.receiver)
                      putString("error", failure.error)
                    },
                  )
                }
              },
            )
          },
        )
      } catch (e: NoPlayServices) {
        promise.reject("NO_PLAY_SERVICES", "This app doesn't include Play Services' SMS Retriever classes", e)
      } catch (e: Throwable) {
        promise.reject("SMS_FAILED", "Could not deliver the SMS: $e", e)
      }
    }
  }
}

internal class Failure(val receiver: String, val error: String)

internal class Delivery(val delivered: List<String>, val registered: List<String>, val failed: List<Failure>)

internal class NoPlayServices(cause: LinkageError) : Exception(cause)

// Only classes that read SMS_RETRIEVED's message. User Consent receivers are left out:
// they expect a consent Intent to launch.
private val KNOWN_RECEIVERS = setOf(
  "com.avasapp.otpautofill.SmsBroadcastReceiver",
  "com.faizal.OtpVerify.OtpBroadcastReceiver",
  "com.jmlavoier.OtpAutocomplete.OtpBroadcastReceiver",
  "expo.modules.smsretriever.SMSReceiver",
)

// Anonymous classes, named after the function that creates them.
private val KNOWN_PREFIXES = listOf(
  "expo.modules.otpautofill.ExpoOtpAutofillModule\$registerReceiver\$",
  "com.pushpendersingh.reactnativeotpverify.ReactNativeOtpVerifyModule\$registerReceiver\$",
)

internal fun isTarget(className: String, requested: String?): Boolean =
  if (requested != null) {
    className == requested
  } else {
    className in KNOWN_RECEIVERS || KNOWN_PREFIXES.any(className::startsWith)
  }

internal fun smsIntent(message: String): Intent =
  Intent(SmsRetriever.SMS_RETRIEVED_ACTION)
    .putExtra(SmsRetriever.EXTRA_STATUS, Status(CommonStatusCodes.SUCCESS))
    .putExtra(SmsRetriever.EXTRA_SMS_MESSAGE, message)

internal fun deliverSms(
  context: Context,
  message: String,
  requested: String?,
  receivers: List<BroadcastReceiver>,
  buildIntent: (String) -> Intent = ::smsIntent,
): Delivery {
  val delivered = mutableListOf<String>()
  val failed = mutableListOf<Failure>()
  receivers.filter { isTarget(it.javaClass.name, requested) }.forEach { receiver ->
    val name = receiver.javaClass.name
    // A fresh Intent each time: a receiver may change the one it gets.
    val intent =
      try {
        buildIntent(message)
      } catch (e: LinkageError) {
        throw NoPlayServices(e)
      }
    try {
      receiver.onReceive(context, intent)
      delivered += name
    } catch (e: Throwable) {
      Log.w(TAG, "$name threw", e)
      failed += Failure(name, e.toString())
    }
  }
  return Delivery(
    delivered = delivered.distinct(),
    registered = receivers.map { it.javaClass.name }.distinct().sorted(),
    failed = failed,
  )
}

// The system keeps intent filters to itself, but the app's own LoadedApk lists every receiver
// it registered at runtime: ArrayMap<Context, ArrayMap<BroadcastReceiver, ReceiverDispatcher>>.
internal fun registeredReceivers(app: Context): List<BroadcastReceiver> {
  Log.d(TAG, "Reading registered receivers")
  val base = (app as ContextWrapper).baseContext
  val loadedApk = base.field("mPackageInfo")
  val byContext = loadedApk.field("mReceivers") as Map<*, *>
  return synchronized(byContext) {
    byContext.values
      .flatMap { (it as Map<*, *>).keys }
      .filterIsInstance<BroadcastReceiver>()
      .distinct()
  }
}

private fun Any.field(name: String): Any =
  javaClass.getDeclaredField(name).apply { isAccessible = true }.get(this)!!
