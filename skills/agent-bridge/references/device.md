<!-- Generated from docs/device-events.md. Edit that file, not this one; run `bun run generate`. -->

# Device events

Fake what comes from outside the JS: an incoming deep link, the app going to the background, going offline, a push notification and, opt in, the clock and an incoming SMS. Nothing is on unless you add the tools; check `bridge.tools` for `device.*`.

```tsx
import { deviceTools } from '@avasapp/agent-bridge/device'
import NetInfo from '@react-native-community/netinfo'
import * as Notifications from 'expo-notifications'
import { useNavigationContainerRef } from 'expo-router'

// in AgentBridge: tools: { ...deviceTools({ NetInfo, Notifications, navigation, time: true, sms: true }) }
```

Every option is optional. Linking, AppState and the event emitter come from `react-native`. `deviceTools` is a no-op in release builds.

| Tool | What it does |
| --- | --- |
| `device.openUrl "myapp://orders/5"` | Emits the `url` event to every Linking listener (even ones added before the bridge started) and, when the native expo-linking module exists, its `onURLReceived` event, which `useLinkingURL()` listens to and makes `Linking.getInitialURL()` return it. `getLinkingURL()` still reads the native value. Returns `{url, listeners}`, plus `route` when you pass `navigation`. |
| `device.appState "background"` | Fires every AppState change listener and makes `AppState.currentState` report `active`, `background` or `inactive`. |
| `device.offline true` | Every `fetch` and XHR fails like no network, mocks included (Metro stays reachable). With `NetInfo` passed in, its listeners, `NetInfo.refresh` and `useNetInfo` see offline too. Requests it fails show in `net.log` as `Network request failed (device offline)`, not as strict-mode blocks. |
| `device.notification '[{"title":"Hi","data":{"id":5}}]'` | Calls expo-notifications' received listeners and returns `{id, event, via, listeners}`; `listeners: 0` means nothing heard it. `[{...}, {"tapped": true}]` calls the response listeners with the default action instead. Needs `Notifications`. |
| `device.setTime '"2030-01-02T03:04:05Z"'` or `'{"offsetMs": 86400000}'` | Shifts `Date.now()` and `new Date()`. Needs `time: true`. |
| `device.sms '"Your code is 482913"'` or `'["Your code is 482913", {"hash": "FA+9qCX9VSu"}]'` | Delivers an incoming SMS to the app's OTP library listeners and returns `{via, listeners}`; `listeners: 0` means nothing heard it, with a `hint`. `hash`, the 11-character app hash, is added on its own line. Needs `sms: true`, or `sms: { plugins }` ([your own library](#your-own-library)). |
| `device.restore` | Undoes all of it and returns `{restored}` (true if anything was undone) with each area's detail (`url`, `state`). `bridge.restore` runs it, and `bridge.pending` lists what is set under `device`. |

Limits:

