import { Linking } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Location from 'expo-location';

// Central permission flows: every system prompt is requested from exactly
// one place. Both notifications and location behave identically: tapping
// "Enable" ALWAYS asks the OS first (the system dialog appears if it can),
// and system Settings is only offered afterwards when the OS reports a hard
// denial (canAskAgain === false) — never before the prompt is tried.
//
// Previously the first-launch sheet sent a denied notifications row straight
// to Settings without ever re-asking the OS (unlike location, which always
// re-requested). That mismatch is gone: both kinds now request first.

export async function openSystemSettings() {
  try {
    await Linking.openSettings();
    return true;
  } catch (_) {
    return false;
  }
}

// True when the OS still allows a prompt to be shown. `undetermined` is
// always askable; `denied` is only askable while canAskAgain is true.
export function isAskable(status, canAskAgain) {
  if (status === 'granted') return false;
  if (status === 'undetermined') return true;
  // `canAskAgain` may be undefined on some Expo versions — treat unknown
  // as askable so we try the OS prompt instead of jumping to Settings.
  return canAskAgain !== false;
}

export async function getNotificationPermissionDetailed() {
  try {
    const r = await Notifications.getPermissionsAsync();
    return { status: r.status, canAskAgain: r.canAskAgain !== false };
  } catch (_) {
    return { status: 'undetermined', canAskAgain: true };
  }
}

export async function getNotificationPermission() {
  return (await getNotificationPermissionDetailed()).status;
}

export async function requestNotificationPermissionDetailed() {
  try {
    // Identical to location: check current state, then ALWAYS try the OS
    // prompt (even when currently denied) — the OS itself decides whether
    // to show a dialog or return the hard-denied status immediately.
    const existing = await Notifications.getPermissionsAsync();
    if (existing.status === 'granted') {
      return { status: 'granted', canAskAgain: true };
    }
    const r = await Notifications.requestPermissionsAsync();
    return { status: r.status, canAskAgain: r.canAskAgain !== false };
  } catch (_) {
    return { status: 'denied', canAskAgain: false };
  }
}

export async function requestNotificationPermission() {
  return (await requestNotificationPermissionDetailed()).status;
}

export async function getLocationPermissionDetailed() {
  try {
    const r = await Location.getForegroundPermissionsAsync();
    return { status: r.status, canAskAgain: r.canAskAgain !== false };
  } catch (_) {
    return { status: 'undetermined', canAskAgain: true };
  }
}

export async function getLocationPermission() {
  return (await getLocationPermissionDetailed()).status;
}

export async function requestLocationPermissionDetailed() {
  try {
    const existing = await Location.getForegroundPermissionsAsync();
    if (existing.status === 'granted') {
      return { status: 'granted', canAskAgain: true };
    }
    const r = await Location.requestForegroundPermissionsAsync();
    return { status: r.status, canAskAgain: r.canAskAgain !== false };
  } catch (_) {
    return { status: 'denied', canAskAgain: false };
  }
}

export async function requestLocationPermission() {
  return (await requestLocationPermissionDetailed()).status;
}
