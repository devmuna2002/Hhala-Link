import { DeviceEventEmitter } from 'react-native';

export const FEED_SCROLL_EVENT = 'FEED_SCROLL';
export const HOME_TOP_EVENT = 'HOME_TOP';

export function emitFeedScroll(dy) {
  DeviceEventEmitter.emit(FEED_SCROLL_EVENT, dy);
}

export function emitHomeTop() {
  DeviceEventEmitter.emit(HOME_TOP_EVENT);
}