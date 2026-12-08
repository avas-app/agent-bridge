---
'@avasapp/agent-bridge': minor
---

New: `deviceTools({ sms: true })` adds `device.sms`, which fakes an incoming OTP SMS in dev builds by emitting the event that react-native-otp-verify, @eabdullazyanov/react-native-sms-user-consent, @peacechen/react-native-otp-autocomplete, expo-otp-autofill and expo-sms-retriever listen to. It also resolves a pending `waitForOtp` of @avasapp/react-native-otp-autofill. No rebuild needed for those. `sms: { plugins }` adds your own library: `emitterPlugin`, `expoEventPlugin`, `promisePlugin` or any `{ name, install?, deliver }`, beside `defaultSmsPlugins`. Android debug builds rebuilt with this version also link a small native module that calls the SMS library's own receiver, which covers Promise and Codegen libraries; release builds get only an empty package class.
