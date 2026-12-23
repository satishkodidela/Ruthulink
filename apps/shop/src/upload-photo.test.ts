const mockUpload = jest.fn();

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
    demoShops: [{ id: 's1', name: 'Demo Shop' }],
    inferMimeType: () => 'image/jpeg',
    queueAction: jest.fn(),
    rupees: (paise: number) => String(Math.round(paise / 100)),
    uploadFileWithVerification: (...args: unknown[]) => mockUpload(...args),
  };
});

import { uploadPhoto, uploadWarningKey, type UploadVerification } from './lib';

const photo = { uri: 'file:///licence.jpg', name: 'licence.jpg', mimeType: 'image/jpeg' };
const check = (patch: Partial<UploadVerification>): UploadVerification => ({
  status: 'pass', score: 90, flags: [], width: 1000, height: 800,
  duplicate: false, purpose: 'shop_licence', ...patch,
});

describe('uploadPhoto (#656)', () => {
  beforeEach(() => mockUpload.mockReset());

  it('forwards purpose and returns url + verification', async () => {
    mockUpload.mockResolvedValue({ url: '/files/1', verification: check({ status: 'warn' }) });
    await expect(uploadPhoto(photo, 'shop_licence')).resolves.toEqual({
      url: '/files/1', verification: check({ status: 'warn' }),
    });
    expect(mockUpload).toHaveBeenCalledWith(photo, 'shop_licence');
  });

  it('defaults purpose to other', async () => {
    mockUpload.mockResolvedValue({ url: '/files/1', verification: null });
    await uploadPhoto(photo);
    expect(mockUpload).toHaveBeenCalledWith(photo, 'other');
  });

  it('failed upload is url null (callers keep the previous photo, #653)', async () => {
    mockUpload.mockResolvedValue(null);
    await expect(uploadPhoto(photo, 'bill')).resolves.toEqual({ url: null, verification: null });
  });
});

describe('uploadWarningKey (#656)', () => {
  it('maps warn/manual_review/duplicate, duplicate wins, pass/null stay quiet', () => {
    expect(uploadWarningKey(check({ status: 'warn' }))).toBe('uploadQualityWarn');
    expect(uploadWarningKey(check({ status: 'manual_review' }))).toBe('uploadQualityManualReview');
    expect(uploadWarningKey(check({ status: 'warn', duplicate: true }))).toBe('uploadQualityDuplicate');
    expect(uploadWarningKey(check({}))).toBeNull();
    expect(uploadWarningKey(null)).toBeNull();
    expect(uploadWarningKey(undefined)).toBeNull();
  });
});
