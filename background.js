// background.js — Manifest V3 service worker
//
// Since camera work happens in monitor.js (a real window), this file is a
// pure dispatcher: it listens for messages from monitor.js and the popup, and
// turns them into native OS notifications and analytics events.

// Loads analytics.js into this file, making its `track` function available.
importScripts("analytics.js");

// A fixed ID means a new reminder replaces any existing one instead of
// stacking up, and lets us remove that specific notification later.
const REMINDER_NOTIFICATION_ID = "too-close-reminder";

const MONITOR_URL = chrome.runtime.getURL("monitor.html");
// The size of the monitoring window. (popup.js uses the same numbers.)
const MONITOR_WIDTH = 340;
const MONITOR_HEIGHT = 280;

// Today's date as YYYY-MM-DD in the user's local time zone. ("en-CA" is just
// a locale that happens to write dates in that order.)
function todayString() {
  return new Date().toLocaleDateString("en-CA");
}

// Adds one to today's reminder count, which the popup displays. The date is
// saved together with the count, so when the day changes the old count is
// simply ignored and counting starts again from 1.
async function incrementTodayReminderCount() {
  const today = todayString();
  const { reminderCount } = await chrome.storage.local.get("reminderCount");
  const count = reminderCount && reminderCount.date === today ? reminderCount.count + 1 : 1;
  await chrome.storage.local.set({ reminderCount: { date: today, count } });
}

// Shows the reminder notification. It reads the user's "persistent
// reminders" setting each time, so a change in the popup takes effect on
// the very next reminder. `ratio` is how close the user was (1.0 = baseline).
async function showReminder(ratio) {
  const { persistentReminders } = await chrome.storage.local.get("persistentReminders");
  const persistent = persistentReminders === true;

  chrome.notifications.create(
    REMINDER_NOTIFICATION_ID,
    {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: "You're sitting close to the screen",
      message: "Try scooting back a bit.",
      priority: 1,
      // Only ask the OS to keep the notification on screen if the user
      // opted in. This path needs extra setup in the OS's notification
      // settings, so it's off by default (see README → Troubleshooting).
      requireInteraction: persistent,
    },
    () => {
      if (chrome.runtime.lastError) {
        // Chrome couldn't create the notification: say why, and don't count
        // it as a reminder that was shown.
        console.error("[background] notification failed:", chrome.runtime.lastError.message);
        return;
      }
      incrementTodayReminderCount();
      track("reminder_shown", { distance_ratio: ratio, persistent });
    }
  );
}

// Records at most one daily_heartbeat per calendar day. Called whenever the
// monitor window says it's still running; extra calls on the same day do
// nothing. This is what lets PostHog tell which days an install was active.
async function trackDailyHeartbeat() {
  const today = todayString();
  const { lastHeartbeatDate } = await chrome.storage.local.get("lastHeartbeatDate");
  if (lastHeartbeatDate === today) return;

  await chrome.storage.local.set({ lastHeartbeatDate: today });
  track("daily_heartbeat");
}

// Fires when the extension is first installed, updated, or reloaded. We only
// count genuine first installs.
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    track("extension_installed");
  }
});

// Fires when Chrome itself starts up. Monitoring only runs while the monitor
// window is open, so without this, monitoring stops every time Chrome
// restarts. If the user opted in, open the window again.
//
// The window is deliberately left visible: it's a plain reminder that the
// camera is in use, it keeps Chrome's camera permission prompt (if one is
// needed) where the user can see it, and the user can minimize it.
chrome.runtime.onStartup.addListener(async () => {
  const { autoStartMonitoring, enabled } = await chrome.storage.local.get([
    "autoStartMonitoring",
    "enabled",
  ]);

  // Start by ourselves only if the user opted in and hasn't switched
  // reminders off.
  if (autoStartMonitoring !== true || enabled === false) return;

  try {
    // Don't open a second window if one somehow already exists.
    const contexts = await chrome.runtime.getContexts({ documentUrls: [MONITOR_URL] });
    if (contexts.some((context) => context.windowId >= 0)) return;

    // `focused: false` keeps the user's typing focus where it was.
    await chrome.windows.create({
      url: MONITOR_URL,
      type: "popup",
      width: MONITOR_WIDTH,
      height: MONITOR_HEIGHT,
      focused: false,
    });
    track("monitor_auto_started");
  } catch (err) {
    console.error("[background] couldn't auto-start monitoring:", err);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.target !== "background") return;

  switch (message.type) {
    case "TOO_CLOSE_DETECTED":
      showReminder(message.ratio);
      break;

    case "BACK_AT_SAFE_DISTANCE":
      chrome.notifications.clear(REMINDER_NOTIFICATION_ID);
      track("reminder_resolved", {
        reason: message.reason,
        seconds_shown: message.secondsShown,
      });
      break;

    case "SETTING_CHANGED":
      track("settings_changed", { setting: message.setting, value: message.value });
      break;

    case "MONITORING_ACTIVE":
      trackDailyHeartbeat();
      break;

    default:
      break;
  }

  sendResponse({ ok: true });
});