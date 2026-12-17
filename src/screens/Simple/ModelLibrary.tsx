import React, {useContext, useState} from 'react';
import {Alert, Linking, Pressable, StyleSheet, Text, View} from 'react-native';
import {observer} from 'mobx-react';
import {useNavigation, type ParamListBase} from '@react-navigation/native';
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
  RECOMMENDED_DEFAULT_MODELS,
  toRecommendedDownloadPair,
  VERIFIED_MODELS,
  type RecommendedModelEntry,
  type VerifiedModelEntry,
} from '../../utils/recommendedModels';
import type {Model, HuggingFaceModel, ModelFile} from '../../utils/types';
import {
  useFreeStorage,
  useSpaceLabel,
} from '../../components/RecommendedModelsCard/downloadSpace';
import {IconAction} from './Controls';
import {activate, download, fitFor, onPhone} from './library';
import {Folder, Page, Progress, styles} from './Layout';
import {ModelSearch} from './ModelSearch';
import {orderedSections, compareModels, type Section} from './modelSections';
import {useSimpleColors} from './theme';

type Entry = RecommendedModelEntry | VerifiedModelEntry;
type Row = {
  id: string;
  name: string;
  tier: Section | 'search';
  bytes: number;
  fit: PreDownloadFitAssessment;
  loaded: boolean;
  tooLarge: boolean;
  model?: Model;
  entry?: Entry;
  remote?: {hfModel: HuggingFaceModel; modelFile: ModelFile};
};

const ram = {small: 6, medium: 8, large: 12};
const verified = (entry?: Entry) =>
  entry && 'verifiedOn' in entry && entry.verifiedOn.length ? entry : undefined;

const sameFile = (model: Model, entry: Entry) => {
  const hash = model.hash || model.hfModelFile?.lfs?.oid;
  if (hash) return hash === entry.sha256;
  if ('verifiedOn' in entry)
    return model.id === entry.id && model.size === entry.sizeBytes;
  return (
    model.id === entry.id ||
    (model.filename === entry.hfFilename &&
      model.size === entry.sizeBytes &&
      (!model.hfModel || model.hfModel.id === entry.hfRepo))
  );
};

function localRow(
  model: Model,
  descriptions: Parameters<typeof candidateDetails>[1],
  memory?: DownloadMemory,
): Row {
  const loaded = modelStore.activeModelId === model.id && !!modelStore.engine;
  const entry =
    VERIFIED_MODELS.find(m => sameFile(model, m)) ??
    RECOMMENDED_DEFAULT_MODELS.find(m => sameFile(model, m));
  const digest = model.hash || model.hfModelFile?.lfs?.oid;
  const pinned = digest ? candidateDetails(digest, descriptions) : undefined;
  const fit = fitFor(model, memory);
  return {
    id: model.id,
    model,
    entry,
    tier: 'phone',
    loaded,
    fit,
    name:
      entry?.displayName ??
      pinned?.displayName ??
      model.name.replace(/\.gguf$/i, ''),
    bytes: fit.weightsBytes || model.size,
    tooLarge: !loaded && fit.kind === 'will_not_fit',
  };
}

