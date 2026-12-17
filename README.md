# Screen Distance Reminder

A Chrome extension that estimates how close you are to your screen using
on-device webcam face detection, and nudges you with a native notification
when you've been too close for too long. No video frame ever leaves your device.

## Status
🚧 The core loop works end to end: calibrate, detect sustained closeness,
send a notification, and clear it when you move back. Usage analytics are in
place. The remaining popup settings and the Chrome Web Store launch are still
to come.

## Architecture

**The core constraint:** Manifest V3 service workers (`background.js`) have
no DOM and are killed/restarted by Chrome at will, so they can't call
`getUserMedia()` or run a face-detection loop directly.

**First attempt (abandoned):** an [offscreen document](https://developer.chrome.com/docs/extensions/reference/api/offscreen)
(`offscreen.html` / `offscreen.js`) — a hidden page Chrome keeps alive for
tasks like camera access that need a real DOM, without opening a visible
window. This is the officially documented pattern for this kind of problem,
but in practice it hit a real, under-documented Chrome limitation: camera
permission granted elsewhere in the extension did not reliably carry over
into the offscreen document's context, consistently failing with
`NotAllowedError: Permission dismissed` even after permission was properly
granted via a real, visible tab. This wasn't unique to this project — other
developers have reported the identical failure for both camera and
microphone access in offscreen documents. Since we can't ship an extension
that requires end users to manually override a hidden Chrome settings page
just to make the camera work, this approach was scrapped rather than
worked around.

**Current design:** camera access and face detection run inside
`monitor.html` / `monitor.js` — a small, real, visible extension window
(opened via `chrome.windows.create`) rather than a hidden offscreen
document. A normal window doesn't have the permission-persistence problem:
the first time it opens, it shows a "Grant camera access" button (a real
click, which the browser's permission system requires); every time after
that, Chrome silently reuses the granted permission, the same way it does
for any website you've already allowed. The trade-off, stated plainly: this
window needs to stay open (it can be minimized) for monitoring to keep
running — it's no longer a fully invisible background process the way the
offscreen approach would have been if it had worked.

```
popup.js    --(chrome.windows.create)-->  opens monitor.html
popup.js    --(SETTING_CHANGED)-------->  background.js

monitor.js  --(camera + face detection, about one check per second)-->
               |  messages: TOO_CLOSE_DETECTED, BACK_AT_SAFE_DISTANCE,
               |            MONITORING_ACTIVE
               v
background.js --(chrome.notifications)-->  native OS notification
              --(analytics.js, HTTPS)---->  PostHog
```

**Alternative also considered, earlier:** inject a banner directly into
every open tab via a content script. Rejected because (a) it requires
broad host permissions, which slows Chrome Web Store review and looks
scarier in the install prompt, and (b) arbitrary sites' CSPs can interfere
with injected UI. Native notifications are also less intrusive by default,
which fits the "gentle nudge" product goal better than a banner across
whatever the user is looking at.

## Analytics

Usage is measured with [PostHog](https://posthog.com). Events are sent from
`background.js` through `analytics.js` as a plain HTTPS request; no analytics
SDK is bundled. The `POSTHOG_KEY` in `analytics.js` is a public, write-only
project key. If you fork this project, replace it with your own so events go
to your PostHog project (with the placeholder value, nothing is sent).

| Event | Fires when | Properties |
|---|---|---|
| `extension_installed` | First install | none |
| `daily_heartbeat` | At most once per day, while monitoring is running | none |
| `reminder_shown` | Chrome accepts a reminder notification | `distance_ratio`, `persistent` |
| `reminder_resolved` | A reminder is cleared | `reason` (`moved_back`, `left_frame`, `recalibrated`, or `paused`), `seconds_shown` |
| `settings_changed` | A popup setting is toggled | `setting`, `value` |
| `monitor_auto_started` | Chrome starts and auto-start opens the monitoring window | none |

Every event also carries `extension_version` and `install_type` (`development`
for a copy loaded unpacked, `normal` for a Chrome Web Store install).

**How the two key metrics are defined**
- **7-day retention:** of installs (`extension_installed`), the share that
  fire `daily_heartbeat` on day 7. A heartbeat means monitoring actually ran
  that day, not merely that the extension is installed.
- **Reminder response rate:** `reminder_resolved` events with reason
  `moved_back` and `seconds_shown` of 30 or less, divided by `reminder_shown`.
  This is a ratio of event counts, not a match of each reminder to its own
  outcome, so it is an approximation. `left_frame` and `recalibrated` are
  excluded because they aren't responses to the nudge.

**Testers vs. store installs:** `install_type` is recorded as a plain fact on
every event, and nothing is filtered out, so beta testers who load the
extension unpacked are counted as users. The property can be used in PostHog
later, as a filter or breakdown, to look at Chrome Web Store installs
separately.

## Privacy
Camera frames are processed entirely on-device and are never transmitted or
stored. Analytics events contain only a random install ID (not linked to a
name, email, or any other personal information), the event name and the
properties listed above, the extension version, and a timestamp. As with any
web request, PostHog also receives the IP address the request came from.

## Local development
1. `chrome://extensions` → enable "Developer mode" → "Load unpacked" → select this folder.
2. Click the extension icon, then click the button to open the monitoring window.
3. In that window, click "Grant camera access" the first time; it's remembered after that.
4. Click "Calibrate" while sitting at a comfortable distance.

## Known limitations
- **Monitoring only runs while the monitoring window is open.** With "Start when
  Chrome starts" turned on, the window opens automatically at each launch. It is
  left visible on purpose, as a reminder that the camera is in use; minimize it to
  keep monitoring, since closing it stops monitoring.
- **The camera, and its indicator light, are on whenever monitoring is on.**
  Turn off "Reminders on" in the popup to release the camera.
- **Minimized windows can be slightly slower.** Chrome slows timers in hidden
  windows. In testing, a reminder took about 12 seconds in a minimized window
  versus about 5 in a visible one. What matters is that sustained closeness
  reliably triggers a reminder, so this was left as is.
- **Camera permission must be saved as persistent.** If you choose "Allow this
  time" in Chrome's camera prompt, the permission expires when Chrome closes, and
  Chrome will ask again at the next launch. Choose "Allow while visiting the site"
  to be asked only once.

## Troubleshooting

**I'm not seeing reminder notifications.** Notifications have to be allowed
at the operating-system level, not just in Chrome. On macOS: open System
Settings → Notifications → Google Chrome and turn on "Allow notifications".
Also check that Focus / Do Not Disturb isn't on, since it silently hides
notifications.

**I want reminders to stay on screen until I move back.** Turn on
"Persistent reminders" in the extension's popup. On macOS this needs one
extra step: System Settings → Notifications may list Google Chrome twice
(one entry for temporary notifications, one for persistent ones). Make sure
"Allow notifications" is on for both. If persistent reminders are on and
you see nothing at all, the persistent entry is the likely culprit.

**Chrome asks for camera permission every time it starts.** You probably chose
"Allow this time". In Chrome's camera prompt, choose "Allow while visiting the
site" instead, and Chrome will remember it.

## Roadmap
- [x] Step 1: project scaffolding, manifest, popup UI
- [x] Step 2a: face-api.js integrated, single-frame detection confirmed working
- [x] Step 2b: continuous detection loop (checks distance every ~1s)
- [x] Step 2c: calibration (save a personal baseline distance)
- [x] Step 2d: sustained-closeness detection (avoid false alarms from one flickery frame)
- [x] Step 2e: native reminder notification, cleared when the user moves back
- [x] Step 3: PostHog analytics
  - [x] Pipeline + `extension_installed`
  - [x] `reminder_shown`, `reminder_resolved`, `settings_changed`, `daily_heartbeat`
  - [x] Install type (`development` / `normal`) recorded on every event
  - [x] Retention and reminder-response insights built in PostHog
- [x] Step 4: popup settings wired up
  - [x] Opt-in persistent reminders setting
  - [x] "Reminders on" toggle pauses and resumes monitoring (camera fully off while paused)
  - [x] Daily reminder count
  - [x] One monitoring window at a time (the popup button focuses the existing one)
  - Cut from the MVP: sensitivity setting. The thresholds are constants at the top of
    `monitor.js` (`TOO_CLOSE_RATIO`, `SUSTAINED_CHECKS_REQUIRED`) and can be exposed
    as a setting later if beta feedback asks for it.
- [ ] Step 4b: keep monitoring running across Chrome restarts
  - [x] Opt-in "Start when Chrome starts" setting (opens the monitor window minimized)
  - [ ] One-time prompt after first calibration offering to turn it on
- [ ] Step 5: Chrome Web Store listing + launch
- [ ] Step 6: A/B test on reminder style, analyze, ship winner