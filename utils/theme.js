import React, { createContext, useContext, useEffect, useState } from 'react';
import { Appearance } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const THEME_KEY = 'hlala_theme_mode';

export const lightPalette = {
  bg: '#FFFFFF',
  card: '#FFFFFF',
  text: '#000000',
  title: '#111827',
  primary: '#111827',
  sub: '#555555',
  sub2: '#6B7280',
  hairline: '#EFEFEF',
  hairline2: '#F0F0F0',
  input: '#F0F0F0',
  chip: '#EEF3FC',
  tile: '#F0F0F0',
  statusBar: 'dark-content',
};

export const darkPalette = {
  bg: '#000000',
  card: '#1A1A20',
  text: '#FFFFFF',
  title: '#FFFFFF',
  primary: '#FFFFFF',
  sub: '#A1A1A6',
  sub2: '#8E8E93',
  hairline: '#34343C',
  hairline2: '#26262B',
  input: '#26262B',
  chip: '#1C1C1E',
  tile: '#26262B',
  statusBar: 'light-content',
};

const ThemeContext = createContext({ dark: true, t: darkPalette, setDark: () => {} });

export function ThemeProvider({ children }) {
  // Dark by default; a saved choice always wins (only an explicit
  // 'light' stored by the user flips it back).
  const [dark, setDarkState] = useState(true);
  useEffect(() => {
    AsyncStorage.getItem(THEME_KEY)
      .then((v) => { setDarkState(v !== 'light'); })
      .catch(() => {});
  }, []);
  const setDark = (v) => {
    setDarkState(!!v);
    AsyncStorage.setItem(THEME_KEY, v ? 'dark' : 'light').catch(() => {});
  };
  // Keep native surfaces (keyboard, selection menus) on the same scheme as
  // the in-app theme. Guarded: react-native-web has no setColorScheme.
  useEffect(() => {
    if (typeof Appearance?.setColorScheme === 'function') {
      Appearance.setColorScheme(dark ? 'dark' : 'light');
    }
  }, [dark]);
  const t = dark ? darkPalette : lightPalette;
  return <ThemeContext.Provider value={{ dark, t, setDark }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}
