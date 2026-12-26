import { useState } from 'react';
import { licenceError, type LicenceInput } from './licence';

/**
 * Record a renewed licence on a shop or driver card (#839). Closed until it
 * is needed, so the approvals list stays short.
 */
export function LicenceForm(props: {
  id: string;
  name: string;
  number: string;
  minLength?: number;
  onSave: (input: LicenceInput) => void;
}) {
  const [number, setNumber] = useState(props.number);
  const [expiry, setExpiry] = useState('');
  const [error, setError] = useState('');
  const save = () => {
    const input = { number: number.trim(), expiry };
    const problem = licenceError(input, props.minLength);
    setError(problem ?? '');
    if (!problem) props.onSave(input);
  };
  return (
    <details style={{ marginTop: 12 }}>
      <summary>Record a renewed licence</summary>
      <p className="hint">Check the renewed licence itself first. The change is saved in the audit log.</p>
      <div className="inline-form">
        <div className="field">
          <label htmlFor={`licence-no-${props.id}`}>Licence number</label>
          <input id={`licence-no-${props.id}`} type="text" maxLength={80} value={number}
            onChange={(e) => setNumber(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={`licence-until-${props.id}`}>New expiry date</label>
          <input id={`licence-until-${props.id}`} type="date" value={expiry}
            onChange={(e) => setExpiry(e.target.value)} />
        </div>
        <button type="button" className="secondary" onClick={save}
          aria-label={`Save renewed licence for ${props.name}`}>
          Save licence
        </button>
      </div>
      {error ? <p className="error" role="alert">{error}</p> : null}
    </details>
  );
}
