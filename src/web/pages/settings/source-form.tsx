import {
  AlertBanner,
  Button,
  Checkbox,
  Input,
  LoadingState,
  RadioGroup,
  SectionCard,
  Select,
} from '@sckyzo/cosmos-react';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import {
  type OwnerKind,
  type OwnerMode,
  sourceAddBody,
  sourcePatchBody,
  type SourceTest,
  type SourceView,
} from '../../../shared/sources.ts';
import {
  useAddSource,
  useChangeSource,
  useForges,
  useNewTokenUrl,
  useTestToken,
} from '../../api.ts';
import { errorText, problemText } from '../../error-text.ts';
import { useI18n } from '../../i18n/index.ts';
import { forgeName } from '../../forge-name.ts';
import { CreateToken, readToken, TokenField, tokenMistake } from './token-form.tsx';

const EVERY = [5, 10, 15, 30, 60];
const MODES = ['all', 'involved', 'manual'] as const satisfies OwnerMode[];

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isLogin = (login: string) =>
  sourceAddBody.shape.owners.safeParse([{ login, mode: 'all' }]).success;
const defaultMode = (kind: OwnerKind): OwnerMode => (kind === 'org' ? 'involved' : 'all');
/** The address as the server writes it, or null. */
const addressOf = (typed: string) => sourceAddBody.shape.baseUrl.safeParse(typed).data ?? null;
/** Whether the token would travel for others to read. What stays on the machine does not travel. */
function isInClear(address: string): boolean {
  const { protocol, hostname } = new URL(address);
  return protocol === 'http:' && hostname !== 'localhost' && hostname !== '127.0.0.1';
}
const isName = (name: string) => sourceAddBody.shape.name.safeParse(name).success;

function ModeSelect(props: {
  owner: string;
  value: OwnerMode;
  onChange: (mode: OwnerMode) => void;
}) {
  const { t } = useI18n();
  return (
    <Select
      label={t('sources.owner.mode', { owner: props.owner })}
      value={props.value}
      options={MODES.map((mode) => ({ value: mode, label: t(`sources.mode.${mode}`) }))}
      onChange={(event) =>
        props.onChange(MODES.find((mode) => mode === event.target.value) ?? props.value)
      }
    />
  );
}

function EverySelect(props: { value: number; onChange: (minutes: number) => void }) {
  const { t } = useI18n();
  // A source may have been given another frequency through the API.
  const choices = [...new Set([...EVERY, props.value])].sort((a, b) => a - b);
  return (
    <Select
      label={t('sources.every')}
      value={String(props.value)}
      options={choices.map((count) => ({
        value: String(count),
        label: t('sources.every.option', { count }),
      }))}
      onChange={(event) => props.onChange(Number(event.target.value))}
    />
  );
}

type Found = Extract<SourceTest, { login: string }>;
type Pick = { on?: boolean; mode?: OwnerMode };

/** The owners the token sees: which to read, and how. */
function chosenOwners(found: Found, typed: string, picks: Record<string, Pick>) {
  const named = found.owners.find((owner) => same(owner.login, typed));
  return found.owners.map((owner) => ({
    ...owner,
    // A name that was typed is all that was meant: if it cannot be read, nobody else is.
    on: !owner.taken && (picks[owner.login]?.on ?? (typed.trim() === '' || owner === named)),
    mode: picks[owner.login]?.mode ?? defaultMode(owner.kind),
  }));
}

/** Takes the focus to what was refused: a screen reader says nothing of an error elsewhere. */
function useFocusOnMistake(mistakes: object) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid] input:not(:disabled)')
      ?.focus();
  }, [mistakes]);
  return form;
}

