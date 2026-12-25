import { serverUrl, type Order, type OrderState } from '@rythulink/api';

type BillOrder = Pick<Order, 'state' | 'billPhotoUrl'>;

/** The farmer has the bags, or the order is being looked into: this is when
 *  a missing bill matters. Before that the shop may still be making it. */
const BILL_EXPECTED: OrderState[] = ['collected', 'delivered', 'disputed'];

/** The bill's address, or null when there is nothing this app can open. */
export function billUrl(order: Pick<Order, 'billPhotoUrl'>): string | null {
  const v = order.billPhotoUrl;
  return v && (/^https?:\/\//.test(v) || v.startsWith('/')) ? serverUrl(v) : null;
}

export function billStatus(order: BillOrder): 'ready' | 'missing' | null {
  if (billUrl(order)) return 'ready';
  return BILL_EXPECTED.includes(order.state) ? 'missing' : null;
}

/** Copies made for sharing live in their own folder, so they can be removed. */
const FOLDER = 'shared-bills';

// Loaded on the tap, like the camera: an app build without these modules
// still opens, and only says that sharing did not work.
const files = () => require('expo-file-system') as typeof import('expo-file-system');
const sharing = () => require('expo-sharing') as typeof import('expo-sharing');

/** Remove bill copies left on this phone (next share, and on logout). */
export function clearSharedBills(): void {
  try {
    const { Directory, Paths } = files();
    const folder = new Directory(Paths.cache, FOLDER);
    if (folder.exists) folder.delete();
  } catch { /* nothing was shared from this phone */ }
}

/**
 * Hand the bill to WhatsApp or any other app through the phone's own share
 * sheet. The photo itself is sent, never the server link: a link would let
 * anyone who gets it open the bill from RUTHU, and would stop working later.
 */
export async function shareBill(url: string, orderId: string, title: string): Promise<boolean> {
  try {
    const { Directory, File, Paths } = files();
    const { isAvailableAsync, shareAsync } = sharing();
    if (!(await isAvailableAsync())) return false;
    clearSharedBills();
    const folder = new Directory(Paths.cache, FOLDER);
    folder.create({ intermediates: true, idempotent: true });
    const copy = await File.downloadFileAsync(
      url, new File(folder, `bill-${orderId.slice(0, 8)}.jpg`), { idempotent: true });
    await shareAsync(copy.uri, { mimeType: 'image/jpeg', dialogTitle: title });
    return true;
  } catch {
    return false;
  }
}
