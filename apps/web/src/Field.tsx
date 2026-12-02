import { useId, type ReactNode } from 'react';
import { Icon } from './Icon';

/** 原有描述、帮助、错误及计数一并关联到控件。EN: Link existing descriptions, help, validation and count to the native control. */
export function Field({
  label,
  help,
  error,
  count,
  children,
  id,
  describedBy,
}: {
  label: string;
  help?: ReactNode;
  error?: ReactNode;
  count?: ReactNode;
  id?: string;
  describedBy?: string;
  children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true }) => ReactNode;
}) {
  const generated = useId();
  const control = id || generated;
  const descriptions = [
    describedBy,
    help && control + '-help',
    error && control + '-error',
    count != null && control + '-count',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="ui-field">
      <div>
        <label htmlFor={control}>{label}</label>
        {count != null && <small id={control + '-count'}>{count}</small>}
      </div>
      {children({
        id: control,
        'aria-describedby': descriptions || undefined,
        'aria-invalid': error ? true : undefined,
      })}
      {help && (
        <small id={control + '-help'} className="field-help">
          {help}
        </small>
      )}
      {error && (
        <small id={control + '-error'} className="field-error">
          <Icon name="close" size={12} />
          {error}
        </small>
      )}
    </div>
  );
}
