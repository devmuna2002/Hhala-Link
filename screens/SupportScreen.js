import React, { useState, useMemo } from 'react';
import { View, Text, StyleSheet, Platform, ScrollView, TouchableOpacity, Linking, StatusBar, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../utils/theme';
import { openAdminChat } from '../utils/adminChat';

// Threads-style screen: system fonts, theme palette only (no Poppins, no
// hardcoded blues), hairline rows and input tiles like Settings/Profile.
const SYS = Platform.select({ ios: 'System', android: 'sans-serif' });
const SYS_MED = Platform.select({ ios: 'System', android: 'sans-serif-medium' });

export default function SupportScreen({ navigation }) {
  const { t } = useTheme();
  const styles = useMemo(() => buildStyles(t), [t]);
  // Which chat card is opening the admin conversation (drives its spinner).
  const [chatBusy, setChatBusy] = useState(null);

  const handleEmail = () => {
    Linking.openURL('mailto:support@hlalalink.com').catch(() => {});
  };

  const handlePhone = () => {
    Linking.openURL('tel:+263772123456').catch(() => {});
  };

  // Report a Problem + Live Chat both start a conversation with the admin
  // team (resolved client-side). The report flow seeds the message box so
  // the user can describe the problem straight away.
  const startAdminChat = async (kind, draft) => {
    if (chatBusy) return;
    setChatBusy(kind);
    try {
      await openAdminChat(navigation, { draft });
    } finally {
      setChatBusy((current) => (current === kind ? null : current));
    }
  };

  const SupportCard = ({ icon, title, description, actionText, onPress, busy = false }) => (
    <TouchableOpacity
      style={styles.card}
      onPress={onPress}
      activeOpacity={0.65}
      disabled={busy}
      accessibilityRole="button"
    >
      <View style={styles.iconBox}>
        <Ionicons name={icon} size={24} color={t.text} />
      </View>
      <View style={styles.cardContent}>
        <Text style={styles.cardTitle}>{title}</Text>
        <Text style={styles.cardDesc}>{description}</Text>
        {busy ? (
          <ActivityIndicator size="small" color={t.text} style={{ alignSelf: 'flex-start', marginTop: 2 }} />
        ) : (
          <Text style={styles.actionText}>{actionText}</Text>
        )}
      </View>
      {!busy && <Ionicons name="chevron-forward" size={18} color={t.sub} />}
    </TouchableOpacity>
  );

  const FaqItem = ({ question, answer }) => {
    const [expanded, setExpanded] = useState(false);
    return (
      <TouchableOpacity style={styles.faqItemContainer} onPress={() => setExpanded(!expanded)} activeOpacity={0.7}>
        <View style={styles.faqItemHeader}>
          <Text style={styles.faqQuestion}>{question}</Text>
          <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={20} color={t.sub} />
        </View>
        {expanded && (
          <Text style={styles.faqAnswer}>{answer}</Text>
        )}
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle={t.statusBar} />

      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backBtn}
          activeOpacity={0.7}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={26} color={t.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Help & Support</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.banner}>
          <Text style={styles.bannerTitle}>How can we help you today?</Text>
          <Text style={styles.bannerSub}>Our team is available 24/7 to assist you with any questions or issues.</Text>
        </View>

        <Text style={styles.sectionTitle}>Contact Options</Text>
        <View style={styles.contactRow}>
          <TouchableOpacity style={styles.contactBtn} onPress={handleEmail} activeOpacity={0.65}>
            <Ionicons name="mail" size={24} color={t.text} />
            <Text style={styles.contactBtnText}>Email Us</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.contactBtn} onPress={handlePhone} activeOpacity={0.65}>
            <Ionicons name="call" size={24} color={t.text} />
            <Text style={styles.contactBtnText}>Call Us</Text>
          </TouchableOpacity>
        </View>

        <SupportCard
          icon="chatbubbles"
          title="Live Chat Support"
          description="Chat with our customer service team instantly for quick resolutions."
          actionText="Start a conversation"
          busy={chatBusy === 'chat'}
          onPress={() => startAdminChat('chat', 'Hi, I need help with: ')}
        />

        <SupportCard
          icon="flag"
          title="Report a Problem"
          description="Tell the admin team what's going wrong — they see it first."
          actionText="Start a conversation"
          busy={chatBusy === 'report'}
          onPress={() => startAdminChat('report', 'Hi, I would like to report a problem: ')}
        />

        <SupportCard
          icon="document-text"
          title="Knowledge Base"
          description="Browse our comprehensive guides and tutorials."
          actionText="Visit Knowledge Base"
          onPress={() => {}}
        />

        <Text style={styles.sectionTitle}>Frequently Asked Questions</Text>
        <View style={styles.faqContainer}>
          <FaqItem
            question="How do I list a property?"
            answer="To list a property, navigate to the Agent dashboard using the '+' icon on the Home screen and fill out the property details form."
          />
          <View style={styles.divider} />
          <FaqItem
            question="Is Hlala Link free for tenants?"
            answer="Yes! Browsing and contacting agents on Hlala Link is completely free for all tenants."
          />
          <View style={styles.divider} />
          <FaqItem
            question="How do I verify my agent profile?"
            answer="Go to your Profile Settings and upload your agency credentials. Our team will review and grant you the Verified Agent badge."
          />
          <View style={styles.divider} />
          <FaqItem
            question="What payment methods do you accept?"
            answer="Currently, payments are handled directly between tenants and agents. We do not process rent payments through the app yet."
          />
        </View>

      </ScrollView>
    </View>
  );
}

