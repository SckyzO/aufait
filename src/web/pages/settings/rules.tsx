import { FormRow, Input, TagInput, Toggle } from '@sckyzo/cosmos-react';
import { useState } from 'react';
import { DEFAULT_SETTINGS, type Settings, settingsSchema } from '../../../shared/settings.ts';
import { type Key, useI18n } from '../../i18n/index.ts';
import { Section } from './section.tsx';

type Rules = Settings['rules'];
type Delay = 'nudgeDays' | 'replyDays' | 'watchDays' | 'asleepDays';

const DELAYS: { name: Delay; label: Key; help: Key }[] = [
  { name: 'nudgeDays', label: 'rules.nudge', help: 'rules.nudge.help' },
  { name: 'replyDays', label: 'rules.reply', help: 'rules.reply.help' },
  { name: 'watchDays', label: 'rules.watch', help: 'rules.watch.help' },
  { name: 'asleepDays', label: 'rules.asleep', help: 'rules.asleep.help' },
];
// What the server takes, so that a name it would refuse is refused here.
const botNames = settingsSchema.shape.rules.shape.botNames;

type RulesPageProps = { settings: Rules; onChange: (change: Partial<Rules>) => void };

export function RulesPage({ settings, onChange }: RulesPageProps) {
  const { t } = useI18n();
  // A refused value left in its field must go away with the reset.
  const [resets, setResets] = useState(0);
  const { nudgeDays, replyDays, watchDays, asleepDays, teamReviews } = DEFAULT_SETTINGS.rules;

  return (
    <>
      <Section
        title={t('rules.delays')}
        onReset={() => {
          setResets((n) => n + 1);
          onChange({ nudgeDays, replyDays, watchDays, asleepDays });
        }}
      >
        <div className="grid items-start gap-6 sm:grid-cols-2">
          {DELAYS.map(({ name, label, help }) => (
            <DelayField
              key={`${name} ${resets}`}
              name={name}
              label={t(label)}
              help={t(help)}
              saved={settings[name]}
              onSave={(value) => onChange({ [name]: value })}
            />
          ))}
        </div>
      </Section>
      <Section
        title={t('rules.who')}
        onReset={() => onChange({ teamReviews, botNames: DEFAULT_SETTINGS.rules.botNames })}
      >
        <FormRow label={t('rules.teamReviews')} description={t('rules.teamReviews.help')}>
          <Toggle
            checked={settings.teamReviews}
            onChange={(teamReviews) => onChange({ teamReviews })}
          />
        </FormRow>
        <TagInput
          label={t('rules.botNames')}
          helperText={t('rules.botNames.help')}
          value={settings.botNames}
          maxTags={50}
          validate={(name) => botNames.safeParse([name]).success}
          onChange={(botNames) => onChange({ botNames })}
        />
      </Section>
    </>
  );
}

type DelayFieldProps = {
  name: Delay;
  label: string;
  help: string;
  saved: number;
  onSave: (value: number) => void;
};

/** Saved once the typing is over, on Enter or on leaving the field, and only if the server takes it. */
function DelayField({ name, label, help, saved, onSave }: DelayFieldProps) {
  const { t } = useI18n();
  // Null until something is typed: the saved value can arrive after the page.
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const schema = settingsSchema.shape.rules.shape[name];
  const { minValue: min, maxValue: max } = schema;
  const error = refused ? t('rules.days.invalid', { min: min ?? '', max: max ?? '' }) : undefined;

  const commit = () => {
    if (draft === null) return;
    const typed = schema.safeParse(Number(draft));
    setRefused(!typed.success);
    if (!typed.success) return;
    setDraft(null);
    if (typed.data !== saved) onSave(typed.data);
  };

  return (
    <div>
      <Input
        type="number"
        inputMode="numeric"
        min={min ?? undefined}
        max={max ?? undefined}
        label={label}
        description={help}
        error={error}
        suffix={t('rules.days')}
        value={draft ?? String(saved)}
        onChange={(event) => {
          setDraft(event.target.value);
          setRefused(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => event.key === 'Enter' && commit()}
      />
      {/* The focus may have left the field, or be in it: its description is then not read again. */}
      <p role="alert" className="sr-only">
        {error}
      </p>
    </div>
  );
}
