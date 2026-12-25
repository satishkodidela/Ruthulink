import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { PhotoFrame, ThemeProvider } from '@rythulink/ui';

describe('PhotoFrame (#803)', () => {
  it('names the photo, and offers a retry in place of a photo that did not load', async () => {
    await render(<ThemeProvider accent="shop"><PhotoFrame uri="https://x.test/a.jpg" label="Bag" failedLabel="Try again" /></ThemeProvider>);
    await fireEvent(screen.getByLabelText('Bag'), 'error');
    expect(screen.queryByLabelText('Bag')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Try again'));
    expect(screen.getByLabelText('Bag')).toBeTruthy();
  });
});