- `device.openUrl` reaches a running app. expo-router reads its cold-start URL once at launch, so the faked `getInitialURL` only helps code that asks later; to test a cold start, open the link with agent-device.
- While `device.appState` is set, real native app-state events still reach listeners, but `currentState` keeps the fake until restore.
- `device.offline` asks NetInfo for a refresh when it is undone. The NetInfo part emits NetInfo's own change event, so check it against your NetInfo version.
- `device.notification` emits on expo-notifications' native emitter, so it reaches `useLastNotificationResponse` and listeners added earlier. It does not fake `getLastNotificationResponseAsync` or the permission prompt.
- Android's `SmsRetriever.SEND_PERMISSION` blocks a faked `SMS_RETRIEVED` broadcast, even from the app itself, so `device.sms` takes two other routes, shown in `via`: the native module first, then JS plugins.
- Native (`native:<class>`), Android debug builds: after a rebuild, a small module in this package calls `onReceive` on the receiver your SMS library registered. It knows the receivers of @avasapp/react-native-otp-autofill, @pushpendersingh/react-native-otp-verify, react-native-otp-verify, @peacechen/react-native-otp-autocomplete, expo-otp-autofill and expo-sms-retriever, on emulators and real phones. For another one, pass `{"receiver": "com.example.SmsReceiver"}`; a name that matches nothing delivers nothing and returns the `registered` classes. User Consent receivers are not called by default. A receiver that throws is listed in `failed: [{receiver, error}]` and the others still get the SMS; there is no JS emit then.
- The native route needs Play Services' SMS Retriever classes. When a receiver matches in an app that lacks them, the call fails with `NO_PLAY_SERVICES` ("This app doesn't include Play Services' SMS Retriever classes") and does not fall back to the JS emit.
- The module links by itself. Its Kotlin comes from your app's build, so the Kotlin Gradle plugin must be on the root buildscript classpath, as it is in the React Native and Expo templates. Release builds get only an empty package class, and so do other build types that fall back to `release`. It reads Android's list of registered receivers by reflection (a non-SDK field, checked on API 36), and only when you call `device.sms`.
- JS plugins, without a rebuild or when no receiver matched: reach react-native-otp-verify, @eabdullazyanov/react-native-sms-user-consent, @peacechen/react-native-otp-autocomplete, expo-otp-autofill and expo-sms-retriever by their events, and @avasapp/react-native-otp-autofill by resolving its pending `waitForOtp`. Libraries that use a Codegen event, and other ones that return a Promise without a plugin, need the native route.
- The @avasapp/react-native-otp-autofill plugin wraps its native module when the bridge starts, so a wait that was already running then is not seen: start it again. `bridge.restore` takes the wrapper off and puts it back, which also forgets a wait that was running.
- If the `sms` tools only appear after the bridge started (behind a flag, say), the first `device.sms` or `bridge.restore` installs the plugins. A wait already running then is not seen; a `device.sms` that nothing heard says so in its `hint`.
- With two bridges running, the plugins of the one started last are installed, until it stops.
- For anything else, and for an end-to-end check, send a real SMS on an emulator: `adb -s <emulator> emu sms send <number> '<text>\n<app hash>'` (emulators only; the User Consent sheet then needs one agent-device tap).
- The clock shifts only `Date.now()` and `new Date()` with no arguments. Timers and `performance.now` keep real time, code that read the time earlier keeps its value, and the bridge's own log timestamps follow the fake clock. React Query only rechecks staleness on a focus change, and setting `active` while the app is already active does nothing, so follow `device.setTime` with `device.appState "background"`, then `"active"`.
- Animations that run on the JS thread (`Animated` without `useNativeDriver`) read `Date.now()`, so a backward jump can stall them and a forward jump finishes them at once. Reanimated worklets keep real time.
- `new Date().constructor === Date` stays true while the clock is faked.
- `device.offline` turns on the network patch itself. NetInfo has gaps: before NetInfo has any state, `NetInfo.fetch()` reads the native value; `fetch('wifi')`, a named `refresh` import and `useNetInfoInstance().refresh` skip the fake; and a real native network event brings it back online.

## Your own library

A plugin is `{ name, install?, deliver }`. `deliver(message)` hands the SMS to your library and returns how many listeners got it. `install()` runs when the bridge starts and returns its undo; it is only for what must be in place before the app listens. Three helpers cover the usual shapes:

| Helper | For a library that |
| --- | --- |
| `emitterPlugin(name, event, payload)` | listens on `DeviceEventEmitter` |
| `expoEventPlugin(name, expoModule, event, payload)` | listens to an Expo module's event |
| `promisePlugin({ name, module, method, cancel?, resolve })` | awaits a TurboModule method (`module` is its `TurboModuleRegistry` name; `cancel` is the method that ends a wait) |

`sms: { plugins }` replaces the defaults, so spread them to keep them:

```tsx
import { defaultSmsPlugins, deviceTools, promisePlugin } from '@avasapp/agent-bridge/device'

const tools = deviceTools({
  sms: {
    plugins: [
      ...defaultSmsPlugins,
      promisePlugin({ name: 'my-otp', module: 'MyOtp', method: 'waitForSms', cancel: 'cancel', resolve: (message) => ({ message }) }),
      // Anything else: an app's own listener set.
      { name: 'my-listeners', deliver: (message) => mySmsListeners.emit(message) },
    ],
  },
})
```

`promisePlugin` resolves the newest call still pending with `resolve(message)`, so return what the native method itself would. It then calls `cancel` with no arguments. A method that throws or returns something other than a Promise behaves as without the plugin. Only one `promisePlugin` can wrap a `module.method`: the first one listed wins and the others warn, so to change how a default one resolves, leave that one out of the list.
