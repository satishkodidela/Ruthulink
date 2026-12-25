import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@rythulink/ui';
import { useLangStore } from '@rythulink/i18n';
import { LicenceRenewalNotice } from './licence-renewal-notice';

/**
 * #790: the expired-licence warning said "renew it" with no next step,
 * but the app cannot record a renewed licence — the owner was stuck.
 * The notice must explain the support path (EN+TE) and stay hidden
 * while the licence is healthy.
 */
describe('LicenceRenewalNotice (#790 renewal next step)', () => {
  afterEach(() => useLangStore.setState({ lang: 'en' }));

  it('EN expired: warning + contact-support next step + support action', async () => {
    useLangStore.setState({ lang: 'en' });
    const onSupport = jest.fn();
    await render(
      <ThemeProvider accent="shop">
        <LicenceRenewalNotice daysLeft={-3} onSupport={onSupport} />
      </ThemeProvider>,
    );
    expect(screen.getByText(/Your licence has expired/)).toBeTruthy();
    expect(screen.getByText(/contact support with your renewed licence/i)).toBeTruthy();
    expect(screen.getByText(/Orders stay paused/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Support & grievance'));
    expect(onSupport).toHaveBeenCalledTimes(1);
  });

  it('EN expiring soon: renew-before-expiry guidance, no paused claim', async () => {
    useLangStore.setState({ lang: 'en' });
    await render(
      <ThemeProvider accent="shop">
        <LicenceRenewalNotice daysLeft={10} onSupport={jest.fn()} />
      </ThemeProvider>,
    );
    expect(screen.getByText(/expires in 10 days/)).toBeTruthy();
    expect(screen.getByText(/Renew before it expires/)).toBeTruthy();
    expect(screen.queryByText(/Orders stay paused/)).toBeNull();
  });

  it('healthy or unknown licence: renders nothing', async () => {
    useLangStore.setState({ lang: 'en' });
    await render(
      <ThemeProvider accent="shop">
        <LicenceRenewalNotice daysLeft={90} onSupport={jest.fn()} />
      </ThemeProvider>,
    );
    expect(screen.queryByText(/licence/i)).toBeNull();
    await render(
      <ThemeProvider accent="shop">
        <LicenceRenewalNotice daysLeft={null} onSupport={jest.fn()} />
      </ThemeProvider>,
    );
    expect(screen.queryByText(/licence/i)).toBeNull();
  });

  it('TE expired: same next step in Telugu', async () => {
    useLangStore.setState({ lang: 'te' });
    const onSupport = jest.fn();
    await render(
      <ThemeProvider accent="shop">
        <LicenceRenewalNotice daysLeft={-1} onSupport={onSupport} />
      </ThemeProvider>,
    );
    expect(screen.getByText(/మీ లైసెన్స్ గడువు ముగిసింది/)).toBeTruthy();
    expect(screen.getByText(/మద్దతును సంప్రదించండి/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('మద్దతు & ఫిర్యాదు'));
    expect(onSupport).toHaveBeenCalledTimes(1);
  });
});
