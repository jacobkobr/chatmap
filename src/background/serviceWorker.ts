import { OPTIONAL_SITES, MSG_OPEN_SETTINGS, MSG_OFF_SITES } from "../shared/sites";

// chatgpt's content script is declared in the manifest. the optional sites
// get the same script registered here, but only once the user has allowed
// them, and unregistered again if access is removed.
const CONTENT_JS = "content/index.js";
const scriptId = (site: string) => `chatmap-${site}`;

async function syncContentScripts(): Promise<void> {
  const registered = new Set(
    (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id)
  );
  for (const site of OPTIONAL_SITES) {
    const id = scriptId(site.id);
    const allowed = await chrome.permissions.contains({ origins: site.origins });
    if (allowed && !registered.has(id)) {
      await chrome.scripting.registerContentScripts([
        { id, matches: site.origins, js: [CONTENT_JS], runAt: "document_idle" },
      ]);
    } else if (!allowed && registered.has(id)) {
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
    }
  }
}

// tabs already open when access is granted get the script right away
// instead of waiting for a reload
async function injectIntoOpenTabs(origins: string[]): Promise<void> {
  const tabs = await chrome.tabs.query({ url: origins });
  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    chrome.scripting
      .executeScript({ target: { tabId: tab.id }, files: [CONTENT_JS] })
      .catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(() => void syncContentScripts());
chrome.runtime.onStartup.addListener(() => void syncContentScripts());

chrome.permissions.onAdded.addListener((added) => {
  void syncContentScripts();
  if (added.origins?.length) void injectIntoOpenTabs(added.origins);
});
chrome.permissions.onRemoved.addListener(() => void syncContentScripts());

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // only chatmap's own scripts
  if (sender.id !== chrome.runtime.id) return;
  if (msg?.type === MSG_OPEN_SETTINGS) {
    // the toolbar popup is where the site toggles live; fall back to the
    // settings tab where the popup can't be opened programmatically
    chrome.action.openPopup().catch(() => chrome.runtime.openOptionsPage());
    return;
  }
  // which optional sites the user hasn't turned on yet
  if (msg?.type === MSG_OFF_SITES) {
    Promise.all(
      OPTIONAL_SITES.map((s) => chrome.permissions.contains({ origins: s.origins }))
    ).then((allowed) => reply(OPTIONAL_SITES.filter((_, i) => !allowed[i]).map((s) => s.id)));
    return true;
  }
});
