import React from 'react';
import { Caption, Card, Notice, SecondaryButton } from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import { DEMO_MODE, useSession } from '@rythulink/api';
import { ProfileScreen } from '../src/common-screens';
import { MY_DRIVER } from '../src/lib';
import { useDelivery } from '../src/store';
import { useLiveDriverProfile } from '../src/hooks';
import { OnlineCard } from '../src/OnlineCard';
import { UpiCard } from '../src/UpiCard';
import { VehicleCard } from '../src/VehicleCard';
import { profileRatingState } from '../src/profile-rating';

export default function Profile() {
  const { t } = useT();
  const driverName = useDelivery((s) => s.driverName);
  const sessionName = useSession((s) => s.name);
  const loggedIn = useSession((s) => s.loggedIn);
  const profileQuery = useLiveDriverProfile();
  const profile = profileQuery.data;
  // #496: loading/error used to make the rating card silently disappear.
  const ratingState = profileRatingState({
    demo: DEMO_MODE, loggedIn, profile, isError: profileQuery.isError,
  });
  return (
    <ProfileScreen
      titleKey="appDelivery"
      displayName={driverName || sessionName || (DEMO_MODE ? MY_DRIVER.name : t('appDelivery'))}
    >
      <OnlineCard index={2} />
      {/* #627: the registered vehicle/capacity/licence expiry offers and
          approval are matched against. Live profile when loaded, demo
          driver in demo mode; while loading/erroring the rating card below
          already says so, so no second loading claim here. */}
      {profile ? <VehicleCard index={3} driver={profile} />
        : DEMO_MODE ? <VehicleCard index={3} driver={MY_DRIVER} /> : null}
      {profile ? <UpiCard index={3} upiId={profile.upiId} /> : null}
      {ratingState !== 'hidden' ? (
        <Card index={4}>
          {ratingState === 'loading' ? <Caption>{t('loading')}</Caption> : null}
          {ratingState === 'error' ? (
            <>
              <Notice tone="warn" icon="alert-circle-outline">{t('errorGeneric')}</Notice>
              {/* #693: while the refetch runs the button reads loading and
                  is disabled, instead of looking tappable and dead. */}
              <SecondaryButton label={profileQuery.isFetching ? t('loading') : t('retry')} icon="refresh"
                disabled={profileQuery.isFetching}
                onPress={() => { void profileQuery.refetch(); }} />
            </>
          ) : null}
          {ratingState === 'rating' && profile?.rating !== undefined ? (
            <Caption>{t('driverRatingLine', {
              stars: profile.rating.toFixed(1), count: profile.ratingCount ?? 0,
            })}</Caption>
          ) : null}
          {ratingState === 'none' ? <Caption>{t('driverNoRatings')}</Caption> : null}
        </Card>
      ) : null}
    </ProfileScreen>
  );
}
