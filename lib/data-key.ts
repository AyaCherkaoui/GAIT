import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

const PREFIX = "enc1:";

/** INK_DATA_KEY: 32 random bytes, base64 (openssl rand -base64 32). Encrypts student names at rest. Without it nothing works, so fail loudly. */
function masterKey(): Buffer {
  const raw = process.env.INK_DATA_KEY?.trim();
  const key = raw ? Buffer.from(raw, "base64") : Buffer.alloc(0);
  if (key.length !== 32) throw new Error("INK_DATA_KEY is not set (use 32 random bytes, base64: openssl rand -base64 32). See .env.example.");
  return key;
}

export function requireDataKey() {
  masterKey();
}

/** One subkey per purpose, so the encryption key and the lookup-hash key are never the same bytes. */
const subkey = (info: string) => Buffer.from(hkdfSync("sha256", masterKey(), Buffer.alloc(0), info, 32));

export function isEncrypted(v: string | null | undefined): boolean {
  return typeof v === "string" && v.startsWith(PREFIX);
}

/** AES-256-GCM, random nonce per value: "enc1:" + base64(nonce | tag | ciphertext). An empty value stays empty. */
export function encryptName(plain: string): string {
  if (!plain) return "";
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", subkey("ink-name-encryption"), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

/** Reads a stored name. A value without the prefix is a row not yet migrated and is returned as it is. */
export function decryptName(stored: string | null | undefined): string {
  if (!stored) return "";
  if (!isEncrypted(stored)) return stored;
  const buf = Buffer.from(stored.slice(PREFIX.length), "base64");
  const d = createDecipheriv("aes-256-gcm", subkey("ink-name-encryption"), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
}

/** Stable lookup value for a first name (case-insensitive), so a tutee can be found without storing the name in plaintext. */
export function nameHash(firstName: string): string {
  return createHmac("sha256", subkey("ink-name-lookup")).update(firstName.trim().toLowerCase()).digest("hex");
}
