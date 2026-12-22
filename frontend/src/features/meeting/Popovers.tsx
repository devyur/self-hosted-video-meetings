import { useState, type FormEvent } from 'react';
import { Icon } from '../../components/Icon';
import type { DeviceLists } from '../../services/media/MediaService';
import { DeviceSelects } from '../room/DeviceSelects';
import type { DeviceChoice } from '../room/useLocalMedia';
import { MicMeter } from '../../components/Video';

export function DevicesPopover(props: {
  devices: DeviceLists;
  choice: DeviceChoice;
  onChange: (choice: DeviceChoice) => void;
  canChooseSpeaker: boolean;
  level: number;
  onClose: () => void;
}) {
  return (
    <div className="card popover" role="dialog" aria-label="Devices">
      <div className="popover-head">
        <strong style={{ fontSize: 15 }}>Devices</strong>
        <button type="button" className="icon-btn plain" aria-label="Close" onClick={props.onClose}>
          <Icon name="close" />
        </button>
      </div>
      <DeviceSelects
        devices={props.devices}
        choice={props.choice}
        onChange={props.onChange}
        canChooseSpeaker={props.canChooseSpeaker}
      />
      <MicMeter level={props.level} bars={10} />
    </div>
  );
}

export function NamePopover(props: { name: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const [value, setValue] = useState(props.name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) {
      setError('Enter a name so others know who you are.');
      return;
    }
    setSaving(true);
    try {
      await props.onSave(value.trim());
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change your name.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="card popover" role="dialog" aria-label="Change display name" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor="rename-input">Display name</label>
        <input
          id="rename-input"
          aria-describedby="rename-hint"
          value={value}
          maxLength={60}
          onChange={(e) => setValue(e.target.value)}
          autoFocus
          aria-invalid={error ? true : undefined}
        />
        <span id="rename-hint" className={error ? 'error-text' : 'hint'}>
          {error ?? 'Changes right away. Nobody is notified.'}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="btn" style={{ flex: 1 }} onClick={props.onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" style={{ flex: 1 }} disabled={saving}>
          Save
        </button>
      </div>
    </form>
  );
}
