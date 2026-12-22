import { Icon } from '../../components/Icon';

interface ControlBarProps {
  micOn: boolean;
  camOn: boolean;
  layout: 'grid' | 'focus';
  panelOpen: boolean;
  popover: 'devices' | 'name' | null;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onToggleDevices: () => void;
  onToggleLayout: () => void;
  onTogglePanel: () => void;
  onToggleName: () => void;
  onLeave: () => void;
}

export function ControlBar(props: ControlBarProps) {
  const { micOn, camOn, layout, panelOpen, popover } = props;
  return (
    <nav className="control-bar" aria-label="Meeting controls">
      <div className="control-group">
        <button type="button" className={micOn ? 'control' : 'control off'} aria-pressed={!micOn} onClick={props.onToggleMic}>
          <Icon name={micOn ? 'mic' : 'micOff'} />
          {micOn ? 'Mute' : 'Unmute'}
        </button>
        <button type="button" className={camOn ? 'control' : 'control off'} aria-pressed={!camOn} onClick={props.onToggleCam}>
          <Icon name={camOn ? 'video' : 'videoOff'} />
          {camOn ? 'Stop video' : 'Start video'}
        </button>
        <button
          type="button"
          className={popover === 'devices' ? 'control active' : 'control'}
          aria-expanded={popover === 'devices'}
          onClick={props.onToggleDevices}
        >
          <Icon name="sliders" />
          Devices
        </button>
      </div>
      <div className="control-group">
        <button type="button" className="control" onClick={props.onToggleLayout}>
          <Icon name="grid" />
          {layout === 'grid' ? 'Focus' : 'Grid'}
        </button>
        <button type="button" className={panelOpen ? 'control active' : 'control'} aria-pressed={panelOpen} onClick={props.onTogglePanel}>
          <Icon name="chat" />
          Chat
        </button>
        <button
          type="button"
          className={popover === 'name' ? 'control active' : 'control'}
          aria-expanded={popover === 'name'}
          onClick={props.onToggleName}
        >
          <Icon name="user" />
          Name
        </button>
      </div>
      <button type="button" className="control leave" onClick={props.onLeave}>
        <Icon name="leave" />
        Leave
      </button>
    </nav>
  );
}
