// Browser-only persistence: device id, learned profile, trip history.

import { DEFAULT_PROFILE, normalizeProfile } from '../scoring.js';

const KEYS = { device: 'safeexit.device', profile: 'safeexit.profile', last: 'safeexit.lastPlaces' };

function read(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable (private mode) */
  }
}

export function deviceId() {
  let id = read(KEYS.device, null);
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^a-zA-Z0-9-]/g, '');
    write(KEYS.device, id);
  }
  return id;
}

export function loadProfile() {
  return normalizeProfile(read(KEYS.profile, DEFAULT_PROFILE));
}

export function saveProfile(p) {
  write(KEYS.profile, normalizeProfile(p));
}

export function resetProfile() {
  write(KEYS.profile, DEFAULT_PROFILE);
  return normalizeProfile(DEFAULT_PROFILE);
}

export function loadLastPlaces() {
  return read(KEYS.last, null);
}

export function saveLastPlaces(v) {
  write(KEYS.last, v);
}
