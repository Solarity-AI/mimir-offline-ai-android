import {StyleSheet} from 'react-native';
import {Theme} from '../../utils/types';

export const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      paddingHorizontal: 16,
      paddingBottom: 20,
      gap: 12,
    },
    plainSummaryBox: {
      backgroundColor: theme.colors.errorContainer,
      borderRadius: 12,
      padding: 12,
    },
    plainSummaryText: {
      color: theme.colors.onErrorContainer,
      fontWeight: '500',
    },
    privacyNote: {
      color: theme.colors.onSurfaceVariant,
    },
    sectionHeading: {
      fontWeight: '600',
      color: theme.colors.onSurface,
      marginTop: 4,
    },
    table: {
      borderRadius: 12,
      borderWidth: 1,
      borderColor: theme.colors.outlineVariant,
      backgroundColor: theme.colors.surfaceVariant,
      overflow: 'hidden',
    },
    tableRow: {
      flexDirection: 'row',
      paddingVertical: 10,
      paddingHorizontal: 12,
      gap: 12,
      alignItems: 'flex-start',
    },
    tableRowBorder: {
      borderTopWidth: 1,
      borderTopColor: theme.colors.outlineVariant,
    },
    tableQuestion: {
      width: 56,
      fontWeight: '700',
      color: theme.colors.onSurface,
    },
    tableAnswer: {
      flex: 1,
      color: theme.colors.onSurface,
    },
    divider: {
      marginVertical: 4,
    },
    detailsToggle: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 8,
    },
    detailsToggleText: {
      color: theme.colors.onSurface,
      fontWeight: '600',
    },
    engineDetailsBox: {
      backgroundColor: theme.colors.surfaceVariant,
      borderRadius: 10,
      padding: 12,
      gap: 8,
    },
    engineErrorText: {
      fontFamily: 'monospace',
      color: theme.colors.onSurface,
    },
    contextParamsText: {
      fontFamily: 'monospace',
      color: theme.colors.onSurfaceVariant,
    },
    actions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: 8,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
  });
