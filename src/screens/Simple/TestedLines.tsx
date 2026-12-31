import React, {useContext} from 'react';
import {Text} from 'react-native';
import {observer} from 'mobx-react';

import {latestLoadStats} from '../../services/capability';
import {modelStore, uiStore} from '../../store';
import {t} from '../../locales';
import {L10nContext} from '../../utils';
import type {TestedOn} from '../../utils/modelKinds';
import {styles} from './Layout';
import {useSimpleColors} from './theme';

const oneDecimal = {minimumFractionDigits: 1, maximumFractionDigits: 1};

/** 1 line per device that passed the model check, in the app's language. */
export const TestedLines = observer(
  ({records}: {records: readonly TestedOn[]}) => {
    const c = useSimpleColors();
    const {tested} = useContext(L10nContext).models;
    // Without a language, both formats would follow the phone and not the app.
    const language = uiStore.language.replace('_', '-');
    return (
      <>
        {records.map(({device, date, tokensPerSecond}) => (
          <Text key={device} style={[styles.meta, {color: c.muted}]}>
            {t(tested.line, {
              device,
              // A date without a time is midnight UTC: read it there, or a phone
              // west of Greenwich shows the day before.
              date: new Date(date).toLocaleDateString(language, {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                timeZone: 'UTC',
              }),
              speed: tokensPerSecond.toLocaleString(language, oneDecimal),
            })}
          </Text>
        ))}
      </>
    );
  },
);

/** How the model did here: its last load, and its speed with those settings. */
export const PhoneLines = observer(({modelId}: {modelId: string}) => {
  const c = useSimpleColors();
  const {onThisPhone: copy} = useContext(L10nContext).models;
  const stats = latestLoadStats(modelStore.loadStats, modelId);
  if (!stats) {
    return null;
  }
  const language = uiStore.language.replace('_', '-');
  const format = (value: number) => value.toLocaleString(language, oneDecimal);
  return (
    <>
      <Text testID="phone-load" style={[styles.meta, {color: c.muted}]}>
        {t(copy.load, {seconds: format(stats.loadMs / 1000)})}
      </Text>
      {stats.tokensPerSecond !== undefined && (
        <Text testID="phone-speed" style={[styles.meta, {color: c.muted}]}>
          {t(copy.speed, {speed: format(stats.tokensPerSecond)})}
        </Text>
      )}
    </>
  );
});
