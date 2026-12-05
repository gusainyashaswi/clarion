import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const deriveKey = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keyLength: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

const cost = { N: 2 ** 17, r: 8, p: 1 };
const saltLength = 16;
const keyLength = 64;
const maxmem = 256 * 1024 * 1024;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(saltLength);
  const hash = await deriveKey(password, salt, keyLength, { ...cost, maxmem });
  return ["scrypt", cost.N, cost.r, cost.p, salt.toString("base64"), hash.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, n, blockSize, parallelism, saltText, hashText, ...extra] = stored.split("$");
  if (algorithm !== "scrypt" || extra.length || !saltText || !hashText) {
    return false;
  }

  const N = Number(n);
  const r = Number(blockSize);
  const p = Number(parallelism);
  // Bound the work requested by a stored record before passing it to OpenSSL.
  if (!Number.isInteger(N) || N < 2 || N > 2 ** 18 || (N & (N - 1)) !== 0 ||
      !Number.isInteger(r) || r < 1 || r > 32 ||
      !Number.isInteger(p) || p < 1 || p > 4 || 128 * r * (N + p + 2) >= maxmem) {
    return false;
  }

  const salt = Buffer.from(saltText, "base64");
  const expected = Buffer.from(hashText, "base64");
  if (salt.length !== saltLength || expected.length !== keyLength ||
      salt.toString("base64") !== saltText || expected.toString("base64") !== hashText) {
    return false;
  }

  const actual = await deriveKey(password, salt, keyLength, { N, r, p, maxmem });
  return timingSafeEqual(expected, actual);
}
