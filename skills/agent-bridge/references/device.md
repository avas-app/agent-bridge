# Device events (`device.*`)

Only there if the app added `deviceTools`; check `bridge.tools`.

```sh
npx @avasapp/agent-bridge call device.openUrl '"myapp://orders/5"'   # deep link into the running app; returns the route when the app passes navigation
npx @avasapp/agent-bridge call device.appState '"background"'        # then '"active"'
npx @avasapp/agent-bridge call device.offline true                   # fetch, XHR and NetInfo; false goes back
npx @avasapp/agent-bridge call device.notification '[{"title":"Hi","data":{"id":5}},{"tapped":true}]'
npx @avasapp/agent-bridge call device.setTime '"2030-01-02T03:04:05Z"'   # only with time: true
npx @avasapp/agent-bridge call device.sms '"Your code is 482913"'    # only with sms: true or sms: { plugins }
npx @avasapp/agent-bridge call device.restore
```

- `device.openUrl` is for a running app. A cold start reads its URL before the bridge can fake it: open that link with agent-device.
- `device.offline` fails mocked requests too. Metro stays reachable.
- Without `{tapped:true}` a notification calls the received listeners (app open); with it, the response listeners.
- The clock moves `Date.now()` and `new Date()` only; timers do not move. After `device.setTime`, call `device.appState '"background"'` then `'"active"'` so query caches recheck staleness (`active` alone does nothing when the app is already active). JS-driven `Animated` animations and Reanimated worklets are not shifted safely.
- `device.offline` shows in `net.log` as `(device offline)`. NetInfo is faked only for listeners, `useNetInfo` and `NetInfo.refresh`; `fetch('wifi')` and a real native network event are not.
- `device.notification` returns `listeners`; 0 means nothing heard it.
- `device.openUrl` also reaches `useLinkingURL()`, but `getLinkingURL()` still reads the native value.
- `device.sms`: in an Android debug build rebuilt with this package, it calls the SMS library's own receiver (`via: ["native:<class>"]`), including @avasapp/react-native-otp-autofill and @pushpendersingh/react-native-otp-verify. Otherwise JS plugins deliver it: they emit to JS OTP libraries (react-native-otp-verify, SMS User Consent, expo-otp-autofill and others) and resolve a pending @avasapp/react-native-otp-autofill wait, no rebuild needed. A wait already running when the bridge started, when `bridge.restore` ran, or at the first `device.sms` for tools added after the bridge started, is not seen: start it again. `listeners: 0` means nothing heard it; start the app's listener first. `failed` lists native receivers that threw. `NO_PLAY_SERVICES` means the app lacks Play Services' SMS Retriever classes, and nothing was emitted. For an unknown receiver, pick one from `registered` and pass `{"receiver": "<class>"}`. If neither route works, on an emulator use `adb -s <emulator> emu sms send <number> '<text>\n<app hash>'`. Pass `["text", {"hash": "<11 chars>"}]` if the library checks the hash in JS.

Your own library: if `device.sms` returns `listeners: 0` for an SMS library it does not know, add a plugin in the app's `deviceTools` call (`emitterPlugin`, `expoEventPlugin`, `promisePlugin`, or any `{ name, install?, deliver }`; `deliver` returns the listener count):

```tsx
deviceTools({
  sms: {
    plugins: [
      ...defaultSmsPlugins,
      promisePlugin({ name: 'my-otp', module: 'MyOtp', method: 'waitForSms', cancel: 'cancel', resolve: (message) => ({ message }) }),
      { name: 'my-listeners', deliver: (message) => mySmsListeners.emit(message) },
    ],
  },
})
```

- `bridge.pending` lists what is set under `device`, and `bridge.restore` undoes it.
