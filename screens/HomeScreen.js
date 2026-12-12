import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { View, ScrollView, Text, StyleSheet, Platform, TextInput, TouchableOpacity, StatusBar, ActivityIndicator, Modal, FlatList, Image, RefreshControl, Alert, Keyboard, DeviceEventEmitter, Dimensions } from 'react-native';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import { supabase, getSessionUser, getCachedUser } from '../supabase';
import { NotificationService } from '../services/NotificationService';
import ListingCard, { CardVideo } from '../components/ListingCard';
import { ListingCardSkeleton } from '../components/Skeleton';
import BlurFadeCardImage from '../components/BlurFadeCardImage';
import RequestViewModal from '../components/RequestViewModal';
import { emitConnection, CONNECTION_RETRY_EVENT, isOfflineNow } from '../utils/connection';
import { listingDescription } from '../utils/listingText';
import { listingPricePrimary } from '../utils/formatPrice';
import { prefetchFeedCovers } from '../utils/imageUrl';
import { useTheme } from '../utils/theme';
import { emitFeedScroll } from '../utils/feedScroll';
import { openSystemSettings } from '../utils/permissions';
import { withTimeout, withRetry, isTransientError } from '../utils/network';
import { enqueueOutbox } from '../utils/outbox';
import { attachRatings } from '../utils/ratings';
import { useResponsiveWidth } from '../utils/useResponsiveWidth';
import {
  detectUserCityFromDevice,
  getSavedUserCity,
  saveUserCity,
  resolveUserCity,
  isLocalToUser,
  arrangeLocalFirst,
} from '../utils/autoLocation';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import * as Location from 'expo-location';

const VIDEO_URL_REGEX = /\.(mp4|mov|m4v|webm)(\?|$)/i;
const RECENT_SEARCHES_KEY = 'recent_searches';
const MAX_RECENT_SEARCHES = 4;
// Old placeholder recents — purged so only real searches are kept
const FAKE_RECENTS = new Set(['harare apartments', 'borrowdale houses', 'bulawayo cottages']);
const isVideoImg = (img) => img && img.url && (img.alt_text === 'video' || img.alt_text === 'advert' || img.url.startsWith('data:video') || VIDEO_URL_REGEX.test(img.url));
// Video listings hide from the feed — they live in Community only.
const hasVideoMedia = (item) => {
  const imgs = Array.isArray(item?.property_images) ? item.property_images : [];
  return imgs.some(isVideoImg);
};

// Smart location formatter — suburb+city takes priority to show e.g. "Borrowdale, Harare"
function formatLocation(item) {
  const address = (item.address || '').trim();
  const suburb = (item.suburb || '').trim();
  const city = (item.city || '').trim();

  if (suburb && city) {
    if (suburb.toLowerCase() !== city.toLowerCase()) return `${suburb}, ${city}`;
    const neighborhood = address && address.toLowerCase() !== city.toLowerCase() ? address : '';
    return neighborhood ? `${neighborhood}, ${city}` : city;
  }
  return suburb || city || address || 'Zimbabwe';
}

// Purpose classification helpers (all rentals under Rent, all for-sale under Buy)
export const isRentalListing = (p) => {
  if (!p) return false;
  const purpose = (p.listing_purpose || '').toLowerCase();
  if (purpose === 'advert') return true;
  if (purpose === 'rent' || purpose === 'both' || !purpose) return true;
  if (p.rent_usd && Number(p.rent_usd) > 0) return true;
  return false;
};

export const isSaleListing = (p) => {
  if (!p) return false;
  const purpose = (p.listing_purpose || '').toLowerCase();
  if (purpose === 'advert') return true;
  if (purpose === 'sale' || purpose === 'both') return true;
  if (p.sale_price_usd && Number(p.sale_price_usd) > 0) return true;
  return false;
};

const isAdvertRow = (p) => (p?.listing_purpose || '').toLowerCase() === 'advert';

// Seeded RNG (mulberry32): user-initiated loads reseed (= reshuffle),
// silent background reloads reuse the seed so the order stays stable and
// the list never jumps under the user's thumb.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Shuffle + mingle + rank: listings, adverts, and the most-viewed (which
// ride in the same feed) are ordered per user in any card format. Unseen
// listings always sort above seen ones; within each band every card is
// scored on recency, popularity, ratings, and the viewer's own taste
// (saved types + recent searches), with a seeded jitter for exploration.
// Same seed = same order, so silent reloads never jump the list.
function scoreListing(p, ctx, rand) {
  let s = 0;
  const now = Date.now();
  const created = p?.created_at ? new Date(p.created_at).getTime() : 0;
  const ageDays = created > 0 ? Math.max(0, (now - created) / 86400000) : 30;
  s += Math.max(0, 40 - ageDays * 2); // recency: 40 fresh → 0 after ~20d
  if (ctx.maxViews > 0 && Number(p?.views) > 0) {
    s += 25 * Math.min(1, Number(p.views) / ctx.maxViews); // relative buzz
  }
  const rating = Number(p?.average_rating) || 0;
  if (rating > 0) s += Math.min(20, rating * 4); // 0–20 quality signal
  s += Math.min(5, Number(p?.review_count) || 0); // social proof
  if (ctx.savedTypes.has(String(p?.property_type || '').toLowerCase())) s += 10; // taste
  if (ctx.searchHit(p)) s += 15; // matches what they look for
  const taste = ctx.taste || {};
  const tType = String(p?.property_type || '').toLowerCase();
  const tCity = String(p?.city || p?.suburb || '').toLowerCase();
  s -= Math.min(30, (Number(taste.impress?.[String(p?.id)]) || 0) * 6); // fatigue
  if (created > 0 && now - created < 14 * 3600 * 1000) s += 12; // NEW launch boost
  s += Math.min(12, (Number(taste.typeTap?.[tType]) || 0) * 2); // tapped taste
  s += Math.min(15, (Number(taste.typeSave?.[tType]) || 0) * 3); // saved taste
  if (p?.owner_id) s += Math.min(10, (Number(taste.agentTap?.[String(p.owner_id).toLowerCase()]) || 0) * 2);
  if (tCity) s += Math.min(8, (Number(taste.cityTap?.[tCity]) || 0) * 2);
  // User's own location first: a local place outranks everything else
  // inside its band (mingleFeed also partitions local before non-local).
  if (ctx.userCity && isLocalToUser(p, ctx.userCity)) s += 50;
  s += rand() * 8; // exploration: new winners can surface
  return s;
}

function mingleFeed(list, seed, seenSet, ctx) {
  const rows = Array.isArray(list) ? [...list] : [];
  if (rows.length < 2) return rows;
  const rand = mulberry32(seed);
  const seen = (p) => seenSet && seenSet.has(String(p?.id));
  const ads = rows.filter(isAdvertRow);
  const rest = rows.filter((p) => !isAdvertRow(p));
  const unseen = rest.filter((p) => !seen(p));
  const seenRows = rest.filter((p) => seen(p));
  // Rank each band by score (seeded jitter keeps it stable per seed).
  const rank = (group) => group
    .map((p) => ({ p, s: scoreListing(p, ctx || {}, rand) }))
    .sort((a, b) => b.s - a.s)
    .map((r) => r.p);
  // First-appearing places are the user's location: within each seen
  // band, local rows sort ahead of non-local rows automatically.
  const userCity = (ctx && ctx.userCity) || '';
  const isLocal = (p) => !!userCity && isLocalToUser(p, userCity);
  const rankedUnseen = [
    ...rank(unseen.filter(isLocal)),
    ...rank(unseen.filter((p) => !isLocal(p))),
  ];
  const rankedSeen = [
    ...rank(seenRows.filter(isLocal)),
    ...rank(seenRows.filter((p) => !isLocal(p))),
  ];
  for (let i = ads.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [ads[i], ads[j]] = [ads[j], ads[i]];
  }
  const out = [...rankedUnseen, ...rankedSeen];
  if (ads.length > 0) {
    const gap = 5;
    let pos = 2 + Math.floor(rand() * 3);
    ads.forEach((ad) => {
      if (pos > out.length) pos = out.length;
      out.splice(pos, 0, ad);
      pos += gap + Math.floor(rand() * 3);
    });
  }
  // De-clump: never let 3+ cards of the same property type — or 2+ from
  // the same lister back-to-back — sit together, so no single kind of
  // listing or agent can dominate a stretch of the feed.
  const typeOf = (p) => String(p?.property_type || '').toLowerCase();
  const ownerOf = (p) => String(p?.owner_id || '').toLowerCase();
  for (let i = 1; i < out.length; i++) {
    const typeTrip = i >= 2 && typeOf(out[i]) && typeOf(out[i]) === typeOf(out[i - 1]) && typeOf(out[i]) === typeOf(out[i - 2]);
    const ownerPair = ownerOf(out[i]) && ownerOf(out[i]) === ownerOf(out[i - 1]);
    if (typeTrip || ownerPair) {
      let swap = -1;
      for (let k = i + 1; k < out.length; k++) {
        if (typeOf(out[k]) !== typeOf(out[i]) && ownerOf(out[k]) !== ownerOf(out[i])) { swap = k; break; }
      }
      if (swap < 0) {
        for (let k = i + 1; k < out.length; k++) {
          if (typeOf(out[k]) !== typeOf(out[i])) { swap = k; break; }
        }
      }
      if (swap > 0) { const tmp = out[i]; out[i] = out[swap]; out[swap] = tmp; }
    }
  }
  return out;
}

function TrendingMedia({ images, style, active = true }) {
  // Videos live in Community only — listings show photos.
  const list = images || [];
  const cover = list.find(img => !isVideoImg(img));
  const url = cover ? cover.url : 'https://images.unsplash.com/photo-1568605114967-8130f3a36994';
  return <BlurFadeCardImage uri={url} style={style} />;
}

// Highlights the matched part of a suggestion/recent label
function HighlightText({ text, q, style, highlightStyle }) {
  if (!q) return <Text style={style}>{text}</Text>;
  const i = String(text || '').toLowerCase().indexOf(String(q || '').toLowerCase());
  if (i < 0) return <Text style={style}>{text}</Text>;
  return (
    <Text style={style}>
      {text.slice(0, i)}
      <Text style={highlightStyle}>{text.slice(i, i + q.length)}</Text>
      {text.slice(i + q.length)}
    </Text>
  );
}

const CATEGORIES = [
  { id: 'all', name: 'Real Estate', icon: 'business' },
  { id: 'house', name: 'House', icon: 'home' },
  { id: 'apartment', name: 'Apartment', icon: 'business' },
  { id: 'townhouse', name: 'Townhouse', icon: 'business' },
  { id: 'flat', name: 'Flat', icon: 'business' },
  { id: 'hotel', name: 'Hotel', icon: 'bed' },
  { id: 'villa', name: 'Villa', icon: 'home' },
  { id: 'cottage', name: 'Cottages', icon: 'leaf' },
  { id: 'studio', name: 'Studios', icon: 'bed' },
  { id: 'room', name: 'Rooms', icon: 'grid' },
  { id: 'shops', name: 'Shops', icon: 'cart' },
  { id: 'offices', name: 'Offices', icon: 'briefcase' },
  { id: 'stands', name: 'Stands', icon: 'map' },
];

