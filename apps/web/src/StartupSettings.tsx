/**
 * 编辑应用启动设置。
 * 编辑启动视觉偏好并导入本地媒体，区分未保存输入、预览和已保存状态；通过偏好存储模块验证及持久化。
 * EN: Edits startup appearance and media preferences. Edits startup visuals and imports local media while separating unsaved input, preview, and saved state, delegating validation/persistence to preference storage.
 */
import { observeReadingOverflow, useReadingRef } from './useOverflowFocusable';
import { ActionBar } from './ActionBar';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Modal } from './Modal';
import { RuntimeDiagnostics } from './RuntimeDiagnostics';
import { StartupVisual, startupAppearance } from './StartupTransition';
import {
  defaultStartupPreferences,
  importStartupFile,
  samePreferences,
  sameStartupMedia,
  saveStartupPreferences,
  useStartupPreferences,
  validateStartupMedia,
  type StartupPreferences,
  type StartupMediaUpload,
  type WorkbenchTheme,
} from './StartupPreferences';
import {
  readStartupDiagnostics,
  type StartupDiagnosticSnapshot,
  type StartupStage,
} from './StartupDiagnostics';
import './startup-settings.css';

const themeOptions: { value: WorkbenchTheme; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];
const styleOptions = [
  ['bloom', '柔光'],
  ['orbit', '环绕'],
  ['minimal', '简约'],
  ['media', '本地动画'],
] as const;

const stageLabels: Record<StartupStage, string> = {
  /**
   * 将启动诊断阶段转换为界面可读名称，原始阶段标识保持稳定。
   * EN: Map diagnostic stages to readable labels while retaining stable original IDs.
   */
  'launch-entry': '启动入口',
  'dependencies-ready': '依赖检查',
  'fingerprint-ready': '构建检查',
  'build-ready': '构建就绪',
  'window-visible': '窗口显示',
  'backend-ready': '本机服务',
  'web-loaded': '工作台加载',
  'preferences-ready': '外观偏好',
  'auth-ready': '登录就绪',
  'lists-ready': '首批历史',
  'messages-ready': '首批消息',
  'media-ready': '动画就绪',
};

type FieldKey = Exclude<keyof StartupPreferences, 'version'>;
type PreferenceEdits = { base: StartupPreferences; changes: Partial<Pick<StartupPreferences, FieldKey>> };
const fieldGroups: { label: string; keys: FieldKey[] }[] = [
  { label: '工作台主题', keys: ['theme'] },
  { label: '启动时显示动画', keys: ['enabled'] },
  { label: '动画样式与文件', keys: ['style', 'media'] },
  { label: '标题', keys: ['title'] },
  { label: '短句', keys: ['caption'] },
  { label: '点缀色', keys: ['accent'] },
  { label: '背景色', keys: ['background'] },
];

function sameFields(keys: FieldKey[], left: StartupPreferences, right: StartupPreferences) {
  return keys.every((key) =>
    key === 'media' ? sameStartupMedia(left.media, right.media) : left[key] === right[key],
  );
}
function describeField(key: FieldKey, preferences: StartupPreferences) {
  if (key === 'theme') return themeOptions.find(({ value }) => value === preferences.theme)?.label;
  if (key === 'enabled') return preferences.enabled ? '开启' : '关闭';
  if (key === 'style' || key === 'media') {
    const style = styleOptions.find(([value]) => value === preferences.style)?.[1];
    const file = preferences.media;
    return file
      ? `${style} · ${file.name}（${file.mime}，${file.size} 字节） · SHA-256 ${file.id}`
      : `${style} · 无本地文件`;
  }
  return preferences[key] || '空';
}

/**
 * 本次编辑使用独立草稿和待上传媒体，预览不立即写入偏好。
 * 未修改的字段跟随共享配置；同组字段两边都已修改时保留两个值供核对。媒体解码通过后才加入草稿。
 * EN: Follow shared values for untouched fields and retain both values for overlapping edits. Decode media before adding it to the draft.
 */