function catalogRow(entry: Entry, memory?: DownloadMemory): Row {
  const {modelFile, hfModel} = toRecommendedDownloadPair(entry);
  const fit = evaluatePreDownloadFit(modelFile, hfModel, {
    ...memory,
    contextInitParams: modelStore.contextInitParams,
    includeVisionProjector: false,
  });
  const proof = verified(entry);
  return {
    id: entry.id,
    entry,
    fit,
    tier: entry.tier,
    name: entry.displayName,
    loaded: false,
    bytes: entry.sizeBytes,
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
  }: {
    row: Row;
    free?: number | null;
    firstDownload: boolean;
  }) => {
    const c = useSimpleColors();
    const nav = useNavigation<DrawerNavigationProp<ParamListBase>>();
    const lang = useContext(L10nContext);
    const copy = lang.models.library;
    const {notVerified} = lang.models;
    const [open, setOpen] = useState(false);
    const [starting, setStarting] = useState(false);
    const {model, entry, name, loaded, fit, tooLarge, bytes} = row;
    const proof = verified(entry);
    const space = useSpaceLabel()(bytes, free);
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
      canFitInStorage(bytes, free ?? undefined) &&
      row.remote?.modelFile.isCompleteSplit !== false &&
      (!tooLarge || (!!proof && !row.remote));
    const notice = proof ? '' : notVerified.title + '. ' + notVerified.body;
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
        await download(pair.hfModel, pair.modelFile);
        if (firstDownload) nav.navigate(ROUTES.CHAT);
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
    const badge = loaded
      ? copy.inUse
      : model && modelStore.loadingModel?.id === model.id
        ? copy.loading
        : '';
    const suffix = entry && !proof ? entry.tier : row.id;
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
            accessibilityLabel={[name, size, verdict, badge]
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
            <Text style={[styles.meta, {color: c.muted}]}>
              {size} · {verdict}
              {badge ? ' · ' + badge : ''}
            </Text>
          </Pressable>
          {model ? (
            loaded ? (
              deleteAction
            ) : (
              <IconAction
                name="play-outline"
                label={t(copy.load, {name})}
                filled
                disabled={locked || tooLarge || waiting}
                onPress={async () => {
                  if (await activate(model)) nav.navigate(ROUTES.CHAT);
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
    const proof =
      model && !model.hash && !model.hfModelFile?.lfs?.oid
        ? undefined
        : verified(entry);
    const digest =
      model?.hash ||
      model?.hfModelFile?.lfs?.oid ||
      row.remote?.modelFile.lfs?.oid ||
      entry?.sha256;
    const candidate = digest && candidateDetails(digest, descriptions);
    const defaults = {
      small: descriptions.defaultSmall,
      medium: descriptions.defaultMedium,
      large: descriptions.defaultLarge,
    };
    const description =
      entry && !verified(entry)
        ? defaults[entry.tier]
        : (candidate && candidate.description) || entry?.description;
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
          <Text style={meta}>
            {notVerified.title}. {notVerified.body}
          </Text>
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

export const ModelLibrary = observer(
  ({memory, children}: React.PropsWithChildren<{memory?: DownloadMemory}>) => {
    const c = useSimpleColors();
    const free = useFreeStorage();
    const {
      library: copy,
      verified: labels,
      descriptions,
    } = useContext(L10nContext).models;
    const [query, setQuery] = useState('');
    const term = query.trim().toLowerCase();
    const models = onPhone();
    // Keep publication separate from the size and memory filters on this page.
    const catalog: readonly Entry[] = VERIFIED_MODELS.length
      ? VERIFIED_MODELS
      : RECOMMENDED_DEFAULT_MODELS;
    const rows = [
      ...models.map(m => localRow(m, descriptions, memory)),
      ...catalog
        .filter(entry => !models.some(m => sameFile(m, entry)))
        .map(entry => catalogRow(entry, memory)),
    ];
    const filtered = rows.filter(row =>
      [
        row.name,
        row.model?.filename,
        row.entry?.hfFilename,
        row.entry?.hfRepo,
        verified(row.entry)?.baseModel,
      ].some(value => value?.toLowerCase().includes(term)),
    );
    const groups = orderedSections(filtered);
    return (
      <Page title="Models">
        <ModelSearch
          renderFiles={repo => {
            const matches = getLLMFiles(repo.siblings)
              .map((file): Row => {
                const id = repo.id + '/' + file.rfilename;
                const existing = models.find(m => m.id === id);
                if (existing) return localRow(existing, descriptions, memory);
                const entry = [
                  ...VERIFIED_MODELS,
                  ...RECOMMENDED_DEFAULT_MODELS,
                ].find(m => m.id === id && m.sha256 === file.lfs?.oid);
                const pinned =
                  file.lfs && candidateDetails(file.lfs.oid, descriptions);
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
                  tier: 'search',
                  name:
                    entry?.displayName ??
                    pinned?.displayName ??
                    file.displayName ??
                    file.rfilename,
                  bytes: fit.totalDownloadBytes,
                  loaded: false,
                  tooLarge: !fit.canOneTapDownload,
                };
              })
              .sort(compareModels);
            return matches.length ? (
              matches.map(row => (
                <ModelCard
                  key={row.id}
                  row={row}
                  free={free}
                  firstDownload={false}
                />
              ))
            ) : (
              <Text style={[styles.meta, {color: c.muted}]}>
                {copy.noFiles}
              </Text>
            );
          }}
          onQueryChange={setQuery}
          count={t(labels.count, {shown: filtered.length, total: rows.length})}
        />
        {children}
        {groups.map(group => {
          const {tier} = group;
          const count = group.rows.length;
          const amount = t(count === 1 ? copy.model : copy.models, {count});
          const title =
            tier === 'phone'
              ? t(copy.phone, {amount})
              : t(copy.group, {tier: labels[tier], amount, ram: ram[tier]});
          return (
            <View key={tier} style={sheet.group}>
              <Text
                accessibilityRole="header"
                style={[sheet.title, {color: c.text}]}>
                {title}
              </Text>
              {group.rows.map(row => (
                <ModelCard
                  key={row.id}
                  row={row}
                  free={free}
                  firstDownload={!models.length}
                />
              ))}
            </View>
          );
        })}
        <Folder />
      </Page>
    );
  },
);

const sheet = StyleSheet.create({
  group: {gap: 12},
  title: {fontSize: 15, fontWeight: '600', lineHeight: 22},
  card: {
    borderRadius: 12,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 8,
  },
  dim: {opacity: 0.82},
  summary: {minHeight: 48, justifyContent: 'center'},
  details: {gap: 8, paddingTop: 12, paddingRight: 8},
  link: {minHeight: 48, justifyContent: 'center'},
});
