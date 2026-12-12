// Auto-location: the first places a user sees should be from THEIR location,
// arranged automatically — no manual city picking required.
//
// Priority for the user's city:
//   1. Live GPS (only when location permission is already granted —
//      this module NEVER prompts; the system prompt belongs to the
//      first-launch sheet / Settings / location sheet).
//   2. Last GPS-detected city saved on this device.
//   3. The city on the user's profile (set at signup / in Edit Profile).
//
// Everything here is best-effort and silent: any failure returns null
// and callers fall back to "All Locations" with local-first ordering.
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';

export const USER_CITY_KEY = 'hlala_user_city';
export const ALL_LOCATIONS = 'All Locations';

export function normalizeCity(value) {
  return String(value || '').trim().toLowerCase();
}

// Tolerant match so dirty data ("Harare ", "Harare, Zimbabwe") still counts
// as the same city. Returns false when either side is empty.
export function isSameCity(a, b) {
  const x = normalizeCity(a);
  const y = normalizeCity(b);
  if (!x || !y) return false;
  return x === y || x.startsWith(y) || y.startsWith(x);
}

// Is this listing/mover in the user's city? Listings carry `city` (and a
// `suburb` that is sometimes the city); movers carry `city`.
export function isLocalToUser(item, userCity) {
  if (!item || !userCity) return false;
  if (isSameCity(item.city, userCity)) return true;
  // Only use suburb as a city clue when the listing has no city of its own.
  if (!String(item.city || '').trim() && isSameCity(item.suburb, userCity)) return true;
  return false;
}

// Stable partition: local rows first (in original order), then the rest.
// Keeps the feed arranged so the first-appearing places are the user's
// location without reshuffling the scores inside each band.
export function arrangeLocalFirst(list, userCity) {
  if (!userCity || !Array.isArray(list) || list.length < 2) return list;
  const local = [];
  const others = [];
  for (const item of list) {
    if (isLocalToUser(item, userCity)) local.push(item);
    else others.push(item);
  }
  if (local.length === 0 || local.length === list.length) return list;
  return [...local, ...others];
}

// Map a raw reverse-geocode result onto the known city list (the exact
// strings the location filter offers). Falls back to the raw detected
// name so sorting still works for towns outside the list.
export function matchKnownCity(detectedValues, knownCities) {
  const list = Array.isArray(knownCities) ? knownCities : [];
  const values = (Array.isArray(detectedValues) ? detectedValues : [detectedValues])
    .filter((v) => v && String(v).trim());
  const matched = list
    .filter((c) => c !== ALL_LOCATIONS)
    .find((city) => values.some((v) => String(v).toLowerCase().includes(city.toLowerCase())));
  if (matched) return matched;
  // Try the reverse direction too ("Victoria Falls, Zimbabwe" etc.)
  const reverse = list
    .filter((c) => c !== ALL_LOCATIONS)
    .find((city) => values.some((v) => city.toLowerCase().includes(String(v).toLowerCase())));
  return reverse || (values[0] ? String(values[0]).trim() : null);
}

// Silent GPS detect: reads the permission status WITHOUT asking. If the
// user hasn't granted location yet, returns null immediately — the
// first-launch sheet / Settings toggle is the only place that prompts.
export async function detectUserCityFromDevice({ knownCities, timeoutMs = 8000 } = {}) {
  if (Platform.OS === 'web') return null;
  try {
    const { status } = await Location.getForegroundPermissionsAsync();
    if (status !== 'granted') return null;
    const pos = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Location timed out')), timeoutMs)
      ),
    ]);
    const geo = await Location.reverseGeocodeAsync({
      latitude: pos.coords.latitude,
      longitude: pos.coords.longitude,
    });
    const g = (geo && geo[0]) || null;
    if (!g) return null;
    const detected = [g.city, g.locality, g.district, g.subregion, g.region];
    return matchKnownCity(detected, knownCities);
  } catch (_) {
    return null;
  }
}

export async function getSavedUserCity() {
  try {
    const raw = await AsyncStorage.getItem(USER_CITY_KEY);
    return raw ? String(raw).trim() : null;
  } catch (_) {
    return null;
  }
}

export async function saveUserCity(city) {
  const value = String(city || '').trim();
  if (!value) return;
  try {
    await AsyncStorage.setItem(USER_CITY_KEY, value);
  } catch (_) {}
}

// Pick the best city from every signal we have. Still normalises onto
// the known list when possible so the location filter can use it as-is.
export function resolveUserCity({ profileCity, savedCity, detectedCity, knownCities } = {}) {
  const candidates = [detectedCity, savedCity, profileCity]
    .filter((v) => v && String(v).trim());
  if (candidates.length === 0) return null;
  const known = Array.isArray(knownCities) ? knownCities : [];
  for (const candidate of candidates) {
    const matched = matchKnownCity([candidate], known);
    if (matched) return matched;
  }
  return String(candidates[0]).trim();
}
