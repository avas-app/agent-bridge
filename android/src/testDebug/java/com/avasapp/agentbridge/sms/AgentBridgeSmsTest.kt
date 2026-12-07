package com.avasapp.agentbridge.sms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.android.gms.auth.api.phone.SmsRetriever
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Status
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

private open class Recorder : BroadcastReceiver() {
  val received = mutableListOf<Intent>()

  override fun onReceive(context: Context, intent: Intent) {
    received += intent
  }
}

private class Other : Recorder()

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AgentBridgeSmsTest {
  private val context get() = RuntimeEnvironment.getApplication()

  @Test
  fun `builds the intent Play Services sends`() {
    val intent = smsIntent("Your code is 482913\nabcdefghijk")

    assertEquals(SmsRetriever.SMS_RETRIEVED_ACTION, intent.action)
    @Suppress("DEPRECATION")
    val status = intent.extras!!.get(SmsRetriever.EXTRA_STATUS) as Status
    assertEquals(CommonStatusCodes.SUCCESS, status.statusCode)
    assertEquals("Your code is 482913\nabcdefghijk", intent.getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE))
  }

  @Test
  fun `matches the receivers of known libraries`() {
    listOf(
      "com.avasapp.otpautofill.SmsBroadcastReceiver",
      "com.faizal.OtpVerify.OtpBroadcastReceiver",
      "com.jmlavoier.OtpAutocomplete.OtpBroadcastReceiver",
      "expo.modules.smsretriever.SMSReceiver",
      "expo.modules.otpautofill.ExpoOtpAutofillModule\$registerReceiver\$1",
      "com.pushpendersingh.reactnativeotpverify.ReactNativeOtpVerifyModule\$registerReceiver\$1\$1",
    ).forEach { assertTrue(it, isTarget(it, null)) }
  }

  @Test
  fun `does not guess, and skips User Consent receivers`() {
    listOf(
      "com.example.SmsBroadcastReceiver",
      "com.akvelon.reactnativesmsuserconsent.SmsBroadcastReceiver",
      "com.pushpendersingh.reactnativeotpverify.ReactNativeOtpVerifyModule\$registerConsentReceiver\$1\$1",
      "com.facebook.react.devsupport.DevSupportManagerBase\$reloadAppBroadcastReceiver\$1",
    ).forEach { assertFalse(it, isTarget(it, null)) }
  }

  @Test
  fun `delivers only to the named receiver`() {
    val wanted = Recorder()
    val other = Other()

    val delivery = deliverSms(context, "code 1234", Recorder::class.java.name, listOf(wanted, other))

    assertEquals(listOf(Recorder::class.java.name), delivery.delivered)
    assertEquals("code 1234", wanted.received.single().getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE))
    assertTrue(other.received.isEmpty())
  }

  @Test
  fun `delivers nothing for an unknown receiver and lists what is registered`() {
    val receiver = Recorder()

    val delivery = deliverSms(context, "code 1234", "com.example.Missing", listOf(receiver, Other()))

    assertTrue(delivery.delivered.isEmpty())
    assertTrue(receiver.received.isEmpty())
    assertEquals(listOf(Other::class.java.name, Recorder::class.java.name).sorted(), delivery.registered)
  }

  @Test
  fun `calls every instance of a matching class and names it once`() {
    val first = Recorder()
    val second = Recorder()

    val delivery = deliverSms(context, "code", Recorder::class.java.name, listOf(first, second))

    assertEquals(1, delivery.delivered.size)
    assertEquals(1, first.received.size)
    assertEquals(1, second.received.size)
  }
}
