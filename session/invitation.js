// v3 pins the ephemeral host's Nostr public key in the invitation.
import { schnorr } from '../vendor/secp256k1.js';

function encode(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(token) {
  return Uint8Array.from(atob(token.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
}

export function randomToken(byteCount) {
  return encode(crypto.getRandomValues(new Uint8Array(byteCount)));
}

export function isToken(value, byteCount) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value)
    && value.length === Math.ceil(byteCount * 4 / 3) && encode(decode(value)) === value;
}

export function isVideoId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id);
}

export function validInvitation(invite) {
  return invite && isVideoId(invite.video) && isToken(invite.room, 16)
    && isToken(invite.secret, 32) && isToken(invite.host, 32);
}

export function invitationLink({ video, room, secret, host }) {
  return `https://www.youtube.com/watch?v=${video}#ls=3.${room}.${secret}.${host}`;
}

export function sameInvitation(a, b) {
  return a && b && a.room === b.room && a.secret === b.secret && a.video === b.video && a.host === b.host;
}

export function createInvitation(video) {
  const keys = schnorr.keygen();
  const invite = { video, room: randomToken(16), secret: randomToken(32), host: encode(keys.publicKey) };
  return { invite, keys };
}

export function hostAuthor(invite) {
  return Array.from(decode(invite.host), byte => byte.toString(16).padStart(2, '0')).join('');
}
