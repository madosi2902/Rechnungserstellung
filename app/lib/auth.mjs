import { createHmac, timingSafeEqual } from "node:crypto";

const DAYS = 30;

const sign = (secret, data) => createHmac("sha256", secret).update(data).digest("base64url");

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function checkPassword(password, expected) {
  return Boolean(expected) && safeEqual(password ?? "", expected);
}

export function issueToken(secret, now = Date.now()) {
  const exp = String(now + DAYS * 864e5);
  return `${exp}.${sign(secret, exp)}`;
}

export function verifyToken(token, secret, now = Date.now()) {
  if (!secret || typeof token !== "string") return false;
  const [exp, sig] = token.split(".");
  return Boolean(exp && sig) && safeEqual(sig, sign(secret, exp)) && Number(exp) > now;
}
