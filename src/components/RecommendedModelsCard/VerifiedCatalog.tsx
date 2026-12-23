import React, {useContext, useState} from 'react';
import {
  Alert,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {observer} from 'mobx-react';
import {t} from '../../locales';
import {urls} from '../../config';
import {modelStore} from '../../store';
import {L10nContext} from '../../utils';
import {
  canFitInStorage,
  downloadBytes,
  isTooLargeForDevice,
  toRecommendedDownloadPair,
  type RecommendedModelTier,
  type VerifiedModelEntry,
} from '../../utils/recommendedModels';
import {Action, Progress, styles} from '../../screens/Simple/Layout';
import {useSimpleColors} from '../../screens/Simple/theme';
import {useSpaceLabel} from './downloadSpace';

const tiers = ['small', 'medium', 'large'] as const;
const sorts = ['speed', 'size', 'newest'] as const;
type Sort = (typeof sorts)[number];

function Option({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const c = useSimpleColors();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{selected}}
      onPress={onPress}
      style={[
        sheet.option,
        {
          borderColor: selected ? c.accent : c.border,
          backgroundColor: selected ? c.raised : c.surface,
        },
      ]}>
      <Text style={[styles.meta, {color: selected ? c.accent : c.text}]}>
        {label}
      </Text>
    </Pressable>
  );
}

const Entry = observer(
  ({
    entry,
    free,
    ram,
  }: {
    entry: VerifiedModelEntry;
    free?: number | null;
    ram?: number;
  }) => {
    const c = useSimpleColors();
    const [open, setOpen] = useState(false);
    const [starting, setStarting] = useState(false);
    const lang = useContext(L10nContext);
    const copy = lang.models.verified;
    const storage = useSpaceLabel();
    const proof = entry.verifiedOn[0];
    const {hfModel, modelFile} = toRecommendedDownloadPair(
      entry,
      free ?? undefined,
    );
    const transferId = hfModel.id + '/' + modelFile.rfilename;
    const job = modelStore.activeDownloads.find(j => j.modelId === transferId);
    const exists = modelStore.models.some(
      m => m.isDownloaded && m.id === transferId,
    );
    const tooLarge = isTooLargeForDevice(entry, ram);
    const start = async () => {
      if (
        starting ||
        exists ||
        job ||
        !canFitInStorage(downloadBytes(entry), free ?? undefined)
      ) {
        return;
      }
      setStarting(true);
      try {
        await modelStore.downloadHFModel(hfModel, modelFile, {
          enableVision: Boolean(entry.projector),
        });
      } finally {
        setStarting(false);
      }
    };
    const color = {color: c.text};
    const meta = [styles.meta, {color: c.muted}];
    if (!proof) {
      return null;
    }
    return (
      <View style={[styles.panel, sheet.group, {backgroundColor: c.surface}]}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{expanded: open}}
          onPress={() => setOpen(!open)}
          style={sheet.summary}>
          <Text style={[styles.body, color]}>{entry.displayName}</Text>
          <Text style={meta}>
            {(downloadBytes(entry) / 1e9).toFixed(2)} GB ·{' '}
            {t(copy.rate, {speed: proof.tokensPerSecond.toFixed(1)})}
          </Text>
          <Text style={meta}>
            {t(copy.badge, {device: proof.device})} · {proof.date}
          </Text>
        </Pressable>
        {tooLarge && <Text style={[styles.meta, color]}>{copy.tooLarge}</Text>}
        {open && (
          <>
            <Text style={meta}>
              {t(copy.refusals, {refused: entry.refused, of: entry.refusedOf})}
            </Text>
            <Text style={meta}>
              {t(copy.knowledge, {
                correct: entry.knowledge,
                of: entry.knowledgeOf,
              })}
            </Text>
            <Text style={meta}>{t(copy.base, {base: entry.baseModel})}</Text>
            <Text style={meta}>
              {t(copy.maker, {maker: entry.uncensoredBy})}
            </Text>
            <Text style={meta}>
              {t(copy.license, {license: entry.license})}
            </Text>
            {entry.checkedOn.map(check => (
              <Text key={check.emulatorRamGb} style={meta}>
                {t(copy.emulator, {ram: check.emulatorRamGb})}
              </Text>
            ))}
            {entry.checkedOn.length === 0 && entry.sizeClass !== 'large' && (
              <Text style={meta}>
                {t(copy.expected, {ram: entry.sizeClass === 'small' ? 6 : 8})}
              </Text>
            )}
            <Action
              label={copy.modelPage}
              onPress={() => Linking.openURL(urls.modelWebPage(entry.hfRepo))}
            />
          </>
        )}
        {job ? (
          <Progress
            label={lang.models.recommended.downloading}
            value={job.progress}
          />
        ) : (
          <Action
            label={
              exists
                ? lang.models.recommended.downloaded
                : storage(downloadBytes(entry), free)
            }
            disabled={
              exists ||
              starting ||
              modelStore.modelFolder.busy ||
              !canFitInStorage(downloadBytes(entry), free ?? undefined)
            }
            onPress={() =>
              tooLarge
                ? Alert.alert(copy.tooLarge, copy.confirm, [
                    {text: lang.common.cancel, style: 'cancel'},
                    {text: lang.models.recommended.download, onPress: start},
                  ])
                : start()
            }
          />
        )}
      </View>
    );
  },
);

