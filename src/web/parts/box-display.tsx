import { OptionPicker, Popover } from '@sckyzo/cosmos-react';
import { ChartColumn, Donut, SlidersHorizontal, SquareSplitHorizontal } from 'lucide-react';
import type { Settings } from '../../shared/settings.ts';
import { useI18n } from '../i18n/index.ts';

type Look = Settings['overview']['boxes'];
const LOOKS = [
  { id: 'charts', icon: ChartColumn },
  { id: 'bars', icon: SquareSplitHorizontal },
  { id: 'rings', icon: Donut },
] as const;

/** A secondary button of cosmos: `Popover` makes its trigger itself, and takes only classes. */
const TRIGGER =
  'inline-flex h-ctrl-32 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 text-xs font-medium whitespace-nowrap text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700';

type DisplayButtonProps = { look: Look; onLook: (look: Look) => void };

/** The choices themselves, here and in the settings. */
export function LookPicker({ look, onLook }: DisplayButtonProps) {
  const { t } = useI18n();
  return (
    <OptionPicker
      aria-label={t('display.title')}
      cols={3}
      options={LOOKS.map(({ id, icon: Icon }) => ({
        id,
        label: t(`display.${id}`),
        preview: <Icon aria-hidden="true" className="size-6" />,
      }))}
      value={look}
      onChange={(id) => onLook(LOOKS.find((one) => one.id === id)!.id)}
    />
  );
}

/** What the boxes draw. The change shows at once, and is kept with the other settings. */
export function DisplayButton(props: DisplayButtonProps) {
  const { t } = useI18n();
  return (
    <Popover>
      <Popover.Trigger className={TRIGGER}>
        <SlidersHorizontal aria-hidden="true" className="size-3.5" />
        {t('display.button')}
      </Popover.Trigger>
      <Popover.Content align="end" aria-label={t('display.title')} width="w-72">
        <p aria-hidden="true" className="mb-2 text-sm font-medium">
          {t('display.title')}
        </p>
        <LookPicker {...props} />
      </Popover.Content>
    </Popover>
  );
}
