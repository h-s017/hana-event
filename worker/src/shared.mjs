import {timingSafeEqual} from 'node:crypto';

export function equal(left,right) {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  return a.length===b.length && timingSafeEqual(a,b);
}

export async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export function sql(db,statement,...values) {
  return db.prepare(statement).bind(...values);
}
