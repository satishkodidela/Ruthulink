/** Recording a renewed licence (#839): the checks before it is sent. */
export interface LicenceInput { number: string; expiry: string }

/** Why the form cannot be sent yet, or null when it can. */
export function licenceError(input: LicenceInput, minLength = 3, today: Date = new Date()): string | null {
  if (input.number.trim().length < minLength) return 'Enter the licence number.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expiry)) return 'Choose the new expiry date.';
  const end = new Date(`${input.expiry}T23:59:59`);
  if (Number.isNaN(end.getTime())) return 'Choose the new expiry date.';
  if (end < today) return 'This date has already passed.';
  return null;
}
