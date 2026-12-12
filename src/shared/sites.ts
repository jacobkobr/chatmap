// the chat sites chatmap runs on. kept apart from the adapters so the
// options page (export) can label and link chats without loading them.
export const SITES = {
  chatgpt: {
    name: "ChatGPT",
    hosts: ["chatgpt.com", "chat.openai.com"],
    link: (convId: string) => `https://chatgpt.com/c/${convId}`,
  },
  claude: {
    name: "Claude",
    hosts: ["claude.ai"],
    link: (convId: string) => `https://claude.ai/chat/${convId}`,
  },
  gemini: {
    name: "Gemini",
    hosts: ["gemini.google.com"],
    link: (convId: string) => `https://gemini.google.com/app/${convId}`,
  },
} as const;

export type SiteId = keyof typeof SITES;

export function siteForHost(hostname: string): SiteId | null {
  for (const id of Object.keys(SITES) as SiteId[]) {
    if ((SITES[id].hosts as readonly string[]).includes(hostname)) return id;
  }
  return null;
}

// chats cached before other sites were supported are all chatgpt
export function siteOf(site: string | undefined): (typeof SITES)[SiteId] {
  return site && site in SITES ? SITES[site as SiteId] : SITES.chatgpt;
}

// sites chatmap only runs on once the user allows them. asking for these
// up front would make chrome disable the extension for every existing user
// until they accepted the new permission on update.
export const OPTIONAL_SITES: { id: SiteId; origins: string[] }[] = [
  { id: "claude", origins: ["https://claude.ai/*"] },
  { id: "gemini", origins: ["https://gemini.google.com/*"] },
];

// messages from the content script to the service worker
export const MSG_OPEN_SETTINGS = "chatmap:open-settings";
export const MSG_OFF_SITES = "chatmap:off-sites";
