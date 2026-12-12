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