const buildStyles = (t) => StyleSheet.create({
  container: { flex: 1, backgroundColor: t.bg },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: Platform.OS === 'ios' ? 56 : 40,
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: t.card,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.hairline,
  },
  backBtn: {
    width: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTitle: {
    fontFamily: SYS_MED,
    fontWeight: '600',
    fontSize: 17,
    color: t.text,
  },

  scroll: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 40 },

  // Banner: theme card with hairline (was a hardcoded blue block)
  banner: {
    backgroundColor: t.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.hairline,
    borderRadius: 18,
    padding: 20,
    marginBottom: 20,
  },
  bannerTitle: { fontFamily: SYS_MED, fontWeight: '700', fontSize: 20, color: t.text, letterSpacing: -0.3 },
  bannerSub: { fontFamily: SYS, fontSize: 14, color: t.sub, lineHeight: 20, marginTop: 6 },

  sectionTitle: {
    fontFamily: SYS_MED,
    fontWeight: '600',
    fontSize: 13,
    color: t.sub,
    letterSpacing: 0.5,
    marginBottom: 10,
    marginTop: 6,
  },

  contactRow: { flexDirection: 'row', gap: 10, marginBottom: 16 },
  contactBtn: {
    flex: 1,
    backgroundColor: t.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.hairline,
    borderRadius: 16,
    paddingVertical: 18,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  contactBtnText: { fontFamily: SYS_MED, fontWeight: '600', fontSize: 14, color: t.text, marginTop: 10 },

  card: {
    flexDirection: 'row',
    backgroundColor: t.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.hairline,
    borderRadius: 16,
    padding: 16,
    marginBottom: 10,
    alignItems: 'center',
  },
  iconBox: { width: 48, height: 48, borderRadius: 16, backgroundColor: t.input, justifyContent: 'center', alignItems: 'center', marginRight: 14 },
  cardContent: { flex: 1, marginRight: 6 },
  cardTitle: { fontFamily: SYS_MED, fontWeight: '600', fontSize: 16, color: t.text, marginBottom: 3 },
  cardDesc: { fontFamily: SYS, fontSize: 13, color: t.sub, marginBottom: 6, lineHeight: 18 },
  actionText: { fontFamily: SYS_MED, fontWeight: '700', fontSize: 13, color: t.text },

  faqContainer: {
    backgroundColor: t.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.hairline,
    borderRadius: 16,
    overflow: 'hidden',
  },
  faqItemContainer: { padding: 16 },
  faqItemHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  faqQuestion: { fontFamily: SYS_MED, fontWeight: '500', fontSize: 14, color: t.text, flex: 1, paddingRight: 12 },
  faqAnswer: { fontFamily: SYS, fontSize: 13, color: t.sub, marginTop: 10, lineHeight: 20 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: t.hairline, marginLeft: 16 },
});