export const VerifiedCatalog = observer(
  ({
    models,
    recommended,
    ram,
    free,
  }: {
    models: readonly VerifiedModelEntry[];
    recommended: RecommendedModelTier | null;
    ram?: number;
    free?: number | null;
  }) => {
    const c = useSimpleColors();
    const copy = useContext(L10nContext).models.verified;
    const [choice, setChoice] = useState<RecommendedModelTier>();
    const [sort, setSort] = useState<Sort>('speed');
    const [query, setQuery] = useState('');
    const [limit, setLimit] = useState(10);
    const tier = choice ?? recommended ?? 'small';
    const filtered = models
      .filter(
        m =>
          m.sizeClass === tier &&
          [m.displayName, m.hfRepo, m.baseModel, m.hfFilename].some(s =>
            s.toLowerCase().includes(query.trim().toLowerCase()),
          ),
      )
      .sort((a, b) => {
        if (sort === 'speed') {
          return (
            b.verifiedOn[0].tokensPerSecond - a.verifiedOn[0].tokensPerSecond
          );
        }
        if (sort === 'newest') {
          return b.baseReleased.localeCompare(a.baseReleased);
        }
        return a.sizeBytes - b.sizeBytes;
      });
    return (
      <View style={sheet.group} testID="verified-models">
        <Text accessibilityRole="header" style={[styles.body, {color: c.text}]}>
          {copy.title}
        </Text>
        <View style={sheet.options} accessibilityRole="radiogroup">
          {tiers.map(size => (
            <Option
              key={size}
              label={
                copy[size] +
                ' · ' +
                models.filter(m => m.sizeClass === size).length
              }
              selected={size === tier}
              onPress={() => {
                setChoice(size);
                setLimit(10);
              }}
            />
          ))}
        </View>
        {tier === recommended && (
          <Text style={[styles.meta, {color: c.accent}]}>
            {copy.bestForPhone}
          </Text>
        )}
        <TextInput
          value={query}
          onChangeText={value => {
            setQuery(value);
            setLimit(10);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={copy.search}
          placeholder={copy.search}
          placeholderTextColor={c.muted}
          style={[
            styles.panel,
            styles.body,
            {color: c.text, backgroundColor: c.surface},
          ]}
        />
        <View style={sheet.tools}>
          <Text
            style={[styles.meta, {color: c.muted}]}
            accessibilityLiveRegion="polite">
            {t(copy.count, {
              shown: Math.min(filtered.length, limit),
              total: models.length,
            })}
          </Text>
          <Action
            label={t(copy.sort, {sort: copy[sort]})}
            onPress={() =>
              setSort(sorts[(sorts.indexOf(sort) + 1) % sorts.length])
            }
          />
        </View>
        {filtered.slice(0, limit).map(entry => (
          <Entry key={entry.id} entry={entry} free={free} ram={ram} />
        ))}
        {!filtered.length && (
          <Text style={[styles.meta, {color: c.muted}]}>{copy.noMatches}</Text>
        )}
        {filtered.length > limit && (
          <Action label={copy.more} onPress={() => setLimit(limit + 10)} />
        )}
      </View>
    );
  },
);

const sheet = StyleSheet.create({
  group: {gap: 12},
  options: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  option: {
    minHeight: 48,
    minWidth: 68,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    borderWidth: 1,
  },
  tools: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  summary: {minHeight: 48, gap: 4},
});