/** One page that unfolds: nothing has to be done in order, but what comes after a test. */
export function AddSource({
  onAdded,
  onCancel,
  focus,
}: {
  onAdded: (id: string) => void;
  onCancel?: () => void;
  /** Whether it was asked for: the button that did is gone. */
  focus: boolean;
}) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const forges = useForges();
  const [kind, setKind] = useState('github');
  const forge = forges.data?.find((one) => one.kind === kind);
  const [typedAddress, setAddress] = useState<string>();
  const address = typedAddress ?? forge?.defaultUrl ?? '';
  const [publicAddress, setPublicAddress] = useState('');
  const [ownerKind, setOwnerKind] = useState<OwnerKind>('user');
  const [owner, setOwner] = useState('');
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [pendingOwner, setPendingOwner] = useState<string>();
  const [pendingMode, setPendingMode] = useState<OwnerMode>();
  const [typedName, setName] = useState<string>();
  const [every, setEvery] = useState(10);
  const [mistakes, setMistakes] = useState<Partial<Record<Field, string>>>({});
  const tokenField = useRef<HTMLInputElement>(null);
  const form = useFocusOnMistake(mistakes);
  const title = useRef<HTMLHeadingElement>(null);
  const result = useRef<HTMLElement>(null);
  const resultTitle = useId();
  const test = useTestToken();
  const add = useAddSource();
  const [saving, setSaving] = useState(false);

  const found = test.data && 'login' in test.data ? test.data : null;
  const waiting = test.data && 'problem' in test.data && test.data.problem === 'no_access';
  const owners = found ? chosenOwners(found, owner, picks) : [];
  const waitingFor = pendingOwner ?? owner;
  const chosen = found
    ? owners.filter(({ on }) => on).map(({ login, mode }) => ({ login, mode }))
    : [{ login: waitingFor.trim(), mode: pendingMode ?? defaultMode(ownerKind) }];
  const name = typedName ?? chosen[0]?.login ?? '';

  const baseUrl = addressOf(address);
  const target = owner.trim();
  const about: Record<string, string> = { name: `aufait ${target}`.trim().slice(0, 60) };
  if (isLogin(target)) Object.assign(about, { owner: target, ownerKind });
  const newToken = useNewTokenUrl(kind, baseUrl === null ? null : { baseUrl, ...about });

  useEffect(() => {
    if (test.data) result.current?.focus();
  }, [test.data]);
  useEffect(() => {
    if (focus) title.current?.focus();
  }, [focus]);
  const unread = found?.owners.find((one) => same(one.login, owner));

  /** What the forge said no longer stands once the token or the forge changes. */
  const forget = () => {
    test.reset();
    add.reset();
    setPicks({});
    setPendingOwner(undefined);
    setPendingMode(undefined);
    setMistakes({});
  };

  const runTest = () => {
    const token = tokenMistake(readToken(tokenField.current));
    setMistakes({
      ...(!baseUrl && { address: t('sources.address.invalid') }),
      ...(token && { token: t(token) }),
    });
    if (!baseUrl || token) return;
    setPicks({});
    add.reset();
    test.mutate({ kind, baseUrl, readToken: () => readToken(tokenField.current) });
  };

  const save = () => {
    const links = publicAddress.trim() === '' ? baseUrl : addressOf(publicAddress);
    const wrong: typeof mistakes = {
      ...(!links && { public: t('sources.address.invalid') }),
      ...(!isName(name) && { name: t('sources.name.invalid') }),
      ...(found && chosen.length === 0 && { owners: t('sources.owners.missing') }),
      ...(!found && !isLogin(waitingFor.trim()) && { owner: t('sources.login.invalid') }),
    };
    setMistakes(wrong);
    if (Object.keys(wrong).length > 0 || !baseUrl || !links) return;
    setSaving(true);
    add.mutate(
      {
        kind,
        baseUrl,
        publicUrl: links,
        name,
        owners: chosen,
        everyMinutes: every,
        readToken: () => readToken(tokenField.current),
      },
      {
        onError: () => setSaving(false),
        onSuccess: (source) => {
          if (tokenField.current) tokenField.current.value = '';
          onAdded(source.id);
        },
      }
    );
  };

  const ready = found !== null || waiting === true;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (test.isPending || saving) return;
    if (ready) save();
    else runTest();
  };

  return (
    <SectionCard as="h2" title={t('sources.add.title')} titleRef={title}>
      {/* A field that fills itself once the forges are read would mix with what is typed. */}
      {!forges.data ? (
        forges.error ? (
          <AlertBanner intent="danger">{errorText(forges.error, i18n)}</AlertBanner>
        ) : (
          <LoadingState />
        )
      ) : (
        <form ref={form} onSubmit={submit} noValidate inert={saving} className="grid gap-6">
          <Select
            label={t('sources.forge')}
            value={kind}
            options={forges.data.map(({ kind: value }) => ({
              value,
              label: forgeName(value),
            }))}
            onChange={(event) => {
              setKind(event.target.value);
              setAddress(undefined);
              forget();
            }}
          />
          <div className="grid gap-3">
            <Input
              type="url"
              label={t('sources.address')}
              description={t('sources.address.help')}
              error={mistakes.address}
              value={address}
              onChange={(event) => {
                setAddress(event.target.value);
                forget();
              }}
            />
            {baseUrl !== null && isInClear(baseUrl) && (
              <AlertBanner intent="warning" role="status">
                {t('sources.address.clear')}
              </AlertBanner>
            )}
          </div>
          <details className="text-sm" open={mistakes.public ? true : undefined}>
            <summary className="focus-visible:focus-indicator cursor-pointer rounded-sm">
              {t('sources.public.toggle')}
            </summary>
            <div className="mt-3">
              <Input
                type="url"
                label={t('sources.public')}
                description={t('sources.public.help')}
                error={mistakes.public}
                value={publicAddress}
                onChange={(event) => setPublicAddress(event.target.value)}
              />
            </div>
          </details>
          <RadioGroup
            legend={t('sources.owner.legend')}
            value={ownerKind}
            options={[
              { value: 'user', label: t('sources.owner.user') },
              { value: 'org', label: t('sources.owner.org') },
            ]}
            onChange={(value) => setOwnerKind(value === 'org' ? 'org' : 'user')}
          />
          <Input
            label={t(`sources.owner.name.${ownerKind}`)}
            autoCapitalize="off"
            spellCheck={false}
            value={owner}
            onChange={(event) => setOwner(event.target.value)}
          />
          <CreateToken
            kind={kind}
            url={newToken.data?.url ?? null}
            approval="sources.token.approval"
          />
          <TokenField ref={tokenField} error={mistakes.token} onChange={forget} />
          <Button
            type={ready ? 'button' : 'submit'}
            variant={ready ? 'secondary' : 'primary'}
            loading={test.isPending}
            disabled={saving}
            onClick={ready ? runTest : undefined}
            className="justify-self-start"
          >
            {t('sources.test')}
          </Button>
          {test.error && <AlertBanner intent="danger">{errorText(test.error, i18n)}</AlertBanner>}

          {test.data && (
            <section
              ref={result}
              tabIndex={-1}
              aria-labelledby={resultTitle}
              className="focus-visible:focus-indicator grid gap-4 rounded-lg border border-gray-200 p-4 dark:border-white/10"
            >
              <h3 id={resultTitle} className="font-semibold">
                {t('sources.result')}
              </h3>
              {'problem' in test.data && test.data.problem !== 'no_access' && (
                <AlertBanner intent="danger" role="none">
                  {problemText(test.data.problem, i18n)}
                </AlertBanner>
              )}
              {waiting && (
                <>
                  <AlertBanner intent="info" role="none" title={t('sources.pending.title')}>
                    {t('sources.pending.body')}
                  </AlertBanner>
                  <Input
                    label={t('sources.pending.owner')}
                    error={mistakes.owner}
                    autoCapitalize="off"
                    spellCheck={false}
                    value={waitingFor}
                    onChange={(event) => setPendingOwner(event.target.value)}
                  />
                  <ModeSelect
                    owner={waitingFor.trim()}
                    value={pendingMode ?? defaultMode(ownerKind)}
                    onChange={setPendingMode}
                  />
                </>
              )}
              {found && (
                <>
                  <dl className="grid gap-1 text-sm">
                    {[
                      [t('sources.account'), found.login],
                      [t('sources.rights'), t(`sources.rights.${found.rights}`)],
                      [
                        t('sources.expiry'),
                        found.expiresAt === null
                          ? t('sources.expiry.unknown')
                          : t('sources.expiry.on', { date: date(found.expiresAt) }),
                      ],
                    ].map(([term, value]) => (
                      <div key={term} className="flex flex-wrap gap-x-2">
                        <dt className="text-gray-600 dark:text-gray-400">{term}</dt>
                        <dd className="font-medium">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  {found.rights !== 'read_only' && (
                    <AlertBanner
                      intent={found.rights === 'can_write' ? 'warning' : 'info'}
                      role="none"
                    >
                      {t(`sources.${found.rights}`)}
                    </AlertBanner>
                  )}
                  {target !== '' && (!unread || unread.taken) && (
                    <AlertBanner intent="warning" role="none">
                      {t(unread ? 'sources.owner.elsewhere' : 'sources.owner.unseen', {
                        owner: target,
                      })}
                    </AlertBanner>
                  )}
                  <fieldset
                    className="grid gap-4"
                    data-invalid={mistakes.owners ? true : undefined}
                  >
                    <legend className="mb-2 text-sm font-semibold">{t('sources.owners')}</legend>
                    {owners.map((one) => (
                      <div
                        key={one.login}
                        className="grid gap-2 sm:grid-cols-2 sm:items-end sm:gap-4"
                      >
                        <Checkbox
                          label={one.login}
                          description={[
                            t('sources.owner.repos', { count: one.repos }),
                            ...(one.taken ? [t('sources.owner.taken')] : []),
                          ].join(', ')}
                          checked={one.on}
                          disabled={one.taken}
                          onChange={(on) =>
                            setPicks((now) => ({ ...now, [one.login]: { ...now[one.login], on } }))
                          }
                        />
                        {one.on && (
                          <ModeSelect
                            owner={one.login}
                            value={one.mode}
                            onChange={(mode) =>
                              setPicks((now) => ({
                                ...now,
                                [one.login]: { ...now[one.login], mode },
                              }))
                            }
                          />
                        )}
                      </div>
                    ))}
                  </fieldset>
                  {mistakes.owners && <AlertBanner intent="danger">{mistakes.owners}</AlertBanner>}
                </>
              )}
            </section>
          )}

          {ready && (
            <>
              <Input
                label={t('sources.name')}
                error={mistakes.name}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <EverySelect value={every} onChange={setEvery} />
            </>
          )}
          {add.error && <AlertBanner intent="danger">{errorText(add.error, i18n)}</AlertBanner>}
          <div className="flex flex-wrap gap-3">
            {ready && (
              <Button type="submit" loading={saving}>
                {t('sources.save')}
              </Button>
            )}
            {onCancel && (
              <Button variant="ghost" onClick={onCancel}>
                {t('sources.cancel')}
              </Button>
            )}
          </div>
        </form>
      )}
    </SectionCard>
  );
}

type Field = 'address' | 'public' | 'token' | 'name' | 'owner' | 'owners';

/** Everything of a source but its forge and its token. */
export function EditSource({ source, onDone }: { source: SourceView; onDone: () => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  // A refresh may bring changes from another tab while this form is open.
  const [initial] = useState(source);
  const [name, setName] = useState(source.name);
  const [publicAddress, setPublicAddress] = useState(source.publicUrl);
  const [every, setEvery] = useState(source.everyMinutes);
  const [warnDays, setWarnDays] = useState(String(source.warnDays));
  const [owners, setOwners] = useState(source.owners.map(({ login, mode }) => ({ login, mode })));
  const [other, setOther] = useState('');
  const [mistakes, setMistakes] = useState<Partial<Record<Field | 'warnDays', string>>>({});
  const form = useFocusOnMistake(mistakes);
  const otherField = useRef<HTMLInputElement>(null);
  const removedAt = useRef<number>(undefined);
  const change = useChangeSource(source.id);

  // The button of the owner that left is gone with it.
  useEffect(() => {
    const at = removedAt.current;
    if (at === undefined) return;
    // Once: the owners change again with each choice.
    removedAt.current = undefined;
    const next = form.current?.querySelectorAll<HTMLElement>('[data-owner] select')[at];
    (next ?? otherField.current)?.focus();
  }, [owners, form]);

  /** The owners with the one whose name is in the field, or null if it is no name. */
  const withOther = () => {
    const login = other.trim();
    if (login === '' || owners.some((one) => same(one.login, login))) return owners;
    return isLogin(login) ? [...owners, { login, mode: 'involved' as const }] : null;
  };

  const addOwner = () => {
    const all = withOther();
    if (!all) return setMistakes({ owner: t('sources.login.invalid') });
    setMistakes({});
    setOther('');
    setOwners(all);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (change.isPending) return;
    const publicUrl = publicAddress.trim() === '' ? source.baseUrl : addressOf(publicAddress);
    const days = sourcePatchBody.shape.warnDays.safeParse(Number(warnDays));
    const all = withOther();
    const wrong: typeof mistakes = {
      ...(!all && { owner: t('sources.login.invalid') }),
      ...(!publicUrl && { public: t('sources.address.invalid') }),
      ...(!isName(name) && { name: t('sources.name.invalid') }),
      ...(!days.success && { warnDays: t('sources.edit.warn.invalid') }),
    };
    setMistakes(wrong);
    if (!all || !publicUrl || Object.keys(wrong).length > 0) return;
    setOwners(all);
    setOther('');
    // Sending the owners as they were would start a collection for nothing.
    const moved =
      all.length !== initial.owners.length ||
      all.some(
        (one, i) => one.login !== initial.owners[i]!.login || one.mode !== initial.owners[i]!.mode
      );
    change.mutate(
      {
        ...(name !== initial.name && { name }),
        ...(publicUrl !== initial.publicUrl && { publicUrl }),
        ...(every !== initial.everyMinutes && { everyMinutes: every }),
        ...(Number(warnDays) !== initial.warnDays && { warnDays: Number(warnDays) }),
        ...(moved && { owners: all }),
      },
      { onSuccess: onDone }
    );
  };

  const removed = initial.owners.filter(({ login }) => !owners.some((o) => same(o.login, login)));

  return (
    <form ref={form} onSubmit={submit} noValidate inert={change.isPending} className="grid gap-4">
      <p className="text-sm text-gray-600 dark:text-gray-400">{t('sources.edit.address')}</p>
      <Input
        label={t('sources.name')}
        error={mistakes.name}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Input
        type="url"
        label={t('sources.public')}
        description={t('sources.public.help')}
        error={mistakes.public}
        value={publicAddress}
        onChange={(event) => setPublicAddress(event.target.value)}
      />
      <EverySelect value={every} onChange={setEvery} />
      <Input
        type="number"
        min={1}
        max={90}
        label={t('sources.edit.warn')}
        error={mistakes.warnDays}
        value={warnDays}
        onChange={(event) => setWarnDays(event.target.value)}
      />
      {owners.map((one, index) => (
        <div key={one.login} data-owner className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1">
            <ModeSelect
              owner={one.login}
              value={one.mode}
              onChange={(mode) =>
                setOwners(owners.map((it) => (it === one ? { ...it, mode } : it)))
              }
            />
          </div>
          {owners.length > 1 && (
            <Button
              variant="ghost"
              onClick={() => {
                removedAt.current = index;
                setOwners(owners.filter((it) => it !== one));
              }}
            >
              {t('sources.edit.remove', { owner: one.login })}
            </Button>
          )}
        </div>
      ))}
      {removed.length > 0 && (
        <AlertBanner intent="warning" role="status">
          {t('sources.edit.removed', { owners: removed.map(({ login }) => login).join(', ') })}
        </AlertBanner>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <Input
            ref={otherField}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              addOwner();
            }}
            label={t('sources.edit.add')}
            error={mistakes.owner}
            autoCapitalize="off"
            spellCheck={false}
            value={other}
            onChange={(event) => setOther(event.target.value)}
          />
        </div>
        <Button variant="secondary" onClick={addOwner}>
          {t('sources.edit.add.button')}
        </Button>
      </div>
      {change.error && <AlertBanner intent="danger">{errorText(change.error, i18n)}</AlertBanner>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" loading={change.isPending}>
          {t('sources.edit.save')}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {t('sources.cancel')}
        </Button>
      </div>
    </form>
  );
}
