import { ApiError } from './api.ts';
import type { I18n } from './i18n/index.ts';

export const errorText = (error: Error, { t, wait }: I18n): string =>
  error instanceof ApiError
    ? t(`error.${error.code}`, { wait: wait(error.retryAfter) })
    : t('error.internal');
