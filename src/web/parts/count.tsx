import { Button } from '@sckyzo/cosmos-react';
import type { ReactNode } from 'react';
import type { SubsetKey } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';

export type OpenSubset = (subset: SubsetKey) => void;

type CountProps = { subset: SubsetKey; n: number; children?: ReactNode };

/**
 * A number, or what stands for it, inside something that opens `subset`. The attributes let the tests
 * check that it opens exactly as many rows as it says.
 */
export function Count({ subset, n, children }: CountProps) {
  const { number } = useI18n();
  return (
    <span data-subset={subset} data-count={n}>
      {children ?? number(n)}
    </span>
  );
}

export function CountButton({ onOpen, ...count }: CountProps & { onOpen: OpenSubset }) {
  return (
    <Button variant="link" size="sm" onClick={() => onOpen(count.subset)}>
      <Count {...count} />
    </Button>
  );
}
