import { ApiError } from './client';
import { savedLoginRoute } from './saved-login';
import { useSession } from './session';

const base = { demo: false, noProfileRoute: '/claim' as const, hydrated: Promise.resolve() };
const failing = (e: unknown) => jest.fn(async () => { throw e; });

describe('savedLoginRoute', () => {
  beforeEach(() => { useSession.getState().logout(); });

  it('stays on sign-in when nobody is signed in, without asking the server', async () => {
    const fetchProfile = jest.fn();
    expect(await savedLoginRoute({ ...base, fetchProfile })).toBeNull();
    expect(fetchProfile).not.toHaveBeenCalled();
  });

  it('waits for the saved session before deciding', async () => {
    const hydrated = new Promise<void>((done) => {
      setTimeout(() => { useSession.setState({ loggedIn: true }); done(); }, 5);
    });
    expect(await savedLoginRoute({ ...base, hydrated, fetchProfile: async () => ({ approved: true }) })).toBe('/home');
  });

  it('opens Waiting until approved, and the next step when there is no profile', async () => {
    useSession.setState({ loggedIn: true });
    expect(await savedLoginRoute({ ...base, fetchProfile: async () => ({ approved: false }) })).toBe('/waiting');
    expect(await savedLoginRoute({ ...base, fetchProfile: failing(new ApiError(404, 'none')) })).toBe('/claim');
    expect(await savedLoginRoute({
      ...base, noProfileRoute: '/register', fetchProfile: failing(new ApiError(404, 'none')),
    })).toBe('/register');
  });

  it('asks to sign in again when the server ended the login', async () => {
    useSession.setState({ loggedIn: true });
    expect(await savedLoginRoute({ ...base, fetchProfile: failing(new ApiError(401, 'expired')) })).toBeNull();
  });

  it('opens Home with no network, so a weak signal never asks for the password', async () => {
    useSession.setState({ loggedIn: true });
    expect(await savedLoginRoute({ ...base, fetchProfile: failing(new TypeError('Network request failed')) })).toBe('/home');
  });

  it('still opens the form when the phone storage fails', async () => {
    expect(await savedLoginRoute({
      ...base, hydrated: Promise.reject(new Error('storage')), fetchProfile: jest.fn(),
    })).toBeNull();
  });
});
