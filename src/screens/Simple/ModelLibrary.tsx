import React, {useContext, useState} from 'react';
import {
  Alert,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {observer} from 'mobx-react';
import {
  NavigationRouteContext,
  useFocusEffect,
  useNavigation,
  type ParamListBase,
} from '@react-navigation/native';
import type {DrawerNavigationProp} from '@react-navigation/drawer';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';

import {modelStore} from '../../store';
import {L10nContext, extractModelPrecision, getLLMFiles} from '../../utils';
import {t} from '../../locales';
import {urls} from '../../config';
import type {DownloadMemory} from '../../hooks/useDownloadMemory';
import {ROUTES} from '../../utils/navigationConstants';
import {
  evaluatePreDownloadFit,
  type PreDownloadFitAssessment,
} from '../../utils/preDownloadFit';
import {
  canFitInStorage,
  candidateDetails,
  isTooLargeForDevice,
  optionalLargeLabel,
  toRecommendedDownloadPair,
} from '../../utils/recommendedModels';
import type {Model, HuggingFaceModel, ModelFile} from '../../utils/types';
import {
  useFreeStorage,
  useSpaceLabel,
} from '../../components/RecommendedModelsCard/downloadSpace';
import {IconAction} from './Controls';
import {
  activate,
  download,
  fitFor,
  isReady,
  onPhone,
  labelFor,
  hasUncensoredMarker,
  isUncensoredModel,
} from './library';
import {Folder, LARGE_DISPLAY_WIDTH, Page, Progress, styles} from './Layout';
import {ModelSearch} from './ModelSearch';
import {phonePick} from './phonePick';
import {matchesKinds, orderedSections, readKinds} from './modelSections';
import {catalogEntryOf, catalogMatch} from '../../utils/catalogMatch';
import {
  LIBRARY_CATALOG,
  sizeTier,
  type LibraryEntry,
} from '../../utils/libraryCatalog';
import {badgesFor, kindsOf, type ModelKind} from '../../utils/modelKinds';
import {KindBadges} from './KindBadges';
import {KindFilter} from './KindFilter';
import {TestedLines} from './TestedLines';
import {useSimpleColors} from './theme';

type Entry = LibraryEntry;
type Row = {
  id: string;
  name: string;
  tier: Entry['tier'];
  category: Entry['category'];
  bytes: number;
  fit: PreDownloadFitAssessment;
  loaded: boolean;
  tooLarge: boolean;
  model?: Model;
  entry?: Entry;
  remote?: {hfModel: HuggingFaceModel; modelFile: ModelFile};
};

/**
 * The catalog names the kinds of its files. Any other file takes text, plus
 * images once its projector is on the phone: a search downloads without it.
 */
function kindsOfRow({entry, model}: Row): ModelKind[] {
  if (entry) return kindsOf(entry);
  const projector = model && modelStore.getProjectionModelStatus(model).state;
  return projector === 'downloaded' ? ['text', 'image'] : ['text'];
}

const ram = {small: 6, medium: 8, large: 12};
/** Full label such as Q4_K_M; extractModelPrecision shortens it to q4. */
const variantOf = (filename: string) =>
  filename
    .match(/(?:^|[-_./])(i?q\d\w*|bf16|f16|f32)(?=[-.]|$)/i)?.[1]
    .toUpperCase();
const verified = (entry?: Entry) =>
  entry && 'verifiedOn' in entry && entry.verifiedOn.length ? entry : undefined;

function localRow(
  model: Model,
  descriptions: Parameters<typeof candidateDetails>[1],
  memory?: DownloadMemory,
): Row {
  const loaded = modelStore.activeModelId === model.id && !!modelStore.engine;
  const digest = model.hash || model.hfModelFile?.lfs?.oid;
  const entry = catalogEntryOf(model);
  const pinned = digest ? candidateDetails(digest, descriptions) : undefined;
  const fit = fitFor(model, memory);
  return {
    id: model.id,
    model,
    entry,
    tier: entry?.tier ?? sizeTier(fit.weightsBytes || model.size),
    category:
      entry?.category ?? (isUncensoredModel(model) ? 'uncensored' : 'censored'),
    loaded,
    fit,
    name: entry?.displayName ?? pinned?.displayName ?? labelFor(model),
    bytes: fit.totalDownloadBytes || model.size,
    tooLarge: !loaded && fit.kind === 'will_not_fit',
  };
}

function catalogRow(entry: Entry, memory?: DownloadMemory): Row {
  const {modelFile, hfModel} = toRecommendedDownloadPair(entry);
  const fit = evaluatePreDownloadFit(modelFile, hfModel, {
    ...memory,
    contextInitParams: modelStore.contextInitParams,
    includeVisionProjector: true,
  });
  const proof = verified(entry);
  return {
    id: entry.id,
    entry,
    fit,
    tier: entry.tier,
    category: entry.category,
    name: entry.displayName,
    loaded: false,
    bytes: fit.totalDownloadBytes,
    tooLarge:
      fit.kind === 'will_not_fit' ||
      Boolean(
        proof &&
        memory?.deviceMemoryBytes &&
        isTooLargeForDevice(proof, memory.deviceMemoryBytes),
      ),
  };
}

const ModelCard = observer(
  ({
    row,
    free,
    firstDownload,
    chatForCurrentVisit,
  }: {
    row: Row;
    free?: number | null;
    firstDownload: boolean;
    chatForCurrentVisit: () => () => void;
  }) => {
    const c = useSimpleColors();
    const lang = useContext(L10nContext);
    const copy = lang.models.library;
    const {notVerified} = lang.models;
    const [open, setOpen] = useState(false);
    const [starting, setStarting] = useState(false);
    const {model, entry, name, loaded, fit, tooLarge, bytes} = row;
    const proof = verified(entry);
    const ready = !!model && isReady(model);
    // A pair whose chat file is on the phone only needs its projector.
    const missing = model ? fit.mmprojBytes : bytes;
    const space = useSpaceLabel()(missing, free);
    const job = modelStore.activeDownloads.find(
      d => d.modelId === row.id || d.model.id === row.id,
    );
    const locked =
      modelStore.isGenerationBusy ||
      modelStore.isContextLoading ||
      modelStore.modelFolder.busy;
    const waiting = !loaded && fit.kind === 'unknown';
    const canDownload =
      !locked &&
      !starting &&
      !job &&
      !waiting &&
      canFitInStorage(missing, free ?? undefined) &&
      row.remote?.modelFile.isCompleteSplit !== false &&
      (!tooLarge || (!!proof && !row.remote));
    const notice =
      proof || entry?.testedOn?.length
        ? ''
        : notVerified.title + '. ' + notVerified.body;
    const begin = async () => {
      if (
        (!entry && !row.remote) ||
        !canDownload ||
        modelStore.modelFolder.busy ||
        modelStore.isGenerationBusy
      )
        return;
      setStarting(true);
      try {
        const pair =
          row.remote ??
          (entry && toRecommendedDownloadPair(entry, free ?? undefined));
        if (!pair) return;
        const openChat = firstDownload ? chatForCurrentVisit() : undefined;
        await download(pair.hfModel, pair.modelFile);
        openChat?.();
      } finally {
        setStarting(false);
      }
    };
    const askDownload = () =>
      Alert.alert(
        tooLarge ? lang.models.verified.tooLarge : name,
        [space, notice, tooLarge && lang.models.verified.confirm]
          .filter(Boolean)
          .join('\n\n'),
        [
          {text: lang.common.cancel, style: 'cancel'},
          {text: lang.models.recommended.download, onPress: begin},
        ],
      );
    const remove = () =>
      Alert.alert(t(copy.deleteTitle, {name}), copy.keepChats, [
        {text: lang.common.cancel, style: 'cancel'},
        {
          text: copy.delete,
          style: 'destructive',
          onPress: async () => {
            if (
              !model ||
              modelStore.isGenerationBusy ||
              modelStore.isContextLoading ||
              modelStore.modelFolder.busy
            )
              return;
            try {
              await modelStore.deleteModel(model);
            } catch {
              Alert.alert(copy.deleteFailed, copy.closeChat);
            }
          },
        },
      ]);
    const verdict = tooLarge
      ? copy.tooLarge
      : waiting
        ? copy.unknown
        : fit.kind === 'fits_smaller_context' && !loaded
          ? copy.tight
          : copy.fits;
    const size = bytes > 0 ? (bytes / 1e9).toFixed(1) + ' GB' : copy.noSize;
    // A repository's files share a name, so each row says which variant it is.
    const variant = row.remote && variantOf(row.remote.modelFile.rfilename);
    const badge = loaded
      ? copy.inUse
      : model && modelStore.loadingModel?.id === model.id
        ? copy.loading
        : '';
    const badges = badgesFor({
      kindsIn: kindsOfRow(row),
      thinking: entry?.thinking,
      tools: entry?.tools,
    });
    const suffix = row.id;
    const testID = model
      ? 'local-card-' + model.id
      : row.remote
        ? 'search-card-' + row.id
        : 'recommended-card-' + suffix;
    const deleteAction = (
      <IconAction
        label={t(copy.remove, {name})}
        name="trash-can-outline"
        onPress={remove}
        disabled={locked}
      />
    );
    return (
      <View
        testID={testID}
        style={[
          sheet.card,
          {backgroundColor: c.surface},
          tooLarge && sheet.dim,
        ]}>
        <View style={styles.row}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{expanded: open, selected: loaded}}
            accessibilityLabel={[
              name,
              variant,
              size,
              verdict,
              badge,
              ...badges.map(kind => lang.models.kinds[kind]),
            ]
              .filter(Boolean)
              .join(', ')}
            onPress={() => setOpen(value => !value)}
            style={({pressed}) => [
              styles.grow,
              sheet.summary,
              pressed && styles.pressed,
            ]}>
            <View style={styles.row}>
              <Text
                style={[
                  styles.body,
                  styles.grow,
                  {color: loaded ? c.accent : c.text},
                ]}>
                {name}
              </Text>
              <Icon
                name={open ? 'chevron-up' : 'chevron-down'}
                size={18}
                color={c.muted}
                accessible={false}
              />
            </View>
            <View style={sheet.facts}>
              {variant && (
                <Text
                  testID={'variant-' + row.id}
                  style={[
                    sheet.variant,
                    {color: c.accent, borderColor: c.accent},
                  ]}>
                  {variant}
                </Text>
              )}
              <Text style={[styles.meta, {color: c.muted}]}>
                {size} · {verdict}
                {badge ? ' · ' + badge : ''}
              </Text>
              <KindBadges badges={badges} />
            </View>
          </Pressable>
          {model && ready ? (
            loaded ? (
              deleteAction
            ) : (
              <IconAction
                name="play-outline"
                label={t(copy.load, {name})}
                filled
                disabled={locked || tooLarge || waiting}
                onPress={async () => {
                  const openChat = chatForCurrentVisit();
                  if (await activate(model)) openChat();
                }}
              />
            )
          ) : (
            <IconAction
              name="download-outline"
              label={t(copy.download, {name})}
              filled
              testID={'recommended-download-' + suffix}
              disabled={!canDownload}
              onPress={askDownload}
            />
          )}
        </View>
        {(job || starting) && (
          <Progress
            label={lang.models.recommended.downloading}
            value={job?.progress ?? 0}
          />
        )}
        {open && (
          <Details row={row} space={space}>
            {model && !loaded && deleteAction}
          </Details>
        )}
      </View>
    );
  },
);

