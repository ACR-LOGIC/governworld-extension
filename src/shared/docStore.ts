// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { MAX_MESSAGE_BYTES } from "./types.js";
import { openDocDb, docPutMeta, DB_NAME, DB_VERSION, STORE } from "./docDb.js";
import {
  decryptFromStaging,
  encryptForStaging,
  encryptStagedBytes,
  isEncryptedStagedBytes,
  resolveStagedCrypto,
} from "./docSandbox.js";

// Re-exported for compatibility: the database/store layout lives in docDb.ts,
// the single connection manager for the document store.
export { DB_NAME, DB_VERSION, STORE };
export {
  PREVIEW_KEY_RE,
  previewKey,
  isPreviewKey,
  PAGE_IMAGE_KEY_RE,
  pageImageKey,
  isPageImageKey,
  REDACTED_KEY_RE,
  redactedKey,
  isRedactedKey,
  REDACTED_MANIFEST_KEY_RE,
  redactedManifestKey,
  isRedactedManifestKey,
  isRedactedDocRef,
  type RedactedPageRef,
  type RedactedDocRef,
} from "./docKeys.js";

/**
 * Shared IndexedDB handle for document bytes and rendered page previews.
 *
 * Preview images used to travel inside the POPUP_DOC_STATE runtime message as
 * base64 data URLs. Every message is bounded by MAX_MESSAGE_BYTES (64 KB), and a
 * single 1240x1754 page preview is several megabytes, so `validateMessage`
 * rejected the message with "Message exceeds size limit" and the popup dropped it
 * silently — the Document Studio could never open. Previews are persisted here
 * and referenced by a short key instead, which keeps the message small and leaves
 * the size guard doing its job.
 *
 * The database and store are shared with the service worker so staged files
 * survive popup reloads; docDb.ts is the single connection manager, and every
 * operation here goes through it (bounded open, timeouts, stale-connection
 * recovery).
 */

export async function putDocBytes(key: string, bytes: ArrayBuffer): Promise<void> {
  // Sandbox passcode lock: previews, page images and redacted pages are
  // staged document content, so they are encrypted at rest under the same
  // sandbox key as the original (docSandbox.ts) and refused while locked.
  const stored = await encryptForStaging(key, bytes);
  const db = await openDocDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(stored, key);
    tx.oncomplete = () => resolve(null);
    tx.onerror = () => reject(tx.error ?? new Error("Could not store the document bytes"));
  });
  // Write timestamp, used by the TTL purge. Best-effort.
  await docPutMeta(key, Date.now()).catch(() => undefined);
}

export async function getDocBytes(key: string): Promise<ArrayBuffer | null> {
  const db = await openDocDb();
  const stored = await new Promise<ArrayBuffer | null>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve((req.result as ArrayBuffer | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error("Could not read the document bytes"));
  });
  if (!stored) return null;
  return decryptFromStaging(key, stored);
}

/** Raw stored record, no decryption. Migration/wipe/audit use only. */
export async function getRawDocBytes(key: string): Promise<ArrayBuffer | null> {
  const db = await openDocDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve((req.result as ArrayBuffer | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error("Could not read the document bytes"));
  });
}

async function putRawDocBytes(key: string, bytes: ArrayBuffer): Promise<void> {
  const db = await openDocDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(bytes, key);
    tx.oncomplete = () => resolve(null);
    tx.onerror = () => reject(tx.error ?? new Error("Could not store the document bytes"));
  });
  await docPutMeta(key, Date.now()).catch(() => undefined);
}

/**
 * Encrypt any staged records still sitting as plaintext (staged before the
 * passcode was set up). Run after setup and after unlock; a no-op while
 * locked or unconfigured. Returns how many records were migrated.
 */
export async function migratePlaintextStagedRecords(): Promise<number> {
  const cryptoMode = await resolveStagedCrypto();
  if (cryptoMode.mode !== "unlocked") return 0;
  const db = await openDocDb();
  let migrated = 0;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve();
        return;
      }
      const key = String(cursor.key);
      const raw = cursor.value as ArrayBuffer;
      if (!raw || raw.byteLength === 0 || isEncryptedStagedBytes(raw)) {
        cursor.continue();
        return;
      }
      // Encrypt and rewrite in the same transaction
      cursor.update(encryptStagedBytes(cryptoMode.key, key, raw));
      migrated += 1;
      cursor.continue();
    };
    req.onerror = () => reject(req.error ?? new Error("Could not migrate plaintext staged records"));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not migrate plaintext staged records"));
  });
  return migrated;
}

/**
 * Delete every staged sandbox record (originals, previews, redacted pages
 * and waiting redacted copies). Used only by the sandbox reset flow, after
 * the user confirms the wipe warning. The user's original file outside the
 * sandbox is not in this store and is never touched. Returns keys deleted.
 */
export async function wipeAllStagedRecords(): Promise<number> {
  const keys = await listDocKeys();
  const db = await openDocDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not wipe the document sandbox"));
  });
  return keys.length;
}

export async function deleteDocBytes(key: string): Promise<void> {
  const db = await openDocDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not delete the document bytes"));
  });
}

export async function listDocKeys(): Promise<string[]> {
  const db = await openDocDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAllKeys();
    req.onsuccess = () => resolve(Array.from(req.result ?? [], (k) => String(k)));
    req.onerror = () => reject(req.error ?? new Error("Could not list staged keys"));
  });
}

export async function deleteDocBytesByPrefix(prefix: string): Promise<number> {
  if (!prefix) return 0;
  const db = await openDocDb();
  return new Promise((resolve, reject) => {
    let deleted = 0;
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const req = store.getAllKeys();
    req.onsuccess = () => {
      for (const rawKey of req.result ?? []) {
        const key = String(rawKey);
        if (key === prefix || key.startsWith(`${prefix}::`)) {
          store.delete(rawKey);
          deleted += 1;
        }
      }
    };
    tx.oncomplete = () => resolve(deleted);
    tx.onerror = () => reject(tx.error ?? new Error("Could not delete the document bytes"));
  });
}

/** Resolve a stored preview into an object URL suitable for `<img src>`. */
export async function previewObjectUrl(key: string): Promise<string | null> {
  const bytes = await getDocBytes(key);
  if (!bytes || bytes.byteLength === 0) return null;
  return URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
}

export { MAX_MESSAGE_BYTES };
