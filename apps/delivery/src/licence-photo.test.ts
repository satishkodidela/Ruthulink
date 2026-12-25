import { nextLicencePhoto } from './lib';

// #573: on Register, a failed licence-photo re-upload used to clear the
// already-uploaded photo (setPhoto(null)), so Submit then blocked with
// "licence photo required" until the driver uploaded again from scratch.
describe('nextLicencePhoto (#573)', () => {
  it('keeps the uploaded photo when a replacement upload fails', () => {
    expect(nextLicencePhoto('uploads/licence-a.jpg', { url: null, cancelled: false }))
      .toEqual({ photo: 'uploads/licence-a.jpg', state: 'failed' });
  });

  it('still reports failure when there is no photo yet', () => {
    expect(nextLicencePhoto(null, { url: null, cancelled: false }))
      .toEqual({ photo: null, state: 'failed' });
  });

  it('replaces the photo on a successful upload', () => {
    expect(nextLicencePhoto('uploads/licence-a.jpg', { url: 'uploads/licence-b.jpg', cancelled: false }))
      .toEqual({ photo: 'uploads/licence-b.jpg', state: '' });
  });

  it('keeps the current photo when the picker is cancelled', () => {
    expect(nextLicencePhoto('uploads/licence-a.jpg', { url: null, cancelled: true }))
      .toEqual({ photo: 'uploads/licence-a.jpg', state: '' });
  });

  // #765: permission denied for the chosen camera/gallery keeps the
  // uploaded photo but reports pickFailed so Register shows the
  // photoPickFailed permission notice instead of staying silent.
  it('keeps the uploaded photo and reports pickFailed when permission is denied', () => {
    expect(nextLicencePhoto('uploads/licence-a.jpg', { url: null, cancelled: false, pickFailed: true }))
      .toEqual({ photo: 'uploads/licence-a.jpg', state: 'pickFailed' });
  });

  it('reports pickFailed with no photo yet when permission is denied', () => {
    expect(nextLicencePhoto(null, { url: null, cancelled: false, pickFailed: true }))
      .toEqual({ photo: null, state: 'pickFailed' });
  });
});