const Details = observer(
  ({
    row,
    space,
    children,
  }: React.PropsWithChildren<{
    row: Row;
    space: string;
  }>) => {
    const c = useSimpleColors();
    const {
      library: copy,
      descriptions,
      notVerified,
      verified: labels,
    } = useContext(L10nContext).models;
    const {entry, model, fit} = row;
    // A file without a hash matched the catalog by name and size alone.
    const proven =
      model && !model.hash && !model.hfModelFile?.lfs?.oid ? undefined : entry;
    const proof = verified(proven);
    const testedOn = proven?.testedOn ?? [];
    const digest =
      model?.hash ||
      model?.hfModelFile?.lfs?.oid ||
      row.remote?.modelFile.lfs?.oid ||
      entry?.sha256;
    const candidate = digest && candidateDetails(digest, descriptions);
    const description =
      (candidate && candidate.description) || entry?.description;
    const filename =
      entry?.hfFilename ??
      model?.filename ??
      row.remote?.modelFile.rfilename ??
      '';
    const quant =
      entry?.quant ??
      extractModelPrecision(filename)?.toUpperCase() ??
      copy.unavailable;
    const context =
      (row.loaded && modelStore.activeContextSettings?.n_ctx) ||
      fit.suggestedCtx ||
      proof?.nCtx ||
      model?.ggufMetadata?.context_length ||
      model?.hfModelFile?.ggufMetadata?.context_length ||
      row.remote?.modelFile.ggufMetadata?.context_length ||
      modelStore.contextInitParams.n_ctx ||
      4096;
    const source =
      entry?.hfRepo ??
      model?.hfModel?.id ??
      row.remote?.hfModel.id ??
      (candidate
        ? candidate.cardUrl.replace('https://huggingface.co/', '')
        : undefined);
    const page = entry?.cardUrl ?? (source && urls.modelWebPage(source));
    const meta = [styles.meta, {color: c.muted}];
    return (
      <View style={sheet.details}>
        {description && (
          <Text style={[styles.meta, {color: c.text}]}>{description}</Text>
        )}
        <Text style={meta}>{t(copy.quant, {quant})}</Text>
        <Text style={meta}>{t(copy.context, {context})}</Text>
        <Text style={meta}>
          {t(copy.source, {source: source ?? copy.local})}
        </Text>
        <TestedLines records={testedOn} />
        {proof ? (
          <>
            <Text style={meta}>
              {t(labels.badge, {device: proof.verifiedOn[0].device})} ·{' '}
              {proof.verifiedOn[0].date}
            </Text>
            <Text style={meta}>
              {t(labels.rate, {
                speed: proof.verifiedOn[0].tokensPerSecond.toFixed(1),
              })}
            </Text>
            <Text style={meta}>
              {t(labels.refusals, {
                refused: proof.refused,
                of: proof.refusedOf,
              })}
            </Text>
            <Text style={meta}>
              {t(labels.knowledge, {
                correct: proof.knowledge,
                of: proof.knowledgeOf,
              })}
            </Text>
            <Text style={meta}>{t(labels.base, {base: proof.baseModel})}</Text>
            <Text style={meta}>
              {t(labels.maker, {maker: proof.uncensoredBy})}
            </Text>
            <Text style={meta}>
              {t(labels.license, {license: proof.license})}
            </Text>
            {proof.checkedOn.map(check => (
              <Text style={meta} key={check.emulatorRamGb}>
                {t(labels.emulator, {ram: check.emulatorRamGb})}
              </Text>
            ))}
          </>
        ) : (
          !testedOn.length && (
            <Text style={meta}>
              {notVerified.title}. {notVerified.body}
            </Text>
          )
        )}
        {fit.kind !== 'fits' && !row.loaded && (
          <Text style={meta}>{fit.reason}</Text>
        )}
        {optionalLargeLabel(filename, fit) && (
          <Text style={meta}>{optionalLargeLabel(filename, fit)}</Text>
        )}
        {!model && <Text style={meta}>{space}</Text>}
        <View style={styles.row}>
          {page && (
            <Pressable
              accessibilityRole="link"
              style={[sheet.link, styles.grow]}
              onPress={() =>
                Linking.openURL(page).catch(() => Alert.alert(copy.cannotOpen))
              }>
              <Text style={[styles.meta, {color: c.accent}]}>
                {labels.modelPage}
              </Text>
            </Pressable>
          )}
          {children}
        </View>
      </View>
    );
  },
);

