---
'@avasapp/agent-bridge': minor
---

New: `deviceTools({ sms: true })` adds `device.sms`, which fakes an incoming OTP SMS in dev builds by emitting the event that react-native-otp-verify, @eabdullazyanov/react-native-sms-user-consent, @peacechen/react-native-otp-autocomplete, expo-otp-autofill and expo-sms-retriever listen to. No rebuild needed.
