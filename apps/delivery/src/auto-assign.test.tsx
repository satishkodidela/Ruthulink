import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@rythulink/ui';
import { demoOrders, normaliseOrder } from '@rythulink/api';
import { TripCard } from './components';
import { errorKey, heldForMeSeconds } from './lib';

// Auto-assign (#49): a trip held only for this driver shows how long it is
// theirs and a button to pass it to the next driver.
describe('auto-assign offer for one driver (#49)', () => {
  const offer = demoOrders.find((o) => o.state === 'awaiting_driver')!;

  it('reads the server field and counts whole seconds left', () => {
    const until = '2026-12-24T10:00:30Z';
    expect(normaliseOrder({ id: 'x', offer_for_you_until: until })?.offerForYouUntil).toBe(until);
    expect(normaliseOrder({ id: 'x' })?.offerForYouUntil).toBeUndefined();
    const now = Date.parse('2026-12-24T10:00:00Z');
    expect(heldForMeSeconds({ offerForYouUntil: until }, now)).toBe(30);
    expect(heldForMeSeconds({ offerForYouUntil: until }, now + 29_500)).toBe(1);
    expect(heldForMeSeconds({ offerForYouUntil: until }, now + 30_000)).toBeNull();
    expect(heldForMeSeconds({ offerForYouUntil: 'not a date' }, now)).toBeNull();
    expect(heldForMeSeconds({}, now)).toBeNull();
  });

  it('shows the countdown and Pass only while the trip is held for this driver', async () => {
    const onPass = jest.fn();
    const held = { ...offer, offerForYouUntil: new Date(Date.now() + 45_000).toISOString() };
    const view = await render(
      <ThemeProvider accent="delivery">
        <TripCard order={held} onPress={() => undefined} onAccept={() => undefined} onPass={onPass} />
      </ThemeProvider>,
    );
    expect(screen.getByText(/Only for you · 4[45] s/)).toBeTruthy();
    expect(screen.getByLabelText(/Offered only to you for 4[45] more seconds/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Pass to next driver'));
    expect(onPass).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('shows neither for a trip open to everyone or an ended window', async () => {
    const ended = { ...offer, offerForYouUntil: new Date(Date.now() - 1_000).toISOString() };
    await render(
      <ThemeProvider accent="delivery">
        <TripCard order={offer} onAccept={() => undefined} onPass={() => undefined} />
        <TripCard order={ended} onAccept={() => undefined} onPass={() => undefined} />
      </ThemeProvider>,
    );
    expect(screen.queryByText(/Only for you/)).toBeNull();
    expect(screen.queryByText('Pass to next driver')).toBeNull();
  });

  it('explains a refused accept on a trip held for someone else', () => {
    expect(errorKey(409, 'Trip is offered to another driver right now')).toBe('errOfferedToOther');
    expect(errorKey(409, 'This trip is not waiting for your answer')).toBe('errTripTaken');
  });
});
