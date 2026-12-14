// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Local, deterministic destination classification engine for GovernWorld.
 *
 * Classifies destination websites into risk tiers:
 * - TRUSTED_INTERNAL: 0 risk (EHRs, clinic portals, internal health networks)
 * - UNKNOWN_WEB: +10 risk (General internet websites)
 * - PERSONAL_STORAGE: +20 risk (Dropbox, Google Drive, Box, OneDrive)
 * - EXTERNAL_AI: +30 risk (ChatGPT, Claude, Gemini, Perplexity, Copilot, DeepSeek)
 *
 * Zero external network calls. Evaluated synchronously on-device.
 */

import { HEALTHCARE_DOMAINS } from "./phiEvidence.js";

export type DestinationCategory =
  | "TRUSTED_INTERNAL"
  | "UNKNOWN_WEB"
  | "PERSONAL_STORAGE"
  | "EXTERNAL_AI";

export interface DestinationDefinition {
  id: string;
  name: string;
  domains: string[];
  risk: number;
}

export interface DestinationClassification {
  category: DestinationCategory;
  risk: number;
  hostname: string;
  serviceId?: string;
  serviceName?: string;
  isAi: boolean;
  isTrusted: boolean;
}

export interface DestinationClassifierOptions {
  trustedInternalDomains?: string[];
  trustedAiDomains?: string[];
}

/** Built-in high-confidence AI destinations */
export const DEFAULT_AI_REGISTRY: readonly DestinationDefinition[] = [
  {
    id: "chatgpt",
    name: "ChatGPT / OpenAI",
    domains: ["chatgpt.com", "chat.openai.com", "platform.openai.com"],
    risk: 30,
  },
  {
    id: "claude",
    name: "Anthropic Claude",
    domains: ["claude.ai", "console.anthropic.com"],
    risk: 30,
  },
  {
    id: "gemini",
    name: "Google Gemini",
    domains: ["gemini.google.com", "aistudio.google.com"],
    risk: 30,
  },
  {
    id: "perplexity",
    name: "Perplexity AI",
    domains: ["perplexity.ai", "www.perplexity.ai"],
    risk: 30,
  },
  {
    id: "copilot",
    name: "Microsoft Copilot",
    domains: ["copilot.microsoft.com"],
    risk: 20,
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    domains: ["chat.deepseek.com", "deepseek.com"],
    risk: 30,
  },
  {
    id: "mistral",
    name: "Mistral / Le Chat",
    domains: ["chat.mistral.ai", "mistral.ai"],
    risk: 30,
  },
  {
    id: "poe",
    name: "Poe",
    domains: ["poe.com"],
    risk: 30,
  },
  {
    id: "huggingface",
    name: "Hugging Face Chat",
    domains: ["hf.co/chat", "huggingface.co/chat"],
    risk: 30,
  },
  {
    id: "cursor",
    name: "Cursor",
    domains: ["cursor.com", "www.cursor.com"],
    risk: 30,
  },
  {
    id: "replit",
    name: "Replit",
    domains: ["replit.com", "replit.app"],
    risk: 30,
  },
  {
    id: "phind",
    name: "Phind",
    domains: ["phind.com", "www.phind.com"],
    risk: 30,
  },
  {
    id: "you",
    name: "You.com",
    domains: ["you.com", "www.you.com"],
    risk: 30,
  },
  {
    id: "grok",
    name: "Grok / xAI",
    domains: ["grok.x.ai", "x.ai"],
    risk: 30,
  },
  {
    id: "character",
    name: "Character.AI",
    domains: ["character.ai", "beta.character.ai"],
    risk: 30,
  },
  {
    id: "pi",
    name: "Pi / Inflection",
    domains: ["pi.ai", "heypi.com"],
    risk: 30,
  },
  {
    id: "jasper",
    name: "Jasper AI",
    domains: ["jasper.ai", "app.jasper.ai"],
    risk: 30,
  },
  {
    id: "copy",
    name: "Copy.ai",
    domains: ["copy.ai", "app.copy.ai"],
    risk: 30,
  },
];

/** Built-in personal / cloud storage destinations */
export const DEFAULT_STORAGE_REGISTRY: readonly DestinationDefinition[] = [
  {
    id: "dropbox",
    name: "Dropbox",
    domains: ["dropbox.com", "www.dropbox.com", "paper.dropbox.com"],
    risk: 20,
  },
  {
    id: "google_drive",
    name: "Google Drive",
    domains: ["drive.google.com", "docs.google.com"],
    risk: 20,
  },
  {
    id: "onedrive",
    name: "Microsoft OneDrive",
    domains: ["onedrive.live.com", "onedrive.com"],
    risk: 20,
  },
  {
    id: "box",
    name: "Box",
    domains: ["box.com", "app.box.com"],
    risk: 20,
  },
  {
    id: "icloud",
    name: "Apple iCloud",
    domains: ["icloud.com", "www.icloud.com"],
    risk: 20,
  },
  {
    id: "wetransfer",
    name: "WeTransfer",
    domains: ["wetransfer.com"],
    risk: 20,
  },
];

/** Known healthcare EHR & clinical internal domain examples */
export const DEFAULT_TRUSTED_INTERNAL_PATTERNS: readonly string[] = [
  "*.internal",
  "*.local",
  "*.corp",
  "*.lan",
  "*.intranet",
  "*.home.arpa",
  "localhost",
  "127.0.0.1",
  "::1",
  ...HEALTHCARE_DOMAINS.map((d) => "*." + d),
  ...HEALTHCARE_DOMAINS,
];

