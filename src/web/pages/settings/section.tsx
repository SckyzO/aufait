import { Button, SectionCard } from '@sckyzo/cosmos-react';
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n/index.ts';

type SectionProps = { title: string; onReset: () => void; children: ReactNode };

/** A card of the settings that goes back to its defaults on its own. */
export function Section({ title, onReset, children }: SectionProps) {
  const { t } = useI18n();
  return (
    <SectionCard
      as="h2"
      title={title}
      action={
        <Button
          variant="link"
          size="sm"
          aria-label={t('settings.reset.label', { section: title })}
          onClick={onReset}
        >
          {t('settings.reset')}
        </Button>
      }
    >
      <div className="grid gap-6">{children}</div>
    </SectionCard>
  );
}
