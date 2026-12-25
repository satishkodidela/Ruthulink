import { readFileSync } from 'fs';
import { join } from 'path';

// #765: Register's licence photo was camera-only — pickPhotoAsset opened
// the camera whenever permission was granted, cancelling returned null,
// and the gallery was reached only on camera error, so a licence photo
// already on the phone could not be chosen. Register now offers camera
// and gallery as two choices; the chosen source alone opens, cancelling
// either is a quiet cancel (existing photo kept via nextLicencePhoto),
// and permission denied for the chosen source is a failure the screen
// announces (photoPickFailed), not silence. Callers that pass no source
// (trip photos) keep the old camera-first, gallery-on-refusal flow.
const mockCameraPerm = jest.fn();
const mockLibraryPerm = jest.fn();
const mockLaunchCamera = jest.fn();
const mockLaunchLibrary = jest.fn();
const mockUploadFile = jest.fn();

jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: (...args: unknown[]) => mockCameraPerm(...args),
  requestMediaLibraryPermissionsAsync: (...args: unknown[]) => mockLibraryPerm(...args),
  launchCameraAsync: (...args: unknown[]) => mockLaunchCamera(...args),
  launchImageLibraryAsync: (...args: unknown[]) => mockLaunchLibrary(...args),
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
    api: jest.fn(),
    apiOrQueue: jest.fn(),
    demoDrivers: [{ id: 'd1' }],
    demoShops: [{ id: 's1', distanceKm: 1 }],
    haversineKm: () => 0,
    inferMimeType: () => 'image/jpeg',
    queueAction: jest.fn(),
    rupees: (paise: number) => String(paise / 100),
    uploadFile: (...args: unknown[]) => mockUploadFile(...args),
  };
});

import { pickAndUploadPhoto, pickPhotoAsset } from './lib';

const granted = { status: 'granted' };
const denied = { status: 'denied' };
const asset = { canceled: false, assets: [{ uri: 'file:///tmp/licence.jpg', fileName: 'licence.jpg', mimeType: 'image/jpeg' }] };
const picked = {
  kind: 'picked',
  photo: { uri: 'file:///tmp/licence.jpg', name: 'licence.jpg', mimeType: 'image/jpeg' },
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe('pickPhotoAsset source selection (#765)', () => {
  it('camera choice opens only the camera', async () => {
    mockCameraPerm.mockResolvedValue(granted);
    mockLaunchCamera.mockResolvedValue(asset);
    await expect(pickPhotoAsset('camera')).resolves.toEqual(picked);
    expect(mockLibraryPerm).not.toHaveBeenCalled();
    expect(mockLaunchLibrary).not.toHaveBeenCalled();
  });

  it('gallery choice opens only the gallery, no camera permission asked', async () => {
    mockLibraryPerm.mockResolvedValue(granted);
    mockLaunchLibrary.mockResolvedValue(asset);
    await expect(pickPhotoAsset('gallery')).resolves.toEqual(picked);
    expect(mockCameraPerm).not.toHaveBeenCalled();
    expect(mockLaunchCamera).not.toHaveBeenCalled();
  });

  it('cancelling the camera is a quiet cancel, no gallery fall-through', async () => {
    mockCameraPerm.mockResolvedValue(granted);
    mockLaunchCamera.mockResolvedValue({ canceled: true, assets: null });
    await expect(pickPhotoAsset('camera')).resolves.toEqual({ kind: 'cancelled' });
    expect(mockLibraryPerm).not.toHaveBeenCalled();
  });

  it('cancelling the gallery is a quiet cancel, no camera fall-through', async () => {
    mockLibraryPerm.mockResolvedValue(granted);
    mockLaunchLibrary.mockResolvedValue({ canceled: true, assets: null });
    await expect(pickPhotoAsset('gallery')).resolves.toEqual({ kind: 'cancelled' });
    expect(mockCameraPerm).not.toHaveBeenCalled();
  });

  it('camera permission denied is a failure, not a silent cancel or gallery switch', async () => {
    mockCameraPerm.mockResolvedValue(denied);
    await expect(pickPhotoAsset('camera')).resolves.toEqual({ kind: 'failed' });
    expect(mockLaunchCamera).not.toHaveBeenCalled();
    expect(mockLibraryPerm).not.toHaveBeenCalled();
  });

  it('gallery permission denied is a failure, not a silent cancel', async () => {
    mockLibraryPerm.mockResolvedValue(denied);
    await expect(pickPhotoAsset('gallery')).resolves.toEqual({ kind: 'failed' });
    expect(mockLaunchLibrary).not.toHaveBeenCalled();
  });

  it('picker throwing for the chosen source is a failure the screen can announce', async () => {
    mockLibraryPerm.mockRejectedValue(new Error('no library'));
    await expect(pickPhotoAsset('gallery')).resolves.toEqual({ kind: 'failed' });
  });

  it('no source keeps the old flow: camera denied falls back to the gallery', async () => {
    mockCameraPerm.mockResolvedValue(denied);
    mockLibraryPerm.mockResolvedValue(granted);
    mockLaunchLibrary.mockResolvedValue(asset);
    await expect(pickPhotoAsset()).resolves.toEqual(picked);
  });

  it('no source with both permissions denied is a failure, not a silent cancel', async () => {
    mockCameraPerm.mockResolvedValue(denied);
    mockLibraryPerm.mockResolvedValue(denied);
    await expect(pickPhotoAsset()).resolves.toEqual({ kind: 'failed' });
  });
});

describe('pickAndUploadPhoto source threading (#765)', () => {
  it('gallery permission denied reports pickFailed so Register shows photoPickFailed', async () => {
    mockLibraryPerm.mockResolvedValue(denied);
    await expect(pickAndUploadPhoto('gallery'))
      .resolves.toEqual({ url: null, cancelled: false, pickFailed: true });
    expect(mockUploadFile).not.toHaveBeenCalled();
  });

  it('cancelling the gallery reports cancelled (Register keeps the uploaded photo)', async () => {
    mockLibraryPerm.mockResolvedValue(granted);
    mockLaunchLibrary.mockResolvedValue({ canceled: true, assets: null });
    await expect(pickAndUploadPhoto('gallery'))
      .resolves.toEqual({ url: null, cancelled: true, pickFailed: false });
    expect(mockUploadFile).not.toHaveBeenCalled();
  });

  it('a gallery pick uploads and returns the stored url', async () => {
    mockLibraryPerm.mockResolvedValue(granted);
    mockLaunchLibrary.mockResolvedValue(asset);
    mockUploadFile.mockResolvedValue('uploads/licence.jpg');
    await expect(pickAndUploadPhoto('gallery'))
      .resolves.toEqual({ url: 'uploads/licence.jpg', cancelled: false, pickFailed: false });
  });
});

describe('Register offers both licence-photo choices (#765)', () => {
  const register = readFileSync(join(__dirname, '..', 'app', 'register.tsx'), 'utf8');

  it('shows take-photo and choose-from-gallery buttons wired to their sources', () => {
    expect(register).toContain("label={t('takePhoto')} icon=\"camera-outline\"");
    expect(register).toContain("onPress={() => pickLicencePhoto('camera')}");
    expect(register).toContain("label={t('chooseFromGallery')} icon=\"image-outline\"");
    expect(register).toContain("onPress={() => pickLicencePhoto('gallery')}");
  });

  it('announces a pick failure with photoPickFailed', () => {
    expect(register).toContain("photoState === 'pickFailed' ? <Caption>{t('photoPickFailed')}</Caption>");
  });
});
