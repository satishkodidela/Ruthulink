// handle@psp, e.g. ramu.agro@okaxis. Kept strict so a malformed id never
// reaches the UPI app. The server uses the same shape for a driver's id.
const VPA = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;

export function isUpiId(value: string | undefined | null): value is string {
  return Boolean(value && VPA.test(value.trim()));
}