const CITIES = [
  'All Locations',
  'Harare',
  'Bulawayo',
  'Mutare',
  'Gweru',
  'Masvingo',
  'Kwekwe',
  'Chinhoyi',
  'Victoria Falls',
];

export default function HomeScreen({ navigation }) {
  const { t } = useTheme();
  const styles = useMemo(() => buildStyles(t), [t]);
  const screenWidth = useResponsiveWidth();
  const [listings, setListings] = useState([]);
  const [featuredListings, setFeaturedListings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedPurpose, setSelectedPurpose] = useState('rent'); // 'rent' | 'sale' | 'all'
  const [purposeOpen, setPurposeOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState('all');
  // Search filter pops on its own — once per device on first visit,
  // so new users pick Rent / Buy / All without hunting for the icon.
  const FILTER_AUTO_KEY = 'hlala_search_filter_autoshown';
  const [currentLocation, setCurrentLocation] = useState('All Locations');
  // The user's own city (auto-detected) — first-appearing places are
  // arranged from here. Kept in a ref too so background loads always
  // rank against the latest value without re-creating closures.
  const [userCity, setUserCity] = useState('');
  const userCityRef = useRef('');
  const userPickedLocationRef = useRef(false);
  const autoLocatedRef = useRef(false);
  const autoDetectingRef = useRef(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [unreadNotifs, setUnreadNotifs] = useState(0);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [savedProperties, setSavedProperties] = useState([]);
  const [locationModalVisible, setLocationModalVisible] = useState(false);
  const [locating, setLocating] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const listingsLoadedOnce = useRef(false);
  const [recentSearches, setRecentSearches] = useState([]);
  const [searchFocused, setSearchFocused] = useState(false);
  const lastLoadedQuery = useRef(null);
  const didMountSearch = useRef(false);
  const flatListRef = useRef(null);
  const isFocused = useIsFocused();

  // View-aware video: only the most-visible video card plays (and only while
  // this screen is focused) — everything else stays paused and muted.
  const [activeVideoId, setActiveVideoId] = useState(null);
  const activeVideoIdRef = useRef(null);
  const scrollYRef = useRef(0);
  const cardLayoutsRef = useRef(new Map());
  const listBaseYRef = useRef(0);
  const viewportHRef = useRef(Dimensions.get('window').height);
  const visibleIdsRef = useRef(new Set());

  const updateActiveVideo = useCallback(() => {
    const H = viewportHRef.current || Dimensions.get('window').height;
    const top = scrollYRef.current;
    let best = null;
    let bestVis = 120;
    cardLayoutsRef.current.forEach((r, id) => {
      if (!visibleIdsRef.current.has(String(id))) {
        cardLayoutsRef.current.delete(id);
        return;
      }
      const y = listBaseYRef.current + r.y;
      const vis = Math.min(y + r.h, top + H) - Math.max(y, top);
      if (vis > bestVis) {
        bestVis = vis;
        best = id;
      }
    });
    if (best !== activeVideoIdRef.current) {
      activeVideoIdRef.current = best;
      setActiveVideoId(best);
    }
  }, []);

  // Tapping the Home tab while already on Home smoothly scrolls the feed
  // back to the top — filters, search, and loaded rows are left untouched
  // (no reset, no reload), so the trip up is a single smooth glide.
  useEffect(() => {
    const unsub = navigation.addListener('tabPress', () => {
      if (!navigation.isFocused()) return;
      try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
      setSearchFocused(false);
      Keyboard.dismiss();
      flatListRef.current?.scrollToOffset?.({ offset: 0, animated: true });
    });
    return unsub;
  }, [navigation]);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(RECENT_SEARCHES_KEY)
      .then(raw => {
        if (cancelled) return;
        let parsed = (raw ? JSON.parse(raw) : []).filter(r => !FAKE_RECENTS.has(String(r).toLowerCase()));
        if (!Array.isArray(parsed)) parsed = [];
        setRecentSearches(parsed);
        AsyncStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(parsed)).catch(() => {});
      })
      .catch(() => { if (!cancelled) setRecentSearches([]); });
    return () => { cancelled = true; };
  }, []);

  const saveRecentSearch = async (query) => {
    const q = (query || '').trim();
    if (!q) return;
    let updated = [];
    setRecentSearches(prev => {
      updated = [q, ...prev.filter(r => r.toLowerCase() !== q.toLowerCase())].slice(0, MAX_RECENT_SEARCHES);
      return updated;
    });
    try { await AsyncStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(updated)); } catch {}
  };

  const removeRecentSearch = async (query) => {
    const updated = recentSearches.filter(r => r !== query);
    setRecentSearches(updated);
    try { await AsyncStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(updated)); } catch {}
  };

  const commitSearch = (rawQuery) => {
    const query = (rawQuery !== undefined && rawQuery !== null ? rawQuery : searchQuery).trim();
    setSearchQuery(query);
    lastLoadedQuery.current = query;
    saveRecentSearch(query);
    setShowSuggestions(false);
    setSuggestions([]);
    setSearchFocused(false);
    Keyboard.dismiss();
  };

  const handleSelectSuggestion = (s) => {
    setSearchQuery(s);
    commitSearch(s);
  };

  // Instant local pool: recents first, then rich property details
  // (cities, suburbs like "Msasa Park", "3 rooms", "Full House",
  //  and feature phrases pulled from descriptions e.g. "tiles", "borehole")
  const buildSearchPool = useCallback(() => {
    const TYPE_LABELS = {
      house: 'Full House', villa: 'Villa', apartment: 'Apartment', flat: 'Flat',
      townhouse: 'Townhouse', hotel: 'Hotel',
      cottage: 'Cottage', studio: 'Studio', room: 'Single Room',
      shops: 'Shop', offices: 'Office', stands: 'Stand',
    };
    const pool = [];
    const push = (v) => {
      const t = (v || '').trim();
      if (t.length >= 3 && !pool.some(x => x.toLowerCase() === t.toLowerCase())) pool.push(t);
    };

    recentSearches.forEach(push);
    CITIES.forEach(c => { if (c !== 'All Locations') push(c); });

    [...listings, ...featuredListings].forEach(p => {
      push(p.title);
      push(p.suburb);
      push(p.city);
      if (p.suburb && p.city && p.suburb.toLowerCase() !== p.city.toLowerCase()) {
        push(`${p.suburb}, ${p.city}`);
      }
      const typeLabel = TYPE_LABELS[(p.property_type || '').toLowerCase()];
      if (typeLabel) push(typeLabel);
      if (p.bedrooms) {
        push(`${p.bedrooms} rooms`);
        push(`${p.bedrooms} bedroom${p.bedrooms > 1 ? 's' : ''}`);
        if (typeLabel) push(`${p.bedrooms} bedroom ${typeLabel}`);
      }
      // Feature/detail fragments from the description ("Tiles", "Solar backup", ...)
      (p.description || '')
        .split(/[,;.()]|\bwith\b|\band\b|\bof\b/i)
        .map(s => s.trim())
        .filter(s => s.length >= 4 && s.split(/\s+/).length <= 4 && /[a-z]/i.test(s))
        .slice(0, 6)
        .forEach(push);
    });
    return pool;
  }, [recentSearches, listings, featuredListings]);

  // Recent searches filter themselves as you type (Facebook-style)
  const matchingRecents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return recentSearches.slice(0, 3);
    return recentSearches.filter(r => r.toLowerCase().includes(q)).slice(0, 3);
  }, [recentSearches, searchQuery]);

  // Suggestions: instant local matches, merged with remote Supabase hints
  const finalSuggestions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || /\s$/.test(searchQuery)) return [];
    const out = [];
    const seen = new Set();
    for (const s of buildSearchPool()) {
      const l = s.toLowerCase();
      if (l.includes(q) && !seen.has(l)) { seen.add(l); out.push(s); }
      if (out.length >= 6) break;
    }
    for (const s of suggestions) {
      const key = (s || '').toLowerCase();
      if (key && !seen.has(key)) { seen.add(key); out.push(s); }
    }
    return out.slice(0, 7);
  }, [searchQuery, buildSearchPool, suggestions]);

  // Remote title/city/suburb hints merged into the local matches above
  useEffect(() => {
    const fetchSuggestions = async () => {
      const q = searchQuery.trim();
      if (q.length >= 2) {
        const mySeq = ++suggestSeq.current;
        try {
          const { data, error } = await supabase
            .from('properties')
            .select('title, city, suburb')
            .eq('status', 'available')
            .or(`title.ilike.%${q}%,city.ilike.%${q}%,suburb.ilike.%${q}%`)
            .limit(6);

          if (error) throw error;
          // A slower earlier keystroke must never overwrite results for the
          // newer query the user has already typed.
          if (mySeq !== suggestSeq.current) return;

          const combined = new Set();
          (data || []).forEach(item => {
            if ((item.city || '').toLowerCase().includes(q.toLowerCase())) combined.add(item.city);
            if ((item.suburb || '').toLowerCase().includes(q.toLowerCase())) combined.add(item.suburb);
            if ((item.title || '').toLowerCase().includes(q.toLowerCase())) combined.add(item.title);
          });
          setSuggestions(Array.from(combined).filter(Boolean).slice(0, 5));
          setShowSuggestions(true);
        } catch (e) {
          setSuggestions([]);
        }
      } else {
        setSuggestions([]);
        setShowSuggestions(false);
      }
    };

    const timer = setTimeout(fetchSuggestions, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Live search-as-you-type — client-side filtering handles this, no DB call needed
  useEffect(() => {
    // Close suggestions when typing stops and there's a valid query
    const q = searchQuery.trim();
    if (!q) {
      setShowSuggestions(false);
      setSuggestions([]);
    }
  }, [searchQuery]);
  const [userData, setUserData] = useState(null);
  
  const featuredRef = useRef(null);
  const lastFeedY = useRef(0);
  const loadingRef = useRef(false);
  // Generation counter: a background ratings wave must never overwrite rows
  // from a newer load that started after it.
  const loadSeq = useRef(0);
  const suggestSeq = useRef(0);
  // Shuffle seed: refreshed on every user-initiated load (mount,
  // pull-to-refresh, filter/location change) so the feed mingles anew;
  // silent background reloads keep the seed so order never jumps.
  const feedSeed = useRef((Math.random() * 2 ** 31) | 0);
  // Seen listings per user: presented ids sink below unseen ones so fresh
  // stock always surfaces first. Phone-local, capped at 500 ids.
  const seenIdsRef = useRef(new Set());
  const seenKeyFor = useRef(null);
  const ensureSeenLoaded = async () => {
    const key = `seen_listings_${getCachedUser()?.id || 'anon'}`;
    if (seenKeyFor.current === key) return seenIdsRef.current;
    seenKeyFor.current = key;
    try {
      const raw = await AsyncStorage.getItem(key);
      const arr = raw ? JSON.parse(raw) : [];
      seenIdsRef.current = new Set((Array.isArray(arr) ? arr : []).map(String));
    } catch (_) {}
    return seenIdsRef.current;
  };
  const markSeen = (rows) => {
    try {
      const key = `seen_listings_${getCachedUser()?.id || 'anon'}`;
      (rows || []).forEach((p) => { if (p?.id != null) seenIdsRef.current.add(String(p.id)); });
      const arr = [...seenIdsRef.current].slice(-500);
      seenIdsRef.current = new Set(arr);
      AsyncStorage.setItem(key, JSON.stringify(arr)).catch(() => {});
    } catch (_) {}
    // Impression fatigue: every presentation counts against the card.
    try {
      const t = tasteRef.current;
      (rows || []).forEach((p) => {
        if (p?.id == null) return;
        const id = String(p.id);
        t.impress[id] = (t.impress[id] || 0) + 1;
      });
      const keys = Object.keys(t.impress);
      if (keys.length > 400) {
        keys.sort((a, b) => t.impress[a] - t.impress[b]);
        for (let i = 0; i < keys.length - 400; i++) delete t.impress[keys[i]];
      }
      saveTaste();
    } catch (_) {}
  };
  // Learned taste per user: taps/saves by type, agent, and city, plus
  // impression counts. Phone-local; drives the ranker below.
  const tasteRef = useRef({ typeTap: {}, typeSave: {}, agentTap: {}, cityTap: {}, impress: {} });
  const tasteKeyFor = useRef(null);
  const ensureTasteLoaded = async () => {
    const key = `taste_${getCachedUser()?.id || 'anon'}`;
    if (tasteKeyFor.current === key) return tasteRef.current;
    tasteKeyFor.current = key;
    try {
      const raw = await AsyncStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') {
        tasteRef.current = { typeTap: {}, typeSave: {}, agentTap: {}, cityTap: {}, impress: {}, ...parsed };
      }
    } catch (_) {}
    return tasteRef.current;
  };
  const saveTaste = () => {
    try {
      AsyncStorage.setItem(`taste_${getCachedUser()?.id || 'anon'}`, JSON.stringify(tasteRef.current)).catch(() => {});
    } catch (_) {}
  };
  const bumpCount = (obj, key, maxKeys = 60) => {
    const k = String(key || '').toLowerCase();
    if (!k) return;
    obj[k] = (obj[k] || 0) + 1;
    const keys = Object.keys(obj);
    if (keys.length > maxKeys) {
      keys.sort((a, b) => obj[a] - obj[b]);
      for (let i = 0; i < keys.length - maxKeys; i++) delete obj[keys[i]];
    }
  };
  const recordTap = async (item) => {
    if (!item) return;
    await ensureTasteLoaded();
    const t = tasteRef.current;
    if (item.property_type) bumpCount(t.typeTap, item.property_type);
    if (item.owner_id) bumpCount(t.agentTap, item.owner_id);
    const city = (item.city || '').trim() || (item.suburb || '').trim();
    if (city) bumpCount(t.cityTap, city);
    saveTaste();
  };
  const recordSave = async (item) => {
    if (!item?.property_type) return;
    await ensureTasteLoaded();
    bumpCount(tasteRef.current.typeSave, item.property_type);
    saveTaste();
  };
  // Taste + buzz context for the ranker, rebuilt per load from live state.
  const buildRankCtx = (rows) => {
    const maxViews = (rows || []).reduce((m, p) => Math.max(m, Number(p?.views) || 0), 0);
    const byId = new Map((rows || []).map((r) => [String(r.id), r]));
    const savedTypes = new Set();
    try {
      (savedProperties || []).forEach((id) => {
        const t = byId.get(String(id))?.property_type;
        if (t) savedTypes.add(String(t).toLowerCase());
      });
    } catch (_) {}
    const tokens = [...new Set(
      (recentSearches || []).join(' ').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3)
    )];
    return {
      maxViews,
      savedTypes,
      taste: tasteRef.current,
      userCity: userCityRef.current || userCity,
      searchHit: (p) => {
        if (tokens.length === 0) return false;
        const hay = [p?.title, p?.suburb, p?.city, p?.property_type].filter(Boolean).join(' ').toLowerCase();
        return tokens.some((t) => hay.includes(t));
      },
    };
  };
  // Live snapshots so the background refresher always compares/queries
  // with current values instead of a stale closure.
  const listingsSnap = useRef([]);
  const featuredSnap = useRef([]);
  const feedParamsSnap = useRef({ category: 'all', city: 'All Locations' });
  const onFeedScroll = (e) => {
    const y = e.nativeEvent.contentOffset.y;
    const dy = y - lastFeedY.current;
    lastFeedY.current = y;
    scrollYRef.current = y;
    updateActiveVideo();
    if (Math.abs(dy) > 2) emitFeedScroll(dy);
  };
  const [activeIndex, setActiveIndex] = useState(0);
  const [requestItem, setRequestItem] = useState(null);
  // Progressive window: only the first N cards mount at once. Mounting 50
  // video-capable cards in one commit is the slowest part of feed render —
  // this keeps time-to-interactive fast and streams the rest in below the fold.
  const [visibleCount, setVisibleCount] = useState(12);
  // Media phase: false from beat-0 paint until the enrich wave merges —
  // cards render shimmer tiles instead of the image icon meanwhile.
  const [mediaReady, setMediaReady] = useState(false);

  // Fill missing owner joins in one batched query so every card can show
  // its listing agent (fallback rows and deleted-profile joins arrive
  // without the embedded owner object).
  // Owner cache: known agents persist across launches so bylines paint on
  // beat 0 instead of waiting for the background enrich wave.
  const ownerCacheRef = useRef(new Map());
  const applyCachedOwners = (list) => {
    try {
      const map = ownerCacheRef.current;
      if (!map || map.size === 0) return list;
      (list || []).forEach((p) => {
        if (!p.owner && p.owner_id && map.has(String(p.owner_id))) {
          p.owner = map.get(String(p.owner_id));
        }
      });
    } catch (_) {}
    return list;
  };
  const persistOwners = async (list) => {
    try {
      const map = ownerCacheRef.current;
      (list || []).forEach((p) => {
        const o = p.owner;
        const oid = o?.id || p.owner_id;
        if (o && oid) {
          map.set(String(oid), {
            id: String(oid),
            first_name: o.first_name || '',
            last_name: o.last_name || '',
            business_name: o.business_name || '',
            avatar_url: o.avatar_url || null,
            role: o.role || '',
          });
        }
      });
      const obj = {};
      map.forEach((v, k) => { obj[k] = v; });
      await AsyncStorage.setItem('cached_owners', JSON.stringify(obj));
    } catch (_) {}
  };
  useEffect(() => {
    AsyncStorage.getItem('cached_owners')
      .then((raw) => {
        try {
          const obj = raw ? JSON.parse(raw) : {};
          ownerCacheRef.current = new Map(Object.entries(obj || {}));
        } catch (_) {}
      })
      .catch(() => {});
  }, []);
  const fillOwners = async (list) => {
    try {
      const missing = [...new Set(
        (list || []).filter((p) => !p.owner && p.owner_id).map((p) => p.owner_id)
      )];
      if (missing.length === 0) return list;
      const { data } = await supabase
        .from('profiles')
        .select('id, first_name, last_name, business_name, avatar_url, role')
        .in('id', missing);
      const byId = new Map((data || []).map((o) => [String(o.id), o]));
      list.forEach((p) => {
        if (!p.owner && p.owner_id && byId.has(String(p.owner_id))) {
          p.owner = byId.get(String(p.owner_id));
        }
      });
    } catch (_) {}
    return list;
  };

  // Batched gallery fetch: one property_images query per 100 ids (keeps
  // URLs short for PostgREST), merged into a Map for instant attach.
  const fetchImagesBatched = async (ids) => {
    const map = new Map();
    try {
      const clean = [...new Set((ids || []).map(String))].filter(Boolean);
      const chunks = [];
      for (let i = 0; i < clean.length; i += 100) chunks.push(clean.slice(i, i + 100));
      const results = await Promise.all(
        chunks.map(async (c) => {
          const { data } = await supabase
            .from('property_images')
            .select('property_id, url, alt_text')
            .in('property_id', c);
          return data || [];
        })
      );
      results.flat().forEach((img) => {
        const k = String(img.property_id);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push({ url: img.url, alt_text: img.alt_text });
      });
    } catch (_) {}
    return map;
  };

  const loadListings = async (silent = false, searchOverride = null, cityOverride = null) => {    if (loadingRef.current) {
      return;
    }
    loadingRef.current = true;
    // New shuffle on every user-initiated load, seeded per user + moment
    // so everyone gets their own order; silent reloads keep the seed.
    if (!silent) {
      const seedStr = `${getCachedUser()?.id || 'anon'}-${Date.now()}-${Math.random()}`;
      let h = 2166136261;
      for (let i = 0; i < seedStr.length; i++) { h ^= seedStr.charCodeAt(i); h = Math.imul(h, 16777619); }
      feedSeed.current = h >>> 0;
    }
    // Instant paint: cached rows render immediately while the network flies —
    // first paint never waits on a cold backend or retries again.
    let paintedCache = false;
    if (!silent) {
      try {
        const [cRaw, fRaw] = await Promise.all([
          AsyncStorage.getItem('cached_listings'),
          AsyncStorage.getItem('cached_featured_listings'),
        ]);
        if (cRaw) {
          const cached = JSON.parse(cRaw);
          if (Array.isArray(cached) && cached.length > 0) {
            setListings(cached);
            listingsSnap.current = cached;
            paintedCache = true;
          }
        }
        if (fRaw) {
          const fc = JSON.parse(fRaw);
          if (Array.isArray(fc) && fc.length > 0) {
            setFeaturedListings(fc);
            featuredSnap.current = fc;
          }
        }
      } catch (_) {}
      // Cached rows carry their images, so media is ready from beat 0.
      setMediaReady(paintedCache);
      setLoading(!paintedCache);
    } else {
      setMediaReady(false);
    }
    const activeCity = cityOverride !== null ? cityOverride : currentLocation;
    // Supabase-first: always fetch live rows. The cache is WRITTEN on
    // success and READ only as the offline fallback (catch path below) —
    // never painted ahead of the network.
    try {
      // Staged columns: text-speed first. The recent feed selects every
      // scalar column + owner but NO images (base64 payloads are the slow
      // part) — text cards paint instantly, media fills in right after.
      const LIGHT_COLUMNS = 'id, title, rent_usd, sale_price_usd, listing_purpose, city, suburb, address, property_type, created_at, views, owner_id, bedrooms, bathrooms, area_sqm, description, link_url, owner:profiles!owner_id(first_name, last_name, business_name, avatar_url, role)';
      const FULL_COLUMNS = 'id, title, rent_usd, sale_price_usd, listing_purpose, city, suburb, address, property_type, created_at, views, owner_id, bedrooms, bathrooms, area_sqm, description, link_url, property_images(url, alt_text), owner:profiles!owner_id(first_name, last_name, business_name, avatar_url, role)';

      // Built inside a factory so auto-retries below re-issue fresh queries
      // instead of re-awaiting a spent builder.
      const fetchFeedQueries = () => {
        let recentQuery = supabase
          .from('properties')
          .select(LIGHT_COLUMNS)
          .eq('status', 'available')
          .order('created_at', { ascending: false });

        // Category filtering is client-side (filteredListings below) — the
        // full dataset is already loaded, so tab switches stay instant.
        if (activeCity !== 'All Locations') {
          // Trailing-wildcard match: tolerates dirty data like "Harare " (trailing space)
          recentQuery = recentQuery.ilike('city', `${activeCity}%`);
        }

        return withTimeout(Promise.all([
          supabase.from('properties').select(FULL_COLUMNS).eq('status', 'available').neq('listing_purpose', 'advert').order('views', { ascending: false }).limit(5),
          recentQuery
        ]), 12000, 'listings');
      };

      // Transient blips (tower handoff, elevator, backend cold-start) heal
      // silently inside these retries instead of flipping the app offline.
      const [
        { data: featured },
        { data: recent, error }
      ] = await withRetry(fetchFeedQueries, { attempts: 3, baseDelayMs: 800, label: 'listings' });

      if (error) throw error;

      const seenSet = await ensureSeenLoaded();
      await ensureTasteLoaded().catch(() => {});
      const listingsData = mingleFeed(recent || [], feedSeed.current, seenSet, buildRankCtx(recent || []));
      // Beat-0 agent paint: fill any missing bylines from the owner cache
      // before the first render, and remember fresh owners for next time.
      applyCachedOwners(listingsData);
      persistOwners(listingsData);
      // BEAT 0 — TEXT FIRST: light rows paint immediately (byline, specs,
      // title, location all render; media tiles show placeholders).
      const mySeq = ++loadSeq.current;
      if (featured) {
        setFeaturedListings(featured);
      }
      setListings(listingsData);
      markSeen(listingsData);
      setIsOffline(false);
      emitConnection(false);
      setLoadError(null);
      console.log(`[HomeScreen] cPanel MySQL API connected, loaded ${listingsData.length} listings (${featured?.length || 0} featured)`);
      AsyncStorage.setItem('cached_listings', JSON.stringify(listingsData)).catch(() => {});
      if (featured) {
        AsyncStorage.setItem('cached_featured_listings', JSON.stringify(featured)).catch(() => {});
      }
      // BEAT 1 (background, non-blocking): images + owners + ratings resolve
      // in parallel, then merge in a single paint — ONLY if no newer load
      // has started since.
      withTimeout((async () => {
        const ids = listingsData.map((p) => p.id).filter(Boolean);
        const [imgMap, ratedFeat] = await Promise.all([
          fetchImagesBatched(ids),
          featured ? attachRatings(featured) : Promise.resolve(featured || []),
        ]);
        const withMedia = listingsData.map((p) => ({
          ...p,
          property_images: imgMap.get(String(p.id))?.length ? imgMap.get(String(p.id)) : (p.property_images || []),
        }));
        await fillOwners(withMedia);
        persistOwners(withMedia);
        const rated = await attachRatings(withMedia);
        return { rated, ratedFeat };
      })(), 15000, 'enrich').then(({ rated, ratedFeat }) => {
        if (loadSeq.current !== mySeq) return;
        setMediaReady(true);
        if (featured) {
          setFeaturedListings(ratedFeat);
          AsyncStorage.setItem('cached_featured_listings', JSON.stringify(ratedFeat)).catch(() => {});
        }
        setListings(rated);
        AsyncStorage.setItem('cached_listings', JSON.stringify(rated)).catch(() => {});
        // Warm the image cache so cards paint instantly instead of popping in.
        prefetchFeedCovers(rated);
      }).catch(() => {
        // Enrich failed: stop shimmering so truly imageless cards show the
        // icon tile instead of shimmering forever.
        setMediaReady(true);
      });
    } catch (err) {
      console.log('[HomeScreen] Failed to load listings, fallback path:', err.message);
      // Only transient failures mean "offline". Auth/RLS/shape errors keep
      // the app online with an inline error instead of the offline banner.
      const transient = isTransientError(err);
      if (transient) {
        setIsOffline(true);
      }
      setLoadError(err.message);
      // A query-shaped error (RLS/missing table column on the embedded owner
      // join) still allows us to render cards without the poster header.
      if (!/network|fetch|timeout/i.test(err.message || '')) {
        try {
          const plainCols = 'id, title, rent_usd, sale_price_usd, listing_purpose, city, suburb, address, property_type, created_at, views, bedrooms, bathrooms, area_sqm, description, link_url, property_images(url, alt_text), owner_id';
          let fq = supabase.from('properties').select(plainCols).eq('status', 'available').order('created_at', { ascending: false });
          if (activeCity !== 'All Locations') fq = fq.ilike('city', `${activeCity}%`);
          const { data: plainRecent, error: plainErr } = await withTimeout(fq, 12000, 'listings');
          if (!plainErr && plainRecent) {
            await fillOwners(plainRecent);
            applyCachedOwners(plainRecent);
            persistOwners(plainRecent);
            const plainRated = await withTimeout(attachRatings(plainRecent), 10000, 'ratings');
            const mingledPlain = mingleFeed(plainRated, feedSeed.current, seenIdsRef.current, buildRankCtx(plainRated));
            setMediaReady(true);
            setListings(mingledPlain);
            markSeen(mingledPlain);
            await AsyncStorage.setItem('cached_listings', JSON.stringify(mingledPlain));
            setIsOffline(false);
            emitConnection(false);
            prefetchFeedCovers(mingledPlain);
            return;
          }
        } catch (e2) {
          console.log('[HomeScreen] Plain query also failed:', e2.message);
        }
      }
      try {
        const cachedListingsRaw = await AsyncStorage.getItem('cached_listings');
        const cachedFeaturedRaw = await AsyncStorage.getItem('cached_featured_listings');
        if (cachedListingsRaw) {
          setListings(JSON.parse(cachedListingsRaw));
        }
        if (cachedFeaturedRaw) {
          setFeaturedListings(JSON.parse(cachedFeaturedRaw));
        }
      } catch (cacheErr) {
        console.log('Error reading from cache:', cacheErr);
      }
      // Retries are exhausted here: show cached data (already painted at the
      // top of this load) and mark the server unreachable ONLY for transient
      // failures. The radio coming back or the next successful query clears
      // it automatically — no manual retry tap required.
      if (transient) {
        emitConnection(true);
      }
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  };

  const handleLocationSelect = (city) => {
    // A manual pick wins over auto-location for the rest of this visit.
    userPickedLocationRef.current = true;
    setCurrentLocation(city);
    setLocationModalVisible(false);
    loadListings(false, null, city);
  };

  const detectLocation = async () => {
    if (locating) return;
    setLocating(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert(
          'Location Permission',
          'Enable location access to auto-detect your city, or pick one manually below.',
          [
            { text: 'Pick Manually', style: 'cancel' },
            { text: 'Open Settings', onPress: () => openSystemSettings() },
          ]
        );
        return;
      }
      const pos = await Promise.race([
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Location timed out. Please try again or pick a city manually.')), 12000)),
      ]);
      const geo = await Location.reverseGeocodeAsync({
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
      });
      const g = (geo && geo[0]) || null;
      const detected = [g?.city, g?.locality, g?.district, g?.subregion, g?.region];
      const matched = CITIES.filter(c => c !== 'All Locations').find(city =>
        detected.some(v => v && String(v).toLowerCase().includes(city.toLowerCase()))
      );
      if (matched) {
        // Remember this as the user's location so future launches also
        // start from here (stored city is used for local-first ranking).
        userCityRef.current = matched;
        setUserCity(matched);
        saveUserCity(matched).catch(() => {});
        handleLocationSelect(matched);
      } else {
        handleLocationSelect('All Locations');
        Alert.alert('No Local Listings', 'No listings found in your area yet — showing all locations.');
      }
    } catch (e) {
      Alert.alert('Location Error', 'Could not detect your location. Please select a city manually.');
    } finally {
      setLocating(false);
    }
  };

  // First-appearing places = the user's own location, arranged
  // automatically. Two-phase and silent: GPS is only read when
  // permission is already granted (never prompted here). Phase 1
  // applies the saved/profile city instantly so the first places are
  // local straight away; phase 2 refines with live GPS. On the first
  // run the feed filter is set to that city; afterwards local places
  // keep ranking first even when the user switches to "All Locations".
  const autoDetectUserLocation = useCallback(async () => {
    if (autoLocatedRef.current || autoDetectingRef.current) return;
    autoDetectingRef.current = true;
    const applyCity = (city) => {
      if (!city) return;
      autoLocatedRef.current = true;
      userCityRef.current = city;
      setUserCity(city);
      if (!userPickedLocationRef.current) setCurrentLocation(city);
    };
    try {
      // Phase 1 (instant): saved device city + profile city.
      const [saved, profileCity] = await Promise.all([
        getSavedUserCity().catch(() => null),
        (async () => {
          try {
            const user = await getSessionUser();
            if (!user) return null;
            const { data } = await supabase
              .from('profiles')
              .select('city')
              .eq('id', user.id)
              .single();
            return data?.city || null;
          } catch (_) {
            return null;
          }
        })(),
      ]);
      const quick = resolveUserCity({
        profileCity,
        savedCity: saved,
        detectedCity: null,
        knownCities: CITIES,
      });
      applyCity(quick);
      // Phase 2 (background): live GPS refines the city when permitted.
      const detected = await detectUserCityFromDevice({ knownCities: CITIES }).catch(() => null);
      if (detected) {
        saveUserCity(detected).catch(() => {});
        if (detected !== quick) applyCity(detected);
      }
    } finally {
      autoDetectingRef.current = false;
    }
    // Runs once per mount; userCity lives in refs so later loads stay
    // ranked against the latest city without re-running detection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openDetail = (item) => {
    if (item) recordTap(item).catch(() => {});
    navigation.navigate('Detail', { item });
  };

  const toggleFavorite = async (property) => {
    try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
    if (isOffline) {
      Alert.alert('Offline Mode', 'You cannot bookmark properties while offline.');
      return;
    }

    const isFav = savedProperties.includes(property.id);
    
    // OPTIMISTIC UPDATE: Change the UI immediately!
    if (isFav) {
      setSavedProperties(prev => prev.filter(id => id !== property.id));
    } else {
      setSavedProperties(prev => [...prev, property.id]);
    }

    const user = await getSessionUser();
    if (!user) {
      // Revert if not logged in
      if (isFav) setSavedProperties(prev => [...prev, property.id]);
      else setSavedProperties(prev => prev.filter(id => id !== property.id));
      Alert.alert('Login Required', 'Please log in to save properties.');
      return;
    }

    try {
      if (isFav) {
        const { error } = await supabase.from('saved_properties').delete().eq('user_id', user.id).eq('property_id', property.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('saved_properties').insert({ user_id: user.id, property_id: property.id });
        if (error) throw error;
        recordSave(property).catch(() => {});
        // Real push for the owner on save (fire-and-forget, never self,
        // never for adverts).
        try {
          if (property.owner_id && property.owner_id !== user.id && (property.listing_purpose || '').toLowerCase() !== 'advert') {
            const saver = [user?.user_metadata?.first_name, user?.user_metadata?.last_name].filter(Boolean).join(' ') || 'Someone';
            NotificationService.notifyUser({
              recipientId: property.owner_id,
              title: 'Saved listing',
              body: `${saver} saved your listing: ${property.title || 'your property'}.`,
              data: { propertyId: property.id },
            }).catch(() => {});
          }
        } catch (_) {}
      }
      
      // Update local storage cache of saved properties
      const updatedFavs = isFav 
        ? savedProperties.filter(id => id !== property.id)
        : [...savedProperties, property.id];
      await AsyncStorage.setItem(`cached_saved_properties_${user.id}`, JSON.stringify(updatedFavs));
    } catch (e) {
      // Transient blip (tower handoff, elevator): keep the optimistic UI
      // and queue the write for the outbox instead of reverting.
      if (isTransientError(e)) {
        try {
          await enqueueOutbox({
            kind: isFav ? 'fav-delete' : 'fav-add',
            userId: user.id,
            propertyId: property.id,
          });
          const updatedFavs = isFav
            ? savedProperties.filter(id => id !== property.id)
            : [...savedProperties, property.id];
          await AsyncStorage.setItem(`cached_saved_properties_${user.id}`, JSON.stringify(updatedFavs));
          return;
        } catch (_) {}
      }
      // Revert on error
      if (isFav) setSavedProperties(prev => [...prev, property.id]);
      else setSavedProperties(prev => prev.filter(id => id !== property.id));
    }
  };

  const loadSavedProperties = async () => {
    try {
      const user = await getSessionUser();
      if (!user) return;
      
      const { data, error } = await supabase.from('saved_properties').select('property_id').eq('user_id', user.id);
      if (error) throw error;

      if (data) {
        const favIds = data.map(item => item.property_id);
        setSavedProperties(favIds);
        await AsyncStorage.setItem(`cached_saved_properties_${user.id}`, JSON.stringify(favIds));
      }
    } catch (e) {
      // Transient aborts (e.g. requests killed by a reload) fall back to
      // cache silently — only log real failures.
      if (!isTransientError(e)) console.log('Error loading saved properties:', e);
      try {
        const user = await getSessionUser();
        if (user) {
          const cachedFavs = await AsyncStorage.getItem(`cached_saved_properties_${user.id}`);
          if (cachedFavs) {
            setSavedProperties(JSON.parse(cachedFavs));
          }
        }
      } catch (_) {}
    }
  };

  const [avatarError, setAvatarError] = useState(false);

  const loadUserData = async () => {
    // Header only renders the avatar — fetch just that (plus id and city)
    // instead of the whole profile row, and keep it in a dedicated cache
    // key so a slim row can never pollute the full-profile cache
    // ProfileScreen owns. City feeds auto-location (first places shown
    // are from the user's own location).
    try {
      const user = await getSessionUser();
      if (user) {
        const { data, error } = await supabase.from('profiles').select('id, avatar_url, city').eq('id', user.id).single();
        if (error) throw error;
        if (data) {
          setUserData(data);
          setAvatarError(false);
          await AsyncStorage.setItem(`cached_home_header_${user.id}`, JSON.stringify(data));
        }
      }
    } catch (e) {
      console.log('Error loading user data, falling back to cache:', e);
      try {
        const user = await getSessionUser();
        if (user) {
          const cachedProfile = await AsyncStorage.getItem(`cached_home_header_${user.id}`);
          if (cachedProfile) {
            setUserData(JSON.parse(cachedProfile));
          }
        }
      } catch (_) {}
    }
  };
  
  const fetchUnreadCount = async () => {
    try {
      const user = await getSessionUser();
      if (!user) return;
      const { count, error } = await supabase
        .from('notifications')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .eq('is_read', false);
      
      if (error) throw error;

      setUnreadNotifs(count || 0);
      await AsyncStorage.setItem(`cached_unread_notifs_${user.id}`, String(count || 0));
    } catch (e) {
      if (!isTransientError(e)) console.log('Error fetching unread count:', e);
      try {
        const user = await getSessionUser();
        if (user) {
          const cachedNotifs = await AsyncStorage.getItem(`cached_unread_notifs_${user.id}`);
          if (cachedNotifs !== null) {
            setUnreadNotifs(parseInt(cachedNotifs, 10));
          }
        }
      } catch (_) {}
    }
  };

  useEffect(() => {
    fetchUnreadCount();
    // No channel subscription here: the per-user filtered notifications
    // channel in the effect below already refetches on the user's own
    // inserts/updates. A second unfiltered subscription would receive
    // EVERY user's notification events (global firehose) for no benefit.
  }, []);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        loadSavedProperties();
        loadUserData();
        fetchUnreadCount();
      } else {
        setSavedProperties([]);
        setUserData(null);
        setUnreadNotifs(0);
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  // Shown "New Property Alert" ids — persisted so a repeat INSERT event for
  // the same listing (reconnect, overlapping polls) never pops twice.
  const shownPropertyAlertsRef = useRef(new Set());
  useEffect(() => {
    AsyncStorage.getItem('shown_property_alerts').then((raw) => {
      try {
        const arr = raw ? JSON.parse(raw) : [];
        if (Array.isArray(arr)) shownPropertyAlertsRef.current = new Set(arr.map(String));
      } catch (_) {}
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const channelId = `alerts_${Date.now()}`;
    const channel = supabase
      .channel(channelId)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'properties' },
        (payload) => {
          // New agent posts land as 'pending' (invisible in the feed until
          // admin approval) — refresh silently and celebrate only listings
          // that are actually visible, so the alert never deep-links into a
          // listing the homepage hides.
          loadListings(true);
          if (payload.new?.status !== 'available') return;
          // Adverts never pop alerts for anyone — silent feed refresh only.
          if ((payload.new?.listing_purpose || '').toLowerCase() === 'advert') return;
          // Dedupe: the polling transport can deliver the same INSERT twice
          // (reconnect, overlapping polls) — pop once per listing, ever.
          const pid = payload.new?.id ? String(payload.new.id) : null;
          if (!pid || shownPropertyAlertsRef.current.has(pid)) return;
          shownPropertyAlertsRef.current.add(pid);
          AsyncStorage.setItem('shown_property_alerts', JSON.stringify([...shownPropertyAlertsRef.current].slice(-100))).catch(() => {});
          Alert.alert(
            'New Property Alert',
            `${payload.new.title} was just listed in ${payload.new.city}. Check it out now!`,
            [
              { text: 'View Detail', onPress: () => navigation.navigate('Detail', { item: payload.new }) },
              { text: 'Later', style: 'cancel' }
            ]
          );
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'properties' },
        () => {
          // Approvals and edits land here — silent refresh puts newly
          // approved listings on the homepage within seconds (no waiting
          // for the 60s background cycle or a manual pull).
          loadListings(true);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  const fetchUnreadCounts = async () => {
    try {
      const user = await getSessionUser();
      if (!user) return;

      // 1. Unread notifications + 2. conversation list are independent —
      // fire them together instead of back-to-back.
      const [notifRes, convsRes] = await Promise.all([
        supabase
          .from('notifications')
          .select('*', { count: 'exact', head: true })
          .eq('user_id', user.id)
          .eq('is_read', false),
        supabase
          .from('conversations')
          .select('id')
          .or(`participant_a.eq.${user.id},participant_b.eq.${user.id}`),
      ]);

      const notifCount = notifRes.count;
      if (notifCount !== null && notifCount !== undefined) {
        setUnreadNotifs(notifCount);
      }

      // 3. Unread messages across user's conversations (depends on step 2)
      const convs = convsRes.data;

      if (convs && convs.length > 0) {
        const convIds = convs.map(c => c.id);
        const { count: msgCount } = await supabase
          .from('messages')
          .select('*', { count: 'exact', head: true })
          .in('conversation_id', convIds)
          .neq('sender_id', user.id)
          .eq('is_read', false);

        if (msgCount !== null && msgCount !== undefined) {
          setUnreadMessages(msgCount);
        }
      } else {
        setUnreadMessages(0);
      }
    } catch (e) {
      if (!isTransientError(e)) console.log('HomeScreen fetchUnreadCounts error:', e.message);
    }
  };

  useEffect(() => {
    // First-appearing places are the user's own location: auto-detect
    // (silent GPS if permitted, else saved/profile city) and default
    // the feed to it. An explicit manual pick later is never overridden.
    autoDetectUserLocation();
    loadSavedProperties();
    loadUserData();
    fetchUnreadCounts();

    // Search filter pops on its own — once per device, shortly after
    // first paint, so the feed is visible underneath first. Tap outside,
    // the X, or an option dismisses it; tapping the filter icon first
    // counts as "shown" and suppresses this auto-pop.
    let cancelled = false;
    let timer = null;
    (async () => {
      try {
        const shown = await AsyncStorage.getItem(FILTER_AUTO_KEY);
        if (shown || cancelled) return;
        timer = setTimeout(async () => {
          if (cancelled) return;
          try {
            const shownNow = await AsyncStorage.getItem(FILTER_AUTO_KEY);
            if (shownNow) return;
            await AsyncStorage.setItem(FILTER_AUTO_KEY, '1');
          } catch (_) {}
          if (!cancelled) setPurposeOpen(true);
        }, 1200);
      } catch (_) {}
    })();

    // Subscribe to realtime profile and notification changes.
    // Note: no direct messages-table subscription here. Every new message
    // already writes a notifications row for the recipient, so the notifs
    // channel alone refreshes both badges. Listening to the whole messages
    // table refetches on everyone's sends (including our own) and reads as
    // an echo of messages we just sent.
    let profileChannel = null;
    let notifsChannel = null;

    getSessionUser().then((user) => {
      if (user) {
        profileChannel = supabase
          .channel(`home_profile_${user.id}_${Date.now()}`)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'profiles', filter: `id=eq.${user.id}` },
            (payload) => {
              if (payload.new) {
                setUserData(payload.new);
                setAvatarError(false);
              }
            }
          )
          .subscribe();

        notifsChannel = supabase
          .channel(`home_notifs_${user.id}_${Date.now()}`)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${user.id}` },
            () => fetchUnreadCounts()
          )
          .subscribe();
      }
    });

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (profileChannel) supabase.removeChannel(profileChannel);
      if (notifsChannel) supabase.removeChannel(notifsChannel);
    };
  }, []);

  useEffect(() => {
    loadListings(false);
  }, [currentLocation]);

  const filteredFeaturedListings = useMemo(() => {
    // Adverts never appear in Top Rated / trending — feed only.
    // Video listings hide too — Community only.
    const noAdverts = (featuredListings || []).filter(
      (p) => (p?.listing_purpose || '').toLowerCase() !== 'advert' && !hasVideoMedia(p)
    );
    if (selectedPurpose === 'rent') {
      return noAdverts.filter(isRentalListing);
    }
    if (selectedPurpose === 'sale') {
      return noAdverts.filter(isSaleListing);
    }
    return noAdverts;
  }, [featuredListings, selectedPurpose]);

  const filteredListings = useMemo(() => {
    // No video listings in the feed — Community only.
    let list = (listings || []).filter((p) => !hasVideoMedia(p));

    // Instant client-side category filter — no network round-trip.
    if (selectedCategory !== 'all') {
      const cat = selectedCategory.toLowerCase();
      list = list.filter((p) => (p.property_type || '').toLowerCase() === cat);
    }

    if (selectedPurpose === 'rent') {
      list = list.filter(isRentalListing);
    } else if (selectedPurpose === 'sale') {
      list = list.filter(isSaleListing);
    }

    const raw = (searchQuery || '').trim().toLowerCase();
    if (!raw) return list;
    const terms = raw.split(/\s+/).filter(Boolean);
    return list.filter(p => {
      const haystack = [
        p.title, p.suburb, p.city, p.property_type, p.description, p.address,
      ].filter(Boolean).join(' ').toLowerCase();
      // Match if the full query appears as a phrase, OR every individual word appears somewhere
      return haystack.includes(raw) || terms.every(t => haystack.includes(t));
    });
  }, [listings, searchQuery, selectedPurpose, selectedCategory]);

  // Reset the progressive window only when the FILTERS change — never on
  // data refreshes, so background rating merges can't collapse a scrolled list.
  useEffect(() => {
    setVisibleCount(12);
  }, [searchQuery, selectedPurpose, selectedCategory, currentLocation]);
  // Grow the window in chunks after paint until every card is mounted.
  const visibleListings = filteredListings.slice(0, visibleCount);
  visibleIdsRef.current = new Set(visibleListings.map((v) => String(v?.id ?? '')));
  useEffect(() => {
    if (visibleCount >= filteredListings.length) return;
    const t = setTimeout(() => {
      setVisibleCount((c) => Math.min(c + 16, filteredListings.length));
    }, 350);
    return () => clearTimeout(t);
  }, [visibleCount, filteredListings.length]);

  useFocusEffect(
    useCallback(() => {
      // Retry auto-location when it hasn't resolved yet (e.g. location
      // permission was granted in Settings after the first visit). No-op
      // once the user's city is known or the user picked one manually.
      if (!autoLocatedRef.current && !userPickedLocationRef.current) {
        autoDetectUserLocation();
      }
      loadUserData();
      fetchUnreadCounts();
      loadSavedProperties();
      // Edit screen flags the feed stale on save: reload silently on return
      // so removed photos disappear (cache alone would keep showing them).
      // First focus still does the initial load as before.
      (async () => {
        try {
          const stale = await AsyncStorage.getItem('hlala_feed_stale');
          if (stale) {
            await AsyncStorage.removeItem('hlala_feed_stale');
            listingsLoadedOnce.current = true;
            loadListings(true);
            return;
          }
        } catch (_) {}
        if (!listingsLoadedOnce.current) {
          listingsLoadedOnce.current = true;
          loadListings(true);
        }
      })();
    }, [])
  );

  // Tapping the tab-bar connection banner retries this feed. The ref always
  // holds the latest loadListings closure so filters/location stay current.
  const loadRef = useRef(null);
  loadRef.current = () => loadListings();
  listingsSnap.current = listings;
  featuredSnap.current = featuredListings;
  feedParamsSnap.current = { category: selectedCategory, city: currentLocation };

  // Idle guard (declared BEFORE quietRefresh): never refresh mid-interaction
  // (searching / filtering / pull-to-refresh) — image reloads there read as
  // flicker. Updated every render so the interval always sees live values.
  const focusedRef = useRef(true);
  const uiBusyRef = useRef(false);
  uiBusyRef.current = searchFocused || showSuggestions || purposeOpen || locationModalVisible || refreshing || loading;

  // Stable merge: reuse the PREVIOUS object reference for any row whose
  // display signature is unchanged. Memoized ListingCard then skips those
  // rows entirely — their expo-image bitmap is never torn down (no flicker).
  // Returns null when nothing visible changed, so we write ZERO state.
  const mergeStable = (oldList, newList) => {
    const oldById = new Map((oldList || []).map(p => [String(p.id), p]));
    const rowSig = (p) => [
      p.title, p.city, p.suburb, p.address, p.property_type,
      p.rent_usd, p.sale_price_usd, p.listing_purpose,
      p.bedrooms, p.bathrooms, p.area_sqm, p.views,
      p.average_rating, p.review_count, p.link_url, p.description,
      (p.property_images || []).map(i => `${i?.url}|${i?.alt_text || ''}`).join(','),
      p.owner?.avatar_url, p.owner?.business_name, p.owner?.first_name, p.owner?.last_name, p.owner?.role,
    ].join('~');
    if ((oldList || []).length !== (newList || []).length) {
      // Length changed — still reuse refs for unchanged rows.
      return (newList || []).map(n => {
        const o = oldById.get(String(n.id));
        return (o && rowSig(o) === rowSig(n)) ? o : n;
      });
    }
    let changed = false;
    const out = (newList || []).map((n, idx) => {
      const o = oldById.get(String(n.id));
      // Order change also counts (feed reorder must repaint order only).
      const oldAtIdx = (oldList || [])[idx];
      if (!o || String(oldAtIdx?.id) !== String(n.id) || rowSig(o) !== rowSig(n)) {
        changed = true;
        return n;
      }
      return o;
    });
    return changed ? out : null;
  };

  // Truly background refresh: single attempt per cycle, and ZERO UI state
  // writes unless the fresh payload actually differs — no spinner, no
  // flicker, no scroll jumps. Unchanged rows keep their object identity so
  // memoized cards + pinned expo-images never reload.
  const quietRefresh = async () => {
    if (loadingRef.current) return;
    if (uiBusyRef.current) return;
    loadingRef.current = true;
    try {
      const { city } = feedParamsSnap.current;
      const SELECT = 'id, title, rent_usd, sale_price_usd, listing_purpose, city, suburb, address, property_type, created_at, views, owner_id, bedrooms, bathrooms, area_sqm, description, link_url, property_images(url, alt_text), owner:profiles!owner_id(first_name, last_name, business_name, avatar_url, role)';
      let rq = supabase.from('properties').select(SELECT).eq('status', 'available').order('created_at', { ascending: false });
      if (city !== 'All Locations') rq = rq.ilike('city', `${city}%`);
      const [{ data: feat }, { data: rec, error }] = await withTimeout(Promise.all([
        supabase.from('properties').select(SELECT).eq('status', 'available').neq('listing_purpose', 'advert').order('views', { ascending: false }).limit(5),
        rq,
      ]), 12000, 'listings');
      if (error) throw error;
      await fillOwners(rec || []);
      persistOwners(rec || []);
      const recRated = await withTimeout(attachRatings(rec || []), 10000, 'ratings');
      // Keep the first-appearing places local across background refreshes:
      // server order is newest-first, so re-apply the local-first
      // arrangement before merging (stable — same order as initial load).
      const arrangedRec = arrangeLocalFirst(recRated, userCityRef.current || userCity);
      const mergedRec = mergeStable(listingsSnap.current, arrangedRec);
      if (mergedRec) {
        setListings(mergedRec);
        await AsyncStorage.setItem('cached_listings', JSON.stringify(mergedRec));
      }
      if (feat) {
        const featRated = await withTimeout(attachRatings(feat), 10000, 'ratings');
        const mergedFeat = mergeStable(featuredSnap.current, featRated);
        if (mergedFeat) {
          setFeaturedListings(mergedFeat);
          await AsyncStorage.setItem('cached_featured_listings', JSON.stringify(mergedFeat));
        }
      }
    } catch (_) { /* silent: next cycle retries */ }
    finally {
      loadingRef.current = false;
    }
  };
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener(CONNECTION_RETRY_EVENT, () => {
      try { loadRef.current?.(); } catch (_) {}
    });
    return () => sub.remove();
  }, []);

  // Background auto-refresh every 60s while connected, focused, and idle.
  // Uses quietRefresh: single attempt, single-flight, zero polling while
  // offline, and no UI churn unless data actually changed.
  useFocusEffect(useCallback(() => {
    focusedRef.current = true;
    return () => { focusedRef.current = false; };
  }, []));
  useEffect(() => {
    const t = setInterval(() => {
      if (!isOfflineNow() && focusedRef.current) {
        quietRefresh().catch(() => {});
      }
    }, 60000);
    return () => clearInterval(t);
  }, []);

  // Reset active carousel index when filteredFeaturedListings changes
  useEffect(() => {
    setActiveIndex(0);
    try {
      featuredRef.current?.scrollToOffset?.({ offset: 0, animated: false });
    } catch (e) {}
  }, [filteredFeaturedListings.length, selectedPurpose]);

  // Auto-slide the trending carousel every 5s. Manual swipes update
  // activeIndex via onMomentumScrollEnd, and the timer continues from there.
  // Dragging pauses auto-slide for 8s so it never fights the user's finger.
  const lastCarouselTouch = useRef(0);
  useEffect(() => {
    if (filteredFeaturedListings.length < 2) return;
    const t = setInterval(() => {
      if (Date.now() - lastCarouselTouch.current < 8000) return;
      setActiveIndex((prev) => {
        const next = (prev + 1) % filteredFeaturedListings.length;
        try {
          featuredRef.current?.scrollToIndex({ index: next, animated: true });
        } catch (e) {}
        return next;
      });
    }, 5000);
    return () => clearInterval(t);
  }, [filteredFeaturedListings.length]);

  const onRefresh = async () => {
    const startedAt = Date.now();
    setRefreshing(true);
    // Force past the single-flight guard: a background quiet cycle holding
    // the lock must never swallow a manual pull (spinner with no reload).
    loadingRef.current = false;
    try {
      // quietRefresh, not loadListings: single attempt, no skeleton flash,
      // rows merge in place — the pull feels instant instead of reloading.
      await Promise.all([
        Promise.resolve().then(loadUserData).catch(() => {}),
        Promise.resolve().then(fetchUnreadCounts).catch(() => {}),
        Promise.resolve().then(loadSavedProperties).catch(() => {}),
        Promise.resolve().then(quietRefresh).catch(() => {}),
      ]);
    } finally {
      const remaining = 450 - (Date.now() - startedAt);
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
      setRefreshing(false);
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle={t.statusBar} backgroundColor={t.bg} />

      {/* Location Selection — Threads-style bottom sheet */}
      <Modal visible={locationModalVisible} transparent animationType="slide" onRequestClose={() => setLocationModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.locationModal}>
            <View style={styles.sheetHandle} />
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select city</Text>
              <TouchableOpacity onPress={() => setLocationModalVisible(false)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Ionicons name="close" size={24} color={t.text} />
              </TouchableOpacity>
            </View>
            <FlatList
              data={CITIES}
              keyExtractor={item => item}
              showsVerticalScrollIndicator={false}
              ListHeaderComponent={
                <TouchableOpacity style={styles.locateRow} onPress={detectLocation} activeOpacity={0.7}>
                  <View style={styles.locateIconBox}>
                    {locating ? (
                      <ActivityIndicator size="small" color="#111111" />
                    ) : (
                      <Ionicons name="locate" size={20} color={t.text} />
                    )}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.locateTitle}>{locating ? 'Detecting location…' : 'Use my current location'}</Text>
                    <Text style={styles.locateSub}>Automatically pick the city you're in</Text>
                  </View>
                </TouchableOpacity>
              }
              renderItem={({ item }) => {
                const isSelected = currentLocation === item;
                return (
                  <TouchableOpacity
                    style={styles.cityItem}
                    onPress={() => handleLocationSelect(item)}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.cityText, isSelected && styles.cityTextActive]}>{item}</Text>
                    {isSelected && (
                      <Ionicons name="checkmark" size={22} color={t.text} />
                    )}
                  </TouchableOpacity>
                );
              }}
            />
          </View>
        </View>
      </Modal>
      
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.locationContainer} onPress={() => setLocationModalVisible(true)}>
          <View style={styles.locIconBox}>
            <Ionicons name="map" size={22} color={t.text} />
          </View>
          <View style={{ marginLeft: 12, flexShrink: 1 }}>
            <Text style={styles.locLabel}>Location</Text>
            <Text style={[styles.locText, { numberOfLines: 1 }]} numberOfLines={1}>{currentLocation}</Text>
          </View>
          <Ionicons name="chevron-down" size={16} color="#8E8E93" style={{ marginLeft: 6 }} />
        </TouchableOpacity>
        
        <View style={styles.headerRight}>
          {/* Profile Avatar */}
          <TouchableOpacity
            style={{ marginRight: 8 }}
            onPress={() => navigation.navigate('Profile')}
            activeOpacity={0.8}
          >
            {userData?.avatar_url && !avatarError ? (
              <Image 
                key={userData.avatar_url} 
                source={{ uri: userData.avatar_url }} 
                style={styles.avatarMini} 
                onError={() => setAvatarError(true)}
              />
            ) : (
              <View style={styles.avatarPlaceholder}>
                <Ionicons name="person" size={27} color="#0A84FF" />
              </View>
            )}
          </TouchableOpacity>

          {/* Messages Icon with Dynamic Badge Counter */}
          <TouchableOpacity 
            style={[styles.iconBtn, { marginRight: 8 }]} 
            onPress={() => navigation.navigate('UserList')}
            activeOpacity={0.7}
          >
            <View style={{ position: 'relative' }}>
              <Ionicons name="paper-plane" size={29} color="#8A8A8A" />
              {unreadMessages > 0 && (
                <View style={styles.counterBadge}>
                  <Text style={styles.counterBadgeText}>
                    {unreadMessages > 99 ? '99+' : unreadMessages}
                  </Text>
                </View>
              )}
            </View>
          </TouchableOpacity>
        </View>
      </View>

      {/* Search Bar + Suggestions */}
      <View style={styles.searchSection}>
        <View style={styles.searchBar}>
          <View style={styles.searchIconBox}>
            <Ionicons name="search" size={24} color="#8A8A8A" />
          </View>
          <TextInput 
            placeholder="Search" 
            placeholderTextColor="#9CA3AF"
            style={styles.searchInput}
            value={searchQuery}
            onChangeText={setSearchQuery}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setTimeout(() => setSearchFocused(false), 200)}
            onSubmitEditing={() => commitSearch()}
            returnKeyType="search"
            autoCorrect={false}
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity
              style={styles.clearBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={() => {
                setSearchQuery('');
                lastLoadedQuery.current = null;
                setShowSuggestions(false);
                setSuggestions([]);
                Keyboard.dismiss();
              }}
            >
              <Ionicons name="close-circle" size={20} color="#8A8A8A" />
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={styles.filterBtn}
            onPress={() => {
              AsyncStorage.setItem(FILTER_AUTO_KEY, '1').catch(() => {});
              setPurposeOpen(true);
            }}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Ionicons name="filter" size={26} color={t.text} />
          </TouchableOpacity>
        </View>

        {(searchFocused || showSuggestions) && (matchingRecents.length > 0 || finalSuggestions.length > 0) && (
          <View style={styles.suggestionsDropdown}>
            {matchingRecents.length > 0 && (
              <>
                <Text style={styles.sugLabel}>RECENT SEARCHES</Text>
                {matchingRecents.map((r) => (
                  <View key={r} style={styles.suggestionItem}>
                    <TouchableOpacity
                      style={styles.suggestionMain}
                      onPress={() => handleSelectSuggestion(r)}
                    >
                      <HighlightText text={r} q={searchQuery.trim()} style={styles.suggestionText} highlightStyle={styles.suggestionHighlight} />
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.sugRemove}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      onPress={() => removeRecentSearch(r)}
                    >
                      <Ionicons name="close-circle" size={20} color="#C7C7CC" />
                    </TouchableOpacity>
                  </View>
                ))}
              </>
            )}
            {finalSuggestions.length > 0 && (
              <>
                <Text style={styles.sugLabel}>SUGGESTIONS</Text>
                {finalSuggestions.map((s) => (
                  <TouchableOpacity
                    key={`sug-${s}`}
                    style={styles.suggestionItem}
                    onPress={() => handleSelectSuggestion(s)}
                  >
                    <HighlightText text={s} q={searchQuery.trim()} style={styles.suggestionText} highlightStyle={styles.suggestionHighlight} />
                  </TouchableOpacity>
                ))}
              </>
            )}
          </View>
        )}
      </View>

      <FlatList
        ref={flatListRef}
        // Keep every row mounted: Android unmounts off-screen views by
        // default, which makes pictures/videos reload + flash on scroll-back.
        removeClippedSubviews={false}
        ListHeaderComponent={
          <>
            {/* Top Rated Hero Card */}
            {filteredFeaturedListings.length > 0 && (
              <View style={styles.trendingSection}>
                <FlatList
                  ref={featuredRef}
                  data={filteredFeaturedListings}
                  horizontal
                  pagingEnabled
                  showsHorizontalScrollIndicator={false}
                  // Keep all hero slides mounted so swiping back never
                  // reloads pictures/videos (no flicker).
                  removeClippedSubviews={false}
                  keyExtractor={item => `trending-${item.id}`}
                  onScrollBeginDrag={() => { lastCarouselTouch.current = Date.now(); }}
                  onScrollToIndexFailed={(info) => {
                    setTimeout(() => {
                      try {
                        featuredRef.current?.scrollToIndex({ index: Math.min(info.index, filteredFeaturedListings.length - 1), animated: false });
                      } catch (e) {}
                    }, 300);
                  }}
                  onMomentumScrollEnd={(e) => {
                    const index = Math.round(e.nativeEvent.contentOffset.x / (screenWidth - 36));
                    setActiveIndex(index);
                  }}
                  renderItem={({ item, index }) => (
                    <TouchableOpacity 
                      style={[styles.trendingCard, { width: screenWidth - 36 }]} 
                      activeOpacity={0.92}
                      onPress={() => openDetail(item)}
                    >
                      <TrendingMedia images={item.property_images} style={styles.trendingImg} active={isFocused && activeIndex === index} />
                      <LinearGradient
                        pointerEvents="none"
                        colors={['rgba(0,0,0,0.25)', 'transparent', 'rgba(0,0,0,0.7)']}
                        locations={[0, 0.35, 1.0]}
                        style={StyleSheet.absoluteFill}
                      />
                      <View style={styles.topRatedBadge}>
                        <Ionicons name="star" size={16} color="#F59E0B" />
                        <Text style={styles.topRatedBadgeText}>Top Rated</Text>
                      </View>
                      <View style={styles.trendingBottom}>
                        <Text style={styles.trendingTitle} numberOfLines={1}>{item.title}</Text>
                        <Text style={styles.trendingLocation} numberOfLines={1}>
                          {formatLocation(item)}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  )}
                />
                <View style={styles.pagination}>
                  {filteredFeaturedListings.map((_, i) => (
                    <View key={i} style={[styles.dot, activeIndex === i && styles.activeDot]} />
                  ))}
                </View>
              </View>
            )}

            {/* Categories — Threads-style text tabs (no pills): gray idle,
                black + underline when active */}
            <View style={styles.categoriesSection}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoriesScroll}>
                {CATEGORIES.map(cat => {
                  const active = selectedCategory === cat.id;
                  return (
                      <TouchableOpacity
                        key={cat.id}
                        style={[styles.categoryTab, active && styles.categoryTabActive]}
                        activeOpacity={0.7}
                        hitSlop={{ top: 8, bottom: 8 }}
                        onPress={() => {
                          try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
                          setSelectedCategory(cat.id);
                        }}
                      >
                        <Text style={[styles.categoryText, active && styles.categoryTextActive]}>{cat.name}</Text>
                      </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>

            {/* Listings — stacked vertically like Dreamscape mockup */}
            {loading && filteredListings.length === 0 ? (
              <View style={styles.listingsContainer}>
                <View style={{ alignItems: 'center', paddingVertical: 16 }}>
                  <ActivityIndicator size="small" color={t.text} />
                </View>
                {[0, 1, 2].map((i) => (
                  <ListingCardSkeleton key={`skel-${i}`} wide />
                ))}
              </View>
            ) : filteredListings.length === 0 ? (
              <View style={styles.emptyContainer}>
                <Ionicons name="search" size={60} color="#D1D1D6" />
                <Text style={styles.emptyTitle}>No properties found</Text>
                <Text style={styles.emptySubtitle}>Try changing your category or location.</Text>
              </View>
            ) : (
              <View
                style={styles.listingsContainer}
                onLayout={(e) => {
                  listBaseYRef.current = e.nativeEvent.layout.y;
                  updateActiveVideo();
                }}
              >
                {visibleListings.map((item, idx) => (
                  <View
                    key={String(item?.id ?? idx)}
                    onLayout={(e) => {
                      if (!item?.id) return;
                      const imgs = item.property_images;
                      const hasVid = Array.isArray(imgs) && imgs.some(isVideoImg);
                      if (!hasVid) {
                        cardLayoutsRef.current.delete(String(item.id));
                        return;
                      }
                      cardLayoutsRef.current.set(String(item.id), {
                        y: e.nativeEvent.layout.y,
                        h: e.nativeEvent.layout.height,
                      });
                      updateActiveVideo();
                    }}
                  >
                    <ListingCard
                      item={item}
                      wide={true}
                      mediaLoading={!mediaReady}
                      videoActive={isFocused && activeVideoId !== null && activeVideoId === String(item?.id)}
                      onPress={() => openDetail(item)}
                      onFavorite={toggleFavorite}
                      isFavorite={item ? savedProperties.includes(item.id) : false}
                    />
                    {idx < visibleListings.length - 1 && <View style={styles.listingDivider} />}
                  </View>
                ))}
              </View>
            )}
          </>
        }
        data={[]}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        onScroll={onFeedScroll}
        scrollEventThrottle={16}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.text} colors={['#0A84FF']} progressBackgroundColor={t.card} />}
      />
      <RequestViewModal
        visible={!!requestItem}
        item={requestItem}
        onClose={() => setRequestItem(null)}
        onFavorite={toggleFavorite}
        isFavorite={requestItem ? savedProperties.includes(requestItem.id) : false}
      />

      {/* Search filter — pops up from the bottom (slide), height fits
          its content; tap outside / X / an option dismisses. */}
      <Modal
        visible={purposeOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setPurposeOpen(false)}
      >
        <TouchableOpacity
          style={styles.purposeOverlay}
          activeOpacity={1}
          onPress={() => setPurposeOpen(false)}
        >
          <View style={styles.purposeSheet}>
            <View style={styles.purposeSheetHandle} />
            <View style={styles.purposeSheetHeader}>
              <Text style={styles.purposeSheetTitle}>Show properties</Text>
              <TouchableOpacity
                onPress={() => setPurposeOpen(false)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                activeOpacity={0.7}
              >
                <Ionicons name="close" size={22} color={t.sub} />
              </TouchableOpacity>
            </View>
            {(['rent', 'sale', 'all']).map(opt => {
              const label = opt === 'rent' ? 'Rent' : opt === 'sale' ? 'Buy' : 'All Properties';
              const active = selectedPurpose === opt;
              return (
                <TouchableOpacity
                  key={opt}
                  style={[styles.purposeOption, active && styles.purposeOptionActive]}
                  activeOpacity={0.8}
                  onPress={() => {
                    setSelectedPurpose(opt);
                    setPurposeOpen(false);
                    try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
                  }}
                >
                  <Text style={[styles.purposeOptionText, active && styles.purposeOptionTextActive]}>{label}</Text>
                  {active ? <Ionicons name="checkmark" size={17} color="#FFFFFF" style={{ marginLeft: 'auto' }} /> : null}
                </TouchableOpacity>
              );
            })}
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

const buildStyles = (t) => StyleSheet.create({
  container: { flex: 1, backgroundColor: t.bg },
  header: { 
    flexDirection: 'row', 
    justifyContent: 'space-between', 
    alignItems: 'center', 
    paddingHorizontal: 16, 
    paddingTop: Platform.OS === 'ios' ? 58 : 42,
    paddingBottom: 10,
    backgroundColor: t.card,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.hairline,
  },
  locationContainer: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, marginRight: 8 },
  locIconBox: { width: 42, height: 42, borderRadius: 12, backgroundColor: t.tile, justifyContent: 'center', alignItems: 'center' },
  locLabel: { fontSize: 11, fontWeight: '500', color: t.sub },
  locText: { fontSize: 15, fontWeight: '700', color: t.text },
  headerRight: { flexDirection: 'row', alignItems: 'center', flexShrink: 0 },
  iconBtn: { 
    width: 48, 
    height: 48, 
    borderRadius: 24, 
    backgroundColor: t.input, 
    justifyContent: 'center', 
    alignItems: 'center' 
  },
  avatarMini: { width: 42, height: 42, borderRadius: 21, borderWidth: 1.5, borderColor: '#007AFF' },
  avatarPlaceholder: { width: 42, height: 42, borderRadius: 21, backgroundColor: t.tile, justifyContent: 'center', alignItems: 'center' },
  counterBadge: {
    position: 'absolute',
    top: -9,
    right: -5,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#FF3B30',
  },
  counterBadgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    lineHeight: 13,
    fontWeight: '700',
    textAlign: 'center',
  },

  searchSection: { 
    paddingHorizontal: 18, 
    paddingTop: 10, 
    paddingBottom: 4,
    marginBottom: 12, 
    zIndex: 100 
  },
  searchBar: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    backgroundColor: t.input, 
    height: 50, 
    borderRadius: 14, 
    paddingLeft: 16, 
    paddingRight: 16, 
  },
  searchIconBox: {
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 2,
  },
  searchInput: { flex: 1, marginLeft: 8, fontSize: 17, color: t.text, fontFamily: Platform.select({ ios: 'System', android: 'sans-serif' }) },
  clearBtn: {
    justifyContent: 'center',
    alignItems: 'center',
    paddingLeft: 6,
  },
  filterBtn: { 
    justifyContent: 'center', 
    alignItems: 'center', 
    paddingLeft: 10,
  },
  
  suggestionsDropdown: {
    backgroundColor: t.input,
    borderRadius: 14,
    padding: 12,
    marginTop: 8,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 12,
    zIndex: 1000
  },
  suggestionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.hairline
  },
  suggestionMain: { flexDirection: 'row', alignItems: 'center', flex: 1 },
  suggestionText: { fontSize: 16, color: t.text, flex: 1 },
  sugLabel: { fontSize: 13, fontWeight: '600', color: t.sub, letterSpacing: 0.5, paddingHorizontal: 10, paddingTop: 4 },
  suggestionHighlight: { color: '#007AFF', fontWeight: '600' },
  sugRemove: { paddingLeft: 10, paddingVertical: 4 },

  // Location bottom sheet — Threads style
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  locationModal: {
    backgroundColor: t.card,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingBottom: 40,
    paddingTop: 8,
    maxHeight: '75%',
  },
  sheetHandle: {
    width: 40,
    height: 5,
    borderRadius: 3,
    backgroundColor: '#D9D9D9',
    alignSelf: 'center',
    marginBottom: 12,
  },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  modalTitle: { fontSize: 18, fontWeight: '600', color: t.text },
  cityItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.hairline },
  cityText: { flex: 1, fontSize: 17, color: t.text },
  cityTextActive: { fontWeight: '600' },
  locateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.hairline,
  },
  locateIconBox: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: t.input,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  locateTitle: { fontSize: 15, fontWeight: '600', color: t.text },
  locateSub: { fontSize: 13, color: t.sub, marginTop: 2 },

  trendingSection: { marginTop: 4, marginBottom: 18 },
  trendingCard: { height: 220, marginHorizontal: 18, borderRadius: 24, overflow: 'hidden', backgroundColor: t.tile, position: 'relative' },
  trendingImg: { width: '100%', height: '100%' },
  topRatedBadge: { 
    position: 'absolute', 
    top: 14, 
    left: 14, 
    flexDirection: 'row', 
    alignItems: 'center', 
    backgroundColor: 'rgba(255,255,255,0.92)', 
    paddingHorizontal: 11, 
    paddingVertical: 5, 
    borderRadius: 16,
    zIndex: 2,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  topRatedBadgeText: { color: '#111827', fontSize: 11.5, fontFamily: 'Poppins_600SemiBold', marginLeft: 4 },
  trendingBottom: { position: 'absolute', bottom: 22, left: 16, right: 16, zIndex: 2 },
  trendingTitle: { color: '#FFFFFF', fontSize: 20, fontFamily: 'Poppins_900Black', marginBottom: 2, letterSpacing: -0.3 },
  trendingLocation: { color: 'rgba(255,255,255,0.85)', fontSize: 12.5, fontFamily: 'Poppins_400Regular' },
  trendingDesc: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: 12,
    fontFamily: 'Poppins_400Regular',
    lineHeight: 16,
    marginTop: 6,
    backgroundColor: 'rgba(0,0,0,0.35)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    overflow: 'hidden',
  },

  pagination: { flexDirection: 'row', justifyContent: 'center', marginTop: 10 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#D1D5DB', marginHorizontal: 3 },
  activeDot: { width: 18, height: 6, borderRadius: 3, backgroundColor: t.text },

  categoriesSection: { marginBottom: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.hairline, paddingVertical: 10 },
  categoriesScroll: { paddingHorizontal: 18 },
  // Captioning pills: light gray idle, solid black + white text when active.
  categoryTab: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 22,
    backgroundColor: t.input,
    marginRight: 10,
  },
  categoryTabActive: {
    backgroundColor: t.text,
  },
  categoryText: { color: t.sub, fontSize: 16, fontFamily: 'Poppins_600SemiBold' },
  categoryTextActive: { color: t.bg, fontFamily: 'Poppins_700Bold' },

  listingsContainer: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 },
  listingDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: t.hairline,
    marginVertical: 10,
  },
  listContent: { paddingBottom: 90, paddingTop: 6 },
  columnWrapper: { justifyContent: 'space-between', paddingHorizontal: 12 },
  gridItemWrapper: { width: '48%', marginBottom: 14 },
  listingsGridContent: { paddingBottom: 24 },
  listingsLoadingWrap: { alignItems: 'center', paddingVertical: 40 },

  emptyContainer: { alignItems: 'center', marginTop: 40, paddingHorizontal: 40 },
  emptyTitle: { fontSize: 18, fontWeight: '600', color: t.text, marginTop: 16 },
  emptySubtitle: { fontSize: 14, color: t.sub, marginTop: 6, textAlign: 'center' },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF4E5',
    borderWidth: 1,
    borderColor: '#FFD8A8',
    paddingVertical: 10,
    paddingHorizontal: 14,
    marginHorizontal: 16,
    borderRadius: 12,
    marginBottom: 16,
    gap: 8,
  },
  errorBannerText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '500',
    color: '#B26A00',
  },
  errorBannerRetry: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#007AFF',
  },

  // Purpose dropdown (Rent / Buy / All)
  purposeToggleWrap: {
    paddingHorizontal: 16,
    marginBottom: 18,
    marginTop: 10,
  },
  purposeDropdown: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: t.input,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  purposeDropdownText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0A84FF',
  },
  purposeOverlay: {
    flex: 1,
    backgroundColor: 'rgba(4,9,26,0.5)',
    justifyContent: 'flex-end',
  },
  purposeSheet: {
    backgroundColor: t.card,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 18,
    paddingBottom: 34,
    width: '100%',
    alignSelf: 'stretch',
  },
  purposeSheetHandle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#E0E0E5',
    marginBottom: 14,
  },
  purposeSheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  purposeSheetTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: t.sub,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  purposeOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: t.input,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 13,
    marginBottom: 10,
  },
  purposeOptionActive: {
    backgroundColor: '#0A84FF',
  },
  purposeOptionText: {
    fontSize: 15,
    fontWeight: '600',
    color: t.text,
  },
  purposeOptionTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
});
