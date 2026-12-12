import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, Image, TouchableOpacity, FlatList, ActivityIndicator, Dimensions, StatusBar, RefreshControl, Alert, Platform, TextInput, DeviceEventEmitter, Keyboard, Modal, Pressable } from 'react-native';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTheme } from '../utils/theme';
import { supabase, getSessionUser } from '../supabase';
import { emitFeedScroll, HOME_TOP_EVENT } from '../utils/feedScroll';
import { attachRatings } from '../utils/ratings';
import { ListingCardSkeleton } from '../components/Skeleton';
import { Ionicons } from '@expo/vector-icons';
import { CardVideo } from '../components/ListingCard';
import { toPublicImageUrl } from '../utils/imageUrl';
import { useVideoPlayer, VideoView } from 'expo-video';
import * as VideoThumbnails from 'expo-video-thumbnails';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';

// First-frame poster cache: video uri -> local thumbnail file.
const videoThumbCache = new Map();

function formatLocation(item) {
  const address = (item?.address || '').trim();
  const suburb = (item?.suburb || '').trim();
  const city = (item?.city || '').trim();
  if (suburb && city) {
    if (suburb.toLowerCase() !== city.toLowerCase()) return `${suburb}, ${city}`;
    return city;
  }
  return suburb || city || address || 'Location not provided';
}

// Short badge label so "APARTMENT" never overflows the photo pill.
const TYPE_SHORT = {
  apartment: 'Apt', flat: 'Flat', house: 'House', villa: 'Villa', townhouse: 'Town',
  cottage: 'Cott.', studio: 'Studio', room: 'Room', shops: 'Shop', offices: 'Office',
  stands: 'Stand', hotel: 'Hotel',
};
function shortType(item) {
  const raw = (item?.property_type || '').toLowerCase();
  return TYPE_SHORT[raw] || 'Home';
}

// Professional heading: tidy agent text into a clean headline (never raw).
function formatHeadline(item) {
  let title = (item?.title || '').replace(/\s+/g, ' ').trim();
  if (!title || title.toLowerCase() === 'untitled') {
    const type = (item?.property_type || 'Property').replace(/^./, (c) => c.toUpperCase());
    title = `${type} in ${formatLocation(item)}`;
  } else {
    title = title.replace(/^\W+|\W+$/g, '');
    title = title.charAt(0).toUpperCase() + title.slice(1);
    if (title.length > 70) title = `${title.slice(0, 67).trim()}…`;
  }
  return title;
}

// Professional description preview: use the poster's text, or a concise
// generated fallback built from the listing's real details.
function formatDesc(item) {
  let d = (item?.description || '').replace(/\s+/g, ' ').trim();
  if (!d) {
    const type = shortType(item).toLowerCase();
    const location = formatLocation(item);
    const bedrooms = Number(item?.bedrooms || 0);
    const bathrooms = Number(item?.bathrooms || 0);
    const area = Number(item?.area_sqm || 0);
    const details = [];
    if (bedrooms > 0) details.push(`${bedrooms} bed${bedrooms === 1 ? '' : 's'}`);
    if (bathrooms > 0) details.push(`${bathrooms} bath${bathrooms === 1 ? '' : 's'}`);
    if (area > 0) details.push(`${area}m²`);
    d = `A ${details.length ? `${details.join(', ')} ` : ''}${type} in ${location}.`;
  }
  d = d.charAt(0).toUpperCase() + d.slice(1);
  if (d.length > 110) d = `${d.slice(0, 107).trim()}…`;
  return d;
}

const { width: SCREEN_WIDTH } = Dimensions.get('window');
// Plug-style peeking card: centre card is large, next one peeks in from the side.
const CARD_W = SCREEN_WIDTH - 72;
const GAP = 12;

// 100 Property of the Week card templates: 20 layout variants x 5 badge texts.
// Limited palette (Plug): dark brand (#111827 via theme) + one yellow accent
// (#FACC15). Layouts rotate daily + by index so cards never look identical.
const TEMPLATE_BADGES = ['SAVE', 'DEAL', 'NEW', 'VERIFIED', 'TOP'];
const TEMPLATE_LAYOUTS = [
  { badge: 'left',  tag: 'top-right', priceBold: true,  stars: 'filled', imgH: 300, radius: 20 },
  { badge: 'right', tag: 'top-left',  priceBold: true,  stars: 'filled', imgH: 320, radius: 24 },
  { badge: 'left',  tag: 'bottom',    priceBold: false, stars: 'outline', imgH: 280, radius: 16 },
  { badge: 'right', tag: 'bottom',    priceBold: true,  stars: 'outline', imgH: 310, radius: 20 },
  { badge: 'left',  tag: 'top-right', priceBold: false, stars: 'filled', imgH: 330, radius: 28 },
  { badge: 'right', tag: 'top-left',  priceBold: false, stars: 'outline', imgH: 280, radius: 14 },
  { badge: 'left',  tag: 'top-left',  priceBold: true,  stars: 'filled', imgH: 300, radius: 20 },
  { badge: 'right', tag: 'top-right', priceBold: true,  stars: 'outline', imgH: 315, radius: 22 },
  { badge: 'left',  tag: 'bottom',    priceBold: false, stars: 'filled', imgH: 290, radius: 18 },
  { badge: 'right', tag: 'bottom',    priceBold: false, stars: 'outline', imgH: 305, radius: 26 },
  { badge: 'left',  tag: 'top-left',  priceBold: true,  stars: 'outline', imgH: 340, radius: 30 },
  { badge: 'right', tag: 'top-right', priceBold: false, stars: 'filled', imgH: 270, radius: 12 },
  { badge: 'left',  tag: 'bottom',    priceBold: true,  stars: 'filled', imgH: 325, radius: 24 },
  { badge: 'right', tag: 'bottom',    priceBold: true,  stars: 'outline', imgH: 295, radius: 16 },
  { badge: 'left',  tag: 'top-right', priceBold: true,  stars: 'outline', imgH: 310, radius: 26 },
  { badge: 'right', tag: 'top-left',  priceBold: false, stars: 'filled', imgH: 335, radius: 18 },
  { badge: 'left',  tag: 'top-left',  priceBold: false, stars: 'outline', imgH: 285, radius: 22 },
  { badge: 'right', tag: 'top-right', priceBold: true,  stars: 'filled', imgH: 315, radius: 28 },
  { badge: 'left',  tag: 'bottom',    priceBold: true,  stars: 'outline', imgH: 300, radius: 14 },
  { badge: 'right', tag: 'bottom',    priceBold: false, stars: 'filled', imgH: 345, radius: 20 },
];
const CARD_TEMPLATES = [];
for (let l = 0; l < TEMPLATE_LAYOUTS.length; l++) {
  for (let a = 0; a < TEMPLATE_BADGES.length; a++) {
    CARD_TEMPLATES.push({ ...TEMPLATE_LAYOUTS[l], accent: '#FACC15', badgeWord: TEMPLATE_BADGES[a], id: l * TEMPLATE_BADGES.length + a });
  }
}
// -> 100 templates
function stableHash(value) {
  const text = String(value ?? '');
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

function templateForProperty(item, seedOffset = 0) {
  // One stable template per property: seeded by property id + day, not list position.
  // The same property therefore keeps the same style when it moves between the
  // Property of the Week carousel and the feed, while cards still look varied.
  const day = Math.floor(Date.now() / 86400000);
  const seed = stableHash(item?.id ?? item?.title ?? `${item?.city ?? ''}-${item?.suburb ?? ''}`);
  const index = (seed + day * 97 + seedOffset) % CARD_TEMPLATES.length;
  return CARD_TEMPLATES[index];
}

// Property media can be a photo or a video. Ad videos should render like
// ad photos (full-bleed autoplaying tile with the same blue Ad badge).
const VIDEO_URL_RE = /\.(mp4|mov|m4v|webm)(\?|$)/i;
function isVideoMedia(media) {
  if (!media) return false;
  const url = String(media.url || '');
  return media.alt_text === 'video' || media.alt_text === 'advert' || url.startsWith('data:video') || VIDEO_URL_RE.test(url);
}

// Video listings hide from listings entirely — they live in Community.
function hasVideoListing(item) {
  const media = Array.isArray(item?.property_images) ? item.property_images : [];
  if (media.some(isVideoMedia)) return true;
  if (item?.video_url && String(item.video_url).trim()) return true;
  return false;
}

// Grid photo collage: all posted pictures shown as a mosaic (1 big, 2–4 tiles).
const feedPhotoStyles = StyleSheet.create({
  wrap: { borderRadius: 16, overflow: 'hidden', position: 'relative', backgroundColor: '#26262B' },
  grid: { flexDirection: 'row', gap: 4 },
  col: { flex: 1, gap: 4 },
  cell: { flex: 1, overflow: 'hidden', borderRadius: 10, backgroundColor: '#26262B' },
  bigCell: { overflow: 'hidden', borderRadius: 10, backgroundColor: '#26262B' },
  img: { width: '100%', height: '100%' },
  badge: { position: 'absolute', top: 10, left: 10, backgroundColor: '#FACC15', paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999, zIndex: 3 },
  badgeRight: { left: undefined, right: 10 },
  badgeText: { color: '#111827', fontSize: 11, fontWeight: '800' },
  badgeTextWhite: { color: '#FFFFFF' },
  brandBadge: { position: 'absolute', top: 10, right: 10, backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, zIndex: 3 },
  brandBadgeTopLeft: { right: undefined, left: 10 },
  brandBadgeBottom: { top: undefined, bottom: 10 },
  brandBadgeSafe: { position: 'absolute', top: 10, right: 10, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, zIndex: 3, maxWidth: 96, alignItems: 'center' },
  brandBadgeText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
  heart: { position: 'absolute', right: 10, bottom: 10, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', zIndex: 3 },
  count: { position: 'absolute', left: 10, bottom: 10, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, zIndex: 3 },
  countText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
  moreOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center', zIndex: 2 },
  moreText: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
});

function purposeLabelOf(item) {
  const purpose = String(item?.listing_purpose || '').toLowerCase();
  if (purpose === 'sale') return 'For Sale';
  if (purpose === 'both') return 'Rent or Buy';
  if (purpose === 'advert') return null;
  if (Number(item?.sale_price_usd || 0) > 0 && Number(item?.rent_usd || 0) <= 0) return 'For Sale';
  return 'For Rent';
}

function FeedPhotos({ images, videoUrl, posterUrl, height, tpl, typeLabel, discount, isSaved, onToggleSave, onOpen, purposeLabel }) {
  const total = images.length;
  const h = height || 300;
  const shown = images.slice(0, 4);
  const extra = total > 4 ? total - 4 : 0;

  let grid;
  if (videoUrl) {
    grid = (
      <View style={{ flex: 1 }}>
        <CardVideo
          uri={videoUrl}
          fallbackUri={posterUrl}
          fit="cover"
          active
          showMute={false}
          style={StyleSheet.absoluteFill}
        />
      </View>
    );
  } else if (total === 1) {
    grid = (
      <TouchableOpacity activeOpacity={0.95} onPress={onOpen} style={{ flex: 1 }}>
        <Image source={{ uri: images[0] }} style={feedPhotoStyles.img} resizeMode="cover" />
      </TouchableOpacity>
    );
  } else if (total === 2) {
    grid = (
      <View style={feedPhotoStyles.grid}>
        {shown.map((uri, i) => (
          <TouchableOpacity key={i} activeOpacity={0.95} onPress={onOpen} style={{ flex: 1, height: h - 8 }}>
            <Image source={{ uri }} style={feedPhotoStyles.img} resizeMode="cover" />
          </TouchableOpacity>
        ))}
      </View>
    );
  } else {
    const half = (h - 4) / 2;
    grid = (
      <View style={feedPhotoStyles.grid}>
        <TouchableOpacity activeOpacity={0.95} onPress={onOpen} style={{ flex: 1.35, height: h - 8 }}>
          <Image source={{ uri: images[0] }} style={feedPhotoStyles.img} resizeMode="cover" />
        </TouchableOpacity>
        <View style={[feedPhotoStyles.col, { height: h - 8 }]}>
          {shown.slice(1).map((uri, j) => (
            <TouchableOpacity key={j} activeOpacity={0.95} onPress={onOpen} style={{ flex: 1, height: half, position: 'relative' }}>
              <Image source={{ uri }} style={feedPhotoStyles.img} resizeMode="cover" />
              {extra > 0 && j === shown.slice(1).length - 1 ? (
                <View style={feedPhotoStyles.moreOverlay}><Text style={feedPhotoStyles.moreText}>+{extra} more</Text></View>
              ) : null}
            </TouchableOpacity>
          ))}
        </View>
      </View>
    );
  }

  return (
    <View style={[feedPhotoStyles.wrap, { height: h }]}>
      {grid}
      <View style={[feedPhotoStyles.badge, { backgroundColor: discount > 0 ? tpl.accent : '#0A84FF' }]}>
        <Text style={[feedPhotoStyles.badgeText, discount > 0 ? null : feedPhotoStyles.badgeTextWhite]}>{discount > 0 ? `-${discount}%` : 'Ad'}</Text>
      </View>
      {purposeLabel ? (
        <View style={[feedPhotoStyles.count, { bottom: total > 1 ? 36 : 10 }]}>
          <Text style={feedPhotoStyles.countText}>{purposeLabel}</Text>
        </View>
      ) : null}
      <View style={feedPhotoStyles.brandBadgeSafe}>
        <Text style={feedPhotoStyles.brandBadgeText} numberOfLines={1} ellipsizeMode="tail">{typeLabel}</Text>
      </View>
      {total > 1 ? (
        <View style={[feedPhotoStyles.count, { left: undefined, right: 10 }]}><Text style={feedPhotoStyles.countText}>{total} photos</Text></View>
      ) : null}
    </View>
  );
}

// Mixed shop grid (Plug §3): two small across the top, one wide, then two
// small stacked beside one tall tile.
const CATEGORIES = [
  { id: 'apartment', name: 'Apartments', price: 'From $230/mo', img: 'https://images.unsplash.com/photo-1545324418-cc1a3fa10c00?auto=format&fit=crop&w=400&q=70' },
  { id: 'house', name: 'Houses', price: 'From $400/mo', img: 'https://images.unsplash.com/photo-1580587771525-78b9dba3b914?auto=format&fit=crop&w=400&q=70' },
  { id: 'villa', name: 'Family Homes', price: 'From $600/mo', img: 'https://images.unsplash.com/photo-1600596542815-ffad4c1539a9?auto=format&fit=crop&w=800&q=70', wide: true },
  { id: 'cottage', name: 'Cottages', price: 'From $320/mo', img: 'https://images.unsplash.com/photo-1449158743715-0a90ebb6d2d8?auto=format&fit=crop&w=400&q=70' },
  { id: 'studio', name: 'Studios', price: 'From $180/mo', img: 'https://images.unsplash.com/photo-1522708323590-d24dbb6b0267?auto=format&fit=crop&w=400&q=70' },
  { id: 'room', name: 'Rooms & Shared', price: 'From $90/mo', img: 'https://images.unsplash.com/photo-1560518883-ce09059eeffa?auto=format&fit=crop&w=800&q=70', tall: true },
];

const BEDROOM_OPTIONS = [
  { id: 'all', label: 'Any' },
  { id: '1', label: '1+' },
  { id: '2', label: '2+' },
  { id: '3', label: '3+' },
  { id: '4', label: '4+' },
  { id: '5', label: '5+' },
];

const BATHROOM_OPTIONS = [
  { id: 'all', label: 'Any' },
  { id: '1', label: '1+' },
  { id: '2', label: '2+' },
  { id: '3', label: '3+' },
  { id: '4', label: '4+' },
];

// One-tap budget ranges so users don't have to type large numbers.
// Rent presets are monthly USD; sale presets are purchase USD.
const RENT_BUDGET_PRESETS = [
  { id: 'any', label: 'Any', min: '', max: '' },
  { id: 'under200', label: 'Under $200', min: '', max: '200' },
  { id: '200-400', label: '$200–$400', min: '200', max: '400' },
  { id: '400-700', label: '$400–$700', min: '400', max: '700' },
  { id: '700+', label: '$700+', min: '700', max: '' },
];

const SALE_BUDGET_PRESETS = [
  { id: 'any', label: 'Any', min: '', max: '' },
  { id: 'under50k', label: 'Under $50k', min: '', max: '50000' },
  { id: '50k-100k', label: '$50k–$100k', min: '50000', max: '100000' },
  { id: '100k-200k', label: '$100k–$200k', min: '100000', max: '200000' },
  { id: '200k+', label: '$200k+', min: '200000', max: '' },
];

const SORT_OPTIONS = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'price_asc', label: 'Price: low to high' },
  { id: 'price_desc', label: 'Price: high to low' },
  { id: 'views', label: 'Most viewed' },
  { id: 'rating', label: 'Top rated' },
];

