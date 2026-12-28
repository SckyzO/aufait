import { Select, type SelectProps } from '@sckyzo/cosmos-react';
import type { Settings } from '../../shared/settings.ts';
import { LANGUAGES, useI18n } from '../i18n/index.ts';

type Choice = Settings['general']['language'];
type LanguageSelectProps = Omit<SelectProps, 'options' | 'value' | 'onChange'> & {
  value: Choice;
  onChange: (language: Choice) => void;
};

export function LanguageSelect({ onChange, ...props }: LanguageSelectProps) {
  const { t } = useI18n();
  return (
    <Select
      {...props}
      options={[
        { value: 'auto', label: t('settings.language.auto') },
        ...Object.entries(LANGUAGES).map(([value, { label }]) => ({ value, label })),
      ]}
      onChange={(event) => onChange(event.target.value as Choice)}
    />
  );
}
