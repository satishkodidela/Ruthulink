import React from 'react';
import { render, screen, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import { ApiError, useSession } from '@rythulink/api';
import Index from '../app/index';

// Virtual-user finding: the owner typed the password again at every opening,
// although the phone had kept the login.
const mockReplace = jest.fn();
const mockFetchMyShop = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn() }),
}));
jest.mock('@rythulink/api', () => ({
  ...jest.requireActual('@rythulink/api'),
  DEMO_MODE: false,
  fetchMyShop: () => mockFetchMyShop(),
}));
let mockSaved = false;
jest.mock('../src/persist', () => ({
  initAppPersistence: async () => {
    const { useSession: session } = jest.requireActual('@rythulink/api');
    session.setState({ loggedIn: mockSaved });
  },
}));

const open = () => render(
  <SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 },
  }}>
    <ThemeProvider accent="shop"><Index /></ThemeProvider>
  </SafeAreaProvider>,
);

describe('opening the shop app', () => {
  beforeEach(() => { mockReplace.mockReset(); mockFetchMyShop.mockReset(); useSession.setState({ loggedIn: false }); });

  it('goes straight to Home when the phone holds the login, with no password box', async () => {
    mockSaved = true;
    mockFetchMyShop.mockResolvedValue({ approved: true });
    await open();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/home'));
    expect(screen.queryByTestId('password')).toBeNull();
  });

  it('shows the sign-in form when nobody is signed in', async () => {
    mockSaved = false;
    await open();
    await waitFor(() => expect(screen.getByTestId('password')).toBeTruthy());
    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockFetchMyShop).not.toHaveBeenCalled();
  });

  it('shows the form again when the server ended the login', async () => {
    mockSaved = true;
    mockFetchMyShop.mockRejectedValue(new ApiError(401, 'expired'));
    await open();
    await waitFor(() => expect(screen.getByTestId('password')).toBeTruthy());
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
