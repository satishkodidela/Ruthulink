import { ApiError } from './client';
import { useSession } from './session';

/**
 * Where the shop and driver apps open when the phone still holds a login.
 * The session was always saved, but the sign-in screen never looked at it,
 * so the owner or driver typed the password again at every opening.
 *
 * Resolves the route to open, or null to stay on the sign-in screen.
 */
export async function savedLoginRoute(deps: {
  /** Resolves once the saved session has been read from the phone. */
  hydrated: Promise<void>;
  demo: boolean;
  fetchProfile: () => Promise<{ approved: boolean }>;
  /** Signed in, but no shop or driver profile yet. */
  noProfileRoute: '/claim' | '/register';
}): Promise<'/home' | '/waiting' | '/claim' | '/register' | null> {
  await deps.hydrated.catch(() => undefined);
  if (!useSession.getState().loggedIn) return null;
  if (deps.demo) return '/home';
  try {
    return (await deps.fetchProfile()).approved ? '/home' : '/waiting';
  } catch (e) {
    // The server ended this login (401): the app logs out, so ask again.
    if (!useSession.getState().loggedIn || (e instanceof ApiError && e.status === 401)) return null;
    if (e instanceof ApiError && e.status === 404) return deps.noProfileRoute;
    return '/home'; // no network or a server fault: Home shows its own retry
  }
}
