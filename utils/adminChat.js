import { Alert, Linking } from 'react-native';
import { supabase, getSessionUser } from '../supabase';

// "Report a Problem" (Profile → Support) and the Help & Support chat cards
// open a conversation with the Hlala Link admin team. Profiles are publicly
// readable, so the admin resolves client-side (role = 'admin'); ChatRoom
// then reuses/creates the general (no property) thread on first send.

const SUPPORT_EMAIL = 'mailto:support@hlalalink.com';

export async function findAdminChatTarget() {
  const me = await getSessionUser();
  const { data } = await supabase
    .from('profiles')
    .select('id, first_name, last_name, business_name, avatar_url, role')
    .eq('role', 'admin')
    .limit(10);
  const admins = Array.isArray(data) ? data : data ? [data] : [];
  const meId = String(me?.id || '').toLowerCase();
  const admin = admins.find((a) => a?.id && String(a.id).toLowerCase() !== meId) || null;
  return { me, admin };
}

/**
 * Opens (or reopens) the admin support chat. `draft` seeds the message box
 * ("Hi, I would like to report a problem: " for Report a Problem).
 * Returns true when navigation happened, false when the user stayed put.
 */
export async function openAdminChat(navigation, { draft = '' } = {}) {
  let me;
  let admin;
  try {
    ({ me, admin } = await findAdminChatTarget());
  } catch (_) {
    admin = null;
  }
  if (!me) {
    Alert.alert('Login Required', 'Please log in to message the Hlala Link admin team.');
    return false;
  }
  if (!admin) {
    Alert.alert(
      'Support',
      'We could not reach the admin inbox right now. You can email us directly instead.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Email support', onPress: () => Linking.openURL(SUPPORT_EMAIL).catch(() => {}) },
      ]
    );
    return false;
  }
  const name =
    admin.business_name ||
    `${admin.first_name || ''} ${admin.last_name || ''}`.trim();
  try {
    navigation.navigate('ChatRoom', {
      participantB: admin.id,
      recipientName: name || 'Hlala Link Support',
      recipientAvatar: admin.avatar_url || null,
      recipientRole: 'admin',
      initialDraft: draft || undefined,
    });
  } catch (_) {
    return false;
  }
  return true;
}
