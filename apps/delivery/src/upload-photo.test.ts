const mockUpload = jest.fn();
const mockCamera = jest.fn();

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
    api: jest.fn(),
    apiOrQueue: jest.fn(),
    DEMO_MODE: false,
    demoDrivers: [{ id: 'd1', name: 'Demo Driver' }],
    demoShops: [],
    haversineKm: () => 0,
    inferMimeType: () => 'image/jpeg',
    queueAction: jest.fn(),
    rupees: (paise: number) => String(Math.round(paise / 100)),
    uploadFileWithVerification: (...args: unknown[]) => mockUpload(...args),
  };
});

jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  launchCameraAsync: (...args: unknown[]) => mockCamera(...args),
  launchImageLibraryAsync: jest.fn(),
}));

import { pickAndUploadPhoto, uploadWarningKey, type UploadVerification } from './lib';

const check = (patch: Partial<UploadVerification>): UploadVerification => ({
  status: 'pass', score: 90, flags: [], width: 1000, height: 800,
  duplicate: false, purpose: 'driver_licence', ...patch,
});

describe('pickAndUploadPhoto (#656)', () => {
  beforeEach(() => {
    mockUpload.mockReset();
    mockCamera.mockReset();
    mockCamera.mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///licence.jpg', fileName: 'licence.jpg', mimeType: 'image/jpeg' }],
    });
  });

  it('forwards purpose and returns url + verification', async () => {
    mockUpload.mockResolvedValue({ url: '/files/1', verification: check({ status: 'warn' }) });
    await expect(pickAndUploadPhoto('driver_licence')).resolves.toEqual({
      url: '/files/1', cancelled: false, verification: check({ status: 'warn' }),
    });
    expect(mockUpload).toHaveBeenCalledWith(
      { uri: 'file:///licence.jpg', name: 'licence.jpg', mimeType: 'image/jpeg' },
      'driver_licence',
    );
  });

  it('cancelled pick uploads nothing', async () => {
    mockCamera.mockResolvedValue({ canceled: true, assets: [] });
    await expect(pickAndUploadPhoto('loading')).resolves.toEqual({
      url: null, cancelled: true, verification: null,
    });
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('failed upload is url null, not cancelled (nextLicencePhoto keeps previous)', async () => {
    mockUpload.mockResolvedValue(null);
    await expect(pickAndUploadPhoto('handover')).resolves.toEqual({
      url: null, cancelled: false, verification: null,
    });
  });
});

describe('uploadWarningKey (#656)', () => {
  it('maps warn/manual_review/duplicate, duplicate wins, pass/null stay quiet', () => {
    expect(uploadWarningKey(check({ status: 'warn' }))).toBe('uploadQualityWarn');
    expect(uploadWarningKey(check({ status: 'manual_review' }))).toBe('uploadQualityManualReview');
    expect(uploadWarningKey(check({ status: 'manual_review', duplicate: true })))
      .toBe('uploadQualityDuplicate');
    expect(uploadWarningKey(check({}))).toBeNull();
    expect(uploadWarningKey(null)).toBeNull();
  });
});