/** Cloud metadata endpoints that must NEVER be classified as trusted internal systems */
const UNTRUSTED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "metadata.google.internal",
  "metadata.internal",
  "metadata.azure.internal",
  "instance-data",
]);

/** Normalize host or full URL into a clean lowercase hostname without port */
export function normalizeHostname(urlOrHost: string): string {
  if (!urlOrHost || typeof urlOrHost !== "string") return "";
  let host = urlOrHost.trim().toLowerCase();
  try {
    if (host.includes("://")) {
      const u = new URL(host);
      host = u.hostname;
    } else {
      const slash = host.indexOf("/");
      if (slash >= 0) {
        host = host.slice(0, slash);
      }
      if (host.startsWith("[")) {
        const closeBracket = host.indexOf("]");
        if (closeBracket >= 0) {
          host = host.slice(1, closeBracket);
        }
      } else if (!host.includes(":")) {
        // No port to strip
      } else if ((host.match(/:/g) ?? []).length === 1) {
        // host:port (IPv4 or domain with port)
        const colon = host.indexOf(":");
        if (colon >= 0) {
          host = host.slice(0, colon);
        }
      }
    }
  } catch {
    // Keep fallback cleaned host
  }
  return host.replace(/^\[|\]$/g, "").replace(/^\.+|\.+$/g, "");
}

/** Check if a hostname matches a domain pattern (supports exact and *.example.com wildcard) */
export function matchesDomainPattern(pattern: string, hostname: string): boolean {
  if (!pattern || !hostname) return false;
  const p = pattern.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (p === h) return true;
  if (p.startsWith("*.")) {
    const root = p.slice(2);
    return h === root || h.endsWith("." + root);
  }
  if (p.startsWith(".")) {
    const root = p.slice(1);
    return h === root || h.endsWith("." + root);
  }
  // If pattern does not have wildcard, match exact or subdomains (e.g. "chatgpt.com" matches "sub.chatgpt.com")
  return h === p || h.endsWith("." + p);
}

/**
 * Classifies a destination hostname into category and destination risk score.
 */
export function classifyDestination(
  urlOrHost: string = "",
  options: DestinationClassifierOptions = {}
): DestinationClassification {
  const host = normalizeHostname(urlOrHost);

  // 0. Never trust cloud metadata endpoints even if they end with .internal
  if (
    UNTRUSTED_METADATA_HOSTS.has(host) ||
    host.startsWith("169.254.") ||
    /^::ffff:(?:169\.254\.|a9fe:)/i.test(host)
  ) {
    return {
      category: "UNKNOWN_WEB",
      risk: 20,
      hostname: host,
      serviceId: "cloud_metadata",
      serviceName: "Untrusted Metadata Endpoint",
      isAi: false,
      isTrusted: false,
    };
  }

  // 1. Check for Trusted Internal Domains
  const trustedPatterns = [
    ...(options.trustedInternalDomains ?? []),
    ...DEFAULT_TRUSTED_INTERNAL_PATTERNS,
  ];
  for (const pattern of trustedPatterns) {
    if (matchesDomainPattern(pattern, host)) {
      return {
        category: "TRUSTED_INTERNAL",
        risk: 0,
        hostname: host,
        serviceId: "trusted_internal",
        serviceName: "Trusted Internal System",
        isAi: false,
        isTrusted: true,
      };
    }
  }

  // 2. Check for Trusted AI (Enterprise / internal sanctioned AI)
  if (options.trustedAiDomains && options.trustedAiDomains.length > 0) {
    for (const pattern of options.trustedAiDomains) {
      if (matchesDomainPattern(pattern, host)) {
        return {
          category: "EXTERNAL_AI",
          risk: 10, // Enterprise sanctioned AI gets reduced risk
          hostname: host,
          serviceId: "trusted_ai",
          serviceName: "Sanctioned Enterprise AI",
          isAi: true,
          isTrusted: true,
        };
      }
    }
  }

  // 3. Check External AI Registry
  for (const aiDef of DEFAULT_AI_REGISTRY) {
    for (const domain of aiDef.domains) {
      if (matchesDomainPattern(domain, host)) {
        return {
          category: "EXTERNAL_AI",
          risk: aiDef.risk,
          hostname: host,
          serviceId: aiDef.id,
          serviceName: aiDef.name,
          isAi: true,
          isTrusted: false,
        };
      }
    }
  }

  // 4. Check Personal / Cloud Storage Registry
  for (const storageDef of DEFAULT_STORAGE_REGISTRY) {
    for (const domain of storageDef.domains) {
      if (matchesDomainPattern(domain, host)) {
        return {
          category: "PERSONAL_STORAGE",
          risk: storageDef.risk,
          hostname: host,
          serviceId: storageDef.id,
          serviceName: storageDef.name,
          isAi: false,
          isTrusted: false,
        };
      }
    }
  }

  // 5. Default / Unknown Web
  return {
    category: "UNKNOWN_WEB",
    risk: 10,
    hostname: host,
    serviceId: "unknown_web",
    serviceName: "External Website",
    isAi: false,
    isTrusted: false,
  };
}
