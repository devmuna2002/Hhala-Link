import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  StatusBar,
  AppState,
  Alert,
  Platform,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { NavigationContainer, createNavigationContainerRef, DefaultTheme, DarkTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import Constants from 'expo-constants';
import { useFonts } from 'expo-font';
import {
  Poppins_400Regular,
  Poppins_500Medium,
  Poppins_600SemiBold,
  Poppins_700Bold,
  Poppins_900Black,
} from '@expo-google-fonts/poppins';

import {
  signOutAndClear,
  consumeExplicitSignOut,
  onLogoutStateChange,
  emitLogout,
} from './utils/auth';
import { supabase, getSessionUser } from './supabase';
import { ThemeProvider, useTheme } from './utils/theme';
import ErrorBoundary from './components/ErrorBoundary';
import AvatarUploadModal from './components/AvatarUploadModal';

// Screens
import AuthScreen from './screens/AuthScreen';
import HomeScreen from './screens/HomeScreen';
import ApprovalPendingScreen from './screens/ApprovalPendingScreen';
import MainTabs from './screens/MainTabs';
import DetailScreen from './screens/DetailScreen';
import NotificationsScreen from './screens/NotificationsScreen';
import EditProfileScreen from './screens/EditProfileScreen';
import ProfileScreen from './screens/ProfileScreen';
import PublicProfileScreen from './screens/PublicProfileScreen';
import GenericScreen from './screens/GenericScreen';
import ChatRoomScreen from './screens/ChatRoomScreen';
import AddListingScreen from './screens/AddListingScreen';
import AgentHomeScreen from './screens/AgentHomeScreen';
import SettingsScreen from './screens/SettingsScreen';
import SupportScreen from './screens/SupportScreen';
import PaymentScreen from './screens/PaymentScreen';
import UserListScreen from './screens/UserListScreen';
import PaynowWebViewScreen from './screens/PaynowWebViewScreen';
import SavedScreen from './screens/SavedScreen';
import MoversListScreen from './screens/MoversListScreen';
import MoverDetailScreen from './screens/MoverDetailScreen';
import BookMoverScreen from './screens/BookMoverScreen';
import MyMoverBookingsScreen from './screens/MyMoverBookingsScreen';
import MoverReviewScreen from './screens/MoverReviewScreen';
import NotificationDetailScreen from './screens/NotificationDetailScreen';
import MyDraftsScreen from './screens/MyDraftsScreen';

const navigationRef = createNavigationContainerRef();
const Stack = createNativeStackNavigator();

const EXPO_PUBLIC_API_URL = (
  process.env.EXPO_PUBLIC_API_URL ||
  Constants.expoConfig?.extra?.apiUrl ||
  'https://api.bluebrands.co.zw'
).replace(/\/$/, '');

const API_BASE = `${EXPO_PUBLIC_API_URL}/api`;

function mapUser(user) {
  if (!user) return null;
  const fullName = user.full_name || `${user.first_name || ''} ${user.last_name || ''}`.trim();
  return {
    ...user,
    id: String(user.id),
    user_metadata: {
      role: user.role || 'tenant',
      first_name: user.first_name || fullName.split(/\s+/)[0] || '',
      last_name: user.last_name || fullName.split(/\s/).slice(1).join(' '),
      phone_number: user.phone_number || user.phone || '',
      ...(user.user_metadata || {}),
    },
  };
}

function AppContent() {
  const [session, setSession] = useState(null);
  const [userProfile, setUserProfile] = useState(null);
  const [isAuthLoading, setAuthLoading] = useState(true);
  const isMountedRef = useRef(true);
  const { dark: isDark, t: theme } = useTheme();

  const loadUserProfile = useCallback(async (userId) => {
    try {
      const token = await AsyncStorage.getItem('hlala_link_token');
      const response = await fetch(`${API_BASE}/profiles/me`, {
        method: 'GET',
        headers: {
          Authorization: token ? `Bearer ${token}` : '',
        },
      });
      const data = await response.json();
      if (data.success && data.user) {
        if (isMountedRef.current) {
          setUserProfile(data.user);
        }
        console.log('[App] Profile loaded:', data.user.full_name || data.user.email);
      } else if (response.status === 404) {
        // Deleted account: the profile row is gone (JWT still verifies).
        // Sign out locally instead of idling as logged-in with no account.
        // Other failures (network/5xx) keep the existing tolerant path below.
        console.log('[App] Profile gone (404) — signing out deleted account');
        if (isMountedRef.current) {
          setUserProfile(null);
        }
        try {
          const token = await AsyncStorage.getItem('hlala_link_token');
          if (token) {
            Promise.resolve(signOutAndClear()).catch(() => {});
          }
        } catch (_) {}
      } else {
        console.log('[App] Profile load failed:', data?.message);
        if (isMountedRef.current) {
          setUserProfile(null);
        }
      }
    } catch (error) {
      console.log('[App] Profile load error:', error.message);
      if (isMountedRef.current) {
        setUserProfile(null);
      }
    }
  }, []);

  // Push is on by default: on launch, request the OS permission (the
  // system prompt appears only if never asked) and register the Expo
  // token. Same flow as location: a soft denial re-asks the OS; only a
  // hard denial (canAskAgain === false) stays silent — the Profile →
  // Settings toggle remains the manual off/on switch.
  const autoEnablePush = async (userId, onDone) => {
    const done = () => {
      try { onDone && onDone(); } catch (_) {}
    };
    if (!userId) { done(); return; }
    try {
      const perms = await import('./utils/permissions');
      const { status, canAskAgain } = await perms.getNotificationPermissionDetailed().catch(() => ({ status: 'undetermined', canAskAgain: true }));
      if (status === 'denied' && !perms.isAskable(status, canAskAgain)) { done(); return; }
      const result = await import('./services/NotificationService');
      await result.NotificationService.registerForPushNotificationsAsync(userId);
    } catch (_) {}
    done();
  };

  // One-time location ask after login (manual opt-in, like push).
  const maybeAskLocationPermission = async (userId) => {
    if (!userId) return;
    try {
      const askedKey = `hlala_location_asked_${userId}`;
      const asked = await AsyncStorage.getItem(askedKey);
      if (asked) return;
      await AsyncStorage.setItem(askedKey, '1');
      Alert.alert(
        'Find nearby listings?',
        'Enable location services to auto-detect your city and see nearby properties and movers. You can change this anytime in Profile → Settings.',
        [
          { text: 'Not now', style: 'cancel' },
          {
            text: 'Enable',
            onPress: async () => {
              try {
                const perms = await import('./utils/permissions');
                await perms.requestLocationPermission();
              } catch (_) {}
            },
          },
        ]
      );
    } catch (_) {}
  };
  // Warm API — generous timeout: a cold cPanel backend can take 10s+ on
  // first hit. An abort here is quiet (the request still warms the server);
  // only real failures are logged.
  useEffect(() => {
    async function warmAPI() {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      try {
        const fetchUrl = `${API_BASE}/properties?limit=1`;
        const response = await fetch(fetchUrl, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (response.ok) {
          const data = await response.json();
          console.log('[App] API warm-up: OK, properties count:', data.properties?.length || 0);
        }
      } catch (e) {
        const msg = String(e?.message || e);
        if (!/abort|cancel/i.test(e?.name || '') && !/abort|cancel/i.test(msg)) {
          console.log('[App] API warm-up failed:', msg);
        }
      } finally {
        clearTimeout(timeoutId);
      }
    }
    warmAPI();
  }, []);

  // NetInfo
  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      if (state.isConnected === false) {
        console.log('[App] No internet connection');
      }
    });
    return () => unsubscribe();
  }, []);

  // Push tap-to-open wiring (cold-start + warm taps). Dynamic import keeps
  // Expo Go safe; failures are swallowed — taps just won't deep-link.
  useEffect(() => {
    let cleanup = null;
    let cancelled = false;
    import('./services/NotificationService')
      .then((result) => {
        if (cancelled) return null;
        return result.NotificationService.setupPushResponseListeners(navigationRef);
      })
      .then((fn) => { cleanup = fn || null; })
      .catch(() => {});
    return () => {
      cancelled = true;
      try { cleanup?.(); } catch (_) {}
    };
  }, []);

  // Session restore
  useEffect(() => {
    async function restoreSession() {
      try {
        const sessionFromClient = await getSessionUser();
        if (!isMountedRef.current) return;
        if (sessionFromClient && sessionFromClient.id) {
          const user = mapUser(sessionFromClient);
          console.log('[App] Restored session from cPanel MySQL API:', user.email || user.id);
          setSession(user);
          loadUserProfile(user.id);
          autoEnablePush(user.id, () => maybeAskLocationPermission(user.id));
        } else {
          setSession(null);
          setUserProfile(null);
        }
      } catch (err) {
        console.log('[App] Session restore error:', err.message);
        if (isMountedRef.current) {
          setSession(null);
          setUserProfile(null);
        }
      } finally {
        if (isMountedRef.current) {
          setAuthLoading(false);
        }
      }
    }
    restoreSession();
  }, [loadUserProfile]);

  // Auth state change listener
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      if (!isMountedRef.current) return;
      if (event === 'SIGNED_IN' && s?.user) {
        const user = mapUser(s.user);
        console.log('[App] Auth SIGNED_IN:', user.email);
        setSession(user);
        setUserProfile(user);
        loadUserProfile(user.id);
        autoEnablePush(user.id, () => maybeAskLocationPermission(user.id));
      } else if (event === 'SIGNED_OUT') {
        if (consumeExplicitSignOut()) {
          console.log('[App] explicit sign-out, ending session immediately');
          setSession(null);
          setUserProfile(null);
          emitLogout(false);
          return;
        }
        setSession(null);
        setUserProfile(null);
        console.log('[App] auth SIGNED_OUT');
        emitLogout(false);
      }
    });

    return () => {
      isMountedRef.current = false;
      data?.subscription?.unsubscribe?.();
      emitLogout(false);
    };
  }, [loadUserProfile]);

  // First launch on this device: ask for Notifications + Location once per
  // install (device-scoped flag, so it shows for any account on a fresh
  // install). The OS only ever shows its own dialog once per permission —
  // later launches and the per-feature prompts reuse the stored choice.
  const [showPerms, setShowPerms] = useState(false);
  const [permBusy, setPermBusy] = useState(null);
  const [permStatuses, setPermStatuses] = useState({ notifications: 'undetermined', location: 'undetermined' });

  useEffect(() => {
    if (isAuthLoading) return;
    (async () => {
      try {
        const done = await AsyncStorage.getItem('hlala_first_launch_permissions_done');
        if (done) return;
        const perms = await import('./utils/permissions');
        const [n, l] = await Promise.all([
          perms.getNotificationPermission().catch(() => 'undetermined'),
          perms.getLocationPermission().catch(() => 'undetermined'),
        ]);
        if (isMountedRef.current) {
          setPermStatuses({ notifications: n || 'undetermined', location: l || 'undetermined' });
          setShowPerms(true);
        }
      } catch (_) {}
    })();
  }, [isAuthLoading]);

  const refreshPermStatuses = async () => {
    try {
      const perms = await import('./utils/permissions');
      const [n, l] = await Promise.all([
        perms.getNotificationPermission().catch(() => 'undetermined'),
        perms.getLocationPermission().catch(() => 'undetermined'),
      ]);
      if (isMountedRef.current) {
        setPermStatuses({ notifications: n || 'undetermined', location: l || 'undetermined' });
      }
    } catch (_) {}
  };

  const enablePerm = async (kind) => {
    if (permBusy) return;
    setPermBusy(kind);
    try {
      const perms = await import('./utils/permissions');
      // Notifications and location are identical: ALWAYS try the OS prompt
      // first (even when currently denied). Settings is only offered after
      // the OS request still returns a denial — never before.
      const result = kind === 'notifications'
        ? await perms.requestNotificationPermissionDetailed()
        : await perms.requestLocationPermissionDetailed();
      if (result.status === 'granted') {
        if (kind === 'notifications' && session?.id) {
          autoEnablePush(session.id, () => {});
        }
      } else {
        const label = kind === 'notifications' ? 'Notifications' : 'Location';
        Alert.alert(
          label,
          `${label} permission is still off. You can turn it on in your device Settings for Hlala Link.`,
          [
            { text: 'Not Now', style: 'cancel' },
            { text: 'Open Settings', onPress: () => openPermSettings() },
          ]
        );
      }
    } catch (_) {} finally {
      if (isMountedRef.current) setPermBusy(null);
      refreshPermStatuses().catch(() => {});
    }
  };

  const openPermSettings = async () => {
    try {
      const perms = await import('./utils/permissions');
      await perms.openSystemSettings();
    } catch (_) {}
  };

  const finishPerms = async () => {
    try {
      await AsyncStorage.setItem('hlala_first_launch_permissions_done', '1');
    } catch (_) {}
    if (isMountedRef.current) setShowPerms(false);
    if (session?.id) {
      try { autoEnablePush(session.id, () => {}); } catch (_) {}
    }
  };

  const permStyles = useMemo(() => buildPermStyles(theme), [theme]);

  const permRow = (kind, icon, title, sub) => {
    const status = permStatuses[kind];
    const granted = status === 'granted';
    const busy = permBusy === kind;
    return (
      <View style={permStyles.row} key={kind}>
        <View style={permStyles.iconCircle}>
          <Ionicons name={icon} size={20} color={theme.text} />
        </View>
        <View style={permStyles.rowMain}>
          <Text style={permStyles.rowTitle}>{title}</Text>
          <Text style={permStyles.rowSub} numberOfLines={2}>{sub}</Text>
        </View>
        {granted ? (
          <View style={permStyles.onPill}>
            <Ionicons name="checkmark" size={14} color={theme.bg} />
            <Text style={permStyles.onText}>On</Text>
          </View>
        ) : (
          <TouchableOpacity
            style={permStyles.enableBtn}
            onPress={() => enablePerm(kind)}
            disabled={!!busy}
            activeOpacity={0.7}
          >
            {busy ? (
              <ActivityIndicator size="small" color={theme.bg} />
            ) : (
              <Text style={permStyles.enableText}>Enable</Text>
            )}
          </TouchableOpacity>
        )}
      </View>
    );
  };

  // AppState listener
  useEffect(() => {
    const handleAppState = (nextState) => {
      if (nextState === 'active' && session?.id && !isAuthLoading) {
        loadUserProfile(session.id);
        try {
          const p = supabase.rpc('heartbeat');
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {}
      }
    };
    const subscription = AppState.addEventListener('change', handleAppState);
    return () => subscription.remove();
  }, [session, isAuthLoading, loadUserProfile]);

  // Presence heartbeat: marks me online while signed in (the server
  // throttles writes to one per 2 minutes, so this is cheap).
  // Best-effort — failures never surface.
  useEffect(() => {
    if (!session?.id || isAuthLoading) return undefined;
    let cancelled = false;
    const beat = () => {
      if (cancelled) return;
      try {
        const p = supabase.rpc('heartbeat');
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (_) {}
    };
    beat();
    const timer = setInterval(beat, 60000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [session?.id, isAuthLoading]);

  // Ensure profile loaded when session is present
  useEffect(() => {
    if (session?.id && !userProfile) {
      loadUserProfile(session.id);
    }
  }, [session, userProfile, loadUserProfile]);

  // While the session restores (a fast local read), render nothing instead
  // of a branded loader — the navigator mounts the moment auth resolves.
  if (isAuthLoading) {
    return null;
  }

  // Agents & movers need admin approval: pending (or rejected) accounts
  // never enter the app — they wait on the Approval screen instead.
  // Role + approval_status both come from /profiles/me.
  const profileRole = userProfile?.role || session?.user_metadata?.role || null;
  const isListingRole = profileRole === 'agent' || profileRole === 'mover';
  const needsApproval = !!session && !!userProfile && isListingRole
    && userProfile.approval_status !== 'approved';
  // Cold start: an agent/mover session must not flash Main before the
  // approval status resolves.
  if (session && isListingRole && !userProfile) {
    return null;
  }

  // Stubborn avatar gate: any signed-in user whose profile has no photo gets
  // the upload modal over everything — login, foreground, role switch —
  // until a photo is saved. Sign-out is the only way out, and the gate
  // re-pops on next login. Pending agents/movers are exempt: until admin
  // approval they see only "Verification in progress".
  const needsAvatar = !!session && !!userProfile && !userProfile.avatar_url && !needsApproval;
  const handleAvatarSaved = (url) => {
    if (isMountedRef.current) {
      setUserProfile((prev) => (prev ? { ...prev, avatar_url: url } : prev));
    }
    loadUserProfile(session.id);
  };
  const handleAvatarSignOut = () => {
    Promise.resolve(signOutAndClear()).catch(() => {});
  };

  const baseTheme = isDark ? DarkTheme : DefaultTheme;
  const navTheme = {
    ...baseTheme,
    dark: isDark,
    colors: {
      ...baseTheme.colors,
      primary: '#111111',
      background: theme.bg,
      card: theme.card,
      text: theme.text,
      border: theme.hairline,
      notification: '#FF3B30',
    },
    fonts: {
      ...baseTheme.fonts,
      regular: { fontFamily: 'Poppins_400Regular', fontWeight: '400' },
      medium: { fontFamily: 'Poppins_500Medium', fontWeight: '500' },
      bold: { fontFamily: 'Poppins_700Bold', fontWeight: '700' },
      heavy: { fontFamily: 'Poppins_900Black', fontWeight: '900' },
    },
  };

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={navTheme}
      onStateChange={() => {
        // Role switches (Profile → account type) land here via a navigator
        // reset: re-resolve the profile so a fresh agent/mover pending
        // review is gated immediately instead of on next foregrounding.
        try {
          AsyncStorage.getItem('hlala_profile_stale').then((v) => {
            if (v === '1' && session?.id) {
              AsyncStorage.removeItem('hlala_profile_stale').catch(() => {});
              loadUserProfile(session.id);
            }
          }).catch(() => {});
        } catch (_) {}
      }}
    >
      <View style={[styles.container, { backgroundColor: theme.bg }]}>
        <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
        <Stack.Navigator
          screenOptions={{
            headerShown: false,
            animation: 'fade',
            contentStyle: { backgroundColor: theme.bg },
          }}
        >
          {session ? (
            needsApproval ? (
              <Stack.Screen name="ApprovalPending">
                {() => (
                  <ApprovalPendingScreen
                    user={session}
                    profile={{ ...(userProfile || {}), id: session.id, email: session.email }}
                    onApproved={(fresh) => {
                      if (fresh) setUserProfile(fresh);
                      loadUserProfile(session.id);
                    }}
                    onSignOut={() => {
                      Promise.resolve(signOutAndClear()).catch(() => {});
                    }}
                  />
                )}
              </Stack.Screen>
            ) : (
            <>
              <Stack.Screen name="Main" component={MainTabs} />
              <Stack.Screen name="BrowseListings" component={HomeScreen} />
              <Stack.Screen
                name="Detail"
                component={DetailScreen}
                options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
              />
              <Stack.Screen name="Notifications" component={NotificationsScreen} />
              <Stack.Screen name="NotificationDetail" component={NotificationDetailScreen} />
              <Stack.Screen name="Saved" component={SavedScreen} />
              <Stack.Screen name="Profile" component={ProfileScreen} />
              <Stack.Screen name="PublicProfile" component={PublicProfileScreen} />
              <Stack.Screen name="EditProfile" component={EditProfileScreen} />
              <Stack.Screen name="Generic" component={GenericScreen} />
              <Stack.Screen name="ChatRoom" component={ChatRoomScreen} />
              <Stack.Screen name="AddListing" component={AddListingScreen} />
              <Stack.Screen
                name="MyDrafts"
                component={MyDraftsScreen}
                options={{ animation: 'slide_from_right' }}
              />
              <Stack.Screen name="AgentHome" component={AgentHomeScreen} />
              <Stack.Screen name="Settings" component={SettingsScreen} />
              <Stack.Screen name="Support" component={SupportScreen} />
              <Stack.Screen
                name="Payment"
                component={PaymentScreen}
                options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
              />
              <Stack.Screen name="UserList" component={UserListScreen} />
              <Stack.Screen name="PaynowWebView" component={PaynowWebViewScreen} />
              {/* Movers */}
              <Stack.Screen name="MoversList" component={MoversListScreen} />
              <Stack.Screen
                name="MoverDetail"
                component={MoverDetailScreen}
                options={{ animation: 'slide_from_right' }}
              />
              <Stack.Screen
                name="BookMover"
                component={BookMoverScreen}
                options={{ animation: 'slide_from_right' }}
              />
              <Stack.Screen
                name="MyMoverBookings"
                component={MyMoverBookingsScreen}
                options={{ animation: 'slide_from_right' }}
              />
              <Stack.Screen
                name="MoverReview"
                component={MoverReviewScreen}
                options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
              />
            </>
            )
          ) : (
            <>
              <Stack.Screen name="Auth" component={AuthScreen} />
              <Stack.Screen name="PublicProfile" component={PublicProfileScreen} />
            </>
          )}
        </Stack.Navigator>
        <AvatarUploadModal
          visible={needsAvatar}
          required
          user={session}
          profile={userProfile || {}}
          onAvatarSaved={handleAvatarSaved}
          onDismiss={() => {}}
          onSignOut={handleAvatarSignOut}
        />

        {/* First-launch permissions prompt (once per device) */}
        <Modal visible={showPerms} transparent animationType="slide" onRequestClose={finishPerms}>
          <View style={permStyles.overlay}>
            <View style={permStyles.card}>
              <View style={permStyles.handle} />
              <Text style={permStyles.title}>Enable permissions</Text>
              <Text style={permStyles.sub}>
                Get alerts for messages, reserves and new listings — and let Hlala Link detect your city.
              </Text>
              {Platform.OS !== 'web' && permRow('notifications', 'notifications', 'Notifications', 'Messages, reserves & new listings.')}
              {permRow('location', 'location', 'Location', 'Auto-detect your city for nearby homes & movers.')}
              <TouchableOpacity style={permStyles.primary} onPress={finishPerms} activeOpacity={0.85}>
                <Text style={permStyles.primaryText}>Continue</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>
      </View>
    </NavigationContainer>
  );
}

export default function App() {
  const [fontsLoaded, fontError] = useFonts({
    Poppins_400Regular,
    Poppins_500Medium,
    Poppins_600SemiBold,
    Poppins_700Bold,
    Poppins_900Black,
  });

  // No screenshots or screen recordings anywhere in the app (native only;
  // skipped on web where the module doesn't exist).
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let active = true;
    import('expo-screen-capture')
      .then(({ preventScreenCaptureAsync }) => {
        if (active) preventScreenCaptureAsync().catch(() => {});
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    <ErrorBoundary>
      <ThemeProvider>
        <ThemedRootView>
          <SafeAreaProvider initialMetrics={initialWindowMetrics}>
            <AppContent />
          </SafeAreaProvider>
        </ThemedRootView>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

// Root surface follows the theme: dark is the default, so launch must not
// flash white before the navigator paints.
function ThemedRootView({ children }) {
  const { t } = useTheme();
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: t.bg }}>
      {children}
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});

// First-launch permissions prompt (Threads-style bottom sheet).
const buildPermStyles = (t) => StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'flex-end',
  },
  card: {
    backgroundColor: t.card,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderColor: t.hairline,
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: Platform.OS === 'ios' ? 34 : 24,
  },
  handle: {
    width: 40,
    height: 5,
    borderRadius: 3,
    backgroundColor: t.hairline,
    alignSelf: 'center',
    marginBottom: 14,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    color: t.text,
    letterSpacing: -0.3,
  },
  sub: {
    fontSize: 14,
    color: t.sub,
    lineHeight: 20,
    marginTop: 6,
    marginBottom: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: t.input,
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
    gap: 12,
  },
  iconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: t.tile,
    justifyContent: 'center',
    alignItems: 'center',
  },
  rowMain: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 16, fontWeight: '600', color: t.text },
  rowSub: { fontSize: 13, color: t.sub, marginTop: 2, lineHeight: 18 },
  enableBtn: {
    backgroundColor: t.text,
    borderRadius: 999,
    paddingHorizontal: 18,
    paddingVertical: 10,
    minWidth: 92,
    alignItems: 'center',
  },
  enableText: { fontSize: 14, fontWeight: '700', color: t.bg },
  onPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: t.text,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
    gap: 4,
    opacity: 0.85,
  },
  onText: { fontSize: 14, fontWeight: '700', color: t.bg },
  primary: {
    backgroundColor: t.text,
    borderRadius: 999,
    minHeight: 56,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 8,
  },
  primaryText: { fontSize: 17, fontWeight: '700', color: t.bg },
});