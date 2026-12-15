import {StyleSheet} from 'react-native';
import {Theme} from '../../utils/types';

export const createStyles = (theme: Theme) =>
  StyleSheet.create({
    card: {
      marginHorizontal: 12,
      marginVertical: 8,
      padding: 14,
      borderRadius: 14,
      backgroundColor: theme.colors.surfaceVariant,
      borderWidth: 1,
      borderColor: theme.colors.outlineVariant,
      gap: 6,
    },
    header: {
      marginBottom: 4,
      gap: 2,
    },
    title: {
      fontWeight: '700',
      color: theme.colors.onSurface,
    },
    subtitle: {
      color: theme.colors.onSurfaceVariant,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: 10,
      gap: 10,
    },
    rowBorder: {
      borderTopWidth: 1,
      borderTopColor: theme.colors.outlineVariant,
    },
    info: {
      flex: 1,
      gap: 4,
    },
    modelName: {
      fontWeight: '600',
      color: theme.colors.onSurface,
    },
    metaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    sizeText: {
      fontWeight: '600',
      color: theme.colors.onSurface,
    },
    fitsBadge: {
      borderRadius: 10,
      paddingVertical: 1,
      paddingHorizontal: 7,
      backgroundColor: theme.dark ? '#173B23' : '#DCF5E4',
    },
    fitsBadgeText: {
      fontSize: 11,
      fontWeight: '600',
      color: theme.dark ? '#7EE787' : '#146C2E',
    },
    summaryText: {
      color: theme.colors.onSurfaceVariant,
    },
  });
