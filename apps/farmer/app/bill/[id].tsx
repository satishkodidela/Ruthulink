import React, { useState } from 'react';
import { Image, ScrollView, useWindowDimensions } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  AppHeader, Body, Caption, Card, ErrorState, Notice, PrimaryButton, Screen, SecondaryButton, SkeletonCard,
} from '@rythulink/ui';
import { localiseTime, useT } from '@rythulink/i18n';
import { DEMO_MODE, fetchOrder, rupees, useSession } from '@rythulink/api';
import { billUrl, shareBill } from '../../src/bill';
import { useFarmer } from '../../src/store';
import { useGoBack } from '../../src/useGoBack';

/**
 * The shop's bill photo for one order. Its own screen, so the photo is only
 * downloaded when the farmer asks for it (slow phones, paid data).
 */
export default function BillPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, lang } = useT();
  const goBack = useGoBack(`/order/${id}`);
  const { width } = useWindowDimensions();
  const loggedIn = useSession((s) => s.loggedIn);
  const saved = useFarmer((s) => s.orders).find((o) => o.id === id);
  const [big, setBig] = useState(false);
  const [photoFailed, setPhotoFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [shareFailed, setShareFailed] = useState(false);
  // The bill's link is renewed by the server, so a saved order may hold an
  // old one: read the order again before showing the photo.
  const query = useQuery({
    queryKey: ['order', id], enabled: loggedIn && !DEMO_MODE, queryFn: () => fetchOrder(String(id)),
    refetchOnMount: 'always',
  });
  const order = query.data ?? saved;
  const url = order ? billUrl(order) : null;
  const waiting = query.isFetching && (query.isLoading || photoFailed);

  const retry = () => {
    void query.refetch().finally(() => { setPhotoFailed(false); setAttempt((n) => n + 1); });
  };
  const share = async () => {
    if (!url || sharing) return;
    setSharing(true); setShareFailed(false);
    const ok = await shareBill(url, String(id), t('shareBill'));
    setSharing(false); setShareFailed(!ok);
  };

  const pageWidth = Math.min(width, 640) - 28;
  const photo = big ? pageWidth * 2.4 : pageWidth;
  return (
    <Screen bottom={<PrimaryButton label={t('back')} icon="arrow-left" onPress={goBack} />}>
      <AppHeader
        eyebrow={order ? [order.shopName, localiseTime(lang, order.createdAt)].filter(Boolean).join(' · ') : undefined}
        title={t('shopBill')} subtitle={order ? `₹${rupees(order.itemTotalPaise)}` : undefined} />
      {waiting ? <SkeletonCard /> : !order ? (
        <ErrorState message={t('networkError')} onRetry={retry} />
      ) : !url ? (
        <Card><Body muted>{t('billNotAdded')}</Body></Card>
      ) : photoFailed ? (
        <ErrorState message={t('billOpenFailed')} onRetry={retry} />
      ) : (
        <>
          <ScrollView horizontal scrollEnabled={big} showsHorizontalScrollIndicator={big}>
            <Image key={attempt} source={{ uri: url }} resizeMode="contain"
              style={{ width: photo, height: photo * 1.35 }}
              accessible accessibilityLabel={`${t('billPhoto')}: ${order.shopName}`}
              onError={() => setPhotoFailed(true)} />
          </ScrollView>
          <SecondaryButton label={t(big ? 'billSmaller' : 'billBigger')}
            icon={big ? 'magnify-minus-outline' : 'magnify-plus-outline'} onPress={() => setBig(!big)} />
          <PrimaryButton label={sharing ? t('loading') : t('shareBill')} icon="share-variant"
            disabled={sharing} onPress={() => { void share(); }} />
          <Caption>{t('billShareHint')}</Caption>
          {shareFailed ? <Notice tone="warn" icon="alert-circle-outline">{t('billShareFailed')}</Notice> : null}
        </>
      )}
    </Screen>
  );
}
