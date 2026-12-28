// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.

const IDB_NAME = "gw-proxy-keystore";
const IDB_STORE = "keys";
const IDB_KEY_ID = "es256-receipt-keypair";

export interface ProxyReceiptClaims {
  iss: string;
  sub: string;
  aud: string;
  jti: string;
  iat: number;
  exp: number;
  seq: number;
  policy_ver: number;
  outcome: "allow" | "allow_with_rules" | "redacted" | "block";
  categories_checked: string[];
  categories_redacted: string[];
  payload_sha256: string;
  dest_host: string;
  dest_path_prefix: string;
  token_type: "receipt" | "session";
  cnf: { "x5t#S256": string };
}

function openKeyStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"));
  });
}

async function idbGetKeyPair(): Promise<CryptoKeyPair | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openKeyStore();
    return await new Promise<CryptoKeyPair | null>((resolve) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_KEY_ID);
      req.onsuccess = () => {
        const val = req.result as CryptoKeyPair | undefined;
        if (val && val.publicKey && val.privateKey) {
          resolve(val);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

async function idbPutKeyPair(pair: CryptoKeyPair): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openKeyStore();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(pair, IDB_KEY_ID);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Non-fatal fallback: keep keypair in memory for this lifetime.
  }
}

export class ExtensionReceiptSigner {
  private keyPair: CryptoKeyPair | null = null;
  private initPromise: Promise<void> | null = null;

  async init(): Promise<void> {
    if (this.keyPair) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const existing = await idbGetKeyPair();
      if (existing) {
        this.keyPair = existing;
        return;
      }
      // Non-extractable private key stays inside the browser's WebCrypto/IDB keystore.
      const generated = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign", "verify"]
      );
      this.keyPair = generated;
      await idbPutKeyPair(generated);
    })();

    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  /** Test helper to simulate an MV3 service worker sleep/wake clearing memory. */
  public resetMemoryCacheForTest(): void {
    this.keyPair = null;
  }

  async exportPublicJWK(
    kid: string
  ): Promise<JsonWebKey & { kid: string; alg: string; use: string }> {
    if (!this.keyPair) {
      await this.init();
    }
    const jwk = await crypto.subtle.exportKey("jwk", this.keyPair!.publicKey);
    return {
      kty: jwk.kty,
      crv: jwk.crv,
      x: jwk.x,
      y: jwk.y,
      kid,
      alg: "ES256",
      use: "sig",
    };
  }

  async signReceiptJWT(claims: ProxyReceiptClaims, kid: string): Promise<string> {
    if (!this.keyPair) {
      await this.init();
    }
    const header = { alg: "ES256", typ: "JWT", kid };
    const encodedHeader = base64UrlEncodeBytes(
      new TextEncoder().encode(JSON.stringify(header))
    );
    const encodedPayload = base64UrlEncodeBytes(
      new TextEncoder().encode(JSON.stringify(claims))
    );
    const signingInput = `${encodedHeader}.${encodedPayload}`;

    const rawSig = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      this.keyPair!.privateKey,
      new TextEncoder().encode(signingInput)
    );

    return `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(rawSig))}`;
  }
}

export function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