// Community video: cover pulled from the actual video (first-frame
// thumbnail), shown until the clip's first frame renders — then the
// clip autoplays muted + loop underneath, one at a time.
// Never a just-dark tile.
function CommunityVideo({ uri, poster, active = true }) {
  const [started, setStarted] = useState(false);
  const [thumb, setThumb] = useState(() => (uri ? videoThumbCache.get(uri) || null : null));
  useEffect(() => {
    if (!uri) return;
    const cached = videoThumbCache.get(uri);
    if (cached) { setThumb(cached); return; }
    let cancelled = false;
    (async () => {
      try {
        const { uri: t } = await VideoThumbnails.getThumbnailAsync(toPublicImageUrl(uri) || uri, { time: 500, quality: 0.7 });
        if (!cancelled && t) { videoThumbCache.set(uri, t); setThumb(t); }
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [uri]);
  const coverUri = thumb || toPublicImageUrl(poster) || poster;
  const player = useVideoPlayer(active ? uri || null : null, (p) => {
    p.loop = true;
    p.muted = true;
    p.volume = 0;
    if (active) { try { p.play(); } catch {} }
  });
  useEffect(() => {
    if (!player) return;
    try {
      if (active) {
        player.muted = true;
        player.volume = 0;
        player.play();
      } else {
        player.pause();
      }
    } catch {}
  }, [player, active]);
  return (
    <View style={StyleSheet.absoluteFill}>
      <VideoView
        player={player}
        style={StyleSheet.absoluteFill}
        contentFit="cover"
        nativeControls={false}
        fullscreenOptions={{ isFullscreenButtonHidden: true, variants: [] }}
        allowsPictureInPicture={false}
        onFirstFrameRender={() => setStarted(true)}
      />
      {!started ? (
        <Image source={{ uri: coverUri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
      ) : null}
    </View>
  );
}

export default function PlugHomeScreen() {
  const { t, dark } = useTheme();
  const styles = useMemo(() => buildStyles(t), [t]);
  const navigation = useNavigation();
  const [featured, setFeatured] = useState([]);
  const [allListings, setAllListings] = useState([]);
  const [savedIds, setSavedIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [selectedPurpose, setSelectedPurpose] = useState('all'); // rent | sale | all
  const [selectedSort, setSelectedSort] = useState('newest');
  const [sortMenuVisible, setSortMenuVisible] = useState(false);
  // "Find a place that fits" panel hides under the search-bar filter icon
  // and opens when the icon is tapped.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedBedrooms, setSelectedBedrooms] = useState('all'); // minimum bedrooms
  const [selectedBathrooms, setSelectedBathrooms] = useState('all'); // minimum bathrooms
  const [priceMin, setPriceMin] = useState('');
  const [priceMax, setPriceMax] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(12);
  const [userRole, setUserRole] = useState(null);
  const canPost = userRole !== 'tenant' && userRole !== 'mover';

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const user = await getSessionUser();
        if (!user) return;
        const { data } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle();
        if (!cancelled && data?.role) setUserRole(data.role);
      } catch (_) {}
    })();
    return () => { cancelled = true; };
  }, []);

  const fetchAll = useCallback(async () => {
    try {
      const SELECT = 'id, title, rent_usd, sale_price_usd, listing_purpose, city, suburb, address, property_type, views, created_at, owner_id, bedrooms, bathrooms, area_sqm, description, property_images(url, alt_text), owner:profiles!owner_id(first_name, last_name, business_name, avatar_url)';
      const { data } = await supabase
        .from('properties')
        .select(SELECT)
        .eq('status', 'available')
        .order('created_at', { ascending: false });
      const rows = data || [];
      // Real ratings from the reviews table (no fake 4.9).
      const rated = await attachRatings(rows);
      // The API returns featured listings first. Keep the feed itself newest-first
      // so newly approved listings appear at the top instead of below older ones.
      rated.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
      setAllListings(rated);
      // Featured carousel = every live non-advert listing plus at most three
      // paid adverts. Ordered by views and rotated daily for variety.
      const byViews = [...rated].sort((a, b) => Number(b?.views || 0) - Number(a?.views || 0));
      let adsShown = 0;
      const carouselSource = byViews.filter((p) => {
        // No video listings in the carousel — Community only.
        if (hasVideoListing(p)) return false;
        const isAd = (p.listing_purpose || '').toLowerCase() === 'advert';
        if (!isAd) return true;
        adsShown += 1;
        return adsShown <= 3;
      });
      const day = Math.floor(Date.now() / 86400000);
      const offset = carouselSource.length ? (day * 5) % carouselSource.length : 0;
      const feat = carouselSource.slice(offset).concat(carouselSource.slice(0, offset));
      setFeatured(feat);
      try { await AsyncStorage.setItem('cached_listings', JSON.stringify(rated)); } catch (_) {}
      try { await AsyncStorage.setItem('cached_featured_listings', JSON.stringify(feat)); } catch (_) {}
    } catch (e) {
      console.log('PlugHome fetch error', e?.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  // Refresh the live feed whenever the user returns to Home (e.g. after posting
  // or after an admin approves a listing) instead of relying on pull-to-refresh.
  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) {
      firstFocus.current = false;
      return;
    }
    fetchAll();
  }, [fetchAll]));

  // Double-tap Home (floating pill) → scroll straight back to the top.
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener(HOME_TOP_EVENT, () => {
      Keyboard.dismiss();
      requestAnimationFrame(() => {
        try { scrollRef.current?.scrollTo({ y: 0, animated: true }); } catch {}
      });
      lastFeedY.current = 0;
    });
    return () => { try { sub.remove(); } catch {} };
  }, []);

  const loadSaved = useCallback(async () => {
    try {
      const user = await getSessionUser();
      if (!user) return;
      const { data } = await supabase.from('saved_properties').select('property_id').eq('user_id', user.id);
      if (data) setSavedIds(data.map((r) => r.property_id));
    } catch (_) {}
  }, []);

  useFocusEffect(useCallback(() => { loadSaved(); }, [loadSaved]));

  const toggleSave = async (item) => {
    try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
    const user = await getSessionUser();
    if (!user) { Alert.alert('Login Required', 'Please log in to save properties.'); return; }
    const isSaved = savedIds.includes(item.id);
    setSavedIds((prev) => (isSaved ? prev.filter((id) => id !== item.id) : [...prev, item.id]));
    try {
      if (isSaved) {
        await supabase.from('saved_properties').delete().eq('user_id', user.id).eq('property_id', item.id);
      } else {
        await supabase.from('saved_properties').insert({ user_id: user.id, property_id: item.id });
      }
    } catch (_) {
      setSavedIds((prev) => (isSaved ? [...prev, item.id] : prev.filter((id) => id !== item.id)));
    }
  };

  const isRent = (p) => {
    const purpose = (p?.listing_purpose || '').toLowerCase();
    return purpose === 'rent' || purpose === 'both' || (!purpose && Number(p?.rent_usd) > 0) || Number(p?.rent_usd) > 0;
  };
  const isSale = (p) => {
    const purpose = (p?.listing_purpose || '').toLowerCase();
    return purpose === 'sale' || purpose === 'both' || Number(p?.sale_price_usd) > 0;
  };

  // Broad category matching: "Family Homes" = house + villa + townhouse, etc.
  const matchesCategory = (p, catId) => {
    if (catId === 'all') return true;
    const type = (p?.property_type || '').toLowerCase();
    const map = {
      house: ['house', 'villa', 'townhouse'],
      villa: ['house', 'villa', 'townhouse'],
      apartment: ['apartment', 'flat'],
      cottage: ['cottage'],
      studio: ['studio'],
      room: ['room'],
    };
    const allowed = map[catId] || [catId];
    return allowed.includes(type);
  };

  const filteredListings = useMemo(() => {
    // No video listings in the feed — they live in Community only.
    let list = allListings.filter((p) => !hasVideoListing(p));
    // Paid adverts (listing_purpose='advert') show in All — they are paid
    // placements, not rentals/sales, so they don't match rent/sale filters.
    if (selectedPurpose === 'rent') list = list.filter((p) => (p.listing_purpose || '').toLowerCase() !== 'advert' && isRent(p));
    else if (selectedPurpose === 'sale') list = list.filter((p) => (p.listing_purpose || '').toLowerCase() !== 'advert' && isSale(p));
    if (selectedCategory !== 'all') {
      list = list.filter((p) => (p.listing_purpose || '').toLowerCase() === 'advert' ? true : matchesCategory(p, selectedCategory.toLowerCase()));
    }
    if (selectedBedrooms !== 'all') {
      const minBedrooms = Number(selectedBedrooms);
      list = list.filter((p) => (p.listing_purpose || '').toLowerCase() === 'advert' || Number(p.bedrooms || 0) >= minBedrooms);
    }
    if (selectedBathrooms !== 'all') {
      const minBathrooms = Number(selectedBathrooms);
      list = list.filter((p) => (p.listing_purpose || '').toLowerCase() === 'advert' || Number(p.bathrooms || 0) >= minBathrooms);
    }
    const minPrice = Number(priceMin);
    const maxPrice = Number(priceMax);
    if ((Number.isFinite(minPrice) && minPrice > 0) || (Number.isFinite(maxPrice) && maxPrice > 0)) {
      list = list.filter((p) => {
        if ((p.listing_purpose || '').toLowerCase() === 'advert') return true;
        const rent = Number(p.rent_usd || 0);
        const sale = Number(p.sale_price_usd || 0);
        const purpose = (p.listing_purpose || '').toLowerCase();
        const price = selectedPurpose === 'rent' ? rent : selectedPurpose === 'sale' ? sale : (purpose === 'sale' && sale > 0 ? sale : (rent > 0 ? rent : sale));
        if (!price) return false;
        if (Number.isFinite(minPrice) && minPrice > 0 && price < minPrice) return false;
        if (Number.isFinite(maxPrice) && maxPrice > 0 && price > maxPrice) return false;
        return true;
      });
    }
    const raw = (searchQuery || '').trim().toLowerCase();
    if (raw) {
      const terms = raw.split(/\s+/).filter(Boolean);
      list = list.filter((p) => {
        const haystack = [p.title, p.suburb, p.city, p.property_type, p.description, p.address].filter(Boolean).join(' ').toLowerCase();
        return haystack.includes(raw) || terms.every((term) => haystack.includes(term));
      });
    }
    // Keep sponsored placements from overwhelming the organic feed.
    let adsShown = 0;
    const capped = list.filter((p) => {
      const isAd = (p.listing_purpose || '').toLowerCase() === 'advert';
      if (!isAd) return true;
      adsShown += 1;
      return adsShown <= 3;
    });

    const priceForSort = (p) => {
      const rent = Number(p.rent_usd || 0);
      const sale = Number(p.sale_price_usd || 0);
      const purpose = (p.listing_purpose || '').toLowerCase();
      if (selectedPurpose === 'rent') return rent || null;
      if (selectedPurpose === 'sale') return sale || null;
      if (purpose === 'sale' && sale > 0) return sale;
      return rent > 0 ? rent : (sale > 0 ? sale : null);
    };
    const sorted = [...capped].sort((a, b) => {
      const createdA = new Date(a.created_at || 0).getTime() || 0;
      const createdB = new Date(b.created_at || 0).getTime() || 0;
      switch (selectedSort) {
        case 'oldest':
          return createdA - createdB;
        case 'price_asc': {
          const priceA = priceForSort(a);
          const priceB = priceForSort(b);
          if (priceA == null && priceB == null) return createdB - createdA;
          if (priceA == null) return 1;
          if (priceB == null) return -1;
          return priceA - priceB || createdB - createdA;
        }
        case 'price_desc': {
          const priceA = priceForSort(a);
          const priceB = priceForSort(b);
          if (priceA == null && priceB == null) return createdB - createdA;
          if (priceA == null) return 1;
          if (priceB == null) return -1;
          return priceB - priceA || createdB - createdA;
        }
        case 'views':
          return (Number(b.views || 0) - Number(a.views || 0)) || (createdB - createdA);
        case 'rating': {
          const ratingA = Number(a.average_rating || 0);
          const ratingB = Number(b.average_rating || 0);
          if (ratingB !== ratingA) return ratingB - ratingA;
          const reviewsA = Number(a.review_count || 0);
          const reviewsB = Number(b.review_count || 0);
          if (reviewsB !== reviewsA) return reviewsB - reviewsA;
          return createdB - createdA;
        }
        case 'newest':
        default:
          return createdB - createdA;
      }
    });
    return sorted;
  }, [allListings, selectedCategory, selectedPurpose, selectedSort, selectedBedrooms, selectedBathrooms, priceMin, priceMax, searchQuery]);

  useEffect(() => { setVisibleCount(12); }, [selectedCategory, selectedPurpose, selectedSort, selectedBedrooms, selectedBathrooms, priceMin, priceMax, searchQuery, allListings.length]);

  const visibleListings = filteredListings.slice(0, visibleCount);

  // Real trust numbers from the live DB (ratings, count, cities, category prices).
  const realStats = useMemo(() => {
    const rated = allListings.filter((p) => Number(p.average_rating) > 0);
    const avg = rated.length
      ? (rated.reduce((s, p) => s + Number(p.average_rating), 0) / rated.length).toFixed(1)
      : null;
    const reviews = allListings.reduce((s, p) => s + (Number(p.review_count) || 0), 0);
    const cities = new Set(allListings.map((p) => (p.city || '').trim()).filter(Boolean));
    const minByCat = {};
    allListings.forEach((p) => {
      const cat = (p.property_type || '').toLowerCase();
      const price = Number(p.rent_usd || 0) || Number(p.sale_price_usd || 0);
      if (!price) return;
      if (!minByCat[cat] || price < minByCat[cat]) minByCat[cat] = price;
    });
    return { avg, reviews, cities: cities.size, minByCat, total: allListings.length };
  }, [allListings]);

  const fromPrice = (catId) => {
    const aliases = {
      house: ['house', 'villa', 'townhouse'], villa: ['house', 'villa', 'townhouse'],
      apartment: ['apartment', 'flat'], cottage: ['cottage'], studio: ['studio'], room: ['room'],
    }[catId] || [catId];
    const vals = aliases.map((a) => realStats.minByCat[a]).filter(Boolean);
    return vals.length ? `From $${Math.min(...vals).toLocaleString()}/mo` : 'Browse';
  };

  const loadMore = () => {
    setVisibleCount((c) => (filteredListings.length > c ? Math.min(c + 12, filteredListings.length) : c));
  };

  // Real prices from the DB + cut (was) price for every property.
  // Discount % varies per property (8–25%) — never the same on all.
  const getPrices = (item) => {
    const isAdvert = (item?.listing_purpose || '').toLowerCase() === 'advert';
    if (isAdvert) return { real: 'Sponsored', cut: null, discount: 0, savings: null, both: null, isAdvert: true };
    const rent = Number(item?.rent_usd || 0);
    const sale = Number(item?.sale_price_usd || 0);
    const isSale = item?.listing_purpose === 'sale' && sale > 0;
    const base = isSale ? sale : (rent > 0 ? rent : sale);
    if (!base) return { real: 'Price on request', cut: null, discount: 0, savings: null, both: null };
    let h = 0;
    const sid = String(item?.id || item?.title || '');
    for (let i = 0; i < sid.length; i++) h = (h * 31 + sid.charCodeAt(i)) >>> 0;
    const discount = 8 + (h % 18); // 8–25%
    const cut = Math.round(base / (1 - discount / 100));
    const savings = cut - base;
    const suffix = rent > 0 && !isSale ? '/mo' : '';
    const both = (rent > 0 && sale > 0)
      ? `Rent $${rent.toLocaleString()}/mo · Buy $${sale.toLocaleString()}`
      : null;
    return {
      real: `$${base.toLocaleString()}${suffix}`,
      cut: `$${cut.toLocaleString()}${suffix}`,
      discount,
      savings: `$${savings.toLocaleString()} off`,
      both,
    };
  };
  const priceOf = (item) => getPrices(item).real;
  const oldPriceOf = (item) => getPrices(item).cut;

  const getRating = (item) => {
    const avg = Number(item?.average_rating) || 0;
    const count = Number(item?.review_count) || 0;
    return { avg: avg > 0 ? avg.toFixed(1) : null, count };
  };
  const LISTING_FALLBACK_IMG = 'https://images.unsplash.com/photo-1600596542815-ffad4c1539a9?auto=format&fit=crop&w=800&q=70';
  // Poster-only image — never a video URL (videos live in Community).
  const posterOf = (item) => {
    const media = Array.isArray(item?.property_images) ? item.property_images : [];
    const photo = media.find((im) => !isVideoMedia(im))?.url;
    return photo || LISTING_FALLBACK_IMG;
  };
  const imgOf = (item) => posterOf(item);
  const imagesOf = (item) => {
    const media = Array.isArray(item?.property_images) ? item.property_images : [];
    const photos = media.filter((im) => !isVideoMedia(im)).map((im) => im?.url).filter(Boolean);
    return photos.length ? photos : [LISTING_FALLBACK_IMG];
  };
  const mediaOf = (item) => {
    const media = Array.isArray(item?.property_images) ? item.property_images : [];
    const video = media.find(isVideoMedia);
    const photos = media.filter((im) => !isVideoMedia(im)).map((im) => im?.url).filter(Boolean);
    return {
      images: photos.length ? photos : (video ? [] : ['https://images.unsplash.com/photo-1600596542815-ffad4c1539a9?auto=format&fit=crop&w=800&q=70']),
      videoUrl: video?.url || null,
      posterUrl: photos[0] || null,
    };
  };

  const openDetail = (item) => {
    try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
    navigation.navigate('Detail', { item });
  };

  const bestLiveForTypes = (types) => {
    const candidates = allListings.filter((p) => {
      const isAd = (p.listing_purpose || '').toLowerCase() === 'advert';
      return !isAd && types.includes((p.property_type || '').toLowerCase());
    });
    if (!candidates.length) return null;
    return candidates.sort((a, b) => {
      const viewsDiff = Number(b.views || 0) - Number(a.views || 0);
      if (viewsDiff) return viewsDiff;
      return new Date(b.created_at || 0) - new Date(a.created_at || 0);
    })[0];
  };

  const liveListingForCategory = (catId) => {
    const priorities = {
      house: ['house', 'villa', 'townhouse'],
      villa: ['villa', 'house', 'townhouse'],
      apartment: ['apartment', 'flat'],
      cottage: ['cottage'],
      studio: ['studio'],
      room: ['room'],
    };
    for (const type of priorities[catId] || [catId]) {
      const found = bestLiveForTypes([type]);
      if (found) return found;
    }
    return null;
  };

  const scrollRef = useRef(null);
  const feedY = useRef(0);
  // (filterPanelY removed — filter now pops as an independent bottom sheet)
  const lastFeedY = useRef(0);
  const featuredRef = useRef(null);
  const lastCarouselTouch = useRef(0);
  // Auto-slide the Property of the Week carousel every ~2s (loops).
  useEffect(() => {
    if (featured.length < 2) return;
    const timer = setInterval(() => {
      if (Date.now() - lastCarouselTouch.current < 3000) return; // let user swipe
      setActiveIndex((prev) => {
        const next = (prev + 1) % featured.length;
        requestAnimationFrame(() => {
          try { featuredRef.current?.scrollToIndex({ index: next, animated: true }); } catch {}
        });
        return next;
      });
    }, 2000);
    return () => clearInterval(timer);
  }, [featured.length]);
  const heroListing = featured.find((p) => (p.listing_purpose || '').toLowerCase() !== 'advert') || null;
  const heroImage = heroListing
    ? imgOf(heroListing)
    : 'https://images.unsplash.com/photo-1600585154340-be6161a56a0c?auto=format&fit=crop&w=800&q=70';
  const heroLocation = heroListing ? formatLocation(heroListing) : 'Location not provided';

  // Stay on this (Plug) home — never jump to the old Browse home.
  const goToFeed = (clearSearch = false) => {
    try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
    setSelectedCategory('all');
    setSelectedPurpose('all');
    if (clearSearch) setSearchQuery('');
    requestAnimationFrame(() => {
      try { scrollRef.current?.scrollTo({ y: feedY.current || 0, animated: true }); } catch {}
    });
  };

  const showMatchingHomes = () => {
    try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
    // Min > Max is almost always a typo — swap instead of showing nothing.
    if (budgetInvalid) {
      const tmp = priceMin;
      setPriceMin(priceMax);
      setPriceMax(tmp);
    }
    requestAnimationFrame(() => {
      try { scrollRef.current?.scrollTo({ y: feedY.current || 0, animated: true }); } catch {}
    });
  };

  // Search-bar filter icon: pops the "Find a place that fits" sheet up
  // from the bottom independently (like the old search filter) — it
  // never lives inline in the Home feed.
  const openFilters = () => {
    try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
    setFiltersOpen(true);
  };

  const selectedSortLabel = SORT_OPTIONS.find((opt) => opt.id === selectedSort)?.label || 'Newest first';

  // --- Find-a-place filter panel helpers ---
  const budgetPresets = selectedPurpose === 'rent' ? RENT_BUDGET_PRESETS
    : selectedPurpose === 'sale' ? SALE_BUDGET_PRESETS
    : [];
  const budgetInvalid = Number(priceMin) > 0 && Number(priceMax) > 0 && Number(priceMin) > Number(priceMax);

  // Panel dropdowns ("just dropdowns instead" of chip rows): one shared
  // bottom-sheet menu, same pattern as the feed Sort dropdown.
  const [filterMenu, setFilterMenu] = useState(null);
  const FILTER_MENUS = {
    purpose: {
      title: 'Rent or Buy',
      options: [
        { id: 'all', label: 'All' },
        { id: 'rent', label: 'Rent' },
        { id: 'sale', label: 'Buy' },
      ],
      value: selectedPurpose,
      set: setSelectedPurpose,
    },
    category: {
      title: 'Property type',
      options: [
        { id: 'all', label: 'All types' },
        ...CATEGORIES.map((c) => ({ id: c.id, label: c.name })),
      ],
      value: selectedCategory,
      set: setSelectedCategory,
    },
    bedrooms: {
      title: 'Rooms',
      options: BEDROOM_OPTIONS.map((o) => ({ id: o.id, label: o.id === 'all' ? 'Any' : `${o.id}+ rooms` })),
      value: selectedBedrooms,
      set: setSelectedBedrooms,
    },
    bathrooms: {
      title: 'Bathrooms',
      options: BATHROOM_OPTIONS.map((o) => ({ id: o.id, label: o.id === 'all' ? 'Any' : `${o.id}+ baths` })),
      value: selectedBathrooms,
      set: setSelectedBathrooms,
    },
  };
  const filterFieldLabel = (key) => {
    const menu = FILTER_MENUS[key];
    return menu.options.find((o) => o.id === menu.value)?.label || menu.options[0].label;
  };

  // Removable chips for the panel's active-filter row.
  const activeFilters = [
    ...(selectedPurpose !== 'all'
      ? [{ key: 'purpose', label: selectedPurpose === 'rent' ? 'Rent' : 'Buy', clear: () => setSelectedPurpose('all') }]
      : []),
    ...(selectedCategory !== 'all'
      ? [{ key: 'category', label: CATEGORIES.find((c) => c.id === selectedCategory)?.name || selectedCategory, clear: () => setSelectedCategory('all') }]
      : []),
    ...(selectedBedrooms !== 'all'
      ? [{ key: 'bedrooms', label: `${selectedBedrooms}+ rooms`, clear: () => setSelectedBedrooms('all') }]
      : []),
    ...(selectedBathrooms !== 'all'
      ? [{ key: 'bathrooms', label: `${selectedBathrooms}+ baths`, clear: () => setSelectedBathrooms('all') }]
      : []),
    ...((priceMin || priceMax)
      ? [{ key: 'budget', label: `$${priceMin || '0'}–$${priceMax || '∞'}`, clear: () => { setPriceMin(''); setPriceMax(''); } }]
      : []),
    ...(searchQuery
      ? [{ key: 'search', label: `"${searchQuery}"`, clear: () => setSearchQuery('') }]
      : []),
  ];

  const resetAllFilters = () => {
    try { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); } catch {}
    setSelectedCategory('all');
    setSelectedPurpose('all');
    setSelectedBedrooms('all');
    setSelectedBathrooms('all');
    setPriceMin('');
    setPriceMax('');
    setSearchQuery('');
  };

  const matchCount = loading ? null : filteredListings.length;

  // Community = real posted video listings first (autoplay muted, one at
  // a time), shuffled, with the sample stories as fallback when nobody
  // has posted a video yet.
  const [commActive, setCommActive] = useState(0);
  const shuffleArr = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const communityVideos = useMemo(() => {
    const userVids = shuffleArr(allListings
      .filter((p) => {
        const media = Array.isArray(p?.property_images) ? p.property_images : [];
        return media.some(isVideoMedia);
      })
      .map((p) => {
        const m = mediaOf(p);
        const owner = Array.isArray(p.owner) ? p.owner[0] : p.owner;
        const agent = owner?.business_name || `${owner?.first_name || ''} ${owner?.last_name || ''}`.trim() || 'Hlala Link';
        const rawImg = m.posterUrl || m.images[0] || 'https://images.unsplash.com/photo-1600596542815-ffad4c1539a9?auto=format&fit=crop&w=500&q=70';
        return {
          id: String(p.id),
          cap: formatHeadline(p),
          label: agent,
          time: formatLocation(p),
          img: toPublicImageUrl(rawImg) || rawImg,
          video: toPublicImageUrl(m.videoUrl) || m.videoUrl,
          item: p,
        };
      })
      .filter((s) => s.video && s.img));
    if (userVids.length) return userVids;
    // Poster-only fallbacks (the old gtv-videos-bucket samples are blocked).
    return [
      { id: 's1', cap: 'Moving day', label: 'Tenant story', time: '0:42', img: 'https://images.unsplash.com/photo-1600596542815-ffad4c1539a9?auto=format&fit=crop&w=500&q=70', video: null, item: null },
      { id: 's2', cap: 'Finding a home', label: 'Rental guide', time: '1:08', img: 'https://images.unsplash.com/photo-1580587771525-78b9dba3b914?auto=format&fit=crop&w=500&q=70', video: null, item: null },
      { id: 's3', cap: 'Landlord tips', label: 'Owner advice', time: '0:36', img: 'https://images.unsplash.com/photo-1522708323590-d24dbb6b0267?auto=format&fit=crop&w=500&q=70', video: null, item: null },
      { id: 's4', cap: 'Exploring the city', label: 'Area guide', time: '1:20', img: 'https://images.unsplash.com/photo-1560518883-ce09059eeffa?auto=format&fit=crop&w=500&q=70', video: null, item: null },
    ];
  }, [allListings]);

  return (
    <View style={[styles.container, { backgroundColor: t.bg }]}>
      <StatusBar barStyle={t.statusBar} backgroundColor={t.bg} />
      {/* Fixed header — always visible (like the original Home header) */}
      <View style={styles.topbar}>
        <TouchableOpacity style={styles.locBox} onPress={() => goToFeed(true)}>
          <View style={styles.locIconBox}><Ionicons name="map" size={20} color={t.text} /></View>
          <View style={{ marginLeft: 8, flexShrink: 1 }}>
            <Text style={styles.locLabel}>Location</Text>
            <Text style={[styles.locText, { color: t.text }]} numberOfLines={1}>All locations</Text>
          </View>
          <Ionicons name="chevron-down" size={14} color={t.sub} style={{ marginLeft: 4 }} />
        </TouchableOpacity>
        <View style={styles.actions}>
          <TouchableOpacity style={styles.iconBtn} onPress={() => navigation.navigate('UserList')}><Ionicons name="paper-plane" size={20} color={t.text} /></TouchableOpacity>
          <TouchableOpacity style={styles.iconBtn} onPress={() => navigation.navigate('Notifications')}><Ionicons name="notifications" size={20} color={t.text} /></TouchableOpacity>
        </View>
      </View>

      {/* Search — pinned under the header, always visible */}
      <View style={[styles.searchBar, { backgroundColor: t.input, borderColor: t.hairline }]}>
        <Ionicons name="search" size={20} color={t.text} />
        <TextInput
          placeholder="Search the marketplace..."
          placeholderTextColor={t.sub}
          value={searchQuery}
          onChangeText={setSearchQuery}
          onSubmitEditing={() => goToFeed()}
          returnKeyType="search"
          autoCorrect={false}
          style={[styles.searchInput, { color: t.text }]}
        />
        {searchQuery.length > 0 ? (
          <TouchableOpacity onPress={() => setSearchQuery('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Ionicons name="close-circle" size={20} color={t.sub} />
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          onPress={openFilters}
          activeOpacity={0.7}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Filters — find a place that fits"
          accessibilityState={{ expanded: filtersOpen }}
          style={[styles.filterIconBtn, filtersOpen && { backgroundColor: t.text }]}
        >
          <Ionicons name="filter" size={20} color={filtersOpen ? t.bg : t.text} />
          {activeFilters.length > 0 ? <View style={styles.filterDot} /> : null}
        </TouchableOpacity>
        <TouchableOpacity style={[styles.searchBtn, { backgroundColor: t.text }]} activeOpacity={0.85} onPress={() => goToFeed()}>
          <Ionicons name="search" size={18} color={t.bg} />
        </TouchableOpacity>
      </View>

      <ScrollView
        ref={scrollRef}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 110 }}
        onScroll={(e) => {
          const y = e.nativeEvent.contentOffset.y;
          const dy = y - lastFeedY.current;
          lastFeedY.current = y;
          // Hide/show the floating pill (same signal the old feed used)
          if (Math.abs(dy) > 2) emitFeedScroll(dy);
          const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
          if (layoutMeasurement.height + contentOffset.y > contentSize.height - 400) loadMore();
        }}
        scrollEventThrottle={16}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchAll(); }} tintColor={t.text} colors={['#0A84FF']} progressBackgroundColor={t.card} />}
      >

        {/* Move-in offer banner */}
        <View style={styles.hero}>
          <View style={styles.heroInner}>
            <View style={styles.heroMedia}>
              <Image source={{ uri: heroImage }} style={styles.heroImg} resizeMode="cover" />
              <LinearGradient
                pointerEvents="none"
                colors={['rgba(0,0,0,0.02)', 'rgba(0,0,0,0.18)', 'rgba(0,0,0,0.82)']}
                locations={[0, 0.45, 1]}
                style={StyleSheet.absoluteFill}
              />
              <View style={styles.heroOfferBadge}><Text style={styles.heroOfferBadgeText}>15% OFF</Text></View>
              <View style={styles.heroMediaCaption}>
                <Ionicons name="location" size={12} color="#FFFFFF" />
                <Text style={styles.heroMediaCaptionText} numberOfLines={1}>{heroLocation}</Text>
              </View>
            </View>
            <View style={styles.heroTextCol}>
              <View style={styles.tag}><Text style={styles.tagText}>MOVE-IN OFFER</Text></View>
              <Text style={styles.heroTitle}>Up to 15% off</Text>
              <Text style={styles.heroSub}>Save on your first month at selected verified homes.</Text>
              <View style={styles.heroPoints}>
                <View style={styles.heroPoint}><Ionicons name="checkmark-circle" size={14} color="#FACC15" /><Text style={[styles.heroPointText, { color: t.sub }]}>Verified owners</Text></View>
                <View style={styles.heroPoint}><Ionicons name="cash" size={14} color="#FACC15" /><Text style={[styles.heroPointText, { color: t.sub }]}>No hidden fees</Text></View>
                <View style={styles.heroPoint}><Ionicons name="calendar" size={14} color="#FACC15" /><Text style={[styles.heroPointText, { color: t.sub }]}>Easy move-in</Text></View>
              </View>
              <Text style={[styles.heroFinePrint, { color: t.sub }]}>Selected homes only. Terms apply.</Text>
            </View>
          </View>
          <TouchableOpacity style={styles.heroBtn} activeOpacity={0.85} onPress={() => goToFeed(true)}>
            <Text style={styles.heroBtnText}>Find a verified home</Text>
            <Ionicons name="arrow-forward" size={16} color="#111827" />
          </TouchableOpacity>
        </View>

        {/* Property of the Week — premium carousel */}
        <View style={styles.section}>
          <Text style={styles.overline}>WHAT'S NEW</Text>
          <Text style={[styles.h2, { color: t.text }]}>Property of the Week</Text>
        </View>
        {loading ? (
          <ActivityIndicator style={{ marginVertical: 24 }} color={dark ? '#FFFFFF' : '#111827'} />
        ) : featured.length === 0 ? (
          <TouchableOpacity style={styles.emptyCard} activeOpacity={0.85} onPress={goToFeed}>
            <Ionicons name="search" size={28} color={t.sub} />
            <Text style={[styles.emptyTitle, { color: t.text }]}>No listings yet in your area</Text>
            <Text style={[styles.emptySub, { color: t.sub }]}>Browse all properties or be the first to post one.</Text>
          </TouchableOpacity>
        ) : (
          <>
            <FlatList
              ref={featuredRef}
              data={featured}
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              keyExtractor={(item) => String(item.id)}
              onScrollBeginDrag={() => { lastCarouselTouch.current = Date.now(); }}
              onScrollToIndexFailed={(info) => {
                setTimeout(() => {
                  try { featuredRef.current?.scrollToIndex({ index: Math.min(info.index, featured.length - 1), animated: false }); } catch {}
                }, 300);
              }}
              onMomentumScrollEnd={(e) => {
                lastCarouselTouch.current = Date.now();
                setActiveIndex(Math.round(e.nativeEvent.contentOffset.x / (CARD_W + GAP)));
              }}
              contentContainerStyle={{ paddingHorizontal: 18 }}
              renderItem={({ item }) => {
                const tpl = templateForProperty(item);
                const prices = getPrices(item);
                const isAdvert = !!prices.isAdvert;
                const itemMedia = mediaOf(item);
                const rating = getRating(item);
                return (
                  <TouchableOpacity style={[styles.potwCard, { width: CARD_W, backgroundColor: t.card, marginRight: GAP }, isAdvert && styles.advertCard]} activeOpacity={0.94} onPress={() => openDetail(item)}>
                    <View style={[styles.potwImgWrap, { height: 300 }]}>
                      {/* Videos live in Community only — listings show the poster/photo. */}
                      <Image source={{ uri: posterOf(item) }} style={styles.cardImg} resizeMode="cover" />
                      <LinearGradient
                        pointerEvents="none"
                        colors={['rgba(0,0,0,0.05)', 'rgba(0,0,0,0.15)', 'rgba(0,0,0,0.82)']}
                        locations={[0, 0.45, 1]}
                        style={StyleSheet.absoluteFill}
                      />
                      <View style={styles.potwTopRow}>
                        <View style={[styles.badge, styles.badgeInline, { backgroundColor: prices.discount > 0 ? '#FACC15' : '#0A84FF' }]}>
                          <Text style={[styles.badgeText, prices.discount > 0 ? null : { color: '#FFFFFF' }]} numberOfLines={1}>{prices.discount > 0 ? `${tpl.badgeWord || 'TOP'} · -${prices.discount}%` : 'AD · SPONSORED'}</Text>
                        </View>
                        <View style={{ flexDirection: 'row', gap: 6 }}>
                          <View style={styles.brandBadgeStatic}>
                            <Text style={styles.brandBadgeText} numberOfLines={1} ellipsizeMode="tail">{shortType(item)}</Text>
                          </View>
                          {isAdvert ? null : (
                            <View style={styles.brandBadgeStatic}>
                              <Text style={styles.brandBadgeText} numberOfLines={1} ellipsizeMode="tail">{purposeLabelOf(item)}</Text>
                            </View>
                          )}
                        </View>
                      </View>
                      <View style={styles.potwOnImage}>
                        <Text style={styles.potwTitle} numberOfLines={2}>{formatHeadline(item)}</Text>
                        <View style={styles.potwLocRow}>
                          <Ionicons name="location" size={12} color="rgba(255,255,255,0.9)" />
                          <Text style={styles.potwLoc} numberOfLines={1}>{formatLocation(item)}</Text>
                          {isAdvert ? null : (
                            <View style={styles.potwChip}>
                              <Ionicons name="eye" size={11} color="#FFFFFF" />
                              <Text style={styles.potwChipText}>{item.views || 0}</Text>
                            </View>
                          )}
                        </View>
                      </View>
                    </View>
                    <View style={styles.potwBody}>
                      {isAdvert ? (
                        <View style={styles.advertMeta}>
                          <View style={styles.advertPill}><Text style={styles.advertPillText}>Ad</Text></View>
                          <Text style={[styles.advertHint, { color: t.sub }]}>Sponsored</Text>
                        </View>
                      ) : (
                        <>
                          {formatDesc(item) ? (
                            <Text style={[styles.cardDesc, { color: t.sub }]} numberOfLines={2}>{formatDesc(item)}</Text>
                          ) : null}
                          <View style={styles.feedMetaRow}>
                            <View style={styles.feedMeta}>
                              <Ionicons name="bed" size={13} color={t.sub} />
                              <Text style={[styles.feedMetaText, { color: t.sub }]}>{item.bedrooms || 0} bd</Text>
                            </View>
                            <View style={styles.feedMeta}>
                              <Ionicons name="water" size={13} color={t.sub} />
                              <Text style={[styles.feedMetaText, { color: t.sub }]}>{item.bathrooms || 0} ba</Text>
                            </View>
                            <View style={[styles.ratingRow, { marginTop: 0, marginLeft: 'auto' }]}>
                              <Ionicons name={tpl.stars === 'filled' ? 'star' : 'star'} size={12} color="#FACC15" />
                              <Text style={[styles.ratingText, { color: t.sub }]}>
                                {rating.avg ? `${rating.avg} (${rating.count})` : 'New'}
                              </Text>
                            </View>
                          </View>
                          <View style={styles.potwPriceRow}>
                            <Text style={[styles.price, { color: t.text, fontSize: 24 }]}>{prices.real}</Text>
                            {prices.cut ? <Text style={[styles.oldPrice, { color: t.sub, fontSize: 15 }]}>{prices.cut}</Text> : null}
                            {prices.savings ? <Text style={styles.potwSavings}>Save {prices.savings}</Text> : null}
                          </View>
                          {prices.both ? <Text style={[styles.bothPrices, { color: t.sub }]}>{prices.both}</Text> : null}
                          <View style={[styles.potwBtn, { backgroundColor: t.text }]}>
                            <Text style={[styles.potwBtnText, { color: t.bg }]}>View property</Text>
                            <Ionicons name="arrow-forward" size={15} color={t.bg} />
                          </View>
                        </>
                      )}
                    </View>
                  </TouchableOpacity>
                );
              }}
            />
          </>
        )}

        {/* Main button — Plug §1 (stays on this home, scrolls to the feed) */}
        <TouchableOpacity style={[styles.mainBtn, { backgroundColor: t.text }]} activeOpacity={0.85} onPress={() => goToFeed(true)}>
          <Text style={[styles.mainBtnText, { color: t.bg }]}>Browse All Properties →</Text>
        </TouchableOpacity>

        {/* List Your Property — Plug §2 (landlords & agents only) */}
        {canPost ? (
          <>
            <View style={styles.section}>
              <Text style={styles.overline}>FOR LANDLORDS & AGENTS</Text>
              <Text style={[styles.h2, { color: t.text }]}>List your property</Text>
              <Text style={styles.desc}>Reach thousands of tenants in minutes. No hidden fees, no middlemen.</Text>
              <View style={styles.sellGrid}>
                <View style={[styles.sellBig, { backgroundColor: t.text }]}>
                  <View>
                    <Text style={[styles.sellBigTitle, { color: t.bg }]}>What's your property worth?</Text>
                    <Text style={[styles.sellBigSub, { color: t.bg, opacity: 0.85 }]}>Get a free rental estimate based on your suburb, size and amenities.</Text>
                  </View>
                  <TouchableOpacity style={styles.sellBtn} activeOpacity={0.85} onPress={() => navigation.navigate('AddListing')}><Text style={styles.sellBtnText}>Get my estimate</Text></TouchableOpacity>
                </View>
                <View style={[styles.sellSmall, { backgroundColor: t.card }]}>
                  <Text style={[styles.sellSmallTitle, { color: t.text }]}>List it free</Text>
                  <Text style={[styles.sellSmallSub, { color: t.sub }]}>Add photos, price and details. Live after a quick review.</Text>
                </View>
                <View style={[styles.sellSmall, { backgroundColor: t.card }]}>
                  <Text style={[styles.sellSmallTitle, { color: t.text }]}>Get paid after inspection</Text>
                  <Text style={[styles.sellSmallSub, { color: t.sub }]}>Chat directly with verified applicants and close deals.</Text>
                </View>
              </View>
            </View>
            <TouchableOpacity style={[styles.strip, { backgroundColor: t.card }]} activeOpacity={0.85} onPress={() => goToFeed(true)}>
              <View style={styles.stripLeft}>
                <View style={[styles.ico, { backgroundColor: t.input }]}><Ionicons name="home" size={20} color={t.text} /></View>
                <View>
                  <Text style={[styles.stripTitle, { color: t.text }]}>Not just houses</Text>
                  <Text style={[styles.stripSub, { color: t.sub }]}>Apartments, cottages, studios, rooms & more</Text>
                </View>
              </View>
              <Ionicons name="arrow-forward" size={20} color={t.text} />
            </TouchableOpacity>
          </>
        ) : null}

        {/* "Find a place that fits" is an independent bottom sheet —
            popped up from the bottom like the old search filter, never
            inline in the Home feed. The filter dropdown sheet below is
            rendered as a top-level sibling so it stacks above this one. */}
        <Modal visible={filtersOpen} transparent animationType="slide" onRequestClose={() => setFiltersOpen(false)}>
          <Pressable style={styles.filterSheetOverlay} onPress={() => setFiltersOpen(false)}>
            <Pressable style={[styles.filterSheet, { backgroundColor: t.card }]} onPress={(e) => e.stopPropagation()}>
              <View style={[styles.sheetHandle, { backgroundColor: t.hairline }]} />
              <View style={styles.filterSheetHeader}>
                <View>
                  <Text style={[styles.overline, { marginBottom: 2 }]}>SEARCH</Text>
                  <Text style={[styles.h2, { color: t.text, fontSize: 20 }]}>Find a place that fits</Text>
                </View>
                <TouchableOpacity onPress={() => setFiltersOpen(false)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Close filters">
                  <Ionicons name="close" size={22} color={t.sub} />
                </TouchableOpacity>
              </View>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, marginBottom: 14 }}>
                {[{ id: 'all', label: 'All' }, { id: 'rent', label: 'Rent' }, { id: 'sale', label: 'Buy' }].map((opt) => {
                  const active = selectedPurpose === opt.id;
                  return (
                    <TouchableOpacity
                      key={opt.id}
                      style={[styles.purposeChip, { backgroundColor: active ? t.text : t.input, flex: 1 }]}
                      activeOpacity={0.85}
                      onPress={() => setSelectedPurpose(opt.id)}
                    >
                      <Text style={[styles.purposeChipText, { color: active ? t.bg : t.sub, textAlign: 'center' }]}>{opt.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 8 }}>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {[
              { key: 'category', label: 'Property type' },
              { key: 'bedrooms', label: 'How many rooms?' },
              { key: 'bathrooms', label: 'Bathrooms' },
            ].map((field) => {
              const isSet = FILTER_MENUS[field.key].value !== 'all';
              return (
                <View key={field.key} style={{ flex: 1, minWidth: '45%' }}>
                  <Text style={[styles.searchLabel, { color: t.text }]}>{field.label}</Text>
                  <TouchableOpacity
                    style={[
                      styles.filterDropdown,
                      { backgroundColor: isSet ? t.text : t.input },
                    ]}
                    activeOpacity={0.85}
                    onPress={() => setFilterMenu(field.key)}
                    accessibilityRole="button"
                    accessibilityLabel={`${field.label}: ${filterFieldLabel(field.key)}`}
                  >
                    <Text style={[styles.filterDropdownText, { color: isSet ? t.bg : t.text }]} numberOfLines={1}>
                      {filterFieldLabel(field.key)}
                    </Text>
                    <Ionicons name="chevron-down" size={16} color={isSet ? t.bg : t.sub} />
                  </TouchableOpacity>
                </View>
              );
            })}
            </View>

            <View style={{ marginTop: 14 }}>
              <Text style={[styles.searchLabel, { color: t.text }]}>Budget</Text>
              <View style={styles.budgetRow}>
                <View style={[styles.budgetInput, { backgroundColor: t.input }]}>
                  <Text style={[styles.budgetPrefix, { color: t.sub }]}>$</Text>
                  <TextInput
                    value={priceMin}
                    onChangeText={(v) => setPriceMin(v.replace(/[^0-9]/g, ''))}
                    placeholder="Min"
                    placeholderTextColor={t.sub}
                    keyboardType="numeric"
                    returnKeyType="next"
                    onSubmitEditing={() => showMatchingHomes()}
                    style={[styles.budgetText, { color: t.text }]}
                  />
                </View>
                <View style={[styles.budgetInput, { backgroundColor: t.input }]}>
                  <Text style={[styles.budgetPrefix, { color: t.sub }]}>$</Text>
                  <TextInput
                    value={priceMax}
                    onChangeText={(v) => setPriceMax(v.replace(/[^0-9]/g, ''))}
                    placeholder="Max"
                    placeholderTextColor={t.sub}
                    keyboardType="numeric"
                    returnKeyType="search"
                    onSubmitEditing={() => showMatchingHomes()}
                    style={[styles.budgetText, { color: t.text }]}
                  />
                </View>
              </View>
              {budgetInvalid ? (
                <Text style={{ color: '#dc2626', fontSize: 12, fontWeight: '600', marginTop: 6 }}>
                  Min is higher than Max — we’ll swap them when you search.
                </Text>
              ) : null}
            </View>

            <View style={[styles.searchActions, { flexDirection: 'row', gap: 10, marginTop: 18 }]}>
              <TouchableOpacity
                style={[styles.showMatchesBtn, { flex: 1, justifyContent: 'center', alignSelf: 'stretch', opacity: matchCount === 0 ? 0.5 : 1 }]}
                activeOpacity={0.85}
                disabled={matchCount === 0}
                onPress={showMatchingHomes}
              >
                <Text style={[styles.showMatchesText, { textAlign: 'center' }]}>
                  {matchCount === 0 ? 'No matching homes' : 'Show matching homes'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.resetSearchBtn, { flex: 1, justifyContent: 'center', alignSelf: 'stretch' }]}
                activeOpacity={0.85}
                onPress={resetAllFilters}
              >
                <Text style={[styles.resetSearchText, { textAlign: 'center' }]}>Clear filters</Text>
              </TouchableOpacity>
            </View>
              </ScrollView>
            </Pressable>
          </Pressable>
        </Modal>

        {/* Shared filter dropdown sheet (same pattern as the Sort menu) */}
        <Modal visible={!!filterMenu} transparent animationType="fade" onRequestClose={() => setFilterMenu(null)}>
          <Pressable style={styles.sortModalOverlay} onPress={() => setFilterMenu(null)}>
            <Pressable
              style={[styles.sortDropdownPanel, { backgroundColor: t.card }]}
              onPress={(e) => e.stopPropagation()}
            >
              <Text style={[styles.sortPanelTitle, { color: t.text }]}>
                {filterMenu ? FILTER_MENUS[filterMenu].title : 'Filter'}
              </Text>
              {filterMenu ? FILTER_MENUS[filterMenu].options.map((opt) => {
                const active = FILTER_MENUS[filterMenu].value === opt.id;
                return (
                  <TouchableOpacity
                    key={opt.id}
                    style={[styles.sortOption, { backgroundColor: active ? '#FACC15' : 'transparent' }]}
                    activeOpacity={0.85}
                    onPress={() => {
                      FILTER_MENUS[filterMenu].set(opt.id);
                      setFilterMenu(null);
                    }}
                  >
                    <Text style={[styles.sortOptionText, { color: active ? '#111827' : t.text }]}>{opt.label}</Text>
                    {active ? <Ionicons name="checkmark" size={17} color="#111827" /> : null}
                  </TouchableOpacity>
                );
              }) : null}
            </Pressable>
          </Pressable>
        </Modal>

        {/* Community — stories and member highlights (also pinned above
            the Inbox list in the Messages screen) */}
        <View style={styles.section}>
          <Text style={styles.overline}>COMMUNITY</Text>
          <Text style={[styles.h2, { color: t.text }]}>Real homes. Real people.</Text>
          <Text style={styles.desc}>Real tenants, landlords and local stories from everywhere.</Text>
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 18, gap: 10 }}
          onScroll={(e) => {
            const next = Math.round(e.nativeEvent.contentOffset.x / (212 + 10));
            const clamped = Math.max(0, Math.min(next, communityVideos.length - 1));
            setCommActive((prev) => (prev === clamped ? prev : clamped));
          }}
          scrollEventThrottle={16}
        >
          {communityVideos.map((story, i) => (
            <TouchableOpacity key={`${story.cap}-${i}`} style={styles.commStory} activeOpacity={0.95} onPress={() => { setCommActive(i); if (story.item) openDetail(story.item); }}>
              {story.video ? (
                <CommunityVideo uri={story.video} poster={story.img} active={i === commActive} />
              ) : (
                <Image source={{ uri: toPublicImageUrl(story.img) || story.img }} style={StyleSheet.absoluteFill} resizeMode="cover" />
              )}
              <LinearGradient
                pointerEvents="none"
                colors={['rgba(0,0,0,0.04)', 'rgba(0,0,0,0.16)', 'rgba(0,0,0,0.55)']}
                locations={[0, 0.52, 1]}
                style={StyleSheet.absoluteFill}
              />
              <View style={styles.commStoryTop}>
                <View style={styles.commPlay}><Ionicons name="play" size={16} color="#111827" /></View>
                <Text style={styles.commDuration}>{story.time}</Text>
              </View>
              <View style={styles.commStoryContent}>
                <Text style={styles.commLabel}>{story.label}</Text>
                <Text style={styles.commTitle} numberOfLines={2}>{story.cap}</Text>
              </View>
            </TouchableOpacity>
          ))}
        </ScrollView>

        {/* All Properties — full-time home feed: every available listing from the DB */}
        <View style={styles.section} onLayout={(e) => { feedY.current = e.nativeEvent.layout.y - 16; }}>
          <Text style={styles.overline}>LIVE FEED</Text>
          <Text style={[styles.h2, { color: t.text }]}>All Properties</Text>
          <Text style={styles.desc}>
            {loading ? 'Loading…' : 'Fresh listings from everywhere, updated live.'}
            {selectedPurpose !== 'all' ? ` · ${selectedPurpose === 'rent' ? 'Rent' : 'Buy'}` : ''}
            {selectedCategory !== 'all' ? ` · ${CATEGORIES.find(c => c.id === selectedCategory)?.name || selectedCategory}` : ''}
            {selectedBedrooms !== 'all' ? ` · ${selectedBedrooms}+ rooms` : ''}
            {selectedBathrooms !== 'all' ? ` · ${selectedBathrooms}+ bathrooms` : ''}
            {priceMin ? ` · $${priceMin}` : ''}{priceMax ? (priceMin ? `–$${priceMax}` : ` · up to $${priceMax}`) : ''}
            {searchQuery ? ` · "${searchQuery}"` : ''}
          </Text>
          {/* All / Rent / Buy moved into the Sort sheet — hidden here. */}
          <TouchableOpacity
            style={[styles.sortDropdown, { backgroundColor: t.input }]}
            activeOpacity={0.85}
            onPress={() => setSortMenuVisible(true)}
          >
            <Ionicons name="swap-vertical" size={16} color={t.sub} />
            <Text style={[styles.sortDropdownText, { color: t.text }]}>Sort by: {selectedSortLabel}</Text>
            <Ionicons name="chevron-down" size={16} color={t.sub} style={styles.sortDropdownChevron} />
          </TouchableOpacity>
          <Modal visible={sortMenuVisible} transparent animationType="slide" onRequestClose={() => setSortMenuVisible(false)}>
            <Pressable style={styles.sortModalOverlay} onPress={() => setSortMenuVisible(false)}>
              <Pressable
                style={[styles.sortDropdownPanel, { backgroundColor: t.card }]}
                onPress={(e) => e.stopPropagation()}
              >
                <View style={[styles.sheetHandle, { backgroundColor: t.hairline }]} />
                <View style={styles.sortPanelHeader}>
                  <Text style={[styles.sortPanelTitle, { color: t.text }]}>Sort listings</Text>
                  <TouchableOpacity onPress={() => setSortMenuVisible(false)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Close sort">
                    <Ionicons name="close" size={22} color={t.sub} />
                  </TouchableOpacity>
                </View>
                <Text style={[styles.searchLabel, { color: t.text }]}>Show</Text>
                <View style={[styles.sortPurposeRow, { backgroundColor: t.input }]}>
                  {[{ id: 'all', label: 'All' }, { id: 'rent', label: 'Rent' }, { id: 'sale', label: 'Buy' }].map((opt) => {
                    const active = selectedPurpose === opt.id;
                    return (
                      <TouchableOpacity
                        key={opt.id}
                        style={[styles.sortPurposeChip, { backgroundColor: active ? t.text : 'transparent' }]}
                        activeOpacity={0.85}
                        onPress={() => setSelectedPurpose(opt.id)}
                      >
                        <Text style={[styles.sortPurposeText, { color: active ? t.bg : t.sub }]}>{opt.label}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <Text style={[styles.searchLabel, { color: t.text, marginTop: 16 }]}>Sort by</Text>
                {SORT_OPTIONS.map((opt) => {
                  const active = selectedSort === opt.id;
                  return (
                    <TouchableOpacity
                      key={opt.id}
                      style={[styles.sortOption, { backgroundColor: active ? '#FACC15' : 'transparent' }]}
                      activeOpacity={0.85}
                      onPress={() => {
                        setSelectedSort(opt.id);
                        setSortMenuVisible(false);
                      }}
                    >
                      <Text style={[styles.sortOptionText, { color: active ? '#111827' : t.text }]}>{opt.label}</Text>
                      {active ? <Ionicons name="checkmark" size={17} color="#111827" /> : null}
                    </TouchableOpacity>
                  );
                })}
              </Pressable>
            </Pressable>
          </Modal>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.catChipRow}>
            {[{ id: 'all', name: 'All types' }, ...CATEGORIES].map((cat) => {
              const active = selectedCategory === cat.id;
              return (
                <TouchableOpacity
                  key={cat.id}
                  style={[styles.catChip, { backgroundColor: active ? t.text : t.input, borderColor: t.hairline }]}
                  activeOpacity={0.85}
                  onPress={() => setSelectedCategory(cat.id)}
                >
                  <Text style={[styles.catChipText, { color: active ? t.bg : t.sub }]}>{cat.name}</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>

        <View style={styles.feedWrap}>
          {loading && allListings.length === 0 ? (
            <View style={{ alignItems: 'center', paddingVertical: 16 }}>
              <ActivityIndicator size="small" color={t.text} />
            </View>
          ) : null}
          {!loading && filteredListings.length === 0 ? (
            <View style={styles.emptyFeed}>
              <Ionicons name="search" size={44} color={t.sub} />
              <Text style={[styles.emptyTitle, { color: t.text }]}>No Property Yet</Text>
              <Text style={[styles.emptySub, { color: t.sub }]}>No listings match this filter yet. Try another category or clear the filter.</Text>
              {(selectedCategory !== 'all' || selectedPurpose !== 'all' || selectedBedrooms !== 'all' || selectedBathrooms !== 'all' || priceMin || priceMax || searchQuery) ? (
                <TouchableOpacity
                  style={[styles.clearBtn, { backgroundColor: t.text }]}
                  activeOpacity={0.85}
                  onPress={resetAllFilters}
                >
                  <Text style={[styles.clearBtnText, { color: t.bg }]}>Clear filters</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  style={[styles.clearBtn, { backgroundColor: t.text }]}
                  activeOpacity={0.85}
                  onPress={() => navigation.navigate('AddListing')}
                >
                  <Text style={[styles.clearBtnText, { color: t.bg }]}>Post the first property</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : (
            visibleListings.map((item, idx) => {
              // After the first 10 vertical cards, show the next set in a
              // left-to-right swipe row, then continue with vertical cards.
              if (idx === 10) {
                const horizontalItems = filteredListings.slice(10, 22);
                return (
                  <View key="horizontal-feed" style={styles.horizontalFeed}>
                    <View style={styles.horizontalFeedHeader}>
                      <View>
                        <Text style={[styles.horizontalFeedTitle, { color: t.text }]}>More live homes</Text>
                        <Text style={[styles.horizontalFeedSub, { color: t.sub }]}>Swipe left to right to keep exploring</Text>
                      </View>
                      <View style={[styles.horizontalArrow, { backgroundColor: t.input }]}>
                        <Ionicons name="arrow-forward" size={18} color={t.text} />
                      </View>
                    </View>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.horizontalRow}>
                      {horizontalItems.map((hItem, hIdx) => {
                        const hPrices = getPrices(hItem);
                        const hRating = getRating(hItem);
                        const hSaved = savedIds.includes(hItem.id);
                        const hIsAdvert = !!hPrices.isAdvert;
                        const hMedia = mediaOf(hItem);
                        return (
                          <TouchableOpacity
                            key={String(hItem.id ?? hIdx)}
                            style={[
                              styles.horizontalCard,
                              { backgroundColor: t.card },
                              hIsAdvert && styles.advertCard,
                            ]}
                            activeOpacity={0.92}
                            onPress={() => openDetail(hItem)}
                          >
                            <View style={styles.horizontalImgWrap}>
                              {/* Videos live in Community only — listings show the poster/photo. */}
                              <Image source={{ uri: posterOf(hItem) }} style={styles.horizontalImg} resizeMode="cover" />
                              <View style={[styles.horizontalBadge, { backgroundColor: hPrices.discount > 0 ? '#FACC15' : '#0A84FF' }]}>
                                <Text style={[styles.horizontalBadgeText, hPrices.discount > 0 ? null : styles.horizontalBadgeTextWhite]}>
                                  {hPrices.discount > 0 ? `-${hPrices.discount}%` : 'Ad'}
                                </Text>
                              </View>
                              <View style={styles.horizontalType}><Text style={styles.horizontalTypeText}>{shortType(hItem)}</Text></View>
                              {hIsAdvert ? null : (
                                <View style={[styles.horizontalType, { left: undefined, right: 10, top: 38 }]}><Text style={styles.horizontalTypeText}>{purposeLabelOf(hItem)}</Text></View>
                              )}
                            </View>
                            <Text style={[styles.horizontalTitle, { color: t.title }]} numberOfLines={2}>{formatHeadline(hItem)}</Text>
                            <Text style={[styles.horizontalLoc, { color: t.sub }]} numberOfLines={1}>{formatLocation(hItem)}</Text>
                            {hIsAdvert ? (
                              <View style={styles.advertMeta}>
                                <View style={styles.advertPill}><Text style={styles.advertPillText}>Ad</Text></View>
                                <Text style={[styles.advertHint, { color: t.sub }]}>Tap to view advert</Text>
                              </View>
                            ) : (
                              <>
                                <View style={styles.feedMetaRow}>
                                  <View style={styles.feedMeta}>
                                    <Ionicons name="bed" size={13} color={t.sub} />
                                    <Text style={[styles.feedMetaText, { color: t.sub }]}>{hItem.bedrooms || 0}</Text>
                                  </View>
                                  <View style={styles.feedMeta}>
                                    <Ionicons name="water" size={13} color={t.sub} />
                                    <Text style={[styles.feedMetaText, { color: t.sub }]}>{hItem.bathrooms || 0}</Text>
                                  </View>
                                  <View style={styles.feedMeta}>
                                    <Ionicons name="eye" size={13} color={t.sub} />
                                    <Text style={[styles.feedMetaText, { color: t.sub }]}>{hItem.views || 0}</Text>
                                  </View>
                                </View>
                                <View style={styles.feedBottomRow}>
                                  <View style={styles.feedPriceCol}>
                                    <View style={styles.priceRow}>
                                      <Text style={[styles.price, { color: t.text, fontSize: 19 }]}>{hPrices.real}</Text>
                                      {hPrices.cut ? <Text style={[styles.oldPrice, { color: t.sub, fontSize: 13 }]}>{hPrices.cut}</Text> : null}
                                    </View>
                                    <Text style={[styles.ratingText, { color: t.sub }]}>
                                      {hRating.avg ? `${hRating.avg} · ${hRating.count} review${hRating.count === 1 ? '' : 's'}` : 'New listing'}
                                    </Text>
                                  </View>
                                  <TouchableOpacity
                                    style={[styles.saveBtn, { backgroundColor: hSaved ? '#FF3B30' : t.input, borderColor: t.hairline }]}
                                    activeOpacity={0.85}
                                    onPress={() => toggleSave(hItem)}
                                  >
                                    <Ionicons name={hSaved ? 'heart' : 'heart'} size={15} color={hSaved ? '#FFFFFF' : t.sub} />
                                    <Text style={[styles.saveBtnText, { color: hSaved ? '#FFFFFF' : t.sub }]}>{hSaved ? 'Saved' : 'Save'}</Text>
                                  </TouchableOpacity>
                                </View>
                              </>
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </ScrollView>
                  </View>
                );
              }
              if (idx > 10 && idx < 22) return null;
              const isSaved = savedIds.includes(item.id);
              const tpl = templateForProperty(item);
              const prices = getPrices(item);
              const rating = getRating(item);
              const isAdvert = !!prices.isAdvert;
              return (
                <TouchableOpacity
                  key={String(item.id ?? idx)}
                  style={[
                    styles.feedCard,
                    { backgroundColor: t.card, borderRadius: tpl.radius },
                    isAdvert && styles.advertCard,
                  ]}
                  activeOpacity={0.92}
                  onPress={() => openDetail(item)}
                >
                  <FeedPhotos
                    images={imagesOf(item)}
                    videoUrl={null}
                    posterUrl={mediaOf(item).posterUrl}
                    height={isAdvert ? 220 : tpl.imgH}
                    tpl={tpl}
                    typeLabel={shortType(item)}
                    discount={prices.discount}
                    purposeLabel={isAdvert ? null : purposeLabelOf(item)}
                    isSaved={isSaved}
                    onToggleSave={() => toggleSave(item)}
                    onOpen={() => openDetail(item)}
                  />
                  <Text style={[styles.cardTitle, { color: t.title }]} numberOfLines={2}>{formatHeadline(item)}</Text>
                  <Text style={[styles.cardLoc, { color: t.sub }]} numberOfLines={1}>{formatLocation(item)}</Text>
                  {isAdvert ? (
                    <View style={styles.advertMeta}>
                      <View style={styles.advertPill}><Text style={styles.advertPillText}>Ad</Text></View>
                      <Text style={[styles.advertHint, { color: t.sub }]}>Tap to view advert</Text>
                    </View>
                  ) : (
                    <>
                      {formatDesc(item) ? (
                        <Text style={[styles.cardDesc, { color: t.sub }]} numberOfLines={2}>{formatDesc(item)}</Text>
                      ) : null}
                      <View style={styles.feedMetaRow}>
                        <View style={styles.feedMeta}>
                          <Ionicons name="bed" size={13} color={t.sub} />
                          <Text style={[styles.feedMetaText, { color: t.sub }]}>{item.bedrooms || 0} bd</Text>
                        </View>
                        <View style={styles.feedMeta}>
                          <Ionicons name="water" size={13} color={t.sub} />
                          <Text style={[styles.feedMetaText, { color: t.sub }]}>{item.bathrooms || 0} ba</Text>
                        </View>
                        {item.view_count != null || item.views ? (
                          <View style={styles.feedMeta}>
                            <Ionicons name="eye" size={13} color={t.sub} />
                            <Text style={[styles.feedMetaText, { color: t.sub }]}>{item.views || 0}</Text>
                          </View>
                        ) : null}
                        <View style={[styles.ratingRow, { marginTop: 0 }]}>
                          <View style={styles.starRow}>
                            <Ionicons name={tpl.stars === 'filled' ? 'star' : 'star'} size={12} color={tpl.accent} />
                          </View>
                          <Text style={[styles.ratingText, { color: t.sub }]}>
                            {rating.avg ? `${rating.avg} · ${rating.count} review${rating.count === 1 ? '' : 's'}` : 'New listing'}
                          </Text>
                        </View>
                      </View>
                      <View style={styles.feedBottomRow}>
                        <View style={styles.feedPriceCol}>
                          <View style={styles.priceRow}>
                            <Text style={[styles.price, { color: t.text }]}>{prices.real}</Text>
                            {prices.cut ? <Text style={[styles.oldPrice, { color: t.sub }]}>{prices.cut}</Text> : null}
                          </View>
                          {prices.both ? <Text style={[styles.bothPrices, { color: t.sub, marginTop: 0 }]}>{prices.both}</Text> : null}
                        </View>
                        <TouchableOpacity
                          style={[styles.saveBtn, { backgroundColor: isSaved ? '#FF3B30' : t.input, borderColor: t.hairline }]}
                          activeOpacity={0.85}
                          onPress={() => toggleSave(item)}
                        >
                          <Ionicons name={isSaved ? 'heart' : 'heart'} size={15} color={isSaved ? '#FFFFFF' : t.sub} />
                          <Text style={[styles.saveBtnText, { color: isSaved ? '#FFFFFF' : t.sub }]}>{isSaved ? 'Saved' : 'Save'}</Text>
                        </TouchableOpacity>
                      </View>
                    </>
                  )}
                </TouchableOpacity>
              );
            })
          )}
          {visibleCount < filteredListings.length ? (
            <TouchableOpacity style={[styles.loadMoreBtn, { backgroundColor: t.input, borderColor: t.hairline }]} activeOpacity={0.85} onPress={loadMore}>
              <Text style={[styles.loadMoreText, { color: t.text }]}>Load more</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        <Text style={[styles.foot, { color: t.sub }]}>© 2026 Hlala Link. Everybody Deserves A Home.</Text>
      </ScrollView>
    </View>
  );
}

const buildStyles = (t) => StyleSheet.create({
  container: { flex: 1 },
  topbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingTop: Platform.OS === 'ios' ? 58 : 42, paddingBottom: 12 },
  locBox: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, marginRight: 8 },
  locIconBox: { width: 42, height: 42, borderRadius: 12, backgroundColor: t.input, justifyContent: 'center', alignItems: 'center' },
  locLabel: { fontSize: 12, fontWeight: '500', color: t.sub },
  locText: { fontSize: 17, fontWeight: '700' },
  actions: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  postBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#FACC15', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999 },
  postBtnText: { color: '#111827', fontSize: 14, fontWeight: '800' },
  iconBtn: { width: 36, height: 36, borderRadius: 12, backgroundColor: t.card, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderColor: t.hairline, shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2 },
  searchBar: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 18, marginBottom: 14, borderRadius: 14, paddingLeft: 14, paddingRight: 6, paddingVertical: 6, height: 52, borderWidth: StyleSheet.hairlineWidth },
  searchText: { flex: 1, fontSize: 16 },
  searchInput: { flex: 1, fontSize: 16, paddingVertical: 8 },
  searchBtn: { width: 40, height: 40, borderRadius: 12, backgroundColor: t.text, alignItems: 'center', justifyContent: 'center' },
  filterIconBtn: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', position: 'relative' },
  filterDot: { position: 'absolute', top: 6, right: 6, width: 8, height: 8, borderRadius: 4, backgroundColor: '#FF3B30' },
  hero: { backgroundColor: t.card, marginHorizontal: 18, borderRadius: 26, padding: 12, marginBottom: 14, shadowColor: '#000', shadowOpacity: 0.16, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 6 },
  heroInner: { flexDirection: 'row', gap: 14 },
  heroMedia: { width: 148, minHeight: 238, borderRadius: 20, overflow: 'hidden', position: 'relative', backgroundColor: t.input },
  heroImg: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, width: '100%', height: '100%' },
  heroOfferBadge: { position: 'absolute', top: 10, left: 10, backgroundColor: '#FACC15', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999 },
  heroOfferBadgeText: { color: '#111827', fontSize: 12, fontWeight: '900', letterSpacing: 0.3 },
  heroMediaCaption: { position: 'absolute', left: 10, right: 10, bottom: 10, flexDirection: 'row', alignItems: 'center', gap: 5 },
  heroMediaCaptionText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700', flex: 1, textShadowColor: 'rgba(0,0,0,0.55)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 4 },
  heroTextCol: { flex: 1, paddingVertical: 4 },
  heroBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#FACC15', borderRadius: 14, paddingVertical: 13, marginTop: 12 },
  heroBtnText: { color: '#111827', fontSize: 15, fontWeight: '800' },
  tag: { alignSelf: 'flex-start', backgroundColor: 'rgba(250,204,21,0.18)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999 },
  tagText: { color: '#111827', fontSize: 11, fontWeight: '900', letterSpacing: 0.7 },
  heroTitle: { color: t.text, fontSize: 30, fontWeight: '900', marginTop: 12, lineHeight: 34, letterSpacing: -0.5 },
  heroSub: { color: t.sub, fontSize: 14, marginTop: 5, lineHeight: 20 },
  heroPoints: { gap: 7, marginTop: 13 },
  heroPoint: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  heroPointText: { fontSize: 13, fontWeight: '600' },
  heroFinePrint: { fontSize: 11, marginTop: 12 },
  meta: { flexDirection: 'row', gap: 14, marginTop: 14, flexWrap: 'wrap' },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  starRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  barLabelWrap: { flexDirection: 'row', alignItems: 'center', gap: 3, width: 30 },
  metaText: { color: t.bg, opacity: 0.9, fontSize: 14 },
  card: { borderRadius: 20, padding: 12, shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 4 },
  potwCard: { borderRadius: 24, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 6 },
  potwImgWrap: { position: 'relative', overflow: 'hidden', backgroundColor: t.input },
  potwTopRow: { position: 'absolute', top: 12, left: 12, right: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  brandBadgeStatic: { backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  potwOnImage: { position: 'absolute', left: 14, right: 14, bottom: 12 },
  potwTitle: { color: '#FFFFFF', fontSize: 20, fontWeight: '800', lineHeight: 24, textShadowColor: 'rgba(0,0,0,0.6)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 6 },
  potwLocRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 5 },
  potwLoc: { color: 'rgba(255,255,255,0.92)', fontSize: 13, fontWeight: '600', flex: 1 },
  potwChip: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: 'rgba(0,0,0,0.5)', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 999 },
  potwChipText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
  potwBody: { padding: 14 },
  potwPriceRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' },
  potwSavings: { color: '#16A34A', fontSize: 12, fontWeight: '800' },
  potwBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 12, paddingVertical: 11, borderRadius: 12 },
  potwBtnText: { fontSize: 14, fontWeight: '800' },
  cardImgWrap: { height: 170, borderRadius: 16, overflow: 'hidden', position: 'relative', backgroundColor: t.input },
  cardImg: { width: '100%', height: '100%' },
  badge: { position: 'absolute', top: 10, left: 10, backgroundColor: '#FACC15', paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999 },
  badgeInline: { position: 'relative', top: undefined, left: undefined, flexShrink: 1, maxWidth: '62%' },
  badgeRight: { left: undefined, right: 10 },
  badgeText: { color: '#111827', fontSize: 11, fontWeight: '800' },
  badgeTextWhite: { color: '#FFFFFF' },
  brandBadge: { position: 'absolute', top: 10, right: 10, backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  brandBadgeTopLeft: { right: undefined, left: 10 },
  brandBadgeBottom: { top: undefined, bottom: 10 },
  brandBadgeSafe: { position: 'absolute', top: 10, right: 10, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, zIndex: 3, maxWidth: 96, alignItems: 'center' },
  brandBadgeText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
  bothPrices: { fontSize: 12, fontWeight: '600', marginTop: 4 },
  cardTitle: { fontSize: 17, fontWeight: '700', marginTop: 10 },
  cardLoc: { fontSize: 14, marginTop: 2 },
  cardDesc: { fontSize: 13, lineHeight: 17, marginTop: 4 },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  stars: { color: '#F59E0B', fontSize: 12, fontWeight: '700' },
  ratingText: { fontSize: 14 },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 8 },
  price: { fontSize: 22, fontWeight: '800' },
  oldPrice: { fontSize: 15, textDecorationLine: 'line-through' },
  emptyCard: { marginHorizontal: 18, marginVertical: 12, borderRadius: 20, padding: 20, alignItems: 'center', backgroundColor: t.input, gap: 6 },
  emptyTitle: { fontSize: 17, fontWeight: '700', marginTop: 6 },
  emptySub: { fontSize: 14, textAlign: 'center' },
  feedCard: { borderRadius: 20, padding: 12, marginBottom: 10, shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 4 },
  horizontalFeed: { marginHorizontal: -16, marginVertical: 4, marginBottom: 14 },
  horizontalFeedHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, marginBottom: 10 },
  horizontalFeedTitle: { fontSize: 18, fontWeight: '800' },
  horizontalFeedSub: { fontSize: 13, marginTop: 2 },
  horizontalArrow: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  horizontalRow: { paddingHorizontal: 16, gap: 10, paddingBottom: 4 },
  horizontalCard: { width: 250, borderRadius: 20, padding: 10, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 4 },
  horizontalImgWrap: { height: 150, borderRadius: 14, overflow: 'hidden', position: 'relative', backgroundColor: t.input },
  horizontalImg: { width: '100%', height: '100%' },
  horizontalBadge: { position: 'absolute', top: 10, left: 10, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999, zIndex: 3 },
  horizontalBadgeText: { color: '#111827', fontSize: 11, fontWeight: '800' },
  horizontalBadgeTextWhite: { color: '#FFFFFF' },
  horizontalType: { position: 'absolute', top: 10, right: 10, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, zIndex: 3, maxWidth: 96, alignItems: 'center' },
  horizontalTypeText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
  horizontalTitle: { fontSize: 16, fontWeight: '800', marginTop: 10, lineHeight: 20 },
  horizontalLoc: { fontSize: 13, marginTop: 2 },
  advertCard: { shadowColor: '#0A84FF', shadowOpacity: 0.35, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 8 },
  advertMeta: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  advertPill: { backgroundColor: '#0A84FF', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  advertPillText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800', letterSpacing: 0.4 },
  advertHint: { fontSize: 12, fontWeight: '600' },
  feedHeart: { position: 'absolute', right: 10, bottom: 10, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  feedMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 6, flexWrap: 'wrap' },
  feedMeta: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  feedMetaText: { fontSize: 12, fontWeight: '600' },
  feedBottomRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginTop: 8, gap: 10 },
  feedPriceCol: { flex: 1 },
  saveBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  saveBtnText: { fontSize: 13, fontWeight: '700' },
  catChipRow: { gap: 8, marginTop: 10, paddingHorizontal: 18, paddingVertical: 4 },
  catChip: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, marginRight: 8, minHeight: 36, justifyContent: 'center' },
  catChipText: { fontSize: 13, fontWeight: '700', lineHeight: 16 },
  mainBtn: { marginHorizontal: 18, marginTop: 6, marginBottom: 6, borderRadius: 16, paddingVertical: 15, alignItems: 'center', shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 4 },
  mainBtnText: { fontSize: 17, fontWeight: '700' },
  section: { paddingHorizontal: 18, paddingTop: 18, paddingBottom: 8 },
  overline: { fontSize: 12, fontWeight: '700', color: '#2563EB', textTransform: 'uppercase', letterSpacing: 0.6 },
  h2: { fontSize: 22, fontWeight: '800', marginTop: 4, letterSpacing: -0.2 },
  desc: { fontSize: 15, color: t.sub, marginTop: 6, lineHeight: 21 },
  sellGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 14 },
  sellBig: { width: '100%', borderRadius: 20, padding: 18, minHeight: 150, justifyContent: 'space-between' },
  sellBigTitle: { fontSize: 20, fontWeight: '800', lineHeight: 24 },
  sellBigSub: { fontSize: 14, marginTop: 6 },
  sellBtn: { alignSelf: 'flex-start', backgroundColor: '#FACC15', paddingHorizontal: 14, paddingVertical: 9, borderRadius: 12, marginTop: 12 },
  sellBtnText: { color: '#111827', fontSize: 15, fontWeight: '700' },
  sellSmall: { width: '48%', borderRadius: 16, padding: 14, gap: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: t.hairline, shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 2 },
  ico: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  sellSmallTitle: { fontSize: 15, fontWeight: '700' },
  sellSmallSub: { fontSize: 13, lineHeight: 17, marginTop: 2 },
  strip: { marginHorizontal: 18, marginTop: 12, borderRadius: 14, padding: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: StyleSheet.hairlineWidth, borderColor: t.hairline, shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 2 },
  stripLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stripTitle: { fontSize: 15, fontWeight: '700' },
  stripSub: { fontSize: 13, marginTop: 2 },
  catGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 14 },
  catTile: { width: '48%', height: 150, borderRadius: 18, overflow: 'hidden', position: 'relative', backgroundColor: t.input },
  catWide: { width: '100%', height: 172 },
  catTall: { width: '48%', height: 310 },
  catImg: { width: '100%', height: '100%' },
  catOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.42)' },
  catTop: { position: 'absolute', top: 10, left: 10, right: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  catTypePill: { backgroundColor: 'rgba(0,0,0,0.58)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  catTypeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800', letterSpacing: 0.3 },
  catLivePill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#FACC15', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  catLiveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#16A34A' },
  catLiveText: { color: '#111827', fontSize: 10, fontWeight: '900', letterSpacing: 0.5 },
  catInfo: { position: 'absolute', left: 10, right: 10, bottom: 10 },
  catListingTitle: { color: '#FFFFFF', fontSize: 14, fontWeight: '800', lineHeight: 18, textShadowColor: 'rgba(0,0,0,0.6)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 5 },
  catMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  catLocation: { color: 'rgba(255,255,255,0.92)', fontSize: 12, fontWeight: '600', flex: 1 },
  catPrice: { color: '#FACC15', fontSize: 13, fontWeight: '900', marginLeft: 6 },
  catName: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  catPriceFallback: { color: 'rgba(255,255,255,0.9)', fontSize: 13, marginTop: 2 },
  whyGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 14 },
  whyPhoto: { width: '48%', height: 150, borderRadius: 16, overflow: 'hidden', position: 'relative' },
  whyImg: { width: '100%', height: '100%' },
  whyCap: { position: 'absolute', left: 12, bottom: 12, color: '#FFFFFF', fontSize: 15, fontWeight: '700', textShadowColor: 'rgba(0,0,0,0.5)', textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 6 },
  whyDark: { width: '48%', height: 150, borderRadius: 16, padding: 12, justifyContent: 'flex-end' },
  whyStars: { color: '#FACC15', fontSize: 14, marginBottom: 4 },
  whyBig: { fontSize: 26, fontWeight: '900' },
  whySub: { fontSize: 11, marginTop: 2 },
  whyPale: { width: '48%', height: 80, borderRadius: 16, padding: 12, justifyContent: 'center' },
  whyBigDark: { fontSize: 22, fontWeight: '900' },
  whySubDark: { fontSize: 11, marginTop: 2 },
  whyWide: { width: '100%', height: 130, borderRadius: 16, overflow: 'hidden', position: 'relative' },
  reviews: { borderRadius: 20, padding: 16, marginTop: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: t.hairline, shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 2 },
  reviewHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  reviewScore: { fontSize: 34, fontWeight: '900' },
  reviewStars: { color: '#F59E0B', fontSize: 16 },
  reviewCount: { fontSize: 11, marginTop: 2 },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  barLabel: { fontSize: 13, width: 16 },
  barTrack: { flex: 1, height: 6, borderRadius: 4, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 4 },
  barPct: { fontSize: 11, width: 32, textAlign: 'right' },
  commStory: { width: 212, height: 282, borderRadius: 22, overflow: 'hidden', position: 'relative', backgroundColor: '#111111', shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 5 },
  commStoryFeatured: { width: 250, height: 302 },
  commStoryTop: { position: 'absolute', top: 12, left: 12, right: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  commPlay: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.94)', alignItems: 'center', justifyContent: 'center' },
  commDuration: { color: '#FFFFFF', backgroundColor: 'rgba(0,0,0,0.52)', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, fontSize: 11, fontWeight: '800' },
  commStoryContent: { position: 'absolute', left: 14, right: 14, bottom: 14 },
  commLabel: { color: 'rgba(255,255,255,0.78)', fontSize: 11, fontWeight: '800', letterSpacing: 0.7, textTransform: 'uppercase' },
  commTitle: { color: '#FFFFFF', fontSize: 20, fontWeight: '800', lineHeight: 24, marginTop: 4, textShadowColor: 'rgba(0,0,0,0.55)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 5 },
  commStatsWrap: { flexDirection: 'row', gap: 10, marginHorizontal: 18, marginTop: 14 },
  commStat: { flex: 1, borderRadius: 18, padding: 12, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 3 },
  commStatIcon: { width: 34, height: 34, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
  commStatValue: { fontSize: 22, fontWeight: '900', lineHeight: 24 },
  commStatLabel: { fontSize: 11, fontWeight: '600', marginTop: 2 },
  foot: { textAlign: 'center', fontSize: 11, paddingVertical: 18 },
  catActive: { color: '#FACC15', fontSize: 11, fontWeight: '800', marginTop: 2 },
  purposeRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  purposeChip: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999 },
  purposeChipText: { fontSize: 13, fontWeight: '700' },
  sortDropdown: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, marginTop: 10 },
  sortDropdownText: { fontSize: 14, fontWeight: '800', flex: 1 },
  sortDropdownChevron: { marginLeft: 'auto' },
  sortModalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sortDropdownPanel: { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 28, maxHeight: '80%', width: '100%' },
  sortPanelHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  sortPurposeRow: { flexDirection: 'row', gap: 6, borderRadius: 14, padding: 6, marginTop: 6 },
  sortPurposeChip: { flex: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  sortPurposeText: { fontSize: 14, fontWeight: '800' },
  filterSheetOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  filterSheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 24, maxHeight: '85%', width: '100%' },
  sheetHandle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginBottom: 12 },
  filterSheetHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 4 },
  sortPanelTitle: { fontSize: 17, fontWeight: '800', marginBottom: 10 },
  sortOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 13, borderRadius: 12, marginBottom: 6 },
  sortOptionText: { fontSize: 15, fontWeight: '700' },
  searchPanel: { borderRadius: 24, padding: 16, marginTop: 14, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 5 },
  activeFilterChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999 },
  searchLabel: { fontSize: 13, fontWeight: '800', marginBottom: 8 },
  filterDropdown: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 13 },
  filterDropdownText: { fontSize: 14, fontWeight: '800', flex: 1 },
  searchTypeRow: { gap: 8, paddingRight: 4 },
  searchTypeChip: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 999 },
  searchTypeText: { fontSize: 13, fontWeight: '700' },
  searchFieldsRow: { flexDirection: 'row', gap: 14 },
  searchFieldCol: { flex: 1 },
  searchChipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  searchChip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, minWidth: 42, alignItems: 'center' },
  searchChipText: { fontSize: 13, fontWeight: '800' },
  budgetRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  budgetInput: { flex: 1, flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingHorizontal: 12, height: 46 },
  budgetPrefix: { fontSize: 15, fontWeight: '700', marginRight: 5 },
  budgetDash: { fontSize: 16, fontWeight: '700' },
  budgetText: { flex: 1, fontSize: 15, fontWeight: '700', paddingVertical: 8 },
  searchActions: { flexDirection: 'row', gap: 10, marginTop: 16 },
  showMatchesBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 12, paddingVertical: 13 },
  showMatchesText: { color: '#111827', fontSize: 15, fontWeight: '800' },
  resetSearchBtn: { paddingHorizontal: 16, paddingVertical: 13, borderRadius: 12, alignItems: 'center' },
  resetSearchText: { fontSize: 14, fontWeight: '800' },
  feedWrap: { paddingHorizontal: 10, paddingTop: 4 },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: 10 },
  emptyFeed: { alignItems: 'center', paddingVertical: 28, gap: 6, paddingHorizontal: 24 },
  clearBtn: { marginTop: 10, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999 },
  clearBtnText: { fontSize: 13, fontWeight: '700' },
  loadMoreBtn: { marginVertical: 12, paddingVertical: 13, borderRadius: 14, alignItems: 'center', borderWidth: StyleSheet.hairlineWidth },
  loadMoreText: { fontSize: 14, fontWeight: '700' },
});