export function StartupSettings({ close }: { close: () => void }) {
  const { config, loaded, error: readError } = useStartupPreferences();
  const fieldsId = useId();
  const [edited, setEdited] = useState<PreferenceEdits>();
  const draft = edited ? { ...config, ...edited.changes } : config;
  const conflicts = edited
    ? fieldGroups.filter(
        ({ keys }) =>
          keys.some((key) => Object.hasOwn(edited.changes, key)) &&
          !sameFields(keys, config, edited.base) &&
          !sameFields(keys, config, draft),
      )
    : [];
  const previewTheme = draft.theme !== config.theme ? draft.theme : undefined;
  const [confirmClose, setConfirmClose] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [upload, setUpload] = useState<StartupMediaUpload>();
  const dirty = !!upload || (!!edited && (!!readError || !samePreferences(draft, config)));
  const [diagnostics, setDiagnostics] = useState<StartupDiagnosticSnapshot>();
  const [diagnosticError, setDiagnosticError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const closePrompt = useRef<HTMLDivElement>(null);
  const conflictNotice = useRef<HTMLDivElement>(null);
  const resumeEditing = useRef<HTMLElement | null>(null);
  const errorText = useRef<HTMLParagraphElement>(null);
  const errorReader = useReadingRef(errorText);
  const locateActionError = useRef(false);
  const mounted = useRef(true);
  const pendingFormUpdates = useRef<(() => void)[]>([]);
  useLayoutEffect(() => {
    setEdited((previous) => {
      if (!previous) return previous;
      const desired = { ...config, ...previous.changes };
      const settled = fieldGroups.filter(
        ({ keys }) =>
          keys.some((key) => Object.hasOwn(previous.changes, key)) &&
          !sameFields(keys, previous.base, config) &&
          sameFields(keys, desired, config),
      );
      if (!settled.length) return previous;
      const changes = { ...previous.changes };
      for (const { keys } of settled) for (const key of keys) delete changes[key];
      return Object.keys(changes).length ? { ...previous, changes } : undefined;
    });
  }, [config]);
  useLayoutEffect(() => {
    mounted.current = true;
    pendingFormUpdates.current.splice(0).forEach((update) => update());
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (!previewTheme) return;
    const root = document.documentElement;
    root.dataset.previewTheme = previewTheme;
    return () => {
      delete root.dataset.previewTheme;
    };
  }, [previewTheme]);
  useLayoutEffect(() => {
    if (confirmClose) {
      closePrompt.current?.focus();
    } else if (resumeEditing.current) {
      resumeEditing.current.focus();
      resumeEditing.current = null;
    }
  }, [confirmClose]);
  useLayoutEffect(() => {
    if (!busy && error && locateActionError.current) {
      locateActionError.current = false;
      errorText.current?.focus();
    }
  }, [busy, error]);
  function requestClose() {
    if (!dirty) return close();
    if (confirmClose) return closePrompt.current?.focus();
    const active = document.activeElement;
    resumeEditing.current =
      active instanceof HTMLElement && body.current?.contains(active) ? active : titleInput.current;
    setConfirmClose(true);
  }
  /**
   * 改回已读值后结束编辑，仍有待上传媒体时保留关闭确认。
   * EN: Reverting to the loaded values ends the edit. A pending media upload still needs confirmation.
   */
  function change(value: PreferenceEdits['changes']) {
    setSaved(false);
    setError('');
    setEdited((previous) => {
      const current = { ...config, ...previous?.changes };
      const next = { ...current, ...value };
      const base = { ...(previous?.base ?? config) };
      const changes = { ...previous?.changes };
      for (const { keys } of fieldGroups) {
        if (!keys.some((key) => Object.hasOwn(value, key))) continue;
        const wasClean = sameFields(keys, current, config);
        const reverted = sameFields(keys, next, config);
        for (const key of keys) {
          if (wasClean) Object.assign(base, { [key]: config[key] });
          if (reverted) delete changes[key];
          else Object.assign(changes, { [key]: next[key] });
        }
      }
      return Object.keys(changes).length ? { base, changes } : undefined;
    });
  }
  function resolveConflicts(takeSaved: boolean) {
    if (!edited) return;
    const changes = { ...edited.changes };
    if (takeSaved) {
      for (const { keys } of conflicts) {
        for (const key of keys) delete changes[key];
        if (keys.includes('media')) setUpload(undefined);
      }
    }
    setEdited(Object.keys(changes).length ? { base: config, changes } : undefined);
    setError('');
    body.current?.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus();
  }
  // Activity keeps the draft while its effects are disconnected. Apply a completed operation on return.
  function updateForm(update: () => void) {
    if (mounted.current) update();
    else pendingFormUpdates.current.push(update);
  }
  /**
   * 浏览器 File 或桌面选择器统一校验为媒体上传对象；卸载后不回写表单。
   * EN: Browser File and desktop chooser share media validation; do not update after unmount.
   */
  async function importMedia(file?: File) {
    setBusy(true);
    setError('');
    try {
      const imported = file ? await importStartupFile(file) : await window.elysia?.importStartupMedia?.();
      if (imported) {
        await validateStartupMedia(imported.media, imported);
        updateForm(() => {
          setUpload(imported);
          change({ media: imported.media, style: 'media', enabled: true });
        });
      }
    } catch (cause) {
      updateForm(() => {
        locateActionError.current = true;
        setError(cause instanceof Error ? cause.message || '导入失败' : '导入失败');
      });
    } finally {
      updateForm(() => setBusy(false));
    }
  }
  /**
   * 保存共享偏好，失败保留草稿及媒体以便修正或重试。
   * EN: Save shared preferences; retain draft/media on failure for repair or retry.
   */
  async function save() {
    setBusy(true);
    setError('');
    try {
      await saveStartupPreferences(draft, upload, config);
      updateForm(() => {
        setEdited(undefined);
        setSaved(true);
        setUpload(undefined);
      });
    } catch (cause) {
      updateForm(() => {
        locateActionError.current = true;
        setError(cause instanceof Error ? cause.message || '保存失败' : '保存失败');
      });
    } finally {
      updateForm(() => setBusy(false));
    }
  }
  return (
    <Modal
      title="外观与启动"
      subtitle="在这台设备上保存；两种工作台入口共用。"
      close={requestClose}
      className="startup-settings startup-preferences-panel"
      busy={busy}
    >
      {confirmClose && (
        <div className="dialog-notice" role="alert" ref={closePrompt} tabIndex={-1}>
          <span>外观与启动设置尚未保存。可继续编辑，也可舍弃并关闭。</span>
          <button className="secondary" onClick={() => setConfirmClose(false)}>
            继续编辑
          </button>
          <button className="text-button" onClick={close}>
            舍弃并关闭
          </button>
        </div>
      )}
      <div className="startup-settings-body" ref={body} inert={confirmClose}>
        {(error || readError) && (
          <p
            className="startup-settings-error startup-preferences-reading"
            role="alert"
            ref={errorReader}
            aria-label="启动外观完整错误"
          >
            {error || readError}
          </p>
        )}
        {!!conflicts.length && (
          <div className="startup-preferences-conflict" role="alert" ref={conflictNotice} tabIndex={-1}>
            <p>另一入口已更新以下设置。请核对要保留的值。</p>
            <div
              className="startup-preferences-reading"
              ref={observeReadingOverflow}
              role="region"
              aria-label="设置冲突对照"
            >
              {conflicts.map(({ label, keys }) => (
                <dl key={keys[0]}>
                  <dt>{label}</dt>
                  <dd>已保存 · {describeField(keys[0], config)}</dd>
                  <dd>我的修改 · {describeField(keys[0], draft)}</dd>
                </dl>
              ))}
            </div>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => resolveConflicts(false)}
            >
              保留我的修改
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => resolveConflicts(true)}
            >
              采用已保存值
            </button>
          </div>
        )}
        <fieldset className="startup-theme-picker" disabled={busy || !loaded}>
          <legend>工作台主题</legend>
          <div className="startup-theme-options">
            {themeOptions.map(({ value, label }) => (
              <label className="startup-theme-option" key={value}>
                <input
                  type="radio"
                  name={`${fieldsId}-theme`}
                  value={value}
                  checked={draft.theme === value}
                  onChange={() => change({ theme: value })}
                />
                <span>{label}</span>
                <span className="startup-theme-sample" aria-hidden="true" data-preview-theme={value} />
              </label>
            ))}
          </div>
        </fieldset>
        <div className="startup-settings-preview" {...startupAppearance(draft)}>
          <StartupVisual config={draft} upload={upload} onError={setError} />
          <strong>{draft.title || 'Elysia'}</strong>
          <p>{draft.caption}</p>
        </div>
        <p className="startup-settings-hint">启动画面预览。保存后将在下次启动时使用。</p>
        <section className="startup-preferences-group" aria-label="启动行为设置">
          <h3>启动行为</h3>
          <label className="startup-settings-toggle">
            <input
              type="checkbox"
              checked={draft.enabled}
              disabled={busy}
              onChange={(event) => change({ enabled: event.target.checked })}
            />
            <span>启动时显示动画</span>
          </label>
          <div className="startup-styles" role="group" aria-label="动画样式">
            {styleOptions.map(([style, label]) => (
              <button
                key={style}
                className={'secondary' + (draft.style === style ? ' selected' : '')}
                aria-pressed={draft.style === style}
                disabled={busy || (style === 'media' && !draft.media)}
                onClick={() => change({ style })}
              >
                {label}
              </button>
            ))}
          </div>
        </section>
        <section className="startup-preferences-group" aria-label="启动文字与颜色设置">
          <h3>文字与颜色</h3>
          <div className="startup-settings-fields">
            <label>
              标题
              <input
                ref={titleInput}
                aria-describedby={`${fieldsId}-title-help`}
                aria-invalid={!draft.title.trim() || undefined}
                value={draft.title}
                maxLength={64}
                disabled={busy}
                onChange={(event) => change({ title: event.target.value })}
              />
              <small id={`${fieldsId}-title-help`} className="startup-preferences-field-help">
                {draft.title.length} / 64 字符{!draft.title.trim() ? ' · 标题不能为空，填写后可保存' : ''}
              </small>
            </label>
            <label>
              短句
              <input
                aria-describedby={`${fieldsId}-caption-help`}
                value={draft.caption}
                maxLength={100}
                disabled={busy}
                onChange={(event) => change({ caption: event.target.value })}
              />
              <small id={`${fieldsId}-caption-help`} className="startup-preferences-field-help">
                {draft.caption.length} / 100 字符
              </small>
            </label>
            <div className="startup-color-fields">
              <label>
                点缀色
                <input
                  type="color"
                  value={draft.accent}
                  disabled={busy}
                  onChange={(event) => change({ accent: event.target.value })}
                />
                <output className="startup-preferences-color-value" aria-label="当前点缀色原值">
                  {draft.accent}
                </output>
              </label>
              <label>
                背景色
                <input
                  type="color"
                  value={draft.background}
                  disabled={busy}
                  onChange={(event) => change({ background: event.target.value })}
                />
                <output className="startup-preferences-color-value" aria-label="当前背景色原值">
                  {draft.background}
                </output>
              </label>
            </div>
          </div>
        </section>
        <section className="startup-preferences-group" aria-label="本地动画文件设置">
          <h3>本地动画文件</h3>
          <div className="startup-media-tools">
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                window.elysia?.importStartupMedia ? void importMedia() : input.current?.click()
              }
            >
              导入本地动画
            </button>
            {draft.media && (
              <button
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setUpload(undefined);
                  change({ media: undefined, style: draft.style === 'media' ? 'bloom' : draft.style });
                }}
              >
                移除动画
              </button>
            )}
            <input
              ref={input}
              type="file"
              accept=".gif,.mp4,.webm"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void importMedia(file);
              }}
            />
          </div>
          {draft.media ? (
            <>
              <p className="startup-settings-hint">
                {draft.style === 'media'
                  ? '当前草稿已选择此本地动画样式。'
                  : '文件仍保留，当前草稿使用其他动画样式。'}
                {upload && '新导入文件尚未保存。'}
              </p>
              <dl
                className="startup-preferences-media startup-preferences-reading"
                role="region"
                aria-label="当前动画文件完整信息"
                ref={observeReadingOverflow}
              >
                <div>
                  <dt>完整文件名</dt>
                  <dd>{draft.media.name}</dd>
                </div>
                <div>
                  <dt>格式</dt>
                  <dd>{draft.media.mime}</dd>
                </div>
                <div>
                  <dt>文件大小</dt>
                  <dd>{draft.media.size.toLocaleString()} 字节 / 最大 4 MiB</dd>
                </div>
                <div>
                  <dt>文件 SHA-256</dt>
                  <dd>{draft.media.id}</dd>
                </div>
              </dl>
            </>
          ) : (
            <p className="startup-settings-hint">尚未导入本地动画。</p>
          )}
          <p className="startup-settings-hint">
            GIF、MP4 或 WebM，最大 4 MiB。动画静音播放，工作台就绪后立即进入；减少动态效果时使用静态样式。
          </p>
        </section>
        <details
          className="startup-diagnostics"
          onToggle={(event) => {
            if (event.target !== event.currentTarget) return;
            if (!event.currentTarget.open) return;
            setDiagnosticError('');
            void readStartupDiagnostics()
              .then((value) => {
                if (mounted.current) setDiagnostics(value);
              })
              .catch(() => {
                if (mounted.current) setDiagnosticError('暂时无法读取启动耗时');
              });
          }}
        >
          <summary>启动耗时</summary>
          <p className="startup-settings-hint">
            记录最近 20 次启动，仅含阶段和耗时；构建缓存状态不代表操作系统文件缓存。各阶段从本次启动入口计时。
          </p>
          {diagnosticError && (
            <p
              role="alert"
              className="startup-preferences-reading"
              ref={observeReadingOverflow}
              aria-label="启动耗时读取失败"
            >
              {diagnosticError}。
              {diagnostics ? '下方保留上次已读记录，可收起后重新展开读取。' : '可收起后重新展开读取。'}
            </p>
          )}
          {diagnostics && (
            <p className="startup-settings-hint">已读 {diagnostics.records.slice(0, 20).length} 次启动记录</p>
          )}
          {diagnostics?.records.slice(0, 20).map((record, index) => (
            <div key={record.id} className="startup-diagnostic-record">
              <details className="startup-preferences-record">
                <summary>
                  记录 {index + 1} · {new Date(record.startedAt).toLocaleString()} ·{' '}
                  {record.environment === 'desktop' ? '桌面' : '浏览器'} ·{' '}
                  {record.build === 'cached'
                    ? '复用构建'
                    : record.build === 'rebuilt'
                      ? '重新构建'
                      : '构建状态未知'}
                </summary>
                <dl
                  className="startup-preferences-reading"
                  role="region"
                  ref={observeReadingOverflow}
                  aria-label={`第 ${index + 1} 次启动完整阶段耗时`}
                >
                  {record.stages.map((mark) => (
                    <div key={`${mark.stage}:${mark.surface || ''}:${mark.status}`}>
                      <dt>
                        {stageLabels[mark.stage]}
                        {mark.surface ? ` · ${mark.surface === 'terminal' ? '终端' : 'Elysia'}` : ''}
                        {mark.status === 'skipped' ? '（跳过）' : mark.status === 'error' ? '（失败）' : ''}
                      </dt>
                      <dd>{mark.elapsedMs.toFixed(1)} ms</dd>
                    </div>
                  ))}
                </dl>
              </details>
            </div>
          ))}
          {diagnostics && !diagnostics.records.length && <p>暂无启动记录</p>}
        </details>
        <RuntimeDiagnostics />
      </div>
      <ActionBar className="modal-footer startup-preferences-actions" inert={confirmClose}>
        <button
          className="secondary"
          disabled={busy}
          onClick={() => {
            const { version: _version, ...defaults } = defaultStartupPreferences;
            setEdited(
              readError || !samePreferences(defaultStartupPreferences, config)
                ? { base: config, changes: { ...defaults, media: undefined } }
                : undefined,
            );
            setSaved(false);
            setError('');
            setUpload(undefined);
          }}
        >
          恢复默认
        </button>
        <span role="status" id={`${fieldsId}-save-status`}>
          {busy
            ? '正在处理本机外观设置…'
            : saved
              ? '外观与启动设置已保存'
              : conflicts.length
                ? '有设置与另一入口的修改冲突'
                : !loaded
                  ? '正在读取偏好…'
                  : readError
                    ? dirty
                      ? '保存将用当前设置替换原外观与启动偏好'
                      : '原偏好已保留。修改设置或选择恢复默认后可保存。'
                    : dirty
                      ? '当前预览有未保存修改'
                      : '显示已读偏好，修改后需保存'}
        </span>
        {!!conflicts.length && (
          <button type="button" className="secondary" onClick={() => conflictNotice.current?.focus()}>
            核对冲突
          </button>
        )}
        <button
          className="primary"
          aria-describedby={`${fieldsId}-save-status`}
          disabled={busy || !loaded || !!conflicts.length || !draft.title.trim() || (!!readError && !dirty)}
          onClick={() => void save()}
        >
          {busy ? '处理中…' : '保存'}
        </button>
      </ActionBar>
    </Modal>
  );
}
