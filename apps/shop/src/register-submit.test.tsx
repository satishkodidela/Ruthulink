import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import Register from '../app/register';

// The old screen submitted via the offline queue (syncActionDetailed ->
// 'queued' when the network failed) and still marked the session logged in
// and routed to /waiting, so the owner waited for approval of a registration
// the server never received (#462). These tests pin the claim flow's rule:
// registration is a direct API call; only a real server answer moves on.
const mockApi = jest.fn();
const mockReplace = jest.fn();
const mockSessionSet = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn() }),
}));

jest.mock('expo-location', () => ({
  requestForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(),
  Accuracy: { High: 4, Balanced: 3 },
}));

jest.mock('@rythulink/api', () => {
  class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
  return {
    ApiError,
    DEMO_MODE: false,
    SURYAPET_MANDALS: [{ name: 'Suryapet', lat: 17.15, lng: 79.62 }],
    nearestMandal: () => ({ name: 'Suryapet', lat: 17.15, lng: 79.62 }),
    isNetworkError: (e: unknown) => !(e instanceof ApiError),
    api: (...args: unknown[]) => mockApi(...args),
    useSession: () => ({ phone: '', set: mockSessionSet }),
  };
});

// Pre-fix path: a queued (offline) registration. Kept mocked so this test
// fails against the old screen instead of crashing on the queue.
jest.mock('../src/lib', () => ({
  MY_SHOP: {
    name: 'Demo Shop', authorisationNo: 'DEMO123', authorisationExpiry: '2099-01-01',
    upiId: 'demo@okbank', lat: 17.15, lng: 79.62, villageName: 'Suryapet',
  },
  pickPhoto: jest.fn(async () => null),
  uploadPhoto: jest.fn(async () => ({ url: null, verification: null })),
  uploadWarningKey: jest.fn(() => null),
  syncActionDetailed: jest.fn(async () => ({ result: 'queued' })),
}));

const { ApiError } = jest.requireMock('@rythulink/api') as {
  ApiError: new (status: number, message: string) => Error;
};

async function renderAndSubmit() {
  const view = await render(
    <SafeAreaProvider initialMetrics={{
      frame: { x: 0, y: 0, width: 390, height: 844 },
      insets: { top: 47, left: 0, right: 0, bottom: 34 },
    }}>
      <ThemeProvider accent="shop">
        <Register />
      </ThemeProvider>
    </SafeAreaProvider>,
  );
  const expiry = new Date(Date.now() + 365 * 86_400_000);
  const expiryDigits = [
    expiry.getFullYear(),
    String(expiry.getMonth() + 1).padStart(2, '0'),
    String(expiry.getDate()).padStart(2, '0'),
  ].join('');
  await act(async () => {
    fireEvent.changeText(view.getByLabelText('Shop name'), 'Test Agro Traders');
    fireEvent.changeText(view.getByLabelText('Authorisation / licence number'), 'LIC12345');
    fireEvent.changeText(view.getByLabelText('Expiry date'), expiryDigits);
    fireEvent.changeText(
      view.getByLabelText('Your UPI ID (farmers pay you directly)'), 'testagro@okbank');
    fireEvent.press(view.getByLabelText('Suryapet'));
  });
  expect(view.getByText('Location set to Suryapet mandal')).toBeTruthy();
  await act(async () => {
    fireEvent.press(view.getByLabelText('Submit for approval'));
  });
  return view;
}

describe('shop register submit (#462)', () => {
  beforeEach(() => {
    mockApi.mockReset();
    mockReplace.mockClear();
    mockSessionSet.mockClear();
  });

  it('offline: stays on the form with a network error, never routes to waiting', async () => {
    mockApi.mockRejectedValue(new Error('network down'));
    await renderAndSubmit();
    await waitFor(() => {
      expect(screen.getByText('No internet, or the server is waking up. Please try again.'))
        .toBeTruthy();
    });
    expect(mockReplace).not.toHaveBeenCalledWith('/waiting');
    expect(mockSessionSet).not.toHaveBeenCalled();
    // Form values are intact so the owner can retry when internet returns.
    expect(screen.getByLabelText('Shop name').props.value).toBe('Test Agro Traders');
  });

  it('server success: routes to waiting for approval', async () => {
    mockApi.mockResolvedValue({ id: 'shop-1', status: 'pending' });
    await renderAndSubmit();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/waiting'));
    expect(mockApi).toHaveBeenCalledWith('/shops/register', expect.objectContaining({
      method: 'POST',
    }));
  });

  it('already registered (409): routes to waiting, no error shown', async () => {
    mockApi.mockRejectedValue(new ApiError(409, 'already registered'));
    await renderAndSubmit();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/waiting'));
    expect(screen.queryByText('No internet, or the server is waking up. Please try again.'))
      .toBeNull();
  });
});
