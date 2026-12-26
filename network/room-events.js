// A fresh signing identity per room. The invite secret never travels to a relay.
import { schnorr } from '../vendor/secp256k1.js';

export const ROOM_EVENT_KIND = 21347; // NIP-01 ephemeral event
const AUTH_EVENT_KIND = 22242;
const MAX_CLOCK_SKEW_SECONDS = 120;
const WIRE_CONTEXT = 'SideByScene/3';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function fromHex(value) {
  return Uint8Array.from(value.match(/../g), byte => parseInt(byte, 16));
}

export function randomHex(byteLength) {
  return toHex(crypto.getRandomValues(new Uint8Array(byteLength)));
}

function toBase64(bytes) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  }
  return btoa(binary);
}

function fromBase64(value) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

function serializeEvent(event) {
  return JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]);
}

function isRoomSignal(event, topic, ownPublicKey) {
  if (!event || event.kind !== ROOM_EVENT_KIND || event.pubkey === ownPublicKey) return false;
  const nowSeconds = Math.floor(Date.now() / 1000);
  return /^[0-9a-f]{64}$/.test(event.pubkey) && /^[0-9a-f]{64}$/.test(event.id)
    && /^[0-9a-f]{128}$/.test(event.sig) && Number.isInteger(event.created_at)
    && Math.abs(nowSeconds - event.created_at) <= MAX_CLOCK_SKEW_SECONDS
    && event.tags?.length === 1 && event.tags[0]?.[0] === 't' && event.tags[0]?.[1] === topic
    && typeof event.content === 'string' && event.content.length <= 8192;
}

export async function createIdentity(invite, { secretKey, publicKey } = schnorr.keygen()) {
  const author = toHex(publicKey);
  const context = JSON.stringify([WIRE_CONTEXT, invite.room, invite.video, invite.host]);
  const topic = toHex(await sha256(JSON.stringify([context, invite.secret])));
  const rawSecret = await crypto.subtle.importKey('raw', encoder.encode(invite.secret), 'HKDF', false, ['deriveKey']);
  const roomKey = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: await sha256(context), info: encoder.encode('room-v3') },
    rawSecret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );

  async function signEvent(kind, tags, content) {
    const event = { kind, tags, content, pubkey: author, created_at: Math.floor(Date.now() / 1000) };
    const id = await sha256(serializeEvent(event));
    event.id = toHex(id);
    event.sig = toHex(await schnorr.signAsync(id, secretKey));
    return event;
  }

  function encryptionParameters(iv, sender) {
    return { name: 'AES-GCM', iv, additionalData: encoder.encode(topic + ':' + sender) };
  }

  async function seal(message) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      encryptionParameters(iv, author), roomKey, encoder.encode(JSON.stringify(message))
    );
    const content = toBase64(iv) + '.' + toBase64(new Uint8Array(ciphertext));
    return signEvent(ROOM_EVENT_KIND, [['t', topic]], content);
  }

  async function open(event) {
    if (!isRoomSignal(event, topic, author)) return null;
    const id = await sha256(serializeEvent(event));
    if (toHex(id) !== event.id) return null;
    const parts = event.content.split('.');
    if (parts.length !== 2 || parts[0].length !== 16) return null;

    const [iv, ciphertext] = parts.map(fromBase64);
    const plaintext = await crypto.subtle.decrypt(encryptionParameters(iv, event.pubkey), roomKey, ciphertext);
    if (!await schnorr.verifyAsync(fromHex(event.sig), id, fromHex(event.pubkey))) return null;
    return JSON.parse(decoder.decode(plaintext));
  }

  function signRelayChallenge(relayUrl, challenge) {
    return signEvent(AUTH_EVENT_KIND, [['relay', relayUrl], ['challenge', challenge]], '');
  }

  return { author, topic, seal, open, signRelayChallenge };
}
