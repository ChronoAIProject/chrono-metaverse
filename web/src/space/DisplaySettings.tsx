import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { RenderEffects } from '../viewer/renderEffects';
import { ThemeToggle } from './controls';

/** 同一时刻只展开一个查看面板，键盘关闭后把焦点交还触发按钮。 */
export function ViewerPanel({
  label,
  children,
  className = '',
  collapsedStatus,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly className?: string;
  readonly collapsedStatus?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    const another = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', keyboard);
    document.addEventListener('viewer-panel', another);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', keyboard);
      document.removeEventListener('viewer-panel', another);
    };
  }, [open, id]);
  return (
    <div ref={root} className={`viewer-panel ${className}`} data-open={open}>
      <button
        ref={trigger}
        type="button"
        className="viewer-panel__trigger"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          if (!open) document.dispatchEvent(new CustomEvent('viewer-panel', { detail: id }));
          setOpen(!open);
        }}
      >
        {label}
        <span aria-hidden="true">{open ? '⌃' : '⌄'}</span>
      </button>
      {!open && collapsedStatus && (
        <p className="viewer-panel__status" role="status">
          {collapsedStatus}
        </p>
      )}
      <section hidden={!open} id={id} className="viewer-panel__body" aria-label={label}>
        <div className="viewer-panel__heading">
          <strong>{label}</strong>
          <button
            type="button"
            aria-label={`关闭${label}`}
            onClick={() => {
              setOpen(false);
              trigger.current?.focus();
            }}
          >
            ×
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

export function SettingSection({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="viewer-panel__section">
      <h2>{label}</h2>
      {children}
    </div>
  );
}

/** 画质偏好只随当前页面存在，既不写入空间，也不改分享链接。 */
export function useRenderEffects() {
  const [renderEffects, setRenderEffects] = useState<RenderEffects>({ taa: false, ao: false });
  const [fallback, onEffectsFallback] = useState<string | null>(null);
  return { renderEffects, setRenderEffects, fallback, onEffectsFallback };
}

const effects = [
  { key: 'taa', label: '时间抗锯齿', hint: '减少移动时细小边缘的闪烁' },
  { key: 'ao', label: '环境遮蔽', hint: '加深墙角和物体接触处的阴影' },
] as const;

export function DisplaySettings({
  children,
  settings: { renderEffects, setRenderEffects, fallback },
}: {
  readonly children: ReactNode;
  readonly settings: ReturnType<typeof useRenderEffects>;
}) {
  const id = useId();
  return (
    <ViewerPanel label="显示设置" collapsedStatus={fallback}>
      {children}
      <SettingSection label="画质">
        {effects.map(({ key, label, hint }) => (
          <label key={key} className="viewer-panel__effect">
            <input
              type="checkbox"
              checked={renderEffects[key]}
              aria-labelledby={id + key}
              aria-describedby={id + key + '-hint'}
              onChange={(event) =>
                setRenderEffects({ ...renderEffects, [key]: event.target.checked })
              }
            />
            <span id={id + key}>{label}</span>
            <small id={id + key + '-hint'}>{hint}</small>
          </label>
        ))}
        {fallback && (
          <p role="status" className="viewer-panel__fallback">
            {fallback}
          </p>
        )}
      </SettingSection>
      <SettingSection label="界面外观">
        <ThemeToggle />
      </SettingSection>
    </ViewerPanel>
  );
}