// Holds 'uncensored' for a category card and 'uncensored-small' for a size card.
const openCards = new Set<string>();

/** Cleared only when this module loads again, which is a new app start. */
export function resetOpenCategories() {
  openCards.clear();
}

const CardHeader = ({
  title,
  lines,
  open,
  small,
  testID,
  onPress,
}: {
  title: string;
  lines: string[];
  open: boolean;
  small?: boolean;
  testID: string;
  onPress: () => void;
}) => {
  const c = useSimpleColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, ...lines].join(', ')}
      accessibilityState={{expanded: open}}
      testID={testID}
      onPress={onPress}
      style={({pressed}) => [sheet.cardHeader, pressed && styles.pressed]}>
      <View style={styles.row}>
        <Text
          accessibilityRole="header"
          style={[
            small ? sheet.title : styles.heading,
            styles.grow,
            {color: c.text},
          ]}>
          {title}
        </Text>
        <Icon
          name={open ? 'chevron-up' : 'chevron-down'}
          size={22}
          color={c.muted}
          accessible={false}
        />
      </View>
      {lines.map(line => (
        <Text key={line} style={[styles.meta, {color: c.muted}]}>
          {line}
        </Text>
      ))}
    </Pressable>
  );
};

export const ModelLibrary = observer(
  ({memory, children}: React.PropsWithChildren<{memory?: DownloadMemory}>) => {
    const c = useSimpleColors();
    const large = useWindowDimensions().width >= LARGE_DISPLAY_WIDTH;
    const free = useFreeStorage();
    const {
      library: copy,
      verified: labels,
      descriptions,
    } = useContext(L10nContext).models;
    const nav = useNavigation<DrawerNavigationProp<ParamListBase>>();

    // A load may finish after the user leaves Models and comes back.
    // Track the screen visit, since the card itself can move during a load.
    const visit = React.useRef(0);
    useFocusEffect(
      React.useCallback(
        () => () => {
          visit.current += 1;
        },
        [],
      ),
    );
    const chatForCurrentVisit = React.useCallback(() => {
      const started = visit.current;
      return () => {
        if (visit.current === started) nav.navigate(ROUTES.CHAT);
      };
    }, [nav]);

    // The filter lives in the page's address. useRoute throws without a screen.
    const params = useContext(NavigationRouteContext)?.params;
    const [query, setQuery] = useState('');
    const [generation, setGeneration] = useState(0);
    const term = query.trim().toLowerCase();
    const [repo, setRepo] = useState<HuggingFaceModel>();
    const installed = onPhone().map(m => localRow(m, descriptions, memory));
    // While every model takes text only, a kind filter has nothing to narrow: its
    // chips stay away and a choice in the address (kinds=image) hides no model.
    const canFilter = [
      ...installed.map(kindsOfRow),
      ...LIBRARY_CATALOG.map(kindsOf),
    ].some(kinds => !matchesKinds(kinds, ['text']));
    const chosen = canFilter
      ? readKinds((params as {kinds?: unknown} | undefined)?.kinds)
      : [];
    const present = new Set(installed.map(row => row.entry?.sha256));
    const remoteRows =
      repo &&
      getLLMFiles(repo.siblings).map((file): Row => {
        const id = repo.id + '/' + file.rfilename;
        const digest = file.lfs?.oid;
        const entry = catalogMatch(
          file.rfilename,
          file.size ?? 0,
          digest,
          repo.id,
        );
        const existing = installed.find(
          row =>
            row.id === id ||
            (digest &&
              (row.model?.hash || row.model?.hfModelFile?.lfs?.oid) ===
                digest) ||
            (entry && row.entry === entry),
        );
        if (existing) return existing;
        const fit = evaluatePreDownloadFit(file, repo, {
          ...memory,
          contextInitParams: modelStore.contextInitParams,
          includeVisionProjector: false,
        });
        return {
          id,
          entry,
          fit,
          remote: {hfModel: repo, modelFile: file},
          category:
            entry?.category ??
            (hasUncensoredMarker(
              [
                file.rfilename,
                file.displayName,
                ...(file.ggufMetadata?.general_tags ?? []),
              ],
              repo,
            )
              ? 'uncensored'
              : 'censored'),
          tier: entry?.tier ?? sizeTier(fit.weightsBytes),
          name: entry?.displayName ?? file.displayName ?? file.rfilename,
          bytes: fit.totalDownloadBytes,
          loaded: false,
          tooLarge: fit.kind === 'will_not_fit',
        };
      });
    const rows = remoteRows ?? [
      ...installed,
      ...LIBRARY_CATALOG.filter(entry => !present.has(entry.sha256)).map(
        entry => catalogRow(entry, memory),
      ),
    ];
    const matches =
      remoteRows ??
      rows.filter(
        row =>
          matchesKinds(kindsOfRow(row), chosen) &&
          [
            row.name,
            row.model?.filename,
            row.entry?.hfFilename,
            row.entry?.hfRepo,
            verified(row.entry)?.baseModel,
          ].some(value => value?.toLowerCase().includes(term)),
      );
    const pick = !repo && !term ? phonePick(matches, memory, free) : undefined;
    const picked = (params as {bestFit?: unknown} | undefined)?.bestFit === '1';
    const filtered = picked && pick ? [pick] : matches;
    const groups = orderedSections(filtered);
    // A search or a kind filter opens only the cards that hold a match and
    // never changes what was opened by hand.
    const narrowed = !!term || chosen.length > 0 || (picked && !!pick);
    const isOpen = (id: string, items: Row[]) =>
      narrowed ? items.length > 0 : openCards.has(id);
    const toggle = (id: string) => {
      if (narrowed) return;
      if (!openCards.delete(id)) openCards.add(id);
      setGeneration(generation + 1);
    };
    const counts = (items: Row[]) => [
      t(items.length === 1 ? copy.model : copy.models, {count: items.length}),
      t(copy.downloaded, {
        count: items.filter(row => row.model && isReady(row.model)).length,
      }),
    ];
    return (
      <Page
        title="Models"
        maxWidth={large ? 1120 : undefined}
        persistentScrollbar={!!repo}>
        <ModelSearch
          repo={repo}
          onSelectRepo={setRepo}
          onQueryChange={setQuery}
          count={t(labels.count, {shown: filtered.length, total: rows.length})}
        />
        {!repo && canFilter && (
          <KindFilter
            chosen={chosen}
            empty={!filtered.length}
            onChange={kinds =>
              nav.setParams({kinds: kinds.join(',') || undefined})
            }
          />
        )}
        {pick && (
          <Pressable
            testID="phone-pick"
            accessibilityRole="checkbox"
            accessibilityState={{checked: picked}}
            accessibilityLabel={labels.bestForPhone}
            accessibilityValue={{text: labels[pick.tier]}}
            onPress={() => nav.setParams({bestFit: picked ? undefined : '1'})}
            style={({pressed}) => [
              styles.button,
              styles.row,
              sheet.pick,
              {borderColor: picked ? c.accent : c.border},
              pressed && styles.pressed,
            ]}>
            <Icon
              name={picked ? 'checkbox-marked' : 'checkbox-blank-outline'}
              size={22}
              color={c.accent}
              accessible={false}
            />
            <Text style={[styles.action, styles.grow, {color: c.text}]}>
              {labels.bestForPhone} · {labels[pick.tier]}
            </Text>
          </Pressable>
        )}
        {children}
        {repo && !rows.length && (
          <Text style={[styles.meta, {color: c.muted}]}>{copy.noFiles}</Text>
        )}
        <View
          testID="category-cards"
          style={[sheet.categories, large && sheet.categoriesLarge]}>
          {groups.map(({category, sections}) => {
            const members = sections.flatMap(section => section.rows);
            const open = isOpen(category, members);
            return (
              <View
                key={category}
                style={[
                  sheet.category,
                  large && sheet.categoryLarge,
                  {backgroundColor: c.raised, borderColor: c.border},
                ]}>
                <CardHeader
                  title={copy[category]}
                  lines={counts(members)}
                  open={open}
                  testID={'category-card-' + category}
                  onPress={() => toggle(category)}
                />
                {open &&
                  sections.map(({tier, rows: items}) => {
                    const id = category + '-' + tier;
                    const sizeOpen = isOpen(id, items);
                    return (
                      <View
                        key={tier}
                        testID={id}
                        style={[sheet.size, {backgroundColor: c.canvas}]}>
                        <CardHeader
                          small
                          title={labels[tier]}
                          lines={[
                            t(copy.memoryBand, {ram: ram[tier]}),
                            counts(items).join(' · '),
                          ]}
                          open={sizeOpen}
                          testID={'size-card-' + id}
                          onPress={() => toggle(id)}
                        />
                        {sizeOpen &&
                          items.map(row => (
                            <ModelCard
                              key={row.id}
                              row={row}
                              free={free}
                              firstDownload={!repo && !installed.length}
                              chatForCurrentVisit={chatForCurrentVisit}
                            />
                          ))}
                      </View>
                    );
                  })}
              </View>
            );
          })}
        </View>
        <Folder copiedFiles />
      </Page>
    );
  },
);

const sheet = StyleSheet.create({
  pick: {borderWidth: 1},
  categories: {gap: 18},
  categoriesLarge: {flexDirection: 'row', alignItems: 'flex-start', gap: 16},
  categoryLarge: {flex: 1},
  category: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 8,
    gap: 12,
  },
  cardHeader: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  size: {borderRadius: 12, padding: 8, gap: 12},
  title: {fontSize: 15, fontWeight: '600', lineHeight: 22},
  card: {
    borderRadius: 12,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 8,
  },
  dim: {opacity: 0.82},
  summary: {minHeight: 48, justifyContent: 'center'},
  facts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: 8,
    rowGap: 4,
  },
  variant: {
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 20,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 8,
  },
  details: {gap: 8, paddingTop: 12, paddingRight: 8},
  link: {minHeight: 48, justifyContent: 'center'},
});
