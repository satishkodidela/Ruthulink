// #655: open the driver-tracking map link, reporting failure
// instead of swallowing it so the screen can show an error notice.
export async function openDriverMap(
  url: string,
  open: (url: string) => Promise<unknown>,
): Promise<boolean> {
  try {
    await open(url);
    return true;
  } catch {
    return false;
  }
}
