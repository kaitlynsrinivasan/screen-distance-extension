// popup.js — settings UI + a button to open the monitoring window.
//
// Note: this button's job is just "open the monitoring window" — it's a
// repeatable action, not a one-time setup step. The actual camera
// permission grant happens inside monitor.js itself, the first time that
// window opens without prior access.

const grantBtn = document.getElementById("grantBtn");
const statusDot = document.getElementById("statusDot");
const enabledToggle = document.getElementById("enabledToggle");
const persistentToggle = document.getElementById("persistentToggle");
const todayCount = document.getElementById("todayCount");

const MONITOR_URL = chrome.runtime.getURL("monitor.html");

// Today's date as YYYY-MM-DD in the user's local time zone. (background.js
// has the same helper; it saves the date alongside each day's reminder count.)
function todayString() {
  return new Date().toLocaleDateString("en-CA");
}

// Tells background.js that a setting changed, so it can record the event.
function reportSettingChange(setting, value) {
  chrome.runtime
    .sendMessage({ target: "background", type: "SETTING_CHANGED", setting, value })
    .catch((err) => console.error("[popup] couldn't report setting change:", err));
}

function createMonitorWindow() {
  chrome.windows.create({
    url: MONITOR_URL,
    type: "popup",
    width: 340,
    height: 280,
  });
}

// Opens the monitoring window, unless one is already open, in which case it
// brings that one to the front instead of making a second copy.
async function openOrFocusMonitorWindow() {
  // Ask Chrome whether any part of this extension is currently showing
  // monitor.html. A windowId of -1 would mean "not inside a window".
  const contexts = await chrome.runtime.getContexts({ documentUrls: [MONITOR_URL] });
  const existing = contexts.find((context) => context.windowId >= 0);

  if (existing) {
    // `state: "normal"` also un-minimizes the window if it was minimized.
    await chrome.windows.update(existing.windowId, { state: "normal", focused: true });
  } else {
    createMonitorWindow();
  }
}

grantBtn.addEventListener("click", async () => {
  try {
    await openOrFocusMonitorWindow();
  } catch (err) {
    // If the check fails for any reason, a possible duplicate window is
    // better than a button that does nothing.
    console.error("[popup] couldn't look for an existing monitor window:", err);
    createMonitorWindow();
  }
});

// Shows today's reminder count. `saved` looks like { date: "2026-12-01", count: 3 }.
// A count saved on an earlier day doesn't count as today's, so we show 0.
function showTodayCount(saved) {
  todayCount.textContent = saved && saved.date === todayString() ? saved.count : 0;
}

enabledToggle.addEventListener("change", async () => {
  await chrome.storage.local.set({ enabled: enabledToggle.checked });
  reportSettingChange("reminders_enabled", enabledToggle.checked);
  // The monitoring window hears about this change through chrome.storage
  // and pauses or resumes itself.
});

persistentToggle.addEventListener("change", async () => {
  await chrome.storage.local.set({ persistentReminders: persistentToggle.checked });
  reportSettingChange("persistent_reminders", persistentToggle.checked);
});

// If a reminder fires while the popup is open, update the count live.
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.reminderCount) {
    showTodayCount(changes.reminderCount.newValue);
  }
});

// Restore saved state when the popup opens.
(async function init() {
  const { cameraGranted, enabled, persistentReminders, reminderCount } =
    await chrome.storage.local.get([
      "cameraGranted",
      "enabled",
      "persistentReminders",
      "reminderCount",
    ]);

  // Reflect whether camera access is currently working, but keep the button
  // clickable either way — reopening the monitor window is always a valid
  // action, whether to start it fresh or bring it back after it was closed.
  grantBtn.textContent = cameraGranted ? "Open monitoring window" : "Grant camera access";
  if (cameraGranted) {
    statusDot.classList.add("active");
  }

  if (enabled === false) {
    enabledToggle.checked = false;
  }
  // Off unless the user has explicitly turned it on.
  persistentToggle.checked = persistentReminders === true;
  showTodayCount(reminderCount);
})();