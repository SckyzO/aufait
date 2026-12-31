import {
  Button,
  SectionCard,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@sckyzo/cosmos-react';
import type { RepoRow, ViewContext } from '../../shared/api.ts';
import { useI18n } from '../i18n/index.ts';

const CI_GROUPS = ['failed', 'green', 'unknown', 'other'] as const;
type CiGroup = (typeof CI_GROUPS)[number];

/** A CI that is not followed is not one that could not be read. */
function ciGroup({ follow, ci }: RepoRow): CiGroup {
  if (follow !== 'full') return 'other';
  if (ci === 'failure') return 'failed';
  if (ci === 'success') return 'green';
  return ci === 'unknown' ? 'unknown' : 'other';
}

/** Each repository in one group of one source: the figures of the table add up to them all. */
export function ciBySource(repos: RepoRow[], sources: ViewContext['sources']) {
  return sources.flatMap(({ id, name }) => {
    const own = repos.filter(({ sourceId }) => sourceId === id);
    const groups = Object.fromEntries(
      CI_GROUPS.map((group) => [group, own.filter((repo) => ciGroup(repo) === group)])
    ) as Record<CiGroup, RepoRow[]>;
    return own.length > 0 ? [{ id, name, groups }] : [];
  });
}

type CiBySourceProps = {
  repos: RepoRow[];
  sources: ViewContext['sources'];
  /** Opens the repositories that a figure counts. */
  onShow: (title: string, repos: RepoRow[]) => void;
};

/** A column for each source: the four figures stay in sight on a phone. */
export function CiBySource({ repos, sources, onShow }: CiBySourceProps) {
  const { t, number } = useI18n();
  const lines = ciBySource(repos, sources);
  return (
    <SectionCard as="h2" flush title={t('park.ci.title')} desc={t('park.ci.desc')}>
      <Table density="compact">
        <TableCaption className="sr-only">{t('park.ci.caption')}</TableCaption>
        <TableHead>
          <TableRow>
            <TableHeaderCell>{t('park.col.ci')}</TableHeaderCell>
            {lines.map(({ id, name }) => (
              <TableHeaderCell key={id} numeric>
                {/* Between words: a short name stays whole, a long one makes the table scroll. */}
                <bdi className="whitespace-normal wrap-break-word">{name}</bdi>
              </TableHeaderCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {CI_GROUPS.map((group) => (
            <TableRow key={group}>
              <TableCell>{t(`park.ci.${group}`)}</TableCell>
              {lines.map(({ id, name, groups }) => {
                const counted = groups[group];
                const title = t('park.ci.list', { source: name, group: t(`park.ci.${group}`) });
                return (
                  <TableCell key={id} numeric>
                    {counted.length > 0 ? (
                      <Button
                        variant="link"
                        size="sm"
                        // Hidden text would leave the frame that scrolls, and widen the page.
                        aria-label={`${number(counted.length)} ${title}`}
                        onClick={() => onShow(title, counted)}
                      >
                        <span data-list="ci" data-count={counted.length}>
                          {number(counted.length)}
                        </span>
                      </Button>
                    ) : (
                      number(0)
                    )}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </SectionCard>
  );
}
