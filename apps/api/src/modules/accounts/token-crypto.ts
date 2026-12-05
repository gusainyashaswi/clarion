import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const algorithm = "aes-256-gcm";
const ivLength = 12;
const tagLength = 16;

export function encryptToken(plaintext: string, key: Buffer): string {
  const iv = randomBytes(ivLength);
  const cipher = createCipheriv(algorithm, key, iv, { authTagLength: tagLength });
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  // Format: v1:<base64 IV>:<base64 authentication tag>:<base64 ciphertext>.
  return ["v1", ...[iv, cipher.getAuthTag(), ciphertext].map((value) => value.toString("base64"))].join(":");
}

export function decryptToken(stored: string, key: Buffer): string {
  const [version, ...encoded] = stored.split(":");
  const [iv, tag, ciphertext] = encoded.map((part) => Buffer.from(part, "base64"));
  const failure = "Unable to decrypt token";
  if (version !== "v1" || encoded.length !== 3 || iv.length !== ivLength ||
      tag.length !== tagLength ||
      [iv, tag, ciphertext].some((part, index) => part.toString("base64") !== encoded[index])) {
    throw new Error(failure);
  }

  try {
    const decipher = createDecipheriv(algorithm, key, iv, { authTagLength: tagLength });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new Error(failure);
  }
}
